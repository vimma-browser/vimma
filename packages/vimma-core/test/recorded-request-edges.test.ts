// The edges of a recorded call (docs/specs/recorded-apis.md behaviours 23, 26, 56, 61 and 63;
// security RA9) that recorded-request.test.ts and recorded-request-checks.test.ts leave open: the
// whole text of each refusal, the parts of an index entry that are checked one by one, where a
// fetched or kept value goes when the agent's arguments are null or not an object, and when the
// address an agent is told differs from the one sent.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { wrapUntrusted } from "../src/agent/agent.ts";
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
const BASKET = byId("post-api-basket-items");
const SEARCH = byId("api:query-SearchProducts");
const INDEX = recordedIndex(SHOP);
const HASH = SEARCH.graphql?.hash;

type Input = { args?: unknown; body?: unknown; fetched?: ReadonlyMap<string, string> };

const build = (operation: string, input: Input = {}, service: object = {}, index = INDEX) =>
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

/** An index of the fixture with `ops` in place of its operations. */
const indexOf = (...ops: RecordedOperation[]) => recordedIndex({ ...SHOP, operations: ops });

/** `base` with one operation's entry changed in place, as a tampered index would hold it. */
const tampered = (id: string, change: (op: Operation) => void, base: ApiIndex = INDEX) => ({
  ...base,
  operations: base.operations.map((o) => {
    if (o.id !== id) return o;
    const copy = structuredClone(o);
    change(copy);
    return copy;
  }),
});
const recordedOf = (op: Operation) => op.recorded as unknown as Record<string, unknown>;
const graphqlOf = (op: Operation) => recordedOf(op).graphql as Record<string, unknown>;
const notUsable = (id: string) =>
  `the index entry of ${id} is not usable; nothing was sent. Tell the user to record shop again`;

describe("each refusal's whole text", () => {
  test("an operation the service does not hold", () => {
    expect(refusal(() => build("get-api-nothing"))).toBe(
      'shop has no operation "get-api-nothing": search with vimma_api_find, or use the ' +
        "service's pages",
    );
  });

  test("an entry that is not usable, and one that cannot be called", () => {
    const broken = tampered(PRODUCT.id, (op) => (recordedOf(op).bodyFields = "id"));
    expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, {}, broken))).toBe(
      notUsable(PRODUCT.id),
    );
    const thin = tampered(PRODUCT.id, (op) => (recordedOf(op).callable = false));
    expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, {}, thin))).toBe(
      `${PRODUCT.id} cannot be called: Vimma recorded too little of it to send it again; use ` +
        "the site's pages",
    );
  });

  test("a kept value that is not usable", () => {
    expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, { headers: "X-A" }))).toBe(
      "a kept value of shop is not usable; nothing was sent. Tell the user to check the " +
        "[headers] and [defaults] of its file",
    );
  });

  test("a body field the recording does not hold, with its fields or with none", () => {
    expect(refusal(() => build(BASKET.id, { body: { colour: "red" } }))).toBe(
      `body.colour is not a field Vimma recorded for ${BASKET.id}; its fields, as recorded:\n` +
        wrapUntrusted("productId, quantity"),
    );
    expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 }, body: { colour: "red" } }))).toBe(
      `body.colour is not a field Vimma recorded for ${PRODUCT.id}; it has none`,
    );
  });

  test("a field whose name cannot be shown is named by its place", () => {
    expect(refusal(() => build(BASKET.id, { body: { "colour name": "red" } }))).toMatch(
      new RegExp(`^a body field is not a field Vimma recorded for ${BASKET.id}; its fields`),
    );
    const list = tampered(BASKET.id, (op) => (op.body!.list = true));
    expect(
      refusal(() =>
        build(BASKET.id, { body: [{ productId: 1 }, { "colour name": "red" }] }, {}, list),
      ),
    ).toMatch(
      new RegExp(`^a field of body\\[1\\] is not a field Vimma recorded for ${BASKET.id};`),
    );
  });

  test("a form's value that is null, or an object under a name that cannot be shown", () => {
    const form = tampered(BASKET.id, (op) => {
      op.body!.media = "form";
      op.body!.contentType = "application/x-www-form-urlencoded";
      recordedOf(op).bodyFields = ["productId", "colour name"];
    });
    expect(refusal(() => build(BASKET.id, { body: { productId: null } }, {}, form))).toBe(
      "body.productId is a string, a number or a boolean in a form",
    );
    expect(refusal(() => build(BASKET.id, { body: { "colour name": {} } }, {}, form))).toBe(
      "a body field is a string, a number or a boolean in a form",
    );
  });

  test("a GraphQL argument whose name cannot be shown", () => {
    expect(refusal(() => build(SEARCH.id, { args: { "first page": 1 } }))).toBe(
      `an argument with an unusable name is not a parameter of ${SEARCH.id}; it has none`,
    );
  });
});

