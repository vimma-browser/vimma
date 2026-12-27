/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Model provider adapters (docs/specs/builtin-agent.md B6, B11): Anthropic's Messages API and
// the OpenAI-compatible chat completions API that Ollama, LM Studio, the llama.cpp server and
// vLLM serve, written against the HTTP APIs directly so that no SDK is added. The caller passes
// `fetch`, so the same code runs in Firefox's parent process and in Node (the bench).

/** A tool result's content, as MCP's CallToolResult carries it. */
export type ToolContent =
  { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
/**
 * `error` says why the call cannot run (its arguments are not a JSON object); `args` is then
 * null. The arguments are the model's: nothing has checked their values yet.
 */
export type ToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown> | null;
  error?: string;
};
export type ToolResult = { id: string; name: string; isError: boolean; content: ToolContent[] };
/**
 * A provider-neutral message. `raw` keeps an Anthropic reply's blocks (thinking included),
 * which the API wants back unchanged.
 */
export type ChatMessage =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      toolCalls: ToolCall[];
      raw?: { kind: string; content: unknown[] };
    }
  | { role: "tool"; results: ToolResult[] };
export type Provider = {
  kind: "anthropic" | "openai";
  endpoint: string;
  model: string;
  vision?: boolean;
  priceIn?: number;
  priceOut?: number;
  maxOutput?: number;
};
/**
 * A tool's JSON Schema, as tools/list gives it (agent-tools-data.ts); a list as `type` allows
 * any of its types.
 */
export type InputSchema = {
  type?: string | string[];
  properties?: Record<string, InputSchema>;
  required?: string[];
  additionalProperties?: boolean | InputSchema;
} & Record<string, unknown>;
export type ToolDef = { name: string; description: string; inputSchema: InputSchema };
/**
 * `estimated`: the server reported no usage, so both are characters divided by four (B10).
 * `cacheRead`: the part of `input` read from the prompt cache, which the budget counts a tenth
 * of, for a provider that reports it.
 */
export type Usage = { input: number; output: number; estimated: boolean; cacheRead?: number };
export type Reply = {
  message: Extract<ChatMessage, { role: "assistant" }>;
  usage: Usage;
  stop: string;
};
export type RequestInput = {
  key: string;
  system: string;
  tools: ToolDef[];
  messages: ChatMessage[];
};
/** What Vimma passes `fetch`: a model's requests send no cookies and follow no redirects (B11). */
export type FetchInit = {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  credentials?: "omit";
  redirect?: "error";
  signal?: AbortSignal;
};
/** `headers`: read only for an error's `Retry-After`. */
export type Fetch = (
  url: string,
  init: FetchInit,
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  headers?: { get(name: string): string | null };
}>;

export const ANTHROPIC_VERSION = "2023-06-01";
/** Anthropic requires `max_tokens`; one agent turn is a short reply or a few tool calls. */
export const ANTHROPIC_MAX_OUTPUT = 8192;
/** Longest provider error shown (security.md: errors may echo the key). */
export const ERROR_CHARS = 200;

export class ProviderError extends Error {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare status: number | undefined;
  declare retryAfter: string | null;
  declare network: boolean;

  /**
   * `retryAfter`: the error's `Retry-After` header; `network`: the request failed before any
   * HTTP status (no connection, a reset, a DNS failure).
   */
  constructor(
    message: string,
    status?: number,
    { retryAfter = null, network = false }: { retryAfter?: string | null; network?: boolean } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.retryAfter = retryAfter;
    this.network = network;
  }
}

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * Why `endpoint` may not be used, or null (B11, Behaviour 9): `https://` unless on this
 * machine, and only on this machine with `local_only`.
 */
export function checkEndpoint(
  endpoint: string,
  { localOnly }: { localOnly: boolean },
): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "an endpoint must be an http:// or https:// address";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return "an endpoint must be an http:// or https:// address";
  if (url.username || url.password) return "an endpoint must not carry a user name or password";
  // The request's path is added after the endpoint: a query or fragment would swallow it.
  if (url.search || url.hash) return "an endpoint must not carry a query or a fragment";
  const loopback = LOOPBACK.has(url.hostname);
  if (localOnly && !loopback) return `local_only refuses ${url.hostname}`;
  if (!loopback && url.protocol !== "https:")
    return "an endpoint that is not on this machine must be https://";
  return null;
}

