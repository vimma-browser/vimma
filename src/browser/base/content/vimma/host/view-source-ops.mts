/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:viewsource <path>` (docs/specs/local-text-files.md, behaviour 11 and decision 9;
// docs/security/24-local-text-files.md, LT7): a local file of any kind as text, under
// view-source:, in a new tab as `gf` opens a page's source. The file is checked first, so that a
// missing path gets a notice rather than an error page, and a device or a pipe, which Firefox
// would read without end, is never opened. Its path completes as a shell completes one.

import { viewSourcePath, type ViewSourceEnv } from "../core/text-files.mjs";
import { viewSourceTyped } from "../core/cmdline.mjs";
import { openUrl } from "./tab-ops.mjs";
import { inAgentWorkspace } from "./whats-new-ops.mjs";

import type { WindowState } from "./VimmaHost.sys.mjs";

/** A folder's names listed for completion; a larger folder is cut, as the list shows 20. */
const MAX_LISTED = 1000;

const home = () => Services.dirsvc.get("Home", Ci.nsIFile).path;

/**
 * Where a relative path starts: the folder of the tab's own `file:` page (a folder listing, or
 * the folder of a file), so that `:viewsource hosts` on `file:///etc/` names `/etc/hosts`; else
 * the home folder.
 */
function envOf(win: BrowserWindow): ViewSourceEnv {
  let base = home();
  try {
    const uri = win.gBrowser?.selectedBrowser?.currentURI;
    if (uri?.schemeIs("file")) {
      const path = (uri as nsIFileURL).QueryInterface(Ci.nsIFileURL).file.path;
      base = uri.filePath.endsWith("/") ? path : (PathUtils.parent(path) ?? base);
    }
  } catch {
    // A file: address with no path Firefox can map keeps the home folder.
  }
  return { home: home(), base, xdgConfigHome: Services.env.get("XDG_CONFIG_HOME") };
}

/** `~/…` for a path in the home folder, as the user most likely typed it. */
function shown(path: string): string {
  const h = home();
  return path === h ? "~" : path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path;
}

/**
 * Why the file at `path` cannot be shown, or null when it is a regular file that can be read.
 * A device, a pipe or a socket is refused: Firefox would read it as long as it gives bytes.
 */
async function refusal(path: string): Promise<string | null> {
  let type: string | undefined;
  try {
    ({ type } = await IOUtils.stat(path));
  } catch (e) {
    if ((e as DOMException)?.name === "NotFoundError") return `no such file: ${shown(path)}`;
    return `cannot read ${shown(path)}`;
  }
  if (type === "directory") return `${shown(path)} is a folder: :open shows its listing`;
  if (type !== "regular") return `${shown(path)} is not a regular file`;
  try {
    await IOUtils.read(path, { maxBytes: 1 });
  } catch {
    return `cannot read ${shown(path)}`;
  }
  return null;
}

/** `:viewsource <path>`: opens the file under view-source: in a new tab, or says why not. */
export async function viewSourceFile(s: WindowState, text: string): Promise<void> {
  s.notice.hide();
  // Agents list and read the agent workspace's tabs; a local file is never put there for them.
  if (inAgentWorkspace(s.win)) {
    s.notice.show(":viewsource opens no local file in the agent workspace", { error: true });
    return;
  }
  const target = viewSourcePath(text, envOf(s.win));
  if (target.kind === "refuse") {
    s.notice.show(target.text, { error: true });
    return;
  }
  // The tab it was typed in, before the check yields: a workspace switch meanwhile (into the
  // agent workspace, say) must not receive the file.
  const typedIn = s.win.gBrowser.selectedBrowser;
  const why = await refusal(target.path);
  if (why) {
    s.notice.show(why, { error: true });
    return;
  }
  if (s.win.gBrowser.selectedBrowser !== typedIn || inAgentWorkspace(s.win)) {
    s.notice.show(":viewsource opened nothing: the tab changed while the file was checked", {
      error: true,
    });
    return;
  }
  openUrl(s.win, `view-source:${PathUtils.toFileURI(target.path)}`, "tab", { fixup: false });
}

/** A window's last listing: the folder as typed, its absolute path and its names. */
interface Listing {
  typed: string;
  path: string;
  names: readonly string[];
}
const listings = new WeakMap<BrowserWindow, Listing>();
const reading = new WeakMap<BrowserWindow, string>();

/** The names of the folder at `path`, folders with a `/`, sorted; at most MAX_LISTED. */
async function listFolder(path: string): Promise<string[]> {
  const children = (await IOUtils.getChildren(path)).slice(0, MAX_LISTED);
  const names = await Promise.all(
    children.map(async (child) => {
      const name = PathUtils.filename(child);
      try {
        return (await IOUtils.stat(child)).type === "directory" ? `${name}/` : name;
      } catch {
        return name; // a dangling link: listed as a file, refused with a notice if picked
      }
    }),
  );
  return names.sort((a, b) => a.localeCompare(b));
}

/**
 * `:viewsource`'s completions for the line: the typed folder's names written as typed
 * (`~/.config/vimma/`). The folder is read in the background; `refresh` redraws the list once it
 * is in, if the line still names that folder. Returns the last listing meanwhile, which
 * completion filters by what is typed.
 */
export function viewSourceCompletions(
  win: BrowserWindow,
  line: string,
  refresh: () => void,
): string[] {
  const typed = viewSourceTyped(line);
  if (typed === null) return [];
  const folder = typed.slice(0, typed.lastIndexOf("/") + 1);
  const env = envOf(win);
  const target = folder ? viewSourcePath(folder, env) : { kind: "path" as const, path: env.base };
  if (target.kind !== "path") return [];
  const last = listings.get(win);
  if (last?.typed === folder && last.path === target.path) {
    return last.names.map((n) => folder + n);
  }
  const key = `${folder}\u0000${target.path}`;
  if (reading.get(win) !== key) {
    reading.set(win, key);
    listFolder(target.path)
      .catch(() => [] as string[])
      .then((names) => {
        if (reading.get(win) !== key) return;
        reading.delete(win);
        listings.set(win, { typed: folder, path: target.path, names });
        refresh();
      });
  }
  return [];
}
