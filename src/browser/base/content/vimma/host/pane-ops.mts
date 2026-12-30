/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The pane keys (docs/specs/m4-split-panes.md, sub-specs 3 and 5) over the window's PaneView
// (split/PaneView.mts), and the tiling layouts (docs/specs/tiling-layouts.md). Each returns the
// text to show (a refusal, or a layout's name), or null.

import { closest, describeAction } from "../core/actions.mjs";
import { LAYOUTS, isLayoutName, layoutOfAction } from "../core/layouts.mjs";
import { leaves } from "../core/panes.mjs";
import { NO_SPLITS_TO_PICK, splitFocusTab, splitPickerItems, stepSplit } from "../core/splits.mjs";
import { hasViewKey, viewOfTab, viewStatus, viewsOf, viewTarget } from "../core/views.mjs";
import { PaneViews, isSplitLimitRefusal } from "../split/PaneView.mjs";
import { closeTab, selectableTabs } from "./tab-ops.mjs";
import { tabById } from "./goto.mjs";

import type { Action } from "../core/dispatcher.mjs";
import type { LayoutName } from "../core/layouts.mjs";
import type { Direction, ResizeDirection } from "../core/panes.mjs";
import type { PaneResult, Tab as PaneTab } from "../split/PaneView.mjs";
import type { SplitItem } from "../core/splits.mjs";
import type { WindowState } from "./VimmaHost.sys.mjs";
import type { LastTabRule } from "./close-last-ops.mjs";

/** One resize key's step: a share of the split (m3-m4-core-models, For the host specs). */
export const RESIZE_STEP = 0.05;

/** The side panel's show-together, as its notices name it (m4-side-panel-multiselect). */
const TOGETHER = "Show together";

function gBrowserOf(win: BrowserWindow) {
  return win.gBrowser;
}

/**
 * Whether the window shows two panes or more: the <C-w> family is runnable only then, so with
 * one pane the first ctrl+w still passes to the page (Firefox's ctrl+w close tab is off,
 * key-handling-batch).
 */
export function hasPanes(win: BrowserWindow) {
  return !!shownPanes(win);
}

/**
 * The window's PaneView while it shows two panes or more; null with one pane or while the split
 * is a hidden view (docs/specs/side-panel-unsplit.md decision 20): the pane keys then act on the
 * tab shown alone, as with one pane.
 */
function shownPanes(win: BrowserWindow) {
  const view = PaneViews.get(win);
  return view?.panes && !view.hidden ? view : null;
}

/**
 * tmux: moving to a pane focuses its page. Firefox's tab switch would otherwise restore the URL
 * bar if that tab last had it, or leave focus where it was. A tab-modal dialog keeps its focus.
 */
function focusPage(win: BrowserWindow) {
  const browser = gBrowserOf(win).selectedBrowser;
  if (!browser.hasAttribute("tabDialogShowing")) browser.focus();
}

function refusal(action: Action, result: PaneResult | undefined): string | null {
  if (!result || result.ok) return null;
  // It already says what happened; the action's name would only lengthen it.
  if (isSplitLimitRefusal(result.reason)) return result.reason;
  return `${describeAction(action)}: ${result.reason}`;
}

/**
 * pane.split_vertical / pane.split_horizontal: a new pane with a new tab (the start page) right
 * of or below the focused one, focused, its URL bar ready for an address as after ctrl+b c.
 */
export function splitPane(win: BrowserWindow, action: Action) {
  const view = PaneViews.get(win);
  const direction = action.id === "pane.split_vertical" ? "vertical" : "horizontal";
  const result = view?.split(direction);
  if (result?.ok) win.gURLBar?.select();
  return refusal(action, result);
}

/**
 * pane.new (`prefix+enter`, docs/specs/tiling-layouts.md): a new pane without a direction,
 * along the focused pane's longer side (`[panes] layout = "dwindle"`) or right ("manual"); as
 * split_vertical / split_horizontal otherwise.
 */
export function newPane(win: BrowserWindow, action: Action) {
  const result = PaneViews.get(win)?.newPane();
  if (result?.ok) win.gURLBar?.select();
  return refusal(action, result);
}

