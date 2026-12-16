/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Several splits per workspace (docs/specs/multiple-splits.md): a list of pane trees, each with a
 * number from 1 to 9, at most one of them shown. The operations on one tree stay in panes.ts;
 * these choose which tree a tab, a selection or a step reaches. Every operation is pure and
 * returns a new frozen state; a no-op returns the input itself.
 */

import { closePane, createRow, focusPane, leaves, paneOfTab, pickTab, showView } from "./panes.ts";
import type { Panes, PickTab, PickTabOptions } from "./panes.ts";

/**
 * A split: a pane tree of two panes or more, and its number (decision 8). It never carries
 * `hidden`: which split shows is `Splits.shown`.
 */
export type NumberedSplit = Panes & { readonly number: number };
/**
 * `splits` in number order; `shown`, the number of the split on screen (null while a tab in no
 * split shows alone); `last`, the split shown last, which `]s` and `[s` go back to from a lone
 * tab (behaviour 8). Both name a split of the list, or are null.
 */
export type Splits = {
  readonly splits: readonly NumberedSplit[];
  readonly shown: number | null;
  readonly last: number | null;
};
/** `max`: config `[panes] max_splits` (MAX_SPLITS_DEFAULT when not given). */
export type SplitsOptions = { max?: number };

/** Default of config `[panes] max_splits` (decision 7): the picker's digits reach every split. */
export const MAX_SPLITS_DEFAULT = 9;
/** Largest `[panes] max_splits`: one palette colour per split number (decision 11). */
export const MAX_SPLITS_LIMIT = 9;

export type SplitsErrorCode = "bad-max" | "unknown-split" | "bad-tabs";

export class SplitsError extends Error {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare code: SplitsErrorCode;

  constructor(code: SplitsErrorCode, message: string) {
    super(message);
    this.name = "SplitsError";
    this.code = code;
  }
}

const EMPTY: Splits = Object.freeze({ splits: Object.freeze([]), shown: null, last: null });

/** A workspace without splits. */
export function createSplits(): Splits {
  return EMPTY;
}

/** The label a split goes by in the side panel, the picker and the status bar: `S1` to `S9`. */
export function splitLabel(number: number): string {
  return `S${number}`;
}

function checkMax(max: unknown): number {
  if (Number.isInteger(max) && (max as number) >= 1) {
    if ((max as number) <= MAX_SPLITS_LIMIT) return max as number;
  }
  throw new SplitsError(
    "bad-max",
    `max splits must be an integer from 1 to ${MAX_SPLITS_LIMIT}, got ${String(max)}`,
  );
}

function make(splits: readonly NumberedSplit[], shown: number | null, last: number | null): Splits {
  const list = Object.freeze(splits.slice().sort((a, b) => a.number - b.number));
  // Stryker disable next-line ConditionalExpression: no split number is null, so some() refuses it
  const has = (n: number | null) => n !== null && list.some((x) => x.number === n);
  return Object.freeze({
    splits: list,
    shown: has(shown) ? shown : null,
    last: has(last) ? last : null,
  });
}

/** A tree as split `number`, without a `hidden` flag. */
function numbered(panes: Panes, number: number): NumberedSplit {
  return Object.freeze({ ...showView(panes), number });
}

function mustSplit(s: Splits, number: number): NumberedSplit {
  const found = s.splits.find((x) => x.number === number);
  if (!found) throw new SplitsError("unknown-split", `no split ${number}`);
  return found;
}

/** The split that shows `tabId` in one of its panes. */
export function splitOfTab(s: Splits, tabId: string): NumberedSplit | undefined {
  return s.splits.find((x) => paneOfTab(x, tabId) !== undefined);
}

/** The split on screen, if any. */
export function shownSplit(s: Splits): NumberedSplit | undefined {
  // Stryker disable next-line ConditionalExpression: no split number is null, so find() gives
  // undefined as well.
  return s.shown === null ? undefined : s.splits.find((x) => x.number === s.shown);
}

/**
 * A workspace's one pane tree as splits (decision 15: a snapshot or a model from before several
 * splits). A tree of two panes or more is split 1, shown unless it is a hidden view; one pane, or
 * none, is no split.
 */
export function splitsFromPanes(panes: Panes | null | undefined): Splits {
  if (!panes || panes.root.type !== "split") return EMPTY;
  return make([numbered(panes, 1)], panes.hidden === true ? null : 1, 1);
}

/**
 * Split `number` with tree `panes`. A tree left with fewer than two panes ends the split; one
 * showing a tab of another split is an error (decision 2).
 */
