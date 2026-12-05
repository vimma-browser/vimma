/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An add-on's toolbar popup in Vimma's theme (issue #2033). The panel around it is a Vimma surface:
// the theme's colours and edge (docs/specs/toolbar-toggle.md decision 21) and square corners
// (firefox-chrome.css). The add-on's page sees the theme's dark or light through
// prefers-color-scheme, whatever the system's: a popup's scheme is its <browser>'s, which it takes
// from the panel's color-scheme (nsSubDocumentFrame.cpp, MaybeUpdateEmbedderColorScheme), and
// Website appearance stays for web pages (docs/specs/content-color-scheme.md, "Since changed").
// The page's own colours are the add-on's.

"use strict";

const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);
const { VIMMA_DARK } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/index.mjs");

const APPEARANCE_PREF = "vimma.theme.appearance";
/** Its button in the extensions menu (the puzzle piece), Firefox's default place for it. */
const ID = "popup-theme@vimma.test";
/** Its button pinned to the toolbar. */
const PINNED_ID = "popup-theme-pinned@vimma.test";
const root = PathUtils.join(PathUtils.tempDir, `vimma-popup-theme-${Date.now()}`);
/** A HOME without Omarchy: the built-in palette shows unless a theme path is set. */
const plainHome = PathUtils.join(root, "plain");
const omarchyDark = PathUtils.join(root, "omarchy-dark");
const omarchyLight = PathUtils.join(root, "omarchy-light");
const realHome = Services.dirsvc.get("Home", Ci.nsIFile).path;

/** @type {Record<string, ExtensionWrapper>} */
const exts = {};

const token = (/** @type {string} */ name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Sets the system's colour scheme as Firefox sees it (no desktop portal under Xvfb). */
async function system(/** @type {"dark" | "light"} */ scheme) {
  await SpecialPowers.pushPrefEnv({ set: [["ui.systemUsesDarkTheme", scheme === "dark" ? 1 : 0]] });
}

/**
 * Opens the add-on's popup as its toolbar button (and Vimma's keys) do; returns its <browser>.
 * @param {string} id
 */
async function openPopup(id) {
  const policy = /** @type {WebExtensionPolicy} */ (WebExtensionPolicy.getByID(id));
  const ready = exts[id].awaitMessage("popup-ready");
  const action = window.gUnifiedExtensions.browserActionFor(policy);
  Assert.ok(action, "the add-on has a toolbar button");
  action?.triggerAction(window);
  await ready;
  // The page loads in a hidden preload panel first and moves into the shown panel once ready
  // (ExtensionPopups.sys.mjs, ViewPopup.attach): the shown one is the one to read.
  const shown = () =>
    [...document.querySelectorAll(".webextension-popup-browser")]
      .map((b) => /** @type {XULBrowserElement} */ (b))
      .find((b) => {
        const panel = /** @type {XULPopupElement | null} */ (b.closest("panel"));
        return panel?.state === "open" && panel.id !== "webextension-remote-preload-panel";
      });
  await TestUtils.waitForCondition(
    () => !!shown()?.browsingContext?.currentWindowGlobal,
    "the popup shows in its panel",
  );
  return /** @type {XULBrowserElement} */ (shown());
}

async function closePopup(/** @type {XULBrowserElement} */ browser) {
  const panel = /** @type {XULPopupElement} */ (browser.closest("panel"));
  const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
  panel.hidePopup();
  await hidden;
  await TestUtils.waitForCondition(
    () => !document.querySelector(".webextension-popup-browser"),
    "the popup's browser is gone",
  );
}

/** What the popup's page sees for prefers-color-scheme, and the background its CSS gives it. */
function popupScheme(/** @type {XULBrowserElement} */ browser) {
  return SpecialPowers.spawn(browser, [], () => {
    const dark = content.matchMedia("(prefers-color-scheme: dark)").matches;
    const bg = content.getComputedStyle(content.document.body).backgroundColor;
    return `${dark ? "dark" : "light"}:${bg === "rgb(0, 0, 0)" ? "dark" : "light"}`;
  });
}

/**
 * Opens the popup and checks that its page sees `scheme` and that the panel around it is a
 * Vimma surface: the picker's (--vimma-bg-dark, bordered --vimma-muted), with square corners.
 * @param {"dark" | "light"} scheme
 * @param {string} label
 * @param {string} [id]  the add-on whose popup to open
 */
async function assertPopupFollowsTheTheme(scheme, label, id = ID) {
  const browser = await openPopup(id);
  const panel = /** @type {XULPopupElement} */ (browser.closest("panel"));
  let seen = "";
  await TestUtils.waitForCondition(
    async () => (seen = await popupScheme(browser)) === `${scheme}:${scheme}`,
    label,
    50,
    40,
  ).catch(() => {});
  Assert.equal(seen, `${scheme}:${scheme}`, `${label}: the add-on's page sees ${scheme}`);
  const ps = getComputedStyle(panel);
  Assert.equal(ps.colorScheme, scheme, `${label}: the panel is in the theme's scheme`);
  Assert.equal(
    ps.getPropertyValue("--panel-background-color").trim(),
    token("--vimma-bg-dark"),
    `${label}: the panel is the theme's surface`,
  );
  Assert.equal(
    ps.getPropertyValue("--panel-border-color").trim(),
    token("--vimma-muted"),
    `${label}: bordered in the theme's muted colour`,
  );
  Assert.equal(
    ps.getPropertyValue("--panel-border-radius").trim(),
    token("--vimma-radius"),
    `${label}: Vimma's corners (--vimma-radius), not Firefox's rounded ones`,
  );
  await closePopup(browser);
}

add_task(async function setup() {
  await IOUtils.makeDirectory(plainHome, { createAncestors: true });
  const toml = Object.entries(VIMMA_DARK)
    .filter(([k]) => k !== "mode")
    .map(([k, v]) => `${k} = "${v}"`)
    .join("\n");
  await IOUtils.makeDirectory(omarchyDark, { createAncestors: true });
  await IOUtils.writeUTF8(PathUtils.join(omarchyDark, "colors.toml"), `mode = "dark"\n${toml}`);
  await IOUtils.makeDirectory(omarchyLight, { createAncestors: true });
  // An Omarchy light theme: no mode key, light.mode next to colors.toml.
  await IOUtils.writeUTF8(PathUtils.join(omarchyLight, "colors.toml"), toml);
  await IOUtils.writeUTF8(PathUtils.join(omarchyLight, "light.mode"), "");
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.theme.source", "omarchy"],
      ["vimma.theme.pollMs", 100],
      // A desktop that can draw transparent windows (a compositor), where Firefox rounds its
      // panels; without one it squares them itself (popup.css), as under Xvfb and headless.
      ["ui.GtkCSDTransparencyAvailable", 1],
    ],
    clear: [["vimma.theme.omarchyPath"], [APPEARANCE_PREF]],
  });
  await ThemeHost.detectOmarchy(plainHome);
  for (const [id, area] of [
    [ID, "menupanel"],
    [PINNED_ID, "navbar"],
  ]) {
    exts[id] = ExtensionTestUtils.loadExtension({
      manifest: {
        browser_specific_settings: { gecko: { id } },
        browser_action: { default_popup: "popup.html", default_area: area },
      },
      files: {
        // A page styled by prefers-color-scheme, as the password managers' popups are.
        "popup.html":
          "<!doctype html><meta charset=utf-8>" +
          "<style>body{background:#fff}@media (prefers-color-scheme: dark){body{background:#000}}" +
          "</style><p>popup</p><script src=popup.js></script>",
        "popup.js": `browser.test.sendMessage("popup-ready");`,
      },
    });
    await exts[id].startup();
  }
  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(APPEARANCE_PREF);
    await ThemeHost.detectOmarchy(realHome);
    await SpecialPowers.popPrefEnv();
    await IOUtils.remove(root, { recursive: true });
  });
});

