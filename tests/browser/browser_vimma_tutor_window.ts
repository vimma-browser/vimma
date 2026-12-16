/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, Delivery 4: lessons 5 and 6, sent as a user would, tick their steps
// and finish their lessons from what the host's window shows (the key list, the tabs). Lesson 6
// answers open question 2, which tab shows after the practice tab closes, with tabs on either
// side of the tutorial; and the page still answers `:tutor` after its tab moved to another window.

"use strict";

/* global waitUntil, waitForMode, focusContent, runCommandLine -- from head.js */
/* global FEATURE, DONE, isPage, state, ticked, lessonInView, tidy, openTutor -- from
   head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

/** The prefix, then `key`, in `win`. */
function prefixed(key: string, mods: object = {}, win: BrowserWindow = window as BrowserWindow) {
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey(key, mods, win);
}

const finished = (n: number) => Services.prefs.getStringPref(DONE, "").split(",").includes(`${n}`);

/** Back to one tab that is not the tutorial, so that the next `:tutor` opens a new one. */
async function fresh() {
  const blank = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  for (const t of [...gBrowser.tabs]) if (t !== blank) BrowserTestUtils.removeTab(t);
  tidy();
}

add_task(async function the_key_list_opened_filtered_and_closed_ticks_lesson_five() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 5");
    await waitUntil(() => lessonInView(doc) === "5", "behaviour 1: :tutor 5 opens lesson 5");
    await waitForMode(tab.linkedBrowser, "normal");

    // A prefix cancelled with esc opens nothing.
    prefixed("KEY_Escape");
    await TestUtils.waitForTick();
    // `:tutor 5` itself is lesson 4's last step.
    const five = () => ticked(doc).filter((t) => t.startsWith("5."));
    Assert.deepEqual(five(), [], "a cancelled prefix ticks nothing");

    prefixed("?", { shiftKey: true });
    await waitUntil(() => state().mode === "help", "ctrl+b ?: the key list is open");
    await waitUntil(() => ticked(doc).includes("5.open"), "the key list opened: ticked");
    Assert.ok(!ticked(doc).includes("5.filter"), "an empty filter is no filter");

    EventUtils.synthesizeKey("/");
    EventUtils.sendString("tab");
    await waitUntil(() => ticked(doc).includes("5.filter"), "a filter typed: ticked");
    Assert.equal(
      doc.documentElement.dataset.ticked?.includes("tab "),
      false,
      "the page publishes step ids, never the filter's text",
    );

    // Esc leaves the filter, and q or esc closes the list.
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey("q");
    await waitUntil(() => state().mode === "normal", "the key list closed");
    await waitUntil(() => ticked(doc).includes("5.close"), "closed after the filter: ticked");
    await waitUntil(() => finished(5), "lesson 5 is finished");
  } finally {
    await fresh();
    await SpecialPowers.popPrefEnv();
  }
});

/**
 * Lesson 6 by keys from a tutorial with a tab on its right or none (open question 2): which tab
 * each step leaves selected, and every step ticked wherever the reader lands.
 */
