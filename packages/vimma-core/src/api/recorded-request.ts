/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The request of a recorded operation (docs/specs/recorded-apis.md, behaviour 23; security
 * RA9). The host sends it with the cookies of the agent workspace's container, that is with the
 * user's session on the site, so where it may go is decided here, from the recorded description
 * and never from the agent:
 * - only to `https://<host>` for the operation's recorded host, which must be one of the
 *   service's site's own hosts, and so must the host of the page it was recorded from, which the
 *   host makes the request's Origin and Referer from;
 * - built by `buildRequest` with that address as `base`, so a path argument is one encoded
 *   segment and the address is confined exactly as a published service's is; a GraphQL call is
 *   built through it too, as a fixed operation whose only parameters are Vimma's;
 * - with a body of the recorded kind (a JSON object, or a list of 1 to MAX_LIST_ELEMENTS
 *   objects, sent as application/json or text/plain as recorded, or a form of plain values;
 *   GraphQL: variables) whose top-level names, each element's for a list, are among the
 *   recorded ones;
 * - with no path argument that names another operation's literal segment at its place, and, for
 *   a method other than GET and HEAD, none that holds an order or payment word, because a segment
 *   recorded as a parameter takes any value the agent passes and may hold the action; and for a
 *   read, none that makes a path a recording would leave out (decision 59);
 * - with the service's kept values (behaviour 61): a `[headers]` value only with an operation
 *   whose shape names that header and does not derive it, a `[defaults]` value only in a query
 *   parameter, a JSON object body's top-level field or a GraphQL variable of its name that the
 *   agent left out, never into a list body (decision 53) and never one named for a search's
 *   words (decision 51); so they go only where this request goes;
 * - and the result is checked once more: `https:`, no user name or port, the recorded host.
 *
 * The index is recordedIndex's, which the host builds in memory, but each entry used is checked
 * again as if it were tampered with: a host outside the site, a path that steps out, a malformed
 * GraphQL shape, all refuse the call.
 */

import { wrapUntrusted } from "../agent/agent.ts";
import { ApiRequestError, PLAIN_JSON, buildRequest } from "./api-request.ts";
import {
  browserSetsHeader,
  isCredentialHeader,
  isHeaderName,
  isHeaderValue,
  MAX_DEFAULTS,
  MAX_HEADERS,
} from "../config/apis-file.ts";
import { DEFAULT_NAME, METHOD_OVERRIDE, searchName, withoutInvisible } from "./api-words.ts";
import { graphqlSendable, isCheckoutBasket } from "./recorded-index.ts";
import { keptBodyType, keptMediaType } from "./recorded-constants.ts";
import { STORAGE_KEY, hashByGet, isOwnHost, siteProblem } from "./recorded-description.ts";
import { readPathRefusal, readsAsPaying } from "./recorded-shape.ts";
import { changeText } from "./api-allowance.ts";

import type { ApiRequest } from "./api-request.ts";
import type { ApiIndex, Operation, Param } from "./openapi-index.ts";
import type { ApiService } from "../config/apis-file.ts";
import type { DerivedParam, DerivedValue, StorageSource } from "./recorded-description.ts";
import type { GraphqlShape } from "./recorded-description.ts";
import type { RecordedCall } from "./recorded-index.ts";

/**
 * A host as a recorded description holds one: lower-case ASCII labels, at least two, no port,
 * user name, trailing dot or anything a URL parser would read as the end of the host.
 */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A GraphQL operation's name and persisted-query hash, as recorded-description.ts keeps them. */
