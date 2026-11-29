/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-chat-v2.md, "Checkpoints wait" (Behaviours 1-4; V1, V2). A checkpoint
// asked by a conversation of the chat waits until it is answered, however long past
// `[mcp] ask_timeout`, and a stop withdraws it; an MCP client's questions and a conversation's
// per-step questions under ctrl+Enter keep the timeout; a question with a deadline is asked
// before a waiting checkpoint. The ask timeout is cut to a fraction of a second here, so a wait
// several times as long is past it. The model is the scripted server of head_vimma_agent_model.js.

"use strict";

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
const CLICK = `${DIR}file_vimma_agent_click.html`;
/** The ask timeout of these tests, in ms. */
const ASK_MS = 300;
/** An MCP client's connection, as the socket names one: a number. */
const MCP_CONN = 4242;

/** @param {() => boolean} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);
/** Several ask timeouts. */
const pastTheTimeout = () => new Promise((r) => setTimeout(r, ASK_MS * 4));

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 * @template T
 * @param {T | null | undefined} value
 */
function found(value) {
  return /** @type {T} */ (value);
}

/** The agent workspace, with its container (containers are on in the browser tests). */
const agent = () => /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);

/** The lines of conversation `id`'s transcript as `kind: text · outcome`. */
const lines = (/** @type {number} */ id) =>
  AgentChat.transcript(id).entries.map((e) => `${e.kind}: ${e.text} · ${e.outcome ?? ""}`);

async function tidy() {
  AgentChat.stopAll();
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.disconnect(MCP_CONN);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  // Every window of these tests has its workspaces, main among them.
  const ww = /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
  ww.switchTo({ id: found(ww.model.workspaces.find((w) => w.name === "main")).id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
}

/** @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", ASK_MS]] });
  // Conversations are stored, encrypted with OSKeyStore: under a test label, never the user's.
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
});

/**
 * A conversation sent with Enter whose task clicks the click page's Search button, a form
 * submission and so a checkpoint under the conversation's grant; resolves with the conversation
 * and its waiting question.
 */
async function checkpointAsked() {
  const c = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    c.id,
    script([
      { call: "vimma_open", args: { url: CLICK, elements: true } },
      { call: "vimma_activate", args: { tab: "$tab", label: "$label:Search" } },
      { hold: true, reply: "sent it" },
    ]),
  );
  // waitForCondition resolves with the question it found.
  const q = found(
    await TestUtils.waitForCondition(
      () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_activate"),
      "the submission asks",
    ),
  );
  return { c, q };
}

addTidyTask(async function test_a_conversations_checkpoint_waits_past_the_ask_timeout() {
  const { c, q } = await checkpointAsked();
  Assert.equal(q.deadline, null, "the checkpoint has no deadline (V1)");
  await pastTheTimeout();
  Assert.ok(
    AgentGate.waiting.some((w) => w.id === q.id),
    "it still waits, several ask timeouts later",
  );
  Assert.ok(
    lines(c.id).some((l) => l.startsWith("checkpoint:") && l.endsWith("· waiting for you")),
    `its line reads waiting for you: ${lines(c.id)}`,
  );
  Assert.ok(AgentChat.get(c.id).running, "the task waits with it");
  AgentGate.answer(q.id, { kind: "once" });
  await until(() => held.size === 1, "the model's next turn, after the yes");
  for (const release of held.values()) release();
  held.clear();
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done", "the task went on after the answer");
  Assert.ok(
    lines(c.id).some((l) => l.startsWith("checkpoint:") && l.endsWith("· → you said yes")),
    `the line says the yes: ${lines(c.id)}`,
  );
});

addTidyTask(async function test_a_no_after_the_wait_reaches_the_model() {
  const { c, q } = await checkpointAsked();
  await pastTheTimeout();
  AgentGate.answer(q.id, { kind: "deny" });
  await until(() => held.size === 1, "the model's next turn, after the no");
  for (const release of held.values()) release();
  held.clear();
  const result = await AgentChat.done(c.id);
  const tool = result.messages.filter((m) => m.role === "tool").flatMap((m) => m.results);
  Assert.equal(
    tool[1]?.content.map((x) => (x.type === "text" ? x.text : "")).join(""),
    "The user denied this request in Vimma.",
    "the model read the user's no, not a timeout",
  );
});

addTidyTask(async function test_stop_withdraws_the_waiting_checkpoint() {
  const { c, q } = await checkpointAsked();
  await pastTheTimeout();
  // `s`, `:agent stop` and `ctrl+b shift+a` all come here (builtin-agent Behaviour 16).
  AgentChat.stop(c.id);
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "stopped", "the task stopped");
  Assert.ok(!AgentGate.waiting.some((w) => w.id === q.id), "and its checkpoint was withdrawn");
  Assert.ok(
    lines(c.id).some((l) => l.startsWith("checkpoint:") && l.endsWith("· withdrawn")),
    `its line no longer says waiting for you: ${lines(c.id)}`,
  );
});

