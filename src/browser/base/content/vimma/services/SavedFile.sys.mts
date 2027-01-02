/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A file of the user's own written to Firefox's download folder and listed as a finished download
// (docs/specs/agent-export.md behaviours 1 to 3, docs/specs/recorded-api-export.md behaviour 3):
// the conversation export of `agent/AgentExport.sys.mts` and `:api export` of
// `host/api-ops.mts` share it, so both reserve a new name the same way and neither ever replaces
// a file. In services/ (layer 1, ADR-026) so that the host and the agent can both import it.
//
// Listed without a saver: Download.fromSerializable copies `succeeded` from its argument
// (engine/toolkit/components/downloads/DownloadCore.sys.mjs, kPlainSerializableDownloadProperties),
// which is how DownloadStore.sys.mjs lists a finished download it reads back (it calls
// `refresh()`, then `DownloadList.add`), so no copy saver fetches the text again. The source is
// the file itself, with no container or browsing context, so AgentDownloads.isAgentDownload
// says no: it is the user's download, without the agent mark. That address is also its key in
// Places history, which keeps it listed after a restart (keepInHistory). Only the user's key or
// command reaches the callers; no agent command does (docs/security/12-agents-mcp-built-in-agent.md
// M78, docs/security/23-recorded-apis.md RA21).

import { displayDir } from "../core/agent-downloads.mjs";
import { uniqueNames } from "../core/agent-export.mjs";

const lazy = {} as Lazy<"DownloadHistory" | "Downloads" | "FileUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  DownloadHistory: "resource://gre/modules/DownloadHistory.sys.mjs",
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
});

const home = () => Services.dirsvc.get("Home", Ci.nsIFile).path;

/** The downloads saveToDownloads listed, which the caller's own notice reports. */
const saved = new WeakSet<object>();

/**
 * Whether Vimma listed `download` for a file it wrote at the user's command: the command's own
 * notice names the file and its folder, so the notice for a finished download stays out of its
 * way (docs/specs/download-notifications.md, decision 14).
 */
export function isSavedFile(download: object): boolean {
  return saved.has(download);
}

/**
 * Writes `text` to a new file in `dir` under `name`, or the first of ` (1)`, ` (2)`… not in
 * use. The name is reserved with nsIFile.create, an O_EXCL open made 0600 before any text is in
 * it, because what is written came from the user's own store; a name in use, a dangling link
 * included, throws NS_ERROR_FILE_ALREADY_EXISTS and the next is tried, so no file is ever
 * replaced, even one made between a check and the write. Any other failure removes the file it
 * reserved and ends the write, so a full disk leaves nothing behind.
 * @returns  the path written
 */
async function writeNew(dir: string, name: string, text: string): Promise<string> {
  for (const n of uniqueNames(name)) {
    const path = PathUtils.join(dir, n);
    try {
      new lazy.FileUtils.File(path).create(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600);
    } catch (e) {
      if ((e as { result?: number })?.result === Cr.NS_ERROR_FILE_ALREADY_EXISTS) {
        continue;
      }
      throw e;
    }
    try {
      await IOUtils.writeUTF8(path, text, { mode: "overwrite" });
    } catch (e) {
      await IOUtils.remove(path, { ignoreAbsent: true });
      throw e;
    }
    return path;
  }
  throw new Error("no free name");
}

/**
 * Adds a download Vimma listed already finished to Places history, so that it outlives the
 * session as a page's download does: a restart keeps no finished download in the session's list
 * (DownloadIntegration.sys.mjs, shouldPersistDownload), and the downloads picker and the Library
 * then list history (docs/specs/downloads.md, decision 3). A page's download is added by its saver
 * (DownloadCore.sys.mjs, addToHistory) and given its end by DownloadsCommon's view
 * (updateMetaData); one listed finished has neither. History keys an entry by its source URL, so
 * each such download needs a source of its own that Places stores (BaseHistory::CanStore, not
 * `about:`). A failure leaves it listed for this session, as the file is written all the same.
 * @param download  listed in the public list, finished
 */
export async function keepInHistory(download: FirefoxDownload) {
  try {
    download.endTime = Date.now();
    await lazy.DownloadHistory.addDownloadToHistory(download);
    await lazy.DownloadHistory.updateMetaData(download);
  } catch (e) {
    console.error("vimma: a saved file is listed for this session only", e);
  }
}

/**
 * Writes `text` as `name` (or the first free ` (n)` of it) to Firefox's download folder, with
 * mode 0600, and lists it as a finished download of the user's. A failure to list it leaves the
 * file written and says so in `listed`, so that the caller does not report a written file as
 * unwritten and invite a second copy.
 * @returns  the name written, its folder as the user reads it (`~` for the home folder), and
 *   whether the downloads list has it
 */
export async function saveToDownloads(
  name: string,
  text: string,
  contentType: string,
): Promise<{ file: string; dir: string; listed: boolean }> {
  const dir = await lazy.Downloads.getPreferredDownloadsDirectory();
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  const path = await writeNew(dir, name, text);
  const written = { file: PathUtils.filename(path), dir: displayDir(dir, home()) };
  try {
    const download = await lazy.Downloads.createDownload({
      source: { url: PathUtils.toFileURI(path) },
      target: { path },
      succeeded: true,
      totalBytes: new TextEncoder().encode(text).length,
      contentType,
      startTime: new Date(),
    });
    await download.refresh();
    saved.add(download);
    const list = await lazy.Downloads.getList(lazy.Downloads.PUBLIC);
    await list.add(download);
    await keepInHistory(download);
  } catch (e) {
    console.error("vimma: a saved file could not be listed in the downloads", e);
    return { ...written, listed: false };
  }
  return { ...written, listed: true };
}
