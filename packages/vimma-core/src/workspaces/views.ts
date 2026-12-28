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
  const from = current < 0 && absolute ? 0 : current;
  const target = tabTarget({ ...action, id }, from, length);
  return target === current ? null : target;
}
