/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/live-grep.md. ctrl+b f g searches the text of the workspace's tabs as you
// type, lists each match with its tab and line, best next to the prompt at the bottom, beside a
// preview; Enter selects the tab, selects the match and scrolls it to the middle; ]q and [q step
// the results afterwards.

"use strict";

/* global focusContent, contextOf, windowGlobalOf, waitUntil, shownNoticeText -- from head.js */
/* global docShell -- in SpecialPowers.spawn's content task scope */
/* global VimmaHost, PaneViews, leaves, PAGE -- from head_vimma_grep.js */
/* global OTHER_SITE, OTHER_WS, def, ww, isOpen, rows -- from head_vimma_grep.js */
/* global textOf, texts, selectedRow, countText, flagsText -- from head_vimma_grep.js */
/* global scopeTitle, closedTitle, closeTitled -- from head_vimma_grep.js */
/* global closeWindowTitled, ctrlS, openFixture, reset -- from head_vimma_grep.js */
/* global openGrep, type, clearQuery, resultsSettle -- from head_vimma_grep.js */
/* global setupSecondWorkspace, shownDialog -- from head_vimma_grep.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_grep.js", this);

add_task(setupSecondWorkspace);

add_task(async function lists_matches_in_tab_order_best_at_the_prompt_and_cycles_scope() {
  await reset();
  ww().switchTo({ id: (def(OTHER_WS) as WorkspaceDefinition).id });
  await openFixture({ title: "Delta", t: "delta needle" });
  ww().switchTo({ id: (def("main") as WorkspaceDefinition).id });
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  await openFixture({ title: "Bravo", t: "bravo needle|bravo second needle" });
  await openFixture({ title: "Charlie", t: "charlie needle" });
  await BrowserTestUtils.switchTab(gBrowser, a);

  await openGrep();
  Assert.equal(VimmaHost.status(window).mode, "help", "a modal picker owns the keys");
  const prompt = shownDialog().querySelector(".vimma-grep-prompt") as Element;
  const results = shownDialog().querySelector(".vimma-grep-results") as Element;
  type("needle");
  await resultsSettle(4);
  Assert.deepEqual(
    texts(),
    ["alpha needle", "bravo needle", "bravo second needle", "charlie needle"],
    "the workspace's matches, in tab order, best first",
  );
  Assert.strictEqual(selectedRow(), rows()[0], "the best result is selected");
  Assert.ok((selectedRow() as Element).classList.contains("vimma-grep-selected"), "and marked");
  Assert.equal(
    (selectedRow() as Element).querySelector("mark")?.textContent,
    "needle",
    "match highlighted",
  );
  Assert.ok(
    rows()[0].getBoundingClientRect().top > rows()[3].getBoundingClientRect().top,
    "the best result is at the bottom of the list",
  );
  Assert.ok(
    prompt.getBoundingClientRect().top >= results.getBoundingClientRect().bottom - 1,
    "the prompt is below the results",
  );
  Assert.ok(
    (rows()[0].querySelector(".vimma-grep-tab") as Element).textContent.includes("Alpha"),
    "its tab",
  );
  Assert.equal(
    (rows()[2].querySelector(".vimma-grep-line") as Element).textContent,
    ":2:",
    "its line",
  );
  Assert.equal(countText(), "4 / 4", "the count");
  Assert.equal(
    (shownDialog().querySelector(".vimma-grep-query") as Element).textContent,
    "needle",
    "the query",
  );

  Assert.equal(scopeTitle(), "Scope: this workspace · ctrl+s", "the scope box names the scope");

  EventUtils.synthesizeKey("s", { ctrlKey: true });
  await resultsSettle(5);
  Assert.equal(texts().at(-1), "delta needle", "window scope adds the other workspace, after");
  Assert.equal(scopeTitle(), "Scope: this window · ctrl+s", "the scope box names the scope");

  EventUtils.synthesizeKey("s", { ctrlKey: true });
  await resultsSettle(5);
  Assert.equal(scopeTitle(), "Scope: all windows · ctrl+s", "all windows: this one alone here");

  EventUtils.synthesizeKey("s", { ctrlKey: true });
  await waitUntil(() => scopeTitle() === "Scope: all windows + closed · ctrl+s", "and closed");
  await waitUntil(() => !shownDialog().hasAttribute("busy"), "settled");

  EventUtils.synthesizeKey("s", { ctrlKey: true });
  await resultsSettle(4);
  Assert.equal(scopeTitle(), "Scope: this workspace · ctrl+s", "back to the workspace");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.ok(isOpen(), "the first Esc goes to browse mode");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.ok(!isOpen(), "the second closes");
});

add_task(async function enter_selects_the_tab_and_the_match_in_the_middle_in_normal_mode() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  const b = await openFixture({ title: "Bravo", t: "bravo needle|bravo second needle", pad: 200 });
  await BrowserTestUtils.switchTab(gBrowser, a);
  await openGrep();
  type("needle");
  await resultsSettle(3);
  EventUtils.synthesizeKey("KEY_ArrowUp");
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  Assert.equal(
    textOf(selectedRow() as Element),
    "bravo second needle",
    "up moves away from the best",
  );
  EventUtils.synthesizeKey("n", { ctrlKey: true });
  EventUtils.synthesizeKey("KEY_ArrowDown");
  EventUtils.synthesizeKey("KEY_ArrowUp");
  EventUtils.synthesizeKey("KEY_ArrowUp");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "Enter closes the picker");
  await waitUntil(() => gBrowser.selectedTab === b, "and selects the tab");
  const where = await SpecialPowers.spawn(b.linkedBrowser, [], async () => {
    await ContentTaskUtils.waitForCondition(
      () => (content.getSelection() as Selection).toString() === "needle",
      "the match is selected",
    );
    const sel = content.getSelection() as Selection;
    const middle = () => {
      const { top } = sel.getRangeAt(0).getBoundingClientRect();
      return top > content.innerHeight / 3 && top < (content.innerHeight * 2) / 3;
    };
    // Smooth scrolling takes a few frames to get there.
    await ContentTaskUtils.waitForCondition(middle, "scrolled to the middle").catch(() => {});
    const r = sel.getRangeAt(0).getBoundingClientRect();
    const controller = docShell
      .QueryInterface(Ci.nsIInterfaceRequestor)
      .getInterface(Ci.nsISelectionDisplay)
      .QueryInterface(Ci.nsISelectionController);
    return {
      line: (sel.anchorNode as Node).textContent,
      attention: controller.getDisplaySelection() === Ci.nsISelectionController.SELECTION_ATTENTION,
      top: r.top,
      height: content.innerHeight,
    };
  });
  Assert.equal(where.line, "bravo second needle", "in the chosen line");
  Assert.ok(where.attention, "shown as find shows its match");
  Assert.greater(where.top, where.height / 3, "in the middle third of the view");
  Assert.less(where.top, (where.height * 2) / 3, "in the middle third of the view");
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  Assert.equal(document.activeElement, b.linkedBrowser, "the page has focus");

  EventUtils.synthesizeKey("v");
  await waitUntil(() => VimmaHost.status(window).mode === "visual", "v enters copy mode");
  const kept = await SpecialPowers.spawn(b.linkedBrowser, [], () =>
    (content.getSelection() as Selection).toString(),
  );
  Assert.equal(kept, "needle", "with the match selected");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "back to normal");
});

add_task(async function ctrl_j_and_ctrl_k_move_as_ctrl_n_and_ctrl_p_do() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  await openFixture({ title: "Bravo", t: "bravo needle|bravo second needle" });
  await BrowserTestUtils.switchTab(gBrowser, a);
  await openGrep();
  type("needle");
  await resultsSettle(3);
  EventUtils.synthesizeKey("k", { ctrlKey: true });
  EventUtils.synthesizeKey("k", { ctrlKey: true });
  Assert.equal(
    textOf(selectedRow() as Element),
    "bravo second needle",
    "ctrl+k moves up, away from the best",
  );
  EventUtils.synthesizeKey("j", { ctrlKey: true });
  Assert.equal(
    textOf(selectedRow() as Element),
    "bravo needle",
    "ctrl+j moves down, toward the best",
  );
  Assert.equal(
    (shownDialog().querySelector(".vimma-grep-query") as Element).textContent,
    "needle",
    "neither types into the prompt",
  );
  Assert.equal(gBrowser.selectedTab, a, "nor reaches Firefox or the page");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
});

/**
 * Resolves once Enter's jump to a result is done. The picker closes as the jump begins
 * (chooseRow), which waits for its tab switch and its frame's answer and then ends the other
 * frames: a step started before that saw those ends during its own jump on the macOS runner,
 * where a tab switch takes 300 to 400 ms.
 */
