/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's tools (docs/specs/builtin-agent.md B2, B6, B7): the MCP agent tools,
// unchanged, from the generated agent-tools-data.ts, and `vimma_save`, which only Vimma's own
// agent has (docs/specs/agent-export.md decision 13): a model behind a provider's API has no disk,
// where an MCP client's program writes files with its own tools.

import { AGENT_INSTRUCTIONS, AGENT_TOOL_LIST } from "./agent-tools-data.ts";
import { PLAN_TOOL } from "./agent-plan.ts";
import type { ToolDef as AgentToolDef } from "./agent-providers.ts";

export { AGENT_INSTRUCTIONS, AGENT_TOOL_LIST };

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
 * The tools offered to a model. A model without vision gets no `vimma_screenshot`, which it
 * could not use and whose definition costs tokens on every request (B7). The API tools are
 * offered only while a service is in force or a recording waits to be proposed
 * (docs/specs/agent-apis.md decision 11, recorded-apis behaviour 45), for the same reason: the
 * built-in agent reads the configuration, where `vimma-ctl mcp` cannot.
 * `vimma_api_record` is offered only with `record`, while a start could pass
 * (docs/specs/recorded-apis.md behaviour 54, decision 35).
 * `apis`: the caller decided they are offered; `record`: a recording may be asked for (both
 * default false).
 */
export function agentTools({
  vision,
  apis = false,
  record = false,
}: {
  vision: boolean;
  apis?: boolean;
  record?: boolean;
}): AgentToolDef[] {
  return [
    ...AGENT_TOOL_LIST.filter(
      (t) =>
        (vision || t.name !== "vimma_screenshot") &&
        (apis || !API_TOOLS.includes(t.name)) &&
        (record || t.name !== RECORD_TOOL) &&
        t.name !== BATCH_TOOL &&
        t.name !== PLAN_TOOL,
    ),
    SAVE_TOOL_DEF,
  ].map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}
