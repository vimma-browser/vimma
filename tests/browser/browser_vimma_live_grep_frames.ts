/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/live-grep.md, what the searched frames send and keep: replies to older
// queries, titles and markup as text, the frame cap, query and time limits, and the content
// side's matcher and workers. The rest of live grep is in browser_vimma_live_grep.ts; the
// helpers are in head_vimma_grep.ts.

"use strict";

/* global focusContent, contextOf, windowGlobalOf, waitUntil, shownNoticeText -- from head.js */
/* global docShell -- in SpecialPowers.spawn's content task scope */
/* global VimmaHost, OTHER_SITE, isOpen, rows, textOf, texts -- from head_vimma_grep.js */
/* global flagsText, scopeTitle, closedTitle, closeTitled -- from head_vimma_grep.js */
/* global closeWindowTitled, ctrlS, openFixture, reset, openGrep, type -- from head_vimma_grep.js */
/* global clearQuery, resultsSettle, setupSecondWorkspace, shownDialog -- from head_vimma_grep.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_grep.js", this);

add_task(setupSecondWorkspace);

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
