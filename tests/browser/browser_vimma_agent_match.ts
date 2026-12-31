/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-act-by-match.md, deliveries 2 and 3 (behaviours 1 to 12; security.md
// M129). `agent-activate`, `agent-fill`, `agent-press` and `agent-hover` take `match`, words and a
// kind, in place of a label: Vimma searches the page as a `vimma_elements` list with that query
// and kind would, acts only when exactly one element matches, and the matched step is then the
// labelled one, with every refusal and question a label would get.

"use strict";

/* global waitUntil, question -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_match.html`;

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** MCP on, and a tab of the fixture in the agent workspace. */
async function setUp() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** A connection with a grant for the session, given by the question of its first call. */
async function granted(tab: MozTabbrowserTab) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-tabs", {});
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_tabs runs: ${r.error?.message}`);
  return { c, tab: idOf(tab) };
}

/** A reply's result, read as the test reads it. */
const resultOf = (r: { result?: unknown }) => r.result as MatchAnswer;

/**
 * What a call with a match answers beyond its step's result: what it matched, or, for several
 * matches, the count (ctl/agent-page-commands.mts, AgentStepAnswer).
 */
type MatchAnswer = {
  matched: { labels: string[]; elements: string };
  ambiguous: { count: number; complete?: false; elements?: string; field?: number };
};

/** The buttons the page saw clicked, in order. */
const clicked = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => [...(content.wrappedJSObject.clicked ?? [])]);

/** A field's value on the page. */
const fieldValue = (tab: MozTabbrowserTab, id: string) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [id],
    (which: string) => (content.document.getElementById(which) as HTMLInputElement).value,
  );

/** The labelled lines of a list inside the delimiters. */
const lines = (wrapped: string) =>
  wrapped
    .split("\n")
    .slice(1, -1)
    .map((l) => JSON.parse(l))
    .filter((e) => "label" in e);

const button = (query: string) => ({ query, kind: "button" });

addTidyTask(async function activate_by_match_clicks_the_one_button() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  // A list first, whose labels the match then replaces (behaviour 11).
  const list = await c.call("agent-elements", { tab: id });
  const notes = lines(list.result.elements).find(
    (e) => e.caption === "Notes" || e.text === "Notes",
  );
  Assert.ok(notes, "the list names the notes field");
  const start = Date.now();
  const r = await c.call("agent-activate", { tab: id, match: button("subscribe") });
  Assert.ok(r.ok, `the match runs: ${r.error?.message}`);
  const matched = resultOf(r).matched;
  Assert.equal(matched.labels.length, 1, "one label");
  const [line] = lines(matched.elements);
  Assert.equal(line.text, "Subscribe", "the matched element's line, inside the delimiters");
  Assert.equal(line.label, matched.labels[0], "with its label");
  // match_ignores_a_hidden_duplicate: the hidden twin is no second match.
  Assert.deepEqual(await clicked(tab), ["sub"], "the one visible Subscribe was clicked");
  // a_match_is_a_row_in_the_log_with_its_words: the row names the element and the words.
  const row = AgentGate.log.find(
    (e: GateLogRow) => e.at >= start && e.tool === "vimma_activate" && e.outcome === "grant",
  );
  Assert.ok(row, "the click is a row of :mcp log");
  Assert.ok(
    String(row?.detail).includes(`${matched.labels[0]} button "Subscribe"`) &&
      String(row?.detail).includes('match button "subscribe"'),
    `the row names the element and the match's words: ${row?.detail}`,
  );
  // Behaviour 11: the list's labels were replaced by the match's one.
  const old = await c.call("agent-fill", {
    tab: id,
    fields: [{ label: notes.label, value: "x" }],
  });
  Assert.ok(
    !old.ok || notes.label === matched.labels[0],
    "a label of the list before the match no longer names an element",
  );
});

