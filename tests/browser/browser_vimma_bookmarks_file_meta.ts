/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/bookmarks-tags-keywords.md, Delivery step 2 (the mirror): an inline-table
// line of bookmarks.toml sets its bookmark's keyword and tags in Places, and a line without them
// removes them; a keyword another URL holds is not taken, an engine alias is reported, a load
// names the keywords it sets, and a `javascript:` line gets none below `bookmarklets = "user"`.
// The file goes to Places only: an outside change of a table line's keyword or tags is put back.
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
const META = "vimma.feature.bookmarksMeta";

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
  for (const url of [GUIDE, SEARCH, CAL, OUT, "javascript:void(0)"]) {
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
      [META, true],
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

add_task(async function a_table_line_sets_the_keyword_and_tags_in_places() {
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
  await reset();
});

add_task(async function a_load_that_sets_keywords_names_them_in_the_status_bar() {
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
  await reset();
});

add_task(async function removing_keyword_and_tags_from_a_table_line_removes_them() {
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
  await reset();
});

add_task(async function a_string_line_leaves_a_library_keyword_and_tags_alone() {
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
  await reset();
});

add_task(async function a_keyword_typed_after_open_opens_the_bookmark() {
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
  await reset();
});

add_task(async function a_keyword_of_a_bookmark_outside_the_file_is_not_taken() {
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
  await reset();
});

add_task(async function a_keyword_equal_to_an_engine_alias_is_reported() {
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
  await reset();
});

add_task(async function a_javascript_line_gets_no_keyword_while_bookmarklets_is_none() {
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
  await reset();
});

for (const writeBack of ["vimma", "all"]) {
  add_task(async function a_library_keyword_and_tag_change_of_a_table_line_is_put_back() {
    info(`write_back = "${writeBack}"`);
    await setBookmarksConfig([`write_back = "${writeBack}"`]);
    await load(TABLE);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "set");
    const text = await IOUtils.readUTF8(bookmarksFile);
    await PlacesUtils.keywords.insert({ keyword: "h", url: GUIDE });
    PlacesUtils.tagging.tagURI(Services.io.newURI(GUIDE), ["new"]);
    PlacesUtils.tagging.untagURI(Services.io.newURI(GUIDE), ["docs"]);
    await waitForNotice(
      writeBack === "all"
        ? 'bookmarks.toml: Firefox change to the keywords and tags of "work" put back from the file'
        : 'bookmarks.toml: Firefox change to "work" put back (write_back = "vimma")',
    );
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "vimma"] }, "put back from the file");
    Assert.equal(await PlacesUtils.keywords.fetch("h"), null, "the Library's keyword is gone");
    await quiet();
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "the file is not written");
    await reset();
  });
}

add_task(async function the_first_run_removes_no_keyword_or_tag() {
  // A folder the table takes over (bookmarks-file Behaviour 18), whose bookmark already has a
  // keyword and a tag: the line's keyword replaces the one there, the tag stays beside the line's.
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
  await untilMeta(
    GUIDE,
    { keyword: "g", tags: ["docs", "kept"] },
    "the keyword replaced, the tag kept",
  );
  await untilMeta(CAL, { keyword: "cal", tags: ["dates"] }, "the string line's left as they are");
  // A later load leaves what the first run kept beside the line, while the line is unchanged.
  await load([
    `"Guide" = { url = "${GUIDE}", keyword = "g", tags = ["docs"] }`,
    `"Calendar" = "${CAL}"`,
    `"x" = "https://example.com/x"`,
  ]);
  await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "kept"] }, "still kept");
  await reset();
});

add_task(async function a_post_data_keyword_is_left_alone() {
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
  await reset();
});

for (const writeBack of ["all", "vimma"]) {
  add_task(async function a_private_window_tag_change_is_withheld() {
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
    Assert.equal(mirror.privateMeta.size, 0, "the marks went with the run that applied its plan");
    Assert.equal(await IOUtils.readUTF8(bookmarksFile), text, "nothing written");
    // Later loads keep them withheld, and keep them in Places.
    await load([...TABLE, `"x" = "https://example.com/x"`]);
    await untilMeta(GUIDE, { keyword: "g", tags: ["docs", "secret", "vimma"] }, "still there");
    Assert.deepEqual((await savedBase()).withheld, base.withheld, "still withheld");
    await reset();
  });
}

add_task(async function every_base_the_mirror_saves_keeps_what_is_withheld() {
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
  await reset();
});

add_task(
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
      () => errorSegment().includes(`bookmarks.toml:2: keyword g belongs to ${OUT}; not set`),
      "the line does not take it back",
    );
    await reset();
  },
);

add_task(async function private_marks_last_until_a_run_applies_its_plan() {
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
  await reset();
});

add_task(async function a_private_tag_of_a_url_without_bookmarks_stays_withheld() {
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
  await reset();
});

add_task(async function private_marks_survive_a_quit_before_their_run() {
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
    { version: 1, guids: [guide] },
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
  await reset();
});

add_task(async function with_the_feature_off_a_table_value_is_an_error() {
  await SpecialPowers.pushPrefEnv({ set: [[META, false]] });
  await load(TABLE);
  await waitUntil(() => mirror.paused?.why === "error", "the file has an error");
  Assert.deepEqual(
    mirror.errors.map((e: { line: number; message: string }) => [e.line, e.message]),
    [
      [2, "expected a URL string, got a table"],
      [3, "expected a URL string, got a table"],
    ],
    "at each table line, as before",
  );
  Assert.equal(await PlacesUtils.keywords.fetch("g"), null, "no keyword is set");
  Assert.equal(mirror.metaListener, null, "and no keyword or tag event is followed");
  await SpecialPowers.popPrefEnv();
  await reset();
});
