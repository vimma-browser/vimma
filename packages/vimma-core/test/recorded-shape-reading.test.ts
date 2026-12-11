// How a recording reads the parts of a request before it keeps a shape (docs/specs/recorded-apis.md
// behaviours 8 to 11, gaps G3 and G6): the GraphQL document's definitions, literals and comments,
// the names a query string, a body and a reply may keep, and the bounds of a shape. A document
// with a comment or a literal is never kept, since either may hold what the user typed.
import { describe, expect, test } from "vitest";
import {
  RecordingShapes,
  excludedBy,
  isJsonType,
  looksLikeData,
  mergeShapes,
  operationId,
  shapeOf,
} from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import type { FieldShape, RecordedOperation } from "../src/api/recorded-description.ts";

const SITE = "shop.example";
const DAY = "2026-12-03";

function obs(over: Partial<Observation> = {}): Observation {
  return {
    method: "GET",
    url: "https://shop.example/api/products/17",
    pageHost: "shop.example",
    requestHeaders: [["Cookie", "session=abc"]],
    requestContentType: "",
    requestBody: null,
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify({ id: 17 }),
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

/** The one operation a recording of `observations` holds. */
function only(...observations: Observation[]): RecordedOperation {
  const list = ops(record(...observations));
  expect(list.map((o) => o.id)).toHaveLength(1);
  return list[0] as RecordedOperation;
}

/** A GraphQL request by POST, as JSON. */
const gql = (body: Record<string, unknown>) =>
  obs({
    method: "POST",
    url: "https://shop.example/graphql",
    requestContentType: "application/json",
    requestBody: JSON.stringify(body),
    replyBody: JSON.stringify({ data: { a: 1 } }),
  });

describe("a GraphQL document with a comment is never kept", () => {
  test("a comment anywhere in it, to the end of its line", () => {
    for (const query of [
      "query Q { a # the user's own note\n b }",
      "# a note\nquery Q { a }",
      "query Q { a }\n# a note",
    ]) {
      const op = only(gql({ operationName: "Q", query }));
      expect(op.id, query).toBe("query-Q");
      expect(op.graphql?.document, query).toBeNull();
    }
  });

  test("a comment ends at a line feed or a carriage return, and what follows is read", () => {
    for (const end of ["\n", "\r"]) {
      const op = only(gql({ query: `# a note${end}mutation Add { add }` }));
      expect(op.id).toBe("mutation-Add");
      expect(op.graphql).toMatchObject({ name: "Add", type: "mutation", document: null });
    }
  });
});

describe("a GraphQL document's strings are skipped whole", () => {
  // A definition after the string is read only when the string ended where it should: text in
  // it, a brace above all, never counts.
  const second = (string: string) =>
    only(gql({ operationName: "B", query: `mutation A { f(t: ${string}) { id } } query B { x }` }));

  test.each([
    ['"""a { b"""', "a block string"],
    ['""" a \\""" { """', "a block string with an escaped quote"],
    ['"a \\" {"', "a string with an escaped quote"],
    ['"a {\n', "a string that ends at its line"],
    ['"""a\n{"""', "a block string over two lines"],
  ])("%s (%s)", (string) => {
    const op = second(string);
    expect(op.graphql).toMatchObject({ name: "B", type: "query", document: null });
    expect(op.read).toBe(true);
  });
});

describe("a GraphQL document's definitions", () => {
  test("a fragment is a definition: a document with one is kept", () => {
    const query = "query L { items { ...F } } fragment F on Item { id }";
    const op = only(gql({ query }));
    expect(op.graphql).toMatchObject({ name: "L", type: "query", document: query });
  });

  test("nested selections and a name after them stay inside the definition", () => {
    const query = "query Q { a { b } c }";
    expect(only(gql({ query })).graphql?.document).toBe(query);
  });

  test("an object default of a variable opens no definition", () => {
    const query = "query Q($f: F = {a: B}) { x }";
    const op = only(gql({ query, variables: { f: { a: "B" } } }));
    expect(op.graphql).toMatchObject({ name: "Q", type: "query", document: query });
  });

  test("an anonymous operation takes no name from its variables or its directives", () => {
    // Without a name it is a REST write that cannot be called (gap G3).
    for (const query of [
      "query ($term: String) { search(term: $term) { total } }",
      "query @live { a }",
      "query @ live { a }",
      "query $v { a }",
    ]) {
      const op = only(gql({ query, variables: { term: "oat" } }));
      expect(op.id, query).toBe("post-graphql");
      expect(op.kind, query).toBe("rest");
    }
  });

  test("a word before the first definition makes the document no GraphQL Vimma reads", () => {
    const op = only(gql({ query: "extend query Q { a }" }));
    expect(op.kind).toBe("rest");
    expect(op.graphql).toBeUndefined();
  });

  test("a string or a block string left open at the end is read to the end", () => {
    for (const query of [
      'query Q { f(t: "abc',
      'query Q { f(t: """abc',
      'query Q { f(t: """a\\"""',
    ]) {
      const op = only(gql({ operationName: "Q", query }));
      expect(op.graphql, query).toMatchObject({ name: "Q", type: "query", document: null });
    }
  });

  test("a number is a literal, read whole with its letters and signs", () => {
    // What follows a digit belongs to the number (`1e5`, `-2.5E+3`): a definition after it is
    // read, and the letters of `1x` are part of the number, not a stray word before `query`.
    const after = only(
      gql({ operationName: "B", query: "mutation A { f(n: -2.5E+3, m: 1e5) } query B { x }" }),
    );
    expect(after.graphql).toMatchObject({ name: "B", type: "query", document: null });
    const first = only(gql({ query: "1x query Q { a }" }));
    expect(first.graphql).toMatchObject({ name: "Q", type: "query", document: null });
  });

  test("a letter right before a digit starts a word, not a number", () => {
    const query = "query Q1 { a2 }";
    expect(only(gql({ query })).graphql).toMatchObject({ name: "Q1", document: query });
  });

  test("a word after the name, or inside nested parentheses, names nothing", () => {
    expect(only(gql({ query: "query Q R { a }" })).graphql).toMatchObject({ name: "Q" });
    const nested = only(gql({ query: "query ((x) y) { a }" }));
    expect(nested.id).toBe("post-graphql");
    expect(nested.kind).toBe("rest");
    expect(only(gql({ query: "query Q(a: (b)) { x }" })).id).toBe("query-Q");
  });

  test("a definition left open at the end is not vouched for", () => {
    const op = only(gql({ operationName: "A", query: "query A { a } query B" }));
    expect(op.graphql).toMatchObject({ name: "A", type: "query", document: null });
  });
});

describe("isJsonType reads the media type alone", () => {
  test("a value that is not text is no type", () => {
    for (const value of [null, undefined, 42, ["application/json"]]) {
      expect(isJsonType(value)).toBe(false);
    }
  });

  test("white space around the type is dropped", () => {
    expect(isJsonType("  application/json ; charset=utf-8")).toBe(true);
    expect(isJsonType(" application/ld+json")).toBe(true);
  });

  test("a +json suffix only ends a whole type", () => {
    expect(isJsonType("text plain/x+json")).toBe(false);
    expect(isJsonType("application/x+jsonp")).toBe(false);
    expect(isJsonType("application/x+json+xml")).toBe(false);
  });
});

describe("looksLikeData (gap G6)", () => {
  test.each([
    ["line12", false],
    ["a1b2", true],
    ["line123", true],
    ["deadbeef", false],
    ["deadbee1", true],
    ["aBcD", false],
    ["aBcDeFgH", true],
    ["aBcDeFgHijkl", false],
    ["aB_cD_eF_gH", true],
  ])("%s is data: %s", (name, data) => {
    expect(looksLikeData(name)).toBe(data);
  });
});

describe("the names a query string keeps", () => {
  const queryOf = (search: string) =>
    only(obs({ url: `https://shop.example/api/products?${search}` })).query;

  test("a bracketed part is held to the rules of a name", () => {
    expect(queryOf("sort[__proto__]=1&a=2")).toEqual(["a"]);
    expect(queryOf("a[b][c][d][e]=1&a=2")).toEqual(["a"]);
    expect(queryOf("a[b][c][d]=1")).toEqual(["a[b][c][d]"]);
  });

  test("the parts are read for data one by one, not run together", () => {
    expect(queryOf("x[abc1][defab]=1")).toEqual(["x[abc1][defab]"]);
  });
});

describe("the bounds of a shape", () => {
  const fields = (n: number, value: unknown, prefix = "f") =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}${i}`, value]));

  test("a number of any kind is a number", () => {
    expect(shapeOf({ a: 1n })).toEqual({ a: "number" });
  });

  test("a value that is not JSON is the plain object, and never throws", () => {
    expect(shapeOf(undefined)).toBe("object");
    expect(shapeOf({ a: () => 1 })).toEqual({ a: "object" });
  });

  test("an object of 64 names keeps them", () => {
    expect(Object.keys(shapeOf(fields(64, 1)) as object)).toHaveLength(64);
  });

  test("a list's shape is the merge of its first 100 elements", () => {
    const list = [...Array.from({ length: 100 }, () => ({ a: 1 })), { b: "x" }];
    expect(shapeOf(list)).toEqual([{ a: "number" }]);
  });

  test("a merge counts each name once against the limit", () => {
    const a = fields(40, "number") as Record<string, FieldShape>;
    expect(Object.keys(mergeShapes(a, { ...a }) as object)).toHaveLength(40);
    const b = fields(24, "string", "g") as Record<string, FieldShape>;
    expect(Object.keys(mergeShapes(a, b) as object)).toHaveLength(64);
    expect(mergeShapes(a, { ...b, g24: "null" })).toBe("object");
  });

  test("512 names over every level are kept whole", () => {
    // 8 names, 62 under each (496), and 8 at the third level: 512.
    const shape = {
      ...fields(8, fields(62, 1, "g")),
      f0: { ...fields(62, 1, "g"), g0: fields(8, 1, "h") },
    };
    const out = shapeOf(shape) as Record<string, Record<string, unknown>>;
    expect(out.f0?.g0).toEqual(fields(8, "number", "h"));
    // A list adds no name of its own: 8 names and 63 under each are 512.
    const listed = shapeOf([fields(8, fields(63, 1, "g"))]) as Record<
      string,
      Record<string, unknown>
    >[];
    expect(listed[0]?.f0?.g0).toBe("number");
  });

  test("past 512 names, the deepest levels go first", () => {
    // 8 + 8 × 62 + 9 = 513: the third level goes.
    const shape = {
      ...fields(8, fields(62, 1, "g")),
      f0: { ...fields(62, 1, "g"), g0: fields(9, 1, "h") },
    };
    const out = shapeOf(shape) as Record<string, Record<string, unknown>>;
    expect(out.f0?.g0).toBe("object");
    expect(Object.keys(out.f0 ?? {})).toHaveLength(62);
    // 10 + 10 × 60 = 610 at two levels: only the top level stays.
    const wide = shapeOf(fields(10, fields(60, 1, "g")));
    expect(wide).toEqual(fields(10, "object"));
  });
});

describe("a path the recording reads", () => {
  test("a segment that cannot be decoded is read as it was sent", () => {
    const op = only(obs({ url: "https://shop.example/api/items/%E0%A4%A" }));
    expect(op.path).toBe("/api/items/{p1}");
  });
});

describe("a long id's hash (behaviour 11)", () => {
  /** FNV-1a of the text, 8 hex characters. */
  const fnv = (text: string) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  const longPath = (word: string) => `/api/${word}/${"segment/".repeat(12)}end`;

  test("ends the id cut at 91 characters", () => {
    const path = longPath("items");
    const whole = `get-api-items-${"segment-".repeat(12)}end`;
    expect(operationId({ kind: "rest", method: "GET", host: SITE, path }, SITE)).toBe(
      `${whole.slice(0, 91)}-${fnv(whole)}`,
    );
  });

  test("is eight characters, with its leading zeros", () => {
    // A word whose id hashes to a value below 0x10000000.
    let n = 0;
    while (!fnv(`get-api-w${n}-${"segment-".repeat(12)}end`).startsWith("0")) n++;
    const word = `w${n}`;
    const id = operationId({ kind: "rest", method: "GET", host: SITE, path: longPath(word) }, SITE);
    expect(id).toMatch(/-0[0-9a-f]{7}$/);
  });
});

describe("what leaves a request out (behaviour 8)", () => {
  const multipart = (name: string) =>
    obs({
      method: "POST",
      url: "https://shop.example/api/uploads",
      requestContentType: "multipart/form-data; boundary=x",
      requestBody: `--x\r\nContent-Disposition: form-data; name="${name}"\r\n\r\nv\r\n--x--`,
    });

  test("a multipart form's field names are read", () => {
    expect(excludedBy(multipart("payment_method"))).toBe("field");
    expect(excludedBy(multipart("cardHolder"))).toBe("field");
    expect(excludedBy(multipart("avatar"))).toBeNull();
  });

  test("only a multipart form's names are read so", () => {
    const text = obs({
      method: "POST",
      url: "https://shop.example/api/uploads",
      requestContentType: "text/plain",
      requestBody: 'name="payment_method"',
    });
    expect(excludedBy(text)).toBeNull();
  });

  test("a word beside checkout in a basket's segment still counts", () => {
    const at = (path: string) => excludedBy(obs({ url: `https://shop.example${path}` }), SITE);
    expect(at("/api/quick-checkout/cart")).toBeNull();
    expect(at("/api/order-checkout/cart")).toBe("path");
  });

  test("saved cards right after an account's word at the start of the path", () => {
    const at = (path: string) => excludedBy(obs({ url: `https://shop.example${path}` }), SITE);
    expect(at("/me/cards")).toBe("path");
    expect(at("/accounts/cards")).toBe("path");
  });
});

