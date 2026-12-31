// The Swagger 2.0 lift of agent APIs (docs/specs/agent-apis.md, decision 45): a 2.0 description
// is lifted to the OpenAPI 3.0 shape the converter reads, so Netlify's and Slack's descriptions,
// which are published only as 2.0, index. A description is a file from the network, so the lift
// is held to the converter's rules: what it cannot map is left for the converter to refuse or
// skip exactly as it does in a 3.x description.
import { describe, expect, test } from "vitest";
import { OpenApiError, buildIndex, indexDescription } from "../src/api/openapi-index.ts";
import { addBase, namesBase } from "../src/api/api-propose.ts";
import { liftSwagger } from "../src/api/swagger-lift.ts";
import { budget } from "./budget.ts";

type Index = ReturnType<typeof buildIndex>;

/** A 2.0 description that uses every mapping of the lift, extensions included. */
const SWAGGER = {
  swagger: "2.0",
  info: { title: "Sites", version: "1" },
  host: "api.sites.example",
  basePath: "/v1",
  schemes: ["https"],
  consumes: ["application/json"],
  produces: ["application/json"],
  "x-tagGroups": [{ name: "all", tags: ["sites"] }],
  securityDefinitions: {
    key: { type: "apiKey", in: "header", name: "X-Api-Key" },
    q: { type: "apiKey", in: "query", name: "api_key" },
    pw: { type: "basic" },
    oauth: {
      type: "oauth2",
      flow: "implicit",
      authorizationUrl: "https://sites.example/authorize",
      scopes: {},
    },
  },
  parameters: {
    page: {
      name: "page",
      in: "query",
      type: "integer",
      format: "int32",
      default: 1,
      description: "Page number",
    },
    site: { name: "site_id", in: "path", required: true, type: "string" },
    newSite: {
      name: "body",
      in: "body",
      required: true,
      schema: { $ref: "#/definitions/NewSite" },
    },
  },
  responses: {
    NotFound: { description: "Not found", schema: { $ref: "#/definitions/Error" } },
  },
  definitions: {
    Site: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        owner: { $ref: "#/definitions/Owner" },
      },
    },
    Owner: {
      type: "object",
      properties: {
        login: { type: "string" },
        sites: { type: "array", items: { $ref: "#/definitions/Site" } },
      },
    },
    NewSite: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "The site's name" },
        plan: { type: "string", enum: ["free", "pro"] },
        owner: { $ref: "#/definitions/Owner" },
      },
    },
    Error: { type: "object", properties: { message: { type: "string" } } },
  },
  paths: {
    "x-internal": { get: { operationId: "hidden" } },
    "/sites": {
      "x-codegen": { get: { operationId: "alsoHidden" } },
      get: {
        operationId: "listSites",
        summary: "List sites",
        tags: ["sites"],
        "x-badges": ["beta"],
        parameters: [
          { $ref: "#/parameters/page" },
          { name: "filter", in: "query", type: "string", enum: ["all", "owner"] },
          { name: "tag", in: "query", type: "array", items: { type: "string" } },
          { name: "X-Version", in: "header", required: true, type: "string", enum: ["2"] },
        ],
        responses: {
          200: {
            description: "The sites",
            schema: { type: "array", items: { $ref: "#/definitions/Site" } },
          },
        },
      },
      post: {
        operationId: "createSite",
        summary: "Create a site",
        tags: ["sites"],
        parameters: [{ $ref: "#/parameters/newSite" }],
        responses: { 201: { description: "Made", schema: { $ref: "#/definitions/Site" } } },
      },
    },
    "/sites/{site_id}": {
      parameters: [{ $ref: "#/parameters/site" }],
      get: {
        operationId: "getSite",
        description: "Get one site. It has an owner.",
        responses: { 404: { $ref: "#/responses/NotFound" } },
      },
      delete: { operationId: "deleteSite", responses: { 204: { description: "Gone" } } },
    },
    "/sites/{site_id}/forms": {
      parameters: [{ $ref: "#/parameters/site" }, { name: "note", in: "formData", type: "string" }],
      post: {
        operationId: "submitForm",
        consumes: ["application/x-www-form-urlencoded", "application/json"],
        parameters: [
          { name: "email", in: "formData", required: true, type: "string", description: "To" },
          { name: "count", in: "formData", type: "integer" },
          { name: "tags", in: "formData", type: "array", items: { type: "string" } },
        ],
      },
    },
    "/sites/{site_id}/files": {
      parameters: [{ $ref: "#/parameters/site" }],
      put: {
        operationId: "putFile",
        consumes: ["application/octet-stream"],
        parameters: [{ name: "file", in: "body", schema: { type: "string", format: "binary" } }],
      },
      post: {
        operationId: "uploadFile",
        consumes: ["multipart/form-data"],
        parameters: [{ name: "file", in: "formData", required: true, type: "file" }],
      },
    },
  },
};

