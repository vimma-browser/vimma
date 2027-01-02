/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Herdr tab keys over plain gBrowser (spec: docs/specs/m2-tab-keys.md). Other workspaces'
// tabs are hidden (m3-workspaces 2b), so `selectableTabs`, Firefox's visible tabs, is the
// current workspace's (and pinned tabs, which every workspace shows).

import { refusedScheme } from "../core/pageurl.mjs";
import { parseTabMove, TABMOVE_REFUSAL } from "../core/cmdline.mjs";
import {
  alternateTabIndex,
  NEW_TAB_PLACE_DEFAULT,
  newTabIndex,
  tabMoveTarget,
  tabTarget,
} from "../core/tabs.mjs";
import { PaneViews } from "../split/PaneView.mjs";
import { getTabLabel, setTabLabel } from "../workspaces/tab-labels.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { xulElementById } from "./browser-ops.mjs";

import type { Action } from "../core/dispatcher.mjs";
import type { NewTabPlace } from "../core/tabs.mjs";
import type { LastTabRule } from "./close-last-ops.mjs";
import type { WindowState } from "./VimmaHost.sys.mjs";

/** The parts of openTrustedLinkIn's parameters Vimma passes (browser/base/content/utilityOverlay.js). */
type OpenLinkParams = {
  postData?: unknown;
  inBackground?: boolean;
  allowThirdPartyFixup?: boolean;
  targetBrowser?: MozBrowser;
  userContextId?: number;
};

const lazy = {} as Lazy<"UrlbarUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  UrlbarUtils: "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs",
});

/**
 * The browser window `browser` is in, or null when its document has no window or is not a
 * browser window's (a dialog's, a sidebar's).
 */
export function browserWindowOf(browser: MozBrowser | null | undefined): BrowserWindow | null {
  const win = browser?.ownerDocument?.defaultView;
  return win && isBrowserWindowGlobal(win) ? win : null;
}

const isBrowserWindowGlobal = (win: Window): win is BrowserWindow =>
  "gBrowser" in win && "BrowserCommands" in win;

const gBrowserOf = (win: BrowserWindow) => win.gBrowser;

/**
 * The tabs gt/gT, ctrl+tab and alt+1..8 count through, in order, and that the views are made of.
 * Firefox's visible tabs: hidden tabs (an extension's, or another workspace's from M3) are
 * skipped.
 */
export function selectableTabs(win: BrowserWindow): MozTabbrowserTab[] {
  return gBrowserOf(win).visibleTabs;
}

/**
 * tab.new: Firefox's own new-tab command (ctrl+t): the new-tab page, the URL bar focused.
 */
export function newTab(win: BrowserWindow) {
  win.BrowserCommands.openTab();
}

let newTabSetting: NewTabPlace = NEW_TAB_PLACE_DEFAULT;
/** The place `beside` asked for, until the tab it opens has taken it. */
let forced: NewTabPlace | null = null;

/**
 * `[tabs] new_tab` (docs/specs/new-tab-place.md). Firefox's `#insertTabAtIndex` asks `tabIndex`
 * for a tab given no index, no opener and no bulk order (Tabbrowser-sys-mjs.patch, decision
 * 10), so a link, a reopened tab, a restored session and a bookmark-folder set keep their own
 * place (behaviour 5).
 */
