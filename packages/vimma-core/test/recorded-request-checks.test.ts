// What a recorded call refuses before anything is sent (docs/specs/recorded-apis.md behaviours 23,
// 27, 61, 63 and 71; security RA9 and RA16), each rule held on its own: the agent's arguments to a
// GraphQL call, the service's kept values, the site's name, and an index entry's derived values
// and GraphQL shape as a tampered index could hold them.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ApiRequestError } from "../src/api/api-request.ts";
import type { ApiIndex, Operation } from "../src/api/openapi-index.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { recordedIndex } from "../src/api/recorded-index.ts";
import { buildRecordedRequest } from "../src/api/recorded-request.ts";

const SHOP: RecordedDescription = JSON.parse(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
const PRODUCT = byId("get-api-products-p1");
const SEARCH = byId("api:query-SearchProducts");
const INDEX = recordedIndex(SHOP);

type Service = {
  name: string;
  site: string;
  only: string[];
  write: boolean;
  headers?: unknown;
  defaults?: unknown;
};

const build = (
  operation: string,
  input: { args?: unknown; body?: unknown; fetched?: ReadonlyMap<string, string> } = {},
  service: Partial<Service> = {},
  index: ApiIndex = INDEX,
) =>
  buildRecordedRequest(
    {
      name: "shop",
      site: "shop.example",
      only: index.operations.map((o) => o.id),
      write: true,
      ...service,
    } as never,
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
const tampered = (
  id: string,
  change: (op: Operation) => void,
  base: ApiIndex = INDEX,
): ApiIndex => ({
  ...base,
  operations: base.operations.map((o) => {
    if (o.id !== id) return o;
    const copy = structuredClone(o);
    change(copy);
    return copy;
  }),
});
const recordedOf = (op: Operation) => op.recorded as unknown as Record<string, unknown>;
const NOT_USABLE = "is not usable; nothing was sent";

describe("the agent's arguments to a GraphQL call", () => {
  test("a name the operation does not hold is refused by name", () => {
    expect(refusal(() => build(SEARCH.id, { args: { operationName: "Other" } }))).toBe(
      `"operationName" is not a parameter of ${SEARCH.id}; it has none`,
    );
  });

  test("a path parameter is the agent's; any other name is refused, listing the recorded", () => {
    const index = recordedIndex({
      ...SHOP,
      operations: [{ ...SEARCH, path: "/graphql/{p1}" }],
    });
    expect(build(SEARCH.id, { args: { p1: "fi" } }, {}, index).url).toBe(
      "https://api.shop.example/graphql/fi",
    );
    expect(refusal(() => build(SEARCH.id, { args: { other: 1 } }, {}, index))).toMatch(
      /^"other" is not a parameter of api:query-\w+; its parameters, as recorded:\n.*p1/s,
    );
  });

  test("arguments that are not an object are refused", () => {
    expect(refusal(() => build(SEARCH.id, { args: "x" }))).toBe("args is an object of parameters");
  });

  test("no arguments, or null, are none", () => {
    expect(build(SEARCH.id, { args: null }).method).toBe("POST");
  });
});

describe("the service's kept values (behaviour 61)", () => {
  const read = (service: Partial<Service>) => () => build(PRODUCT.id, { args: { p1: 1 } }, service);
  const KEPT = "a kept value of shop is not usable";

  test("a header that is a credential's, the proxy's or no header name is refused", () => {
    for (const name of ["X-Api-Key", "Proxy-Authorization", "Bad Name", "Cookie2"]) {
      expect(refusal(read({ headers: [[name, "v"]] })), name).toContain(KEPT);
    }
  });

  test("a header that only holds a refused name is used", () => {
    for (const name of ["X-Origin", "Hosts", "Referer-Hint"]) {
      expect(read({ headers: [[name, "v"]] })(), name).toHaveProperty("url");
    }
  });

  test("a table that is not a list of pairs is refused", () => {
    for (const headers of ["X-A: 1", [["X-A"]], [["X-A", "1", "2"]], ["X-A"]]) {
      expect(refusal(read({ headers })), JSON.stringify(headers)).toContain(KEPT);
    }
    for (const defaults of [
      { a: 1 },
      [["a"]],
      [[5, "x"]],
      [[undefined, "x"]],
      [["a b", "x"]],
      [["store", ""]],
    ]) {
      expect(refusal(read({ defaults })), JSON.stringify(defaults)).toContain(KEPT);
    }
  });

  test("a header named twice, in any case, is refused", () => {
    const headers = [
      ["X-Shop", "1"],
      ["x-shop", "2"],
    ];
    expect(refusal(read({ headers }))).toContain(KEPT);
  });

  test("up to the caps a table is used", () => {
    const headers = Array.from({ length: 8 }, (_, i) => [`X-H${i}`, "1"]);
    const defaults = Array.from({ length: 16 }, (_, i) => [`d${i}`, "1"]);
    expect(read({ headers, defaults })()).toHaveProperty("url");
    expect(refusal(read({ headers: [...headers, ["X-H8", "1"]] }))).toContain(KEPT);
    expect(refusal(read({ defaults: [...defaults, ["d16", "1"]] }))).toContain(KEPT);
  });
});

describe("the service's site", () => {
  const SITE = "the site of shop is not usable; nothing was sent";
  const OTHER = "names a host that is not one of";

  test.each(["shop.123", "shop.12", "shop.0x", "shop.0xab", "1.2.3.4"])(
    "%s, whose last label reads as an address, is refused",
    (site) => {
      expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, { site }))).toBe(SITE);
    },
  );

  test.each(["shop.1example", "shop.0xzz", "a0x1.example"])(
    "%s is a host name, only not this description's",
    (site) => {
      expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, { site }))).toContain(OTHER);
    },
  );
});