const GRAPHQL_NAME = /^[A-Za-z_]\w{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const GRAPHQL_TYPES = ["query", "mutation", "subscription", "unknown"];
/** Methods that are never a read (openapi-index.ts's isRead). */
const NEVER_READ = ["DELETE", "PUT", "PATCH"];
/** One name of a derived value's field path: FIELD_NAME without its dots. */
const FIELD_PART = /^[A-Za-z_$][\w$-]{0,63}$/;
/** A name shown back in an error: printable ASCII, short. */
const SHOWN = /^[\x21-\x7e]{1,64}$/;
/**
 * The most elements a list body sends (decision 53): its write's question shows each field of
 * every one (api-agent.ts WRITE_FIELDS), so more could not be shown.
 */
export const MAX_LIST_ELEMENTS = 32;
/** Names listed in an error before "+N more". */
const LISTED = 20;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const fail = (message: string): never => {
  throw new ApiRequestError(message);
};

/**
 * Names the recording holds, after `lead`, inside the untrusted-content delimiters: they come
 * from the site's traffic (security M90).
 */
const recordedNames = (lead: string, names: readonly string[]) =>
  `${lead}:\n` +
  wrapUntrusted(
    names.slice(0, LISTED).join(", ") +
      (names.length > LISTED ? `, +${names.length - LISTED} more` : ""),
  );

const ownHost = (site: string, host: unknown) => isHostName(host) && isOwnHost(site, host);
/**
 * A host name: HOST, and not an IPv4 address, whose last label is all digits (WHATWG URL reads
 * `1.2.3.4` and `0x7f.1` as addresses).
 */
const isHostName = (host: unknown): host is string =>
  typeof host === "string" && HOST.test(host) && !/(?:^|\.)(?:\d+|0x[0-9a-f]*)$/.test(host);

/**
 * The GraphQL shape of a recorded entry, checked, or a refusal.
 */
function graphqlOf(rec: RecordedCall, op: Operation, unusable: () => never) {
  const g = rec.graphql;
  if (!isObj(g)) return unusable();
  const { name, type, hash, document, transport } = g;
  if (typeof name !== "string" || !GRAPHQL_NAME.test(name)) unusable();
  if (typeof type !== "string" || !GRAPHQL_TYPES.includes(type)) unusable();
  if (hash !== null && (typeof hash !== "string" || !HASH.test(hash))) unusable();
  // Stryker disable next-line CallExpression: graphqlSendable below refuses such a document too
  if (document !== null && typeof document !== "string") unusable();
  // Stryker disable next-line CallExpression: graphqlSendable below refuses neither, too
  if (hash === null && document === null) unusable();
  if (transport !== "post" && transport !== "get") unusable();
  if (op.method !== (transport === "post" ? "POST" : "GET")) unusable();
  // Its query, by GET, is Vimma's to build.
  if (op.params.some((p) => p.in !== "path")) unusable();
  if (!graphqlSendable(g as GraphqlShape)) unusable();
  // Only `read_ops` makes a write a read, and never a mutation, a subscription or an operation
  // of unknown type; one of unknown type is a read only as a hash sent by GET (behaviour 67).
  if (rec.read && (type === "mutation" || type === "subscription")) unusable();
  if (rec.read && type === "unknown" && !hashByGet(op.method, g as GraphqlShape)) {
    unusable();
  }
  return g;
}

/**
 * The derived values of an entry (behaviour 27), checked and copied: each header one the page's
 * script may set and not a credential the browser or the session carries, each source a cookie
 * name, or a field of at most three names in the reply of a read of the same index.
 */
function derivedOf(
  list: unknown[],
  index: ApiIndex,
  unusable: () => never,
): readonly DerivedValue[] {
  return Object.freeze(
    list.map((d) => {
      if (!isObj(d) || !isObj(d.from)) return unusable();
      const { header, from } = d;
      if (!isHeaderName(header) || browserSetsHeader(header)) unusable();
      if (/^(?:authorization|cookie|cookie2|host|origin|referer)$/i.test(header)) unusable();
      const keys = Object.keys(from).sort().join(",");
      if (keys === "cookie") {
        // A cookie without a name is named "" (behaviour 27).
        if (from.cookie !== "" && !isHeaderName(from.cookie)) unusable();
        return Object.freeze({ header, from: Object.freeze({ cookie: from.cookie }) });
      }
      if (keys !== "field,operation") return unusable();
      const { operation, field } = from;
      const source = index.operations.find((o) => o.id === operation);
      if (!source?.recorded?.read) unusable();
      if (typeof field !== "string") return unusable();
      const names = field.split(".");
      if (names.length > 3 || !names.every((n) => FIELD_PART.test(n))) unusable();
      return Object.freeze({
        header,
        from: Object.freeze({ operation: operation as string, field }),
      });
    }),
  );
}

/** What the address an agent is told holds in place of a value Vimma filled in (behaviour 61). */
const FILLED = "[recorded]";
/** What it holds in place of a query value Vimma fetched for the call (behaviour 63). */
const FETCHED = "[fetched]";

/**
 * A page storage source of a derived parameter (behaviour 71), checked and copied: a key
 * STORAGE_KEY allows, one of the site's own hosts, and a field of one to three names or none.
 */
function storageSourceOf(
  from: Record<string, unknown>,
  site: string,
  unusable: () => never,
): Readonly<StorageSource> {
  const keys = Object.keys(from).sort().join(",");
  if (keys !== "host,storage" && keys !== "field,host,storage") return unusable();
  const { storage, host, field } = from;
  if (typeof storage !== "string" || !STORAGE_KEY.test(storage)) return unusable();
  if (typeof host !== "string" || !HOST.test(host) || !ownHost(site, host)) return unusable();
  if (field === undefined) return Object.freeze({ storage, host });
  if (typeof field !== "string") return unusable();
  if (!field.split(".").every((n) => FIELD_PART.test(n)) || field.split(".").length > 3) {
    return unusable();
  }
  return Object.freeze({ storage, host, field });
}

/**
 * The derived parameters of an entry (behaviour 63), checked and copied: each a path parameter,
 * a query parameter or a top-level field of the JSON or form body of the operation itself, named
 * once, each source as a derived header's (derivedOf) or an entry of the page storage of one of
 * the site's own hosts (behaviour 71). A GraphQL operation has none.
 */
function derivedParamsOf(
  list: unknown,
  op: Operation,
  rec: RecordedCall,
  index: ApiIndex,
  site: string,
  unusable: () => never,
): readonly DerivedParam[] {
  if (list === undefined) return Object.freeze([]);
  if (!Array.isArray(list) || rec.graphql !== undefined) return unusable();
  const seen = new Set();
  return Object.freeze(
    list.map((d) => {
      if (!isObj(d) || !isObj(d.from)) return unusable();
      const { in: place, name } = d;
      if (typeof name !== "string" || seen.has(`${place} ${name}`)) return unusable();
      seen.add(`${place} ${name}`);
      const holds =
        place === "path" || place === "query"
          ? op.params.some((p) => p.in === place && p.name === name)
          : place === "body" &&
            (op.body?.media === "json" || op.body?.media === "form") &&
            rec.bodyFields.includes(name);
      if (!holds) unusable();
      if (Object.hasOwn(d.from, "storage")) {
        const from = storageSourceOf(d.from, site, unusable);
        return Object.freeze({ in: place as DerivedParam["in"], name, from });
      }
      // The source is held to a derived header's rules, under a stand-in header's name.
      const [checked] = derivedOf([{ header: "X-Derived", from: d.from }], index, unusable);
      const { from } = checked!;
      return Object.freeze({ in: place as DerivedParam["in"], name, from });
    }),
  );
}

/**
 * A request's derived parameters that the agent's arguments leave out (behaviour 63): what Vimma
 * fetches for the call under a grant, and what a call without one must pass.
 */
const leftOut = (params: readonly DerivedParam[], args: unknown, body: unknown) =>
  params.filter((d) =>
    d.in === "body"
      ? !(isObj(body) && Object.hasOwn(body, d.name))
      : !(isObj(args) && Object.hasOwn(args, d.name)),
  );

/** A service's kept values as keptOf checks them. */
type KeptValues = {
  headers: [string, string][];
  defaults: [string, string | number | boolean][];
};

/**
 * The service's kept values, checked again as the file's reader checks them (recorded-apis
 * behaviour 59), since they go beside the container's cookies: each `[headers]` name a page may
 * set and not a credential's, with 1 to 256 printable ASCII characters; each `[defaults]` name
 * one a request can carry and neither a credential's nor another method's, with such a string,
 * a whole number or a boolean; at most MAX_HEADERS and MAX_DEFAULTS names, none twice (a header's
 * in any case). A table that breaks one refuses the call, naming no value.
 */
function keptOf(headers: unknown, defaults: unknown, unusable: () => never): KeptValues {
  const pairs = (table: unknown) => {
    if (table === undefined) return [];
    if (!Array.isArray(table)) return unusable();
    return table.map((p) => (Array.isArray(p) && p.length === 2 ? p : unusable()));
  };
  const h = pairs(headers).map(([name, value]): [string, string] => {
    if (!isHeaderName(name) || browserSetsHeader(name) || isCredentialHeader(name)) unusable();
    if (/^(?:authorization|cookie2?|host|origin|referer)$/i.test(name)) unusable();
    // Stryker disable next-line StringLiteral: isHeaderValue refuses empty text already
    if (!isHeaderValue(value) || value === "") unusable();
    return [name, value];
  });
  const d = pairs(defaults).map(([name, value]): [string, string | number | boolean] => {
    if (typeof name !== "string" || !DEFAULT_NAME.test(name)) unusable();
    if (isCredentialHeader(name) || METHOD_OVERRIDE.test(name)) unusable();
    const plain =
      typeof value === "boolean" ||
      Number.isSafeInteger(value) ||
      // Stryker disable next-line StringLiteral: isHeaderValue refuses empty text already
      (isHeaderValue(value) && value !== "");
    if (!plain) unusable();
    return [name, value];
  });
  if (h.length > MAX_HEADERS || d.length > MAX_DEFAULTS) unusable();
  // Stryker disable next-line MethodExpression: header names are ASCII, so either case finds a pair
  if (new Set(h.map(([name]) => name.toLowerCase())).size !== h.length) unusable();
  if (new Set(d.map(([name]) => name)).size !== d.length) unusable();
  // Decision 51: a search's words are the agent's own, so a line of them is read and never sent,
  // and a call that leaves them out searches for nothing rather than for an old word.
  return { headers: h, defaults: d.filter(([name]) => !searchName(name)) };
}

/**
 * `object` with `name` set to `value` as an own property, a copy: `__proto__` is a name a page
 * may send, and an assignment would set the prototype instead.
 */
const withField = (object: Record<string, unknown>, name: string, value: unknown) =>
  Object.fromEntries([...Object.entries(object), [name, value]]);

/** Where the values Vimma fetched for a call sit in its address. */
type FetchedPlaces = { query: readonly string[]; path: ReadonlyMap<number, string> };

/**
 * The address an agent is told (behaviour 61, addressForAgent): `url` with the value of each
 * query parameter in `filled` read as FILLED, and a GraphQL query's `variables` as `variables`;
 * and each value Vimma fetched for the call (behaviour 63) named without it: a query value as
 * FETCHED, a path segment as its `{pN}`.
 * @param variables  the variables, each filled one as FILLED; null when no variable was filled in
 *   the address
 * @param fetched  the fetched query names, and the fetched path parameters by their segment's
 *   index
 */
function agentAddress(
  url: string,
  filled: readonly string[],
  variables: Record<string, unknown> | null,
  // Stryker disable next-line ObjectLiteral,ArrayDeclaration: every caller passes `fetched`
  fetched: FetchedPlaces = { query: [], path: new Map() },
) {
  // Behaviour 63: a fetched path parameter is named by its `{pN}`.
  if (fetched.path.size) {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/");
    for (const [i, name] of fetched.path) if (i < segments.length) segments[i] = `{${name}}`;
    url = `${parsed.origin}${segments.join("/")}${parsed.search}`;
  }
  const at = url.indexOf("?");
  if (at < 0) return url;
  const pairs = url
    .slice(at + 1)
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      const raw = eq < 0 ? pair : pair.slice(0, eq);
      let name;
      try {
        name = decodeURIComponent(raw);
      } /* Stryker disable next-line BlockStatement: without the return no name matches undefined, so the pair is returned as it is */ catch {
        return pair;
      }
      if (filled.includes(name)) return `${raw}=${FILLED}`;
      if (fetched.query.includes(name)) return `${raw}=${FETCHED}`;
      if (variables && name === "variables") {
        return `${raw}=${encodeURIComponent(JSON.stringify(variables))}`;
      }
      return pair;
    });
  return `${url.slice(0, at + 1)}${pairs.join("&")}`;
}

