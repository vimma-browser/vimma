/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmarks-file.md, Delivery slice 3: with `[bookmarks] write_back = "all"`
// (the default), a change made outside Vimma's keys in a mirrored folder (the Library, Sync, an
// import) is written to bookmarks.toml a burst later, as one edit that keeps comments; a large
// removal asks first and `n` puts the bookmarks back; a guid Sync's dedupe changes keeps the item
// mirrored; when both sides changed one bookmark the file wins, and three put-backs in ten
// minutes pause the table; a private window's change is not written. Also #1347: a move out of
// the file never loses its bookmark when the file or the base cannot follow.

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global PlacesObservers, PlacesBookmarkGuid -- chrome-only Places WebIDL in a browser window */
/* global waitUntil, shownNoticeText, shownPromptText -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

const { toolbarGuid, menuGuid, unfiledGuid } = PlacesUtils.bookmarks;
const SYNC = PlacesUtils.bookmarks.SOURCES.SYNC;
const dir = PathUtils.join(PathUtils.tempDir, `vimma-bookmarks-outside-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
const bookmarksFile = PathUtils.join(dir, "bookmarks.toml");
const mirror = ConfigHost.bookmarksFile;

type Node = {
  guid: string;
  typeCode?: number;
  title?: string;
  uri?: string;
  children?: Node[];
};

/** The top-level toolbar folder titled `name`, or null. */
async function topFolder(name: string) {
  const bar = (await PlacesUtils.promiseBookmarksTree(toolbarGuid)) as Node;
  return (bar.children ?? []).find((c) => c.typeCode === 2 && c.title === name) ?? null;
}

function contents(node: Node | null | undefined): unknown[] {
  return (node?.children ?? []).map((c) =>
    c.typeCode === 3
      ? "---"
      : c.typeCode === 2
        ? { [`${c.title}/`]: contents(c) }
        : `${c.title} ${c.uri}`,
  );
}

async function folderContents(name: string) {
  const f = await topFolder(name);
  return f ? contents(await PlacesUtils.promiseBookmarksTree(f.guid)) : null;
}

async function untilFolder(name: string, expected: unknown[], msg: string) {
  const want = JSON.stringify(expected);
  let last = "";
  await waitUntil(async () => {
    last = JSON.stringify(await folderContents(name));
    return last === want;
  }, msg).catch((e) => {
    Assert.equal(last, want, msg);
    throw e;
  });
  Assert.ok(true, msg);
}

/** Waits until bookmarks.toml reads `text`. */
async function untilText(text: string, msg: string) {
  let last = "";
  await waitUntil(async () => {
    last = await IOUtils.readUTF8(bookmarksFile);
    return last === text;
  }, msg).catch((e) => {
    Assert.equal(last, text, msg);
    throw e;
  });
  Assert.ok(true, msg);
}

/** The guid of the bookmark of `url`. */
async function guidOf(url: string) {
  return (await PlacesUtils.bookmarks.fetch({ url }))?.guid as string;
}

const promptEl = () => document.getElementById("vimma-rename");
const promptOpen = () => !!promptEl() && !(promptEl() as HTMLElement).hidden;
const errorSegment = () =>
  document.getElementById("vimma-statusbar")?.querySelector('[data-segment="error"]')
    ?.textContent ?? "";

/** Answers the mirror's question with `key`, after the moment it ignores keys for. */
async function answer(key: string) {
  await new Promise((r) => setTimeout(r, 1200));
  EventUtils.synthesizeKey(key);
}

/**
 * Until everything a change started has run: no burst or settle waiting, the file read once
 * more (a forced run, which changes nothing that is already in agreement), and the queue idle.
 */
async function quiet() {
  const idle = () => mirror.burstTimer === null && mirror.settleTimer === null;
  await waitUntil(idle, "no burst or settle waiting");
  await mirror.tick(true);
  await mirror.settledRuns();
  await waitUntil(idle, "and none after the run");
  await mirror.settledRuns();
}

/**
 * Makes `fn`'s changes as one burst, as changes a burst's time apart or closer are. Each is a
 * Places write of its own, and on a loaded machine one can take longer than the test's 200 ms
 * burst, which would split them into two runs: the burst stays open while `fn` runs, and ends the
 * usual burst's time after it, as it would after its last event.
 */
async function oneBurst(fn: () => Promise<void>) {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.bookmarks.burstMs", 600_000]] });
  try {
    await fn();
  } finally {
    await SpecialPowers.popPrefEnv();
  }
  if (mirror.burstTimer !== null) mirror.queueBurst();
}

/** Writes config.toml with `write_back` (none: the default) and reads it. */
async function setWriteBack(value: string | null) {
  await IOUtils.writeUTF8(configFile, value ? `[bookmarks]\nwrite_back = "${value}"\n` : "");
  await ConfigHost.reload();
}

/** Removes every bookmark these tests made and drops the mirror's base. */
async function reset() {
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
  await mirror.forget();
  await IOUtils.remove(bookmarksFile, { ignoreAbsent: true });
  await setWriteBack(null);
  await mirror.forget();
  // A keyword outlives its URL's bookmarks: the one a task gives, if that task failed.
  await PlacesUtils.keywords.remove("m");
  for (const parent of [toolbarGuid, menuGuid, unfiledGuid]) {
    const tree = (await PlacesUtils.promiseBookmarksTree(parent)) as Node;
    for (const c of tree.children ?? []) await PlacesUtils.bookmarks.remove(c.guid);
  }
  await mirror.settledRuns();
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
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

/** Counts the mirror's file writes while `fn` runs and what it starts settles. */
async function countWrites(fn: () => Promise<void>) {
  const original = mirror.writeFile as NonNullable<typeof mirror.writeFile>;
  let n = 0;
  const counted: typeof original = async (path, compute) => {
    const r = await original(path, compute);
    if (!("error" in r) && r.text !== null) n++;
    return r;
  };
  mirror.writeFile = counted;
  try {
    await fn();
    await quiet();
  } finally {
    mirror.writeFile = original;
  }
  return n;
}

requestLongerTimeout(4);

add_task(async function setup() {
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["vimma.config.pollMs", 100],
      ["vimma.bookmarks.settleMs", 50],
      ["vimma.bookmarks.burstMs", 200],
    ],
  });
  registerCleanupFunction(async () => {
    await reset();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
  await reset();
});

const FILE = [
  "# my links",
  "[bookmarks.work]",
  '"docs/Guide" = "https://vimma.dev/docs"  # the guide',
  '"docs/Source" = "https://searchfox.org"',
  "",
  "# daily",
  '"Calendar" = "https://calendar.example.com/"',
  '"Mail" = "https://mail.example.com/"',
  "",
].join("\n");

const LOADED = [
  { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
  "Calendar https://calendar.example.com/",
  "Mail https://mail.example.com/",
];

addTidyTask(
  async function write_back_all_is_the_default_and_writes_a_library_change_after_a_burst() {
    Assert.equal(ConfigHost.config?.bookmarks.writeBack, "all", "the default");
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, "loaded");
    const docs = (
      await PlacesUtils.bookmarks.fetch({ parentGuid: (await topFolder("work"))?.guid, index: 0 })
    )?.guid as string;
    // The Library: an add, a new title, a new URL and a removal, as one burst.
    const writes = await countWrites(async () => {
      await oneBurst(async () => {
        await PlacesUtils.bookmarks.insert({
          parentGuid: docs,
          url: "https://lib.example/",
          title: "Library add",
        });
        await PlacesUtils.bookmarks.update({
          guid: await guidOf("https://calendar.example.com/"),
          title: "Agenda",
        });
        await PlacesUtils.bookmarks.update({
          guid: await guidOf("https://mail.example.com/"),
          url: "https://mail.example.com/inbox",
        });
        await PlacesUtils.bookmarks.remove(await guidOf("https://searchfox.org/"));
      });
      await untilText(
        [
          "# my links",
          "[bookmarks.work]",
          '"docs/Guide" = "https://vimma.dev/docs"  # the guide',
          '"docs/Library add" = "https://lib.example/"',
          "",
          "# daily",
          '"Agenda" = "https://calendar.example.com/"',
          '"Mail" = "https://mail.example.com/inbox"',
          "",
        ].join("\n"),
        "written to the file, every comment kept",
      );
    });
    Assert.equal(writes, 1, "one edit for the burst");
    await untilFolder(
      "work",
      [
        { "docs/": ["Guide https://vimma.dev/docs", "Library add https://lib.example/"] },
        "Agenda https://calendar.example.com/",
        "Mail https://mail.example.com/inbox",
      ],
      "and nothing put back",
    );
    const stat = await IOUtils.stat(bookmarksFile);
    await quiet();
    Assert.equal(
      (await IOUtils.stat(bookmarksFile)).lastModified,
      stat.lastModified,
      "no 2nd write",
    );
  },
);

addTidyTask(async function write_back_vimma_and_none_put_a_library_change_back() {
  for (const value of ["vimma", "none"]) {
    await setWriteBack(value);
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, `${value}: loaded`);
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://calendar.example.com/"),
      title: "Agenda",
    });
    await untilFolder("work", LOADED, `${value}: put back`);
    await waitUntil(
      () => shownNoticeText().includes(`put back (write_back = "${value}")`),
      `${value}: said`,
    );
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, `${value}: the file as it was`);
    await reset();
  }
});

