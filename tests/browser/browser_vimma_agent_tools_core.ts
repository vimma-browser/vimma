/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-tools-core.md behaviours 1 and 2, decisions 11 and 17. With the pref
// vimma.feature.agent_tools_core on, a conversation whose provider sets `tools = "core"` sends
// the model the core tools and instructions; `[agent] tools` applies to a provider without its
// own; unset, and with the pref off, the model gets the full list as before. The model is the
// scripted server of head_vimma_agent_model.js, whose request log holds what was sent.

"use strict";

/* global requests, PROVIDER, script -- from head_vimma_agent_model.js */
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
