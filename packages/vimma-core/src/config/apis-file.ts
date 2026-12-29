/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The services an agent may call, one file each in the folder `apis/` beside config.toml
 * (docs/specs/agent-apis.md, behaviours 2 to 4 and 27 to 29, decisions 2 to 4 and 27): a service
 * is `apis/<name>.toml`, its name is the file's name and its keys sit at the top level. Every
 * value is checked strictly and every error is reported at its line; a file with any error puts
 * its own service out of force and no other.
 *
 * `base` is the one place requests go and the origin a token is bound to, so it is held to one
 * written form: `https://`, an ASCII host that is not local, an optional port and a plain path,
 * nothing the URL parser would rewrite. A file that says what the parser reads is a file in which
 * a look-alike or a disguised address shows as what it is. Pure: the host reads the file.
 */
import { DEFAULT_MAX_CHARS, MAX_MAX_CHARS, MIN_MAX_CHARS } from "../api/api-reply.ts";
import { pathTemplate } from "../api/openapi-index.ts";
import { utf8Over } from "./bookmarks-file.ts";
import { DEFAULT_NAME, METHOD_OVERRIDE } from "../api/api-words.ts";
import {
  formatPath,
  locateKeys,
  parseToml,
  sameTomlValue,
  setTomlKeys,
  tomlLiteral,
  valueEnd,
} from "./toml.ts";

import type { ConfigError } from "./config.ts";
import type { Path } from "./toml.ts";

/** The folder of service files, beside config.toml (behaviour 27). */
export const APIS_DIR = "apis";
/** A service file's suffix: any other file in the folder is not a service (behaviour 27). */
export const SERVICE_SUFFIX = ".toml";
/** One service with long lists is well under 16 KiB; the bound keeps the parse small. */
export const MAX_SERVICE_FILE_BYTES = 64 * 1024;
/** Service files read from the folder, in name order (behaviour 27). */
export const MAX_SERVICES = 32;
/** `purpose`'s longest text (behaviour 28). */
export const MAX_PURPOSE_CHARS = 120;
/** The suffix a removed service file gets (decision 50); the folder's reader skips it. */
export const REMOVED_SUFFIX = ".removed";
/** The most removed copies of one file kept side by side (`.removed`, `.removed.2`, …). */
export const MAX_REMOVED_COPIES = 20;
/** The longest `base` or `spec`. */
export const MAX_ADDRESS_CHARS = 2048;
/** Strings in one of `only`, `read_ops` and `sites`. */
const MAX_LIST = 100;
const MAX_LIST_ITEM = 200;

/** A service's name (behaviour 2). */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
/** Whether `name` is a service's name (behaviour 2). */
export const isServiceName = (name: string) => NAME.test(name);
/** Operation ids as the converter keeps them (openapi-index.ts, `ID`). */
const OPERATION_ID = /^[\w./:-]{1,100}$/;
/** A header name: an RFC 9110 token. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;
/**
 * `token_query`'s value (behaviour 53): RFC 3986's unreserved characters only, so the name reads
 * the same encoded or not and the request's `<name>=[token]` is found at its end exactly.
 */
const QUERY_NAME = /^[A-Za-z0-9._~-]{1,64}$/;
/** Printable ASCII and any letter, without controls: `only`'s tags and paths. */
const PRINTABLE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]+$/u;
/** One DNS label: letters, digits and inner hyphens, 63 at most. */
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/**
 * A base as it must be written: `https://`, a host of ASCII letters, digits, dots and hyphens or
 * a bracketed IPv6 address, an optional port, and a path of plain characters. Nothing else: no
 * user name, `?`, `#`, `%`, backslash, space or control, so the URL parser has nothing to decode
 * or reinterpret.
 */
