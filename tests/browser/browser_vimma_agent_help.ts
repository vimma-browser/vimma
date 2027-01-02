/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-help.md, delivery 3: behaviours 11, 12 and 22 to 24, decisions 9, 12 and
// 21; docs/security/12-agents-mcp.md M139 and 12-agents-mcp-built-in-agent.md M140. With
// vimma.feature.agent_help on and `[agent] help = true`, a conversation of Vimma's own agent is
// offered vimma_help from the user's first message that names Vimma, never before; a call asks
// nothing, makes no grant and leaves the next call asked; the transcript names the section read
// and lists it under the reply. An MCP agent's agent-help runs the same way, is refused with the
// setting off, limited to 30 calls a minute and listed in :mcp log. The model is the scripted
// server of head_vimma_agent_model.js.

"use strict";

/* global connectAgent -- from head_vimma_control.js */
/* global requests, PROVIDER, script -- from head_vimma_agent_model.js */
/* global waitUntil -- head.js */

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
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { HELP_HEAD } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/guide-help.mjs",
);
const { openGuideSection } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/guide-ops.mjs",
);

const FLAG = "vimma.feature.agent_help";

/** A request body as the OpenAI-compatible provider sends it. */
type Sent = {
  messages: { role: string; content?: unknown }[];
  tools: { function: { name: string } }[];
};
type HelpResult = { text: string; section: { number: number; title: string; url: string } };
type Reply = { ok?: boolean; result?: HelpResult; error?: { code: string; message: string } };

/** `[agent]` with the scripted provider, and `help` as given. */
function configureAgent(help: boolean) {
  McpHost.configureAgent({
    ...AGENT_DEFAULTS,
    default: "scripted",
    localOnly: false,
    keepDays: null,
    keepResults: null,
    tools: null,
    help,
    providers: [PROVIDER],
  });
}

