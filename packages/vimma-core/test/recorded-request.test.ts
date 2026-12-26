// The request of a recorded operation (docs/specs/recorded-apis.md, behaviour 23; security RA9):
// it carries the user's session on the site, so it is built only from the recorded host and path
// template, the declared query parameters and the recorded body fields, and goes only to an
// https address on one of the site's own hosts, whatever the agent passes and whatever a
// tampered index says.
import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { addressForAgent, ApiRequestError } from "../src/api/api-request.ts";
import type { ApiIndex, Operation } from "../src/api/openapi-index.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { recordedIndex } from "../src/api/recorded-index.ts";
import { callResult } from "../src/api/api-agent.ts";
import { buildRecordedRequest, pendingRefusal } from "../src/api/recorded-request.ts";
import { EXCLUDE_WORDS, readsAsPaying } from "../src/api/recorded-shape.ts";
import { PAY_PHRASES } from "../src/agent/agent-checkpoint.ts";

const SHOP: RecordedDescription = JSON.parse(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
const PRODUCT = byId("get-api-products-p1");
const SEARCH = byId("api:query-SearchProducts");
const INDEX = recordedIndex(SHOP);

const SERVICE = {
  name: "shop",
  site: "shop.example",
  only: undefined as string[] | undefined,
  write: true as boolean | undefined,
};

const build = (
  operation: unknown,
  input: { args?: unknown; body?: unknown; fetched?: ReadonlyMap<string, string> } = {},
  service: Partial<typeof SERVICE> = {},
  index: ApiIndex = INDEX,
) =>
  buildRecordedRequest(
    // Every operation of the index approved, unless the test says otherwise.
    { ...SERVICE, only: index.operations.map((o) => o.id), ...service } as {
      name: string;
      site: string;
      only: string[];
      write: boolean;
    },
    index,
    operation,
    input,
  );

/** The message of the ApiRequestError `fn` throws; fails when it throws nothing or else. */
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ApiRequestError);
    return (e as Error).message;
  }
  throw new Error("expected an ApiRequestError");
};

/** The fixture's index with one operation's entry changed, as a tampered index would hold it. */
const tampered = (id: string, change: (op: Operation) => Operation): ApiIndex => ({
  ...INDEX,
  operations: INDEX.operations.map((o) => (o.id === id ? change(structuredClone(o)) : o)),
});

/** An index of the fixture with `ops` in place of its operations. */
const indexOf = (...ops: RecordedOperation[]) => recordedIndex({ ...SHOP, operations: ops });

const gql = (
  over: Partial<RecordedOperation>,
  shape: Partial<NonNullable<RecordedOperation["graphql"]>> = {},
): RecordedOperation => ({
  ...SEARCH,
  ...over,
  graphql: { ...(SEARCH.graphql as NonNullable<RecordedOperation["graphql"]>), ...shape },
});

describe("buildRecordedRequest: REST", () => {
  test("a read goes to the recorded host and path with the declared query", () => {
    const req = build("get-api-products-p1", { args: { p1: 42, lang: "fi" } });
    expect(req).toEqual({
      service: "shop",
      operation: "get-api-products-p1",
      method: "GET",
      url: "https://shop.example/api/products/42?lang=fi",
      read: true,
      contentType: null,
      body: null,
      recorded: { site: "shop.example", from: "shop.example", derived: [], agentArgs: true },
    });
    expect(Object.isFrozen(req)).toBe(true);
    expect(Object.isFrozen(req.recorded)).toBe(true);
    expect(Object.isFrozen(req.recorded?.derived)).toBe(true);
  });

  test("a write sends a JSON body of recorded fields and carries its derived values", () => {
    const req = build("post-api-basket-items", { body: { productId: 7, quantity: 2 } });
    expect(req).toMatchObject({
      method: "POST",
      url: "https://shop.example/api/basket/items",
      read: false,
      contentType: "application/json",
      body: '{"productId":7,"quantity":2}',
      recorded: {
        site: "shop.example",
        from: "shop.example",
        derived: [{ header: "X-CSRF-Token", from: { cookie: "csrf" } }],
      },
    });
  });

  test("a path argument is one encoded segment", () => {
    expect(build("get-api-products-p1", { args: { p1: "a/b?c#d" } }).url).toBe(
      "https://shop.example/api/products/a%2Fb%3Fc%23d",
    );
    expect(build("get-api-products-p1", { args: { p1: "//evil.example/x" } }).url).toBe(
      "https://shop.example/api/products/%2F%2Fevil.example%2Fx",
    );
  });

  test.each([".", "..", "%2e%2e", "..;", "a/../b", ""])("a path argument %j is refused", (p1) => {
    expect(refusal(() => build("get-api-products-p1", { args: { p1 } }))).toMatch(/p1/);
  });

  test("an argument the shape does not hold is refused", () => {
    expect(
      refusal(() => build("get-api-products-p1", { args: { p1: 1, callback: "x" } })),
    ).toContain('"callback" is not a parameter of get-api-products-p1');
  });

  test("a body key outside the recorded fields is refused before anything is built", () => {
    expect(
      refusal(() =>
        build("post-api-basket-items", { body: { productId: 7, quantity: 1, price: 0 } }),
      ),
    ).toContain("price");
  });

  test("a write is refused while the service is for reads only", () => {
    expect(
      refusal(() => build("post-api-basket-items", { body: { productId: 7 } }, { write: false })),
    ).toContain("reads only");
    // A read still goes.
    expect(build("get-api-products-p1", { args: { p1: 1 } }, { write: false }).read).toBe(true);
  });

  test("an operation outside only is refused", () => {
    expect(
      refusal(() =>
        build("post-api-basket-items", { body: {} }, { only: ["get-api-products-p1"] }),
      ),
    ).toContain('shop has no operation "post-api-basket-items"');
    expect(refusal(() => build("nothing"))).toContain('shop has no operation "nothing"');
    expect(refusal(() => build(42))).toContain('shop has no operation ""');
  });

  test("an operation that is not callable is refused", () => {
    const index = indexOf({ ...PRODUCT, callable: false });
    expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, {}, index))).toContain(
      "cannot be called",
    );
  });

  test("an entry of an index that is not a recorded one is refused", () => {
    const index = tampered("get-api-products-p1", (op) => {
      delete op.recorded;
      return op;
    });
    expect(refusal(() => build("get-api-products-p1", { args: { p1: 1 } }, {}, index))).toContain(
      "not usable",
    );
  });
});

describe("buildRecordedRequest: a kept Accept (behaviour 56)", () => {
  test("the request carries the operation's media type for the call to send", () => {
    const accept = "application/x.shop+json;version=2";
    const index = indexOf({ ...PRODUCT, accept });
    expect(build(PRODUCT.id, { args: { p1: "17" } }, {}, index).recorded?.accept).toBe(accept);
    expect(build(PRODUCT.id, { args: { p1: "17" } }).recorded).not.toHaveProperty("accept");
  });

  test("an index entry whose media type breaks the rule is not used", () => {
    for (const accept of ['application/json;a="b"', "application/json;token=x", 7]) {
      const index = tampered(PRODUCT.id, (op) => ({
        ...op,
        recorded: { ...(op.recorded as object), accept } as Operation["recorded"],
      }));
      expect(refusal(() => build(PRODUCT.id, { args: { p1: "17" } }, {}, index))).toContain(
        "is not usable; nothing was sent",
      );
    }
  });
});

