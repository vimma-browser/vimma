// The converter of agent APIs at its edges (docs/specs/agent-apis.md, behaviours 10, 51, 52, 54
// and 78): each limit at its exact value, the text an agent reads spelled out in full, and the
// shapes of a description that only some services publish. openapi-index.test.ts holds the
// converter's main cases; these pin what the mutation run of #1693 found no test noticing.
import { describe, expect, test } from "vitest";
import {
  MAX_DESCRIPTION_CHARS,
  MAX_INDEX_CHARS,
  OpenApiError,
  SIGNATURE_CHARS,
  atBase,
  buildIndex,
  findOperations,
  indexDescription,
  isRead,
  operationLine,
  operationSignature,
  outsideWithin,
  pathTemplate,
  selectOperations,
  splitPathKey,
} from "../src/api/openapi-index.ts";
import { comparatorOf, expectOrderSigns, hasKey } from "./comparator.ts";

type Index = ReturnType<typeof buildIndex>;
type Operation = Index["operations"][number];

/** The smallest description that indexes, with `paths` as given. */
const doc = (paths: unknown, extra: Record<string, unknown> = {}) => ({
  openapi: "3.0.3",
  info: { title: "T", version: "1" },
  paths,
  ...extra,
});

const op = (index: Index, id: string): Operation => {
  const found = index.operations.find((o) => o.id === id);
  if (!found) throw new Error(`no operation ${id}`);
  return found;
};
const ids = (index: Index) => index.operations.map((o) => o.id);

/** The one operation of a description holding only `operation` at POST /a. */
const only = (operation: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const index = buildIndex(doc({ "/a": { post: { operationId: "a", ...operation } } }, extra));
  return op(index, "a");
};

/** The signature lines of a JSON body with this schema, components as given. */
const bodyLines = (schema: unknown, schemas: Record<string, unknown> = {}) =>
  only(
    { requestBody: { content: { "application/json": { schema } } } },
    { components: { schemas } },
  ).signature.split("\n");

/** The type a query parameter with this schema is shown with. */
const typeOf = (schema: unknown, schemas: Record<string, unknown> = {}) => {
  const o = only({ parameters: [{ name: "q", in: "query", schema }] }, { components: { schemas } });
  return o.params[0]?.type;
};

/** The error `fn` throws, checked to be an OpenApiError. */
const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(OpenApiError);
    expect((e as Error).name).toBe("OpenApiError");
    return (e as Error).message;
  }
  throw new Error("not refused");
};

describe("text from the description", () => {
  test("a summary of exactly 80 characters is kept whole; one character more is cut", () => {
    expect(only({ summary: "s".repeat(80) }).summary).toBe("s".repeat(80));
    expect(only({ summary: "s".repeat(81) }).summary).toBe(`${"s".repeat(79)}…`);
  });

  test("a summary of characters outside the BMP is cut by characters, not UTF-16 units", () => {
    // 100 emoji are 200 units: the head read must hold 80 characters, not 80 units.
    expect(only({ summary: "😀".repeat(100) }).summary).toBe(`${"😀".repeat(79)}…`);
  });

  test("only the head of a long summary is read, past leading space", () => {
    // 1,030 spaces and 20 letters: the head read is 1,040 units (80 × 8 + 400), so ten letters
    // reach the line.
    expect(only({ summary: `${" ".repeat(1030)}${"x".repeat(20)}` }).summary).toBe("x".repeat(10));
  });

  test("a description standing in for a summary ends at its first sentence", () => {
    expect(only({ description: "Lists things. Then more." }).summary).toBe("Lists things.");
    // A full stop in the first place is a sentence of its own.
    expect(only({ description: ". Rest of it" }).summary).toBe(".");
    expect(only({ description: "No full stop at all" }).summary).toBe("No full stop at all");
  });

  test("the description's title is one cut line", () => {
    const index = buildIndex({ ...doc({ "/a": { get: {} } }), info: { title: "Pets <b>API</b>" } });
    expect(index.title).toBe("Pets API");
    expect(buildIndex(doc({ "/a": { get: {} } }, { info: {} })).title).toBe("");
  });
});

describe("a whole signature is cut at SIGNATURE_CHARS units", () => {
  /** An index with one operation whose signature is as given. */
  const withSignature = (signature: string): Index => ({
    version: 7,
    openapi: "3.0.3",
    title: "",
    servers: [],
    templates: [],
    schemes: [],
    operations: [
      {
        id: "a",
        declared: true,
        method: "GET",
        path: "/a",
        summary: "",
        tags: [],
        params: [],
        body: null,
        signature,
      },
    ],
    dropped: 0,
    truncated: false,
  });
  const HEAD = "a  GET /a  read\n";

  test("exactly SIGNATURE_CHARS units is kept, one more is cut with …", () => {
    const fits = "x".repeat(SIGNATURE_CHARS - HEAD.length);
    expect(operationSignature(withSignature(fits), "a")).toBe(`${HEAD}${fits}`);
    const over = operationSignature(withSignature(`${fits}y`), "a");
    expect(over).toBe(`${HEAD}${fits.slice(0, -1)}…`);
    expect(over).toHaveLength(SIGNATURE_CHARS);
  });

  test("a surrogate pair at the cut is dropped whole, never split", () => {
    // The pair's high half falls on the last unit kept before the …: both halves go.
    const before = "x".repeat(SIGNATURE_CHARS - HEAD.length - 2);
    const cut = operationSignature(withSignature(`${before}😀tail`), "a");
    expect(cut).toBe(`${HEAD}${before}…`);
    // One unit earlier, the pair fits whole before the ….
    const shorter = before.slice(1);
    expect(operationSignature(withSignature(`${shorter}😀tail`), "a")).toBe(`${HEAD}${shorter}😀…`);
    // A low half at the cut, or a character of the BMP near the pair's range, is no pair.
    const bmp = operationSignature(withSignature(`${before}퟿tail`), "a");
    expect(bmp).toBe(`${HEAD}${before}퟿…`);
    const low = operationSignature(withSignature(`${before}\udc00\udc00tail`), "a");
    expect(low).toBe(`${HEAD}${before}\udc00…`);
    // Both ends of the high halves' range.
    for (const high of ["\ud800", "\udbff"]) {
      expect(operationSignature(withSignature(`${before}${high}\udc00tail`), "a")).toBe(
        `${HEAD}${before}…`,
      );
    }
  });
});

describe("references", () => {
  /** A chain of `hops` references ending at a string schema. */
  const chain = (hops: number) => {
    const schemas: Record<string, unknown> = { S0: { type: "string" } };
    for (let i = 1; i <= hops; i++) schemas[`S${i}`] = { $ref: `#/components/schemas/S${i - 1}` };
    return schemas;
  };

  test("eight references in a row resolve; a ninth does not", () => {
    // The parameter's own $ref is the first hop.
    expect(typeOf({ $ref: "#/components/schemas/S7" }, chain(7))).toBe("string");
    expect(typeOf({ $ref: "#/components/schemas/S8" }, chain(8))).toBe("(unresolved reference S8)");
  });

  test("a reference that is not a local JSON pointer is not followed", () => {
    const schemas = { Pet: { type: "integer" }, "a~b": { type: "boolean" } };
    expect(typeOf({ $ref: "#/components/schemas/Pet" }, schemas)).toBe("integer");
    // Without the leading `#/`, even one whose tail would name a schema.
    expect(typeOf({ $ref: "xxcomponents/schemas/Pet" }, schemas)).toBe(
      "(unresolved reference Pet)",
    );
    expect(typeOf({ $ref: 5 }, schemas)).toBe("(unresolved reference ?)");
    // `~0` is a `~`.
    expect(typeOf({ $ref: "#/components/schemas/a~0b" }, schemas)).toBe("boolean");
  });

  test("a reference of exactly 512 characters is followed; one of 513 is not", () => {
    const name = "n".repeat(512 - "#/components/schemas/".length);
    const schemas = { [name]: { type: "number" }, [`${name}m`]: { type: "number" } };
    expect(typeOf({ $ref: `#/components/schemas/${name}` }, schemas)).toBe("number");
    expect(typeOf({ $ref: `#/components/schemas/${name}m` }, schemas)).toBe(
      "(unresolved reference ?)",
    );
  });

  test("a list's element is named by its index, and only as a plain number", () => {
    const schemas = { U: { oneOf: [{ type: "string" }, { type: "integer" }] } };
    expect(typeOf({ $ref: "#/components/schemas/U/oneOf/1" }, schemas)).toBe("integer");
    expect(typeOf({ $ref: "#/components/schemas/U/oneOf/01" }, schemas)).toBe(
      "(unresolved reference 01)",
    );
    // An index of several digits is a number too.
    const wide = { W: { oneOf: [...Array.from({ length: 11 }, () => ({})), { type: "boolean" }] } };
    expect(typeOf({ $ref: "#/components/schemas/W/oneOf/11" }, wide)).toBe("boolean");
  });

  test("an unresolved reference is named by its last part when printable and short", () => {
    expect(typeOf({ $ref: "#/components/schemas/Missing" })).toBe("(unresolved reference Missing)");
    expect(typeOf({ $ref: "#/components/schemas/has space" })).toBe("(unresolved reference ?)");
    // Only the first 512 characters are read, so the name is the part cut there.
    const long = `#/${"abc/".repeat(130)}Tail`;
    expect(typeOf({ $ref: long })).toBe(
      `(unresolved reference ${long.slice(0, 512).split("/").pop()})`,
    );
  });
});