const saved = McpHost.agentConfig;
add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  configureAgent(true);
  registerCleanupFunction(async () => {
    McpHost.configureAgent(saved);
    AgentGate.revoke();
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

const names = (body: Sent) => body.tools.map((t) => t.function.name);

/** The bodies of the requests sent since `before`. */
const sentSince = (before: number) =>
  requests
    .slice(before)
    .filter((r) => r.body)
    .map((r) => r.body as unknown as Sent);

/** The text of the tool results a request carried after the model's last turn. */
const lastResults = (body: Sent) => {
  const at = body.messages.findLastIndex((m) => m.role === "assistant");
  return body.messages.slice(at + 1).map((m) => String(m.content));
};

/** Sends `text` in conversation `id` and waits for its task to end. */
async function run(id: number, text: string, { ask = false } = {}) {
  const started = await AgentChat.send(id, text, { ask });
  Assert.ok("started" in started, `the task started: ${JSON.stringify(started)}`);
  const result = await AgentChat.done(id);
  Assert.equal(result.outcome, "done", `the task ended: ${result.error}`);
}

function cleanConversations() {
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  AgentGate.revoke();
}

const HELP_STEP = { call: "vimma_help", args: { about: "rename a workspace" } };

/** The user turn of `body`'s last user message, as sent. */
const userTurn = (body: Sent) =>
  String(body.messages.findLast((m) => m.role === "user")?.content ?? "");

// docs/specs/agent-help.md behaviour 30, security.md M140 (Since changed: the maintainer's try of
// delivery 3): a question that names Vimma is looked up by Vimma before the first request, and
// answered in one step with no tool call and no question.
add_task(async function a_vimma_question_is_answered_in_one_step_from_the_guide() {
  const c = AgentChat.create({ provider: PROVIDER });
  const asked: unknown[] = [];
  const heard = (e?: { kind?: string }) => {
    if (e?.kind === "asked") asked.push(e);
  };
  AgentGate.addListener(heard);
  try {
    const before = requests.length;
    await run(c.id, script([{ reply: "Vimma hides it by default; ctrl+b u shows it." }]), {
      ask: true,
    });
    const bodies = sentSince(before);
    Assert.equal(bodies.length, 1, "one request");
    const turn = userTurn(bodies[0]!);
    const nonce = /<<<vimma-guide ([0-9a-f]{32})>>>/.exec(turn)?.[1];
    Assert.ok(nonce, `the first turn holds the guide's block: ${turn.slice(0, 200)}`);
    Assert.ok(turn.startsWith("Vimma's guide for the question below."), "before the message");
    Assert.ok(turn.includes(`<<<vimma-guide ${nonce}>>>\n${HELP_HEAD}`), "the guide's answer");
    Assert.ok(turn.includes(`<<<end-vimma-guide ${nonce}>>>`), "closed");
    Assert.ok(/\nThe user's message:\n\nSCRIPT:/.test(turn), "then the message as typed");
    Assert.deepEqual(asked, [], "nothing was asked");
    const entries = AgentChat.transcript(c.id).entries;
    const step = entries.find((e) => e.kind === "step" && e.text.startsWith("guide: "));
    Assert.ok(step, "a step line names the section");
    const reply = entries.find((e) => e.kind === "agent");
    Assert.equal(`guide: ${reply?.sources?.[0]?.title}`, step?.text, "the reply lists it");
    Assert.ok(
      !entries.some((e) => e.kind === "user" && e.text.includes("<<<vimma-guide")),
      "the transcript shows the message as typed",
    );
    Assert.ok(!AgentGate.log.some((r) => r.tool === "vimma_help"), "no call of the tool");
    // The conversation keeps the message as typed: the next request is not given the brief.
    const next = requests.length;
    await run(c.id, script([{ reply: "ok" }]));
    for (const body of sentSince(next)) {
      Assert.ok(!JSON.stringify(body).includes("<<<vimma-guide"), "no brief in a later request");
    }
  } finally {
    AgentGate.removeListener(heard);
    cleanConversations();
  }
});

add_task(async function no_request_holds_the_tool_before_the_user_names_vimma() {
  const c = AgentChat.create({ provider: PROVIDER });
  try {
    let before = requests.length;
    // A task that does not name Vimma: no request of it holds anything of the feature.
    await run(c.id, script([{ reply: "done" }]));
    for (const body of sentSince(before)) {
      Assert.ok(!names(body).includes("vimma_help"), "no vimma_help before the name");
      Assert.ok(!JSON.stringify(body).includes(HELP_HEAD), "nor any of its text");
    }
    // The user's message names it (the script's own tool name holds the word): from that
    // message's first request the tool is offered, last, and stays for the conversation.
    before = requests.length;
    await run(c.id, script([HELP_STEP, { reply: "Press ctrl+b shift+w." }]));
    const bodies = sentSince(before);
    Assert.equal(bodies.length, 2, "the call and the reply");
    for (const body of bodies) Assert.equal(names(body).at(-1), "vimma_help", "offered last");
    before = requests.length;
    await run(c.id, script([{ reply: "a follow-up that does not name it" }]));
    Assert.ok(
      sentSince(before).every((b) => names(b).includes("vimma_help")),
      "the tool stays for the conversation",
    );
    // Turned off during the conversation, the next request holds
    // nothing of the feature (behaviour 11).
    configureAgent(false);
    before = requests.length;
    await run(c.id, script([{ reply: "after the setting went off" }]));
    for (const body of sentSince(before)) {
      Assert.ok(!names(body).includes("vimma_help"), "no tool once the setting is off");
    }
    configureAgent(true);
  } finally {
    cleanConversations();
  }
});

add_task(async function a_help_call_in_a_task_that_asks_every_step_asks_nothing() {
  const c = AgentChat.create({ provider: PROVIDER });
  const asked: unknown[] = [];
  const heard = (e?: { kind?: string }) => {
    if (e?.kind === "asked") asked.push(e);
  };
  AgentGate.addListener(heard);
  try {
    const before = requests.length;
    // ctrl+Enter: every other step of this task is asked (builtin-agent decision 18).
    await run(c.id, script([HELP_STEP, { reply: "Press ctrl+b shift+w." }]), { ask: true });
    Assert.deepEqual(asked, [], "nothing was asked");
    Assert.equal(AgentGate.grants().length, 0, "and no grant was made");
    const bodies = sentSince(before);
    const [result] = lastResults(bodies[1]!);
    Assert.ok(result?.startsWith(HELP_HEAD), `the result is the guide's: ${result?.slice(0, 80)}`);
    Assert.ok(result?.includes("rename_workspace"), "with the key rows of this profile");
    // behaviour 24: the step names the section, and the reply lists it.
    const entries = AgentChat.transcript(c.id).entries;
    const step = entries.find((e) => e.kind === "step" && e.text.startsWith("guide: "));
    Assert.ok(step, `a step line names the section: ${JSON.stringify(entries)}`);
    const reply = entries.find((e) => e.kind === "agent");
    Assert.equal(reply?.sources?.length, 1, "the reply lists the section it read");
    Assert.equal(`guide: ${reply?.sources?.[0]?.title}`, step?.text, "the same section");
    Assert.ok(reply?.sources?.[0]?.url.startsWith("about:vimma-guide#"), "at its page address");
  } finally {
    AgentGate.removeListener(heard);
    cleanConversations();
  }
});

add_task(async function the_section_opens_in_the_users_workspace() {
  const c = AgentChat.create({ provider: PROVIDER });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  try {
    await run(c.id, script([HELP_STEP, { reply: "done" }]));
    const reply = AgentChat.transcript(c.id).entries.find((e) => e.kind === "agent");
    const url = reply?.sources?.[0]?.url as string;
    const state = VimmaHost._state(window) as HostState;
    Assert.equal(openGuideSection(state, url), null, "it opens");
    await waitUntil(
      () => gBrowser.selectedBrowser.currentURI.spec === url,
      "the page shows the section",
    );
    BrowserTestUtils.removeTab(gBrowser.selectedTab);
    Assert.equal(
      openGuideSection(state, "about:config#x"),
      "not a section of the guide",
      "no other address",
    );
  } finally {
    BrowserTestUtils.removeTab(tab);
    cleanConversations();
  }
});

add_task(async function with_the_setting_or_the_flag_off_no_tool_is_offered() {
  for (const [flag, help] of [
    [true, false],
    [false, true],
  ] as const) {
    await SpecialPowers.pushPrefEnv({ set: [[FLAG, flag]] });
    configureAgent(help);
    const c = AgentChat.create({ provider: PROVIDER });
    try {
      const before = requests.length;
      await run(c.id, script([{ reply: "Vimma says hello" }]));
      for (const body of sentSince(before)) {
        Assert.ok(!names(body).includes("vimma_help"), `flag ${flag}, help ${help}: no tool`);
        Assert.ok(!JSON.stringify(body).includes(HELP_HEAD), "and no brief");
      }
    } finally {
      cleanConversations();
      configureAgent(true);
      await SpecialPowers.popPrefEnv();
    }
  }
});

add_task(async function a_help_call_without_a_grant_asks_nothing_and_makes_no_grant() {
  const track: Client[] = [];
  try {
    const agent = await connectAgent("help-test", { mcpOn: true, track });
    const before = AgentGate.log.length;
    const reply = (await agent.call("agent-help", { about: "rename a workspace" })) as Reply;
    Assert.ok(reply.ok, `it ran: ${JSON.stringify(reply.error)}`);
    Assert.ok(reply.result?.text.startsWith(HELP_HEAD), "the build's guide");
    Assert.ok(reply.result?.section.url.startsWith("about:vimma-guide#"), "and its section");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(AgentGate.grants().length, 0, "no grant was made");
    // a_help_call_needs_no_agent_tab: the agent has opened none, and names none.
    // the_log_names_the_words_and_that_no_grant_was_used
    Assert.equal(AgentGate.log.length, before + 1, "one row");
    const row = AgentGate.log[0]!;
    Assert.equal(row.tool, "vimma_help");
    Assert.equal(row.detail, "rename a workspace", "its words");
    Assert.equal(row.outcome, "unasked", "run without a grant");
    // the_call_after_a_help_call_is_still_asked
    const id = agent.request("agent-tabs", {});
    await waitUntil(() => AgentGate.waiting.length === 1, "the next call is asked");
    AgentGate.answer(AgentGate.waiting[0]!.id, { kind: "deny" });
    const tabs = (await agent.response(id)) as unknown as Reply;
    Assert.equal(tabs.error?.code, "denied", "and denied");
  } finally {
    for (const c of track) c.close();
    AgentGate.revoke();
  }
});

add_task(async function a_help_call_with_the_setting_off_is_refused_and_names_it() {
  const track: Client[] = [];
  configureAgent(false);
  try {
    const agent = await connectAgent("help-off", { mcpOn: true, track });
    const reply = (await agent.call("agent-help", { about: "tabs" })) as Reply;
    Assert.equal(reply.error?.code, "failed", "refused");
    Assert.ok(
      reply.error?.message.includes("help = true under [agent] in config.toml"),
      `it names the setting: ${reply.error?.message}`,
    );
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  } finally {
    configureAgent(true);
    for (const c of track) c.close();
  }
});

add_task(async function the_thirty_first_call_in_a_minute_is_refused() {
  const track: Client[] = [];
  try {
    const agent = await connectAgent("help-rate", { mcpOn: true, track });
    for (let i = 0; i < 30; i++) {
      const reply = (await agent.call("agent-help", { section: 1 + i })) as Reply;
      Assert.ok(reply.ok, `call ${i + 1} ran`);
    }
    const over = (await agent.call("agent-help", { section: 1 })) as Reply;
    Assert.equal(over.error?.code, "denied", "the 31st is refused");
    Assert.ok(over.error?.message.includes("vimma_help calls"), over.error?.message);
    Assert.equal(AgentGate.log[0]?.outcome, "busy", "and logged so");
  } finally {
    for (const c of track) c.close();
  }
});
