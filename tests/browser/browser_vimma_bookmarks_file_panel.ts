/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmarks-file.md, Behaviour 12: Firefox's bookmark editors save after the
// user is done with them, which can be after another window took the focus. The bookmark panel
// of the star saves once it is hidden, and it is hidden when its window loses the focus; the
// Library saves a field when the field loses the focus; the properties dialog saves after it
// closed. A change saved by a private window's editor counts as the private window's, whichever
// window is focused when it lands, so it is never written to bookmarks.toml.

"use strict";

/* global PlacesUIUtils -- a browser window's own (browser.js) */
/* global waitUntil -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

const { toolbarGuid, menuGuid, unfiledGuid } = PlacesUtils.bookmarks;
const dir = PathUtils.join(PathUtils.tempDir, `vimma-bookmarks-panel-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
const bookmarksFile = PathUtils.join(dir, "bookmarks.toml");
const mirror = ConfigHost.bookmarksFile;

const GUIDE = "https://example.com/guide";
const FILE = `[bookmarks.work]\n"Guide" = "${GUIDE}"\n"Mail" = "https://example.com/mail"\n`;
const SECRET = "Private name";

type Node = { guid: string; typeCode?: number; title?: string; children?: Node[] };
type Panel = XULPopupElement & { state: string };
type EditOverlay = {
  initialized: boolean;
  itemGuid?: string;
  _paneInfo?: { itemGuid?: string } | null;
};
type PlacesWindow = Window & {
  StarUI: { panel: Panel; _cancelOnPopupHidden: boolean };
  BookmarkingUI: { status: number; STATUS_STARRED: number; star: XULElement };
  gBrowser: Tabbrowser;
  PlacesCommandHook: { showPlacesOrganizer(item: string): void };
  gEditItemOverlay: EditOverlay;
};
type LibraryWindow = Window & {
  PlacesOrganizer: {
    selectLeftPaneBuiltIn(item: string): void;
    _places: { selectItems(guids: string[]): void };
  };
  ContentTree: { view: { selectItems(guids: string[]): void } };
  gEditItemOverlay: EditOverlay;
};

const places = (win: Window) => win as unknown as PlacesWindow;
const nameField = (win: Window) =>
  win.document.getElementById("editBMPanel_namePicker") as HTMLInputElement;

async function workFolder() {
  const bar = (await PlacesUtils.promiseBookmarksTree(toolbarGuid)) as Node;
  return (bar.children ?? []).find((c) => c.typeCode === 2 && c.title === "work") ?? null;
}

async function titleOf(url: string) {
  return (await PlacesUtils.bookmarks.fetch({ url }))?.title;
}

async function guidOf(url: string) {
  return (await PlacesUtils.bookmarks.fetch({ url }))?.guid as string;
}

/** Until everything a change started has run (as browser_vimma_bookmarks_file_outside.ts). */
async function quiet() {
  const idle = () => mirror.burstTimer === null && mirror.settleTimer === null;
  await waitUntil(idle, "no burst or settle waiting");
  await mirror.tick(true);
  await mirror.settledRuns();
  await waitUntil(idle, "and none after the run");
  await mirror.settledRuns();
}

async function reset() {
  await mirror.forget();
  await IOUtils.remove(bookmarksFile, { ignoreAbsent: true });
  await mirror.forget();
  for (const parent of [toolbarGuid, menuGuid, unfiledGuid]) {
    const tree = (await PlacesUtils.promiseBookmarksTree(parent)) as Node;
    for (const c of tree.children ?? []) await PlacesUtils.bookmarks.remove(c.guid);
  }
  await mirror.settledRuns();
  // A private window's bookmark panel that was just hidden still counts for a moment.
  await waitUntil(() => !mirror.privateNow(), "a change counts as a normal window's again");
}

/**
 * `task` under its own name, then reset() however it ended: a task that fails part-way leaves
 * nothing behind for the next task to fail on.
 */
