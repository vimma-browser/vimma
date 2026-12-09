// A recorded description compiles to the operation index of agent APIs
// (docs/specs/recorded-apis.md, behaviours 12, 20 and 22), so that vimma_api_find and
// vimma_api_call work on a recorded service as on a published one: each operation's tag is its
// id, so the file's `only` selects through selectOperations, and whether it is a read comes from
// its method or GraphQL type, never from a label in the file.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  INDEX_VERSION,
  SIGNATURE_CHARS,
  findOperations,
  isRead,
  operationLine,
  operationSignature,
  selectOperations,
  type Operation,
} from "../src/api/openapi-index.ts";
import { readDescription } from "../src/api/recorded-description.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import {
  documentOperation,
  recordedIndex,
  relabelRefusal,
  takesValue,
} from "../src/api/recorded-index.ts";
import { callShape } from "../src/api/recorded-diff.ts";

// Read as the host reads a kept description.
const read = readDescription(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
if (!("description" in read)) throw new Error(read.error);
const SHOP: RecordedDescription = read.description;

const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
const PRODUCT = byId("get-api-products-p1");
const SEARCH = byId("api:query-SearchProducts");

/** The fixture with its operations replaced by `ops`. */
const shop = (...ops: RecordedOperation[]): RecordedDescription => ({ ...SHOP, operations: ops });

/** A REST operation of the fixture's site, a read GET unless changed. */
const rest = (over: Partial<RecordedOperation>): RecordedOperation => ({ ...PRODUCT, ...over });

/** A GraphQL operation like the fixture's search, with its shape changed. */
const gql = (
  over: Partial<RecordedOperation>,
  shape: Partial<NonNullable<RecordedOperation["graphql"]>> = {},
): RecordedOperation => ({
  ...SEARCH,
  ...over,
  graphql: { ...(SEARCH.graphql as NonNullable<RecordedOperation["graphql"]>), ...shape },
});

const readOf = (op: RecordedOperation, readOps: string[] = []) => {
  const [entry] = recordedIndex(shop(op), { readOps }).operations;
  return isRead(entry!, readOps);
};

describe("recordedIndex", () => {
  test("the fixture compiles to an index of its three operations", () => {
    const index = recordedIndex(SHOP);
    expect(index).toMatchObject({
      version: INDEX_VERSION,
      openapi: "recorded",
      title: "shop.example",
      servers: ["https://shop.example"],
      templates: [],
      schemes: [],
      dropped: 0,
      truncated: false,
    });
    // In the description's order, which is by id.
    expect(index.operations.map((o) => o.id)).toEqual([
      "api:query-SearchProducts",
      "get-api-products-p1",
      "post-api-basket-items",
    ]);
    const [search, product, basket] = index.operations;
    expect(product).toMatchObject({
      id: "get-api-products-p1",
      declared: true,
      method: "GET",
      path: "/api/products/{p1}",
      summary: "",
      tags: ["get-api-products-p1"],
      params: [
        { name: "p1", in: "path", required: true, type: "string" },
        { name: "lang", in: "query", required: false, type: "string" },
      ],
      body: null,
      servers: [{ url: "https://shop.example", variables: {} }],
      recorded: {
        host: "shop.example",
        from: "shop.example",
        read: true,
        callable: true,
        status: 200,
        replyTop: "object",
        replyAlways: ["id", "name", "price"],
        bodyFields: [],
        derived: [],
      },
    });
    expect(basket).toMatchObject({
      method: "POST",
      body: {
        media: "json",
        contentType: "application/json",
        required: false,
        fields: [
          { name: "productId", required: false },
          { name: "quantity", required: false },
        ],
        moreFields: 0,
      },
      recorded: {
        read: false,
        bodyFields: ["productId", "quantity"],
        // Seen twice: drift counts no field missing (recorded-drift.ts FIELDS_SEEN).
        replyAlways: ["items", "total"],
        seen: 2,
        derived: [{ header: "X-CSRF-Token", from: { cookie: "csrf" } }],
      },
    });
    // A GraphQL operation's body is its variables; its own host is the operation's server.
    expect(search).toMatchObject({
      method: "POST",
      path: "/graphql",
      params: [],
      body: {
        media: "json",
        fields: [
          { name: "first", required: false },
          { name: "term", required: false },
        ],
      },
      servers: [{ url: "https://api.shop.example", variables: {} }],
      recorded: {
        host: "api.shop.example",
        read: true,
        bodyFields: ["first", "term"],
        graphql: { name: "SearchProducts", type: "query", transport: "post" },
      },
    });
  });

  test("the index is plain data and holds no reference into the description", () => {
    const description = structuredClone(SHOP);
    const index = recordedIndex(description);
    expect(structuredClone(index)).toEqual(index);
    expect(JSON.parse(JSON.stringify(index))).toEqual(index);
    (description.operations[2] as RecordedOperation).derived.push({
      header: "X-Other",
      from: { cookie: "other" },
    });
    expect(index.operations[2]?.recorded?.derived).toHaveLength(1);
  });

  test("each entry's shape is the diff's callShape, with that of each read its derived values come from", () => {
    const WRITE = byId("post-api-basket-items");
    const fromRead = rest({
      ...WRITE,
      derived: [{ header: "X-CSRF-Token", from: { operation: PRODUCT.id, field: "id" } }],
    });
    const shapeOf = (d: RecordedDescription, id: string) =>
      recordedIndex(d).operations.find((o) => o.id === id)?.recorded?.shape;
    const base = shop(PRODUCT, fromRead);
    expect(typeof shapeOf(base, WRITE.id)).toBe("string");
    expect(shapeOf(base, WRITE.id)).toBe(JSON.stringify([callShape(fromRead), callShape(PRODUCT)]));
    expect(shapeOf(shop(PRODUCT), PRODUCT.id)).toBe(JSON.stringify([callShape(PRODUCT)]));
    // The same operation, recorded again unchanged, has the same shape.
    expect(shapeOf(structuredClone(base), WRITE.id)).toBe(shapeOf(base, WRITE.id));
    // Its own change, and a change of the read its derived value comes from, each move it.
    expect(shapeOf(shop(PRODUCT, { ...fromRead, path: "/api/basket/lines" }), WRITE.id)).not.toBe(
      shapeOf(base, WRITE.id),
    );
    expect(
      shapeOf(shop({ ...PRODUCT, reply: { ...PRODUCT.reply, sku: "string" } }, fromRead), WRITE.id),
    ).not.toBe(shapeOf(base, WRITE.id));
    // Two reads in either order give the same text; a source the description lacks is named.
    const SECOND = rest({ ...PRODUCT, id: "get-api-other-p1", path: "/api/other/{p1}" });
    const two = (order: [string, string]) =>
      rest({
        ...WRITE,
        derived: order.map((operation) => ({
          header: `X-${operation}`,
          from: { operation, field: "id" },
        })),
      });
    expect(shapeOf(shop(PRODUCT, SECOND, two([PRODUCT.id, SECOND.id])), WRITE.id)).toBe(
      shapeOf(shop(PRODUCT, SECOND, two([SECOND.id, PRODUCT.id])), WRITE.id),
    );
    expect(shapeOf(shop(two([PRODUCT.id, SECOND.id])), WRITE.id)).toBe(
      JSON.stringify([
        callShape(two([PRODUCT.id, SECOND.id])),
        'missing "get-api-other-p1"',
        'missing "get-api-products-p1"',
      ]),
    );
    // A read it does not come from changes nothing.
    expect(shapeOf(shop(PRODUCT, fromRead, SEARCH), WRITE.id)).toBe(shapeOf(base, WRITE.id));
    expect(
      shapeOf(
        shop(PRODUCT, fromRead, { ...SEARCH, reply: { ...SEARCH.reply, more: "boolean" } }),
        WRITE.id,
      ),
    ).toBe(shapeOf(base, WRITE.id));
  });

  test("the file's only selects by id through selectOperations", () => {
    const index = recordedIndex(SHOP);
    const one = selectOperations(index, ["get-api-products-p1"]);
    expect(one.operations.map((o) => o.id)).toEqual(["get-api-products-p1"]);
    expect(
      selectOperations(index, ["api:query-SearchProducts", "nothing"]).operations,
    ).toHaveLength(1);
  });

  describe("reads and writes (behaviour 12)", () => {
    test.each([
      ["GET", true],
      ["HEAD", true],
      ["POST", false],
      ["PUT", false],
      ["PATCH", false],
      ["DELETE", false],
      ["OPTIONS", false],
    ])("a REST %s is a read: %s", (method, read) => {
      expect(readOf(rest({ method, read }))).toBe(read);
    });

    test("a GraphQL query is a read, by POST or by GET", () => {
      expect(readOf(gql({}))).toBe(true);
      expect(readOf(gql({ method: "GET" }, { transport: "get" }))).toBe(true);
    });

    test("a mutation or a subscription is a write, also when sent by GET", () => {
      expect(
        readOf(gql({ method: "GET", read: true }, { type: "mutation", transport: "get" })),
      ).toBe(false);
      expect(readOf(gql({ read: true }, { type: "mutation" }))).toBe(false);
      expect(readOf(gql({ read: true }, { type: "subscription" }))).toBe(false);
    });

    test("a GraphQL operation of unknown type is a write", () => {
      expect(readOf(gql({ read: true }, { type: "unknown" }))).toBe(false);
    });

    test("an operation of unknown type sent only by GET is a read, and one sent by POST is never one, also under read_ops", () => {
      const byGet = { method: "GET" } as const;
      const hashGet = { type: "unknown", transport: "get", document: null } as const;
      expect(readOf(gql({ ...byGet, read: true }, hashGet))).toBe(true);
      // The recording saw it by POST too, or saw a document: a write nobody labels.
      expect(readOf(gql({ ...byGet, id: "x", read: false }, hashGet), ["x"])).toBe(false);
      expect(readOf(gql({ id: "x", read: true }, { type: "unknown" }), ["x"])).toBe(false);
      expect(readOf(gql({ id: "x", read: false }, { type: "unknown" }), ["x"])).toBe(false);
      const [op] = recordedIndex(shop(gql({ ...byGet, read: true }, hashGet))).operations;
      expect(operationLine(op!)).not.toContain("  write");
    });

    test("a description's read flag never makes a write a read", () => {
      expect(readOf(rest({ method: "POST", read: true }))).toBe(false);
    });

    test("a description that calls a GET a write keeps it a write", () => {
      expect(readOf(rest({ method: "GET", read: false }))).toBe(false);
    });

    test("read_ops relabels a POST as a read", () => {
      const post = rest({ id: "post-api-search", method: "POST", read: false });
      expect(readOf(post, ["post-api-search"])).toBe(true);
      expect(readOf(post, ["other"])).toBe(false);
    });

    test("read_ops never relabels a hash-only GraphQL operation of unknown type", () => {
      const unknown = gql({ id: "graphql-Search", read: false }, { type: "unknown" });
      expect(readOf(unknown, ["graphql-Search"])).toBe(false);
      const [op] = recordedIndex(shop(unknown), { readOps: ["graphql-Search"] }).operations;
      expect(operationLine(op!)).toContain("  write");
    });

    test("read_ops never relabels a DELETE, PUT, PATCH, mutation or subscription", () => {
      for (const method of ["DELETE", "PUT", "PATCH"]) {
        expect(readOf(rest({ id: "x", method, read: false }), ["x"])).toBe(false);
      }
      for (const type of ["mutation", "subscription"] as const) {
        expect(readOf(gql({ id: "x", read: false }, { type }), ["x"])).toBe(false);
      }
    });

    test("read_ops never relabels a basket under checkout, whatever its method", () => {
      for (const method of ["POST", "GET"]) {
        const basket = rest({ id: "x", method, read: false, path: "/checkout/cart/add" });
        expect(readOf(basket, ["x"]), method).toBe(false);
      }
      // Nor does a description's read flag, which a hand edit could set.
      expect(readOf(rest({ method: "GET", read: true, path: "/checkout/cart/items" }))).toBe(false);
      expect(readOf(rest({ id: "x", method: "POST", path: "/api/cart/add" }), ["x"])).toBe(true);
    });

    test("isRead takes the recorded answer over the method and read_ops", () => {
      const [op] = recordedIndex(shop(rest({ id: "x", method: "POST", read: false }))).operations;
      // The relabel is applied when the index is made, not by a later read_ops.
      expect(isRead(op!, ["x"])).toBe(false);
      expect(operationLine(op!)).toContain("  write");
    });
  });

  test("an operation that is not callable stays in the index, marked so", () => {
    const op = rest({ id: "post-api-upload", method: "POST", read: false, callable: false });
    const [entry] = recordedIndex(shop(op)).operations;
    expect(entry?.recorded?.callable).toBe(false);
  });

  test("a body of another type is listed as one Vimma does not send", () => {
    const op = rest({
      id: "post-api-upload",
      method: "POST",
      read: false,
      callable: false,
      body: { type: "other", contentType: "multipart/form-data" },
    });
    const [entry] = recordedIndex(shop(op)).operations;
    expect(entry?.body).toEqual({
      media: "other",
      contentType: "multipart/form-data",
      required: true,
      fields: [],
      moreFields: 0,
    });
    expect(operationLine(entry!)).toContain("body: multipart/form-data, not supported");
  });

  test("find lists recorded operations as a published service's", () => {
    const index = recordedIndex(SHOP);
    expect(findOperations(index, "basket")).toEqual([
      "post-api-basket-items  POST /api/basket/items  write  body: productId, quantity",
    ]);
    expect(findOperations(index, "search products")[0]).toBe(
      "api:query-SearchProducts  POST /graphql  read  body: first, term",
    );
  });

  test("the signature shows parameters, the body and the reply's fields with their types", () => {
    const index = recordedIndex(SHOP);
    expect(operationSignature(index, "get-api-products-p1")).toBe(
      [
        "get-api-products-p1  GET /api/products/{p1}  read",
        "Path parameters:",
        "  p1* string",
        "Query parameters:",
        "  lang string",
        "Reply (200, object):",
        "  id number",
        "  name string",
        "  price object",
        "    amount number",
        "    currency string",
      ].join("\n"),
    );
    expect(operationSignature(index, "post-api-basket-items")).toBe(
      [
        "post-api-basket-items  POST /api/basket/items  write",
        "Body (application/json):",
        "  productId number",
        "  quantity number",
        "Reply (200, object):",
        "  items array",
        "    productId number",
        "    quantity number",
        "  total number",
      ].join("\n"),
    );
    expect(operationSignature(index, "api:query-SearchProducts")).toBe(
      [
        "api:query-SearchProducts  POST /graphql  read",
        "GraphQL query SearchProducts",
        "Variables (the body):",
        "  first number",
        "  term string",
        "Reply (200, object):",
        "  data object",
        "    search object",
        "      items array",
        "      total number",
      ].join("\n"),
    );
  });

  // Decision 74: a paging name every recorded request sent is required, in the row and the
  // signature, so that the agent's first call sends it.
  test("a paging name every request sent is required, with why, and never a value", () => {
    const op = rest({
      id: "get-api-search",
      path: "/api/search",
      query: ["limit", "offset", "q"],
      paging: ["offset"],
    });
    const index = recordedIndex(shop(op));
    expect(index.operations[0]!.params).toEqual([
      { name: "limit", in: "query", required: false, type: "string" },
      { name: "offset", in: "query", required: true, type: "string" },
      { name: "q", in: "query", required: false, type: "string" },
    ]);
    expect(operationLine(index.operations[0]!)).toBe(
      "get-api-search  GET /api/search  read  query: limit, offset*, q",
    );
    expect(operationSignature(index, "get-api-search")).toContain(
      "Query parameters:\n  limit string\n" +
        "  offset* string (the site's pages sent it with every request)\n  q string\n",
    );
  });

  test("a list of plain values reads as its type, and a reply that is a list says so", () => {
    const op = rest({
      replyTop: "array",
      reply: {},
      body: { type: "json", fields: { tags: ["string"], ids: [["number"]] } },
      method: "POST",
      read: false,
    });
    const index = recordedIndex(shop(op));
    const signature = operationSignature(index, op.id) ?? "";
    expect(signature).toContain("\n  tags array of string\n  ids array of array\n");
    expect(signature).toMatch(/\nReply \(200, array\)$/);
  });

  test("a list body's signature says it is an array of objects, and the index marks it", () => {
    const op = rest({
      id: "patch-api-basket-p1",
      method: "PATCH",
      path: "/api/basket/{p1}",
      read: false,
      body: { type: "json", list: true, fields: { productId: "string", amount: "number" } },
    });
    const index = recordedIndex(shop(op));
    const signature = operationSignature(index, op.id) ?? "";
    expect(signature).toContain(
      "\nBody (application/json, an array of objects with these fields):\n" +
        "  productId string\n  amount number\n",
    );
    const entry = index.operations.find((o) => o.id === op.id);
    expect(entry?.body).toMatchObject({ media: "json", list: true });
    expect(entry?.recorded?.bodyFields).toEqual(["productId", "amount"]);
    // An object body's entry carries no mark.
    expect(recordedIndex(SHOP).operations.some((o) => o.body?.list)).toBe(false);
  });

  test("a signature stays within SIGNATURE_CHARS", () => {
    const reply: Record<string, string> = {};
    for (let i = 0; i < 64; i++) reply[`field_${"x".repeat(50)}_${i}`] = "string|null";
    const ops = Array.from({ length: 3 }, (_, i) =>
      rest({
        id: `get-${i}`,
        reply,
        body: null,
        query: Object.keys(reply).map((k) => k.slice(0, 60)),
      }),
    );
    const index = recordedIndex(shop(...ops));
    for (const op of index.operations) {
      expect(op.signature.length).toBeLessThanOrEqual(SIGNATURE_CHARS);
      expect((operationSignature(index, op.id) ?? "").length).toBeLessThanOrEqual(SIGNATURE_CHARS);
    }
  });

  test("dropped carries over from the description", () => {
    expect(recordedIndex({ ...SHOP, dropped: 7 }).dropped).toBe(7);
  });
});

describe("documentOperation", () => {
  test.each([
    ["query Search($t: String) { search(term: $t) { total } }", { type: "query", name: "Search" }],
    ["{ search { total } }", { type: "query", name: null }],
    ["mutation Add { add(id: 1) { id } }", { type: "mutation", name: "Add" }],
    ["query Q($f: In = {a: 1}) { ...F }\nfragment F on Query { x }", { type: "query", name: "Q" }],
    ["# a comment { mutation }\nquery Q { x }", { type: "query", name: "Q" }],
  ])("%j defines one operation", (document, expected) => {
    expect(documentOperation(document)).toEqual(expected);
  });

  test.each([
    "query A { x } mutation B { y }",
    "query A { x } { y }",
    'query A { x(s: "}") }',
    "query A { x",
    "query A { x } }",
    "fragment F on Query { x }",
    "subscriptionX A { x }",
    "query SearchProducts mutation Del { x }",
    "query A { x } fragment F mutation B { y }",
    "",
  ])("%j is refused", (document) => {
    expect(documentOperation(document)).toBeNull();
  });
});

// recorded-apis behaviour 59: `:api` marks a kept value that no operation's shape takes.
describe("takesValue", () => {
  const op = (over: Partial<RecordedOperation>): RecordedOperation =>
    ({ ...(SHOP.operations[0] as RecordedOperation), ...over }) as RecordedOperation;
  const d = (...ops: RecordedOperation[]) => ({ ...SHOP, operations: ops });

  test("a header by its name in any case, a default by a query, body or variable name", () => {
    const shop = d(
      op({ headers: ["X-Shop-Build"], query: ["storeId"], body: null }),
      op({ id: "b", query: [], body: { type: "json", fields: { companyId: "number" } } }),
      op({
        id: "c",
        query: [],
        body: null,
        kind: "graphql",
        graphql: {
          name: "S",
          type: "query",
          variables: { term: "string" },
          hash: null,
          document: "q",
          transport: "post",
        },
      }),
    );
    expect(takesValue(shop, "x-shop-build", true)).toBe(true);
    expect(takesValue(shop, "storeId", true)).toBe(false);
    expect(takesValue(shop, "storeId", false)).toBe(true);
    expect(takesValue(shop, "storeid", false)).toBe(false);
    expect(takesValue(shop, "companyId", false)).toBe(true);
    expect(takesValue(shop, "term", false)).toBe(true);
    expect(takesValue(shop, "X-Shop-Build", false)).toBe(false);
    // An inherited name is no field.
    expect(takesValue(shop, "toString", false)).toBe(false);
  });
});

// Behaviour 63: a derived parameter is optional, and its line names its source and no value.
describe("a derived parameter in the index", () => {
  const CART = rest({
    id: "get-api-cart",
    path: "/api/cart",
    query: [],
    reply: { cartId: "string" },
  });
  const LINES = rest({
    id: "post-api-carts-p1-lines",
    read: false,
    method: "POST",
    path: "/api/carts/{p1}/lines",
    query: ["store"],
    body: { type: "form", fields: { form_key: "string", product: "string" } },
    derivedParams: [
      { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ],
  });
  const entry = () =>
    recordedIndex(shop(CART, LINES), { defaults: ["store"] }).operations.find(
      (o) => o.id === LINES.id,
    ) as Operation;

  test("a derived path parameter's line has no star, as the agent may leave it out", () => {
    expect(entry().signature).not.toContain("p1*");
    expect(entry().signature).toMatch(/^ {2}p1 string /m);
  });

  test("each line says Vimma fetches it when left out, from where, never a value", () => {
    const signature = entry().signature;
    expect(signature).toContain(
      "p1 string (Vimma fetches it from field cartId of get-api-cart when left out)",
    );
    // The derived note wins over a kept default's of the same name.
    expect(signature).toContain(
      "store string (Vimma fetches it from cookie shop_store when left out)",
    );
    expect(signature).toContain(
      "form_key string (Vimma fetches it from cookie shop_form when left out)",
    );
    expect(signature).not.toContain("recorded value");
  });

  test("the call keeps its derived parameters, and its shape holds their source's", () => {
    const e = entry();
    expect(e.recorded?.derivedParams).toEqual(LINES.derivedParams);
    const without = recordedIndex(
      shop(CART, { ...LINES, derivedParams: undefined }),
    ).operations.find((o) => o.id === LINES.id) as Operation;
    expect(JSON.parse(e.recorded?.shape ?? "[]")).toContain(callShape(CART));
    expect(JSON.parse(without.recorded?.shape ?? "[]")).not.toContain(callShape(CART));
  });
});

describe("each kind of operation as its entry and signature say it", () => {
  const entry = (op: RecordedOperation) => recordedIndex(shop(op)).operations[0]!;
  const POST: Partial<RecordedOperation> = {
    method: "POST",
    path: "/api/x",
    read: false,
    reply: {},
    query: [],
  };

  test("a body Vimma does not send names its type as printable ASCII, and holds no field", () => {
    const e = entry(rest({ ...POST, body: { type: "other", contentType: "a/\u00e9\n" } }));
    expect(e.body?.contentType).toBe("a/??");
    expect(e.recorded?.bodyFields).toEqual([]);
    const long = { type: "other", contentType: `a/${"b".repeat(200)}` } as const;
    expect(entry(rest({ ...POST, body: long })).body?.contentType).toHaveLength(100);
    expect(e.signature).toBe("Body: a/??, not supported\nReply (200, object)");
  });

  test("a JSON body sent as text/plain, and a form's fields, as the signature names them", () => {
    const body = { type: "json", fields: { a: "string" }, contentType: "text/plain" } as const;
    expect(entry(rest({ ...POST, body })).signature).toContain("Body (JSON sent as text/plain):");
    const form = { type: "form", fields: { a: "string" } } as const;
    expect(entry(rest({ ...POST, body: form })).signature).toBe(
      "Body (a form, each value a string, a number or a boolean):\n  a string\nReply (200, object)",
    );
  });

  test("a GraphQL operation: JSON variables, no query parameter, and no empty Variables line", () => {
    const e = entry(gql({ query: ["extensions"] }, { variables: {} }));
    expect(e.body?.contentType).toBe("application/json");
    expect(e.params).toEqual([]);
    expect(e.signature).not.toContain("Variables");
    const op = gql({});
    expect(entry(op).recorded?.graphql?.variables).toEqual(op.graphql?.variables);
  });

  test("what an operation does not hold stays out of its call", () => {
    const recorded = entry(rest({ reply: { tags: [] as never } })).recorded!;
    for (const key of ["accept", "contentType", "derivedParams"])
      expect(recorded).not.toHaveProperty(key);
    expect(entry(rest({ reply: { tags: [] as never } })).signature).toContain("  tags array");
  });

  test("a GraphQL operation with no shape cannot be labelled, and says why", () => {
    expect(relabelRefusal({ ...SEARCH, graphql: undefined, read: false })).toBe(
      "Vimma cannot send it as recorded, so it stays a write",
    );
  });

  test("an operation head is one name at most, and a fragment's ends at its type", () => {
    expect(documentOperation("query { a }")).toEqual({ type: "query", name: null });
    expect(documentOperation("fragment F on T x { a } query Q { a }")).toBeNull();
  });
});
