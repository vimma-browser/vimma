/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-tools-core.md behaviours 1, 2, 6 and 7, decisions 11 and 17. With the pref
// vimma.feature.agent_tools_core on, a conversation whose provider sets `tools = "core"` sends
// the model the core tools and instructions; `[agent] tools` applies to a provider without its
// own; unset, and with the pref off, the model gets the full list as before. The model is the
// scripted server of head_vimma_agent_model.js, whose request log holds what was sent. A core
// task whose click changes nothing, or whose list holds a widget that takes keys, gets
// vimma_hover and vimma_press from its next request on; a call to one before that is refused and
// the tool added.

"use strict";

/* global requests, held, PROVIDER, script, openStep -- from head_vimma_agent_model.js */
/* global runCommandLine, waitUntil -- head.js */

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
const { AGENT_CORE_INSTRUCTIONS, AGENT_INSTRUCTIONS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-tools.mjs",
);

const PREF = "vimma.feature.agent_tools_core";
const CORE = [
  "vimma_tabs",
  "vimma_read_page",
  "vimma_open",
  "vimma_close_tab",
  "vimma_keys",
  "vimma_show",
  "vimma_elements",
  "vimma_activate",
  "vimma_fill",
  "vimma_wait",
  "vimma_save",
];

/** A request body as the OpenAI-compatible provider sends it. */
type Sent = {
  messages: { role: string; content?: unknown }[];
  tools: { function: { name: string } }[];
};

/**
 * Sends one task in a fresh conversation with `[agent]` set as `agent` says, and returns the
 * model's first request for it.
 */
async function firstRequest(agent: {
  tools?: "core" | "full";
  provider?: "core" | "full";
}): Promise<Sent> {
  const saved = McpHost.agentConfig;
  McpHost.configureAgent({
    ...AGENT_DEFAULTS,
    default: "scripted",
    localOnly: false,
    keepDays: null,
    keepResults: null,
    tools: agent.tools ?? null,
    providers: [{ ...PROVIDER, ...(agent.provider ? { tools: agent.provider } : {}) }],
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const state = VimmaHost._state(window) as HostState;
  const before = requests.length;
  try {
    await runCommandLine("agent");
    const input = () => document.getElementById("vimma-agent-chat-input");
    await waitUntil(() => document.activeElement === input(), "the chat window has focus");
    EventUtils.sendString(script([{ reply: "done" }]));
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => requests.slice(before).some((r) => r.body), "the model got the task");
    return requests.slice(before).find((r) => r.body)!.body as unknown as Sent;
  } finally {
    state.agentChat.close();
    AgentChat.stopAll();
    for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
    for (const c of AgentChat.list()) AgentChat.delete(c.id);
    AgentGate.revoke();
    McpHost.configureAgent(saved);
    BrowserTestUtils.removeTab(tab);
  }
}

const names = (body: Sent) => body.tools.map((t) => t.function.name);
const system = (body: Sent) => body.messages.find((m) => m.role === "system")?.content;

add_task(async function a_provider_with_tools_core_sends_the_core_list() {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, true]] });
  const body = await firstRequest({ provider: "core" });
  Assert.deepEqual(names(body), CORE, "the core tools and vimma_save");
  Assert.equal(system(body), AGENT_CORE_INSTRUCTIONS, "the core instructions");
  await SpecialPowers.popPrefEnv();
});

add_task(async function agent_tools_applies_and_a_provider_s_own_wins() {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, true]] });
  Assert.deepEqual(names(await firstRequest({ tools: "core" })), CORE, "[agent] tools = core");
  const full = await firstRequest({ tools: "core", provider: "full" });
  Assert.ok(names(full).includes("vimma_hover"), "the provider's full wins");
  Assert.equal(system(full), AGENT_INSTRUCTIONS, "with the full instructions");
  const unset = await firstRequest({});
  Assert.ok(names(unset).includes("vimma_press"), "unset: full until the bench sets a default");
  await SpecialPowers.popPrefEnv();
});

add_task(async function with_the_pref_off_tools_is_not_read() {
  const body = await firstRequest({ tools: "core", provider: "core" });
  Assert.ok(names(body).includes("vimma_console"), "the full list");
  Assert.equal(system(body), AGENT_INSTRUCTIONS, "the full instructions");
});

/**
 * The chat window's header lines that `:agent` opens on, with `[agent]` set as `agent` says,
 * before any task and while one runs.
 */