/**
 * The tool error of a call that leaves a derived parameter out without a grant (recorded-apis
 * behaviour 63): Vimma fetches a value before the call's question only for an agent the user
 * allowed, since the read would otherwise be a request nobody allowed (M1).
 * @param request  built with `recorded.pending`
 */
export function pendingRefusal(request: Readonly<ApiRequest>) {
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: only for a pending request
  const names = (request.recorded?.pending ?? []).map((d) => d.name);
  const list =
    names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : `${names[0]}`;
  return (
    `${request.operation} needs ${list}, which Vimma fetches from the site only for an agent ` +
    "the user allowed with a grant: pass " +
    `${names.length > 1 ? "them" : "it"}, or use the site's pages; nothing was sent`
  );
}

/** Methods that are reads by method: their path arguments are read as the path they make. */
const READ_METHODS = ["GET", "HEAD"];

/**
 * A path argument as a server may read it: as given, and decoded once and twice, since the
 * recorder decodes a segment twice too and some servers decode again.
 */
function valueForms(text: string): string[] {
  const forms = [text];
  for (let i = 0; i < 2; i++) {
    const last = forms.at(-1)!;
    try {
      const next = decodeURIComponent(last);
      if (next === last) break;
      forms.push(next);
    } /* Stryker disable next-line BlockStatement: without the break the same text fails to decode again until the loop ends */ catch {
      break;
    }
  }
  return forms;
}

