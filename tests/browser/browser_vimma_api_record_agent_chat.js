/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 48, 49, 51 and 54, decision 35, and
// docs/security/12-agents-mcp.md M94. A conversation of Vimma's own agent with a (scripted) model
// is offered vimma_api_record in every task while a start could pass, sent with Enter or
// ctrl+Enter; the API tools join from the request after its own recording started, and a later
// task gets them while that seen list waits unkept, as does another conversation's task sent
// with Enter (behaviour 45), and not one sent with ctrl+Enter. Its recording observes its own
// container and ends with its task, the user's stop of the task and the conversation's deletion.

"use strict";

/* global requests, held, PROVIDER, script -- from head_vimma_agent_model.js */
/* global installShop, shopUrl, addShopTask, withShopRecording, seedShopSeen, shopNoticeText,
   SHOP_PAGE -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { isRecordAsk } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { LoginGuard } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/login-guard.mjs",
);

const API_TOOLS = ["vimma_api_find", "vimma_api_call", "vimma_api_propose"];

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 300);

/**
 * The tool names of each request the scripted model got for `task`, in order.
 * @param {string} task
 */
const toolsOf = (task) =>
  requests
    .filter((r) => r.body?.messages.some((m) => m.role === "user" && m.content === task))
    .map(
      (r) =>
        /** @type {{ tools?: { function: { name: string } }[] }} */ (r.body).tools?.map(
          (t) => t.function.name,
        ) ?? [],
    );

/** The tool results the scripted model got for `task`, in order. @param {string} task */
const resultsOf = (task) => {
  const last = requests
    .filter((r) => r.body?.messages.some((m) => m.role === "user" && m.content === task))
    .at(-1);
  return (last?.body?.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content));
};

/** Uses the scripted model for the test's conversations. */
function scriptedAgent() {
  McpHost.configureAgent({
    ...AGENT_DEFAULTS,
    default: "scripted",
    localOnly: false,
    keepDays: null,
    keepResults: null,
    providers: [PROVIDER],
  });
}

/** The start's question, once it is asked. */
async function startQuestion() {
  await until(() => AgentGate.waiting.some((q) => isRecordAsk(q)), "the start is asked");
  return /** @type {AskedQuestion} */ (AgentGate.waiting.find((x) => isRecordAsk(x)));
}

/** Answers the start's question `y` once it is asked. */
async function yesToStart() {
  AgentGate.answer((await startQuestion()).id, { kind: "once" });
}

/** The steps that sign the conversation in, open the shop with its elements, and start. */
const START = [
  { call: "vimma_open", args: { url: shopUrl("signin", { user: "conv" }) } },
  { call: "vimma_open", args: { url: SHOP_PAGE, elements: true } },
  { call: "vimma_api_record", args: { action: "start", name: "shop", tab: "$tab" } },
];

async function tidyChat() {
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const release of held.values()) release();
  held.clear();
  await AgentChat.forgetAll();
  AgentChat.choose(null);
  AgentGate.revoke();
  requests.length = 0;
}

