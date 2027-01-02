/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmarks-tags-keywords.md, Delivery step 2 (the mirror): an inline-table
// line of bookmarks.toml sets its bookmark's keyword and tags in Places, and a line without them
// removes them; a keyword another URL holds is not taken, an engine alias is reported, a load
// names the keywords it sets, and a `javascript:` line gets none below `bookmarklets = "user"`.
// The file goes to Places only: an outside change of a table line's tags is put back, and so is
// a keyword of the file's that Firefox removed. The file removes, replaces or moves only a keyword
// it set itself: one given in Firefox stays where it is, through any edit of the file.
// What a private window gives a URL stays in Places and is recorded as withheld in the base
// (Behaviour 16), by marks on every bookmark of the URL that last until a run has applied its
// plan, and that a quit keeps in the profile.

"use strict";

/* global waitUntil, runCommandLine, waitForNotice -- from head.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { SearchTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/SearchTestUtils.sys.mjs",
);
SearchTestUtils.init(this);

const { toolbarGuid, menuGuid, unfiledGuid } = PlacesUtils.bookmarks;
const dir = PathUtils.join(PathUtils.tempDir, `vimma-bookmarks-meta-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
const bookmarksFile = PathUtils.join(dir, "bookmarks.toml");
const mirror = ConfigHost.bookmarksFile;

const GUIDE = "https://example.com/guide";
const SEARCH = "https://example.com/search?q=%s";
const CAL = "https://example.org/calendar";
const OUT = "https://example.net/outside";

type Node = { guid: string; typeCode?: number; title?: string; uri?: string; children?: Node[] };

/** The guid of the first bookmark of `url`. */
async function guidOf(url: string) {
  return (await PlacesUtils.bookmarks.fetch({ url }))?.guid as string;
}

/** A URL's keyword without POST data (null for none) and its tags, sorted, as Places has them. */
async function metaOf(url: string) {
  let keyword: string | null = null;
  await PlacesUtils.keywords.fetch({ url }, (e: { keyword: string; postData: string | null }) => {
    if (!e.postData) keyword = e.keyword;
  });
  const tags = [...PlacesUtils.tagging.getTagsForURI(Services.io.newURI(url))].sort();
  return { keyword, tags };
}

/** Waits until Places has `want` for `url`. */
async function untilMeta(
  url: string,
  want: { keyword: string | null; tags: string[] },
  msg: string,
) {
  let last = "";
  const wanted = JSON.stringify(want);
  await waitUntil(async () => {
    last = JSON.stringify(await metaOf(url));
    return last === wanted;
  }, msg).catch((e) => {
    Assert.equal(last, wanted, msg);
    throw e;
  });
  Assert.ok(true, msg);
}

/** The base as saved in the profile. */
async function savedBase() {
  return JSON.parse(await IOUtils.readUTF8(mirror.basePath));
}

/** The status bar's error segment, where the mirror's line warnings show. */
const errorSegment = () =>
  document.getElementById("vimma-statusbar")?.querySelector('[data-segment="error"]')
    ?.textContent ?? "";

/** Until everything a change started has run (as browser_vimma_bookmarks_file_outside.js). */
async function quiet() {
  const idle = () => mirror.burstTimer === null && mirror.settleTimer === null;
  await waitUntil(idle, "no burst or settle waiting");
  await mirror.tick(true);
  await mirror.settledRuns();
  await waitUntil(idle, "and none after the run");
  await mirror.settledRuns();
}

/** Writes config.toml's `[bookmarks]` table (empty: the defaults) and reads it. */
async function setBookmarksConfig(lines: string[] = []) {
  await IOUtils.writeUTF8(configFile, lines.length ? `[bookmarks]\n${lines.join("\n")}\n` : "");
  await ConfigHost.reload();
}

/** Writes bookmarks.toml as one `[bookmarks.work]` table and waits for its run. */
async function load(lines: string[]) {
  await IOUtils.writeUTF8(bookmarksFile, ["[bookmarks.work]", ...lines, ""].join("\n"));
  await quiet();
}

/** Every keyword and tag these tests use, and their bookmarks, gone; the base dropped. */
async function reset() {
  await mirror.forget();
  await IOUtils.remove(bookmarksFile, { ignoreAbsent: true });
  await setBookmarksConfig();
  await mirror.forget();
  for (const parent of [toolbarGuid, menuGuid, unfiledGuid]) {
    const tree = (await PlacesUtils.promiseBookmarksTree(parent)) as Node;
    for (const c of tree.children ?? []) await PlacesUtils.bookmarks.remove(c.guid);
  }
  // The URLs tasks give keywords or tags, so that a task that fails leaves none behind.
  for (const url of [
    GUIDE,
    SEARCH,
    CAL,
    OUT,
    MAIL,
    OTHER,
    EVIL,
    ELSE,
    ORPHAN,
    "https://example.com/wiki",
    "javascript:void(0)",
  ]) {
    const uri = Services.io.newURI(url);
    if (PlacesUtils.tagging.getTagsForURI(uri).length) PlacesUtils.tagging.untagURI(uri, null);
    const keywords: string[] = [];
    await PlacesUtils.keywords.fetch({ url }, (e: { keyword: string }) => keywords.push(e.keyword));
    for (const keyword of keywords) await PlacesUtils.keywords.remove(keyword);
  }
  await mirror.settledRuns();
  // A base without tables keeps what is withheld across forget; these tests start from none.
  await IOUtils.remove(mirror.basePath, { ignoreAbsent: true });
  mirror.base = undefined;
  mirror.privateMeta.clear();
  await mirror.savePrivate();
  mirror.metaWarnings = [];
  mirror.report([], []);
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

/** Opens a private window and focuses it: Places changes now come from it. */
async function privateWindow() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  return priv;
}

async function closePrivate(priv: BrowserWindow) {
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
}

requestLongerTimeout(5);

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

const TABLE = [
  `"docs/Guide" = { url = "${GUIDE}", keyword = "g", tags = ["docs", "vimma"] }`,
  `"Search" = { url = "${SEARCH}", keyword = "srch" }`,
  `"Calendar" = "${CAL}"`,
];

addTidyTask(async function a_table_line_sets_the_keyword_and_tags_in_places() {
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "the guide's keyword and tags");
  await untilMeta(SEARCH, { keyword: "srch", tags: [] }, "the search's keyword");
  await untilMeta(CAL, { keyword: null, tags: [] }, "a string line gets none");
  const base = await savedBase();
  const work = base.tables.find((t: { name: string }) => t.name === "work");
  Assert.equal(work.meta, true, "the base knows the table's keywords and tags");
  Assert.deepEqual(
    work.entries.find((e: { url?: string }) => e.url === GUIDE).meta,
    { owned: true, keyword: "g", tags: ["docs", "vimma"] },
    "and stores the line's",
  );
  Assert.equal(mirror.burstTimer, null, "the mirror's own writes start no burst");
});

addTidyTask(async function a_load_that_sets_keywords_names_them_in_the_status_bar() {
  await IOUtils.writeUTF8(bookmarksFile, ["[bookmarks.work]", ...TABLE, ""].join("\n"));
  await waitForNotice("bookmarks.toml: keywords set in work: g → example.com, srch → example.com");
  await quiet();
  // Six keywords: five are named, the sixth counted.
  const six = ["a", "b", "c", "d", "e", "f"].map(
    (k) => `"${k}" = { url = "https://example.com/${k}", keyword = "${k}" }`,
  );
  await IOUtils.writeUTF8(bookmarksFile, ["[bookmarks.work]", ...TABLE, ...six, ""].join("\n"));
  await waitForNotice(
    "bookmarks.toml: keywords set in work: a → example.com, b → example.com, c → example.com, d → example.com, e → example.com, and 1 more",
  );
  await quiet();
});

addTidyTask(async function removing_keyword_and_tags_from_a_table_line_removes_them() {
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  await load([`"docs/Guide" = { url = "${GUIDE}", tags = ["docs"] }`, ...TABLE.slice(1)]);
  await untilMeta(GUIDE, { keyword: null, tags: ["docs"] }, "the keyword and one tag removed");
  await load([`"docs/Guide" = { url = "${GUIDE}" }`, ...TABLE.slice(1)]);
  await untilMeta(GUIDE, { keyword: null, tags: [] }, "a table without them removes both");
  // A line removed from the file takes its tags with it once no bookmark of the URL is left.
  await load([`"docs/Guide" = { url = "${GUIDE}", keyword = "g", tags = ["docs"] }`]);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs"] }, "set again");
  await load([`"Calendar" = "${CAL}"`]);
  await untilMeta(GUIDE, { keyword: null, tags: [] }, "the line's removal takes both");
});

addTidyTask(async function a_string_line_leaves_a_library_keyword_and_tags_alone() {
  await load(TABLE);
  await untilMeta(CAL, { keyword: null, tags: [] }, "none yet");
  const before = await IOUtils.readUTF8(bookmarksFile);
  await PlacesUtils.keywords.insert({ keyword: "cal", url: CAL });
  PlacesUtils.tagging.tagURI(Services.io.newURI(CAL), ["dates"]);
  await quiet();
  await untilMeta(CAL, { keyword: "cal", tags: ["dates"] }, "kept");
  // A load of the file again leaves them too.
  await load([...TABLE, `"Other" = "https://example.com/other"`]);
  await untilMeta(CAL, { keyword: "cal", tags: ["dates"] }, "kept by a load");
  Assert.equal(
    await IOUtils.readUTF8(bookmarksFile),
    `${before.trimEnd()}\n"Other" = "https://example.com/other"\n`,
    "and the file is not written (Delivery step 2: the file to Places only)",
  );
});

addTidyTask(async function a_keyword_typed_after_open_opens_the_bookmark() {
  await load(TABLE);
  await untilMeta(SEARCH, { keyword: "srch", tags: [] }, "set");
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  const browser = tab.linkedBrowser;
  let loaded = BrowserTestUtils.browserLoaded(browser, false, GUIDE);
  await runCommandLine("open g");
  await loaded;
  Assert.equal(browser.currentURI.spec, GUIDE, ":open g opens the guide");
  const query = "https://example.com/search?q=fetch";
  loaded = BrowserTestUtils.browserLoaded(browser, false, query);
  await runCommandLine("open srch fetch");
  await loaded;
  Assert.equal(browser.currentURI.spec, query, ":open srch fetch fills %s");
  BrowserTestUtils.removeTab(tab);
});

addTidyTask(async function a_keyword_of_a_bookmark_outside_the_file_is_not_taken() {
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: OUT, title: "outside" });
  await PlacesUtils.keywords.insert({ keyword: "g", url: OUT });
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: null, tags: ["docs", "vimma"] }, "the tags apply, not g");
  await untilMeta(OUT, { keyword: "g", tags: [] }, "the outside bookmark keeps g");
  await waitUntil(
    () => errorSegment().includes(`bookmarks.toml:2: keyword g belongs to ${OUT}; not set`),
    "the status bar says why",
  );
  // A load once the outside keyword is gone sets it, and the warning goes.
  await PlacesUtils.keywords.remove("g");
  await load([...TABLE, `"x" = "https://example.com/x"`]);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set once free");
  await waitUntil(() => !errorSegment().includes("belongs to"), "no warning left");
});

