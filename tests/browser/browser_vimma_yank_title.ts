/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2842: yank_title copies the page's title and yank_markdown a Markdown link to the page,
// `[title](url)`, each with a notice, as yank_url (`yy`) copies its URL. Neither has a default
// key; the page never sees the key, and a private window's page is copied as yy copies it there.

"use strict";

/* global focusContent, recordPageKeys, pageKeys, waitForNotice, vimmaStateOf -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);

const mac = { mac: Services.appinfo.OS === "Darwin" };

/** A page served over https (a data: page has no actor) with `html` as its document. */
const page = (html: string) =>
  `https://example.com/document-builder.sjs?html=${encodeURIComponent(html)}`;

registerCleanupFunction(() => {
  VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
});

add_setup(() => {
  VimmaHost.configure({
    keymap: compileKeymap({ keys: { yank_title: ["F8"], yank_markdown: ["F9"] } }, mac),
  });
});

/** A foreground tab on `url` in `win`, focused, recording its page's keys. */
async function openPage(url: string, win: BrowserWindow = window) {
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, url);
  await recordPageKeys(tab.linkedBrowser);
  // focusContent checks this window's focus; another window's page is focused by hand.
  if (win === window) await focusContent(tab.linkedBrowser);
  else await SimpleTest.promiseFocus(tab.linkedBrowser);
  // The notice is the window's: a task's check must not pass on the one before's.
  vimmaStateOf(win).notice.hide();
  return tab;
}

/** Puts `text` on the clipboard and waits until it is there. */
async function copy(text: string) {
  await SimpleTest.promiseClipboardChange(text, () => SpecialPowers.clipboardCopyString(text));
}

/** Presses `key` in `win` and waits until the clipboard holds `expected`. */
async function yanks(key: string, expected: string, win: BrowserWindow = window) {
  await SimpleTest.promiseClipboardChange(expected, () => EventUtils.synthesizeKey(key, {}, win));
}

add_task(async function yank_title_copies_the_title() {
  const tab = await openPage(page("<title>  A [page]   title </title><p>x"));
  await copy("before");
  await yanks("KEY_F8", "A [page] title");
  await waitForNotice("yanked A [page] title");
  Assert.deepEqual(await pageKeys(tab.linkedBrowser), [], "the page never saw the key");
  Assert.equal(VimmaHost._browserMode(tab.linkedBrowser), "normal", "still in normal mode");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function yank_markdown_copies_an_escaped_link() {
  const url = page("<title>Vim (text editor) [wiki]</title><p>x");
  const tab = await openPage(url);
  await copy("before");
  const link = `[Vim (text editor) \\[wiki\\]](${url.replace(/\(/g, "%28").replace(/\)/g, "%29")})`;
  await yanks("KEY_F9", link);
  await waitForNotice(`yanked ${link}`);
  Assert.deepEqual(await pageKeys(tab.linkedBrowser), [], "the page never saw the key");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_page_without_a_title() {
  const url = page("<p>no title");
  const tab = await openPage(url);
  await copy("before");
  await yanks("KEY_F9", `[${url}](${url})`);
  vimmaStateOf(window).notice.hide();
  EventUtils.synthesizeKey("KEY_F8");
  await waitForNotice("the page has no title");
  Assert.equal(
    SpecialPowers.getClipboardData("text/plain"),
    `[${url}](${url})`,
    "yank_title leaves the clipboard as it was",
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_private_window_page_is_copied_as_yy_copies_it() {
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const url = page("<title>Private page</title><p>x");
    const tab = await openPage(url, win);
    Assert.equal(win.document.activeElement, tab.linkedBrowser, "the private page has focus");
    await copy("before");
    await yanks("KEY_F8", "Private page", win);
    await yanks("KEY_F9", `[Private page](${url})`, win);
    Assert.deepEqual(await pageKeys(tab.linkedBrowser), [], "the page never saw the keys");
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});
