/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's model loop (docs/specs/builtin-agent.md B6, B10, Behaviour 15-18, 34):
// send the conversation to the model, run the tool calls it makes one at a time through the
// caller's tool runner, give it the results, and repeat until it replies without a tool call,
// is stopped, or reaches its budget. It takes `fetch` and the runner as arguments and imports
// nothing from Firefox, so the bench runs this same loop in Node against `vimma-ctl mcp` and
// the browser runs it against its agent commands. Everything that keeps the agent safe (the
// gate, grants, checkpoints, confinement) is the runner's side; the loop only bounds the task.

import { ProviderError, callModel, isLocalEndpoint } from "./agent-providers.ts";
import { isFinalRefusal } from "./agent-results.ts";
import { UNTRUSTED_FROM } from "./agent.ts";
import type {
  ChatMessage,
  Fetch,
  Provider,
  ToolCall,
  ToolContent,
  ToolDef,
  ToolResult,
  Usage,
} from "./agent-providers.ts";
import type { Budget, Exceeded } from "./agent-budget.ts";
import type { CallToolResult } from "./agent-results.ts";

/**
 * One tool call, answered as MCP's CallToolResult: through the gate, so it may wait for the
 * user's answer and come back denied (`isError`).
 */
export type RunTool = (
  name: string,
  args: Record<string, unknown>,
  opts: { signal: AbortSignal },
) => Promise<{ content?: ToolContent[]; isError?: boolean }>;
/**
 * What the transcript shows as the task runs. `waiting`: the provider's turn is sent again
 * after `seconds` (docs/specs/agent-chat-v2.md Behaviour 10).
 */
export type TaskEvent =
  | { type: "usage"; usage: Usage }
  | { type: "reply"; text: string }
  | { type: "call"; call: ToolCall }
  | { type: "refused"; call: ToolCall; reason: string }
  | { type: "result"; call: ToolCall; result: ToolResult }
  | { type: "steer"; text: string }
  | { type: "server-error"; error: string }
  | { type: "waiting"; seconds: number; reason: "rate limit" | "network error" };
/** A wait for the provider: its seconds and why, or the text that ends the task. */
type Wait = { seconds: number; reason: "rate limit" | "network error" } | { end: string | null };
/** Resolves after `ms`, or as soon as `signal` aborts. */
export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;
/**
 * `after`: for a stopped task, the step that ran last (`stopped after "clicked …"`);
 * `status`: the provider's HTTP status when it refused the request; `waited`: a rate limit or
 * network error that outlasted its waits; `by`, `login`: an agent CLI's, agent-cli.ts's
 * CliStop and cliLoginHint.
 */
export type TaskResult = {
  outcome: "done" | "stopped" | "budget" | "error";
  messages: ChatMessage[];
  reply?: string;
  exceeded?: Exceeded;
  error?: string;
  after?: ToolCall | null;
  status?: number;
  waited?: boolean;
  by?: string;
  login?: string;
};

const STOPPED = "Not run: the task was stopped.";
/**
 * docs/specs/agent-act-by-match.md behaviour 14 and decision 10: after a call that named an
 * element by a match was refused, the turn's later calls that act on a page do not run, since a
 * turn written as "fill, then press Search" would otherwise press on a field never filled. Reads
 * still run: they change nothing, and their results help the model correct itself.
 */
const AFTER_REFUSED_MATCH = "Not run: an earlier call of this turn was refused.";
/**
 * The calls that act on a page, which a refused match stops for the rest of the turn. An open
 * loads a page rather than acting on the one there, so it still runs. (This agent has no
 * bookmarklet tool.)
 */
const ACTING = new Set([
  "vimma_activate",
  "vimma_fill",
  "vimma_press",
  "vimma_hover",
  "vimma_keys",
]);

/** Whether a call names an element by a match: its own `match`, or one of its fields'. */
function namesMatch(args: Record<string, unknown> | null | undefined): boolean {
  if (!args) return false;
  if (Object.hasOwn(args, "match")) return true;
  return (
    Array.isArray(args.fields) &&
    args.fields.some((f) => typeof f === "object" && f !== null && Object.hasOwn(f, "match"))
  );
}
const OVER_BUDGET = "Not run: the task reached its budget.";
/**
 * The same call refused this many times in a row ends the task: a model that repeats a refused
 * call does not learn from the refusal (docs/agent-bench.md: one sent the same refused call 18
 * times), and each repeat spends a step and a turn's tokens. Only refusals the same call meets
 * again count (isFinalRefusal); waiting for a page to load is not a repeat.
 */
