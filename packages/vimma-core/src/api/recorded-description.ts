/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The recorded description (docs/specs/recorded-apis.md behaviours 13, 21 and 31): the shapes of
 * the requests a site's own pages made, kept as `apis/<name>.recorded.json`, and the seen list
 * a recording holds in memory, which are the same object. It holds names and JSON types, never a
 * value. Its text is deterministic, so that a description written twice is the same file, and
 * reading it never throws: the file is the user's to edit, and a description that does not hold
 * to the format, above all one that names a host outside its site, puts its service out of force
 * instead of widening where a call with the user's session may go.
 */

import { isLocalHost, tokenHeaderProblem } from "../config/apis-file.ts";
import { keptBodyType, keptMediaType, pagingName } from "./recorded-constants.ts";
import { NAMED_HOSTS, isHostName } from "./recorded-uncovered.ts";

import type { BodyFormat } from "./recorded-constants.ts";
import type { NotCovered } from "./recorded-uncovered.ts";
import type { AskMode } from "../agent/agent.ts";

export const DESCRIPTION_FORMAT = 1;
/** `apis/<name>.recorded.json`, written with mode 0600 (behaviour 21). */
export const RECORDED_SUFFIX = ".recorded.json";
/** Seen operations kept; the rest are counted in `dropped`. */
export const MAX_RECORDED_OPERATIONS = 500;
export const MAX_DESCRIPTION_CHARS = 2 * 1024 * 1024;
export const SHAPE_LEVELS = 3;
/** Names kept of one object. */
export const MAX_SHAPE_FIELDS = 64;
/** A name outside it is not kept, since a map keyed by data would keep values as names. */
export const FIELD_NAME = /^[A-Za-z_$][\w$.-]{0,63}$/;
/**
 * Whether a body's top-level names are a batch's indexes (tRPC's `{"0": …}`): every one of them,
 * exactly 0 to n-1, at most 100, so that a map keyed by small ids or counts is not kept.
 */
export const isBatch = (names: readonly string[]) =>
  names.length > 0 &&
  names.length <= 100 &&
  [...names].sort((a, b) => Number(a) - Number(b)).every((n, i) => n === String(i));
/** A form's field name: FIELD_NAME without `.`, which Spring and ASP.NET bind as nested. */
const FORM_NAME = /^[A-Za-z_$][\w$-]{0,63}$/;
/** apis-file's OPERATION_ID, so that the file's `only` and `read_ops` can name every id. */
export const RECORDED_ID = /^[\w./:-]{1,100}$/;
export const MIN_PROPOSED_IDS = 1;
/** Behaviour 16. */
export const MAX_PROPOSED_IDS = 20;
/**
 * The most ids a recorded service file's `only` holds (I5): a widened service and the picker's
 * keep (behaviour 20) are capped by it.
 */
export const MAX_ONLY_IDS = 100;
/** Behaviour 31. */
export const AGE_WARNING_DAYS = 30;

export type JsonType = "string" | "number" | "boolean" | "null" | "object" | "array";
/**
 * one JsonType, or several joined by "|" in the order of JsonType ("string|null"), when requests
 * of one operation differed
 */
export type TypeText = string;
/**
 * an object to SHAPE_LEVELS levels is a map of its names; an array is a one-element list holding
 * the merged shape of its elements; below the third level, an empty array, and an object with
 * more than MAX_SHAPE_FIELDS names or with a name FIELD_NAME refuses, is the plain "object" or
 * "array". The fields of a body or a reply are the first level, and each map or list inside
 * them is one level more.
 */
export type FieldShape = TypeText | { [name: string]: FieldShape } | [FieldShape];
/**
 * behaviour 27: `field` is a dotted path of at most three names in the JSON reply of the read
 * `operation` of the same description
 */
export type DerivedValue = {
  header: string;
  from: { cookie: string } | { operation: string; field: string };
};
/**
 * behaviour 71: an entry of the page storage (localStorage) of `https://<host>`, one of the
 * site's own hosts, by its key; `field`, a dotted path of at most three names in the entry's JSON
 * object, or none when the entry's whole value is the value
 */
export type StorageSource = { storage: string; host: string; field?: string };
/**
 * behaviour 63: a path parameter (`p1`), a query parameter or a top-level field of a JSON or form
 * body of the same operation, whose value comes from `from` as a derived header's does, or from
 * the site's page storage (behaviour 71)
 */
export type DerivedParam = {
  in: "path" | "query" | "body";
  name: string;
  from: DerivedValue["from"] | StorageSource;
};
export type GraphqlShape = {
  /** the operation's name, /^[A-Za-z_]\w{0,63}$/ */
  name: string;
  type: "query" | "mutation" | "subscription" | "unknown";
  /** names and JSON types */
  variables: Record<string, TypeText>;
  /** the persisted query's sha256Hash, 64 hex characters */
  hash: string | null;
  /** the query document, kept only without a string literal */
  document: string | null;
  /** a JSON body, or the query string */
  transport: "post" | "get";
};
/**
 * `json`: a JSON object sent as application/json, or as text/plain with `contentType`; its
 * top-level names may be a batch's indexes (BODY_NAME); with `list`, a JSON list of objects
 * whose fields, merged, are `fields`, never a batch's indexes (decision 53); `form`:
 * application/x-www-form-urlencoded, every field "string"
 */
export type RecordedBody =
  | { type: "json"; fields: Record<string, FieldShape>; contentType?: "text/plain"; list?: true }
  | { type: "form"; fields: Record<string, FieldShape> }
  | { type: "other"; contentType: string };