function addTidyTask(task: () => Promise<void>) {
  add_task(
    {
      async [task.name]() {
        try {
          await task();
        } finally {
          await reset();
        }
      },
    }[task.name]!,
  );
}

/** Writes the file and waits until its bookmarks are in Places. */
async function load() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await waitUntil(
    async () => (await titleOf(GUIDE)) === "Guide" && !!(await workFolder()),
    "the file's bookmarks are in Places",
  );
  await quiet();
}

/**
 * Runs `fn`, which makes one of Firefox's editors save `title` for the Guide bookmark, and
 * returns whether the mirror had marked the bookmark as a private window's when the save
 * landed, and every text the mirror wrote from then until all it started has run.
 */
async function saving(title: string, fn: () => Promise<void>) {
  const guid = await guidOf(GUIDE);
  const original = mirror.writeFile as NonNullable<typeof mirror.writeFile>;
  const written: string[] = [];
  const recorded: typeof original = async (path, compute) => {
    const r = await original(path, compute);
    if (!("error" in r) && r.text !== null) written.push(r.text);
    return r;
  };
  mirror.writeFile = recorded;
  const seen: { marked: boolean | null } = { marked: null };
  // Added after the mirror's listener, so it runs after the mirror marked the change.
  const listener = (events: { guid: string; title: string }[]) => {
    if (events.some((e) => e.guid === guid && e.title === title)) {
      seen.marked ??= mirror.privateChanged.has(guid);
    }
  };
  PlacesUtils.observers.addListener(["bookmark-title-changed"], listener);
  try {
    await fn();
    await waitUntil(() => seen.marked !== null, `the editor saved "${title}"`);
    await quiet();
  } finally {
    PlacesUtils.observers.removeListener(["bookmark-title-changed"], listener);
    mirror.writeFile = original;
  }
  return { marked: seen.marked, written };
}

/**
 * Opens the star's bookmark panel in `win` for the Guide bookmark, by its star button in the
 * address bar, on a tab of the bookmark's page. Returns the panel and the tab.
 */
async function openStarPanel(win: Window, keepOpen = false) {
  const { StarUI, BookmarkingUI, gBrowser } = places(win);
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, GUIDE);
  // The star ignores a click while it still fetches whether the page is bookmarked
  // (BookmarkingUI.onStarCommand, browser-places.js).
  await waitUntil(
    () => BookmarkingUI.status === BookmarkingUI.STATUS_STARRED,
    "the star shows that the page is bookmarked",
  );
  // Without a window manager the panel may stay open when its window loses the focus.
  if (keepOpen) StarUI.panel.setAttribute("noautohide", "true");
  else StarUI.panel.removeAttribute("noautohide");
  const shown = BrowserTestUtils.waitForEvent(StarUI.panel, "popupshown");
  BookmarkingUI.star.click();
  await shown;
  await waitUntil(() => places(win).gEditItemOverlay.initialized, "the panel's fields are ready");
  return { panel: StarUI.panel, tab };
}

/** Types `title` into the name field of the editor in `win`, as a user does. */
function typeTitle(win: Window, title: string) {
  const field = nameField(win);
  field.focus();
  field.select();
  EventUtils.sendString(title, win);
}

/** Hides `panel` the way losing the focus does, where the platform did not already. */
async function untilHidden(panel: Panel) {
  info(`after the focus moved the panel is ${panel.state}`);
  if (panel.state === "closed") return;
  const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
  if (panel.state === "open") panel.hidePopup();
  await hidden;
}

async function expectKeptOut(
  { marked, written }: { marked: boolean | null; written: string[] },
  what: string,
) {
  Assert.ok(marked, `${what}: the change is marked as a private window's`);
  Assert.deepEqual(
    written.filter((t) => t.includes(SECRET)),
    [],
    `${what}: the title is never written`,
  );
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, `${what}: bookmarks.toml is unchanged`);
  await waitUntil(async () => (await titleOf(GUIDE)) === "Guide", `${what}: the title is put back`);
}

