// docs/specs/tab-line.md: what the tab line says, how it fits a width, and gb's labels.
import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import { TABLINE_SETTINGS, TABLINE_WIDTH } from "../src/config/defaults.ts";
import {
  fitTabLine,
  itemWidth,
  lineWidth,
  nextTabLineSetting,
  startTabLabels,
  tabCountRefusal,
  tabLabelCase,
  tabLabelKey,
  tabLineEntries,
  tabLinePress,
  tabLineShown,
} from "../src/ui/tabline.ts";
import { textWidth } from "../src/text/textwidth.ts";
import { parseKey } from "../src/keys/keys.ts";
import { budget } from "./budget.ts";

import type { TabLineEntry, TabLineFit } from "../src/ui/tabline.ts";

type Row = {
  tabId: string;
  number: number;
  display: string;
  active: boolean;
  playing: boolean;
  asleep?: boolean;
  temporary?: number;
  color?: string;
};

const row = (n: number, display: string, extra: Partial<Row> = {}): Row => ({
  tabId: `t${n}`,
  number: n,
  display,
  active: false,
  playing: false,
  ...extra,
});

const rows = (count: number, current: number, name = (n: number) => `tab ${n}`) =>
  Array.from({ length: count }, (_, i) => row(i + 1, name(i + 1), { active: i + 1 === current }));

const key = (k: string) => parseKey(k);

/** The line as plain text, for reading the tests: marks and entries as the host draws them. */
function text(fit: TabLineFit) {
  const parts: string[] = [];
  if (fit.before) parts.push(`‹${fit.before}`);
  for (const item of fit.items) {
    const label = item.label ? `${item.label} ` : "";
    const name = item.name ? ` ${item.name}` : "";
    const cur = item.current ? "*" : "";
    parts.push(
      `${cur}${label}${item.number}${item.pane ? "▪" : ""}${name}${item.playing ? " ♪" : ""}`,
    );
  }
  if (fit.after) parts.push(`${fit.after}›`);
  return parts.join("|");
}

describe("settings", () => {
  test("off, always and auto; tabline_width 4 to 60, default 14", () => {
    expect(TABLINE_SETTINGS).toEqual(["off", "always", "auto"]);
    expect(TABLINE_WIDTH).toEqual({ min: 4, max: 60, default: 14 });
  });

  test("tabLineShown: off never, always always, auto with two tabs or more", () => {
    expect(tabLineShown("off", 5)).toBe(false);
    expect(tabLineShown("always", 1)).toBe(true);
    expect(tabLineShown("always", 0)).toBe(true);
    expect(tabLineShown("auto", 1)).toBe(false);
    expect(tabLineShown("auto", 2)).toBe(true);
  });

  test("labels show the line whatever the setting (decision 14)", () => {
    expect(tabLineShown("off", 1, true)).toBe(true);
    expect(tabLineShown("auto", 1, true)).toBe(true);
  });

  test(":tabline flips what is seen (decision 6)", () => {
    expect(nextTabLineSetting(true)).toBe("off");
    expect(nextTabLineSetting(false)).toBe("always");
  });
});

