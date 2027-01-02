// The shapes of a recording's requests (docs/specs/recorded-apis.md behaviours 7 and 9 to 12,
// decision 5): what an observed request leaves in the recorded description, and that no value of
// it ever does.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import {
  RecordingShapes,
  isJsonType,
  mergeShapes,
  operationId,
  shapeOf,
} from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import { descriptionText, readDescription } from "../src/api/recorded-description.ts";
import { LINEAR_GROWTH, budget, flat, growth } from "./budget.ts";
import type { RecordedOperation } from "../src/api/recorded-description.ts";

const SITE = "shop.example";
const DAY = "2026-12-03";

/** One observed request with a JSON reply, on the site, made by a page of the site. */
function obs(over: Partial<Observation> = {}): Observation {
  return {
    method: "GET",
    url: "https://shop.example/api/products/17?lang=fi",
    pageHost: "shop.example",
    requestHeaders: [
      ["Accept", "application/json"],
      ["Cookie", "session=abc"],
    ],
    requestContentType: "",
    requestBody: null,
    status: 200,
    replyContentType: "application/json; charset=utf-8",
    replyBody: JSON.stringify({
      id: 17,
      name: "Oat drink",
      price: { amount: 1.5, currency: "EUR" },
    }),
    paymentSignal: false,
    ...over,
  };
}

function record(...observations: Observation[]) {
  const shapes = new RecordingShapes({ site: SITE });
  for (const o of observations) shapes.observe(o);
  return shapes;
}

const ops = (shapes: RecordingShapes) => shapes.description(DAY).operations;
const byId = (shapes: RecordingShapes, id: string): RecordedOperation => {
  const op = ops(shapes).find((o) => o.id === id);
  if (!op) throw new Error(`no ${id} in ${ops(shapes).map((o) => o.id)}`);
  return op;
};

describe("isJsonType", () => {
  test.each([
    ["application/json", true],
    ["application/json; charset=utf-8", true],
    ["Application/JSON", true],
    ["application/problem+json", true],
    ["application/vnd.api+json;v=2", true],
    ["text/json", false],
    ["text/html", false],
    ["application/jsonp", false],
    ["", false],
  ])("%s is %s", (type, json) => {
    expect(isJsonType(type)).toBe(json);
  });
});

describe("shapeOf", () => {
  test("names and JSON types, no values", () => {
    expect(shapeOf({ a: 1, b: "x", c: true, d: null, e: [1, 2], f: { g: "y" } })).toEqual({
      a: "number",
      b: "string",
      c: "boolean",
      d: "null",
      e: ["number"],
      f: { g: "string" },
    });
  });

  test("three levels, then plain object and array", () => {
    const deep = { one: { two: { three: { four: 1 }, list: [1] } } };
    expect(shapeOf(deep)).toEqual({ one: { two: { three: "object", list: "array" } } });
  });

  test("an array is the merged shape of its elements; an empty one is plain", () => {
    expect(shapeOf([{ a: 1 }, { a: null, b: "x" }])).toEqual([{ a: "number|null", b: "string" }]);
    expect(shapeOf({ list: [] })).toEqual({ list: "array" });
  });

  test("a map whose names are data is the plain object (gap G6)", () => {
    expect(shapeOf({ byEmail: { "ann@example.com": 1 } })).toEqual({ byEmail: "object" });
    expect(shapeOf({ byId: { "123": 1 } })).toEqual({ byId: "object" });
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i]));
    expect(shapeOf({ many })).toEqual({ many: "object" });
    expect(shapeOf(many)).toBe("object");
  });

  test("__proto__, constructor and prototype are not names: the object is plain", () => {
    expect(shapeOf(JSON.parse('{"__proto__": {"x": 1}}'))).toBe("object");
    expect(shapeOf({ a: { prototype: 1 } })).toEqual({ a: "object" });
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});

describe("mergeShapes", () => {
  test("types join in JsonType order", () => {
    expect(mergeShapes("null", "string")).toBe("string|null");
    expect(mergeShapes("string|null", "number")).toBe("string|number|null");
    expect(mergeShapes("number", "number")).toBe("number");
  });

  test("maps join their names; arrays their elements", () => {
    expect(mergeShapes({ a: "number" }, { a: "string", b: "null" })).toEqual({
      a: "string|number",
      b: "null",
    });
    expect(mergeShapes(["number"], ["string"])).toEqual(["string|number"]);
  });

  test("a map and a type, or a map and an array, are plain types", () => {
    expect(mergeShapes({ a: "number" }, "null")).toBe("null|object");
    expect(mergeShapes(["number"], "string")).toBe("string|array");
    expect(mergeShapes({ a: "number" }, ["number"])).toBe("object|array");
  });

  test("a merge past the name limit is the plain object", () => {
    const half = (from: number) =>
      Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${from + i}`, "number"]));
    expect(mergeShapes(half(0), half(40))).toBe("object");
  });
});

describe("operationId", () => {
  const rest = (method: string, host: string, path: string) =>
    operationId({ kind: "rest", method, host, path }, SITE);

  test("REST: method and path words; the site and www have no prefix", () => {
    expect(rest("GET", "shop.example", "/api/products/{p1}")).toBe("get-api-products-p1");
    expect(rest("POST", "www.shop.example", "/api/basket/items")).toBe("post-api-basket-items");
    expect(rest("GET", "api.shop.example", "/v_2/{p1}/x/{p2}")).toBe("api:get-v_2-p1-x-p2");
    expect(rest("GET", "a.b.shop.example", "/")).toBe("a.b:get");
  });

  test("GraphQL: type and name; unknown type reads graphql", () => {
    const gql = (type: string, host = SITE) =>
      operationId(
        {
          kind: "graphql",
          method: "POST",
          host,
          path: "/graphql",
          graphql: { name: "SearchProducts", type } as never,
        },
        SITE,
      );
    expect(gql("query", "api.shop.example")).toBe("api:query-SearchProducts");
    expect(gql("mutation")).toBe("mutation-SearchProducts");
    expect(gql("unknown")).toBe("graphql-SearchProducts");
  });

  test("a long id is cut at 91 and ended with a hash; the same every time", () => {
    const path =
      "/" + Array.from({ length: 12 }, (_, i) => `segment_${"abcdefghijkl"[i]}`).join("/");
    const id = rest("GET", SITE, path);
    expect(id).toHaveLength(100);
    const words = "get-" + path.slice(1).replaceAll("/", "-");
    expect(id.slice(0, 91)).toBe(words.slice(0, 91));
    expect(id.slice(91)).toMatch(/^-[0-9a-f]{8}$/);
    expect(rest("GET", SITE, path)).toBe(id);
    expect(rest("GET", SITE, path + "/x")).not.toBe(id);
    expect(id).toMatch(/^[\w./:-]{1,100}$/);
  });
});

describe("RecordingShapes: what is observed (behaviour 7)", () => {
  test.each([
    ["http", obs({ url: "http://shop.example/api/products/1" })],
    ["another site", obs({ url: "https://evilshop.example/api/products/1" })],
    ["a page of another site", obs({ pageHost: "other.example" })],
    ["a non-default port", obs({ url: "https://shop.example:8443/api/products/1" })],
    ["user info", obs({ url: "https://u:p@shop.example/api/products/1" })],
    ["an HTML reply", obs({ replyContentType: "text/html", replyBody: "<p>hi</p>" })],
    ["a method outside HTTP's usual", obs({ method: "PROPFIND" })],
    ["a bad url", obs({ url: "not a url" })],
    ["an empty segment", obs({ url: "https://shop.example//api/x" })],
  ])("%s is ignored", (_, o) => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(o)).toBe("ignored");
    expect(shapes.observed).toBe(0);
    expect(shapes.operations).toBe(0);
  });

  test("a JSON object or array under a text or script type is read as JSON", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const replyContentType of [
      "text/plain; charset=utf-8",
      "application/javascript",
      "text/javascript",
      "application/x-javascript",
      "text/json",
    ]) {
      expect(shapes.observe(obs({ replyContentType })), replyContentType).toBe("seen");
    }
    const list = obs({
      url: "https://shop.example/api/suggest?q=oat",
      replyContentType: "text/plain",
      replyBody: ' \n[{"name":"Oat drink"}]',
    });
    expect(shapes.observe(list)).toBe("seen");
    expect(byId(shapes, "get-api-suggest")).toMatchObject({
      replyTop: "array",
      reply: {},
      query: ["q"],
    });
    expect(byId(shapes, "get-api-products-p1").replyAlways).toEqual(["id", "name", "price"]);
  });

  test.each([
    ["HTML holding JSON", "text/html", '{"a":1}'],
    ["an image", "image/png", '{"a":1}'],
    ["no type", "", '{"a":1}'],
    ["XML", "application/xml", '{"a":1}'],
    ["text that is not JSON", "text/plain", "Deliveries resume on Monday."],
    ["a JSON string", "text/plain", '"oat"'],
    ["a JSON number", "application/javascript", "42"],
    ["script", "application/javascript", 'callback({"a":1})'],
    ["a body over the limit", "text/plain", null],
    ["a body past the bound", "text/plain", `[${"1,".repeat(300_000)}1]`],
  ])("%s under a text type is ignored", (_, replyContentType, replyBody) => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(obs({ replyContentType, replyBody }))).toBe("ignored");
  });

  test("whatever the page sent, observe never throws", async () => {
    const shapes = new RecordingShapes({ site: SITE });
    await fc.assert(
      fc.property(fc.anything(), fc.anything(), fc.anything(), (a, b, c) => {
        const o = { ...obs(), method: a, url: b, requestBody: c, requestHeaders: c } as never;
        expect(["seen", "excluded", "ignored"]).toContain(shapes.observe(o));
        expect(["seen", "excluded", "ignored"]).toContain(shapes.observe(a as never));
      }),
    );
    expect(() => shapes.description(DAY)).not.toThrow();
  });

  test("a seen request counts as observed and as one operation", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(obs())).toBe("seen");
    expect(shapes.observe(obs({ url: "https://shop.example/api/products/18" }))).toBe("seen");
    expect(shapes.observed).toBe(2);
    expect(shapes.operations).toBe(1);
  });
});

describe("RecordingShapes: path templates (behaviour 9)", () => {
  test("letters, - and _ stay literal; everything else is a parameter", () => {
    const shapes = record(
      obs({ url: "https://shop.example/api/products/17" }),
      obs({ url: "https://shop.example/api/x2/item-list/ab12cd" }),
      obs({ url: "https://shop.example/api/x/" + "a".repeat(33) }),
      obs({ url: "https://shop.example/api/a%20b/name" }),
    );
    expect(
      ops(shapes)
        .map((o) => o.path)
        .sort(),
    ).toEqual(["/api/products/{p1}", "/api/x/{p1}", "/api/{p1}/item-list/{p2}", "/api/{p1}/name"]);
  });

  test("an API version stays literal: v and a number, with up to two dotted parts", () => {
    const shapes = record(
      obs({ url: "https://shop.example/api/v5/product/953417" }),
      obs({ url: "https://shop.example/api/v1.3/stores/N106", replyBody: '{"stores":[]}' }),
      obs({ url: "https://shop.example/V2/cart/ab12", replyBody: '{"lines":[]}' }),
      obs({ url: "https://shop.example/api/v1234/x", replyBody: '{"x":1}' }),
      obs({ url: "https://shop.example/api/v1.2.3.4/y", replyBody: '{"y":1}' }),
      obs({ url: "https://shop.example/api/v/z", replyBody: '{"z":1}' }),
    );
    expect(
      ops(shapes)
        .map((o) => o.path)
        .sort(),
    ).toEqual([
      "/V2/cart/{p1}",
      "/api/v/z",
      "/api/v1.3/stores/{p1}",
      "/api/v5/product/{p1}",
      "/api/{p1}/x",
      "/api/{p1}/y",
    ]);
    expect(byId(shapes, "get-api-v5-product-p1").path).toBe("/api/v5/product/{p1}");
    expect(byId(shapes, "get-api-v1.3-stores-p1").path).toBe("/api/v1.3/stores/{p1}");
  });

  test("versions are literals like the others: three at one place become a parameter (G1)", () => {
    const at = (v: string) => obs({ url: `https://shop.example/api/${v}/products/1` });
    expect(ops(record(at("v1"), at("v2"))).map((o) => o.path)).toEqual([
      "/api/v1/products/{p1}",
      "/api/v2/products/{p1}",
    ]);
    expect(ops(record(at("v1"), at("v2"), at("v3"))).map((o) => o.path)).toEqual([
      "/api/{p1}/products/{p2}",
    ]);
  });

  test("the fixture's product read, whole", () => {
    const shapes = record(
      obs(),
      obs({ url: "https://shop.example/api/products/18?lang=sv" }),
      obs({ url: "https://shop.example/api/products/19" }),
      obs({ url: "https://shop.example/api/products/20?lang=fi" }),
    );
    expect(shapes.description(DAY)).toEqual({
      format: 1,
      site: SITE,
      recorded: DAY,
      excluded: 0,
      dropped: 0,
      operations: [
        {
          id: "get-api-products-p1",
          kind: "rest",
          read: true,
          callable: true,
          method: "GET",
          host: SITE,
          from: SITE,
          path: "/api/products/{p1}",
          query: ["lang"],
          headers: [],
          // The fixture's script sets Accept: application/json (behaviour 56).
          accept: "application/json",
          body: null,
          status: 200,
          replyTop: "object",
          reply: { id: "number", name: "string", price: { amount: "number", currency: "string" } },
          replyAlways: ["id", "name", "price"],
          seen: 4,
          derived: [],
        },
      ],
    });
  });

  test("a literal seen with three values at one place becomes a parameter (gap G1)", () => {
    const at = (slug: string) =>
      obs({ url: `https://shop.example/api/category/${slug}/items`, replyBody: '{"items":[]}' });
    const two = record(at("dairy"), at("bread"));
    expect(ops(two).map((o) => o.path)).toEqual([
      "/api/category/bread/items",
      "/api/category/dairy/items",
    ]);
    const three = record(at("dairy"), at("bread"), at("fruit"), at("dairy"));
    expect(ops(three).map((o) => [o.path, o.seen])).toEqual([["/api/category/{p1}/items", 4]]);
    expect(three.operations).toBe(1);
  });

  // Behaviour 64, decision 64: right after an API version or `api`, a segment names a resource,
  // which a JSON:API site's siblings share their top-level names with (Verkkokauppa).
  const jsonApi = JSON.stringify({ data: [], included: [], meta: { total: 0 } });
  const sibling = (path: string, pageUrl = "https://shop.example/fi/etusivu") =>
    obs({ url: `https://search.shop.example${path}`, replyBody: jsonApi, pageUrl });

  test("siblings right after an API version or api stay literal when they are resources", () => {
    const versioned = record(
      sibling("/fi/api/v1/product-search?filter[q]=hiiri&page[size]=48&sort=-score"),
      sibling("/fi/api/v1/autocomplete?filter[q]=hii&sessionId=x"),
      sibling("/fi/api/v1/popular-search-terms?page[size]=5"),
      sibling("/fi/api/v1/product-search?filter[q]=hiiri&page[size]=48&sort=-score"),
    );
    expect(ops(versioned).map((o) => [o.id, o.path, o.seen])).toEqual([
      ["search:get-fi-api-v1-autocomplete", "/fi/api/v1/autocomplete", 1],
      ["search:get-fi-api-v1-popular-search-terms", "/fi/api/v1/popular-search-terms", 1],
      ["search:get-fi-api-v1-product-search", "/fi/api/v1/product-search", 2],
    ]);
    // The search's id is the one a recording that saw it alone gave it.
    expect(ops(record(sibling("/fi/api/v1/product-search?filter[q]=x"))).map((o) => o.id)).toEqual([
      "search:get-fi-api-v1-product-search",
    ]);
    const bare = record(
      sibling("/API/search?q=x"),
      sibling("/API/suggest?p=x"),
      sibling("/API/trending"),
    );
    expect(ops(bare).map((o) => o.path)).toEqual(["/API/search", "/API/suggest", "/API/trending"]);
    // One place further on, the rule of decision 42 alone decides.
    const deeper = record(
      sibling("/api/v1/users/alice?a=1"),
      sibling("/api/v1/users/bob?b=1"),
      sibling("/api/v1/users/carol"),
    );
    expect(ops(deeper).map((o) => o.path)).toEqual(["/api/v1/users/{p1}"]);
  });

  test("words right after an API version or api that are data still become a parameter", () => {
    // A search's words or user names come with the same query names, whatever the page.
    const typed = record(
      sibling("/api/v1/oat?page=1"),
      sibling("/api/v1/rye?page=1"),
      sibling("/api/v1/milk?page=1"),
    );
    expect(ops(typed).map((o) => o.path)).toEqual(["/api/v1/{p1}"]);
    const names = record(
      sibling("/v2/alice/repos"),
      sibling("/v2/bob/repos"),
      sibling("/v2/carol/repos"),
    );
    expect(ops(names).map((o) => o.path)).toEqual(["/v2/{p1}/repos"]);
    // With other query names, a word the page's address shows is data too: in its query or path.
    const shown = record(
      sibling("/api/oat?page=2", "https://shop.example/search?q=Oat+drink"),
      sibling("/api/rye", "https://shop.example/search?q=rye"),
      sibling("/api/milk?sort=price", "https://shop.example/search?q=milk"),
    );
    expect(ops(shown).map((o) => o.path)).toEqual(["/api/{p1}"]);
    const visited = record(
      sibling("/api/acme/projects?page=2", "https://shop.example/org/acme"),
      sibling("/api/globex/projects", "https://shop.example/org/globex"),
      sibling("/api/initech/projects?sort=name", "https://shop.example/org/initech"),
    );
    expect(ops(visited).map((o) => o.path)).toEqual(["/api/{p1}/projects"]);
    // Their address words are never kept.
    expect(JSON.stringify(visited.description(DAY))).not.toContain("globex");
  });

  test("one search paged or sorted, a hash route or a joined slug keeps no word literal", () => {
    // One sibling with a name more is not a form of its own for each word.
    const paged = record(
      sibling("/api/v1/oat"),
      sibling("/api/v1/rye"),
      sibling("/api/v1/milk?offset=20"),
    );
    expect(ops(paged).map((o) => o.path)).toEqual(["/api/v1/{p1}"]);
    // A hash route's words, and a slug's parts joined by - or _, show in the address too.
    const hashed = record(
      sibling("/api/oat?a=1", "https://shop.example/#/search?q=oat"),
      sibling("/api/rye?b=1", "https://shop.example/#/search/rye"),
      sibling("/api/milk", "https://shop.example/#/search;q=MILK"),
    );
    expect(ops(hashed).map((o) => o.path)).toEqual(["/api/{p1}"]);
    const joined = record(
      sibling("/api/oat-drink?a=1", "https://shop.example/search?q=oat+drink"),
      sibling("/api/rye_bread?b=1", "https://shop.example/search?q=rye%20bread"),
      sibling("/api/acme", "https://shop.example/org-acme"),
    );
    expect(ops(joined).map((o) => o.path)).toEqual(["/api/{p1}"]);
  });

  // Behaviour 64, decision 42: a list has no top-level names, so the merge reads its elements'.
  const listAt = (slug: string, reply: unknown) =>
    obs({
      url: `https://shop.example/api/v1/products/${slug}?products=1`,
      replyBody: JSON.stringify(reply),
    });

  test("siblings whose list replies hold other names stay apart with their literal segments", () => {
    const shapes = record(
      listAt("prices", [{ productId: 1, price: 1.5 }]),
      listAt("stock", [{ productId: 1, inStock: true }]),
      listAt("categories", [{ productId: 1, categories: [3] }]),
      listAt("user-data", [{ productId: 1, favourite: false }]),
      listAt("prices", [{ productId: 2, price: 2.5 }]),
    );
    expect(ops(shapes).map((o) => [o.id, o.path, o.seen])).toEqual([
      ["get-api-v1-products-categories", "/api/v1/products/categories", 1],
      ["get-api-v1-products-prices", "/api/v1/products/prices", 2],
      ["get-api-v1-products-stock", "/api/v1/products/stock", 1],
      ["get-api-v1-products-user-data", "/api/v1/products/user-data", 1],
    ]);
    // One name more or less is another shape: the names must be the same, not alike.
    const near = record(
      listAt("a", [{ id: 1, name: "x" }]),
      listAt("b", [{ id: 1, name: "x" }]),
      listAt("c", [{ id: 1, name: "x", extra: 1 }]),
    );
    expect(ops(near).map((o) => o.path)).toEqual([
      "/api/v1/products/a",
      "/api/v1/products/b",
      "/api/v1/products/c",
    ]);
  });

  test("siblings whose list replies hold the same names merge into a parameter", () => {
    const same = record(
      listAt("alice", [
        { id: 1, name: "x" },
        { name: "y", id: 2 },
      ]),
      listAt("bob", [{ name: "z", id: 3 }]),
      listAt("carol", [{ id: 4, name: "w" }]),
    );
    expect(ops(same).map((o) => [o.path, o.replyTop, o.seen])).toEqual([
      ["/api/v1/products/{p1}", "array", 3],
    ]);
    // The comparison adds no key to the description: a list reply's operation has an object's.
    const object = record(obs());
    expect(Object.keys(byId(same, "get-api-v1-products-p1")).sort()).toEqual(
      Object.keys(byId(object, "get-api-products-p1")).sort(),
    );
    // Elements without a named field compare as alike, whatever their type.
    const plain = record(listAt("alice", ["x"]), listAt("bob", [1, 2]), listAt("carol", [null]));
    expect(ops(plain).map((o) => o.path)).toEqual(["/api/v1/products/{p1}"]);
    // So do elements whose names read as data and are not kept, and a mix of maps and strings.
    const unkept = record(
      listAt("alice", [{ a1b2c3d4e5: 1 }]),
      listAt("bob", ["x"]),
      listAt("carol", [{ id: 1 }, "y"]),
    );
    expect(ops(unkept).map((o) => o.path)).toEqual(["/api/v1/products/{p1}"]);
    // The names compared are those every element of every request held, so a field that some
    // elements leave out (a post's image) keeps no user name literal.
    const optional = record(
      listAt("alice", [
        { id: 1, text: "x", image: "a.png" },
        { id: 2, text: "y" },
      ]),
      listAt("bob", [{ id: 3, text: "z" }]),
      listAt("carol", [{ id: 4, text: "w", image: "b.png" }]),
      listAt("carol", [{ id: 5, text: "v" }]),
    );
    expect(ops(optional).map((o) => [o.path, o.seen])).toEqual([["/api/v1/products/{p1}", 4]]);
  });

  test("an operation whose lists were empty joins siblings that agree, and only those", () => {
    const joins = record(
      listAt("alice", [{ id: 1, name: "x" }]),
      listAt("bob", []),
      listAt("carol", [{ id: 3, name: "z" }]),
      listAt("dave", []),
    );
    expect(ops(joins).map((o) => [o.path, o.seen])).toEqual([["/api/v1/products/{p1}", 4]]);
    // With two empty ones and one that held names, the three still make a parameter.
    const one = record(listAt("alice", []), listAt("bob", [{ id: 2 }]), listAt("carol", []));
    expect(ops(one).map((o) => o.path)).toEqual(["/api/v1/products/{p1}"]);
    // Lists that never held an element say nothing of a shape, so they agree with each other.
    const empty = record(listAt("alice", []), listAt("bob", []), listAt("carol", []));
    expect(ops(empty).map((o) => o.path)).toEqual(["/api/v1/products/{p1}"]);
    // Siblings that disagree keep the empty one apart too.
    const apart = record(
      listAt("prices", [{ productId: 1, price: 1.5 }]),
      listAt("stock", [{ productId: 1, inStock: true }]),
      listAt("labels", []),
      listAt("prices", [{ productId: 2, price: 2 }]),
      listAt("stock", [{ productId: 2, inStock: false }]),
      listAt("tags", []),
      listAt("badges", []),
    );
    expect(ops(apart).map((o) => o.path)).toEqual([
      "/api/v1/products/badges",
      "/api/v1/products/labels",
      "/api/v1/products/prices",
      "/api/v1/products/stock",
      "/api/v1/products/tags",
    ]);
  });

  test("a list and an object at one place stay apart, as replies of other types did", () => {
    const shapes = record(
      listAt("alice", [{ id: 1 }]),
      listAt("bob", { id: 2 }),
      listAt("carol", [{ id: 3 }]),
    );
    expect(ops(shapes).map((o) => o.path)).toEqual([
      "/api/v1/products/alice",
      "/api/v1/products/bob",
      "/api/v1/products/carol",
    ]);
  });

  test("literals of different replies, methods or other segments stay apart (gap G1)", () => {
    const shapes = record(
      obs({ url: "https://shop.example/api/products", replyBody: '{"items":[]}' }),
      obs({ url: "https://shop.example/api/basket", replyBody: '{"lines":[]}' }),
      obs({ url: "https://shop.example/api/account", replyBody: '{"name":"x"}' }),
      obs({ url: "https://shop.example/api/stores", replyBody: '{"items":[]}' }),
    );
    expect(ops(shapes).map((o) => o.path)).toEqual([
      "/api/account",
      "/api/basket",
      "/api/products",
      "/api/stores",
    ]);
  });
});