describe("a schema's type", () => {
  test("a schema that is not an object, or names no type, is any", () => {
    expect(typeOf(true)).toBe("any");
    expect(typeOf(undefined)).toBe("any");
    expect(typeOf({ description: "x" })).toBe("any");
    expect(typeOf({ type: "Strange" })).toBe("any");
    expect(typeOf({ type: " string" })).toBe("any");
    expect(typeOf({ type: "string " })).toBe("any");
  });

  test("alternatives are their types, each once, the ninth and on as …", () => {
    expect(typeOf({ oneOf: [{ type: "string" }, { type: "integer" }, { type: "string" }] })).toBe(
      "string | integer",
    );
    expect(typeOf({ anyOf: [{ type: "boolean" }] })).toBe("boolean");
    // oneOf first, anyOf only without it.
    expect(typeOf({ oneOf: [{ type: "boolean" }], anyOf: [{ type: "number" }] })).toBe("boolean");
    // An empty list says nothing: the schema's own type stands.
    expect(typeOf({ oneOf: [], type: "string" })).toBe("string");
    const nine = ["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((f) => ({
      type: "string",
      format: f,
    }));
    expect(typeOf({ oneOf: nine.slice(0, 8) })).toBe(
      nine
        .slice(0, 8)
        .map((s) => `string (${s.format})`)
        .join(" | "),
    );
    expect(typeOf({ oneOf: nine })).toBe(
      `${nine
        .slice(0, 8)
        .map((s) => `string (${s.format})`)
        .join(" | ")} | …`,
    );
  });

  test("alternatives are read two levels deep, then the type alone", () => {
    expect(typeOf({ oneOf: [{ oneOf: [{ type: "string" }, { type: "integer" }] }] })).toBe(
      "string | integer",
    );
    expect(typeOf({ oneOf: [{ oneOf: [{ oneOf: [{ type: "string" }] }] }], type: "object" })).toBe(
      "any",
    );
    expect(typeOf({ oneOf: [{ oneOf: [{ oneOf: [{ type: "string" }], type: "integer" }] }] })).toBe(
      "integer",
    );
  });

  test("a list of types, nullable, objects and arrays without a type", () => {
    expect(typeOf({ type: ["string", "integer"] })).toBe("string | integer");
    const nine = ["string", "integer", "number", "boolean", "array", "object", "null", "a", "b"];
    expect(typeOf({ type: nine })).toBe(
      "string | integer | number | boolean | array of any | object | null | a",
    );
    expect(typeOf({ type: "string", nullable: true })).toBe("string | null");
    expect(typeOf({ type: ["string", "null"], nullable: true })).toBe("string | null");
    expect(typeOf({ type: "string", nullable: "yes" })).toBe("string");
    expect(typeOf({ nullable: true })).toBe("null");
    expect(typeOf({ properties: { a: {} } })).toBe("object");
    expect(typeOf({ properties: [] })).toBe("any");
    expect(typeOf({ allOf: [] })).toBe("object");
    expect(typeOf({ allOf: {} })).toBe("any");
    expect(typeOf({ items: { type: "string" } })).toBe("array of string");
    expect(typeOf({ items: true })).toBe("array of any");
  });

  test("an array's items are named two levels deep", () => {
    expect(typeOf({ type: "array", items: { type: "array", items: { type: "string" } } })).toBe(
      "array of array of string",
    );
    expect(
      typeOf({
        type: "array",
        items: { type: "array", items: { type: "array", items: { type: "string" } } },
      }),
    ).toBe("array of array of array");
  });

  test("a format is shown when it is a short word, and never on null", () => {
    expect(typeOf({ type: "string", format: "date-time" })).toBe("string (date-time)");
    expect(typeOf({ type: ["string", "null"], format: "uuid" })).toBe("string (uuid) | null");
    expect(typeOf({ type: "string", format: "bad format" })).toBe("string");
    expect(typeOf({ type: "string", format: " uuid" })).toBe("string");
    expect(typeOf({ type: "string", format: "uuid " })).toBe("string");
    expect(typeOf({ type: "string", format: "f".repeat(21) })).toBe("string");
  });
});

describe("a schema's allowed values", () => {
  test("values are shown as text, objects as …, an empty string quoted, past 20 counted", () => {
    const lines = bodyLines({
      type: "object",
      properties: {
        a: { type: "string", enum: ["x", "", null, 3, { o: 1 }, [1], true] },
        b: { type: "string", enum: [] },
        c: { type: "integer", enum: Array.from({ length: 21 }, (_, i) => i) },
        d: { type: "integer", enum: Array.from({ length: 20 }, (_, i) => i) },
        e: { type: "string", enum: "abc" },
      },
    });
    expect(lines.slice(1)).toEqual([
      '  a string, one of: x, "", null, 3, …, …, true',
      "  b string",
      `  c integer, one of: ${Array.from({ length: 20 }, (_, i) => i).join(", ")}, +1 more`,
      `  d integer, one of: ${Array.from({ length: 20 }, (_, i) => i).join(", ")}`,
      "  e string",
    ]);
  });
});

describe("a body's properties", () => {
  test("at most 200 properties are kept, and the line names 20 with a count", () => {
    const properties = Object.fromEntries(
      Array.from({ length: 201 }, (_, i) => [`p${i}`, { type: "string" }]),
    );
    const body = only({
      requestBody: { content: { "application/json": { schema: { properties } } } },
    }).body;
    expect(body?.fields).toHaveLength(20);
    expect(body?.moreFields).toBe(180);
  });

  test("an allOf chain merges sixteen schemas, the body's own first", () => {
    let schema: Record<string, unknown> = { properties: { p19: {} } };
    for (let i = 18; i >= 0; i--) schema = { properties: { [`p${i}`]: {} }, allOf: [schema] };
    const lines = bodyLines(schema);
    expect(lines.slice(1)).toEqual(Array.from({ length: 16 }, (_, i) => `  p${i} any`));
  });

  test("an allOf that holds its own schema ends", () => {
    const lines = bodyLines(
      { $ref: "#/components/schemas/A" },
      { A: { properties: { a: { type: "string" } }, allOf: [{ $ref: "#/components/schemas/A" }] } },
    );
    expect(lines.slice(1)).toEqual(["  a string"]);
  });

  test("a required list is read for its first 200 names", () => {
    const required = [...Array.from({ length: 200 }, (_, i) => `x${i}`), "late"];
    const lines = bodyLines({ properties: { x0: {}, late: {} }, required });
    expect(lines.slice(1)).toEqual(["  x0* any", "  late any"]);
  });

  test("names that are not printable and short are dropped; the first of a name stays", () => {
    const lines = bodyLines({
      properties: { "has space": {}, ok: { type: "string" }, "": {} },
      allOf: [{ properties: { ok: { type: "integer" }, more: { type: "boolean" } } }],
    });
    expect(lines.slice(1)).toEqual(["  ok string", "  more boolean"]);
  });

  test("only a properties object's own keys are read", () => {
    const properties = Object.create({ inherited: { type: "string" } });
    properties.own = { type: "integer" };
    expect(bodyLines({ properties }).slice(1)).toEqual(["  own integer"]);
  });

  test("an array's items are shown under it, two arrays deep", () => {
    const item = { properties: { x: { type: "string" } } };
    const lines = bodyLines({
      properties: {
        one: { type: "array", items: item },
        two: { type: "array", items: { type: "array", items: item } },
        three: { type: "array", items: { type: "array", items: { type: "array", items: item } } },
      },
    });
    expect(lines.slice(1)).toEqual([
      "  one array of object",
      "    x string",
      "  two array of array of object",
      "    x string",
      "  three array of array of array",
    ]);
  });
});

