/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Where a derived value comes from (docs/specs/recorded-apis.md behaviours 27 and 63, decisions
 * 12 and 41). A
 * header a page's script set is derived when, in every request of its operation that carried
 * it, its value equalled a cookie sent with that request, or a string field of an earlier 2xx
 * JSON reply of a read. The description then names the source (`X-CSRF-Token: field csrfToken of
 * get-session`) and never the value, because such a value is a credential with a short life
 * (behaviour 10, decision 5); a call fetches it fresh (derivedHeaders). A query parameter, a path
 * parameter or a top-level field of a JSON or form body is derived in the same way when three
 * requests or more carried it, each matching the same source (behaviour 63; derivedParamValues),
 * and such a parameter may also come from an entry of the page storage of the site's page that
 * sent it, by its key and a field of its JSON (behaviour 71; storageStrings).
 *
 * Finding the source compares values, so DerivedTracker holds the values it compares, in the
 * parent process's memory during the recording only (behaviour 13), until RecordingShapes'
 * clear(). What it returns holds names only: a header's, a cookie's, an operation id and a field
 * path that the source's reply shape already names.
 *
 * Pure: RecordingShapes (recorded-shape.mjs) feeds it each observed request.
 */
import { tokenHeaderProblem } from "../config/apis-file.mjs";
import { MAX_STORAGE_KEYS_READ, STORAGE_KEY } from "./recorded-description.mjs";

/** @import { DerivedParam, DerivedValue, StorageSource } from "./recorded-description.mjs" */
/** @import { FieldShape, RecordedOperation } from "./recorded-description.mjs" */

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
const MAX_INDEXED = 1024;
/**
 * The sources one value keeps, and the candidates one header keeps; a value many fields share
 * names none of them well.
 */
const MAX_SOURCES = 8;
/** The header names one operation's evidence keeps (recorded-shape.mjs's MAX_NAMES). */
const MAX_HEADERS = 64;
/**
 * The parameters one operation's evidence keeps: its query names and top-level body fields
 * (recorded-shape.mjs's MAX_NAMES each) and its path segments (MAX_SEGMENTS).
 */
const MAX_PARAMS = 160;
/** One parameter's values that matched a page's storage, held to the stop (behaviour 71). */
const MAX_STORED = 8;
/** Such values across the recording. */
const MAX_STORED_TOTAL = 4096;
/**
 * The longest such value held: RecordingShapes counts only values of at most 32 characters as
 * sent first, and refuses a longer one that matched a source at once.
 */
const MAX_STORED_CHARS = 32;
/**
 * The requests a parameter must have matched its source in (behaviour 63): a parameter is often
 * an ordinary id, which equals a field of an earlier reply by the path the user took.
 */
export const MIN_PARAM_REQUESTS = 3;
/** The order of a derived parameter's places in a description. */
const PLACES = ["path", "query", "body"];

/** The separator of a candidate's parts; no name or key holds it. */
const SEP = "\u0000";
/** The page storage entries one page's snapshot reads (behaviour 71). */
export const MAX_STORAGE_ENTRIES = 256;
/** The entries a call reads of one page (behaviour 71): its derived parameters', at most. */
export const MAX_STORAGE_KEYS = MAX_STORAGE_KEYS_READ;
/** The longest entry read as JSON; a page's larger entries are its data, not a session's id. */
export const MAX_STORAGE_ITEM_CHARS = 64 * 1024;

/** @param {unknown} value */
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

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
 * Whether one `[key, field, value]` of a page's storage may be compared (behaviour 71): a key
 * STORAGE_KEY allows, a field of at most PATH_LEVELS names or "" for the whole entry, and a value
 * that can be a derived value. The parent holds a content process's reply to it.
 * @param {unknown} key @param {unknown} field @param {unknown} value
 */
export function storageEntryOk(key, field, value) {
  if (typeof key !== "string" || typeof field !== "string" || typeof value !== "string") {
    return false;
  }
  if (!STORAGE_KEY.test(key) || !VALUE.test(value)) return false;
  if (field === "") return true;
  const parts = field.split(".");
  return parts.length <= PATH_LEVELS && parts.every((p) => PATH_PART.test(p));
}