/** The highest `price_in` or `price_out`, per million tokens, in config.toml and setup. */
export const MAX_PRICE = 1_000_000;

/**
 * Whether `endpoint` is on this machine (a local server such as Ollama, LM Studio, llama.cpp
 * or vLLM), by its host alone.
 */
export function isLocalEndpoint(endpoint: string) {
  try {
    return LOOPBACK.has(new URL(endpoint).hostname);
  } catch {
    return false;
  }
}

const base = (endpoint: string) => endpoint.replace(/\/+$/, "");

/**
 * The HTTP request for one model turn. The key goes only into a header.
 */
export function buildRequest(
  provider: Provider,
  input: RequestInput,
): { url: string; headers: Record<string, string>; body: string } {
  return provider.kind === "anthropic"
    ? anthropicRequest(provider, input)
    : openaiRequest(provider, input);
}

function anthropicRequest(provider: Provider, { key, system, tools, messages }: RequestInput) {
  const root = base(provider.endpoint);
  const body = {
    model: provider.model,
    max_tokens: provider.maxOutput ?? ANTHROPIC_MAX_OUTPUT,
    system,
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    })),
    messages: messages.flatMap(anthropicMessage),
    // The tools and system text repeat on every turn of a task; caching them makes the
    // following turns cheaper and faster.
    cache_control: { type: "ephemeral" },
  };
  return {
    url: `${root.endsWith("/v1") ? root : `${root}/v1`}/messages`,
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": ANTHROPIC_VERSION,
    },
    body: JSON.stringify(body),
  };
}

function anthropicMessage(m: ChatMessage): { role: "user" | "assistant"; content: unknown }[] {
  if (m.role === "user") return [{ role: "user", content: m.text }];
  if (m.role === "assistant") {
    if (m.raw?.kind === "anthropic") return [{ role: "assistant", content: m.raw.content }];
    const content = [
      ...(m.text ? [{ type: "text", text: m.text }] : []),
      ...m.toolCalls.map((c) => ({
        type: "tool_use",
        id: c.id,
        name: c.name,
        input: c.args ?? {},
      })),
    ];
    return content.length ? [{ role: "assistant", content }] : [];
  }
  return [
    {
      role: "user",
      content: m.results.map((r) => ({
        type: "tool_result",
        tool_use_id: r.id,
        is_error: r.isError,
        content: r.content.map((c) =>
          c.type === "text"
            ? { type: "text", text: c.text }
            : { type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } },
        ),
      })),
    },
  ];
}

function openaiRequest(provider: Provider, { key, system, tools, messages }: RequestInput) {
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: [{ role: "system", content: system }, ...messages.flatMap(openaiMessage)],
    tools: tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    })),
  };
  if (provider.maxOutput) body.max_tokens = provider.maxOutput;
  const headers: Record<string, string> = { "content-type": "application/json" };
  // Local servers take no key; sending an empty bearer makes some of them refuse the request.
  if (key) headers.authorization = `Bearer ${key}`;
  return {
    url: `${base(provider.endpoint)}/chat/completions`,
    headers,
    body: JSON.stringify(body),
  };
}

function openaiMessage(m: ChatMessage): Record<string, unknown>[] {
  if (m.role === "user") return [{ role: "user", content: m.text }];
  if (m.role === "assistant") {
    const out: Record<string, unknown> = { role: "assistant", content: m.text };
    if (m.toolCalls.length)
      out.tool_calls = m.toolCalls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
      }));
    return [out];
  }
  // A tool message holds text only; images follow, after every tool message of the turn, as a
  // user message, which vision models served this way read.
  const tools = m.results.map((r) => {
    const text = r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    return { role: "tool", tool_call_id: r.id, content: r.isError ? `Error: ${text}` : text };
  });
  const images = m.results.flatMap((r) => {
    const parts = r.content.flatMap((c) =>
      c.type === "image"
        ? [{ type: "image_url", image_url: { url: `data:${c.mimeType};base64,${c.data}` } }]
        : [],
    );
    return parts.length
      ? [
          {
            role: "user",
            content: [{ type: "text", text: `The image from ${r.name} (${r.id}):` }, ...parts],
          },
        ]
      : [];
  });
  return [...tools, ...images];
}

