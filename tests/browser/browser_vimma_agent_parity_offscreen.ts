/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 2 (behaviour 8, issue #2580). An element
// list says how many elements of the kinds it lists are off screen, above and below, in the top
// document and the frames the list covers; elements a list never gives (hidden ones, a label
// beside its field, a target inside another) are not counted; a page that fits the screen gets
// no count. A step's list carries the same count.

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
const { OFFSCREEN_MAX_READS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/hints.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_parity_long.html`;
const SHORT = `${DIR}file_vimma_agent_parity.html`;
const EDGES = `${DIR}file_vimma_agent_parity_edges.html`;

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

/** A connection that has a grant for the session, and its first list of `tab`. */
async function granted(tab: MozTabbrowserTab) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${r.error?.message}`);
  return { c, r };
}

/** Scrolls the page so that the element `id` is in the middle of the screen, or to the end. */
const scrollPage = (tab: MozTabbrowserTab, id: string | null) =>
  SpecialPowers.spawn(tab.linkedBrowser, [id], (which: string | null) => {
    const doc = content.document;
    if (which) (doc.getElementById(which) as HTMLElement).scrollIntoView({ block: "center" });
    else content.scrollTo(0, doc.documentElement.scrollHeight);
  });

/** The texts of a list's elements. */
const textsOf = (elements: string) =>
  elements
    .split("\n")
    .slice(1, -1)
    .filter((l) => l)
    .map((l) => JSON.parse(l))
    .filter((e) => "label" in e)
    .map((e) => e.text || e.caption || e.name);

addTidyTask(async function elements_counts_off_screen() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r } = await granted(tab);
  Assert.ok(textsOf(r.result.elements).includes("Top one"), "the top is listed");
  Assert.ok(textsOf(r.result.elements).includes("Framed shown"), "so is the frame's first button");
  // Below: the middle's 5, the bottom's 5 (its link, the span in a link counted as the link, the
  // field and not its label, the disabled button, the select) and the frame's own 3.
  Assert.deepEqual(r.result.offscreen, { above: 0, below: 13 }, "at the top: all below");

  await scrollPage(tab, "middle");
  let m = await c.call("agent-elements", { tab: idOf(tab) });
  Assert.ok(textsOf(m.result.elements).includes("Middle one"), "the middle is listed");
  Assert.ok(!textsOf(m.result.elements).includes("Top one"), "the top is not");
  // The frame is off screen, so neither it nor its elements are listed or counted.
  Assert.deepEqual(m.result.offscreen, { above: 3, below: 5 }, "in the middle: both ways");

  await scrollPage(tab, null);
  m = await c.call("agent-elements", { tab: idOf(tab), full: true });
  Assert.ok(textsOf(m.result.elements).includes("Bottom link one"), "the bottom is listed");
  Assert.deepEqual(m.result.offscreen, { above: 8, below: 0 }, "at the end: all above");

  // Kinds keep the count: it is of every kind the list holds.
  m = await c.call("agent-elements", { tab: idOf(tab), kinds: ["field"], full: true });
  Assert.deepEqual(m.result.offscreen, { above: 8, below: 0 }, "a filtered list counts too");
  // A query reaches the whole page (P14): its count is of the matches it left out, none here.
  m = await c.call("agent-elements", { tab: idOf(tab), query: "nothing like this", full: true });
  Assert.ok(!("offscreen" in m.result), "a query's list counts only what it left out");
});

addTidyTask(async function step_list_counts_off_screen() {
  await mcp(true);
  const tab = await openAgentTab(SHORT);
  const { c, r } = await granted(tab);
  Assert.ok(!("offscreen" in r.result), "a page that fits the screen has no count");
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  const o = await c.call("agent-open", { url: PAGE, tab: idOf(tab), elements: true });
  await loaded;
  Assert.ok(o.ok, `the open runs: ${o.error?.message}`);
  const listed = o.result as { offscreen?: unknown };
  Assert.deepEqual(listed.offscreen, { above: 0, below: 13 }, "the step's list counts too");
});

