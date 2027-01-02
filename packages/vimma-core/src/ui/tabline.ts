/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The tab line (docs/specs/tab-line.md) as plain data: which tabs it lists, how they fit a width
 * in columns, and `gb`'s labels. The host renders it (ui/tabline.mts); no HTML here.
 */
import { hintLabelCase, hintLabels } from "../page/hints.ts";
import { textWidth } from "../text/textwidth.ts";
import { truncate } from "./statusbar.ts";
import { temporaryMarker } from "../workspaces/tempcontainers.ts";
import { AGENT_GLYPH } from "../agent/agent.ts";
import { CHECKPOINT_GLYPH } from "../agent/agent-prompt.ts";

import type { Chord } from "../keys/keys.ts";
import type { Mode } from "../keys/modes.ts";

import { TABLINE_WIDTH } from "../config/defaults.ts";
import type { TabLineSetting, TabLineWidth } from "../config/defaults.ts";

/**
 * One tab of the line, before it is fitted. `asleep`: drawn muted, in the same columns
 * (docs/specs/tab-sleep.md, behaviour 14). `temporary`: its temporary container's number, drawn
 * `tmp1` before the name (docs/specs/temporary-containers.md decision 16); only on such a tab.
 * `agent`: an agent acts in the tab, or did in the last 3 s, drawn `◇` before the name
 * (docs/specs/agent-browser-parity.md behaviour 13); only on such a tab. `handed`: an agent
 * handed the tab to the user, who has not selected it since, drawn `▲` in place of `◇`
 * (docs/specs/agent-one-question.md behaviour 7). `color`: the tab colour its number and name are
 * drawn in, taking no column (docs/specs/tab-colors.md, behaviour 5); only on a coloured tab.
 */
export type TabLineEntry = {
  readonly tabId: string;
  readonly number: number;
  readonly name: string;
  readonly current: boolean;
  readonly playing: boolean;
  readonly pane: boolean;
  readonly asleep: boolean;
  readonly temporary?: number;
  readonly agent?: true;
  readonly handed?: true;
  readonly color?: string;
};
/**
 * One drawn entry: `name` cut to fit ("" for none); while gb's labels show, `label` the whole
 * label and `rest` the letters still to type, which are what is drawn.
 */
export type TabLineItem = TabLineEntry & {
  readonly label: string | null;
  readonly rest?: string;
};
/** What the line draws: the entries in view and how many tabs are hidden on each side. */
export type TabLineFit = { items: TabLineItem[]; before: number; after: number };
/** A gb session: each tab's label in tab order, and the characters typed so far. */
export type TabLineLabels = {
  readonly chars: string;
  readonly typed: string;
  readonly labels: readonly { readonly tabId: string; readonly label: string }[];
};
export type TabLabelResult =
  { kind: "narrow" } | { kind: "select"; tabId: string } | { kind: "cancel" };
/**
 * The first and last tab of a run the line keeps while the pointer is over it
 * (docs/specs/tab-line-mouse.md decision 10).
 */
export type TabLineHold = { readonly first: string; readonly last: string };
/**
 * A press on the line (docs/specs/tab-line-mouse.md): the tab whose entry is under it, or null;
 * the DOM button; the platform's click count (`MouseEvent.detail`); the current tab; the mode;
 * and the tab the last first press landed on.
 */
export type TabLinePressInput = {
  tabId: string | null;
  button: number;
  detail: number;
  current: string | null;
  mode: Mode;
  armed: string | null;
};
export type TabLinePressEffect =
  { kind: "none" } | { kind: "select"; tabId: string } | { kind: "close"; tabId: string };
/** The parts of an entry its fixed columns depend on. */
type FixedParts = {
  number: number;
  pane: boolean;
  playing: boolean;
  label?: string | null;
  rest?: string;
  temporary?: number;
  agent?: true;
  handed?: true;
};
/** The side panel's rows, as far as the line reads them. */
type PanelRows = readonly {
  tabId: string;
  number: number;
  display: string;
  active: boolean;
  playing: boolean;
  asleep?: boolean;
  temporary?: number;
  color?: string;
}[];
type FitOptions = {
  width: number;
  /** `[ui] tabline_width`: each name's columns, or "auto" (issue #2844) */
  nameWidth: TabLineWidth;
  labels?: TabLineLabels | null;
  hold?: TabLineHold | null;
};

/**
 * Whether the line is drawn: `always`, `auto` with two tabs or more, and while gb's labels show,
 * whatever the setting (decision 14). `count` is the workspace's tabs.
 */
