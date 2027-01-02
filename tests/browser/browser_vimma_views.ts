/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/next-view.md. A view is a tab shown alone or a split with all its panes;
// next_view, previous_view and select_view_N move between views, so a split is one stop. Most
// tasks bind gt and gT to them, as the guide shows; the default-key tasks use the default keymap,
// where the prefix's n, p and digits are the view keys and gt stays on tabs (decisions 11, 13).

"use strict";

/* global focusContent, waitUntil, runCommandLine -- from head.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
// The restore task restarts a window twice: past the default timeout on a busy runner.
requestLongerTimeout(2);

const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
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
const { selectView } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/pane-ops.mjs",
);
const { VIEW_ACTIONS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/views.mjs",
);
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);
const { TabStateFlusher } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
);

const PAGE = "https://example.com/";
const TAB_KEY = "vimma-tab";

const MAC = { mac: Services.appinfo.OS === "Darwin" };
// The guide's opt-in for gt and gT stepping between views (behaviour 11).
const VIEW_GT = compileKeymap(
  { modal: { normal: { gt: "tab.next_view", gT: "tab.previous_view" } } },
  MAC,
);
VimmaHost.configure({ keymap: VIEW_GT });

const created: string[] = [];
const windows: Window[] = [];

const view = (win: BrowserWindow = window) => PaneViews.get(win) as PaneView;
const shown = (win: BrowserWindow = window) => view(win).splits.shown;

/** A tab as the test and PaneView both use it: a real tab, with its panel. */
type SplitTab = MozTabbrowserTab & PaneTab;
const byName: Map<string, SplitTab> = new Map();
const tab = (name: string) => byName.get(name) as SplitTab;
const nameOf = (t: MozTabbrowserTab) =>
  [...byName].find(([, x]) => x === t)?.[0] ?? t.linkedBrowser.currentURI.spec;

/** A loaded background tab named `name`. */
async function page(name: string, win: BrowserWindow = window) {
  const t = BrowserTestUtils.addTab(win.gBrowser, `${PAGE}?${name}`) as SplitTab;
  await BrowserTestUtils.browserLoaded(t.linkedBrowser);
  if (win === window) byName.set(name, t);
  return t;
}

async function reset() {
  for (let i = 0; i < 10 && view().panes; i++) view().close();
  view().showAlone(gBrowser.tabs[0] as SplitTab);
  while (gBrowser.tabs.length > 1) gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  byName.clear();
  await TestUtils.waitForTick();
}

registerCleanupFunction(async () => {
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  for (const w of windows) if (!w.closed) await BrowserTestUtils.closeWindow(w);
  for (const id of created) await WorkspaceStore.deleteWorkspace(id, { confirmed: true });
  await reset();
  BrowserTestUtils.startLoadingURIString(gBrowser.tabs[0].linkedBrowser, "about:blank");
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
  Services.prefs.clearUserPref("sidebar.verticalTabs.dragToPinPromo.dismissed");
});

/**
 * The spec's example: p1 and p2 shown alone, then the split p3 | p4 with p3 focused; p1 is the
 * window's first tab, selected.
 */
async function example() {
  await reset();
  const first = gBrowser.tabs[0] as SplitTab;
  BrowserTestUtils.startLoadingURIString(first.linkedBrowser, `${PAGE}?p1`);
  await BrowserTestUtils.browserLoaded(first.linkedBrowser);
  byName.set("p1", first);
  for (const n of ["p2", "p3", "p4"]) await page(n);
  Assert.ok(view().showTabs([tab("p3"), tab("p4")], tab("p3")).ok, "S1: p3 | p4");
  await select(tab("p1"));
}

async function select(t: MozTabbrowserTab) {
  await BrowserTestUtils.switchTab(gBrowser, t);
  await TestUtils.waitForTick();
}