describe("parameters", () => {
  const params = (list: unknown[], path = "/a", itemParams?: unknown[]) => {
    const index = buildIndex(
      doc({
        [path]: { parameters: itemParams, get: { operationId: "a", parameters: list } },
        "/keep": { get: { operationId: "keep" } },
      }),
    );
    return index.operations.find((o) => o.id === "a") ?? null;
  };
  const header = (i: number) => ({ name: `X-H${i}`, in: "header" });

  test("an operation's list is read for its first 200 entries", () => {
    const late = { name: "late", in: "query" };
    const sixty = Array.from({ length: 60 }, (_, i) => header(i));
    expect(params([...sixty, late])?.params.map((p) => p.name)).toEqual(["late"]);
    const many = Array.from({ length: 200 }, (_, i) => header(i));
    expect(params([...many, late])?.params).toEqual([]);
    // As are a header's and the Idempotency-Key's.
    const key = { name: "Idempotency-Key", in: "header" };
    const need = { name: "X-Need", in: "header", required: true };
    expect(params([...sixty, key, need])).toMatchObject({
      idempotencyKey: true,
      headers: [{ name: "X-Need", value: null }],
    });
    const later = params([...many, key, need]);
    expect(later).not.toHaveProperty("idempotencyKey");
    expect(later).not.toHaveProperty("headers");
  });

  test("a path parameter is always required; one the path does not name is left out", () => {
    const a = params(
      [
        { name: "id", in: "path", required: false, schema: { type: "integer" } },
        { name: "ghost", in: "path", required: true },
      ],
      "/a/{id}",
    );
    expect(a?.params).toEqual([{ name: "id", in: "path", required: true, type: "integer" }]);
  });

  test("path names the operation does not declare are each a string parameter", () => {
    expect(params([], "/a/{x}/{y}")?.params).toEqual([
      { name: "x", in: "path", required: true, type: "string" },
      { name: "y", in: "path", required: true, type: "string" },
    ]);
  });

  test("path-level parameters come first and are replaced by the operation's own", () => {
    const a = params([{ name: "q", in: "query", schema: { type: "integer" } }], "/a", [
      { name: "q", in: "query", schema: { type: "string" } },
      { name: "r", in: "query", required: true },
      { name: "Idempotency-Key", in: "header" },
    ]);
    expect(a?.params).toEqual([
      { name: "q", in: "query", required: false, type: "integer" },
      { name: "r", in: "query", required: true, type: "any" },
    ]);
    expect(a?.idempotencyKey).toBe(true);
  });

  test("a required parameter whose name cannot be sent drops the operation, by its place", () => {
    // A cookie the user's session carries, so a bad name still makes it unsendable.
    expect(params([{ name: "bad name", in: "cookie", required: true }])).toBeNull();
    // A body parameter is not one of OpenAPI 3's places: it is ignored.
    expect(params([{ name: "bad name", in: "body", required: true }])?.params).toEqual([]);
    // A header is Vimma's to send: its name need only be a token.
    expect(params([{ name: "X!Key", in: "header", required: true }])?.headers).toEqual([
      { name: "X!Key", value: null },
    ]);
    // `__proto__` is refused as a required header's name.
    expect(params([{ name: "__proto__", in: "header", required: true }])).toBeNull();
    expect(params([{ name: "__proto__", in: "header" }])?.headers).toBeUndefined();
    // A cookie with a usable name is not the agent's to set.
    expect(params([{ name: "session", in: "cookie", required: true }])?.params).toEqual([]);
  });

  test("a required cookie parameter whose name is not printable and short drops the operation", () => {
    // The rule of a path or query parameter's name (1 to 64 of letters, digits and `_.-[]$@:~`),
    // although Vimma never sends a cookie parameter itself: an operation that needs a value under
    // a name no line can show is not offered, whatever the value's place.
    for (const name of ["bad name", "a".repeat(65), "", "ä", 5, undefined]) {
      expect(params([{ name, in: "cookie", required: true }]), String(name)).toBeNull();
      // Optional, it is only left out.
      expect(params([{ name, in: "cookie" }])?.params, String(name)).toEqual([]);
    }
    for (const name of ["a".repeat(64), "sid", "a.b-c[0]$@:~"]) {
      expect(params([{ name, in: "cookie", required: true }])?.params, name).toEqual([]);
    }
  });

  test("a query parameter named Idempotency-Key is not the header", () => {
    expect(params([{ name: "Idempotency-Key", in: "query" }])).not.toHaveProperty("idempotencyKey");
    expect(params([{ name: 5, in: "header" }, "x"])).not.toHaveProperty("idempotencyKey");
  });

  test("past 100 parameters, optional query parameters are left out and a required one drops it", () => {
    const query = (n: number, required = -1) =>
      Array.from({ length: n }, (_, i) => ({
        name: `q${i}`,
        in: "query",
        required: i === required,
      }));
    // One path parameter leaves room for 99 query parameters.
    const cut = params(query(101), "/a/{id}");
    expect(cut?.params).toHaveLength(100);
    expect(cut?.params.at(-1)?.name).toBe("q98");
    expect(params(query(101, 98), "/a/{id}")?.params).toHaveLength(100);
    expect(params(query(101, 99), "/a/{id}")).toBeNull();
    expect(params(query(100), "/a")?.params).toHaveLength(100);
  });

  test("a header's fixed value is a string, a finite number or a boolean that fits a header line", () => {
    const value = (schema: unknown) =>
      params([{ name: "X-V", in: "header", required: true, schema }])?.headers?.[0]?.value;
    expect(value({ enum: ["one"] })).toBe("one");
    expect(value({ enum: ["one", "two"], default: "two" })).toBe("two");
    expect(value({ default: 5 })).toBe("5");
    expect(value({ default: false })).toBe("false");
    expect(value({ default: { a: 1 } })).toBeNull();
    expect(value({ default: [1] })).toBeNull();
    expect(value({ default: "line\nbreak" })).toBeNull();
    expect(value({ default: "" })).toBeNull();
    // JSON.parse reads 1e999 as Infinity, a number no header line can carry.
    expect(value({ default: Infinity })).toBeNull();
    expect(value({})).toBeNull();
  });
});

describe("request bodies", () => {
  const body = (content: unknown, method = "post") => {
    const index = buildIndex(
      doc({ "/a": { [method]: { operationId: "a", requestBody: { content } } } }),
    );
    return op(index, "a");
  };
  const schema = { properties: { f: { type: "string" } } };

  test("a body without content, or with no media type, is no body", () => {
    expect(body({}).body).toBeNull();
    expect(body(null).body).toBeNull();
    expect(body({ "application/json": { schema } }, "get").body).toBeNull();
    expect(body({ "application/json": { schema } }, "head").body).toBeNull();
    expect(body({ "application/json": { schema } }, "delete").body).not.toBeNull();
  });

  test("JSON is a media type of application/json or one ending in +json, parameters aside", () => {
    expect(body({ "application/json ; charset=utf-8": { schema } }).body).toMatchObject({
      media: "json",
      contentType: "application/json",
    });
    expect(body({ "application/vnd.api+json": { schema } }).body?.media).toBe("json");
    expect(body({ "application/jsonl": { schema } }).body?.media).toBe("other");
    expect(body({ "x-application/json": { schema } }).body?.media).toBe("other");
  });

  test("the media types read are the first 50", () => {
    const content: Record<string, unknown> = {};
    for (let i = 0; i < 50; i++) content[`text/t${i}`] = {};
    content["application/json"] = { schema };
    expect(body(content).body).toMatchObject({ media: "other", contentType: "text/t0" });
  });

  test("a body Vimma does not send names no fields, and says so in its signature", () => {
    const upload = body({ "multipart/form-data": { schema } });
    expect(upload.body).toEqual({
      media: "other",
      contentType: "multipart/form-data",
      required: false,
      fields: [],
      moreFields: 0,
    });
    expect(upload.signature).toBe("Body: multipart/form-data, not supported");
    expect(body({ "multipart/form data": { schema } }).body?.contentType).toBe("unknown");
  });
});

