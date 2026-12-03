/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A standing allowance for writes of one operation (docs/specs/agent-apis.md behaviours 39 to 42
 * and 50, decisions 37, 42 and 43): whether a single write's question offers `m`, the shape a
 * later write must have to be covered, and the words of its log rows, notices and status bar
 * segment. The count of each allowance and its end with the grant are the gate's queue's
 * (agent/agent.mjs AgentQueue); ctl/agent-commands.mjs puts the offer in the question and checks
 * a later write against it. Nothing here reaches the network.
 */
import { PAY_PHRASES } from "../agent/agent-checkpoint.mjs";
import { encodeLiteral } from "./api-request.mjs";
import { shownPath } from "./openapi-index.mjs";

/** @import { ApiRequest } from "./api-request.mjs" */
/** @import { Operation } from "./openapi-index.mjs" */
/** @import { ApiService } from "../config/apis-file.mjs" */

/**
 * How many writes after the one asked an allowance covers (decision 37): fixed, half of a batch's
 * 20, since a batch's requests are each shown and these are not.
 */
export const ALLOWANCE_WRITES = 10;
/** A covered body may be twice the one asked, or this many characters when that is more. */
export const ALLOWANCE_MIN_BODY = 2000;

/**
 * Words of the writes least often undone or that reach other people (behaviour 50, decision
 * 42), matched with their endings: services use POST, PUT and PATCH for all of them.
 */
const LASTING_WORDS = Object.freeze([
  "delete",
  "remove",
  "destroy",
  "cancel",
  "revoke",
  "transfer",
  "archive",
  "merge",
  "publish",
  "invite",
  "send",
]);
/** Forms of those words, and of C6's, that are not a stem with an ending. */
const IRREGULAR = Object.freeze(["sent", "revocation", "revocations", "paid", "bought"]);
/** The endings a word of either list is matched with. */
const ENDINGS = Object.freeze([
  "",
  "s",
  "es",
  "d",
  "ed",
  "ing",
  "ings",
  "er",
  "ers",
  "ion",
  "ions",
  "ation",
  "ations",
  "al",
  "als",
  "ment",
  "ments",
  "able",
]);

/**
 * The words of an operation's id, path or summary: split at every character that is not a
 * letter and at every change of case (`addLabels`, `HTTPRequest`), folded to lower case.
 * @param {string} s
 */
export function wordsOf(s) {
  return s
    .normalize("NFKC")
    .replace(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu, " ")
    .split(/[^\p{L}\p{M}]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase().replace(/ß/g, "ss"));
}

/**
 * Whether `word` is `stem` with one of the endings: a final `e` may go before it (`removal`,
 * `merging`), and a final consonant may double (`cancelled`, `transferred`).
 * @param {string} word @param {string} stem
 */
function hasStem(word, stem) {
  const roots = new Set([stem]);
  if (stem.endsWith("e")) roots.add(stem.slice(0, -1));
  const last = stem.at(-1) ?? "";
  if (/[bcdfgklmnprstvz]/.test(last)) roots.add(stem + last);
  for (const root of roots) {
    if (word.startsWith(root) && ENDINGS.includes(word.slice(root.length))) return true;
  }
  return false;
}

/**
 * Whether the words hold `phrase` (one or more words), its last word with an ending.
 * @param {readonly string[]} words @param {string} phrase
 */
