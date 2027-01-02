/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2676. A file: folder listing follows the colour scheme web pages see, dark or light,
// like other pages with a dark mode; a local HTML file that declares no scheme of its own is
// left as its author wrote it. Spec: docs/specs/content-color-scheme.md.

"use strict";

const CONTENT_OVERRIDE_PREF = "layout.css.prefers-color-scheme.content-override";
/** The override's values (Settings → Website appearance). */
const DARK = 0;
const LIGHT = 1;

const root = PathUtils.join(PathUtils.tempDir, `vimma-dir-listing-${Date.now()}`);
const folder = PathUtils.join(root, "folder");
const page = PathUtils.join(root, "plain.html");

interface Seen {
  scheme: string;
  canvas: string;
  text: string;
}

/** The root's computed color-scheme, the canvas colour and the body's text colour in `url`. */
async function look(url: string): Promise<Seen> {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  try {
    return await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const doc = content.document;
      return {
        scheme: content.getComputedStyle(doc.documentElement).colorScheme,
        canvas: content.windowUtils.canvasBackgroundColor,
        text: content.getComputedStyle(doc.body).color,
      };
    });
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
}

/** True when the CSS colour `rgb(...)` is dark (luma under half). */
function isDark(color: string) {
  const [r, g, b] = (color.match(/\d+(\.\d+)?/g) ?? []).map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

add_task(async function setup() {
  await IOUtils.makeDirectory(folder, { createAncestors: true });
  await IOUtils.writeUTF8(PathUtils.join(folder, "notes.txt"), "notes");
  await IOUtils.writeUTF8(page, "<!DOCTYPE html><p>no colour scheme of its own</p>");
  registerCleanupFunction(() => IOUtils.remove(root, { recursive: true }));
});

add_task(async function a_folder_listing_is_dark_when_pages_see_dark() {
  await SpecialPowers.pushPrefEnv({ set: [[CONTENT_OVERRIDE_PREF, DARK]] });
  const seen = await look(PathUtils.toFileURI(folder));
  Assert.equal(seen.scheme, "light dark", "the listing declares both colour schemes");
  Assert.ok(isDark(seen.canvas), `the listing's canvas is dark: ${seen.canvas}`);
  Assert.ok(!isDark(seen.text), `its text is light: ${seen.text}`);
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_folder_listing_stays_light_when_pages_see_light() {
  await SpecialPowers.pushPrefEnv({ set: [[CONTENT_OVERRIDE_PREF, LIGHT]] });
  const seen = await look(PathUtils.toFileURI(folder));
  Assert.equal(seen.scheme, "light dark", "the listing declares both colour schemes");
  Assert.ok(!isDark(seen.canvas), `the listing's canvas is light: ${seen.canvas}`);
  Assert.ok(isDark(seen.text), `its text is dark: ${seen.text}`);
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_local_page_without_a_scheme_keeps_its_own_look() {
  await SpecialPowers.pushPrefEnv({ set: [[CONTENT_OVERRIDE_PREF, DARK]] });
  const seen = await look(PathUtils.toFileURI(page));
  Assert.equal(seen.scheme, "normal", "a plain local page gets no colour scheme from Vimma");
  Assert.ok(!isDark(seen.canvas), `its canvas stays light, as its author left it: ${seen.canvas}`);
  await SpecialPowers.popPrefEnv();
});
