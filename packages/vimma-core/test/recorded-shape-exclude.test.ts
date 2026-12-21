// Order, checkout and payment requests are never recorded (docs/specs/recorded-apis.md behaviour
// 8, decision 6, RA7): by the words of the path, of a GraphQL operation and of the body's
// top-level names, by PAY_PHRASES, and by the page's payment signal. Such a request leaves no
// shape, only its count.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import { PAY_PHRASES } from "../src/agent/agent-checkpoint.ts";
import { EXCLUDE_WORDS, RecordingShapes, excludedBy } from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import { descriptionText } from "../src/api/recorded-description.ts";
import { isCheckoutBasket } from "../src/api/recorded-index.ts";

const SITE = "shop.example";
const DAY = "2026-12-03";

function obs(over: Partial<Observation> = {}): Observation {
  return {
    method: "GET",
    url: "https://shop.example/api/products/17",
    pageHost: "shop.example",
    requestHeaders: [],
    requestContentType: "",
    requestBody: null,
    status: 200,
    replyContentType: "application/json",
    replyBody: '{"id":17}',
    paymentSignal: false,
    ...over,
  };
}

const json = (url: string, body: unknown, over: Partial<Observation> = {}) =>
  obs({
    method: "POST",
    url,
    requestContentType: "application/json",
    requestBody: JSON.stringify(body),
    ...over,
  });

const gql = (body: unknown) => json("https://shop.example/graphql", body);

/** A GraphQL GET's address, each part as JSON in the query string as Apollo Client sends it. */
const getGql = (parts: Record<string, unknown>) =>
  "https://shop.example/graphql?" +
  new URLSearchParams(
    Object.entries(parts).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]),
  ).toString();

