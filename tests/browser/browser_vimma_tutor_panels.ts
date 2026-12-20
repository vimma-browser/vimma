/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, behaviour 27 and decision 28: lesson 11, the side panel and
// bookmarks, sent as a user would, ticks its steps and finishes the lesson from two flags the
// window has: which of the two panels is open. Bookmarking is described, not practised, so the
// lesson leaves no bookmark behind; a click into the page closes a panel (#2483) and passes too.

"use strict";

/* global waitUntil, waitForMode -- from head.js */
/* global FEATURE, DONE, TUTOR_PAGE, isPage, state, ticked, lessonInView, tidy, openTutor -- from
   head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

const finished = (n: number) => Services.prefs.getStringPref(DONE, "").split(",").includes(`${n}`);

/** A panel of the window, open and shown: the side panel's box or the bookmarks panel's. */
const shown = (id: string) => {
  const box = document.getElementById(id);
  return !!box && !box.hidden && BrowserTestUtils.isVisible(box);
};
const sideOpen = () => shown("vimma-panel");
const bookmarksOpen = () => shown("vimma-bookmarks");

/** The side panel's highlighted row's title. */
const highlighted = () =>
  document.querySelector("#vimma-panel [role=option][aria-selected=true] .vimma-panel-title")
    ?.textContent ?? "";

/** The prefix, then `key`. */
function prefixed(key: string, mods: object = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

/** Closes a panel a failed step left open, so that the next task starts in normal mode. */
async function closePanels() {
  for (const open of [sideOpen, bookmarksOpen]) {
    if (!open()) continue;
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !open(), "the panel left open is closed");
  }
}

const ticks = (doc: Document) => ticked(doc).filter((t) => t.startsWith("11."));

/** Whether any bookmark has the tutorial's address. */
const bookmarked = async () => !!(await PlacesUtils.bookmarks.fetch({ url: TUTOR_PAGE }));

add_task(async function the_side_panel_and_the_bookmarks_panel_tick_lesson_eleven() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 11");
    await waitUntil(() => lessonInView(doc) === "11", "behaviour 1: :tutor 11 opens lesson 11");
    await waitForMode(tab.linkedBrowser, "normal");
    Assert.deepEqual(ticks(doc), [], "nothing is ticked at the start");

    prefixed("b");
    await waitUntil(sideOpen, "ctrl+b b opens the side panel");
    await waitUntil(() => state().mode === "panel", "panel mode");
    await waitUntil(() => ticks(doc).includes("11.side"), "the side panel open: ticked");
    const own = highlighted();
    Assert.ok(own, "this tab's row is highlighted");
    EventUtils.synthesizeKey("k");
    await waitUntil(() => highlighted() !== own, "k moves the highlight up");
    EventUtils.synthesizeKey("j");
    await waitUntil(() => highlighted() === own, "j brings it back to this tab");
    Assert.ok(!ticks(doc).includes("11.side-close"), "moving the highlight closes nothing");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => !sideOpen(), "enter goes to the highlighted tab and closes the panel");
    await waitUntil(() => ticks(doc).includes("11.side-close"), "the side panel closed: ticked");
    Assert.ok(isPage(gBrowser.selectedTab), "the tutorial still shows");

    prefixed("B", { shiftKey: true });
    await waitUntil(bookmarksOpen, "ctrl+b shift+b opens the bookmarks panel");
    await waitUntil(() => ticks(doc).includes("11.bookmarks"), "the bookmarks panel: ticked");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !bookmarksOpen(), "esc closes it");
    await waitUntil(
      () => ticks(doc).includes("11.bookmarks-close"),
      "the bookmarks panel closed: ticked",
    );
    await waitUntil(() => finished(11), "lesson 11 is finished");
    await waitUntil(() => state().mode === "normal", "the keys are the page's again");
    Assert.ok(isPage(tab), "the tab never left the tutorial");
    Assert.ok(!(await bookmarked()), "behaviour 27: the lesson leaves no bookmark behind");
  } finally {
    await closePanels();
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

// #2483: a click into the page closes either panel, so the lesson's checks follow the panel, not
// a key: a click passes as esc does (behaviour 11).
add_task(async function a_click_into_the_page_closes_a_panel_and_ticks_too() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 11");
    await waitUntil(() => lessonInView(doc) === "11", ":tutor 11 opens lesson 11");
    await waitForMode(tab.linkedBrowser, "normal");
    const browser = tab.linkedBrowser;

    prefixed("b");
    await waitUntil(sideOpen, "the side panel opens");
    // The bookmarks panel takes the side panel's place: the side panel is closed by it.
    prefixed("B", { shiftKey: true });
    await waitUntil(bookmarksOpen, "the bookmarks panel opens in its place");
    Assert.ok(!sideOpen(), "one of the two panels shows at a time");
    await waitUntil(
      () => ticks(doc).includes("11.side-close") && ticks(doc).includes("11.bookmarks"),
      "the side panel closed and the bookmarks panel open: both ticked",
    );
    EventUtils.synthesizeMouse(browser, 20, 20, {}, window);
    await waitUntil(() => !bookmarksOpen(), "a click into the page closes the panel");
    await waitUntil(() => finished(11), "the click finishes the lesson as esc does");
  } finally {
    await closePanels();
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_remapped_panel_key_shows_and_ticks() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  const file = PathUtils.join(PathUtils.tempDir, `vimma-tutor-panels-${Date.now()}.toml`);
  await IOUtils.writeUTF8(file, '[keys]\ntoggle_sidebar = ["prefix+y"]\n');
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", file],
      ["vimma.config.pollMs", 600000],
    ],
  });
  try {
    await ConfigHost.reload();
    const { tab, doc } = await openTutor("tutor 11");
    await waitForMode(tab.linkedBrowser, "normal");
    const step = () => doc.querySelector('#lesson-11 [data-step="side"]')?.textContent ?? "";
    Assert.stringContains(step(), "Press ctrl+b y:", "behaviour 10: the key in force");
    Assert.ok(!step().includes("ctrl+b b"), "and not the default");
    prefixed("y");
    await waitUntil(sideOpen, "the remapped key opens the side panel");
    await waitUntil(() => ticks(doc).includes("11.side"), "and ticks the step");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !sideOpen(), "esc closes it");
    await waitUntil(() => ticks(doc).includes("11.side-close"), "ticked");
  } finally {
    await closePanels();
    tidy();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await SpecialPowers.popPrefEnv();
    await IOUtils.remove(file);
  }
});