addTidyTask(async function an_ambiguous_match_acts_on_nothing_and_gives_the_candidates() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const r = await c.call("agent-activate", { tab: id, match: button("add to basket") });
  Assert.ok(r.ok, "a result, which vimma-ctl words as a refusal");
  const a = resultOf(r).ambiguous;
  Assert.equal(a.count, 2, "two matched");
  Assert.ok(!("complete" in a), "the search covered the page");
  const candidates = lines(a.elements ?? "");
  Assert.deepEqual(
    candidates.map((e) => e.text),
    ["Add to basket", "Add to basket"],
    "both, as a list",
  );
  Assert.ok(!("loading" in resultOf(r)), "nothing of a step");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
  // Behaviour 6: the candidates' labels work as any list's.
  const second = await c.call("agent-activate", { tab: id, label: candidates[1].label });
  Assert.ok(second.ok, `the candidate's label clicks: ${second.error?.message}`);
  Assert.deepEqual(await clicked(tab), ["add2"], "the second one");
});

// M129, decision 25: a connection the user has not allowed is asked before the page is searched,
// in the match's own words, and a no tells it nothing of the page: no count, no candidates.
addTidyTask(async function an_unallowed_match_is_asked_before_the_search() {
  const tab = await setUp();
  const c = await connectAgent("example-agent", { track: clients });
  const click = c.request("agent-activate", { tab: idOf(tab), match: button("add to basket") });
  const q = await question();
  const shown = JSON.stringify(q.what);
  Assert.ok(shown.includes('match button \\"add to basket\\"'), `the words are asked: ${shown}`);
  Assert.ok(!/"label"\s*:\s*"[a-z]/.test(shown), `no element is named yet: ${shown}`);
  AgentGate.answer(q.id, { kind: "deny" });
  const r = await c.response(click);
  Assert.ok(!r.ok, "denied");
  Assert.ok(!("result" in r) || r.result === undefined, "no result, so no count");
  Assert.ok(
    !/\b2\b|match|basket/i.test(r.error?.message ?? ""),
    `nothing of the page: ${r.error?.message}`,
  );
  Assert.equal(AgentGate.waiting.length, 0, "one question");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

// Behaviour 6: a connection allowed one call at a time gets the count after its yes, and no
// candidate lines, since no list of the page was allowed.
addTidyTask(async function ambiguous_match_without_a_grant_returns_no_lines() {
  const tab = await setUp();
  const c = await connectAgent("example-agent", { track: clients });
  const click = c.request("agent-activate", { tab: idOf(tab), match: button("add to basket") });
  AgentGate.answer((await question()).id, { kind: "once" });
  const r = await c.response(click);
  Assert.ok(r.ok, `answered: ${r.error?.message}`);
  Assert.deepEqual(resultOf(r).ambiguous, { count: 2 }, "the count and no candidate lines");
  Assert.equal(AgentGate.waiting.length, 0, "nothing more was asked");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

// M129: the labels a match binds are no list the user allowed, so a connection asked one call at a
// time still gets no candidate lines after a match that found one element, whatever became of
// its step.
addTidyTask(async function a_match_s_labels_do_not_let_an_unasked_connection_list_the_page() {
  const tab = await setUp();
  const c = await connectAgent("example-agent", { track: clients });
  const click = c.request("agent-activate", { tab: idOf(tab), match: button("subscribe") });
  // The search is allowed, then the click on what it found is not.
  AgentGate.answer((await question()).id, { kind: "once" });
  await waitUntil(
    () =>
      AgentGate.waiting.length > 0 &&
      JSON.stringify(AgentGate.waiting[0].what).includes("Subscribe"),
    "the click is asked with its element",
  );
  AgentGate.answer((await question()).id, { kind: "deny" });
  const denied = await c.response(click);
  Assert.ok(!denied.ok, "the click was denied");
  const again = c.request("agent-activate", { tab: idOf(tab), match: button("add to basket") });
  AgentGate.answer((await question()).id, { kind: "once" });
  const r = await c.response(again);
  Assert.ok(r.ok, `answered: ${r.error?.message}`);
  Assert.deepEqual(resultOf(r).ambiguous, { count: 2 }, "the count and no candidate lines");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

addTidyTask(async function no_match_is_refused_with_the_wait_and_list_steps() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const r = await c.call("agent-activate", { tab: id, match: button("checkout") });
  Assert.ok(!r.ok, "refused");
  Assert.equal(
    r.error?.message,
    'no button matches "checkout" on the page at example.com: call vimma_wait with query if ' +
      "the page is still drawing, or vimma_elements to see what is there",
  );
});

// Decision 26: a region is listed for its image and nothing acts on one, so a match of kind
// region is refused before the page is searched or anything is asked.
addTidyTask(async function a_match_of_kind_region_is_refused_with_the_kinds_that_act() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const region = { query: "sales", kind: "region" };
  const r = await c.call("agent-activate", { tab: id, match: region });
  Assert.ok(!r.ok, "refused");
  Assert.equal(
    r.error?.message,
    "match kind region names a figure, a table or an image, which nothing acts on: give a kind " +
      "of what can be acted on, one of link, button, field, checkbox, radio, select, click, " +
      "hover, option, tab, menuitem, slider, widget",
  );
  const fill = await c.call("agent-fill", { tab: id, fields: [{ match: region, value: "x" }] });
  Assert.ok(!fill.ok, "a fill entry is refused too");
  Assert.ok(/^args\.fields\[0\]\.match kind region names/.test(fill.error?.message ?? ""));
  Assert.equal(AgentGate.waiting.length, 0, "nothing is asked");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

addTidyTask(async function match_reaches_an_offscreen_element() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const r = await c.call("agent-activate", { tab: id, match: button("load more results") });
  Assert.ok(r.ok, `the match runs: ${r.error?.message}`);
  Assert.deepEqual(await clicked(tab), ["more"], "the button below the screen was clicked");
});

addTidyTask(async function match_never_reads_a_value() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const r = await c.call("agent-fill", {
    tab: id,
    fields: [{ match: { query: "marmalade", kind: "field" }, value: "jam" }],
  });
  Assert.ok(!r.ok, "a value is never compared");
  Assert.ok(r.error?.message.startsWith('no field matches "marmalade"'), r.error?.message);
  Assert.equal(await fieldValue(tab, "notes"), "marmalade", "the field is as it was");
});

addTidyTask(async function fill_by_match_sets_no_field_when_one_is_ambiguous() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const r = await c.call("agent-fill", {
    tab: id,
    fields: [
      { match: { query: "search the shop", kind: "field" }, value: "oat" },
      { match: { query: "name", kind: "field" }, value: "Ada" },
    ],
  });
  Assert.ok(r.ok, "a result, which vimma-ctl words as a refusal");
  const a = resultOf(r).ambiguous;
  Assert.equal(a.count, 2, "first and last name");
  Assert.equal(a.field, 1, "the second field's match");
  Assert.equal(await fieldValue(tab, "q"), "", "the first field, which matched, was not set");
  const filling = c.request("agent-fill", {
    tab: id,
    fields: [
      { match: { query: "search the shop", kind: "field" }, value: "oat" },
      { match: { query: "notes", kind: "field" }, value: "jam" },
    ],
  });
  // A fill with text asks, as with labels.
  AgentGate.answer((await question()).id, { kind: "once" });
  const ok = await c.response(filling);
  Assert.ok(ok.ok, `two unique matches fill: ${ok.error?.message}`);
  Assert.equal(resultOf(ok).matched.labels.length, 2, "a label for each");
  Assert.equal(await fieldValue(tab, "q"), "oat");
  Assert.equal(await fieldValue(tab, "notes"), "jam");
});

addTidyTask(async function match_on_a_password_field_is_refused() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const r = await c.call("agent-fill", {
    tab: id,
    fields: [{ match: { query: "password", kind: "field" }, value: "hunter2" }],
  });
  Assert.ok(!r.ok, "refused");
  Assert.ok(
    /is a password field; Vimma never fills it/.test(r.error?.message ?? ""),
    r.error?.message,
  );
  Assert.equal(await fieldValue(tab, "pw"), "", "never filled");
});

addTidyTask(async function match_on_a_pay_button_is_refused_as_a_payment_step() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const card = content.document.createElement("input");
    card.autocomplete = "cc-number";
    card.setAttribute("aria-label", "Card number");
    content.document.getElementById("paynow")?.before(card);
  });
  const r = await c.call("agent-activate", { tab: id, match: button("pay now") });
  Assert.ok(!r.ok, "refused");
  Assert.ok(
    /is a payment step, and Vimma never lets an agent pay/.test(r.error?.message ?? ""),
    r.error?.message,
  );
  Assert.equal(AgentGate.waiting.length, 0, "refused before anything is asked");
});

