/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/firefox-surfaces-theme.md. What shows behind a tab's page until the page paints
// (Firefox's --tabpanel-background-color on .browserContainer, content-area.css) is the theme's
// `background`, not Firefox's near-white or grey: Firefox picks those from its own content
// scheme, which a desktop that reports light keeps light under a dark Vimma theme. It follows a
// theme change live, `[theme.colors] background`, and private windows, whose first tab is the
// start page.

"use strict";

const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);

const APPEARANCE_PREF = "vimma.theme.appearance";
const BASE = {
  source: "omarchy" as const,
  name: "vimma",
  font: "monospace",
  colors: {},
};
/** A background no built-in palette has, so a match cannot be a coincidence. */
const OWN_BACKGROUND = "#2a1b3d";
/** Firefox's own backdrop, light and dark (content-area.css). */
const FIREFOX_LIGHT = "rgb(249, 249, 251)";
const FIREFOX_DARK = "rgb(43, 42, 51)";

/** "#rrggbb" → "rgb(r, g, b)", as getComputedStyle reports it. */
function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** The theme's `background` in `win`, as getComputedStyle reports a colour. */
const themeBackground = (win: Window) =>
  rgb(win.getComputedStyle(win.document.documentElement).getPropertyValue("--vimma-bg").trim());

/** What shows behind the selected tab's page in `win` before the page paints. */
function backdrop(win: BrowserWindow) {
  const container = win.gBrowser.selectedBrowser.closest(".browserContainer") as Element;
  return win.getComputedStyle(container).backgroundColor;
}

/** Waits up to 5 s for the backdrop to be `expected`, then asserts it. */
async function waitForBackdropOf(win: BrowserWindow, expected: () => string, msg: string) {
  await TestUtils.waitForCondition(() => backdrop(win) === expected(), msg, 50, 100).catch(
    () => {},
  );
  Assert.equal(backdrop(win), expected(), msg);
}

const waitForBackdrop = (win: BrowserWindow, msg: string) =>
  waitForBackdropOf(win, () => themeBackground(win), msg);

add_task(async function setup() {
  // A desktop that reports light: Firefox's own backdrop is then its near-white.
  await SpecialPowers.pushPrefEnv({
    set: [["ui.systemUsesDarkTheme", 0]],
    clear: [[APPEARANCE_PREF]],
  });
  registerCleanupFunction(async () => {
    ThemeHost.setConfig(BASE);
    Services.prefs.clearUserPref(APPEARANCE_PREF);
    await SpecialPowers.popPrefEnv();
  });
});

add_task(async function a_dark_theme_on_a_light_desktop_has_its_own_backdrop() {
  Services.prefs.setStringPref(APPEARANCE_PREF, "dark");
  await waitForBackdrop(window, "dark theme, light desktop: the theme's background");
  Assert.notEqual(backdrop(window), FIREFOX_LIGHT, "not Firefox's near-white");

  const dark = themeBackground(window);
  Services.prefs.setStringPref(APPEARANCE_PREF, "light");
  await TestUtils.waitForCondition(() => themeBackground(window) !== dark, "the theme turns light");
  await waitForBackdrop(window, "switched live to light: the light background");
  Assert.notEqual(backdrop(window), FIREFOX_LIGHT, "the theme's light, not Firefox's");

  Services.prefs.setStringPref(APPEARANCE_PREF, "dark");
  await waitForBackdrop(window, "and back to dark, live");
  Assert.equal(backdrop(window), dark, "the same dark background as before");
});

add_task(async function a_light_theme_on_a_dark_desktop_has_its_own_backdrop() {
  await SpecialPowers.pushPrefEnv({ set: [["ui.systemUsesDarkTheme", 1]] });
  try {
    Services.prefs.setStringPref(APPEARANCE_PREF, "light");
    await waitForBackdrop(window, "light theme, dark desktop: the theme's background");
    Assert.notEqual(backdrop(window), FIREFOX_DARK, "not Firefox's grey");
  } finally {
    Services.prefs.clearUserPref(APPEARANCE_PREF);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_backdrop_follows_the_configured_background() {
  ThemeHost.setConfig({
    ...BASE,
    appearance: "dark" as const,
    colors: { background: OWN_BACKGROUND },
  });
  await waitForBackdropOf(window, () => rgb(OWN_BACKGROUND), "[theme.colors] background");
  ThemeHost.setConfig(BASE);
});

add_task(async function a_new_tab_and_a_private_window_have_it_too() {
  Services.prefs.setStringPref(APPEARANCE_PREF, "dark");
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  await waitForBackdrop(window, "a new tab");
  gBrowser.removeTab(tab);

  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await waitForBackdrop(win, "a private window: the theme's, not Firefox's private backdrop");
  } finally {
    await BrowserTestUtils.closeWindow(win);
    Services.prefs.clearUserPref(APPEARANCE_PREF);
  }
});
