/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-main-tab.md (security.md M6). Each MCP session, and each task of
// Vimma's own agent, works in one main tab: a `vimma_open` without `tab` loads into it rather
// than adding a tab, and a second tab opens only with `new_tab: true`. Each test counts the agent
// workspace's tabs before and after the opens.

/* global waitUntil, question -- from head.js */

"use strict";

/* global connectAgent, tidyTask -- from head_vimma_control.js */
/* global PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentTabEnds } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-commands.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentHandoff } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/agent-handoff.mjs",
);
const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;

add_setup(async () => {
  // Conversations are stored, encrypted with OSKeyStore: under a test label, never the user's.
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
});

const configBefore = McpHost.config;

registerCleanupFunction(async () => {
  AgentTabEnds._windowMsForTests = null;
  McpHost.configure(configBefore);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
});

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
/** Every tab of the agent workspace's containers, the conversations' included. */
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;
const gone = (tab: MozTabbrowserTab) => tab.closing || !tab.isConnected;
const urlOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.currentURI.spec);

async function mcp(on: boolean) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** A tab the user opened in the agent workspace, loaded with `url`, hidden while main shows. */
async function openAgentTab(url = PAGE) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** The tab the user finds on switching to the empty agent workspace, which stays shown. */
async function showAgentWorkspace() {
  ww().switchTo({ id: agent().id });
  await waitUntil(() => agentTabs().length === 1, "the agent workspace's new tab opens");
  const tab = agentTabs()[0] as MozTabbrowserTab;
  await waitUntil(() => !tab.hasAttribute("busy"), "and has loaded");
  return tab;
}

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask). */
async function putBack() {
  AgentTabEnds._windowMsForTests = 0;
  McpHost.configure(configBefore);
  AgentChat.stopAll();
  for (const c of AgentChat.list()) await AgentChat.delete(c.id);
  for (const c of clients.splice(0)) c.close();
  await waitUntil(() => AgentGate.connections.length === 0, "the agents are gone");
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  AgentTabEnds._windowMsForTests = null;
  await mcp(false);
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

let sessions = 0;
const newSession = () => (++sessions).toString(16).padStart(64, "6");
const agentClient = () =>
  connectAgent("claude-code", { track: clients, hello: { session: newSession() } });

/** The client's plan for the test pages' site, answered with a grant. */
async function grant(c: Client) {
  const id = c.request("agent-plan", { task: "Read pages", sites: ["example.com"] });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `the plan is allowed with a grant: ${JSON.stringify(r.error)}`);
}

type Opened = { tab: string; idle?: true; count?: number; main?: true };

/** An open under the grant, which must run; its result. */
async function openTab(c: Client, url: string, args: Record<string, unknown> = {}) {
  const r = await c.call("agent-open", { url, ...args });
  Assert.ok(r.ok, `the open of ${url} runs: ${JSON.stringify(r.error)}`);
  return r.result as Opened;
}

const tabOf = (id: string) =>
  gBrowser.tabs.find((t) => !t.closing && idOf(t) === id) as MozTabbrowserTab;

/** What the model read in a conversation's tool results, in order. */
async function toolTexts(id: number) {
  const result = await AgentChat.done(id);
  return result.messages
    .filter((m) => m.role === "tool")
    .flatMap((m) => m.results)
    .map((r) => r.content.map((x) => (x.type === "text" ? x.text : "")).join(""));
}

addTidyTask(async function test_an_mcp_agent_loads_every_page_into_its_main_tab() {
  await mcp(true);
  // No idle tab: a page the user keeps open in the agent workspace, which no agent takes.
  const users = await openAgentTab(PAGE);
  const c = await agentClient();
  await grant(c);
  const before = agentTabs().length;
  const first = await openTab(c, `${PAGE}?1`);
  Assert.equal(first.count, 1, "the first open makes the session's one tab");
  Assert.equal(agentTabs().length, before + 1, "one tab more");
  const main = tabOf(first.tab);

  const second = await openTab(c, `${PAGE}?2`);
  Assert.equal(second.tab, first.tab, "the next open loads into the same tab");
  Assert.equal(second.main, true, "and says it is the main tab");
  Assert.equal(second.count, undefined, "with no count of new tabs");
  await waitUntil(() => urlOf(main).endsWith("?2"), "the main tab shows the second page");
  Assert.equal(agentTabs().length, before + 1, "no tab was added");
  Assert.equal(urlOf(users), PAGE, "the user's page stays as it was");

  // A second tab only when asked for, and the main tab stays the main one.
  const side = await openTab(c, `${PAGE}?side`, { new_tab: true });
  Assert.notEqual(side.tab, first.tab, "new_tab opens a tab of its own");
  Assert.equal(side.count, 2, "the session has two tabs");
  Assert.equal(agentTabs().length, before + 2, "one tab more");
  const third = await openTab(c, `${PAGE}?3`);
  Assert.equal(third.tab, first.tab, "an open without tab still loads into the main tab");
  Assert.equal(agentTabs().length, before + 2, "and adds none");

  // A tab named and new_tab do not come together.
  const both = await c.call("agent-open", { url: PAGE, tab: first.tab, new_tab: true });
  Assert.equal(both.ok, false, "tab with new_tab is refused");
});

