// Order, checkout and payment requests are never recorded (docs/specs/recorded-apis.md behaviour
// 8, decision 6, RA7): by the words of the path, of a GraphQL operation and of the body's
// top-level names, by PAY_PHRASES, and by the page's payment signal. Such a request leaves no
// shape, only its count.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { PAY_PHRASES } from "../src/agent/agent-checkpoint.mjs";
import { EXCLUDE_WORDS, RecordingShapes, excludedBy } from "../src/api/recorded-shape.mjs";
import type { Observation } from "../src/api/recorded-shape.mjs";
import { descriptionText } from "../src/api/recorded-description.mjs";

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
    "/api/gift_cards",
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
        gql({ operationName: "Go", query: "query Go { x }", variables: { billingId: "1" } }),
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

  test("never throws", () => {
    fc.assert(
      fc.property(fc.anything(), (a) => {
        expect(() => excludedBy(a as never)).not.toThrow();
        expect(() => excludedBy({ ...obs(), requestBody: a, url: a } as never)).not.toThrow();
      }),
    );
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

  test("many field names are checked quickly", () => {
    const body = "{" + Array.from({ length: 20000 }, (_, i) => `"f${i}x":1`).join(",") + "}";
    const t = Date.now();
    excludedBy(post("https://shop.example/api/x", "application/json", body));
    expect(Date.now() - t).toBeLessThan(500);
  });
});