describe("RecordingShapes: names and types (behaviour 9)", () => {
  test("query names sorted and unique; script-set header names without values", () => {
    const shapes = record(
      obs({
        url: "https://shop.example/api/products/1?z=1&a=2&a=3",
        requestHeaders: [
          ["Accept", "*/*"],
          ["Cookie", "s=1"],
          ["Sec-Fetch-Mode", "cors"],
          ["User-Agent", "x"],
          ["Authorization", "Bearer secret"],
          ["X-CSRF-Token", "t0k3n"],
          ["Origin", "https://shop.example"],
        ],
      }),
      obs({
        url: "https://shop.example/api/products/2?m=1",
        requestHeaders: [["x-csrf-token", "t"]],
      }),
    );
    const op = byId(shapes, "get-api-products-p1");
    expect(op.query).toEqual(["a", "m", "z"]);
    expect(op.headers).toEqual(["Authorization", "X-CSRF-Token"]);
  });

  test("bracketed query names are kept as names; data inside the brackets is not", () => {
    const shapes = record(
      obs({
        url:
          "https://shop.example/api/products/1?filter[q]=oat&page[size]=20&page%5Bnumber%5D=2" +
          "&filter[price][gte]=1&ids[]=4&sort[a3f1c2e4-1b2c]=x&filter[order12345]=1&a[b=1" +
          "&q]=1&[x]=1&f[x]y=1&f[]=1&lang=fi",
      }),
    );
    expect(byId(shapes, "get-api-products-p1").query).toEqual([
      "filter[price][gte]",
      "filter[q]",
      "lang",
      "page[number]",
      "page[size]",
    ]);
  });

  test("a bracketed name is held to a plain name's rules as a whole: length, data, parts", () => {
    const long = `filter[${"a".repeat(60)}]`;
    const shapes = record(
      obs({
        url:
          `https://shop.example/api/products/1?${long}=1&p[ab12][cd34][ef56]=1` +
          "&a[b1][c2][d3]=1&a[b][c][d][e]=1&a[b][c][d]=1&lang=fi",
      }),
    );
    expect(byId(shapes, "get-api-products-p1").query).toEqual(["a[b][c][d]", "lang"]);
  });

  test("a query name the description cannot hold is not kept ($ of OData)", () => {
    const shapes = record(obs({ url: "https://shop.example/api/products/1?$top=5&lang=fi" }));
    expect(byId(shapes, "get-api-products-p1").query).toEqual(["lang"]);
    expect(() => readDescription(descriptionText(shapes.description(DAY)))).not.toThrow();
  });

  test("headers the browser sets itself are not the script's", () => {
    const shapes = record(
      obs({
        requestHeaders: [
          ["Alt-Used", "shop.example"],
          ["If-None-Match", 'W/"abc"'],
          ["If-Modified-Since", "Tue, 01 Dec 2026 10:00:00 GMT"],
          ["Upgrade-Insecure-Requests", "1"],
          ["Accept-Charset", "utf-8"],
          ["Keep-Alive", "timeout=5"],
          ["Proxy-Authorization", "Basic eA=="],
          ["Via", "1.1 proxy"],
          ["X-Requested-With", "XMLHttpRequest"],
          ["If-Match", '"v7"'],
        ],
      }),
    );
    expect(byId(shapes, "get-api-products-p1").headers).toEqual(["If-Match", "X-Requested-With"]);
  });

  test("a header a call may never send is not kept, so the recording still reads back", () => {
    const shapes = record(
      obs({
        requestHeaders: [
          ["Range", "bytes=0-99"],
          ["X-HTTP-Method-Override", "GET"],
          ["X-Forwarded-For", "10.0.0.1"],
          ["X-Original-URL", "/admin"],
          ["Content-Encoding", "gzip"],
          ["X-Client-App", "web"],
        ],
      }),
    );
    expect(byId(shapes, "get-api-products-p1").headers).toEqual(["X-Client-App"]);
    expect(() => readDescription(descriptionText(shapes.description(DAY)))).not.toThrow();
  });

  test("a JSON body's fields to three levels; status and reply", () => {
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/basket/items",
        requestHeaders: [["X-CSRF-Token", "t"]],
        requestContentType: "application/json",
        requestBody: JSON.stringify({ productId: 17, quantity: 2 }),
        replyBody: JSON.stringify({ items: [{ productId: 17, quantity: 2 }], total: 3 }),
      }),
    );
    expect(byId(shapes, "post-api-basket-items")).toMatchObject({
      read: false,
      callable: true,
      body: { type: "json", fields: { productId: "number", quantity: "number" } },
      reply: { items: [{ productId: "number", quantity: "number" }], total: "number" },
      replyAlways: ["items", "total"],
      status: 200,
    });
  });

  test("a body that is neither JSON nor a form is kept by its type alone and is not callable", () => {
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/note",
        requestContentType: "text/csv",
        requestBody: "a,b",
      }),
    );
    expect(byId(shapes, "post-api-note")).toMatchObject({
      callable: false,
      body: { type: "other", contentType: "text/csv" },
    });
  });

  // Request shapes the shops' own scripts send (recorded-apis behaviour 9): each is kept as sent,
  // so that a call sends the same shape again.
  test("a GET with a Content-Type and no body has no body", () => {
    // axios and fetch wrappers set the type on every request.
    const shapes = record(obs({ requestContentType: "application/json" }));
    expect(byId(shapes, "get-api-products-p1")).toMatchObject({ callable: true, body: null });
  });

  test("a POST with a Content-Type and a body too long to keep stays other", () => {
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/note",
        requestContentType: "application/json",
      }),
    );
    expect(byId(shapes, "post-api-note")).toMatchObject({
      callable: false,
      body: { type: "other", contentType: "application/json" },
    });
  });

  test("a JSON list of objects is kept as a list of its elements' fields, and callable", () => {
    // K-Ruoka's basket: PATCH with a JSON list of lines (decision 53).
    const url = "https://shop.example/api/basket/by-id/5f0c2a1e-9d4b-4c3a-8e7f-1a2b3c4d5e6f";
    const lines = [
      { productId: "6410405082657", amount: 1, type: "product" },
      { productId: "6410405216120", amount: 2, extra: { note: "x" } },
    ];
    for (const [requestContentType, contentType] of [
      ["application/json", undefined],
      ["text/plain;charset=UTF-8", "text/plain"],
    ] as const) {
      const shapes = record(
        obs({ method: "PATCH", url, requestContentType, requestBody: JSON.stringify(lines) }),
      );
      const op = byId(shapes, "patch-api-basket-by-id-p1");
      expect(op.callable, requestContentType).toBe(true);
      expect(op.body, requestContentType).toEqual({
        type: "json",
        list: true,
        fields: {
          productId: "string",
          amount: "number",
          type: "string",
          extra: { note: "string" },
        },
        ...(contentType ? { contentType } : {}),
      });
      // The kept description holds it, and its reader takes it back.
      const text = descriptionText(shapes.description(DAY));
      const read = readDescription(text);
      if (!("description" in read)) throw new Error(read.error);
      expect(read.description.operations[0]?.body).toEqual(op.body);
      expect(text).not.toContain("6410405082657");
    }
  });

  test("a list body and an object body of one operation are not one shape to send", () => {
    const send = (body: unknown) =>
      obs({
        method: "POST",
        url: "https://shop.example/api/lines",
        requestContentType: "application/json",
        requestBody: JSON.stringify(body),
      });
    const list = send([{ ean: "1", quantity: 1 }]);
    const object = send({ ean: "1", quantity: 1 });
    for (const shapes of [record(list, object), record(object, list)]) {
      expect(byId(shapes, "post-api-lines").callable).toBe(false);
    }
    // Two lists merge their elements' fields.
    expect(byId(record(list, send([{ ean: "2", note: "x" }])), "post-api-lines")).toMatchObject({
      callable: true,
      body: {
        type: "json",
        list: true,
        fields: { ean: "string", quantity: "number", note: "string" },
      },
    });
  });

  test("a JSON list body is not callable unless it is 1 to 100 objects with plain names", () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ ean: String(i), quantity: 1 }));
    for (const sent of [
      [1, 2],
      [{ a: 1 }, 2],
      [],
      [[{ a: 1 }]],
      [{ "john.smith": 1 }],
      [{ "0": { a: 1 } }],
      many,
    ]) {
      const shapes = record(
        obs({
          method: "POST",
          url: "https://shop.example/api/batch",
          requestContentType: "application/json",
          requestBody: JSON.stringify(sent),
        }),
      );
      expect(byId(shapes, "post-api-batch"), JSON.stringify(sent)).toMatchObject({
        callable: false,
      });
    }
  });

  test("JSON sent as text/plain is JSON with that type", () => {
    // fetch sends a string body as text/plain;charset=UTF-8.
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/urgency",
        requestContentType: "text/plain;charset=UTF-8",
        requestBody: JSON.stringify({ sku: "x1" }),
      }),
    );
    expect(byId(shapes, "post-api-urgency")).toMatchObject({
      callable: true,
      body: { type: "json", contentType: "text/plain", fields: { sku: "string" } },
    });
  });

  test("GraphQL sent as text/plain is no callable JSON body (gap G3)", () => {
    const hash = "a".repeat(64);
    for (const sent of [
      { operationName: "AddToCart", query: "mutation AddToCart($id: ID!) { add(id: $id) { id } }" },
      { operationName: "Cart", extensions: { persistedQuery: { version: 1, sha256Hash: hash } } },
    ]) {
      const shapes = record(
        obs({
          method: "POST",
          url: "https://shop.example/graphql",
          requestContentType: "text/plain;charset=UTF-8",
          requestBody: JSON.stringify(sent),
        }),
      );
      for (const op of ops(shapes)) {
        expect(op.callable && op.body?.type === "json", `${op.id} ${JSON.stringify(sent)}`).toBe(
          false,
        );
      }
    }
  });

  test("a form-urlencoded body is kept by its names, every value a string", () => {
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/cart/update",
        requestContentType: "application/x-www-form-urlencoded; charset=UTF-8",
        requestBody: "product=78163&qty=2",
      }),
    );
    expect(byId(shapes, "post-api-cart-update")).toMatchObject({
      callable: true,
      body: { type: "form", fields: { product: "string", qty: "string" } },
    });
    // A repeated name or one with brackets is no plain field: not callable.
    for (const sent of ["items[0][qty]=2", "qty=2&qty=3", "a.b=1"]) {
      const nested = record(
        obs({
          method: "POST",
          url: "https://shop.example/api/cart/update",
          requestContentType: "application/x-www-form-urlencoded",
          requestBody: sent,
        }),
      );
      expect(byId(nested, "post-api-cart-update").callable, sent).toBe(false);
    }
  });

  test("a body whose top-level names are batch indexes keeps them", () => {
    // tRPC's batch: {"0": {"json": {...}}, "1": ...}.
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/trpc/cart.add",
        requestContentType: "application/json",
        requestBody: JSON.stringify({ "0": { json: { productId: 1, quantity: 1 } } }),
      }),
    );
    expect(byId(shapes, "post-api-trpc-p1")).toMatchObject({
      callable: true,
      body: {
        type: "json",
        fields: { "0": { json: { productId: "number", quantity: "number" } } },
      },
    });
    // Numbers that are not a batch's indexes from 0, or beside other names, are values: the body
    // is not kept by its names.
    for (const sent of [
      { "953417": 2 },
      { "42": 1 },
      { "1": 1 },
      { "0": 1, "2": 1 },
      { "0": 1, foo: 1 },
    ]) {
      const ids = record(
        obs({
          method: "POST",
          url: "https://shop.example/api/basket",
          requestContentType: "application/json",
          requestBody: JSON.stringify(sent),
        }),
      );
      expect(byId(ids, "post-api-basket").callable, JSON.stringify(sent)).toBe(false);
    }
  });

  test("replyAlways holds the names every reply held; replyTop of a list", () => {
    const shapes = record(
      obs({ replyBody: '{"id":1,"name":"a","extra":true}' }),
      obs({ replyBody: '{"id":2,"name":"b"}' }),
      obs({ url: "https://shop.example/api/lists", replyBody: "[1,2]" }),
    );
    expect(byId(shapes, "get-api-products-p1")).toMatchObject({
      reply: { id: "number", name: "string", extra: "boolean" },
      replyAlways: ["id", "name"],
    });
    expect(byId(shapes, "get-api-lists")).toMatchObject({ replyTop: "array", reply: {} });
  });

  test("error replies count as seen but leave the shape of the successful ones", () => {
    const shapes = record(
      obs({ replyBody: '{"id":1,"name":"a"}' }),
      obs({ status: 404, replyBody: '{"error":"gone"}' }),
    );
    expect(byId(shapes, "get-api-products-p1")).toMatchObject({
      status: 200,
      reply: { id: "number", name: "string" },
      replyAlways: ["id", "name"],
      seen: 2,
    });
  });

  // Behaviour 68: only an operation whose every request got a 2xx reply may be offered as a
  // search to keep as a read, so the description says when one did not.
  test("an operation with a reply that was not 2xx says so; one with only 2xx replies does not", () => {
    const post = (status: number) =>
      obs({
        method: "POST",
        url: "https://shop.example/api/search",
        requestContentType: "application/json",
        requestBody: '{"q":"oat"}',
        status,
      });
    const mixed = record(post(200), post(500), post(200));
    expect(byId(mixed, "post-api-search").failed).toBe(true);
    const ok = record(post(200), post(204));
    expect(byId(ok, "post-api-search")).not.toHaveProperty("failed");
    expect(byId(ok, "post-api-search")).not.toHaveProperty("created");
    // A reply of 201 or 202 says the POST made something: never a search (behaviour 68).
    for (const status of [201, 202]) {
      const made = record(post(200), post(status));
      expect(byId(made, "post-api-search")).toMatchObject({ created: true });
      expect(byId(made, "post-api-search")).not.toHaveProperty("failed");
      const back = readDescription(descriptionText(made.description(DAY)));
      expect("description" in back && back.description.operations[0]?.created).toBe(true);
    }
    // It survives the file, and a value other than true is refused.
    const description = mixed.description(DAY);
    const text = descriptionText(description);
    expect(text).toContain('"failed": true');
    const back = readDescription(text);
    expect("description" in back && back.description.operations[0]?.failed).toBe(true);
    const bad = JSON.parse(text);
    bad.operations[0].failed = false;
    expect(readDescription(JSON.stringify(bad))).toEqual({
      error: "operation post-api-search failed is not true",
    });
  });

  test("a request from a subdomain page keeps the page's host as from", () => {
    const shapes = record(
      obs({ url: "https://api.shop.example/v1/me", pageHost: "www.shop.example" }),
    );
    expect(byId(shapes, "api:get-v1-me")).toMatchObject({
      host: "api.shop.example",
      from: "www.shop.example",
    });
  });
});

