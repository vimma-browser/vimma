// What a recording keeps out of its values and which reads a call refuses (docs/specs/
// recorded-apis.md behaviours 23, 57, 63 and 65, decisions 59 and 61): a value the site handed
// out is never kept as the page's own, the bounds of what the recorder remembers, and the paths
// a read built from the agent's arguments may not reach.
import { describe, expect, test } from "vitest";
import { RecordingShapes, readPathRefusal } from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";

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
});
