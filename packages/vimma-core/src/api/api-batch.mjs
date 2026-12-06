/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A batch of writes under one question (docs/specs/agent-apis.md behaviour 38, decisions 34 and
 * 44): its items built and checked before anything is asked, what its question, `:mcp request`
 * and each item's `:mcp log` row show, each reply's share of `max_chars`, and the result that says
 * what became of each item. ctl/agent-commands.mjs asks the gate once and sends the items one by
 * one through ApiHost; nothing here reaches the network.
 */
import { MAX_API_CALLS } from "../control/control.mjs";
import {
  ApiAgentError,
  WRITE_VALUE_COLUMNS,
  callWhat,
  escaped,
  requestText,
  shownName,
  shownValue,
  valueFits,
} from "./api-agent.mjs";
import { ApiRequestError, buildRequest } from "./api-request.mjs";
import { buildRecordedRequest } from "./recorded-request.mjs";

/** @import { ApiRequest } from "./api-request.mjs" */
/** @import { ApiIndex } from "./openapi-index.mjs" */
/** @import { ApiService } from "../config/apis-file.mjs" */

/** The most writes a batch holds (decision 34): its question stays readable whole. */
export const MAX_BATCH = MAX_API_CALLS;
/** How long a batch waits between the starts of two requests (decision 44). */
export const BATCH_PACE_MS = 1000;

/**
 * A batch's requests, each built and checked as a single write's is (behaviour 13), in order and
 * frozen; one item that fails refuses the whole batch before anything is asked, naming the item.
 * A read is refused: reads run under the grant one by one and gain nothing from a question
 * (decision 34). So is a body whose top-level fields the question could not all show.
 * @param {Pick<ApiService, "name" | "base" | "only" | "readOps" | "write">} service
 * @param {ApiIndex} index
 * @param {readonly { operation: unknown, args?: unknown, body?: unknown }[]} calls
 * @returns {readonly Readonly<ApiRequest>[]}
 * @throws {ApiAgentError}
 */
export function buildBatch(service, index, calls) {
  return batchOf(calls, (call) =>
    buildRequest(service, index, call.operation, { args: call.args, body: call.body }),
  );
}

/**
 * A recorded service's batch (docs/specs/recorded-apis.md behaviour 26): each item built and
 * checked as a single recorded call is (buildRecordedRequest, behaviour 23), with the same
 * refusals as buildBatch's.
 * @param {Pick<ApiService, "name" | "only" | "write"> & { site: string }
 *   & Partial<Pick<ApiService, "headers" | "defaults">>} service  `headers` and `defaults`: its
 *   kept values (recorded-apis behaviour 61)
 * @param {ApiIndex} index  the recorded description's (recorded-index.mjs)
 * @param {readonly { operation: unknown, args?: unknown, body?: unknown }[]} calls
 * @returns {readonly Readonly<ApiRequest>[]}
 * @throws {ApiAgentError}
 */
export function buildRecordedBatch(service, index, calls) {
  return batchOf(calls, (call) =>
    buildRecordedRequest(service, index, call.operation, { args: call.args, body: call.body }),
  );
}

/**
 * The items of a batch made by `build`, in order and frozen; a read, a request that does not
 * build and a body the question could not show refuse the batch, naming the item.
 * @param {readonly { operation: unknown, args?: unknown, body?: unknown }[]} calls
 * @param {(call: { operation: unknown, args?: unknown, body?: unknown }) => Readonly<ApiRequest>}
 *   build
 * @returns {readonly Readonly<ApiRequest>[]}
 */
function batchOf(calls, build) {
  const requests = calls.map((call, i) => {
    /** @type {Readonly<ApiRequest>} */
    let request;
    try {
      request = build(call);
      if (request.read) {
        throw new ApiAgentError(
          `${String(call.operation)} reads, and a batch holds writes only: call it on its own`,
        );
      }
      callWhat(request);
    } catch (e) {
      if (e instanceof ApiRequestError || e instanceof ApiAgentError) {
        throw new ApiAgentError(`calls[${i}]: ${e.message}`);
      }
      throw e;
    }
    return request;
  });
  return Object.freeze(requests);
}

