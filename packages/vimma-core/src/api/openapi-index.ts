/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The converter of agent APIs (docs/specs/agent-apis.md, decisions 10, 12, 14 and 45): a
 * service's OpenAPI 3.0 or 3.1 description, or a Swagger 2.0 one lifted to 3.0
 * (swagger-lift.ts), in, a compact operation index out, and the search vimma_api_find runs
 * over it.
 *
 * A description is a file from the network that anyone can publish or mirror with one line
 * changed, so nothing in it is trusted:
 * - it is read only through own properties (`own`), so `__proto__` or `constructor` are ordinary
 *   keys, and nothing from it is ever used as a key to assign;
 * - every walk is bounded: references are followed MAX_REF_HOPS times in a row and schemas
 *   rendered SCHEMA_LEVELS deep, with a character budget, so a cycle or a deep nest ends;
 * - ids, tags, paths and parameter names are kept only when printable and short, so a line of a
 *   result cannot carry a paragraph of instructions; summaries and descriptions are one line,
 *   cut, without controls or markup, and reach the agent inside the untrusted-content delimiters
 *   (the caller's job).
 *
 * The index is plain JSON-able data, since it is built in a worker, posted back and cached on
 * disk (decision 9); `INDEX_VERSION` keys that cache. `only` and `read_ops` are the user's and
 * change without a new download, so they apply to a built index (`selectOperations`, `isRead`)
 * rather than being built in.
 */

import { liftSwagger } from "./swagger-lift.ts";

import type { RecordedCall } from "./recorded-index.ts";

/** Bumped whenever the index's shape or content changes, so a cached index is built again. */
export const INDEX_VERSION = 7;
/** The longest description text read (GitHub's, the largest measured, is 14.28 MB). */
export const MAX_DESCRIPTION_CHARS = 32 * 1024 * 1024;
/** Operations kept from one description (GitHub's has 1,281); the rest are left out. */
export const MAX_OPERATIONS = 5000;
/**
 * The most characters of JSON an index takes. Shared references cost nothing in a description,
 * so without a bound a 0.6 MB description could make a 120 MB index; GitHub's whole index is
 * 1.2 MB. Operations past it are left out, and the index says it was truncated.
 */
export const MAX_INDEX_CHARS = 8 * 1024 * 1024;
/** Lines one search returns (behaviour 10). */
export const FIND_LIMIT = 8;
/** Characters of an operation's summary (behaviour 10). */
export const SUMMARY_CHARS = 80;
/** The longest signature of one operation (behaviour 10). */
export const SIGNATURE_CHARS = 6000;
/** How deep a body's schema is shown in a signature (behaviour 10). */
export const SCHEMA_LEVELS = 3;

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];
const MAX_ID = 100;
const MAX_NAME = 64;
const MAX_TAG = 40;
const MAX_TAGS = 10;
const MAX_PATH = 512;
const MAX_PARAMS = 100;
const MAX_FIELDS = 200;
const MAX_ENUM = 20;
const MAX_ENUM_VALUE = 40;
const MAX_DESCRIPTION = 120;
const MAX_SERVERS = 10;
/** The longest server address kept. */
export const MAX_SERVER = 300;
/** Variables of one server template kept, and the values of one variable's `enum`. */
export const MAX_VARIABLES = 8;
export const MAX_VARIABLE_VALUES = 20;
/**
 * A variable's value that may stand in a host or a port: letters, digits, `-` and `.`, at most
 * 63 characters, so no value can carry a `/`, `@` or `:` that would move the host elsewhere.
 */
const HOST_VALUE = /^[a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?$/i;
const MAX_REF_HOPS = 8;
const MAX_REF = 512;
const MAX_ALTERNATIVES = 8;
const MAX_MERGED = 16;
/**
 * The alternatives of a oneOf or anyOf body kept (behaviour 78): Cloudflare's DNS record body
 * has 21 and Vercel's largest 23, most bodies 2 to 6. Each keeps VARIANT_FIELDS names for the line, and its label
 * (a title, a discriminator's values or a schema's name) is at most VARIANT_LABEL characters.
 */
const MAX_VARIANTS = 24;
const VARIANT_FIELDS = 10;
const VARIANT_LABEL = 60;
/** Alternatives read from one list, so that a list of thousands costs no more than this. */
const ALTERNATIVES_READ = 64;
/** Discriminator values named in one label before "+N more". */
const LABEL_VALUES = 3;
/**
 * A path key's fixed query (`/responses?beta=true`, behaviour 78): at most MAX_FIXED_QUERY
 * pairs of RFC 3986 unreserved characters, so a pair reads the same encoded or not and cannot
 * add another; a fragment (`#add_shared_link`) is a word of the same characters, and dropped.
 */
export const MAX_FIXED_QUERY = 4;
export const FIXED_QUERY = /^[\w.~-]{1,64}$/;
/** Names listed in one line before "+N more". */
const LINE_NAMES = 20;
/** Characters of a find's line that a body of alternatives names them in (behaviour 78). */
const LINE_BODY_CHARS = 1000;
const MAX_QUERY = 200;
const MAX_QUERY_WORDS = 10;

/** Printable ASCII without spaces: body field names. */
const NAME = /^[\x21-\x7e]+$/;
/** Operation ids: letters, digits and `_ . / : -`, as GitHub's and Stripe's are. */
const ID = /^[\w./:-]+$/;
/**
 * Path and query parameter names: letters, digits and `_ . - [ ] $ @ : ~`, nothing an address
 * gives a meaning to (`& = # ? / % +`), so a name can be put in an address as it is.
 */
const PARAM_NAME = /^[\w.\-[\]$@:~]+$/;
/**
 * A header value Vimma sends from a description (behaviour 52): 1 to 256 printable ASCII
 * characters, so no line break can start another header and none is empty, which Necko drops.
 */
const HEADER_VALUE = /^[\x20-\x7e]{1,256}$/;
/** Printable ASCII with spaces: tags. */
const TAG = /^[\x20-\x7e]+$/;
/** What a path may hold: printable ASCII without space, `?`, `#` or a backslash. */
const PATH_CHARS = /^\/[\x21-\x22\x24-\x3e\x40-\x5b\x5d-\x7e]*$/;
/** Controls, format characters (bidi overrides), line separators and lone surrogates. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
const MARKUP = /<[^<>]{0,200}>/g;

/** The versions the converter reads, as a refusal names them. */
const READS = "Vimma reads Swagger 2.0 and OpenAPI 3.0 and 3.1 descriptions only.";

/** A description the converter refuses, with a message for the user or the agent. */
export class OpenApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenApiError";
  }
}

export type Param = { name: string; in: "path" | "query"; required: boolean; type: string };
export type Field = { name: string; required: boolean };
/**
 * One alternative of a oneOf or anyOf body (behaviour 78): its title or discriminator values
 * ("" without either), its type in a few words, and the fields it adds to the body's.
 */
export type Variant = { label: string; type: string; fields: Field[]; moreFields: number };
/**
 * An operation's request body. `fields`: those every body has; `variants`: for a oneOf or anyOf
 * body, its alternatives, at most MAX_VARIANTS, and `moreVariants` the number left out; `list`: a
 * recorded JSON body that is a list of objects, each with `fields` (recorded-apis decision 53).
 */
export type Body = {
  media: "json" | "form" | "other";
  contentType: string;
  required: boolean;
  fields: Field[];
  moreFields: number;
  variants?: Variant[];
  moreVariants?: number;
  list?: true;
};
export type QueryPair = { name: string; value: string };
/**
 * One operation of the index. `idempotencyKey`: it declares an `Idempotency-Key` header, which
 * Vimma sends (behaviour 51); `headers`: the header parameters it requires (behaviour 52);
 * `servers`: the addresses its own `servers`, or its path's, name in place of the description's
 * (behaviour 54), absolute or a path on the description's origin, each with its variables (none
 * for a plain address); absent when it names none; `fixedQuery`: the `?name=value` pairs of its
 * path key, which Vimma sends first in the query (behaviour 78); `recorded`: what an operation
 * of a recorded service needs besides the index (recorded-index.ts).
 */
export type Operation = {
  id: string;
  declared: boolean;
  method: string;
  path: string;
  summary: string;
  tags: string[];
  params: Param[];
  body: Body | null;
  signature: string;
  idempotencyKey?: true;
  headers?: Header[];
  servers?: ServerTemplate[];
  fixedQuery?: QueryPair[];
  recorded?: RecordedCall;
};
/**
 * A header an operation requires, and the value Vimma sends in it: its one allowed value or its
 * default, or null when the description leaves it open.
 */