describe("RecordingShapes: reads and writes (behaviour 12)", () => {
  test.each([
    ["GET", true],
    ["HEAD", true],
    ["POST", false],
    ["PUT", false],
    ["PATCH", false],
    ["DELETE", false],
  ])("%s read is %s", (method, read) => {
    const shapes = record(obs({ method, url: "https://shop.example/api/things" }));
    expect(ops(shapes)[0]?.read).toBe(read);
  });
});

describe("RecordingShapes: GraphQL (behaviours 9, 11, 12; gap G3)", () => {
  const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
  const gqlPost = (body: unknown, over: Partial<Observation> = {}) =>
    obs({
      method: "POST",
      url: "https://api.shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify(body),
      replyBody: JSON.stringify({ data: { search: { items: [], total: 0 } } }),
      ...over,
    });

  test("a persisted query: name, unknown type without a document, variables, hash", () => {
    const shapes = record(
      gqlPost({
        operationName: "SearchProducts",
        variables: { term: "oat", first: 10 },
        extensions: { persistedQuery: { version: 1, sha256Hash: HASH } },
      }),
    );
    const op = byId(shapes, "api:graphql-SearchProducts");
    expect(op).toMatchObject({
      kind: "graphql",
      read: false,
      callable: true,
      method: "POST",
      path: "/graphql",
      query: [],
      body: null,
      reply: { data: { search: { items: "array", total: "number" } } },
      replyAlways: ["data"],
    });
    expect(op.graphql).toEqual({
      name: "SearchProducts",
      type: "unknown",
      variables: { term: "string", first: "number" },
      hash: HASH,
      document: null,
      transport: "post",
    });
  });

  test("a document gives the type; one without literals is kept", () => {
    const document = "query SearchProducts($term: String!) { search(term: $term) { total } }";
    const shapes = record(
      gqlPost({ operationName: "SearchProducts", query: document, variables: { term: "oat" } }),
    );
    const op = byId(shapes, "api:query-SearchProducts");
    expect(op.read).toBe(true);
    expect(op.callable).toBe(true);
    expect(op.graphql).toMatchObject({ type: "query", document, hash: null });
  });

  test("an anonymous query reads its name from the only operation; { is a query", () => {
    const named = record(gqlPost({ query: "query Me { me { id } }" }));
    expect(byId(named, "api:query-Me").read).toBe(true);
    const shorthand = record(gqlPost({ operationName: "Me", query: "{ me { id } }" }));
    expect(byId(shorthand, "api:query-Me").read).toBe(true);
  });

  test("the operation named among several gives the type", () => {
    const doc =
      "fragment F on Item { id } query List { items { ...F } } mutation AddItem($id: ID!) { add(id: $id) { ...F } }";
    const shapes = record(
      gqlPost({ operationName: "AddItem", query: doc, variables: { id: "1" } }),
    );
    expect(byId(shapes, "api:mutation-AddItem").read).toBe(false);
  });

  test("a string literal hides no type: text in it is not read as a definition", () => {
    const doc = 'mutation Rename { rename(to: "query Rename { x }") { id } }';
    const shapes = record(gqlPost({ operationName: "Rename", query: doc }));
    const op = byId(shapes, "api:mutation-Rename");
    expect(op.read).toBe(false);
  });

  test("a document with a string or number literal is not kept; without a hash, not callable", () => {
    for (const doc of [
      'query Find { find(term: "secret words") { id } }',
      "query Find { find(id: 48151623) { id } }",
      'query Find { find(term: """block""") { id } }',
    ]) {
      const shapes = record(gqlPost({ operationName: "Find", query: doc }));
      const op = byId(shapes, "api:query-Find");
      expect(op.graphql?.document).toBeNull();
      expect(op.callable).toBe(false);
    }
  });

  test("a mutation sent by GET is a write; the query string's transport is get", () => {
    const url =
      "https://shop.example/graphql?operationName=Like&query=" +
      encodeURIComponent("mutation Like($id: ID!) { like(id: $id) }") +
      "&variables=" +
      encodeURIComponent('{"id":"5"}');
    const shapes = record(obs({ url }));
    const op = byId(shapes, "mutation-Like");
    expect(op.read).toBe(false);
    expect(op.query).toEqual([]);
    expect(op.graphql).toMatchObject({ transport: "get", variables: { id: "string" } });
  });

  test("a persisted query in the query string", () => {
    const url =
      "https://shop.example/graphql?operationName=Feed&variables=%7B%7D&extensions=" +
      encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: HASH } }));
    const op = byId(record(obs({ url })), "graphql-Feed");
    expect(op.graphql).toMatchObject({ hash: HASH, transport: "get" });
    expect(op.callable).toBe(true);
  });

  test("without a name, the endpoint is a REST write that cannot be called (gap G3)", () => {
    const shapes = record(gqlPost({ query: "{ a } { b }" }));
    const op = byId(shapes, "api:post-graphql");
    expect(op).toMatchObject({ kind: "rest", read: false, callable: false });
    const viaGet = record(
      obs({ url: "https://shop.example/graphql?query=%7B%20me%20%7D%20%7B%20x%20%7D" }),
    );
    expect(byId(viaGet, "get-graphql")).toMatchObject({
      kind: "rest",
      read: false,
      callable: false,
    });
  });

  test("a query parameter or body field named query without a definition is not GraphQL", () => {
    const get = record(obs({ url: "https://shop.example/api/search?query=oat" }));
    expect(byId(get, "get-api-search")).toMatchObject({ kind: "rest", read: true, callable: true });
    const post = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/search",
        requestContentType: "application/json",
        requestBody: '{"query":"oat milk"}',
      }),
    );
    expect(byId(post, "post-api-search")).toMatchObject({
      kind: "rest",
      callable: true,
      body: { type: "json", fields: { query: "string" } },
    });
  });

  test("a batch (an array body) is REST, other, not callable", () => {
    const shapes = record(gqlPost([{ operationName: "A", query: "query A { a }" }]));
    expect(byId(shapes, "api:post-graphql")).toMatchObject({
      kind: "rest",
      body: { type: "other", contentType: "application/json" },
      callable: false,
    });
  });

  test("a bad hash is not kept", () => {
    const shapes = record(
      gqlPost({
        operationName: "Feed",
        extensions: { persistedQuery: { version: 1, sha256Hash: "not-a-hash" } },
      }),
    );
    expect(byId(shapes, "api:graphql-Feed")).toMatchObject({ kind: "graphql", callable: false });
    expect(byId(shapes, "api:graphql-Feed").graphql?.hash).toBeNull();
  });

  test("a hash-only request and one with the document are one operation, of unknown type", () => {
    // The hash seen alone may be another document's of the same name, so the type stays unknown.
    const document = "query Feed { feed { id } }";
    const shapes = record(
      gqlPost({
        operationName: "Feed",
        extensions: { persistedQuery: { version: 1, sha256Hash: HASH } },
      }),
      gqlPost({
        operationName: "Feed",
        query: document,
        extensions: { persistedQuery: { version: 1, sha256Hash: HASH } },
      }),
    );
    expect(ops(shapes).map((o) => o.id)).toEqual(["api:graphql-Feed"]);
    expect(byId(shapes, "api:graphql-Feed")).toMatchObject({ read: false, seen: 2 });
    expect(byId(shapes, "api:graphql-Feed").graphql).toMatchObject({ hash: HASH, document });
  });

  test("a name seen as a query and as a mutation is of unknown type, a write", () => {
    const shapes = record(
      gqlPost({ operationName: "Two", query: "query Two { a }" }),
      gqlPost({ operationName: "Two", query: "mutation Two { a }" }),
    );
    expect(byId(shapes, "api:graphql-Two").read).toBe(false);
  });
});

describe("RecordingShapes: GraphQL by GET and by a bare id (behaviours 67 and 70)", () => {
  const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
  const persisted = encodeURIComponent(
    JSON.stringify({ persistedQuery: { version: 1, sha256Hash: HASH } }),
  );
  const vars = encodeURIComponent(JSON.stringify({ term: "oat", first: 10 }));
  /** S-kaupat's form: every query by GET, a name, variables and a hash, no document. */
  const hashGet = (extra = "") =>
    obs({
      url: `https://api.shop.example/graphql?operationName=Search&variables=${vars}&extensions=${persisted}${extra}`,
      replyBody: JSON.stringify({ data: { search: { items: [], total: 0 } } }),
    });
  const hashPost = () =>
    obs({
      method: "POST",
      url: "https://api.shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify({
        operationName: "Search",
        variables: { term: "oat", first: 10 },
        extensions: { persistedQuery: { version: 1, sha256Hash: HASH } },
      }),
      replyBody: JSON.stringify({ data: { search: { items: [], total: 0 } } }),
    });
  const documentGet = (document: string) =>
    obs({
      url:
        `https://api.shop.example/graphql?operationName=Search&query=${encodeURIComponent(document)}` +
        `&variables=${vars}&extensions=${persisted}`,
    });

  test("a GraphQL operation of unknown type is a read when every request was a GET with a hash and no document", () => {
    const shapes = record(hashGet(), hashGet());
    const op = byId(shapes, "api:graphql-Search");
    expect(op).toMatchObject({ kind: "graphql", read: true, callable: true, method: "GET" });
    expect(op.graphql).toMatchObject({
      type: "unknown",
      hash: HASH,
      document: null,
      transport: "get",
    });
    // The kept description holds it as a read, and its reader takes it.
    const read = readDescription(descriptionText(shapes.description(DAY)));
    if (!("description" in read)) throw new Error(read.error);
    expect(read.description.operations.find((o) => o.id === op.id)?.read).toBe(true);
  });

  test("a GraphQL operation of unknown type is a write when one request was a POST", () => {
    for (const shapes of [record(hashPost(), hashGet()), record(hashGet(), hashPost())]) {
      expect(byId(shapes, "api:graphql-Search").read).toBe(false);
    }
  });

  test("a GraphQL operation of unknown type is a write when one request carried a document", () => {
    for (const document of ["query Search { search { total } }", "mutation Search { a }"]) {
      for (const shapes of [
        record(hashGet(), documentGet(document)),
        record(documentGet(document), hashGet()),
      ]) {
        const op = byId(shapes, "api:graphql-Search");
        expect(op.graphql?.type, document).toBe("unknown");
        expect(op.read, document).toBe(false);
      }
    }
  });

  test.each([
    ["an object body", { id: "4f1c9a", variables: { term: "oat" } }],
    ["an object body under doc_id", { doc_id: "981234", variables: { term: "oat" } }],
    ["an object body under queryId", { queryId: "Search:abc", variables: {} }],
    ["a list body", [{ id: "4f1c9a", variables: { term: "oat" } }]],
    ["a list body whose second element is one", [{ a: 1 }, { id: "x", variables: {} }]],
  ])("GraphQL by a bare id in %s is an operation Vimma does not send", (_, body) => {
    for (const requestContentType of ["application/json", "text/plain;charset=UTF-8"]) {
      const shapes = record(
        obs({
          method: "POST",
          url: "https://api.shop.example/graphql",
          requestContentType,
          requestBody: JSON.stringify(body),
          replyBody: JSON.stringify({ data: { search: { total: 0 } } }),
        }),
      );
      expect(byId(shapes, "api:post-graphql"), requestContentType).toMatchObject({
        kind: "rest",
        read: false,
        callable: false,
      });
    }
  });

  test.each(["id", "doc_id", "queryId", "hash"])(
    "GraphQL by a bare id under %s in a query string is an operation Vimma does not send",
    (name) => {
      const shapes = record(
        obs({ url: `https://api.shop.example/graphql?${name}=4f1c9a&variables=${vars}` }),
      );
      expect(byId(shapes, "api:get-graphql")).toMatchObject({
        kind: "rest",
        read: false,
        callable: false,
      });
    },
  );

  test("a bare id seen once keeps the operation one Vimma does not send", () => {
    const plain = obs({ url: "https://api.shop.example/graphql?id=4f1c9a" });
    const bare = obs({ url: `https://api.shop.example/graphql?id=4f1c9a&variables=${vars}` });
    for (const shapes of [record(plain, bare), record(bare, plain)]) {
      expect(byId(shapes, "api:get-graphql")).toMatchObject({ read: false, callable: false });
    }
  });

  test("a document or a POST of the name in a batch, a text body or a GraphQL body keeps it a write", () => {
    const post = (requestContentType: string, body: string) =>
      obs({
        method: "POST",
        url: "https://api.shop.example/graphql",
        requestContentType,
        requestBody: body,
      });
    for (const other of [
      post(
        "text/plain;charset=UTF-8",
        '{"operationName":"Search","query":"mutation Search { x }"}',
      ),
      post("application/json", '[{"operationName":"Search","query":"mutation Search { x }"}]'),
      post(
        "text/plain;charset=UTF-8",
        JSON.stringify({
          operationName: "Search",
          extensions: { persistedQuery: { version: 1, sha256Hash: HASH } },
        }),
      ),
      post("application/graphql", "mutation Search { x }"),
    ]) {
      for (const shapes of [record(hashGet(), other), record(other, hashGet())]) {
        expect(byId(shapes, "api:graphql-Search").read, String(other.requestBody)).toBe(false);
      }
    }
  });

  test("a list body is read whole: the name past its hundredth element keeps it a write", () => {
    const lines = Array.from({ length: 150 }, (_, i) => ({ line: i }) as Record<string, unknown>);
    lines[120] = { operationName: "Search", variables: {} };
    const other = obs({
      method: "POST",
      url: "https://api.shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify(lines),
    });
    for (const shapes of [record(hashGet(), other), record(other, hashGet())]) {
      expect(byId(shapes, "api:graphql-Search").read).toBe(false);
    }
  });

  test("the name in a form's document, among several definitions, or beside variables alone keeps it a write", () => {
    const post = (requestContentType: string, body: string) =>
      obs({
        method: "POST",
        url: "https://api.shop.example/graphql",
        requestContentType,
        requestBody: body,
      });
    for (const other of [
      post(
        "application/x-www-form-urlencoded",
        `query=${encodeURIComponent("mutation Search { x }")}&variables=%7B%7D`,
      ),
      post("application/json", JSON.stringify([{ query: "query T { y } mutation Search { x }" }])),
      post("application/graphql", "query T { y } mutation Search { x }"),
      post("application/json", JSON.stringify({ operationName: "Search", variables: {} })),
    ]) {
      for (const shapes of [record(hashGet(), other), record(other, hashGet())]) {
        expect(byId(shapes, "api:graphql-Search").read, String(other.requestBody)).toBe(false);
      }
    }
  });

  test("a form that sends a GraphQL document is a body Vimma does not send (gap G3)", () => {
    const shapes = record(
      obs({
        method: "POST",
        url: "https://api.shop.example/graphql",
        requestContentType: "application/x-www-form-urlencoded",
        requestBody: `query=${encodeURIComponent("mutation Go { x }")}&variables=%7B%7D`,
      }),
    );
    const op = ops(shapes).find((o) => o.host === "api.shop.example");
    expect(op).toMatchObject({ callable: false, read: false });
  });

  test("past the names a recording remembers, no hash sent by GET is a read", () => {
    const batch = (n: number) =>
      obs({
        method: "POST",
        url: "https://api.shop.example/graphql",
        requestContentType: "application/json",
        requestBody: JSON.stringify(
          Array.from({ length: 100 }, (_, i) => ({ operationName: `Op${n}x${i}`, query: "{ a }" })),
        ),
      });
    const shapes = record(...Array.from({ length: 42 }, (_, n) => batch(n)), hashGet());
    expect(byId(shapes, "api:graphql-Search").read).toBe(false);
  });

  test("a GET that repeats one of its GraphQL parameters is not a read by its hash", () => {
    const other = encodeURIComponent(
      JSON.stringify({ persistedQuery: { version: 1, sha256Hash: "b".repeat(64) } }),
    );
    const shapes = record(hashGet(`&extensions=${other}`));
    expect(byId(shapes, "api:graphql-Search").read).toBe(false);
  });

  test.each([
    [
      "an empty query parameter",
      `https://api.shop.example/graphql?query=&id=4f1c9a&variables=${vars}`,
    ],
    [
      "a blank query parameter",
      `https://api.shop.example/graphql?query=%20&id=4f1c9a&variables=${vars}`,
    ],
  ])("a bare id beside %s is an operation Vimma does not send", (_, url) => {
    expect(byId(record(obs({ url })), "api:get-graphql")).toMatchObject({
      read: false,
      callable: false,
    });
  });

  test("a bare id beside a query of null or an empty string in a body, or in a form, is not sent", () => {
    const post = (requestContentType: string, requestBody: string) =>
      obs({
        method: "POST",
        url: "https://api.shop.example/graphql",
        requestContentType,
        requestBody,
      });
    for (const o of [
      post("application/json", JSON.stringify({ query: null, id: "4f1c9a", variables: {} })),
      post("application/json", JSON.stringify({ query: "", id: "4f1c9a", variables: {} })),
      post("application/x-www-form-urlencoded", `doc_id=981234&variables=${vars}`),
    ]) {
      expect(byId(record(o), "api:post-graphql"), o.requestBody!).toMatchObject({
        read: false,
        callable: false,
      });
    }
  });

  test("a body field named variables beside a query is not a bare id", () => {
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/api/search",
        requestContentType: "application/json",
        requestBody: JSON.stringify({ query: "oat", variables: { page: 1 } }),
      }),
    );
    expect(byId(shapes, "post-api-search")).toMatchObject({ kind: "rest", callable: true });
  });
});