add_task(async function setup() {
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["vimma.config.pollMs", 100],
      ["vimma.bookmarks.settleMs", 50],
      ["vimma.bookmarks.burstMs", 200],
      // The star's panel hangs from the address bar, which is hidden by default.
      ["vimma.ui.toolbar.hidden", false],
    ],
  });
  await IOUtils.writeUTF8(configFile, "");
  await ConfigHost.reload();
  registerCleanupFunction(async () => {
    await reset();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
  await reset();
  Assert.equal(ConfigHost.config?.bookmarks.writeBack, "all", 'write_back is "all", the default');
});

addTidyTask(async function a_normal_windows_bookmark_panel_change_is_written() {
  await load();
  const { marked, written } = await saving("Handbook", async () => {
    const { panel, tab } = await openStarPanel(window);
    typeTitle(window, "Handbook");
    panel.hidePopup();
    BrowserTestUtils.removeTab(tab);
  });
  Assert.equal(marked, false, "not marked as a private window's");
  Assert.equal(
    written.at(-1),
    FILE.replace('"Guide"', '"Handbook"'),
    "the new title is written to bookmarks.toml",
  );
});

addTidyTask(
  async function a_private_windows_bookmark_panel_saves_after_a_normal_window_is_focused() {
    await load();
    const settleMs = mirror.panelSettleMs;
    const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    try {
      await SimpleTest.promiseFocus(priv);
      // Without the settle time: the save itself is known to be the private window's.
      mirror.panelSettleMs = 0;
      const result = await saving(SECRET, async () => {
        const { panel } = await openStarPanel(priv);
        typeTitle(priv, SECRET);
        // The user clicks into a normal window: the panel is hidden, and saves after that.
        await SimpleTest.promiseFocus(window);
        Assert.equal(Services.focus.activeWindow, window, "the normal window has the focus");
        await untilHidden(panel);
      });
      await expectKeptOut(result, "the star's panel");
    } finally {
      mirror.panelSettleMs = settleMs;
      await BrowserTestUtils.closeWindow(priv);
      await SimpleTest.promiseFocus(window);
    }
  },
);

addTidyTask(
  async function a_change_while_a_private_windows_bookmark_panel_is_open_is_not_written() {
    // The fallback: whatever the panel's save goes through, a change that lands while a private
    // window's bookmark panel is open, or has just closed, counts as that window's.
    await load();
    const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    try {
      await SimpleTest.promiseFocus(priv);
      const { panel } = await openStarPanel(priv, true);
      await SimpleTest.promiseFocus(window);
      Assert.equal(panel.state, "open", "the panel is still open");
      const guid = await guidOf(GUIDE);
      const open = await saving(SECRET, () =>
        PlacesUtils.bookmarks.update({ guid, title: SECRET }).then(() => {}),
      );
      await expectKeptOut(open, "while the panel is open");
      // Hidden without a save of its own, as Escape does: a change that lands within the settle
      // time still counts, however slow the machine is.
      const settleMs = mirror.panelSettleMs;
      mirror.panelSettleMs = 600_000;
      try {
        places(priv).StarUI._cancelOnPopupHidden = true;
        const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
        panel.hidePopup();
        await hidden;
        Assert.equal(panel.state, "closed", "the panel is closed");
        const closed = await saving(SECRET, () =>
          PlacesUtils.bookmarks.update({ guid, title: SECRET }).then(() => {}),
        );
        await expectKeptOut(closed, "just after the panel closed");
      } finally {
        mirror.panelSettleMs = settleMs;
        panel.removeAttribute("noautohide");
      }
    } finally {
      await BrowserTestUtils.closeWindow(priv);
      await SimpleTest.promiseFocus(window);
    }
  },
);