describe("an index entry's derived values (behaviour 27), as a tampered index holds them", () => {
  const ADD = byId("post-api-basket-items");
  const withDerived = (derived: unknown, base: ApiIndex = INDEX) =>
    tampered(
      ADD.id,
      (op) => {
        recordedOf(op).derived = derived;
      },
      base,
    );
  const call = (index: ApiIndex) => () => build(ADD.id, { body: { productId: 1 } }, {}, index);

  test("a source that is a read's field of up to three names is used", () => {
    const index = withDerived([
      { header: "X-Token", from: { operation: PRODUCT.id, field: "a.b.c" } },
    ]);
    expect(call(index)()).toHaveProperty("url");
  });

  test.each([
    ["no object", [null]],
    ["no source", [{ header: "X-Token", from: null }]],
    ["a sign-in header", [{ header: "Authorization", from: { cookie: "a" } }]],
    ["a second cookie header", [{ header: "Cookie2", from: { cookie: "a" } }]],
    ["a field that is no text", [{ header: "X-Token", from: { operation: PRODUCT.id, field: 5 } }]],
    [
      "a field of four names",
      [{ header: "X-Token", from: { operation: PRODUCT.id, field: "a.b.c.d" } }],
    ],
    [
      "a field part that is no name",
      [{ header: "X-Token", from: { operation: PRODUCT.id, field: "a.1b" } }],
    ],
    ["a source of no read", [{ header: "X-Token", from: { operation: ADD.id, field: "a" } }]],
  ])("%s is not usable", (_, derived) => {
    expect(refusal(call(withDerived(derived)))).toContain(NOT_USABLE);
  });

  test("a header that only holds a refused name may be derived", () => {
    for (const header of ["X-Origin", "Hosts", "Referer-Hint"]) {
      const index = withDerived([{ header, from: { cookie: "a" } }]);
      expect(call(index)(), header).toHaveProperty("url");
    }
  });

  test("a source whose own entry holds no recording is not usable", () => {
    const index = tampered(
      PRODUCT.id,
      (op) => {
        delete (op as { recorded?: unknown }).recorded;
      },
      withDerived([{ header: "X-Token", from: { operation: PRODUCT.id, field: "a" } }]),
    );
    expect(refusal(call(index))).toContain(NOT_USABLE);
  });
});