/**
 * @typedef {{ count: number, method: string, url: string, host: string,
 *   fields: { name: string, value: string }[] }} BatchSummary
 *   A batch of one operation as its question sums it up (behaviour 51): the method and the
 *   address with each path or query argument that differs as `{name}`, then each top-level field
 *   of the body, and each argument that differs, with its one value, its range or its list.
 */

/** A path or query argument shown as it is: what the address carries unescaped. */
const PLAIN_ARG = /^[A-Za-z0-9_.~-]+$/;
/** A whole number as an argument's text: no sign but a minus, no leading zero. */
const WHOLE_ARG = /^(?:0|-?[1-9]\d{0,14})$/;

/**
 * The values of one field or argument across a batch as its summary shows them (behaviour 51):
 * once when they are all equal; as a range when they are whole numbers that follow each other
 * without a gap, in the batch's order; else as a list in that order, only when every value is
 * shown whole; null when a value would be cut, since the summary would then leave it out.
 * @param {readonly string[]} keys  each value as compared: equal keys are equal values
 * @param {readonly (number | null)[]} wholes  each value as a whole number, or null
 * @param {readonly string[]} shown  each value as the question shows it
 * @param {readonly boolean[]} fits  whether each is shown whole
 * @returns {string | null}
 */
function valuesText(keys, wholes, shown, fits) {
  if (keys.every((k) => k === keys[0])) return /** @type {string} */ (shown[0]);
  if (
    wholes.every(
      (w, i) => w !== null && (i === 0 || w === /** @type {number} */ (wholes[i - 1]) + 1),
    )
  ) {
    return `${wholes[0]}–${wholes[wholes.length - 1]}`;
  }
  return fits.every(Boolean) ? shown.join(", ") : null;
}

/**
 * The summary of a batch whose items are one operation with the same body keys and the same
 * argument names (behaviour 51, decision 44), or null when it has none: what is equal is said
 * once and what differs as a range or a list, and it is used only when it leaves nothing out.
 * The address is built by buildRequest itself, with a marker in place of each argument that
 * differs, and checked against every request's address, so that the summary shows the method
 * and the address each request goes to, as a single write's question does (behaviour 17). A
 * form body, an argument that differs and has a list of values, and an argument that differs
 * and has the name of a body key are not summed up.
 * @param {Pick<ApiService, "name" | "base" | "only" | "readOps" | "write">} service
 * @param {ApiIndex} index
 * @param {readonly { operation: unknown, args?: unknown, body?: unknown }[]} calls
 * @param {readonly Readonly<ApiRequest>[]} requests  buildBatch's, from these calls
 * @returns {BatchSummary | null}
 */