const BASE =
  /^https:\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?((?:\/[\w.~!$&'()*+,;=:@-]*)*)$/;

/**
 * Headers the token can never be sent as: what routes or frames the request, what the browser
 * sets on its own, and the cookie a token-only request leaves out (decision 5).
 */
const RESERVED_HEADERS = new Set([
  "host",
  "content-length",
  "content-type",
  "content-encoding",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "expect",
  "cookie",
  "origin",
  "referer",
  "accept",
  "accept-encoding",
  "user-agent",
  "range",
  "via",
  "forwarded",
  "x-http-method-override",
  "x-http-method",
  "x-method-override",
  // Some servers route by these as by the method-override ones (IIS URL Rewrite, older Symfony
  // and Zend), so a value in them could reach a path outside `base`'s or `only`'s.
  "x-original-url",
  "x-rewrite-url",
  "x-original-host",
  "x-host",
  "x-http-host-override",
]);

/**
 * Whether the browser sets `name`, or it routes or frames the request: neither the token nor a
 * `[headers]` value is ever sent in it (decision 5, behaviour 52).
 */
export const browserSetsHeader = (name: string) =>
  RESERVED_HEADERS.has(name.toLowerCase()) || /^(?:proxy-|sec-|x-forwarded-)/i.test(name);

/**
 * Whether `name` is a header whose value is a credential (behaviour 52): `Authorization`,
 * `Cookie`, and any name with `auth`, `token`, `key`, `secret`, `session`, `passw`,
 * `passphrase`, `credential`, `signature`, `csrf`, `jwt` or `bearer` in it. Such a value belongs
 * in Vimma's store, sent as the token, never in a file that may be published.
 */
export const isCredentialHeader = (name: string) =>
  /auth|token|key|secret|session|passw|passphrase|credential|signature|csrf|jwt|bearer|^cookie$/i.test(
    name,
  );

/**
 * Whether `name` is a header name: an RFC 9110 token of at most 64 characters, and not
 * `__proto__`, which a plain object of headers would take as its prototype and never send.
 */
export const isHeaderName = (name: unknown): name is string =>
  typeof name === "string" && HEADER_NAME.test(name) && name !== "__proto__";

/** The most names `[headers]` holds (behaviour 52). */
export const MAX_HEADERS = 8;
/** The longest value of `[headers]`, or of a header the description fixes (behaviour 52). */
export const MAX_HEADER_VALUE = 256;
/**
 * Whether `value` can be a header's value as it is: 1 to MAX_HEADER_VALUE printable ASCII
 * characters, so that no line break can start another header and nothing is changed on the way
 * (behaviour 52); an empty value is one Necko drops (nsHttpHeaderArray::SetHeader), which would
 * be shown and never sent.
 */
export const isHeaderValue = (value: unknown): value is string =>
  typeof value === "string" && value.length <= MAX_HEADER_VALUE && /^[\x20-\x7e]+$/.test(value);

/** Keys a service may have, in the order the specs list them (behaviour 3; recorded-apis 21). */
const KEYS = [
  "source",
  "site",
  "spec",
  "base",
  "auth",
  "token_header",
  "token_query",
  "only",
  "read_ops",
  "write",
  "max_chars",
  "sites",
  "proposed",
  "write_allowance",
  "shared_sign_in",
  "purpose",
  "enabled",
  "headers",
  "defaults",
];

export type ApiService = {
  /** its file's name without `.toml` */
  name: string;
  /** its file, as `apis/<name>.toml` */
  file: string;
  /** 1: a file holds one service */
  line: number;
  /** where its operations come from (recorded-apis behaviour 21) */
  source: ApiSource;
  /** the registrable domain of a recorded service, else null */
  site: string | null;
  /**
   * an https address, or a file path as written; a recorded
   * service's is `<name>.recorded.json`
   */
  spec: string;
  specIsUrl: boolean;
  /** as checkBase writes it: no trailing slash */
  base: string;
  /** `base`'s origin, which a token is bound to */
  origin: string;
  auth: ApiAuth;
  /** null: `Authorization: Bearer`, or `token_query`'s place */
  tokenHeader: string | null;
  /** the query parameter the token goes in (behaviour 53) */
  tokenQuery: string | null;
  only: string[];
  readOps: string[];
  write: boolean;
  /**
   * a published service's file says `write = true` itself: a token service's writes then run
   * under a grant in the mode `start` (docs/specs/agent-one-question.md decision 7), since Vimma
   * never writes that line for a token service. Left out otherwise.
   */
  writeOn?: true;
  maxChars: number;
  /** lower-case host names */
  sites: string[];
  proposed: boolean;
  /** what the service was set up for (behaviour 28) */
  purpose: string | null;
  /** false: the user turned it off (behaviour 58) */
  enabled: boolean;
  /**
   * false: a write's question never offers the standing
   * allowance (behaviours 40 and 50)
   */
  writeAllowance: boolean;
  /**
   * a recorded service's `shared_sign_in`: true, every
   * conversation's calls use the agent workspace's sign-in; false, each its own; null, the line
   * is absent and the question may be asked (recorded-apis behaviours 41 and 42). A published
   * service has no such key.
   */
  sharedSignIn?: boolean | null;
  /**
   * `[headers]` in file order: each name and value, sent
   * with every request of the service (behaviour 52); a recorded service's, with each request
   * whose shape names the header (recorded-apis behaviours 59 and 61)
   */
  headers: [string, string][];
  /**
   * a recorded service's
   * `[defaults]` in file order: each name and the value a call fills in when the agent leaves the
   * parameter out (recorded-apis behaviours 59 and 61); [] for a published service
   */
  defaults?: [string, string | number | boolean][];
};

/**
 * Where a service's operations come from: a description the service publishes (`spec`), or one
 * Vimma wrote from the site's own traffic in the agent workspace (docs/specs/recorded-apis.md).
 */
export type ApiSource = "published" | "recorded";

/** A recorded service's description beside its file (recorded-apis behaviour 21). */
const RECORDED_DESCRIPTION_SUFFIX = ".recorded.json";

/**
 * How a service signs in: with nothing, a token (in `Authorization: Bearer`, `token_header` or
 * `token_query`), or a user name and password as basic authentication (behaviour 53).
 */
export type ApiAuth = "none" | "token" | "basic";

/**
 * The values of a file with an error that passed their own checks, for the service's view
 * (behaviour 60): a key left out has its default, and `undefined` is a value that was not read.
 */
export type ServicePartial = {
  spec?: string;
  base?: string;
  origin?: string;
  auth?: ApiAuth;
  tokenHeader?: string | null;
  tokenQuery?: string | null;
  only?: string[];
  write?: boolean;
  writeAllowance?: boolean;
  proposed?: boolean;
  purpose?: string | null;
};

export type ServiceFile = {
  /** null when the file has errors */
  service: ApiService | null;
  /** each with `file: "apis/<file name>"`, in file order */
  errors: ConfigError[];
  /**
   * with errors only: what could still be read, `{}` for a
   * file that is not TOML or not read at all
   */
  partial?: ServicePartial;
};

/** A problem of a service's file, at its key. */
type Problem = { path: Path; message: string };

/** What readService and readRecorded give. */
type ServiceRead = {
  problems: Problem[];
  service: Omit<ApiService, "name" | "file" | "line"> | null;
  partial: ServicePartial;
};

const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** `obj[key]` only when it is an own property. */
const own = (obj: Record<string, unknown>, key: string) =>
  Object.hasOwn(obj, key) ? obj[key] : undefined;

/** The 32-bit value of a dotted IPv4 address, or null when `host` is not one. */
function ipv4(host: string) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return parts.reduce((a, n) => a * 256 + n, 0);
}

/**
 * Whether an IPv4 address is one requests must never reach (decision 4): this network and
 * unspecified (0/8), private (10/8, 172.16/12, 192.168/16), shared (100.64/10), loopback
 * (127/8), link-local (169.254/16), and multicast, reserved and broadcast (224/3).
 */
function localIpv4(a: number) {
  const top = Math.floor(a / 2 ** 24);
  const second = Math.floor(a / 2 ** 16) % 256;
  return (
    top === 0 ||
    top === 10 ||
    top === 127 ||
    top >= 224 ||
    (top === 100 && second >= 64 && second < 128) ||
    (top === 169 && second === 254) ||
    (top === 172 && second >= 16 && second < 32) ||
    (top === 192 && second === 168) ||
    // 192.0.0/24 (protocol assignments), 192.0.2/24, 198.51.100/24 and 203.0.113/24
    // (documentation) and 198.18/15 (benchmarking, often used inside networks).
    Math.floor(a / 256) === 0xc00000 ||
    Math.floor(a / 256) === 0xc00002 ||
    Math.floor(a / 256) === 0xc63364 ||
    Math.floor(a / 256) === 0xcb0071 ||
    (top === 198 && (second === 18 || second === 19))
  );
}

/**
 * The eight 16-bit groups of an IPv6 address (with an IPv4 tail allowed), or null.
 * @param text  without brackets
 */
function ipv6(text: string) {
  let s = text;
  const v4 = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const a = ipv4(v4[1]!);
    if (a === null) return null;
    s = `${s.slice(0, v4.index)}:${Math.floor(a / 65536).toString(16)}:${(a % 65536).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  if ([...head, ...rest].some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  const known = head.length + rest.length;
  if (halves.length === 1 ? known !== 8 : known > 7) return null;
  return [...head, ...Array(8 - known).fill("0"), ...rest].map((g) => parseInt(g, 16));
}

/**
 * Whether an IPv6 address is one requests must never reach: unspecified, loopback, link-local
 * and site-local (fe80::/9), unique local (fc00::/7), multicast, the IPv4-compatible range, and
 * an IPv4 address carried inside one (mapped, NAT64 64:ff9b::/96, 6to4 2002::/16) that is local.
 * @param g  eight groups
 */
function localIpv6(g: number[]) {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, h = 0, i = 0] = g;
  const v4 = (hi: number, lo: number) => localIpv4(hi * 65536 + lo);
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0) {
    if (f === 0xffff) return v4(h, i);
    if (
      f === 0 &&
      // Stryker disable next-line ConditionalExpression,EqualityOperator: e and d are 0 in this block
      e === 0 &&
      // Stryker disable next-line ConditionalExpression,EqualityOperator: e and d are 0 in this block
      d === 0
    )
      return true;
    // ::/96 holds the unspecified and loopback addresses and the old IPv4-compatible form.
    // Stryker disable next-line ConditionalExpression,EqualityOperator,BooleanLiteral: unreachable, the line above returns for f === 0 (d and e are 0 in this block)
    if (f === 0) return true;
  }
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return v4(h, i);
  // ::ffff:0:0/96, the IPv4-translated form.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0xffff && f === 0) return v4(h, i);
  // 64:ff9b:1::/48 is NAT64 for local use (RFC 8215), Teredo (2001::/32) carries an address
  // that is not checked, and 100::/64 discards.
  if (a === 0x64 && b === 0xff9b && c === 1) return true;
  if (a === 0x2001 && b === 0) return true;
  if (a === 0x100 && b === 0 && c === 0 && d === 0) return true;
  if (a === 0x2002) return v4(b, c);
  return (a & 0xfe00) === 0xfc00 || (a & 0xff80) === 0xfe80 || (a & 0xff00) === 0xff00;
}

/**
 * Whether `host`, as a URL's `hostname` gives it (lower case, IPv6 in brackets), is a local
 * address or name (decision 4): an IPv4 or IPv6 address in a local range, `localhost`, a name
 * ending in `.localhost`, `.local`, `.internal` or `.home.arpa`, in a suffix routers and
 * companies use for their own networks (`.localdomain`, `.lan`, `.home`, `.corp`, `.intranet`,
 * `.private`), or a name without a dot, which a resolver completes with the local search domain.
 * A public name that resolves to a local address passes: only the check at connect time stops it.
 */
export function isLocalHost(host: string) {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (name.startsWith("[") && name.endsWith("]")) {
    const g = ipv6(name.slice(1, -1));
    return g === null || localIpv6(g);
  }
  const a = ipv4(name);
  if (a !== null) return localIpv4(a);
  if (!name.includes(".")) return true;
  return /(?:^|\.)(?:localhost|localdomain|local|internal|home\.arpa|lan|home|corp|intranet|private)$/.test(
    name,
  );
}

/**
 * Why `site` cannot be a recorded service's site, or null (recorded-apis behaviour 21): a host
 * name as a URL's hostname writes it, in lower case with at least one dot, not an IP address and
 * not local, so that `https://<site>` names one origin and its own hosts are those that end in
 * `.<site>`. Syntax only: whether it is a registrable domain and not a public suffix needs the
 * browser's suffix list, which the host checks.
 */
export function siteProblem(site: unknown) {
  const message =
    "site is a host name in lower case with a dot and not a local name or address, " +
    "such as shop.example";
  if (typeof site !== "string" || site.length > 253) return message;
  const labels = site.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return message;
  // The URL parser reads a host whose last label is a number (decimal, octal or hex) as an IPv4
  // address (WHATWG URL, "ends in a number"), or refuses it: 0x7f.0.0.1 is 127.0.0.1.
  // Stryker disable next-line StringLiteral: split() never gives an empty array, so at(-1) is a string
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(labels.at(-1) ?? "")) return message;
  if (isLocalHost(site)) return message;
  return null;
}

/**
 * Why `name` cannot be `token_header`, or null: a header name (an RFC 9110 token) that does not
 * route or frame the request and is not one the browser sets. `:api add` holds a description's
 * header name to the same rule (agent-apis behaviour 46).
 */
export function tokenHeaderProblem(name: unknown) {
  if (!isHeaderName(name)) {
    return "token_header is a header name, such as X-Api-Key";
  }
  if (browserSetsHeader(name)) {
    return `token_header cannot be ${name}: the browser sets it`;
  }
  return null;
}

/**
 * Why `name` cannot be `token_query`, or null (behaviour 53). `:api add` holds a description's
 * query parameter to the same rule (behaviour 46).
 */
export function tokenQueryProblem(name: unknown) {
  return typeof name === "string" && QUERY_NAME.test(name)
    ? null
    : "token_query is a query parameter's name of letters, digits and - . _ ~, such as api_key";
}

/**
 * Whether a service signs in with something of the user's, a token or a password, which Vimma
 * stores and attaches (behaviours 5 to 8 and 53).
 */
export const signsIn = (service: Pick<ApiService, "auth">) => service.auth !== "none";

/** What a service that signs in needs from the user, as a refusal says it. */
export const needsWords = (auth: ApiAuth) =>
  auth === "basic" ? 'a user name and password (auth = "basic")' : 'a token (auth = "token")';

/** `base` checked and in its one form (behaviour 4, decision 4), or why it is refused. */
export function checkBase(
  raw: unknown,
): { ok: true; base: string; origin: string } | { ok: false; message: string } {
  const no = (why: string): { ok: false; message: string } => ({
    ok: false,
    message: `base must be an https:// address ${why}`,
  });
  const local = (host: string) =>
    no(
      `whose host is not a local address or name (${host}): Vimma does not send API requests ` +
        "to the local network",
    );
  if (typeof raw !== "string" || raw === "") return no("of the service's API");
  if (raw.length > MAX_ADDRESS_CHARS) return no(`of at most ${MAX_ADDRESS_CHARS} characters`);
  if (!raw.startsWith("https://")) {
    return { ok: false, message: "base must start with https:// (in lower case)" };
  }
  const authority = raw.slice(8).split("/")[0] ?? "";
  if (/[@\\]/.test(authority)) return no("without a user name");
  if (raw.includes("?")) return no("without a query");
  if (raw.includes("#")) return no("without a fragment");
  const m = BASE.exec(raw);
  if (!m) {
    return no(
      "with a host of ASCII letters, digits, dots and hyphens (an international name in its " +
        "xn-- form), an optional port and a path, and nothing else: no user name, query, " +
        "fragment, %, backslash or space",
    );
  }
  const host = m[1]!.toLowerCase();
  const port = m[2];
  const path = (m[3] ?? "").replace(/\/$/, "");
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) {
    return no("with a port from 1 to 65535");
  }
  // `..;` is `..` to Tomcat and Spring, as openapi-index.ts's pathTemplate says.
  const dots = (s: string) => /^\.\.?$/.test(s.split(";")[0] ?? "");
  if (path.split("/").some((s, i) => i > 0 && (s === "" || dots(s)))) {
    return no("whose path has no empty, . or .. segment");
  }
  if (isLocalHost(host)) return local(host);
  if (!host.startsWith("[")) {
    const labels = host.replace(/\.$/, "").split(".");
    if (!labels.every((l) => LABEL.test(l))) {
      return no("whose host is made of labels of letters, digits and inner hyphens");
    }
    if (labels.every((l) => /^\d+$/.test(l)) && ipv4(host.replace(/\.$/, "")) === null) {
      return no("whose host is a name or a dotted IPv4 address");
    }
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return no("that parses as a URL");
  }
  if (isLocalHost(url.hostname)) return local(url.hostname);
  // The URL parser reads 0x7f.1, 2130706433 and 0177.0.0.1 as 127.0.0.1: the file must say
  // what it means, so a host the parser rewrites is refused rather than taken as rewritten.
  if (url.hostname !== host || (url.hostname.startsWith("[") && ipv6(host.slice(1, -1)) === null)) {
    return no(`whose host is written as the URL parser reads it (${url.hostname})`);
  }
  if (url.pathname.replace(/\/$/, "") !== path) return no("with a plain path");
  return { ok: true, base: `${url.origin}${path}`, origin: url.origin };
}

/**
 * `spec`: an https address, or a file path (absolute, `~/…` or relative to the file's folder).
 * @returns a string is the error
 */
function checkSpec(raw: unknown): { spec: string; specIsUrl: boolean } | string {
  const what = "spec is an https:// address or a file path of an OpenAPI description";
  if (typeof raw !== "string" || raw === "" || raw.length > MAX_ADDRESS_CHARS) return what;
  if (!PRINTABLE.test(raw)) return `${what}, without control characters`;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) return { spec: raw, specIsUrl: false };
  if (!/^https:\/\/[^/?#\\@]/.test(raw)) return what;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return `${what}, without a user name`;
    return { spec: url.href, specIsUrl: true };
  } catch {
    return what;
  }
}

/** A list of at most MAX_LIST strings each passing `ok`, or null. */
function stringList(v: unknown, ok: (s: string) => boolean) {
  if (!Array.isArray(v) || v.length > MAX_LIST) return null;
  if (!v.every((s) => typeof s === "string" && s.length <= MAX_LIST_ITEM && ok(s))) return null;
  return v as string[];
}

/**
 * Why a path in `only` would silently undo the list, or null (decision 26). `/` alone, after
 * the trailing `/` is dropped, keeps every operation, so the user's other entries limit nothing;
 * a path the converter refuses (an empty, `.` or `..` segment, a space, `?`, `#` or a
 * backslash) is in no index, so it keeps nothing. Both read as a limit and are not one.
 */
export function onlyPathProblem(entry: string) {
  if (!entry.startsWith("/")) return null;
  const path = entry.replace(/\/+$/, "");
  if (path === "") {
    return (
      `only's path ${entry} keeps every operation, so the rest of only does nothing; ` +
      "leave only out to keep them all"
    );
  }
  if (pathTemplate(path) === null) {
    return (
      `only's path ${entry} can match no operation: ` +
      "a path has no empty, . or .. segment, space, ?, # or backslash"
    );
  }
  return null;
}

/**
 * Whether `entry` may be one of `only`'s entries (behaviour 3): a printable string of at most
 * MAX_LIST_ITEM characters. A path entry must also pass onlyPathProblem.
 */
export const isOnlyItem = (entry: unknown): entry is string =>
  typeof entry === "string" && entry.length <= MAX_LIST_ITEM && PRINTABLE.test(entry);

/**
 * Whether `v` is a `purpose` (behaviour 28): 1 to MAX_PURPOSE_CHARS printable characters, not
 * blank, with no control, format, line or paragraph separator, so it stays one line wherever
 * it is shown.
 */
export function isPurpose(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.trim() !== "" &&
    [...v].length <= MAX_PURPOSE_CHARS &&
    PRINTABLE.test(v)
  );
}