describe("the site", () => {
  test("a local name is no site, though it is written as a host name", () => {
    expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, { site: "printer.local" }))).toBe(
      "the site of shop is not usable; nothing was sent",
    );
  });
});

describe("an index entry, checked part by part", () => {
  const args = { args: { p1: 1 } };

  test("a HEAD with a body is not usable", () => {
    const head = tampered(PRODUCT.id, (op) => {
      op.method = "HEAD";
      op.body = structuredClone(INDEX.operations.find((o) => o.id === BASKET.id)!.body);
    });
    expect(refusal(() => build(PRODUCT.id, args, {}, head))).toBe(notUsable(PRODUCT.id));
  });

  test("an entry that lists no header names is usable", () => {
    const bare = tampered(PRODUCT.id, (op) => delete recordedOf(op).headers);
    expect(build(PRODUCT.id, args, {}, bare).url).toBe("https://shop.example/api/products/1");
  });

  test("a header the shape names goes only with a kept value of that name", () => {
    const named = tampered(PRODUCT.id, (op) => (recordedOf(op).headers = ["S"]));
    expect(build(PRODUCT.id, args, {}, named)).not.toHaveProperty("headers");
    expect(build(PRODUCT.id, args, { headers: [["S", "t"]] }, named).headers).toEqual([["S", "t"]]);
  });

  test("a kept Accept may list several media ranges", () => {
    const accept = "application/json,text/plain";
    const listed = tampered(PRODUCT.id, (op) => (recordedOf(op).accept = accept));
    expect(build(PRODUCT.id, args, {}, listed).recorded?.accept).toBe(accept);
  });

  test("a derived value read from a field names the operation and the field, and nothing else", () => {
    const extra = tampered(BASKET.id, (op) => {
      recordedOf(op).derived = [
        { header: "X-CSRF-Token", from: { operation: PRODUCT.id, field: "id", also: "x" } },
      ];
    });
    expect(refusal(() => build(BASKET.id, {}, {}, extra))).toBe(notUsable(BASKET.id));
  });

  describe("a derived parameter's place", () => {
    const derivedParam = (id: string, d: object, change: (op: Operation) => void = () => {}) =>
      tampered(id, (op) => {
        recordedOf(op).derivedParams = [{ ...d, from: { cookie: "c" } }];
        change(op);
      });

    test("a path parameter is not a query parameter", () => {
      const index = derivedParam(PRODUCT.id, { in: "query", name: "p1" });
      expect(refusal(() => build(PRODUCT.id, args, {}, index))).toBe(notUsable(PRODUCT.id));
    });

    test("a body field is in the body, not in a header", () => {
      const index = derivedParam(BASKET.id, { in: "header", name: "productId" });
      expect(refusal(() => build(BASKET.id, {}, {}, index))).toBe(notUsable(BASKET.id));
    });

    test("a body field needs a JSON or form body", () => {
      const other = derivedParam(BASKET.id, { in: "body", name: "productId" }, (op) => {
        op.body!.media = "other";
      });
      expect(refusal(() => build(BASKET.id, {}, {}, other))).toBe(notUsable(BASKET.id));
      const none = derivedParam(PRODUCT.id, { in: "body", name: "id" });
      expect(refusal(() => build(PRODUCT.id, args, {}, none))).toBe(notUsable(PRODUCT.id));
    });

    test("a name that is no string is not usable, even one the body fields hold", () => {
      const index = derivedParam(BASKET.id, { in: "body", name: 1 }, (op) => {
        recordedOf(op).bodyFields = [...(recordedOf(op).bodyFields as unknown[]), 1];
      });
      expect(refusal(() => build(BASKET.id, {}, {}, index))).toBe(notUsable(BASKET.id));
    });
  });
});