const estimate = (chars: number) => Math.ceil(chars / 4);

/**
 * A reply's token count: a finite number of at least 0, as agent-cli.ts reads one, else null. A
 * string would make the budget's sums text, and a negative count, Infinity (`1e400` in JSON) or
 * NaN would keep them from ever reaching a limit (security.md M41).
 */
const count = (n: unknown) =>
  Number.isFinite(n) &&
  // Stryker disable next-line ConditionalExpression: defence in depth, also enforced by Number.isFinite, which is false for anything that is not a number
  typeof n === "number" &&
  n >= 0
    ? n
    : null;

/**
 * A reply's usage, or its estimate where the server gave none (B10): without a valid input count,
 * or with input and cache counts that are all 0, both are estimated, and an output count that is
 * there but not valid is estimated alone. A missing output count is 0, and so is an optional
 * `extra` count (cache reads) that is not valid.
 * `reply`: what the output estimate counts.
 */
function usageOf(
  input: unknown,
  output: unknown,
  extra: unknown[],
  requestBody: string,
  reply: unknown,
): Usage {
  const reported = count(input);
  // Valid counts can still sum past the largest number, to Infinity, which the budget drops:
  // the largest number still reaches every limit.
  const total =
    reported === null
      ? null
      : Math.min(
          extra.reduce((n: number, e) => n + (count(e) ?? 0), reported),
          Number.MAX_VALUE,
        );
  // Every request has input, so none at all is no count: taken as one, it would leave a task
  // with no step limit and no prices bounded by nothing (issue #2672, security.md M41).
  const counted = total === 0 ? null : reported;
  const out = output === undefined || output === null ? 0 : count(output);
  return {
    input: counted === null || total === null ? estimate(requestBody.length) : total,
    output: counted === null || out === null ? estimate(JSON.stringify(reply).length) : out,
    estimated: counted === null || out === null,
  };
}

/*
 * Replies as the APIs document them, every field optional and every value the code reads
 * `unknown`: the server is not trusted to keep to them, so each value is checked where it is
 * read, and a reply of another shape fails with a ProviderError or reads as a missing value.
 */
type AnthropicBlock = {
  type?: unknown;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  input?: unknown;
};
type AnthropicReply = {
  content?: unknown;
  stop_reason?: unknown;
  usage?: {
    input_tokens?: unknown;
    cache_creation_input_tokens?: unknown;
    cache_read_input_tokens?: unknown;
    output_tokens?: unknown;
  };
};
type OpenaiCall = { id?: unknown; function?: { name?: unknown; arguments?: unknown } } | null;
type OpenaiReply = {
  choices?: {
    message?: { content?: unknown; tool_calls?: unknown } | null;
    finish_reason?: unknown;
  }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
};

/**
 * One model turn read from a reply body: `json` is the parsed body, `requestBody` is for an
 * estimate.
 */
export function parseReply(provider: Provider, json: unknown, requestBody: string): Reply {
  return provider.kind === "anthropic"
    ? anthropicReply(json, requestBody)
    : openaiReply(json, requestBody);
}

function anthropicReply(reply: unknown, requestBody: string): Reply {
  const json = reply as AnthropicReply | null | undefined;
  if (!json || !Array.isArray(json.content))
    throw new ProviderError("the reply is not a Messages API reply");
  const content: (AnthropicBlock | null | undefined)[] = json.content;
  const text = content
    .filter((b): b is AnthropicBlock => b?.type === "text")
    .map((b) => String(b.text))
    .join("\n");
  const toolCalls = content
    .filter((b): b is AnthropicBlock => b?.type === "tool_use")
    .map((b, i) => toolCall(b.id, i, b.name, b.input, false));
  const u = json.usage;
  const usage = usageOf(
    u?.input_tokens,
    u?.output_tokens,
    [u?.cache_creation_input_tokens, u?.cache_read_input_tokens],
    requestBody,
    content,
  );
  // An estimated input has no reads to tell apart; a read that is not a count is none (M41).
  if (count(u?.input_tokens) !== null)
    usage.cacheRead = Math.min(count(u?.cache_read_input_tokens) ?? 0, usage.input);
  return {
    message: { role: "assistant", text, toolCalls, raw: { kind: "anthropic", content } },
    usage,
    stop: String(json.stop_reason ?? ""),
  };
}

