/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 10 (P14). An element list asked with a
// `query` reaches the whole page: its matches off screen come after those on screen, each marked
// `"offscreen": true`, at most 50, by the off-screen count's rules (nothing hidden, the frames
// the list reaches), and the list ends with how many more matches it left out. A list without a
// query stays the viewport. vimma_activate, vimma_fill and vimma_keys' `label` take such a label:
// the element is scrolled into view, checked again there, and then clicked or filled.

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
const { OFFSCREEN_CLOCK_READS, OFFSCREEN_MAX_READS, OFFSCREEN_QUERY_MAX } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/core/hints.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_parity_query.html`;
const SHORT = `${DIR}file_vimma_agent_parity.html`;
const TRAPS = `${DIR}file_vimma_agent_parity_query_traps.html`;

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

async function mcp(on: boolean) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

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

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = PAGE) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

type Listed = { label: string; text?: string; caption?: string; offscreen?: true };

/** A list's elements, each with its label, text and mark. */
const entriesOf = (elements: string): Listed[] =>
  elements
    .split("\n")
    .slice(1, -1)
    .filter((l) => l)
    .map((l) => JSON.parse(l))
    .filter((e) => "label" in e);

/** The element of a list that says `text`. */
const byText = (elements: string, text: string) =>
  entriesOf(elements).find((e) => (e.text || e.caption) === text);

/** A connection with a grant for the session, and its first list of `tab` with `args`. */
async function granted(tab: MozTabbrowserTab, args: Record<string, unknown> = {}) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab), ...args });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${r.error?.message}`);
  return { c, r };
}

/** Where the page is scrolled, and whether the element `id` is wholly in its viewport. */
const whereIs = (tab: MozTabbrowserTab, id: string) =>
  SpecialPowers.spawn(tab.linkedBrowser, [id], (which: string) => {
    const r = (content.document.getElementById(which) as HTMLElement).getBoundingClientRect();
    return { y: content.scrollY, shown: r.top >= 0 && r.bottom <= content.innerHeight };
  });

/** What the page saw: each click and input, as `type id`. */
const seen = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    JSON.parse(JSON.stringify(content.wrappedJSObject.seen)),
  );

addTidyTask(async function plain_list_stays_the_viewport() {
  await mcp(true);
  const tab = await openAgentTab();
  const { r } = await granted(tab);
  const texts = entriesOf(r.result.elements).map((e) => e.text);
  Assert.ok(texts.includes("Start here"), "the top is listed");
  Assert.ok(!texts.includes("Checkout now"), "what is far below is not");
  Assert.ok(
    entriesOf(r.result.elements).every((e) => !e.offscreen),
    "nothing is marked off screen",
  );
  Assert.ok((r.result.offscreen?.below ?? 0) > 0, "the count says there is more below");
});

addTidyTask(async function query_lists_off_screen_matches_capped_at_50() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab, { query: "checkout" });
  const found = entriesOf(r.result.elements);
  const checkout = byText(r.result.elements, "Checkout now");
  Assert.equal(checkout?.offscreen, true, "a match far below is listed, marked off screen");
  Assert.equal(byText(r.result.elements, "Checkout later")?.offscreen, true, "so is the other");
  Assert.equal(
    byText(r.result.elements, "Framed checkout")?.offscreen,
    true,
    "so is one below the screen of a frame the list reaches",
  );
  for (const text of ["Checkout hidden", "Checkout invisible", "Checkout in a hidden box"]) {
    Assert.ok(!byText(r.result.elements, text), `${text}: a hidden match is not listed`);
  }
  Assert.deepEqual(
    found.map((e) => e.text),
    ["Framed checkout", "Checkout now", "Checkout later"],
    "only the matches, in reading order",
  );
  Assert.ok(!("offscreen" in r.result), "nothing left out, so no count");

  // More matches than a list gives off screen: 50 listed, the rest counted.
  const many = await c.call("agent-elements", { tab: idOf(tab), query: "item" });
  const items = entriesOf(many.result.elements);
  Assert.equal(items.length, OFFSCREEN_QUERY_MAX, "at most 50 off screen");
  Assert.ok(
    items.every((e) => e.offscreen),
    "each marked",
  );
  Assert.equal(items[0]?.text, "Item 1", "in reading order");
  Assert.equal(new Set(items.map((e) => e.label)).size, items.length, "each its own label");
  Assert.deepEqual(many.result.offscreen, { above: 0, below: 10 }, "the 10 past them counted");
});