describe("a request's body as the operation keeps it (behaviour 9)", () => {
  const post = (contentType: string, body: string | null, over: Partial<Observation> = {}) =>
    obs({
      method: "POST",
      url: "https://shop.example/api/items",
      requestContentType: contentType,
      requestBody: body,
      ...over,
    });

  test("a HEAD sends no body, whatever it carried", () => {
    const op = only(post("application/json", '{"a":1}', { method: "HEAD" }));
    expect(op.body).toBeNull();
  });

  test("JSON sent as JSON keeps no type of text", () => {
    expect(only(post("application/json", '{"a":1}')).body).toEqual({
      type: "json",
      fields: { a: "number" },
    });
  });

  test("a form too long to read is a body of its type that is not sent again", () => {
    const op = only(post("application/x-www-form-urlencoded", null));
    expect(op.body).toEqual({ type: "other", contentType: "application/x-www-form-urlencoded" });
    expect(op.callable).toBe(false);
  });

  test("a body without a type is a stream of bytes", () => {
    const op = only(post("", "abc"));
    expect(op.body).toEqual({ type: "other", contentType: "application/octet-stream" });
  });

  test("a JSON object of 64 names is sent again; of 65 it is not", () => {
    const of = (n: number) =>
      JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, i])));
    expect(only(post("application/json", of(64))).callable).toBe(true);
    expect(only(post("application/json", of(65))).callable).toBe(false);
  });

  test("a JSON list of 1 to 100 objects is sent again; an empty one is not", () => {
    const list = (n: number) => JSON.stringify(Array.from({ length: n }, () => ({ a: 1 })));
    expect(only(post("application/json", list(100))).callable).toBe(true);
    expect(only(post("application/json", list(101))).callable).toBe(false);
    expect(only(post("application/json", "[]")).callable).toBe(false);
  });

  test("a form's names are plain names without a dot, at most 64", () => {
    const form = (names: string[]) => names.map((n) => `${n}=1`).join("&");
    expect(only(post("application/x-www-form-urlencoded", form(["a", "b"]))).callable).toBe(true);
    for (const names of [
      ["a.b", "c"],
      ["c", "a.b"],
      Array.from({ length: 65 }, (_, i) => `f${i}`),
    ]) {
      const op = only(post("application/x-www-form-urlencoded", form(names)));
      expect(op.body).toEqual({ type: "form", fields: {} });
      expect(op.callable).toBe(false);
    }
    const many = Array.from({ length: 64 }, (_, i) => `f${i}`);
    expect(only(post("application/x-www-form-urlencoded", form(many))).callable).toBe(true);
  });
});