/**
 * Text in both case folds, as a server that folds it to either case reads it: NFKC, without
 * control and format characters, in lower case and in upper case. A letter whose full lower case
 * is not its simple one is taken in its simple mapping first. The word checks fold each to lower
 * case again (wordsOf), as their lists are, so a letter that only upper case makes ASCII is read.
 */
function caseFolds(text: string): [string, string] {
  // Every control character goes, white space too: a path segment holds none.
  const plain = withoutInvisible(text.normalize("NFKC"))
    .replace(/\p{Cc}/gu, "")
    .replace(/\u0130/g, "I");
  // Equivalent once the simple mapping is taken: every letter whose lower case is one a word
  // list holds upper-cases to a letter that lower-cases back to it, so the upper-case fold alone
  // reads the same words; the lower-case fold is the form a recording and most servers use.
  // Stryker disable next-line MethodExpression: see above
  return [plain.toLowerCase(), plain.toUpperCase()];
}

/**
 * A segment as a server routes it: without a `;` matrix part, without a final `.ext` (Rails and
 * Shopify route `/cart/add.js` as `/cart/add`), without spaces around it or trailing slashes or
 * dots, in both case folds (caseFolds).
 */
function routedAs(segment: string) {
  // NFKC, as a server may fold `ａｄｄ` to `add`; IIS trims trailing dots and spaces, so the
  // trims and the extension's removal repeat until nothing changes (`add.js.` is `add`).
  // Control and format characters too: a server that reads the path as a C string cuts it at a
  // NUL, and a zero-width character is invisible in a question.
  let s = (
    segment
      .normalize("NFKC")
      .replace(/[\p{Cc}\p{Cf}]/gu, "")
      .split(";")[0] ?? ""
  ).trim();
  // Stryker disable next-line StringLiteral: a segment equal to it ends in "!", no trim
  for (let last = ""; last !== s;) {
    last = s;
    s = s.replace(/[.\s/\\]+$/, "").replace(/\.[A-Za-z0-9]{1,8}$/, "");
  }
  return caseFolds(s);
}

/**
 * Refuses a path argument that could turn the operation into another (behaviour 23, RA9): one
 * equal, without regard to case and as a server routes it (routedAs, valueForms), to a literal
 * segment that another operation of the index has
 * at that place for the same method and host (the whole index, not only `only`, since a recording
 * is nobody's approval), and, for a method other than GET or HEAD or a basket under checkout
 * (behaviour 65), one holding a word or phrase of behaviour 8, whatever the operation's label,
 * since `read_ops` is the user's word on what an operation does and not on what an agent's value
 * makes of it.
 * @param service  its name, for the error
 */