describe("excludedBy", () => {
  test("the eight words, fixed", () => {
    expect(EXCLUDE_WORDS).toEqual([
      "order",
      "checkout",
      "pay",
      "payment",
      "purchase",
      "buy",
      "billing",
      "card",
    ]);
    expect(Object.isFrozen(EXCLUDE_WORDS)).toBe(true);
  });

  test.each([
    "/api/orders",
    "/api/orders/123",
    "/api/v2/Checkout/start",
    "/api/check-out",
    "/api/checkOut",
    "/api/pay",
    "/api/payments/methods",
    "/api/purchase",
    "/api/purchased-items",
    "/api/buy-now",
    "/api/BillingAddress",
    "/api/user/saved-creditCard",
    "/api/ch%65ckout",
    "/api/paid",
    "/api/bought",
    "/api/placeOrder",
  ])("a path %s", (path) => {
    expect(excludedBy(obs({ url: `https://shop.example${path}` }))).toBe("path");
  });

  test("with the site, a host label left of it, of the request or of the page", () => {
    const at = (url: string, pageHost = SITE) => excludedBy(obs({ url, pageHost }), SITE);
    expect(at("https://checkout.shop.example/api/session")).toBe("path");
    expect(at("https://pay.shop.example/api/x")).toBe("path");
    expect(at("https://api.shop.example/api/x", "checkout.shop.example")).toBe("path");
    expect(at("https://api.shop.example/api/x")).toBeNull();
    // The site's own name is not read: a shop named for paying records as any other.
    expect(
      excludedBy(
        obs({ url: "https://paybox.example/api/x", pageHost: "paybox.example" }),
        "paybox.example",
      ),
    ).toBeNull();
    expect(
      excludedBy(
        obs({ url: "https://www.pay.example/api/x", pageHost: "pay.example" }),
        "pay.example",
      ),
    ).toBeNull();
  });

  test.each([
    "/api/products",
    "/api/discard",
    "/api/border-colors",
    "/api/payload",
    "/api/cardigans",
  ])("a path %s is kept", (path) => {
    expect(excludedBy(obs({ url: `https://shop.example${path}` }))).toBeNull();
  });

  test("a GraphQL operation name", () => {
    expect(
      excludedBy(gql({ operationName: "PlaceOrder", query: "mutation PlaceOrder { x }" })),
    ).toBe("operation");
    expect(excludedBy(gql({ query: "mutation CreatePaymentIntent { x }" }))).toBe("operation");
    expect(
      excludedBy(
        obs({
          url:
            "https://shop.example/graphql?operationName=AddCard&extensions=" +
            encodeURIComponent(JSON.stringify({ persistedQuery: { sha256Hash: "a".repeat(64) } })),
        }),
      ),
    ).toBe("operation");
  });

  test("a hash sent with an empty document and no name, which says nothing of what it runs", () => {
    const extensions = { persistedQuery: { sha256Hash: "a".repeat(64) } };
    expect(excludedBy(gql({ query: "", extensions }))).toBe("operation");
  });

  test("a word in a write's document, whatever its name", () => {
    expect(
      excludedBy(gql({ operationName: "Go", query: "mutation Go { submitOrder { id } }" })),
    ).toBe("operation");
  });

  test("a body's top-level names, GraphQL variables and form names", () => {
    expect(
      excludedBy(json("https://shop.example/api/basket", { cardNumber: "x", quantity: 1 })),
    ).toBe("field");
    expect(
      excludedBy(
        gql({ operationName: "Go", query: "mutation Go { x }", variables: { billingId: "1" } }),
      ),
    ).toBe("field");
    expect(
      excludedBy(
        obs({
          method: "POST",
          url: "https://shop.example/api/x",
          requestContentType: "application/x-www-form-urlencoded",
          requestBody: "purchase_id=1&a=2",
        }),
      ),
    ).toBe("field");
  });

  test("every element of a list body is read, past the first hundred too", () => {
    // A list body can be called (decision 53), so its 150th line is as sent as its first.
    const lines = Array.from({ length: 150 }, (_, i) => ({ productId: String(i), amount: 1 }));
    lines[140] = { productId: "x", paymentMethod: "card" } as never;
    expect(excludedBy(json("https://shop.example/api/basket/lines", lines))).toBe("field");
    const gqlLines = Array.from({ length: 150 }, () => ({ a: 1 }) as Record<string, unknown>);
    gqlLines[120] = { operationName: "Go", query: "mutation Go { submitOrder { id } }" };
    expect(excludedBy(gql(gqlLines))).toBe("operation");
  });

  test("a GraphQL read's variable names are not read: they choose what to read", () => {
    // A category listing sorted by `order` (S-kaupat's RemoteFilteredProducts, by GET with a
    // persisted-query hash, as Apollo Client sends it).
    const listing = obs({
      url: getGql({
        operationName: "RemoteFilteredProducts",
        variables: { limit: 13, order: "desc", orderBy: "score", queryString: "", slug: "milk" },
        extensions: { persistedQuery: { version: 1, sha256Hash: "e".repeat(64) } },
      }),
    });
    expect(excludedBy(listing)).toBeNull();
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(listing)).toBe("seen");
    expect(shapes.excluded).toBe(0);
    // A query by its document, posted, and in a batch.
    const query = {
      operationName: "Category",
      query: "query Category($order: String, $orderBy: String) { products(order: $order) { id } }",
      variables: { order: "desc", orderBy: "score", billingCountry: "FI" },
    };
    expect(excludedBy(gql(query))).toBeNull();
    expect(excludedBy(gql([query, query]))).toBeNull();
    // By GET with its document.
    expect(excludedBy(obs({ url: getGql(query) }))).toBeNull();
  });

  test("a mutation's variable names are read as before, and so is a GraphQL kind not told", () => {
    const vars = { variables: { order: "desc" } };
    expect(excludedBy(gql({ operationName: "Go", query: "mutation Go { x }", ...vars }))).toBe(
      "field",
    );
    expect(excludedBy(gql({ operationName: "Go", query: "subscription Go { x }", ...vars }))).toBe(
      "field",
    );
    // A posted persisted query names no type: it may be a mutation.
    const hashOnly = {
      operationName: "SortList",
      extensions: { persistedQuery: { version: 1, sha256Hash: "f".repeat(64) } },
      ...vars,
    };
    expect(excludedBy(gql(hashOnly))).toBe("field");
    // A batch with a read and a mutation: the mutation's names are read.
    const read = { operationName: "Category", query: "query Category { a }", ...vars };
    expect(
      excludedBy(gql([read, { operationName: "Go", query: "mutation Go { x }", ...vars }])),
    ).toBe("field");
    expect(excludedBy(gql([read, hashOnly]))).toBe("field");
    // A GET whose document holds a mutation is no read, though a server should refuse it.
    expect(excludedBy(obs({ url: getGql({ query: "mutation Go { x }", ...vars }) }))).toBe("field");
    expect(
      excludedBy(
        obs({
          url: getGql({
            operationName: "Other",
            query: "query A { a } mutation Go { x }",
            ...vars,
          }),
        }),
      ),
    ).toBe("field");
    // Two operations of the requested name: a server may run the mutation.
    expect(
      excludedBy(
        gql({
          operationName: "Sort",
          query: "query Sort { a } mutation Sort { b }",
          variables: { paymentId: "1" },
        }),
      ),
    ).toBe("field");
    // A repeated parameter of a GET: a server may take the other value.
    expect(
      excludedBy(
        obs({
          url:
            getGql({ query: "{ a }", variables: { paymentId: "1" } }) +
            "&query=" +
            encodeURIComponent("mutation M { b }"),
        }),
      ),
    ).toBe("field");
    // A read's operation name is still read.
    expect(
      excludedBy(
        obs({
          url: getGql({
            operationName: "OrderHistory",
            variables: { first: 10 },
            extensions: { persistedQuery: { version: 1, sha256Hash: "e".repeat(64) } },
          }),
        }),
      ),
    ).toBe("operation");
    // A GraphQL read's other top-level body names are still read.
    expect(excludedBy(gql({ query: "query A { a }", paymentId: "1" }))).toBe("field");
  });

  test("a word deeper in the body is not a top-level name", () => {
    expect(
      excludedBy(json("https://shop.example/api/basket", { item: { cardNumber: "x" } })),
    ).toBeNull();
  });

  test("every phrase of PAY_PHRASES in a path or a field name", () => {
    for (const phrase of PAY_PHRASES) {
      const words = phrase.split(" ");
      const path = "/api/" + words.join("-");
      const field =
        words[0] +
        words
          .slice(1)
          .map((w) => w[0]?.toUpperCase() + w.slice(1))
          .join("");
      expect(excludedBy(obs({ url: "https://shop.example" + encodeURI(path) })), phrase).toBe(
        "path",
      );
      expect(excludedBy(json("https://shop.example/api/x", { [field]: 1 })), phrase).toBe("field");
    }
  });

  test("the payment signal of the page", () => {
    expect(excludedBy(obs({ paymentSignal: true }))).toBe("signal");
  });

  test("never throws", async () => {
    await fc.assert(
      fc.property(fc.anything(), (a) => {
        expect(() => excludedBy(a as never)).not.toThrow();
        expect(() => excludedBy({ ...obs(), requestBody: a, url: a } as never)).not.toThrow();
      }),
    );
  });
});

