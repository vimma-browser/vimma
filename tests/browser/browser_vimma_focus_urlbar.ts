/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `I` (shift+i) focuses the address bar and selects its text, as ctrl+l does (Firefox's
// Browser:OpenLocation command), from normal and copy mode on every page Vimma's keys reach:
// web pages, about: pages, Settings, the PDF viewer, the start page, a focused frame, a split's
// focused pane, and with the side panel or bookmarks panel open (it closes them first). In
// insert mode `I` is a typed capital I.

"use strict";

/* global focusContent, recordPageKeys, pageKeys, contextOf, waitUntil -- from head.js */
/* global waitForMode -- from head.js */
/* global BrowserCommands -- browser window global (browser.js) */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const { UrlbarTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/UrlbarTestUtils.sys.mjs",
);
UrlbarTestUtils.init(this);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PLAIN = DIR + "file_vimma_plain.html";
const FRAMED = DIR + "file_vimma_insert_scroll.html";
const PDF = DIR + "file_vimma_test.pdf";
const START = "chrome://browser/content/vimma/start/start.html";

registerCleanupFunction(async () => {
  const view = PaneViews.get(window);
  while (view?.panes) view.close();
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

/**
 * ctrl+b, then `key`.
 */
function prefix(key: string, mods: KeyEventOptions = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

/** Leaves the URL bar: one Esc closes its results and returns to the page (#1846). */
async function leaveUrlbar() {
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !gURLBar.focused && !gURLBar.view.isOpen, "Esc leaves the URL bar");
}

/**
 * Presses I and checks the result: the URL bar has focus with all of its text selected, it shows
 * the selected tab's address, the status bar says INSERT, and `browser`'s page never saw the I.
 * @param browser the page I was pressed on: a tab's browser
 */
async function pressIAndExpectUrlbar(browser: MozTabBrowser, what: string) {
  EventUtils.synthesizeKey("I", { shiftKey: true });
  await waitUntil(() => gURLBar.focused, `${what}: I focuses the URL bar`);
  Assert.equal(gURLBar.selectionStart, 0, `${what}: the selection starts at 0`);
  Assert.equal(gURLBar.selectionEnd, gURLBar.value.length, `${what}: and covers the whole address`);
  Assert.equal(gBrowser.selectedBrowser, browser, `${what}: the URL bar is this page's`);
  Assert.equal(VimmaHost.status(window).mode, "insert", `${what}: the status bar says insert`);
}

add_task(async function on_a_web_page_i_selects_the_address_and_esc_returns_to_the_page() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    await waitForMode(browser, "normal");
    await pressIAndExpectUrlbar(browser, "web page");
    Assert.equal(gURLBar.value.length > 0, true, "the URL bar holds the address");
    Assert.ok(!(await pageKeys(browser)).includes("I"), "the page never sees the I");
    // One Esc closes the results ctrl+l may open and moves focus back into the page (#1846).
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => document.activeElement === browser, "Esc returns focus to the page");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "in normal mode");
  });
});

add_task(async function about_pages_settings_and_the_start_page() {
  await BrowserTestUtils.withNewTab("about:robots", async (browser) => {
    Assert.ok(VimmaActors.has(browser), "sanity: about:robots has the actor");
    await focusContent(browser);
    await waitForMode(browser, "normal");
    await pressIAndExpectUrlbar(browser, "about:robots");
    Assert.equal(gURLBar.value, "about:robots", "the URL bar holds about:robots");
    await leaveUrlbar();
  });
  await BrowserTestUtils.withNewTab("about:preferences", async (browser) => {
    await focusContent(browser);
    // Settings focuses its search box on load: Esc first, as the guide says.
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitForMode(browser, "normal");
    await pressIAndExpectUrlbar(browser, "about:preferences");
    await leaveUrlbar();
  });
  const loaded = BrowserTestUtils.waitForNewTab(gBrowser, START, true);
  BrowserCommands.openTab();
  const start = await loaded;
  const browser = start.linkedBrowser;
  await focusContent(browser);
  await waitForMode(browser, "normal");
  await pressIAndExpectUrlbar(browser, "start page");
  await leaveUrlbar();
  BrowserTestUtils.removeTab(start);
});

