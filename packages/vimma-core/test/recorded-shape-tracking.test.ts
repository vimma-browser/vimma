// What a recording keeps out of its values and which reads a call refuses (docs/specs/
// recorded-apis.md behaviours 23, 57, 63, 65, 67 and 71, decisions 59, 61 and 68): a value the
// site handed out is never kept as the page's own, the bounds of what the recorder remembers,
// the header values a kept value may not hold, a POST search's body, the GraphQL document kept,
// and the paths a read built from the agent's arguments may not reach.
import { describe, expect, test } from "vitest";
import { RecordingShapes, readPathRefusal, readsAsPaying } from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import { storageStrings } from "../src/api/recorded-derive.ts";

const SITE = "shop.example";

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

describe("readPathRefusal: a read built from the agent's arguments (decision 59)", () => {
  test("a plain read is refused for nothing", () => {
    expect(readPathRefusal("/api/products/{p1}", ["api", "products", "oat"])).toBeNull();
  });

  test("a basket under checkout is refused, also from one argument that holds a slash", () => {
    expect(readPathRefusal("/api/{p1}/{p2}", ["api", "checkout", "cart"])).toBe("basket");
    expect(readPathRefusal("/api/{p1}", ["api", "checkout/cart"])).toBe("basket");
  });

  test("a word of behaviour 8 is refused as paying", () => {
    expect(readPathRefusal("/api/me/{p1}", ["api", "me", "orders"])).toBe("paying");
  });

  test("a card in a read's path is refused only beside a saved card's word", () => {
    expect(readPathRefusal("/api/products/{p1}", ["api", "products", "gift-card"])).toBeNull();
    expect(readPathRefusal("/api/{p1}", ["api", "saved-cards"])).toBe("card");
    expect(readPathRefusal("/api/{p1}/cards", ["api", "me", "cards"])).toBe("card");
  });

  // The template's own `card` counts only once the arguments keep it: the same narrowings of
  // behaviour 65 read the template's words and the arguments' together.
  test("a template's own card is refused as a card only when the arguments make it a saved one", () => {
    expect(readPathRefusal("/api/cards/{p1}", ["api", "cards", "17"])).toBeNull();
    expect(readPathRefusal("/api/gift-cards/{p1}", ["api", "gift-cards", "oat"])).toBeNull();
    expect(readPathRefusal("/api/cards/{p1}", ["api", "cards", "saved"])).toBe("card");
    expect(readPathRefusal("/api/{p1}/cards", ["api", "account", "cards"])).toBe("card");
    expect(readPathRefusal("/api/card/{p1}", ["api", "card", "credit"])).toBe("card");
    expect(readPathRefusal("/api/cards/{p1}", ["api", "cards", "payment"])).toBe("card");
    expect(readPathRefusal("/api/cards/{p1}", ["api", "cards", "checkout"])).toBe("paying");
    expect(readPathRefusal("/api/{p1}/{p2}", ["api", "debit", "cards"])).toBe("card");
  });

  // A card a read's path keeps is always a word of behaviour 8, so it is refused as a card
  // whether or not the template already held it.
  test.each(["card", "cards", "carded", "Card", "CARDS"])("%s reads as paying", (word) => {
    expect(readsAsPaying(word)).toBe(true);
  });
});

// Decision 61: a value the page sent before any reply held it is its own, and a later reply that
// names it back does not refuse it; past the bounds of that memory, such a value is refused.
describe("RecordingShapes: the values a page sent first (decision 61)", () => {
  const V = "qwkzmxnbvcpl";
  const q = (query: string) =>
    obs({ url: `https://shop.example/api/search?${query}`, replyBody: "{}" });
  const note = (body: string) =>
    obs({
      url: "https://shop.example/api/note",
      replyContentType: "text/plain",
      replyBody: body,
    });
  const named = (value: string) =>
    obs({ url: "https://shop.example/api/lists", replyBody: JSON.stringify({ id: value }) });
  const letter = (i: number) => String.fromCharCode(97 + i);
  const refs = (shapes: RecordingShapes) =>
    shapes.constants().defaults.filter(([name]) => name === "ref");

  test("one of 32 characters is remembered, a longer one is not: a text that names it refuses it", () => {
    // A value of more than 32 characters is never kept, but a value it holds is refused with it.
    const at = "spring-collection-for-the-family";
    const past = `${at}-x`;
    expect([at.length, past.length]).toEqual([32, 34]);
    const tags = (value: string) => {
      const sent = q(`ref=${value}&tag=spring-collection`);
      return record(sent, note(`chosen: ${value}`), sent, sent)
        .constants()
        .defaults.filter(([name]) => name === "tag");
    };
    expect(tags(at)).toEqual([["tag", "spring-collection"]]);
    expect(tags(past)).toEqual([]);
  });

  test("the values sent first are remembered to 16,384", () => {
    const name = (i: number) => `k${letter(Math.floor(i / 26))}${letter(i % 26)}`;
    // 64 values a request, each sent once, so that none is kept and none is refused.
    const fill = (n: number) =>
      Array.from({ length: Math.ceil(n / 64) }, (_, r) =>
        obs({
          url:
            "https://shop.example/api/fill?" +
            Array.from(
              { length: Math.min(64, n - r * 64) },
              (_, i) => `${name(i)}=fill${String(r * 64 + i).padStart(6, "0")}`,
            ).join("&"),
          replyBody: "{}",
        }),
      );
    const after = (n: number) => {
      const first = q(`ref=${V}`);
      return refs(record(...fill(n), first, named(V), first, first));
    };
    expect(after(16_383)).toEqual([["ref", V]]);
    expect(after(16_384)).toEqual([]);
  });

  test("a value that is not a string takes no place among the values searched for in texts", () => {
    // 20 values in the query, then 20 numbers before the value in the body: were the numbers
    // judged, the value would be past the 32 searched for and count as one the kept text held.
    // They differ in each request, so that none is kept.
    const search = (n: number) =>
      obs({
        method: "POST",
        url:
          "https://shop.example/api/search?" +
          Array.from({ length: 20 }, (_, i) => `f${letter(i)}=value-${n}-${100 + i}`).join("&"),
        requestContentType: "application/json",
        requestBody: JSON.stringify({
          ...Object.fromEntries(
            Array.from({ length: 20 }, (_, i) => [`n${letter(i)}`, n * 100 + i]),
          ),
          ref: V,
        }),
      });
    expect(refs(record(note("opening hours"), search(1), search(2), search(3)))).toEqual([
      ["ref", V],
    ]);
  });
});