describe("tabLineEntries", () => {
  test("the panel's rows in order, with their number, name, sound and the current tab", () => {
    const entries = tabLineEntries(
      [row(1, "mail"), row(2, "vimma pulls", { active: true }), row(3, "docs", { playing: true })],
      [],
    );
    expect(entries).toEqual([
      {
        tabId: "t1",
        number: 1,
        name: "mail",
        current: false,
        playing: false,
        pane: false,
        asleep: false,
      },
      {
        tabId: "t2",
        number: 2,
        name: "vimma pulls",
        current: true,
        playing: false,
        pane: false,
        asleep: false,
      },
      {
        tabId: "t3",
        number: 3,
        name: "docs",
        current: false,
        playing: true,
        pane: false,
        asleep: false,
      },
    ]);
  });

  test("a sleeping tab's item is marked asleep and keeps its width (tab-sleep, behaviour 14)", () => {
    const awake = [row(1, "mail"), row(2, "news", { active: true }), row(3, "docs")];
    const sleepy = awake.map((r) => (r.number === 3 ? { ...r, asleep: true } : r));
    const before = fitTabLine(tabLineEntries(awake, []), { width: 80, nameWidth: 14 });
    const after = fitTabLine(tabLineEntries(sleepy, []), { width: 80, nameWidth: 14 });
    expect(after.items.map((i) => i.asleep)).toEqual([false, false, true]);
    expect(after.items.map(itemWidth)).toEqual(before.items.map(itemWidth));
    expect(lineWidth(after)).toBe(lineWidth(before));
    expect(text(after)).toBe(text(before));
  });

  test("a temporary tab's entry carries tmpN in its fixed columns (temporary-containers 16)", () => {
    const entries = tabLineEntries(
      [row(1, "mail"), row(2, "sign in to the admin", { temporary: 1, active: true })],
      [],
    );
    expect(entries.map((e) => e.temporary)).toEqual([undefined, 1]);
    // "tmp1" and a space, kept when the name is cut, so the marker survives a narrow line.
    const plain = { number: 2, name: "", pane: false, playing: false };
    expect(itemWidth({ ...plain, temporary: 1 })).toBe(itemWidth(plain) + 5);
    const fit = fitTabLine(entries, { width: 14, nameWidth: 14 });
    const current = fit.items.find((i) => i.tabId === "t2");
    expect(current?.temporary).toBe(1);
    expect(current?.name.endsWith("…")).toBe(true);
    expect(lineWidth(fit)).toBeLessThanOrEqual(14);
  });

  // docs/specs/agent-browser-parity.md behaviour 13: an agent acts in the tab, or did in the
  // last 3 s.
  test("a tab an agent acts in carries ◇ in its fixed columns", () => {
    const entries = tabLineEntries(
      [row(1, "mail"), row(2, "checkout at the shop", { active: true }), row(3, "docs")],
      [],
      new Set(["t2", "t9"]),
    );
    expect(entries.map((e) => e.agent)).toEqual([undefined, true, undefined]);
    expect(tabLineEntries([row(1, "mail")], []).map((e) => e.agent)).toEqual([undefined]);
    // "◇" and a space, kept when the name is cut, so the mark survives a narrow line.
    const plain = { number: 2, name: "", pane: false, playing: false };
    expect(itemWidth({ ...plain, agent: true })).toBe(itemWidth(plain) + 2);
    const fit = fitTabLine(entries, { width: 22, nameWidth: 14 });
    const marked = fit.items.find((i) => i.tabId === "t2");
    expect(marked?.agent).toBe(true);
    expect(marked?.name.endsWith("…")).toBe(true);
    expect(lineWidth(fit)).toBeLessThanOrEqual(22);
  });

  // docs/specs/agent-one-question.md behaviour 7: a tab handed to the user carries ▲ until the
  // user selects it, in place of the agent's mark, in the same fixed columns.
  test("a tab handed to the user carries ▲ in place of ◇", () => {
    const entries = tabLineEntries(
      [row(1, "mail"), row(2, "checkout at the shop", { active: true }), row(3, "docs")],
      [],
      new Set(["t2", "t3"]),
      new Set(["t2"]),
    );
    expect(entries.map((e) => e.handed)).toEqual([undefined, true, undefined]);
    expect(entries.map((e) => e.agent)).toEqual([undefined, undefined, true]);
    const plain = { number: 2, name: "", pane: false, playing: false };
    expect(itemWidth({ ...plain, handed: true })).toBe(itemWidth(plain) + 2);
    const fit = fitTabLine(entries, { width: 22, nameWidth: 14 });
    expect(fit.items.find((i) => i.tabId === "t2")?.handed).toBe(true);
    expect(lineWidth(fit)).toBeLessThanOrEqual(22);
  });

  // docs/specs/tab-colors.md, behaviours 5, 7 and 8.
  test("an entry carries its row's colour, current, asleep and labelled too", () => {
    const entries = tabLineEntries(
      [
        row(1, "mail", { color: "red" }),
        row(2, "tracker", { color: "green", active: true }),
        row(3, "docs", { color: "blue", asleep: true }),
        row(4, "news"),
      ],
      [],
    );
    expect(entries.map((e) => e.color)).toEqual(["red", "green", "blue", undefined]);
    expect(entries.some((e) => e.tabId === "t4" && "color" in e)).toBe(false);
    const labels = {
      chars: "asdf",
      typed: "",
      labels: entries.map((e, i) => ({ tabId: e.tabId, label: "asdf"[i] as string })),
    };
    const fit = fitTabLine(entries, { width: 80, nameWidth: 14, labels });
    expect(fit.items.map((i) => [i.color, i.current, i.asleep, i.label])).toEqual([
      ["red", false, false, "a"],
      ["green", true, false, "s"],
      ["blue", false, true, "d"],
      [undefined, false, false, "f"],
    ]);
  });

  test("a coloured entry takes the same columns as an uncoloured one", () => {
    const plain = [row(1, "mail"), row(2, "tracker", { active: true }), row(3, "docs")];
    const coloured = plain.map((r, i) => ({ ...r, color: ["red", "green", "cyan"][i] }));
    for (const width of [80, 20, 12]) {
      const before = fitTabLine(tabLineEntries(plain, []), { width, nameWidth: 14 });
      const after = fitTabLine(tabLineEntries(coloured, []), { width, nameWidth: 14 });
      expect(after.items.map(itemWidth)).toEqual(before.items.map(itemWidth));
      expect(lineWidth(after)).toBe(lineWidth(before));
      expect(text(after)).toBe(text(before));
    }
  });

  test("tabs shown in a pane of the shown split are marked (decision 11)", () => {
    const entries = tabLineEntries([row(1, "a"), row(2, "b"), row(3, "c")], ["t1", "t3"]);
    expect(entries.map((e) => e.pane)).toEqual([true, false, true]);
  });
});

describe("fitTabLine", () => {
  test("everything fits: every entry, names whole, no marks", () => {
    const fit = fitTabLine(tabLineEntries(rows(3, 2), []), { width: 80, nameWidth: 14 });
    expect(text(fit)).toBe("1 tab 1|*2 tab 2|3 tab 3");
    expect(fit.before).toBe(0);
    expect(fit.after).toBe(0);
  });

  test("names are cut to nameWidth with an ellipsis, wide characters as two columns", () => {
    const entries = tabLineEntries(
      [row(1, "a very long page title indeed", { active: true }), row(2, "日本語のページです")],
      [],
    );
    const fit = fitTabLine(entries, { width: 200, nameWidth: 8 });
    expect(fit.items.map((i) => i.name)).toEqual(["a very …", "日本語…"]);
    for (const item of fit.items) expect(textWidth(item.name)).toBeLessThanOrEqual(8);
  });

  test("each entry is padded by a column on each side; the line's width adds them up", () => {
    const entries = tabLineEntries([row(1, "ab", { active: true }), row(12, "c", {})], []);
    const fit = fitTabLine(entries, { width: 200, nameWidth: 14 });
    // " 1 ab " + " 12 c "
    expect(lineWidth(fit)).toBe(6 + 6);
  });

  test("overflow keeps the current tab in view, with exact hidden counts", () => {
    for (const current of [1, 15, 30]) {
      const fit = fitTabLine(tabLineEntries(rows(30, current), []), { width: 80, nameWidth: 14 });
      expect(fit.items.some((i) => i.current && i.number === current)).toBe(true);
      expect(fit.before + fit.items.length + fit.after).toBe(30);
      expect(lineWidth(fit)).toBeLessThanOrEqual(80);
      const numbers = fit.items.map((i) => i.number);
      expect(numbers).toEqual(numbers.map((_, i) => (numbers[0] ?? 0) + i));
      expect(fit.before).toBe((numbers[0] ?? 1) - 1);
    }
  });

  test("the current tab sits near the middle when tabs are hidden on both sides", () => {
    const fit = fitTabLine(tabLineEntries(rows(30, 15), []), { width: 80, nameWidth: 14 });
    expect(text(fit)).toMatch(/^‹\d+\|.*\*15 tab 15.*\|\d+›$/);
    const at = fit.items.findIndex((i) => i.current);
    expect(Math.abs(at - (fit.items.length - 1 - at))).toBeLessThanOrEqual(1);
  });

  test("too narrow for one whole entry: the current tab alone, its name cut", () => {
    const fit = fitTabLine(
      tabLineEntries(
        rows(5, 3, () => "a long name"),
        [],
      ),
      {
        width: 12,
        nameWidth: 14,
      },
    );
    expect(fit.items.map((i) => i.number)).toEqual([3]);
    expect(lineWidth(fit)).toBeLessThanOrEqual(12);
  });

  test("no tabs: nothing", () => {
    expect(fitTabLine([], { width: 80, nameWidth: 14 })).toEqual({
      items: [],
      before: 0,
      after: 0,
    });
  });

  test("any names, marks, count and width: the current tab shows, counts add up, it never overflows, and no hidden neighbour would fit", async () => {
    await fc.assert(
      fc.property(
        fc.array(tabArb, { minLength: 1, maxLength: 150 }),
        fc.integer({ min: 30, max: 300 }),
        fc.integer({ min: 4, max: 60 }),
        fc.nat(),
        (tabs, width, nameWidth, pick) => {
          const count = tabs.length;
          const current = (pick % count) + 1;
          const entries = entriesOf(tabs, current);
          const fit = fitTabLine(entries, { width, nameWidth });
          expect(fit.items.some((i) => i.number === current)).toBe(true);
          expect(fit.before + fit.items.length + fit.after).toBe(count);
          expect(lineWidth(fit)).toBeLessThanOrEqual(width);
          expectMaximal(entries, fit, width, nameWidth, null);
        },
      ),
    );
  });
});