/** Types `keys` on the selected page in normal mode. */
async function normal(keys: string) {
  const browser = gBrowser.selectedBrowser;
  // A split just shown may still have its panels suspended; focusing an inactive browser never
  // settles on macOS.
  await waitUntil(
    () => !browser.webProgress?.isLoadingDocument && browser.docShellIsActive,
    "the selected page has loaded and is shown",
  );
  await focusContent(browser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  EventUtils.sendString(keys);
}

/** Types `keys` and waits until `name`'s tab is selected. */
async function lands(keys: string, name: string) {
  await normal(keys);
  await waitUntil(() => gBrowser.selectedTab === tab(name), `${keys} selects ${name}`);
}

add_task(async function next_view_makes_a_split_one_stop() {
  await example();
  await lands("gt", "p2");
  await lands("gt", "p3");
  Assert.equal(shown(), 1, "the split shows");
  await lands("gt", "p1");
  Assert.equal(shown(), null, "p1 shows alone: the step left the split, not to p4");
});

add_task(async function previous_view_wraps_into_the_split() {
  await example();
  await lands("gT", "p3");
  Assert.equal(shown(), 1, "from the first view, the last: the split");
  await lands("gT", "p2");
  await lands("gT", "p1");
});

add_task(async function a_split_comes_back_with_its_focused_pane() {
  await example();
  await select(tab("p4"));
  Assert.equal(shown(), 1, "p4 shows its split");
  await lands("gt", "p1");
  await lands("gT", "p4");
  Assert.equal(shown(), 1, "the split shows again");
  await waitUntil(
    () => document.activeElement === tab("p4").linkedBrowser,
    "p4's page has keyboard focus",
  );
  Assert.ok(view().panes && !view().hidden, "the split is on screen, not a hidden view");
});

add_task(async function a_zoomed_split_comes_back_zoomed() {
  await example();
  await select(tab("p4"));
  Assert.ok(view().zoom().ok, "zoom p4");
  const zoomed = view().panes?.zoom;
  Assert.ok(zoomed, "the split is zoomed");
  await lands("gt", "p1");
  await lands("gT", "p4");
  Assert.equal(view().panes?.zoom, zoomed, "it comes back zoomed on the same pane");
});

add_task(async function a_count_and_select_view_N() {
  await example();
  await lands("3gt", "p3");
  Assert.equal(shown(), 1, "3gt shows view 3, the split");
  await lands("2gT", "p1");
  await runCommandLine("select_view_3");
  await waitUntil(() => gBrowser.selectedTab === tab("p3"), ":select_view_3 shows the split");
  await select(tab("p1"));
  await runCommandLine("select_view_4");
  await normal("4gt");
  // Nothing to wait for: a later key proves the earlier ones were handled.
  await lands("gt", "p2");
});

add_task(async function two_splits_and_lone_tabs_between_them() {
  await example();
  for (const n of ["p5", "p6", "p7"]) await page(n);
  await select(tab("p6"));
  Assert.ok(view().showTabs([tab("p6"), tab("p7")], tab("p6")).ok, "S2: p6 | p7");
  await select(tab("p1"));
  const visited: string[] = [];
  for (const want of ["p2", "p3", "p5", "p6", "p1"]) {
    await lands("gt", want);
    visited.push(`${nameOf(gBrowser.selectedTab)}:${shown() ?? "-"}`);
  }
  Assert.deepEqual(visited, ["p2:-", "p3:1", "p5:-", "p6:2", "p1:-"], "each split is one stop");
});

/** The drawn status bar's segments in order, as `id:text`. */
const barText = (win: BrowserWindow = window) =>
  [...win.document.querySelectorAll<HTMLElement>("#vimma-statusbar [data-segment]")]
    .map((el) => `${el.dataset.segment}:${el.textContent}`)
    .join(" ");

// Behaviour 10 and decision 14: `view N/M` before `tab N/M` while the workspace has a split and
// a key is bound to a view action; otherwise no segment.
add_task(async function the_status_bar_counts_views() {
  await example();
  Assert.deepEqual(VimmaHost.status(window).view, { index: 1, count: 3 }, "p1 is view 1 of 3");
  await waitUntil(
    () => barText().includes("view:view 1/3 tab:tab 1/4"),
    "the bar reads view 1/3 just before tab 1/4",
  );
  await lands("gt", "p2");
  await waitUntil(() => barText().includes("view:view 2/3"), "the bar follows to view 2/3");
  await select(tab("p4"));
  await waitUntil(() => barText().includes("view:view 3/3"), "either pane of the split is view 3");
  Assert.deepEqual(VimmaHost.status(window).view, { index: 3, count: 3 }, "p4 is in view 3");

  const none = Object.fromEntries(VIEW_ACTIONS.map((name: string) => [name, []]));
  VimmaHost.configure({ keymap: compileKeymap({ keys: none }, MAC) });
  try {
    await waitUntil(() => !barText().includes("view:"), "no view key bound: no view segment");
    Assert.equal(VimmaHost.status(window).view, null, "no view without a bound view key");
  } finally {
    VimmaHost.configure({ keymap: VIEW_GT });
  }
  await waitUntil(() => barText().includes("view:view 3/3"), "bound again, the segment is back");

  await reset();
  Assert.equal(VimmaHost.status(window).view, null, "no view without a split");
  await waitUntil(() => !barText().includes("view:"), "no split: no view segment");
});

// A split Firefox's own UI separates fires no TabSelect: the bar follows the panes' reconcile,
// not only the tab events (the stale `view` and `pane` segments of #2798).
add_task(async function a_split_firefox_separates_updates_the_bar() {
  await example();
  await select(tab("p3"));
  await waitUntil(() => barText().includes("view:view 3/3"), "p3 is in view 3 of 3");
  Assert.ok(barText().includes("pane:"), "and the bar has a pane segment");
  // What the host's listeners (the bar, the tab line) read each time they are told of a change:
  // a tab event can redraw the bar before the panes reconcile, so the reconcile must tell them.
  const heard: (object | null | undefined)[] = [];
  const off = VimmaHost.onStateChange(window, () => heard.push(VimmaHost.status(window).pane));
  try {
    const wrapper = tab("p3").splitview as MozTabSplitViewWrapper;
    // Firefox's "Separate split view" (the tab context menu and its keyboard shortcut run this).
    wrapper.unsplitTabs("menu_separate");
    await waitUntil(() => !view().panes, "the split is gone");
    await TestUtils.waitForTick();
  } finally {
    off();
  }
  Assert.equal(gBrowser.selectedTab, tab("p3"), "with p3 still selected");
  Assert.ok(heard.includes(null), "the host told its listeners once the split was gone");
  await waitUntil(() => !barText().includes("pane:"), "the bar drops its pane segment");
  Assert.ok(!barText().includes("view:"), "and its view segment: no split is left");
});

add_task(async function the_tab_keys_still_walk_the_panes() {
  await example();
  await select(tab("p3"));
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("KEY_Tab", { ctrlKey: true });
  await waitUntil(() => gBrowser.selectedTab === tab("p4"), "ctrl+tab from p3 selects p4");
});

/** Presses the prefix, then `key`, on the selected page, and waits until `name` is selected. */
async function prefixLands(key: string, name: string) {
  await normal("");
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, {});
  await waitUntil(() => gBrowser.selectedTab === tab(name), `ctrl+b ${key} selects ${name}`);
}

