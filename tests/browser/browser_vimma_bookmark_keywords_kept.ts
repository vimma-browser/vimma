/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Removing a bookmark keeps the keywords of other pages. When a removed bookmark's URL has a
// keyword, Firefox's Bookmarks.remove sweeps the keywords of every page in Places that has a
// keyword and no bookmark, and then rejects after the removal has committed
// (PlacesUtils.sys.mjs, keywords.removeFromURLsIfNotBookmarked). Each of Vimma's removals (the
// `d` key in the panel, a closed workspace's folder, and the bookmarks.toml mirror) goes
// through host/bookmark-remove.mts, which keeps those keywords and lets the removal resolve.

"use strict";

const { removeItem, removeWorkspaceFolder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/bookmark-ops.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

const { unfiledGuid } = PlacesUtils.bookmarks;
const ONLY = "https://example.com/keyword-only";
const FORM = "https://example.com/keyword-only-form";
const GONE = "https://example.org/removed";
const KEPT = "https://example.net/also-bookmarked";

/**
 * The keyword's URL and POST data in the database, read past Places' keyword cache. Places
 * stores a keyword without POST data with an empty string there (keywords.insert).
 */
async function inDatabase(keyword: string) {
  const db = await PlacesUtils.promiseDBConnection();
  const rows = await db.execute(
    `SELECT h.url AS url, k.post_data AS post_data
     FROM moz_keywords k JOIN moz_places h ON h.id = k.place_id
     WHERE k.keyword = :keyword`,
    { keyword },
  );
  if (!rows.length) return null;
  return {
    url: String(rows[0].getResultByName("url")),
    postData: rows[0].getResultByName("post_data") || null,
  };
}

/** What a keyword resolves to through Places' cache, as the address bar reads it. */
async function cached(keyword: string) {
  const e = await PlacesUtils.keywords.fetch(keyword);
  return e ? { url: e.url.href as string, postData: e.postData ?? null } : null;
}

/** Two keyword-only pages (one with POST data), and a bookmark of GONE with its own keyword. */
async function setUp() {
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.keywords.eraseEverything();
  await PlacesUtils.keywords.insert({ keyword: "only", url: ONLY });
  await PlacesUtils.keywords.insert({ keyword: "form", url: FORM, postData: "q=%s" });
  const bm = await PlacesUtils.bookmarks.insert({ parentGuid: unfiledGuid, url: GONE });
  await PlacesUtils.keywords.insert({ keyword: "gone", url: GONE });
  return bm.guid as string;
}

/** The keyword-only pages' keywords are where they were, in the database and the cache. */
async function othersKept(how: string) {
  const pages: { keyword: string; url: string; postData: string | null }[] = [
    { keyword: "only", url: ONLY, postData: null },
    { keyword: "form", url: FORM, postData: "q=%s" },
  ];
  for (const { keyword, ...want } of pages) {
    Assert.deepEqual(await inDatabase(keyword), want, `${how}: ${keyword} stored`);
    Assert.deepEqual(await cached(keyword), want, `${how}: ${keyword} resolves`);
  }
}

/** Runs `remove`, and gives the guids Places announced as removed. */
async function removing(remove: () => Promise<unknown>) {
  const removed: string[] = [];
  const listener = (events: unknown[]) => {
    for (const e of events as { guid: string }[]) removed.push(e.guid);
  };
  PlacesUtils.observers.addListener(["bookmark-removed"], listener);
  try {
    await remove();
  } finally {
    PlacesUtils.observers.removeListener(["bookmark-removed"], listener);
  }
  return removed;
}

registerCleanupFunction(async () => {
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.keywords.eraseEverything();
});

add_task(async function removing_a_bookmark_with_d_keeps_other_pages_keywords() {
  const guid = await setUp();
  const removed = await removing(() => removeItem(guid));
  Assert.deepEqual(removed, [guid], "the removal is announced");
  Assert.equal(await PlacesUtils.bookmarks.fetch(guid), null, "the bookmark is gone");
  Assert.equal(await inDatabase("gone"), null, "its keyword goes with it");
  Assert.equal(await cached("gone"), null, "and no longer resolves");
  await othersKept("d");
});

add_task(async function a_url_still_bookmarked_elsewhere_keeps_its_keyword_too() {
  await setUp();
  const one = await PlacesUtils.bookmarks.insert({ parentGuid: unfiledGuid, url: KEPT });
  await PlacesUtils.bookmarks.insert({ parentGuid: unfiledGuid, url: KEPT });
  await PlacesUtils.keywords.insert({ keyword: "kept", url: KEPT });
  const removed = await removing(() => removeItem(one.guid));
  Assert.deepEqual(removed, [one.guid], "the removal is announced");
  Assert.deepEqual(
    await inDatabase("kept"),
    { url: KEPT, postData: null },
    "the other bookmark's keyword stays",
  );
  await othersKept("a URL bookmarked twice");
});

add_task(async function removing_a_workspace_folder_keeps_other_pages_keywords() {
  const guid = await setUp();
  const folder = await PlacesUtils.bookmarks.insert({
    parentGuid: unfiledGuid,
    type: PlacesUtils.bookmarks.TYPE_FOLDER,
    title: "closed",
  });
  await PlacesUtils.bookmarks.update({ guid, parentGuid: folder.guid, index: 0 });
  const removed = await removing(() => removeWorkspaceFolder(folder.guid));
  Assert.ok(removed.includes(folder.guid), "the folder's removal is announced");
  Assert.ok(removed.includes(guid), "and its bookmark's");
  Assert.equal(await inDatabase("gone"), null, "the bookmark's keyword goes with it");
  await othersKept("a workspace folder");
});

add_task(async function the_bookmarks_file_mirror_keeps_other_pages_keywords() {
  const guid = await setUp();
  const removed = await removing(() => ConfigHost.bookmarksFile.removeBookmarks([guid]));
  Assert.deepEqual(removed, [guid], "the removal is announced");
  Assert.equal(await inDatabase("gone"), null, "the bookmark's keyword goes with it");
  await othersKept("the mirror");
});

add_task(async function a_removal_without_keywords_touches_none() {
  await setUp();
  const plain = await PlacesUtils.bookmarks.insert({
    parentGuid: unfiledGuid,
    url: "https://example.com/plain",
  });
  const changed: unknown[] = [];
  const listener = (events: unknown[]) => changed.push(...events);
  PlacesUtils.observers.addListener(["bookmark-keyword-changed"], listener);
  try {
    await removeItem(plain.guid);
  } finally {
    PlacesUtils.observers.removeListener(["bookmark-keyword-changed"], listener);
  }
  Assert.equal(changed.length, 0, "no keyword changes");
  await othersKept("no keyword removed");
});

// A keyword-only page that appears after the others were set aside is still swept by Firefox,
// which then fails the removal it has committed: that is taken as done, the cache is read
// again, and the keywords set aside come back.
add_task(async function a_removal_firefox_fails_after_committing_is_taken_as_done() {
  const guid = await setUp();
  const LATE = "https://example.com/late";
  const remove = PlacesUtils.keywords.remove;
  let late = false;
  PlacesUtils.keywords.remove = async function (...args: unknown[]) {
    await remove.apply(this, args);
    if (!late) {
      late = true;
      await PlacesUtils.keywords.insert({ keyword: "late", url: LATE });
    }
  };
  let removed: string[];
  try {
    removed = await removing(() => removeItem(guid));
  } finally {
    PlacesUtils.keywords.remove = remove;
  }
  Assert.ok(late, "a keyword-only page appeared during the removal");
  Assert.deepEqual(removed, [], "Firefox announced nothing");
  Assert.equal(await PlacesUtils.bookmarks.fetch(guid), null, "the bookmark is gone");
  // Firefox's sweep takes the keyword that came after the others were set aside.
  Assert.equal(await inDatabase("late"), null, "the late keyword is gone from the database");
  Assert.equal(await cached("late"), null, "and the cache agrees");
  await othersKept("a failed removal");
});

add_task(async function removals_started_together_keep_other_pages_keywords() {
  const first = await setUp();
  const second = await PlacesUtils.bookmarks.insert({
    parentGuid: unfiledGuid,
    url: "https://example.org/second",
  });
  await PlacesUtils.keywords.insert({ keyword: "second", url: "https://example.org/second" });
  const removed = await removing(() =>
    Promise.all([removeItem(first), removeItem(second.guid as string)]),
  );
  Assert.deepEqual(removed.sort(), [first, second.guid].sort(), "both removals are announced");
  Assert.equal(await inDatabase("second"), null, "each bookmark's keyword goes with it");
  await othersKept("two removals at once");
});