describe("an index entry's derived parameters (behaviours 63 and 71)", () => {
  const LINES: RecordedOperation = {
    ...PRODUCT,
    id: "post-api-carts-p1-lines",
    read: false,
    method: "POST",
    path: "/api/carts/{p1}/lines",
    query: ["store"],
    body: { type: "json", fields: { form_key: "string", product: "number" } },
  };
  const FORM: RecordedOperation = {
    ...LINES,
    id: "post-api-forms",
    path: "/api/forms",
    body: { type: "form", fields: { form_key: "string" } },
  };
  const base = recordedIndex({ ...SHOP, operations: [PRODUCT, LINES, FORM] });
  const withParams = (params: unknown, id = LINES.id) =>
    tampered(
      id,
      (op) => {
        recordedOf(op).derivedParams = params;
      },
      base,
    );
  const call =
    (index: ApiIndex, id = LINES.id) =>
    () =>
      build(id, { args: { p1: "x1" }, body: { product: 1 } }, {}, index);
  const STORE = { storage: "shop.store", host: "www.shop.example" };

  test("a storage entry, whole or by a field of up to three names, on an own host", () => {
    for (const from of [STORE, { ...STORE, field: "a.b.c" }]) {
      const index = withParams([{ in: "query", name: "store", from }]);
      expect(call(index)().recorded?.params, JSON.stringify(from)).toEqual([
        { in: "query", name: "store", from },
      ]);
    }
  });

  test("a form's field may be one", () => {
    const index = withParams([{ in: "body", name: "form_key", from: { cookie: "f" } }], FORM.id);
    expect(build(FORM.id, { body: {} }, {}, index).recorded?.params?.map((d) => d.name)).toEqual([
      "form_key",
    ]);
  });

  test.each([
    ["a list that is not one", { in: "query", name: "store", from: { cookie: "c" } }],
    ["no object", [null]],
    ["no source", [{ in: "query", name: "store", from: null }]],
    ["no name", [{ in: "query", name: 5, from: { cookie: "c" } }]],
    [
      "a name twice",
      [
        { in: "query", name: "store", from: { cookie: "c" } },
        { in: "query", name: "store", from: { cookie: "d" } },
      ],
    ],
    ["a body field of no recorded body", [{ in: "body", name: "other", from: { cookie: "c" } }]],
    ["a place that is none", [{ in: "header", name: "store", from: { cookie: "c" } }]],
    ["a storage source with more keys", [{ in: "query", name: "store", from: { ...STORE, x: 1 } }]],
    [
      "a storage key that is none",
      [{ in: "query", name: "store", from: { ...STORE, storage: "a key" } }],
    ],
    [
      "a storage key that is no text",
      [{ in: "query", name: "store", from: { ...STORE, storage: 5 } }],
    ],
    [
      "a storage host of another site",
      [{ in: "query", name: "store", from: { ...STORE, host: "evil.example" } }],
    ],
    [
      "a storage host that is no text",
      [{ in: "query", name: "store", from: { ...STORE, host: 5 } }],
    ],
    [
      "a storage field that is no text",
      [{ in: "query", name: "store", from: { ...STORE, field: 5 } }],
    ],
    [
      "a storage field of four names",
      [{ in: "query", name: "store", from: { ...STORE, field: "a.b.c.d" } }],
    ],
    [
      "a storage field part that is no name",
      [{ in: "query", name: "store", from: { ...STORE, field: "a..b" } }],
    ],
  ])("%s is not usable", (_, params) => {
    expect(refusal(call(withParams(params)))).toContain(NOT_USABLE);
  });

  test("a GraphQL operation has none", () => {
    const index = tampered(SEARCH.id, (op) => {
      recordedOf(op).derivedParams = [];
    });
    expect(refusal(() => build(SEARCH.id, {}, {}, index))).toContain(NOT_USABLE);
  });
});