describe("RecordingShapes: ids and caps (behaviour 11)", () => {
  test("ids are unique even when two templates read the same words", () => {
    const shapes = record(
      obs({ url: "https://shop.example/api/a-b" }),
      obs({ url: "https://shop.example/api/a/b" }),
    );
    const ids = ops(shapes).map((o) => o.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[\w./:-]{1,100}$/);
  });

  test("the same traffic gives the same description", () => {
    const traffic = [
      obs(),
      obs({ url: "https://shop.example/api/a-b" }),
      obs({ url: "https://shop.example/api/a/b" }),
      obs({ method: "POST", url: "https://shop.example/api/c" }),
    ];
    expect(descriptionText(record(...traffic).description(DAY))).toBe(
      descriptionText(record(...traffic).description(DAY)),
    );
  });

  test("operations past the cap are counted as dropped", () => {
    const shapes = new RecordingShapes({ site: SITE, maxOperations: 2 });
    for (const m of ["GET", "POST", "PUT", "DELETE"]) {
      expect(shapes.observe(obs({ method: m, url: "https://shop.example/api/x" }))).toBe("seen");
    }
    const d = shapes.description(DAY);
    expect(d.operations).toHaveLength(2);
    expect(d.dropped).toBe(2);
    expect(shapes.operations).toBe(2);
  });

  test("clear drops everything it held", () => {
    const shapes = record(obs());
    shapes.clear();
    expect(shapes.operations).toBe(0);
    expect(shapes.description(DAY).operations).toEqual([]);
  });

  test("a huge reply still gives a description within the file's limit", () => {
    const wide = (n: number) =>
      Object.fromEntries(
        Array.from({ length: 60 }, (_, i) => [
          `a${n}_${i}`,
          Object.fromEntries(
            Array.from({ length: 60 }, (_, j) => [
              `b${j}`,
              Object.fromEntries(Array.from({ length: 60 }, (_, k) => [`c${k}`, k])),
            ]),
          ),
        ]),
      );
    const shapes = new RecordingShapes({ site: SITE });
    for (let n = 0; n < 4; n++) {
      shapes.observe(
        obs({ url: `https://shop.example/api/w${"abcd"[n]}`, replyBody: JSON.stringify(wide(n)) }),
      );
    }
    expect(descriptionText(shapes.description(DAY)).length).toBeLessThan(2 * 1024 * 1024);
  });
});