add_task(async function the_pdf_viewer() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const browser = tab.linkedBrowser;
  const rendered = BrowserTestUtils.waitForContentEvent(
    browser,
    "textlayerrendered",
    false,
    null,
    true,
  );
  BrowserTestUtils.startLoadingURIString(browser, PDF);
  await rendered;
  Assert.ok(VimmaActors.has(browser), "sanity: the PDF viewer has the actor");
  await focusContent(browser);
  await waitForMode(browser, "normal");
  await pressIAndExpectUrlbar(browser, "PDF viewer");
  Assert.stringContains(gURLBar.value, "file_vimma_test.pdf", "the URL bar holds the PDF's URL");
  await leaveUrlbar();
  BrowserTestUtils.removeTab(tab);
});

add_task(async function with_focus_in_a_frame() {
  await BrowserTestUtils.withNewTab(FRAMED, async (browser) => {
    await focusContent(browser);
    const frame = contextOf(browser).children[0];
    await SpecialPowers.spawn(frame, [], () => {
      content.focus();
      return ContentTaskUtils.waitForCondition(() => content.document.hasFocus(), "frame focus");
    });
    await waitForMode(browser, "normal");
    Assert.ok(
      await SpecialPowers.spawn(frame, [], () => content.document.hasFocus()),
      "sanity: the frame has focus",
    );
    await pressIAndExpectUrlbar(browser, "frame");
    Assert.equal(gURLBar.untrimmedValue, FRAMED, "the top page's address");
    await leaveUrlbar();
  });
});

add_task(async function in_copy_mode_i_leaves_it_and_focuses_the_url_bar() {
  await BrowserTestUtils.withNewTab(FRAMED, async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    await waitForMode(browser, "normal");
    EventUtils.synthesizeKey("v");
    await waitForMode(browser, "visual");
    await pressIAndExpectUrlbar(browser, "copy mode");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "copy mode has ended");
    Assert.ok(!(await pageKeys(browser)).includes("I"), "the page never sees the I");
    await leaveUrlbar();
  });
});

add_task(async function in_insert_mode_i_is_a_typed_capital_i() {
  await BrowserTestUtils.withNewTab(FRAMED, async (browser) => {
    await focusContent(browser);
    await SpecialPowers.spawn(browser, [], () =>
      (content.document.getElementById("text") as HTMLElement).focus(),
    );
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("I", { shiftKey: true });
    await waitUntil(() => VimmaHost.status(window).mode === "insert", "still insert");
    const value = () =>
      SpecialPowers.spawn(
        browser,
        [],
        () => (content.document.getElementById("text") as HTMLInputElement).value,
      );
    await TestUtils.waitForCondition(async () => (await value()) === "I", "I is typed");
    Assert.ok(!gURLBar.focused, "the URL bar does not take focus");
    Assert.equal(document.activeElement, browser, "focus stays in the page");
  });
});

add_task(async function in_a_split_the_focused_panes_url_bar() {
  const a = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PLAIN}?left`);
  const b = (await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PLAIN}?right`)) as SplitTab;
  await BrowserTestUtils.switchTab(gBrowser, a);
  // Every browser window has its pane view; a read through a missing one throws.
  const view = PaneViews.get(window) as PaneView;
  Assert.ok(view.split("vertical", { tab: b }).ok, "split left | right");
  await waitUntil(() => gBrowser.selectedTab === b, "the new right pane has focus");
  await focusContent(b.linkedBrowser);
  await waitForMode(b.linkedBrowser, "normal");
  await pressIAndExpectUrlbar(b.linkedBrowser, "right pane");
  Assert.stringContains(gURLBar.value, "?right", "the right pane's address");
  await leaveUrlbar();

  view.focus("left");
  await waitUntil(() => gBrowser.selectedTab === a, "the left pane has focus");
  await focusContent(a.linkedBrowser);
  await waitForMode(a.linkedBrowser, "normal");
  await pressIAndExpectUrlbar(a.linkedBrowser, "left pane");
  Assert.stringContains(gURLBar.value, "?left", "the left pane's address");
  await leaveUrlbar();
  while (view.panes) view.close();
  BrowserTestUtils.removeTab(a);
  if (b.isConnected) BrowserTestUtils.removeTab(b);
});

add_task(async function with_the_bookmarks_panel_open_i_closes_it_first() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    await focusContent(browser);
    await waitForMode(browser, "normal");
    const state = found(VimmaHost._state(window));
    prefix("B", { shiftKey: true });
    await waitUntil(() => state.bookmarks.isOpen, "ctrl+b shift+b opens the bookmarks panel");
    Assert.equal(VimmaHost.status(window).mode, "panel", "sanity: in panel mode");
    await pressIAndExpectUrlbar(browser, "bookmarks panel");
    Assert.ok(!state.bookmarks.isOpen, "the bookmarks panel is closed");
    await leaveUrlbar();
  });
});

