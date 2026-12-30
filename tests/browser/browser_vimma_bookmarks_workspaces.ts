/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmarks.md, decisions 11 and 12. Each
// workspace owns a folder in the Bookmarks Toolbar, linked by its Places guid: the bookmarks
// panel shows the current workspace's folder, ctrl+b a and :bookmark file there (`@name/` in
// another's), a rename renames the folder, and deleting a workspace asks what becomes of it.

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil, runCommandLine, shownNoticeText, shownPromptText -- from head.js */

const { WorkspaceStore, WorkspaceStoreImpl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ContextualIdentityService: CIS } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
);

const PAGE = "https://example.com/";
const START = "chrome://browser/content/vimma/start/start.html";
const { toolbarGuid, menuGuid } = PlacesUtils.bookmarks;
// An identity of ContextualIdentityService.sys.mjs's _identities (toolkit/components/
// contextualidentity), as getPublicIdentities clones them: the field read here.
const startIds = new Set(
  CIS.getPublicIdentities().map((i: { userContextId: number }) => i.userContextId),
);
const files: string[] = [];

const def = (name: string) => WorkspaceStore.definitions.workspaces.find((w) => w.name === name);
/**
 * A workspace the test knows exists; reading a missing one throws, as before.
 */
const known = (name: string) => def(name) as WorkspaceDefinition;
/** The window's workspaces: this window has them built. */
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const active = () => ww().model.active;

const panel = () => document.getElementById("vimma-bookmarks") as HTMLElement | null;
/** The bookmarks panel, which a test reads while it is open. */
const shownPanel = () => panel() as HTMLElement;
const isOpen = () => !!panel() && !shownPanel().hidden && BrowserTestUtils.isVisible(shownPanel());
/** The panel's rows (bookmarks-panel.mts makes each an <li>). */
const rows = () => [
  ...((panel()?.querySelectorAll("[role=treeitem]") ?? []) as NodeListOf<HTMLElement> | never[]),
];
const title = (row: Element | null) => row?.querySelector(".vimma-panel-title")?.textContent ?? "";
const titles = () => rows().map(title);
const selected = () =>
  (panel()?.querySelector("[role=treeitem][aria-selected=true]") ?? null) as HTMLElement | null;
const header = () => panel()?.querySelector(".vimma-panel-name")?.textContent ?? "";
const emptyState = () => panel()?.querySelector(".vimma-bookmarks-empty") ?? null;
const promptEl = () => document.getElementById("vimma-rename");
/** The prompt's field, which a test reads while the prompt is open. */
const promptInput = () => document.getElementById("vimma-rename-input") as HTMLInputElement;
/** The prompt, which a test reads while it is open. */
const shownPrompt = () => promptEl() as HTMLElement;
const promptOpen = () => !!promptEl() && !shownPrompt().hidden;

/**
 * A node of PlacesUtils.promiseBookmarksTree (toolkit/components/places/PlacesUtils.sys.mjs,
 * its item info objects): the fields these tests read. A null title is left unset.
 */
type BookmarkNode = { guid: string; title?: string; children?: BookmarkNode[] };

