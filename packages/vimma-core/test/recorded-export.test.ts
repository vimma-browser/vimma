// The OpenAPI export of a recorded description (docs/specs/recorded-api-export.md behaviours 7
// to 15): a file the user may pass on, so it holds the description's names and types by a
// fixed mapping and nothing else: no value of a request or a reply, no setting of the user's,
// and no operation that OpenAPI cannot name, which it lists instead.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { buildIndex } from "../src/api/openapi-index.ts";
import { readDescription } from "../src/api/recorded-description.ts";
import {
  INFO_DESCRIPTION,
  LEFT_OUT_REASONS,
  REPLY_DESCRIPTION,
  OPENAPI_VERSION,
  exportOpenApi,
  exportText,
} from "../src/api/recorded-export.ts";
import { comparatorOf, expectOrderSigns, hasKey } from "./comparator.ts";
import { recordedDescription } from "./recorded-arb.ts";
import { FUZZ_TIMEOUT, fuzz, throwsOnly } from "./fuzz/harness.ts";

const FIXTURE = readFileSync(
  new URL("./fixtures/recorded/shop.recorded.json", import.meta.url),
  "utf8",
);

/** The OpenAPI Initiative's schema of 3.1 documents (fixtures/openapi/README.md). */
const OAS_SCHEMA = readFileSync(
  new URL("./fixtures/openapi/oas-3.1-schema-2022-10-07.json", import.meta.url),
  "utf8",
);
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
// Ajv 8.20 resolves the schema's `$dynamicRef: "#meta"` to the enclosing definition instead of its
// one `$dynamicAnchor` (in `$defs/schema`), and then holds a parameter's `schema` to the rules of
// a parameter. With no other anchor in scope, the reference is that static one.
const validOpenApi = ajv.compile(
  JSON.parse(OAS_SCHEMA.replaceAll('"$dynamicRef": "#meta"', '"$ref": "#/$defs/schema"')),
);

/** Throws with the validator's errors when `doc` is not an OpenAPI 3.1 document. */
function expectValid(doc: unknown) {
  if (!validOpenApi(doc)) {
    throw new Error(`not OpenAPI 3.1: ${JSON.stringify(validOpenApi.errors?.slice(0, 5))}`);
  }
}

/** A fresh, mutable copy of the fixture's object. */
function shop(): any {
  return JSON.parse(FIXTURE);
}

const op = (d: any, id: string) => d.operations.find((o: any) => o.id === id);
const GET = "get-api-products-p1";
const POST = "post-api-basket-items";
const GQL = "api:query-SearchProducts";

/** A plain REST operation of shop.example, with `over` laid on it. */
function rest(id: string, over: Record<string, unknown> = {}): any {
  return {
    id,
    kind: "rest",
    read: true,
    callable: true,
    method: "GET",
    host: "shop.example",
    from: "shop.example",
    path: `/api/${id}`,
    query: [],
    headers: [],
    body: null,
    status: 200,
    replyTop: "object",
    reply: {},
    replyAlways: [],
    seen: 1,
    derived: [],
    ...over,
  };
}

/** The fixture with `edit` applied, checked by readDescription as a kept file is. */
function described(edit: (d: any) => void = () => {}): any {
  const d = shop();
  edit(d);
  const r = readDescription(JSON.stringify(d));
  if (!("description" in r)) throw new Error(r.error);
  return r.description;
}

/** The document of the fixture with `edit`, as plain JSON (the text parsed back). */
function exported(edit?: (d: any) => void): any {
  return JSON.parse(exportText(exportOpenApi(described(edit)).document));
}

