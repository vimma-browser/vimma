/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/builtin-agent.md, delivery 5 (B15, Behaviour 2, 19-23). Conversations are kept
// across restarts: one file per conversation in <profile>/vimma/agent/, encrypted with
// OSKeyStore, holding the user's messages, the agent's replies and Vimma's task summaries, never
// page text or tool output. A reopened conversation sends the model only those, as does one
// whose context was cleared. `d`, `:agent forget all` and `keep_days` delete the files. A
// provider set up in the window is written to config.toml, as `[agent] default` when none was
// set up, so it survives a restart. A restart is simulated by dropping the conversations from
// memory (AgentChat.reset) and reading the files again.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global requests, held, PORT, PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup, focusContent, vimmaStateOf, waitUntil, runCommandLine, shownNoticeText -- the harness and head.js */
/* global writeApis -- from head_vimma_apis.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentStore.sys.mjs",
);
const { AgentKeys } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentKeys.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { sinon } = ChromeUtils.importESModule("resource://testing-common/Sinon.sys.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");
const { LoginTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/LoginTestUtils.sys.mjs",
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
const PAGE = `${DIR}file_vimma_agent_page.html`;
/** A shop whose basket buttons each send a product id and a quantity, a form a grant covers. */
const BASKET = `${DIR}file_vimma_agent_basket_form.html`;
/** Words of the page's text: the model reads them, the store must never hold them. */
const PAGE_TEXT = "framework for serializing";
const CONFIG_PATH_PREF = "vimma.config.path";
const DAY = 86_400_000;

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 * @template T
 * @param {T | null | undefined} value
 */
function found(value) {
  return /** @type {T} */ (value);
}

/**
 * `[agent]` as config.toml resolves it with only `over` set: AGENT_DEFAULTS' budgets, no default
 * provider, local_only off and no keep_days or keep_results (the product reads each of these
 * with `??`, so a config that leaves them out works the same).
 * @param {Partial<AgentConfig>} over
 * @returns {AgentConfig}
 */
const agentConfig = (over) => ({
  ...AGENT_DEFAULTS,
  default: null,
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [],
  ...over,
});

const $ = (/** @type {string} */ id) => document.getElementById(id);
/** Whether the element with `id` is there and shown. */
const shown = (/** @type {string} */ id) => {
  const el = $(id);
  return !!el && !el.hidden;
};
/** The chat window, once it has been made. */
const box = () => found($("vimma-agent-chat"));
const isOpen = () => shown("vimma-agent-chat");
const input = () => /** @type {HTMLTextAreaElement} */ ($("vimma-agent-chat-input"));
const log = () => $("vimma-agent-chat-log");
const logText = () => log()?.textContent ?? "";
const rows = () => [...(log()?.querySelectorAll(".vimma-agent-chat-row") ?? [])];
/** The window's chat: VimmaHost has started this window. */
const chat = () => found(VimmaHost._state(window)).agentChat;
/** The open conversation's id: the window is on one whenever this is read. */
const openId = () => /** @type {number} */ (chat().conversation);
/** The prompt line's text: it is open whenever this is read. */
const renameText = () => found($("vimma-rename")).textContent;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === found(WorkspaceStore.agent).userContextId);

/**
 * A stored conversation's record, decrypted: its transcript's entries and its provider.
 * @typedef {{ entries: { kind: string, text: string }[], provider: AgentProviderConfig }}
 *   StoredRecord
 */

/** The conversation files there are. */
async function storedFiles() {
  if (!(await IOUtils.exists(AgentStore.dir))) return [];
  return (await IOUtils.getChildren(AgentStore.dir)).filter((p) => p.endsWith(".conv"));
}

/** A stored file's record, decrypted as the store does. @param {string} uid */
async function decrypted(uid) {
  const cipher = await IOUtils.readUTF8(PathUtils.join(AgentStore.dir, `${uid}.conv`));
  const bytes = await OSKeyStore.decrypt(cipher, "test");
  // OSKeyStore decrypts to UTF-8 bytes, one character a byte.
  const plain = new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
  return { cipher, plain };
}

/** A task that opens the page, reads it, and replies. */
const READ_TASK = script([
  // `elements` waits for the page to be ready, so the read finds it loaded.
  { call: "vimma_open", args: { url: PAGE, elements: true } },
  { call: "vimma_read_page", args: { tab: "$tab" } },
  { reply: "It is about Serde." },
]);

/** A conversation that ran READ_TASK to its end, and its saves done. */
async function ranTask() {
  const c = AgentChat.create({ provider: PROVIDER });
  const sent = await AgentChat.send(c.id, READ_TASK);
  Assert.deepEqual(sent, { started: true }, "the task starts");
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done", "and runs to its reply");
  await AgentChat.flush();
  return AgentChat.get(c.id);
}

