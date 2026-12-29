import { describe, expect, it } from "vitest";
import { schedule } from "../order.ts";

describe("the order of launches", () => {
  it("pairs_alternate_which_side_starts", () => {
    const slots = schedule(["warm"], 4);
    expect(slots.map((s) => [s.pair, s.first])).toEqual([
      [0, "head"],
      [1, "base"],
      [2, "head"],
      [3, "base"],
    ]);
  });

  it("cases_rotate_within_a_round", () => {
    const slots = schedule(["a", "b", "c"], 3);
    // one pair of each case a round, then the next round
    expect(slots.map((s) => `${s.pair}${s.case}`)).toEqual([
      "0a",
      "0b",
      "0c",
      "1b",
      "1c",
      "1a",
      "2c",
      "2a",
      "2b",
    ]);
  });

  it("every case gets every pair once", () => {
    const slots = schedule(["a", "b"], 5);
    for (const c of ["a", "b"]) {
      expect(slots.filter((s) => s.case === c).map((s) => s.pair)).toEqual([0, 1, 2, 3, 4]);
    }
  });

  it("refuses no pairs and no cases", () => {
    expect(() => schedule(["warm"], 0)).toThrow(/pairs/);
    expect(() => schedule([], 1)).toThrow(/case/);
  });
});