addTidyTask(async function match_on_a_submit_with_text_asks_under_a_grant() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const typing = c.request("agent-fill", {
    tab: id,
    fields: [{ match: { query: "message", kind: "field" }, value: "hello there" }],
  });
  AgentGate.answer((await question()).id, { kind: "once" });
  const filled = await c.response(typing);
  Assert.ok(filled.ok, `the text is typed: ${filled.error?.message}`);
  const sent = c.request("agent-activate", { tab: id, match: button("send message") });
  const q = await question();
  Assert.equal(q.tool, "vimma_activate", "the send asks, also under the grant");
  AgentGate.answer(q.id, { kind: "deny" });
  const r = await c.response(sent);
  Assert.ok(!r.ok && r.error?.code === "denied", "denied, so nothing was sent");
  Assert.equal(tab.linkedBrowser.currentURI.spec, PAGE, "the page did not move");
});

addTidyTask(async function a_match_counts_against_the_list_rate() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  for (let i = 0; i < 30; i++) {
    const r = await c.call("agent-elements", { tab: id, kinds: ["button"] });
    Assert.ok(r.ok, `list ${i + 1} runs`);
  }
  const r = await c.call("agent-activate", { tab: id, match: button("subscribe") });
  Assert.ok(!r.ok, "refused");
  Assert.equal(r.error?.reason, "busy", "as a list past its rate");
  Assert.ok(/vimma_elements calls/.test(r.error?.message ?? ""), r.error?.message);
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

/** The keys the page saw, as `id:key`, and the buttons it saw hovered, in order. */
const keysSeen = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => [...(content.wrappedJSObject.keys ?? [])]);
const hoveredSeen = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => [...(content.wrappedJSObject.hovered ?? [])]);

