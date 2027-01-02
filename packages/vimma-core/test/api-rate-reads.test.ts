// The loop breaker's record of a read (docs/specs/agent-apis.md behaviour 49): two hashes of the
// read, so that two reads refused as the same must match in both. Each pair below was found by a
// search for two reads of the same length that one of the two hashes gives the same value; the
// other hash tells them apart.
import { describe, expect, test } from "vitest";
import { ApiRates } from "../src/api/api-rate.ts";

const GH = { name: "github", origin: "https://api.github.com" };

/** Three sends of `first`, then whether `second` is refused as the fourth of the same read. */
function refusedAfter(first: string, second: string) {
  const r = new ApiRates();
  for (const at of [1, 2, 3]) expect("release" in r.sameRead(1, GH, first, at)).toBe(true);
  return !("release" in r.sameRead(1, GH, second, 4));
}

describe("a read's record", () => {
  test("two reads alike in the second hash differ in the first", () => {
    expect(refusedAfter("\0vj19a", "\0vj19a")).toBe(true);
    expect(refusedAfter("\0vj19a", "\0b8x5b")).toBe(false);
  });

  test("two reads alike in the first hash differ in the second", () => {
    expect(refusedAfter("\0xwlfa", "\0xwlfa")).toBe(true);
    expect(refusedAfter("\0xwlfa", "\u00000qdha")).toBe(false);
  });
});