describe("bodies of alternatives", () => {
  const bodyOf = (schema: unknown, schemas: Record<string, unknown> = {}) =>
    only(
      { requestBody: { content: { "application/json": { schema } } } },
      { components: { schemas } },
    );
  const withField = (name: string) => ({ properties: { [name]: { type: "string" } } });

  test("an alternative without properties is read one level down only through a list", () => {
    // An empty list, or one that is not a list, is the alternative itself.
    const o = bodyOf({
      oneOf: [
        withField("a"),
        withField("b"),
        { type: "string", oneOf: [] },
        { type: "integer", oneOf: "xyz" },
      ],
    });
    expect(o.body?.variants?.map((v) => v.type)).toEqual(["object", "object", "string", "integer"]);
    // An alternative with properties is not opened, even with a list of its own.
    const p = bodyOf({
      oneOf: [withField("a"), { ...withField("b"), oneOf: [withField("c"), withField("d")] }],
    });
    expect(p.body?.variants?.map((v) => v.fields.map((f) => f.name))).toEqual([["a"], ["b"]]);
  });

  test("past 64 alternatives in a list, the rest are counted unread", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => withField(`f${i}`));
    const o = bodyOf({ oneOf: many(65) });
    expect(o.body?.variants).toHaveLength(24);
    expect(o.body?.moreVariants).toBe(41);
    const nested = bodyOf({ oneOf: [withField("a"), { oneOf: many(66) }] });
    expect(nested.body?.variants).toHaveLength(24);
    // 1 + 66 alternatives, 24 shown.
    expect(nested.body?.moreVariants).toBe(43);
    expect(nested.body?.variants?.[1]?.fields).toEqual([{ name: "f0", required: false }]);
  });

  test("an alternative's label is its title, then the name its reference ends with", () => {
    const o = bodyOf(
      {
        oneOf: [
          { title: `${" ".repeat(500)}Card`, ...withField("a") },
          { title: 5, ...withField("b") },
          { $ref: "#/components/schemas/Bank" },
          { $ref: "#/components/schemas/List/oneOf/0" },
          { $ref: "#/components/schemas/has space" },
        ],
      },
      { Bank: withField("c"), List: { oneOf: [withField("d")] }, "has space": withField("e") },
    );
    expect(o.body?.variants?.map((v) => v.label)).toEqual(["Card", "", "Bank", "", ""]);
    expect(o.signature.split("\n")).toContain("  - [2]");
    // A reference's name may hold digits; only a list's element, all digits, names nothing.
    const named = bodyOf(
      {
        oneOf: [
          { $ref: "#/components/schemas/2fa" },
          { $ref: "#/components/schemas/V2" },
          { $ref: "#/components/schemas/List/oneOf/10" },
          { title: "a[b]c|d", ...withField("t") },
        ],
      },
      {
        "2fa": withField("a"),
        V2: withField("b"),
        List: { oneOf: Array.from({ length: 11 }, (_, i) => withField(`l${i}`)) },
      },
    );
    // Brackets and bars set labels apart on a line, so a label holds none.
    expect(named.body?.variants?.map((v) => v.label)).toEqual(["2fa", "V2", "", "a b c d"]);
  });

  test("a discriminator without a mapping names an alternative by its one value", () => {
    // The discriminator's property, not the first one with a single value.
    const pick = (type: unknown) => ({ properties: { x: { const: "X" }, kind: type } });
    const o = bodyOf({
      discriminator: { propertyName: "kind" },
      oneOf: [
        pick({ type: "string", enum: ["card"] }),
        pick({ const: "bank" }),
        pick({ const: 7 }),
        pick({ const: false }),
        pick({ enum: ["a", "b"], title: "Two" }),
        { title: "None", properties: { other: {} } },
        pick({ const: { o: 1 } }),
        pick({ const: null, enum: ["n"] }),
        pick({ enum: [{ o: 1 }] }),
      ],
    });
    expect(o.body?.variants?.map((v) => v.label)).toEqual([
      "kind: card",
      "kind: bank",
      "kind: 7",
      "kind: false",
      "",
      "None",
      "",
      "kind: n",
      "",
    ]);
  });

  test("a discriminator's mapping names an alternative by the values that pick it", () => {
    // A key that makes no text names nothing while there is room to show values.
    const mapping = {
      "": "#/components/schemas/A",
      a: "#/components/schemas/A",
      b: "A",
      c: "#/components/schemas/A",
      d: "#/components/schemas/A",
      e: "B",
    };
    const schemas = {
      A: withField("x"),
      B: withField("y"),
      C: { title: "Sea", ...withField("z") },
    };
    const o = bodyOf(
      {
        discriminator: { propertyName: "kind", mapping },
        oneOf: [
          { $ref: "#/components/schemas/A" },
          { $ref: "#/components/schemas/B" },
          { $ref: "#/components/schemas/C" },
        ],
      },
      schemas,
    );
    expect(o.body?.variants?.map((v) => v.label)).toEqual([
      "kind: a, b, c, +1 more",
      "kind: e",
      "Sea",
    ]);
    // A mapping that is not an object, or a property name that is not printable, names nothing.
    for (const discriminator of [
      { propertyName: "kind", mapping: ["#/components/schemas/A"] },
      { propertyName: "has space", mapping },
    ]) {
      const p = bodyOf(
        {
          discriminator,
          oneOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/C" }],
        },
        schemas,
      );
      expect(p.body?.variants?.map((v) => v.label)).toEqual(["A", "Sea"]);
    }
    // A mapping value that is not text matches no reference.
    const q = bodyOf(
      {
        discriminator: { propertyName: "kind", mapping: { n: 5, m: "#/components/schemas/A" } },
        oneOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" }],
      },
      schemas,
    );
    expect(q.body?.variants?.map((v) => v.label)).toEqual(["kind: m", "B"]);
    // Nor does a number, even one that is a schema's name.
    const r = bodyOf(
      {
        discriminator: { propertyName: "kind", mapping: { n: 5 } },
        oneOf: [{ $ref: "#/components/schemas/5" }, { $ref: "#/components/schemas/B" }],
      },
      { ...schemas, 5: withField("five") },
    );
    // (A name of digits alone reads as a list's element, so it is no label either.)
    expect(r.body?.variants?.map((v) => v.label)).toEqual(["", "B"]);
    // Values the mapping names come before the alternative's own single value.
    const s2 = bodyOf(
      {
        discriminator: { propertyName: "kind", mapping: { a: "D", b: "D" } },
        oneOf: [{ $ref: "#/components/schemas/D" }, { $ref: "#/components/schemas/B" }],
      },
      { ...schemas, D: { properties: { kind: { const: "own" }, x: {} } } },
    );
    expect(s2.body?.variants?.map((v) => v.label)).toEqual(["kind: a, b", "B"]);
  });

  test("a reference that is not text is picked by no mapping value, even an equal one", () => {
    // `$ref: 5` resolves to nothing, so the alternative is read as one without properties; the
    // mapping's value 5 is the same JSON value, but only a reference written as text is matched.
    const o = bodyOf(
      {
        discriminator: { propertyName: "kind", mapping: { five: 5 } },
        oneOf: [{ $ref: 5 }, { $ref: "#/components/schemas/B" }],
      },
      { B: withField("y") },
    );
    expect(o.body?.variants?.map((v) => v.label)).toEqual(["", "B"]);
  });

  test("an alternative that requires a field of the body's own marks it required", () => {
    const o = bodyOf({
      properties: { shared: { type: "string" }, kept: { type: "string" } },
      oneOf: [
        { required: ["shared"], properties: { a: {} } },
        { allOf: [{ required: ["shared", "missing"] }], properties: { b: {} } },
        { properties: { c: {} } },
      ],
    });
    expect(o.body?.fields).toEqual([
      { name: "shared", required: false },
      { name: "kept", required: false },
    ]);
    expect(o.body?.variants?.map((v) => v.fields)).toEqual([
      [
        { name: "a", required: false },
        { name: "shared", required: true },
      ],
      [
        { name: "b", required: false },
        { name: "shared", required: true },
      ],
      [{ name: "c", required: false }],
    ]);
  });

  test("what an alternative requires is read through sixteen schemas of its allOf", () => {
    // Each level requires the body's field of its number; the alternative is the first level.
    const shared = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`s${i}`, {}]));
    let alt: Record<string, unknown> = { required: ["s19"] };
    for (let i = 18; i >= 0; i--) alt = { required: [`s${i}`], allOf: [alt] };
    const o = bodyOf({
      properties: shared,
      oneOf: [{ ...alt, properties: { a: {} } }, withField("b")],
    });
    expect(o.body?.variants?.[0]?.fields.filter((f) => f.required).map((f) => f.name)).toEqual(
      Array.from({ length: 9 }, (_, i) => `s${i}`),
    );
    expect(o.body?.variants?.[0]?.moreFields).toBe(7);
    // An allOf that holds its own schema ends; a required list is read for 200 names.
    const self = bodyOf(
      {
        properties: { s0: {}, late: {} },
        oneOf: [{ $ref: "#/components/schemas/A" }, withField("b")],
      },
      {
        A: {
          properties: { a: {} },
          required: [...Array.from({ length: 199 }, (_, i) => `x${i}`), "s0", "late"],
          allOf: [{ $ref: "#/components/schemas/A" }],
        },
      },
    );
    expect(self.body?.variants?.[0]?.fields).toEqual([
      { name: "a", required: false },
      { name: "s0", required: true },
    ]);
  });

  test("a field an alternative has and requires itself is listed once", () => {
    const o = bodyOf({
      properties: { s: {} },
      oneOf: [{ properties: { s: { type: "string" }, a: {} }, required: ["s"] }, withField("b")],
    });
    expect(o.body?.variants?.[0]?.fields).toEqual([
      { name: "s", required: true },
      { name: "a", required: false },
    ]);
  });

  test("an alternative keeps at most 200 fields, a required one of the body's included", () => {
    const properties = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}`, {}]));
    const o = bodyOf({
      properties: { shared: {} },
      oneOf: [{ properties, required: ["shared"] }, withField("b")],
    });
    expect(o.body?.variants?.[0]?.moreFields).toBe(190);
  });

  test("a single alternative is the body, its required marks with it", () => {
    const o = bodyOf({
      properties: { a: { type: "string" }, b: { type: "string" } },
      oneOf: [{ required: ["b", "c"], properties: { a: { type: "string" }, b: {}, c: {} } }],
    });
    expect(o.body?.fields).toEqual([
      { name: "a", required: false },
      { name: "b", required: true },
      { name: "c", required: true },
    ]);
    expect(o.body).not.toHaveProperty("variants");
  });

  test("a single alternative with others counted unread stays an alternative", () => {
    const self = { $ref: "#/components/schemas/S" };
    const schemas = {
      S: { oneOf: [...Array.from({ length: 63 }, () => self), withField("a"), withField("b")] },
    };
    const o = bodyOf(self, schemas);
    expect(o.body?.variants).toHaveLength(1);
    expect(o.body?.moreVariants).toBe(1);
  });

  test("fields every alternative has join the body's, unless some are left unread", () => {
    const same = { type: "string" };
    const alt = (name: string) => ({
      properties: { common: same, [name]: {} },
      required: ["common"],
    });
    const shared = bodyOf({ oneOf: [alt("a"), alt("b")] });
    expect(shared.body?.fields).toEqual([{ name: "common", required: true }]);
    expect(shared.body?.variants?.map((v) => v.fields.map((f) => f.name))).toEqual([["a"], ["b"]]);
    // In some alternatives only, or required in one and not another, or of another schema.
    for (const second of [
      { properties: { b: {} } },
      { properties: { common: same, b: {} } },
      { properties: { common: { type: "string" }, b: {} }, required: ["common"] },
    ]) {
      const apart = bodyOf({ oneOf: [alt("a"), second, alt("c")] });
      expect(apart.body?.fields).toEqual([]);
      expect(apart.body?.variants?.[0]?.fields.map((f) => f.name)).toEqual(["common", "a"]);
    }
    // With alternatives left out, what all have is not known.
    const many = Array.from({ length: 25 }, (_, i) => alt(`f${i}`));
    const cut = bodyOf({ oneOf: many });
    expect(cut.body?.fields).toEqual([]);
    expect(cut.body?.variants?.[0]?.fields.map((f) => f.name)).toEqual(["common", "f0"]);
  });

  test("a signature shows each alternative's fields, or its type when it has none", () => {
    const o = bodyOf({
      oneOf: [
        { title: "Obj", type: "object" },
        { title: "Text", type: "string" },
        { title: "Named", properties: { n: { type: "integer" } } },
      ],
    });
    expect(o.signature.split("\n")).toEqual([
      "Body (application/json):",
      "  One of:",
      "  - [Obj]",
      "  - [Text] string",
      "  - [Named]",
      "    n integer",
    ]);
    // An alternative with fields shows them, whatever its type.
    const typed = bodyOf({
      oneOf: [{ title: "N", type: ["object", "null"], properties: { n: {} } }, withField("b")],
    });
    expect(typed.signature.split("\n")).toContain("  - [N]");
    const counted = bodyOf({ oneOf: Array.from({ length: 26 }, (_, i) => withField(`f${i}`)) });
    expect(counted.signature.split("\n").at(-1)).toBe("  - +2 more");
    expect(bodyOf({ oneOf: [withField("a"), withField("b")] }).signature).not.toContain("more");
    // A body of alternatives without fields of its own shows no type line.
    expect(
      bodyOf({ type: "object", oneOf: [withField("a"), withField("b")] }).signature.split("\n")[1],
    ).toBe("  One of:");
  });
});

describe("signatures", () => {
  test("parameters and a body are spelled out, required ones marked", () => {
    const index = buildIndex(
      doc({
        "/a/{id}": {
          post: {
            operationId: "a",
            parameters: [
              {
                name: "id",
                in: "path",
                schema: { type: "integer" },
                description: "The <b>id</b>.",
              },
              { name: "q", in: "query", required: true, schema: { type: "string", enum: ["x"] } },
              { name: "r", in: "query" },
            ],
            requestBody: {
              required: true,
              content: {
                "application/json": { schema: { type: "array", items: { type: "string" } } },
              },
            },
          },
        },
      }),
    );
    expect(op(index, "a").signature.split("\n")).toEqual([
      "Path parameters:",
      "  id* integer — The id .",
      "Query parameters:",
      "  q* string, one of: x",
      "  r any",
      "Body (application/json, required):",
      "  array of string",
    ]);
  });
});

describe("path keys", () => {
  const kept = (paths: string[]) => {
    const index = buildIndex(
      doc({ ...Object.fromEntries(paths.map((p) => [p, { get: {} }])), "/keep": { get: {} } }),
    );
    return index.operations.map((o) => o.path).filter((p) => p !== "/keep");
  };

  test("a path key of 512 characters is read; one of 513 is not", () => {
    const fits = `/${"a".repeat(511)}`;
    expect(kept([fits, `${fits}b`])).toEqual([fits]);
  });

  test("a segment is refused for a dot or two before its first `;` only", () => {
    expect(kept(["/a/..x", "/a/.well-known", "/b/..;x", "/c/.;x"])).toEqual([
      "/a/..x",
      "/a/.well-known",
    ]);
  });

  test("a fixed query holds four name=value pairs at most", () => {
    const index = buildIndex(
      doc({
        "/a?a=1&b=2&c=3&d=4": { get: { operationId: "four" } },
        "/b?a=1&b=2&c=3&d=4&e=5": { get: { operationId: "five" } },
        "/c?x=1=2": { get: { operationId: "twice" } },
      }),
    );
    expect(ids(index)).toEqual(["four"]);
    expect(operationLine(op(index, "four"))).toBe("four  GET /a?a=1&b=2&c=3&d=4  read");
  });
});

describe("operation ids", () => {
  test("a made id is the method and path, runs of other characters one -, at most 92 long", () => {
    const index = buildIndex(
      doc({
        "/a/:b": { get: {} },
        [`/${"s".repeat(200)}`]: { get: {} },
      }),
    );
    expect(ids(index)).toEqual(["get-a-b", `get-${"s".repeat(88)}`]);
  });

  test("made ids that meet are numbered past every id taken", () => {
    const index = buildIndex(
      doc({ "/a": { get: {} }, "/a/": { get: {} }, "/a-2": { get: {} }, "/a~": { get: {} } }),
    );
    expect(ids(index)).toEqual(["get-a", "get-a-2", "get-a-2-2", "get-a-3"]);
  });
});

describe("versions", () => {
  test("a version is named in the refusal only when it is one short word", () => {
    const reads = "Vimma reads Swagger 2.0 and OpenAPI 3.0 and 3.1 descriptions only.";
    for (const swagger of [" 1.2", "1.2 "]) {
      expect(refusal(() => buildIndex({ swagger, paths: {} }))).toBe(
        `The description is not Swagger 2.0. ${reads}`,
      );
    }
    expect(refusal(() => buildIndex({ swagger: "1.2", paths: {} }))).toBe(
      `The description is Swagger 1.2. ${reads}`,
    );
    for (const openapi of [" 3.9", "3.9 ", 3]) {
      expect(refusal(() => buildIndex({ openapi, paths: {} }))).toBe(
        `The description is not OpenAPI 3. ${reads}`,
      );
    }
    expect(refusal(() => buildIndex({ openapi: "x3.0.0", paths: {} }))).toBe(
      `The description is OpenAPI x3.0.0. ${reads}`,
    );
    expect(buildIndex({ ...doc({ "/a": { get: {} } }), openapi: "3.0.10" }).openapi).toBe("3.0.10");
    expect(refusal(() => buildIndex({ openapi: "3.0.0-rc$1", paths: {} }))).toBe(
      `The description is not OpenAPI 3. ${reads}`,
    );
    // A pre-release suffix of letters, digits, `_` and `.` is read.
    expect(buildIndex({ ...doc({ "/a": { get: {} } }), openapi: "3.0.0-rc.1" }).openapi).toBe(
      "3.0.0-rc.1",
    );
  });

  test("a description of text is refused for its size, its form or its JSON, in that order", () => {
    // Exactly at the limit is read (and is no JSON); one more is too large.
    expect(refusal(() => indexDescription(" ".repeat(MAX_DESCRIPTION_CHARS)))).toBe(
      "The description is not valid JSON.",
    );
    expect(refusal(() => indexDescription(" ".repeat(MAX_DESCRIPTION_CHARS + 1)))).toBe(
      "The description is larger than 32 MiB.",
    );
    expect(refusal(() => indexDescription("  "))).toBe("The description is not valid JSON.");
    expect(refusal(() => indexDescription(""))).toBe("The description is not valid JSON.");
    expect(refusal(() => indexDescription("openapi: 3.0.0"))).toBe(
      "The description is not JSON. Vimma reads OpenAPI descriptions as JSON only; YAML is " +
        "not supported: use the service's JSON description.",
    );
  });
});

describe("tags", () => {
  test("tags are printable, without padding, each once, read from the first 50, at most 10", () => {
    const tags = (list: unknown) => only({ tags: list }).tags;
    expect(tags(["a", "a", " padded", "padded ", "b"])).toEqual(["a", "b"]);
    expect(tags([...Array.from({ length: 50 }, () => 5), "late"])).toEqual([]);
    expect(tags(Array.from({ length: 12 }, (_, i) => `t${i}`))).toHaveLength(10);
    expect(tags("a")).toEqual([]);
  });
});

describe("the index's size", () => {
  test("operations are kept while the index stays within MAX_INDEX_CHARS, the last one filling it", () => {
    // Every operation the same size: one schema, paths of one length.
    const properties = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [
        `field_${String(i).padStart(2, "0")}`,
        { type: "string", description: "d".repeat(74) },
      ]),
    );
    const paths = Object.fromEntries(
      Array.from({ length: 2100 }, (_, i) => [
        `/x${String(i).padStart(4, "0")}`,
        {
          post: {
            summary: "ssss",
            requestBody: {
              content: { "application/json": { schema: { $ref: "#/components/schemas/X" } } },
            },
          },
        },
      ]),
    );
    const index = buildIndex(doc(paths, { components: { schemas: { X: { properties } } } }));
    expect(index.truncated).toBe(true);
    const first = index.operations[0];
    if (!first) throw new Error("no operation");
    // The entry the converter measures: the operation without its id, in the same key order.
    const entry = Object.fromEntries(
      Object.entries(first).filter(([key]) => key !== "id" && key !== "declared"),
    );
    // Each operation costs its entry's JSON, room for two ids and 32; 64 KiB are kept back for
    // the rest. These operations cost 4,064 each, and 2,048 of them fill the index exactly.
    expect(JSON.stringify(entry).length + 2 * 100 + 32).toBe(4064);
    expect(MAX_INDEX_CHARS - 64 * 1024).toBe(2048 * 4064);
    expect(index.operations).toHaveLength(2048);
  });
});

describe("servers", () => {
  const BASE = "https://api.example.com/v1";
  const SPEC = "https://api.example.com/openapi.json";

  test("the description's servers are absolute or a path, read from the first 50, at most 10", () => {
    const servers = (list: unknown) =>
      buildIndex(doc({ "/a": { get: {} } }, { servers: list })).servers;
    expect(
      servers([
        { url: "https://a.example" },
        { url: "http://b.example/v1" },
        { url: "/v2" },
        { url: "//c.example" },
        { url: "ftp://d.example" },
        { url: "javascript:https://e.example" },
        { url: "https:///f" },
        { url: "https://g example" },
      ]),
    ).toEqual(["https://a.example", "http://b.example/v1", "/v2"]);
    expect(servers([...Array.from({ length: 50 }, () => ({ url: 5 })), { url: "/late" }])).toEqual(
      [],
    );
    const eleven = Array.from({ length: 11 }, (_, i) => ({ url: `https://s${i}.example` }));
    expect(servers(eleven)).toHaveLength(10);
  });

  test("templates are the absolute servers with variables, each read for its first 20 values", () => {
    const templates = (list: unknown) =>
      buildIndex(doc({ "/a": { get: {} } }, { servers: list })).templates;
    const values = [...Array.from({ length: 19 }, (_, i) => `V${i}`), 7, "a/b", "late"];
    expect(
      templates([
        { url: "https://plain.example" },
        { url: "/v{n}", variables: { n: { enum: ["1"] } } },
        { url: "https://{r}.example", variables: { r: { enum: values } } },
        { url: "https://{a}.{b}.example", variables: { a: { default: "x" } } },
        { url: "javascript:https://{j}.example" },
        { url: "http://{h}.example" },
      ]),
    ).toEqual([
      {
        url: "https://{r}.example",
        variables: { r: Array.from({ length: 19 }, (_, i) => `v${i}`) },
      },
      { url: "https://{a}.{b}.example", variables: { a: null, b: null } },
      { url: "http://{h}.example", variables: { h: null } },
    ]);
    // Eight variables are kept, nine are not; the first 50 servers are read, at most 10 kept.
    const named = (n: number) =>
      `https://${Array.from({ length: n }, (_, i) => `{v${i}}`).join(".")}.example`;
    expect(templates([{ url: named(8) }])).toHaveLength(1);
    expect(templates([{ url: named(9) }])).toEqual([]);
    expect(
      templates([
        ...Array.from({ length: 50 }, () => ({ url: "x" })),
        { url: "https://{a}.example" },
      ]),
    ).toEqual([]);
    const eleven = Array.from({ length: 11 }, (_, i) => ({ url: `https://{v}.s${i}.example` }));
    expect(templates(eleven)).toHaveLength(10);
  });

  test("an operation's servers, else its path's, kept as the description's are", () => {
    const served = (opServers: unknown, pathServers: unknown) => {
      const index = buildIndex(
        doc({ "/a": { servers: pathServers, get: { operationId: "a", servers: opServers } } }),
      );
      return op(index, "a").servers;
    };
    expect(served(undefined, [])).toBeUndefined();
    expect(served([], [{ url: "https://p.example" }])).toEqual([
      { url: "https://p.example", variables: {} },
    ]);
    expect(served([{ url: "https://o.example" }], [{ url: "https://p.example" }])).toEqual([
      { url: "https://o.example", variables: {} },
    ]);
    expect(
      served(
        [
          { url: "ftp://o.example" },
          { url: "javascript:https://o.example" },
          { url: "//o.example" },
          { url: "http://o.example" },
          { url: `https://${Array.from({ length: 9 }, (_, i) => `{v${i}}`).join(".")}` },
        ],
        undefined,
      ),
    ).toEqual([{ url: "http://o.example", variables: {} }]);
    const many = Array.from({ length: 12 }, (_, i) => ({ url: `https://s${i}.example` }));
    expect(served(many, undefined)).toHaveLength(10);
    expect(
      served(
        [...Array.from({ length: 50 }, () => ({ url: 5 })), { url: "https://late.example" }],
        undefined,
      ),
    ).toEqual([]);
  });

  /** Whether an operation served from `url` is reached by a service at `base`. */
  const reaches = (
    url: string,
    base: string,
    variables: Record<string, string[] | null> = {},
    spec = SPEC,
  ) => {
    const index = buildIndex(doc({ "/a": { get: { operationId: "a" } } }));
    const a = op(index, "a");
    const at = atBase(
      { ...index, operations: [{ ...a, servers: [{ url, variables }] }] },
      base,
      spec,
    );
    return at.outside === 0;
  };

  test("a plain server is base when origin and path match, a trailing / aside", () => {
    expect(reaches("https://api.example.com/v1//", BASE)).toBe(true);
    expect(reaches("https://API.example.com:443/v1", BASE)).toBe(true);
    expect(reaches("http://api.example.com/v1", "http://api.example.com/v1")).toBe(true);
    expect(reaches("https://api.example.com/v1?x=1", BASE)).toBe(false);
    expect(reaches("https://api.example.com/v1#x", BASE)).toBe(false);
    expect(reaches("https://other.example.com/v1", BASE)).toBe(false);
    expect(reaches("https://[x/v1", BASE)).toBe(false);
  });

  test("a server that is a path stands on the description's https or http origin, else on base's", () => {
    expect(reaches("/v1", BASE, {}, "https://docs.example/openapi.json")).toBe(false);
    expect(reaches("/v1", BASE, {}, "http://docs.example/openapi.json")).toBe(false);
    expect(reaches("/v1", "http://docs.example/v1", {}, "http://docs.example/openapi.json")).toBe(
      true,
    );
    expect(reaches("/v1", BASE, {}, "ftp://docs.example/openapi.json")).toBe(true);
    expect(reaches("/v1", BASE, {}, "apis/service.json")).toBe(true);
  });

  test("a template fits base label by label and segment by segment", () => {
    const r = { r: ["eu"] };
    expect(reaches("https://{r}.example.com", "https://eu.example.com", r)).toBe(true);
    expect(reaches("https://{r}.example.com", "https://eu.example.com/v1", r)).toBe(false);
    expect(reaches("https://{r}.example.com/v1?x=1", BASE.replace("api", "eu"), r)).toBe(false);
    expect(reaches("http://{r}.example.com", "http://eu.example.com", r)).toBe(false);
    expect(reaches("http://x/https://{r}.example.com", "https://eu.example.com", r)).toBe(false);
    expect(reaches("https://u@{r}.example.com", "https://eu.example.com", r)).toBe(false);
    expect(reaches("https://{r}.example", "https://eu.example.com", r)).toBe(false);
    expect(reaches("https://{r}.other.com", "https://eu.example.com", r)).toBe(false);
    expect(
      reaches("https://{r}{s}.example.com", "https://eu.example.com", { r: ["eu"], s: null }),
    ).toBe(false);
    // Text around a variable must be there, and the variable's value is the rest.
    expect(reaches("https://api-{r}.example.com", "https://api-eu.example.com", r)).toBe(true);
    expect(reaches("https://{r}-api.example.com", "https://eu-api.example.com", r)).toBe(true);
    expect(reaches("https://{r}-api.example.com", "https://eu-xyz.example.com", { r: null })).toBe(
      false,
    );
    expect(
      reaches("https://{Region}-API.example.com", "https://eu-api.example.com", { Region: ["eu"] }),
    ).toBe(true);
    // A path segment, each one.
    expect(
      reaches("https://api.example.com/{v}/x", "https://api.example.com/v1/y", { v: null }),
    ).toBe(false);
    expect(
      reaches("https://api.example.com/{v}/x", "https://api.example.com/v1/x", { v: null }),
    ).toBe(true);
  });

  test("a template's port is a number, or a variable with values", () => {
    const base = "https://api.example.com:8443";
    expect(reaches("https://{r}.example.com:8443", base, { r: ["api"] })).toBe(true);
    expect(reaches("https://{r}.example.com:8443", "https://api.example.com", { r: ["api"] })).toBe(
      false,
    );
    expect(reaches("https://{r}.example.com", base, { r: ["api"] })).toBe(false);
    expect(reaches("https://{r}.example.com:{port}", base, { r: ["api"], port: ["8443"] })).toBe(
      true,
    );
    // Without values, a port variable fits no port.
    expect(reaches("https://{r}.example.com:{port}", base, { r: ["api"], port: null })).toBe(false);
  });

  test("an address that is not a URL reaches nothing, and every operation is outside", () => {
    const index = buildIndex(doc({ "/a": { get: {} }, "/b": { get: {} } }));
    expect(atBase(index, "not a url", SPEC)).toEqual({ ...index, operations: [], outside: 2 });
  });

  test("outside counts within only, or all of them without one", () => {
    const index = buildIndex(
      doc({ "/a": { get: { servers: [{ url: "https://x.example" }] } }, "/b": { get: {} } }),
    );
    const at = atBase(index, BASE, SPEC);
    expect(outsideWithin(index, at, undefined)).toBe(1);
    expect(outsideWithin(index, at, ["/b"])).toBe(0);
  });
});

