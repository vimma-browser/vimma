/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, behaviour 9 and decision 8, (Since changed) note for
// #2567: an add-on's options page that about:addons shows inline is an extension's document in
// a <browser> of about:addons' own, a browsing context tree apart from the tab's, and it counts
// as an extension's frame embedded in the tab's page: focus in it is insert mode, and Esc returns
// to normal mode with focus on about:addons. Security: docs/security/13-page-modes.md, K17.

/* global waitForMode -- from head.js */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");

const ADDON_ID = "options-esc@vimma.test";

/** The status bar's mode badge, as drawn. */
const shownMode = () =>
  document.getElementById("vimma-statusbar")?.querySelector('[data-segment="mode"]')?.textContent;

function waitForShownMode(mode: "normal" | "insert") {
  return TestUtils.waitForCondition(
    () => shownMode() === mode.toUpperCase(),
    `the status bar shows ${mode}`,
  );
}

/**
 * A fixture add-on whose options page (inline in about:addons, or in a tab with `openInTab`)
 * has a text field that reports what is typed into it.
 */
async function installOptionsAddon(openInTab = false): Promise<ExtensionWrapper> {
  const ext: ExtensionWrapper = ExtensionTestUtils.loadExtension({
    useAddonManager: "temporary",
    manifest: {
      name: "Options fixture",
      browser_specific_settings: { gecko: { id: ADDON_ID } },
      options_ui: { page: "options.html", open_in_tab: openInTab },
    },
    files: {
      "options.html": `<!doctype html><meta charset=utf-8><title>options</title>
        <label>Name <input id="name"></label>
        <script src="options.js"></script>`,
      "options.js": `
        const field = document.getElementById("name");
        field.addEventListener("input", () => browser.test.sendMessage("typed", field.value));
        browser.test.sendMessage("options-ready");
      `,
    },
  });
  await ext.startup();
  return ext;
}

/** The inline options <browser> of about:addons in `browser`, once its page has loaded. */
async function inlineOptions(browser: XULBrowserElement): Promise<XULBrowserElement> {
  let found: XULBrowserElement | null = null;
  await TestUtils.waitForCondition(() => {
    found = browser.contentDocument?.querySelector("#addon-inline-options") ?? null;
    return found?.browsingContext?.currentURI?.spec.endsWith("/options.html");
  }, "about:addons shows the add-on's options inline");
  return found as unknown as XULBrowserElement;
}

/**
 * Opens the fixture's options in about:addons (its details' Preferences), runs `fn` with the
 * about:addons tab's browser and the inline options browser.
 */
async function withInlineOptions(
  fn: (tab: XULBrowserElement, options: XULBrowserElement, ext: ExtensionWrapper) => Promise<void>,
) {
  const ext = await installOptionsAddon();
  try {
    const ready = ext.awaitMessage("options-ready");
    await window.BrowserAddonUI.openAddonsMgr(
      `addons://detail/${encodeURIComponent(ADDON_ID)}/preferences`,
    );
    const tab = gBrowser.selectedTab;
    try {
      const options = await inlineOptions(tab.linkedBrowser);
      await ready;
      await fn(tab.linkedBrowser, options, ext);
    } finally {
      BrowserTestUtils.removeTab(tab);
    }
  } finally {
    await ext.unload();
  }
}

/** A window's place on the screen. */
type ScreenPlace = { mozInnerScreenX: number; mozInnerScreenY: number };

/**
 * Clicks the options page's field as the user's mouse does, through the parent: the press
 * reaches the chrome window and about:addons before the options page, as a real one does (a click
 * sent in the content process never does).
 */
async function clickField(tab: XULBrowserElement, options: XULBrowserElement) {
  const { x, y } = await SpecialPowers.spawn(options, [], () => {
    const r = (content.document.getElementById("name") as Element).getBoundingClientRect();
    const at = content as unknown as ScreenPlace;
    return {
      x: at.mozInnerScreenX + r.left + r.width / 2,
      y: at.mozInnerScreenY + r.top + r.height / 2,
    };
  });
  const box = tab.getBoundingClientRect();
  const chrome = window as unknown as ScreenPlace;
  EventUtils.synthesizeMouse(
    tab,
    x - chrome.mozInnerScreenX - box.left,
    y - chrome.mozInnerScreenY - box.top,
    {},
    window,
  );
}

