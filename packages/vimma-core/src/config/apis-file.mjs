/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * apis.toml, the services an agent may call, beside config.toml (docs/specs/agent-apis.md,
 * behaviours 1 to 4, decisions 2 to 4). It holds only `[api.<name>]` tables. Every value is
 * checked strictly and every error is reported at its line; a file with any error gives no
 * services, so that the host keeps the last good ones in force (behaviour 1).
 *
 * `base` is the one place requests go and the origin a token is bound to, so it is held to one
 * written form: `https://`, an ASCII host that is not local, an optional port and a plain path,
 * nothing the URL parser would rewrite. A file that says what the parser reads is a file in which
 * a look-alike or a disguised address shows as what it is. Pure: the host reads the file.
 */
import { DEFAULT_MAX_CHARS, MAX_MAX_CHARS, MIN_MAX_CHARS } from "../api/api-reply.mjs";
import { pathTemplate } from "../api/openapi-index.mjs";
import { utf8Over } from "./bookmarks-file.mjs";
import { formatPath, locateKeys, parseToml } from "./toml.mjs";

/** @import { ConfigError } from "./config.mjs" */
/** @import { Path } from "./toml.mjs" */

export const APIS_FILE = "apis.toml";
/** 32 services with long lists are well under 64 KiB; the bound keeps the parse small. */
export const MAX_APIS_FILE_BYTES = 256 * 1024;
/** Services one file holds (behaviour 2). */
export const MAX_SERVICES = 32;
/** The longest `base` or `spec`. */
export const MAX_ADDRESS_CHARS = 2048;
/** Strings in one of `only`, `read_ops` and `sites`. */
const MAX_LIST = 100;
const MAX_LIST_ITEM = 200;

/** A service's name (behaviour 2). */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
/** Operation ids as the converter keeps them (openapi-index.mjs, `ID`). */
const OPERATION_ID = /^[\w./:-]{1,100}$/;
/** A header name: an RFC 9110 token. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;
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
]);

/** Keys a service may have, in the order the spec lists them (behaviour 3). */
const KEYS = [
  "spec",
  "base",
  "auth",
  "token_header",
  "only",
  "read_ops",
  "write",
  "max_chars",
  "sites",
  "proposed",
];

/**
 * @typedef {object} ApiService
 * @property {string} name
 * @property {number} line          its table's line, 1-based
 * @property {string} spec          an https address, or a file path as written
 * @property {boolean} specIsUrl
 * @property {string} base          as checkBase writes it: no trailing slash
 * @property {string} origin        `base`'s origin, which a token is bound to
 * @property {"none" | "token"} auth
 * @property {string | null} tokenHeader  null: `Authorization: Bearer`
 * @property {string[]} only
 * @property {string[]} readOps
 * @property {boolean} write
 * @property {number} maxChars
 * @property {string[]} sites       lower-case host names
 * @property {boolean} proposed
 */

/**
 * @typedef {object} ApisFile
 * @property {ApiService[] | null} services  null when the file has errors
 * @property {ConfigError[]} errors          each with `file: "apis.toml"`, in file order
 */

/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
const isTable = (v) =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** `obj[key]` only when it is an own property. @param {Record<string, unknown>} obj @param {string} key */
const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);

/**
 * The 32-bit value of a dotted IPv4 address, or null when `host` is not one.
 * @param {string} host
 */
