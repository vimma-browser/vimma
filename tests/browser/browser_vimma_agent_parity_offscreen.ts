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
const { OFFSCREEN_CLOCK_READS, OFFSCREEN_MAX_READS } = ChromeUtils.importESModule(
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

/** The frame's own off-screen count of the page in `tab` once `build` has rebuilt it. */
const countAfter = (tab: MozTabbrowserTab, build: (doc: Document) => void) =>
  SpecialPowers.spawn(tab.linkedBrowser, [build.toString()], (source: string) => {
    const doc = content.document;
    // The test's own builder, sent to the page as text.
    content.eval(`(${source})`)(doc);
    const { countOffScreen } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/actors/hint-collect.mjs",
    );
    return countOffScreen(content);
  });

// What scrolls the page in an app's layout is a box, not the document (#2617): what that box
// holds counts, through a shadow tree's slot too, while a skip link that escapes the box to
// the page's start, and a panel that scrolls but sits in a fixed layer off the screen, do not.
addTidyTask(async function off_screen_count_follows_what_scrolls() {
  const tab = await openAgentTab(SHORT);
  const slotted = await countAfter(tab, (doc) => {
    doc.head.innerHTML = "<style>html,body{margin:0;height:100%;overflow:hidden}</style>";
    doc.body.innerHTML = '<x-scroller style="display:block;height:100vh"></x-scroller>';
    const host = doc.querySelector("x-scroller") as HTMLElement;
    host.attachShadow({ mode: "open" }).innerHTML =
      '<div style="overflow:auto;height:100%"><slot></slot></div>';
    for (let i = 0; i < 50; i++) {
      const b = doc.createElement("button");
      b.textContent = `Item ${i}`;
      b.style.cssText = "display:block;height:200px";
      host.append(b);
    }
  });
  Assert.equal(slotted.above, 0, "nothing above the slotted list");
  Assert.ok(slotted.below > 40, `its items below are counted: ${slotted.below}`);

  const escaped = await countAfter(tab, (doc) => {
    doc.head.innerHTML =
      "<style>html,body{margin:0;height:100%;overflow:hidden}#app{height:100%;overflow:auto}</style>";
    doc.body.innerHTML =
      '<div id="app"><a href="#m" style="position:absolute;top:-10em">Skip to content</a>' +
      '<div style="height:300vh"><button id="m">Main</button></div></div>';
  });
  Assert.deepEqual(escaped, { above: 0, below: 0 }, "the skip link above the start is not counted");

  // Containment, like position, makes the box the containing block of what is placed in it.
  const contained = await countAfter(tab, (doc) => {
    doc.head.innerHTML =
      "<style>html,body{margin:0;height:100%;overflow:hidden}#app{height:100%;overflow:auto;contain:strict}</style>";
    doc.body.innerHTML =
      '<div id="app"><div style="height:300vh"></div>' +
      '<a href="#" style="position:absolute;top:200vh">Far link</a></div>';
  });
  Assert.deepEqual(contained, { above: 0, below: 1 }, "the contained box's far link is counted");

  const drawer = await countAfter(tab, (doc) => {
    doc.head.innerHTML = "<style>html,body{margin:0}</style>";
    const links = Array.from({ length: 40 }, () => '<a href="#" style="display:block">L</a>');
    doc.body.innerHTML =
      '<p><button>Main</button></p><nav style="position:fixed;top:0;left:0;width:250px;' +
      `height:100px;overflow-y:auto;transform:translateY(200vh)">${links.join("")}</nav>`;
  });
  Assert.deepEqual(drawer, { above: 0, below: 0 }, "the off-screen drawer's links are not");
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
  // With its time spent before the first read, the time alone stops it at its first look at the
  // clock, after OFFSCREEN_CLOCK_READS reads, and the count says it stopped.
  const tab = await openAgentTab();
  await addButtonsBelow(tab);
  const o = await countWith(tab, { reads: OFFSCREEN_MAX_READS, ms: -1 });
  Assert.equal(o.capped, true, "the count says it stopped");
  Assert.equal(o.above, 0, "nothing above");
  // The reads before the clock's first look, less the page's own elements on screen.
  Assert.ok(
    o.below > OFFSCREEN_CLOCK_READS - 20 && o.below < OFFSCREEN_CLOCK_READS,
    `stopped at the clock's first look: ${o.below}`,
  );
});

addTidyTask(async function a_few_elements_are_counted_whole_however_late_the_count_runs() {
  // The clock is wall time, which a busy machine's pause of the page's process spends as well:
  // a count whose time is gone before its first read still reads a page of few elements whole,
  // since reading them cannot make the list slow.
  const tab = await openAgentTab(EDGES);
  const o = await countWith(tab, { reads: OFFSCREEN_MAX_READS, ms: -1 });
  Assert.deepEqual(o, { above: 0, below: 1 }, "the inner box's last button, and not capped");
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