/**
 * A service's problems, and the service when it has none. Its keys are the file's top level.
 * @param name  the service's name, which a recorded service's description is named by
 */
function readService(raw: Record<string, unknown>, name: string): ServiceRead {
  const problems: Problem[] = [];
  const bad = (key: string, message: string) => problems.push({ path: [key], message });
  for (const key of Object.keys(raw)) {
    if (isTable(raw[key]) && key !== "headers" && key !== "defaults") {
      bad(key, "a service file holds keys at its top level, and no table but [headers]");
    } else if (!KEYS.includes(key)) {
      bad(key, `unknown key; a service has ${KEYS.slice(0, -1).join(", ")} and ${KEYS.at(-1)}`);
    }
  }

  const rawSource = own(raw, "source");
  if (rawSource !== undefined && rawSource !== "published" && rawSource !== "recorded") {
    bad("source", 'source is "published" or "recorded"');
  }
  const recorded = rawSource === "recorded";
  if (recorded) {
    return readRecorded(raw, name, problems);
  }
  if (own(raw, "site") !== undefined) {
    bad("site", 'site is for a recorded service (source = "recorded"); a published one has base');
  }
  if (own(raw, "defaults") !== undefined) {
    bad(
      "defaults",
      '[defaults] is for a recorded service (source = "recorded"): the values its page sent every time',
    );
  }
  // recorded-apis behaviour 42: whose sign-in a conversation's calls use is a recorded
  // service's question alone; a published service signs in with its token.
  if (own(raw, "shared_sign_in") !== undefined) {
    bad(
      "shared_sign_in",
      'shared_sign_in is for a recorded service (source = "recorded"): it says whose sign-in ' +
        "a conversation's calls use",
    );
  }

  const rawSpec = own(raw, "spec");
  const spec = rawSpec === undefined ? null : checkSpec(rawSpec);
  if (typeof spec === "string") bad("spec", spec);
  const rawBase = own(raw, "base");
  const base = rawBase === undefined ? null : checkBase(rawBase);
  if (base && !base.ok) bad("base", base.message);

  const auth = own(raw, "auth") ?? "none";
  if (auth !== "none" && auth !== "token" && auth !== "basic") {
    bad("auth", 'auth is "none", "token" or "basic"');
  }

  const tokenHeader = own(raw, "token_header");
  if (tokenHeader !== undefined) {
    const problem = tokenHeaderProblem(tokenHeader);
    if (problem) bad("token_header", problem);
  }
  const tokenQuery = own(raw, "token_query");
  if (tokenQuery !== undefined) {
    const problem = tokenQueryProblem(tokenQuery);
    if (problem) bad("token_query", problem);
    else if (tokenHeader !== undefined) {
      bad(
        "token_query",
        "token_query cannot stand beside token_header: the token goes in one place",
      );
    }
  }
  // Basic authentication is a mode of its own (decision 46): a place for a token beside it would
  // read as sending one.
  if (auth === "basic") {
    for (const key of ["token_header", "token_query"]) {
      if (own(raw, key) !== undefined) {
        bad(key, `auth = "basic" sends Authorization: Basic, and ${key} is for auth = "token"`);
      }
    }
  }

  const headers = readHeaders(
    own(raw, "headers"),
    typeof tokenHeader === "string" ? tokenHeader : null,
    problems,
  );

  const { lists, rawMax, rawPurpose } = readCommon(raw, problems, false);

  if (rawSpec === undefined) {
    problems.push({
      path: [],
      message: "spec is required: the address or file of the service's OpenAPI description",
    });
  }
  if (rawBase === undefined) {
    problems.push({
      path: [],
      message: "base is required: the https address requests go to",
    });
  }
  const fine = (key: string) => !problems.some((p) => p.path[0] === key);
  const rawWrite = own(raw, "write");
  const rawAllowance = own(raw, "write_allowance");
  const rawProposed = own(raw, "proposed");
  const partial: ServicePartial = {
    // Stryker disable next-line StringLiteral: a refusal is a string, whose .spec is undefined as well
    spec: spec && typeof spec !== "string" ? spec.spec : undefined,
    base: base?.ok ? base.base : undefined,
    origin: base?.ok ? base.origin : undefined,
    auth: fine("auth") ? (auth as ApiAuth) : undefined,
    tokenHeader: fine("token_header") ? ((tokenHeader as string | undefined) ?? null) : undefined,
    tokenQuery: fine("token_query") ? ((tokenQuery as string | undefined) ?? null) : undefined,
    // Stryker disable next-line ArrayDeclaration: readCommon sets lists.only whenever only has no problem
    only: fine("only") ? (lists.only ?? []) : undefined,
    write: typeof rawWrite === "boolean" ? rawWrite : rawWrite === undefined ? true : undefined,
    writeAllowance:
      typeof rawAllowance === "boolean"
        ? rawAllowance
        : rawAllowance === undefined
          ? true
          : undefined,
    proposed: rawProposed === true,
    purpose: fine("purpose") ? (typeof rawPurpose === "string" ? rawPurpose : null) : undefined,
  };
  // Stryker disable next-line StringLiteral,OptionalChaining: with no problem, spec and base are read and fine
  if (problems.length || !spec || typeof spec === "string" || !base?.ok) {
    return { problems, service: null, partial };
  }
  return {
    problems,
    partial,
    service: {
      source: "published",
      site: null,
      spec: spec.spec,
      specIsUrl: spec.specIsUrl,
      base: base.base,
      origin: base.origin,
      auth: auth as ApiAuth,
      tokenHeader: (tokenHeader as string | undefined) ?? null,
      tokenQuery: (tokenQuery as string | undefined) ?? null,
      // Stryker disable next-line ArrayDeclaration: readCommon sets each list of a service with no problem
      only: lists.only ?? [],
      // Stryker disable next-line ArrayDeclaration: readCommon sets each list of a service with no problem
      readOps: lists.read_ops ?? [],
      write: own(raw, "write") !== false,
      ...(own(raw, "write") === true ? { writeOn: true as const } : {}),
      maxChars: rawMax === undefined ? DEFAULT_MAX_CHARS : Number(rawMax),
      // Stryker disable next-line ArrayDeclaration: readCommon sets each list of a service with no problem
      sites: lists.sites ?? [],
      proposed: own(raw, "proposed") === true,
      purpose: typeof rawPurpose === "string" ? rawPurpose : null,
      enabled: own(raw, "enabled") !== false,
      writeAllowance: own(raw, "write_allowance") !== false,
      headers,
    },
  };
}