function ipv4(host) {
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
 * @param {number} a
 */
function localIpv4(a) {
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
 * @param {string} text  without brackets
 */
function ipv6(text) {
  let s = text;
  const v4 = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const a = ipv4(/** @type {string} */ (v4[1]));
    if (a === null) return null;
    s = `${s.slice(0, v4.index)}:${Math.floor(a / 65536).toString(16)}:${(a % 65536).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  /** @param {string} h */
  const groups = (h) => (h === "" ? [] : h.split(":"));
  const head = groups(/** @type {string} */ (halves[0]));
  const rest = halves.length === 2 ? groups(/** @type {string} */ (halves[1])) : [];
  if ([...head, ...rest].some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  const known = head.length + rest.length;
  if (halves.length === 1 ? known !== 8 : known > 7) return null;
  return [...head, ...Array(8 - known).fill("0"), ...rest].map((g) => parseInt(g, 16));
}

/**
 * Whether an IPv6 address is one requests must never reach: unspecified, loopback, link-local
 * and site-local (fe80::/9), unique local (fc00::/7), multicast, the IPv4-compatible range, and
 * an IPv4 address carried inside one (mapped, NAT64 64:ff9b::/96, 6to4 2002::/16) that is local.
 * @param {number[]} g  eight groups
 */
function localIpv6(g) {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, h = 0, i = 0] = g;
  const v4 = (/** @type {number} */ hi, /** @type {number} */ lo) => localIpv4(hi * 65536 + lo);
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0) {
    if (f === 0xffff) return v4(h, i);
    if (f === 0 && e === 0 && d === 0) return true;
    // ::/96 holds the unspecified and loopback addresses and the old IPv4-compatible form.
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
 * @param {string} host
 */
export function isLocalHost(host) {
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
 * `base` checked and in its one form (behaviour 4, decision 4), or why it is refused.
 * @param {unknown} raw
 * @returns {{ ok: true, base: string, origin: string } | { ok: false, message: string }}
 */
export function checkBase(raw) {
  /** @param {string} why */
  const no = (why) => ({
    ok: /** @type {const} */ (false),
    message: `base must be an https:// address ${why}`,
  });
  /** @param {string} host */
  const local = (host) =>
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
  const host = /** @type {string} */ (m[1]).toLowerCase();
  const port = m[2];
  const path = (m[3] ?? "").replace(/\/$/, "");
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) {
    return no("with a port from 1 to 65535");
  }
  // `..;` is `..` to Tomcat and Spring, as openapi-index.mjs's pathTemplate says.
  const dots = (/** @type {string} */ s) => /^\.\.?$/.test(s.split(";")[0] ?? "");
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
  /** @type {URL} */
  let url;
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
 * @param {unknown} raw
 * @returns {{ spec: string, specIsUrl: boolean } | string}  a string is the error
 */