export function tabLineShown(setting: TabLineSetting, count: number, labelling = false) {
  if (labelling) return true;
  if (setting === "always") return true;
  return setting === "auto" && count >= 2;
}

/**
 * The setting `:tabline` writes: off where the line is drawn, always where it is not, so the
 * command always changes what is seen (decision 6).
 */
export function nextTabLineSetting(drawn: boolean): TabLineSetting {
  return drawn ? "off" : "always";
}

/**
 * The line's entries from the side panel's rows (core sidepanel.ts openPanel), so the numbers,
 * names and tabs are the panel's (decision 7). `panes` is the shown split's tabs; `agents`, the
 * tabs an agent acts in (agent-browser-parity behaviour 13); `handed`, the tabs handed to the
 * user (agent-one-question behaviour 7), whose mark replaces the agent's.
 */
export function tabLineEntries(
  rows: PanelRows,
  panes: readonly string[],
  agents: ReadonlySet<string> = new Set(),
  handed: ReadonlySet<string> = new Set(),
): TabLineEntry[] {
  const inPane = new Set(panes);
  return rows.map((r) =>
    Object.freeze({
      tabId: r.tabId,
      number: r.number,
      name: r.display,
      current: r.active,
      playing: r.playing,
      pane: inPane.has(r.tabId),
      asleep: !!r.asleep,
      ...(r.temporary ? { temporary: r.temporary } : {}),
      ...(r.color ? { color: r.color } : {}),
      ...(handed.has(r.tabId)
        ? { handed: true as const }
        : agents.has(r.tabId)
          ? { agent: true as const }
          : {}),
    }),
  );
}

/** Printable ASCII: one column a character, so no grapheme segmenting is needed. */
const ASCII = /^[\x20-\x7e]*$/;

const columns = (text: string) => (ASCII.test(text) ? text.length : textWidth(text));

/**
 * `text` cut to `width` columns with one ellipsis (statusbar.ts truncate), the ASCII case
 * without segmenting.
 */
function cut(text: string, width: number) {
  if (!ASCII.test(text)) return truncate(text, width, "end");
  if (text.length <= width) return text;
  return width <= 1 ? text.slice(0, width) : `${text.slice(0, width - 1)}…`;
}

/**
 * The columns of an entry but its name: a column of padding on each side, the label's letters
 * still to type and a space, the number, the pane mark, a space before a temporary tab's marker
 * and the marker, a space before the agent mark and the mark, a space before ♪ and ♪. The markers
 * are fixed, so a cut name never hides them.
 */
function fixedWidth(item: FixedParts) {
  const shown = item.rest ?? item.label ?? "";
  const label = columns(shown);
  return (
    2 +
    (shown ? label + 1 : 0) +
    String(item.number).length +
    (item.pane ? 1 : 0) +
    (item.temporary ? temporaryMarker(item.temporary).length + 1 : 0) +
    (item.agent ? columns(AGENT_GLYPH) + 1 : 0) +
    (item.handed ? columns(CHECKPOINT_GLYPH) + 1 : 0) +
    (item.playing ? 2 : 0)
  );
}

/**
 * One entry's columns; the name takes a space before it.
 */
export function itemWidth(item: FixedParts & { name: string }) {
  return fixedWidth(item) + (item.name ? 1 + columns(item.name) : 0);
}

/** A hidden count's mark, `‹n` or `n›`, with the space after or before it. */
const markWidth = (n: number) => (n > 0 ? String(n).length + 2 : 0);

/**
 * The columns a fitted line takes.
 */
export function lineWidth(fit: TabLineFit) {
  let n = markWidth(fit.before) + markWidth(fit.after);
  for (const i of fit.items) n += itemWidth(i);
  return n;
}

/**
 * Fits the entries into `width` columns (decision 10): every entry when they fit; else the run
 * around the current tab, grown a neighbour at a time, right then left, while it fits with the
 * hidden counts' marks. While gb's labels show (decision 13), only the tabs whose label starts
 * with what was typed are listed, each drawing the letters still to type; before any of them is
 * hidden their names shrink, and if the label and number alone do not fit for every tab, the
 * run starts at the first tab listed, since labels go shortest first in tab order: the tabs one
 * key away come first. Each name is measured once and only the drawn ones are
 * cut, so a fit is linear in the tabs.
 * With `hold` and no labels, the run from its first to its last tab is kept while both are listed
 * in that order, the current tab is between them and the run fits (tab-line-mouse decision 10);
 * else the hold is ignored.
 */