describe("no value reaches the description (behaviour 10, decision 5, RA5)", () => {
  // Every marker holds a digit and a character outside FIELD_NAME, so that it can only be kept as
  // a value would be: a short letter-only path segment is the case docs/security names as not
  // covered.
  const marker = fc.integer({ min: 0, max: 1e9 }).map((n) => `Mk${n}#v`);
  const scalar = (m: string) => fc.constantFrom<unknown>(m, `${m} tail`, [m], { v: m });
  const deep = (m: string) =>
    fc.constantFrom<unknown>(
      { a: m },
      { a: { b: m } },
      { a: { b: { c: m } } },
      { a: { b: { c: { d: m } } } },
      { list: [{ x: m }, { y: [m] }] },
      { [m]: 1 },
      { a: { [m]: { b: 1 } } },
    );

  test("markers in every value position never appear", async () => {
    await fc.assert(
      fc.property(marker, (m) => {
        const enc = encodeURIComponent(m);
        const shapes = new RecordingShapes({ site: SITE });
        const headers: [string, string][] = [
          ["Cookie", `session=${m}; csrf=${m}`],
          ["Authorization", `Bearer ${m}`],
          ["X-CSRF-Token", m],
          ["X-Client", m],
        ];
        const traffic: Observation[] = [
          obs({
            url: `https://shop.example/api/products/${enc}?q=${enc}&lang=${enc}`,
            requestHeaders: headers,
          }),
          obs({
            method: "POST",
            url: `https://shop.example/api/basket/items?ref=${enc}`,
            requestHeaders: headers,
            requestContentType: "application/json",
            requestBody: JSON.stringify({
              note: m,
              deep: { a: { b: { c: m } } },
              list: [m, { m }],
            }),
            replyBody: JSON.stringify({ echo: m, deep: { a: { b: { c: { d: m } } } }, [m]: m }),
          }),
          obs({
            method: "PUT",
            url: `https://shop.example/api/profile`,
            requestContentType: "text/plain",
            requestBody: m,
            replyBody: JSON.stringify([m, { m }]),
          }),
          obs({
            method: "POST",
            url: "https://api.shop.example/graphql",
            requestHeaders: headers,
            requestContentType: "application/json",
            requestBody: JSON.stringify({
              operationName: "Find",
              query: `query Find($t: String) { find(term: "${m}", t: $t) { id } }`,
              variables: { t: m, nested: { x: m } },
            }),
            replyBody: JSON.stringify({ data: { find: { id: m } } }),
          }),
          obs({
            url:
              `https://shop.example/graphql?operationName=Q&variables=` +
              encodeURIComponent(JSON.stringify({ v: m })) +
              `&query=` +
              encodeURIComponent(`query Q { q(x: "${m}") }`),
            replyBody: JSON.stringify({ data: { q: m } }),
          }),
          obs({
            url: `https://shop.example/api/x?${enc}=1`,
            replyBody: JSON.stringify({ a: m }),
          }),
        ];
        for (const o of traffic) shapes.observe(o);
        const text = descriptionText(shapes.description(DAY));
        expect(text).not.toContain(m);
        expect(text).not.toContain(m.slice(0, -2));
      }),
      { numRuns: 50 },
    );
  });

  test("markers at random depths of bodies and replies never appear", async () => {
    await fc.assert(
      fc.property(
        marker.chain((m) => fc.tuple(fc.constant(m), scalar(m), deep(m), deep(m))),
        ([m, a, b, c]) => {
          const shapes = new RecordingShapes({ site: SITE });
          shapes.observe(
            obs({
              method: "PATCH",
              url: "https://shop.example/api/things/5",
              requestContentType: "application/json",
              requestBody: JSON.stringify({ a, b }),
              replyBody: JSON.stringify({ c, a }),
            }),
          );
          expect(descriptionText(shapes.description(DAY))).not.toContain(m.slice(0, -2));
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("what RecordingShapes writes, readDescription reads back", () => {
  test("every operation kind of these tests, byte for byte", () => {
    const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
    const post = (url: string, body: unknown, over: Partial<Observation> = {}) =>
      obs({
        method: "POST",
        url,
        requestContentType: "application/json",
        requestBody: JSON.stringify(body),
        ...over,
      });
    const shapes = record(
      obs(),
      obs({ url: "https://www.shop.example/api/lists", replyBody: "[1]" }),
      obs({ method: "DELETE", url: "https://shop.example/api/x/", replyBody: "null" }),
      post(
        "https://shop.example/api/basket/items",
        { productId: 1, nested: { a: [{ b: 1 }] } },
        {
          requestHeaders: [["X-CSRF-Token", "t"]],
        },
      ),
      post("https://shop.example/api/note", "x", { requestContentType: "text/plain" }),
      post("https://api.shop.example/graphql", {
        operationName: "Search",
        query: "query Search($t: String) { s(t: $t) { a } }",
        variables: { t: "x" },
      }),
      post("https://api.shop.example/graphql", {
        operationName: "Feed",
        extensions: { persistedQuery: { sha256Hash: HASH } },
      }),
      post("https://api.shop.example/graphql", { query: "{ a } { b }" }),
      obs({ url: "https://shop.example/" + "segment_a/".repeat(12) + "x", status: 404 }),
    );
    const text = descriptionText(shapes.description(DAY));
    const read = readDescription(text);
    expect(read).not.toHaveProperty("error");
    expect(descriptionText((read as { description: never }).description)).toBe(text);
  });

  test("random traffic always reads back", async () => {
    const segment = fc.constantFrom("api", "x", "17", "a-b", "", "%20", "graphql");
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            method: fc.constantFrom("GET", "POST", "PATCH"),
            path: fc.array(segment, { maxLength: 4 }),
            sub: fc.constantFrom("", "www.", "api."),
            reply: fc.jsonValue({ maxDepth: 5 }),
            body: fc.option(fc.jsonValue({ maxDepth: 5 })),
            status: fc.constantFrom(200, 201, 404, 500),
          }),
          { maxLength: 12 },
        ),
        (requests) => {
          const shapes = new RecordingShapes({ site: SITE });
          for (const r of requests) {
            shapes.observe(
              obs({
                method: r.method,
                url: `https://${r.sub}shop.example/${r.path.join("/")}`,
                requestContentType: r.body === null ? "" : "application/json",
                requestBody: r.body === null ? null : JSON.stringify(r.body),
                replyBody: JSON.stringify(r.reply),
                status: r.status,
              }),
            );
          }
          const read = readDescription(descriptionText(shapes.description(DAY)));
          expect(read).not.toHaveProperty("error");
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("review findings", () => {
  test("a path of many segments is ignored, fast", () => {
    const shapes = new RecordingShapes({ site: SITE });
    const long = "https://shop.example/" + "a/".repeat(5000);
    for (const end of ["xa", "xb", "xc", "xd"])
      expect(shapes.observe(obs({ url: long + end }))).toBe("ignored");
    expect(shapes.observe(obs({ url: "https://shop.example/" + "a/".repeat(40) + "x" }))).toBe(
      "ignored",
    );
    const t = Date.now();
    expect(shapes.operations).toBe(0);
    expect(Date.now() - t).toBeLessThan(budget(2000));
  });

  test("names that look like ids, addresses or tokens are not kept", () => {
    expect(shapeOf({ items: { "a3f1c2e4-1b2c-4d5e-9f00-123456789abc": { qty: 1 } } })).toEqual({
      items: "object",
    });
    expect(shapeOf({ "john.smith": 1 })).toBe("object");
    expect(shapeOf({ order12345: 1 })).toBe("object");
    expect(shapeOf({ deadbeef9: 1 })).toBe("object");
    expect(shapeOf({ constructor: 1 })).toBe("object");
    for (const id of [
      "dQw4w9WgXcQ",
      "sJk2Hq9Lm4Pz7Xw1",
      "t3_abc12x",
      "XyZaBcDeFgHiJkLmNoPq",
      "x509Cert",
    ]) {
      expect(shapeOf({ [id]: 1 }), id).toBe("object");
    }
    expect(shapeOf({ productIdForCartLine: 1, md5Hash: "x" })).toEqual({
      productIdForCartLine: "number",
      md5Hash: "string",
    });
    expect(shapeOf({ line1: 1, address2: "x", v2Items: [] })).toEqual({
      line1: "number",
      address2: "string",
      v2Items: "array",
    });
    const shapes = record(
      obs({ url: "https://shop.example/api/cb?eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0&lang=fi" }),
    );
    expect(ops(shapes)[0]?.query).toEqual(["lang"]);
  });

  test("a hash seen without its document keeps the operation unknown", () => {
    const post = (body: unknown) =>
      obs({
        method: "POST",
        url: "https://shop.example/graphql",
        requestContentType: "application/json",
        requestBody: JSON.stringify(body),
      });
    const shapes = record(
      post({
        operationName: "Update",
        extensions: { persistedQuery: { sha256Hash: "b".repeat(64) } },
      }),
      post({ operationName: "Update", query: "query Update { a }" }),
    );
    expect(byId(shapes, "graphql-Update").read).toBe(false);
  });

  test("a host with characters outside a host name's is ignored", () => {
    expect(record(obs({ url: "https://a!b$c.shop.example/api" })).observed).toBe(0);
  });

  test("a document with a trailing name outside a definition is not kept", () => {
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/graphql",
        requestContentType: "application/json",
        requestBody: JSON.stringify({
          operationName: "Q",
          query: "query Q { a } john smith secret",
        }),
      }),
    );
    expect(byId(shapes, "query-Q").graphql?.document).toBeNull();
  });

  test("variables that cannot be described keep the operation from being called", () => {
    const post = (variables: unknown) =>
      obs({
        method: "POST",
        url: "https://shop.example/graphql",
        requestContentType: "application/json",
        requestBody: JSON.stringify({
          operationName: "V",
          query: "query V($b: Int) { a }",
          variables,
        }),
      });
    expect(byId(record(post({ "1x": 1 }), post({ b: 1 })), "query-V").callable).toBe(false);
  });

  test("query and header names of one operation are capped", () => {
    const names = Array.from(
      { length: 200 },
      (_, i) => `n${String.fromCharCode(97 + (i % 26))}${i % 99}`,
    );
    const shapes = record(
      obs({ url: "https://shop.example/api/x?" + names.map((n) => `${n}=1`).join("&") }),
    );
    expect(ops(shapes)[0]?.query.length).toBeLessThanOrEqual(64);
  });
});

// Decision 57: a recording none of whose requests to the site's own hosts carried a cookie says
// so in its description, and a service kept from it is called without one (behaviour 24).
describe("a recording that sent no cookie (decision 57)", () => {
  const plain: [string, string][] = [["Accept", "application/json"]];
  const without = (over: Partial<Observation> = {}) => obs({ requestHeaders: plain, ...over });

  test("says so when no request to the site's own hosts carried one", () => {
    const shapes = record(
      without(),
      without({ url: "https://api.shop.example/api/search?q=oat" }),
      // Another company's host is never the site's: its cookie is not the site's either.
      without({
        url: "https://search.other.example/api?q=oat",
        requestHeaders: [["Cookie", "theirs=1"]],
      }),
    );
    expect(shapes.description(DAY).withoutCookie).toBe(true);
    const read = readDescription(descriptionText(shapes.description(DAY)));
    expect("error" in read ? read.error : read.description.withoutCookie).toBe(true);
  });

  test("one cookie on any request to an own host takes it away", () => {
    for (const cookied of [
      obs(),
      without({ url: "https://www.shop.example/api/x", requestHeaders: [["cookie", "a=1"]] }),
      // A request that leaves no shape still went with the cookie: a page, a left-out checkout,
      // a redirect, a name that reads as data.
      without({
        requestHeaders: [["Cookie", "a=1"]],
        replyContentType: "text/html",
        replyBody: "<p>hi</p>",
      }),
      without({
        method: "POST",
        url: "https://shop.example/api/checkout",
        requestHeaders: [["Cookie", "a=1"]],
      }),
      without({ status: 302, replyBody: null, requestHeaders: [["Cookie", "a=1"]] }),
      without({
        url: "https://shop.example/" + "x/".repeat(40),
        requestHeaders: [["Cookie", "a"]],
      }),
    ]) {
      const shapes = record(without(), cookied);
      expect(shapes.description(DAY).withoutCookie, JSON.stringify(cookied)).toBeUndefined();
      expect(descriptionText(shapes.description(DAY))).not.toContain("withoutCookie");
    }
  });

  test("an observation that cannot be read but carried a cookie takes it away", () => {
    const shapes = record(without(), without({ url: "https://shop.example:bad/x" }));
    expect(shapes.description(DAY).withoutCookie).toBe(true);
    const bad = record(
      without(),
      without({ url: "not an address", requestHeaders: [["Cookie", "a=1"]] }),
    );
    expect(bad.description(DAY).withoutCookie).toBeUndefined();
  });

  // A fetch a service worker answers carries no Cookie header in the recorder's view (the
  // internal redirect to the intercepted channel copies none), so the recorder also says when
  // the request's container held a cookie for the site, and at the stop for the tab's.
  test("a container that held a cookie for the site takes it away, header or not", () => {
    expect(record(without({ jarCookie: true })).description(DAY).withoutCookie).toBeUndefined();
    expect(record(without({ jarCookie: false })).description(DAY).withoutCookie).toBe(true);
    const held = record(without());
    held.heldCookie();
    expect(held.description(DAY).withoutCookie).toBeUndefined();
  });

  test("clear forgets the cookie a recording saw", () => {
    const shapes = record(obs());
    shapes.clear();
    shapes.observe(without());
    expect(shapes.description(DAY).withoutCookie).toBe(true);
  });
});

// Behaviour 66, decision 44, RA18: two kinds of write are left out as telemetry, counted apart.
describe("telemetry and sensor writes", () => {
  const post = (url: string, reply: unknown = {}, over: Partial<Observation> = {}) =>
    obs({
      method: "POST",
      url,
      requestContentType: "application/json",
      requestBody: '{"sensor_data":"x"}',
      replyBody: JSON.stringify(reply),
      ...over,
    });

  test.each([
    "https://shop.example/EGO9X1Mg0/t4k1/ZrW8nB",
    "https://shop.example/Qx7Lm2Pa9/t4k1/x",
    "https://shop.example/a1/b2/",
    "https://shop.example/x9Yz12",
  ])("a write with more segments that are not literal than literal ones %s", (url) => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(post(url, { success: true }))).toBe("telemetry");
    expect(shapes.telemetry).toBe(1);
    expect(shapes.excluded).toBe(0);
    expect(shapes.observed).toBe(1);
    expect(ops(shapes)).toEqual([]);
  });

  test.each([
    ["/v1/traces", {}],
    ["/api/otlp", []],
    ["/api/telemetry/batch", ""],
    ["/api/metrics", [1, 2]],
    ["/beacon", null],
    ["/api/rum", 0],
    ["/api/sentry/envelope", "ok"],
    ["/api/analytics/events", {}],
    ["/api/collect", {}],
    ["/pixel", {}],
    ["/api/impressions", {}],
    ["/api/Metric-Batch", {}],
  ])("a write to %s whose reply holds no named field", (path, reply) => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(post(`https://shop.example${path}`, reply))).toBe("telemetry");
    expect(ops(shapes)).toEqual([]);
  });

  test("a telemetry word in a host label left of the site counts", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(post("https://metrics.shop.example/api/events", {}))).toBe("telemetry");
    // The site's own name is not read.
    const own = new RecordingShapes({ site: "beacon.example" });
    expect(
      own.observe(post("https://beacon.example/api/events", {}, { pageHost: "beacon.example" })),
    ).toBe("seen");
  });

  test("a reply with a named field keeps a write with a telemetry word", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(post("https://shop.example/api/metrics", { saved: 1 }))).toBe("seen");
    expect(shapes.observe(post("https://shop.example/api/beacon", [{ id: 1 }]))).toBe("seen");
    expect(shapes.telemetry).toBe(0);
  });

  // Zalando's OpenTelemetry export answered as a collector does, and Rohlik's click metrics: a
  // reply whose only fields acknowledge holds no data either.
  test.each([
    ["/api/otlp/trace", { partialSuccess: {} }],
    ["/services/frontend-service/metric/click/batch", { ok: true }],
    ["/api/metrics", { success: true, errors: [], result: null }],
    ["/api/telemetry", { accepted: { ok: true, items: [] } }],
    ["/api/analytics/events", [{ ok: true }]],
  ])("a write to %s whose reply only acknowledges", (path, reply) => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(
      shapes.observe(
        post(`https://www.shop.example${path}`, reply, {
          pageHost: "www.shop.example",
          requestBody: JSON.stringify({ resourceSpans: [{ scopeSpans: [] }] }),
        }),
      ),
    ).toBe("telemetry");
    expect(ops(shapes)).toEqual([]);
  });

  test("an empty reply to a write with a telemetry word is empty", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const body of ["", "  \n"]) {
      expect(
        shapes.observe(post("https://shop.example/api/otlp/trace", {}, { replyBody: body })),
      ).toBe("telemetry");
    }
  });

  test("a reply with a value beside its acknowledgement keeps the write", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const reply of [
      { ok: true, id: "x" },
      { success: true, count: 0 },
      { status: "ok" },
      { partialSuccess: { rejectedSpans: 2 } },
      [true, { ok: true, saved: [1] }],
      // Past four levels an object is not read as an acknowledgement.
      { a: { b: { c: { d: { ok: true } } } } },
    ]) {
      expect(
        shapes.observe(post("https://shop.example/api/metrics", reply)),
        JSON.stringify(reply),
      ).toBe("seen");
    }
    expect(shapes.telemetry).toBe(0);
  });

  test("a reply that cannot be read is not judged empty", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(
      shapes.observe(
        obs({
          method: "POST",
          url: "https://shop.example/api/metrics",
          requestContentType: "application/json",
          requestBody: "{}",
          replyBody: "{not json",
        }),
      ),
    ).not.toBe("telemetry");
    expect(shapes.telemetry).toBe(0);
  });

  test("words are matched whole, alone or with a final s", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const path of [
      "/api/collections",
      "/api/tracer",
      "/api/metrical",
      "/api/drum",
      "/api/pixelate",
    ]) {
      expect(shapes.observe(post(`https://shop.example${path}`, {})), path).toBe("seen");
    }
    expect(shapes.telemetry).toBe(0);
  });

  test("a GET or HEAD is never telemetry", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const method of ["GET", "HEAD"]) {
      expect(
        shapes.observe(
          obs({ method, url: "https://shop.example/EGO9X1Mg0/t4k1/ZrW8nB", replyBody: "{}" }),
        ),
      ).toBe("seen");
      expect(
        shapes.observe(obs({ method, url: "https://shop.example/api/metrics", replyBody: "{}" })),
      ).toBe("seen");
    }
    expect(shapes.telemetry).toBe(0);
  });

  test("GraphQL is never telemetry", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(
      shapes.observe(
        post(
          "https://shop.example/a1b2/c3d4/graphql",
          {},
          {
            requestBody: JSON.stringify({
              operationName: "Track",
              query: "mutation Track { track }",
            }),
          },
        ),
      ),
    ).toBe("seen");
    // By a bare id too (behaviour 70), also in a beacon's form.
    expect(
      shapes.observe(
        post(
          "https://api.shop.example/graphql",
          {},
          {
            requestHeaders: [],
            requestContentType: "text/plain;charset=UTF-8",
            requestBody: JSON.stringify({ id: "4f1c9a", variables: { term: "oat" } }),
          },
        ),
      ),
    ).toBe("seen");
    expect(shapes.telemetry).toBe(0);
  });

  test("an empty segment is not counted, and a version is literal", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(post("https://shop.example/api/v2/items/123", {}))).toBe("seen");
    expect(shapes.observe(post("https://shop.example/a/b2/", { id: 1 }))).toBe("seen");
  });

  test("an order word still leaves a request out as order or payment first", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(post("https://shop.example/api/order/metrics", {}))).toBe("excluded");
    expect([shapes.excluded, shapes.telemetry]).toEqual([1, 0]);
  });

  test("the description counts them, and says nothing when there were none", () => {
    const shapes = record(obs(), post("https://shop.example/api/metrics", {}));
    const d = shapes.description(DAY);
    expect(d.telemetry).toBe(1);
    expect(descriptionText(d)).toContain('"telemetry": 1');
    expect(descriptionText(d)).not.toContain("metrics");
    const read = readDescription(descriptionText(d));
    expect("description" in read && read.description.telemetry).toBe(1);
    const none = record(obs()).description(DAY);
    expect(none.telemetry).toBeUndefined();
    expect(descriptionText(none)).not.toContain("telemetry");
  });

  // Rohlik's tracker on a host of the site's own (Bloomreach's br-api), anonymised: JSON sent as
  // text/plain, as navigator.sendBeacon and trackers that avoid a preflight send it, to a host
  // other than the page's, with the site's cookie and no header its script set.
  const beacon = (url: string, body: unknown, reply: unknown, over: Partial<Observation> = {}) =>
    obs({
      method: "POST",
      url,
      pageHost: "www.shop.example",
      requestHeaders: [
        ["Accept", "application/json"],
        ["Accept-Language", "cs"],
        ["Referer", "https://www.shop.example/"],
        ["Origin", "https://www.shop.example"],
        ["Alt-Used", "br-api.shop.example"],
        ["Cookie", "consent=0; _id=x"],
        ["Sec-Fetch-Mode", "cors"],
        ["Priority", "u=4"],
        ["Content-Language", "cs"],
      ],
      requestContentType: "text/plain;charset=UTF-8",
      requestBody: JSON.stringify(body),
      replyBody: JSON.stringify(reply),
      ...over,
    });
  const ids = { cookie: "0f3c9a52-7d41-4b8e-9c3e-1a2b3c4d5e6f" };
  const TRACKER: [string, unknown, unknown][] = [
    [
      "/bulk",
      { commands: [{ name: "event", data: { type: "view" } }], sdk: "js", sdk_version: "4" },
      { success: true, start_time: 1, end_time: 2, results: [{ status: "ok", data: {} }] },
    ],
    [
      "/campaigns/banners/show",
      { banner_ids: ["b1"], company_id: "c1", customer_ids: ids, initiator: "page", params: {} },
      { success: true, data: [], metadata: [] },
    ],
    [
      "/managed-tags/show",
      { company_id: "c1", current_url: "https://www.shop.example/", customer_ids: ids },
      { success: true, data: [], errors: [] },
    ],
    ["/webxp/projects/c1/cookies/0f3c9a52/link-ids", { external_ids: ids }, ""],
  ];

  test.each([...TRACKER])(
    "a tracker's text/plain JSON to another host, no script header %s",
    (path, body, reply) => {
      const shapes = new RecordingShapes({ site: SITE });
      expect(shapes.observe(beacon(`https://br-api.shop.example${path}`, body, reply))).toBe(
        "telemetry",
      );
      expect(ops(shapes)).toEqual([]);
    },
  );

  test("the site's own writes in the beacon's other forms are kept", () => {
    const [, body, reply] = TRACKER[0] ?? [];
    const shapes = new RecordingShapes({ site: SITE });
    const kept = [
      // fetch sends a string as text/plain: a shop's own write on the page's host.
      beacon("https://www.shop.example/api/list/note", { product: 3 }, { ok: true, id: 3 }),
      // To another host with a header of the page's script, or with an Authorization header.
      beacon("https://api.shop.example/api/basket/items", body, reply, {
        requestHeaders: [
          ["Cookie", "session=abc"],
          ["X-CSRF-Token", "t"],
        ],
      }),
      beacon("https://api.shop.example/api/cart/lines", body, reply, {
        requestHeaders: [["Authorization", "Bearer x"]],
      }),
      // Sent as JSON, or a body that is not JSON.
      beacon("https://api.shop.example/api/list/items", body, reply, {
        requestContentType: "application/json",
      }),
      beacon("https://api.shop.example/api/list/text", body, reply, {
        requestBody: "product=3",
      }),
    ];
    for (const o of kept) expect(shapes.observe(o), o.url).toBe("seen");
    expect(shapes.telemetry).toBe(0);
  });

  test("the beacon's form is read only for a POST that is no search", () => {
    const [, body, reply] = TRACKER[0] ?? [];
    const shapes = new RecordingShapes({ site: SITE });
    // From another origin a PUT, PATCH or DELETE needs a preflight: the server opted in.
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const o = beacon("https://api.shop.example/api/list/items/3", body, reply, { method });
      expect(shapes.observe(o), method).toBe("seen");
    }
    // A search sent in the beacon's form: its words in a body field, or in the path.
    for (const [path, sent] of [
      ["/api/products", { query: "oat", limit: 5 }],
      ["/api/products", [{ q: "oat" }]],
      ["/search/products", { filters: [], page: 1 }],
    ] as [string, unknown][]) {
      const o = beacon(`https://api.shop.example${path}`, sent, {
        items: [{ id: 1, name: "Oat" }],
      });
      expect(shapes.observe(o), `${path} ${JSON.stringify(sent)}`).toBe("seen");
    }
    expect(shapes.telemetry).toBe(0);
  });

  test("an order or payment request in the beacon's form is left out as one", () => {
    const shapes = new RecordingShapes({ site: SITE });
    const o = beacon("https://api.shop.example/api/payment/intent", { amount: 1 }, { id: "x" });
    expect(shapes.observe(o)).toBe("excluded");
    expect([shapes.excluded, shapes.telemetry]).toEqual([1, 0]);
  });

  // A product's name in a path may hold a telemetry word: a basket or list write that answers
  // with an acknowledgement stays a write.
  test.each([
    ["/api/basket/items/google-pixel", { ok: true }],
    ["/api/basket/items/pixel-9-pro", ""],
    ["/api/wishlist/dark-rum", { success: true }],
    ["/api/products/google-pixel/reviews", { ok: true }],
    ["/api/cart/lines", {}],
  ])("a shop's write to %s is not telemetry by a product's name", (path, reply) => {
    const shapes = new RecordingShapes({ site: SITE });
    const o = post(`https://shop.example${path}`, reply, {
      requestBody: JSON.stringify({ quantity: 1 }),
      ...(reply === "" ? { replyBody: "" } : {}),
    });
    expect(shapes.observe(o)).toBe("seen");
  });

  // The writes of the 2026-12-06 shop recordings and of the fixture shop, anonymised: none of them
  // is telemetry.
  test.each([
    ["/kr-api/basket/active", { storeId: "N1", skipClearClosedDeliverySlot: false }],
    ["/kr-api/offer-category", { category: { kind: "x" }, limit: 5, offset: 0 }],
    ["/kr-api/products/by-slugs", { slugs: ["oat-drink"], storeId: "N1" }],
    ["/kr-api/stores/search", { query: "espoo", limit: 5, offset: 0 }],
    ["/kr-api/tos-offers", { storeId: "N1", pricing: {} }],
    ["/kr-api/v2/product-search/milk", { storeId: "N1", limit: 5 }],
    ["/kr-api/v2/products/6410405/availability", { storeId: "N1" }],
    ["/api/v1/filters/category", { categoryId: 300, categoryType: "normal", filters: [] }],
    ["/api/v1/filters/search", { search: "milk", filters: [], isFuzzy: false }],
    ["/api/basket/items", { product: 1, quantity: 2 }],
    ["/api/cart", { product: 1, quantity: 2 }],
    ["/api/list/items", { product: 1, quantity: 2 }],
    ["/checkout/cart/add", { product: 1, qty: 2 }],
    ["/api/trpc/list.add", { 0: { json: { product: 1, quantity: 2 } } }],
  ])("a shop's write %s is never telemetry", (path, body) => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const over of [
      {},
      { requestHeaders: [] },
      { requestContentType: "text/plain;charset=UTF-8" },
      { url: `https://api.shop.example${path}`, requestHeaders: [["Cookie", "session=abc"]] },
      {
        url: `https://api.shop.example${path}`,
        requestContentType: "text/plain;charset=UTF-8",
        requestHeaders: [
          ["Cookie", "session=abc"],
          ["X-Requested-With", "XMLHttpRequest"],
        ],
      },
    ] as Partial<Observation>[]) {
      const o = post(
        `https://shop.example${path}`,
        { ok: true },
        {
          requestBody: JSON.stringify(body),
          ...over,
        },
      );
      expect(shapes.observe(o), `${o.url} ${JSON.stringify(over)}`).not.toBe("telemetry");
    }
    expect(shapes.telemetry).toBe(0);
  });

  test("clear forgets the count", () => {
    const shapes = record(post("https://shop.example/api/metrics", {}));
    shapes.clear();
    expect(shapes.telemetry).toBe(0);
  });
});

describe("a script-set Accept is kept with its operation (behaviour 56, decision 38)", () => {
  const search = (accept: string | null, over: Partial<Observation> = {}) =>
    obs({
      url: "https://shop.example/api/search?q=oat",
      requestHeaders: [
        ...(accept === null ? [] : [["Accept", accept] as [string, string]]),
        ["Cookie", "sid=kx81secretvalue; store=K204"],
      ],
      ...over,
    });
  const accept = (shapes: RecordingShapes) => byId(shapes, "get-api-search").accept;

  test("a site's own media type is kept from one request, its spaces dropped", () => {
    expect(accept(record(search("application/x.shop.search+json; version=2")))).toBe(
      "application/x.shop.search+json;version=2",
    );
  });

  test("a list of ranges is kept as the page sent it", () => {
    expect(accept(record(search("application/json, text/plain, */*")))).toBe(
      "application/json,text/plain,*/*",
    );
  });

  test("the browser's */*, or none, keeps nothing, and leaves a script's value alone", () => {
    expect(accept(record(search("*/*")))).toBeUndefined();
    expect(accept(record(search(null)))).toBeUndefined();
    expect(
      accept(
        record(search("*/*"), search("application/x.shop.search+json;version=2"), search(null)),
      ),
    ).toBe("application/x.shop.search+json;version=2");
  });

  test("two values in one operation keep neither", () => {
    expect(
      accept(record(search("application/x.shop+json;version=2"), search("application/json"))),
    ).toBeUndefined();
  });

  test("a value against the grammar or the filter keeps nothing, and its operation still works", () => {
    for (const bad of [
      'application/json;profile="x"',
      "application/json;session=1",
      "application/json;v=aB3dE6gH9jK2mN5pQ8sT",
      "application/json;v=12345",
      "application/json ",
      "x".repeat(129),
    ]) {
      const shapes = record(search(bad));
      expect(accept(shapes)).toBeUndefined();
      expect(byId(shapes, "get-api-search").callable).toBe(true);
    }
  });

  test("test 2: a value that holds a cookie's or a sign-in header's is not kept", () => {
    expect(accept(record(search("application/x.kx81secretvalue+json")))).toBeUndefined();
    // The cookie of another request of the recording counts as well, seen before or after.
    expect(
      accept(
        record(
          search("application/x.tokqaxcembz+json", {
            requestHeaders: [["Accept", "application/x.tokqaxcembz+json"]],
          }),
          obs({ requestHeaders: [["Cookie", "t=tokqaxcembz"]] }),
        ),
      ),
    ).toBeUndefined();
    expect(
      accept(
        record(
          search("application/x.abcdefgh12+json", {
            requestHeaders: [
              ["Accept", "application/x.abcdefgh12+json"],
              ["Authorization", "Bearer abcdefgh12"],
            ],
          }),
        ),
      ),
    ).toBeUndefined();
    // A script-set header whose name reads as a credential's, and a Digest parameter.
    for (const header of [
      ["X-Auth-Token", "abcdefghij"],
      ["Authorization", 'Digest nonce="abcdefghij", realm="shop"'],
    ] as [string, string][]) {
      expect(
        accept(
          record(
            search("application/x.abcdefghij+json", {
              requestHeaders: [["Accept", "application/x.abcdefghij+json"], header],
            }),
          ),
        ),
      ).toBeUndefined();
    }
    // A part under 8 characters is not compared: `K204` is the store cookie's value.
    expect(accept(record(search("application/x.k204+json")))).toBe("application/x.k204+json");
  });

  test("literals merged into one operation keep their Accept when it agrees", () => {
    const at = (word: string, a: string) =>
      obs({ url: `https://shop.example/api/${word}`, requestHeaders: [["Accept", a]] });
    const one = "application/x.list+json";
    const merged = record(at("alpha", one), at("beta", one), at("gamma", one));
    expect(byId(merged, "get-api-p1").accept).toBe(one);
    const split = record(at("alpha", one), at("beta", one), at("gamma", "application/json"));
    expect(byId(split, "get-api-p1").accept).toBeUndefined();
  });

  test("the description reads it back, and refuses one that breaks the rule", () => {
    const shapes = record(search("application/x.shop.search+json;version=2"));
    const text = descriptionText(shapes.description(DAY));
    const read = readDescription(text);
    expect(read).not.toHaveProperty("error");
    expect(descriptionText((read as { description: never }).description)).toBe(text);
    for (const bad of ['application/json;a="b"', "application/json;token=1", 7, "", null]) {
      const parsed = JSON.parse(text);
      parsed.operations[0].accept = bad;
      expect(readDescription(JSON.stringify(parsed))).toHaveProperty("error");
    }
    // A description kept before the key still loads.
    const old = JSON.parse(text);
    delete old.operations[0].accept;
    expect(readDescription(JSON.stringify(old))).not.toHaveProperty("error");
  });
});

