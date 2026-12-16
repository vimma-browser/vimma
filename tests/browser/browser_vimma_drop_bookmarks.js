/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/drop.md, delivery 2 (Behaviour 9, 10; decisions 15, 21). `:drop <title>` takes
// the URL of the one bookmark with that exact title: a tab on its host and path is gone to, its
// query and fragment aside, and a miss opens the whole URL. A title several bookmarks share opens
// the bookmark picker, a part of a title is an error, and a bookmarklet is refused, never run.

"use strict";

/* global waitUntil, shownNoticeText -- from head.js */
/* global DropTest -- from head_vimma_drop.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_drop.js", this);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const {
  def,
  ww,
  noticeTextShownOrHidden,
  clearNotice,
  openAt,
  runIn,
  nextTab,
  countOpens,
  loadedUrl,
} = DropTest;
const { toolbarGuid, unfiledGuid } = PlacesUtils.bookmarks;

const PICKER = "vimma-bookmark-picker";
const BOOKMARKLET = "drop: a bookmarklet has no tab: :bookmarkopen runs it";
const RAN = "javascript:void(document.title='ran')";

const picker = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(PICKER));
const pickerOpen = () => !!picker()?.open;
const pickerRows = () => [
  .../** @type {NodeListOf<HTMLElement> | never[]} */ (
    picker()?.querySelectorAll(".vimma-picker-row") ?? []
  ),
];
const rowTitle = (/** @type {Element | null | undefined} */ row) =>
  row?.querySelector(".vimma-picker-title")?.textContent ?? "";
const pickerQuery = () => picker()?.querySelector(".vimma-picker-query")?.textContent ?? "";
const selectedRow = () => picker()?.querySelector(".vimma-picker-row[aria-selected=true]");

/** A page loaded in a new tab of main, not selected. @param {string} url */
const inMain = (url) => openAt(url, { userContextId: def("main").userContextId });

/** The tab each task types in: a page no bookmark names, selected in main. */
async function start() {
  ww().switchTo({ id: def("main").id });
  const tab = await inMain("https://example.org/?start");
  gBrowser.selectedTab = tab;
  clearNotice();
  return tab;
}

function tidy() {
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
}

/**
 * `:line` says `text`, opens nothing and stays on `tab`.
 * @param {string} line @param {MozTabbrowserTab} tab @param {string} text
 */
async function saysAndOpensNothing(line, tab, text) {
  clearNotice();
  const opens = countOpens();
  await runIn(line, tab);
  await waitUntil(() => shownNoticeText() === text, `"${line}" says ${text}`);
  opens.stop();
  Assert.equal(opens.count, 0, `"${line}" opens nothing`);
  Assert.equal(gBrowser.selectedTab, tab, "and stays on the tab");
  Assert.ok(!pickerOpen(), "no picker opens");
}

add_task(async function setup() {
  await ww().ready;
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.bookmarks.insertTree({
    guid: toolbarGuid,
    children: [
      { title: "Shop", url: "https://example.com/shop/?view=cart" },
      { title: "Team pages", url: "https://example.com/team/#members" },
      { title: "Mail", url: "https://example.com/mail/u/0/#inbox" },
      { title: "Twin", url: "https://example.com/twin-a" },
      { title: "Dark", url: RAN },
      { title: "Both", url: RAN },
    ],
  });
  await PlacesUtils.bookmarks.insertTree({
    guid: unfiledGuid,
    children: [
      { title: "twin", url: "https://example.org/twin-b" },
      { title: "both", url: "https://example.com/both" },
    ],
  });
  // `:bookmarkopen` would run these bookmarklets; `:drop` must still refuse them.
  VimmaHost.configure({ bookmarklets: "user" });
  registerCleanupFunction(async () => {
    VimmaHost.configure({ bookmarklets: "none" });
    if (pickerOpen()) EventUtils.synthesizeKey("KEY_Escape");
    tidy();
    await PlacesUtils.bookmarks.eraseEverything();
    await PlacesUtils.history.clear();
  });
});

add_task(async function drop_by_bookmark_title_goes_to_its_tab_or_opens_it() {
  const here = await start();
  const shop = await inMain("https://example.com/shop/item?id=7");
  const count = gBrowser.tabs.length;
  await runIn("drop shop", here);
  await waitUntil(
    () => gBrowser.selectedTab === shop,
    "the tab on the bookmark's site is selected",
  );
  Assert.equal(gBrowser.tabs.length, count, "no tab opens");
  Assert.equal(shop.linkedBrowser.currentURI.spec, "https://example.com/shop/item?id=7", "as is");
  Assert.equal(noticeTextShownOrHidden(), "", "nothing is said");

  // A miss opens the bookmark's whole URL, query included.
  BrowserTestUtils.removeTab(shop);
  const opened = nextTab();
  await runIn("drop Shop", here);
  const tab = await opened;
  Assert.equal(gBrowser.selectedTab, tab, "the new tab is in front");
  Assert.equal(await loadedUrl(tab), "https://example.com/shop/?view=cart", "the whole URL");

  // A title with a space is quoted, as in a binding.
  const team = await inMain("https://example.com/team/");
  await runIn("drop 'Team pages'", here);
  await waitUntil(() => gBrowser.selectedTab === team, "a quoted title goes to its tab");
  tidy();
});