describe("security schemes", () => {
  test("a kind is read from its type, and an http scheme needs its scheme named", () => {
    const schemes = buildIndex(
      doc(
        { "/a": { get: {} } },
        {
          components: {
            securitySchemes: {
              a: { type: "apiKey", scheme: "bearer", in: "header", name: "X-Key" },
              b: { type: "http" },
              c: { type: "oauth2", in: "header", name: "X-Key" },
              d: { type: "http", scheme: 5, in: "query", name: "k" },
            },
          },
        },
      ),
    ).schemes;
    expect(schemes).toEqual([
      { kind: "header", name: "X-Key" },
      { kind: "other", name: "" },
      { kind: "oauth", name: "" },
      { kind: "other", name: "" },
    ]);
  });
});

describe("only", () => {
  test("an entry that does not start with / is a tag, never a path", () => {
    const index = buildIndex(doc({ "/a": { get: { tags: ["t"] } } }));
    expect(selectOperations(index, [""]).operations).toEqual([]);
    expect(selectOperations(index, ["t"]).operations).toHaveLength(1);
  });
});

describe("a find's line", () => {
  /** An operation of the index's shape, as given. */
  const operation = (over: Partial<Operation>): Operation => ({
    id: "a",
    declared: true,
    method: "POST",
    path: "/a",
    summary: "",
    tags: [],
    params: [],
    body: null,
    signature: "",
    ...over,
  });
  type Variant = NonNullable<NonNullable<Operation["body"]>["variants"]>[number];
  const variant = (label: string, over: Partial<Variant> = {}): Variant => ({
    label,
    type: "object",
    fields: [],
    moreFields: 0,
    ...over,
  });
  const body = (fields: string[], variants: Variant[], moreVariants = 0) => ({
    media: "json" as const,
    contentType: "application/json",
    required: true,
    fields: fields.map((name) => ({ name, required: false })),
    moreFields: 0,
    variants,
    moreVariants,
  });

  test("twenty query parameters are named without a count; the 21st is counted", () => {
    const query = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        name: `q${i}`,
        in: "query" as const,
        required: false,
        type: "string",
      }));
    const names = Array.from({ length: 20 }, (_, i) => `q${i}`).join(", ");
    expect(operationLine(operation({ method: "GET", params: query(20) }))).toBe(
      `a  GET /a  read  query: ${names}`,
    );
    expect(operationLine(operation({ method: "GET", params: query(21) }))).toBe(
      `a  GET /a  read  query: ${names}, +1 more`,
    );
  });

  test("alternatives are named while the body part has room, the first always", () => {
    // The body's own field takes 30 of the room; fourteen alternatives of 62 characters and one
    // of 25, each with " | " between, fill the rest exactly.
    const own = "f".repeat(30);
    const label = (n: number, c: string) => c.repeat(n - 2);
    const fill = [
      ...Array.from({ length: 14 }, (_, i) => variant(label(62, String.fromCharCode(97 + i)))),
      variant(label(25, "z")),
    ];
    const room = 1000 - "body: ; one of: ".length - own.length - 16;
    expect(fill.reduce((n, v) => n + v.label.length + 2 + 3, 0)).toBe(room);
    const texts = fill.map((v) => `[${v.label}]`);
    const line = operationLine(operation({ body: body([own], [...fill, variant("y")]) }));
    expect(line).toBe(`a  POST /a  write  body: ${own}; one of: ${texts.join(" | ")} | +1 more`);
    // A first alternative longer than the room is still named.
    const wide = Array.from({ length: 20 }, (_, i) => `${"w".repeat(60)}${i}`);
    const first = operationLine(
      operation({ body: body(wide, [variant("only"), variant("next")]) }),
    );
    expect(first).toMatch(/; one of: \[only\] \| \+1 more$/);
  });

  test("an alternative is named by its label and fields, its type, or its label alone", () => {
    const line = operationLine(
      operation({
        body: body(
          [],
          [
            variant("A", { fields: [{ name: "x", required: true }], moreFields: 2 }),
            variant("", { type: "string | integer" }),
            variant("C", { type: "array of string" }),
            variant(""),
          ],
          3,
        ),
      }),
    );
    expect(line).toBe(
      "a  POST /a  write  body: one of: [A] x*, +2 more | (string | integer) | [C] array of string | object | +3 more",
    );
  });
});

