import { describe, test, expect } from "vitest";
import { describeAction, notImplementedText } from "../src/keys/actions.ts";
import { alternateTabIndex, tabIds, tabMoveTarget, tabTarget } from "../src/workspaces/tabs.ts";

// Spec: docs/specs/m2-tab-keys.md

describe("tabTarget", () => {
  test("tab.next and tab.previous wrap around the visible tabs, as Herdr does", () => {
    expect(tabTarget({ id: "tab.next" }, 0, 3)).toBe(1);
    expect(tabTarget({ id: "tab.next" }, 2, 3)).toBe(0);
    expect(tabTarget({ id: "tab.previous" }, 1, 3)).toBe(0);
    expect(tabTarget({ id: "tab.previous" }, 0, 3)).toBe(2);
  });

  test("a single tab is its own next and previous", () => {
    expect(tabTarget({ id: "tab.next" }, 0, 1)).toBe(0);
    expect(tabTarget({ id: "tab.previous" }, 0, 1)).toBe(0);
  });

  test("tab.goto N selects the Nth tab (1-based)", () => {
    expect(tabTarget({ id: "tab.goto", arg: 1 }, 2, 3)).toBe(0);
    expect(tabTarget({ id: "tab.goto", arg: 3 }, 0, 3)).toBe(2);
  });

  test("tab.goto past the last tab is a no-op (Herdr: tabs.get(index)?)", () => {
    expect(tabTarget({ id: "tab.goto", arg: 4 }, 0, 3)).toBeNull();
    expect(tabTarget({ id: "tab.goto", arg: 9 }, 0, 1)).toBeNull();
  });

  test("a count on tab.next goes to tab N, as Vim's Ngt", () => {
    expect(tabTarget({ id: "tab.next", count: 2 }, 0, 3)).toBe(1);
    expect(tabTarget({ id: "tab.next", count: 5 }, 0, 3)).toBeNull();
  });

  test("a count on tab.previous goes back N tabs, wrapping, as Vim's NgT", () => {
    expect(tabTarget({ id: "tab.previous", count: 2 }, 0, 3)).toBe(1);
    expect(tabTarget({ id: "tab.previous", count: 4 }, 2, 3)).toBe(1);
  });

  test("no tabs, an unknown current tab or another action: null", () => {
    expect(tabTarget({ id: "tab.next" }, 0, 0)).toBeNull();
    expect(tabTarget({ id: "tab.next" }, -1, 3)).toBeNull();
    expect(tabTarget({ id: "tab.goto" }, 0, 3)).toBeNull();
    expect(tabTarget({ id: "tab.close" }, 0, 3)).toBeNull();
  });
});

// Issue #2615: ctrl+b ; goes back to the tab used before this one, as tmux's last-window and
// Vim's alternate buffer do.
describe("alternateTabIndex", () => {
  const tab = (selected: boolean, used: number | undefined, seen = 0) => ({ selected, used, seen });

  test("the other tab selected most recently, wherever it sits in the strip", () => {
    expect(alternateTabIndex([tab(false, 3), tab(false, 7), tab(true, 9), tab(false, 5)])).toBe(1);
  });

  test("again from there comes back: the tab left is the latest", () => {
    expect(alternateTabIndex([tab(false, 3), tab(true, 10), tab(false, 11)])).toBe(2);
  });

  test("a tab never selected since start ranks below every selected one, newest seen first", () => {
    // A link opened in the background has not been used yet.
    expect(alternateTabIndex([tab(false, undefined, 900), tab(false, 2), tab(true, 4)])).toBe(1);
    expect(
      alternateTabIndex([tab(false, undefined, 5), tab(true, 4), tab(false, undefined, 8)]),
    ).toBe(2);
  });

  test("no other tab, or no selected tab among them: null", () => {
    expect(alternateTabIndex([tab(true, 1)])).toBeNull();
    expect(alternateTabIndex([])).toBeNull();
    expect(alternateTabIndex([tab(false, 1), tab(false, 2)])).toBeNull();
  });
});