// Behaviour 56's second half: the Content-Type of a body Vimma sends again, kept by the rule of
// the Accept and held to the format the body was read as, so that a call reaches the same parser.
describe("a body's Content-Type is kept with its operation (behaviour 56, decision 38)", () => {
  const post = (contentType: string, body: string | null, over: Partial<Observation> = {}) =>
    obs({
      method: "POST",
      url: "https://shop.example/api/list/items",
      requestHeaders: [["Cookie", "sid=kx81secretvalue; store=K204"]],
      requestContentType: contentType,
      requestBody: body,
      ...over,
    });
  const json = JSON.stringify({ product: 3, quantity: 1 });
  const op = (shapes: RecordingShapes) => byId(shapes, "post-api-list-items");

  test("a site's own JSON type is kept from one request, its spaces dropped, and stays callable", () => {
    const kept = op(record(post("application/vnd.shop.list+json; version=1", json)));
    expect(kept).toMatchObject({
      callable: true,
      contentType: "application/vnd.shop.list+json;version=1",
      body: { type: "json", fields: { product: "number", quantity: "number" } },
    });
    expect(kept.body).not.toHaveProperty("contentType");
  });

  test("JSON as text and a form keep their own type too, with its charset", () => {
    expect(op(record(post("application/json;charset=UTF-8", json))).contentType).toBe(
      "application/json;charset=UTF-8",
    );
    const text = op(record(post("text/plain", json)));
    expect(text).toMatchObject({ contentType: "text/plain", body: { contentType: "text/plain" } });
    expect(
      op(record(post("application/x-www-form-urlencoded; charset=UTF-8", "product=3&qty=1"))),
    ).toMatchObject({
      callable: true,
      contentType: "application/x-www-form-urlencoded;charset=UTF-8",
      body: { type: "form" },
    });
  });

  test("the type Vimma sends anyway is not written", () => {
    for (const [type, body] of [
      ["application/json", json],
      ["text/plain;charset=UTF-8", json],
      ["text/plain;charset=utf-8", json],
      ["application/x-www-form-urlencoded", "product=3"],
    ] as [string, string][]) {
      const kept = op(record(post(type, body)));
      expect(kept.callable, type).toBe(true);
      expect(kept, type).not.toHaveProperty("contentType");
    }
  });

  test("GraphQL by POST keeps its type; by GET, or a GET with a type and no body, keeps none", () => {
    const hash = "a".repeat(64);
    const sent = {
      operationName: "Cart",
      variables: {},
      extensions: { persistedQuery: { version: 1, sha256Hash: hash } },
    };
    const shapes = record(
      obs({
        method: "POST",
        url: "https://shop.example/graphql",
        requestContentType: "application/json; charset=utf-8",
        requestBody: JSON.stringify(sent),
      }),
    );
    expect(byId(shapes, "graphql-Cart").contentType).toBe("application/json;charset=utf-8");
    const byGet = record(
      obs({
        url:
          "https://shop.example/graphql?operationName=Cart&variables=%7B%7D&extensions=" +
          encodeURIComponent(JSON.stringify(sent.extensions)),
        requestContentType: "application/vnd.shop+json",
      }),
    );
    expect(byId(byGet, "graphql-Cart")).not.toHaveProperty("contentType");
    const rest = record(obs({ requestContentType: "application/vnd.shop+json" }));
    expect(byId(rest, "get-api-products-p1")).not.toHaveProperty("contentType");
  });

  test("a type of another format keeps nothing, and its body is still not sent", () => {
    for (const type of [
      "multipart/form-data; boundary=x",
      "multipart/form-data",
      "application/xml",
      "text/csv",
      "application/graphql",
    ]) {
      const kept = op(record(post(type, json)));
      expect(kept.callable, type).toBe(false);
      expect(kept.body?.type, type).toBe("other");
      expect(kept, type).not.toHaveProperty("contentType");
    }
  });

  test("a type against the grammar or the filter keeps nothing, and its call sends Vimma's own", () => {
    for (const bad of [
      'application/vnd.shop+json;profile="x"',
      "application/vnd.shop+json;session=1",
      "application/vnd.shop+json;boundary=aB3dE6gH9jK2mN5pQ8sT",
      "application/vnd.shop+json;v=12345",
      "application/vnd.shop+json;v=abcdefghijklmnopq",
      `application/${"x".repeat(130)}+json`,
    ]) {
      const kept = op(record(post(bad, json)));
      expect(kept.callable, bad).toBe(true);
      expect(kept.body?.type, bad).toBe("json");
      expect(kept, bad).not.toHaveProperty("contentType");
    }
  });

  test("a charset other than UTF-8, a repeated or boundary parameter, or JSON under another top type keeps nothing", () => {
    // Vimma encodes every body as UTF-8: a server that honours another charset would read the
    // fields otherwise (UTF-7's `+ACI-` is a quote).
    for (const bad of [
      "application/json;charset=utf-7",
      "application/json;charset=UTF-16",
      "application/json;charset=utf-8;charset=utf-7",
      "application/json;version=1;Version=2",
      "application/json;boundary=x",
      // RFC 2231's extended names, which some servers read as the plain one.
      "application/json;charset*=utf-7",
      "application/json;charset=utf-8;charset*=utf-7",
      "application/json;boundary*=x",
      "application/+json",
      "multipart/form-data+json;boundary=abc",
      "text/xml+json",
    ]) {
      const kept = op(record(post(bad, json)));
      expect(kept, bad).not.toHaveProperty("contentType");
    }
    expect(op(record(post("text/plain;charset=utf-7", json)))).not.toHaveProperty("contentType");
    expect(
      op(record(post("application/x-www-form-urlencoded;charset=utf-7", "product=3"))),
    ).not.toHaveProperty("contentType");
    expect(op(record(post("application/json;charset=Utf-8", json))).contentType).toBe(
      "application/json;charset=Utf-8",
    );
  });

  test("two types in one operation keep neither; a request without a body does not count", () => {
    expect(
      op(record(post("application/vnd.shop+json", json), post("application/json", json))),
    ).not.toHaveProperty("contentType");
    expect(op(record(post("application/vnd.shop+json", json), post("", null))).contentType).toBe(
      "application/vnd.shop+json",
    );
  });

  test("test 2: a type that holds a cookie's value is not kept", () => {
    expect(op(record(post("application/x.kx81secretvalue+json", json)))).not.toHaveProperty(
      "contentType",
    );
  });

  test("the description reads it back, and refuses one that breaks the rule or its body", () => {
    const shapes = record(post("application/vnd.shop.list+json; version=1", json));
    const text = descriptionText(shapes.description(DAY));
    const read = readDescription(text);
    expect(read).not.toHaveProperty("error");
    expect(descriptionText((read as { description: never }).description)).toBe(text);
    const change = (f: (o: Record<string, unknown>) => void) => {
      const parsed = JSON.parse(text);
      f(parsed.operations[0]);
      return readDescription(JSON.stringify(parsed));
    };
    for (const bad of [
      'application/json;a="b"',
      "application/json;token=1",
      "application/json,text/plain",
      "application/json;charset=utf-7",
      "multipart/form-data+json",
      // Another format than the body's: a parser that would read Vimma's text otherwise.
      "multipart/form-data",
      "application/x-www-form-urlencoded",
      "text/plain",
      "application/xml",
      7,
      "",
      null,
    ]) {
      expect(
        change((o) => (o.contentType = bad)),
        String(bad),
      ).toHaveProperty("error");
    }
    // A form takes a form's type, JSON sent as text its own.
    expect(
      change((o) => {
        o.body = { type: "form", fields: { product: "string" } };
        o.contentType = "application/json";
      }),
    ).toHaveProperty("error");
    expect(
      change((o) => {
        o.body = { type: "json", contentType: "text/plain", fields: { product: "number" } };
        o.contentType = "text/plain;version=1";
      }),
    ).not.toHaveProperty("error");
    // An operation that sends no body has no type to send it with.
    expect(
      change((o) => {
        o.body = { type: "other", contentType: "text/csv" };
        o.callable = false;
      }),
    ).toHaveProperty("error");
    expect(
      change((o) => {
        o.body = null;
      }),
    ).toHaveProperty("error");
    // A description kept before the key still loads.
    expect(change((o) => delete o.contentType)).not.toHaveProperty("error");
  });
});

// Behaviours 57 and 58: what a recording hands the filter, and what it keeps beside shapes.
describe("RecordingShapes.constants (behaviours 57 and 58)", () => {
  const api = (path: string, over: Partial<Observation> = {}) =>
    obs({
      url: `https://shop.example${path}`,
      requestHeaders: [
        ["X-Shop-Build", "25104"],
        ["Cookie", "sid=kx81secretvalue; store=K204"],
      ],
      ...over,
    });

  test("a script-set header, query parameters and body fields, counted across operations", () => {
    const shapes = record(
      api("/api/search?q=oat&storeId=K204&companyId=1"),
      api("/api/search?q=rye&storeId=K204&companyId=1"),
      api("/api/products/3?storeId=K204"),
      obs({
        method: "POST",
        url: "https://shop.example/api/list",
        requestHeaders: [["X-Shop-Build", "25104"]],
        requestContentType: "application/json",
        requestBody: JSON.stringify({ companyId: 1, source: "webshop", nested: { a: "b" } }),
      }),
      obs({
        method: "POST",
        url: "https://shop.example/api/list",
        requestContentType: "application/json",
        requestBody: JSON.stringify({ source: "webshop", nested: { a: "b" } }),
      }),
      obs({
        method: "POST",
        url: "https://shop.example/api/list",
        requestContentType: "application/json",
        requestBody: JSON.stringify({ source: "webshop", nested: { a: "b" } }),
      }),
    );
    expect(shapes.constants()).toEqual({
      headers: [["X-Shop-Build", "25104"]],
      // storeId K204 is a cookie's value, but under 8 characters it is not compared (test 2).
      // Three requests each, so by name; a query's "1" and a body's 1 are one number, and the
      // write's body counts with the reads' queries. `source` only the list's POST sent, a
      // write's body, which is the agent's to fill (decision 68).
      defaults: [
        ["companyId", 1],
        ["storeId", "K204"],
      ],
      more: 0,
    });
    // The description holds no kept value.
    const text = descriptionText(shapes.description(DAY));
    expect(text).not.toContain("25104");
    expect(text).not.toContain("webshop");
  });

  test("a GraphQL operation's variables, by POST and by GET, and not its own query names", () => {
    const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
    const ext = encodeURIComponent(JSON.stringify({ persistedQuery: { sha256Hash: HASH } }));
    const get = (term: string) =>
      obs({
        url:
          `https://api.shop.example/graphql?operationName=Search&variables=` +
          `${encodeURIComponent(JSON.stringify({ storeId: "N106", term }))}&extensions=${ext}`,
      });
    const shapes = record(get("oat"), get("rye"), get("tea"));
    expect(shapes.constants()).toEqual({ headers: [], defaults: [["storeId", "N106"]], more: 0 });
  });

  // Decision 68: K-Ruoka's search is a POST whose body sends the store's id and an offset, and
  // its basket a POST whose body sends a quantity of 1 at each add.
  test("a write's body is not kept, a POST search's is; a paging name is never kept", () => {
    const post = (path: string, body: object) =>
      obs({
        method: "POST",
        url: `https://shop.example${path}`,
        requestContentType: "application/json",
        requestBody: JSON.stringify(body),
      });
    const search = (words: string) =>
      post(`/kr-api/v2/product-search/${words}`, { storeId: "N106", offset: 0 });
    const add = (product: number) => post("/api/basket/items", { product, quantity: 1 });
    const shapes = record(search("oat"), search("rye"), search("tea"), add(1), add(2), add(3));
    expect(shapes.constants()).toEqual({ headers: [], defaults: [["storeId", "N106"]], more: 0 });
    // Fewer than three words keep the word literal in the path: still a search.
    expect(record(search("oat"), search("oat"), search("oat")).constants().defaults).toEqual([
      ["storeId", "N106"],
    ]);
    expect(record(search("oat"), search("oat"), search("rye")).constants().defaults).toEqual([
      ["storeId", "N106"],
    ]);
    // A change after the search's word is a write's path.
    const changes = () => post("/api/search/add-to-cart", { storeId: "N106" });
    expect(record(changes(), changes(), changes()).constants().defaults).toEqual([]);
    // A name in a write's query is kept from there, though its body sent it too.
    const both = () => post("/api/basket/items?storeId=N106", { storeId: "N106", quantity: 1 });
    expect(record(both(), both(), both()).constants().defaults).toEqual([["storeId", "N106"]]);
  });

  // Decision 74: K-Ruoka's search answers 400 without the offset its page always sent, which
  // decision 68 keeps no value of; the description names it, so the agent is told to pass it.
  test("a paging name every request of an operation sent is named, never its value", () => {
    const search = (words: string, query: string) =>
      obs({ url: `https://shop.example/api/search?q=${words}&${query}` });
    const shapes = record(
      search("oat", "offset=0&limit=24&storeId=N106"),
      search("rye", "offset=0&limit=24&storeId=N106"),
      search("tea", "offset=24&storeId=N106"),
    );
    const op = byId(shapes, "get-api-search");
    expect(op.query).toEqual(["limit", "offset", "q", "storeId"]);
    // limit was left out once, and storeId is no paging name (decision 68 keeps its value).
    expect(op.paging).toEqual(["offset"]);
    expect(descriptionText(shapes.description(DAY))).not.toContain('"24"');
    // Fewer requests than test 1's three say too little: a shop that takes the words alone
    // (Lidl's search, sent once) is not made to require its offset.
    const twice = record(search("oat", "offset=0"), search("rye", "offset=0"));
    expect(Object.hasOwn(byId(twice, "get-api-search"), "paging")).toBe(false);
    // None sent every time: no key, so that a description kept before it reads as it did.
    const once = record(search("oat", "page=2"), search("rye", "limit=5"));
    expect(Object.hasOwn(byId(once, "get-api-search"), "paging")).toBe(false);
  });

  test("a request left out (order or payment) is not read, nor is a reply's value", () => {
    const shapes = record(
      api("/api/checkout?storeId=K204"),
      api("/api/checkout?storeId=K204"),
      api("/api/checkout?storeId=K204"),
      // Without the fixture's lang=fi, an edition's value that one request keeps (decision 61).
      obs({
        url: "https://shop.example/api/products/17",
        replyBody: JSON.stringify({ storeId: "K204" }),
      }),
    );
    expect(shapes.constants().defaults).toEqual([]);
  });

  test("test 2: a value a reply's Set-Cookie set, or a cookie sent, is refused", () => {
    const set = (over: Partial<Observation> = {}) =>
      api("/api/search?ref=kqwnxzpltrab", { ...over });
    expect(record(set(), set(), set()).constants().defaults).toEqual([["ref", "kqwnxzpltrab"]]);
    expect(
      record(
        obs({ url: "https://shop.example/api/session", replyCookies: ["kqwnxzpltrab"] }),
        set(),
        set(),
        set(),
      ).constants().defaults,
    ).toEqual([]);
    expect(
      record(set(), set(), set({ requestHeaders: [["Cookie", "t=kqwnxzpltrab"]] })).constants()
        .defaults,
    ).toEqual([]);
  });

  test("clear() drops every value", () => {
    const shapes = record(api("/api/search?storeId=K204"), api("/api/search?storeId=K204"));
    shapes.clear();
    shapes.observe(api("/api/search?storeId=K204"));
    expect(shapes.constants().defaults).toEqual([]);
  });
});

