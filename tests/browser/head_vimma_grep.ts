/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Live grep's mochitest helpers (docs/specs/live-grep.md), shared by browser_vimma_live_grep.ts
// and its _races, _frames, _windows and _layout files, which split the suite to keep each file
// under the harness's time limit. Loaded with Services.scriptloader.loadSubScript into the
// test's scope.

"use strict";

/* global focusContent, contextOf, waitUntil -- from head.js */
/* exported VimmaHost, WorkspaceStore, PaneViews, leaves, SessionStore, TabStateFlusher */
/* exported GrepMatcher, PAGE, OTHER_SITE, OTHER_WS, def, ww, dialog, isOpen, rows, textOf */
/* exported texts, selectedRow, countText, flagsText, scopeTitle, scopeLines */
/* exported closedTitle, closeTitled, closeWindowTitled, ctrlS, openFixture, reset */
/* exported openGrep, type, clearQuery, resultsSettle, setupSecondWorkspace, shownDialog */
/* exported enterJumped */

const VimmaHost: VimmaModules["chrome://browser/content/vimma/host/VimmaHost.sys.mjs"]["VimmaHost"] =
  ChromeUtils.importESModule("chrome://browser/content/vimma/host/VimmaHost.sys.mjs").VimmaHost;
const WorkspaceStore: VimmaModules["chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs"]["WorkspaceStore"] =
  ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
  ).WorkspaceStore;
const WindowWorkspaces: VimmaModules["chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs"]["WindowWorkspaces"] =
  ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
  ).WindowWorkspaces;
const PaneViews: VimmaModules["chrome://browser/content/vimma/split/PaneView.mjs"]["PaneViews"] =
  ChromeUtils.importESModule("chrome://browser/content/vimma/split/PaneView.mjs").PaneViews;
const leaves: VimmaModules["chrome://browser/content/vimma/core/panes.mjs"]["leaves"] =
  ChromeUtils.importESModule("chrome://browser/content/vimma/core/panes.mjs").leaves;
const SessionStore: VimmaModules["moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"]["SessionStore"] =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  ).SessionStore;
const TabStateFlusher: VimmaModules["moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs"]["TabStateFlusher"] =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
  ).TabStateFlusher;
const GrepMatcher: VimmaModules["chrome://browser/content/vimma/actors/grep-matcher.mjs"]["GrepMatcher"] =
  ChromeUtils.importESModule("chrome://browser/content/vimma/actors/grep-matcher.mjs").GrepMatcher;

const DIR = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
const PAGE = `https://example.com${DIR}file_vimma_grep.html`;
const OTHER_SITE = `https://example.org${DIR}file_vimma_grep.html`;
/** The iframe the fixture adds with `frame`: its fixed page on the other site. */
const FRAME_URL = `${OTHER_SITE}?t=${encodeURIComponent("needle in frame")}`;
const GREP_ID = "vimma-grep";
const OTHER_WS = "grepother";

const def = (name: string): WorkspaceDefinition | undefined =>
  WorkspaceStore.definitions.workspaces.find((w) => w.name === name);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;

const dialog = (win: Window = window) =>
  win.document.getElementById(GREP_ID) as HTMLDialogElement | null;
/**
 * The dialog, which a test reads once openGrep has opened it (were it missing, the read would
 * throw and fail the test).
 */
const shownDialog = (win: Window = window) => dialog(win) as HTMLDialogElement;
const isOpen = (win: Window = window) => !!dialog(win)?.open;
/** The result rows, best first (the DOM lists them best first; CSS shows them bottom up). */
const rows = (win: Window = window) =>
  [...(dialog(win)?.querySelectorAll("[role=option]") ?? [])] as HTMLElement[];
const textOf = (row: Element) => row.querySelector(".vimma-grep-text")?.textContent ?? "";
const texts = (win: Window = window) => rows(win).map(textOf);
const selectedRow = () => dialog()?.querySelector("[role=option][aria-selected=true]");
const countText = () => dialog()?.querySelector(".vimma-grep-count")?.textContent ?? "";
const flagsText = () => dialog()?.querySelector(".vimma-grep-flags")?.textContent ?? "";
/** The scope box: its title (on its border) and its lines, one per window. */
const scopeTitle = (win: Window = window) =>
  dialog(win)?.querySelector(".vimma-grep-scope .vimma-grep-title")?.textContent ?? "";
const scopeLines = (win: Window = window) =>
  [...(dialog(win)?.querySelectorAll(".vimma-grep-scope-line") ?? [])].map((l) => l.textContent);
/** A closed row's title: its text before the URL. */
const closedTitle = (row: Element) => {
  const text = row.querySelector(".vimma-grep-text");
  const all = text?.textContent ?? "";
  const url = text?.querySelector(".vimma-grep-url")?.textContent;
  return url === undefined ? all : all.slice(0, all.length - url.length - 1);
};

/** Closes a fixture tab of this window with that title, kept by SessionStore. */
async function closeTitled(title: string) {
  const tab = await openFixture({ title, t: "no match in the text" });
  await TabStateFlusher.flush(tab.linkedBrowser);
  BrowserTestUtils.removeTab(tab);
}

