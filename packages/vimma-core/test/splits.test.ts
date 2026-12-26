// docs/specs/multiple-splits.md: several splits per workspace, one shown at a time.
import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import {
  closePane,
  createPanes,
  createRow,
  hideView,
  leaves,
  paneOfTab,
  pickTab,
  showView,
  split,
} from "../src/panes/panes.ts";
import {
  MAX_SPLITS_DEFAULT,
  NO_SPLITS_TO_PICK,
  MAX_SPLITS_LIMIT,
  SplitsError,
  createSplits,
  endSplit,
  addSplit,
  newSplit,
  removeSplitTab,
  selectSplitTab,
  showSplit,
  shownSplit,
  splitLabel,
  splitFocusTab,
  splitOfTab,
  splitLimitRefusal,
  splitPickerItems,
  splitsFromPanes,
  stepSplit,
  updateSplit,
} from "../src/panes/splits.ts";

import type { Splits } from "../src/panes/splits.ts";

const numbers = (s: Splits) => s.splits.map((x) => x.number);
const tabsOf = (s: Splits, n: number) =>
  leaves(s.splits.find((x) => x.number === n) as any).map((l) => l.tab);

/** Splits made one after the other from the side panel's marks. */
function made(groups: string[][], options: { max?: number } = {}) {
  let s = createSplits();
  for (const tabs of groups) {
    const r = newSplit(s, tabs, options);
    expect(r.refusal).toBeNull();
    s = r.splits;
  }
  return s;
}

function expectSplitsError(fn: () => unknown, code: string) {
  let err;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(SplitsError);
  expect((err as SplitsError).code).toBe(code);
}

describe("numbers (decision 8)", () => {
  test("defaults: nine splits at most, labels S1 to S9", () => {
    expect(MAX_SPLITS_DEFAULT).toBe(9);
    expect(MAX_SPLITS_LIMIT).toBe(9);
    expect(createSplits()).toEqual({ splits: [], shown: null, last: null });
    expect(splitLabel(2)).toBe("S2");
  });

  test("a new split takes the lowest free number and is shown at once", () => {
    const s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(numbers(s)).toEqual([1, 2]);
    expect(s.shown).toBe(2);
    expect(s.last).toBe(2);
    expect(shownSplit(s)?.number).toBe(2);
  });

  test("a split ending frees its number, and the next new split takes it", () => {
    let s = made([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
    ]);
    s = endSplit(s, 2);
    expect(numbers(s)).toEqual([1, 3]);
    s = (newSplit(s, ["g", "h"]) as any).splits;
    expect(numbers(s)).toEqual([1, 2, 3]);
    expect(s.shown).toBe(2);
    expect(tabsOf(s, 2)).toEqual(["g", "h"]);
  });

  test("numbers are kept while a split exists: ending split 1 does not renumber the others", () => {
    const s = endSplit(
      made([
        ["a", "b"],
        ["c", "d"],
      ]),
      1,
    );
    expect(numbers(s)).toEqual([2]);
    expect(s.shown).toBe(2);
  });

  test("ending the shown split leaves none shown; ending the last-shown forgets it", () => {
    const s = endSplit(
      made([
        ["a", "b"],
        ["c", "d"],
      ]),
      2,
    );
    expect(s.shown).toBeNull();
    expect(s.last).toBeNull();
    expectSplitsError(() => endSplit(s, 2), "unknown-split");
  });

  test("the result is frozen, and the input is not changed", () => {
    const before = made([["a", "b"]]);
    const after = (newSplit(before, ["c", "d"]) as any).splits;
    expect(Object.isFrozen(after)).toBe(true);
    expect(Object.isFrozen(after.splits)).toBe(true);
    expect(numbers(before)).toEqual([1]);
  });
});

