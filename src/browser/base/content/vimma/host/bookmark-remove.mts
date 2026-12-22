/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Removing bookmarks without losing other pages' keywords. Every removal Vimma makes (the
// panel's `d`, a closed workspace's folder, the bookmarks.toml mirror) goes through here.
//
// After Bookmarks.remove commits, Firefox calls keywords.removeFromURLsIfNotBookmarked with the
// removed URLs (Bookmarks.sys.mjs, removeBookmarks). When one of them has a keyword in the
// keyword cache, that function selects every page in Places whose only references are keywords
// and tags, with no condition on the URLs it was given, deletes all their keywords, and then
// throws a TypeError for the first such page that was not among them, since its cache loop reads
// a map it only filled for those (PlacesUtils.sys.mjs, removeFromURLsIfNotBookmarked; the same
// in Firefox 60 through 162). The removal has committed by then, but no `bookmark-removed`
// notification is sent, and the cache still resolves some of the deleted keywords.
//
// So while such a removal runs, the keywords of pages without a bookmark are set aside, and put
// back afterwards. Removing them first leaves the sweep only the removed URLs' rows, so it
// deletes what Firefox means to delete and resolves. A page without a bookmark has no bookmark to
// notify, so neither step reaches an observer (PlacesUtils.sys.mjs, notifyKeywordChange).

type KeywordEntry = { keyword: string; url: string; postData: string | null };

const TAGS_ROOT = "tags________";

function places(): PlacesUtilsApi {
  return ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs").PlacesUtils;
}

/** The URLs of the items and of everything under them. */
async function urlsUnder(guids: readonly string[]) {
  const urls = new Set<string>();
  const walk = (node: PlacesTreeItem) => {
    if (node.uri) urls.add(node.uri);
    for (const child of node.children ?? []) walk(child);
  };
  for (const guid of guids) {
    const tree = await places().promiseBookmarksTree(guid);
    if (tree) walk(tree);
  }
  return urls;
}

/** Whether any of the URLs has a keyword in Places' keyword cache, which the sweep reads. */
async function anyKeyword(urls: Iterable<string>) {
  for (const url of urls) {
    let found = false;
    await places().keywords.fetch({ url }, () => {
      found = true;
    });
    if (found) return true;
  }
  return false;
}

/**
 * The keywords of every page the sweep would select: its query (PlacesUtils.sys.mjs,
 * removeFromURLsIfNotBookmarked), joined to the keywords themselves. Places stores a keyword
 * without POST data with an empty string.
 */
async function keywordsWithoutBookmarks(): Promise<KeywordEntry[]> {
  const db = await places().promiseDBConnection();
  const rows = await db.executeCached(
    `SELECT k.keyword AS keyword, h.url AS url, k.post_data AS post_data
     FROM moz_keywords k JOIN moz_places h ON h.id = k.place_id
     WHERE h.id IN (
       SELECT h2.id
       FROM moz_places h2
       JOIN moz_keywords k2 ON k2.place_id = h2.id
       GROUP BY h2.id
       HAVING h2.foreign_count = count(*) +
         (SELECT count(*)
          FROM moz_bookmarks b
          JOIN moz_bookmarks p ON b.parent = p.id
          JOIN moz_bookmarks r ON p.parent = r.id
          WHERE r.guid = :tags AND b.fk = h2.id))`,
    { tags: TAGS_ROOT },
  );
  return rows.map((row) => ({
    keyword: String(row.getResultByName("keyword")),
    url: String(row.getResultByName("url")),
    postData: (row.getResultByName("post_data") as string | null) || null,
  }));
}

/**
 * Gives back each keyword set aside, unless something has taken it since. The cache is read
 * again first: a removal that failed part way can leave it holding keywords the database lost.
 */
async function putBack(aside: readonly KeywordEntry[]) {
  if (!aside.length) return;
  const PU = places();
  await PU.keywords.invalidateCachedKeywords();
  for (const e of aside) {
    try {
      if (await PU.keywords.fetch(e.keyword)) continue;
      await PU.keywords.insert({
        keyword: e.keyword,
        url: e.url,
        ...(e.postData ? { postData: e.postData } : {}),
      });
    } catch (err) {
      console.error(`vimma: bookmarks: could not put back the keyword ${e.keyword}`, err);
    }
  }
}

/**
 * Removes bookmarks and folders with everything in them, in one call, keeping the keywords of
 * pages that have no bookmark. A rejection with every item gone is taken as done: Firefox can
 * still fail after its removal has committed (a keyword given in between), and the cache is then
 * read again from the database.
 */
export async function removeBookmarks(guids: readonly string[]) {
  const PU = places();
  let aside: KeywordEntry[] = [];
  if (await anyKeyword(await urlsUnder(guids))) {
    // keywords.remove acts only on a keyword its cache holds; read the cache from the database
    // first, so that each one the sweep would find is set aside.
    await PU.keywords.invalidateCachedKeywords();
    aside = await keywordsWithoutBookmarks();
    for (const e of aside) await PU.keywords.remove({ keyword: e.keyword });
  }
  try {
    // An array takes info objects; a bare guid is only read when it comes alone.
    await PU.bookmarks.remove(guids.map((guid) => ({ guid })));
  } catch (e) {
    for (const guid of guids) if (await PU.bookmarks.fetch(guid)) throw e;
    await PU.keywords.invalidateCachedKeywords();
    console.warn("vimma: bookmarks: Firefox failed a removal it had made; taken as done", e);
  } finally {
    await putBack(aside);
  }
}