function prefix(key: string, mods: KeyEventOptions = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

async function focusPage() {
  const browser = gBrowser.selectedBrowser;
  await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the page has loaded");
  await focusContent(browser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
}

/**
 * :wsnew `name`, shown, its start page loaded.
 */
async function create(name: string) {
  await runCommandLine(`wsnew ${name}`);
  await waitUntil(
    () => def(name) && active() === known(name).id,
    `created and switched to ${name}`,
  );
  const browser = gBrowser.selectedBrowser;
  await waitUntil(
    () => browser.currentURI.spec === START && browser.contentDocument?.readyState === "complete",
    "the start page has loaded",
  );
  return known(name);
}

async function switchTo(name: string) {
  ww().switchTo({ id: known(name).id });
  await waitUntil(() => active() === known(name).id, `switched to ${name}`);
}

/**
 * Loads `${PAGE}?<query>` titled `query` in the selected tab.
 */
async function loadPage(query: string) {
  const browser = gBrowser.selectedBrowser;
  BrowserTestUtils.startLoadingURIString(browser, `${PAGE}?${query}`);
  await BrowserTestUtils.browserLoaded(browser, false, `${PAGE}?${query}`);
  await SpecialPowers.spawn(browser, [query], (t) => {
    content.document.title = t;
  });
  await waitUntil(() => browser.contentTitle === query, "the page has its title");
}

async function openPanel() {
  await focusPage();
  prefix("B", { shiftKey: true });
  await waitUntil(isOpen, "ctrl+b shift+b opens the bookmarks panel");
}

async function closePanel() {
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
  while (isOpen()) {
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !isOpen(), "Esc");
  }
}

async function highlight(name: string) {
  await waitUntil(() => titles().includes(name), `${name} is listed`);
  const target = titles().indexOf(name);
  // -1 with no highlight, as indexOf of null gave.
  const now = rows().indexOf(selected() as HTMLElement);
  const key = target > now ? "j" : "k";
  for (let i = 0; i < Math.abs(target - now); i++) EventUtils.synthesizeKey(key);
  await waitUntil(() => title(selected()) === name, `${name} is highlighted`);
}

/**
 * The toolbar's top folder titled `name`.
 */
async function toolbarFolder(name: string): Promise<BookmarkNode | null> {
  const tree: BookmarkNode = await PlacesUtils.promiseBookmarksTree(toolbarGuid);
  return (tree.children ?? []).find((c) => c.title === name && c.children) ?? null;
}

/**
 * A toolbar folder the test made or a workspace adopted; a missing one throws on `.guid`, as
 * before.
 */
async function madeFolder(name: string) {
  return (await toolbarFolder(name)) as BookmarkNode;
}

/**
 * The folder titles from the toolbar down to `url`'s bookmark, or null.
 */
async function placeOf(url: string) {
  // Bookmarks.sys.mjs fetch() with includePath: `path` is [{ title, guid }], root to leaf.
  const bm: { path: { title: string; guid: string }[] } | null = await PlacesUtils.bookmarks.fetch(
    { url },
    null,
    { includePath: true },
  );
  return bm ? bm.path.map((p) => p.title) : null;
}

registerCleanupFunction(async () => {
  VimmaHost.configure({ bookmarksRoot: "workspace" });
  await closePanel();
  ww().switchTo({ id: known("main").id });
  for (const w of WorkspaceStore.definitions.workspaces.filter(
    (d) => d.name !== "main" && d.id !== WorkspaceStore.agent?.id,
  )) {
    await WorkspaceStore.deleteWorkspace(w.id, { confirmed: true });
  }
  WorkspaceStore.setBookmarksFolder(known("main").id, null);
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.history.clear();
  const bookmarks = (VimmaHost._state(window) as HostState).bookmarks;
  bookmarks.expanded = [];
  bookmarks.lastGuid = null;
  for (const f of files) await IOUtils.remove(f, { ignoreAbsent: true });
  for (const i of CIS.getPublicIdentities()) {
    if (!startIds.has(i.userContextId)) CIS.remove(i.userContextId);
  }
});

add_task(async function setup() {
  await ww().ready;
  // A known start whatever ran before: main shown and no other workspace but the agent's.
  if (active() !== known("main").id) {
    ww().switchTo({ id: known("main").id });
    await waitUntil(() => active() === known("main").id, "main is shown");
  }
  for (const w of WorkspaceStore.definitions.workspaces.filter(
    (d) => d.name !== "main" && d.id !== WorkspaceStore.agent?.id,
  )) {
    await WorkspaceStore.deleteWorkspace(w.id, { confirmed: true });
  }
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [
      {
        title: "main",
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        children: [{ title: "Main page", url: `${PAGE}?mainpage` }],
      },
      {
        title: "work",
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        children: [
          {
            title: "docs",
            type: PlacesUtils.bookmarks.TYPE_FOLDER,
            children: [{ title: "MDN", url: `${PAGE}?mdn` }],
          },
          { title: "Jira", url: `${PAGE}?jira` },
        ],
      },
      { title: "Loose", url: `${PAGE}?loose` },
    ],
  });
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, title: "Menu", url: `${PAGE}?menu` });
  Assert.equal(known("main").id, active(), "the window shows main");
});