addTidyTask(async function test_the_first_open_takes_the_idle_tab_as_the_main_tab() {
  await mcp(true);
  const idle = await showAgentWorkspace();
  const c = await agentClient();
  await grant(c);
  Assert.equal(agentTabs().length, 1, "one tab before the first open");
  const first = await openTab(c, `${PAGE}?1`);
  Assert.equal(first.tab, idOf(idle), "the first open takes the tab the user sees");
  Assert.equal(first.idle, true, "and says so");
  const next = await openTab(c, `${PAGE}?2`);
  Assert.equal(next.tab, idOf(idle), "the next one loads there too");
  Assert.equal(next.main, true, "as the main tab");
  await waitUntil(() => urlOf(idle).endsWith("?2"), "the tab the user sees shows it");
  Assert.equal(agentTabs().length, 1, "still one tab");
  Assert.equal(gBrowser.selectedTab, idle, "which stays selected");
});

addTidyTask(async function test_a_closed_or_handed_main_tab_is_replaced_by_a_new_one() {
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const conn = AgentGate.grants()[0]?.conn;
  const first = await openTab(c, `${PAGE}?1`);
  // Handed to the user: the agent never loads over it, so the next open opens a new tab.
  const handed = tabOf(first.tab);
  AgentHandoff.hand(conn, handed, { site: "example.com" });
  const next = await openTab(c, `${PAGE}?2`);
  Assert.notEqual(next.tab, first.tab, "a handed main tab is passed by");
  Assert.equal(next.main, undefined, "a new tab");
  Assert.ok(urlOf(handed).endsWith("?1"), "the handed tab keeps its page");
  // The new tab is the main tab now; closed, the next open makes another.
  const after = await openTab(c, `${PAGE}?3`);
  Assert.equal(after.tab, next.tab, "the replacement is the main tab");
  const closed = await c.call("agent-close", { tab: next.tab });
  Assert.ok(closed.ok, `the agent closes its main tab: ${JSON.stringify(closed.error)}`);
  const last = await openTab(c, `${PAGE}?4`);
  Assert.ok(![first.tab, next.tab].includes(last.tab), "a closed main tab is replaced");
  Assert.equal(last.main, undefined, "by a new tab");
});

addTidyTask(async function test_two_opens_at_once_are_two_tabs() {
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const first = await openTab(c, `${PAGE}?1`);
  const before = agentTabs().length;
  // Sent together: the second finds the main tab loading, so it opens a tab of its own.
  const a = c.request("agent-open", { url: `${PAGE}?a`, elements: true });
  const b = c.request("agent-open", { url: `${PAGE}?b`, elements: true });
  const [ra, rb] = [await c.response(a), await c.response(b)];
  Assert.ok(ra.ok && rb.ok, `both run: ${JSON.stringify([ra.error, rb.error])}`);
  Assert.equal(ra.result.tab, first.tab, "the first loads into the main tab");
  Assert.notEqual(rb.result.tab, first.tab, "the second, sent meanwhile, opens a new tab");
  Assert.equal(agentTabs().length, before + 1, "one tab more, not a page lost");
});

addTidyTask(async function test_a_conversation_works_in_one_tab_across_its_tasks() {
  const conv = AgentChat.create({ provider: PROVIDER });
  const before = agentTabs().length;
  await AgentChat.send(
    conv.id,
    script([
      { call: "vimma_open", args: { url: `${PAGE}?first` } },
      { call: "vimma_open", args: { url: `${PAGE}?second` } },
      { reply: "done" },
    ]),
  );
  const said = await toolTexts(conv.id);
  Assert.ok(said[1]?.includes("loaded into your main tab"), `the model read it: ${said[1]}`);
  Assert.equal(agentTabs().length, before + 1, "one task, one tab");
  const tab = AgentChat.lastTab(conv.id) as MozTabbrowserTab;
  Assert.ok(urlOf(tab).endsWith("?second"), "showing the last page");

  // The next task's first open loads into the tab the conversation has, not a new one.
  const count = agentTabs().length;
  await AgentChat.send(
    conv.id,
    script([{ call: "vimma_open", args: { url: `${PAGE}?third` } }, { reply: "done" }]),
  );
  const next = await toolTexts(conv.id);
  Assert.ok(
    next.at(-1)?.includes("loaded into your main tab"),
    `the model read where: ${next.at(-1)}`,
  );
  Assert.equal(agentTabs().length, count, "no tab was added");
  Assert.ok(!gone(tab) && urlOf(tab).endsWith("?third"), "the same tab shows the page");
});

