/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The Swagger 2.0 lift of agent APIs (docs/specs/agent-apis.md, decision 45): a 2.0 description
 * in, the OpenAPI 3.0 shape openapi-index.ts reads out, by a fixed mapping. Netlify and Slack
 * publish only 2.0, and the index needs nothing 2.0 cannot express.
 *
 * The description is a file from the network, so the lift adds no trust of its own: it maps
 * names and places and leaves every check to the converter, which then reads the result as it
 * reads a 3.x description (a reference that resolves nowhere, a cycle, a long name). It reads
 * only own properties, defines every key it copies as an own property (so `__proto__` is an
 * ordinary key), copies each object once however often it is shared, without recursion, and
 * never changes the description it is given. Extensions (`x-`) are not read.
 */

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];

/** The keywords of a 2.0 parameter that describe its value: its schema in 3.0. */
const VALUE_KEYWORDS = [
  "type",
  "format",
  "items",
  "default",
  "maximum",
  "exclusiveMaximum",
  "minimum",
  "exclusiveMinimum",
  "maxLength",
  "minLength",
  "pattern",
  "maxItems",
  "minItems",
  "uniqueItems",
  "enum",
  "multipleOf",
];

/** 2.0's places of reusable parts, and 3.0's. */
type Place = readonly [from: string, to: string];
const PLACES: readonly [Place, Place, Place] = [
  ["#/definitions/", "#/components/schemas/"],
  ["#/parameters/", "#/components/parameters/"],
  ["#/responses/", "#/components/responses/"],
];

/**
 * A 2.0 `host`: a name (an underscore included, as some services' names have one) or an IPv4
 * address, and a port. Nothing that could make the server's address name another host, user
 * information or a path.
 */