describe("finding", () => {
  const index = (ops: Record<string, unknown>) => buildIndex(doc(ops));
  const found = (i: Index, query: string) => findOperations(i, query).map((l) => l.split("  ")[0]);

  test("a word matches a token it is a stem of, three letters or more, two letters apart at most", () => {
    const i = index({
      "/x1": { get: { operationId: "listPets" } },
      "/x2": { get: { operationId: "peter" } },
      "/x3": { get: { operationId: "petters" } },
    });
    expect(found(i, "pet")).toEqual(["listPets", "peter"]);
    expect(found(i, "pe")).toEqual([]);
    expect(found(i, "pets")).toEqual(["listPets"]);
  });

  test("ranking: matched words, then where they match, then the shorter path, then order", () => {
    const i = index({
      "/one/two/three": { get: { operationId: "deep", summary: "dogs" } },
      "/abcdefghijkl": { get: { operationId: "flat", summary: "dogs" } },
      "/c": { get: { operationId: "cats", summary: "pets" } },
      "/d": { get: { operationId: "summaryOnly", summary: "cats" } },
    });
    // An id counts more than a summary.
    expect(found(i, "cats")).toEqual(["cats", "summaryOnly"]);
    // Equal scores: fewer path segments first, then the description's order.
    expect(found(i, "dogs")).toEqual(["flat", "deep"]);
    // Two words matched outrank one matched more strongly; a repeated word counts once.
    expect(found(i, "pets pets pets cats")).toEqual(["cats", "summaryOnly"]);
    expect(found(i, "dogs dogs cats")).toEqual(["cats", "flat", "summaryOnly", "deep"]);
  });

  test("operations alike in all else keep the description's order", () => {
    const i = index({
      "/a1": { get: { operationId: "one", summary: "dogs" } },
      "/a2": { get: { operationId: "two", summary: "dogs" } },
      "/a3": { get: { operationId: "three", summary: "dogs" } },
    });
    expect(found(i, "dogs")).toEqual(["one", "two", "three"]);
  });

  test("only the first ten words of a query are read", () => {
    const i = index({ "/a": { get: { operationId: "pets" } } });
    const ten = Array.from({ length: 10 }, (_, n) => `w${n}x`).join(" ");
    expect(found(i, `${ten} pets`)).toEqual([]);
    expect(found(i, `${ten.split(" ").slice(1).join(" ")} pets`)).toEqual(["pets"]);
  });

  test("only the first 200 characters of a query are read", () => {
    const i = index({ "/a": { get: { operationId: "pets" } } });
    expect(found(i, `${"x".repeat(199)} pets`)).toEqual([]);
    expect(found(i, `${"x".repeat(194)} pets`)).toEqual(["pets"]);
  });
});

