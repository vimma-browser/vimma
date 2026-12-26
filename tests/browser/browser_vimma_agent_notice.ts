/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-chat-v2.md, delivery 3 (Behaviours 6-7, V5). When a conversation's
// task ends or asks a checkpoint, and the chat window is not open on that conversation with
// focus, the browser window shows a notice that names the conversation, kept in `:messages`.
// When the window is not the one in use, a desktop notification says what happened with no
// title, host or address; `[mcp] notify = false` turns it off. The model is the scripted server
// of head_vimma_agent_model.js.

"use strict";

/* global waitUntil, runCommandLine -- from head.js */
/* global tidyTask -- from head_vimma_control.js */
/* global held, PROVIDER, script, openStep -- from head_vimma_agent_model.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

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
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { MockRegistrar } = ChromeUtils.importESModule(
  "resource://testing-common/MockRegistrar.sys.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;
const BASKET = `${DIR}file_vimma_agent_basket_form.html`;
const TITLE = "Weekly groceries";

/**
 * A value the test's own lookup found. It changes nothing at run time.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

const agentConfig = (over: Partial<AgentConfig>): AgentConfig => ({
  ...AGENT_DEFAULTS,
  default: null,
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [],
  ...over,
});

/** The window's state: VimmaHost has started this window. */
const hostState = () => found(VimmaHost._state(window));
/** What `:messages` lists: the window's notices, oldest first. */
const notices = () => hostState().notice.history.map((n) => n.text);
/**
 * The notices of this file's conversations: an earlier file's conversation may have ended with
 * a notice of its own in this window's history.
 */
const chatNotices = (title = TITLE) => notices().filter((t) => t.startsWith(`built-in · ${title}`));
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === found(WorkspaceStore.agent).userContextId);
const $ = (id: string) => document.getElementById(id);

/** The desktop notifications sent while `run` runs, with the alerts service replaced. */
async function alertsDuring(run: () => Promise<void>) {
  const alerts: string[] = [];
  const cid = MockRegistrar.register("@mozilla.org/alerts-service;1", {
    QueryInterface: ChromeUtils.generateQI(["nsIAlertsService"]),
    showAlert(alert: nsIAlertNotification) {
      alerts.push(alert.text);
    },
    showAlertNotification() {},
    closeAlert() {},
  });
  try {
    await run();
  } finally {
    MockRegistrar.unregister(cid);
  }
  return alerts;
}

/** Another window in front: a private one, which never shows the agent's notices. */
async function withOtherWindowInFront(run: () => Promise<void>) {
  const other = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(other);
  try {
    await run();
  } finally {
    await BrowserTestUtils.closeWindow(other);
    await SimpleTest.promiseFocus(window);
  }
}

/** A conversation titled TITLE whose task opens a page and replies. */
async function doneTask() {
  const c = AgentChat.create({ provider: PROVIDER, title: TITLE });
  await AgentChat.send(c.id, script([openStep(PAGE), { reply: "done" }]));
  await AgentChat.done(c.id);
  return c;
}

/**
 * A conversation titled TITLE whose task asks to send a message form; the question waits. A
 * form checkpoint stands for every checkpoint here: a payment step is refused, never asked (M111).
 */
async function formTask() {
  const c = AgentChat.create({ provider: PROVIDER, title: TITLE });
  await AgentChat.send(
    c.id,
    script([
      { call: "vimma_open", args: { url: BASKET, elements: true } },
      { call: "vimma_activate", args: { tab: "$tab", label: "$label:Lähetä viesti" } },
      { reply: "stopped" },
    ]),
  );
  return found(
    await TestUtils.waitForCondition(
      () => AgentGate.waiting.find((q) => q.conn === c.conn),
      "the form asks",
    ),
  );
}

