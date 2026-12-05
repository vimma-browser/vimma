/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #1862: while a menu is open, every key is the menu's, as in Firefox. A context menu
// leaves focus on the page, so normal mode's bindings (t opens a new tab, p the clipboard's
// URL) used to take the menu items' access keys.

/* global focusContent -- from head.js */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const LINK = "https://example.com/linked";
const PAGE =
  getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com") +
  "file_vimma_context_menu_keys.html";

/** @param {XULBrowserElement} browser */
function pageScrollX(browser) {
  return SpecialPowers.spawn(browser, [], () => content.scrollX);
}

/**
 * Opens the page's context menu on its link.
 * @param {XULBrowserElement} browser
 */
async function openLinkMenu(browser) {
  await focusContent(browser);
  await TestUtils.waitForCondition(
    () => VimmaHost._browserMode(browser) === "normal",
    "the page is in normal mode",
  );
  const menu = /** @type {XULPopupElement} */ (
    /** @type {Element} */ (document.getElementById("contentAreaContextMenu"))
  );
  const shown = BrowserTestUtils.waitForPopupEvent(menu, "shown");
  await BrowserTestUtils.synthesizeMouseAtCenter(
    "#link",
    { type: "contextmenu", button: 2 },
    browser,
  );
  await shown;
  return menu;
}

add_task(async function an_access_key_runs_the_menu_item() {
  await BrowserTestUtils.withNewTab(PAGE, async (browser) => {
    const before = new Set(gBrowser.tabs);
    const menu = await openLinkMenu(browser);
    // Open Link in New Tab's access key, and Vimma's new tab.
    EventUtils.synthesizeKey("t");
    await TestUtils.waitForCondition(() => gBrowser.tabs.length > before.size, "a tab opened");
    const opened = gBrowser.tabs.filter((t) => !before.has(t));
    try {
      Assert.equal(opened.length, 1, "one tab opened");
      await TestUtils.waitForCondition(
        () => opened[0].linkedBrowser.currentURI.spec === LINK,
        "the tab opened is the link's",
      );
      await TestUtils.waitForCondition(() => menu.state === "closed", "the menu closed");
    } finally {
      if (menu.state !== "closed") menu.hidePopup();
      for (const tab of opened) BrowserTestUtils.removeTab(tab);
    }
  });
});

add_task(async function the_prefix_waits_and_esc_closes_the_menu() {
  await BrowserTestUtils.withNewTab(PAGE, async (browser) => {
    const state = /** @type {NonNullable<ReturnType<typeof VimmaHost._state>>} */ (
      VimmaHost._state(window)
    );
    await focusContent(browser);
    await TestUtils.waitForCondition(
      () => VimmaHost._browserMode(browser) === "normal",
      "the page is in normal mode",
    );
    // A chrome menu of its own: the link's menu has an item on ctrl+b's b (Bookmark Link).
    const menu = /** @type {XULPopupElement} */ (document.createXULElement("menupopup"));
    const item = document.createXULElement("menuitem");
    item.setAttribute("label", "Item");
    menu.append(item);
    /** @type {Element} */ (document.getElementById("mainPopupSet")).append(menu);
    try {
      const shown = BrowserTestUtils.waitForPopupEvent(menu, "shown");
      menu.openPopupAtScreen(100, 100, true);
      await shown;
      EventUtils.synthesizeKey("b", { ctrlKey: true });
      Assert.deepEqual(state.dispatcher.pending(), [], "the prefix is not pending");
      Assert.equal(menu.state, "open", "the menu is still open");
      EventUtils.synthesizeKey("KEY_Escape");
      await TestUtils.waitForCondition(() => menu.state === "closed", "Esc closes the menu");
    } finally {
      if (menu.state !== "closed") menu.hidePopup();
      menu.remove();
    }
    // After the menu, keys are Vimma's again.
    EventUtils.synthesizeKey("l");
    await TestUtils.waitForCondition(
      async () => (await pageScrollX(browser)) > 0,
      "l scrolls right",
    );
  });
});