/** The 3.0 description a person would write for SWAGGER, by hand. */
const TWIN = {
  openapi: "3.0.3",
  info: { title: "Sites", version: "1" },
  servers: [{ url: "https://api.sites.example/v1" }],
  components: {
    securitySchemes: {
      key: { type: "apiKey", in: "header", name: "X-Api-Key" },
      q: { type: "apiKey", in: "query", name: "api_key" },
      pw: { type: "http", scheme: "basic" },
      oauth: {
        type: "oauth2",
        flows: { implicit: { authorizationUrl: "https://sites.example/authorize", scopes: {} } },
      },
    },
    parameters: {
      page: {
        name: "page",
        in: "query",
        schema: { type: "integer", format: "int32", default: 1 },
        description: "Page number",
      },
      site: { name: "site_id", in: "path", required: true, schema: { type: "string" } },
    },
    responses: {
      NotFound: {
        description: "Not found",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      },
    },
    schemas: {
      Site: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          owner: { $ref: "#/components/schemas/Owner" },
        },
      },
      Owner: {
        type: "object",
        properties: {
          login: { type: "string" },
          sites: { type: "array", items: { $ref: "#/components/schemas/Site" } },
        },
      },
      NewSite: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", description: "The site's name" },
          plan: { type: "string", enum: ["free", "pro"] },
          owner: { $ref: "#/components/schemas/Owner" },
        },
      },
      Error: { type: "object", properties: { message: { type: "string" } } },
    },
  },
  paths: {
    "/sites": {
      get: {
        operationId: "listSites",
        summary: "List sites",
        tags: ["sites"],
        parameters: [
          { $ref: "#/components/parameters/page" },
          { name: "filter", in: "query", schema: { type: "string", enum: ["all", "owner"] } },
          { name: "tag", in: "query", schema: { type: "array", items: { type: "string" } } },
          {
            name: "X-Version",
            in: "header",
            required: true,
            schema: { type: "string", enum: ["2"] },
          },
        ],
      },
      post: {
        operationId: "createSite",
        summary: "Create a site",
        tags: ["sites"],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/NewSite" } },
          },
        },
      },
    },
    "/sites/{site_id}": {
      parameters: [{ $ref: "#/components/parameters/site" }],
      get: { operationId: "getSite", description: "Get one site. It has an owner." },
      delete: { operationId: "deleteSite" },
    },
    "/sites/{site_id}/forms": {
      parameters: [{ $ref: "#/components/parameters/site" }],
      post: {
        operationId: "submitForm",
        requestBody: {
          required: true,
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                properties: {
                  note: { type: "string" },
                  email: { type: "string", description: "To" },
                  count: { type: "integer" },
                  tags: { type: "array", items: { type: "string" } },
                },
                required: ["email"],
              },
            },
          },
        },
      },
    },
    "/sites/{site_id}/files": {
      parameters: [{ $ref: "#/components/parameters/site" }],
      put: {
        operationId: "putFile",
        requestBody: {
          content: {
            "application/octet-stream": { schema: { type: "string", format: "binary" } },
          },
        },
      },
      post: {
        operationId: "uploadFile",
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                properties: { file: { type: "string", format: "binary" } },
                required: ["file"],
              },
            },
          },
        },
      },
    },
  },
};

/** The smallest 2.0 description that indexes, with what `extra` adds or replaces. */
const swagger = (extra: Record<string, unknown> = {}) => ({
  swagger: "2.0",
  info: { title: "T", version: "1" },
  host: "api.example",
  paths: { "/a": { get: { operationId: "a" } } },
  ...extra,
});

/** Everything of an index but the version it read: the twin is 3.0.3, the lift's source 2.0. */
const content = (index: Index) => ({ ...index, openapi: "" });

/** The smallest 2.0 description without a host. */
const hostless = (extra: Record<string, unknown> = {}) => {
  const doc: Record<string, unknown> = swagger(extra);
  delete doc.host;
  return doc;
};

const op = (index: Index, id: string) => {
  const found = index.operations.find((o) => o.id === id);
  if (!found) throw new Error(`no operation ${id}`);
  return found;
};

const lifted = (extra: Record<string, unknown>) =>
  liftSwagger(swagger(extra)) as Record<string, any>;

describe("a Swagger 2.0 description indexes as its OpenAPI 3.0 twin", () => {
  test("a 2.0 description indexes the same as its hand-written 3.0 twin", () => {
    const index = buildIndex(SWAGGER);
    expect(content(index)).toEqual(content(buildIndex(TWIN)));
    expect(index.openapi).toBe("2.0");
    expect(index.operations.map((o) => o.id)).toEqual([
      "listSites",
      "createSite",
      "getSite",
      "deleteSite",
      "submitForm",
      "putFile",
      "uploadFile",
    ]);
    expect(index.servers).toEqual(["https://api.sites.example/v1"]);
    expect(op(index, "submitForm").body).toMatchObject({ media: "form", required: true });
    expect(op(index, "uploadFile").body).toMatchObject({ media: "other" });
    expect(op(index, "listSites").headers).toEqual([{ name: "X-Version", value: "2" }]);
  });

  test("the text of a 2.0 description indexes as the parsed one", () => {
    expect(indexDescription(JSON.stringify(SWAGGER))).toEqual(buildIndex(SWAGGER));
  });

  test("the description it was given is left as it was", () => {
    const before = JSON.stringify(SWAGGER);
    buildIndex(SWAGGER);
    liftSwagger(SWAGGER);
    expect(JSON.stringify(SWAGGER)).toBe(before);
  });
});