async function enterJumped() {
  await waitUntil(
    () => !isOpen() && (VimmaHost._grep(window) as GrepSession).jumping === 0,
    "jumped to the first result",
  );
}

add_task(async function the_grep_list_steps_with_bracket_q_and_grep_resumes() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  const b = await openFixture({ title: "Bravo", t: "bravo needle|bravo second needle" });
  const c = await openFixture({ title: "Charlie", t: "charlie needle" });
  await BrowserTestUtils.switchTab(gBrowser, a);
  await openGrep();
  type("needle");
  await resultsSettle(4);
  EventUtils.synthesizeKey("KEY_Enter");
  await enterJumped();
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  await focusContent(a.linkedBrowser);

  type("]q");
  await waitUntil(() => gBrowser.selectedTab === b, "]q goes to the next result, in Bravo");
  Assert.equal(shownNoticeText(), "grep 2/4", "the notice says where in the list");
  await focusContent(b.linkedBrowser);
  type("]q");
  await waitUntil(() => shownNoticeText() === "grep 3/4", "the next one, in the same tab");
  const second = await SpecialPowers.spawn(b.linkedBrowser, [], async () => {
    await ContentTaskUtils.waitForCondition(
      () => (content.getSelection() as Selection).anchorNode?.textContent === "bravo second needle",
      "the second line's match",
    );
    return (content.getSelection() as Selection).toString();
  });
  Assert.equal(second, "needle", "the match is selected");
  type("]q");
  await waitUntil(() => gBrowser.selectedTab === c, "then Charlie");
  await focusContent(c.linkedBrowser);
  type("]q");
  await waitUntil(() => gBrowser.selectedTab === a, "]q wraps to the first");
  await focusContent(a.linkedBrowser);
  type("[q");
  await waitUntil(() => gBrowser.selectedTab === c, "[q wraps back to the last");

  const closed = b.linkedPanel;
  BrowserTestUtils.removeTab(b);
  Assert.ok(
    ((VimmaHost._grep(window) as GrepSession).list as NonNullable<GrepSession["list"]>).rows.every(
      (r) => r.tabId !== closed,
    ),
    "a closed tab's lines leave the grep list",
  );
  await focusContent(c.linkedBrowser);
  type("[q");
  await waitUntil(() => gBrowser.selectedTab === a, "a closed tab's results are skipped");

  await focusContent(a.linkedBrowser);
  type(":grep");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => isOpen(), ":grep alone reopens live grep");
  Assert.equal(
    (shownDialog().querySelector(".vimma-grep-query") as Element).textContent,
    "needle",
    "last query",
  );
  await resultsSettle(2);
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");

  type(":grep charlie");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => isOpen(), ":grep text opens with that query");
  await resultsSettle(1);
  Assert.deepEqual(texts(), ["charlie needle"], "and searches it");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function a_cross_site_frame_and_shadow_roots_are_searched() {
  await reset();
  const tab = await openFixture({ title: "Framed", t: "top", frame: 1, shadow: 1 });
  await openGrep();
  type("needle in");
  await resultsSettle(3);
  Assert.deepEqual(
    texts(),
    ["needle in open shadow", "needle in closed shadow", "needle in frame"],
    "open and closed shadow roots, then the frame",
  );
  const frameRow = rows()[2];
  Assert.equal(
    frameRow.querySelector(".vimma-grep-frame")?.textContent,
    "↳ example.org",
    "a frame from another site names its host",
  );
  EventUtils.synthesizeKey("KEY_ArrowUp");
  EventUtils.synthesizeKey("KEY_ArrowUp");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "jumped");
  const frame = contextOf(tab.linkedBrowser).children[0];
  const inFrame = await SpecialPowers.spawn(frame, [], async () => {
    await ContentTaskUtils.waitForCondition(
      () => (content.getSelection() as Selection).toString() === "needle in",
      "the frame's match is selected",
    );
    return content.document.hasFocus();
  });
  Assert.ok(inFrame, "and the frame has focus");

  await focusContent(tab.linkedBrowser);
  await openGrep();
  type("closed shadow");
  await resultsSettle(1);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "jumped into the closed shadow root");
  const inShadow = await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    await ContentTaskUtils.waitForCondition(
      () => (content.getSelection() as Selection).rangeCount > 0,
      "a selection",
    );
    const range = (content.getSelection() as Selection).getRangeAt(0);
    return (range.startContainer.textContent as string).slice(range.startOffset, range.endOffset);
  });
  Assert.equal(inShadow, "closed shadow", "the match in the closed shadow root is selected");
});

