/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A recorded description as an OpenAPI 3.1 document (docs/specs/recorded-api-export.md
 * behaviours 7 to 15): the file `:api export <name>` writes, which the user may pass on. Its
 * only input is the description, so no setting of the service and no value kept beside it can
 * reach the file, and it writes the description's names and types by a fixed mapping and
 * nothing else: no format, enum or example is inferred, since the description holds no value
 * to read one from. An operation that OpenAPI cannot name is left out and listed, so that a
 * reader of the file does not take a part of the recording for the whole.
 */

import { BARE_MEDIA_TYPE } from "./recorded-constants.mjs";

/** @typedef {import("./recorded-description.mjs").RecordedDescription} RecordedDescription */
/** @typedef {import("./recorded-description.mjs").RecordedOperation} RecordedOperation */
/** @typedef {import("./recorded-description.mjs").FieldShape} FieldShape */
/** @typedef {"graphql" | "method" | "same path on another host" | "same path"} LeftOutReason */
/** @typedef {{ id: string, reason: LeftOutReason }} LeftOut */

export const OPENAPI_VERSION = "3.1.0";

/**
 * `info.description` (behaviour 8, decision 5): the file travels without Vimma's own notice, and
 * its reader may not be the person who recorded it.
 */
export const INFO_DESCRIPTION =
  "Vimma recorded this document from the requests that the site's own pages made. The site " +
  "does not publish it and may change these requests without notice, and it may not allow " +
  "automated use. The requests were made with the site's session cookie, when it set one, which " +
  "this document does not describe.";

/** A response's `description`, which OpenAPI requires (§4.8.17.1). */
export const REPLY_DESCRIPTION = "The reply the site gave when last seen.";

/** Behaviour 14, in the order a notice counts them. */
export const LEFT_OUT_REASONS = Object.freeze(
  /** @type {LeftOutReason[]} */ (["graphql", "method", "same path on another host", "same path"]),
);

/** OpenAPI's eight methods (§4.8.9.1), in the order a path item lists them. */
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

/**
 * Headers OpenAPI ignores as parameters (§4.8.12.2). The reader refuses `Accept` and
 * `Content-Type` among a description's headers already, since the browser sets them; they are
 * listed so that the export holds to OpenAPI's rule whatever the reader admits later.
 */
const NO_PARAMETER = new Set(["accept", "content-type", "authorization"]);

/** The one security scheme the document can declare (behaviour 12). */
const SCHEME = "authorization";

