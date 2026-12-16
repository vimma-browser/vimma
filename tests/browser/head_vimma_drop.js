/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Shared by browser_vimma_drop.js and browser_vimma_drop_windows.js (docs/specs/drop.md): pages
// in a workspace's container, `:line` typed in a window, and the notice.

"use strict";

/* exported DropTest */
/* global vimmaStateOf, waitUntil -- from head.js */

const DropTest = (() => {
  /** @type {VimmaModules["chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs"]["WorkspaceStore"]} */
  const WorkspaceStore = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
  ).WorkspaceStore;
  /** @type {VimmaModules["chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs"]["WindowWorkspaces"]} */
  const WindowWorkspaces = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
  ).WindowWorkspaces;

  /** @param {string} name */
  const def = (name) =>
    /** @type {ContainedWorkspace} */ (
      WorkspaceStore.definitions.workspaces.find((w) => w.name === name)
    );

  /** @param {BrowserWindow} [win] */
  const ww = (win = window) => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(win));

  /** @param {BrowserWindow} [win] */
  const activeName = (win = window) =>
    /** @type {WorkspaceState} */ (
      ww(win).model.workspaces.find((w) => w.id === ww(win).model.active)
    ).name;

  /**
   * The notice's text, shown or hidden. A "nothing is said" check reads it after clearNotice, so
   * that a notice given and hidden again before the check still counts as said.
   * @param {Window} [win]
   */
  const noticeTextShownOrHidden = (win = window) =>
    win.document.getElementById("vimma-notice")?.textContent ?? "";

  /** Hides the notice and forgets its text (a hidden notice keeps it). @param {BrowserWindow} [win] */
  const clearNotice = (win = window) => {
    vimmaStateOf(win).notice.hide();
    const el = win.document.getElementById("vimma-notice");
    if (el) el.textContent = "";
  };

  /**
   * A tab loaded with `url` in `win`, in container `userContextId` when given (so in the
   * workspace owning it), not selected.
   * @param {string} url
   * @param {{ win?: BrowserWindow, userContextId?: number }} [opts]
   */
  async function openAt(url, { win = window, userContextId } = {}) {
    const tab = win.gBrowser.addTab(url, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      ...(userContextId !== undefined ? { userContextId } : {}),
    });
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
    return tab;
  }

  /**
   * Selects `tab` in its window and waits for its page to have focus, in normal mode.
   * @param {MozTabbrowserTab} tab
   */
  async function focusTab(tab) {
    const win = /** @type {BrowserWindow} */ (tab.ownerDocument.defaultView);
    win.gBrowser.selectedTab = tab;
    const browser = tab.linkedBrowser;
    await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
    await SimpleTest.promiseFocus(win);
    await SimpleTest.promiseFocus(browser);
    await waitUntil(() => win.document.activeElement === browser, "the page has focus");
  }

  /**
   * `:line` Enter in the window of the selected `tab`, which gets focus first.
   * @param {string} line
   * @param {MozTabbrowserTab} tab
   */
  async function runIn(line, tab) {
    const win = /** @type {BrowserWindow} */ (tab.ownerDocument.defaultView);
    await focusTab(tab);
    EventUtils.synthesizeKey(":", { shiftKey: true }, win);
    EventUtils.sendString(line, win);
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
  }

  /**
   * Resolves with the next tab opened in `win`.
   * @param {BrowserWindow} [win]
   */
  const nextTab = (win = window) =>
    BrowserTestUtils.waitForEvent(win.gBrowser.tabContainer, "TabOpen").then(
      (e) => /** @type {MozTabbrowserTab} */ (e.target),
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
  async function loadedUrl(/** @type {MozTabbrowserTab} */ tab) {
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
