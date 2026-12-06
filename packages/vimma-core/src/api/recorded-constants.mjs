/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The filter that decides which values of a recording's traffic may be kept
 * (docs/specs/recorded-apis.md behaviours 56 to 58, decisions 38 and 39). No single test tells a
 * credential from a constant, so a value must pass each that applies to it:
 * - test 2, by origin (OriginValues): it is no part of a cookie's value or of a header's that
 *   carries a sign-in;
 * - test 3, by name (nameRefused): its name holds no word of a credential, an account, a person
 *   or an anti-bot check;
 * - test 4, by form (formRefused): short, without the look of a token, nearly without digits.
 * A media type (keptMediaType) is judged by its grammar, its parts held to tests 3 and 4. A
 * parameter named for a search's words (searchName, decision 51) is never kept.
 *
 * The lists are English and never complete: the filter is the first line, and the user, who
 * sees every kept value before it is written, the second (decision 40). Pure.
 */
import { browserSetsHeader, isCredentialHeader } from "../config/apis-file.mjs";
import {
  ACCOUNT_RAW,
  ACCOUNT_WORDS,
  DEFAULT_NAME,
  METHOD_OVERRIDE,
  holds,
  searchName,
  wordsOf,
} from "./api-words.mjs";

/** Test 3's words, matched as api-allowance.mjs matches (whole words, with their endings). */
const NAME_WORDS = Object.freeze([
  "auth",
  "authorization",
  "bearer",
  "token",
  "jwt",
  "key",
  "secret",
  "credential",
  "session",
  "sid",
  "cookie",
  "csrf",
  "xsrf",
  "nonce",
  "sig",
  "signature",
  "hmac",
  "otp",
  "ticket",
  ...ACCOUNT_WORDS,
  "user",
  "customer",
  "member",
  "account",
  "profile",
  "visitor",
  "device",
  "fingerprint",
  "ip",
  "address",
  "street",
  "zip",
  "postal",
  "lat",
  "lon",
  "birth",
  "ssn",
  "iban",
  // A basket's, a guest's or a client's id says which visitor a request came from.
  "cart",
  "basket",
  "guest",
  "client",
  "anonymous",
  // Decision 13: no anti-bot emulation.
  "human",
  "bot",
  "captcha",
  "challenge",
  "sensor",
]);
/**
 * The words also matched anywhere in a name, since sites write `customerid` as often as
 * `customerId`: those of five letters or more, and `user`, which is seldom part of another word.
 * A shorter one is part of many names by chance (`ip`, `lat`), and `cart` of `cartridge`.
 */
const INSIDE_WORDS = Object.freeze(
  NAME_WORDS.map((w) => w.replace(/[^a-z]/g, "")).filter((w) => w.length >= 5 || w === "user"),
);
/**
 * The words beside which `code` is a sign-in's, one worth money, or an address's; matched
 * anywhere in the name's letters and digits, so that `verificationcode` reads as
 * `verificationCode` (`2fa` keeps its digit there, which wordsOf drops). `pin` only as `pincode`,
 * since `shippingCode` holds it by chance.
 */
const CODE_WORDS = Object.freeze([
  "auth",
  "otp",
  "mfa",
  "2fa",
  "twofactor",
  "verif",
  "confirm",
  "access",
  "secur",
  "reset",
  "recover",
  "activat",
  "invit",
  "sms",
  "signin",
  "onetime",
  "backup",
  "unlock",
  "pair",
  "grant",
  "pincode",
  "voucher",
  "gift",
  "coupon",
  "promo",
  "redeem",
  "redem",
  "discount",
  "referral",
  "reward",
  "post",
  "zip",
]);
/** Test 4's words for a part of the site, under which a value may hold up to 12 digits. */
const SITE_WORDS = Object.freeze([
  "store",
  "shop",
  "branch",
  "outlet",
  "warehouse",
  "market",
  "region",
  "country",
  "company",
  "tenant",
  "channel",
  "catalog",
  "locale",
  "lang",
  "currency",
  "version",
  "build",
  "release",
  "revision",
]);