describe("a path key and a path template at their edges (behaviours 11 and 78)", () => {
  test("a key longer than a path is refused, also when its path is short", () => {
    const pair = (i: number) => `${String(i).padEnd(64, "n")}=${"v".repeat(64)}`;
    const key = `/r?${[0, 1, 2, 3].map(pair).join("&")}`;
    expect(key.length).toBeGreaterThan(512);
    expect(splitPathKey(key)).toBeNull();
    expect(splitPathKey(key.slice(0, key.lastIndexOf("&")))).toMatchObject({ path: "/r" });
  });

  test("a fragment or a query at the key's start is read as one", () => {
    expect(splitPathKey("#!")).toBeNull();
    expect(splitPathKey("#x")).toEqual({ path: "", query: [] });
    expect(splitPathKey("?a=1")).toEqual({ path: "", query: [{ name: "a", value: "1" }] });
  });

  test("a path longer than 512 characters, or with a space, has no template", () => {
    expect(pathTemplate(`/${"a".repeat(511)}`)).toEqual([]);
    expect(pathTemplate(`/${"a".repeat(512)}`)).toBeNull();
    expect(pathTemplate("/a b")).toBeNull();
  });
});

test("operations found alike are listed in the description's order", () => {
  const i = buildIndex(
    doc({ "/a": { get: { operationId: "pets" } }, "/b": { get: { operationId: "pets2" } } }),
  );
  const cmp = comparatorOf<Record<string, number>>(
    () => findOperations(i, "pets"),
    hasKey("order"),
  );
  const rows = [0, 1, 2].map((order) => ({ matched: 1, score: 4, depth: 2, order }));
  expectOrderSigns(cmp, rows, rows[1]!);
});

