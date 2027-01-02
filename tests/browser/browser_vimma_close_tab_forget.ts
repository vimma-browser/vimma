/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2842: close_tab_forget closes the current tab as close_tab does, but leaves it out of
// the recently closed tabs, so restore_tab cannot bring it back and the next start has no trace
// of it. Browsing history keeps the page. Split panes, private windows and a window's last tab
// behave as close_tab's.

"use strict";

/* global focusContent, waitUntil, runCommandLine -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { CloseLastTab } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/close-last-ops.mjs",
);
const { SessionStore: Sessions } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);
const { TabStateFlusher: Flusher } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
);

const PAGE = "https://example.com/";
const mac = { mac: Services.appinfo.OS === "Darwin" };

registerCleanupFunction(async () => {
  VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  CloseLastTab.configure("picker");
  for (const w of [...Services.wm.getEnumerator("navigator:browser")]) {
    if (w !== window && !w.closed) await BrowserTestUtils.closeWindow(w);
  }
  await SimpleTest.promiseFocus(window);
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
});

const isClosed = (tab: MozTabbrowserTab) => tab.closing || !tab.isConnected;

/** Every other tab of `win` closed, then loaded tabs `?<names>` after the first, in order. */
async function fresh(names: string[], win: BrowserWindow = window) {
  while (win.gBrowser.tabs.length > 1) {
    win.gBrowser.removeTab(win.gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  const tabs: MozTabbrowserTab[] = [];
  for (const name of names) {
    const tab = BrowserTestUtils.addTab(win.gBrowser, `${PAGE}?${name}`);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
    tabs.push(tab);
  }
  return tabs;
}

/** Selects `tab` and focuses its page, so bare keys are normal mode's. */
async function selectPage(tab: MozTabbrowserTab, win: BrowserWindow = window) {
  await SimpleTest.promiseFocus(win);
  if (win.gBrowser.selectedTab !== tab) await BrowserTestUtils.switchTab(win.gBrowser, tab);
  if (win === window) await focusContent(tab.linkedBrowser);
  else {
    // head.js's focusContent reads this window's focus.
    await SimpleTest.promiseFocus(tab.linkedBrowser);
    await waitUntil(() => win.document.activeElement === tab.linkedBrowser, "the page has focus");
  }
  await waitUntil(() => VimmaHost.status(win).mode === "normal", "the page is in normal mode");
}

/** The whole session as the next start would read it, every tab's state flushed first. */
async function session() {
  for (const w of Services.wm.getEnumerator("navigator:browser")) {
    if (!w.closed) await Flusher.flushWindow(w);
  }
  return Sessions.getBrowserState();
}

/** The recently closed tabs of `win`, as JSON. */
const closedTabs = (win: BrowserWindow = window) =>
  JSON.stringify(Sessions.getClosedTabDataForWindow(win));

/** Runs `line` on the command line of `win`, waiting for `tab` to close. */
async function closeBy(line: string, tab: MozTabbrowserTab, win: BrowserWindow = window) {
  await runCommandLine(line, win);
  await waitUntil(() => isClosed(tab), `:${line} closed the tab`);
}

/**
 * Closes `witness` with close_tab and waits for SessionStore to record it. A tab's record is
 * added once its page's final state arrives, after the close: one closed before the witness
 * would be recorded by then.
 */
async function closeWitness(witness: MozTabbrowserTab, win: BrowserWindow = window) {
  const name = witness.linkedBrowser.currentURI.spec.split("?")[1] as string;
  await selectPage(witness, win);
  await closeBy("close_tab", witness, win);
  await waitUntil(() => closedTabs(win).includes(name), `close_tab recorded ${name}`);
}

add_task(async function setup() {
  await (WindowWorkspaces.get(window) as LiveWorkspaces).ready;
});

add_task(async function the_tab_closes_without_a_closed_tab_record() {
  const tabs = await fresh(["cf-witness", "cf-gone"]);
  await selectPage(tabs[1]);
  await closeBy("close_tab_forget", tabs[1]);
  Assert.equal(gBrowser.selectedTab, tabs[0], "the tab before it is selected, as for close_tab");
  await closeWitness(tabs[0]);
  Assert.ok(!closedTabs().includes("cf-gone"), "not in the recently closed tabs");
  Assert.ok(!(await session()).includes("cf-gone"), "the next start has no trace of it");

  // The last closed tab is the one close_tab closed, never the forgotten one.
  const back = Sessions.undoCloseTab(window, 0);
  await waitUntil(
    () => back.linkedBrowser.currentURI.spec === `${PAGE}?cf-witness`,
    "the reopened tab is the one close_tab closed",
  );
  Assert.ok(!closedTabs().includes("cf-gone"), "nothing left to bring the forgotten tab back");
});

add_task(async function browsing_history_keeps_the_page() {
  const tabs = await fresh(["cf-history"]);
  await selectPage(tabs[0]);
  await closeBy("close_tab_forget", tabs[0]);
  await waitUntil(
    () => PlacesUtils.history.hasVisits(`${PAGE}?cf-history`),
    "the page is still in the browsing history",
  );
});

add_task(async function a_bound_key_closes_and_forgets_too() {
  VimmaHost.configure({ keymap: compileKeymap({ keys: { close_tab_forget: ["F8"] } }, mac) });
  const tabs = await fresh(["cf-witness-key", "cf-key"]);
  await selectPage(tabs[1]);
  EventUtils.synthesizeKey("KEY_F8");
  await waitUntil(() => isClosed(tabs[1]), "F8 closed the tab");
  await closeWitness(tabs[0]);
  Assert.ok(!closedTabs().includes("cf-key"), "not in the recently closed tabs");
  VimmaHost.configure({ keymap: compileKeymap({}, mac) });
});

add_task(async function a_pane_of_a_split_is_forgotten_and_the_other_pane_selected() {
  const tabs = await fresh(["cf-a", "cf-b", "cf-c", "cf-d"]);
  await BrowserTestUtils.switchTab(gBrowser, tabs[1]);
  gBrowser.addTabSplitView([tabs[1], tabs[2]], { insertBefore: tabs[1] });
  await waitUntil(() => !!tabs[1].splitview && tabs[2].splitview === tabs[1].splitview, "b | c");
  await selectPage(tabs[1]);
  await closeBy("close_tab_forget", tabs[1]);
  Assert.equal(gBrowser.selectedTab, tabs[2], "the other pane is selected, as for close_tab");
  await closeWitness(tabs[0]);
  Assert.ok(!closedTabs().includes("cf-b"), "not in the recently closed tabs");
  // A pane's tab stays in the strip for its closing animation, and the session lists it until then.
  await waitUntil(() => !gBrowser.tabs.includes(tabs[1]), "the tab has left the strip");
  Assert.ok(!(await session()).includes("cf-b"), "the next start has no trace of it");
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

add_task(async function a_private_windows_tab_is_not_in_its_recently_closed_tabs() {
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const keep = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, `${PAGE}?p-keep`);
    const gone = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, `${PAGE}?p-gone`);
    await selectPage(gone, win);
    await closeBy("close_tab_forget", gone, win);
    await closeWitness(keep, win);
    Assert.ok(!closedTabs(win).includes("p-gone"), "not in the window's recently closed tabs");
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await SimpleTest.promiseFocus(window);
  }
});

add_task(async function a_windows_last_tab_follows_close_last_and_leaves_no_trace() {
  CloseLastTab.configure("quit");
  const win = await BrowserTestUtils.openNewBrowserWindow();
  await (WindowWorkspaces.get(win) as LiveWorkspaces).ready;
  const [tab] = await fresh(["cf-last"], win);
  for (const t of [...win.gBrowser.visibleTabs]) if (t !== tab) win.gBrowser.removeTab(t);
  await selectPage(tab, win);
  const closed = BrowserTestUtils.domWindowClosed(win);
  await closeBy("close_tab_forget", tab, win);
  await closed;
  Assert.ok(!(await session()).includes("cf-last"), "nor in the closed window's record");
  CloseLastTab.configure("picker");
  await SimpleTest.promiseFocus(window);
});
