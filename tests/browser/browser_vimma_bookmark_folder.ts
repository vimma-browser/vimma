/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmark-folder-open.md, deliveries 1 to 3. `:bookmarkfolder <path>` opens
// the bookmark picker over one folder's bookmarks and its subfolders', named exactly as quick add
// names it; without a path, the current workspace's folder. Enter opens the selected bookmark in
// this tab, as `:bookmarkopen`'s picker does. `ctrl+space` and `ctrl+a` mark rows, and Enter with
// marks opens them as tabs after the current tab; `:bookmarkfoldertabs <path>` opens a whole
// folder so. `ctrl+o` and a target after the path open a set in another workspace, or in a new
// one named after the folder, and switch there.

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil, runCommandLine, shownNoticeText, waitForNotice, shownPromptText -- head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_bookmarklet_page.html`;
const { toolbarGuid, unfiledGuid, TYPE_FOLDER: FOLDER } = PlacesUtils.bookmarks;
const PICKER = "vimma-bookmark-picker";

const picker = () => document.getElementById(PICKER) as HTMLDialogElement | null;
const pickerOpen = () => !!picker()?.open;
const pickerRows = () => [
  ...((picker()?.querySelectorAll(".vimma-picker-row") ?? []) as NodeListOf<HTMLElement> | never[]),
];
const rowTitle = (row: Element | null | undefined) =>
  row?.querySelector(".vimma-picker-title")?.textContent ?? "";
const selectedRow = () => picker()?.querySelector(".vimma-picker-row[aria-selected=true]");
const heading = () => picker()?.querySelector("h1")?.textContent ?? "";

/** The window's workspaces: this window has them built. */
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const activeName = () => {
  const { model } = ww();
  return model.workspaces.find((w) => w.id === model.active)?.name ?? "";
};

/** The fixture page in a new foreground tab, focused in normal mode. */
async function openPage(url = PAGE) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  return tab;
}

async function closePicker() {
  if (!pickerOpen()) return;
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !pickerOpen(), "Esc closes the picker");
}

add_task(async function setup() {
  await (WindowWorkspaces.get(window) as WindowWorkspacesImpl).ready;
  VimmaHost.configure({ bookmarksRoot: "workspace" });
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [
      {
        title: activeName(),
        type: FOLDER,
        children: [
          { title: "Top page", url: `${PAGE}?top` },
          {
            title: "reading",
            type: FOLDER,
            children: [
              { title: "Article one", url: `${PAGE}?one` },
              {
                title: "deep",
                type: FOLDER,
                children: [{ title: "Deep dive", url: `${PAGE}?deep` }],
              },
              { title: "Article three", url: `${PAGE}?three` },
            ],
          },
          { title: "empty", type: FOLDER },
          {
            title: "set",
            type: FOLDER,
            children: [
              { title: "Set one", url: `${PAGE}?set1` },
              // A bookmarklet that would retitle the page it ran in.
              { title: "Set script", url: "javascript:document.title='ran'" },
              { title: "Set two", url: `${PAGE}?set2` },
              { title: "Set data", url: "data:text/html,set" },
              { title: "Set three", url: `${PAGE}?set3` },
            ],
          },
          {
            title: "late",
            type: FOLDER,
            children: [
              // Its page commits after 3 s: the tab shows about:blank until then.
              { title: "Late one", url: `${DIR}file_vimma_agent_slow.sjs?late=3000` },
              { title: "Late two", url: `${PAGE}?late2` },
            ],
          },
        ],
      },
      { title: "Toolbar page", url: `${PAGE}?toolbar` },
    ],
  });
  // A bookmark elsewhere whose title would match "reading" fuzzily.
  await PlacesUtils.bookmarks.insertTree({
    guid: unfiledGuid,
    children: [{ title: "reading list tips", url: `${PAGE}?elsewhere` }],
  });
  registerCleanupFunction(async () => {
    await closePicker();
    await PlacesUtils.bookmarks.eraseEverything();
    await PlacesUtils.history.clear();
  });
});

// Behaviours 1 and 2: the folder's bookmarks and its subfolders', in tree order, and nothing
// else; without a path, the current workspace's whole folder.
add_task(async function the_view_lists_one_folder_only() {
  const tab = await openPage();
  await runCommandLine("bookmarkfolder reading");
  await waitUntil(pickerOpen, "the folder view opens");
  Assert.equal(heading(), "Bookmarks: reading", "headed with the folder's name");
  Assert.equal(picker()?.getAttribute("aria-label"), "Bookmarks: reading", "and named so");
  Assert.deepEqual(
    pickerRows().map(rowTitle),
    ["Article one", "Deep dive", "Article three"],
    "the folder's bookmarks and its subfolder's, in tree order",
  );
  Assert.ok(
    pickerRows()[1]?.textContent?.includes("deep · example.com"),
    "a subfolder's bookmark says its subfolder and host",
  );
  EventUtils.sendString("deep");
  await waitUntil(() => pickerRows().length === 1, "typing narrows from the first key");
  Assert.equal(rowTitle(selectedRow()), "Deep dive");
  await closePicker();

  await runCommandLine("bookmarkfolder");
  await waitUntil(pickerOpen, "the view opens over the workspace's folder");
  Assert.equal(heading(), `Bookmarks: ${activeName()}`);
  Assert.deepEqual(pickerRows().map(rowTitle), [
    "Top page",
    "Article one",
    "Deep dive",
    "Article three",
    "Set one",
    "Set script",
    "Set two",
    "Set data",
    "Set three",
    "Late one",
    "Late two",
  ]);
  await closePicker();

  // `:bookmarkopen` keeps its own heading after the folder view.
  await runCommandLine("bookmarkopen");
  await waitUntil(pickerOpen, "the bookmark picker opens");
  Assert.equal(heading(), "Bookmarks", "the plain picker's heading");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 3: a path that names no folder, or an empty folder, opens nothing and says so.
add_task(async function an_unknown_folder_says_so() {
  const tab = await openPage();
  await runCommandLine("bookmarkfolder readin");
  await waitUntil(
    () => shownNoticeText() === 'bookmark folder: none at "readin"',
    "the notice names the path",
  );
  Assert.ok(!pickerOpen(), "no view for a near match");
  await runCommandLine("bookmarkfolder empty");
  await waitUntil(
    () => shownNoticeText() === 'bookmark folder: "empty" is empty',
    "an empty folder says so",
  );
  Assert.ok(!pickerOpen(), "no view for an empty folder");
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 4: Enter with no marks opens the selected bookmark in this tab.
add_task(async function enter_without_marks_opens_in_this_tab() {
  const tab = await openPage();
  const tabs = gBrowser.tabs.length;
  await runCommandLine("bookmarkfolder reading");
  await waitUntil(pickerOpen, "the folder view opens");
  EventUtils.synthesizeKey("n", { ctrlKey: true });
  await waitUntil(() => rowTitle(selectedRow()) === "Deep dive", "ctrl+n moves down");
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, `${PAGE}?deep`);
  EventUtils.synthesizeKey("KEY_Enter");
  await loaded;
  Assert.ok(!pickerOpen(), "Enter closes the view");
  Assert.equal(gBrowser.selectedTab, tab, "in this tab");
  Assert.equal(gBrowser.tabs.length, tabs, "no new tab");
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 1: Tab on the command line completes the folder paths.
add_task(async function tab_completes_folder_paths() {
  const tab = await openPage();
  EventUtils.synthesizeKey(":");
  const input = () => document.getElementById("vimma-cmdline-input") as HTMLInputElement | null;
  await waitUntil(() => !!input() && document.activeElement === input(), "the command line");
  EventUtils.sendString("bookmarkfolder rea");
  // The folders are read as the line opens.
  await waitUntil(() => {
    EventUtils.synthesizeKey("KEY_Tab");
    return input()?.value === "bookmarkfolder reading";
  }, "Tab completes the folder");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !VimmaHost._state(window)?.cmdline.isOpen, "the line closes");
  BrowserTestUtils.removeTab(tab);
});

/** The set's pages, by their query, as the fixture names them. */
const SET = [`${PAGE}?set1`, `${PAGE}?set2`, `${PAGE}?set3`];
const urlOf = (tab: MozTabbrowserTab | undefined) => tab?.linkedBrowser.currentURI.spec ?? "";
/** Waits for the selected tab of a set to show its page: it loads, the others do not. */
const loadedFirst = (tab: MozTabbrowserTab, url: string) =>
  waitUntil(() => urlOf(tab) === url && !tab.hasAttribute("busy"), `the first tab loads ${url}`);
/** The tabs after `tab`, `n` of them. */
const after = (tab: MozTabbrowserTab, n: number) => {
  const at = gBrowser.tabs.indexOf(tab);
  return gBrowser.tabs.slice(at + 1, at + 1 + n) as MozTabbrowserTab[];
};
const rowNamed = (title: string) => pickerRows().find((r) => rowTitle(r) === title);
/** Closes every tab but `keep`. */
const closeOthers = (keep: MozTabbrowserTab) => {
  for (const t of [...gBrowser.tabs]) if (t !== keep) BrowserTestUtils.removeTab(t);
};

// Behaviours 5, 8 and 12: marks in any order open in the tree's order, after the current tab,
// the first selected; the view closes.
add_task(async function marked_bookmarks_open_as_tabs_in_tree_order_after_the_current_tab() {
  const tab = await openPage();
  const later = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?later`);
  gBrowser.selectedTab = tab;
  await runCommandLine("bookmarkfolder reading");
  await waitUntil(pickerOpen, "the folder view opens");
  // Article three first, then Article one.
  EventUtils.synthesizeKey("KEY_ArrowDown");
  EventUtils.synthesizeKey("KEY_ArrowDown");
  EventUtils.synthesizeKey(" ", { ctrlKey: true });
  await waitUntil(() => picker()?.textContent?.includes("1 marked"), "the head counts one");
  Assert.equal(rowTitle(selectedRow()), "Article three", "ctrl+space stays on the last row");
  EventUtils.synthesizeKey("KEY_ArrowUp");
  EventUtils.synthesizeKey("KEY_ArrowUp");
  EventUtils.synthesizeKey(" ", { ctrlKey: true });
  await waitUntil(() => picker()?.textContent?.includes("2 marked"), "the head counts two");
  Assert.equal(rowTitle(selectedRow()), "Deep dive", "ctrl+space moves down");
  Assert.ok(rowNamed("Article one")?.textContent?.startsWith("●"), "a marked row shows ●");
  Assert.ok(!rowNamed("Deep dive")?.textContent?.startsWith("●"), "an unmarked row does not");
  const tabs = gBrowser.tabs.length;
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => gBrowser.tabs.length === tabs + 2, "two tabs open");
  Assert.ok(!pickerOpen(), "Enter closes the view");
  const opened = after(tab, 2);
  await loadedFirst(opened[0] as MozTabbrowserTab, `${PAGE}?one`);
  Assert.deepEqual(
    opened.map(urlOf),
    [`${PAGE}?one`, `${PAGE}?three`],
    "in the tree's order, right after the current tab",
  );
  Assert.equal(gBrowser.selectedTab, opened[0], "the first tab opened is selected");
  Assert.equal(after(opened[1] as MozTabbrowserTab, 1)[0], later, "before the tab after it");
  await waitForNotice(`opened 2 in "${activeName()}"`);
  closeOthers(tab);
});

