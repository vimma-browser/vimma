/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The tab line (docs/specs/tab-line.md) as plain data: which tabs it lists, how they fit a width
 * in columns, and `gb`'s labels. The host renders it (ui/tabline.mjs); no HTML here.
 */
import { hintLabelCase, hintLabels } from "../page/hints.mjs";
import { textWidth } from "../text/textwidth.mjs";
import { truncate } from "./statusbar.mjs";
import { temporaryMarker } from "../workspaces/tempcontainers.mjs";

/** @import { Chord } from "../keys/keys.mjs" */
/** @import { Mode } from "../keys/modes.mjs" */

/** @import { TabLineSetting } from "../config/defaults.mjs" */

/**
 * One tab of the line, before it is fitted. `asleep`: drawn muted, in the same columns
 * (docs/specs/tab-sleep.md, behaviour 14). `temporary`: its temporary container's number, drawn
 * `tmp1` before the name (docs/specs/temporary-containers.md decision 16); only on such a tab.
 * @typedef {{ readonly tabId: string, readonly number: number, readonly name: string,
 *   readonly current: boolean, readonly playing: boolean, readonly pane: boolean,
 *   readonly asleep: boolean, readonly temporary?: number }} TabLineEntry
 */
/**
 * One drawn entry: `name` cut to fit ("" for none); while gb's labels show, `label` the whole
 * label and `rest` the letters still to type, which are what is drawn.
 * @typedef {{ readonly tabId: string, readonly number: number, readonly name: string,
 *   readonly current: boolean, readonly playing: boolean, readonly pane: boolean,
 *   readonly asleep: boolean, readonly temporary?: number, readonly label: string | null,
 *   readonly rest?: string }} TabLineItem
 */
/**
 * What the line draws: the entries in view and how many tabs are hidden on each side.
 * @typedef {{ items: TabLineItem[], before: number, after: number }} TabLineFit
 */
/**
 * A gb session: each tab's label in tab order, and the characters typed so far.
 * @typedef {{ readonly chars: string, readonly typed: string,
 *   readonly labels: readonly { readonly tabId: string, readonly label: string }[] }} TabLineLabels
 */
/**
 * @typedef {{ kind: "narrow" } | { kind: "select", tabId: string } | { kind: "cancel" }}
 *   TabLabelResult
 */
/**
 * The first and last tab of a run the line keeps while the pointer is over it
 * (docs/specs/tab-line-mouse.md decision 10).
 * @typedef {{ readonly first: string, readonly last: string }} TabLineHold
 */
/**
 * A press on the line (docs/specs/tab-line-mouse.md): the tab whose entry is under it, or null;
 * the DOM button; the platform's click count (`MouseEvent.detail`); the current tab; the mode;
 * and the tab the last first press landed on.
 * @typedef {{ tabId: string | null, button: number, detail: number, current: string | null,
 *   mode: Mode, armed: string | null }} TabLinePressInput
 */
/**
 * @typedef {{ kind: "none" } | { kind: "select", tabId: string } | { kind: "close", tabId: string }}
 *   TabLinePressEffect
 */

/**
 * Whether the line is drawn: `always`, `auto` with two tabs or more, and while gb's labels show,
 * whatever the setting (decision 14).
 * @param {TabLineSetting} setting
 * @param {number} count  the workspace's tabs
 * @param {boolean} [labelling]
 */
export function tabLineShown(setting, count, labelling = false) {
  if (labelling) return true;
  if (setting === "always") return true;
  return setting === "auto" && count >= 2;
}

/**
 * The setting `:tabline` writes: off where the line is drawn, always where it is not, so the
 * command always changes what is seen (decision 6).
 * @param {boolean} drawn
 * @returns {TabLineSetting}
 */
export function nextTabLineSetting(drawn) {
  return drawn ? "off" : "always";
}

/**
 * The line's entries from the side panel's rows (core sidepanel.mjs openPanel), so the numbers,
 * names and tabs are the panel's (decision 7).
 * @param {readonly { tabId: string, number: number, display: string, active: boolean,
 *   playing: boolean, asleep?: boolean, temporary?: number }[]} rows
 * @param {readonly string[]} panes  the shown split's tabs
 * @returns {TabLineEntry[]}
 */
export function tabLineEntries(rows, panes) {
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
    }),
  );
}

/** Printable ASCII: one column a character, so no grapheme segmenting is needed. */
const ASCII = /^[\x20-\x7e]*$/;

/** @param {string} text */
const columns = (text) => (ASCII.test(text) ? text.length : textWidth(text));

