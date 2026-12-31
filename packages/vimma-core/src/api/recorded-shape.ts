/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The shapes of a recording's requests (docs/specs/recorded-apis.md behaviours 7 to 12,
 * decisions 3, 5 and 6): the recorder hands each observed request and its reply to
 * RecordingShapes, which keeps only what describes it (method, host, path template, names and
 * JSON types, GraphQL names and persisted-query hashes) and never a value, and leaves out every
 * request that reads as ordering or paying.
 *
 * What is kept is a value of nothing the user typed or the site answered:
 * - a path segment stays literal only when it is 1 to 32 letters, `-` and `_`, or an API version
 *   (`v2`, `v1.3`), and becomes a parameter when three or more literals were seen at its place
 *   (gap G1);
 * - query, body, variable and reply names are kept only when they match FIELD_NAME, and an object
 *   with another name, or more than MAX_SHAPE_FIELDS, is the plain "object" (gap G6): a map keyed
 *   by ids or addresses would otherwise put those into the description as names; a query name
 *   may add bracketed parts (`filter[q]`), each held to the same rule;
 * - header names are kept for the headers a page's script set, never a value, but for a
 *   script-set `Accept`, kept as a media type when it passes behaviour 56's rule;
 * - a GraphQL document is kept only without a string or number literal and without a comment,
 *   because those may hold the user's data, while the rest is the site's program text.
 *
 * Raw observations are read here and dropped at once: the instance keeps shapes and literal path
 * segments, and DerivedTracker (recorded-derive.ts) the header, cookie and reply values it
 * compares to find where a derived value comes from, until clear(). Pure: the recorder
 * (services/ApiRecorder.sys.mts) does the observing.
 */
import { PAY_PHRASES } from "../agent/agent-checkpoint.ts";
import { browserSetsHeader, isHeaderName } from "../config/apis-file.ts";
import { changeText, holds, wordsOf } from "./api-allowance.ts";
import { searchNameApart, searchSegment, wordsApart } from "./api-words.ts";
import {
  BARE_MEDIA_TYPE,
  ConstantsTracker,
  OWN_BODY_TYPES,
  OriginValues,
  keptBodyType,
  keptMediaType,
  MIN_CONSTANT_REQUESTS,
  nameRefused,
  pagingName,
} from "./recorded-constants.ts";
import { MAX_SNIFF_CHARS, readsAsJson } from "./api-reply.ts";
import { DerivedTracker } from "./recorded-derive.ts";
import {
  DESCRIPTION_FORMAT,
  FIELD_NAME,
  MAX_DESCRIPTION_CHARS,
  MAX_RECORDED_OPERATIONS,
  MAX_SHAPE_FIELDS,
  SHAPE_LEVELS,
  bodyFormat,
  descriptionText,
  isOwnHost,
  isBatch,
} from "./recorded-description.ts";

import type {
  DerivedParam,
  FieldShape,
  GraphqlShape,
  JsonType,
  RecordedBody,
  RecordedDescription,
  RecordedOperation,
  TypeText,
} from "./recorded-description.ts";

/**
 * one observed request and its reply, raw: it lives in the parent process's memory during the
 * recording and nowhere else (behaviour 13)
 */
export type Observation = {
  method: string;
  /** the whole address with its query */
  url: string;
  /** the host of the top-level page of the tab that made it */
  pageHost: string;
  /** that page's address, which only the merge of literals reads (decision 64) */
  pageUrl?: string;
  /** every header as sent, Cookie included */
  requestHeaders: [string, string][];
  /** "" when none */
  requestContentType: string;
  /** the upload as text; null when none or over the limit */
  requestBody: string | null;
  status: number;
  replyContentType: string;
  /** decoded text; null when over the limit */
  replyBody: string | null;
  /**
   * the reply was longer than the recorder's body limit, so replyBody is null: its strings were
   * not read, and it counts as a reply past the bounds of the walks (behaviour 57, decision 61)
   */
  replyCut?: boolean;
  /** the tab's page showed a payment signal of M33 at the time */
  paymentSignal: boolean;
  /**
   * the values of the cookies the reply's `Set-Cookie` set, which test 2 of behaviour 57 alone
   * reads
   */
  replyCookies?: string[];
  /**
   * the request's container held a cookie for the site when its reply ended (decision 57): a
   * fetch a service worker answered shows no Cookie header
   */
  jarCookie?: boolean;
  /**
   * the values of the page storage of the top-level page (`https://<pageHost>`) as the request
   * went, as recorded-derive.ts's storageStrings gives them, which only the derived parameters
   * of behaviour 71 read
   */
  storage?: [string, string, string][];
};

/**
 * An observation's page storage values as the tracker takes them: only well-formed entries, so
 * that what a content process sent cannot reach it in another form.
 */
function storageOf(storage: unknown): [string, string, string][] {
  // Stryker disable next-line ArrayDeclaration: the tracker reads a string entry as one-character key, field and value, and drops a value that short
  if (!Array.isArray(storage)) return [];
  return storage.filter(
    (e) => Array.isArray(e) && e.length === 3 && e.every((x) => typeof x === "string"),
  );
}

/** Behaviour 8's words; PAY_PHRASES comes from agent-checkpoint.ts. */
export const EXCLUDE_WORDS = Object.freeze([
  "order",
  "checkout",
  "pay",
  "payment",
  "purchase",
  "buy",
  "billing",
  "card",
]);
/**
 * Every phrase a request is left out for: the words, `check out` (a path of `check-out` or a
 * name of `checkOut` splits into two words), and the payment phrases of mcp-checkpoints C6.
 */
const EXCLUDE_PHRASES = Object.freeze([...EXCLUDE_WORDS, "check out", ...PAY_PHRASES]);
/** Forms of the words that are not a stem with an ending. */
const EXCLUDE_IRREGULAR = Object.freeze(["paid", "bought"]);
/** Behaviour 65: a path segment right after `checkout` that holds one of these is a basket's. */
const BASKET_WORDS = Object.freeze(["cart", "basket", "sidebar", "minicart"]);
/**
 * Behaviour 65: beside these, `card` in a read's path still leaves it out. `save` is matched with
 * its endings, so `saved` is one of them, and so are `save` and `saving`: the safe direction.
 */
const CARD_BESIDE = Object.freeze(["credit", "debit", "payment", "bank", "save"]);
/** Behaviour 65: `cards` after one of these in a path is an account's saved cards. */
const ACCOUNT_STEMS = Object.freeze(["account", "profile", "user", "customer", "member", "wallet"]);
const ACCOUNT_SELF = Object.freeze(["me", "my"]);

/**
 * Behaviour 66's words of telemetry, matched whole, alone or with a final `s` (not behaviour 8's
 * endings: `/collections/` is a shop's word and `collect` a tracker's).
 */
const TELEMETRY_WORDS = Object.freeze([
  "otlp",
  "trace",
  "telemetry",
  "metric",
  "beacon",
  "rum",
  "sentry",
  "analytics",
  "collect",
  "pixel",
  "impression",
]);

/**
 * Behaviour 66: a path that holds one of these, whole or with a final `s`, is a basket's or a
 * list's, whose write a telemetry word in a product's name does not make telemetry.
 */
const SHOP_LIST_WORDS = Object.freeze([
  "basket",
  "cart",
  "bag",
  "list",
  "wishlist",
  "favourite",
  "favorite",
]);

/** The methods a recorded operation may have; a request of any other is ignored. */
const METHODS = Object.freeze(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
/**
 * I2's headers the browser sets, so that a script setting them says nothing about the site: the
 * Fetch standard's forbidden request headers, which no script can set (its `proxy-` and `sec-`
 * prefixes are browserSetsHeader's), and those Firefox adds on its own: `alt-used` for an
 * alternative service, and the HTTP cache's revalidation, `if-none-match` and
 * `if-modified-since`.
 */
const BROWSER_HEADERS = Object.freeze(
  new Set([
    "accept",
    "accept-charset",
    "accept-encoding",
    "accept-language",
    "access-control-request-headers",
    "access-control-request-method",
    "alt-used",
    "cache-control",
    "connection",
    "content-length",
    "content-type",
    "cookie",
    "cookie2",
    "date",
    "dnt",
    "expect",
    "host",
    "if-modified-since",
    "if-none-match",
    "keep-alive",
    "origin",
    "pragma",
    "priority",
    "referer",
    "set-cookie",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "upgrade-insecure-requests",
    "user-agent",
    "via",
  ]),
);
/** JsonType in its order, which is the order of a TypeText's parts. */
const JSON_TYPES: readonly JsonType[] = Object.freeze([
  "string",
  "number",
  "boolean",
  "null",
  "object",
  "array",
]);
/** A segment that stays literal: short, and letters only, since identifiers rarely are. */
const LITERAL_SEGMENT = /^[A-Za-z_-]{1,32}$/;
/**
 * An API version (`v2`, `v1.3`), which stays literal too: as a parameter the agent would have
 * to guess a value the site's program chose, and an id rarely reads as one.
 */
const VERSION_SEGMENT = /^[vV]\d{1,3}(?:\.\d{1,3}){0,2}$/;
/** Whether a path segment, as sent, stays literal in its operation's template. */
const isLiteral = (s: string) => LITERAL_SEGMENT.test(s) || VERSION_SEGMENT.test(s);
/**
 * recorded-description.ts QUERY_NAME, which a kept query name must also pass, at 64 characters:
 * api-request.ts PARAM_NAME's length, past which the operation could not be called.
 */
const QUERY_NAME = /^[A-Za-z0-9._~[\]-]{1,64}$/;
/** The bracketed parts a query name may have (`filter[price][gte]` has two). */
const MAX_BRACKETS = 3;
/** GraphqlShape's name. */
const GRAPHQL_NAME = /^[A-Za-z_]\w{0,63}$/;
const SHA256 = /^[0-9a-fA-F]{64}$/;
/** The longest GraphQL document kept; a longer one is left out, and needs its hash. */
const MAX_DOCUMENT_CHARS = 16_000;
/** The names one shape holds over all its levels before its deeper levels are cut. */
const MAX_SHAPE_NAMES = 512;
/** The elements of one array whose shapes are merged. */
const MAX_ARRAY_ELEMENTS = 100;
/** Gap G1: the different literals at one place that make it a parameter. */
const MERGE_LITERALS = 3;
/** The longest page address whose words the merge of literals reads (decision 64). */
const MAX_ADDRESS_CHARS = 8192;
/** The longest path observed, and its most segments: a longer one is ignored (G1's merge reads
 * each segment of each operation, so a script's absurd path could stall the parent process). */
const MAX_PATH_CHARS = 2048;
const MAX_SEGMENTS = 32;
/**
 * The bounds of RecordingShapes' memory of replies' strings, for test 2 and decision 61. A reply
 * past one of them may hold a string that was not read, so it fails safe as the count's bound
 * does: every later value is taken as one a reply held. The recorder's body limit (512 KiB) caps
 * a reply's work anyway: its JSON holds at most about 262,000 values, so the bound of values is
 * only a guard, and the walk keeps its own stack, so no depth of nesting can overflow the call
 * stack.
 */
const MAX_REPLY_STRINGS = 16_384;
/** The characters of one reply that is not JSON kept whole: the body limit. */
const MAX_REPLY_TEXT = MAX_SNIFF_CHARS;
/** The characters of all replies that are not JSON kept whole, in each ReplyMemory. */
const MAX_REPLY_TEXTS = 8 * MAX_SNIFF_CHARS;
const MAX_REPLY_NODES = 300_000;
const MAX_REPLY_DEPTH = 64;
/**
 * What a site puts before its JSON so that a script tag that loads it cannot run it: Angular's
 * and Google's `)]}'`, `while(1);`, `for(;;);` and `{}&&`.
 */
const JSON_PREFIX = /^\s*(?:\)\]\}',?|while\s*\(\s*1\s*\)\s*;|for\s*\(\s*;\s*;\s*\)\s*;|\{\}\s*&&)/;
/**
 * The JSON-escaped length of the longest string ReplyMemory keeps (32 characters, each as a pair
 * of `\\uXXXX` escapes at most) and its quotes: a longer literal holds no value to keep.
 */
const MAX_ESCAPED_CHARS = 32 * 12 + 2;
/**
 * The values of 8 or more characters of one observation searched for in the kept texts: past it,
 * a value counts as one a text held, so that no request costs more than this many searches.
 */
const MAX_TEXT_SEARCHES = 32;
/** The methods whose request is a read for test 2 when it left no shape. */
const READ_METHODS = new Set(["GET", "HEAD"]);
/** Media types whose reply cut at the body limit hands no value to a page's script. */
const NOT_TEXT = /^(?:image\/(?!svg)|audio\/|video\/|font\/)|^text\/css$/;
/** The query and header names one operation keeps. */
const MAX_NAMES = 64;
/** The GraphQL names sent in bodies that a recording remembers for behaviour 67. */
const MAX_NOT_BY_GET = 4096;
/** A host name as the URL parser writes one we can send to (WHATWG allows `!$&'()*+,;=~` too). */
const HOST_NAME = /^[a-z0-9.-]+$/;
const ID_CHARS = 100;
const ID_CUT = 91;

/**
 * Whether the words of `text` hold a word of behaviour 8, matched as api-allowance.ts matches.
 * recorded-request.ts reads a write's path arguments with it too (behaviour 23).
 */
export function readsAsPaying(text: string) {
  return payingWords(wordsOf(text));
}

/** readsAsPaying of words already split. */
function payingWords(words: readonly string[]) {
  return (
    words.some((w) => EXCLUDE_IRREGULAR.includes(w)) ||
    EXCLUDE_PHRASES.some((phrase) => holds(words, phrase))
  );
}

