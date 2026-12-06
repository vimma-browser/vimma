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
 *   recorded as a parameter takes any value the agent passes and may hold the action;
 * - with the service's kept values (behaviour 61): a `[headers]` value only with an operation
 *   whose shape names that header and does not derive it, a `[defaults]` value only in a query
 *   parameter, a JSON object body's top-level field or a GraphQL variable of its name that the
 *   agent left out, never into a list body; so they go only where this request goes;
 * - and the result is checked once more: `https:`, no user name or port, the recorded host.
 *
 * The index is recordedIndex's, which the host builds in memory, but each entry used is checked
 * again as if it were tampered with: a host outside the site, a path that steps out, a malformed
 * GraphQL shape, all refuse the call.
 */

import { wrapUntrusted } from "../agent/agent.mjs";
import { ApiRequestError, buildRequest } from "./api-request.mjs";
import {
  browserSetsHeader,
  isCredentialHeader,
  isHeaderName,
  isHeaderValue,
  MAX_DEFAULTS,
  MAX_HEADERS,
} from "../config/apis-file.mjs";
import { DEFAULT_NAME, METHOD_OVERRIDE } from "./api-words.mjs";
import { graphqlSendable, isCheckoutBasket } from "./recorded-index.mjs";
import { keptMediaType } from "./recorded-constants.mjs";
import { hashByGet, isOwnHost, siteProblem } from "./recorded-description.mjs";
import { readPathRefusal, readsAsPaying } from "./recorded-shape.mjs";
import { changeText } from "./api-allowance.mjs";

/** @import { ApiRequest } from "./api-request.mjs" */
/** @import { ApiIndex, Operation, Param } from "./openapi-index.mjs" */
/** @import { ApiService } from "../config/apis-file.mjs" */
/** @import { DerivedValue } from "./recorded-description.mjs" */
/** @import { GraphqlShape } from "./recorded-description.mjs" */
/** @import { RecordedCall } from "./recorded-index.mjs" */

/**
 * A host as a recorded description holds one: lower-case ASCII labels, at least two, no port,
 * user name, trailing dot or anything a URL parser would read as the end of the host.
 */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A GraphQL operation's name and persisted-query hash, as recorded-description.mjs keeps them. */
const GRAPHQL_NAME = /^[A-Za-z_]\w{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const GRAPHQL_TYPES = ["query", "mutation", "subscription", "unknown"];
/** Methods that are never a read (openapi-index.mjs's isRead). */
const NEVER_READ = ["DELETE", "PUT", "PATCH"];
/** One name of a derived value's field path: FIELD_NAME without its dots. */
const FIELD_PART = /^[A-Za-z_$][\w$-]{0,63}$/;
/** A name shown back in an error: printable ASCII, short. */
const SHOWN = /^[\x21-\x7e]{1,64}$/;
/**
 * The most elements a list body sends (decision 51): its write's question shows each field of
 * every one (api-agent.mjs WRITE_FIELDS), so more could not be shown.
 */
export const MAX_LIST_ELEMENTS = 32;
/** Names listed in an error before "+N more". */
const LISTED = 20;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** @param {string} message @returns {never} */
const fail = (message) => {
  throw new ApiRequestError(message);
};

/**
 * Names the recording holds, after `lead`, inside the untrusted-content delimiters: they come
 * from the site's traffic (security M90).
 * @param {string} lead @param {readonly string[]} names
 */
const recordedNames = (lead, names) =>
  `${lead}:\n` +
  wrapUntrusted(
    names.slice(0, LISTED).join(", ") +
      (names.length > LISTED ? `, +${names.length - LISTED} more` : ""),
  );

/** @param {string} site @param {unknown} host */
const ownHost = (site, host) => isHostName(host) && isOwnHost(site, host);
/**
 * A host name: HOST, and not an IPv4 address, whose last label is all digits (WHATWG URL reads
 * `1.2.3.4` and `0x7f.1` as addresses).
 * @param {unknown} host @returns {host is string}
 */
const isHostName = (host) =>
  typeof host === "string" && HOST.test(host) && !/(?:^|\.)(?:\d+|0x[0-9a-f]*)$/.test(host);

/**
 * The GraphQL shape of a recorded entry, checked, or a refusal.
 * @param {RecordedCall} rec @param {Operation} op @param {() => never} unusable
 */
function graphqlOf(rec, op, unusable) {
  const g = rec.graphql;
  if (!isObj(g)) return unusable();
  const { name, type, hash, document, transport } = g;
  if (typeof name !== "string" || !GRAPHQL_NAME.test(name)) unusable();
  if (typeof type !== "string" || !GRAPHQL_TYPES.includes(type)) unusable();
  if (hash !== null && (typeof hash !== "string" || !HASH.test(hash))) unusable();
  if (document !== null && typeof document !== "string") unusable();
  if (hash === null && document === null) unusable();
  if (transport !== "post" && transport !== "get") unusable();
  if (op.method !== (transport === "post" ? "POST" : "GET")) unusable();
  // Its query, by GET, is Vimma's to build.
  if (op.params.some((p) => p.in !== "path")) unusable();
  if (!graphqlSendable(/** @type {GraphqlShape} */ (g))) unusable();
  // Only `read_ops` makes a write a read, and never a mutation, a subscription or an operation
  // of unknown type; one of unknown type is a read only as a hash sent by GET (behaviour 67).
  if (rec.read && (type === "mutation" || type === "subscription")) unusable();
  if (rec.read && type === "unknown" && !hashByGet(op.method, /** @type {GraphqlShape} */ (g))) {
    unusable();
  }
  return g;
}

/**
 * The derived values of an entry (behaviour 27), checked and copied: each header one the page's
 * script may set and not a credential the browser or the session carries, each source a cookie
 * name, or a field of at most three names in the reply of a read of the same index.
 * @param {unknown[]} list @param {ApiIndex} index @param {() => never} unusable
 * @returns {readonly DerivedValue[]}
 */
function derivedOf(list, index, unusable) {
  return Object.freeze(
    list.map((d) => {
      if (!isObj(d) || !isObj(d.from)) return unusable();
      const { header, from } = d;
      if (!isHeaderName(header) || browserSetsHeader(header)) unusable();
      if (/^(?:authorization|cookie|cookie2|host|origin|referer)$/i.test(header)) unusable();
      const keys = Object.keys(from).sort().join(",");
      if (keys === "cookie") {
        if (!isHeaderName(from.cookie)) unusable();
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
        from: Object.freeze({ operation: /** @type {string} */ (operation), field }),
      });
    }),
  );
}

