/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Where a derived value comes from (docs/specs/recorded-apis.md behaviour 27, decision 12). A
 * header a page's script set is derived when, in every request of its operation that carried
 * it, its value equalled a cookie sent with that request, or a string field of an earlier 2xx
 * JSON reply of a read. The description then names the source (`X-CSRF-Token: field csrfToken of
 * get-session`) and never the value, because such a value is a credential with a short life
 * (behaviour 10, decision 5); a call fetches it fresh (derivedHeaders).
 *
 * Finding the source compares values, so DerivedTracker holds the values it compares, in the
 * parent process's memory during the recording only (behaviour 13), until RecordingShapes'
 * clear(). What it returns holds names only: a header's, a cookie's, an operation id and a field
 * path that the source's reply shape already names.
 *
 * Pure: RecordingShapes (recorded-shape.mjs) feeds it each observed request.
 */
import { tokenHeaderProblem } from "../config/apis-file.mjs";

/**
 * @import { DerivedValue, FieldShape, RecordedOperation } from "./recorded-description.mjs"
 */

/**
 * The shortest value matched: a short value (`en`, `1`, `true`) equals some field by chance, and
 * an anti-forgery token is long.
 */
export const MIN_DERIVED_CHARS = 8;
/** The longest value matched, and sent: room for a signed token, not for a page's data. */
export const MAX_DERIVED_CHARS = 4096;

/**
 * A value that can be matched and sent as a header's value as it is: printable ASCII without a
 * space, so that no line break can start another header (as apis-file's header values).
 */
const VALUE = new RegExp(`^[\\x21-\\x7e]{${MIN_DERIVED_CHARS},${MAX_DERIVED_CHARS}}$`);
/** A cookie's name, an RFC 6265 token (recorded-description.mjs's COOKIE_NAME). */
const COOKIE_NAME = /^[!#$%&'*+\-.^`|~\w]{1,128}$/;
/** One name of a field path (recorded-description.mjs's PATH_PART). */
const PATH_PART = /^[A-Za-z_$][\w$-]{0,63}$/;
/** The levels of a field path (DerivedValue). */
const PATH_LEVELS = 3;
/** The cookies of one request that are compared. */
const MAX_COOKIES = 128;
/** The string fields of one reply that are indexed. */
const MAX_REPLY_STRINGS = 256;
/** The values indexed across the recording; the oldest go first. */
const MAX_INDEXED = 4096;
/** The sources one value keeps; a value many fields share names none of them well. */
const MAX_SOURCES = 8;

/** The separator of a candidate's parts; no name or key holds it. */
const SEP = "\u0000";

/** @param {unknown} value */
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether a cookie's name reads as data rather than as the site's chosen name: more than four
 * digits, or a run of twelve hex characters with a digit (`sess_8f3a9c2e7b1d4f60`). Such a name
 * may hold an account's or a session's id, which the description must not.
 * @param {string} name
 */
function nameLooksLikeData(name) {
  if ((name.match(/\d/g) ?? []).length > 4) return true;
  return [...name.matchAll(/[0-9a-fA-F]{12,}/g)].some((m) => /\d/.test(m[0]));
}

/**
 * The cookies of a Cookie header's text, name to value; the first of a name wins, as a server
 * reading the header from the left does.
 * @param {string} text
 * @returns {Map<string, string>}
 */
function cookiesOf(text) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const pair of text.split(";")) {
    if (out.size >= MAX_COOKIES) break;
    const at = pair.indexOf("=");
    if (at < 0) continue;
    const name = pair.slice(0, at).trim();
    let value = pair.slice(at + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    if (!out.has(name)) out.set(name, value);
  }
  return out;
}

/**
 * The string fields of a JSON reply to PATH_LEVELS levels of objects, path to value. Arrays are
 * not entered: a path names one value.
 * @param {unknown} reply
 * @returns {[string, string][]}
 */
function stringsOf(reply) {
  /** @type {[string, string][]} */
  const out = [];
  /** @param {unknown} value @param {string[]} path */
  const walk = (value, path) => {
    if (out.length >= MAX_REPLY_STRINGS || !isRecord(value)) return;
    for (const [name, inner] of Object.entries(/** @type {object} */ (value))) {
      if (!PATH_PART.test(name)) continue;
      const at = [...path, name];
      if (typeof inner === "string") {
        if (VALUE.test(inner) && out.length < MAX_REPLY_STRINGS) out.push([at.join("."), inner]);
      } else if (at.length < PATH_LEVELS) walk(inner, at);
    }
  };
  walk(reply, []);
  return out;
}

/**
 * The shape at a field path of a reply's fields, or undefined.
 * @param {Record<string, FieldShape>} reply @param {string} field
 * @returns {FieldShape | undefined}
 */