const HOST = /^[a-z0-9](?:[\w.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/i;
/** A 2.0 `basePath`: printable, without space, `?`, `#`, `\`, braces, or a leading `//`. */
const BASE_PATH = /^\/(?!\/)[\x21-\x22\x24-\x3e\x40-\x5b\x5d-\x7a\x7c\x7e]*$/;
const MAX_BASE_PATH = 256;
const MAX_MEDIA = 20;
const MAX_MEDIA_TYPE = 100;

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const own = (obj: unknown, key: string) =>
  isObj(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;

/**
 * Sets `key` on `obj` as an own property, whatever the key's name.
 */
function put(obj: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

const isExtension = (key: string) => key.startsWith("x-");

/** A local reference to a 2.0 place, pointed at 3.0's; any other is left as it is. */
function liftRef(ref: string) {
  for (const [from, to] of PLACES) {
    if (ref.startsWith(from)) return `${to}${ref.slice(from.length)}`;
  }
  return ref;
}

/** The media type part of a content key, in lower case. */
const mediaOf = (key: string) => (key.split(";")[0] ?? "").trim().toLowerCase();

/**
 * A `consumes` list as kept: strings of a media type's length, at most MAX_MEDIA;
 * `null` when the value is not a list, so the description's own list applies.
 */
function mediaList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .slice(0, MAX_MEDIA * 4)
    .filter((m) => typeof m === "string" && m.length > 0 && m.length <= MAX_MEDIA_TYPE)
    .slice(0, MAX_MEDIA);
}

/**
 * The servers of a 2.0 description (behaviour 4), or null when it says where its API is in a
 * form Vimma cannot read. `https://` with `host` and `basePath` when `schemes` lists https or is
 * missing or empty, since a missing list means the description's own scheme and Vimma downloads a
 * description only over https or from a file; `basePath` alone, a path on the description's
 * origin, without a host. A description that lists http and not https names its http address,
 * which the converter keeps and `base` refuses as it does a 3.x one. Null, and not an empty list,
 * for the rest, because without a server `:api add` takes the description's own origin and a
 * proposal's check passes for it (api-propose.ts, addBase and namesBase), which is the mirror's
 * or the CDN's that served the file rather than the API's.
 */
function serversOf(doc: Record<string, unknown>): { url: string }[] | null {
  const schemes = own(doc, "schemes");
  if (schemes !== undefined && !Array.isArray(schemes)) return null;
  const listed = (s: string) =>
    Array.isArray(schemes) && schemes.some((v) => typeof v === "string" && v.toLowerCase() === s);
  const scheme =
    schemes === undefined || schemes.length === 0 || listed("https")
      ? "https"
      : listed("http")
        ? "http"
        : null;
  if (scheme === null) return null;
  let path = own(doc, "basePath") ?? "";
  // 2.0 requires the leading slash; a description that leaves it out means it.
  if (typeof path === "string" && path !== "" && !path.startsWith("/")) path = `/${path}`;
  if (
    typeof path !== "string" ||
    (path !== "" && !(path.length <= MAX_BASE_PATH && BASE_PATH.test(path)))
  ) {
    return null;
  }
  const host = own(doc, "host");
  if (host === undefined) return scheme === "https" ? [{ url: path || "/" }] : null;
  if (typeof host !== "string" || host.length > 260 || !HOST.test(host)) return null;
  return [{ url: `${scheme}://${host}${path}` }];
}

/** An object and its copy, still to be filled. */
type Pending = {
  from: unknown[] | Record<string, unknown>;
  to: unknown[] | Record<string, unknown>;
};

/**
 * Copies of the description's objects, each made once, with local references to 2.0's places
 * pointed at 3.0's; schemas, `items`, examples and anything else under them are copied whole,
 * since a schema property may be named `$ref` or `x-anything`.
 */
class Copier {
  declare done: WeakMap<object, unknown[] | Record<string, unknown>>;

  constructor() {
    this.done = new WeakMap();
  }

  copy(node: unknown) {
    const stack: Pending[] = [];
    const start = this.made(node, stack);
    for (let next = stack.pop(); next; next = stack.pop()) {
      const { from, to } = next;
      // made() queues an array's copy as an array and an object's as an object.
      // Stryker disable next-line LogicalOperator: from and to are both arrays or neither
      if (Array.isArray(from) && Array.isArray(to)) {
        for (const v of from) to.push(this.made(v, stack));
      } else if (
        // Stryker disable next-line LogicalOperator: from and to are both arrays or neither
        !Array.isArray(from) &&
        !Array.isArray(to)
      ) {
        for (const key of Object.keys(from)) {
          const v = from[key];
          put(to, key, key === "$ref" && typeof v === "string" ? liftRef(v) : this.made(v, stack));
        }
      }
    }
    return start;
  }

  /**
   * The copy of `v`: a value as it is, an object already copied, or a new empty one queued to
   * be filled.
   */
  made(v: unknown, stack: Pending[]) {
    if (v === null || typeof v !== "object") return v;
    const known = this.done.get(v);
    if (known) return known;
    if (Array.isArray(v)) {
      const fresh: unknown[] = [];
      this.done.set(v, fresh);
      stack.push({ from: v, to: fresh });
      return fresh;
    }
    const fresh: Record<string, unknown> = {};
    this.done.set(v, fresh);
    stack.push({ from: v as Record<string, unknown>, to: fresh });
    return fresh;
  }
}

/**
 * A 2.0 query, path, header or form parameter's value keywords as a 3.0 schema; a `file` is a
 * binary string, as 3.0 writes a file in a multipart body.
 */
function valueSchema(c: Copier, p: Record<string, unknown>) {
  const schema: Record<string, unknown> = {};
  for (const key of VALUE_KEYWORDS) {
    const v = own(p, key);
    if (v !== undefined) schema[key] = c.copy(v);
  }
  if (schema.type === "file") {
    schema.type = "string";
    schema.format = "binary";
  }
  return schema;
}

/**
 * A 2.0 query, path or header parameter as 3.0 writes it.
 */
function parameter(c: Copier, p: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const key of ["name", "in", "required", "description"]) {
    const v = own(p, key);
    if (v !== undefined) out[key] = v;
  }
  out.schema = valueSchema(c, p);
  return out;
}

const carriesBody = (p: unknown) => own(p, "in") === "body" || own(p, "in") === "formData";

/**
 * Splits a list of 2.0 parameters into 3.0 parameters and the body or form ones. A reference to
 * a top-level parameter is looked up only to see whether it is a body or a form one, which 3.0
 * cannot reference as a parameter; any other reference stays one, pointed at 3.0's place, for
 * the converter to resolve or not.
 * @param top  the top-level `parameters`
 */
function splitParameters(
  c: Copier,
  top: Record<string, unknown>,
  raw: unknown,
): { params: unknown[]; bodies: Record<string, unknown>[] } {
  const params: unknown[] = [];
  // Stryker disable next-line ArrayDeclaration: requestBody skips a string, which has no in or name
  const bodies: Record<string, unknown>[] = [];
  if (!Array.isArray(raw)) return { params, bodies };
  for (const entry of raw) {
    const ref = own(entry, "$ref");
    if (ref !== undefined) {
      const target = typeof ref === "string" ? topParameter(top, ref) : undefined;
      if (isObj(target) && carriesBody(target)) bodies.push(target);
      else params.push(c.copy(entry));
    } else if (isObj(entry) && carriesBody(entry)) {
      bodies.push(entry);
    } else {
      params.push(isObj(entry) ? parameter(c, entry) : entry);
    }
  }
  return { params, bodies };
}

/**
 * The top-level parameter a reference names, `#/parameters/<name>` with `~1` and `~0` read;
 * undefined for any other reference. 2.0 parameters are not references themselves.
 */
function topParameter(top: Record<string, unknown>, ref: string) {
  const [from] = PLACES[1];
  if (!ref.startsWith(from)) return undefined;
  const rest = ref.slice(from.length);
  if (rest.includes("/")) return undefined;
  return own(top, rest.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** A JSON media type, as the converter tells one (openapi-index.ts, bodyOf). */
const JSON_MEDIA = /^application\/(?:[\w.+-]*\+)?json$/;

/**
 * The one type of `consumes` the converter would send a body in (JSON, then a form, then the
 * first, as openapi-index.ts's bodyOf chooses), JSON when there is none: the others are never
 * read, and a content entry for each type of each operation would make the lift many times
 * larger than the description.
 */
function sentMedia(consumes: string[]) {
  return (
    consumes.find((m) => JSON_MEDIA.test(mediaOf(m))) ??
    consumes.find((m) => mediaOf(m) === "application/x-www-form-urlencoded") ??
    consumes[0] ??
    "application/json"
  );
}

/**
 * The request body of an operation's body or form parameters, the path's first and the
 * operation's replacing them by name (2.0, as 3.0 does for parameters); `undefined` without
 * one. A body parameter wins over form ones, since 2.0 allows only one of them.
 */
function requestBody(c: Copier, bodies: Record<string, unknown>[], consumes: string[]) {
  // The last, so an operation's own body replaces the path's (the lib target has no findLast).
  const body = bodies.filter((p) => own(p, "in") === "body").pop();
  if (body) {
    const content: Record<string, unknown> = {};
    put(content, sentMedia(consumes), { schema: c.copy(own(body, "schema")) });
    return {
      ...(typeof own(body, "description") === "string"
        ? { description: own(body, "description") }
        : {}),
      ...(own(body, "required") === true ? { required: true } : {}),
      content,
    };
  }
  const fields = new Map<string, Record<string, unknown>>();
  for (const p of bodies) {
    const name = own(p, "name");
    if (typeof name === "string") fields.set(name, p);
  }
  if (fields.size === 0) return undefined;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  let file = false;
  for (const [name, p] of fields) {
    const schema = valueSchema(c, p);
    const description = own(p, "description");
    if (typeof description === "string") schema.description = description;
    put(properties, name, schema);
    if (own(p, "required") === true) required.push(name);
    if (own(p, "type") === "file") file = true;
  }
  const media = consumes.map(mediaOf);
  // A file goes only in a multipart body (2.0); otherwise a form, unless the operation takes
  // only multipart.
  const multipart =
    file ||
    (media.includes("multipart/form-data") && !media.includes("application/x-www-form-urlencoded"));
  return {
    ...(required.length ? { required: true } : {}),
    content: {
      [multipart ? "multipart/form-data" : "application/x-www-form-urlencoded"]: {
        schema: { type: "object", properties, ...(required.length ? { required } : {}) },
      },
    },
  };
}

/**
 * A 2.0 security scheme as 3.0 writes it: a key in a header or a query parameter as it is, basic
 * authentication as `http` `basic`, OAuth 2 as `oauth2`; any other as an empty scheme, which the
 * converter keeps as `other`, and so is a reference. Its description and flows are not read by
 * the converter.
 */
function securityScheme(raw: unknown) {
  // 2.0 allows no reference here; following one would read a schema as a scheme.
  if (own(raw, "$ref") !== undefined) return {};
  const type = own(raw, "type");
  if (type === "apiKey") return { type, in: own(raw, "in"), name: own(raw, "name") };
  if (type === "basic") return { type: "http", scheme: "basic" };
  if (type === "oauth2") return { type, flows: {} };
  return {};
}

/**
 * Each value of a map the description names its parts in, through `lift`, keys kept as they are.
 */
function eachOf(
  raw: unknown,
  lift: (v: unknown) => unknown,
  keep: (v: unknown) => boolean = () => true,
) {
  const out: Record<string, unknown> = {};
  if (!isObj(raw)) return out;
  for (const key of Object.keys(raw)) {
    if (keep(raw[key])) put(out, key, lift(raw[key]));
  }
  return out;
}

/**
 * The OpenAPI 3.0 form of a Swagger 2.0 description (decision 45): `host`, `basePath` and
 * `schemes` to `servers` (null when they name no address Vimma can read, which the converter
 * refuses), `definitions` and the top-level `parameters` to `components`, body and form
 * parameters to a request body in the type of `consumes` the converter sends, and
 * `securityDefinitions` to `components.securitySchemes`, with each local reference to a 2.0
 * place pointed at 3.0's. Only `info.title` of `info` is kept, and responses are left out: the
 * converter reads nothing else of them. Operations past `maxOperations` are not lifted, so a
 * description of many operations costs no more than the converter reads of it, and `onCut` is
 * called when one was left out. Whether it is a description at all is the converter's to decide.
 * @param doc  a description whose `swagger` is "2.0"
 */
export function liftSwagger(
  doc: Record<string, unknown>,
  { maxOperations = Infinity, onCut }: { maxOperations?: number; onCut?: () => void } = {},
): Record<string, unknown> {
  const c = new Copier();
  const rawTop = own(doc, "parameters");
  const top = isObj(rawTop) ? rawTop : {};
  const consumes = mediaList(own(doc, "consumes")) ?? [];
  const rawPaths = own(doc, "paths");
  let count = 0;
  let paths: Record<string, unknown> | undefined;
  if (isObj(rawPaths)) {
    paths = {};
    for (const path of Object.keys(rawPaths)) {
      if (isExtension(path)) continue;
      const item = rawPaths[path];
      if (!isObj(item)) continue;
      const ref = own(item, "$ref");
      if (ref !== undefined) {
        // 2.0 means a path item in another file here; one into this file's paths is read as the
        // lifted item, and one anywhere else would read a schema as operations. The converter
        // counts the operations it reaches this way against its own limit.
        if (typeof ref === "string" && ref.startsWith("#/paths/")) put(paths, path, { $ref: ref });
        continue;
      }
      if (count >= maxOperations) {
        // A path without an operation of its own leaves nothing out.
        if (METHODS.some((m) => isObj(own(item, m)))) {
          onCut?.();
          break;
        }
        continue;
      }
      const shared = splitParameters(c, top, own(item, "parameters"));
      const lifted: Record<string, unknown> = {};
      if (own(item, "parameters") !== undefined) lifted.parameters = shared.params;
      for (const method of METHODS) {
        const op = own(item, method);
        if (!isObj(op)) continue;
        if (count++ >= maxOperations) {
          onCut?.();
          break;
        }
        const mine = splitParameters(c, top, own(op, "parameters"));
        const out: Record<string, unknown> = {};
        for (const key of ["operationId", "summary", "description", "tags"]) {
          const v = own(op, key);
          if (v !== undefined) out[key] = c.copy(v);
        }
        out.parameters = mine.params;
        const body = requestBody(
          c,
          [...shared.bodies, ...mine.bodies],
          mediaList(own(op, "consumes")) ?? consumes,
        );
        if (body) out.requestBody = body;
        lifted[method] = out;
      }
      put(paths, path, lifted);
      // Past the bound only when this path's methods were cut, which onCut has said.
      if (count > maxOperations) break;
    }
  }
  const title = own(own(doc, "info"), "title");
  return {
    openapi: "3.0.3",
    info: title === undefined ? {} : { title },
    servers: serversOf(doc),
    paths,
    components: {
      schemas: eachOf(own(doc, "definitions"), (v) => c.copy(v)),
      parameters: eachOf(
        rawTop,
        (v) => (isObj(v) && own(v, "$ref") === undefined ? parameter(c, v) : c.copy(v)),
        (v) => !carriesBody(v),
      ),
      securitySchemes: eachOf(own(doc, "securityDefinitions"), securityScheme),
    },
  };
}
