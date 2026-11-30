/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/builtin-agent.md B15 (Since changed, issue #1784). A conversation is stored
// with the system keyring through OSKeyStore when it answers, and otherwise with the key of
// Firefox's saved passwords (key4.db), as the guide promises: OSKeyStore uses libsecret whenever
// the library loads, so a desktop without a running keyring made every save fail, and every
// conversation was lost at quit without a word. A line in the conversation says where it went
// whenever that is not the keyring; nothing is ever written in clear. A file one key store wrote
// is read with that store, so a keyring away for a session leaves its files for its return.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global requests, held, PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup -- the harness */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentStore.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { sinon } = ChromeUtils.importESModule("resource://testing-common/Sinon.sys.mjs");
/** Every stub of these tests, undone after each. */
const sandbox = sinon.createSandbox();
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");

/** What the store's line says when a conversation went to the saved passwords' key. */
const FALLBACK_LINE = /^stored with the key of Firefox's saved passwords: the system keyring/;
/** And when it could not be stored at all (browser_vimma_agent_store.js tests that). */
const MEMORY_LINE = /^not stored: kept only until Vimma quits/;

/**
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

/**
 * OSKeyStore's answer when libsecret loads but no Secret Service answers: its ensureLoggedIn
 * fails, and encrypt and decrypt throw NS_ERROR_ABORT (toolkit/modules/OSKeyStore.sys.mjs).
 */
const noKeyring = () =>
  Promise.reject(
    Object.assign(new Error("User canceled OS unlock entry"), { result: Cr.NS_ERROR_ABORT }),
  );

/** The keyring away: OSKeyStore can neither encrypt nor decrypt, as on such a desktop. */
function keyringAway() {
  return [
    sandbox.stub(OSKeyStore, "encrypt").callsFake(noKeyring),
    sandbox.stub(OSKeyStore, "decrypt").callsFake(noKeyring),
  ];
}

/** @param {string} uid */
const fileOf = (uid) => PathUtils.join(AgentStore.dir, `${uid}.conv`);

/** The conversation files there are. */
async function storedFiles() {
  if (!(await IOUtils.exists(AgentStore.dir))) return [];
  return (await IOUtils.getChildren(AgentStore.dir)).filter((p) => p.endsWith(".conv"));
}

/** Vimma's lines in conversation `id` that name where it is kept. @param {number} id */
const storeLines = (id) =>
  AgentChat.transcript(id)
    .entries.filter((e) => e.kind === "notice")
    .map((e) => e.text)
    .filter((t) => FALLBACK_LINE.test(t) || MEMORY_LINE.test(t));

/** A new conversation that ran a task replying `reply`, its saves done. @param {string} reply */
async function ranTask(reply) {
  const c = AgentChat.create({ provider: PROVIDER });
  await sendAndSave(c.id, reply);
  return AgentChat.get(c.id);
}

/** @param {number} id @param {string} reply */
async function sendAndSave(id, reply) {
  Assert.deepEqual(await AgentChat.send(id, script([{ reply }])), { started: true });
  await AgentChat.done(id);
  await AgentChat.flush();
}

/** A restart: the conversations dropped from memory, then read back from their files. */
async function restart() {
  AgentChat.reset();
  await AgentChat.restore();
  return AgentChat.list();
}

async function tidy() {
  sandbox.restore();
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  await AgentChat.forgetAll();
  AgentChat.reset();
  for (const release of held.values()) release();
  held.clear();
  requests.length = 0;
}

/** @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  const saved = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  registerCleanupFunction(() => McpHost.configureAgent(saved));
});

addTidyTask(async function test_without_a_keyring_it_is_stored_with_the_saved_passwords_key() {
  keyringAway();
  const c = await ranTask("Kept in key4.");
  const files = await storedFiles();
  Assert.deepEqual(
    files.map((p) => PathUtils.filename(p)),
    [`${c.uid}.conv`],
    "the conversation has its file although the keyring did not answer",
  );
  const text = await IOUtils.readUTF8(files[0]);
  Assert.ok(!text.includes("Kept in key4") && !text.includes("SCRIPT"), "nothing in clear");
  Assert.equal((await IOUtils.stat(files[0])).permissions, 0o600, "readable by the user only");
  Assert.deepEqual(storeLines(c.id).length, 1, "a line in the conversation says where it went");
  await sendAndSave(c.id, "Again.");
  Assert.equal(storeLines(c.id).length, 1, "said once, not at every save");

  const [back] = await restart();
  Assert.equal(back?.uid, c.uid, "after a restart, with the keyring still away, it is back");
  Assert.deepEqual(
    AgentChat.transcript(back.id)
      .entries.filter((e) => e.kind === "agent")
      .map((e) => e.text),
    ["Kept in key4.", "Again."],
    "with its replies",
  );
  Assert.equal(storeLines(back.id).length, 1, "and the line, said again after the restart");
});

addTidyTask(async function test_a_damaged_file_leaves_the_others_readable() {
  keyringAway();
  const c = await ranTask("Still readable.");
  // A file that claims the saved passwords' key but holds no base64: the batch decrypt takes
  // byte strings, and must not lose the good file over it.
  const bad = PathUtils.join(
    AgentStore.dir,
    `${Services.uuid.generateUUID().toString().slice(1, -1)}.conv`,
  );
  await IOUtils.writeUTF8(bad, "sdr:\u00e4\u0100 not a ciphertext");
  const back = await restart();
  Assert.deepEqual(
    back.map((x) => x.uid),
    [c.uid],
    "the good conversation is read, the damaged one skipped",
  );
  Assert.ok(await IOUtils.exists(bad), "and the damaged file left where it is");
});

addTidyTask(async function test_a_keyring_that_answers_late_is_not_waited_for() {
  /** @type {(cipher: string) => void} */
  let answer = () => {};
  const real = OSKeyStore.encrypt.bind(OSKeyStore);
  const late = real("late");
  const encrypt = sandbox
    .stub(OSKeyStore, "encrypt")
    .returns(new Promise((resolve) => (answer = resolve)));
  sandbox.stub(AgentStore, "keyringWaitMs").value(200);
  const c = await ranTask("While the keyring was asking.");
  const files = await storedFiles();
  Assert.equal(files.length, 1, "stored without waiting for the keyring");
  const before = await IOUtils.readUTF8(fileOf(c.uid));
  Assert.equal(storeLines(c.id).length, 1, "and the conversation says so");
  answer(await late);
  await TestUtils.waitForTick();
  await AgentChat.flush();
  Assert.equal(await IOUtils.readUTF8(fileOf(c.uid)), before, "a late answer writes nothing");

  // The keyring answers from now on: the next save goes to it, and the file reads with it.
  encrypt.callsFake(real);
  await sendAndSave(c.id, "Back with the keyring.");
  const now = await IOUtils.readUTF8(fileOf(c.uid));
  const plain = await OSKeyStore.decrypt(now, "test");
  Assert.ok(plain.includes("Back with the keyring."), "the file is the keyring's again");
  Assert.ok(
    AgentChat.transcript(c.id).entries.some(
      (e) => e.kind === "notice" && e.text === "stored with the system keyring again",
    ),
    "and the conversation says so",
  );
});

addTidyTask(async function test_a_keyring_file_waits_for_its_keyring() {
  const first = await ranTask("Stored with the keyring.");
  const second = await ranTask("Also with the keyring.");
  const kept = await IOUtils.readUTF8(fileOf(first.uid));
  AgentChat.reset();

  const [, decrypt] = keyringAway();
  Assert.deepEqual(await restart(), [], "with the keyring away its files cannot be read");
  Assert.equal(decrypt.callCount, 1, "and it is asked once, not once a file");
  Assert.equal(await IOUtils.readUTF8(fileOf(first.uid)), kept, "they are left as they were");
  Assert.ok(await IOUtils.exists(fileOf(second.uid)), "both of them");
  const third = await ranTask("Stored while the keyring was away.");
  AgentChat.reset();

  sandbox.restore();
  const back = await restart();
  Assert.deepEqual(
    back.map((c) => c.uid).sort(),
    [first.uid, second.uid, third.uid].sort(),
    "with the keyring back, every conversation is read, whichever key stored it",
  );
});
