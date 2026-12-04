/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, behaviour 9 and decision 8: while keyboard focus is in an
// extension's frame embedded in a web page, the tab is in insert mode. Security:
// docs/security/13-page-modes.md, K17.

/* global focusContent -- from head.js */
/* global FRAME_PAGE, installFrameAddon, frameAddonFrame, clickInFrame, focusInFrame
   -- from head_vimma_extension_frames.js */

"use strict";

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_extension_frames.js",
  this,
);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const PREF = "vimma.feature.keyboard_logins";
const OTHER_ORIGIN = FRAME_PAGE.replace("https://example.com/", "https://example.org/");

/** Vimma's j step, in CSS pixels. */
const STEP = 60;

/**
 * Opens the fixture page with the add-on's frame in it, focused in normal mode, and runs `fn`.
 * @param {(browser: XULBrowserElement, frame: BrowsingContext, activated: () => Promise<string>)
 *   => Promise<void>} fn  `activated`: the id of the menu's next activated element
 * @param {boolean} [on] whether the feature pref is on
 */
async function withFramedPage(fn, on = true) {
  await SpecialPowers.pushPrefEnv({
    set: [
      [PREF, on],
      ["general.smoothScroll", false],
    ],
  });
  const ext = await installFrameAddon();
  try {
    await BrowserTestUtils.withNewTab(FRAME_PAGE, async (browser) => {
      const frame = await frameAddonFrame(browser);
      await focusContent(browser);
      await waitForMode(browser, "normal");
      await fn(browser, frame, () => ext.awaitMessage("activated"));
    });
  } finally {
    await ext.unload();
    await SpecialPowers.popPrefEnv();
  }
}

/**
 * @param {XULBrowserElement} browser
 * @param {"normal" | "insert"} mode
 */
function waitForMode(browser, mode) {
  return TestUtils.waitForCondition(
    () => VimmaHost._browserMode(browser) === mode,
    `the tab is in ${mode} mode`,
  );
}

/**
 * The mode the status bar's badge reads, as drawn: the host's status is computed when asked,
 * the badge only when something tells the bar that it may have changed.
 */
const shownMode = () =>
  document.getElementById("vimma-statusbar")?.querySelector('[data-segment="mode"]')?.textContent;

/** @param {"normal" | "insert"} mode */
function waitForShownMode(mode) {
  return TestUtils.waitForCondition(
    () => shownMode() === mode.toUpperCase(),
    `the status bar shows ${mode}`,
  );
}

/** @param {XULBrowserElement} browser */
function pageScrollY(browser) {
  return SpecialPowers.spawn(browser, [], () => content.scrollY);
}

/** @param {BrowsingContext} frame */
function searchValue(frame) {
  return SpecialPowers.spawn(
    frame,
    [],
    () => /** @type {HTMLInputElement} */ (content.document.getElementById("search")).value,
  );
}

/**
 * Lets the messages a focus change caused reach the parent before the mode is read.
 * @param {XULBrowserElement} browser
 */