addTidyTask(async function a_sync_source_burst_is_one_file_edit() {
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"a" = "https://example.com/a"\n');
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const writes = await countWrites(async () => {
    await PlacesUtils.bookmarks.insertTree(
      {
        guid: work,
        children: Array.from({ length: 40 }, (_, i) => ({
          url: `https://example.com/s${i}`,
          title: `s${i}`,
        })),
      },
      { source: SYNC },
    );
    await waitUntil(
      async () => (await IOUtils.readUTF8(bookmarksFile)).includes('"s39" = '),
      "Sync's 40 bookmarks written",
    );
  });
  Assert.equal(writes, 1, "one edit");
  Assert.equal((await folderContents("work"))?.length, 41, "all kept in Places");
});

const lines = (n: number) =>
  Array.from({ length: n }, (_, i) => `"b${i}" = "https://example.com/${i}"`).join("\n");

addTidyTask(async function a_sync_removal_of_many_asks_and_n_puts_them_back() {
  const text = `[bookmarks.work]\n${lines(25)}\n`;
  await IOUtils.writeUTF8(bookmarksFile, text);
  await waitUntil(async () => (await folderContents("work"))?.length === 25, "25 loaded");
  const removeMany = async () => {
    const guids = [];
    for (let i = 0; i < 22; i++) guids.push({ guid: await guidOf(`https://example.com/${i}`) });
    await PlacesUtils.bookmarks.remove(guids, { source: SYNC });
  };
  await removeMany();
  await waitUntil(
    () =>
      promptOpen() &&
      shownPromptText() ===
        'Sync removes 22 bookmarks from "work": remove them from bookmarks.toml? y/N',
    "asked in the window",
  );
  await answer("n");
  await waitUntil(async () => (await folderContents("work"))?.length === 25, "n puts them back");
  await waitUntil(
    () => shownNoticeText().includes("Sync's removal of 22 bookmarks put back from the file"),
    "and says so",
  );
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "the file untouched");
  // Again, and y removes them from the file.
  await removeMany();
  await waitUntil(() => promptOpen(), "asked again");
  await answer("y");
  await untilText(`[bookmarks.work]\n${lines(25).split("\n").slice(22).join("\n")}\n`, "removed");
  Assert.equal((await folderContents("work"))?.length, 3, "and Places keeps the rest");
});

addTidyTask(async function a_mixed_sync_batch_answered_n_or_not_at_all_keeps_its_additions() {
  // A Sync batch that removes many and adds some. `n`, or no answer, puts the
  // removals back; the additions (and renames) are still written, never deleted everywhere.
  await SpecialPowers.pushPrefEnv({ set: [["vimma.bookmarks.askMs", 2500]] });
  for (const how of ["n", "no answer"]) {
    const text = `[bookmarks.work]\n${lines(30)}\n`;
    await IOUtils.writeUTF8(bookmarksFile, text);
    await waitUntil(async () => (await folderContents("work"))?.length === 30, `${how}: 30 loaded`);
    await quiet();
    const work = ((await topFolder("work")) as Node).guid;
    const gone = [];
    for (let i = 0; i < 25; i++) gone.push({ guid: await guidOf(`https://example.com/${i}`) });
    await PlacesUtils.bookmarks.remove(gone, { source: SYNC });
    await PlacesUtils.bookmarks.insertTree(
      {
        guid: work,
        children: Array.from({ length: 10 }, (_, i) => ({
          url: `https://new.example/${i}`,
          title: `new ${i}`,
        })),
      },
      { source: SYNC },
    );
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://example.com/29"),
      title: "renamed by Sync",
      source: SYNC,
    });
    await waitUntil(
      () => promptOpen() && shownPromptText().includes("removes 25 bookmarks from"),
      `${how}: asked`,
    );
    if (how === "n") await answer("n");
    await waitUntil(async () => {
      const t = await IOUtils.readUTF8(bookmarksFile);
      return t.includes('"new 9" = "https://new.example/9"') && t.includes('"renamed by Sync"');
    }, `${how}: the additions and the rename are written`);
    await waitUntil(
      async () => (await folderContents("work"))?.length === 40,
      `${how}: the 25 are back in Places, beside the 10 new ones`,
    );
    const file = await IOUtils.readUTF8(bookmarksFile);
    for (let i = 0; i < 25; i++) {
      Assert.ok(file.includes(`"b${i}" = "https://example.com/${i}"`), `${how}: b${i} kept`);
    }
    for (let i = 0; i < 10; i++) {
      Assert.ok(await PlacesUtils.bookmarks.fetch({ url: `https://new.example/${i}` }), `new ${i}`);
    }
    await reset();
  }
  await SpecialPowers.popPrefEnv();
});

/**
 * Changes an item's guid as Sync's dedupe does (SyncedBookmarksMirror, noteGuidChanged).
 */
async function changeGuid(oldGuid: string, newGuid: string) {
  const info = (await PlacesUtils.bookmarks.fetch(oldGuid)) as {
    parentGuid: string;
    type: number;
    url?: URL;
  };
  let id: number = 0;
  await PlacesUtils.withConnectionWrapper(
    "vimma test: change a guid",
    async (db: {
      execute(sql: string, params: object): Promise<{ getResultByName(name: string): number }[]>;
    }) => {
      const rows = await db.execute("SELECT id FROM moz_bookmarks WHERE guid = :oldGuid", {
        oldGuid,
      });
      id = rows[0].getResultByName("id");
      await db.execute("UPDATE moz_bookmarks SET guid = :newGuid WHERE guid = :oldGuid", {
        newGuid,
        oldGuid,
      });
    },
  );
  PlacesObservers.notifyListeners([
    new PlacesBookmarkGuid({
      id,
      itemType: info.type,
      url: info.url?.href ?? null,
      guid: newGuid,
      parentGuid: info.parentGuid,
      lastModified: Date.now(),
      source: SYNC,
      isTagging: false,
    }),
  ]);
}

addTidyTask(async function a_guid_change_keeps_the_bookmark_and_its_folder_mirrored() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const folder = ((await topFolder("work")) as Node).guid;
  const mail = await guidOf("https://mail.example.com/");
  await changeGuid(folder, "workNEWguid1");
  await changeGuid(mail, "mailNEWguid1");
  await quiet();
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written for a new guid");
  await untilFolder("work", LOADED, "nothing removed or made again");
  Assert.equal((await topFolder("work"))?.guid, "workNEWguid1", "the same folder");
  Assert.equal(await guidOf("https://mail.example.com/"), "mailNEWguid1", "the same bookmark");
  // Still mirrored under the new guids: a Library rename is written.
  await PlacesUtils.bookmarks.update({ guid: "mailNEWguid1", title: "Post" });
  await untilText(FILE.replace('"Mail"', '"Post"'), "a change of the item is written");
});

addTidyTask(async function the_loop_guard_holds_across_two_simulated_devices() {
  // Device B is Sync: its changes are written, however often it makes them.
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"a" = "https://example.com/a"\n');
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  const a = await guidOf("https://example.com/a");
  for (let i = 1; i <= 4; i++) {
    await PlacesUtils.bookmarks.update({ guid: a, title: `b${i}`, source: SYNC });
    await untilText(`[bookmarks.work]\n"b${i}" = "https://example.com/a"\n`, `written, time ${i}`);
  }
  Assert.ok(!errorSegment().includes("paused both ways"), "no pause for changes it takes");
  // Both devices change one bookmark at once, round after round: this file wins each time and
  // Places is put back; the third time in ten minutes pauses the table.
  for (let i = 1; i <= 3; i++) {
    // Both changes land before either run: the runs wait in the edit queue meanwhile.
    let release: (value: unknown) => void = () => {};
    const gate = new Promise((r) => (release = r));
    const held = mirror.edits.run(() => gate);
    await PlacesUtils.bookmarks.update({ guid: a, title: `sync ${i}`, source: SYNC });
    await IOUtils.writeUTF8(
      bookmarksFile,
      `[bookmarks.work]\n"mine ${i}" = "https://example.com/a"\n`,
    );
    await new Promise((r) => setTimeout(r, 500));
    release(undefined);
    await held;
    await untilFolder("work", [`mine ${i} https://example.com/a`], `the file won, time ${i}`);
    if (i < 3) {
      await waitUntil(
        () =>
          shownNoticeText().includes(
            `bookmarks.toml kept "work"/mine ${i}; Sync's change put back`,
          ),
        `said, time ${i}`,
      );
    }
  }
  await waitUntil(
    () => shownNoticeText().includes('"work" put back 3 times in 10 minutes; paused both ways'),
    "the third put-back pauses the table",
  );
  await waitUntil(() => errorSegment().includes("paused both ways"), "and the status bar keeps it");
  await PlacesUtils.bookmarks.update({ guid: a, title: "sync 4", source: SYNC });
  await quiet();
  Assert.deepEqual(await folderContents("work"), ["sync 4 https://example.com/a"], "left as is");
  Assert.equal(
    await IOUtils.readUTF8(bookmarksFile),
    '[bookmarks.work]\n"mine 3" = "https://example.com/a"\n',
    "and not written",
  );
});

