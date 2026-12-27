// How the index and the proposal read a recorded operation (docs/specs/recorded-apis.md
// behaviours 12, 20 and 68), each rule held on its own: the one operation a kept GraphQL document
// defines, whether a shape can be sent as what it says, which POSTs read as searches, and what
// the picker's keep refuses.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { documentOperation, graphqlSendable } from "../src/api/recorded-index.ts";
import { checkPicked, isPostSearch } from "../src/api/recorded-propose.ts";

const SHOP: RecordedDescription = JSON.parse(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
const ADD = byId("post-api-basket-items");
const PRODUCT = byId("get-api-products-p1");

describe("documentOperation", () => {
  test("a document with a string or an escape defines nothing Vimma reads", () => {
    expect(documentOperation('query Q { a(b: "x") }')).toBeNull();
    expect(documentOperation("query Q { a(b: \\u0041) }")).toBeNull();
    expect(documentOperation(5)).toBeNull();
  });

  test("white space after the last operation is no operation", () => {
    expect(documentOperation("query A { a }\n  ")).toEqual({ type: "query", name: "A" });
  });

  test("a name after the last operation makes it no document", () => {
    expect(documentOperation("query A { a } query B")).toBeNull();
  });

  test("fragments beside it, written with any white space and names of several letters", () => {
    expect(
      documentOperation("fragment  Foo  on  Item  @skip(if: true) { id } query Q { ...Foo }"),
    ).toEqual({ type: "query", name: "Q" });
    expect(documentOperation("xfragment Foo on Item { id } query Q { ...Foo }")).toBeNull();
  });

  test("an operation's head with any white space before its variables", () => {
    expect(documentOperation("query  Q  ($a: Int)  { a }")).toEqual({ type: "query", name: "Q" });
    expect(documentOperation("mutation\tM\n@live { a }")).toEqual({ type: "mutation", name: "M" });
  });
});

describe("graphqlSendable", () => {
  const shape = (over: Record<string, unknown>) =>
    ({
      name: "Q",
      type: "query",
      variables: {},
      hash: null,
      document: "query Q { a }",
      transport: "post",
      ...over,
    }) as never;

  test("a shape with neither a hash nor a document cannot be sent", () => {
    expect(graphqlSendable(shape({ document: null }))).toBe(false);
    expect(graphqlSendable(shape({}))).toBe(true);
    expect(graphqlSendable(shape({ document: null, hash: "a".repeat(64) }))).toBe(true);
  });
});

describe("isPostSearch (behaviour 68)", () => {
  const search = (over: Partial<RecordedOperation> = {}): RecordedOperation => ({
    ...ADD,
    id: "post-api-product-search",
    path: "/api/product-search",
    headers: [],
    body: { type: "json", fields: { storeId: "string", limit: "number" } },
    derived: [],
    ...over,
  });

  test("a REST POST, not a read, that can be called", () => {
    expect(isPostSearch(search())).toBe(true);
    expect(isPostSearch(search({ kind: "graphql" }))).toBe(false);
    expect(isPostSearch(search({ method: "PUT" }))).toBe(false);
    expect(isPostSearch(search({ read: true }))).toBe(false);
    expect(isPostSearch(search({ callable: false }))).toBe(false);
  });

  test("a body of another format holds no field names, and does not throw", () => {
    const body = { type: "other", contentType: "application/octet-stream" } as never;
    expect(isPostSearch(search({ body }))).toBe(true);
  });

  test("variables beside a query in its body are a search's, not a bare id's", () => {
    const body = { type: "json", fields: { query: "string", variables: "object" } } as never;
    expect(isPostSearch(search({ body }))).toBe(true);
    const bare = { type: "json", fields: { id: "string", variables: "object" } } as never;
    expect(isPostSearch(search({ body: bare }))).toBe(false);
  });

  test("a basket under checkout is no search, even when its last segment names one", () => {
    // `fastcheckout` holds no paying word, so only the basket rule (behaviour 65) refuses it.
    const basket = { id: "post-fastcheckout-sidebar-search", path: "/fastcheckout/sidebar/search" };
    expect(isPostSearch(search(basket))).toBe(false);
    expect(isPostSearch(search({ ...basket, path: "/fastcheckout/panel/search" }))).toBe(true);
  });

  test("a trailing slash leaves the search word last", () => {
    expect(isPostSearch(search({ path: "/api/product-search/" }))).toBe(true);
  });
});

describe("checkPicked: what the picker's keep refuses (behaviour 20)", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `get-api-items-${i}`);
  const many = (n: number): RecordedDescription => ({
    ...SHOP,
    operations: ids(n).map((id) => ({ ...PRODUCT, id })),
  });
  const pick = (over: Record<string, unknown>, d: RecordedDescription = many(100)) =>
    checkPicked(
      { name: "shop", purpose: "weekly groceries", only: [], readOps: [], ...over } as never,
      d,
    );
  const KEEP = "a keep names 1 to 100 operations of the recording";

  test("a name that is not text is refused", () => {
    expect(pick({ name: 5, only: ids(1) })).toEqual({
      error: "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
    });
    // Its text, "true", would be a name.
    expect(pick({ name: true, only: ids(1) })).toEqual({
      error: "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
    });
  });

  test("100 ids may be kept, 101 may not", () => {
    expect(pick({ only: ids(100) })).toHaveProperty("proposal");
    expect(pick({ only: ids(101) }, many(101))).toEqual({ error: KEEP });
  });

  test("every id is one of a recording's, as text", () => {
    expect(pick({ only: [...ids(2), 5] })).toEqual({ error: KEEP });
    expect(pick({ only: [...ids(2), "a b"] })).toEqual({ error: KEEP });
  });

  test("a label that is not an id kept is named as an id", () => {
    expect(pick({ only: ids(1), readOps: [5] })).toEqual({
      error: "an id is labelled a read but not kept",
    });
  });
});
