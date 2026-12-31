// The edges of what a recording reads and merges (docs/specs/recorded-apis.md behaviours 8 to 12,
// 56 to 58, 63 to 67 and 71, decisions 53, 61 and 64): odd input a page's script can send, the
// bounds of a shape and of the merge of literals, and the values a recording compares.
import { describe, expect, test } from "vitest";
import { comparatorOf, hasKey } from "./comparator.ts";
import { RecordingShapes, excludedBy, shapeOf } from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import type { RecordedOperation } from "../src/api/recorded-description.ts";

const SITE = "shop.example";
const DAY = "2026-12-11";
const V = "qwkzmxnbvcpl";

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

/** `n` names `<prefix>a`, `<prefix>b`, … (a name with digits may read as data), each `value`. */
function named(n: number, value: unknown, prefix = "f") {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) {
    let s = "";
    let k = i;
    do {
      s = String.fromCharCode(97 + (k % 26)) + s;
      k = Math.floor(k / 26);
    } while (k > 0);
    out[`${prefix}${s}`] = value;
  }
  return out;
}

/** A JSON POST to `/api/lines` with `body`. */
const post = (body: unknown, over: Partial<Observation> = {}) =>
  obs({
    method: "POST",
    url: "https://shop.example/api/lines",
    requestContentType: "application/json",
    requestBody: JSON.stringify(body),
    ...over,
  });

/** A GraphQL request by POST, as JSON. */
const gql = (body: Record<string, unknown>, over: Partial<Observation> = {}) =>
  obs({
    method: "POST",
    url: "https://shop.example/graphql",
    requestContentType: "application/json",
    requestBody: JSON.stringify(body),
    replyBody: JSON.stringify({ data: { a: 1 } }),
    ...over,
  });

const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
const persisted = { persistedQuery: { version: 1, sha256Hash: HASH } };

describe("a shape cut to fit MAX_SHAPE_NAMES", () => {
  test("keeps the plain types and lists of the levels it keeps", () => {
    // 11 names at the top, 1 + 8 × 62 below them, and 1 + 9 at the third level: 518, so the
    // third level goes and the 508 above it stay.
    const reply = {
      id: 1,
      list: [1],
      items: [{ a: { b: 1 } }],
      ...named(7, named(62, 1, "g")),
      fh: { ...named(61, 1, "g"), gz: named(9, 1, "h") },
    };
    const out = shapeOf(reply) as Record<string, Record<string, unknown>>;
    expect(out.id).toBe("number");
    expect(out.list).toEqual(["number"]);
    expect(out.items).toEqual(["object"]);
    expect(out.fh?.gz).toBe("object");
    expect(out.fa).toEqual(named(62, "number", "g"));
  });
});

describe("a status at the edge of 2xx", () => {
  test("a 299's reply is merged with a 200's", () => {
    const op = only(
      obs({ status: 299, replyBody: JSON.stringify({ a: 1 }) }),
      obs({ status: 200, replyBody: JSON.stringify({ b: 1 }) }),
    );
    expect(op.reply).toEqual({ a: "number", b: "number" });
  });

  test("a 1xx's reply is not merged with a 200's", () => {
    const op = only(
      obs({ status: 150, replyBody: JSON.stringify({ a: 1 }) }),
      obs({ status: 200, replyBody: JSON.stringify({ b: 1 }) }),
    );
    expect(op.reply).toEqual({ b: "number" });
    expect(op.replyAlways).toEqual(["b"]);
  });
});

describe("the page storage an observation carries (behaviour 71)", () => {
  // A media type that holds a value read from the page's storage is not kept: only an entry of
  // three strings is one.
  const kept = (storage: unknown) =>
    ops(
      record(
        ...["milk", "bread", "eggs"].map((q) =>
          obs({
            url: `https://api.shop.example/api/search?q=${q}&storeId=${V}`,
            pageHost: "www.shop.example",
            requestHeaders: [["Accept", `application/x.${V}+json`]],
            replyBody: JSON.stringify({ products: [] }),
            storage: storage as never,
          }),
        ),
      ),
    ).map((o) => o.accept);

  test("an entry of three strings is read, one of four is not", () => {
    expect(kept([["shop.store", "", V]])).toEqual([undefined]);
    expect(kept([["shop.store", "", V, "x"]])).toEqual([`application/x.${V}+json`]);
  });
});

describe("a path segment that does not decode", () => {
  test("is read as sent for behaviour 8's words", () => {
    expect(excludedBy(obs({ url: "https://shop.example/api/checkout%E0%A4%A" }), SITE)).toBe(
      "path",
    );
  });

  test("is seen", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(obs({ url: "https://shop.example/api/items/%E0%A4%A" }))).toBe("seen");
  });
});