describe("a request's path keeps its empty segments", () => {
  test("a trailing slash is part of the template", () => {
    expect(only(obs({ url: "https://shop.example/api/items/" })).path).toBe("/api/items/");
  });
});

describe("a reply's status as the operation keeps it", () => {
  test.each([
    [100, 100],
    [599, 599],
    [99, 0],
    [600, 0],
    [200.5, 0],
    ["200", 0],
  ])("%s is kept as %s", (status, kept) => {
    expect(only(obs({ status: status as number })).status).toBe(kept);
  });

  test("299 is a success, 199 and 300 are not", () => {
    expect(only(obs({ status: 299 })).failed).toBeUndefined();
    expect(only(obs({ status: 199 })).failed).toBe(true);
    expect(only(obs({ status: 300 })).failed).toBe(true);
  });
});

describe("a script-set Accept read with care (behaviour 56)", () => {
  const TYPE = "application/vnd.shop+json";
  const accepts = (...values: string[]) =>
    obs({ requestHeaders: values.map((v): [string, string] => ["Accept", v]) });

  test("two Accept headers in one request keep none, even when they agree", () => {
    expect(only(accepts(TYPE, TYPE)).accept).toBeUndefined();
  });

  test("the browser's value beside a script's in one request still counts as two", () => {
    expect(only(accepts("*/*", TYPE), accepts(TYPE)).accept).toBeUndefined();
    expect(only(accepts(TYPE), accepts(TYPE)).accept).toBe(TYPE);
  });

  test("headers that are not a list are read as none", () => {
    const op = only(obs({ requestHeaders: "Accept: x" as never }));
    expect(op.headers).toEqual([]);
  });
});