addTidyTask(async function activate_scrolls_an_off_screen_match_into_view() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab, { query: "checkout now" });
  const label = byText(r.result.elements, "Checkout now")?.label as string;
  Assert.ok(label, "listed");
  Assert.deepEqual(await whereIs(tab, "checkout"), { y: 0, shown: false }, "far below first");
  const a = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.ok(a.ok, `the click runs: ${a.error?.message}`);
  await waitUntil(async () => (await seen(tab)).includes("click checkout"), "it was clicked");
  const at = await whereIs(tab, "checkout");
  Assert.ok(at.y > 0 && at.shown, `the page scrolled it into view: ${JSON.stringify(at)}`);
});

addTidyTask(async function activate_refuses_an_off_screen_match_hidden_after_the_list() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab, { query: "checkout later" });
  const label = byText(r.result.elements, "Checkout later")?.label as string;
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("later") as HTMLElement).style.display = "none";
  });
  const a = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.equal(
    a.error?.message,
    `label "${label}" is hidden (the page hid it after the list): call vimma_elements again`,
    "refused as hidden",
  );
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
  Assert.equal((await whereIs(tab, "checkout")).y, 0, "nor scrolled to");
});

addTidyTask(async function fill_scrolls_an_off_screen_field_into_view() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab, { query: "gift note" });
  const label = byText(r.result.elements, "Gift note")?.label as string;
  Assert.ok(label, "the field far below is listed");
  const f = await c.call("agent-fill", { tab: idOf(tab), fields: [{ label, value: "Thanks" }] });
  Assert.ok(f.ok, `the fill runs: ${f.error?.message}`);
  await waitUntil(async () => (await seen(tab)).includes("input note"), "it was filled");
  const value = await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => (content.document.getElementById("note") as HTMLInputElement).value,
  );
  Assert.equal(value, "Thanks", "with the value");
  Assert.ok((await whereIs(tab, "note")).shown, "scrolled into view");
});

addTidyTask(async function keys_label_scrolls_an_off_screen_match_into_view() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab, { query: "checkout now" });
  const label = byText(r.result.elements, "Checkout now")?.label as string;
  const k = await c.call("agent-keys", { tab: idOf(tab), label });
  Assert.ok(k.ok, `the keys run: ${k.error?.message}`);
  Assert.deepEqual(
    k.result.steps,
    [{ keys: `label ${label}`, action: "scroll.into_view", ok: true }],
    "one step, done",
  );
  Assert.ok((await whereIs(tab, "checkout")).shown, "the element is on screen");
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");

  // A screenshot of it now says the list is older than the scroll; one of a label still off
  // screen says how to bring it into view.
  const back = await c.call("agent-keys", { tab: idOf(tab), keys: "gg" });
  Assert.ok(back.ok, "back to the top");
  const fresh = await c.call("agent-elements", {
    tab: idOf(tab),
    query: "checkout later",
    full: true,
  });
  const far = byText(fresh.result.elements, "Checkout later")?.label as string;
  Assert.ok(far, "listed, off screen");
  const s = await c.call("agent-screenshot", { tab: idOf(tab), label: far });
  Assert.equal(
    s.error?.message,
    `label "${far}" is off screen (the list found it elsewhere on the page): scroll it into ` +
      "view with vimma_keys and its label, then call vimma_elements again",
    "an image needs it on screen",
  );

  // A label is good only on the page that listed it.
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SHORT);
  await c.call("agent-open", { url: SHORT, tab: idOf(tab) });
  await loaded;
  const gone = await c.call("agent-keys", { tab: idOf(tab), label: far });
  Assert.equal(
    gone.result?.steps?.[0]?.note,
    `label "${far}" is of an earlier page (a new page loaded): call vimma_elements again`,
    "a label of an earlier page is refused",
  );
});

