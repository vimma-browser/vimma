/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The Swagger 2.0 lift of agent APIs (docs/specs/agent-apis.md, decision 45): a 2.0 description
 * in, the OpenAPI 3.0 shape openapi-index.mjs reads out, by a fixed mapping. Netlify and Slack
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
const PLACES = /** @type {const} */ ([
  ["#/definitions/", "#/components/schemas/"],
  ["#/parameters/", "#/components/parameters/"],
  ["#/responses/", "#/components/responses/"],
]);

/**
 * A 2.0 `host`: a name or an IPv4 address, and a port. Nothing that could make the server's
 * address name another host, user information or a path.
 */
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/i;
/** A 2.0 `basePath`: printable, without space, `?`, `#`, `\`, braces, or a leading `//`. */
const BASE_PATH = /^\/(?!\/)[\x21-\x22\x24-\x3e\x40-\x5b\x5d-\x7a\x7c\x7e]*$/;
const MAX_BASE_PATH = 256;
const MAX_MEDIA = 20;
const MAX_MEDIA_TYPE = 100;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** @param {unknown} obj @param {string} key */
const own = (obj, key) => (isObj(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined);

/**
 * Sets `key` on `obj` as an own property, whatever the key's name.
 * @param {Record<string, unknown>} obj @param {string} key @param {unknown} value
 */
function put(obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

/** @param {string} key */
const isExtension = (key) => key.startsWith("x-");

/** A local reference to a 2.0 place, pointed at 3.0's; any other is left as it is. */
function liftRef(/** @type {string} */ ref) {
  for (const [from, to] of PLACES) {
    if (ref.startsWith(from)) return `${to}${ref.slice(from.length)}`;
  }
  return ref;
}

/** The media type part of a content key, in lower case. */
const mediaOf = (/** @type {string} */ key) => (key.split(";")[0] ?? "").trim().toLowerCase();

/**
 * A `consumes` or `produces` list as kept: strings of a media type's length, at most MAX_MEDIA;
 * `null` when the value is not a list, so the description's own list applies.
 * @param {unknown} raw
 * @returns {string[] | null}
 */
function mediaList(raw) {
  if (!Array.isArray(raw)) return null;
  return raw
    .slice(0, MAX_MEDIA * 4)
    .filter((m) => typeof m === "string" && m.length > 0 && m.length <= MAX_MEDIA_TYPE)
    .slice(0, MAX_MEDIA);
}

/**
 * The servers of a 2.0 description (behaviour 4): `https://` with `host` and `basePath` when
 * `schemes` lists https or is missing, since a missing list means the description's own scheme
 * and Vimma downloads a description only over https or from a file; `basePath` alone, a path on
 * the description's origin, without a host. A description that lists http and not https names
 * its http address, which the converter keeps and `base` refuses as it does a 3.x one, rather
 * than none, which `:api add` would read as the description's own origin.
 * @param {Record<string, unknown>} doc
 * @returns {{ url: string }[]}
 */
function serversOf(doc) {
  const schemes = own(doc, "schemes");
  const listed = (/** @type {string} */ s) =>
    Array.isArray(schemes) && schemes.some((v) => typeof v === "string" && v.toLowerCase() === s);
  const scheme =
    schemes === undefined || listed("https") ? "https" : listed("http") ? "http" : null;
  if (scheme === null) return [];
  const rawPath = own(doc, "basePath");
  if (
    rawPath !== undefined &&
    !(typeof rawPath === "string" && rawPath.length <= MAX_BASE_PATH && BASE_PATH.test(rawPath))
  ) {
    return [];
  }
  const path = typeof rawPath === "string" ? rawPath : "";
  const host = own(doc, "host");
  if (host === undefined) return scheme === "https" ? [{ url: path || "/" }] : [];
  if (typeof host !== "string" || host.length > 260 || !HOST.test(host)) return [];
  return [{ url: `${scheme}://${host}${path}` }];
}

/**
 * Copies of the description's objects, each made once, with local references to 2.0's places
 * pointed at 3.0's; schemas, `items`, examples and anything else under them are copied whole,
 * since a schema property may be named `$ref` or `x-anything`.
 * @typedef {{ from: unknown[] | Record<string, unknown>, to: unknown[] | Record<string, unknown> }}
 *   Pending  an object and its copy, still to be filled
 */
class Copier {
  constructor() {
    /** @type {WeakMap<object, unknown[] | Record<string, unknown>>} */
    this.done = new WeakMap();
  }

  /** @param {unknown} node */
  copy(node) {
    /** @type {Pending[]} */
    const stack = [];
    const start = this.made(node, stack);
    for (let next = stack.pop(); next; next = stack.pop()) {
      const { from, to } = next;
      if (Array.isArray(from) && Array.isArray(to)) {
        for (const v of from) to.push(this.made(v, stack));
      } else if (!Array.isArray(from) && !Array.isArray(to)) {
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
   * @param {unknown} v @param {Pending[]} stack
   */
  made(v, stack) {
    if (v === null || typeof v !== "object") return v;
    const known = this.done.get(v);
    if (known) return known;
    if (Array.isArray(v)) {
      /** @type {unknown[]} */
      const fresh = [];
      this.done.set(v, fresh);
      stack.push({ from: v, to: fresh });
      return fresh;
    }
    /** @type {Record<string, unknown>} */
    const fresh = {};
    this.done.set(v, fresh);
    stack.push({ from: /** @type {Record<string, unknown>} */ (v), to: fresh });
    return fresh;
  }
}

/**
 * A 2.0 query, path, header or form parameter's value keywords as a 3.0 schema; a `file` is a
 * binary string, as 3.0 writes a file in a multipart body.
 * @param {Copier} c @param {Record<string, unknown>} p
 */
function valueSchema(c, p) {
  /** @type {Record<string, unknown>} */
  const schema = {};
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
 * @param {Copier} c @param {Record<string, unknown>} p
 */
function parameter(c, p) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of ["name", "in", "required", "description"]) {
    const v = own(p, key);
    if (v !== undefined) out[key] = v;
  }
  out.schema = valueSchema(c, p);
  return out;
}

/** @param {unknown} p */
const carriesBody = (p) => own(p, "in") === "body" || own(p, "in") === "formData";

/**
 * Splits a list of 2.0 parameters into 3.0 parameters and the body or form ones. A reference to
 * a top-level parameter is looked up only to see whether it is a body or a form one, which 3.0
 * cannot reference as a parameter; any other reference stays one, pointed at 3.0's place, for
 * the converter to resolve or not.
 * @param {Copier} c @param {Record<string, unknown>} top  the top-level `parameters`
 * @param {unknown} raw
 * @returns {{ params: unknown[], bodies: Record<string, unknown>[] }}
 */
function splitParameters(c, top, raw) {
  /** @type {unknown[]} */
  const params = [];
  /** @type {Record<string, unknown>[]} */
  const bodies = [];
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
 * @param {Record<string, unknown>} top @param {string} ref
 */
function topParameter(top, ref) {
  const [from] = PLACES[1];
  if (!ref.startsWith(from)) return undefined;
  const rest = ref.slice(from.length);
  if (rest.includes("/")) return undefined;
  return own(top, rest.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/**
 * The request body of an operation's body or form parameters, the path's first and the
 * operation's replacing them by name (2.0, as 3.0 does for parameters); `undefined` without
 * one. A body parameter wins over form ones, since 2.0 allows only one of them.
 * @param {Copier} c @param {Record<string, unknown>[]} bodies @param {string[]} consumes
 */
function requestBody(c, bodies, consumes) {
  // The last, so an operation's own body replaces the path's (the lib target has no findLast).
  const body = bodies.filter((p) => own(p, "in") === "body").pop();
  if (body) {
    /** @type {Record<string, unknown>} */
    const content = {};
    const schema = c.copy(own(body, "schema"));
    for (const media of consumes.length ? consumes : ["application/json"]) {
      put(content, media, { schema });
    }
    return {
      ...(typeof own(body, "description") === "string"
        ? { description: own(body, "description") }
        : {}),
      ...(own(body, "required") === true ? { required: true } : {}),
      content,
    };
  }
  /** @type {Map<string, Record<string, unknown>>} */
  const fields = new Map();
  for (const p of bodies) {
    const name = own(p, "name");
    if (typeof name === "string") fields.set(name, p);
  }
  if (fields.size === 0) return undefined;
  /** @type {Record<string, unknown>} */
  const properties = {};
  /** @type {string[]} */
  const required = [];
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
 * A 2.0 response as 3.0 writes it: its schema under each `produces` type. Its headers and
 * examples are not read by the converter and are left out.
 * @param {Copier} c @param {unknown} raw @param {string[]} produces
 */
function response(c, raw, produces) {
  if (!isObj(raw) || own(raw, "$ref") !== undefined) return c.copy(raw);
  /** @type {Record<string, unknown>} */
  const out = {};
  if (own(raw, "description") !== undefined) out.description = own(raw, "description");
  if (own(raw, "schema") !== undefined) {
    const schema = c.copy(own(raw, "schema"));
    /** @type {Record<string, unknown>} */
    const content = {};
    for (const media of produces.length ? produces : ["application/json"]) {
      put(content, media, { schema });
    }
    out.content = content;
  }
  return out;
}

/**
 * The responses of an operation, or the top-level ones, without extensions.
 * @param {Copier} c @param {unknown} raw @param {string[]} produces
 */
function responses(c, raw, produces) {
  if (!isObj(raw)) return c.copy(raw);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!isExtension(key)) put(out, key, response(c, raw[key], produces));
  }
  return out;
}

/**
 * A 2.0 security scheme as 3.0 writes it: a key in a header or a query parameter as it is, basic
 * authentication as `http` `basic`, OAuth 2 as `oauth2`; any other as an empty scheme, which the
 * converter keeps as `other`. Its description and flows are not read by the converter.
 * @param {Copier} c @param {unknown} raw
 */
function securityScheme(c, raw) {
  if (own(raw, "$ref") !== undefined) return c.copy(raw);
  const type = own(raw, "type");
  if (type === "apiKey") return { type, in: own(raw, "in"), name: own(raw, "name") };
  if (type === "basic") return { type: "http", scheme: "basic" };
  if (type === "oauth2") return { type, flows: {} };
  return {};
}

/**
 * Each value of a map the description names its parts in, through `lift`, keys kept as they are.
 * @param {unknown} raw @param {(v: unknown) => unknown} lift
 * @param {(v: unknown) => boolean} [keep]
 */
function eachOf(raw, lift, keep = () => true) {
  /** @type {Record<string, unknown>} */
  const out = {};
  if (!isObj(raw)) return out;
  for (const key of Object.keys(raw)) {
    if (keep(raw[key])) put(out, key, lift(raw[key]));
  }
  return out;
}

/**
 * The OpenAPI 3.0 form of a Swagger 2.0 description (decision 45): `host`, `basePath` and
 * `schemes` to `servers`, `definitions` to `components.schemas`, top-level `parameters` and
 * `responses` to `components`, body and form parameters to a request body in the types
 * `consumes` names, a response's schema to the types `produces` names, and
 * `securityDefinitions` to `components.securitySchemes`, with each local reference to a 2.0
 * place pointed at 3.0's. Whether it is a description at all is the converter's to decide.
 * @param {Record<string, unknown>} doc  a description whose `swagger` is "2.0"
 * @returns {Record<string, unknown>}
 */
export function liftSwagger(doc) {
  const c = new Copier();
  const rawTop = own(doc, "parameters");
  const top = isObj(rawTop) ? rawTop : {};
  const consumes = mediaList(own(doc, "consumes")) ?? [];
  const produces = mediaList(own(doc, "produces")) ?? [];
  const rawPaths = own(doc, "paths");
  /** @type {Record<string, unknown> | undefined} */
  let paths;
  if (isObj(rawPaths)) {
    paths = {};
    for (const path of Object.keys(rawPaths)) {
      if (isExtension(path)) continue;
      const item = rawPaths[path];
      if (!isObj(item)) continue;
      if (own(item, "$ref") !== undefined) {
        put(paths, path, c.copy({ $ref: own(item, "$ref") }));
        continue;
      }
      const shared = splitParameters(c, top, own(item, "parameters"));
      /** @type {Record<string, unknown>} */
      const lifted = {};
      if (own(item, "parameters") !== undefined) lifted.parameters = shared.params;
      for (const method of METHODS) {
        const op = own(item, method);
        if (!isObj(op)) continue;
        const mine = splitParameters(c, top, own(op, "parameters"));
        /** @type {Record<string, unknown>} */
        const out = {};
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
        if (own(op, "responses") !== undefined) {
          out.responses = responses(
            c,
            own(op, "responses"),
            mediaList(own(op, "produces")) ?? produces,
          );
        }
        lifted[method] = out;
      }
      put(paths, path, lifted);
    }
  }
  return {
    openapi: "3.0.3",
    info: c.copy(own(doc, "info")),
    servers: serversOf(doc),
    paths,
    components: {
      schemas: eachOf(own(doc, "definitions"), (v) => c.copy(v)),
      parameters: eachOf(
        rawTop,
        (v) => (isObj(v) && own(v, "$ref") === undefined ? parameter(c, v) : c.copy(v)),
        (v) => !carriesBody(v),
      ),
      responses: responses(c, own(doc, "responses"), produces),
      securitySchemes: eachOf(own(doc, "securityDefinitions"), (v) => securityScheme(c, v)),
    },
  };
}
