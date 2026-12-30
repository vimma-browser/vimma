/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-chat-v2.md Behaviour 20, V11, V12 (delivery 7). A tab a conversation
// owns carries the conversation's stored id in the session (`vimma-agent-conversation`), so that
// after a restart, when the conversation is first opened, the prompt line offers the restored
// tabs back. `y` gives them; `n` leaves them owned by none, removes the mark and is not asked
// again. A restart is simulated as browser_vimma_agent_store.ts does: the conversations leave
// memory with their claim on the tabs (AgentChat.reset), the tabs and their session values stay,
// and the files are read again.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global requests, held, PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup, focusContent, waitUntil, runCommandLine, shownPromptText -- the harness and head.js */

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
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { OFFER_SETTLE_MS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/agent-chat.mjs",
);
const { idleTab } = ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-tabs.mjs");
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;
const OTHER = `${DIR}file_vimma_agent_page.html?other`;
const KEY = "vimma-agent-conversation";

/**
 * A value the test's own lookup found.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

/** `[agent]` with only `over` set. */
const agentConfig = (over: Partial<AgentConfig>): AgentConfig => ({
  ...AGENT_DEFAULTS,
  default: null,
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [],
  ...over,
});

const $ = (id: string) => document.getElementById(id);
const shown = (id: string) => {
  const el = $(id);
  return !!el && !el.hidden;
};
const isOpen = () => shown("vimma-agent-chat");
const chat = () => found(VimmaHost._state(window)).openChat();
/** The agent workspace's tabs: its own container's, and each conversation's (agent-chat-v2 V22). */
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
/** The conversation id a tab carries in the session, or "". */
const mark = (tab: MozTabbrowserTab) => SessionStore.getCustomTabValue(tab, KEY) || "";

/** A conversation whose task opened `urls`, each in its own agent tab, and its saves done. */
async function ranTask(urls: string[]) {
  const c = AgentChat.create({ provider: PROVIDER });
  // new_tab: an open without it loads into the task's main tab (agent-main-tab behaviour 1).
  const steps = urls.map((url) => ({
    call: "vimma_open",
    args: { url, elements: true, new_tab: true },
  }));
  const sent = await AgentChat.send(c.id, script([...steps, { reply: "Opened." }]));
  Assert.deepEqual(sent, { started: true }, "the task starts");
  Assert.equal((await AgentChat.done(c.id)).outcome, "done", "and runs to its reply");
  await AgentChat.flush();
  return AgentChat.get(c.id);
}

/** What a restart does to the conversations; the tabs stay, as session restore brings them. */
async function restart() {
  chat().close();
  AgentChat.reset();
  await AgentChat.restore();
  const [c] = AgentChat.list();
  return c;
}

/** A page in normal mode, so `:` reaches Vimma. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

/** The window opened on the one conversation there is, from a page in normal mode. */
async function openChat() {
  await openPage();
  await runCommandLine("agent");
  await waitUntil(isOpen, "the window opens");
}

/**
 * The offer, once it is shown and keys answer it: keys sooner are ignored, so that a task being
 * typed as the window opens does not answer it.
 */
async function offered() {
  await waitUntil(() => shown("vimma-rename"), "the prompt line asks");
  const since = Date.now();
  await waitUntil(() => Date.now() - since > OFFER_SETTLE_MS, "the question has settled");
  return shownPromptText();
}

/** The URLs the conversation's model is shown by vimma_tabs. */
async function listed(id: number) {
  requests.length = 0;
  await AgentChat.send(id, script([{ call: "vimma_tabs", args: {} }, { reply: "Listed." }]));
  await AgentChat.done(id);
  const tool = found(requests.at(-1)?.body).messages.findLast((m) => m.role === "tool");
  return String(tool?.content ?? "");
}

