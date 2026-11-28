/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/firefox-surfaces-trim.md, decision 8 (Since changed, #1617). The controls
// Settings draws in shadow roots that its document sheets do not reach take the theme's font too:
// a visual picker's item (Website appearance's Automatic, Light and Dark), whose labels sit inside
// its <button>, and a checkbox's input without a font of its own (the backup dialog's), which the
// UA gives the system's field font, and an open drop-down list (a panel-list), which sets the
// system's menu font on itself; Add-ons' panel-lists keep Firefox's font.
// Decision 9 (Since changed, #1617): Privacy & Security's status shield is --vimma-accent.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global openSettingsPane -- from head.js */

const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);
const DEFAULT_THEME = {
  source: /** @type {const} */ ("omarchy"),
  name: "vimma",
  font: "monospace",
  colors: {},
};
// A font no system font is called, so a control left with the system's font cannot pass by
// chance, as it can against monospace (a field's system font in a headless build).
const FONT = "Vimma Test Mono";

add_setup(async function () {
  ThemeHost.setConfig({ ...DEFAULT_THEME, font: FONT });
  registerCleanupFunction(() => ThemeHost.setConfig(DEFAULT_THEME));
  await TestUtils.waitForCondition(
    () =>
      getComputedStyle(document.documentElement).getPropertyValue("--vimma-font").includes(FONT),
    "the theme's font token takes config.toml's font",
  );
});

/**
 * The element `selector` matches in `host`'s shadow root.
 * @param {Element | null} host
 * @param {string} selector
 */
function inner(host, selector) {
  return /** @type {Element} */ (host?.shadowRoot?.querySelector(selector));
}

/**
 * The first element `selector` matches in `root` or in any shadow root under it.
 * @param {Document | ShadowRoot} root
 * @param {string} selector
 * @returns {Element | null}
 */
function deep(root, selector) {
  const found = root.querySelector(selector);
  if (found) return found;
  for (const el of root.querySelectorAll("*")) {
    const inShadow = el.shadowRoot && deep(el.shadowRoot, selector);
    if (inShadow) return inShadow;
  }
  return null;
}

add_task(async function settings_controls_have_the_theme_font() {
  await openSettingsPane(
    "appearance",
    "#web-appearance-chooser moz-visual-picker-item",
    async (doc) => {
      const win = /** @type {Window} */ (doc.defaultView);
      await TestUtils.waitForCondition(
        () => win.getComputedStyle(doc.documentElement).fontFamily.includes(FONT),
        "Settings' text takes config.toml's font",
      );
      const font = win.getComputedStyle(doc.documentElement).fontFamily;
      const item = doc.querySelector("#web-appearance-chooser moz-visual-picker-item");
      await TestUtils.waitForCondition(
        () => inner(item, "#picker-item"),
        "the visual picker's item renders its button",
      );
      const label = /** @type {Element} */ (inner(item, ".label"));
      Assert.equal(
        win.getComputedStyle(inner(item, "#picker-item")).fontFamily,
        font,
        "a visual picker's item has the theme's font",
      );
      Assert.ok(label, "the visual picker's item has its label");
      Assert.equal(
        win.getComputedStyle(label).fontFamily,
        font,
        "a visual picker's label has the theme's font",
      );
      // The backup dialog's checkbox (backup-settings > turn-on-scheduled-backups, each in the
      // other's shadow root) has no font of its own, where moz-checkbox's inherits.
      const selector = "turn-on-scheduled-backups";
      await TestUtils.waitForCondition(
        () => inner(deep(doc, selector), 'input[type="checkbox"]'),
        "the backup dialog renders its checkbox",
      );
      const backup = deep(doc, selector);
      Assert.equal(
        win.getComputedStyle(inner(backup, 'input[type="checkbox"]')).fontFamily,
        font,
        "a checkbox's input has the theme's font",
      );
    },
  );
});