/**
 * The values of a page's storage entries that a recording compares (behaviour 71), as
 * `[key, field, value]`: an entry's whole value (`field` "") when it can be a derived value, and
 * the string fields of an entry that is a JSON object, to PATH_LEVELS levels, as a reply's are
 * read. An entry whose key is not one STORAGE_KEY allows, or longer than MAX_STORAGE_ITEM_CHARS,
 * gives nothing; at most MAX_STORAGE_ENTRIES entries are read and MAX_REPLY_STRINGS values given,
 * so that a page cannot make the parent hold its storage.
 * @param {Iterable<[string, string]>} items  the entries as the page's localStorage holds them
 * @returns {[string, string, string][]}
 */
export function storageStrings(items) {
  /** @type {[string, string, string][]} */
  const out = [];
  let read = 0;
  for (const [key, value] of items) {
    if (read++ >= MAX_STORAGE_ENTRIES || out.length >= MAX_REPLY_STRINGS) break;
    if (typeof key !== "string" || typeof value !== "string" || !STORAGE_KEY.test(key)) continue;
    if (value.length > MAX_STORAGE_ITEM_CHARS) continue;
    // A JSON object is read for its fields, even when its text could pass for a value.
    /** @type {unknown} */
    let parsed;
    if (value.startsWith("{")) {
      try {
        parsed = JSON.parse(value);
      } catch {
        // not JSON: its text may still be the value
      }
    }
    if (!isRecord(parsed)) {
      if (VALUE.test(value)) out.push([key, "", value]);
      continue;
    }
    for (const [field, inner] of stringsOf(parsed)) {
      if (out.length >= MAX_REPLY_STRINGS) break;
      out.push([key, field, inner]);
    }
  }
  return out;
}

/** Sorts by UTF-16 code units, as the description's lists are. @param {string} a @param {string} b */
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A derived parameter's name in `op`, from the name its evidence was kept under, or null when
 * the operation holds no such parameter there: a path segment's index to its `{pN}` (a literal
 * segment is none), a query name `op` holds, a top-level field of its JSON or form body. A
 * GraphQL operation has none: its variables are below the body's top level (decision 41).
 * @param {RecordedOperation} op @param {DerivedParam["in"]} place @param {string} key
 * @returns {string | null}
 */