addTidyTask(async function a_keyword_equal_to_an_engine_alias_is_reported() {
  await SearchTestUtils.installSearchExtension({
    name: "VimmaMetaEngine",
    keyword: "wk",
    search_url: "https://example.com/engine",
    search_url_get_params: "q={searchTerms}",
  });
  await load([`"Wiki" = { url = "https://example.com/wiki", keyword = "wk" }`]);
  await untilMeta("https://example.com/wiki", { keyword: "wk", tags: [] }, "set all the same");
  await waitUntil(
    () =>
      errorSegment().includes(
        "bookmarks.toml:2: keyword wk never matches: VimmaMetaEngine has that alias",
      ),
    "the status bar says the alias wins",
  );
  await PlacesUtils.keywords.remove("wk");
});

addTidyTask(async function a_javascript_line_gets_no_keyword_while_bookmarklets_is_none() {
  const JS = "javascript:void(0)";
  const line = `"Mark" = { url = "${JS}", keyword = "js", tags = ["script"] }`;
  await load([line, ...TABLE]);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "the rest applies");
  Assert.equal(await PlacesUtils.keywords.fetch("js"), null, "no keyword for the bookmarklet");
  Assert.deepEqual((await metaOf(JS)).tags, [], "nor tags");
  Assert.equal(await PlacesUtils.bookmarks.fetch({ url: JS }), null, "nor the bookmark");
  // What Places already has for the URL stays as it is.
  await PlacesUtils.keywords.insert({ keyword: "mine", url: JS });
  await load([line, ...TABLE, `"x" = "https://example.com/x"`]);
  await untilMeta(JS, { keyword: "mine", tags: [] }, "the user's own keyword is left alone");
  await PlacesUtils.keywords.remove("mine");
  // With the user's leave, the keyword comes with the bookmark.
  await setBookmarksConfig(['bookmarklets = "user"']);
  await quiet();
  await untilMeta(JS, { keyword: "js", tags: ["script"] }, "set under bookmarklets = user");
});

// Under "all" these changes are written to the file instead (Behaviour 13): see
// a_library_keyword_and_tag_change_is_written_under_all_and_put_back_under_vimma.
for (const writeBack of ["vimma"]) {
  addTidyTask(async function a_library_tag_change_of_a_table_line_is_put_back_its_keyword_stays() {
    info(`write_back = "${writeBack}"`);
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    await load(TABLE);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    const text = await IOUtils.readUTF8(bookmarksFile);
    const putBack = 'bookmarks.toml: Firefox change to "work" put back (write_back = "vimma")';
    // The Library's keyword field replaces the bookmark's keyword.
    await PlacesUtils.keywords.insert({ keyword: "h", url: GUIDE });
    PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["new"]);
    PlacesUtils.tagging.untagURI(Services.io.newURI(GUIDE), ["docs"]);
    await waitForNotice(putBack);
    // The tags come back from the file. The keyword given in Firefox is not the file's to
    // replace (Behaviour 6): it stays, and the line says how to get its own.
    await untilMeta(GUIDE, { keyword: "h", tags: ["docs", "vimma"] }, "the tags are put back");
    await waitUntil(
      () =>
        errorSegment().includes(
          `bookmarks.toml:2: keyword g not set: ${GUIDE} keeps h, set outside the file; remove it in Firefox to use g`,
        ),
      "the status bar says why g is not set",
    );
    Assert.equal((await savedBase()).fileKeywords.length, 1, "only srch is the file's now");
    // Removed in Firefox, the URL is free for the line's keyword again.
    await PlacesUtils.keywords.remove("h");
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "the line's keyword is set");
    await quiet();
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "the file is not written");
  });

  addTidyTask(async function a_keyword_of_the_files_removed_in_firefox_is_put_back() {
    info(`write_back = "${writeBack}"`);
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    await load(TABLE);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    const text = await IOUtils.readUTF8(bookmarksFile);
    await quiet();
    await PlacesUtils.keywords.remove("g");
    await waitForNotice('bookmarks.toml: Firefox change to "work" put back (write_back = "vimma")');
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "put back from the file");
    await quiet();
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "the file is not written");
  });
}

addTidyTask(async function the_first_run_removes_no_keyword_or_tag() {
  // A folder the table takes over (bookmarks-file Behaviour 18), whose bookmark already has a
  // keyword and a tag: both stay, the keyword in place of the line's and the tag beside its.
  const work = await PlacesUtils.bookmarks.insert({
    parentGuid: toolbarGuid,
    type: PlacesUtils.bookmarks.TYPE_FOLDER,
    title: "work",
  });
  await PlacesUtils.bookmarks.insert({ parentGuid: work.guid, url: GUIDE, title: "Guide" });
  await PlacesUtils.bookmarks.insert({ parentGuid: work.guid, url: CAL, title: "Calendar" });
  await PlacesUtils.keywords.insert({ keyword: "old", url: GUIDE });
  PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["kept"]);
  await PlacesUtils.keywords.insert({ keyword: "cal", url: CAL });
  PlacesUtils.tagging.tagURI(Services.io.newURI(CAL), ["dates"]);
  await load([
    `"Guide" = { url = "${GUIDE}", keyword = "g", tags = ["docs"] }`,
    `"Calendar" = "${CAL}"`,
  ]);
  await untilMeta(GUIDE, { keyword: "old", tags: ["docs", "kept"] }, "the keyword and tag kept");
  Assert.equal(await PlacesUtils.keywords.fetch("g"), null, "the line's keyword is not set");
  await waitUntil(
    () =>
      errorSegment().includes(
        `bookmarks.toml:2: keyword g not set: ${GUIDE} keeps old, set outside the file; remove it in Firefox to use g`,
      ),
    "and the line says why",
  );
  await untilMeta(CAL, { keyword: "cal", tags: ["dates"] }, "the string line's left as they are");
  // A later load leaves what the first run kept beside the line, while the line is unchanged.
  await load([
    `"Guide" = { url = "${GUIDE}", keyword = "g", tags = ["docs"] }`,
    `"Calendar" = "${CAL}"`,
    `"x" = "https://example.com/x"`,
  ]);
  await untilMeta(GUIDE, { keyword: "old", tags: ["docs", "kept"] }, "still kept");
  await PlacesUtils.keywords.remove("old");
});

addTidyTask(async function a_post_data_keyword_is_left_alone() {
  await PlacesUtils.keywords.insert({ keyword: "form", url: GUIDE, postData: "q=%s" });
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "the line's keyword beside it");
  let form = await PlacesUtils.keywords.fetch("form");
  Assert.equal(form?.postData, "q=%s", "the POST keyword stays");
  await load([`"docs/Guide" = { url = "${GUIDE}" }`, ...TABLE.slice(1)]);
  await untilMeta(GUIDE, { keyword: null, tags: [] }, "the line's removed");
  form = await PlacesUtils.keywords.fetch("form");
  Assert.equal(form?.url.href, GUIDE, "the POST keyword is never removed");
  await PlacesUtils.keywords.remove("form");
});

for (const writeBack of ["all", "vimma"]) {
  addTidyTask(async function a_private_window_tag_change_is_withheld() {
    info(`write_back = "${writeBack}"`);
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    await load(TABLE);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    const text = await IOUtils.readUTF8(bookmarksFile);
    const priv = await privateWindow();
    PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]);
    PlacesUtils.tagging.untagURI(Services.io.newURI(GUIDE), ["docs"]);
    await PlacesUtils.keywords.insert({ keyword: "pcal", url: CAL });
    Assert.ok(mirror.privateMeta.has(await guidOf(GUIDE)), "the guide's bookmark is marked");
    Assert.ok(mirror.privateMeta.has(await guidOf(CAL)), "and the calendar's");
    await quiet();
    await closePrivate(priv);
    await untilMeta(
      GUIDE,
      { keyword: "g", tags: ["docs", "secret", "vimma"] },
      "the private tag stays in Places beside the line, the removed one is put back",
    );
    await untilMeta(CAL, { keyword: "pcal", tags: [] }, "a string line's private keyword stays");
    const base = await savedBase();
    Assert.deepEqual(
      base.withheld,
      { keywords: ["pcal"], tags: [{ url: GUIDE, tags: ["secret"] }] },
      "the base withholds both",
    );
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "nothing written");
    // Later loads keep them withheld, and keep them in Places. The put-back above ran with the
    // private window in front, so its own writes were marked too: the next run that applies its
    // plan takes those marks.
    await load([...TABLE, `"x" = "https://example.com/x"`]);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "secret", "vimma"] }, "still there");
    Assert.deepEqual((await savedBase()).withheld, base.withheld, "still withheld");
    Assert.equal(mirror.privateMeta.size, 0, "the marks went with the run that applied its plan");
  });

  // Places commits a keyword before it tells its observers (keywords.insert awaits a fetch of
  // the URL's bookmarks first), so a run can read it before the mirror has marked its bookmark.
  addTidyTask(async function a_keyword_whose_event_comes_after_a_run_read_it_is_withheld() {
    info(`write_back = "${writeBack}"`);
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    await load(TABLE);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    const text = await IOUtils.readUTF8(bookmarksFile);
    const priv = await privateWindow();
    const onMetaEvents = mirror.onMetaEvents;
    type Events = Parameters<typeof onMetaEvents>[0];
    const late: Events[] = [];
    mirror.onMetaEvents = function (events: Events) {
      const keyword = events.filter((e) => e.type === "bookmark-keyword-changed");
      if (keyword.length) late.push(keyword);
      return onMetaEvents.call(
        this,
        events.filter((e) => e.type !== "bookmark-keyword-changed"),
      );
    };
    try {
      PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]);
      PlacesUtils.tagging.untagURI(Services.io.newURI(GUIDE), ["docs"]);
      await PlacesUtils.keywords.insert({ keyword: "pcal", url: CAL });
      // The tags' burst runs and reads the keyword while its event is held back.
      await quiet();
    } finally {
      mirror.onMetaEvents = onMetaEvents;
    }
    Assert.ok(late.length, "the keyword's event was held back");
    for (const events of late) mirror.onMetaEvents(events);
    Assert.ok(mirror.privateMeta.has(await guidOf(CAL)), "the calendar is marked once it comes");
    await quiet();
    await closePrivate(priv);
    await untilMeta(CAL, { keyword: "pcal", tags: [] }, "the keyword stays in Places");
    await quiet();
    Assert.deepEqual(
      (await savedBase()).withheld,
      { keywords: ["pcal"], tags: [{ url: GUIDE, tags: ["secret"] }] },
      "the base withholds both",
    );
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "nothing written");
  });
}

addTidyTask(async function a_synced_keyword_read_with_a_private_window_in_front_is_written_later() {
  await setBookmarksConfig([`write_back = "all"`]);
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  const text = await IOUtils.readUTF8(bookmarksFile);
  const priv = await privateWindow();
  const source = PlacesUtils.bookmarks.SOURCES.SYNC;
  await PlacesUtils.keywords.insert({ keyword: "scal", url: CAL, source });
  await quiet();
  Assert.ok(!mirror.privateMeta.has(await guidOf(CAL)), "a synced keyword is not marked");
  Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "not written while it is in front");
  await closePrivate(priv);
  // The next change of the folder starts the run that reads it with no private window in front.
  await PlacesUtils.bookmarks.update({ guid: await guidOf(CAL), title: "Dates" });
  await waitUntil(
    async () =>
      (await IOUtils.readUTF8(bookmarksFile)).includes(`url = "${CAL}", keyword = "scal"`),
    "then the keyword is written",
  );
  await quiet();
  Assert.deepEqual(
    (await savedBase()).withheld ?? { keywords: [], tags: [] },
    { keywords: [], tags: [] },
    "and nothing is withheld",
  );
});

