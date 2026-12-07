/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Model provider adapters (docs/specs/builtin-agent.md B6, B11): Anthropic's Messages API and
// the OpenAI-compatible chat completions API that Ollama, LM Studio, the llama.cpp server and
// vLLM serve, written against the HTTP APIs directly so that no SDK is added. The caller passes
// `fetch`, so the same code runs in Firefox's parent process and in Node (the bench).

/**
 * @typedef {{ type: "text", text: string } | { type: "image", mimeType: string, data: string }} ToolContent
 *   A tool result's content, as MCP's CallToolResult carries it.
 * @typedef {{ id: string, name: string, args: Record<string, unknown> | null, error?: string }} ToolCall
 *   `error` says why the call cannot run (its arguments are not a JSON object); `args` is then
 *   null. The arguments are the model's: nothing has checked their values yet.
 * @typedef {{ id: string, name: string, isError: boolean, content: ToolContent[] }} ToolResult
 * @typedef {{ role: "user", text: string }
 *   | { role: "assistant", text: string, toolCalls: ToolCall[], raw?: { kind: string, content: unknown[] } }
 *   | { role: "tool", results: ToolResult[] }} ChatMessage
 *   A provider-neutral message. `raw` keeps an Anthropic reply's blocks (thinking included),
 *   which the API wants back unchanged.
 * @typedef {{ kind: "anthropic" | "openai", endpoint: string, model: string, vision?: boolean,
 *   priceIn?: number, priceOut?: number, maxOutput?: number }} Provider
 * @typedef {{ type?: string | string[], properties?: Record<string, InputSchema>,
 *   required?: string[], additionalProperties?: boolean | InputSchema }
 *   & Record<string, unknown>} InputSchema
 *   A tool's JSON Schema, as tools/list gives it (agent-tools-data.mjs); a list as `type` allows
 *   any of its types.
 * @typedef {{ name: string, description: string, inputSchema: InputSchema }} ToolDef
 * @typedef {{ input: number, output: number, estimated: boolean }} Usage
 *   `estimated`: the server reported no usage, so both are characters divided by four (B10).
 * @typedef {{ message: Extract<ChatMessage, { role: "assistant" }>, usage: Usage, stop: string }} Reply
 * @typedef {{ key: string, system: string, tools: ToolDef[], messages: ChatMessage[] }} RequestInput
 * @typedef {{ method?: "GET" | "POST", headers?: Record<string, string>, body?: string,
 *   credentials?: "omit", redirect?: "error", signal?: AbortSignal }} FetchInit
 *   What Vimma passes `fetch`: a model's requests send no cookies and follow no redirects (B11).
 * @typedef {(url: string, init: FetchInit) => Promise<{ ok: boolean, status: number,
 *   text(): Promise<string>, headers?: { get(name: string): string | null } }>} Fetch
 *   `headers`: read only for an error's `Retry-After`.
 */

export const ANTHROPIC_VERSION = "2023-06-01";
/** Anthropic requires `max_tokens`; one agent turn is a short reply or a few tool calls. */
export const ANTHROPIC_MAX_OUTPUT = 8192;
/** Longest provider error shown (security.md: errors may echo the key). */
export const ERROR_CHARS = 200;