describe("a GraphQL operation's type (behaviour 12)", () => {
  test("a subscription is one", () => {
    const op = only(gql({ query: "subscription S { a }" }));
    expect(op.graphql).toMatchObject({ name: "S", type: "subscription" });
  });

  test("a document that does not say which of its operations runs leaves the type unknown", () => {
    const many = "query A { a } query B { b }";
    const op = only(
      gql({ operationName: "C", query: many }),
      gql({ operationName: "C", query: "query C { c }" }),
    );
    expect(op.graphql?.type).toBe("unknown");
    expect(op.read).toBe(false);
  });
});

// Test 2 of behaviour 57: a kept value holds none of the values the recording saw in cookies, in
// a sign-in header, in a header the browser sets, or in an earlier reply.
describe("test 2: the values a kept default may not hold", () => {
  const V = "AB12CD34EF56";
  const search = (q: string, value: string, headers: [string, string][] = []) =>
    obs({
      url: `https://shop.example/api/search?q=${q}&storeId=${encodeURIComponent(value)}`,
      requestHeaders: headers,
      replyBody: JSON.stringify({ total: 1 }),
    });
  const defaults = (...observations: Observation[]) => record(...observations).constants().defaults;
  const thrice = (value: string, headers: [string, string][] = []) => [
    search("oat", value, headers),
    search("rye", value, headers),
    search("milk", value, headers),
  ];

  test("a value sent alike three times is kept when nothing else holds it", () => {
    expect(defaults(...thrice(V))).toEqual([["storeId", V]]);
  });

  test.each([
    [`sid="${V}"`, "a quoted cookie"],
    [`sid= ${V} `, "a cookie with spaces"],
    [`=${V}`, "a cookie with an empty name"],
    [`a=b; ${V}`, "a cookie without a name after another"],
  ])("%s (%s)", (cookie) => {
    expect(defaults(...thrice(V, [["Cookie", cookie]]))).toEqual([]);
  });

  test("a sign-in header's whole value, of either kind", () => {
    expect(defaults(...thrice("ab cdefgh1", [["Authorization", "ab cdefgh1"]]))).toEqual([]);
    expect(defaults(...thrice(V, [["Proxy-Authorization", `Basic ${V}`]]))).toEqual([]);
  });

  test("a header of the browser's sec- family", () => {
    expect(defaults(...thrice(V, [["Sec-Shop-Token", V]]))).toEqual([]);
  });

  test("a script's own header is no such value: it is kept beside the default", () => {
    const shapes = record(...thrice(V, [["X-Shop-Build", "build-2025-12"]]));
    expect(shapes.constants().headers).toEqual([["X-Shop-Build", "build-2025-12"]]);
  });

  test("the request's own media types are not values to judge them by", () => {
    const TYPE = "application/vnd.shop.v2+json";
    const op = only(
      obs({
        method: "POST",
        url: "https://shop.example/api/items",
        requestHeaders: [["Content-Type", TYPE]],
        requestContentType: TYPE,
        requestBody: '{"a":1}',
      }),
    );
    expect(op.contentType).toBe(TYPE);
  });

  test("a value of 8 or 32 characters an earlier read's reply held is refused", () => {
    for (const value of ["AB12CD34", "store-branch-helsinki-centre-001"]) {
      const store = obs({
        url: "https://shop.example/api/store",
        replyBody: JSON.stringify({ id: value }),
      });
      expect(defaults(...thrice(value)), value).toEqual([["storeId", value]]);
      expect(defaults(store, ...thrice(value)), value).toEqual([]);
    }
  });

  test("a reply's strings are read 64 levels deep", () => {
    let deep: unknown = V;
    for (let i = 0; i < 64; i++) deep = { a: deep };
    const store = obs({ url: "https://shop.example/api/store", replyBody: JSON.stringify(deep) });
    expect(defaults(store, ...thrice(V))).toEqual([]);
    const listed = obs({
      url: "https://shop.example/api/store",
      replyBody: `${"[".repeat(64)}"${V}"${"]".repeat(64)}`,
    });
    expect(defaults(listed, ...thrice(V))).toEqual([]);
  });

  test("a value of 8 or 32 characters a write's reply handed out is refused once a read names it", () => {
    for (const value of ["AB12CD34", "store-branch-helsinki-centre-001"]) {
      const made = obs({
        method: "POST",
        url: "https://shop.example/api/session",
        replyBody: JSON.stringify({ store: value }),
      });
      const named = obs({
        url: "https://shop.example/api/store",
        replyBody: JSON.stringify({ id: value }),
      });
      const [a, b, c] = thrice(value) as [Observation, Observation, Observation];
      // Sent first, then named by a reply: the page's own value, kept (decision 61).
      expect(defaults(a, named, b, c), value).toEqual([["storeId", value]]);
      expect(defaults(made, a, named, b, c), value).toEqual([]);
    }
  });

  test("a write's reply hands its strings out 64 levels deep", () => {
    let deep: unknown = V;
    for (let i = 0; i < 63; i++) deep = [deep];
    const made = obs({
      method: "POST",
      url: "https://shop.example/api/session",
      replyBody: JSON.stringify({ a: deep }),
    });
    const named = obs({
      url: "https://shop.example/api/store",
      replyBody: JSON.stringify({ id: V }),
    });
    const [a, b, c] = thrice(V) as [Observation, Observation, Observation];
    expect(defaults(made, a, named, b, c)).toEqual([]);
  });
});

