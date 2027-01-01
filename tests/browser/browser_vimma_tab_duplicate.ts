/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2842: duplicate_tab (`:tabduplicate`) opens the current tab again right after it, with
// its back and forward history, and selects it. The copy keeps the tab's container, so it stays
// in the tab's workspace (the agent workspace included, where it keeps the tab's conversation),
// lands after a split rather than inside it, and stays in a private window.

"use strict";

/* global focusContent, waitUntil, runCommandLine, historyOf -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { workspaceOfTab } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/workspaces.mjs",
);
const { own, ownerOf } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-tabs.mjs",
);
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
);

const PAGE = "https://example.com/";
const mac = { mac: Services.appinfo.OS === "Darwin" };

const created: string[] = [];

const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainDef = () =>
  WorkspaceStore.definitions.workspaces.find(
    (w: WorkspaceDefinition) => w.name === "main",
  ) as ContainedWorkspace;

registerCleanupFunction(async () => {
  VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  ww().switchTo({ id: mainDef().id });
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  for (const id of created) await WorkspaceStore.deleteWorkspace(id, { confirmed: true });
});

/** Each tab's URL query, "start" for a page without one. */
function names(tabs: MozTabbrowserTab[]) {
  return tabs.map((t) => t.linkedBrowser.currentURI.spec.split("?")[1] ?? "start");
}

const shown = () => names(gBrowser.visibleTabs);

/** Closes every tab but the first, then opens loaded tabs `t1`..`t{n}` after it. */
async function fresh(n: number) {
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  const tabs: MozTabbrowserTab[] = [];
  for (let i = 1; i <= n; i++) {
    const tab = BrowserTestUtils.addTab(gBrowser, `${PAGE}?t${i}`);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
    tabs.push(tab);
  }
  return tabs;
}

/** Loads `url` in `tab`, a new entry in its history. */
async function visit(tab: MozTabbrowserTab, url: string) {
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
}

/** Selects `tab` and focuses its page, so bare keys are normal mode's. */
async function selectPage(tab: MozTabbrowserTab, win: BrowserWindow = window) {
  if (win.gBrowser.selectedTab !== tab) await BrowserTestUtils.switchTab(win.gBrowser, tab);
  if (win === window) await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(win).mode === "normal", "the page is in normal mode");
}

/**
 * Runs `:tabduplicate` on `win`'s selected tab; resolves with the copy once it is selected and
 * has loaded.
 */
async function duplicate(win: BrowserWindow = window, line = "tabduplicate") {
  const source = win.gBrowser.selectedTab;
  const count = win.gBrowser.tabs.length;
  await runCommandLine(line, win);
  await waitUntil(() => win.gBrowser.tabs.length === count + 1, `:${line} opened a tab`);
  await waitUntil(() => win.gBrowser.selectedTab !== source, "and selected it");
  const copy = win.gBrowser.selectedTab;
  await waitUntil(
    () =>
      !copy.hasAttribute("pending") &&
      !copy.hasAttribute("busy") &&
      copy.linkedBrowser.currentURI.spec === source.linkedBrowser.currentURI.spec,
    "the copy has loaded the tab's page",
  );
  return copy;
}

add_task(async function the_copy_comes_right_after_with_its_history() {
  const tabs = await fresh(3);
  await visit(tabs[0], `${PAGE}?t1b`);
  await visit(tabs[0], `${PAGE}?t1c`);
  tabs[0].linkedBrowser.goBack();
  await waitUntil(
    () =>
      tabs[0].linkedBrowser.currentURI.spec === `${PAGE}?t1b` &&
      !tabs[0].linkedBrowser.webProgress?.isLoadingDocument,
    "back on t1b",
  );
  await selectPage(tabs[0]);

  const copy = await duplicate();
  Assert.deepEqual(shown(), ["start", "t1b", "t1b", "t2", "t3"], "right after the tab");
  Assert.equal(gBrowser.tabs.indexOf(copy), gBrowser.tabs.indexOf(tabs[0]) + 1, "its neighbour");
  const history = historyOf(copy.linkedBrowser);
  Assert.equal(history.count, 3, "the copy has the tab's three entries");
  Assert.equal(history.index, 1, "at the same place, with one back and one forward");
  Assert.equal(copy.userContextId, tabs[0].userContextId, "in the tab's container");
  Assert.equal(
    workspaceOfTab(ww().model, ww().idOf(copy))?.id,
    workspaceOfTab(ww().model, ww().idOf(tabs[0]))?.id,
    "in the tab's workspace",
  );
  Assert.notEqual(ww().idOf(copy), ww().idOf(tabs[0]), "a tab of its own in the model");
});

