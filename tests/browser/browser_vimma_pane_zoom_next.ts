/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/zoom-next-pane.md: zoom_next (ctrl+b shift+z) and zoom_previous move a zoom from
// pane to pane in reading order, wrapping, without showing the layout in between; the pane that
// loses the zoom pauses, the one that receives it resumes, and the status bar says `zoomed`.

"use strict";

/* global focusContent, recordPageKeys, waitUntil -- from head.js */

const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { leaves } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/panes.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const PAGE = "https://example.com/";
const TITLES = ["Alpha", "Bravo", "Charlie"];
const ZOOMED_AWAY = "vimma-zoomed-away";

function view() {
  return PaneViews.get(window) as PaneView;
}

function panes() {
  return view().panes as Panes;
}

function tabOfPane(pane: string) {
  const leaf = leaves(panes()).find((l) => l.pane === pane);
  return gBrowser.tabs.find((t) => t.linkedPanel === leaf?.tab);
}

function panelOf(tab: MozTabbrowserTab) {
  return document.getElementById(tab.linkedPanel as string) as Element;
}

function segText(id: string) {
  return (
    document.getElementById("vimma-statusbar")?.querySelector(`[data-segment="${id}"]`)
      ?.textContent ?? null
  );
}

async function settle() {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(() => r(undefined))),
    );
    await TestUtils.waitForTick();
  }
}