add_task(async function smart_case_regular_expressions_and_the_literal_fallback() {
  await reset();
  await openFixture({ title: "Case", t: "Needle upper|needle lower|neeedle long|in c++(x) code" });
  await openGrep();
  type("needle");
  await resultsSettle(2);
  Assert.deepEqual(texts(), ["Needle upper", "needle lower"], "lower case ignores case");
  clearQuery();
  type("Needle");
  await resultsSettle(1);
  Assert.deepEqual(texts(), ["Needle upper"], "a capital matches case");
  clearQuery();
  type("nee+dle");
  await resultsSettle(3);
  Assert.ok(!flagsText().includes("literal"), "a regular expression");
  clearQuery();
  type("c++(");
  await resultsSettle(1);
  Assert.ok(flagsText().includes("literal"), "an invalid one is literal, and says so");
  Assert.deepEqual(texts(), ["in c++(x) code"], "and finds the literal text");
  Assert.equal(rows()[0].querySelector("mark")?.textContent, "c++(", "the literal is marked");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function a_lazy_tab_is_listed_not_loaded_and_enter_selects_it() {
  await reset();
  const here = await openFixture({ title: "Loaded", t: "loaded needle" });
  const lazy = gBrowser.addTrustedTab(`${PAGE}?t=needle`, {
    createLazyBrowser: true,
    lazyTabTitle: "Lazy one",
    userContextId: here.userContextId,
  });
  await waitUntil(() => !lazy.linkedPanel, "a lazy tab");
  Assert.equal(gBrowser.selectedTab, here, "sanity: the loaded tab is selected");
  await openGrep();
  type("needle");
  await resultsSettle(2);
  const last = rows().at(-1) as Element;
  Assert.ok(textOf(last).includes("not loaded"), "listed as not loaded, at the far end");
  Assert.ok(
    (last.querySelector(".vimma-grep-tab") as Element).textContent.includes("Lazy one"),
    "by title",
  );
  Assert.ok(!lazy.linkedPanel, "the search did not load it");
  EventUtils.synthesizeKey("KEY_Escape");
  type("gg");
  Assert.equal(selectedRow()?.id, (rows().at(-1) as Element).id, "gg goes to the top");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => gBrowser.selectedTab === lazy, "Enter selects it");
});

add_task(async function a_changed_page_takes_the_remaining_match_or_says_it_is_gone() {
  await reset();
  const tab = await openFixture({ title: "Changing", t: "first needle|second needle" });
  await openGrep();
  type("needle");
  await resultsSettle(2);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.querySelector("p") as HTMLElement).remove();
  });
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "jumped");
  const line = await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    await ContentTaskUtils.waitForCondition(
      () => (content.getSelection() as Selection).toString() === "needle",
      "a match is selected",
    );
    return ((content.getSelection() as Selection).anchorNode as Node).textContent;
  });
  Assert.equal(line, "second needle", "the remaining match");

  await openGrep();
  type("second");
  await resultsSettle(1);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.querySelector("p") as HTMLElement).textContent = "gone";
  });
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => shownNoticeText() === "match no longer on the page", "the notice says so");
});

add_task(async function enter_on_a_tab_in_a_split_focuses_its_pane() {
  await reset();
  const a = await openFixture({ title: "Left", t: "left text" });
  const b = (await openFixture({ title: "Right", t: "right needle" })) as PaneTab;
  await BrowserTestUtils.switchTab(gBrowser, a);
  const view = PaneViews.get(window) as PaneView;
  Assert.ok(view.split("vertical", { tab: b }).ok, "split a | b");
  view.focus("left");
  await waitUntil(() => gBrowser.selectedTab === a, "the left pane has focus");
  await openGrep();
  type("right needle");
  await resultsSettle(1);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => gBrowser.selectedTab === b, "the right tab is selected");
  const focused = leaves(view.panes as Panes).find(
    (l) => l.pane === (view.panes as Panes).focus,
  )?.tab;
  Assert.equal(focused, b.linkedPanel, "and its pane has focus");
  view.close();
});

add_task(async function the_preview_shows_the_lines_around_and_hides_when_narrow() {
  await reset();
  const lines = Array.from({ length: 30 }, (_, i) => (i === 14 ? "the needle line" : `line ${i}`));
  await openFixture({ title: "Preview", t: lines.join("|") });
  await openGrep();
  type("needle");
  await resultsSettle(1);
  const preview = shownDialog().querySelector(".vimma-grep-preview") as Element;
  Assert.equal(preview.getAttribute("role"), "region", "the preview is a region");
  Assert.equal(preview.getAttribute("aria-label"), "Grep Preview", "named Grep Preview");
  await waitUntil(
    () => preview.querySelector(".vimma-grep-preview-match")?.textContent === "the needle line",
    "the matched line is highlighted",
  );
  const shown = [...preview.querySelectorAll(".vimma-grep-preview-line")].map((l) => l.textContent);
  Assert.equal(shown.length, 21, "ten lines before and after");
  Assert.equal(shown[0], "line 4", "starting ten lines above");
  Assert.equal(
    preview.querySelector(".vimma-grep-preview-match mark")?.textContent,
    "needle",
    "with the match marked",
  );
  Assert.ok(BrowserTestUtils.isVisible(preview), "shown in a wide window");

  shownDialog().style.width = "800px";
  await waitUntil(() => !BrowserTestUtils.isVisible(preview), "hidden below 900 pixels");
  EventUtils.synthesizeKey("u", { ctrlKey: true });
  await waitUntil(
    () => (shownDialog().querySelector(".vimma-grep-query") as Element).textContent === "",
    "ctrl+u clears",
  );
  shownDialog().style.width = "";
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function a_jump_that_ends_after_grep_reopens_keeps_the_new_search_frames() {
  await reset();
  await openFixture({ title: "Other", t: "second line" });
  await openFixture({ title: "Jump", t: "first needle" });
  await openGrep();
  const session = VimmaHost._grep(window) as GrepSession;
  const { ask, preview: show } = session;
  const held: (() => void)[] = [];
  let jumped = false;
  // The jump's frame answers only after grep is open again on the other tab's results, and
  // that search's preview waits for the jump to end: the order a slow content process gives.
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    const reply = ask.apply(session, args);
    if (args[2] !== "Vimma:GrepJump") return reply;
    return new Promise((resolve) => held.push(() => resolve(reply.finally(() => (jumped = true)))));
  };
  type("needle");
  await resultsSettle(1);
  session.preview = async (row: Parameters<GrepSession["preview"]>[0]) => {
    await TestUtils.waitForCondition(() => jumped, "the jump ends", 10, 500);
    await new Promise((r) => setTimeout(r, 0));
    return show.call(session, row);
  };
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => held.length > 0, "the jump is asked");
  session.ask = ask;
  await openGrep();
  type("second");
  await resultsSettle(1);
  for (const release of held) release();
  const preview = shownDialog().querySelector(".vimma-grep-preview") as Element;
  await waitUntil(
    () => preview.querySelector(".vimma-grep-preview-match")?.textContent === "second line",
    "the reopened grep's match is previewed",
  );
  session.preview = show;
  EventUtils.synthesizeKey("KEY_Escape");
});