// Delivery 3: vimma_press and vimma_hover take a match as a click does (decision 13).
addTidyTask(async function press_by_match_sends_its_key_to_the_one_field() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const start = Date.now();
  const r = await c.call("agent-press", {
    tab: id,
    match: { query: "search the shop", kind: "field" },
    key: "ArrowDown",
  });
  Assert.ok(r.ok, `the match runs: ${r.error?.message}`);
  const matched = resultOf(r).matched;
  Assert.equal(
    lines(matched.elements)[0].caption ?? lines(matched.elements)[0].text,
    "Search the shop",
  );
  Assert.deepEqual(await keysSeen(tab), ["q:ArrowDown"], "the key reached the one field");
  const row = AgentGate.log.find(
    (e: GateLogRow) => e.at >= start && e.tool === "vimma_press" && e.outcome === "grant",
  );
  Assert.ok(
    String(row?.detail).includes(`ArrowDown on ${matched.labels[0]}`) &&
      String(row?.detail).includes('match field "search the shop"'),
    `the row names the key, the element and the match's words: ${row?.detail}`,
  );
});

addTidyTask(async function hover_by_match_hovers_the_one_button() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const r = await c.call("agent-hover", { tab: id, match: button("subscribe") });
  Assert.ok(r.ok, `the match runs: ${r.error?.message}`);
  Assert.equal(lines(resultOf(r).matched.elements)[0].text, "Subscribe");
  Assert.deepEqual(await hoveredSeen(tab), ["sub"], "the one visible Subscribe was hovered");
  const released = await c.call("agent-hover", { tab: id, release: true });
  Assert.ok(released.ok, `a release still takes no match: ${released.error?.message}`);
});

