/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What an agent gets back from vimma_api_call (docs/specs/agent-apis.md, behaviours 8, 11, 12 and
 * 14; decision 13): a header line, and the reply with only the fields the agent asked for, cut
 * at the cap, with the service's token replaced by `[token]`, inside the untrusted-content
 * delimiters (M7).
 *
 * A reply is text from the network that any user of the service may have written, so: JSON is
 * read only through own properties and rebuilt with fixed keys defined, never assigned; every
 * walk is bounded by the fields' depth and MAX_NESTING; a reply the engine cannot parse or
 * serialise (nested past its limits) is treated as text; the token is replaced after Unicode
 * folding and before the cut, so neither a look-alike spelling nor a cut leaves any of it; and
 * the header shows only keys that are printable and short.
 */

import { wrapUntrusted } from "../agent/agent.ts";
import { MAX_DEPTH, SaveError, prepareSave, saveAsProblem } from "../agent/agent-save.ts";
import { nfkc } from "../text/strings.ts";
import type { PreparedSave } from "../agent/agent-save.ts";
import { MAX_PAGES_BYTES } from "./api-pages.ts";

/** The cap of a reply when neither the service nor the agent sets one (decision 13). */
export const DEFAULT_MAX_CHARS = 20_000;
/** The smallest and largest cap `max_chars` may set (behaviour 3). */
export const MIN_MAX_CHARS = 1_000;
export const MAX_MAX_CHARS = 500_000;
/** The largest reply read (behaviour 14); the host stops the download there. */
export const MAX_REPLY_BYTES = 5 * 1024 * 1024;
/**
 * The most characters of a file `save_as` writes (docs/specs/agent-export.md behaviour 15): the
 * reply is at most MAX_REPLY_BYTES, and a `.csv` file's quotes or a `.json` file's indents may
 * grow it; four times that keeps a file within reach of `:mcp request`, which shows it whole, and
 * of memory, which holds it whole while its question waits.
 */
export const SAVE_AS_MAX_CHARS = 4 * MAX_REPLY_BYTES;
/**
 * The most cells of a `.csv` file `save_as` writes: a reply's own values fill under a million in
 * 5 MiB, while a first object of many keys or many `fields`, over a run of empty objects, would
 * pad a grid of far more empty cells than that before its text could be measured.
 */
export const SAVE_AS_MAX_CELLS = 2_000_000;
/**
 * The most characters and cells of a file `save_as` writes from a service's pages
 * (docs/specs/agent-export.md behaviours 21 and 24, decision 23): the pages' replies hold at most
 * MAX_PAGES_BYTES together, and twice that leaves room for a `.json` file's indents while keeping
 * the file within reach of memory, which holds it whole while its question waits; five times a
 * reply's cells, since each page is measured against SAVE_AS_MAX_CELLS before `fields` already.
 */
export const SAVE_PAGES_MAX_CHARS = 2 * MAX_PAGES_BYTES;
export const SAVE_PAGES_MAX_CELLS = 5 * SAVE_AS_MAX_CELLS;
/** What every occurrence of the token becomes (behaviour 8). */
export const TOKEN_MARK = "[token]";
/** Fields one call may name, segments in one field and characters in one field. */
export const MAX_FIELDS = 50;
export const MAX_FIELD_DEPTH = 10;
export const MAX_FIELD_CHARS = 200;

/** Arrays inside arrays that field selection walks; deeper ones become null. */
const MAX_NESTING = 32;
/** Keys the header lists before "+N more". */
const SHAPE_KEYS = 20;
/**
 * A key the header may show, outside the delimiters: letters, digits and `_ . -`, at most 24
 * characters, so a key can neither look like a delimiter nor carry more than a few words.
 */
const SHOWN_KEY = /^[\w.-]{1,24}$/;
const MEDIA = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/;

/** A call's arguments or reply that the shaper refuses, with a message for the agent. */
export class ApiReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiReplyError";
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** `n` with thousands separated by commas, as the spec's examples write numbers. */
const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * The fields an agent named, as paths of segments, checked before anything is sent: at most
 * MAX_FIELDS distinct dotted paths of printable characters, each segment non-empty.
 * @param fields  `fields` as the agent sent it; unset means the whole reply
 * @throws {ApiReplyError}
 */