/** What the address an agent is told holds in place of a value Vimma filled in (behaviour 61). */
const FILLED = "[recorded]";

/**
 * The service's kept values, checked again as the file's reader checks them (recorded-apis
 * behaviour 59), since they go beside the container's cookies: each `[headers]` name a page may
 * set and not a credential's, with 1 to 256 printable ASCII characters; each `[defaults]` name
 * one a request can carry and neither a credential's nor another method's, with such a string,
 * a whole number or a boolean; at most MAX_HEADERS and MAX_DEFAULTS names, none twice (a header's
 * in any case). A table that breaks one refuses the call, naming no value.
 * @param {unknown} headers @param {unknown} defaults @param {() => never} unusable
 * @returns {{ headers: [string, string][], defaults: [string, string | number | boolean][] }}
 */
function keptOf(headers, defaults, unusable) {
  const pairs = (/** @type {unknown} */ table) => {
    if (table === undefined) return [];
    if (!Array.isArray(table)) return unusable();
    return table.map((p) => (Array.isArray(p) && p.length === 2 ? p : unusable()));
  };
  const h = pairs(headers).map(([name, value]) => {
    if (!isHeaderName(name) || browserSetsHeader(name) || isCredentialHeader(name)) unusable();
    if (/^(?:authorization|cookie2?|host|origin|referer)$/i.test(name)) unusable();
    if (!isHeaderValue(value) || value === "") unusable();
    return /** @type {[string, string]} */ ([name, value]);
  });
  const d = pairs(defaults).map(([name, value]) => {
    if (typeof name !== "string" || !DEFAULT_NAME.test(name)) unusable();
    if (isCredentialHeader(name) || METHOD_OVERRIDE.test(name)) unusable();
    const plain =
      typeof value === "boolean" ||
      Number.isSafeInteger(value) ||
      (isHeaderValue(value) && value !== "");
    if (!plain) unusable();
    return /** @type {[string, string | number | boolean]} */ ([name, value]);
  });
  if (h.length > MAX_HEADERS || d.length > MAX_DEFAULTS) unusable();
  if (new Set(h.map(([name]) => name.toLowerCase())).size !== h.length) unusable();
  if (new Set(d.map(([name]) => name)).size !== d.length) unusable();
  return { headers: h, defaults: d };
}

/**
 * `object` with `name` set to `value` as an own property, a copy: `__proto__` is a name a page
 * may send, and an assignment would set the prototype instead.
 * @param {Record<string, unknown>} object @param {string} name @param {unknown} value
 */
const withField = (object, name, value) =>
  Object.fromEntries([...Object.entries(object), [name, value]]);

/**
 * The address an agent is told (behaviour 61, addressForAgent): `url` with the value of each
 * query parameter in `filled` read as FILLED, and a GraphQL query's `variables` as `variables`.
 * @param {string} url @param {readonly string[]} filled
 * @param {Record<string, unknown> | null} variables  the variables, each filled one as FILLED;
 *   null when no variable was filled in the address
 */
