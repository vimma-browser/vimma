/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's tools (docs/specs/builtin-agent.md B2, B6, B7): the MCP agent tools,
// unchanged, from the generated agent-tools-data.ts, and `vimma_save`, which only Vimma's own
// agent has (docs/specs/agent-export.md decision 13): a model behind a provider's API has no disk,
// where an MCP client's program writes files with its own tools.

import {
  AGENT_CORE_API_INSTRUCTIONS,
  AGENT_CORE_INSTRUCTIONS,
  AGENT_CORE_TOOL_LIST,
  AGENT_INSTRUCTIONS,
  AGENT_TOOL_LIST,
} from "./agent-tools-data.ts";
import { PLAN_TOOL } from "./agent-plan.ts";
import { CORE_LEFT_OUT } from "./agent-tools-offer.ts";
import type { ToolDef as AgentToolDef } from "./agent-providers.ts";

export {
  AGENT_CORE_API_INSTRUCTIONS,
  AGENT_CORE_INSTRUCTIONS,
  AGENT_CORE_TOOL_LIST,
  AGENT_INSTRUCTIONS,
  AGENT_TOOL_LIST,
};

/**
 * Which texts a model is offered (docs/specs/agent-tools-core.md): `full`, every tool with the
 * long descriptions; `core`, the tools most tasks use with short ones. Never what a call may do
 * (decision 7).
 */
export type ToolsProfile = "core" | "full";

/** The tools that reach a service's API (docs/specs/agent-apis.md decision 11). */
const API_TOOLS = Object.freeze(["vimma_api_find", "vimma_api_call", "vimma_api_propose"]);
/**
 * The tool that asks the user for a recording (docs/specs/recorded-apis.md behaviour 54): offered
 * to a conversation only while a start could pass.
 */
const RECORD_TOOL = "vimma_api_record";
/**
 * `vimma_batch` (docs/specs/agent-browser-parity.md P10): vimma-ctl's alone, since this agent's
 * loop already runs one turn's tool calls one after another, each through the gate.
 */
const BATCH_TOOL = "vimma_batch";
/**
 * The tools that `core` offers under their own conditions and in their `full` texts
 * (agent-tools-core behaviour 2): few local setups meet those conditions (vision, a service in
 * force), and the API tools' texts carry M86 and M94.
 */
const CORE_EXTRAS = Object.freeze(["vimma_screenshot", ...API_TOOLS, "vimma_api_record"]);
/*
 * `vimma_plan` (docs/specs/agent-browser-parity.md P23) is an MCP agent's: a conversation's task
 * and sites are the user's own messages (agent-task-sites T2), and its `Enter` is its grant.
 */
/** `vimma_save` (docs/specs/agent-export.md behaviours 6 to 11). */
export const SAVE_TOOL_DEF = Object.freeze({
  name: "vimma_save",
  description:
    "Save one file for the user, when they ask for one: it is written to Vimma's agent " +
    "download folder (vimma-agent in their downloads folder unless they set another), never " +
    "opened. A task the user sent with Enter saves it without a question; otherwise the user is " +
    "asked, with y or n, and may say no. A name in use gets (1), (2) and so on; " +
    "the result names the file written. Vimma writes .csv and .tsv from rows and .json from a " +
    "value itself; a .csv or .tsv cell that starts with =, +, - or @ gets a ' before it, so a " +
    "spreadsheet does not run it as a formula.",
  inputSchema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        maxLength: 100,
        description:
          "The file's name, no folder: ending in .csv, .tsv, .json, .yaml, .xml, .md or .txt, " +
          "not starting with a dot.",
      },
      content: {
        description:
          "For .csv and .tsv, an array of rows: each an array of strings, numbers, booleans or " +
          "nulls, or each an object of them, whose first object's keys are the header. For " +
          ".json, any JSON value. For .yaml, .xml, .md and .txt, the text as a string.",
      },
    },
    required: ["name", "content"],
    additionalProperties: false,
  },
});

/**
 * `vimma_save` in the `core` profile (agent-tools-core behaviour 2): the same tool, its
 * description cut to what a model needs before a call, since a call that breaks a rule gets a
 * refusal that names its next step.
 */
const SAVE_TOOL_CORE_DEF = Object.freeze({
  name: "vimma_save",
  description:
    "Save one file the user asked for in Vimma's agent download folder; the user is asked " +
    "every time. Rows become .csv or .tsv, a value .json, text .yaml, .xml, .md or .txt.",
  inputSchema: {
    ...SAVE_TOOL_DEF.inputSchema,
    properties: {
      name: { ...SAVE_TOOL_DEF.inputSchema.properties.name, description: "The file's name." },
      content: { description: "The rows, the JSON value or the text." },
    },
  },
});