// Issue #2844: `[ui] tabline_width = "auto"`, tab names share the line's free width.
describe('fitTabLine with nameWidth "auto"', () => {
  const long = (n: number) => `a rather long page title for tab number ${n}`;

  test("two tabs: names take the line's whole width, not the default's 14 columns", () => {
    const fit = fitTabLine(tabLineEntries(rows(2, 1, long), []), { width: 80, nameWidth: "auto" });
    // Each entry: 2 of padding, a 1-column number, a space and the name: 2 × (4 + w) ≤ 80.
    expect(fit.items.map((i) => textWidth(i.name))).toEqual([36, 36]);
    expect(lineWidth(fit)).toBe(80);
    expect(fit.before + fit.after).toBe(0);
  });

  test("short names stay whole; the longest one gets the room the others leave", () => {
    const entries = tabLineEntries(
      [row(1, "a", { active: true }), row(2, "b"), row(3, long(3))],
      [],
    );
    // " 1 a " and " 2 b " leave 30 columns: " 3 " and a space, and 26 for the name.
    const fit = fitTabLine(entries, { width: 40, nameWidth: "auto" });
    expect(fit.items.map((i) => i.name)).toEqual(["a", "b", `${long(3).slice(0, 25)}…`]);
    expect(lineWidth(fit)).toBe(40);
  });

  test("names are never cut shorter than the default: too many tabs scroll as with 14", () => {
    const entries = tabLineEntries(rows(30, 15, long), []);
    const auto = fitTabLine(entries, { width: 120, nameWidth: "auto" });
    expect(auto).toEqual(fitTabLine(entries, { width: 120, nameWidth: TABLINE_WIDTH.default }));
    expect(auto.before + auto.after).toBeGreaterThan(0);
  });

  test("gb's labels: a few tabs keep wide names, many tabs fit as under the default", () => {
    const few = tabLineEntries(rows(3, 1, long), []);
    const fewLabels = startTabLabels(["t1", "t2", "t3"], "asdf");
    const wide = fitTabLine(few, { width: 150, nameWidth: "auto", labels: fewLabels });
    expect(wide.items).toHaveLength(3);
    for (const item of wide.items) expect(textWidth(item.name)).toBeGreaterThan(14);
    expect(lineWidth(wide)).toBeLessThanOrEqual(150);

    const many = tabLineEntries(rows(30, 1, long), []);
    const ids = many.map((e) => e.tabId);
    const labels = startTabLabels(ids, "asdf");
    expect(fitTabLine(many, { width: 120, nameWidth: "auto", labels })).toEqual(
      fitTabLine(many, { width: 120, nameWidth: TABLINE_WIDTH.default, labels }),
    );
    // Typing narrows the list to a few tabs, whose names widen into the room the others left.
    const narrowed = fitTabLine(many, {
      width: 120,
      nameWidth: "auto",
      labels: { ...labels, typed: "a" },
    });
    expect(narrowed.items.length).toBeLessThan(30);
    expect(narrowed.before + narrowed.after).toBe(0);
    for (const item of narrowed.items) expect(textWidth(item.name)).toBeGreaterThan(14);
    expect(lineWidth(narrowed)).toBeLessThanOrEqual(120);
  });

  test("never wider than the line, never a name shorter than under the default", async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.string({ maxLength: 80 }), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 20, max: 300 }),
        (titles, width) => {
          const entries = tabLineEntries(
            titles.map((t, i) => row(i + 1, t, { active: i === 0 })),
            [],
          );
          const auto = fitTabLine(entries, { width, nameWidth: "auto" });
          const fixed = fitTabLine(entries, { width, nameWidth: TABLINE_WIDTH.default });
          // A line that scrolls under the default is the default's, else every tab fits.
          if (fixed.before + fixed.after > 0) expect(auto).toEqual(fixed);
          else {
            expect(auto.before + auto.after).toBe(0);
            expect(lineWidth(auto)).toBeLessThanOrEqual(width);
          }
          expect(auto.items.length).toBeGreaterThanOrEqual(fixed.items.length);
          for (const item of auto.items) {
            const other = fixed.items.find((i) => i.tabId === item.tabId);
            if (other) expect(textWidth(item.name)).toBeGreaterThanOrEqual(textWidth(other.name));
          }
        },
      ),
    );
  });
});