// The security review of Delivery 7.2: what test 2 sees, what is followed, and the bounds.
describe("RecordingShapes.constants: the review's findings", () => {
  const q = (query: string, over: Partial<Observation> = {}) =>
    obs({ url: `https://shop.example/api/search?${query}`, ...over });
  const thrice = (o: Observation) => [o, o, o];

  test("a parameter's value that an earlier reply held is refused, as a derived one is", () => {
    const listRead = obs({
      url: "https://shop.example/api/lists",
      replyBody: JSON.stringify({ listRef: "qwkzmxnbvcpl" }),
    });
    expect(record(listRead, ...thrice(q("ref=qwkzmxnbvcpl"))).constants().defaults).toEqual([]);
  });

  test("a reply's value is remembered past a long recording, and inside a list", () => {
    const first = obs({
      url: "https://shop.example/api/lists",
      replyBody: JSON.stringify({ listRef: "qwkzmxnbvcpl" }),
    });
    const filler = Array.from({ length: 30 }, (_, k) =>
      obs({
        url: `https://shop.example/api/fill/${String.fromCharCode(97 + (k % 26))}`,
        replyBody: JSON.stringify(
          Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, `fillvalue${k}x${i}`])),
        ),
      }),
    );
    expect(record(first, ...filler, ...thrice(q("ref=qwkzmxnbvcpl"))).constants().defaults).toEqual(
      [],
    );
    const listed = obs({
      url: "https://shop.example/api/lists",
      replyBody: JSON.stringify({ lists: [{ id: "zzkwqmxnbvpl" }] }),
    });
    expect(record(listed, ...thrice(q("ref=zzkwqmxnbvpl"))).constants().defaults).toEqual([]);
    // A write's reply is no read's: its values are not refused for it.
    const posted = obs({
      method: "POST",
      url: "https://shop.example/api/lists",
      replyBody: JSON.stringify({ listRef: "qwkzmxnbvcpl" }),
    });
    expect(record(posted, ...thrice(q("ref=qwkzmxnbvcpl"))).constants().defaults).toEqual([
      ["ref", "qwkzmxnbvcpl"],
    ]);
  });

  test("a value that holds or sits inside a cookie's, or a never-list header's, is refused", () => {
    const cookie = (v: string) =>
      q(`ref=${v}`, { requestHeaders: [["Cookie", "t=zzqwkzmxnbvcplzz"]] });
    expect(record(...thrice(cookie("qwkzmxnbvcpl"))).constants().defaults).toEqual([]);
    const auth = q("ref=qwkzmxnbvcpl", {
      requestHeaders: [["Authorization", "Bearer qwkzmxnbvcpl"]],
    });
    expect(record(...thrice(auth)).constants().defaults).toEqual([]);
    const ua = q("ref=qwkzmxnbvcpl", { requestHeaders: [["User-Agent", "x qwkzmxnbvcpl y"]] });
    expect(record(...thrice(ua)).constants().defaults).toEqual([]);
  });

  test("addOrigin: the container's cookies at the stop are test 2's too", () => {
    const shapes = record(...thrice(q("ref=qwkzmxnbvcpl")));
    expect(shapes.constants().defaults).toEqual([["ref", "qwkzmxnbvcpl"]]);
    shapes.addOrigin(["qwkzmxnbvcpl"]);
    expect(shapes.constants().defaults).toEqual([]);
  });

  test("a nameless cookie, and more than 64 Set-Cookie values, are all compared", () => {
    expect(
      record(
        ...thrice(q("ref=qwkzmxnbvcpl", { requestHeaders: [["Cookie", "qwkzmxnbvcpl"]] })),
      ).constants().defaults,
    ).toEqual([]);
    const many = Array.from(
      { length: 70 },
      (_, i) => `cookievalue${String.fromCharCode(97 + (i % 26))}${i}`,
    );
    many.push("qwkzmxnbvcpl");
    expect(
      record(
        obs({ url: "https://shop.example/api/products/17", replyCookies: many }),
        ...thrice(q("ref=qwkzmxnbvcpl")),
      ).constants().defaults,
    ).toEqual([]);
  });

  test("a body the shape holds as the plain object, and a GraphQL request without a name, keep nothing", () => {
    const wide = Object.fromEntries(
      Array.from({ length: 71 }, (_, i) => [
        `f${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
        "x",
      ]),
    );
    const post = (body: unknown) =>
      obs({
        method: "POST",
        url: "https://shop.example/api/settings",
        requestContentType: "application/json",
        requestBody: JSON.stringify(body),
      });
    expect(record(...thrice(post(wide))).constants()).toEqual({
      headers: [],
      defaults: [],
      more: 0,
    });
    const nameless = obs({
      method: "POST",
      url: "https://shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify({ query: "{ me { id } }" }),
    });
    expect(record(...thrice(nameless)).constants().defaults).toEqual([]);
  });

  test("an own-host request that left no shape still refuses a name it carried with another value", () => {
    const text = q("storeId=K205", { replyContentType: "text/html", replyBody: "<p>" });
    expect(record(...thrice(q("storeId=K204")), text).constants().defaults).toEqual([]);
  });

  test("a request with a payment signal is not read", () => {
    expect(
      record(...thrice(q("storeId=K204", { paymentSignal: true }))).constants().defaults,
    ).toEqual([]);
  });

  test("planted credential forms in every parameter position are never kept (property)", async () => {
    const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
    const forms = fc.oneof(
      fc.uuid(),
      fc.stringMatching(/^[0-9a-f]{16,24}$/),
      fc.stringMatching(/^[A-Z][a-z][0-9][A-Za-z0-9]{17,25}$/),
      fc.stringMatching(/^[1-9][0-9]{4,11}$/),
    );
    await fc.assert(
      fc.property(forms, fc.integer({ min: 0, max: 4 }), (value, where) => {
        const enc = encodeURIComponent;
        const o = [
          q(`ref=${enc(value)}`),
          q("q=x", { requestHeaders: [["X-Ref", value]] }),
          obs({
            method: "POST",
            url: "https://shop.example/api/list",
            requestContentType: "application/json",
            requestBody: JSON.stringify({ ref: value }),
          }),
          obs({
            method: "POST",
            url: "https://api.shop.example/graphql",
            requestContentType: "application/json",
            requestBody: JSON.stringify({
              operationName: "Search",
              query: "query Search($ref: String) { s(ref: $ref) { a } }",
              variables: { ref: value },
            }),
          }),
          obs({
            url:
              `https://api.shop.example/graphql?operationName=Feed&variables=${enc(JSON.stringify({ ref: value }))}` +
              `&extensions=${enc(JSON.stringify({ persistedQuery: { sha256Hash: HASH } }))}`,
          }),
        ][where] as Observation;
        expect(JSON.stringify(record(o, o, o).constants())).not.toContain(value);
      }),
    );
  });
});

// Decision 61: values the page always sends, which real shops' recordings left out. S-kaupat's
// GraphQL reads send storeId, which each reply names back; Lidl's search, sent once on a filter's
// click, needs assortment, locale and version, and another of its reads sends locale otherwise.
describe("RecordingShapes.constants: an echoed value and values kept per operation (decision 61)", () => {
  const HASH = "85a4eed2f0a1e3269ac49b94276ca952922568369d85ddd5dcee34481e4c0f91";
  const ext = encodeURIComponent(JSON.stringify({ persistedQuery: { sha256Hash: HASH } }));
  const products = (queryString: string) =>
    obs({
      url:
        `https://api.shop.example/?operationName=RemoteFilteredProducts&variables=` +
        `${encodeURIComponent(JSON.stringify({ storeId: "513971200", queryString }))}` +
        `&extensions=${ext}`,
      replyBody: JSON.stringify({ data: { store: { id: "513971200", products: { total: 3 } } } }),
    });

  test("a value the page sent before any reply held it is kept, though later replies name it", () => {
    const kept = record(products("maito"), products("kahvi"), products("leipä")).constants();
    expect(kept.defaults).toEqual([["storeId", "513971200"]]);
  });

  test("a value a reply held before the page first sent it is still refused", () => {
    const store = obs({
      url: "https://api.shop.example/store/current",
      replyBody: JSON.stringify({ store: { id: "513971200" } }),
    });
    const kept = record(store, products("maito"), products("kahvi"), products("leipä"));
    expect(kept.constants().defaults).toEqual([]);
  });

  test("a value a write's reply, or a reply that is not JSON, handed out first is still refused", () => {
    const made = obs({
      method: "POST",
      url: "https://api.shop.example/session/store",
      replyBody: JSON.stringify({ chosen: "513971200" }),
    });
    const page = obs({
      url: "https://api.shop.example/store.txt",
      replyContentType: "text/html",
      replyBody: "<p data-store='513971200'>store</p>",
    });
    const echoed = (first: Observation) =>
      record(first, products("maito"), products("kahvi"), products("leipä")).constants().defaults;
    expect(echoed(made)).toEqual([]);
    expect(echoed(page)).toEqual([]);
  });

  test("a search sent once keeps its edition's values, and a locale with its own operation", () => {
    const search = obs({
      url:
        "https://shop.example/q/api/search?q=kahvi&category=Ruoka%20ja%20juoma&fetchsize=48" +
        "&locale=fi_FI&assortment=FI&offset=0&version=2.1.0",
      replyBody: JSON.stringify({ numFound: 5, items: [] }),
    });
    const disclaimer = obs({
      url: "https://shop.example/n/disclaimer-text/Basic?locale=fi-FI",
      replyBody: JSON.stringify({ text: "Hinnat sisältävät arvonlisäveron" }),
    });
    const shapes = record(disclaimer, disclaimer, disclaimer, disclaimer, search);
    const ids = ops(shapes).map((o) => o.id);
    const searchId = ids.find((id) => id.includes("search")) as string;
    const disclaimerId = ids.find((id) => id.includes("disclaimer")) as string;
    expect(shapes.constants()).toEqual({
      headers: [],
      defaults: [
        ["assortment", "FI"],
        ["version", "2.1.0"],
      ],
      scoped: [
        ["locale", "fi-FI", [disclaimerId]],
        ["locale", "fi_FI", [searchId]],
      ],
      carried: [["locale", [disclaimerId, searchId].sort()]],
      more: 0,
    });
  });
});

// Behaviour 57's test 2 and decision 61 read every string of a reply up to the bounds of the walk
// (64 levels, 300,000 values, 512 KiB of text that is not JSON) and of the recorder's body limit.
// A reply past one of them may hold a string that was not read, so every later value long enough
// to be checked counts as one a reply held, as past the bound of remembered strings.
describe("RecordingShapes.constants: a reply too large or deep to read in full", () => {
  const VALUE = "qwkzmxnbvcpl";
  const q = (query: string) => obs({ url: `https://shop.example/api/search?${query}` });
  const thrice = (o: Observation) => [o, o, o];
  const deep = (inner: unknown, levels: number) => {
    let v = inner;
    for (let i = 0; i < levels; i++) v = { a: v };
    return v;
  };
  const read = (body: unknown) =>
    obs({ url: "https://shop.example/api/lists", replyBody: JSON.stringify(body) });
  const numbers = (n: number) => Array.from({ length: n }, (_, i) => i);

  test("a value past the depth of the walk is refused", () => {
    expect(
      record(read(deep(VALUE, 64)), ...thrice(q(`ref=${VALUE}`))).constants().defaults,
    ).toEqual([]);
    expect(
      record(read(deep(VALUE, 65)), ...thrice(q(`ref=${VALUE}`))).constants().defaults,
    ).toEqual([]);
    expect(
      record(read(deep(VALUE, 200)), ...thrice(q(`ref=${VALUE}`))).constants().defaults,
    ).toEqual([]);
  });

  test("a value past the count of values the walk reads is refused", () => {
    const long = read({ list: numbers(300_001), id: VALUE });
    expect(record(long, ...thrice(q(`ref=${VALUE}`))).constants().defaults).toEqual([]);
  });

  test("after such a reply, a value no reply named is refused too, a shorter one is not", () => {
    const long = read({ list: numbers(300_001) });
    expect(
      record(long, ...thrice(q("ref=zzkwqmxnbvpl&lang=fi&size=48"))).constants().defaults,
    ).toEqual([
      ["lang", "fi"],
      ["size", "48"],
    ]);
  });

  test("a reply at the bounds is read in full; one past them refuses later values", () => {
    const later = (first: Observation) =>
      record(first, ...thrice(q("ref=zzkwqmxnbvpl"))).constants().defaults;
    expect(later(read(deep(0, 64)))).toEqual([["ref", "zzkwqmxnbvpl"]]);
    expect(later(read(deep(0, 65)))).toEqual([]);
    expect(later(read({ list: numbers(299_998) }))).toEqual([["ref", "zzkwqmxnbvpl"]]);
    expect(later(read({ list: numbers(299_999) }))).toEqual([]);
  });

  test("a reply nested far past the depth of the walk is taken whole and refuses later values", () => {
    const levels = 200_000;
    const nested = obs({
      url: "https://shop.example/api/lists",
      replyBody: `${"[".repeat(levels)}"${VALUE}"${"]".repeat(levels)}`,
    });
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(nested)).toBe("seen");
    for (const o of thrice(q("ref=zzkwqmxnbvpl&lang=fi"))) shapes.observe(o);
    expect(shapes.constants().defaults).toEqual([["lang", "fi"]]);
  });

  test("a reply's strings are remembered to 16,384, short, long and repeated ones aside", () => {
    const strings = (n: number) => [
      ...Array.from({ length: n }, (_, i) => `str${String(i).padStart(5, "0")}`),
      "str00000",
      ...Array.from({ length: 100 }, (_, i) => `s${i}`),
      ...Array.from({ length: 100 }, (_, i) => `${"l".repeat(30)}${String(i).padStart(3, "0")}`),
    ];
    // A read left out has its reply read by the walk alone (behaviour 63's index aside).
    const left = (n: number) =>
      obs({
        url: "https://shop.example/api/checkout/lists",
        replyBody: JSON.stringify(strings(n)),
      });
    // Searches whose replies hold no string, so that only the first reply counts.
    const search = obs({
      url: "https://shop.example/api/search?ref=zzkwqmxnbvpl",
      replyBody: "{}",
    });
    const later = (first: Observation) => record(first, ...thrice(search)).constants().defaults;
    expect(later(left(16_384))).toEqual([["ref", "zzkwqmxnbvpl"]]);
    expect(later(left(16_385))).toEqual([]);
  });

  test("a value the page sent before such a reply is still kept", () => {
    const first = q(`ref=${VALUE}`);
    expect(
      record(first, read({ list: numbers(300_001) }), first, first).constants().defaults,
    ).toEqual([["ref", VALUE]]);
  });

  test("a read's reply cut at the recorder's body limit counts as one past the bounds", () => {
    const cut = obs({ url: "https://shop.example/api/lists", replyBody: null, replyCut: true });
    expect(record(cut, ...thrice(q(`ref=${VALUE}`))).constants().defaults).toEqual([]);
    const whole = obs({ url: "https://shop.example/api/lists", replyBody: null });
    expect(record(whole, ...thrice(q(`ref=${VALUE}`))).constants().defaults).toEqual([
      ["ref", VALUE],
    ]);
    // A write's reply cut short is no read's: test 2 does not refuse for it (decision 61 does).
    const posted = obs({
      method: "POST",
      url: "https://shop.example/api/lists",
      replyBody: null,
      replyCut: true,
    });
    expect(record(posted, ...thrice(q(`ref=${VALUE}`))).constants().defaults).toEqual([
      ["ref", VALUE],
    ]);
  });

  test("a read past the cap on operations still has its reply read, a write's is not", () => {
    const past = (o: Observation) => {
      const shapes = new RecordingShapes({ site: SITE, maxOperations: 1 });
      for (const x of [q("lang=fi"), o, ...thrice(q(`ref=${VALUE}&lang=fi`))]) shapes.observe(x);
      return shapes.constants().defaults;
    };
    expect(past(read({ id: VALUE }))).toEqual([["lang", "fi"]]);
    expect(past({ ...read({ id: VALUE }), status: 404 })).toEqual([["lang", "fi"]]);
    expect(past({ ...read(deep(0, 65)) })).toEqual([["lang", "fi"]]);
    expect(past({ ...read({ id: VALUE }), method: "POST" })).toEqual([
      ["lang", "fi"],
      ["ref", VALUE],
    ]);
  });

  // Decision 61: a value a reply handed out is never one the page sent first.
  const STORE = "513971200";
  const products = (queryString: string) =>
    obs({
      url: `https://api.shop.example/products?storeId=${STORE}&q=${queryString}`,
      replyBody: JSON.stringify({ store: { id: STORE }, total: 3 }),
    });
  const echoed = (first: Observation) =>
    record(first, products("maito"), products("kahvi"), products("leipa")).constants().defaults;
  const written = (over: Partial<Observation>) =>
    obs({ method: "POST", url: "https://api.shop.example/session/store", ...over });

  test("a value the page sends first is kept after a write's reply read in full", () => {
    expect(echoed(written({ replyBody: JSON.stringify({ ok: true }) }))).toEqual([
      ["storeId", STORE],
    ]);
  });

  test("a write's reply hands out 16,384 strings, short, long and repeated ones aside", () => {
    const strings = (n: number) => [
      ...Array.from({ length: n }, (_, i) => `str${String(i).padStart(5, "0")}`),
      "str00000",
      ...Array.from({ length: 100 }, (_, i) => `s${i}`),
      ...Array.from({ length: 100 }, (_, i) => `${"l".repeat(30)}${String(i).padStart(3, "0")}`),
    ];
    expect(echoed(written({ replyBody: JSON.stringify(strings(16_384)) }))).toEqual([
      ["storeId", STORE],
    ]);
    expect(echoed(written({ replyBody: JSON.stringify(strings(16_385)) }))).toEqual([]);
  });

  test("a value a write's reply handed out past the bounds of the walk is not sent first", () => {
    expect(echoed(written({ replyBody: JSON.stringify(deep(STORE, 65)) }))).toEqual([]);
    expect(
      echoed(written({ replyBody: JSON.stringify({ list: numbers(300_001), chosen: STORE }) })),
    ).toEqual([]);
    expect(echoed(written({ replyBody: null, replyCut: true }))).toEqual([]);
  });

  test("a write's reply at the bounds is read in full; after one past them, none is sent first", () => {
    expect(echoed(written({ replyBody: JSON.stringify(deep(0, 64)) }))).toEqual([
      ["storeId", STORE],
    ]);
    expect(echoed(written({ replyBody: JSON.stringify(deep(0, 65)) }))).toEqual([]);
    const lists = (levels: number) => {
      let v: unknown = 0;
      for (let i = 0; i < levels; i++) v = [v];
      return written({ replyBody: JSON.stringify(v) });
    };
    expect(echoed(lists(64))).toEqual([["storeId", STORE]]);
    expect(echoed(lists(65))).toEqual([]);
    const list = (n: number) => written({ replyBody: JSON.stringify({ list: numbers(n) }) });
    expect(echoed(list(299_998))).toEqual([["storeId", STORE]]);
    expect(echoed(list(299_999))).toEqual([]);
  });

  test("a value past the text a reply that is not JSON is read for is not sent first", () => {
    const text = (body: string) =>
      obs({
        url: "https://api.shop.example/store.txt",
        replyContentType: "text/plain",
        replyBody: body,
      });
    expect(echoed(text(`${"x ".repeat(1000)}${STORE}`))).toEqual([]);
    expect(echoed(text(`${"x ".repeat(262_000)}${STORE}`))).toEqual([]);
    expect(echoed(text("x".repeat(524_288)))).toEqual([["storeId", STORE]]);
    expect(echoed(text("x".repeat(524_289)))).toEqual([]);
  });
});

