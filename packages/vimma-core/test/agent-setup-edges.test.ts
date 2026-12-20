// docs/specs/agent-chat-v2.md Behaviours 26 and 27, V17: the price answer's separators and
// limits, and the note of a hosted provider with only one of its prices.
import { describe, expect, test } from "vitest";
import { MAX_PRICE } from "../src/agent/agent-providers.ts";
import { noPricesNote, parsePrices } from "../src/agent/agent-setup.ts";

describe("parsePrices at its edges", () => {
  test("several spaces between the prices are one separator", () => {
    expect(parsePrices("3  15")).toEqual({ prices: { priceIn: 3, priceOut: 15 } });
    expect(parsePrices("3 \t 15")).toEqual({ prices: { priceIn: 3, priceOut: 15 } });
  });

  test("an input price over the limit is refused, whatever the output price", () => {
    expect(parsePrices(`${MAX_PRICE} 15`)).toEqual({
      prices: { priceIn: MAX_PRICE, priceOut: 15 },
    });
    expect(parsePrices(`${MAX_PRICE + 1} 15`)).toEqual({
      error: `a price is at most ${MAX_PRICE} per million tokens`,
    });
  });
});

describe("noPricesNote with one price", () => {
  const hosted = { kind: "anthropic", endpoint: "https://api.anthropic.com" };
  test("an input price alone still leaves max_cost off", () => {
    expect(noPricesNote({ ...hosted, priceIn: 3 })).toBe("no prices: max_cost off");
  });
  test("an output price alone still leaves max_cost off", () => {
    expect(noPricesNote({ ...hosted, priceOut: 15 })).toBe("no prices: max_cost off");
  });
});