export type Header = { name: string; value: string | null };
/**
 * One of the description's securitySchemes: how a request signs in, and the header's or the
 * query parameter's name ("" for any other kind, or a name that is not kept).
 */
export type Scheme = {
  kind: "bearer" | "header" | "query" | "basic" | "oauth" | "other";
  name: string;
};
/**
 * A server address with `{variables}` (agent-apis behaviour 54): each variable's `enum` values
 * that can stand in a host, or null for a variable without an `enum`.
 */
export type ServerTemplate = { url: string; variables: Record<string, string[] | null> };
export type ApiIndex = {
  version: number;
  openapi: string;
  title: string;
  servers: string[];
  templates: ServerTemplate[];
  schemes: Scheme[];
  operations: Operation[];
  dropped: number;
  truncated: boolean;
};

/** The most securitySchemes kept: real descriptions declare one to three. */
export const MAX_SCHEMES = 16;
/**
 * A scheme's header or query parameter name as kept: an RFC 9110 token of at most 64 characters,
 * so the name a question shows is one word with nothing to escape.
 */
export const SCHEME_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * `obj[key]` when `obj` is a plain object that has `key` as its own property: never a value
 * from a prototype.
 */
const own = (obj: unknown, key: string) =>
  isObj(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;

const short = (v: unknown, max: number, re: RegExp) =>
  typeof v === "string" && v.length <= max && v.length > 0 && re.test(v);

/** `s` cut to `max` code points, ending with … when cut. */
function cut(s: string, max: number) {
  // Stryker disable next-line ConditionalExpression,EqualityOperator,MethodExpression: the head
  // only bounds the work: 2 * max + 2 units hold more than max code points, so the cut is the same
  const chars = Array.from(s.length > max * 2 + 2 ? s.slice(0, max * 2 + 2) : s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

/**
 * Text from the description as one line of at most `max` characters: markup, controls and
 * format characters removed, whitespace collapsed. Only the head of a long string is read.
 */
function oneLine(v: unknown, max: number) {
  if (typeof v !== "string") return "";
  const head = v.length > max * 8 + 400 ? v.slice(0, max * 8 + 400) : v;
  const flat = head.replace(MARKUP, " ").replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
  return cut(flat, max);
}

/**
 * The first sentence of a description, for an operation without a summary.
 */
function firstSentence(v: unknown) {
  const line = oneLine(v, SUMMARY_CHARS * 2);
  const end = line.search(/[.!?](\s|$)/);
  return cut(end >= 0 ? line.slice(0, end + 1) : line, SUMMARY_CHARS);
}

/**
 * `s` cut to at most `max` UTF-16 units ending with …, never splitting a surrogate pair.
 */
function cutUnits(s: string, max: number) {
  if (s.length <= max) return s;
  let end = max - 1;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${s.slice(0, end)}…`;
}

/**
 * The node a local reference names, following references to references at most MAX_REF_HOPS
 * times; `null` for a reference that does not resolve (remote, malformed, missing, a loop).
 * A node that is not a reference is returned as it is.
 */
function deref(root: unknown, node: unknown) {
  let at = node;
  for (let hop = 0; hop <= MAX_REF_HOPS; hop++) {
    const ref = own(at, "$ref");
    if (ref === undefined) return at;
    if (typeof ref !== "string" || ref.length > MAX_REF || !ref.startsWith("#/")) return null;
    let target: unknown = root;
    for (const raw of ref.slice(2).split("/")) {
      const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
      // RFC 6901 reads a number as a list's element: PagerDuty's alternatives refer to another
      // schema's `oneOf/0`. A list has no other key that could resolve.
      target = Array.isArray(target)
        ? // Stryker disable next-line LogicalOperator: Object.hasOwn decides alone for a list
          // JSON.parse makes: within MAX_DESCRIPTION_CHARS no list reaches a ten-digit index, and
          // its own key `length` reads as list[NaN], undefined, as a missing element does
          /^(?:0|[1-9]\d{0,8})$/.test(key) && Object.hasOwn(target, key)
          ? target[Number(key)]
          : undefined
        : own(target, key);
      if (target === undefined) return null;
    }
    at = target;
  }
  return null;
}

/**
 * The last part of a reference, as a short name for "unresolved reference".
 */
function refName(node: unknown) {
  const ref = own(node, "$ref");
  const last = typeof ref === "string" ? ref.slice(0, MAX_REF).split("/").pop() : "";
  return short(last, MAX_NAME, NAME) ? last : "?";
}

/**
 * A path's template parameter names, or `null` when the path is not a plain template: it must
 * start with `/`, hold only printable ASCII without space, `?`, `#` or `\`, no `.` or `..`
 * segment, and braces only around a valid name, each name once.
 */
export function pathTemplate(path: string) {
  if (path.length > MAX_PATH || !PATH_CHARS.test(path)) return null;
  // Encoded dots, slashes and backslashes are what a URL parser or a server decodes into a step
  // out of `base` (`%2e%2e`, `%2f`), so they are refused anywhere in a path.
  if (/%(?:2e|2f|5c)/i.test(path)) return null;
  const names: string[] = [];
  const segments = path.slice(1).split("/");
  for (const [i, segment] of segments.entries()) {
    // `//` would make the path a host for a URL parser; `..;` is `..` to Tomcat and Spring.
    if (segment === "" && i < segments.length - 1) return null;
    const plain = segment.split(";")[0];
    if (plain === "." || plain === "..") return null;
    const rest = segment.replace(/\{([^{}]*)\}/g, (_, name) => {
      names.push(name);
      // Stryker disable next-line StringLiteral: only a brace left in `rest` is checked, and no
      // stand-in has one
      return "";
    });
    if (rest.includes("{") || rest.includes("}")) return null;
  }
  for (const [i, name] of names.entries()) {
    if (!short(name, MAX_NAME, PARAM_NAME) || names.indexOf(name) !== i) return null;
  }
  return names;
}

/**
 * A path key as a path, its fixed query and no fragment (behaviour 78, decision 63): Box tells
 * several operations of one path apart by a fragment (`/files/{file_id}#add_shared_link`),
 * which no request carries, and OpenAI marks beta operations with a query
 * (`/responses?beta=true`), which every request of the operation must carry. `null` for a key
 * whose query or fragment is anything else: a pair without a value, a repeated name, more than
 * MAX_FIXED_QUERY pairs, or a character outside FIXED_QUERY.
 */
export function splitPathKey(key: string): { path: string; query: QueryPair[] } | null {
  if (key.length > MAX_PATH) return null;
  const hash = key.indexOf("#");
  if (hash >= 0 && !FIXED_QUERY.test(key.slice(hash + 1))) return null;
  const head = hash >= 0 ? key.slice(0, hash) : key;
  const mark = head.indexOf("?");
  if (mark < 0) return { path: head, query: [] };
  const pairs = head.slice(mark + 1).split("&");
  if (pairs.length > MAX_FIXED_QUERY) return null;
  const query: QueryPair[] = [];
  for (const pair of pairs) {
    const [name = "", value = "", ...rest] = pair.split("=");
    if (rest.length > 0 || !FIXED_QUERY.test(name) || !FIXED_QUERY.test(value)) return null;
    // In any case, since some servers read names without it.
    if (query.some((q) => q.name.toLowerCase() === name.toLowerCase())) return null;
    query.push({ name, value });
  }
  return { path: head.slice(0, mark), query };
}

/**
 * An operation's path as a find shows it: with its fixed query, which tells OpenAI's beta
 * operations from the others of the same path.
 */
export const shownPath = (op: Pick<Operation, "path" | "fixedQuery">) =>
  op.fixedQuery?.length
    ? `${op.path}?${op.fixedQuery.map((q) => `${q.name}=${q.value}`).join("&")}`
    : op.path;

/**
 * A schema's type in a few words: `string (date-time)`, `string | null`, `array of string`,
 * `string | integer`, `object`.
 */
function typeOf(root: unknown, node: unknown, depth = 0): string {
  const schema = deref(root, node);
  if (schema === null) return `(unresolved reference ${refName(node)})`;
  if (!isObj(schema)) return "any";
  const alternatives = own(schema, "oneOf") ?? own(schema, "anyOf");
  if (Array.isArray(alternatives) && alternatives.length > 0 && depth < 2) {
    const kinds: string[] = alternatives
      .slice(0, MAX_ALTERNATIVES)
      .map((a) => typeOf(root, a, depth + 1));
    const more = alternatives.length > MAX_ALTERNATIVES ? " | …" : "";
    return [...new Set(kinds)].join(" | ") + more;
  }
  const raw = own(schema, "type");
  const types = (Array.isArray(raw) ? raw.slice(0, MAX_ALTERNATIVES) : [raw]).filter((t) =>
    short(t, 20, /^[a-z]+$/),
  );
  if (own(schema, "nullable") === true && !types.includes("null")) types.push("null");
  if (types.length === 0) {
    if (isObj(own(schema, "properties")) || Array.isArray(own(schema, "allOf")))
      types.push("object");
    else if (own(schema, "items") !== undefined) types.push("array");
  }
  if (types.length === 0) return "any";
  const format = own(schema, "format");
  return types
    .map((t: string) => {
      if (t === "array" && depth < 2)
        return `array of ${typeOf(root, own(schema, "items"), depth + 1)}`;
      if (short(format, 20, /^[\w.-]+$/) && t !== "null") return `${t} (${format})`;
      return t;
    })
    .join(" | ");
}

/**
 * A schema's allowed values as `, one of: a, b, c`, or "".
 */
function enumOf(root: unknown, node: unknown) {
  const values = own(deref(root, node), "enum");
  if (!Array.isArray(values) || values.length === 0) return "";
  const shown = values
    .slice(0, MAX_ENUM)
    .map((v) => (v === null || typeof v !== "object" ? oneLine(String(v), MAX_ENUM_VALUE) : "…"))
    .map((v) => (v === "" ? '""' : v));
  const more = values.length > MAX_ENUM ? `, +${values.length - MAX_ENUM} more` : "";
  return `, one of: ${shown.join(", ")}${more}`;
}

export type Prop = { name: string; schema: unknown; required: boolean };

/**
 * The properties already worked out for a schema node, per description: a schema shared by
 * reference across thousands of operations is read once (buildIndex makes and drops it).
 */
const PROPERTIES: WeakMap<object, WeakMap<object, Prop[]>> = new WeakMap();

/** Keys read from an object, per description, so a wide object shared by reference is read once. */
const KEYS_READ = 400;
const KEYS: WeakMap<object, WeakMap<object, string[]>> = new WeakMap();

/**
 * Up to `max` (at most KEYS_READ) own keys of `obj`. A wide object in dictionary mode costs its
 * whole size to enumerate even when the loop stops early, so the keys are kept per description.
 */
function someKeys(root: unknown, obj: Record<string, unknown>, max: number) {
  const memo = isObj(root) ? KEYS.get(root) : undefined;
  // Stryker disable next-line OptionalChaining: buildIndex registers a map for each description
  // before it walks it, so `memo` is always there
  let keys = memo?.get(obj);
  if (!keys) {
    keys = [];
    for (const key in obj) {
      if (keys.length >= KEYS_READ) break;
      if (Object.hasOwn(obj, key)) keys.push(key);
    }
    // Stryker disable next-line OptionalChaining: as above, `memo` is always there
    memo?.set(obj, keys);
  }
  return keys.slice(0, max);
}

/**
 * A schema's properties with whether each is required, merged from its `allOf` members (at most
 * MAX_MERGED schemas, so a shared or nested allOf cannot multiply the work).
 */
function propertiesOf(root: unknown, node: unknown): Prop[] {
  // Keyed by the schema a reference names, since each use of it is a separate `$ref` object.
  const schema = deref(root, node);
  const memo = isObj(root) && isObj(schema) ? PROPERTIES.get(root) : undefined;
  const known = memo?.get(schema as object);
  if (known) return known;
  const found = readProperties(root, schema);
  memo?.set(schema as object, found);
  return found;
}

/**
 * propertiesOf's work, uncached.
 */
function readProperties(root: unknown, node: unknown): Prop[] {
  const out: Map<string, Prop> = new Map();
  const required: Set<string> = new Set();
  const queue = [node];
  for (let visited = 0; queue.length > 0 && visited < MAX_MERGED; visited++) {
    const schema = deref(root, queue.shift());
    if (!isObj(schema)) continue;
    const req = own(schema, "required");
    if (Array.isArray(req)) {
      for (const r of req.slice(0, MAX_FIELDS)) if (typeof r === "string") required.add(r);
    }
    const props = own(schema, "properties");
    if (isObj(props)) {
      for (const name of someKeys(root, props, KEYS_READ)) {
        if (out.size >= MAX_FIELDS) break;
        if (!short(name, MAX_NAME, NAME) || out.has(name)) continue;
        // Stryker disable next-line BooleanLiteral: every property's `required` is set from the
        // merged list below
        out.set(name, { name, schema: props[name], required: false });
      }
    }
    const all = own(schema, "allOf");
    // Stryker disable next-line MethodExpression: the walk visits MAX_MERGED schemas at most, in
    // the order queued, so a longer queue holds nothing more that it reads
    if (Array.isArray(all)) queue.push(...all.slice(0, MAX_MERGED));
  }
  return [...out.values()].map((p) => ({ ...p, required: required.has(p.name) }));
}

/**
 * Appends a schema's properties as indented lines, `level` deep, while `lines` stays within the
 * signature's budget. Properties of an array's items are shown under the array.
 */
function renderProperties(
  root: unknown,
  node: unknown,
  level: number,
  lines: string[],
  used: { chars: number },
  indent = 0,
) {
  if (level > SCHEMA_LEVELS) return;
  let schema = deref(root, node);
  for (let i = 0; i < 2 && isObj(schema) && own(schema, "items") !== undefined; i++) {
    schema = deref(root, own(schema, "items"));
  }
  renderList(root, propertiesOf(root, schema), level, lines, used, indent);
}

/**
 * renderProperties' lines for a list of properties, each `indent` levels further in than its
 * depth, as an alternative's fields are under its own line (behaviour 78).
 */
function renderList(
  root: unknown,
  props: Prop[],
  level: number,
  lines: string[],
  used: { chars: number },
  indent = 0,
) {
  for (const p of props) {
    if (used.chars > SIGNATURE_CHARS) return;
    const description = oneLine(own(deref(root, p.schema), "description"), MAX_DESCRIPTION);
    const line =
      `${"  ".repeat(level + indent)}${p.name}${p.required ? "*" : ""} ${typeOf(root, p.schema)}` +
      `${enumOf(root, p.schema)}${description ? ` — ${description}` : ""}`;
    lines.push(line);
    // Stryker disable next-line ArithmeticOperator: every counted line follows another, so the
    // text is never shorter than the count; a lower count only adds lines past cutUnits' cut
    used.chars += line.length + 1;
    renderProperties(root, p.schema, level + 1, lines, used, indent);
  }
}

/** A parameter with what its signature line shows besides the index's. */
type SchemaParam = Param & { schema: unknown; description: string };

/**
 * An operation's parameters, path-level ones first and an operation's own replacing them by
 * name and place; `null` when a parameter the operation needs could never be sent (a path
 * parameter or a required one whose name is not printable and short).
 */
function paramsOf(root: unknown, itemParams: unknown, opParams: unknown, template: string[]) {
  const byKey: Map<string, SchemaParam> = new Map();
  for (const list of [itemParams, opParams]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list.slice(0, MAX_PARAMS * 2)) {
      const p = deref(root, raw);
      if (!isObj(p)) continue;
      const place = own(p, "in");
      if (place !== "path" && place !== "query" && place !== "header" && place !== "cookie") {
        continue;
      }
      // The agent sets no header (decision 8): header parameters are Vimma's (requiredHeaders).
      if (place === "header") continue;
      const name = own(p, "name");
      const required = place === "path" || own(p, "required") === true;
      if (!short(name, MAX_NAME, PARAM_NAME)) {
        if (required) return null;
        continue;
      }
      // Stryker disable next-line StringLiteral: paramsOf returns path and query parameters only,
      // so a cookie one is left out either way
      if (place === "cookie") continue;
      if (place === "path" && !template.includes(name as string)) continue;
      const schema = own(p, "schema");
      byKey.set(`${place} ${name}`, {
        name: name as string,
        in: place,
        required,
        type: typeOf(root, schema),
        schema,
        description: oneLine(own(p, "description"), MAX_DESCRIPTION),
      });
    }
  }
  // A template name the operation does not declare is still a parameter it needs.
  for (const name of template) {
    if (!byKey.has(`path ${name}`)) {
      byKey.set(`path ${name}`, {
        name,
        in: "path",
        required: true,
        type: "string",
        schema: undefined,
        description: "",
      });
    }
  }
  const all = [...byKey.values()];
  const path = all.filter((p) => p.in === "path");
  const query = all.filter((p) => p.in === "query");
  // `args` holds path and query arguments by name alone, so a name in both is ambiguous.
  if (query.some((q) => template.includes(q.name))) return null;
  if (query.length > MAX_PARAMS - path.length) {
    if (query.slice(MAX_PARAMS - path.length).some((p) => p.required)) return null;
    query.length = Math.max(0, MAX_PARAMS - path.length);
  }
  return [...path, ...query];
}

/**
 * The value a header parameter's schema fixes (behaviour 52, decision 45): its one allowed
 * value, or its default, as text; null when it leaves the value open, or fixes one no header
 * line can carry as it is (not printable ASCII, longer than 256, not a string, number or
 * boolean).
 */
function fixedValue(root: unknown, schema: unknown) {
  const s = deref(root, schema);
  const allowed = own(s, "enum");
  const value = Array.isArray(allowed) && allowed.length === 1 ? allowed[0] : own(s, "default");
  const text =
    typeof value === "string"
      ? value
      : typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
        ? String(value)
        : null;
  return text !== null && HEADER_VALUE.test(text) ? text : null;
}

/**
 * The header parameters an operation requires (behaviour 52), path-level ones first and an
 * operation's own replacing them by name in any case, each with the value fixedValue finds;
 * `Idempotency-Key` is left to behaviour 51. Null when a required header's name is not one a
 * request can carry (an RFC 9110 token of at most 64 characters): the operation could never be
 * sent as the service needs it.
 */
function requiredHeaders(root: unknown, itemParams: unknown, opParams: unknown): Header[] | null {
  const byName: Map<string, Header> = new Map();
  for (const list of [itemParams, opParams]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list.slice(0, MAX_PARAMS * 2)) {
      const p = deref(root, raw);
      if (!isObj(p) || own(p, "in") !== "header") continue;
      const name = own(p, "name");
      const required = own(p, "required") === true;
      if (typeof name !== "string" || !SCHEME_NAME.test(name) || name === "__proto__") {
        if (required) return null;
        continue;
      }
      // An operation's own declaration replaces the path's, optional or not (OpenAPI 3).
      byName.delete(name.toLowerCase());
      if (!required || name.toLowerCase() === "idempotency-key") continue;
      byName.set(name.toLowerCase(), { name, value: fixedValue(root, own(p, "schema")) });
    }
  }
  return [...byName.values()];
}

/**
 * Whether an operation declares a header parameter named `Idempotency-Key`, in any case
 * (behaviour 51): Vimma then generates the header's value; the agent never sets a header
 * (decision 8).
 */
function declaresIdempotencyKey(root: unknown, itemParams: unknown, opParams: unknown) {
  for (const list of [itemParams, opParams]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list.slice(0, MAX_PARAMS * 2)) {
      const p = deref(root, raw);
      const name = isObj(p) ? own(p, "name") : undefined;
      if (
        isObj(p) &&
        own(p, "in") === "header" &&
        typeof name === "string" &&
        name.toLowerCase() === "idempotency-key"
      ) {
        return true;
      }
    }
  }
  return false;
}

/** The media type part of a content key, in lower case. */
const mediaOf = (key: string) => (key.split(";")[0] ?? "").trim().toLowerCase();

export type Alternative = { label: string; type: string; props: Prop[] };
/**
 * An operation's body with what its signature shows: the fields every body has (`shared`), and
 * for a body of alternatives each one's own.
 */
export type BodyParts = {
  body: Body;
  schema: unknown;
  shared: Prop[];
  alternatives: { list: Alternative[]; more: number } | null;
};

/**
 * A schema's own `oneOf`, else its `anyOf`, when it is a list with an entry.
 */
function alternativeList(schema: unknown) {
  const list = own(schema, "oneOf") ?? own(schema, "anyOf");
  return Array.isArray(list) && list.length > 0 ? list : null;
}

/**
 * Text from the description as a label of at most `max` characters: oneLine's, with the
 * brackets and bars that set labels apart on a find's line made spaces.
 */
const labelText = (v: unknown, max: number) =>
  // Stryker disable next-line MethodExpression: oneLine reads the same head of the text; cutting it
  // first only spares the replace its work
  typeof v === "string" ? oneLine(v.slice(0, max * 8 + 400).replace(/[[\]|]/g, " "), max) : "";

/**
 * The one value a schema allows (`const`, or an `enum` of one), as text; null otherwise.
 */
function oneValue(root: unknown, node: unknown) {
  const schema = deref(root, node);
  const listed = own(schema, "enum");
  const value =
    own(schema, "const") ?? (Array.isArray(listed) && listed.length === 1 ? listed[0] : null);
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : null;
}

/**
 * How an alternative is named on a find's line (behaviour 78, decision 63): the values of the
 * discriminator of the list it is in that pick it (`type: reboot, power_cycle, +7 more`), else
 * its title, else the name of the schema it refers to, else "".
 * @param parent  the schema whose list holds `alt`
 * @param props  its properties
 */
function labelOf(root: unknown, parent: unknown, alt: unknown, props: Prop[]) {
  const discriminator = own(parent, "discriminator");
  const property = own(discriminator, "propertyName");
  const ref = own(alt, "$ref");
  if (short(property, MAX_NAME, NAME)) {
    const mapping = own(discriminator, "mapping");
    // The values are counted, and only those shown made text, so a wide mapping costs its keys.
    const shown: string[] = [];
    let count = 0;
    if (typeof ref === "string" && isObj(mapping)) {
      for (const key of someKeys(root, mapping, KEYS_READ)) {
        const to = own(mapping, key);
        // A mapping names a schema by reference, or by its name in components.schemas.
        if (to !== ref && (typeof to !== "string" || `#/components/schemas/${to}` !== ref)) {
          continue;
        }
        const text = shown.length < LABEL_VALUES ? labelText(key, MAX_ENUM_VALUE) : "";
        if (text) shown.push(text);
        if (text || shown.length >= LABEL_VALUES) count++;
      }
    }
    if (count === 0) {
      const picked = props.find((p) => p.name === property);
      const value = picked ? labelText(oneValue(root, picked.schema), MAX_ENUM_VALUE) : "";
      if (value) {
        shown.push(value);
        count = 1;
      }
    }
    if (count > 0) {
      const more = count > shown.length ? `, +${count - shown.length} more` : "";
      return labelText(`${property}: ${shown.join(", ")}${more}`, VARIANT_LABEL);
    }
  }
  const title = labelText(own(deref(root, alt), "title"), VARIANT_LABEL);
  if (title) return title;
  // A number is a list's element (`oneOf/0`), which names nothing.
  const name = typeof ref === "string" ? (refName(alt) ?? "?") : "?";
  return name !== "?" && !/^\d+$/.test(name) ? labelText(name, VARIANT_LABEL) : "";
}

/**
 * The names a schema requires, its `allOf` members' included (at most MAX_MERGED schemas and
 * MAX_FIELDS names each), as readProperties reads them.
 */
function requiredOf(root: unknown, node: unknown): Set<string> {
  const names: Set<string> = new Set();
  const queue = [node];
  for (let visited = 0; queue.length > 0 && visited < MAX_MERGED; visited++) {
    const schema = deref(root, queue.shift());
    const req = own(schema, "required");
    if (Array.isArray(req)) {
      for (const r of req.slice(0, MAX_FIELDS)) if (typeof r === "string") names.add(r);
    }
    const all = own(schema, "allOf");
    // Stryker disable next-line MethodExpression: the walk visits MAX_MERGED schemas at most, in
    // the order queued, so a longer queue holds nothing more that it reads
    if (Array.isArray(all)) queue.push(...all.slice(0, MAX_MERGED));
  }
  return names;
}

/**
 * One alternative of a body: its label, its type and its properties, with those of the body's
 * own that it only requires (DigitalOcean's "Assign to Droplet" requires the body's
 * `droplet_id`) marked required.
 */
function alternativeOf(root: unknown, parent: unknown, alt: unknown, shared: Prop[]): Alternative {
  const props = propertiesOf(root, alt);
  const names = requiredOf(root, alt);
  const have = new Set(props.map((p) => p.name));
  const extra = shared
    .filter((p) => names.has(p.name) && !have.has(p.name))
    .map((p) => ({ ...p, required: true }));
  return {
    label: labelOf(root, parent, alt, props),
    type: typeOf(root, alt),
    props: [...props, ...extra].slice(0, MAX_FIELDS),
  };
}

/**
 * The alternatives of a oneOf or anyOf body (behaviour 78), an alternative that has no
 * property but a oneOf or anyOf of its own read one level down (Cloudflare's DNS record body is
 * an anyOf of two oneOfs); at most MAX_VARIANTS, with the number left out. `null` when the body
 * is no such list, or no alternative has a property, since a list of types alone (`string |
 * integer`) is said by the body's type.
 * @param node  the body's schema
 * @param shared  the body's own properties
 */
function alternativesOf(
  root: unknown,
  node: unknown,
  shared: Prop[],
): { list: Alternative[]; more: number } | null {
  const schema = deref(root, node);
  const outer = alternativeList(schema);
  if (!outer) return null;
  const list: Alternative[] = [];
  let total = Math.max(0, outer.length - ALTERNATIVES_READ);
  const add = (parent: unknown, alt: unknown) => {
    total++;
    if (list.length < MAX_VARIANTS) list.push(alternativeOf(root, parent, alt, shared));
  };
  for (const alt of outer.slice(0, ALTERNATIVES_READ)) {
    const inner = deref(root, alt);
    // A list that holds its own schema adds no shape: the cycle ends here.
    if (inner === schema) continue;
    const nested = propertiesOf(root, alt).length === 0 ? alternativeList(inner) : null;
    if (!nested) {
      add(schema, alt);
      continue;
    }
    total += Math.max(0, nested.length - ALTERNATIVES_READ);
    for (const n of nested.slice(0, ALTERNATIVES_READ)) add(inner, n);
  }
  if (!list.some((a) => a.props.length > 0)) return null;
  return { list, more: total - list.length };
}

/**
 * Whether two properties are the same field: one name, both required or neither, and one
 * schema, so that Cloudflare's `type` with `A` in one record and `CNAME` in another stays with
 * each alternative.
 */
const sameField = (root: unknown, a: Prop, b: Prop) =>
  a.name === b.name && a.required === b.required && deref(root, a.schema) === deref(root, b.schema);

type SchemaParts = Pick<BodyParts, "shared" | "alternatives">;

/**
 * The parts of a body's schema already worked out, per description: a body shared by reference
 * across thousands of operations, with a wide discriminator, is read once.
 */
const PARTS: WeakMap<object, WeakMap<object, SchemaParts>> = new WeakMap();

/**
 * A body schema's fields every body has and its alternatives (behaviour 78): the fields every
 * alternative has, when all are seen, join the body's own, and each alternative keeps the rest;
 * a single alternative is the body, its required marks with it.
 */
function schemaParts(root: unknown, node: unknown): SchemaParts {
  const schema = deref(root, node);
  const memo = isObj(root) && isObj(schema) ? PARTS.get(root) : undefined;
  const known = memo?.get(schema as object);
  if (known) return known;
  const parts = readParts(root, schema);
  memo?.set(schema as object, parts);
  return parts;
}

/**
 * schemaParts' work, uncached.
 */
function readParts(root: unknown, schema: unknown): SchemaParts {
  const own_ = propertiesOf(root, schema);
  const found = alternativesOf(root, schema, own_);
  if (!found) return { shared: own_, alternatives: null };
  const ownNames = new Set(own_.map((p) => p.name));
  if (found.list.length === 1 && found.more === 0) {
    const only = found.list[0]!;
    const requires = new Set(only.props.filter((p) => p.required).map((p) => p.name));
    return {
      shared: [
        ...own_.map((p) => (requires.has(p.name) ? { ...p, required: true } : p)),
        ...only.props.filter((p) => !ownNames.has(p.name)),
      ],
      alternatives: null,
    };
  }
  const [first, ...rest] = found.list;
  const byName = rest.map((a) => new Map(a.props.map((p) => [p.name, p])));
  const common =
    found.more === 0 && first
      ? first.props.filter(
          (p) =>
            !ownNames.has(p.name) &&
            byName.every((m) => {
              const q = m.get(p.name);
              return q !== undefined && sameField(root, p, q);
            }),
        )
      : [];
  const commonNames = new Set(common.map((p) => p.name));
  return {
    shared: [...own_, ...common],
    alternatives: {
      list: found.list.map((a) => ({
        ...a,
        props: a.props.filter((p) => !commonNames.has(p.name)),
      })),
      more: found.more,
    },
  };
}

/**
 * An operation's request body: the JSON or form content it takes, or `other` for a body Vimma
 * does not send (file uploads, XML only); `null` without one. A oneOf or anyOf body lists its
 * alternatives (behaviour 78, schemaParts).
 */
function bodyOf(root: unknown, raw: unknown): BodyParts | null {
  const body = deref(root, raw);
  if (!isObj(body)) return null;
  const content = own(body, "content");
  if (!isObj(content)) return null;
  const keys = someKeys(root, content, 50);
  if (keys.length === 0) return null;
  const json = keys.find((k) => /^application\/(?:[\w.+-]*\+)?json$/.test(mediaOf(k)));
  const form = keys.find((k) => mediaOf(k) === "application/x-www-form-urlencoded");
  const key = json ?? form ?? keys[0]!;
  const media = json ? "json" : form ? "form" : "other";
  const contentType = mediaOf(key);
  const schema = own(own(content, key), "schema");
  const { shared, alternatives } =
    media === "other" ? { shared: [], alternatives: null } : schemaParts(root, schema);
  return {
    body: {
      media,
      contentType: short(contentType, 100, NAME) ? contentType : "unknown",
      required: own(body, "required") === true,
      ...fieldsOf(shared),
      ...(alternatives
        ? {
            variants: alternatives.list.map(({ label, type, props }) => ({
              label,
              type,
              ...fieldsOf(props, VARIANT_FIELDS),
            })),
            moreVariants: alternatives.more,
          }
        : {}),
    },
    schema,
    shared,
    alternatives,
  };
}

/**
 * The body fields an index keeps: the `max` a line shows, and how many more there are.
 */
function fieldsOf(props: Field[], max = LINE_NAMES) {
  const fields = props.slice(0, max).map(({ name, required }) => ({ name, required }));
  return { fields, moreFields: props.length - fields.length };
}

/**
 * The detail of an operation's signature: its parameters with type, whether required (`*`),
 * allowed values and description, and its body's schema SCHEMA_LEVELS deep. At most
 * SIGNATURE_CHARS characters.
 */
function detailOf(root: unknown, params: SchemaParam[], body: BodyParts | null) {
  const lines: string[] = [];
  const used = { chars: 0 };
  for (const [place, title] of [
    ["path", "Path parameters:"],
    ["query", "Query parameters:"],
  ] satisfies [Param["in"], string][]) {
    const list = params.filter((p) => p.in === place);
    if (list.length === 0) continue;
    lines.push(title);
    for (const p of list) {
      if (used.chars > SIGNATURE_CHARS) break;
      const line =
        `  ${p.name}${p.required ? "*" : ""} ${p.type}${enumOf(root, p.schema)}` +
        `${p.description ? ` — ${p.description}` : ""}`;
      lines.push(line);
      // Stryker disable next-line AssignmentOperator,ArithmeticOperator: as in renderList, a
      // lower count only adds lines past cutUnits' cut
      used.chars += line.length + 1;
    }
  }
  if (body) {
    const { media, contentType, required } = body.body;
    if (media === "other") {
      lines.push(`Body: ${contentType}, not supported`);
    } else {
      lines.push(`Body (${contentType}${required ? ", required" : ""}):`);
      const { shared, alternatives } = body;
      if (shared.length === 0 && !alternatives) lines.push(`  ${typeOf(root, body.schema)}`);
      renderList(root, shared, 1, lines, used);
      if (alternatives) {
        lines.push("  One of:");
        for (const [i, a] of alternatives.list.entries()) {
          if (used.chars > SIGNATURE_CHARS) break;
          const kind = a.props.length === 0 && a.type !== "object" ? ` ${a.type}` : "";
          const head = `  - [${a.label || i + 1}]${kind}`;
          lines.push(head);
          // Stryker disable next-line AssignmentOperator,ArithmeticOperator: as in renderList
          used.chars += head.length + 1;
          renderList(root, a.props, 1, lines, used, 1);
        }
        if (alternatives.more > 0) lines.push(`  - +${alternatives.more} more`);
      }
    }
  }
  return cutUnits(lines.join("\n"), SIGNATURE_CHARS);
}

/**
 * A made id for an operation without a usable one: its method and path, braces dropped and other
 * characters made `-`, such as `get-repos-owner-repo`.
 */
function madeId(method: string, path: string) {
  const tail = path
    .replace(/[{}]/g, "")
    .replace(/[^A-Za-z0-9._]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${method}${tail ? `-${tail}` : ""}`.slice(0, MAX_ID - 8);
}

/**
 * The index of a parsed description.
 * @param doc  the description, as JSON.parse returns it
 * @throws {OpenApiError} when it is not a Swagger 2.0, OpenAPI 3.0 or 3.1 description with an
 *   operation
 */
export function buildIndex(doc: unknown): ApiIndex {
  if (!isObj(doc)) throw new OpenApiError("The description is not an OpenAPI description.");
  const swagger = own(doc, "swagger");
  if (swagger !== undefined) {
    if (own(doc, "openapi") !== undefined) {
      throw new OpenApiError("The description names both Swagger and OpenAPI versions.");
    }
    if (swagger !== "2.0") {
      const named = short(swagger, 20, /^[\w.-]+$/) ? `Swagger ${swagger}` : "not Swagger 2.0";
      throw new OpenApiError(`The description is ${named}. ${READS}`);
    }
    // Decision 45: Netlify and Slack publish only 2.0, which lifts to 3.0 by a fixed mapping. The
    // lift stops one past the limit, so a description of many operations is copied no further
    // than the walk reads it; dropped operations count towards that bound too, so the lift's own
    // cut also says the index was truncated.
    let cut = false;
    const lifted = liftSwagger(doc, {
      maxOperations: MAX_OPERATIONS + 1,
      onCut: () => (cut = true),
    });
    if (lifted.servers === null) {
      throw new OpenApiError(
        "The description's host, basePath or schemes names no https address Vimma can use.",
      );
    }
    const index = buildIndex(lifted);
    return { ...index, openapi: "2.0", truncated: index.truncated || cut };
  }
  const version = own(doc, "openapi");
  if (typeof version !== "string" || !/^3\.[01]\.\d{1,3}(?:-[\w.]{1,20})?$/.test(version)) {
    const named = short(version, 20, /^[\w.-]+$/) ? `OpenAPI ${version}` : "not OpenAPI 3";
    throw new OpenApiError(`The description is ${named}. ${READS}`);
  }
  const paths = own(doc, "paths");
  if (!isObj(paths)) throw new OpenApiError("The description has no paths.");
  // Stryker disable next-line CallExpression: the caches only spare work; without one, each schema
  // is read again (`memo?.`)
  PROPERTIES.set(doc, new WeakMap());
  // Stryker disable next-line CallExpression: as above
  KEYS.set(doc, new WeakMap());
  // Stryker disable next-line CallExpression: as above
  PARTS.set(doc, new WeakMap());
  try {
    return indexPaths(doc, version, paths);
  } finally /* Stryker disable next-line BlockStatement: as the deletes below */ {
    // Stryker disable next-line CallExpression: the caches are WeakMaps keyed by this description,
    // so one left behind changes no other index, and this one's reads give the same parts
    PROPERTIES.delete(doc);
    // Stryker disable next-line CallExpression: as above
    KEYS.delete(doc);
    // Stryker disable next-line CallExpression: as above
    PARTS.delete(doc);
  }
}

/** An operation as the walk found it, before its id is chosen. */
type Found = {
  method: string;
  path: string;
  declared: unknown;
  op: Omit<Operation, "id" | "declared">;
};

/**
 * buildIndex's walk over a checked description.
 */
function indexPaths(
  doc: Record<string, unknown>,
  version: string,
  paths: Record<string, unknown>,
): ApiIndex {
  const found: Found[] = [];
  let dropped = 0;
  let truncated = false;
  // Room for the id, the title and the servers, which come after the walk.
  let size = 64 * 1024;
  walk: for (const path of Object.keys(paths)) {
    const item = deref(doc, paths[path]);
    if (!isObj(item)) continue;
    const key = splitPathKey(path);
    const template = key && pathTemplate(key.path);
    for (const method of METHODS) {
      const op = own(item, method);
      if (!isObj(op)) continue;
      if (found.length >= MAX_OPERATIONS) {
        truncated = true;
        break walk;
      }
      const params =
        template && paramsOf(doc, own(item, "parameters"), own(op, "parameters"), template);
      const headers = requiredHeaders(doc, own(item, "parameters"), own(op, "parameters"));
      // A pair named as a parameter of the operation would be sent twice, or read as the
      // agent's argument of that name.
      const twice = params?.some((p) =>
        // Stryker disable next-line OptionalChaining: params is set only when key's template is, so
        // key is always there when this runs
        key?.query.some((q) => q.name.toLowerCase() === p.name.toLowerCase()),
      );
      if (!key || !template || !params || !headers || twice) {
        dropped++;
        continue;
      }
      // XMLHttpRequest sends no body with GET or HEAD, and Stripe declares an empty one on each.
      const body =
        method === "get" || method === "head" ? null : bodyOf(doc, own(op, "requestBody"));
      const rawTags = own(op, "tags");
      const tags = Array.isArray(rawTags)
        ? [
            ...new Set(
              rawTags.slice(0, 50).filter((t) => short(t, MAX_TAG, TAG) && t.trim() === t),
            ),
          ].slice(0, MAX_TAGS)
        : [];
      const entry: Omit<Operation, "id" | "declared"> = {
        method: method.toUpperCase(),
        path: key.path,
        summary:
          oneLine(own(op, "summary"), SUMMARY_CHARS) || firstSentence(own(op, "description")),
        tags,
        params: params.map(({ name, in: place, required, type }) => ({
          name,
          in: place,
          required,
          type,
        })),
        body: body ? body.body : null,
        signature: detailOf(doc, params, body),
        ...(declaresIdempotencyKey(doc, own(item, "parameters"), own(op, "parameters"))
          ? { idempotencyKey: true }
          : {}),
        ...(headers.length ? { headers } : {}),
        ...servedFrom(own(op, "servers"), own(item, "servers")),
        ...(key.query.length ? { fixedQuery: key.query } : {}),
      };
      size += JSON.stringify(entry).length + 2 * MAX_ID + 32;
      if (size > MAX_INDEX_CHARS) {
        truncated = true;
        break walk;
      }
      found.push({ method, path, declared: own(op, "operationId"), op: entry });
    }
  }
  if (found.length === 0) throw new OpenApiError("The description has no operations.");

  // Declared ids first, the first operation keeping a repeated one; then made ids for the rest,
  // numbered past any id already taken.
  const taken: Set<string> = new Set();
  const ids = found.map(({ declared }) => {
    if (!short(declared, MAX_ID, ID) || taken.has(declared as string)) return null;
    taken.add(declared as string);
    return declared as string;
  });
  const next: Map<string, number> = new Map();
  const operations = found.map(({ method, path, op }, i) => {
    let id = ids[i] ?? null;
    const declared = id !== null;
    if (id === null) {
      const base = madeId(method, path);
      let n = next.get(base) ?? 1;
      id = n === 1 ? base : `${base}-${n}`;
      while (taken.has(id)) id = `${base}-${++n}`;
      next.set(base, n + 1);
      taken.add(id);
    }
    return { id, declared, ...op };
  });

  const rawServers = own(doc, "servers");
  const servers = Array.isArray(rawServers)
    ? rawServers
        .slice(0, 50)
        .map((s) => own(s, "url"))
        // An absolute address, or a path on the description's own origin (agent-apis
        // behaviour 33); `//host` is another origin and is not kept.
        .filter(
          (u) => short(u, MAX_SERVER, NAME) && /^(?:https?:\/\/[^/?#]|\/(?!\/))/i.test(String(u)),
        )
        .slice(0, MAX_SERVERS)
    : [];
  return {
    version: INDEX_VERSION,
    openapi: version,
    title: oneLine(own(own(doc, "info"), "title"), SUMMARY_CHARS),
    servers: servers as string[],
    templates: Array.isArray(rawServers) ? serverTemplates(rawServers.slice(0, 50)) : [],
    schemes: schemesOf(doc),
    operations,
    dropped,
    truncated,
  };
}

/**
 * A server's variables (behaviour 54): each name in `url`'s braces with its `enum` values that
 * can stand in a host (HOST_VALUE), or null where it has no `enum`; null for a server with more
 * than MAX_VARIABLES of them.
 * @param declared  the server's `variables`
 */
function variablesOf(url: string, declared: unknown): Record<string, string[] | null> | null {
  // Stryker disable next-line StringLiteral: the pattern's one group takes part in every match
  const names = [...url.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1] ?? "");
  if (names.length > MAX_VARIABLES) return null;
  // fromEntries defines each name as an own property, so a name such as __proto__ sets no
  // prototype.
  return Object.fromEntries(
    names.map((name) => {
      const values = own(own(declared, name), "enum");
      return [
        name,
        Array.isArray(values)
          ? values
              .slice(0, MAX_VARIABLE_VALUES)
              .filter((v) => typeof v === "string" && HOST_VALUE.test(v))
              .map((v) => (v as string).toLowerCase())
          : null,
      ];
    }),
  );
}

/**
 * An operation's own `servers`, or else its path's (agent-apis behaviour 54, decision 47), as
 * `{ servers }` to spread into it, or nothing when neither names any, since it then has the
 * description's. Bounded as the description's own list is; a list whose every entry is unusable
 * is kept empty, because it still says the operation is not at the description's servers.
 */
function servedFrom(
  ofOperation: unknown,
  ofPath: unknown,
): { servers: ServerTemplate[] } | Record<string, never> {
  const raw =
    Array.isArray(ofOperation) && ofOperation.length
      ? ofOperation
      : Array.isArray(ofPath) && ofPath.length
        ? ofPath
        : null;
  if (!raw) return {};
  const servers: ServerTemplate[] = [];
  for (const s of raw.slice(0, 50)) {
    const url = own(s, "url");
    // As the description's own: an absolute address or a path on the description's origin.
    if (!short(url, MAX_SERVER, NAME) || !/^(?:https?:\/\/[^/?#]|\/(?!\/))/i.test(String(url))) {
      continue;
    }
    const variables = variablesOf(String(url), own(s, "variables"));
    if (variables) servers.push({ url: String(url), variables });
    if (servers.length >= MAX_SERVERS) break;
  }
  return { servers };
}

/**
 * The description's absolute server addresses with `{variables}` (agent-apis behaviour 54,
 * decision 47), with each variable's `enum` values that can stand in a host (HOST_VALUE), or
 * null where it has no `enum`. A proposal's `base` may fit one; what may stand for a variable
 * without values, and whether the template fixes the host's registrable domain, is
 * api-propose.ts's to decide.
 * @param raw  the description's `servers`
 */
function serverTemplates(raw: unknown[]): ServerTemplate[] {
  const out: ServerTemplate[] = [];
  for (const s of raw) {
    const url = own(s, "url");
    if (!short(url, MAX_SERVER, NAME) || !/^https?:\/\/[^/?#]/i.test(String(url))) continue;
    if (!String(url).includes("{")) continue;
    const variables = variablesOf(String(url), own(s, "variables"));
    if (!variables) continue;
    out.push({ url: url as string, variables });
    if (out.length >= MAX_SERVERS) break;
  }
  return out;
}

/**
 * The description's securitySchemes, in the order it gives them (agent-apis behaviour 46): the
 * kind of each and the name of its header or query parameter, nothing else of it, since a
 * scheme's description is text from the network and only `:api add`'s question reads this.
 */
function schemesOf(doc: Record<string, unknown>): Scheme[] {
  const all = own(own(doc, "components"), "securitySchemes");
  if (!isObj(all)) return [];
  const out: Scheme[] = [];
  for (const key of Object.keys(all).slice(0, MAX_SCHEMES)) {
    const s = deref(doc, all[key]);
    const type = own(s, "type");
    const scheme = own(s, "scheme");
    const where = own(s, "in");
    const raw = own(s, "name");
    const name = typeof raw === "string" && SCHEME_NAME.test(raw) ? raw : "";
    let kind: Scheme["kind"] = "other";
    if (type === "http" && typeof scheme === "string") {
      // A scheme's name is case-insensitive (RFC 9110, 11.1).
      const lower = scheme.toLowerCase();
      if (lower === "bearer") kind = "bearer";
      else if (lower === "basic") kind = "basic";
    } else if (type === "apiKey" && (where === "header" || where === "query")) {
      kind = where;
    } else if (type === "oauth2" || type === "openIdConnect") {
      kind = "oauth";
    }
    out.push({ kind, name: kind === "header" || kind === "query" ? name : "" });
  }
  return out;
}

/**
 * The index of a description's text: JSON only (decision 10).
 * @throws {OpenApiError} for YAML, text that is not JSON, a description over the size limit, or
 *   one buildIndex refuses
 */
export function indexDescription(text: string): ApiIndex {
  if (typeof text !== "string") throw new OpenApiError("The description is not text.");
  if (text.length > MAX_DESCRIPTION_CHARS) {
    throw new OpenApiError(
      `The description is larger than ${MAX_DESCRIPTION_CHARS / 1024 / 1024} MiB.`,
    );
  }
  const first = text.search(/\S/);
  if (first >= 0 && text[first] !== "{" && text[first] !== "[") {
    throw new OpenApiError(
      "The description is not JSON. Vimma reads OpenAPI descriptions as JSON only; YAML is " +
        "not supported: use the service's JSON description.",
    );
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    // A syntax error, or JSON nested deeper than the engine parses.
    throw new OpenApiError("The description is not valid JSON.");
  }
  return buildIndex(doc);
}

/**
 * The index with only the operations `only` keeps (behaviour 3): those with a tag equal to one
 * of its strings, or whose path equals one that starts with `/` or lies under it. Empty or
 * unset keeps all.
 */
export function selectOperations(index: ApiIndex, only: readonly string[] | undefined): ApiIndex {
  if (!only || only.length === 0) return index;
  // Matched on a `/` boundary, so that `/repos` does not also reach `/repositories` (decision
  // 26); a trailing `/` is dropped, so `/repos/` and `/repos` keep the same operations.
  const paths = only.filter((s) => s.startsWith("/")).map((s) => s.replace(/\/+$/, ""));
  const under = (path: string) => paths.some((p) => path === p || path.startsWith(`${p}/`));
  const operations = index.operations.filter(
    (o) => o.tags.some((t) => only.includes(t)) || under(o.path),
  );
  return { ...index, operations };
}

/** One DNS label, and one path segment, that a variable without an `enum` stands for. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SEGMENT = /^[\w.~-]{1,100}$/;

/**
 * Whether one host label or path segment of a server template fits `actual`: equal when it has no
 * variable; with one, its text around the variable equal and the variable one of its `enum`
 * values or, without one, `free`; never with two.
 * @param piece  as the template spells it, folded as `actual` is
 */
function pieceFits(
  piece: string,
  actual: string,
  variables: Record<string, string[] | null>,
  free: RegExp,
) {
  const parts = piece.split(/\{([^{}]*)\}/);
  if (parts.length === 1) return piece === actual;
  if (parts.length !== 3) return false;
  // Stryker disable next-line StringLiteral: a split around one variable gives exactly three parts
  const [head = "", name = "", tail = ""] = parts;
  if (/[{}]/.test(head + tail) || actual.length <= head.length + tail.length) return false;
  if (!actual.startsWith(head) || !actual.endsWith(tail)) return false;
  const value = actual.slice(head.length, actual.length - tail.length);
  const allowed = Object.hasOwn(variables, name) ? variables[name] : null;
  return allowed ? allowed.includes(value) : free.test(value);
}

/** A path without its trailing `/`, as checkBase writes base's. */
const trimmed = (path: string) => path.replace(/\/+$/, "");

/**
 * Whether an operation's server is the service's `base` (behaviour 54): the same origin and path,
 * a trailing `/` aside, or a template that base fits label by label and segment by segment. Equal,
 * not merely under it: a request goes to base and the operation's path, so a server deeper than
 * base would still send the operation where it does not exist. No regular expression is built from
 * the template, so no description can make the check slow.
 * @param origin  the origin a server that is a path stands on
 */
function serverIsBase(server: ServerTemplate, base: URL, origin: string) {
  const url = server.url.startsWith("/") ? `${origin}${server.url}` : server.url;
  if (!url.includes("{")) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    return (
      u.origin === base.origin &&
      !u.search &&
      !u.hash &&
      trimmed(u.pathname) === trimmed(base.pathname)
    );
  }
  const m = /^https:\/\/([^/?#]*)(\/[^?#]*)?$/i.exec(url);
  const authority = m?.[1];
  if (authority === undefined || /[@[\]\\%]/.test(authority)) return false;
  const portMatch = /:(\d+|\{[^{}]*\})$/.exec(authority);
  const portT = portMatch?.[1] ?? "443";
  if (!pieceFits(portT, base.port || "443", server.variables, /^$/)) return false;
  // Host labels compare without case, but a variable's name is looked up as the template spells it.
  const fold = (l: string) =>
    l
      .split(/(\{[^{}]*\})/)
      .map((p) => (p.startsWith("{") ? p : p.toLowerCase()))
      .join("");
  const labels = authority.slice(0, portMatch ? portMatch.index : undefined).split(".");
  const hostLabels = base.hostname.split(".");
  if (labels.length !== hostLabels.length) return false;
  // Stryker disable next-line StringLiteral: labels and hostLabels have the same length here, so
  // each index is in range
  if (!labels.every((l, i) => pieceFits(fold(l), hostLabels[i] ?? "", server.variables, LABEL))) {
    return false;
  }
  // Stryker disable next-line OptionalChaining,StringLiteral: m matched, or authority was undefined
  // and returned above; without a path a stand-in has no `/` and splits to no segment, as "" does
  const segments = trimmed(m?.[2] ?? "")
    .split("/")
    .slice(1);
  const baseSegments = trimmed(base.pathname).split("/").slice(1);
  return (
    segments.length === baseSegments.length &&
    // Stryker disable next-line StringLiteral: segments and baseSegments have the same length here,
    // so each index is in range
    segments.every((s, i) => pieceFits(s, baseSegments[i] ?? "", server.variables, SEGMENT))
  );
}

/**
 * The index a service with `base` reaches (behaviour 54, decision 47): without the operations
 * whose own servers, or their path's, name no address that is base, since the converter reads
 * only the description's top-level `servers` and every request goes to base; `outside` counts
 * them for `:api` and vimma_api_find's list. `only` applies after (selectOperations).
 * @param base  the service's, as checkBase wrote it
 * @param spec  the description's address, on whose origin a server that is a path
 *   stands; a description file has none, and such a server stands on base's origin
 */
export function atBase(
  index: ApiIndex,
  base: string,
  spec: string,
): ApiIndex & { outside: number } {
  let at;
  try {
    at = new URL(base);
  } catch {
    return { ...index, operations: [], outside: index.operations.length };
  }
  let origin = at.origin;
  try {
    const s = new URL(spec);
    if (s.protocol === "https:" || s.protocol === "http:") origin = s.origin;
  } catch {
    // A file beside the service file: base's origin.
  }
  const operations = index.operations.filter(
    (o) => !o.servers || o.servers.some((s) => serverIsBase(s, at, origin)),
  );
  return { ...index, operations, outside: index.operations.length - operations.length };
}

/**
 * How many of the operations `only` keeps are left out for their servers (behaviour 54): those a
 * service would reach but for them, so that a list says nothing of operations outside its scope.
 * @param index  the description's whole index
 * @param at  atBase's of it
 */
export function outsideWithin(
  index: ApiIndex,
  at: ApiIndex & { outside: number },
  only: readonly string[] | undefined,
) {
  if (!at.outside || !only || !only.length) return at.outside;
  return (
    selectOperations(index, only).operations.length - selectOperations(at, only).operations.length
  );
}

/** Methods `read_ops` never makes a read: they change or remove what they name. */
const NEVER_READ = ["DELETE", "PUT", "PATCH"];

/**
 * Whether an operation is a read: its method is GET or HEAD, or `read_ops` names it (decision
 * 24). Everything else is a write, which asks every time. `read_ops` matches only an id the
 * description declares, never a made one, and never a DELETE, PUT or PATCH, because the
 * description can change under the user's list: a made id moves when operations are added, and
 * an updated description could give a listed id to an operation that deletes.
 * An operation of a recorded service has its answer already, read_ops applied (recorded-index.ts).
 */
export function isRead(
  op: Pick<Operation, "id" | "method" | "declared" | "recorded">,
  readOps: readonly string[] = [],
) {
  if (op.recorded) return op.recorded.read === true;
  if (op.method === "GET" || op.method === "HEAD") return true;
  return op.declared && !NEVER_READ.includes(op.method) && readOps.includes(op.id);
}

/**
 * Names as `a, b*, c`, `*` marking a required one, cut at LINE_NAMES with a count.
 */
function names(list: Field[]) {
  const shown = list.slice(0, LINE_NAMES).map((p) => `${p.name}${p.required ? "*" : ""}`);
  const more = list.length > LINE_NAMES ? `, +${list.length - LINE_NAMES} more` : "";
  return shown.join(", ") + more;
}

/**
 * One operation as vimma_api_find lists it (behaviour 10): its id, method and path, summary,
 * `read` or `write`, its query parameters and its body's top-level fields, `*` marking a
 * required one, each part two spaces apart.
 */
export function operationLine(op: Operation, readOps: readonly string[] = []) {
  const parts = [op.id, `${op.method} ${shownPath(op)}`];
  if (op.summary) parts.push(op.summary);
  parts.push(isRead(op, readOps) ? "read" : "write");
  const query = op.params.filter((p) => p.in === "query");
  if (query.length > 0) parts.push(`query: ${names(query)}`);
  const body = op.body;
  const variants = body?.variants ?? [];
  if (body?.media === "other") parts.push(`body: ${body.contentType}, not supported`);
  else if (body && (body.fields.length > 0 || variants.length > 0)) {
    const shown = [];
    if (body.fields.length > 0) shown.push(fieldNames(body));
    if (variants.length > 0) {
      // Alternatives are named while the body part stays within LINE_BODY_CHARS (Cloudflare's
      // Access application has seven of about 30 fields each), the first always.
      let room = LINE_BODY_CHARS - "body: ; one of: ".length - shown.join("").length - 16;
      const texts: string[] = [];
      for (const v of variants) {
        const text = variantText(v);
        room -= text.length + 3;
        if (texts.length > 0 && room < 0) break;
        texts.push(text);
      }
      const left = variants.length - texts.length + (body.moreVariants ?? 0);
      shown.push(`one of: ${[...texts, ...(left > 0 ? [`+${left} more`] : [])].join(" | ")}`);
    }
    parts.push(`body: ${shown.join("; ")}`);
  } else if (body) parts.push(`body: ${body.contentType}`);
  return parts.join("  ");
}

/**
 * Fields as `a, b*`, with the count a body or an alternative left out.
 */
const fieldNames = (part: { fields: Field[]; moreFields: number }) =>
  `${names(part.fields)}${part.moreFields > 0 ? `, +${part.moreFields} more` : ""}`;

/**
 * An alternative on a find's line: `[label] a*, b`, its type when it has no field and is not an
 * object (`array of string`), or its label alone.
 */
function variantText(v: Variant) {
  // A union of types is one alternative: in parentheses, its bars are not the line's.
  const type = v.type.includes("|") ? `(${v.type})` : v.type;
  const what = v.fields.length > 0 ? fieldNames(v) : v.type !== "object" ? type : "";
  return [v.label ? `[${v.label}]` : "", what].filter(Boolean).join(" ") || v.type;
}

/**
 * The lowercase words of a text, camelCase split: `PostCustomers` gives `post` and `customers`.
 */
const words = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * How well `word` matches one of `tokens`: 2 exact, 1 a stem of the other, else 0.
 */
function match(word: string, tokens: string[]) {
  let best = 0;
  for (const t of tokens) {
    if (t === word) return 2;
    const [a, b] = t.length < word.length ? [t, word] : [word, t];
    if (a.length >= 3 && b.startsWith(a) && b.length - a.length <= 2) best = 1;
  }
  return best;
}

type FindOptions = { readOps?: readonly string[] };

/**
 * The operations that best match `query`, at most FIND_LIMIT lines (behaviour 10; decision 12):
 * plain word matching over ids, tags, paths and summaries, so the same index and query always
 * give the same lines. Ranked by how many of the query's words match, then by where (an id or a
 * tag counts more than the path, the path more than the summary), then the shorter path, then
 * the description's order.
 */
export function findOperations(
  index: ApiIndex,
  query: string,
  { readOps = [] }: FindOptions = {},
): string[] {
  if (typeof query !== "string") return [];
  const wanted = [...new Set(words(query.slice(0, MAX_QUERY)))].slice(0, MAX_QUERY_WORDS);
  if (wanted.length === 0) return [];
  const ranked = [];
  for (const [order, op] of index.operations.entries()) {
    const fields: [string[], number][] = [
      [words(op.id), 4],
      [op.tags.flatMap(words), 3],
      [words(shownPath(op)), 2],
      [words(op.summary), 1],
    ];
    let matched = 0;
    let score = 0;
    for (const word of wanted) {
      let best = 0;
      for (const [tokens, weight] of fields) best = Math.max(best, match(word, tokens) * weight);
      if (best > 0) matched++;
      score += best;
    }
    if (matched > 0) ranked.push({ op, matched, score, depth: op.path.split("/").length, order });
  }
  ranked.sort(
    (a, b) => b.matched - a.matched || b.score - a.score || a.depth - b.depth || a.order - b.order,
  );
  return ranked.slice(0, FIND_LIMIT).map(({ op }) => operationLine(op, readOps));
}

/**
 * One operation's whole signature (behaviour 10): its line's head, its summary, and its
 * parameters and body as `detailOf` gives them, at most SIGNATURE_CHARS characters; `null`
 * when the index holds no operation with exactly this id.
 */
export function operationSignature(
  index: ApiIndex,
  id: string,
  { readOps = [] }: FindOptions = {},
) {
  const op = index.operations.find((o) => o.id === id);
  if (!op) return null;
  const head = `${op.id}  ${op.method} ${shownPath(op)}  ${isRead(op, readOps) ? "read" : "write"}`;
  return cutUnits([head, op.summary, op.signature].filter(Boolean).join("\n"), SIGNATURE_CHARS);
}
