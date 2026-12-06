/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md behaviour 45; docs/specs/agent-apis.md decision 11. A
// conversation of the built-in agent with a model is offered the API tools while a stopped
// recording's seen list waits that it could propose, as it is while a service is in force: MCP
// on, proposals not off, and its task sent with Enter, under the conversation's grant, so that a
// conversation the user has not allowed learns nothing of the recordings from its tool list
// (RA8). Its find and its proposal then run as an MCP agent's do (browser_vimma_api_record_propose.js).

"use strict";

/* global requests, PROVIDER, script -- from head_vimma_agent_model.js */
/* global apisFolder, writeApis -- from head_vimma_apis.js */
/* global seedShopSeen, tidyShop -- from head_vimma_api_record.js */
/* global add_setup -- the harness */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);

const API_TOOLS = ["vimma_api_call", "vimma_api_find", "vimma_api_propose"];
const PURPOSE = "weekly groceries";
const READ = "get-api-basket";
/** The scripted model's reply alone: a task that calls no tool. */
const NOTHING = script([{ reply: "nothing to do" }]);

/** `[agent]` with the scripted model as its default and nothing else set. */
const AGENT = /** @type {AgentConfig} */ ({
  ...AGENT_DEFAULTS,
  default: "scripted",
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [PROVIDER],
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

add_setup(async () => {
  // A conversation is stored encrypted (builtin-agent B15): a throwaway key, not the keyring's.
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  const saved = McpHost.agentConfig;
  registerCleanupFunction(() => McpHost.configureAgent(saved));
  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

/**
 * A throwaway config folder (with `config` after its schema line), MCP on or off, and the shop's
 * seen list seeded unless `seed` is false, for `task`; every conversation is dropped after it.
 * `apis`, when given, is written as the files of apis/.
 * @param {{ config?: string, mcp?: boolean, seed?: boolean, apis?: string }} options
 * @param {(folder: string) => Promise<void>} task
 */
async function withSeen({ config = "", mcp = true, seed = true, apis }, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-api-record-chat");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), `schema = 2\n${config}`);
  if (apis !== undefined) await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // A timer's poll in the middle of the test's own reload would read apis/ twice (#1824).
      ["vimma.config.pollMs", 600000],
      [MCP_ENABLED_PREF, mcp],
    ],
  });
  await VimmaControl.settled();
  if (seed) seedShopSeen();
  try {
    await ConfigHost.reload();
    McpHost.configureAgent(AGENT);
    requests.length = 0;
    await task(apisFolder(dir));
  } finally {
    AgentChat.reset();
    tidyShop();
    AgentGate.revoke();
    await SpecialPowers.popPrefEnv();
    await VimmaControl.settled();
    await ConfigHost.reload();
    ApiHost.forgetTriesForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/**
 * The names of the tools the model was offered with the task's first request.
 * @returns {string[]}
 */
function offered() {
  const first = requests.find((r) => r.body);
  const tools = /** @type {{ tools?: { function?: { name?: string } }[] } | null | undefined} */ (
    first?.body
  )?.tools;
  return (tools ?? []).map((t) => t.function?.name ?? "").sort();
}

/** The API tools among those offered. */
const apiToolsOffered = () => offered().filter((n) => API_TOOLS.includes(n));

/**
 * A new conversation's task `text`, sent with Enter, or with ctrl+Enter when `ask`, run to its
 * end; the conversation.
 * @param {string} text @param {{ ask?: boolean }} [opts]
 */
async function runTask(text, { ask = false } = {}) {
  const c = AgentChat.create({ provider: PROVIDER });
  const sent = await AgentChat.send(c.id, text, { ask });
  Assert.ok("started" in sent, `the task starts: ${JSON.stringify(sent)}`);
  await AgentChat.done(c.id);
  return c;
}

// Behaviour 45, decision 11 kept: with nothing recorded and no service in force, a conversation
// is offered no API tool.
add_task(async function no_api_tool_without_a_seen_list_or_a_service() {
  await withSeen({ seed: false }, async () => {
    await runTask(NOTHING);
    Assert.ok(offered().includes("vimma_open"), "the page tools are offered");
    Assert.deepEqual(apiToolsOffered(), [], "no API tool");
  });
});

// Behaviour 45: a seen list waiting with MCP on, a task sent with Enter: the three API tools
// are offered, the find lists the seen list, and the proposal asks its question in Vimma with
// t, k and n, naming this conversation's try; `k` keeps it.
add_task(async function a_conversation_proposes_a_first_recording_from_its_own_tools() {
  await withSeen({}, async (folder) => {
    const c = AgentChat.create({ provider: PROVIDER });
    const task = script([
      { call: "vimma_api_find", args: {} },
      {
        call: "vimma_api_propose",
        args: { name: "shop", purpose: PURPOSE, only: [READ] },
      },
      { reply: "Kept." },
    ]);
    const sent = await AgentChat.send(c.id, task);
    Assert.ok("started" in sent, "the task starts");
    await until(() => requests.some((r) => r.body), "the model is asked");
    Assert.deepEqual(apiToolsOffered(), API_TOOLS, "the three API tools are offered");
    const q = /** @type {AskedQuestion} */ (
      await until(
        () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_api_propose"),
        "the proposal asks",
      )
    );
    const find = requests
      .flatMap((r) => r.body?.messages ?? [])
      .filter((m) => m.role === "tool")
      .map((m) => String(m.content))
      .join("\n");
    Assert.stringContains(find, "shop", "the find lists the seen list");
    Assert.stringContains(find, "not approved");
    Assert.equal(q.what?.proposal, true, "asked as a proposal");
    const line = questionLine(q, { grantMinutes: 0 });
    const text = line.parts.map((p) => p.text).join("");
    Assert.stringContains(text, "proposes shop (recorded) on example.com");
    Assert.stringContains(text, `get-api-basket (reads) · the agent says "${PURPOSE}"`);
    Assert.equal(line.hint, "t try in this conversation, reads only · k keep · n no");
    AgentGate.answer(q.id, { kind: "once", choice: "keep" });
    const result = await AgentChat.done(c.id);
    Assert.equal(result.outcome, "done", "the task ran to its reply");
    const kept = await IOUtils.readUTF8(PathUtils.join(folder, "shop.toml"));
    Assert.stringContains(kept, 'source = "recorded"', "k kept the recording");
    Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept service is in force");
  });
});

// RA8: a task sent with ctrl+Enter runs without the conversation's grant, and is offered no API
// tool for a seen list, so its tool list tells it nothing of the recordings before a yes.
add_task(async function a_task_without_the_grant_is_not_offered_them_for_a_seen_list() {
  await withSeen({}, async () => {
    await runTask(NOTHING, { ask: true });
    Assert.ok(offered().includes("vimma_open"), "the page tools are offered");
    Assert.deepEqual(apiToolsOffered(), [], "no API tool");
  });
});

// Behaviour 45: with MCP off a proposal of a recording is refused and the find lists no seen
// list, and with `[mcp] api_propose = "off"` every proposal is refused: neither offers the tools.
add_task(async function mcp_off_or_proposals_off_offer_no_api_tool_for_a_seen_list() {
  await withSeen({ mcp: false }, async () => {
    await runTask(NOTHING);
    Assert.deepEqual(apiToolsOffered(), [], "MCP off: no API tool");
  });
  await withSeen({ config: '[mcp]\napi_propose = "off"\n' }, async () => {
    Assert.equal(McpHost.config?.apiPropose, "off", "the setting is read");
    await runTask(NOTHING);
    Assert.deepEqual(apiToolsOffered(), [], "proposals off: no API tool");
  });
});

// Behaviour 45: a seen list whose name a service file holds, here one with an error that puts it
// out of force, can only be refused as taken, so it offers no API tool.
add_task(async function a_seen_list_whose_name_is_taken_offers_no_api_tool() {
  await withSeen(
    {
      apis: '[api.shop]\nspec = "https://example.com/openapi.json"\nbase = "http://example.com/v1"\n',
    },
    async () => {
      Assert.equal(ApiHost.servicesFor(null).length, 0, "the file's error keeps it out of force");
      await runTask(NOTHING);
      Assert.deepEqual(apiToolsOffered(), [], "no API tool");
    },
  );
});