describe("the document", () => {
  test("a REST operation becomes a method of its path with its id", () => {
    const doc = exported();
    expect(doc.openapi).toBe("3.1.0");
    expect(OPENAPI_VERSION).toBe("3.1.0");
    expect(doc.info).toEqual({
      title: "shop.example (recorded)",
      version: "2026-12-03",
      description: INFO_DESCRIPTION,
    });
    expect(doc.servers).toEqual([{ url: "https://shop.example" }]);
    expect(Object.keys(doc.paths)).toEqual(["/api/basket/items", "/api/products/{p1}"]);
    expect(Object.keys(doc.paths["/api/products/{p1}"])).toEqual(["get"]);
    expect(doc.paths["/api/products/{p1}"].get.operationId).toBe(GET);
    expect(doc.paths["/api/basket/items"].post.operationId).toBe(POST);
  });

  test("the head says what the document is, in fixed words", () => {
    expect(INFO_DESCRIPTION).toMatch(/Vimma recorded/);
    expect(INFO_DESCRIPTION).toMatch(/does not publish/);
    expect(INFO_DESCRIPTION).toMatch(/without notice/);
    expect(INFO_DESCRIPTION).toMatch(/automated use/);
    expect(INFO_DESCRIPTION).toMatch(/session cookie/);
  });

  test("path, query and script-set header names become parameters", () => {
    const doc = exported((d) => {
      op(d, GET).query = ["lang", "fields[]"];
      op(d, GET).headers = ["X-Client", "X-Api-Version"];
    });
    expect(doc.paths["/api/products/{p1}"].get.parameters).toEqual([
      { name: "p1", in: "path", required: true, schema: { type: "string" } },
      { name: "fields[]", in: "query", schema: { type: "string" } },
      { name: "lang", in: "query", schema: { type: "string" } },
      { name: "X-Api-Version", in: "header", schema: { type: "string" } },
      { name: "X-Client", in: "header", schema: { type: "string" } },
    ]);
  });

  // Recorded-apis decision 74: a paging name every request sent is required, as a call holds it.
  test("a paging name every request sent is a required query parameter", () => {
    const doc = exported((d) => {
      op(d, GET).query = ["lang", "offset"];
      op(d, GET).paging = ["offset"];
    });
    expect(doc.paths["/api/products/{p1}"].get.parameters.slice(1)).toEqual([
      { name: "lang", in: "query", schema: { type: "string" } },
      { name: "offset", in: "query", required: true, schema: { type: "string" } },
    ]);
  });

  test("an operation with no parameter has no parameters list", () => {
    const doc = exported((d) => {
      op(d, POST).headers = [];
      op(d, POST).derived = [];
    });
    expect(doc.paths["/api/basket/items"].post).not.toHaveProperty("parameters");
  });

  test("shapes become schemas: one type, several types, a map, a list, a plain object and array", () => {
    const doc = exported((d) => {
      op(d, GET).reply = {
        id: "number",
        name: "string|null",
        flags: "boolean|null|array",
        none: "null",
        price: { amount: "number", tags: ["string"] },
        lines: [{ sku: "string", extra: "object" }],
        meta: "object",
        list: "array",
      };
      op(d, GET).replyAlways = ["id"];
    });
    const schema =
      doc.paths["/api/products/{p1}"].get.responses["200"].content["application/json"].schema;
    expect(schema).toEqual({
      type: "object",
      properties: {
        flags: { type: ["boolean", "null", "array"] },
        id: { type: "number" },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: { extra: { type: "object" }, sku: { type: "string" } },
          },
        },
        list: { type: "array" },
        meta: { type: "object" },
        name: { type: ["string", "null"] },
        none: { type: "null" },
        price: {
          type: "object",
          properties: {
            amount: { type: "number" },
            tags: { type: "array", items: { type: "string" } },
          },
        },
      },
      required: ["id"],
    });
  });

  test("the names every reply held are required, and nothing else is", () => {
    const doc = exported();
    const get = doc.paths["/api/products/{p1}"].get;
    expect(get.responses).toEqual({
      "200": {
        description: expect.any(String),
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                id: { type: "number" },
                name: { type: "string" },
                price: {
                  type: "object",
                  properties: { amount: { type: "number" }, currency: { type: "string" } },
                },
              },
              required: ["id", "name", "price"],
            },
          },
        },
      },
    });
    const post = doc.paths["/api/basket/items"].post;
    expect(post.requestBody).toEqual({
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: { productId: { type: "number" }, quantity: { type: "number" } },
          },
        },
      },
    });
    // No `required` below a reply's top level, and none in a request body.
    const text = JSON.stringify(doc);
    expect(text.match(/"required":\[/g)?.length).toBe(2);
  });

  test("a reply that is a list, or not JSON, and one where no name was always there", () => {
    const doc = exported((d) => {
      op(d, GET).replyTop = "array";
      op(d, GET).reply = {};
      op(d, GET).replyAlways = [];
      op(d, POST).replyTop = "other";
      op(d, POST).reply = {};
      op(d, POST).replyAlways = [];
      op(d, POST).status = 204;
    });
    expect(doc.paths["/api/products/{p1}"].get.responses["200"].content).toEqual({
      "application/json": { schema: { type: "array" } },
    });
    expect(doc.paths["/api/basket/items"].post.responses).toEqual({
      "204": { description: expect.any(String) },
    });
  });

  test("a body that is not JSON keeps its media type and has no schema", () => {
    const doc = exported((d) => {
      op(d, POST).body = { type: "other", contentType: "application/x-protobuf" };
    });
    expect(doc.paths["/api/basket/items"].post.requestBody).toEqual({
      content: { "application/x-protobuf": {} },
    });
  });

  test("a media type is written without its parameters, which can hold a value", () => {
    const doc = exported((d) => {
      op(d, POST).body = { type: "other", contentType: "multipart/form-data; boundary=a1b2c3" };
    });
    expect(doc.paths["/api/basket/items"].post.requestBody).toEqual({
      content: { "multipart/form-data": {} },
    });
    const odd = exported((d) => {
      op(d, POST).body = { type: "other", contentType: "not a type" };
    });
    expect(odd.paths["/api/basket/items"].post.requestBody).toEqual({
      content: { "application/octet-stream": {} },
    });
  });

  test("JSON sent as text/plain is exported as application/json, a form with its names", () => {
    const plain = exported((d) => {
      op(d, POST).body = { type: "json", fields: { q: "string" }, contentType: "text/plain" };
    });
    expect(plain.paths["/api/basket/items"].post.requestBody).toEqual({
      content: {
        "application/json": { schema: { type: "object", properties: { q: { type: "string" } } } },
      },
    });
    const form = exported((d) => {
      op(d, POST).body = { type: "form", fields: { email: "string", next: "string" } };
    });
    expect(form.paths["/api/basket/items"].post.requestBody).toEqual({
      content: {
        "application/x-www-form-urlencoded": {
          schema: {
            type: "object",
            properties: { email: { type: "string" }, next: { type: "string" } },
          },
        },
      },
    });
  });

  test("a JSON list body is exported as an array of its elements' object (decision 53)", () => {
    const doc = exported((d) => {
      op(d, POST).body = {
        type: "json",
        list: true,
        fields: { productId: "string", amount: "number" },
      };
    });
    expect(validOpenApi(doc)).toBe(true);
    expect(doc.paths["/api/basket/items"].post.requestBody).toEqual({
      content: {
        "application/json": {
          schema: {
            type: "array",
            items: {
              type: "object",
              properties: { amount: { type: "number" }, productId: { type: "string" } },
            },
          },
        },
      },
    });
  });

  test("a derived value is a required header parameter that names its source", () => {
    const fromCookie = exported();
    expect(fromCookie.paths["/api/basket/items"].post.parameters).toEqual([
      {
        name: "X-CSRF-Token",
        in: "header",
        required: true,
        schema: { type: "string" },
        description: "The value of the cookie csrf.",
        "x-vimma-derived": { cookie: "csrf" },
      },
    ]);
    const fromReply = exported((d) => {
      op(d, POST).derived = [
        { header: "X-CSRF-Token", from: { operation: GET, field: "meta.csrfToken" } },
      ];
    });
    expect(fromReply.paths["/api/basket/items"].post.parameters).toEqual([
      {
        name: "X-CSRF-Token",
        in: "header",
        required: true,
        schema: { type: "string" },
        description: `The value of the field meta.csrfToken in the reply of ${GET}.`,
        "x-vimma-derived": { operation: GET, field: "meta.csrfToken" },
      },
    ]);
  });

  test("a cookie without a name is named as one", () => {
    const doc = exported((d) => {
      op(d, POST).derived = [{ header: "X-CSRF-Token", from: { cookie: "" } }];
    });
    expect(doc.paths["/api/basket/items"].post.parameters).toEqual([
      {
        name: "X-CSRF-Token",
        in: "header",
        required: true,
        schema: { type: "string" },
        description: "The value of the cookie without a name.",
        "x-vimma-derived": { cookie: "" },
      },
    ]);
  });

  test("a derived header the script-set names lack is still a parameter, once", () => {
    const doc = exported((d) => {
      op(d, POST).headers = ["x-csrf-token", "X-Other"];
    });
    const names = doc.paths["/api/basket/items"].post.parameters.map((p: any) => p.name);
    expect(names).toEqual(["X-CSRF-Token", "X-Other"]);
    const missing = exported((d) => {
      op(d, POST).headers = [];
    });
    expect(missing.paths["/api/basket/items"].post.parameters).toHaveLength(1);
  });

  test("Authorization is a security scheme, and Accept and Content-Type are no parameter", () => {
    const doc = exported((d) => {
      op(d, GET).headers = ["authorization", "X-Client"];
      op(d, GET).accept = "application/json";
      op(d, POST).body.contentType = "text/plain";
    });
    const get = doc.paths["/api/products/{p1}"].get;
    expect(get.security).toEqual([{ authorization: [] }]);
    expect(get.parameters.map((p: any) => p.name)).toEqual(["p1", "lang", "X-Client"]);
    expect(doc.components).toEqual({
      securitySchemes: {
        authorization: { type: "apiKey", in: "header", name: "Authorization" },
      },
    });
    expect(doc.paths["/api/basket/items"].post).not.toHaveProperty("security");
    const text = exportText(exportOpenApi(described()).document);
    expect(text).not.toMatch(/"(?:Accept|Content-Type)"/i);
    expect(exported()).not.toHaveProperty("components");
  });

  test("an Authorization the description derives and does not list still requires the scheme", () => {
    const doc = exported((d) => {
      op(d, GET).derived = [{ header: "Authorization", from: { cookie: "bearer" } }];
    });
    const get = doc.paths["/api/products/{p1}"].get;
    expect(get.security).toEqual([{ authorization: [] }]);
    expect(get.parameters.map((p: any) => p.name)).toEqual(["p1", "lang"]);
    expect(doc.components.securitySchemes.authorization.name).toBe("Authorization");
  });

  test("the order of an operation's derived values does not change the text", () => {
    const two = () => [
      { header: "X-CSRF-Token", from: { cookie: "csrf" } },
      { header: "X-Session-Token", from: { operation: GET, field: "token" } },
    ];
    const one = exportText(exportOpenApi(described((d) => (op(d, POST).derived = two()))).document);
    const back = exportText(
      exportOpenApi(described((d) => (op(d, POST).derived = two().reverse()))).document,
    );
    expect(back).toBe(one);
  });

  test("a derived value may name a source the document leaves out", () => {
    const doc = exported((d) => {
      op(d, POST).derived = [{ header: "X-CSRF-Token", from: { operation: GQL, field: "data" } }];
    });
    expect(doc.paths["/api/basket/items"].post.parameters[0]["x-vimma-derived"]).toEqual({
      operation: GQL,
      field: "data",
    });
    expect(doc["x-vimma-left-out"]).toContainEqual({ id: GQL, reason: "graphql" });
  });

  test("an operation on another host carries its own server", () => {
    const doc = exported((d) => {
      d.operations.push(rest("get-api-stock", { host: "api.shop.example" }));
    });
    expect(doc.servers).toEqual([{ url: "https://shop.example" }]);
    expect(doc.paths["/api/get-api-stock"].get.servers).toEqual([
      { url: "https://api.shop.example" },
    ]);
    expect(doc.paths["/api/products/{p1}"].get).not.toHaveProperty("servers");
  });

  test("servers names the host most operations are on, the first by name among equals", () => {
    const most = exported((d) => {
      d.operations.push(rest("a1", { host: "api.shop.example" }));
      d.operations.push(rest("a2", { host: "api.shop.example" }));
      d.operations.push(rest("a3", { host: "api.shop.example" }));
    });
    expect(most.servers).toEqual([{ url: "https://api.shop.example" }]);
    const tie = exported((d) => {
      d.operations.push(rest("a1", { host: "www.shop.example" }));
      d.operations.push(rest("a2", { host: "www.shop.example" }));
      d.operations.push(rest("a3", { host: "api.shop.example" }));
      d.operations.push(rest("a4", { host: "api.shop.example" }));
    });
    expect(tie.servers).toEqual([{ url: "https://api.shop.example" }]);
  });

  test("the same method and path on two hosts: the first by id is exported, the other listed", () => {
    const { document, leftOut } = exportOpenApi(
      described((d) => {
        d.operations.push(rest("b-stock", { host: "api.shop.example", path: "/api/stock" }));
        d.operations.push(rest("a-stock", { host: "www.shop.example", path: "/api/stock" }));
        d.operations.push(rest("c-stock", { method: "POST", read: false, path: "/api/stock" }));
      }),
    );
    const item = (document as any).paths["/api/stock"];
    expect(item.get.operationId).toBe("a-stock");
    expect(item.post.operationId).toBe("c-stock");
    expect(leftOut).toContainEqual({ id: "b-stock", reason: "same path on another host" });
  });

  test("the same method and path twice on one host: the first by id is exported", () => {
    const { leftOut } = exportOpenApi(
      described((d) => {
        d.operations.push(rest("b-stock", { path: "/api/stock" }));
        d.operations.push(rest("a-stock", { path: "/api/stock" }));
      }),
    );
    expect(leftOut).toContainEqual({ id: "b-stock", reason: "same path" });
  });

  test("a GraphQL operation and an unknown method are left out and listed with a reason", () => {
    const { document, leftOut } = exportOpenApi(
      described((d) => {
        d.operations.push(rest("propfind-dav", { method: "PROPFIND", read: false }));
      }),
    );
    expect(leftOut).toEqual([
      { id: GQL, reason: "graphql" },
      { id: "propfind-dav", reason: "method" },
    ]);
    expect((document as any)["x-vimma-left-out"]).toEqual(leftOut);
    expect(LEFT_OUT_REASONS).toEqual([
      "graphql",
      "method",
      "same path on another host",
      "same path",
    ]);
    expect(JSON.stringify(document)).not.toContain('"SearchProducts"');
    expect(JSON.stringify(document)).not.toContain("0f4c2d1e");
  });

  test("nothing left out is an empty list, so the file says it is the whole recording", () => {
    const { document, leftOut } = exportOpenApi(
      described((d) => {
        d.operations = d.operations.filter((o: any) => o.kind === "rest");
      }),
    );
    expect(leftOut).toEqual([]);
    expect((document as any)["x-vimma-left-out"]).toEqual([]);
  });

  test("a description with nothing to export gives a document with no paths", () => {
    const { document, leftOut } = exportOpenApi(
      described((d) => {
        d.operations = d.operations.filter((o: any) => o.kind === "graphql");
      }),
    );
    expect((document as any).paths).toEqual({});
    expect((document as any).servers).toBeUndefined();
    expect(leftOut).toEqual([{ id: GQL, reason: "graphql" }]);
  });

  test("the service's settings and the recording's counts stay out", () => {
    const text = exportText(
      exportOpenApi(
        described((d) => {
          d.telemetry = 7;
          d.notCovered = { pageData: 2, hosts: { "cdn.other.example": 3 }, elsewhere: 1 };
          op(d, GET).accept = "application/vnd.shop+json";
          op(d, GET).from = "www.shop.example";
          op(d, GET).seen = 4321;
          d.excluded = 9876;
          d.dropped = 5555;
        }),
      ).document,
    );
    for (const absent of [
      "telemetry",
      "notCovered",
      "cdn.other.example",
      "vnd.shop",
      "www.shop.example",
      "4321",
      "9876",
      "5555",
      '"seen"',
      '"excluded"',
      '"dropped"',
      '"callable"',
      '"read"',
    ]) {
      expect(text, absent).not.toContain(absent);
    }
  });
});