add_task(async function each_workspace_sees_only_its_own_folder_and_switching_rerenders() {
  await openPanel();
  await waitUntil(() => titles().length === 1, "main's folder is listed");
  Assert.deepEqual(titles(), ["Main page"], "main sees its own folder's contents only");
  Assert.equal(header(), "main", "the header shows the workspace's name");
  const mainFolder = await madeFolder("main");
  Assert.ok(
    rows().every((r) => ![mainFolder.guid, toolbarGuid].includes(r.dataset.guid)),
    "no row for the workspace folder or the toolbar",
  );
  Assert.ok(
    rows().every((r) => r.getAttribute("aria-level") === "1"),
    "its contents at the top, aria-level 1",
  );
  Assert.equal(
    known("main").bookmarksFolder,
    mainFolder.guid,
    "the folder found by name is linked",
  );
  await closePanel();

  const work = await create("work");
  await openPanel();
  await waitUntil(() => header() === "work", "work's panel");
  Assert.deepEqual(titles(), ["docs", "Jira"], "work sees its folder, adopted by name");
  Assert.ok(!titles().includes("Loose") && !titles().includes("Main page"), "nothing else");

  // Switching workspaces with the panel open re-renders it for the new one.
  ww().switchTo({ id: known("main").id });
  await waitUntil(
    () => header() === "main" && titles().join() === "Main page",
    "re-rendered: main",
  );
  ww().switchTo({ id: work.id });
  await waitUntil(() => header() === "work" && titles().join() === "docs,Jira", "and back: work");
  await closePanel();
});

add_task(async function quick_add_files_in_the_workspace_folder_made_on_the_first_add() {
  const shop = await create("shop");
  Assert.equal(await toolbarFolder("shop"), null, "no folder for a new workspace yet");
  await openPanel();
  await waitUntil(emptyState, "an empty workspace says so");
  // The wait above saw it.
  const text = (emptyState() as Element).textContent;
  Assert.stringContains(text, "workspace shop's folder in the Bookmarks Toolbar", "what it shows");
  Assert.stringContains(text, 'root = "toolbar"', "how to see the rest");
  Assert.stringContains(text, 'root = "all"', "or everything");
  Assert.equal(rows().length, 0, "no rows");
  await closePanel();

  await loadPage("cart");
  await runCommandLine("bookmark deals/Cart");
  await waitUntil(async () => !!(await placeOf(`${PAGE}?cart`)), ":bookmark path adds at once");
  Assert.deepEqual(
    await placeOf(`${PAGE}?cart`),
    ["toolbar", "shop", "deals"],
    "lands in toolbar/shop/deals, the folder made",
  );
  const folder = await madeFolder("shop");
  await waitUntil(() => known("shop").bookmarksFolder === folder.guid, "and linked by guid");
  Assert.equal(known("shop").id, shop.id, "the same workspace");

  // ctrl+b a with Tab completion, in work.
  await switchTo("work");
  await loadPage("tabbed");
  await focusPage();
  prefix("a");
  await waitUntil(promptOpen, "ctrl+b a asks");
  Assert.stringContains(shownPromptText(), "@work", "the prompt names the workspace");
  EventUtils.sendString("do");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(promptInput().value, "docs/tabbed", "Tab completes work's folder");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(async () => !!(await placeOf(`${PAGE}?tabbed`)), "added");
  Assert.deepEqual(await placeOf(`${PAGE}?tabbed`), ["toolbar", "work", "docs"], "work/docs");

  // @name/ files in another workspace's folder.
  await loadPage("elsewhere");
  await runCommandLine("bookmark @shop/Elsewhere");
  await waitUntil(async () => !!(await placeOf(`${PAGE}?elsewhere`)), "added to shop");
  Assert.deepEqual(await placeOf(`${PAGE}?elsewhere`), ["toolbar", "shop"], "in shop's folder");
});

