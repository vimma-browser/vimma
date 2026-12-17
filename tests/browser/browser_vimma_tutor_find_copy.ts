/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, behaviour 27: lessons 9 and 10, find and copy, sent as a user would,
// tick their steps and finish their lessons. The find's match is read from the page's own
// selection, and each copy from what is pasted into the practice field, never from the clipboard.

"use strict";

/* global waitUntil, waitForMode -- from head.js */
/* global FEATURE, DONE, isPage, state, ticked, lessonInView, tidy, openTutor, hintFor,
   typeLabel -- from head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const finished = (n: number) => Services.prefs.getStringPref(DONE, "").split(",").includes(`${n}`);

/** The page's selection, as text. */
const selection = (doc: Document) => doc.getSelection()?.toString() ?? "";

/** The label `F` gives the text block `el`: the one drawn on its first line. */
async function blockLabel(el: Element) {
  EventUtils.synthesizeKey("F", { shiftKey: true });
  await waitUntil(() => VimmaHost._hints(window)?.hints.length, "the block labels are drawn");
  const hints = VimmaHost._hints(window) as HostHints;
  const r = el.getBoundingClientRect();
  const label = hints.hints.find(
    (h) =>
      h.target.rect.x >= r.x - 1 &&
      h.target.rect.x <= r.x + r.width &&
      h.target.rect.y >= r.y - 1 &&
      h.target.rect.y <= r.y + r.height,
  )?.label;
  Assert.ok(label, `${el.localName} has a block label`);
  return label as string;
}

/** `/` and `text`: keys typed before the prompt has the focus are kept for it (host/find). */
const findText = (text: string) => EventUtils.sendString(`/${text}`);

add_task(async function find_next_previous_and_cancel_tick_lesson_nine() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 9");
    await waitUntil(() => lessonInView(doc) === "9", "behaviour 1: :tutor 9 opens lesson 9");
    await waitForMode(tab.linkedBrowser, "normal");
    const lines = [...doc.querySelectorAll("#lesson-9 .tutor-match")];
    Assert.greaterOrEqual(lines.length, 2, "behaviour 27: practice lines to find on the page");

    // A word that is not the practice word ticks nothing.
    findText("winter");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => selection(doc).toLowerCase() === "winter", "enter kept the match");
    await TestUtils.waitForTick();
    Assert.deepEqual(
      ticked(doc).filter((t) => t.startsWith("9.")),
      [],
      "another word found ticks nothing",
    );
    EventUtils.synthesizeKey("KEY_Escape");

    (doc.getElementById("lesson-9") as HTMLElement).scrollIntoView({ behavior: "instant" });
    findText("marmot");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => selection(doc) === "marmot", "enter kept the match selected");
    await waitUntil(() => state().mode === "normal", "back in normal mode");
    await waitUntil(() => ticked(doc).includes("9.find"), "a match found: ticked");
    const first = doc.getSelection()?.getRangeAt(0).startContainer;

    EventUtils.synthesizeKey("n");
    await waitUntil(
      () => doc.getSelection()?.getRangeAt(0).startContainer !== first,
      "n went to the next match",
    );
    Assert.ok(!ticked(doc).includes("9.next"), "going on is not yet coming back");
    EventUtils.synthesizeKey("N", { shiftKey: true });
    await waitUntil(
      () => doc.getSelection()?.getRangeAt(0).startContainer === first,
      "N came back",
    );
    await waitUntil(() => ticked(doc).includes("9.next"), "n and N: ticked");

    findText("mar");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => selection(doc) === "", "esc: nothing stays selected");
    await waitUntil(() => ticked(doc).includes("9.clear"), "the search cancelled: ticked");
    await waitUntil(() => finished(9), "lesson 9 is finished");
    Assert.ok(isPage(tab), "the tab never left the tutorial");
  } finally {
    gBrowser.getCachedFindBar()?.close(true);
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_address_a_paragraph_and_a_word_pasted_tick_lesson_ten() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 10");
    const browser = tab.linkedBrowser;
    await waitUntil(() => lessonInView(doc) === "10", "behaviour 1: :tutor 10 opens lesson 10");
    await waitForMode(browser, "normal");
    const input = doc.querySelector("#lesson-10 input") as HTMLInputElement | null;
    Assert.ok(input?.labels?.length, "behaviour 27: a labelled field to paste into");
    const field = input as HTMLInputElement;
    const block = doc.querySelector("#lesson-10 .tutor-practice") as HTMLElement;
    Assert.ok(block, "a practice paragraph to copy");

    /** Puts the cursor in the field with f and its label, pastes and leaves it with esc. */
    const paste = async (expected: string) => {
      field.scrollIntoView({ block: "center", behavior: "instant" });
      await waitUntil(
        () => SpecialPowers.getClipboardData("text/plain").includes(expected),
        `the clipboard holds ${expected}`,
      );
      typeLabel(await hintFor(field));
      await waitUntil(() => doc.activeElement === field, "f and its label: the practice field");
      await waitUntil(() => state().mode === "insert", "insert mode");
      EventUtils.synthesizeKey("KEY_End");
      EventUtils.sendString(" ");
      EventUtils.synthesizeKey("v", { accelKey: true });
      await waitUntil(() => field.value.includes(expected), "pasted");
      EventUtils.synthesizeKey("KEY_Escape");
      await waitUntil(() => state().mode === "normal", "esc: normal mode");
    };

    // Typed by hand, part of the paragraph is not the paragraph.
    field.scrollIntoView({ block: "center", behavior: "instant" });
    typeLabel(await hintFor(field));
    await waitUntil(() => doc.activeElement === field, "f and its label: the practice field");
    await waitUntil(() => state().mode === "insert", "insert mode in the field");
    EventUtils.sendString("Element focus copies");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => state().mode === "normal", "esc: normal mode");
    Assert.deepEqual(
      ticked(doc).filter((t) => t.startsWith("10.")),
      [],
      "part of the paragraph ticks nothing",
    );

    EventUtils.synthesizeKey("y");
    EventUtils.synthesizeKey("y");
    await paste("about:vimma-tutor");
    await waitUntil(() => ticked(doc).includes("10.url"), "the address pasted: ticked");

    block.scrollIntoView({ block: "start", behavior: "instant" });
    typeLabel(await blockLabel(block));
    await waitUntil(() => state().mode === "element", "the paragraph is focused");
    EventUtils.synthesizeKey("y");
    await waitUntil(() => state().mode === "normal", "y copied it and left element focus");
    await paste("Element focus copies a whole block of text");
    await waitUntil(() => ticked(doc).includes("10.block"), "the paragraph pasted: ticked");

    // The word, selected by a find and taken into copy mode, as the lesson's note says.
    (doc.getElementById("lesson-10") as HTMLElement).scrollIntoView({ behavior: "instant" });
    findText("lantern");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => doc.getSelection()?.toString() === "lantern", "the word found");
    EventUtils.synthesizeKey("v");
    await waitUntil(() => state().mode === "visual", "v: copy mode");
    EventUtils.synthesizeKey("y");
    await waitUntil(() => state().mode === "normal", "y copied the selection");
    await paste("lantern");
    await waitUntil(() => ticked(doc).includes("10.word"), "the word pasted: ticked");
    await waitUntil(() => finished(10), "lesson 10 is finished");
    Assert.ok(isPage(tab), "the tab never left the tutorial");
  } finally {
    gBrowser.getCachedFindBar()?.close(true);
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});