function agentAddress(url, filled, variables) {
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
      } catch {
        return pair;
      }
      if (filled.includes(name)) return `${raw}=${FILLED}`;
      if (variables && name === "variables") {
        return `${raw}=${encodeURIComponent(JSON.stringify(variables))}`;
      }
      return pair;
    });
  return `${url.slice(0, at + 1)}${pairs.join("&")}`;
}

/** Methods whose path arguments may hold behaviour 8's words: those that are reads by method. */
const READ_METHODS = ["GET", "HEAD"];

/**
 * A path argument as a server may read it: as given, and decoded once and twice, since the
 * recorder decodes a segment twice too and some servers decode again.
 * @param {string} text @returns {string[]}
 */
function valueForms(text) {
  const forms = [text];
  for (let i = 0; i < 2; i++) {
    const last = /** @type {string} */ (forms.at(-1));
    try {
      const next = decodeURIComponent(last);
      if (next === last) break;
      forms.push(next);
    } catch {
      break;
    }
  }
  return forms;
}

/**
 * A segment as a server routes it: without a `;` matrix part, without a final `.ext` (Rails and
 * Shopify route `/cart/add.js` as `/cart/add`), without spaces around it or trailing slashes or
 * dots, lower case.
 * @param {string} segment
 */
function routedAs(segment) {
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
  for (let last = ""; last !== s;) {
    last = s;
    s = s.replace(/[.\s/\\]+$/, "").replace(/\.[A-Za-z0-9]{1,8}$/, "");
  }
  return s.toLowerCase();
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
 * @param {string} service  its name, for the error
 * @param {Operation} op @param {string} host @param {ApiIndex} index
 * @param {Record<string, unknown>} args
 */
function checkPathArgs(service, op, host, index, args) {
  const segments = op.path.split("/");
  // A REST operation the index does not call a read is checked as a write whatever its method
  // (a basket under checkout, a GET recorded as a write), so that its arguments cannot name an
  // order.
  const write =
    !READ_METHODS.includes(op.method) ||
    !isObj(op.recorded) ||
    op.recorded.read !== true ||
    isCheckoutBasket(op.path);
  /** Each segment's forms as sent, a literal's alone. @type {string[][]} */
  const sent = [];
  for (const [place, segment] of segments.entries()) {
    const m = /^\{([^{}]*)\}$/.exec(segment);
    if (!m) continue;
    const name = /** @type {string} */ (m[1]);
    const value = args[name];
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      continue;
    }
    const forms = valueForms(String(value));
    sent[place] = forms;
    if (write && forms.some((f) => readsAsPaying(f))) {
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
      forms.some((f) => changeText(f))
    ) {
      fail(
        `${name} names a change, which a search kept as a read never sends in its path; ` +
          "nothing was sent. Search on the site's pages",
      );
    }
    const routed = new Set(forms.map(routedAs));
    const named = index.operations.some((other) => {
      if (other === op || other.id === op.id || other.method !== op.method) return false;
      if (!isObj(other.recorded) || other.recorded.host !== host) return false;
      const literal = other.path.split("/")[place];
      return literal !== undefined && !/[{}]/.test(literal) && routed.has(routedAs(literal));
    });
    if (named) {
      fail(
        `${name} is a segment of another operation of ${service} at that place, so the call ` +
          "would be that operation; nothing was sent. Call that operation instead",
      );
    }
  }
  if (write) return;
  // A read's arguments may hold behaviour 8's words (a product's name), but not make the path
  // one a recording leaves out where the template was not (behaviour 65): read as sent, and as
  // a server that decodes it once or twice more reads it.
  for (const deepest of [false, true]) {
    const path = segments.map((seg, i) => {
      const forms = sent[i];
      return forms ? /** @type {string} */ (deepest ? forms.at(-1) : forms[0]) : seg;
    });
    const why = readPathRefusal(op.path, path);
    if (why) {
      fail(
        why === "basket"
          ? "the path arguments make a basket under checkout, which a read never sends; " +
              "nothing was sent. Use the site's pages"
          : "the path arguments make the path one of saved payment cards, which a read never " +
              "sends; nothing was sent. Use the site's pages",
      );
    }
  }
}

/**
 * A recorded operation's request (behaviour 23). Same errors and same frozen result as
 * buildRequest, which it calls with `base: "https://" + recorded.host`.
 * @param {Pick<ApiService, "name" | "only" | "write"> & { site: string }
 *   & Partial<Pick<ApiService, "headers" | "defaults">>} service  source "recorded";
 *   `headers` and `defaults`: the values its file keeps, or its try holds (behaviour 61)
 * @param {ApiIndex} index  recordedIndex's, whole; `only` is applied here
 * @param {unknown} operationId
 * @param {{ args?: unknown, body?: unknown }} [input]  for GraphQL, `body` is the variables
 * @returns {Readonly<ApiRequest>}
 * @throws {ApiRequestError}
 */