/**
 * The keys a published and a recorded service share: the lists, the booleans, `max_chars` and
 * `purpose`, each checked and its problem added at its key. A recorded service's `only` is
 * checked by readRecorded instead.
 * @param problems  added to
 */
function readCommon(raw: Record<string, unknown>, problems: Problem[], recorded: boolean) {
  const bad = (key: string, message: string) => problems.push({ path: [key], message });
  const lists: Record<string, string[]> = {};
  for (const [key, ok, message] of [
    ["only", isOnlyItem, "only is a list of strings (tags, or paths starting with /)"],
    ["read_ops", (s: string) => OPERATION_ID.test(s), "read_ops is a list of operation ids"],
    [
      "sites",
      (s: string) =>
        s.length <= 253 &&
        s
          .replace(/\.$/, "")
          .split(".")
          .every((l) => LABEL.test(l)),
      "sites is a list of host names in lower case, such as github.com",
    ],
  ] satisfies [string, (s: string) => boolean, string][]) {
    if (recorded && key === "only") continue;
    const v = own(raw, key);
    if (v === undefined) {
      lists[key] = [];
      continue;
    }
    const list = stringList(v, ok);
    if (list) lists[key] = list;
    else bad(key, `${message} (at most ${MAX_LIST})`);
  }
  // Stryker disable next-line ArrayDeclaration: onlyPathProblem passes an entry that does not start with /
  for (const entry of recorded ? [] : (lists.only ?? [])) {
    const message = onlyPathProblem(entry);
    if (message) bad("only", message);
  }

  for (const key of ["write", "proposed", "enabled", "write_allowance"]) {
    const v = own(raw, key);
    if (v !== undefined && typeof v !== "boolean") bad(key, `${key} is true or false`);
  }
  const rawMax = own(raw, "max_chars");
  if (
    rawMax !== undefined &&
    (typeof rawMax !== "bigint" || rawMax < BigInt(MIN_MAX_CHARS) || rawMax > BigInt(MAX_MAX_CHARS))
  ) {
    bad("max_chars", `max_chars is an integer from ${MIN_MAX_CHARS} to ${MAX_MAX_CHARS}`);
  }

  const rawPurpose = own(raw, "purpose");
  if (rawPurpose !== undefined && !isPurpose(rawPurpose)) {
    bad(
      "purpose",
      `purpose is 1 to ${MAX_PURPOSE_CHARS} printable characters on one line: what the service is for`,
    );
  }

  return { lists, rawMax, rawPurpose };
}