export const NewTabPlacement = {
  /** The value of the config just read; it applies from the next new tab (behaviour 1). */
  configure(value: NewTabPlace) {
    newTabSetting = value;
  },

  get setting() {
    return newTabSetting;
  },

  /**
   * Runs `open`, which opens one tab at once, with that tab put right after or right before the
   * current tab whatever the key says (behaviour 9).
   */
  beside(place: "after" | "before", open: () => void) {
    forced = place;
    try {
      open();
    } finally {
      forced = null;
    }
  },

  /**
   * The index in `win`'s tabs for `tab`, opened without a place of its own, or null for
   * Firefox's. Null for a tab that does not join the shown workspace or that an agent opens
   * (decision 4), and with `[panes] new_tab = "pane"` beside a shown split, where the tab takes
   * the focused pane (decision 8). A split counts as one: a tab never lands inside it
   * (behaviour 6). Pinned tabs need nothing here: Firefox clamps the index past them
   * (behaviour 7).
   */
  tabIndex(win: BrowserWindow, tab: MozTabbrowserTab): number | null {
    const place = forced ?? newTabSetting;
    forced = null;
    if (place === "end") return null;
    if (WindowWorkspaces.get(win)?.opensHere(tab) === false) return null;
    const gBrowser = gBrowserOf(win);
    const current = gBrowser.selectedTab as MozTabbrowserTab & {
      splitview?: { tabs: MozTabbrowserTab[] } | null;
    };
    if (!current || current === tab || current.hidden || current.closing) return null;
    if (current.splitview && PaneViews.get(win)?.newTab === "pane") return null;
    const span = current.splitview?.tabs.length ? current.splitview.tabs : [current];
    const first = gBrowser.tabs.indexOf(span[0] as MozTabbrowserTab);
    const last = gBrowser.tabs.indexOf(span.at(-1) as MozTabbrowserTab);
    return newTabIndex(place, first < 0 || last < 0 ? null : { first, last });
  },
};

/**
 * tab.close: what Firefox's ctrl+w does (BrowserCommands.closeTabOrWindow with a modifier
 * event, browser-commands.js): on a pinned tab it selects the first unpinned tab instead of
 * closing; otherwise it closes the selected tab. The window's last tab follows `[tabs]
 * close_last` through `lastTab` (docs/specs/close-last-tab.md). Metrics as for ctrl+w.
 * @param lastTab  a user close's rule (close-last-ops.mts)
 * @param forget  `tab.close_forget` (issue #2842): the tab is not recorded as a closed tab
 */
export function closeTab(
  win: BrowserWindow,
  lastTab: LastTabRule | null = null,
  { forget = false } = {},
) {
  const gBrowser = gBrowserOf(win);
  if (gBrowser.selectedTab.pinned) {
    if (gBrowser.visibleTabs.length > gBrowser.pinnedTabCount) {
      gBrowser.tabContainer.selectedIndex = gBrowser.pinnedTabCount;
    }
    return;
  }
  removeTab(win, gBrowser.selectedTab, lastTab, forget);
}

/**
 * `x` in the side panel (docs/specs/key-handling-batch.md § 4): closes `tab` as the tab
 * strip's close button would, selected or not. A pinned tab stays (core refuses it first).
 * @param lastTab  a user close's rule (close-last-ops.mts)
 */
export function closeTabById(
  win: BrowserWindow,
  tab: MozTabbrowserTab,
  lastTab: LastTabRule | null = null,
) {
  if (tab.pinned) return;
  removeTab(win, tab, lastTab);
}

/**
 * Closes `tab` as the keyboard would. The selected tab of a shown split's pane is succeeded by
 * the pane core focuses next, so the split stays on screen (docs/specs/m4-split-panes.md, "Close
 * tab in a pane"; issue #1426): Firefox would select the next tab in the strip, which may be a
 * lone tab beside the split. A successor is read when the tab starts closing
 * (`_beginRemoveTab`), before any TabClose a listener could act on.
 *
 * When `lastTab` has something to do after the close, the window never closes with its last tab
 * (`closeWindowWithLastTab: false`): Firefox's close path would leave every other workspace's
 * hidden tabs out of the next session (docs/specs/close-last-tab.md, Research). It decides before
 * the close and acts after it, so that the tab is in the recently closed tabs and the next start
 * leaves it out; the private workspace's last tab is left open and closes with its window
 * (`instead`). Otherwise Firefox decides as before: Vimma's pref keeps a browser window open,
 * and a pop-up without a toolbar closes with its last tab.
 *
 * `forget` passes Firefox's `skipSessionStore`: SessionStore drops the tab without a closed-tab
 * record (its TabClose handler), so neither restore_tab nor the next start brings it back; a
 * window closed after it by `lastTab` no longer holds it.
 */
