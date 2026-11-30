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
/* global add_setup, focusContent -- the harness and head.js */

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

/**
 * @template T
 * @param {T | null | undefined} value
 * @returns {T}
 */
function found(value) {
  return /** @type {T} */ (value);
}

/** @param {() => boolean | Promise<boolean>} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);
const $ = (/** @type {string} */ id) => document.getElementById(id);
const isOpen = () => !!$("vimma-agent-chat") && !found($("vimma-agent-chat")).hidden;
const input = () => /** @type {HTMLTextAreaElement} */ ($("vimma-agent-chat-input"));
const notice = () => $("vimma-notice")?.textContent ?? "";
const hostState = () => found(VimmaHost._state(window));
const openId = () => /** @type {number} */ (hostState().agentChat.conversation);
const agent = () => /** @type {ContainedWorkspace} */ (found(WorkspaceStore.agent));
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const activeName = () =>
  ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.id === ww().model.active)?.name;
/** The agent workspace's tabs: its own container's, and each conversation's (agent-chat-v2 V22). */
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);
/** The agent tab at `url`, once it shows its title. @param {string} url @param {RegExp} [title] */
async function tabAt(url, title = /agent fixture/i) {
  const at = () => agentTabs().find((t) => t.linkedBrowser.currentURI.spec === url);
  await until(() => !!at(), `an agent tab at ${url}: ${transcriptText()}`);
  // The transcript names a tab by its label, which is the page's title once it has loaded.
  await until(() => title.test(found(at()).label), "the tab shows its title");
  return found(at());
}
const transcriptText = () =>
  AgentChat.transcript(openId())
    .entries.map((e) => e.text ?? "")
    .join("\n");

/** `:line` Enter, typed in the window. */
function runCommand(/** @type {string} */ line) {
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter");
}

/** A page of the main workspace in normal mode, so `:` reaches Vimma. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  await until(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

async function openChat() {
  await openPage();
  runCommand("agent");
  await until(isOpen, "the chat window opened");
  await until(() => document.activeElement === input(), "its input has focus");
}

/** Focus back in the window's input, as `ctrl+b i` brings it after `gt` selected a page. */
async function focusInput() {
  const chat = hostState().agentChat;
  // A tab just selected (gt) takes focus into its page only when the async tab switcher shows
  // it, once its page has painted: AsyncTabSwitcher.updateDisplay then blurs the window's focus
  // (_adjustFocusBeforeTabSwitch) and focuses the page (_adjustFocusAfterTabSwitch). On a slow
  // runner that comes well after selectedTab changed, so the input focused before then loses
  // focus to the page; and a switch overtaken before it shows its tab (gt, then ctrl+b ^) moves
  // focus nowhere. Wait for the switch to show the tab asked for, not for focus to land (#1779).
  await until(() => {
    const switcher = gBrowser._switcher;
    return !switcher || switcher.visibleTab === switcher.requestedTab;
  }, "the tab switch has shown its tab");
  if (document.activeElement !== input()) {
    if (chat.isOpen) chat.insert();
    else chat.open();
  }
  await until(() => document.activeElement === input(), "the input has focus");
}

/** Sends `text` from the input with Enter (a grant), then waits for the task's end. */
async function runTask(/** @type {string} */ text) {
  await focusInput();
  EventUtils.sendString(text);
  EventUtils.synthesizeKey("KEY_Enter");
  await until(() => {
    const c = AgentChat.get(openId());
    return !c.running && c.last !== null;
  }, "the task ended");
  return AgentChat.done(openId());
}

/** The window's normal mode: Esc from the input. */
async function normalMode() {
  if (document.activeElement === input()) EventUtils.synthesizeKey("KEY_Escape");
  await until(() => document.activeElement !== input(), "the window is in normal mode");
}

/**
 * The text of the tool results of a finished task.
 * @param {Awaited<ReturnType<typeof AgentChat.done>>} result
 */
const toolText = (result) =>
  result.messages
    .filter((m) => m.role === "tool")
    .flatMap((m) => m.results)
    .map((r) => r.content.map((c) => (c.type === "text" ? c.text : "")).join(""))
    .join("\n");

async function tidy() {
  hostState().agentChat.close();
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

/** @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, tidy));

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
  McpHost.configureAgent(
    /** @type {AgentConfig} */ ({
      ...AGENT_DEFAULTS,
      default: "scripted",
      localOnly: false,
      keepDays: null,
      keepResults: null,
      providers: [PROVIDER],
    }),
  );
  registerCleanupFunction(async () => {
    McpHost.configureAgent(saved);
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

addTidyTask(async function test_gt_goes_to_the_tab_the_agent_used_last() {
  await openChat();
  await runTask(script([openStep(PAGE), openStep(LONG), { reply: "opened both" }]));
  const page = await tabAt(PAGE);
  const long = await tabAt(LONG);
  Assert.equal(activeName(), "main", "the agent opened its tabs in the background");
  await normalMode();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("t");
  await until(() => gBrowser.selectedTab === long, "gt selected the tab opened last");
  Assert.equal(activeName(), agent().name, "in the agent workspace (Behaviour 17)");
  Assert.ok(isOpen(), "the chat window stays open");
  Assert.equal(hostState().agentChat.conversation, AgentChat.list()[0].id, "on its conversation");

  // The keys that return from a workspace bring the user back.
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("^", { shiftKey: true });
  await until(() => activeName() === "main", "ctrl+b ^ returned to the main workspace");

  // The agent reads the first tab: that one is now the one it used last.
  const result = await runTask(
    script([{ call: "vimma_read_page", args: { tab: idOf(page) } }, { reply: "read" }]),
  );
  Assert.ok(toolText(result).includes("Agent fixture"), "the agent read the first tab");
  await focusContent(gBrowser.selectedBrowser);
  await until(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  runCommand("agent tab");
  await until(() => gBrowser.selectedTab === page, ":agent tab selected the tab read last");
  Assert.equal(activeName(), agent().name, "in the agent workspace");
});

addTidyTask(async function test_gt_without_a_tab_says_so() {
  await openChat();
  await normalMode();
  const before = gBrowser.selectedTab;
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("t");
  await until(
    () => notice() === "agent: this conversation has no tab",
    `the notice says so: ${notice()}`,
  );
  Assert.equal(gBrowser.selectedTab, before, "no tab was selected");
  Assert.equal(activeName(), "main", "and no workspace shown");
});

/** An agent connection of an MCP client, after its agent-hello. */
async function mcpClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", {
    client: { name: "example-agent" },
    via: "example",
    ctl: AppConstants.MOZ_APP_VERSION_DISPLAY,
  });
  return c;
}