// Issue #2356: `:tabmove`. The moving tab, or its split, spans first..last of the tabs.
describe("tabMoveTarget", () => {
  test("tab N goes before tab N when it lies left, after it when it lies right", () => {
    expect(tabMoveTarget({ to: 1 }, 2, 2, 5)).toEqual({ index: 0, after: false });
    expect(tabMoveTarget({ to: 4 }, 1, 1, 5)).toEqual({ index: 3, after: true });
  });

  test("0 is the first tab, a number past the last the last, $ the last", () => {
    expect(tabMoveTarget({ to: 0 }, 2, 2, 5)).toEqual({ index: 0, after: false });
    expect(tabMoveTarget({ to: 9 }, 2, 2, 5)).toEqual({ index: 4, after: true });
    expect(tabMoveTarget({ last: true }, 0, 0, 5)).toEqual({ index: 4, after: true });
  });

  test("+N and -N count from the block's far edge, and stop at the ends", () => {
    expect(tabMoveTarget({ by: 1 }, 1, 2, 5)).toEqual({ index: 3, after: true });
    expect(tabMoveTarget({ by: -1 }, 1, 2, 5)).toEqual({ index: 0, after: false });
    expect(tabMoveTarget({ by: 7 }, 1, 1, 5)).toEqual({ index: 4, after: true });
    expect(tabMoveTarget({ by: -7 }, 3, 3, 5)).toEqual({ index: 0, after: false });
  });

  test("a target inside the block, or no tabs, moves nothing", () => {
    expect(tabMoveTarget({ to: 3 }, 2, 2, 5)).toBeNull();
    expect(tabMoveTarget({ to: 3 }, 1, 2, 5)).toBeNull();
    expect(tabMoveTarget({ last: true }, 3, 4, 5)).toBeNull();
    expect(tabMoveTarget({ by: 1 }, 4, 4, 5)).toBeNull();
    expect(tabMoveTarget({ by: 0 }, 2, 2, 5)).toBeNull();
    expect(tabMoveTarget({ to: 1 }, 0, 0, 0)).toBeNull();
  });
});

describe("describeAction", () => {
  test("is the description of the action with that id and arg", () => {
    expect(describeAction({ id: "pane.split_vertical" })).toBe("Split right");
    expect(describeAction({ id: "tab.goto", arg: 3 })).toBe("Jump to tab 3 in this workspace");
  });

  test("falls back to the id for an id it does not know", () => {
    expect(describeAction({ id: "nope.nothing" })).toBe("nope.nothing");
  });

  test("notImplementedText names the action", () => {
    expect(notImplementedText({ id: "pane.zoom" })).toBe("Zoom pane: not implemented yet");
  });
});

// docs/specs/firefox-keys.md: alt+9, Firefox's last tab, counts the workspace's visible tabs.
describe("tab.goto_last", () => {
  test.each([
    [0, 5, 4],
    [4, 5, 4],
    [0, 1, 0],
  ])("from tab %i of %i goes to %i", (current, length, want) => {
    expect(tabTarget({ id: "tab.goto_last" }, current, length)).toBe(want);
  });

  test("no tabs: nothing", () => {
    expect(tabTarget({ id: "tab.goto_last" }, 0, 0)).toBeNull();
  });
});