/** A page in normal mode, so `:` reaches Vimma. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

async function tidy() {
  chat().close();
  if (input()) input().value = "";
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  await AgentChat.forgetAll();
  // The picker's choice lasts the session; each test starts from [agent] default.
  AgentChat.choose(null);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  // Every window of these tests has its workspaces, main among them.
  const ww = /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
  ww.switchTo({ id: found(ww.model.workspaces.find((w) => w.name === "main")).id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  requests.length = 0;
}

/** @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    set: [["vimma.mcp.askTimeoutMs", 20000]],
  });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  // An agent API call sets the permissions of ApiNet's own origin (api-net.mts) for the session.
  registerCleanupFunction(() => {
    for (const p of Services.perms.all) {
      if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
    }
  });
  const saved = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  registerCleanupFunction(() => McpHost.configureAgent(saved));
});

add_task(async function test_a_new_window_reads_no_stored_conversation() {
  // The store is decrypted only when the window first opens (B15), so a user who never opens it
  // is never asked to unlock the keyring, now that the agent ships in every build.
  const restore = sinon.spy(AgentChat, "restore");
  const loadAll = sinon.spy(AgentStore, "loadAll");
  try {
    const win = await BrowserTestUtils.openNewBrowserWindow();
    await TestUtils.waitForTick();
    Assert.equal(restore.callCount, 0, "a new window does not read the conversations");
    Assert.equal(loadAll.callCount, 0, "nor decrypts their files");
    await BrowserTestUtils.closeWindow(win);
  } finally {
    restore.restore();
    loadAll.restore();
  }
});

addTidyTask(async function test_stored_file_is_encrypted_and_holds_no_tool_output() {
  const c = await ranTask();
  const sent = requests.flatMap((r) => found(r.body).messages).map((m) => String(m.content));
  Assert.ok(
    sent.some((t) => t.includes(PAGE_TEXT)),
    "the model was sent the page's text while the task ran",
  );
  const files = await storedFiles();
  Assert.deepEqual(
    files.map((p) => PathUtils.filename(p)),
    [`${c.uid}.conv`],
    "one file, named by the conversation's id",
  );
  const { cipher, plain } = await decrypted(c.uid);
  Assert.ok(!cipher.includes("Serde") && !cipher.includes("SCRIPT"), "nothing in clear");
  Assert.equal((await IOUtils.stat(files[0])).permissions, 0o600, "readable by the user only");
  Assert.equal((await IOUtils.stat(AgentStore.dir)).permissions, 0o700, "in a 0700 folder");
  /** @type {StoredRecord} */
  const record = JSON.parse(plain);
  Assert.deepEqual(
    record.entries.map((e) => e.kind),
    ["user", "agent", "summary"],
    "the message, the reply and Vimma's summary",
  );
  Assert.equal(record.entries[0].text, READ_TASK, "the user's message");
  Assert.equal(record.entries[1].text, "It is about Serde.", "the agent's reply");
  Assert.equal(
    record.entries[2].text,
    "task done · 2 steps · 330 tokens · hosts: example.com",
    "the summary: outcome, counts and hosts",
  );
  Assert.ok(!plain.includes(PAGE_TEXT), "no page text");
  Assert.ok(!plain.includes("untrusted") && !plain.includes("agent workspace"), "no tool result");
  Assert.ok(!plain.includes("opened example.com"), "no transcript step line");
  Assert.deepEqual(
    record.provider,
    {
      name: "scripted",
      kind: "openai",
      endpoint: PROVIDER.endpoint,
      model: "scripted",
      vision: false,
    },
    "its provider and model",
  );
});

addTidyTask(async function test_nothing_written_in_clear_when_it_cannot_be_encrypted() {
  // Neither key store can encrypt it: the keyring does not answer (OSKeyStore's NS_ERROR_ABORT),
  // and the saved passwords' key waits for a primary password that a save must not ask for.
  const encrypt = sinon
    .stub(OSKeyStore, "encrypt")
    .rejects(Object.assign(new Error("no keyring"), { result: Cr.NS_ERROR_ABORT }));
  await LoginTestUtils.primaryPassword.enable();
  try {
    const c = AgentChat.create({ provider: PROVIDER });
    await AgentChat.send(c.id, script([{ reply: "Hello." }]));
    await AgentChat.done(c.id);
    await AgentChat.flush();
    Assert.deepEqual(await storedFiles(), [], "no file at all");
    Assert.equal(AgentChat.get(c.id).title.length > 0, true, "the conversation stays in memory");
    const said = AgentChat.transcript(c.id)
      .entries.filter((e) => e.kind === "notice")
      .map((e) => e.text);
    Assert.equal(
      said.filter((t) => t.startsWith("not stored: kept only until Vimma quits")).length,
      1,
      `and says so once: ${said.join(" | ")}`,
    );
    // The user enters the primary password (as Firefox asks for it to fill a saved password):
    // the next save stores the conversation, encrypted.
    Assert.ok(
      Cc["@mozilla.org/security/sdr;1"]
        .getService(Ci.nsISecretDecoderRing)
        .login(LoginTestUtils.primaryPassword.primaryPassword),
      "the primary password is entered",
    );
    await AgentChat.send(c.id, script([{ reply: "Stored now." }]));
    await AgentChat.done(c.id);
    await AgentChat.flush();
    const files = await storedFiles();
    Assert.equal(files.length, 1, "the next save after it is entered stores it");
    Assert.ok(!(await IOUtils.readUTF8(found(files[0]))).includes("Stored now"), "encrypted");
  } finally {
    encrypt.restore();
    await LoginTestUtils.primaryPassword.disable();
  }
});