describe("the names a list reply's elements hold (behaviour 64)", () => {
  // Three users' lists merge when their elements hold the same names.
  const user = (name: string, list: unknown[]) =>
    obs({ url: `https://shop.example/api/users/${name}/posts`, replyBody: JSON.stringify(list) });
  const paths = (...observations: Observation[]) => ops(record(...observations)).map((o) => o.path);

  test("are those every element holds, not the last element's", () => {
    expect(
      paths(
        user("alice", [
          { id: 1, title: "a" },
          { id: 2, title: "b", image: "x" },
        ]),
        user("bob", [{ id: 1, title: "a" }]),
        user("carol", [{ id: 1, title: "a" }]),
      ),
    ).toEqual(["/api/users/{p1}/posts"]);
  });

  test("are read from the first 100 elements", () => {
    const long = [...Array.from({ length: 100 }, () => ({ id: 1, title: "a" })), { id: 1 }];
    expect(
      paths(
        user("alice", long),
        user("bob", [{ id: 1, title: "a" }]),
        user("carol", [{ id: 1, title: "a" }]),
      ),
    ).toEqual(["/api/users/{p1}/posts"]);
  });

  test("of an empty list and a later full one are the full one's", () => {
    // With two kinds of list beside it, an empty list stays apart; here alice's second reply
    // gives her operation the names of bob's and carol's.
    const other = (name: string) => user(name, [{ code: 1 }]);
    expect(
      paths(
        user("alice", []),
        user("alice", [{ id: 1, title: "a" }]),
        user("bob", [{ id: 1, title: "a" }]),
        user("carol", [{ id: 1, title: "a" }]),
        other("dave"),
        other("erin"),
      ),
    ).toEqual(["/api/users/dave/posts", "/api/users/erin/posts", "/api/users/{p1}/posts"]);
  });

  test("are told apart by their separator", () => {
    expect(
      paths(
        user("alice", [{ ab: 1, c: 1 }]),
        user("bob", [{ a: 1, bc: 1 }]),
        user("carol", [{ a: 1, bc: 1 }]),
      ).sort(),
    ).toEqual(["/api/users/alice/posts", "/api/users/bob/posts", "/api/users/carol/posts"]);
  });
});

describe("the GraphQL a request names", () => {
  test("a name outside any definition is no operation of its own", () => {
    // The stray name keeps the document out, but the one operation still names the request.
    const op = only(gql({ query: "query Q { a } foo { b }" }));
    expect([op.kind, op.graphql?.name, op.graphql?.document]).toEqual(["graphql", "Q", null]);
  });

  test("an empty operationName names none: the document's one operation does", () => {
    const op = only(gql({ operationName: "", query: "query Q { a }" }));
    expect([op.graphql?.name, op.graphql?.type]).toEqual(["Q", "query"]);
  });

  test("a document without a name is no named operation", () => {
    expect(only(gql({ query: "{ a }" })).kind).toBe("rest");
  });

  test("a persisted-query hash that is no string is no hash, and the request is seen", () => {
    const shapes = new RecordingShapes({ site: SITE });
    const extensions = { persistedQuery: { sha256Hash: [HASH] } };
    expect(shapes.observe(gql({ query: "query Q { a }", extensions }))).toBe("seen");
    expect(ops(shapes)[0]?.graphql?.hash).toBeNull();
  });

  test("variables that are a number cannot be described", () => {
    expect(only(gql({ query: "query Q { a }", variables: 5 })).callable).toBe(false);
  });

  test("two anonymous operations by GET are not vouched for as a read", () => {
    const variables = encodeURIComponent(JSON.stringify({ paymentId: 1 }));
    const o = obs({ url: `https://shop.example/graphql?query={a}{b}&variables=${variables}` });
    expect(excludedBy(o, SITE)).toBeNull();
    const named = obs({
      url: `https://shop.example/graphql?operationName=Q&query=query%20Q{a}%20query%20Q{b}&variables=${variables}`,
    });
    expect(excludedBy(named, SITE)).toBe("field");
  });

  test("a hash by GET that is no SHA-256 is no read by behaviour 67", () => {
    const extensions = encodeURIComponent(
      JSON.stringify({ persistedQuery: { sha256Hash: "abc" } }),
    );
    const get = obs({
      url: `https://shop.example/graphql?operationName=Q&extensions=${extensions}`,
    });
    expect(only(get, get).read).toBe(false);
  });

  test("a request whose document does not define the operation leaves its type to the others", () => {
    const op = only(
      gql({ operationName: "Q", query: "query Other { a(x: 1) }" }),
      gql({ operationName: "Q", query: "query Q { a }" }),
    );
    expect([op.graphql?.type, op.read]).toEqual(["query", true]);
  });

  test("a body whose operationName is JSON null names no operation", () => {
    const extensions = encodeURIComponent(JSON.stringify(persisted));
    const get = obs({
      url: `https://shop.example/graphql?operationName=null&extensions=${extensions}`,
    });
    const shapes = record(
      post({ operationName: null, variables: {} }, { url: "https://shop.example/api/run" }),
      get,
      get,
    );
    expect(ops(shapes).find((o) => o.kind === "graphql")?.read).toBe(true);
  });

  test("past 4,096 names sent another way, every hash by GET is a write", () => {
    const names = Array.from({ length: 4097 }, (_, i) => ({
      operationName: `N${String(i).replace(/\d/g, (d) => "abcdefghij"[Number(d)]!)}`,
    }));
    const extensions = encodeURIComponent(JSON.stringify(persisted));
    const get = obs({
      url: `https://shop.example/graphql?operationName=Q&extensions=${extensions}`,
    });
    const shapes = record(post(names, { url: "https://shop.example/api/batch" }), get, get);
    expect(ops(shapes).find((o) => o.kind === "graphql")?.read).toBe(false);
  });

  test("4,096 names sent another way leave a hash by GET a read; a name besides fills the cap", () => {
    const named = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        operationName: `N${String(i).replace(/\d/g, (d) => "abcdefghij"[Number(d)]!)}`,
      }));
    const extensions = encodeURIComponent(JSON.stringify(persisted));
    const get = obs({
      url: `https://shop.example/graphql?operationName=Q&extensions=${extensions}`,
    });
    const readOf = (body: unknown[]) => {
      const shapes = record(post(body, { url: "https://shop.example/api/batch" }), get, get);
      return ops(shapes).find((o) => o.kind === "graphql")?.read;
    };
    // A document without a name adds no name: 4,096 names fit under the cap.
    expect(readOf([{ query: "{ a }" }, ...named(4096)])).toBe(true);
    // A named request that defines another operation adds both names, and its own twice.
    expect(readOf([...named(4094), { operationName: "Zq", query: "query Rr { a }" }])).toBe(false);
  });

  test("a GET with a body is not read for GraphQL by its address", () => {
    const op = only(
      obs({
        url: "https://shop.example/graphql?query=query%20Q%20%7B%20a%20%7D",
        requestContentType: "application/json",
        requestBody: "[1]",
      }),
    );
    expect(op.kind).toBe("rest");
  });

  test("a GET whose body is JSON still sends its persisted query by its address", () => {
    const extensions = encodeURIComponent(JSON.stringify(persisted));
    const get = obs({
      url: `https://shop.example/graphql?operationName=Q&variables=%7B%7D&extensions=${extensions}`,
      requestContentType: "application/json",
      requestBody: "{}",
    });
    const op = only(get);
    expect([op.callable, op.read]).toEqual([true, true]);
  });

  test("a GET whose body sends a persisted query is no bare id", () => {
    const op = only(
      obs({
        url: "https://shop.example/api/items",
        requestContentType: "application/json",
        requestBody: JSON.stringify([{ operationName: "Q", variables: {}, extensions: persisted }]),
      }),
    );
    expect(op.read).toBe(true);
  });
});