function checkPathArgs(
  service: string,
  op: Operation,
  host: string,
  index: ApiIndex,
  args: Record<string, unknown>,
) {
  const segments = op.path.split("/");
  // A REST operation the index does not call a read is checked as a write whatever its method
  // (a basket under checkout, a GET recorded as a write), so that its arguments cannot name an
  // order.
  const write =
    !READ_METHODS.includes(op.method) ||
    !isObj(op.recorded) ||
    op.recorded.read !== true ||
    isCheckoutBasket(op.path);
  /** Each segment's forms as sent, a literal's alone. */
  // Stryker disable next-line ArrayDeclaration: a stand-in lands at place 0, the empty text before
  // the path's first slash; its one letter there makes no word of behaviour 8 or 65, and no
  // phrase starts with one
  const sent: string[][] = [];
  for (const [place, segment] of segments.entries()) {
    const m = /^\{([^{}]*)\}$/.exec(segment);
    if (!m) continue;
    const name = m[1]!;
    const value = args[name];
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      continue;
    }
    const forms = valueForms(String(value));
    sent[place] = forms;
    // Each form as sent, so that `placeOrder` splits into its words, and in both case folds.
    const read = forms.flatMap((f) => [f, ...caseFolds(f)]);
    if (write && read.some((f) => readsAsPaying(f))) {
      // Behaviour 68: a write the user labelled a read is a search sent by POST, so the agent
      // is sent to the site's own search.
      const labelled = isObj(op.recorded) && op.recorded.read === true;
      fail(
        `${name} holds an order or payment word, which a recorded ${op.method} never sends in its ` +
          `path; nothing was sent. ${labelled ? "Search on" : "Use"} the site's pages`,
      );
    }
    // Behaviour 68: a POST the user kept as a read runs unasked, so the agent's argument may not
    // name the change its template was picked for not naming.
    if (
      write &&
      isObj(op.recorded) &&
      op.recorded.read === true &&
      read.some((f) => changeText(f))
    ) {
      fail(
        `${name} names a change, which a search kept as a read never sends in its path; ` +
          "nothing was sent. Search on the site's pages",
      );
    }
    const routed = new Set(forms.flatMap(routedAs));
    const named = index.operations.some((other) => {
      if (other === op || other.id === op.id || other.method !== op.method) return false;
      if (!isObj(other.recorded) || other.recorded.host !== host) return false;
      const literal = other.path.split("/")[place];
      return (
        literal !== undefined &&
        !/[{}]/.test(literal) &&
        routedAs(literal).some((r) => routed.has(r))
      );
    });
    if (named) {
      fail(
        `${name} is a segment of another operation of ${service} at that place, so the call ` +
          "would be that operation; nothing was sent. Call that operation instead",
      );
    }
  }
  if (write) return;
  // A read's arguments may not make the path one a recording leaves out where the template was
  // not (behaviour 65, decision 59): read as sent, and as a server that decodes it once or
  // twice more reads it.
  // Each depth a server may decode to (the once-decoded form is what a recording reads), each
  // also as a server that folds case, to either case, and drops invisible characters routes it
  // (`OrDers`).
  const whys = [0, 1, 2].flatMap((depth) =>
    [0, 1, 2].map((fold) =>
      readPathRefusal(
        segments.map((seg, i) => {
          const forms = sent[i];
          if (!forms) return seg;
          const f = forms[Math.min(depth, forms.length - 1)]!;
          return [f, ...caseFolds(f)][fold]!;
        }),
      ),
    ),
  );
  // A basket's reason first: `checkout%2Fcart` reads as one only once decoded.
  const why = whys.find((w) => w === "basket") ?? whys.find((w) => w !== null) ?? null;
  if (why) {
    fail(
      why === "basket"
        ? "the path arguments make a basket under checkout, which a read never sends; " +
            "nothing was sent. Use the site's pages"
        : why === "card"
          ? "the path arguments make the path one of saved payment cards, which a read never " +
            "sends; nothing was sent. Use the site's pages"
          : "the path arguments make the path one of orders or payment, which a read never " +
            "sends; nothing was sent. Use the site's pages",
    );
  }
}

/**
 * Whether a path template names its parameters as the description's reader requires
 * (recorded-description.ts checkPath): each one a whole segment `{pN}`, numbered from 1 in order.
 * checkPathArgs reads a parameter only in a segment of that shape, while buildRequest fills one
 * anywhere in a segment, so an index entry of another shape is not built (RA9).
 */
function wellFormedPath(path: string) {
  let n = 0;
  return path.split("/").every((segment) => {
    if (!/[{}]/.test(segment)) return true;
    n += 1;
    return segment === `{p${n}}`;
  });
}

/** A recorded service as buildRecordedRequest reads it. */
type RecordedService = Pick<ApiService, "name" | "only" | "write"> & {
  site: string;
} & Partial<Pick<ApiService, "headers" | "defaults">>;

/** What an agent's call passes buildRecordedRequest. */
type RecordedInput = { args?: unknown; body?: unknown; fetched?: ReadonlyMap<string, string> };

/** A derived parameter with the value Vimma fetched for it. */
type FetchedParam = {
  in: DerivedParam["in"];
  name: string;
  from: DerivedParam["from"];
  value: string;
};

/**
 * A recorded operation's request (behaviour 23). Same errors and same frozen result as
 * buildRequest, which it calls with `base: "https://" + recorded.host`.
 * @param service  source "recorded"; `headers` and `defaults`: the values its file keeps, or its
 *   try holds (behaviour 61)
 * @param index  recordedIndex's, whole; `only` is applied here
 * @param input  for GraphQL, `body` is the variables; `fetched`: the values Vimma fetched for the
 *   derived parameters the agent left out, keyed `<in> <name>` (derivedParamValues, behaviour 63).
 *   A derived parameter left out and not fetched makes the request pending (`recorded.pending`):
 *   it is built for the checks of step 1 of behaviour 24, with a stand-in, and never sent
 * @throws {ApiRequestError}
 */