export function updateSplit(s: Splits, number: number, panes: Panes): Splits {
  const old = mustSplit(s, number);
  if (leaves(panes).length < 2) return endSplit(s, number);
  for (const l of leaves(panes)) {
    const owner = splitOfTab(s, l.tab);
    if (owner && owner.number !== number) {
      throw new SplitsError("bad-tabs", `tab "${l.tab}" is in split ${owner.number}`);
    }
  }
  const next = numbered(panes, number);
  const splits = s.splits.map((x) => (x === old ? next : x));
  return make(splits, s.shown, s.last);
}

/** Ends split `number`: its tabs stay open, in no split, and its number is free again. */
export function endSplit(s: Splits, number: number): Splits {
  const old = mustSplit(s, number);
  return make(
    s.splits.filter((x) => x !== old),
    s.shown,
    s.last,
  );
}

/**
 * A closed tab leaves its split: its pane closes as `ctrl+b x` closes it, and a split left with
 * one pane ends. A tab in no split changes nothing.
 */
export function removeSplitTab(s: Splits, tabId: string): Splits {
  const owner = splitOfTab(s, tabId);
  if (!owner) return s;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: closing one of two panes
  // leaves one, and updateSplit ends a split of one pane as well.
  if (leaves(owner).length <= 2) return endSplit(s, owner.number);
  const pane = paneOfTab(owner, tabId)!;
  return updateSplit(s, owner.number, closePane(owner, pane));
}

/**
 * Shows split `number` as it was (tree, sizes, zoom and focused pane); every other split is
 * hidden (behaviour 2).
 */
export function showSplit(s: Splits, number: number): Splits {
  mustSplit(s, number);
  return s.shown === number && s.last === number ? s : make(s.splits, number, number);
}

/**
 * What selecting `tabId` does (behaviour 2, PaneView's TabSelect). A tab of a split shows that
 * split with focus on the tab's pane ("show"), or only moves the focus when it already shows
 * ("focus", "none"). Any other tab, while a split shows, is pickTab's on that split
 * (docs/specs/side-panel-unsplit.md decisions 21-23): a new tab (`opened`) that may join takes
 * the focused pane's place with `newTab` "pane" ("replace"), or shows alone beside it with
 * "alone" ("beside", docs/specs/new-tab-in-split.md); else it shows alone ("hide"). Shown alone,
 * the split is hidden and remembered as the last. While no split shows, such a tab changes
 * nothing.
 */
export function selectSplitTab(
  s: Splits,
  tabId: string,
  options: PickTabOptions = {},
): { splits: Splits; change: PickTab["change"] } {
  const owner = splitOfTab(s, tabId);
  if (!owner) {
    const shown = shownSplit(s);
    if (!shown) return { splits: s, change: "none" };
    const { panes, change } = pickTab(shown, tabId, options);
    if (change === "replace") return { splits: updateSplit(s, shown.number, panes), change };
    return { splits: make(s.splits, null, shown.number), change };
  }
  const pane = paneOfTab(owner, tabId)!;
  const focused = focusPane(owner, pane) as NumberedSplit;
  // Stryker disable next-line ConditionalExpression: mapping an unchanged owner copies the same
  // splits, which make() copies and sorts anyway, and the "none" return below ignores them.
  const splits = focused === owner ? s.splits : s.splits.map((x) => (x === owner ? focused : x));
  if (s.shown === owner.number) {
    if (focused === owner) return { splits: s, change: "none" };
    return { splits: make(splits, s.shown, s.last), change: "focus" };
  }
  return { splits: make(splits, owner.number, owner.number), change: "show" };
}

/** The lowest number no split of `s` has (decision 8). */
function freeNumber(s: Splits): number {
  const used = new Set(s.splits.map((x) => x.number));
  let number = 1;
  while (used.has(number)) number++;
  return number;
}

/** Behaviour 5's refusal at `max` splits. */
function maxRefusal(max: number): string {
  return `new split: at most ${max} ${max === 1 ? "split" : "splits"} in a workspace`;
}

/**
 * Why a new split from a key on a lone tab is refused (split-from-lone-tab.md): `max` splits already, `max`
 * 1 included, so a key never ends a hidden split. Null when there is room.
 */
export function splitLimitRefusal(
  s: Splits,
  { max = MAX_SPLITS_DEFAULT }: SplitsOptions = {},
): string | null {
  const limit = checkMax(max);
  return s.splits.length >= limit ? maxRefusal(limit) : null;
}

/**
 * A new split of tree `panes`, numbered with the lowest free number and shown at once, with the
 * tree's own focus; the split shown before, if any, is hidden (split-from-lone-tab.md: `ctrl+b v` on a tab
 * shown alone). Its tabs must be in no split. At `max` splits it is refused (`max` 1 included)
 * and `splits` is the input itself.
 * @param panes  two panes or more
 */