/** The tab ids an MCP connection is listed, after a once to the question. @param {Client} c */
async function mcpTabs(c) {
  const id = c.request("agent-tabs");
  await until(() => AgentGate.waiting.length > 0, "the listing asks");
  AgentGate.answer(found(AgentGate.waiting[0]).id, { kind: "once" });
  const r = await c.response(id);
  return /** @type {{ id: string }[]} */ (r.result.tabs).map((t) => t.id);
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
    await until(() => gBrowser.selectedTab === page, "gt selected it");

    // While a task runs, the tab stays the conversation's.
    await focusInput();
    EventUtils.sendString(script([{ hold: true }, { reply: "never" }]));
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => held.size === 1, "the task runs");
    // `:agent release` from the selected page, the tab it releases.
    await focusContent(page.linkedBrowser);
    await until(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
    runCommand("agent release");
    await until(
      () => notice() === "agent: a task is running; s stops it",
      `refused while the task runs: ${notice()}`,
    );
    Assert.equal(AgentChat.ownerOf(page), id, "still the conversation's");
    AgentChat.stop(id);
    for (const release of held.values()) release();
    held.clear();
    await until(() => !AgentChat.get(id).running, "the task stopped");

    await focusContent(page.linkedBrowser);
    await until(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
    runCommand("agent release");
    await until(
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
    await until(
      () => notice() === "agent: this conversation has no tab",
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
  await until(() => gBrowser.selectedTab === child, "the child tab is selected");
  hostState().agentChat.release();
  await until(() => transcriptText().includes('you released tab "Long agent fixture"'), "released");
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
  await until(() => openId() !== first, "a new conversation");
  ww().showTab(page);
  await until(() => gBrowser.selectedTab === page, "the first conversation's tab is selected");
  // Back to the window, whose P gives the browser window's selected tab.
  await focusInput();
  await normalMode();
  const refusal = `agent: tab "Agent fixture" belongs to built-in · ${owner}; release it there first`;
  EventUtils.synthesizeKey("P", { shiftKey: true });
  await until(() => notice() === refusal, `giving names the owner (Behaviour 19): ${notice()}`);
  Assert.equal(AgentChat.ownerOf(page), first, "it stays the first conversation's");
  found($("vimma-notice")).textContent = "";
  hostState().agentChat.release();
  await until(() => notice() === refusal, "releasing names it too");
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
  await until(() => gBrowser.selectedTab === page, "the parent is selected");
  hostState().agentChat.release();
  await until(() => transcriptText().includes('you released tab "Agent fixture"'), "released");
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
  await until(
    () => HoverOps.held(tab.linkedBrowser),
    `the conversation's hover holds: ${toolText(result)} / ${transcriptText()}`,
  );
  // Selected without a key in the page, which would end the hover itself.
  ww().showTab(tab);
  await until(() => gBrowser.selectedTab === tab, "the tab is selected");
  Assert.ok(HoverOps.held(tab.linkedBrowser), "still held once selected");
  hostState().agentChat.release();
  await until(() => !HoverOps.held(tab.linkedBrowser), "the release ended the hover");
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
    await until(() => AgentGate.waiting.length > 0, "the list asks");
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
    await until(() => !HoverOps.held(tab.linkedBrowser), "giving the tab ended the hover");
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
  await until(() => gBrowser.selectedTab === page, "the conversation's tab is selected");
  // A step that runs for seconds: an open that waits for a page answering after 4 s.
  const slow = `${DIR}file_vimma_agent_slow.sjs?wait=4000`;
  await focusInput();
  EventUtils.sendString(
    script([{ call: "vimma_open", args: { url: slow, elements: true } }, { reply: "late" }]),
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await until(() => agentTabs().length === 2, "the slow open is under way");
  AgentChat.stop(id);
  Assert.ok(!AgentChat.get(id).running, "stopped, while its last step still runs (Behaviour 16)");
  hostState().agentChat.release();
  await until(
    () => notice() === "agent: a task is running; s stops it",
    `refused until the step ends: ${notice()}`,
  );
  Assert.equal(AgentChat.ownerOf(page), id, "still the conversation's");
  await AgentChat.done(id);
  ww().showTab(page);
  await until(() => gBrowser.selectedTab === page, "the conversation's tab is selected again");
  hostState().agentChat.release();
  await until(() => transcriptText().includes('you released tab "Agent fixture"'), "released");
  Assert.equal(AgentChat.ownerOf(gBrowser.selectedTab), null, "owned by none once it ended");
});