/**
 * pane.next_layout (`prefix+space`, `:layout`), pane.select_layout (`:layout <name>`) and
 * pane.layout_<preset>: rearranges the panes, focuses the focused pane's page as after a move,
 * and returns what the notice says: `layout: <name>`, or the refusal.
 * @param text  `:layout`'s name
 */
export function layoutPanes(win: BrowserWindow, action: Action, text?: string): string {
  const view = shownPanes(win);
  if (!view?.panes) return `${describeAction(action)}: only one pane`;
  let name: LayoutName | undefined = layoutOfAction(action.id);
  if (action.id === "pane.select_layout") {
    const typed = (text ?? "").trim();
    if (!isLayoutName(typed)) {
      const near = closest(typed, LAYOUTS);
      return `no layout "${typed}"${near ? ` (did you mean "${near}"?)` : ""}`;
    }
    name = typed;
  }
  const result = name ? view.arrange(name) : view.nextLayout();
  if (!result.ok) return refusal(action, result) as string;
  focusPage(win);
  return `layout: ${view.panes?.layout ?? name}`;
}

/**
 * The side panel's `Enter` with marks (docs/specs/m4-side-panel-multiselect.md): those tabs, in
 * that order, become the panes, focus on `focusId`'s, whose page then has keyboard focus. A tab
 * never selected (lazy) gets its browser first, as Firefox's split view does for its panels.
 * With `aloneId`, that tab then shows by itself and the new split waits as a hidden view
 * (docs/specs/side-panel-unsplit.md decision 25).
 * @param tabIds  the panel's row ids (a panel id, or a lazy tab's uuid)
 * @returns the refusal for the notice, or null once shown
 */
export function showTabs(
  win: BrowserWindow,
  tabIds: string[],
  focusId: string,
  aloneId?: string,
): string | null {
  const view = PaneViews.get(win);
  const gBrowser = gBrowserOf(win);
  const tabs = tabIds.map((id) => tabById(win, id));
  const found = tabs.filter((t) => !!t);
  const focus = tabById(win, focusId);
  // tabById answers undefined, never null, for a closed tab.
  const alone = aloneId ? tabById(win, aloneId) : undefined;
  if (!view || !focus || found.length !== tabs.length || (aloneId && !alone)) {
    return `${TOGETHER}: a tab is gone`;
  }
  for (const t of found) if (!t.linkedPanel) gBrowser.insertBrowser(t);
  // Each has its panel now (Tabbrowser.insertBrowser), as PaneView's tabs do; the focused and
  // the alone tab are among them.
  const list = found as PaneTab[];
  const result = view.showTabs(list, focus as PaneTab, {
    alone: alone as PaneTab | undefined,
  });
  // A new split's refusal names itself (docs/specs/multiple-splits.md behaviour 5).
  if (!result.ok) {
    return result.reason.startsWith("new split:") ? result.reason : `${TOGETHER}: ${result.reason}`;
  }
  focusPage(win);
  return null;
}

/**
 * The side panel's `Enter` down to one mark or none (docs/specs/side-panel-unsplit.md): the
 * split ends, `tabId`'s tab is shown alone and its page has keyboard focus.
 * @param tabId  the panel's row id
 */
export function showAlone(win: BrowserWindow, tabId: string) {
  const view = PaneViews.get(win);
  const tab = tabById(win, tabId);
  if (!view || !tab) return;
  // As PaneView's own Tab type (split/) names a tab of the window's strip.
  view.showAlone(tab as PaneTab);
  focusPage(win);
}

/**
 * The split the side panel pre-marks (docs/specs/side-panel-unsplit.md): the shown tree's tabs
 * and its focused pane's tab, as panel ids, and whether it is a hidden view; null without one.
 * With several splits (docs/specs/multiple-splits.md behaviour 6 and decision 9) also every
 * split's number and tabs and the shown one's number; on a lone tab nothing is pre-marked.
 */
export function shownSplit(win: BrowserWindow): {
  panes: string[];
  focus: string | null;
  hidden: boolean;
  splits?: { number: number; tabs: string[] }[];
  shown?: number | null;
} | null {
  const view = PaneViews.get(win);
  const panes = view?.panes;
  if (!view || !panes) return null;
  const order = leaves(panes);
  const split = {
    panes: order.map((l) => l.tab),
    focus: order.find((l) => l.pane === panes.focus)?.tab ?? null,
    hidden: panes.hidden === true,
  };
  const { splits, shown } = view.splits;
  return {
    ...(shown === null ? { panes: [], focus: null, hidden: false } : split),
    splits: splits.map((x) => ({ number: x.number, tabs: leaves(x).map((l) => l.tab) })),
    shown,
  };
}