describe("edges of the second pass", () => {
  test("an OpenAPI version given as a list is refused", () => {
    const message = refusal(() =>
      buildIndex({ ...doc({ "/a": { get: {} } }), openapi: ["3.0.3"] }),
    );
    expect(message).toBe(
      "The description is not OpenAPI 3. " +
        "Vimma reads Swagger 2.0 and OpenAPI 3.0 and 3.1 descriptions only.",
    );
  });

  test("a discriminator without a mapping labels each alternative by its own value", () => {
    const o = only(
      {
        requestBody: {
          content: {
            "application/json": {
              schema: {
                oneOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" }],
                discriminator: { propertyName: "kind" },
              },
            },
          },
        },
      },
      {
        components: {
          schemas: {
            A: { properties: { kind: { enum: ["a"] }, x: {} } },
            B: { properties: { kind: { enum: ["b"] }, y: {} } },
          },
        },
      },
    );
    expect(o.body?.variants?.map((v) => v.label)).toEqual(["kind: a", "kind: b"]);
  });

  /** atBase's count of the operation at POST /a with this one server left out. */
  const outsideWith = (url: string, base: string) =>
    atBase(buildIndex(doc({ "/a": { post: { operationId: "a", servers: [{ url }] } } })), base, "")
      .outside;

  test("a port is read only at the end of a template's authority", () => {
    // `:1` inside a label is no port: the template has two labels, the base one.
    expect(outsideWith("https://{v}:1.x", "https://foo:1/")).toBe(1);
    expect(outsideWith("https://{v}.x:1", "https://foo.x:1/")).toBe(0);
  });

  test("a label's variable stands for at least one character, and never beside a brace", () => {
    expect(outsideWith("https://api{v}.example.com", "https://api.example.com/")).toBe(1);
    expect(outsideWith("https://api{v}.example.com", "https://apix.example.com/")).toBe(0);
    // WHATWG URL lets a host hold a brace; a template's stray brace is never one it fits.
    expect(outsideWith("https://{v}}.example.com", "https://foo}.example.com/")).toBe(1);
  });

  test("without read_ops, only a GET or HEAD is a read, whatever an id says", () => {
    const fake: Operation = {
      id: "Stryker was here",
      declared: true,
      method: "POST",
      path: "/s",
      summary: "",
      tags: [],
      params: [],
      body: null,
      signature: "",
    };
    const index = { ...buildIndex(doc({ "/a": { get: {} } })), operations: [fake] };
    expect(isRead(fake)).toBe(false);
    expect(operationLine(fake)).toBe("Stryker was here  POST /s  write");
    expect(findOperations(index, "stryker")).toEqual(["Stryker was here  POST /s  write"]);
    expect(operationSignature(index, "Stryker was here")).toBe("Stryker was here  POST /s  write");
  });
});
