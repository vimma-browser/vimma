// The shared mark helper (docs/specs/bookmark-folder-open.md decision 5): the side panel's and
// the bookmarks panel's `space` and `V` mark alike because both use it.
import { describe, test, expect } from "vitest";
import { inMarkRange, rangeBounds, toggleMark, withRangeMarked } from "../src/ui/sidepanel.ts";

const keys = ["a", "b", "c", "d", "e"];

describe("marks", () => {
  test("toggleMark adds a key, or takes it away", () => {
    expect(toggleMark([], "b")).toEqual(["b"]);
    expect(toggleMark(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleMark(["a"], "c")).toEqual(["a", "c"]);
  });

  test("a range runs from its anchor to the highlight, either way", () => {
    expect(rangeBounds(keys, "b", 3)).toEqual([1, 3]);
    expect(rangeBounds(keys, "d", 1)).toEqual([1, 3]);
    expect(rangeBounds(keys, "c", 2)).toEqual([2, 2]);
    expect(rangeBounds(keys, null, 2)).toBeNull();
    expect(rangeBounds(keys, "gone", 2)).toBeNull();
    expect(keys.map((_, i) => inMarkRange(keys, "d", 1, i))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
    expect(inMarkRange(keys, null, 1, 1)).toBe(false);
  });

  test("withRangeMarked adds the range's keys to the marks, skipping the ones refused", () => {
    expect(withRangeMarked(keys, ["e"], "b", 3)).toEqual(["e", "b", "c", "d"]);
    expect(withRangeMarked(keys, ["c"], "b", 3)).toEqual(["c", "b", "d"]);
    expect(withRangeMarked(keys, [], "b", 3, (i) => i === 2)).toEqual(["b", "d"]);
    expect(withRangeMarked(keys, ["a"], null, 3)).toEqual(["a"]);
  });
});
