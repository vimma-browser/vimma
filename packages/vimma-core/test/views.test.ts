import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import {
  VIEW_ACTIONS,
  hasViewKey,
  viewOfTab,
  viewStatus,
  viewsOf,
  viewTarget,
} from "../src/workspaces/views.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { tabTarget } from "../src/workspaces/tabs.ts";
import { ACTIONS } from "../src/keys/actions.ts";
import { DEFAULT_CONFIG, defaultKeys } from "../src/config/defaults.ts";

// Spec: docs/specs/next-view.md

// The spec's example: p1 and p2 alone, then the split p3 | p4.
const EXAMPLE = [null, null, 1, 1];

describe("viewsOf", () => {
  test("viewsOf gives one view per lone tab and one per split, in tab order", () => {
    expect(viewsOf(EXAMPLE)).toEqual([
      { split: null, tabs: [0] },
      { split: null, tabs: [1] },
      { split: 1, tabs: [2, 3] },
    ]);
    expect(viewsOf([2, 2, null, 1, 1, 1, null])).toEqual([
      { split: 2, tabs: [0, 1] },
      { split: null, tabs: [2] },
      { split: 1, tabs: [3, 4, 5] },
      { split: null, tabs: [6] },
    ]);
    expect(viewsOf([])).toEqual([]);
  });

  test("viewsOf places a split at its first tab", () => {
    // Not expected from the tab strip, where a split's tabs are one run; a view still stands at
    // its first tab and holds all of them.
    expect(viewsOf([1, null, 1])).toEqual([
      { split: 1, tabs: [0, 2] },
      { split: null, tabs: [1] },
    ]);
  });

  test("viewOfTab finds the view a tab is in, or -1", () => {
    const views = viewsOf(EXAMPLE);
    expect(viewOfTab(views, 0)).toBe(0);
    expect(viewOfTab(views, 3)).toBe(2);
    expect(viewOfTab(views, 2)).toBe(2);
    expect(viewOfTab(views, 4)).toBe(-1);
    expect(viewOfTab(views, -1)).toBe(-1);
  });
});

describe("viewTarget", () => {
  test("viewTarget steps forward and back and wraps", () => {
    expect(viewTarget({ id: "tab.next_view" }, 0, 3)).toBe(1);
    expect(viewTarget({ id: "tab.next_view" }, 2, 3)).toBe(0);
    expect(viewTarget({ id: "tab.previous_view" }, 1, 3)).toBe(0);
    expect(viewTarget({ id: "tab.previous_view" }, 0, 3)).toBe(2);
  });

  test("viewTarget with one view returns null", () => {
    expect(viewTarget({ id: "tab.next_view" }, 0, 1)).toBeNull();
    expect(viewTarget({ id: "tab.previous_view" }, 0, 1)).toBeNull();
    expect(viewTarget({ id: "tab.goto_view", arg: 1 }, 0, 1)).toBeNull();
  });

  test("a count before next is a view number, and past the last is null", () => {
    expect(viewTarget({ id: "tab.next_view", count: 3 }, 0, 3)).toBe(2);
    expect(viewTarget({ id: "tab.next_view", count: 1 }, 2, 3)).toBe(0);
    expect(viewTarget({ id: "tab.next_view", count: 4 }, 0, 3)).toBeNull();
    // Already on view 3: nothing to do.
    expect(viewTarget({ id: "tab.next_view", count: 3 }, 2, 3)).toBeNull();
  });

  test("a count before previous steps back and wraps", () => {
    expect(viewTarget({ id: "tab.previous_view", count: 2 }, 2, 3)).toBe(0);
    expect(viewTarget({ id: "tab.previous_view", count: 2 }, 0, 3)).toBe(1);
    expect(viewTarget({ id: "tab.previous_view", count: 4 }, 0, 3)).toBe(2);
  });

  test("goto_view N is view N, or null past the last", () => {
    expect(viewTarget({ id: "tab.goto_view", arg: 3 }, 0, 3)).toBe(2);
    expect(viewTarget({ id: "tab.goto_view", arg: 1 }, 2, 3)).toBe(0);
    expect(viewTarget({ id: "tab.goto_view", arg: 4 }, 0, 3)).toBeNull();
  });

  test("a view number reaches its view from a tab outside the views", () => {
    expect(viewTarget({ id: "tab.goto_view", arg: 1 }, -1, 3)).toBe(0);
    expect(viewTarget({ id: "tab.next_view", count: 2 }, -1, 3)).toBe(1);
    expect(viewTarget({ id: "tab.next_view" }, -1, 3)).toBeNull();
    expect(viewTarget({ id: "tab.previous_view" }, -1, 3)).toBeNull();
    // A count before previous steps back, which needs a view to step from.
    expect(viewTarget({ id: "tab.previous_view", count: 2 }, -1, 3)).toBeNull();
  });

  test("an action that is not a view action has no target", () => {
    expect(viewTarget({ id: "tab.next" }, 0, 3)).toBeNull();
  });

  test("without a split the view target is the tab target", async () => {
    const pair = fc.constantFrom(
      ["tab.next_view", "tab.next"],
      ["tab.previous_view", "tab.previous"],
      ["tab.goto_view", "tab.goto"],
    );
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.nat(11),
        pair,
        fc.option(fc.integer({ min: 1, max: 14 }), { nil: undefined }),
        (length, at, [view, tab], n) => {
          const current = at % length;
          const views = viewsOf(Array.from({ length }, () => null));
          const v = viewOfTab(views, current);
          const extra = view === "tab.goto_view" ? { arg: n ?? 1 } : { count: n };
          const got = viewTarget({ id: view, ...extra }, v, views.length);
          const want = tabTarget({ id: tab, ...extra }, current, length);
          // The host selects nothing for the tab already selected; the view target says so.
          expect(got).toBe(want === current ? null : want);
        },
      ),
    );
  });
});

