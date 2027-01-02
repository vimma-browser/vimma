/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-one-question.md behaviours 15 to 19, decisions 15 to 18 (security.md M6
// and the rules on a session's tabs). An agent starts in the tab already open in the agent
// workspace, holds at most `[mcp] max_tabs` tabs it opened, closes only its own tabs, and Vimma
// closes the tabs a session opened when it ends, after the reconnect window, but a tab handed to
// the user, a tab the user is looking at and the workspace's last tab, which is blanked.

/* global waitUntil, waitForNotice, question -- from head.js */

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
const { NOT_YOUR_TAB, tabCapRefusal } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-owners.mjs",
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
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;
const gone = (tab: MozTabbrowserTab) => tab.closing || !tab.isConnected;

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

/**
 * The tab the user finds on switching to the empty agent workspace, left there on switching
 * back to main: the idle tab of behaviour 15.
 */
async function idleAgentTab() {
  ww().switchTo({ id: agent().id });
  await waitUntil(() => agentTabs().length === 1, "the agent workspace's new tab opens");
  const tab = agentTabs()[0] as MozTabbrowserTab;
  await waitUntil(() => !tab.hasAttribute("busy"), "and has loaded");
  ww().switchTo({ id: mainId() });
  return tab;
}

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask). */
async function putBack() {
  // A session's end, at once: no timer of this task closes tabs in the next.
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

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** A `vimma-ctl mcp` session's id, one per test, so that no end of one reaches another's. */
let sessions = 0;
const newSession = () => (++sessions).toString(16).padStart(64, "5");

/** An agent connection, after its agent-hello, of `vimma-ctl mcp` process `session` if given. */
const agentClient = (name = "claude-code", session?: string) =>
  connectAgent(name, { track: clients, hello: session ? { session } : {} });

/**
 * The client's plan for the test pages' site, answered with a grant: its opens there then run
 * unasked (agent-task-sites, security.md M109).
 */
async function grant(c: Client) {
  const id = c.request("agent-plan", { task: "Compare pages", sites: ["example.com"] });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `the plan is allowed with a grant: ${JSON.stringify(r.error)}`);
}

/**
 * An open of a new tab under the grant, which must run; its result. Without `new_tab` an open
 * loads into the session's main tab (agent-main-tab behaviour 1); the idle tab is still taken.
 */
async function openNew(c: Client, url: string) {
  const r = await c.call("agent-open", { url, new_tab: true });
  Assert.ok(r.ok, `the open of ${url} runs: ${JSON.stringify(r.error)}`);
  return r.result as { tab: string; idle?: true; count?: number };
}

/** The open tab with id `id`. */
const tabOf = (id: string) =>
  gBrowser.tabs.find((t) => !t.closing && idOf(t) === id) as MozTabbrowserTab;

/** The `[mcp]` config in force with `maxTabs`. */
function withMaxTabs(maxTabs: number) {
  McpHost.configure({
    workspace: "agent",
    askTimeout: 50,
    grantMinutes: 0,
    grantMaxMinutes: 480,
    maxReadChars: 200000,
    notify: false,
    downloadDir: "~/Downloads/vimma-agent",
    downloadMaxMb: 200,
    clamavMaxAgeDays: 7,
    openPerMinute: 15,
    loadPerMinute: 60,
    ...McpHost.config,
    maxTabs,
  });
}

