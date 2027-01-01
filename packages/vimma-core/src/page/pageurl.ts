/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pure parts of the normal-mode page keys (spec: docs/specs/m1-actor-insert-scroll.md,
 * "Follow-up: normal-mode extras"): `gu` / `gU` (the URL one level up, or the site root), `p` /
 * `P` (what the clipboard text opens as) and `gi` (which text field a count picks).
 */

import { asParsedUrl } from "../text/unsafe-chars.ts";

/** Clipboard text longer than this (after trimming) is refused, never truncated. */
export const MAX_CLIPBOARD_CHARS = 8192;

/** Schemes `gu` / `gU` never walk: no path to go up, or a page we must not re-target. */
const OPAQUE = new Set(["javascript:", "data:", "blob:", "view-source:"]);

function parse(href: string) {
  try {
    const u = new URL(href);
    return OPAQUE.has(u.protocol) ? null : u;
  } /* Stryker disable next-line BlockStatement: undefined reads as null where parse is asked */ catch {
    return null;
  }
}

/**
 * The part of `u`'s path that is its root: `/`, a Windows drive in a file: URL (`/C:/`), or
 * null for a URL without a path hierarchy (about:config).
 */
function rootPath(u: URL) {
  if (!u.pathname.startsWith("/")) return null;
  if (u.protocol === "file:") {
    const drive = /^\/[A-Za-z]:(?:\/|$)/.exec(u.pathname);
    if (drive) return `${drive[0].slice(0, 3)}/`;
  }
  return "/";
}

/**
 * `u` without its query and hash, its path cut to `keep(segments)`; null if that is `href`.
 */
function cut(href: string, keep: (segments: string[]) => string[]) {
  const u = parse(href);
  if (!u) return null;
  const before = u.href;
  u.search = "";
  u.hash = "";
  const root = rootPath(u);
  if (root !== null) {
    const kept = keep(u.pathname.slice(root.length).split("/").filter(Boolean));
    u.pathname = root + kept.map((s) => `${s}/`).join("");
  }
  return u.href === before ? null : u.href;
}

/**
 * `gu`: the URL `levels` path segments up (a trailing slash is not a level), without its query
 * and hash. At the root only those go; null when nothing changes or the URL has no path to walk.
 * @param levels a count; anything below 1 is 1
 */
export function urlUp(href: string, levels = 1): string | null {
  // Stryker disable next-line EqualityOperator: at exactly 1 both branches give 1
  const n = Number.isFinite(levels) && levels >= 1 ? Math.floor(levels) : 1;
  return cut(href, (segments) => segments.slice(0, Math.max(0, segments.length - n)));
}

/**
 * `gU`: the site root (`/`, or a file: URL's drive), without query and hash; null if already there.
 */
export function urlRoot(href: string): string | null {
  return cut(href, () => []);
}

/**
 * Article schemes Reader View loads (Firefox's Readerable.shouldCheckUri): any other one in an
 * about:reader address is not a page the reader can show, so it is never named as the page.
 */
const READER_ARTICLE = new Set(["http:", "https:", "file:"]);

/**
 * The article's own URL for a Reader View address (`about:reader?url=<encoded>`), as Firefox's
 * address bar shows it (ReaderMode.getOriginalUrl): the `url` parameter, with the reader's hash
 * applied to it, without a username or password (as UrlbarInput's makeURIReadable copies it).
 * Null for any other address, and for a malformed one (no `url`, a scheme Reader View does not
 * load, or an inner value that is not an absolute URL: Firefox's address bar would run that
 * through URI fixup, Vimma does not guess), so callers fall back to the raw address.
 */
export function readerOriginalUrl(href: string): string | null {
  if (typeof href !== "string" || !href.startsWith("about:reader?")) return null;
  try {
    const reader = new URL(href);
    const inner = reader.searchParams.get("url");
    // Stryker disable next-line ConditionalExpression: new URL throws on null and on "", which the
    // catch turns into null
    if (!inner) return null;
    const article = new URL(inner);
    if (!READER_ARTICLE.has(article.protocol)) return null;
    article.username = "";
    article.password = "";
    return reader.hash ? new URL(reader.hash, article).href : article.href;
  } catch {
    return null;
  }
}

/**
 * The URL of the page a tab shows, for what Vimma displays and copies (the status bar, `yy`,
 * `gu`, tab rows, bookmarks): Reader View's article URL, else `href` itself.
 */
export function pageUrl(href: string): string {
  return readerOriginalUrl(href) ?? href;
}

export type ClipboardOpen =
  | { kind: "empty" }
  | { kind: "refused"; reason: string }
  | { kind: "url"; text: string }
  | { kind: "search"; text: string };