/** Whether `word` is one of `stems` with an ending, as behaviour 8 matches. */
const isOne = (word: string, stems: readonly string[]) => stems.some((stem) => holds([word], stem));

/**
 * The places of behaviour 65's basket: each segment, by its words, that holds `checkout` and
 * is followed right after by one that holds a basket's word. With `literal`, only where both
 * segments stay literal in the operation's template, so that the template itself shows the
 * basket (recorded-index.ts isCheckoutBasket reads it there): a basket whose segments would
 * become parameters is left out, as any other `checkout` is.
 * @param segments  each segment's words
 * @param literal  for each segment, whether it stays literal
 */
function basketPlaces(segments: string[][], literal?: boolean[]) {
  return segments.flatMap((words, i) =>
    words.some((w) => isOne(w, ["checkout"])) &&
    // Stryker disable next-line ArrayDeclaration: past the last segment there is no word, and the mutant's word is no basket's
    (segments[i + 1] ?? []).some((w) => isOne(w, BASKET_WORDS)) &&
    (!literal || (literal[i] === true && literal[i + 1] === true))
      ? [i]
      : [],
  );
}

/**
 * The words of a request's path as behaviour 8 reads them, after behaviour 65's two narrowings,
 * with each word that no longer counts made empty, so that no phrase forms across the gap:
 * `checkout` right before a basket's segment, and, in a GET's or a HEAD's path that holds no
 * basket, `card` unless a word of CARD_BESIDE is in the path or `cards` comes after an
 * account's word. An account's word earlier in the same segment counts as well (`/myCards`):
 * the narrower reading leaves more out.
 * @param segments  decoded
 * @param literal  basketPlaces'
 */
function pathWords(
  segments: string[],
  method: string,
  literal?: boolean[],
): { words: string[]; basket: boolean } {
  const split = segments.map((seg) => wordsOf(seg));
  const places = basketPlaces(split, literal);
  const kept = split.map((words, i) =>
    places.includes(i) ? words.map((w) => (isOne(w, ["checkout"]) ? "" : w)) : words,
  );
  let words = kept.flat();
  if (places.length === 0 && (method === "GET" || method === "HEAD")) {
    const account = words.findIndex((w) => isOne(w, ACCOUNT_STEMS) || ACCOUNT_SELF.includes(w));
    const owned = account >= 0 && words.slice(account + 1).includes("cards");
    if (!owned && !words.some((w) => isOne(w, CARD_BESIDE))) {
      words = words.map((w) => (isOne(w, ["card"]) ? "" : w));
    }
  }
  return { words, basket: places.length > 0 };
}

/**
 * Why a read's path, built from its template and the agent's path arguments, is one that a
 * recording would have left out where its template was not (behaviours 23 and 65, decision 59),
 * or null: an argument that makes a basket under `checkout`, which is never a read; one that
 * turns the template's own `card` into a saved card's (`/api/{p1}/cards` with `me`); or one that
 * makes the path hold a word or phrase of behaviour 8 as a GET's path is read for it (a saved
 * card's `card` beside `saved`, `orders`, a payment phrase). recorded-request.ts calls it for a
 * GET or HEAD.
 * @param segments  the path as sent, decoded, a segment for each of the template's
 */
export function readPathRefusal(segments: string[]): "basket" | "card" | "paying" | null {
  // A server that decodes `%2F` routes one argument as several segments.
  const built = pathWords(
    segments.flatMap((seg) => seg.split("/")),
    "GET",
  );
  if (built.basket) return "basket";
  // Decision 59: the address the arguments make is read as a recording reads one, so a read
  // never reaches a path a recording would have left out (`/api/me/{p1}` with `orders`).
  if (payingWords(built.words))
    return built.words.some((w) => isOne(w, ["card"])) ? "card" : "paying";
  return null;
}

/** `application/json` or a type ending in `+json`, parameters ignored. */
export function isJsonType(contentType: unknown) {
  if (typeof contentType !== "string") return false;
  const type = mediaType(contentType);
  return type === "application/json" || /^[a-z0-9.!#$&^_-]+\/[a-z0-9.!#$&^_+-]*\+json$/.test(type);
}

const mediaType = (contentType: string) => (contentType.split(";")[0] ?? "").trim().toLowerCase();

function typeOf(value: unknown): JsonType {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "string":
      return "string";
    case "number":
    case "bigint":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "object";
  }
}

/** Whether `value` is a plain object of JSON (not an array, not null). */
const isRecord = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFieldName = (name: unknown) =>
  typeof name === "string" &&
  FIELD_NAME.test(name) &&
  !looksLikeData(name) &&
  !["__proto__", "constructor", "prototype"].includes(name);

/**
 * A query name to keep: a field name, or one with bracketed field names after it
 * (`filter[q]`, `page[size]`, `filter[price][gte]`), as JSON:API and Rails name theirs, at most
 * MAX_BRACKETS of them; each part is held to isFieldName, and the name's letters and digits as
 * a whole to looksLikeData, so that neither `sort[<id>]` nor an id split over parts is kept.
 */
function isQueryName(name: string) {
  if (!QUERY_NAME.test(name)) return false;
  const parts = /^([^[\]]+)((?:\[[^[\]]+\])*)$/.exec(name);
  if (!parts) return false;
  // Stryker disable next-line StringLiteral: the second group always matches, if only the empty string
  const inner = [...(parts[2] ?? "").matchAll(/\[([^[\]]+)\]/g)].map((m) => m[1]);
  return (
    inner.length <= MAX_BRACKETS &&
    [parts[1], ...inner].every(isFieldName) &&
    !looksLikeData(name.replace(/[[\]]/g, "_"))
  );
}

/**
 * Whether a name that FIELD_NAME allows still reads as data rather than as a name the site's
 * program chose (gap G6): a dotted name (`john.smith`, a token's parts); digits at two places or
 * more than two in all (`order12345`, `t3_abc12x`, `dQw4w9WgXcQ`); eight hex characters or `-`
 * with a digit among them (a UUID or a hash that starts with a letter); or a change of case
 * between letters more often than a camelCase name has (`XyZaBcDeFgHi`). `line1`, `v2Items`
 * and `productIdForCartLine` stay names.
 */
export function looksLikeData(name: string) {
  if (name.includes(".")) return true;
  const digitRuns = name.match(/\d+/g) ?? [];
  // Stryker disable next-line StringLiteral: the join is read only when there is one run of digits, which has no separator
  if (digitRuns.length > 1 || digitRuns.join("").length > 2) return true;
  if ([...name.matchAll(/[0-9a-fA-F-]{8,}/g)].some((m) => /\d/.test(m[0]))) return true;
  const letters = name.replace(/[^A-Za-z]/g, "");
  // Stryker disable next-line ArrayDeclaration: one change of case counts as none, both below the four that make data
  const changes = (letters.match(/[a-z](?=[A-Z])/g) ?? []).length;
  return changes >= 4 && changes * 3 > letters.length;
}

/**
 * A JSON value's shape to `levels` levels, with no value in it.
 */
export function shapeOf(value: unknown, levels: number = SHAPE_LEVELS): FieldShape {
  return limit(shapeAt(value, levels));
}

function shapeAt(value: unknown, levels: number): FieldShape {
  const type = typeOf(value);
  if (type === "array") {
    const list = value as unknown[];
    if (levels <= 0 || list.length === 0) return "array";
    let element: FieldShape | null = null;
    for (const item of list.slice(0, MAX_ARRAY_ELEMENTS)) {
      const shape = shapeAt(item, levels - 1);
      element = element === null ? shape : mergeShapes(element, shape);
    }
    return [element!];
  }
  if (type !== "object" || !isRecord(value)) return type;
  if (levels <= 0) return "object";
  const names = Object.keys(value as object);
  if (names.length > MAX_SHAPE_FIELDS || !names.every(isFieldName)) return "object";
  const record = value as Record<string, unknown>;
  // fromEntries defines each name as an own property, so `__proto__` stays a plain name.
  return Object.fromEntries(names.map((name) => [name, shapeAt(record[name], levels - 1)]));
}

/** The TypeText a shape is when it cannot stay a map or a list. */
const asText = (shape: FieldShape) =>
  typeof shape === "string" ? shape : Array.isArray(shape) ? "array" : "object";

function joinTypes(a: string, b: string): TypeText {
  const parts = new Set([...a.split("|"), ...b.split("|")]);
  return JSON_TYPES.filter((t) => parts.has(t)).join("|");
}

/**
 * The shape of values that were seen with shape `a` and with shape `b`.
 */
export function mergeShapes(a: FieldShape, b: FieldShape): FieldShape {
  if (Array.isArray(a) && Array.isArray(b)) {
    return [mergeShapes(a[0] as FieldShape, b[0] as FieldShape)];
  }
  if (isRecord(a) && isRecord(b)) {
    const left = a as Record<string, FieldShape>;
    const right = b as Record<string, FieldShape>;
    const names = [...Object.keys(left)];
    for (const name of Object.keys(right)) if (!Object.hasOwn(left, name)) names.push(name);
    if (names.length > MAX_SHAPE_FIELDS) return "object";
    return Object.fromEntries(
      names.map((name): [string, FieldShape] => {
        const l = Object.hasOwn(left, name) ? left[name] : undefined;
        const r = Object.hasOwn(right, name) ? right[name] : undefined;
        const shape = l === undefined ? r : r === undefined ? l : mergeShapes(l, r);
        return [name, shape!];
      }),
    );
  }
  return joinTypes(asText(a), asText(b));
}

/** The names a shape holds over all its levels. */
function nameCount(shape: FieldShape): number {
  if (Array.isArray(shape)) return nameCount(shape[0] as FieldShape);
  if (typeof shape === "string") return 0;
  let n = 0;
  for (const inner of Object.values(shape)) n += 1 + nameCount(inner);
  return n;
}

/** `shape` with every map or list below `levels` levels plain. */
function cut(shape: FieldShape, levels: number): FieldShape {
  if (typeof shape === "string") return shape;
  if (levels <= 0) return asText(shape);
  if (Array.isArray(shape)) return [cut(shape[0] as FieldShape, levels - 1)];
  return Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, cut(v, levels - 1)]));
}

/**
 * A shape within MAX_SHAPE_NAMES names, its deepest levels cut first, so that one wide reply
 * cannot fill the description's MAX_DESCRIPTION_CHARS.
 */
function limit(shape: FieldShape) {
  let levels = SHAPE_LEVELS;
  let out = shape;
  while (levels > 0 && nameCount(out) > MAX_SHAPE_NAMES) out = cut(shape, --levels);
  return out;
}

/**
 * The names every element of a list holds, kept by the rules of field names (behaviour 9), or
 * null when the value is not a list or holds no element. An element that is not a map, or whose
 * names are not kept, holds none.
 */
function itemNamesOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  let names: string[] | null = null;
  for (const item of value.slice(0, MAX_ARRAY_ELEMENTS)) {
    const shape = shapeOf(item, 1);
    const own = isRecord(shape) ? Object.keys(shape) : [];
    names = names === null ? own : names.filter((n) => own.includes(n));
  }
  return names;
}

/** The names both lists hold; null says nothing. */
const commonNames = (a: string[] | null, b: string[] | null) =>
  a && b ? a.filter((n) => b.includes(n)) : (a ?? b);

/** A top-level map's shape, or null when it is not one. */
function fieldsOf(value: unknown) {
  if (!isRecord(value)) return null;
  const shape = shapeOf(value);
  return isRecord(shape) ? (shape as Record<string, FieldShape>) : null;
}

/** @returns undefined when it is not JSON */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } /* Stryker disable next-line BlockStatement: without the return the function returns undefined all the same */ catch {
    return undefined;
  }
}

/**
 * The JSON texts of a reply, for ReplyMemory: the whole text (`whole`, when it parses), or
 * the text behind a prefix (JSON_PREFIX), or one JSON text per line (NDJSON, JSON Lines); null
 * for any other text.
 */