// A normal window's change is read as Places has it, its event come or not.
addTidyTask(async function a_keyword_whose_event_comes_late_without_a_private_window_is_written() {
  await setBookmarksConfig([`write_back = "all"`]);
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  const onMetaEvents = mirror.onMetaEvents;
  type Events = Parameters<typeof onMetaEvents>[0];
  const late: Events[] = [];
  mirror.onMetaEvents = function (events: Events) {
    const keyword = events.filter((e) => e.type === "bookmark-keyword-changed");
    if (keyword.length) late.push(keyword);
    return onMetaEvents.call(
      this,
      events.filter((e) => e.type !== "bookmark-keyword-changed"),
    );
  };
  try {
    PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["more"]);
    await PlacesUtils.keywords.insert({ keyword: "ncal", url: CAL });
    await quiet();
  } finally {
    mirror.onMetaEvents = onMetaEvents;
  }
  Assert.ok(late.length, "the keyword's event was held back");
  const file = await IOUtils.readUTF8(bookmarksFile);
  Assert.ok(file.includes(`url = "${CAL}", keyword = "ncal"`), "the keyword is written");
  Assert.ok(file.includes(`"docs", "more", "vimma"`), "and the tag");
  for (const events of late) mirror.onMetaEvents(events);
  await quiet();
});

addTidyTask(async function every_base_the_mirror_saves_keeps_what_is_withheld() {
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  const priv = await privateWindow();
  PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]);
  await quiet();
  await closePrivate(priv);
  const withheld = { keywords: [], tags: [{ url: GUIDE, tags: ["secret"] }] };
  Assert.deepEqual((await savedBase()).withheld, withheld, "withheld");

  // The merge's own save (an outside rename written under "all").
  await PlacesUtils.bookmarks.update({ guid: await guidOf(CAL), title: "Dates" });
  await waitUntil(
    async () => (await IOUtils.readUTF8(bookmarksFile)).includes('"Dates" = '),
    "the rename is written",
  );
  await quiet();
  Assert.deepEqual((await savedBase()).withheld, withheld, "kept by the merge's base");

  // A run that asks (most of the table removed) and is not answered.
  await SpecialPowers.pushPrefEnv({ set: [["vimma.bookmarks.askMs", 500]] });
  const many = Array.from({ length: 30 }, (_, i) => `"m${i}" = "https://example.com/m${i}"`);
  await load([...TABLE, ...many]);
  await IOUtils.writeUTF8(bookmarksFile, ["[bookmarks.work]", TABLE[0], ""].join("\n"));
  await waitUntil(() => mirror.paused?.why === "declined", "the run asks");
  Assert.deepEqual((await savedBase()).withheld, withheld, "kept while it asks");
  await waitUntil(() => !mirror.cancelAsk, "no answer");
  await SpecialPowers.popPrefEnv();

  // :bookmarks forget, and the first load after it.
  await mirror.forget();
  const forgotten = await savedBase();
  Assert.deepEqual(forgotten.tables, [], "forgotten");
  Assert.deepEqual(forgotten.withheld, withheld, "still withheld");
  await load([...TABLE, `"y" = "https://example.com/y"`]);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "secret", "vimma"] }, "the tag stays");
  Assert.deepEqual((await savedBase()).withheld, withheld, "the first load after it keeps it");
});

addTidyTask(
  async function a_private_change_marks_every_bookmark_of_the_url_and_a_keywords_former_one() {
    await load(TABLE);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    const outside = await PlacesUtils.bookmarks.insert({
      parentGuid: menuGuid,
      url: OUT,
      title: "outside",
    });
    const second = await PlacesUtils.bookmarks.insert({
      parentGuid: unfiledGuid,
      url: GUIDE,
      title: "guide elsewhere",
    });
    const priv = await privateWindow();
    // The private window gives the guide's keyword to a bookmark outside the file: Places moves it.
    await PlacesUtils.keywords.insert({ keyword: "g", url: OUT });
    const marked = [...mirror.privateMeta.keys()];
    await quiet();
    await closePrivate(priv);
    Assert.ok(marked.includes(outside.guid), "the bookmark outside the mirrored folders");
    Assert.ok(marked.includes(await guidOf(GUIDE)), "the bookmarks of the URL the keyword left");
    Assert.ok(marked.includes(second.guid), "every one of them");
    Assert.deepEqual((await savedBase()).withheld.keywords, ["g"], "the keyword is withheld");
    await untilMeta(OUT, { keyword: "g", tags: [] }, "and stays where the private window put it");
    await waitUntil(
      () =>
        errorSegment().includes("bookmarks.toml:2: keyword g belongs to another bookmark; not set"),
      "the line does not take it back",
    );
    Assert.ok(
      !errorSegment().includes(OUT),
      "where a private window put the keyword is not shown in other windows",
    );
  },
);

addTidyTask(async function private_marks_last_until_a_run_applies_its_plan() {
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  // A file with an error pauses: its runs apply nothing.
  await load([...TABLE, '"bad" = 1']);
  await waitUntil(() => mirror.paused?.why === "error", "paused");
  const priv = await privateWindow();
  PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]);
  await quiet();
  await closePrivate(priv);
  const guide = await guidOf(GUIDE);
  Assert.ok(mirror.privateMeta.has(guide), "a paused run keeps the mark");
  Assert.ok(
    JSON.parse(await IOUtils.readUTF8(mirror.privatePath)).guids.includes(guide),
    "in the profile too",
  );
  await load(TABLE);
  await waitUntil(() => !mirror.paused, "reads again");
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "secret", "vimma"] }, "kept in Places");
  Assert.deepEqual(
    (await savedBase()).withheld,
    { keywords: [], tags: [{ url: GUIDE, tags: ["secret"] }] },
    "withheld by the run that applied",
  );
  Assert.ok(!mirror.privateMeta.has(guide), "which drops the mark");
  Assert.ok(!(await IOUtils.exists(mirror.privatePath)), "and the file of marks");
});

addTidyTask(async function a_private_tag_of_a_url_without_bookmarks_stays_withheld() {
  await load(TABLE);
  const outside = await PlacesUtils.bookmarks.insert({
    parentGuid: menuGuid,
    url: OUT,
    title: "outside",
  });
  const priv = await privateWindow();
  PlacesUtils.tagging.tagURI(Services.io.newURI(OUT), ["secret"]);
  await closePrivate(priv);
  // Outside the mirrored folders no burst starts: the next run that applies records it.
  await load([...TABLE, `"x" = "https://example.com/x"`]);
  const withheld = { keywords: [], tags: [{ url: OUT, tags: ["secret"] }] };
  Assert.deepEqual((await savedBase()).withheld, withheld, "withheld");
  // Its bookmark gets another URL: the old URL keeps its tag with no bookmark (Research), which
  // is read and stays withheld.
  await PlacesUtils.bookmarks.update({ guid: outside.guid, url: `${OUT}/moved` });
  Assert.deepEqual((await metaOf(OUT)).tags, ["secret"], "the tag is left in Places");
  Assert.equal(await PlacesUtils.bookmarks.fetch({ url: OUT }), null, "with no bookmark");
  await load([...TABLE, `"y" = "https://example.com/y"`]);
  Assert.deepEqual((await savedBase()).withheld, withheld, "still withheld");
});

addTidyTask(async function private_marks_survive_a_quit_before_their_run() {
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  // No burst runs before the quit.
  await SpecialPowers.pushPrefEnv({ set: [["vimma.bookmarks.burstMs", 600_000]] });
  const priv = await privateWindow();
  PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]);
  await closePrivate(priv);
  const guide = await guidOf(GUIDE);
  await mirror.privateSaved;
  Assert.deepEqual(
    JSON.parse(await IOUtils.readUTF8(mirror.privatePath)),
    { version: 1, guids: [guide], added: [], changed: [] },
    "the mark is in the profile at once",
  );
  mirror.stop();
  await SpecialPowers.popPrefEnv();
  Assert.equal(mirror.privateMeta.size, 0, "stopped: nothing in memory");
  mirror.start();
  await waitUntil(() => mirror.ready, "started again");
  await mirror.settledRuns();
  await quiet();
  Assert.deepEqual(
    (await savedBase()).withheld,
    { keywords: [], tags: [{ url: GUIDE, tags: ["secret"] }] },
    "the first run after the start withholds it",
  );
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "secret", "vimma"] }, "kept in Places");
  Assert.ok(!(await IOUtils.exists(mirror.privatePath)), "the marks are dropped after it");
});

addTidyTask(async function keywords_and_tags_are_read_with_no_pref_set() {
  // On by default: the feature pref that kept them off while they were built is gone.
  Assert.ok(!Services.prefs.prefHasDefaultValue("vimma.feature.bookmarksMeta"), "no such pref");
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "the line's are set");
  Assert.ok(mirror.metaListener, "and keyword and tag events are followed");
});

const MAIL = "https://example.net/mail";
const OTHER = "https://example.com/other?q=%s";

/** The URL a keyword leads to, or null. */
async function keywordUrl(keyword: string) {
  return (await PlacesUtils.keywords.fetch(keyword))?.url.href ?? null;
}

/** Runs `fn` while the mirror takes every Places change for a private window's. */
async function asPrivate<T>(fn: () => T | Promise<T>) {
  const was = mirror.privateNow;
  mirror.privateNow = () => true;
  try {
    return await fn();
  } finally {
    mirror.privateNow = was;
  }
}

/** Runs `before` once, as the next keyword and tag apply starts, then the apply itself. */
function beforeNextMetaApply(before: () => Promise<void>) {
  const applyMeta = mirror.applyMeta;
  mirror.applyMeta = async function (...args: Parameters<typeof applyMeta>) {
    mirror.applyMeta = applyMeta;
    await before();
    return applyMeta.apply(this, args);
  };
}

addTidyTask(async function a_line_naming_the_url_of_a_keyword_set_outside_does_not_take_it() {
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: MAIL, title: "mail" });
  await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
  await load([
    `"mail" = { url = "${MAIL}", keyword = "z" }`,
    `"other" = { url = "${OTHER}", keyword = "m" }`,
  ]);
  Assert.equal(await keywordUrl("m"), MAIL, "one load: the keyword stays");
  Assert.equal(await keywordUrl("z"), null, "and the line's own one is not set over it");
  await waitUntil(
    () =>
      errorSegment().includes(
        `bookmarks.toml:2: keyword z not set: ${MAIL} keeps m, set outside the file; remove it in Firefox to use z`,
      ),
    "the line says why",
  );
  Assert.deepEqual(
    mirror.metaWarnings.map((e: { line: number; message: string }) => e.line),
    [2, 3],
    "both lines are reported",
  );
  await reset();

  // Over two loads: a line that owns the URL, then one that names its keyword.
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: MAIL, title: "mail" });
  await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
  await load([`"mail" = { url = "${MAIL}" }`]);
  Assert.equal(await keywordUrl("m"), MAIL, "a line without a keyword keeps it");
  await load([`"mail" = { url = "${MAIL}" }`, `"other" = { url = "${OTHER}", keyword = "m" }`]);
  Assert.equal(await keywordUrl("m"), MAIL, "two loads: the keyword stays");
  await waitUntil(
    () => errorSegment().includes(`bookmarks.toml:3: keyword m belongs to ${MAIL}; not set`),
    "reported",
  );
  await PlacesUtils.keywords.remove("m");
});

