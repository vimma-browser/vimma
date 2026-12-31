/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-chat-v2.md, Behaviours 17-19 (V9, V10). `gt` in the chat window's
// normal mode, and `:agent tab`, select the conversation's tab its agent used last, in the
// agent workspace, and the window stays open; `:agent release` makes the selected tab of the
// conversation owned by none, so an MCP connection lists it and the conversation's model no
// longer reaches it; giving or releasing another conversation's tab names that conversation.
// The model is the scripted server of head_vimma_agent_model.js.

"use strict";

/* global tidyTask, Client -- from head_vimma_control.js */
/* global held, PROVIDER, script, openStep -- from head_vimma_agent_model.js */
/* global add_setup, focusContent, vimmaStateOf, waitUntil, runCommandLine, shownNoticeText -- the harness and head.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const { HoverOps } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/hover-ops.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;
const LONG = `${DIR}file_vimma_agent_long.html`;
const HOVER = `${DIR}file_vimma_hover.html`;

function found<T>(value: T | null | undefined): T {
  return value as T;
}

const $ = (id: string) => document.getElementById(id);
const isOpen = () => !!$("vimma-agent-chat") && !found($("vimma-agent-chat")).hidden;
const input = () => $("vimma-agent-chat-input") as HTMLTextAreaElement;
const hostState = () => found(VimmaHost._state(window));
const openId = () => hostState().openChat().conversation as number;
const agent = () => found(WorkspaceStore.agent) as ContainedWorkspace;
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const activeName = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.id === ww().model.active)?.name;
/** The agent workspace's tabs: its own container's, and each conversation's (agent-chat-v2 V22). */
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
/** The agent tab at `url`, once it shows its title. */
async function tabAt(url: string, title: RegExp = /agent fixture/i) {
  const at = () => agentTabs().find((t) => t.linkedBrowser.currentURI.spec === url);
  await waitUntil(() => !!at(), `an agent tab at ${url}: ${transcriptText()}`);
  // The transcript names a tab by its label, which is the page's title once it has loaded.
  await waitUntil(() => title.test(found(at()).label), "the tab shows its title");
  return found(at());
}
const transcriptText = () =>
  AgentChat.transcript(openId())
    .entries.map((e) => e.text ?? "")
    .join("\n");

/** A page of the main workspace in normal mode, so `:` reaches Vimma. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

async function openChat() {
  await openPage();
  await runCommandLine("agent");
  await waitUntil(isOpen, "the chat window opened");
  await waitUntil(() => document.activeElement === input(), "its input has focus");
}

/** Focus back in the window's input, as `ctrl+b i` brings it after `gt` selected a page. */
async function focusInput() {
  const chat = hostState().openChat();
  // A tab just selected (gt) takes focus into its page only when the async tab switcher shows
  // it, once its page has painted: AsyncTabSwitcher.updateDisplay then blurs the window's focus
  // (_adjustFocusBeforeTabSwitch) and focuses the page (_adjustFocusAfterTabSwitch). On a slow
  // runner that comes well after selectedTab changed, so the input focused before then loses
  // focus to the page; and a switch overtaken before it shows its tab (gt, then ctrl+b ^) moves
  // focus nowhere. Wait for the switch to show the tab asked for, not for focus to land (#1779).
  await waitUntil(() => {
    const switcher = gBrowser._switcher;
    return !switcher || switcher.visibleTab === switcher.requestedTab;
  }, "the tab switch has shown its tab");
  if (document.activeElement !== input()) {
    if (chat.isOpen) chat.insert();
    else chat.open();
  }
  await waitUntil(() => document.activeElement === input(), "the input has focus");
}

/** Sends `text` from the input with Enter (a grant), then waits for the task's end. */
async function runTask(text: string) {
  await focusInput();
  EventUtils.sendString(text);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => {
    const c = AgentChat.get(openId());
    return !c.running && c.last !== null;
  }, "the task ended");
  return AgentChat.done(openId());
}

/** The window's normal mode: Esc from the input. */
async function normalMode() {
  if (document.activeElement === input()) EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => document.activeElement !== input(), "the window is in normal mode");
}

/**
 * The text of the tool results of a finished task.
 */
const toolText = (result: Awaited<ReturnType<typeof AgentChat.done>>) =>
  result.messages
    .filter((m) => m.role === "tool")
    .flatMap((m) => m.results)
    .map((r) => r.content.map((c) => (c.type === "text" ? c.text : "")).join(""))
    .join("\n");