addTidyTask(async function a_library_change_during_an_apply_is_written_not_put_back() {
  // D5's closing compare under "all": what lands while the mirror applies a file edit is an
  // outside change like any other, written by the next run, never removed.
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"a" = "https://example.com/a"\n');
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  const apply = mirror.apply.bind(mirror);
  let once = true;
  mirror.apply = async (ops: Parameters<typeof apply>[0]) => {
    await apply(ops);
    if (once && ops.length) {
      once = false;
      await PlacesUtils.bookmarks.insert({
        parentGuid: ((await topFolder("work")) as Node).guid,
        url: "https://example.com/during",
        title: "during",
      });
    }
  };
  try {
    await IOUtils.writeUTF8(
      bookmarksFile,
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n',
    );
    await untilText(
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n"during" = "https://example.com/during"\n',
      "the change made during the apply is written",
    );
  } finally {
    mirror.apply = apply;
  }
  await untilFolder(
    "work",
    ["a https://example.com/a", "b https://example.com/b", "during https://example.com/during"],
    "and kept in Places",
  );
});

addTidyTask(async function a_sync_change_between_the_write_and_the_plan_is_written_not_put_back() {
  // #1365: a Sync change that lands after the run wrote Places' change to the file, but before
  // it plans, is an outside change for the next run, not a divergence from the file to put back.
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"a" = "https://example.com/a"\n');
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  const a = await guidOf("https://example.com/a");
  const original = mirror.writeFile as NonNullable<typeof mirror.writeFile>;
  let once = true;
  const racing: typeof original = async (path, compute) => {
    const r = await original(path, compute);
    if (once && !("error" in r) && r.text?.includes('"b2"')) {
      once = false;
      await PlacesUtils.bookmarks.update({ guid: a, title: "b3", source: SYNC });
    }
    return r;
  };
  mirror.writeFile = racing;
  try {
    await PlacesUtils.bookmarks.update({ guid: a, title: "b2", source: SYNC });
    await waitUntil(() => !once, "Sync's second change landed right after the first was written");
    await quiet();
  } finally {
    mirror.writeFile = original;
  }
  Assert.deepEqual(await folderContents("work"), ["b3 https://example.com/a"], "kept in Places");
  Assert.equal(
    await IOUtils.readUTF8(bookmarksFile),
    '[bookmarks.work]\n"b3" = "https://example.com/a"\n',
    "and written to the file",
  );
});

addTidyTask(async function a_name_the_reader_refuses_fails_the_write_and_is_left_as_written() {
  // #2371: the user saves a line whose name holds a control character (a TOML escape) while a
  // Library change is being written. The merge refuses it with the reader's error at its line
  // and writes nothing, rather than folding "a\u0000b" into the folders a/b.
  const clean = '[bookmarks.work]\n"z" = "https://z.example/"\n"a/b/y" = "https://y.example/"\n';
  const saved = `${clean}"a\\u0000b/x" = "https://x.example/"\n`;
  await IOUtils.writeUTF8(bookmarksFile, clean);
  await untilFolder(
    "work",
    ["z https://z.example/", { "a/": [{ "b/": ["y https://y.example/"] }] }],
    "loaded",
  );
  const original = mirror.writeFile as NonNullable<typeof mirror.writeFile>;
  let once = true;
  const racing: typeof original = async (path, compute) => {
    if (once) {
      once = false;
      await IOUtils.writeUTF8(bookmarksFile, saved);
    }
    return original(path, compute);
  };
  mirror.writeFile = racing;
  try {
    await PlacesUtils.bookmarks.update({ guid: await guidOf("https://z.example/"), title: "zz" });
    await waitUntil(() => !once, "the user's save landed as the change was written");
    await waitUntil(
      () =>
        shownNoticeText().includes(
          "could not be written (bookmarks.toml:4: a name with a control or bidirectional character)",
        ),
      "the notice names the line and why",
    );
  } finally {
    mirror.writeFile = original;
  }
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), saved, "the file is left as written");
  await waitUntil(
    () => errorSegment().includes("bookmarks.toml:4: a name with a control or bidirectional"),
    "the status bar names the line once the file is read",
  );
  Assert.deepEqual(
    await folderContents("work"),
    ["zz https://z.example/", { "a/": [{ "b/": ["y https://y.example/"] }] }],
    "Places keeps its change, and no a/b/x",
  );
});

addTidyTask(async function a_sync_change_in_the_run_after_a_failed_apply_is_written_not_put_back() {
  // #1368: the run after a failed apply ends with the same closing compare; a Sync change that
  // lands before it is merged into the file by one more run, never put back and uploaded.
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"a" = "https://example.com/a"\n');
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  const a = await guidOf("https://example.com/a");
  const apply = mirror.apply.bind(mirror);
  let calls = 0;
  let landed = false;
  mirror.apply = async (ops: Parameters<typeof apply>[0]) => {
    if (!ops.length) return apply(ops);
    calls++;
    if (calls === 1) throw new Error("test: the first apply fails");
    await apply(ops);
    if (calls === 2) {
      await PlacesUtils.bookmarks.update({ guid: a, title: "a2", source: SYNC });
      landed = true;
    }
  };
  try {
    await IOUtils.writeUTF8(
      bookmarksFile,
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n',
    );
    await waitUntil(() => landed, "Sync's change landed right after the retried apply");
    await quiet();
  } finally {
    mirror.apply = apply;
  }
  Assert.deepEqual(
    await folderContents("work"),
    ["a2 https://example.com/a", "b https://example.com/b"],
    "kept in Places",
  );
  Assert.equal(
    await IOUtils.readUTF8(bookmarksFile),
    '[bookmarks.work]\n"a2" = "https://example.com/a"\n"b" = "https://example.com/b"\n',
    "and written to the file",
  );
});

addTidyTask(async function an_apply_that_fails_twice_in_a_row_pauses_and_says_so() {
  // The second failed apply in a row pauses: under "all" it is the only bound on a plan that can
  // never be applied, which would otherwise rerun without end (#1368).
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"a" = "https://example.com/a"\n');
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  const apply = mirror.apply.bind(mirror);
  let calls = 0;
  mirror.apply = async (ops: Parameters<typeof apply>[0]) => {
    if (!ops.length) return apply(ops);
    calls++;
    throw new Error("test: every apply fails");
  };
  try {
    await IOUtils.writeUTF8(
      bookmarksFile,
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n',
    );
    await waitUntil(
      () =>
        shownNoticeText().includes("bookmarks.toml: bookmarks could not be applied; paused until"),
      "says it paused",
    );
    await mirror.settledRuns();
    Assert.equal(mirror.paused?.why, "failed", "paused");
    Assert.equal(calls, 2, "after two applies, and no more");
  } finally {
    mirror.apply = apply;
  }
  Assert.deepEqual(await folderContents("work"), ["a https://example.com/a"], "Places as it was");
});

addTidyTask(async function a_sync_removal_that_lands_before_an_apply_is_named_sync() {
  // #1368: the apply keeps the names of changes that landed before it, so the run that writes
  // Sync's removal names Sync, not Firefox.
  await IOUtils.writeUTF8(
    bookmarksFile,
    '[bookmarks.work]\n"a" = "https://example.com/a"\n"c" = "https://example.com/c"\n',
  );
  await untilFolder("work", ["a https://example.com/a", "c https://example.com/c"], "loaded");
  const c = await guidOf("https://example.com/c");
  const apply = mirror.apply.bind(mirror);
  let once = true;
  mirror.apply = async (ops: Parameters<typeof apply>[0]) => {
    if (once && ops.length) {
      once = false;
      await PlacesUtils.bookmarks.remove(c, { source: SYNC });
    }
    await apply(ops);
  };
  try {
    await IOUtils.writeUTF8(
      bookmarksFile,
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"c" = "https://example.com/c"\n"b" = "https://example.com/b"\n',
    );
    await untilText(
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n',
      "Sync's removal is written",
    );
    await waitUntil(() => shownNoticeText().includes('removed 1 bookmark from "work"'), "said");
    Assert.ok(
      shownNoticeText().includes('bookmarks.toml: Sync removed 1 bookmark from "work"'),
      `the notice names Sync: ${shownNoticeText()}`,
    );
    await quiet();
  } finally {
    mirror.apply = apply;
  }
});

addTidyTask(async function a_renamed_or_deleted_workspace_folder_follows_write_back_all() {
  await IOUtils.writeUTF8(
    bookmarksFile,
    '[bookmarks.work]\n"a" = "https://example.com/a"\n\n[bookmarks.home]\n"h" = "https://example.com/h"\n',
  );
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  await PlacesUtils.bookmarks.update({
    guid: ((await topFolder("work")) as Node).guid,
    title: "job",
  });
  await untilText(
    '[bookmarks.job]\n"a" = "https://example.com/a"\n\n[bookmarks.home]\n"h" = "https://example.com/h"\n',
    "renamed in the Library: the header follows",
  );
  await PlacesUtils.bookmarks.remove(((await topFolder("home")) as Node).guid);
  await untilText(
    '[bookmarks.job]\n"a" = "https://example.com/a"\n\n',
    "deleted in the Library: its table goes",
  );
});