/**
 * The status bar's split fields (docs/specs/multiple-splits.md decision 14): the shown split's
 * number and how many the workspace has; none while a workspace keeps one split.
 */
export function splitStatus(win: BrowserWindow): { split?: number; splits?: number } {
  const view = PaneViews.get(win);
  if (!view?.panes) return {};
  const { splits, shown, last } = view.splits;
  return { split: shown ?? last ?? undefined, splits: splits.length };
}

/**
 * pane.focus_left / _down / _up / _right: the geometric neighbour (core breaks ties by MRU); no
 * neighbour, or one pane, changes nothing. A move unzooms (core); none keeps the zoom.
 */
export function focusPane(win: BrowserWindow, action: Action) {
  const view = shownPanes(win);
  if (!view?.panes) return null;
  const direction = action.id.slice("pane.focus_".length) as Direction;
  const result = view.focus(direction);
  if (result.ok) focusPage(win);
  return refusal(action, result);
}

/**
 * pane.next / pane.previous (docs/specs/pane-order.md behaviours 16 and 17): the next or previous
 * pane in reading order, wrapping, `count` panes on after a count; one pane changes nothing.
 */
export function cyclePanes(win: BrowserWindow, action: Action) {
  const view = shownPanes(win);
  if (!view?.panes) return null;
  const step = (action.id === "pane.previous" ? -1 : 1) * (action.count ?? 1);
  const result = view.cycle(step);
  if (result.ok) focusPage(win);
  return refusal(action, result);
}

/** pane.zoom: the focused pane fills the content area, or the layout comes back. */
export function zoomPane(win: BrowserWindow, action: Action) {
  const view = shownPanes(win);
  if (!view?.panes) return null;
  return refusal(action, view.zoom());
}

/**
 * pane.zoom_next / pane.zoom_previous (docs/specs/zoom-next-pane.md): the zoom moves `count` panes
 * on in reading order, wrapping, and the split stays zoomed; an unzoomed split zooms its focused
 * pane. The page of the pane that receives the zoom gets keyboard focus, as with `cyclePanes`.
 */
export function cycleZoomPanes(win: BrowserWindow, action: Action) {
  const view = shownPanes(win);
  if (!view?.panes) return null;
  const step = (action.id === "pane.zoom_previous" ? -1 : 1) * (action.count ?? 1);
  const result = view.cycleZoom(step);
  if (result.ok) focusPage(win);
  return refusal(action, result);
}

/**
 * pane.close (the `break_pane` action: `prefix+!`, `prefix+x`, `:q`): closes the focused pane,
 * whose tab stays open; the last pane closes the tab, with tab.close's rules (a pinned tab selects
 * the first unpinned one, the window's last tab follows `lastTab`).
 */
export function closePane(win: BrowserWindow, action: Action, lastTab: LastTabRule | null = null) {
  const view = shownPanes(win);
  if (!view?.panes) {
    closeTab(win, lastTab);
    return null;
  }
  const result = view.close();
  if (result.ok) focusPage(win);
  return refusal(action, result);
}

/**
 * pane.swap_left / _down / _up / _right: the focused pane trades places with its neighbour and
 * keeps focus; no neighbour changes nothing.
 */
export function swapPane(win: BrowserWindow, action: Action) {
  const view = shownPanes(win);
  if (!view?.panes) return null;
  const direction = action.id.slice("pane.swap_".length) as Direction;
  const result = view.swapPane(direction);
  if (result.ok) focusPage(win);
  return refusal(action, result);
}

/**
 * pane.resize_wider / _narrower / _taller / _shorter (resize mode, <C-w> <>+-): one step per
 * key, `count` steps after a count (3l, 3<C-w>>).
 */
export function resizePane(win: BrowserWindow, action: Action) {
  const view = shownPanes(win);
  if (!view?.panes) return null;
  const direction = action.id.slice("pane.resize_".length) as ResizeDirection;
  return refusal(action, view.resize(direction, RESIZE_STEP * (action.count ?? 1)));
}

