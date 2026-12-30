/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Local files that open as text (docs/specs/local-text-files.md): the mime.types text that types
 * `[files] text_extensions` as text/plain on Linux (decision 8's fallback, Since changed), and
 * the checks of the parent-process sniffer that declines a listed file holding a NUL byte
 * (decision 10). services/TextFiles.sys.mts applies both. The list itself is validated in
 * config.ts, and its default is in defaults.ts.
 */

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
