/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The request vimma_api_call sends (docs/specs/agent-apis.md, behaviours 11 and 13, decisions 3,
 * 8, 15, 16 and 24): one operation of a service's index and the agent's arguments in, the method,
 * address, content type and body out, or an ApiRequestError that says what to do instead.
 *
 * The address is confined to the service's `base`:
 * - it is `base`'s string with the operation's path appended, never `new URL(path, base)`, which
 *   reads a path of `//host/x` as another host;
 * - every path argument becomes exactly one segment: percent-encoded (`/`, `\`, `?`, `#`, `@`,
 *   `;` and `%` included), never empty, `.` or `..` (also after NFKC, which turns U+2025 into
 *   `..` for a server that normalises);
 * - query names and values are both encoded, so neither can add a parameter;
 * - the result is parsed again and must serialise to the same string, with `base`'s origin and a
 *   path under `base`'s path, or nothing is built.
 *
 * The agent chooses only path and query arguments and the body (decision 8): the method comes
 * from the operation, the content type of a JSON or form body from the index, the other headers
 * built here from the index's fixed values and the user's `[headers]` (behaviour 52), and the
 * token is the host's to attach. A token that goes in a query parameter (`token_query`,
 * behaviour 53) has its place at the end of the address as `<name>=[token]`, so that every place
 * the address is shown or kept (a question, a notice, a log row, a result's header line, a
 * stored record) reads `[token]`; the host puts the token there as it sends (sentUrl), and an
 * argument of that name is refused. A path key's fixed query (`/responses?beta=true`, behaviour
 * 78) is the description's, sent first and as it is, and never under the token's name. The
 * index is the converter's output, read back from a cache on disk, so each operation used is
 * checked again before use. Pure: the host sends what this
 * returns, byte for byte (decision 16), the token only added.
 */
import {
  APIS_DIR,
  browserSetsHeader,
  checkBase,
  isCredentialHeader,
  isHeaderName,
  isHeaderValue,
  serviceFileName,
  tokenQueryProblem,
} from "../config/apis-file.ts";
import {
  FIXED_QUERY,
  MAX_FIXED_QUERY,
  isRead,
  pathTemplate,
  selectOperations,
} from "./openapi-index.ts";
import { TOKEN_MARK } from "./api-reply.ts";
import { wrapUntrusted } from "../agent/agent.ts";

import type { ApiIndex, Operation } from "./openapi-index.ts";
import type { ApiService } from "../config/apis-file.ts";
import type { DerivedParam, DerivedValue } from "./recorded-description.mjs";

/** The longest address built: what common servers and proxies accept in a request line. */
export const MAX_URL_CHARS = 8192;
/** The longest body built. */
export const MAX_BODY_CHARS = 1024 * 1024;
/** Fields one form body holds. */
export const MAX_FORM_FIELDS = 1000;
/** How deep a form body's objects and lists nest, as `items[0][price]` is two. */
export const MAX_FORM_DEPTH = 5;
/** Values one query parameter takes from a list. */
const MAX_QUERY_VALUES = 100;
/** Parameter names listed in an error before "+N more". */
const LISTED = 20;

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
/** Path and query parameter names as the converter keeps them (openapi-index.mjs). */
const PARAM_NAME = /^[\w.\-[\]$@:~]{1,64}$/;
/** A JSON media type as the converter recognises one. */
const JSON_TYPE = /^application\/(?:[\w.+-]*\+)?json$/;
export const FORM_TYPE = "application/x-www-form-urlencoded";
/**
 * The type fetch gives a string body, which some sites' scripts send JSON with: a recorded
 * operation's body is sent with it when the page's was (recorded-apis behaviour 23).
 */
export const PLAIN_JSON = "text/plain;charset=UTF-8";
/** A name shown back in an error: printable ASCII, short. */
const SHOWN = /^[\x21-\x7e]{1,64}$/;