add_task(async function m_moves_a_bookmark_to_another_workspace() {
  await switchTo("work");
  await openPanel();
  await highlight("Jira");
  EventUtils.synthesizeKey("m");
  await waitUntil(promptOpen, "m asks");
  EventUtils.synthesizeKey("a", { accelKey: true });
  EventUtils.sendString("@sh");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(promptInput().value, "@shop/", "Tab completes the workspace");
  EventUtils.sendString("de");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(promptInput().value, "@shop/deals/", "then its folders");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    async () => (await placeOf(`${PAGE}?jira`))?.join("/") === "toolbar/shop/deals",
    "Jira moved to shop/deals",
  );
  await waitUntil(() => !titles().includes("Jira"), "and left work's panel");
  await closePanel();
});

add_task(async function a_rename_renames_the_folder_and_keeps_the_link() {
  await switchTo("shop");
  const guid = known("shop").bookmarksFolder;
  // Without a folder the wait and the check below compared undefined with undefined and passed.
  Assert.ok(guid, "shop's folder is linked");
  await runCommandLine("wsrename market");
  await waitUntil(() => def("market"), "renamed");
  await waitUntil(async () => (await toolbarFolder("market"))?.guid === guid, "its folder too");
  Assert.equal(known("market").bookmarksFolder, guid, "the same folder, linked");
  // Renamed in the Library, the folder stays linked by its guid.
  await PlacesUtils.bookmarks.update({ guid, title: "Shopping" });
  await openPanel();
  await waitUntil(() => header() === "market" && titles().includes("deals"), "still market's");
  await closePanel();
  await PlacesUtils.bookmarks.update({ guid, title: "market" });
});

/**
 * :wsdelete `name` answered y, then the bookmarks question answered `key`.
 */
async function deleteWith(name: string, key: string) {
  await switchTo("main");
  await runCommandLine(`wsdelete ${name}`);
  await waitUntil(promptOpen, "y/N");
  EventUtils.synthesizeKey("y");
  await waitUntil(
    () => promptOpen() && /K\/m\/d/.test(shownPromptText()),
    "asks about its bookmarks",
  );
  const question = shownPromptText();
  EventUtils.synthesizeKey(key);
  await waitUntil(() => !promptOpen(), `${key} answers`);
  return question;
}

/**
 * A runtime workspace `name` with one bookmark, its folder made.
 */
async function withBookmark(name: string) {
  await create(name);
  await loadPage(name);
  await runCommandLine(`bookmark ${name} page`);
  await waitUntil(async () => !!(await placeOf(`${PAGE}?${name}`)), `${name} has a bookmark`);
  await waitUntil(() => !!known(name).bookmarksFolder, "linked");
  return known(name).bookmarksFolder;
}

add_task(async function deleting_a_workspace_asks_what_becomes_of_its_bookmarks() {
  // Esc: nothing closed, nothing changed.
  const escGuid = await withBookmark("esc");
  const question = await deleteWith("esc", "KEY_Escape");
  Assert.equal(
    question,
    'The 1 bookmark of "esc": k keep the folder (default), m move it to "main", d delete it? K/m/d',
    "names the count and the choices, keep first",
  );
  Assert.ok(def("esc"), "Esc closes nothing");
  Assert.ok(await PlacesUtils.bookmarks.fetch(escGuid), "and keeps the folder");

  // k (and Enter): the workspace goes, its folder stays, unlinked.
  await deleteWith("esc", "KEY_Enter");
  await waitUntil(() => !def("esc"), "Enter keeps the folder and closes the workspace");
  Assert.ok(await PlacesUtils.bookmarks.fetch(escGuid), "the folder stays in the toolbar");
  Assert.deepEqual(await placeOf(`${PAGE}?esc`), ["toolbar", "esc"], "with its bookmark");

  // m: the contents go to main's folder, the empty folder goes.
  const moveGuid = await withBookmark("mover");
  await deleteWith("mover", "m");
  await waitUntil(() => !def("mover"), "m closes the workspace");
  await waitUntil(
    async () => (await placeOf(`${PAGE}?mover`))?.join("/") === "toolbar/main",
    "its bookmark moved to main",
  );
  // The move lands before the emptied folder's removal: the notice comes once both are done.
  await waitUntil(
    () => shownNoticeText().includes('moved its 1 bookmark to "main"'),
    "and says so",
  );
  Assert.equal(await PlacesUtils.bookmarks.fetch(moveGuid), null, "its folder is gone");

  // d: the folder and its bookmarks are deleted, as asked.
  const delGuid = await withBookmark("deleter");
  await deleteWith("deleter", "d");
  await waitUntil(() => !def("deleter"), "d closes the workspace");
  await waitUntil(
    async () => !(await PlacesUtils.bookmarks.fetch(delGuid)),
    "and deletes the folder",
  );
  Assert.equal(await placeOf(`${PAGE}?deleter`), null, "with its bookmark");
  // The notice comes once remove() resolves, after Places' own notifications: later than the
  // folder's row is gone from the database, which is what the wait above sees.
  await waitUntil(() => shownNoticeText().includes("deleted its 1 bookmark"), "and says so");
});

