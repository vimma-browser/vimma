/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Local files with an extension of `[files] text_extensions` open as text
// (docs/specs/local-text-files.md; docs/security/24-local-text-files.md). On Linux, Firefox reads
// the mime.types file `helpers.private_mime_types_file` names before the desktop's MIME database
// (engine/uriloader/exthandler/unix/nsOSHelperAppService.cpp), in the parent process, which
// answers content processes' lookups too: Vimma writes one into the profile whose first line
// types the list as text/plain, followed by the lines of the file the pref named before, and
// points the pref's default at it. A sniffer in the parent alone cannot do it (decision 8, Since
// changed): a content process opens a file: document again and types it from its extension.
// A parent-process content sniffer, the route Firefox's JSON viewer takes
// (engine/devtools/client/jsonview/Sniffer.sys.mjs), still declines a listed file whose first
// bytes hold a NUL byte (decision 10): its one answer, application/octet-stream, makes the parent
// offer the file for saving before any content process sees it.

import { declinesAsText, mimeTypesText } from "../core/text-files.mjs";

const PREF = "helpers.private_mime_types_file";
const FILE_NAME = "vimma-text-files.mime.types";
/** The user's own file is copied in; a larger one is left out rather than read whole. */
const MAX_OWN_BYTES = 1 << 20;
const DECLINE = "application/octet-stream";
const SNIFFER_CONTRACT = "@vimma.dev/text-files-sniffer;1";

/** `[files] text_extensions` in force, lower-case; empty: off. */
let list: ReadonlySet<string> = new Set();
/** The pref's default before Vimma's, such as `~/.mime.types`; read once. */
let ownFile: string | null = null;
let sniffer = false;
let queue: Promise<void> = Promise.resolve();

const defaults = () => Services.prefs.getDefaultBranch("");

/** `~/` expanded, as nsOSHelperAppService does for the pref. */
function expandHome(path: string): string {
  if (!path.startsWith("~/")) return path;
  return PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, path.slice(2));
}

/**
 * The bytes of the user's own mime.types file, as Firefox reads it (not as UTF-8); empty when it
 * is missing, unreadable, not a regular file (a FIFO would stall every later write) or larger
 * than MAX_OWN_BYTES, which leaves it out whole.
 */
async function ownBytes(): Promise<Uint8Array> {
  const none = new Uint8Array();
  if (!ownFile) return none;
  try {
    const path = expandHome(ownFile);
    const { size, type } = await IOUtils.stat(path);
    if (type !== "regular" || size > MAX_OWN_BYTES) return none;
    return await IOUtils.read(path);
  } catch {
    return none;
  }
}

async function write(next: readonly string[]): Promise<void> {
  const path = PathUtils.join(PathUtils.profileDir, FILE_NAME);
  if (!next.length) {
    // Off: Firefox reads the user's own file again, as without Vimma.
    defaults().setStringPref(PREF, ownFile ?? "");
    await IOUtils.remove(path, { ignoreAbsent: true });
    return;
  }
  const own = await ownBytes();
  const head = new TextEncoder().encode(mimeTypesText(next, own.length ? "\u0000" : ""));
  // mimeTypesText puts a placeholder where the user's file goes; its bytes are copied as they are.
  const at = head.indexOf(0);
  const bytes = at < 0 ? head : concat(head.subarray(0, at), own, ensureNewline(own));
  const tmpPath = `${path}.tmp`;
  await IOUtils.remove(tmpPath, { ignoreAbsent: true });
  await IOUtils.write(path, bytes, { tmpPath });
  await IOUtils.setPermissions(path, 0o600);
  // Firefox re-reads the file at each lookup; a changed pref also clears its cache of the path.
  defaults().setStringPref(PREF, path);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A newline after the user's last line, when it has none. */
const ensureNewline = (own: Uint8Array) =>
  own.length && own[own.length - 1] !== 0x0a ? new Uint8Array([0x0a]) : new Uint8Array();

/** Registers the sniffer once (`net-content-sniffers`, not persisted: each start registers it). */
function registerSniffer(): void {
  if (sniffer) return;
  sniffer = true;
  const instance = {
    getMIMETypeFromContent(request: nsIRequest, data: ArrayLike<number>): string {
      return TextFiles.sniff(request, data);
    },
    QueryInterface: ChromeUtils.generateQI(["nsIContentSniffer"]),
  };
  Components.manager
    .QueryInterface(Ci.nsIComponentRegistrar)
    .registerFactory(Services.uuid.generateUUID(), "Vimma text files", SNIFFER_CONTRACT, {
      createInstance: (iid: nsIJSIID<unknown>): unknown => instance.QueryInterface(iid),
      QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
    });
  Services.catMan.addCategoryEntry(
    "net-content-sniffers",
    "VimmaTextFiles",
    SNIFFER_CONTRACT,
    false,
    true,
  );
}

export const TextFiles = {
  /**
   * Puts `[files] text_extensions` in force for the next load (behaviour 6). Linux only: macOS's
   * type lookup reads no mime.types file (Research 3).
   * @param next  lower-case, each once (config.ts)
   */
  configure(next: readonly string[]): Promise<void> {
    if (Services.appinfo.OS !== "Linux") return queue;
    // A pref an administrator locked keeps its value: the default branch would override it.
    if (Services.prefs.prefIsLocked(PREF)) return queue;
    ownFile ??= defaults().getStringPref(PREF, "");
    list = new Set(next);
    registerSniffer();
    const copy = [...next];
    queue = queue
      .then(() => write(copy))
      .catch((e) => console.error("vimma: [files] text_extensions not applied", e));
    return queue;
  },

  /** Settles once the last configure's file is written (tests). */
  get settled(): Promise<void> {
    return queue;
  },

  /**
   * The sniffer's answer for a load's first bytes: "application/octet-stream" for a document load
   * of a local file whose extension is listed and whose first bytes hold a NUL byte, else "",
   * which leaves Firefox's type in force. Looks at the bytes only once every other check has
   * passed, keeps nothing, and never throws into the load.
   * @param request  the channel nsBaseChannel sniffs, in the parent process
   * @param data  its first bytes, as Firefox hands them to every sniffer
   */
  sniff(request: nsIRequest, data: ArrayLike<number>): string {
    try {
      if (!list.size || !(request instanceof Ci.nsIChannel)) return "";
      // Both: a resource:, chrome: or moz-extension: load reaches a file channel whose URI is
      // the file: one and whose originalURI is its own (behaviour 4).
      if (!request.URI.schemeIs("file") || !request.originalURI.schemeIs("file")) return "";
      if (!(request.loadFlags & Ci.nsIChannel.LOAD_DOCUMENT_URI)) return "";
      const name = request.URI.QueryInterface(Ci.nsIFileURL).file.leafName;
      return declinesAsText(name, list, data) ? DECLINE : "";
    } catch {
      // An exception leaves the type as Firefox set it (docs/security/24-local-text-files.md).
      return "";
    }
  },
};
