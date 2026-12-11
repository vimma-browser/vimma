/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/pane-order.md, "Tab order follows the screen" (behaviours 1 to 15; 13, the
// session restore, is in browser_vimma_workspace_restore_splits.js). A split's tabs sit in the
// tab strip in the panes' reading order, the order of core's leaves(), so the tab keys, the tab
// line and the side panel walk a split the way the screen shows it.

"use strict";

/* global focusContent -- from head.js */

const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { leaves } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/panes.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const PAGE = "https://example.com/";

// Firefox's tab digit keys: alt+1..8 on Linux (XP_GNOME in browser-sets.inc.xhtml), cmd+1..8 on
// macOS, where Option types a character (docs/specs/macos-build.md decision 29).
const TAB_DIGIT = Services.appinfo.OS === "Darwin" ? { metaKey: true } : { altKey: true };

/** @type {string[]} */
const created = [];
/** @type {Window[]} */
const windows = [];

/**
 * The window's split view, which VimmaHost made when it started the window.
 * @param {BrowserWindow} [win]
 */
const view = (win = window) => /** @type {PaneView} */ (PaneViews.get(win));

/** @param {() => unknown} cond @param {string} msg */
function until(cond, msg) {
  return TestUtils.waitForCondition(cond, msg, 50, 200);
}

/**
 * A loaded background tab; a loaded tab has its panel.
 * @param {string} name
 * @param {BrowserWindow} [win]
 */
async function page(name, win = window) {
  const tab = BrowserTestUtils.addTab(win.gBrowser, `${PAGE}?${name}`);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  return /** @type {SplitTab} */ (tab);
}

/**
 * Names for messages: each tab's URL query, "start" for a page without one.
 * @param {(MozTabbrowserTab | undefined)[]} tabs
 */
function names(tabs) {
  return tabs.map((t) => t?.linkedBrowser.currentURI.spec.split("?")[1] ?? "start");
}

/**
 * The shown split's tabs in reading order (the order of `pane n/m`).
 * @param {BrowserWindow} [win]
 */
function reading(win = window) {
  const panes = view(win).panes;
  if (!panes) return [];
  // Each pane shows a tab of the window.
  return leaves(panes).map(
    (l) => /** @type {MozTabbrowserTab} */ (win.gBrowser.tabs.find((t) => t.linkedPanel === l.tab)),
  );
}

/**
 * The tabs of `tab`'s wrapper in tab-strip order.
 * @param {MozTabbrowserTab} tab
 */
function block(tab) {
  return tab.splitview ? [...tab.splitview.tabs] : [];
}

/**
 * The block of the shown split is in reading order.
 * @param {string} what
 * @param {BrowserWindow} [win]
 */
function assertOrdered(what, win = window) {
  const order = reading(win);
  Assert.greaterOrEqual(order.length, 2, `${what}: a split shows`);
  Assert.deepEqual(names(block(order[0])), names(order), `${what}: the block is in reading order`);
  const at = (/** @type {MozTabbrowserTab} */ t) => win.gBrowser.tabs.indexOf(t);
  Assert.ok(
    order.every((t, i) => i === 0 || at(t) === at(order[i - 1]) + 1),
    `${what}: and in the strip`,
  );
}

/**
 * Records the tabs that fire TabMove from now on.
 * @param {BrowserWindow} [win]
 */
function recordMoves(win = window) {
  /** @type {MozTabbrowserTab[]} */
  const moved = [];
  const onMove = (/** @type {Event} */ e) => moved.push(/** @type {MozTabbrowserTab} */ (e.target));
  win.gBrowser.tabContainer.addEventListener("TabMove", onMove);
  return {
    moved,
    stop: () => win.gBrowser.tabContainer.removeEventListener("TabMove", onMove),
  };
}

/** Focuses the selected tab's page in normal mode, then types `keys` (key, modifiers). */
async function pressOnPage(/** @type {[string, KeyEventOptions?][]} */ ...keys) {
  const tab = gBrowser.selectedTab;
  await focusContent(tab.linkedBrowser);
  await until(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  for (const [key, mods] of keys) EventUtils.synthesizeKey(key, mods ?? {});
}

/**
 * Presses `keys` on the selected tab's page and returns the tab selected afterwards.
 * @param {[string, KeyEventOptions?][]} keys
 */
async function walk(...keys) {
  const from = gBrowser.selectedTab;
  await pressOnPage(...keys);
  await until(() => gBrowser.selectedTab !== from, "another tab is selected");
  return gBrowser.selectedTab;
}

async function reset() {
  for (let i = 0; i < 10 && view().panes; i++) view().close();
  view().showAlone(/** @type {SplitTab} */ (gBrowser.tabs[0]));
  for (const t of [...gBrowser.tabs]) if (t.pinned) gBrowser.unpinTab(t);
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
  await TestUtils.waitForTick();
}

registerCleanupFunction(async () => {
  for (const w of windows) if (!w.closed) await BrowserTestUtils.closeWindow(w);
  for (const id of created) await WorkspaceStore.deleteWorkspace(id, { confirmed: true });
  await reset();
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
  Services.prefs.clearUserPref("sidebar.verticalTabs.dragToPinPromo.dismissed");
});

/**
 * a | b, then split right on a with c: the screen shows a | c | b.
 * @param {BrowserWindow} [win]
 */
async function aCb(win = window) {
  const a = await page("a", win);
  const b = await page("b", win);
  const c = await page("c", win);
  await BrowserTestUtils.switchTab(win.gBrowser, a);
  Assert.ok(view(win).split("vertical", { tab: b }).ok, "a | b");
  view(win).focus("left");
  Assert.equal(win.gBrowser.selectedTab, a, "a's pane is focused");
  Assert.ok(view(win).split("vertical", { tab: c }).ok, "split right on a");
  Assert.deepEqual(names(reading(win)), ["a", "c", "b"], "the screen shows a | c | b");
  return { a, b, c };
}

add_task(async function a_split_puts_the_new_tab_after_its_pane() {
  const { a, b, c } = await aCb();
  assertOrdered("after splitting a");
  Assert.deepEqual(names(block(a)), ["a", "c", "b"], "c sits right after a");

  info("gt, ctrl+tab and alt+N walk the panes in pane n/m order");
  view().focus("left");
  view().focus("left");
  Assert.equal(gBrowser.selectedTab, a, "back on a");
  Assert.equal(await walk(["g"], ["t"]), c, "gt from a goes to c, the middle pane");
  Assert.equal(await walk(["g"], ["t"]), b, "gt from c goes to b, the right pane");
  Assert.equal(await walk(["g"], ["T", { shiftKey: true }]), c, "gT goes back to c");
  Assert.equal(await walk(["VK_TAB", { ctrlKey: true }]), b, "ctrl+tab from c goes to b");
  const number = (/** @type {MozTabbrowserTab} */ t) => String(gBrowser.visibleTabs.indexOf(t) + 1);
  Assert.equal(await walk([number(c), TAB_DIGIT]), c, "alt+N of the middle pane is c's");
  Assert.equal(Number(number(c)), Number(number(a)) + 1, "a pane's number follows the screen");
  await reset();
});

add_task(async function a_swap_exchanges_the_tabs_in_the_strip() {
  const a = await page("a");
  const b = await page("b");
  await BrowserTestUtils.switchTab(gBrowser, a);
  Assert.ok(view().split("vertical", { tab: b }).ok, "a | b");
  view().focus("left");
  view().swapPane("right");
  Assert.deepEqual(names(reading()), ["b", "a"], "the screen shows b | a");
  assertOrdered("after the swap");
  view().swapPane("left");
  assertOrdered("after swapping back");
  Assert.deepEqual(names(block(a)), ["a", "b"], "the block is a b again");
  await reset();
});

add_task(async function alt_n_follows_the_pane_after_a_swap_and_other_tabs_keep_their_numbers() {
  const x = await page("x");
  const a = await page("a");
  const b = await page("b");
  const y = await page("y");
  await BrowserTestUtils.switchTab(gBrowser, a);
  Assert.ok(view().split("vertical", { tab: b }).ok, "a | b");
  const numbers = () => [x, y].map((t) => gBrowser.visibleTabs.indexOf(t));
  const before = numbers();
  const first = gBrowser.visibleTabs.indexOf(a);
  view().focus("left");
  view().swapPane("right");
  assertOrdered("after the swap");
  Assert.deepEqual(numbers(), before, "the tabs outside the split keep their numbers");
  Assert.equal(gBrowser.visibleTabs.indexOf(b), first, "b, now on the left, has the first number");
  const tab = await walk([String(first + 1), TAB_DIGIT]);
  Assert.equal(tab, b, "alt+N of the block's first place selects the left pane");
  await reset();
});

add_task(async function a_layout_preset_reorders_the_block() {
  const a = await page("a");
  const b = await page("b");
  const c = await page("c");
  const d = await page("d");
  await BrowserTestUtils.switchTab(gBrowser, a);
  Assert.ok(view().split("vertical", { tab: b }).ok, "a | b");
  Assert.ok(view().split("horizontal", { tab: c }).ok, "b over c");
  view().focus("left");
  Assert.ok(view().split("horizontal", { tab: d }).ok, "a over d");
  assertOrdered("four panes");
  for (let i = 0; i < 6; i++) {
    const result = view().nextLayout();
    Assert.ok(result.ok, `the preset ${result.layout} applies`);
    assertOrdered(`after ${result.layout}`);
  }
  const moves = recordMoves();
  const name = view().panes?.layout;
  // The tree's layout is the name of the preset last applied.
  const preset = /** @type {Parameters<PaneView["arrange"]>[0]} */ (name);
  Assert.ok(name && view().arrange(preset).ok, "the same preset again");
  moves.stop();
  Assert.deepEqual(names(moves.moved), [], "a preset that keeps the order moves no tab");
  await reset();
});

add_task(async function closing_a_pane_keeps_the_others_in_order() {
  const { a, b, c } = await aCb();
  view().focus("right");
  Assert.equal(gBrowser.selectedTab, b, "on b");
  view().focus("left");
  view().close();
  Assert.deepEqual(names(reading()), ["a", "b"], "c's pane closed");
  assertOrdered("after closing c's pane");
  Assert.equal(gBrowser.tabs.indexOf(c), gBrowser.tabs.indexOf(b) + 1, "c sits after the block");

  info("closing a pane's tab");
  const d = await page("d");
  view().focus("left");
  Assert.ok(view().split("vertical", { tab: d }).ok, "a | d | b");
  assertOrdered("three panes again");
  gBrowser.removeTab(d);
  await until(() => reading().length === 2, "d's pane closes with its tab");
  assertOrdered("after closing d's tab");
  Assert.deepEqual(names(block(a)), ["a", "b"], "a and b keep their order");
  await reset();
});

add_task(async function a_tab_that_joins_takes_its_panes_place() {
  const { a, b, c } = await aCb();
  const d = await page("d");
  info("the side panel's marks: a, d, b shown in place of a, c, b");
  Assert.ok(view().showTabs([a, d, b], a).ok, "a | d | b");
  Assert.deepEqual(names(reading()), ["a", "d", "b"], "d shows in c's place");
  assertOrdered("after d joins");
  Assert.equal(gBrowser.tabs.indexOf(c), gBrowser.tabs.indexOf(b) + 1, "c sits after the block");

  info('a new tab with [panes] new_tab = "pane" replaces the focused pane\'s tab');
  view().focus("right");
  Assert.equal(gBrowser.selectedTab, d, "on d, the middle pane");
  const was = view().newTab;
  view().newTab = "pane";
  try {
    const e = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?e`);
    await until(() => names(reading()).join() === "a,e,b", "e shows in d's place");
    assertOrdered("after e replaced d");
    Assert.equal(gBrowser.tabs.indexOf(d), gBrowser.tabs.indexOf(b) + 1, "d sits after the block");
    Assert.equal(gBrowser.selectedTab, e, "e is selected");
  } finally {
    view().newTab = was;
  }
  await reset();
});

add_task(async function a_tab_that_leaves_sits_right_after_the_block() {
  // a, the block's first tab, is the case Firefox's rebuild gets wrong (it leaves a before the
  // block); c, from the middle, guards the case it already gets right.
  for (const leaving of ["a", "c"]) {
    const tabs = await aCb();
    const out = tabs[/** @type {"a" | "c"} */ (leaving)];
    const after = await page("after");
    if (gBrowser.selectedTab !== out) await BrowserTestUtils.switchTab(gBrowser, out);
    view().close();
    Assert.equal(reading().length, 2, `${leaving}'s pane closed`);
    assertOrdered(`after ${leaving} left`);
    const last = /** @type {MozTabbrowserTab} */ (reading().at(-1));
    Assert.equal(
      gBrowser.tabs.indexOf(out),
      gBrowser.tabs.indexOf(last) + 1,
      `${leaving}, the block's ${leaving === "a" ? "first" : "middle"} tab, sits right after it`,
    );
    Assert.equal(gBrowser.tabs.indexOf(after), gBrowser.tabs.indexOf(out) + 1, "then the rest");
    gBrowser.selectedTab = out;
    await until(() => gBrowser.selectedTab === out && view().hidden, `${leaving} shows alone`);
    Assert.equal(await walk(["g"], ["T", { shiftKey: true }]), last, "gT shows the split again");
    await reset();
  }
});

add_task(async function zoom_and_resize_move_no_tab() {
  const { a } = await aCb();
  const moves = recordMoves();
  Assert.ok(view().zoom().ok, "zoom");
  Assert.ok(view().zoom().ok, "unzoom");
  Assert.ok(view().resize("wider", 0.1).ok, "resize");
  await TestUtils.waitForTick();
  moves.stop();
  Assert.deepEqual(names(moves.moved), [], "no tab moved");
  Assert.deepEqual(names(block(a)), ["a", "c", "b"], "the block is as it was");
  await reset();
});

add_task(async function each_split_keeps_its_own_order() {
  const a = await page("a");
  const b = await page("b");
  await BrowserTestUtils.switchTab(gBrowser, a);
  Assert.ok(view().split("vertical", { tab: b }).ok, "the first split, a | b");
  const x = await page("x");
  const y = await page("y");
  const z = await page("z");
  await BrowserTestUtils.switchTab(gBrowser, x);
  await until(() => view().hidden, "x shows alone, a | b waits");
  Assert.ok(view().split("vertical", { tab: y }).ok, "a second split, x | y");
  const moves = recordMoves();
  view().focus("left");
  Assert.ok(view().split("vertical", { tab: z }).ok, "split right on x");
  view().swapPane("right");
  moves.stop();
  Assert.equal(reading().length, 3, "the second split has three panes");
  assertOrdered("the second split");
  Assert.deepEqual(
    names(moves.moved.filter((t) => t === a || t === b)),
    [],
    "no tab of the first split moved",
  );
  Assert.deepEqual(names(block(a)), ["a", "b"], "the first split keeps its own order");
  await BrowserTestUtils.switchTab(gBrowser, a);
  await until(() => names(reading()).join() === "a,b", "the first split shows again");
  assertOrdered("the first split");
  await reset();
});

/** @param {string} name */
function workspace(name) {
  const w = WorkspaceStore.addWorkspace({ name, color: "blue", icon: "briefcase" });
  created.push(w.id);
  return w;
}

add_task(async function a_parked_split_is_ordered_when_its_workspace_shows() {
  const A = workspace("po-a");
  const B = workspace("po-b");
  const win = await BrowserTestUtils.openNewBrowserWindow();
  windows.push(win);
  const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(win));
  await /** @type {WindowWorkspacesImpl} */ (WindowWorkspaces.get(win)).ready;
  await until(() => !!ww().model, "the new window has its workspaces");
  ww().switchTo({ id: A.id });
  await until(() => win.gBrowser.selectedTab.userContextId === A.userContextId, "A shows");
  const { a, b, c } = await aCb(win);
  assertOrdered("A's split", win);

  ww().switchTo({ id: B.id });
  await until(() => ww().model.active === B.id, "B shows; A's split is parked");
  const moves = recordMoves(win);
  const b0 = win.gBrowser.selectedTab;
  const b1 = await page("b1", win);
  const b2 = await page("b2", win);
  Assert.ok(view(win).split("vertical", { tab: b1 }).ok, "B: b0 | b1");
  view(win).focus("left");
  Assert.ok(view(win).split("vertical", { tab: b2 }).ok, "B: b0 | b2 | b1");
  assertOrdered("B's split", win);
  Assert.ok(b0.splitview, "b0 is in B's split");
  Assert.deepEqual(
    names(moves.moved).filter((n) => names([a, b, c]).includes(n)),
    [],
    "no tab of A, not shown, moved",
  );

  info("a parked block out of order (as from an older version) is ordered when A shows");
  win.gBrowser.moveTabAfter(c, b);
  Assert.deepEqual(names(block(a)), ["a", "b", "c"], "A's parked block is a b c");
  moves.stop();
  ww().switchTo({ id: A.id });
  await until(() => ww().model.active === A.id, "A shows again");
  await until(() => names(block(a)).join() === "a,c,b", "A's block is in reading order");
  assertOrdered("A's split, shown again", win);
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function a_pinned_tab_stays_before_the_block() {
  const p = await page("p");
  gBrowser.pinTab(p);
  const { a } = await aCb();
  assertOrdered("with a pinned tab");
  Assert.equal(gBrowser.tabs.indexOf(p), 0, "the pinned tab stays first");
  Assert.ok(!p.splitview, "and out of the split");
  view().swapPane("left");
  assertOrdered("after a swap");
  Assert.equal(gBrowser.tabs.indexOf(p), 0, "the pinned tab has not moved");
  Assert.ok(gBrowser.tabs.indexOf(a) > 0, "the block stays after it");
  await reset();
});

add_task(async function an_adopted_split_is_already_in_order() {
  const x = await page("x");
  const y = await page("y");
  const z = await page("z");
  await BrowserTestUtils.switchTab(gBrowser, x);
  gBrowser.addTabSplitView([x, y, z], { insertBefore: x });
  await until(() => reading().length === 3, "the split is adopted");
  Assert.deepEqual(names(reading()), ["x", "y", "z"], "a row in its strip order");
  assertOrdered("the adopted split");
  const moves = recordMoves();
  view().reconcile();
  await TestUtils.waitForTick();
  moves.stop();
  Assert.deepEqual(names(moves.moved), [], "already in order: a reconcile moves no tab");
  await reset();
});

add_task(async function moving_the_tab_moves_the_whole_block() {
  const { a, b, c } = await aCb();
  const y = await page("y");
  Assert.equal(gBrowser.selectedTab, c, "on c, the middle pane");
  await pressOnPage(["VK_PAGE_DOWN", { ctrlKey: true, shiftKey: true }]);
  await until(() => gBrowser.tabs.indexOf(y) < gBrowser.tabs.indexOf(a), "the block moved right");
  Assert.deepEqual(names(block(a)), ["a", "c", "b"], "its order inside did not change");
  assertOrdered("after the move");
  Assert.equal(gBrowser.tabs.indexOf(y) + 1, gBrowser.tabs.indexOf(a), "y now sits before it");
  Assert.ok(b.splitview && c.splitview === a.splitview, "the split is whole");
  await reset();
});