add_task(async function a_workspace_with_an_empty_or_no_folder_asks_nothing_more() {
  await create("bare");
  await switchTo("main");
  await runCommandLine("wsdelete bare");
  await waitUntil(promptOpen, "y/N");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !def("bare"), "closed after the one question");
  Assert.ok(!promptOpen(), "no bookmarks question");
});

add_task(async function root_all_and_toolbar_show_the_other_trees() {
  await switchTo("main");
  VimmaHost.configure({ bookmarksRoot: "all" });
  await openPanel();
  await waitUntil(() => titles()[0] === "toolbar", "all: the Menu's tree");
  Assert.ok(titles().includes("Menu"), "with the menu's bookmark");
  Assert.equal(header(), "Bookmarks", "the header says Bookmarks");
  VimmaHost.configure({ bookmarksRoot: "toolbar" });
  await waitUntil(() => titles().includes("Loose"), "toolbar: loose bookmarks show");
  Assert.ok(titles().includes("main") && titles().includes("work"), "and workspace folders");
  VimmaHost.configure({ bookmarksRoot: "workspace" });
  await waitUntil(
    () => header() === "main" && !titles().includes("Loose"),
    "back to main's folder",
  );
  await closePanel();
});

/** The dialog of Firefox's "Bookmark All Tabs" key, as bookmark_all_tabs opens it, ready. */
async function bookmarkAllTabsDialog() {
  const dialogOpen = BrowserTestUtils.promiseAlertDialogOpen(
    null,
    "chrome://browser/content/places/bookmarkProperties.xhtml",
    { isSubDialog: true },
  );
  await runCommandLine("bookmark_all_tabs");
  const dialog = (await dialogOpen) as Window & { gEditItemOverlay: { initialized: boolean } };
  const box = dialog.document.querySelector("dialog") as unknown as {
    getButton(type: string): XULElement & { disabled: boolean };
    acceptDialog(): void;
    cancelDialog(): void;
  };
  // The dialog enables its button once its fields are filled in (bookmarkProperties.js).
  await waitUntil(
    () => dialog.gEditItemOverlay.initialized && !box.getButton("accept").disabled,
    "the dialog is ready",
  );
  return { dialog, box };
}