/** Opens a normal window on a fixture with that title and closes it, kept by SessionStore. */
async function closeWindowTitled(title: string) {
  const newest = () => SessionStore.getClosedWindowData()[0]?.closedId;
  const before = newest();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  const url = `${PAGE}?title=${encodeURIComponent(title)}`;
  BrowserTestUtils.startLoadingURIString(win.gBrowser.selectedBrowser, url);
  await BrowserTestUtils.browserLoaded(win.gBrowser.selectedBrowser, false, url);
  await waitUntil(() => win.gBrowser.selectedBrowser.contentTitle === title, "titled");
  await TabStateFlusher.flush(win.gBrowser.selectedBrowser);
  await BrowserTestUtils.closeWindow(win);
  await waitUntil(() => newest() !== before, "kept as closed");
  await SimpleTest.promiseFocus(window);
}

function ctrlS(win: Window = window, n: number = 1) {
  for (let i = 0; i < n; i++) EventUtils.synthesizeKey("s", { ctrlKey: true }, win);
}

/** A fixture tab in the current workspace, loaded, with its frames. */
async function openFixture(params: Record<string, string | number>, base: string = PAGE) {
  // URLSearchParams turns the numbers into strings, as it does any value.
  const url = `${base}?${new URLSearchParams(params as Record<string, string>)}`;
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  if (params.frame) {
    await waitUntil(
      () =>
        contextOf(tab.linkedBrowser).children[0]?.currentWindowGlobal?.documentURI?.spec ===
        FRAME_URL,
      "the frame loaded",
    );
  }
  if (params.title)
    await waitUntil(() => tab.linkedBrowser.contentTitle === params.title, "titled");
  return tab;
}

/** Back to one tab in `main`, the picker closed. */
async function reset() {
  for (let i = 0; i < 3 && isOpen(); i++) EventUtils.synthesizeKey("KEY_Escape");
  while (PaneViews.get(window)?.panes) (PaneViews.get(window) as PaneView).close();
  ww().switchTo({ id: (def("main") as WorkspaceDefinition).id });
  for (const tab of gBrowser.tabs.slice(1)) {
    if (tab !== gBrowser.selectedTab) gBrowser.removeTab(tab);
  }
  if (gBrowser.tabs.length > 1) gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
}

registerCleanupFunction(async () => {
  await reset();
  const other = def(OTHER_WS);
  if (other) await WorkspaceStore.deleteWorkspace(other.id, { confirmed: true });
});

/** ctrl+b f g from the selected page; waits for the dialog. */
async function openGrep(win: BrowserWindow = window) {
  const browser = win.gBrowser.selectedBrowser;
  await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the page has loaded");
  if (win === window) await focusContent(browser);
  else await SimpleTest.promiseFocus(browser);
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey("f", {}, win);
  EventUtils.synthesizeKey("g", {}, win);
  await waitUntil(() => isOpen(win), "ctrl+b f g opens live grep");
}

function type(text: string, win: Window = window) {
  for (const ch of text) EventUtils.synthesizeKey(ch, {}, win);
}

/** Clears the query word by word (ctrl+u scrolls the preview while it is shown). */
function clearQuery() {
  for (let i = 0; i < 6; i++) EventUtils.synthesizeKey("w", { ctrlKey: true });
}

/** Waits until the list shows `n` rows and the search has settled. */
async function resultsSettle(n: number, win: BrowserWindow = window) {
  try {
    await waitUntil(
      () => rows(win).length === n && !dialog(win)?.hasAttribute("busy"),
      `${n} rows`,
    );
  } catch (e) {
    // What the list showed instead: the macOS runner, where this has timed out, cannot be
    // watched, and a frame that answered late says "timed out" in the flags.
    const d = dialog(win);
    const query = d?.querySelector(".vimma-grep-query")?.textContent;
    const flags = d?.querySelector(".vimma-grep-flags")?.textContent;
    const busy = d?.hasAttribute("busy");
    info(`grep list: ${JSON.stringify({ query, rows: texts(win), flags, busy })}`);
    throw e;
  }
}

/** A second workspace, for the scopes past `workspace`; the cleanup deletes it. */
async function setupSecondWorkspace() {
  await ww().ready;
  if (!def(OTHER_WS)) WorkspaceStore.newWorkspace(OTHER_WS);
  await waitUntil(() => !!ww().model.workspaces.find((w) => w.name === OTHER_WS), "grepother");
  ww().switchTo({ id: (def("main") as WorkspaceDefinition).id });
}

/**
 * Resolves once Enter's jump to a result is done. The picker closes as the jump begins
 * (chooseRow), which waits for its tab switch and its frame's answer and then ends the other
 * frames: a step started before that saw those ends during its own jump on the macOS runner,
 * where a tab switch takes 300 to 400 ms.
 */
async function enterJumped() {
  await waitUntil(
    () => !isOpen() && (VimmaHost._grep(window) as GrepSession).jumping === 0,
    "jumped to the first result",
  );
}