/** The frame's own search off screen of the page in `tab`, with the limits given. */
const findWith = (tab: MozTabbrowserTab, limits: { reads: number; ms: number; max: number }) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [limits],
    (l: { reads: number; ms: number; max: number }) => {
      const { findOffScreen } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/actors/hint-collect.mjs",
      );
      const { found, more } = findOffScreen(content, () => true, l);
      return { found: found.length, more };
    },
  );

/** Adds 6,000 buttons to the page in `tab`, all below its first screen. */
const addButtonsBelow = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    const box = doc.createElement("div");
    box.style.marginTop = "200vh";
    for (let i = 0; i < 6000; i++) {
      const b = doc.createElement("button");
      b.textContent = "Many";
      box.append(b);
    }
    doc.body.append(box);
  });

addTidyTask(async function query_search_stops_at_its_read_cap() {
  // With no time limit, the reads alone stop it: matches past the 50 are counted, at most the
  // cap of reads in all.
  const tab = await openAgentTab();
  await addButtonsBelow(tab);
  const o = await findWith(tab, { reads: OFFSCREEN_MAX_READS, ms: Infinity, max: 50 });
  Assert.equal(o.found, 50, "50 given");
  Assert.equal(o.more.capped, true, "the search says it stopped");
  Assert.ok(
    o.more.below > 4800 && o.found + o.more.below <= OFFSCREEN_MAX_READS,
    `the rest counted, within the cap: ${o.more.below}`,
  );
});

addTidyTask(async function query_search_stops_at_its_time_limit() {
  // With its time spent before the first read, the time alone stops it at its first look at the
  // clock, after OFFSCREEN_CLOCK_READS reads, and the search says it stopped.
  const tab = await openAgentTab();
  await addButtonsBelow(tab);
  const o = await findWith(tab, { reads: OFFSCREEN_MAX_READS, ms: -1, max: 50 });
  Assert.equal(o.more.capped, true, "the search says it stopped");
  Assert.equal(o.more.above, 0, "nothing above");
  // The reads before the clock's first look, less the page's own elements on screen.
  const seen = o.found + o.more.below;
  Assert.ok(
    seen > OFFSCREEN_CLOCK_READS - 20 && seen < OFFSCREEN_CLOCK_READS,
    `stopped at the clock's first look: ${seen}`,
  );
});

addTidyTask(async function query_list_says_when_its_search_stopped() {
  // Through the list, whichever limit stops the search first: it says so, and lists at most 50
  // off screen.
  await mcp(true);
  const tab = await openAgentTab();
  await addButtonsBelow(tab);
  const { r } = await granted(tab, { query: "many" });
  const off = entriesOf(r.result.elements).filter((e) => e.offscreen);
  Assert.ok(off.length <= OFFSCREEN_QUERY_MAX, `at most 50 off screen: ${off.length}`);
  Assert.equal(r.result.offscreen?.capped, true, "the list says the search stopped");
});