/**
 * How many frames' texts the tab's content process holds for grep, once they are dropped or
 * after 2 seconds.
 */
function grepTextsAfterDrop(tab: MozTabbrowserTab) {
  return SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    const { GrepMatcher } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/grep-matcher.mjs",
    );
    await ContentTaskUtils.waitForCondition(() => !GrepMatcher.frames.length, "", 50, 40).catch(
      () => {},
    );
    return GrepMatcher.frames.length;
  });
}

// #419: on a slow machine a step's jump ended after grep was open again, and the step's GrepEnd
// then stopped that search's query in the frame, which listed nothing.
add_task(async function a_step_that_ends_after_grep_reopens_leaves_the_new_search_alone() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  const c = await openFixture({ title: "Charlie", t: "charlie needle" });
  await BrowserTestUtils.switchTab(gBrowser, a);
  await openGrep();
  type("needle");
  await resultsSettle(2);
  EventUtils.synthesizeKey("KEY_Enter");
  await enterJumped();
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  await focusContent(a.linkedBrowser);

  const session = VimmaHost._grep(window) as GrepSession;
  const { ask } = session;
  const held: (() => void)[] = [];
  let jumped = false;
  const endedWhileOpen: Promise<unknown>[] = [];
  // Charlie's frame answers the step's jump only once grep is open again: the order a slow
  // content process gives.
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    const reply = ask.apply(session, args);
    if (args[2] === "Vimma:GrepEnd" && session.isOpen) endedWhileOpen.push(reply);
    if (args[2] !== "Vimma:GrepJump") return reply;
    return new Promise((resolve) => held.push(() => resolve(reply.finally(() => (jumped = true)))));
  };
  try {
    type("]q");
    await waitUntil(() => held.length > 0, "the step asks Charlie's frame to select its match");
    await focusContent(c.linkedBrowser);
    type(":grep charlie");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => isOpen(), ":grep text opens with that query");
    await resultsSettle(1);
    for (const release of held) release();
    await waitUntil(() => jumped, "the step's jump ends");
    // What the step sends after its jump has been sent, and answered, by the next task.
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(endedWhileOpen);
    Assert.equal(endedWhileOpen.length, 0, "no frame is told to end while a search is open");
    const frames = await SpecialPowers.spawn(c.linkedBrowser, [], () => {
      const { GrepMatcher } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/actors/grep-matcher.mjs",
      );
      return GrepMatcher.frames.length;
    });
    Assert.equal(frames, 1, "the open search's text stays in Charlie's process");
    Assert.deepEqual(texts(), ["charlie needle"], "and its row stays listed");
  } finally {
    session.ask = ask;
  }
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  Assert.equal(await grepTextsAfterDrop(c), 0, "closing the new search ends Charlie's frame (L5)");
});

// A step's jump waits for its tab switch (TabSwitchDone, 300 to 400 ms on the macOS runner); `]q`
// pressed again meanwhile jumps at once in the tab already selected. The first step's late jump
// must not then select its own match over the newer one the notice names.
add_task(async function a_step_whose_tab_switch_ends_after_the_next_step_leaves_its_match() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  const b = await openFixture({ title: "Bravo", t: "bravo needle|bravo second needle" });
  await BrowserTestUtils.switchTab(gBrowser, a);
  await openGrep();
  type("needle");
  await resultsSettle(3);
  EventUtils.synthesizeKey("KEY_Enter");
  await enterJumped();
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  await focusContent(a.linkedBrowser);

  const session = VimmaHost._grep(window) as GrepSession;
  const { jump } = session;
  let jumps = 0;
  session.jump = async (...args: Parameters<GrepSession["jump"]>) => {
    try {
      return await jump.apply(session, args);
    } finally {
      jumps++;
    }
  };
  // Held, the first step's jump waits for its tab switch the full second.
  const hold = (e: Event) => e.stopPropagation();
  window.addEventListener("TabSwitchDone", hold, true);
  try {
    type("]q");
    await waitUntil(() => gBrowser.selectedTab === b, "]q selects Bravo");
    await focusContent(b.linkedBrowser);
    type("]q");
    await waitUntil(() => shownNoticeText() === "grep 3/3", "the next one, in Bravo");
    await waitUntil(() => jumps === 2, "both steps' jumps end");
  } finally {
    window.removeEventListener("TabSwitchDone", hold, true);
    session.jump = jump;
  }
  const line = await SpecialPowers.spawn(b.linkedBrowser, [], () => {
    const sel = content.getSelection() as Selection;
    return sel.anchorNode?.textContent ?? "";
  });
  Assert.equal(line, "bravo second needle", "the newer step's match stays selected");
  // The last notice given, shown or hidden: the check is that no older step's notice came after
  // it, and the 1 s hold above can outlast its time on screen.
  Assert.equal(
    document.getElementById("vimma-notice")?.textContent,
    "grep 3/3",
    "as the notice says",
  );
});