export function batchSummary(service, index, calls, requests) {
  const first = requests[0];
  if (!first || requests.length !== calls.length) return null;
  if (requests.some((r) => r.operation !== first.operation || r.method !== first.method)) {
    return null;
  }
  // The body each request sends, as parsed from the bytes that will be sent.
  /** @type {Record<string, unknown>[]} */
  const bodies = [];
  for (const r of requests) {
    if (r.body === null) {
      bodies.push({});
      continue;
    }
    if (r.contentType === "application/x-www-form-urlencoded") return null;
    /** @type {unknown} */
    let v;
    try {
      v = JSON.parse(r.body);
    } catch {
      return null;
    }
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    bodies.push(/** @type {Record<string, unknown>} */ (v));
  }
  const keysOf = (/** @type {object} */ o) => JSON.stringify(Object.keys(o).sort());
  const bodyKeys = Object.keys(/** @type {Record<string, unknown>} */ (bodies[0]));
  if (bodies.some((b) => keysOf(b) !== keysOf(/** @type {object} */ (bodies[0])))) return null;
  if (requests.some((r) => (r.body === null) !== (first.body === null))) return null;
  const args = calls.map(
    (c) =>
      /** @type {Record<string, unknown>} */ (c.args && typeof c.args === "object" ? c.args : {}),
  );
  const argNames = Object.keys(/** @type {Record<string, unknown>} */ (args[0]));
  if (args.some((a) => keysOf(a) !== keysOf(/** @type {object} */ (args[0])))) return null;

  /** @type {{ name: string, value: string }[]} */
  const fields = [];
  for (const key of bodyKeys) {
    const values = bodies.map((b) => b[key]);
    const text = valuesText(
      values.map((v) => JSON.stringify(v) ?? String(v)),
      values.map((v) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null)),
      values.map(shownValue),
      values.map(valueFits),
    );
    if (text === null) return null;
    fields.push({ name: shownName(key), value: text });
  }

  // Each argument that differs: its text as the address carries it before escaping.
  const differs = argNames.filter((name) => {
    const texts = args.map((a) => JSON.stringify(argText(a[name])));
    return texts.some((t) => t !== texts[0]);
  });
  const shownArgs = (/** @type {unknown} */ v) => {
    const t = argText(v);
    return typeof t === "string" ? (PLAIN_ARG.test(t) ? t : escaped(t)) : null;
  };
  // A body key with the name of an argument, changed or not, would read as that argument (and
  // the other way round), as the line names both alike (its review).
  if (argNames.some((name) => bodyKeys.includes(name))) return null;
  for (const name of differs) {
    const values = args.map((a) => a[name]);
    const shown = values.map(shownArgs);
    if (shown.some((v) => v === null)) return null;
    const texts = values.map((v) => /** @type {string} */ (argText(v)));
    const text = valuesText(
      texts,
      texts.map((t) => (WHOLE_ARG.test(t) ? Number(t) : null)),
      /** @type {string[]} */ (shown),
      shown.map((v) => /** @type {string} */ (v).length <= WRITE_VALUE_COLUMNS),
    );
    if (text === null) return null;
    // A parameter's name is printable ASCII the index admitted (letters, digits and
    // `_.-[]$@:~`), shown as the address's `{name}` shows it.
    fields.push({ name, value: text });
  }

  // The address with a marker in place of each argument that differs, built as the requests
  // were, then the markers named; it must give back every request's address exactly.
  const marker = (/** @type {number} */ i) => `Vimma${i}Differs${requests.length}x`;
  /** @type {Record<string, unknown>} */
  const marked = { ...args[0] };
  for (const [i, name] of differs.entries()) marked[name] = marker(i);
  let url;
  try {
    url = buildRequest(service, index, first.operation, {
      args: marked,
      body: /** @type {{ body?: unknown }} */ (calls[0]).body,
    }).url;
  } catch {
    return null;
  }
  for (const [i] of differs.entries()) {
    if (url.split(marker(i)).length !== 2) return null;
  }
  // Replaced by a function, so that a `$` in a name is never read as a replacement pattern.
  const template = differs.reduce((u, name, i) => u.replace(marker(i), () => `{${name}}`), url);
  const rebuilt = requests.every(
    (r, k) =>
      differs.reduce(
        (u, name, i) =>
          u.replace(marker(i), () => encodeURIComponent(String(argText(args[k]?.[name])))),
        url,
      ) === r.url,
  );
  // An argument whose text the address escapes otherwise than encodeURIComponent does (`!'()*`)
  // fails the check, and the batch is shown one numbered line a request.
  if (!rebuilt) return null;
  /** @type {BatchSummary} */
  const summary = {
    count: requests.length,
    method: first.method,
    url: template,
    host: new URL(first.url).host,
    fields,
  };
  // Its review: a summary of long lists can stand as tall as the numbered lines, whose list
  // opens so that no request waits behind a line the window cut (decision 44). It is used only
  // when it is at most twice the longest request's line, and the numbered lines are shown
  // otherwise.
  const longest = Math.max(
    ...requests.map((r) => {
      const w = callWhat(r);
      return `${w.method} ${w.url}  ${"write" in w ? fieldsText(w.write) : ""}`.length;
    }),
  );
  return summaryText(summary).length <= 2 * longest ? summary : null;
}