export function buildRecordedRequest(service, index, operationId, { args, body } = {}) {
  const shownId = typeof operationId === "string" && SHOWN.test(operationId) ? operationId : "";
  // A recording holds every operation seen, sign-out and deletes included, so only the ids in
  // the service file's `only` are callable: never all of them for an empty `only`, nor a path
  // prefix as selectOperations reads an entry starting with `/`.
  const only = Array.isArray(service.only) ? service.only : [];
  const op = only.includes(/** @type {string} */ (operationId))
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
  if (rec.accept !== undefined && keptMediaType(rec.accept, { list: true }) !== rec.accept) {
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
  const host = /** @type {string} */ (rec.host);
  if (rec.read && NEVER_READ.includes(op.method)) unusable();
  // A GET or HEAD sends no body (readDescription refuses one too).
  const bodyless = op.method === "GET" || op.method === "HEAD";
  if (bodyless && op.body !== null && rec.graphql === undefined) unusable();
  const derived = derivedOf(rec.derived, index, unusable);
  if (rec.headers !== undefined) {
    if (!Array.isArray(rec.headers) || !rec.headers.every(isHeaderName)) unusable();
  }
  const kept = keptOf(service.headers, service.defaults, () =>
    fail(
      `a kept value of ${service.name} is not usable; nothing was sent. Tell the user to check ` +
        "the [headers] and [defaults] of its file",
    ),
  );
  if (isObj(args)) checkPathArgs(service.name, op, host, index, args);

  // Decision 51: a body recorded as a JSON list is sent as one, of 1 to MAX_LIST_ELEMENTS
  // objects, each held to the recorded names as an object body is; the question shows each.
  const list = op.body?.list === true;
  if (list && (op.body?.media !== "json" || rec.graphql !== undefined)) unusable();
  if (body !== undefined && body !== null) {
    /** @type {Record<string, unknown>[]} */
    let elements;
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
  // A list body has no top-level field for a default (decision 51).
  const jsonBody = graphqlNames || (op.body?.media === "json" && !list);
  /** @type {unknown} */
  let filledArgs = args;
  /** @type {unknown} */
  let filledBody = body;
  /** Query parameters filled in. @type {string[]} */
  const filledQuery = [];
  /** Body fields or variables filled in. @type {string[]} */
  const filledFields = [];
  for (const [name, value] of kept.defaults) {
    const inQuery = !graphqlNames && op.params.some((p) => p.in === "query" && p.name === name);
    if (inQuery && (args === undefined || args === null || isObj(args))) {
      const given = isObj(args) ? args : {};
      if (!Object.hasOwn(given, name)) {
        filledArgs = withField(isObj(filledArgs) ? filledArgs : {}, name, value);
        filledQuery.push(name);
      }
    }
    if (
      jsonBody &&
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

  /** The entry as buildRequest takes it: only what a recorded entry holds. @type {Operation} */
  const entry = {
    id: op.id,
    declared: true,
    method: op.method,
    path: op.path,
    summary: "",
    tags: [op.id],
    params: op.params,
    body: op.body,
    signature: "",
    recorded: rec,
  };
  /** @type {Record<string, unknown> | undefined} */
  let sentArgs = isObj(args) ? args : undefined;
  /** @type {unknown} */
  let sentBody = body;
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
        required: true,
        fields: [],
        moreFields: 0,
      };
      sentBody = sent;
    } else {
      entry.body = null;
      sentBody = undefined;
      /** @type {Record<string, string>} */
      const query = {};
      for (const [name, value] of Object.entries(sent)) {
        try {
          query[name] = typeof value === "string" ? value : JSON.stringify(value);
        } catch {
          return fail("body is not JSON");
        }
      }
      entry.params = [
        ...op.params,
        ...Object.keys(query).map(
          (name) => /** @type {Param} */ ({ name, in: "query", required: true, type: "string" }),
        ),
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
  const addressFilled = filledQuery.length > 0 || variablesInAddress;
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
  return Object.freeze({
    ...request,
    recorded: Object.freeze({
      site,
      from: /** @type {string} */ (rec.from),
      derived,
      // Behaviour 56: the operation's kept Accept, sent in place of Vimma's own.
      ...(typeof rec.accept === "string" ? { accept: rec.accept } : {}),
      // Behaviour 61: the address an agent is told, without the values filled in it.
      ...(addressFilled
        ? { agentUrl: agentAddress(request.url, filledQuery, shownVariables) }
        : {}),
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
              name: /** @type {GraphqlShape} */ (rec.graphql).name,
              type: /** @type {GraphqlShape} */ (rec.graphql).type,
            }),
          }),
    }),
  });
}