// docs/specs/tab-line-mouse.md decision 10: the run under the pointer holds still.
describe("fitTabLine with a hold", () => {
  const pages = (count: number, current: number) =>
    tabLineEntries(
      rows(count, current, (n) => `example page ${n}`),
      [],
    );
  const shown = (fit: TabLineFit) => fit.items.map((i) => i.number);
  const run = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

  test("a held run stays when the current tab moves inside it", () => {
    const before = fitTabLine(pages(30, 15), { width: 120, nameWidth: 14 });
    expect(shown(before)).toEqual(run(13, 17));
    // Without a hold the line slides around the new current tab (tab-line decision 10).
    expect(shown(fitTabLine(pages(30, 17), { width: 120, nameWidth: 14 }))).toEqual(run(15, 19));
    const hold = { first: "t13", last: "t17" };
    const held = fitTabLine(pages(30, 17), { width: 120, nameWidth: 14, hold });
    expect(shown(held)).toEqual(run(13, 17));
    expect(held.before).toBe(12);
    expect(held.after).toBe(13);
    expect(held.items.find((i) => i.current)?.number).toBe(17);
  });

  test("a hold is dropped when a held tab is gone", () => {
    const entries = pages(30, 15).filter((e) => e.tabId !== "t17");
    const fit = fitTabLine(entries, {
      width: 120,
      nameWidth: 14,
      hold: { first: "t13", last: "t17" },
    });
    expect(fit).toEqual(fitTabLine(entries, { width: 120, nameWidth: 14 }));
  });

  test("a hold is dropped when the current tab is outside it", () => {
    const fit = fitTabLine(pages(30, 20), {
      width: 120,
      nameWidth: 14,
      hold: { first: "t13", last: "t17" },
    });
    expect(shown(fit)).toContain(20);
    expect(fit).toEqual(fitTabLine(pages(30, 20), { width: 120, nameWidth: 14 }));
  });

  test("a hold is dropped when its run no longer fits", () => {
    const fit = fitTabLine(pages(30, 15), {
      width: 60,
      nameWidth: 14,
      hold: { first: "t13", last: "t17" },
    });
    expect(lineWidth(fit)).toBeLessThanOrEqual(60);
    expect(fit).toEqual(fitTabLine(pages(30, 15), { width: 60, nameWidth: 14 }));
  });

  test("a hold whose tabs are in the wrong order is dropped", () => {
    const fit = fitTabLine(pages(30, 15), {
      width: 120,
      nameWidth: 14,
      hold: { first: "t17", last: "t13" },
    });
    expect(fit).toEqual(fitTabLine(pages(30, 15), { width: 120, nameWidth: 14 }));
  });

  test("every tab fits: the hold changes nothing", () => {
    const fit = fitTabLine(pages(4, 2), {
      width: 200,
      nameWidth: 14,
      hold: { first: "t2", last: "t3" },
    });
    expect(shown(fit)).toEqual([1, 2, 3, 4]);
  });

  test("any valid hold: the current tab shows, counts add up, it never overflows", async () => {
    await fc.assert(
      fc.property(
        fc.array(tabArb, { minLength: 1, maxLength: 150 }),
        fc.integer({ min: 30, max: 300 }),
        fc.integer({ min: 4, max: 60 }),
        fc.nat(),
        fc.nat(),
        fc.nat(),
        (tabs, width, nameWidth, pick, x, y) => {
          const count = tabs.length;
          const current = (pick % count) + 1;
          const a = Math.min(current, (x % count) + 1);
          const b = Math.max(current, (y % count) + 1);
          const entries = entriesOf(tabs, current);
          const fit = fitTabLine(entries, {
            width,
            nameWidth,
            hold: { first: `t${a}`, last: `t${b}` },
          });
          expect(fit.items.some((i) => i.number === current)).toBe(true);
          expect(fit.before + fit.items.length + fit.after).toBe(count);
          expect(lineWidth(fit)).toBeLessThanOrEqual(width);
        },
      ),
    );
  });
});

// docs/specs/tab-line-mouse.md behaviours 4 to 11, decisions 8, 11 and 15.
describe("tabLinePress", () => {
  const press = (over: Partial<Parameters<typeof tabLinePress>[0]> = {}) =>
    tabLinePress({
      tabId: "t2",
      button: 0,
      detail: 1,
      current: "t1",
      mode: "normal",
      armed: null,
      ...over,
    });

  test("a first press on another tab selects it", () => {
    expect(press()).toEqual({ effect: { kind: "select", tabId: "t2" }, armed: "t2" });
  });

  test("a first press on the current tab selects nothing", () => {
    expect(press({ current: "t2" })).toEqual({ effect: { kind: "none" }, armed: "t2" });
  });

  test("a second press on the same, current tab closes it", () => {
    expect(press({ detail: 2, current: "t2", armed: "t2" })).toEqual({
      effect: { kind: "close", tabId: "t2" },
      armed: null,
    });
  });

  test("a second press on another tab does nothing", () => {
    expect(press({ tabId: "t3", detail: 2, current: "t2", armed: "t2" })).toEqual({
      effect: { kind: "none" },
      armed: null,
    });
  });

  test("a second press on a tab that is not current does nothing", () => {
    expect(press({ detail: 2, current: "t1", armed: "t2" })).toEqual({
      effect: { kind: "none" },
      armed: null,
    });
  });

  test("a second press with no first press does nothing", () => {
    expect(press({ detail: 2, current: "t2", armed: null })).toEqual({
      effect: { kind: "none" },
      armed: null,
    });
  });

  test("a third press does nothing", () => {
    for (const detail of [3, 4]) {
      expect(press({ detail, current: "t2", armed: "t2" })).toEqual({
        effect: { kind: "none" },
        armed: null,
      });
    }
  });

  test("a press on no entry does nothing and disarms", () => {
    expect(press({ tabId: null, armed: "t2" })).toEqual({ effect: { kind: "none" }, armed: null });
    expect(press({ tabId: null, detail: 2, current: "t2", armed: "t2" })).toEqual({
      effect: { kind: "none" },
      armed: null,
    });
  });

  test("a secondary or middle press does nothing", () => {
    for (const button of [1, 2]) {
      expect(press({ button })).toEqual({ effect: { kind: "none" }, armed: null });
      expect(press({ button, detail: 2, current: "t2", armed: "t2" })).toEqual({
        effect: { kind: "none" },
        armed: null,
      });
    }
  });

  test("a press in help, command, hint, panel, resize and index mode does nothing", () => {
    for (const mode of ["help", "command", "hint", "panel", "resize", "index"] as const) {
      expect(press({ mode })).toEqual({ effect: { kind: "none" }, armed: null });
      expect(press({ mode, detail: 2, current: "t2", armed: "t2" })).toEqual({
        effect: { kind: "none" },
        armed: null,
      });
    }
  });

  test("a press acts in normal, insert, visual and element mode", () => {
    for (const mode of ["normal", "insert", "visual", "element"] as const) {
      expect(press({ mode }).effect).toEqual({ kind: "select", tabId: "t2" });
    }
  });
});

