/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Tab search (docs/specs/tab-search.md): what the goto picker lists beyond this window's tabs,
// and Enter on a row. Collects every browser window on the same side of the private line
// (decision 5), most recent first, and SessionStore's recently closed tabs and windows; core
// tabsearch.ts orders, filters and caps them. Nothing here loads a tab or fetches anything.
// `ctrl+x` closes a listed open tab (decision 7, since changed).

import { PRIVATE_NAME } from "../core/privatews.mjs";
import { PINNED_TEXT } from "../core/sidepanel.mjs";
import { TAB_SEARCH_CLOSED_DEFAULT, tabSearchItems } from "../core/tabsearch.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { isLastTabInWindow } from "./close-last-ops.mjs";
import { gotoItems, tabById } from "./goto.mjs";
import { closeTabById } from "./tab-ops.mjs";
import { isPrivateBrowsing, isPrivateWorkspace } from "./private-ops.mjs";

import type { PickerItem } from "../core/picker.mjs";
import type { ClosedTab, ClosedWindow, TabSearchClosed } from "../core/tabsearch.mjs";
import type { LastTabRule } from "./close-last-ops.mjs";

const lazy = {} as Lazy<"BrowserWindowTracker" | "SessionStore">;
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

let setting: TabSearchClosed = TAB_SEARCH_CLOSED_DEFAULT;

export const TabSearch = {
  /** `[tabs] search_closed` of the config just read, from the next time tab search opens. */
  configure(value: TabSearchClosed) {
    setting = value;
  },

  get setting() {
    return setting;
  },

  /** A query lists the closed matches after the open ones ("last"). */
  get closedLast() {
    return setting === "last";
  },
};

const isBrowserWindow = (w: EarlyBrowserWindow) =>
  !w.closed && w.toolbar?.visible !== false && !!w.gBrowser;

/**
 * The windows tab search lists, this one first, then the rest most recent first. Live grep's
 * wider scopes take the same windows (host/grep.mts).
 */
export function windowsFrom(win: BrowserWindow): BrowserWindow[] {
  const others = lazy.BrowserWindowTracker.orderedWindows.filter(
    (w) => w !== win && isBrowserWindow(w),
  );
  return [win, ...others];
}

/**
 * The URL of a closed tab's saved state: its current history entry.
 */
function closedUrl(state: SessionTabState | undefined) {
  const entries = state?.entries ?? [];
  const entry = entries[(state?.index ?? entries.length) - 1] ?? entries.at(-1);
  return entry?.url ?? "";
}

/**
 * Recently closed tabs on this side of the private line. SessionStore never keeps a private
 * tab closed in a normal window, and `private` restricts the windows it reads.
 */
function closedTabs(inPrivate: boolean): ClosedTab[] {
  const agentId = WorkspaceStore.agent?.id ?? null;
  const data = lazy.SessionStore.getClosedTabData({ private: inPrivate });
  return data.map((c) => {
    // A conversation's container counts as the agent workspace's (agent-chat-v2 V22).
    const owner = WorkspaceStore.workspaceOfContainer(c.state?.userContextId ?? 0);
    return {
      closedId: c.closedId,
      title: c.title ?? "",
      url: closedUrl(c.state),
      closedAt: c.closedAt ?? 0,
      private: inPrivate,
      workspaceName: inPrivate ? PRIVATE_NAME : (owner?.name ?? ""),
      ...(owner && owner.id === agentId ? { agent: true } : {}),
    };
  });
}

/**
 * Recently closed windows (never private ones: Firefox keeps none).
 */
function closedWindows(): ClosedWindow[] {
  const data = lazy.SessionStore.getClosedWindowData();
  return data.map((w) => ({
    closedId: w.closedId,
    title: w.title ?? "",
    tabCount: w.tabs?.length ?? 0,
    closedAt: w.closedAt ?? 0,
  }));
}

/**
 * Everything tab search lists for `win`, and the window each open tab's row belongs to.
 */
export function tabSearchList(win: BrowserWindow): {
  items: PickerItem[];
  windowOf: Map<string, BrowserWindow>;
} {
  const inPrivate = isPrivateWorkspace(win);
  const agentId = WorkspaceStore.agent?.id ?? null;
  const windows = windowsFrom(win).filter((w) => isPrivateWorkspace(w) === inPrivate);
  const windowOf: Map<string, BrowserWindow> = new Map();
  const listed = windows.map((w) => {
    const items = gotoItems(w, { agentId, ...(inPrivate ? { name: PRIVATE_NAME } : {}) });
    for (const item of items) windowOf.set(item.tabId, w);
    return { private: inPrivate, items };
  });
  const items = tabSearchItems({
    private: inPrivate,
    windows: listed,
    closedTabs: closedTabs(isPrivateBrowsing(win)),
    closedWindows: inPrivate ? [] : closedWindows(),
    searchClosed: setting,
  });
  return { items, windowOf };
}