async function tidy() {
  hostState().openChat().close();
  if (input()) input().value = "";
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  AgentChat.choose(null);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  ww().switchTo({ id: found(ww().model.workspaces.find((w) => w.name === "main")).id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.mcp.askTimeoutMs", 20000],
      ["security.dialog_enable_delay", 300],
    ],
  });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  const saved = McpHost.agentConfig;
  McpHost.configureAgent({
    ...AGENT_DEFAULTS,
    default: "scripted",
    localOnly: false,
    keepDays: null,
    keepResults: null,
    providers: [PROVIDER],
  } as AgentConfig);
  registerCleanupFunction(async () => {
    McpHost.configureAgent(saved);
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

addTidyTask(async function test_gt_goes_to_the_tab_the_agent_used_last() {
  await openChat();
  // A second tab, asked for: an open without new_tab loads into the main tab (agent-main-tab).
  const second = { call: "vimma_open", args: { url: LONG, new_tab: true } };
  await runTask(script([openStep(PAGE), second, { reply: "opened both" }]));
  const long = await tabAt(LONG, /long agent fixture/i);
  // The task's end closed the tab it no longer used (agent-one-question behaviour 17).
  const at = (url: string) => agentTabs().find((t) => t.linkedBrowser.currentURI.spec === url);
  await waitUntil(() => !at(PAGE), "the task's other tab closed when it ended");
  Assert.equal(activeName(), "main", "the agent opened its tabs in the background");
  await normalMode();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("t");
  await waitUntil(() => gBrowser.selectedTab === long, "gt selected the tab opened last");
  Assert.equal(activeName(), agent().name, "in the agent workspace (Behaviour 17)");
  Assert.ok(isOpen(), "the chat window stays open");
  Assert.equal(hostState().openChat().conversation, AgentChat.list()[0].id, "on its conversation");

  // The keys that return from a workspace bring the user back.
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("^", { shiftKey: true });
  await waitUntil(() => activeName() === "main", "ctrl+b ^ returned to the main workspace");

  // The next task opens a tab, then reads the kept one: that one is now the one it used last,
  // so it stays and the new tab closes at the task's end.
  const result = await runTask(
    script([
      { call: "vimma_open", args: { url: PAGE, new_tab: true } },
      { call: "vimma_read_page", args: { tab: idOf(long) } },
      { reply: "read" },
    ]),
  );
  Assert.ok(toolText(result).includes("Long agent fixture"), "the agent read the kept tab");
  await waitUntil(() => !at(PAGE), "the tab it opened and left closed");
  await runCommandLine("agent tab");
  await waitUntil(() => gBrowser.selectedTab === long, ":agent tab selected the tab read last");
  Assert.equal(activeName(), agent().name, "in the agent workspace");
});

addTidyTask(async function test_gt_without_a_tab_says_so() {
  await openChat();
  await normalMode();
  const before = gBrowser.selectedTab;
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("t");
  await waitUntil(
    () => shownNoticeText() === "agent: this conversation has no tab",
    `the notice says so: ${shownNoticeText()}`,
  );
  Assert.equal(gBrowser.selectedTab, before, "no tab was selected");
  Assert.equal(activeName(), "main", "and no workspace shown");
});

/** An agent connection of an MCP client, after its agent-hello. */
async function mcpClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(VimmaControl.port as number);
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", {
    client: { name: "example-agent" },
    via: "example",
    ctl: AppConstants.MOZ_APP_VERSION_DISPLAY,
  });
  return c;
}

/** The tab ids an MCP connection is listed, after a once to the question. */
async function mcpTabs(c: Client) {
  const id = c.request("agent-tabs");
  await waitUntil(() => AgentGate.waiting.length > 0, "the listing asks");
  AgentGate.answer(found(AgentGate.waiting[0]).id, { kind: "once" });
  const r = await c.response(id);
  return (r.result.tabs as { id: string }[]).map((t) => t.id);
}