// Behaviour 65, decision 43, RA18: `card` alone no longer leaves a read out, and a basket under
// `checkout` is recorded as a write.
describe("card and checkout in a path, read narrowly", () => {
  const at = (path: string, over: Partial<Observation> = {}) =>
    excludedBy(obs({ url: `https://shop.example${path}`, ...over }), SITE);

  test.each([
    "/api/v1/products/card",
    "/api/recipes/card",
    "/api/products/cards",
    "/api/gift_cards",
    "/api/cards/featured",
    "/api/account/card",
    "/api/cards/user",
    "/api/products/%63ard",
  ])("card alone in a GET's or a HEAD's path %s is recorded", (path) => {
    expect(at(path)).toBeNull();
    expect(at(path, { method: "HEAD" })).toBeNull();
  });

  test.each([
    "/api/credit-card",
    "/api/debitCards",
    "/api/bank/card",
    "/api/banking/cards",
    "/api/saved-cards",
    "/api/card/saved",
    "/api/cards/credit",
  ])("card beside credit, debit, bank or saved in a GET's path %s is left out", (path) => {
    expect(at(path)).toBe("path");
  });

  test.each([
    "/api/account/cards",
    "/api/accounts/7/cards",
    "/api/me/cards",
    "/api/my/cards",
    "/api/myCards",
    "/api/profile/x/y/cards",
    "/api/users/7/cards",
    "/api/customer/cards/1",
    "/api/members/cards",
    "/api/wallet/cards",
  ])("cards after an account's segment %s is left out", (path) => {
    expect(at(path)).toBe("path");
  });

  test.each(["POST", "PUT", "PATCH", "DELETE"])("card in a %s's path is left out", (method) => {
    expect(at("/api/products/card", { method })).toBe("path");
  });

  test("card in a host label, a field name or a GraphQL name is left out", () => {
    expect(at("/api/products", { url: "https://card.shop.example/api/products" })).toBe("path");
    expect(at("/api/products", { pageHost: "cards.shop.example" })).toBe("path");
    expect(
      excludedBy(json("https://shop.example/api/products/card", { cardId: "1" }), SITE),
    ).not.toBeNull();
    expect(excludedBy(json("https://shop.example/api/products", { cardId: "1" }), SITE)).toBe(
      "field",
    );
    const hash = encodeURIComponent(
      JSON.stringify({ persistedQuery: { sha256Hash: "a".repeat(64) } }),
    );
    expect(
      at(`/graphql?operationName=ProductCard&extensions=${hash}`, {
        url: `https://shop.example/graphql?operationName=ProductCard&extensions=${hash}`,
      }),
    ).toBe("operation");
  });

  test("card beside another word of behaviour 8 is left out", () => {
    expect(at("/api/orders/card")).toBe("path");
    expect(at("/api/card/pay")).toBe("path");
  });

  const basket = [
    "/checkout/cart/add",
    "/checkout/cart",
    "/checkout/cart/",
    "/checkout/carts/1",
    "/checkout/basket/items",
    "/checkout/sidebar/removeItem",
    "/checkout/minicart/update",
    "/shop/checkout/cart/add/uenc/aHR0cHM6Ly9zaG9w/product/78163/",
    "/checkout/cart-items/add",
  ];
  test.each(basket)("checkout right before a basket's segment %s is recorded", (path) => {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
      expect(at(path, { method }), method).toBeNull();
    }
  });

  test.each([
    "/checkout",
    "/checkout/start",
    "/api/checkout-cart",
    "/checkout/payment/cart",
    "/cart/checkout",
    "/checkout/cart/checkout",
    "/checkout/cart/order",
    "/checkout/cart/place-order",
    "/checkout/cart/pay",
    "/checkout/cart/buy-now",
    "/checkout/cart/card",
    "/checkout/cart/maksa",
    "/check-out/cart/add",
  ])("checkout anywhere else, or beside another word, %s is left out", (path) => {
    expect(at(path)).toBe("path");
    expect(at(path, { method: "POST" })).toBe("path");
  });

  test.each([
    "/checkout/cart.json",
    "/checkout/cart-17/items",
    "/check%6Fut/cart/add",
    "/checkout2/cart/add",
    "/checkout/v2/cart",
  ])("a basket whose segments would not stay literal in its template %s is left out", (path) => {
    expect(at(path)).toBe("path");
    expect(at(path, { method: "POST" })).toBe("path");
  });

  test("baskets at one place are never merged into a parameter", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const word of ["cart", "basket", "sidebar", "minicart"]) {
      shapes.observe(json(`https://shop.example/checkout/${word}/add`, { product: 1 }));
    }
    const ops = shapes.description(DAY).operations;
    expect(ops.map((op) => op.path)).toEqual([
      "/checkout/basket/add",
      "/checkout/cart/add",
      "/checkout/minicart/add",
      "/checkout/sidebar/add",
    ]);
    expect(ops.every((op) => !op.read && isCheckoutBasket(op.path))).toBe(true);
  });

  test("checkout in a host label is left out, a basket's path too", () => {
    expect(
      at("/checkout/cart/add", { url: "https://checkout.shop.example/checkout/cart/add" }),
    ).toBe("path");
    expect(at("/checkout/cart/add", { pageHost: "checkout.shop.example" })).toBe("path");
  });

  test("the index finds every basket that a recording reads as one", () => {
    for (const path of basket) {
      const shapes = new RecordingShapes({ site: SITE });
      shapes.observe(json(`https://shop.example${path}`, { product: 1 }));
      const [op] = shapes.description(DAY).operations;
      expect(op?.read, path).toBe(false);
      expect(isCheckoutBasket(op?.path ?? ""), `${path} as ${op?.path}`).toBe(true);
    }
    for (const path of ["/api/cart/add", "/checkout/start", "/cart/checkout"]) {
      expect(isCheckoutBasket(path), path).toBe(false);
    }
  });

  test("a basket under checkout is a write whatever its method", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(obs({ url: "https://shop.example/checkout/cart/items" }))).toBe("seen");
    expect(
      shapes.observe(json("https://shop.example/checkout/cart/add", { product: 1, qty: 2 })),
    ).toBe("seen");
    expect(shapes.observe(obs({ url: "https://shop.example/api/products/card" }))).toBe("seen");
    expect(shapes.excluded).toBe(0);
    const ops = shapes.description(DAY).operations;
    expect(ops.map((op) => [op.id, op.read, op.callable])).toEqual([
      ["get-api-products-card", true, true],
      ["get-checkout-cart-items", false, true],
      ["post-checkout-cart-add", false, true],
    ]);
  });
});