describe("RecordingShapes: what a request's headers and the recording's other memory hold", () => {
  test("a request whose headers are no list, or hold entries that are not pairs of strings, is seen", () => {
    const odd = [7, [5, "x"], ["X-Shop", 5], ["Cookie", 5], ["Authorization", 5], ["Sec-Mode", 5]];
    for (const requestHeaders of [undefined, 5, odd]) {
      const shapes = new RecordingShapes({ site: SITE });
      expect(shapes.observe(obs({ requestHeaders } as never)), JSON.stringify(requestHeaders)).toBe(
        "seen",
      );
    }
  });

  test("a value read from the page's storage is not kept, also when constants() comes first", () => {
    // Decision 61 keeps a value the page sent before a reply named it back; one read from the
    // page's storage is read at call time instead (behaviour 71).
    const VALUE = "AB12CD34EF56";
    const store = (q: string) =>
      obs({
        url: `https://api.shop.example/api/search?q=${q}&storeId=${VALUE}`,
        pageHost: "www.shop.example",
        replyBody: JSON.stringify({ store: { id: VALUE }, products: [] }),
        storage: storageStrings([["shop.store", VALUE]]),
      });
    const shapes = record(store("milk"), store("bread"), store("eggs"), store("tea"));
    expect(JSON.stringify(shapes.constants())).not.toContain(VALUE);
  });

  test("a media type that holds a value read from the page's storage is not kept", () => {
    // description() reads the page's storage before it judges the media types, whether or not
    // constants() came first (behaviours 56 and 71).
    const VALUE = "qwkzmxnbvcpl";
    const accept = `application/x.${VALUE}+json`;
    const store = (q: string, storage: [string, string][]) =>
      obs({
        url: `https://api.shop.example/api/search?q=${q}&storeId=${VALUE}`,
        pageHost: "www.shop.example",
        requestHeaders: [["Accept", accept]],
        replyBody: JSON.stringify({ products: [] }),
        storage: storageStrings(storage),
      });
    const kept = (storage: [string, string][]) =>
      record(...["milk", "bread", "eggs"].map((q) => store(q, storage)))
        .description("2026-12-09")
        .operations.map((o) => o.accept);
    expect(kept([])).toEqual([accept]);
    expect(kept([["shop.store", VALUE]])).toEqual([undefined]);
  });

  test("clear() forgets the replies a later header could be derived from (behaviour 27)", () => {
    const V = "AB12CD34EF56";
    const session = obs({
      url: "https://shop.example/api/session",
      requestHeaders: [],
      replyBody: JSON.stringify({ ref: V }),
    });
    const sent = (q: string) =>
      obs({
        url: `https://shop.example/api/search?q=${q}`,
        requestHeaders: [["X-Shop-Ref", V]],
        replyBody: JSON.stringify({ total: 1 }),
      });
    const shapes = record(session);
    shapes.clear();
    for (const q of ["a", "b", "c"]) shapes.observe(sent(q));
    expect(shapes.constants().headers).toEqual([["X-Shop-Ref", V]]);
  });

  test("clear() forgets the GraphQL names sent by POST (behaviour 67)", () => {
    const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
    const extensions = { persistedQuery: { version: 1, sha256Hash: HASH } };
    const get = obs({
      url:
        "https://api.shop.example/graphql?operationName=Search" +
        `&variables=${encodeURIComponent(JSON.stringify({ first: 10 }))}` +
        `&extensions=${encodeURIComponent(JSON.stringify(extensions))}`,
      replyBody: JSON.stringify({ data: { search: { total: 0 } } }),
    });
    const post = obs({
      method: "POST",
      url: "https://api.shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify({
        operationName: "Search",
        variables: { first: 10 },
        extensions,
      }),
    });
    const shapes = record(post);
    shapes.clear();
    shapes.observe(get);
    shapes.observe(get);
    expect(shapes.description("2026-12-09").operations.map((o) => o.read)).toEqual([true]);
  });
});