/** Runs `task` under the default keymap, then puts the test's gt opt-in back. */
async function withDefaultKeys(task: () => Promise<void>) {
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  try {
    await task();
  } finally {
    VimmaHost.configure({ keymap: VIEW_GT });
  }
}

add_task(async function the_default_prefix_keys_make_a_split_one_stop() {
  await withDefaultKeys(async () => {
    await example();
    await prefixLands("n", "p2");
    await prefixLands("n", "p3");
    Assert.equal(shown(), 1, "the split shows");
    await prefixLands("n", "p1");
    Assert.equal(shown(), null, "ctrl+b n left the split, not to p4");
    await prefixLands("p", "p3");
    Assert.equal(shown(), 1, "ctrl+b p from the first view shows the split");
    await prefixLands("1", "p1");
    await prefixLands("3", "p3");
    Assert.equal(shown(), 1, "ctrl+b 3 shows view 3, the split");
  });
});

add_task(async function the_default_gt_still_steps_through_tabs() {
  await withDefaultKeys(async () => {
    await example();
    await lands("gt", "p2");
    await lands("gt", "p3");
    await lands("gt", "p4");
    Assert.equal(shown(), 1, "gt stepped from p3 to p4 inside the split");
    await lands("gt", "p1");
    await lands("4gt", "p4");
  });
});