/**
 * `text` cut to `width` columns with one ellipsis (statusbar.mjs truncate), the ASCII case
 * without segmenting.
 * @param {string} text
 * @param {number} width
 */
function cut(text, width) {
  if (!ASCII.test(text)) return truncate(text, width, "end");
  if (text.length <= width) return text;
  return width <= 1 ? text.slice(0, width) : `${text.slice(0, width - 1)}…`;
}

/**
 * The columns of an entry but its name: a column of padding on each side, the label's letters
 * still to type and a space, the number, the pane mark, a space before a temporary tab's marker
 * and the marker, a space before ♪ and ♪. The marker is fixed, so a cut name never hides it.
 * @param {{ number: number, pane: boolean, playing: boolean, label?: string | null,
 *   rest?: string, temporary?: number }} item
 */
function fixedWidth(item) {
  const shown = item.rest ?? item.label ?? "";
  const label = columns(shown);
  return (
    2 +
    (shown ? label + 1 : 0) +
    String(item.number).length +
    (item.pane ? 1 : 0) +
    (item.temporary ? temporaryMarker(item.temporary).length + 1 : 0) +
    (item.playing ? 2 : 0)
  );
}

/**
 * One entry's columns; the name takes a space before it.
 * @param {{ number: number, name: string, pane: boolean, playing: boolean,
 *   label?: string | null, rest?: string, temporary?: number }} item
 */
export function itemWidth(item) {
  return fixedWidth(item) + (item.name ? 1 + columns(item.name) : 0);
}

/** A hidden count's mark, `‹n` or `n›`, with the space after or before it. @param {number} n */
const markWidth = (n) => (n > 0 ? String(n).length + 2 : 0);

/**
 * The columns a fitted line takes.
 * @param {TabLineFit} fit
 */
export function lineWidth(fit) {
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
 * @param {readonly TabLineEntry[]} entries
 * @param {{ width: number, nameWidth: number, labels?: TabLineLabels | null,
 *   hold?: TabLineHold | null }} options
 * @returns {TabLineFit}
 */
export function fitTabLine(entries, { width, nameWidth, labels = null, hold = null }) {
  /** @type {Map<string, string>} */
  const labelOf = new Map();
  let list = entries;
  if (labels) {
    for (const l of labels.labels) {
      if (l.label.startsWith(labels.typed)) labelOf.set(l.tabId, l.label);
    }
    list = entries.filter((e) => labelOf.has(e.tabId));
  }
  const n = list.length;
  if (!n) return { items: [], before: 0, after: 0 };
  const label = (/** @type {TabLineEntry} */ e) => labelOf.get(e.tabId) ?? null;
  const typed = labels ? labels.typed.length : 0;
  /** @type {(e: TabLineEntry) => { label: string | null, rest?: string }} */
  const labelled = (e) => {
    const l = label(e);
    return l === null ? { label: null } : { label: l, rest: l.slice(typed) };
  };
  const fixed = list.map((e) => fixedWidth({ ...e, ...labelled(e) }));
  const names = list.map((e) => columns(e.name));
  // A name cut to `w` columns takes at most `w`, and a space before it.
  const nameCols = (/** @type {number} */ i, /** @type {number} */ w) => {
    const c = Math.min(/** @type {number} */ (names[i]), w);
    return c > 0 ? c + 1 : 0;
  };
  const total = (/** @type {number} */ w) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += /** @type {number} */ (fixed[i]) + nameCols(i, w);
    return sum;
  };
  /** @param {number} a @param {number} b @param {number} w */
  const make = (a, b, w) =>
    list.slice(a, b + 1).map((e) =>
      Object.freeze({
        ...e,
        name: w <= 0 ? "" : cut(e.name, w),
        ...labelled(e),
      }),
    );
  if (total(nameWidth) <= width) return { items: make(0, n - 1, nameWidth), before: 0, after: 0 };

  let w = nameWidth;
  /** @type {number[]} */
  let widths;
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
      return { items: make(0, n - 1, lo), before: 0, after: 0 };
    }
    w = 0;
    widths = /** @type {number[]} */ (fixed);
  } else {
    widths = list.map((_, i) => /** @type {number} */ (fixed[i]) + nameCols(i, w));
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
      for (let i = a; i <= b; i++) sum += /** @type {number} */ (widths[i]);
      if (sum + markWidth(a) + markWidth(n - 1 - b) <= width) {
        return { items: make(a, b, w), before: a, after: n - 1 - b };
      }
    }
  }
  let a = current;
  let b = current;
  let sum = /** @type {number} */ (widths[current]);
  const fits = (/** @type {number} */ s, /** @type {number} */ x, /** @type {number} */ y) =>
    s + markWidth(x) + markWidth(n - 1 - y) <= width;
  if (!fits(sum, a, b)) {
    // Too narrow for the current tab's whole entry: its name is cut further, as the last resort.
    const [only] = make(current, current, w);
    const fit = {
      items: [/** @type {TabLineItem} */ (only)],
      before: current,
      after: n - 1 - current,
    };
    const room = width - (lineWidth(fit) - (only?.name ? columns(only.name) : 0));
    const name = only && room >= 1 ? cut(entriesName(list, current), room) : "";
    return { ...fit, items: [Object.freeze({ .../** @type {TabLineItem} */ (only), name })] };
  }
  for (;;) {
    const right = b + 1 < n && fits(sum + /** @type {number} */ (widths[b + 1]), a, b + 1);
    if (right) sum += /** @type {number} */ (widths[++b]);
    const left = a > 0 && fits(sum + /** @type {number} */ (widths[a - 1]), a - 1, b);
    if (left) sum += /** @type {number} */ (widths[--a]);
    if (!right && !left) break;
  }
  return { items: make(a, b, w), before: a, after: n - 1 - b };
}