describe("the view actions", () => {
  test("next_view, previous_view and select_view_N are tab actions after select_tab_9", () => {
    const names = ACTIONS.filter((a) => a.group === "Tabs").map((a) => a.name);
    const after = names.slice(
      names.indexOf("select_tab_9") + 1,
      names.indexOf("select_tab_9") + 12,
    );
    expect(after).toEqual([
      "next_view",
      "previous_view",
      ...Array.from({ length: 9 }, (_, i) => `select_view_${i + 1}`),
    ]);
    const byName = new Map(ACTIONS.map((a) => [a.name, a]));
    expect(byName.get("next_view")?.id).toBe("tab.next_view");
    expect(byName.get("previous_view")?.id).toBe("tab.previous_view");
    expect(byName.get("select_view_4")).toMatchObject({ id: "tab.goto_view", arg: 4 });
  });

  test("the view actions' default keys are the prefix's n, p and digits (decision 11)", () => {
    for (const keys of [defaultKeys(), defaultKeys({ mac: true })]) {
      expect(keys.next_view).toEqual(["prefix+n"]);
      expect(keys.previous_view).toEqual(["prefix+p"]);
      expect(keys.select_view_1).toEqual(["prefix+1"]);
      expect(keys.select_view_9).toEqual(["prefix+9"]);
    }
    // gt and gT stay on tabs (decision 13).
    const normal = Object.values(DEFAULT_CONFIG.modal?.normal ?? {});
    expect(normal.filter((id) => String(id).endsWith("_view"))).toEqual([]);
  });
});

// Behaviour 10 and decision 14: `view 3/4` only while the workspace has a split and a key is bound
// to a view action.
describe("the status bar's view", () => {
  test("viewStatus gives the view on screen and how many there are", () => {
    expect(viewStatus(EXAMPLE, 0)).toEqual({ index: 1, count: 3 });
    expect(viewStatus(EXAMPLE, 1)).toEqual({ index: 2, count: 3 });
    // Either pane of the split is the split's view.
    expect(viewStatus(EXAMPLE, 2)).toEqual({ index: 3, count: 3 });
    expect(viewStatus(EXAMPLE, 3)).toEqual({ index: 3, count: 3 });
    expect(viewStatus([2, 2, null, 1, 1, null], 4)).toEqual({ index: 3, count: 4 });
  });

  test("no view without a split", () => {
    expect(viewStatus([null, null, null], 1)).toBeNull();
    expect(viewStatus([], 0)).toBeNull();
    // A selected tab outside the list has no view to show.
    expect(viewStatus(EXAMPLE, -1)).toBeNull();
  });

  test("the view actions are next_view, previous_view and select_view_1 to 9", () => {
    expect(VIEW_ACTIONS).toEqual([
      "next_view",
      "previous_view",
      ...Array.from({ length: 9 }, (_, i) => `select_view_${i + 1}`),
    ]);
    const names = new Set(ACTIONS.map((a) => a.name));
    for (const name of VIEW_ACTIONS) expect(names.has(name), name).toBe(true);
  });

  test("hasViewKey: the defaults bind them, and any one bound key counts", () => {
    expect(hasViewKey(compileKeymap().keysFor)).toBe(true);
    const none = Object.fromEntries(VIEW_ACTIONS.map((name) => [name, []]));
    expect(hasViewKey(compileKeymap({ keys: none }).keysFor)).toBe(false);
    const one = { ...none, select_view_4: ["alt+shift+4"] };
    expect(hasViewKey(compileKeymap({ keys: one }).keysFor)).toBe(true);
    // A normal-mode binding counts as one under [keys] does.
    const gt = compileKeymap({ keys: none, modal: { normal: { gt: "tab.next_view" } } });
    expect(hasViewKey(gt.keysFor)).toBe(true);
  });
});