/**
 * A recorded service (recorded-apis behaviour 21): `site` takes the place of `base`, and the file
 * holds no `spec`, `base`, sign-in or `[headers]`, because its description is the one Vimma wrote
 * beside it, its requests go only to the site's own hosts, and they carry the agent workspace's
 * cookies and the headers the recording saw (behaviour 24). `only` names recorded operations by
 * id; `write` is off until the user turns it on, and `write_allowance` is read as a published
 * service's, defaulting to true: under a grant `m` allows 50 more writes of an operation
 * (behaviours 26 and 36 to 40).
 * The service it returns has the values the rest of Vimma reads a service by, derived from `site`
 * and the name, so the views, keys and the allowance check need no case of their own.
 * @param problems  added to
 */
function readRecorded(
  raw: Record<string, unknown>,
  name: string,
  problems: Problem[],
): ServiceRead {
  const bad = (key: string, message: string) => problems.push({ path: [key], message });
  const no = "a recorded service has no";
  const signIn = "its calls use the agent workspace's sign-in on the site";
  for (const [key, message] of [
    [
      "spec",
      `${no} spec: its description is ${name}${RECORDED_DESCRIPTION_SUFFIX}, written by :api record`,
    ],
    ["base", `${no} base: its requests go to the hosts of site`],
    ["auth", `${no} auth: ${signIn}`],
    ["token_header", `${no} token_header: ${signIn}`],
    ["token_query", `${no} token_query: ${signIn}`],
  ] satisfies [string, string][]) {
    if (own(raw, key) !== undefined) bad(key, message);
  }

  const rawSite = own(raw, "site");
  const siteMessage = rawSite === undefined ? null : siteProblem(rawSite);
  if (rawSite === undefined) {
    // At the source line, which is what asks for a site.
    problems.push({
      path: ["source"],
      message: 'site is required with source = "recorded": the site the service was recorded on',
    });
  } else if (siteMessage) {
    bad("site", siteMessage);
  }
  const site = rawSite !== undefined && !siteMessage ? (rawSite as string) : null;

  const required =
    'only is required with source = "recorded": the ids of the recorded operations the agent may call';
  const rawOnly = own(raw, "only");
  let only: string[] | null = null;
  if (rawOnly === undefined) {
    problems.push({ path: ["source"], message: required });
  } else if (Array.isArray(rawOnly) && rawOnly.length === 0) {
    bad("only", required);
  } else {
    // An id, never a path: a recorded description has no paths to keep, and `/` reads as a limit
    // the published form would apply.
    only = stringList(rawOnly, (s) => OPERATION_ID.test(s) && !s.startsWith("/"));
    if (!only) {
      only = null;
      bad(
        "only",
        `only is a list of 1 to ${MAX_LIST} recorded operation ids, such as get-api-products-p1`,
      );
    }
  }

  // Behaviour 59: the values a keep wrote, or the user, each held to the reader's rules.
  const headers = readHeaders(own(raw, "headers"), null, problems);
  const defaults = readDefaults(own(raw, "defaults"), problems);
  const { lists, rawMax, rawPurpose } = readCommon(raw, problems, true);
  const rawAllowance = own(raw, "write_allowance");
  // Behaviour 42: true, false or absent, each told apart, since absent lets behaviour 41 ask.
  const rawShared = own(raw, "shared_sign_in");
  if (rawShared !== undefined && typeof rawShared !== "boolean") {
    bad("shared_sign_in", "shared_sign_in is true or false");
  }

  const fine = (key: string) => !problems.some((p) => p.path[0] === key);
  const rawWrite = own(raw, "write");
  const spec = `${name}${RECORDED_DESCRIPTION_SUFFIX}`;
  const origin = site === null ? undefined : `https://${site}`;
  const partial: ServicePartial = {
    spec,
    base: origin,
    origin,
    auth: "none",
    tokenHeader: null,
    tokenQuery: null,
    only: only ?? undefined,
    write: typeof rawWrite === "boolean" ? rawWrite : rawWrite === undefined ? false : undefined,
    writeAllowance:
      typeof rawAllowance === "boolean"
        ? rawAllowance
        : rawAllowance === undefined
          ? true
          : undefined,
    proposed: own(raw, "proposed") === true,
    purpose: fine("purpose") ? (typeof rawPurpose === "string" ? rawPurpose : null) : undefined,
  };
  // Stryker disable next-line BlockStatement,LogicalOperator: parseServiceFile also refuses a read with problems, and site, origin and only are missing only after a problem
  if (problems.length || site === null || origin === undefined || !only) {
    return { problems, service: null, partial };
  }
  return {
    problems,
    partial,
    service: {
      source: "recorded",
      site,
      spec,
      specIsUrl: false,
      base: origin,
      origin,
      auth: "none",
      tokenHeader: null,
      tokenQuery: null,
      only,
      // Stryker disable next-line ArrayDeclaration: readCommon sets each list of a service with no problem
      readOps: lists.read_ops ?? [],
      write: rawWrite === true,
      maxChars: rawMax === undefined ? DEFAULT_MAX_CHARS : Number(rawMax),
      // Stryker disable next-line ArrayDeclaration: readCommon sets each list of a service with no problem
      sites: lists.sites ?? [],
      proposed: own(raw, "proposed") === true,
      purpose: typeof rawPurpose === "string" ? rawPurpose : null,
      enabled: own(raw, "enabled") !== false,
      writeAllowance: rawAllowance !== false,
      sharedSignIn: typeof rawShared === "boolean" ? rawShared : null,
      headers,
      defaults,
    },
  };
}

/**
 * Whether the service file's reader refuses `name = value` as a line of `table` on its own (its
 * name, its value; not the table's cap or a second spelling of the name), so that the `y` to a new
 * recording's diff never offers a line that would make the file an error (recorded-apis
 * behaviour 60).
 */
export function keptLineRefused(
  table: "headers" | "defaults",
  name: string,
  value: string | number | boolean,
  tokenHeader: string | null = null,
) {
  const problems: Problem[] = [];
  // A computed key is an own property, `__proto__` included, as the TOML parser makes it.
  // Stryker disable next-line StringLiteral: a number stays a safe integer either way; diffValues passes no other
  const raw = { [name]: typeof value === "number" ? BigInt(value) : value };
  if (table === "headers") readHeaders(raw, tokenHeader, problems);
  else readDefaults(raw, problems);
  return problems.length > 0;
}

/** The most names `[defaults]` holds (recorded-apis behaviour 59). */
export const MAX_DEFAULTS = 16;

/**
 * `[defaults]` (recorded-apis behaviour 59): at most MAX_DEFAULTS names a request can carry,
 * none that reads as a credential's or overrides the method, each with a string of 1 to
 * MAX_HEADER_VALUE printable ASCII characters, a whole number or a boolean. Each problem is at
 * its name's line.
 * @param raw  the table, or undefined
 * @param problems  added to
 */