// A window without workspaces (private, a popup, or any with containers off) keys the picker's
// tabs by panel; an unloaded tab has none (#958).
describe("tabIds", () => {
  test("a loaded tab's id is its panel", () => {
    const ids = tabIds();
    expect(ids.idOf({ linkedPanel: "panel-1-2" })).toBe("panel-1-2");
  });

  test("unloaded tabs get ids of their own, the same on every call", () => {
    const ids = tabIds();
    const a = { linkedPanel: null };
    const b = { linkedPanel: null };
    expect(ids.idOf(a)).not.toBe(ids.idOf(b));
    expect(ids.idOf(a)).toBe(ids.idOf(a));
    expect(typeof ids.idOf(a)).toBe("string");
  });

  test("find takes a tab's panel, or the id it had while unloaded", () => {
    const ids = tabIds();
    const loaded = { linkedPanel: "panel-1-2" };
    const lazy: { linkedPanel: string | null } = { linkedPanel: null };
    const other = { linkedPanel: null };
    const tabs = [loaded, other, lazy];
    tabs.forEach((t) => ids.idOf(t));
    const lazyId = ids.idOf(lazy);
    expect(ids.find(tabs, "panel-1-2")).toBe(loaded);
    expect(ids.find(tabs, lazyId)).toBe(lazy);
    // Selecting the tab loads it: the row listed before still finds it.
    lazy.linkedPanel = "panel-1-9";
    expect(ids.find(tabs, lazyId)).toBe(lazy);
    expect(ids.find(tabs, "panel-1-9")).toBe(lazy);
    expect(ids.find(tabs, "panel-9-9")).toBeUndefined();
  });
});

describe("tabIds: a missing id", () => {
  // Ids are strings and never empty (a panel id, or `lazy-<n>`): a null, undefined or empty id
  // names no tab, not the first unloaded tab (whose panel is null) nor the first tab never listed
  // (whose unloaded id is undefined).
  test.each([null, undefined, ""])("find(tabs, %j) is no tab", (id) => {
    const ids = tabIds();
    const loaded = { linkedPanel: "panel-1-2" };
    const listed = { linkedPanel: null };
    const neverListed = { linkedPanel: null };
    ids.idOf(listed);
    const tabs = [loaded, listed, neverListed];
    expect(ids.find(tabs, id as unknown as string)).toBeUndefined();
  });
});

// Tab search lists several windows' tabs together and keys its rows by tab id: one instance
// serves every window, so an unloaded tab's id never repeats in another window, and each window's
// lookup finds only its own tabs.
describe("tabIds across windows", () => {
  test("unloaded tabs in two windows get ids no other tab has", () => {
    const ids = tabIds();
    const first = [{ linkedPanel: "panel-1-1" }, { linkedPanel: null }, { linkedPanel: null }];
    const second = [{ linkedPanel: "panel-2-1" }, { linkedPanel: null }, { linkedPanel: null }];
    const listed = [...first, ...second].map((t) => ids.idOf(t));
    expect(new Set(listed).size).toBe(listed.length);
  });

  test("a window's lookup never finds another window's tab by its id", () => {
    const ids = tabIds();
    const a = { linkedPanel: null };
    const b = { linkedPanel: null };
    const aId = ids.idOf(a);
    const bId = ids.idOf(b);
    expect(ids.find([a], bId)).toBeUndefined();
    expect(ids.find([b], aId)).toBeUndefined();
    expect(ids.find([b], bId)).toBe(b);
  });
});

// #1119: mutants the tests above let through.
describe("tabTarget: edges", () => {
  test("a current index at or past the last tab is unknown: null", () => {
    expect(tabTarget({ id: "tab.next" }, 3, 3)).toBeNull();
    expect(tabTarget({ id: "tab.previous" }, 3, 3)).toBeNull();
    expect(tabTarget({ id: "tab.goto_last" }, 4, 3)).toBeNull();
  });

  test("tab 0 or a negative tab number names no tab", () => {
    expect(tabTarget({ id: "tab.goto", arg: 0 }, 1, 3)).toBeNull();
    expect(tabTarget({ id: "tab.goto", arg: -1 }, 1, 3)).toBeNull();
    expect(tabTarget({ id: "tab.next", count: 0 }, 1, 3)).toBeNull();
  });
});

describe("tabIds: the ids it makes", () => {
  test("unloaded tabs are numbered from 1 after the lazy- prefix, apart from panel ids", () => {
    const ids = tabIds();
    expect(ids.idOf({ linkedPanel: null })).toBe("lazy-1");
    expect(ids.idOf({ linkedPanel: null })).toBe("lazy-2");
  });

  test("a prefix of its own replaces lazy-", () => {
    const ids = tabIds("tabsearch-");
    expect(ids.idOf({ linkedPanel: null })).toBe("tabsearch-1");
  });
});