function jsonRoots(text: string, whole: unknown): unknown[] | null {
  // Stryker disable next-line ConditionalExpression: a text that parsed whole parses again below; `whole` saves that parse
  if (whole !== undefined) return [whole];
  const bare = text.replace(JSON_PREFIX, "");
  // Stryker disable next-line ConditionalExpression: a text with no prefix did not parse whole, nor would it again
  const behind = bare === text ? undefined : parseJson(bare);
  if (behind !== undefined) return [behind];
  // Lines of JSON objects or arrays only: any other text is searched whole, without a parse a line.
  // Stryker disable next-line Regex,ConditionalExpression: a guard for speed; lines that do not parse give null all the same
  if (!/^\s*[[{]/.test(bare)) return null;
  const lines = bare.split("\n").filter((line) => line.trim() !== "");
  const values: unknown[] = [];
  for (const line of lines) {
    const value = parseJson(line);
    if (value === undefined) break;
    values.push(value);
  }
  return values.length === lines.length ? values : null;
}

/**
 * The strings of `text` written as JSON strings with an escape in them (`\\u0041`, `\\/`), as JSON
 * reads them, which a search of the text misses. A hand scan, in one pass: a string runs from a
 * quote past escaped pairs to the next quote, and one that a line's end or the text's end cuts
 * is skipped from where it was cut.
 */
function escapedStrings(text: string): string[] {
  const out: string[] = [];
  let at = text.indexOf('"');
  while (at !== -1) {
    let end = at + 1;
    let escape = false;
    // Stryker disable next-line EqualityOperator: text[text.length] is undefined, which ends the loop too
    for (; end < text.length; end++) {
      const c = text[end];
      if (c === '"' || c === "\n") break;
      if (c === "\\") {
        escape = true;
        end++;
        // A line's end ends the string, also after a backslash: JSON's strings span no line.
        if (text[end] === "\n") break;
      }
    }
    const closed = text[end] === '"';
    // Stryker disable next-line ConditionalExpression,EqualityOperator,LogicalOperator: a guard for speed; an unclosed or longer literal gives no string to keep
    const parses = closed && end - at < MAX_ESCAPED_CHARS;
    if (escape && parses) {
      const v = parseJson(text.slice(at, end + 1));
      if (typeof v === "string") out.push(v);
    }
    // The quote that closed a string without an escape may open the next one, so that a stray
    // quote before it (`5" then "…"`) pairs no quote wrongly; each gap is then read twice at most.
    at = closed && !escape ? end : text.indexOf('"', end + 1);
  }
  return out;
}

/**
 * What the replies of a recording handed to the page, for test 2 or decision 61: of JSON, its
 * strings of 8 to 32 characters at any depth (only such values can be kept); of any other text,
 * the text whole, searched for a value, and its JSON strings with an escape in them. `full`: a
 * reply was past a bound (MAX_REPLY_STRINGS, the walk's, MAX_REPLY_TEXT or MAX_REPLY_TEXTS), so
 * it may hold any value.
 */
class ReplyMemory {
  #strings: Set<string> = new Set();
  #texts: Set<string> = new Set();
  #chars = 0;
  full = false;

  /**
   * Reads one reply: its text, and its JSON texts (`roots`, from jsonRoots) or null, and the JSON
   * strings with an escape of a text that is not JSON (`escaped`, from escapedStrings).
   */
  read(text: unknown, roots: unknown[] | null, escaped: () => readonly string[]) {
    // Stryker disable next-line ConditionalExpression: once full, nothing it holds is asked; the return saves the read
    if (this.full) return;
    if (roots !== null) {
      if (!walkStrings(roots, (v) => this.#add(v))) this.full = true;
      return;
    }
    // A text already kept, as a page that polls gets it again, costs nothing more.
    if (typeof text !== "string" || this.#texts.has(text)) return;
    if (text.length > MAX_REPLY_TEXT || this.#chars + text.length > MAX_REPLY_TEXTS) {
      this.full = true;
      return;
    }
    this.#chars += text.length;
    this.#texts.add(text);
    for (const v of escaped()) {
      if (!this.#add(v)) {
        this.full = true;
        return;
      }
    }
  }

  #add(v: string) {
    if (v.length < 8 || v.length > 32 || this.#strings.has(v)) return true;
    if (this.#strings.size >= MAX_REPLY_STRINGS) return false;
    this.#strings.add(v);
    return true;
  }

  /**
   * Whether a reply read held `value`; `full` aside. `search`: false past MAX_TEXT_SEARCHES, when
   * a value not among the strings counts as held if any text is kept.
   */
  holds(value: string, search: boolean) {
    if (this.#strings.has(value)) return true;
    if (!search) return this.#texts.size > 0;
    for (const text of this.#texts) if (text.includes(value)) return true;
    return false;
  }

  clear() {
    this.#strings.clear();
    this.#texts.clear();
    this.#chars = 0;
    this.full = false;
  }
}

/**
 * ReplyMemory's walk of parsed JSON, in the order a recursive walk takes, on a stack of its
 * own: one list of values per level, so that it never holds more than MAX_REPLY_DEPTH of them.
 */
function walkStrings(roots: unknown[], visit: (s: string) => boolean): boolean {
  const lists: unknown[][] = [roots];
  const next: number[] = [0];
  let nodes = 0;
  while (lists.length > 0) {
    const level = lists.length - 1;
    const list = lists[level]!;
    const i = next[level]!;
    if (i >= list.length) {
      lists.pop();
      next.pop();
      continue;
    }
    next[level] = i + 1;
    if (++nodes > MAX_REPLY_NODES || level > MAX_REPLY_DEPTH) return false;
    const v = list[i];
    if (typeof v === "string") {
      if (!visit(v)) return false;
    } else if (Array.isArray(v) || isRecord(v)) {
      lists.push(Array.isArray(v) ? v : Object.values(v as object));
      next.push(0);
    }
  }
  return true;
}

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * A hash of `text`, 8 hex characters (FNV-1a), for ids: stable across runs and platforms.
 */
function hash8(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * A GraphQL document read just enough: its definitions (type and name), the names it uses, and
 * whether it holds a literal or a comment. String contents are skipped, so that text inside a
 * string literal is never read as a definition.
 */
function scanDocument(doc: string) {
  const defs: { type: string; name: string | null }[] = [];
  const names: string[] = [];
  let literal = false;
  let comment = false;
  /** A name at the top level outside any definition: not a document Vimma can vouch for. */
  let stray = false;
  let braces = 0;
  let parens = 0;
  let pending: { type: string; name: string | null } | null = null;
  /** The last character that was not white space, for `@name` and `$name`. */
  // Stryker disable next-line StringLiteral: last is compared only with `@` and `$`
  let last = "";
  let i = 0;
  const n = doc.length;
  while (i < n) {
    const c = doc[i]!;
    if (c === "#") {
      comment = true;
      while (i < n && doc[i] !== "\n" && doc[i] !== "\r") i++;
      continue;
    } else if (c === '"') {
      literal = true;
      if (doc.startsWith('"""', i)) {
        i += 3;
        while (i < n && !doc.startsWith('"""', i)) i += doc.startsWith('\\"""', i) ? 4 : 1;
        i += 3;
      } else {
        i++;
        while (i < n && doc[i] !== '"' && doc[i] !== "\n") i += doc[i] === "\\" ? 2 : 1;
        i++;
      }
      // Stryker disable next-line StringLiteral: last is compared only with `@` and `$`
      last = '"';
    } else if (
      /[0-9]/.test(c) ||
      // Stryker disable next-line StringLiteral: a minus before a digit is a literal either way, since the digit is one; the fallback for a final minus is no digit either way
      (c === "-" && /[0-9]/.test(doc[i + 1] ?? ""))
    ) {
      literal = true;
      i++;
      while (i < n && /[\w.+-]/.test(doc[i]!)) i++;
      // Stryker disable next-line StringLiteral: last is compared only with `@` and `$`
      last = "0";
    } else if (/[A-Za-z_]/.test(c)) {
      const start = i;
      while (i < n && /\w/.test(doc[i]!)) i++;
      const word = doc.slice(start, i);
      names.push(word);
      if (braces === 0 && parens === 0 && last !== "@" && last !== "$") {
        if (pending === null) {
          pending = ["query", "mutation", "subscription", "fragment"].includes(word)
            ? { type: word, name: null }
            : { type: "other", name: null };
        } else if (
          pending.name === null &&
          // Stryker disable next-line StringLiteral,ConditionalExpression: the name of a stray definition is never read, and the stray name refuses the document
          pending.type !== "other"
        ) {
          pending.name = word;
        }
        if (pending.type === "other") stray = true;
      }
      // Stryker disable next-line StringLiteral: last is compared only with `@` and `$`
      last = "a";
    } else {
      if (c === "{") {
        if (braces === 0 && parens === 0) {
          defs.push(pending ?? { type: "query", name: null });
          pending = null;
        }
        braces++;
      } else if (c === "}") braces = Math.max(0, braces - 1);
      else if (c === "(") parens++;
      else if (c === ")") parens = Math.max(0, parens - 1);
      if (!/[\s,]/.test(c)) last = c;
      i++;
    }
  }
  if (pending !== null) stray = true;
  return { defs, names, literal, comment: comment || stray };
}

/**
 * The GraphQL parts of a request: from a JSON object body, or from the query string of a GET.
 * Null when it is not GraphQL (no `query` and no persisted-query hash).
 * @param body  the parsed JSON body, or undefined
 */
function graphqlParts(url: URL, method: string, body: unknown) {
  let operationName: unknown;
  let query: unknown;
  let variables: unknown;
  let extensions: unknown;
  let transport: "post" | "get";
  let repeated = false;
  if (isRecord(body)) {
    const b = body as Record<string, unknown>;
    ({ operationName, query, variables, extensions } = b);
    transport = "post";
  } else if (method === "GET" && body === undefined) {
    const p = url.searchParams;
    if (!p.has("query") && !p.has("extensions")) return null;
    // Only the first of a repeated parameter is read here, while a server may take the last.
    repeated = ["query", "operationName", "variables", "extensions"].some(
      (k) => p.getAll(k).length > 1,
    );
    operationName = p.get("operationName") ?? undefined;
    query = p.get("query") ?? undefined;
    const vars = p.get("variables");
    // Variables that are not a JSON object cannot be described, so the operation is not callable.
    // Stryker disable next-line StringLiteral: a variables text that does not parse is refused as no object, and the empty string is no object either
    variables = vars === null ? undefined : (parseJson(vars) ?? "unreadable");
    const ext = p.get("extensions");
    extensions = ext === null ? undefined : parseJson(ext);
    transport = "get";
  } else return null;
  const persisted = isRecord(extensions)
    ? (extensions as Record<string, unknown>).persistedQuery
    : undefined;
  const hashValue = isRecord(persisted)
    ? (persisted as Record<string, unknown>).sha256Hash
    : undefined;
  // A `query` that holds no definition is a REST search's parameter (`?query=oat`), not GraphQL.
  const scan = typeof query === "string" ? scanDocument(query) : null;
  const defined = scan !== null && scan.defs.some((d) => d.type !== "other");
  if (typeof hashValue !== "string" && !defined) return null;
  return { operationName, query, scan, variables, hashValue, transport, repeated };
}

/**
 * What a GraphQL request's parts say: its name and type, its document when it may be kept, its
 * hash, its variables' types, and the words that behaviour 8 reads.
 */
function readGraphql(parts: NonNullable<ReturnType<typeof graphqlParts>>) {
  // Stryker disable next-line BooleanLiteral: without a query string there is no document to keep, which is all these flags decide
  const scan = parts.scan ?? { defs: [], names: [], literal: false, comment: false };
  const ops = scan.defs.filter((d) => d.type !== "fragment" && d.type !== "other");
  let name: string | null = null;
  let type = "unknown";
  if (typeof parts.operationName === "string" && parts.operationName !== "") {
    name = parts.operationName;
    const def = ops.find((d) => d.name === name);
    const only = ops.length === 1 ? ops[0] : undefined;
    if (def) type = def.type;
    else if (only && only.name === null) type = only.type;
  } else if (ops.length === 1) {
    name = ops[0]!.name;
    type = ops[0]!.type;
  }
  if (typeof parts.query !== "string") type = "unknown";
  const document =
    typeof parts.query === "string" &&
    ops.length > 0 &&
    !scan.literal &&
    !scan.comment &&
    parts.query.length <= MAX_DOCUMENT_CHARS
      ? parts.query
      : null;
  const hash =
    typeof parts.hashValue === "string" && SHA256.test(parts.hashValue)
      ? parts.hashValue.toLowerCase()
      : null;
  /** null: they cannot be described */
  let variables: Record<string, TypeText> | null = {};
  if (parts.variables !== undefined && parts.variables !== null) {
    const v = parts.variables;
    if (!isRecord(v)) variables = null;
    else {
      const names = Object.keys(v as object);
      variables =
        names.length > MAX_SHAPE_FIELDS || !names.every(isFieldName)
          ? null
          : Object.fromEntries(names.map((k) => [k, typeOf((v as Record<string, unknown>)[k])]));
    }
  }
  const variableNames = isRecord(parts.variables) ? Object.keys(parts.variables as object) : [];
  const words = [
    ...(typeof parts.operationName === "string" ? [parts.operationName] : []),
    ...ops.flatMap((d) => (d.name ? [d.name] : [])),
    // A write's document is read whole: an order can be placed by a field of a mutation of any
    // name (`mutation Go { submitOrder }`), while a query's words only select what to read.
    ...(type === "query" ? [] : scan.names),
  ];
  // A read for behaviour 8 (decision 6): its document says query, or it came by GET with no
  // document that defines another kind, since GraphQL over HTTP runs only queries from a GET (a
  // server answers a mutation sent that way with 405), and a persisted query sent by GET has no
  // document to say so. Only a write's variable names are read for the words.
  // Two operations of the requested name: graphql-js runs the last, while the type above is
  // the first's, so neither is vouched for.
  const ambiguous = name !== null && ops.filter((d) => d.name === name).length > 1;
  const read =
    !parts.repeated &&
    !ambiguous &&
    (type === "query" ||
      (parts.transport === "get" && type === "unknown" && ops.every((d) => d.type === "query")));
  return {
    name: name !== null && GRAPHQL_NAME.test(name) ? name : null,
    type,
    document,
    hash,
    variables,
    variableNames,
    words,
    read,
    transport: parts.transport,
    // Every operation the document defines, whichever one the request runs.
    defined: ops.flatMap((d) => (d.name ? [d.name] : [])),
    // Behaviour 67: sent by GET as a hash alone, with no document to say what it is; a repeated
    // parameter may make the server run another hash than the one read here.
    hashGet:
      parts.transport === "get" &&
      typeof parts.query !== "string" &&
      hash !== null &&
      !parts.repeated,
  };
}

/** A `query` that can hold a document: an empty or blank one, or null, is none. */
const hasQuery = (v: unknown) => typeof v === "string" && v.trim() !== "";

/**
 * Behaviour 70: GraphQL sent by a bare id, `variables` with no `query` and no persisted-query
 * hash, whatever the id beside it is called, since that id chooses what runs.
 * @param sent  the body, its list's elements, or a form's fields as an object
 */
function sentByBareId(url: URL, method: string, sent: unknown[]) {
  const bare = (b: unknown) =>
    isRecord(b) &&
    Object.hasOwn(b as object, "variables") &&
    !hasQuery((b as Record<string, unknown>).query) &&
    // Stryker disable next-line StringLiteral: graphqlParts reads a body's object whatever the method
    graphqlParts(url, "POST", b) === null;
  if (sent.some(bare)) return true;
  const p = url.searchParams;
  return (
    method === "GET" &&
    p.has("variables") &&
    !hasQuery(p.get("query")) &&
    graphqlParts(url, method, undefined) === null
  );
}

/**
 * An observation read: null when it cannot be one of a site's requests at all.
 */
function readObservation(observation: unknown, site: string | null) {
  if (!isRecord(observation)) return null;
  const o = observation as Record<string, unknown>;
  if (typeof o.url !== "string" || typeof o.method !== "string") return null;
  const url = new URL(o.url);
  // Too long to record (or with an empty segment), though still read for behaviour 8's words, so excludedBy stays true to it.
  // An empty segment but the last (`//api`) is left out too: readDescription refuses `//`, which
  // a server may read as the start of another host's address.
  const tooLong =
    url.pathname.length > MAX_PATH_CHARS ||
    url.pathname.split("/").length > MAX_SEGMENTS + 1 ||
    url.pathname.includes("//");
  const method = o.method.toUpperCase();
  // Decoded twice, so that `%2563heckout` reads as `checkout` for a server that decodes again.
  const raw = url.pathname.split("/");
  const path = pathWords(
    raw.map((seg) => decodeSegment(decodeSegment(seg))),
    method,
    raw.map(isLiteral),
  );
  const pageHost = typeof o.pageHost === "string" ? o.pageHost.toLowerCase() : "";
  const pageWords = addressWords(o.pageUrl);
  const contentType = typeof o.requestContentType === "string" ? o.requestContentType : "";
  const bodyText = typeof o.requestBody === "string" ? o.requestBody : null;
  const jsonBody = bodyText !== null && isJsonType(contentType) ? parseJson(bodyText) : undefined;
  const parts = graphqlParts(url, method, jsonBody);
  const graphql = parts ? readGraphql(parts) : null;
  // What behaviour 8 reads goes beyond what may be kept: a body is read as JSON whatever its type
  // (`fetch` sends a string as text/plain), each request of a batch, and an application/graphql
  // document, because leaving out too much is the safe direction.
  const anyJson = bodyText === null ? undefined : (jsonBody ?? parseJson(bodyText));
  // Every element of a list, not the first MAX_ARRAY_ELEMENTS a shape merges: a list body can be
  // called (decision 53), so a word or a bare id in its last element is as sent as in its first.
  // The recorder's body limit (512 KiB) bounds the reading.
  const sent = Array.isArray(anyJson) ? anyJson : [anyJson];
  // A form's fields as an object: GraphQL can be posted as one (`query=…&variables=…`), and
  // Facebook's form posts carry a bare id as `doc_id` beside `variables`.
  const form =
    bodyText !== null && mediaType(contentType) === "application/x-www-form-urlencoded"
      ? [Object.fromEntries(new URLSearchParams(bodyText))]
      : // Stryker disable next-line ArrayDeclaration: every reader of form skips an entry that is no object
        [];
  const sentGraphql = [...sent, ...form].flatMap((b) => {
    // Stryker disable next-line StringLiteral: graphqlParts reads a body's object whatever the method
    const p = isRecord(b) ? graphqlParts(url, "POST", b) : null;
    return p ? [readGraphql(p)] : [];
  });
  if (bodyText !== null && mediaType(contentType) === "application/graphql") {
    const scan = scanDocument(bodyText);
    sentGraphql.push(
      readGraphql({
        operationName: undefined,
        query: bodyText,
        scan,
        variables: undefined,
        hashValue: undefined,
        // Stryker disable next-line StringLiteral: a document sent as application/graphql is read for its words only, and transport is not among them
        transport: "post",
        // Stryker disable next-line BooleanLiteral: repeated only decides a read, and such a document's variables, which a read leaves out, are none
        repeated: false,
      }),
    );
  }
  const sub = (host: string) =>
    site && isOwnHost(site, host) && host !== site ? host.slice(0, -(site.length + 1)) : "";
  const bareId = graphql === null && sentByBareId(url, method, [...sent, ...form]);
  // Stryker disable next-line ConditionalExpression: JSON.parse(null) is null, which no reader tells from undefined
  const reply = once(() => (typeof o.replyBody === "string" ? parseJson(o.replyBody) : undefined));
  return {
    o,
    url,
    tooLong,
    path,
    method,
    pageHost,
    pageWords,
    contentType,
    bodyText,
    jsonBody,
    graphql,
    sub,
    sent,
    sentGraphql,
    bareId,
    form,
    // Parsed at the first use and kept for the observation's later reads (its shape, behaviour
    // 66, the tracker and both reads of ReplyMemory).
    reply,
    replyRoots: once(() =>
      typeof o.replyBody === "string" ? jsonRoots(o.replyBody, reply()) : null,
    ),
    // Called by ReplyMemory.read for a text reply only.
    replyEscaped: once(() => escapedStrings(String(o.replyBody))),
  };
}

/** `make`'s value, made at the first call. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

/** Behaviour 66: how deep an acknowledgement is read; a deeper reply holds data. */
const MAX_ACK_DEPTH = 4;

/**
 * Whether an object of a telemetry write's reply holds data: a string, a number, a list with an
 * element, or an object that holds data. `true`, `false`, `null`, `{}` and `[]` only acknowledge
 * (OpenTelemetry's `{"partialSuccess":{}}`, `{"ok":true}`).
 */
function holdsData(v: unknown, depth: number): boolean {
  if (v === null || typeof v === "boolean") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (!isRecord(v)) return true;
  if (depth >= MAX_ACK_DEPTH) return true;
  return Object.values(v as object).some((x) => holdsData(x, depth + 1));
}

/**
 * Behaviour 66's third kind: JSON sent as text/plain, to a host of the site other than the page's,
 * with no header but those the browser sets and the CORS-safelisted `Content-Language`: a request
 * made so that it needs no CORS preflight, as `navigator.sendBeacon` sends a string and a tracker's
 * script on a host of the site (Bloomreach's `br-api`) sends its events. Such a request carries the
 * site's cookies all the same, so they do not tell it apart; a site's own API on another host sends
 * a header of its script (an anti-forgery token, an Authorization), and needs a preflight anyway.
 */
function isBeacon(r: NonNullable<ReturnType<typeof readObservation>>) {
  // From another origin a PUT, PATCH or DELETE needs a preflight whatever its type.
  if (r.method !== "POST") return false;
  if (mediaType(r.contentType) !== "text/plain" || r.url.hostname === r.pageHost) return false;
  const body = r.bodyText === null ? undefined : parseJson(r.bodyText);
  if (!isRecord(body) && !Array.isArray(body)) return false;
  // A search sent this way is a read the agent needs: its words in a top-level field (decision
  // 51's names), or a search's word in a literal segment of its path.
  const items = Array.isArray(body) ? body.slice(0, MAX_ARRAY_ELEMENTS) : [body];
  if (items.some((b) => isRecord(b) && Object.keys(b as object).some(searchNameApart))) {
    return false;
  }
  const segments = r.url.pathname.split("/").filter((seg) => seg !== "" && isLiteral(seg));
  if (segments.some(searchNameApart)) return false;
  // Stryker disable next-line ArrayDeclaration: an entry that is not a pair is skipped either way
  const headers = Array.isArray(r.o.requestHeaders) ? r.o.requestHeaders : [];
  return headers.every((pair) => {
    if (!Array.isArray(pair) || typeof pair[0] !== "string") return true;
    const lower = pair[0].toLowerCase();
    return (
      BROWSER_HEADERS.has(lower) || /^(?:sec|proxy)-/.test(lower) || lower === "content-language"
    );
  });
}

/**
 * Whether behaviour 66 leaves a request out as telemetry: a write, not read as GraphQL, whose
 * path has more segments that are not literal than literal ones (an anti-bot sensor's
 * `/Qx7Lm2Pa9/t4k1/ZrW8nB`), that is sent as a beacon (isBeacon), or whose path or host label left
 * of the site holds a telemetry word and whose reply holds no data. A reply that was too long to
 * read, or that does not parse, is not judged empty; an empty one is.
 */
function isTelemetry(r: NonNullable<ReturnType<typeof readObservation>>) {
  // GraphQL by a bare id (behaviour 70) is GraphQL too.
  if (
    r.method === "GET" ||
    r.method === "HEAD" ||
    r.graphql ||
    r.sentGraphql.length > 0 ||
    r.bareId
  ) {
    return false;
  }
  const segments = r.url.pathname.split("/").filter((seg) => seg !== "");
  const literal = segments.filter(isLiteral).length;
  if (segments.length - literal > literal) return true;
  if (isBeacon(r)) return true;
  const segmentWords = segments.map((seg) => wordsApart(decodeSegment(decodeSegment(seg))));
  const isWord = (w: string, list: readonly string[]) => list.some((t) => w === t || w === `${t}s`);
  // A basket's or a list's write is the shop's, whatever its product is called.
  if (segmentWords.flat().some((w) => isWord(w, SHOP_LIST_WORDS))) return false;
  // A telemetry word leads its host label or path segment (`metrics`, `Metric-Batch`, `otlp`), so
  // that a product's name with one inside (`google-pixel`, `dark-rum`) does not count.
  const leading = [
    ...r
      .sub(r.url.hostname)
      .split(".")
      .map((label) => wordsApart(label)[0]),
    ...segmentWords.map((words) => words[0]),
  ];
  if (!leading.some((w) => w !== undefined && isWord(w, TELEMETRY_WORDS))) return false;
  if (typeof r.o.replyBody !== "string") return false;
  if (r.o.replyBody.trim() === "") return true;
  const reply = r.reply();
  // A reply that does not parse is not judged empty either: the classes stay narrow (decision 44).
  if (reply === undefined) return false;
  // A bare value, or a list whose objects hold no data, at the top.
  if (Array.isArray(reply)) return !reply.some((x) => isRecord(x) && holdsData(x, 1));
  return !(isRecord(reply) && holdsData(reply, 0));
}

function exclusion(r: NonNullable<ReturnType<typeof readObservation>>) {
  // A host's labels are read whole: behaviour 65 narrows the words of the path alone.
  const host = wordsOf(`${r.sub(r.url.hostname)} ${r.sub(r.pageHost)}`);
  if (payingWords([...host, ...r.path.words])) return "path";
  const graphqls = [...(r.graphql ? [r.graphql] : []), ...r.sentGraphql];
  // GraphQL whose operation has no name and no readable document says nothing of what it does.
  // A query with a literal is recorded as before, a REST write that cannot be called (gap G3).
  if (
    graphqls.some(
      (g) => g.name === null && g.document === null && g.words.length === 0 && g.type !== "query",
    )
  ) {
    return "operation";
  }
  if (readsAsPaying(graphqls.flatMap((g) => g.words).join(" / "))) return "operation";
  // Stryker disable next-line ArrayDeclaration: the mutant's entry reads as the words stryker, was and here, none of behaviour 8's, and none starts one of its phrases
  const fields: string[] = [];
  for (const b of r.sent) if (isRecord(b)) fields.push(...Object.keys(b as object));
  // A read's variables choose what to read (`order: "desc"` sorts a listing); a write's may
  // place the order (`paymentId`).
  for (const g of graphqls) if (!g.read) fields.push(...g.variableNames);
  const type = mediaType(r.contentType);
  if (r.bodyText !== null && type === "application/x-www-form-urlencoded") {
    fields.push(...new URLSearchParams(r.bodyText).keys());
  }
  if (r.bodyText !== null && type === "multipart/form-data") {
    // Stryker disable next-line StringLiteral: the group always matches when the pattern does
    for (const m of r.bodyText.matchAll(/\bname="([^"]{0,200})"/g)) fields.push(m[1] ?? "");
  }
  // One text of every name, read once: a body of thousands of names costs one pass.
  if (readsAsPaying(fields.join(" / "))) return "field";
  if (r.o.paymentSignal === true) return "signal";
  return null;
}

/**
 * Why behaviour 8 leaves a request out, or null. Matched as api-allowance.ts wordsOf matches.
 * Never throws: an observation that cannot be read is null here and ignored by observe.
 * @param site  the recording's site: with it, the host's labels left of the site, and those of
 *   the page, are read as part of the path (`checkout.shop.example`)
 */
export function excludedBy(
  observation: Observation,
  site?: string,
): "path" | "operation" | "field" | "signal" | null {
  try {
    const r = readObservation(observation, typeof site === "string" ? site : null);
    return r ? exclusion(r) : null;
  } catch {
    return null;
  }
}

/** The parts of an operation that operationId reads. */
type IdParts = {
  kind: "rest" | "graphql";
  method: string;
  host: string;
  path: string;
  graphql?: Pick<GraphqlShape, "name" | "type">;
};

/**
 * Behaviour 11's id: `[<sub>:]<method>-<path words>` for REST and `[<sub>:]<type>-<Name>` for
 * GraphQL, where <sub> is the host's labels left of the site joined by "." and is left out for
 * the site itself and for `www.<site>`; path parameters read p1, p2; a GraphQL operation of
 * unknown type reads `graphql-<Name>`. Longer than 100 characters: cut at 91 and ended with "-"
 * and 8 hex characters of a hash of the whole. The same on every recording of the same traffic.
 */
export function operationId({ kind, method, host, path, graphql }: IdParts, site: string) {
  const sub = host === site || host === `www.${site}` ? "" : host.slice(0, -(site.length + 1));
  let tail;
  if (kind === "graphql" && graphql) {
    tail = `${graphql.type === "unknown" ? "graphql" : graphql.type}-${graphql.name}`;
  } else {
    const words = path
      .split("/")
      .filter(Boolean)
      .map((s) => s.replace(/[{}]/g, ""));
    tail = [method.toLowerCase(), ...words].join("-");
  }
  const id = sub ? `${sub}:${tail}` : tail;
  return id.length > ID_CHARS ? `${id.slice(0, ID_CUT)}-${hash8(id)}` : id;
}

/**
 * One operation as RecordingShapes holds it: shapes and literal segments only.
 */
export type Held = {
  kind: "rest" | "graphql";
  method: string;
  host: string;
  from: string;
  /** a literal, or null for a parameter */
  segments: (string | null)[];
  query: Set<string>;
  /**
   * the names of `query` that every request carried, of which the description names the paging
   * ones (decision 74)
   */
  queryAlways: Set<string>;
  /** lower case to the name first seen */
  headers: Map<string, string>;
  /**
   * the `Accept` every request that a script set one for carried, as keptMediaType keeps it;
   * undefined: none was set; null: one broke the rule, or two differed
   */
  accept: string | null | undefined;
  /**
   * the `Content-Type` every request that sent a body a call sends again carried, as
   * keptBodyType keeps it (behaviour 56); undefined: no such body; null: one broke the rule, or
   * two differed
   */
  contentType: string | null | undefined;
  body: RecordedBody | null;
  /** `hashGet`: every request was a GET with a hash and no document (behaviour 67) */
  graphql: {
    name: string;
    types: Set<GraphqlShape["type"]>;
    unknown: boolean;
    badVariables: boolean;
    variables: Record<string, TypeText>;
    hash: string | null;
    document: string | null;
    transport: "post" | "get";
    hashGet: boolean;
  } | null;
  /** the reply state below is of 2xx replies only */
  ok: boolean;
  /** a request of it got a reply other than 2xx, or none (behaviour 68) */
  failed: boolean;
  /** a request of it got a 201 or a 202: it made something */
  created: boolean;
  status: number;
  replyTop: "object" | "array" | "other";
  reply: Record<string, FieldShape>;
  replyAlways: string[];
  /**
   * the names every element of every list reply held, which the merge of literals compares
   * (behaviour 64); null when no list reply held an element
   */
  replyItem: string[] | null;
  seen: number;
  uncallable: boolean;
  /**
   * a write whatever its method (GraphQL without a name or by a bare id, a basket under
   * `checkout`)
   */
  write: boolean;
  /** a basket under `checkout`, whose literals are never merged */
  basket: boolean;
  /** the keys of the observations merged into it, which name it to DerivedTracker */
  keys: Set<string>;
  /**
   * for each segment, whether a page that sent it showed its literal in its address (showsIn),
   * which only the merge of literals reads
   */
  shown: boolean[];
};

const template = (segments: (string | null)[]) => {
  let p = 0;
  return "/" + segments.map((s) => (s === null ? `{p${++p}}` : s)).join("/");
};

function keyOf(h: Held) {
  return h.graphql
    ? `graphql ${h.host} ${h.graphql.name}`
    : `${h.method} ${h.host} ${h.segments.map((s) => (s === null ? "{}" : s)).join("/")}`;
}

function otherType(contentType: unknown) {
  const type = typeof contentType === "string" ? mediaType(contentType) : "";
  return BARE_MEDIA_TYPE.test(type) ? type : "application/octet-stream";
}

const FORM_TYPE = "application/x-www-form-urlencoded";
/** A form's field name: a plain name, no `.` (Spring and ASP.NET bind `a.b` as nested). */
const FORM_NAME = /^[A-Za-z_$][\w$-]{0,63}$/;

/**
 * A request body's fields as its script sent them (behaviour 9), so that a call sends the same
 * shape: a JSON object, whose top-level names may be a batch's indexes; JSON sent as text/plain,
 * as fetch sends a string; a form's names, each value a string. `fields` is null when the body has a shape Vimma does not
 * send again (the operation is not callable); a GET or HEAD with a Content-Type and no body, as
 * axios and fetch wrappers send one, has none. Null: no body.
 */
function bodyOf(
  r: NonNullable<ReturnType<typeof readObservation>>,
): { body: RecordedBody; fields: Record<string, FieldShape> | null } | null {
  // Browsers send none with a GET or a HEAD; a call of one sends none either.
  if (r.method === "GET" || r.method === "HEAD") return null;
  const type = mediaType(r.contentType);
  const plain = r.jsonBody === undefined && r.bodyText !== null && type === "text/plain";
  const json = plain ? parseJson(r.bodyText!) : r.jsonBody;
  // GraphQL sent as a string stays a body Vimma does not send: a REST operation would let the
  // agent write its document (gap G3).
  if (isRecord(json) && r.sentGraphql.length === 0) {
    const fields = bodyFields(json as object);
    return {
      body: { type: "json", fields: fields ?? {}, ...(plain ? { contentType: "text/plain" } : {}) },
      fields,
    };
  }
  // Decision 53: a list of objects (K-Ruoka's basket lines) is kept by its elements' fields. A
  // GraphQL batch, or a list whose elements a shape would not all read, is not sent again.
  if (Array.isArray(json) && r.sentGraphql.length === 0) {
    const fields = listFields(json);
    return {
      body: {
        type: "json",
        list: true,
        fields: fields ?? {},
        ...(plain ? { contentType: "text/plain" } : {}),
      },
      fields,
    };
  }
  // A form that sends GraphQL stays a body Vimma does not send, as a JSON one does (gap G3).
  if (r.bodyText !== null && type === FORM_TYPE && r.sentGraphql.length === 0) {
    const fields = formFields(r.bodyText);
    return { body: { type: "form", fields: fields ?? {} }, fields };
  }
  if (r.bodyText === null && r.contentType === "") return null;
  return { body: { type: "other", contentType: otherType(r.contentType) }, fields: null };
}

/**
 * A JSON object body's fields; its top-level names may instead be a batch's indexes, all of them
 * and exactly 0 to n-1 (BODY_NAME), so that a map keyed by small ids keeps no value.
 */
function bodyFields(value: object) {
  const names = Object.keys(value);
  if (names.length > MAX_SHAPE_FIELDS) return null;
  if (!names.every(isFieldName) && !isBatch(names)) return null;
  const record = value as Record<string, unknown>;
  const shape = limit(
    Object.fromEntries(names.map((n) => [n, shapeAt(record[n], SHAPE_LEVELS - 1)])),
  );
  return isRecord(shape) ? (shape as Record<string, FieldShape>) : null;
}

/**
 * A JSON list body's fields: those of its elements, merged, when it holds 1 to
 * MAX_ARRAY_ELEMENTS elements and each is an object whose names are plain field names (no batch
 * index); null otherwise, since a list cut short or of other values is not one shape to send.
 */
function listFields(list: unknown[]) {
  if (list.length === 0 || list.length > MAX_ARRAY_ELEMENTS) return null;
  let fields: Record<string, FieldShape> | null = null;
  for (const element of list) {
    if (!isRecord(element)) return null;
    const names = Object.keys(element as object);
    if (!names.every(isFieldName)) return null;
    const own = bodyFields(element as object);
    if (!own) return null;
    fields = fields === null ? own : mergeFields(fields, own);
    if (!fields) return null;
  }
  return fields;
}

/** A form body's names, each once and a plain field name. */
function formFields(text: string) {
  const names = [...new URLSearchParams(text).keys()];
  const unique = new Set(names);
  if (unique.size !== names.length || unique.size > MAX_SHAPE_FIELDS) return null;
  if (![...unique].every((n) => isFieldName(n) && FORM_NAME.test(n))) return null;
  return Object.fromEntries([...unique].map((n): [string, FieldShape] => [n, "string"]));
}

/**
 * One observation's operation, of one request.
 */
function heldOf(r: NonNullable<ReturnType<typeof readObservation>>): Held {
  const { o, url, graphql } = r;
  const segments = url.pathname
    .split("/")
    .slice(1)
    .map((s) => (s === "" || isLiteral(s) ? s : null));
  let uncallable = false;
  let body: Held["body"] = null;
  let gql: Held["graphql"] = null;
  // Behaviour 65: a basket under `checkout` is a write whatever its method.
  let write = r.path.basket;
  if (graphql && graphql.name !== null) {
    if (graphql.variables === null) uncallable = true;
    if (graphql.hash === null && graphql.document === null) uncallable = true;
    const known = ["query", "mutation", "subscription"].includes(graphql.type);
    gql = {
      name: graphql.name,
      types: new Set(known ? [graphql.type as GraphqlShape["type"]] : []),
      // A hash seen without its document may name another operation of the same name, so it
      // keeps the type unknown, a write, whatever a document of another request says.
      unknown: !known && (graphql.document !== null || graphql.hash !== null),
      badVariables: graphql.variables === null,
      variables: graphql.variables ?? {},
      hash: graphql.hash,
      document: graphql.document,
      transport: graphql.transport,
      hashGet: graphql.hashGet,
    };
  } else {
    // Gap G3: GraphQL without a name stays the endpoint's write, never callable, so that no
    // relabel can turn a generic operation that sends any mutation into a read. GraphQL by a
    // bare id (behaviour 70) too: a call would let the agent choose the id, and so what runs.
    if (graphql || r.bareId) write = uncallable = true;
    const kept = bodyOf(r);
    if (kept) {
      body = kept.body;
      if (!kept.fields) uncallable = true;
    }
  }
  const query: Set<string> = new Set();
  if (!gql) {
    for (const name of url.searchParams.keys()) {
      if (query.size < MAX_NAMES && isQueryName(name)) query.add(name);
    }
  }
  const headers: Map<string, string> = new Map();
  if (Array.isArray(o.requestHeaders)) {
    for (const pair of o.requestHeaders) {
      const name = Array.isArray(pair) ? pair[0] : undefined;
      if (!isHeaderName(name)) continue;
      const lower = name.toLowerCase();
      // browserSetsHeader: the names readDescription refuses, which a call never sends.
      if (BROWSER_HEADERS.has(lower) || browserSetsHeader(lower) || headers.has(lower)) {
        continue;
      }
      if (headers.size >= MAX_NAMES) break;
      headers.set(lower, name);
    }
  }
  const status =
    typeof o.status === "number" && Number.isInteger(o.status) && o.status >= 100 && o.status <= 599
      ? o.status
      : 0;
  const reply = r.reply();
  const replyFields = fieldsOf(reply);
  return {
    kind: gql ? "graphql" : "rest",
    method: r.method,
    host: url.hostname,
    from: r.pageHost,
    segments,
    query,
    queryAlways: new Set(query),
    headers,
    accept: acceptOf(o.requestHeaders),
    contentType: bodyTypeOf(r, body, gql),
    body,
    graphql: gql,
    ok: status >= 200 && status <= 299,
    failed: !(status >= 200 && status <= 299),
    created: status === 201 || status === 202,
    status,
    replyTop: replyFields ? "object" : Array.isArray(reply) ? "array" : "other",
    reply: replyFields ?? {},
    replyAlways: replyFields ? Object.keys(replyFields) : [],
    replyItem: itemNamesOf(reply),
    seen: 1,
    uncallable,
    write,
    basket: r.path.basket,
    keys: new Set(),
    // Only whether each literal shows in the page's address is held, never the address.
    shown: segments.map((s) => typeof s === "string" && s !== "" && showsIn(s, r.pageWords)),
  };
}

/**
 * The `Accept` a request's script set, as Held keeps it (behaviour 56): undefined when it carried
 * none or the browser's own `*` `/` `*` (the Fetch standard's value when a script sets none).
 */
function acceptOf(requestHeaders: unknown): Held["accept"] {
  if (!Array.isArray(requestHeaders)) return undefined;
  const values = requestHeaders
    .filter((pair) => Array.isArray(pair) && String(pair[0]).toLowerCase() === "accept")
    .map((pair) => pair[1]);
  if (values.length === 0 || (values.length === 1 && values[0] === "*/*")) return undefined;
  return values.length === 1 ? keptMediaType(values[0], { list: true }) : null;
}

/**
 * The `Content-Type` of a request's body as Held keeps it (behaviour 56): of a body a call sends
 * again, a JSON object, JSON sent as text, a form or GraphQL by POST, held to the format it was
 * read as; undefined for no such body.
 */
function bodyTypeOf(
  r: NonNullable<ReturnType<typeof readObservation>>,
  body: Held["body"],
  gql: Held["graphql"],
): Held["contentType"] {
  if (r.bodyText === null) return undefined;
  const format = bodyFormat({
    kind: gql ? "graphql" : "rest",
    body: gql ? null : body,
    graphql: gql ? { transport: gql.transport } : undefined,
  });
  return format === null ? undefined : keptBodyType(r.contentType, format);
}

/**
 * The headers of one request that its operation's shape names, a page's script set them, each as
 * often as it was sent: ConstantsTracker reads two values of one name as no constant.
 */
function scriptHeaders(
  r: NonNullable<ReturnType<typeof readObservation>>,
  h: Held,
): [string, string][] {
  const out: [string, string][] = [];
  // Stryker disable next-line ArrayDeclaration: an entry that is not a pair is skipped either way
  for (const pair of Array.isArray(r.o.requestHeaders) ? r.o.requestHeaders : []) {
    if (!Array.isArray(pair) || typeof pair[0] !== "string" || typeof pair[1] !== "string")
      continue;
    if (h.headers.has(pair[0].toLowerCase())) out.push([pair[0], pair[1]]);
  }
  return out;
}

/**
 * The parameters of one request whose names its shape may hold (behaviour 58): each query
 * parameter but a GraphQL operation's own, each top-level field of a JSON object body, and each
 * GraphQL variable, by POST or GET. A value below the top level is no parameter.
 */
function paramsOf(
  r: NonNullable<ReturnType<typeof readObservation>>,
  h: Held,
): [string, unknown, "query" | "json"][] {
  const out: [string, unknown, "query" | "json"][] = [];
  /** @param names  the names the shape holds */
  const fields = (obj: unknown, names: readonly string[]) => {
    if (!isRecord(obj)) return;
    const held = new Set(names);
    // Stryker disable next-line MethodExpression: a request's own shape holds at most MAX_SHAPE_FIELDS names, below MAX_NAMES
    for (const [name, value] of Object.entries(obj as object).slice(0, MAX_NAMES)) {
      if (held.has(name)) out.push([name, value, "json"]);
    }
  };
  if (h.graphql) {
    // Variables only as the shape holds them: none when it could not read them.
    if (h.graphql.badVariables) return out;
    const sent =
      r.method === "GET" ? parseJson(r.url.searchParams.get("variables") ?? "") : undefined;
    fields(
      r.method === "GET"
        ? sent
        : isRecord(r.jsonBody)
          ? (r.jsonBody as Record<string, unknown>).variables
          : undefined,
      Object.keys(h.graphql.variables),
    );
    return out;
  }
  // GraphQL without a name is no operation of its own (gap G3): its envelope is no parameter.
  if (r.graphql) return out;
  for (const [name, value] of r.url.searchParams) {
    if (out.length >= MAX_NAMES * 4) break;
    if (h.query.has(name)) out.push([name, value, "query"]);
  }
  // Fields only as the shape holds them: a body it holds as the plain object has none.
  if (h.body?.type === "json") fields(r.jsonBody, Object.keys(h.body.fields));
  return out;
}

/**
 * The values of one request that behaviour 63 may derive, as DerivedTracker takes them: each
 * path segment by its index, decoded, each query parameter the shape holds, and each top-level
 * string field of a JSON or form body the shape holds. None of a GraphQL request, whose variables
 * are below the body's top level (decision 41).
 */
function derivableParams(
  r: NonNullable<ReturnType<typeof readObservation>>,
  h: Held,
): ["path" | "query" | "body", string, string][] {
  const out: ["path" | "query" | "body", string, string][] = [];
  if (h.graphql || r.graphql || h.kind !== "rest") return out;
  // Every value a request carried is handed on, also one that cannot match (a short segment, a
  // number), since behaviour 63 asks that each request carrying the parameter matched. A name
  // repeated in one request is one value, or none that matches when the repeats differ, so that
  // one request never counts as several.
  const add = (place: "path" | "query" | "body", entries: [string, unknown][]) => {
    const seen: Map<string, string> = new Map();
    for (const [name, value] of entries) {
      const text = typeof value === "string" ? value : "";
      // Stryker disable next-line StringLiteral: a value of differing repeats is to match nothing, which the mutant's text does not either
      seen.set(name, seen.has(name) && seen.get(name) !== text ? "" : text);
    }
    for (const [name, value] of seen) out.push([place, name, value]);
  };
  add(
    "path",
    r.url.pathname
      .split("/")
      .slice(1)
      .map((segment, i): [string, unknown] => {
        try {
          return [String(i), decodeURIComponent(segment)];
        } catch {
          // A segment that does not decode is no value a call could send again.
          // Stryker disable next-line StringLiteral: a segment that does not decode is to match nothing, as the mutant's text does not either
          return [String(i), ""];
        }
      }),
  );
  add(
    "query",
    [...r.url.searchParams].filter(([name]) => h.query.has(name)).slice(0, MAX_NAMES * 2),
  );
  const fields = (entries: [string, unknown][], names: readonly string[]) => {
    const held = new Set(names);
    add("body", entries.filter(([name]) => held.has(name)).slice(0, MAX_NAMES));
  };
  if (h.body?.type === "json") {
    const json =
      // Stryker disable next-line LogicalOperator: a body parsed as JSON parses alike again
      r.jsonBody === undefined && r.bodyText !== null ? parseJson(r.bodyText) : r.jsonBody;
    if (isRecord(json)) fields(Object.entries(json as object), Object.keys(h.body.fields));
  } else if (h.body?.type === "form" && r.bodyText !== null) {
    fields([...new URLSearchParams(r.bodyText)], Object.keys(h.body.fields));
  }
  return out;
}

/** One operation's Accept from two of its parts. */
const joinAccept = (a: Held["accept"], b: Held["accept"]) =>
  a === undefined ? b : b === undefined || a === b ? a : null;

function mergeFields(a: Record<string, FieldShape>, b: Record<string, FieldShape>) {
  const merged = limit(mergeShapes(a, b));
  return isRecord(merged) ? (merged as Record<string, FieldShape>) : null;
}

/**
 * Whether two JSON or form bodies are sent alike: with the same type, both a list or neither.
 */
function sameSending(a: RecordedBody, b: RecordedBody) {
  // Stryker disable next-line LogicalOperator: combine asks only for two bodies of one type, JSON or form
  if (a.type !== "json" || b.type !== "json") return true;
  // A list and an object are not one body to send (decision 53).
  return a.contentType === b.contentType && a.list === b.list;
}

/**
 * `a` and `b` as one operation, `b` the later; neither is changed.
 */
function combine(a: Held, b: Held): Held {
  let uncallable = a.uncallable || b.uncallable;
  let body: Held["body"] = a.body ?? b.body;
  if (a.body && b.body) {
    const [x, y] = [a.body, b.body];
    if (x.type !== "other" && x.type === y.type && sameSending(x, y)) {
      const fields = mergeFields(x.fields, y.fields);
      if (!fields) uncallable = true;
      body = { ...y, fields: fields ?? {} };
    } else {
      // Requests that sent another kind of body are not one shape to send again.
      // Stryker disable next-line StringLiteral: a body of another kind is never callable (heldOf)
      if (x.type !== y.type || x.type !== "other") uncallable = true;
      body = y.type === "other" ? y : x;
    }
  }
  let graphql: Held["graphql"] = null;
  // Stryker disable next-line LogicalOperator: one key holds GraphQL or none (keyOf), and literals merge only REST
  if (a.graphql && b.graphql) {
    const variables: Record<string, TypeText> = { ...a.graphql.variables };
    for (const [k, t] of Object.entries(b.graphql.variables)) {
      variables[k] = Object.hasOwn(variables, k) ? joinTypes(variables[k]!, t) : t;
    }
    graphql = {
      name: b.graphql.name,
      types: new Set([...a.graphql.types, ...b.graphql.types]),
      unknown: a.graphql.unknown || b.graphql.unknown,
      badVariables: a.graphql.badVariables || b.graphql.badVariables,
      variables: Object.fromEntries(Object.entries(variables)),
      hash: b.graphql.hash ?? a.graphql.hash,
      document: b.graphql.document ?? a.graphql.document,
      transport: b.graphql.transport,
      hashGet: a.graphql.hashGet && b.graphql.hashGet,
    };
    // A document or hash seen once makes the operation sendable, whatever a later request held.
    uncallable =
      (a.uncallable && b.uncallable) ||
      graphql.badVariables ||
      Object.keys(variables).length > MAX_SHAPE_FIELDS ||
      (graphql.hash === null && graphql.document === null);
  }
  // The reply's state comes from 2xx replies once one was seen: an error's body says nothing of
  // the fields the drift rule should expect.
  const replyFrom = a.ok === b.ok ? null : a.ok ? a : b;
  let reply: Pick<Held, "ok" | "status" | "replyTop" | "reply" | "replyAlways" | "replyItem">;
  if (replyFrom) reply = replyFrom;
  else if (a.replyTop !== b.replyTop) {
    reply = {
      ok: b.ok,
      status: b.status,
      replyTop: "other",
      reply: {},
      replyAlways: [],
      replyItem: null,
    };
  } else {
    const fields = mergeFields(a.reply, b.reply);
    reply = {
      ok: b.ok,
      status: b.status,
      replyTop: a.replyTop,
      reply: fields ?? {},
      replyAlways: fields ? a.replyAlways.filter((n) => b.replyAlways.includes(n)) : [],
      replyItem: commonNames(a.replyItem, b.replyItem),
    };
  }
  const headers: Map<string, string> = new Map(a.headers);
  for (const [k, v] of b.headers)
    if (!headers.has(k) && headers.size < MAX_NAMES) headers.set(k, v);
  return {
    kind: a.kind,
    method: b.method,
    host: a.host,
    from: b.from,
    segments: a.segments.map((s, i) => (s === b.segments[i] ? s : null)),
    query: new Set([...a.query, ...b.query].slice(0, MAX_NAMES)),
    queryAlways: new Set([...a.queryAlways].filter((n) => b.queryAlways.has(n))),
    headers,
    accept: joinAccept(a.accept, b.accept),
    contentType: joinAccept(a.contentType, b.contentType),
    body,
    graphql,
    ok: reply.ok,
    failed: a.failed || b.failed,
    created: a.created || b.created,
    status: reply.status,
    replyTop: reply.replyTop,
    reply: reply.reply,
    replyAlways: reply.replyAlways,
    replyItem: reply.replyItem,
    seen: a.seen + b.seen,
    uncallable,
    write: a.write || b.write,
    // Stryker disable next-line LogicalOperator: a REST key holds one path, which is a basket in every request or in none, and only the merge of literals reads basket, for REST alone
    basket: a.basket || b.basket,
    keys: new Set([...a.keys, ...b.keys]),
    shown: a.segments.map((_, i) => Boolean(a.shown[i] || b.shown[i])),
  };
}

/**
 * The names the merge of literals compares (behaviour 64): an object reply's top-level names, or
 * the names every element of a list held; null for a list that never held an element.
 */
function replyNames(h: Held): string | null {
  if (h.replyTop !== "array") return `${h.replyTop} ${Object.keys(h.reply).sort().join(",")}`;
  // The names every element held, not any element's: a field a site leaves out when it has no
  // value (an image on some posts) must not keep three user names literal (decision 42).
  return h.replyItem === null ? null : `array ${[...h.replyItem].sort().join(",")}`;
}

/**
 * The words of a page's address, in lower case: the runs of letters and digits of its path, its
 * query and its fragment (a hash route), each decoded. A literal made of them is data the page
 * shows, such as a search's words or a user's name (decision 64).
 */
function addressWords(pageUrl: unknown): Set<string> {
  const words: Set<string> = new Set();
  if (typeof pageUrl !== "string" || pageUrl.length > MAX_ADDRESS_CHARS) return words;
  let url;
  try {
    url = new URL(pageUrl);
  } catch {
    return words;
  }
  for (const part of [url.pathname, url.search, url.hash]) {
    const text = decodeSegment(decodeSegment(part.replace(/\+/g, " "))).toLowerCase();
    for (const w of text.split(/[^\p{L}\p{N}]+/u)) if (w) words.add(w);
  }
  return words;
}

/**
 * Whether a literal segment shows in a page's address: each of its words, split at `-` and
 * `_`, is a word of the address.
 */
function showsIn(literal: string, words: Set<string>) {
  const own = literal.toLowerCase().split(/[-_]+/).filter(Boolean);
  return own.length > 0 && own.every((w) => words.has(w));
}

/**
 * Whether the segment after `before` names one of the API's resources (behaviour 64, decision
 * 64): right after an API version or `api`, a segment is a word of the site's program, such as
 * Verkkokauppa's `product-search` beside `autocomplete`, whose JSON:API replies share their
 * top-level names, and as a parameter an agent would have to guess it.
 */
const namesResource = (before: string | null | undefined) =>
  typeof before === "string" && (VERSION_SEGMENT.test(before) || before.toLowerCase() === "api");

/**
 * Decision 64: siblings right after an API version or `api` stay apart when they are the API's
 * own resources: each one's requests carry a set of query names of its own, and none of them
 * shows in the address of a page that sent it. Words that are data (a search's, a user's name)
 * share their query names, or show in the page's address, and still become a parameter.
 */
function staysApart(group: Held[], at: number) {
  // Stryker disable next-line OptionalChaining: a group holds at least MERGE_LITERALS operations
  if (!namesResource(group[0]?.segments[at - 1])) return false;
  // Each literal its own set of query names: one search paged or sorted once differs from its
  // siblings in a name only, and must not keep their words.
  const forms = new Set(group.map((h) => [...h.query].sort().join("&")));
  if (forms.size < group.length) return false;
  return !group.some((h) => h.shown[at]);
}

type Place = { byNames: Map<string, Held[]>; empty: Held[] };

/**
 * Gap G1: three or more literals at one place, in REST operations that otherwise share method,
 * host, every other segment and the reply's names (behaviour 64), become a parameter there.
 * @param held  in the order first seen
 */
function mergeLiterals(held: Held[]) {
  let ops = held;
  for (;;) {
    let merged = false;
    for (let at = 0; !merged; at++) {
      /** The operations alike but for the literal at `at`, by the names their replies hold. */
      const places: Map<string, Place> = new Map();
      let any = false;
      for (const h of ops) {
        const s = h.segments[at];
        if (s === undefined) continue;
        any = true;
        // A basket's `checkout` and basket segments must stay in its template (behaviour 65).
        if (h.kind !== "rest" || h.basket || s === null || s === "") continue;
        const others = h.segments.map((x, i) => (i === at ? "*" : x === null ? "{}" : x));
        const key = `${h.method} ${h.host} ${others.join("/")}`;
        const place: Place = places.get(key) ?? { byNames: new Map(), empty: [] };
        places.set(key, place);
        const names = replyNames(h);
        if (names === null) place.empty.push(h);
        else place.byNames.set(names, [...(place.byNames.get(names) ?? []), h]);
      }
      if (!any) break;
      const groups: Held[][] = [];
      for (const { byNames, empty } of places.values()) {
        groups.push(...byNames.values());
        // An empty list says nothing of a shape: it joins its list siblings when they agree, and
        // stays apart when they do not, so that it never decides which of two shapes is merged.
        const lists = [...byNames.keys()].filter((k) => k.startsWith("array "));
        // Stryker disable next-line OptionalChaining: the key comes from the map's own keys
        if (lists.length === 1) byNames.get(lists[0]!)?.push(...empty);
        else if (lists.length === 0 && empty.length > 0) groups.push(empty);
      }
      for (const group of groups) {
        if (new Set(group.map((h) => h.segments[at])).size < MERGE_LITERALS) continue;
        if (staysApart(group, at)) continue;
        const one = group
          .map((h) => ({ ...h, segments: h.segments.map((s, i) => (i === at ? null : s)) }))
          .reduce(combine);
        ops = [...ops.filter((h) => !group.includes(h)), one];
        merged = true;
        break;
      }
    }
    if (!merged) return ops;
  }
}

/**
 * Behaviour 12: a REST GET or HEAD, or a GraphQL query, is a read; and by behaviour 67 a GraphQL
 * operation of unknown type that every request sent by GET as a hash alone, since GraphQL over
 * HTTP runs only queries from a GET (decision 45).
 * @param notByGet  `<host> <name>` of each GraphQL operation that a request sent another way
 *   than its own (a batch, a text or GraphQL body), which counts against it
 */
function heldRead(h: Held, notByGet: ReadonlySet<string>) {
  if (h.write) return false;
  if (!h.graphql) return h.method === "GET" || h.method === "HEAD";
  const type = graphqlType(h);
  if (type === "query") return true;
  return (
    type === "unknown" &&
    h.graphql.hashGet &&
    // Stryker disable next-line ConditionalExpression: hashGet holds only when every request came by GET
    h.method === "GET" &&
    !notByGet.has(`${h.host} ${h.graphql.name}`) &&
    !notByGet.has("*")
  );
}

/**
 * An operation's kept `Content-Type` (behaviour 56), left out when it is the type a call sends its
 * body with anyway, so that the description of a site that sends Vimma's own types is unchanged.
 */
function ownContentType(h: Held): { contentType?: string } {
  if (typeof h.contentType !== "string") return {};
  const format = bodyFormat({
    kind: h.kind,
    body: h.graphql ? null : h.body,
    graphql: h.graphql ? { transport: h.graphql.transport } : undefined,
  });
  if (format === null || keptBodyType(h.contentType, format) !== h.contentType) return {};
  return h.contentType.toLowerCase() === OWN_BODY_TYPES[format].toLowerCase()
    ? {}
    : { contentType: h.contentType };
}

/**
 * Decision 74: the paging names (decision 68) every request of the operation sent in its query,
 * names only, which a call then requires, because a site such as K-Ruoka answers 400 to a
 * search without the offset its page always sent. Written only when there is one, so that a
 * description kept before the key reads as it did.
 */
function pagingOf(h: Held) {
  // Test 1's count: fewer requests say too little, and Lidl's search, sent once with an offset,
  // takes its words alone.
  if (h.seen < MIN_CONSTANT_REQUESTS) return {};
  const paging = [...h.queryAlways].filter((n) => h.query.has(n) && pagingName(n)).sort();
  return paging.length ? { paging } : {};
}

/**
 * @param notByGet  as heldRead's
 */
function operationOf(h: Held, id: string, notByGet: ReadonlySet<string>): RecordedOperation {
  const read = heldRead(h, notByGet);
  const g = h.graphql;
  return {
    id,
    kind: h.kind,
    read,
    callable: !h.uncallable,
    method: h.method,
    host: h.host,
    from: h.from,
    path: template(h.segments),
    query: [...h.query].sort(),
    ...pagingOf(h),
    headers: [...h.headers.values()].sort(),
    ...(typeof h.accept === "string" ? { accept: h.accept } : {}),
    ...ownContentType(h),
    body: g ? null : h.body,
    ...(g && {
      graphql: {
        name: g.name,
        type: graphqlType(h),
        variables: g.variables,
        hash: g.hash,
        document: g.document,
        transport: g.transport,
      },
    }),
    status: h.status,
    // Behaviour 68: only an operation whose every reply was a 2xx may be offered as a search to
    // keep as a read; written only when one was not, so that a description kept before the key
    // reads as it did.
    ...(h.failed ? { failed: true } : {}),
    ...(h.created ? { created: true } : {}),
    replyTop: h.replyTop,
    reply: h.reply,
    replyAlways: h.replyAlways,
    seen: h.seen,
    // Stryker disable next-line ArrayDeclaration: description() and storageValues() read the derived values from the tracker, not this list
    derived: [],
  };
}

/** One type seen in every document, or unknown. */
function graphqlType(h: Held): GraphqlShape["type"] {
  // Stryker disable next-line OptionalChaining: graphqlType is called only for an operation with GraphQL
  const types = h.graphql?.types ?? new Set<GraphqlShape["type"]>();
  // Stryker disable next-line OptionalChaining: graphqlType is called only for an operation with GraphQL
  return types.size === 1 && !h.graphql?.unknown ? [...types][0]! : "unknown";
}

type ShapesOptions = { site: string; maxOperations?: number };

export class RecordingShapes {
  #site: string;
  #max: number;
  #held: Map<string, Held> = new Map();
  /** heldRead's `notByGet`. */ #notByGet: Set<string> = new Set();
  #dropped: Set<string> = new Set();
  #excluded = 0;
  #telemetry = 0;
  #observed = 0;
  /** A request to one of the site's own hosts carried a cookie (decision 57). */
  #cookie = false;
  #merged: Held[] | null = null;
  // A cookie's name is held to the rule of field names: a dot or digits make it data.
  #derive = new DerivedTracker({ cookieName: (name) => !looksLikeData(name) });
  /** Test 2's values (behaviour 57): what a kept value may not hold. */
  #origin = new OriginValues();
  /**
   * What earlier replies of reads, and of requests left out, held: a parameter's value that one
   * held is refused (test 2, as a derived value is); once full, every value of 8 or more is.
   */
  #replies = new ReplyMemory();
  /**
   * Strings of 8 to 32 characters that a request carried before any read's reply held them
   * (decision 61): a later reply that names one back echoes the page's value, so it is not
   * refused for that. Past the bound none is added, and such a value is refused as before.
   */
  #sentFirst: Set<string> = new Set();
  /**
   * What any own-host reply held (#noteHandedOut): a value it held is never added to
   * #sentFirst; once full, no value is.
   */
  #handed = new ReplyMemory();
  /** Behaviours 57 and 58: the values that may be kept beside shapes. */
  #constants = new ConstantsTracker({ origin: this.#origin });

  constructor({ site, maxOperations = MAX_RECORDED_OPERATIONS }: ShapesOptions) {
    this.#site = String(site).toLowerCase();
    this.#max = maxOperations;
  }

  /**
   * Takes one observation. "ignored": not https, not an own host of the site, or a reply that is
   * not JSON (behaviour 7's part that needs no browser); "excluded": behaviour 8, counted and
   * nothing else kept; "seen": merged into its operation. Never throws, whatever the page sent.
   * "telemetry": behaviour 66, counted as "excluded" is.
   */
  observe(observation: Observation): "seen" | "excluded" | "telemetry" | "ignored" {
    if (!this.#cookie && this.#sentCookie(observation)) this.#cookie = true;
    let r: ReturnType<typeof readObservation> = null;
    try {
      r = readObservation(observation, this.#site);
      if (r) this.#originOf(r);
      if (!r) return "ignored";
      // Behaviour 67: a name sent in a body, also one left out or in a batch, was not only ever
      // sent by GET as its hash, so it is no read by that rule.
      const names = r.sentGraphql.flatMap((g) => [...(g.name ? [g.name] : []), ...g.defined]);
      // A body that names the operation without a document or a hash (a bare id's) sent it too.
      for (const b of [...r.sent, ...r.form]) {
        const name = isRecord(b) ? (b as Record<string, unknown>).operationName : null;
        if (typeof name === "string" && GRAPHQL_NAME.test(name)) names.push(name);
      }
      for (const name of names) {
        // Past the cap, "*" stands for every name: none is then a read by this rule.
        this.#notByGet.add(
          this.#notByGet.size < MAX_NOT_BY_GET ? `${r.url.hostname} ${name}` : "*",
        );
      }
      if (!this.#takes(r)) {
        // An own host's request that left no shape (a reply that is not JSON) still carried its
        // values: one that differs refuses the name, and none adds to test 1's count. A read's
        // reply, or one of a request left out, still handed its values to the page.
        const left = exclusion(r) !== null;
        let read = left || READ_METHODS.has(r.method);
        if (this.#takes(r, { anyReply: true }) && !left) {
          const h = heldOf(r);
          this.#constantsOf(r, h, false);
          // A GraphQL query sent by POST is a read too.
          read ||= heldRead(h, this.#notByGet);
        }
        // A read's reply, or one of a request left out, of one of the site's own hosts still
        // handed its values to the page, whatever else kept it out of the shapes. A style sheet,
        // an image or a font cut short hands none to a script.
        if (isOwnHost(this.#site, r.url.hostname) && read) {
          this.#readReply(r, !NOT_TEXT.test(mediaType(String(r.o.replyContentType))));
        }
        return "ignored";
      }
      // A request left out still handed its reply's values to the page, whatever its method.
      if (exclusion(r)) {
        this.#excluded++;
        this.#observed++;
        this.#readReply(r);
        return "excluded";
      }
      if (isTelemetry(r)) {
        this.#telemetry++;
        this.#observed++;
        this.#readReply(r);
        return "telemetry";
      }
      const h = heldOf(r);
      this.#observed++;
      const key = keyOf(h);
      h.keys.add(key);
      const old = this.#held.get(key);
      if (old) this.#held.set(key, combine(old, h));
      else if (this.#held.size < this.#max) this.#held.set(key, h);
      else this.#dropped.add(key);
      // A dropped operation can never be named, so its values are never compared or kept; they
      // still refuse a name another request carried with another value.
      if (this.#held.has(key)) this.#compare(r, h, key);
      else {
        this.#constantsOf(r, h, false);
        // A read past the cap still handed its reply's values to the page.
        if (heldRead(h, this.#notByGet)) this.#readReply(r);
      }
      this.#merged = null;
      return "seen";
    } catch {
      return "ignored";
    } finally {
      // After this request's own values were judged: a reply hands its values out to later ones.
      if (r) this.#noteHandedOut(r);
    }
  }

  /**
   * Remembers the strings of 8 to 32 characters of any reply of one of the site's own hosts,
   * a write's, one past the cap or one that is not JSON included (decision 61), so that a value
   * the site handed out through such a reply is never excused as one the page sent first. It is
   * read as ReplyMemory reads it.
   */
  #noteHandedOut(r: NonNullable<ReturnType<typeof readObservation>>) {
    if (!isOwnHost(this.#site, r.url.hostname)) return;
    if (r.o.replyCut === true) this.#handed.full = true;
    else this.#handed.read(r.o.replyBody, r.replyRoots(), r.replyEscaped);
  }

  /**
   * Whether `observation` carried a cookie to one of the site's own hosts (decision 57): every
   * request the recorder hands over counts, also one that leaves no shape (a page, a left-out
   * checkout, a redirect). One whose address cannot be read counts when it carried any cookie,
   * and so does one whose container held a cookie for the site (`jarCookie`), the safe
   * direction: a call of a recording that sent one needs one.
   */
  #sentCookie(observation: Observation) {
    try {
      if (observation?.jarCookie === true) return true;
      const headers: unknown = observation?.requestHeaders;
      if (!Array.isArray(headers)) return false;
      const cookie = headers.some(
        (pair) =>
          Array.isArray(pair) &&
          typeof pair[0] === "string" &&
          pair[0].toLowerCase() === "cookie" &&
          typeof pair[1] === "string" &&
          pair[1].trim() !== "",
      );
      if (!cookie) return false;
      const at = typeof observation.url === "string" ? observation.url : "";
      if (!URL.canParse(at)) return true;
      return isOwnHost(this.#site, new URL(at).hostname.toLowerCase());
    } catch {
      return true;
    }
  }

  /**
   * The recording's container held a cookie for the site at its stop (decision 57): its calls
   * then need one, whatever the observed requests' headers showed.
   */
  heldCookie() {
    this.#cookie = true;
  }

  /**
   * Behaviour 7's checks that need no browser; `anyReply`: all but the reply's type.
   */
  #takes(
    r: NonNullable<ReturnType<typeof readObservation>>,
    { anyReply = false }: { anyReply?: boolean } = {},
  ) {
    const { url, o } = r;
    return (
      !r.tooLong &&
      url.protocol === "https:" &&
      HOST_NAME.test(url.hostname) &&
      url.port === "" &&
      url.username === "" &&
      url.password === "" &&
      METHODS.includes(r.method) &&
      isOwnHost(this.#site, url.hostname) &&
      /^[a-z0-9.-]+$/.test(r.pageHost) &&
      isOwnHost(this.#site, r.pageHost) &&
      (anyReply || isJsonType(o.replyContentType) || readsAsJson(o.replyContentType, o.replyBody))
    );
  }

  /**
   * Hands one request's script-set headers, cookies and, for a read, its reply to the tracker.
   */
  #compare(r: NonNullable<ReturnType<typeof readObservation>>, h: Held, key: string) {
    const headers: [string, string][] = [];
    const cookies: string[] = [];
    if (Array.isArray(r.o.requestHeaders)) {
      for (const pair of r.o.requestHeaders) {
        if (!Array.isArray(pair) || typeof pair[0] !== "string" || typeof pair[1] !== "string") {
          continue;
        }
        const lower = pair[0].toLowerCase();
        if (lower === "cookie") cookies.push(pair[1]);
        else if (h.headers.get(lower) === pair[0] && !headers.some(([n]) => n === pair[0])) {
          headers.push([pair[0], pair[1]]);
        }
      }
    }
    const read = h.ok && heldRead(h, this.#notByGet);
    const reply = read ? r.reply() : undefined;
    // This request's own values are judged against earlier replies only.
    this.#constantsOf(r, h, true, key);
    if (read) this.#readReply(r);
    const { matched, unheld } = this.#derive.request({
      op: key,
      read,
      headers,
      cookie: cookies.join("; "),
      reply,
      params: derivableParams(r, h),
      pageHost: typeof r.o.pageHost === "string" ? r.o.pageHost : "",
      storage: storageOf(r.o.storage),
    });
    // Test 2 refuses a value described as derived; which ones are is known only at the stop, so
    // every value that matched a source here counts, which is the stricter side, except one the
    // page sent before a reply held it (decision 61): no operation derives that one from a reply
    // in every request, and a cookie's value is test 2's by #originOf. Such a value the page sent
    // first that matched its storage is judged at the stop (#storageOrigin), except one past the
    // tracker's bound for its parameter.
    for (const value of matched) if (!this.#sentFirst.has(value)) this.#origin.add(value);
    for (const value of unheld) this.#origin.add(value);
  }

  /**
   * Hands one request's headers and parameters to the filter. A parameter's value that an earlier
   * reply of a read held is test 2's, as a derived header's is (behaviour 63 derives such values;
   * until then they are refused, never kept).
   * A value the page sent before any reply held it is the page's own, and a reply that names it
   * later echoes it (a store's id the reply's store carries), so it is not refused for that
   * (decision 61).
   * @param op  the key of the operation it was merged into
   */
  #constantsOf(
    r: NonNullable<ReturnType<typeof readObservation>>,
    h: Held,
    counts: boolean,
    op?: string,
  ) {
    const params = paramsOf(r, h);
    // Each distinct value once: a value the request repeats would give the same answers. The
    // first MAX_TEXT_SEARCHES of them are searched for in the kept texts.
    const judged: Set<string> = new Set();
    for (const [, value] of params) {
      if (typeof value !== "string" || value.length < 8) continue;
      // Stryker disable next-line ConditionalExpression: a guard for speed; a value judged again gives the same answers
      if (judged.has(value)) continue;
      judged.add(value);
      const search = judged.size <= MAX_TEXT_SEARCHES;
      if (this.#replies.full || this.#replies.holds(value, search)) {
        if (!this.#sentFirst.has(value)) this.#origin.add(value);
      } else if (
        value.length <= 32 &&
        !this.#handed.full &&
        !this.#handed.holds(value, search) &&
        this.#sentFirst.size < MAX_REPLY_STRINGS
      ) {
        this.#sentFirst.add(value);
      }
    }
    this.#constants.request({
      host: h.host,
      headers: scriptHeaders(r, h),
      params,
      counts,
      // Stryker disable next-line LogicalOperator: an op is given only with counts (#compare)
      ...(counts && op !== undefined ? { op } : {}),
    });
  }

  /**
   * Reads a reply for test 2 (#replies), or one cut at the body limit, which is not read, unless
   * `cutCounts` is false for it.
   */
  #readReply(r: NonNullable<ReturnType<typeof readObservation>>, cutCounts = true) {
    if (r.o.replyCut !== true) this.#replies.read(r.o.replyBody, r.replyRoots(), r.replyEscaped);
    else if (cutCounts) this.#replies.full = true;
  }

  /**
   * Values test 2 refuses besides the traffic's: the recorder hands it the cookies of the
   * recording's container at the stop, which cover those set by a page's script, a navigation or
   * a redirect, and those of hosts whose requests were not observed.
   */
  addOrigin(values: readonly unknown[]) {
    for (const value of values) this.#origin.add(value);
  }

  /**
   * The values of the traffic that pass the filter of behaviours 57 and 58, kept beside the
   * shapes and never in the description: headers a page's script set, and parameters' defaults.
   */
  constants(): ReturnType<ConstantsTracker["kept"]> {
    const { held, idOf } = this.#named();
    this.#storageOrigin(held, idOf);
    // Decision 68: a write's body is the agent's to fill, so a value only writes' bodies sent is
    // not kept. A POST whose path ends in a search's word, or in one word after it (a search's
    // words below MERGE_LITERALS distinct ones stay literal: `product-search/oat`), is read as a
    // search here, whether or not the question offers it as one (isPostSearch's further checks),
    // since its body carries what the shop needs with every search (K-Ruoka's store id).
    const writes: Set<string> = new Set();
    for (const [h] of held) {
      if (heldRead(h, this.#notByGet)) continue;
      const segs = h.segments.filter((seg) => seg !== "");
      const [before, last] = [segs.at(-2), segs.at(-1)];
      const search =
        !h.write &&
        h.kind === "rest" &&
        h.method === "POST" &&
        ((typeof last === "string" && searchSegment(last)) ||
          (typeof before === "string" &&
            searchSegment(before) &&
            (typeof last !== "string" || (!changeText(last) && !readsAsPaying(last)))));
      if (!search) for (const key of h.keys) writes.add(key);
    }
    return this.#constants.kept(idOf, writes);
  }

  /**
   * Hands test 2 the values of each parameter described as derived from page storage (behaviour
   * 71): a call reads them from the page's storage, so they are not also kept as fixed values,
   * also when the page sent them before any reply held them (decision 61's excuse is for a
   * reply's echo). Only such parameters' values: one that matched the page's storage elsewhere
   * is judged as any other value is, so that a value decision 61 keeps for another operation
   * stays kept.
   */
  #storageOrigin(held: [Held, string][], idOf: Map<string, string>) {
    const operations = held.map(([h, id]) => operationOf(h, id, this.#notByGet));
    for (const value of this.#derive.storageValues(operations, idOf)) this.#origin.add(value);
  }

  /**
   * Hands test 2 the values of one request that a kept value may not hold: each cookie it sent,
   * and the value of each header that carries a sign-in or that the browser sets. Every request
   * the recorder saw counts, also one that leaves no shape.
   */
  #originOf(r: NonNullable<ReturnType<typeof readObservation>>) {
    // A value the reply's Set-Cookie set is a cookie the recording saw (behaviour 57, test 2).
    if (Array.isArray(r.o.replyCookies)) {
      for (const value of r.o.replyCookies) this.#origin.add(value);
    }
    if (!Array.isArray(r.o.requestHeaders)) return;
    for (const pair of r.o.requestHeaders) {
      if (!Array.isArray(pair) || typeof pair[0] !== "string" || typeof pair[1] !== "string") {
        continue;
      }
      const lower = pair[0].toLowerCase();
      // The media types are what is judged, so they are not values to judge them by.
      if (lower === "accept" || lower === "content-type") continue;
      if (lower === "cookie") {
        for (const part of pair[1].split(";")) {
          const at = part.indexOf("=");
          let value = part.slice(at + 1).trim();
          if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
            value = value.slice(1, -1);
          }
          // A cookie without a name is all value (RFC 6265bis, section 5.6).
          this.#origin.add(at >= 0 ? value : part.trim());
        }
      } else if (lower === "authorization" || lower === "proxy-authorization") {
        // Each part alone too (`Bearer <token>`, Digest's `nonce="<value>"`), so that a value
        // holding one is refused.
        this.#origin.add(pair[1]);
        for (const part of pair[1].split(/[\s,;="]+/)) this.#origin.add(part);
      } else if (BROWSER_HEADERS.has(lower) || lower.startsWith("sec-") || nameRefused(pair[0])) {
        // A script-set header whose name reads as a credential's (`X-Auth-Token`) carries one,
        // wherever the page keeps it.
        this.#origin.add(pair[1]);
      }
    }
  }

  #ops(): Held[] {
    this.#merged ??= mergeLiterals([...this.#held.values()]);
    return this.#merged;
  }

  /**
   * Each operation with its id, in the order of their keys, and the id of each key merged into
   * one: the description's ids, which the kept values of decision 61 are named by too.
   */
  #named(): { held: [Held, string][]; idOf: Map<string, string> } {
    const sorted = [...this.#ops()].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
    const ids: Set<string> = new Set();
    const idOf: Map<string, string> = new Map();
    const held = sorted.map((h): [Held, string] => {
      const graphql = h.graphql ? { name: h.graphql.name, type: graphqlType(h) } : undefined;
      const base = operationId({ ...h, path: template(h.segments), graphql }, this.#site);
      let id = base;
      for (let n = 0; ids.has(id); n++) {
        id = `${base.slice(0, ID_CUT)}-${hash8(`${keyOf(h)} ${n}`)}`;
      }
      ids.add(id);
      for (const key of h.keys) idOf.set(key, id);
      return [h, id];
    });
    return { held, idOf };
  }

  /** Seen operations so far (the status bar's number). */
  get operations() {
    return this.#ops().length;
  }

  get excluded() {
    return this.#excluded;
  }

  /** Writes left out as telemetry (behaviour 66). */
  get telemetry() {
    return this.#telemetry;
  }

  /** Observations taken that were not "ignored" (the cap of behaviour 33 counts these). */
  get observed() {
    return this.#observed;
  }

  /**
   * The description of what was seen so far: shapes only. Callable while the recording runs and
   * at its stop. `derived` names where each derived value comes from, never the value.
   * @param day  "YYYY-MM-DD"
   */
  description(day: string): RecordedDescription {
    const { held, idOf } = this.#named();
    // Before the media types below are judged, so that the order of the calls does not matter.
    this.#storageOrigin(held, idOf);
    let operations: RecordedOperation[] = held.map(([h, id]) => operationOf(h, id, this.#notByGet));
    const derived = this.#derive.sources(operations, idOf);
    const params = this.#derive.params(operations, idOf);
    operations = operations.map((op) => {
      const { accept, contentType, ...rest } = op;
      // Test 2 for a kept media type, against every value the recording saw (behaviour 56).
      const kept = {
        ...(accept !== undefined && !this.#origin.taints(accept) ? { accept } : {}),
        ...(contentType !== undefined && !this.#origin.taints(contentType) ? { contentType } : {}),
      };
      const derivedParams = params.get(op.id);
      return {
        ...rest,
        ...kept,
        derived: derived.get(op.id) ?? [],
        ...(derivedParams ? { derivedParams } : {}),
      };
    });
    operations.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let dropped = this.#dropped.size;
    const make = (list: RecordedOperation[]): RecordedDescription => ({
      format: DESCRIPTION_FORMAT,
      site: this.#site,
      recorded: day,
      excluded: this.#excluded,
      ...(this.#telemetry > 0 && { telemetry: this.#telemetry }),
      ...(!this.#cookie && { withoutCookie: true }),
      dropped,
      operations: list,
    });
    // Each shape is within MAX_SHAPE_NAMES, but MAX_RECORDED_OPERATIONS of them can still pass
    // what readDescription accepts: the largest go first, counted as dropped.
    // Each op's size in the text is measured once (its lines sit four spaces deeper there), and
    // the largest go until the sum fits; the text itself is then checked.
    const size = (op: RecordedOperation) => {
      const text = JSON.stringify(op, null, 2);
      return text.length + 4 * text.split("\n").length + 2;
    };
    const sizes = new Map(operations.map((op) => [op, size(op)]));
    let total = [...sizes.values()].reduce((a, b) => a + b, 0) + 200;
    const largestFirst = [...operations].sort((a, b) => (sizes.get(b) ?? 0) - (sizes.get(a) ?? 0));
    const gone: Set<RecordedOperation> = new Set();
    for (const op of largestFirst) {
      if (total <= MAX_DESCRIPTION_CHARS) break;
      gone.add(op);
      total -= sizes.get(op) ?? 0;
    }
    operations = operations.filter((op) => !gone.has(op));
    dropped += gone.size;
    while (
      operations.length > 0 &&
      descriptionText(make(operations)).length > MAX_DESCRIPTION_CHARS
    ) {
      operations = operations.slice(0, -1);
      dropped++;
    }
    // A derived value whose source read was left out above cannot be fetched.
    const kept = new Set(operations.map((op) => op.id));
    const fetchable = (d: { from: DerivedParam["from"] }) =>
      !("operation" in d.from) || kept.has(d.from.operation);
    operations = operations.map((op) => {
      const { derivedParams, ...rest } = op;
      const still = (derivedParams ?? []).filter(fetchable);
      return {
        ...rest,
        derived: op.derived.filter(fetchable),
        ...(still.length ? { derivedParams: still } : {}),
      };
    });
    return make(operations);
  }

  /** Drops every raw value the instance compared (paths, header and reply values). */
  clear() {
    this.#held.clear();
    this.#notByGet.clear();
    this.#dropped.clear();
    this.#merged = null;
    this.#derive.clear();
    this.#origin.clear();
    this.#constants.clear();
    this.#replies.clear();
    this.#sentFirst.clear();
    this.#handed.clear();
    this.#excluded = 0;
    this.#telemetry = 0;
    this.#observed = 0;
    this.#cookie = false;
  }
}