describe("the literals of a GraphQL document", () => {
  // A document with a number in it is not kept: the number may be the user's.
  const kept = (query: string) => only(gql({ query })).graphql?.document;

  test("a minus is a number's only before a digit", () => {
    expect(kept("query Q { a(b: -1) }")).toBeNull();
    expect(kept("query Q { a(b: -x) }")).toBe("query Q { a(b: -x) }");
  });

  test("a minus after a name that ends in a digit starts no number", () => {
    expect(kept("query Q { a1-b }")).toBe("query Q { a1-b }");
  });

  test("a document that ends in a number is read to its end and refused", () => {
    expect(kept("query Q { a } 1")).toBeNull();
  });
});

describe("behaviour 8's phrases across the names a request carries", () => {
  // Names are read as one text, so a phrase may form across two of them.
  test("a batch's variable names are read together, past an operation without any", () => {
    const batch = [
      { query: "mutation A { a }", variables: { check: 1 } },
      { query: "mutation B { b }", variables: "s" },
      { query: "mutation C { c }", variables: { out: 1 } },
    ];
    expect(excludedBy(gql(batch as never), SITE)).toBe("field");
  });

  test("a batch's operation names are read together, a query's beside a write's", () => {
    const batch = [{ query: "query check { a }" }, { query: "mutation out { b }" }];
    expect(excludedBy(gql(batch as never), SITE)).toBe("operation");
  });

  test("the labels of a host that is not the site's are not read", () => {
    expect(excludedBy(obs({ url: "https://pay.elsewhere.example/api/items" }), SITE)).toBeNull();
  });

  test("the host's labels left of the site are read right before the path", () => {
    const o = obs({ method: "POST", url: "https://check.shop.example/out", pageHost: "" });
    expect(excludedBy(o, SITE)).toBe("path");
  });
});

describe("GraphQL that says nothing of what it does (gap G3)", () => {
  test("a named query by POST is kept", () => {
    expect(excludedBy(gql({ query: "query Q { a }" }), SITE)).toBeNull();
  });

  test("a named write whose document holds a literal is kept", () => {
    expect(
      excludedBy(gql({ operationName: "Add", query: "mutation Add { a(x: 1) }" }), SITE),
    ).toBeNull();
  });

  test("an anonymous write whose document holds a literal is kept by its words", () => {
    expect(excludedBy(gql({ query: "mutation { a(x: 1) }" }), SITE)).toBeNull();
  });

  test("a hash sent without a name or a document is left out", () => {
    expect(excludedBy(gql({ extensions: persisted }), SITE)).toBe("operation");
  });

  test("a document without a name or a word is kept: it is no hash sent alone", () => {
    // Two anonymous empty selections: no name, no word, two definitions, a type of its own.
    expect(excludedBy(gql({ query: "{}{}" }), SITE)).toBeNull();
  });
});