describe("buildRecordedRequest: a kept Content-Type (behaviour 56)", () => {
  const BASKET = byId("post-api-basket-items");
  const op = (over: Partial<RecordedOperation>): RecordedOperation => ({
    ...BASKET,
    id: "op",
    derived: [],
    headers: [],
    ...over,
  });
  const fields = { product: "number" as const };

  test("a body is sent under the type its page sent it with", () => {
    const vendor = "application/vnd.shop.list+json;version=1";
    const json = build(
      "op",
      { body: { product: 3 } },
      {},
      indexOf(op({ contentType: vendor, body: { type: "json", fields } })),
    );
    expect([json.contentType, json.body, json.recorded?.contentType]).toEqual([
      vendor,
      '{"product":3}',
      vendor,
    ]);
    const text = build(
      "op",
      { body: { product: 3 } },
      {},
      indexOf(
        op({
          contentType: "text/plain",
          body: { type: "json", contentType: "text/plain", fields },
        }),
      ),
    );
    expect(text.contentType).toBe("text/plain");
    const formType = "application/x-www-form-urlencoded;charset=UTF-8";
    const form = build(
      "op",
      { body: { product: "3" } },
      {},
      indexOf(op({ contentType: formType, body: { type: "form", fields: { product: "string" } } })),
    );
    expect([form.contentType, form.body]).toEqual([formType, "product=3"]);
    const graphql = build(
      SEARCH.id,
      { body: { term: "oat" } },
      {},
      indexOf({ ...SEARCH, contentType: "application/json;charset=utf-8" }),
    );
    expect(graphql.contentType).toBe("application/json;charset=utf-8");
  });

  test("without one, Vimma's own type, and the request names none", () => {
    const req = build(
      "op",
      { body: { product: 3 } },
      {},
      indexOf(op({ body: { type: "json", fields } })),
    );
    expect(req.contentType).toBe("application/json");
    expect(req.recorded).not.toHaveProperty("contentType");
  });

  test("an index entry whose Content-Type breaks the rule or names another format is not used", () => {
    const index = indexOf(op({ body: { type: "json", fields } }));
    for (const contentType of [
      'application/json;a="b"',
      "application/json;token=x",
      "application/json,text/plain",
      "multipart/form-data;boundary=x",
      "multipart/form-data+json",
      "application/json;charset=utf-7",
      "application/json;v=1;v=2",
      "application/json;charset*=utf-7",
      "application/x-www-form-urlencoded",
      "text/plain",
      7,
    ]) {
      const changed: ApiIndex = {
        ...index,
        operations: index.operations.map((o) => ({
          ...o,
          recorded: { ...(o.recorded as object), contentType } as Operation["recorded"],
        })),
      };
      expect(
        refusal(() => build("op", { body: { product: 3 } }, {}, changed)),
        String(contentType),
      ).toContain("is not usable; nothing was sent");
    }
    // A read without a body has no type to send it with.
    const read = tampered(PRODUCT.id, (o) => ({
      ...o,
      recorded: {
        ...(o.recorded as object),
        contentType: "application/json",
      } as Operation["recorded"],
    }));
    expect(refusal(() => build(PRODUCT.id, { args: { p1: "17" } }, {}, read))).toContain(
      "is not usable; nothing was sent",
    );
  });
});

