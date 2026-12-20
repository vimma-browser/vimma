/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m3-workspaces.md, sub-spec 6 (m3-side-panel): `prefix+b` /
// `:sidebar` open a panel on the left headed by the current workspace and its ctrl+b ( / ctrl+b )
// neighbours, listing its tabs as numbered rows. In `panel` mode j/k move (with a count), Enter or
// a count and Enter select a tab and close, Esc / `prefix+b` close; ctrl+b ) re-renders it.

"use strict";

/* global focusContent, recordPageKeys, pageKeys, waitUntil, shownNoticeText, shownPromptText
   -- from head.js */

const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { PanelNumbers } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/side-panel.mjs",
);
const { TabStateFlusher } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
);

const PAGE = "https://example.com/";
const PANEL_ID = "vimma-panel";
const NOTICE_ID = "vimma-notice";

const def = (name: string) => WorkspaceStore.definitions.workspaces.find((w) => w.name === name);
/**
 * The id of a workspace the test made (main, alpha); a missing one throws on `.id`, as before.
 */
const defId = (name: string) => (def(name) as WorkspaceDefinition).id;
/** The window's workspaces: this window has them built. */
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const active = () => ww().model.active;
/**
 * The tabs of a workspace the test made; a missing one throws on `.tabs`, as before.
 */
const tabsIn = (name: string) =>
  (ww().model.workspaces.find((w) => w.id === defId(name)) as WorkspaceState).tabs;

const panel = () => document.getElementById(PANEL_ID) as HTMLElement | null;
/** The side panel, which a test reads while it is open. */
const shownPanel = () => panel() as HTMLElement;
const isOpen = () => !!panel() && !shownPanel().hidden && BrowserTestUtils.isVisible(shownPanel());
/** The panel's rows (side-panel.mts makes each an <li>). */
const rows = () => [
  ...((panel()?.querySelectorAll("[role=option]") ?? []) as NodeListOf<HTMLElement> | never[]),
];
const text = (el: Element, name: string) =>
  el.querySelector(`.vimma-panel-${name}`)?.textContent ?? "";
const titles = () => rows().map((r) => text(r, "title"));
/**
 * The highlighted row, which the open panel has. With none, text() and `.classList` throw and
 * indexOf gives -1, as before.
 */
const selected = () =>
  shownPanel().querySelector("[role=option][aria-selected=true]") as HTMLElement;
/** The panel's header, which the open panel has; with none, text() throws, as before. */
const header = () => shownPanel().querySelector(".vimma-panel-header") as Element;

registerCleanupFunction(async () => {
  PanelNumbers.set("absolute");
  if (isOpen()) EventUtils.synthesizeKey("KEY_Escape");
  ww().switchTo({ id: defId("main") });
  for (const w of WorkspaceStore.definitions.workspaces.filter(
    (d) => d.name !== "main" && d.id !== WorkspaceStore.agent?.id,
  )) {
    await WorkspaceStore.deleteWorkspace(w.id, { confirmed: true });
  }
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
});

/**
 * ctrl+b, then `key`.
 */