addTidyTask(async function test_an_mcp_clients_checkpoint_keeps_the_ask_timeout() {
  AgentGate.connect(MCP_CONN, { client: "example-agent" });
  const asked = Date.now();
  const outcome = await AgentGate.request(MCP_CONN, "vimma_show", { tab: "1", title: "Page" });
  Assert.deepEqual(outcome, { allow: false, reason: "timeout" }, "denied for want of an answer");
  Assert.less(Date.now() - asked, ASK_MS * 10, "at the ask timeout");
});

addTidyTask(async function test_a_per_step_question_under_ctrl_enter_keeps_the_ask_timeout() {
  const c = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(c.id, script([openStep(PAGE), { reply: "could not open it" }]), {
    ask: true,
  });
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done", "the task went on without the step");
  Assert.ok(
    lines(c.id).some((l) => l.endsWith("· denied (no answer)")),
    `the step was denied at the timeout: ${lines(c.id)}`,
  );
});

addTidyTask(async function test_a_timed_question_is_asked_before_a_waiting_checkpoint() {
  const { q } = await checkpointAsked();
  AgentGate.connect(MCP_CONN, { client: "example-agent" });
  const later = AgentGate.request(MCP_CONN, "vimma_read_page", { tab: "1", title: "Page" });
  await until(() => AgentGate.waiting.length === 2, "the MCP client asks too");
  Assert.equal(AgentGate.waiting[0].conn, MCP_CONN, "the timed question first (V2)");
  Assert.equal(AgentGate.waiting[1].id, q.id, "the checkpoint after it");
  Assert.deepEqual(await later, { allow: false, reason: "timeout" }, "it ran out at its timeout");
  Assert.equal(AgentGate.waiting[0]?.id, q.id, "and the checkpoint is first again");
});

/** What a dangerous download's question shows, as AgentDownloads asks it. */
const DOWNLOAD = { file: "setup.sh", host: "example.com", danger: "a script" };

addTidyTask(async function test_stop_withdraws_a_conversations_download_question() {
  // A download asks after the step that started it returned, so it is not among the task's
  // running calls; a stop withdraws it all the same (Behaviour 2).
  const c = AgentChat.create({ provider: PROVIDER });
  AgentGate.task(c.conn, true);
  const outcome = AgentGate.request(c.conn, "vimma_download", DOWNLOAD, { always: true });
  await until(() => AgentGate.waiting.length === 1, "the download asks");
  Assert.equal(AgentGate.waiting[0].deadline, null, "without a time limit while the task runs");
  AgentChat.stop(c.id);
  Assert.deepEqual(await outcome, { allow: false, reason: "cancelled" }, "the stop withdrew it");
  Assert.equal(AgentGate.waiting.length, 0, "nothing waits");
});

addTidyTask(async function test_a_question_left_at_the_tasks_end_gets_the_ask_timeout() {
  const c = AgentChat.create({ provider: PROVIDER });
  AgentGate.task(c.conn, true);
  const outcome = AgentGate.request(c.conn, "vimma_download", DOWNLOAD, { always: true });
  await until(() => AgentGate.waiting.length === 1, "the download asks");
  await pastTheTimeout();
  Assert.equal(AgentGate.waiting.length, 1, "it waits while the task runs");
  const ended = Date.now();
  AgentGate.task(c.conn, false);
  Assert.notEqual(
    AgentGate.waiting[0]?.deadline ?? null,
    null,
    "the task's end gave it a deadline",
  );
  Assert.deepEqual(await outcome, { allow: false, reason: "timeout" }, "and it ran out");
  Assert.less(Date.now() - ended, ASK_MS * 10, "at the ask timeout from the task's end");
  // A download asked after the end has the timeout from the start.
  const later = AgentGate.request(c.conn, "vimma_download", DOWNLOAD, { always: true });
  await until(() => AgentGate.waiting.length === 1, "a later download asks");
  Assert.notEqual(AgentGate.waiting[0].deadline, null, "with a deadline");
  Assert.deepEqual(await later, { allow: false, reason: "timeout" }, "and runs out");
});