addTidyTask(async function a_url_the_file_cannot_hold_stays_in_places_only() {
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"a" = "https://example.com/a"\n');
  await untilFolder("work", ["a https://example.com/a"], "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  await PlacesUtils.bookmarks.insert({ parentGuid: work, url: "data:text/html,x", title: "d" });
  await PlacesUtils.bookmarks.insert({
    parentGuid: work,
    url: "https://example.com/b",
    title: "b",
  });
  await untilText(
    '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n',
    "the rest of the burst is written",
  );
  await waitUntil(() => shownNoticeText().includes("stays in Firefox only"), "said");
  // Another edit of the file does not remove it.
  await IOUtils.writeUTF8(
    bookmarksFile,
    '[bookmarks.work]\n"a" = "https://example.com/a2"\n"b" = "https://example.com/b"\n',
  );
  await untilFolder(
    "work",
    ["a https://example.com/a2", "d data:text/html,x", "b https://example.com/b"],
    "kept in Places",
  );
});

addTidyTask(async function a_private_window_change_is_not_written() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  await PlacesUtils.bookmarks.insert({
    parentGuid: work,
    url: "https://private.example/",
    title: "secret",
  });
  await PlacesUtils.bookmarks.update({
    guid: await guidOf("https://mail.example.com/"),
    title: "secret title",
  });
  const secretFolder = await PlacesUtils.bookmarks.insert({
    parentGuid: work,
    type: PlacesUtils.bookmarks.TYPE_FOLDER,
    title: "hidden",
  });
  await PlacesUtils.bookmarks.insert({
    parentGuid: secretFolder.guid,
    url: "https://inner.example/",
    title: "inner",
  });
  await quiet();
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written");
  await untilFolder(
    "work",
    [...LOADED, "secret https://private.example/", { "hidden/": ["inner https://inner.example/"] }],
    "the rename put back; the new bookmark and folder kept in Places only",
  );
  // A later edit of the file still leaves them out.
  await IOUtils.writeUTF8(bookmarksFile, `${FILE}"News" = "https://news.example/"\n`);
  await untilFolder(
    "work",
    [
      ...LOADED,
      "secret https://private.example/",
      { "hidden/": ["inner https://inner.example/"] },
      "News https://news.example/",
    ],
    "still kept",
  );
  // A sort from a normal window moves every bookmark of the folder, and renaming the folder
  // changes none of the bookmarks in it: neither is a change to the private items themselves.
  const order = ((await PlacesUtils.promiseBookmarksTree(work)) as Node).children ?? [];
  await PlacesUtils.bookmarks.reorder(work, order.map((c) => c.guid).reverse());
  await PlacesUtils.bookmarks.update({ guid: secretFolder.guid, title: "renamed" });
  await quiet();
  const text = await IOUtils.readUTF8(bookmarksFile);
  Assert.ok(text.indexOf("News") < text.indexOf("Calendar"), "the sort is written");
  for (const url of ["private.example", "inner.example", "renamed", "hidden"]) {
    Assert.ok(!text.includes(url), `${url} never written`);
  }
  await PlacesUtils.bookmarks.reorder(
    work,
    order.map((c) => c.guid),
  );
  await IOUtils.writeUTF8(bookmarksFile, `${FILE}"News" = "https://news.example/"\n`);
  await untilFolder(
    "work",
    [
      ...LOADED,
      "secret https://private.example/",
      { "renamed/": ["inner https://inner.example/"] },
      "News https://news.example/",
    ],
    "back in the file's order",
  );
  // Renamed later from a normal window: an ordinary bookmark now, written where Places has it,
  // whether or not the mirror has read the file's new order yet (#2476).
  await PlacesUtils.bookmarks.update({
    guid: await guidOf("https://private.example/"),
    title: "public",
  });
  await untilText(
    `${FILE}"public" = "https://private.example/"\n"News" = "https://news.example/"\n`,
    "a later change from a normal window writes it, the folder still left out",
  );
});

const PRIVATE_NOTICE = "bookmarks.toml: a change made from a private window is not written";

/** What the mirror says while `fn` runs and what it starts settles. */
async function heardDuring(fn: () => Promise<void>) {
  const heard: string[] = [];
  const say = mirror.say;
  mirror.say = (t: string) => {
    heard.push(t);
    say(t);
  };
  try {
    await fn();
    await quiet();
  } finally {
    mirror.say = say;
  }
  return heard;
}

addTidyTask(async function a_normal_window_change_is_written_without_the_private_notice() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const heard = await heardDuring(async () => {
    await PlacesUtils.bookmarks.insert({
      parentGuid: work,
      url: "https://normal.example/",
      title: "Normal add",
    });
    await untilText(`${FILE}"Normal add" = "https://normal.example/"\n`, "the insert is written");
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://mail.example.com/"),
      title: "Post",
    });
    await untilText(
      FILE.replace('"Mail"', '"Post"') + '"Normal add" = "https://normal.example/"\n',
      "the rename is written",
    );
  });
  Assert.ok(
    !heard.some((t) => t.includes(PRIVATE_NOTICE)),
    `no private-window notice for a normal window's change: ${JSON.stringify(heard)}`,
  );
});

addTidyTask(async function a_normal_change_after_a_private_one_is_written_without_the_notice() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const mail = await guidOf("https://mail.example.com/");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  let heard: string[];
  try {
    heard = await heardDuring(async () => {
      // Both in one burst, so the run reads the item with the normal window's mark only.
      await oneBurst(async () => {
        await SimpleTest.promiseFocus(priv);
        await PlacesUtils.bookmarks.update({ guid: mail, title: "secret title" });
        await SimpleTest.promiseFocus(window);
        await PlacesUtils.bookmarks.update({ guid: mail, title: "Post" });
      });
      await untilText(FILE.replace('"Mail"', '"Post"'), "the later normal rename is written");
    });
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
  Assert.ok(
    !heard.some((t) => t.includes(PRIVATE_NOTICE)),
    `no private-window notice once a normal window changed it: ${JSON.stringify(heard)}`,
  );
});

addTidyTask(async function a_private_window_change_says_it_is_not_written() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  let heard: string[];
  try {
    await SimpleTest.promiseFocus(priv);
    heard = await heardDuring(async () => {
      await PlacesUtils.bookmarks.update({
        guid: await guidOf("https://mail.example.com/"),
        title: "secret title",
      });
    });
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written");
  await untilFolder("work", LOADED, "the rename put back");
  Assert.ok(
    heard.some((t) => t.includes(PRIVATE_NOTICE)),
    `the private-window notice is said: ${JSON.stringify(heard)}`,
  );
});

addTidyTask(async function a_private_window_change_made_before_a_restart_is_not_written() {
  // Which bookmarks a private window touched is kept in the profile until a run has put the
  // change back, so a quit before that run starts from the same marks.
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  await PlacesUtils.bookmarks.update({
    guid: await guidOf("https://mail.example.com/"),
    title: "secret title",
  });
  await PlacesUtils.bookmarks.insert({
    parentGuid: work,
    url: "https://private.example/",
    title: "secret",
  });
  // Firefox quits before the burst's run, and starts again. The test profile's database is new,
  // which a real restart's is not: a first run on a new one writes nothing back (D17).
  mirror.stop();
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
  const newDatabase = mirror.newDatabase;
  mirror.newDatabase = () => false;
  registerCleanupFunction(() => {
    mirror.newDatabase = newDatabase;
  });
  mirror.start();
  await waitUntil(() => mirror.ready, "started again");
  await mirror.settledRuns();
  await quiet();
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written");
  await untilFolder(
    "work",
    [...LOADED, "secret https://private.example/"],
    "the rename put back; the new bookmark kept in Places only",
  );
  Assert.ok(
    !(await IOUtils.exists(mirror.privatePath)),
    "the run that put it back drops the marks",
  );
  mirror.newDatabase = newDatabase;
});

addTidyTask(async function a_private_window_change_during_an_apply_is_not_written() {
  // #1576: a private window's change that lands while the mirror applies a file edit is still
  // that window's. Events during an apply wait for its closing compare, which wrote this one.
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  const insertTrees = mirror.insertTrees.bind(mirror);
  let once = true;
  mirror.insertTrees = async (inserts: Parameters<typeof insertTrees>[0]) => {
    await insertTrees(inserts);
    if (!once) return;
    once = false;
    Assert.ok(mirror.applying, "the mirror is applying");
    await PlacesUtils.bookmarks.insert({
      parentGuid: work,
      url: "https://private.example/",
      title: "secret",
    });
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://mail.example.com/"),
      title: "secret title",
    });
    await PlacesUtils.bookmarks.insert({
      parentGuid: work,
      type: PlacesUtils.bookmarks.TYPE_FOLDER,
      title: "hidden",
    });
  };
  const edited = `${FILE}"News" = "https://news.example/"\n`;
  try {
    await IOUtils.writeUTF8(bookmarksFile, edited);
    await untilFolder(
      "work",
      [
        ...LOADED,
        "News https://news.example/",
        "secret https://private.example/",
        { "hidden/": [] },
      ],
      "the rename put back; the new bookmark and folder kept in Places only",
    );
    await quiet();
  } finally {
    mirror.insertTrees = insertTrees;
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
  Assert.ok(!once, "the change landed during the apply");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), edited, "nothing written");
});

/**
 * Runs `race` once while the mirror applies, after its renames: the file's edit both renames a
 * bookmark and adds one, and the plan updates before it inserts.
 */
function raceApply(race: (mail: string) => Promise<void>) {
  const insertTrees = mirror.insertTrees.bind(mirror);
  const state = { raced: false, restore: () => (mirror.insertTrees = insertTrees) };
  mirror.insertTrees = async (inserts: Parameters<typeof insertTrees>[0]) => {
    await insertTrees(inserts);
    if (state.raced) return;
    state.raced = true;
    Assert.ok(mirror.applying, "the mirror is applying");
    await race(await guidOf("https://mail.example.com/"));
  };
  return state;
}

const RENAMED = `${FILE.replace('"Mail"', '"Post"')}"News" = "https://news.example/"\n`;