describe("a request body as a call would send it again (behaviour 9, decision 53)", () => {
  test("a POST without a body or a Content-Type string has none", () => {
    const op = only(obs({ method: "POST", requestContentType: undefined as never }));
    expect([op.body, op.callable]).toEqual([null, true]);
  });

  test("a POST whose body is no string has none", () => {
    const op = only(obs({ method: "POST", requestBody: undefined as never }));
    expect([op.body, op.callable]).toEqual([null, true]);
  });

  test("a form's Content-Type is not kept once the operation also sent another kind", () => {
    const sent = (contentType: string, body: string) =>
      obs({
        method: "POST",
        url: "https://shop.example/api/lines",
        requestContentType: contentType,
        requestBody: body,
      });
    const form = "application/x-www-form-urlencoded; charset=UTF-8";
    expect(only(sent(form, "a=1")).contentType).toBe(
      "application/x-www-form-urlencoded;charset=UTF-8",
    );
    const op = only(sent(form, "a=1"), sent("application/xml", "<a/>"));
    expect(op).not.toHaveProperty("contentType");
    expect(op.callable).toBe(false);
  });

  test("a list of empty objects is a list body without fields", () => {
    const op = only(post([{}]));
    expect([op.body, op.callable]).toEqual([{ type: "json", list: true, fields: {} }, true]);
  });

  test("a list whose elements merge past MAX_SHAPE_FIELDS is not sent again", () => {
    const op = only(post([named(32, 1, "a"), named(33, 1, "b"), { c: 1 }]));
    expect(op.callable).toBe(false);
  });

  test("two forms of one operation are one body", () => {
    const form = (body: string) =>
      obs({
        method: "POST",
        url: "https://shop.example/api/lines",
        requestContentType: "application/x-www-form-urlencoded",
        requestBody: body,
      });
    const op = only(form("a=1"), form("b=2"));
    expect([op.body, op.callable]).toEqual([
      { type: "form", fields: { a: "string", b: "string" } },
      true,
    ]);
  });

  test("JSON sent as JSON and as text are not one body", () => {
    const op = only(post({ a: 1 }), post({ a: 1 }, { requestContentType: "text/plain" }));
    expect(op.callable).toBe(false);
  });

  test("bodies whose names merge past MAX_SHAPE_FIELDS are not sent again", () => {
    expect(only(post(named(40, 1, "a")), post(named(40, 1, "b"))).callable).toBe(false);
  });

  test("a body that changed kind keeps no Content-Type and is described", () => {
    const op = only(
      post({ a: 1 }),
      post({ a: 1 }, { requestContentType: "application/xml", requestBody: "<a/>" }),
    );
    expect(op).not.toHaveProperty("contentType");
  });
});

describe("telemetry and beacons (behaviour 66)", () => {
  test("a text body shaped as a form with variables is no bare id", () => {
    const shapes = new RecordingShapes({ site: SITE });
    const sent = obs({
      method: "POST",
      url: "https://shop.example/collect",
      requestContentType: "text/plain",
      requestBody: "variables=1",
      replyBody: "",
    });
    expect(shapes.observe(sent)).toBe("telemetry");
  });

  test("a beacon with a header the page's script cannot have named is still one", () => {
    const shapes = new RecordingShapes({ site: SITE });
    const beacon = obs({
      method: "POST",
      url: "https://events.shop.example/api/events",
      pageHost: "www.shop.example",
      requestHeaders: [[5, "x"] as never, ["Content-Type", "text/plain"]],
      requestContentType: "text/plain",
      requestBody: JSON.stringify({ e: "view" }),
      replyBody: "{}",
    });
    expect(shapes.observe(beacon)).toBe("telemetry");
  });
});

