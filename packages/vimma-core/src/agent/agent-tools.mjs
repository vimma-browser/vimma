/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's tools (docs/specs/builtin-agent.md B2, B6, B7): the MCP agent tools,
// unchanged, from the generated agent-tools-data.mjs.

import { AGENT_INSTRUCTIONS, AGENT_TOOL_LIST } from "./agent-tools-data.mjs";

export { AGENT_INSTRUCTIONS, AGENT_TOOL_LIST };

/** @typedef {import("./agent-providers.mjs").ToolDef} AgentToolDef */

/** The tools that reach a service's API (docs/specs/agent-apis.md decision 11). */
const API_TOOLS = Object.freeze(["vimma_api_find", "vimma_api_call", "vimma_api_propose"]);

/**
 * The tools offered to a model. A model without vision gets no `vimma_screenshot`, which it
 * could not use and whose definition costs tokens on every request (B7). The API tools are
 * offered only while apis.toml holds a service (docs/specs/agent-apis.md decision 11), for the
 * same reason: the built-in agent reads the configuration, where `vimma-ctl mcp` cannot.
 * @param {{ vision: boolean, apis?: boolean }} opts  apis: a service is in force (default false)
 * @returns {AgentToolDef[]}
 */
export function agentTools({ vision, apis = false }) {
  return AGENT_TOOL_LIST.filter(
    (t) => (vision || t.name !== "vimma_screenshot") && (apis || !API_TOOLS.includes(t.name)),
  ).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}