function removeTab(
  win: BrowserWindow,
  tab: MozTabbrowserTab,
  lastTab: LastTabRule | null,
  forget = false,
) {
  const last = lastTab?.before(tab) ?? null;
  if (last && "keep" in last) return;
  if (last && "instead" in last) return last.instead();
  const gBrowser = gBrowserOf(win);
  const { TabMetrics } = gBrowser;
  const next = PaneViews.get(win)?.successorOf(tab);
  const before = next ? gBrowser.getSuccessor(tab) : null;
  if (next) gBrowser.setSuccessor(tab, next);
  gBrowser.removeTab(tab, {
    animate: true,
    // The rule acts once the tab has closed, so the window must not close with it.
    ...(last ? { closeWindowWithLastTab: false } : {}),
    ...(forget ? { skipSessionStore: true } : {}),
    metricsContext: TabMetrics.userTriggeredContext(TabMetrics.METRIC_SOURCE.KEYBOARD),
  });
  // A beforeunload prompt answered "stay" keeps the tab: its successor goes back as it was.
  if (next && !tab.closing) gBrowser.setSuccessor(tab, before);
  // Firefox closes a window's last tab at once, without the animation, and its new tab is
  // selected by now; a "stay" leaves nothing to do.
  if (last && tab.closing) last.after();
}

/**
 * `tab.restore` (ctrl+shift+t, in every mode): Firefox's own command for its ctrl+shift+t,
 * which reopens the last closed tab (or window, or the last session).
 */
export function restoreTab(win: BrowserWindow) {
  xulElementById(win, "History:RestoreLastClosedTabOrWindowOrSession")?.doCommand();
}

/**
 * `tab.duplicate` (issue #2842): Firefox's Duplicate Tab (SessionStore.duplicateTab, as
 * BrowserCommands.duplicateTab runs it), selected, with the tab's history and its container, so
 * the copy joins the tab's workspace and, in the agent workspace, the tab's conversation (its
 * opener is the tab). Its place is given: Firefox's own would follow the tabs opened from this
 * one since (browser.tabs.insertRelatedAfterCurrent), and could fall inside a split, which the
 * copy follows instead.
 */
export function duplicateTab(win: BrowserWindow) {
  const gBrowser = gBrowserOf(win);
  const tab = gBrowser.selectedTab;
  const span = tab.splitview?.tabs.length ? tab.splitview.tabs : [tab];
  const last = gBrowser.tabs.indexOf(span.at(-1) as MozTabbrowserTab);
  gBrowser.duplicateTab(tab, true, {
    inBackground: false,
    ...(last < 0 ? {} : { tabIndex: last + 1 }),
  });
}

/**
 * tab.next, tab.previous, tab.goto.
 * @returns false when there is no such tab (`12gt` with fewer tabs)
 */
export function selectTab(win: BrowserWindow, action: Action): boolean {
  const gBrowser = gBrowserOf(win);
  const tabs = selectableTabs(win);
  const current = tabs.indexOf(gBrowser.selectedTab);
  // A tab number does not depend on where you are: from a tab outside the list (a hidden one),
  // `:tab 3` and `3gt` still go to tab 3, where tabTarget refuses for an unknown current tab.
  const absolute =
    action.id === "tab.goto" ||
    action.id === "tab.goto_last" ||
    (action.id === "tab.next" && action.count !== undefined);
  const index = tabTarget(action, current < 0 && absolute ? 0 : current, tabs.length);
  const tab = index === null ? undefined : tabs[index];
  if (tab && tab !== gBrowser.selectedTab) gBrowser.selectedTab = tab;
  return !!tab;
}

/**
 * When each tab was last selected or left, in selection order: Vimma's own count rather than
 * Firefox's `lastAccessed`, which a tab opened in the background gets too, and whose
 * milliseconds tie for selections made in one tick.
 */
const used = new WeakMap<MozTabbrowserTab, number>();
let usedCount = 0;