/** Schemes Vimma never opens, also behind view-source: (as the URL parser sees them). */
// eslint-disable-next-line no-control-regex -- the URL parser skips control characters here too
const REFUSED = /^(?:view-source:[\s\u0000-\u001f]*)*(javascript|data):/i;

/**
 * The one check every Vimma open of text from someone else goes through (`p` / `P`, `:open`,
 * `:tabnew`): `"javascript"` or `"data"` when a URL parser would read `text` as such a URL, also
 * behind `view-source:`, else null. The parser drops tabs and newlines anywhere, leading spaces
 * and C0 controls, and ignores case, so this does too. A `javascript:` URL runs script; a
 * `data:` one, loaded with the system principal, is a whole page of the sender's choosing.
 */
export function refusedScheme(text: string): "javascript" | "data" | null {
  const asUrl = asParsedUrl(text);
  // Stryker disable next-line OptionalChaining: the group always takes part in a match of REFUSED
  const scheme = REFUSED.exec(asUrl)?.[1]?.toLowerCase();
  return scheme === "javascript" || scheme === "data" ? scheme : null;
}

/**
 * What clipboard text opens as with `p` / `P`. The text is untrusted: control characters go,
 * whitespace is trimmed and collapsed, text over MAX_CLIPBOARD_CHARS is refused, and so is
 * anything the URL parser would read as a `javascript:` or `data:` URL (it drops tabs and
 * newlines anywhere and ignores case, so the check does too). One word with a scheme, a dot or a
 * port is a URL; anything else is a search with the default engine.
 */
export function classifyClipboard(raw: string): ClipboardOpen {
  if (typeof raw !== "string") return { kind: "empty" };
  // eslint-disable-next-line no-control-regex -- clipboard text: control characters are dropped
  const clean = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  const flat = clean.trim().replace(/\s+/g, " ");
  if (!flat) return { kind: "empty" };
  if (flat.length > MAX_CLIPBOARD_CHARS) {
    return { kind: "refused", reason: `over ${MAX_CLIPBOARD_CHARS} characters` };
  }
  const scheme = refusedScheme(raw);
  if (scheme) return { kind: "refused", reason: `${scheme}: URL` };
  if (!flat.includes(" ") && looksLikeUrl(flat)) return { kind: "url", text: flat };
  return { kind: "search", text: flat };
}

/**
 * One word that a browser would load: it has a scheme (`https:`, `about:`, `localhost:3000`),
 * or a dot between characters (`example.com`, `bücher.example/path`). `:drop` takes the same
 * test (docs/specs/drop.md, decision 14).
 */
export function looksLikeUrl(word: string) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(word)) return true;
  // Stryker disable next-line StringLiteral: split always gives at least one part
  const host = word.split(/[/?#]/, 1)[0] ?? "";
  return /[^.]\.[^.]/.test(host);
}

/**
 * `gi`: the 0-based index of the text field a count picks among `total` (Vim's `3gi`: the third),
 * clamped to the last; -1 with none.
 */
export function inputIndex(count: number | undefined, total: number) {
  // Stryker disable next-line EqualityOperator: with total 0 the clamp below gives -1 as well
  if (total <= 0) return -1;
  return Math.min(Math.max(count ?? 1, 1), total) - 1;
}

/**
 * `yank_title` (issue #2842): the page's title as the tab shows it, white space collapsed to
 * single spaces and control characters dropped; "" for a page without one.
 */
export function pageTitle(raw: string | undefined): string {
  if (typeof raw !== "string") return "";
  // eslint-disable-next-line no-control-regex -- a title's control characters are dropped
  const clean = raw.replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, "");
  return clean.trim().replace(/\s+/g, " ");
}

/**
 * `yank_markdown` (issue #2842): `[title](url)`, the page's URL as the text when it has no
 * title. In the text a backslash escapes what would end it (`]`), open another link (`[`), or
 * turn part of it into code, emphasis or HTML (`` ` ``, `*`, `_`, `<`, `>`), so the title reads
 * as typed in any CommonMark renderer; a code span would even outrank the closing bracket. In the
 * URL, parentheses would end or nest the destination and white space, `<`, `>` and a backslash
 * break or escape it, so they are percent-encoded, which a browser loads as the same address.
 */
export function markdownLink(title: string, url: string): string {
  const text = (pageTitle(title) || url).replace(/[\\`*_[\]<>]/g, "\\$&");
  const target = url.replace(
    // A URL's own spec has non-ASCII percent-encoded already, so each of these is one byte.
    /[()<>\\ \t\n\f\r]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
  return `[${text}](${target})`;
}