/** Pieces of tab names: wide CJK, a ZWJ emoji, a flag, combining and precomposed accents. */
const NAME_PARTS = ["mail", "日本語の", "👩‍💻", "🇫🇮", "e\u0301te\u0301", "Ünïcödé", "ｶﾀｶﾅ", " ", "x"];
const tabArb = fc.record({
  name: fc.array(fc.constantFrom(...NAME_PARTS), { maxLength: 8 }).map((p) => p.join("")),
  pane: fc.boolean(),
  playing: fc.boolean(),
});

/** @param tabs  generated tabs @param current  the current tab's number */
function entriesOf(
  tabs: { name: string; pane: boolean; playing: boolean }[],
  current: number,
): TabLineEntry[] {
  return tabLineEntries(
    tabs.map((t, i) => row(i + 1, t.name, { active: i + 1 === current, playing: t.playing })),
    tabs.flatMap((t, i) => (t.pane ? [`t${i + 1}`] : [])),
  );
}

const mark = (n: number) => (n > 0 ? String(n).length + 2 : 0);

/**
 * The columns the fit counts for an entry: the name at most `w` columns (a cut name may take
 * one less, where a wide character would not fit), the letters still to type.
 */
function counted(e: TabLineEntry, w: number, rest: string | null) {
  const name = textWidth(e.name);
  return (
    2 +
    (rest ? textWidth(rest) + 1 : 0) +
    String(e.number).length +
    (e.pane ? 1 : 0) +
    (e.playing ? 2 : 0) +
    (w > 0 && name > 0 ? Math.min(name, w) + 1 : 0)
  );
}

/**
 * No hidden neighbour of the run would fit beside it: the line is as full as the rule allows.
 * `labels` null: names at `nameWidth`; with labels and tabs hidden, names are gone (w = 0).
 */
function expectMaximal(
  entries: readonly TabLineEntry[],
  fit: TabLineFit,
  width: number,
  nameWidth: number,
  labels: { typed: string; labels: readonly { tabId: string; label: string }[] } | null,
) {
  if (!fit.before && !fit.after) return;
  const listed = labels
    ? entries.filter((e) =>
        labels.labels.some((l) => l.tabId === e.tabId && l.label.startsWith(labels.typed)),
      )
    : entries;
  const restOf = (e: TabLineEntry) => {
    const l = labels?.labels.find((x) => x.tabId === e.tabId)?.label;
    return l === undefined ? null : l.slice(labels?.typed.length ?? 0);
  };
  const w = labels ? 0 : nameWidth;
  const sum = fit.items.reduce(
    (n, i) => n + counted(listed.find((e) => e.tabId === i.tabId) as TabLineEntry, w, restOf(i)),
    0,
  );
  if (fit.before) {
    const left = listed[fit.before - 1] as TabLineEntry;
    expect(
      sum + counted(left, w, restOf(left)) + mark(fit.before - 1) + mark(fit.after),
    ).toBeGreaterThan(width);
  }
  if (fit.after) {
    const right = listed[fit.before + fit.items.length] as TabLineEntry;
    expect(
      sum + counted(right, w, restOf(right)) + mark(fit.before) + mark(fit.after - 1),
    ).toBeGreaterThan(width);
  }
}