addTidyTask(async function test_reopened_conversation_starts_with_a_clean_context() {
  const before = await ranTask();
  AgentChat.reset();
  Assert.deepEqual(AgentChat.list(), [], "a restart leaves nothing in memory");
  await AgentChat.restore();
  const [c] = AgentChat.list();
  Assert.equal(c.uid, before.uid, "the stored conversation is back");
  Assert.equal(c.title, before.title, "with its title");
  Assert.deepEqual(c.provider, before.provider, "and its provider and model");
  Assert.ok(!c.granted, "and no grant: a restart ends every connection");
  Assert.ok(
    AgentGate.connections.some((l) => l.client === `built-in · ${c.title}`),
    "named as a model provider's conversation (builtin-agent Behaviour 31)",
  );
  const entries = AgentChat.transcript(c.id).entries.map((e) => e.text);
  Assert.deepEqual(
    entries,
    [READ_TASK, "It is about Serde.", "task done · 2 steps · 330 tokens · hosts: example.com"],
    "its transcript is the messages, the replies and the summary",
  );
  requests.length = 0;
  await AgentChat.send(c.id, script([{ reply: "Again." }]));
  await AgentChat.done(c.id);
  const messages = found(requests[0].body).messages.map((m) => m);
  const text = JSON.stringify(messages);
  Assert.ok(!text.includes(PAGE_TEXT), "the model is not sent the pages read before");
  Assert.ok(!messages.some((m) => m.role === "tool"), "nor any tool result");
  Assert.ok(text.includes("It is about Serde."), "but the reply");
  // agent-chat-v2 V33: the stored reply goes back as Vimma's note, never as the model's words.
  // The task's own message holds the scripted reply too, so it is left out.
  const reply = messages.find((m) => {
    const t = JSON.stringify(m);
    return t.includes("It is about Serde.") && !t.includes("SCRIPT:");
  });
  Assert.equal(reply?.role, "user", "the reply is sent as a note, not as the model's message");
  Assert.ok(
    JSON.stringify(reply).includes("(Vimma: your reply to an earlier task. It may quote web pages"),
    "behind Vimma's words",
  );
  // The scripted server reads the body as bytes, so only the ASCII around the dots is compared.
  Assert.ok(/\(Vimma: an earlier task: task done \S+ 2 steps/.test(text), "and Vimma's summary");
});

// docs/specs/agent-chat-v2.md Behaviour 16, V15: a task that was running when Vimma quit is
// named when its conversation is read back, in the transcript and in the file.
addTidyTask(async function test_a_task_cut_off_by_a_quit_is_recorded() {
  const task = script([{ hold: true }, { reply: "never" }]);
  const c = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(c.id, task);
  await waitUntil(() => held.size === 1, "the model is thinking");
  await AgentChat.flush();
  const { uid } = AgentChat.get(c.id);
  // A restart in the middle of the task: the file ends on the user's message.
  AgentChat.reset();
  for (const release of held.values()) release();
  held.clear();
  Assert.ok(!(await decrypted(uid)).plain.includes("cut off"), "nothing was written at quit");
  await AgentChat.restore();
  const [back] = AgentChat.list();
  Assert.deepEqual(
    AgentChat.transcript(back.id).entries.map((e) => e.text),
    [task, "task cut off when Vimma quit"],
    "the reopened conversation says what happened to the task",
  );
  await AgentChat.flush();
  Assert.ok(
    (await decrypted(uid)).plain.includes("task cut off when Vimma quit"),
    "and its file now holds the summary",
  );
  Assert.equal(AgentChat.lastTask(back.id), task, "r would bring the task back");
});

// docs/specs/agent-chat-v2.md Behaviours 21-23, V13 and V14: a task's record holds one line of
// Vimma's for each checkpoint answered, stored next to its summary, shown under it when the
// conversation is reopened and sent to the model with it; never the page's text or a field's
// value.

/**
 * A form checkpoint as the agent commands ask it, with the page's words in it: its title, the
 * button's text, the field's value in the address. The record must hold none of them.
 */
const FORM = {
  label: "B7",
  kind: "button",
  text: "Search the catalogue",
  title: "Click agent fixture",
  submit: {
    method: "get",
    action: "https://example.com/search?q=cats&from=fixture",
    host: "example.com",
    fields: 2,
  },
};
const FORM_TEXT = ["Search the catalogue", "Click agent fixture", "cats", "fixture", "B7"];

/**
 * A conversation sent with Enter whose task waits on the model while it sends a form, a
 * checkpoint asked on the conversation's connection as the agent commands ask it (the page and
 * the click are browser_vimma_agent_checkpoint_wait.js's); resolves with the conversation and
 * its waiting question.
 */
async function formAsked() {
  const c = AgentChat.create({ provider: PROVIDER });
  const task = script([{ hold: true, reply: "Sent the search." }]);
  await AgentChat.send(c.id, task);
  await waitUntil(() => held.size === 1, "the model is thinking");
  AgentGate.request(c.conn, "vimma_activate", FORM, { always: true });
  const q = found(
    await TestUtils.waitForCondition(
      () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_activate"),
      "the form asks",
    ),
  );
  return { c, q, task };
}

addTidyTask(async function test_a_checkpoint_answered_is_recorded_and_shown_when_reopened() {
  const { c, q, task } = await formAsked();
  AgentGate.answer(q.id, { kind: "once" });
  for (const release of held.values()) release();
  held.clear();
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done", "the task ran to its reply");
  await AgentChat.flush();
  const { uid } = AgentChat.get(c.id);
  const { plain } = await decrypted(uid);
  /** @type {StoredRecord} */
  const record = JSON.parse(plain);
  Assert.deepEqual(
    record.entries.map((e) => `${e.kind}: ${e.kind === "user" ? "…" : e.text}`),
    [
      "user: …",
      "agent: Sent the search.",
      "summary: task done · 0 steps · 110 tokens · no pages loaded",
      "record: send a form on example.com: yes",
    ],
    "the record line follows the task's summary",
  );
  for (const words of FORM_TEXT) {
    Assert.ok(!plain.includes(words), `the file holds none of the page's text: ${words}`);
  }
  AgentChat.reset();
  await AgentChat.restore();
  const [back] = AgentChat.list();
  Assert.deepEqual(
    AgentChat.transcript(back.id).entries.map((e) => e.text),
    [
      task,
      "Sent the search.",
      "task done · 0 steps · 110 tokens · no pages loaded",
      "send a form on example.com: yes",
    ],
    "the reopened conversation shows the line under the summary",
  );
  requests.length = 0;
  await AgentChat.send(back.id, script([{ reply: "Already sent." }]));
  await AgentChat.done(back.id);
  const text = JSON.stringify(found(requests[0].body).messages);
  Assert.ok(
    /\(Vimma: an earlier task: task done [^)]*\\nsend a form on example\.com: yes\)/.test(text),
    `and the model receives it with the summary: ${text}`,
  );
});

// agent-chat-v2 V32: the writes a standing allowance covered are one line of the task's record,
// so that a payment or a form after 60 of them is still among its 50 lines.
addTidyTask(async function test_covered_writes_are_one_line_and_leave_room_for_a_checkpoint() {
  const { c, q } = await formAsked();
  const url = "https://example.com/api/list/items";
  for (let i = 0; i < 60; i++) {
    AgentGate.wrote(c.conn, {
      method: "POST",
      url,
      status: 200,
      sent: true,
      under: { key: "api:shop:https://example.com:post-api-list-items", path: "/api/list/items" },
    });
  }
  AgentGate.answer(q.id, { kind: "once" });
  for (const release of held.values()) release();
  held.clear();
  await AgentChat.done(c.id);
  await AgentChat.flush();
  const { uid } = AgentChat.get(c.id);
  /** @type {StoredRecord} */
  const record = JSON.parse((await decrypted(uid)).plain);
  Assert.deepEqual(
    record.entries.filter((e) => e.kind === "record").map((e) => e.text),
    [
      "POST example.com/api/list/items: 60 writes under m, all → 200",
      "send a form on example.com: yes",
    ],
    "one line for the covered writes, and the form's line after it",
  );
});