// Behaviour 57's test 2 and decision 61 read a reply that does not parse as one JSON text too: one
// behind a prefix that keeps a script tag from running it, JSON text sequences of one per line,
// and, past those, its runs of text between quotes, spaces and markup.
describe("RecordingShapes.constants: a reply that is not one JSON text", () => {
  const VALUE = "qwkzmxnbvcpl";
  // The same value with one letter as a JSON escape: only a parse reads it as VALUE.
  const ESCAPED = '"\\u0071wkzmxnbvcpl"';
  const q = (query: string) => obs({ url: `https://shop.example/api/search?${query}` });
  const thrice = (o: Observation) => [o, o, o];
  const read = (replyBody: string, replyContentType = "application/json") =>
    obs({ url: "https://shop.example/api/lists", replyContentType, replyBody });
  const later = (first: Observation, query = `ref=${VALUE}&lang=fi`) =>
    record(first, ...thrice(q(query))).constants().defaults;

  test.each([")]}'\n", ")]}',\n", "while(1);", "for (;;);", "{}&&"])(
    "a value behind the prefix %j is refused",
    (prefix) => {
      expect(later(read(`${prefix}{"id":${ESCAPED}}`))).toEqual([["lang", "fi"]]);
      // Over several lines, as a pretty-printed reply is.
      expect(later(read(`${prefix}{\n  "id": ${ESCAPED}\n}`))).toEqual([["lang", "fi"]]);
    },
  );

  test.each(["application/json", "application/x-ndjson", "application/jsonl", "text/plain"])(
    "a value of a reply of one JSON text per line as %s is refused",
    (type) => {
      expect(later(read(`{"n":1}\n{"id":${ESCAPED}}\n`, type))).toEqual([["lang", "fi"]]);
      expect(later(read(`)]}'\n{"n":1}\r\n{"id":${ESCAPED}}`, type))).toEqual([["lang", "fi"]]);
    },
  );

  test("a value of a reply that does not parse at all is refused", () => {
    expect(later(read(`{"id":"${VALUE}", "more": `))).toEqual([["lang", "fi"]]);
    expect(later(read(`id=${VALUE}&n=1`, "text/plain"))).toEqual([["lang", "fi"]]);
    // One line of several that does not parse: the whole text is read as text.
    expect(later(read(`{"n":1}\n{"id":"${VALUE}", `))).toEqual([["lang", "fi"]]);
  });

  test("a line of spaces between JSON texts is no line of its own", () => {
    expect(later(read(`{"n":1}\n   \n{"id":${ESCAPED}}`))).toEqual([["lang", "fi"]]);
  });

  test("a value inside any text of a reply that is not JSON is refused", () => {
    const replies: [string, string][] = [
      [`{"n":1}\n{"id":"${VALUE}"}\n{bad`, "application/x-ndjson"],
      [`cb({"id":"${VALUE}"})`, "application/javascript"],
      [`event: a\ndata: {"id":"${VALUE}"}\n\n`, "text/event-stream"],
      [`\x1e{"id":"${VALUE}"}\n\x1e{"n":1}`, "application/json-seq"],
      [`token:${VALUE}`, "text/plain"],
      [`/s/${VALUE}/x`, "text/plain"],
    ];
    for (const [body, type] of replies) {
      expect(later(read(body, type)), body).toEqual([["lang", "fi"]]);
    }
    // A JSON string with an escape, in a reply that does not parse, is read as JSON reads it.
    expect(later(read(`{"t":"qwkz\\/mxnbvcpl", `), "ref=qwkz/mxnbvcpl&lang=fi")).toEqual([
      ["lang", "fi"],
    ]);
    // A stray quote before it on the line, or a backslash at a line's end, pairs no quote wrongly.
    for (const body of [
      `say 5" then ${ESCAPED} end`,
      `a "\\\n${ESCAPED}`,
      `"\\\n" ${ESCAPED}`,
      `a\\b ${ESCAPED}`,
      `"a\\/b\n${ESCAPED}`,
    ]) {
      expect(later(read(body, "text/plain")), body).toEqual([["lang", "fi"]]);
    }
  });

  test("a text of many words, or a style sheet cut short, still keeps later values", () => {
    const other = "ref=zzkwqmxnbvpl&lang=fi";
    const kept = [
      ["lang", "fi"],
      ["ref", "zzkwqmxnbvpl"],
    ];
    const words = Array.from({ length: 17_000 }, (_, i) => `word${String(i).padStart(6, "0")}`);
    expect(later(read(words.join(" "), "text/plain"), other)).toEqual(kept);
    // Quoted, without an escape: found by the search, never counted as a string.
    expect(later(read(`x ${words.map((w) => `"${w}"`).join(" ")}`, "text/plain"), other)).toEqual(
      kept,
    );
    // A string with an escape, or with one JSON does not know, is no bound's either.
    expect(later(read(`x "\\u0041bcdefgh" "abcdefgh\\qij"`, "text/plain"), other)).toEqual(kept);
    const cut = (type: string) =>
      obs({
        url: "https://shop.example/static/app",
        replyContentType: type,
        replyBody: null,
        replyCut: true,
      });
    for (const type of ["text/css", "image/png", "font/woff2", "audio/ogg", "video/mp4"]) {
      expect(later(cut(type), other), type).toEqual(kept);
    }
    expect(later(cut("text/plain"), other)).toEqual([["lang", "fi"]]);
    expect(later(cut("application/javascript"), other)).toEqual([["lang", "fi"]]);
    expect(later(cut("image/svg+xml"), other)).toEqual([["lang", "fi"]]);
  });

  test("past the text kept of replies that are not JSON, later values are refused", () => {
    const other = "ref=zzkwqmxnbvpl&lang=fi";
    const texts = (n: number) => {
      const shapes = new RecordingShapes({ site: SITE });
      for (let i = 0; i < n; i++) {
        shapes.observe(read(`${i}${"x".repeat(512 * 1024 - 1)}`, "text/plain"));
      }
      for (const o of thrice(q(other))) shapes.observe(o);
      return shapes.constants().defaults;
    };
    expect(texts(8)).toEqual([
      ["lang", "fi"],
      ["ref", "zzkwqmxnbvpl"],
    ]);
    expect(texts(9)).toEqual([["lang", "fi"]]);
  });

  test("a text kept already, or JSON behind a prefix or by lines, adds to no bound of text", () => {
    const other = "ref=zzkwqmxnbvpl&lang=fi";
    const kept = [
      ["lang", "fi"],
      ["ref", "zzkwqmxnbvpl"],
    ];
    const many = (body: (i: number) => string, type = "application/json") => {
      const shapes = new RecordingShapes({ site: SITE });
      for (let i = 0; i < 9; i++) shapes.observe(read(body(i), type));
      for (const o of thrice(q(other))) shapes.observe(o);
      return shapes.constants().defaults;
    };
    const filler = "x".repeat(500 * 1024);
    expect(many(() => `${filler} same`, "text/plain")).toEqual(kept);
    expect(many((i) => `)]}'\n["${filler}", ${i}]`)).toEqual(kept);
    expect(many((i) => `)]}'\n[\n  "${filler}",\n  ${i}\n]`)).toEqual(kept);
    expect(many((i) => `\n  [${i}]\n   \n\n["${filler}"]\n`, "application/x-ndjson")).toEqual(kept);
  });

  // Quotes and escapes that a scan from each quote would read to the line's end again and again.
  test(
    "a text of quotes and escapes is read in linear time",
    () => {
      const inputs = [
        (size: number) => `"${'\\"'.repeat(size / 2)}`,
        (size: number) => '"\\\n'.repeat(size / 3),
        (size: number) => '"a"'.repeat(size / 3),
        (size: number) => '"\\'.repeat(size / 2),
        (size: number) => `"${"\\u0041".repeat(size / 6)}`,
      ];
      for (const make of inputs) {
        const g = growth((size) => {
          const body = flat(make(size));
          return () => new RecordingShapes({ site: SITE }).observe(read(body, "text/plain"));
        }, 512 * 1024);
        expect(g.smallest, `${make(8)}: ${g.ratios}`).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(120_000),
  );

  // A value a request repeats is judged once: a text kept that is slow to search (all one letter,
  // against a value that almost matches) costs one search, not one for each time it is sent.
  test(
    "a value a request repeats is searched for once",
    () => {
      const shapes = new RecordingShapes({ site: SITE });
      for (let i = 0; i < 8; i++) {
        shapes.observe(read(flat(`${i}${"a".repeat(512 * 1024 - 2)}`), "text/plain"));
      }
      const query = Array.from({ length: 256 }, () => "a=aaaaaaab").join("&");
      const start = performance.now();
      shapes.observe(q(query));
      expect(performance.now() - start).toBeLessThan(budget(2000));
    },
    budget(60_000),
  );

  test("past the searches of one request in the kept texts, a value counts as held", () => {
    const letters = (i: number) => String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26));
    const values = Array.from({ length: 33 }, (_, i) => `kqwnxz${letters(i)}`);
    // Short values first: they are never searched, so they count for no search.
    const short = Array.from({ length: 20 }, (_, i) => `s${i}=x${i}`);
    const many = obs({
      url: `https://shop.example/api/lists?${[...short, ...values.map((v, i) => `v${i}=${v}`)].join("&")}`,
      replyBody: "{}",
    });
    const kept = (first: Observation[], value: string) => {
      const ref = obs({ url: `https://shop.example/api/search?ref=${value}`, replyBody: "{}" });
      return record(...first, many, ref, ref, ref)
        .constants()
        .defaults.filter(([name]) => name === "ref");
    };
    const [thirtySecond, last] = [values[31] as string, values[32] as string];
    const text = read("some text", "text/plain");
    expect(kept([], last)).toEqual([["ref", last]]);
    expect(kept([text], thirtySecond)).toEqual([["ref", thirtySecond]]);
    // Searched 32 times; the 33rd value counts as one a reply held, as a text is kept.
    expect(kept([text], last)).toEqual([]);
  });

  test("a recording cleared forgets the texts it kept", () => {
    const shapes = new RecordingShapes({ site: SITE });
    shapes.observe(read(`id=${VALUE}`, "text/plain"));
    shapes.clear();
    for (const o of thrice(q(`ref=${VALUE}&lang=fi`))) shapes.observe(o);
    expect(shapes.constants().defaults).toEqual([
      ["lang", "fi"],
      ["ref", VALUE],
    ]);
  });

  test("past the strings with an escape in a text, later values are refused", () => {
    const other = "ref=zzkwqmxnbvpl&lang=fi";
    const escaped = (n: number) =>
      `x ${Array.from({ length: n }, (_, i) => `"\\u0041${String(i).padStart(7, "0")}"`).join(" ")}`;
    expect(later(read(escaped(16_384), "text/plain"), other)).toEqual([
      ["lang", "fi"],
      ["ref", "zzkwqmxnbvpl"],
    ]);
    expect(later(read(escaped(16_385), "text/plain"), other)).toEqual([["lang", "fi"]]);
  });

  test("a value no such reply named is still kept", () => {
    const other = `ref=zzkwqmxnbvpl&lang=fi`;
    const kept = [
      ["lang", "fi"],
      ["ref", "zzkwqmxnbvpl"],
    ];
    expect(later(read(`)]}'\n{"id":${ESCAPED}}`), other)).toEqual(kept);
    expect(later(read(`{"n":1}\n{"id":${ESCAPED}}`), other)).toEqual(kept);
    expect(later(read(`{"id":"${VALUE}", `), other)).toEqual(kept);
  });

  test("a value a write's such reply handed out is not sent first", () => {
    const STORE = "513971200";
    const products = (word: string) =>
      obs({
        url: `https://api.shop.example/products?storeId=${STORE}&q=${word}`,
        replyBody: JSON.stringify({ store: { id: STORE }, total: 3 }),
      });
    const echoed = (replyBody: string) =>
      record(
        obs({ method: "POST", url: "https://api.shop.example/session/store", replyBody }),
        products("maito"),
        products("kahvi"),
        products("leipa"),
      ).constants().defaults;
    const escaped = '"5139\\u00371200"';
    expect(echoed(`)]}'\n{"store":{"id":${escaped}}}`)).toEqual([]);
    expect(echoed(`{"n":1}\n{"store":{"id":${escaped}}}`)).toEqual([]);
    expect(echoed(`)]}'\n{"store":{"id":"other-id-1"}}`)).toEqual([["storeId", STORE]]);
    // A reply of a host that is not the site's hands nothing out.
    const other = obs({
      url: "https://cdn.other.example/session/store",
      replyBody: JSON.stringify({ store: STORE }),
    });
    expect(
      record(other, products("maito"), products("kahvi"), products("leipa")).constants().defaults,
    ).toEqual([["storeId", STORE]]);
  });
});

// Behaviour 57's test 2: a request left out of the recording (behaviour 8's words, behaviour 66's
// telemetry) still handed its reply's values to the page, so its reply is read as a read's is.
describe("RecordingShapes.constants: the reply of a request left out", () => {
  const VALUE = "qwkzmxnbvcpl";
  const q = (query: string) => obs({ url: `https://shop.example/api/search?${query}` });
  const thrice = (o: Observation) => [o, o, o];
  const later = (first: Observation, query = `ref=${VALUE}&lang=fi`) => {
    const shapes = new RecordingShapes({ site: SITE });
    const seen = shapes.observe(first);
    for (const o of thrice(q(query))) shapes.observe(o);
    return { seen, defaults: shapes.constants().defaults };
  };

  test("a read left out for its words has its reply read", () => {
    const read = obs({
      url: "https://shop.example/api/checkout/session",
      replyBody: JSON.stringify({ id: VALUE }),
    });
    expect(later(read)).toEqual({ seen: "excluded", defaults: [["lang", "fi"]] });
    const text = { ...read, replyContentType: "text/plain", replyBody: `id=${VALUE}` };
    expect(later(text)).toEqual({ seen: "ignored", defaults: [["lang", "fi"]] });
  });

  test("a write left out for its words or as telemetry has its reply read", () => {
    const post = (url: string) =>
      obs({
        method: "POST",
        url,
        requestContentType: "application/json",
        requestBody: '{"sensor_data":"x"}',
        replyBody: JSON.stringify({ token: VALUE }),
      });
    expect(later(post("https://shop.example/api/checkout/session"))).toEqual({
      seen: "excluded",
      defaults: [["lang", "fi"]],
    });
    expect(later(post("https://shop.example/EGO9X1Mg0/t4k1/ZrW8nB"))).toEqual({
      seen: "telemetry",
      defaults: [["lang", "fi"]],
    });
  });

  test("a value of 8 or 32 characters such a reply held is refused", () => {
    for (const value of ["AB12CD34", "store-branch-helsinki-centre-001"]) {
      const read = obs({
        url: "https://shop.example/api/checkout/session",
        replyBody: JSON.stringify({ id: value }),
      });
      expect(later(read, `ref=${value}&lang=fi`).defaults, value).toEqual([["lang", "fi"]]);
    }
  });

  test("a write left out whose reply is not JSON has its reply read", () => {
    const post = (url: string) =>
      obs({
        method: "POST",
        url,
        replyContentType: "text/plain",
        replyBody: `token=${VALUE}`,
      });
    expect(later(post("https://shop.example/api/checkout/session"))).toEqual({
      seen: "ignored",
      defaults: [["lang", "fi"]],
    });
    // A write's reply is test 2's only when the write is left out (decision 61 still reads it).
    expect(later(post("https://shop.example/api/lists"))).toEqual({
      seen: "ignored",
      defaults: [
        ["lang", "fi"],
        ["ref", VALUE],
      ],
    });
  });

  test("a read of the site's own host that left no shape has its reply read", () => {
    for (const url of [
      "https://shop.example/api//checkout/session",
      "https://shop.example/api//lists",
      "https://shop.example:8443/api/session",
      `https://shop.example/${"a/".repeat(40)}lists`,
    ]) {
      const read = obs({ url, replyBody: JSON.stringify({ id: VALUE }) });
      expect(later(read), url).toEqual({ seen: "ignored", defaults: [["lang", "fi"]] });
    }
  });

  test("a request of a host that is not the site's refuses no name", () => {
    const other = obs({ url: "https://cdn.other.example/api/lists?lang=en" });
    expect(later(other, "lang=fi").defaults).toEqual([["lang", "fi"]]);
  });

  test("a GraphQL query sent by POST whose reply is not JSON has its reply read", () => {
    const query = obs({
      method: "POST",
      url: "https://shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify({ operationName: "Cart", query: "query Cart { cart { id } }" }),
      replyContentType: "multipart/mixed; boundary=-",
      replyBody: `---\r\nContent-Type: application/json\r\n\r\n{"data":{"cart":{"id":"${VALUE}"}}}\r\n-----`,
    });
    expect(later(query)).toEqual({ seen: "ignored", defaults: [["lang", "fi"]] });
  });

  test("a reply of a host that is not the site's is not read", () => {
    const read = obs({
      url: "https://cdn.other.example/api/lists",
      replyBody: JSON.stringify({ id: VALUE }),
    });
    expect(later(read)).toEqual({
      seen: "ignored",
      defaults: [
        ["lang", "fi"],
        ["ref", VALUE],
      ],
    });
  });

  test("a value no such reply named is still kept", () => {
    const read = obs({
      url: "https://shop.example/api/checkout/session",
      replyBody: JSON.stringify({ id: VALUE }),
    });
    expect(later(read, "ref=zzkwqmxnbvpl&lang=fi")).toEqual({
      seen: "excluded",
      defaults: [
        ["lang", "fi"],
        ["ref", "zzkwqmxnbvpl"],
      ],
    });
  });
});