export function fitTabLine(
  entries: readonly TabLineEntry[],
  { width, nameWidth: setting, labels = null, hold = null }: FitOptions,
): TabLineFit {
  const labelOf = new Map<string, string>();
  let list = entries;
  if (labels) {
    for (const l of labels.labels) {
      if (l.label.startsWith(labels.typed)) labelOf.set(l.tabId, l.label);
    }
    list = entries.filter((e) => labelOf.has(e.tabId));
  }
  const n = list.length;
  if (!n) return { items: [], before: 0, after: 0 };
  const label = (e: TabLineEntry) => labelOf.get(e.tabId) ?? null;
  const typed = labels ? labels.typed.length : 0;
  const labelled = (e: TabLineEntry): { label: string | null; rest?: string } => {
    const l = label(e);
    return l === null ? { label: null } : { label: l, rest: l.slice(typed) };
  };
  const fixed = list.map((e) => fixedWidth({ ...e, ...labelled(e) }));
  const names = list.map((e) => columns(e.name));
  // A name cut to `w` columns takes at most `w`, and a space before it.
  const nameCols = (i: number, w: number) => {
    const c = Math.min(names[i]!, w);
    return c > 0 ? c + 1 : 0;
  };
  const total = (w: number) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += fixed[i]! + nameCols(i, w);
    return sum;
  };
  const make = (a: number, b: number, w: number) =>
    list.slice(a, b + 1).map((e) =>
      Object.freeze({
        ...e,
        name: w <= 0 ? "" : cut(e.name, w),
        ...labelled(e),
      }),
    );
  // "auto" (issue #2844): the widest names that let every entry fit, found by bisection as the
  // total only grows with the width, and never fewer columns than the default, below which the
  // line scrolls as under the default rather than cut every name to a few letters.
  let nameWidth = setting === "auto" ? TABLINE_WIDTH.default : setting;
  if (setting === "auto" && total(nameWidth) <= width) {
    let hi = Math.max(nameWidth, ...names);
    while (nameWidth < hi) {
      const mid = (nameWidth + hi + 1) >> 1;
      if (total(mid) <= width) nameWidth = mid;
      else hi = mid - 1;
    }
  }
  // Stryker disable next-line ArithmeticOperator: slice stops at the list's end
  if (total(nameWidth) <= width) return { items: make(0, n - 1, nameWidth), before: 0, after: 0 };

  let w: number = nameWidth;
  let widths: number[];
  if (labels) {
    // Every label in view first: the names give way (the widest that fits, by bisection, as the
    // total only grows with the width); the label and the number always stay together, so an
    // entry still says which tab it is.
    if (total(0) <= width) {
      let lo = 0;
      let hi = nameWidth;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (total(mid) <= width) lo = mid;
        else hi = mid - 1;
      }
      // Stryker disable next-line ArithmeticOperator: slice stops at the list's end
      return { items: make(0, n - 1, lo), before: 0, after: 0 };
    }
    w = 0;
    widths = fixed;
  } else {
    widths = list.map((_, i) => fixed[i]! + nameCols(i, w));
  }

  // The run around the current tab, or while labelling from the first tab listed; grown with a
  // running sum.
  const current = labels
    ? 0
    : Math.max(
        0,
        list.findIndex((e) => e.current),
      );
  if (hold && !labels) {
    const a = list.findIndex((e) => e.tabId === hold.first);
    const b = list.findIndex((e) => e.tabId === hold.last);
    if (a >= 0 && a <= current && current <= b) {
      let sum = 0;
      for (let i = a; i <= b; i++) sum += widths[i]!;
      if (sum + markWidth(a) + markWidth(n - 1 - b) <= width) {
        return { items: make(a, b, w), before: a, after: n - 1 - b };
      }
    }
  }
  let a = current;
  let b = current;
  let sum = widths[current]!;
  const fits = (s: number, x: number, y: number) =>
    s + markWidth(x) + markWidth(n - 1 - y) <= width;
  if (!fits(sum, a, b)) {
    // Too narrow for the current tab's whole entry: its name is cut further, as the last resort.
    const [only] = make(current, current, w);
    const fit = {
      items: [only!],
      before: current,
      after: n - 1 - current,
    };
    // Stryker disable next-line OptionalChaining: the current entry is always in the list
    const room = width - (lineWidth(fit) - (only?.name ? columns(only.name) : 0));
    const name = only && room >= 1 ? cut(entriesName(list, current), room) : "";
    return { ...fit, items: [Object.freeze({ ...only!, name })] };
  }
  for (;;) {
    const right = b + 1 < n && fits(sum + widths[b + 1]!, a, b + 1);
    if (right) sum += widths[++b]!;
    const left = a > 0 && fits(sum + widths[a - 1]!, a - 1, b);
    if (left) sum += widths[--a]!;
    if (!right && !left) break;
  }
  return { items: make(a, b, w), before: a, after: n - 1 - b };
}