addTidyTask(async function test_a_record_is_written_when_answered_and_kept_after_a_quit() {
  const { c, q, task } = await formAsked();
  AgentGate.answer(q.id, { kind: "deny" });
  await AgentChat.flush();
  const { uid } = AgentChat.get(c.id);
  Assert.ok(
    (await decrypted(uid)).plain.includes("send a form on example.com: no"),
    "the line is in the file while the task still runs",
  );
  // A restart in the middle of the task: the file ends on the record line.
  AgentChat.reset();
  for (const release of held.values()) release();
  held.clear();
  await AgentChat.restore();
  const [back] = AgentChat.list();
  Assert.deepEqual(
    AgentChat.transcript(back.id).entries.map((e) => e.text),
    [task, "task cut off when Vimma quit", "send a form on example.com: no"],
    "the cut-off task keeps its record, under its summary",
  );
});

/** The agent APIs' fixture service, which answers a write with 200 and echoes its body. */
const API_SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const API_BASE = DIR.replace(/\/$/, "");
/** The body the model writes: the record must hold none of it. */
const PET = { name: "Rexterrier", note: "a very good dog" };

/**
 * A config folder of the test's own whose apis/ holds the fixture service, in force with agent
 * APIs on for `task`.
 * @param {() => Promise<void>} task
 */
async function withFixtureApi(task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-store-apis");
  const path = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(path, "schema = 2\n");
  await writeApis(
    dir,
    `[api.fixture]\nspec = "${API_SERVICE}?description"\nbase = "${API_BASE}"\n`,
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      [CONFIG_PATH_PREF, path],
      // A timer's poll in the middle of the test's own reload would read apis/ twice (#1824).
      ["vimma.config.pollMs", 600000],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${API_SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
    await task();
  } finally {
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

// agent-chat-v2 Behaviours 21-22 (V13, V14): an API write the user allowed leaves Vimma's line
// in the task's record, with the method, the host and path, and the reply's status; never the
// body the model wrote. A reopened conversation shows it and its model receives it.
addTidyTask(async function test_an_api_write_is_recorded_with_its_status_and_shown_when_reopened() {
  await withFixtureApi(async () => {
    const c = AgentChat.create({ provider: PROVIDER });
    const task = script([
      { call: "vimma_api_call", args: { service: "fixture", operation: "addPet", body: PET } },
      { reply: "Added the pet." },
    ]);
    await AgentChat.send(c.id, task);
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_api_call"),
        "the write asks",
      ),
    );
    AgentGate.answer(q.id, { kind: "once" });
    const result = await AgentChat.done(c.id);
    Assert.equal(result.outcome, "done", "the task ran to its reply");
    await AgentChat.flush();
    const path = new URL(API_SERVICE).pathname;
    const line = `POST example.com${path} → 200`;
    const { uid } = AgentChat.get(c.id);
    const { plain } = await decrypted(uid);
    /** @type {StoredRecord} */
    const record = JSON.parse(plain);
    Assert.deepEqual(
      record.entries.slice(2).map((e) => `${e.kind}: ${e.text}`),
      ["summary: task done · 1 step · 220 tokens · hosts: example.com", `record: ${line}`],
      "the write's line follows the task's summary",
    );
    // The user's message is the scripted task, which holds the body: every other entry is
    // Vimma's or the model's reply.
    const theirs = JSON.stringify(record.entries.filter((e) => e.kind !== "user"));
    for (const words of [PET.name, PET.note]) {
      Assert.ok(!theirs.includes(words), `the record holds none of the body: ${words}`);
    }
    AgentChat.reset();
    await AgentChat.restore();
    const [back] = AgentChat.list();
    Assert.deepEqual(
      AgentChat.transcript(back.id)
        .entries.slice(2)
        .map((e) => e.text),
      ["task done · 1 step · 220 tokens · hosts: example.com", line],
      "the reopened conversation shows the line under the summary",
    );
    requests.length = 0;
    await AgentChat.send(back.id, script([{ reply: "Already added." }]));
    await AgentChat.done(back.id);
    // The fake model reads its request one character a byte (head_vimma_agent_model.js): the
    // arrow's UTF-8 bytes are decoded here.
    const bytes = JSON.stringify(found(requests[0].body).messages);
    const text = new TextDecoder().decode(Uint8Array.from(bytes, (ch) => ch.charCodeAt(0)));
    Assert.ok(text.includes(`\\n${line})`), `and the model receives it with the summary: ${text}`);
  });
});

// agent-apis behaviour 38 with agent-chat-v2 Behaviour 21: each write of a batch the user allowed
// leaves its own line, as a single write does.
addTidyTask(async function test_each_write_of_a_batch_is_recorded_with_its_status() {
  await withFixtureApi(async () => {
    const c = AgentChat.create({ provider: PROVIDER });
    const calls = [
      { operation: "addPet", body: PET },
      { operation: "addPet", body: { name: "Tom" } },
    ];
    await AgentChat.send(
      c.id,
      script([
        { call: "vimma_api_call", args: { service: "fixture", calls } },
        { reply: "Added both." },
      ]),
    );
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_api_call"),
        "the batch asks",
      ),
    );
    AgentGate.answer(q.id, { kind: "once" });
    Assert.equal((await AgentChat.done(c.id)).outcome, "done");
    const line = `record: POST example.com${new URL(API_SERVICE).pathname} → 200`;
    const lines = await storedLines(c.id);
    Assert.deepEqual(
      lines.filter((l) => l.startsWith("record:")),
      [line, line],
      `one line a write: ${JSON.stringify(lines)}`,
    );
  });
});