export const REPEAT_LIMIT = 3;
/**
 * Server errors in a row that end the task. One ends only the model's turn: a local server
 * aborts a turn now and then (Ollama's `token repeat limit reached`) and the next turn may work.
 */
export const SERVER_ERRORS = 3;

/**
 * The seconds a 429 without a readable `Retry-After` waits before the turn is sent again, one
 * per 429 in a row (docs/specs/agent-chat-v2.md Behaviour 8). A 429 after the last wait ends the
 * task: the 60 s wait outlasts a provider's per-minute window, so a fourth 429 is a limit that
 * waiting here does not clear.
 */
export const RATE_LIMIT_WAITS = Object.freeze([5, 20, 60]);
/**
 * The seconds a request that failed before any HTTP status waits before it is sent again
 * (Behaviour 9): three tries in all.
 */
export const NETWORK_WAITS = Object.freeze([2, 10]);
/**
 * The longest `Retry-After` waited out (V4): a longer one ends the task with the figure, so the
 * user decides whether to come back later.
 */
export const MAX_RETRY_AFTER = 120;

/**
 * The seconds a `Retry-After` header asks for (RFC 9110 10.2.3: whole seconds, or an HTTP date),
 * or null when it says neither. A date in the past is 0.
 */
export function retryAfterSeconds(header: string | null | undefined, now: number): number | null {
  // Stryker disable next-line StringLiteral: a missing header as other text with letters is no date (NaN): null either way
  const value = (header ?? "").trim();
  // Stryker disable next-line ConditionalExpression: an empty value is neither digits nor a date with letters, so the next checks return null too
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value);
  // Only a date has letters: "-5" or "1.5" is neither form.
  if (!/[a-z]/i.test(value)) return null;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * A Sleep on the given timers: the loop's own uses the global's, and a module whose global has
 * none (a chrome `.sys.mjs`) passes Timer.sys.mjs's.
 */
export const sleepWith =
  <T>(set: (f: () => void, ms: number) => T, clear: (timer: T) => void): Sleep =>
  (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const done = () => {
        clear(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = set(done, ms);
      signal.addEventListener("abort", done);
    });

/**
 * How many of the latest tool results a request to a hosted provider carries whole, when
 * `[agent] keep_results` is not set (docs/specs/agent-speed.md S5). Older ones keep their first
 * line. Hosted input tokens cost money, and a block left out costs seconds there.
 */
export const KEEP_RESULTS = 6;
/**
 * The same for a provider on this machine. Each block left out makes a local server read the
 * request again from the first changed result, about 120 s on a CPU-bound model
 * (docs/agent-bench.md), so it prunes rarely: a ten-item list (about 36 results) never reaches
 * a block, and a longer task's context still stops growing.
 */
export const KEEP_RESULTS_LOCAL = 20;

/**
 * The `keepResults` a task runs with: `[agent] keep_results` when set, else by where the
 * provider runs.
 */
export function keepResultsFor(provider: Provider, configured: number | null | undefined) {
  if (configured != null) return configured;
  return isLocalEndpoint(provider.endpoint) ? KEEP_RESULTS_LOCAL : KEEP_RESULTS;
}
/** What replaces the rest of a left-out result. Vimma's words, never the page's. */
export const LEFT_OUT =
  "(Vimma left the rest of this older result out of the conversation to save space. Call the " +
  "tool again to see the page as it is now.)";

/**
 * The conversation as a request sends it: the body of every tool result older than the last
 * `keep` to `2 * keep - 1` results is left out, keeping its first line (for a page, Vimma's line
 * with its URL and title, outside the untrusted-content delimiters) and LEFT_OUT. Results leave
 * a whole block of `keep` at a time, so a request repeats the one before it and only adds to it
 * until the next block leaves, and a provider's prompt cache (Anthropic's `cache_control`,
 * Ollama's slot) keeps the prefix in between; pruning every turn would make it read the whole
 * conversation again each turn. Refusals and the user's no (`isError`) stay whole: they are
 * Vimma's short text, and what the model was refused is what it must not try again. The user's
 * messages and the agent's replies are never touched, nor a result no longer than its left-out form (one line already, or
 * a short step's report).
 * `keep` 0 leaves nothing out.
 */
export function pruneResults(messages: ChatMessage[], keep: number): ChatMessage[] {
  const leave = leftOutCount(messages, keep);
  if (leave === 0) return messages;
  let seen = 0;
  return messages.map((m) => {
    // A message after the left-out block goes as it is, the same object; `seen` no longer
    // matters past it.
    if (m.role !== "tool" || seen >= leave) return m;
    const results = m.results.map((r) => (seen++ < leave ? leaveOut(r) : r));
    return { role: "tool", results };
  });
}

/**
 * How many of the oldest tool results pruneResults leaves out (some of them may be short enough
 * to stay as they are).
 */
function leftOutCount(messages: ChatMessage[], keep: number) {
  if (!(keep > 0)) return 0;
  let total = 0;
  for (const m of messages) if (m.role === "tool") total += m.results.length;
  // Stryker disable next-line EqualityOperator: the `<=` case: at total === keep both give 0
  return total < keep ? 0 : Math.floor((total - keep) / keep) * keep;
}

function leaveOut(r: ToolResult): ToolResult {
  if (r.isError) return r;
  const first = r.content.find((c) => c.type === "text");
  // A page's line is kept whole, even when its title breaks it, so the title never loses the
  // warning that follows it.
  const line =
    first?.type !== "text"
      ? ""
      : first.text.startsWith(UNTRUSTED_FROM)
        ? first.text
        : first.text.split("\n", 1)[0];
  const text = line ? `${line}\n${LEFT_OUT}` : LEFT_OUT;
  const size = r.content.reduce(
    (n, c) => n + (c.type === "text" ? c.text.length : c.data.length),
    0,
  );
  if (size <= text.length) return r;
  return { ...r, content: [{ type: "text", text }] };
}

const TYPES: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  integer: (v) => Number.isInteger(v),
  // Only a number is finite.
  number: (v) => Number.isFinite(v),
  boolean: (v) => typeof v === "boolean",
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === "object" && v !== null && !Array.isArray(v),
};