// Only what scrolling brings into view is counted (#2617): a page that cannot scroll says
// nothing is above it, however its skip links and fixed layers are placed, while a box that
// scrolls on its own still counts what is below its end. A ribbon partly over the top edge is
// on screen, so it is listed. A query finds what the count counts, and nothing else.
addTidyTask(async function elements_counts_only_what_scrolling_reaches() {
  await mcp(true);
  const tab = await openAgentTab(EDGES);
  const { c, r } = await granted(tab);
  const texts = textsOf(r.result.elements);
  Assert.ok(texts.includes("Start here"), "the page is listed");
  Assert.ok(texts.includes("Ribbon link"), "so is the ribbon partly over the top edge");
  Assert.deepEqual(
    r.result.offscreen,
    { above: 0, below: 1 },
    "neither skip link nor the bottom sheet is counted; the inner box's last button is",
  );

  for (const query of ["skip", "sheet button"]) {
    const q = await c.call("agent-elements", { tab: idOf(tab), query, full: true });
    Assert.deepEqual(textsOf(q.result.elements), [], `the query "${query}" finds nothing`);
    Assert.ok(!("offscreen" in q.result), `and counts nothing for "${query}"`);
  }
  const q = await c.call("agent-elements", { tab: idOf(tab), query: "inner end", full: true });
  Assert.deepEqual(textsOf(q.result.elements), ["Inner end"], "the inner box's button is found");

  // Scrolled down a page made tall: what scrolling up brings back is above, the fixed layers
  // still are not.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    const tall = doc.createElement("div");
    tall.style.height = "400vh";
    doc.body.append(tall);
    content.scrollTo(0, doc.documentElement.scrollHeight);
  });
  const end = await c.call("agent-elements", { tab: idOf(tab), full: true });
  Assert.deepEqual(end.result.offscreen, { above: 3, below: 0 }, "the start, ribbon, inner end");
});

/** Adds 6,000 empty buttons to the page in `tab`, all below its first screen. */
const addButtonsBelow = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    const box = doc.createElement("div");
    // Below the first screen whatever the window's size: a wide screen holds thousands of
    // empty buttons, which would leave fewer than the cap below it.
    box.style.marginTop = "200vh";
    for (let i = 0; i < 6000; i++) box.append(doc.createElement("button"));
    doc.body.append(box);
  });

/** The frame's own off-screen count of the page in `tab`, with the limits given. */
const countWith = (tab: MozTabbrowserTab, limits: { reads: number; ms: number }) =>
  SpecialPowers.spawn(tab.linkedBrowser, [limits], (l: { reads: number; ms: number }) => {
    const { countOffScreen } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/hint-collect.mjs",
    );
    return countOffScreen(content, l);
  });

addTidyTask(async function off_screen_count_stops_at_its_cap() {
  // Through the list, whichever limit stops it first: the reads, or the time on a slow machine.
  await mcp(true);
  const tab = await openAgentTab();
  await addButtonsBelow(tab);
  const { r } = await granted(tab);
  const o = r.result.offscreen ?? { above: -1, below: -1 };
  Assert.equal(o.capped, true, "the count says it stopped");
  Assert.equal(o.above, 0, "nothing above");
  Assert.ok(o.below > 0 && o.below <= OFFSCREEN_MAX_READS, `at most the cap below: ${o.below}`);
});

addTidyTask(async function off_screen_count_stops_at_its_read_cap() {
  // With no time limit, the reads alone stop it: every read is a button below but the page's
  // own few before them.
  const tab = await openAgentTab();
  await addButtonsBelow(tab);
  const o = await countWith(tab, { reads: OFFSCREEN_MAX_READS, ms: Infinity });
  Assert.equal(o.capped, true, "the count says it stopped");
  Assert.equal(o.above, 0, "nothing above");
  Assert.ok(o.below > 4900 && o.below <= OFFSCREEN_MAX_READS, `the cap below: ${o.below}`);
});

addTidyTask(async function off_screen_count_stops_at_its_time_limit() {
  // With its time spent before the first read, the time alone stops it, at a count of nothing
  // that still says it stopped.
  const tab = await openAgentTab();
  await addButtonsBelow(tab);
  const o = await countWith(tab, { reads: OFFSCREEN_MAX_READS, ms: -1 });
  Assert.deepEqual(o, { above: 0, below: 0, capped: true }, "stopped before the first read");
});

addTidyTask(async function off_screen_count_reads_skipped_elements_against_its_cap() {
  // Targets inside another are not counted, but each is still read: 6,000 of them below the
  // screen stop the count at its cap as 6,000 counted ones do, so that elements the count skips
  // cannot make it slow.
  await mcp(true);
  const tab = await openAgentTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    const outer = doc.createElement("button");
    for (let i = 0; i < 6000; i++) {
      const span = doc.createElement("span");
      span.tabIndex = 0;
      span.textContent = "x";
      outer.append(span);
    }
    doc.body.append(outer);
  });
  const { r } = await granted(tab);
  const o = r.result.offscreen ?? { above: -1, below: -1 };
  Assert.equal(o.capped, true, "the count says it stopped");
  Assert.ok(o.below <= 14, `only their button is counted: ${o.below}`);
});