// Behaviours 51 and 54: the tool in the first request, the API tools from the request after the
// start; start, a click, stop and find in one task; the conversation's container is recorded; a
// later task is offered the API tools while the seen list waits; the task's end stops a
// recording it started; a list of the name recorded by someone else is not the conversation's.
addShopTask(async function a_conversation_records_finds_and_its_task_end_stops_it() {
  await installShop();
  await withShopRecording("", async () => {
    scriptedAgent();
    try {
      const { id } = AgentChat.create({ provider: PROVIDER });
      const task = script([
        ...START,
        { call: "vimma_activate", args: { tab: "$tab", label: "$label:Add Oat drink to basket" } },
        { call: "vimma_api_record", args: { action: "stop" } },
        { call: "vimma_api_find", args: { service: "shop", query: "basket" } },
        { reply: "Recorded." },
      ]);
      Assert.deepEqual(await AgentChat.send(id, task), { started: true });
      await yesToStart();
      Assert.equal((await AgentChat.done(id)).outcome, "done", "the task runs to its reply");
      const lists = toolsOf(task);
      Assert.ok(lists[0].includes("vimma_api_record"), "the first request offers the tool");
      for (const t of API_TOOLS) Assert.ok(!lists[0].includes(t), `and not ${t} before the start`);
      const after = lists.findIndex((l) => l.includes("vimma_api_find"));
      Assert.equal(after, 3, "the API tools join from the request after the start's result");
      const results = resultsOf(task);
      Assert.ok(
        results.every((r) => !r.startsWith("Not run")),
        `no call was refused: ${results.join(" | ")}`,
      );
      const seen = ApiRecorder.seen("shop");
      Assert.equal(seen?.reason, "agent", "its stop ended it");
      Assert.deepEqual(
        seen?.description.operations.map((op) => op.id),
        ["get-api-basket", "post-api-basket-items"],
        "the conversation's own container was recorded",
      );

      // A later task is offered the API tools while that seen list waits unkept.
      const later = script([{ reply: "ok later" }]);
      await AgentChat.send(id, later);
      await AgentChat.done(id);
      Assert.ok(toolsOf(later)[0].includes("vimma_api_propose"), "a later task can propose");

      // M94: another conversation's task without the grant is not told of that list; its tool
      // list holds the record tool and no API tool.
      const other = AgentChat.create({ provider: PROVIDER }).id;
      const second = script([{ reply: "ok second" }]);
      await AgentChat.send(other, second, { ask: true });
      await AgentChat.done(other);
      Assert.ok(toolsOf(second)[0].includes("vimma_api_record"), "another is offered the tool");
      for (const t of API_TOOLS) Assert.ok(!toolsOf(second)[0].includes(t), `another: no ${t}`);
      // Behaviour 45, decision 28: the same conversation's task sent with Enter, under its
      // grant, is offered them for that list, so that it can propose what this one recorded.
      const third = script([{ reply: "ok third" }]);
      await AgentChat.send(other, third);
      await AgentChat.done(other);
      for (const t of API_TOOLS) Assert.ok(toolsOf(third)[0].includes(t), `another, Enter: ${t}`);

      // A recording that the task does not stop ends with the task.
      const again = script([...START, { reply: "Started." }]);
      await AgentChat.send(id, again);
      await yesToStart();
      await AgentChat.done(id);
      await until(() => !ApiRecorder.running, "the task's end stopped it");
      await until(
        () =>
          shopNoticeText() ===
          "recording shop stopped, its agent's task ended: no operation seen · nothing to keep",
        "the task's end is told",
      );
      // Decision 72: it saw nothing, so the earlier list of the name still waits.
      Assert.equal(ApiRecorder.seen("shop")?.reason, "agent", "the earlier list stays");

      // A list of the name that the user records later is not the conversation's: a task
      // without the grant is offered no API tool for it (behaviour 45 covers one sent with Enter).
      seedShopSeen("shop");
      const replaced = script([{ reply: "ok replaced" }]);
      await AgentChat.send(id, replaced, { ask: true });
      await AgentChat.done(id);
      for (const t of API_TOOLS) {
        Assert.ok(!toolsOf(replaced)[0].includes(t), `after the user's own list: no ${t}`);
      }
    } finally {
      await tidyChat();
    }
  });
});

// Behaviours 48 and 51: the start's question waits past the ask timeout while the task runs;
// the user's stop of the task ends its recording at once, before the stopped task's last step.
addShopTask(async function the_users_stop_of_the_task_ends_its_recording_at_once() {
  await installShop();
  await withShopRecording("", async () => {
    scriptedAgent();
    await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", 300]] });
    try {
      const { id } = AgentChat.create({ provider: PROVIDER });
      const task = script([...START, { hold: true }, { reply: "never" }]);
      await AgentChat.send(id, task);
      const q = await startQuestion();
      // Four times the 300 ms ask timeout, as browser_vimma_agent_checkpoint_wait.js waits.
      await new Promise((r) => setTimeout(r, 1200));
      Assert.ok(
        AgentGate.waiting.some((x) => x.id === q.id),
        "the question still waits past the ask timeout",
      );
      AgentGate.answer(q.id, { kind: "once" });
      await until(() => ApiRecorder.running?.name === "shop", "it records");
      await until(() => held.size === 1, "the task's next request is held");
      AgentChat.stop(id);
      Assert.ok(!ApiRecorder.running, "stopped with the task, before its last step ends");
      Assert.equal(
        shopNoticeText(),
        "recording shop stopped, its agent's task ended: no operation seen · nothing to keep",
        "the task's end is told",
      );
      // Decision 72: a recording that saw nothing leaves no seen list.
      Assert.equal(ApiRecorder.seen("shop"), null, "nothing waits");
    } finally {
      await SpecialPowers.popPrefEnv();
      await tidyChat();
    }
  });
});