addTidyTask(async function an_ambiguous_press_or_hover_acts_on_nothing() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  const press = await c.call("agent-press", {
    tab: id,
    match: button("add to basket"),
    key: "Enter",
  });
  Assert.ok(press.ok, "a result, which vimma-ctl words as a refusal");
  Assert.equal(resultOf(press).ambiguous.count, 2, "two matched");
  const hover = await c.call("agent-hover", { tab: id, match: button("add to basket") });
  Assert.ok(hover.ok, "a result, which vimma-ctl words as a refusal");
  Assert.equal(resultOf(hover).ambiguous.count, 2, "two matched");
  Assert.deepEqual(await keysSeen(tab), [], "no key was sent");
  Assert.deepEqual(await hoveredSeen(tab), [], "nothing was hovered");
});

addTidyTask(async function a_press_by_match_on_a_page_that_pays_is_refused() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const card = content.document.createElement("input");
    card.autocomplete = "cc-number";
    card.setAttribute("aria-label", "Card number");
    content.document.getElementById("paynow")?.before(card);
  });
  const r = await c.call("agent-press", { tab: id, match: button("pay now"), key: "Enter" });
  Assert.ok(!r.ok, "refused");
  Assert.ok(
    /is a payment step, and Vimma never lets an agent pay/.test(r.error?.message ?? ""),
    r.error?.message,
  );
  Assert.equal(AgentGate.waiting.length, 0, "refused before anything is asked");
});

// Decision 18: a page still loading may not hold its second match yet. A match right after an
// open, which returns once the page is shown, waits for the load and then counts both buttons.
addTidyTask(async function a_match_after_an_open_waits_for_the_page_to_load() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  // An address the agent writes on a site the task has not used asks once (M95).
  const opening = c.request("agent-open", {
    url: `${DIR}file_vimma_agent_match_slow.sjs`,
    tab: id,
  });
  AgentGate.answer((await question()).id, { kind: "once" });
  const opened = await c.response(opening);
  Assert.ok(opened.ok, `opened: ${opened.error?.message}`);
  const r = await c.call("agent-activate", { tab: id, match: button("add to basket") });
  Assert.ok(r.ok, `a result, which vimma-ctl words as a refusal: ${r.error?.message}`);
  Assert.equal(resultOf(r).ambiguous?.count, 2, "both buttons, the late one too");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

/** The slow page, opened in the agent tab under the grant; the match's wait is then under way. */
async function openSlow(c: Awaited<ReturnType<typeof granted>>["c"], id: string, query = "") {
  const opening = c.request("agent-open", {
    url: `${DIR}file_vimma_agent_match_slow.sjs${query}`,
    tab: id,
  });
  AgentGate.answer((await question()).id, { kind: "once" });
  const opened = await c.response(opening);
  Assert.ok(opened.ok, `opened: ${opened.error?.message}`);
}

// M8 and decision 18: the question names the page the call was made on, so a page that moved
// during the wait is refused, never searched in its place.
addTidyTask(async function a_page_that_moves_during_the_wait_is_refused() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  await openSlow(c, id, "?moves");
  const r = await c.call("agent-activate", { tab: id, match: button("add to basket") });
  Assert.ok(!r.ok, "refused");
  Assert.ok(
    /the page changed while the match was searched for/.test(r.error?.message ?? ""),
    r.error?.message,
  );
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

// A tab closed during the wait ends it at once, with the wording of a tab that left.
addTidyTask(async function a_tab_closed_during_the_wait_ends_it_at_once() {
  const tab = await setUp();
  const { c, tab: id } = await granted(tab);
  await openSlow(c, id);
  const started = Date.now();
  const acting = c.request("agent-activate", { tab: id, match: button("add to basket") });
  // A call answered after it has reached the server means the match's wait has begun.
  Assert.ok((await c.call("agent-tabs", {})).ok, "the server took the match first");
  BrowserTestUtils.removeTab(tab);
  const r = await c.response(acting);
  Assert.ok(!r.ok, "refused");
  Assert.ok(
    /the tab left the agent workspace while the match was searched for/.test(
      r.error?.message ?? "",
    ),
    r.error?.message,
  );
  Assert.less(Date.now() - started, 5000, "without waiting out the 10 s");
});
