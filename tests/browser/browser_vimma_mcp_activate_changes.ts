/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #510: a `vimma_activate` click that loads no page says which parts of the page changed
// in place (docs/specs/mcp-forms.md F11; security.md M26): the clicked element, the other listed
// elements, the frame's text outside scripts and styles, a dialog of the page, the tab's title
// and address (#1791); or that nothing did. Fixed words only, never the page's text. A file of
// its own: its clicks use the real waits, which would push browser_vimma_mcp_activate.ts past the
// harness's time limit.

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
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { AgentActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/AgentActors.sys.mjs",
);
const { NAME } = ChromeUtils.importESModule("chrome://browser/content/vimma/actors/actor-for.mjs");
const { sinon } = ChromeUtils.importESModule("resource://testing-common/Sinon.sys.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const BASKET = `${DIR}file_vimma_agent_basket.html`;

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
async function openAgentTab(url = BASKET) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** An agent connection, after its agent-hello. */
const agentClient = () => connectAgent("example-agent", { track: clients });

/** The list's elements by what they say. */
async function labels(c: Client, tab: MozTabbrowserTab) {
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  const by: Record<string, string> = {};
  // A list that repeats every element of the last one has no line of its own (`repeated`).
  for (const line of r.result.elements.split("\n").slice(1, -1).filter(Boolean)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return by;
}

/** `agent-activate` on `tab`, answered once. */
async function activate(c: Client, tab: MozTabbrowserTab, label: string) {
  const id = c.request("agent-activate", { tab: idOf(tab), label });
  AgentGate.answer((await question()).id, { kind: "once" });
  const r = await c.response(id);
  if (r.ok) {
    const v = validateMessage(r, { command: "agent-activate" });
    Assert.deepEqual(v.errors, [], "a valid agent-activate result");
  }
  return r;
}

addTidyTask(async function test_activate_says_what_changed_in_place() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const changedBy = async (text: string) => {
    Assert.ok(by[text], `"${text}" is listed`);
    const r = await activate(c, tab, by[text]);
    Assert.ok(r.ok, `"${text}" was clicked`);
    Assert.equal(r.result.navigated, false, `"${text}" loaded no page`);
    return r.result.changed;
  };
  Assert.deepEqual(
    await changedBy("Add to basket (0)"),
    ["element", "text"],
    "a button that counts itself and updates the total",
  );
  Assert.deepEqual(await changedBy("Lock"), ["elements"], "a button that disables another");
  // #2618: a modal dialog takes the focus as it opens (HTMLDialogElement.showModal).
  Assert.deepEqual(
    await changedBy("Delivery"),
    ["dialog", "focus"],
    "a button that opens a dialog, which takes the focus",
  );
  Assert.deepEqual(await changedBy("Later"), ["text"], "a total updated a moment later");
  Assert.deepEqual(await changedBy("Nothing"), [], "a style sheet is no text the page shows");
});

// #1791: a title or an address the click changed in place is a change the agent sees in the same
// result; told that nothing changed, it would take the click for a failure and click again.
addTidyTask(async function test_activate_counts_a_new_title_or_address() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const click = async (text: string) => {
    Assert.ok(by[text], `"${text}" is listed`);
    const r = await activate(c, tab, by[text]);
    Assert.ok(r.ok, `"${text}" was clicked`);
    Assert.equal(r.result.navigated, false, `"${text}" loaded no page`);
    return r.result;
  };
  let r = await click("Rename");
  Assert.equal(r.title, "Basket renamed", "the result has the new title");
  Assert.deepEqual(r.changed, ["title"], "a button that changes only the title");
  r = await click("Hash");
  Assert.ok(r.url.endsWith("#done"), "the result has the new address");
  Assert.deepEqual(r.changed, ["url"], "a button that changes only the fragment");
  // Labels belong to the page's address: a new one needs a new list (AgentDrive.current), which
  // keeps the labels of elements it listed before.
  await labels(c, tab);
  r = await click("Push");
  Assert.ok(r.url.endsWith("?step=2"), "the result has the pushed address");
  Assert.deepEqual(r.changed, ["url"], "a button that pushes an address");
});

// #1805: a single-page app's router pushes the new address, then renders the view once its data
// is in. The address alone must not end the wait: the result then said only `url`, and the agent
// was told less than the click did.
addTidyTask(async function test_activate_waits_for_a_view_rendered_after_a_new_address() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  for (const text of ["Route", "Section"]) {
    // Labels belong to the page's address: the first click moved it, so the second lists anew,
    // which keeps the labels of the elements listed before.
    if (text !== "Route") await labels(c, tab);
    Assert.ok(by[text], `"${text}" is listed`);
    const r = await activate(c, tab, by[text]);
    Assert.ok(r.ok, `"${text}" was clicked`);
    Assert.equal(r.result.navigated, false, `"${text}" loaded no page`);
    Assert.deepEqual(r.result.changed, ["text", "url"], `"${text}": the address and the view`);
  }
});

// #1791, security.md M26: the title and the address are the parent's to compare. A content
// process that names them itself sent a malformed reply, and the click's result says nothing of
// what changed rather than what that process claims.
addTidyTask(async function test_a_frame_cannot_name_the_title_or_the_address() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, BASKET);
  const bc = tab.linkedBrowser.browsingContext as CanonicalBrowsingContext;
  const wg = bc.currentWindowGlobal as WindowGlobalParent;
  const actor = wg.getActor(NAME);
  const target = { bc, wg, gen: 1, id: 0 } as unknown as HintTarget;
  const stub = sinon.stub(actor, "sendQuery");
  try {
    const none = { on: [], focused: null };
    for (const word of ["title", "url"]) {
      stub.resolves({ changed: ["text", word], ...none });
      Assert.equal(await AgentActors.agentChanges(target), null, `a frame naming ${word}`);
    }
    stub.resolves({ changed: ["dialog", "text"], ...none });
    Assert.deepEqual(
      await AgentActors.agentChanges(target),
      { changed: ["text", "dialog"], ...none },
      "its own words",
    );
    // #2618: indexes into its list, and only with the words that name them.
    for (const bad of [
      { changed: ["selected"], on: ["s"], focused: null },
      { changed: ["selected"], on: [0, 1, 2, 3, 4, 5], focused: null },
      { changed: ["focus"], on: [], focused: "s" },
      { changed: ["focus"], on: [], focused: -1 },
      ["text"],
    ]) {
      stub.resolves(bad);
      Assert.equal(await AgentActors.agentChanges(target), null, JSON.stringify(bad));
    }
    stub.resolves({ changed: ["expanded", "focus"], on: [2], focused: 3 });
    Assert.deepEqual(
      await AgentActors.agentChanges(target),
      { changed: ["expanded", "focus"], on: [], focused: 3 },
      "no element named as turned on without a word that says so",
    );
  } finally {
    stub.restore();
  }
});