async function settle(browser) {
  await SpecialPowers.spawn(browser, [], () => {});
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

add_task(async function focus_in_an_extension_frame_is_insert_mode() {
  await withFramedPage(async (browser, frame, activated) => {
    // A button, not a text field: the menu's rows are buttons, and the mode comes from the
    // frame, not from what kind of element has focus in it.
    await clickInFrame("#pick", frame);
    Assert.equal(await activated(), "pick", "the click pressed the menu's button");
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
    // The user is in the menu: an agent's keys wait, as they do while the user types in a field.
    Assert.ok(VimmaHost.inUse(browser), "the tab is in use");

    // A click on the page's text takes focus out of the menu: normal again, and shown so.
    await clickInFrame("#text", /** @type {BrowsingContext} */ (browser.browsingContext));
    await waitForMode(browser, "normal");
    await waitForShownMode("normal");
  });
});

add_task(async function tab_from_normal_mode_into_the_frame_is_insert() {
  await withFramedPage(async (browser, frame) => {
    // Tab is not Vimma's in normal mode: the page moves focus, here into the menu, first in
    // the page's order. Only the keyboard moves focus, so no click redraws the status bar.
    EventUtils.synthesizeKey("KEY_Tab");
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === frame,
      "Tab moved focus into the menu",
    );
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function a_script_focusing_the_frame_shows_insert() {
  await withFramedPage(async (browser, frame) => {
    await waitForShownMode("normal");
    // No key and no click: the page's window losing focus is the only sign the parent gets.
    await focusInFrame("#search", frame);
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function focus_leaving_the_frame_by_script_shows_normal() {
  await withFramedPage(async (browser, frame, activated) => {
    await clickInFrame("#pick", frame);
    await activated();
    await waitForShownMode("insert");
    // The page takes focus back to its own document, with no key and no click.
    await SpecialPowers.spawn(browser, [], () => Services.focus.clearFocus(content));
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === browser.browsingContext,
      "focus is back on the page",
    );
    await waitForMode(browser, "normal");
    await waitForShownMode("normal");
  });
});

add_task(async function a_letter_reaches_the_frame_and_runs_no_vimma_action() {
  await withFramedPage(async (browser, frame, activated) => {
    const tabs = gBrowser.tabs.length;
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    EventUtils.sendString("jx");
    Assert.deepEqual([await activated(), await activated()], ["search", "search"], "two inputs");
    await TestUtils.waitForCondition(
      async () => (await searchValue(frame)) === "jx",
      "j and x were typed into the menu's field",
    );
    Assert.equal(gBrowser.tabs.length, tabs, "x closed no tab");
    Assert.ok(gBrowser.selectedBrowser === browser, "the tab is still selected");
    Assert.equal(await pageScrollY(browser), 0, "j did not scroll the page");
  });
});

add_task(async function esc_returns_to_normal_and_to_the_page() {
  await withFramedPage(async (browser, frame, activated) => {
    await clickInFrame("#pick", frame);
    await activated();
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === browser.browsingContext,
      "focus is back on the page",
    );
    await waitForMode(browser, "normal");
    await waitForShownMode("normal");
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      async () => (await pageScrollY(browser)) === STEP,
      "j scrolls the page",
    );
    Assert.equal(await searchValue(frame), "", "nothing was typed into the menu");

    // The user's next click into the menu is insert again; j took the menu out of view.
    await SpecialPowers.spawn(browser, [], () => content.scrollTo(0, 0));
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function after_esc_a_script_focusing_the_frame_stays_in_normal() {
  await withFramedPage(async (browser, frame) => {
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === browser.browsingContext,
      "focus is back on the page",
    );
    // Script, not the user, puts focus back in the menu (a page that frames an extension's
    // page and refocuses it on blur): Esc is not undone (K4 for these frames).
    await focusInFrame("#search", frame);
    await settle(browser);
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab stays in normal");
    Assert.equal(shownMode(), "NORMAL", "and the status bar says so");

    // The user's own click into the menu is insert again.
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function a_frame_the_page_focused_does_not_hold_an_agent_back() {
  await withFramedPage(async (browser, frame) => {
    // No key or click of the user's for a while: the focus is the page's own (mcp-drive D13).
    VimmaHost._forgetUserInputTimeForTests(browser);
    await focusInFrame("#search", frame);
    await waitForMode(browser, "insert");
    Assert.ok(!VimmaHost.inUse(browser), "an agent may still act on the page");
    // The user's click into the menu makes it theirs.
    await clickInFrame("#search", frame);
    await TestUtils.waitForCondition(() => VimmaHost.inUse(browser), "the tab is in use");
  });
});

add_task(async function the_users_frame_stays_theirs_while_they_read_it() {
  await withFramedPage(async (browser, frame, activated) => {
    await clickInFrame("#pick", frame);
    await activated();
    await waitForShownMode("insert");
    Assert.ok(VimmaHost.inUse(browser), "the user's click made the menu theirs");
    // The user reads the menu for longer than a recent input lasts: still theirs (D13).
    VimmaHost._forgetUserInputTimeForTests(browser);
    Assert.ok(VimmaHost.inUse(browser), "an agent still waits");
  });
});

add_task(async function a_page_cannot_claim_an_extension_frame() {
  await withFramedPage(async (browser) => {
    // The page draws frames of its own the way the add-on draws its menu: in a closed shadow
    // root, one cross-origin and one data: document, neither of which an extension owns.
    await SpecialPowers.spawn(browser, [OTHER_ORIGIN], async (other) => {
      const doc = content.document;
      const host = doc.createElement("div");
      const root = host.attachShadow({ mode: "closed" });
      const loads = [other, "data:text/html,<p id=text>not an extension</p>"].map((src) => {
        const frame = doc.createElement("iframe");
        frame.src = src;
        frame.style = "width: 300px; height: 120px";
        root.append(frame);
        return new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      });
      doc.body.prepend(host);
      await Promise.all(loads);
      doc.body.getBoundingClientRect();
    });
    const top = /** @type {BrowsingContext} */ (browser.browsingContext);
    const pageFrames = top.children.filter(
      (c) =>
        !(
          /** @type {CanonicalBrowsingContext} */ (c).currentWindowGlobal?.documentPrincipal
            ?.addonPolicy
        ),
    );
    Assert.equal(pageFrames.length, 2, "sanity: the page's two frames");
    for (const frame of pageFrames) {
      await clickInFrame("#text", frame);
      await settle(browser);
      Assert.equal(VimmaHost._browserMode(browser), "normal", "a page's frame stays in normal");
      Assert.equal(shownMode(), "NORMAL", "and the status bar says so");
    }
  });
});

add_task(async function with_the_feature_off_an_extension_frame_stays_normal() {
  await withFramedPage(async (browser, frame, activated) => {
    await clickInFrame("#pick", frame);
    await activated();
    await settle(browser);
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the frame is as before the feature");
    Assert.equal(shownMode(), "NORMAL", "and the status bar says so");
  }, false);
});

add_task(async function a_top_level_extension_page_is_unchanged() {
  await withFramedPage(async (_browser, frame) => {
    const url = /** @type {CanonicalBrowsingContext} */ (frame).currentURI?.spec ?? "";
    // An extension's own page in a tab: a page without Vimma's actor, in insert as before.
    await BrowserTestUtils.withNewTab(url, async (tab) => {
      Assert.equal(VimmaHost._browserMode(tab), "insert", "a whole extension page is insert");
    });
  });
});