describe("the text", () => {
  test("is JSON with two-space indent and a final newline", () => {
    const text = exportText(exportOpenApi(described()).document);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.split("\n")[1]).toBe('  "openapi": "3.1.0",');
  });

  test("the same description gives the same text, whatever the order of its operations", () => {
    const one = exportText(exportOpenApi(described()).document);
    const two = exportText(
      exportOpenApi(
        described((d) => {
          d.operations.reverse();
          op(d, GET).reply = {
            price: { currency: "string", amount: "number" },
            name: "string",
            id: "number",
          };
          d.operations = d.operations.map((o: any) =>
            Object.fromEntries(Object.entries(o).reverse()),
          );
        }),
      ).document,
    );
    expect(two).toBe(one);
  });
});

/** Every key and string value inside `value`. */
function strings(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === "string") out.add(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      strings(v, out);
    }
  }
  return out;
}

/** Keywords of a schema that state a value, or narrow one. */
const VALUE_KEYWORDS = [
  "enum",
  "const",
  "example",
  "examples",
  "default",
  "format",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "multipleOf",
];

/** Every schema object of `doc`. */
function schemas(doc: any): any[] {
  const out: any[] = [];
  const walk = (s: any) => {
    if (!s || typeof s !== "object") return;
    out.push(s);
    for (const p of Object.values(s.properties ?? {})) walk(p);
    if (s.items) walk(s.items);
  };
  const visit = (v: any) => {
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (k === "schema") walk(x);
      else visit(x);
    }
  };
  visit(doc);
  return out;
}

