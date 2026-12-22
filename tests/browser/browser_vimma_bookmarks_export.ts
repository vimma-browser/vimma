/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmarks-file.md, Behaviour 17 and Delivery slice 4: `:bookmarks export`
// writes Places' workspace folders as a new bookmarks.toml (0600) and opens it; it never replaces
// an existing file without `!`, which asks and keeps the old file as bookmarks.toml.bak; a
// private window exports nothing; Tab completes `export`, `export!` and `forget` while the
// feature is on.

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil, runCommandLine, shownNoticeText, shownPromptText -- from head.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

// Each question waits out its 1 s key settle, and the file holds many of them.
requestLongerTimeout(3);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");

const { toolbarGuid, menuGuid, unfiledGuid } = PlacesUtils.bookmarks;
const dir = PathUtils.join(PathUtils.tempDir, `vimma-bookmarks-export-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
const bookmarksFile = PathUtils.join(dir, "bookmarks.toml");
const backupFile = PathUtils.join(dir, "bookmarks.toml.bak");
const backup2 = PathUtils.join(dir, "bookmarks.toml.bak.2");
const backup3 = PathUtils.join(dir, "bookmarks.toml.bak.3");
const mirror = ConfigHost.bookmarksFile;
const SECOND = "export two";

/**
 * A node of PlacesUtils.promiseBookmarksTree: the fields read here.
 */
type Node = {
  guid: string;
  typeCode?: number;
  title?: string;
  uri?: string;
  children?: Node[];
};

const promptEl = () => document.getElementById("vimma-rename");
const promptOpen = () => !!promptEl() && !(promptEl() as HTMLElement).hidden;
const cmdInput = () => document.querySelector("#vimma-cmdline input") as HTMLInputElement;
const options = () => [...document.querySelectorAll("#vimma-cmdline [role=option]")];

/** The window's workspaces. */
const liveWorkspaces = () => WindowWorkspaces.get(window) as LiveWorkspaces;

/** The name of the workspace this window shows. */
function activeName() {
  const def = WorkspaceStore.definitions.workspaces.find(
    (d) => d.id === liveWorkspaces().model.active,
  );
  return (def as { name: string }).name;
}

/** Opens the command line and types `line` without running it. */
async function typeCommand(line: string) {
  await focusContent(gBrowser.selectedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
}

/**
 * Waits out the moment a question ignores keys for after it shows (1 s, BookmarksFile's
 * ASK_SETTLE_MS): no state shows its end, so this is a wait for a time-based rule.
 */
function pastSettle() {
  return new Promise((r) => setTimeout(r, 1200));
}

/** Runs a program on PATH and checks it succeeded. */
async function sh(name: string, args: string[]) {
  const proc = await Subprocess.call({
    command: await Subprocess.pathSearch(name),
    arguments: args,
  });
  Assert.equal((await proc.wait()).exitCode, 0, `${name} ${args.join(" ")}`);
}

/**
 * Waits for an export's notice and for the file's tab it opens to load: focusing that tab
 * mid-load, for the next command, loses the focus query.
 */
async function untilWritten(msg: string) {
  await waitUntil(() => shownNoticeText().startsWith("bookmarks.toml written"), msg);
  const shown = `view-source:${PathUtils.toFileURI(bookmarksFile)}`;
  await waitUntil(
    () =>
      gBrowser.selectedBrowser.currentURI.spec === shown &&
      !gBrowser.selectedBrowser.webProgress?.isLoadingDocument,
    "the file's tab has loaded",
  );
}

/** `:bookmarks export!`, then `y` once the question takes keys; waits for its notice. */
async function exportBang() {
  await runCommandLine("bookmarks export!");
  await waitUntil(() => promptOpen(), "export! asks");
  await pastSettle();
  EventUtils.synthesizeKey("y");
  await untilWritten("replaced after y");
}

/** Waits until the mirror has made the top-level toolbar folder `name`. */
async function untilTopFolder(name: string) {
  await waitUntil(async () => {
    const bar = (await PlacesUtils.promiseBookmarksTree(toolbarGuid)) as Node;
    return (bar.children ?? []).some((c) => c.typeCode === 2 && c.title === name);
  }, `the mirror made ${name}`);
  await mirror.settledRuns();
}

/** Removes every bookmark these tests made, the files, and drops the mirror's base. */
async function reset() {
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
  await mirror.forget();
  await IOUtils.remove(bookmarksFile, { ignoreAbsent: true });
  for (const c of await IOUtils.getChildren(dir)) {
    if (PathUtils.filename(c).startsWith("bookmarks.toml.bak")) {
      await IOUtils.remove(c, { recursive: true, ignoreAbsent: true });
    }
  }
  await IOUtils.writeUTF8(configFile, "");
  await ConfigHost.reload();
  await mirror.forget();
  for (const parent of [toolbarGuid, menuGuid, unfiledGuid]) {
    const tree = (await PlacesUtils.promiseBookmarksTree(parent)) as Node;
    for (const c of tree.children ?? []) await PlacesUtils.bookmarks.remove(c.guid);
  }
  await mirror.settledRuns();
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
}

/**
 * Two workspaces' folders at the toolbar's top (linked by name, bookmarks decision 11), a loose
 * toolbar bookmark and one in the Menu, which an export leaves out.
 */
async function twoWorkspaces() {
  const name = activeName();
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [
      {
        title: name,
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        children: [
          { title: "Calendar", url: "https://calendar.example.com" },
          {
            title: "docs",
            type: PlacesUtils.bookmarks.TYPE_FOLDER,
            children: [
              { title: "Vimma guide", url: "https://vimma.dev/docs" },
              { type: PlacesUtils.bookmarks.TYPE_SEPARATOR },
              { title: "Firefox source", url: "https://searchfox.org/" },
            ],
          },
          { title: "", url: "https://untitled.example/" },
        ],
      },
      {
        title: SECOND,
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        children: [
          { title: "Cart", url: "https://shop.example/cart" },
          { title: "tool", url: "javascript:void(document.title)" },
        ],
      },
      { title: "loose", url: "https://loose.example/" },
    ],
  });
  await PlacesUtils.bookmarks.insert({
    parentGuid: menuGuid,
    url: "https://menu.example/",
    title: "menu",
  });
  return name;
}

add_task(async function setup() {
  await liveWorkspaces().ready;
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["vimma.config.pollMs", 100],
      ["vimma.bookmarks.settleMs", 50],
      ["vimma.bookmarks.burstMs", 200],
    ],
  });
  const second = WorkspaceStore.newWorkspace(SECOND);
  registerCleanupFunction(async () => {
    await reset();
    await WorkspaceStore.deleteWorkspace(second.id, { confirmed: true });
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
  await reset();
});

add_task(async function export_writes_one_table_per_workspace_and_opens_it() {
  const name = await twoWorkspaces();
  const tabs = gBrowser.tabs.length;
  await runCommandLine("bookmarks export");
  await untilWritten("export says so");
  Assert.equal(
    shownNoticeText(),
    `bookmarks.toml written: 6 bookmarks in ${JSON.stringify(name)}, ${JSON.stringify(
      SECOND,
    )}; left out: 2 outside workspace folders; 1 renamed in Firefox to match`,
    "what was written, left out and renamed",
  );
  const text = await IOUtils.readUTF8(bookmarksFile);
  const header = (n: string) =>
    /^[A-Za-z0-9_-]+$/.test(n) ? `[bookmarks.${n}]` : `[bookmarks.${JSON.stringify(n)}]`;
  Assert.stringContains(
    text,
    [
      header(name),
      '"Calendar" = "https://calendar.example.com/"',
      '"docs/Vimma guide" = "https://vimma.dev/docs"',
      '"docs/Firefox source" = "https://searchfox.org/"',
      '"https:\\\\/\\\\/untitled.example\\\\/" = "https://untitled.example/"',
      "",
      header(SECOND),
      '"Cart" = "https://shop.example/cart"',
      '"tool" = "javascript:void(document.title)"',
      "",
    ].join("\n"),
    "one table per workspace, in Places order, a bookmarklet included",
  );
  Assert.ok(!text.includes("loose") && !text.includes("menu"), "nothing outside them");
  Assert.equal((await IOUtils.stat(bookmarksFile)).permissions, 0o600, "created 0600");
  await waitUntil(() => gBrowser.tabs.length === tabs + 1, "opened in a tab");
  const shown = `view-source:${PathUtils.toFileURI(bookmarksFile)}`;
  await waitUntil(
    () => gBrowser.selectedBrowser.currentURI.spec === shown,
    "read-only, as :config opens config.toml",
  );
  // The mirror then reads the file: nothing changes in Places but the written name, and nothing
  // is asked (the folders hold exactly what the file does).
  // The export's notice comes after the mirror's run of the new file, so that run is done.
  await mirror.settledRuns();
  Assert.ok(!promptOpen(), "no question");
  const untitled = await PlacesUtils.bookmarks.fetch({ url: "https://untitled.example/" });
  Assert.equal(untitled?.title, "https://untitled.example/", "Places got the written name");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "the mirror wrote nothing more");
  Assert.ok(
    !!(await PlacesUtils.bookmarks.fetch({ url: "javascript:void(document.title)" })),
    "the bookmarklet stays in Places, though bookmarklets are off",
  );
  await reset();
});

add_task(async function a_data_bookmark_is_left_out_and_never_deleted() {
  const name = activeName();
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [
      {
        title: name,
        type: PlacesUtils.bookmarks.TYPE_FOLDER,
        children: [
          { title: "page", url: "data:text/html,<b>x</b>" },
          { title: "a", url: "https://a.example/" },
        ],
      },
    ],
  });
  await runCommandLine("bookmarks export");
  await untilWritten("export says so");
  Assert.stringContains(shownNoticeText(), "1 data: URL", "the data: bookmark is counted");
  Assert.ok(!(await IOUtils.readUTF8(bookmarksFile)).includes("data:"), "and not written");
  // The mirror's first run then asks before it deletes what the file lacks (Behaviour 18).
  await waitUntil(() => promptOpen(), "the takeover asks");
  Assert.stringContains(shownPromptText(), "delete its 1 bookmark the file lacks? y/N", "about it");
  await pastSettle();
  EventUtils.synthesizeKey("n");
  await mirror.settledRuns();
  Assert.ok(
    !!(await PlacesUtils.bookmarks.fetch({ url: "data:text/html,<b>x</b>" })),
    "n keeps it in Places",
  );
  await reset();
});

add_task(async function export_refuses_an_existing_file_and_export_bang_replaces_it_after_yes() {
  const name = await twoWorkspaces();
  const old = '[bookmarks.old]\n"x" = "https://x.example/"\n';
  await IOUtils.writeUTF8(bookmarksFile, old);
  await IOUtils.setPermissions(bookmarksFile, 0o640);
  await untilTopFolder("old");

  await runCommandLine("bookmarks export");
  await waitUntil(() => shownNoticeText().includes("exists"), "refused");
  Assert.equal(
    shownNoticeText(),
    'bookmarks.toml exists (1 bookmark in "old"); :bookmarks export! replaces it',
    "says what ! replaces",
  );
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), old, "untouched without !");

  await runCommandLine("bookmarks export!");
  await waitUntil(() => promptOpen(), "export! asks");
  Assert.equal(
    shownPromptText(),
    'replace bookmarks.toml (1 bookmark in "old") with 7 bookmarks from Firefox, keeping the old file as bookmarks.toml.bak? y/N',
    "the question says what it replaces",
  );
  await pastSettle();
  EventUtils.synthesizeKey("n");
  await waitUntil(() => shownNoticeText().includes("kept"), "n keeps it");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), old, "untouched after n");
  Assert.ok(!(await IOUtils.exists(backupFile)), "and no backup");

  await runCommandLine("bookmarks export!");
  await waitUntil(() => promptOpen(), "asked again");
  await pastSettle();
  EventUtils.synthesizeKey("y");
  await untilWritten("replaced after y");
  Assert.stringContains(
    shownNoticeText(),
    "the old file is bookmarks.toml.bak",
    "the notice says where the old file is",
  );
  const text = await IOUtils.readUTF8(bookmarksFile);
  Assert.stringContains(text, '"Calendar" = "https://calendar.example.com/"', "the export");
  // The mirrored table has no workspace, yet its folder is exported: a table left out would
  // make the mirror delete its bookmarks.
  Assert.stringContains(text, '[bookmarks.old]\n"x" = "https://x.example/"\n', "old stays");
  Assert.equal(await IOUtils.readUTF8(backupFile), old, "and kept in the backup");
  Assert.equal((await IOUtils.stat(backupFile)).permissions, 0o600, "the backup is 0600");
  Assert.equal((await IOUtils.stat(bookmarksFile)).permissions, 0o640, "its mode kept");
  Assert.ok(name, "exported the start workspace");
  await reset();
});

add_task(async function a_file_changed_while_export_bang_asks_is_not_replaced() {
  await twoWorkspaces();
  const old = '[bookmarks.old]\n"x" = "https://x.example/"\n';
  await IOUtils.writeUTF8(bookmarksFile, old);
  await untilTopFolder("old");
  await runCommandLine("bookmarks export!");
  await waitUntil(() => promptOpen(), "export! asks");
  const edited = `${old}"y" = "https://y.example/"\n`;
  await IOUtils.writeUTF8(bookmarksFile, edited);
  await pastSettle();
  EventUtils.synthesizeKey("y");
  await waitUntil(() => shownNoticeText().includes("changed meanwhile"), "refused after y");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), edited, "the edit is kept");
  Assert.ok(!(await IOUtils.exists(backupFile)), "and no backup is written for no replace");
  await reset();
});

add_task(async function a_private_window_does_not_export() {
  await twoWorkspaces();
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  Assert.equal(
    await ConfigHost.bookmarksExport(priv, false),
    "bookmarks.toml is not written from a private window",
    "export refuses there",
  );
  Assert.ok(!(await IOUtils.exists(bookmarksFile)), "no file");
  await BrowserTestUtils.closeWindow(priv);
  await reset();
});

add_task(async function tab_completes_export_and_forget_while_the_feature_is_on() {
  await typeCommand("bookmarks ");
  await waitUntil(() => options().length >= 3, "the words are listed");
  Assert.deepEqual(
    options().map((o) => (o as HTMLElement).dataset.value),
    ["bookmarks export", "bookmarks export!", "bookmarks forget"],
    "export, export! and forget",
  );
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(cmdInput().value, "bookmarks export", "Tab completes the first");
  EventUtils.synthesizeKey("KEY_Escape");

  await reset();
});

add_task(async function export_bang_twice_keeps_every_older_file_in_a_backup() {
  // The Places change between the two exports stays out of the file: under "all" (the default)
  // it would be written to the file first, and the second export would replace nothing new.
  await IOUtils.writeUTF8(configFile, '[bookmarks]\nwrite_back = "vimma"\n');
  await ConfigHost.reload();
  await twoWorkspaces();
  const hand =
    '# by hand\n[bookmarks.old]\n"x" = "https://x.example/"\n"tool" = "javascript:void(1)"\n';
  await IOUtils.writeUTF8(bookmarksFile, hand);
  await untilTopFolder("old");
  await exportBang();
  const first = await IOUtils.readUTF8(bookmarksFile);
  Assert.equal(await IOUtils.readUTF8(backupFile), hand, "the hand-written file is kept");
  // A second export! of a changed Places: the first backup stays, the replaced export gets its own.
  await PlacesUtils.bookmarks.insert({
    parentGuid: (await PlacesUtils.bookmarks.fetch({ url: "https://shop.example/cart" }))
      ?.parentGuid as string,
    url: "https://new.example/",
    title: "new",
  });
  await exportBang();
  Assert.equal(await IOUtils.readUTF8(backupFile), hand, "still in the first backup");
  Assert.equal(await IOUtils.readUTF8(backup2), first, "the first export in the next one");
  Assert.stringContains(
    shownNoticeText(),
    "the old file is bookmarks.toml.bak.2",
    "the notice names it",
  );
  // Nothing changed since: the newest backup already holds the text, so none is added.
  const second = await IOUtils.readUTF8(bookmarksFile);
  await runCommandLine("bookmarks export!");
  await waitUntil(() => promptOpen(), "asked a third time");
  Assert.stringContains(
    shownPromptText(),
    "already in bookmarks.toml.bak.2",
    "it names that backup",
  );
  await pastSettle();
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !promptOpen(), "closed");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), second, "Esc replaces nothing");
  Assert.ok(!(await IOUtils.exists(backup3)), "and writes no backup");
  await reset();
});

add_task(async function a_backup_is_a_new_0600_file_beside_a_fifo_or_a_wider_backup() {
  await twoWorkspaces();
  const old = '[bookmarks.old]\n"x" = "https://x.example/"\n';
  await IOUtils.writeUTF8(bookmarksFile, old);
  await untilTopFolder("old");
  await sh("mkfifo", [backupFile]);
  await IOUtils.writeUTF8(backup2, "someone else's");
  await IOUtils.setPermissions(backup2, 0o644);
  await exportBang();
  Assert.equal(await IOUtils.readUTF8(backup3), old, "the backup takes the next free name");
  Assert.equal((await IOUtils.stat(backup3)).permissions, 0o600, "0600, whatever others are");
  Assert.equal((await IOUtils.stat(backupFile)).type, "other", "the FIFO is left as it is");
  Assert.equal(await IOUtils.readUTF8(backup2), "someone else's", "and the older backup");
  await reset();
});

add_task(async function a_failed_replace_after_the_backup_keeps_the_file() {
  await twoWorkspaces();
  const old = '[bookmarks.old]\n"x" = "https://x.example/"\n';
  await IOUtils.writeUTF8(bookmarksFile, old);
  await untilTopFolder("old");
  const original = mirror.writeFile as NonNullable<typeof mirror.writeFile>;
  mirror.writeFile = async (path, compute) =>
    path === bookmarksFile ? { error: "disk full (test)" } : original(path, compute);
  try {
    await runCommandLine("bookmarks export!");
    await waitUntil(() => promptOpen(), "export! asks");
    await pastSettle();
    EventUtils.synthesizeKey("y");
    await waitUntil(() => shownNoticeText().includes("disk full (test)"), "the failure is said");
  } finally {
    mirror.writeFile = original;
  }
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), old, "the file is as it was");
  Assert.equal(await IOUtils.readUTF8(backupFile), old, "its backup is an extra copy");
  // Again, now working: the backup already holds the text, so no second copy is made.
  await exportBang();
  Assert.ok(!(await IOUtils.exists(backup2)), "no second backup of the same text");
  Assert.stringContains(shownNoticeText(), "bookmarks.toml.bak", "the notice names the backup");
  await reset();
});

add_task(async function export_works_under_write_back_none() {
  await IOUtils.writeUTF8(configFile, '[bookmarks]\nwrite_back = "none"\n');
  await ConfigHost.reload();
  await twoWorkspaces();
  await runCommandLine("bookmarks export");
  await untilWritten("export says so");
  Assert.stringContains(
    await IOUtils.readUTF8(bookmarksFile),
    '"Cart" = "https://shop.example/cart"',
    "written: export is a command, not a change write_back governs",
  );
  await reset();
});

add_task(async function the_export_bang_question_ignores_a_key_typed_as_it_appears() {
  await twoWorkspaces();
  const old = '[bookmarks.old]\n"x" = "https://x.example/"\n';
  await IOUtils.writeUTF8(bookmarksFile, old);
  await untilTopFolder("old");
  await runCommandLine("bookmarks export!");
  await waitUntil(() => promptOpen(), "export! asks");
  EventUtils.synthesizeKey("y");
  Assert.ok(promptOpen(), "a y typed as it shows is not the answer");
  await pastSettle();
  EventUtils.synthesizeKey("n");
  await waitUntil(() => shownNoticeText().includes("kept"), "the answer after the settle counts");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), old, "nothing replaced");
  await reset();
});

// Behaviour 12 for an export: nothing a private window made or changed is written, by any of
// the routes an export reads Places on.

const MIRRORED = [
  "[bookmarks.kept]",
  '"docs/Guide" = "https://vimma.dev/docs"',
  '"Calendar" = "https://calendar.example.com/"',
  '"Mail" = "https://mail.example.com/"',
  "",
].join("\n");
const FROM_PRIVATE = /secret|private\.example/;

/** Runs `fn` with a private window focused, so that its changes count as that window's. */
async function inPrivate(fn: () => Promise<void>) {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  try {
    await fn();
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
}

/** Until everything a change started has run: no burst or settle waiting, and the queue idle. */
async function quiet() {
  const idle = () => mirror.burstTimer === null && mirror.settleTimer === null;
  await waitUntil(idle, "no burst or settle waiting");
  await mirror.tick(true);
  await mirror.settledRuns();
  await waitUntil(idle, "and none after the run");
  await mirror.settledRuns();
}

/** The guid of the top-level toolbar folder `name`. */
async function topFolderGuid(name: string) {
  const bar = (await PlacesUtils.promiseBookmarksTree(toolbarGuid)) as Node;
  return ((bar.children ?? []).find((c) => c.title === name) as Node).guid;
}

/** The titles of the bookmarks of `url`. */
async function titlesOf(url: string) {
  const titles: string[] = [];
  await PlacesUtils.bookmarks.fetch({ url }, (b: { title: string }) => titles.push(b.title));
  return titles;
}

add_task(async function export_bang_leaves_out_a_bookmark_a_private_window_made() {
  await IOUtils.writeUTF8(bookmarksFile, MIRRORED);
  await untilTopFolder("kept");
  const kept = await topFolderGuid("kept");
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.insert({
      parentGuid: kept,
      url: "https://private.example/",
      title: "secret",
    });
    await quiet();
  });
  Assert.equal(mirror.base?.local?.length, 1, "a run listed it as a private window's");
  Assert.ok(!FROM_PRIVATE.test(await IOUtils.readUTF8(bookmarksFile)), "and wrote none of it");

  await exportBang();
  const text = await IOUtils.readUTF8(bookmarksFile);
  Assert.ok(!FROM_PRIVATE.test(text), `the export writes none of it: ${JSON.stringify(text)}`);
  Assert.stringContains(text, '"Mail" = "https://mail.example.com/"', "the other lines are");
  Assert.stringContains(
    shownNoticeText(),
    "1 made or changed in a private window",
    "and the notice counts what it left out",
  );
  await quiet();
  Assert.ok(!FROM_PRIVATE.test(await IOUtils.readUTF8(bookmarksFile)), "nor does the run after");
  Assert.deepEqual(await titlesOf("https://private.example/"), ["secret"], "Firefox keeps it");
  await reset();
});

for (const mode of [null, "vimma", "none"]) {
  add_task(async function export_bang_of_a_file_with_an_error_writes_no_private_change() {
    await IOUtils.writeUTF8(configFile, mode ? `[bookmarks]\nwrite_back = "${mode}"\n` : "");
    await ConfigHost.reload();
    const outside = await PlacesUtils.bookmarks.insert({
      parentGuid: unfiledGuid,
      url: "https://private.example/moved",
      title: "elsewhere",
    });
    await IOUtils.writeUTF8(bookmarksFile, MIRRORED);
    await untilTopFolder("kept");
    const kept = await topFolderGuid("kept");
    // The file stops reading, so no run handles what follows: export! is the way to repair it.
    await IOUtils.writeUTF8(bookmarksFile, `${MIRRORED}broken\n`);
    await quiet();
    Assert.equal(mirror.paused?.why, "error", `${mode}: the file is paused`);
    const mail = (await PlacesUtils.bookmarks.fetch({ url: "https://mail.example.com/" })) as {
      guid: string;
    };
    await inPrivate(async () => {
      await PlacesUtils.bookmarks.update({ guid: mail.guid, title: "secret title" });
      await PlacesUtils.bookmarks.insert({
        parentGuid: kept,
        url: "https://private.example/new",
        title: "secret new",
      });
      await PlacesUtils.bookmarks.update({ guid: outside.guid, parentGuid: kept, index: 0 });
    });

    await exportBang();
    const text = await IOUtils.readUTF8(bookmarksFile);
    Assert.ok(!FROM_PRIVATE.test(text), `${mode}: none of it is written: ${JSON.stringify(text)}`);
    Assert.stringContains(
      text,
      '"Mail" = "https://mail.example.com/"',
      `${mode}: the renamed bookmark is written as its line had it`,
    );
    await quiet();
    await quiet();
    const after = await IOUtils.readUTF8(bookmarksFile);
    Assert.ok(!FROM_PRIVATE.test(after), `${mode}: nor by the run after: ${JSON.stringify(after)}`);
    for (const c of await IOUtils.getChildren(dir)) {
      if (!PathUtils.filename(c).startsWith("bookmarks.toml.bak")) continue;
      Assert.ok(!FROM_PRIVATE.test(await IOUtils.readUTF8(c)), `${mode}: nor into a backup`);
    }
    // What a private window added stays in Firefox under "all"; under the other values the run
    // puts it back as it does every change made in Firefox (Behaviour 14).
    Assert.equal(
      (await titlesOf("https://private.example/new")).length,
      mode ? 0 : 1,
      `${mode}: Firefox has the added bookmark as the mirror leaves it`,
    );
    Assert.deepEqual(
      await titlesOf("https://mail.example.com/"),
      ["Mail"],
      `${mode}: and the rename is put back`,
    );
    await reset();
  });
}

/**
 * A quit and a start while the file has an error and a private window's rename waits in the
 * profile: `act` runs after the start, before Places is ready and the marks are read again.
 * Returns once `act` has ended and the start has finished.
 */
async function afterARestart(act: (ready: () => void) => Promise<void>) {
  await IOUtils.writeUTF8(bookmarksFile, MIRRORED);
  await untilTopFolder("kept");
  await IOUtils.writeUTF8(bookmarksFile, `${MIRRORED}broken\n`);
  await quiet();
  Assert.equal(mirror.paused?.why, "error", "the file is paused");
  const mail = (await PlacesUtils.bookmarks.fetch({ url: "https://mail.example.com/" })) as {
    guid: string;
  };
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.update({ guid: mail.guid, title: "secret title" });
  });
  await mirror.privateSaved;
  const init = mirror.initComplete;
  let release: () => void = () => {};
  mirror.deactivate();
  mirror.initComplete = () => new Promise<void>((r) => (release = r));
  mirror.activate();
  try {
    await act(() => release());
  } finally {
    mirror.initComplete = init;
    release();
    await mirror.settledRuns();
  }
  return mail.guid;
}

add_task(async function export_bang_right_after_a_start_waits_for_the_kept_marks() {
  await afterARestart(async (ready) => {
    const said = mirror.exportFile(window, true);
    await mirror.settledRuns();
    Assert.ok(!promptOpen(), "nothing is asked before the start has read what the profile kept");
    ready();
    await waitUntil(() => promptOpen(), "export! asks once it has");
    await pastSettle();
    EventUtils.synthesizeKey("y");
    Assert.stringContains(await said, "bookmarks.toml written", "and writes");
  });
  const text = await IOUtils.readUTF8(bookmarksFile);
  Assert.ok(!FROM_PRIVATE.test(text), `none of the rename is written: ${JSON.stringify(text)}`);
  Assert.stringContains(text, '"Mail" = "https://mail.example.com/"', "its line is");
  await reset();
});

add_task(async function forget_right_after_a_start_waits_for_the_kept_marks() {
  let done = false;
  const mail = await afterARestart(async (ready) => {
    const said = mirror.forget().then((s: string) => {
      done = true;
      return s;
    });
    await mirror.settledRuns();
    Assert.ok(!done, "nothing is forgotten before the start has read what the profile kept");
    ready();
    Assert.stringContains(await said, "forgotten", "forget goes on once it has");
  });
  Assert.deepEqual(mirror.base?.local, [mail], "the renamed bookmark is listed as a private one");
  await reset();
});