export function addSplit(
  s: Splits,
  panes: Panes,
  options: SplitsOptions = {},
): { splits: Splits; refusal: string | null } {
  const refusal = splitLimitRefusal(s, options);
  const tabs = leaves(panes).map((l) => l.tab);
  if (tabs.length < 2) throw new SplitsError("bad-tabs", "a new split needs two panes or more");
  for (const t of tabs) {
    const owner = splitOfTab(s, t);
    if (owner) throw new SplitsError("bad-tabs", `tab "${t}" is in split ${owner.number}`);
  }
  if (refusal) return { splits: s, refusal };
  const number = freeNumber(s);
  return {
    splits: make([...s.splits, numbered(panes, number)], number, number),
    refusal: null,
  };
}

/**
 * A new split of `tabIds` side by side (the side panel's marks, decision 5), numbered with the
 * lowest free number and shown at once. A tab of another split moves (decision 6): its pane
 * closes there, and a split left with one pane ends. With `max` splits after those moves, the
 * change is refused and `splits` is the input itself; at `max` 1 the new split replaces the old
 * one instead, as a workspace held one split before (decision 7).
 */
export function newSplit(
  s: Splits,
  tabIds: readonly string[],
  { max = MAX_SPLITS_DEFAULT, focus }: SplitsOptions & { focus?: string } = {},
): { splits: Splits; refusal: string | null } {
  const limit = checkMax(max);
  if (tabIds.length < 2 || new Set(tabIds).size !== tabIds.length) {
    throw new SplitsError("bad-tabs", "a new split needs two different tabs or more");
  }
  let rest = s;
  for (const t of tabIds) rest = removeSplitTab(rest, t);
  if (limit === 1) rest = EMPTY;
  if (rest.splits.length >= limit) return { splits: s, refusal: maxRefusal(limit) };
  const number = freeNumber(rest);
  // Stryker disable next-line ConditionalExpression: createRow takes focus undefined as no focus
  const tree = numbered(createRow(tabIds, focus === undefined ? {} : { focus }), number);
  return { splits: make([...rest.splits, tree], number, number), refusal: null };
}

/**
 * `]s` (`by` 1) and `[s` (`by` -1): the next or previous split by number, wrapping (behaviour 8).
 * From a lone tab both first show the split shown last, else the first one in that direction.
 * Without splits: refused with `no splits`.
 */
export function stepSplit(s: Splits, by: 1 | -1): { splits: Splits; refusal: string | null } {
  const n = s.splits.length;
  if (!n) return { splits: s, refusal: "no splits" };
  let number: number;
  if (s.shown === null) {
    // Stryker disable next-line EqualityOperator: by is 1 or -1, never 0
    const first = s.splits[by > 0 ? 0 : n - 1]!;
    number = s.last ?? first.number;
  } else {
    const at = s.splits.findIndex((x) => x.number === s.shown);
    number = s.splits[(((at + by) % n) + n) % n]!.number;
  }
  return { splits: showSplit(s, number), refusal: null };
}

/** The split picker's notice in a workspace without splits; it does not open (behaviour 7). */
export const NO_SPLITS_TO_PICK = "no splits in this workspace";

/** A row of the split picker (behaviour 7, decision 12). */
export interface SplitItem {
  kind: "split";
  /** the number as text: the picker selects by string ids */
  splitId: string;
  number: number;
  /** `S1` to `S9` */
  label: string;
  paneCount: number;
  /** the panes' tab titles in pane order, joined with ` · ` */
  display: string;
  /** the split shown */
  active: boolean;
}

/** The split picker's rows, one per split in number order. */
export function splitPickerItems(s: Splits, titleOf: (tabId: string) => string): SplitItem[] {
  return s.splits.map((x): SplitItem => {
    const tabs = leaves(x).map((l) => l.tab);
    return Object.freeze({
      kind: "split",
      splitId: String(x.number),
      number: x.number,
      label: splitLabel(x.number),
      paneCount: tabs.length,
      display: tabs.map(titleOf).join(" · "),
      active: s.shown === x.number,
    });
  });
}

/**
 * The tab to select to show split `number`: its focused pane's, so the split comes back with
 * the focus it had (behaviour 2). Null without that split.
 */
export function splitFocusTab(s: Splits, number: number): string | null {
  const x = s.splits.find((y) => y.number === number);
  return x ? (leaves(x).find((l) => l.pane === x.focus)?.tab ?? null) : null;
}
