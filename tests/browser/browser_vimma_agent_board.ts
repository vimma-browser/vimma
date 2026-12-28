/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m1-hints.md, "Follow-up: parts of a listening container" (#2681). An agent's
// element list gives each part of a board that listens for a click of its own a line, where it
// gave the board one: a nameless part is described by its element name, its place in its run of
// alike nameless parts and its size. A run longer than the cap is listed up to it, the result
// counts the rest as `alike`, and a query with a place lists one of them, however far along.

"use strict";

/* global waitUntil, question -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
// Each task opens a tab and a connection and clicks; on a loaded runner two outgrow 45 s.
requestLongerTimeout(2);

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
const BOARD = `${DIR}file_vimma_hints_board.html`;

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
async function openAgentTab(url: string) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

type Listed = { label: string; kind: string; text?: string; caption?: string };

/** A list's elements, each with its label. */
const entriesOf = (elements: string): Listed[] =>
  elements
    .split("\n")
    .slice(1, -1)
    .filter((l) => l)
    .map((l) => JSON.parse(l))
    .filter((e) => "label" in e);

/** A connection with a grant for the session, and its first list of `tab` with `args`. */
async function granted(tab: MozTabbrowserTab, args: Record<string, unknown> = {}) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab), ...args });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${r.error?.message}`);
  return { c, r };
}

/** How many clicks the element `id` counted. */
const clicks = (tab: MozTabbrowserTab, id: string) =>
  SpecialPowers.spawn(tab.linkedBrowser, [id], (i: string) =>
    Number(content.document.getElementById(i)?.dataset.clicks ?? 0),
  );

/** The keys of the board in reading order: two rows of three, the last twice as wide. */
const KEYS = [
  "rect 1 of 6, 50×40 px",
  "rect 2 of 6, 50×40 px",
  "rect 3 of 6, 50×40 px",
  "rect 4 of 6, 50×40 px",
  "rect 5 of 6, 50×40 px",
  "rect 6 of 6, 110×40 px",
];
const CELLS = [1, 2, 3, 4].map((n) => `div ${n} of 4, 30×30 px`);

addTidyTask(async function each_part_of_a_listening_board_is_listed_and_described() {
  await mcp(true);
  const tab = await openAgentTab(BOARD);
  const { c, r } = await granted(tab);
  const entries = entriesOf(r.result.elements);
  info(r.result.elements);
  const captions = entries.filter((e) => !e.text).map((e) => e.caption);
  Assert.deepEqual(captions, [...KEYS, ...CELLS], "each key and cell, described, in order");
  Assert.deepEqual(
    entries.filter((e) => e.text).map((e) => e.text),
    ["Plain card nothing inside listens"],
    "the plain card is one line, and the board and grid none",
  );
  Assert.equal(r.result.alike, undefined, "no run was cut");

  const key6 = entries.find((e) => e.caption === KEYS[5])?.label as string;
  const a = await c.call("agent-activate", { tab: idOf(tab), label: key6 });
  Assert.ok(a.ok, `the click runs: ${a.error?.message}`);
  await waitUntil(async () => (await clicks(tab, "key-6")) === 1, "the wide key was clicked");
});

addTidyTask(async function a_long_run_is_cut_at_the_cap_and_a_query_reaches_past_it() {
  await mcp(true);
  const tab = await openAgentTab(`${BOARD}?many`);
  const { c, r } = await granted(tab);
  const dots = entriesOf(r.result.elements).filter((e) => / of 300, /.test(e.caption ?? ""));
  Assert.equal(dots.length, 120, "the run is listed up to the cap");
  Assert.equal(dots[119]?.caption, "div 120 of 300, 10×10 px", "the first 120 in reading order");
  Assert.equal(r.result.alike, 180, "the rest of the run is counted");

  // Past the list's 200 elements on screen too: the 261st in reading order.
  const q = await c.call("agent-elements", { tab: idOf(tab), query: "div 250 of 300" });
  Assert.ok(q.ok, `the query runs: ${q.error?.message}`);
  const found = entriesOf(q.result.elements);
  Assert.deepEqual(
    found.map((e) => e.caption),
    ["div 250 of 300, 10×10 px"],
    "a query with its place lists a part past the cap",
  );
  Assert.equal(q.result.alike, undefined, "a query's list counts no run");
  const a = await c.call("agent-activate", { tab: idOf(tab), label: found[0]?.label });
  Assert.ok(a.ok, `the click runs: ${a.error?.message}`);
  await waitUntil(async () => (await clicks(tab, "big-250")) === 1, "that part was clicked");
});