export function buildRecordedRequest(
  service: RecordedService,
  index: ApiIndex,
  operationId: unknown,
  { args, body, fetched }: RecordedInput = {},
): Readonly<ApiRequest> {
  const shownId = typeof operationId === "string" && SHOWN.test(operationId) ? operationId : "";
  // A recording holds every operation seen, sign-out and deletes included, so only the ids in
  // the service file's `only` are callable: never all of them for an empty `only`, nor a path
  // prefix as selectOperations reads an entry starting with `/`.
  // Stryker disable next-line ArrayDeclaration: an operation id is never the stand-in text
  const only = Array.isArray(service.only) ? service.only : [];
  const op = only.includes(operationId as string)
    ? index.operations.find((o) => o.id === operationId)
    : undefined;
  if (!op) {
    return fail(
      `${service.name} has no operation "${shownId}": search with vimma_api_find, or use the ` +
        "service's pages",
    );
  }
  const unusable = () =>
    fail(
      `the index entry of ${op.id} is not usable; nothing was sent. Tell the user to record ` +
        `${service.name} again`,
    );
  const rec = op.recorded;
  if (!isObj(rec) || !Array.isArray(rec.bodyFields) || !Array.isArray(rec.derived)) {
    return unusable();
  }
  if (typeof op.path !== "string" || !wellFormedPath(op.path)) return unusable();
  if (rec.accept !== undefined && keptMediaType(rec.accept, { list: true }) !== rec.accept) {
    return unusable();
  }
  // Behaviour 56: the body's kept type, held to the format the entry sends, as the description's
  // reader holds it (recorded-description.ts bodyFormat).
  const format =
    rec.graphql !== undefined
      ? isObj(rec.graphql) && rec.graphql.transport === "post"
        ? "json"
        : null
      : op.body?.media === "json"
        ? op.body.contentType === PLAIN_JSON
          ? "text"
          : "json"
        : op.body?.media === "form"
          ? // Stryker disable next-line StringLiteral: keptBodyType reads "" as form too
            "form"
          : null;
  if (
    rec.contentType !== undefined &&
    (format === null ||
      typeof rec.contentType !== "string" ||
      keptBodyType(rec.contentType, format) !== rec.contentType)
  ) {
    return unusable();
  }
  if (rec.callable !== true) {
    fail(
      `${op.id} cannot be called: Vimma recorded too little of it to send it again; use the ` +
        "site's pages",
    );
  }
  const site = service.site;
  if (!isHostName(site) || siteProblem(site) !== null) {
    return fail(`the site of ${service.name} is not usable; nothing was sent`);
  }
  if (!ownHost(site, rec.host) || !ownHost(site, rec.from)) {
    return fail(`${op.id} names a host that is not one of ${site}'s own hosts; nothing was sent`);
  }
  const host = rec.host as string;
  if (rec.read && NEVER_READ.includes(op.method)) unusable();
  // A GET or HEAD sends no body (readDescription refuses one too).
  const bodyless = op.method === "GET" || op.method === "HEAD";
  if (bodyless && op.body !== null && rec.graphql === undefined) unusable();
  const derived = derivedOf(rec.derived, index, unusable);
  const derivedParams = derivedParamsOf(rec.derivedParams, op, rec, index, site, unusable);
  if (rec.headers !== undefined) {
    if (!Array.isArray(rec.headers) || !rec.headers.every(isHeaderName)) unusable();
  }
  const kept = keptOf(service.headers, service.defaults, () =>
    fail(
      `a kept value of ${service.name} is not usable; nothing was sent. Tell the user to check ` +
        "the [headers] and [defaults] of its file",
    ),
  );
  // Decision 58: whether the agent chose a value of the call, before Vimma fills in its own (a
  // fetched derived value, a kept default), so that a 4xx to it is read as a refused argument.
  // An empty list sends no query parameter (buildRequest), so it is no value.
  const agentArgs =
    (isObj(args) &&
      Object.values(args).some((v) => v !== undefined && !(Array.isArray(v) && v.length === 0))) ||
    (isObj(body) && Object.keys(body).length > 0) ||
    (Array.isArray(body) && body.length > 0);
  // Behaviour 63: a derived parameter the agent left out takes the value Vimma fetched for it,
  // which is then checked as the agent's own argument is; one not fetched is pending.
  // Arguments or a body that are no object are refused below, as they are without one.
  const shaped =
    (args === undefined || args === null || isObj(args)) &&
    (body === undefined || body === null || isObj(body));
  const missing = shaped ? leftOut(derivedParams, args, body) : [];
  const filledIn: FetchedParam[] = [];
  const pending: DerivedParam[] = [];
  for (const d of missing) {
    const value = fetched?.get(`${d.in} ${d.name}`);
    if (typeof value !== "string") {
      pending.push(d);
      continue;
    }
    filledIn.push({ ...d, value });
    if (d.in === "body") body = withField(isObj(body) ? body : {}, d.name, value);
    else args = withField(isObj(args) ? args : {}, d.name, value);
  }
  if (isObj(args)) checkPathArgs(service.name, op, host, index, args);
  // A pending path parameter's stand-in, after the checks: such a request is never sent
  // (ApiHost's recordedRefusal), and the stand-in names the parameter as the agent sees it.
  for (const d of pending) {
    if (d.in === "path") args = withField(isObj(args) ? args : {}, d.name, `{${d.name}}`);
  }

  // Decision 53: a body recorded as a JSON list is sent as one, of 1 to MAX_LIST_ELEMENTS
  // objects, each held to the recorded names as an object body is; the question shows each.
  const list = op.body?.list === true;
  // Stryker disable next-line OptionalChaining: `list` is true only when op.body is an object
  if (list && (op.body?.media !== "json" || rec.graphql !== undefined)) unusable();
  if (body !== undefined && body !== null) {
    let elements: Record<string, unknown>[];
    if (list) {
      if (
        !Array.isArray(body) ||
        body.length < 1 ||
        body.length > MAX_LIST_ELEMENTS ||
        !body.every(isObj)
      ) {
        return fail(
          `body is a list of 1 to ${MAX_LIST_ELEMENTS} objects for ${op.id}, as the site's ` +
            "page sends it",
        );
      }
      elements = body;
    } else {
      if (!isObj(body)) return fail("body is an object");
      elements = [body];
    }
    for (const [i, element] of elements.entries()) {
      const extra = Object.keys(element).find((k) => !rec.bodyFields.includes(k));
      if (extra === undefined) continue;
      const at = list ? `body[${i}]` : "body";
      const who = SHOWN.test(extra) ? `${at}.${extra}` : list ? `a field of ${at}` : "a body field";
      fail(
        rec.bodyFields.length
          ? recordedNames(
              `${who} is not a field Vimma recorded for ${op.id}; its fields, as recorded`,
              rec.bodyFields,
            )
          : `${who} is not a field Vimma recorded for ${op.id}; it has none`,
      );
    }
    // A form's value that is an object or a list would be sent as names the page never sent.
    if (op.body?.media === "form") {
      for (const [k, v] of Object.entries(body)) {
        if (v === null || typeof v === "object") {
          fail(
            `${SHOWN.test(k) ? `body.${k}` : "a body field"} is a string, a number or a boolean in a form`,
          );
        }
      }
    }
  }

  // Behaviour 61: a kept header goes with an operation whose shape names it, in any case, unless
  // the description derives it, whose value is fetched for the call instead (behaviour 27).
  // Stryker disable next-line ArrayDeclaration: a stand-in text is no header name, so names none
  const named = new Set((rec.headers ?? []).map((h) => h.toLowerCase()));
  const derivedNames = new Set(derived.map((d) => d.header.toLowerCase()));
  const keptHeaders = kept.headers.filter(
    ([name]) => named.has(name.toLowerCase()) && !derivedNames.has(name.toLowerCase()),
  );
  // Behaviour 61: a kept default fills a parameter of its name, as it is written, that the
  // agent left out: a query parameter as its text, a JSON body's top-level field or a GraphQL
  // variable with its own JSON type. Never a path segment or a form's field, whose values a
  // recording does not keep (behaviour 58).
  const graphqlNames = rec.graphql !== undefined;
  // A list body has no top-level field for a default (decision 53).
  const jsonBody = graphqlNames || (op.body?.media === "json" && !list);
  let filledArgs: unknown = args;
  let filledBody: unknown = body;
  /** Query parameters filled in. */
  const filledQuery: string[] = [];
  /** Body fields or variables filled in. */
  const filledFields: string[] = [];
  // Behaviour 63: a derived parameter takes no default; its value is fetched for the call.
  const isDerived = (place: DerivedParam["in"], name: string) =>
    derivedParams.some((d) => d.in === place && d.name === name);
  for (const [name, value] of kept.defaults) {
    const inQuery =
      !graphqlNames &&
      !isDerived("query", name) &&
      op.params.some((p) => p.in === "query" && p.name === name);
    if (inQuery && (args === undefined || args === null || isObj(args))) {
      const given = isObj(args) ? args : {};
      if (!Object.hasOwn(given, name)) {
        filledArgs = withField(isObj(filledArgs) ? filledArgs : {}, name, value);
        filledQuery.push(name);
      }
    }
    if (
      jsonBody &&
      !isDerived("body", name) &&
      rec.bodyFields.includes(name) &&
      (body === undefined || body === null || isObj(body))
    ) {
      const given = isObj(body) ? body : {};
      if (!Object.hasOwn(given, name)) {
        filledBody = withField(isObj(filledBody) ? filledBody : {}, name, value);
        filledFields.push(name);
      }
    }
  }
  args = filledArgs;
  body = filledBody;

  /** The entry as buildRequest takes it: only what a recorded entry holds. */
  const entry: Operation = {
    id: op.id,
    // Stryker disable next-line BooleanLiteral: isRead reads `recorded` before `declared`
    declared: true,
    method: op.method,
    path: op.path,
    // Stryker disable next-line StringLiteral: buildRequest never reads it
    summary: "",
    // Stryker disable next-line ArrayDeclaration: buildRequest never reads it
    tags: [op.id],
    params: op.params,
    body: op.body,
    // Stryker disable next-line StringLiteral: buildRequest never reads it
    signature: "",
    recorded: rec,
  };
  let sentArgs: Record<string, unknown> | undefined = isObj(args) ? args : undefined;
  let sentBody: unknown = body;
  if (rec.graphql !== undefined) {
    const g = graphqlOf(rec, op, unusable);
    if (args !== undefined && args !== null && !isObj(args))
      fail("args is an object of parameters");
    // The agent names only the path's parameters; the query is Vimma's below.
    for (const key of Object.keys(args ?? {})) {
      if (!op.params.some((p) => p.name === key)) {
        const who = SHOWN.test(key) ? `"${key}"` : "an argument with an unusable name";
        fail(
          op.params.length
            ? recordedNames(
                `${who} is not a parameter of ${op.id}; its parameters, as recorded`,
                op.params.map((p) => p.name),
              )
            : `${who} is not a parameter of ${op.id}; it has none`,
        );
      }
    }
    const variables = isObj(body) ? body : {};
    const sent = g.hash
      ? {
          operationName: g.name,
          variables,
          extensions: { persistedQuery: { version: 1, sha256Hash: g.hash } },
        }
      : { operationName: g.name, query: g.document, variables };
    if (g.transport === "post") {
      entry.body = {
        media: "json",
        contentType: "application/json",
        // Stryker disable next-line BooleanLiteral: the body is always sent
        required: true,
        // Stryker disable next-line ArrayDeclaration: buildRequest never reads it
        fields: [],
        moreFields: 0,
      };
      sentBody = sent;
    } else {
      entry.body = null;
      sentBody = undefined;
      const query: Record<string, string> = {};
      for (const [name, value] of Object.entries(sent)) {
        try {
          query[name] = typeof value === "string" ? value : JSON.stringify(value);
        } catch {
          return fail("body is not JSON");
        }
      }
      entry.params = [
        ...op.params,
        ...Object.keys(query).map((name): Param => ({
          name,
          in: "query",
          // Stryker disable next-line BooleanLiteral: each of these is always sent
          required: true,
          // Stryker disable next-line StringLiteral: buildRequest never reads it
          type: "string",
        })),
      ];
      sentArgs = { ...(isObj(args) ? args : {}), ...query };
    }
  }

  const request = buildRequest(
    // A recorded service writes only once the user set write on (I5's default is false).
    {
      name: service.name,
      base: `https://${host}`,
      only: [],
      // Stryker disable next-line ArrayDeclaration: isRead reads `recorded` before `readOps`
      readOps: [],
      write: service.write === true,
      headers: keptHeaders,
    },
    { ...index, operations: [entry] },
    op.id,
    { args: sentArgs ?? args, body: sentBody },
  );

  // A GraphQL query by GET carries its variables in the address.
  const variablesInAddress = graphqlNames && entry.body === null && filledFields.length > 0;
  const shownVariables = variablesInAddress
    ? Object.fromEntries(
        Object.entries(isObj(body) ? body : {}).map(([k, v]) => [
          k,
          filledFields.includes(k) ? FILLED : v,
        ]),
      )
    : null;
  // Behaviour 63: where each fetched value sits in the address, so that the agent's is told
  // without it: a query name, or a path parameter by its segment's index.
  const fetchedQuery = filledIn.filter((d) => d.in === "query").map((d) => d.name);
  const fetchedPath: Map<number, string> = new Map();
  for (const d of filledIn) {
    if (d.in === "path") fetchedPath.set(op.path.split("/").indexOf(`{${d.name}}`), d.name);
  }
  const addressFilled =
    filledQuery.length > 0 || variablesInAddress || fetchedQuery.length > 0 || fetchedPath.size > 0;
  const parsed = URL.canParse(request.url) ? new URL(request.url) : null;
  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.hostname !== host ||
    !isOwnHost(site, parsed.hostname)
  ) {
    return fail(`the address of ${op.id} would leave ${site}'s own hosts; nothing was sent`);
  }
  // Behaviour 56: the body under the type its page sent it with, in place of Vimma's own.
  const contentType =
    typeof rec.contentType === "string" && request.body !== null ? rec.contentType : undefined;
  return Object.freeze({
    ...request,
    ...(contentType === undefined ? {} : { contentType }),
    recorded: Object.freeze({
      site,
      from: rec.from as string,
      derived,
      ...(agentArgs ? { agentArgs: true } : {}),
      // Behaviour 56: the operation's kept Accept, sent in place of Vimma's own.
      ...(typeof rec.accept === "string" ? { accept: rec.accept } : {}),
      ...(contentType === undefined ? {} : { contentType }),
      // Behaviour 61: the address an agent is told, without the values filled in it.
      ...(addressFilled
        ? {
            agentUrl: agentAddress(request.url, filledQuery, shownVariables, {
              query: fetchedQuery,
              path: fetchedPath,
            }),
          }
        : {}),
      // Behaviour 63: the operation's derived parameters, those Vimma fetched for this request
      // with their values (withheld from its reply), and those left out and not fetched, which
      // make it a request that is never sent.
      ...(derivedParams.length ? { params: derivedParams } : {}),
      ...(filledIn.length ? { fetched: Object.freeze(filledIn.map((d) => Object.freeze(d))) } : {}),
      ...(pending.length ? { pending: Object.freeze(pending) } : {}),
      // The names it filled in, which the rule against the same read again tells apart from an
      // agent's own value (readKey).
      ...(filledQuery.length || filledFields.length
        ? { filled: Object.freeze([...filledQuery, ...filledFields]) }
        : {}),
      // What a GraphQL write's question names (behaviour 26): its name, and whether its type
      // is known; the variables are read back from the request itself.
      ...(rec.graphql === undefined
        ? {}
        : {
            graphql: Object.freeze({
              name: (rec.graphql as GraphqlShape).name,
              type: (rec.graphql as GraphqlShape).type,
            }),
          }),
    }),
  });
}