describe("gb labels", () => {
  test("one label per tab, in tab order, from the hint characters", () => {
    const s = startTabLabels(["t1", "t2", "t3"], "asdf");
    expect(s.labels).toEqual([
      { tabId: "t1", label: "a" },
      { tabId: "t2", label: "s" },
      { tabId: "t3", label: "d" },
    ]);
    expect(s.typed).toBe("");
  });

  test("labels reach every tab: names shrink before any tab is hidden (decision 13)", () => {
    const entries = tabLineEntries(rows(12, 6), []);
    const labels = startTabLabels(
      entries.map((e) => e.tabId),
      "asdfghjkl",
    );
    const plain = fitTabLine(entries, { width: 100, nameWidth: 14 });
    expect(plain.items.length).toBeLessThan(12);
    const fit = fitTabLine(entries, { width: 100, nameWidth: 14, labels });
    expect(fit.items.length).toBe(12);
    expect(fit.items.map((i) => i.label)).toEqual(labels.labels.map((l) => l.label));
    expect(lineWidth(fit)).toBeLessThanOrEqual(100);
  });

  test("after a typed character only the matching tabs are fitted", () => {
    const entries = tabLineEntries(rows(30, 1), []);
    let s = startTabLabels(
      entries.map((e) => e.tabId),
      "asdfghjkl",
    );
    const first = fitTabLine(entries, { width: 60, nameWidth: 14, labels: s });
    expect(first.before + first.items.length + first.after).toBe(30);
    const last = s.labels.at(-1)?.label ?? "";
    expect(last.length).toBe(2);
    ({ state: s } = tabLabelKey(s, key(last[0] ?? "")));
    const fit = fitTabLine(entries, { width: 60, nameWidth: 14, labels: s });
    const left = s.labels.filter((l) => l.label.startsWith(s.typed)).map((l) => l.tabId);
    expect(fit.items.map((i) => i.tabId)).toEqual(left);
    expect(fit.before + fit.after).toBe(0);
  });

  test("a whole label selects its tab", () => {
    const s = startTabLabels(["t1", "t2", "t3"], "asdf");
    expect(tabLabelKey(s, key("s")).result).toEqual({ kind: "select", tabId: "t2" });
  });

  test("a two-character label narrows, then selects", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `t${i + 1}`);
    const s = startTabLabels(ids, "asdfghjkl");
    const target = s.labels.find((l) => l.label.length === 2);
    expect(target).toBeDefined();
    const { label, tabId } = target as { label: string; tabId: string };
    const one = tabLabelKey(s, key(label[0] ?? ""));
    expect(one.result).toEqual({ kind: "narrow" });
    expect(one.state.typed).toBe(label[0]);
    expect(tabLabelKey(one.state, key(label[1] ?? "")).result).toEqual({ kind: "select", tabId });
  });

  test("Esc, a character of no label, a chord, Backspace with nothing typed and a digit cancel", () => {
    const s = startTabLabels(["t1", "t2"], "asdf");
    for (const k of ["esc", "x", "ctrl+a", "alt+s", "backspace", "4", "enter"]) {
      expect(tabLabelKey(s, key(k)).result, k).toEqual({ kind: "cancel" });
    }
  });

  test("a letter typed with Shift or Caps Lock is that letter, as for link hints", () => {
    const s = startTabLabels(["t1", "t2", "t3"], "asdf");
    expect(tabLabelKey(s, key("shift+s")).result).toEqual({ kind: "select", tabId: "t2" });
    const ids = Array.from({ length: 12 }, (_, i) => `t${i + 1}`);
    const many = startTabLabels(ids, "asdfghjkl");
    const two = many.labels.find((l) => l.label.length === 2) as { label: string; tabId: string };
    const first = tabLabelKey(many, key(`shift+${two.label[0]}`));
    expect(first.result).toEqual({ kind: "narrow" });
    expect(tabLabelKey(first.state, key(`shift+${two.label[1]}`)).result).toEqual({
      kind: "select",
      tabId: two.tabId,
    });
  });

  test("Backspace takes back the last letter typed (decision 12)", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `t${i + 1}`);
    const s = startTabLabels(ids, "asdfghjkl");
    const two = s.labels.find((l) => l.label.length === 2) as { label: string; tabId: string };
    const one = tabLabelKey(s, key(two.label[0] ?? ""));
    const back = tabLabelKey(one.state, key("backspace"));
    expect(back.result).toEqual({ kind: "narrow" });
    expect(back.state.typed).toBe("");
    expect(tabLabelKey(back.state, key("backspace")).result).toEqual({ kind: "cancel" });
  });

  test("labels draw the letters still to type", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `t${i + 1}`);
    const entries = tabLineEntries(rows(12, 1), []);
    let s = startTabLabels(ids, "asdfghjkl");
    const two = s.labels.find((l) => l.label.length === 2) as { label: string; tabId: string };
    ({ state: s } = tabLabelKey(s, key(two.label[0] ?? "")));
    const fit = fitTabLine(entries, { width: 200, nameWidth: 14, labels: s });
    for (const i of fit.items) expect(i.rest).toBe(i.label?.slice(1));
  });

  test("a character of the alphabet that starts no remaining label cancels", () => {
    const s = startTabLabels(["t1", "t2"], "asdf");
    expect(tabLabelKey(s, key("f")).result).toEqual({ kind: "cancel" });
  });
});

describe("labels in a narrow line (decision 13)", () => {
  test("a label keeps its number: when names do not fit, entries are label and number", () => {
    const entries = tabLineEntries(rows(30, 15), []);
    const s = startTabLabels(
      entries.map((e) => e.tabId),
      "asdfghjkl",
    );
    const fit = fitTabLine(entries, { width: 60, nameWidth: 14, labels: s });
    expect(fit.items.length).toBeGreaterThan(0);
    for (const i of fit.items) {
      expect(i.name).toBe("");
      expect(i.label).not.toBeNull();
      expect(lineWidth({ items: [i], before: 0, after: 0 })).toBe(
        2 + (i.rest?.length ?? 0) + 1 + String(i.number).length,
      );
    }
    expect(fit.before).toBe(0);
    expect(fit.items[0]?.number).toBe(1);
  });

  test.each([
    [30, 40],
    [30, 60],
    [30, 110],
    [120, 40],
    [120, 60],
    [120, 110],
  ])("%i tabs at %i columns: the tabs one letter away come first", (n, width) => {
    const entries = tabLineEntries(rows(n, Math.ceil(n / 2)), []);
    const start = startTabLabels(
      entries.map((e) => e.tabId),
      "asdfghjkl",
    );
    for (const { tabId, label } of start.labels) {
      let s = start;
      for (const c of label.slice(0, -1)) ({ state: s } = tabLabelKey(s, key(c)));
      const fit = fitTabLine(entries, { width, nameWidth: 14, labels: s });
      const matching = s.labels.filter((l) => l.label.startsWith(s.typed));
      expect(fit.before).toBe(0);
      expect(fit.items[0]?.tabId).toBe(matching[0]?.tabId);
      expect(lineWidth(fit)).toBeLessThanOrEqual(width);
      const shown = fit.items.some((i) => i.tabId === tabId);
      if (width >= 110) {
        // Wide enough for every tab one letter away with its number: each is in view.
        expect(shown, `${label} after "${s.typed}"`).toBe(true);
      } else if (!shown) {
        // Narrower: only tabs one letter away (closer than this one) may take the room.
        expect(
          fit.items.every((i) => i.rest?.length === 1),
          `${label} after "${s.typed}"`,
        ).toBe(true);
      }
    }
  });

  test("any names, count, width and typed prefix: only matching tabs from the first, counts add up, never wider, full", async () => {
    await fc.assert(
      fc.property(
        fc.array(tabArb, { minLength: 1, maxLength: 300 }),
        fc.integer({ min: 30, max: 300 }),
        fc.integer({ min: 4, max: 60 }),
        fc.nat(),
        fc.nat(),
        (tabs, width, nameWidth, pick, which) => {
          const count = tabs.length;
          const entries = entriesOf(tabs, (pick % count) + 1);
          let s = startTabLabels(
            entries.map((e) => e.tabId),
            "asdfghjkl",
          );
          const target = s.labels[which % count]?.label ?? "";
          for (const c of target.slice(0, which % target.length)) {
            ({ state: s } = tabLabelKey(s, key(c)));
          }
          const left = s.labels.filter((l) => l.label.startsWith(s.typed)).length;
          const fit = fitTabLine(entries, { width, nameWidth, labels: s });
          expect(fit.before + fit.items.length + fit.after).toBe(left);
          expect(fit.items.every((i) => i.label?.startsWith(s.typed))).toBe(true);
          expect(lineWidth(fit)).toBeLessThanOrEqual(width);
          expect(fit.before).toBe(0);
          expectMaximal(entries, fit, width, nameWidth, s);
        },
      ),
    );
  });

  // A complexity check (budget.ts): a fit is linear in the tabs, so 3000 take milliseconds where
  // a quadratic one took seconds.
  test("a fit is linear in the tabs, with labels too", () => {
    const entries = tabLineEntries(
      rows(3000, 1500, (n) => `a page title number ${n}`),
      [],
    );
    const s = startTabLabels(
      entries.map((e) => e.tabId),
      "asdfghjkl",
    );
    const start = performance.now();
    for (let i = 0; i < 5; i++) {
      fitTabLine(entries, { width: 120, nameWidth: 14 });
      fitTabLine(entries, { width: 120, nameWidth: 14, labels: s });
    }
    expect(performance.now() - start).toBeLessThan(budget(1000));
  });
});