/** A request vimma_api_call cannot make, with a message for the agent. */
export class ApiRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export type ApiRequest = {
  service: string;
  operation: string;
  method: string;
  url: string;
  /** false: a write, asked every time (behaviour 17) */
  read: boolean;
  contentType: string | null;
  body: string | null;
  /**
   * the operation declares an `Idempotency-Key` header, whose value Vimma generates when it sends
   * the request (behaviour 51)
   */
  idempotent?: true;
  /**
   * the headers sent besides the content type, the token and Vimma's own: a required header's
   * fixed value from the index, and the service's `[headers]` (behaviour 52); left out when there
   * are none
   */
  headers?: ReadonlyArray<readonly [string, string]>;
  /**
   * a recorded service's request (recorded-request.mjs): sent on the session channel with the
   * agent workspace's cookies for its host, Origin and Referer made from `from`; `graphql`: the
   * name and type of a GraphQL operation, which its write's question shows (recorded-apis
   * behaviour 26); `accept`: the `Accept` sent in place of Vimma's own, and `contentType` the
   * body's type, which is also the request's own `contentType` (behaviour 56);
   * `agentUrl`: the address as an agent is told it, each value Vimma filled in from the
   * service's `[defaults]` read `[recorded]` (behaviour 61), when one is in the address (a
   * GraphQL variable's too, as the string `[recorded]` whatever its type); `filled`: the names
   * of the parameters, fields and variables Vimma filled in, when it filled in one or more;
   * `params`: the operation's derived parameters (recorded-apis behaviour 63), `fetched`: those
   * Vimma fetched for this request, with their values, which reach no agent; `pending`: those
   * left out and not fetched, which make a request that is never sent; `agentArgs`: the agent
   * chose a path argument, a query parameter, a body field or a variable of it (decision 58)
   */
  recorded?: {
    site: string;
    from: string;
    derived: readonly DerivedValue[];
    graphql?: { name: string; type: string };
    accept?: string;
    contentType?: string;
    agentUrl?: string;
    filled?: readonly string[];
    params?: readonly DerivedParam[];
    fetched?: readonly (DerivedParam & { value: string })[];
    pending?: readonly DerivedParam[];
    agentArgs?: true;
  };
};

/**
 * The address of `request` as a text Vimma gives an agent names it (a call's result): the
 * request's own, but a recorded call's with each kept value Vimma filled in named without it,
 * since no kept value is ever sent to a model (docs/specs/recorded-apis.md behaviour 61, RA16).
 * The user's surfaces (a question, `:mcp request`, `:mcp log`, a notice) show `request.url`.
 */
export const addressForAgent = (request: Pick<ApiRequest, "url" | "recorded">) =>
  request.recorded?.agentUrl ?? request.url;

/**
 * What the agent-apis rule against the same read again (behaviour 49) compares of `request`: its
 * method, address and body, with each value Vimma filled in from `[defaults]` marked as such, so
 * that an agent that passes a value of its own never learns from a refusal that it equals the one
 * Vimma sends (recorded-apis behaviour 61).
 */
export const readKey = (request: Pick<ApiRequest, "method" | "url" | "body" | "recorded">) =>
  `${request.method} ${addressForAgent(request)}\n${request.body ?? ""}` +
  (request.recorded?.filled?.length ? `\nfilled ${request.recorded.filled.join(",")}` : "");

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const fail = (message: string): never => {
  throw new ApiRequestError(message);
};

/**
 * `s` percent-encoded as one URI component, `!'()*` included (RFC 3986 unreserved characters
 * only stay as they are).
 * @param name  the parameter, for the error
 */
function encode(s: string, name: string) {
  try {
    return encodeURIComponent(s).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  } catch {
    // A lone surrogate, which has no UTF-8 form.
    return fail(`${name} is not valid text`);
  }
}

/**
 * The literal part of a path as an address holds it: printable ASCII the converter allowed, with
 * anything outside RFC 3986's path characters, and a `%` not starting an escape, encoded.
 */