/**
 * Why a call cannot run, or null. Only what a model gets wrong most (a tool that does not
 * exist, arguments that are not an object, a missing or unknown argument, a wrong type at the
 * top level); the runner checks the rest, as it does for MCP agents. Refusing these here gives
 * the model a plain reason and spends no gate question on them.
 */
export function checkToolCall(call: ToolCall, tools: ToolDef[]): string | null {
  if (call.error) return call.error;
  const tool = tools.find((t) => t.name === call.name);
  if (!tool) return `there is no tool named ${JSON.stringify(call.name)}`;
  // A call without an error has an object as its arguments (agent-providers.ts, toolCall).
  const args = call.args!;
  const schema = tool.inputSchema;
  const props = schema.properties ?? {};
  for (const name of schema.required ?? [])
    if (!Object.hasOwn(args, name)) return `${call.name} needs ${JSON.stringify(name)}`;
  for (const [name, value] of Object.entries(args)) {
    // Own keys only: an argument named "toString" is no property of the schema.
    const prop = Object.hasOwn(props, name) ? props[name] : undefined;
    if (!prop) {
      if (schema.additionalProperties === false)
        return `${call.name} takes no ${JSON.stringify(name)}`;
      continue;
    }
    // No type, or a list of types (a key of their names joined by commas), has no check in
    // TYPES: the runner checks those. `type` is from Vimma's own tools/list, never the model's.
    const type = prop.type as string;
    const is = TYPES[type];
    if (is && !is(value)) {
      const article = /^[aeiou]/.test(type) ? "an" : "a";
      return `${JSON.stringify(name)} must be ${article} ${type}`;
    }
  }
  return null;
}

const notRun = (call: ToolCall, text: string): ToolResult => ({
  id: call.id,
  name: call.name,
  isError: true,
  content: [{ type: "text", text }],
});

/**
 * Starts one task: the model's turns until it replies without a tool call. `steer` adds a
 * message that reaches the model at its next turn (Behaviour 15); `stop` aborts the request
 * in flight and starts no further step, while a step already running finishes, since a click
 * that has happened cannot be undone (Behaviour 16).
 * `tools`: the list, or a function read for each request and each tool call's check, so that a
 * tool added during the task is offered from the next request and one taken away is refused
 * from then (docs/specs/recorded-apis.md behaviour 54).
 * `keepResults`: see pruneResults; keepResultsFor the provider when left out.
 * `sleep`: how a wait for the provider waits (the global's timers when left out); `now`: the
 * clock a `Retry-After` date is read against.
 * `onLeftOut`: called before a request that leaves out a block of results the conversation's
 * requests so far had whole, so the runner can stop pointing at them (agent-speed S4).
 * `unoffered`: the result for a call to a tool the request did not offer, or null for the
 * loop's own refusal (docs/specs/agent-tools-core.md behaviour 7: a `core` task's left-out tool
 * is refused in the one refusal form and offered from the next request). Either way the call
 * reaches no runner.
 */
