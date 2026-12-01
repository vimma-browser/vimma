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
import { ApiAgentError, callWhat, requestText } from "./api-agent.mjs";
import { ApiRequestError, buildRequest } from "./api-request.mjs";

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
  const requests = calls.map((call, i) => {
    /** @type {Readonly<ApiRequest>} */
    let request;
    try {
      request = buildRequest(service, index, call.operation, { args: call.args, body: call.body });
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
 * @param {readonly Readonly<ApiRequest>[]} requests  as buildBatch made them
 * @param {{ token?: boolean, proposed?: string, batch?: number }} [options]  `token` and
 *   `proposed` as callWhat takes them; `batch`: the batch's number this session, which its log
 *   row names as its items' rows do
 */
export function batchWhat(requests, { token = false, proposed, batch } = {}) {
  const items = requests.map((r) => {
    const w = callWhat(r);
    // buildBatch admits writes only, whose what holds their fields.
    const write = "write" in w ? w.write : { fields: [], more: 0 };
    return { method: w.method, url: w.url, host: w.host, service: w.service, write };
  });
  const first = /** @type {(typeof items)[number]} */ (items[0]);
  const named = proposed === undefined ? first.service : `${first.service} (proposed)`;
  const lines = items.map((w, i) => `${i + 1}. ${w.method} ${w.url}  ${fieldsText(w.write)}`);
  return {
    service: first.service,
    host: first.host,
    ...(token ? { token: true } : {}),
    ...(proposed === undefined ? {} : { proposed: true, base: proposed }),
    write: true,
    count: items.length,
    batch: items.map((w) => ({ method: w.method, url: w.url, host: w.host, write: w.write })),
    detail: `${batch === undefined ? "" : `batch ${batch}: `}${named} ${items.length} requests: ${lines.join(" · ")}`,
    whole: batchText(requests),
  };
}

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
 * @typedef {{ kind: "sent", result: ItemReply }
 *   | { kind: "failed", result: ItemReply, error?: undefined }
 *   | { kind: "failed", error: string, result?: undefined }
 *   | { kind: "unknown", error: string }
 *   | { kind: "not-sent" }} BatchItem
 *   `sent`: answered below 400; `failed`: answered 400 or above (with the reply), or refused
 *   before it went out (with the reason); `unknown`: sent and not answered (decision 44);
 *   `not-sent`: after the item that stopped the batch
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
    const k = i + 1;
    if (it.kind === "sent")
      return { header: `${k}. sent: ${replyLine(it.result)}`, body: it.result.body };
    if (it.kind === "failed" && it.result) {
      return { header: `${k}. failed: ${replyLine(it.result)}`, body: it.result.body };
    }
    if (it.kind === "failed") return { header: `${k}. failed: ${it.error}` };
    if (it.kind === "unknown") return { header: `${k}. ${it.error}` };
    return { header: `${k}. not sent` };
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