// #2505: the first step's tab switch ended while the next step's jump was still matching in the
// same frame, and the first step's GrepEnd then dropped that frame's text, which stopped the
// match: the newer match was never selected. The real TabSwitchDone is held and a stand-in sent
// once the next step has asked the frame, whose answer is held until the first step is done.
add_task(async function a_step_whose_tab_switch_ends_during_the_next_steps_jump_ends_nothing() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  const b = await openFixture({ title: "Bravo", t: "bravo needle|bravo second needle" });
  await BrowserTestUtils.switchTab(gBrowser, a);
  await openGrep();
  type("needle");
  await resultsSettle(3);
  EventUtils.synthesizeKey("KEY_Enter");
  await enterJumped();
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  await focusContent(a.linkedBrowser);

  const session = VimmaHost._grep(window) as GrepSession;
  const { ask, jump } = session;
  let jumps = 0;
  session.jump = async (...args: Parameters<GrepSession["jump"]>) => {
    try {
      return await jump.apply(session, args);
    } finally {
      jumps++;
    }
  };
  const held: (() => void)[] = [];
  let unanswered = 0;
  const endedDuringJump: string[] = [];
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    const name = args[2] ?? "Vimma:Grep";
    if (name === "Vimma:GrepEnd" && unanswered > 0) endedDuringJump.push(name);
    const reply = ask.apply(session, args);
    if (name !== "Vimma:GrepJump") return reply;
    unanswered++;
    return new Promise((resolve) => held.push(() => resolve(reply.finally(() => unanswered--))));
  };
  const hold = (e: Event) => e.stopPropagation();
  window.addEventListener("TabSwitchDone", hold, true);
  let next: Promise<void> | undefined;
  try {
    type("]q");
    await waitUntil(() => gBrowser.selectedTab === b, "]q selects Bravo");
    // The step `]q` runs, called at once: the first step's wait for its switch stops after
    // 1 second even while TabSwitchDone is held, and a focus round trip and keys could use it up
    // on a slow runner.
    next = session.step(1);
    await waitUntil(() => held.length === 1, "the next step asks Bravo's frame at once");
    window.removeEventListener("TabSwitchDone", hold, true);
    window.dispatchEvent(new Event("TabSwitchDone"));
    await waitUntil(() => jumps === 1, "the first step's jump ends");
    // What the first step sends after its jump.
    await new Promise((r) => setTimeout(r, 0));
    Assert.deepEqual(endedDuringJump, [], "no frame is told to end while a newer jump waits");
    for (const release of held) release();
    await next;
    Assert.equal(jumps, 2, "the next step's jump ends");
  } finally {
    window.removeEventListener("TabSwitchDone", hold, true);
    session.ask = ask;
    session.jump = jump;
  }
  Assert.equal(await grepTextsAfterDrop(b), 0, "and that step ends Bravo's frame (L5)");
  const line = await SpecialPowers.spawn(b.linkedBrowser, [], () => {
    const sel = content.getSelection() as Selection;
    return sel.anchorNode?.textContent ?? "";
  });
  Assert.equal(line, "bravo second needle", "the newer step's match is selected");
  Assert.equal(
    document.getElementById("vimma-notice")?.textContent,
    "grep 3/3",
    "as the notice says",
  );
});

// Grep opened again while Enter's jump waits for its tab switch: that jump then leaves the frame
// map to the new search, so the frames the new picker drops from it, those the grep list does
// not hold, must be told to end as they are dropped, or their pages keep the text (decision 14).
// The real TabSwitchDone is held, as in the test above, and grep opens at once.
add_task(async function grep_reopened_during_enters_jump_ends_the_frames_it_drops() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  const o = await openFixture({ title: "Other", t: "other line" });
  await openGrep();
  type("needle");
  await resultsSettle(1);
  const textsIn = (tab: MozTabbrowserTab) =>
    SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const { GrepMatcher } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/actors/grep-matcher.mjs",
      );
      return GrepMatcher.frames.length;
    });
  Assert.equal(await textsIn(o), 1, "Other's page holds its text while grep is open");

  const session = VimmaHost._grep(window) as GrepSession;
  const { ask } = session;
  const ended: CanonicalBrowsingContext[] = [];
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    if (args[2] === "Vimma:GrepEnd") ended.push(args[0]);
    return ask.apply(session, args);
  };
  const hold = (e: Event) => e.stopPropagation();
  window.addEventListener("TabSwitchDone", hold, true);
  try {
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => gBrowser.selectedTab === a, "Enter selects Alpha");
    Assert.greater(session.jumping, 0, "and its jump waits for the tab switch");
    // Called at once: the jump's wait for its switch stops after 1 second even while
    // TabSwitchDone is held.
    session.open();
    Assert.ok(isOpen(), "grep is open again");
    await waitUntil(() => session.jumping === 0, "Enter's jump ends");
    await new Promise((r) => setTimeout(r, 0));
  } finally {
    window.removeEventListener("TabSwitchDone", hold, true);
    session.ask = ask;
  }
  const { tabById } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/goto.mjs");
  const listed = (session.list?.rows ?? []).map((r) => tabById(window, r.tabId));
  Assert.ok(listed.includes(a), "the grep list holds Alpha");
  Assert.ok(!listed.includes(o), "and not Other");
  Assert.ok(
    ended.includes(contextOf(o.linkedBrowser)),
    "Other's frame, which the new search dropped, is told to end",
  );
  Assert.equal(await grepTextsAfterDrop(o), 0, "and Other's page holds no text");
  Assert.ok(
    !ended.includes(contextOf(a.linkedBrowser)),
    "Alpha's frame, which the grep list holds, is left to the new search",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  Assert.equal(await grepTextsAfterDrop(a), 0, "closing the new search ends Alpha's frame (L5)");
});

// #419: a step's jump waits for its tab switch (TabSwitchDone, at most 1 second), 300 to 400 ms
// on the macOS runner; grep opened meanwhile must keep its frame and the keyboard. Holding
// TabSwitchDone makes the jump wait the full second.
add_task(async function a_step_whose_tab_switch_ends_after_grep_reopens_stops_there() {
  await reset();
  const a = await openFixture({ title: "Alpha", t: "alpha needle" });
  const c = await openFixture({ title: "Charlie", t: "charlie needle" });
  await BrowserTestUtils.switchTab(gBrowser, a);
  await openGrep();
  type("needle");
  await resultsSettle(2);
  EventUtils.synthesizeKey("KEY_Enter");
  await enterJumped();
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  await focusContent(a.linkedBrowser);

  const session = VimmaHost._grep(window) as GrepSession;
  const { ask, jump } = session;
  const sentWhileOpen: string[] = [];
  let jumped = false;
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    const name = args[2] ?? "Vimma:Grep";
    if (session.isOpen && /^Vimma:Grep(Jump|End)$/.test(name)) sentWhileOpen.push(name);
    return ask.apply(session, args);
  };
  session.jump = async (...args: Parameters<GrepSession["jump"]>) => {
    try {
      return await jump.apply(session, args);
    } finally {
      jumped = true;
    }
  };
  const hold = (e: Event) => e.stopPropagation();
  window.addEventListener("TabSwitchDone", hold, true);
  // A focus() on the browser does not move the keyboard out of the open picker, so the call
  // itself is counted.
  const browser = c.linkedBrowser;
  let focusedWhileOpen = 0;
  browser.focus = function (...args: Parameters<typeof browser.focus>) {
    if (session.isOpen) focusedWhileOpen++;
    return Object.getPrototypeOf(browser).focus.apply(browser, args);
  };
  try {
    type("]q");
    await waitUntil(() => gBrowser.selectedTab === c, "]q selects Charlie");
    await focusContent(c.linkedBrowser);
    type(":grep charlie");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => isOpen(), ":grep text opens with that query");
    await resultsSettle(1);
    await waitUntil(() => jumped, "the step's jump stops waiting for the tab switch");
    await new Promise((r) => setTimeout(r, 0));
    Assert.deepEqual(sentWhileOpen, [], "it asks the frame nothing while the search is open");
    Assert.equal(focusedWhileOpen, 0, "nor focuses Charlie's browser while it is open");
    Assert.ok(shownDialog().contains(document.activeElement), "and the keyboard stays in grep");
    const frames = await SpecialPowers.spawn(c.linkedBrowser, [], () => {
      const { GrepMatcher } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/actors/grep-matcher.mjs",
      );
      return GrepMatcher.frames.length;
    });
    Assert.equal(frames, 1, "the open search's text stays in Charlie's process");
  } finally {
    window.removeEventListener("TabSwitchDone", hold, true);
    session.ask = ask;
    session.jump = jump;
    delete (browser as { focus?: unknown }).focus;
  }
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  Assert.equal(await grepTextsAfterDrop(c), 0, "closing the new search ends Charlie's frame (L5)");
});

