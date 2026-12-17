/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Specs: docs/specs/m0-tabstrip-hidden.md, docs/specs/toolbar-toggle.md. Firefox's mini window
// (a tab popped into a small always-on-top window, browser/components/miniwindow) keeps the
// chrome Firefox gives it, as popups and taskbar tabs do: Vimma's hidden tab strip and hidden
// toolbar leave it alone.

"use strict";

const { MiniWindowManager } = ChromeUtils.importESModule(
  "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs",
);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const VISIBLE = { visibilityProperty: true };

/**
 * Non-zero size, like Firefox's isElementVisible.
 * @param {Element | null} el
 */
function hasSize(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** A tab popped into a full-tab mini window, as the tab context menu's item does. */
async function popTab() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const opened = BrowserTestUtils.domWindowOpenedAndLoaded(null);
  const popping = MiniWindowManager.popTab(tab, "tab_context_menu");
  const win = /** @type {BrowserWindow} */ (await opened);
  const mini = await popping;
  Assert.ok(mini, "the tab popped into a mini window");
  Assert.ok(win.document.documentElement.hasAttribute("mini-window"), "it is a mini window");
  return { win, mini: /** @type {NonNullable<typeof mini>} */ (mini) };
}

/**
 * @param {BrowserWindow} win
 * @param {{ close(method?: string): void }} mini
 */
async function closeMini(win, mini) {
  const closed = BrowserTestUtils.domWindowClosed(win);
  mini.close();
  await closed;
  // close() discards the tab in the window it came from; any left over is ours to remove.
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
}

registerCleanupFunction(async () => {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.document.documentElement.hasAttribute("mini-window")) {
      await BrowserTestUtils.closeWindow(/** @type {BrowserWindow} */ (win));
    }
  }
});

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.mini-window.enabled", true],
      ["vimma.ui.tabstrip.hidden", true],
      ["vimma.ui.toolbar.hidden", true],
    ],
  });
});

add_task(async function a_mini_window_with_two_tabs_shows_its_strip() {
  const { win, mini } = await popTab();
  const strip = win.document.getElementById("TabsToolbar");
  Assert.ok(!hasSize(strip), "a one-tab mini window has no strip (Firefox)");

  // Firefox shows a single-tab window's strip once it holds a second tab, "to prevent tabs being
  // lost" (tab-bar-visibility.mjs).
  const second = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, "about:blank");
  await TestUtils.waitForCondition(() => hasSize(strip), "a two-tab mini window shows its strip");
  // Firefox's strip lists its tabs, as in a popup, and Vimma's tab line (drawn a frame after a
  // tab opens) stays off, as a popup's does.
  await new Promise((r) => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
  Assert.ok(!hasSize(win.document.getElementById("vimma-tabline")), "no Vimma tab line");
  Assert.ok(
    !win.document.documentElement.hasAttribute("vimma-tabline"),
    "nor one marked on the root",
  );

  win.gBrowser.removeTab(second);
  await TestUtils.waitForCondition(() => !hasSize(strip), "one tab again: no strip (Firefox)");
  await closeMini(win, mini);
});

add_task(async function gb_labels_nothing_in_a_mini_window() {
  const { win, mini } = await popTab();
  await BrowserTestUtils.openNewForegroundTab(win.gBrowser, "about:blank");
  await SimpleTest.promiseFocus(win.gBrowser.selectedBrowser);
  await TestUtils.waitForCondition(
    () => VimmaHost.status(win).mode === "normal",
    "normal mode in the mini window",
  );
  // gb labels the tab line's entries; with no line there is nothing to label, so it does nothing
  // rather than wait in HINT for labels no one can see.
  EventUtils.synthesizeKey("g", {}, win);
  EventUtils.synthesizeKey("b", {}, win);
  await new Promise((r) => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
  Assert.equal(VimmaHost.status(win).mode, "normal", "gb starts no labels");
  Assert.ok(!hasSize(win.document.getElementById("vimma-tabline")), "nor shows the line");
  await closeMini(win, mini);
});

add_task(async function a_mini_window_keeps_its_own_toolbar() {
  const { win, mini } = await popTab();
  const toolbox = /** @type {Element} */ (win.document.getElementById("navigator-toolbox"));
  // The mini window reveals its toolbar on its own (MiniWindow.revealToolbar: on opening, at the
  // top edge, on scrolling up); the class is what its stylesheet slides the bar in on.
  toolbox.classList.add("mini-window-revealed");
  for (const id of ["urlbar", "mini-window-restore-button", "mini-window-close-button"]) {
    const el = /** @type {Element} */ (win.document.getElementById(id));
    await TestUtils.waitForCondition(
      () => hasSize(el) && el.checkVisibility(VISIBLE),
      `the revealed mini window toolbar shows #${id}`,
    );
  }
  await closeMini(win, mini);
});