/** The window's TabSelect: the tab left, then the tab selected, are the latest used. */
export function noteTabSelect(e: Event) {
  const tab = e.target as MozTabbrowserTab;
  const previous = (e as CustomEvent<{ previousTab?: MozTabbrowserTab }>).detail?.previousTab;
  if (previous) used.set(previous, ++usedCount);
  used.set(tab, ++usedCount);
}

/**
 * tab.alternate (ctrl+b ;, issue #2615): the workspace's tab used before this one. A pane of a
 * split is a tab here as for gt, so in a split it goes back to the pane used before, as
 * tmux's prefix ; does, and to a tab in another split it shows that split.
 * @returns false when there is no other tab to go to
 */
export function selectAlternateTab(win: BrowserWindow): boolean {
  const gBrowser = gBrowserOf(win);
  const tabs = selectableTabs(win);
  const index = alternateTabIndex(
    tabs.map((tab) => ({
      selected: tab === gBrowser.selectedTab,
      used: used.get(tab),
      seen: tab.lastSeenActive,
    })),
  );
  const tab = index === null ? undefined : tabs[index];
  if (tab) gBrowser.selectedTab = tab;
  return !!tab;
}

/**
 * `:tabmove` (issue #2356), or a key bound to move_tab_to: `text` as typed, else the key's
 * count as tab N, else last. Counts only the workspace's tabs, so another workspace's hidden
 * ones are stepped over, as ctrl+shift+pageup does; a tab in a split takes the split along, as
 * Firefox's moveTabTo moves the split's wrapper.
 * @returns the notice: where the tab is now, or the refusal
 */
export function moveTabTo(win: BrowserWindow, action: Action, text?: string): string {
  const gBrowser = gBrowserOf(win);
  const move =
    text !== undefined
      ? parseTabMove(text)
      : action.count !== undefined
        ? { to: action.count }
        : { last: true as const };
  if (!move) return TABMOVE_REFUSAL;
  const selected = gBrowser.selectedTab;
  const block = selected.splitview ?? selected;
  const tabs = selectableTabs(win);
  const members = selected.splitview ? selected.splitview.tabs : [selected];
  const first = tabs.indexOf(members[0] as MozTabbrowserTab);
  const last = tabs.indexOf(members.at(-1) as MozTabbrowserTab);
  if (first < 0) return "";
  const target = tabMoveTarget(move, first, last, tabs.length);
  const number = () => selectableTabs(win).indexOf(selected) + 1;
  const was = number();
  if (!target) return `tab is tab ${was} already`;
  const at = tabs[target.index] as MozTabbrowserTab;
  // Beside another tab group, not into it, as ctrl+shift+pageup steps around a group.
  const next = at.group && at.group !== selected.group ? at.group : (at.splitview ?? at);
  if (target.after) gBrowser.moveTabAfter(block, next);
  else gBrowser.moveTabBefore(block, next);
  // Firefox keeps pinned and unpinned tabs apart, so a move across that line does nothing.
  const now = number();
  return now === was ? `tab is tab ${now} already` : `tab moved to ${now}`;
}

/**
 * page.open (`:open text`) and `:tabnew text`: load what was typed as the URL bar would, through
 * URIFixup with keyword lookup (`allowThirdPartyFixup`: `example.com` gets a scheme, words go to
 * the default search engine; spec m1-cmdline, Settled). Every Vimma open that loads with the
 * system principal comes through here, so `refusedScheme` (`p`'s check) refuses `javascript:`
 * and `data:` first: Gecko lets a system-principal load put a `data:` page top-level (issue #98).
 * @param options  `userContextId`: the container of the workspace a route names for `:drop`'s
 *   miss (docs/specs/drop.md, decision 18), else the active workspace's; `fixup: false`: `text`
 *   is a URL already fixed up without keyword lookup, so it is loaded as it is (decision 14)
 * @returns false when refused (a `javascript:` or `data:` URL); nothing is loaded
 */