describe("selecting a tab (behaviour 2)", () => {
  test("a tab of split 1 shows split 1, focuses its pane and hides split 2", () => {
    const s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    const r = selectSplitTab(s, "a");
    expect(r.change).toBe("show");
    expect(r.splits.shown).toBe(1);
    expect(r.splits.last).toBe(1);
    const one = shownSplit(r.splits) as any;
    expect(one.focus).toBe(paneOfTab(one, "a"));
  });

  test("a tab of the shown split focuses its pane; its focused tab changes nothing", () => {
    const s = made([["a", "b"]]);
    const focused = shownSplit(s) as any;
    const other = leaves(focused).find((l) => l.pane !== focused.focus)?.tab ?? "";
    const r = selectSplitTab(s, other);
    expect(r.change).toBe("focus");
    expect(shownSplit(r.splits)?.focus).toBe(paneOfTab(focused, other));
    const again = selectSplitTab(r.splits, other);
    expect(again.change).toBe("none");
    expect(again.splits).toBe(r.splits);
  });

  test("a tab in no split hides every split and keeps the shown one as the last", () => {
    const s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    const r = selectSplitTab(s, "z");
    expect(r.change).toBe("hide");
    expect(r.splits.shown).toBeNull();
    expect(r.splits.last).toBe(2);
    expect(selectSplitTab(r.splits, "y")).toEqual({ splits: r.splits, change: "none" });
  });

  test('a new tab with new_tab "pane" takes the focused pane\'s place in the shown split', () => {
    const s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    const before = shownSplit(s) as any;
    const r = selectSplitTab(s, "n", { opened: true, newTab: "pane" });
    expect(r.change).toBe("replace");
    expect(r.splits.shown).toBe(2);
    expect(r.splits.last).toBe(2);
    const replaced = leaves(before).find((l) => l.pane === before.focus)?.tab;
    expect(tabsOf(r.splits, 2)).toEqual(tabsOf(s, 2).map((t) => (t === replaced ? "n" : t)));
    expect(shownSplit(r.splits)?.focus).toBe(before.focus);
    expect(tabsOf(r.splits, 1)).toEqual(["a", "b"]);
    expect(splitOfTab(r.splits, replaced as string)).toBeUndefined();
  });

  test('a new tab with new_tab "alone" (the default) shows beside the split, hidden', () => {
    const s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    for (const options of [{ opened: true }, { opened: true, newTab: "alone" as const }]) {
      const r = selectSplitTab(s, "n", options);
      expect(r.change).toBe("beside");
      expect(r.splits.shown).toBeNull();
      expect(r.splits.last).toBe(2);
      expect(r.splits.splits).toEqual(s.splits);
    }
  });

  test("a new tab that cannot join (pinned, of another workspace) hides the split", () => {
    const s = made([["a", "b"]]);
    for (const newTab of ["alone", "pane"] as const) {
      const r = selectSplitTab(s, "n", { opened: true, canJoin: false, newTab });
      expect(r.change).toBe("hide");
      expect(r.splits.shown).toBeNull();
      expect(r.splits.last).toBe(1);
    }
  });

  test("a new tab while no split shows changes nothing, whatever new_tab says", () => {
    const s = selectSplitTab(made([["a", "b"]]), "z").splits;
    for (const newTab of ["alone", "pane"] as const) {
      const r = selectSplitTab(s, "n", { opened: true, newTab });
      expect(r).toEqual({ splits: s, change: "none" });
      expect(r.splits).toBe(s);
    }
  });

  test("a tab of a split is shown or focused whether it is new or not", () => {
    const s = selectSplitTab(made([["a", "b"]]), "z").splits;
    const r = selectSplitTab(s, "a", { opened: true, newTab: "pane" });
    expect(r.change).toBe("show");
    expect(tabsOf(r.splits, 1)).toEqual(["a", "b"]);
  });

  test("property: on the split shown last it decides as pickTab does on that view", async () => {
    // PaneView keeps the split shown last as its current tree (a hidden view while no split
    // shows); a selection outside the other splits must change that tree as pickTab says.
    const tabs = ["a", "b", "c", "d", "e"];
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...tabs), { minLength: 2, maxLength: 4 }),
        fc.boolean(),
        fc.constantFrom(...tabs, "n"),
        fc.record({
          opened: fc.boolean(),
          canJoin: fc.boolean(),
          newTab: fc.constantFrom("alone" as const, "pane" as const),
        }),
        (group, hide, tab, options) => {
          let s = made([["x", "y"], group]);
          if (hide) s = selectSplitTab(s, "z").splits;
          const current = s.splits.find((x) => x.number === s.last) as any;
          const view = hide ? hideView(current) : current;
          const want = pickTab(view, tab, options);
          const got = selectSplitTab(s, tab, options);
          expect(got.change).toBe(want.change);
          const after = got.splits.splits.find((x) => x.number === s.last);
          expect(after && { ...showView(after), number: 0 }).toEqual({
            ...showView(want.panes),
            number: 0,
          });
          expect(got.splits.shown === null).toBe(want.panes.hidden === true);
          expect(got.splits.splits.find((x) => x.number === 1)).toEqual(
            s.splits.find((x) => x.number === 1),
          );
        },
      ),
    );
  });

  test("showing a split keeps its tree, sizes, zoom and focused pane", () => {
    let s = made([["a", "b", "c"]], {});
    const tree = split(shownSplit(s) as any, "p1", "horizontal", "x");
    s = updateSplit(s, 1, tree);
    s = (newSplit(s, ["d", "e"]) as any).splits;
    s = selectSplitTab(s, "z").splits;
    const back = showSplit(s, 1);
    const shown = shownSplit(back) as any;
    expect(shown.root).toBe(tree.root);
    expect(shown.focus).toBe(tree.focus);
    expect(shown.zoom).toBe(tree.zoom);
    expect(shown.number).toBe(1);
    expectSplitsError(() => showSplit(s, 7), "unknown-split");
  });

  test("splitOfTab names a tab's split; a tab in none has none", () => {
    const s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(splitOfTab(s, "c")?.number).toBe(2);
    expect(splitOfTab(s, "z")).toBeUndefined();
  });
});

