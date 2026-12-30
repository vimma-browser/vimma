/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 6 (behaviour 13, P11, P25). While an
// agent's call acts in an agent tab, and for 3 s after, that tab's entry in the tab line carries
// the agent mark `◇`, and the status bar of a window that shows the tab says which agent acts
// (`◇ example-agent working here`). A call that waits for the user's answer, or that the user
// denies, acts nowhere and marks nothing. Both marks are Vimma's own interface: the page is not
// changed by them.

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
const PAGE = `${DIR}file_vimma_agent_wait.html`;
/** The mark's time after the call (behaviour 13). */
const MARK_MS = 3000;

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

/** A tab in the agent workspace, loaded with `url`. */
async function openAgentTab(url = PAGE) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  return tab;
}

/** The window shows the agent workspace with `tab` selected. */
async function show(tab: MozTabbrowserTab) {
  if (ww().model.active !== agent().id) ww().switchTo({ id: agent().id });
  await waitUntil(() => ww().model.active === agent().id, "the agent workspace is shown");
  gBrowser.selectedTab = tab;
  await waitUntil(() => gBrowser.selectedTab === tab, "the tab is selected");
}

/** The status bar's `◇ … working here`, as drawn, or "" when none is. */
const hereText = () =>
  document.getElementById("vimma-statusbar")?.querySelector('[data-segment="agent-here"]')
    ?.textContent ?? "";

/**
 * `tab`'s entry in the drawn tab line. A hidden line is not drawn: with one tab in view it keeps
 * the entries of its last drawing, which may be an earlier test's, agent marks and all, until
 * the next frame draws it again.
 */
const lineEntry = (tab: MozTabbrowserTab) =>
  document
    .querySelector("#vimma-tabline:not([hidden])")
    ?.querySelector(`.vimma-tabline-tab[data-number="${gBrowser.visibleTabs.indexOf(tab) + 1}"]`);

/** The agent mark of `tab`'s entry in the tab line, or null. */
const lineMark = (tab: MozTabbrowserTab) =>
  lineEntry(tab)?.querySelector(".vimma-tabline-agent") ?? null;

/** Whether `tab` shows as marked: its entry's mark, and the bar's words while it is selected. */
const marked = (tab: MozTabbrowserTab) => !!lineMark(tab);
/** Whether `tab` shows as unmarked: its entry is drawn, without the mark. */
const unmarked = (tab: MozTabbrowserTab) => !!lineEntry(tab) && !lineMark(tab);