export function openUrl(
  win: BrowserWindow,
  text: string,
  where: "current" | "tab",
  { userContextId, fixup = true }: { userContextId?: number; fixup?: boolean } = {},
): boolean {
  if (refusedScheme(text)) return false;
  (
    win as unknown as {
      openTrustedLinkIn: (url: string, where: string, params: OpenLinkParams) => void;
    }
  ).openTrustedLinkIn(text, where, {
    allowThirdPartyFixup: fixup,
    inBackground: false,
    ...(userContextId === undefined ? {} : { userContextId }),
  });
  return true;
}

/**
 * `:open text` and `:tabnew text` (docs/specs/search-engines.md, decision 5): a search alias
 * (`@gh cats`, Vimma's or Firefox's own `@google`) or a Places bookmark keyword at the start
 * resolves as the URL bar resolves it, with Firefox's own function; anything else goes through
 * `openUrl` as before. The resolved URL is checked again (a keyword bookmarklet is a
 * `javascript:` URL) and loaded without fixup, its POST data passed on. The principal is never
 * inherited (`mayInheritPrincipal` is ignored). `? @gh cats` searches the default engine for
 * the literal text, as URIFixup's `?` prefix does.
 * @returns false when refused; nothing is loaded
 */
export async function openTyped(
  win: BrowserWindow,
  text: string,
  where: "current" | "tab",
): Promise<boolean> {
  if (refusedScheme(text)) return false;
  // The tab it was typed in, before the lookup yields: a workspace switch meanwhile (into the
  // agent workspace, say) must not send the query, or a POST body, to another tab.
  const gBrowser = win.gBrowser;
  const typedIn = gBrowser.selectedBrowser;
  const r: { url: string; postData: unknown } =
    await lazy.UrlbarUtils.getShortcutOrURIAndPostData(text);
  const moved = gBrowser.selectedBrowser !== typedIn;
  if (!r.url || r.url === text) {
    if (!moved) return openUrl(win, text, where);
    r.url = text;
  } else if (refusedScheme(r.url)) return false;
  const params: OpenLinkParams = { postData: r.postData, inBackground: false };
  if (r.url === text) params.allowThirdPartyFixup = true;
  if (moved) {
    // Where it was typed: that tab, or a new tab in its container, left in the background.
    if (where === "current") params.targetBrowser = typedIn;
    else {
      params.userContextId = typedIn.browsingContext?.originAttributes.userContextId ?? 0;
      params.inBackground = true;
    }
  }
  (
    win as unknown as {
      openTrustedLinkIn: (url: string, where: string, params: OpenLinkParams) => void;
    }
  ).openTrustedLinkIn(r.url, where, params);
  return true;
}

export const BLOCKED_URL_TEXT =
  "blocked: javascript: and data: URLs can't be opened from the command line";

/**
 * `:open` / `:tabnew` text, or the notice saying why not.
 * @returns settled once the page is opened (not loaded) or refused, for a chain's next step
 */
export function openOrSay(
  s: WindowState,
  text: string,
  where: "current" | "tab",
): Promise<void> | undefined {
  const refused = () => s.notice.show(BLOCKED_URL_TEXT, { error: true });
  // Said at once for the text as typed; a keyword resolving to one is known after the lookup.
  if (refusedScheme(text)) {
    refused();
    return;
  }
  return openTyped(s.win, text, where)
    .then((opened) => {
      if (!opened) refused();
    })
    .catch((e) => console.error("vimma: cannot open", e));
}

/**
 * `tab.rename`: with a name (`:tabrename foo`) sets the label at once, else opens the prompt.
 * @param emit  the host's redraw
 */
export function renameTab(
  s: WindowState,
  text: string | undefined,
  emit: (s: WindowState) => void,
) {
  const tab = (s.win as unknown as { gBrowser: { selectedTab: Element } }).gBrowser.selectedTab;
  if (text) {
    setTabLabel(tab, text);
    emit(s);
  } else {
    s.rename.open(tab, getTabLabel(tab) ?? "");
  }
}