export type RecordedOperation = {
  /** RECORDED_ID, unique in the description */
  id: string;
  kind: "rest" | "graphql";
  /** behaviour 12, never the user's relabel (that is `read_ops`) */
  read: boolean;
  /**
   * false: Vimma holds too little to send it (a body that is not JSON, a GraphQL operation with
   * neither hash nor document); never proposable
   */
  callable: boolean;
  /** upper case */
  method: string;
  /** lower case ASCII, one of the site's own hosts */
  host: string;
  /**
   * the host of the page whose script made the request, one of the site's own hosts; a call's
   * Origin and Referer are made from it
   */
  from: string;
  /** "/api/products/{p1}"; parameters are p1, p2, … in path order */
  path: string;
  /** parameter names, sorted, unique */
  query: string[];
  /**
   * decision 74: the paging names of `query` (pagingName) that every request sent, sorted, which
   * a call requires; names only, never a value; absent when none
   */
  paging?: string[];
  /** names of the request headers the page's script set, sorted */
  headers: string[];
  /**
   * the `Accept` the page's script set, as keptMediaType keeps it (behaviour 56): a call sends it
   * in place of Vimma's own; absent when none was kept
   */
  accept?: string;
  /**
   * the `Content-Type` of the body the page's script sent, as keptBodyType keeps it for the
   * operation's bodyFormat (behaviour 56): a call sends its body under it; absent when none was
   * kept, or when it is the type a call sends anyway
   */
  contentType?: string;
  /** null: no body was sent */
  body: RecordedBody | null;
  /** with kind "graphql" only */
  graphql?: GraphqlShape;
  /** the status last seen; drift compares its class */
  status: number;
  /**
   * a request of it got a reply other than 2xx (behaviour 68): it is never offered as a search to
   * keep as a read; absent when every reply was a 2xx
   */
  failed?: true;
  /**
   * a request of it got a 201 or a 202 (behaviour 68): it made something, so it is never offered
   * as a search either; absent otherwise
   */
  created?: true;
  replyTop: "object" | "array" | "other";
  /** the reply's fields ({} unless replyTop is "object") */
  reply: Record<string, FieldShape>;
  /** the top-level names every seen reply held: the ones the drift rule calls missing */
  replyAlways: string[];
  /** how many requests made this operation */
  seen: number;
  /** [] until phase 4; never a value */
  derived: DerivedValue[];
  /**
   * behaviour 63, sorted path, query, body, then by name; absent when none, so that a description
   * kept before the key reads as it did
   */
  derivedParams?: DerivedParam[];
};
export type RecordedDescription = {
  format: 1;
  /** the registrable domain, lower case ASCII */
  site: string;
  /** the local day the recording stopped, "2026-12-03" */
  recorded: string;
  /** requests not recorded (order or payment), behaviour 8 */
  excluded: number;
  /** writes left out as telemetry, behaviour 66; absent for none */
  telemetry?: number;
  /**
   * what the recording did not cover, behaviour 69: counts and at most NAMED_HOSTS host names;
   * absent for nothing
   */
  notCovered?: NotCovered;
  /**
   * no request of the recording to the site's own hosts carried a cookie (decision 57): a call of
   * it is then made from a container that holds none; absent when one did, and in every
   * description kept before the key, which then needs a cookie
   */
  withoutCookie?: true;
  /** operations past MAX_RECORDED_OPERATIONS */
  dropped: number;
  /** sorted by id */
  operations: RecordedOperation[];
};

const JSON_TYPES = ["string", "number", "boolean", "null", "object", "array"];
const TOP_KEYS = ["format", "site", "recorded", "excluded", "dropped", "operations"];
const OPERATION_KEYS = [
  "id",
  "kind",
  "read",
  "callable",
  "method",
  "host",
  "from",
  "path",
  "query",
  "paging",
  "headers",
  "accept",
  "contentType",
  "body",
  "graphql",
  "status",
  "failed",
  "created",
  "replyTop",
  "reply",
  "replyAlways",
  "seen",
  "derived",
  "derivedParams",
];
const GRAPHQL_KEYS = ["name", "type", "variables", "hash", "document", "transport"];
const GRAPHQL_NAME = /^[A-Za-z_]\w{0,63}$/;
const GRAPHQL_TYPES = ["query", "mutation", "subscription", "unknown"];
const HASH = /^[0-9a-f]{64}$/;
const METHOD = /^[A-Z]{1,20}$/;
/** Methods no page script may send (Fetch standard, forbidden methods). */
const FORBIDDEN_METHODS = ["CONNECT", "TRACE", "TRACK"];
/**
 * A path's characters: RFC 3986 `pchar` without `%`, and the braces of `{pN}`. Without `%` and
 * `\`, no way of joining it to a base can read a step outside the path or another host.
 */