describe("the merge of literals (gap G1, behaviour 64, decision 64)", () => {
  const reply = JSON.stringify({ data: [], meta: { total: 0 } });
  const at = (path: string, pageUrl?: string) =>
    obs({ url: `https://shop.example${path}`, replyBody: reply, ...(pageUrl ? { pageUrl } : {}) });
  const paths = (...observations: Observation[]) =>
    ops(record(...observations))
      .map((o) => o.path)
      .sort();

  test("a literal after a parameter is merged like any other", () => {
    expect(paths(at("/x/12345/alice"), at("/x/12345/bob"), at("/x/12345/carol"))).toEqual([
      "/x/{p1}/{p2}",
    ]);
  });

  test("siblings after api with the same query names in another order are data", () => {
    expect(
      paths(at("/api/oat?a=1&b=1&c=1"), at("/api/rye?b=1&c=1&a=1"), at("/api/tea?c=1&a=1&b=1")),
    ).toEqual(["/api/{p1}"]);
  });

  test("siblings after api whose query names differ only in where they split stay apart", () => {
    expect(paths(at("/api/oat?ab=1&c=1"), at("/api/rye?a=1&bc=1"), at("/api/tea?x=1"))).toEqual([
      "/api/oat",
      "/api/rye",
      "/api/tea",
    ]);
  });

  test("a parameter and an empty last segment are other places", () => {
    expect(paths(at("/a/alice/12345"), at("/a/bob/"), at("/a/carol/12345"))).toEqual([
      "/a/alice/{p1}",
      "/a/bob/",
      "/a/carol/{p1}",
    ]);
  });

  test("segments that only join alike are other places", () => {
    expect(paths(at("/a/bc/alice"), at("/ab/c/bob"), at("/a/bc/carol"))).toEqual([
      "/a/bc/alice",
      "/a/bc/carol",
      "/ab/c/bob",
    ]);
  });

  test("object replies with the same names in another order are alike", () => {
    const user = (name: string, body: string) =>
      obs({ url: `https://shop.example/api/users/${name}/profile`, replyBody: body });
    expect(
      paths(
        user("alice", '{"a":1,"b":1}'),
        user("bob", '{"b":1,"a":1}'),
        user("carol", '{"a":1,"b":1}'),
      ),
    ).toEqual(["/api/users/{p1}/profile"]);
    expect(
      paths(
        user("alice", '{"ab":1,"c":1}'),
        user("bob", '{"a":1,"bc":1}'),
        user("carol", '{"a":1,"bc":1}'),
      ),
    ).toEqual(["/api/users/alice/profile", "/api/users/bob/profile", "/api/users/carol/profile"]);
  });

  describe("a page address that shows the literal", () => {
    // Three siblings after api, each with its own query names: resources, unless a page that
    // sent one showed its words in its address.
    const three = (page: (word: string) => string) =>
      paths(
        at("/api/oat-drink?a=1", page("oat+drink")),
        at("/api/rye-bread?b=1", page("rye+bread")),
        at("/api/milk-tea?c=1", page("milk+tea")),
      );

    test("reads a + in its query as a space", () => {
      expect(three((w) => `https://shop.example/search?q=${w}`)).toEqual(["/api/{p1}"]);
    });

    test("shows a literal only with every word of it", () => {
      expect(three((w) => `https://shop.example/search?q=${w.split("+")[0]}`)).toEqual([
        "/api/milk-tea",
        "/api/oat-drink",
        "/api/rye-bread",
      ]);
    });

    test("shows a literal that ends in a dash by its words", () => {
      expect(
        paths(
          at("/api/oat-?a=1", "https://shop.example/search?q=oat"),
          at("/api/rye?b=1"),
          at("/api/tea?c=1"),
        ),
      ).toEqual(["/api/{p1}"]);
    });

    test("never shows a literal without a word", () => {
      expect(
        paths(
          at("/api/_?a=1", "https://shop.example/search?q=oat"),
          at("/api/rye?b=1"),
          at("/api/tea?c=1"),
        ),
      ).toEqual(["/api/_", "/api/rye", "/api/tea"]);
    });

    test("is read up to 8,192 characters and not past them", () => {
      const sized = (n: number) => (w: string) => {
        const head = `https://shop.example/search?q=${w}&pad=`;
        return head + "x".repeat(n - head.length);
      };
      expect(three(sized(8192))).toEqual(["/api/{p1}"]);
      expect(three(sized(8193))).toEqual(["/api/milk-tea", "/api/oat-drink", "/api/rye-bread"]);
    });

    test("that is no address is none, and the request is seen", () => {
      const shapes = new RecordingShapes({ site: SITE });
      expect(shapes.observe(at("/api/oat", "not an address"))).toBe("seen");
    });
  });
});