describe("RecordingShapes leaves no shape of an excluded request", () => {
  test("it is counted, and nothing of it is in the description", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(obs({ url: "https://shop.example/api/orders/77" }))).toBe("excluded");
    expect(
      shapes.observe(json("https://shop.example/api/basket", { cardHolder: "x", secretField: 1 })),
    ).toBe("excluded");
    expect(
      shapes.observe(obs({ paymentSignal: true, url: "https://shop.example/api/totals" })),
    ).toBe("excluded");
    expect(shapes.observe(obs())).toBe("seen");
    expect(shapes.excluded).toBe(3);
    expect(shapes.observed).toBe(4);
    expect(shapes.operations).toBe(1);
    const d = shapes.description(DAY);
    expect(d.excluded).toBe(3);
    const text = descriptionText(d);
    for (const word of ["order", "basket", "cardHolder", "secretField", "totals"]) {
      expect(text).not.toContain(word);
    }
  });

  test("an ignored request is not counted as excluded", () => {
    const shapes = new RecordingShapes({ site: SITE });
    expect(
      shapes.observe(obs({ url: "https://shop.example/checkout", replyContentType: "text/html" })),
    ).toBe("ignored");
    expect(shapes.excluded).toBe(0);
  });

  test("an excluded request merges into no operation", () => {
    const shapes = new RecordingShapes({ site: SITE });
    shapes.observe(obs({ url: "https://shop.example/api/items/1", replyBody: '{"a":1}' }));
    shapes.observe(
      obs({
        url: "https://shop.example/api/items/2",
        replyBody: '{"a":1,"b":2}',
        paymentSignal: true,
      }),
    );
    expect(shapes.description(DAY).operations[0]).toMatchObject({
      seen: 1,
      reply: { a: "number" },
    });
  });
});