const PATH_CHARS = /^[A-Za-z0-9\-._~!$&'()*+,;=:@{}/]+$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A query parameter's name: RFC 3986 unreserved, and the brackets of `filter[x]`. */
const QUERY_NAME = /^[A-Za-z0-9._~[\]-]{1,128}$/;
const CONTENT_TYPE = /^[\x21-\x7e][\x20-\x7e]{0,199}$/;
/** A cookie's name, an RFC 6265 token, or "" for a cookie without one (behaviour 27). */
const COOKIE_NAME = /^[!#$%&'*+\-.^`|~\w]{0,128}$/;
const PATH_PART = /^[A-Za-z_$][\w$-]{0,63}$/;
/**
 * A page storage entry's key a description may name (behaviour 71): a name's characters, as a
 * cookie's, and the dots, colons and slashes stores put in their namespaced keys.
 */
export const STORAGE_KEY = /^[A-Za-z0-9_$@.:/-]{1,128}$/;
/** The page storage entries of one page a call may read (behaviour 71). */
export const MAX_STORAGE_KEYS_READ = 16;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_PATH = 2048;
const MAX_DOCUMENT = 64 * 1024;

/** Compares by UTF-16 code units, the same on every locale. */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `value` as JSON, cut to about 60 characters, so that a refusal of a hostile file stays one
 * short line.
 */
function quote(value: unknown) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/**
 * A new object with `entries` in their order. It has no prototype, so a field named
 * `__proto__` stays a field.
 */
function ordered(entries: [string, unknown][]) {
  const out: Record<string, unknown> = Object.create(null);
  for (const [k, v] of entries) out[k] = v;
  return out;
}

/**
 * A shape with the names of each map sorted.
 */
function shapeOut(shape: FieldShape): unknown {
  if (typeof shape === "string") return shape;
  if (Array.isArray(shape)) return [shapeOut(shape[0])];
  return fieldsOut(shape);
}

function fieldsOut(fields: Record<string, FieldShape>) {
  return ordered(
    Object.keys(fields)
      .sort(byCode)
      .map((k) => [k, shapeOut(fields[k]!)]),
  );
}

function sortedMap(map: Record<string, unknown>) {
  return ordered(
    Object.keys(map)
      .sort(byCode)
      .map((k) => [k, map[k]]),
  );
}

/**
 * A derived value's source, its keys in order.
 */
const sourceOut = (from: DerivedParam["from"]) =>
  "cookie" in from
    ? ordered([["cookie", from.cookie]])
    : "storage" in from
      ? ordered([
          ["storage", from.storage],
          ["host", from.host],
          // descriptionText's JSON.stringify leaves out a key whose value is undefined.
          ["field", from.field],
        ])
      : ordered([
          ["operation", from.operation],
          ["field", from.field],
        ]);

function operationOut(op: RecordedOperation) {
  const out: [string, unknown][] = [
    ["id", op.id],
    ["kind", op.kind],
    ["read", op.read],
    ["callable", op.callable],
    ["method", op.method],
    ["host", op.host],
    ["from", op.from],
    ["path", op.path],
    ["query", [...op.query].sort(byCode)],
    ...(op.paging?.length
      ? [["paging", [...op.paging].sort(byCode)] satisfies [string, unknown]]
      : []),
    ["headers", [...op.headers].sort(byCode)],
    // descriptionText's JSON.stringify leaves out a key whose value is undefined.
    ["accept", op.accept],
    ["contentType", op.contentType],
    [
      "body",
      op.body === null
        ? null
        : op.body.type === "json"
          ? ordered([
              ["type", "json"],
              ["fields", fieldsOut(op.body.fields)],
              ...(op.body.contentType
                ? [["contentType", op.body.contentType] satisfies [string, unknown]]
                : []),
              ...(op.body.list ? [["list", true] satisfies [string, unknown]] : []),
            ])
          : op.body.type === "form"
            ? ordered([
                ["type", "form"],
                ["fields", fieldsOut(op.body.fields)],
              ])
            : ordered([
                ["type", "other"],
                ["contentType", op.body.contentType],
              ]),
    ],
  ];
  if (op.graphql) {
    const g = op.graphql;
    out.push([
      "graphql",
      ordered([
        ["name", g.name],
        ["type", g.type],
        ["variables", sortedMap(g.variables)],
        ["hash", g.hash],
        ["document", g.document],
        ["transport", g.transport],
      ]),
    ]);
  }
  out.push(
    ["status", op.status],
    ...(op.failed === true ? [["failed", true] satisfies [string, unknown]] : []),
    ...(op.created === true ? [["created", true] satisfies [string, unknown]] : []),
    ["replyTop", op.replyTop],
    ["reply", fieldsOut(op.reply)],
    ["replyAlways", [...op.replyAlways].sort(byCode)],
    ["seen", op.seen],
    [
      "derived",
      op.derived.map((d) =>
        ordered([
          ["header", d.header],
          ["from", sourceOut(d.from)],
        ]),
      ),
    ],
    ...(op.derivedParams?.length
      ? [
          [
            "derivedParams",
            op.derivedParams.map((d) =>
              ordered([
                ["in", d.in],
                ["name", d.name],
                ["from", sourceOut(d.from)],
              ]),
            ),
          ] satisfies [string, unknown],
        ]
      : []),
  );
  return ordered(out);
}

/**
 * Deterministic JSON: two-space indent, operations by id, keys in typedef order, the names of
 * every map and the lists of names sorted, final newline. The order a recording met requests in
 * does not change the text.
 */
export function descriptionText(description: RecordedDescription): string {
  const operations = [...description.operations]
    .sort((a, b) => byCode(a.id, b.id))
    .map(operationOut);
  const out = ordered([
    ["format", description.format],
    ["site", description.site],
    ["recorded", description.recorded],
    ["excluded", description.excluded],
    // Written only when there were some, so that a description without any reads as before.
    ...(description.telemetry
      ? [["telemetry", description.telemetry] satisfies [string, unknown]]
      : []),
    ...(description.notCovered
      ? [
          [
            "notCovered",
            ordered([
              ["pageData", description.notCovered.pageData],
              ["hosts", sortedMap(description.notCovered.hosts)],
              ["elsewhere", description.notCovered.elsewhere],
            ]),
          ] satisfies [string, unknown],
        ]
      : []),
    // Written only when true, so that a description kept before the key reads as it did.
    ...(description.withoutCookie === true
      ? [["withoutCookie", true] satisfies [string, unknown]]
      : []),
    ["dropped", description.dropped],
    ["operations", operations],
  ]);
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * Whether a call of the service `description` describes needs a cookie for the site in the call's
 * container (behaviour 24, decision 21): always, but when its recording sent none to the site's
 * own hosts (decision 57). Anything but `true` needs one, the safe direction.
 */
export function needsCookie(description: RecordedDescription) {
  return description.withoutCookie !== true;
}

/** A refusal while reading; caught at the top, so a check reads as one line. */
class Refusal extends Error {}

function refuse(reason: string): never {
  throw new Refusal(reason);
}

/**
 * Checks that `value` is a plain object with exactly `required` keys, and `optional` ones.
 */
function record(
  value: unknown,
  where: string,
  required: string[],
  optional: string[] = [],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    refuse(`${where} is not an object`);
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!required.includes(key) && !optional.includes(key)) {
      refuse(`${where} has an unknown key ${quote(key)}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(obj, key)) refuse(`${where} has no ${key}`);
  }
  return obj;
}

function count(value: unknown, where: string) {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    refuse(`${where} is not a whole number of 0 or more`);
  }
}

/**
 * What a recording did not cover (behaviour 69): three counts and at most NAMED_HOSTS hosts, each
 * held to a host name's characters, since a hand-edited file reaches the stop's notice, `:api`
 * and an agent's find.
 */
function checkNotCovered(value: unknown) {
  const nc = record(value, "notCovered", ["pageData", "hosts", "elsewhere"]);
  count(nc.pageData, "notCovered.pageData");
  count(nc.elsewhere, "notCovered.elsewhere");
  const hosts = record(nc.hosts, "notCovered.hosts", Object.keys(nc.hosts ?? {}));
  const names = Object.keys(hosts);
  if (names.length > NAMED_HOSTS) refuse(`notCovered.hosts names more than ${NAMED_HOSTS}`);
  for (const host of names) {
    if (!isHostName(host)) refuse("notCovered.hosts has a name that is not a host name");
    count(hosts[host], "notCovered.hosts");
    if (hosts[host] === 0) refuse("notCovered.hosts has a host with no request");
  }
}

function flag(value: unknown, where: string) {
  if (typeof value !== "boolean") refuse(`${where} is not true or false`);
}

/**
 * @param anyCase  names that differ only in case are one name, as header names are
 */
function names(
  value: unknown,
  where: string,
  ok: (s: string) => boolean,
  anyCase = false,
): string[] {
  if (!Array.isArray(value)) refuse(`${where} is not a list`);
  const seen = new Set();
  for (const name of value) {
    if (typeof name !== "string" || !ok(name)) {
      refuse(`${where} holds ${quote(name)}, which is not a name it can hold`);
    }
    // Stryker disable next-line MethodExpression: anyCase is for header names, ASCII tokens alone
    const key = anyCase ? name.toLowerCase() : name;
    if (seen.has(key)) refuse(`${where} holds ${quote(name)} twice`);
    seen.add(key);
  }
  return value;
}

function isTypeText(value: unknown) {
  if (typeof value !== "string") return false;
  const parts = value.split("|");
  let last = -1;
  for (const part of parts) {
    const i = JSON_TYPES.indexOf(part);
    if (i <= last) return false;
    last = i;
  }
  return true;
}

/**
 * Checks a map of field names to shapes at `level` (the fields of a body or a reply are level 1).
 * @param names  what a name at this level may be
 */
function fields(value: unknown, where: string, level: number, names: RegExp = FIELD_NAME) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    refuse(`${where} is not a map of field names`);
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_SHAPE_FIELDS) refuse(`${where} has more than ${MAX_SHAPE_FIELDS} names`);
  for (const key of keys) {
    // A map that a consumer copies with plain assignment would lose `__proto__` to its prototype.
    if (!names.test(key) || key === "__proto__") {
      refuse(`${where} has a field name it cannot hold`);
    }
    shape((value as Record<string, unknown>)[key], where, level);
  }
}

/**
 * Checks the shape of a value inside a container of `level`.
 */
function shape(value: unknown, where: string, level: number) {
  if (isTypeText(value)) return;
  if (typeof value !== "object" || value === null) refuse(`${where} holds a shape it cannot read`);
  if (level >= SHAPE_LEVELS) refuse(`${where} goes deeper than ${SHAPE_LEVELS} levels`);
  if (Array.isArray(value)) {
    if (value.length !== 1) refuse(`${where} holds a list shape without exactly one element`);
    shape(value[0], where, level + 1);
    return;
  }
  fields(value, where, level + 1);
}

/**
 * Why `host` cannot be a host name a description holds, or null.
 */
function hostProblem(host: unknown) {
  if (typeof host !== "string" || host.length === 0) return "is not a host name";
  if (host.length > 253) return "is longer than a host name can be";
  if (host !== host.toLowerCase()) return "is not in lower case";
  const labels = host.split(".");
  if (labels.length < 2) return "is not a host name with a dot";
  if (!labels.every((l) => LABEL.test(l))) return "is not a host name";
  // An IPv4 address, in any of the forms URL parsing accepts, ends in a number.
  // split always gives a last item.
  if (/^(?:0x[0-9a-f]*|\d+)$/.test(labels.at(-1)!)) return "is an IP address";
  if (isLocalHost(host)) return "is a local name";
  return null;
}

/**
 * Syntax only: a lower-case host name with a dot, not an IP address, not a local name. Whether
 * it is a registrable domain is the host's to check (`Services.eTLD.getBaseDomainFromHost`).
 */
export function siteProblem(site: unknown): string | null {
  const problem = hostProblem(site);
  return problem === null ? null : `site ${quote(site)} ${problem}`;
}

/**
 * Whether `host` is `site` or one of its subdomains, both lower case ASCII: a look-alike such
 * as `evilshop.example` is not an own host of `shop.example`. A site that `siteProblem` refuses
 * has no own host, so that a caller that did not check it cannot widen it to every name.
 */
export function isOwnHost(site: string, host: string) {
  if (typeof host !== "string" || host !== host.toLowerCase() || siteProblem(site) !== null) {
    return false;
  }
  return host === site || host.endsWith(`.${site}`);
}

type RouteOp = {
  method: string;
  host: string;
  path: string;
  graphql?: { name?: string | null } | null;
};

/**
 * An operation as a person reads it (recorded-apis behaviour 17): its method, its path template,
 * with its host in front only when that is not the site or its `www.` (a site's API host, such as
 * `api.shop.example`), and a GraphQL operation's name or "". A question names an operation this
 * way, since a person can check a method and a path against the address bar, and an id is a
 * slug Vimma made of them.
 * @returns method, where, GraphQL name
 */
export function routeOf(op: RouteOp, site: string): [string, string, string] {
  const where = op.host === site || op.host === `www.${site}` ? op.path : `${op.host}${op.path}`;
  return [op.method, where, op.graphql?.name ?? ""];
}

/**
 * Each id as `:mcp log` names it (behaviour 17): its method and path (routeOf), the id after it
 * when two ids share both, and the id alone when the proposal holds no route for it.
 */
export function routeTexts(
  ids: readonly string[],
  routes: readonly (readonly string[])[],
): Map<string, string> {
  const byId = new Map(routes.map(([id, method, where, name]) => [id, [method, where, name]]));
  const shown: Map<string, string> = new Map();
  for (const id of ids) {
    const r = byId.get(id);
    shown.set(id, r ? `${r[0]} ${r[1]}${r[2] ? ` ${r[2]}` : ""}` : id);
  }
  const counts = new Map();
  for (const t of shown.values()) counts.set(t, (counts.get(t) ?? 0) + 1);
  // One pass is enough: a path holds no space, so a text with its id after it has a word more
  // than any text without one, and ids are unique.
  for (const [id, t] of shown) if (counts.get(t) > 1 && t !== id) shown.set(id, `${t} ${id}`);
  return shown;
}

/**
 * What a question says of its writes (behaviour 26): `:api confirm`'s and a proposal's alike. In
 * the mode `start` a kept write runs under an agent's grant unless it reads as irreversible
 * (agent-one-question decision 7), which the words say, so that a keep is not agreed to on a
 * promise of questions.
 */
export const changesWord = (n: number, mode?: AskMode) =>
  `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} change${n === 1 ? "" : "s"}, ${changesAsked(n, mode)}`;

/** When changesWord's writes ask: every time, or in the mode `start` only some. */
export const changesAsked = (n: number, mode?: AskMode) =>
  mode === "start"
    ? `asked only if ${n === 1 ? "it deletes, sends" : "they delete, send"} or the like`
    : "asked each time";

/**
 * The days since 1970 of a "YYYY-MM-DD" that names a real day, or null.
 */
function dayNumber(day: unknown) {
  if (typeof day !== "string") return null;
  const m = DAY.exec(day);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  // Whatever rolls over (a day past its month's end, a month of 00 or past 12) changes the year
  // or the day's number, and Date.UTC reads a year below 100 as 19xx: the month needs no check.
  if (back.getUTCFullYear() !== y || back.getUTCDate() !== d) return null;
  return Math.round(t / 86400000);
}

/**
 * Whole days from `description.recorded` to `today` ("YYYY-MM-DD"), 0 when in the future or
 * either day cannot be read.
 */
export function describedAge(description: { recorded: string }, today: string): number {
  const from = dayNumber(description.recorded);
  const to = dayNumber(today);
  if (from === null || to === null) return 0;
  return Math.max(0, to - from);
}

/**
 * Checks `/a/{p1}/b/{p2}`: an absolute path without a query, a fragment, an escape, or an
 * empty, `.` or `..` segment, whose parameters are whole segments named p1, p2, … in order.
 */
function checkPath(path: unknown, where: string) {
  if (
    typeof path !== "string" ||
    path.length > MAX_PATH ||
    !path.startsWith("/") ||
    !PATH_CHARS.test(path) ||
    path.includes("//")
  ) {
    refuse(`${where} path is not an absolute path of plain characters`);
  }
  let n = 0;
  for (const segment of path.split("/")) {
    if (segment === "." || segment === "..") refuse(`${where} path has a . or .. segment`);
    if (!segment.includes("{") && !segment.includes("}")) continue;
    n += 1;
    if (segment !== `{p${n}}`) refuse(`${where} path names its parameters other than p1, p2, …`);
  }
}

type BodyFormatOp = {
  kind: string;
  body: RecordedBody | null;
  graphql?: { transport: string };
};

/**
 * The format of the body a call of `op` sends (behaviour 56), which its kept `Content-Type` must
 * name: a JSON object, or GraphQL by POST, is `json`; JSON the page sent as text/plain is `text`;
 * a form is `form`. Null when a call sends no body: none, one Vimma does not send, or GraphQL by
 * GET.
 */
export function bodyFormat(op: BodyFormatOp): BodyFormat | null {
  const body = op?.body;
  if (body?.type === "json") return body.contentType === "text/plain" ? "text" : "json";
  if (body?.type === "form") return "form";
  if (body === null && op.kind === "graphql" && op.graphql?.transport === "post") return "json";
  return null;
}

function checkBody(value: unknown, where: string) {
  if (value === null) return;
  // Stryker disable next-line OptionalChaining: a parsed value is never undefined, null went above
  const type = (value as Record<string, unknown>)?.type;
  if (type === "json") {
    const body = record(value, `${where} body`, ["type", "fields"], ["contentType", "list"]);
    if (Object.hasOwn(body, "list") && body.list !== true) {
      refuse(`${where} body has a list that is not true`);
    }
    const top =
      // Stryker disable next-line ArrayDeclaration: fields() refuses a non-map whatever the names
      typeof body.fields === "object" && body.fields !== null ? Object.keys(body.fields) : [];
    // A list's elements are kept by their names alone: a batch's indexes are an object's.
    fields(body.fields, `${where} body`, 1, isBatch(top) && !body.list ? /^\d+$/ : FIELD_NAME);
    if (Object.hasOwn(body, "contentType") && body.contentType !== "text/plain") {
      refuse(`${where} body has a contentType a JSON body is not sent with`);
    }
  } else if (type === "form") {
    const body = record(value, `${where} body`, ["type", "fields"]);
    fields(body.fields, `${where} body`, 1, FORM_NAME);
    if (!Object.values(body.fields as object).every((t) => t === "string")) {
      refuse(`${where} body is a form with a field that is not a string`);
    }
  } else if (type === "other") {
    const body = record(value, `${where} body`, ["type", "contentType"]);
    const ct = body.contentType;
    if (typeof ct !== "string" || !CONTENT_TYPE.test(ct)) {
      refuse(`${where} body has a contentType that is not a media type`);
    }
  } else {
    refuse(`${where} body is neither null nor a json, form or other body`);
  }
}

/**
 * Behaviour 67, as a kept description holds it: a GraphQL operation of unknown type that is
 * called by GET with its hash alone, which the recording calls a read only when every request
 * of it was so (recorded-shape.ts), since GraphQL over HTTP runs only queries from a GET.
 */
export function hashByGet(method: string, g: GraphqlShape) {
  return (
    g.type === "unknown" &&
    g.transport === "get" &&
    method === "GET" &&
    g.document === null &&
    typeof g.hash === "string"
  );
}

function checkGraphql(value: unknown, where: string) {
  const g = record(value, `${where} graphql`, GRAPHQL_KEYS);
  if (typeof g.name !== "string" || !GRAPHQL_NAME.test(g.name)) {
    refuse(`${where} graphql name is not a GraphQL name`);
  }
  if (!(GRAPHQL_TYPES as readonly unknown[]).includes(g.type)) {
    refuse(`${where} graphql type is not query, mutation, subscription or unknown`);
  }
  const vars = g.variables;
  if (typeof vars !== "object" || vars === null || Array.isArray(vars)) {
    refuse(`${where} graphql variables is not a map`);
  }
  const varNames = Object.keys(vars);
  if (varNames.length > MAX_SHAPE_FIELDS) {
    refuse(`${where} graphql variables has more than ${MAX_SHAPE_FIELDS} names`);
  }
  for (const name of varNames) {
    if (
      !GRAPHQL_NAME.test(name) ||
      name === "__proto__" ||
      !isTypeText((vars as Record<string, unknown>)[name])
    ) {
      refuse(`${where} graphql variables holds a name or a type it cannot read`);
    }
  }
  if (g.hash !== null && (typeof g.hash !== "string" || !HASH.test(g.hash))) {
    refuse(`${where} graphql hash is not null or 64 hex characters`);
  }
  if (g.document !== null && (typeof g.document !== "string" || g.document.length > MAX_DOCUMENT)) {
    refuse(`${where} graphql document is not null or a query document`);
  }
  if (g.transport !== "post" && g.transport !== "get") {
    refuse(`${where} graphql transport is not post or get`);
  }
}

type CheckedDerived = { header: string; from: Record<string, unknown> };

function checkDerived(value: unknown, where: string): CheckedDerived[] {
  if (!Array.isArray(value)) refuse(`${where} derived is not a list`);
  // One source for a header, as header names go in any case: two would leave which value a call
  // sends, and which source an export names, to the order of the list.
  const seen = new Set();
  return value.map((d) => {
    const entry = record(d, `${where} derived`, ["header", "from"]);
    if (tokenHeaderProblem(entry.header) !== null) {
      refuse(`${where} derived header is not a header name a page may set`);
    }
    // Stryker disable next-line MethodExpression: a header name a page may set is an ASCII token
    const key = (entry.header as string).toLowerCase();
    if (seen.has(key)) refuse(`${where} derived names ${quote(entry.header)} twice`);
    seen.add(key);
    checkSource(entry.from, `${where} derived`);
    return entry as CheckedDerived;
  });
}

/** A field path of one to three names. */
const isFieldPath = (field: unknown) => {
  // Stryker disable next-line ArrayDeclaration: PATH_PART refuses the mutant's name, with a space
  const parts = typeof field === "string" ? field.split(".") : [];
  return parts.length >= 1 && parts.length <= 3 && parts.every((p) => PATH_PART.test(p));
};

/**
 * A derived value's source: a cookie's name, or an operation's id and a field path of one to
 * three names; for a parameter (`site` given) also an entry of the page storage of one of the
 * site's own hosts, by its key and an optional field path (behaviour 71). A header never takes
 * a storage source: a header from page storage is often a bearer credential.
 * @param site  for a parameter's source
 */
function checkSource(src: unknown, where: string, site?: string) {
  if (
    site !== undefined &&
    typeof src === "object" &&
    src !== null &&
    Object.hasOwn(src, "storage")
  ) {
    const from = record(src, `${where} from`, ["storage", "host"], ["field"]);
    if (typeof from.storage !== "string" || !STORAGE_KEY.test(from.storage)) {
      refuse(`${where} from names no storage key`);
    }
    // hostProblem refuses anything but a string.
    if (hostProblem(from.host) !== null || !isOwnHost(site, from.host as string)) {
      refuse(`${where} from host ${quote(from.host)} is not one of ${site}'s own hosts`);
    }
    if (Object.hasOwn(from, "field") && !isFieldPath(from.field)) {
      refuse(`${where} field is not a path of one to three names`);
    }
  } else if (typeof src === "object" && src !== null && Object.hasOwn(src, "cookie")) {
    const from = record(src, `${where} from`, ["cookie"]);
    if (typeof from.cookie !== "string" || !COOKIE_NAME.test(from.cookie)) {
      refuse(`${where} from names no cookie`);
    }
  } else {
    const from = record(src, `${where} from`, ["operation", "field"]);
    if (typeof from.operation !== "string" || !RECORDED_ID.test(from.operation)) {
      refuse(`${where} from names no operation`);
    }
    if (!isFieldPath(from.field)) refuse(`${where} field is not a path of one to three names`);
  }
}

/** The places of a derived parameter, in the order a description lists them. */
const PARAM_PLACES = ["path", "query", "body"];

/**
 * An operation's derived parameters (behaviour 63): each a parameter of its own path, query or
 * JSON or form body's top level, named once in its place, with a source as a header's or an
 * entry of the site's page storage (behaviour 71).
 * @param op  checked already
 */
function checkDerivedParams(
  value: unknown,
  op: Record<string, unknown>,
  where: string,
  site: string,
): { from: Record<string, unknown> }[] {
  if (!Array.isArray(value)) refuse(`${where} derivedParams is not a list`);
  const body = op.body as RecordedBody | null;
  // A list body has no top-level field to derive (decision 53): its fields are its elements'.
  const fields =
    body && body.type !== "other" && !(body.type === "json" && body.list) ? body.fields : {};
  const holds: Record<string, (name: string) => boolean> = {
    path: (name) => /^p\d{1,3}$/.test(name) && String(op.path).includes(`{${name}}`),
    query: (name) => (op.query as string[]).includes(name),
    // A GraphQL operation's body is Vimma's wrapping: its variables are never derived.
    body: (name) => op.kind === "rest" && Object.hasOwn(fields, name),
  };
  const seen = new Set();
  const checked = value.map((d) => {
    const entry = record(d, `${where} derivedParams`, ["in", "name", "from"]);
    const place = entry.in;
    if (!(PARAM_PLACES as readonly unknown[]).includes(place)) {
      refuse(`${where} derivedParams in is not path, query or body`);
    }
    const name = entry.name;
    // Stryker disable next-line OptionalChaining: place is one of PARAM_PLACES, each in holds
    if (typeof name !== "string" || !holds[place as string]?.(name)) {
      refuse(
        `${where} derivedParams names ${typeof name === "string" ? quote(name) : "no name"}, ` +
          `which is not a ${place} parameter of it`,
      );
    }
    const key = `${place} ${name}`;
    if (seen.has(key)) refuse(`${where} derivedParams names ${quote(name)} twice`);
    seen.add(key);
    checkSource(entry.from, `${where} derivedParams`, site);
    return entry as { from: Record<string, unknown> };
  });
  // A call reads at most this many entries of one page (recorded-derive.ts MAX_STORAGE_KEYS).
  const keysByHost: Map<unknown, Set<unknown>> = new Map();
  for (const { from } of checked) {
    if (!Object.hasOwn(from, "storage")) continue;
    const keys = keysByHost.get(from.host) ?? new Set();
    keys.add(from.storage);
    keysByHost.set(from.host, keys);
    if (keys.size > MAX_STORAGE_KEYS_READ) {
      refuse(`${where} derivedParams reads more than ${MAX_STORAGE_KEYS_READ} entries of one page`);
    }
  }
  return checked;
}

/**
 * Checks one operation of `site`, and returns the operations its derived values read from.
 */
function checkOperation(value: unknown, site: string, index: number) {
  const op = record(
    value,
    `operation ${index + 1}`,
    OPERATION_KEYS.filter(
      (k) =>
        k !== "graphql" &&
        k !== "accept" &&
        k !== "contentType" &&
        k !== "failed" &&
        k !== "created" &&
        k !== "derivedParams" &&
        k !== "paging",
    ),
    ["graphql", "accept", "contentType", "failed", "created", "derivedParams", "paging"],
  );
  if (typeof op.id !== "string" || !RECORDED_ID.test(op.id)) {
    refuse(`operation ${index + 1} has an id that is not 1 to 100 of A-Z a-z 0-9 _ . / : -`);
  }
  const where = `operation ${op.id}`;
  if (op.kind !== "rest" && op.kind !== "graphql") refuse(`${where} kind is not rest or graphql`);
  flag(op.read, `${where} read`);
  flag(op.callable, `${where} callable`);
  if (typeof op.method !== "string" || !METHOD.test(op.method)) {
    refuse(`${where} method is not an upper-case method`);
  }
  if (FORBIDDEN_METHODS.includes(op.method)) refuse(`${where} method ${op.method} is forbidden`);
  for (const key of ["host", "from"]) {
    const host = op[key];
    const problem = hostProblem(host);
    if (problem !== null) refuse(`${where} ${key} ${quote(host)} ${problem}`);
    if (!isOwnHost(site, host as string)) {
      refuse(`${where} ${key} ${quote(host)} is not a host of ${site}`);
    }
  }
  checkPath(op.path, where);
  names(op.query, `${where} query`, (s) => QUERY_NAME.test(s));
  // Decision 74: a name the call requires, so only a paging name the operation's query holds.
  if (Object.hasOwn(op, "paging")) {
    const query = op.query as string[];
    const paging = names(op.paging, `${where} paging`, (s) => query.includes(s) && pagingName(s));
    if (paging.length === 0) refuse(`${where} paging is empty`);
  }
  names(op.headers, `${where} headers`, (s) => tokenHeaderProblem(s) === null, true);
  // Held to behaviour 56's rule again, as the recorder kept it: a description is a file of the
  // user's folder, and what it names is sent.
  if (
    Object.hasOwn(op, "accept") &&
    (typeof op.accept !== "string" || keptMediaType(op.accept, { list: true }) !== op.accept)
  ) {
    refuse(`${where} accept is not a media type Vimma keeps`);
  }
  checkBody(op.body, where);
  // Behaviour 56 again: a type only for a body a call sends, and of the format it was read as.
  if (Object.hasOwn(op, "contentType")) {
    const format = bodyFormat(op as unknown as RecordedOperation);
    if (format === null) refuse(`${where} has a contentType but sends no body`);
    if (
      typeof op.contentType !== "string" ||
      keptBodyType(op.contentType, format as BodyFormat) !== op.contentType
    ) {
      refuse(`${where} contentType is not a media type Vimma keeps for its body`);
    }
  }
  // A GET or HEAD sends no body: one in the file would be sent as a read, unasked.
  if (op.body !== null && (op.method === "GET" || op.method === "HEAD")) {
    refuse(`${where} is a ${op.method} with a body`);
  }
  if (op.kind === "graphql") {
    if (!Object.hasOwn(op, "graphql")) refuse(`${where} is graphql without its graphql shape`);
    checkGraphql(op.graphql, where);
    const g = op.graphql as GraphqlShape;
    if (op.callable && g.hash === null && g.document === null) {
      refuse(`${where} is callable with neither a graphql hash nor a document`);
    }
    // A mutation, a subscription or an unknown type is a write however it is sent, even by GET,
    // but for a hash that was only ever sent by GET (behaviour 67).
    if (op.read && g.type !== "query" && !hashByGet(op.method, g)) {
      refuse(`${where} is a read but its graphql type is ${g.type}`);
    }
  } else if (Object.hasOwn(op, "graphql")) {
    refuse(`${where} is rest but has a graphql shape`);
  }
  if (!Number.isSafeInteger(op.status) || Number(op.status) < 100 || Number(op.status) > 599) {
    refuse(`${where} status is not an HTTP status`);
  }
  for (const key of ["failed", "created"]) {
    if (Object.hasOwn(op, key) && op[key] !== true) refuse(`${where} ${key} is not true`);
  }
  if (op.replyTop !== "object" && op.replyTop !== "array" && op.replyTop !== "other") {
    refuse(`${where} replyTop is not object, array or other`);
  }
  fields(op.reply, `${where} reply`, 1);
  if (op.replyTop !== "object" && Object.keys(op.reply as object).length > 0) {
    refuse(`${where} reply has fields although replyTop is ${op.replyTop}`);
  }
  names(op.replyAlways, `${where} replyAlways`, (s) => FIELD_NAME.test(s));
  count(op.seen, `${where} seen`);
  return {
    id: op.id,
    read: op.read,
    derived: [
      ...checkDerived(op.derived, where),
      ...(Object.hasOwn(op, "derivedParams")
        ? checkDerivedParams(op.derivedParams, op, where, site)
        : []),
    ],
  };
}

/**
 * Reads the text of `apis/<name>.recorded.json`. Never throws. Refuses, with a one-line reason:
 * text over MAX_DESCRIPTION_CHARS, not JSON, format other than 1, an unknown key at any level, a
 * value of the wrong type, a host or `from` that is not an own host of `site`, a duplicate or
 * malformed id, a `derived` that names an operation the description does not hold or a write.
 */
export function readDescription(
  text: string,
): { description: RecordedDescription } | { error: string } {
  try {
    if (typeof text !== "string") refuse("the description is not text");
    if (text.length > MAX_DESCRIPTION_CHARS) {
      refuse(`the description is too long (over ${MAX_DESCRIPTION_CHARS} characters)`);
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      refuse("the description is not JSON");
    }
    const d = record(value, "the description", TOP_KEYS, [
      "telemetry",
      "notCovered",
      "withoutCookie",
    ]);
    if (d.format !== DESCRIPTION_FORMAT) refuse(`format is not ${DESCRIPTION_FORMAT}`);
    const problem = siteProblem(d.site);
    if (problem !== null) refuse(problem);
    const site = d.site as string;
    if (dayNumber(d.recorded) === null) refuse("recorded is not a day written YYYY-MM-DD");
    count(d.excluded, "excluded");
    if (Object.hasOwn(d, "telemetry")) count(d.telemetry, "telemetry");
    if (Object.hasOwn(d, "notCovered")) checkNotCovered(d.notCovered);
    if (Object.hasOwn(d, "withoutCookie") && d.withoutCookie !== true) {
      refuse("withoutCookie is not true");
    }
    count(d.dropped, "dropped");
    if (!Array.isArray(d.operations)) refuse("operations is not a list");
    if (d.operations.length > MAX_RECORDED_OPERATIONS) {
      refuse(`operations holds more than ${MAX_RECORDED_OPERATIONS}`);
    }
    const reads: Map<string, boolean> = new Map();
    const checked = d.operations.map((op, i) => {
      const c = checkOperation(op, site, i);
      if (reads.has(c.id)) refuse(`operation ${c.id} is a duplicate id`);
      reads.set(c.id, c.read === true);
      return c;
    });
    for (const c of checked) {
      for (const { from } of c.derived) {
        if (!("operation" in from)) continue;
        const source = from.operation as string;
        if (!reads.has(source)) {
          refuse(`operation ${c.id} derives a value from ${source}, which it does not hold`);
        }
        if (!reads.get(source)) {
          refuse(`operation ${c.id} derives a value from ${source}, which is not a read`);
        }
      }
    }
    return { description: d as unknown as RecordedDescription };
  } catch (e) {
    if (e instanceof Refusal) return { error: e.message.replace(/\s+/g, " ") };
    return { error: "the description cannot be read" };
  }
}
