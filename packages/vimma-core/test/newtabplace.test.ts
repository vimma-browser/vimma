import { describe, expect, test } from "vitest";
import {
  NEW_TAB_PLACE_DEFAULT,
  NEW_TAB_PLACE_VALUES,
  newTabIndex,
} from "../src/workspaces/tabs.ts";

// docs/specs/new-tab-place.md: the index in the window's tabs a new tab without a place of its
// own takes, from the current tab's span (its split's tabs when it has one).
describe("newTabIndex", () => {
  test('the values, "end" first and the default', () => {
    expect(NEW_TAB_PLACE_VALUES).toEqual(["end", "after", "before"]);
    expect(NEW_TAB_PLACE_DEFAULT).toBe("end");
  });

  test('"end" leaves the place to Firefox (behaviour 2)', () => {
    expect(newTabIndex("end", { first: 2, last: 2 })).toBeNull();
  });

  test('"after" is right after the current tab, "before" its own index (behaviour 3)', () => {
    expect(newTabIndex("after", { first: 2, last: 2 })).toBe(3);
    expect(newTabIndex("before", { first: 2, last: 2 })).toBe(2);
  });

  test("a split counts as one span: after its last tab, before its first (behaviour 6)", () => {
    expect(newTabIndex("after", { first: 1, last: 3 })).toBe(4);
    expect(newTabIndex("before", { first: 1, last: 3 })).toBe(1);
  });

  test("no current tab: Firefox's place", () => {
    expect(newTabIndex("after", null)).toBeNull();
    expect(newTabIndex("before", null)).toBeNull();
  });
});