/**
 * An argument's text as its address carries it before escaping, or null for a list.
 * @param {unknown} v
 * @returns {string | null}
 */
function argText(v) {
  if (Array.isArray(v)) return v.length === 1 ? argText(v[0]) : null;
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean"
    ? String(v)
    : null;
}

/**
 * A write's top-level fields as its question shows them, or `no body`.
 * @param {{ fields: { name: string, value: string }[] }} write
 */
const fieldsText = (write) =>
  write.fields.map((f) => `${f.name} ${f.value}`).join(", ") || "no body";

/**
 * What a batch's question, notices and `:mcp log` row show (behaviour 38): the service, the
 * count, and each request numbered as a single write's question shows it, with every top-level
 * field cut at 40 columns (behaviour 17); `whole`, every request with its body whole, for
 * `:mcp request`. `write` marks it a write, which the gate asks every time with y and n only.
 * A batch of one operation is summed up instead (behaviour 51): `summary`, as batchSummary made
 * it from the same requests, which the question and the log row show in place of the numbered
 * lines. `long`: how many bodies are longer than LONG_BODY_CHARS, said once on the question
 * (behaviour 56).
 * @param {readonly Readonly<ApiRequest>[]} requests  as buildBatch made them
 * @param {{ token?: boolean, proposed?: string, batch?: number, summary?: BatchSummary,
 *   session?: string, signIn?: "conversation" | "workspace", age?: string | null }}
 *   [options]  `token`, `proposed`, `session`, `signIn` and `age` as callWhat takes them (a
 *   recorded service's batch names the sign-in its requests use and an old description's age,
 *   docs/specs/recorded-apis.md behaviours 26 and 31); `batch`: the batch's number this session,
 *   which its log row names as its items' rows do
 */
export function batchWhat(
  requests,
  { token = false, proposed, batch, summary, session, signIn, age } = {},
) {
  const items = requests.map((r) => {
    const w = callWhat(r);
    // buildBatch admits writes only, whose what holds their fields.
    const write = "write" in w ? w.write : { fields: [], more: 0 };
    return { method: w.method, url: w.url, host: w.host, service: w.service, write };
  });
  const first = /** @type {(typeof items)[number]} */ (items[0]);
  const named = proposed === undefined ? first.service : `${first.service} (proposed)`;
  const lines = summary
    ? [summaryText(summary)]
    : items.map((w, i) => `${i + 1}. ${w.method} ${w.url}  ${fieldsText(w.write)}`);
  const long = items.filter((w) => "long" in w.write).length;
  const headers = requests.some((r) => r.headers?.length);
  return {
    service: first.service,
    host: first.host,
    ...(token ? { token: true } : {}),
    ...(proposed === undefined ? {} : { proposed: true, base: proposed }),
    ...(session === undefined
      ? {}
      : { session, signIn: signIn ?? "workspace", ...(age ? { age } : {}) }),
    write: true,
    count: items.length,
    batch: items.map((w) => ({ method: w.method, url: w.url, host: w.host, write: w.write })),
    ...(summary ? { summary } : {}),
    ...(long ? { long } : {}),
    ...(headers ? { headers: true } : {}),
    detail: `${batch === undefined ? "" : `batch ${batch}: `}${named} ${items.length} requests: ${lines.join(" · ")}`,
    whole: batchText(requests),
  };
}

/**
 * A batch's summary as its log row says it (behaviour 51), in the words of its question.
 * @param {BatchSummary} summary
 */