function readDefaults(raw: unknown, problems: Problem[]): [string, string | number | boolean][] {
  if (raw === undefined) return [];
  if (!isTable(raw)) {
    problems.push({
      path: ["defaults"],
      message: "defaults is a table of names and their values, written [defaults]",
    });
    // Stryker disable next-line ArrayDeclaration: a file with a problem has no service, so its defaults are never read
    return [];
  }
  const names = Object.keys(raw);
  if (names.length > MAX_DEFAULTS) {
    problems.push({ path: ["defaults"], message: `defaults holds at most ${MAX_DEFAULTS} names` });
    // Stryker disable next-line ArrayDeclaration: a file with a problem has no service, so its defaults are never read
    return [];
  }
  const out: [string, string | number | boolean][] = [];
  for (const name of names) {
    const bad = (message: string) => problems.push({ path: ["defaults", name], message });
    // The file is read with integersAsBigInt: a safe integer is the number a call sends.
    const read = raw[name];
    const value =
      typeof read === "bigint" &&
      // Stryker disable next-line ConditionalExpression: an unsafe bigint read as a Number is no safe integer either
      read >= BigInt(Number.MIN_SAFE_INTEGER) &&
      // Stryker disable next-line ConditionalExpression: an unsafe bigint read as a Number is no safe integer either
      read <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(read)
        : read;
    if (!DEFAULT_NAME.test(name)) {
      bad("defaults holds names a request can carry, such as storeId or filter[q]");
    } else if (isCredentialHeader(name)) {
      bad(`defaults cannot hold ${name}: a credential is never a recorded default`);
    } else if (METHOD_OVERRIDE.test(name)) {
      bad(`defaults cannot hold ${name}: it would make the request another method`);
    } else if (!(
      typeof value === "boolean" ||
      Number.isSafeInteger(value) ||
      isHeaderValue(value)
    )) {
      bad(
        `a default is a string of 1 to ${MAX_HEADER_VALUE} printable ASCII characters, a whole number or true or false`,
      );
    } else {
      out.push([name, value as string | number | boolean]);
    }
  }
  return out;
}

/**
 * `[headers]` (behaviour 52): at most MAX_HEADERS header names with printable ASCII values,
 * none that the browser sets, that token_header holds or that looks like a credential, since a
 * credential belongs in Vimma's store and the file may be published (decision 6). Each problem
 * is at its name's line.
 * @param raw  the table, or undefined
 * @param problems  added to
 */
function readHeaders(
  raw: unknown,
  tokenHeader: string | null,
  problems: Problem[],
): [string, string][] {
  if (raw === undefined) return [];
  if (!isTable(raw)) {
    problems.push({
      path: ["headers"],
      message: "headers is a table of header names and their values, written [headers]",
    });
    // Stryker disable next-line ArrayDeclaration: a file with a problem has no service, so its headers are never read
    return [];
  }
  const names = Object.keys(raw);
  if (names.length > MAX_HEADERS) {
    problems.push({
      path: ["headers"],
      message: `headers holds at most ${MAX_HEADERS} header names`,
    });
    // Stryker disable next-line ArrayDeclaration: a file with a problem has no service, so its headers are never read
    return [];
  }
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const bad = (message: string) => problems.push({ path: ["headers", name], message });
    const value = raw[name];
    if (!isHeaderName(name)) {
      bad(
        "headers holds header names such as X-Api-Version (letters, digits and -) and their values",
      );
    } else if (browserSetsHeader(name)) {
      bad(
        `headers cannot hold ${name}: the browser sets it, and neither headers nor token_header can`,
      );
    } else if (tokenHeader !== null && tokenHeader.toLowerCase() === name.toLowerCase()) {
      bad(`headers cannot hold ${name}: token_header sends the token in it`);
    } else if (isCredentialHeader(name)) {
      bad(
        `headers cannot hold ${name}: a credential goes in Vimma's store, with :api token and token_header`,
      );
    } else if (seen.has(name.toLowerCase())) {
      bad(`headers holds ${name} twice (header names are the same in any case)`);
    } else if (!isHeaderValue(value)) {
      bad(`a header's value is 1 to ${MAX_HEADER_VALUE} printable ASCII characters, in quotes`);
    } else {
      out.push([name, value]);
    }
    if (isHeaderName(name)) seen.add(name.toLowerCase());
  }
  return out;
}

/** A service file's name for `name` (behaviour 27). */
export const serviceFileName = (name: string) => `${name}${SERVICE_SUFFIX}`;

/**
 * The service a file name stands for: its name without `.toml`, or null for a file that is not
 * a service file (a description beside it, a removed copy). The name may still be invalid, which
 * is that file's error (parseServiceFile).
 */
export function serviceStem(fileName: string) {
  if (!fileName.endsWith(SERVICE_SUFFIX) || fileName.startsWith(".")) return null;
  const stem = fileName.slice(0, -SERVICE_SUFFIX.length);
  // Stryker disable next-line StringLiteral: the one file name with an empty stem, .toml, starts with a dot
  return stem === "" ? null : stem;
}

/**
 * The folder's service files in the order they are read (behaviour 27): the `.toml` files by
 * name, the first MAX_SERVICES read and the rest each an error.
 * @param fileNames  every name in the folder
 */
export function serviceFiles(fileNames: readonly string[]): { read: string[]; over: string[] } {
  const names = fileNames.filter((f) => serviceStem(f) !== null).sort();
  return { read: names.slice(0, MAX_SERVICES), over: names.slice(MAX_SERVICES) };
}

/** The error of a service file past the 32nd. */
export const overError = (fileName: string): ConfigError => ({
  file: `${APIS_DIR}/${fileName}`,
  path: "",
  message: `more than ${MAX_SERVICES} service files; this one is not read (files are read in name order)`,
});

/**
 * One service file's text (behaviours 27 and 28): the service it holds, or its errors, each at
 * its line.
 * @param fileName  `<name>.toml`
 */
export function parseServiceFile(fileName: string, text: string): ServiceFile {
  const file = `${APIS_DIR}/${fileName}`;
  const failed = (errors: ConfigError[], partial: ServicePartial = {}): ServiceFile => ({
    service: null,
    errors,
    partial,
  });
  // Stryker disable next-line StringLiteral: NAME refuses the mutant's text as it refuses ""
  const name = serviceStem(fileName) ?? "";
  if (!NAME.test(name)) {
    return failed([
      {
        file,
        path: "",
        message:
          "a service file is named <name>.toml, where the name is 1 to 32 characters of a-z, 0-9 " +
          "and -, starting with a letter",
      },
    ]);
  }
  if (utf8Over(text, MAX_SERVICE_FILE_BYTES)) {
    return failed([{ file, path: "", message: "larger than 64 KiB; not read" }]);
  }
  const parsed = parseToml(text, { integersAsBigInt: true });
  if (!parsed.ok) return failed([{ file, path: "", ...parsed.error }]);
  const r = readService(parsed.value, name);
  // Stryker disable next-line LogicalOperator: readService returns a service only when it found no problem
  if (r.problems.length || !r.service) {
    const lineOf = locateKeys(text);
    return failed(
      r.problems
        .map(({ path, message }) => {
          const line = path.length ? lineOf(path) : undefined;
          return {
            file,
            ...(line === undefined ? {} : { line }),
            path: formatPath(path),
            message,
          };
        })
        .sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity)),
      r.partial,
    );
  }
  return { service: { name, file, line: 1, ...r.service }, errors: [] };
}

/**
 * The name a removed copy of `fileName` takes (decision 50): `<file>.removed`, or
 * `<file>.removed.<n>` with the lowest n from 2 that no file in the folder has, so that no
 * earlier removed copy is ever written over; null when MAX_REMOVED_COPIES are there already.
 * @param present  every name in the folder
 * @param from  the lowest copy number to take (1 is `.removed`)
 */
export function removedName(
  fileName: string,
  present: readonly string[],
  from: number = 1,
): { name: string; n: number } | null {
  const taken = new Set(present);
  for (let n = from; n <= MAX_REMOVED_COPIES; n++) {
    const name = `${fileName}${REMOVED_SUFFIX}${n === 1 ? "" : `.${n}`}`;
    if (!taken.has(name)) return { name, n };
  }
  return null;
}

/**
 * The newest removed copy of `fileName` in the folder (`:api restore`, decision 50): the one with
 * the highest copy number, or null.
 */