async function tidy() {
  const chat = hostState().agentChat;
  chat.close();
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  ww.switchTo({ id: found(ww.model.workspaces.find((w) => w.name === "main")).id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  hostState().notice.history = [];
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", 20000]] });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  const saved = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  registerCleanupFunction(() => McpHost.configureAgent(saved));
  hostState().notice.history = [];
});

addTidyTask(async function test_a_task_that_ends_says_so_with_the_window_closed() {
  const c = await doneTask();
  const steps = found(AgentChat.get(c.id).budget).steps;
  Assert.equal(steps, 1, "one step: the page opened");
  await waitUntil(() => chatNotices().length === 1, "the browser window's notice");
  Assert.deepEqual(
    chatNotices(),
    [`built-in · ${TITLE}: done · 1 step`],
    "the conversation, how it ended and its steps (Behaviour 6)",
  );

  // `:messages` keeps it like any other notice.
  await runCommandLine("messages");
  const list = () => $("vimma-messages") as HTMLDialogElement | null;
  await waitUntil(() => !!list()?.open, ":messages opens");
  Assert.ok(
    found(list()).textContent?.includes(`built-in · ${TITLE}: done · 1 step`),
    ":messages lists the notice",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !list()?.open, "Esc closes it");
});

addTidyTask(async function test_a_budget_stop_names_the_limit() {
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER], maxSteps: 1 }));
  try {
    const c = AgentChat.create({ provider: PROVIDER, title: TITLE });
    await AgentChat.send(c.id, script([openStep(PAGE), openStep(PAGE), { reply: "never" }]));
    await AgentChat.done(c.id);
    await waitUntil(() => chatNotices().length === 1, "the notice");
    Assert.deepEqual(chatNotices(), [
      `built-in · ${TITLE}: stopped: 1 steps, the limit of [agent] max_steps`,
    ]);
  } finally {
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

addTidyTask(async function test_a_checkpoint_says_so_with_the_window_closed() {
  const q = await formTask();
  await waitUntil(() => chatNotices().length === 1, "the browser window's notice");
  Assert.deepEqual(
    chatNotices(),
    [`built-in · ${TITLE} asks to send a form to example.com`],
    "the conversation and what it asks, with the site (Behaviour 6)",
  );
  AgentGate.answer(q.id, { kind: "deny" });
});

addTidyTask(async function test_no_notice_while_the_window_shows_the_conversation_focused() {
  await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await runCommandLine("agent");
  const input = () => $("vimma-agent-chat-input") as HTMLTextAreaElement | null;
  await waitUntil(() => document.activeElement === input(), "the chat window's input has focus");
  EventUtils.sendString(script([openStep(PAGE), { reply: "done" }]));
  EventUtils.synthesizeKey("KEY_Enter");
  const id = () => hostState().agentChat.conversation as number;
  await waitUntil(() => {
    const c = AgentChat.get(id());
    return !c.running && c.last !== null;
  }, "the task ended");
  Assert.ok(hostState().agentChat.focused, "the chat window still has focus");
  Assert.deepEqual(chatNotices(AgentChat.get(id()).title), [], "the user saw it end: no notice");
});

addTidyTask(async function test_a_desktop_notification_when_the_window_is_not_in_front() {
  const alerts = await alertsDuring(() =>
    withOtherWindowInFront(async () => {
      await doneTask();
      const q = await formTask();
      await TestUtils.waitForTick();
      AgentGate.answer(q.id, { kind: "deny" });
    }),
  );
  Assert.deepEqual(
    alerts,
    ["Vimma's agent: task done", "Vimma's agent: asks to send a form"],
    "one each, with no title, host or address (Behaviour 7, V5)",
  );
});

// A conversation's other questions (here `vimma_show`, asked under a grant too) get the agent
// question's notification, which names the program and leaves the title out (V5).
addTidyTask(async function test_a_question_s_desktop_notification_has_no_title() {
  const alerts = await alertsDuring(() =>
    withOtherWindowInFront(async () => {
      const c = AgentChat.create({ provider: PROVIDER, title: TITLE });
      await AgentChat.send(
        c.id,
        script([openStep(PAGE), { call: "vimma_show", args: { tab: "$tab" } }, { reply: "shown" }]),
      );
      const q = await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.conn === c.conn),
        "the show asks",
      );
      await TestUtils.waitForTick();
      AgentGate.answer(found(q).id, { kind: "deny" });
    }),
  );
  Assert.deepEqual(
    alerts,
    ["built-in asks to use Vimma's agent workspace (show you a page)"],
    "the program and what it asks, with no title (V5)",
  );
});

addTidyTask(async function test_no_desktop_notification_in_front() {
  const alerts = await alertsDuring(async () => {
    await doneTask();
  });
  await waitUntil(() => chatNotices().length === 1, "the notice still shows");
  Assert.deepEqual(alerts, [], "the window is in use: no desktop notification");
});

addTidyTask(async function test_mcp_notify_false_turns_it_off() {
  // config.toml was read at startup, so `[mcp]` holds every default.
  const before = found(McpHost.config);
  McpHost.configure({ ...before, notify: false });
  try {
    const alerts = await alertsDuring(() =>
      withOtherWindowInFront(async () => {
        await doneTask();
      }),
    );
    Assert.deepEqual(alerts, [], "[mcp] notify = false: no desktop notification");
    Assert.equal(chatNotices().length, 1, "the window's notice still shows");
  } finally {
    McpHost.configure(before);
  }
});