addTidyTask(async function test_the_first_open_loads_into_the_idle_tab_and_adds_none() {
  await mcp(true);
  const idle = await idleAgentTab();
  const main = gBrowser.selectedTab;
  const c = await agentClient();
  await grant(c);
  const r = await openNew(c, PAGE);
  Assert.equal(r.tab, idOf(idle), "the open used the tab that was there");
  Assert.equal(r.idle, true, "and says so");
  Assert.equal(r.count, undefined, "with no count of new tabs");
  await waitUntil(
    () => String(idle.linkedBrowser.currentURI.spec) === PAGE,
    "the idle tab shows the page",
  );
  Assert.equal(agentTabs().length, 1, "no tab was added beside it");
  Assert.equal(ww().model.active, mainId(), "no workspace was switched");
  Assert.equal(gBrowser.selectedTab, main, "and the user's tab stays selected");

  // The next open opens a new tab, in the background, and says how many the agent has.
  const next = await openNew(c, `${PAGE}?2`);
  Assert.notEqual(next.tab, idOf(idle), "a new tab");
  Assert.equal(next.count, 2, "the agent has two tabs open");
  Assert.equal(next.idle, undefined, "not the idle tab");
  Assert.equal(agentTabs().length, 2, "two agent tabs");

  // vimma_tabs marks both as the agent's own, and :mcp names them.
  const listed = await c.call("agent-tabs");
  Assert.deepEqual(
    listed.result.tabs.map((t: { id: string; yours: boolean }) => [t.id, t.yours]),
    [
      [idOf(idle), true],
      [next.tab, true],
    ],
    "both tabs are the agent's",
  );
  const status = McpHost.run(
    "",
    () => {},
    () => {},
  ) as string;
  Assert.ok(
    status.includes(`tabs open: claude-code ${idOf(idle)}, ${next.tab}`),
    `:mcp lists the agent's tabs: ${status}`,
  );
});

addTidyTask(async function test_a_tab_that_showed_a_page_is_not_idle() {
  await mcp(true);
  const shown = await openAgentTab(PAGE);
  // A tab that showed a page, then a blank one, has history the agent must not take over.
  const back = await openAgentTab(`${PAGE}?back`);
  BrowserTestUtils.startLoadingURIString(back.linkedBrowser, "about:blank");
  await BrowserTestUtils.browserLoaded(back.linkedBrowser, false, "about:blank");
  const c = await agentClient();
  await grant(c);
  const r = await openNew(c, `${PAGE}?agent`);
  Assert.ok(![idOf(shown), idOf(back)].includes(r.tab), "the agent opened a tab of its own");
  Assert.equal(r.idle, undefined, "no tab was idle");
  Assert.equal(r.count, 1, "its one tab");
  Assert.equal(String(shown.linkedBrowser.currentURI.spec), PAGE, "the user's page stays");
  Assert.equal(String(back.linkedBrowser.currentURI.spec), "about:blank", "and so does the other");

  // The listing says which are the user's.
  const listed = await c.call("agent-tabs");
  const yours = Object.fromEntries(
    listed.result.tabs.map((t: { id: string; yours: boolean }) => [t.id, t.yours]),
  );
  Assert.deepEqual(
    [yours[idOf(shown)], yours[idOf(back)], yours[r.tab]],
    [false, false, true],
    "the user's tabs are marked as theirs",
  );
});

addTidyTask(async function test_a_conversation_gets_the_idle_tab_in_its_own_container() {
  const idle = await idleAgentTab();
  const conv = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    conv.id,
    script([{ call: "vimma_open", args: { url: PAGE } }, { reply: "done" }]),
  );
  const result = await AgentChat.done(conv.id);
  const tool = result.messages.filter((m) => m.role === "tool").flatMap((m) => m.results);
  const said = tool[0]?.content.map((x) => (x.type === "text" ? x.text : "")).join("") ?? "";
  Assert.ok(
    said.includes("loaded into the agent workspace's open tab"),
    `the model read where it opened: ${said}`,
  );
  Assert.ok(gone(idle), "the idle tab was reopened");
  const tabs = agentTabs();
  Assert.equal(tabs.length, 1, "in its place: no tab beside it");
  const [tab] = tabs as [MozTabbrowserTab];
  Assert.notEqual(tab.userContextId, agent().userContextId, "in the conversation's container");
  Assert.equal(String(tab.linkedBrowser.currentURI.spec), PAGE, "showing the page");
  Assert.equal(AgentChat.lastTab(conv.id), tab, "the tab its agent used last, which stays");
});