add_task(async function bookmark_all_tabs_files_the_workspaces_tabs_in_its_folder() {
  await switchTo("main");
  await loadPage("mainside");
  await create("reading");
  Assert.equal(await toolbarFolder("reading"), null, "no folder for the new workspace yet");
  await loadPage("one");
  await BrowserTestUtils.openNewForegroundTab(gBrowser, START);
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  await loadPage("two");

  const { dialog, box } = await bookmarkAllTabsDialog();
  const name = dialog.document.getElementById("editBMPanel_namePicker") as HTMLInputElement;
  name.focus();
  name.select();
  EventUtils.sendString("Later", dialog);
  box.acceptDialog();
  await waitUntil(async () => !!(await placeOf(`${PAGE}?two`)), "the tabs are bookmarked");
  Assert.deepEqual(
    await placeOf(`${PAGE}?one`),
    ["toolbar", "reading", "Later"],
    "in a folder inside the workspace's own folder",
  );
  Assert.deepEqual(await placeOf(`${PAGE}?two`), ["toolbar", "reading", "Later"], "both tabs");
  Assert.equal(await placeOf(`${PAGE}?mainside`), null, "not another workspace's tab");
  const later = (await PlacesUtils.promiseBookmarksTree(
    (await PlacesUtils.bookmarks.fetch({ url: `${PAGE}?one` }))?.parentGuid,
  )) as BookmarkNode;
  Assert.equal(later.children?.length, 2, "not the start page, which the panel cannot open");
  const folder = await madeFolder("reading");
  Assert.equal(known("reading").bookmarksFolder, folder.guid, "the folder is the workspace's");
  await waitUntil(
    () => shownNoticeText().includes("Later"),
    "the notice says where the folder went",
  );
  Assert.stringContains(shownNoticeText(), "@reading", "naming the workspace's folder");

  await openPanel();
  await waitUntil(() => titles().includes("Later"), "the workspace's panel lists the folder");
  await closePanel();
});

add_task(async function a_cancelled_bookmark_all_tabs_leaves_no_folder_behind() {
  await create("idle");
  await loadPage("three");
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  await loadPage("four");
  const { box } = await bookmarkAllTabsDialog();
  box.cancelDialog();
  await waitUntil(
    async () => !(await toolbarFolder("idle")) && !known("idle").bookmarksFolder,
    "the workspace's folder made for the dialog is gone again",
  );
  Assert.equal(await placeOf(`${PAGE}?three`), null, "nothing bookmarked");
});

add_task(async function bookmark_all_tabs_refuses_where_bookmarks_toml_puts_it_back() {
  const ops = ChromeUtils.importESModule("chrome://browser/content/vimma/host/bookmark-ops.mjs");
  // browser.js: the window's box for tab-modal dialogs such as the bookmark one.
  const dialogOpen = () =>
    (window as unknown as { gDialogBox: { isOpen: boolean } }).gDialogBox.isOpen;
  await switchTo("reading");
  const folder = await madeFolder("reading");
  const before = (await PlacesUtils.promiseBookmarksTree(folder.guid)) as BookmarkNode;
  // As bookmarks.toml mirrors a table under write_back = "vimma": Vimma's keys write, Firefox's
  // dialogs are put back.
  ops.setMirroredFolders(new Set([folder.guid]), ops.MIRRORED_REFUSAL, async () => ({
    error: "not written in this test",
  }));
  try {
    await runCommandLine("bookmark_all_tabs");
    await waitUntil(() => shownNoticeText() === ops.OUTSIDE_PUT_BACK, "refused, saying why");
    Assert.ok(!dialogOpen(), "no dialog");
    ops.setMirroredFolders(new Set([folder.guid]), "bookmarks.toml is paused", null);
    await runCommandLine("bookmark_all_tabs");
    await waitUntil(() => shownNoticeText() === "bookmarks.toml is paused", "a key's refusal");
    Assert.ok(!dialogOpen(), "no dialog either");
  } finally {
    ops.setMirroredFolders(new Set());
  }
  const after = (await PlacesUtils.promiseBookmarksTree(folder.guid)) as BookmarkNode;
  Assert.equal(after.children?.length, before.children?.length, "nothing added");
});

add_task(async function the_link_survives_a_restart() {
  const path = PathUtils.join(PathUtils.profileDir, "vimma-workspaces-bookmarks-test.json");
  files.push(path, `${path}.bak`, `${path}.tmp`);
  const first = new WorkspaceStoreImpl({ path });
  await first.init();
  const id = first.definitions.workspaces[0].id;
  const folder = await madeFolder("work");
  first.setBookmarksFolder(id, folder.guid);
  await first.finalize();
  const second = new WorkspaceStoreImpl({ path });
  await second.init();
  Assert.equal(
    second.definitions.workspaces[0].bookmarksFolder,
    folder.guid,
    "the folder's guid is read back after a restart",
  );
  await second.finalize();
});