describe("a GraphQL entry, checked part by part", () => {
  const get = tampered(SEARCH.id, (op) => {
    op.method = "GET";
    op.body = null;
    graphqlOf(op).transport = "get";
  });

  test("a name or a hash that is not a string is not usable", () => {
    const name = tampered(SEARCH.id, (op) => (graphqlOf(op).name = ["SearchProducts"]));
    expect(refusal(() => build(SEARCH.id, {}, {}, name))).toBe(notUsable(SEARCH.id));
    const hash = tampered(SEARCH.id, (op) => (graphqlOf(op).hash = [HASH]));
    expect(refusal(() => build(SEARCH.id, {}, {}, hash))).toBe(notUsable(SEARCH.id));
  });

  test("a transport other than POST or GET is not usable, whatever the method", () => {
    const put = tampered(SEARCH.id, (op) => (graphqlOf(op).transport = "put"), get);
    expect(refusal(() => build(SEARCH.id, {}, {}, put))).toBe(notUsable(SEARCH.id));
  });

  test("a body recorded as a list is not usable", () => {
    const list = tampered(SEARCH.id, (op) => (op.body!.list = true));
    expect(refusal(() => build(SEARCH.id, {}, {}, list))).toBe(notUsable(SEARCH.id));
  });

  test("each path parameter is the agent's", () => {
    const two = tampered(SEARCH.id, (op) => {
      op.path = "/graphql/{p1}/{p2}";
      op.params = [
        { name: "p1", in: "path", required: true, type: "string" },
        { name: "p2", in: "path", required: true, type: "string" },
      ];
    });
    expect(build(SEARCH.id, { args: { p1: "a", p2: "b" } }, {}, two).url).toBe(
      "https://api.shop.example/graphql/a/b",
    );
  });

  test("variables that are no JSON are refused by GET", () => {
    expect(refusal(() => build(SEARCH.id, { body: { first: 1n } }, {}, get))).toBe(
      "body is not JSON",
    );
  });

  test("a kept Content-Type goes with a POST, and makes a GET not usable", () => {
    const type = "application/json;charset=utf-8";
    const post = tampered(SEARCH.id, (op) => (recordedOf(op).contentType = type));
    expect(build(SEARCH.id, {}, {}, post).contentType).toBe(type);
    const typed = tampered(SEARCH.id, (op) => (recordedOf(op).contentType = type), get);
    expect(refusal(() => build(SEARCH.id, {}, {}, typed))).toBe(notUsable(SEARCH.id));
  });

  test("by POST its body is JSON, whatever the entry says of a REST body", () => {
    const type = "application/json;charset=utf-8";
    for (const body of [
      null,
      { media: "json" as const, contentType: "text/plain;charset=UTF-8" },
    ]) {
      const index = tampered(SEARCH.id, (op) => {
        op.body = body && { ...op.body!, ...body };
        recordedOf(op).contentType = type;
      });
      expect(build(SEARCH.id, {}, {}, index).contentType, JSON.stringify(body)).toBe(type);
    }
  });
});

describe("a kept Content-Type (behaviour 56)", () => {
  const FORM = "application/x-www-form-urlencoded";

  test("a form's is used, and a GET's, which sends no body, is not usable", () => {
    const form = tampered(BASKET.id, (op) => {
      op.body!.media = "form";
      op.body!.contentType = FORM;
      recordedOf(op).contentType = FORM;
    });
    expect(build(BASKET.id, { body: { productId: 1 } }, {}, form).contentType).toBe(FORM);
    const read = tampered(PRODUCT.id, (op) => (recordedOf(op).contentType = FORM));
    expect(refusal(() => build(PRODUCT.id, { args: { p1: 1 } }, {}, read))).toBe(
      notUsable(PRODUCT.id),
    );
  });

  test("a kept type that is null is not usable", () => {
    const index = tampered(BASKET.id, (op) => (recordedOf(op).contentType = null));
    expect(refusal(() => build(BASKET.id, { body: { productId: 1 } }, {}, index))).toBe(
      notUsable(BASKET.id),
    );
  });

  test("a call that sends no body names no type", () => {
    const type = "application/json;charset=utf-8";
    const index = tampered(BASKET.id, (op) => (recordedOf(op).contentType = type));
    const req = build(BASKET.id, {}, {}, index);
    expect([req.body, req.contentType]).toEqual([null, null]);
    expect(req.recorded).not.toHaveProperty("contentType");
  });
});

describe("a path argument beside an entry of the same id", () => {
  test("another entry with the operation's id is the operation itself, never another", () => {
    // readDescription refuses two operations of one id; an index may still list one twice.
    const twin = structuredClone(INDEX.operations.find((o) => o.id === PRODUCT.id)!);
    twin.path = "/api/products/sale";
    const index = { ...INDEX, operations: [...INDEX.operations, twin] };
    expect(build(PRODUCT.id, { args: { p1: "sale" } }, {}, index).url).toBe(
      "https://shop.example/api/products/sale",
    );
  });
});