function prefix(key: string, mods: KeyEventOptions = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

/** ctrl+b shift+z, zoom_next's default key. */
function zoomNext() {
  prefix("Z", { shiftKey: true });
}

/** Three tall example.com panes side by side, Alpha | Bravo | Charlie; Alpha focused. */
async function threePanes() {
  await reset();
  const tabs: SplitTab[] = [];
  for (const [i, title] of TITLES.entries()) {
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?${i}`);
    await SpecialPowers.spawn(tab.linkedBrowser, [title], (t) => {
      content.document.title = t;
      // Tall enough to scroll, so that a step that reloaded or reset the page would show.
      content.document.body.style.minHeight = "6000px";
    });
    await waitUntil(() => tab.linkedBrowser.contentTitle === title, `title ${title}`);
    tabs.push(tab as SplitTab);
  }
  const [a, b, c] = tabs;
  await BrowserTestUtils.switchTab(gBrowser, a);
  Assert.ok(view().split("vertical", { tab: b }).ok, "split a | b");
  Assert.ok(view().split("vertical", { tab: c }).ok, "split b | c");
  view().focus("left");
  view().focus("left");
  await focusContent(a.linkedBrowser);
  await recordPageKeys(a.linkedBrowser);
  await settle();
  Assert.equal(tabOfPane(panes().focus), a, "sanity: Alpha's pane has focus");
  await waitUntil(() => segText("pane") === "pane 1/3", "sanity: the status bar says pane 1/3");
  return tabs;
}

async function reset() {
  while (view().panes) view().close();
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  await settle();
}

registerCleanupFunction(async () => {
  await reset();
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
  Services.prefs.clearUserPref("sidebar.verticalTabs.dragToPinPromo.dismissed");
});

/**
 * `tab`'s pane (n of 3) is zoomed: core's zoom and focus are on it, it alone is not zoomed away
 * and fills the content area, its tab is selected, its page has focus, the URL bar shows its
 * address, only its docshell is active, and the status bar says `pane n/3 zoomed`.
 */
async function assertZoomed(tabs: SplitTab[], tab: SplitTab, n: number, what: string) {
  await settle();
  Assert.equal(tabOfPane(panes().zoom as string), tab, `${what}: core's zoom is on the pane`);
  Assert.equal(panes().zoom, panes().focus, `${what}: the zoomed pane is the focused one`);
  Assert.equal(panes().mru[0], panes().focus, `${what}: it heads the MRU`);
  Assert.equal(gBrowser.selectedTab, tab, `${what}: its tab is selected`);
  Assert.equal(gURLBar.untrimmedValue, tab.linkedBrowser.currentURI.spec, `${what}: URL bar`);
  Assert.equal(document.activeElement, tab.linkedBrowser, `${what}: its page has focus`);
  const shown = tabs.filter((t) => !panelOf(t).hasAttribute(ZOOMED_AWAY));
  Assert.deepEqual(shown, [tab], `${what}: exactly one panel is not zoomed away`);
  const area = gBrowser.tabpanels.getBoundingClientRect();
  const rect = panelOf(tab).getBoundingClientRect();
  Assert.deepEqual(
    [rect.width, rect.height],
    [area.width, area.height],
    `${what}: the zoomed panel has the whole content area`,
  );
  const active = tabs.filter((t) => t.linkedBrowser.docShellIsActive);
  Assert.deepEqual(active, [tab], `${what}: only the zoomed pane's docshell is active`);
  await waitUntil(
    () => segText("pane") === `pane ${n}/3 zoomed`,
    `${what}: the status bar says pane ${n}/3 zoomed (it says ${segText("pane")})`,
  );
}

add_task(async function zoom_next_zooms_then_steps_through_the_panes() {
  const tabs = await threePanes();
  const [a, b, c] = tabs;
  zoomNext();
  await assertZoomed(tabs, a, 1, "the first ctrl+b shift+z zooms the focused pane");
  zoomNext();
  await assertZoomed(tabs, b, 2, "the second moves the zoom to the next pane");
  zoomNext();
  await assertZoomed(tabs, c, 3, "the third");
  zoomNext();
  await assertZoomed(tabs, a, 1, "after the last pane it wraps to the first");
  await reset();
});

add_task(async function only_the_zoomed_pane_is_active() {
  const tabs = await threePanes();
  const [a] = tabs;
  zoomNext();
  await settle();
  // Right after each key (dispatch and reconcile are synchronous, so this is the first point a
  // page could paint) and again once settled: no step may leave two browsers active at once.
  let most = 0;
  const count = () => {
    most = Math.max(most, tabs.filter((t) => t.linkedBrowser.docShellIsActive).length);
  };
  for (let i = 0; i < 6; i++) {
    zoomNext();
    count();
    await settle();
    count();
  }
  Assert.equal(most, 1, "no step leaves two browsers active");
  await assertZoomed(tabs, a, 1, "six steps come back to the first pane");
  await reset();
});

add_task(async function a_step_keeps_scroll_and_does_not_reload() {
  const tabs = await threePanes();
  const [, b] = tabs;
  await SpecialPowers.spawn(b.linkedBrowser, [], () => content.scrollTo(0, 1500));
  const scrollY = () => SpecialPowers.spawn(b.linkedBrowser, [], () => content.scrollY);
  const before = await scrollY();
  Assert.greater(before, 1000, "sanity: Bravo's page is scrolled");
  const innerOf = () => b.linkedBrowser.browsingContext?.currentWindowGlobal?.innerWindowId;
  const inner = innerOf();
  Assert.ok(inner, "sanity: Bravo has an inner window");
  for (let i = 0; i < 4; i++) zoomNext(); // zoom Alpha, then a full round back to it
  await assertZoomed(tabs, tabs[0] as SplitTab, 1, "a full round");
  Assert.equal(innerOf(), inner, "Bravo's page was not reloaded");
  Assert.equal(await scrollY(), before, "and keeps its scroll position");
  await reset();
});

add_task(async function zoom_previous_and_a_count() {
  const { compileKeymap } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/core/keymap.mjs",
  );
  const mac = { mac: Services.appinfo.OS === "Darwin" };
  // zoom_previous has no default key (design decision 11): bound as a config.toml would.
  VimmaHost.configure({
    keymap: compileKeymap({ keys: { zoom_previous: ["prefix+alt+z"] } }, mac),
  });
  registerCleanupFunction(() => VimmaHost.configure({ keymap: compileKeymap({}, mac) }));
  const tabs = await threePanes();
  const [a, b, c] = tabs;
  const zoomPrevious = () => prefix("z", { altKey: true });
  zoomPrevious();
  await assertZoomed(tabs, a, 1, "zoom_previous on an unzoomed split zooms the focused pane");
  zoomPrevious();
  await assertZoomed(tabs, c, 3, "zoom_previous from the first pane wraps to the last");
  zoomPrevious();
  await assertZoomed(tabs, b, 2, "zoom_previous");
  EventUtils.synthesizeKey("2");
  zoomNext();
  await assertZoomed(tabs, a, 1, "2 ctrl+b shift+z moves two panes on, round the end");
  EventUtils.synthesizeKey("2");
  zoomPrevious();
  await assertZoomed(tabs, b, 2, "a count with zoom_previous");
  await reset();
});

add_task(async function zoom_unzooms_onto_the_last_zoomed_pane() {
  const tabs = await threePanes();
  const [, b] = tabs;
  zoomNext();
  zoomNext();
  await assertZoomed(tabs, b, 2, "sanity: Bravo zoomed");
  prefix("z");
  await settle();
  Assert.equal(panes().zoom, null, "ctrl+b z unzooms");
  Assert.equal(tabOfPane(panes().focus), b, "focus stays on the pane zoomed last");
  for (const t of tabs) {
    Assert.ok(!panelOf(t).hasAttribute(ZOOMED_AWAY), `${t.label} is shown again`);
    Assert.ok(t.linkedBrowser.docShellIsActive, `${t.label}'s pane is live again`);
  }
  await waitUntil(() => segText("pane") === "pane 2/3", "the status bar drops the marker");
  await reset();
});

add_task(async function a_focus_key_still_unzooms() {
  const tabs = await threePanes();
  const [, b, c] = tabs;
  zoomNext();
  zoomNext();
  await assertZoomed(tabs, b, 2, "sanity: Bravo zoomed");
  prefix("l");
  await settle();
  Assert.equal(panes().zoom, null, "ctrl+b l ends the zoom (design decision 10)");
  Assert.equal(tabOfPane(panes().focus), c, "and moves focus right");
  await waitUntil(() => segText("pane") === "pane 3/3", "the status bar says pane 3/3");
  await reset();
});

add_task(async function one_pane_and_a_hidden_split_do_nothing() {
  await reset();
  const only = gBrowser.selectedTab;
  zoomNext();
  await settle();
  Assert.equal(view().panes, null, "one pane: no split appears");
  Assert.equal(gBrowser.selectedTab, only, "and the tab stays selected");

  await threePanes();
  const lone = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?lone`);
  await waitUntil(() => view().hidden, "sanity: the split is hidden behind a lone tab");
  const tree = view().panes;
  zoomNext();
  await settle();
  Assert.equal(view().panes, tree, "a hidden split's tree is untouched");
  Assert.equal(gBrowser.selectedTab, lone, "and the lone tab stays selected");
  await reset();
});

add_task(async function the_status_bar_says_zoomed() {
  const tabs = await threePanes();
  const [a] = tabs;
  prefix("z");
  await waitUntil(
    () => segText("pane") === "pane 1/3 zoomed",
    "a zoom made with ctrl+b z is marked too",
  );
  Assert.equal(VimmaHost.status(window).pane?.zoomed, true, "the host's status agrees");
  prefix("z");
  await waitUntil(() => segText("pane") === "pane 1/3", "unzoomed, the segment reads as before");
  Assert.equal(VimmaHost.status(window).pane?.zoomed, undefined, "and the host drops the field");
  Assert.equal(gBrowser.selectedTab, a, "sanity: Alpha selected");
  await reset();
});