/** The stored entries of conversation `id`, as `kind: text`, once saved. @param {number} id */
async function storedLines(id) {
  await AgentChat.flush();
  const { uid } = AgentChat.get(id);
  if (!(await IOUtils.exists(PathUtils.join(AgentStore.dir, `${uid}.conv`)))) return [];
  /** @type {StoredRecord} */
  const record = JSON.parse((await decrypted(uid)).plain);
  return record.entries.map((e) => `${e.kind}: ${e.text}`);
}

// agent-chat-v2 Behaviour 21 (M79): a write still out when its task is stopped and the next one
// sent belongs to the task that asked it. The fixture answers a body with `slow` after 3 s.
addTidyTask(async function test_a_write_out_when_its_task_stops_joins_that_tasks_record() {
  await withFixtureApi(async () => {
    const c = AgentChat.create({ provider: PROVIDER });
    const body = { name: "slow pet" };
    await AgentChat.send(
      c.id,
      script([
        { call: "vimma_api_call", args: { service: "fixture", operation: "addPet", body } },
        { reply: "Added the slow pet." },
      ]),
    );
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_api_call"),
        "the write asks",
      ),
    );
    AgentGate.answer(q.id, { kind: "once" });
    // A checkpoint the same task asked while its write was out: its line is on disk at once.
    AgentGate.request(c.conn, "vimma_activate", FORM, { always: true });
    const form = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_activate"),
        "the form asks",
      ),
    );
    AgentGate.answer(form.id, { kind: "once" });
    const sentForm = "record: send a form on example.com: yes";
    await waitUntil(async () => (await storedLines(c.id)).includes(sentForm), "the form's line");
    AgentChat.stop(c.id);
    await AgentChat.send(c.id, script([{ hold: true, reply: "Hello again." }]));
    Assert.ok(
      (await storedLines(c.id)).includes(sentForm),
      "the stopped task's line stays on disk while it finishes and the next task runs",
    );
    // The hold is the model server's, set once the later task's request reaches it: released
    // before that, nothing would be released and the task would wait for ever.
    await waitUntil(() => held.size === 1, "the later task's model is thinking");
    for (const release of held.values()) release();
    held.clear();
    const line = `POST example.com${new URL(API_SERVICE).pathname} → 200`;
    await waitUntil(() => !AgentChat.get(c.id).running, "the later task ended");
    await waitUntil(
      async () => (await storedLines(c.id)).some((l) => l.startsWith("summary: task stopped")),
      "the stopped task's summary is stored once its write's reply came",
    );
    const lines = await storedLines(c.id);
    const at = lines.findIndex((l) => l.startsWith("summary: task stopped"));
    Assert.deepEqual(
      lines.slice(at + 1),
      [sentForm, `record: ${line}`],
      `the stopped task's summary is followed by its own lines: ${JSON.stringify(lines)}`,
    );
    Assert.equal(
      lines.filter((l) => l.startsWith("record:")).length,
      2,
      "and the later task has no line of them",
    );
  });
});

/** A name that resolves to 198.18.0.7, an address Vimma counts as local (agent-apis D25). */
const LOCAL_NAME = "bench.vimma-test.example";

// M79: a write Vimma refused before it opened a connection (its name resolves to a local
// address) was not sent, so the record has no line for it.
addTidyTask(async function test_a_write_refused_before_it_is_sent_leaves_no_line() {
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride,
  );
  override.addIPOverride(LOCAL_NAME, "198.18.0.7");
  Services.dns.clearCache(true);
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-store-local");
  const path = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(path, "schema = 2\n");
  await IOUtils.makeDirectory(PathUtils.join(dir, "apis"));
  await IOUtils.writeUTF8(
    PathUtils.join(dir, "apis", "pets.json"),
    JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Bench", version: "1" },
      paths: {
        "/pets": {
          post: {
            operationId: "addPet",
            requestBody: { content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      },
    }),
  );
  await IOUtils.writeUTF8(
    PathUtils.join(dir, "apis", "bench.toml"),
    `spec = "pets.json"\nbase = "https://${LOCAL_NAME}"\n`,
  );
  // The harness's proxy would take the write past the address check (agent-apis decision 25).
  await SpecialPowers.pushPrefEnv({
    set: [
      [CONFIG_PATH_PREF, path],
      ["vimma.config.pollMs", 600000],
      ["network.proxy.type", 0],
    ],
  });
  try {
    await ConfigHost.reload();
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
    const c = AgentChat.create({ provider: PROVIDER });
    await AgentChat.send(
      c.id,
      script([
        { call: "vimma_api_call", args: { service: "bench", operation: "addPet", body: PET } },
        { reply: "It did not go." },
      ]),
    );
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_api_call"),
        "the write asks",
      ),
    );
    AgentGate.answer(q.id, { kind: "once" });
    const result = await AgentChat.done(c.id);
    Assert.equal(result.outcome, "done", "the task ran to its reply");
    Assert.stringContains(
      JSON.stringify(found(found(requests.at(-1)).body).messages),
      "is at a local address",
      "the write was refused at its address",
    );
    Assert.deepEqual(
      (await storedLines(c.id)).filter((l) => l.startsWith("record:")),
      [],
      "and the record has no line for it",
    );
  } finally {
    override.clearHostOverride(LOCAL_NAME);
    Services.dns.clearCache(true);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
});

// mcp-consequence K1: under the task's grant a form that sends only the page's own values runs
// without a question. Its transcript line is the step's, run under the grant, and the task's
// stored summary says it was done, not that it stopped at a checkpoint (issue #1783): the model
// of a reopened conversation reads that summary.
addTidyTask(async function test_a_form_run_under_the_grant_is_a_step_and_the_task_is_done() {
  const c = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    c.id,
    script([
      { call: "vimma_open", args: { url: BASKET, elements: true } },
      { call: "vimma_activate", args: { tab: "$tab", label: "$label:Lisää koriin" } },
      { reply: "Added." },
    ]),
  );
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done", "the task ran to its reply");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  const steps = AgentChat.transcript(c.id).entries.filter(
    (e) => e.kind === "step" || e.kind === "checkpoint",
  );
  Assert.deepEqual(
    steps.map((e) => `${e.kind}: ${e.text} · ${e.outcome}`),
    [
      "step: opened example.com and listed the buttons and fields after it · ran under grant",
      'step: clicked button "Lisää koriin" in "Tuotteet · Kauppa" and sent the form to ' +
        "GET example.com · ran under grant",
    ],
    "the click is a step run under the grant, with no checkpoint line",
  );
  await AgentChat.flush();
  /** @type {StoredRecord} */
  const record = JSON.parse((await decrypted(c.uid)).plain);
  Assert.deepEqual(
    record.entries.filter((e) => e.kind !== "user").map((e) => `${e.kind}: ${e.text}`),
    ["agent: Added.", "summary: task done · 2 steps · 330 tokens · hosts: example.com"],
    "the stored summary says the task was done, and no checkpoint was answered",
  );
});