add_task(async function the_action_name_and_a_bound_key_duplicate_too() {
  const tabs = await fresh(2);
  await selectPage(tabs[1]);
  const copy = await duplicate(window, "duplicate_tab");
  Assert.deepEqual(shown(), ["start", "t1", "t2", "t2"], ":duplicate_tab, after t2");

  VimmaHost.configure({ keymap: compileKeymap({ keys: { duplicate_tab: ["F8"] } }, mac) });
  await selectPage(copy);
  const count = gBrowser.tabs.length;
  EventUtils.synthesizeKey("KEY_F8");
  await waitUntil(() => gBrowser.tabs.length === count + 1, "F8 duplicated the tab");
  await waitUntil(() => gBrowser.selectedTab !== copy, "and selected the copy");
  VimmaHost.configure({ keymap: compileKeymap({}, mac) });
});

add_task(async function a_pane_of_a_split_is_copied_after_the_split() {
  const tabs = await fresh(4);
  await BrowserTestUtils.switchTab(gBrowser, tabs[1]);
  gBrowser.addTabSplitView([tabs[1], tabs[2]], { insertBefore: tabs[1] });
  await waitUntil(() => !!tabs[1].splitview && tabs[2].splitview === tabs[1].splitview, "t2 | t3");
  await selectPage(tabs[1]);
  const copy = await duplicate();
  Assert.deepEqual(shown(), ["start", "t1", "t2", "t3", "t2", "t4"], "after the split, not in it");
  Assert.ok(!copy.splitview, "the copy is a tab of its own");
  Assert.ok(tabs[1].splitview && tabs[2].splitview === tabs[1].splitview, "the split is whole");
  tabs[1].splitview.unsplitTabs();
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

add_task(async function another_workspaces_tab_stays_in_its_workspace() {
  const other = WorkspaceStore.addWorkspace({
    name: "td-other",
    color: "blue",
    icon: "briefcase",
  }) as ContainedWorkspace;
  created.push(other.id);
  await fresh(1);
  ww().switchTo({ id: other.id });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?o1`);
  Assert.equal(tab.userContextId, other.userContextId, "sanity: a tab of td-other's container");
  await selectPage(tab);
  const copy = await duplicate();
  Assert.equal(copy.userContextId, other.userContextId, "the copy keeps td-other's container");
  Assert.equal(workspaceOfTab(ww().model, ww().idOf(copy))?.id, other.id, "in td-other");
  Assert.ok(!ww().isForeign(copy), "as one of its own");
  ww().switchTo({ id: mainDef().id });
  Assert.ok(copy.hidden, "hidden with td-other");
});

add_task(async function an_agent_tab_is_copied_into_its_workspace_and_conversation() {
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  Assert.ok(agent, "sanity: the agent workspace exists");
  await fresh(1);
  ww().switchTo({ id: agent.id });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?a1`);
  Assert.equal(tab.userContextId, agent.userContextId, "sanity: the agent workspace's container");
  own(tab, "builtin:2842");
  await selectPage(tab);
  const copy = await duplicate();
  Assert.equal(copy.userContextId, agent.userContextId, "the agent workspace's container");
  Assert.equal(workspaceOfTab(ww().model, ww().idOf(copy))?.id, agent.id, "in its workspace");
  Assert.equal(ownerOf(copy), "builtin:2842", "the tab's conversation's, as a tab opened from it");
  ww().switchTo({ id: mainDef().id });
});

add_task(async function a_private_windows_tab_stays_private() {
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, `${PAGE}?p1`);
    await selectPage(tab, win);
    const copy = await duplicate(win);
    Assert.ok(copy.ownerDocument.defaultView === win, "in the private window");
    Assert.ok(PrivateBrowsingUtils.isBrowserPrivate(copy.linkedBrowser), "and private");
    Assert.equal(win.gBrowser.tabs.indexOf(copy), win.gBrowser.tabs.indexOf(tab) + 1, "after it");
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});