addTidyTask(async function a_keyword_taken_while_the_run_applies_is_not_moved() {
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: OUT, title: "outside" });
  // Planned while free; another writer gives it to OUT just before the mirror's insert.
  beforeNextMetaApply(() => PlacesUtils.keywords.insert({ keyword: "g", url: OUT }));
  await load(TABLE);
  Assert.equal(await keywordUrl("g"), OUT, "the other writer's keyword stays");
  await waitUntil(
    () => errorSegment().includes(`bookmarks.toml:2: keyword g belongs to ${OUT}; not set`),
    "reported",
  );
});

addTidyTask(async function a_keyword_given_to_the_url_while_the_run_applies_is_not_replaced() {
  // Planned while the guide had no keyword; the user gives it one just before the mirror's
  // insert, which would replace it (keywords.insert keeps one per URL).
  beforeNextMetaApply(() => PlacesUtils.keywords.insert({ keyword: "mine", url: GUIDE }));
  await load(TABLE);
  Assert.equal(await keywordUrl("mine"), GUIDE, "the keyword given meanwhile stays");
  Assert.equal(await keywordUrl("g"), null, "the line's is not set");
  await waitUntil(
    () =>
      errorSegment().includes(
        `bookmarks.toml:2: keyword g not set: ${GUIDE} keeps mine, set outside the file; remove it in Firefox to use g`,
      ),
    "reported",
  );
  await dropKeywords("mine");
});

addTidyTask(async function a_private_change_during_the_mirrors_own_write_is_marked() {
  // A private window tags the guide while the mirror is writing that URL's keyword.
  let guid = "";
  beforeNextMetaApply(async () => {
    guid = await guidOf(GUIDE);
    const insert = PlacesUtils.keywords.insert;
    PlacesUtils.keywords.insert = async function (...args: Parameters<typeof insert>) {
      PlacesUtils.keywords.insert = insert;
      const r = await insert.apply(this, args);
      await asPrivate(async () => {
        PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]);
        await waitUntil(() => mirror.privateMeta.has(guid), "marked while the mirror writes");
      });
      return r;
    };
  });
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "secret", "vimma"] }, "the tag stays");
  Assert.deepEqual(
    (await savedBase()).withheld,
    { keywords: [], tags: [{ url: GUIDE, tags: ["secret"] }] },
    "withheld",
  );
});

addTidyTask(async function a_private_change_during_a_run_keeps_its_mark() {
  const outside = await PlacesUtils.bookmarks.insert({
    parentGuid: menuGuid,
    url: OUT,
    title: "outside",
  });
  await asPrivate(() => PlacesUtils.tagging.tagURI(Services.io.newURI(OUT), ["one"]));
  await waitUntil(() => mirror.privateMeta.has(outside.guid), "marked");
  // Marked again while the run that read the first mark applies: that run leaves the new one.
  beforeNextMetaApply(async () => {
    const was = mirror.privateMeta.get(outside.guid);
    await asPrivate(() => PlacesUtils.tagging.tagURI(Services.io.newURI(OUT), ["two"]));
    await waitUntil(() => mirror.privateMeta.get(outside.guid) !== was, "marked again");
  });
  await load(TABLE);
  Assert.ok(mirror.privateMeta.has(outside.guid), "the later mark stays for the next run");
});

addTidyTask(async function a_keyword_set_by_a_run_that_is_not_a_load_is_named() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: OUT, title: "outside" });
  await PlacesUtils.keywords.insert({ keyword: "g", url: OUT });
  await load(TABLE);
  await PlacesUtils.keywords.remove("g");
  // A Library rename of a mirrored bookmark: a run that is no load, which now sets `g`.
  await PlacesUtils.bookmarks.update({ guid: await guidOf(CAL), title: "Dates" });
  await waitForNotice(/bookmarks\.toml: keywords set in work: g → example\.com/);
  Assert.equal(await keywordUrl("g"), GUIDE, "set");
  // Putting back the file's own keyword names nothing.
  await quiet();
  await PlacesUtils.keywords.remove("g");
  await waitForNotice('bookmarks.toml: Firefox change to "work" put back (write_back = "vimma")');
  Assert.equal(await keywordUrl("g"), GUIDE, "put back");
});

for (const how of ["fail", "ask"]) {
  addTidyTask(async function a_merge_that_asks_or_fails_keeps_what_is_withheld() {
    info(how);
    await SpecialPowers.pushPrefEnv({ set: [["vimma.bookmarks.askMs", 500]] });
    const many = Array.from({ length: 30 }, (_, i) => `"m${i}" = "https://example.com/m${i}"`);
    await load([...TABLE, ...many]);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    const withheld = { keywords: [], tags: [{ url: GUIDE, tags: ["secret"] }] };
    // One burst: a private tag, and a Library change the merge cannot write at once.
    await asPrivate(() => PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]));
    if (how === "ask") {
      for (let i = 0; i < 25; i++) {
        await PlacesUtils.bookmarks.remove(await guidOf(`https://example.com/m${i}`));
      }
      await waitUntil(() => mirror.paused?.why === "declined", "the merge asks");
      Assert.deepEqual((await savedBase()).withheld, withheld, "kept while it asks");
      await waitUntil(() => !mirror.cancelAsk, "no answer");
    } else {
      // The file can be read but not written: its folder takes no new file (the write's temporary).
      await IOUtils.setPermissions(dir, 0o555);
      try {
        await PlacesUtils.bookmarks.update({ guid: await guidOf(CAL), title: "Dates" });
        await waitUntil(() => mirror.paused, "paused");
        Assert.deepEqual((await savedBase()).withheld, withheld, "kept when the write fails");
      } finally {
        await IOUtils.setPermissions(dir, 0o755);
      }
    }
    await SpecialPowers.popPrefEnv();
  });
}

addTidyTask(async function a_run_that_asks_keeps_a_private_change_it_read() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await SpecialPowers.pushPrefEnv({ set: [["vimma.bookmarks.askMs", 500]] });
  const many = Array.from({ length: 30 }, (_, i) => `"m${i}" = "https://example.com/m${i}"`);
  await load([...TABLE, ...many]);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  // Paused by an error, so the private tag waits for the next run: the one that asks.
  await load([...TABLE, ...many, `"bad" = 1`]);
  await asPrivate(() => PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]));
  await waitUntil(() => mirror.privateMeta.size > 0, "marked");
  await IOUtils.writeUTF8(bookmarksFile, ["[bookmarks.work]", TABLE[0], ""].join("\n"));
  await waitUntil(() => mirror.paused?.why === "declined", "the run asks");
  Assert.deepEqual(
    (await savedBase()).withheld,
    { keywords: [], tags: [{ url: GUIDE, tags: ["secret"] }] },
    "saved while it asks",
  );
  await waitUntil(() => !mirror.cancelAsk, "no answer");
  await SpecialPowers.popPrefEnv();
});

addTidyTask(async function a_base_without_tables_keeps_what_is_withheld_and_is_not_missing() {
  const outside = await PlacesUtils.bookmarks.insert({
    parentGuid: menuGuid,
    url: OUT,
    title: "outside",
  });
  await asPrivate(async () => {
    PlacesUtils.tagging.tagURI(Services.io.newURI(OUT), ["secret"]);
    await waitUntil(() => mirror.privateMeta.has(outside.guid), "marked");
  });
  await load(TABLE);
  const withheld = { keywords: [], tags: [{ url: OUT, tags: ["secret"] }] };
  Assert.deepEqual((await savedBase()).withheld, withheld, "withheld");
  // bookmarks.toml without a table: the base keeps only what is withheld.
  await IOUtils.writeUTF8(bookmarksFile, "");
  await quiet();
  const empty = await savedBase();
  Assert.deepEqual([empty.tables, empty.withheld], [[], withheld], "a base of what is withheld");
  // Then the file goes: nothing of it was mirrored, so this is no missing file.
  await IOUtils.remove(bookmarksFile);
  await quiet();
  Assert.equal(mirror.paused, null, "not paused");
  // The tables in config.toml, then none anywhere: the base still keeps what is withheld.
  await IOUtils.writeUTF8(configFile, ["[bookmarks.work]", ...TABLE, ""].join("\n"));
  await ConfigHost.reload();
  await quiet();
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "loaded from config.toml");
  await setBookmarksConfig();
  await quiet();
  const none = await savedBase();
  Assert.deepEqual([none.tables, none.withheld], [[], withheld], "no table anywhere");
  Assert.deepEqual(await metaOf(OUT), { keyword: null, tags: ["secret"] }, "still in Places");
});

addTidyTask(async function marks_are_read_after_a_save_still_writing() {
  mirror.privateMeta.set("aaaaaaaaaaaa", 1);
  // A deactivate and activate soon after a mark: the load waits for the save.
  void mirror.savePrivate();
  mirror.privateMeta.clear();
  await mirror.loadPrivate();
  Assert.deepEqual([...mirror.privateMeta.keys()], ["aaaaaaaaaaaa"], "the saved mark is read");
});

for (const writeBack of ["all", "vimma"]) {
  addTidyTask(async function a_keyword_set_outside_stays_through_later_edits_of_its_line() {
    info(`write_back = "${writeBack}"`);
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    for (const first of [
      `"mail" = { url = "${MAIL}" }`,
      `"mail" = { url = "${MAIL}", keyword = "m" }`,
    ]) {
      info(first);
      await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: MAIL, title: "mail" });
      await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
      await load([first]);
      Assert.equal(await keywordUrl("m"), MAIL, "the first run keeps it");
      await load([`"mail" = { url = "${MAIL}", tags = ["a"] }`]);
      await untilMeta(MAIL, { keyword: "m", tags: ["a"] }, "another change to the line keeps it");
      await load([`"mail" = { url = "${MAIL}" }`]);
      Assert.equal(await keywordUrl("m"), MAIL, "and the next");
      await load([`"mail" = { url = "${MAIL}" }`, `"other" = { url = "${OTHER}", keyword = "m" }`]);
      Assert.equal(await keywordUrl("m"), MAIL, "no other line takes it");
      await waitUntil(
        () => errorSegment().includes(`bookmarks.toml:3: keyword m belongs to ${MAIL}; not set`),
        "reported",
      );
      await PlacesUtils.keywords.remove("m");
      await reset();
      await setBookmarksConfig([`write_back = "${writeBack}"`]);
    }
  });
}

// Whose a keyword is (Behaviour 6, Design decision 5): the file removes, replaces or moves only
// a keyword it set itself, which the base records by word and URL (`fileKeywords`).

const EVIL = "https://example.com/evil?q=%s";
const ELSE = "https://example.net/else";
const mailLine = (rest = "") => `"mail" = { url = "${MAIL}"${rest} }`;
const evilLine = `"evil" = { url = "${EVIL}", keyword = "m" }`;
const xLine = `"x" = "https://example.com/x"`;