addTidyTask(async function test_clear_context() {
  const c = await ranTask();
  requests.length = 0;
  Assert.equal(AgentChat.clear(c.id), null, "cleared");
  Assert.ok(
    AgentChat.transcript(c.id).entries.some((e) => e.text.startsWith("context cleared")),
    "the transcript marks the place",
  );
  await AgentChat.send(c.id, script([{ reply: "Fresh." }]));
  await AgentChat.done(c.id);
  const text = JSON.stringify(found(requests[0].body).messages);
  Assert.ok(!text.includes(PAGE_TEXT), "no page read before the clear");
  Assert.ok(text.includes("It is about Serde.") && text.includes("an earlier task"), "kept");
  await AgentChat.flush();
  const { plain } = await decrypted(c.uid);
  Assert.ok(plain.includes("Fresh."), "the conversation is still stored, with its new reply");
});

addTidyTask(async function test_delete_and_forget_all_remove_files() {
  const one = await ranTask();
  const two = await ranTask();
  Assert.equal((await storedFiles()).length, 2, "two files");
  // `d` in the list, after y.
  await openPage();
  await runCommandLine("agent list");
  await waitUntil(() => isOpen() && rows().length === 2, "the list shows both");
  EventUtils.synthesizeKey("d");
  await waitUntil(() => shown("vimma-rename"), "it asks first");
  Assert.ok(
    renameText().includes(`Delete "${two.title}"? y/N`),
    "naming the newest, which is first",
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(async () => (await storedFiles()).length === 1, "d removed its file");
  Assert.ok((await storedFiles())[0].endsWith(`${one.uid}.conv`), "and only that conversation's");
  chat().close();
  await ranTask();
  // `:agent forget all`: every file, a stray one the keyring cannot read included.
  await IOUtils.writeUTF8(
    PathUtils.join(AgentStore.dir, "00000000-0000-4000-8000-000000000000.conv"),
    "not ours",
  );
  await runCommandLine("agent forget all");
  await waitUntil(
    () => /Delete all 2 agent conversations\? y\/N/.test($("vimma-rename")?.textContent ?? ""),
    ":agent forget all asks with the count",
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(async () => (await storedFiles()).length === 0, "every file is gone");
  Assert.deepEqual(AgentChat.list(), [], "and every conversation");
});

addTidyTask(async function test_a_deleted_conversations_task_writes_nothing_after() {
  const c = AgentChat.create({ provider: PROVIDER });
  const task = script([{ hold: true }]);
  await AgentChat.send(c.id, task);
  await waitUntil(() => held.has(task), "the model's reply is held");
  await AgentChat.flush();
  Assert.equal((await storedFiles()).length, 1, "the message was stored");
  const done = AgentChat.done(c.id).catch(() => {});
  await AgentChat.delete(c.id);
  Assert.deepEqual(await storedFiles(), [], "d removed the file");
  found(held.get(task))();
  held.delete(task);
  await done;
  await TestUtils.waitForTick();
  await AgentChat.flush();
  Assert.deepEqual(await storedFiles(), [], "the task that ended after wrote nothing back");
});

addTidyTask(async function test_only_the_final_reply_is_stored_and_temp_files_go() {
  const c = AgentChat.create({ provider: PROVIDER });
  // A turn with a tool call carries text too; only the task's final reply is kept.
  await AgentChat.send(
    c.id,
    script([{ call: "vimma_tabs", args: {}, say: "Looking at the tabs." }, { reply: "Final." }]),
  );
  await AgentChat.done(c.id);
  await AgentChat.flush();
  const { plain } = await decrypted(AgentChat.get(c.id).uid);
  Assert.deepEqual(
    /** @type {StoredRecord} */ (JSON.parse(plain)).entries.map((e) => e.kind),
    ["user", "agent", "summary"],
    "the message, the final reply and the summary",
  );
  // A temporary file a crash left between write and rename goes with forget all.
  const tmp = PathUtils.join(AgentStore.dir, `${AgentChat.get(c.id).uid}.conv.0a1b2c3d.tmp`);
  await IOUtils.writeUTF8(tmp, "left by a crash");
  await AgentChat.forgetAll();
  Assert.deepEqual(await IOUtils.getChildren(AgentStore.dir), [], "nothing is left");
});

addTidyTask(async function test_keep_days() {
  const old = await ranTask();
  const recent = await ranTask();
  const oldFile = PathUtils.join(AgentStore.dir, `${old.uid}.conv`);
  await IOUtils.setModificationTime(oldFile, Date.now() - 31 * DAY);
  McpHost.configureAgent(
    agentConfig({ default: "scripted", providers: [PROVIDER], keepDays: null }),
  );
  await AgentChat.prune();
  Assert.equal((await storedFiles()).length, 2, "without keep_days nothing is deleted");
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER], keepDays: 30 }));
  await AgentChat.prune();
  const left = await storedFiles();
  Assert.deepEqual(
    left.map((p) => PathUtils.filename(p)),
    [`${recent.uid}.conv`],
    "keep_days deleted the conversation unused for longer",
  );
  Assert.deepEqual(
    AgentChat.list().map((c) => c.uid),
    [recent.uid],
    "from memory too",
  );
});