// Behaviour 5: ctrl+a marks every row shown, then unmarks; a hidden mark stays counted.
add_task(async function ctrl_a_marks_all_shown_and_marks_survive_narrowing() {
  const tab = await openPage();
  await runCommandLine("bookmarkfolder reading");
  await waitUntil(pickerOpen, "the folder view opens");
  EventUtils.synthesizeKey("a", { ctrlKey: true });
  await waitUntil(() => picker()?.textContent?.includes("3 marked"), "ctrl+a marks all three");
  EventUtils.synthesizeKey("a", { ctrlKey: true });
  await waitUntil(() => !picker()?.textContent?.includes("marked"), "again unmarks them");
  EventUtils.synthesizeKey(" ", { ctrlKey: true });
  EventUtils.sendString("deep");
  await waitUntil(() => pickerRows().length === 1, "the query narrows to one row");
  Assert.ok(picker()?.textContent?.includes("1 marked"), "the hidden mark is still counted");
  EventUtils.synthesizeKey("a", { ctrlKey: true });
  await waitUntil(() => picker()?.textContent?.includes("2 marked"), "ctrl+a adds the shown row");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 7: a marked row is announced as checked, an unmarked one as not, once one is marked.
add_task(async function marks_are_announced_as_checked() {
  const tab = await openPage();
  await runCommandLine("bookmarkfolder reading");
  await waitUntil(pickerOpen, "the folder view opens");
  Assert.ok(!rowNamed("Article one")?.hasAttribute("aria-checked"), "no state before a mark");
  EventUtils.synthesizeKey(" ", { ctrlKey: true });
  await waitUntil(
    () => rowNamed("Article one")?.getAttribute("aria-checked") === "true",
    "the marked row is checked",
  );
  Assert.equal(rowNamed("Deep dive")?.getAttribute("aria-checked"), "false");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
});

// Decision 18: only the selected tab of a set loads; the rest open asleep with their titles, in
// the workspace's container, and load when first selected.
add_task(
  async function only_the_selected_tab_of_a_set_loads_and_the_rest_are_asleep_with_their_titles() {
    const tab = await openPage();
    await runCommandLine("bookmarkfoldertabs set");
    await waitForNotice(`opened 3 in "${activeName()}", 2 skipped`);
    const [first, second, third] = after(tab, 3) as [
      MozTabbrowserTab,
      MozTabbrowserTab,
      MozTabbrowserTab,
    ];
    Assert.equal(gBrowser.selectedTab, first, "the first is selected");
    await loadedFirst(first, SET[0] as string);
    Assert.deepEqual([first, second, third].map(urlOf), SET, "the set's pages, in order");
    Assert.ok(first.linkedPanel, "the selected tab has a browser");
    Assert.ok(!second.linkedPanel && !third.linkedPanel, "the others are asleep");
    Assert.equal(second.label, "Set two", "an asleep tab shows its bookmark's title");
    const container = tab.userContextId;
    Assert.ok(
      [first, second, third].every((t) => t.userContextId === container),
      "every tab is in the workspace's container",
    );
    Assert.ok(
      [first, second, third].every((t) => !t.hidden),
      "and in the workspace you are in",
    );
    gBrowser.selectedTab = third;
    await waitUntil(() => !!third.linkedPanel, "selecting an asleep tab gives it a browser");
    await waitUntil(() => urlOf(third) === SET[2] && !third.hasAttribute("busy"), "it loads");
    Assert.equal(third.userContextId, container, "in its container");
    closeOthers(tab);
  },
);

// Behaviour 13: a bookmarklet in a set is skipped and counted, and never runs.
add_task(async function a_bookmarklet_in_a_set_never_runs() {
  const tab = await openPage();
  const title = tab.linkedBrowser.contentTitle;
  await runCommandLine("bookmarkfolder set");
  await waitUntil(pickerOpen, "the folder view opens");
  EventUtils.synthesizeKey("a", { ctrlKey: true });
  await waitUntil(() => picker()?.textContent?.includes("5 marked"), "every row marked");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitForNotice(`opened 3 in "${activeName()}", 2 skipped`);
  for (const t of [tab, ...after(tab, 3)]) {
    Assert.notEqual(t.linkedBrowser.contentTitle, "ran", "no page ran the bookmarklet");
  }
  Assert.equal(tab.linkedBrowser.contentTitle, title, "the page you were on is as it was");
  Assert.ok(
    !gBrowser.tabs.some((t) => urlOf(t as MozTabbrowserTab).startsWith("data:")),
    "no data: tab",
  );
  closeOthers(tab);
});

// Behaviours 13 and 14: a bookmark already open in the workspace is not opened again.
add_task(async function a_set_opened_twice_opens_nothing_new() {
  const tab = await openPage();
  await runCommandLine("bookmarkfoldertabs set");
  await waitForNotice(`opened 3 in "${activeName()}", 2 skipped`);
  const tabs = gBrowser.tabs.length;
  gBrowser.selectedTab = tab;
  await runCommandLine("bookmarkfoldertabs set");
  await waitForNotice("nothing to open: 3 already open, 2 skipped");
  Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
  // One closed: only it opens again.
  BrowserTestUtils.removeTab(after(tab, 3)[1] as MozTabbrowserTab);
  await runCommandLine("bookmarkfoldertabs set");
  await waitForNotice(`opened 1 in "${activeName()}", 2 already open, 2 skipped`);
  await loadedFirst(after(tab, 1)[0] as MozTabbrowserTab, SET[1] as string);
  closeOthers(tab);
});

// Behaviour 13: a set pressed again while its first tab has not loaded yet opens nothing new:
// the tab's address is the bookmark's before its page commits.
add_task(async function a_set_pressed_again_before_its_first_page_loads_opens_nothing_new() {
  const tab = await openPage();
  await runCommandLine("bookmarkfoldertabs late");
  await waitForNotice(`opened 2 in "${activeName()}"`);
  const tabs = gBrowser.tabs.length;
  gBrowser.selectedTab = tab;
  await runCommandLine("bookmarkfoldertabs late");
  await waitForNotice("nothing to open: 2 already open");
  Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
  closeOthers(tab);
});

// Behaviour 15: a set of browser.tabs.maxOpenBeforeWarn tabs asks; any key but y opens nothing
// and brings the view back with its marks; y opens them; warnOnOpen off does not ask.
add_task(async function a_large_set_asks_and_no_opens_nothing() {
  await SpecialPowers.pushPrefEnv({ set: [["browser.tabs.maxOpenBeforeWarn", 3]] });
  const tab = await openPage();
  const tabs = gBrowser.tabs.length;
  await runCommandLine("bookmarkfolder set");
  await waitUntil(pickerOpen, "the folder view opens");
  EventUtils.synthesizeKey("a", { ctrlKey: true });
  EventUtils.synthesizeKey("KEY_Enter");
  const asked = `open 3 tabs in "${activeName()}"? y/N`;
  await waitUntil(() => shownPromptText() === asked, "the set asks");
  EventUtils.synthesizeKey("n");
  await waitUntil(pickerOpen, "no brings the view back");
  Assert.ok(picker()?.textContent?.includes("5 marked"), "with its marks");
  Assert.equal(gBrowser.tabs.length, tabs, "and opens nothing");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => shownPromptText() === asked, "it asks again");
  EventUtils.synthesizeKey("y");
  await waitForNotice(`opened 3 in "${activeName()}", 2 skipped`);
  await loadedFirst(after(tab, 1)[0] as MozTabbrowserTab, SET[0] as string);
  Assert.deepEqual(after(tab, 3).map(urlOf), SET, "y opens the set");
  closeOthers(tab);

  // Below the number it does not ask: the skipped bookmarks are not counted. Nor with the
  // warning off.
  await SpecialPowers.pushPrefEnv({ set: [["browser.tabs.maxOpenBeforeWarn", 4]] });
  await runCommandLine("bookmarkfoldertabs set");
  await waitForNotice(`opened 3 in "${activeName()}", 2 skipped`);
  Assert.equal(shownPromptText(), "", "five bookmarks, three to open: no question");
  closeOthers(tab);
  await SpecialPowers.pushPrefEnv({ set: [["browser.tabs.maxOpenBeforeWarn", 2]] });
  await SpecialPowers.pushPrefEnv({ set: [["browser.tabs.warnOnOpen", false]] });
  await runCommandLine("bookmarkfoldertabs set");
  await waitForNotice(`opened 3 in "${activeName()}", 2 skipped`);
  closeOthers(tab);
  for (let i = 0; i < 4; i++) await SpecialPowers.popPrefEnv();
});

// Behaviour 16: in the agent workspace a set of two or more always asks, naming the agents.
add_task(async function a_set_in_the_agent_workspace_asks() {
  const tab = await openPage();
  const main = activeName();
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  ww().switchTo({ id: agent.id });
  await waitUntil(() => activeName() === agent.name, "the agent workspace is shown");
  const here = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?agent`);
  const tabs = gBrowser.tabs.length;
  await runCommandLine(`bookmarkfoldertabs @${main}/set`);
  const asked = `open 3 tabs in "${agent.name}"? Agents you allow can read them there. y/N`;
  await waitUntil(() => shownPromptText() === asked, "the set asks in the agent workspace");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => shownPromptText() === "", "Esc answers no");
  Assert.equal(gBrowser.tabs.length, tabs, "nothing opened");
  await runCommandLine(`bookmarkfoldertabs @${main}/set`);
  await waitUntil(() => shownPromptText() === asked, "it asks again");
  EventUtils.synthesizeKey("y");
  await waitForNotice(`opened 3 in "${agent.name}", 2 skipped`);
  Assert.ok(
    after(here, 3).every((t) => t.userContextId === agent.userContextId),
    "the tabs are in the agent workspace's container",
  );
  closeOthers(here);
  ww().switchTo({ name: main });
  await waitUntil(() => activeName() === main, "back in the first workspace");
  closeOthers(gBrowser.selectedTab);
  void tab;
});

// Behaviour 18: :bookmarkopen keeps its picker without marks; ctrl+space types nothing there.
add_task(async function bookmarkopen_is_unchanged() {
  const tab = await openPage();
  await runCommandLine("bookmarkopen");
  await waitUntil(pickerOpen, "the bookmark picker opens");
  EventUtils.synthesizeKey(" ", { ctrlKey: true });
  EventUtils.synthesizeKey("a", { ctrlKey: true });
  Assert.ok(!picker()?.textContent?.includes("marked"), "no marks in :bookmarkopen's picker");
  Assert.ok(!selectedRow()?.hasAttribute("aria-checked"), "and no checked state");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
});

const WS_PICKER = "vimma-workspace-picker";
const wsPicker = () => document.getElementById(WS_PICKER) as HTMLDialogElement | null;
const wsPickerOpen = () => !!wsPicker()?.open;
const wsRows = () => [
  ...((wsPicker()?.querySelectorAll(".vimma-picker-row") ?? []) as
    NodeListOf<HTMLElement> | never[]),
];
const wsRowTitles = () => wsRows().map(rowTitle);
const wsHeading = () => wsPicker()?.querySelector("h1")?.textContent ?? "";

/** A workspace of the window by name, made at once when missing. */
function workspaceNamed(name: string) {
  return (
    WorkspaceStore.definitions.workspaces.find((d) => d.name === name) ??
    WorkspaceStore.newWorkspace(name)
  );
}

/** Back in the first workspace, with every other workspace but the agent's deleted. */
async function onlyMain(main: string, keep: MozTabbrowserTab) {
  if (wsPickerOpen()) wsPicker()?.close();
  ww().switchTo({ name: main });
  await waitUntil(() => activeName() === main, `back in "${main}"`);
  gBrowser.selectedTab = keep;
  for (const d of WorkspaceStore.definitions.workspaces.filter(
    (w) => w.name !== main && w.id !== WorkspaceStore.agent?.id,
  )) {
    await WorkspaceStore.deleteWorkspace(d.id, { confirmed: true });
  }
  closeOthers(keep);
}

/** The tabs of workspace `name` in tab order. */
const tabsOf = (name: string) => {
  const { model } = ww();
  const w = model.workspaces.find((x) => x.name === name);
  return (gBrowser.tabs as MozTabbrowserTab[]).filter((t) =>
    w?.tabs.includes(ww().idOf(t) as string),
  );
};

// Behaviours 9 and 12: ctrl+o in the view opens the target picker for the marked rows; Esc
// returns to the view with its marks; Enter on a workspace opens the set there, after its last
// tab, in its container, and the window switches there with the first tab selected.
add_task(async function the_target_picker_opens_a_set_in_another_workspace_with_its_container() {
  const tab = await openPage();
  const main = activeName();
  const other = workspaceNamed("other");
  ww().switchTo({ id: other.id });
  await waitUntil(() => activeName() === "other", "in the other workspace");
  const there = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?there`);
  ww().switchTo({ name: main });
  await waitUntil(() => activeName() === main, "back in the first workspace");
  gBrowser.selectedTab = tab;

  await runCommandLine("bookmarkfolder reading");
  await waitUntil(pickerOpen, "the folder view opens");
  // Article one and Article three: ctrl+space moves down a row.
  EventUtils.synthesizeKey(" ", { ctrlKey: true });
  EventUtils.synthesizeKey("KEY_ArrowDown");
  EventUtils.synthesizeKey(" ", { ctrlKey: true });
  await waitUntil(() => picker()?.textContent?.includes("2 marked"), "two marked");
  EventUtils.synthesizeKey("o", { ctrlKey: true });
  await waitUntil(wsPickerOpen, "ctrl+o opens the target picker");
  Assert.ok(!pickerOpen(), "over the view, which closed");
  Assert.equal(wsHeading(), "open 2 bookmarks in", "headed with the count");
  const agentName = (WorkspaceStore.agent as ContainedWorkspace).name;
  Assert.ok(!wsRowTitles().some((t) => t.includes(agentName)), "the agent workspace is not listed");
  Assert.equal(wsRowTitles().at(-1), '+ new workspace "reading"', "the last row makes one");
  Assert.equal(rowTitle(wsPicker()?.querySelector("[aria-selected=true]")), main, "current first");

  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(pickerOpen, "Esc returns to the view");
  Assert.ok(!wsPickerOpen(), "the target picker closed");
  Assert.ok(picker()?.textContent?.includes("2 marked"), "with its marks");

  const tabs = gBrowser.tabs.length;
  EventUtils.synthesizeKey("o", { ctrlKey: true });
  await waitUntil(wsPickerOpen, "ctrl+o again");
  const at = wsRowTitles().indexOf("other");
  for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
  await waitUntil(
    () => rowTitle(wsPicker()?.querySelector("[aria-selected=true]")) === "other",
    "j moves to the other workspace",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => gBrowser.tabs.length === tabs + 2, "two tabs open");
  await waitUntil(() => activeName() === "other", "the window switches there");
  await waitForNotice('opened 2 in "other"');
  const own = tabsOf("other");
  Assert.equal(own.indexOf(there), own.length - 3, "its own tabs first");
  const opened = own.slice(-2);
  Assert.deepEqual(after(there, 2), opened, "right after its last tab");
  Assert.equal(gBrowser.selectedTab, opened[0], "the first tab opened is selected");
  await loadedFirst(opened[0] as MozTabbrowserTab, `${PAGE}?one`);
  Assert.deepEqual(opened.map(urlOf), [`${PAGE}?one`, `${PAGE}?three`], "in the tree's order");
  Assert.ok(!(opened[1] as MozTabbrowserTab).linkedPanel, "the other is asleep");
  Assert.ok(
    own.every((t) => t.userContextId === other.userContextId),
    "in the other workspace's container",
  );
  await onlyMain(main, tab);
});