/** A bookmark of MAIL in the menu, outside the mirrored folders, with the keyword `m`. */
async function mailWithKeyword() {
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: MAIL, title: "mail" });
  await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
}

async function dropKeywords(...keywords: string[]) {
  for (const k of keywords) await PlacesUtils.keywords.remove(k);
}

type Edit = string[] | "forget" | "restart";
/** The edits by which a file once took `m`: after each, `m` must still lead to MAIL. */
const TAKEOVERS: [string, Edit[]][] = [
  [
    "a tag edit, then a line that names the keyword",
    [[mailLine()], [mailLine(', tags = ["a"]')], [mailLine(', tags = ["a"]'), evilLine]],
  ],
  [
    "the line names the keyword and drops it",
    [[mailLine(', keyword = "m"')], [mailLine()], [mailLine(), evilLine]],
  ],
  [
    "a new table line in a table that ran before",
    [
      [xLine],
      [xLine, mailLine()],
      [xLine, mailLine(', tags = ["a"]')],
      [xLine, mailLine(', tags = ["a"]'), evilLine],
    ],
  ],
  [
    "a string line turned into a table line",
    [
      [`"mail" = "${MAIL}"`],
      [mailLine()],
      [mailLine(', tags = ["a"]')],
      [mailLine(', tags = ["a"]'), evilLine],
    ],
  ],
  [
    "the line gets another URL",
    [
      [mailLine()],
      [`"mail" = { url = "${ELSE}" }`],
      [`"mail" = { url = "${ELSE}", tags = ["a"] }`],
      [`"mail" = { url = "${ELSE}", tags = ["a"] }`, evilLine],
    ],
  ],
  [
    "two lines of the URL",
    [
      [mailLine(), `"mail2" = { url = "${MAIL}" }`],
      [mailLine(', tags = ["a"]'), `"mail2" = { url = "${MAIL}", tags = ["a"] }`],
      [mailLine(', tags = ["a"]'), `"mail2" = { url = "${MAIL}", tags = ["a"] }`, evilLine],
    ],
  ],
  [
    "forget between the edits",
    [
      [mailLine()],
      "forget",
      [mailLine(', tags = ["a"]')],
      [mailLine(', tags = ["b"]')],
      [mailLine(', tags = ["b"]'), evilLine],
    ],
  ],
  [
    "a restart between the edits",
    [[mailLine()], "restart", [mailLine(', tags = ["a"]')], [mailLine(', tags = ["a"]'), evilLine]],
  ],
  [
    "the line names another keyword, then one names the first",
    [[mailLine()], [mailLine(', keyword = "new"')], [mailLine(', keyword = "new"'), evilLine]],
  ],
  [
    "the line names another keyword and drops it",
    [[mailLine()], [mailLine(', keyword = "new"')], [mailLine()], [mailLine(), evilLine]],
  ],
  [
    "another keyword on the line and the first on another, in one load",
    [[mailLine(', keyword = "z"'), evilLine]],
  ],
];

for (const writeBack of ["vimma", "all"]) {
  addTidyTask(async function a_keyword_set_in_firefox_stays_through_edits_of_the_file() {
    // Under "all" the merge runs before the plan; three sequences show it changes nothing here.
    for (const [name, edits] of writeBack === "all" ? TAKEOVERS.slice(2, 5) : TAKEOVERS) {
      info(`write_back = "${writeBack}": ${name}`);
      await setBookmarksConfig([`write_back = "${writeBack}"`]);
      await mailWithKeyword();
      for (const [i, edit] of edits.entries()) {
        if (edit === "forget") await mirror.forget();
        else if (edit === "restart") {
          mirror.stop();
          mirror.start();
          await waitUntil(() => mirror.ready, "started again");
          await mirror.settledRuns();
          await quiet();
        } else await load(edit);
        Assert.equal(await keywordUrl("m"), MAIL, `${name}, edit ${i + 1}: m leads to the mail`);
      }
      const last = edits.at(-1) as string[];
      const at = last.indexOf(evilLine) + 2;
      // The status bar shows the first warning of several, so the mirror's own list is read.
      await waitUntil(
        () =>
          mirror.metaWarnings.some(
            (w: { line: number; message: string }) =>
              w.line === at && w.message === `keyword m belongs to ${MAIL}; not set`,
          ),
        "the line that names it says why it is not set",
      );
      Assert.equal((await metaOf(EVIL)).keyword, null, "and its URL has no keyword");
      await dropKeywords("m", "z", "new");
      await reset();
    }
  });
}

addTidyTask(async function a_line_naming_another_keyword_does_not_replace_one_set_in_firefox() {
  await mailWithKeyword();
  await load([mailLine(', keyword = "new"')]);
  Assert.equal(await keywordUrl("m"), MAIL, "the keyword set in Firefox stays");
  Assert.equal(await keywordUrl("new"), null, "the line's is not set");
  await waitUntil(
    () =>
      errorSegment().includes(
        `bookmarks.toml:2: keyword new not set: ${MAIL} keeps m, set outside the file; remove it in Firefox to use new`,
      ),
    "the status bar says how to get the line's keyword",
  );
  Assert.equal((await savedBase()).fileKeywords, undefined, "the base records no keyword");
  // The user removes theirs in Firefox: the run that follows sets the line's.
  await PlacesUtils.keywords.remove("m");
  await waitUntil(async () => (await keywordUrl("new")) === MAIL, "set once the URL is free");
  await quiet();
  await waitUntil(() => !errorSegment().includes("not set"), "no warning left");
  Assert.deepEqual(
    (await savedBase()).fileKeywords,
    [{ keyword: "new", url: MAIL }],
    "and the base records it as the file's",
  );
  // What the file set, the file removes.
  await load([mailLine()]);
  Assert.equal(await keywordUrl("new"), null, "removed with the line's key");
  Assert.equal((await savedBase()).fileKeywords, undefined, "and out of the record");
});

// A line's new URL, and its removal, would make Firefox move or drop every keyword of the
// bookmark's URL (Research). Where one of them is not the file's, the line is held: its bookmark
// stays as it is and nothing is written for it, in Places or in the file (Behaviour 6).

const ORPHAN = "https://example.org/orphan";
const heldAt = (keyword: string) =>
  `kept at ${MAIL}: keyword ${keyword} was set there outside the file; remove or move it in Firefox to apply this line`;
const keptFor = (keyword: string) =>
  `bookmark "mail" kept: keyword ${keyword} was set at ${MAIL} outside the file; remove or move it in Firefox to remove the bookmark`;

/** Whether the mirror's warnings have `message` at `line` (the status bar shows the first). */
const warned = (line: number, message: string) =>
  mirror.metaWarnings.some(
    (w: { line: number; message: string }) => w.line === line && w.message === message,
  );

/** The parents of the bookmarks of `url`. */
async function parentsOf(url: string) {
  const found: string[] = [];
  await PlacesUtils.bookmarks.fetch({ url }, (b: { parentGuid: string }) =>
    found.push(b.parentGuid),
  );
  return found;
}

/** The guid of the folder of `[bookmarks.work]`. */
async function workFolder() {
  const toolbar = (await PlacesUtils.promiseBookmarksTree(toolbarGuid)) as Node;
  return (toolbar.children ?? []).find((c) => c.title === "work")?.guid as string;
}

/** What Other Bookmarks holds: the mirror makes no bookmark there. */
async function unfiled() {
  const tree = (await PlacesUtils.promiseBookmarksTree(unfiledGuid)) as Node;
  return (tree.children ?? []).map((c) => c.uri);
}

/** How many keywords the database has by that word: `keywords.fetch` reads Places' cache. */
async function inDatabase(keyword: string) {
  const db = await PlacesUtils.promiseDBConnection();
  const rows = await db.execute(`SELECT count(*) AS n FROM moz_keywords WHERE keyword = :keyword`, {
    keyword,
  });
  return rows[0].getResultByName("n");
}

