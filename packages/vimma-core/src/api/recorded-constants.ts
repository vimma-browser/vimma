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
 * parameter named for a search's words (searchName, decision 51) is never kept, nor one named
 * for paging (pagingName), nor a value that only writes' bodies sent (decision 68).
 *
 * The lists are English and never complete: the filter is the first line, and the user, who
 * sees every kept value before it is written, the second (decision 40). Pure.
 */
import { browserSetsHeader, isCredentialHeader } from "../config/apis-file.ts";
import {
  ACCOUNT_WORDS,
  DEFAULT_NAME,
  METHOD_OVERRIDE,
  accountRaw,
  holds,
  searchName,
  wordsApart,
  wordsOf,
} from "./api-words.ts";

/** Test 3's words, matched as api-allowance.ts matches (whole words, with their endings). */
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
 * Test 1's words for the site's edition: its language, its version or its assortment. A name
 * that holds one passes test 1 in one request, because the page sends such a value as part of
 * its own setup, never as what the person typed or picked (decision 61); a store, a region or a
 * country can be a filter the person clicked once, so those still take three.
 */
const EDITION_WORDS = Object.freeze([
  "locale",
  "lang",
  "language",
  "version",
  "build",
  "assortment",
]);

/** Test 1's count for `name`: one request for an edition's name, else three. */
const minRequests = (name: string) =>
  EDITION_WORDS.some((w) => holds(wordsApart(name), w)) ? 1 : MIN_CONSTANT_REQUESTS;

/**
 * Test 3: whether `name` (a header's, a parameter's or a field's) reads as a credential's, an
 * account's, a person's or an anti-bot check's. It also refuses what the file's reader refuses
 * (isCredentialHeader, which finds a credential's word anywhere), so that a keep never writes a
 * line its own reader would refuse (behaviour 57).
 */
export function nameRefused(name: string) {
  if (typeof name !== "string" || name === "") return true;
  if (isCredentialHeader(name) || METHOD_OVERRIDE.test(name) || accountRaw(name)) return true;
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
 */
export function formRefused(value: string, name: string) {
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,32}$/.test(value) || value.includes("@")) {
    return true;
  }
  if (UUID.test(value) || /[0-9a-f]{16}/i.test(value) || JWT.test(value)) return true;
  // Stryker disable next-line ArrayDeclaration: its one run holds no digit
  for (const run of value.match(/[A-Za-z0-9+/=_-]{20,}/g) ?? []) {
    if (/[A-Z]/.test(run) && /[a-z]/.test(run) && /[0-9]/.test(run)) return true;
  }
  // Stryker disable next-line ArrayDeclaration: one digit more than none is under both bounds
  const digits = (value.match(/[0-9]/g) ?? []).length;
  const words = wordsApart(name);
  return digits > (SITE_WORDS.some((w) => holds(words, w)) ? 12 : 3);
}