addTidyTask(async function test_an_open_past_max_tabs_is_refused_and_names_the_open_tabs() {
  await mcp(true);
  withMaxTabs(2);
  const c = await agentClient();
  await grant(c);
  const a = await openNew(c, `${PAGE}?a`);
  const b = await openNew(c, `${PAGE}?b`);
  Assert.equal(b.count, 2, "two tabs, the most");
  const asked = AgentGate.log.length;
  const r = await c.call("agent-open", { url: `${PAGE}?c`, new_tab: true });
  Assert.ok(!r.ok, "the third open is refused");
  Assert.equal(r.error?.code, "failed", "as a refusal with its next step");
  Assert.equal(r.error?.message, tabCapRefusal([a.tab, b.tab]), "naming the open tabs");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.equal(agentTabs().length, 2, "no tab was opened");
  Assert.equal(AgentGate.log[0].outcome, "tab-cap", ":mcp log says why");
  Assert.equal(AgentGate.log.length, asked + 1, "once");

  // Both ways on: a load into one of its tabs, and a close that makes room.
  const into = await c.call("agent-open", { url: `${PAGE}?d`, tab: a.tab });
  Assert.ok(into.ok, "a load into its tab runs");
  Assert.ok((await c.call("agent-close", { tab: b.tab })).ok, "it closes one");
  const e = await openNew(c, `${PAGE}?e`);
  Assert.equal(e.count, 2, "and opens again");

  // Without a grant too, the cap refuses before the question.
  AgentGate.revoke();
  const after = await c.call("agent-open", { url: `${PAGE}?f`, new_tab: true });
  Assert.equal(after.error?.message, tabCapRefusal([a.tab, e.tab]), "refused");
  Assert.equal(AgentGate.waiting.length, 0, "and nothing was asked");
});

addTidyTask(
  async function test_a_session_that_ends_has_its_tabs_closed_after_the_reconnect_window() {
    await mcp(true);
    AgentTabEnds._windowMsForTests = 1500;
    const c = await agentClient("claude-code", newSession());
    await grant(c);
    const a = tabOf((await openNew(c, `${PAGE}?a`)).tab);
    const b = tabOf((await openNew(c, `${PAGE}?b`)).tab);
    const users = await openAgentTab(`${PAGE}?user`);
    const closedAt = Date.now();
    c.close();
    await waitUntil(() => AgentGate.connections.length === 0, "the agent is gone");
    Assert.ok(!gone(a) && !gone(b), "its tabs stay open while it may reconnect");
    await waitForNotice("closed 2 tabs of claude-code");
    Assert.ok(gone(a) && gone(b), "then Vimma closes them");
    Assert.greaterOrEqual(Date.now() - closedAt, 1400, "after the window, not before");
    Assert.ok(!gone(users), "the user's tab stays");
  },
);

addTidyTask(async function test_a_reconnect_within_two_minutes_keeps_the_tabs() {
  await mcp(true);
  AgentTabEnds._windowMsForTests = 60_000;
  const session = newSession();
  const c = await agentClient("claude-code", session);
  await grant(c);
  const a = await openNew(c, `${PAGE}?a`);
  c.close();
  await waitUntil(() => AgentGate.connections.length === 0, "the agent is gone");
  const again = await agentClient("claude-code", session);
  Assert.ok(!gone(tabOf(a.tab)), "its tab is still open");
  const listed = await again.call("agent-tabs");
  Assert.ok(listed.ok, "the reconnect keeps its grant");
  Assert.deepEqual(
    listed.result.tabs.map((t: { id: string; yours: boolean }) => [t.id, t.yours]),
    [[a.tab, true]],
    "and the tab is still its own",
  );
  Assert.ok((await again.call("agent-close", { tab: a.tab })).ok, "which it may close");
});

addTidyTask(async function test_a_handed_off_tab_and_the_selected_tab_are_kept() {
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const conn = AgentGate.grants()[0]?.conn;
  const handed = tabOf((await openNew(c, `${PAGE}?handed`)).tab);
  const selected = tabOf((await openNew(c, `${PAGE}?selected`)).tab);
  const closed = tabOf((await openNew(c, `${PAGE}?closed`)).tab);
  // The user looks at one of them, then the agent hands another over (its visit is to come).
  ww().switchTo({ id: agent().id });
  gBrowser.selectedTab = selected;
  await waitUntil(() => gBrowser.selectedTab === selected, "the user looks at one");
  AgentHandoff.hand(conn, handed, { site: "example.com" });
  Assert.ok(AgentHandoff.marked(handed), "a tab handed to the user");
  c.close();
  await waitForNotice("closed 1 tab of claude-code · kept 2 it left for you");
  Assert.ok(gone(closed), "the rest is closed");
  Assert.ok(!gone(handed), "the handed tab stays for the user");
  Assert.ok(!gone(selected), "and so does the one they look at");
});