function placeName(op, place, key) {
  if (op.kind !== "rest") return null;
  if (place === "path") {
    const segment = op.path.split("/").slice(1)[Number(key)];
    const m = /^\{(p\d+)\}$/.exec(segment ?? "");
    return m ? /** @type {string} */ (m[1]) : null;
  }
  if (place === "query") return op.query.includes(key) ? key : null;
  // A list body's fields are its elements', none a top-level field (decision 53).
  if (
    place === "body" &&
    op.body &&
    op.body.type !== "other" &&
    !(op.body.type === "json" && op.body.list)
  ) {
    const shape = Object.hasOwn(op.body.fields, key) ? op.body.fields[key] : undefined;
    return typeof shape === "string" && shape.split("|").includes("string") ? key : null;
  }
  return null;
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
 * What a header or a parameter of one operation was seen matching. `candidates` holds the
 * sources that matched in every request that carried it: `c<SEP><cookie>`,
 * `r<SEP><key><SEP><field>` or, for a parameter, `s<SEP><page host><SEP><storage key><SEP><field>`;
 * `count`, the requests that carried it.
 * @typedef {{ name: string, candidates: Set<string>, count: number }} Evidence
 */

/**
 * The candidates two parts of one operation share, and the requests they carried it in.
 * @param {Evidence | undefined} old @param {Evidence} now @returns {Evidence}
 */
const joined = (old, now) =>
  old
    ? {
        name: old.name,
        candidates: new Set([...old.candidates].filter((c) => now.candidates.has(c))),
        count: old.count + now.count,
      }
    : now;

/**
 * The values a recording compares, and what each script-set header matched. Keyed by the
 * operation keys RecordingShapes gives at observe time; `sources` maps them to final ids.
 * Bounded: RecordingShapes hands over only requests of operations it holds (at most
 * MAX_RECORDED_OPERATIONS keys), each key keeps MAX_HEADERS headers of MAX_SOURCES candidates,
 * and the reply index MAX_INDEXED values, so that a page's flood of requests cannot grow the
 * parent process's memory.
 */
export class DerivedTracker {
  /** @type {(name: string) => boolean} */ #cookieName;
  /** Whether a name may be named at all, by its words (gap G6). @type {(name: string) => boolean} */
  #nameable;
  /** operation key, then lower-case header name. @type {Map<string, Map<string, Evidence>>} */
  #evidence = new Map();
  /**
   * operation key, then `<place><SEP><name>`, a path's by its segment's index (behaviour 63).
   * @type {Map<string, Map<string, Evidence>>}
   */
  #params = new Map();
  /** A reply's string value to the sources that held it, latest last. @type {Map<string, string[]>} */
  #index = new Map();
  /**
   * Operation key, then parameter part, then the values it sent that matched the page's storage
   * (behaviour 71): storageValues() names those of a parameter described as derived from page
   * storage, which test 2 refuses to keep. Bounded per parameter, so that a value many
   * operations send is held whatever their number. @type {Map<string, Map<string, Set<string>>>}
   */
  #stored = new Map();
  #storedCount = 0;

  /**
   * @param {{ cookieName: (name: string) => boolean }} options  whether a cookie's name may be
   *   named in a description: a name that reads as data (an account's id, a person's name) may
   *   not, by the rule of the reply's field names (gap G6)
   */
  constructor({ cookieName }) {
    this.#nameable = cookieName;
    this.#cookieName = (name) => COOKIE_NAME.test(name) && cookieName(name);
  }

  /**
   * Takes one request of the recording, in the order observed.
   * @param {object} request
   * @param {string} request.op  the operation's key at observe time
   * @param {boolean} request.read  a read by its method or GraphQL type, with a 2xx reply
   * @param {[string, string][]} request.headers  the headers the page's script set, as sent
   * @param {string} request.cookie  the Cookie header's text, "" when none
   * @param {unknown} request.reply  the parsed JSON reply, or undefined when it is not one
   * @param {[DerivedParam["in"], string, string][]} [request.params]  the query parameters, the
   *   path's segments (named by their index) and the top-level string fields of a JSON or form
   *   body, each with its value as sent, decoded (behaviour 63)
   * @param {string} [request.pageHost]  the host of the top-level page that sent it
   * @param {readonly [string, string, string][]} [request.storage]  that page's storage values as
   *   storageStrings gives them, read as the request went (behaviour 71)
   * @returns {{ matched: string[], unheld: string[] }}  `matched`: the header and parameter
   *   values that matched a source, which may be described as derived (recorded-constants.mjs's
   *   test 2 refuses to keep them); `unheld`: parameter values that matched the page's storage
   *   past the bound of what storageValues() can name, which test 2 refuses as they are
   */
  request({ op, read, headers, cookie, reply, params = [], pageHost = "", storage = [] }) {
    /** @type {string[]} */
    const matched = [];
    /** @type {string[]} */
    const unheld = [];
    const cookies = cookiesOf(cookie);
    /** @type {Map<string, Evidence>} */
    const forOp = this.#evidence.get(op) ?? new Map();
    for (const [name, value] of headers) {
      const lower = name.toLowerCase();
      const found = this.#match(value, cookies);
      if (found.size > 0) matched.push(value);
      const old = forOp.get(lower);
      if (old) forOp.set(lower, joined(old, { name, candidates: found, count: 1 }));
      else if (forOp.size < MAX_HEADERS) forOp.set(lower, { name, candidates: found, count: 1 });
    }
    if (forOp.size > 0) this.#evidence.set(op, forOp);
    /** @type {Map<string, Evidence>} */
    const forParams = this.#params.get(op) ?? new Map();
    /** @type {Map<string, string[]>} */
    const stored = new Map();
    if (pageHost !== "" && !pageHost.includes(SEP)) {
      for (const entry of storage.slice(0, MAX_REPLY_STRINGS)) {
        const [key, field, value] = entry;
        // A store's key is namespaced (`sessions.grs`, `app:user`): each part is judged as a
        // name, so that a key holding an id or a person's name is never named (gap G6).
        const parts = key.split(/[.:/]/);
        if (!STORAGE_KEY.test(key) || !VALUE.test(value)) continue;
        if (!parts.every((part) => part !== "" && this.#nameable(part))) continue;
        // A field's names are judged as a key's are: a store keyed by an account's id names none.
        if (
          field !== "" &&
          !field.split(".").every((p) => PATH_PART.test(p) && this.#nameable(p))
        ) {
          continue;
        }
        const list = stored.get(value) ?? [];
        if (list.length < MAX_SOURCES) list.push(`s${SEP}${pageHost}${SEP}${key}${SEP}${field}`);
        stored.set(value, list);
      }
    }
    for (const [place, name, value] of params) {
      const key = `${place}${SEP}${name}`;
      const found = this.#match(value, cookies);
      const inStorage = stored.get(value) ?? [];
      for (const source of inStorage) {
        if (found.size < MAX_SOURCES) found.add(source);
      }
      if (found.size > 0) matched.push(value);
      const old = forParams.get(key);
      if (old) forParams.set(key, joined(old, { name, candidates: found, count: 1 }));
      else if (forParams.size < MAX_PARAMS) {
        forParams.set(key, { name, candidates: found, count: 1 });
      }
      // A parameter past MAX_PARAMS is never derived, so its values need not be held.
      if (inStorage.length > 0 && forParams.has(key) && !this.#holdStored(op, key, value)) {
        unheld.push(value);
      }
    }
    if (forParams.size > 0) this.#params.set(op, forParams);
    if (!read) return { matched, unheld };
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
    return { matched, unheld };
  }

  /**
   * Remembers that parameter part `part` of operation key `op` sent `value`, which matched the
   * page's storage; false for a value longer than MAX_STORED_CHARS, past MAX_STORED values of
   * that parameter (more than one kept value or one derived source would give), or past
   * MAX_STORED_TOTAL in all, so that a page's flood cannot grow the parent's memory.
   * @param {string} op @param {string} part @param {string} value
   */
  #holdStored(op, part, value) {
    if (value.length > MAX_STORED_CHARS) return false;
    const forOp = this.#stored.get(op) ?? new Map();
    const values = forOp.get(part) ?? new Set();
    if (values.has(value)) return true;
    if (values.size >= MAX_STORED || this.#storedCount >= MAX_STORED_TOTAL) return false;
    this.#storedCount++;
    values.add(value);
    forOp.set(part, values);
    this.#stored.set(op, forOp);
    return true;
  }

  /**
   * The sources `value` equals: a cookie sent with the request, or a string field of an earlier
   * read's reply.
   * @param {string} value @param {Map<string, string>} cookies
   */
  #match(value, cookies) {
    /** @type {Set<string>} */
    const found = new Set();
    if (!VALUE.test(value)) return found;
    for (const [cookieName, cookieValue] of cookies) {
      if (found.size >= MAX_SOURCES) break;
      if (cookieValue === value && this.#cookieName(cookieName)) found.add(`c${SEP}${cookieName}`);
    }
    for (const source of this.#index.get(value) ?? []) {
      if (found.size < MAX_SOURCES) found.add(`r${SEP}${source}`);
    }
    return found;
  }

  /**
   * `evidence` by final operation id, each part's candidates named by final ids and joined
   * across the keys merged into one operation.
   * @param {Map<string, Map<string, Evidence>>} evidence
   * @param {ReadonlyMap<string, string>} idOf @param {ReadonlyMap<string, RecordedOperation>} byId
   * @returns {Map<string, Map<string, Evidence>>}
   */
  #merge(evidence, idOf, byId) {
    /** @type {Map<string, Map<string, Evidence>>} */
    const merged = new Map();
    for (const [key, parts] of evidence) {
      const id = idOf.get(key);
      if (id === undefined || !byId.has(id)) continue;
      const forId = merged.get(id) ?? new Map();
      merged.set(id, forId);
      for (const [part, { name, candidates, count }] of parts) {
        /** @type {Set<string>} */
        const resolved = new Set();
        for (const c of candidates) {
          if (c.startsWith(`c${SEP}`) || c.startsWith(`s${SEP}`)) {
            resolved.add(c);
            continue;
          }
          const [, sourceKey, field] = c.split(SEP);
          const sourceId = idOf.get(/** @type {string} */ (sourceKey));
          if (sourceId !== undefined) resolved.add(`r${SEP}${sourceId}${SEP}${field}`);
        }
        forId.set(part, joined(forId.get(part), { name, candidates: resolved, count }));
      }
    }
    return merged;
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
    return this.#sourcesOf(operations, idOf).headers;
  }

  /**
   * The values that a parameter described as derived from page storage carried (behaviour 71):
   * a call reads them from the page's storage, so they are never also kept as values (test 2).
   * A value that matched the page's storage for a parameter not described so is not named.
   * @param {readonly RecordedOperation[]} operations  the description's, without `derived`
   * @param {ReadonlyMap<string, string>} idOf  operation key at observe time to final id
   * @returns {string[]}
   */
  storageValues(operations, idOf) {
    const { fromStorage } = this.#sourcesOf(operations, idOf);
    /** @type {string[]} */
    const values = [];
    for (const [op, parts] of this.#stored) {
      const derived = fromStorage.get(idOf.get(op) ?? "");
      for (const [part, sent] of parts) if (derived?.has(part)) values.push(...sent);
    }
    return values;
  }

  /**
   * Each operation's derived parameters (behaviour 63), names only: a query parameter, a path
   * parameter or a top-level field of a JSON or form body that at least MIN_PARAM_REQUESTS
   * requests carried, each matching the same source, by the rules of a header's. A source read
   * must need no argument: a call fetches it with none.
   * @param {readonly RecordedOperation[]} operations  the description's, without `derived`
   * @param {ReadonlyMap<string, string>} idOf  operation key at observe time to final id
   * @returns {Map<string, DerivedParam[]>}  by operation id, sorted path, query, body, then by
   *   name; none: absent
   */
  params(operations, idOf) {
    return this.#sourcesOf(operations, idOf).params;
  }

  /**
   * sources() and params() together, since a read is a source only when its own values come from
   * no other read and its call needs no argument, of either kind (one read, never a chain).
   * @param {readonly RecordedOperation[]} operations @param {ReadonlyMap<string, string>} idOf
   */
  #sourcesOf(operations, idOf) {
    const byId = new Map(operations.map((op) => [op.id, op]));
    /** @type {Map<string, DerivedValue[]>} */
    const first = new Map();
    for (const [id, headers] of this.#merge(this.#evidence, idOf, byId)) {
      const target = /** @type {RecordedOperation} */ (byId.get(id));
      /** @type {DerivedValue[]} */
      const list = [];
      for (const [lower, { candidates }] of headers) {
        const header = target.headers.find((h) => h.toLowerCase() === lower);
        if (header === undefined || tokenHeaderProblem(header) !== null) continue;
        const choice = this.#choose(id, candidates, byId, false);
        if (choice && !("storage" in choice)) list.push({ header, from: choice });
      }
      if (list.length > 0) first.set(id, list);
    }
    /** @type {Map<string, DerivedParam[]>} */
    const firstParams = new Map();
    /** By operation id, the parameter parts derived from page storage. @type {Map<string, Set<string>>} */
    const fromStorage = new Map();
    for (const [id, parts] of this.#merge(this.#params, idOf, byId)) {
      const target = /** @type {RecordedOperation} */ (byId.get(id));
      /** @type {DerivedParam[]} */
      const list = [];
      for (const [part, { candidates, count }] of parts) {
        if (count < MIN_PARAM_REQUESTS) continue;
        const [place, key] = /** @type {[DerivedParam["in"], string]} */ (part.split(SEP));
        const name = placeName(target, place, key);
        if (name === null) continue;
        const choice = this.#choose(id, candidates, byId, true);
        if (choice) list.push({ in: place, name, from: choice });
        if (choice && "storage" in choice) {
          fromStorage.set(id, (fromStorage.get(id) ?? new Set()).add(part));
        }
      }
      if (list.length > 0) firstParams.set(id, list);
    }
    // A read whose own value comes from another read, or that needs a value fetched for its own
    // address, is no source: a call makes one read, with no argument.
    /** @param {DerivedParam["from"]} from */
    const fetchable = (from) =>
      !("operation" in from) ||
      (!(first.get(from.operation) ?? []).some((d) => "operation" in d.from) &&
        !firstParams.has(from.operation));
    /** @type {Map<string, DerivedValue[]>} */
    const headers = new Map();
    for (const [id, list] of first) {
      const kept = list.filter(({ from }) => fetchable(from));
      kept.sort((a, b) => byCode(a.header.toLowerCase(), b.header.toLowerCase()));
      if (kept.length > 0) headers.set(id, kept);
    }
    /** @type {Map<string, DerivedParam[]>} */
    const params = new Map();
    for (const [id, list] of firstParams) {
      const kept = list.filter(({ from }) => fetchable(from));
      kept.sort((a, b) => PLACES.indexOf(a.in) - PLACES.indexOf(b.in) || byCode(a.name, b.name));
      if (kept.length > 0) params.set(id, kept);
    }
    return { headers, params, fromStorage };
  }

  /**
   * The source to name of the ones that matched every time, or null.
   * @param {string} id @param {Set<string>} candidates
   * @param {Map<string, RecordedOperation>} byId
   * @param {boolean} param  a parameter's source, whose read must need no argument
   * @returns {DerivedParam["from"] | null}
   */
  #choose(id, candidates, byId, param) {
    const sorted = [...candidates].sort();
    for (const c of sorted) {
      const [kind, name] = c.split(SEP);
      if (kind !== "c") continue;
      const cookie = /** @type {string} */ (name);
      if (this.#cookieName(cookie)) return { cookie };
    }
    // A page storage entry needs no call either (behaviour 71); never a header's source, since a
    // header taken from page storage is often a bearer credential.
    for (const c of param ? sorted : []) {
      const [kind, host, storage, field] = /** @type {[string, string, string, string]} */ (
        c.split(SEP)
      );
      if (kind !== "s") continue;
      return field === "" ? { storage, host } : { storage, host, field };
    }
    for (const c of sorted) {
      const [kind, operation, field] = /** @type {[string, string, string]} */ (c.split(SEP));
      if (kind !== "r" || operation === id) continue;
      const source = byId.get(operation);
      if (!source || !source.read || !source.callable || source.replyTop !== "object") continue;
      // A parameter's source read is called with no argument (behaviour 63): no path
      // parameter, and no GraphQL operation, whose variables a call could not leave out.
      if (param && (source.path.includes("{") || source.kind !== "rest")) continue;
      const shape = shapeAt(source.reply, field);
      if (typeof shape !== "string" || !shape.split("|").includes("string")) continue;
      return { operation, field };
    }
    return null;
  }

  /**
   * What the tracker holds: operation keys, header entries, parameter entries, candidates,
   * indexed values and parameter values that matched a page's storage.
   */
  get size() {
    let headers = 0;
    let params = 0;
    let candidates = 0;
    for (const forOp of this.#evidence.values()) {
      headers += forOp.size;
      for (const e of forOp.values()) candidates += e.candidates.size;
    }
    for (const forOp of this.#params.values()) {
      params += forOp.size;
      for (const e of forOp.values()) candidates += e.candidates.size;
    }
    let stored = 0;
    for (const forOp of this.#stored.values()) {
      for (const values of forOp.values()) stored += values.size;
    }
    return {
      operations: new Set([...this.#evidence.keys(), ...this.#params.keys()]).size,
      headers,
      params,
      candidates,
      values: this.#index.size,
      stored,
    };
  }

  /** Drops every value compared. */
  clear() {
    this.#evidence.clear();
    this.#params.clear();
    this.#index.clear();
    this.#stored.clear();
    this.#storedCount = 0;
  }
}

/**
 * Behaviour 27's wording of a derived value's source: `cookie XSRF-TOKEN`, or
 * `field csrfToken of get-session`; behaviour 71's `field id of page storage sessions.grs on
 * www.shop.example`, or `page storage visitor on www.shop.example` for a whole entry.
 * @param {DerivedParam["from"]} from
 */
const sourceText = (from) => {
  if ("cookie" in from) return `cookie ${from.cookie}`;
  if ("storage" in from) {
    const entry = `page storage ${from.storage} on ${from.host}`;
    return from.field === undefined ? entry : `field ${from.field} of ${entry}`;
  }
  return `field ${from.field} of ${from.operation}`;
};

/**
 * A derived value as behaviour 27 writes it: `X-CSRF-Token: field csrfToken of get-session`.
 * @param {DerivedValue} derived
 */
export function derivedText(derived) {
  return `${derived.header}: ${sourceText(derived.from)}`;
}

/**
 * A derived parameter as behaviour 63 writes it: `p1: field cartId of get-cart`.
 * @param {DerivedParam} derived
 */
export function derivedParamText(derived) {
  return `${derived.name}: ${sourceText(derived.from)}`;
}

/**
 * The reads a call makes to fetch its derived values, each once, sorted: the ones the write's
 * question names (`with a token from get-session`).
 * @template {{ from: DerivedParam["from"] }} T
 * @param {readonly T[]} derived  headers' or parameters'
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
 *   `cookies`: exactly the cookies the agent container's jar would send to the operation's URL,
 *   in the browser's order, the first of a name kept, so that a cookie of the same name of
 *   another host or path is never sent; `replies`: each source read's parsed JSON reply by id
 * @returns {[string, string][] | { missing: string }}
 */
export function derivedHeaders(derived, { cookies, replies }) {
  /** @type {[string, string][]} */
  const out = [];
  for (const d of derived) {
    const value = valueOf(d.from, { cookies, replies });
    if (typeof value !== "string" || !VALUE.test(value)) return { missing: sourceText(d.from) };
    out.push([d.header, value]);
  }
  return out;
}

/**
 * The key of a page storage entry in a call's fetched values: its page's host and its key.
 * @param {string} host @param {string} key
 */
export const storageKey = (host, key) => `${host}${SEP}${key}`;

/**
 * The value at `field` of `value`, or undefined. @param {unknown} value @param {string} field
 * @returns {unknown}
 */
function fieldOf(value, field) {
  for (const name of field.split(".")) {
    value =
      isRecord(value) && Object.hasOwn(/** @type {object} */ (value), name)
        ? /** @type {Record<string, unknown>} */ (value)[name]
        : undefined;
  }
  return value;
}

/**
 * The value of `from` in a call's fetched values (derivedHeaders), or undefined: a page storage
 * entry's from `storage`, its whole text or the field of its JSON object (behaviour 71).
 * @param {DerivedParam["from"]} from
 * @param {{ cookies: ReadonlyMap<string, string>, replies: ReadonlyMap<string, unknown>,
 *   storage?: ReadonlyMap<string, string> }} values
 * @returns {unknown}
 */
function valueOf(from, { cookies, replies, storage }) {
  if ("cookie" in from) return cookies.get(from.cookie);
  if ("storage" in from) {
    const text = storage?.get(storageKey(from.host, from.storage));
    if (typeof text !== "string" || text.length > MAX_STORAGE_ITEM_CHARS) return undefined;
    if (from.field === undefined) {
      // An entry that has become a JSON object is not the whole value the recording saw.
      if (text.startsWith("{")) {
        try {
          if (isRecord(JSON.parse(text))) return undefined;
        } catch {
          // not JSON: the text is the value
        }
      }
      return text;
    }
    try {
      return fieldOf(JSON.parse(text), from.field);
    } catch {
      return undefined;
    }
  }
  /** @type {unknown} */
  let value = replies.get(from.operation);
  for (const name of from.field.split(".")) {
    value =
      isRecord(value) && Object.hasOwn(/** @type {object} */ (value), name)
        ? /** @type {Record<string, unknown>} */ (value)[name]
        : undefined;
  }
  return value;
}

/**
 * The page storage entries a call's derived parameters read (behaviour 71), each page's host
 * once with its keys sorted, hosts sorted.
 * @param {readonly DerivedParam[]} params
 * @returns {{ host: string, keys: string[] }[]}
 */
export function derivedStorage(params) {
  /** @type {Map<string, Set<string>>} */
  const byHost = new Map();
  for (const { from } of params) {
    if (!("storage" in from)) continue;
    const keys = byHost.get(from.host) ?? new Set();
    keys.add(from.storage);
    byHost.set(from.host, keys);
  }
  return [...byHost.keys()]
    .sort(byCode)
    .map((host) => ({ host, keys: [...(byHost.get(host) ?? [])].sort(byCode) }));
}

/**
 * A call's derived parameters with their values fetched fresh (behaviour 63), as derivedHeaders
 * fetches a header's, keyed `<in> <name>` (`path p1`, `query storeId`, `body form_key`). The
 * first value that cannot be had, or cannot be sent as it is, makes the whole call fail, named
 * by the parameter and its source.
 * @param {readonly DerivedParam[]} params
 * @param {{ cookies: ReadonlyMap<string, string>, replies: ReadonlyMap<string, unknown>,
 *   storage?: ReadonlyMap<string, string> }} values  as derivedHeaders takes them, and the page
 *   storage entries read for the call, by storageKey (behaviour 71)
 * @returns {Map<string, string> | { missing: string }}
 */
export function derivedParamValues(params, values) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const d of params) {
    const value = valueOf(d.from, values);
    if (typeof value !== "string" || !VALUE.test(value)) {
      return { missing: `${d.name} (${sourceText(d.from)})` };
    }
    out.set(`${d.in} ${d.name}`, value);
  }
  return out;
}

/**
 * A cookie of the call's container as the host reads it from the jar (nsICookie), unexpired and
 * not partitioned under another site.
 * @typedef {object} JarCookie
 * @property {string} name
 * @property {string} value
 * @property {string} host  the host or domain it was set for, without a leading dot
 * @property {boolean} domain  set with a Domain attribute: sent to the hosts under `host` too
 * @property {string} path
 * @property {boolean} httpOnly
 * @property {number} created  when it was made, for the browser's order
 */

/**
 * RFC 6265's path-match (5.1.4): the cookie's path is the request's, or a prefix of it that ends
 * at a `/`.
 * @param {string} requestPath @param {string} cookiePath
 */
function pathMatches(requestPath, cookiePath) {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/";
}

/**
 * The cookies `jar` sends to `url`, name to value, for derivedHeaders (RA12): only those set
 * for the address's own host, or for a domain it is in, on a path it is under, in the browser's
 * order (the longest path first, then the oldest), the first of a name kept, so that a cookie of
 * that name of another host or path is never sent. An HttpOnly cookie is left out: no page
 * script could have copied it into a header, so a header that matched one matched by chance.
 * Nothing for an address that is not `https`, which a recorded call never is.
 * @param {readonly JarCookie[]} jar  the container's cookies of the address's site
 * @param {string} url
 * @returns {Map<string, string>}
 */
export function sentCookies(jar, url) {
  /** @type {Map<string, string>} */
  const out = new Map();
  if (!URL.canParse(url)) return out;
  const { protocol, hostname, pathname } = new URL(url);
  if (protocol !== "https:") return out;
  const sent = jar
    .filter(
      (c) =>
        !c.httpOnly &&
        (c.domain ? hostname === c.host || hostname.endsWith(`.${c.host}`) : hostname === c.host) &&
        pathMatches(pathname, c.path),
    )
    .sort((a, b) => b.path.length - a.path.length || a.created - b.created);
  for (const c of sent) if (!out.has(c.name)) out.set(c.name, c.value);
  return out;
}

/**
 * The fields of the reply of `id` that a derived value of the description comes from (behaviour
 * 27), each once, sorted: what is left out of that read's reply when an agent calls it itself, so
 * that the value reaches no agent on either route. Every operation of the description counts, in
 * `only` or not, since Vimma may call any read of it for a derived value.
 * A parameter's source counts as a header's (behaviour 63).
 * @param {readonly Partial<Pick<RecordedOperation, "derived" | "derivedParams">>[]} operations
 * @param {string} id
 * @returns {string[]}
 */
export function derivedSourceFields(operations, id) {
  const fields = new Set();
  for (const op of operations) {
    for (const { from } of [...(op.derived ?? []), ...(op.derivedParams ?? [])]) {
      if ("operation" in from && from.operation === id) fields.add(from.field);
    }
  }
  return /** @type {string[]} */ ([...fields].sort());
}

/**
 * A reply's text without `fields` (derivedSourceFields), as JSON written again, and the string
 * values it took out that are long enough to be a derived value, which the caller withholds
 * wherever else the reply holds them. Null when the text is not a JSON object, so that a reply
 * Vimma cannot read to take the fields out is not passed on whole.
 * @param {string} text  the reply as the site sent it
 * @param {readonly string[]} fields  dotted paths of at most PATH_LEVELS names
 * @returns {{ text: string, values: string[] } | null}
 */
export function withoutDerivedFields(text, fields) {
  /** @type {unknown} */
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(reply)) return null;
  /** @type {string[]} */
  const values = [];
  for (const field of fields) {
    const names = field.split(".");
    const last = /** @type {string} */ (names.pop());
    /** @type {unknown} */
    let at = reply;
    for (const name of names) {
      at =
        isRecord(at) && Object.hasOwn(/** @type {object} */ (at), name)
          ? /** @type {Record<string, unknown>} */ (at)[name]
          : undefined;
    }
    if (!isRecord(at) || !Object.hasOwn(/** @type {object} */ (at), last)) continue;
    const record = /** @type {Record<string, unknown>} */ (at);
    const value = record[last];
    if (typeof value === "string" && value.length >= MIN_DERIVED_CHARS) values.push(value);
    delete record[last];
  }
  return { text: JSON.stringify(reply), values };
}