// Behaviour 10: the row `+ new workspace "<folder>"` makes a workspace of that name and opens the
// set there; a folder name the rules refuse makes a ws-N.
add_task(async function the_new_workspace_row_makes_a_workspace_named_after_the_folder() {
  const tab = await openPage();
  const main = activeName();
  await runCommandLine("bookmarkfolder reading");
  await waitUntil(pickerOpen, "the folder view opens");
  EventUtils.synthesizeKey("o", { ctrlKey: true });
  await waitUntil(wsPickerOpen, "the target picker for the selected row");
  Assert.equal(wsHeading(), "open 1 bookmark in");
  for (let i = 0; i < wsRows().length; i++) EventUtils.synthesizeKey("j");
  await waitUntil(
    () =>
      rowTitle(wsPicker()?.querySelector("[aria-selected=true]")) === '+ new workspace "reading"',
    "the last row",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => activeName() === "reading", "a workspace named after the folder, shown");
  await waitForNotice('opened 1 in "reading"');
  const made = WorkspaceStore.definitions.workspaces.find((d) => d.name === "reading");
  await loadedFirst(gBrowser.selectedTab, `${PAGE}?one`);
  Assert.deepEqual(tabsOf("reading").map(urlOf), [`${PAGE}?one`], "the set alone, no home tab");
  Assert.equal(gBrowser.selectedTab.userContextId, made?.userContextId ?? -1, "in its container");
  await onlyMain(main, tab);
});

