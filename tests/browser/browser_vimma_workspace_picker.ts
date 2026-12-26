/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m3-workspaces.md, sub-spec 5 (m3-workspace-picker): prefix+w lists the
// workspaces with their tab counts, the current one marked; `/` filters, Enter switches, `m`
// moves the current tab there after a y/N warning that its history stays behind. A tab opened
// in the background in another workspace says where it went.

"use strict";

/* global focusContent, waitUntil, shownNoticeText, shownPromptText -- from head.js */

const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const PAGE = "https://example.com/";
const PICKER_ID = "vimma-workspace-picker";
const GOTO_ID = "vimma-picker";
const PROMPT_ID = "vimma-rename";

const def = (name: string) =>
  WorkspaceStore.definitions.workspaces.find(
    (w: WorkspaceDefinition) => w.name === name,
  ) as ContainedWorkspace;
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const active = () => ww().model.active;
const tabsIn = (id: string) =>
  (ww().model.workspaces.find((w: WorkspaceState) => w.id === id) as WorkspaceState).tabs;

const picker = () => document.getElementById(PICKER_ID) as HTMLDialogElement | null;
const isOpen = () => !!picker()?.open;
const rows = () => [...(picker()?.querySelectorAll("[role=option]") ?? [])];
const cell = (row: Element, name: string) =>
  (row.querySelector(`.vimma-picker-${name}`) as Element).textContent;
const names = () => rows().map((r) => cell(r, "title"));
/** The selected row; a use while the picker is shut throws, which fails the test. */
const selected = () =>
  (picker() as HTMLDialogElement).querySelector("[role=option][aria-selected=true]") as Element;
const promptOpen = () => document.getElementById(PROMPT_ID)?.hidden === false;

registerCleanupFunction(async () => {
  if (isOpen()) EventUtils.synthesizeKey("KEY_Escape");
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
  ww().switchTo({ id: def("main").id });
  for (const w of WorkspaceStore.definitions.workspaces.filter(
    (d: WorkspaceDefinition) => d.name !== "main" && d.id !== WorkspaceStore.agent?.id,
  )) {
    await WorkspaceStore.deleteWorkspace(w.id, { confirmed: true });
  }
  while (gBrowser.tabs.length > 1)
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
});