add_task(async function with_the_side_panel_open_i_closes_it_first() {
  await found(WindowWorkspaces.get(window)).ready;
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    await focusContent(browser);
    await waitForMode(browser, "normal");
    const state = found(VimmaHost._state(window));
    prefix("b");
    await waitUntil(() => state.panel.isOpen, "ctrl+b b opens the side panel");
    Assert.equal(VimmaHost.status(window).mode, "panel", "sanity: in panel mode");
    await pressIAndExpectUrlbar(browser, "side panel");
    Assert.ok(!state.panel.isOpen, "the side panel is closed");
    await leaveUrlbar();
  });
});

/**
 * Focuses the address bar with I, types `text` and waits for its results list.
 */
async function editUrlbar(browser: MozTabBrowser, text: string) {
  await pressIAndExpectUrlbar(browser, "edit");
  EventUtils.sendString(text);
  await UrlbarTestUtils.promiseSearchComplete(window);
  Assert.ok(gURLBar.view.isOpen, "the typed text lists results");
  Assert.equal(gURLBar.value, text, "the address bar holds the typed text");
}

// Issue #1846: one Esc leaves the address bar, as Vim's Esc leaves its `:` line. Firefox's own
// Esc does one step per press (close the results, else revert, else focus the page).
add_task(async function one_esc_closes_the_results_reverts_and_focuses_the_page() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    await focusContent(browser);
    await waitForMode(browser, "normal");
    await editUrlbar(browser, "something else");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => document.activeElement === browser, "one Esc focuses the page");
    Assert.ok(!gURLBar.view.isOpen, "the results list is closed");
    Assert.equal(gURLBar.untrimmedValue, PLAIN, "the typed text is reverted to the address");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the page is in normal mode");
    Assert.equal(VimmaHost.status(window).mode, "normal", "the status bar says normal");
  });
});

add_task(async function one_esc_leaves_for_normal_mode_on_a_page_whose_field_had_focus() {
  await BrowserTestUtils.withNewTab(FRAMED, async (browser) => {
    await focusContent(browser);
    await SpecialPowers.spawn(browser, [], () =>
      (content.document.getElementById("text") as HTMLElement).focus(),
    );
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitForMode(browser, "normal");
    await editUrlbar(browser, "typed");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => document.activeElement === browser, "one Esc focuses the page");
    // A focus the page restores afterwards would put it back in insert.
    await new Promise((r) => setTimeout(r, 300));
    Assert.equal(
      VimmaHost._browserMode(browser),
      "normal",
      "in normal mode, not the field's insert",
    );
    Assert.equal(gURLBar.untrimmedValue, FRAMED, "the typed text is reverted");
  });
});

add_task(async function in_a_split_one_esc_focuses_the_focused_pane() {
  const a = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PLAIN}?left`);
  const b = (await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PLAIN}?right`)) as SplitTab;
  await BrowserTestUtils.switchTab(gBrowser, a);
  const view = PaneViews.get(window) as PaneView;
  Assert.ok(view.split("vertical", { tab: b }).ok, "split left | right");
  await waitUntil(() => gBrowser.selectedTab === b, "the new right pane has focus");
  await focusContent(b.linkedBrowser);
  await waitForMode(b.linkedBrowser, "normal");
  await editUrlbar(b.linkedBrowser, "typed in the right pane");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(
    () => document.activeElement === b.linkedBrowser,
    "one Esc focuses the right pane",
  );
  Assert.equal(VimmaHost._browserMode(b.linkedBrowser), "normal", "in normal mode");
  Assert.stringContains(gURLBar.value, "?right", "the right pane's address is back");
  while (view.panes) view.close();
  BrowserTestUtils.removeTab(a);
  if (b.isConnected) BrowserTestUtils.removeTab(b);
});

// Only Esc changes: another key bound to normal_mode keeps today's behaviour in the address bar,
// where it is not runnable and reaches the field. F8, because it types nothing and neither Firefox
// nor Vimma binds it on any platform; an alt letter types a character on macOS (Option+i).
add_task(async function another_normal_mode_key_stays_in_the_address_bar() {
  const mac = { mac: Services.appinfo.OS === "Darwin" };
  VimmaHost.configure({ keymap: compileKeymap({ keys: { normal_mode: ["esc", "f8"] } }, mac) });
  try {
    await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
      await focusContent(browser);
      await waitForMode(browser, "normal");
      await editUrlbar(browser, "kept");
      EventUtils.synthesizeKey("KEY_F8");
      await new Promise((r) => setTimeout(r, 300));
      Assert.ok(gURLBar.focused, "f8 leaves focus in the address bar");
      Assert.equal(gURLBar.value, "kept", "and the typed text as it was");
      await leaveUrlbar();
    });
  } finally {
    VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  }
});