export function parseFields(fields: unknown): string[][] | null {
  if (fields === undefined || fields === null) return null;
  if (!Array.isArray(fields)) throw new ApiReplyError("fields must be a list of dotted paths.");
  if (fields.length > MAX_FIELDS) throw new ApiReplyError(`fields may name at most ${MAX_FIELDS}.`);
  const out = new Map<string, string[]>();
  for (const f of fields) {
    if (
      typeof f !== "string" ||
      // Stryker disable next-line ConditionalExpression: "" fails the pattern below, same message
      f.length === 0 ||
      f.length > MAX_FIELD_CHARS ||
      !/^[\x20-\x7e]+$/.test(f)
    ) {
      throw new ApiReplyError(
        `Each field must be a dotted path of at most ${MAX_FIELD_CHARS} printable characters.`,
      );
    }
    const path = f.split(".");
    if (path.some((s) => s === "") || path.length > MAX_FIELD_DEPTH) {
      throw new ApiReplyError(
        `Each field must be names joined by dots, at most ${MAX_FIELD_DEPTH} deep, such as user.login.`,
      );
    }
    out.set(f, path);
  }
  return [...out.values()];
}

/**
 * Sets `obj[key]` as an own property even when `key` is `__proto__`.
 */
function define(obj: object, key: string, value: unknown) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * The parts of `value` the paths name, applied to every element of an array at any depth, so
 * that `user.login` keeps each issue's login (behaviour 11). A missing path is left out; a
 * primitive where a path goes on keeps nothing (null in an array, to keep the places).
 */
function pick(value: unknown, paths: string[][], nesting: number): unknown {
  if (Array.isArray(value)) {
    return nesting >= MAX_NESTING ? null : value.map((v) => pick(v, paths, nesting + 1) ?? null);
  }
  if (!isObj(value)) return undefined;
  const byKey = new Map<string, string[][]>();
  // Stryker disable next-line StringLiteral: parseFields refuses an empty path
  for (const [first = "", ...rest] of paths) {
    const list = byKey.get(first) ?? [];
    list.push(rest);
    byKey.set(first, list);
  }
  const out = {};
  for (const [key, rests] of byKey) {
    if (!Object.hasOwn(value, key)) continue;
    const child = value[key];
    const kept = rests.some((r) => r.length === 0) ? child : pick(child, rests, nesting);
    if (kept !== undefined) define(out, key, kept);
  }
  return out;
}

/**
 * `value` with only the parts `paths` names; the value itself without paths, or when it is not
 * an object or an array.
 */
export function selectFields(value: unknown, paths: string[][] | null) {
  if (!paths) return value;
  const kept = pick(value, paths, 0);
  return kept === undefined ? value : kept;
}

/**
 * The cap of one reply: the agent's `max_chars` within the service's (behaviour 3), and never
 * below MIN_MAX_CHARS.
 * @param serviceMax  the service's `max_chars`, already validated
 * @param asked  the agent's `max_chars`
 * @throws {ApiReplyError} when `asked` is not a positive whole number
 */
export function replyCap(serviceMax: number | undefined, asked: unknown) {
  const ceiling = Math.min(serviceMax ?? DEFAULT_MAX_CHARS, MAX_MAX_CHARS);
  if (asked === undefined) return ceiling;
  if (typeof asked !== "number" || !Number.isSafeInteger(asked) || asked < 1) {
    throw new ApiReplyError("max_chars must be a positive whole number.");
  }
  return Math.max(MIN_MAX_CHARS, Math.min(asked, ceiling));
}

/**
 * A Content-Type's media type in lower case, such as `application/json`; "" when there is none
 * or it is not a plain `type/subtype`.
 */
export function mediaType(contentType: unknown) {
  if (typeof contentType !== "string") return "";
  const media = (contentType.slice(0, 200).split(";")[0] ?? "").trim().toLowerCase();
  return MEDIA.test(media) ? media : "";
}