describe("what a recording takes (behaviour 7)", () => {
  test("an address with a user name or a password is ignored", () => {
    for (const url of [
      "https://user@shop.example/api/items",
      "https://:secret@shop.example/api/items",
    ]) {
      expect(record(obs({ url })).observe(obs({ url }))).toBe("ignored");
    }
  });

  test("a page host with a character outside a host name's is ignored, at either end", () => {
    for (const pageHost of ["x!.shop.example", "!x.shop.example", "shop.example!"]) {
      expect(record().observe(obs({ pageHost }))).toBe("ignored");
    }
  });
});

describe("a recording that sent no cookie, read with care (decision 57)", () => {
  const without = (...observations: unknown[]) => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const o of observations) shapes.observe(o as Observation);
    shapes.observe(obs({ requestHeaders: [] }));
    return shapes.description(DAY).withoutCookie;
  };

  test("an observation that is not one, or headers that are not a list, carry none", () => {
    expect(without(null, obs({ requestHeaders: "Cookie: a=b" as never }))).toBe(true);
  });

  test("a header pair that is not a name and a value, or an empty cookie, is none", () => {
    for (const pair of [["Cookie", 5], [5, "a=b"], "Cookie", ["Cookie", "  "]]) {
      expect(without(obs({ requestHeaders: [pair as never] })), JSON.stringify(pair)).toBe(true);
    }
  });

  test("headers that cannot be read count as a cookie, the safe direction", () => {
    const o = obs();
    Object.defineProperty(o, "requestHeaders", {
      get() {
        throw new Error("gone");
      },
    });
    expect(without(o)).toBeUndefined();
  });
});

describe("ids and order (behaviour 11)", () => {
  /** FNV-1a, as the ids' hash. */
  const fnv = (text: string) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };

  test("of two templates with one id, the first by key keeps it and the other ends in a hash", () => {
    const shapes = record(
      obs({ url: "https://shop.example/api/a/b" }),
      obs({ url: "https://shop.example/api/a-b" }),
    );
    expect(ops(shapes).map((o) => [o.path, o.id])).toEqual([
      ["/api/a-b", "get-api-a-b"],
      ["/api/a/b", `get-api-a-b-${fnv("GET shop.example api/a/b 0")}`],
    ]);
  });

  test("a long id that two templates share is cut again to 100 characters", () => {
    const tail = "/segment".repeat(12);
    const shapes = record(
      obs({ url: `https://shop.example/api/a/b${tail}` }),
      obs({ url: `https://shop.example/api/a-b${tail}` }),
    );
    const ids = ops(shapes).map((o) => o.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id.length).toBe(100);
  });

  test("operations are in the order of their ids, not of their keys", () => {
    const shapes = record(
      obs({ url: "https://shop.example/api/b" }),
      obs({ url: "https://www.shop.example/api/a" }),
      obs({
        method: "POST",
        url: "https://shop.example/graphql",
        requestContentType: "application/json",
        requestBody: JSON.stringify({ query: "mutation Zed { z }" }),
      }),
      obs({ method: "POST", url: "https://shop.example/api/c" }),
    );
    expect(ops(shapes).map((o) => o.id)).toEqual([
      "get-api-a",
      "get-api-b",
      "mutation-Zed",
      "post-api-c",
    ]);
  });
});

describe("clear forgets every value it compared", () => {
  const V = "AB12CD34EF56";
  const search = (q: string, headers: [string, string][] = []) =>
    obs({
      url: `https://shop.example/api/search?q=${q}&storeId=${V}`,
      requestHeaders: headers,
      replyBody: JSON.stringify({ total: 1 }),
    });
  const store = obs({
    url: "https://shop.example/api/store",
    replyBody: JSON.stringify({ id: V }),
  });
  const made = obs({
    method: "POST",
    url: "https://shop.example/api/session",
    replyBody: JSON.stringify({ store: V }),
  });
  const after = (before: Observation[], later: Observation[]) => {
    const shapes = record(...before);
    shapes.clear();
    for (const o of later) shapes.observe(o);
    return shapes.constants().defaults;
  };
  const three = () => [search("oat"), search("rye"), search("milk")];

  test("a cookie's value, an earlier reply's and a handed-out one refuse nothing after it", () => {
    expect(after([search("x", [["Cookie", `sid=${V}`]])], three())).toEqual([["storeId", V]]);
    expect(after([store], three())).toEqual([["storeId", V]]);
    const [a, b, c] = three() as [Observation, Observation, Observation];
    expect(after([made], [a, store, b, c])).toEqual([["storeId", V]]);
  });

  test("a value sent before it is no longer the page's own", () => {
    const [a, b, c] = three() as [Observation, Observation, Observation];
    expect(after([a], [store, b, c, search("tea")])).toEqual([]);
  });

  test("past the bounds before it, values are compared again", () => {
    const many = (n: number) =>
      JSON.stringify(Array.from({ length: n }, (_, i) => `value-${String(i).padStart(6, "0")}`));
    const flood = obs({ url: "https://shop.example/api/list", replyBody: many(16_400) });
    expect(after([flood], three())).toEqual([["storeId", V]]);
    const handed = obs({
      method: "POST",
      url: "https://shop.example/api/session",
      replyBody: many(16_400),
    });
    const [a, b, c] = three() as [Observation, Observation, Observation];
    expect(after([handed], [a, store, b, c])).toEqual([["storeId", V]]);
  });

  test("the count of operations dropped past the cap", () => {
    const shapes = new RecordingShapes({ site: SITE, maxOperations: 1 });
    shapes.observe(obs({ url: "https://shop.example/api/a" }));
    shapes.observe(obs({ url: "https://shop.example/api/b" }));
    shapes.clear();
    expect(shapes.description(DAY).dropped).toBe(0);
  });
});