// A query reaches only what a person could reach by scrolling: not a button clipped away by a box
// of no height, placed above the page's start, taking no pointer events, or inert. One covered by
// another element cannot be told off screen; a step on it is refused once it is scrolled into
// view, and nothing is clicked.
addTidyTask(async function query_skips_what_scrolling_cannot_reach() {
  await mcp(true);
  const tab = await openAgentTab(TRAPS);
  const { c, r } = await granted(tab, { query: "trap" });
  Assert.deepEqual(
    entriesOf(r.result.elements).map((e) => e.text),
    ["Trap covered", "Trap real"],
    "only the buttons scrolling may reach are listed",
  );
  const covered = byText(r.result.elements, "Trap covered")?.label as string;
  const a = await c.call("agent-activate", { tab: idOf(tab), label: covered });
  Assert.equal(
    a.error?.message,
    `label "${covered}" is hidden (the page hid it after the list): call vimma_elements again`,
    "a covered button is refused once it is in view",
  );
  Assert.deepEqual(await seen(tab), [], "and nothing is clicked");
  const real = byText(r.result.elements, "Trap real")?.label as string;
  const b = await c.call("agent-activate", { tab: idOf(tab), label: real });
  Assert.ok(b.ok, `the reachable one is clicked: ${b.error?.message}`);
  await waitUntil(async () => (await seen(tab)).length > 0, "the click lands");
  Assert.deepEqual(await seen(tab), ["click real"], "on it alone");
});

addTidyTask(async function keys_label_refuses_a_covered_match() {
  await mcp(true);
  const tab = await openAgentTab(TRAPS);
  const { c, r } = await granted(tab, { query: "trap covered" });
  const label = byText(r.result.elements, "Trap covered")?.label as string;
  const k = await c.call("agent-keys", { tab: idOf(tab), label });
  Assert.ok(k.ok, `the keys run: ${k.error?.message}`);
  Assert.equal(
    k.result?.steps?.[0]?.note,
    `label "${label}" is hidden (the page hid it after the list): call vimma_elements again`,
    "the label step says it is hidden once in view",
  );
});

// Behind a modal dialog the rest of the page is inert: a query finds nothing there.
addTidyTask(async function query_skips_what_a_modal_dialog_covers() {
  await mcp(true);
  const tab = await openAgentTab(TRAPS);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("dialog") as HTMLDialogElement).showModal();
  });
  const { r } = await granted(tab, { query: "trap real" });
  Assert.deepEqual(entriesOf(r.result.elements), [], "nothing behind the dialog is listed");
});

// A list whose query or kinds match nothing leaves the connection's earlier list of the page as
// it was (agent-browser-parity P14, since changed): its labels still click, in the page and in
// its frame, and the result says so in `kept`.
addTidyTask(async function filter_matching_nothing_keeps_the_earlier_labels() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab);
  const start = byText(r.result.elements, "Start here")?.label as string;
  const framed = byText(r.result.elements, "Framed shown")?.label as string;
  Assert.ok(start && framed, "the plain list gives both");
  const none = await c.call("agent-elements", { tab: idOf(tab), query: "no such words" });
  Assert.ok(none.ok, `the query runs: ${none.error?.message}`);
  Assert.deepEqual(entriesOf(none.result.elements), [], "nothing matches");
  Assert.equal(none.result.kept, true, "the result says the earlier labels still stand");
  const fields = await c.call("agent-elements", { tab: idOf(tab), kinds: ["field"] });
  Assert.deepEqual(entriesOf(fields.result.elements), [], "no field on screen");
  Assert.equal(fields.result.kept, true, "kinds that match nothing keep them too");
  const a = await c.call("agent-activate", { tab: idOf(tab), label: start });
  Assert.ok(a.ok, `the earlier label clicks: ${a.error?.message}`);
  await waitUntil(async () => (await seen(tab)).includes("click start"), "on its element");
  const b = await c.call("agent-activate", { tab: idOf(tab), label: framed });
  Assert.ok(b.ok, `so does one in the frame: ${b.error?.message}`);
});

addTidyTask(async function filter_with_a_match_replaces_the_labels() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab);
  const start = byText(r.result.elements, "Start here")?.label as string;
  const q = await c.call("agent-elements", { tab: idOf(tab), query: "top link", full: true });
  Assert.ok(byText(q.result.elements, "Top link"), "the match is listed");
  Assert.ok(!("kept" in q.result), "nothing is kept");
  const a = await c.call("agent-activate", { tab: idOf(tab), label: start });
  Assert.equal(
    a.error?.message,
    `label "${start}" is not in your last vimma_elements list of this page: ` +
      "call vimma_elements again",
    "a label of the list before is refused",
  );
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
});