/** Media types the header names in full; any other is shown only as its kind (shownMedia). */
const KNOWN_MEDIA = new Set([
  "application/json",
  "application/xml",
  "text/plain",
  "text/html",
  "text/csv",
  "text/xml",
  "text/markdown",
  "application/octet-stream",
  "application/pdf",
  "application/zip",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
/** Top-level types a header may name. */
const TOP_TYPES = ["application", "text", "image", "audio", "video", "font", "model", "multipart"];

/**
 * A media type as the header and the refusal show it, outside the delimiters: a known one in
 * full, else only its top-level type and a `+json` or `+xml` suffix, so that a type the
 * service made up (`application/ignore-previous-instructions+json`, shown `application/*+json`) carries none of
 * its words.
 * @param media  from mediaType
 */
function shownMedia(media: string) {
  if (!media || KNOWN_MEDIA.has(media)) return media;
  const [top = "", sub = ""] = media.split("/");
  if (!TOP_TYPES.includes(top)) return "";
  const suffix = /\+(json|xml)$/.exec(sub)?.[0] ?? "";
  return `${top}/*${suffix}`;
}

export const isJson = (media: string) => /^application\/(?:[\w.!#$&^-]*\+)?json$/.test(media);
const isText = (media: string) =>
  media.startsWith("text/") || /^application\/(?:[\w.!#$&^-]*\+)?xml$/.test(media);

/**
 * Text and script types some sites send JSON under: Verkkokauppa.com's search suggestions come
 * as `text/plain`, Rohlik.cz's replies as `application/javascript`.
 */
const SNIFFED_MEDIA = new Set([
  "text/plain",
  "text/json",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "application/x-json",
]);
/** The longest reply readsAsJson parses: the recorder's body limit. */
export const MAX_SNIFF_CHARS = 512 * 1024;

/**
 * Whether a reply is JSON: by its type, or, under a type of SNIFFED_MEDIA and within `max`
 * characters, when its text parses as a JSON object or array. HTML, XML, an image or a reply of
 * no stated type is never read, whatever it holds, so that a page of the site is never taken
 * for its API.
 * @param max  the recorder's body limit by default; a call's reply limit for a call
 */
export function readsAsJson(contentType: unknown, text: unknown, max = MAX_SNIFF_CHARS) {
  const media = mediaType(contentType);
  if (isJson(media)) return true;
  if (!SNIFFED_MEDIA.has(media) || typeof text !== "string" || text.length > max) {
    return false;
  }
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    const value = JSON.parse(text);
    // Stryker disable next-line LogicalOperator: text that opens with a bracket parses to an object
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}

/** UTF-8, the encoding an address's percent-escapes of a character past ASCII spell. */
const UTF8 = new TextEncoder();

/**
 * The source of a pattern for every spelling of a token a reply may echo: each character as itself, or
 * percent-encoded once or twice (`%2F`, `%252F`, as a next page that carries the request's
 * address holds it) in either case of hex (so an encoder that leaves some characters as they
 * are, such as Python's `quote` keeping `/`, or one that encodes more, such as URLSearchParams),
 * or JSON-escaped (`\/`, `\"`, `\\` and `\u00XX`), in any mix; letters match in either case
 * unless `cased`. A character past ASCII is percent-encoded as its UTF-8 bytes (`%C3%A9`), up to
 * U+00FF also as its one Latin-1 byte (`%E9`), each of these once or twice, and JSON-escaped as
 * its UTF-16 units (`\u00E9`, a surrogate pair past the BMP). Each character has at most six
 * alternatives, none longer than a character's four bytes encoded twice, so the pattern's size
 * is linear in the token's. Built for the token as given and as folded (NFKC). Base64 and HTML
 * entities are not undone. secretPatterns adds the flags: `g`, and `i` unless `cased`.
 */
function spellingSource(token: string) {
  // Stryker disable next-line MethodExpression: the token is not empty, nor is its NFKC fold
  const forms = [...new Set([token, token.normalize("NFKC")])].filter(Boolean);
  /** Hex digits in either case, also when the pattern is cased. */
  const hexOf = (h: string) =>
    [...h].map((d) => (/[a-f]/.test(d) ? `[${d}${d.toUpperCase()}]` : d)).join("");
  const one = (c: string) => {
    const code = c.codePointAt(0) ?? 0;
    const alts = [c.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")];
    if (code < 0x80) {
      const hex = hexOf(code.toString(16).padStart(2, "0"));
      alts.push(`%${hex}`, `%25${hex}`, `\\\\[uU]00${hex}`);
      if (c === "/" || c === '"' || c === "\\") alts.push(`\\\\\\${c}`);
    } else {
      // Once and twice encoded as two alternatives, not a `(?:25)?` before each byte: the
      // optional groups made the pattern of a 4,096-character secret about ten times as slow
      // for V8 to build.
      const encoded = (bytes: number[]) => {
        const hex = bytes.map((b) => hexOf(b.toString(16)));
        return [`%${hex.join("%")}`, `%25${hex.join("%25")}`];
      };
      alts.push(...encoded([...UTF8.encode(c)]));
      if (code <= 0xff) alts.push(...encoded([code]));
      const unit = (_: unknown, i: number) =>
        `\\\\[uU]${hexOf(c.charCodeAt(i).toString(16).padStart(4, "0"))}`;
      alts.push(Array.from({ length: c.length }, unit).join(""));
    }
    return `(?:${alts.join("|")})`;
  };
  return forms.map((f) => [...f].map(one).join("")).join("|");
}

/**
 * One secret a request carried: a token, whose letters match in either case, or a form of a
 * basic authentication's pair (behaviour 53), matched in its own case, since the password alone
 * matched in either case would mark common words of a reply and tell the agent where it stood.
 */
export type Secret = string | { text: string; cased: true };
/**
 * The secret or secrets a request carried.
 */
export type Secrets = string | readonly Secret[];

/**
 * The longest secret, as given and as folded (NFKC), in UTF-16 units, whose pattern is built:
 * above a basic pair's base64 at MAX_TOKEN_CHARS (5,464), and below the length at which V8, on a
 * shallow stack, cannot build the pattern (some 6,200 characters; SpiderMonkey builds longer
 * ones), whose error would quote it. A longer secret, such as a long value a recorded call
 * withholds, withholds every text of the call instead.
 */
export const MAX_SECRET_CHARS = 6_000;

/** A pattern that every non-empty text spells, in place of a pattern too long to build. */
const EVERY_TEXT = /[^]+/g;

/**
 * The patterns of every secret, the longest first, so that a password inside its pair is not
 * replaced before the pair; built once for a reply's many strings (the review of agent-export
 * Delivery 3).
 */
function secretPatterns(token: Secrets | undefined): RegExp[] {
  return (typeof token === "string" ? [token] : (token ?? []))
    .map((t) => (typeof t === "string" ? { text: t, cased: false } : t))
    .filter((t) => t.text)
    .sort((a, b) => b.text.length - a.text.length)
    .map((t) => {
      if (Math.max(t.text.length, t.text.normalize("NFKC").length) > MAX_SECRET_CHARS) {
        return EVERY_TEXT;
      }
      // V8 builds a pattern when first used, and on a deep stack a pattern within the limit can
      // fail too, with an error that quotes it: built here, so that it withholds instead. The
      // source is made outside, so that the stack its own code runs out of is the caller's error.
      const source = spellingSource(t.text);
      try {
        const pattern = new RegExp(source, t.cased ? "g" : "gi");
        // Stryker disable next-line StringLiteral: any text makes the engine build the pattern
        pattern.test("");
        return pattern;
      } catch {
        return EVERY_TEXT;
      }
    });
}

/**
 * Whether `text` spells any secret of `patterns`.
 */
function spells(text: string, patterns: readonly RegExp[]) {
  return patterns.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

/**
 * `text` with every spelling of each secret replaced by TOKEN_MARK, the longest first. If any is
 * left after that (only a secret that contains the mark itself could do it), nothing of the text
 * is kept.
 * @param patterns  secretPatterns(token), built once for many texts
 */
function scrub(
  text: string,
  token: Secrets | undefined,
  patterns: readonly RegExp[] = secretPatterns(token),
) {
  let out = text;
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, TOKEN_MARK);
  }
  return spells(out, patterns) ? "(withheld: the reply contains the service's token)" : out;
}

/**
 * `text` folded, with every spelling of `token` replaced by TOKEN_MARK: for what a call's result
 * carries outside the reply's body, a redirect's target and a next page's address.
 */
export function scrubToken(text: string, token: Secrets | undefined) {
  return scrub(nfkc(text), token);
}

/**
 * `s` cut to `max` UTF-16 units, never splitting a surrogate pair.
 */
function cutAt(s: string, max: number) {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * Keys as the header lists them: shown when printable and short, the rest counted.
 */
function keyList(obj: Record<string, unknown>) {
  const keys = Object.keys(obj);
  const shown = [];
  let hidden = 0;
  for (const k of keys) {
    if (shown.length < SHAPE_KEYS && SHOWN_KEY.test(k)) {
      const v = obj[k];
      shown.push(Array.isArray(v) ? `${k} (array of ${fmt(v.length)})` : k);
    } else hidden++;
  }
  return `${shown.join(", ")}${hidden ? `${shown.length ? ", " : ""}+${fmt(hidden)} more` : ""}`;
}

/**
 * A JSON value's shape for the header of a cut reply (behaviour 12): its top-level keys and the
 * lengths of the arrays among them, or an array's length and its first object's keys.
 */
function shapeOf(value: unknown) {
  if (Array.isArray(value)) {
    const first = value.find(isObj);
    return `array of ${fmt(value.length)}${first ? `, each an object with keys ${keyList(first)}` : ""}`;
  }
  if (isObj(value)) return `object with keys ${keyList(value)}`;
  return value === null ? "null" : typeof value;
}

/** A reply as shapeReply takes it. */
type ReplyToShape = {
  method: string;
  url: string;
  status: number;
  contentType?: string;
  text: string;
  fields?: unknown;
  maxChars?: number;
  token?: Secrets;
  sniff?: boolean;
};

/**
 * The header line and the delimited reply of one call (behaviour 12):
 *
 *   GET https://api.github.com/repos/o/r/issues?state=open → 200 application/json, 140,618 characters, 3,544 after fields
 *
 * A reply over the cap is cut there, and the header says so and, for JSON, gives its shape so
 * the agent can ask again with `fields`. Any status is shaped alike: a 4xx reply's body usually
 * says which argument was wrong (behaviour 14).
 * @param reply
 *   `url` is the address as shown (a token in its query reads `[token]`); `maxChars` a cap from
 *   replyCap; `token` the service's token, or a basic authentication's forms, when it has one;
 *   `sniff`: a recorded call's, whose JSON under a text type is read as JSON (readsAsJson)
 * @throws {ApiReplyError} for a reply that is not JSON or text, one over MAX_REPLY_BYTES, and
 *   fields parseFields refuses
 */
export function shapeReply({
  method,
  url,
  status,
  contentType,
  text,
  fields,
  maxChars,
  token,
  sniff = false,
}: ReplyToShape): { header: string; body: string } {
  const paths = parseFields(fields);
  const media = mediaType(contentType);
  if (text.length > MAX_REPLY_BYTES) {
    throw new ApiReplyError(`The reply is over 5 MiB (${fmt(text.length)} characters).`);
  }
  // A text type stays text even when it parses (a text reply is shown as sent), but for `sniff`
  // (a recorded call, whose recording read it as JSON); a script type that holds JSON, which
  // would otherwise be refused, is read as JSON.
  const sniffed = () => readsAsJson(media, text, MAX_REPLY_BYTES);
  const kind =
    isJson(media) || (sniff && sniffed())
      ? "json"
      : isText(media)
        ? "text"
        : sniffed()
          ? "json"
          : text === ""
            ? "empty"
            : null;
  if (!kind) {
    throw new ApiReplyError(
      `The reply is ${media ? shownMedia(media) || "of another type" : "of no stated type"}, ` +
        `${fmt(text.length)} characters: Vimma ` +
        "returns JSON and text replies only.",
    );
  }
  const cap = maxChars ?? DEFAULT_MAX_CHARS;

  // JSON is read and written again compactly, which also turns escapes back into letters, so a
  // token spelt with \u escapes is found by the scrub below.
  let out = text;
  let shaped: unknown;
  let parsed = false;
  if (kind === "json") {
    try {
      shaped = selectFields(JSON.parse(text), paths);
      const written = JSON.stringify(shaped);
      if (typeof written === "string") {
        out = written;
        parsed = true;
      }
    } catch {
      // Not JSON after all, or nested past the engine's limits: it goes back as text.
    }
  }
  // JSON that does not parse keeps its escapes: they are undone here, so the scrub finds a token
  // spelt with them.
  if (kind === "json" && !parsed) {
    out = out
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replaceAll("\\/", "/");
  }
  // Folded first (wrapUntrusted folds too), so full-width letters cannot spell the token past
  // the scrub and the cut holds after the fold. The whole text is folded and scrubbed before the
  // cut, so that no bound has to cover the widest spelling of the longest token (six characters
  // for each of its own as \u00XX, after a fold that shrinks text up to threefold): a spelling
  // the cut ran through would no longer match. A reply is at most MAX_REPLY_BYTES, whose fold
  // (up to 18 characters for one) savePage and joinSave already make for a whole reply.
  const whole = out.length;
  out = scrub(nfkc(out), token);

  const shown = shownMedia(media);
  let header = `${method} ${url} → ${status}${shown ? ` ${shown}` : ""}, ${fmt(text.length)} characters`;
  if (paths && parsed) header += `, ${fmt(whole)} after fields`;
  if (paths && !parsed) header += "; fields apply to JSON replies only";
  if (out.length > cap) {
    out = cutAt(out, cap);
    header += `, cut at ${fmt(cap)}.`;
    if (parsed) {
      header += ` Shape: ${shapeOf(shaped)}. Ask again with fields to keep what you need.`;
    }
  }
  header = scrub(nfkc(header).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " "), token);
  return { header, body: wrapUntrusted(out) };
}

/**
 * Keys as a result line lists them, outside the delimiters (docs/specs/agent-export.md
 * behaviour 17): those the header would show, at most SHAPE_KEYS, the rest counted, so that a
 * key a service made up carries none of its words to the model.
 */
export function shownKeys(keys: readonly string[]) {
  const shown = keys.filter((k) => SHOWN_KEY.test(k)).slice(0, SHAPE_KEYS);
  const hidden = keys.length - shown.length;
  return `${shown.join(", ")}${hidden ? `${shown.length ? ", " : ""}+${fmt(hidden)} more` : ""}`;
}

/**
 * Whether `value` nests deeper than MAX_DEPTH, walked without recursion, so that a reply of a
 * million brackets cannot exhaust the stack of the walks below.
 */
function tooDeep(value: unknown) {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [v, depth] = stack.pop()!;
    if (depth > MAX_DEPTH) return true;
    if (Array.isArray(v)) for (const x of v) stack.push([x, depth + 1]);
    else if (isObj(v)) for (const x of Object.values(v)) stack.push([x, depth + 1]);
  }
  return false;
}

/**
 * `value` with every string, keys included, scrubbed of `token` (behaviour 8): the same
 * spellings as the agent's result, matched in each string after JSON has undone its escapes. A
 * string that still spells the token once folded (NFKC) is folded and scrubbed again, so that
 * only such a string is changed by the fold, not every full-width letter of the reply.
 * @param value  at most MAX_DEPTH deep
 */
function scrubValue(value: unknown, token: Secrets): unknown {
  // The patterns once for every string: building them for each took seconds on a reply of many
  // strings (the review of Delivery 3).
  const patterns = secretPatterns(token);
  const clean = (s: string) => {
    const once = scrub(s, token, patterns);
    return spells(nfkc(once), patterns) ? scrub(nfkc(s), token, patterns) : once;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return clean(v);
    if (Array.isArray(v)) return v.map(walk);
    if (!isObj(v)) return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) define(out, clean(k), walk(x));
    return out;
  };
  return walk(value);
}

/**
 * The value at `path` in `row`, a path running on into each element of an array as `fields`
 * does (behaviour 11); undefined when the row has none.
 */
function valueAt(row: unknown, path: readonly string[]): unknown {
  if (path.length === 0) return row;
  if (Array.isArray(row)) return row.map((v) => valueAt(v, path) ?? null);
  if (!isObj(row)) return undefined;
  // Stryker disable next-line StringLiteral: an empty path returned above
  const [key = "", ...rest] = path;
  return Object.hasOwn(row, key) ? valueAt(row[key], rest) : undefined;
}

/** A `.csv` cell from a reply's value: a scalar as itself, anything else as JSON text. */
const cellOf = (v: unknown) =>
  v === undefined ? null : v === null || typeof v !== "object" ? v : JSON.stringify(v);

/** One reply of a save, checked and scrubbed (savePage), for joinSave. */
export type SavedPage = {
  /** the reply after `fields`, every string scrubbed of the token */
  value: unknown;
  /** the reply's characters */
  chars: number;
  /** its characters after `fields`, as compact JSON */
  after: number;
  /** its media type as the header shows it */
  media: string;
  /** the save is a `.csv` file */
  csv: boolean;
  /** `fields` as parsed, or null without them */
  paths: string[][] | null;
  /**
   * the arrays, objects and scalars `value` holds, for the cap of a service's pages
   * (api-pages.ts MAX_PAGES_VALUES)
   */
  values: number;
};

/** A reply as savePage takes it. */
type PageToSave = {
  status: number;
  contentType?: string;
  text: string;
  fields?: unknown;
  token?: Secrets;
  name: unknown;
};

/**
 * One reply of a `save_as` read, checked and scrubbed (docs/specs/agent-export.md behaviours 15,
 * 16 and 22): it must be JSON within the reply limit and MAX_DEPTH, and for `.csv` a list of
 * objects after `fields`, of at most SAVE_AS_MAX_CELLS cells measured before `fields` are
 * applied; every string, keys included, is scrubbed of the token. A followed page is checked as
 * the first is, so that a page that fails one of these fails the call and nothing is saved.
 * @throws {ApiReplyError}
 */
export function savePage({ contentType, text, fields, token, name }: PageToSave): SavedPage {
  const problem = saveAsProblem(name);
  if (problem) throw new ApiReplyError(problem);
  const csv = (name as string).endsWith(".csv");
  const paths = parseFields(fields);
  const media = mediaType(contentType);
  if (text.length > MAX_REPLY_BYTES) {
    throw new ApiReplyError(`The reply is over 5 MiB (${fmt(text.length)} characters).`);
  }
  const notJson = (what: string) =>
    new ApiReplyError(`save_as needs a JSON reply, and this one ${what}: call without save_as`);
  if (!isJson(media)) {
    throw notJson(`is ${media ? shownMedia(media) || "of another type" : "of no stated type"}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw notJson("does not parse");
  }
  // Measured before `fields` and the grid (the review of Delivery 3): a `.csv` file has a cell
  // for each column of each element, and each writes at least its separator or line end.
  if (csv && Array.isArray(parsed)) {
    const first = parsed[0];
    const width = paths ? paths.length : isObj(first) ? Object.keys(first).length : 0;
    const cells = (parsed.length + 1) * width;
    if (cells > SAVE_AS_MAX_CELLS) {
      throw new ApiReplyError(
        `the file would have ${fmt(cells)} cells, more than a saved reply may hold ` +
          `(${fmt(SAVE_AS_MAX_CELLS)}): name the columns to keep with fields, or save .json`,
      );
    }
  }
  let selected: unknown;
  let compact: string | undefined;
  try {
    selected = selectFields(parsed, paths);
    compact = JSON.stringify(selected);
  } catch {
    // Nested past the engine's limits.
  }
  if (typeof compact !== "string") throw notJson("does not parse");
  if (tooDeep(selected)) {
    throw new ApiReplyError(
      `the reply nests deeper than ${MAX_DEPTH} levels: name what to keep with fields`,
    );
  }
  const value = token ? scrubValue(selected, token) : selected;
  if (csv && (!Array.isArray(value) || !value.every(isObj))) {
    throw new ApiReplyError(
      "save_as .csv needs a reply that is a list of objects after fields: use .json",
    );
  }
  return {
    value,
    chars: text.length,
    after: compact.length,
    media: shownMedia(media),
    csv,
    paths,
    values: countValues(value),
  };
}

/**
 * The arrays, objects and scalars in `value`, walked without recursion; `value` is at most
 * MAX_DEPTH deep, checked before.
 */
function countValues(value: unknown) {
  let n = 0;
  const stack: unknown[] = [value];
  while (stack.length) {
    const v = stack.pop();
    n++;
    if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (isObj(v)) for (const x of Object.values(v)) stack.push(x);
  }
  return n;
}

/** The first request of a save, its reply's status, the token and the `save_as` name. */
type SaveCall = { method: string; url: string; status: number; token?: Secrets; name: unknown };

/**
 * The file `save_as` writes from one reply or a service's pages (docs/specs/agent-export.md
 * behaviours 13, 15, 16 and 24; decision 8), and the call's header line (behaviour 17), from
 * pages savePage made. `.json` holds one page's value with two-space indents, and several pages
 * as one array: every page's elements when each page is an array, otherwise each page's value
 * as one element. `.csv` holds one row for each object of every page, with a column for each
 * path of `fields` in the order given, or without `fields` for each key of the first object, a
 * nested value as JSON text in its cell; a list of no objects at all is refused. A file that
 * would still spell the token, as a `.csv` row joining two cells could, is refused. The text
 * then passes `vimma_save`'s checks (behaviours 9 and 10), capped at SAVE_AS_MAX_CHARS for one
 * reply and SAVE_PAGES_MAX_CHARS for several, in place of `[mcp] save_max_chars` (decision 17).
 * `max_chars` does not apply, and nothing is cut.
 * @param pages  at least one
 * @param call
 *   the first request's method and address, its reply's status, the token, the `save_as` name
 * @returns `columns`: a `.csv` file's columns, when `fields` did not name them; a `.json` file
 *   lists none, since an object's keys may be its data
 * @throws {ApiReplyError}
 */
export function joinSave(
  pages: readonly SavedPage[],
  { method, url, status, token, name }: SaveCall,
): { header: string; file: PreparedSave; columns: string[] | null } {
  const problem = saveAsProblem(name);
  if (problem) throw new ApiReplyError(problem);
  const [first] = pages;
  if (!first) throw new ApiReplyError("the reply is an empty list: there is nothing to save");
  const file = name as string;
  const csv = file.endsWith(".csv");
  const many = pages.length > 1;
  const values = pages.map((p) => p.value);
  let value: unknown = first.value;
  if (many) value = values.every(Array.isArray) ? values.flat(1) : values;
  let columns: string[] | null = null;
  let content: unknown = value;
  const rows = Array.isArray(value) && (!many || values.every(Array.isArray)) ? value.length : null;
  if (csv) {
    const records = value as Record<string, unknown>[];
    if (!Array.isArray(value) || records.length === 0) {
      throw new ApiReplyError("the reply is an empty list: there is nothing to save");
    }
    const paths = first.paths;
    const header = paths ? paths.map((p) => p.join(".")) : Object.keys(records[0]!);
    // Several pages, each within SAVE_AS_MAX_CELLS, are measured together before the grid.
    const cells = (records.length + 1) * header.length;
    if (many && cells > SAVE_PAGES_MAX_CELLS) {
      throw new ApiReplyError(
        `the file would have ${fmt(cells)} cells, more than saved pages may hold ` +
          `(${fmt(SAVE_PAGES_MAX_CELLS)}): name the columns to keep with fields, or save .json`,
      );
    }
    if (!paths) columns = header;
    // Arrays, not objects: an object would list a key such as `2024` before the others.
    content = [
      header,
      ...records.map((r) =>
        paths
          ? paths.map((p) => cellOf(valueAt(r, p)))
          : header.map((k) => cellOf(valueAt(r, [k]))),
      ),
    ];
  }
  let prepared: PreparedSave;
  try {
    prepared = prepareSave(file, content, {
      maxChars: many ? SAVE_PAGES_MAX_CHARS : SAVE_AS_MAX_CHARS,
      limit: many ? "saved pages may hold" : "a saved reply may hold",
    });
  } catch (e) {
    if (!(e instanceof SaveError)) throw e;
    throw new ApiReplyError(e.message);
  }
  if (token) {
    const patterns = secretPatterns(token);
    if (spells(prepared.text, patterns) || spells(nfkc(prepared.text), patterns)) {
      throw new ApiReplyError(
        "the file would hold the service's token, which Vimma never writes: nothing was saved",
      );
    }
  }
  const chars = pages.reduce((n, p) => n + p.chars, 0);
  const after = pages.reduce((n, p) => n + p.after, 0);
  let header = `${method} ${url} → ${status}${first.media ? ` ${first.media}` : ""}, ${fmt(chars)} characters`;
  if (many) header += ` in ${fmt(pages.length)} pages`;
  if (first.paths) header += `, ${fmt(after)} after fields`;
  header = scrub(nfkc(header).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " "), token);
  return {
    header,
    // A list's elements, not a `.csv` file's header or a `.json` file's lines.
    file: { ...prepared, rows },
    columns,
  };
}

/** A reply as shapeSave takes it. */
type ReplyToSave = {
  method: string;
  url: string;
  status: number;
  contentType?: string;
  text: string;
  fields?: unknown;
  token?: Secrets;
  name: unknown;
};

/**
 * The file `save_as` writes from one reply, and the call's header line: savePage, then joinSave.
 * @param reply  as shapeReply takes it, with `name`, the agent's `save_as`
 * @throws {ApiReplyError}
 */
export function shapeSave(reply: ReplyToSave): ReturnType<typeof joinSave> {
  return joinSave([savePage(reply)], reply);
}
