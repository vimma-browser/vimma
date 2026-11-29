/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The user's export of a conversation or a reply (docs/specs/agent-export.md, behaviours 1 to
// 5): core agent-export.mjs makes the Markdown and the name; this writes the file to Firefox's
// download folder and lists it as a finished download of the user's.
//
// Listed without a saver: Download.fromSerializable copies `succeeded` from its argument
// (engine/toolkit/components/downloads/DownloadCore.sys.mjs, kPlainSerializableDownloadProperties),
// which is how DownloadStore.sys.mjs lists a finished download it reads back (it calls
// `refresh()`, then `DownloadList.add`), so no copy saver fetches the text again. The source is
// the file itself, with no container or browsing context, so AgentDownloads.isAgentDownload
// says no: it is the user's download, without the agent mark (decision 1). Only the user's key
// or command reaches this; no agent command does (docs/security/12-agents-mcp-built-in-agent.md
// M54).

import { displayDir } from "../core/agent-downloads.mjs";
import { exportPlan, savedNotice, uniqueNames } from "../core/agent-export.mjs";

/** @import { ExportSource } from "../core/agent-export.mjs" */

const lazy = /** @type {Lazy<"Downloads">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
});

const home = () => Services.dirsvc.get("Home", Ci.nsIFile).path;

/**
 * Writes `text` to a new file in `dir` under `name`, or the first of ` (1)`, ` (2)`… not in
 * use: mode "create" refuses a file that exists, so none is ever replaced (behaviour 3), even
 * one made between the check and the write. 0600, because the text was encrypted in the store.
 * @param {string} dir @param {string} name @param {string} text
 * @returns {Promise<string>} the path written
 */
async function writeNew(dir, name, text) {
  for (const n of uniqueNames(name)) {
    const path = PathUtils.join(dir, n);
    try {
      await IOUtils.writeUTF8(path, text, { mode: "create" });
    } catch (e) {
      if (await IOUtils.exists(path)) continue;
      throw e;
    }
    await IOUtils.setPermissions(path, 0o600);
    return path;
  }
  throw new Error("no free name");
}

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
    const dir = await lazy.Downloads.getPreferredDownloadsDirectory();
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    const path = await writeNew(dir, plan.name, plan.text);
    const download = await lazy.Downloads.createDownload({
      source: { url: PathUtils.toFileURI(path) },
      target: path,
      succeeded: true,
      contentType: "text/markdown",
      startTime: new Date(),
    });
    await download.refresh();
    const list = await lazy.Downloads.getList(lazy.Downloads.PUBLIC);
    await list.add(download);
    return { text: savedNotice(PathUtils.filename(path), displayDir(dir, home())) };
  } catch (e) {
    console.error("vimma agent: the export failed", e);
    return { text: `the export failed: ${/** @type {Thrown} */ (e)?.message ?? e}`, error: true };
  }
}