addTidyTask(async function a_private_rename_of_the_bookmark_an_apply_renames_is_not_written() {
  // #1576: a change to a bookmark the apply also writes is not the apply's own when it differs
  // from what the apply wrote.
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  const race = raceApply(async (mail) => {
    await PlacesUtils.bookmarks.update({ guid: mail, title: "secret title" });
  });
  try {
    await IOUtils.writeUTF8(bookmarksFile, RENAMED);
    await waitUntil(() => race.raced, "the rename raced the apply");
    await quiet();
  } finally {
    race.restore();
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
  await untilFolder(
    "work",
    [...LOADED.slice(0, 2), "Post https://mail.example.com/", "News https://news.example/"],
    "put back",
  );
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), RENAMED, "nothing written");
});

addTidyTask(async function a_normal_rename_of_the_bookmark_an_apply_renames_is_written() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const race = raceApply(async (mail) => {
    await PlacesUtils.bookmarks.update({ guid: mail, title: "Letters" });
  });
  try {
    await IOUtils.writeUTF8(bookmarksFile, RENAMED);
    await untilText(RENAMED.replace('"Post"', '"Letters"'), "the rename made during the apply");
  } finally {
    race.restore();
  }
  Assert.ok(race.raced, "the rename raced the apply");
  await untilFolder(
    "work",
    [...LOADED.slice(0, 2), "Letters https://mail.example.com/", "News https://news.example/"],
    "kept",
  );
});

addTidyTask(async function a_private_change_during_a_keyed_move_out_is_not_written() {
  // #1576: a Vimma key's own Places step is an apply too; what races it is still the window's.
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const calendar = await guidOf("https://calendar.example.com/");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  let raced = false;
  try {
    const r = await mirror.edit({
      type: "move",
      guid: calendar,
      parent: menuGuid,
      missing: [],
      title: null,
      outside: async () => {
        Assert.ok(mirror.applying, "the key's Places step is running");
        await PlacesUtils.bookmarks.update({
          guid: await guidOf("https://mail.example.com/"),
          title: "secret title",
        });
        raced = true;
        return menuGuid;
      },
    });
    Assert.ok(!("error" in r), "the key moved it");
    await quiet();
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
  Assert.ok(raced, "the rename raced the key");
  const left = FILE.replace('"Calendar" = "https://calendar.example.com/"\n', "");
  await untilFolder("work", [LOADED[0], LOADED[2]], "the rename put back, the move kept");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), left, "only the move written");
  Assert.equal(
    (await PlacesUtils.bookmarks.fetch(calendar))?.parentGuid,
    menuGuid,
    "the moved bookmark stays where the key put it",
  );
});

addTidyTask(async function a_library_change_from_a_normal_window_is_written_beside_a_private_one() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  // The Library, opened from this normal window after the private one was used: the most
  // recent browser window is still the private one.
  const opened = BrowserTestUtils.domWindowOpenedAndLoaded();
  const hook = (
    window as unknown as { PlacesCommandHook: { showPlacesOrganizer(item: string): void } }
  ).PlacesCommandHook;
  hook.showPlacesOrganizer("BookmarksToolbar");
  const library = await opened;
  try {
    await SimpleTest.promiseFocus(library);
    Assert.equal(
      Services.wm.getMostRecentWindow("navigator:browser"),
      priv,
      "the private window is the most recent browser window",
    );
    await PlacesUtils.bookmarks.insert({
      parentGuid: work,
      url: "https://library.example/",
      title: "Library add",
    });
    await untilText(
      `${FILE}"Library add" = "https://library.example/"\n`,
      "the Library's change is written",
    );
    // Brought forward from the private window: its changes count as that window's.
    const privHook = (
      priv as unknown as { PlacesCommandHook: { showPlacesOrganizer(item: string): void } }
    ).PlacesCommandHook;
    privHook.showPlacesOrganizer("BookmarksToolbar");
    await SimpleTest.promiseFocus(library);
    await PlacesUtils.bookmarks.insert({
      parentGuid: work,
      url: "https://raised.example/",
      title: "raised",
    });
    await quiet();
    Assert.equal(
      await IOUtils.readUTF8(bookmarksFile),
      `${FILE}"Library add" = "https://library.example/"\n`,
      "a change in the Library a private window raised is not written",
    );
  } finally {
    await BrowserTestUtils.closeWindow(library);
    await BrowserTestUtils.closeWindow(priv);
    await SimpleTest.promiseFocus(window);
  }
});

addTidyTask(
  async function a_move_out_whose_places_step_fails_and_whose_line_cannot_go_back_loses_nothing() {
    // #1347 N11: the Places move fails, and putting the line back is refused because an editor
    // saved the file meanwhile. Under "vimma" a bookmark in neither the file nor the base would
    // then be removed as an outside change.
    await setWriteBack("vimma");
    const text = '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n';
    await IOUtils.writeUTF8(bookmarksFile, text);
    await untilFolder("work", ["a https://example.com/a", "b https://example.com/b"], "loaded");
    const a = await guidOf("https://example.com/a");
    const r = await mirror.edit({
      type: "move",
      guid: a,
      parent: menuGuid,
      missing: [],
      title: null,
      outside: async () => {
        // An editor saves Vimma's own text again, with its own last line.
        const now = await IOUtils.readUTF8(bookmarksFile);
        await IOUtils.writeUTF8(bookmarksFile, `${now}# saved\n`);
        throw new Error("the destination is gone");
      },
    });
    Assert.ok("error" in r, "the key says it failed");
    await quiet();
    Assert.ok(
      (await IOUtils.readUTF8(bookmarksFile)).includes('"a" = "https://example.com/a"'),
      "the line is written back",
    );
    Assert.equal(await guidOf("https://example.com/a"), a, "and the bookmark is still there");
  },
);

addTidyTask(async function a_base_that_cannot_be_saved_after_a_move_out_loses_nothing() {
  // #1347 N12: saving the base fails after the file was written (a full disk); the Places move
  // still runs, so the next run finds the bookmark outside the mirrored folders.
  await setWriteBack("vimma");
  await IOUtils.writeUTF8(
    bookmarksFile,
    '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"\n',
  );
  await untilFolder("work", ["a https://example.com/a", "b https://example.com/b"], "loaded");
  const a = await guidOf("https://example.com/a");
  const basePath = mirror.basePath;
  // Under a regular file: no write there can succeed.
  mirror.basePath = PathUtils.join(bookmarksFile, "base.json");
  let r: unknown;
  try {
    r = await mirror.edit({
      type: "move",
      guid: a,
      parent: menuGuid,
      missing: [],
      title: null,
      outside: async () => menuGuid,
    });
    await quiet();
  } finally {
    mirror.basePath = basePath;
  }
  Assert.ok(
    r && typeof r === "object" && !("error" in r),
    `the move went through (${JSON.stringify(r)})`,
  );
  // Another file change starts a run against the base held in memory.
  await IOUtils.writeUTF8(bookmarksFile, '[bookmarks.work]\n"b" = "https://example.com/b"\n\n');
  await quiet();
  const moved = await PlacesUtils.bookmarks.fetch(a);
  Assert.equal(moved?.parentGuid, menuGuid, "the bookmark is in the Menu, not lost");
});

// Which window made a change is known to the run that reads it, however long after: the marks
// are made while the mirror is paused, before a stop, and for a paused table, and a run that a
// stop overtakes writes nothing.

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

/** The test profile's database is new; a first run on a new one writes nothing back (D17). */
function notANewDatabase() {
  const newDatabase = mirror.newDatabase;
  mirror.newDatabase = () => false;
  registerCleanupFunction(() => {
    mirror.newDatabase = newDatabase;
  });
}

const PRIVATE_ADD = { url: "https://private.example/", title: "secret" };

addTidyTask(async function changes_made_while_a_file_error_pauses_are_attributed_when_it_resumes() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  await IOUtils.writeUTF8(bookmarksFile, `${FILE}broken\n`);
  await quiet();
  Assert.equal(mirror.paused?.why, "error", "paused by the file's error");
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD });
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://mail.example.com/"),
      title: "secret title",
    });
  });
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await quiet();
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written");
  await untilFolder(
    "work",
    [...LOADED, "secret https://private.example/"],
    "the rename put back; the new bookmark kept in Places only",
  );
});

addTidyTask(async function what_is_put_into_a_folder_made_during_a_pause_is_attributed_too() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  await IOUtils.writeUTF8(bookmarksFile, `${FILE}broken\n`);
  await quiet();
  Assert.equal(mirror.paused?.why, "error", "paused by the file's error");
  // A folder made in a normal window, which no base knows yet.
  const made = await PlacesUtils.bookmarks.insert({
    parentGuid: work,
    type: PlacesUtils.bookmarks.TYPE_FOLDER,
    title: "later",
  });
  await PlacesUtils.bookmarks.insert({
    parentGuid: made.guid,
    url: "https://later.example/",
    title: "read",
  });
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.insert({ parentGuid: made.guid, ...PRIVATE_ADD });
  });
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await quiet();
  await untilText(
    `${FILE}"later/read" = "https://later.example/"\n`,
    "the folder and the normal window's bookmark are written, the other is not",
  );
});

addTidyTask(async function a_change_made_under_vimma_while_paused_is_attributed_under_all() {
  await setWriteBack("vimma");
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  await IOUtils.writeUTF8(bookmarksFile, `${FILE}broken\n`);
  await quiet();
  Assert.equal(mirror.paused?.why, "error", "paused by the file's error");
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://mail.example.com/"),
      title: "secret title",
    });
  });
  await setWriteBack("all");
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await quiet();
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written");
  await untilFolder("work", LOADED, "the rename put back");
});