export function holds(words, phrase) {
  const parts = wordsOf(phrase);
  const last = parts.length - 1;
  for (let i = 0; i + last < words.length; i++) {
    if (
      parts.every((p, k) =>
        k === last ? hasStem(/** @type {string} */ (words[i + k]), p) : words[i + k] === p,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether an operation reads as a write that is least often undone, reaches other people, or
 * pays (behaviours 40 and 50): its id, path or summary holds a word of the list or a payment
 * phrase of mcp-checkpoints C6, as whole words with their endings. Like those phrases the list is
 * never complete (mcp-consequence K6): a doubt keeps the question, and `write_allowance = false`
 * remains for a service it does not fit.
 * @param {Pick<Operation, "id" | "path" | "summary">} op
 */
export function readsAsLasting(op) {
  return [op.id, op.path, op.summary].some((text) => {
    const words = wordsOf(text ?? "");
    if (words.some((w) => IRREGULAR.includes(w))) return true;
    return [...LASTING_WORDS, ...PAY_PHRASES].some((phrase) => holds(words, phrase));
  });
}

/**
 * The key of an allowance: the service by name and origin, and the operation, so that another
 * service's operation of the same id, or this one's after its base moved, is never covered.
 * @param {Pick<ApiService, "name" | "origin">} service @param {string} op
 */
export const writeKey = (service, op) => `api:${service.name}:${service.origin}:${op}`;

/**
 * What a write is shaped like, for decision 42: its service and operation, the operation's
 * method and path template, the path arguments in order with their values as the address holds
 * them, the query's parameter names, the body's top-level keys (null for no body) and its
 * length; `matched`: the address fits the operation's path, so the arguments were read from it.
 * @typedef {{ matched: boolean, key: string, service: string, op: string, method: string,
 *   path: string, args: { name: string, value: string }[], query: string[],
 *   body: string[] | null, chars: number }} WriteShape
 */

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** @param {string} s */
const decoded = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * The top-level keys of a body as the request sends it, sorted: a JSON object's keys, or a
 * form's field names before their first `[`.
 * @param {string | null} body
 * @returns {string[] | null}
 */
function bodyKeys(body) {
  if (body === null) return null;
  try {
    const v = JSON.parse(body);
    if (v && typeof v === "object" && !Array.isArray(v)) return Object.keys(v).sort();
  } catch {
    // A form body, which buildRequest makes from an object.
  }
  const names = body
    .split("&")
    .filter(Boolean)
    .map((pair) => decoded((pair.split("=")[0] ?? "").replace(/\+/g, " ")).split("[")[0] ?? "");
  return [...new Set(names)].sort();
}

/**
 * The shape of a write `request` of `op` sent to `service` (decision 42).
 * @param {Pick<Operation, "id" | "method" | "path" | "fixedQuery">} op
 * @param {Readonly<ApiRequest>} request
 * @param {Pick<ApiService, "name" | "origin" | "base">} service
 * @returns {WriteShape}
 */
export function writeShape(op, request, service) {
  const url = new URL(request.url);
  const basePath = service.base.slice(service.origin.length);
  const names = [...op.path.matchAll(/\{([^{}]*)\}/g)].map((m) => /** @type {string} */ (m[1]));
  // The literal parts as buildRequest writes them into the address (encodeLiteral), so that a
  // path with `|` or `[` in it still matches; one that does not match has no arguments to fix,
  // and is never covered (review of Delivery 13).
  const pattern = new RegExp(
    `^${escapeRe(basePath)}${op.path
      .split(/\{[^{}]*\}/)
      .map((part) => escapeRe(encodeLiteral(part)))
      .join("([^/]*)")}$`,
  );
  const m = pattern.exec(url.pathname);
  const args = names.map((name, i) => ({ name, value: m?.[i + 1] ?? "" }));
  // Two arguments in one segment (`/{a}.{b}`) split where the pattern guesses, so which value
  // is fixed would be a guess too (second review of Delivery 13): such a path is never covered.
  const guessed = op.path.split("/").some((segment) => (segment.match(/\{/g) ?? []).length > 1);
  return {
    matched: !!m && !guessed,
    key: writeKey(service, op.id),
    service: service.name,
    op: op.id,
    method: request.method,
    // With the path key's fixed query (behaviour 78): either changing is another operation.
    path: shownPath(op),
    args,
    query: [...new Set([...url.searchParams.keys()])].sort(),
    body: bodyKeys(request.body),
    chars: (request.body ?? "").length,
  };
}

/**
 * An allowance as `m` makes it, and as the question's `what.more` carries it: the shape of the
 * write that was asked (with the operation's method and path template, which the operation id
 * alone does not fix once the description is downloaded again or its file edited), what its hint
 * names (the fixed path arguments with their values, shown decoded, and the free one), and the
 * longest body it covers.
 * @typedef {{ key: string, service: string, origin: string, op: string, method: string,
 *   path: string, count: number, fixed: { name: string, value: string }[], free: string | null,
 *   args: { name: string, value: string }[], query: string[], body: string[] | null,
 *   maxChars: number }} AllowanceOffer
 */

/**
 * Whether a single write's question offers `m` (behaviours 39, 40 and 50), and what it would
 * allow: only under a grant, on a single write (never a batch's question) of a kept service whose
 * file does not set `write_allowance = false`, never for `DELETE` or an operation that reads as
 * lasting or paying.
 * @param {Pick<ApiService, "name" | "origin" | "base" | "writeAllowance" | "proposed">} service
 * @param {Pick<Operation, "id" | "method" | "path" | "summary">} op
 * @param {Readonly<ApiRequest>} request
 * @param {{ granted: boolean, tried: boolean, batch: boolean }} where  `granted`: the connection
 *   has a grant in force; `tried`: the service is tried, not kept
 * @returns {AllowanceOffer | null}
 */
export function allowanceOffer(service, op, request, { granted, tried, batch }) {
  if (request.read || !granted || tried || batch || !service.writeAllowance) return null;
  // A kept service an agent proposed has a description the agent chose, whose operation ids,
  // summaries and paths could steer clear of the word list: no `m` until `:api confirm`.
  if (service.proposed) return null;
  if (request.method === "DELETE" || readsAsLasting(op)) return null;
  const shape = writeShape(op, request, service);
  if (!shape.matched) return null;
  return {
    key: shape.key,
    service: service.name,
    origin: service.origin,
    op: op.id,
    method: shape.method,
    path: shape.path,
    count: ALLOWANCE_WRITES,
    fixed: shape.args.slice(0, -1).map((a) => ({ name: a.name, value: decoded(a.value) })),
    free: shape.args.at(-1)?.name ?? null,
    args: shape.args,
    query: shape.query,
    body: shape.body,
    maxChars: Math.max(2 * shape.chars, ALLOWANCE_MIN_BODY),
  };
}

/** @param {readonly string[] | null} a @param {readonly string[] | null} b */
const sameList = (a, b) =>
  a === null || b === null ? a === b : a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Whether a later write is covered by `allowance` (behaviours 41 and 50, decision 42): the same
 * service at the same origin and the same operation, with the method and path template it had
 * (the service's revision does not move when only its index does), the same top-level body
 * keys and query
 * parameter names, every path argument but the last with the value it had, and a body of at
 * most `maxChars`. Its values, and the last path argument, are free.
 * @param {Pick<AllowanceOffer, "key" | "method" | "path" | "args" | "query" | "body" | "maxChars">}
 *   allowance
 * @param {WriteShape} shape
 */
export function fitsAllowance(allowance, shape) {
  if (!shape.matched || shape.key !== allowance.key) return false;
  if (shape.method !== allowance.method || shape.path !== allowance.path) return false;
  if (!sameList(shape.query, allowance.query) || !sameList(shape.body, allowance.body)) {
    return false;
  }
  if (shape.args.length !== allowance.args.length) return false;
  const fixed = allowance.args.slice(0, -1);
  if (!fixed.every((a, i) => shape.args[i]?.name === a.name && shape.args[i]?.value === a.value)) {
    return false;
  }
  return shape.chars <= allowance.maxChars;
}

/**
 * Whether the allowance `held` (as `m` stored it, with the service's revision `rev` when its
 * question was made) covers the write `request` now (behaviours 41 and 50): the service is at
 * the same revision, the entry in force would still offer `m` for this write, and the write is
 * shaped like the one asked. The entry is checked again because a revision read late, or an
 * entry read before a wait, must not stand for the file as it is (review of Delivery 13).
 * @param {unknown} held
 * @param {Pick<ApiService, "name" | "origin" | "base" | "writeAllowance" | "proposed">} service
 *   the entry in force
 * @param {Pick<Operation, "id" | "method" | "path" | "summary">} op
 * @param {Readonly<ApiRequest>} request
 * @param {number} rev  the service's revision now
 */
export function coveredBy(held, service, op, request, rev) {
  if (!held || typeof held !== "object") return false;
  const a = /** @type {AllowanceOffer & { rev?: unknown }} */ (held);
  if (typeof a.rev !== "number" || a.rev !== rev) return false;
  if (!allowanceOffer(service, op, request, { granted: true, tried: false, batch: false })) {
    return false;
  }
  return fitsAllowance(a, writeShape(op, request, service));
}

/**
 * The `why` of a covered write's `:mcp log` row, after `allowed` (behaviour 42).
 * @param {string} op @param {number} n  which of the allowance's writes this is
 */
export const allowanceOutcome = (op, n) => `writes of ${op}, ${n} of ${ALLOWANCE_WRITES}`;

/**
 * A covered write's notice and transcript line (behaviour 42): the service, the method and the
 * whole address, with its number.
 * @param {Pick<ApiRequest, "service" | "method" | "url">} request @param {number} n
 */
export const allowanceNotice = (request, n) =>
  `${request.service} ${request.method} ${request.url} (allowed, ${n} of ${ALLOWANCE_WRITES})`;

/**
 * The status bar's agent segment while allowances are in force (behaviour 42): the one with the
 * fewest writes left, and how many more there are; null with none.
 * @param {readonly { left: number, data: unknown }[]} allowances
 */
export function allowanceStatus(allowances) {
  if (!allowances.length) return null;
  const first = [...allowances].sort((a, b) => a.left - b.left)[0];
  const d = /** @type {{ service?: unknown, op?: unknown }} */ (first?.data ?? {});
  const more = allowances.length > 1 ? ` +${allowances.length - 1}` : "";
  return `▲ ${String(d.service)} ${String(d.op)} ${first?.left} left${more}`;
}