add_task(async function replies_to_an_older_query_never_replace_newer_results() {
  await reset();
  await openFixture({ title: "Gen", t: "older match|newer match" });
  await openGrep();
  const session = VimmaHost._grep(window) as GrepSession;
  const ask = session.ask;
  const held: (() => void)[] = [];
  // The first query's frames answer only after the second query's.
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    const reply = ask.apply(session, args);
    if ((args[1] as { query?: string })?.query !== "older") return reply;
    return new Promise((resolve) => held.push(() => resolve(reply)));
  };
  type("older");
  await waitUntil(() => held.length > 0, "the first query is asked");
  clearQuery();
  type("newer");
  await resultsSettle(1);
  for (const release of held) release();
  await new Promise((r) => setTimeout(r, 300));
  Assert.deepEqual(texts(), ["newer match"], "the older query's late replies are dropped");
  session.ask = ask;
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function a_long_tab_title_is_cut_to_300_characters() {
  await reset();
  const title = `${"t".repeat(400)} end`;
  await openFixture({ title, t: "longtitleneedle" });
  await openGrep();
  type("longtitleneedle");
  await resultsSettle(1);
  const row = ((VimmaHost._grep(window) as GrepSession).state as NonNullable<GrepSession["state"]>)
    .rows[0];
  Assert.equal(row.title, title.slice(0, 300), "the row holds the first 300 characters");
  Assert.ok(
    (rows()[0].getAttribute("aria-label") as string).length < 400,
    "and the option's name is bounded by it",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function results_name_their_tab_and_the_count_is_announced() {
  await reset();
  await openFixture({ title: "Spoken", t: "retry budget is 3" });
  await openGrep();
  const status = shownDialog().querySelector("[role=status]") as Element;
  Assert.equal(status?.getAttribute("aria-live"), "polite", "a polite live region");
  type("zzzz");
  await waitUntil(() => status.textContent === "no matches", "no matches is announced");
  clearQuery();
  type("retry");
  await resultsSettle(1);
  await waitUntil(() => status.textContent === "1 match in 1 tab", "the count is announced");
  Assert.equal(
    rows()[0].getAttribute("aria-label"),
    "retry budget is 3, Spoken, example.com, main",
    "the option names the line, its tab, its host and its workspace",
  );
  const list = shownDialog().querySelector("[role=listbox]") as Element;
  Assert.equal(list.getAttribute("aria-activedescendant"), rows()[0].id, "the active option");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function page_text_with_markup_stays_text() {
  await reset();
  const line = 'needle <img src=x onerror="alert(1)"> <b>bold</b>';
  await openFixture({ title: "<i>Markup</i>", t: line });
  await openGrep();
  type("needle");
  await resultsSettle(1);
  // The row fits the line to its width (#1274), so it may end in an ellipsis; what it shows of
  // the markup is text, and its accessible name has the whole line.
  const shown = textOf(rows()[0]);
  Assert.ok(shown.includes("<img src=x"), `the line shows as text: ${shown}`);
  Assert.ok(line.startsWith(shown.replace(/…$/, "")), "from the line's start, the match first");
  Assert.ok(
    (rows()[0].getAttribute("aria-label") as string).startsWith(`${line}, `),
    "the accessible name has the whole line",
  );
  Assert.ok(
    (rows()[0].querySelector(".vimma-grep-tab") as Element).textContent.includes("<i>Markup</i>"),
  );
  Assert.equal(
    shownDialog().querySelectorAll("img, b, i").length,
    0,
    "no page markup in the picker",
  );
  await waitUntil(
    () => !!shownDialog().querySelector(".vimma-grep-preview-match"),
    "the preview shows the line",
  );
  Assert.equal(shownDialog().querySelectorAll("img, b, i").length, 0, "nor in the preview");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");

  // Closed rows, their preview and the preview's title are text too (L3).
  const markup = '<img src=x onerror="alert(1)"><i>gone</i> markneedle';
  await closeTitled(markup);
  await closeWindowTitled(`<b>win</b> ${markup}`);
  await openGrep();
  type("markneedle");
  ctrlS(window, 3);
  await waitUntil(() => scopeTitle().includes("closed"), "closed scope");
  await resultsSettle(2);
  Assert.equal(closedTitle(rows()[0]), markup, "a closed title shows as text");
  const body = shownDialog().querySelector(".vimma-grep-preview-body") as Element;
  // The preview fits the title to its width as it does a line (#1274), cut on the left so the
  // match stays in view: the title here only just fits the default window (#858). Whatever it
  // shows of the title is text, markup included.
  const shownTitle = () =>
    (body.querySelector(".vimma-grep-preview-match")?.textContent ?? "").replace(/^…|…$/g, "");
  await waitUntil(() => shownTitle().includes("markneedle"), "the closed tab's preview");
  Assert.ok(
    markup.includes(shownTitle()) && shownTitle().includes("</i> markneedle"),
    `the closed title shows as text: ${shownTitle()}`,
  );
  Assert.equal(
    shownDialog().querySelectorAll("img, b, i").length,
    0,
    "no markup from a closed tab",
  );
  EventUtils.synthesizeKey("KEY_ArrowUp");
  await waitUntil(
    () => body.textContent.includes("Recently closed window"),
    "the window's preview",
  );
  Assert.equal(shownDialog().querySelectorAll("img, b, i").length, 0, "nor from a closed window");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function closing_tells_every_searched_frame_to_drop_its_text() {
  await reset();
  await openFixture({ title: "Ends", t: "needle top", frame: 1 });
  await openGrep();
  const session = VimmaHost._grep(window) as GrepSession;
  const ask = session.ask;
  const asked = new Set();
  const ended = new Set();
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    const [bc, , name = "Vimma:Grep"] = args;
    if (name === "Vimma:Grep") asked.add(bc.id);
    if (name === "Vimma:GrepEnd") ended.add(bc.id);
    return ask.apply(session, args);
  };
  type("needle");
  await resultsSettle(2);
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  session.ask = ask;
  Assert.greaterOrEqual(asked.size, 2, "the page and its frame were searched");
  Assert.ok(
    [...asked].every((id) => ended.has(id)),
    "each searched frame was told to drop its text",
  );
  Assert.equal(session.state, null, "the parent keeps no rows");
});

add_task(async function white_space_the_markup_wraps_matches_one_space() {
  await reset();
  const tab = await openFixture({ title: "Wrapped", t: "wrapped\n      across   lines needle" });
  await openGrep();
  type("wrapped across lines");
  await resultsSettle(1);
  Assert.equal(textOf(rows()[0]), "wrapped across lines needle", "shown as layout shows it");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "jumped");
  const selected = await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    await ContentTaskUtils.waitForCondition(
      () =>
        (content.getSelection() as Selection).rangeCount > 0 &&
        !(content.getSelection() as Selection).isCollapsed,
      "a selection",
    );
    const range = (content.getSelection() as Selection).getRangeAt(0);
    return (range.startContainer.textContent as string).slice(range.startOffset, range.endOffset);
  });
  Assert.equal(selected, "wrapped\n      across   lines", "the selection covers the source text");
});