addTidyTask(async function a_later_change_from_a_normal_window_wins_after_a_pause() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const mail = await guidOf("https://mail.example.com/");
  const apply = mirror.apply;
  mirror.apply = async () => {
    throw new Error("the apply fails");
  };
  try {
    await inPrivate(async () => {
      await PlacesUtils.bookmarks.update({ guid: mail, title: "secret title" });
      await waitUntil(() => mirror.paused?.why === "failed", "paused after two failed applies");
    });
  } finally {
    mirror.apply = apply;
  }
  await mirror.settledRuns();
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written while paused");
  // The same bookmark, renamed in a normal window while the mirror is paused: an ordinary
  // change now, which the run that goes on writes.
  await PlacesUtils.bookmarks.update({ guid: mail, title: "Good name" });
  await quiet();
  await untilText(
    FILE.replace('"Mail"', '"Good name"'),
    "the later rename from a normal window is written",
  );
});

addTidyTask(async function a_change_made_in_a_paused_table_is_attributed_when_its_pause_ends() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  // As the loop guard pauses a table: both ways, until the file changes.
  mirror.held.add("work");
  mirror.heldContent = "";
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD });
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://mail.example.com/"),
      title: "secret title",
    });
  });
  // A run for another reason leaves the paused table, and what is known of it, as they are.
  await mirror.enqueue({ trigger: "places" });
  Assert.ok(mirror.held.has("work"), "still paused");
  const edited = `${FILE}"News" = "https://news.example/"\n`;
  await IOUtils.writeUTF8(bookmarksFile, edited);
  await quiet();
  Assert.ok(!mirror.held.has("work"), "the file's change ends the pause");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), edited, "nothing written");
  await untilFolder(
    "work",
    [...LOADED, "secret https://private.example/", "News https://news.example/"],
    "the rename put back; the new bookmark kept in Places only",
  );
});

addTidyTask(async function forget_keeps_what_the_file_does_not_take() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD });
    await quiet();
  });
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written");
  const local = mirror.base?.local;
  Assert.equal(local?.length, 1, "listed as local");
  await mirror.forget();
  Assert.deepEqual(mirror.base?.local, local, "still listed after :bookmarks forget");
  const edited = `${FILE}"News" = "https://news.example/"\n`;
  await IOUtils.writeUTF8(bookmarksFile, edited);
  await quiet();
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), edited, "the takeover writes no line for it");
  await untilFolder(
    "work",
    [...LOADED, "secret https://private.example/", "News https://news.example/"],
    "and it stays in Places",
  );
  Assert.deepEqual(mirror.base?.local, local, "and listed");
});

for (const at of ["loadBase", "readFile"] as const) {
  addTidyTask(async function a_run_that_a_stop_overtakes_writes_nothing_and_keeps_its_marks() {
    info(`the mirror stops while the run is in ${at}`);
    notANewDatabase();
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, "loaded");
    const work = ((await topFolder("work")) as Node).guid;
    await inPrivate(async () => {
      const m = mirror as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const original = m[at]!.bind(mirror);
      await quiet();
      await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD });
      await PlacesUtils.bookmarks.update({
        guid: await guidOf("https://mail.example.com/"),
        title: "secret title",
      });
      Assert.ok(mirror.burstTimer !== null, "the burst waits");
      let stopped = false;
      m[at] = async (...a: unknown[]) => {
        const r = await original(...a);
        if (!stopped) {
          stopped = true;
          mirror.stop(); // as the last window's unload does
        }
        return r;
      };
      try {
        await waitUntil(() => stopped, "stopped within the run");
        await mirror.settledRuns();
      } finally {
        delete m[at];
      }
    });
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "the run wrote nothing");
    Assert.ok(await IOUtils.exists(mirror.privatePath), "the profile keeps the marks");
    mirror.start();
    await waitUntil(() => mirror.ready, "started again");
    await quiet();
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nor does the next start");
    await untilFolder(
      "work",
      [...LOADED, "secret https://private.example/"],
      "the rename put back; the new bookmark kept in Places only",
    );
    Assert.ok(!(await IOUtils.exists(mirror.privatePath)), "the run that handled them drops them");
  });
}

// Places commits an insert, a rename or a move before it tells its observers (each awaits a
// fetch of the item or its folder first), so a run can read the change before the mirror has
// marked it. One change's event starts the burst; the others' are held back until its run has
// read Places.
const CHANGES = ["bookmark-added", "bookmark-title-changed", "bookmark-moved"];

for (const mode of [null, "vimma"]) {
  for (const starts of ["bookmark-added", "bookmark-title-changed"]) {
    addTidyTask(async function a_change_whose_event_comes_after_a_run_read_it_is_kept_out() {
      info(`write_back = ${mode ?? "all"}, the burst started by ${starts}`);
      notANewDatabase();
      await setWriteBack(mode);
      await IOUtils.writeUTF8(bookmarksFile, FILE);
      await untilFolder("work", LOADED, "loaded");
      const work = ((await topFolder("work")) as Node).guid;
      const docs = (((await topFolder("work")) as Node).children ?? [])[0]!.guid;
      await quiet();
      const { onEvents, onChangeSeen } = mirror;
      type Events = Parameters<typeof onEvents>[0];
      const late: Events[] = [];
      const held = (e: Events[number]) => CHANGES.includes(e.type) && e.type !== starts;
      let read = false;
      const readPlaces = mirror.readPlaces;
      await inPrivate(async () => {
        // Both of the mirror's listeners of these events: neither has them until they come.
        mirror.onChangeSeen = function (events: Events) {
          return onChangeSeen.call(
            this,
            events.filter((e) => !held(e)),
          );
        };
        mirror.onEvents = function (events: Events) {
          if (events.some(held)) late.push(events.filter(held));
          return onEvents.call(
            this,
            events.filter((e) => !held(e)),
          );
        };
        mirror.readPlaces = function (meta: boolean) {
          read = true;
          return readPlaces.call(this, meta);
        };
        try {
          await PlacesUtils.bookmarks.update({
            guid: await guidOf("https://mail.example.com/"),
            title: "secret title",
          });
          await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD });
          await PlacesUtils.bookmarks.update({
            guid: await guidOf("https://calendar.example.com/"),
            parentGuid: docs,
            index: PlacesUtils.bookmarks.DEFAULT_INDEX,
          });
          await quiet();
        } finally {
          mirror.onChangeSeen = onChangeSeen;
          mirror.onEvents = onEvents;
          mirror.readPlaces = readPlaces;
        }
        Assert.ok(read, "the burst's run read Places");
        Assert.equal(late.flat().length, 2, "two events were held back");
        for (const events of late) {
          mirror.onChangeSeen(events);
          mirror.onEvents(events);
        }
        await quiet();
      });
      await quiet();
      Assert.equal(await IOUtils.readUTF8(bookmarksFile), FILE, "nothing written");
      // Under "vimma" every outside change is put back, a new bookmark too (Behaviour 14).
      await untilFolder(
        "work",
        mode === "vimma" ? LOADED : [...LOADED, "secret https://private.example/"],
        "the rename and the move put back; the new bookmark kept in Places only under all",
      );
    });
  }
}

// A bookmark whose removal a keyword holds stays without a line
// (docs/specs/bookmarks-tags-keywords.md, Behaviour 6).

const NO_MAIL = FILE.replace('"Mail" = "https://mail.example.com/"\n', "");

addTidyTask(async function a_held_bookmark_is_named_as_the_file_did_and_gets_no_line_later() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const mail = await guidOf("https://mail.example.com/");
  await PlacesUtils.keywords.insert({ keyword: "m", url: "https://mail.example.com/" });
  await quiet();
  await IOUtils.writeUTF8(bookmarksFile, NO_MAIL);
  await quiet();
  await waitUntil(() => errorSegment().includes('bookmark "Mail" kept'), "the removal is held");
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.update({ guid: mail, title: "secret title" });
    await quiet();
  });
  await quiet();
  Assert.ok(errorSegment().includes("kept"), "still held");
  Assert.ok(!errorSegment().includes("secret title"), "the status bar names it as the file did");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), NO_MAIL, "nothing written");
  // A later change in the folder, from a normal window, starts a run that knows no mark.
  await PlacesUtils.bookmarks.update({
    guid: await guidOf("https://calendar.example.com/"),
    title: "Cal 2",
  });
  await quiet();
  await untilText(NO_MAIL.replace('"Calendar"', '"Cal 2"'), "only that change is written");
  Assert.ok(!errorSegment().includes("secret title"), "and the status bar is as it was");
  await PlacesUtils.keywords.remove("m");
});

addTidyTask(
  async function a_removed_line_stays_removed_when_its_held_bookmarks_folder_is_renamed() {
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, "loaded");
    await PlacesUtils.keywords.insert({ keyword: "m", url: "https://vimma.dev/docs" });
    await quiet();
    const noGuide = FILE.replace('"docs/Guide" = "https://vimma.dev/docs"  # the guide\n', "");
    await IOUtils.writeUTF8(bookmarksFile, noGuide);
    await quiet();
    await waitUntil(() => errorSegment().includes('bookmark "Guide" kept'), "the removal is held");
    const work = (await PlacesUtils.promiseBookmarksTree(
      ((await topFolder("work")) as Node).guid,
    )) as Node;
    const docs = (work.children ?? []).find((c) => c.title === "docs") as Node;
    await PlacesUtils.bookmarks.update({ guid: docs.guid, title: "manuals" });
    await quiet();
    const renamed = noGuide.replace('"docs/Source"', '"manuals/Source"');
    await untilText(renamed, "the folder's new name is written");
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://calendar.example.com/"),
      title: "Cal 2",
    });
    await quiet();
    await untilText(renamed.replace('"Calendar"', '"Cal 2"'), "and the removed line stays removed");
    await PlacesUtils.keywords.remove("m");
  },
);