/** The modes in which a press on the line acts: no surface of Vimma's holds the keyboard. */
const PRESS_MODES = new Set(["normal", "insert", "visual", "element"]);
const NONE = Object.freeze<{ kind: "none" }>({ kind: "none" });

/**
 * What a press on the tab line does (docs/specs/tab-line-mouse.md): the primary button's first
 * press on an entry selects its tab and arms it; the second press of a double press (the
 * platform's click count of 2) closes the armed tab when it lands on that tab's entry and that
 * tab is current. Anything else does nothing and disarms: another button, a third press, a press
 * off the entries, and any press while a surface holds the keyboard (decisions 8, 11, 15, 16).
 */
export function tabLinePress({ tabId, button, detail, current, mode, armed }: TabLinePressInput): {
  effect: TabLinePressEffect;
  armed: string | null;
} {
  if (button !== 0 || tabId === null || !PRESS_MODES.has(mode))
    return { effect: NONE, armed: null };
  if (detail <= 1) {
    const effect = tabId === current ? NONE : Object.freeze({ kind: "select", tabId });
    return { effect: effect as TabLinePressEffect, armed: tabId };
  }
  if (detail === 2 && armed === tabId && current === tabId) {
    return { effect: Object.freeze({ kind: "close", tabId }), armed: null };
  }
  return { effect: NONE, armed: null };
}

const entriesName = (list: readonly TabLineEntry[], i: number) => list[i]!.name;

/**
 * gb's labels: one per tab, in tab order, from `[modal] hint_chars` (decision 12).
 */
export function startTabLabels(tabIds: readonly string[], chars: string): TabLineLabels {
  const labels = hintLabels(tabIds.length, chars);
  return Object.freeze({
    chars,
    typed: "",
    labels: Object.freeze(tabIds.map((tabId, i) => Object.freeze({ tabId, label: labels[i]! }))),
  });
}

const CANCEL = Object.freeze<{ kind: "cancel" }>({ kind: "cancel" });
const NARROW = Object.freeze<{ kind: "narrow" }>({ kind: "narrow" });

/**
 * One key while gb's labels show: the next character of a label narrows, a whole label selects
 * its tab, Backspace takes back the last character (and cancels with none typed), and any other
 * key cancels, Esc and chords included (decision 12). A letter typed with Shift or Caps Lock is
 * that letter, as for link hints: it arrives lower case with `shift` set (keys.ts normaliseKey).
 */
export function tabLabelKey(
  state: TabLineLabels,
  chord: Chord,
): { state: TabLineLabels; result: TabLabelResult } {
  if (chord.ctrl || chord.alt || chord.meta) return { state, result: CANCEL };
  if (chord.key === "backspace" && !chord.shift) {
    if (!state.typed) return { state, result: CANCEL };
    const next = Object.freeze({ ...state, typed: [...state.typed].slice(0, -1).join("") });
    return { state: next, result: NARROW };
  }
  if ([...chord.key].length !== 1 || !state.chars.includes(chord.key)) {
    return { state, result: CANCEL };
  }
  const typed = state.typed + chord.key;
  const left = state.labels.filter((l) => l.label.startsWith(typed));
  if (!left.length) return { state, result: CANCEL };
  const next = Object.freeze({ ...state, typed });
  const hit = left.length === 1 ? left[0] : undefined;
  if (hit && hit.label === typed) {
    return { state: next, result: Object.freeze({ kind: "select", tabId: hit.tabId }) };
  }
  return { state: next, result: NARROW };
}

/**
 * What `{N}gb` says when the workspace has no tab `n` (docs/specs/tab-line.md decision 15), or
 * null when it has. `count` is the workspace's tabs.
 */
export function tabCountRefusal(n: number, count: number): string | null {
  if (n >= 1 && n <= count) return null;
  return `no tab ${n}: this workspace has ${count} ${count === 1 ? "tab" : "tabs"}`;
}

/**
 * The case gb's labels are drawn in: the link hints' rule (core hints.ts hintLabelCase) for a
 * label that ignores the case typed, upper case, so the two kinds of label read alike.
 */
export function tabLabelCase(): "lower" | "upper" {
  // Stryker disable next-line StringLiteral: every action but hint.follow_new_tab draws upper case
  return hintLabelCase("hint.follow");
}