export function newestRemoved(
  fileName: string,
  present: readonly string[],
): { name: string; n: number } | null {
  let best: { name: string; n: number } | null = null;
  const head = `${fileName}${REMOVED_SUFFIX}`;
  for (const name of present) {
    if (!name.startsWith(head)) continue;
    const rest = name.slice(head.length);
    const n = rest === "" ? 1 : /^\.([2-9]|1\d|20)$/.test(rest) ? Number(rest.slice(1)) : 0;
    if (n && (!best || n > best.n)) best = { name, n };
  }
  return best;
}

/**
 * The stems of the service files that have a removed copy in the folder, for `:api restore`'s
 * completion.
 */
export function removedStems(present: readonly string[]) {
  const stems = new Set<string>();
  for (const name of present) {
    const m = /^(.+)\.toml\.removed(?:\.\d+)?$/.exec(name);
    // Stryker disable next-line OptionalChaining: (.+) always captures
    if (m && !m[1]?.startsWith(".")) stems.add(m[1] as string);
  }
  return [...stems].sort();
}

/**
 * The keys a command of the user's sets in a service file (agent-apis behaviours 43 to 45, 57 and
 * 58). `spec`, `read_ops` and `[headers]` stay edits of the file (decision 50, behaviour 52), but
 * for one narrowing of a recorded file's `read_ops` (editServiceFile, recorded-apis decision 20). A key
 * the file lacks is added where its top level ends: above `[headers]`, or at the end of a file
 * without that table.
 */
const EDITABLE = new Set([
  "proposed",
  "write",
  "write_allowance",
  "shared_sign_in",
  "auth",
  "token_header",
  "enabled",
  "purpose",
  "sites",
  "max_chars",
  "only",
  "base",
]);

/** One line of a service file set or removed by a command: `value` null removes the key's line. */
export type ServiceLineEdit = {
  key:
    | "proposed"
    | "write"
    | "write_allowance"
    | "shared_sign_in"
    | "auth"
    | "token_header"
    | "enabled"
    | "purpose"
    | "sites"
    | "max_chars"
    | "only"
    | "base"
    | "read_ops";
  value: string | boolean | bigint | readonly string[] | null;
};

/** A one-line value as TOML writes it. */
const literal = (value: Exclude<ServiceLineEdit["value"], null>) =>
  // Stryker disable next-line StringLiteral: tomlLiteral writes a bigint as String() does
  typeof value === "bigint"
    ? String(value)
    : typeof value === "object"
      ? `[${value.map((v) => tomlLiteral(v)).join(", ")}]`
      : tomlLiteral(value);

/**
 * The end of a one-line array of strings starting at `line[i]` (`[`), or -1 when it does not end
 * on that line or holds anything but strings, which a line edit cannot replace safely.
 */
function arrayEnd(line: string, i: number) {
  let k = i + 1;
  for (;;) {
    while (k < line.length && /[ \t,]/.test(line[k]!)) k++;
    const c = line[k];
    if (c === "]") return k + 1;
    if (c !== '"' && c !== "'") return -1;
    const end = valueEnd(line, k);
    if (end < 0) return -1;
    k = end;
  }
}

/**
 * Why `value` cannot be the service file's `key`, by the rules a file is read with, or null: so
 * that `:api set` refuses a value before it asks or writes, in the words the file's error would
 * use (behaviour 57).
 */
export function serviceValueProblem(
  key: "purpose" | "sites" | "max_chars" | "only" | "base",
  value: unknown,
) {
  const { problems } = readService(
    {
      // Stryker disable next-line StringLiteral: only the problem at key is read, and spec is no key checked here
      spec: "https://service.example/openapi.json",
      // Stryker disable next-line StringLiteral: a value for base takes this one's place, and only the problem at key is read
      base: "https://service.example",
      [key]: value,
    },
    // Stryker disable next-line StringLiteral: the name is read for a recorded service alone, and this one is published
    "service",
  );
  return problems.find((p) => p.path[0] === key)?.message ?? null;
}

/**
 * `only` after `:api set <name> only +<entry>` or `-<entry>` (behaviour 57): one entry added or
 * removed. Removing the last entry is refused, because a file without `only` keeps every
 * operation, and a command that reads as narrowing must not widen. `same` is an entry already
 * there, which writes nothing.
 * @param only  as the file has it, [] for none
 * @param fileName  `<name>.toml`, which a refusal names
 */
export function onlyAfter(
  only: readonly string[],
  add: boolean,
  entry: string,
  fileName: string,
): { only: string[] } | { same: string } | { error: string } {
  if (add) {
    return only.includes(entry)
      ? { same: `only has ${entry} already` }
      : { only: [...only, entry] };
  }
  if (!only.length) return { error: "only is not set: every operation is kept already" };
  if (!only.includes(entry)) {
    return { error: `only has no entry ${entry}; it has ${only.join(", ")}` };
  }
  if (only.length === 1) {
    return {
      error:
        `${entry} is only's one entry, and a file without only keeps every operation: add ` +
        `another entry first, or remove only in ${APIS_DIR}/${fileName}`,
    };
  }
  return { only: only.filter((e) => e !== entry) };
}

/**
 * Where the array that starts at `text[i]` (a `[`) ends, just after its `]`, over as many lines
 * as it takes, for a list of strings with comments between them (`only` as a person writes it);
 * -1 for anything else (a multi-line string, a nested table or array, no end), which the caller
 * refuses rather than guess.
 */
function arrayEndAcross(text: string, i: number) {
  for (let k = i + 1; k < text.length; k++) {
    const c = text[k];
    if (c === "]") return k + 1;
    // Stryker disable next-line StringLiteral,LogicalOperator,UnaryOperator: a list the reader took holds strings alone
    if (c === "[" || c === "{") return -1;
    if (c === "#") {
      const eol = text.indexOf("\n", k);
      // Stryker disable next-line UnaryOperator: a comment inside a list the reader took ends with a line break
      if (eol < 0) return -1;
      k = eol;
    } else if (c === '"' || c === "'") {
      if (text.startsWith(c.repeat(3), k)) return -1;
      // A string ends on its own line; a basic string's backslash escapes the next character.
      let e = k + 1;
      // Stryker disable next-line StringLiteral: a string of a list the reader took ends on its own line
      while (e < text.length && text[e] !== c && text[e] !== "\n") {
        e += c === '"' && text[e] === "\\" ? 2 : 1;
      }
      // Stryker disable next-line UnaryOperator: a string of a list the reader took ends on its own line
      if (text[e] !== c) return -1;
      k = e;
    }
  }
  // Stryker disable next-line UnaryOperator: a list the reader took ends with ]
  return -1;
}

/**
 * The line (from 0) above which a key is added to the top level of a file with a `[headers]` or
 * `[defaults]` table: the first such table's header, or the comment and blank lines right above it, which belong to
 * it; null when the file has no such table (an inline `headers = { … }` is a line of the top
 * level).
 */