addTidyTask(async function test_release_hands_the_tab_back_to_mcp_agents() {
  await openChat();
  const id = openId();
  await runTask(script([openStep(PAGE), { reply: "opened" }]));
  const page = await tabAt(PAGE);
  Assert.equal(AgentChat.ownerOf(page), id, "the conversation owns the tab it opened");
  const c = await mcpClient();
  try {
    Assert.ok(!(await mcpTabs(c)).includes(idOf(page)), "an MCP agent does not see it");
    await normalMode();
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("t");
    await waitUntil(() => gBrowser.selectedTab === page, "gt selected it");

    // While a task runs, the tab stays the conversation's.
    await focusInput();
    EventUtils.sendString(script([{ hold: true }, { reply: "never" }]));
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => held.size === 1, "the task runs");
    // `:agent release` from the selected page, the tab it releases.
    await runCommandLine("agent release");
    await waitUntil(
      () => shownNoticeText() === "agent: a task is running; s stops it",
      `refused while the task runs: ${shownNoticeText()}`,
    );
    Assert.equal(AgentChat.ownerOf(page), id, "still the conversation's");
    AgentChat.stop(id);
    for (const release of held.values()) release();
    held.clear();
    await waitUntil(() => !AgentChat.get(id).running, "the task stopped");

    await runCommandLine("agent release");
    await waitUntil(
      () => transcriptText().includes('you released tab "Agent fixture"'),
      `the transcript says so: ${transcriptText()}`,
    );
    // Reopened in the agent workspace's own container (Behaviour 39).
    const released = gBrowser.selectedTab;
    Assert.notEqual(released, page, "the tab was reopened");
    Assert.equal(released.userContextId, agent().userContextId, "in the shared container");
    Assert.equal(AgentChat.ownerOf(released), null, "no conversation owns it (Behaviour 18)");
    Assert.ok((await mcpTabs(c)).includes(idOf(released)), "an MCP agent sees it now");
    const result = await runTask(
      script([{ call: "vimma_read_page", args: { tab: idOf(released) } }, { reply: "tried" }]),
    );
    Assert.ok(
      toolText(result).includes(`tab ${idOf(released)} is not a tab of the agent workspace`),
      `the conversation's model no longer reaches it: ${toolText(result)}`,
    );
    await normalMode();
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("t");
    await waitUntil(
      () => shownNoticeText() === "agent: this conversation has no tab",
      "gt finds no tab of the conversation",
    );
  } finally {
    c.close();
  }
});