/**
 * The profile a provider's tasks use when neither it nor `[agent] tools` names one
 * (agent-tools-core behaviour 1): `full` for every provider until the bench's results turn on
 * `core` for a model provider on this machine (decision 3, delivery 3), which gives this the
 * provider to judge. An agent CLI keeps `full` even then (behaviour 9, decision 24).
 */
export function defaultToolsProfile(): ToolsProfile {
  return "full";
}

/**
 * The profile the chat header names (agent-tools-core behaviour 10): `profile` when it is not the
 * provider's default, else null, since the default goes without saying.
 */
export function shownToolsProfile(profile: ToolsProfile): ToolsProfile | null {
  return profile === defaultToolsProfile() ? null : profile;
}

/**
 * The profile a provider's tasks use (agent-tools-core behaviour 1, decision 17): the
 * provider's own `tools`, else `[agent] tools`, else its default. An agent CLI's table takes no
 * `tools`, so a CLI gets `core` only from `[agent] tools` (behaviour 9).
 */
export function toolsProfileFor(
  provider: { endpoint: string; tools?: ToolsProfile },
  configured: ToolsProfile | null | undefined,
): ToolsProfile {
  return provider.tools ?? configured ?? defaultToolsProfile();
}

/**
 * The system text for `profile`: the `core` instructions, with the API sentences while the API
 * tools are offered, since in `core` those tools keep their `full` texts and the sentences
 * carry M86, M87 and M94 (docs/security/12-agents-mcp.md).
 */
export function agentInstructions(profile: ToolsProfile, { apis }: { apis: boolean }) {
  if (profile === "full") return AGENT_INSTRUCTIONS;
  return apis
    ? `${AGENT_CORE_INSTRUCTIONS} ${AGENT_CORE_API_INSTRUCTIONS}`
    : AGENT_CORE_INSTRUCTIONS;
}

/**
 * The tools offered to a model. A model without vision gets no `vimma_screenshot`, which it
 * could not use and whose definition costs tokens on every request (B7). The API tools are
 * offered only while a service is in force or a recording waits to be proposed
 * (docs/specs/agent-apis.md decision 11, recorded-apis behaviour 45), for the same reason: the
 * built-in agent reads the configuration, where `vimma-ctl mcp` cannot.
 * `vimma_api_record` is offered only with `record`, while a start could pass
 * (docs/specs/recorded-apis.md behaviour 54, decision 35).
 * `apis`: the caller decided they are offered; `record`: a recording may be asked for (both
 * default false). `profile` `core` offers the core list's tools in their short texts, and
 * `vimma_screenshot` and the API tools under the same conditions in their `full` texts
 * (agent-tools-core behaviour 2). `added`: the tools `core` left out that the task has met the
 * condition of (agent-tools-offer.ts, behaviour 6), offered in their `full` texts, since `core`
 * has none for them; ignored under `full`, which offers them all.
 */
export function agentTools({
  vision,
  apis = false,
  record = false,
  profile = "full",
  added = [],
}: {
  vision: boolean;
  apis?: boolean;
  record?: boolean;
  profile?: ToolsProfile;
  added?: readonly string[];
}): AgentToolDef[] {
  const core = profile === "core";
  const joined = added.filter((n) => CORE_LEFT_OUT.includes(n));
  const shown = (name: string) =>
    !core || CORE_EXTRAS.includes(name) || joined.includes(name)
      ? AGENT_TOOL_LIST.find((t) => t.name === name)
      : AGENT_CORE_TOOL_LIST.find((t) => t.name === name);
  const names = core
    ? [...AGENT_CORE_TOOL_LIST.map((t) => t.name), ...CORE_EXTRAS, ...new Set(joined)]
    : AGENT_TOOL_LIST.map((t) => t.name);
  const order = AGENT_TOOL_LIST.map((t) => t.name);
  return [
    ...names
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map((name) => shown(name)!)
      .filter(
        (t) =>
          (vision || t.name !== "vimma_screenshot") &&
          (apis || !API_TOOLS.includes(t.name)) &&
          (record || t.name !== RECORD_TOOL) &&
          t.name !== BATCH_TOOL &&
          t.name !== PLAN_TOOL,
      ),
    core ? SAVE_TOOL_CORE_DEF : SAVE_TOOL_DEF,
  ].map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}
