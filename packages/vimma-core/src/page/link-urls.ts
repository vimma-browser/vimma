/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `gy` (docs/specs/copy-link-url.md): the parent's check of the link URLs a frame found under
// the caret, the selection or the focused block, and what the status bar says. The reply comes
// from a content process and is untrusted (Security and privacy).

import { stripInvisible } from "./pdf.ts";

/** At most this many links are taken from one reply (decision 3). */
export const LINK_URLS_MAX = 100;
/**
 * A longer URL is not copied (decisions 3 and 6): HINT_REPLY_MAX_HREF, the cap of a hint's
 * link, written out because hints.mjs imports this module.
 */
export const LINK_URL_MAX = 8192;

export const NO_LINK = "no link here";
export const NOT_A_SCRIPT = "link runs a script: not copied";
export const TOO_LONG = "link too long to copy";

/**
 * A frame's reply: the URLs it found, in document order, and how many links it left out
 * because they run a script or are over the cap.
 */
export type LinkUrlsReply = { urls: string[]; scripts: number; long: number };

/**
 * The schemes whose URL is a script to run, not an address (decision 5): `javascript:`, and
 * `vbscript:`, which no current browser runs but which is a script all the same. `data:` is
 * not here on purpose: it is an address the link points at, copied within the cap (decision 6).
 */
const SCRIPT_SCHEMES = new Set(["javascript:", "vbscript:"]);

/**
 * Whether `url` runs a script when opened (decision 5).
 */
export function isScriptUrl(url: string) {
  // Stryker disable next-line StringLiteral: no protocol is the mutant's text
  return SCRIPT_SCHEMES.has(URL.parse(url)?.protocol ?? "");
}

const isCount = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;

/**
 * A frame's reply of link URLs from a content process, which may be compromised: a fresh copy
 * when it is an object with an array of at most LINK_URLS_MAX strings and two counts, else null.
 */
export function parseLinkUrlsReply(value: unknown): LinkUrlsReply | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { urls, scripts, long } = value as Record<string, unknown>;
  if (!Array.isArray(urls) || urls.length > LINK_URLS_MAX) return null;
  if (!isCount(scripts) || !isCount(long)) return null;
  if (!urls.every((u) => typeof u === "string")) return null;
  return {
    urls: [...(urls as string[])],
    scripts: scripts as number,
    long: long as number,
  };
}

/**
 * What `gy` copies from a frame's reply and what the status bar says. Only a reply that
 * parseLinkUrlsReply accepts is read; each string loses its control
 * and format characters, must parse as a URL, is written as the parser writes it, and is dropped
 * when it is a `javascript:` URL or over LINK_URL_MAX. Several URLs are copied one per line,
 * each once, in the order given (decision 13).
 * @returns text null: nothing is copied
 */
export function linkYank(reply: unknown): { text: string | null; notice: string } {
  const parsed = parseLinkUrlsReply(reply);
  if (!parsed) return { text: null, notice: NO_LINK };
  let script = parsed.scripts > 0;
  let tooLong = parsed.long > 0;
  const seen = new Set<string>();
  for (const raw of parsed.urls) {
    if (raw.length > LINK_URL_MAX) {
      tooLong = true;
      continue;
    }
    const url = URL.parse(stripInvisible(raw));
    if (!url) continue;
    if (SCRIPT_SCHEMES.has(url.protocol)) {
      script = true;
      continue;
    }
    if (url.href.length > LINK_URL_MAX) {
      tooLong = true;
      continue;
    }
    seen.add(url.href);
  }
  const found = [...seen];
  // Stryker disable next-line StringLiteral: found has one entry here
  if (found.length === 1) return { text: found[0] ?? "", notice: `yanked ${found[0]}` };
  // Stryker disable next-line EqualityOperator: one entry returned on the line above
  if (found.length > 1) return { text: found.join("\n"), notice: `yanked ${found.length} links` };
  return { text: null, notice: script ? NOT_A_SCRIPT : tooLong ? TOO_LONG : NO_LINK };
}