describe("the merge of literals at one place (gap G1), read narrowly", () => {
  const get = (path: string, reply: unknown = { id: 1 }) =>
    obs({ url: `https://shop.example${path}`, replyBody: JSON.stringify(reply) });
  const paths = (...observations: Observation[]) => ops(record(...observations)).map((o) => o.path);

  test("GraphQL operations at three paths stay apart", () => {
    const at = (path: string, name: string) =>
      obs({
        method: "POST",
        url: `https://shop.example/${path}/graphql`,
        requestContentType: "application/json",
        requestBody: JSON.stringify({ query: `query ${name} { a }` }),
        replyBody: JSON.stringify({ data: { a: 1 } }),
      });
    expect(ops(record(at("one", "A"), at("two", "B"), at("three", "C")))).toHaveLength(3);
  });

  test("a parameter and two literals at one place are not three literals", () => {
    expect(paths(get("/api/123"), get("/api/abc"), get("/api/def"))).toEqual([
      "/api/abc",
      "/api/def",
      "/api/{p1}",
    ]);
  });

  test("an empty segment and two literals at one place are not three literals", () => {
    expect(paths(get("/api/x/"), get("/api/x/a"), get("/api/x/b"))).toEqual([
      "/api/x/",
      "/api/x/a",
      "/api/x/b",
    ]);
  });

  test("literals whose other segments differ are not merged", () => {
    expect(paths(get("/api/a/x"), get("/api/b/y"), get("/api/c/z"))).toHaveLength(3);
  });

  test("empty lists form their own group beside object replies", () => {
    expect(
      paths(
        get("/items/a"),
        get("/items/b"),
        get("/items/c", []),
        get("/items/d", []),
        get("/items/e", []),
      ),
    ).toEqual(["/items/a", "/items/b", "/items/{p1}"]);
  });

  test("two families at one place are both merged", () => {
    expect(
      paths(
        get("/shops/a/info"),
        get("/shops/b/info"),
        get("/shops/c/info"),
        get("/users/d/info", { name: "x" }),
        get("/users/e/info", { name: "x" }),
        get("/users/f/info", { name: "x" }),
      ),
    ).toEqual(["/shops/{p1}/info", "/users/{p1}/info"]);
  });
});

describe("paging names (decision 74)", () => {
  test("are written in name order", () => {
    const search = (q: string) =>
      obs({ url: `https://shop.example/api/search?q=${q}&offset=0&limit=20` });
    expect(only(search("oat"), search("rye"), search("tea")).paging).toEqual(["limit", "offset"]);
  });
});

describe("GraphQL names sent by POST (behaviour 67)", () => {
  const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
  const ext = encodeURIComponent(JSON.stringify({ persistedQuery: { sha256Hash: HASH } }));
  const hashGet = obs({
    url: `https://shop.example/graphql?operationName=Search&extensions=${ext}`,
  });

  test("another name sent by POST leaves a hash sent by GET a read", () => {
    const other = obs({
      method: "POST",
      url: "https://shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify({ query: "mutation Other { x }" }),
    });
    const shapes = record(other, hashGet);
    expect(ops(shapes).find((o) => o.id === "graphql-Search")?.read).toBe(true);
  });
});

describe("which requests count towards a kept value (behaviour 58)", () => {
  const V = "AB12CD34EF56";
  const search = (q: string, value = V, over: Partial<Observation> = {}) =>
    obs({
      url: `https://shop.example/api/search?q=${q}&storeId=${value}`,
      replyBody: JSON.stringify({ total: 1 }),
      ...over,
    });
  const defaults = (...observations: Observation[]) => record(...observations).constants().defaults;

  test("a request left out as ordering does not refuse a value with its own", () => {
    const checkout = obs({ url: "https://shop.example/api/checkout?storeId=ZZ98YY76XX54" });
    expect(defaults(search("oat"), search("rye"), search("tea"), checkout)).toEqual([
      ["storeId", V],
    ]);
  });

  test("a request whose reply is not JSON refuses another value but adds none to the count", () => {
    const page = (value: string) =>
      search("page", value, { replyContentType: "text/html", replyBody: "<p>hi</p>" });
    expect(defaults(search("oat"), search("rye"), page(V))).toEqual([]);
    expect(defaults(search("oat"), search("rye"), search("tea"), page("ZZ98YY76XX54"))).toEqual([]);
  });

  test("an operation dropped past the cap adds nothing to the count", () => {
    const shapes = new RecordingShapes({ site: SITE, maxOperations: 1 });
    shapes.observe(obs({ url: "https://shop.example/api/first" }));
    for (const q of ["oat", "rye", "tea"]) shapes.observe(search(q));
    expect(shapes.constants().defaults).toEqual([]);
  });

  test("a write's reply is not one whose strings refuse a value later sent", () => {
    const made = obs({
      method: "POST",
      url: "https://shop.example/api/session",
      replyBody: JSON.stringify({ store: V }),
    });
    expect(defaults(made, search("oat"), search("rye"), search("tea"))).toEqual([["storeId", V]]);
  });
});

describe("test 2: a header described as derived is never kept (behaviour 27)", () => {
  const V = "AB12CD34EF56";
  const session = obs({
    url: "https://shop.example/api/session",
    requestHeaders: [],
    replyBody: JSON.stringify({ ref: V }),
  });
  const search = (q: string, over: Partial<Observation> = {}) =>
    obs({
      url: `https://shop.example/api/search?q=${q}`,
      requestHeaders: [],
      replyBody: JSON.stringify({ total: 1 }),
      ...over,
    });

  test("a script's header equal to a field of an earlier read's reply", () => {
    const sent = (q: string) => search(q, { requestHeaders: [["X-Shop-Ref", V]] });
    const alone = record(sent("a"), sent("b"), sent("c"));
    expect(alone.constants().headers).toEqual([["X-Shop-Ref", V]]);
    const derived = record(session, sent("a"), sent("b"), sent("c"));
    expect(derived.constants().headers).toEqual([]);
    expect(ops(derived).find((o) => o.id === "get-api-search")?.derived).toEqual([
      { header: "X-Shop-Ref", from: { operation: "get-api-session", field: "ref" } },
    ]);
  });
});