/** Opens the Library from `win` with the Guide bookmark in its details pane. */
async function openLibrary(win: Window) {
  const opened = BrowserTestUtils.domWindowOpenedAndLoaded();
  places(win).PlacesCommandHook.showPlacesOrganizer("BookmarksToolbar");
  const library = (await opened) as unknown as LibraryWindow;
  await SimpleTest.promiseFocus(library);
  const guid = await guidOf(GUIDE);
  library.PlacesOrganizer.selectLeftPaneBuiltIn("BookmarksToolbar");
  library.PlacesOrganizer._places.selectItems([((await workFolder()) as Node).guid]);
  library.ContentTree.view.selectItems([guid]);
  await waitUntil(
    () =>
      library.gEditItemOverlay.initialized && library.gEditItemOverlay._paneInfo?.itemGuid === guid,
    "the Library's details pane shows the bookmark",
  );
  return library;
}

addTidyTask(
  async function a_private_windows_library_field_saves_after_a_normal_window_is_focused() {
    await load();
    const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    await SimpleTest.promiseFocus(priv);
    const library = await openLibrary(priv);
    try {
      const result = await saving(SECRET, async () => {
        typeTitle(library, SECRET);
        // The field saves when it loses the focus, which clicking into a normal window does.
        await SimpleTest.promiseFocus(window);
        Assert.equal(Services.focus.activeWindow, window, "the normal window has the focus");
      });
      await expectKeptOut(result, "the Library");
    } finally {
      await BrowserTestUtils.closeWindow(library);
      await BrowserTestUtils.closeWindow(priv);
      await SimpleTest.promiseFocus(window);
    }
  },
);

addTidyTask(async function a_library_whose_normal_window_closed_still_writes() {
  // The Library outlives the window that opened it; its changes are then judged as any other.
  await load();
  const other = await BrowserTestUtils.openNewBrowserWindow();
  await SimpleTest.promiseFocus(other);
  const library = await openLibrary(other);
  try {
    await BrowserTestUtils.closeWindow(other);
    await SimpleTest.promiseFocus(library);
    const { marked, written } = await saving("Handbook", async () => {
      typeTitle(library, "Handbook");
      await SimpleTest.promiseFocus(window);
    });
    Assert.equal(marked, false, "not marked as a private window's");
    Assert.equal(
      written.at(-1),
      FILE.replace('"Guide"', '"Handbook"'),
      "the new title is written to bookmarks.toml",
    );
  } finally {
    await BrowserTestUtils.closeWindow(library);
    await SimpleTest.promiseFocus(window);
  }
});

addTidyTask(
  async function a_private_windows_bookmark_dialog_saves_after_a_normal_window_is_focused() {
    await load();
    const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    try {
      await SimpleTest.promiseFocus(priv);
      const bookmark = await PlacesUtils.bookmarks.fetch({ url: GUIDE });
      const node = await PlacesUIUtils.promiseNodeLikeFromFetchInfo(bookmark);
      const dialogOpen = BrowserTestUtils.promiseAlertDialogOpen(
        null,
        "chrome://browser/content/places/bookmarkProperties.xhtml",
        { isSubDialog: true },
      );
      // As "Edit Bookmark…" of a bookmark's menu in the sidebar or the toolbar does.
      const saved = PlacesUIUtils.showBookmarkDialog({ action: "edit", node }, priv);
      const dialog = (await dialogOpen) as Window & { gEditItemOverlay: EditOverlay };
      const box = dialog.document.querySelector("dialog") as unknown as {
        getButton(type: string): XULElement & { disabled: boolean };
        acceptDialog(): void;
      };
      // The dialog enables its button once its fields are filled in (bookmarkProperties.js).
      await waitUntil(
        () => dialog.gEditItemOverlay.initialized && !box.getButton("accept").disabled,
        "the dialog is ready",
      );
      const result = await saving(SECRET, async () => {
        typeTitle(dialog, SECRET);
        // The dialog saves after it closed; the focus is in a normal window by then.
        await SimpleTest.promiseFocus(window);
        Assert.equal(Services.focus.activeWindow, window, "the normal window has the focus");
        box.acceptDialog();
        await saved;
      });
      await expectKeptOut(result, "the properties dialog");
    } finally {
      await BrowserTestUtils.closeWindow(priv);
      await SimpleTest.promiseFocus(window);
    }
  },
);
