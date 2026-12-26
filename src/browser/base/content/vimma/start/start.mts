/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The start page's theme tokens (spec: docs/specs/start-page.md): the app's theme host
// (ui/theme-host.mts, spec m5-omarchy-theme) adds them and rewrites them when the Omarchy
// theme changes, so the page matches the bar. start.css falls back to vimma's dark colours until
// this runs, so the first paint already has colours.

// Reloaded, restored or reached by Back from a history entry recorded as Firefox's page (while
// vimma.startpage.newtab was off), the start page comes up under that about: URL: the docshell
// gives such a load the entry's empty result principal URI over the one StartPage.sys.mjs sets
// (nsDocShell.cpp, CreateAndConfigureRealChannelForLoadState). Replacing it from here stays in
// the parent process, so no process switch can overtake it (#863).
if (location.protocol === "about:") {
  location.replace("chrome://browser/content/vimma/start/start.html");
}

const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);
ThemeHost.attachDocument(document);

// The way to switch the built-in palette, for a first-time user (docs/specs/theme-appearance.md
// B6); left out when the colours are an Omarchy theme's, which `:theme` does not change.
const tip = document.getElementById("vimma-theme-tip");
ThemeHost.followsOmarchy().then((omarchy) => {
  if (!tip) return;
  tip.hidden = omarchy;
  tip.dataset.ready = "true";
});

// The tutorial, offered until it was opened once in the profile (docs/specs/tutor.md, behaviour 5
// and decision 5). `:tutor` is a command with no default key, so the item names the command and
// stays whatever the keymap; the tutorial sets the pref on its first draw, and an open start page
// follows it.
const { OPENED_PREF } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/tutor.mjs");
const tutorTip = document.getElementById("vimma-tutor-tip");
const drawTutorTip = (): void => {
  if (tutorTip) tutorTip.hidden = Services.prefs.getBoolPref(OPENED_PREF, false);
};
drawTutorTip();
Services.prefs.addObserver(OPENED_PREF, drawTutorTip);
window.addEventListener("unload", () => Services.prefs.removeObserver(OPENED_PREF, drawTutorTip));

// The hint's keys as config.toml binds them (a remapped prefix, an unbound key left out), the way
// the setup page draws them (stepKeys); redrawn when config.toml is read again. The page is a
// chrome:// document in the parent process, so no web page reaches the keymap through it.
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { CONFIG_READ_TOPIC } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { stepKeys } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/setup-steps.mjs",
);
const drawKeys = (): void => {
  const keymap = VimmaHost.baseKeymap();
  for (const part of document.querySelectorAll(".hint [data-action]")) {
    const key = stepKeys(keymap, (part as HTMLElement).dataset.action ?? "")[0];
    (part as HTMLElement).hidden = !key;
    const kbd = part.querySelector("kbd");
    if (key && kbd) kbd.textContent = key;
  }
};
drawKeys();
Services.obs.addObserver(drawKeys, CONFIG_READ_TOPIC);
window.addEventListener("unload", () => Services.obs.removeObserver(drawKeys, CONFIG_READ_TOPIC));

// The versions in the footer, read from the running app, never written into the page: Vimma's
// own (surfer.json displayVersion -> MOZ_APP_VERSION_DISPLAY, what `vimma --version` prints)
// and the Firefox it is built on (appinfo.version, spec m0-app-version).
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const fill = (id: string, text: string): void => {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
};
fill("vimma-version", `Vimma ${AppConstants.MOZ_APP_VERSION_DISPLAY}`);
fill("firefox-version", `Firefox ${Services.appinfo.version}`);