/**
 * Test 3: whether `name` (a header's, a parameter's or a field's) reads as a credential's, an
 * account's, a person's or an anti-bot check's. It also refuses what the file's reader refuses
 * (isCredentialHeader, which finds a credential's word anywhere), so that a keep never writes a
 * line its own reader would refuse (behaviour 57).
 * @param {string} name
 */
export function nameRefused(name) {
  if (typeof name !== "string" || name === "") return true;
  if (isCredentialHeader(name) || METHOD_OVERRIDE.test(name) || ACCOUNT_RAW.test(name)) return true;
  const words = wordsOf(name);
  if (NAME_WORDS.some((w) => holds(words, w))) return true;
  const letters = name.toLowerCase().replace(/[^a-z]/g, "");
  if (INSIDE_WORDS.some((w) => letters.includes(w))) return true;
  // A code by itself is as often a part of the site (`storeCode`) as a credential.
  const chars = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return chars === "code" || (chars.includes("code") && CODE_WORDS.some((w) => chars.includes(w)));
}

/** A UUID anywhere, in either case. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** Three dot-joined parts of 8 or more base64url characters: a JWT's form. */
const JWT = /[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/;

/**
 * Test 4: whether `value` has the form of a credential or of a person's number (behaviour 57).
 * `name` is the value's own name, which may let it hold up to 12 digits; keptMediaType passes ""
 * for every part of a media type, a parameter's value included.
 * @param {string} value @param {string} name
 */
export function formRefused(value, name) {
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,32}$/.test(value) || value.includes("@")) {
    return true;
  }
  if (UUID.test(value) || /[0-9a-f]{16}/i.test(value) || JWT.test(value)) return true;
  for (const run of value.match(/[A-Za-z0-9+/=_-]{20,}/g) ?? []) {
    if (/[A-Z]/.test(run) && /[a-z]/.test(run) && /[0-9]/.test(run)) return true;
  }
  const digits = (value.match(/[0-9]/g) ?? []).length;
  const words = wordsOf(name);
  return digits > (SITE_WORDS.some((w) => holds(words, w)) ? 12 : 3);
}

/** Test 2 compares values of this length or more (recorded-derive.mjs's MIN_DERIVED_CHARS). */
const MIN_ORIGIN_CHARS = 8;
/** The values OriginValues holds; past it, it refuses every value it would compare. */
const MAX_ORIGIN_VALUES = 4096;

/**
 * Test 2's values, held in the parent process's memory while a recording runs (behaviour 58):
 * the cookies it saw and the values of the headers that carry a sign-in or that the browser sets.
 * A value of 8 characters or more is refused when it equals or sits inside one of them, and any
 * value when it holds one of 8 or more; a shorter one is not compared, since `1` is part of some
 * cookie by chance. Past its bound it refuses every value it would compare, so that a page that
 * floods it with cookies cannot push one out.
 */
export class OriginValues {
  /** @type {Set<string>} */ #values = new Set();
  #full = false;
  #max;

  /** @param {{ max?: number }} [options] */
  constructor({ max = MAX_ORIGIN_VALUES } = {}) {
    this.#max = max;
  }