describe("the values a request carries for derived parameters (behaviour 63)", () => {
  const STORE = "store-k204-helsinki";
  const cookie: [string, string] = ["Cookie", `shop_store=${STORE}`];
  const fromCookie = [{ in: "query", name: "store", from: { cookie: "shop_store" } }];
  const search = (query: string, over: Partial<Observation> = {}) =>
    ["oat", "rye", "tea"].map((q) =>
      obs({
        url: `https://shop.example/api/search?q=${q}&${query}`,
        requestHeaders: [cookie],
        replyBody: JSON.stringify({ total: 1 }),
        ...over,
      }),
    );

  test("a query value is compared once, also when the request repeats it alike", () => {
    expect(only(...search(`store=${STORE}`)).derivedParams).toEqual(fromCookie);
    expect(only(...search(`store=${STORE}&store=${STORE}`)).derivedParams).toEqual(fromCookie);
  });

  test("a path segment that does not decode is carried, and matches nothing", () => {
    const CART = "c0ffee00-1111-4222-8333-444455556666";
    const line = (segment: string) =>
      obs({
        method: "POST",
        url: `https://shop.example/api/carts/${segment}/lines`,
        requestHeaders: [["Cookie", `shop_cart=${CART}`]],
      });
    const fromCart = [{ in: "path", name: "p1", from: { cookie: "shop_cart" } }];
    expect(only(line(CART), line(CART), line(CART)).derivedParams).toEqual(fromCart);
    expect(only(line(CART), line(CART), line(CART), line("%E0%A4%A"))).not.toHaveProperty(
      "derivedParams",
    );
  });

  test("a query name's values are read past the first 32 of them", () => {
    const repeated = `${"store=".concat(STORE, "&").repeat(39)}store=other-store-1`;
    expect(only(...search(repeated))).not.toHaveProperty("derivedParams");
  });

  test("a request's query values are read up to 128 of them, and not past them", () => {
    // `q` is the first; 126 or 127 repeats of `store` follow it, then another value.
    const repeated = (n: number) => `${"store=".concat(STORE, "&").repeat(n)}store=other-store-1`;
    expect(only(...search(repeated(126)))).not.toHaveProperty("derivedParams");
    expect(only(...search(repeated(127))).derivedParams).toEqual(fromCookie);
  });

  test("an operation's parameters are compared up to the tracker's bound of 160", () => {
    // 2 path segments, 64 query names and 63 body fields, then 30 more query names: 159, so
    // that `zz` is the 160th and the last one compared.
    const TOKEN = "tok-9f3a2b7c4d5e";
    const session = obs({
      url: "https://shop.example/api/session",
      replyBody: JSON.stringify({ token: TOKEN }),
    });
    const query = (n: number, prefix: string) =>
      Object.keys(named(n, 1, prefix))
        .map((k) => `${k}=1`)
        .join("&");
    const wide = post(named(63, 1, "b"), {
      url: `https://shop.example/api/lines?${query(64, "a")}`,
    });
    const line = post({ zz: TOKEN }, { url: `https://shop.example/api/lines?${query(30, "c")}` });
    const lines = ops(record(session, session, session, wide, line, line, line)).find(
      (o) => o.id === "post-api-lines",
    );
    expect(lines?.derivedParams).toEqual([
      { in: "body", name: "zz", from: { operation: "get-api-session", field: "token" } },
    ]);
  });

  test("a query name repeated with another value matches nothing", () => {
    expect(only(...search(`store=other-store-1&store=${STORE}`))).not.toHaveProperty(
      "derivedParams",
    );
  });

  test("a body field of JSON sent as text is compared", () => {
    const op = only(
      ...["oat", "rye", "tea"].map((q) =>
        obs({
          method: "POST",
          url: `https://shop.example/api/search/${q}`,
          requestHeaders: [cookie],
          requestContentType: "text/plain",
          requestBody: JSON.stringify({ store: STORE }),
        }),
      ),
    );
    expect(op.derivedParams).toEqual([
      { in: "body", name: "store", from: { cookie: "shop_store" } },
    ]);
  });

  test("query names the shape does not hold take none of the tracker's 160 places", () => {
    // Dotted names read as data, so the shape holds none of them; two requests carry 256.
    const dotted = (prefix: string) =>
      Object.keys(named(128, 1, `${prefix}.`))
        .map((k) => `${k}=1`)
        .join("&");
    const wide = (prefix: string) =>
      obs({
        url: `https://shop.example/api/search?${dotted(prefix)}`,
        requestHeaders: [cookie],
        replyBody: JSON.stringify({ total: 1 }),
      });
    expect(only(wide("a"), wide("b"), ...search(`store=${STORE}`)).derivedParams).toEqual(
      fromCookie,
    );
  });

  test("body fields the shape does not hold take none of the tracker's 160 places", () => {
    // A dotted name reads as data, so the shape holds none of these bodies' fields.
    const wide = ["a", "b", "c"].map((p) =>
      post(named(64, 1, `${p}.`), { requestHeaders: [cookie] }),
    );
    const lines = ["oat", "rye", "tea"].map((q) =>
      post({ q, store: STORE }, { requestHeaders: [cookie] }),
    );
    expect(only(...wide, ...lines).derivedParams).toEqual([
      { in: "body", name: "store", from: { cookie: "shop_store" } },
    ]);
  });

  test("a header of a one-letter name is compared", () => {
    const op = only(...search("x=1", { requestHeaders: [cookie, ["S", STORE]] }));
    expect(op.derived).toEqual([{ header: "S", from: { cookie: "shop_store" } }]);
  });

  test("a header's value that is no string is not compared", () => {
    const op = only(
      ...search("x=1", { requestHeaders: [cookie, ["X-Store", STORE]] }),
      obs({
        url: "https://shop.example/api/search?q=oat&x=1",
        requestHeaders: [cookie, ["X-Store", 5 as never]],
      }),
    );
    expect(op.derived).toEqual([{ header: "X-Store", from: { cookie: "shop_store" } }]);
  });

  test("GraphQL without a name has no derived parameters", () => {
    const ops3 = ops(
      record(
        ...["oat", "rye", "tea"].map((q) =>
          obs({
            url: `https://shop.example/graphql?query={a(q:"${q}")}&store=${STORE}`,
            requestHeaders: [cookie],
          }),
        ),
      ),
    );
    expect(ops3.map((o) => o.derivedParams)).toEqual([undefined]);
  });

  test("two Cookie headers are read as one, each cookie apart", () => {
    const op = only(...search(`store=${STORE}`, { requestHeaders: [["Cookie", "a=b"], cookie] }));
    expect(op.derivedParams).toEqual(fromCookie);
  });

  test("a header is compared by its first value, and only one the shape names", () => {
    const headers = (list: [string, string][]) =>
      only(...search("x=1", { requestHeaders: [cookie, ...list] })).derived;
    expect(headers([["X-Store", STORE]])).toEqual([
      { header: "X-Store", from: { cookie: "shop_store" } },
    ]);
    expect(
      headers([
        ["X-Store", STORE],
        ["X-Store", "other-store-1"],
      ]),
    ).toEqual([{ header: "X-Store", from: { cookie: "shop_store" } }]);
    // Another spelling of the name is another header, which the shape does not name.
    expect(
      headers([
        ["X-Store", STORE],
        ["x-store", "other-store-1"],
      ]),
    ).toEqual([{ header: "X-Store", from: { cookie: "shop_store" } }]);
  });
});

