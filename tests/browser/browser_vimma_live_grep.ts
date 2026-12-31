/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/live-grep.md. ctrl+b f g searches the text of the workspace's tabs as you
// type, lists each match with its tab and line, best next to the prompt at the bottom, beside a
// preview; Enter selects the tab, selects the match and scrolls it to the middle; ]q and [q step
// the results afterwards. The overlapping jumps and steps are in browser_vimma_live_grep_races.ts,
// what the searched frames send and keep in browser_vimma_live_grep_frames.ts.

"use strict";

/* global focusContent, contextOf, waitUntil, shownNoticeText -- from head.js */
/* global docShell -- in SpecialPowers.spawn's content task scope */
/* global VimmaHost, PaneViews, leaves, PAGE -- from head_vimma_grep.js */
/* global OTHER_WS, def, ww, isOpen, rows -- from head_vimma_grep.js */
/* global textOf, texts, selectedRow, countText, flagsText -- from head_vimma_grep.js */
/* global scopeTitle -- from head_vimma_grep.js */
/* global openFixture, reset -- from head_vimma_grep.js */
/* global openGrep, type, clearQuery, resultsSettle -- from head_vimma_grep.js */
/* global setupSecondWorkspace, shownDialog, enterJumped -- from head_vimma_grep.js */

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
