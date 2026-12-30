/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Which tab a tab-selection action lands on (spec: docs/specs/m2-tab-keys.md). Indices are into
 * the tabs the user can select: today Firefox's visible tabs, from M3 the workspace's.
 */

import type { Action } from "../keys/dispatcher.ts";

/**
 * @param action  tab.next, tab.previous or tab.goto
 * @param current  index of the selected tab, -1 when it is not among them
 * @param length  how many tabs there are
 * @returns  the index to select, or null for nothing to do
 */
export function tabTarget(action: Action, current: number, length: number): number | null {
  // Stryker disable next-line ConditionalExpression,EqualityOperator: with no tabs, current >= length holds for every current not below 0
  if (length <= 0 || current < 0 || current >= length) return null;
  /** @param n  1-based; Herdr ignores a tab number past the last tab */
  const nth = (n: number) => (n >= 1 && n <= length ? n - 1 : null);
  switch (action.id) {
    case "tab.goto":
      // Stryker disable next-line ConditionalExpression: nth(undefined) is null as well; the check
      // states the case rather than leaning on undefined failing the range test.
      return action.arg === undefined ? null : nth(action.arg);
    // Firefox's alt+9 (docs/specs/firefox-keys.md).
    case "tab.goto_last":
      return length - 1;
    case "tab.next":
      // Vim: `3gt` goes to tab 3, `gt` to the next one.
      return action.count === undefined ? (current + 1) % length : nth(action.count);
    case "tab.previous": {
      // Vim: `3gT` goes back three tabs. Herdr wraps (rem_euclid), and so does Vim.
      const back = action.count ?? 1;
      return (((current - back) % length) + length) % length;
    }
    default:
      return null;
  }
}

/** The notice of a ctrl+b ; with no other tab, as ctrl+^ says it for workspaces. */
export const NO_ALTERNATE_TAB = "no previous tab in this workspace";

/**
 * Which tab `tab.alternate` (ctrl+b ;) goes back to (issue #2615): the other tab selected most
 * recently, as tmux's last-window and Vim's alternate buffer. A tab never selected since Vimma
 * started ranks below every selected one, newest seen first: a link opened in the background has
 * not been used, though Firefox's `lastAccessed` stamps it when it opens.
 * @param tabs  the workspace's tabs; `used` orders selections (higher is later), `seen` is
 *   Firefox's `lastSeenActive`
 * @returns  the index to select, or null when no other tab is there
 */
export function alternateTabIndex(
  tabs: readonly { selected: boolean; used?: number | undefined; seen: number }[],
): number | null {
  if (!tabs.some((t) => t.selected)) return null;
  type T = (typeof tabs)[number];
  const later = (a: T, b: T) =>
    a.used !== undefined || b.used !== undefined
      ? (a.used ?? -Infinity) > (b.used ?? -Infinity)
      : a.seen > b.seen;
  let best: number | null = null;
  tabs.forEach((t, i) => {
    if (!t.selected && (best === null || later(t, tabs[best]!))) best = i;
  });
  return best;
}

/**
 * Where `:tabmove` sends the tab (issue #2356): to tab N as `{N}gt` numbers it (0 is the first,
 * as in Vim), N places along (`+N`, `-N`), or last (`$`).
 */
export type TabMove = { to: number } | { by: number } | { last: true };

/**
 * Where a moving tab goes: before or after the tab at `index`. The tab moves with its split, a
 * block of tabs from `first` to `last`, as Firefox's moveTabTo moves a split's wrapper; `+N` and
 * `-N` count from the block's far edge, so `+1` always passes one tab. Past either end stops at
 * the end, as Vim's `:tabmove 99` does.
 * @param first  index of the block's first tab
 * @param last  index of the block's last tab (`first` for a tab on its own)
 * @param length  how many tabs there are
 * @returns  null when the target is inside the block: nothing moves
 */
export function tabMoveTarget(
  move: TabMove,
  first: number,
  last: number,
  length: number,
): { index: number; after: boolean } | null {
  if (length <= 0) return null;
  let want: number;
  if ("last" in move) want = length - 1;
  else if ("to" in move) want = move.to - 1;
  else want = move.by > 0 ? last + move.by : first + move.by;
  const index = Math.min(Math.max(want, 0), length - 1);
  if (index >= first && index <= last) return null;
  return { index, after: index > last };
}

/**
 * Ids for the tabs of a window without workspaces (a private window, a popup, or every window
 * when containers are off), which has no workspace model to give its tabs uuids. A loaded tab's
 * id is its panel, as in a window with workspaces; an unloaded tab has no panel (Firefox's
 * "Unload Tab" and every restored background tab), so it gets an id of its own, kept for as long
 * as the tab lives, and `find` still takes that id once the tab has loaded: a row listed while
 * the tab was unloaded selects it.
 * @param prefix  sets these ids apart from panels and workspace uuids
 */
export function tabIds<T extends { linkedPanel: string | null }>(prefix = "lazy-") {
  const unloaded = new WeakMap<T, string>();
  let next = 0;
  return {
    idOf(tab: T) {
      if (tab.linkedPanel) return tab.linkedPanel;
      let id = unloaded.get(tab);
      if (!id) unloaded.set(tab, (id = `${prefix}${++next}`));
      return id;
    },
    /**
     * @param id  never empty; a missing one names no tab (an unloaded tab's panel is null, and a
     *   tab never listed has no unloaded id)
     */
    find(tabs: readonly T[], id: string): T | undefined {
      if (!id) return undefined;
      return tabs.find((t) => t.linkedPanel === id || unloaded.get(t) === id);
    },
  };
}

// `[tabs] new_tab` (docs/specs/new-tab-place.md): where a new tab without a place of its own goes
// in the tab line.

export type NewTabPlace = "end" | "after" | "before";

/** The values `new_tab` takes (behaviour 1), in the order the docs list them. */
export const NEW_TAB_PLACE_VALUES = Object.freeze<NewTabPlace[]>(["end", "after", "before"]);
/** Decisions 2 and 7: nothing moves for anyone on upgrade. */
export const NEW_TAB_PLACE_DEFAULT: NewTabPlace = "end";

/**
 * The index in the window's tabs a new tab takes, or null to leave it to Firefox.
 * @param current  the indices of the current tab's span: the tab itself, or the first and last
 *   tab of the split it is in, so that a new tab never lands inside a split (behaviour 6)
 */
export function newTabIndex(
  place: NewTabPlace,
  current: { first: number; last: number } | null,
): number | null {
  if (!current || place === "end") return null;
  return place === "after" ? current.last + 1 : current.first;
}