/** A connection with a grant for the session, after its first call on `tab`. */
async function granted(tab: MozTabbrowserTab, name = "example-agent") {
  const c = await connectAgent(name, { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${r.error?.message}`);
  return c;
}

addTidyTask(async function tab_marks_agent_at_work() {
  await mcp(true);
  const tab = await openAgentTab();
  const other = await openAgentTab();
  await show(tab);
  await waitUntil(() => !!lineEntry(tab) && !!lineEntry(other), "the tab line lists both tabs");
  Assert.ok(unmarked(tab) && unmarked(other), "no mark before any agent call");
  Assert.equal(hereText(), "", "and no words in the status bar");

  const c = await granted(tab);
  // The call that just ended acted in the tab: marked for 3 s after it.
  const ended = Date.now();
  await waitUntil(() => marked(tab), "the tab is marked after the call");
  Assert.equal(hereText(), "◇ \u2068example-agent\u2069 working here", "the bar names the agent");
  Assert.ok(unmarked(other), "a tab the call did not act in is not marked");
  const mark = lineMark(tab) as Element;
  Assert.equal(mark.getAttribute("aria-hidden"), "true", "the glyph is not read alone");
  Assert.stringContains(
    lineEntry(tab)?.textContent ?? "",
    "agent at work",
    "its words are read in its place",
  );
  await waitUntil(() => unmarked(tab), "the mark ends after the call");
  Assert.greaterOrEqual(Date.now() - ended, MARK_MS - 50, "not before 3 s after the call");
  await waitUntil(() => hereText() === "", "and the bar's words with it");

  // A call that acts for longer than 3 s keeps the tab marked all the while.
  const id = c.request("agent-wait", { tab: idOf(tab), text: "never on this page", timeout: 5 });
  await waitUntil(() => marked(tab), "marked as soon as the call acts");
  await new Promise((resolve) => setTimeout(resolve, MARK_MS + 500));
  Assert.ok(marked(tab), "still marked while the call acts, past 3 s");
  Assert.equal(hereText(), "◇ \u2068example-agent\u2069 working here", "and named in the bar");
  // Another tab shown: the bar no longer says it, the line still marks the tab.
  gBrowser.selectedTab = other;
  await waitUntil(() => hereText() === "", "the bar speaks only of the tab it shows");
  Assert.ok(marked(tab), "the line still marks the tab the agent acts in");
  gBrowser.selectedTab = tab;
  const r = await c.response(id);
  Assert.ok(r.ok, `the wait answers: ${r.error?.message}`);
  Assert.ok(marked(tab), "marked just after the call ends");
  await waitUntil(() => unmarked(tab), "then the mark ends");

  // A call that waits for the user's answer, or is denied, acts nowhere.
  const asker = await connectAgent("other-agent", { track: clients });
  const asked = asker.request("agent-elements", { tab: idOf(other) });
  const q = await question();
  await new Promise((resolve) => setTimeout(resolve, 300));
  Assert.ok(unmarked(other), "no mark while the question waits");
  AgentGate.answer(q.id, { kind: "deny" });
  const denied = await asker.response(asked);
  Assert.ok(!denied.ok, "the call is denied");
  await new Promise((resolve) => setTimeout(resolve, 300));
  Assert.ok(unmarked(other), "a denied call marks nothing");
  gBrowser.selectedTab = other;
  await new Promise((resolve) => setTimeout(resolve, 300));
  Assert.equal(hereText(), "", "and the bar names no agent");
});

addTidyTask(async function mark_is_outside_the_page() {
  await mcp(true);
  const tab = await openAgentTab();
  await openAgentTab();
  await show(tab);
  const page = () =>
    SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.documentElement.outerHTML);
  const before = await page();
  const c = await granted(tab);
  const id = c.request("agent-wait", { tab: idOf(tab), text: "never on this page", timeout: 2 });
  await waitUntil(() => marked(tab) && hereText() !== "", "the tab is marked");
  // Both marks are drawn by the browser window, in its own document, outside the page.
  const mark = lineMark(tab) as Element;
  const here = document
    .getElementById("vimma-statusbar")
    ?.querySelector('[data-segment="agent-here"]') as Element;
  Assert.equal(mark.ownerDocument, document, "the tab mark is the window's");
  Assert.equal(here.ownerDocument, document, "and so are the bar's words");
  Assert.ok(!tab.linkedBrowser.contains(mark), "neither is inside the page's browser");
  Assert.equal(await page(), before, "the page is as it was: nothing was drawn into it");
  // Static: nothing moves, so it reads the same under reduced motion (P11).
  const style = window.getComputedStyle(mark);
  Assert.equal(style.animationName, "none", "the mark has no animation");
  Assert.equal(style.transitionDuration, "0s", "and no transition");
  const r = await c.response(id);
  Assert.ok(r.ok, `the wait answers: ${r.error?.message}`);
});

addTidyTask(async function mark_lasts_for_each_call() {
  await mcp(true);
  const tab = await openAgentTab();
  await openAgentTab();
  await show(tab);
  const c = await granted(tab);
  await waitUntil(() => unmarked(tab), "the first call's mark ended");
  // A second request under the id of one in flight is refused, so a quick call cannot end the
  // mark of a long one that runs under the same id.
  const id = c.request("agent-wait", { tab: idOf(tab), text: "never on this page", timeout: 6 });
  await waitUntil(() => marked(tab), "marked while the wait acts");
  const again = c.request("agent-elements", { tab: idOf(tab) }, id as number);
  const refused = await c.response(again);
  Assert.ok(!refused.ok, "a request under an id in flight is refused");
  Assert.stringContains(refused.error?.message ?? "", "in flight", "and says why");
  await new Promise((resolve) => setTimeout(resolve, MARK_MS + 500));
  Assert.ok(marked(tab), "the wait still marks the tab past 3 s");
  const r = await c.response(id);
  Assert.ok(r.ok, `the wait answers: ${r.error?.message}`);
});