function checkSpec(raw) {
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

/**
 * A list of at most MAX_LIST strings each passing `ok`, or null.
 * @param {unknown} v @param {(s: string) => boolean} ok
 */
function stringList(v, ok) {
  if (!Array.isArray(v) || v.length > MAX_LIST) return null;
  if (!v.every((s) => typeof s === "string" && s.length <= MAX_LIST_ITEM && ok(s))) return null;
  return /** @type {string[]} */ (v);
}

/**
 * Why a path in `only` would silently undo the list, or null (decision 26). `/` alone, after
 * the trailing `/` is dropped, keeps every operation, so the user's other entries limit nothing;
 * a path the converter refuses (an empty, `.` or `..` segment, a space, `?`, `#` or a
 * backslash) is in no index, so it keeps nothing. Both read as a limit and are not one.
 * @param {string} entry
 */
function onlyPathProblem(entry) {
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
 * A service's problems, and the service when it has none.
 * @param {string} name @param {Record<string, unknown>} raw
 * @returns {{ problems: { path: Path, message: string }[],
 *   service: Omit<ApiService, "name" | "line"> | null }}
 */
function readService(name, raw) {
  /** @type {{ path: Path, message: string }[]} */
  const problems = [];
  /** @param {string} key @param {string} message */
  const bad = (key, message) => problems.push({ path: ["api", name, key], message });
  for (const key of Object.keys(raw)) {
    if (!KEYS.includes(key)) {
      bad(key, `unknown key; a service has ${KEYS.slice(0, -1).join(", ")} and ${KEYS.at(-1)}`);
    }
  }

  const rawSpec = own(raw, "spec");
  const spec = rawSpec === undefined ? null : checkSpec(rawSpec);
  if (typeof spec === "string") bad("spec", spec);
  const rawBase = own(raw, "base");
  const base = rawBase === undefined ? null : checkBase(rawBase);
  if (base && !base.ok) bad("base", base.message);

  const auth = own(raw, "auth") ?? "none";
  if (auth !== "none" && auth !== "token") bad("auth", 'auth is "none" or "token"');

  const tokenHeader = own(raw, "token_header");
  if (tokenHeader !== undefined) {
    if (typeof tokenHeader !== "string" || !HEADER_NAME.test(tokenHeader)) {
      bad("token_header", "token_header is a header name, such as X-Api-Key");
    } else if (
      RESERVED_HEADERS.has(tokenHeader.toLowerCase()) ||
      /^(?:proxy-|sec-|x-forwarded-)/i.test(tokenHeader)
    ) {
      bad("token_header", `token_header cannot be ${tokenHeader}: the browser sets it`);
    }
  }

  /** @type {Record<string, string[]>} */
  const lists = {};
  for (const [key, ok, message] of /** @type {const} */ ([
    [
      "only",
      (/** @type {string} */ s) => PRINTABLE.test(s),
      "only is a list of strings (tags, or paths starting with /)",
    ],
    [
      "read_ops",
      (/** @type {string} */ s) => OPERATION_ID.test(s),
      "read_ops is a list of operation ids",
    ],
    [
      "sites",
      (/** @type {string} */ s) =>
        s.length <= 253 &&
        s
          .replace(/\.$/, "")
          .split(".")
          .every((l) => LABEL.test(l)),
      "sites is a list of host names in lower case, such as github.com",
    ],
  ])) {
    const v = own(raw, key);
    if (v === undefined) {
      lists[key] = [];
      continue;
    }
    const list = stringList(v, ok);
    if (list) lists[key] = list;
    else bad(key, `${message} (at most ${MAX_LIST})`);
  }
  for (const entry of lists.only ?? []) {
    const message = onlyPathProblem(entry);
    if (message) bad("only", message);
  }

  for (const key of ["write", "proposed"]) {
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

  if (rawSpec === undefined) {
    problems.push({
      path: ["api", name],
      message: "spec is required: the address or file of the service's OpenAPI description",
    });
  }
  if (rawBase === undefined) {
    problems.push({
      path: ["api", name],
      message: "base is required: the https address requests go to",
    });
  }
  if (problems.length || !spec || typeof spec === "string" || !base?.ok) {
    return { problems, service: null };
  }
  return {
    problems,
    service: {
      spec: spec.spec,
      specIsUrl: spec.specIsUrl,
      base: base.base,
      origin: base.origin,
      auth: /** @type {"none" | "token"} */ (auth),
      tokenHeader: /** @type {string | undefined} */ (tokenHeader) ?? null,
      only: lists.only ?? [],
      readOps: lists.read_ops ?? [],
      write: own(raw, "write") !== false,
      maxChars: rawMax === undefined ? DEFAULT_MAX_CHARS : Number(rawMax),
      sites: lists.sites ?? [],
      proposed: own(raw, "proposed") === true,
    },
  };
}

/**
 * apis.toml's text (behaviours 1 to 4).
 * @param {string} text
 * @returns {ApisFile}
 */
export function parseApisFile(text) {
  /** @param {ConfigError[]} errors @returns {ApisFile} */
  const failed = (errors) => ({ services: null, errors });
  if (utf8Over(text, MAX_APIS_FILE_BYTES)) {
    return failed([{ file: APIS_FILE, path: "", message: "larger than 256 KiB; not read" }]);
  }
  const parsed = parseToml(text, { integersAsBigInt: true });
  if (!parsed.ok) return failed([{ file: APIS_FILE, path: "", ...parsed.error }]);
  const raw = parsed.value;
  /** @type {{ path: Path, message: string }[]} */
  const problems = [];
  for (const key of Object.keys(raw)) {
    if (key !== "api" || !isTable(raw[key])) {
      problems.push({ path: [key], message: "apis.toml holds only [api.<name>] tables" });
    }
  }
  const api = isTable(own(raw, "api")) ? /** @type {Record<string, unknown>} */ (raw.api) : {};
  /** @type {{ name: string, service: Omit<ApiService, "name" | "line"> }[]} */
  const found = [];
  for (const [i, name] of Object.keys(api).entries()) {
    const entry = api[name];
    if (i >= MAX_SERVICES) {
      problems.push({
        path: ["api", name],
        message: `more than ${MAX_SERVICES} services; this one is not read`,
      });
      continue;
    }
    if (!NAME.test(name)) {
      problems.push({
        path: ["api", name],
        message: "a service's name is 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
      });
      continue;
    }
    if (!isTable(entry)) {
      problems.push({
        path: ["api", name],
        message: `a service is a table: [api.${name}] with spec and base`,
      });
      continue;
    }
    const r = readService(name, entry);
    problems.push(...r.problems);
    if (r.service) found.push({ name, service: r.service });
  }
  const lineOf = locateKeys(text);
  if (problems.length) {
    return failed(
      problems
        .map(({ path, message }) => {
          const line = lineOf(path);
          return {
            file: APIS_FILE,
            ...(line === undefined ? {} : { line }),
            path: formatPath(path),
            message,
          };
        })
        .sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity)),
    );
  }
  return {
    services: found.map(({ name, service }) => ({
      name,
      line: lineOf(["api", name]) ?? 0,
      ...service,
    })),
    errors: [],
  };
}