describe("each mapping", () => {
  test("host, basePath and https in schemes make one https server", () => {
    expect(lifted({ basePath: "/api", schemes: ["https"] }).servers).toEqual([
      { url: "https://api.example/api" },
    ]);
    // Swagger 2.0 reads a missing schemes as the description's own scheme, which is https:
    // Vimma downloads a description only from an https address or a file.
    expect(lifted({ basePath: "/api" }).servers).toEqual([{ url: "https://api.example/api" }]);
    expect(lifted({}).servers).toEqual([{ url: "https://api.example" }]);
    expect(lifted({ host: "api.example:8443" }).servers).toEqual([
      { url: "https://api.example:8443" },
    ]);
    // https only: http beside it adds nothing.
    expect(lifted({ schemes: ["http", "https", "wss"] }).servers).toEqual([
      { url: "https://api.example" },
    ]);
  });

  test("a description with only http names an http server, which base refuses as in 3.x", () => {
    expect(lifted({ schemes: ["http"], basePath: "/v1" }).servers).toEqual([
      { url: "http://api.example/v1" },
    ]);
    // In the index it is kept as a 3.x http server is, so :api add refuses it with its reason
    // rather than taking the description's own origin (api-propose.ts, addBase).
    expect(buildIndex(swagger({ schemes: ["http"] })).servers).toEqual(["http://api.example"]);
    // Null: the description says where its API is in a form Vimma cannot use, which is refused.
    expect(lifted({ schemes: ["ws"] }).servers).toBeNull();
    expect(lifted({ schemes: "https" }).servers).toBeNull();
  });

  test("without a host the server is basePath, a path on the description's own origin", () => {
    const noHost = hostless({ basePath: "/api/v2" });
    expect((liftSwagger(noHost) as Record<string, any>).servers).toEqual([{ url: "/api/v2" }]);
    expect((liftSwagger(hostless()) as Record<string, any>).servers).toEqual([{ url: "/" }]);
    expect(buildIndex(noHost).servers).toEqual(["/api/v2"]);
    // A path cannot carry an http scheme, so an http-only description without a host is refused.
    expect(
      (liftSwagger(hostless({ schemes: ["http"] })) as Record<string, any>).servers,
    ).toBeNull();
  });

  // Review of the lift: no server would make :api add take the description's own origin, and a
  // proposal's check pass for it, so a description that says where its API is and says it in a
  // form Vimma cannot read is refused rather than read as having said nothing.
  test("a host, basePath or schemes that names no usable address refuses the description", () => {
    const refused = (doc: unknown) => {
      expect(() => buildIndex(doc), JSON.stringify(doc).slice(0, 120)).toThrow(
        /host, basePath or schemes/,
      );
    };
    for (const host of [
      "user@api.example",
      "api.example/v1",
      "api.example?x",
      "api.example#x",
      "https://api.example",
      "api example",
      "[::1]",
      "api.example:",
      "api.example:123456",
      "-api.example",
      "api.example.",
      "x".repeat(300),
      7,
      "",
    ]) {
      refused(swagger({ host }));
    }
    for (const basePath of ["//evil.example", "/v1?x", "/v1#x", "/a b", "/{v}", "/\\x", 7]) {
      refused(swagger({ basePath }));
    }
    for (const schemes of [["ws"], ["wss"], "https", 7]) refused(swagger({ schemes }));
    refused(hostless({ schemes: ["http"] }));
    // Read as 2.0 means them: an empty list as no list, a basePath without its leading slash.
    expect(buildIndex(swagger({ schemes: [] })).servers).toEqual(["https://api.example"]);
    expect(buildIndex(swagger({ basePath: "v1" })).servers).toEqual(["https://api.example/v1"]);
    expect(buildIndex(swagger({ host: "api_v2.example" })).servers).toEqual([
      "https://api_v2.example",
    ]);
  });

  test("no 2.0 description that names a host gives :api add or a proposal the mirror's origin", () => {
    const spec = "https://mirror.example.net/swagger.json";
    const mirror = {
      origin: "https://mirror.example.net",
      specOrigin: "https://mirror.example.net",
    };
    for (const extra of [
      { schemes: ["http"] },
      { host: "api_v2.example" },
      { basePath: "v1" },
      { schemes: [] },
    ]) {
      const index = buildIndex(swagger(extra));
      expect(addBase(index, spec)).not.toEqual({ base: "https://mirror.example.net" });
      expect(namesBase(index, mirror as never)).toBe(false);
    }
  });

  test("consumes picks the body's media type, the operation's over the description's", () => {
    const doc = lifted({
      consumes: ["application/xml", "application/json"],
      paths: {
        "/a": {
          post: { parameters: [{ in: "body", name: "b", schema: { type: "object" } }] },
          put: {
            consumes: ["application/vnd.api+json"],
            parameters: [{ in: "body", name: "b", schema: { type: "object" } }],
          },
        },
      },
    });
    // Only the type the converter sends (JSON, then a form, then the first), so a long list
    // costs nothing per operation.
    expect(Object.keys(doc.paths["/a"].post.requestBody.content)).toEqual(["application/json"]);
    expect(Object.keys(doc.paths["/a"].put.requestBody.content)).toEqual([
      "application/vnd.api+json",
    ]);
    // Without consumes anywhere, a body is JSON.
    const plain = lifted({
      paths: { "/a": { post: { parameters: [{ in: "body", name: "b", schema: {} }] } } },
    });
    expect(Object.keys(plain.paths["/a"].post.requestBody.content)).toEqual(["application/json"]);
  });

  test("responses and produces are left out: the converter reads neither", () => {
    const doc = lifted({
      produces: ["application/json", "text/csv"],
      responses: { R: { description: "r", schema: { type: "string" } } },
      paths: {
        "/a": { get: { responses: { 200: { description: "ok", schema: { type: "string" } } } } },
      },
    });
    expect(doc.paths["/a"].get).toEqual({ parameters: [] });
    expect(doc.components.responses).toBeUndefined();
  });

  // Review of the lift: a long consumes list once made a content entry per type and operation,
  // and every response one per produces type, many times the description's own size.
  test("the lifted description is never much larger than the description", () => {
    const media = Array.from({ length: 20 }, (_, i) => `application/x-${i}+json`);
    const paths = Object.fromEntries(
      Array.from({ length: 3000 }, (_, i) => [
        `/p${i}`,
        {
          post: {
            parameters: [{ in: "body", name: "b", schema: { type: "object" } }],
            responses: Object.fromEntries(
              ["200", "201", "400", "404", "500"].map((c) => [c, { description: "", schema: {} }]),
            ),
          },
        },
      ]),
    );
    const doc = swagger({ consumes: media, produces: media, paths });
    expect(JSON.stringify(liftSwagger(doc)).length).toBeLessThan(2 * JSON.stringify(doc).length);
  });

  test("operations past the converter's limit are not lifted", () => {
    const paths = Object.fromEntries(
      Array.from({ length: 6000 }, (_, i) => [`/p${i}`, { get: {}, post: {} }]),
    );
    const lifted2 = liftSwagger(swagger({ paths }), { maxOperations: 5001 }) as Record<string, any>;
    const ops = Object.values(lifted2.paths).reduce(
      (n: number, item) => n + Object.keys(item as object).length,
      0,
    );
    expect(ops).toBe(5001);
    const index = buildIndex(swagger({ paths }));
    expect(index.operations).toHaveLength(5000);
    expect(index.truncated).toBe(true);
  });

  test("a body parameter becomes the request body, required as it says", () => {
    const doc = lifted({
      paths: {
        "/a": {
          post: {
            parameters: [
              {
                in: "body",
                name: "pet",
                required: true,
                description: "The pet",
                schema: { $ref: "#/definitions/Pet" },
              },
            ],
          },
        },
      },
    });
    expect(doc.paths["/a"].post).toEqual({
      parameters: [],
      requestBody: {
        description: "The pet",
        required: true,
        content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
      },
    });
  });

  test("form parameters become a form body, and a file makes it multipart", () => {
    const form = lifted({
      paths: {
        "/a": {
          post: {
            parameters: [
              { in: "formData", name: "text", type: "string", required: true, maxLength: 9 },
              { in: "formData", name: "n", type: "integer", default: 3 },
              { in: "query", name: "q", type: "string" },
            ],
          },
        },
      },
    }).paths["/a"].post;
    expect(form.parameters).toEqual([{ name: "q", in: "query", schema: { type: "string" } }]);
    expect(form.requestBody).toEqual({
      required: true,
      content: {
        "application/x-www-form-urlencoded": {
          schema: {
            type: "object",
            properties: {
              text: { type: "string", maxLength: 9 },
              n: { type: "integer", default: 3 },
            },
            required: ["text"],
          },
        },
      },
    });
    const file = lifted({
      consumes: ["application/x-www-form-urlencoded"],
      paths: {
        "/a": { post: { parameters: [{ in: "formData", name: "f", type: "file" }] } },
      },
    }).paths["/a"].post.requestBody;
    expect(file).toEqual({
      content: {
        "multipart/form-data": {
          schema: { type: "object", properties: { f: { type: "string", format: "binary" } } },
        },
      },
    });
    // multipart when the operation takes only that, though no field is a file.
    const multipart = lifted({
      paths: {
        "/a": {
          post: {
            consumes: ["multipart/form-data"],
            parameters: [{ in: "formData", name: "t", type: "string" }],
          },
        },
      },
    }).paths["/a"].post.requestBody;
    expect(Object.keys(multipart.content)).toEqual(["multipart/form-data"]);
  });

  test("an operation's body or form field replaces the path's of the same name", () => {
    const doc = lifted({
      paths: {
        "/a": {
          parameters: [
            { in: "formData", name: "x", type: "string" },
            { in: "formData", name: "y", type: "string" },
          ],
          post: { parameters: [{ in: "formData", name: "x", type: "integer", required: true }] },
          put: { parameters: [{ in: "body", name: "b", schema: { type: "array" } }] },
        },
      },
    }).paths["/a"];
    expect(doc.post.requestBody.content["application/x-www-form-urlencoded"].schema).toEqual({
      type: "object",
      properties: { x: { type: "integer" }, y: { type: "string" } },
      required: ["x"],
    });
    // A body wins over form fields: a 2.0 operation cannot take both.
    expect(doc.put.requestBody.content).toEqual({
      "application/json": { schema: { type: "array" } },
    });
    expect(doc.parameters).toEqual([]);
  });

  test("a query, path or header parameter keeps its name and place, its type as a schema", () => {
    const [p] = lifted({
      paths: {
        "/a": {
          get: {
            parameters: [
              {
                in: "query",
                name: "ids",
                required: true,
                description: "Ids",
                type: "array",
                items: { type: "integer", enum: [1, 2] },
                collectionFormat: "csv",
                allowEmptyValue: true,
                minItems: 1,
                "x-example": [1],
              },
            ],
          },
        },
      },
    }).paths["/a"].get.parameters;
    expect(p).toEqual({
      name: "ids",
      in: "query",
      required: true,
      description: "Ids",
      schema: { type: "array", items: { type: "integer", enum: [1, 2] }, minItems: 1 },
    });
  });

  test("definitions become components.schemas and every local reference is rewritten", () => {
    const doc = lifted({
      definitions: {
        A: { properties: { b: { $ref: "#/definitions/B" }, c: { $ref: "#/definitions/B/x" } } },
        B: { allOf: [{ $ref: "#/definitions/A" }] },
      },
      parameters: { p: { in: "query", name: "p", type: "string" } },
      paths: { "/a": { get: { parameters: [{ $ref: "#/parameters/p" }] } } },
    });
    expect(doc.components.schemas).toEqual({
      A: {
        properties: {
          b: { $ref: "#/components/schemas/B" },
          c: { $ref: "#/components/schemas/B/x" },
        },
      },
      B: { allOf: [{ $ref: "#/components/schemas/A" }] },
    });
    expect(doc.components.parameters).toEqual({
      p: { in: "query", name: "p", schema: { type: "string" } },
    });
    expect(doc.paths["/a"].get.parameters).toEqual([{ $ref: "#/components/parameters/p" }]);
    // A property named $ref is a property, not a reference.
    const prop = lifted({
      definitions: { A: { properties: { $ref: { type: "string", example: "#/definitions/A" } } } },
    });
    expect(prop.components.schemas.A.properties.$ref).toEqual({
      type: "string",
      example: "#/definitions/A",
    });
  });

  test("securityDefinitions become the matching securitySchemes, in their order", () => {
    const doc = lifted({
      securityDefinitions: {
        h: { type: "apiKey", in: "header", name: "X-Key", description: "the key" },
        q: { type: "apiKey", in: "query", name: "key" },
        b: { type: "basic" },
        o: { type: "oauth2", flow: "accessCode", tokenUrl: "https://t.example", scopes: {} },
        c: { type: "apiKey", in: "cookie", name: "sid" },
        u: { type: "digest" },
      },
    });
    expect(doc.components.securitySchemes).toEqual({
      h: { type: "apiKey", in: "header", name: "X-Key" },
      q: { type: "apiKey", in: "query", name: "key" },
      b: { type: "http", scheme: "basic" },
      o: { type: "oauth2", flows: {} },
      c: { type: "apiKey", in: "cookie", name: "sid" },
      u: {},
    });
    // The index reads them as it reads a 3.x description's: OAuth as an access token the user
    // pastes (behaviour 46), a cookie and an unknown type as other.
    expect(
      buildIndex(
        swagger({
          securityDefinitions: {
            h: { type: "apiKey", in: "header", name: "X-Key" },
            q: { type: "apiKey", in: "query", name: "key" },
            b: { type: "basic" },
            o: { type: "oauth2" },
            c: { type: "apiKey", in: "cookie", name: "sid" },
            u: { type: "digest" },
          },
        }),
      ).schemes,
    ).toEqual([
      { kind: "header", name: "X-Key" },
      { kind: "query", name: "key" },
      { kind: "basic", name: "" },
      { kind: "oauth", name: "" },
      { kind: "other", name: "" },
      { kind: "other", name: "" },
    ]);
  });

  // Review of the lift: 2.0 allows a reference in neither place, and following one would read a
  // schema as a security scheme or a path item, which no 2.0 description can mean.
  test("a reference as a security scheme or a path item outside paths resolves to nothing", () => {
    const index = buildIndex(
      swagger({
        definitions: {
          B: { type: "http", scheme: "bearer" },
          P: { post: { parameters: [{ in: "body", name: "b", required: true, schema: {} }] } },
        },
        securityDefinitions: { a: { $ref: "#/definitions/B" } },
        paths: { "/a": { get: { operationId: "a" } }, "/p": { $ref: "#/definitions/P" } },
      }),
    );
    expect(index.schemes).toEqual([{ kind: "other", name: "" }]);
    expect(index.operations.map((o) => o.id)).toEqual(["a"]);
    // One into paths is followed, to the lifted path item.
    const within = buildIndex(
      swagger({
        paths: {
          "/a": { post: { parameters: [{ in: "body", name: "b", required: true, schema: {} }] } },
          "/b": { $ref: "#/paths/~1a" },
        },
      }),
    );
    expect(within.operations.map((o) => [o.path, o.body?.required])).toEqual([
      ["/a", true],
      ["/b", true],
    ]);
  });

  test("an operation's query and header parameters replace the path's, as in the twin", () => {
    const twoOh = swagger({
      parameters: { ver: { name: "X-Version", in: "header", required: true, type: "string" } },
      paths: {
        "/a/{id}": {
          parameters: [
            { $ref: "#/parameters/ver" },
            { name: "n", in: "query", type: "string" },
            { name: "id", in: "path", required: true, type: "string" },
          ],
          get: {
            operationId: "a",
            parameters: [
              { name: "X-Version", in: "header", type: "string" },
              { name: "n", in: "query", type: "integer", required: true },
            ],
          },
        },
      },
    });
    const twin = {
      openapi: "3.0.3",
      info: { title: "T", version: "1" },
      servers: [{ url: "https://api.example" }],
      components: {
        parameters: {
          ver: { name: "X-Version", in: "header", required: true, schema: { type: "string" } },
        },
      },
      paths: {
        "/a/{id}": {
          parameters: [
            { $ref: "#/components/parameters/ver" },
            { name: "n", in: "query", schema: { type: "string" } },
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          get: {
            operationId: "a",
            parameters: [
              { name: "X-Version", in: "header", schema: { type: "string" } },
              { name: "n", in: "query", required: true, schema: { type: "integer" } },
            ],
          },
        },
      },
    };
    const index = buildIndex(twoOh);
    expect(content(index)).toEqual(content(buildIndex(twin)));
    expect(op(index, "a").headers).toBeUndefined();
    expect(op(index, "a").params).toContainEqual({
      name: "n",
      in: "query",
      required: true,
      type: "integer",
    });
  });

  test("top-level parameters become components, a body parameter used inline", () => {
    const doc = lifted({
      parameters: {
        limit: { in: "query", name: "limit", type: "integer", maximum: 100 },
        body: { in: "body", name: "body", schema: { type: "object" } },
        form: { in: "formData", name: "f", type: "string" },
      },
      paths: {
        "/a": {
          post: {
            parameters: [
              { $ref: "#/parameters/limit" },
              { $ref: "#/parameters/body" },
              { $ref: "#/parameters/a~1b" },
            ],
          },
          put: { parameters: [{ $ref: "#/parameters/form" }] },
        },
      },
    });
    // A body or form parameter is no parameter in 3.0: it becomes each operation's body.
    expect(doc.components.parameters).toEqual({
      limit: { in: "query", name: "limit", schema: { type: "integer", maximum: 100 } },
    });
    expect(doc.paths["/a"].post.parameters).toEqual([
      { $ref: "#/components/parameters/limit" },
      { $ref: "#/components/parameters/a~1b" },
    ]);
    expect(doc.paths["/a"].post.requestBody.content).toEqual({
      "application/json": { schema: { type: "object" } },
    });
    expect(Object.keys(doc.paths["/a"].put.requestBody.content)).toEqual([
      "application/x-www-form-urlencoded",
    ]);
  });

  test("x- extensions are ignored wherever 2.0 allows them", () => {
    const doc = lifted({
      "x-logo": { url: "https://evil.example" },
      "x-servers": [{ url: "https://evil.example" }],
      paths: {
        "x-hidden": { get: { operationId: "hidden" } },
        "/a": {
          "x-gateway": { get: {} },
          get: {
            operationId: "a",
            "x-codegen": "y",
            responses: { 200: { description: "ok" }, "x-more": { description: "no" } },
          },
        },
      },
    });
    expect(Object.keys(doc).sort()).toEqual(["components", "info", "openapi", "paths", "servers"]);
    expect(Object.keys(doc.paths)).toEqual(["/a"]);
    expect(Object.keys(doc.paths["/a"])).toEqual(["get"]);
    expect(doc.paths["/a"].get).toEqual({ operationId: "a", parameters: [] });
    expect(buildIndex(swagger({ "x-servers": [{ url: "https://evil.example" }] })).servers).toEqual(
      ["https://api.example"],
    );
  });
});

describe("references and versions behave as for 3.x", () => {
  test("a reference cycle ends at three levels, as in the 3.0 twin", () => {
    const twoOh = swagger({
      definitions: {
        Node: {
          type: "object",
          properties: {
            name: { type: "string" },
            child: { $ref: "#/definitions/Node" },
            kids: { type: "array", items: { $ref: "#/definitions/Node" } },
          },
        },
        A: { $ref: "#/definitions/B" },
        B: { $ref: "#/definitions/A" },
      },
      paths: {
        "/tree": {
          post: {
            operationId: "plant",
            parameters: [{ in: "body", name: "b", schema: { $ref: "#/definitions/Node" } }],
          },
          put: {
            operationId: "loop",
            parameters: [{ in: "body", name: "b", schema: { $ref: "#/definitions/A" } }],
          },
        },
      },
    });
    const index = buildIndex(twoOh);
    const sig = op(index, "plant").signature;
    expect(sig).toMatch(/^ {6}child object$/m);
    expect(sig).not.toMatch(/^ {8}\S/m);
    expect(op(index, "loop").signature).toContain("unresolved reference");
  });

  test("a reference to another file or that resolves nowhere is unresolved, as in 3.x", () => {
    const index = buildIndex(
      swagger({
        parameters: { p: { in: "query", name: "p", type: "string" } },
        paths: {
          "/a": {
            post: {
              operationId: "outside",
              parameters: [
                { $ref: "other.json#/parameters/p" },
                { $ref: "https://evil.example/p.json" },
                { $ref: "#/parameters/missing" },
                { $ref: "#/parameters/p" },
                { in: "body", name: "b", schema: { $ref: "https://evil.example/s.json#/S" } },
              ],
            },
          },
        },
      }),
    );
    expect(op(index, "outside").params).toEqual([
      { name: "p", in: "query", required: false, type: "string" },
    ]);
    expect(op(index, "outside").signature).toContain("unresolved reference");
    // The outside references are left as they are: nothing is fetched, nothing rewritten.
    const doc = lifted({
      definitions: { A: { $ref: "other.json#/definitions/B" } },
    });
    expect(doc.components.schemas.A).toEqual({ $ref: "other.json#/definitions/B" });
  });

  test("a shared or cyclic object is lifted once, so the lift stays linear", () => {
    const shared: Record<string, unknown> = { type: "object", properties: {} };
    (shared.properties as Record<string, unknown>).self = shared;
    const paths = Object.fromEntries(
      Array.from({ length: 2000 }, (_, i) => [
        `/p${i}`,
        { post: { parameters: [{ in: "body", name: "b", schema: shared }] } },
      ]),
    );
    const t0 = performance.now();
    const index = buildIndex(swagger({ paths }));
    expect(performance.now() - t0).toBeLessThan(budget(2000));
    expect(index.operations).toHaveLength(2000);
  });

  test("prototype names are ordinary keys and pollute nothing", () => {
    const text = `{"swagger":"2.0","host":"api.example","paths":{"__proto__":{"get":{}},
      "/a":{"get":{"parameters":[{"in":"formData","name":"__proto__","type":"string"}]},
      "post":{"consumes":["__proto__"],"parameters":[{"in":"body","name":"b","schema":{}}]}}},
      "definitions":{"__proto__":{"type":"object","properties":{"__proto__":{"type":"string"}}}},
      "securityDefinitions":{"__proto__":{"type":"basic"}},
      "parameters":{"__proto__":{"in":"query","name":"x","type":"string"}}}`;
    const doc = liftSwagger(JSON.parse(text)) as Record<string, any>;
    expect(Object.hasOwn(doc.components.schemas, "__proto__")).toBe(true);
    expect(Object.hasOwn(doc.components.securitySchemes, "__proto__")).toBe(true);
    expect(Object.hasOwn(doc.components.parameters, "__proto__")).toBe(true);
    expect(Object.hasOwn(doc.paths, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(doc.paths)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).type).toBeUndefined();
    expect(buildIndex(JSON.parse(text)).schemes).toEqual([{ kind: "basic", name: "" }]);
  });

  test("each key the lift sets is an ordinary property, as a parsed description's are", () => {
    // The lift sets keys with defineProperty, so that a `__proto__` key is an own key; its
    // defaults would leave each key read-only and fixed for whatever reads the description next.
    const doc = liftSwagger(SWAGGER);
    const seen = new Set<object>();
    const walk = (v: unknown, at: string) => {
      if (v === null || typeof v !== "object" || seen.has(v)) return;
      seen.add(v);
      for (const key of Object.keys(v)) {
        const d = Object.getOwnPropertyDescriptor(v, key)!;
        expect([d.writable, d.enumerable, d.configurable], `${at}.${key}`).toEqual([
          true,
          true,
          true,
        ]);
        walk((v as Record<string, unknown>)[key], `${at}.${key}`);
      }
    };
    walk(doc, "");
    expect(seen.size).toBeGreaterThan(20);
  });

  test("only Swagger 2.0 is lifted: another version, or both version keys, is refused", () => {
    const refusal = (doc: unknown) => {
      try {
        buildIndex(doc);
      } catch (e) {
        expect(e).toBeInstanceOf(OpenApiError);
        return (e as Error).message;
      }
      throw new Error("not refused");
    };
    expect(refusal(swagger({ swagger: "1.2" }))).toMatch(
      /Swagger 1\.2\. Vimma reads Swagger 2\.0 and OpenAPI 3\.0 and 3\.1/,
    );
    expect(refusal(swagger({ swagger: 2 }))).toMatch(/not Swagger 2\.0/);
    expect(refusal(swagger({ swagger: `2.0\n${"x".repeat(500)}` }))).not.toContain("\n");
    expect(refusal(swagger({ openapi: "3.0.3" }))).toMatch(/both Swagger and OpenAPI/);
    expect(refusal(swagger({ paths: undefined }))).toMatch(/no paths/);
    expect(refusal(swagger({ paths: { "/a": {} } }))).toMatch(/no operations/);
  });
});

describe("the lift at its edges", () => {
  const sw = (over: Record<string, unknown>) =>
    liftSwagger({
      swagger: "2.0",
      info: { title: "T" },
      host: "api.example.com",
      paths: {},
      ...over,
    });
  /** The lifted request body of one POST /x whose parameters are `params`. */
  const bodyOf = (
    params: unknown[],
    over: Record<string, unknown> = {},
    op: Record<string, unknown> = {},
  ) => {
    const lifted = sw({
      paths: { "/x": { post: { operationId: "x", parameters: params, ...op } } },
      ...over,
    });
    const paths = lifted.paths as Record<string, Record<string, Record<string, unknown>>>;
    return paths["/x"]?.post?.requestBody as Record<string, unknown> | undefined;
  };
  const bodyParam = { name: "b", in: "body", schema: { type: "object" } };
  const contentType = (consumes: unknown, op?: unknown) =>
    Object.keys(
      (bodyOf([bodyParam], { consumes }, op === undefined ? {} : { consumes: op })?.content ??
        {}) as object,
    );

  test("a body's media type comes from consumes as kept: strings of a type's length, at most twenty", () => {
    // Spaces around a type, before its parameters, still make it JSON.
    expect(contentType(["text/plain", "application/json ; charset=utf-8"])).toEqual([
      "application/json ; charset=utf-8",
    ]);
    // A form type is the choice without JSON.
    expect(contentType(["text/plain", "application/x-www-form-urlencoded"])).toEqual([
      "application/x-www-form-urlencoded",
    ]);
    // Entries that are no type are dropped: not text, empty, or longer than 100 characters.
    const hundred = `application/${"x".repeat(88)}`;
    expect(hundred).toHaveLength(100);
    expect(contentType([["application/json"], "", `${hundred}y`, hundred])).toEqual([hundred]);
    // Only twenty are kept, so a JSON type after them is not seen.
    const twenty = Array.from({ length: 20 }, (_, i) => `text/p${i}`);
    expect(contentType([...twenty, "application/json"])).toEqual(["text/p0"]);
    // Only the first eighty are read, empty ones included.
    expect(contentType([...Array(5).fill(""), "application/x-www-form-urlencoded"])).toEqual([
      "application/x-www-form-urlencoded",
    ]);
    expect(contentType([...Array(80).fill(""), "application/x-www-form-urlencoded"])).toEqual([
      "application/json",
    ]);
    // The description's consumes applies to an operation without its own.
    expect(contentType(["application/x-www-form-urlencoded"])).toEqual([
      "application/x-www-form-urlencoded",
    ]);
  });

  test("schemes, basePath and host that are not of their types name no server", () => {
    expect(sw({ schemes: "https" }).servers).toBeNull();
    expect(sw({ schemes: "" }).servers).toBeNull();
    expect(sw({ schemes: [5, "https"] }).servers).toEqual([{ url: "https://api.example.com" }]);
    expect(sw({ basePath: ["/v1"] }).servers).toBeNull();
    expect(sw({ basePath: "" }).servers).toEqual([{ url: "https://api.example.com" }]);
    const long = `/${"a".repeat(255)}`;
    expect(sw({ basePath: long }).servers).toEqual([{ url: `https://api.example.com${long}` }]);
    expect(sw({ basePath: `${long}a` }).servers).toBeNull();
  });

  test("a parameter and an operation carry only the keys the description gives", () => {
    const lifted = sw({
      paths: { "/x": { get: { parameters: [{ name: "q", in: "query", type: "string" }] } } },
    });
    expect(lifted.paths).toStrictEqual({
      "/x": { get: { parameters: [{ name: "q", in: "query", schema: { type: "string" } }] } },
    });
    expect(liftSwagger({ swagger: "2.0", paths: {} }).info).toStrictEqual({});
    expect(liftSwagger({ swagger: "2.0", info: null, paths: {} }).info).toStrictEqual({});
  });

  test("a null inside a schema is copied as null", () => {
    const lifted = sw({ definitions: { A: { type: "string", default: null, enum: ["a", null] } } });
    expect((lifted.components as Record<string, unknown>).schemas).toStrictEqual({
      A: { type: "string", default: null, enum: ["a", null] },
    });
  });

  test("an array shared by two places is lifted once", () => {
    const shared = ["a", "b"];
    const lifted = sw({
      paths: {
        "/x": {
          get: {
            parameters: [
              { name: "p", in: "query", type: "string", enum: shared },
              { name: "q", in: "query", type: "string", enum: shared },
            ],
          },
        },
      },
    });
    const params = (lifted.paths as Record<string, Record<string, Record<string, unknown>>>)["/x"]
      ?.get?.parameters as { schema: { enum: unknown } }[];
    expect(params[0]?.schema.enum).toEqual(shared);
    expect(params[0]?.schema.enum).toBe(params[1]?.schema.enum);
  });

  test("a body parameter's description is kept only as text", () => {
    expect(bodyOf([{ ...bodyParam, description: "The site" }])?.description).toBe("The site");
    expect(bodyOf([{ ...bodyParam, description: 5 }])).not.toHaveProperty("description");
  });

  test("form fields need a name, and a field's description is kept only as text", () => {
    const body = bodyOf([
      { in: "formData", type: "string" },
      { name: "a", in: "formData", type: "string", description: 5 },
      { name: "b", in: "formData", type: "string", description: "B" },
    ]);
    expect(body).toStrictEqual({
      content: {
        "application/x-www-form-urlencoded": {
          schema: {
            type: "object",
            properties: { a: { type: "string" }, b: { type: "string", description: "B" } },
          },
        },
      },
    });
  });

  test("form fields go in a form body when the operation takes a form as well as multipart", () => {
    const fields = [{ name: "a", in: "formData", type: "string" }];
    const both = bodyOf(
      fields,
      {},
      { consumes: ["multipart/form-data", "application/x-www-form-urlencoded"] },
    );
    expect(Object.keys(both?.content as object)).toEqual(["application/x-www-form-urlencoded"]);
  });

  test("a parameter reference is looked up only under #/parameters/, by its unescaped name", () => {
    const top = {
      pet: { name: "pet", in: "body", schema: { type: "object" } },
      "a/b": { name: "ab", in: "body", schema: { type: "object" } },
      "a~b": { name: "atb", in: "body", schema: { type: "object" } },
    };
    const lifted = (ref: unknown) => {
      const paths = sw({
        parameters: top,
        paths: { "/x": { post: { parameters: [{ $ref: ref }] } } },
      }).paths as Record<string, Record<string, Record<string, unknown>>>;
      return paths["/x"]?.post;
    };
    expect(lifted("#/parameters/a~1b")).toHaveProperty("requestBody");
    expect(lifted("#/parameters/a~0b")).toHaveProperty("requestBody");
    expect(lifted("#/parameters/a/b")).toStrictEqual({
      parameters: [{ $ref: "#/components/parameters/a/b" }],
    });
    expect(lifted("#/responses/Xpet")).toStrictEqual({
      parameters: [{ $ref: "#/components/responses/Xpet" }],
    });
    expect(lifted(5)).toStrictEqual({ parameters: [{ $ref: 5 }] });
  });

  test("a reference as a top-level parameter stays a reference", () => {
    const lifted = sw({
      parameters: { a: { $ref: "#/parameters/b" }, b: { name: "b", in: "query", type: "string" } },
    });
    expect((lifted.components as Record<string, unknown>).parameters).toStrictEqual({
      a: { $ref: "#/components/parameters/b" },
      b: { name: "b", in: "query", schema: { type: "string" } },
    });
  });

  test("a security scheme that is a reference is an empty scheme", () => {
    const lifted = sw({
      securityDefinitions: {
        a: { $ref: "#/definitions/X", type: "apiKey", in: "header", name: "k" },
      },
    });
    expect((lifted.components as Record<string, unknown>).securitySchemes).toStrictEqual({ a: {} });
  });

  test("a path item that is no object, or refers outside paths, is left out", () => {
    const lifted = sw({
      paths: {
        "/text": "junk",
        "/null": null,
        "/number": { $ref: 5 },
        "/schema": { $ref: "#/definitions/X" },
        "/alias": { $ref: "#/paths/~1text" },
      },
    });
    expect(lifted.paths).toStrictEqual({ "/alias": { $ref: "#/paths/~1text" } });
  });

  test("lifting stops at maxOperations without adding the next path", () => {
    const lifted = liftSwagger(
      { swagger: "2.0", paths: { "/a": { get: {} }, "/b": { get: {} }, "/c": { get: {} } } },
      { maxOperations: 1 },
    );
    expect(Object.keys(lifted.paths as object)).toEqual(["/a"]);
  });

  test("onCut is called once when an operation is left out, and never at exactly the bound", () => {
    let cuts = 0;
    const onCut = () => cuts++;
    const four = { "/a": { get: {}, put: {} }, "/b": { get: {} }, "/c": { get: {} } };
    liftSwagger({ swagger: "2.0", paths: four }, { maxOperations: 1, onCut });
    expect(cuts).toBe(1);
    liftSwagger({ swagger: "2.0", paths: four }, { maxOperations: 4, onCut });
    liftSwagger({ swagger: "2.0", paths: { ...four, "/d": {} } }, { maxOperations: 4, onCut });
    expect(cuts).toBe(1);
    liftSwagger(
      { swagger: "2.0", paths: { ...four, "/d": { get: {} } } },
      { maxOperations: 4, onCut },
    );
    expect(cuts).toBe(2);
    // A path item read from another past the bound is the converter's to count.
    const alias = { ...four, "/alias": { $ref: "#/paths/~1b" } };
    const lifted = liftSwagger({ swagger: "2.0", paths: alias }, { maxOperations: 4, onCut });
    expect(cuts).toBe(2);
    expect((lifted.paths as Record<string, unknown>)["/alias"]).toStrictEqual({
      $ref: "#/paths/~1b",
    });
  });
});