/** The value of the options page's field. */
function fieldValue(options: XULBrowserElement) {
  return SpecialPowers.spawn(
    options,
    [],
    () => (content.document.getElementById("name") as HTMLInputElement).value,
  );
}

/** Lets the keys sent reach the options page before its field is read. */
async function settle() {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

add_task(async function focus_in_inline_options_is_insert_and_esc_is_normal() {
  await withInlineOptions(async (tab, options, ext) => {
    await clickField(tab, options);
    await TestUtils.waitForCondition(
      () => Services.focus.focusedElement === options,
      "focus is in the options page",
    );
    await waitForMode(tab, "insert");
    await waitForShownMode("insert");

    // A letter reaches the field and runs no Vimma action.
    const typed = ext.awaitMessage("typed");
    EventUtils.synthesizeKey("j");
    Assert.equal(await typed, "j", "j is typed into the options page's field");

    EventUtils.synthesizeKey("KEY_Escape");
    // about:addons runs in the parent process, whose focus focusedContentBrowsingContext does
    // not follow: the parent's focused element says where focus is.
    await TestUtils.waitForCondition(
      () => !Services.focus.focusedElement && Services.focus.focusedWindow === tab.contentWindow,
      "focus is back on about:addons",
    );
    await waitForMode(tab, "normal");
    await waitForShownMode("normal");

    // In normal mode a letter is Vimma's, and the field gets nothing more.
    EventUtils.synthesizeKey("j");
    await settle();
    Assert.equal(await fieldValue(options), "j", "nothing more was typed into the field");

    // The user's next click into the options page is insert again.
    await clickField(tab, options);
    await waitForMode(tab, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function from_about_addons_search_field_into_the_options_esc_is_normal() {
  await withInlineOptions(async (tab, options) => {
    // about:addons' own search field first: insert mode, from about:addons' focus report.
    const search = tab.contentDocument?.querySelector("search-addons moz-input-search") as Element;
    Assert.ok(search, "about:addons' search field");
    EventUtils.synthesizeMouseAtCenter(search, {}, tab.contentWindow as Window);
    await waitForMode(tab, "insert");
    await clickField(tab, options);
    await TestUtils.waitForCondition(
      () => Services.focus.focusedElement === options,
      "focus is in the options page",
    );
    await waitForMode(tab, "insert");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      () => !Services.focus.focusedElement && Services.focus.focusedWindow === tab.contentWindow,
      "focus is back on about:addons",
    );
    await waitForMode(tab, "normal");
    await waitForShownMode("normal");
  });
});

add_task(async function a_click_on_about_addons_out_of_the_options_page_is_normal() {
  await withInlineOptions(async (tab, options) => {
    await clickField(tab, options);
    await waitForMode(tab, "insert");
    await waitForShownMode("insert");
    // The user's click on about:addons itself, outside the options page: its focus is the
    // parent process's, which focusedContentBrowsingContext does not follow.
    const heading = tab.contentDocument?.querySelector("addon-card .addon-name") as Element;
    Assert.ok(heading, "the add-on card's name");
    EventUtils.synthesizeMouseAtCenter(heading, {}, tab.contentWindow as Window);
    await TestUtils.waitForCondition(
      () => Services.focus.focusedElement !== options,
      "focus left the options page",
    );
    await waitForMode(tab, "normal");
    await waitForShownMode("normal");
  });
});

add_task(async function an_options_page_in_a_tab_is_unchanged() {
  const ext = await installOptionsAddon(true);
  try {
    const ready = ext.awaitMessage("options-ready");
    const addon = await AddonManager.getAddonByID(ADDON_ID);
    Assert.ok(addon?.optionsURL, "the add-on has an options page");
    // As about:addons' openOptionsInTab does for `open_in_tab`: the page in a tab of its own.
    const optionsTab = await BrowserTestUtils.openNewForegroundTab(gBrowser, addon.optionsURL);
    await ready;
    // An extension's own page in a tab: a page without Vimma's actor, in insert as before.
    Assert.equal(
      VimmaHost._browserMode(optionsTab.linkedBrowser),
      "insert",
      "a whole extension page is insert",
    );
    BrowserTestUtils.removeTab(optionsTab);
  } finally {
    await ext.unload();
  }
});