describe("a GraphQL request's parts, read narrowly (behaviours 11, 12 and 67)", () => {
  const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
  const ext = encodeURIComponent(JSON.stringify({ persistedQuery: { sha256Hash: HASH } }));
  const getGql = (query: string) =>
    obs({ url: `https://shop.example/graphql?${query}`, replyBody: JSON.stringify({ data: {} }) });

  test("a POST's query string is not GraphQL when its body is not", () => {
    const op = only(
      obs({
        method: "POST",
        url: `https://shop.example/graphql?query=${encodeURIComponent("query Q { a }")}`,
        requestContentType: "text/plain",
        requestBody: "x",
      }),
    );
    expect(op.kind).toBe("rest");
  });

  test("a GET that repeats its name or its variables is no read by its hash", () => {
    for (const repeat of ["operationName=Search", `variables=${encodeURIComponent("{}")}`]) {
      const op = only(
        getGql(
          `operationName=Search&variables=${encodeURIComponent("{}")}&extensions=${ext}&${repeat}`,
        ),
      );
      expect(op.read, repeat).toBe(false);
    }
  });

  test("a GET by hash without variables is callable", () => {
    const op = only(getGql(`operationName=Search&extensions=${ext}`));
    expect(op).toMatchObject({ kind: "graphql", read: true, callable: true });
  });

  test("a GET by hash is a read: a word of its variables' names does not leave it out", () => {
    const vars = encodeURIComponent(JSON.stringify({ orderBy: "price" }));
    const shapes = record(getGql(`operationName=Search&variables=${vars}&extensions=${ext}`));
    expect(shapes.excluded).toBe(0);
  });

  test("a query parameter named query with braces but no definition is not GraphQL", () => {
    const op = only(obs({ url: "https://shop.example/api/search?query=red%20%7Bshoes%7D" }));
    expect(op).toMatchObject({ kind: "rest", read: true, query: ["query"] });
  });

  test("a name that matches none of several operations leaves the type unknown", () => {
    for (const query of ["{ a } query B { b }", "query A { a }"]) {
      const op = only(gql({ operationName: "C", query }));
      expect(op.graphql?.type, query).toBe("unknown");
      expect(op.read, query).toBe(false);
    }
  });

  test("a document that defines no operation, only a fragment, is not kept", () => {
    const op = only(
      gql({
        operationName: "Q",
        query: "fragment F on X { a }",
        extensions: { persistedQuery: { sha256Hash: HASH } },
      }),
    );
    expect(op.graphql).toMatchObject({ name: "Q", document: null, hash: HASH });
  });

  test("a document of 16,000 characters is kept, a longer one is not", () => {
    const sized = (n: number) => {
      const head = "query Q { ab ";
      return `${head}${"b ".repeat((n - head.length - 1) / 2)}}`;
    };
    expect(sized(16_000)).toHaveLength(16_000);
    expect(only(gql({ query: sized(16_000) })).graphql?.document).toBe(sized(16_000));
    expect(sized(16_002)).toHaveLength(16_002);
    expect(only(gql({ query: sized(16_002) })).graphql?.document).toBeNull();
  });

  test("variables of null are none; of 64 names they are described, of 65 not", () => {
    expect(only(gql({ query: "query Q { a }", variables: null })).callable).toBe(true);
    const vars = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`v${i}`, 1]));
    expect(only(gql({ query: "query Q { a }", variables: vars(64) })).callable).toBe(true);
    expect(only(gql({ query: "query Q { a }", variables: vars(65) })).callable).toBe(false);
    expect(only(gql({ query: "query Q { a }", variables: { "a b": 1 } })).callable).toBe(false);
  });

  test("a query's own name is read for behaviour 8's words", () => {
    expect(excludedBy(gql({ query: "query OrderHistory { a }" }))).toBe("operation");
  });

  // A read's variable names are not read for behaviour 8's words (they choose what to read), so
  // whether one is vouched for as a read shows in whether `orderBy` leaves it out.
  test("two operations of the requested name are not vouched for; two names are", () => {
    const of = (query: string, operationName: string) =>
      excludedBy(gql({ operationName, query, variables: { orderBy: "price" } }));
    expect(of("query Q { a } query Q { b }", "Q")).toBe("field");
    expect(of("query A { a } query B { b }", "A")).toBeNull();
  });

  test("a GET of an unknown name is a read only when the document defines queries alone", () => {
    const vars = encodeURIComponent(JSON.stringify({ orderBy: "price" }));
    const of = (document: string) =>
      excludedBy(getGql(`operationName=X&query=${encodeURIComponent(document)}&variables=${vars}`));
    expect(of("query A { a } query B { b }")).toBeNull();
    expect(of("query A { a } mutation M { b }")).toBe("field");
  });

  test("a name that is no GraphQL name names no operation", () => {
    expect(only(gql({ operationName: "a-b", query: "query X { a } query Y { b }" })).kind).toBe(
      "rest",
    );
  });

  test("operations of two names are two, and each keeps its own", () => {
    expect(
      ops(record(gql({ query: "query A { a }" }), gql({ query: "query B { b }" }))).map(
        (o) => o.id,
      ),
    ).toEqual(["query-A", "query-B"]);
  });
});

describe("a REST operation's key", () => {
  const paths = (...urls: string[]) =>
    ops(record(...urls.map((url) => obs({ url: `https://shop.example${url}` })))).map(
      (o) => o.path,
    );

  test("a parameter, a literal null, an empty segment and joined segments stay apart", () => {
    expect(paths("/api/null", "/api/123")).toEqual(["/api/null", "/api/{p1}"]);
    expect(paths("/api/123", "/api/")).toEqual(["/api/", "/api/{p1}"]);
    expect(paths("/a/b", "/ab")).toEqual(["/a/b", "/ab"]);
  });

  test("an id of exactly 100 characters is not cut", () => {
    const word = "a".repeat(100 - "get-".length);
    expect(operationId({ kind: "rest", method: "GET", host: SITE, path: `/${word}` }, SITE)).toBe(
      `get-${word}`,
    );
  });

  test("a REST operation's id is of its path, whatever else is passed", () => {
    expect(
      operationId(
        {
          kind: "rest",
          method: "GET",
          host: SITE,
          path: "/a",
          graphql: { name: "X", type: "query" },
        },
        SITE,
      ),
    ).toBe("get-a");
  });
});