// Behaviour 23: a body is sent in the shape the page's script sent it, no other.
describe("buildRecordedRequest: body shapes as recorded", () => {
  const BASKET = byId("post-api-basket-items");
  const withBody = (body: RecordedOperation["body"]) =>
    indexOf({ ...BASKET, id: "op", derived: [], headers: [], body });

  test("JSON recorded as text/plain is sent as text/plain", () => {
    const index = withBody({ type: "json", contentType: "text/plain", fields: { sku: "string" } });
    const req = build("op", { body: { sku: "x1" } }, {}, index);
    expect([req.contentType, req.body]).toEqual(["text/plain;charset=UTF-8", '{"sku":"x1"}']);
  });

  test("a form body is sent form-encoded, each value plain", () => {
    const index = withBody({ type: "form", fields: { product: "string", qty: "string" } });
    const req = build("op", { body: { product: "78163", qty: 2 } }, {}, index);
    expect([req.contentType, req.body]).toEqual([
      "application/x-www-form-urlencoded",
      "product=78163&qty=2",
    ]);
    // A nested value would send a name the page never sent (`qty[a]`).
    for (const qty of [{ a: 1 }, [1], null]) {
      expect(refusal(() => build("op", { body: { qty } }, {}, index))).toBe(
        "body.qty is a string, a number or a boolean in a form",
      );
    }
  });

  test("a list body is sent as a list of objects whose names are among its elements' (decision 53)", () => {
    const fields = { productId: "string", amount: "number" } as const;
    const index = withBody({ type: "json", list: true, fields });
    const lines = [{ productId: "6410405082657", amount: 2 }, { productId: "1" }];
    const req = build("op", { body: lines }, {}, index);
    expect([req.contentType, req.body]).toEqual(["application/json", JSON.stringify(lines)]);
    const plain = withBody({ type: "json", list: true, contentType: "text/plain", fields });
    expect(build("op", { body: lines }, {}, plain).contentType).toBe("text/plain;charset=UTF-8");
    expect(
      refusal(() => build("op", { body: [{ productId: "1" }, { price: 0 }] }, {}, index)),
    ).toMatch(/^body\[1\]\.price is not a field Vimma recorded for op; its fields, as recorded:\n/);
    const shape = "body is a list of 1 to 32 objects for op, as the site's page sends it";
    const many = Array.from({ length: 33 }, () => ({ amount: 1 }));
    for (const body of [{ productId: "1" }, [], [{ amount: 1 }, 2], [[{ amount: 1 }]], many]) {
      expect(
        refusal(() => build("op", { body }, {}, index)),
        JSON.stringify(body),
      ).toBe(shape);
    }
    expect(build("op", { body: many.slice(1) }, {}, index).body).toBe(
      JSON.stringify(many.slice(1)),
    );
    // A list's elements are the agent's values (decision 58), and it leaves nothing pending.
    expect(req.recorded?.agentArgs).toBe(true);
    expect(req.recorded).not.toHaveProperty("pending");
  });

  test("an unknown field names the first 20 recorded ones and counts the rest", () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`);
    const unknown = (n: number) =>
      refusal(() =>
        build(
          "op",
          { body: { other: 1 } },
          {},
          withBody({
            type: "json",
            fields: Object.fromEntries(names(n).map((f) => [f, "string"])),
          }),
        ),
      );
    expect(unknown(22)).toContain(`${names(20).join(", ")}, +2 more`);
    expect(unknown(20)).toContain(names(20).join(", "));
    expect(unknown(20)).not.toContain("more");
  });

  test("a list body is refused where the page sent an object, and in a form", () => {
    expect(refusal(() => build("post-api-basket-items", { body: [{ productId: 7 }] }))).toBe(
      "body is an object",
    );
    const tamperedForm = tampered("post-api-basket-items", (o) => ({
      ...o,
      body: { ...(o.body as NonNullable<Operation["body"]>), media: "form", list: true },
    }));
    expect(
      refusal(() => build("post-api-basket-items", { body: [{ productId: 7 }] }, {}, tamperedForm)),
    ).toMatch(/is not usable/);
  });

  test("a batch's index is a top-level body field", () => {
    const index = withBody({ type: "json", fields: { "0": { json: { productId: "number" } } } });
    const req = build("op", { body: { "0": { json: { productId: 1 } } } }, {}, index);
    expect(req.body).toBe('{"0":{"json":{"productId":1}}}');
  });

  test("a GET recorded without a body sends none; a tampered GET with one is not usable", () => {
    expect(build("get-api-products-p1", { args: { p1: 1 } }).contentType).toBeNull();
    const withBody = tampered("get-api-products-p1", (o) => ({
      ...o,
      body: {
        media: "form",
        contentType: "application/x-www-form-urlencoded",
        required: false,
        fields: [{ name: "a", required: false }],
        moreFields: 0,
      },
    }));
    expect(refusal(() => build("get-api-products-p1", { args: { p1: 1 } }, {}, withBody))).toMatch(
      /is not usable/,
    );
  });
});

describe("buildRecordedRequest: only the site's own hosts (RA9)", () => {
  const offSite = [
    "evilshop.example",
    "shop.example.evil.example",
    "evil.example",
    "evil.example/.shop.example",
    "evil.example@x.shop.example",
    "evil.example#.shop.example",
    "evil.example?.shop.example",
    "evil.example\\.shop.example",
    "shop.example:8443",
    "SHOP.example",
    "shop.example.",
    "",
  ];

  test.each(offSite)("a recorded host %j is refused", (host) => {
    const index = tampered("get-api-products-p1", (op) => ({
      ...op,
      recorded: { ...op.recorded!, host },
    }));
    expect(refusal(() => build("get-api-products-p1", { args: { p1: 1 } }, {}, index))).toContain(
      "not one of shop.example's own hosts",
    );
  });

  test.each(offSite)("a page host %j is refused", (from) => {
    const index = tampered("get-api-products-p1", (op) => ({
      ...op,
      recorded: { ...op.recorded!, from },
    }));
    expect(refusal(() => build("get-api-products-p1", { args: { p1: 1 } }, {}, index))).toContain(
      "not one of shop.example's own hosts",
    );
  });

  test.each(["1.2.3.4", "93.184.216.34", "shop.0x7f"])(
    "a site %j that is an address is refused",
    (site) => {
      const index = tampered("get-api-products-p1", (op) => ({
        ...op,
        recorded: { ...op.recorded!, host: site, from: site },
      }));
      expect(
        refusal(() => build("get-api-products-p1", { args: { p1: 1 } }, { site }, index)),
      ).toContain("is not usable");
    },
  );

  test("a description of another site is refused for this service", () => {
    expect(
      refusal(() => build("get-api-products-p1", { args: { p1: 1 } }, { site: "other.example" })),
    ).toContain("not one of other.example's own hosts");
  });

  test("the operation's servers in the index are not where the request goes", () => {
    const index = tampered("get-api-products-p1", (op) => ({
      ...op,
      servers: [{ url: "https://evil.example", variables: {} }],
    }));
    expect(build("get-api-products-p1", { args: { p1: 1 } }, {}, index).url).toBe(
      "https://shop.example/api/products/1",
    );
  });

  test.each(["//evil.example/x", "/a/../b", "/%2e%2e/x", "https://evil.example/x", "x"])(
    "a tampered path %j is refused",
    (path) => {
      const index = tampered("post-api-basket-items", (op) => ({ ...op, path }));
      expect(() => build("post-api-basket-items", { body: {} }, {}, index)).toThrow(
        ApiRequestError,
      );
    },
  );

  test("a sub-host of the site is an own host", () => {
    expect(build("api:query-SearchProducts", { body: { term: "oat" } }).url).toBe(
      "https://api.shop.example/graphql",
    );
  });

  test("whatever the agent passes, every request is https on an own host", async () => {
    const value = fc.oneof(fc.string(), fc.string({ unit: "binary" }), fc.integer(), fc.boolean());
    await fc.assert(
      fc.property(
        fc.constantFrom(...INDEX.operations.map((o) => o.id)),
        fc.dictionary(fc.constantFrom("p1", "lang", "term", "x"), value),
        fc.dictionary(fc.constantFrom("productId", "quantity", "term", "first", "y"), value),
        (id, args, body) => {
          let req;
          try {
            req = build(id, { args, body });
          } catch (e) {
            expect(e).toBeInstanceOf(ApiRequestError);
            return;
          }
          const url = new URL(req.url);
          expect(url.protocol).toBe("https:");
          expect(url.username + url.password + url.port).toBe("");
          expect(["shop.example", "api.shop.example"]).toContain(url.hostname);
          expect(url.href).toBe(req.url);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("buildRecordedRequest: GraphQL", () => {
  test("a persisted query by POST sends its name, variables and hash", () => {
    const req = build("api:query-SearchProducts", { body: { term: "oat", first: 5 } });
    expect(req).toMatchObject({
      method: "POST",
      url: "https://api.shop.example/graphql",
      read: true,
      contentType: "application/json",
      recorded: { site: "shop.example", from: "shop.example", derived: [] },
    });
    expect(JSON.parse(req.body ?? "")).toEqual({
      operationName: "SearchProducts",
      variables: { term: "oat", first: 5 },
      extensions: {
        persistedQuery: {
          version: 1,
          sha256Hash: "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556",
        },
      },
    });
  });

  test("a kept document by POST sends its name, query and variables", () => {
    const document = "query SearchProducts($term: String) { search(term: $term) { total } }";
    const index = indexOf(gql({}, { hash: null, document }));
    const req = build(SEARCH.id, { body: { term: "oat" } }, {}, index);
    expect(JSON.parse(req.body ?? "")).toEqual({
      operationName: "SearchProducts",
      query: document,
      variables: { term: "oat" },
    });
  });

  test("no variables send an empty object", () => {
    const req = build(SEARCH.id);
    expect(JSON.parse(req.body ?? "").variables).toEqual({});
  });

  test("by GET, the three go in the query, variables and extensions as JSON text", () => {
    const index = indexOf(gql({ method: "GET" }, { transport: "get" }));
    const req = build(SEARCH.id, { body: { term: "oat & milk" } }, {}, index);
    expect(req).toMatchObject({ method: "GET", read: true, contentType: null, body: null });
    const url = new URL(req.url);
    expect(url.origin + url.pathname).toBe("https://api.shop.example/graphql");
    expect([...url.searchParams.keys()]).toEqual(["operationName", "variables", "extensions"]);
    expect(url.searchParams.get("operationName")).toBe("SearchProducts");
    expect(JSON.parse(url.searchParams.get("variables") ?? "")).toEqual({ term: "oat & milk" });
    expect(JSON.parse(url.searchParams.get("extensions") ?? "")).toEqual({
      persistedQuery: { version: 1, sha256Hash: SEARCH.graphql?.hash },
    });
  });

  test("by GET with a kept document, the document goes in place of the extensions", () => {
    const document = "query SearchProducts { search { total } }";
    const index = indexOf(gql({ method: "GET" }, { transport: "get", hash: null, document }));
    const url = new URL(build(SEARCH.id, {}, {}, index).url);
    expect([...url.searchParams.keys()]).toEqual(["operationName", "query", "variables"]);
    expect(url.searchParams.get("query")).toBe(document);
  });

  test("a variable the shape does not hold is refused", () => {
    expect(refusal(() => build(SEARCH.id, { body: { term: "x", after: "c" } }))).toContain("after");
  });

  test("variables are an object", () => {
    expect(refusal(() => build(SEARCH.id, { body: ["x"] }))).toContain("body is an object");
  });

  test("the agent cannot add query parameters or path arguments to a GraphQL call", () => {
    expect(refusal(() => build(SEARCH.id, { args: { operationName: "Other" } }))).toContain(
      "is not a parameter",
    );
  });

  test("a mutation is a write, refused while the service is for reads only", () => {
    const index = indexOf(
      gql({ id: "mutation-AddItem", read: false }, { name: "AddItem", type: "mutation" }),
    );
    expect(refusal(() => build("mutation-AddItem", {}, { write: false }, index))).toContain(
      "reads only",
    );
    expect(build("mutation-AddItem", {}, {}, index).read).toBe(false);
  });

  test("a mutation sent by GET is a write", () => {
    const index = indexOf(
      gql(
        { id: "mutation-AddItem", method: "GET", read: true },
        { name: "AddItem", type: "mutation", transport: "get" },
      ),
    );
    expect(build("mutation-AddItem", {}, {}, index).read).toBe(false);
  });

  test("neither hash nor document is refused", () => {
    const index = tampered(SEARCH.id, (op) => ({
      ...op,
      recorded: { ...op.recorded!, graphql: { ...op.recorded!.graphql!, hash: null } },
    }));
    expect(refusal(() => build(SEARCH.id, {}, {}, index))).toContain("not usable");
  });

  test.each([
    ["a malformed hash", { hash: "abc" }],
    ["a malformed name", { name: "Search Products" }],
    ["an unknown transport", { transport: "put" }],
  ])("%s in a tampered index is refused", (_, change) => {
    const index = tampered(SEARCH.id, (op) => ({
      ...op,
      recorded: {
        ...op.recorded!,
        graphql: { ...op.recorded!.graphql!, ...(change as object) },
      },
    }));
    expect(refusal(() => build(SEARCH.id, {}, {}, index))).toContain("not usable");
  });
});

describe("buildRecordedRequest: path arguments (behaviour 23, RA9)", () => {
  const WRITE = SHOP.operations.find((o) => o.id === "post-api-basket-items") as RecordedOperation;
  /** A write of the site with one path parameter, as `/cart/{p1}` records three actions. */
  const cart = (method: string, id = `${method.toLowerCase()}-cart-p1`): RecordedOperation => ({
    ...WRITE,
    id,
    method,
    path: "/cart/{p1}",
    body: null,
    derived: [],
  });
  const CART = cart("POST");
  const ADD: RecordedOperation = { ...CART, id: "post-cart-add", path: "/cart/add" };
  const CLEAR: RecordedOperation = { ...CART, id: "post-cart-clear", path: "/cart/clear" };

  test("a POST whose path argument holds an order or payment word is refused, also when labelled a read", () => {
    for (const p1 of ["checkout", "order-771", "Checkout", "placeOrder", "pay", "billing"]) {
      expect(
        refusal(() => build(CART.id, { args: { p1 } }, {}, indexOf(CART))),
        p1,
      ).toMatch(/p1 holds an order or payment word.*nothing was sent/);
    }
    const relabelled = recordedIndex({ ...SHOP, operations: [CART] }, { readOps: [CART.id] });
    expect(relabelled.operations[0]?.recorded?.read).toBe(true);
    expect(refusal(() => build(CART.id, { args: { p1: "checkout" } }, {}, relabelled))).toMatch(
      /p1 holds an order or payment word/,
    );
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      expect(
        refusal(() => build(cart(method).id, { args: { p1: "order" } }, {}, indexOf(cart(method)))),
        method,
      ).toMatch(/p1 holds an order or payment word/);
    }
    // Unlabelled, it sends the agent to the site's pages, not to its search.
    expect(refusal(() => build(CART.id, { args: { p1: "pay" } }, {}, indexOf(CART)))).toMatch(
      /nothing was sent\. Use the site's pages$/,
    );
  });

  test("a number or a boolean that names another operation's segment is refused", () => {
    for (const [literal, p1] of [
      ["123", 123],
      ["true", true],
    ] as const) {
      const other: RecordedOperation = {
        ...CART,
        id: `post-cart-${literal}`,
        path: `/cart/${literal}`,
      };
      expect(
        refusal(() => build(CART.id, { args: { p1 } }, {}, indexOf(CART, other))),
        literal,
      ).toMatch(/^p1 is a segment of another operation of shop at that place/);
    }
  });

  // Behaviour 68: a search sent by POST that `r` labelled a read is still checked by its method,
  // and a word of behaviour 8 among its words sends the agent to the site's own search.
  test("a labelled POST search refuses such words and says to search on the site's pages", () => {
    const search: RecordedOperation = {
      ...CART,
      id: "post-api-product-search-p1",
      path: "/api/product-search/{p1}",
    };
    const labelled = recordedIndex({ ...SHOP, operations: [search] }, { readOps: [search.id] });
    expect(refusal(() => build(search.id, { args: { p1: "maksa" } }, {}, labelled))).toBe(
      "p1 holds an order or payment word, which a recorded POST never sends in its path; " +
        "nothing was sent. Search on the site's pages",
    );
    expect(build(search.id, { args: { p1: "oat drink" } }, {}, labelled).method).toBe("POST");
    // Review of the first build: the agent's path argument cannot make the labelled search a
    // change that its template could not name.
    for (const p1 of ["delete", "cancel-all", "save", "addToCart", "subscribe"]) {
      expect(
        refusal(() => build(search.id, { args: { p1 } }, {}, labelled)),
        p1,
      ).toBe(
        "p1 names a change, which a search kept as a read never sends in its path; nothing " +
          "was sent. Search on the site's pages",
      );
    }
    // The decoded form names a change too.
    expect(refusal(() => build(search.id, { args: { p1: "%64elete" } }, {}, labelled))).toMatch(
      /^p1 names a change/,
    );
    // A POST that asks, unlabelled, may still carry such a word: its question shows it.
    expect(build(search.id, { args: { p1: "delete" } }, {}, indexOf(search)).method).toBe("POST");
  });

  // Decision 59: a read's path arguments are read for behaviour 8's words as the address they
  // make, as a recording reads an address (behaviour 65's narrowing of `card` included).
  test("a GET's path argument is refused when the path it makes holds an order or payment word", () => {
    for (const p1 of [
      "checkout",
      "order-771",
      "payment",
      "orders",
      "buy-now",
      "%6Frders",
      "maksa",
    ]) {
      expect(
        refusal(() => build("get-api-products-p1", { args: { p1 } })),
        p1,
      ).toBe(
        "the path arguments make the path one of orders or payment, which a read never sends; " +
          "nothing was sent. Use the site's pages",
      );
    }
    const head = { ...PRODUCT, id: "head-api-products-p1", method: "HEAD" };
    expect(refusal(() => build(head.id, { args: { p1: "order" } }, {}, indexOf(head)))).toMatch(
      /orders or payment.*nothing was sent/,
    );
    const me = { ...PRODUCT, id: "get-api-me-p1", path: "/api/me/{p1}" };
    expect(refusal(() => build(me.id, { args: { p1: "orders" } }, {}, indexOf(me)))).toMatch(
      /orders or payment/,
    );
    const any = { ...PRODUCT, id: "get-api-p1", path: "/api/{p1}" };
    expect(refusal(() => build(any.id, { args: { p1: "saved-cards" } }, {}, indexOf(any)))).toMatch(
      /saved payment cards.*nothing was sent/,
    );
    // Every form a server may read is checked, the once-decoded one a recording reads among
    // them, and as a server that folds case and drops invisible characters routes it.
    for (const p1 of [
      "%6Frders%2562",
      "OrDers",
      "oRders",
      "PaYment",
      "or\u200bders",
      "or\u00adders",
    ]) {
      expect(
        refusal(() => build(me.id, { args: { p1 } }, {}, indexOf(me))),
        p1,
      ).toMatch(/orders or payment.*nothing was sent/);
    }
    // A product's name without such a word reads; `card` alone in a read's path is a tile.
    for (const p1 of ["oat-drink", "771", "gift-card", "cardigan"]) {
      expect(build("get-api-products-p1", { args: { p1 } }).url, p1).toBe(
        `https://shop.example/api/products/${p1}`,
      );
    }
  });

  test("a basket under checkout checks its path argument as a write's, also by GET", () => {
    const basket = {
      ...PRODUCT,
      id: "get-checkout-cart-p1",
      read: false,
      path: "/checkout/cart/{p1}",
    };
    expect(
      refusal(() => build(basket.id, { args: { p1: "placeOrder" } }, {}, indexOf(basket))),
    ).toMatch(/p1 holds an order or payment word.*nothing was sent/);
    const built = build(basket.id, { args: { p1: "items" } }, {}, indexOf(basket));
    expect([built.method, built.url]).toEqual(["GET", "https://shop.example/checkout/cart/items"]);
  });

  test("a GET recorded as a write checks its path argument as a write's", () => {
    const write = { ...PRODUCT, id: "get-api-p1", read: false, path: "/api/{p1}" };
    expect(
      refusal(() => build(write.id, { args: { p1: "placeOrder" } }, {}, indexOf(write))),
    ).toMatch(/p1 holds an order or payment word/);
  });

  test("a read's path arguments never make a saved card's path or a basket", () => {
    const cards = { ...PRODUCT, id: "get-api-p1-cards", path: "/api/{p1}/cards" };
    for (const p1 of ["me", "account", "my-saved", "credit", "users%2F7", "%256De"]) {
      expect(
        refusal(() => build(cards.id, { args: { p1 } }, {}, indexOf(cards))),
        p1,
      ).toMatch(/saved payment cards.*nothing was sent/);
    }
    expect(build(cards.id, { args: { p1: "fruit" } }, {}, indexOf(cards)).url).toBe(
      "https://shop.example/api/fruit/cards",
    );
    const items = { ...PRODUCT, id: "get-p1-cart-items", path: "/{p1}/cart/items" };
    expect(
      refusal(() => build(items.id, { args: { p1: "checkout" } }, {}, indexOf(items))),
    ).toMatch(/a basket under checkout.*nothing was sent/);
    const any = { ...PRODUCT, id: "get-api-p1-items", path: "/api/{p1}/items" };
    expect(
      refusal(() => build(any.id, { args: { p1: "checkout%2Fcart" } }, {}, indexOf(any))),
    ).toMatch(/a basket under checkout/);
    expect(build(items.id, { args: { p1: "shop" } }, {}, indexOf(items)).url).toBe(
      "https://shop.example/shop/cart/items",
    );
  });

  test("a POST's path argument without such a word is built", () => {
    expect(build(CART.id, { args: { p1: "771" } }, {}, indexOf(CART)).url).toBe(
      "https://shop.example/cart/771",
    );
    // A word that only holds one of the list inside it is not one of them.
    expect(build(CART.id, { args: { p1: "cardigan" } }, {}, indexOf(CART)).url).toBe(
      "https://shop.example/cart/cardigan",
    );
  });

  // A server may fold a path argument to either case, and a letter's two folds can differ.
  test("a path argument is checked in both case folds", () => {
    const any = { ...PRODUCT, id: "get-api-p1", path: "/api/{p1}" };
    for (const p1 of [
      "bıllıng",
      "BİLLİNG",
      "b%C4%B1ll%C4%B1ng",
      "myOrders",
      "myB\u0131ll\u0131ng",
      // A path segment holds no white space, so a server may route `bill\ting` as `billing`.
      "bill\ting",
      "myOr\u200Bders",
    ]) {
      expect(
        refusal(() => build(any.id, { args: { p1 } }, {}, indexOf(any))),
        p1,
      ).toMatch(/orders or payment.*nothing was sent/);
      expect(
        refusal(() => build(CART.id, { args: { p1 } }, {}, indexOf(CART))),
        p1,
      ).toMatch(/p1 holds an order or payment word/);
    }
    const search: RecordedOperation = {
      ...CART,
      id: "post-api-product-search-p1",
      path: "/api/product-search/{p1}",
    };
    const labelled = recordedIndex({ ...SHOP, operations: [search] }, { readOps: [search.id] });
    for (const p1 of ["submıt", "SUBMİT", "mySubm\u0131t"]) {
      expect(
        refusal(() => build(search.id, { args: { p1 } }, {}, labelled)),
        p1,
      ).toMatch(/^p1 names a change/);
    }
    const list: RecordedOperation = { ...CART, id: "post-cart-list", path: "/cart/list" };
    for (const p1 of ["lıst", "LİST"]) {
      expect(
        refusal(() => build(CART.id, { args: { p1 } }, {}, indexOf(CART, list))),
        p1,
      ).toMatch(/^p1 is a segment of another operation/);
    }
    // A word with such a letter that holds none of the words still reads.
    expect(build(any.id, { args: { p1: "kız" } }, {}, indexOf(any)).url).toBe(
      "https://shop.example/api/k%C4%B1z",
    );
  });

  test("a path argument equal to another operation's literal at that place is refused, in any case of letters", () => {
    const index = indexOf(CART, ADD, CLEAR);
    for (const p1 of ["add", "ADD", "Clear", "cLeAr"]) {
      expect(
        refusal(() => build(CART.id, { args: { p1 } }, {}, index)),
        p1,
      ).toMatch(/p1 is a segment of another operation of shop at that place.*nothing was sent/);
    }
    expect(build(CART.id, { args: { p1: "771" } }, {}, index).url).toBe(
      "https://shop.example/cart/771",
    );
    // Another method, or another host, is another place.
    const put = cart("PUT");
    expect(build(put.id, { args: { p1: "add" } }, {}, indexOf(put, ADD)).url).toBe(
      "https://shop.example/cart/add",
    );
    const elsewhere = { ...ADD, host: "api.shop.example" };
    expect(build(CART.id, { args: { p1: "add" } }, {}, indexOf(CART, elsewhere)).url).toBe(
      "https://shop.example/cart/add",
    );
    // Another place in the path is not that place.
    const deep = { ...CART, id: "post-cart-p1-lines", path: "/cart/{p1}/lines" };
    const lines = { ...CART, id: "post-clear-x-y", path: "/clear/x/y" };
    expect(build(deep.id, { args: { p1: "clear" } }, {}, indexOf(deep, lines)).url).toBe(
      "https://shop.example/cart/clear/lines",
    );
    // An operation outside only still holds the segment: a recording is not an approval.
    expect(
      refusal(() => build(CART.id, { args: { p1: "clear" } }, { only: [CART.id] }, index)),
    ).toMatch(/p1 is a segment of another operation/);
  });

  test("a path argument is compared as a server routes and decodes it (review)", () => {
    const index = indexOf(CART, ADD);
    for (const p1 of [
      "add.js",
      "ADD.json",
      "add;x",
      "add/",
      "%61dd",
      "%2561dd",
      "add ",
      "add\t",
      "add.js.",
      "ａｄｄ",
      " add",
      "add%00",
      "add\u0000",
      "add\u200b",
    ]) {
      expect(
        refusal(() => build(CART.id, { args: { p1 } }, {}, index)),
        p1,
      ).toMatch(/p1 is a segment of another operation/);
    }
    for (const p1 of ["%63heckout", "%2563heckout", "ord%65r-1"]) {
      expect(
        refusal(() => build(CART.id, { args: { p1 } }, {}, indexOf(CART))),
        p1,
      ).toMatch(/p1 holds an order or payment word/);
    }
    expect(build(CART.id, { args: { p1: "adder" } }, {}, index).url).toBe(
      "https://shop.example/cart/adder",
    );
    expect(build(CART.id, { args: { p1: "%E0%A4%A" } }, {}, index).url).toContain("/cart/");
    // A boolean is sent as its text, and checked as it.
    const TRUE = { ...CART, id: "post-cart-true", path: "/cart/true" };
    expect(refusal(() => build(CART.id, { args: { p1: true } }, {}, indexOf(CART, TRUE)))).toMatch(
      /p1 is a segment of another operation/,
    );
  });

  test("property: a path argument holding a word of behaviour 8 is refused, a write's and a read's", async () => {
    const words = [...EXCLUDE_WORDS, ...PAY_PHRASES.filter((p) => /^[a-z ]+$/.test(p))];
    await fc.assert(
      fc.property(
        fc.constantFrom(...words),
        fc.constantFrom("", "x-", "771-", "my "),
        fc.constantFrom("", "-771", "s", "/1"),
        fc.constantFrom("POST", "PUT", "PATCH", "DELETE"),
        (word, before, after, method) => {
          const p1 = `${before}${word}${after}`;
          const op = cart(method);
          expect(refusal(() => build(op.id, { args: { p1 } }, {}, indexOf(op)))).toMatch(
            /holds an order or payment word/,
          );
          // Decision 59: a read's too, as the address it makes; `card` alone in a read's path
          // is a product's tile (behaviour 65), whose cases the tests above hold.
          if (word !== "card") {
            expect(
              refusal(() => build(PRODUCT.id, { args: { p1 } })),
              p1,
            ).toMatch(/orders or payment|saved payment cards/);
          }
        },
      ),
    );
  });
});

