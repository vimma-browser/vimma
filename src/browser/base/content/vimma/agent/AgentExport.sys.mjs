/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The user's export of a conversation or a reply (docs/specs/agent-export.md, behaviours 1 to
// 5): core agent-export.mjs makes the Markdown and the name; services/SavedFile.sys.mjs writes
// the file to Firefox's download folder and lists it as a finished download of the user's,
// without the agent mark (decision 1). Only the user's key or command reaches this; no agent
// command does (docs/security/12-agents-mcp-built-in-agent.md M78).

import { exportPlan, savedNotice } from "../core/agent-export.mjs";
import { saveToDownloads } from "../services/SavedFile.sys.mjs";

/** @import { ExportSource } from "../core/agent-export.mjs" */

/**
 * `e`, `E`, `:agent export [reply]`: writes the conversation, or task `task`'s reply, and
 * lists the file in the downloads list. Nothing is asked and nothing reaches the gate or the
 * model (behaviour 5).
 * @param {ExportSource} source @param {number | undefined} task  the task whose reply, for `e`
 * @returns {Promise<{ text: string, error?: true }>} the notice
 */
export async function exportConversation(source, task) {
  const plan = exportPlan(source, { now: Date.now(), ...(task === undefined ? {} : { task }) });
  if ("refused" in plan) return { text: plan.refused };
  try {
    const { file, dir, listed } = await saveToDownloads(plan.name, plan.text, "text/markdown");
    if (!listed) {
      return {
        text: `${savedNotice(file, dir)} · it could not be listed in the downloads`,
        error: true,
      };
    }
    return { text: savedNotice(file, dir) };
  } catch (e) {
    console.error("vimma agent: the export failed", e);
    return { text: `the export failed: ${/** @type {Thrown} */ (e)?.message ?? e}`, error: true };
  }
}