add_task(async function drop_by_bookmark_title_ignores_the_query_and_fragment() {
  const here = await start();
  const mail = await inMain("https://example.com/mail/u/0/?compose=1#label/work");
  await inMain("https://example.com/mail/u/1/#inbox");
  const opens = countOpens();
  await runIn("drop mail", here);
  await waitUntil(() => gBrowser.selectedTab === mail, "the mail tab on another view is selected");
  opens.stop();
  Assert.equal(opens.count, 0, "no second mail tab opens");
  tidy();
});

add_task(async function drop_with_a_shared_title_opens_the_bookmark_picker() {
  const here = await start();
  const a = await inMain("https://example.com/twin-a?x");
  const b = await inMain("https://example.org/twin-b#y");
  gBrowser.selectedTab = here;
  await runIn("drop TWIN", here);
  await waitUntil(pickerOpen, "the bookmark picker opens");
  Assert.equal(pickerQuery(), "/TWIN", "with the title as its query");
  Assert.equal(pickerRows().length, 2, "both bookmarks titled twin");
  // "twin" (lower case) is the example.org bookmark, "Twin" the example.com one.
  const want = rowTitle(selectedRow()) === "twin" ? b : a;
  const opens = countOpens();
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !pickerOpen(), "Enter closes the picker");
  await waitUntil(() => gBrowser.selectedTab === want, "and drops to the chosen bookmark's tab");
  opens.stop();
  Assert.equal(opens.count, 0, "nothing opens");

  // A part of a title is an error, not a picker.
  await saysAndOpensNothing("drop Twi", here, `drop: "Twi" is not a URL or a bookmark's title`);
  await saysAndOpensNothing(
    "drop Team pages",
    here,
    `drop: "pages" is not a URL or a bookmark's title`,
  );
  tidy();
});

// bookmark-open decision 6: the row is read again on Enter, and one that changed is refused.
add_task(async function drop_refuses_a_picked_bookmark_that_changed() {
  const here = await start();
  await runIn("drop twin", here);
  await waitUntil(pickerOpen, "the picker opens");
  const bm = /** @type {{ guid: string }} */ (
    await PlacesUtils.bookmarks.fetch({ url: "https://example.com/twin-a" })
  );
  await PlacesUtils.bookmarks.update({ guid: bm.guid, url: "https://example.com/twin-c" });
  const other = /** @type {{ guid: string }} */ (
    await PlacesUtils.bookmarks.fetch({ url: "https://example.org/twin-b" })
  );
  await PlacesUtils.bookmarks.update({ guid: other.guid, url: "https://example.org/twin-d" });
  clearNotice();
  const opens = countOpens();
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    () => shownNoticeText() === "bookmark: it changed since it was listed: pick it again",
    "Enter on a changed bookmark is refused",
  );
  opens.stop();
  Assert.equal(opens.count, 0, "nothing opens");
  Assert.equal(gBrowser.selectedTab, here, "the tab stays");
  await PlacesUtils.bookmarks.update({ guid: bm.guid, url: "https://example.com/twin-a" });
  await PlacesUtils.bookmarks.update({ guid: other.guid, url: "https://example.org/twin-b" });
  tidy();
});

// The picker `:drop` used opens bookmarks again for `:bookmarkopen`: Enter loads the row here.
add_task(async function bookmarkopen_after_drop_still_opens_in_this_tab() {
  const here = await start();
  await inMain("https://example.com/twin-a?x");
  gBrowser.selectedTab = here;
  await runIn("drop twin", here);
  await waitUntil(pickerOpen, "the drop picker opens");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !pickerOpen(), "Esc closes it");
  await runIn("bookmarkopen twin", here);
  await waitUntil(pickerOpen, "the bookmarkopen picker opens");
  const url =
    rowTitle(selectedRow()) === "twin"
      ? "https://example.org/twin-b"
      : "https://example.com/twin-a";
  const loaded = BrowserTestUtils.browserLoaded(here.linkedBrowser, false, url);
  EventUtils.synthesizeKey("KEY_Enter");
  await loaded;
  Assert.equal(gBrowser.selectedTab, here, "the row opened in this tab, not dropped to another");
  tidy();
});

add_task(async function drop_refuses_a_bookmarklet() {
  const here = await start();
  await saysAndOpensNothing("drop dark", here, BOOKMARKLET);
  Assert.notEqual(
    await SpecialPowers.spawn(here.linkedBrowser, [], () => content.document.title),
    "ran",
    "the bookmarklet did not run",
  );

  // From the picker too: Enter on the bookmarklet's row refuses it.
  await runIn("drop both", here);
  await waitUntil(pickerOpen, "the picker opens");
  const rows = pickerRows();
  const at = rows.findIndex((r) => (r.textContent ?? "").includes("bookmarklet"));
  Assert.ok(at >= 0, "the bookmarklet is listed");
  for (let i = rows.indexOf(/** @type {HTMLElement} */ (selectedRow())); i < at; i++) {
    EventUtils.synthesizeKey("j", { ctrlKey: true });
  }
  await waitUntil(() => selectedRow() === rows[at], "the bookmarklet's row is selected");
  clearNotice();
  const opens = countOpens();
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => shownNoticeText() === BOOKMARKLET, "Enter on it is refused");
  opens.stop();
  Assert.equal(opens.count, 0, "nothing opens");
  Assert.equal(gBrowser.selectedTab, here, "the tab stays");
  Assert.notEqual(
    await SpecialPowers.spawn(here.linkedBrowser, [], () => content.document.title),
    "ran",
    "the bookmarklet did not run",
  );
  tidy();
});