describe("an index entry's GraphQL shape, as a tampered index holds it", () => {
  const withShape = (change: Record<string, unknown> | null) =>
    tampered(SEARCH.id, (op) => {
      const rec = recordedOf(op);
      rec.graphql = change === null ? null : { ...(rec.graphql as object), ...change };
    });

  test.each([
    ["no shape", null],
    ["a name that is no text", { name: 5 }],
    ["a type that is no text", { type: 5 }],
    ["a type that is none", { type: "fragment" }],
    ["a hash that is no text", { hash: 5 }],
    ["a document that is no text", { document: 5 }],
    ["a transport the method does not match", { transport: "get" }],
  ])("%s is not usable", (_, change) => {
    expect(refusal(() => build(SEARCH.id, {}, {}, withShape(change)))).toContain(NOT_USABLE);
  });

  test("a path parameter is the only kind it may hold", () => {
    const index = tampered(SEARCH.id, (op) => {
      op.params = [{ name: "x", in: "query", required: false, type: "string" }] as never;
    });
    expect(refusal(() => build(SEARCH.id, {}, {}, index))).toContain(NOT_USABLE);
  });

  test("a subscription is never a read", () => {
    const index = tampered(SEARCH.id, (op) => {
      const rec = recordedOf(op);
      rec.graphql = { ...(rec.graphql as object), type: "subscription" };
      rec.read = true;
    });
    expect(refusal(() => build(SEARCH.id, {}, {}, index))).toContain(NOT_USABLE);
  });
});

describe("an index entry's path template (RA9)", () => {
  /** The fixture's index with the product entry changed by `change`. */
  const productChanged = (change: (op: Operation) => void): ApiIndex => ({
    ...INDEX,
    operations: INDEX.operations.map((o) => {
      if (o.id !== PRODUCT.id) return o;
      const copy = structuredClone(o);
      change(copy);
      return copy;
    }),
  });
  /** The names in braces in `path`, each once. */
  const namesIn = (path: string) => [
    ...new Set([...path.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!)),
  ];
  /**
   * The fixture's index with the product entry's path template set to `path`, and its path
   * parameters to the names the template holds, so that only the template's shape differs.
   */
  const withPath = (path: string) =>
    productChanged((op) => {
      op.path = path;
      op.params = [
        ...namesIn(path).map((name) => ({ name, in: "path", required: true, type: "string" })),
        ...op.params.filter((p) => p.in !== "path"),
      ] as never;
    });
  /** A value for each parameter the template names. */
  const argsFor = (path: string) => Object.fromEntries(namesIn(path).map((n) => [n, "fi"]));

  test("a template whose parameters are each a whole {pN} segment, in order, is used", () => {
    expect(build(PRODUCT.id, { args: { p1: "fi" } }, {}, withPath("/api/products/{p1}")).url).toBe(
      "https://shop.example/api/products/fi",
    );
    const index = recordedIndex({
      ...SHOP,
      operations: [{ ...PRODUCT, path: "/api/{p1}/products/{p2}" }],
    });
    expect(build(PRODUCT.id, { args: { p1: "fi", p2: 7 } }, {}, index).url).toBe(
      "https://shop.example/api/fi/products/7",
    );
  });

  test("a template whose parameters are not each a whole {pN} segment, in order, is not usable", () => {
    // "nothing was sent" is the recorded builder's own refusal: some of these shapes buildRequest
    // refuses later with another message, and the template is to be refused before any path
    // argument is read.
    for (const [what, path] of [
      ["a parameter followed by an extension", "/api/products/{p1}.json"],
      ["a parameter after literal text", "/api/products/x{p1}"],
      ["a parameter before literal text", "/api/products/{p1}x"],
      ["two parameters in one segment", "/api/products/{p1}{p2}"],
      ["a parameter not named pN", "/api/products/{id}"],
      ["parameters out of order", "/api/{p2}/products/{p1}"],
      ["the same parameter twice", "/api/{p1}/products/{p1}"],
      ["an opening brace alone", "/api/products/{p1"],
      ["a closing brace alone", "/api/products/p1}"],
      ["an empty pair of braces", "/api/products/{}"],
    ]) {
      const args = argsFor(path!);
      expect(
        refusal(() => build(PRODUCT.id, { args }, {}, withPath(path!))),
        what,
      ).toContain(NOT_USABLE);
    }
    const noText = productChanged((op) => {
      op.path = 5 as never;
    });
    expect(refusal(() => build(PRODUCT.id, { args: { p1: "fi" } }, {}, noText))).toContain(
      NOT_USABLE,
    );
  });
});