addTidyTask(async function a_workspace_folder_dragged_into_another_tables_folder_ends_the_run() {
  await setWriteBack("vimma");
  const two = `${FILE}\n[bookmarks.home]\n"Bank" = "https://bank.example/"\n"Other" = "https://other.example/"\n`;
  await IOUtils.writeUTF8(bookmarksFile, two);
  const HOME = ["Bank https://bank.example/", "Other https://other.example/"];
  await untilFolder("home", HOME, "loaded");
  await PlacesUtils.keywords.insert({ keyword: "m", url: "https://bank.example/" });
  await quiet();
  await IOUtils.writeUTF8(bookmarksFile, two.replace('"Bank" = "https://bank.example/"\n', ""));
  await quiet();
  await waitUntil(() => errorSegment().includes('bookmark "Bank" kept'), "the removal is held");
  const x = await PlacesUtils.bookmarks.insert({
    parentGuid: ((await topFolder("work")) as Node).guid,
    type: PlacesUtils.bookmarks.TYPE_FOLDER,
    title: "x",
  });
  await PlacesUtils.bookmarks.update({
    guid: ((await topFolder("home")) as Node).guid,
    parentGuid: x.guid,
    index: 0,
  });
  await quiet();
  await untilFolder("home", HOME, "the folder is back at the toolbar's top, the bookmark kept");
  await untilFolder("work", LOADED, "and the folder it was dragged into is gone");
  await PlacesUtils.keywords.remove("m");
});

addTidyTask(async function a_later_rename_of_a_folder_from_a_normal_window_wins_after_a_pause() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const tree = (await PlacesUtils.promiseBookmarksTree(work)) as Node;
  const docs = (tree.children ?? []).find((c) => c.title === "docs") as Node;
  await IOUtils.writeUTF8(bookmarksFile, `${FILE}broken\n`);
  await quiet();
  await inPrivate(async () => {
    await PlacesUtils.bookmarks.update({ guid: docs.guid, title: "secret folder" });
  });
  await PlacesUtils.bookmarks.update({ guid: docs.guid, title: "Good folder" });
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await quiet();
  await untilText(
    FILE.replaceAll('"docs/', '"Good folder/'),
    "the later rename from a normal window is written",
  );
});

// `:bookmarks forget` and what a private window made or changed (Behaviours 12 and 19): the
// table that takes the folder over again leaves those items in Places and writes no line for
// them, under every `write_back` value that writes, also when no run had handled the change
// before the forget (the file was paused, or the change's burst had not run).

const NEWS = `${FILE}"News" = "https://news.example/"\n`;
const WITH_NEWS = [...LOADED, "News https://news.example/"];
const FROM_PRIVATE = /secret|private\.example/;

/** How many bookmarks Places has of `url`. */
async function countOf(url: string) {
  let n = 0;
  await PlacesUtils.bookmarks.fetch({ url }, () => n++);
  return n;
}

/** Edits the file to `text`, and checks that the run of it wrote nothing of a private window's. */
async function takenOver(text: string, msg: string) {
  await IOUtils.writeUTF8(bookmarksFile, text);
  await quiet();
  await quiet();
  const now = await IOUtils.readUTF8(bookmarksFile);
  Assert.ok(!FROM_PRIVATE.test(now), `${msg}: the file has nothing a private window made`);
  return now;
}

for (const mode of [null, "vimma"]) {
  addTidyTask(async function forget_keeps_what_a_private_window_made_during_a_pause() {
    info(`write_back = ${mode ?? "all"}`);
    await setWriteBack(mode);
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, "loaded");
    const work = ((await topFolder("work")) as Node).guid;
    await IOUtils.writeUTF8(bookmarksFile, `${FILE}broken\n`);
    await quiet();
    Assert.equal(mirror.paused?.why, "error", "paused by the file's error");
    let made = "";
    await inPrivate(async () => {
      made = (await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD })).guid;
    });
    await mirror.forget();
    Assert.deepEqual(mirror.base?.local, [made], "listed by :bookmarks forget");
    Assert.ok(!(await IOUtils.exists(mirror.privatePath)), "and its mark ends with the base");
    Assert.equal(await takenOver(NEWS, "the takeover"), NEWS, "no line for it");
    await untilFolder(
      "work",
      [...LOADED, "secret https://private.example/", "News https://news.example/"],
      "and it stays in Places",
    );
    const more = `${NEWS}"More" = "https://more.example/"\n`;
    Assert.equal(await takenOver(more, "a later edit"), more, "nor after a later edit");
    Assert.equal(await countOf(PRIVATE_ADD.url), 1, "still in Places, once");
  });

  addTidyTask(async function forget_keeps_what_a_private_window_made_within_its_burst() {
    info(`write_back = ${mode ?? "all"}`);
    await setWriteBack(mode);
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, "loaded");
    const work = ((await topFolder("work")) as Node).guid;
    await inPrivate(async () => {
      await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD });
      await mirror.forget();
    });
    Assert.equal(mirror.base?.local?.length, 1, "listed by :bookmarks forget");
    Assert.equal(await takenOver(NEWS, "the takeover"), NEWS, "no line for it");
    Assert.equal(await countOf(PRIVATE_ADD.url), 1, "and it stays in Places");
  });
}

addTidyTask(async function a_listed_item_stays_out_of_the_file_under_write_back_vimma() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  await inPrivate(async () => {
    const f = await PlacesUtils.bookmarks.insert({
      parentGuid: work,
      type: PlacesUtils.bookmarks.TYPE_FOLDER,
      title: "secret folder",
    });
    await PlacesUtils.bookmarks.insert({ parentGuid: f.guid, ...PRIVATE_ADD });
    await quiet();
  });
  Assert.equal(mirror.base?.local?.length, 1, "the folder is listed");
  await mirror.forget();
  await setWriteBack("vimma");
  Assert.equal(await takenOver(NEWS, "the takeover"), NEWS, "no line for what the folder holds");
  await untilFolder(
    "work",
    [
      ...LOADED,
      { "secret folder/": ["secret https://private.example/"] },
      "News https://news.example/",
    ],
    "the folder and what it holds stay in Places",
  );
  // The next run, which has a base for the table, removes nothing of it either.
  const more = `${NEWS}"More" = "https://more.example/"\n`;
  Assert.equal(await takenOver(more, "a later edit"), more, "nor after a later edit");
  Assert.equal(await countOf(PRIVATE_ADD.url), 1, "still in Places");
});

for (const listed of [false, true]) {
  addTidyTask(async function forget_keeps_a_private_rename_out_of_the_file() {
    info(listed ? "with an item already listed" : "with nothing listed before");
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, "loaded");
    const work = ((await topFolder("work")) as Node).guid;
    if (listed) {
      await inPrivate(async () => {
        await PlacesUtils.bookmarks.insert({
          parentGuid: work,
          url: "https://other.example/",
          title: "o",
        });
        await quiet();
      });
    }
    await IOUtils.writeUTF8(bookmarksFile, `${FILE}broken\n`);
    await quiet();
    const mail = await guidOf("https://mail.example.com/");
    await inPrivate(async () => {
      await PlacesUtils.bookmarks.update({ guid: mail, title: "secret title" });
    });
    await mirror.forget();
    Assert.ok(mirror.base?.local?.includes(mail), "the renamed bookmark is listed");
    Assert.equal(await takenOver(NEWS, "the takeover"), NEWS, "its line stays as the file has it");
    const now = JSON.stringify(await folderContents("work"));
    Assert.ok(now.includes("secret title https://mail.example.com/"), "Places keeps the bookmark");
    Assert.ok(now.includes("Mail https://mail.example.com/"), "and the line has its own");
    const more = `${NEWS}"More" = "https://more.example/"\n`;
    Assert.equal(await takenOver(more, "a later edit"), more, "nor after a later edit");
    Assert.equal(await countOf("https://mail.example.com/"), 2, "no further copy is made");
  });
}

