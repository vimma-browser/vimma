# Spec: bookmarks-tags-keywords

Status: implemented · Area: `packages/vimma-core/src/config/`
(`bookmarks-file.ts`: the inline-table value, its checks, the model and the three-way diff;
`bookmarks-edit.ts` and `bookmarks-merge.ts`: the line writer and the merge of outside changes;
`bookmarks-export.ts`); `src/browser/base/content/vimma/config/BookmarksFile.sys.mts` (reading and
writing Places' keywords and tags, their events, the base); `docs/guide.md`,
`docs/security/08-config-toml.md` · Upstream patches: none · ADR: none

Issue: [#2496](https://github.com/vimma-browser/vimma/issues/2496)

Builds on [bookmarks-file](bookmarks-file.md), whose behaviours and decisions are "bookmarks-file
Behaviour N" and "bookmarks-file D1", "D2" and so on here; on [bookmarklets](bookmarklets.md);
and on [search-engines](search-engines.md), whose decision 5 makes `:open` resolve bookmark
keywords. Terms defined there (bookmarks file, table, mirrored folder, outside change, base) keep
their meaning. Engine paths are relative to `engine/` and were read in Firefox 162.0.1
(`config/milestone.txt`). Vimma paths were read at commit `4c124d99`.

## Summary

A bookmark's line in `bookmarks.toml` can carry the bookmark's Firefox keyword and its tags, as
an inline table in place of the URL string. A setup kept in a dotfiles repository then holds the
typed shortcuts (`g` for the guide, `mdn words` for a search of MDN) and the tags along with the
bookmarks, and a new machine gets them from the file instead of from Firefox Sync alone.

## Problem

The bookmarks file holds a path and a URL per bookmark and nothing else. Keywords and tags that a
bookmark has in Firefox's bookmark store (Places) survive mirroring, but they are not written to
the file and a load never sets them (bookmarks-file Behaviour 16, D16):

- A keyword is the keyboard way to reach a bookmark: typing `g` in the address bar or after
  `:open` opens the bookmark whose keyword is `g`, and `mdn fetch` fills `fetch` into a URL that
  holds `%s`. A user who carries `bookmarks.toml` to a new machine by git gets the bookmarks
  without these shortcuts, and has to set each one again in the Library.
- Tags group bookmarks across folders and narrow the address bar's suggestions (`+` restricts to
  tagged pages, `browser/components/urlbar/content/UrlbarShared.mjs:205`). They are lost in the
  same way.
- Neither has a diff or a history, unlike every other part of the file.

bookmarks-file D3 reserved the syntax for this: a table value is an error today, so that a later
spec can give it a meaning without changing what a valid file means.

## Behaviour

Every behaviour below applies while `vimma.feature.bookmarksMeta` is `true` (Design decision 12).
While it is `false`, a table value stays the error it is today. (Since changed: Delivery step 4
removed the pref, so every behaviour below always applies.)

### The file

1. A bookmark's value is either a URL string, as before, or an inline table (Design decision 13):

   ```toml
   [bookmarks.work]
   "docs/Vimma guide" = { url = "https://vimma.dev/docs", keyword = "g", tags = ["docs", "vimma"] }
   "docs/MDN search" = { url = "https://developer.mozilla.org/search?q=%s", keyword = "mdn" }
   "Calendar" = "https://calendar.example.com/"
   ```

   `url` is required and is checked as a URL string is today. `keyword` is an optional string.
   `tags` is an optional array of strings. Any other key, a value of another type, a multi-line
   table (`[bookmarks.work."docs/Vimma guide"]`) and a table as the value of a folder key (one
   ending in `/`) are errors at their line. The same form is valid in the inline
   `[bookmarks.<name>]` tables of `config.toml`.

2. A **keyword** is read as Places stores it: trimmed and lower-cased. It **must** be 1 to 64
   characters, hold no white space, no control, bidirectional or invisible character, none of
   `.`, `/`, `:`, `?` and `#`, and not start with `@` (Design decision 18). Its compatibility form
   (Unicode NFKC) is held to the same, length and white space included, and neither it nor the
   keyword holds an ideographic full stop (`。`, `｡`), because the address bar reads
   `bank．example` and `bank。example` as `bank.example`. Invisible includes the joiner U+200D and the blank U+2800. `keyword = ""` is
   an error; a bookmark without a keyword has no `keyword` key.
3. A **tag** is trimmed and **must** be 1 to 100 characters (Places' limit), hold no comma and no
   control, bidirectional or invisible character, but for U+200D and the variation selectors,
   which emoji are written with. A line holds at most 100 tags, and no two that are equal without
   regard to case. The order of `tags` carries no meaning: Places returns a
   URL's tags sorted, and Vimma compares them as a set and writes them sorted the same way.
   `tags = []` is valid and means no tags.
4. An inline-table line **owns** its bookmark's tags, and the keyword the file sets for it: after
   a load, the bookmark's URL has exactly the tags the line names, and a line without `tags`
   removes them. The keyword a line names is set when its URL has none, and a line without
   `keyword` removes the keyword the file set. A keyword set outside the file is the user's: no
   line removes or replaces it (Behaviour 6). A URL-string line owns neither: a load leaves the
   keyword and tags that Places holds for it as they are, as today (Design decision 15).
5. These are errors, each at the later line, and as every error they stop the whole file from
   applying (bookmarks-file Behaviour 4; Design decision 16):
   - one keyword on two inline-table lines whose URLs differ, in the same table or in two;
   - two inline-table lines with the same URL (compared by `href`) that differ in `keyword` or in
     their set of `tags`.

   Two inline-table lines with one URL and the same keyword and tags are valid, and so is an
   inline-table line beside a URL-string line with the same URL: the string line owns nothing.

6. The file removes, replaces or moves only a keyword it set itself (Design decision 5). The base
   records each keyword a run set, by its word and the URL it was set for, once Places holds it
   there. A run counts a keyword as the file's only while Places still holds that word for that
   URL, without POST data. Every other keyword Places holds is the user's, whatever lines,
   tables, runs and edits came before: one given in Firefox, one Places had before the file named
   its URL, one whose URL Firefox changed since the file set it, and every keyword after
   `:bookmarks forget` or a lost base. For a keyword that is the user's:
   - **A line that names another keyword for its URL does not replace it.** The line's bookmark
     and tags apply, its keyword is not set, and the status bar says
     `bookmarks.toml:<line>: keyword new not set: <url> keeps g, set outside the file; remove it in Firefox to use new`.
   - **A line that names it for another URL does not take it.** The status bar says
     `bookmarks.toml:<line>: keyword g belongs to <url>; not set`, or
     `keyword g belongs to another bookmark; not set` for a keyword a private window gave
     (Behaviour 16), because the status bar shows in every window.
   - **A line without `keyword` leaves it.** When the line named it until that edit, the status
     bar says `bookmarks.toml:<line>: keyword g stays: set outside the file; remove it in Firefox`.
   - **No write of the mirror's makes Firefox move or drop it.** Firefox moves every keyword
     of a bookmark to the bookmark's new URL, deletes the keywords that URL had, and drops a
     URL's keywords with its last bookmark (Research). A line whose bookmark Firefox would do
     that with is **held** (Design decision 5):
     - A line that names a new URL, while its bookmark's present URL holds such a keyword,
       keeps its bookmark at that URL. The bookmark's name and place follow the file; its URL,
       and the line's keyword and tags, wait. The status bar says
       `bookmarks.toml:<line>: kept at <old url>: keyword m was set there outside the file; remove or move it in Firefox to apply this line`.
     - A line that was removed, while its bookmark is the last one of a URL that holds such a
       keyword, keeps its bookmark:
       `bookmarks.toml: bookmark "mail" kept: keyword m was set at <url> outside the file; remove or move it in Firefox to remove the bookmark`.
     - A removal that would make Firefox delete the keyword of a page that has no bookmark at
       all (Research) is held the same way:
       `bookmarks.toml: bookmark "mail" kept: Firefox would delete keyword orph of <url> with it; bookmark that page first`.
     - A line that names a new URL, while its bookmark's present URL holds the keyword of a
       line of a table the put-back loop guard has paused, keeps its bookmark at that URL until
       the pause ends, because a paused table's bookmarks and what their URLs hold stay as they
       are, and the run that would set that keyword again does not place the paused line:
       `bookmarks.toml:<line>: kept at <old url>: keyword m of "home", which is paused, is there; edit the file to go on`.

     A held line is no error: the rest of the file applies, and nothing is paused. With
     `write_back = "vimma"` and `"all"` a held bookmark is not read as a change made in
     Firefox, so no line is written, changed or removed for it. A warning names neither the
     keyword nor the URL where a private window gave or changed them (Behaviour 16). The
     mirror makes no bookmark of its own for a keyword, in any folder. A keyword the user
     moves or removes while a run applies stays as the user left it. While a line is held,
     what the file names for its URL stands: a keyword or tag the URL gets in Firefox
     meanwhile stays in Firefox and is not written to the file, because the file's lines of
     one URL share one keyword and one set of tags (Behaviour 5) and the held line still names
     its own.

   Once the user removes their keyword in Firefox, or gives it to another bookmark there, the
   run that follows sets the line's keyword and applies a held line: while a warning of this
   Behaviour stands, a keyword change of any bookmark starts a run, also of one outside the
   mirrored folders, and so does a bookmark added anywhere, which is what a removal held for
   another page's keyword waits for. A keyword the file set, and that Places still holds where the file set
   it, is the file's: the line that drops it removes it, another line that names it gets it, and
   it follows its line to a new URL. A keyword that the user removes and then gives to the same
   URL again counts as the file's, because Places then holds exactly what the file set.

   A URL-string line whose keyword an inline-table line of another URL names stays a URL string,
   tags included: no write turns it into a table without the keyword, because that table would
   say the bookmark has none.

7. A keyword that is also the alias of an installed search engine is set, and the status bar
   says `bookmarks.toml:<line>: keyword w never matches: Wikipedia (en) has that alias`, because
   Firefox resolves the alias first (Research, Design decision 18).
8. A run that sets or changes keywords says so once in the status bar, with the keywords and
   the host each one leads to, except when it only puts back a keyword the base already records
   as the file's (a Library change undone): `bookmarks.toml: keywords set in work: g → vimma.dev, mdn →
developer.mozilla.org`; more than five are cut with a count (Design decision 18).
9. A `javascript:` line follows bookmarks-file Behaviour 5 as a whole: while
   `[bookmarks] bookmarklets` is `"none"`, the mirror adds neither the bookmark nor its keyword
   nor its tags, and changes none that Places already has. With `"user"` or `"agent"`, the
   keyword is set with the bookmark (Design decision 6).
10. Tags and keywords belong to a URL in Places, not to one bookmark. An inline-table line
    therefore also sets what every other bookmark of that URL shows, in or outside the mirrored
    folders. A keyword the file set goes with its line, without a condition: when the line is
    removed or names another URL, the mirror removes the keyword from the URL that no line of
    the file names any more, whether or not another bookmark of that URL is left. Vimma removes
    the tags the line owned only when no bookmark of that URL is left. A keyword of that URL
    that the file did not set stays, and holds the line's bookmark (Behaviour 6).
11. A keyword that carries POST data in Places is never read into the file, changed or removed,
    because the file has no place for the POST data (Design decision 7). A URL may hold such a
    keyword beside the one its line names.

### Changes made in Vimma and outside it

12. Vimma's own bookmark keys (quick add, the panel's `a`, `A`, `r`, `m` and `d`, `:wsrename`,
    `:wsdelete`) keep a line's form: a rename, a move or a new URL of an inline-table line
    rewrites its key or its `url` and keeps `keyword` and `tags` byte for byte. Vimma adds no key
    or command that sets a keyword or a tag; they are set in the file or in Firefox's bookmark
    dialogs.
13. With `[bookmarks] write_back = "all"`, an outside change of a mirrored bookmark's keyword or
    tags (the Library, the star panel, an import, a Sync) is written to the file with the burst
    it belongs to (bookmarks-file Behaviour 13; Design decision 17): an inline-table line gets the
    new `keyword` and `tags`; a URL-string line becomes an inline table; and a line left with
    neither is written as a URL string again. A keyword written to the file this way stays the
    user's (Behaviour 6): removing the key from the line later does not remove it from Firefox.
    Two changes are not written (Design decision 22). A keyword that stands in place of the one
    an inline-table line names (Behaviour 6) is the user's: removed or replaced in Firefox, the
    line keeps its keyword, which the run that follows sets once the URL is free. A keyword or
    tag that Firefox gives the URL of a line the file removed does not bring the line back: the
    bookmark is held for a keyword set outside the file, and goes with its tags otherwise.
14. With `"vimma"` or `"none"`, an outside change to the tags of an inline-table line is put back
    from the file, and so is a keyword of the file's that Firefox removed, with the notice of
    bookmarks-file Behaviour 14. A keyword given in Firefox to an inline-table line's URL stays,
    also in place of the file's (Behaviour 6). A URL-string line's keyword and tags are not
    Vimma's to put back and stay as changed. A bookmark's URL changed in Firefox is put back
    (bookmarks-file Behaviour 14) unless the bookmark had a keyword: Firefox moved it to the
    new URL, where it is not the file's (Behaviour 6), and putting the URL back would move it
    again. The line is held as in Behaviour 6 until the user removes that keyword in Firefox
    or gives it to another bookmark; the run that follows puts the URL back and sets the
    line's keyword.
15. The first run with the feature on, and the first run of a table that takes over a folder
    (bookmarks-file Behaviour 18), removes no keyword and no tag: with `"all"`, the keywords and
    tags Places holds for the bookmarks of URL-string lines are written into the file as one edit,
    and the status bar says how many lines changed
    (`bookmarks.toml: keywords and tags of 2 bookmarks of "work" written to bookmarks.toml`); with `"vimma"` or `"none"`, nothing is written
    and those lines stay URL strings (Design decision 17). The bookmarks a table takes over from its
    folder are written the same way: as inline tables under `"all"`, as URL strings under `"vimma"`.
    Bookmarks with a private mark stay out of the adoption: the URL of a bookmark that a private
    window gave a keyword or tag, or changed, since the last run, and every value the base
    withholds, keep their lines URL strings (Behaviour 16, Design decision 23). A line that is an
    inline table by the time the edit is written is the user's own and is left as it is, and so is
    one whose keyword or tags changed in Firefox while the run applied its plan, which the next
    run's merge writes as Places has it then. The first run on a new Places database writes neither,
    because that run puts Places back to the file (bookmarks-file D17). No keyword is replaced
    either: an inline-table line that names a keyword for a URL that already has one gets the
    warning of Behaviour 6. (Since changed: such a line replaced the URL's keyword on the first run,
    which freed the replaced keyword for another line of the file. Since changed once more: with
    the pref removed, the first run with the feature on is the first run after an update to a
    version that has it.)
16. A keyword or tag given in a private window is never written, as for titles and URLs
    (`docs/security/08-config-toml.md`, F7). It stays in Places, beside a URL-string line and
    beside an inline-table line alike, and the base records it as withheld (Design decision 20):
    - **A keyword is recorded by its word.** It stays withheld wherever Places has it afterwards:
      at the new URL of its bookmark, and at a bookmark that a normal window later gives the same
      word. Places moves a keyword in both cases, and a run cannot tell them apart.
    - **A tag is recorded by its URL and its name.** While a name is withheld on some URL, no run
      writes that name for another URL unless the base already had it there. The Library moves
      a URL's tags to the URL a bookmark is changed to (and leaves them on the old URL while
      another bookmark of it is left), and a run cannot tell that move from a normal window that
      gives the same tag.

    A run learns from the mirror which bookmarks a private window changed since the last run, not
    which values. It therefore withholds, on the URL of each such bookmark, and on the URL its
    base entry had, the keyword and the tags that the base did not have for that URL: a private
    window's new URL for a bookmark takes the old URL's keywords along (Research), and what the
    old URL lost that way is the same change. A change that a normal window made to the same
    URL between the same two runs is withheld with it. A bookmark made in a private window counts
    as changed at the first merge that sees it, and not afterwards, so a normal window's later tag
    or keyword for the same URL is written. What the base has for a URL is, at every run, cut to
    what Places still holds, also for a paused table and for a run that asks, so that a value which
    left Places and came back in a private window is not taken for one the base had.

    A value is withheld until Places has it no more or an inline-table line of its URL names it.
    No inline-table line removes a withheld tag or takes a withheld keyword for another URL. A tag
    or keyword that a private window removes from an inline-table line is put back. The export
    command (`:bookmarks export`), which a private window refuses, leaves out the same: what the
    record withholds and what a private window gave since the last run (Behaviour 18), because
    the file it writes may be committed as any other.

    (Since changed: the mirror learns which bookmarks a private window changed from Places'
    events, and Places holds a keyword before it sends its event, so a run could read a private
    window's keyword before its mark and take it for a normal window's. While a private window is
    in front as a run reads Places, a URL's keywords and tags that changed since the last read
    and that no mark covers are now read as the last read had them, because the event's mark is
    judged the same way and may still be on its way. A later run reads them with their mark, or,
    for a change that no private window made (Sync's), with no private window in front: such a
    change is written at the first run after the private window leaves the front.)

17. A keyword or tag in Places that the file's rules refuse (Behaviours 2 and 3) is not written
    and is left in Places as it is, as a URL the file refuses is today. Of more than 100 tags the
    file gets the first 100 in its order. The line is then an inline table and owns its
    bookmark's tags (Behaviour 4), so the next load removes the others from the bookmark; nothing
    is recorded for them, and a tag later removed from the line brings in no other.

### Export

18. `:bookmarks export` writes an inline table for each bookmark that has a keyword without POST
    data or at least one tag, and a URL string for every other bookmark (Design decision 19). A
    keyword or tag the file's rules refuse is left out, and the export's notice counts them
    (`left out: 1 keyword the file refuses`). Bookmarks with a private mark stay out of the
    file: what the base withholds and what a private window gave since the last run are not
    written (Behaviour 16). With the feature turned on since the last run, the export writes URL
    strings until a run has started marking a private window's keywords and tags, because
    before that none of them would be left out. (Since changed: with the pref removed, the
    mirror's start follows keyword and tag events before its first run, and an export waits for
    that start, so it writes inline tables at once; it writes URL strings only when the mirror
    stopped after the export was queued.)

### Unchanged

19. Separators are still left as they are. The address bar and `:open` resolve keywords exactly
    as before: Firefox's own lookup, with `:open` refusing a keyword that leads to a
    `javascript:` URL (search-engines decision 5). The bookmarks panel neither shows nor filters
    by keyword or tag. Bookmarks outside the mirrored folders are never read or written, except
    for the per-URL effect Behaviour 10 names.

## Research

### Keywords (Firefox 162.0.1)

- **A keyword belongs to a URL, not to a bookmark.** "1 keyword can only point to 1 URL", and
  "1 URL can have multiple keywords, iff they differ by POST data"
  (`toolkit/components/places/PlacesUtils.sys.mjs:2403-2405`). `PlacesUtils.keywords.insert`
  trims and lower-cases the keyword (`:2549`). When the keyword already points to another URL, it
  is moved to the new one without a question (`:2573-2587`); when the URL already has another
  keyword with the same POST data, that one is deleted (`:2594-2611`). `insert` makes the page's
  row if it is missing (`:2592`, `maybeInsertPlace`), so it does not need a bookmark of the URL.
- **Keywords follow bookmark changes.** A bookmark's URL change moves the keyword
  (`toolkit/components/places/Bookmarks.sys.mjs:976-981`, `keywords.reassign`), and a removal
  removes the keyword of a URL that no bookmark has any more (`:2899-2902`,
  `removeFromURLsIfNotBookmarked`). `reassign` moves every keyword of the old URL and deletes
  those the new URL had; it does nothing when the old URL has none
  (`PlacesUtils.sys.mjs:2710`).
- **A removal can delete the keywords of other pages, and fail after it is made.**
  `removeFromURLsIfNotBookmarked` (`PlacesUtils.sys.mjs:2795-2863`) returns early unless the
  keyword cache holds a keyword for one of the removed bookmarks' URLs. Otherwise its query
  selects every page that has a keyword and no bookmark, not only the URLs it was given
  (`:2826-2838`), and deletes the keywords of all of them (`:2850-2854`). It then updates the
  cache from a list it made for the given URLs only (`:2855-2860`), and throws a `TypeError`
  at the first page that was not among them. `Bookmarks.remove` calls it after the removal's
  transaction and before it notifies observers (`Bookmarks.sys.mjs:1381-1392`, `:2899-2902`).
  The caller then gets a rejection for a removal that is in the database, no
  `bookmark-removed` event is sent, and the cache holds the deleted keywords until it is read
  again (`keywords.invalidateCachedKeywords`, `:2893`). A page has a keyword without a
  bookmark when `keywords.insert` was called for one, since it asks for no bookmark. Every
  removal Vimma makes sets those pages' keywords aside first and puts them back afterwards
  (`host/bookmark-remove.mts`), so that only the removed URLs' keywords go and the removal
  resolves; the plan's hold on such removals (Behaviour 6) stays for a keyword that arrives
  between the two. A removal in Firefox's own windows (the Library, the star panel) still
  sweeps them.
- **Events.** A keyword change notifies `bookmark-keyword-changed` for every bookmark of the URL,
  with the new keyword, the `source` and `isTagging: false` (`PlacesUtils.sys.mjs:67-91`; the
  event in `dom/chrome-webidl/PlacesEvent.webidl:437-445`). Sync applies a remote keyword through
  the same API after removing conflicting keywords
  (`toolkit/components/places/PlacesSyncUtils.sys.mjs:1492-1535`, `:1556-1562`) and lower-cases
  and trims it (`toolkit/components/places/SyncedBookmarksMirror.sys.mjs:2045-2047`). POST data
  is not synced (`PlacesSyncUtils.sys.mjs:1492-1493`).
- **The address bar resolves a search-engine alias before a bookmark keyword.** Both
  `UrlbarProviderAliasEngines` and `UrlbarProviderBookmarkKeywords` look at the first typed
  token and add a heuristic result
  (`browser/components/urlbar/UrlbarProviderAliasEngines.sys.mjs:59-89`,
  `UrlbarProviderBookmarkKeywords.sys.mjs:57-110`). The muxer keeps one heuristic result
  (`maxResultCount: 1`) from the first group that has one, in this order: test, extension, search
  tip, omnibox, **engine alias**, **bookmark keyword**, autofill, token alias engine, restrict
  keyword autofill, history URL, fallback
  (`browser/components/urlbar/UrlbarPrefs.sys.mjs:906-927`; the group of each provider in
  `browser/components/urlbar/content/UrlbarShared.mjs:1099-1109`). So a keyword equal to an
  engine alias never matches, and a keyword wins over autofill, a URL from history and the
  fallback that visits or searches the typed text. An engine alias with text after it matches
  only when a space follows the alias
  (`browser/components/urlbar/UrlbarSearchUtils.sys.mjs:151-168`).
- **`:open` resolves in the same order.** Vimma's `:open` and `:tabnew` call
  `UrlbarUtils.getShortcutOrURIAndPostData` (`src/browser/base/content/vimma/host/tab-ops.mts:248`),
  which splits the text at the first white space, tries `SearchService.getEngineByAlias` first
  and `PlacesUtils.keywords.fetch` second (`browser/components/urlbar/UrlbarUtils.sys.mjs:123-175`).
- **What a keyword captures.** The provider takes the first token and binds the rest of the
  typed text to `%s` (URL-encoded) or `%S` (as typed) in the keyword's URL or POST data
  (`toolkit/modules/KeywordUtils.sys.mjs:19-79`). When text follows the keyword and the URL has no
  `%s`, the lookup fails and the keyword does not match (`:24-31`, `:95-104`). So a keyword
  without `%s` captures only its own word typed alone, and one with `%s` captures every input
  that starts with the word and sends the rest to the keyword's URL. Tokens are split at white
  space, so a keyword that holds white space can never match.
- **A keyword on a `javascript:` URL runs the script on the current page.** The address bar
  drops `javascript:` results "for safety", except results of type `KEYWORD`
  (`browser/components/urlbar/UrlbarProvidersManager.sys.mjs:964-975`;
  `browser.urlbar.filter.javascript` is `true`, `browser/app/profile/firefox.js:463`), and picks
  a keyword result with `allowInheritPrincipal = true`, "otherwise bookmarklets would break"
  (`browser/components/urlbar/content/UrlbarInputBase.mjs:2017-2022`).
  `getShortcutOrURIAndPostData` likewise returns `mayInheritPrincipal: true` for a keyword's URL
  (`UrlbarUtils.sys.mjs:167-169`). Text typed after the keyword is put into the script at `%s` or
  `%S`. Vimma's `:open` ignores `mayInheritPrincipal` and refuses a resolved `javascript:` or
  `data:` URL (`tab-ops.mts:237-253`), so only Firefox's own address bar runs a keyword
  bookmarklet, whatever `[bookmarks] bookmarklets` says.

### Tags (Firefox 162.0.1)

- **Tags belong to a URL.** A tag is a folder under Places' tags root, and a tagged URL is a
  bookmark in that folder; "two bookmarks with the same URL should have the same tags"
  (`toolkit/components/places/SyncedBookmarksMirror.sys.mjs:1792-1798`).
  `PlacesUtils.tagging.tagURI(uri, tags, source)` and `untagURI` set and remove them
  (`toolkit/components/places/TaggingService.sys.mjs:159`, `:238`), and `getTagsForURI` returns
  them sorted without regard to case (`:276-306`).
- **Names.** A tag longer than 100 characters is rejected (`MAX_TAG_LENGTH`,
  `toolkit/components/places/Bookmarks.sys.mjs:102`; `TaggingService.sys.mjs:141`). Tag names
  match without regard to case (`TaggingService.sys.mjs:103-108`). Firefox's bookmark dialog
  splits its tags field at commas (`browser/components/places/content/editBookmark.js:1121-1126`),
  so a tag with a comma cannot be kept through that dialog.
- **Events.** Tagging inserts a bookmark under the tags root, notified as `bookmark-added` with
  `isTagging: true`, followed by `bookmark-tags-changed` with the full tag list for every
  bookmark of the URL (`Bookmarks.sys.mjs:334-384`; the event in
  `dom/chrome-webidl/PlacesEvent.webidl:460-468`). The tagging service untags a URL a moment
  after the removal of its last bookmark outside the tags folder, on that `bookmark-removed`
  event (`toolkit/components/places/TaggingService.sys.mjs:410-441`). `bookmarks.update` with a
  new URL leaves the old URL's tags in place, so a URL can keep tags without a bookmark; the
  Library's URL field (`PlacesTransactions.EditUrl`) moves them instead, untagging the old URL
  when the bookmark was its only one (`PlacesTransactions.sys.mjs:1301-1305`).

### Vimma at `4c124d99`

- `packages/vimma-core/src/config/bookmarks-file.ts:261` refuses every value that is not a
  string ("expected a URL string, got …"), which is where the inline table is read.
- `config/BookmarksFile.sys.mts:95-104` listens to `bookmark-added`, `-removed`, `-moved`,
  `-title-changed`, `-url-changed` and `-guid-changed`, and skips every event with `isTagging`
  (`:920`). It does not listen to `bookmark-keyword-changed` or `bookmark-tags-changed`.
- `packages/vimma-core/src/config/bookmarks-export.ts:37` leaves the tags root out of the export.
- The base (`<profile>/vimma-bookmarks.json`, bookmarks-file D4) stores each line's path, URL and
  guid, and neither keyword nor tags.
- No Vimma key or command sets a keyword or a tag; `host/tab-ops.mts` only resolves keywords.
- `[search.aliases]` gives engines `@`-prefixed aliases, whose keys are "a letter or digit, then
  up to 31 of `a-z 0-9 . _ -`" (`docs/guide.md`, "Search engines").

### Prior art

- **Firefox's JSON backup** stores `keyword` and `tags` per bookmark
  (`toolkit/components/places/PlacesBackups.sys.mjs:528-540`; the tag check on import in
  `BookmarkJSONUtils.sys.mjs:478`).
- **qutebrowser** has quickmarks (a name per URL, opened by typing the name) in a `quickmarks`
  file of `name URL` lines, and no tags. From its documentation, not checked in source.

## Design

The feature extends the three parts of the bookmarks file's design and adds none: the model in
vimma-core gains `keyword` and `tags` per bookmark, the three-way diff compares them along with
path and URL, and `BookmarksFile.sys.mts` reads and writes them in Places.

### Decisions

1. **Keyword and tags are fields of the bookmark's model, diffed three ways.** Each bookmark in
   the model has an ownership flag (inline table or URL string), a keyword or none, and a set of
   tags; the base stores the same three, so that a change on one side is never taken for a
   removal on the other, as for paths and URLs (bookmarks-file D4). When both sides changed one
   bookmark's keyword or tags, the file wins, as it does for titles and URLs: the line keeps its
   own, and Places gets the line's tags. A keyword the user gave in Firefox stays in Places beside
   the line that names another (Design decision 5). Rejected: applying
   the file's keywords and tags at every load without a base, because a keyword set in the
   Library would be removed two seconds later.
2. **A base without keywords and tags is upgraded by a merge.** A base written before this
   feature has no ownership flag, so the first run treats every line's keyword and tags as
   unknown and removes none (Behaviour 15), because a first run that compared the file with an
   empty base would read every keyword in Places as an outside addition or, worse, every missing
   `keyword` key as a removal.
3. **Places stays the store; the file never holds a guid.** The mirror calls
   `PlacesUtils.keywords.insert` and `remove` and `PlacesUtils.tagging.tagURI` and `untagURI`
   with the `DEFAULT` source, so that Sync uploads the change (bookmarks-file Research), and the
   address bar, the Library and Sync see keywords and tags as they do today. Vimma resolves no
   keyword itself, because Firefox's lookup already serves the address bar and `:open`
   (Research).
4. **The mirror listens to `bookmark-keyword-changed` and `bookmark-tags-changed`.** Those two
   events carry the bookmark's guid and its new keyword or tag list (Research), so a burst knows
   which line changed without reading the tags root. Events with `isTagging` stay skipped,
   because they describe the tag folder's own entries, which are not the user's bookmarks
   (bookmarks-file D16).
5. **The file removes, replaces or moves only a keyword it set itself.** The base lists the
   keywords the file set (`fileKeywords`, each a word and a URL). An entry is written when the
   mirror's own insert ran and Places then held the keyword for that URL; a keyword that was
   already where a line names it is not recorded. A run counts an entry only while Places holds
   that word for that URL without POST data, and returns the base without the others. Any keyword
   not in the list is the user's, and the plan neither removes it, nor replaces it with a line's,
   nor gives it to another line (Behaviour 6), because a file from someone else must never take
   a keyword the user set, by any sequence of edits, and `keywords.insert` moves a keyword
   without a question (Research). The rule fails closed: the list is the only thing that makes a
   keyword the file's, so a missing, stale or forged list can only make the file's own keywords
   count as the user's. `:bookmarks forget` and a base without tables drop the list, and so
   does the first run with the feature off, with everything else the base knew of keywords and
   tags but what is withheld (Behaviour 16): nothing checks the list against Places while the
   feature is off, so a list carried through that time could name a keyword the user has since
   given the same URL. (Since changed: the pref is removed, so no run drops the list for it;
   Design decision 12.)

   Bookmark writes get the same care, because Firefox moves and drops keywords with them
   whoever set them (Research). The mirror never issues a bookmark write that would make
   Firefox move or drop a keyword that is not the file's. The rule fails closed, and it adds
   no write of the mirror's own:
   - **The file's own keywords go first.** Before its bookmark writes, a run removes the
     file's keywords from every URL that no line names any more, and from the old URL of each
     bookmark that gets a new one; the line's keyword is set at the new URL after the bookmark
     writes. No bookmark write then finds a keyword of the file's, `keywords.reassign` has
     nothing to move, and Behaviour 10 needs no condition.
   - **A new URL** is not written while the bookmark's present URL holds any other keyword.
     The plan holds the line (Behaviour 6): it changes the bookmark's name and place only,
     sets none of the line's keyword and tags, and stores the base entry with the URL Places
     has, so that the next run and the merge find the base and Places in agreement.
   - **A removal** is not written while it would make Firefox delete a keyword that is not
     the file's: one at a removed bookmark's URL that is left without a bookmark, or, when a
     removed bookmark's URL has any keyword, one of a page that has no bookmark at all, which
     Firefox then deletes as well before it fails the removal (Research). The plan keeps
     those bookmarks, the folders above them and their base entries. Each kept entry says
     where Places has the item (`inPlaces`, below), for the folders as well, so that the
     merge reads what a bookmark held without a line is changed to in Firefox as a change of
     that one item and never as a new line, and names a kept folder as the file did while a
     rename of it waits to be put back. One that is in a folder of another table, where a
     move left it that could not be put back, gets no line in that table, and its own table
     keeps its entry. The warning names the bookmark as the file did. The
     plan looks for such removals again after each one it holds, because keeping one bookmark
     can leave another the last of its URL; it holds at least one more bookmark each time
     and counts a folder that a table of the file claims as staying, with what is in it,
     wherever the folder is, so the search ends.
   - **At write time.** The plan decides this from its read of Places, and the mirror decides
     it again right before each new URL and each removal, from Places as it is then: a
     keyword is the file's only where the plan read it as the file's and Places still holds
     it there, so one given in Firefox after the plan read Places is the user's. A write that
     a keyword has come in the way of is not issued. The apply stops as it does for a write
     that failed (bookmarks-file D5), and the run that follows plans from Places as it is and
     holds the line. Before the check Places reads its keyword cache again, because Firefox
     decides from that cache and a removal it failed leaves the cache behind the database
     (Research).
   - **A run that stops** (a write fails, Firefox quits, a keyword holds the line) leaves a
     base that says what Places holds. The merge of `write_back = "all"` stores each line as
     the file has it, and beside a bookmark that Places has elsewhere, under another name or
     at another URL, where Places has it (`inPlaces`: its URL, its title as Places holds it
     and its folder's guid; a damaged one is dropped alone, and the entry is then read as
     the file has it):
     a base that named the file's value alone would read as a change made back in Firefox, and
     the next merge would write Places' old value over the line. Only the merge reads
     `inPlaces`. The plan matches lines to the base by path and URL (bookmarks-file D4), so
     Places' value in the entry's own path or URL would change which bookmark a line is, and a
     run that does not stop would then plan another rename, insert or removal than it does
     without the feature; kept beside the entry it changes no plan. A bookmark
     whose removal a keyword stopped at the write itself is entered in the base as Places has
     it, because the base the run had planned no longer names it and the merge would otherwise
     read it as made in Firefox and write its line again. After a failed apply the changes
     that were being put back stay marked for the run that follows, and the record of the
     file's keywords is read from Places: what the file had set and Places still holds, and
     what the apply set before it stopped. The keyword and tags work the same way: where the
     run has yet to write what the file changed of a line's keyword or tags, or of its URL,
     the merge's base names the line's keyword and tags as the base had them and Places' as
     Places holds them, and where the run takes the file's keyword off a URL that another
     bookmark leaves, to set it again after the bookmark writes, the base says Places holds no
     keyword beside that keyword's line. A run that writes keywords or tags stores that base
     before it applies, as a merge that wrote the file stores its own, and a failed apply's
     next run merges from it. A base that named the file's keyword as Places' would read a
     keyword the run had not yet set, or had taken off to set again, as removed in Firefox, and
     the next merge would remove it from the line. For the same reason the merge reads a
     keyword the file set for one line as no change of a URL-string line of the same URL,
     which owns no keyword (Behaviour 4), and a line keeps its form where the merge takes
     nothing from Places' change: only a line that Places' change leaves with neither keyword
     nor tags is written as a URL string again (Behaviour 13).

   Nothing is set again after these writes, so nothing undoes what the user, Sync or an add-on
   does to a keyword meanwhile, and no write of the mirror's is a keyword the file did not
   name. The base records the file's keywords as Places holds them after the writes, not as
   the plan expected them, and a keyword is removed only while it is among those.

   A removal that Firefox fails after making it (Research) is taken as made when every
   removed bookmark is gone: the mirror reads Places' keyword cache again and goes on. With
   keywords and tags on, the rule above keeps the mirror from issuing such a removal; with the
   feature off, the mirror reads no keyword and cannot. (Since changed: the feature is always
   on, so the rule above always applies.)

   One window stays open. Places has no compare-and-set, so between the mirror's read of
   Places before a write and Places' own execution of that write, a few milliseconds in which
   the mirror does nothing else, a keyword that another writer gives to a bookmark the run is
   removing, or to the old URL of a bookmark whose URL the run is changing, is dropped or
   moved by Firefox as it would be for a user who made the same change in the Library.

   Before each insert of a line's keyword the mirror fetches the keyword again and leaves one
   another URL holds, and it sets none for a URL that has got a keyword since the plan, which
   the insert would replace. The check and the insert run in Vimma's one queue (bookmarks-file D11),
   which orders the mirror's own writes only: Places has no compare-and-set for keywords, so
   another writer (an add-on, Sync) that sets the keyword between the fetch and the insert has
   it moved by the insert.

   The cost is a step in Firefox where an edit of the file meets a keyword the file did not
   set. To use a line's keyword on a URL that has one from Firefox, the user removes that one
   there. A line whose bookmark holds such a keyword does not get its new URL, and is not
   removed, until the user removes the keyword in Firefox or gives it to another bookmark
   there; the status bar says so until then. A removal that would make Firefox delete the
   keyword of a page without a bookmark waits until that page is bookmarked or its keyword is
   removed. A bookmark's URL changed in Firefox is not put back while the keyword that moved
   with it is at the new URL (Behaviour 14). A keyword of the file's whose bookmark gets a new
   URL in Firefox is the user's from then on, and after `:bookmarks forget` the file's former
   keywords are the user's. Removing a bookmark or changing its URL with Vimma's own keys is
   the user's action in Places, not the file's: it is not held, and Firefox moves or drops the
   URL's keywords as it does for the same change in the Library. Rejected:
   - keeping the user's keyword alive under a moved or removed bookmark, which needed extra
     bookmarks (one made in Other Bookmarks for the keyword's URL) and a remove-and-re-insert
     of the moved bookmark, because those writes could lose a bookmark: Firefox can fail the
     removal after making it (Research), and the insert then never runs;
   - recording the keywords set outside the file where a run sees them (at a table's first run,
     in a line's base entry), because that record has to cover every way a URL comes under a
     line (a new line in a table that ran before, a URL-string line turned into a table, a
     line's new URL, the first run's replacement of the URL's keyword), and each one it misses
     frees the user's keyword for another line;
   - counting a keyword as the file's because a line names it or names its URL, for the same
     reason;
   - following a keyword of the file's to the URL its bookmark got in Firefox, because a run
     cannot tell that move from the user giving the same word to another bookmark;
   - an error that stops the file, because the conflict lies in the profile, not in the file,
     and the same file is valid on another machine.

6. **A keyword on a `javascript:` line follows the bookmarklets setting.** The mirror sets a
   keyword only for a bookmark it has itself put into Places or matched there, never for a line
   it skipped, because `keywords.insert` needs no bookmark (Research) and Firefox's address bar
   runs a keyword bookmarklet on the current page whatever Vimma's setting says. With
   `bookmarklets = "user"` or `"agent"` the keyword is set, because the user has then let the
   file's bookmarklets reach Places, where one click in the Library already runs them. Rejected:
   refusing every keyword on a `javascript:` line, because a keyword is how a keyboard user runs
   a bookmarklet in Firefox, and the setting already states the user's choice.
7. **No POST data in the file.** A keyword with POST data is not read, written or removed,
   because POST data holds a form's fields, which can include values the user typed into the
   form, and because Sync does not carry it either (Research). The file's keywords are stored
   with empty POST data, which Places allows beside a POST keyword of the same URL.
8. **Keywords and tags are compared as Places stores them.** Keywords are compared trimmed and
   lower-cased and tags as a set without regard to case, so that a difference Places itself makes
   never looks like a change and never rewrites a line (bookmarks-file D5). The writer writes
   `tags` sorted as `getTagsForURI` sorts them, but by the rules of English rather than of the
   machine's language, so that the same tags give the same line on every machine.
9. **The line writer keeps a line's form and verifies the result.** `editBookmarkLines` gains
   one operation, replacing a line's value with a URL string or an inline table, and writes the
   table as `{ url = "…", keyword = "…", tags = ["…"] }` in that key order, on one line, so that
   a change is a one-line diff (bookmarks-file D3). The edited text is parsed again and must
   equal the expected model, keywords and tags included, or nothing is written
   (bookmarks-file D10). Rejected: a multi-line table per bookmark, because it splits one
   bookmark over several lines and gives the path a second spelling.
10. **Tags are removed with the last bookmark of their URL.** When a run removes a bookmark whose
    line owned tags and no other bookmark of that URL is left, the run untags the URL, because
    the tagging service does so only a moment after the run, outside it (Research), and a
    later bookmark of the same URL would otherwise get tags no line names if that cleanup did
    not run.
11. **Bounds.** At most 100 tags per line, 100 characters per tag and 64 per keyword, checked in
    vimma-core before anything reaches Places, so that the file's existing bounds (4 MiB, 20,000
    items) keep bounding the work of a load. Names refuse control, bidirectional and invisible
    characters, as paths do (`docs/security/08-config-toml.md`, F6), so that a keyword or tag
    cannot show as something other than what is typed to match it.
12. **Behind `vimma.feature.bookmarksMeta`.** The feature lands in several pull requests
    (Delivery), so it sits behind a pref that defaults to `false` until the last one, so that
    `main` stays releasable (`CONTRIBUTING.md`, "Unfinished features"). While it is off, a table
    value is the error it is today and no keyword or tag is read or written. (Since changed: the
    last pull request removed the pref and every read of it rather than setting it to `true`,
    because a finished feature has no flag (`CONTRIBUTING.md`, "Unfinished features"); a run no
    longer drops what the base knew of keywords and tags, since nothing turns them off.)
13. **An inline table on the bookmark's own line.** A bookmark with a keyword or tags is written
    `"Guide" = { url = "…", keyword = "g", tags = ["docs"] }`, because bookmarks-file D3 kept a
    table value free for this, and because one line per bookmark keeps a change a one-line diff.
    The cost is a long line for a bookmark with many tags. Rejected: separate `[keywords]` and
    `[tags]` tables keyed by URL, which match Places' per-URL model, because they split one
    bookmark over up to three places, need each URL written twice and take two top-level names
    that `bookmarks.toml` refuses today.
14. **Keywords and tags together.** One spec covers both, because they share the syntax, the
    base's fields and the diff. They differ only in the browser code, where each has its own
    Places API and event and tags leave orphans to clean up (Design decision 10), so a sub-PR
    of the Delivery section may land keywords before tags within its step. Rejected: keywords
    first and tags in a later spec, because that saves little in vimma-core.
15. **An inline-table line owns keyword and tags; a URL-string line does not.** A URL-string
    line leaves what Places holds as it is (Behaviour 4), so that loading a file
    written before this feature changes no keyword or tag and ownership starts line by line. The cost is that a string line
    says nothing about its bookmark's keyword and tags. Rejected: every line owns them and a
    string line means "none", because a load would then remove every keyword and tag whose line
    was not first rewritten as a table, which Vimma cannot do under `write_back = "none"`.
16. **A file that contradicts itself is an error.** One keyword on two URLs, and two inline-table
    lines of one URL that differ in keyword or tags, are errors at the later line (Behaviour 5),
    because Places holds one URL per keyword and one tag set per URL (Research) and cannot hold
    both lines. A keyword that a URL outside the file holds is a warning instead (Design
    decision 5), because that conflict depends on the profile and not on the file. Rejected: the
    last line wins with a warning, and, for tags, the union of the lines' tags, because either
    applies a file whose lines do not say what Places ends up with, and write-back would then
    rewrite the earlier lines to match.
17. **Outside changes follow `write_back`, and the first run under `"all"` adopts what Places
    holds.** Keywords and tags are written back or put back as titles and URLs are (Behaviours 13
    to 15), because that is what each `write_back` value already means for every other field. The
    adoption makes the file the full record without work by the user; its cost is that the first
    run rewrites, in one edit, every line whose bookmark has a keyword or a tag. Rejected: never
    turning a string line into a table, because existing keywords and tags would then reach the
    file only through `:bookmarks export` or by hand; and file to Places only, because `"all"`
    would then put back a change to a keyword while it writes one to a title.
18. **A form rule, a warning and a notice guard keywords; there is no setting.** Behaviour 2
    limits a keyword's form, so that a shared file cannot bind a host name or a URL look-alike
    such as `bank.example`; Behaviour 7 warns about a keyword that an engine alias shadows; and
    Behaviour 8 names the keywords each run sets. That is enough because a keyword cannot take
    over an engine alias (Research) or a Vimma command word, since a keyword is only looked up in
    the text after `:open` or `:tabnew`, and because the address bar shows its target as the
    first result before Enter. Rejected: any keyword Places accepts, because it allows those
    look-alikes; and a `config.toml` setting, `[bookmarks] keywords`, that is `"none"` by
    default, because it adds a setting and leaves a file's keywords without effect until it is
    set.
19. **The export writes inline tables.** `:bookmarks export` writes a table for each bookmark
    with a keyword or tags (Behaviour 18), so that an export moves a profile's keywords and tags
    into a new file and agrees with what write-back writes. Rejected: an export of URL strings
    only, because it would drop them without a trace in the file.
20. **What a private window gave is withheld by its value, not by following its bookmark.** The
    rule to keep is that a value a private window put on a URL is never written, whatever normal
    changes follow, until a line names it or Places has it no more. Places takes such a value to
    other URLs on its own: a keyword follows a bookmark's new URL and can be given to another
    one, and the Library's URL field moves the old URL's tags to the new one
    (`toolkit/components/places/PlacesTransactions.sys.mjs:1281-1313`). Changes that come from
    Sync carry its source and are never counted as private. The base therefore
    records a keyword by its word, which Places holds once, and a tag by URL and name, with the
    name withheld on every URL that gets it meanwhile (Behaviour 16). This holds for any order of
    changes, pauses and runs, because it reads only what Places holds at the run and the record.
    The cost, beside the change of the same interval that Behaviour 16 names, is two cases where
    a normal window's change is kept out of the file until a line names it: a keyword that a private window once gave and a normal window gives again, and a
    tag whose name is withheld on another URL at that time. Rejected:
    - following the bookmarks of the URL (by the base's entries, or by a list of their guids in
      the record), because a bookmark without a base entry (outside the tables, made in a private
      window, or in a paused table) or one that reaches the URL and leaves it between two runs
      carries the value where the record does not look;
    - a list of URL changes from the mirror, because one missed event then writes the value;
    - putting a private window's addition back on an inline-table line, because a run that asks,
      or fails after the merge, would leave the value in Places with nothing recorded, and the
      next run would write it as a normal change.
21. **The private marks are kept in the profile until a run applies its plan.** The mirror marks
    each bookmark that a keyword or tag event from a private window names, and writes the marks
    to `<profile>/vimma-bookmarks-private.json` at once, because the run that records them comes
    a burst after the last event (bookmarks-file D15), and a quit, a crash or a paused file in
    between would otherwise leave the private value in Places with nothing marked: a later run
    would take it for a normal change. The file holds bookmark guids only, no keyword or tag, and
    goes once no mark is left. Rejected: running the waiting burst before quit, because a run
    writes the file and Places while Firefox shuts down, and a crash skips it anyway. The same
    file keeps, with the feature on or off, the bookmarks a private window made or changed
    (bookmarks-file Behaviour 12) until a run has handled them, for the same reason: pending
    put-backs survive a restart. A change is marked with its window when it happens, also
    while the file is paused, before the first run, in a paused table and under every
    `write_back` value, because the run that reads the mark may come after the pause ends or
    the value changes. A run works on a snapshot of the marks, taken when it starts, and
    writes neither the file nor the base once the mirror has stopped (a quit, or
    `:bookmarks forget`), so that what it writes follows from the marks it read; marks no run
    has handled stay in the profile for the next start, and those of a paused table stay
    until its pause ends.

22. **Write-back leaves Behaviour 6 as it is.** Under `write_back = "all"` the merge writes
    Places' change to a line's keyword only where Places held the line's own, or the line
    names none; a keyword of the user's that stands in place of the one the line names is left
    out of the line, removed or replaced, because Behaviour 6 promises that removing it in
    Firefox sets the line's keyword, under every `write_back` value. A keyword or tag Places gives
    the URL of a line the file removed is no change that keeps the line, unlike a new title or
    URL, because a run cannot tell a keyword given since the last run from one given while it
    applied the removal, and Behaviour 6 holds the bookmark of the latter without a line. The
    cost is that such a keyword reaches the file only when a line names the URL again, and that
    a tag given meanwhile goes with the bookmark. Rejected: the merge rule of Delivery step 1, under which
    Places' change won over the file's removal, because the run that applies the removal would
    then write back the line it was removing.
23. **The first run's adoption leaves out bookmarks with a private mark.** The keywords and tags
    a table's first run writes to its URL-string lines are read as every run reads them
    (Behaviour 16), so the line of a bookmark that a private window gave a keyword or tag, or
    changed, since the last run stays a URL string, and a value the base withholds is never
    written. This holds for what a private window did once a run with the feature on has
    started, because the marks are made from then: a keyword or tag a private window gave
    before that (before the feature was turned on, or between turning it on and the next run)
    carries no mark, cannot be told from the user's own, and is adopted; the guide
    says so (Delivery step 4). Rejected: adopting nothing a private window could have given (no
    keyword or tag of a URL ever opened in one), because Places does not record which window gave a value, so
    that rule would keep out every keyword and tag; and no adoption at all, which Design
    decision 17 rejects. (Since changed: with the pref removed, the marks are made from the
    first start of a version that has the feature, whose mirror follows keyword and tag events
    before its first run; what a private window gave in an earlier version carries no mark.)
24. **A bookmark a keyword holds keeps its private mark until a run puts it back.** A run drops
    the marks it has handled (Design decision 21), but a bookmark whose line or removal a
    keyword holds (Behaviour 6) keeps in Places the title or URL a private window gave it, so
    the run that holds it keeps its mark (bookmarks-file Behaviour 12) too, as it keeps the
    folders above a bookmark held without a line. Every later merge then treats it as the
    private window's, `:bookmarks forget` lists it and `:bookmarks export` leaves it out,
    because without the mark the next merge under `write_back = "all"`, the takeover after a
    forget, or an export would read the held value as a normal change and write it to the
    file. The base entry of a held line's bookmark records where Places has it (`inPlaces`,
    marked `held`), as that of a bookmark held without a line does, so that a forget lists it and an export leaves
    it out while it is marked and Places still has it there, whatever the change was. Such an
    entry's URL is where Places has it; an entry whose URL is not, which a merge stores for a
    run that stops before it puts the line back, is still the file's line, and an export
    writes it as that line, also where only its name or folder in Places differs, because only
    an entry marked `held` can have a URL that is no line's. The mark
    goes with the run that puts the bookmark back, or with a normal window's change of it, and
    a kept mark is no new change for the notice that a private window's change is not written.
    A takeover (after a forget or a lost base) that gives a line a new bookmark and keeps the
    old one, because its URL holds a keyword that is not the file's, enters the kept one in the
    base with `inPlaces` under the name the merge gives it beside the line (`name (2)`,
    Behaviour 15), because a held bookmark the base does not know reads to the next merge under
    `write_back = "all"` as made in Firefox: it would write it as a line `name (2)` with its
    URL's keyword, and the user's line would then get that keyword too. Rejected: leaving it
    out of the base as before, for that reason.
    The costs, while the bookmark is held: a change Sync makes to it is put back rather than
    written, a keyword or tag a normal window gives its URL is withheld as a private window's
    is, a held line's bookmark gets a second one for its line after a forget (which a held
    line's takeover makes either way), and a mark from a private window's sort alone is kept as
    any other. Rejected: listing the held bookmark as local at the run that holds it, because a
    listed item is no line's bookmark and the held line would then get a second one at once;
    and a separate mark for held items that only forget, export and the merge read, because it
    is a second record of private changes to keep in step with the first for a case that ends
    when the keyword goes.

## Security and privacy

`docs/security/08-config-toml.md` F6 to F8 cover the bookmarks file: it may come from someone
else's repository, and it drives writes to Places. This feature widens what such a file can do
in two ways, and every pull request of it gets a review by a session that did not write it.

- **A keyword captures typed words.** Until now a pulled or shared file could add bookmarks,
  which the user sees and has to pick. A keyword acts without being picked: it becomes the
  address bar's first result and `:open`'s target for its word, ahead of autofill, history and
  the default search (Research). A hostile file could give `mail` or `bank.example` to a page of
  its own, or give `g` a URL with `%s` and so receive every query typed after `g`. What limits
  this:
  - A keyword never outranks a search-engine alias (Research), so `@gh` and an engine's own
    keyword cannot be captured; Behaviour 7 says when a keyword is dead for that reason.
  - Behaviour 2 refuses a keyword that holds `.`, `/`, `:`, `?` or `#` or starts with `@`, so a
    keyword cannot be a host name, a URL or an alias look-alike (Design decision 18).
  - Behaviour 6 keeps a file from taking a keyword the user set outside it, by any sequence of
    edits: a run removes, replaces or moves only a keyword the base records as set by the file
    and that Places still holds for that URL, and no bookmark operation takes another keyword
    along (Design decision 5).
  - Behaviour 8 names every keyword a run sets or changes and the host it leads to, and the
    address bar shows the keyword's target as its first result before Enter. `:open` shows no
    preview.
  - A keyword's URL passes the same checks as every URL in the file: `http`, `https`, `file`,
    `about`, and `javascript:` behind the gate (F6).

  Accepted risk, stated in the guide: a file from someone else can still bind a plain word that
  the user would otherwise have searched for. Design decision 18 gives the reasons for having no
  setting that keeps a file's keywords out.

- **A keyword bookmarklet.** A `javascript:` URL with a keyword runs on the current page when
  its word is typed in Firefox's address bar, with the typed text placed into the script
  (Research). The file can add one only while `[bookmarks] bookmarklets` is `"user"` or
  `"agent"`, and the setting is read only from `config.toml` (bookmarks-file D12, D13; Design
  decision 6). With `"none"`, the default, the mirror sets no keyword for a `javascript:` line
  and leaves alone any the user made. Vimma's `:open` refuses a keyword bookmarklet at every
  setting. The agent's `vimma_bookmarklet` runs a bookmarklet by its title and is asked every
  time (`docs/security/12-agents-mcp.md`, M63); a keyword gives it nothing new, and no
  control-socket or MCP command reads or sets keywords or tags.
- **Per-URL effects outside the mirrored folders.** Keywords and tags belong to URLs, so an
  inline-table line changes what a bookmark of the same URL shows in the Menu or in another
  workspace's folder (Behaviour 10). The file cannot change another URL's keyword (Behaviour 6)
  or reach a URL it does not itself bookmark.
- **What write-back adds to the file.** Under `"all"`, keywords and tags from the Library, an
  import and Sync are written to a file that may be committed (Behaviours 13 and 15). Tag names
  are the user's own words and may be private; the guide's warning about what the file holds
  gains a sentence on them. POST data never reaches the file (Design decision 7), and nothing
  from a private window does (Behaviour 16).
- **Parsing.** The table's keys are read from a fixed list, values are kept in `Map`s and `Set`s
  and never used as object members, and the bounds of Design decision 11 apply before any
  Places call. The line writer's result is verified as before (Design decision 9).
- `docs/security/08-config-toml.md` gains, with the implementation: the keyword and tag checks;
  that a load never moves a keyword from a URL outside the file; the `javascript:` rule; that
  POST data is never read or written; and the notice a load gives, each with its test.

## Tests

Written first and seen to fail.

### Vitest (`packages/vimma-core/test/`)

- `bookmarks-file.test.ts`:
  - `an inline table with url, keyword and tags is read; a string line is read as before`
  - `refuses an unknown table key, a missing url, a table on a folder key and a nested table`
  - `keywords are trimmed and lower-cased; an empty one and one with a space are refused`
  - `refuses a keyword with a dot, slash, colon or a leading @, and one over 64 characters`
  - `refuses a tag with a comma, over 100 characters, a hidden character or twice on a line`
  - `tags compare as a set without regard to case and order`
  - `refuses one keyword on two lines with different URLs, also across tables`
  - `refuses two table lines of one URL that differ in keyword or tags; equal ones are valid`
  - `a javascript: line's keyword and tags are skipped below bookmarklets = "user"`
  - `with the feature off, a table value is the error it is today`
  - `diff: a table line sets and removes keyword and tags; a string line leaves them`
  - `diff: an outside keyword or tag change is not a removal on the file side (three-way)`
  - `diff: a base without keywords and tags removes none and adopts under write_back all`
  - `diff: a keyword held by a URL outside the file is not set and is reported at its line`
  - `diff: a keyword with POST data is never in the operations`
  - `diff: the last bookmark of a URL takes its owned tags with it`
- `bookmarks-edit.test.ts`:
  - `a rename, a move and a URL change keep a table line's keyword and tags`
  - `a string line becomes a table and back, every other byte kept`
  - `tags are written sorted; an edit whose result does not parse to the model is refused`
- `bookmarks-merge.test.ts`:
  - `an outside keyword and tag change is written; the file wins when both changed`
  - `a keyword or tag the file refuses stays in Places and is never written`
- `bookmarks-export.test.ts`:
  - `export writes a table for a bookmark with a keyword or tags, a string for the rest`
- `bookmarks-export-private.test.ts`:
  - `export: a marked bookmark whose base entry says where Places holds it is left out`
  - `export: a marked bookmark a stopped merge left with its line's URL keeps that line`
- `bookmarks-meta.test.ts`: which side a keyword or tag belongs to over several runs, and what a
  private window gave (Behaviour 16), with one test for each way Places moves such a value.
- `bookmarks-keywords.test.ts`: whose a keyword is (Behaviour 6): each sequence of edits by which
  a file once took a keyword given in Firefox, the record of the file's keywords and a record
  that Places does not bear out, the lines and bookmarks held for a keyword at a line's new URL
  or removal, a keyword given, moved or removed in Firefox while a run applies, and the file's
  keyword beside one of the user's; a held bookmark that keeps its private mark until it is
  resolved, through a later merge and through `:bookmarks forget` (Design decision 24); a line
  that keeps its keyword when a private window's new URL for another bookmark of its URL takes
  the keyword along (Behaviour 16); a normal window's keyword in place of a line's stand-in,
  which is not written (Design decision 22); and a line held at its old URL while a paused
  table's keyword is there.
- `bookmarks-failed-apply.test.ts`: the base of a run that stopped (Design decision 5): a line
  renamed or moved in the file is not changed back by the next merge, nor is a keyword or tag
  the file gave, changed or removed; a change that was being put back stays out of the file,
  and a removal held at the write stays the file's removal under `"all"`; a line keeps the
  keyword the file gives it, or a tag it removes, when a write fails, and the keyword of its
  new URL, or one a run takes off its URL while another line leaves it, when Firefox quits or a
  write fails, and keeps its form, or stays a URL string beside another line of its URL, when
  Firefox quits after the keyword's removal; and a run that does not stop plans from the
  file's lines: a line renamed while another line leaves its URL is renamed in place, and the
  stored base keeps `inPlaces`.
  `test/fuzz/bookmarks-merge.fuzz.test.ts` checks the same of every merge: the base names each
  line as the file has it, and the plan is the same with and without `inPlaces`.
- `bookmarks-held.test.ts`: a bookmark whose removal a keyword holds (Design decision 5): the
  plan ends when a workspace's folder is inside a folder the run removes; a change to the
  held bookmark that is to be put back adds no line, in that run or a later one; the warning
  names it as the file did; a removed line stays removed when the folder above it is renamed
  in Firefox; it gets no line in another table whose folder it is in; and a change made to it
  in Firefox after that is written as one. Also: a
  keyword given in Firefox while the feature was off is not the file's, a damaged `inPlaces`
  drops that field alone, and the base's `local` list is kept for a paused table and for a
  base without tables.
- `test/fuzz/bookmarks-keywords.fuzz.test.ts`: a model of the file, Places and the mirror over
  random sequences of file edits (lines and tables added and removed, lines renamed, both forms
  of a line, new URLs, keywords and tags), changes in Firefox (keywords, URLs, names, folders,
  bookmarks added and removed), `:bookmarks forget`, a lost base, restarts,
  pauses and `write_back` values, with keywords of pages that have no bookmark, with a run that
  asks before it removes and gets a yes or a no, and with a
  keyword given or removed in Firefox, a bookmark write that fails, a keyword or tag write
  that fails, or Firefox quitting, in the middle
  of a run: after it read Places, between two of its writes, or after them
  (`bookmarks-keywords-model.ts`). The model applies a plan as the mirror does, on a Places
  that deletes keywords with a removal as Firefox does and fails that removal where Firefox
  would, and under `"all"` runs the merge this step ships. A keyword set outside the file leads
  where the user put it after every run, with its POST data, and one the user removed is gone;
  no bookmark outside the mirrored folders is added, changed or removed; every line has its
  bookmark, at the line's URL or held at a URL with a keyword that is not the file's; the merge
  drops or rewrites no line while no bookmark changed in Firefox, and adds none while none came
  into a mirrored folder there; a line's keyword that is free
  is set; no keyword of the file's is left at a URL that no line names; and the closing compare
  of a run that nothing raced writes no keyword. Two more sequences add a title, URL or
  folder change that is to be put back, made to any mirrored bookmark and to those held
  without a line, with pauses in between and a quit in a run, and workspace folders dragged
  into another table's folder or into a folder without a line: no text such a change brought
  is in the file after any run, and every plan ends within a fixed number of reads of Places.
- `test/fuzz/bookmarks-private.fuzz.test.ts`: a model of the file, Places and the mirror over
  random sequences of private and normal changes, pauses and `write_back` values
  (`bookmarks-private-model.ts`): no write of the file names a value a private window gave, and
  a normal window's new value is written.
- `test/fuzz/bookmarks-file.fuzz.test.ts` extends its two properties to table values:
  `parse never throws and an accepted file holds only valid lines`, and
  `editBookmarkLines on any parsed file either refuses or yields the expected model`.

### Mochitests (`tests/browser/browser_vimma_bookmarks_file_meta.ts`)

- `a_table_line_sets_the_keyword_and_tags_in_places`
- `removing_keyword_and_tags_from_a_table_line_removes_them`
- `a_string_line_leaves_a_library_keyword_and_tags_alone`
- `a_keyword_typed_after_open_opens_the_bookmark` (`:open g`, and `:open mdn fetch` with `%s`)
- `a_keyword_of_a_bookmark_outside_the_file_is_not_taken`
- `a_keyword_set_in_firefox_stays_through_edits_of_the_file`
- `a_line_naming_another_keyword_does_not_replace_one_set_in_firefox`
- `a_line_whose_new_url_would_move_a_keyword_set_in_firefox_is_held`
- `a_removed_line_whose_bookmark_holds_a_keyword_set_in_firefox_is_held`
- `a_rename_whose_write_fails_is_not_renamed_back_in_the_file`
- `a_keyword_whose_event_comes_after_a_run_read_it_is_withheld`, under `"all"` and `"vimma"`
- `a_synced_keyword_read_with_a_private_window_in_front_is_written_later`
- `a_keyword_whose_event_comes_late_without_a_private_window_is_written`
- `a_change_being_put_back_stays_out_of_the_file_when_the_write_fails`
- `a_private_window_change_made_before_a_restart_is_not_written`
  (`browser_vimma_bookmarks_file_outside.ts`), and there too:
  `a_held_bookmark_is_named_as_the_file_did_and_gets_no_line_later`,
  `a_removed_line_stays_removed_when_its_held_bookmarks_folder_is_renamed`,
  `a_workspace_folder_dragged_into_another_tables_folder_ends_the_run`
- `a_removal_held_at_the_write_is_still_the_files_under_all`
- `a_removal_is_checked_against_the_keywords_firefox_will_find`
- `a_run_never_makes_firefox_delete_a_keyword_of_a_url_without_a_bookmark`
- the tests in `browser_vimma_bookmark_keywords_kept.ts`, one for each of Vimma's removals
- `a_keyword_given_after_the_plan_read_places_holds_the_line`
- `a_keyword_of_the_files_removed_in_firefox_is_put_back`
- `a_keyword_removed_in_firefox_from_a_url_outside_the_file_frees_it`
- `forget_makes_the_files_keywords_the_users`
- `a_keyword_equal_to_an_engine_alias_is_reported`
- `a_load_that_sets_keywords_names_them_in_the_status_bar`
- `a_javascript_line_gets_no_keyword_while_bookmarklets_is_none`
- `a_library_keyword_and_tag_change_is_written_under_all_and_put_back_under_vimma`
- `the_first_run_adopts_existing_keywords_and_tags_and_removes_none`, with a bookmark with a
  private mark whose line stays a URL string
- `a_private_keyword_stays_out_when_a_normal_tag_of_its_url_is_written`
- `a_post_data_keyword_is_left_alone`
- `a_private_window_tag_change_is_not_written`
- `a_held_bookmark_keeps_its_private_mark_until_a_run_puts_it_back`
- `forget_lists_a_bookmark_held_at_a_url_a_private_window_gave`
- `export_writes_tables_for_bookmarks_with_keywords_or_tags`
- `keywords_and_tags_are_read_with_no_pref_set` (Delivery step 4, which removed the pref and
  with it `with_the_feature_off_a_table_value_is_an_error`,
  `a_removal_with_keywords_off_keeps_the_keyword_elsewhere` and
  `the_base_forgets_the_files_keywords_while_they_are_off`)

### e2e

No e2e scenario: the feature has no surface of its own beyond status bar notices, which the
mochitests read.

## Docs and changelog

- `docs/guide.md`: the bookmarks file's section gains the inline-table form, the ownership rule,
  the per-URL note, the keyword rules and the warning about keywords in a file from someone
  else; "What the file keeps out" drops tags and keywords; "Features at a glance" names them.
- `docs/security/08-config-toml.md`: F6 to F8 as the Security section lists.
- `bookmarks-file.md` (implemented, frozen) gets `(Since changed: …)` notes at Behaviour 4, at
  Behaviour 16 and at D16, pointing here.
- Changelog, from the commit subject of the last sub-PR:
  `feat(bookmarks): bookmarks.toml holds keywords and tags`.

## Delivery

Each sub-PR is mergeable alone, with its tests, behind `vimma.feature.bookmarksMeta`. All four
are built.

1. **Core.** The inline-table value, its checks, the model's fields, the three-way diff with the
   base upgrade, the line writer's operation and the export, all in vimma-core with their vitest
   and fuzz tests. The pref is added, default `false`.
2. **Mirror.** `BookmarksFile.sys.mts` sets and removes keywords and tags from the file, with
   the keyword conflict check, the `javascript:` rule, the notices and the base's new fields,
   among them the list of the keywords the file set (Design decision 5).
   File to Places only; outside changes to an inline-table line are put back. For Behaviour 16
   the mirror stores `withheld` from every base a plan or a merge returns, passes the stored
   base with its `local` list to the merge, and names in `putBackGuids` every bookmark of a URL
   whose keyword or tags a private window changed, in or outside the mirrored folders, until a
   run has applied its plan (Design decision 21). Under `write_back = "all"` the merge is told
   to put an outside change of keywords and tags back (`putBackMeta`) until step 3 writes it, and
   new lines it writes are URL strings.
3. **Write-back and export.** The two new events, writing outside changes, the first-run
   adoption, `:bookmarks export`. Built: the merge writes outside changes under `"all"`
   (`putBackMeta` is no longer passed), the first run writes `adoptMeta` after its apply and a
   takeover's lines carry their keywords and tags, a closing compare that finds `outsideMeta`
   runs the merge again, and the export reads Places' keywords and tags (Design decisions 22
   and 23).
4. **Docs and the flag.** The guide, the security page, the notes in `bookmarks-file.md`; the
   pref and its reads are removed, and this spec becomes `implemented`. The guide says that a
   keyword or tag a private window gave before the feature was on can be adopted (Design
   decision 23).

## Open questions

None.