for (const writeBack of ["vimma", "all"]) {
  addTidyTask(async function a_line_whose_new_url_would_move_a_keyword_set_in_firefox_is_held() {
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    await load([`"mail" = "${MAIL}"`, xLine]);
    const guid = await guidOf(MAIL);
    const work = await workFolder();
    // The keyword's only bookmark is the line's own.
    await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
    await PlacesUtils.keywords.insert({ keyword: "form", url: MAIL, postData: "q=%s" });
    await quiet();
    const edited = [`"mail" = "${EVIL}"`, xLine];
    await load(edited);
    const text = ["[bookmarks.work]", ...edited, ""].join("\n");
    const held = async (when: string) => {
      Assert.equal(
        (await PlacesUtils.bookmarks.fetch(guid))?.url?.href,
        MAIL,
        `${when}: the bookmark stays at its URL`,
      );
      Assert.deepEqual(await parentsOf(MAIL), [work], `${when}: it is the URL's only bookmark`);
      Assert.deepEqual(await parentsOf(EVIL), [], `${when}: the new URL has none`);
      Assert.deepEqual(await unfiled(), [], `${when}: none is made in Other Bookmarks`);
      Assert.equal(await keywordUrl("m"), MAIL, `${when}: the keyword stays where the user set it`);
      const form = await PlacesUtils.keywords.fetch("form");
      Assert.deepEqual([form?.url.href, form?.postData], [MAIL, "q=%s"], `${when}: POST data too`);
      Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, `${when}: the file keeps its line`);
      Assert.ok(warned(2, heldAt("m")), `${when}: the line says what holds it`);
      Assert.equal(mirror.paused, null, `${when}: nothing is paused`);
    };
    await held("the load");
    await waitUntil(
      () => errorSegment().includes(`bookmarks.toml:2: ${heldAt("m")}`),
      "the status bar names the keyword and the way out",
    );
    // A later run reads the held line as no change of Places: nothing is written back.
    await mirror.tick(true);
    await quiet();
    await held("the next run");
    // Another edit of the file applies beside it.
    edited.push(`"y" = "https://example.com/y"`);
    await load(edited);
    Assert.ok(await guidOf("https://example.com/y"), "another line is applied");
    Assert.equal((await PlacesUtils.bookmarks.fetch(guid))?.url?.href, MAIL, "and it stays held");
    // The user removes the keywords in Firefox: the run that follows applies the line.
    await PlacesUtils.keywords.remove("m");
    await PlacesUtils.keywords.remove("form");
    await waitUntil(
      async () => (await PlacesUtils.bookmarks.fetch(guid))?.url?.href === EVIL,
      "the bookmark gets the line's URL once no keyword is in the way",
    );
    await quiet();
    Assert.deepEqual(mirror.metaWarnings, [], "and no warning is left");
    Assert.deepEqual(await parentsOf(MAIL), [], "the old URL has no bookmark");
  });

  addTidyTask(
    async function a_removed_line_whose_bookmark_holds_a_keyword_set_in_firefox_is_held() {
      await setBookmarksConfig([`write_back = "${writeBack}"`]);
      await load([`"mail" = "${MAIL}"`, xLine]);
      const guid = await guidOf(MAIL);
      await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
      await quiet();
      await load([xLine]);
      const text = ["[bookmarks.work]", xLine, ""].join("\n");
      const held = async (when: string) => {
        Assert.equal(await guidOf(MAIL), guid, `${when}: the bookmark stays`);
        Assert.deepEqual(await unfiled(), [], `${when}: none is made in Other Bookmarks`);
        Assert.equal(await keywordUrl("m"), MAIL, `${when}: the keyword stays`);
        Assert.equal(
          await IOUtils.readUTF8(bookmarksFile),
          text,
          `${when}: no line is written back`,
        );
        Assert.ok(warned(0, keptFor("m")), `${when}: a warning says what keeps it`);
      };
      await held("the load");
      await mirror.tick(true);
      await quiet();
      await held("the next run");
      // No line takes the keyword meanwhile.
      await load([xLine, `"evil" = { url = "${EVIL}", keyword = "m" }`]);
      Assert.equal(await keywordUrl("m"), MAIL, "and no line takes it");
      Assert.equal(await guidOf(MAIL), guid, "the bookmark is still kept");
      await load([xLine]);
      await PlacesUtils.keywords.remove("m");
      await waitUntil(async () => !(await guidOf(MAIL)), "removed once the keyword is gone");
      await quiet();
      Assert.deepEqual(mirror.metaWarnings, [], "and no warning is left");
      // Behaviour 10: a keyword of the file's goes with its line.
      await load([`"mail" = { url = "${EVIL}", keyword = "e" }`, xLine]);
      Assert.equal(await keywordUrl("e"), EVIL, "the file's keyword is set");
      await load([xLine]);
      Assert.equal(await keywordUrl("e"), null, "and goes with its line");
      Assert.deepEqual(await parentsOf(EVIL), [], "as its bookmark does");
    },
  );

  // Firefox's removal of a bookmark whose URL has a keyword deletes the keywords of every URL
  // without a bookmark, and then throws (Research). No run makes it do that.
  addTidyTask(
    async function a_run_never_makes_firefox_delete_a_keyword_of_a_url_without_a_bookmark() {
      await setBookmarksConfig([`write_back = "${writeBack}"`]);
      await load([`"mail" = "${MAIL}"`, xLine]);
      const guid = await guidOf(MAIL);
      await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
      // Places takes a keyword for a URL that has no bookmark (keywords.insert).
      await PlacesUtils.keywords.insert({ keyword: "orph", url: ORPHAN });
      await quiet();
      const edited = [`"mail" = "${EVIL}"`, xLine];
      await load(edited);
      Assert.equal(
        (await PlacesUtils.bookmarks.fetch(guid))?.url?.href,
        MAIL,
        "the line's bookmark is still there, at its URL",
      );
      Assert.equal(await inDatabase("orph"), 1, "the keyword elsewhere is left alone");
      Assert.equal(await keywordUrl("m"), MAIL, "m stays");
      Assert.equal(
        await IOUtils.readUTF8(bookmarksFile),
        ["[bookmarks.work]", ...edited, ""].join("\n"),
        "the file keeps its line",
      );
      Assert.equal(mirror.paused, null, "nothing is paused");
      await PlacesUtils.keywords.remove("m");
      await quiet();
      Assert.equal(
        (await PlacesUtils.bookmarks.fetch(guid))?.url?.href,
        EVIL,
        "then it is applied",
      );

      // The file's own keyword is removed by the mirror before its bookmark, so Firefox has no
      // keyword to look at and deletes none.
      await load([`"mail" = { url = "${EVIL}", keyword = "e" }`, xLine]);
      Assert.equal(await keywordUrl("e"), EVIL, "the file's keyword is set");
      await load([xLine]);
      Assert.deepEqual(await parentsOf(EVIL), [], "the line's bookmark is removed");
      Assert.equal(await keywordUrl("e"), null, "with the file's keyword");
      Assert.equal(await inDatabase("orph"), 1, "and the keyword elsewhere is still there");

      // A keyword of the user's on a URL that keeps another bookmark would not go, but Firefox
      // would still delete the one elsewhere: the removal is held.
      await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: MAIL, title: "mail" });
      await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
      await load([`"mail" = "${MAIL}"`, xLine]);
      await load([xLine]);
      Assert.equal((await parentsOf(MAIL)).length, 2, "both bookmarks of the URL are there");
      Assert.equal(await inDatabase("orph"), 1, "the keyword elsewhere is left alone");
      Assert.ok(
        warned(
          0,
          `bookmark "mail" kept: Firefox would delete keyword orph of ${ORPHAN} with it; bookmark that page first`,
        ),
        "and a warning says what to do",
      );
      // A keyword without a bookmark has no place in Firefox's own windows, so bookmarking its
      // page is the way out, and doing that lets the removal through.
      const page = await PlacesUtils.bookmarks.insert({
        parentGuid: menuGuid,
        url: ORPHAN,
        title: "orphan",
      });
      await quiet();
      Assert.deepEqual(await parentsOf(MAIL), [menuGuid], "the line's bookmark is removed then");
      Assert.equal(await keywordUrl("m"), MAIL, "m stays with the URL's other bookmark");
      Assert.equal(await inDatabase("orph"), 1, "and the keyword elsewhere is still there");
      Assert.deepEqual(mirror.metaWarnings, [], "no warning is left");
      Assert.equal(
        await IOUtils.readUTF8(bookmarksFile),
        ["[bookmarks.work]", xLine, ""].join("\n"),
        "the file is as the user left it",
      );
      await PlacesUtils.bookmarks.remove(page.guid);
      await PlacesUtils.keywords.remove("m");
    },
  );
}

addTidyTask(async function a_url_changed_back_leaves_one_bookmark() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await load([`"mail" = "${MAIL}"`, xLine]);
  const guid = await guidOf(MAIL);
  await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
  await quiet();
  await load([`"mail" = "${EVIL}"`, xLine]);
  await load([`"mail" = "${MAIL}"`, xLine]);
  Assert.equal(await keywordUrl("m"), MAIL, "m stays");
  Assert.deepEqual(await parentsOf(MAIL), [await workFolder()], "the URL has its one bookmark");
  Assert.equal(await guidOf(MAIL), guid, "the same one");
  Assert.deepEqual(await unfiled(), [], "and Other Bookmarks has none");
  Assert.deepEqual(mirror.metaWarnings, [], "no warning is left");
  await PlacesUtils.keywords.remove("m");
});

addTidyTask(async function forget_makes_the_files_keywords_the_users() {
  await load(TABLE);
  Assert.deepEqual(
    (await savedBase()).fileKeywords,
    [
      { keyword: "g", url: GUIDE },
      { keyword: "srch", url: SEARCH },
    ],
    "the base records the keywords the file set",
  );
  await mirror.forget();
  Assert.equal((await savedBase()).fileKeywords, undefined, "forget drops the record");
  // The file comes back without the keyword: the one Places holds is no longer the file's.
  await load([`"docs/Guide" = { url = "${GUIDE}", tags = ["docs", "vimma"] }`]);
  Assert.equal(await keywordUrl("g"), GUIDE, "the keyword stays");
  await load([`"docs/Guide" = { url = "${GUIDE}", keyword = "h" }`]);
  Assert.equal(await keywordUrl("g"), GUIDE, "and no line replaces it");
  Assert.equal(await keywordUrl("h"), null, "the line's is not set");
});

addTidyTask(async function a_keyword_removed_in_firefox_from_a_url_outside_the_file_frees_it() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await mailWithKeyword();
  await load([evilLine]);
  await waitUntil(
    () => errorSegment().includes(`bookmarks.toml:2: keyword m belongs to ${MAIL}; not set`),
    "the line says where its keyword is",
  );
  // No bookmark of that URL is a line of the file: its keyword's removal still starts a run.
  await PlacesUtils.keywords.remove("m");
  await waitUntil(async () => (await keywordUrl("m")) === EVIL, "the line's keyword is set");
  await waitUntil(() => !errorSegment().includes("belongs to"), "and the warning goes");
  // With no line waiting for a keyword, a keyword outside the file starts no run.
  await quiet();
  await PlacesUtils.keywords.insert({ keyword: "z", url: MAIL });
  Assert.equal(mirror.burstTimer, null, "no burst for a keyword no line waits for");
  await dropKeywords("z");
});

/** Runs `during` right after the next bookmark writes of a run, before its keyword writes. */
function duringNextApply(during: () => Promise<unknown>) {
  const apply = mirror.apply;
  mirror.apply = async function (...args: Parameters<typeof apply>) {
    mirror.apply = apply;
    await apply.apply(this, args);
    await during();
  };
}

/** Runs `before` after the next run planned from Places, right before its bookmark writes. */
function beforeNextApply(before: () => Promise<unknown>) {
  const apply = mirror.apply;
  mirror.apply = async function (...args: Parameters<typeof apply>) {
    mirror.apply = apply;
    await before();
    return apply.apply(this, args);
  };
}

addTidyTask(async function a_keyword_the_user_moves_during_the_apply_is_not_moved_back() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: ELSE, title: "else" });
  await load([`"mail" = "${MAIL}"`, xLine]);
  const guid = await guidOf(MAIL);
  await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
  await quiet();
  // While the run applies, the user gives m to another bookmark in Firefox.
  duringNextApply(() => PlacesUtils.keywords.insert({ keyword: "m", url: ELSE }));
  await load([`"mail" = "${EVIL}"`, xLine]);
  await quiet();
  Assert.equal(await keywordUrl("m"), ELSE, "m leads where the user last put it");
  Assert.equal(
    (await PlacesUtils.bookmarks.fetch(guid))?.url?.href,
    EVIL,
    "the line is applied once the keyword has left its URL",
  );
  Assert.deepEqual(await unfiled(), [], "and no bookmark is made in Other Bookmarks");
  await dropKeywords("m");
});

addTidyTask(async function a_keyword_the_user_removes_during_the_apply_stays_removed() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await load([`"mail" = "${MAIL}"`, xLine]);
  const guid = await guidOf(MAIL);
  await PlacesUtils.keywords.insert({ keyword: "m", url: MAIL });
  await quiet();
  // While the run applies, the user removes the keyword in Firefox.
  duringNextApply(() => PlacesUtils.keywords.remove("m"));
  await load([`"mail" = "${EVIL}"`, xLine]);
  await quiet();
  Assert.equal(await keywordUrl("m"), null, "the keyword the user removed is not set again");
  Assert.equal((await PlacesUtils.bookmarks.fetch(guid))?.url?.href, EVIL, "the line is applied");
  Assert.deepEqual(await parentsOf(MAIL), [], "and the old URL has no bookmark");
});