addTidyTask(async function test_list_shows_stored_conversations_newest_first() {
  const groceries = AgentChat.create({ provider: PROVIDER, title: "Weekly groceries" });
  await AgentChat.send(groceries.id, script([{ reply: "ok" }]));
  await AgentChat.done(groceries.id);
  const train = AgentChat.create({ provider: PROVIDER, title: "Train ticket" });
  await AgentChat.send(train.id, script([{ reply: "ok" }]));
  await AgentChat.done(train.id);
  await AgentChat.flush();
  AgentChat.reset();
  await openPage();
  await runCommandLine("agent list");
  await waitUntil(() => isOpen() && rows().length === 2, "the stored conversations are listed");
  const text = rows().map((r) => r.textContent);
  Assert.ok(text[0].startsWith("Train ticket"), `newest first: ${text}`);
  Assert.ok(text[1].startsWith("Weekly groceries"), "then the older");
  Assert.ok(text[0].includes("scripted · scripted · just now"), "provider, model, last use");
  // `/` filters by title.
  EventUtils.synthesizeKey("/");
  await waitUntil(() => shown("vimma-rename"), "it asks the filter");
  EventUtils.sendString("week");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => rows().length === 1, "one row matches");
  Assert.ok(rows()[0].textContent.startsWith("Weekly groceries"), "the one whose title matches");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => chat().view === "chat", "Enter opens it");
  Assert.ok(logText().includes("ok"), "with its transcript");
  Assert.equal(
    AgentChat.get(openId()).title,
    "Weekly groceries",
    "the window is on that conversation",
  );
});

addTidyTask(async function test_setup_writes_the_provider_and_default_to_config() {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-config");
  const path = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(path, "schema = 2\n# mine\n[mcp]\nenabled = false\n");
  await SpecialPowers.pushPrefEnv({ set: [[CONFIG_PATH_PREF, path]] });
  const name = "127.0.0.1";
  try {
    await ConfigHost.reload();
    Assert.deepEqual(McpHost.agentConfig?.providers, [], "no provider is set up");
    await openPage();
    await runCommandLine("agent model");
    await waitUntil(
      () => logText().includes("add: OpenAI-compatible endpoint"),
      "setup offers a provider",
    );
    const at = rows().findIndex((r) => r.textContent.includes("add: OpenAI-compatible endpoint"));
    for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => shown("vimma-rename"), "it asks the endpoint");
    EventUtils.sendString(`http://127.0.0.1:${PORT}/v1`);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => /model/.test(renameText()), "then the model");
    EventUtils.sendString("scripted");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => {
      const key = $("vimma-agent-chat-key");
      return !!key && !found(key.parentElement).hidden;
    }, "then the key");
    EventUtils.sendString("sk-test-0000-9f3a");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () => McpHost.agentConfig?.default === name,
      "config.toml was written and read: [agent] default names the provider",
    );
    const text = await IOUtils.readUTF8(path);
    Assert.ok(text.startsWith("schema = 2\n# mine\n[mcp]\nenabled = false\n"), "lines kept");
    Assert.ok(!text.includes("sk-test"), "no key in config.toml");
    Assert.deepEqual(
      McpHost.agentConfig?.providers,
      [
        {
          name,
          kind: "openai",
          endpoint: `http://127.0.0.1:${PORT}/v1`,
          model: "scripted",
          vision: false,
        },
      ],
      "the provider, by endpoint and model only",
    );
    await waitUntil(
      () => /saved to config\.toml as \[agent\] default/.test(shownNoticeText()),
      "the notice says where it went",
    );
    // After a restart a new conversation gets it.
    chat().close();
    await AgentChat.forgetAll();
    // The provider is set up, so create() makes a conversation.
    const fresh = /** @type {number} */ (chat().create());
    Assert.equal(AgentChat.get(fresh).provider.name, name, "a new conversation uses it");
  } finally {
    await AgentKeys.delete(name);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  }
});

addTidyTask(async function test_setup_creates_a_missing_config_with_the_provider() {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-config");
  const path = PathUtils.join(dir, "config.toml");
  await SpecialPowers.pushPrefEnv({ set: [[CONFIG_PATH_PREF, path]] });
  try {
    const r = await ConfigHost.addAgentProvider(PROVIDER, { makeDefault: true });
    Assert.deepEqual(r, { name: "scripted" }, "written to a config.toml that did not exist");
    Assert.equal(McpHost.agentConfig?.default, "scripted", "and read: it is [agent] default");
    Assert.equal((await IOUtils.stat(path)).permissions, 0o600, "the user's alone");
  } finally {
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  }
});

/** The models view's row with `text`, selected from wherever the selection starts. */
function selectRow(/** @type {string} */ text) {
  const all = rows();
  const at = all.findIndex((r) => r.textContent.includes(text));
  Assert.ok(at >= 0, `the picker lists ${text}: ${all.map((r) => r.textContent).join(" | ")}`);
  for (let i = 0; i < all.length; i++) EventUtils.synthesizeKey("k");
  for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
}

/** A config.toml of the test's own, read, and removed after `task`. */
async function withConfig(/** @type {(path: string) => Promise<void>} */ task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-config");
  const path = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(path, "schema = 2\n# mine\n");
  await SpecialPowers.pushPrefEnv({ set: [[CONFIG_PATH_PREF, path]] });
  try {
    await ConfigHost.reload();
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
    await task(path);
  } finally {
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  }
}