addTidyTask(async function test_a_visited_checkout_is_kept_until_its_lock_ends() {
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const conn = AgentGate.grants()[0]?.conn;
  const checkout = tabOf((await openNew(c, `${PAGE}?checkout`)).tab);
  const closed = tabOf((await openNew(c, `${PAGE}?other`)).tab);
  AgentHandoff.hand(conn, checkout, { site: "example.com" });
  // The user goes there, starts paying, and steps away for a moment (to find a code).
  ww().switchTo({ id: agent().id });
  gBrowser.selectedTab = checkout;
  await waitUntil(() => gBrowser.selectedTab === checkout, "the user is at the checkout");
  ww().switchTo({ id: mainId() });
  Assert.ok(!AgentHandoff.marked(checkout), "visited: no longer marked");
  Assert.notEqual(AgentHandoff.what(checkout), null, "but its lock holds");
  c.close();
  await waitForNotice("closed 1 tab of claude-code · kept 1 it left for you");
  Assert.ok(gone(closed), "the rest is closed");
  Assert.ok(!gone(checkout), "the checkout the user is paying in stays");
});

addTidyTask(async function test_a_new_tab_the_user_is_typing_in_is_not_idle() {
  const idle = await idleAgentTab();
  ww().switchTo({ id: agent().id });
  gBrowser.selectedTab = idle;
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the user is in the address bar");
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const r = await openNew(c, PAGE);
  Assert.notEqual(r.tab, idOf(idle), "the open does not take the tab the user is typing in");
  Assert.equal(r.idle, undefined, "and opens a new one");
  Assert.ok(gURLBar.focused, "the address bar keeps the focus");
});