describe("whether the agent chose a value (decision 58)", () => {
  const LIST: RecordedOperation = { ...PRODUCT, id: "get-api-list", path: "/api/list" };
  const index = indexOf(LIST, BASKET);

  test("an empty list of a query parameter, or an empty body, is no value", () => {
    expect(build(LIST.id, { args: { lang: [] } }, {}, index).recorded).not.toHaveProperty(
      "agentArgs",
    );
    expect(build(BASKET.id, { body: {} }, {}, index).recorded).not.toHaveProperty("agentArgs");
  });
});

// Behaviour 63: the values Vimma fetched fill in what the agent left out, when its arguments and
// body are objects, null or left out; anything else is refused as it is without them.
describe("a fetched value and the agent's arguments", () => {
  const CART: RecordedOperation = {
    ...PRODUCT,
    id: "get-api-cart",
    path: "/api/cart",
    query: [],
    reply: { cartId: "string" },
  };
  const LINES: RecordedOperation = {
    ...BASKET,
    id: "post-api-carts-p1-lines",
    derived: [],
    headers: [],
    path: "/api/carts/{p1}/lines",
    query: ["store"],
    body: { type: "json", fields: { form_key: "string", product: "number" } },
    derivedParams: [
      { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ],
  };
  const index = indexOf(CART, LINES);
  const FETCHED = new Map([
    ["path p1", "c1"],
    ["query store", "s1"],
    ["body form_key", "k1"],
  ]);
  const add = (input: Input) => build(LINES.id, input, {}, index);

  test("null arguments and a null body are filled in", () => {
    const req = add({ args: null, body: null, fetched: FETCHED });
    expect(req.url).toBe("https://shop.example/api/carts/c1/lines?store=s1");
    expect(JSON.parse(req.body ?? "")).toEqual({ form_key: "k1" });
  });

  test("arguments or a body that are no object are refused, not replaced", () => {
    expect(refusal(() => add({ args: "c1", body: { product: 1 }, fetched: FETCHED }))).toBe(
      "args is an object of parameters",
    );
    expect(refusal(() => add({ args: {}, body: "k1", fetched: FETCHED }))).toBe(
      "body is an object",
    );
  });

  test("a fetched path value alone is named in the address the agent is told", () => {
    const fetched = new Map([["path p1", "c1"]]);
    const req = add({ args: { store: "s2" }, body: { form_key: "k2" }, fetched });
    expect(req.url).toBe("https://shop.example/api/carts/c1/lines?store=s2");
    expect(req.recorded?.agentUrl).toBe("https://shop.example/api/carts/{p1}/lines?store=s2");
  });

  test("a fetched body field leaves the address as it is sent", () => {
    const fetched = new Map([["body form_key", "k1"]]);
    const req = add({ args: { p1: "c2", store: "s2" }, body: { product: 1 }, fetched });
    expect(req.recorded?.fetched?.map((f) => f.name)).toEqual(["form_key"]);
    expect(req.recorded).not.toHaveProperty("agentUrl");
  });
});

// Behaviour 61: a kept default fills a parameter of its name the agent left out, never one that
// is derived (behaviour 63), and only where the agent's arguments are an object, null or none.
describe("a kept default", () => {
  const FIND: RecordedOperation = {
    ...BASKET,
    id: "post-api-find",
    derived: [],
    headers: [],
    path: "/api/find",
    query: ["lang", "store"],
    body: { type: "json", fields: { lang: "string", q: "string", page: "number" } },
    derivedParams: [
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "lang", from: { cookie: "shop_lang" } },
    ],
  };
  const index = indexOf(FIND);
  const defaults = { defaults: [["lang", "fi"]] };
  const find = (input: Input, service: object = defaults) => build(FIND.id, input, service, index);

  test("a query parameter that shares its name with a derived body field takes it", () => {
    const fetched = new Map([
      ["query store", "s1"],
      ["body lang", "en"],
    ]);
    const req = find({ body: { q: "oat" }, fetched });
    expect(req.url).toBe("https://shop.example/api/find?lang=fi&store=s1");
    expect(JSON.parse(req.body ?? "")).toEqual({ q: "oat", lang: "en" });
    expect(req.recorded?.filled).toEqual(["lang"]);
  });

  test("a derived body field takes none, also while it is pending", () => {
    const req = find({ args: { store: "s1" }, body: { q: "oat" } });
    expect(JSON.parse(req.body ?? "")).toEqual({ q: "oat" });
    expect(req.recorded?.pending?.map((d) => d.name)).toEqual(["lang"]);
    expect(req.recorded?.filled).toEqual(["lang"]);
  });

  test("null arguments and a null body are filled in", () => {
    const page = { defaults: [["page", 2]] };
    const args = find({ args: null, body: { q: "x" } }, defaults);
    expect(args.url).toBe("https://shop.example/api/find?lang=fi");
    expect(JSON.parse(find({ args: { store: "s" }, body: null }, page).body ?? "")).toEqual({
      page: 2,
    });
  });

  test("arguments or a body that are no object are refused, not replaced", () => {
    expect(refusal(() => find({ args: "x", body: { q: "x" } }))).toBe(
      "args is an object of parameters",
    );
    const page = { defaults: [["page", 2]] };
    expect(refusal(() => find({ args: { store: "s" }, body: "x" }, page))).toBe(
      "body is an object",
    );
  });

  test("a body field it fills is not in the address the agent is told", () => {
    const req = find({ args: { store: "s" }, body: { q: "x" } }, { defaults: [["page", 2]] });
    expect(req.recorded?.filled).toEqual(["page"]);
    expect(req.recorded).not.toHaveProperty("agentUrl");
  });

  describe("in a GraphQL call", () => {
    const first = { defaults: [["first", 10]] };

    test("by POST, a variable it fills is in the body, not the address", () => {
      const req = build(SEARCH.id, { body: { term: "oat" } }, first);
      expect(JSON.parse(req.body ?? "").variables).toEqual({ term: "oat", first: 10 });
      expect(req.recorded?.filled).toEqual(["first"]);
      expect(req.recorded).not.toHaveProperty("agentUrl");
    });

    const get = tampered(SEARCH.id, (op) => {
      op.method = "GET";
      op.body = null;
      graphqlOf(op).transport = "get";
    });

    test("by GET, the address the agent is told holds it as [recorded], and the rest as sent", () => {
      const req = build(SEARCH.id, { body: { term: "oat" } }, first, get);
      const told = new URL(req.recorded?.agentUrl ?? "");
      const sent = new URL(req.url);
      expect([...told.searchParams.keys()]).toEqual(["operationName", "variables", "extensions"]);
      expect(told.searchParams.get("operationName")).toBe("SearchProducts");
      expect(JSON.parse(told.searchParams.get("variables") ?? "")).toEqual({
        term: "oat",
        first: "[recorded]",
      });
      expect(told.searchParams.get("extensions")).toBe(sent.searchParams.get("extensions"));
    });

    test("by GET without one, the address is told as it is sent", () => {
      expect(build(SEARCH.id, { body: { term: "oat" } }, {}, get).recorded).not.toHaveProperty(
        "agentUrl",
      );
    });
  });
});