add_task(async function the_builtin_palette_follows_the_system_and_its_fixed_appearance() {
  await system("dark");
  await TestUtils.waitForCondition(() => token("--vimma-color-scheme") === "dark", "dark");
  await assertPopupFollowsTheTheme("dark", "the built-in palette on a dark system");
  await SpecialPowers.popPrefEnv();

  await system("light");
  await TestUtils.waitForCondition(() => token("--vimma-color-scheme") === "light", "light");
  await assertPopupFollowsTheTheme("light", "the built-in palette on a light system");
  Services.prefs.setStringPref(APPEARANCE_PREF, "dark");
  await TestUtils.waitForCondition(() => token("--vimma-color-scheme") === "dark", ":theme dark");
  await assertPopupFollowsTheTheme("dark", ":theme dark on a light system");
  await SpecialPowers.popPrefEnv();

  await system("dark");
  Services.prefs.setStringPref(APPEARANCE_PREF, "light");
  await TestUtils.waitForCondition(() => token("--vimma-color-scheme") === "light", ":theme light");
  await assertPopupFollowsTheTheme("light", ":theme light on a dark system");
  Services.prefs.clearUserPref(APPEARANCE_PREF);
  await SpecialPowers.popPrefEnv();
});

add_task(async function an_omarchy_themes_mode_reaches_the_popup() {
  await system("light");
  await SpecialPowers.pushPrefEnv({ set: [["vimma.theme.omarchyPath", omarchyDark]] });
  await TestUtils.waitForCondition(() => token("--vimma-color-scheme") === "dark", "Omarchy dark");
  await assertPopupFollowsTheTheme("dark", "a dark Omarchy theme on a light system");
  await assertPopupFollowsTheTheme("dark", "the same, from a pinned button", PINNED_ID);
  await SpecialPowers.popPrefEnv();
  await SpecialPowers.popPrefEnv();

  await system("dark");
  await SpecialPowers.pushPrefEnv({ set: [["vimma.theme.omarchyPath", omarchyLight]] });
  await TestUtils.waitForCondition(
    () => token("--vimma-color-scheme") === "light",
    "Omarchy light",
  );
  await assertPopupFollowsTheTheme("light", "a light Omarchy theme (light.mode) on a dark system");
  await assertPopupFollowsTheTheme("light", "the same, from a pinned button", PINNED_ID);
  await SpecialPowers.popPrefEnv();
  await SpecialPowers.popPrefEnv();
});

add_task(async function website_appearance_is_for_web_pages_not_popups() {
  // Firefox's Settings → Website appearance decides web pages (content-color-scheme.md decision
  // 2); a popup hangs from the toolbar and follows its scheme, as in Firefox.
  await system("light");
  Services.prefs.setStringPref(APPEARANCE_PREF, "dark");
  await SpecialPowers.pushPrefEnv({
    set: [["layout.css.prefers-color-scheme.content-override", 1]],
  });
  await TestUtils.waitForCondition(() => token("--vimma-color-scheme") === "dark", ":theme dark");
  await assertPopupFollowsTheTheme("dark", ":theme dark with Website appearance Light");
  await SpecialPowers.popPrefEnv();
  Services.prefs.clearUserPref(APPEARANCE_PREF);
  await SpecialPowers.popPrefEnv();
});

// In a task of its own: ExtensionTestUtils counts an extension still running when the last task
// ends as left behind, before the cleanup functions run.
add_task(async function unload() {
  for (const ext of Object.values(exts)) await ext.unload();
});