addTidyTask(async function test_a_released_tab_opened_from_an_owned_one_stays_released() {
  await openChat();
  const id = openId();
  await runTask(script([openStep(PAGE), { reply: "opened" }]));
  const page = await tabAt(PAGE);
  // A tab the page opened (its openerTab is the conversation's tab) is the conversation's too.
  const child = gBrowser.addTab(LONG, {
    openerBrowser: page.linkedBrowser,
    userContextId: page.userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(child.linkedBrowser, false, LONG);
  Assert.equal(AgentChat.ownerOf(child), id, "the opener's conversation owns it");
  ww().showTab(child);
  await waitUntil(() => gBrowser.selectedTab === child, "the child tab is selected");
  hostState().openChat().release();
  await waitUntil(
    () => transcriptText().includes('you released tab "Long agent fixture"'),
    "released",
  );
  const released = gBrowser.selectedTab;
  Assert.notEqual(released, child, "reopened in the shared container (Behaviour 39)");
  Assert.equal(AgentChat.ownerOf(released), null, "its opener does not take it back");
  Assert.equal(AgentChat.ownerOf(page), id, "the opener stays the conversation's");
});

addTidyTask(async function test_another_conversations_tab_names_its_owner() {
  await openChat();
  const first = openId();
  await runTask(script([openStep(PAGE), { reply: "opened" }]));
  const page = await tabAt(PAGE);
  const owner = AgentChat.get(first).title;
  Assert.ok(owner, "the first conversation has a title");
  await normalMode();
  EventUtils.synthesizeKey("n");
  await waitUntil(() => openId() !== first, "a new conversation");
  ww().showTab(page);
  await waitUntil(() => gBrowser.selectedTab === page, "the first conversation's tab is selected");
  // Back to the window, whose P gives the browser window's selected tab.
  await focusInput();
  await normalMode();
  const refusal = `agent: tab "Agent fixture" belongs to built-in · ${owner}; release it there first`;
  EventUtils.synthesizeKey("P", { shiftKey: true });
  await waitUntil(
    () => shownNoticeText() === refusal,
    `giving names the owner (Behaviour 19): ${shownNoticeText()}`,
  );
  Assert.equal(AgentChat.ownerOf(page), first, "it stays the first conversation's");
  vimmaStateOf(window).notice.hide();
  hostState().openChat().release();
  await waitUntil(() => shownNoticeText() === refusal, "releasing names it too");
  Assert.equal(AgentChat.ownerOf(page), first, "still the first conversation's");
});

addTidyTask(async function test_releasing_a_parent_keeps_the_tabs_opened_from_it() {
  await openChat();
  const id = openId();
  await runTask(script([openStep(PAGE), { reply: "opened" }]));
  const page = await tabAt(PAGE);
  // Nothing has asked who owns the child yet: its owner comes from its opener.
  const child = gBrowser.addTab(LONG, {
    openerBrowser: page.linkedBrowser,
    userContextId: page.userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(child.linkedBrowser, false, LONG);
  ww().showTab(page);
  await waitUntil(() => gBrowser.selectedTab === page, "the parent is selected");
  hostState().openChat().release();
  await waitUntil(() => transcriptText().includes('you released tab "Agent fixture"'), "released");
  const released = gBrowser.selectedTab;
  Assert.notEqual(released, page, "reopened in the shared container (Behaviour 39)");
  Assert.equal(AgentChat.ownerOf(released), null, "the parent is owned by none");
  Assert.equal(AgentChat.ownerOf(child), id, "the tab opened from it stays the conversation's");
});

addTidyTask(async function test_releasing_ends_the_conversations_hover() {
  await openChat();
  const result = await runTask(
    script([
      // The list comes once the page is ready.
      { call: "vimma_open", args: { url: HOVER, elements: true, kinds: ["hover", "button"] } },
      { call: "vimma_hover", args: { tab: "$tab", label: "$label:General" } },
      { reply: "hovered" },
    ]),
  );
  const tab = await tabAt(HOVER, /^hover$/);
  await waitUntil(
    () => HoverOps.held(tab.linkedBrowser),
    `the conversation's hover holds: ${toolText(result)} / ${transcriptText()}`,
  );
  // Selected without a key in the page, which would end the hover itself.
  ww().showTab(tab);
  await waitUntil(() => gBrowser.selectedTab === tab, "the tab is selected");
  Assert.ok(HoverOps.held(tab.linkedBrowser), "still held once selected");
  hostState().openChat().release();
  await waitUntil(() => !HoverOps.held(tab.linkedBrowser), "the release ended the hover");
});

addTidyTask(async function test_giving_ends_an_mcp_agents_hover() {
  const id = AgentChat.create({ provider: PROVIDER }).id;
  const tab = gBrowser.addTab(HOVER, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, HOVER);
  const c = await mcpClient();
  try {
    const list = c.request("agent-elements", { tab: idOf(tab), kinds: ["hover"], full: true });
    await waitUntil(() => AgentGate.waiting.length > 0, "the list asks");
    AgentGate.answer(found(AgentGate.waiting[0]).id, { kind: "grant", minutes: 15 });
    const r = await c.response(list);
    const line = String(r.result.elements)
      .split("\n")
      .find((l) => l.includes('"General"') && l.includes('"label"'));
    const label = found(/"label":"(\w+)"/.exec(found(line)))[1];
    const hover = await c.response(c.request("agent-hover", { tab: idOf(tab), label }));
    Assert.ok(hover.ok, `the MCP agent hovers: ${JSON.stringify(hover.error)}`);
    Assert.ok(HoverOps.held(tab.linkedBrowser), "its hover holds");
    AgentChat.give(id, tab, "Hover fixture");
    await waitUntil(() => !HoverOps.held(tab.linkedBrowser), "giving the tab ended the hover");
  } finally {
    c.close();
    AgentGate.revoke();
  }
});

addTidyTask(async function test_release_waits_for_a_stopped_tasks_last_step() {
  await openChat();
  const id = openId();
  await runTask(script([openStep(PAGE), { reply: "opened" }]));
  const page = await tabAt(PAGE);
  ww().showTab(page);
  await waitUntil(() => gBrowser.selectedTab === page, "the conversation's tab is selected");
  // A step that runs for seconds: an open that waits for a page answering after 4 s.
  const slow = `${DIR}file_vimma_agent_slow.sjs?wait=4000`;
  await focusInput();
  EventUtils.sendString(
    script([
      { call: "vimma_open", args: { url: slow, elements: true, new_tab: true } },
      { reply: "late" },
    ]),
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => agentTabs().length === 2, "the slow open is under way");
  AgentChat.stop(id);
  Assert.ok(!AgentChat.get(id).running, "stopped, while its last step still runs (Behaviour 16)");
  hostState().openChat().release();
  await waitUntil(
    () => shownNoticeText() === "agent: a task is running; s stops it",
    `refused until the step ends: ${shownNoticeText()}`,
  );
  Assert.equal(AgentChat.ownerOf(page), id, "still the conversation's");
  await AgentChat.done(id);
  ww().showTab(page);
  await waitUntil(() => gBrowser.selectedTab === page, "the conversation's tab is selected again");
  hostState().openChat().release();
  await waitUntil(() => transcriptText().includes('you released tab "Agent fixture"'), "released");
  Assert.equal(AgentChat.ownerOf(gBrowser.selectedTab), null, "owned by none once it ended");
});