describe("a path argument as a server routes it", () => {
  const ADD: RecordedOperation = {
    ...PRODUCT,
    id: "get-api-products-add-x",
    path: "/api/products/add-x",
  };
  const UNDEFINED: RecordedOperation = {
    ...PRODUCT,
    id: "get-api-products-undefined",
    path: "/api/products/undefined",
  };
  const index = indexOf(PRODUCT, ADD, UNDEFINED);

  test("an extension comes off only at the end of a segment", () => {
    expect(refusal(() => build(PRODUCT.id, { args: { p1: "add-x.js" } }, {}, index))).toContain(
      "is a segment of another operation",
    );
    expect(build(PRODUCT.id, { args: { p1: "add.js-x" } }, {}, index).url).toBe(
      "https://shop.example/api/products/add.js-x",
    );
  });

  test("a value is read decoded twice at most, as the recorder decodes a segment", () => {
    // `ad%252564-x` decodes to `ad%2564-x`, then `ad%64-x`; only a third decoding makes `add-x`.
    expect(build(PRODUCT.id, { args: { p1: "ad%252564-x" } }, {}, index).url).toBe(
      "https://shop.example/api/products/ad%25252564-x",
    );
    expect(refusal(() => build(PRODUCT.id, { args: { p1: "ad%2564-x" } }, {}, index))).toContain(
      "is a segment of another operation",
    );
  });

  test("an argument left out is missing, not the text undefined", () => {
    expect(refusal(() => build(PRODUCT.id, { args: { lang: "fi" } }, {}, index))).toContain(
      "needs parameters",
    );
  });
});
