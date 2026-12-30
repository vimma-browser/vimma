/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/builtin-agent.md B15. A conversation's save that is still being written when
// Vimma quits is waited for: the conversations block profileBeforeChange until every save under
// way is on disk, so the last message is not lost. The quit is a test barrier that the module
// registers on as it does on profileBeforeChange (the real phase would end the test run); the
// save is held open by an OSKeyStore that answers only when the test lets it. The model is the
// scripted server of head_vimma_agent_model.js.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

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
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { AsyncShutdown } = ChromeUtils.importESModule(
  "resource://gre/modules/AsyncShutdown.sys.mjs",
);
const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { sinon } = ChromeUtils.importESModule("resource://testing-common/Sinon.sys.mjs");

async function tidy() {
  AgentChat.stopAll();
  await AgentChat.forgetAll();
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
});

/** The entries' texts that conversation `uid`'s file holds, decrypted as the store does. */
async function storedTexts(uid: string) {
  const path = PathUtils.join(AgentStore.dir, `${uid}.conv`);
  if (!(await IOUtils.exists(path))) return [];
  const bytes = await OSKeyStore.decrypt(await IOUtils.readUTF8(path), "test");
  const plain = new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
  return (JSON.parse(plain) as { entries: { text: string }[] }).entries.map((e) => e.text);
}

addTidyTask(async function test_a_quit_waits_for_the_save_under_way() {
  // The keyring holds every save until the test lets it answer, as a slow one would at quit.
  const real = OSKeyStore.encrypt.bind(OSKeyStore);
  let release = () => {};
  const answered = new Promise<void>((resolve) => (release = resolve));
  const encrypt = sinon
    .stub(OSKeyStore, "encrypt")
    .callsFake((text: string) => answered.then(() => real(text)));
  try {
    const c = AgentChat.create({ provider: PROVIDER });
    await AgentChat.send(c.id, script([{ reply: "The last reply." }]));
    Assert.equal((await AgentChat.done(c.id)).outcome, "done", "the task runs to its reply");
    const { uid } = AgentChat.get(c.id);
    await TestUtils.waitForCondition(() => encrypt.called, "a save is under way");
    Assert.deepEqual(await storedTexts(uid), [], "nothing is on disk yet");

    // The quit: the conversations block it as they block profileBeforeChange.
    const quit = new AsyncShutdown.Barrier("test: Vimma quits");
    AgentChat.blockShutdown(quit.client);
    let quitDone = false;
    const waited = quit.wait().then(() => (quitDone = true));
    for (let i = 0; i < 5; i++) await TestUtils.waitForTick();
    Assert.ok(!quitDone, "the quit waits while the save is under way");

    release();
    await waited;
    Assert.ok(
      (await storedTexts(uid)).includes("The last reply."),
      "once the quit goes on, the file holds the last reply",
    );
  } finally {
    encrypt.restore();
    release();
  }
});