describe("review findings", () => {
  const post = (url: string, contentType: string, body: string) =>
    obs({ method: "POST", url, requestContentType: contentType, requestBody: body });

  test("a JSON body sent with another type is read for names", () => {
    expect(
      excludedBy(
        post(
          "https://shop.example/api/submit",
          "text/plain;charset=UTF-8",
          '{"paymentMethod":"x"}',
        ),
      ),
    ).toBe("field");
    expect(
      excludedBy(
        post(
          "https://shop.example/graphql",
          "text/plain",
          '{"operationName":"PlaceOrder","query":"mutation PlaceOrder { a }"}',
        ),
      ),
    ).toBe("operation");
  });

  test("each request of a batch is read", () => {
    expect(
      excludedBy(
        post(
          "https://shop.example/graphql",
          "application/json",
          '[{"operationName":"PlaceOrder","query":"mutation PlaceOrder { a }"}]',
        ),
      ),
    ).toBe("operation");
  });

  test("an application/graphql body is read", () => {
    expect(
      excludedBy(
        post("https://shop.example/graphql", "application/graphql", "mutation PlaceOrder { a }"),
      ),
    ).toBe("operation");
  });

  test("a persisted query without a name is left out: its kind cannot be told", () => {
    expect(
      excludedBy(
        post(
          "https://shop.example/graphql",
          "application/json",
          JSON.stringify({ extensions: { persistedQuery: { sha256Hash: "c".repeat(64) } } }),
        ),
      ),
    ).toBe("operation");
  });

  test("an anonymous query whose document holds a literal is recorded, not excluded", () => {
    const o = post(
      "https://shop.example/graphql",
      "application/json",
      '{"query":"{ search(q: \\"oat\\") { a } }"}',
    );
    expect(excludedBy(o)).toBeNull();
    const shapes = new RecordingShapes({ site: SITE });
    expect(shapes.observe(o)).toBe("seen");
    expect(shapes.description(DAY).operations[0]).toMatchObject({
      kind: "rest",
      read: false,
      callable: false,
    });
  });

  test("a checkout path too long to record still reads as excluded", () => {
    expect(excludedBy(obs({ url: "https://shop.example/checkout/" + "a/".repeat(40) }))).toBe(
      "path",
    );
  });

  test("a path encoded twice", () => {
    expect(excludedBy(obs({ url: "https://shop.example/api/%2563heckout" }))).toBe("path");
  });
});