async function tidy() {
  chat().close();
  if (shown("vimma-rename")) EventUtils.synthesizeKey("KEY_Escape");
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  await AgentChat.forgetAll();
  AgentChat.choose(null);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  ww.switchTo({ id: found(ww.model.workspaces.find((w) => w.name === "main")).id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  requests.length = 0;
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", 20000]] });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  const saved = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  registerCleanupFunction(() => McpHost.configureAgent(saved));
});

addTidyTask(async function test_an_owned_tab_carries_its_conversation_and_y_gives_it_back() {
  const before = await ranTask([PAGE]);
  const [tab] = agentTabs();
  Assert.equal(mark(tab), before.uid, "the tab the task opened carries the stored id");

  const c = await restart();
  Assert.equal(AgentChat.ownerOf(tab), null, "after a restart no conversation owns it");
  Assert.equal(mark(tab), c.uid, "but it still carries the id");

  await openChat();
  await waitUntil(() => shown("vimma-rename"), "the prompt line asks");
  // A key typed as it shows, the first letter of "yes, carry on", answers nothing.
  EventUtils.synthesizeKey("y");
  await TestUtils.waitForTick();
  Assert.ok(shown("vimma-rename"), "a key as it shows does not answer it");
  Assert.equal(AgentChat.ownerOf(tab), null, "nor gives the tab");
  const asked = await offered();
  Assert.ok(
    asked.includes("Give the agent tab this conversation had? y/N"),
    `it offers the one tab: ${asked}`,
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(() => AgentChat.ownerOf(tab) === c.id, "y gives the tab to the conversation");
  Assert.equal(mark(tab), c.uid, "which keeps its mark");
  Assert.ok(
    AgentChat.transcript(c.id).entries.some((e) => /^you gave tab "/.test(e.text)),
    "the transcript says so",
  );
  Assert.ok((await listed(c.id)).includes(PAGE), "the conversation's vimma_tabs lists it again");

  chat().close();
  await runCommandLine("agent");
  await waitUntil(isOpen, "the window opens again");
  await TestUtils.waitForTick();
  Assert.ok(!shown("vimma-rename"), "and nothing is asked a second time");
});

addTidyTask(async function test_n_leaves_the_tabs_to_no_one_and_removes_the_marks() {
  // The user watches the agent workspace, so the task's end keeps the tab they look at besides
  // the one its agent used last (agent-one-question behaviour 17): two tabs to offer.
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const byName = (name: string) => found(ww.model.workspaces.find((w) => w.name === name)).id;
  ww.switchTo({ id: byName("agent") });
  // The switch opens the workspace's start tab, which is idle only once its start page has
  // loaded (agent-one-question behaviour 15). Until then the task's first open makes a tab of
  // its own and a later one loads into the start tab, so the tab the user sees would be the
  // one the agent used last, and the task's end would keep one tab, not two.
  await waitUntil(
    () => idleTab()?.tab === gBrowser.selectedTab,
    "the start tab the user sees is idle",
  );
  await ranTask([PAGE, OTHER]);
  ww.switchTo({ id: byName("main") });
  const tabs = agentTabs();
  Assert.equal(tabs.length, 2, "the task opened two tabs");
  const c = await restart();

  await openChat();
  const asked = await offered();
  Assert.ok(
    asked.includes("Give the 2 agent tabs this conversation had? y/N"),
    `it offers both: ${asked}`,
  );
  EventUtils.synthesizeKey("n");
  await waitUntil(() => tabs.every((t) => mark(t) === ""), "n removes the marks");
  Assert.ok(
    tabs.every((t) => AgentChat.ownerOf(t) === null),
    "the tabs stay owned by none",
  );
  Assert.ok(!(await listed(c.id)).includes(PAGE), "the conversation's vimma_tabs does not list");

  chat().close();
  AgentChat.reset();
  await AgentChat.restore();
  await runCommandLine("agent");
  await waitUntil(isOpen, "the window opens after another restart");
  await TestUtils.waitForTick();
  Assert.ok(!shown("vimma-rename"), "and nothing is asked again");
});

addTidyTask(async function test_a_tab_moved_out_of_the_agent_workspace_is_not_offered() {
  await ranTask([PAGE]);
  const [tab] = agentTabs();
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const main = found(ww.model.workspaces.find((w) => w.name === "main"));
  Assert.equal(ww.moveTab(tab, { id: main.id }), null, "the user moves the tab to main");
  const moved = found(gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec === PAGE));
  Assert.equal(mark(moved), "", "the reopened tab carries no mark");
  await restart();
  await openChat();
  await TestUtils.waitForTick();
  Assert.ok(!shown("vimma-rename"), "nothing is offered");
});

addTidyTask(async function test_deleting_the_conversation_removes_the_marks() {
  await ranTask([PAGE]);
  const [tab] = agentTabs();
  const c = await restart();
  Assert.ok(mark(tab), "the restored tab carries the id");
  await AgentChat.delete(c.id);
  // The tab closes with the conversation's container (agent-chat-v2 Behaviour 40), so no open
  // tab carries the id any more.
  Assert.ok(!tab.isConnected || tab.closing, "deleting the conversation closes its tab");
  Assert.ok(
    gBrowser.tabs.every((t) => t.closing || mark(t) !== c.uid),
    "and no open tab carries its id",
  );
});

addTidyTask(async function test_a_released_tab_loses_its_mark() {
  const c = await ranTask([PAGE]);
  const [tab] = agentTabs();
  Assert.equal(mark(tab), c.uid, "the conversation's tab carries its id");
  Assert.equal(AgentChat.release(c.id, tab, "page"), null, "`:agent release` releases it");
  Assert.equal(mark(tab), "", "the released tab carries no mark, so no restart offers it");
});
