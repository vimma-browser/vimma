/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A workspace's views (spec: docs/specs/next-view.md): a tab shown alone is one view, a split
 * with all its panes is one. Derived from the tab order and the splits each time (decision 1),
 * so nothing has to follow tab moves, pane changes or a restore.
 */

import { tabTarget } from "./tabs.ts";
import type { Action } from "../keys/dispatcher.ts";

/** A view: the split it is (null for a tab shown alone) and its tabs' indices, in tab order. */
export type View = { split: number | null; tabs: number[] };

/** The tab action whose target rule each view action shares (decision 5). */
const AS_TAB: Readonly<Record<string, string>> = Object.freeze({
  "tab.next_view": "tab.next",
  "tab.previous_view": "tab.previous",
  "tab.goto_view": "tab.goto",
});

/**
 * @param splitOf  each tab in order, with the number of the split it is in or null
 * @returns  one view per tab outside every split and one per split, at the place of the split's
 *   first tab (decision 3)
 */
export function viewsOf(splitOf: readonly (number | null)[]): View[] {
  const views: View[] = [];
  const bySplit = new Map<number, View>();
  splitOf.forEach((split, tab) => {
    if (split === null) return void views.push({ split, tabs: [tab] });
    const known = bySplit.get(split);
    if (known) return void known.tabs.push(tab);
    const view = { split, tabs: [tab] };
    bySplit.set(split, view);
    views.push(view);
  });
  return views;
}

/** The index of the view tab `tab` is in, -1 when none is (a tab outside the list). */
export function viewOfTab(views: readonly View[], tab: number): number {
  return views.findIndex((v) => v.tabs.includes(tab));
}

/**
 * Which view a view action shows: the rule `tabTarget` keeps for `gt`, `{N}gt`, `{N}gT` and
 * `select_tab_N`, over views instead of tabs (decision 5).
 * @param action  tab.next_view, tab.previous_view or tab.goto_view
 * @param current  index of the view on screen, -1 when the selected tab is in none
 * @param length  how many views there are
 * @returns  the view's index, or null when there is nothing to show: no such view, or the view
 *   already on screen
 */
export function viewTarget(action: Action, current: number, length: number): number | null {
  const id = AS_TAB[action.id];
  if (!id) return null;
  // A view number does not depend on where you are, as a tab number does not (selectTab).
  const absolute = id === "tab.goto" || (id === "tab.next" && action.count !== undefined);
  // Counted from the first view, so also from a tab outside the views (current -1); current is
  // never past the last view (viewOfTab).
  const from = absolute ? 0 : current;
  const target = tabTarget({ ...action, id }, from, length);
  return target === current ? null : target;
}

/** The actions that move between views, by name: what a key must be bound to (decision 14). */
export const VIEW_ACTIONS: readonly string[] = Object.freeze([
  "next_view",
  "previous_view",
  ...Array.from({ length: 9 }, (_, i) => `select_view_${i + 1}`),
]);

/**
 * Whether a key is bound to a view action, in any mode (keymap.keysFor): the status bar shows
 * the view only to someone who can move between views (decision 14).
 */
export function hasViewKey(keysFor: (name: string) => readonly string[]): boolean {
  return VIEW_ACTIONS.some((name) => keysFor(name).length > 0);
}

/**
 * The status bar's `view 3/4` (behaviour 10): the selected tab's view, 1-based, and how many the
 * workspace has; null without a split, or for a tab outside the list. The caller checks
 * hasViewKey first, so that a window without a split never walks the keymap.
 * @param splitOf  as for viewsOf
 * @param selected  the selected tab's index in `splitOf`
 */
export function viewStatus(
  splitOf: readonly (number | null)[],
  selected: number,
): { index: number; count: number } | null {
  if (!splitOf.some((split) => split !== null)) return null;
  const views = viewsOf(splitOf);
  const index = viewOfTab(views, selected);
  return index < 0 ? null : { index: index + 1, count: views.length };
}