/** Test 2 compares values of this length or more (recorded-derive.ts's MIN_DERIVED_CHARS). */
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
  #values: Set<string> = new Set();
  #full = false;
  #max: number;

  constructor({ max = MAX_ORIGIN_VALUES }: { max?: number } = {}) {
    this.#max = max;
  }

  add(value: unknown) {
    if (typeof value !== "string" || value.length < MIN_ORIGIN_CHARS || this.#values.has(value)) {
      return;
    }
    if (this.#values.size >= this.#max) this.#full = true;
    else this.#values.add(value);
  }

  /** Whether `value` fails test 2. */
  taints(value: string) {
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
 * recorded-shape.ts), without parameters: one is a value of one request, such as a multipart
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

/** Whether a part of a media type reads as a format's words. */
const mediaWords = (part: string) =>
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
 */
export function keptMediaType(value: unknown, { list }: { list: boolean }): string | null {
  if (typeof value !== "string" || value.length > MAX_MEDIA_CHARS) return null;
  // The Fetch standard's `Accept` for a request whose script set none (behaviour 56).
  if (list && value === "*/*") return null;
  const ranges = value.split(",");
  if (ranges.length > (list ? MAX_MEDIA_RANGES : 1)) return null;
  const kept: string[] = [];
  for (const [i, range] of ranges.entries()) {
    const parts = (i === 0 ? range : range.replace(/^ +/, "")).split(";");
    const out: string[] = [];
    for (const [k, raw] of parts.entries()) {
      // Spaces beside a `;`: after the part before it, and before the part after it.
      let part = raw;
      if (k > 0) part = part.replace(/^ +/, "");
      if (k < parts.length - 1) part = part.replace(/ +$/, "");
      if (k === 0) {
        const [type, subtype, more] = part.split("/");
        // Stryker disable next-line StringLiteral: TOKEN refuses any text with a space, as ""
        if (more !== undefined || !TOKEN.test(type ?? "") || !TOKEN.test(subtype ?? "")) {
          return null;
        }
        for (const word of [type!, subtype!]) {
          // Stryker disable next-line StringLiteral: no site word in it either
          if (formRefused(word, "") || !mediaWords(word)) return null;
        }
      } else {
        const at = part.indexOf("=");
        const name = part.slice(0, at);
        const v = part.slice(at + 1);
        if (at < 0 || !TOKEN.test(name) || !TOKEN.test(v)) return null;
        // Stryker disable next-line StringLiteral: no site word in it either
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
 * The words of a paging parameter's name (`offset`, `pageSize`, `per_page`, `page[number]`,
 * GraphQL's `first`), matched as whole words of the name (decision 68): a page number, an offset
 * or a page's size the recording sent every time is where the page started, not what makes a
 * call work, and kept, it would page every later call that leaves it out.
 */
const PAGING_WORDS = Object.freeze(["offset", "page", "limit", "first", "skip"]);

/** Whether a parameter's name is a paging one (decision 68). */
export function pagingName(name: string) {
  return wordsApart(name).some((word) => PAGING_WORDS.includes(word));
}

/**
 * The formats of a body Vimma sends again (behaviour 56): a JSON object or GraphQL by POST
 * (`json`), JSON sent as text (`text`), and a form. Each has the type a call sends it with when
 * no other was kept, as buildRequest sends it.
 */
export type BodyFormat = "json" | "text" | "form";
export const OWN_BODY_TYPES: Readonly<Record<BodyFormat, string>> = Object.freeze({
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
 */
export function keptBodyType(value: unknown, format: BodyFormat): string | null {
  // Stryker disable next-line ObjectLiteral: `list` left out is false
  const kept = keptMediaType(value, { list: false });
  if (kept === null) return null;
  const [bare, ...params] = kept.split(";");
  const type = bare!.toLowerCase();
  const fits =
    format === "json"
      ? type === "application/json" || /^application\/[a-z0-9.!#$&^_+-]+\+json$/.test(type)
      : format === "text"
        ? type === "text/plain"
        : type === OWN_BODY_TYPES.form;
  if (!fits) return null;
  const names: Set<string> = new Set();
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

/**
 * Test 1: the requests on one host that must carry the same value (behaviour 57), and those of
 * one operation for a value kept with that operation alone (decision 61).
 */
export const MIN_CONSTANT_REQUESTS = 3;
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
 * gave it (null when only a query carried it), how many requests carried it, whether it can no
 * longer be kept, and of those requests, how many of each operation carried it in a JSON body or
 * as a variable, which kept() discounts for a write's (decision 68).
 */
type Followed = {
  name: string;
  text: string | null;
  type: string | null;
  count: number;
  bad: boolean;
  body: Map<string, number>;
};

/** A value as test 1 compares it. */
type Plain = { text: string; type: string | null };

/**
 * A value as test 1 compares it: its text, and its JSON type (null for a query's text). A value
 * that can never be kept (a list, an object, a float, null, text no test 4 passes) is undefined.
 */
function plainOf(value: unknown, from: "query" | "json"): Plain | undefined {
  let out: Plain | undefined;
  if (from === "query") out = typeof value === "string" ? { text: value, type: null } : undefined;
  else if (typeof value === "string") out = { text: value, type: "string" };
  else if (typeof value === "boolean") out = { text: String(value), type: "boolean" };
  else if (Number.isSafeInteger(value)) out = { text: String(value), type: "number" };
  // Longer than test 4 allows: never kept, so never held.
  return out && /^[\x21-\x7e]{1,32}$/.test(out.text) ? out : undefined;
}

/** One request that left a shape, as ConstantsTracker.request takes it. */
export type ConstantsRequest = {
  host: string;
  /** the headers the page's script set, as sent, a name as often as it was sent */
  headers: readonly (readonly [string, string])[];
  /**
   * each parameter: its name, its value as sent, and whether a query (text) or JSON carried it
   */
  params: readonly (readonly [string, unknown, "query" | "json"])[];
  /**
   * false for an own host's request that left no shape: its values refuse a name carried with
   * another value, and add nothing to test 1's count
   */
  counts?: boolean;
  /**
   * the key of the operation the request was merged into, which kept() names by the
   * description's id; none for a request that left no shape
   */
  op?: string;
};

/** The values a seen list keeps (ConstantsTracker.kept). */
export type KeptValues = {
  headers: [string, string][];
  defaults: [string, string | number | boolean][];
  scoped?: [string, string | number | boolean, string[]][];
  carried?: [string, string[]][];
  more: number;
};

/** One name a request carried: its key, its name, its value, and whether a JSON body did. */
type Carried = [string, string, Plain | undefined, boolean];

/** A seen list's values, as keptFor reads them. */
export type SeenValues = {
  headers: readonly (readonly [string, string])[];
  defaults: readonly (readonly [string, string | number | boolean])[];
  scoped?: readonly (readonly [string, string | number | boolean, readonly string[]])[];
  carried?: readonly (readonly [string, readonly string[]])[];
  more: number;
};

/** A value that passed the tests, with the requests that carried it. */
type Passed = { name: string; text: string; type: string | null; count: number };

/**
 * The values of a recording's traffic that the filter of behaviours 57 and 58 may keep: the
 * value of a header a page's script set, and the plain value of a parameter (a query parameter,
 * a top-level field of a JSON object body, a GraphQL variable). RecordingShapes feeds it each
 * request that left a shape, as it feeds DerivedTracker; it holds, per host and name, one value
 * of at most 32 characters and a count, in the parent's memory until clear(). kept() runs the
 * four tests and the caps. Nothing it returns is written or sent by this module.
 */
export class ConstantsTracker {
  #origin: OriginValues;
  /** host, then lower-case header name. */
  #headers: Map<string, Map<string, Followed>> = new Map();
  /** host, then parameter name. */
  #params: Map<string, Map<string, Followed>> = new Map();
  /** Names not followed on some host, which are never kept. */
  #unfollowed: Set<string> = new Set();
  #followed = 0;
  #overflow = false;
  /** Test 3 of each spelling judged, so that a name is judged once, not at every request. */
  #judged: Map<string, boolean> = new Map();
  /** Decision 61: operation key, then parameter name. */
  #byOp: Map<string, Map<string, Followed>> = new Map();
  /** The parameters of requests that left no shape. */
  #outside: Map<string, Followed> = new Map();
  #opFollowed = 0;
  #opOverflow = false;

  /** @param options  test 2's values, shared with the recording */
  constructor({ origin }: { origin: OriginValues }) {
    this.#origin = origin;
  }

  /** Takes one request that left a shape. */
  request({ host, headers, params, counts = true, op }: ConstantsRequest) {
    if (this.#overflow) return;
    this.#takeOp(counts ? op : undefined, params);
    this.#take(
      this.#headers,
      host,
      MAX_HEADER_NAMES,
      "h",
      counts,
      headers.map(([name, value]): Carried => {
        // Stryker disable next-line StringLiteral,BooleanLiteral: one type for all, never a body
        return [name.toLowerCase(), name, plainOf(value, "query"), false];
      }),
    );
    this.#take(
      this.#params,
      host,
      MAX_PARAM_NAMES,
      "p",
      counts,
      params.map(([name, value, from]): Carried => {
        return [name, name, plainOf(value, from), from === "json"];
      }),
      op,
    );
  }

  /**
   * @param carried  each name's key, name, value, and whether a JSON body or variables carried it
   * @param op  the operation's key, which a body's count is noted under
   */
  #take(
    all: Map<string, Map<string, Followed>>,
    host: string,
    max: number,
    kind: string,
    counts: boolean,
    carried: Carried[],
    op?: string,
  ) {
    const forHost = all.get(host) ?? new Map();
    all.set(host, forHost);
    // This request's value of each name: two values in one request are no constant. A query's
    // text and a body's value of one name are one value when their text is the same.
    const once: Map<
      string,
      { name: string; value: Plain | undefined; two: boolean; refused: boolean; body: boolean }
    > = new Map();
    for (const [key, name, value, body] of carried) {
      // Test 3 on every spelling sent, since a header's name is one name in any case.
      const refused = this.#refused(name);
      const seen = once.get(key);
      if (!seen) {
        once.set(key, { name, value, two: false, refused, body });
        continue;
      }
      seen.refused ||= refused;
      // A name the request also carried in its query counts as the query's (decision 68).
      seen.body &&= body;
      const a = seen.value;
      if (!a || !value || a.text !== value.text) seen.two = true;
      else if (a.type !== null && value.type !== null && a.type !== value.type) seen.two = true;
      else if (a.type === null) seen.value = value;
    }
    for (const [key, { name, value, two, refused, body }] of once) {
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
        f = { name, text: null, type: null, count: 0, bad: false, body: new Map() };
        forHost.set(key, f);
      }
      if (counts) f.count++;
      if (counts && body && op !== undefined) f.body.set(op, (f.body.get(op) ?? 0) + 1);
      // A bad name's later values are never read: every reader skips a bad name first.
      if (two || refused || !value) f.bad = true;
      else if (f.text !== null && f.text !== value.text) f.bad = true;
      else if (value.type !== null && f.type !== null && f.type !== value.type) f.bad = true;
      else {
        f.text = value.text;
        f.type ??= value.type;
      }
    }
  }

  /**
   * Follows the parameters of one request per operation (decision 61), or, for a request that
   * left no shape, the values it sent outside any operation, which refuse every other value of
   * their name. Past MAX_FOLLOWED names of operations nothing more is followed, and no value is
   * kept with an operation.
   */
  #takeOp(op: string | undefined, params: ConstantsRequest["params"]) {
    if (this.#opOverflow) return;
    let forOp: Map<string, Followed>;
    if (op === undefined) forOp = this.#outside;
    else {
      forOp = this.#byOp.get(op) ?? new Map();
      this.#byOp.set(op, forOp);
    }
    const once: Map<string, Plain | null> = new Map();
    /** The names a JSON body or variables carried, and a query. */
    const inBody: Set<string> = new Set();
    const inQuery: Set<string> = new Set();
    for (const [name, value, from] of params) {
      (from === "json" ? inBody : inQuery).add(name);
      const plain = plainOf(value, from) ?? null;
      const seen = once.get(name);
      if (seen === undefined) once.set(name, plain);
      else if (!seen || !plain || seen.text !== plain.text) once.set(name, null);
      else if (seen.type === null) once.set(name, plain);
    }
    for (const [name, value] of once) {
      let f = forOp.get(name);
      if (!f) {
        if (++this.#opFollowed > MAX_FOLLOWED) {
          this.#opOverflow = true;
          return;
        }
        f = { name, text: null, type: null, count: 0, bad: false, body: new Map() };
        forOp.set(name, f);
      }
      f.count++;
      if (op !== undefined && inBody.has(name) && !inQuery.has(name))
        f.body.set(op, (f.body.get(op) ?? 0) + 1);
      if (!value || (f.text !== null && f.text !== value.text)) f.bad = true;
      else if (value.type !== null && f.type !== null && f.type !== value.type) f.bad = true;
      else {
        f.text = value.text;
        f.type ??= value.type;
      }
    }
  }

  /** nameRefused, remembered for MAX_FOLLOWED spellings. */
  #refused(name: string) {
    const known = this.#judged.get(name);
    if (known !== undefined) return known;
    const refused = nameRefused(name);
    // Stryker disable next-line all: a cache, nameRefused's answer is the same
    if (this.#judged.size < MAX_FOLLOWED * 2) this.#judged.set(name, refused);
    return refused;
  }

  /**
   * The values that pass all four tests, at most MAX_KEPT_HEADERS headers and MAX_KEPT_DEFAULTS
   * parameters, those most requests carried first, then by name; `more` counts the rest that
   * passed. A name is kept for the service only when one host carried it in at least three
   * requests (one for a name of the site's edition) and every host that carried it carried that
   * one value, of one JSON type. A parameter's name that the service cannot keep because two
   * operations sent two values is kept with each operation whose every request sent one value,
   * as `scoped` [name, value, ids] (decision 61), held to the same tests; a keep writes such a
   * value only when the operations it keeps agree on it (recorded-propose.ts keptFor).
   * A value that only writes' bodies sent is not kept (decision 68): a request of an operation of
   * `writes` counts for test 1 and still refuses another value, but at least one request that
   * carried the value must be another's, or carry it outside a JSON body or variables.
   * `carried` in the result: for each name of `scoped`, every operation that sent it, also one
   * whose value was not kept, which keptFor reads as disagreeing.
   * @param idOf  each operation key's id in the description; a key without one is its own id
   * @param writes  the keys of the operations that are writes, not reads nor searches sent by
   *   `POST`
   */
  kept(
    idOf: ReadonlyMap<string, string> = new Map(),
    writes: ReadonlySet<string> = new Set(),
  ): KeptValues {
    if (this.#overflow) return { headers: [], defaults: [], more: 0 };
    // A name the service file's reader refuses is never kept (behaviour 57), and a header's
    // starts with a letter, since a reader puts a name of digits first and the keep would not
    // read back as it was shown.
    const headers = this.#pass(this.#headers, "h", writes).filter(
      ({ name }) => !browserSetsHeader(name) && /^[A-Za-z]/.test(name),
    );
    // Decision 51: a search's words are the person's, never a value the site sends every time,
    // however often the same word was searched; nor are they counted among those past the caps.
    // Decision 68: nor is a paging name, which would page every later call.
    const keepable = (name: string) =>
      DEFAULT_NAME.test(name) && !searchName(name) && !pagingName(name);
    const service = this.#pass(this.#params, "p", writes).filter(({ name }) => keepable(name));
    const named = new Set(service.map(({ name }) => name));
    const found = this.#scoped(idOf, writes);
    const scoped = found.values.filter(({ name }) => keepable(name) && !named.has(name));
    const typed = ({ text, type }: Plain) =>
      type === "number" ? Number(text) : type === "boolean" ? text === "true" : text;
    const defaults = [...service, ...scoped].sort(byCount).slice(0, MAX_KEPT_DEFAULTS);
    const kept = new Set(defaults);
    // The cap keeps or drops a name's values together, so that it never leaves one operation's
    // value where another operation's was cut.
    const cut = new Set(scoped.filter((d) => !kept.has(d)).map((d) => d.name));
    const out = scoped
      .filter((d) => kept.has(d) && !cut.has(d.name))
      .map((d): [string, string | number | boolean, string[]] => [d.name, typed(d), d.ids]);
    return {
      headers: headers.slice(0, MAX_KEPT_HEADERS).map(({ name, text }) => [name, text]),
      defaults: service
        .filter((d) => kept.has(d))
        .map(({ name, ...v }): [string, string | number | boolean] => [name, typed(v)]),
      ...(out.length
        ? {
            scoped: out,
            carried: [...new Set(out.map(([name]) => name))].map((name): [string, string[]] => [
              name,
              [...found.carried.get(name)!],
            ]),
          }
        : {}),
      more:
        Math.max(0, headers.length - MAX_KEPT_HEADERS) +
        Math.max(0, service.length + scoped.length - MAX_KEPT_DEFAULTS),
    };
  }

  /**
   * Decision 61's values: for each parameter's name, each value that every request of one or
   * more operations sent, in at least test 1's count of that operation's requests, that no
   * request outside the operations sent otherwise, and that tests 3 and 4 and test 2 pass. A name
   * followed past a host's bound is not kept, as #pass does not keep it.
   * A value whose every operation is a write that carried it in its body is not kept (decision 68):
   * a write that agrees is named with it, so that a keep of both still writes it. `carried` in
   * the result: each name's operations, whatever their values.
   */
  #scoped(
    idOf: ReadonlyMap<string, string>,
    writes: ReadonlySet<string>,
  ): { values: (Passed & { ids: string[] })[]; carried: Map<string, string[]> } {
    if (this.#opOverflow) return { values: [], carried: new Map() };
    /** One operation id's merged value of each name. */
    const byId: Map<string, Map<string, Followed>> = new Map();
    for (const [key, forOp] of this.#byOp) {
      const id = idOf.get(key) ?? key;
      const merged = byId.get(id) ?? new Map();
      byId.set(id, merged);
      for (const [name, f] of forOp) {
        const had = merged.get(name);
        if (!had) merged.set(name, { ...f, body: new Map(f.body) });
        else {
          had.count += f.count;
          for (const [k, n] of f.body) had.body.set(k, (had.body.get(k) ?? 0) + n);
          had.bad ||= f.bad || had.text !== f.text || (had.type ?? f.type) !== (f.type ?? had.type);
          had.type ??= f.type;
        }
      }
    }
    /** name, then value's text and type, then its operations and count. */
    const values: Map<
      string,
      Map<string, { text: string; type: string | null; ids: string[]; count: number; own: boolean }>
    > = new Map();
    const carried: Map<string, string[]> = new Map();
    for (const [id, merged] of byId) {
      for (const [name, f] of merged) {
        carried.set(name, [...(carried.get(name) ?? []), id].sort());
        // A name that is not bad holds a value: #takeOp gives it one or marks it bad.
        if (f.bad || f.count < minRequests(name)) continue;
        const text = f.text!;
        const outside = this.#outside.get(name);
        if (outside && (outside.bad || outside.text !== text)) continue;
        const forName = values.get(name) ?? new Map();
        values.set(name, forName);
        const key = `${f.type} ${text}`;
        const v = forName.get(key) ?? { text, type: f.type, ids: [], count: 0, own: false };
        forName.set(key, v);
        v.ids.push(id);
        v.count += f.count;
        v.own ||= f.count > fromWrites(f, writes);
      }
    }
    const out: (Passed & { ids: string[] })[] = [];
    for (const [name, forName] of values) {
      if (this.#unfollowed.has(`p${name}`) || nameRefused(name)) continue;
      for (const { own, ...v } of forName.values()) {
        if (!own || formRefused(v.text, name) || this.#origin.taints(v.text)) continue;
        out.push({ name, ...v, ids: v.ids.sort() });
      }
    }
    return { values: out, carried };
  }

  #pass(
    all: Map<string, Map<string, Followed>>,
    kind: string,
    writes: ReadonlySet<string>,
  ): Passed[] {
    const byKey: Map<string, Followed[]> = new Map();
    for (const forHost of all.values()) {
      for (const [key, f] of forHost) byKey.set(key, [...(byKey.get(key) ?? []), f]);
    }
    const out: Passed[] = [];
    for (const [key, list] of byKey) {
      if (this.#unfollowed.has(`${kind}${key}`)) continue;
      const first = list[0] as Followed;
      // A name that is not bad holds a value: #take gives it one or marks it bad.
      if (list.some((f) => f.bad || f.text !== first.text)) continue;
      const text = first.text!;
      const types = new Set(list.map((f) => f.type).filter((t) => t !== null));
      if (types.size > 1) continue;
      const { name } = first;
      // Decision 61's count of one is a parameter's: a header is the same on every request.
      const min = kind === "p" ? minRequests(name) : MIN_CONSTANT_REQUESTS;
      if (!list.some((f) => f.count >= min)) continue;
      // Decision 68: some request that carried it was not a write's body.
      if (!list.some((f) => f.count > fromWrites(f, writes))) continue;
      if (nameRefused(name) || formRefused(text, name) || this.#origin.taints(text)) continue;
      const type: string | null = [...types][0] ?? null;
      out.push({ name, text, type, count: list.reduce((n, f) => n + f.count, 0) });
    }
    return out.sort(byCount);
  }

  /** Drops every value followed. */
  clear() {
    this.#headers.clear();
    this.#params.clear();
    this.#unfollowed.clear();
    this.#followed = 0;
    this.#overflow = false;
    // Stryker disable next-line CallExpression: a cache, nameRefused's answer is the same
    this.#judged.clear();
    this.#byOp.clear();
    this.#outside.clear();
    this.#opFollowed = 0;
    this.#opOverflow = false;
  }
}

/** Those most requests carried first, then by name. */
const byCount = (a: Passed, b: Passed) =>
  b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** How many of the requests that carried a followed name were writes' bodies (decision 68). */
function fromWrites(f: Followed, writes: ReadonlySet<string>) {
  let n = 0;
  for (const [op, count] of f.body) if (writes.has(op)) n += count;
  return n;
}

/**
 * The values a keep of the operations `ids` writes (decision 61): the seen list's headers and
 * defaults as they are, and of each name kept per operation, the value of the operations it
 * names, when every one of them that sent the name kept that value; a name they send with two
 * values, one that a kept operation sent without a kept value, and one that none of them
 * sends, is not written, so that a value goes only with an operation whose requests sent it.
 * @param values  the seen list's
 * @param ids  the operations the keep names
 */
export function keptFor(
  values: SeenValues | null | undefined,
  ids: Iterable<string>,
): { headers: [string, string][]; defaults: [string, string | number | boolean][]; more: number } {
  if (!values) return { headers: [], defaults: [], more: 0 };
  const named = new Set(ids);
  const byName: Map<string, (string | number | boolean)[]> = new Map();
  /** The operations that sent each name with a kept value; agree reads only those the keep names. */
  const valued: Map<string, Set<string>> = new Map();
  for (const [name, value, from] of values.scoped ?? []) {
    if (!from.some((id) => named.has(id))) continue;
    byName.set(name, [...(byName.get(name) ?? []), value]);
    const set = valued.get(name) ?? new Set();
    for (const id of from) set.add(id);
    valued.set(name, set);
  }
  // A seen list without `carried` (none kept per operation) has nothing to compare.
  const carried = new Map(values.carried ?? []);
  const agree = (name: string) =>
    // Stryker disable next-line ArrayDeclaration,OptionalChaining: no id is it; valued has all
    (carried.get(name) ?? []).every((id) => !named.has(id) || valued.get(name)?.has(id));
  const scoped = [...byName]
    .filter(([name, list]) => list.length === 1 && agree(name))
    .map(([name, [value]]): [string, string | number | boolean] => [name, value!]);
  return {
    headers: values.headers.map(([k, v]): [string, string] => [k, v]),
    defaults: [
      ...values.defaults.map(([k, v]): [string, string | number | boolean] => [k, v]),
      ...scoped,
    ],
    more: values.more,
  };
}