// Behaviours 49 and 51: after a no, the same task's second start asks nothing; a new task may
// ask again; deleting the conversation ends the recording it asked for.
addShopTask(async function a_no_holds_for_the_task_and_deletion_ends_the_recording() {
  await installShop();
  await withShopRecording("", async () => {
    scriptedAgent();
    try {
      const { id } = AgentChat.create({ provider: PROVIDER });
      const task = script([
        ...START,
        { call: "vimma_api_record", args: { action: "start", name: "shop", tab: "$tab" } },
        { reply: "No recording." },
      ]);
      await AgentChat.send(id, task);
      AgentGate.answer((await startQuestion()).id, { kind: "deny" });
      // A second question would hold the task: a conversation's checkpoint waits untimed.
      Assert.equal((await AgentChat.done(id)).outcome, "done", "the second start asked nothing");
      const results = resultsOf(task);
      Assert.equal(results.at(-2), "Error: The user denied this request in Vimma.", "the no");
      Assert.equal(results.at(-1), results.at(-2), "the second start is refused as a no");

      const next = script([...START, { hold: true }, { reply: "never" }]);
      await AgentChat.send(id, next);
      await yesToStart();
      await until(() => ApiRecorder.running?.name === "shop", "a new task may ask again");
      await AgentChat.delete(id);
      Assert.ok(!ApiRecorder.running, "deleting the conversation ends its recording");
    } finally {
      await tidyChat();
    }
  });
});

// M93, RA14: a start whose result the login wait withholds (the user's login key came on its tab
// while the question waited) records nothing, since its agent is told that it failed.
addShopTask(async function a_start_the_login_wait_withholds_records_nothing() {
  await installShop();
  await withShopRecording("", async () => {
    scriptedAgent();
    LoginGuard._setWaitForTests(50);
    try {
      const { id } = AgentChat.create({ provider: PROVIDER });
      // Held after the start, so that the task's end, which stops a recording, comes later.
      const task = script([...START, { hold: true }, { reply: "Not recorded." }]);
      await AgentChat.send(id, task);
      const q = await startQuestion();
      const tab = /** @type {MozTabbrowserTab} */ (
        gBrowser.tabs.find((t) => t.linkedBrowser.currentURI?.spec === SHOP_PAGE)
      );
      Assert.ok(tab, "the conversation's shop tab");
      // The user's key on the tab, whose wait has ended by the time of the yes.
      LoginGuard.arm(tab.linkedBrowser, false);
      await until(() => !LoginGuard.isOn(tab.linkedBrowser), "the login wait ended");
      AgentGate.answer(q.id, { kind: "once" });
      await until(() => held.size === 1, "the task's next request is held");
      Assert.ok(
        resultsOf(task).at(-1)?.includes("filling a login"),
        `the start is withheld: ${resultsOf(task).at(-1)}`,
      );
      Assert.ok(!ApiRecorder.running, "and nothing records while the task runs on");
    } finally {
      LoginGuard._setWaitForTests(null);
      await tidyChat();
    }
  });
});

// Decision 35: the tool is offered to a task sent with ctrl+Enter too, and to none while
// `[mcp] api_propose` is "off" or MCP is off; the user's own seen list adds no API tool.
addShopTask(async function the_tool_is_offered_while_a_start_could_pass() {
  await withShopRecording("", async () => {
    scriptedAgent();
    try {
      const { id } = AgentChat.create({ provider: PROVIDER });
      const asked = script([{ reply: "ok asked" }]);
      await AgentChat.send(id, asked, { ask: true });
      await AgentChat.done(id);
      Assert.ok(toolsOf(asked)[0].includes("vimma_api_record"), "ctrl+Enter is offered it");
      for (const t of API_TOOLS) Assert.ok(!toolsOf(asked)[0].includes(t), `${t} is not`);
      // The user's own seen list tells the tool list of a task without the grant nothing (M94,
      // RA8); a task sent with Enter is offered the API tools for it (behaviour 45,
      // browser_vimma_api_record_chat.js).
      seedShopSeen("shop");
      const mine = script([{ reply: "ok mine" }]);
      await AgentChat.send(id, mine, { ask: true });
      await AgentChat.done(id);
      for (const t of API_TOOLS) Assert.ok(!toolsOf(mine)[0].includes(t), `the user's: no ${t}`);
      // MCP off: no start could pass, so no record tool.
      for (const [pref, what] of [["vimma.mcp.enabled", "MCP"]]) {
        await SpecialPowers.pushPrefEnv({ set: [[pref, false]] });
        try {
          await until(() => !ApiRecorder.enabled, `${what} is off`);
          const off = script([{ reply: `ok ${what} off` }]);
          await AgentChat.send(id, off);
          await AgentChat.done(id);
          Assert.ok(!toolsOf(off)[0].includes("vimma_api_record"), `not while ${what} is off`);
        } finally {
          await SpecialPowers.popPrefEnv();
        }
      }
    } finally {
      await tidyChat();
    }
  });
  await withShopRecording('[mcp]\napi_propose = "off"\n', async () => {
    scriptedAgent();
    try {
      const { id } = AgentChat.create({ provider: PROVIDER });
      const off = script([{ reply: "ok" }]);
      await AgentChat.send(id, off);
      await AgentChat.done(id);
      Assert.ok(!toolsOf(off)[0].includes("vimma_api_record"), "not while proposals are off");
    } finally {
      await tidyChat();
    }
  });
});