// Decision 68: a write's body is the agent's to fill, so a value only writes' bodies sent is not
// kept; a POST whose path ends in a search's word, or in one word after it, is a search's.
describe("RecordingShapes.constants: a POST search's body (decision 68)", () => {
  const V = "qwkzmxnbvcpl";
  const sent = (method: string, path: string, body: object = { storeId: V }) =>
    obs({
      method,
      url: `https://shop.example${path}`,
      requestContentType: "application/json",
      requestBody: JSON.stringify(body),
      replyBody: "{}",
    });
  const kept = (...o: Observation[]) => record(...o).constants().defaults;
  const thrice = (o: Observation) => kept(o, o, o);

  test("a search's word last, or one word after it, also before a closing slash", () => {
    for (const path of ["/api/search", "/api/product-search/oat", "/api/product-search/oat/"]) {
      expect(thrice(sent("POST", path)), path).toEqual([["storeId", V]]);
    }
  });

  test("a write by another method, a basket's and a GraphQL mutation are no search", () => {
    expect(thrice(sent("PUT", "/api/search"))).toEqual([]);
    expect(thrice(sent("POST", "/api/checkout/cart/search"))).toEqual([]);
    const mutation = sent("POST", "/api/search", {
      query: "mutation Choose($storeId: String) { choose(storeId: $storeId) { ok } }",
      operationName: "Choose",
      variables: { storeId: V },
    });
    expect(thrice(mutation)).toEqual([]);
  });
});

// Test 2 of behaviour 57: the parts of a cookie, a sign-in header and a browser's header that a
// kept value may not hold.
describe("RecordingShapes.constants: the values of a request's own headers (test 2)", () => {
  const tagged = (tag: string, headers: [string, string][]) =>
    obs({
      url: `https://shop.example/api/search?tag=${encodeURIComponent(tag)}`,
      requestHeaders: headers,
      replyBody: "{}",
    });
  const kept = (tag: string, headers: [string, string][]) => {
    const o = tagged(tag, headers);
    return record(o, o, o).constants().defaults;
  };

  test("a cookie's quotes are taken off its value only when they enclose it", () => {
    expect(kept("abcdefghi", [["Cookie", "sid=abcdefghi"]])).toEqual([]);
    // Inside its quotes, under 8 characters: not compared.
    expect(kept('"abcdefg"', [["Cookie", 'sid="abcdefg"']])).toEqual([["tag", '"abcdefg"']]);
    expect(kept('"abcdefgh', [["Cookie", 'sid="abcdefgh']])).toEqual([]);
    expect(kept('abcdefgh"', [["Cookie", 'sid=abcdefgh"']])).toEqual([]);
  });

  test("a cookie without a name is all value, quotes and all; an empty name is no part of it", () => {
    expect(kept('"abcdefg"', [["Cookie", 'a=b; "abcdefg"']])).toEqual([]);
    expect(kept("=abcdefg", [["Cookie", "=abcdefg"]])).toEqual([["tag", "=abcdefg"]]);
  });

  test("a sign-in header's value is held whole and in parts, for either kind", () => {
    for (const name of ["Authorization", "Proxy-Authorization"]) {
      expect(kept("abcdefghi-x", [[name, "Basic abcdefghi"]]), name).toEqual([]);
      expect(kept("abcd,efgh", [[name, "abcd,efghij"]]), name).toEqual([]);
    }
  });

  test("a header of the browser's sec- family is held, whatever its name says", () => {
    expect(kept("abcdefghi", [["Sec-Shop-Ref", "abcdefghi"]])).toEqual([]);
    expect(kept("abcdefghi", [["X-Shop-Ref", "abcdefghi"]])).toEqual([["tag", "abcdefghi"]]);
  });
});

// The GraphQL document a recording keeps: one whose every word it could read (gap G3).
describe("RecordingShapes: the GraphQL document kept", () => {
  const documentOf = (query: string) => {
    const sent = obs({
      method: "POST",
      url: "https://shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify({ query, operationName: "Search", variables: {} }),
      replyBody: JSON.stringify({ data: {} }),
    });
    return record(sent).description("2026-12-09").operations[0]?.graphql?.document;
  };

  test("a word outside every definition keeps none, also before one", () => {
    expect(documentOf("stray { a } query Search { b }")).toBeNull();
  });
});