function shapeAt(reply, field) {
  /** @type {FieldShape | undefined} */
  let shape = reply;
  for (const name of field.split(".")) {
    if (!isRecord(shape) || !Object.hasOwn(/** @type {object} */ (shape), name)) return undefined;
    shape = /** @type {Record<string, FieldShape>} */ (shape)[name];
  }
  return shape;
}

/**
 * What a header of one operation was seen matching. `candidates` holds the sources that matched
 * in every request that carried the header: `c<SEP><cookie>` or `r<SEP><key><SEP><field>`.
 * @typedef {{ name: string, candidates: Set<string> }} Evidence
 */

/**
 * The values a recording compares, and what each script-set header matched. Keyed by the
 * operation keys RecordingShapes gives at observe time; `sources` maps them to final ids.
 */
export class DerivedTracker {
  /** operation key, then lower-case header name. @type {Map<string, Map<string, Evidence>>} */
  #evidence = new Map();
  /** A reply's string value to the sources that held it, latest last. @type {Map<string, string[]>} */
  #index = new Map();

  /**
   * Takes one request of the recording, in the order observed.
   * @param {object} request
   * @param {string} request.op  the operation's key at observe time
   * @param {boolean} request.read  a read by its method or GraphQL type, with a 2xx reply
   * @param {[string, string][]} request.headers  the headers the page's script set, as sent
   * @param {string} request.cookie  the Cookie header's text, "" when none
   * @param {unknown} request.reply  the parsed JSON reply, or undefined when it is not one
   */
  request({ op, read, headers, cookie, reply }) {
    const cookies = cookiesOf(cookie);
    /** @type {Map<string, Evidence>} */
    const forOp = this.#evidence.get(op) ?? new Map();
    for (const [name, value] of headers) {
      const lower = name.toLowerCase();
      /** @type {Set<string>} */
      const found = new Set();
      if (VALUE.test(value)) {
        for (const [cookieName, cookieValue] of cookies) {
          if (cookieValue === value) found.add(`c${SEP}${cookieName}`);
        }
        for (const source of this.#index.get(value) ?? []) found.add(`r${SEP}${source}`);
      }
      const old = forOp.get(lower);
      if (old) old.candidates = new Set([...old.candidates].filter((c) => found.has(c)));
      else forOp.set(lower, { name, candidates: found });
    }
    if (forOp.size > 0) this.#evidence.set(op, forOp);
    if (!read) return;
    for (const [field, value] of stringsOf(reply)) {
      const source = `${op}${SEP}${field}`;
      const list = (this.#index.get(value) ?? []).filter((s) => s !== source);
      list.push(source);
      // Re-inserted, so that the Map's order is the order last seen and the oldest go first.
      this.#index.delete(value);
      this.#index.set(value, list.slice(-MAX_SOURCES));
      if (this.#index.size > MAX_INDEXED) {
        this.#index.delete(/** @type {string} */ (this.#index.keys().next().value));
      }
    }
  }

  /**
   * Each operation's derived values, names only. A source must be a callable read of
   * `operations` other than the operation itself, whose reply shape names the field as a string,
   * and whose own derived values are cookies only (a call fetches one read, never a chain); a
   * cookie is preferred to a read, since it needs no call. Every request of an operation that
   * carried the header, across the keys merged into it, must have matched the same source.
   * @param {readonly RecordedOperation[]} operations  the description's, without `derived`
   * @param {ReadonlyMap<string, string>} idOf  operation key at observe time to final id
   * @returns {Map<string, DerivedValue[]>}  by operation id, sorted by header name; none: absent
   */
  sources(operations, idOf) {
    const byId = new Map(operations.map((op) => [op.id, op]));
    /** id, then lower-case header name. @type {Map<string, Map<string, Evidence>>} */
    const merged = new Map();
    for (const [key, headers] of this.#evidence) {
      const id = idOf.get(key);
      if (id === undefined || !byId.has(id)) continue;
      const forId = merged.get(id) ?? new Map();
      merged.set(id, forId);
      for (const [lower, { name, candidates }] of headers) {
        /** @type {Set<string>} */
        const resolved = new Set();
        for (const c of candidates) {
          if (c.startsWith(`c${SEP}`)) {
            resolved.add(c);
            continue;
          }
          const [, sourceKey, field] = c.split(SEP);
          const sourceId = idOf.get(/** @type {string} */ (sourceKey));
          if (sourceId !== undefined) resolved.add(`r${SEP}${sourceId}${SEP}${field}`);
        }
        const old = forId.get(lower);
        if (old) old.candidates = new Set([...old.candidates].filter((c) => resolved.has(c)));
        else forId.set(lower, { name, candidates: resolved });
      }
    }
    /** @type {Map<string, DerivedValue[]>} */
    const first = new Map();
    for (const [id, headers] of merged) {
      const target = /** @type {RecordedOperation} */ (byId.get(id));
      /** @type {DerivedValue[]} */
      const list = [];
      for (const [lower, { candidates }] of headers) {
        const header = target.headers.find((h) => h.toLowerCase() === lower);
        if (header === undefined || tokenHeaderProblem(header) !== null) continue;
        const choice = this.#choose(id, candidates, byId);
        if (choice) list.push({ header, from: choice });
      }
      if (list.length > 0) first.set(id, list);
    }
    // A read whose own value comes from another read is no source: D1b makes one call.
    /** @type {Map<string, DerivedValue[]>} */
    const out = new Map();
    for (const [id, list] of first) {
      const kept = list.filter(
        ({ from }) =>
          !("operation" in from) ||
          !(first.get(from.operation) ?? []).some((d) => "operation" in d.from),
      );
      kept.sort((a, b) => {
        const x = a.header.toLowerCase();
        const y = b.header.toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
      });
      if (kept.length > 0) out.set(id, kept);
    }
    return out;
  }

  /**
   * The source to name of the ones that matched every time, or null.
   * @param {string} id @param {Set<string>} candidates
   * @param {Map<string, RecordedOperation>} byId
   * @returns {DerivedValue["from"] | null}
   */
  #choose(id, candidates, byId) {
    const sorted = [...candidates].sort();
    for (const c of sorted) {
      const [kind, name] = c.split(SEP);
      if (kind !== "c") continue;
      const cookie = /** @type {string} */ (name);
      if (COOKIE_NAME.test(cookie) && !nameLooksLikeData(cookie)) return { cookie };
    }
    for (const c of sorted) {
      const [kind, operation, field] = /** @type {[string, string, string]} */ (c.split(SEP));
      if (kind !== "r" || operation === id) continue;
      const source = byId.get(operation);
      if (!source || !source.read || !source.callable || source.replyTop !== "object") continue;
      const shape = shapeAt(source.reply, field);
      if (typeof shape !== "string" || !shape.split("|").includes("string")) continue;
      return { operation, field };
    }
    return null;
  }

  /** Drops every value compared. */
  clear() {
    this.#evidence.clear();
    this.#index.clear();
  }
}

/**
 * Behaviour 27's wording of a derived value's source: `cookie XSRF-TOKEN`, or
 * `field csrfToken of get-session`.
 * @param {DerivedValue["from"]} from
 */
const sourceText = (from) =>
  "cookie" in from ? `cookie ${from.cookie}` : `field ${from.field} of ${from.operation}`;

/**
 * A derived value as behaviour 27 writes it: `X-CSRF-Token: field csrfToken of get-session`.
 * @param {DerivedValue} derived
 */
export function derivedText(derived) {
  return `${derived.header}: ${sourceText(derived.from)}`;
}

/**
 * The reads a call makes to fetch its derived values, each once, sorted: the ones the write's
 * question names (`with a token from get-session`).
 * @param {readonly DerivedValue[]} derived
 * @returns {string[]}
 */
export function derivedReads(derived) {
  const ids = new Set();
  for (const { from } of derived) if ("operation" in from) ids.add(from.operation);
  return /** @type {string[]} */ ([...ids].sort());
}

/**
 * A call's derived headers with their values fetched fresh (behaviour 27): each cookie from the
 * agent container's jar, each field from the reply of the read Vimma called for it. The first
 * value that cannot be had, or cannot be sent as it is, makes the whole call fail with its source.
 * @param {readonly DerivedValue[]} derived
 * @param {{ cookies: ReadonlyMap<string, string>, replies: ReadonlyMap<string, unknown> }} values
 *   cookies by name; each source read's parsed JSON reply by operation id
 * @returns {[string, string][] | { missing: string }}
 */
export function derivedHeaders(derived, { cookies, replies }) {
  /** @type {[string, string][]} */
  const out = [];
  for (const d of derived) {
    /** @type {unknown} */
    let value;
    if ("cookie" in d.from) value = cookies.get(d.from.cookie);
    else {
      value = replies.get(d.from.operation);
      for (const name of d.from.field.split(".")) {
        value =
          isRecord(value) && Object.hasOwn(/** @type {object} */ (value), name)
            ? /** @type {Record<string, unknown>} */ (value)[name]
            : undefined;
      }
    }
    if (typeof value !== "string" || !VALUE.test(value)) return { missing: sourceText(d.from) };
    out.push([d.header, value]);
  }
  return out;
}
