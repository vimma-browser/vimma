/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The control socket's `state` is a read (docs/security/01-control-socket.md S9): it changes
// no mode, a resize mode with no panes left included. Resize mode ends where the panes go
// (browser_vimma_pane_swap_resize.js), never on a read.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global E10SUtils -- a browser window global */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl, ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(ENABLED_PREF);
  await VimmaControl.settled();
});

add_task(async function state_leaves_a_stale_resize_mode_as_it_found_it() {
  Services.prefs.setBoolPref(ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  Assert.equal((await c.handshake({ protocol: 1 }))?.type, "welcome", "a full connection");
  Assert.ok(!PaneViews.get(window)?.panes, "one pane");

  const state = /** @type {{ resize: boolean }} */ (VimmaHost._state(window));
  // What a missed reset would leave: the flag on with no panes to resize.
  state.resize = true;
  try {
    const first = await c.call("state");
    Assert.ok(first?.ok, "state answers");
    Assert.notEqual(first.result.mode, "resize", "no resize mode is reported without panes");
    Assert.strictEqual(state.resize, true, "state left the resize flag as it found it");
    const second = await c.call("state");
    Assert.deepEqual(second.result, first.result, "a second read says the same");
    Assert.strictEqual(state.resize, true, "and still left the flag alone");
  } finally {
    state.resize = false;
    c.close();
  }
});

// docs/specs/tab-sleep.md, behaviour 15 and decision 18: a sleeping tab is listed asleep, read
// without loading it.
add_task(async function state_lists_asleep_true_for_a_sleeping_tab_and_does_not_load_it() {
  Services.prefs.setBoolPref(ENABLED_PREF, true);
  await VimmaControl.settled();
  const url = "https://example.com/?asleep";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await TestUtils.waitForCondition(() => !tab.hasAttribute("busy"), "the tab is done loading");
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  try {
    Assert.equal((await c.handshake({ protocol: 1 }))?.type, "welcome", "a full connection");
    /** @returns {Promise<{ url: string | null, asleep?: boolean }[]>} */
    const tabs = async () => (await c.call("state")).result.tabs;
    const awake = (await tabs()).find((t) => t.url === url);
    Assert.ok(awake, "the tab is listed");
    Assert.ok(!("asleep" in /** @type {object} */ (awake)), "an awake tab has no asleep field");

    await gBrowser.prepareDiscardBrowser(tab);
    Assert.ok(gBrowser.discardBrowser(tab, false), "Firefox discards the tab");
    const listed = await tabs();
    const sleeping = listed.find((t) => t.url === url);
    Assert.strictEqual(sleeping?.asleep, true, "the sleeping tab is listed asleep: true");
    Assert.ok(
      listed.filter((t) => t !== sleeping).every((t) => !("asleep" in t)),
      "no other tab is",
    );
    Assert.ok(!tab.linkedPanel, "reading state left the tab asleep");
  } finally {
    c.close();
    gBrowser.removeTab(tab);
  }
});

// docs/specs/m0-control-protocol-and-vimma-ctl.md, `loading`: a sleeping tab woken by selecting
// it is loading from that moment until its page is there. SessionStore takes the tab's `pending`
// away as it starts the restore, before the tab is `busy` or its browser reports a load: an e2e
// scenario that waited for `loading: false` then went on with the page not there yet (#1863).
add_task(async function state_lists_a_woken_tab_as_loading_until_its_page_is_there() {
  const url = "https://example.com/?woken";
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await TestUtils.waitForCondition(() => !tab.hasAttribute("busy"), "the tab is done loading");
  await gBrowser.prepareDiscardBrowser(tab);
  Assert.ok(gBrowser.discardBrowser(tab, false), "Firefox discards the tab");
  const asleep = VimmaControl._commands.state().tabs[gBrowser.visibleTabs.indexOf(tab)];
  Assert.strictEqual(asleep.asleep, true, "the tab sleeps");
  const before = gBrowser.selectedTab;
  try {
    gBrowser.selectedTab = tab;
    await readsLoadingUntilThere(tab, url);
  } finally {
    gBrowser.selectedTab = before;
    gBrowser.removeTab(tab);
  }
});

// The same for the selected tab of a restored window, as after a restart: SessionStore starts its
// restore after the window's delayed startup has finished (#1863).
add_task(async function state_lists_a_restored_windows_tab_as_loading_until_its_page_is_there() {
  const url = "https://example.com/?restored";
  const win = await openRestoredWindow(url);
  try {
    const tab = await restoreStarted(win);
    await readsLoadingUntilThere(tab, url);
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

// A restore stopped once its page has committed reads as stopped, as any stopped page does,
// though SessionStore still counts the tab restoring: it ends a restore only at the page's load.
add_task(async function state_lists_a_restored_tab_stopped_after_its_page_came_as_not_loading() {
  const dir = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
  const url = `https://example.com${dir}file_vimma_slow.sjs`;
  const win = await openRestoredWindow(url);
  try {
    const tab = await restoreStarted(win);
    const browser = tab.linkedBrowser;
    await TestUtils.waitForCondition(() => pageThere(browser), "the slow page commits");
    browser.stop();
    await TestUtils.waitForCondition(
      () => listedIn(tab)?.loading === false,
      "stopped, it is not loading",
    );
    info(`SessionStore counts it restoring: ${SessionStore.isTabRestoring(tab)}`);
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

/**
 * A new window, focused, restoring one tab on `url` in main's container.
 * @param {string} url
 */
async function openRestoredWindow(url) {
  const main = WorkspaceStore.definitions.workspaces.find((d) => d.name === "main");
  const win = await BrowserTestUtils.openNewBrowserWindow();
  await WindowWorkspaces.get(win)?.ready;
  await SimpleTest.promiseFocus(win);
  const entries = [{ url, triggeringPrincipal_base64: E10SUtils.SERIALIZED_SYSTEMPRINCIPAL }];
  const winState = { tabs: [{ entries, userContextId: main?.userContextId ?? 0 }], selected: 1 };
  SessionStore.setWindowState(win, JSON.stringify({ windows: [winState] }), true);
  return win;
}

/**
 * The window's selected tab from the turn SessionStore starts its restore, a few turns after
 * setWindowState.
 * @param {BrowserWindow} win
 */
async function restoreStarted(win) {
  const restoring = () => {
    const t = win.gBrowser.selectedTab;
    return SessionStore.isTabRestoring(t) && !t.hasAttribute("pending") ? t : null;
  };
  for (const end = Date.now() + 10000; !restoring() && Date.now() < end;) {
    await TestUtils.waitForTick();
  }
  const tab = restoring();
  Assert.ok(tab, "SessionStore restores the window's tab");
  return /** @type {MozTabbrowserTab} */ (tab);
}

/**
 * Whether `browser`'s page has committed: it has left its initial document and about:blank.
 * @param {MozBrowser} browser
 */
const pageThere = (browser) =>
  browser.currentURI?.spec !== "about:blank" &&
  browser.browsingContext?.currentWindowGlobal?.isInitialDocument === false;

/**
 * `tab` as `state` lists it, found by its browser's id (the state is the top window's).
 * @param {MozTabbrowserTab} tab
 * @returns {{ loading: boolean, asleep?: boolean } | undefined}
 */
const listedIn = (tab) =>
  VimmaControl._commands.state().tabs.find((t) => t.id === String(tab.linkedBrowser.browserId));

/**
 * Reads `state` in every turn from now, the turn `tab`'s restore started, until its page has
 * committed: each read must list it loading. Then, once SessionStore has restored it, not.
 * @param {MozTabbrowserTab} tab @param {string} url
 */
async function readsLoadingUntilThere(tab, url) {
  /** @type {string[]} */
  const wrong = [];
  let reads = 0;
  while (!pageThere(tab.linkedBrowser)) {
    const t = listedIn(tab);
    reads++;
    if (t?.loading !== true || "asleep" in t) {
      wrong.push(`read ${reads}: ${JSON.stringify(t)} busy=${tab.hasAttribute("busy")}`);
    }
    await TestUtils.waitForTick();
  }
  Assert.greater(reads, 0, "state was read while the page was still to come");
  Assert.deepEqual(wrong.slice(0, 3), [], "every read before the page was there said loading");
  Assert.equal(wrong.length, 0, `reads that said otherwise, of ${reads}`);
  await TestUtils.waitForCondition(
    () => !SessionStore.isTabRestoring(tab) && !tab.hasAttribute("busy"),
    "SessionStore has restored the tab",
  );
  Assert.equal(tab.linkedBrowser.currentURI.spec, url, "the page is back");
  Assert.strictEqual(listedIn(tab)?.loading, false, "and once it is, not loading");
}