add_task(async function a_reply_held_past_close_still_gets_grep_end() {
  await reset();
  await openFixture({ title: "Slow", t: "needle slow" });
  await openGrep();
  const session = VimmaHost._grep(window) as GrepSession;
  const ask = session.ask;
  const held: (() => void)[] = [];
  const asked = new Set();
  const ended = new Set();
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    const [bc, , name = "Vimma:Grep"] = args;
    if (name === "Vimma:GrepEnd") ended.add(bc.id);
    const reply = ask.apply(session, args);
    if (name !== "Vimma:Grep") return reply;
    asked.add(bc.id);
    // Every frame answers only after the picker has closed.
    return new Promise((resolve) => held.push(() => resolve(reply)));
  };
  type("needle");
  await waitUntil(() => held.length >= 2, "the frames were asked");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed before any answer");
  for (const release of held) release();
  await new Promise((r) => setTimeout(r, 300));
  session.ask = ask;
  Assert.ok(
    [...asked].every((id) => ended.has(id)),
    "a frame that had not answered is told to drop its text too",
  );
});

add_task(async function frames_past_the_cap_are_not_searched() {
  await reset();
  const tab = await openFixture({ title: "Many frames", t: "top", frames: 150 });
  await waitUntil(
    () =>
      contextOf(tab.linkedBrowser).children.length === 150 &&
      contextOf(tab.linkedBrowser).children.every(
        (c: CanonicalBrowsingContext) => c.currentWindowGlobal,
      ),
    "150 frames",
  );
  await openGrep();
  type("needle frame");
  await waitUntil(() => rows().length > 0 && !shownDialog().hasAttribute("busy"), "results");
  Assert.equal(rows().length, 99, "the page and 99 frames: 100 frames a tab");
  Assert.ok(flagsText().includes("cut"), "the prompt says the search was cut");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

add_task(async function a_jump_never_reaches_a_document_the_frame_navigated_to() {
  await reset();
  const tab = await openFixture({ title: "Moving", t: "needle top", frame: 1 });
  await openGrep();
  type("needle");
  await resultsSettle(2);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "jumped to the top frame's match");
  const frame = contextOf(tab.linkedBrowser).children[0];
  const before = frame.currentWindowGlobal;
  const next = `${OTHER_SITE}?t=${encodeURIComponent("needle in frame")}&v=2`;
  await SpecialPowers.spawn(tab.linkedBrowser, [next], (url) => {
    (content.document.querySelector("iframe") as HTMLIFrameElement).src = url;
  });
  await waitUntil(
    () => !!frame.currentWindowGlobal && frame.currentWindowGlobal !== before,
    "the frame navigated",
  );
  await waitUntil(() => !windowGlobalOf(frame).isInitialDocument, "and loaded");
  await focusContent(tab.linkedBrowser);
  type("]q");
  await waitUntil(() => shownNoticeText() === "match no longer on the page", "the jump is refused");
  const selected = await SpecialPowers.spawn(frame, [], () =>
    (content.getSelection() as Selection).toString(),
  );
  Assert.equal(selected, "", "nothing is selected in the new document");
});

add_task(async function an_over_long_query_says_so_and_is_not_sent() {
  await reset();
  await openFixture({ title: "Long query", t: "needle" });
  await focusContent(gBrowser.selectedBrowser);
  const session = VimmaHost._grep(window) as GrepSession;
  const ask = session.ask;
  let sent = 0;
  session.ask = (...args: Parameters<GrepSession["ask"]>) => {
    if ((args[2] ?? "Vimma:Grep") === "Vimma:Grep") sent++;
    return ask.apply(session, args);
  };
  session.open("x".repeat(1001));
  await waitUntil(() => flagsText().includes("too long"), "the prompt says the query is too long");
  await new Promise((r) => setTimeout(r, 300));
  Assert.ok(!flagsText().includes("timed out"), "not a time-out");
  Assert.equal(sent, 0, "no frame was asked");
  session.ask = ask;
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});

/** A grep reply's `count`, undefined for a reply without one. */
const countOf = (reply: unknown) =>
  reply && typeof reply === "object" && "count" in reply ? reply.count : undefined;

/** The Vimma actor of `tab`'s top frame, after it dropped any earlier search. */
async function freshActor(tab: MozTabbrowserTab) {
  const actor = windowGlobalOf(contextOf(tab.linkedBrowser)).getActor("Vimma");
  await actor.sendQuery("Vimma:GrepEnd", {});
  return actor;
}

/**
 * A reply, or "no answer" after `ms`.
 */
function within(promise: Promise<unknown>, ms: number) {
  return Promise.race([promise, new Promise((r) => setTimeout(() => r("no answer"), ms))]);
}

add_task(async function a_frame_answers_timed_out_within_its_budget() {
  await reset();
  const tab = await openFixture({ title: "Budget", t: "needle here", long: 40 });
  const actor = await freshActor(tab);
  const t0 = performance.now();
  const reply = await within(actor.sendQuery("Vimma:Grep", { query: "(a+)+b", gen: 1 }), 5000);
  const ms = performance.now() - t0;
  Assert.equal(
    (reply as { timedOut?: boolean })?.timedOut,
    true,
    "the frame itself says it timed out",
  );
  Assert.less(ms, 1500, "within its 1-second budget, with no other query sent");
  await actor.sendQuery("Vimma:GrepEnd", {});
});

add_task(async function a_frame_drops_an_older_query() {
  await reset();
  const tab = await openFixture({ title: "Older", t: "needle here" });
  const actor = await freshActor(tab);
  const newer = await actor.sendQuery("Vimma:Grep", { query: "needle", gen: 10 });
  Assert.equal(countOf(newer), 1, "generation 10 is answered");
  const older = await actor.sendQuery("Vimma:Grep", { query: "needle", gen: 5 });
  Assert.equal(older, null, "generation 5, older than one it has seen, is dropped");
  await actor.sendQuery("Vimma:GrepEnd", {});
});

add_task(async function grep_end_resets_the_frames_generation() {
  await reset();
  const tab = await openFixture({ title: "Reset", t: "needle here" });
  const actor = await freshActor(tab);
  Assert.equal(countOf(await actor.sendQuery("Vimma:Grep", { query: "needle", gen: 10 })), 1);
  await actor.sendQuery("Vimma:GrepEnd", {});
  const next = await actor.sendQuery("Vimma:Grep", { query: "needle", gen: 1 });
  Assert.equal(countOf(next), 1, "after GrepEnd a new session's first generation is answered");
  await actor.sendQuery("Vimma:GrepEnd", {});
});

// The child hands live grep's messages to its GrepPage (actors/grep-page.mts), which reads only
// the document and window of the actor it is given: driven here with a stand-in actor.
add_task(async function the_grep_page_helper_searches_the_document_it_is_given() {
  await reset();
  const tab = await openFixture({ title: "Helper", t: "first line|a needle here|last line" });
  const seen = await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    const { GrepPage } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/grep-page.mjs",
    );
    const { GrepMatcher } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/grep-matcher.mjs",
    );
    const doc = content.document;
    const field = doc.createElement("input");
    doc.body.append(field);
    field.focus();
    const actor = {
      document: doc,
      contentWindow: content,
      browsingContext: { parent: null },
    } as unknown as JSWindowActorChild;
    const selCon = docShell
      .QueryInterface(Ci.nsIInterfaceRequestor)
      .getInterface(Ci.nsISelectionDisplay)
      .QueryInterface(Ci.nsISelectionController);
    const grep = new GrepPage(actor, {
      activeElement: () => doc.activeElement,
      editable: (el: Element) => el === field,
      selCon: () => selCon,
    });
    const before = GrepMatcher.frames.length;
    const badQuery = await grep.search({ query: "", gen: 1 });
    const badGen = await grep.search({ query: "needle", gen: -1 });
    // A search with a query and a newer generation answers (null only for those).
    const found = (await grep.search({ query: "needle", gen: 3 })) as NonNullable<
      Awaited<ReturnType<typeof grep.search>>
    >;
    const older = await grep.search({ query: "needle", gen: 2 });
    const match = found.matches[0];
    const preview = grep.preview({ start: match.start, end: match.end });
    const badPreview = grep.preview({ start: match.end, end: match.start });
    const jumped = await grep.jump({ query: "needle", ...match, text: "needle" });
    const selected = content.getSelection()?.toString();
    const blurred = doc.activeElement !== field;
    const held = GrepMatcher.frames.length - before;
    grep.end();
    const dropped = GrepMatcher.frames.length - before;
    // After end() a new session's first generation is answered again.
    const again = (await grep.search({ query: "needle", gen: 0 }))?.count;
    grep.end();
    return {
      badQuery,
      badGen,
      count: found.count,
      older,
      preview: preview && preview.lines[preview.line],
      badPreview,
      jumped,
      selected,
      blurred,
      held,
      dropped,
      again,
    };
  });
  Assert.deepEqual(
    seen,
    {
      badQuery: null,
      badGen: null,
      count: 1,
      older: null,
      preview: "a needle here",
      badPreview: null,
      jumped: true,
      selected: "needle",
      blurred: true,
      held: 1,
      dropped: 0,
      again: 1,
    },
    "searches, previews and jumps in its own document, and end() drops its text",
  );
});