function headersStart(text: string) {
  // The first table of the file: a recorded service's may be [defaults] (recorded-apis
  // behaviour 59), alone or before [headers].
  const locate = locateKeys(text);
  // Stryker disable next-line MethodExpression: an absent table's NaN line matches no header below either
  const tables = ["headers", "defaults"]
    .map((key) => locate([key]))
    .filter((line) => line !== undefined)
    .map((line) => (line as number) - 1);
  const lines = text.split("\n");
  // Stryker disable next-line StringLiteral: locateKeys gives lines of the text
  const starts = tables.filter((at) => /^[ \t]*\[/.test(lines[at] ?? ""));
  if (!starts.length) return null;
  let at = Math.min(...starts);
  // Stryker disable next-line StringLiteral: at > 0 keeps at - 1 inside the lines
  while (at > 0 && /^[ \t]*#/.test(lines[at - 1] ?? "")) at--;
  // Stryker disable next-line StringLiteral: at > 0 keeps at - 1 inside the lines
  while (at > 0 && /^[ \t]*\r?$/.test(lines[at - 1] ?? "")) at--;
  return at;
}

/**
 * A service file's text with `edits` made by their lines alone (agent-apis behaviours 43 to 45,
 * 57 and 58, decisions 38, 50 and 51): `:api confirm` removes `proposed`, `:api set` sets
 * `write`, `enabled` and the keys of behaviour 57, the token step sets `auth`, and the `y` to a
 * new recording's diff narrows a recorded file's `read_ops` (recorded-apis decision 20). A key's line,
 * an array's included when it is on one line, is rewritten in place, its comment kept, or removed whole;
 * a key the file lacks is added as a line where the top level ends (headersStart). Every other
 * line stays byte for byte, `[headers]` included, which only the user writes (behaviour 52). The result is parsed again and must be the old file with those
 * keys changed, and read as a service, so an edit the line scan got wrong is an error, never a
 * changed file. The refusals name the file in fixed words and never quote its text.
 * @param fileName  `<name>.toml`
 * @param options
 *   `joinLists`: a list written over several lines becomes one line, for `:api keep` of a
 *   widening (behaviour 55), which writes the list the question showed; every other command
 *   refuses such a line (decision 50). `values`: the lines of `[defaults]` and `[headers]` that
 *   the `y` to a new recording's diff writes (recorded-apis behaviour 60), a recorded file's alone;
 *   `relabel`: `read_ops` may gain ids the edited `only` holds (the picker of a kept recorded
 *   service, recorded-apis decision 63), not only lose them
 */
export function editServiceFile(
  fileName: string,
  text: string,
  edits: readonly ServiceLineEdit[],
  {
    joinLists = false,
    values,
    relabel = false,
  }: { joinLists?: boolean; values?: KeptValueLines; relabel?: boolean } = {},
): { text: string } | { error: string } {
  const file = `${APIS_DIR}/${fileName}`;
  const notSet = (key: string) => ({
    error: `${file}: ${key} is not set by a command; change it in the file`,
  });
  for (const { key, value } of edits) {
    // read_ops only narrows, and only a recorded file's: checked against the file below.
    if (key === "read_ops" ? value !== null && !Array.isArray(value) : !EDITABLE.has(key)) {
      return notSet(key);
    }
  }
  const before = parseToml(text, { integersAsBigInt: true });
  const service = parseServiceFile(fileName, text).service;
  if (!before.ok || !service) {
    return { error: `${file} has an error (:api lists it); nothing was written` };
  }
  const onlyEdit = edits.find((e) => e.key === "only");
  // Stryker disable next-line ArrayDeclaration: no operation id is named "Stryker was here"
  const onlyAfter = onlyEdit ? ((onlyEdit.value as readonly string[] | null) ?? []) : service.only;
  for (const { key, value } of edits) {
    if (key !== "read_ops") continue;
    // The `y` to a new recording's diff drops labels (recorded-apis decision 20); a label is
    // otherwise the user's edit of the file alone (decision 50), or Enter in the picker of a kept
    // recorded service (`relabel`, decision 63), whose labels the caller checked as the first
    // keep's and which may label only an id the edited `only` holds.
    const ids = (value as readonly string[] | null) ?? [];
    if (
      service.source !== "recorded" ||
      (relabel
        ? !ids.every((id) => onlyAfter.includes(id))
        : ids.length > service.readOps.length || !ids.every((id) => service.readOps.includes(id)))
    ) {
      return notSet(key);
    }
  }
  const want = structuredClone(before.value);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let out = text;
  for (const { key, value } of edits) {
    const line = locateKeys(out)([key]);
    const lines = out.split("\n");
    if (line !== undefined) {
      const at = line - 1;
      const current = lines[at]!;
      const m = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*`).exec(current);
      const plain = {
        error: `${file}: ${key} is not a plain ${key} = … line; change it in the file`,
      };
      const at0 = m ? m[0].length : 0;
      if (
        joinLists &&
        m &&
        current[at0] === "[" &&
        // Stryker disable next-line ConditionalExpression: arrayEndAcross ends a one-line list where arrayEnd does
        arrayEnd(current, at0) < 0 &&
        Array.isArray(value)
      ) {
        // A list over several lines (behaviour 55's keep): it becomes one line, and what followed
        // its `]` stays.
        const open = lines.slice(0, at).join("\n").length + (at ? 1 : 0) + at0;
        const end = arrayEndAcross(out, open);
        if (end < 0) return plain;
        out = `${out.slice(0, open)}${literal(value)}${out.slice(end)}`;
        want[key] = [...value];
        continue;
      }
      // Stryker disable next-line UnaryOperator: without m the next line refuses whatever stop is
      const stop = !m ? -1 : current[at0] === "[" ? arrayEnd(current, at0) : valueEnd(current, at0);
      if (!m || stop < 0) return plain;
      if (value === null) {
        lines.splice(at, 1);
        // The last line had no line end: the one before it now ends the file, without its own.
        // Stryker disable next-line Regex: the reader refuses a carriage return anywhere but at a line's end
        if (at === lines.length && at > 0) lines[at - 1] = (lines[at - 1] ?? "").replace(/\r$/, "");
      } else lines[at] = `${m[0]}${literal(value)}${current.slice(stop)}`;
      out = lines.join("\n");
    } else if (value !== null) {
      const at = headersStart(out);
      if (at === null) {
        const ended = out === "" || out.endsWith("\n");
        out = `${out}${ended ? "" : eol}${key} = ${literal(value)}${eol}`;
      } else {
        lines.splice(at, 0, `${key} = ${literal(value)}${eol === "\r\n" ? "\r" : ""}`);
        out = lines.join("\n");
      }
    }
    if (value === null) delete want[key];
    else {
      // Stryker disable next-line StringLiteral: sameTomlValue compares the list itself as it compares a copy
      want[key] = typeof value === "object" ? [...value] : value;
    }
  }
  if (values) {
    const r = setValueLines(file, out, service.source === "recorded", values, want);
    if ("error" in r) return r;
    out = r.text;
  }
  const after = parseToml(out, { integersAsBigInt: true });
  if (!after.ok || !sameTomlValue(after.value, want) || !parseServiceFile(fileName, out).service) {
    return { error: `${file} would not read as a service with that change; nothing was written` };
  }
  return { text: out };
}

/**
 * Lines of a recorded service's `[defaults]` and `[headers]` to set: each [name, value], the name
 * as the line holds it.
 */
export type KeptValueLines = {
  defaults?: readonly (readonly [string, string | number | boolean])[];
  headers?: readonly (readonly [string, string])[];
};

/**
 * `text` with the lines of `values` set, each by its line alone (setTomlKeys): a line the table
 * has rewritten in place, its comment kept; a new one after the table's last line; a table the
 * file lacks added at its end. No line is removed, because a line may be the user's own
 * (recorded-apis decision 40). `want` (the file as parsed with integersAsBigInt) gains each value,
 * for editServiceFile's check that the result is the old file with those values and reads as a
 * service, which also holds the tables to their caps and names.
 * @param file  `apis/<name>.toml`, which a refusal names
 * @param recordedFile  whether the file is a recorded service's
 */
function setValueLines(
  file: string,
  text: string,
  recordedFile: boolean,
  values: KeptValueLines,
  want: Record<string, unknown>,
): { text: string } | { error: string } {
  const edits: { table: "defaults" | "headers"; key: string; value: string | number | boolean }[] =
    [];
  for (const table of ["defaults", "headers"] satisfies ("defaults" | "headers")[]) {
    for (const [key, value] of values[table] ?? []) edits.push({ table, key, value });
  }
  if (!edits.length) return { text };
  const first = edits[0]!.table;
  // Only a keep and the `y` to a diff write these tables, and only a recorded service has them.
  if (!recordedFile)
    return { error: `${file}: [${first}] is not set by a command; change it in the file` };
  const r = setTomlKeys(text, edits, { quotedKeys: true });
  if (!r.ok) {
    const table = edits.find((e) => r.error.message.startsWith(e.table))?.table ?? first;
    return { error: `${file}: [${table}] is not a plain table; change it in the file` };
  }
  for (const { table, key, value } of edits) {
    want[table] = {
      ...(want[table] as Record<string, unknown> | undefined),
      [key]: typeof value === "number" ? BigInt(value) : value,
    };
  }
  return { text: r.text };
}