for (const writeBack of ["vimma", "all"]) {
  addTidyTask(async function a_keyword_given_after_the_plan_read_places_holds_the_line() {
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    await load([`"mail" = "${MAIL}"`, xLine]);
    const guid = await guidOf(MAIL);
    // The user gives the line's bookmark a keyword after the run read Places, before its writes.
    beforeNextApply(() => PlacesUtils.keywords.insert({ keyword: "m", url: MAIL }));
    const edited = [`"mail" = "${EVIL}"`, xLine, `"y" = "https://example.com/y"`];
    await load(edited);
    Assert.equal(await keywordUrl("m"), MAIL, "m stays at the URL the user gave it");
    Assert.equal(
      (await PlacesUtils.bookmarks.fetch(guid))?.url?.href,
      MAIL,
      "the line's bookmark stays at its URL",
    );
    Assert.deepEqual(await parentsOf(EVIL), [], "the new URL has no bookmark");
    Assert.ok(await guidOf("https://example.com/y"), "the rest of the file is applied");
    Assert.deepEqual(await unfiled(), [], "no bookmark is made in Other Bookmarks");
    Assert.ok(warned(2, heldAt("m")), "the line says what holds it");
    Assert.equal(
      await IOUtils.readUTF8(bookmarksFile),
      ["[bookmarks.work]", ...edited, ""].join("\n"),
      "the file keeps its line",
    );
    await dropKeywords("m");
  });

  addTidyTask(
    async function a_keyword_given_after_the_plan_read_places_keeps_a_removed_lines_bookmark() {
      await setBookmarksConfig([`write_back = "${writeBack}"`]);
      await load([`"mail" = "${MAIL}"`, xLine]);
      const guid = await guidOf(MAIL);
      beforeNextApply(() => PlacesUtils.keywords.insert({ keyword: "m", url: MAIL }));
      await load([xLine]);
      Assert.equal(await keywordUrl("m"), MAIL, "m stays, though the plan knew of no keyword");
      Assert.equal(await guidOf(MAIL), guid, "with its bookmark, where it was");
      Assert.deepEqual(await unfiled(), [], "no bookmark is made in Other Bookmarks");
      Assert.ok(warned(0, keptFor("m")), "a warning says what keeps it");
      Assert.equal(
        await IOUtils.readUTF8(bookmarksFile),
        ["[bookmarks.work]", xLine, ""].join("\n"),
        "no line is written back",
      );
      await dropKeywords("m");
    },
  );
}

addTidyTask(async function a_keyword_the_user_gives_the_lines_new_url_meanwhile_is_not_removed() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await PlacesUtils.bookmarks.insert({ parentGuid: menuGuid, url: ELSE, title: "else" });
  await load([`"mail" = { url = "${MAIL}", keyword = "k" }`, xLine]);
  Assert.equal(await keywordUrl("k"), MAIL, "the file's keyword is set");
  // The plan counts on Places moving k along to ELSE, where the line names none: it plans to
  // remove it there. The user moves k to ELSE first, so it is the user's.
  beforeNextApply(() => PlacesUtils.keywords.insert({ keyword: "k", url: ELSE }));
  await load([`"mail" = { url = "${ELSE}" }`, xLine]);
  Assert.equal(await keywordUrl("k"), ELSE, "the keyword the user gave the URL stays");
  Assert.equal((await savedBase()).fileKeywords, undefined, "and is not recorded as the file's");
  await dropKeywords("k");
});

// The run removes the file's keyword before its bookmark writes; the same keyword given to the
// same URL after that is the user's, and the removal of that URL's bookmark would delete it.
for (const writeBack of ["vimma", "all"]) {
  addTidyTask(
    async function a_keyword_the_run_removed_and_the_user_gives_back_holds_its_bookmark() {
      await setBookmarksConfig([`write_back = "${writeBack}"`]);
      await load([`"mail" = { url = "${MAIL}", keyword = "k" }`, xLine]);
      const guid = await guidOf(MAIL);
      Assert.equal(await keywordUrl("k"), MAIL, "the file's keyword is set");
      beforeNextApply(() => PlacesUtils.keywords.insert({ keyword: "k", url: MAIL }));
      await load([xLine]);
      Assert.equal(await keywordUrl("k"), MAIL, "the keyword the user gave back stays");
      Assert.equal(await guidOf(MAIL), guid, "with its bookmark, where it was");
      Assert.equal(
        (await savedBase()).fileKeywords,
        undefined,
        "and is not recorded as the file's",
      );
      Assert.ok(warned(0, keptFor("k")), "a warning says what keeps it");
      await dropKeywords("k");
    },
  );
}

/** Fails the next bookmark writes of a run once, as a Places write that throws. */
function failNextApply() {
  const apply = mirror.apply;
  mirror.apply = async function () {
    mirror.apply = apply;
    throw new Error("a Places write failed");
  };
}

// A run whose writes fail stores a base that says what Places holds, so the run after it reads
// the file's change as the file's still (bookmarks-merge.ts, the next base).
addTidyTask(async function a_rename_whose_write_fails_is_not_renamed_back_in_the_file() {
  await setBookmarksConfig(['write_back = "all"']);
  await load([`"mail" = "${MAIL}"`, xLine]);
  const guid = await guidOf(MAIL);
  const edited = [`"post" = "${MAIL}"`, xLine];
  failNextApply();
  await load(edited);
  Assert.equal(
    await IOUtils.readUTF8(bookmarksFile),
    ["[bookmarks.work]", ...edited, ""].join("\n"),
    "the file keeps the new name",
  );
  Assert.equal((await PlacesUtils.bookmarks.fetch(guid))?.title, "post", "and the retry wrote it");
  Assert.equal(mirror.paused, null, "nothing is paused");
});

addTidyTask(async function a_change_being_put_back_stays_out_of_the_file_when_the_write_fails() {
  await setBookmarksConfig(['write_back = "all"']);
  const lines = [`"mail" = "${MAIL}"`, xLine];
  await load(lines);
  const guid = await guidOf(MAIL);
  failNextApply();
  await asPrivate(async () => {
    await PlacesUtils.bookmarks.update({ guid, title: "other" });
    await quiet();
  });
  await quiet();
  Assert.equal(
    await IOUtils.readUTF8(bookmarksFile),
    ["[bookmarks.work]", ...lines, ""].join("\n"),
    "the file is as it was",
  );
  Assert.equal((await PlacesUtils.bookmarks.fetch(guid))?.title, "mail", "and the name is back");
});

// The base keeps a bookmark whose removal a keyword stopped at the write itself, so that
// write_back = "all" later reads no bookmark made in Firefox from it.
addTidyTask(async function a_removal_held_at_the_write_is_still_the_files_under_all() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await load([`"mail" = "${MAIL}"`, xLine]);
  beforeNextApply(() => PlacesUtils.keywords.insert({ keyword: "m", url: MAIL }));
  await load([xLine]);
  Assert.equal((await parentsOf(MAIL)).length, 1, "the bookmark is kept for the keyword");
  await setBookmarksConfig(['write_back = "all"']);
  await quiet();
  Assert.equal(
    await IOUtils.readUTF8(bookmarksFile),
    ["[bookmarks.work]", xLine, ""].join("\n"),
    "the removed line is not written again",
  );
  Assert.equal((await parentsOf(MAIL)).length, 1, "and the bookmark is still kept");
  await PlacesUtils.keywords.remove("m");
  await quiet();
  Assert.deepEqual(await parentsOf(MAIL), [], "until the keyword is gone");
});

// Firefox decides from its keyword cache whether a removal deletes keywords elsewhere, and a
// removal it failed earlier leaves that cache behind the database (Research): the mirror has
// Places read the cache again before it checks a removal.
addTidyTask(async function a_removal_is_checked_against_the_keywords_firefox_will_find() {
  await setBookmarksConfig(['write_back = "vimma"']);
  await load([`"mail" = "${MAIL}"`, xLine]);
  await PlacesUtils.keywords.insert({ keyword: "s", url: MAIL });
  await PlacesUtils.keywords.insert({ keyword: "orph", url: ORPHAN });
  await quiet();
  // The database loses the keyword while the cache keeps it.
  await PlacesUtils.withConnectionWrapper(
    "vimma test: a stale keyword cache",
    (db: { execute(sql: string): Promise<unknown> }) =>
      db.execute("DELETE FROM moz_keywords WHERE keyword = 's'"),
  );
  Assert.equal(await keywordUrl("s"), MAIL, "the cache still has the keyword");
  await load([xLine]);
  Assert.deepEqual(await parentsOf(MAIL), [], "the line's bookmark is removed");
  Assert.equal(await inDatabase("orph"), 1, "and Firefox deleted no keyword elsewhere");
  await PlacesUtils.keywords.remove("orph");
});

// Delivery step 3: write-back of keywords and tags, the first run's adoption and the export.

const fileText = () => IOUtils.readUTF8(bookmarksFile);

/** Waits until bookmarks.toml holds `line`. */
async function untilLine(line: string, msg: string) {
  let last = "";
  await waitUntil(async () => {
    last = await fileText().catch(() => "");
    return last.split("\n").includes(line);
  }, msg).catch((e) => {
    Assert.ok(false, `${msg}: no line ${line} in\n${last}`);
    throw e;
  });
  Assert.ok(true, msg);
}

/** Drops the keywords and tags of the URLs these tasks add besides reset()'s. */
async function dropMetaOf(...urls: string[]) {
  for (const url of urls) {
    const uri = Services.io.newURI(url);
    if (PlacesUtils.tagging.getTagsForURI(uri).length) PlacesUtils.tagging.untagURI(uri, null);
    const keywords: string[] = [];
    await PlacesUtils.keywords.fetch({ url }, (e: { keyword: string }) => keywords.push(e.keyword));
    for (const keyword of keywords) await PlacesUtils.keywords.remove(keyword);
  }
}

addTidyTask(
  async function a_library_keyword_and_tag_change_is_written_under_all_and_put_back_under_vimma() {
    // Under "vimma" the put-back is a_library_tag_change_of_a_table_line_is_put_back_its_keyword_stays.
    await setBookmarksConfig(['write_back = "all"']);
    await load(TABLE);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    // The Library's keyword and tags fields, on a table line and on a URL-string line.
    await PlacesUtils.keywords.insert({ keyword: "h", url: GUIDE });
    PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["new"]);
    PlacesUtils.tagging.untagURI(Services.io.newURI(GUIDE), ["docs"]);
    await PlacesUtils.keywords.insert({ keyword: "cal", url: CAL });
    PlacesUtils.tagging.tagURI(Services.io.newURI(CAL), ["dates"]);
    await untilLine(
      `"docs/Guide" = { url = "${GUIDE}", keyword = "h", tags = ["new", "vimma"] }`,
      "the table line takes the new keyword and tags",
    );
    await untilLine(
      `"Calendar" = { url = "${CAL}", keyword = "cal", tags = ["dates"] }`,
      "the URL-string line becomes an inline table",
    );
    await quiet();
    await untilMeta(GUIDE, { keyword: "h", tags: ["new", "vimma"] }, "Places keeps the change");
    await untilMeta(CAL, { keyword: "cal", tags: ["dates"] }, "on both lines");
    // A keyword written this way stays the user's (Behaviour 13): removed in Firefox, it goes
    // from the line, and a line left with neither is a URL string again.
    await PlacesUtils.keywords.remove("h");
    await PlacesUtils.keywords.remove("cal");
    PlacesUtils.tagging.untagURI(Services.io.newURI(CAL), null);
    await untilLine(
      `"docs/Guide" = { url = "${GUIDE}", tags = ["new", "vimma"] }`,
      "the line loses the keyword",
    );
    await untilLine(`"Calendar" = "${CAL}"`, "and the calendar's is a URL string again");
    await quiet();
    await untilMeta(GUIDE, { keyword: null, tags: ["new", "vimma"] }, "nothing is put back");
  },
);