async function lessonSix(right: boolean) {
  const { tab, doc } = await openTutor("tutor 6");
  // openTutor leaves the tutorial last, after a blank tab and a page: a tab after it, unselected.
  if (right) BrowserTestUtils.addTab(gBrowser, "about:blank");
  await waitUntil(() => isPage(gBrowser.selectedTab), "the tutorial is selected");
  await focusContent(tab.linkedBrowser);
  await waitForMode(tab.linkedBrowser, "normal");
  await waitUntil(() => lessonInView(doc) === "6", "behaviour 1: :tutor 6 opens lesson 6");
  const count = gBrowser.tabs.length;
  const before = [...gBrowser.tabs];

  prefixed("c");
  await waitUntil(() => gBrowser.tabs.length === count + 1, "ctrl+b c opened a tab");
  const practice = gBrowser.selectedTab;
  Assert.equal(
    gBrowser.tabs.indexOf(practice),
    gBrowser.tabs.length - 1,
    "the new tab opens at the end of the tab line",
  );
  await waitUntil(() => gURLBar.focused, "the new tab's address bar has the focus");
  await waitUntil(() => ticked(doc).includes("6.open"), "a tab opened: ticked");

  // The prefix works from the new tab's address bar.
  prefixed("p");
  await waitUntil(() => gBrowser.selectedTab !== practice, "ctrl+b p left the practice tab");
  await waitUntil(() => ticked(doc).includes("6.leave"), "the practice tab left: ticked");
  const previous = gBrowser.selectedTab;
  if (right) {
    Assert.notEqual(previous, tab, "with tabs after the tutorial, ctrl+b p shows another tab");
    Assert.equal(previous, before.at(-1) as MozTabbrowserTab, "the tab before the new one");
    await runCommandLine("tutor 6");
    await waitUntil(() => gBrowser.selectedTab === tab, ":tutor 6 comes back to the tutorial");
    // The digit keys jump to the practice tab, the last one.
    prefixed(`${gBrowser.tabs.length}`);
  } else {
    Assert.equal(previous, tab, "with the tutorial last, ctrl+b p comes back to it");
    prefixed("n");
  }
  await waitUntil(() => gBrowser.selectedTab === practice, "the practice tab again");
  await waitUntil(() => ticked(doc).includes("6.visit"), "visited again: ticked");

  prefixed("X", { shiftKey: true });
  await waitUntil(() => !practice.isConnected, "ctrl+b X closed it");
  await waitUntil(() => ticked(doc).includes("6.close"), "the practice tab closed: ticked");
  await waitUntil(() => finished(6), "lesson 6 is finished");
  Assert.equal(gBrowser.tabs.length, count, "no practice tab is left behind (behaviour 12)");
  return { tab, shown: gBrowser.selectedTab, before };
}

add_task(async function lesson_six_with_the_tutorial_last_comes_back_to_it() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, shown } = await lessonSix(false);
    Assert.equal(shown, tab, "open question 2: the closed last tab passes the view to its left");
  } finally {
    await fresh();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function lesson_six_with_tabs_after_the_tutorial_lands_on_one_of_them() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, shown, before } = await lessonSix(true);
    Assert.notEqual(shown, tab, "open question 2: the view passes to the tab on the left");
    Assert.equal(
      shown,
      before.at(-1) as MozTabbrowserTab,
      "which is the reader's last tab, not the tutorial",
    );
  } finally {
    await fresh();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_tab_of_another_workspace_or_window_ticks_nothing() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  let other: BrowserWindow | null = null;
  try {
    const { doc } = await openTutor("tutor 6");
    other = (await BrowserTestUtils.openNewBrowserWindow()) as BrowserWindow;
    const win = other;
    await SimpleTest.promiseFocus(win);
    const opened = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, "about:blank");
    await BrowserTestUtils.switchTab(win.gBrowser, win.gBrowser.tabs[0] as MozTabbrowserTab);
    BrowserTestUtils.removeTab(opened);
    await TestUtils.waitForTick();
    Assert.deepEqual(ticked(doc), [], "another window's tabs are not the tutorial's");
  } finally {
    if (other) await BrowserTestUtils.closeWindow(other);
    await fresh();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function tutor_reaches_the_page_after_its_tab_moved_to_another_window() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  let moved: BrowserWindow | null = null;
  try {
    const { tab, doc } = await openTutor("tutor 1");
    moved = (await BrowserTestUtils.openNewBrowserWindow()) as BrowserWindow;
    const win = moved;
    const there = win.gBrowser.adoptTab(tab, { selectTab: true }) as MozTabbrowserTab;
    await SimpleTest.promiseFocus(win);
    Assert.equal(there.linkedBrowser.contentDocument, doc, "the page moved with its tab");
    await runCommandLine("tutor 3", win);
    await waitUntil(() => lessonInView(doc) === "3", ":tutor 3 scrolls the moved page");
    Assert.equal(
      [...win.gBrowser.tabs].filter(isPage).length,
      1,
      "the moved page was selected, not a second one opened",
    );
  } finally {
    if (moved) await BrowserTestUtils.closeWindow(moved);
    await fresh();
    await SpecialPowers.popPrefEnv();
  }
});