export const encodeLiteral = (s: string) =>
  s.replace(
    /%(?![0-9A-Fa-f]{2})|[^\w\-.~!$&'()*+,;=:@/%]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

/**
 * Whether a path argument could read as a step out of `base` on some server, although it is
 * encoded as one segment: a server that decodes `%2F` or `%5C` before routing (nginx's
 * `proxy_pass` with a URI, some gateways) splits it at slashes and backslashes, one that decodes
 * twice reads `%2e%2e`, Tomcat and Spring read `..;` as `..`, NFKC turns U+2025 into `..`, and
 * IIS trims trailing dots and spaces. So the value as given, after NFKC and after one decoding is
 * split at `/` and `\`, each piece is cut at `;`, and a piece of only dots and spaces (one or
 * more dots) refuses it.
 */
function stepsOut(text: string) {
  const forms: string[] = [text];
  try {
    forms.push(decodeURIComponent(text));
  } catch {
    // Not an escape sequence a server would decode either.
  }
  for (const form of [...forms]) forms.push(form.normalize("NFKC"));
  return forms.some((form) =>
    form.split(/[/\\]/).some((piece) => /^\.[.\s]*$/.test(piece.split(";")[0] ?? "")),
  );
}

const isScalar = (v: unknown): v is string | number | boolean =>
  typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

/**
 * Names the description chose (its parameters, headers, fixed query and body types), after `lead`: inside
 * the untrusted-content delimiters, as the rest of a description's text reaches the agent
 * (security M70), since together they can read as a sentence.
 */
const described = (lead: string, names: readonly string[]) =>
  `${lead}:\n` +
  wrapUntrusted(
    names.slice(0, LISTED).join(", ") +
      (names.length > LISTED ? `, +${names.length - LISTED} more` : ""),
  );

/**
 * A parameter name as servers may read it: in any case, cut at a NUL (a C string), without
 * leading spaces, and with `.` and a space as `_`, as PHP reads names, so that `api.key` and
 * `API KEY` reach such a server as `api_key`.
 */
const flat = (name: string) =>
  (name.split("\0")[0] ?? "").replace(/^ +/, "").toLowerCase().replace(/[. ]/g, "_");

/**
 * The names a server may read `name` as: `flat`, and PHP's two readings of its first `[`, the
 * name before it (`api_key[x]` as a list of `api_key`) and, unmatched, as `_` (`api[key`).
 * PHP turns only that first `[` into `_`, and leaves the rest of the name as it is.
 */
const readings = (name: string) => {
  const at = name.indexOf("[");
  if (at < 0) return [flat(name)];
  return [flat(name.slice(0, at)), flat(`${name.slice(0, at)}_${name.slice(at + 1)}`)];
};

/**
 * Throws when an index entry is not one the converter makes: a method, a path template, path
 * parameters matching the template, parameter names and a body as openapi-index.mjs keeps them.
 */
function checkOperation(op: Operation, service: string) {
  const unusable = () =>
    fail(
      `the index entry of ${op.id} is not usable; rebuild the index with :api refresh ${service}`,
    );
  if (typeof op.method !== "string" || !METHODS.has(op.method)) unusable();
  // `declared` decides whether read_ops can make the operation a read (isRead).
  if (typeof op.declared !== "boolean") unusable();
  if (typeof op.path !== "string") unusable();
  const template = pathTemplate(op.path);
  if (!template || !Array.isArray(op.params)) return unusable();
  const names = new Set<string>();
  for (const p of op.params) {
    if (!isObj(p) || typeof p.name !== "string" || !PARAM_NAME.test(p.name)) unusable();
    if (p.in !== "path" && p.in !== "query") unusable();
    if (typeof p.required !== "boolean") unusable();
    // The converter makes every path parameter required: one left out would leave an empty
    // segment, which buildRequest never builds.
    if (p.in === "path" && !p.required) unusable();
    if (names.has(p.name)) unusable();
    names.add(p.name);
  }
  const pathNames = op.params.filter((p) => p.in === "path").map((p) => p.name);
  if (pathNames.length !== template.length || !template.every((n) => pathNames.includes(n))) {
    unusable();
  }
  if (op.fixedQuery !== undefined) {
    if (!Array.isArray(op.fixedQuery) || op.fixedQuery.length > MAX_FIXED_QUERY) unusable();
    // Names in any case, since some servers read them without it.
    const taken = new Set([...names].map((n) => n.toLowerCase()));
    for (const q of op.fixedQuery) {
      if (!isObj(q) || !FIXED_QUERY.test(String(q.name)) || !FIXED_QUERY.test(String(q.value))) {
        unusable();
      }
      const lower = String(q.name).toLowerCase();
      if (taken.has(lower)) unusable();
      taken.add(lower);
    }
  }
  if (op.headers !== undefined) {
    if (!Array.isArray(op.headers)) unusable();
    for (const h of op.headers) {
      if (!isObj(h) || !isHeaderName(h.name)) unusable();
      if (h.value !== null && !isHeaderValue(h.value)) unusable();
    }
  }
  const body = op.body;
  if (body !== null) {
    if (!isObj(body) || typeof body.required !== "boolean") unusable();
    else if (body.media === "json" && !JSON_TYPE.test(body.contentType)) {
      // Only a recorded operation's, as its page's script sent it.
      if (body.contentType !== PLAIN_JSON || !op.recorded) unusable();
    } else if (body.media === "form" && body.contentType !== FORM_TYPE) unusable();
    else if (body.media !== "json" && body.media !== "form" && body.media !== "other") unusable();
    // A list body is a recorded JSON one only (recorded-apis decision 53).
    if (isObj(body) && Object.hasOwn(body, "list")) {
      if (body.list !== true || body.media !== "json" || !op.recorded) unusable();
    }
  }
}

/**
 * A form body's fields as `name=value` pairs, objects and lists in brackets (`metadata[key]`,
 * `items[0][price]`), as Stripe and other form APIs read them.
 * @param key  the encoded name so far
 * @param at  the dotted path, for errors
 */
function formFields(value: unknown, key: string, at: string, depth: number, out: string[]) {
  if (isScalar(value)) {
    if (out.length >= MAX_FORM_FIELDS) {
      fail(
        `body has more than ${MAX_FORM_FIELDS} form fields; a form holds at most ${MAX_FORM_FIELDS}`,
      );
    }
    out.push(`${key}=${encode(String(value), at)}`);
    return;
  }
  if (typeof value !== "object" || value === null) {
    return fail(`${at}: a form value is a string, a number, true or false, a list or an object`);
  }
  if (depth > MAX_FORM_DEPTH) fail(`${at}: a form body is nested deeper than ${MAX_FORM_DEPTH}`);
  const entries = Array.isArray(value)
    ? value.map((v, i): [string, unknown] => [String(i), v])
    : Object.keys(value).map((k): [string, unknown] => [k, (value as Record<string, unknown>)[k]]);
  for (const [k, v] of entries) {
    const name = encode(k, at);
    formFields(
      v,
      key ? `${key}%5B${name}%5D` : name,
      `${at}.${SHOWN.test(k) ? k : "?"}`,
      depth + 1,
      out,
    );
  }
}

/** A service as headersOf reads it. */
type HeaderService = {
  name: string;
  auth?: string;
  tokenHeader?: string | null;
  headers?: readonly (readonly [string, string])[];
};

/**
 * The headers a request of `op` carries (behaviour 52): each header the operation requires, with
 * its fixed value, then the service's `[headers]`, whose value wins for the same name in any
 * case. A name the browser sets is left to it, and the token's header (token_header, or
 * Authorization without one) to the token, which covers it only on a service with a token. A
 * credential is never sent from the description, which a mirror can serve with its own, so it
 * is covered by the token or refused; and a required header without a value is refused with
 * the place the user sets it.
 */
function headersOf(
  op: Operation,
  service: HeaderService,
): ReadonlyArray<readonly [string, string]> {
  const file = `${APIS_DIR}/${serviceFileName(service.name)}`;
  const table = service.headers ?? [];
  const inTable = new Set(table.map(([name]) => name.toLowerCase()));
  const tokenHeader = (service.tokenHeader ?? "Authorization").toLowerCase();
  const signed = service.auth !== undefined && service.auth !== "none";
  const out: (readonly [string, string])[] = [];
  for (const { name, value } of op.headers ?? []) {
    const lower = name.toLowerCase();
    if (inTable.has(lower) || browserSetsHeader(name)) continue;
    if (lower === tokenHeader && signed) continue;
    // The words below name a header only where it is a fixed one (Authorization) or the user's
    // own (token_header); a name the description chose comes last, as untrusted text.
    if (lower === "authorization" && signed) {
      fail(
        `${op.id} needs the header Authorization, but the token goes in ${service.tokenHeader} ` +
          `(token_header in ${file}): tell the user`,
      );
    }
    if (lower === "authorization") {
      fail(
        `${op.id} needs the header Authorization, which holds a credential: tell the user to ` +
          `run :api token ${service.name}`,
      );
    }
    if (lower === tokenHeader || isCredentialHeader(name)) {
      fail(
        described(
          `${op.id} needs a header that holds a credential: tell the user to set token_header ` +
            `in ${file} to its name and run :api token ${service.name}. The header, as the ` +
            "description names it",
          [name],
        ),
      );
    }
    if (value === null) {
      return fail(
        described(
          `${op.id} needs a header the description leaves open: tell the user to set it in the ` +
            `[headers] table of ${file}. The header, as the description names it`,
          [name],
        ),
      );
    }
    out.push(Object.freeze([name, value]));
  }
  for (const [name, value] of table) out.push(Object.freeze([name, value]));
  return Object.freeze(out);
}

/** A service as buildRequest reads it. */
type RequestService = Pick<ApiService, "name" | "base" | "only" | "readOps" | "write"> &
  Partial<Pick<ApiService, "auth" | "tokenHeader" | "tokenQuery" | "headers">>;

/**
 * The request for `operationId` of a service with these arguments (behaviours 11 and 13).
 * @param service
 *   `headers`: the user's `[headers]`; `auth` and `tokenHeader` say which header the token covers
 * @param index  the service's whole index; `only` is applied here
 * @throws {ApiRequestError}
 */
export function buildRequest(
  service: RequestService,
  index: ApiIndex,
  operationId: unknown,
  { args, body }: { args?: unknown; body?: unknown } = {},
): Readonly<ApiRequest> {
  const checked = checkBase(service.base);
  if (!checked.ok || checked.base !== service.base) {
    return fail(
      `the service's base is not usable: ${checked.ok ? "not in its checked form" : checked.message}`,
    );
  }
  const shownId = typeof operationId === "string" && SHOWN.test(operationId) ? operationId : "";
  const op = selectOperations(index, service.only).operations.find((o) => o.id === operationId);
  if (!op) {
    return fail(
      `${service.name} has no operation "${shownId}": search with vimma_api_find, or use the ` +
        "service's pages",
    );
  }
  checkOperation(op, service.name);
  const headers = headersOf(op, service);

  if (args !== undefined && args !== null && !isObj(args)) fail("args is an object of parameters");
  const given: Record<string, unknown> = (args as Record<string, unknown> | null | undefined) ?? {};
  const tokenQuery = service.tokenQuery ?? null;
  if (tokenQuery !== null && tokenQueryProblem(tokenQuery)) {
    return fail("the service's token_query is not usable; nothing was sent");
  }
  // Behaviour 53: the token's place is added only while Vimma sends the token.
  const placed = tokenQuery !== null && service.auth === "token";
  /** Whether `key` names the token's parameter as some server may read it (`readings`). */
  const isTokenName = (key: string) =>
    tokenQuery !== null && readings(key).includes(flat(tokenQuery));
  const values = new Map<string, string[]>();
  for (const key of Object.keys(given)) {
    // Behaviour 53: the token's parameter is Vimma's to set, so the agent can neither choose the
    // value sent nor learn it from a reply to a value of its own.
    if (isTokenName(key)) {
      const who = SHOWN.test(key) ? key : "an argument";
      return fail(`${who} is the service's token parameter, which Vimma sets; leave it out`);
    }
    const param = op.params.find((p) => p.name === key);
    if (!param) {
      const who = SHOWN.test(key) ? `"${key}"` : "an argument with an unusable name";
      return fail(
        op.params.length
          ? described(
              `${who} is not a parameter of ${op.id}; its parameters, as the description names them`,
              op.params.map((p) => p.name),
            )
          : `${who} is not a parameter of ${op.id}; it has none`,
      );
    }
    const v = given[key];
    if (param.in === "path") {
      if (!isScalar(v)) fail(`${key} is a string, a number, true or false`);
      values.set(key, [String(v)]);
    } else {
      const list = Array.isArray(v) ? v : [v];
      if (list.length > MAX_QUERY_VALUES || !list.every(isScalar)) {
        fail(`${key} is a string, a number, true or false, or a list of them`);
      }
      if (list.length) values.set(key, list.map(String));
    }
  }
  const missing = op.params
    .filter(
      (p) =>
        p.required && !values.has(p.name) && !(placed && p.in === "query" && p.name === tokenQuery),
    )
    .map((p) => p.name);
  if (missing.length) fail(described(`${op.id} needs parameters the description names`, missing));

  const segments: Record<string, string> = {};
  for (const p of op.params) {
    const text = values.get(p.name)?.[0];
    if (p.in !== "path" || text === undefined) continue;
    if (text === "") fail(`${p.name} is empty; a path argument cannot be`);
    if (stepsOut(text)) fail(`${p.name} cannot be . or .., or hold a . or .. between slashes`);
    segments[p.name] = encode(text, p.name);
  }
  const path = op.path
    .split(/(\{[^{}]*\})/)
    .map((part, i) => (i % 2 ? segments[part.slice(1, -1)]! : encodeLiteral(part)))
    .join("");
  const fixed = op.fixedQuery ?? [];
  // A description served from a mirror must not choose a credential the request carries: not
  // in the token's place, nor in a name a server might prefer to the user's header. PHP reads
  // `api.key` as `api_key` (flat).
  const credential = fixed.find(
    (q) => isCredentialHeader(q.name) || (tokenQuery !== null && flat(q.name) === flat(tokenQuery)),
  );
  if (credential) {
    return fail(
      described(
        `${op.id} puts a name that carries a credential in its address; nothing was sent. The ` +
          "name, as the description gives it",
        [credential.name],
      ),
    );
  }
  const query = [
    ...fixed.map((q) => `${q.name}=${q.value}`),
    ...op.params
      .filter((p) => p.in === "query" && values.has(p.name))
      .flatMap((p) =>
        // Stryker disable next-line ArrayDeclaration: the filter above keeps only names in values
        (values.get(p.name) ?? []).map((v) => `${encode(p.name, p.name)}=${encode(v, p.name)}`),
      ),
    // Last, so that sentUrl finds it at the end; `[` and `]` stay as they are in a query.
    ...(placed ? [`${tokenQuery}=${TOKEN_MARK}`] : []),
  ].join("&");
  const url = `${checked.base}${path}${query ? `?${query}` : ""}`;
  if (url.length > MAX_URL_CHARS)
    fail(`the address would be longer than ${MAX_URL_CHARS} characters`);
  const basePath = checked.base.slice(checked.origin.length);
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    parsed.href !== url ||
    parsed.origin !== checked.origin ||
    !parsed.pathname.startsWith(`${basePath}/`)
  ) {
    return fail(`the address of ${op.id} would leave the service's base; nothing was sent`);
  }

  const read = isRead(op, service.readOps);
  if (!read && service.write === false) {
    fail(
      `${service.name} is set up for reads only (write = false in its file): ${op.id} changes ` +
        "something",
    );
  }

  let contentType: string | null = null;
  let text: string | null = null;
  const hasBody = body !== undefined && body !== null;
  if (!op.body) {
    if (hasBody) fail(`${op.id} takes no body`);
  } else if (op.body.media === "other") {
    if (hasBody || op.body.required) {
      fail(
        described(
          `${op.id} takes a body of a type Vimma does not send. The type, as the description ` +
            "names it",
          [op.body.contentType],
        ),
      );
    }
  } else if (!hasBody) {
    if (op.body.required) fail(`${op.id} needs a body`);
  } else {
    // A recorded list body (recorded-apis decision 53) is a list of objects, sent as JSON; only
    // recorded-request.mjs makes such an entry, and it holds the elements to the recorded names.
    const list = op.body.list === true;
    if (list ? !Array.isArray(body) || !body.every(isObj) : !isObj(body)) {
      return fail(list ? "body is a list of objects" : "body is an object");
    }
    // Some frameworks (PHP's $_REQUEST, Rails' params) read a body field as a query parameter
    // of the same name, which would let the agent choose the credential the service takes.
    const named = (Array.isArray(body) ? body : [body])
      .flatMap((element) => Object.keys(element))
      .find(isTokenName);
    if (named !== undefined) {
      const who = SHOWN.test(named) ? `body.${named}` : "a body field";
      return fail(
        `${who} has the name of the service's token parameter, which Vimma sets; leave it out`,
      );
    }
    if (op.body.media === "json") {
      try {
        text = JSON.stringify(body);
      } catch {
        return fail("body is not JSON");
      }
      contentType = op.body.contentType;
    } else {
      const fields: string[] = [];
      formFields(body, "", "body", 0, fields);
      text = fields.join("&");
      contentType = FORM_TYPE;
    }
    if (text.length > MAX_BODY_CHARS)
      fail(`the body would be longer than ${MAX_BODY_CHARS} characters`);
  }

  return Object.freeze({
    service: service.name,
    operation: op.id,
    method: op.method,
    url,
    read,
    contentType,
    body: text,
    ...(op.idempotencyKey ? { idempotent: true } : {}),
    ...(headers.length ? { headers } : {}),
  });
}

/**
 * The address to send for a request built with `token_query` (behaviour 53): the request's own,
 * with `token`, encoded, in the place of the `[token]` that ends it. Only the host calls it, as it
 * sends; the address it returns is never shown or kept.
 * @param request  as buildRequest made it
 * @throws {ApiRequestError} when the address does not end with the token's place
 */
export function sentUrl(request: Pick<ApiRequest, "url">, tokenQuery: string, token: string) {
  const place = `${tokenQuery}=${TOKEN_MARK}`;
  const url = request.url;
  const at = url.length - place.length;
  // Stryker disable next-line StringLiteral: no fallback text holds ? or &, so either refuses
  if (tokenQueryProblem(tokenQuery) || !url.endsWith(place) || !/[?&]/.test(url[at - 1] ?? "")) {
    return fail("the address has no place for the token; nothing was sent");
  }
  return url.slice(0, at + tokenQuery.length + 1) + encode(token, tokenQuery);
}