/**
 * Enter on an open tab's row: that window to the front, if it is another, and the tab selected
 * there; its workspace becomes current as for any selection (WindowWorkspaces' TabSelect).
 * @param win  the window searching
 * @param target  the row's window
 */
export function goToTab(win: BrowserWindow, target: BrowserWindow | undefined, tabId: string) {
  const into = target && !target.closed ? target : win;
  const tab = tabById(into, tabId);
  if (!tab) return;
  if (into !== win) into.focus();
  into.gBrowser.selectedTab = tab;
}

/**
 * `ctrl+x` on an open tab's row (decision 7, since changed): closes that tab in the window that
 * holds it, as the side panel's `x` does there, so that window's `[tabs] close_last`, the page's
 * leave question and the recently closed list apply, and nothing is selected first. Only a row
 * the list showed is closed: `target` is the window tab search listed it in (absent for any other
 * id), so the private line and the windows tab search reads hold here too.
 * @param win  the window searching
 * @param target  the row's window
 * @param options  `rule`: a window's close_last rule; `closeList`: tab search closes, for a close
 *   that needs the screen; `holding`: this window's tab while Firefox closes it (null after);
 *   `listed`: the rows are listed again, once the tab has closed
 * @returns what to say instead (a pinned tab), or undefined
 */
export function closeListedTab(
  win: BrowserWindow,
  target: BrowserWindow | undefined,
  tabId: string,
  {
    rule,
    closeList,
    holding,
    listed,
  }: {
    rule: (win: BrowserWindow) => LastTabRule | null;
    closeList: () => void;
    holding: (tab: MozTabbrowserTab | null) => void;
    listed: () => void;
  },
): string | undefined {
  if (!target || target.closed) return undefined;
  const tab = tabById(target, tabId);
  if (!tab || tab.closing) return undefined;
  if (tab.pinned) return PINNED_TEXT;
  // A window's last shown tab: its close_last rule may open the workspace picker, ask, or close
  // the window, so the list goes and that window comes to the front, as Enter brings it.
  const last = isLastTabInWindow(target, tab);
  // A page that may ask before it leaves: Firefox selects its tab for the question
  // (Tabbrowser `#beginRemoveTab`, `DOMWillOpenModalDialog`), which the modal list would cover.
  const browser = tab.linkedBrowser;
  const asks = !!tab.linkedPanel && (!browser.isRemoteBrowser || browser.hasBeforeUnload);
  if (last || (asks && target === win)) closeList();
  if (last && target !== win) target.focus();
  // TabClose comes as the tab starts closing; the rows are read after the workspaces hear it.
  const relist = () => win.setTimeout(listed, 0);
  tab.addEventListener("TabClose", relist, { once: true });
  // Firefox selects the next tab while closing this one (Tabbrowser `#beginRemoveTab`), within
  // this call; that TabSelect is the list's own and leaves it open.
  if (target === win) holding(tab);
  try {
    closeTabById(target, tab, rule(target));
  } finally {
    holding(null);
  }
  // The page's leave question answered "stay": the tab is still open.
  if (!tab.closing) tab.removeEventListener("TabClose", relist);
  return undefined;
}

const CLOSED_CHANGED = "sessionstore-closed-objects-changed";

/**
 * While tab search is open: `changed` runs when SessionStore's recently closed tabs or windows
 * change. A tab closed with `ctrl+x` joins them only once its final state has come back from the
 * content process, after TabClose (SessionStore `onTabClose`, `onFinalTabStateUpdateComplete`).
 * @returns what stops it
 */
export function watchClosed(changed: () => void): () => void {
  const observer = () => changed();
  Services.obs.addObserver(observer, CLOSED_CHANGED);
  return () => Services.obs.removeObserver(observer, CLOSED_CHANGED);
}

/**
 * Enter on a recently closed row: the tab reopens in this window (its container, so its
 * workspace, comes with its saved state) and is selected; a closed window reopens. Live grep's
 * closed rows reopen the same way (host/grep.mts). Returns the reopened tab or window; undefined
 * when the entry is gone (restored or forgotten since it was listed).
 * @param id  `closed:<closedId>` or `closedwin:<closedId>`
 */
export function reopenClosed(
  win: BrowserWindow,
  id: string,
): MozTabbrowserTab | ChromeWindow | undefined {
  const m = /^closed(win)?:(\d+)$/.exec(id);
  if (!m) return undefined;
  const closedId = Number(m[2]);
  if (m[1]) return lazy.SessionStore.undoCloseById(closedId);
  return lazy.SessionStore.undoCloseById(closedId, isPrivateBrowsing(win), win);
}