// Behaviour 7: the picker lists the local server's models live; a choice applies to the
// conversation and to new ones of this session, and the conversation keeps it across a restart,
// with config.toml left as it was.
addTidyTask(async function test_the_picker_switches_the_model_for_this_session_only() {
  await withConfig(async (path) => {
    await openPage();
    await runCommandLine("agent model");
    await waitUntil(() => logText().includes("scripted · scripted-2"), "the server's other model");
    const using = rows().find((r) => r.getAttribute("aria-selected") === "true");
    Assert.ok(using?.textContent.includes("in use"), "the selected row is the conversation's");
    selectRow("scripted · scripted-2");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => document.activeElement === input(), "back in the input");
    const header = () => box().querySelector(".vimma-agent-chat-head")?.textContent ?? "";
    Assert.ok(header().startsWith("scripted · scripted-2 · "), `the header: ${header()}`);
    EventUtils.sendString(script([{ reply: "on the second model" }]));
    EventUtils.synthesizeKey("KEY_Enter");
    const id = openId();
    await waitUntil(() => AgentChat.get(id).last !== null, "the task ended");
    Assert.equal(requests.at(-1)?.body?.model, "scripted-2", "the task went to the chosen model");
    Assert.equal(await IOUtils.readUTF8(path), "schema = 2\n# mine\n", "config.toml untouched");
    Assert.equal(McpHost.agentConfig?.default, "scripted", "[agent] default unchanged");
    chat().newConversation();
    await waitUntil(() => chat().conversation !== id, "a new conversation");
    Assert.equal(
      AgentChat.get(openId()).provider.model,
      "scripted-2",
      "a new conversation of this session uses the choice",
    );
    await AgentChat.flush();
    const uid = AgentChat.get(id).uid;
    chat().close();
    AgentChat.reset();
    await AgentChat.restore();
    const back = AgentChat.list().find((c) => c.uid === uid);
    Assert.equal(back?.provider.model, "scripted-2", "after a restart the conversation keeps it");
    Assert.equal(
      AgentChat.get(/** @type {number} */ (chat().create())).provider.model,
      "scripted",
      "and a new one after a restart uses [agent] default again",
    );
  });
});

addTidyTask(async function test_D_in_the_picker_makes_the_model_the_default() {
  await withConfig(async (path) => {
    await openPage();
    await runCommandLine("agent model");
    await waitUntil(() => logText().includes("scripted · scripted-2"), "the server's other model");
    Assert.ok(box().textContent.includes("D default"), "the hint offers it");
    selectRow("scripted · scripted-2");
    EventUtils.synthesizeKey("D", { shiftKey: true });
    await waitUntil(
      () => /\[agent\] default/.test(shownNoticeText()),
      "the notice says it is the default",
    );
    const text = await IOUtils.readUTF8(path);
    Assert.ok(text.startsWith("schema = 2\n# mine\n"), "the file's lines kept");
    Assert.ok(text.includes('model = "scripted-2"'), `the model written: ${text}`);
    await waitUntil(() => {
      // Read back from config.toml, which withConfig's test has.
      const config = found(McpHost.agentConfig);
      return config.default === config.providers.find((p) => p.model === "scripted-2")?.name;
    }, "[agent] default names it");
    Assert.equal(AgentChat.get(openId()).provider.model, "scripted-2", "and in use");
  });
});

// The check before a task is an await: a second send in it, or a send after a stop in it, must
// not start a second task that `s` could no longer reach.
addTidyTask(async function test_a_send_while_a_task_starts_starts_no_second_task() {
  const c = AgentChat.create({ provider: PROVIDER });
  const both = await Promise.all([
    AgentChat.send(c.id, script([{ reply: "one" }])),
    AgentChat.send(c.id, script([{ reply: "two" }])),
  ]);
  Assert.deepEqual(
    both.map((r) => ("started" in r ? "started" : "refused" in r ? r.refused : undefined)),
    ["started", "a task is starting; s stops it"],
    "the second send is refused",
  );
  await AgentChat.done(c.id);
  const first = AgentChat.send(c.id, script([{ reply: "three" }]));
  AgentChat.stop(c.id);
  const second = AgentChat.send(c.id, script([{ reply: "four" }]));
  Assert.deepEqual(
    await first,
    { refused: "the conversation was stopped" },
    "stopped in its check",
  );
  Assert.deepEqual(await second, { started: true }, "the send after the stop starts");
  await AgentChat.done(c.id);
  const sent = requests.filter((r) => r.path === "/v1/chat/completions");
  Assert.equal(sent.length, 2, "one model request for each task that started");
});

// The session's choice is dropped when [agent]'s providers change, so a provider the user
// removed or changed in config.toml is not used for new conversations.
addTidyTask(async function test_the_session_choice_ends_when_the_providers_change() {
  /** @type {AgentProviderConfig} */
  const other = { ...PROVIDER, model: "scripted-2" };
  AgentChat.choose(other);
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  Assert.equal(AgentChat.chosen, other, "a read with the same providers keeps it");
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [other] }));
  Assert.equal(AgentChat.chosen, null, "changed providers drop it");
});

// Behaviour 7: a conversation whose model its server no longer lists asks for another before
// the task starts, instead of failing in its middle.
addTidyTask(async function test_a_model_no_longer_there_asks_for_another() {
  /** @type {AgentProviderConfig} */
  const gone = { ...PROVIDER, name: "gone", model: "removed-model" };
  McpHost.configureAgent(agentConfig({ default: "gone", providers: [gone, PROVIDER] }));
  await openPage();
  await runCommandLine("agent");
  await waitUntil(() => document.activeElement === input(), "the window is open");
  const task = script([{ reply: "ran" }]);
  EventUtils.sendString(task);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => log()?.getAttribute("role") === "listbox", "the picker opened");
  Assert.ok(
    /removed-model is no longer available/.test(shownNoticeText()),
    `why: ${shownNoticeText()}`,
  );
  Assert.equal(requests.length, 0, "nothing was sent to the model");
  await waitUntil(
    () => rows().some((r) => /gone · removed-model.*not available/.test(r.textContent)),
    "the picker shows it as not available",
  );
  // The notice above ends in "pick another model" too: hidden, so that only the Enter's counts.
  vimmaStateOf(window).notice.hide();
  selectRow("gone · removed-model");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => /pick another/.test(shownNoticeText()), "it cannot be picked");
  selectRow("scripted · scripted");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => document.activeElement === input(), "back in the input");
  Assert.equal(input().value, task, "with the task kept");
  EventUtils.synthesizeKey("KEY_Enter");
  const id = openId();
  await waitUntil(() => AgentChat.get(id).last !== null, "the task ran on the other model");
  Assert.equal(AgentChat.get(id).last?.outcome, "done");
});