const summaryText = (summary) =>
  `${summary.count}× ${summary.method} ${summary.url}  ` +
  (summary.fields.map((f) => `${f.name} ${f.value}`).join(" · ") || "no body");

/** The most keys a connection holds for writes that may be sent again (behaviour 51). */
const MAX_HELD_KEYS = 100;
/** The most characters of the requests a connection's held keys are kept by. */
const MAX_HELD_CHARS = 2 * 1024 * 1024;

/**
 * The idempotency keys of writes whose outcome is unknown (behaviour 51, decision 44). A request
 * of an operation that declares `Idempotency-Key` gets a new key, unless the same connection
 * sent the byte-identical request before and that one ended without an answer (an unknown
 * outcome) or with a status of 500 or above: it then gets that key again, so that the service
 * carries out the write at most once. A request that was answered gets a new key the next time,
 * so that two writes meant to be alike are both carried out. The key is a random value from
 * `make`, which names nothing of the user's.
 */
export class IdempotencyKeys {
  /** @param {() => string} make */
  constructor(make) {
    this.make = make;
    /** @type {Map<unknown, Map<string, string>>} by connection, then the request's bytes */
    this.held = new Map();
  }

  /**
   * The key to send with `request`, or undefined when its operation declares none.
   * @param {unknown} owner  the connection @param {Readonly<ApiRequest>} request
   */
  key(owner, request) {
    if (!request.idempotent) return undefined;
    return this.held.get(owner)?.get(bytesOf(request)) ?? this.make();
  }

  /**
   * What became of the request sent with `key`: kept for a byte-identical retry after an
   * unknown outcome or a status of 500 or above, forgotten after any other answer or none.
   * @param {unknown} owner @param {Readonly<ApiRequest>} request @param {string | undefined} key
   * @param {{ unknown?: boolean, status?: number }} outcome
   */
  settle(owner, request, key, { unknown = false, status }) {
    if (!request.idempotent || key === undefined) return;
    // Its review: a try that never reached the service (a name that did not resolve, a refusal
    // before the request was written, a change of the service) leaves a held key as it was.
    if (!unknown && status === undefined) return;
    const bytes = bytesOf(request);
    let held = this.held.get(owner);
    if (unknown || (status !== undefined && status >= 500)) {
      if (!held) this.held.set(owner, (held = new Map()));
      held.delete(bytes);
      held.set(bytes, key);
      // The oldest goes first; a connection that sends many failing writes keeps the latest,
      // within a count and the characters of the requests they are kept by (its review).
      let chars = 0;
      for (const k of held.keys()) chars += k.length;
      for (const k of held.keys()) {
        if (held.size <= MAX_HELD_KEYS && chars <= MAX_HELD_CHARS) break;
        if (k === bytes) break;
        held.delete(k);
        chars -= k.length;
      }
      return;
    }
    held?.delete(bytes);
    if (held?.size === 0) this.held.delete(owner);
  }

  /** The connection closed: its keys go with it. @param {unknown} owner */
  forget(owner) {
    this.held.delete(owner);
  }
}

/**
 * A request's bytes as sent, but for the headers Vimma adds, and the service it goes through, so
 * that two services with one base (two accounts) never share a key (its review).
 * @param {Readonly<ApiRequest>} r
 */
const bytesOf = (r) =>
  `${r.service}\n${r.method} ${r.url}\n${r.contentType ?? ""}\n${r.body ?? ""}`;

/**
 * Every request of a batch as `:mcp request` shows it (behaviour 38): numbered, its method and
 * whole address, then its body whole as a single write's (requestText).
 * @param {readonly Readonly<ApiRequest>[]} requests
 */
export function batchText(requests) {
  return requests.map((r, i) => `${i + 1}. ${r.method} ${r.url}\n${requestText(r)}`).join("\n\n");
}