// Ten tabs and more: two- and three-digit numbers, and labels of two letters.
describe("many tabs", () => {
  test.each([[30], [120]])("%i tabs: numbers past 9 counted in full, the current in view", (n) => {
    for (const current of [1, 12, Math.ceil(n / 2), n]) {
      const fit = fitTabLine(tabLineEntries(rows(n, current), []), { width: 100, nameWidth: 14 });
      expect(fit.items.some((i) => i.current && i.number === current)).toBe(true);
      expect(fit.before + fit.items.length + fit.after).toBe(n);
      expect(lineWidth(fit)).toBeLessThanOrEqual(100);
    }
    // " 120 tab 120 " is 13 columns: three digits, a space, the name, and the padding.
    const [only] = fitTabLine(tabLineEntries([row(120, "tab 120", { active: true })], []), {
      width: 100,
      nameWidth: 14,
    }).items;
    expect(only && lineWidth({ items: [only], before: 0, after: 0 })).toBe(13);
  });

  test.each([[30], [120]])(
    "%i tabs: every tab has a label, and typing it reaches that tab, hidden or not",
    (n) => {
      const entries = tabLineEntries(rows(n, 1), []);
      const start = startTabLabels(
        entries.map((e) => e.tabId),
        "asdfghjkl",
      );
      expect(new Set(start.labels.map((l) => l.label)).size).toBe(n);
      // Prefix-free labels as link hints have them: two letters for 30, three for 120 (9 letters).
      const longest = Math.max(...start.labels.map((l) => l.label.length));
      expect(longest).toBe(n > 81 ? 3 : 2);
      const first = fitTabLine(entries, { width: 80, nameWidth: 14, labels: start });
      expect(first.before + first.items.length + first.after).toBe(n);
      // Every seventh tab and the last, so each first letter and the hidden end are covered.
      const sample = start.labels.filter((_, i) => i % 7 === 0 || i === n - 1);
      for (const { tabId, label } of sample) {
        let s = start;
        let result: ReturnType<typeof tabLabelKey>["result"] = { kind: "narrow" };
        for (const c of label) {
          ({ state: s, result } = tabLabelKey(s, key(c)));
          if (result.kind !== "select") {
            // After each character the line holds only the tabs still matching, scrolled in.
            const fit = fitTabLine(entries, { width: 80, nameWidth: 14, labels: s });
            const left = s.labels.filter((l) => l.label.startsWith(s.typed)).length;
            expect(fit.before + fit.items.length + fit.after).toBe(left);
            expect(fit.items.every((i) => i.label?.startsWith(s.typed))).toBe(true);
          }
        }
        expect(result).toEqual({ kind: "select", tabId });
      }
    },
  );
});

describe("{N}gb", () => {
  test("a number within the workspace's tabs is fine, 12 of 120 too", () => {
    expect(tabCountRefusal(1, 3)).toBeNull();
    expect(tabCountRefusal(12, 120)).toBeNull();
    expect(tabCountRefusal(120, 120)).toBeNull();
  });

  test("past the last tab: a notice that says how many there are", () => {
    expect(tabCountRefusal(12, 5)).toBe("no tab 12: this workspace has 5 tabs");
    expect(tabCountRefusal(2, 1)).toBe("no tab 2: this workspace has 1 tab");
  });
});

describe("types", () => {
  test("entries are plain data", () => {
    const e: TabLineEntry = tabLineEntries([row(1, "x", { active: true })], [])[0] as TabLineEntry;
    expect(Object.isFrozen(e)).toBe(true);
  });
});