describe("the values test 2 refuses to keep (behaviour 57)", () => {
  const search = (q: string, value: string, headers: [string, string][]) =>
    obs({
      url: `https://shop.example/api/search?q=${q}&storeId=${encodeURIComponent(value)}`,
      requestHeaders: headers,
      replyBody: JSON.stringify({ total: 1 }),
    });
  const defaults = (value: string, headers: [string, string][]) =>
    record(...["oat", "rye", "tea"].map((q) => search(q, value, headers))).constants().defaults;

  test("a value of the page's storage past the eight held for a parameter is still refused", () => {
    const values = [..."abcdefghi"].map((c) => `${V}${c}`);
    const accept = `application/x.${values[8]}+json`;
    const ops9 = ops(
      record(
        ...values.map((value) =>
          obs({
            url: `https://shop.example/api/search?storeId=${value}`,
            requestHeaders: [["Accept", accept]],
            replyBody: JSON.stringify({ products: [] }),
            storage: [["shop.store", "", value]],
          }),
        ),
      ),
    );
    expect(ops9.map((o) => o.accept)).toEqual([undefined]);
  });

  test("a value that holds a cookie's value", () => {
    expect(defaults(`${V}x`, [])).toEqual([["storeId", `${V}x`]]);
    expect(defaults(`${V}x`, [["Cookie", `sid= ${V} `]])).toEqual([]);
    expect(defaults(`${V}x`, [["Cookie", `a=b; ${V}`]])).toEqual([]);
  });
});