add_task(async function settings_drop_down_lists_have_the_theme_font() {
  // A moz-select whose options have icons (the applications list's actions) opens a panel-list
  // in its shadow root, which sets `font: menu` on its :host, an author rule no agent sheet
  // outranks without !important. Its items inherit the list's font (panel-item.css).
  await openSettingsPane("downloads", "#applicationsHandlersView", async (doc) => {
    const win = /** @type {Window} */ (doc.defaultView);
    await TestUtils.waitForCondition(
      () => win.getComputedStyle(doc.documentElement).fontFamily.includes(FONT),
      "Settings' text takes config.toml's font",
    );
    const font = win.getComputedStyle(doc.documentElement).fontFamily;
    await TestUtils.waitForCondition(
      () => inner(deep(doc, "moz-select.actionsMenu"), "panel-list"),
      "an application's actions menu renders its drop-down list",
    );
    const list = inner(deep(doc, "moz-select.actionsMenu"), "panel-list");
    Assert.equal(win.getComputedStyle(list).fontFamily, font, "the drop-down list has the font");
    const item = /** @type {Element} */ (list.querySelector("panel-item"));
    Assert.ok(item, "the drop-down list has its items");
    Assert.equal(
      win.getComputedStyle(inner(item, "button")).fontFamily,
      font,
      "a drop-down list's item has the theme's font",
    );
  });
});

add_task(async function other_pages_drop_down_lists_keep_firefox_font() {
  // The rule is in the sheet only Settings and its dialogs load: Add-ons, another of Firefox's
  // themed pages, keeps Firefox's font on its panel-lists, as on its text.
  await BrowserTestUtils.withNewTab("about:addons", async (browser) => {
    const doc = /** @type {Document} */ (browser.contentDocument);
    const win = /** @type {Window} */ (doc.defaultView);
    const list = /** @type {Element} */ (
      await TestUtils.waitForCondition(() => deep(doc, "panel-list"), "Add-ons has a panel-list")
    );
    Assert.ok(
      !win.getComputedStyle(list).fontFamily.includes(FONT),
      `Add-ons' panel-list keeps Firefox's font: ${win.getComputedStyle(list).fontFamily}`,
    );
  });
});

/**
 * The colour painted at (x, y) of Settings' document, from a snapshot of it.
 * @param {MozBrowser} browser
 * @param {number} x
 * @param {number} y
 */
async function pixel(browser, x, y) {
  const global = /** @type {WindowGlobalParent} */ (browser.browsingContext?.currentWindowGlobal);
  const bitmap = await global.drawSnapshot(new DOMRect(x, y, 1, 1), 1, "rgb(255, 0, 255)");
  const canvas = /** @type {HTMLCanvasElement} */ (
    document.createElementNS("http://www.w3.org/1999/xhtml", "canvas")
  );
  canvas.width = 1;
  canvas.height = 1;
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
  ctx.drawImage(bitmap, 0, 0);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

add_task(async function privacy_status_shield_is_the_theme_accent() {
  // The Privacy & Security status card shows Firefox's shield illustration (shield-alert.svg
  // or shield-check.svg, an <img> in security-privacy-card's shadow root), painted in Firefox's
  // purple gradients on every theme.
  await BrowserTestUtils.withNewTab("about:preferences#privacy", async (browser) => {
    const doc = /** @type {Document} */ (browser.contentDocument);
    const image = /** @type {HTMLImageElement} */ (
      await TestUtils.waitForCondition(
        () => inner(deep(doc, "security-privacy-card"), "img.status-image"),
        "the status card shows its shield",
      )
    );
    await TestUtils.waitForCondition(
      () => image.complete && image.naturalWidth > 0,
      "the shield is loaded",
    );
    image.scrollIntoView({ block: "center" });
    await TestUtils.waitForTick();
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--vimma-accent");
    const n = parseInt(accent.trim().slice(1), 16);
    const box = image.getBoundingClientRect();
    // The shield's outer rim at the top centre (the 100 by 106 illustration's (50, 7)).
    Assert.equal(
      await pixel(browser, box.left + box.width / 2, box.top + (box.height * 7) / 106),
      `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`,
      `${image.src}: the shield is --vimma-accent`,
    );
  });
});
