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
 * A media type (keptMediaType) is judged by its grammar, its parts held to tests 3 and 4.
 *
 * The lists are English and never complete: the filter is the first line, and the user, who
 * sees every kept value before it is written, the second (decision 40). Pure.
 */
import { isCredentialHeader } from "../config/apis-file.mjs";
import { ACCOUNT_RAW, ACCOUNT_WORDS, METHOD_OVERRIDE, holds, wordsOf } from "./api-words.mjs";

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