  /** @param {unknown} value */
  add(value) {
    if (typeof value !== "string" || value.length < MIN_ORIGIN_CHARS || this.#values.has(value)) {
      return;
    }
    if (this.#values.size >= this.#max) this.#full = true;
    else this.#values.add(value);
  }

  /** Whether `value` fails test 2. @param {string} value */
  taints(value) {
    if (this.#full && value.length >= MIN_ORIGIN_CHARS) return true;
    for (const v of this.#values) {
      if ((value.length >= MIN_ORIGIN_CHARS && v.includes(value)) || value.includes(v)) return true;
    }
    return false;
  }

  clear() {
    this.#values.clear();
    this.#full = false;
  }
}

/**
 * A bare media type as the recorder keeps a body's it does not send (`otherType` in
 * recorded-shape.mjs), without parameters: one is a value of one request, such as a multipart
 * `boundary`. The OpenAPI export holds a hand-edited description to the same rule.
 */
export const BARE_MEDIA_TYPE = /^[a-z0-9][\w.!#$&^+-]{0,63}\/[a-z0-9][\w.!#$&^+-]{0,63}$/;

/** The longest media type kept (behaviour 56), and the most ranges of an `Accept`. */
const MAX_MEDIA_CHARS = 128;
const MAX_MEDIA_RANGES = 8;
/** An RFC 9110 token (section 5.6.2). */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/**
 * A media type names a format in words, so its parts are held to a form tighter than test 4's,
 * which alone lets a long random run of letters through: a word of a type or subtype (between
 * `.`, `+` and `-`) of at most 20 characters, a parameter's value of at most 16, and no case
 * mixed past a leading capital (`UTF-8` and `Excel` are words, `QxZbTr` is not).
 */
const MAX_MEDIA_WORD = 20;
const MAX_MEDIA_VALUE = 16;
const MIXED_CASE = /[a-z][A-Z]|[A-Z]{2}[a-z]/;

/** Whether a part of a media type reads as a format's words. @param {string} part */
const mediaWords = (part) =>
  !MIXED_CASE.test(part) && part.split(/[.+-]/).every((w) => w.length <= MAX_MEDIA_WORD);

/**
 * A script-set `Accept` (`list`) or a JSON body's `Content-Type` as behaviour 56 keeps it, or
 * null when it may not be kept: at most 128 characters, one to eight media ranges (one for a
 * `Content-Type`; the browser's own any-type `Accept` is not a script's), each `type/subtype`
 * with `;name=value` parameters, every part a token and none a quoted string, each type, subtype
 * and parameter value passing test 4 as a value without a name (three digits at most) and the
 * form of mediaWords, and each parameter name test 3. A space after a comma or beside a `;` is
 * allowed and dropped. Test 2 needs the recording's values, so the caller holds it to
 * OriginValues as well.
 * @param {unknown} value @param {{ list: boolean }} options
 * @returns {string | null}
 */
export function keptMediaType(value, { list }) {
  if (typeof value !== "string" || value.length > MAX_MEDIA_CHARS) return null;
  // The Fetch standard's `Accept` for a request whose script set none (behaviour 56).
  if (list && value === "*/*") return null;
  const ranges = value.split(",");
  if (ranges.length > (list ? MAX_MEDIA_RANGES : 1)) return null;
  /** @type {string[]} */
  const kept = [];
  for (const [i, range] of ranges.entries()) {
    const parts = (i === 0 ? range : range.replace(/^ +/, "")).split(";");
    /** @type {string[]} */
    const out = [];
    for (const [k, raw] of parts.entries()) {
      // Spaces beside a `;`: after the part before it, and before the part after it.
      let part = raw;
      if (k > 0) part = part.replace(/^ +/, "");
      if (k < parts.length - 1) part = part.replace(/ +$/, "");
      if (k === 0) {
        const [type, subtype, more] = part.split("/");
        if (more !== undefined || !TOKEN.test(type ?? "") || !TOKEN.test(subtype ?? "")) {
          return null;
        }
        for (const word of /** @type {string[]} */ ([type, subtype])) {
          if (formRefused(word, "") || !mediaWords(word)) return null;
        }
      } else {
        const at = part.indexOf("=");
        const name = part.slice(0, at);
        const v = part.slice(at + 1);
        if (at < 0 || !TOKEN.test(name) || !TOKEN.test(v)) return null;
        if (nameRefused(name) || formRefused(v, "") || !mediaWords(v)) return null;
        if (v.length > MAX_MEDIA_VALUE) return null;
      }
      out.push(part);
    }
    kept.push(out.join(";"));
  }
  return kept.join(",");
}

/**
 * The formats of a body Vimma sends again (behaviour 56): a JSON object or GraphQL by POST
 * (`json`), JSON sent as text (`text`), and a form. Each has the type a call sends it with when
 * no other was kept, as buildRequest sends it.
 * @typedef {"json" | "text" | "form"} BodyFormat
 */
/** @type {Readonly<Record<BodyFormat, string>>} */
export const OWN_BODY_TYPES = Object.freeze({
  json: "application/json",
  text: "text/plain;charset=UTF-8",
  form: "application/x-www-form-urlencoded",
});

/**
 * A request body's `Content-Type` as behaviour 56 keeps it, or null: one media type by
 * keptMediaType's rule, whose own type is that of the format the body was read as
 * (`application/json` or `application/<subtype>+json`, `text/plain`, a form's). The type tells
 * the server which parser reads the body a call builds, so a type of another format (multipart,
 * XML, a `+json` under another top type) is never kept: it would hand that text to a parser that
 * reads it otherwise. For the same reason a `charset` is kept only as UTF-8, the encoding a call
 * writes every body in (a server that honours UTF-7 reads `+ACI-` as a quote), a `boundary` is
 * never kept, and neither is a parameter named twice or in RFC 2231's extended form (`name*`),
 * which servers resolve differently.
 * @param {unknown} value @param {BodyFormat} format
 * @returns {string | null}
 */
export function keptBodyType(value, format) {
  const kept = keptMediaType(value, { list: false });
  if (kept === null) return null;
  const [bare = "", ...params] = kept.split(";");
  const type = bare.toLowerCase();
  const fits =
    format === "json"
      ? type === "application/json" || /^application\/[a-z0-9.!#$&^_+-]+\+json$/.test(type)
      : format === "text"
        ? type === "text/plain"
        : type === OWN_BODY_TYPES.form;
  if (!fits) return null;
  /** @type {Set<string>} */
  const names = new Set();
  for (const param of params) {
    const at = param.indexOf("=");
    const name = param.slice(0, at).toLowerCase();
    const v = param.slice(at + 1).toLowerCase();
    // RFC 2231's `name*` reads as `name` to some servers (Django's parse_header_parameters),
    // so it would slip past the checks below; a format's type has no use for one.
    if (name.includes("*") || names.has(name) || name === "boundary") return null;
    if (name === "charset" && v !== "utf-8") return null;
    names.add(name);
  }
  return kept;
}

/** Test 1: the requests on one host that must carry the same value (behaviour 57). */
const MIN_CONSTANT_REQUESTS = 3;
/** The names followed for a host (behaviour 58): a name beyond is not kept. */
const MAX_HEADER_NAMES = 64;
const MAX_PARAM_NAMES = 256;
/** The values kept for a recording: those most requests carried (behaviour 58). */
export const MAX_KEPT_HEADERS = 8;
export const MAX_KEPT_DEFAULTS = 16;
/** The names past the bounds that are remembered as never kept; past it, nothing is kept. */
const MAX_UNFOLLOWED = 4096;
/**
 * The names followed across every host: past it nothing is kept, so that a site of many hosts
 * cannot make the stop's tests (each name against every value of OriginValues) run long.
 */
const MAX_FOLLOWED = 1024;

/**
 * One name on one host, as ConstantsTracker follows it: the value as text, the JSON type a body
 * gave it (null when only a query carried it), how many requests carried it, and whether it can
 * no longer be kept.
 * @typedef {{ name: string, text: string | null, type: string | null, count: number,
 *   bad: boolean }} Followed
 */

/**
 * A value as test 1 compares it: its text, and its JSON type (null for a query's text). A value
 * that can never be kept (a list, an object, a float, null, text no test 4 passes) is undefined.
 * @param {unknown} value @param {"query" | "json"} from
 * @returns {{ text: string, type: string | null } | undefined}
 */
function plainOf(value, from) {
  /** @type {{ text: string, type: string | null } | undefined} */
  let out;
  if (from === "query") out = typeof value === "string" ? { text: value, type: null } : undefined;
  else if (typeof value === "string") out = { text: value, type: "string" };
  else if (typeof value === "boolean") out = { text: String(value), type: "boolean" };
  else if (Number.isSafeInteger(value)) out = { text: String(value), type: "number" };
  // Longer than test 4 allows: never kept, so never held.
  return out && /^[\x21-\x7e]{1,32}$/.test(out.text) ? out : undefined;
}

/**
 * The values of a recording's traffic that the filter of behaviours 57 and 58 may keep: the
 * value of a header a page's script set, and the plain value of a parameter (a query parameter,
 * a top-level field of a JSON object body, a GraphQL variable). RecordingShapes feeds it each
 * request that left a shape, as it feeds DerivedTracker; it holds, per host and name, one value
 * of at most 32 characters and a count, in the parent's memory until clear(). kept() runs the
 * four tests and the caps. Nothing it returns is written or sent by this module.
 */
export class ConstantsTracker {
  /** @type {OriginValues} */ #origin;
  /** host, then lower-case header name. @type {Map<string, Map<string, Followed>>} */
  #headers = new Map();
  /** host, then parameter name. @type {Map<string, Map<string, Followed>>} */
  #params = new Map();
  /** Names not followed on some host, which are never kept. @type {Set<string>} */
  #unfollowed = new Set();
  #followed = 0;
  #overflow = false;
  /** Test 3 of each spelling judged, so that a name is judged once, not at every request. */
  /** @type {Map<string, boolean>} */ #judged = new Map();

  /** @param {{ origin: OriginValues }} options  test 2's values, shared with the recording */
  constructor({ origin }) {
    this.#origin = origin;
  }

  /**
   * Takes one request that left a shape.
   * @param {object} request
   * @param {string} request.host
   * @param {readonly (readonly [string, string])[]} request.headers  the headers the page's
   *   script set, as sent, a name as often as it was sent
   * @param {readonly (readonly [string, unknown, "query" | "json"])[]} request.params  each
   *   parameter: its name, its value as sent, and whether a query (text) or JSON carried it
   * @param {boolean} [request.counts]  false for an own host's request that left no shape: its
   *   values refuse a name carried with another value, and add nothing to test 1's count
   */
  request({ host, headers, params, counts = true }) {
    if (this.#overflow) return;
    this.#take(
      this.#headers,
      host,
      MAX_HEADER_NAMES,
      "h",
      counts,
      headers.map(([name, value]) => {
        return [name.toLowerCase(), name, plainOf(value, "query")];
      }),
    );
    this.#take(
      this.#params,
      host,
      MAX_PARAM_NAMES,
      "p",
      counts,
      params.map(([name, value, from]) => {
        return [name, name, plainOf(value, from)];
      }),
    );
  }

  /**
   * @param {Map<string, Map<string, Followed>>} all @param {string} host @param {number} max
   * @param {string} kind @param {boolean} counts
   * @param {[string, string, { text: string, type: string | null } | undefined][]} carried
   */
  #take(all, host, max, kind, counts, carried) {
    const forHost = all.get(host) ?? new Map();
    all.set(host, forHost);
    // This request's value of each name: two values in one request are no constant. A query's
    // text and a body's value of one name are one value when their text is the same.
    /** @type {Map<string, { name: string, value: { text: string, type: string | null } | undefined, two: boolean, refused: boolean }>} */
    const once = new Map();
    for (const [key, name, value] of carried) {
      // Test 3 on every spelling sent, since a header's name is one name in any case.
      const refused = this.#refused(name);
      const seen = once.get(key);
      if (!seen) {
        once.set(key, { name, value, two: false, refused });
        continue;
      }
      seen.refused ||= refused;
      const a = seen.value;
      if (!a || !value || a.text !== value.text) seen.two = true;
      else if (a.type !== null && value.type !== null && a.type !== value.type) seen.two = true;
      else if (a.type === null) seen.value = value;
    }
    for (const [key, { name, value, two, refused }] of once) {
      let f = forHost.get(key);
      if (!f) {
        if (forHost.size >= max) {
          if (this.#unfollowed.size >= MAX_UNFOLLOWED) this.#overflow = true;
          else this.#unfollowed.add(`${kind}${key}`);
          continue;
        }
        if (++this.#followed > MAX_FOLLOWED) {
          this.#overflow = true;
          continue;
        }
        f = { name, text: null, type: null, count: 0, bad: false };
        forHost.set(key, f);
      }
      if (counts) f.count++;
      if (f.bad) continue;
      if (two || refused || !value) f.bad = true;
      else if (f.text !== null && f.text !== value.text) f.bad = true;
      else if (value.type !== null && f.type !== null && f.type !== value.type) f.bad = true;
      else {
        f.text = value.text;
        f.type ??= value.type;
      }
    }
  }

  /** nameRefused, remembered for MAX_FOLLOWED spellings. @param {string} name */
  #refused(name) {
    const known = this.#judged.get(name);
    if (known !== undefined) return known;
    const refused = nameRefused(name);
    if (this.#judged.size < MAX_FOLLOWED * 2) this.#judged.set(name, refused);
    return refused;
  }

  /**
   * The values that pass all four tests, at most MAX_KEPT_HEADERS headers and MAX_KEPT_DEFAULTS
   * parameters, those most requests carried first, then by name; `more` counts the rest that
   * passed. A name is kept only when one host carried it in at least three requests and every
   * host that carried it carried that one value, of one JSON type.
   * @returns {{ headers: [string, string][], defaults: [string, string | number | boolean][],
   *   more: number }}
   */
  kept() {
    if (this.#overflow) return { headers: [], defaults: [], more: 0 };
    // A name the service file's reader refuses is never kept (behaviour 57), and a header's
    // starts with a letter, since a reader puts a name of digits first and the keep would not
    // read back as it was shown.
    const headers = this.#pass(this.#headers, "h").filter(
      ({ name }) => !browserSetsHeader(name) && /^[A-Za-z]/.test(name),
    );
    // Decision 51: a search's words are the person's, never a value the site sends every time,
    // however often the same word was searched; nor are they counted among those past the caps.
    const defaults = this.#pass(this.#params, "p").filter(
      ({ name }) => DEFAULT_NAME.test(name) && !searchName(name),
    );
    return {
      headers: headers.slice(0, MAX_KEPT_HEADERS).map(({ name, text }) => [name, text]),
      defaults: defaults
        .slice(0, MAX_KEPT_DEFAULTS)
        .map(({ name, text, type }) => [
          name,
          type === "number" ? Number(text) : type === "boolean" ? text === "true" : text,
        ]),
      more:
        Math.max(0, headers.length - MAX_KEPT_HEADERS) +
        Math.max(0, defaults.length - MAX_KEPT_DEFAULTS),
    };
  }

  /**
   * @param {Map<string, Map<string, Followed>>} all @param {string} kind
   * @returns {{ name: string, text: string, type: string | null, count: number }[]}
   */
  #pass(all, kind) {
    /** @type {Map<string, Followed[]>} */
    const byKey = new Map();
    for (const forHost of all.values()) {
      for (const [key, f] of forHost) byKey.set(key, [...(byKey.get(key) ?? []), f]);
    }
    /** @type {{ name: string, text: string, type: string | null, count: number }[]} */
    const out = [];
    for (const [key, list] of byKey) {
      if (this.#unfollowed.has(`${kind}${key}`)) continue;
      const first = /** @type {Followed} */ (list[0]);
      const text = first.text;
      if (text === null || list.some((f) => f.bad || f.text !== text)) continue;
      const types = new Set(list.map((f) => f.type).filter((t) => t !== null));
      if (types.size > 1) continue;
      if (!list.some((f) => f.count >= MIN_CONSTANT_REQUESTS)) continue;
      const { name } = first;
      if (nameRefused(name) || formRefused(text, name) || this.#origin.taints(text)) continue;
      const type = /** @type {string | null} */ ([...types][0] ?? null);
      out.push({ name, text, type, count: list.reduce((n, f) => n + f.count, 0) });
    }
    return out.sort(
      (a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
  }

  /** Drops every value followed. */
  clear() {
    this.#headers.clear();
    this.#params.clear();
    this.#unfollowed.clear();
    this.#followed = 0;
    this.#overflow = false;
    this.#judged.clear();
  }
}