function prefix(key: string, mods: KeyEventOptions = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

/** `prefix+b`: ctrl+b, b. */
function toggleKey() {
  prefix("b");
}

/** Focuses the selected page, once it has loaded, so keys reach it in normal mode. */
async function focusPage() {
  const browser = gBrowser.selectedBrowser;
  await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
  await focusContent(browser);
}

/** `ctrl+b b` from the selected page, waiting for the panel. */
async function openPanel() {
  await focusPage();
  toggleKey();
  await waitUntil(isOpen, "ctrl+b b opens the side panel");
}

/**
 * Opens `${PAGE}?<query>` in the shown workspace, selected, titled `query`.
 */
async function openPage(query: string) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?${query}`);
  await SpecialPowers.spawn(tab.linkedBrowser, [query], (t) => {
    content.document.title = t;
  });
  await waitUntil(() => tab.linkedBrowser.contentTitle === query, "the page has its title");
  return tab;
}

/** Every visible child of #browser, left to right. */
function browserBoxOrder() {
  return [...(document.getElementById("browser") as Element).children]
    .filter((el) => BrowserTestUtils.isVisible(el) && el.getBoundingClientRect().width > 0)
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
}

add_task(async function setup_two_workspaces() {
  await ww().ready;
  if (!def("alpha")) WorkspaceStore.newWorkspace("alpha");
  // docs/specs/vimma-mcp.md decision 8: the agent workspace too, last.
  await waitUntil(() => ww().model.workspaces.length === 3, "main, alpha and agent");
  ww().switchTo({ id: defId("alpha") });
  await openPage("alpha-one");
  ww().switchTo({ id: defId("main") });
  await waitUntil(() => active() === defId("main"), "back in main");
  await openPage("main-two");
  await openPage("main-three");
});

add_task(async function hidden_by_default_and_prefix_b_opens_it_on_the_left() {
  Assert.ok(!isOpen(), "the panel is closed at start");
  await openPanel();
  // strictEqual: with no panel and no visible box, equal passed on undefined == null.
  Assert.strictEqual(browserBoxOrder()[0], shownPanel(), "it is the leftmost box of the window");
  Assert.ok(
    shownPanel().getBoundingClientRect().right <=
      (document.getElementById("tabbrowser-tabbox") as Element).getBoundingClientRect().left,
    "the pages sit to its right",
  );
  Assert.stringContains(text(header(), "name"), "1:main", "headed by the current workspace");
  Assert.stringContains(text(header(), "neighbours"), "alpha", "and its ctrl+b ) neighbour");
  const n = tabsIn("main").length;
  Assert.deepEqual(
    titles().slice(-2),
    ["main-two", "main-three"],
    "the workspace's tabs, in order",
  );
  Assert.equal(rows().length, n, "only main's tabs, not alpha's");
  Assert.ok(!titles().includes("alpha-one"), "alpha's tab is not listed");
  Assert.deepEqual(
    rows().map((r) => text(r, "number")),
    Array.from({ length: n }, (_, i) => String(i + 1)),
    "numbered rows",
  );
  // The list has rows (above); a missing last one throws in text(), as before.
  Assert.equal(text(rows().at(-1) as HTMLElement, "host"), "example.com", "with the host");
  Assert.equal(text(selected(), "title"), "main-three", "the highlight starts on the active tab");
  Assert.ok(selected().classList.contains("vimma-panel-active"), "which is marked active");
  Assert.ok(shownPanel().contains(document.activeElement), "focus is in the panel");
  Assert.equal(VimmaHost.status(window).mode, "panel", "the window is in panel mode");

  // Theme tokens, as the pickers: the panel takes --vimma-bg-dark.
  const bg = getComputedStyle(shownPanel()).backgroundColor;
  document.documentElement.style.setProperty("--vimma-bg-dark", "rgb(1, 2, 3)");
  await waitUntil(
    () => getComputedStyle(shownPanel()).backgroundColor === "rgb(1, 2, 3)",
    "themed",
  );
  document.documentElement.style.removeProperty("--vimma-bg-dark");
  await waitUntil(() => getComputedStyle(shownPanel()).backgroundColor === bg, "and back");

  toggleKey();
  await waitUntil(() => !isOpen(), "ctrl+b b closes it again");
  Assert.equal(document.activeElement, gBrowser.selectedBrowser, "focus returns to the page");
});

add_task(async function space_n_does_not_open_it_by_default() {
  // The leader has no default bindings; config.toml can add one.
  await focusPage();
  EventUtils.synthesizeKey(" ");
  EventUtils.synthesizeKey("n");
  // Then a key that does open it: had space n opened the panel, it would close it again.
  toggleKey();
  await waitUntil(isOpen, "ctrl+b b opens the side panel");
  Assert.equal(VimmaHost.status(window).mode, "panel", "space n left it closed");
  toggleKey();
  await waitUntil(() => !isOpen(), "ctrl+b b closes it");
});

add_task(async function j_k_and_enter_select_a_tab_and_close() {
  const main = [...ww().model.workspaces[0].tabs];
  await openPanel();
  const n = rows().length;
  EventUtils.synthesizeKey("j");
  // strictEqual: with no highlight and no rows, equal passed on null == undefined.
  Assert.strictEqual(selected(), rows()[n - 1], "j stops at the last row");
  for (let i = 0; i <= n; i++) EventUtils.synthesizeKey("k");
  Assert.strictEqual(selected(), rows()[0], "k moves up and stops at the first row");
  for (let i = 0; i < n - 2; i++) EventUtils.synthesizeKey("j");
  Assert.equal(text(selected(), "title"), "main-two", "j moves down");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "Enter closes the panel");
  Assert.equal(gBrowser.selectedTab.label, "main-two", "and selects the highlighted tab");
  // A tab switch ends asynchronously (AsyncTabSwitcher), and focus may move again then.
  await waitUntil(
    () => document.activeElement === gBrowser.selectedBrowser,
    "focus is on its page",
  );
  Assert.deepEqual(ww().model.workspaces[0].tabs, main, "no tab moved or closed");
});

// docs/specs/side-panel-counts.md decision 1: a digit is a count, so `{N} Enter` goes to row N.
add_task(async function a_count_and_enter_select_that_row_and_a_missing_one_says_so() {
  await openPanel();
  EventUtils.synthesizeKey("9");
  Assert.ok(isOpen(), "a lone digit waits for its key");
  Assert.deepEqual(VimmaHost.status(window).pending, ["9"], "the status bar shows the count");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    () => shownNoticeText() === "no tab 9 in main",
    "a row that is not there is refused",
  );
  Assert.ok(isOpen(), "and the panel stays open");
  EventUtils.synthesizeKey(String(rows().length));
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "a count and Enter close the panel");
  Assert.equal(gBrowser.selectedTab.label, "main-three", "and select that row's tab");
  document.getElementById(NOTICE_ID)?.hidePopover();
});

// docs/specs/side-panel-counts.md: 4j, 3k, gg, G, {N}G past row 9, ctrl+d / ctrl+u.
add_task(async function counts_gg_and_G_move_the_highlight_past_row_nine() {
  const added = [];
  for (let i = 0; i < 9; i++) added.push(BrowserTestUtils.addTab(gBrowser, "about:blank"));
  await waitUntil(() => tabsIn("main").length >= 12, "main has twelve tabs");
  await openPanel();
  const n = rows().length;
  const at = () => rows().indexOf(selected());
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  Assert.equal(at(), 0, "gg goes to the first row");
  EventUtils.synthesizeKey("4");
  EventUtils.synthesizeKey("j");
  Assert.equal(at(), 4, "4j moves down four rows");
  EventUtils.synthesizeKey("3");
  EventUtils.synthesizeKey("k");
  Assert.equal(at(), 1, "3k moves up three");
  EventUtils.synthesizeKey("G", { shiftKey: true });
  Assert.equal(at(), n - 1, "G goes to the last row");
  EventUtils.synthesizeKey("1");
  EventUtils.synthesizeKey("1");
  EventUtils.synthesizeKey("G", { shiftKey: true });
  Assert.equal(at(), 10, "11G goes to row 11");
  Assert.equal(text(selected(), "number"), "11", "whose number is 11");
  EventUtils.synthesizeKey("u", { ctrlKey: true });
  // at() is -1 with no highlight, which passes less() and fails greater() just below.
  Assert.less(at(), 10, "ctrl+u moves up");
  Assert.greater(at(), 0, "by half the rows shown, not to the top");
  EventUtils.synthesizeKey("d", { ctrlKey: true });
  Assert.equal(at(), 10, "ctrl+d moves back down as far");
  Assert.ok(isOpen(), "moves keep the panel open");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes the panel");
  for (const tab of added) BrowserTestUtils.removeTab(tab);
});

// docs/specs/side-panel-counts.md decision 6: `[panel] numbers`.
add_task(async function relative_and_hybrid_numbers_count_from_the_highlight() {
  const numbers = () => rows().map((r) => text(r, "number"));
  PanelNumbers.set("relative");
  await openPanel();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("j");
  Assert.deepEqual(numbers().slice(0, 3), ["1", "0", "1"], "relative: the distance, 0 on it");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes the panel");
  PanelNumbers.set("hybrid");
  await openPanel();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("j");
  Assert.deepEqual(numbers().slice(0, 3), ["1", "2", "1"], "hybrid: its own number on it");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes the panel");
  PanelNumbers.set("absolute");
  await openPanel();
  Assert.deepEqual(numbers().slice(0, 3), ["1", "2", "3"], "absolute: the tab numbers");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes the panel");
});

add_task(async function esc_and_prefix_b_close_and_keys_never_reach_the_page() {
  const browser = gBrowser.selectedBrowser;
  const count = gBrowser.tabs.length;
  await recordPageKeys(browser);
  await openPanel();
  EventUtils.synthesizeKey("q"); // unbound in panel mode: the panel's, not the page's
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes the panel");
  await focusPage();
  prefix("b");
  await waitUntil(isOpen, "prefix+b opens it");
  prefix("b");
  await waitUntil(() => !isOpen(), "prefix+b closes it");
  await focusPage();
  EventUtils.synthesizeKey("z");
  await waitUntil(async () => (await pageKeys(browser)).includes("z"), "z reaches the page");
  Assert.deepEqual(await pageKeys(browser), ["z"], "the page saw none of the panel's keys");
  Assert.equal(gBrowser.tabs.length, count, "q closed no tab");
});

add_task(async function next_workspace_re_renders_the_panel_for_the_next_workspace() {
  await openPanel();
  prefix(")", { shiftKey: true });
  await waitUntil(() => active() === defId("alpha"), "ctrl+b ) switches to alpha");
  await waitUntil(() => text(header(), "name").includes("2:alpha"), "the header follows");
  Assert.ok(isOpen(), "the panel stays open");
  await waitUntil(() => titles().includes("alpha-one"), "and lists alpha's tabs");
  Assert.equal(rows().length, tabsIn("alpha").length, "only alpha's");
  Assert.stringContains(text(header(), "neighbours"), "main", "its neighbour is main");
  prefix("(", { shiftKey: true });
  await waitUntil(() => active() === defId("main"), "ctrl+b ( goes back");
  await waitUntil(() => titles().includes("main-two"), "and main's rows come back");
  await waitUntil(() => shownPanel().contains(document.activeElement), "focus stays in the panel");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes it");
});

add_task(async function a_tab_opened_while_open_gets_a_row() {
  await openPanel();
  const n = rows().length;
  // A page opened in a new foreground tab (a link from another app, `vimma-ctl open`): the new
  // tab page's URL bar would close the panel (#1481, the next task).
  gBrowser.selectedTab = BrowserTestUtils.addTab(gBrowser, `${PAGE}?row`);
  await waitUntil(() => rows().length === n + 1, "a new tab shows up as a row");
  Assert.ok(isOpen(), "the panel stays open");
  Assert.ok(rows()[n].classList.contains("vimma-panel-active"), "the new tab is the active one");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  BrowserTestUtils.removeTab(gBrowser.selectedTab);
});

add_task(async function it_stays_leftmost_when_firefox_moves_its_sidebar_right() {
  await SpecialPowers.pushPrefEnv({ set: [["sidebar.position_start", false]] });
  await openPanel();
  Assert.strictEqual(browserBoxOrder()[0], shownPanel(), "still the leftmost box");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  await SpecialPowers.popPrefEnv();
});

// docs/specs/key-handling-batch.md § 4
add_task(async function x_closes_the_selected_tab_and_the_panel_stays_open_on_the_next_row() {
  const opened: MozTabbrowserTab[] = [];
  for (const q of ["x-one", "x-two", "x-three", "x-four"]) opened.push(await openPage(q));
  // SessionStore caches a page's history on a 15 s timer. A tab closed before then is put on
  // the closed list only when its final state arrives from its content process, and those can
  // arrive out of order: ctrl+shift+t below would reopen x-three. Flushed, each close is listed
  // at once, in the order of the x presses.
  await Promise.all(opened.map((t) => TabStateFlusher.flush(t.linkedBrowser)));
  await openPanel();
  const at = (t: string) => titles().indexOf(t);
  // From the active row (x-four, the last), up to x-two.
  EventUtils.synthesizeKey("k");
  EventUtils.synthesizeKey("k");
  await waitUntil(() => text(selected(), "title") === "x-two", "x-two is highlighted");
  const n = rows().length;
  EventUtils.synthesizeKey("x");
  await waitUntil(() => !opened[1].isConnected, "x closed x-two's tab");
  await waitUntil(() => rows().length === n - 1, "its row is gone");
  Assert.ok(isOpen(), "the panel stays open");
  Assert.equal(at("x-two"), -1, "x-two is not listed");
  Assert.equal(text(selected(), "title"), "x-three", "the highlight is on the next row");
  Assert.ok(shownPanel().contains(document.activeElement), "the panel keeps focus");

  EventUtils.synthesizeKey("x");
  await waitUntil(() => !opened[2].isConnected, "a second x closes x-three");
  await waitUntil(() => text(selected(), "title") === "x-four", "the highlight moves on to x-four");
  EventUtils.synthesizeKey("x");
  await waitUntil(() => !opened[3].isConnected, "a third x closes the last row's tab, x-four");
  await waitUntil(() => text(selected(), "title") === "x-one", "the highlight goes back a row");
  Assert.ok(isOpen(), "still open");

  // ctrl+shift+t: Firefox's reopen, which panel mode would otherwise consume.
  // SessionStore's event once the page is back: a busy runner takes seconds to get there.
  const restored = BrowserTestUtils.waitForEvent(gBrowser.tabContainer, "SSTabRestored");
  EventUtils.synthesizeKey("t", { ctrlKey: true, shiftKey: true });
  // SSTabRestored is fired at the tab that was restored.
  const back = (await restored).target as MozTabbrowserTab;
  Assert.stringContains(back.linkedBrowser.currentURI.spec, "x-four", "x-four reopens");
  // Its title was set by the test's script before; the reloaded page has its own.
  await waitUntil(
    () => rows().some((r) => r.dataset.tabId === back.linkedPanel),
    "and gets its row back",
  );
  Assert.ok(isOpen(), "the panel is still open");

  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  BrowserTestUtils.removeTab(back);
  BrowserTestUtils.removeTab(opened[0]);
});

// "Settled: moving a background tab from the side panel": m on a row opens the workspace
// picker; the workspace chosen there gets the row's tab, not the selected one.
const PICKER_ID = "vimma-workspace-picker";
const PROMPT_ID = "vimma-rename";
// ui/picker.mts makes each picker a <dialog>.
const picker = () => document.getElementById(PICKER_ID) as HTMLDialogElement | null;
const pickerOpen = () => !!picker()?.open;
/** The workspace picker, which a test reads while it is open. */
const shownPicker = () => picker() as HTMLDialogElement;
const pickerSelected = () =>
  shownPicker().querySelector("[role=option][aria-selected=true] .vimma-picker-title")?.textContent;
const promptOpen = () => document.getElementById(PROMPT_ID)?.hidden === false;

/**
 * m on the row titled `title`: the panel closes and the workspace picker opens.
 */
async function moveFromPanel(title: string) {
  await openPanel();
  while (text(selected(), "title") !== title) {
    const before = text(selected(), "title");
    EventUtils.synthesizeKey("k");
    await waitUntil(() => text(selected(), "title") !== before, `up from ${before}`);
  }
  EventUtils.synthesizeKey("m");
  await waitUntil(pickerOpen, "m opens the workspace picker");
  Assert.ok(!isOpen(), "the side panel has closed");
  // The picker has its heading; a missing one throws, as before.
  const heading = shownPicker().querySelector("h1") as Element;
  Assert.stringContains(heading.textContent, title, "naming the tab");
}

add_task(async function m_moves_the_highlighted_background_tab_to_the_workspace_picked() {
  const bg = await openPage("m-background");
  const front = await openPage("m-front");
  const main = active();

  // Esc in the picker moves nothing.
  await moveFromPanel("m-background");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !pickerOpen(), "Esc closes the picker");
  Assert.ok(bg.isConnected, "the tab stays");
  Assert.ok(tabsIn("main").includes(ww().idOf(bg)), "in main");

  // The tab's own workspace is refused without asking.
  await moveFromPanel("m-background");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => /already in "main"/.test(shownNoticeText()), "already there");
  Assert.ok(!promptOpen(), "nothing to confirm");

  await moveFromPanel("m-background");
  while (pickerSelected() !== "alpha") EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(promptOpen, "Enter asks first");
  Assert.ok(/"alpha"/.test(shownPromptText()), "naming the target");
  Assert.ok(/history/.test(shownPromptText()), "warning that the history stays behind");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !bg.isConnected, "y moves it: the original closes");
  await waitUntil(
    () =>
      tabsIn("alpha").some(
        (id) => ww().tabOf(id)?.linkedBrowser.currentURI.spec === `${PAGE}?m-background`,
      ),
    "the page reopens in alpha",
  );
  Assert.equal(active(), main, "the window stays in main");
  Assert.equal(gBrowser.selectedTab, front, "the selected tab stays selected");
  await waitUntil(() => /moved to "alpha"/.test(shownNoticeText()), "the notice says where");
  BrowserTestUtils.removeTab(front);
});

add_task(async function a_stale_answer_moves_nothing_from_the_side_panel() {
  const bg = await openPage("m-stale");
  await openPage("m-stale-front");
  await moveFromPanel("m-stale");
  while (pickerSelected() !== "alpha") EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(promptOpen, "Enter asks");
  // The tab goes before the answer: the y stood for it.
  BrowserTestUtils.removeTab(bg);
  EventUtils.synthesizeKey("y");
  await waitUntil(() => /nothing was moved/.test(shownNoticeText()), "the answer is refused");
  Assert.ok(
    !tabsIn("alpha").some(
      (id) => ww().tabOf(id)?.linkedBrowser.currentURI.spec === `${PAGE}?m-stale`,
    ),
    "nothing reopened in alpha",
  );
  BrowserTestUtils.removeTab(gBrowser.selectedTab);
});

add_task(async function x_never_closes_a_pinned_tab() {
  // Pinned tabs belong to no workspace (docs/guide.md, "Workspaces"), so the panel never lists them.
  const pinned = await openPage("x-pinned");
  // Decision 11 unpins it in a window with workspaces; this checks the guard other windows keep.
  ww().unpinsPinnedTabs = false;
  gBrowser.pinTab(pinned);
  const other = await openPage("x-unpinned");
  await openPanel();
  Assert.ok(!titles().includes("x-pinned"), "the pinned tab has no row");
  await waitUntil(
    () => text(selected(), "title") === "x-unpinned",
    "the active row is highlighted",
  );
  EventUtils.synthesizeKey("x");
  await waitUntil(() => !other.isConnected, "x closes the highlighted tab");
  Assert.ok(pinned.isConnected, "the pinned tab stays");

  // A row whose tab was pinned since the last render: refused with a notice, nothing closed.
  const sidePanel = (VimmaHost._state(window) as HostState).panel;
  // The open panel has rendered its state; without one, `.rows` throws, as before.
  const shown = sidePanel.state as NonNullable<typeof sidePanel.state>;
  sidePanel.state = {
    ...shown,
    rows: shown.rows.map((r) => ({ ...r, pinned: true })),
  };
  const n = gBrowser.tabs.length;
  EventUtils.synthesizeKey("x");
  await waitUntil(
    () => shownNoticeText() === "pinned tab: unpin it to close it",
    "a notice says why",
  );
  Assert.equal(gBrowser.tabs.length, n, "no tab closed");
  Assert.ok(isOpen(), "the panel stays open");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  gBrowser.unpinTab(pinned);
  ww().unpinsPinnedTabs = true;
  BrowserTestUtils.removeTab(pinned);
});

// The private side panel lists the private window's tabs by the picker's ids: each unloaded tab
// is a row of its own with its own title, and Enter on one selects that tab (#958, #938).
add_task(async function unloaded_private_tabs_are_rows_of_their_own() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const names = ["Private one", "Private two", "Private three"];
  const tabs: MozTabbrowserTab[] = [];
  for (const name of names) {
    const tab = await BrowserTestUtils.openNewForegroundTab(
      priv.gBrowser,
      `${PAGE}?${encodeURIComponent(name)}`,
    );
    await SpecialPowers.spawn(tab.linkedBrowser, [name], (t) => {
      content.document.title = t;
    });
    await waitUntil(() => tab.linkedBrowser.contentTitle === name, "the page has its title");
    tabs.push(tab);
  }
  priv.gBrowser.selectedTab = tabs[0];
  // Firefox's "Unload Tab" (tab context menu): the browser goes lazy, its panel is gone.
  await priv.gBrowser.explicitUnloadTabs([tabs[1], tabs[2]]);
  await waitUntil(() => !tabs[1].linkedPanel && !tabs[2].linkedPanel, "two tabs unloaded");
  // focusContent checks this window's focus; the private window is another.
  await SimpleTest.promiseFocus(priv.gBrowser.selectedBrowser);
  const privPanel = () => priv.document.getElementById(PANEL_ID) as HTMLElement | null;
  /** The private panel, read once it is open. */
  const privShown = () => privPanel() as HTMLElement;
  EventUtils.synthesizeKey("b", { ctrlKey: true }, priv);
  EventUtils.synthesizeKey("b", {}, priv);
  await waitUntil(() => privPanel() && !privShown().hidden, "ctrl+b b opens the private panel");
  const privRows = () => [
    ...(privShown().querySelectorAll("[role=option]") as NodeListOf<HTMLElement>),
  ];
  Assert.deepEqual(
    privRows()
      .map((r) => text(r, "title"))
      .filter((t) => names.includes(t)),
    names,
    "each tab is a row with its own title",
  );
  const ids = privRows().map((r) => r.dataset.tabId);
  Assert.equal(new Set(ids).size, ids.length, "every row names a tab of its own");
  // The highlighted row; with none, text() throws, as before.
  const privSelected = () =>
    privShown().querySelector("[role=option][aria-selected=true]") as Element;
  Assert.equal(text(privSelected(), "title"), "Private one", "the highlight starts on it");
  for (let i = 0; i < 2; i++) EventUtils.synthesizeKey("j", {}, priv);
  Assert.equal(text(privSelected(), "title"), "Private three", "j reaches the third tab");
  EventUtils.synthesizeKey("KEY_Enter", {}, priv);
  await waitUntil(() => priv.gBrowser.selectedTab === tabs[2], "Enter selects the third tab");
  Assert.ok(!tabs[1].linkedPanel, "the second stays unloaded");
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
});

add_task(async function sidebar_command_opens_it() {
  await focusPage();
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString("sidebar");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(isOpen, ":sidebar opens the panel");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
});

// #1481: a new tab opened from the panel focuses its URL bar, and what is typed there is the
// URL bar's, not the panel's keys (m would open the workspace picker): ctrl+t, Vimma's new tab
// and the tab strip's + button (its command), and a click into the URL bar (no new tab).
add_task(async function a_new_tab_from_the_panel_types_in_its_url_bar() {
  for (const [open, tabs] of [
    [() => EventUtils.synthesizeKey("t", { ctrlKey: true }), 1],
    [() => prefix("c"), 1],
    [
      // A XUL <command>, which getElementById types as an HTML element.
      () => (document.getElementById("cmd_newNavigatorTab") as Element as XULElement).doCommand(),
      1,
    ],
    [() => gURLBar.select(), 0],
  ] as [() => void, number][]) {
    await openPanel();
    const n = gBrowser.tabs.length;
    open();
    await waitUntil(() => gBrowser.tabs.length === n + tabs, "a new tab opens, or none");
    await waitUntil(() => gURLBar.focused, "its URL bar has focus");
    EventUtils.sendString("moz");
    Assert.ok(!pickerOpen(), "m opened no workspace picker");
    Assert.equal(gURLBar.value, "moz", "the URL bar has what was typed");
    Assert.equal(VimmaHost.status(window).mode, "insert", "the window types, not panel mode");
    Assert.ok(!isOpen(), "the panel has closed");
    gURLBar.handleRevert();
    if (tabs) BrowserTestUtils.removeTab(gBrowser.selectedTab);
  }
});

/**
 * Puts a text field at the top of `browser`'s page; resolves to its centre, in the page's
 * coordinates, for a click from the chrome window.
 */
async function addField(browser: MozBrowser) {
  return SpecialPowers.spawn(browser, [], () => {
    const field = content.document.createElement("input");
    field.id = "vimma-test-field";
    content.document.body.prepend(field);
    const b = field.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
}

/** The value of addField's field. */
function fieldValue(browser: MozBrowser): Promise<string> {
  return SpecialPowers.spawn(
    browser,
    [],
    () => (content.document.getElementById("vimma-test-field") as HTMLInputElement).value,
  );
}

// #2459: the user's click into the page closes the panel, so what they type goes to the field
// they clicked, not to the panel's keys (x would close the highlighted tab). Focus that moves to
// the page by other means keeps it open: a tab switch (Firefox focuses the page after each) and
// the page's own script.
add_task(async function a_click_into_the_page_closes_the_panel() {
  const other = await openPage("other");
  const tab = await openPage("field");
  const browser = tab.linkedBrowser;
  const at = await addField(browser);
  await openPanel();
  gBrowser.selectedTab = other;
  await waitUntil(() => shownPanel().contains(document.activeElement), "focus back in the panel");
  gBrowser.selectedTab = tab;
  await waitUntil(() => shownPanel().contains(document.activeElement), "and again");
  await SpecialPowers.spawn(browser, [], () => {
    (content.document.getElementById("vimma-test-field") as HTMLInputElement).focus();
  });
  Assert.ok(isOpen(), "tab switches and the page's own focus keep the panel open");

  const n = gBrowser.tabs.length;
  EventUtils.synthesizeMouse(browser, at.x, at.y, {}, window);
  await waitUntil(() => !isOpen(), "the click closes the panel");
  await waitUntil(() => VimmaHost.status(window).mode === "insert", "the field types");
  EventUtils.sendString("xjk");
  await waitUntil(async () => (await fieldValue(browser)) === "xjk", "the field has the keys");
  Assert.equal(gBrowser.tabs.length, n, "x closed no tab");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(other);
});

// #2459: the panel closes once the click is done, not at its press. Closed at the press, the page
// widened under the pointer before the button came up, so a click near a centred link's end
// lifted elsewhere and the link was never followed.
add_task(async function a_click_on_a_link_with_the_panel_open_follows_it() {
  const tab = await openPage("link");
  const browser = tab.linkedBrowser;
  const at = await SpecialPowers.spawn(browser, [], () => {
    const doc = content.document;
    const link = doc.createElement("a");
    link.href = "#followed";
    link.textContent = "a link";
    link.style.cssText = "display:block;width:120px;margin:40px auto";
    doc.body.prepend(link);
    const b = link.getBoundingClientRect();
    return { x: b.right - 4, y: b.y + b.height / 2 };
  });
  await openPanel();
  // A click on nothing in particular: the status bar says the page's mode at once, though focus
  // came to the page at the press, while the panel was still open.
  EventUtils.synthesizeMouse(browser, 4, 300, {}, window);
  await waitUntil(() => !isOpen(), "a click on the page closes the panel");
  const mode = () =>
    document.querySelector('#vimma-statusbar [data-segment="mode"]')?.textContent?.trim();
  // The bar draws at the next frame after a change (statusbar.mts schedule).
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  Assert.equal(mode(), "NORMAL", "and the status bar shows normal mode");
  await openPanel();
  // The link is where the open panel leaves it, once the page has its new width.
  const linkEnd = () =>
    SpecialPowers.spawn(browser, [], () => {
      const b = (content.document.querySelector("a") as Element).getBoundingClientRect();
      return [b.right - 4, b.y + b.height / 2];
    });
  await waitUntil(async () => (await linkEnd())[0] !== at.x, "the open panel moves the link");
  const [x, y] = await linkEnd();
  EventUtils.synthesizeMouse(browser, x, y, {}, window);
  await waitUntil(() => !isOpen(), "the click closes the panel");
  await waitUntil(() => browser.currentURI.spec.endsWith("#followed"), "and the link is followed");
  BrowserTestUtils.removeTab(tab);
});

// A page loaded in this process (about:vimma-whatsnew, the tutorial, about:preferences) is a
// document of its own here: the chrome window sees the click on the page's node, not on the
// <browser>, and the panel closes as it does over any page.
add_task(async function a_click_into_a_page_of_this_process_closes_the_panel() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma-whatsnew");
  const browser = tab.linkedBrowser;
  Assert.ok(!browser.isRemoteBrowser, "the page loads in the parent process");
  await openPanel();
  EventUtils.synthesizeMouse(browser, 4, 300, {}, window);
  await waitUntil(() => !isOpen(), "a click on the page closes the panel");
  BrowserTestUtils.removeTab(tab);
});