add_task(async function views_stay_in_the_workspace() {
  const A = WorkspaceStore.addWorkspace({ name: "nv-a", color: "blue", icon: "briefcase" });
  const B = WorkspaceStore.addWorkspace({ name: "nv-b", color: "green", icon: "circle" });
  created.push(A.id, B.id);
  const win = await BrowserTestUtils.openNewBrowserWindow();
  windows.push(win);
  const ww = () => WindowWorkspaces.get(win) as LiveWorkspaces;
  await (WindowWorkspaces.get(win) as WindowWorkspacesImpl).ready;
  await waitUntil(() => !!ww().model, "the new window has its workspaces");
  ww().switchTo({ id: B.id });
  await waitUntil(() => ww().model.active === B.id, "B shows");
  const b1 = await page("b1", win);
  const b2 = await page("b2", win);
  Assert.ok(view(win).showTabs([b1, b2], b1).ok, "B: b1 | b2");
  ww().switchTo({ id: A.id });
  await waitUntil(() => ww().model.active === A.id, "A shows; B's split is parked");
  const a1 = await page("a1", win);
  const a2 = await page("a2", win);
  Assert.ok(view(win).showTabs([a1, a2], a1).ok, "A: a1 | a2");
  const ours = new Set(win.gBrowser.visibleTabs);
  const seen = new Set<MozTabbrowserTab>();
  for (let i = 0; i < 6; i++) {
    selectView(win, { id: "tab.next_view" });
    await TestUtils.waitForTick();
    seen.add(win.gBrowser.selectedTab);
    Assert.ok(ours.has(win.gBrowser.selectedTab), "every stop is a tab of A");
  }
  Assert.ok(!seen.has(b1) && !seen.has(b2), "B's split is never a stop");
  Assert.ok(seen.has(a1) && !seen.has(a2), "A's split is one stop, at its focused pane");
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function a_restored_split_that_has_not_loaded_is_one_view() {
  const M = WorkspaceStore.addWorkspace({ name: "nv-m", color: "blue", icon: "briefcase" });
  created.push(M.id);
  const w1 = await BrowserTestUtils.openNewBrowserWindow();
  windows.push(w1);
  const ww1 = WindowWorkspaces.get(w1) as LiveWorkspaces;
  await (WindowWorkspaces.get(w1) as WindowWorkspacesImpl).ready;
  await waitUntil(() => !!ww1.model, "the new window has its workspaces");
  ww1.switchTo({ id: M.id });
  await waitUntil(() => ww1.model.active === M.id, "M is shown");
  const [m1, m2, m3, m4] = [
    await page("m1", w1),
    await page("m2", w1),
    await page("m3", w1),
    await page("m4", w1),
  ];
  // S1: m1 | m2, then S2 on m3: S1 is no longer on screen.
  Assert.ok(view(w1).showTabs([m1, m2], m1).ok, "S1: m1 | m2");
  w1.gBrowser.selectedTab = m3;
  await waitUntil(() => view(w1).hidden, "m3 shows alone, S1 kept");
  Assert.ok(view(w1).showTabs([m3, m4], m3).ok, "S2: m3 | m4");
  await waitUntil(() => view(w1).splits.splits.length === 2, "M has two splits");
  const uuids = [m1, m2, m3, m4].map((t) => SessionStore.getCustomTabValue(t, TAB_KEY));
  await TabStateFlusher.flushWindow(w1);
  const state = SessionStore.getWindowState(w1);
  await BrowserTestUtils.closeWindow(w1);

  const w2 = await BrowserTestUtils.openNewBrowserWindow();
  windows.push(w2);
  await (WindowWorkspaces.get(w2) as WindowWorkspacesImpl).ready;
  const restored = BrowserTestUtils.waitForEvent(w2, "SSWindowRestored");
  SessionStore.setWindowState(w2, JSON.stringify(state), true);
  await restored;
  const ww2 = WindowWorkspaces.get(w2) as LiveWorkspaces;
  await waitUntil(() => ww2.model?.active === M.id, "M is shown after the restore");
  await waitUntil(() => view(w2).splits.shown === 2, "S2 is on screen");
  const byUuid = (u: string) =>
    w2.gBrowser.tabs.find((t) => SessionStore.getCustomTabValue(t, TAB_KEY) === u);
  const [r1, r2] = uuids.map(byUuid);
  Assert.ok(r1 && r2 && !r1.linkedPanel && !r2.linkedPanel, "S1's tabs are lazy");
  const tabs = w2.gBrowser.visibleTabs;
  Assert.deepEqual(
    view(w2).splitNumbersOf([r1, r2] as MozTabbrowserTab[]),
    [1, 1],
    "the lazy tabs are S1's",
  );
  // From S2, step until S1 shows: it shows whole, once.
  for (let i = 0; i < tabs.length && view(w2).splits.shown !== 1; i++) {
    selectView(w2, { id: "tab.previous_view" });
    await waitUntil(() => w2.gBrowser.selectedTab.linkedPanel, "the selected tab has loaded");
  }
  Assert.equal(view(w2).splits.shown, 1, "S1 is a view that previous_view reaches");
  Assert.equal(w2.gBrowser.selectedTab, r1, "at its focused pane, m1");
  Assert.ok(r2?.linkedPanel, "with m2 in its pane");
  selectView(w2, { id: "tab.previous_view" });
  await TestUtils.waitForTick();
  Assert.notEqual(w2.gBrowser.selectedTab, r2, "the next step leaves S1, not to m2");
  await BrowserTestUtils.closeWindow(w2);
});
