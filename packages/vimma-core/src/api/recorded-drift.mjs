/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The drift signals of a recorded operation (docs/specs/recorded-apis.md behaviour 29): what in a
 * call's reply says the site no longer answers as it did when it was recorded. Signals only:
 * whether one marks the operation stale at once is the caller's policy (services/ApiHost.sys.mjs).
 * A detail is made of the recorded shape and the status alone, never of the reply's text. The
 * shape's names (field names, the GraphQL name, the operation id in staleError) came from the
 * site too, held to readDescription's patterns, so the caller treats these texts as it treats any
 * recorded name: untrusted, escaped in a question (the spec's Security section).
 */

import { MAX_REPLY_BYTES, readsAsJson } from "./api-reply.mjs";
import { retryAfterMs } from "./api-rate.mjs";

/** @typedef {"status" | "not-json" | "field" | "persisted-query" | "graphql-document"} DriftSignal */

/** @import { GraphqlShape } from "./recorded-description.mjs" */

/**
 * What driftOf needs of a recorded operation: `Pick<RecordedCall, "status" | "replyTop" |
 * "replyAlways" | "seen" | "graphql">` of recorded-index.mjs, declared here until that module is
 * in.
 * @typedef {object} DriftShape
 * @property {number} status  the status last seen in the recording
 * @property {"object" | "array" | "other"} replyTop
 * @property {readonly string[]} replyAlways  the top-level names every seen reply held
 * @property {number} [seen]  the requests the recording saw; absent: FIELDS_SEEN or more
 * @property {GraphqlShape} [graphql]  present for a GraphQL operation
 */

/**
 * Requests of an operation the recording must have seen before the top-level names its replies
 * all held count, for drift, as fields the site always sends (behaviour 29): one or two say little
 * of that, and an operation recorded once would hold every field of its one reply.
 */
export const FIELDS_SEEN = 3;

/** The error code and message an unknown persisted query answers with (Apollo's). */
const PQ_CODE = "PERSISTED_QUERY_NOT_FOUND";
const PQ_MESSAGE = "PersistedQueryNotFound";

/** @param {unknown} value @returns {"object" | "array" | "other"} */
const topOf = (value) =>
  Array.isArray(value) ? "array" : value !== null && typeof value === "object" ? "object" : "other";
const TOP_WORDS = { object: "an object", array: "an array", other: "a single value" };

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => topOf(value) === "object";

/**
 * Whether a GraphQL reply's `errors` say the persisted query is unknown (phase 0, finding 4).
 * @param {unknown} reply
 */
function persistedQueryMissing(reply) {
  if (!isObject(reply) || !Array.isArray(reply.errors)) return false;
  return reply.errors.some(
    (e) =>
      isObject(e) &&
      (e.message === PQ_MESSAGE || (isObject(e.extensions) && e.extensions.code === PQ_CODE)),
  );
}

/** The error codes a GraphQL server answers a document it cannot parse or validate with (Apollo's). */
const DOCUMENT_CODES = ["GRAPHQL_VALIDATION_FAILED", "GRAPHQL_PARSE_FAILED"];

/**
 * Whether a GraphQL reply's `errors` say the server rejects the document itself, which is the
 * recording's and never the agent's (decision 58).
 * @param {unknown} reply
 */
function documentRejected(reply) {
  if (!isObject(reply) || !Array.isArray(reply.errors)) return false;
  return reply.errors.some(
    (e) =>
      isObject(e) &&
      isObject(e.extensions) &&
      DOCUMENT_CODES.includes(/** @type {string} */ (e.extensions.code)),
  );
}

/**
 * What in a call's reply says the operation no longer matches (behaviour 29), or null.
 * "persisted-query": a GraphQL reply, of any status, whose `errors` hold the code
 * PERSISTED_QUERY_NOT_FOUND or the message PersistedQueryNotFound (phase 0, finding 4);
 * "not-json"; "field": a name of `replyAlways` is missing from a reply of the recorded status
 * class (of an operation seen FIELDS_SEEN times or more), or the reply is of another kind
 * (object, array, single value) than recorded; "status":
 * another status class. A 429, a 529 and a reply with a Retry-After that reads as one are
 * back-off (agent-apis behaviour 48), never drift; a Retry-After that does not read is absent, as
 * behaviour 48 reads it, so that a malformed one on every reply hides no drift. The caller pauses
 * on backOffOf's other signals (spent rate headers) before it asks driftOf. A 401 or a 403,
 * JSON or not, is never drift either. A reply that is not JSON is "not-json" whatever its other
 * status, so that the caller, which has the status, can tell a challenge from a JSON error.
 * @param {DriftShape} recorded
 * @param {{ status: number, contentType: string, text: string, retryAfter?: string }} reply
 * @returns {{ signal: DriftSignal, detail: string } | null}
 */
export function driftOf(recorded, reply) {
  if (reply.status === 429 || reply.status === 529) return null;
  if (retryAfterMs(reply.retryAfter, 0) !== null) return null;
  // An expired or missing sign-in is no change of the site: the caller says to sign in on the
  // site's pages (behaviour 29, gap G2).
  if (reply.status === 401 || reply.status === 403) return null;
  /** @type {unknown} */
  let value;
  try {
    if (!readsAsJson(reply.contentType, reply.text, MAX_REPLY_BYTES)) {
      throw new TypeError("not JSON");
    }
    value = JSON.parse(reply.text);
  } catch {
    return { signal: "not-json", detail: "the reply is not JSON" };
  }
  if (recorded.graphql && persistedQueryMissing(value)) {
    return {
      signal: "persisted-query",
      detail: `the site no longer knows the persisted query of ${recorded.graphql.name}`,
    };
  }
  const otherClass = Math.floor(reply.status / 100) !== Math.floor(recorded.status / 100);
  if (recorded.graphql && otherClass && documentRejected(value)) {
    return {
      signal: "graphql-document",
      detail: `the site no longer accepts the document of ${recorded.graphql.name}`,
    };
  }
  if (otherClass) {
    return { signal: "status", detail: `status ${reply.status}, recorded ${recorded.status}` };
  }
  const top = topOf(value);
  if (top !== recorded.replyTop) {
    return {
      signal: "field",
      detail: `the reply is ${TOP_WORDS[top]}, recorded ${TOP_WORDS[recorded.replyTop]}`,
    };
  }
  if (isObject(value) && (recorded.seen ?? FIELDS_SEEN) >= FIELDS_SEEN) {
    const missing = recorded.replyAlways.find((name) => !Object.hasOwn(value, name));
    if (missing !== undefined) return { signal: "field", detail: `the reply has no ${missing}` };
  }
  return null;
}

/**
 * Whether a covered write's reply fits the description (behaviour 39), so that its allowance
 * stays: a status below 400, no drift signal of driftOf (one reply of another status class
 * included, which marks nothing stale but ends the allowance), every name of `replyAlways`
 * whatever the operation's seen count, since ending an allowance costs a question and no new
 * recording, and for a GraphQL operation no `errors` at the top level, whatever the status,
 * since a GraphQL server reports a refused mutation with a 200.
 * @param {DriftShape} recorded
 * @param {{ status: number, contentType: string, text: string, retryAfter?: string }} reply
 */
export function replyFits(recorded, reply) {
  const every = { ...recorded, seen: FIELDS_SEEN };
  if (reply.status >= 400 || driftOf(every, reply) !== null) return false;
  if (!recorded.graphql) return true;
  // driftOf read it as JSON already.
  const value = JSON.parse(reply.text);
  return !(isObject(value) && Object.hasOwn(value, "errors"));
}

/** Replies of another status class in a row that mark an operation stale (gap G2, decided). */
export const STALE_RUN = 3;

/**
 * What one reply does to its operation's mark (behaviour 29, decision 14): a reply of the recorded
 * status class that is not JSON and an unknown persisted query mark it at once; a reply of another
 * status class counts towards STALE_RUN in a row, JSON or not, since one wrong id (a 404),
 * argument (a 422) or a passing outage (a 502) is no change of the site, and many sites and
 * proxies answer those with an HTML page; so does a reply without a field or of another kind,
 * since an argument that selects fewer fields (`include`, `sections`) leaves fields out; a reply
 * of the recorded class that fits starts the count again; a 401, a 403 and a back-off, for which
 * driftOf says nothing, leave the count as it is. A 4xx to a call that carried a value the agent
 * chose (`agentArgs`) leaves it as it is too, whatever its body (decision 58): the site refused
 * that value, and an agent that tries arguments must not wear out an operation that the site
 * still serves. An unknown persisted query still marks at once, since it names the recorded hash,
 * and a GraphQL document the server no longer validates still counts, since it is the recording's.
 * @param {number} run  replies of another status class in a row before this one
 * @param {{ signal: DriftSignal } | null} drift  driftOf's of this reply
 * @param {number} status  this reply's @param {number} recordedStatus  the operation's
 * @param {{ agentArgs?: boolean }} [call]  `agentArgs`: the request carried a path argument, a
 *   query parameter, a body field or a variable the agent chose (recorded-request.mjs)
 * @returns {{ stale: boolean, run: number }}
 */
export function driftStep(run, drift, status, recordedStatus, call = {}) {
  const same = Math.floor(status / 100) === Math.floor(recordedStatus / 100);
  if (drift === null) return { stale: false, run: same ? 0 : run };
  // Of another class than the recorded one: an operation recorded with a 4xx keeps the rules of
  // its own class.
  const refusedArgument = call?.agentArgs === true && !same && status >= 400 && status < 500;
  // A GraphQL document the server rejects is the recording's, so it counts whatever the agent
  // chose; an unknown persisted query names the recorded hash and marks at once.
  const recordings = drift.signal === "persisted-query" || drift.signal === "graphql-document";
  if (refusedArgument && !recordings) return { stale: false, run };
  const counted =
    drift.signal === "status" ||
    drift.signal === "field" ||
    drift.signal === "graphql-document" ||
    (drift.signal === "not-json" && !same);
  if (!counted) return { stale: true, run };
  return { stale: run + 1 >= STALE_RUN, run: run + 1 };
}

/**
 * The tool error of a stale operation: it no longer matches the site, use the pages.
 * @param {string} name  the service's @param {string} operation  its id
 */
export const staleError = (name, operation) =>
  `${operation} of ${name} no longer matches the site: Vimma refuses it until the user records ` +
  `${name} again (:api record ${name}). Use the site's pages`;

/**
 * `:api`'s `stale (2 operations)`.
 * @param {number} count
 */
export const staleText = (count) => `stale (${count} operation${count === 1 ? "" : "s"})`;