// Issue #2699: when Esc no longer leaves insert mode, the key the user made the way out
// (unbind-all behaviours 5 and 6) leaves the address bar as Esc does, from a new tab's.
add_task(async function the_way_out_leaves_the_address_bar_when_esc_is_unbound() {
  const mac = { mac: Services.appinfo.OS === "Darwin" };
  VimmaHost.configure({
    keymap: compileKeymap(
      { unbind: { insert: ["<Esc>"] }, modal: { insert: { "<C-c>": "mode.normal" } } },
      mac,
    ),
  });
  try {
    const loaded = BrowserTestUtils.waitForNewTab(gBrowser, START, true);
    BrowserCommands.openTab();
    const tab = await loaded;
    const browser = tab.linkedBrowser;
    await waitUntil(() => gURLBar.focused, "a new tab's address bar has focus");
    Assert.equal(VimmaHost.status(window).mode, "insert", "in insert mode");
    EventUtils.sendString("typed");
    await UrlbarTestUtils.promiseSearchComplete(window);
    Assert.ok(gURLBar.view.isOpen, "the typed text lists results");
    EventUtils.synthesizeKey("c", { ctrlKey: true });
    await waitUntil(() => document.activeElement === browser, "one ctrl+c focuses the page");
    Assert.ok(!gURLBar.view.isOpen, "the results list is closed");
    Assert.notEqual(gURLBar.value, "typed", "the typed text is reverted");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the page is in normal mode");
    Assert.equal(VimmaHost.status(window).mode, "normal", "the status bar says normal");
    BrowserTestUtils.removeTab(tab);
  } finally {
    VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  }
});

// While Esc still leaves insert mode, another key bound to normal_mode in insert mode stays the
// address bar's own (#1846): ctrl+c copies there, and the typed text stays.
add_task(async function with_esc_bound_another_insert_way_out_stays_in_the_address_bar() {
  const mac = { mac: Services.appinfo.OS === "Darwin" };
  VimmaHost.configure({
    keymap: compileKeymap({ modal: { insert: { "<C-c>": "mode.normal" } } }, mac),
  });
  try {
    await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
      await focusContent(browser);
      await waitForMode(browser, "normal");
      await editUrlbar(browser, "kept");
      EventUtils.synthesizeKey("c", { ctrlKey: true });
      await new Promise((r) => setTimeout(r, 300));
      Assert.ok(gURLBar.focused, "ctrl+c leaves focus in the address bar");
      Assert.equal(gURLBar.value, "kept", "and the typed text as it was");
      await leaveUrlbar();
    });
  } finally {
    VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  }
});

// The find bar and Vimma's own prompts keep their Esc: it closes them and leaves the address
// bar's unsent text alone (#1846 changes only Esc with focus in the address bar).
add_task(async function the_find_bar_keeps_its_esc() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    await focusContent(browser);
    await waitForMode(browser, "normal");
    await editUrlbar(browser, "kept");
    const findbar = (await gBrowser.getFindBar()) as MozFindbar;
    // As Firefox's Find in Page opens it: the bar, focus in its field.
    findbar.open();
    findbar._findField.focus();
    await waitUntil(
      () => !findbar.hidden && Services.focus.focusedElement === findbar._findField,
      "find bar",
    );
    EventUtils.sendString("x");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => findbar.hidden, "Esc closes the find bar");
    Assert.equal(gURLBar.value, "kept", "the address bar keeps its typed text");
  });
});

add_task(async function a_vimma_prompt_keeps_its_esc() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    await focusContent(browser);
    await waitForMode(browser, "normal");
    await editUrlbar(browser, "kept");
    // ctrl+b T, the rename prompt: ctrl+b sequences are Vimma's in the address bar.
    prefix("T", { shiftKey: true });
    const prompt = () => document.getElementById("vimma-rename") as HTMLElement | null;
    await waitUntil(() => !!prompt() && !prompt()?.hidden, "the rename prompt opens");
    EventUtils.sendString("Nope");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !!prompt()?.hidden, "Esc closes the prompt");
    Assert.equal(gURLBar.value, "kept", "the address bar keeps its typed text");
  });
});
