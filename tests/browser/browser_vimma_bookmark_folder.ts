/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmark-folder-open.md, delivery 1. `:bookmarkfolder <path>` opens the
// bookmark picker over one folder's bookmarks and its subfolders', named exactly as quick add
// names it; without a path, the current workspace's folder. Enter opens the selected bookmark in
// this tab, as `:bookmarkopen`'s picker does.

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil, runCommandLine, shownNoticeText -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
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