function openaiReply(reply: unknown, requestBody: string): Reply {
  const json = reply as OpenaiReply | null | undefined;
  const choice = json?.choices?.[0];
  const msg = choice?.message;
  if (!msg || typeof msg !== "object")
    throw new ProviderError("the reply is not a chat completions reply");
  const calls: OpenaiCall[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const toolCalls = calls.map((c, i) =>
    toolCall(c?.id, i, c?.function?.name, c?.function?.arguments, true),
  );
  // A reply with a message is an object.
  const u = json!.usage;
  // Stryker disable next-line ArrayDeclaration: an extra count that is not a valid count adds 0
  const usage = usageOf(u?.prompt_tokens, u?.completion_tokens, [], requestBody, msg);
  return {
    message: {
      role: "assistant",
      text: typeof msg.content === "string" ? msg.content : "",
      toolCalls,
    },
    usage,
    stop: String(choice.finish_reason ?? ""),
  };
}

/**
 * A tool call as the loop takes it. Arguments arrive as a JSON string (OpenAI's API), or as an
 * object (Anthropic's, and some local servers); a call without an id gets one, since the
 * result must name it. `json`: arguments may come as a JSON string (OpenAI-compatible).
 */
function toolCall(
  id: unknown,
  index: number,
  name: unknown,
  raw: unknown,
  json: boolean,
): ToolCall {
  const call = {
    id: typeof id === "string" && id ? id : `call_${index + 1}`,
    name: String(name ?? ""),
  };
  let args = raw;
  if (json && typeof raw === "string") {
    try {
      args = raw.trim() === "" ? {} : JSON.parse(raw);
    } catch {
      return { ...call, args: null, error: "its arguments are not valid JSON" };
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args))
    return { ...call, args: null, error: "its arguments are not a JSON object" };
  return { ...call, args: args as Record<string, unknown> };
}

/**
 * A provider's error as shown: the key replaced by `•••` before the text is cut, so no part of
 * it survives the cut, and at most ERROR_CHARS characters.
 */
export function providerErrorText(status: number, body: string, key: string) {
  const clean = key ? body.split(key).join("•••") : body;
  const chars = [...`${status}: ${clean}`];
  return chars.length > ERROR_CHARS
    ? `${chars.slice(0, ERROR_CHARS - 1).join("")}…`
    : chars.join("");
}

/**
 * One model turn over HTTP: only to the configured endpoint, with no cookies and no
 * redirects (B11).
 */
export async function callModel(
  provider: Provider,
  input: RequestInput & { fetch: Fetch; signal?: AbortSignal; localOnly?: boolean },
): Promise<Reply> {
  const refused = checkEndpoint(provider.endpoint, { localOnly: input.localOnly ?? false });
  if (refused) throw new ProviderError(refused);
  const req = buildRequest(provider, input);
  let res;
  try {
    res = await input.fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      credentials: "omit",
      redirect: "error",
      signal: input.signal,
    });
  } catch (e) {
    if (input.signal?.aborted) throw e;
    throw new ProviderError(e instanceof Error ? e.message : String(e), undefined, {
      network: true,
    });
  }
  let text;
  try {
    text = await res.text();
  } catch (e) {
    // A connection reset while the body arrives is a network error too (agent-chat-v2 B9).
    if (input.signal?.aborted) throw e;
    throw new ProviderError(e instanceof Error ? e.message : String(e), undefined, {
      network: true,
    });
  }
  if (!res.ok) {
    throw new ProviderError(providerErrorText(res.status, text, input.key), res.status, {
      retryAfter: res.headers?.get("retry-after") ?? null,
    });
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ProviderError("the reply is not JSON", res.status);
  }
  return parseReply(provider, json, req.body);
}