describe("fitTabLine, widths and labels: exact edges", () => {
  const pages = (count: number, current: number) =>
    tabLineEntries(
      rows(count, current, (n) => `example page ${n}`),
      [],
    );
  const shown = (fit: TabLineFit) => fit.items.map((i) => i.number);

  test("a name exactly as wide as nameWidth is whole; one column shows its first letter", () => {
    const entries = tabLineEntries([row(1, "abcdef", { active: true }), row(2, "xyz")], []);
    expect(fitTabLine(entries, { width: 200, nameWidth: 6 }).items.map((i) => i.name)).toEqual([
      "abcdef",
      "xyz",
    ]);
    expect(fitTabLine(entries, { width: 200, nameWidth: 1 }).items.map((i) => i.name)).toEqual([
      "a",
      "x",
    ]);
  });

  test("a tab in a pane takes a column for its mark; the hidden counts take theirs", () => {
    const item = { number: 7, name: "", pane: false, playing: false };
    expect(itemWidth(item)).toBe(3);
    expect(itemWidth({ ...item, pane: true })).toBe(4);
    expect(itemWidth({ ...item, playing: true })).toBe(5);
    expect(lineWidth({ items: [], before: 2, after: 13 })).toBe(3 + 4);
  });

  test("without labels an entry's label is null", () => {
    const [item] = fitTabLine(tabLineEntries([row(1, "a", { active: true })], []), {
      width: 200,
      nameWidth: 14,
    }).items;
    expect(item).toHaveProperty("label", null);
  });

  test("labels shown: the names get the widest width that fits, up to the line's last column", () => {
    const entries = tabLineEntries(
      rows(5, 3, (n) => `abcdefghij${n}`),
      [],
    );
    const labels = startTabLabels(
      entries.map((e) => e.tabId),
      "asdf",
    );
    const names = (width: number) =>
      fitTabLine(entries, { width, nameWidth: 14, labels }).items.map((i) => i.name);
    // Two columns a name, each with its space: exactly 42 columns.
    expect(names(42)).toEqual(Array(5).fill("a…"));
    expect(lineWidth(fitTabLine(entries, { width: 42, nameWidth: 14, labels }))).toBe(42);
    expect(names(41)).toEqual(Array(5).fill("a"));
    expect(names(60)).toEqual(Array(5).fill("abcd…"));
  });

  test("a hold that fits exactly, with a one-digit count on each side, is kept", () => {
    const fit = fitTabLine(pages(12, 4), {
      width: 60,
      nameWidth: 14,
      hold: { first: "t2", last: "t4" },
    });
    expect(shown(fit)).toEqual([2, 3, 4]);
    expect([fit.before, fit.after, lineWidth(fit)]).toEqual([1, 8, 60]);
  });

  test("a hold that starts at the current tab is kept", () => {
    const fit = fitTabLine(pages(12, 4), {
      width: 60,
      nameWidth: 14,
      hold: { first: "t4", last: "t6" },
    });
    expect(shown(fit)).toEqual([4, 5, 6]);
  });

  test("a hold from the first tab is kept", () => {
    const fit = fitTabLine(pages(12, 3), {
      width: 57,
      nameWidth: 14,
      hold: { first: "t1", last: "t3" },
    });
    expect(shown(fit)).toEqual([1, 2, 3]);
  });

  test("a hold is dropped when the current tab is before it", () => {
    const hold = { first: "t3", last: "t5" };
    const fit = fitTabLine(pages(12, 2), { width: 60, nameWidth: 14, hold });
    expect(shown(fit)).toContain(2);
    expect(fit).toEqual(fitTabLine(pages(12, 2), { width: 60, nameWidth: 14 }));
  });

  test("too narrow for the current tab: its name keeps the room left, one column or none", () => {
    const entries = tabLineEntries([row(1, "abcdef"), row(2, "page", { active: true })], []);
    // " 1 " is hidden as ‹1 (3 columns); " 2 " and the space before the name take 4.
    const at = (width: number) => fitTabLine(entries, { width, nameWidth: 14 }).items[0]?.name;
    expect(at(8)).toBe("p");
    expect(at(7)).toBe("");
    expect(at(5)).toBe("");
  });

  test("the last tab joins the run when it fits with no count after it", () => {
    // ‹2 (3 columns), " 3 tab 3 " and " 4 tab 4 " (9 each): 21 columns, with no 1› after them.
    const fit = fitTabLine(tabLineEntries(rows(4, 3), []), { width: 21, nameWidth: 14 });
    expect([fit.before, shown(fit), fit.after]).toEqual([2, [3, 4], 0]);
  });

  test("a hold that fits only without its hidden counts' marks is dropped", () => {
    // The run t2 to t4 with ‹1 and 8› takes 60 columns (above); at 59 it cannot be kept, and the
    // line fits around the current tab as it would without a hold.
    const hold = { first: "t2", last: "t4" };
    const fit = fitTabLine(pages(12, 4), { width: 59, nameWidth: 14, hold });
    expect(lineWidth(fit)).toBeLessThanOrEqual(59);
    expect(fit).toEqual(fitTabLine(pages(12, 4), { width: 59, nameWidth: 14 }));
  });

  test("while labels show, an entry takes columns for the letters still to type, not the typed ones", () => {
    const item = { number: 7, name: "", pane: false, playing: false };
    // " s 7 ": the label "as" after typing "a".
    expect(itemWidth({ ...item, label: "as", rest: "s" })).toBe(5);
    expect(itemWidth({ ...item, label: "as", rest: "as" })).toBe(6);
    expect(itemWidth({ ...item, label: null })).toBe(3);
  });

  test("the run grows by its right neighbour's width, not its left one's", () => {
    const entries = tabLineEntries(
      [row(1, "a"), row(2, "b", { active: true }), row(3, "a much longer page name")],
      [],
    );
    const fit = fitTabLine(entries, { width: 14, nameWidth: 30 });
    expect(shown(fit)).toEqual([1, 2]);
    expect(lineWidth(fit)).toBeLessThanOrEqual(14);
  });
});

describe("gb labels: exact edges", () => {
  test("Backspace takes back one letter of several typed", () => {
    const ids = Array.from({ length: 16 }, (_, i) => `t${i + 1}`);
    let s = startTabLabels(ids, "as");
    for (const c of "sas") ({ state: s } = tabLabelKey(s, key(c)));
    expect(s.typed).toBe("sas");
    expect(tabLabelKey(s, key("backspace")).state.typed).toBe("sa");
  });

  test("the one label left is selected only once it is typed whole", () => {
    const s = {
      chars: "abc",
      typed: "",
      labels: [
        { tabId: "t1", label: "ab" },
        { tabId: "t2", label: "c" },
      ],
    };
    const one = tabLabelKey(s, key("a"));
    expect(one.result).toEqual({ kind: "narrow" });
    expect(tabLabelKey(one.state, key("b")).result).toEqual({ kind: "select", tabId: "t1" });
  });

  test("a key whose name spells a label cancels: the up arrow never selects the tab labelled up", () => {
    const s = startTabLabels(["t1", "t2", "t3", "t4"], "up");
    expect(s.labels.map((l) => l.label)).toContain("up");
    expect(tabLabelKey(s, key("up"))).toEqual({ state: s, result: { kind: "cancel" } });
    // Typed one letter at a time, the same label selects its tab.
    const one = tabLabelKey(s, key("u"));
    expect(tabLabelKey(one.state, key("p")).result).toEqual({ kind: "select", tabId: "t2" });
  });

  test("no tab 0, and gb's labels are drawn upper case, as link hints' are", () => {
    expect(tabCountRefusal(0, 3)).toBe("no tab 0: this workspace has 3 tabs");
    expect(tabLabelCase()).toBe("upper");
  });
});