// A bookmark a private window renamed and moved out of the mirrored folders keeps that title in
// Places, where no run reaches it: its mark stays, `:bookmarks forget` lists it, and a normal
// window moving it back while nothing is followed does not bring the title into the file. Also
// from the toolbar's top, loose, where no table's folder is.
for (const [mode, out] of [
  [null, menuGuid],
  ["vimma", menuGuid],
  ["vimma", toolbarGuid],
] as const) {
  addTidyTask(async function a_private_rename_moved_out_stays_out_after_forget_and_a_move_back() {
    info(`write_back = ${mode ?? "all"}, moved out to ${out}`);
    await setWriteBack(mode);
    await IOUtils.writeUTF8(bookmarksFile, FILE);
    await untilFolder("work", LOADED, "loaded");
    const work = ((await topFolder("work")) as Node).guid;
    const mail = await guidOf("https://mail.example.com/");
    await inPrivate(async () => {
      // One burst: a run between the two would put the rename back while the bookmark is still
      // in the table's folder.
      await oneBurst(async () => {
        await PlacesUtils.bookmarks.update({ guid: mail, title: "secret title" });
        await PlacesUtils.bookmarks.update({
          guid: mail,
          parentGuid: out,
          index: PlacesUtils.bookmarks.DEFAULT_INDEX,
        });
      });
      await quiet();
    });
    await quiet();
    Assert.ok(mirror.privateChanged.has(mail), "the bookmark outside keeps its mark");
    // A later run, which a normal window's change starts, keeps it too.
    await PlacesUtils.bookmarks.update({
      guid: await guidOf("https://calendar.example.com/"),
      title: "Cal",
    });
    await quiet();
    Assert.ok(mirror.privateChanged.has(mail), "and still after a later run");
    await mirror.forget();
    Assert.ok(mirror.base?.local?.includes(mail), "the forget lists it");
    await PlacesUtils.bookmarks.update({
      guid: mail,
      parentGuid: work,
      index: PlacesUtils.bookmarks.DEFAULT_INDEX,
    });
    const text = await takenOver(NEWS, "the takeover");
    Assert.ok(!text.includes("secret title"), "the title is not in the file");
    Assert.equal(
      (await PlacesUtils.bookmarks.fetch(mail))?.title,
      "secret title",
      "Places keeps the bookmark as it is",
    );
  });
}

// The same for a folder: one a private window renamed and moved loose to the toolbar's top is
// listed by `:bookmarks forget` unless a table of the file names it now, so a normal window
// moving it back while nothing is followed does not bring its name into the file.
for (const mode of [null, "vimma"]) {
  for (const later of [false, true]) {
    addTidyTask(async function a_private_folder_moved_to_the_toolbar_top_stays_out_after_forget() {
      info(
        `write_back = ${mode ?? "all"}${later ? ", moved back after a takeover and a forget" : ""}`,
      );
      await setWriteBack(mode);
      await IOUtils.writeUTF8(bookmarksFile, FILE);
      await untilFolder("work", LOADED, "loaded");
      const work = ((await topFolder("work")) as Node).guid;
      const docs = (await PlacesUtils.bookmarks.fetch({ parentGuid: work, index: 0 }))?.guid ?? "";
      await inPrivate(async () => {
        await oneBurst(async () => {
          await PlacesUtils.bookmarks.update({ guid: docs, title: "secret folder" });
          await PlacesUtils.bookmarks.update({ guid: docs, parentGuid: toolbarGuid, index: 0 });
        });
        await quiet();
      });
      await quiet();
      Assert.ok(mirror.privateChanged.has(docs), "the folder outside keeps its mark");
      await mirror.forget();
      Assert.ok(mirror.base?.local?.includes(docs), "the forget lists it");
      if (later) {
        // A takeover while the folder is still at the toolbar's top keeps it listed, so that a
        // second forget still has it.
        await takenOver(FILE, "the takeover before the move");
        Assert.ok(mirror.base?.local?.includes(docs), "still listed after the takeover");
        await mirror.forget();
        Assert.ok(mirror.base?.local?.includes(docs), "and by a second forget");
      }
      await PlacesUtils.bookmarks.update({
        guid: docs,
        parentGuid: work,
        index: PlacesUtils.bookmarks.DEFAULT_INDEX,
      });
      const text = await takenOver(NEWS, "the takeover");
      Assert.ok(!text.includes("secret folder"), "the folder's name is not in the file");
      const more = `${NEWS}"More" = "https://more.example/"\n`;
      Assert.ok(!(await takenOver(more, "a later edit")).includes("secret"), "nor after an edit");
      Assert.equal(
        (await PlacesUtils.bookmarks.fetch(docs))?.title,
        "secret folder",
        "Places keeps the folder as it is",
      );
    });
  }
}

addTidyTask(async function a_folder_at_the_toolbar_top_a_table_names_is_not_listed_by_forget() {
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const docs = (await PlacesUtils.bookmarks.fetch({ parentGuid: work, index: 0 }))?.guid ?? "";
  await inPrivate(async () => {
    // One burst: a run between the two would put the rename back while the folder is still in
    // the table's, and the folder that reaches the toolbar's top would be "docs", which no table
    // names.
    await oneBurst(async () => {
      await PlacesUtils.bookmarks.update({ guid: docs, title: "play" });
      await PlacesUtils.bookmarks.update({ guid: docs, parentGuid: toolbarGuid, index: 0 });
    });
    await quiet();
  });
  await quiet();
  // The file names a table "play" now, which the first folder of that name at the toolbar's top
  // becomes (D6); the line's error pauses the mirror, so no run takes the folder before the forget.
  const PLAY = `${FILE}[bookmarks.play]\n"x" = "https://x.example/"\n`;
  await IOUtils.writeUTF8(bookmarksFile, PLAY.replace('"https://x.example/"', "5"));
  await quiet();
  Assert.equal(mirror.paused?.why, "error", "paused by the file's error");
  await mirror.forget();
  Assert.ok(!mirror.base?.local?.includes(docs), "the forget does not list the table's folder");
  Assert.ok(!(await takenOver(PLAY, "the takeover")).includes("secret"), "nothing private");
  await untilFolder(
    "play",
    ["x https://x.example/", "Guide https://vimma.dev/docs", "Source https://searchfox.org/"],
    "the table takes the folder over",
  );
});

for (const mode of [null, "vimma"]) {
  for (const what of ["sort", "moveFolder", "moveTable", "renameTable"]) {
    addTidyTask(async function a_private_reorder_before_forget_makes_no_second_copy() {
      info(`write_back = ${mode ?? "all"}, ${what}`);
      await setWriteBack(mode);
      await IOUtils.writeUTF8(bookmarksFile, FILE);
      await untilFolder("work", LOADED, "loaded");
      const table = (await topFolder("work")) as Node;
      const kids = ((await PlacesUtils.promiseBookmarksTree(table.guid)) as Node).children ?? [];
      await PlacesUtils.bookmarks.insert({
        parentGuid: toolbarGuid,
        url: "https://z.example/",
        title: "z",
      });
      await IOUtils.writeUTF8(bookmarksFile, `${FILE}broken\n`);
      await quiet();
      await inPrivate(async () => {
        if (what === "sort") {
          const order = kids.map((k) => k.guid).reverse();
          await PlacesUtils.bookmarks.reorder(table.guid, order);
        } else if (what === "moveFolder") {
          const docs = kids.find((k) => k.title === "docs") as Node;
          await PlacesUtils.bookmarks.update({ guid: docs.guid, parentGuid: table.guid, index: 2 });
        } else if (what === "moveTable") {
          await PlacesUtils.bookmarks.update({
            guid: table.guid,
            parentGuid: toolbarGuid,
            index: 1,
          });
        } else {
          await PlacesUtils.bookmarks.update({ guid: table.guid, title: "secret work" });
        }
      });
      await mirror.forget();
      Assert.deepEqual(mirror.base?.local ?? [], [], "nothing is listed");
      let text = NEWS;
      Assert.equal(await takenOver(text, "the takeover"), text, "the file stays as edited");
      // A table without a workspace finds its folder by its name: under another name the folder
      // is no longer the table's, and the table gets a folder of its own, once.
      const copies = what === "renameTable" ? 2 : 1;
      Assert.equal(await countOf("https://calendar.example.com/"), copies, "after the takeover");
      if (what !== "renameTable") await untilFolder("work", WITH_NEWS, "the folder as the file");
      for (let i = 0; i < 3; i++) {
        text += `"e${i}" = "https://e${i}.example/"\n`;
        Assert.equal(await takenOver(text, `edit ${i + 1}`), text, "the file stays as edited");
        Assert.equal(await countOf("https://calendar.example.com/"), copies, "and no copy more");
      }
    });
  }
}

addTidyTask(async function forget_keeps_the_marks_when_its_base_cannot_be_saved() {
  notANewDatabase();
  await IOUtils.writeUTF8(bookmarksFile, FILE);
  await untilFolder("work", LOADED, "loaded");
  const work = ((await topFolder("work")) as Node).guid;
  const m = mirror as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const saveBase = m.saveBase!.bind(mirror);
  // A base write that fails (a full disk): the base is kept in memory only.
  m.saveBase = async (...a: unknown[]) => {
    const base = a[0] as typeof mirror.base;
    if (base?.forgotten === undefined) return saveBase(...a);
    mirror.base = base;
    mirror.follow(base);
    return false;
  };
  try {
    await inPrivate(async () => {
      await PlacesUtils.bookmarks.insert({ parentGuid: work, ...PRIVATE_ADD });
      await mirror.forget();
    });
  } finally {
    delete m.saveBase;
  }
  Assert.ok(await IOUtils.exists(mirror.privatePath), "the profile keeps the marks");
  // A restart before anything saves the base again: the stored base still has its table.
  mirror.stop();
  mirror.base = undefined;
  mirror.start();
  await waitUntil(() => mirror.ready, "started again");
  await quiet();
  Assert.equal(await takenOver(NEWS, "the next edit"), NEWS, "no line for the bookmark");
  await PlacesUtils.bookmarks.update({
    guid: await guidOf("https://calendar.example.com/"),
    title: "Cal 2",
  });
  await quiet();
  await untilText(NEWS.replace('"Calendar"', '"Cal 2"'), "a normal window's rename is written");
  Assert.equal(await countOf(PRIVATE_ADD.url), 1, "and the bookmark stays in Places");
});