describe("what an observation must be", () => {
  test("an address that cannot be read leaves nothing out, and says so with null", () => {
    expect(excludedBy(obs({ url: "::" }))).toBeNull();
  });

  test("header entries that are not pairs of text are passed over", () => {
    const op = only(obs({ requestHeaders: [[5, "v"], "junk", ["X-Shop", "1"]] as never }));
    expect(op.headers).toEqual(["X-Shop"]);
  });

  test("at most 64 script-set header names are kept", () => {
    const headers = Array.from({ length: 65 }, (_, i): [string, string] => [`X-H${i}`, "1"]);
    expect(only(obs({ requestHeaders: headers })).headers).toHaveLength(64);
  });

  test("a content type that is not text is none", () => {
    expect(record().observe(obs({ requestContentType: undefined as never }))).toBe("seen");
  });

  test("a body of no text sent as GraphQL or as a multipart form is no body", () => {
    for (const type of ["application/graphql", "multipart/form-data; boundary=x"]) {
      const o = obs({ method: "POST", requestContentType: type, requestBody: null });
      expect(record().observe(o), type).toBe("seen");
    }
  });

  test("a path of 2,048 characters and 32 segments is taken; past either it is ignored", () => {
    const long = (n: number) => `/${"a".repeat(n - 1)}`;
    expect(record().observe(obs({ url: `https://shop.example${long(2048)}` }))).toBe("seen");
    expect(record().observe(obs({ url: `https://shop.example${long(2049)}` }))).toBe("ignored");
    const deep = (n: number) => "/a".repeat(n);
    expect(record().observe(obs({ url: `https://shop.example${deep(32)}` }))).toBe("seen");
    expect(record().observe(obs({ url: `https://shop.example${deep(33)}` }))).toBe("ignored");
  });

  test("a form's name that reads as data keeps the body from being sent", () => {
    const op = only(
      obs({
        method: "POST",
        requestContentType: "application/x-www-form-urlencoded",
        requestBody: "a=1&abc123=2",
      }),
    );
    expect(op.callable).toBe(false);
  });

  test("GraphQL variables that cannot be described keep one request from being called", () => {
    expect(only(gql({ query: "query Q { a }", variables: [1] })).callable).toBe(false);
  });
});

describe("GraphQL by a bare id is read narrowly (behaviour 70)", () => {
  test("a POST's query string never makes one", () => {
    const op = only(
      obs({
        method: "POST",
        url: "https://shop.example/api/x?variables=%7B%7D",
        requestBody: null,
      }),
    );
    expect(op.callable).toBe(true);
  });

  test("a GET with a query beside its variables is a search, not one", () => {
    const op = only(obs({ url: "https://shop.example/api/search?query=oat&variables=%7B%7D" }));
    expect(op).toMatchObject({ kind: "rest", read: true, callable: true });
  });
});

describe("telemetry, read narrowly (behaviour 66)", () => {
  const beacon = (url: string, body: string, over: Partial<Observation> = {}) =>
    obs({
      method: "POST",
      url,
      pageHost: "www.shop.example",
      requestHeaders: [["Content-Language", "cs"]],
      requestContentType: "text/plain;charset=UTF-8",
      requestBody: body,
      replyBody: JSON.stringify({ ok: 1 }),
      ...over,
    });
  const observe = (o: Observation) => record().observe(o);

  test("GraphQL in a list body is never telemetry", () => {
    const o = obs({
      method: "POST",
      url: "https://shop.example/metrics",
      requestContentType: "application/json",
      requestBody: JSON.stringify([{ query: "mutation M { a }" }]),
      replyBody: "",
    });
    expect(observe(o)).toBe("seen");
  });

  test("a reply of no text to a write with a telemetry word is not judged", () => {
    const o = obs({
      method: "POST",
      url: "https://shop.example/api/metrics",
      requestContentType: "application/json",
      requestBody: "{}",
      replyBody: null,
    });
    expect(observe(o)).toBe("seen");
  });

  test("a beacon's body is a JSON object or list; a bare value is none", () => {
    expect(observe(beacon("https://br-api.shop.example/v1/events", '"hello"'))).toBe("seen");
    expect(observe(beacon("https://br-api.shop.example/v1/events", '[{"e":1}]'))).toBe("telemetry");
  });

  test("a beacon's search fields are read in its first 100 elements, any of them", () => {
    const list = [...Array.from({ length: 100 }, () => ({ e: 1 })), { q: "oat" }];
    expect(observe(beacon("https://br-api.shop.example/v1/events", JSON.stringify(list)))).toBe(
      "telemetry",
    );
    const mixed = [{ q: "oat" }, { e: 1 }];
    expect(observe(beacon("https://br-api.shop.example/v1/events", JSON.stringify(mixed)))).toBe(
      "seen",
    );
  });

  test("a search's word counts only in a literal segment of the beacon's path", () => {
    expect(observe(beacon("https://br-api.shop.example/events/search2", '{"e":1}'))).toBe(
      "telemetry",
    );
  });

  test("a header entry that is not a pair is passed over; a script's sec- look-alike is not", () => {
    expect(
      observe(
        beacon("https://br-api.shop.example/v1/events", '{"e":1}', {
          requestHeaders: ["junk"] as never,
        }),
      ),
    ).toBe("telemetry");
    expect(
      observe(
        beacon("https://br-api.shop.example/v1/events", '{"e":1}', {
          requestHeaders: [["X-Sec-Id", "1"]],
        }),
      ),
    ).toBe("seen");
  });
});