/** The modes in which a press on the line acts: no surface of Vimma's holds the keyboard. */
const PRESS_MODES = new Set(["normal", "insert", "visual", "element"]);
const NONE = Object.freeze({ kind: /** @type {const} */ ("none") });

/**
 * What a press on the tab line does (docs/specs/tab-line-mouse.md): the primary button's first
 * press on an entry selects its tab and arms it; the second press of a double press (the
 * platform's click count of 2) closes the armed tab when it lands on that tab's entry and that
 * tab is current. Anything else does nothing and disarms: another button, a third press, a press
 * off the entries, and any press while a surface holds the keyboard (decisions 8, 11, 15, 16).
 * @param {TabLinePressInput} press
 * @returns {{ effect: TabLinePressEffect, armed: string | null }}
 */
export function tabLinePress({ tabId, button, detail, current, mode, armed }) {
  if (button !== 0 || tabId === null || !PRESS_MODES.has(mode))
    return { effect: NONE, armed: null };
  if (detail <= 1) {
    const effect = tabId === current ? NONE : Object.freeze({ kind: "select", tabId });
    return { effect: /** @type {TabLinePressEffect} */ (effect), armed: tabId };
  }
  if (detail === 2 && armed === tabId && current === tabId) {
    return { effect: Object.freeze({ kind: /** @type {const} */ ("close"), tabId }), armed: null };
  }
  return { effect: NONE, armed: null };
}

/** @param {readonly TabLineEntry[]} list @param {number} i */
const entriesName = (list, i) => /** @type {TabLineEntry} */ (list[i]).name;

/**
 * gb's labels: one per tab, in tab order, from `[modal] hint_chars` (decision 12).
 * @param {readonly string[]} tabIds
 * @param {string} chars
 * @returns {TabLineLabels}
 */
export function startTabLabels(tabIds, chars) {
  const labels = hintLabels(tabIds.length, chars);
  return Object.freeze({
    chars,
    typed: "",
    labels: Object.freeze(
      tabIds.map((tabId, i) => Object.freeze({ tabId, label: /** @type {string} */ (labels[i]) })),
    ),
  });
}

const CANCEL = Object.freeze({ kind: /** @type {const} */ ("cancel") });
const NARROW = Object.freeze({ kind: /** @type {const} */ ("narrow") });

/**
 * One key while gb's labels show: the next character of a label narrows, a whole label selects
 * its tab, Backspace takes back the last character (and cancels with none typed), and any other
 * key cancels, Esc and chords included (decision 12). A letter typed with Shift or Caps Lock is
 * that letter, as for link hints: it arrives lower case with `shift` set (keys.mjs normaliseKey).
 * @param {TabLineLabels} state
 * @param {Chord} chord
 * @returns {{ state: TabLineLabels, result: TabLabelResult }}
 */
export function tabLabelKey(state, chord) {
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
 * null when it has.
 * @param {number} n
 * @param {number} count  the workspace's tabs
 * @returns {string | null}
 */
export function tabCountRefusal(n, count) {
  if (n >= 1 && n <= count) return null;
  return `no tab ${n}: this workspace has ${count} ${count === 1 ? "tab" : "tabs"}`;
}

/**
 * The case gb's labels are drawn in: the link hints' rule (core hints.mjs hintLabelCase) for a
 * label that ignores the case typed, upper case, so the two kinds of label read alike.
 * @returns {"lower" | "upper"}
 */
export function tabLabelCase() {
  return hintLabelCase("hint.follow");
}
