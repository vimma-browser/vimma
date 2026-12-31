/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-chat-v2.md Behaviour 28 (Since changed). The chat window's empty
// transcript shows its starter tasks until the user's first task, from any conversation; after
// it, a new conversation's empty transcript shows the keys alone, after a restart too and after
// every conversation is deleted. A stored message from before the rule counts as that first task.
// The model is the scripted server of head_vimma_agent_model.js.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global held, PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup, focusContent, waitUntil, runCommandLine -- the harness and head.js */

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
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);

const PAGE = `${getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
)}file_vimma_agent_page.html`;
const SENT_PREF = "vimma.agent.sentTask";
const FIRST_LEAD = "Write a task in the input below, such as:";
const LATER_LEAD = "Write a task in the input below.";
const KEY_LINES = [
  "Enter sends",
  "ctrl+Enter sends and asks at every step",
  "Esc then s stops",
  "Esc then P gives the agent the selected tab",
  "Esc then m changes the model",
];
const LATER = [LATER_LEAD, ...KEY_LINES];

/** A value the test's own lookup found. */
function found<T>(value: T | null | undefined) {
  return value as T;
}

const $ = (id: string) => document.getElementById(id);
const isOpen = () => !!$("vimma-agent-chat") && !found($("vimma-agent-chat")).hidden;
const input = () => $("vimma-agent-chat-input") as HTMLTextAreaElement;
const log = () => found($("vimma-agent-chat-log"));
const logText = () => $("vimma-agent-chat-log")?.textContent ?? "";
const entries = () => log().querySelectorAll(".vimma-agent-chat-entry");
const emptyLines = () =>
  [...log().querySelectorAll(".vimma-agent-chat-empty")].map((l) => l.textContent);
const hostState = () => found(VimmaHost._state(window));
const openId = () => hostState().openChat().conversation as number;

/** `:agent` from a page; the window opens with its input focused. */
async function openChat() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  await runCommandLine("agent");
  await waitUntil(isOpen, "the chat window opened");
  await waitUntil(() => document.activeElement === input(), "its input has focus");
}

/** Sends `text` with Enter and waits for the task to end with its reply drawn. */
async function sendAndFinish(text: string, reply: string) {
  EventUtils.sendString(text);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => {
    const c = AgentChat.get(openId());
    return !c.running && c.last !== null;
  }, "the task ended");
  await waitUntil(() => logText().includes(reply), "the reply is drawn");
}

/** `Esc` then `n`: a new conversation, with an empty transcript. */
async function newConversation() {
  const before = AgentChat.list().length;
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => AgentChat.list().length === before + 1, "n started a new conversation");
  await waitUntil(() => entries().length === 0, "its transcript is empty");
}

/**
 * What a restart does to the conversations: dropped from memory, read back from their files.
 * The saves under way are written first: read back before its file is there, a conversation is
 * missed, and its file, written after the reset, outlives the file's tidy and the next file's
 * tests find it.
 */
async function restart() {
  await AgentChat.flush();
  hostState().openChat().close();
  AgentChat.reset();
  await AgentChat.restore();
}

async function tidy() {
  hostState().openChat().close();
  if (input()) input().value = "";
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  await Promise.all(AgentChat.list().map((c) => AgentChat.delete(c.id)));
  AgentChat.choose(null);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(SENT_PREF);
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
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
  });
  registerCleanupFunction(() => McpHost.configureAgent(saved));
  registerCleanupFunction(() => Services.prefs.clearUserPref(SENT_PREF));
});

addTidyTask(async function test_the_starter_tasks_show_until_the_first_task() {
  Assert.ok(!Services.prefs.getBoolPref(SENT_PREF, false), "no task was sent in this profile");
  await openChat();
  Assert.equal(emptyLines()[0], FIRST_LEAD, "a fresh profile shows the starter tasks");
  Assert.equal(emptyLines().length, 4 + KEY_LINES.length, "three of them, then the keys");
  await sendAndFinish(script([{ reply: "Done." }]), "Done.");
  Assert.ok(Services.prefs.getBoolPref(SENT_PREF, false), "the first task is remembered");

  await newConversation();
  Assert.deepEqual(emptyLines(), LATER, "a new conversation shows the keys alone");

  await restart();
  await openChat();
  await newConversation();
  Assert.deepEqual(emptyLines(), LATER, "after a restart too");

  await Promise.all(AgentChat.list().map((c) => AgentChat.delete(c.id)));
  await restart();
  await openChat();
  await waitUntil(() => AgentChat.list().length === 1, "the window made a conversation");
  await waitUntil(() => emptyLines().length > 0, `its empty transcript is drawn: ${logText()}`);
  Assert.deepEqual(emptyLines(), LATER, "and after every conversation was deleted");
});

addTidyTask(async function test_a_stored_message_counts_as_the_first_task() {
  await openChat();
  await sendAndFinish(script([{ reply: "Done." }]), "Done.");
  // A profile from before the pref: only the stored conversation says a task was sent.
  Services.prefs.clearUserPref(SENT_PREF);
  await restart();
  await openChat();
  await newConversation();
  Assert.deepEqual(emptyLines(), LATER, "the stored message counts as the first task");
  Assert.ok(Services.prefs.getBoolPref(SENT_PREF, false), "and is remembered");
});