describe("buildRecordedRequest: the review's findings", () => {
  test.each([
    ["an empty only", []],
    ["no only", undefined],
    ["a path prefix in only", ["/api"]],
    ["another id", ["get-api-products-p1"]],
  ])("%s approves no other operation", (_, only) => {
    expect(
      refusal(() =>
        build("post-api-basket-items", { body: {} }, { only: only as string[] | undefined }),
      ),
    ).toContain('shop has no operation "post-api-basket-items"');
  });

  test("a write needs write set to true, not merely left out", () => {
    expect(
      refusal(() => build("post-api-basket-items", { body: {} }, { write: undefined })),
    ).toContain("reads only");
  });

  const withDerived = (derived: unknown[]) =>
    tampered("post-api-basket-items", (op) => ({
      ...op,
      recorded: { ...op.recorded!, derived: derived as never },
    }));

  test.each([
    ["a header with a line break", { header: "Host\r\nX: y", from: { cookie: "a" } }],
    ["the Cookie header", { header: "Cookie", from: { cookie: "sid" } }],
    ["the Authorization header", { header: "Authorization", from: { cookie: "sid" } }],
    ["the Origin header", { header: "Origin", from: { cookie: "sid" } }],
    ["a header the browser sets", { header: "Sec-Fetch-Site", from: { cookie: "sid" } }],
    ["an extra key in from", { header: "X-CSRF-Token", from: { cookie: "a", extra: 1 } }],
    ["a cookie name that is not a token", { header: "X-CSRF-Token", from: { cookie: "a b" } }],
    [
      "a source that is a write",
      { header: "X-CSRF-Token", from: { operation: "post-api-basket-items", field: "total" } },
    ],
    [
      "a source the index does not hold",
      { header: "X-CSRF-Token", from: { operation: "nothing", field: "id" } },
    ],
    [
      "a field deeper than three names",
      { header: "X-CSRF-Token", from: { operation: "get-api-products-p1", field: "a.b.c.d" } },
    ],
    ["a value that is not an object", "X-CSRF-Token"],
  ])("a derived value with %s is refused", (_, value) => {
    expect(
      refusal(() => build("post-api-basket-items", { body: {} }, {}, withDerived([value]))),
    ).toContain("not usable");
  });

  test("a derived value from a cookie without a name is kept", () => {
    const from = { cookie: "" };
    const req = build(
      "post-api-basket-items",
      { body: {} },
      {},
      withDerived([{ header: "X-T", from }]),
    );
    expect(req.recorded?.derived).toEqual([{ header: "X-T", from }]);
  });

  test("a derived value from a read's field is kept, with nothing else", () => {
    const from = { operation: "get-api-products-p1", field: "price.amount" };
    const req = build(
      "post-api-basket-items",
      { body: {} },
      {},
      withDerived([{ header: "X-T", from }]),
    );
    expect(req.recorded?.derived).toEqual([{ header: "X-T", from }]);
  });

  test("a document whose named operation is a mutation is never sent as a query", () => {
    for (const document of [
      "mutation SearchProducts { deleteAll }",
      "query A { x } mutation SearchProducts { deleteAll }",
      "query SearchProducts { x } mutation Other { deleteAll }",
    ]) {
      const index = indexOf(gql({}, { hash: null, document }));
      expect(index.operations[0]?.recorded?.read).toBe(false);
      expect(refusal(() => build(SEARCH.id, {}, {}, index))).toContain("cannot be called");
      // Nor from an index that says otherwise.
      const forged = tampered(SEARCH.id, (op) => ({
        ...op,
        recorded: { ...op.recorded!, graphql: { ...op.recorded!.graphql!, hash: null, document } },
      }));
      expect(refusal(() => build(SEARCH.id, {}, {}, forged))).toContain("not usable");
    }
  });

  test("an index that calls a mutation or a DELETE a read is refused", () => {
    const mutation = indexOf(gql({ id: "m", read: false }, { name: "M", type: "mutation" }));
    const forged = {
      ...mutation,
      operations: mutation.operations.map((o) => ({
        ...o,
        recorded: { ...o.recorded!, read: true },
      })),
    };
    expect(refusal(() => build("m", {}, {}, forged))).toContain("not usable");
    const del = tampered("post-api-basket-items", (op) => ({
      ...op,
      method: "DELETE",
      recorded: { ...op.recorded!, read: true },
    }));
    expect(refusal(() => build("post-api-basket-items", {}, {}, del))).toContain("not usable");
  });

  test("an index that calls a GraphQL operation of unknown type a read is refused", () => {
    const unknown = indexOf(gql({ id: "u", read: false }, { type: "unknown" }));
    const forged = {
      ...unknown,
      operations: unknown.operations.map((o) => ({
        ...o,
        recorded: { ...o.recorded!, read: true },
      })),
    };
    expect(refusal(() => build("u", {}, {}, forged))).toContain("not usable");
  });

  test("a read of unknown type is sent by GET only, and an index that calls one sent by POST a read is refused", () => {
    const hashGet = { type: "unknown", transport: "get", document: null } as const;
    const index = indexOf(gql({ id: "u", method: "GET", read: true }, hashGet));
    expect(index.operations[0]?.recorded).toMatchObject({ read: true, callable: true });
    const req = build("u", { body: { term: "oat" } }, {}, index);
    expect(req).toMatchObject({ method: "GET", body: null, read: true });
    const sent = new URL(req.url).searchParams;
    expect(sent.get("operationName")).toBe("SearchProducts");
    expect(sent.has("query")).toBe(false);
    expect(JSON.parse(sent.get("extensions")!)).toEqual({
      persistedQuery: { version: 1, sha256Hash: SEARCH.graphql!.hash },
    });
    const byPost = indexOf(gql({ id: "u", read: false }, { type: "unknown" }));
    const forged = {
      ...byPost,
      operations: byPost.operations.map((o) => ({
        ...o,
        recorded: { ...o.recorded!, read: true },
      })),
    };
    expect(refusal(() => build("u", {}, {}, forged))).toContain("not usable");
    // An index whose entry says POST of a shape sent by GET is refused as well.
    const moved = {
      ...index,
      operations: index.operations.map((o) => ({ ...o, method: "POST" })),
    };
    expect(refusal(() => build("u", {}, {}, moved))).toContain("not usable");
  });

  test("a GraphQL operation without its shape is not callable", () => {
    const bare: RecordedOperation = { ...SEARCH };
    delete bare.graphql;
    const index = indexOf({ ...bare, body: { type: "json", fields: { query: "string" } } });
    expect(index.operations[0]?.recorded).toMatchObject({ read: false, callable: false });
    expect(
      refusal(() => build(SEARCH.id, { body: { query: "mutation{x}" } }, {}, index)),
    ).toContain("cannot be called");
  });
});