/**
 * The split picker's rows (behaviour 7): the shown workspace's splits with their tabs' titles,
 * or the notice to show instead when it has none.
 */
export function splitPickerRows(win: BrowserWindow): { items: SplitItem[] } | { refused: string } {
  const view = PaneViews.get(win);
  const items = view?.panes
    ? splitPickerItems(view.splits, (id) => tabById(win, id)?.label ?? "")
    : [];
  return items.length ? { items } : { refused: NO_SPLITS_TO_PICK };
}

/**
 * Shows split `number` by selecting its focused pane's tab: the window's tab selection then
 * shows the split whole (behaviour 2), and its page gets keyboard focus.
 */
export function showSplit(win: BrowserWindow, number: number) {
  const view = PaneViews.get(win);
  const id = view?.panes ? splitFocusTab(view.splits, number) : null;
  const tab = id ? tabById(win, id) : null;
  if (!tab) return;
  gBrowserOf(win).selectedTab = tab;
  focusPage(win);
}

/**
 * tab.next_view, tab.previous_view, tab.goto_view (docs/specs/next-view.md): a tab shown alone
 * is selected as the tab keys select it; a split is shown as `]s` shows it, as it was left
 * (decisions 4 and 8). Here rather than in tab-ops, which this module imports, for showSplit.
 * @returns false when there is no such view, or it is the one on screen
 */
export function selectView(win: BrowserWindow, action: Action): boolean {
  const tabs = selectableTabs(win);
  const view = PaneViews.get(win);
  const views = viewsOf(view?.panes ? view.splitNumbersOf(tabs) : tabs.map(() => null));
  const current = viewOfTab(views, tabs.indexOf(gBrowserOf(win).selectedTab));
  const target = viewTarget(action, current, views.length);
  const to = target === null ? undefined : views[target];
  if (!to) return false;
  if (to.split !== null) {
    showSplit(win, to.split);
    return true;
  }
  const tab = tabs[to.tabs[0] ?? -1];
  if (tab) gBrowserOf(win).selectedTab = tab;
  return !!tab;
}

/**
 * The status bar's `view 3/4` (docs/specs/next-view.md behaviour 10): null without a split, which
 * is checked first so that a window without one never walks the keymap.
 */
export function viewSegment(
  win: BrowserWindow,
  keysFor: (name: string) => readonly string[],
): { index: number; count: number } | null {
  const view = PaneViews.get(win);
  if (!view?.panes || !hasViewKey(keysFor)) return null;
  const tabs = selectableTabs(win);
  return viewStatus(view.splitNumbersOf(tabs), tabs.indexOf(gBrowserOf(win).selectedTab), true);
}

/**
 * pane.next_split / pane.previous_split (behaviour 8): the next or previous split by number,
 * wrapping; from a lone tab the split shown last. Returns the refusal (`no splits`), or null.
 */
export function stepSplits(win: BrowserWindow, action: Action): string | null {
  const view = PaneViews.get(win);
  const by = action.id === "pane.next_split" ? 1 : -1;
  const { splits, refusal: refused } = stepSplit(
    view?.panes ? view.splits : { splits: [], shown: null, last: null },
    by,
  );
  if (refused || splits.shown === null) return refused;
  showSplit(win, splits.shown);
  return null;
}

/**
 * Runs a pane op (above) and shows its refusal, if any, as the notice. The refusal of a new split
 * at `[panes] max_splits` stays until the next key (docs/specs/split-from-lone-tab.md decision 4).
 * @param emit  the host's redraw
 */
export function paneRunner(
  op: (win: BrowserWindow, action: Action) => string | null,
  emit: (s: WindowState) => void,
): (state: WindowState, action: Action) => void {
  return (s, a) => {
    const refused = op(s.win, a);
    if (refused) {
      s.notice.show(refused, { error: true, untilKey: isSplitLimitRefusal(refused) });
    }
    emit(s);
  };
}

/**
 * A layout preset (`layoutPanes`): its notice is the preset's name or the refusal.
 * @param emit  the host's redraw
 */
export function layoutRunner(
  emit: (s: WindowState) => void,
): (s: WindowState, a: Action, text?: string) => void {
  return (s, a, text) => {
    s.notice.show(layoutPanes(s.win, a, text));
    emit(s);
  };
}
