/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2356: `:tabmove N`, `$`, `+N` and `-N` move the tab within its workspace, numbered as
// `{N}gt` numbers the tabs; a split moves as one block; another workspace's hidden tabs are
// skipped; a key bound to move_tab_to takes a count.

"use strict";

/* global focusContent -- from head.js */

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

const PAGE = "https://example.com/";
const NOTICE_ID = "vimma-notice";
const INPUT_ID = "vimma-cmdline-input";
const mac = { mac: Services.appinfo.OS === "Darwin" };

/** @type {string[]} */
const created = [];

const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));

registerCleanupFunction(async () => {
  VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
  for (const id of created) await WorkspaceStore.deleteWorkspace(id, { confirmed: true });
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

/** @param {() => unknown} cond @param {string} msg */
function until(cond, msg) {
  return TestUtils.waitForCondition(cond, msg, 50, 200);
}

/**
 * Names for messages: each tab's URL query, "start" for a page without one.
 * @param {MozTabbrowserTab[]} tabs
 */
function names(tabs) {
  return tabs.map((t) => t.linkedBrowser.currentURI.spec.split("?")[1] ?? "start");
}

/** The workspace's tabs by name, in order. */
const shown = () => names(gBrowser.visibleTabs);

/**
 * Closes every tab but the first, then opens loaded tabs `t1`..`t{n}` after it.
 * @param {number} n
 */
async function fresh(n) {
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
  /** @type {MozTabbrowserTab[]} */
  const tabs = [];
  for (let i = 1; i <= n; i++) {
    const tab = BrowserTestUtils.addTab(gBrowser, `${PAGE}?t${i}`);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
    tabs.push(tab);
  }
  return tabs;
}

/**
 * Selects `tab` and focuses its page, so bare keys are normal mode's.
 * @param {MozTabbrowserTab} tab
 */
async function selectPage(tab) {
  if (gBrowser.selectedTab !== tab) await BrowserTestUtils.switchTab(gBrowser, tab);
  await focusContent(tab.linkedBrowser);
  await until(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
}

function noticeText() {
  const n = document.getElementById(NOTICE_ID);
  return n && n.matches(":popover-open") && BrowserTestUtils.isVisible(n) ? n.textContent : "";
}

/**
 * `:line` Enter on the selected page; waits for the notice `said`.
 * @param {string} line
 * @param {string} said
 */
async function run(line, said) {
  // The last command's notice may still show the same text; this command's must show anew.
  const notice = document.getElementById(NOTICE_ID);
  if (notice?.matches(":popover-open")) notice.hidePopover();
  await selectPage(gBrowser.selectedTab);
  EventUtils.synthesizeKey(":", { shiftKey: true });
  const input = /** @type {HTMLInputElement} */ (document.getElementById(INPUT_ID));
  Assert.ok(input && !input.closest("[hidden]"), "the command line is open");
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter");
  await until(() => noticeText() === said, `:${line} says "${said}" (shows "${noticeText()}")`);
}

add_task(async function a_number_makes_the_tab_that_tab() {
  const tabs = await fresh(4);
  await selectPage(tabs[3]);
  await run("tabmove 2", "tab moved to 2");
  Assert.deepEqual(shown(), ["start", "t4", "t1", "t2", "t3"], ":tabmove 2 makes t4 tab 2");
  Assert.equal(gBrowser.selectedTab, tabs[3], "the moved tab stays selected");

  await run("tabm 4", "tab moved to 4");
  Assert.deepEqual(shown(), ["start", "t1", "t2", "t4", "t3"], ":tabm 4, moving right");
});

add_task(async function zero_dollar_and_past_the_end() {
  const tabs = await fresh(4);
  await selectPage(tabs[1]);
  await run("tabmove 0", "tab moved to 1");
  Assert.deepEqual(shown(), ["t2", "start", "t1", "t3", "t4"], ":tabmove 0 moves it first");
  await run("tabmove $", "tab moved to 5");
  Assert.deepEqual(shown(), ["start", "t1", "t3", "t4", "t2"], ":tabmove $ moves it last");
  await run("tabmove 1", "tab moved to 1");
  await run("tabmove 99", "tab moved to 5");
  Assert.deepEqual(shown(), ["start", "t1", "t3", "t4", "t2"], "a number past the end: last");
  await run("tabmove 1", "tab moved to 1");
  await run("tabmove", "tab moved to 5");
  Assert.deepEqual(shown(), ["start", "t1", "t3", "t4", "t2"], "bare :tabmove: last");
});

add_task(async function relative_moves_and_refusals() {
  const tabs = await fresh(4);
  await selectPage(tabs[1]);
  await run("tabmove +2", "tab moved to 5");
  Assert.deepEqual(shown(), ["start", "t1", "t3", "t4", "t2"], "+2 moves it two right");
  await run("tabmove -3", "tab moved to 2");
  Assert.deepEqual(shown(), ["start", "t2", "t1", "t3", "t4"], "-3 moves it three left");
  await run("tabmove 2", "tab is tab 2 already");
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString("tabmove x");
  EventUtils.synthesizeKey("KEY_Enter");
  const error = () => document.querySelector("#vimma-cmdline .vimma-cmdline-error")?.textContent;
  await until(
    () => error() === ":tabmove takes a tab number (1, 2, …), +N, -N or $",
    "the command line names the forms it takes",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.deepEqual(shown(), ["start", "t2", "t1", "t3", "t4"], "a refusal moves nothing");
});

add_task(async function a_split_moves_as_one_block() {
  const tabs = await fresh(4);
  await BrowserTestUtils.switchTab(gBrowser, tabs[1]);
  gBrowser.addTabSplitView([tabs[1], tabs[2]], { insertBefore: tabs[1] });
  await until(() => !!tabs[1].splitview && tabs[2].splitview === tabs[1].splitview, "t2 | t3");
  await selectPage(tabs[1]);
  await run("tabmove 1", "tab moved to 1");
  Assert.deepEqual(shown(), ["t2", "t3", "start", "t1", "t4"], "the split moved first, whole");
  await run("tabmove +1", "tab moved to 2");
  Assert.deepEqual(shown(), ["start", "t2", "t3", "t1", "t4"], "+1 passes one tab");
  await run("tabmove $", "tab moved to 4");
  Assert.deepEqual(shown(), ["start", "t1", "t4", "t2", "t3"], "$ puts the block last");
  Assert.ok(tabs[1].splitview && tabs[2].splitview === tabs[1].splitview, "the split is whole");
  tabs[1].splitview.unsplitTabs();
});

// Firefox's tab groups (on by default, browser.tabs.groups.enabled).
add_task(async function a_tab_group_is_stepped_around_not_joined() {
  const tabs = await fresh(4);
  const group = gBrowser.addTabGroup([tabs[1], tabs[2]], { insertBefore: tabs[1] });
  await selectPage(tabs[0]);
  await run("tabmove 3", "tab moved to 4");
  Assert.deepEqual(shown(), ["start", "t2", "t3", "t1", "t4"], "t1 lands after the group");
  Assert.equal(tabs[0].group, null, "and stays out of it");
  group.ungroupTabs();
});

add_task(async function another_workspaces_hidden_tabs_are_skipped() {
  const other = WorkspaceStore.addWorkspace({ name: "tm-other", color: "blue", icon: "briefcase" });
  created.push(other.id);
  const tabs = await fresh(2);
  for (const n of ["h1", "h2"]) {
    const tab = BrowserTestUtils.addTab(gBrowser, `${PAGE}?${n}`, {
      userContextId: other.userContextId ?? undefined,
    });
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  }
  const t3 = BrowserTestUtils.addTab(gBrowser, `${PAGE}?t3`);
  await BrowserTestUtils.browserLoaded(t3.linkedBrowser);
  await until(() => gBrowser.tabs.filter((t) => t.hidden).length === 2, "h1 and h2 are hidden");
  Assert.deepEqual(shown(), ["start", "t1", "t2", "t3"], "sanity: this workspace's tabs");
  Assert.ok(ww().model, "sanity: the window has workspaces");

  await selectPage(tabs[1]);
  await run("tabmove +1", "tab moved to 4");
  Assert.deepEqual(shown(), ["start", "t1", "t3", "t2"], "+1 passes t3, not a hidden tab");
  await run("tabmove 3", "tab moved to 3");
  Assert.deepEqual(shown(), ["start", "t1", "t2", "t3"], "tab 3 counts only this workspace");
  Assert.deepEqual(
    names(gBrowser.tabs.filter((t) => t.hidden)),
    ["h1", "h2"],
    "the hidden tabs stay hidden, in their order",
  );
});

add_task(async function a_bound_key_takes_a_count() {
  VimmaHost.configure({ keymap: compileKeymap({ keys: { move_tab_to: ["F8"] } }, mac) });
  const tabs = await fresh(4);
  await selectPage(tabs[3]);
  for (const key of ["2", "KEY_F8"]) EventUtils.synthesizeKey(key);
  await until(() => noticeText() === "tab moved to 2", "2 F8 moves the tab to 2");
  Assert.deepEqual(shown(), ["start", "t4", "t1", "t2", "t3"], "2<key> is :tabmove 2");
  await selectPage(tabs[3]);
  EventUtils.synthesizeKey("KEY_F8");
  await until(() => shown().at(-1) === "t4", "the key without a count moves it last");
});