addTidyTask(async function a_kept_label_is_refused_once_its_page_changed() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab);
  const start = byText(r.result.elements, "Start here")?.label as string;
  const top = byText(r.result.elements, "Top link")?.label as string;
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("start") as HTMLElement).remove();
  });
  const none = await c.call("agent-elements", { tab: idOf(tab), query: "no such words" });
  Assert.equal(none.result.kept, true, "kept");
  const a = await c.call("agent-activate", { tab: idOf(tab), label: start });
  Assert.equal(
    a.error?.message,
    `label "${start}" is gone (the page removed it): call vimma_elements again`,
    "an element the page removed is still refused",
  );

  // A new page: there is no list of it to keep, and a label of the earlier page stays refused.
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SHORT);
  await c.call("agent-open", { url: SHORT, tab: idOf(tab) });
  await loaded;
  const after = await c.call("agent-elements", { tab: idOf(tab), query: "no such words" });
  Assert.ok(after.ok, `the query runs: ${after.error?.message}`);
  Assert.ok(!("kept" in after.result), "no list of this page to keep");
  const b = await c.call("agent-activate", { tab: idOf(tab), label: top });
  Assert.equal(
    b.error?.message,
    `label "${top}" is of an earlier page (a new page loaded): call vimma_elements again`,
    "a label of the earlier page is refused",
  );
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
});

// Two lists that match nothing in a row keep the same labels, and a step's list does as its own.
addTidyTask(async function kept_labels_last_through_empty_lists_and_step_lists() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab);
  const start = byText(r.result.elements, "Start here")?.label as string;
  const top = byText(r.result.elements, "Top link")?.label as string;
  for (const query of ["no such words", "nor these"]) {
    const none = await c.call("agent-elements", { tab: idOf(tab), query });
    Assert.equal(none.result.kept, true, `${query}: kept`);
  }
  const a = await c.call("agent-activate", {
    tab: idOf(tab),
    label: start,
    elements: true,
    query: "no such words",
  });
  Assert.ok(a.ok, `the earlier label clicks: ${a.error?.message}`);
  const step = a.result as { elements: string; kept?: true };
  Assert.deepEqual(entriesOf(step.elements), [], "the step's list matches nothing");
  Assert.equal(step.kept, true, "and keeps the labels");
  await waitUntil(async () => (await seen(tab)).includes("click start"), "clicked");
  // A list with a match after them replaces the labels.
  const q = await c.call("agent-elements", { tab: idOf(tab), query: "start here", full: true });
  Assert.ok(byText(q.result.elements, "Start here"), "the match is listed");
  const b = await c.call("agent-activate", { tab: idOf(tab), label: top });
  Assert.equal(
    b.error?.message,
    `label "${top}" is not in your last vimma_elements list of this page: ` +
      "call vimma_elements again",
    "a label of the lists before is refused",
  );
});

// Another conversation's list of the same tab takes the frames' collection: an empty list then
// cannot keep the first conversation's labels, and does not say it does.
addTidyTask(async function kept_is_not_said_once_another_list_took_the_tab() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab);
  const start = byText(r.result.elements, "Start here")?.label as string;
  const other = await granted(tab);
  Assert.ok(other.r.result.elements, "the other conversation lists the tab");
  const none = await c.call("agent-elements", { tab: idOf(tab), query: "no such words" });
  Assert.ok(none.ok, `the query runs: ${none.error?.message}`);
  Assert.ok(!("kept" in none.result), "the earlier labels are not said to stand");
  const a = await c.call("agent-activate", { tab: idOf(tab), label: start });
  Assert.ok(!a.ok, "and the earlier label is refused");
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
});