addTidyTask(async function test_a_tab_a_page_opened_is_not_idle() {
  ww().switchTo({ id: agent().id });
  const shared = agent().userContextId;
  const page = gBrowser.addTab(PAGE, {
    userContextId: shared,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(page.linkedBrowser, false, PAGE);
  const opened = gBrowser.addTab("about:blank", {
    userContextId: shared,
    openerBrowser: page.linkedBrowser,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  for (const t of agentTabs()) if (t !== opened && t !== page) BrowserTestUtils.removeTab(t);
  gBrowser.selectedTab = opened;
  await waitUntil(() => gBrowser.selectedTab === opened, "the opened tab is shown");
  ww().switchTo({ id: mainId() });
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const r = await openNew(c, `${PAGE}?mine`);
  Assert.notEqual(r.tab, idOf(opened), "a tab a page opened is not the idle tab");
  Assert.equal(r.idle, undefined, "the open adds a tab");
});

addTidyTask(async function test_the_last_tab_is_blanked_not_closed() {
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const only = tabOf((await openNew(c, PAGE)).tab);
  c.close();
  await waitForNotice("closed 1 tab of claude-code");
  Assert.ok(gone(only), "its tab is closed");
  await waitUntil(() => agentTabs().length === 1, "a start page takes its place");
  const [blank] = agentTabs() as [MozTabbrowserTab];
  Assert.equal(blank.userContextId, agent().userContextId, "in the workspace's own container");
  await waitUntil(() => !blank.hasAttribute("busy"), "loaded");

  // It is the next agent's idle tab.
  const next = await agentClient("codex");
  await grant(next);
  const r = await openNew(next, `${PAGE}?next`);
  Assert.equal(r.tab, idOf(blank), "the next agent starts in it");
  Assert.equal(r.idle, true, "as the open tab");
});

addTidyTask(async function test_an_agent_cannot_close_a_tab_the_user_opened() {
  await mcp(true);
  const users = await openAgentTab(`${PAGE}?user`);
  // Without a grant, refused before the question.
  const c = await agentClient();
  let r = await c.call("agent-close", { tab: idOf(users) });
  Assert.ok(!r.ok, "the close is refused");
  Assert.equal(r.error?.code, "failed", "as a refusal with its next step");
  Assert.equal(r.error?.message, NOT_YOUR_TAB, "saying whose it is");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.equal(AgentGate.log[0].outcome, "not-yours", ":mcp log says why");
  await grant(c);
  r = await c.call("agent-close", { tab: idOf(users) });
  Assert.equal(r.error?.message, NOT_YOUR_TAB, "under a grant too");
  Assert.ok(!gone(users), "the user's tab stays open");

  // Another agent's tab is not this one's either.
  const other = await agentClient("codex");
  await grant(other);
  const theirs = await openNew(other, `${PAGE}?theirs`);
  r = await c.call("agent-close", { tab: theirs.tab });
  Assert.equal(r.error?.message, NOT_YOUR_TAB, "another agent's tab is refused");
  Assert.ok(!gone(tabOf(theirs.tab)), "and stays open");

  // Its own closes.
  const mine = await openNew(c, `${PAGE}?mine`);
  Assert.ok((await c.call("agent-close", { tab: mine.tab })).ok, "its own tab closes");
});

addTidyTask(async function test_the_users_tabs_survive_a_sessions_end() {
  await mcp(true);
  const users = await openAgentTab(`${PAGE}?user`);
  const c = await agentClient();
  const other = await agentClient("codex");
  await grant(c);
  await grant(other);
  const mine = tabOf((await openNew(c, `${PAGE}?mine`)).tab);
  const theirs = tabOf((await openNew(other, `${PAGE}?theirs`)).tab);
  c.close();
  await waitForNotice("closed 1 tab of claude-code");
  Assert.ok(gone(mine), "the agent's tab is closed");
  Assert.ok(!gone(users), "the user's tab stays");
  Assert.ok(!gone(theirs), "and so does another agent's");
});

addTidyTask(async function test_ending_a_grant_closes_nothing() {
  await mcp(true);
  const c = await agentClient();
  await grant(c);
  const a = tabOf((await openNew(c, `${PAGE}?a`)).tab);
  const b = tabOf((await openNew(c, `${PAGE}?b`)).tab);
  AgentGate.revoke();
  Assert.equal(AgentGate.grants().length, 0, "the grant ended");
  // A turn for anything a revoke might start.
  await TestUtils.waitForTick();
  Assert.ok(!gone(a) && !gone(b), "its tabs stay open, since the agent may ask again");
});

addTidyTask(async function test_a_tasks_tabs_close_when_it_ends_but_the_one_used_last() {
  const conv = AgentChat.create({ provider: PROVIDER });
  const said = () =>
    AgentChat.transcript(conv.id)
      .entries.map((e) => e.text ?? "")
      .join("\n");
  await AgentChat.send(
    conv.id,
    script([
      { call: "vimma_open", args: { url: `${PAGE}?first` } },
      { call: "vimma_open", args: { url: `${PAGE}?second`, new_tab: true } },
      { reply: "done" },
    ]),
  );
  await AgentChat.done(conv.id);
  const at = (q: string) =>
    agentTabs().find((t) => String(t.linkedBrowser.currentURI.spec).endsWith(q));
  await waitUntil(() => !at("?first"), "the task's first tab is closed");
  const kept = at("?second") as MozTabbrowserTab;
  Assert.ok(kept, "the tab its agent used last stays");
  Assert.equal(AgentChat.lastTab(conv.id), kept, "and gt goes to it");
  Assert.ok(said().includes("closed 1 tab of this task"), `the transcript says so: ${said()}`);

  // The next task goes on in the kept tab: it is that task's, closed at its end unless last.
  // Since agent-main-tab behaviour 4 its first open loads into it, so a second tab is asked for.
  await AgentChat.send(
    conv.id,
    script([
      { call: "vimma_open", args: { url: `${PAGE}?third`, new_tab: true } },
      { reply: "done" },
    ]),
  );
  await AgentChat.done(conv.id);
  await waitUntil(() => gone(kept), "the earlier kept tab closes with the next task");
  Assert.ok(at("?third"), "and that task's last tab stays");
});