/** Compares by UTF-16 code units, the same on every locale. */
const byCode = (/** @type {string} */ a, /** @type {string} */ b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A new object with `entries` in their order. It has no prototype, so a name of the description
 * such as `constructor` stays a plain key.
 * @param {[string, unknown][]} entries
 * @returns {Record<string, unknown>}
 */
function ordered(entries) {
  /** @type {Record<string, unknown>} */
  const out = Object.create(null);
  for (const [k, v] of entries) out[k] = v;
  return out;
}

/**
 * The schema of a shape (behaviour 10): types, maps and lists as the description holds them,
 * with no keyword that states a value.
 * @param {FieldShape} shape
 * @returns {Record<string, unknown>}
 */
function schemaOf(shape) {
  if (typeof shape === "string") {
    const types = shape.split("|");
    return ordered([["type", types.length === 1 ? types[0] : types]]);
  }
  if (Array.isArray(shape)) {
    return ordered([
      ["type", "array"],
      ["items", schemaOf(/** @type {FieldShape} */ (shape[0]))],
    ]);
  }
  return objectSchema(shape, []);
}

/**
 * An object's schema; `required` only for a reply's top level (decision 4).
 * @param {Record<string, FieldShape>} fields
 * @param {readonly string[]} required
 */
function objectSchema(fields, required) {
  const names = Object.keys(fields).sort(byCode);
  /** @type {[string, unknown][]} */
  const out = [["type", "object"]];
  if (names.length > 0) {
    out.push([
      "properties",
      ordered(names.map((n) => [n, schemaOf(/** @type {FieldShape} */ (fields[n]))])),
    ]);
  }
  if (required.length > 0) out.push(["required", [...required].sort(byCode)]);
  return ordered(out);
}

/**
 * A body's media type without its parameters, which can hold a value (a multipart boundary),
 * held to the recorder's rule; a hand-edited one that breaks it is application/octet-stream.
 * @param {string} contentType
 */
function bareType(contentType) {
  const type = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return BARE_MEDIA_TYPE.test(type) ? type : "application/octet-stream";
}

/**
 * `requestBody` (behaviour 9): JSON, also when the page sent it as text/plain, since a kept
 * media type stays out (decision 8), and a list of objects as an array of them; a form with its names; any other body by its media type
 * and no schema, since the description holds nothing of it.
 * @param {NonNullable<RecordedOperation["body"]>} body
 */
function requestBody(body) {
  // A list body (recorded-apis decision 53) is a list of objects with the recorded fields.
  const json = (/** @type {Record<string, unknown>} */ schema) =>
    body.type === "json" && body.list
      ? ordered([
          ["type", "array"],
          ["items", schema],
        ])
      : schema;
  const content =
    body.type === "json"
      ? ordered([["application/json", ordered([["schema", json(objectSchema(body.fields, []))]])]])
      : body.type === "form"
        ? ordered([
            [
              "application/x-www-form-urlencoded",
              ordered([["schema", objectSchema(body.fields, [])]]),
            ],
          ])
        : ordered([[bareType(body.contentType), ordered([])]]);
  return ordered([["content", content]]);
}

/**
 * `responses`: the status last seen, with the reply's schema when it was JSON.
 * @param {RecordedOperation} op
 */
function responses(op) {
  /** @type {[string, unknown][]} */
  const reply = [["description", REPLY_DESCRIPTION]];
  if (op.replyTop !== "other") {
    const schema =
      op.replyTop === "object"
        ? objectSchema(op.reply, op.replyAlways)
        : ordered([["type", "array"]]);
    reply.push(["content", ordered([["application/json", ordered([["schema", schema]])]])]);
  }
  return ordered([[String(op.status), ordered(reply)]]);
}

const STRING = () => ordered([["type", "string"]]);

/**
 * A header parameter, required with its source for a derived value (behaviour 11).
 * @param {string} name
 * @param {import("./recorded-description.mjs").DerivedValue | undefined} derived
 */
function headerParameter(name, derived) {
  if (!derived) {
    return ordered([
      ["name", name],
      ["in", "header"],
      ["schema", STRING()],
    ]);
  }
  const from = derived.from;
  return ordered([
    ["name", name],
    ["in", "header"],
    ["required", true],
    ["schema", STRING()],
    [
      "description",
      "cookie" in from
        ? `The value of the cookie ${from.cookie}.`
        : `The value of the field ${from.field} in the reply of ${from.operation}.`,
    ],
    [
      "x-vimma-derived",
      "cookie" in from
        ? ordered([["cookie", from.cookie]])
        : ordered([
            ["operation", from.operation],
            ["field", from.field],
          ]),
    ],
  ]);
}

/**
 * The parameters of `op`: its path's, its query names and its script-set headers, each group in
 * a fixed order; never Accept, Content-Type or Authorization (behaviour 12).
 * @param {RecordedOperation} op
 */
function parameters(op) {
  /** @type {unknown[]} */
  const out = [];
  for (const segment of op.path.split("/")) {
    const m = /^\{(p\d+)\}$/.exec(segment);
    if (m) {
      out.push(
        ordered([
          ["name", m[1]],
          ["in", "path"],
          ["required", true],
          ["schema", STRING()],
        ]),
      );
    }
  }
  for (const name of [...op.query].sort(byCode)) {
    out.push(
      ordered([
        ["name", name],
        ["in", "query"],
        // A paging name every recorded request sent is required (recorded-apis decision 74).
        ...(op.paging?.includes(name)
          ? [/** @type {[string, unknown]} */ (["required", true])]
          : []),
        ["schema", STRING()],
      ]),
    );
  }
  // One parameter for each header name in any case, named as the derived value names it, since
  // that is the name a request needs it under.
  /** @type {Map<string, string>} */
  const headers = new Map();
  for (const name of op.headers) headers.set(name.toLowerCase(), name);
  for (const d of op.derived) headers.set(d.header.toLowerCase(), d.header);
  const names = [...headers.entries()]
    .filter(([lower]) => !NO_PARAMETER.has(lower))
    .map(([, name]) => name)
    .sort(byCode);
  for (const name of names) {
    out.push(
      headerParameter(
        name,
        op.derived.find((d) => d.header.toLowerCase() === name.toLowerCase()),
      ),
    );
  }
  return out;
}

/**
 * Whether the page's script signed `op` with an Authorization header: one it set, or one the
 * description derives, which a hand-edited file may name in `derived` alone.
 * @param {RecordedOperation} op
 */
const signs = (op) =>
  [...op.headers, ...op.derived.map((d) => d.header)].some(
    (h) => h.toLowerCase() === "authorization",
  );

/**
 * One operation of `paths`.
 * @param {RecordedOperation} op
 * @param {string | null} server  the document's host
 */
function operationOut(op, server) {
  /** @type {[string, unknown][]} */
  const out = [["operationId", op.id]];
  const params = parameters(op);
  if (params.length > 0) out.push(["parameters", params]);
  if (op.body !== null) out.push(["requestBody", requestBody(op.body)]);
  out.push(["responses", responses(op)]);
  if (signs(op)) out.push(["security", [ordered([[SCHEME, []]])]]);
  if (op.host !== server) out.push(["servers", [ordered([["url", `https://${op.host}`]])]]);
  return ordered(out);
}

/**
 * The OpenAPI document of `description`, and the operations left out of it with their reasons
 * (behaviour 14), by id. The same description gives the same document, whatever the order of
 * its operations.
 * @param {RecordedDescription} description
 * @returns {{ document: Record<string, unknown>, leftOut: LeftOut[] }}
 */
export function exportOpenApi(description) {
  const operations = [...description.operations].sort((a, b) => byCode(a.id, b.id));
  /** @type {LeftOut[]} */
  const leftOut = [];
  /** @type {RecordedOperation[]} */
  const exported = [];
  /** @type {Map<string, RecordedOperation>} */
  const taken = new Map();
  for (const op of operations) {
    if (op.kind === "graphql") {
      leftOut.push({ id: op.id, reason: "graphql" });
      continue;
    }
    if (!METHODS.includes(op.method.toLowerCase())) {
      leftOut.push({ id: op.id, reason: "method" });
      continue;
    }
    // Paths of one hierarchy are one path (§4.8.8.1); a recorded path names its parameters
    // p1, p2, … in order, so two templates of one hierarchy are the same text.
    const key = `${op.method} ${op.path}`;
    const first = taken.get(key);
    if (first) {
      leftOut.push({
        id: op.id,
        reason: first.host === op.host ? "same path" : "same path on another host",
      });
      continue;
    }
    taken.set(key, op);
    exported.push(op);
  }

  /** @type {Map<string, number>} */
  const perHost = new Map();
  for (const op of exported) perHost.set(op.host, (perHost.get(op.host) ?? 0) + 1);
  const server =
    [...perHost.entries()].sort((a, b) => b[1] - a[1] || byCode(a[0], b[0]))[0]?.[0] ?? null;

  /** @type {Map<string, Map<string, unknown>>} */
  const items = new Map();
  for (const op of exported) {
    const item = items.get(op.path) ?? new Map();
    item.set(op.method.toLowerCase(), operationOut(op, server));
    items.set(op.path, item);
  }
  const paths = ordered(
    [...items.keys()].sort(byCode).map((path) => {
      const item = /** @type {Map<string, unknown>} */ (items.get(path));
      return [path, ordered(METHODS.filter((m) => item.has(m)).map((m) => [m, item.get(m)]))];
    }),
  );

  /** @type {[string, unknown][]} */
  const out = [
    ["openapi", OPENAPI_VERSION],
    [
      "info",
      ordered([
        ["title", `${description.site} (recorded)`],
        ["version", description.recorded],
        ["description", INFO_DESCRIPTION],
      ]),
    ],
  ];
  if (server !== null) out.push(["servers", [ordered([["url", `https://${server}`]])]]);
  out.push(["paths", paths]);
  if (exported.some(signs)) {
    out.push([
      "components",
      ordered([
        [
          "securitySchemes",
          ordered([
            [
              SCHEME,
              ordered([
                ["type", "apiKey"],
                ["in", "header"],
                ["name", "Authorization"],
              ]),
            ],
          ]),
        ],
      ]),
    ]);
  }
  out.push([
    "x-vimma-left-out",
    leftOut.map((l) =>
      ordered([
        ["id", l.id],
        ["reason", l.reason],
      ]),
    ),
  ]);
  return { document: ordered(out), leftOut };
}

/**
 * The document's text: two-space indent, final newline. Its keys are already in a fixed order,
 * so the same description exports to the same bytes and two exports can be compared.
 * @param {Record<string, unknown>} document
 */
export function exportText(document) {
  return `${JSON.stringify(document, null, 2)}\n`;
}