/** ctrl+b, then `key`. */
function prefix(key: string, mods: KeyEventOptions = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

/** Focuses the selected page, once it has loaded, so keys reach it in normal mode. */
async function focusPage() {
  const browser = gBrowser.selectedBrowser;
  await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
  await focusContent(browser);
}

/** prefix+w from the selected page, waiting for the picker. */
async function openPicker() {
  await focusPage();
  prefix("w");
  await waitUntil(isOpen, "prefix+w opens the workspace picker");
}

/** Opens a page in the shown workspace and selects it. */
async function openPage(query: string) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?${query}`);
  return tab;
}

add_task(async function setup_three_workspaces() {
  await ww().ready;
  for (const name of ["alpha", "beta"]) {
    if (!def(name)) WorkspaceStore.newWorkspace(name);
  }
  // docs/specs/vimma-mcp.md decision 8: every profile has the agent workspace, which sorts last.
  await waitUntil(() => ww().model.workspaces.length === 4, "main, alpha, beta and agent");
  ww().switchTo({ id: def("main").id });
});

add_task(async function prefix_w_lists_workspaces_with_counts_and_switches() {
  const a = def("alpha");
  ww().switchTo({ id: a.id });
  await openPage("a1");
  ww().switchTo({ id: def("main").id });
  await waitUntil(() => active() === def("main").id, "back in main");

  await openPicker();
  // docs/specs/private-workspace.md decision 5: the private workspace is the last row; the agent
  // workspace (docs/specs/vimma-mcp.md decision 9) the last of the normal ones, as `◇ agent`.
  Assert.deepEqual(
    names(),
    ["main", "alpha", "beta", "◇ agent", "◆ private"],
    "every workspace, in ctrl+i order, the agent's last, then the private workspace",
  );
  Assert.equal(cell(rows()[3], "index"), "4", "the agent workspace keeps its place");
  Assert.equal(cell(rows()[3], "host"), "0 tabs", "and its tab count");
  Assert.equal(cell(rows()[4], "host"), "new", "the private one says new while it is not open");
  const counts = rows().map((r) => cell(r, "host"));
  Assert.ok(counts[0].startsWith(`${tabsIn(def("main").id).length} tab`), "main's tab count");
  Assert.ok(counts[0].includes("current"), "main is marked as current");
  Assert.ok(counts[1].startsWith(`${tabsIn(a.id).length} tabs`), "alpha's tab count");
  Assert.ok(!counts[1].includes("current"), "alpha is not");
  Assert.equal(cell(selected(), "title"), "main", "it opens on the current workspace");
  Assert.ok(rows()[0].classList.contains("vimma-picker-active"), "the current row is marked");
  Assert.equal(cell(rows()[1], "index"), "2", "rows are numbered by place");
  Assert.ok(
    !(document.getElementById(GOTO_ID) as HTMLDialogElement | null)?.open,
    "the goto picker stays shut",
  );

  // Theme tokens, as the goto picker: the dialog takes --vimma-bg-dark.
  const bg = getComputedStyle(picker() as HTMLDialogElement).backgroundColor;
  document.documentElement.style.setProperty("--vimma-bg-dark", "rgb(1, 2, 3)");
  await waitUntil(
    () => getComputedStyle(picker() as HTMLDialogElement).backgroundColor === "rgb(1, 2, 3)",
    "themed",
  );
  document.documentElement.style.removeProperty("--vimma-bg-dark");
  await waitUntil(
    () => getComputedStyle(picker() as HTMLDialogElement).backgroundColor === bg,
    "and back",
  );

  EventUtils.synthesizeKey("/");
  EventUtils.sendString("alp");
  await waitUntil(() => names().join() === "alpha", "typing filters by name");
  Assert.equal(selected().querySelector("mark")?.textContent, "alp", "the match is highlighted");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "Enter closes the picker");
  await waitUntil(() => active() === a.id, "and switches to alpha");

  await openPicker();
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes it");
  Assert.equal(active(), a.id, "without switching");
  ww().switchTo({ id: def("main").id });
});

add_task(async function workspace_without_a_name_opens_the_picker() {
  await focusPage();
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString("workspace");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(isOpen, ":workspace opens the picker");
  EventUtils.synthesizeKey("q");
  await waitUntil(() => !isOpen(), "q closes it");
});

add_task(async function m_warns_then_moves_the_current_tab() {
  const b = def("beta");
  const tab = await openPage("moving");
  const from = active();

  await openPicker();
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  await openPicker();
  EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("j");
  Assert.equal(cell(selected(), "title"), "beta", "beta selected");
  EventUtils.synthesizeKey("m");
  await waitUntil(promptOpen, "m asks first");
  Assert.ok(!isOpen(), "the picker has closed");
  Assert.ok(/"beta"/.test(shownPromptText()), "naming the target");
  Assert.ok(/history/.test(shownPromptText()), "warning that the history stays behind");
  Assert.ok(/y\/N$/.test(shownPromptText()), "as a y/N question");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => !promptOpen(), "n answers");
  Assert.ok(tab.isConnected, "n keeps the tab where it was");
  Assert.ok(tabsIn(from).includes(ww().idOf(tab)), "in its workspace");

  await openPicker();
  EventUtils.synthesizeKey("/");
  EventUtils.sendString("bet");
  EventUtils.synthesizeKey("KEY_Escape"); // back to browse, the filter kept
  EventUtils.synthesizeKey("m");
  await waitUntil(promptOpen, "m asks again");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !tab.isConnected, "y moves it: the original closes");
  await waitUntil(
    () =>
      tabsIn(b.id).some(
        (id: string) => ww().tabOf(id)?.linkedBrowser.currentURI.spec === `${PAGE}?moving`,
      ),
    "the page reopens in beta",
  );
  Assert.equal(active(), from, "the window stays where it was");
  await waitUntil(() => /moved to "beta"/.test(shownNoticeText()), "the notice says where");
});

add_task(async function a_stale_answer_moves_nothing() {
  const tab = await openPage("stale");
  const from = active();
  await openPicker();
  EventUtils.synthesizeKey("/");
  EventUtils.sendString("bet");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("m");
  await waitUntil(promptOpen, "m asks");
  // The target changes before the answer: the y stood for "beta", not "gamma".
  WorkspaceStore.renameWorkspace(def("beta").id, "gamma");
  await waitUntil(
    () => ww().model.workspaces.some((w: WorkspaceState) => w.name === "gamma"),
    "renamed",
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(() => /nothing was moved/.test(shownNoticeText()), "the answer is refused");
  Assert.ok(tab.isConnected, "the tab stays");
  Assert.ok(tabsIn(from).includes(ww().idOf(tab)), "in its workspace");
  WorkspaceStore.renameWorkspace(def("gamma").id, "beta");
});

add_task(async function moving_to_the_tabs_own_workspace_is_refused_without_asking() {
  await openPage("home");
  await openPicker();
  Assert.equal(cell(selected(), "title"), "main", "on the current workspace");
  EventUtils.synthesizeKey("m");
  await waitUntil(() => /already in "main"/.test(shownNoticeText()), "already there");
  Assert.ok(!promptOpen(), "nothing to confirm");
});

add_task(async function a_background_open_in_another_workspace_says_where() {
  const a = def("alpha");
  const tab = BrowserTestUtils.addTab(gBrowser, `${PAGE}?bg`, { userContextId: a.userContextId });
  await waitUntil(() => tab.hidden, "it joins alpha, hidden");
  Assert.notEqual(active(), a.id, "no switch");
  await waitUntil(() => shownNoticeText() === 'opened in "alpha"', "the notice says where it went");
});