export function startTask(opts: {
  provider: Provider;
  fetch: Fetch;
  key: string;
  /** Read for each request when a function, as `tools` is (agent-tools-core decision 19). */
  system: string | (() => string);
  tools: ToolDef[] | (() => ToolDef[]);
  messages: ChatMessage[];
  runTool: RunTool;
  budget: Budget;
  localOnly?: boolean;
  keepResults?: number | null;
  onEvent?: (e: TaskEvent) => void;
  onLeftOut?: () => void;
  unoffered?: (name: string) => CallToolResult | null;
  sleep?: Sleep;
  now?: () => number;
}): { steer(text: string): void; stop(): void; done: Promise<TaskResult> } {
  const abort = new AbortController();
  const pending: string[] = [];
  // Started on a later microtask, so a `stop` right after `startTask` sends nothing.
  const done = Promise.resolve().then(() => run(opts, abort.signal, pending));
  return {
    steer: (text) => void pending.push(text),
    stop: () => abort.abort(),
    done,
  };
}

async function run(
  opts: Parameters<typeof startTask>[0],
  signal: AbortSignal,
  pending: string[],
): Promise<TaskResult> {
  const { provider, budget, runTool } = opts;
  const tools = () => (typeof opts.tools === "function" ? opts.tools() : opts.tools);
  const emit = opts.onEvent ?? (() => {});
  const messages = [...opts.messages];
  const keep = keepResultsFor(provider, opts.keepResults);
  // An earlier task of the conversation sent these left out already.
  let leftOut = leftOutCount(messages, keep);
  let after: ToolCall | null = null;
  const stopped = (): TaskResult => ({ outcome: "stopped", messages, after });

  let serverErrors = 0;
  // 429s and network errors in a row, each counted on its own as SERVER_ERRORS is: only an
  // answered turn resets them, so failures of different kinds in turn still end the task.
  let rateLimits = 0;
  let networkErrors = 0;
  const sleep = opts.sleep ?? sleepWith(setTimeout, clearTimeout);
  const now = opts.now ?? Date.now;
  /**
   * How a provider's error is waited out: the seconds and why, `end` when it ends the task
   * (null: with the error's own text), or null when it is no wait's (Behaviours 8-9).
   */
  const waitFor = (e: ProviderError): Wait | null => {
    if (e.network) {
      const seconds = NETWORK_WAITS[networkErrors++];
      return seconds === undefined ? { end: null } : { seconds, reason: "network error" };
    }
    if (e.status !== 429) return null;
    const asked = retryAfterSeconds(e.retryAfter, now());
    if (asked !== null && asked > MAX_RETRY_AFTER)
      return { end: `the provider asks to wait ${asked} s (rate limit)` };
    const scheduled = RATE_LIMIT_WAITS[rateLimits++];
    if (scheduled === undefined) return { end: null };
    return { seconds: asked ?? scheduled, reason: "rate limit" };
  };
  /**
   * The last refused call as `name args`, and how many times in a row it was refused; null when
   * the last call was not refused.
   */
  let refused: { key: string; times: number } | null = null;
  /** Whether the limit is reached. */
  const count = (call: ToolCall, wasRefused: boolean): boolean => {
    if (!wasRefused) {
      refused = null;
      return false;
    }
    const key = `${call.name} ${JSON.stringify(call.args)}`;
    refused = { key, times: refused?.key === key ? refused.times + 1 : 1 };
    return refused.times >= REPEAT_LIMIT;
  };

  const takePending = () => {
    for (const text of pending.splice(0)) {
      messages.push({ role: "user", text });
      emit({ type: "steer", text });
    }
  };

  for (;;) {
    if (signal.aborted) return stopped();
    const over = budget.exceeded();
    if (over) return { outcome: "budget", messages, exceeded: over };
    takePending();

    const leaving = leftOutCount(messages, keep);
    if (leaving > leftOut) {
      leftOut = leaving;
      opts.onLeftOut?.();
    }

    // The list this request offers, which its tool calls are checked against.
    const offered = tools();
    let reply;
    try {
      reply = await callModel(provider, {
        fetch: opts.fetch,
        key: opts.key,
        system: typeof opts.system === "function" ? opts.system() : opts.system,
        tools: offered,
        messages: pruneResults(messages, keep),
        signal,
        localOnly: opts.localOnly,
      });
    } catch (e) {
      if (signal.aborted) return stopped();
      const error = e instanceof Error ? e.message : String(e);
      const wait = e instanceof ProviderError ? waitFor(e) : null;
      if (wait && "end" in wait) {
        return { outcome: "error", messages, error: wait.end ?? error, waited: true };
      }
      if (wait) {
        // The turn sent again is the same request, so the model is told nothing (V4), and the
        // wait counts against no budget (V3): only an answered turn spends one.
        emit({ type: "waiting", seconds: wait.seconds, reason: wait.reason });
        await sleep(wait.seconds * 1000, signal);
        continue;
      }
      const server = e instanceof ProviderError && (e.status ?? 0) >= 500;
      if (!server || ++serverErrors >= SERVER_ERRORS) {
        // The status picks the end line's hint (agent-chat-v2 B12).
        const status = e instanceof ProviderError ? e.status : undefined;
        return { outcome: "error", messages, error, ...(status ? { status } : {}) };
      }
      emit({ type: "server-error", error });
      // The failed turn produced nothing; the next one is told so. Only the status: the error's
      // body may quote the request, page text included, which must not come back as the user's.
      messages.push({
        role: "user",
        text: `(Vimma: the model server failed on your last turn with HTTP status ${
          (e as ProviderError).status
        }. Go on with the task.)`,
      });
      continue;
    }
    serverErrors = 0;
    rateLimits = 0;
    networkErrors = 0;
    budget.addUsage(reply.usage);
    emit({ type: "usage", usage: reply.usage });
    const { message } = reply;
    messages.push(message);
    if (message.text) emit({ type: "reply", text: message.text });

    if (message.toolCalls.length === 0) {
      if (pending.length && !signal.aborted) continue;
      return { outcome: "done", messages, reply: message.text };
    }

    const results: ToolResult[] = [];
    messages.push({ role: "tool", results });
    let exceeded: Exceeded | null = budget.exceeded();
    let repeated: ToolCall | null = null;
    let matchRefused = false;
    for (const call of message.toolCalls) {
      if (repeated) {
        results.push(notRun(call, STOPPED));
        continue;
      }
      if (matchRefused && ACTING.has(call.name)) {
        emit({ type: "refused", call, reason: "an earlier call of this turn was refused" });
        results.push(notRun(call, AFTER_REFUSED_MATCH));
        continue;
      }
      if (signal.aborted) {
        results.push(notRun(call, STOPPED));
        continue;
      }
      exceeded ??= budget.exceeded();
      if (exceeded) {
        results.push(notRun(call, OVER_BUDGET));
        continue;
      }
      budget.step();
      const unoffered =
        !call.error && !offered.some((t) => t.name === call.name)
          ? (opts.unoffered?.(call.name) ?? null)
          : null;
      if (unoffered) {
        emit({ type: "refused", call, reason: `${call.name} is not offered in this profile` });
        results.push({ id: call.id, name: call.name, isError: true, content: unoffered.content });
        if (namesMatch(call.args)) matchRefused = true;
        if (count(call, true)) repeated = call;
        continue;
      }
      // Only a tool the request offered and that is still offered now: one added by an earlier
      // call of the same turn joins from the next request (recorded-apis behaviour 54).
      const why = checkToolCall(call, offered) ?? checkToolCall(call, tools());
      if (why) {
        emit({ type: "refused", call, reason: why });
        results.push(notRun(call, `Not run: ${why}.`));
        if (namesMatch(call.args)) matchRefused = true;
        if (count(call, true)) repeated = call;
        continue;
      }
      emit({ type: "call", call });
      let result: ToolResult;
      try {
        const r = await runTool(call.name, call.args!, {
          signal,
        });
        result = { id: call.id, name: call.name, isError: !!r?.isError, content: r?.content ?? [] };
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        result = notRun(call, `The tool failed: ${why}`);
      }
      after = call;
      if (result.isError && namesMatch(call.args)) matchRefused = true;
      results.push(result);
      emit({ type: "result", call, result });
      if (count(call, isFinalRefusal(result))) repeated = call;
    }
    if (signal.aborted) return stopped();
    if (repeated) {
      const error = `stopped: ${repeated.name} was refused ${REPEAT_LIMIT} times in a row with the same arguments`;
      return { outcome: "error", messages, error };
    }
    // Stryker disable next-line ConditionalExpression: `false`: the next turn's first check finds it
    if (exceeded) return { outcome: "budget", messages, exceeded };
  }
}