describe("the values a recording keeps beside its shapes (behaviours 57 and 58)", () => {
  const thrice = (make: (q: string) => Observation) =>
    record(...["oat", "rye", "tea"].map(make)).constants();

  test("a GraphQL query's variables sent by POST", () => {
    const kept = thrice((q) =>
      gql({ query: "query Q($q: String) { a }", variables: { q, storeId: V } }),
    );
    expect(kept.defaults).toEqual([["storeId", V]]);
  });

  test("GraphQL without a name has no parameters of its own", () => {
    const kept = thrice((q) =>
      obs({ url: `https://shop.example/graphql?query={a(q:"${q}")}&storeId=${V}` }),
    );
    expect(kept.defaults).toEqual([]);
  });

  test("a query name the shape does not hold", () => {
    const kept = thrice((q) => obs({ url: `https://shop.example/api/search?q=${q}&a.b=${V}` }));
    expect(kept.defaults).toEqual([]);
  });

  test("a body field the shape does not hold", () => {
    const kept = thrice((q) => post({ q, "a.b": V }, { url: "https://shop.example/api/search" }));
    expect(kept.defaults).toEqual([]);
  });

  test("a query name past the 256 values one request hands on", () => {
    const query = (last: string) => `${"storeId=a&".repeat(255)}storeId=${last}`;
    const kept = thrice((q) =>
      obs({ url: `https://shop.example/api/search?q=${q}&${query("b")}` }),
    );
    expect(kept.defaults).toContainEqual(["storeId", "a"]);
  });

  describe("names the shape does not hold take none of a host's places", () => {
    // Dotted names read as data, and a browser sets the `Sec-` headers, so no shape holds
    // them; a host follows 256 parameter names and 64 header names.
    const dotted = (n: number, prefix: string) => named(n, 1, `${prefix}.`);
    const query = (names: Record<string, unknown>) =>
      Object.keys(names)
        .map((k) => `${k}=1`)
        .join("&");
    const searches = (over: Partial<Observation> = {}) =>
      ["oat", "rye", "tea"].map((q) =>
        obs({ url: `https://shop.example/api/search?q=${q}&storeId=${V}`, ...over }),
      );

    test("a query's", () => {
      const wide = obs({ url: `https://shop.example/api/junk?${query(dotted(256, "a"))}` });
      expect(record(wide, ...searches()).constants().defaults).toEqual([["storeId", V]]);
    });

    test("a JSON body's", () => {
      const wide = ["a", "b", "c", "d"].map((p) =>
        post(dotted(64, p), { url: "https://shop.example/api/junk" }),
      );
      expect(record(...wide, ...searches()).constants().defaults).toEqual([["storeId", V]]);
    });

    test("a header's", () => {
      const browser = Object.keys(named(64, 1, "Sec-X-")).map((k): [string, string] => [k, "1"]);
      const kept = record(
        obs({ url: "https://shop.example/api/junk", requestHeaders: browser }),
        ...searches({ requestHeaders: [["X-Shop", V]] }),
      ).constants().headers;
      expect(kept).toEqual([["X-Shop", V]]);
    });
  });

  test("a header's value that is no string refuses no other", () => {
    const kept = record(
      ...["oat", "rye", "tea"].map((q) =>
        obs({ url: `https://shop.example/api/search?q=${q}`, requestHeaders: [["X-Shop", V]] }),
      ),
      obs({ url: "https://shop.example/api/junk", requestHeaders: [["X-Shop", 5 as never]] }),
    ).constants().headers;
    expect(kept).toEqual([["X-Shop", V]]);
  });

  test("the 256th value one request hands on is still compared", () => {
    // `q` is the first value, then 254 alike, then another as the 256th.
    const kept = thrice((q) =>
      obs({ url: `https://shop.example/api/search?q=${q}&${"storeId=a&".repeat(254)}storeId=b` }),
    );
    expect(kept.defaults).not.toContainEqual(["storeId", "a"]);
  });

  test("a header the shape does not name, or a value that is no string", () => {
    expect(thrice(() => obs({ requestHeaders: [["Accept", "application/json"]] })).headers).toEqual(
      [],
    );
    expect(thrice(() => obs({ requestHeaders: [["X-Shop", 5 as never]] })).headers).toEqual([]);
  });
});

describe("a basket under checkout (behaviour 65)", () => {
  test("keeps its literals, which are never merged", () => {
    const paths = ops(
      record(
        ...["oat", "rye", "tea"].flatMap((w) => {
          const line = post({ qty: 1 }, { url: `https://shop.example/api/${w}/checkout/cart` });
          return [line, line];
        }),
      ),
    )
      .map((o) => o.path)
      .sort();
    expect(paths).toEqual([
      "/api/oat/checkout/cart",
      "/api/rye/checkout/cart",
      "/api/tea/checkout/cart",
    ]);
  });
});

describe("an operation's id that another operation already holds", () => {
  test("takes the next hash of its key", () => {
    const ids = ops(
      record(
        obs({ url: "https://shop.example/api/bar-b" }),
        obs({ url: "https://shop.example/api/bar-b-cbdbaeda" }),
        obs({ url: "https://shop.example/api/bar/b" }),
      ),
    )
      .map((o) => o.id)
      .sort();
    expect(ids).toEqual(["get-api-bar-b", "get-api-bar-b-cbdbaeda", "get-api-bar-b-ccdbb06d"]);
  });
});

describe("an observation's fields of another type than the recorder's", () => {
  test("an address that is a list is no address", () => {
    const listed = obs({ url: ["https://shop.example/api/checkout"] as never });
    expect(excludedBy(listed, SITE)).toBeNull();
    expect(new RecordingShapes({ site: SITE }).observe(listed)).toBe("ignored");
  });

  test("a page host that is no string is none, and the path is still read", () => {
    const o = obs({ url: "https://shop.example/api/checkout", pageHost: undefined as never });
    expect(excludedBy(o, SITE)).toBe("path");
  });
});

describe("a recording's cookie (decision 57)", () => {
  test("an address that is no string counts when a cookie went with it", () => {
    const odd = obs({
      url: new URL("https://other.example/x") as never,
      requestHeaders: [["Cookie", "a=b"]],
    });
    const description = record(odd, obs({ requestHeaders: [] })).description(DAY);
    expect(description).not.toHaveProperty("withoutCookie");
  });
});

describe("the order of a description's operations", () => {
  test("is by their keys, by a comparator that answers both orders of a pair", () => {
    // Two operations seen out of their keys' order.
    const shapes = record(
      obs({ url: "https://shop.example/api/b" }),
      obs({ url: "https://shop.example/api/a" }),
    );
    const cmp = comparatorOf<{ segments: string[] }>(
      () => shapes.description(DAY),
      hasKey("shown"),
    );
    const a = { kind: "rest", method: "GET", host: SITE, segments: ["api", "a"], graphql: null };
    const b = { ...a, segments: ["api", "b"] };
    expect(cmp(a as never, b as never)).toBeLessThan(0);
    expect(cmp(b as never, a as never)).toBeGreaterThan(0);
  });
});
