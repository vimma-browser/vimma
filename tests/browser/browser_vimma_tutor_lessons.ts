/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, Delivery 3: lessons 2 to 4, sent as a user would, tick their steps
// and finish their lessons; lesson 3 answers open question 3, whether a field on the tutorial, a
// parent-process page, takes its tab into insert mode and out again.

"use strict";

/* global waitUntil, waitForMode, focusContent -- from head.js */
/* global FEATURE, DONE, isPage, state, ticked, lessonInView, tidy, openTutor, hintFor,
   typeLabel -- from head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

/** The tab's address fragment, `#` included, or "". */
const hashOf = (tab: MozTabbrowserTab) => new URL(tab.linkedBrowser.currentURI.spec).hash;

add_task(async function following_a_practice_link_and_going_back_ticks_lesson_two() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 2");
    await waitUntil(() => lessonInView(doc) === "2", "behaviour 1: :tutor 2 opens lesson 2");
    const links = [...doc.querySelectorAll('#lesson-2 a[href^="#tutor-target-"]')];
    Assert.greaterOrEqual(links.length, 2, "behaviour 19: practice links to places on the page");
    for (const link of links) {
      const target = doc.getElementById((link.getAttribute("href") ?? "").slice(1));
      Assert.ok(target, `${link.getAttribute("href")} leads to a place on the page`);
    }

    // A link that is not a practice link, then back: no step ticks.
    (doc.querySelector('#tutor-contents a[href="#lesson-1"]') as HTMLAnchorElement).click();
    await waitUntil(() => hashOf(tab) === "#lesson-1", "the contents link");
    EventUtils.synthesizeKey("H", { shiftKey: true });
    await waitUntil(() => hashOf(tab) !== "#lesson-1", "H went back");
    await TestUtils.waitForTick();
    Assert.deepEqual(ticked(doc), [], "no practice link was followed: nothing ticked");

    (doc.getElementById("lesson-2") as HTMLElement).scrollIntoView({ behavior: "instant" });
    const link = links[0] as HTMLAnchorElement;
    typeLabel(await hintFor(link));
    await waitUntil(() => ticked(doc).includes("2.follow"), "f and a label followed it: ticked");
    Assert.equal(
      hashOf(tab),
      link.getAttribute("href") ?? "",
      "the tab is at the link's place, on the tutorial itself",
    );
    Assert.ok(!ticked(doc).includes("2.back"), "following is not going back");

    // Another link is a step forward in the history, not back.
    (doc.querySelector('#tutor-contents a[href="#lesson-2"]') as HTMLAnchorElement).click();
    await waitUntil(() => hashOf(tab) === "#lesson-2", "another link");
    await TestUtils.waitForTick();
    Assert.ok(!ticked(doc).includes("2.back"), "a link followed is not a traversal");

    EventUtils.synthesizeKey("H", { shiftKey: true });
    await waitUntil(() => ticked(doc).includes("2.back"), "H went back: ticked");
    await waitUntil(
      () => Services.prefs.getStringPref(DONE, "").split(",").includes("2"),
      "lesson 2 is finished",
    );
    Assert.ok(isPage(tab), "the tab never left the tutorial");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function gF_on_a_practice_link_says_it_opens_only_web_links_in_a_new_tab() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { VimmaHost } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
    );
    const { tab, doc } = await openTutor("tutor 2");
    await waitUntil(() => lessonInView(doc) === "2", ":tutor 2 opens lesson 2");
    (doc.getElementById("lesson-2") as HTMLElement).scrollIntoView({ behavior: "instant" });
    const link = doc.querySelector('#lesson-2 a[href^="#tutor-target-"]') as HTMLAnchorElement;
    const before = hashOf(tab);
    const tabs = gBrowser.tabs.length;
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("F", { shiftKey: true });
    await waitUntil(() => VimmaHost._hints(window)?.hints.length, "gF's labels are drawn");
    const hints = VimmaHost._hints(window) as HostHints;
    const r = link.getBoundingClientRect();
    const c = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    const label = hints.hints.find(
      (h) =>
        c.x >= h.target.rect.x &&
        c.x <= h.target.rect.x + h.target.rect.width &&
        c.y >= h.target.rect.y &&
        c.y <= h.target.rect.y + h.target.rect.height,
    )?.label;
    Assert.ok(label, "the practice link has a gF label");
    typeLabel(label as string);
    await waitUntil(
      () =>
        document.getElementById("vimma-notice")?.textContent ===
        "gF opens only web and file links in a new tab",
      "the status bar says why gF opened nothing",
    );
    await TestUtils.waitForTick();
    Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
    Assert.equal(hashOf(tab), before, "the tutorial stayed where it was");
    Assert.ok(!ticked(doc).includes("2.follow"), "gF is not lesson 2's follow");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_practice_field_takes_the_tab_into_insert_mode_and_out_again() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 3");
    const browser = tab.linkedBrowser;
    await waitUntil(() => lessonInView(doc) === "3", "behaviour 1: :tutor 3 opens lesson 3");
    const field = doc.querySelector("#lesson-3 input") as HTMLInputElement | null;
    Assert.ok(field, "behaviour 20: a practice field on the page");
    const input = field as HTMLInputElement;
    Assert.ok(input.labels?.length, "the field has a label");
    await waitForMode(browser, "normal");

    // Open question 3: gi reaches a field on a parent-process page, and its focus is insert.
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("i");
    await waitUntil(() => doc.activeElement === input, "gi put the focus in the field");
    await waitForMode(browser, "insert");
    await waitUntil(() => state().mode === "insert", "the status bar says insert");
    EventUtils.sendString("hello");
    await waitUntil(() => input.value === "hello", "the keys type into the field");
    await waitUntil(() => ticked(doc).includes("3.type"), "a word in the field: ticked");

    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => state().mode === "normal", "esc: the status bar says normal");
    await waitUntil(() => ticked(doc).includes("3.normal"), "normal mode again: ticked");
    await waitUntil(
      () => Services.prefs.getStringPref(DONE, "").split(",").includes("3"),
      "lesson 3 is finished",
    );
    Assert.notEqual(doc.activeElement, input, "the field let go of the focus");

    // i gives the keys to the page, and esc takes them back.
    EventUtils.synthesizeKey("i");
    await waitUntil(() => state().mode === "insert", "i: insert mode");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => state().mode === "normal", "esc: normal mode");

    // f and the field's label put the focus in it too.
    typeLabel(await hintFor(input));
    await waitUntil(() => doc.activeElement === input, "the field's label focused it");
    await waitUntil(() => state().mode === "insert", "and the tab is in insert mode");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => state().mode === "normal", "esc: normal mode");
    Assert.equal(input.value, "hello", "j and k typed nothing into the field");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_address_bar_and_back_and_tutor_five_tick_lesson_four() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 4");
    await waitUntil(() => lessonInView(doc) === "4", "behaviour 1: :tutor 4 opens lesson 4");
    await waitForMode(tab.linkedBrowser, "normal");
    // Away from the tutorial, the address bar ticks nothing.
    const other = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
    await focusContent(other.linkedBrowser);
    EventUtils.synthesizeKey("I", { shiftKey: true });
    await waitUntil(() => gURLBar.focused, "the other tab's address bar has the focus");
    await TestUtils.waitForTick();
    EventUtils.synthesizeKey("KEY_Escape");
    await BrowserTestUtils.switchTab(gBrowser, tab);
    await focusContent(tab.linkedBrowser);
    // The tab opened and left is lesson 6's; lesson 4 has ticked nothing.
    Assert.deepEqual(
      ticked(doc).filter((t) => t.startsWith("4.")),
      [],
      "another tab's address bar is not the tutorial's",
    );

    EventUtils.synthesizeKey("I", { shiftKey: true });
    await waitUntil(() => gURLBar.focused, "I: the address bar has the focus");
    await waitUntil(() => ticked(doc).includes("4.urlbar"), "the address bar had it: ticked");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => document.activeElement === tab.linkedBrowser, "one esc: the page");
    await waitUntil(() => ticked(doc).includes("4.page"), "the page has it again: ticked");

    EventUtils.synthesizeKey(":", { shiftKey: true });
    EventUtils.sendString("tut");
    EventUtils.synthesizeKey("KEY_Tab");
    EventUtils.sendString(" 5");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => ticked(doc).includes("4.command"), ":tutor 5 was run: ticked");
    await waitUntil(
      () => Services.prefs.getStringPref(DONE, "").split(",").includes("4"),
      "lesson 4 is finished",
    );
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_checks_follow_the_tab_to_another_window() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  let moved: BrowserWindow | null = null;
  try {
    const { tab, doc } = await openTutor("tutor 4");
    moved = (await BrowserTestUtils.openNewBrowserWindow()) as BrowserWindow;
    const win = moved;
    const there = win.gBrowser.adoptTab(tab, { selectTab: true }) as MozTabbrowserTab;
    Assert.ok(there, "the tab moved to the other window");
    await SimpleTest.promiseFocus(win);
    Assert.equal(there.linkedBrowser.contentDocument, doc, "the page moved with its tab");
    await SimpleTest.promiseFocus(there.linkedBrowser);
    await waitUntil(() => win.document.activeElement === there.linkedBrowser, "the page's focus");
    await waitForMode(there.linkedBrowser, "normal");
    EventUtils.synthesizeKey("I", { shiftKey: true }, win);
    await waitUntil(() => win.gURLBar.focused, "I: the new window's address bar");
    await waitUntil(() => ticked(doc).includes("4.urlbar"), "the new window's focus is read");
    EventUtils.synthesizeKey("KEY_Escape", {}, win);
    await waitUntil(() => ticked(doc).includes("4.page"), "and the page's again");
  } finally {
    if (moved) await BrowserTestUtils.closeWindow(moved);
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});