/**
 * One item's `:mcp log` row (behaviour 38): the single write's, and the batch it belongs to.
 * @template {{ detail: string }} W
 * @param {W} what  callWhat's
 * @param {{ batch: number, index: number, count: number }} at  the batch's number this session,
 *   and the item's place in it, from 1
 * @returns {W}
 */
export function batchItemWhat(what, { batch, index, count }) {
  // First, so that the log's cut of a long row at 120 columns keeps it.
  return { ...what, detail: `batch ${batch}, ${index} of ${count}: ${what.detail}` };
}

/**
 * Each reply's share of the batch's cap: the replies together are held to `max_chars`, shared
 * equally among the items (behaviour 38).
 * @param {number} cap  the batch's, as replyCap makes it @param {number} n  its items
 */
export const batchCap = (cap, n) => Math.max(1, Math.floor(cap / n));

/**
 * @typedef {{ header: string, body: string, status: number, retryAfter?: string,
 *   problem?: string }} ItemReply
 * @typedef {{ status: number, ms: number }} Waited
 * @typedef {{ kind: "sent", result: ItemReply, waited?: Waited }
 *   | { kind: "failed", result: ItemReply, error?: undefined, waited?: Waited }
 *   | { kind: "failed", error: string, result?: undefined, waited?: Waited }
 *   | { kind: "unknown", error: string, waited?: Waited }
 *   | { kind: "not-sent" }} BatchItem
 *   `sent`: answered below 400; `failed`: answered 400 or above (with the reply), or refused
 *   before it went out (with the reason); `unknown`: sent and not answered (decision 44);
 *   `not-sent`: after the item that stopped the batch. `waited`: the item was refused with
 *   `status`, waited `ms` and was sent once more (behaviour 51)
 */

/** @param {ItemReply} r */
const replyLine = (r) =>
  `${r.header}${r.retryAfter ? ` · Retry-After ${r.retryAfter}` : ""}${r.problem ? ` · ${r.problem}` : ""}`;

/**
 * A batch's result (behaviour 38): a summary, then one header line an item, in order, saying
 * `sent` with the status and the reply inside the delimiters, `failed` with the reason (and the
 * reply, which usually says what was wrong), `outcome unknown`, or `not sent`; `complete` when
 * every item was sent and answered below 400.
 * @param {readonly BatchItem[]} items
 * @returns {{ summary: string, items: { header: string, body?: string }[], complete: boolean }}
 */
export function batchResult(items) {
  const n = items.length;
  const lines = items.map((it, i) => {
    if (it.kind === "not-sent") return { header: `${i + 1}. not sent` };
    // Behaviour 51: an item sent once more after the wait its refusal named says so.
    const after = it.waited
      ? ` after a wait of ${Math.ceil(it.waited.ms / 1000)} s (${it.waited.status})`
      : "";
    const k = `${i + 1}.`;
    if (it.kind === "sent")
      return { header: `${k} sent${after}: ${replyLine(it.result)}`, body: it.result.body };
    if (it.kind === "failed" && it.result) {
      return { header: `${k} failed${after}: ${replyLine(it.result)}`, body: it.result.body };
    }
    if (it.kind === "failed") return { header: `${k} failed${after}: ${it.error}` };
    return { header: `${k}${after ? ` (sent again${after})` : ""} ${it.error}` };
  });
  const stop = items.findIndex((it) => it.kind !== "sent");
  if (stop < 0) return { summary: `all ${n} requests sent`, items: lines, complete: true };
  const at = /** @type {BatchItem} */ (items[stop]);
  const why =
    at.kind === "unknown" ? "outcome unknown" : at.kind === "failed" ? "failed" : "not sent";
  return {
    summary:
      `the batch stopped at request ${stop + 1} of ${n} (${why}): ${stop} sent before it, ` +
      `${n - stop - 1} not sent`,
    items: lines,
    complete: false,
  };
}