describe("a new split from marked tabs (behaviour 5, decision 6)", () => {
  test("a marked tab of another split moves: its pane closes there as closePane closes it", () => {
    let s = made([["a", "b", "c"]]);
    const before = shownSplit(s) as any;
    s = (newSplit(s, ["b", "z"]) as any).splits;
    expect(numbers(s)).toEqual([1, 2]);
    expect(tabsOf(s, 1)).toEqual(["a", "c"]);
    expect(tabsOf(s, 2)).toEqual(["b", "z"]);
    const one = s.splits[0] as any;
    expect(one.root).toEqual(closePane(before, paneOfTab(before, "b") as string).root);
  });

  test("split 1 left with one pane ends and frees number 1", () => {
    let s = made([["a", "b"]]);
    s = (newSplit(s, ["b", "z"]) as any).splits;
    expect(numbers(s)).toEqual([1]);
    expect(tabsOf(s, 1)).toEqual(["b", "z"]);
    expect(s.shown).toBe(1);
  });

  test("the new split's focus is the tab asked for, else its first", () => {
    const s = (newSplit(createSplits(), ["a", "b"], { focus: "b" }) as any).splits;
    expect(shownSplit(s)?.focus).toBe(paneOfTab(shownSplit(s) as any, "b"));
    const t = (newSplit(createSplits(), ["a", "b"]) as any).splits;
    expect(shownSplit(t)?.focus).toBe(paneOfTab(shownSplit(t) as any, "a"));
  });

  test("fewer than two tabs, or a tab twice, is an error", () => {
    expectSplitsError(() => newSplit(createSplits(), ["a"]), "bad-tabs");
    expectSplitsError(() => newSplit(createSplits(), ["a", "a"]), "bad-tabs");
  });

  test("the tenth split is refused with behaviour 5's text and nothing changes", () => {
    const groups = Array.from({ length: 9 }, (_, i) => [`a${i}`, `b${i}`]);
    const s = made(groups);
    expect(numbers(s)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const r = newSplit(s, ["x", "y"]);
    expect(r.refusal).toBe("new split: at most 9 splits in a workspace");
    expect(r.splits).toBe(s);
  });

  test("a lower max_splits refuses sooner, in its own words", () => {
    const s = made(
      [
        ["a", "b"],
        ["c", "d"],
      ],
      { max: 2 },
    );
    expect(newSplit(s, ["x", "y"], { max: 2 }).refusal).toBe(
      "new split: at most 2 splits in a workspace",
    );
  });

  test("at the limit, a new split that ends another by taking its tabs is not refused", () => {
    const s = made(
      [
        ["a", "b"],
        ["c", "d"],
      ],
      { max: 2 },
    );
    const r = newSplit(s, ["a", "x"], { max: 2 });
    expect(r.refusal).toBeNull();
    expect(numbers(r.splits)).toEqual([1, 2]);
    expect(tabsOf(r.splits, 1)).toEqual(["a", "x"]);
  });

  test("max_splits = 1 gives today's single split: a new one replaces it", () => {
    const s = made([["a", "b"]], { max: 1 });
    const r = newSplit(s, ["c", "d"], { max: 1 });
    expect(r.refusal).toBeNull();
    expect(numbers(r.splits)).toEqual([1]);
    expect(tabsOf(r.splits, 1)).toEqual(["c", "d"]);
    expect(r.splits.shown).toBe(1);
  });

  test("max outside 1 to 9 is an error", () => {
    for (const max of [0, 10, 1.5, Number.NaN]) {
      expectSplitsError(() => newSplit(createSplits(), ["a", "b"], { max }), "bad-max");
    }
  });
});

describe("stepping (behaviour 8)", () => {
  test("]s goes to the next split by number and wraps; [s the previous", () => {
    let s = made([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
    ]);
    s = showSplit(s, 1);
    const order = [];
    for (let i = 0; i < 4; i++) {
      s = stepSplit(s, 1).splits;
      order.push(s.shown);
    }
    expect(order).toEqual([2, 3, 1, 2]);
    s = stepSplit(s, -1).splits;
    s = stepSplit(s, -1).splits;
    expect(s.shown).toBe(3);
  });

  test("numbers with gaps are stepped in order", () => {
    let s = endSplit(
      made([
        ["a", "b"],
        ["c", "d"],
        ["e", "f"],
      ]),
      2,
    );
    s = showSplit(s, 1);
    expect(stepSplit(s, 1).splits.shown).toBe(3);
    expect(stepSplit(s, -1).splits.shown).toBe(3);
  });

  test("from a lone tab, both directions show the split shown last first", () => {
    let s = made([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
    ]);
    s = selectSplitTab(showSplit(s, 2), "z").splits;
    expect(stepSplit(s, 1).splits.shown).toBe(2);
    expect(stepSplit(s, -1).splits.shown).toBe(2);
  });

  test("from a lone tab with no split shown before, the first in that direction", () => {
    const s = Object.freeze({
      ...made([
        ["a", "b"],
        ["c", "d"],
      ]),
      shown: null,
      last: null,
    });
    expect(stepSplit(s, 1).splits.shown).toBe(1);
    expect(stepSplit(s, -1).splits.shown).toBe(2);
  });

  test("with no split: refused with 'no splits', nothing changes", () => {
    const s = createSplits();
    expect(stepSplit(s, 1)).toEqual({ splits: s, refusal: "no splits" });
  });
});

describe("changing a split's tree", () => {
  test("updateSplit replaces the tree and keeps the number", () => {
    const s = made([["a", "b"]]);
    const tree = split(shownSplit(s) as any, "p1", "vertical", "c");
    const t = updateSplit(s, 1, tree);
    expect(tabsOf(t, 1).sort()).toEqual(["a", "b", "c"]);
    expect(t.splits[0]?.number).toBe(1);
  });

  test("a tree left with one pane ends the split", () => {
    const s = made([["a", "b"]]);
    const one = closePane(shownSplit(s) as any, "p2");
    expect(updateSplit(s, 1, one)).toEqual(createSplits());
  });

  test("a tree with a tab of another split is an error", () => {
    const s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    expectSplitsError(() => updateSplit(s, 1, createRow(["a", "c"])), "bad-tabs");
  });

  test("a hidden flag from a single-split tree is not kept", () => {
    const s = made([["a", "b"]]);
    const t = updateSplit(s, 1, hideView(shownSplit(s) as any));
    expect(t.splits[0]).not.toHaveProperty("hidden");
  });
});

describe("a tab closing", () => {
  test("closes its pane; a split left with one pane ends", () => {
    let s = made([
      ["a", "b", "c"],
      ["d", "e"],
    ]);
    s = removeSplitTab(s, "b");
    expect(tabsOf(s, 1)).toEqual(["a", "c"]);
    s = removeSplitTab(s, "d");
    expect(numbers(s)).toEqual([1]);
    expect(s.shown).toBeNull();
    expect(removeSplitTab(s, "zz")).toBe(s);
  });
});

describe("a snapshot's single tree (decision 15)", () => {
  test("a split tree reads as split 1, shown unless hidden", () => {
    const tree = createRow(["a", "b"]);
    expect(splitsFromPanes(tree)).toMatchObject({ shown: 1, last: 1 });
    expect(numbers(splitsFromPanes(tree))).toEqual([1]);
    expect(splitsFromPanes(hideView(tree))).toMatchObject({ shown: null, last: 1 });
    expect(splitsFromPanes(hideView(tree)).splits[0]).not.toHaveProperty("hidden");
  });

  test("one pane or none is no split", () => {
    expect(splitsFromPanes(createRow(["a"]))).toEqual(createSplits());
    expect(splitsFromPanes(null)).toEqual(createSplits());
  });
});

describe("invariants", () => {
  test("property: a tab is in one split at most, numbers are 1-9, unique and in order", async () => {
    const tabs = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const op = fc.oneof(
      fc.record({
        kind: fc.constant("new"),
        tabs: fc.uniqueArray(fc.constantFrom(...tabs), { minLength: 2, maxLength: 4 }),
      }),
      fc.record({ kind: fc.constant("select"), tab: fc.constantFrom(...tabs, "z") }),
      fc.record({ kind: fc.constant("close"), tab: fc.constantFrom(...tabs) }),
      fc.record({ kind: fc.constant("step"), by: fc.constantFrom(1, -1) }),
    );
    await fc.assert(
      fc.property(fc.array(op, { maxLength: 30 }), fc.integer({ min: 1, max: 9 }), (ops, max) => {
        let s = createSplits();
        for (const o of ops) {
          if (o.kind === "new") s = newSplit(s, o.tabs, { max }).splits;
          else if (o.kind === "select") s = selectSplitTab(s, o.tab).splits;
          else if (o.kind === "close") s = removeSplitTab(s, o.tab);
          else s = stepSplit(s, o.by).splits;
          const seen = new Set();
          for (const x of s.splits) {
            expect(leaves(x).length).toBeGreaterThanOrEqual(2);
            for (const l of leaves(x)) {
              expect(seen.has(l.tab)).toBe(false);
              seen.add(l.tab);
            }
          }
          const ns = numbers(s);
          expect(ns).toEqual([...ns].sort((a, b) => a - b));
          expect(new Set(ns).size).toBe(ns.length);
          expect(ns.every((n) => n >= 1 && n <= max)).toBe(true);
          if (s.shown !== null) expect(ns).toContain(s.shown);
          if (s.last !== null) expect(ns).toContain(s.last);
        }
      }),
    );
  });
});

describe("splitting a lone tab starts a new split (docs/specs/split-from-lone-tab.md)", () => {
  /** S1 and S2, with x shown alone: no split shows, S2 was shown last. */
  const lone = () =>
    selectSplitTab(
      made([
        ["a", "b"],
        ["c", "d"],
      ]),
      "x",
    ).splits;

  test("the lone tab and a new pane become a split with the next free number, shown", () => {
    const tree = split(createPanes("x"), "p1", "vertical", "y");
    const r = addSplit(lone(), tree);
    expect(r.refusal).toBeNull();
    expect(numbers(r.splits)).toEqual([1, 2, 3]);
    expect(r.splits.shown).toBe(3);
    expect(r.splits.last).toBe(3);
    expect(tabsOf(r.splits, 3)).toEqual(["x", "y"]);
    expect(shownSplit(r.splits)?.focus).toBe(paneOfTab(tree, "y"));
    expect(shownSplit(r.splits)?.hidden).toBeUndefined();
  });

  test("the lowest free number is reused", () => {
    const s = selectSplitTab(
      endSplit(
        made([
          ["a", "b"],
          ["c", "d"],
        ]),
        1,
      ),
      "x",
    ).splits;
    const r = addSplit(s, split(createPanes("x"), "p1", "horizontal", "y"));
    expect(numbers(r.splits)).toEqual([1, 2]);
    expect(r.splits.shown).toBe(1);
    expect(r.splits.splits[0]?.root).toMatchObject({ axis: "y" });
  });

  test("the hidden splits are kept as they were, and stepping still reaches them", () => {
    const before = lone();
    const r = addSplit(before, split(createPanes("x"), "p1", "vertical", "y"));
    expect(r.splits.splits.slice(0, 2)).toEqual(before.splits);
    expect(stepSplit(r.splits, 1).splits.shown).toBe(1);
  });

  test("at max_splits it is refused with the limit's text and nothing changes", () => {
    const s = lone();
    const r = addSplit(s, split(createPanes("x"), "p1", "vertical", "y"), { max: 2 });
    expect(r.refusal).toBe("new split: at most 2 splits in a workspace");
    expect(r.splits).toBe(s);
    expect(splitLimitRefusal(s, { max: 2 })).toBe(r.refusal);
    expect(splitLimitRefusal(s, { max: 3 })).toBeNull();
    expect(splitLimitRefusal(s)).toBeNull();
  });

  test("max_splits 1 refuses too: a key never ends the hidden split", () => {
    const s = selectSplitTab(made([["a", "b"]], { max: 1 }), "x").splits;
    expect(splitLimitRefusal(s, { max: 1 })).toBe("new split: at most 1 split in a workspace");
    const r = addSplit(s, split(createPanes("x"), "p1", "vertical", "y"), { max: 1 });
    expect(r.refusal).toBe("new split: at most 1 split in a workspace");
    expect(r.splits).toBe(s);
  });

  test("a tree of one pane, or with a tab of another split, is an error", () => {
    expectSplitsError(() => addSplit(lone(), createRow(["x"])), "bad-tabs");
    expectSplitsError(
      () => addSplit(lone(), split(createPanes("x"), "p1", "vertical", "a")),
      "bad-tabs",
    );
    expectSplitsError(() => addSplit(lone(), createRow(["x", "y"]), { max: 0 }), "bad-max");
  });
});

describe("the split picker's rows (behaviour 7, decision 12)", () => {
  const titles = {
    a: "Editor",
    b: "PDF",
    c: "Search",
    d: "Docs",
    e: "Notes",
  } as Record<string, string>;
  const titleOf = (id: string) => titles[id] ?? "";

  test("one row per split in number order: label, pane count, titles; the shown one active", () => {
    const s = showSplit(
      made([
        ["a", "b"],
        ["c", "d", "e"],
      ]),
      1,
    );
    const items = splitPickerItems(s, titleOf);
    expect(items).toEqual([
      {
        kind: "split",
        splitId: "1",
        number: 1,
        label: "S1",
        paneCount: 2,
        display: "Editor · PDF",
        active: true,
      },
      {
        kind: "split",
        splitId: "2",
        number: 2,
        label: "S2",
        paneCount: 3,
        display: "Search · Docs · Notes",
        active: false,
      },
    ]);
    expect(Object.isFrozen(items[0])).toBe(true);
  });

  test("on a lone tab no row is active; without splits there are none", () => {
    const s = selectSplitTab(made([["a", "b"]]), "z").splits;
    expect(splitPickerItems(s, titleOf).map((i) => i.active)).toEqual([false]);
    expect(splitPickerItems(createSplits(), titleOf)).toEqual([]);
    expect(NO_SPLITS_TO_PICK).toBe("no splits in this workspace");
  });

  test("a split is shown by selecting its focused pane's tab", () => {
    let s = made([
      ["a", "b"],
      ["c", "d"],
    ]);
    s = selectSplitTab(s, "d").splits;
    s = selectSplitTab(s, "a").splits;
    expect(splitFocusTab(s, 2)).toBe("d");
    expect(splitFocusTab(s, 1)).toBe("a");
    expect(splitFocusTab(s, 3)).toBeNull();
  });
});

describe("split edges", () => {
  const thrown = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e as SplitsError;
    }
    throw new Error("expected a throw");
  };
  const one = () => newSplit(createSplits(), ["a", "b"]).splits;

  test("errors carry their name and Vimma's message", () => {
    const s = one();
    const unknown = thrown(() => showSplit(s, 9));
    expect([unknown.name, unknown.code, unknown.message]).toEqual([
      "SplitsError",
      "unknown-split",
      "no split 9",
    ]);
    expect(thrown(() => newSplit(s, ["c", "d"], { max: 0 })).message).toBe(
      `max splits must be an integer from 1 to ${MAX_SPLITS_LIMIT}, got 0`,
    );
    expect(thrown(() => newSplit(s, ["c"])).message).toBe(
      "a new split needs two different tabs or more",
    );
    const two = newSplit(s, ["c", "d"]).splits;
    expect(thrown(() => updateSplit(two, 2, createRow(["c", "a"]))).message).toBe(
      'tab "a" is in split 1',
    );
    expect(thrown(() => addSplit(s, createRow(["x"]))).message).toBe(
      "a new split needs two panes or more",
    );
    expect(thrown(() => addSplit(s, createRow(["x", "a"]))).message).toBe('tab "a" is in split 1');
  });

  test("showing the split already shown changes nothing", () => {
    const s = one();
    expect(showSplit(s, 1)).toBe(s);
    expect(showSplit({ ...s, last: null }, 1)).toEqual({ ...s, shown: 1, last: 1 });
  });

  test("a split whose focus names no pane has no tab to select", () => {
    const s = one();
    const lost = { ...s, splits: [{ ...(s.splits[0] as any), focus: "p9" }] };
    expect(splitFocusTab(lost as any, 1)).toBeNull();
  });
});
