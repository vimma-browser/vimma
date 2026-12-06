// The values a site sends every time, sent by a recorded call (docs/specs/recorded-apis.md
// behaviour 61, decision 40; security RA16): a kept header goes only with an operation whose shape
// names it, a kept default fills only a parameter of its name that the agent left out, both only
// in a request built for the service's own site, and no text Vimma gives an agent holds a value.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { addressForAgent, ApiRequestError, readKey } from "../src/api/api-request.mjs";
import type { ApiIndex, Operation } from "../src/api/openapi-index.mjs";
import { operationSignature } from "../src/api/openapi-index.mjs";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.mjs";
import { recordedIndex } from "../src/api/recorded-index.mjs";
import { buildRecordedRequest } from "../src/api/recorded-request.mjs";
import { callResult, recordedFindResult } from "../src/api/api-agent.mjs";

const SHOP: RecordedDescription = JSON.parse(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
const PRODUCT = byId("get-api-products-p1");
const SEARCH = byId("api:query-SearchProducts");
const BASKET = byId("post-api-basket-items");

/** A store search as a shop's page sends it: a build header and a store id, every time. */
const STORE: RecordedOperation = {
  ...PRODUCT,
  id: "get-api-store-search",
  path: "/api/store/search",
  query: ["q", "storeId"],
  headers: ["X-Shop-Build"],
};
const indexOf = (...ops: RecordedOperation[]) => recordedIndex({ ...SHOP, operations: ops });

type Kept = {
  headers?: [string, string][];
  defaults?: [string, string | number | boolean][];
};
const KEPT: Kept = {
  headers: [["X-Shop-Build", "25104"]],
  defaults: [["storeId", "K204"]],
};

const build = (
  index: ApiIndex,
  operation: string,
  input: { args?: unknown; body?: unknown } = {},
  kept: Kept = KEPT,
) =>
  buildRecordedRequest(
    {
      name: "shop",
      site: "shop.example",
      only: index.operations.map((o) => o.id),
      write: true,
      headers: kept.headers ?? [],
      defaults: kept.defaults ?? [],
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

describe("a kept header (behaviour 61)", () => {
  test("goes with a call of an operation whose shape names it, in any case, and no other", () => {
    const index = indexOf(STORE, PRODUCT);
    const store = build(index, STORE.id, { args: { q: "oat" } });
    expect(store.headers).toEqual([["X-Shop-Build", "25104"]]);
    const lower = build(
      index,
      STORE.id,
      { args: { q: "oat" } },
      {
        headers: [["x-shop-build", "25104"]],
      },
    );
    expect(lower.headers).toEqual([["x-shop-build", "25104"]]);
    expect(build(index, PRODUCT.id, { args: { p1: 1 } }).headers).toBeUndefined();
  });

  test("a header the description derives is sent with its derived value, not the table's", () => {
    const op = {
      ...STORE,
      derived: [{ header: "X-Shop-Build", from: { cookie: "build" } }],
    } as RecordedOperation;
    const req = build(indexOf(op), op.id, { args: { q: "oat" } });
    expect(req.headers).toBeUndefined();
    expect(req.recorded?.derived).toEqual([{ header: "X-Shop-Build", from: { cookie: "build" } }]);
  });

  test("a table that holds a credential's or the browser's header refuses the call", () => {
    const index = indexOf({ ...STORE, headers: ["X-Shop-Build", "Cookie", "Host"] });
    for (const headers of [
      [["Cookie", "a=b"]],
      [["Authorization", "Basic x"]],
      [["Host", "evil.example"]],
      [["X-Shop-Build", "25104\r\nX-Other: 1"]],
      [["X-Shop-Build", ""]],
    ] as [string, string][][]) {
      const message = refusal(() => build(index, STORE.id, { args: { q: "oat" } }, { headers }));
      expect(message).toContain("is not usable; nothing was sent");
      for (const [, value] of headers) if (value) expect(message).not.toContain(value);
    }
  });
});

describe("a kept default (behaviour 61)", () => {
  test("fills a query parameter the agent left out, as its text", () => {
    const index = indexOf(STORE);
    expect(build(index, STORE.id, { args: { q: "oat" } }).url).toBe(
      "https://shop.example/api/store/search?q=oat&storeId=K204",
    );
    for (const [value, text] of [
      [7, "7"],
      [true, "true"],
    ] as const) {
      const url = build(
        index,
        STORE.id,
        { args: { q: "oat" } },
        { defaults: [["storeId", value]] },
      ).url;
      expect(url).toBe(`https://shop.example/api/store/search?q=oat&storeId=${text}`);
    }
  });

  test("an argument the agent passes is sent as it is", () => {
    const index = indexOf(STORE);
    expect(build(index, STORE.id, { args: { q: "oat", storeId: "N106" } }).url).toBe(
      "https://shop.example/api/store/search?q=oat&storeId=N106",
    );
  });

  test("fills a top-level field of a JSON body with the table's JSON type", () => {
    const index = indexOf(BASKET);
    const kept: Kept = { defaults: [["quantity", 1]] };
    expect(build(index, BASKET.id, { body: { productId: 7 } }, kept).body).toBe(
      '{"productId":7,"quantity":1}',
    );
    expect(build(index, BASKET.id, {}, kept).body).toBe('{"quantity":1}');
    expect(build(index, BASKET.id, { body: { productId: 7, quantity: 3 } }, kept).body).toBe(
      '{"productId":7,"quantity":3}',
    );
    expect(
      build(index, BASKET.id, { body: { productId: 7 } }, { defaults: [["quantity", "1"]] }).body,
    ).toBe('{"productId":7,"quantity":"1"}');
  });

  test("fills a GraphQL variable, by POST and by GET", () => {
    const kept: Kept = { defaults: [["first", 20]] };
    const post = build(indexOf(SEARCH), SEARCH.id, { body: { term: "oat" } }, kept);
    expect(JSON.parse(post.body ?? "{}").variables).toEqual({ term: "oat", first: 20 });
    const byGet = {
      ...SEARCH,
      method: "GET",
      graphql: {
        ...(SEARCH.graphql as NonNullable<RecordedOperation["graphql"]>),
        transport: "get",
      },
    } as RecordedOperation;
    const get = build(indexOf(byGet), byGet.id, { body: { term: "oat" } }, kept);
    expect(JSON.parse(new URL(get.url).searchParams.get("variables") ?? "")).toEqual({
      term: "oat",
      first: 20,
    });
  });

  test("fills no path parameter, no form field and no name the shape does not hold", () => {
    const index = indexOf(PRODUCT);
    expect(refusal(() => build(index, PRODUCT.id, {}, { defaults: [["p1", "5"]] }))).toContain(
      "needs parameters",
    );
    expect(build(index, PRODUCT.id, { args: { p1: 1 } }).url).toBe(
      "https://shop.example/api/products/1",
    );
    const form = {
      ...BASKET,
      derived: [],
      headers: [],
      body: { type: "form", fields: { product: "string", qty: "string" } },
    } as RecordedOperation;
    expect(
      build(indexOf(form), form.id, { body: { product: "1" } }, { defaults: [["qty", 1]] }).body,
    ).toBe("product=1");
  });

  test("a table that holds a credential's name or another method refuses the call", () => {
    const index = indexOf({ ...STORE, query: ["q", "storeId", "token", "_method"] });
    for (const defaults of [
      [["token", "abc"]],
      [["_method", "DELETE"]],
      [["storeId", "a b\n"]],
      [["storeId", 1.5]],
      [["storeId", { a: 1 }]],
    ] as unknown as [string, string][][]) {
      const message = refusal(() => build(index, STORE.id, { args: { q: "oat" } }, { defaults }));
      expect(message).toContain("is not usable; nothing was sent");
      for (const [, value] of defaults) expect(message).not.toContain(String(value));
    }
  });

  test("a table past its cap, or with a name twice, refuses the call", () => {
    const index = indexOf(STORE);
    const headers = Array.from({ length: 9 }, (_, i) => [`X-H${i}`, "1"] as [string, string]);
    const defaults = Array.from({ length: 17 }, (_, i) => [`d${i}`, 1] as [string, number]);
    for (const kept of [
      { headers },
      { defaults },
      {
        headers: [
          ["X-Shop-Build", "1"],
          ["x-shop-build", "2"],
        ],
      },
      {
        defaults: [
          ["storeId", "K204"],
          ["storeId", "N106"],
        ],
      },
    ] as Kept[]) {
      expect(refusal(() => build(index, STORE.id, { args: { q: "oat" } }, kept))).toContain(
        "is not usable; nothing was sent",
      );
    }
  });

  test("a default named __proto__ fills a field of that name, never the prototype", () => {
    const op = {
      ...BASKET,
      body: { type: "json", fields: { __proto__: "string", productId: "number" } },
    } as unknown as RecordedOperation;
    const fields = JSON.parse(`{"__proto__":"string","productId":"number"}`);
    const index = indexOf({ ...op, body: { type: "json", fields } } as RecordedOperation);
    const req = build(
      index,
      BASKET.id,
      { body: { productId: 7 } },
      {
        defaults: [["__proto__", "x"]],
      },
    );
    expect(req.body).toBe('{"productId":7,"__proto__":"x"}');
  });

  test("goes only to the operation's own host on the site, never to another", () => {
    const index = indexOf({ ...STORE, host: "api.shop.example" });
    const req = build(index, STORE.id, { args: { q: "oat" } });
    expect(new URL(req.url).host).toBe("api.shop.example");
    const away = indexOf({ ...STORE, host: "evil.example" });
    expect(refusal(() => build(away, STORE.id, { args: { q: "oat" } }))).toContain(
      "not one of shop.example's own hosts",
    );
  });
});

describe("no text Vimma gives an agent holds a kept value (behaviour 61)", () => {
  test("the rule against the same read tells a filled value from the agent's own", () => {
    const store = indexOf(STORE);
    const filled = build(store, STORE.id, { args: { q: "oat" } });
    const guessed = build(store, STORE.id, { args: { q: "oat", storeId: "K204" } });
    expect(filled.url).toBe(guessed.url);
    expect(readKey(filled)).not.toBe(readKey(guessed));
    expect(readKey(filled)).not.toContain("K204");
    const basket = indexOf(BASKET);
    const kept: Kept = { defaults: [["quantity", 1]] };
    const inBody = build(basket, BASKET.id, { body: { productId: 7 } }, kept);
    const own = build(basket, BASKET.id, { body: { productId: 7, quantity: 1 } }, kept);
    expect(inBody.body).toBe(own.body);
    expect(readKey(inBody)).not.toBe(readKey(own));
    // Without a filled value, the key is the request as it is.
    expect(readKey(guessed)).toBe(`GET ${guessed.url}\n`);
  });

  test("the agent's address names a filled parameter without its value", () => {
    const index = indexOf(STORE);
    const filled = build(index, STORE.id, { args: { q: "oat" } });
    expect(filled.url).toContain("storeId=K204");
    expect(addressForAgent(filled)).toBe(
      "https://shop.example/api/store/search?q=oat&storeId=[recorded]",
    );
    const own = build(index, STORE.id, { args: { q: "oat", storeId: "N106" } });
    expect(addressForAgent(own)).toBe(own.url);
    const byGet = {
      ...SEARCH,
      method: "GET",
      graphql: {
        ...(SEARCH.graphql as NonNullable<RecordedOperation["graphql"]>),
        transport: "get",
      },
    } as RecordedOperation;
    const get = build(
      indexOf(byGet),
      byGet.id,
      { body: { term: "oat" } },
      {
        defaults: [["first", 20250]],
      },
    );
    const shown = addressForAgent(get);
    expect(shown).not.toContain("20250");
    expect(JSON.parse(new URL(shown).searchParams.get("variables") ?? "")).toEqual({
      term: "oat",
      first: "[recorded]",
    });
  });

  test("a call's result header holds none, for a reply, a redirect and a withheld body", () => {
    const req = build(indexOf(STORE), STORE.id, { args: { q: "oat" } });
    const bytes = new TextEncoder().encode('{"total":0}');
    const results = [
      callResult(
        req,
        { kind: "reply", status: 200, contentType: "application/json", bytes },
        {
          recorded: true,
        },
      ),
      callResult(
        req,
        { kind: "redirect", status: 302, location: "https://shop.example/x" },
        {
          recorded: true,
        },
      ),
      callResult(
        req,
        {
          kind: "reply",
          status: 500,
          contentType: "text/html",
          bytes: new TextEncoder().encode("<p>oops"),
        },
        { recorded: true },
      ),
    ];
    for (const r of results) {
      expect(r.header).not.toContain("K204");
      expect(r.header).toContain("storeId=[recorded]");
    }
  });

  test("a default never fills a list body, nor marks its elements' fields (decision 53)", () => {
    const LINES: RecordedOperation = {
      ...BASKET,
      id: "patch-api-basket-lines",
      method: "PATCH",
      path: "/api/basket/lines",
      derived: [],
      headers: [],
      body: { type: "json", list: true, fields: { productId: "number", quantity: "number" } },
    };
    const index = recordedIndex(
      { ...SHOP, operations: [LINES] },
      { defaults: ["quantity", "storeId"] },
    );
    const kept: Kept = { defaults: [["quantity", 9]] };
    expect(build(index, LINES.id, {}, kept).body).toBeNull();
    expect(build(index, LINES.id, { body: [{ productId: 1 }] }, kept).body).toBe(
      '[{"productId":1}]',
    );
    expect(operationSignature(index, LINES.id)).not.toContain("recorded value");
  });

  test("the signature marks a parameter with a default, and names no value and no header", () => {
    const index = recordedIndex(
      { ...SHOP, operations: [STORE, BASKET, SEARCH, PRODUCT] },
      { defaults: ["storeId", "quantity", "first", "p1", "X-Shop-Build"] },
    );
    const note = "(Vimma sends the recorded value when left out)";
    const store = operationSignature(index, STORE.id) ?? "";
    expect(store).toContain(`Query parameters:\n  q string\n  storeId string ${note}\n`);
    expect(store).not.toContain("X-Shop-Build");
    expect(operationSignature(index, BASKET.id)).toContain(
      `  productId number\n  quantity number ${note}\nReply`,
    );
    expect(operationSignature(index, SEARCH.id)).toContain(
      `  first number ${note}\n  term string\n`,
    );
    // A path parameter takes no default.
    expect(operationSignature(index, PRODUCT.id)).toContain("  p1* string\n");
    expect(operationSignature(index, PRODUCT.id)).not.toContain(note);
    const found = JSON.stringify(
      recordedFindResult("shop", index, { operation: STORE.id }, { only: [STORE.id] }),
    );
    expect(found).not.toContain("K204");
    expect(found).toContain("storeId string (Vimma sends the recorded value when left out)");
    // Without kept values, the signature is as before.
    expect(operationSignature(indexOf(STORE), STORE.id)).not.toContain(note);
  });
});

// Decision 51: a search's words in a file's [defaults], which a keep wrote before behaviour 57
// left them out or the user wrote, are never sent: the agent's search is its own words.
describe("a search's words in [defaults] are never sent (behaviour 61, decision 51)", () => {
  const kept: Kept = {
    defaults: [
      ["q", "oat"],
      ["storeId", "K204"],
    ],
  };

  test("a call that leaves q out sends no q, and the store is still filled in", () => {
    const req = build(indexOf(STORE), STORE.id, {}, kept);
    expect(req.url).toBe("https://shop.example/api/store/search?storeId=K204");
    expect(build(indexOf(STORE), STORE.id, { args: { q: "rye" } }, kept).url).toBe(
      "https://shop.example/api/store/search?q=rye&storeId=K204",
    );
  });

  test("nor in a JSON body or a GraphQL variable", () => {
    const words: Kept = {
      defaults: [
        ["term", "oat"],
        ["query", "oat"],
        ["first", 20],
        ["storeId", "K204"],
      ],
    };
    const post = build(indexOf(SEARCH), SEARCH.id, { body: {} }, words);
    expect(post.body).not.toContain("oat");
    expect(post.body).toContain('"first":20');
    // A GraphQL operation the site sends by GET carries its variables in the address.
    const byGet = {
      ...SEARCH,
      method: "GET",
      graphql: {
        ...(SEARCH.graphql as NonNullable<RecordedOperation["graphql"]>),
        transport: "get",
      },
    } as RecordedOperation;
    const get = build(indexOf(byGet), byGet.id, { body: {} }, words);
    expect(JSON.parse(new URL(get.url).searchParams.get("variables") ?? "")).toEqual({
      first: 20,
    });
    // A plain JSON body: the search's field is left out, the store is filled in.
    const jsonSearch = {
      ...BASKET,
      id: "post-api-search",
      path: "/api/search",
      body: { type: "json", fields: { query: "string", storeId: "string" } },
    } as RecordedOperation;
    const json = build(indexOf(jsonSearch), jsonSearch.id, { body: {} }, words);
    expect(JSON.parse(json.body ?? "{}")).toEqual({ storeId: "K204" });
  });

  test("the signature marks no search's words as filled in", () => {
    const index = recordedIndex(
      { ...SHOP, operations: [STORE, SEARCH] },
      { defaults: ["q", "storeId", "term", "first"] },
    );
    const note = "(Vimma sends the recorded value when left out)";
    expect(operationSignature(index, STORE.id)).toContain(
      `Query parameters:\n  q string\n  storeId string ${note}\n`,
    );
    expect(operationSignature(index, SEARCH.id)).toContain(
      `  first number ${note}\n  term string\n`,
    );
  });
});

// A tampered index whose entry holds no list of header names refuses the call.
test("an index entry whose header names are not a list is not used", () => {
  const index = indexOf(STORE);
  const tampered: ApiIndex = {
    ...index,
    operations: index.operations.map(
      (o) =>
        ({
          ...o,
          recorded: { ...(o.recorded as object), headers: "X-Shop-Build" },
        }) as unknown as Operation,
    ),
  };
  expect(refusal(() => build(tampered, STORE.id, { args: { q: "oat" } }))).toContain(
    "is not usable; nothing was sent",
  );
});
