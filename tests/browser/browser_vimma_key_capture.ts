/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m0-key-capture.md

/* global focusContent, recordPageKeys, waitForPageKey -- from head.js */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

registerCleanupFunction(() => {
  // ctrl+b still reaches Firefox in this spec and toggles the bookmarks sidebar.
  SidebarController.hide();
});

function clearChords() {
  VimmaHost._lastChords.length = 0;
}

add_task(async function records_ctrl_b_in_about_preferences() {
  await BrowserTestUtils.withNewTab("about:preferences", async (browser) => {
    await SimpleTest.promiseFocus(browser.contentWindow);
    Assert.equal(
      Services.focus.focusedWindow,
      browser.contentWindow,
      "focus is inside about:preferences",
    );
    clearChords();
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    Assert.deepEqual(VimmaHost._lastChords, ["ctrl+b"], "host recorded ctrl+b");
  });
});

// z, not the spec's j: since M1, j scrolls in normal mode; unbound keys still reach the page.
add_task(async function records_an_unbound_key_in_content_and_page_still_receives_it() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    clearChords();
    EventUtils.synthesizeKey("z");
    Assert.ok(await waitForPageKey(browser, ["z"]), "page received z, not default-prevented");
    Assert.deepEqual(VimmaHost._lastChords, ["z"], "host recorded z");
  });
});

add_task(async function records_ctrl_b_in_url_bar() {
  gURLBar.focus();
  Assert.ok(gURLBar.focused, "URL bar is focused");
  clearChords();
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  Assert.deepEqual(VimmaHost._lastChords, ["ctrl+b"], "host recorded ctrl+b");
  // ctrl+b is the prefix and waits for its next key: Esc cancels it, so that no key of the next
  // test file completes it.
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.deepEqual(VimmaHost._state(window)?.dispatcher.pending(), [], "nothing waits");
});