// Behaviour 11: `+` makes the workspace named after the folder once, then reuses it; a name or
// number opens in that workspace; a plain unknown name is an error and makes nothing.
add_task(async function bookmarkfoldertabs_plus_makes_the_workspace_once_and_reuses_it() {
  const tab = await openPage();
  const main = activeName();
  const count = WorkspaceStore.definitions.workspaces.length;
  await runCommandLine("bookmarkfoldertabs set +");
  await waitUntil(() => activeName() === "set", "the workspace set is made and shown");
  await waitForNotice('opened 3 in "set", 2 skipped');
  await loadedFirst(gBrowser.selectedTab, SET[0] as string);
  Assert.deepEqual(tabsOf("set").map(urlOf), SET, "the set, alone");
  ww().switchTo({ name: main });
  await waitUntil(() => activeName() === main, "back");
  gBrowser.selectedTab = tab;
  await runCommandLine("bookmarkfoldertabs set +");
  await waitUntil(() => activeName() === "set", "the same workspace is shown");
  await waitForNotice("nothing to open: 3 already open, 2 skipped");
  Assert.equal(WorkspaceStore.definitions.workspaces.length, count + 1, "made once");
  Assert.equal(tabsOf("set").length, 3, "no tab doubled");

  ww().switchTo({ name: main });
  await waitUntil(() => activeName() === main, "back again");
  gBrowser.selectedTab = tab;
  await runCommandLine("bookmarkfoldertabs reading set");
  await waitUntil(() => activeName() === "set", "a plain name opens there");
  await waitForNotice('opened 3 in "set"');
  ww().switchTo({ name: main });
  await waitUntil(() => activeName() === main, "back once more");
  gBrowser.selectedTab = tab;
  await runCommandLine("bookmarkfoldertabs reading nowhere");
  await waitForNotice('bookmark folder: no workspace "nowhere"');
  Assert.equal(activeName(), main, "no switch");
  Assert.equal(WorkspaceStore.definitions.workspaces.length, count + 1, "and no workspace made");
  await onlyMain(main, tab);
});

