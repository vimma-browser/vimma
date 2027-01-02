/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmarks.md. `ctrl+b shift+b` toggles a bookmarks panel in the
// side panel's slot, over Firefox's Places bookmarks, with neo-tree's keys; `ctrl+b a` and
// `:bookmark` file the page under typed folders. By default the panel shows the Bookmarks
// Toolbar's contents (docs/specs/bookmarks.md); `[bookmarks] root = "all"` the whole tree.

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil, runCommandLine, shownNoticeText, waitForNotice, vimmaStateOf -- from head.js */

const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { leaves, PANES_MAX_DEFAULT } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/panes.mjs",
);
const { RENDER_CAP } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/bookmarks.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { PanelNumbers } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/side-panel.mjs",
);

const PAGE = "https://example.com/";
const { menuGuid, toolbarGuid, unfiledGuid } = PlacesUtils.bookmarks;

const panel = (win: Window = window) =>
  win.document.getElementById("vimma-bookmarks") as HTMLElement | null;
/**
 * The bookmarks panel, which a test reads while it is open.
 */
const shownPanel = (win: Window = window) => panel(win) as HTMLElement;
const isOpen = (win: Window = window) =>
  !!panel(win) && !shownPanel(win).hidden && BrowserTestUtils.isVisible(shownPanel(win));
const sidePanel = () => document.getElementById("vimma-panel");
const sideOpen = () => !!sidePanel() && !(sidePanel() as HTMLElement).hidden;
/**
 * The panel's rows (bookmarks-panel.mts makes each an <li>).
 */
const rows = (win: Window = window) => [
  ...((panel(win)?.querySelectorAll("[role=treeitem]") ?? []) as NodeListOf<HTMLElement> | never[]),
];
const title = (row: Element | null | undefined) =>
  row?.querySelector(".vimma-panel-title")?.textContent ?? "";
const titles = (win: Window = window) => rows(win).map(title);
/**
 * The highlighted row, or null.
 */
const selected = (win: Window = window) =>
  (panel(win)?.querySelector("[role=treeitem][aria-selected=true]") ?? null) as HTMLElement | null;
/**
 * The place of the highlighted row; -1 with none, as indexOf of null gave.
 */
const selectedAt = (win: Window = window) => rows(win).indexOf(selected(win) as HTMLElement);
const promptEl = () => document.getElementById("vimma-rename");
/** The prompt, which a test reads while it is open. */
const shownPrompt = () => promptEl() as HTMLElement;
/** The prompt's field, which a test reads while the prompt is open. */
const promptInput = () => document.getElementById("vimma-rename-input") as HTMLInputElement;
const promptOpen = () => !!promptEl() && !shownPrompt().hidden;
// The open prompt has its label; a missing one throws, as before.
const promptLabel = () =>
  (shownPrompt().querySelector(".vimma-cmdline-prompt") as Element).textContent;
const filterInput = () =>
  document.getElementById("vimma-bookmarks-filter") as HTMLInputElement | null;
/**
 * The main workspace, with its container: it always exists, and containers are on in the tests
 * (t_opens_a_background_tab_in_the_workspaces_container checks that it has one).
 */
const main = () =>
  WorkspaceStore.definitions.workspaces.find((w) => w.name === "main") as ContainedWorkspace;
/** The window's split view, which VimmaHost made when it started the window. */
const view = () => PaneViews.get(window) as PaneView;
const paneCount = () => {
  const panes = view().panes;
  return panes ? leaves(panes).length : 1;
};

/**
 * A node of PlacesUtils.promiseBookmarksTree (toolkit/components/places/PlacesUtils.sys.mjs,
 * its item info objects): the fields these tests read. A null title is left unset; `children`
 * is set on a folder.
 */
type BookmarkNode = { guid: string; title?: string; children?: BookmarkNode[] };
type BookmarkFolder = BookmarkNode & { children: BookmarkNode[] };
/**
 * A bookmark as PlacesUtils.bookmarks.fetch() resolves it with includePath (toolkit/components/
 * places/Bookmarks.sys.mjs, fetch's item info plus `path`, [{ title, guid }] from the root): the
 * fields these tests read.
 */
type FetchedBookmark = {
  guid: string;
  parentGuid: string;
  title: string;
  path: { title: string; guid: string }[];
};

/**
 * The Bookmarks Toolbar's tree. The tasks that read it have seeded it, so it has children.
 */
function toolbarTree(): Promise<BookmarkFolder> {
  return PlacesUtils.promiseBookmarksTree(toolbarGuid);
}

function prefix(key: string, mods: KeyEventOptions = {}, win: Window = window) {
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey(key, mods, win);
}

/**
 * Opens `${PAGE}?<query>`, titled `query`, focused in normal mode.
 */