add_task(async function one_worker_a_process_and_none_for_a_blank_frame() {
  await reset();
  const tab = await openFixture({ title: "Workers", t: "top", frames: 3, blank: 1 });
  await waitUntil(
    () =>
      contextOf(tab.linkedBrowser).children.length === 4 &&
      contextOf(tab.linkedBrowser).children.every(
        (c: CanonicalBrowsingContext) => c.currentWindowGlobal,
      ),
    "4 frames",
  );
  await openGrep();
  type("needle frame");
  await resultsSettle(3);
  const seen = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const { GrepMatcher } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/grep-matcher.mjs",
    );
    return { workers: GrepMatcher.workers, texts: GrepMatcher.frames.length };
  });
  Assert.equal(seen.workers, 1, "the page's frames share one worker in their process");
  Assert.equal(seen.texts, 4, "it holds the text of the page and its 3 frames, not the blank one");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "closed");
  const after = await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    const { GrepMatcher } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/grep-matcher.mjs",
    );
    await ContentTaskUtils.waitForCondition(() => GrepMatcher.workers === 0, "worker ended");
    return GrepMatcher.frames.length;
  });
  Assert.equal(after, 0, "closing the picker ends the worker and its texts");
});

// Last: before the fix, this pattern froze the page's process for good.
add_task(async function a_catastrophic_pattern_never_freezes_the_page() {
  await reset();
  const tab = await openFixture({ title: "Backtrack", t: "needle here", long: 40 });
  await openGrep();
  type("(a+)+b");
  await waitUntil(() => flagsText().includes("timed out"), "the search gives up in time");
  const answered = await Promise.race([
    SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.title),
    new Promise((r) => setTimeout(() => r(null), 3000)),
  ]);
  Assert.equal(answered, "Backtrack", "the page's process still answers");
  clearQuery();
  type("needle");
  await resultsSettle(1);
  Assert.deepEqual(texts(), ["needle here"], "and the next query finds its match");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
});