// Behaviour 16 and decision 12: the agent workspace is never a target.
add_task(async function the_agent_workspace_is_not_a_target() {
  const tab = await openPage();
  const tabs = gBrowser.tabs.length;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  await runCommandLine(`bookmarkfoldertabs set ${agent.name}`);
  await waitForNotice(
    "bookmark folder: the agent workspace is not a target: open the set from inside it",
  );
  await runCommandLine(`bookmarkfoldertabs set +${agent.name}`);
  await waitForNotice(
    "bookmark folder: the agent workspace is not a target: open the set from inside it",
  );
  Assert.equal(gBrowser.tabs.length, tabs, "nothing opened");
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 16: a private window opens a set only in itself.
add_task(async function a_private_window_opens_a_set_only_there() {
  const main = activeName();
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  const ptab = await BrowserTestUtils.openNewForegroundTab(priv.gBrowser, PAGE);
  // A private window's bookmarks start at the toolbar: it has no workspaces.
  await runCommandLine(`bookmarkfoldertabs ${main}/set +`, priv);
  await waitForNotice("private: bookmarks open in this private window only", priv);
  await runCommandLine(`bookmarkfolder ${main}/reading`, priv);
  const pview = () => priv.document.getElementById(PICKER) as HTMLDialogElement | null;
  await waitUntil(() => !!pview()?.open, "the view opens in the private window");
  EventUtils.synthesizeKey("o", { ctrlKey: true }, priv);
  await waitForNotice("private: bookmarks open in this private window only", priv);
  Assert.ok(
    !(priv.document.getElementById(WS_PICKER) as HTMLDialogElement | null)?.open,
    "no target picker",
  );
  void ptab;
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
});

// Delivery 4: the bookmarks panel's marks, Enter and t with them, t on a folder, and w.
const BM_PANEL = "vimma-bookmarks";
const bmPanel = () => document.getElementById(BM_PANEL) as HTMLElement | null;
const bmPanelOpen = () => !!bmPanel() && !(bmPanel() as HTMLElement).hidden;
const bmRows = () => [
  ...((bmPanel()?.querySelectorAll("[role=treeitem]") ?? []) as NodeListOf<HTMLElement> | never[]),
];
const bmTitle = (row: Element | null | undefined) =>
  row?.querySelector(".vimma-panel-title")?.textContent ?? "";
const bmRow = (title: string) => bmRows().find((r) => bmTitle(r) === title);
const bmSelected = () => bmPanel()?.querySelector("[role=treeitem][aria-selected=true]");
const bmCount = () => bmPanel()?.querySelector(".vimma-panel-count")?.textContent ?? "";

/** ctrl+b shift+b from the page: the bookmarks panel over the workspace's folder. */
async function openBookmarksPanel() {
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("B", { shiftKey: true });
  await waitUntil(() => bmPanelOpen() && bmRows().length > 0, "the bookmarks panel opens");
}

/** j / k until the highlighted row is `name`. */
async function bmHighlight(name: string) {
  await waitUntil(() => !!bmRow(name), `${name} is listed`);
  const target = bmRows().findIndex((r) => bmTitle(r) === name);
  const now = bmRows().indexOf(bmSelected() as HTMLElement);
  const key = target > now ? "j" : "k";
  for (let i = 0; i < Math.abs(target - now); i++) EventUtils.synthesizeKey(key);
  await waitUntil(() => bmTitle(bmSelected()) === name, `${name} is highlighted`);
}

async function closeBookmarksPanel() {
  while (bmPanelOpen()) {
    EventUtils.synthesizeKey("KEY_Escape");
    await new Promise((r) => setTimeout(r, 0));
  }
}

// Behaviours 6 to 8: space marks a row, a marked folder standing for its bookmarks; t opens the
// marked in background tabs, loading, keeps the panel open and drops the marks; V marks a range
// and Enter opens it here, closing the panel; t on a folder opens its bookmarks.
add_task(async function panel_marks_open_with_enter_and_with_t() {
  const tab = await openPage();
  const tabs = gBrowser.tabs.length;
  await openBookmarksPanel();
  await bmHighlight("reading");
  Assert.ok(!bmRow("reading")?.hasAttribute("aria-checked"), "no checked state before a mark");
  EventUtils.synthesizeKey(" ");
  await waitUntil(() => bmCount() === "3 marked", "a marked folder counts its three bookmarks");
  Assert.equal(bmRow("reading")?.getAttribute("aria-checked"), "true", "announced as checked");
  Assert.equal(bmRow("Top page")?.getAttribute("aria-checked"), "false", "the others are not");
  Assert.ok(bmRow("reading")?.textContent?.startsWith("●"), "the mark is not colour alone");
  await bmHighlight("Top page");
  EventUtils.synthesizeKey(" ");
  await waitUntil(() => bmCount() === "4 marked", "and the bookmark makes four");

  EventUtils.synthesizeKey("t");
  await waitForNotice(`opened 4 in "${activeName()}"`);
  Assert.equal(gBrowser.tabs.length, tabs + 4, "four tabs open");
  Assert.equal(gBrowser.selectedTab, tab, "in the background");
  Assert.ok(bmPanelOpen(), "the panel stays open");
  await waitUntil(() => bmCount() === "", "and t spent the marks");
  const opened = after(tab, 4);
  const four = [`${PAGE}?top`, `${PAGE}?one`, `${PAGE}?deep`, `${PAGE}?three`];
  await waitUntil(
    () => JSON.stringify(opened.map(urlOf)) === JSON.stringify(four),
    "in the tree's order, after the current tab, loading",
  );
  Assert.ok(
    opened.every((t) => !!t.linkedPanel),
    "t loads its tabs: none is asleep",
  );
  for (const t of opened) BrowserTestUtils.removeTab(t);
  await waitUntil(() => gBrowser.tabs.length === tabs, "the set's tabs closed");

  // A V range from Top page to reading, marked by Enter, opens here; the panel closes.
  await bmHighlight("Top page");
  EventUtils.synthesizeKey("V", { shiftKey: true });
  EventUtils.synthesizeKey("j");
  await waitUntil(() => bmCount() === "range: 2", "the range counts its rows");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !bmPanelOpen(), "Enter closes the panel");
  Assert.equal(shownNoticeText(), `opened 4 in "${activeName()}"`, "the notice counts the set");
  const set = after(tab, 4);
  Assert.equal(gBrowser.selectedTab, set[0], "the first tab opened is selected");
  await loadedFirst(set[0] as MozTabbrowserTab, `${PAGE}?top`);
  Assert.ok(!(set[1] as MozTabbrowserTab).linkedPanel, "the rest are asleep");
  closeOthers(tab);

  // t on a folder with nothing marked: every bookmark of it, the bookmarklet skipped.
  await openBookmarksPanel();
  await bmHighlight("set");
  EventUtils.synthesizeKey("t");
  await waitForNotice(`opened 3 in "${activeName()}", 2 skipped`);
  // Background tabs load: each shows about:blank until its page commits.
  await waitUntil(
    () => JSON.stringify(after(tab, 3).map(urlOf)) === JSON.stringify(SET),
    "the folder's pages load, in order",
  );
  Assert.equal(gBrowser.selectedTab, tab, "in the background");
  await closeBookmarksPanel();
  closeOthers(tab);
});

// Behaviour 6: Esc ends a range first, then clears the marks, then closes the panel; marks
// survive folding the folder that shows them.
add_task(async function panel_esc_ends_the_range_then_the_marks_then_closes() {
  const tab = await openPage();
  await openBookmarksPanel();
  await bmHighlight("reading");
  EventUtils.synthesizeKey("l");
  await waitUntil(() => !!bmRow("Article one"), "l opens the folder");
  await bmHighlight("Article one");
  EventUtils.synthesizeKey(" ");
  await waitUntil(() => bmCount() === "1 marked", "one marked");
  EventUtils.synthesizeKey("h");
  await waitUntil(() => !bmRow("Article one"), "h folds it");
  Assert.equal(bmCount(), "1 marked", "the hidden mark stays");
  EventUtils.synthesizeKey("V", { shiftKey: true });
  await waitUntil(() => bmCount() === "range: 1 · 1 marked", "a range opens");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => bmCount() === "1 marked", "Esc ends the range");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => bmCount() === "", "then clears the marks");
  Assert.ok(bmPanelOpen(), "the panel still open");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !bmPanelOpen(), "then closes the panel");
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 9: w opens the target picker for the marked rows; Esc returns to the panel with the
// marks; Enter on a workspace opens the set there and closes the panel. Without marks, w takes
// the highlighted row.
add_task(async function panel_w_opens_the_target_picker() {
  const tab = await openPage();
  const main = activeName();
  const other = workspaceNamed("other");
  await openBookmarksPanel();
  await bmHighlight("reading");
  EventUtils.synthesizeKey(" ");
  await waitUntil(() => bmCount() === "3 marked", "the folder marked");
  EventUtils.synthesizeKey("w");
  await waitUntil(wsPickerOpen, "w opens the target picker");
  Assert.equal(wsHeading(), "open 3 bookmarks in", "headed with the count");
  Assert.equal(wsRowTitles().at(-1), '+ new workspace "reading"', "named after the folder");
  const agentName = (WorkspaceStore.agent as ContainedWorkspace).name;
  Assert.ok(!wsRowTitles().some((t) => t.includes(agentName)), "the agent workspace is not listed");

  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !wsPickerOpen(), "Esc closes the target picker");
  await waitUntil(() => VimmaHost.status(window).mode === "panel", "the keys are the panel's");
  Assert.ok(bmPanelOpen(), "the panel is still open");
  Assert.equal(bmCount(), "3 marked", "with its marks");

  const tabs = gBrowser.tabs.length;
  EventUtils.synthesizeKey("w");
  await waitUntil(wsPickerOpen, "w again");
  const at = wsRowTitles().indexOf("other");
  for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
  await waitUntil(
    () => rowTitle(wsPicker()?.querySelector("[aria-selected=true]")) === "other",
    "j moves to the other workspace",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => gBrowser.tabs.length === tabs + 3, "three tabs open");
  await waitUntil(() => activeName() === "other", "the window switches there");
  await waitForNotice('opened 3 in "other"');
  Assert.ok(!bmPanelOpen(), "the panel closed");
  const own = tabsOf("other");
  await loadedFirst(gBrowser.selectedTab, `${PAGE}?one`);
  Assert.deepEqual(
    own.slice(-3).map(urlOf),
    [`${PAGE}?one`, `${PAGE}?deep`, `${PAGE}?three`],
    "the set is in the other workspace, in the tree's order",
  );
  Assert.ok(
    own.slice(-3).every((t) => t.userContextId === other.userContextId),
    "in its container",
  );
  await onlyMain(main, tab);

  // No marks: the highlighted bookmark, directly in the workspace's folder, whose name is a
  // workspace already: no new-workspace row.
  await openBookmarksPanel();
  await bmHighlight("Top page");
  EventUtils.synthesizeKey("w");
  await waitUntil(wsPickerOpen, "w for the highlighted row");
  Assert.equal(wsHeading(), "open 1 bookmark in");
  Assert.ok(!wsRowTitles().some((t) => t.startsWith("+ new workspace")), "no new-workspace row");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !wsPickerOpen(), "Esc");
  await closeBookmarksPanel();
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 16 from the panel: in the agent workspace, t on a folder of two or more asks, naming
// the agents, and its no opens nothing; the agent workspace's panel lists its own folder, so the
// folder is filed there first.
add_task(async function panel_set_in_the_agent_workspace_asks() {
  const tab = await openPage();
  const main = activeName();
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [
      {
        title: agent.name,
        type: FOLDER,
        children: [
          {
            title: "agentset",
            type: FOLDER,
            children: [
              { title: "Agent one", url: `${PAGE}?a1` },
              { title: "Agent two", url: `${PAGE}?a2` },
            ],
          },
        ],
      },
    ],
  });
  ww().switchTo({ id: agent.id });
  await waitUntil(() => activeName() === agent.name, "the agent workspace is shown");
  const here = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?agent`);
  await focusContent(here.linkedBrowser);
  const tabs = gBrowser.tabs.length;
  await openBookmarksPanel();
  await bmHighlight("agentset");
  EventUtils.synthesizeKey("t");
  const asked = `open 2 tabs in "${agent.name}"? Agents you allow can read them there. y/N`;
  await waitUntil(() => shownPromptText() === asked, "the panel's set asks in the agent workspace");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => shownPromptText() === "", "no answers it");
  Assert.equal(gBrowser.tabs.length, tabs, "nothing opened");
  await closeBookmarksPanel();
  closeOthers(here);
  ww().switchTo({ name: main });
  await waitUntil(() => activeName() === main, "back in the first workspace");
  closeOthers(gBrowser.selectedTab);
  void tab;
});