async function headers(agent: { tools?: "core" | "full"; provider?: "core" | "full" }) {
  const saved = McpHost.agentConfig;
  McpHost.configureAgent({
    ...AGENT_DEFAULTS,
    default: "scripted",
    localOnly: false,
    keepDays: null,
    keepResults: null,
    tools: agent.tools ?? null,
    providers: [{ ...PROVIDER, ...(agent.provider ? { tools: agent.provider } : {}) }],
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const state = VimmaHost._state(window) as HostState;
  const lines = () =>
    [...document.querySelectorAll(".vimma-agent-chat-head")].map((l) => l.textContent);
  try {
    await runCommandLine("agent");
    const input = () => document.getElementById("vimma-agent-chat-input");
    await waitUntil(() => document.activeElement === input(), "the chat window has focus");
    await waitUntil(() => lines()[1]?.startsWith("works in:"), "the header is drawn");
    const before = lines()[1];
    EventUtils.sendString(script([{ hold: true, reply: "done" }]));
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => held.size > 0, "the task runs");
    await waitUntil(() => /steps$/.test(lines()[1] ?? ""), "the header shows the steps");
    return { before, running: lines()[1] };
  } finally {
    state.agentChat.close();
    for (const release of held.values()) release();
    held.clear();
    AgentChat.stopAll();
    for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
    for (const c of AgentChat.list()) AgentChat.delete(c.id);
    AgentGate.revoke();
    McpHost.configureAgent(saved);
    BrowserTestUtils.removeTab(tab);
  }
}

// Behaviour 10: the header names a profile that is not the provider's default, `full` for
// every provider until delivery 3.
add_task(async function the_header_names_a_profile_that_is_not_the_default() {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, true]] });
  const core = await headers({ tools: "core" });
  Assert.stringContains(core.before ?? "", "tool profile: core", `before a task: ${core.before}`);
  Assert.stringContains(core.running ?? "", "tool profile: core", `while it runs: ${core.running}`);
  const own = await headers({ tools: "full", provider: "core" });
  Assert.stringContains(own.before ?? "", "tool profile: core", "the provider's own wins");
  const full = await headers({ tools: "full" });
  Assert.ok(!full.before?.includes("tool profile"), `the default is left unsaid: ${full.before}`);
  await SpecialPowers.popPrefEnv();
  const off = await headers({ tools: "core" });
  Assert.ok(!off.before?.includes("tool profile"), `pref off: ${off.before}`);
});

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);

/** The bodies of the requests a task of `steps` sent, under a `tools = "core"` provider. */
async function coreTask(steps: ScriptStep[]): Promise<Sent[]> {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, true]] });
  const before = requests.length;
  const c = AgentChat.create({ provider: { ...PROVIDER, tools: "core" } });
  try {
    await AgentChat.send(c.id, script([...steps, { reply: "done" }]));
    const result = await AgentChat.done(c.id);
    Assert.equal(result.outcome, "done", `the task ended: ${result.error}`);
    return requests
      .slice(before)
      .filter((r) => r.body)
      .map((r) => r.body as unknown as Sent);
  } finally {
    AgentChat.stopAll();
    for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
    for (const conv of AgentChat.list()) AgentChat.delete(conv.id);
    AgentGate.revoke();
    for (const release of held.values()) release();
    held.clear();
    await SpecialPowers.popPrefEnv();
  }
}

/** The text of the tool results a request carried after the model's last turn. */
const lastResults = (body: Sent) => {
  const at = body.messages.findLastIndex((m) => m.role === "assistant");
  return body.messages.slice(at + 1).map((m) => String(m.content));
};

add_task(async function a_click_that_changed_nothing_adds_hover_and_press() {
  const bodies = await coreTask([
    openStep(`${DIR}file_vimma_agent_match.html`),
    {
      call: "vimma_activate",
      args: { tab: "$tab", match: { query: "subscribe", kind: "button" } },
    },
  ]);
  Assert.equal(bodies.length, 3, "the open, the click and the reply");
  Assert.ok(!names(bodies[1]!).includes("vimma_hover"), "not offered after the open");
  Assert.ok(names(bodies[2]!).includes("vimma_hover"), "offered after the click");
  Assert.ok(names(bodies[2]!).includes("vimma_press"), "with vimma_press");
  Assert.ok(!names(bodies[2]!).includes("vimma_console"), "a public page adds no console");
  const [result] = lastResults(bodies[2]!);
  Assert.ok(
    result?.includes("nothing on the page changed within 2 seconds of the click"),
    `the click changed nothing: ${result}`,
  );
  Assert.ok(
    result?.endsWith("(Vimma added vimma_hover and vimma_press to your tools for this task.)"),
    "the result names the tools added",
  );
});

add_task(async function a_listed_widget_that_takes_keys_adds_hover_and_press() {
  const bodies = await coreTask([
    openStep(`${DIR}file_vimma_agent_parity2_widgets.html`),
    // A list of a page still loading may be empty: the open answers before its load ends.
    { call: "vimma_wait", args: { tab: "$tab", text: "Pear" } },
    { call: "vimma_elements", args: { tab: "$tab" } },
  ]);
  Assert.ok(!names(bodies[2]!).includes("vimma_press"), "not offered after the open and wait");
  Assert.ok(names(bodies[3]!).includes("vimma_press"), "offered after the list");
  const [list] = lastResults(bodies[3]!);
  Assert.stringContains(list ?? "", '"kind":"widget","role":"listbox"', "the list holds a widget");
  Assert.ok(
    list?.endsWith("(Vimma added vimma_hover and vimma_press to your tools for this task.)"),
    "the list names the tools added",
  );
});

add_task(async function a_call_to_a_tool_not_offered_is_refused_and_then_offered() {
  const bodies = await coreTask([
    openStep(`${DIR}file_vimma_agent_match.html`),
    { call: "vimma_press", args: { tab: "$tab", label: "a", key: "Escape" } },
  ]);
  const [refusal] = lastResults(bodies[2]!);
  Assert.stringContains(
    refusal ?? "",
    "Vimma could not do it: vimma_press is not offered in the core tool profile " +
      '(tools = "core" in config.toml; tools = "full" offers every tool): call vimma_press ' +
      "again, since Vimma has added it for this task.",
    "the one refusal form, naming the setting",
  );
  Assert.ok(names(bodies[2]!).includes("vimma_press"), "offered from the next request");
});
