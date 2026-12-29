/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/live-grep.md, the jumps and steps that end while the next one runs: Enter
// or ]q waits for its tab switch and its frame's answer, and grep may open again meanwhile. The
// rest of live grep is in browser_vimma_live_grep.ts; the helpers are in head_vimma_grep.ts.

"use strict";

/* global focusContent, contextOf, waitUntil, shownNoticeText -- from head.js */
/* global VimmaHost, isOpen, texts, openFixture, reset, openGrep, type -- from head_vimma_grep.js */
/* global resultsSettle, setupSecondWorkspace, shownDialog -- from head_vimma_grep.js */
/* global enterJumped -- from head_vimma_grep.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_grep.js", this);

add_task(setupSecondWorkspace);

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