addTidyTask(async function test_a_task_started_from_the_users_own_tab_never_uses_it() {
  // The user starts the task from their own workspace: that tab is not the agent's.
  const users = gBrowser.selectedTab;
  const before = urlOf(users);
  const count = agentTabs().length;
  const conv = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    conv.id,
    script([{ call: "vimma_open", args: { url: `${PAGE}?mine` } }, { reply: "done" }]),
  );
  await AgentChat.done(conv.id);
  Assert.equal(urlOf(users), before, "the user's tab keeps its page");
  Assert.equal(gBrowser.selectedTab, users, "and stays selected");
  Assert.equal(agentTabs().length, count + 1, "one tab of the agent workspace is opened");
  const tab = AgentChat.lastTab(conv.id) as MozTabbrowserTab;
  Assert.ok(WorkspaceStore.isAgentContainer(tab.userContextId), "in its container");
});

addTidyTask(async function test_a_task_started_from_an_idle_agent_tab_works_there() {
  // The conversation keeps a tab from its last task; the user then starts the next one while
  // looking at the agent workspace's blank tab.
  const conv = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    conv.id,
    script([{ call: "vimma_open", args: { url: `${PAGE}?kept` } }, { reply: "done" }]),
  );
  await AgentChat.done(conv.id);
  const kept = AgentChat.lastTab(conv.id) as MozTabbrowserTab;
  ww().switchTo({ id: agent().id });
  const blank = gBrowser.addTrustedTab("about:blank", {
    userContextId: agent().userContextId,
  });
  gBrowser.selectedTab = blank;
  await waitUntil(() => gBrowser.selectedTab === blank, "the user looks at the blank tab");
  const count = agentTabs().length;
  await AgentChat.send(
    conv.id,
    script([{ call: "vimma_open", args: { url: `${PAGE}?here` } }, { reply: "done" }]),
  );
  await AgentChat.done(conv.id);
  Assert.ok(gone(blank), "the blank tab was taken, reopened in the conversation's container");
  const here = AgentChat.lastTab(conv.id) as MozTabbrowserTab;
  Assert.ok(urlOf(here).endsWith("?here"), "the page loaded where the user looks");
  Assert.equal(gBrowser.selectedTab, here, "which is selected, in the blank tab's place");
  Assert.ok(gone(kept) || urlOf(kept).endsWith("?kept"), "the earlier tab was not loaded over");
  Assert.ok(agentTabs().length <= count, "no tab was added");
});

addTidyTask(async function test_a_new_conversation_started_on_the_agent_home_tab_works_there() {
  // The user looks at the agent workspace's own tab, the start page it opens when empty, and
  // starts a new conversation there: the agent's pages show in that tab, without a switch.
  const home = await showAgentWorkspace();
  const ws = ww().model.active;
  const conv = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    conv.id,
    script([
      { call: "vimma_open", args: { url: `${PAGE}?one` } },
      { call: "vimma_open", args: { url: `${PAGE}?two` } },
      { reply: "done" },
    ]),
  );
  await AgentChat.done(conv.id);
  Assert.equal(agentTabs().length, 1, "one tab, the home tab's");
  const tab = gBrowser.selectedTab;
  Assert.ok(urlOf(tab).endsWith("?two"), `the selected tab shows the page: ${urlOf(tab)}`);
  Assert.equal(AgentChat.lastTab(conv.id), tab, "it is the conversation's tab");
  Assert.equal(ww().model.active, ws, "the agent workspace stays shown");
  Assert.ok(gone(home) || home === tab, "the home tab became the agent's tab");
});

addTidyTask(async function test_an_mcp_agent_works_in_the_agent_home_tab_the_user_watches() {
  await mcp(true);
  const home = await showAgentWorkspace();
  const ws = ww().model.active;
  const c = await agentClient();
  await grant(c);
  await openTab(c, `${PAGE}?one`);
  await openTab(c, `${PAGE}?two`);
  Assert.equal(agentTabs().length, 1, "one tab");
  Assert.equal(gBrowser.selectedTab, home, "the home tab stays selected");
  await waitUntil(() => urlOf(home).endsWith("?two"), "and shows the page");
  Assert.equal(ww().model.active, ws, "the agent workspace stays shown");
  // A second tab, then the session's end: Vimma closes that one and keeps the tab the user is
  // watching, now an agent tab, in the workspace that stays shown.
  const second = tabOf((await openTab(c, `${PAGE}?three`, { new_tab: true })).tab);
  AgentTabEnds._windowMsForTests = 0;
  c.close();
  await waitUntil(() => gone(second), "the session's other tab is closed at its end");
  Assert.ok(!gone(home), "the watched tab stays");
  Assert.equal(gBrowser.selectedTab, home, "selected");
  Assert.ok(urlOf(home).endsWith("?two"), "with the agent's page");
  Assert.equal(ww().model.active, ws, "and the agent workspace stays shown");
});
