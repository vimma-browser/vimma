/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Local files that open as text (docs/specs/local-text-files.md): the mime.types text that types
 * `[files] text_extensions` as text/plain on Linux (decision 8's fallback, Since changed), and
 * the checks of the parent-process sniffer that declines a listed file holding a NUL byte
 * (decision 10). services/TextFiles.sys.mts applies both. The list itself is validated in
 * config.ts, and its default is in defaults.ts. `:viewsource <path>` (decision 9) opens any
 * other local file as text; viewSourcePath names the file.
 */

import { resolveSourcePath } from "../config/imports.ts";

/**
 * The extension of a file name: the text after its last dot, lower-cased (behaviour 2); null for
 * a name without a dot or one that ends in a dot.
 */
export function fileExtension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

/**
 * Whether the first bytes of a file hold a NUL byte, which no text format has (decision 10): a
 * video named `.ts` or a binary `.lock` stays a download.
 */
export function holdsNul(bytes: ArrayLike<number>): boolean {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0) return true;
  return false;
}

/**
 * Whether a file named `name` whose first bytes are `bytes` is listed but holds a NUL byte, so
 * that it is declined as text (behaviour 10). The bytes are read only for a listed name.
 * @param list  `[files] text_extensions`, lower-case
 */
export function declinesAsText(
  name: string,
  list: ReadonlySet<string>,
  bytes: ArrayLike<number>,
): boolean {
  const ext = fileExtension(name);
  return ext !== null && list.has(ext) && holdsNul(bytes);
}

/**
 * The mime.types file Firefox reads before the desktop's MIME database: one line that types the
 * listed extensions as text/plain, then the user's own file, whose lines Firefox reads after
 * Vimma's (the first line that names an extension wins).
 * @param list  `[files] text_extensions`, not empty
 * @param own  the text of the file the pref named before, such as `~/.mime.types`; "" for none
 */
export function mimeTypesText(list: readonly string[], own: string): string {
  const head = [
    "# Written by Vimma from [files] text_extensions in config.toml at each change; do not edit.",
    // txt first: Firefox names a saved text/plain file after the line's first extension.
    `text/plain txt ${list.filter((e) => e !== "txt").join(" ")}`,
  ];
  if (!own) return `${head.join("\n")}\n`;
  return `${head.join("\n")}\n# The lines of your own mime.types file follow.\n${own.replace(/\n?$/, "\n")}`;
}

/** Where viewSourcePath expands `~` from, and resolves a relative path from. */
export type ViewSourceEnv = { home: string; base: string; xdgConfigHome?: string };

export type ViewSourcePath = { kind: "path"; path: string } | { kind: "refuse"; text: string };

const VIEW_SOURCE_USAGE = ":viewsource takes a local path, such as ~/notes.toml";

/**
 * `:viewsource <path>` (behaviour 11): the absolute path of the local file to open under
 * `view-source:`. `~`, `$HOME` and `$XDG_CONFIG_HOME` expand as in `:source`; a relative path is
 * taken from `base` (the folder of the tab's own `file:` page, else the home folder); `\ ` is a
 * space, as a path copied from a shell writes one; a `file:///` address is read as its path.
 * Whether the file exists is the host's to check.
 */
export function viewSourcePath(arg: string, env: ViewSourceEnv): ViewSourcePath {
  const refuse: ViewSourcePath = { kind: "refuse", text: VIEW_SOURCE_USAGE };
  let p = arg.trim().replace(/\\ /g, " ");
  if (/^file:/i.test(p)) {
    // Only a local address: a host names another machine's share, which is not a local path.
    const m = /^file:\/\/(\/[^?#]*)$/i.exec(p);
    if (!m) return refuse;
    try {
      p = decodeURIComponent(m[1]!);
    } catch {
      return refuse;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(p)) {
    return refuse;
  }
  const path = resolveSourcePath(p, {
    home: env.home,
    xdgConfigHome: env.xdgConfigHome ?? "",
    configDir: env.base,
  });
  return path ? { kind: "path", path } : refuse;
}
