/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Shared by browser_vimma_drop.ts and browser_vimma_drop_windows.ts (docs/specs/drop.md): pages
// in a workspace's container, `:line` typed in a window, and the notice.

"use strict";

/* exported DropTest */
/* global vimmaStateOf, waitUntil -- from head.js */

const DropTest = (() => {
  const WorkspaceStore: VimmaModules["chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs"]["WorkspaceStore"] =
    ChromeUtils.importESModule(
      "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
    ).WorkspaceStore;
  const WindowWorkspaces: VimmaModules["chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs"]["WindowWorkspaces"] =
    ChromeUtils.importESModule(
      "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
    ).WindowWorkspaces;

  const def = (name: string) =>
    WorkspaceStore.definitions.workspaces.find((w) => w.name === name) as ContainedWorkspace;

  const ww = (win: BrowserWindow = window) => WindowWorkspaces.get(win) as LiveWorkspaces;

  const activeName = (win: BrowserWindow = window) =>
    (ww(win).model.workspaces.find((w) => w.id === ww(win).model.active) as WorkspaceState).name;

  /**
   * The notice's text, shown or hidden. A "nothing is said" check reads it after clearNotice, so
   * that a notice given and hidden again before the check still counts as said.
   */
  const noticeTextShownOrHidden = (win: Window = window) =>
    win.document.getElementById("vimma-notice")?.textContent ?? "";

  /** Hides the notice and forgets its text (a hidden notice keeps it). */
  const clearNotice = (win: BrowserWindow = window) => {
    vimmaStateOf(win).notice.hide();
    const el = win.document.getElementById("vimma-notice");
    if (el) el.textContent = "";
  };

  /**
   * A tab loaded with `url` in `win`, in container `userContextId` when given (so in the
   * workspace owning it), not selected.
   */
  async function openAt(
    url: string,
    { win = window, userContextId }: { win?: BrowserWindow; userContextId?: number } = {},
  ) {
    const tab = win.gBrowser.addTab(url, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      ...(userContextId !== undefined ? { userContextId } : {}),
    });
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    return tab;
  }

  /** Selects `tab` in its window and waits for its page to have focus, in normal mode. */
  async function focusTab(tab: MozTabbrowserTab) {
    const win = tab.ownerDocument.defaultView as BrowserWindow;
    win.gBrowser.selectedTab = tab;
    const browser = tab.linkedBrowser;
    await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
    await SimpleTest.promiseFocus(win);
    await SimpleTest.promiseFocus(browser);
    await waitUntil(() => win.document.activeElement === browser, "the page has focus");
  }

  /** `:line` Enter in the window of the selected `tab`, which gets focus first. */
  async function runIn(line: string, tab: MozTabbrowserTab) {
    const win = tab.ownerDocument.defaultView as BrowserWindow;
    await focusTab(tab);
    EventUtils.synthesizeKey(":", { shiftKey: true }, win);
    EventUtils.sendString(line, win);
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
  }

  /** Resolves with the next tab opened in `win`. */
  const nextTab = (win: BrowserWindow = window) =>
    BrowserTestUtils.waitForEvent(win.gBrowser.tabContainer, "TabOpen").then(
      (e) => e.target as MozTabbrowserTab,
    );

  /**
   * Counts the tabs that open in every window until `stop()`.
   */
  function countOpens() {
    let opened = 0;
    const onOpen = () => opened++;
    const wins = [...Services.wm.getEnumerator("navigator:browser")];
    for (const w of wins) w.gBrowser.tabContainer.addEventListener("TabOpen", onOpen);
    return {
      get count() {
        return opened;
      },
      stop() {
        for (const w of wins) w.gBrowser.tabContainer.removeEventListener("TabOpen", onOpen);
      },
    };
  }

  /** The tab's page URL once it has loaded something other than about:blank. */
  async function loadedUrl(tab: MozTabbrowserTab) {
    const browser = tab.linkedBrowser;
    await waitUntil(
      () => browser.currentURI?.spec !== "about:blank" && !browser.webProgress?.isLoadingDocument,
      "the new tab has loaded its page",
    );
    return browser.currentURI.spec;
  }

  return {
    WorkspaceStore,
    def,
    ww,
    activeName,
    noticeTextShownOrHidden,
    clearNotice,
    openAt,
    focusTab,
    runIn,
    nextTab,
    countOpens,
    loadedUrl,
  };
})();