describe("properties of every description", () => {
  test("the schema of OpenAPI 3.1 is the copy the README pins", () => {
    expect(createHash("sha256").update(OAS_SCHEMA).digest("hex")).toBe(
      "da01ba28852cac0de53893797cb8d1942bc3b05084f526dcc216717dec314ed0",
    );
  });

  test("the validator refuses what OpenAPI 3.1 does not allow", () => {
    const doc = exported();
    delete doc.paths["/api/products/{p1}"].get.responses["200"].description;
    expect(validOpenApi(doc)).toBe(false);
    const param = exported();
    param.paths["/api/products/{p1}"].get.parameters[0].in = "body";
    expect(validOpenApi(param)).toBe(false);
  });

  test("the document is OpenAPI 3.1, and each schema in it is JSON Schema 2020-12", () => {
    expectValid(exported());
    fc.assert(
      fc.property(recordedDescription(), (raw) => {
        const r = readDescription(JSON.stringify(raw));
        if (!("description" in r)) throw new Error(r.error);
        const doc = JSON.parse(exportText(exportOpenApi(r.description).document));
        expectValid(doc);
        for (const s of schemas(doc)) {
          if (!ajv.validateSchema(s)) throw new Error(`not a schema: ${JSON.stringify(s)}`);
        }
        // operationId is unique (§4.8.10.1), and a parameter is one name in one place.
        const ids: string[] = [];
        for (const item of Object.values<any>(doc.paths)) {
          for (const o of Object.values<any>(item)) {
            ids.push(o.operationId);
            const keys = (o.parameters ?? []).map((p: any) =>
              p.in === "header" ? `header ${p.name.toLowerCase()}` : `${p.in} ${p.name}`,
            );
            expect(new Set(keys).size).toBe(keys.length);
          }
        }
        expect(new Set(ids).size).toBe(ids.length);
      }),
      { seed: 20261206, numRuns: 200 },
    );
  });

  test("every string of the document is a fixed word or a string of the description", () => {
    const fixed = new Set([
      ...strings({
        openapi: OPENAPI_VERSION,
        info: { title: "", version: "", description: INFO_DESCRIPTION },
        servers: [{ url: "" }],
        paths: {},
        components: { securitySchemes: { authorization: { type: "apiKey" } } },
        "x-vimma-left-out": [],
      }),
      ...[
        "get put post delete options head patch trace operationId parameters requestBody",
        "responses security servers name in path query header required schema type properties",
        "items content description x-vimma-derived cookie operation field id reason",
        "string number boolean null object array application/json",
        "application/x-www-form-urlencoded application/octet-stream apiKey Authorization",
        "authorization graphql method",
      ]
        .join(" ")
        .split(" "),
      ...LEFT_OUT_REASONS,
    ]);
    fc.assert(
      fc.property(recordedDescription(), (raw) => {
        const r = readDescription(JSON.stringify(raw));
        if (!("description" in r)) throw new Error(r.error);
        const d = r.description;
        // Only what behaviours 8 to 14 write: never the page's host, a kept Accept, a GraphQL
        // operation's name, hash or variables, the counts or what was not covered (behaviour 15).
        const own = new Set<string>([d.site, d.recorded]);
        const made = new Set<string>([`${d.site} (recorded)`]);
        for (const o of d.operations) {
          own.add(o.id);
          if (o.kind === "graphql") continue;
          for (const x of [o.host, o.path, String(o.status), ...o.query, ...o.headers]) own.add(x);
          for (const x of [...strings(o.reply), ...o.replyAlways]) own.add(x);
          if (o.body?.type === "other") {
            own.add(o.body.contentType.split(";")[0]?.trim().toLowerCase() ?? "");
          } else if (o.body) for (const x of strings(o.body.fields)) own.add(x);
          made.add(`https://${o.host}`);
          for (const m of o.path.matchAll(/\{(p\d+)\}/g)) made.add(m[1] ?? "");
          for (const x of o.derived) {
            own.add(x.header);
            for (const v of Object.values(x.from)) own.add(v);
            made.add(
              "cookie" in x.from
                ? `The value of the cookie ${x.from.cookie}.`
                : `The value of the field ${x.from.field} in the reply of ${x.from.operation}.`,
            );
          }
        }
        const text = exportText(exportOpenApi(d).document);
        for (const mark of ["zzfrom.", "zzaccept", "Zzgql", "zzuncovered."]) {
          expect(text, mark).not.toContain(mark);
        }
        for (const s of strings(JSON.parse(text))) {
          if (fixed.has(s) || own.has(s) || made.has(s) || s === REPLY_DESCRIPTION) continue;
          throw new Error(`the document holds ${JSON.stringify(s)}`);
        }
      }),
      { seed: 20261206, numRuns: 200 },
    );
  });

  test("no schema holds a keyword that states a value", () => {
    fc.assert(
      fc.property(recordedDescription(), (raw) => {
        const r = readDescription(JSON.stringify(raw));
        if (!("description" in r)) throw new Error(r.error);
        const doc = exportOpenApi(r.description).document;
        for (const s of schemas(doc)) {
          for (const k of VALUE_KEYWORDS) expect(s, k).not.toHaveProperty(k);
          if (s.type === "integer" || (Array.isArray(s.type) && s.type.includes("integer"))) {
            throw new Error("number narrowed to integer");
          }
        }
      }),
      { seed: 20261206, numRuns: 200 },
    );
  });

  test("the document indexes: buildIndex gives the same ids, methods and paths", () => {
    fc.assert(
      fc.property(recordedDescription(), (raw) => {
        const r = readDescription(JSON.stringify(raw));
        if (!("description" in r)) throw new Error(r.error);
        const { document, leftOut } = exportOpenApi(r.description);
        const out = new Set(leftOut.map((l) => l.id));
        const kept = r.description.operations.filter((o) => !out.has(o.id));
        // Vimma's converter reads seven of OpenAPI's eight methods: not TRACE, which no page
        // script may send and so no recording holds.
        const want = kept.map((o) => `${o.id} ${o.method} ${o.path}`).sort();
        if (want.length === 0) return;
        const index = buildIndex(JSON.parse(exportText(document)));
        const got = index.operations.map((o) => `${o.id} ${o.method} ${o.path}`).sort();
        expect(got).toEqual(want);
      }),
      { seed: 20261206, numRuns: 200 },
    );
  });

  test(
    "any description readDescription accepts exports without throwing",
    () => {
      fuzz(
        "recorded export",
        fc.property(recordedDescription(12), (raw) => {
          const r = readDescription(JSON.stringify(raw));
          if (!("description" in r)) return;
          throwsOnly(() => exportText(exportOpenApi(r.description).document), null);
        }),
      );
    },
    FUZZ_TIMEOUT,
  );
});