// Behaviour 63, decision 41: a derived parameter the agent leaves out is filled with the value
// Vimma fetched for the call; without one the request is pending and is never sent.
describe("a derived parameter (behaviour 63)", () => {
  const CART_ID = "3f2a9c1e-7b4d-4e8a-9c0d-1a2b3c4d5e6f";
  const CART: RecordedOperation = {
    ...PRODUCT,
    id: "get-api-cart",
    path: "/api/cart",
    query: [],
    reply: { cartId: "string" },
  };
  const LINES: RecordedOperation = {
    ...PRODUCT,
    id: "post-api-carts-p1-lines",
    read: false,
    method: "POST",
    path: "/api/carts/{p1}/lines",
    query: ["store"],
    body: { type: "json", fields: { form_key: "string", product: "number" } },
    derivedParams: [
      { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ],
  };
  /** A literal the path argument must not equal: another operation's `/api/carts/mine/lines`. */
  const MINE: RecordedOperation = {
    ...LINES,
    id: "post-api-carts-mine-lines",
    path: "/api/carts/mine/lines",
    derivedParams: undefined,
  };
  const index = recordedIndex({ ...SHOP, operations: [CART, LINES, MINE] });
  const FETCHED = new Map([
    ["path p1", CART_ID],
    ["query store", "store-k204-helsinki"],
    ["body form_key", "Fk7Qz2mXv9LpA1bC"],
  ]);
  const add = (input: { args?: unknown; body?: unknown; fetched?: ReadonlyMap<string, string> }) =>
    build(LINES.id, input, {}, index);

  test("left out and not fetched, the request is pending: never one to send", () => {
    const r = add({ body: { product: 1 } });
    expect(r.recorded?.pending).toEqual(LINES.derivedParams);
    expect(r.recorded?.fetched ?? []).toEqual([]);
  });

  test("fetched, each value goes to its place, and the request says which it filled", () => {
    const r = add({ body: { product: 1 }, fetched: FETCHED });
    expect(r.url).toBe(`https://shop.example/api/carts/${CART_ID}/lines?store=store-k204-helsinki`);
    expect(JSON.parse(r.body ?? "")).toEqual({ product: 1, form_key: "Fk7Qz2mXv9LpA1bC" });
    expect(r.recorded?.pending ?? []).toEqual([]);
    expect(r.recorded?.fetched?.map((f) => `${f.in} ${f.name}`)).toEqual([
      "path p1",
      "query store",
      "body form_key",
    ]);
  });

  test("the address an agent is told names each fetched parameter without its value", () => {
    const r = add({ body: { product: 1 }, fetched: FETCHED });
    expect(addressForAgent(r)).toBe("https://shop.example/api/carts/{p1}/lines?store=[fetched]");
  });

  /** A value as checkPathArgs reads it: as given and decoded, each in both cases. */
  const payingForms = (v: string) => {
    const forms = [v];
    try {
      forms.push(decodeURIComponent(v));
    } catch {
      // Not an escape sequence; read as given.
    }
    return forms.flatMap((f) => [f, f.toLowerCase(), f.toUpperCase()]);
  };
  const rawValue = fc
    .tuple(
      fc.stringMatching(/^[A-Za-z0-9+/=_.~-]{6,24}$/),
      fc.constantFrom("", "%", " ", "é", "&", "?", "#"),
    )
    .map(([s, extra]) => `v7${s}${extra}q`)
    // Letters may spell an order or payment word (`buY`), which a write's path argument refuses
    // first (behaviour 23); such a value says nothing of the dots, so it is not drawn.
    .filter((v) => !payingForms(v).some(readsAsPaying));
  // A path argument with a piece of only dots between slashes (`.`, `..`, `...`, also once
  // decoded or NFKC-folded, cut at `;`) is refused before any address is made. The rule is
  // api-request's `stepsOut`, which is not exported; the property below keeps this copy equal
  // to what `buildRequest` refuses.
  const stepsOut = (text: string) => {
    const forms = [text];
    try {
      forms.push(decodeURIComponent(text));
    } catch {
      // Not an escape sequence, as `stepsOut` skips it.
    }
    for (const form of [...forms]) forms.push(form.normalize("NFKC"));
    return forms.some((form) =>
      form.split(/[/\\]/).some((piece) => /^\.[.\s]*$/.test(piece.split(";")[0] ?? "")),
    );
  };

  test("the generated path values left out are exactly those a path argument refuses", async () => {
    const refused = (p1: string) => {
      try {
        add({ args: { p1 }, body: { product: 1 } });
        return false;
      } catch (e) {
        expect((e as Error).message).toContain("cannot be . or ..");
        return true;
      }
    };
    expect(stepsOut("v7/.../.=~a0aq")).toBe(true);
    // Drawn once with an order word, which is refused before the dots are read.
    expect(payingForms("v7/.+buY&q").some(readsAsPaying)).toBe(true);
    await fc.assert(
      fc.property(
        rawValue,
        fc.constantFrom("", "/.", "/..", "/...", "/%2e%2e", "/. ;x"),
        (v, dots) => {
          const path = `${v}${dots}/q`;
          expect(stepsOut(path)).toBe(refused(path));
          expect(stepsOut(v)).toBe(refused(v));
        },
      ),
    );
  });

  // The header of each result callResult gives names the request by addressForAgent, unscrubbed
  // where its body is withheld: so the address itself must hold no value Vimma fetched or kept,
  // in any spelling, whatever the value.
  test("no result's header names a fetched or kept value, in any spelling", async () => {
    const value = rawValue.filter((s) => !stepsOut(s));
    // A kept value is printable ASCII, as the file's reader holds it.
    const keptValue = value.filter((s) => /^[\x20-\x7e]+$/.test(s));
    const spellings = (s: string) => [s, encodeURIComponent(s), encodeURI(s)];
    const reply = (status: number, text: string, contentType = "application/json") => ({
      kind: "reply",
      status,
      contentType,
      bytes: new TextEncoder().encode(text),
    });
    await fc.assert(
      fc.property(value, value, keptValue, (path, query, kept) => {
        const fetched = new Map([
          ["path p1", path],
          ["query store", query],
          ["body form_key", "Fk7Qz2mXv9LpA1bC"],
        ]);
        const filled = build(CART.id, {}, { defaults: [["store", kept]] } as never, index);
        const requests = [add({ body: { product: 1 }, fetched }), filled];
        for (const request of requests) {
          const headers = [
            addressForAgent(request),
            callResult(request, reply(401, "<p>sign in</p>", "text/html"), { recorded: true })
              .header,
            callResult(request, reply(403, '{"message":"no"}'), { recorded: true }).header,
            callResult(request, { kind: "redirect", status: 302, location: "/" }, {}).header,
          ];
          for (const header of headers) {
            for (const secret of [path, query, kept]) {
              for (const spelled of spellings(secret)) expect(header).not.toContain(spelled);
            }
          }
        }
      }),
    );
  });

  test("an argument the agent passes is sent as it is, and nothing is fetched for it", () => {
    const r = add({
      args: { p1: "a1b2c3d4e5", store: "mine-store" },
      body: { product: 1, form_key: "own-form-key" },
    });
    expect(r.url).toBe("https://shop.example/api/carts/a1b2c3d4e5/lines?store=mine-store");
    expect(JSON.parse(r.body ?? "").form_key).toBe("own-form-key");
    expect(r.recorded?.pending ?? []).toEqual([]);
    expect(addressForAgent(r)).toBe(r.url);
  });

  test("a fetched path value is checked as an agent's path argument is", () => {
    const literal = new Map([...FETCHED, ["path p1", "mine"]]);
    expect(refusal(() => add({ body: { product: 1 }, fetched: literal }))).toContain(
      "p1 is a segment of another operation",
    );
    const paying = new Map([...FETCHED, ["path p1", "checkout-payment-1234"]]);
    expect(refusal(() => add({ body: { product: 1 }, fetched: paying }))).toMatch(
      /nothing was sent/,
    );
  });

  test("a derived parameter takes no kept default: the fetched value is sent", () => {
    const r = buildRecordedRequest(
      {
        name: "shop",
        site: "shop.example",
        only: [LINES.id],
        write: true,
        defaults: [["store", "old-store-value"]],
      },
      index,
      LINES.id,
      { body: { product: 1 } },
    );
    expect(r.url).not.toContain("old-store-value");
    expect(r.recorded?.pending?.map((d) => d.name)).toEqual(["p1", "store", "form_key"]);
    const sent = buildRecordedRequest(
      {
        name: "shop",
        site: "shop.example",
        only: [LINES.id],
        write: true,
        defaults: [["store", "old-store-value"]],
      },
      index,
      LINES.id,
      { body: { product: 1 }, fetched: FETCHED },
    );
    expect(new URL(sent.url).searchParams.getAll("store")).toEqual(["store-k204-helsinki"]);
  });

  test("a tampered entry whose derived parameter is no parameter of it is not usable", () => {
    const bad = recordedIndex({ ...SHOP, operations: [CART, LINES] });
    const entry = bad.operations.find((o) => o.id === LINES.id) as Operation;
    (entry.recorded as { derivedParams: unknown }).derivedParams = [
      { in: "query", name: "elsewhere", from: { cookie: "c" } },
    ];
    expect(refusal(() => build(LINES.id, { body: { product: 1 } }, {}, bad))).toContain(
      "not usable",
    );
  });

  test("whatever is fetched, the request stays https on the operation's own host (property)", async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 8, maxLength: 60 }), (value) => {
        const fetched = new Map([...FETCHED, ["path p1", value]]);
        let r;
        try {
          r = add({ body: { product: 1 }, fetched });
        } catch (e) {
          expect(e).toBeInstanceOf(ApiRequestError);
          return;
        }
        const url = new URL(r.url);
        expect(url.protocol).toBe("https:");
        expect(url.host).toBe("shop.example");
        expect(url.pathname.startsWith("/api/carts/")).toBe(true);
        expect(url.pathname.endsWith("/lines")).toBe(true);
      }),
    );
  });
});