export class ProviderError extends Error {
  /**
   * @param {string} message @param {number} [status]
   * @param {{ retryAfter?: string | null, network?: boolean }} [more]
   *   `retryAfter`: the error's `Retry-After` header; `network`: the request failed before any
   *   HTTP status (no connection, a reset, a DNS failure)
   */
  constructor(message, status, { retryAfter = null, network = false } = {}) {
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
 * @param {string} endpoint @param {{ localOnly: boolean }} opts
 * @returns {string | null}
 */
export function checkEndpoint(endpoint, { localOnly }) {
  /** @type {URL} */
  let url;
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
 * @param {string} endpoint
 */
export function isLocalEndpoint(endpoint) {
  try {
    return LOOPBACK.has(new URL(endpoint).hostname);
  } catch {
    return false;
  }
}

/** @param {string} endpoint */
const base = (endpoint) => endpoint.replace(/\/+$/, "");

/**
 * The HTTP request for one model turn. The key goes only into a header.
 * @param {Provider} provider @param {RequestInput} input
 * @returns {{ url: string, headers: Record<string, string>, body: string }}
 */
export function buildRequest(provider, input) {
  return provider.kind === "anthropic"
    ? anthropicRequest(provider, input)
    : openaiRequest(provider, input);
}

/** @param {Provider} provider @param {RequestInput} input */
function anthropicRequest(provider, { key, system, tools, messages }) {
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

/** @param {ChatMessage} m @returns {{ role: "user" | "assistant", content: unknown }[]} */
function anthropicMessage(m) {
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

/** @param {Provider} provider @param {RequestInput} input */
function openaiRequest(provider, { key, system, tools, messages }) {
  /** @type {Record<string, unknown>} */
  const body = {
    model: provider.model,
    messages: [{ role: "system", content: system }, ...messages.flatMap(openaiMessage)],
    tools: tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    })),
  };
  if (provider.maxOutput) body.max_tokens = provider.maxOutput;
  /** @type {Record<string, string>} */
  const headers = { "content-type": "application/json" };
  // Local servers take no key; sending an empty bearer makes some of them refuse the request.
  if (key) headers.authorization = `Bearer ${key}`;
  return {
    url: `${base(provider.endpoint)}/chat/completions`,
    headers,
    body: JSON.stringify(body),
  };
}

/** @param {ChatMessage} m @returns {Record<string, unknown>[]} */
function openaiMessage(m) {
  if (m.role === "user") return [{ role: "user", content: m.text }];
  if (m.role === "assistant") {
    /** @type {Record<string, unknown>} */
    const out = { role: "assistant", content: m.text };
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

/** @param {number} chars */
const estimate = (chars) => Math.ceil(chars / 4);

/**
 * A reply's token count: a finite number of at least 0, as agent-cli.mjs reads one, else null. A
 * string would make the budget's sums text, and a negative count, Infinity (`1e400` in JSON) or
 * NaN would keep them from ever reaching a limit (security.md M41).
 */
const count = (/** @type {unknown} */ n) =>
  Number.isFinite(n) &&
  // Stryker disable next-line ConditionalExpression: defence in depth, also enforced by Number.isFinite, which is false for anything that is not a number
  typeof n === "number" &&
  n >= 0
    ? n
    : null;

/**
 * A reply's usage, or its estimate where the server gave none (B10): without a valid input count
 * both are estimated, and an output count that is there but not valid is estimated alone. A
 * missing output count is 0, and so is an optional `extra` count (cache reads) that is not valid.
 * @param {unknown} input @param {unknown} output @param {unknown[]} extra
 * @param {string} requestBody @param {unknown} reply  what the output estimate counts
 * @returns {Usage}
 */
function usageOf(input, output, extra, requestBody, reply) {
  const counted = count(input);
  const out = output === undefined || output === null ? 0 : count(output);
  return {
    input:
      counted === null
        ? estimate(requestBody.length)
        : // Valid counts can still sum past the largest number, to Infinity, which the budget
          // drops: the largest number still reaches every limit.
          Math.min(
            extra.reduce((/** @type {number} */ n, e) => n + (count(e) ?? 0), counted),
            Number.MAX_VALUE,
          ),
    output: counted === null || out === null ? estimate(JSON.stringify(reply).length) : out,
    estimated: counted === null || out === null,
  };
}

/**
 * @typedef {{ type?: unknown, text?: unknown, id?: unknown, name?: unknown, input?: unknown }} AnthropicBlock
 * @typedef {(b: AnthropicBlock | null | undefined) => b is AnthropicBlock} IsBlock
 * @typedef {{ content?: unknown, stop_reason?: unknown, usage?: { input_tokens?: unknown,
 *   cache_creation_input_tokens?: unknown, cache_read_input_tokens?: unknown,
 *   output_tokens?: unknown } }} AnthropicReply
 * @typedef {{ id?: unknown, function?: { name?: unknown, arguments?: unknown } } | null} OpenaiCall
 * @typedef {{ choices?: { message?: { content?: unknown, tool_calls?: unknown } | null,
 *   finish_reason?: unknown }[], usage?: { prompt_tokens?: unknown,
 *   completion_tokens?: unknown } }} OpenaiReply
 *   Replies as the APIs document them, every field optional and every value the code reads
 *   `unknown`: the server is not trusted to keep to them, so each value is checked where it is
 *   read, and a reply of another shape fails with a ProviderError or reads as a missing value.
 */

/**
 * One model turn read from a reply body.
 * @param {Provider} provider @param {unknown} json  the parsed body @param {string} requestBody  for an estimate
 * @returns {Reply}
 */
export function parseReply(provider, json, requestBody) {
  return provider.kind === "anthropic"
    ? anthropicReply(json, requestBody)
    : openaiReply(json, requestBody);
}

/** @param {unknown} reply @param {string} requestBody @returns {Reply} */
function anthropicReply(reply, requestBody) {
  const json = /** @type {AnthropicReply | null | undefined} */ (reply);
  if (!json || !Array.isArray(json.content))
    throw new ProviderError("the reply is not a Messages API reply");
  /** @type {(AnthropicBlock | null | undefined)[]} */
  const content = json.content;
  const text = content
    .filter(/** @type {IsBlock} */ ((b) => b?.type === "text"))
    .map((b) => String(b.text))
    .join("\n");
  const toolCalls = content
    .filter(/** @type {IsBlock} */ ((b) => b?.type === "tool_use"))
    .map((b, i) => toolCall(b.id, i, b.name, b.input, false));
  const u = json.usage;
  const usage = usageOf(
    u?.input_tokens,
    u?.output_tokens,
    [u?.cache_creation_input_tokens, u?.cache_read_input_tokens],
    requestBody,
    content,
  );
  return {
    message: { role: "assistant", text, toolCalls, raw: { kind: "anthropic", content } },
    usage,
    stop: String(json.stop_reason ?? ""),
  };
}

/** @param {unknown} reply @param {string} requestBody @returns {Reply} */
function openaiReply(reply, requestBody) {
  const json = /** @type {OpenaiReply | null | undefined} */ (reply);
  const choice = json?.choices?.[0];
  const msg = choice?.message;
  if (!msg || typeof msg !== "object")
    throw new ProviderError("the reply is not a chat completions reply");
  /** @type {OpenaiCall[]} */
  const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const toolCalls = calls.map((c, i) =>
    toolCall(c?.id, i, c?.function?.name, c?.function?.arguments, true),
  );
  // A reply with a message is an object.
  const u = /** @type {OpenaiReply} */ (json).usage;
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
 * result must name it.
 * @param {unknown} id @param {number} index @param {unknown} name @param {unknown} raw
 * @param {boolean} json  arguments may come as a JSON string (OpenAI-compatible)
 * @returns {ToolCall}
 */
function toolCall(id, index, name, raw, json) {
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
  return { ...call, args: /** @type {Record<string, unknown>} */ (args) };
}

/**
 * A provider's error as shown: the key replaced by `•••` before the text is cut, so no part of
 * it survives the cut, and at most ERROR_CHARS characters.
 * @param {number} status @param {string} body @param {string} key
 */
export function providerErrorText(status, body, key) {
  const clean = key ? body.split(key).join("•••") : body;
  const chars = [...`${status}: ${clean}`];
  return chars.length > ERROR_CHARS
    ? `${chars.slice(0, ERROR_CHARS - 1).join("")}…`
    : chars.join("");
}

/**
 * One model turn over HTTP: only to the configured endpoint, with no cookies and no
 * redirects (B11).
 * @param {Provider} provider
 * @param {RequestInput & { fetch: Fetch, signal?: AbortSignal, localOnly?: boolean }} input
 * @returns {Promise<Reply>}
 */
export async function callModel(provider, input) {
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