describe("an operation as the description hands it, unchecked", () => {
  const one = (o: any): any =>
    exportOpenApi({ site: "shop.example", recorded: "2026-12-03", operations: [o] } as any)
      .document;
  const item = (doc: any) => Object.values(doc.paths)[0] as any;

  test("only a whole segment {p<digits>} is a path parameter", () => {
    const get = item(one(rest("a", { path: "/a/{p1}x/x{p2}/{p12}" }))).get;
    expect(get.parameters.map((p: any) => p.name)).toEqual(["p12"]);
  });

  test("an empty body has no properties; a reply's required names are sorted", () => {
    const post = item(
      one(
        rest("a", { method: "POST", body: { type: "json", fields: {} }, replyAlways: ["b", "a"] }),
      ),
    ).post;
    expect(post.requestBody.content["application/json"].schema).toEqual({ type: "object" });
    expect(post.responses["200"].content["application/json"].schema.required).toEqual(["a", "b"]);
  });

  test("a media type in any case and spacing is written in lower case", () => {
    const body = { type: "other", contentType: " Text/CSV ; charset=utf-8" };
    expect(item(one(rest("a", { method: "POST", body }))).post.requestBody).toEqual({
      content: { "text/csv": {} },
    });
  });

  test("a path item holds only the methods its operations have", () => {
    expect(Object.keys(item(one(rest("a"))))).toEqual(["get"]);
  });

  test("operations are taken in code-unit order of their ids", () => {
    const cmp = comparatorOf<any>(() => exportOpenApi(shop()), hasKey("kind"));
    expectOrderSigns(cmp, [rest("B"), rest("a"), rest("b")], rest("a"));
  });
});