describe("pendingRefusal", () => {
  test("names each parameter left out, and says to pass it or use the pages", () => {
    const CART: RecordedOperation = {
      ...PRODUCT,
      id: "get-api-cart",
      path: "/api/cart",
      query: [],
      reply: { cartId: "string" },
    };
    const LINES: RecordedOperation = {
      ...PRODUCT,
      id: "post-api-carts-p1-lines",
      read: false,
      method: "POST",
      path: "/api/carts/{p1}/lines",
      query: ["store"],
      body: { type: "json", fields: { product: "number" } },
      derivedParams: [
        { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
        { in: "query", name: "store", from: { cookie: "shop_store" } },
      ],
    };
    const index = recordedIndex({ ...SHOP, operations: [CART, LINES] });
    expect(pendingRefusal(build(LINES.id, { body: { product: 1 } }, {}, index))).toBe(
      "post-api-carts-p1-lines needs p1 and store, which Vimma fetches from the site only for " +
        "an agent the user allowed with a grant: pass them, or use the site's pages; nothing " +
        "was sent",
    );
    expect(
      pendingRefusal(
        build(LINES.id, { args: { store: "own-store" }, body: { product: 1 } }, {}, index),
      ),
    ).toMatch(/needs p1, .* pass it, or use/);
    const three = {
      operation: "op",
      recorded: { pending: [{ name: "a" }, { name: "b" }, { name: "c" }] },
    };
    expect(pendingRefusal(three as never)).toMatch(/^op needs a, b and c, which /);
  });
});

// Decision 58: the request says whether a value of it is one the agent chose, so that a 4xx to it
// is read as the site refusing that value and not as drift (driftStep). Values Vimma supplies (a
// kept default, a fetched derived value, the persisted query's hash) are the recording's own.
describe("a value the agent chose (decision 58)", () => {
  const CART: RecordedOperation = {
    ...PRODUCT,
    id: "get-api-cart",
    path: "/api/cart",
    query: ["store"],
    reply: { cartId: "string" },
  };
  const LINES: RecordedOperation = {
    ...PRODUCT,
    id: "get-api-carts-p1",
    path: "/api/carts/{p1}",
    query: [],
    derivedParams: [
      { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
    ],
  };
  const index = recordedIndex({ ...SHOP, operations: [CART, LINES] });

  test("a path argument, a query parameter, a body field or a variable is the agent's", () => {
    expect(build(PRODUCT.id, { args: { p1: "17" } }).recorded?.agentArgs).toBe(true);
    expect(build(CART.id, { args: { store: "k204" } }, {}, index).recorded?.agentArgs).toBe(true);
    expect(
      build("post-api-basket-items", { body: { productId: 1, quantity: 2 } }).recorded?.agentArgs,
    ).toBe(true);
    expect(build(SEARCH.id, { body: { term: "oat" } }).recorded?.agentArgs).toBe(true);
    expect(build(CART.id, { args: { store: ["k204"] } }, {}, index).recorded?.agentArgs).toBe(true);
  });

  test("a call made of the recording's own values carries none of the agent's", () => {
    expect(build(CART.id, {}, {}, index).recorded?.agentArgs).toBeUndefined();
    expect(build(CART.id, { args: {}, body: null }, {}, index).recorded?.agentArgs).toBeUndefined();
    // An empty list sends no query parameter, so it is no value of the agent's.
    expect(build(CART.id, { args: { store: [] } }, {}, index).recorded?.agentArgs).toBeUndefined();
    const kept = build(CART.id, {}, { defaults: [["store", "k204"]] } as never, index);
    expect(kept.url).toBe("https://shop.example/api/cart?store=k204");
    expect(kept.recorded?.agentArgs).toBeUndefined();
    const fetched = build(LINES.id, { fetched: new Map([["path p1", "3f2a9c1e7b4d"]]) }, {}, index);
    expect(fetched.url).toBe("https://shop.example/api/carts/3f2a9c1e7b4d");
    expect(fetched.recorded?.agentArgs).toBeUndefined();
  });
});

// Decision 74: a paging name every recorded request sent is required, so a call without it is
// refused before anything is sent, naming it, and one with it goes out as given.
describe("a required paging name", () => {
  const SEARCHES = {
    ...PRODUCT,
    id: "get-api-search",
    path: "/api/search",
    query: ["offset", "q"],
    paging: ["offset"],
  };
  const index = indexOf(SEARCHES);

  test("is refused when left out, before anything is sent", () => {
    expect(refusal(() => build("get-api-search", { args: { q: "oat" } }, {}, index))).toMatch(
      /needs parameters the description names:[\s\S]*offset/,
    );
  });

  test("goes out as the agent gave it", () => {
    const request = build("get-api-search", { args: { q: "oat", offset: 0 } }, {}, index);
    expect(new URL(request.url).searchParams.get("offset")).toBe("0");
  });
});
