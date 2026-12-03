// The request of a recorded operation (docs/specs/recorded-apis.md, behaviour 23; security RA9):
// it carries the user's session on the site, so it is built only from the recorded host and path
// template, the declared query parameters and the recorded body fields, and goes only to an
// https address on one of the site's own hosts, whatever the agent passes and whatever a
// tampered index says.
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { ApiRequestError } from "../src/api/api-request.mjs";
import type { ApiIndex, Operation } from "../src/api/openapi-index.mjs";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.mjs";
import { recordedIndex } from "../src/api/recorded-index.mjs";
import { buildRecordedRequest } from "../src/api/recorded-request.mjs";

const SHOP: RecordedDescription = JSON.parse(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
const PRODUCT = SHOP.operations[0] as RecordedOperation;
const SEARCH = SHOP.operations[2] as RecordedOperation;
const INDEX = recordedIndex(SHOP);

const SERVICE = { name: "shop", site: "shop.example", only: [] as string[], write: true };

const build = (
  operation: unknown,
  input: { args?: unknown; body?: unknown } = {},
  service: Partial<typeof SERVICE> = {},
  index: ApiIndex = INDEX,
) => buildRecordedRequest({ ...SERVICE, ...service }, index, operation, input);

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
      recorded: { site: "shop.example", from: "shop.example", derived: [] },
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

  test("whatever the agent passes, every request is https on an own host", () => {
    const value = fc.oneof(fc.string(), fc.string({ unit: "binary" }), fc.integer(), fc.boolean());
    fc.assert(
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
    const document = "{ search { total } }";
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