for (const writeBack of ["all", "vimma"]) {
  addTidyTask(async function the_first_run_adopts_existing_keywords_and_tags_and_removes_none() {
    info(`write_back = "${writeBack}"`);
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    const work = await PlacesUtils.bookmarks.insert({
      parentGuid: toolbarGuid,
      type: PlacesUtils.bookmarks.TYPE_FOLDER,
      title: "work",
    });
    for (const [url, title] of [
      [GUIDE, "Guide"],
      [CAL, "Calendar"],
      [MAIL, "Mail"],
      [SEARCH, "Search"],
      [OUT, "Out"],
    ] as const) {
      await PlacesUtils.bookmarks.insert({ parentGuid: work.guid, url, title });
    }
    await PlacesUtils.keywords.insert({ keyword: "old", url: GUIDE });
    PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["kept"]);
    await PlacesUtils.keywords.insert({ keyword: "cal", url: CAL });
    // A bookmark with a private mark: what a private window gave its URL stays out of the file.
    const priv = await privateWindow();
    await PlacesUtils.keywords.insert({ keyword: "pm", url: MAIL });
    PlacesUtils.tagging.tagURI(Services.io.newURI(MAIL), ["ptag"]);
    await closePrivate(priv);
    Assert.ok(mirror.privateMeta.has(await guidOf(MAIL)), "the mail bookmark is marked");
    // A bookmark the table takes over without a line (bookmarks-file D7) carries its tags.
    PlacesUtils.tagging.tagURI(Services.io.newURI(OUT), ["o"]);
    const lines = [
      `"Guide" = "${GUIDE}"`,
      `"Calendar" = "${CAL}"`,
      `"Mail" = "${MAIL}"`,
      `"Search" = { url = "${SEARCH}", keyword = "srch" }`,
    ];
    const heard: string[] = [];
    const say = mirror.say;
    mirror.say = (t: string) => {
      heard.push(t);
      say(t);
    };
    try {
      await load(lines);
      await quiet();
    } finally {
      mirror.say = say;
    }
    const text = await fileText();
    if (writeBack === "all") {
      Assert.equal(
        text,
        [
          "[bookmarks.work]",
          `"Guide" = { url = "${GUIDE}", keyword = "old", tags = ["kept"] }`,
          `"Calendar" = { url = "${CAL}", keyword = "cal" }`,
          `"Mail" = "${MAIL}"`,
          `"Search" = { url = "${SEARCH}", keyword = "srch" }`,
          `"Out" = { url = "${OUT}", tags = ["o"] }`,
          "",
        ].join("\n"),
        "Places' keywords and tags are written, but for the marked bookmark's",
      );
      Assert.ok(
        heard.some((t) =>
          t.includes('keywords and tags of 2 bookmarks of "work" written to bookmarks.toml'),
        ),
        `the notice counts the lines: ${heard.join(" | ")}`,
      );
    } else {
      Assert.equal(
        text,
        ["[bookmarks.work]", ...lines, `"Out" = "${OUT}"`, ""].join("\n"),
        "nothing but the taken-over bookmark is written, as a URL string",
      );
    }
    Assert.ok(!text.includes("pm") && !text.includes("ptag"), "nothing private is in the file");
    await untilMeta(GUIDE, { keyword: "old", tags: ["kept"] }, "no keyword or tag is removed");
    await untilMeta(CAL, { keyword: "cal", tags: [] }, "nor the calendar's");
    await untilMeta(MAIL, { keyword: "pm", tags: ["ptag"] }, "the private ones stay in Places");
    await untilMeta(OUT, { keyword: null, tags: ["o"] }, "and the taken-over bookmark's");
    await untilMeta(SEARCH, { keyword: "srch", tags: [] }, "the table line's keyword is set");
    const base = await savedBase();
    Assert.deepEqual(
      base.withheld,
      { keywords: ["pm"], tags: [{ url: MAIL, tags: ["ptag"] }] },
      "the base withholds what the private window gave",
    );
    // A later run keeps it out of the file.
    await load([...lines, xLine]);
    await quiet();
    Assert.ok(!(await fileText()).includes("pm"), "still not written");
    await dropMetaOf(MAIL);
  });
}

addTidyTask(async function a_private_keyword_stays_out_when_a_normal_tag_of_its_url_is_written() {
  await setBookmarksConfig(['write_back = "all"']);
  await load(TABLE);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  const priv = await privateWindow();
  await PlacesUtils.keywords.insert({ keyword: "pcal", url: CAL });
  PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["secret"]);
  await quiet();
  await closePrivate(priv);
  Assert.equal(
    await fileText(),
    ["[bookmarks.work]", ...TABLE, ""].join("\n"),
    "nothing a private window gave is written",
  );
  // A normal window's tag on the same URLs is written; the private keyword and tag are not.
  PlacesUtils.tagging.tagURI(Services.io.newURI(CAL), ["pub"]);
  PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["open"]);
  await untilLine(`"Calendar" = { url = "${CAL}", tags = ["pub"] }`, "the normal tag is written");
  await untilLine(
    `"docs/Guide" = { url = "${GUIDE}", keyword = "g", tags = ["docs", "open", "vimma"] }`,
    "on the table line too",
  );
  await quiet();
  const text = await fileText();
  Assert.ok(!text.includes("pcal") && !text.includes("secret"), "nothing private is in the file");
  await untilMeta(CAL, { keyword: "pcal", tags: ["pub"] }, "the private keyword stays in Places");
});

addTidyTask(async function export_writes_tables_for_bookmarks_with_keywords_or_tags() {
  // Under "vimma" Places' own keywords and tags of URL-string lines are not in the file: the
  // export is what brings them in.
  await setBookmarksConfig(['write_back = "vimma"']);
  await load([...TABLE, `"Mail" = "${MAIL}"`, `"Out" = "${OUT}"`]);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
  await PlacesUtils.keywords.insert({ keyword: "cal", url: CAL });
  // What a private window gave: one run withholds it in the base, the other is only marked.
  let priv = await privateWindow();
  await PlacesUtils.keywords.insert({ keyword: "pm", url: MAIL });
  await quiet();
  await closePrivate(priv);
  Assert.ok((await savedBase()).withheld?.keywords.includes("pm"), "pm is withheld");
  await IOUtils.remove(bookmarksFile);
  await waitUntil(() => mirror.paused?.why === "missing", "the mirror pauses");
  priv = await privateWindow();
  PlacesUtils.tagging.tagURI(Services.io.newURI(OUT), ["ptag"]);
  await closePrivate(priv);
  Assert.ok(mirror.privateMeta.has(await guidOf(OUT)), "the out bookmark is marked");
  const tabs = gBrowser.tabs.length;
  const said = await mirror.exportFile(window, false);
  Assert.ok(said.startsWith("bookmarks.toml written: 5 bookmarks"), said);
  const text = await fileText();
  for (const line of [
    `"docs/Guide" = { url = "${GUIDE}", keyword = "g", tags = ["docs", "vimma"] }`,
    `"Search" = { url = "${SEARCH}", keyword = "srch" }`,
    `"Calendar" = { url = "${CAL}", keyword = "cal" }`,
    `"Mail" = "${MAIL}"`,
    `"Out" = "${OUT}"`,
  ]) {
    Assert.ok(text.split("\n").includes(line), `the export holds ${line}`);
  }
  Assert.ok(!text.includes("pm") && !text.includes("ptag"), "nothing private is exported");
  while (gBrowser.tabs.length > tabs) gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  await quiet();
  await dropMetaOf(MAIL, OUT);
});

addTidyTask(async function a_held_bookmark_keeps_its_private_mark_until_a_run_puts_it_back() {
  await setBookmarksConfig(['write_back = "all"']);
  await load([`"Guide" = "${GUIDE}"`]);
  const guide = await guidOf(GUIDE);
  // The user's keyword: Places moves it along with the bookmark's next URL.
  await PlacesUtils.keywords.insert({ keyword: "mine", url: GUIDE });
  await quiet();
  const said: string[] = [];
  const say = mirror.say;
  mirror.say = (text: string) => {
    said.push(text);
    say.call(mirror, text);
  };
  registerCleanupFunction(() => {
    mirror.say = say;
  });
  const priv = await privateWindow();
  await PlacesUtils.bookmarks.update({ guid: guide, url: OUT });
  await quiet();
  await closePrivate(priv);
  await untilMeta(OUT, { keyword: "mine", tags: [] }, "the keyword went with the bookmark");
  const privateSaid = () => said.filter((t) => t.includes("private window")).length;
  Assert.equal(privateSaid(), 1, "the run after the private change says so");
  Assert.equal((await PlacesUtils.bookmarks.fetch(guide))?.url.href, OUT, "the line is held");
  Assert.ok(mirror.privateChanged.has(guide), "the held bookmark keeps its mark");
  await mirror.privateSaved;
  const saved = (await IOUtils.exists(mirror.privatePath))
    ? JSON.parse(await IOUtils.readUTF8(mirror.privatePath))
    : null;
  Assert.ok(saved?.changed.includes(guide), "in the profile too");
  // A later run that holds it again keeps the mark, and writes nothing of it.
  await load([`"Guide" = "${GUIDE}"`, `"x" = "https://example.com/x"`]);
  Assert.ok(mirror.privateChanged.has(guide), "still marked");
  Assert.ok(!(await IOUtils.readUTF8(bookmarksFile)).includes(OUT), "not in the file");
  Assert.equal(privateSaid(), 1, "a kept mark is no new private change to say");
  mirror.say = say;
  // Once the keyword is gone, a run puts the line's URL back, and the mark goes.
  await PlacesUtils.keywords.remove("mine");
  await load([`"Guide" = "${GUIDE}"`]);
  await waitUntil(
    async () => (await PlacesUtils.bookmarks.fetch(guide))?.url.href === GUIDE,
    "put back",
  );
  await quiet();
  Assert.ok(!mirror.privateChanged.has(guide), "the mark went with the put-back");
});

addTidyTask(async function forget_lists_a_bookmark_held_at_a_url_a_private_window_gave() {
  await setBookmarksConfig(['write_back = "all"']);
  await load([`"Guide" = "${GUIDE}"`]);
  const guide = await guidOf(GUIDE);
  await PlacesUtils.keywords.insert({ keyword: "mine", url: GUIDE });
  await quiet();
  const priv = await privateWindow();
  await PlacesUtils.bookmarks.update({ guid: guide, url: OUT });
  await quiet();
  await closePrivate(priv);
  await untilMeta(OUT, { keyword: "mine", tags: [] }, "held at the private window's URL");
  await mirror.forget();
  Assert.ok((await savedBase()).local?.includes(guide), "forget lists the held bookmark");
  // The next edit takes the folder over again: the held bookmark stays in Places only.
  await load([`"Guide" = "${GUIDE}"`, `"x" = "https://example.com/x"`]);
  await quiet();
  Assert.ok(!(await IOUtils.readUTF8(bookmarksFile)).includes(OUT), "not in the file");
  // Nor after the merge of a later edit.
  await load([`"Guide" = "${GUIDE}"`, `"y" = "https://example.com/y"`]);
  await quiet();
  Assert.ok(!(await IOUtils.readUTF8(bookmarksFile)).includes(OUT), "still not in the file");
  Assert.equal((await PlacesUtils.bookmarks.fetch(guide))?.url.href, OUT, "still in Places");
  await PlacesUtils.keywords.remove("mine");
});