async function openPage(query: string) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?${query}`);
  await SpecialPowers.spawn(tab.linkedBrowser, [query], (t) => {
    content.document.title = t;
  });
  await waitUntil(() => tab.linkedBrowser.contentTitle === query, "the page has its title");
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  return tab;
}

async function focusPage() {
  const browser = gBrowser.selectedBrowser;
  await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the page has loaded");
  await focusContent(browser);
}

async function openPanel() {
  await focusPage();
  prefix("B", { shiftKey: true });
  await waitUntil(() => isOpen() && rows().length > 0, "ctrl+b shift+b opens the bookmarks panel");
}

const emptyState = () => panel()?.querySelector(".vimma-bookmarks-empty") ?? null;
const header = () => panel()?.querySelector(".vimma-panel-name")?.textContent ?? "";

/**
 * `[bookmarks] root`, as config.toml sets it (ConfigHost calls configure).
 */
function setRoot(root: "workspace" | "toolbar" | "all") {
  VimmaHost.configure({ bookmarksRoot: root });
}

async function closePanel() {
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
  while (isOpen()) {
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => {
      const filter = filterInput();
      return !isOpen() || !filter || filter.hidden;
    }, "Esc");
  }
}

/**
 * j / k until the highlighted row is `name`.
 */
async function highlight(name: string) {
  await waitUntil(() => titles().includes(name), `${name} is listed`);
  const target = titles().indexOf(name);
  const now = selectedAt();
  const key = target > now ? "j" : "k";
  for (let i = 0; i < Math.abs(target - now); i++) EventUtils.synthesizeKey(key);
  await waitUntil(() => title(selected()) === name, `${name} is highlighted`);
}

/**
 * Replaces the prompt's text and presses Enter.
 */
function answer(text: string) {
  promptInput().select();
  EventUtils.sendString(text);
  EventUtils.synthesizeKey("KEY_Enter");
}

/**
 * The bookmark for `url` with its folder names from the menu, or null.
 */
async function placeOf(url: string) {
  const bm: FetchedBookmark | null = await PlacesUtils.bookmarks.fetch({ url }, null, {
    includePath: true,
  });
  if (!bm) return null;
  return { ...bm, folders: bm.path.map((p) => p.title) };
}

/**
 * The bookmark for `url`, which the test made or saw made; a missing one throws on its first
 * read, as before.
 */
async function placed(url: string) {
  return (await placeOf(url)) as NonNullable<Awaited<ReturnType<typeof placeOf>>>;
}

const JIRA = `${PAGE}?jira`;
const MDN = `${PAGE}?mdn`;
const MENU = `${PAGE}?menu`;
const OTHER = `${PAGE}?other`;

// The panel's fixture is in the Bookmarks Toolbar, its default root; the menu and Other
// Bookmarks each hold one more, which the toolbar view leaves out.
async function seed() {
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [
      {
        title: "work",
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        children: [
          {
            title: "docs",
            type: PlacesUtils.bookmarks.TYPE_FOLDER,
            children: [{ title: "MDN", url: MDN }],
          },
          { title: "Jira", url: JIRA },
        ],
      },
      { title: "Bookmarklet", url: "javascript:document.title='pwned'" },
      { title: "<img src=x onerror=alert(1)>", url: `${PAGE}?html` },
    ],
  });
  await PlacesUtils.bookmarks.insert({ parentGuid: toolbarGuid, title: "Bar", url: `${PAGE}?bar` });
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, title: "In the menu", url: MENU });
  await PlacesUtils.bookmarks.insert({ parentGuid: unfiledGuid, title: "In other", url: OTHER });
}

registerCleanupFunction(async () => {
  setRoot("workspace"); // the default
  PanelNumbers.set("absolute");
  await closePanel();
  while (view().panes) view().close();
  view().max = PANES_MAX_DEFAULT;
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.history.clear();
  // The panel keeps its open folders for the window's session; the next run starts afresh.
  const bookmarks = (VimmaHost._state(window) as HostState).bookmarks;
  bookmarks.expanded = [];
  bookmarks.lastGuid = null;
});

add_task(async function setup_bookmarks() {
  await (WindowWorkspaces.get(window) as WindowWorkspacesImpl).ready;
  // This file is the whole-toolbar view (root = "toolbar"); the default, a folder per
  // workspace, is browser_vimma_bookmarks_workspaces.ts.
  setRoot("toolbar");
  await seed();
});

add_task(async function toggles_in_the_side_panels_slot_one_panel_at_a_time() {
  await openPage("toggle");
  Assert.ok(!isOpen(), "closed at start");
  await openPanel();
  Assert.equal(VimmaHost.status(window).mode, "panel", "panel mode");
  Assert.ok(shownPanel().contains(document.activeElement), "focus is in the panel");
  Assert.lessOrEqual(
    shownPanel().getBoundingClientRect().right,
    (document.getElementById("tabbrowser-tabbox") as Element).getBoundingClientRect().left,
    "on the left, the pages to its right",
  );
  Assert.deepEqual(
    titles(),
    ["work", "Bookmarklet", "<img src=x onerror=alert(1)>", "Bar"],
    "only the Bookmarks Toolbar's contents, at the top",
  );
  Assert.deepEqual(
    rows().map((r) => r.dataset.guid),
    (await toolbarTree()).children.map((c) => c.guid),
    "the first rows are the toolbar's own children, in order",
  );
  Assert.ok(
    rows().every(
      (r) => ![toolbarGuid, menuGuid, unfiledGuid].includes(r.dataset.guid) && r.dataset.guid,
    ),
    "no row is the toolbar folder itself, nor the menu or other",
  );
  Assert.ok(
    !titles().some((t) =>
      ["toolbar", "menu", "other", "mobile", "In the menu", "In other"].includes(t),
    ),
    "no wrapper folders, nothing from the menu or Other Bookmarks",
  );
  Assert.ok(
    rows().every(
      (r) =>
        r.getAttribute("aria-level") === "1" &&
        getComputedStyle(r).getPropertyValue("--vimma-depth").trim() === "0",
    ),
    "every top row at depth 0, aria-level 1",
  );
  Assert.equal(header(), "Bookmarks Toolbar", "the header names the toolbar");
  Assert.equal(shownPanel().querySelector("img"), null, "a title is text, never HTML");
  prefix("B", { shiftKey: true });
  await waitUntil(() => !isOpen(), "ctrl+b shift+b closes it");
  await focusPage();
  prefix("B", { shiftKey: true });
  await waitUntil(isOpen, "ctrl+b shift+b opens it");
  prefix("b");
  await waitUntil(() => sideOpen() && !isOpen(), "ctrl+b b swaps to the side panel");
  prefix("B", { shiftKey: true });
  await waitUntil(() => isOpen() && !sideOpen(), "and ctrl+b shift+b back");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes it");
  await waitUntil(
    () => document.activeElement === gBrowser.selectedBrowser,
    "focus is on the page",
  );
  await runCommandLine("bookmarks");
  await waitUntil(isOpen, ":bookmarks opens it");
  await closePanel();
  BrowserTestUtils.removeTab(gBrowser.selectedTab);
});

// #2758: the footer names what each key does, and in a narrow panel it wraps between those
// parts, never between a key and its word. "Narrow" is measured from the parts themselves: a
// width in rem or pixels holds a different number of characters with each platform's font and
// root font size (the chrome's rem is the system message-box font's size), and a part wider than
// the panel has to break inside, whatever the footer does.
add_task(async function the_footer_wraps_between_named_keys() {
  await openPage("footer");
  await openPanel();
  const panel = shownPanel();
  const footer = panel.querySelector(".vimma-panel-hint") as HTMLElement;
  Assert.stringContains(footer.textContent, "a add page · A add folder", "each key has its word");
  const parts = [...footer.children] as HTMLElement[];
  Assert.equal(parts.length, footer.textContent.split(" · ").length, "a box per named key");
  // A wider font too (letter spacing), as another platform's may be.
  for (const spacing of ["", "0.15em"]) {
    footer.style.letterSpacing = spacing;
    // Each part on one line, unwrapped: its own width and the height of one line.
    footer.style.whiteSpace = "nowrap";
    const one = parts.map((p) => p.getBoundingClientRect());
    footer.style.whiteSpace = "";
    const widest = Math.max(...one.map((r) => r.width));
    const line = Math.min(...one.map((r) => r.height));
    // A quarter wider than the widest part: every part fits on a line, and the footer wraps.
    const style = getComputedStyle(footer);
    const room =
      footer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    panel.style.width = `${panel.getBoundingClientRect().width - room + widest * 1.25}px`;
    Assert.ok(
      parts.every((p, i) => p.getBoundingClientRect().height === one[i].height),
      `no part breaks inside: each key stays on the line of its word (spacing "${spacing}")`,
    );
    Assert.greater(
      footer.getBoundingClientRect().height,
      line * 3,
      `the footer wraps (spacing "${spacing}")`,
    );
    panel.style.width = "";
  }
  footer.style.letterSpacing = "";
  await closePanel();
  BrowserTestUtils.removeTab(gBrowser.selectedTab);
});

// docs/specs/key-handling-batch.md § 4: x is the tabs panel's; here it does nothing (d deletes).
add_task(async function x_does_nothing_in_the_bookmarks_panel() {
  const tab = await openPage("x-bookmarks");
  const tabs = gBrowser.tabs.length;
  await openPanel();
  const before = titles();
  EventUtils.synthesizeKey("x");
  EventUtils.synthesizeKey("j");
  await waitUntil(() => selectedAt() === 1, "the key after x still moves");
  Assert.ok(isOpen(), "the bookmarks panel stays open");
  Assert.ok(tab.isConnected, "no tab closed");
  Assert.equal(gBrowser.tabs.length, tabs, "the tabs are as they were");
  Assert.deepEqual(titles(), before, "no bookmark changed");
  Assert.ok(!promptOpen(), "and nothing asks y/N");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
});

// The arrow keys move as j and k do, as in the PDF outline; in the filter they stay the text's.
add_task(async function down_and_up_move_and_stay_the_filters_in_the_filter() {
  const tab = await openPage("arrows");
  await openPanel();
  const start = selectedAt();
  EventUtils.synthesizeKey("KEY_ArrowDown");
  await waitUntil(() => selectedAt() === start + 1, "down moves to the next row");
  EventUtils.synthesizeKey("KEY_ArrowDown");
  await waitUntil(() => selectedAt() === start + 2, "and again");
  EventUtils.synthesizeKey("KEY_ArrowUp");
  await waitUntil(() => selectedAt() === start + 1, "up moves back");
  EventUtils.synthesizeKey("/");
  await waitUntil(() => document.activeElement === filterInput(), "/ focuses the filter");
  EventUtils.sendString("mdn");
  await waitUntil(() => titles().length === 1 && titles()[0] === "MDN", "one match");
  const input = filterInput() as HTMLInputElement;
  EventUtils.synthesizeKey("KEY_ArrowLeft");
  await waitUntil(() => input.selectionStart === 2, "left moves the text cursor");
  EventUtils.synthesizeKey("KEY_ArrowUp");
  await waitUntil(() => input.selectionStart === 0, "up goes to the start of the text");
  EventUtils.synthesizeKey("KEY_ArrowDown");
  await waitUntil(() => input.selectionStart === 3, "down to its end");
  Assert.equal(document.activeElement, input, "the filter keeps the keys");
  Assert.equal(input.value, "mdn", "and its text");
  Assert.deepEqual(titles(), ["MDN"], "and the match");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
});

add_task(async function quick_add_files_under_typed_folders_with_completion() {
  const url = `${PAGE}?Quick`;
  const tab = await openPage("Quick");
  prefix("a");
  await waitUntil(promptOpen, "ctrl+b a opens the prompt");
  Assert.equal(promptInput().value, "Quick", "prefilled with the page title");
  Assert.equal(promptInput().selectionStart, 0, "the caret at the start, to type folders");
  EventUtils.sendString("work/do");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(promptInput().value, "work/docs/Quick", "Tab completes the folder name");
  EventUtils.sendString("new/deeper/");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !promptOpen(), "Enter saves");
  await waitUntil(async () => !!(await placeOf(url)), "bookmarked");
  const bm = await placed(url);
  Assert.deepEqual(
    bm.folders,
    ["toolbar", "work", "docs", "new", "deeper"],
    "missing folders made, under the toolbar",
  );
  Assert.equal(bm.title, "Quick", "titled as typed");

  await focusPage();
  prefix("a");
  await waitUntil(promptOpen, "again");
  await waitUntil(
    () => shownNoticeText().includes("already bookmarked: work/docs/new/deeper/Quick"),
    "it says the page is bookmarked, where",
  );
  Assert.stringContains(promptLabel(), "move/rename", "and offers to move or rename it");
  Assert.equal(promptInput().value, "work/docs/new/deeper/Quick", "from where it is");
  answer("misc/Renamed");
  await waitUntil(async () => (await placeOf(url))?.title === "Renamed", "renamed");
  Assert.deepEqual((await placed(url)).folders, ["toolbar", "misc"], "and moved to toolbar/misc");
  const all: Omit<FetchedBookmark, "path">[] = [];
  await PlacesUtils.bookmarks.fetch({ url }, (b: Omit<FetchedBookmark, "path">) => all.push(b));
  Assert.equal(all.length, 1, "no duplicate");

  await focusPage();
  prefix("a");
  await waitUntil(promptOpen, "once more");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !promptOpen(), "Esc cancels");
  Assert.equal((await placed(url)).title, "Renamed", "nothing changed");

  // :bookmark with a path skips the prompt; the path is from the toolbar.
  const other = await openPage("Cmd");
  await runCommandLine("bookmark work/docs/Cmd page");
  await waitUntil(async () => !!(await placeOf(`${PAGE}?Cmd`)), ":bookmark path adds at once");
  Assert.deepEqual(
    (await placed(`${PAGE}?Cmd`)).folders,
    ["toolbar", "work", "docs"],
    "in toolbar/work/docs",
  );

  // A page bookmarked in the menu is outside the toolbar: offered at the top, by its title.
  const menuPage = await openPage("menu");
  prefix("a");
  await waitUntil(promptOpen, "ctrl+b a on a menu bookmark");
  await waitForNotice("already bookmarked outside the bookmarks toolbar: In the menu");
  Assert.equal(promptInput().value, "In the menu", "the prompt offers its title, at the top");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(async () => (await placeOf(MENU))?.parentGuid === toolbarGuid, "moved in");
  BrowserTestUtils.removeTab(menuPage);
  BrowserTestUtils.removeTab(other);
  BrowserTestUtils.removeTab(tab);
  await seed();
});

add_task(async function a_path_starting_with_an_escaped_at_files_under_a_folder_named_with_at() {
  // Tab completion writes a top folder named `@at` as `\@at`, so `@` is not read as a workspace.
  const url = `${PAGE}?At`;
  const tab = await openPage("At");
  await runCommandLine("bookmark \\@at/At page");
  await waitUntil(async () => !!(await placeOf(url)), ":bookmark adds at once");
  Assert.deepEqual((await placed(url)).folders, ["toolbar", "@at"], "in toolbar/@at");
  BrowserTestUtils.removeTab(tab);
  await seed();
});

add_task(async function h_l_enter_fold_and_open_in_this_tab() {
  const tab = await openPage("fold");
  await openPanel();
  await highlight("work");
  EventUtils.synthesizeKey("l");
  await waitUntil(() => titles().includes("Jira"), "l opens the folder");
  EventUtils.synthesizeKey("l");
  await waitUntil(() => title(selected()) === "docs", "l again goes to its first item");
  EventUtils.synthesizeKey("l");
  await waitUntil(() => titles().includes("MDN"), "and opens docs");
  EventUtils.synthesizeKey("h");
  await waitUntil(() => !titles().includes("MDN"), "h closes docs");
  EventUtils.synthesizeKey("h");
  await waitUntil(
    () => title(selected()) === "work" && !titles().includes("docs"),
    "h goes up, closes",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => titles().includes("Jira"), "Enter on a folder opens it");
  await highlight("Jira");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "Enter on a bookmark closes the panel");
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, JIRA);
  Assert.equal(gBrowser.selectedTab, tab, "in this tab");
  Assert.equal(tab.userContextId, main().userContextId, "in the workspace's container");
  await openPanel();
  Assert.ok(titles().includes("Jira"), "expanded folders stay expanded");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
});

// docs/specs/side-panel-counts.md: counts, gg and G over the rows shown, 2h up two levels, and
// relative numbers as an option.
add_task(async function counts_gg_G_and_relative_numbers_in_the_tree() {
  const tab = await openPage("counts");
  await openPanel();
  const at = () => selectedAt();
  const number = (row: Element) => row.querySelector(".vimma-panel-number")?.textContent ?? null;
  Assert.equal(number(rows()[0]), null, "no numbers by default");
  await highlight("work");
  EventUtils.synthesizeKey("l");
  EventUtils.synthesizeKey("l");
  EventUtils.synthesizeKey("l");
  await waitUntil(() => titles().includes("MDN"), "work and docs are open");
  await highlight("MDN");
  EventUtils.synthesizeKey("2");
  EventUtils.synthesizeKey("h");
  await waitUntil(() => title(selected()) === "work", "2h goes up two folder levels");
  Assert.ok(!titles().includes("docs"), "closing each");
  EventUtils.synthesizeKey("G", { shiftKey: true });
  Assert.equal(at(), rows().length - 1, "G goes to the last row");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  Assert.equal(at(), 0, "gg goes to the first row");
  EventUtils.synthesizeKey("3");
  EventUtils.synthesizeKey("j");
  Assert.equal(at(), 3, "3j moves down three rows");
  EventUtils.synthesizeKey("2");
  EventUtils.synthesizeKey("k");
  Assert.equal(at(), 1, "2k moves up two");
  await closePanel();
  PanelNumbers.set("relative");
  await openPanel();
  await highlight("Bookmarklet");
  Assert.deepEqual(
    rows().slice(0, 3).map(number),
    ["1", "0", "1"],
    "relative: each row's distance from the highlight",
  );
  EventUtils.synthesizeKey("j");
  await waitUntil(() => number(rows()[0]) === "2", "the numbers follow the highlight");
  PanelNumbers.set("absolute");
  await highlight("work");
  EventUtils.synthesizeKey("l");
  await waitUntil(() => titles().includes("Jira"), "work is open again for the tasks after this");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
});

add_task(async function t_opens_a_background_tab_in_the_workspaces_container() {
  const tab = await openPage("t");
  const count = gBrowser.tabs.length;
  await openPanel();
  await highlight("Jira");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, JIRA, true);
  EventUtils.synthesizeKey("t");
  const fresh = await opened;
  Assert.equal(gBrowser.tabs.length, count + 1, "one new tab");
  Assert.equal(gBrowser.selectedTab, tab, "in the background");
  Assert.ok(isOpen(), "the panel stays open for more");
  Assert.ok(main().userContextId > 0, "main has a container");
  Assert.equal(fresh.userContextId, main().userContextId, "the tab is in main's container");
  await closePanel();
  BrowserTestUtils.removeTab(fresh);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function javascript_and_data_bookmarks_refuse_with_a_notice() {
  const tab = await openPage("js");
  await openPanel();
  await highlight("Bookmarklet");
  for (const key of ["KEY_Enter", "l", "t", "s"]) {
    vimmaStateOf(window).notice.hide();
    EventUtils.synthesizeKey(key);
    await waitUntil(
      () => shownNoticeText().startsWith("javascript: bookmarks don't open"),
      `${key} refuses`,
    );
  }
  Assert.ok(isOpen(), "the panel stays open");
  Assert.equal(tab.linkedBrowser.currentURI.spec, `${PAGE}?js`, "the page did not change");
  Assert.equal(tab.linkedBrowser.contentTitle, "js", "and no script ran");
  Assert.equal(paneCount(), 1, "no split");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
});

add_task(async function s_and_S_open_in_splits_up_to_the_pane_max() {
  view().max = 4;
  const tab = await openPage("split");
  await openPanel();
  await highlight("Jira");
  EventUtils.synthesizeKey("s");
  await waitUntil(() => paneCount() === 2, "s splits right");
  await waitUntil(() => gBrowser.selectedBrowser.currentURI.spec === JIRA, "the new pane loads it");
  Assert.notEqual(gBrowser.selectedTab, tab, "in a new tab");
  Assert.ok(!isOpen(), "the panel closes");
  await openPanel();
  await highlight("Jira");
  EventUtils.synthesizeKey("S", { shiftKey: true });
  await waitUntil(() => paneCount() === 3, "S splits below");
  await openPanel();
  await highlight("Jira");
  EventUtils.synthesizeKey("s");
  await waitUntil(() => paneCount() === 4, "four panes");
  await openPanel();
  await highlight("Jira");
  const tabs = gBrowser.tabs.length;
  EventUtils.synthesizeKey("s");
  await waitForNotice("Split right: at most 4 panes");
  Assert.equal(paneCount(), 4, "still four");
  Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
  await closePanel();
  while (view().panes) view().close();
  view().max = PANES_MAX_DEFAULT;
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
});

add_task(async function a_A_r_m_d_y_edit_like_neo_tree() {
  const url = `${PAGE}?Here`;
  const tab = await openPage("Here");
  await openPanel();
  await highlight("work");

  // a: the page, here, with folders.
  EventUtils.synthesizeKey("a");
  await waitUntil(promptOpen, "a asks");
  Assert.stringContains(promptLabel(), "work/", "in the highlighted folder");
  Assert.equal(promptInput().value, "Here", "prefilled with the page title");
  EventUtils.sendString("sub/");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(async () => !!(await placeOf(url)), "added");
  Assert.deepEqual((await placed(url)).folders, ["toolbar", "work", "sub"], "under work/sub");
  await waitUntil(
    () => shownPanel().contains(document.activeElement),
    "focus is back in the panel",
  );
  Assert.equal(VimmaHost.status(window).mode, "panel", "in panel mode");

  // a with a trailing slash: folders only (neo-tree).
  EventUtils.synthesizeKey("a");
  await waitUntil(promptOpen, "a again");
  answer("only/folders/");
  await waitUntil(async () => {
    // The toolbar's first child is the seeded folder work; without children, `.some` throws.
    const work = (await toolbarTree()).children[0] as BookmarkFolder;
    const kids = work.children;
    return kids.some((c) => c.title === "only" && c.children?.[0]?.title === "folders");
  }, "a trailing slash makes folders");
  let count = 0;
  await PlacesUtils.bookmarks.fetch({ url }, () => count++);
  Assert.equal(count, 1, "and no bookmark");

  // A: a folder.
  EventUtils.synthesizeKey("A", { shiftKey: true });
  await waitUntil(promptOpen, "A asks for a folder");
  answer("Archive");
  await waitUntil(() => titles().includes("Archive"), "the folder shows up (live)");

  // r: rename.
  await highlight("Jira");
  EventUtils.synthesizeKey("r");
  await waitUntil(promptOpen, "r asks");
  Assert.equal(promptInput().value, "Jira", "prefilled with the title");
  answer("Jira 2");
  await waitUntil(() => titles().includes("Jira 2"), "renamed");
  Assert.equal((await placed(JIRA)).title, "Jira 2", "in Places");

  // m: move, with completion.
  await highlight("Jira 2");
  EventUtils.synthesizeKey("m");
  await waitUntil(promptOpen, "m asks");
  Assert.equal(promptInput().value, "work/", "from its folder");
  EventUtils.synthesizeKey("a", { accelKey: true });
  EventUtils.sendString("work/on");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(promptInput().value, "work/only/", "Tab completes a toolbar folder");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    async () => (await placed(JIRA)).folders.join("/") === "toolbar/work/only",
    "moved to work/only",
  );
  EventUtils.synthesizeKey("m");
  await waitUntil(promptOpen, "m on the toolbar's top");
  EventUtils.synthesizeKey("a", { accelKey: true });
  EventUtils.sendString("too");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(promptInput().value, "too", "no toolbar alias to complete within the toolbar");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !promptOpen(), "Esc");

  // y: copy the URL.
  await highlight("Bar");
  await SimpleTest.promiseClipboardChange(`${PAGE}?bar`, () => EventUtils.synthesizeKey("y"));

  // d: delete after y/N; N keeps it.
  EventUtils.synthesizeKey("d");
  await waitUntil(promptOpen, "d asks");
  Assert.stringContains(promptLabel(), "y/N", "a y/N question");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => !promptOpen(), "n answers no");
  Assert.ok(await placeOf(`${PAGE}?bar`), "kept");
  EventUtils.synthesizeKey("d");
  await waitUntil(promptOpen, "d asks again");
  EventUtils.synthesizeKey("y");
  await waitUntil(async () => !(await placeOf(`${PAGE}?bar`)), "y deletes it");
  await waitUntil(() => !titles().includes("Bar"), "and the row goes");

  await closePanel();
  BrowserTestUtils.removeTab(tab);
  await seed();
});

add_task(async function slash_filters_fuzzily_and_esc_clears_then_closes() {
  const tab = await openPage("filter");
  await openPanel();
  EventUtils.synthesizeKey("/");
  await waitUntil(
    () => filterInput() && document.activeElement === filterInput(),
    "/ focuses the filter",
  );
  EventUtils.sendString("mdn");
  await waitUntil(
    () => titles().length === 1 && titles()[0] === "MDN",
    "fuzzy over every bookmark",
  );
  Assert.equal(
    // The filtered row has its folder path; a missing one throws, as before.
    (rows()[0].querySelector(".vimma-panel-host") as Element).textContent,
    "work/docs",
    "with its folder path",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    () => shownPanel().contains(document.activeElement) && document.activeElement !== filterInput(),
    "Enter returns the keys to the list",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => titles().includes("work"), "Esc clears the filter");
  Assert.ok(isOpen(), "and keeps the panel open");
  EventUtils.synthesizeKey("/");
  await waitUntil(() => document.activeElement === filterInput(), "/ again");
  EventUtils.sendString("jira");
  await waitUntil(() => titles()[0] === "Jira", "Jira");
  EventUtils.synthesizeKey("KEY_Enter");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "Enter opens the match");
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, JIRA);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function places_changes_show_live_and_the_observer_goes_on_close() {
  const tab = await openPage("live");
  await openPanel();
  const state = VimmaHost._state(window) as HostState;
  Assert.ok(state.bookmarks.observing, "listening while open");
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, title: "Menu only", url: MENU });
  const added = await PlacesUtils.bookmarks.insert({
    parentGuid: toolbarGuid,
    title: "From the Library",
    url: `${PAGE}?library`,
  });
  await waitUntil(() => titles().includes("From the Library"), "an insert elsewhere shows up");
  Assert.ok(!titles().includes("Menu only"), "one outside the toolbar does not");
  // work/docs, the seeded folders; a missing one throws, as before.
  const docs = ((await toolbarTree()).children[0] as BookmarkFolder).children[0];
  await PlacesUtils.bookmarks.update({ guid: added.guid, parentGuid: docs.guid, index: 0 });
  await waitUntil(() => !titles().includes("From the Library"), "a move within the toolbar shows");
  await PlacesUtils.bookmarks.update({
    guid: added.guid,
    parentGuid: toolbarGuid,
    index: PlacesUtils.bookmarks.DEFAULT_INDEX,
  });
  await waitUntil(() => titles().includes("From the Library"), "and back to the top");
  await PlacesUtils.bookmarks.update({ guid: added.guid, title: "Renamed elsewhere" });
  await waitUntil(() => titles().includes("Renamed elsewhere"), "a rename too");
  await PlacesUtils.bookmarks.remove(added.guid);
  await waitUntil(() => !titles().includes("Renamed elsewhere"), "and a removal");
  await closePanel();
  Assert.ok(!state.bookmarks.observing, "the observer is removed on close");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_private_windows_load_leaves_no_history() {
  const url = `${PAGE}?private`;
  await PlacesUtils.bookmarks.insert({ parentGuid: toolbarGuid, title: "Private", url });
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const browser = win.gBrowser.selectedBrowser;
  BrowserTestUtils.startLoadingURIString(browser, `${PAGE}?start`);
  await BrowserTestUtils.browserLoaded(browser);
  await SimpleTest.promiseFocus(win);
  await SimpleTest.promiseFocus(browser);
  prefix("B", { shiftKey: true }, win);
  await waitUntil(
    () => isOpen(win) && titles(win).includes("Private"),
    "the panel in the private window",
  );
  const target = titles(win).indexOf("Private");
  for (let i = selectedAt(win); i < target; i++) {
    EventUtils.synthesizeKey("j", {}, win);
  }
  await waitUntil(() => title(selected(win)) === "Private", "highlighted");
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
  await BrowserTestUtils.browserLoaded(browser, false, url);
  Assert.ok(!isOpen(win), "closed");
  Assert.ok(!(await PlacesUtils.history.hasVisits(url)), "no history entry");
  Assert.ok(!isOpen(), "the main window's panel never opened");
  await BrowserTestUtils.closeWindow(win);
  await SimpleTest.promiseFocus(window);
  await seed();
});

add_task(async function two_thousand_bookmarks_stay_fast() {
  const children = Array.from({ length: 2000 }, (_, i) => ({
    title: `item ${i}`,
    url: `${PAGE}?item${i}`,
  }));
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [{ title: "big", type: PlacesUtils.bookmarks.TYPE_FOLDER, children }],
  });
  const tab = await openPage("perf");
  let t0 = performance.now();
  await openPanel();
  const openMs = performance.now() - t0;
  await highlight("big");
  t0 = performance.now();
  EventUtils.synthesizeKey("l");
  await waitUntil(() => titles().includes("item 0"), "the folder opens");
  const expandMs = performance.now() - t0;
  Assert.lessOrEqual(rows().length, RENDER_CAP, `at most ${RENDER_CAP} rows in the DOM`);
  Assert.ok(shownPanel().textContent.includes("more"), "with a 'more' marker for the rest");
  t0 = performance.now();
  for (let i = 0; i < 150; i++) EventUtils.synthesizeKey("j");
  await waitUntil(() => title(selected()) === "item 149", "j walks past the rendered window");
  const moveMs = performance.now() - t0;
  Assert.lessOrEqual(rows().length, RENDER_CAP, "still capped");
  EventUtils.synthesizeKey("/");
  await waitUntil(() => document.activeElement === filterInput(), "filter");
  t0 = performance.now();
  EventUtils.sendString("item 1999");
  await waitUntil(() => titles()[0] === "item 1999", "the best match first");
  const filterMs = performance.now() - t0;
  info(
    `open ${openMs | 0} ms, expand ${expandMs | 0} ms, 150×j ${moveMs | 0} ms, filter ${filterMs | 0} ms`,
  );
  // Generous for a busy 2-CPU runner; the DOM cap above is the real guard.
  Assert.less(expandMs, 2000, "expanding 2,000 items is quick");
  Assert.less(moveMs, 3000, "moving through them is quick");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
  await seed();
});

// `[bookmarks] root = "all"`: the tree as it was before the toolbar default, from the Menu, with
// toolbar and other as its first folders, the root aliases and root folders that refuse.
add_task(async function root_all_shows_the_whole_tree_from_the_menu() {
  const tab = await openPage("all");
  setRoot("all");
  await openPanel();
  Assert.deepEqual(
    titles(),
    ["toolbar", "other", "In the menu"],
    "rooted at the Menu, toolbar and other first",
  );
  Assert.equal(header(), "Bookmarks", "the header says Bookmarks");
  await highlight("toolbar");
  EventUtils.synthesizeKey("l");
  await waitUntil(() => titles().includes("work"), "the toolbar opens as a folder");
  await highlight("toolbar");
  EventUtils.synthesizeKey("d");
  await waitForNotice("toolbar is a root folder: it can't be changed");
  Assert.ok(!promptOpen(), "no question");
  await closePanel();

  await focusPage();
  await runCommandLine("bookmark other/All page");
  await waitUntil(async () => !!(await placeOf(`${PAGE}?all`)), ":bookmark with the other alias");
  Assert.equal((await placed(`${PAGE}?all`)).parentGuid, unfiledGuid, "in Other Bookmarks");

  // Switching back while open re-reads at the toolbar.
  await openPanel();
  setRoot("toolbar");
  await waitUntil(() => titles()[0] === "work", "back to the toolbar's contents");
  Assert.ok(!titles().includes("toolbar"), "no toolbar row");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
  await seed();
});

add_task(async function an_empty_toolbar_says_what_the_panel_shows() {
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, title: "In the menu", url: MENU });
  const tab = await openPage("Empty");
  await focusPage();
  prefix("B", { shiftKey: true });
  await waitUntil(() => isOpen() && emptyState(), "the empty state shows");
  Assert.equal(rows().length, 0, "no rows");
  // The wait above saw it.
  const text = (emptyState() as Element).textContent;
  Assert.stringContains(text, "This panel shows the Bookmarks Toolbar", "says what it shows");
  Assert.stringContains(text, "Press a to add the current page", "how to add");
  Assert.stringContains(text, 'root = "all"', "how to list every bookmark");
  Assert.stringContains(text, "[bookmarks]", "and where");
  Assert.equal(
    (emptyState() as Element).querySelector("kbd")?.textContent,
    "a",
    "the key stands out",
  );

  EventUtils.synthesizeKey("a");
  await waitUntil(promptOpen, "a asks");
  Assert.stringContains(promptLabel(), "bookmarks toolbar/", "to add at the toolbar's top");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    async () => (await placeOf(`${PAGE}?Empty`))?.parentGuid === toolbarGuid,
    "added",
  );
  await waitUntil(() => !emptyState() && titles().includes("Empty"), "the panel lists it, live");
  await PlacesUtils.bookmarks.eraseEverything();
  await waitUntil(emptyState, "emptied elsewhere, the empty state is back");

  setRoot("all");
  await waitUntil(() => !emptyState() && titles()[0] === "toolbar", "root all: no empty state");
  setRoot("toolbar");
  await waitUntil(emptyState, "and back");
  await closePanel();
  BrowserTestUtils.removeTab(tab);
  await seed();
});

// #1481, as the side panel: a new tab from the panel focuses its URL bar, which then gets the
// keys; the panel closes rather than keep `panel` mode.
add_task(async function a_new_tab_from_the_panel_types_in_its_url_bar() {
  await openPanel();
  const n = gBrowser.tabs.length;
  EventUtils.synthesizeKey("t", { ctrlKey: true });
  await waitUntil(() => gBrowser.tabs.length === n + 1, "a new tab opens");
  await waitUntil(() => gURLBar.focused, "its URL bar has focus");
  EventUtils.sendString("moz");
  Assert.equal(gURLBar.value, "moz", "the URL bar has what was typed");
  Assert.equal(VimmaHost.status(window).mode, "insert", "the window types, not panel mode");
  Assert.ok(!isOpen(), "the panel has closed");
  Assert.ok(!promptOpen(), "no prompt opened");
  gURLBar.handleRevert();
  BrowserTestUtils.removeTab(gBrowser.selectedTab);
});

// #2459, as the side panel: the user's click into the page closes the bookmarks panel, so what
// they type goes to the field they clicked; a tab switch and the page's own focus keep it open.
add_task(async function a_click_into_the_page_closes_the_panel() {
  const other = await openPage("other");
  const tab = await openPage("field");
  const browser = tab.linkedBrowser;
  const at = await SpecialPowers.spawn(browser, [], () => {
    const field = content.document.createElement("input");
    field.id = "vimma-test-field";
    content.document.body.prepend(field);
    const b = field.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
  await openPanel();
  gBrowser.selectedTab = other;
  await waitUntil(() => shownPanel().contains(document.activeElement), "focus back in the panel");
  gBrowser.selectedTab = tab;
  await waitUntil(() => shownPanel().contains(document.activeElement), "and again");
  await SpecialPowers.spawn(browser, [], () => {
    (content.document.getElementById("vimma-test-field") as HTMLInputElement).focus();
  });
  Assert.ok(isOpen(), "tab switches and the page's own focus keep the panel open");

  const n = await PlacesUtils.bookmarks.fetch({ parentGuid: toolbarGuid, index: 0 });
  EventUtils.synthesizeMouse(browser, at.x, at.y, {}, window);
  await waitUntil(() => !isOpen(), "the click closes the panel");
  await waitUntil(() => VimmaHost.status(window).mode === "insert", "the field types");
  EventUtils.sendString("ajk");
  await waitUntil(
    async () =>
      (await SpecialPowers.spawn(
        browser,
        [],
        () => (content.document.getElementById("vimma-test-field") as HTMLInputElement).value,
      )) === "ajk",
    "the field has the keys",
  );
  Assert.ok(!promptOpen(), "a opened no add prompt");
  Assert.deepEqual(
    await PlacesUtils.bookmarks.fetch({ parentGuid: toolbarGuid, index: 0 }),
    n,
    "the toolbar is as it was",
  );
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(other);
});
