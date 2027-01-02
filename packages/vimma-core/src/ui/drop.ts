/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `:drop <pattern> [url]` and `:drop <bookmark title> [url]` (docs/specs/drop.md): go to the tab
 * that already shows a site, or open it. This module splits the text into its arguments, tells a
 * URL from a title, finds the bookmark a title names, matches a tab's address against a pattern,
 * and picks the tab to go to; host/drop-ops.mts gathers the tabs and bookmarks and goes or opens.
 */
import { looksLikeUrl, refusedScheme } from "../page/pageurl.ts";
import { bookmarksTitled } from "./bookmark-open.ts";
import { bookmarkKind, bookmarkletDecision } from "./bookmarks.ts";

import type { BookmarkItem } from "./bookmark-open.ts";

export const DROP_TOO_MANY = "drop: takes a pattern and at most one URL to open";

/** Behaviour 9: a bookmarklet is a script to run, not a page with a tab (decision 15). */
export const DROP_BOOKMARKLET = "drop: a bookmarklet has no tab: :bookmarkopen runs it";

/** Behaviour 10: text that is neither a URL nor exactly one bookmark's title. */
export const dropNotUrlText = (text: string) =>
  `drop: "${text}" is not a URL or a bookmark's title`;

/** Behaviour 8: a glob with no match and no URL to open. */
export const dropMissText = (pattern: string) => `drop: no tab matches "${pattern}"`;

export type DropParse =
  /** `open`: the URL a miss opens, null for a glob without a second argument (decision 13) */
  | { kind: "ok"; pattern: string; glob: boolean; open: string | null }
  /** a bookmark's title (decision 15); `open`: the second argument, null without one */
  | { kind: "title"; title: string; open: string | null }
  /** a `javascript:` or `data:` URL: the host says what `:open` says for one */
  | { kind: "refused" }
  | { kind: "error"; message: string };

/**
 * The arguments: each a run of characters without a space, or the text inside one pair of
 * quotes (decision 20), so a title with a space is one argument.
 */
export function dropSplit(text: string): string[] {
  const args: string[] = [];
  for (const m of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    args.push(m[1] ?? m[2] ?? m[3]!);
  }
  return args;
}

/** Decision 14: one word that reads as a URL. Quoted text with a space is never one. */
const isUrlText = (arg: string) => !/\s/.test(arg) && looksLikeUrl(arg);

/**
 * The command's text checked as a whole before any tab is looked for (decision 20): too many
 * arguments, then a refused scheme, then the URL to open, which must read as a URL (never a
 * search, so a typo in a binding sends nothing to a search engine); a first argument that does
 * not read as one is a bookmark's title (decision 15).
 */
export function parseDrop(text: string): DropParse {
  const args = dropSplit(text);
  if (!args.length) return { kind: "error", message: ":drop needs an argument" };
  if (args.length > 2) return { kind: "error", message: DROP_TOO_MANY };
  // A title is never loaded, so only text that reads as a URL can be a refused one: a bookmark
  // titled `Data: weekly` stays reachable.
  if (args.some((arg) => isUrlText(arg) && refusedScheme(arg))) return { kind: "refused" };
  const first = args[0]!;
  const open = args[1] ?? null;
  if (open !== null && !isUrlText(open)) return { kind: "error", message: dropNotUrlText(open) };
  if (!isUrlText(first)) return { kind: "title", title: first, open };
  const glob = first.includes("*");
  return { kind: "ok", pattern: first, glob, open: open ?? (glob ? null : first) };
}

export type DropBookmark =
  /** compare tabs with `pattern` taken literally, and open `open` on a miss */
  | { kind: "ok"; pattern: string; open: string }
  | { kind: "refused" }
  | { kind: "error"; message: string };

/**
 * A stored bookmark's URL as `:drop`'s target (decision 21): tabs are compared with its host and
 * path, without the query and the fragment, and a miss opens the whole URL, or the second
 * argument when there is one. A bookmarklet is refused, never run (decision 15), and so is a
 * bookmark of a scheme no bookmark opens from Vimma, with the bookmarks panel's words.
 */
export function dropBookmark(url: string, open: string | null): DropBookmark {
  const kind = bookmarkKind(url);
  if (kind === "bookmarklet") return { kind: "error", message: DROP_BOOKMARKLET };
  if (refusedScheme(url)) return { kind: "refused" };
  if (kind === "refused") {
    // A URL neither openable nor a bookmarklet is refused whatever the setting, the caller and
    // the place: the decision never says run.
    // Stryker disable next-line StringLiteral: a URL neither openable nor a bookmarklet is refused whatever the setting, the caller and the place
    const d = bookmarkletDecision({ url, setting: "none", by: "user", where: "tab" });
    return { kind: "error", message: `drop: ${d.kind === "refuse" ? d.text : url}` };
  }
  const page = url.trim();
  return { kind: "ok", pattern: page.replace(/[?#][\s\S]*$/, ""), open: open ?? page };
}

export type DropTitleTarget =
  | (DropBookmark & { kind: "ok"; id: string })
  | Exclude<DropBookmark, { kind: "ok" }>
  /** several bookmarks share the title: the bookmark picker with it as the query */
  | { kind: "pick"; query: string };

/**
 * What a title does (Behaviour 9, 10): exactly one bookmark with it, ignoring case and outer
 * spaces as `:bookmarkopen` does, is gone to by dropBookmark; several open the picker; none,
 * a part of a title included, is an error, because a binding's typo should say so rather than
 * open a list (decision 15).
 */
export function dropBookmarkTarget(
  items: readonly BookmarkItem[],
  title: string,
  open: string | null,
): DropTitleTarget {
  const exact = bookmarksTitled(items, title);
  if (exact.length > 1) return { kind: "pick", query: title.trim() };
  const one = exact[0];
  if (!one) return { kind: "error", message: dropNotUrlText(title) };
  const target = dropBookmark(one.listed, open);
  return target.kind === "ok" ? { ...target, id: one.bookmarkId } : target;
}

const HTTP = /^(https?):\/\//i;
/** A scheme, but not a host's port (`localhost:3000`), which `looksLikeUrl` also accepts. */
const OTHER_SCHEME = /^([a-z][a-z0-9+.-]*):(?!\d)/i;

/** A `*` while the URL parser writes a host: an ASCII label it keeps as it is. */
const STAR = "zzdropstarzz";

/**
 * A host as the URL parser writes it (`bücher.example` → `xn--bcher-kva.example`), each `*`
 * kept (`*.bücher.example` → `*.xn--bcher-kva.example`).
 */
function asciiHost(host: string) {
  if (/^[\x21-\x7e]*$/.test(host)) return host;
  try {
    return new URL(`http://${host.replaceAll("*", STAR)}/`).hostname.replaceAll(STAR, "*");
  } catch {
    return host;
  }
}

/**
 * A path, query and fragment percent-encoded as a tab's address has them (`/wiki/Bücher` →
 * `/wiki/B%C3%BCcher`): controls, space, `"`, `<`, `>`, `` ` `` and anything not ASCII. An
 * existing `%XX` and a `*` stay as typed.
 */
const encodeTail = (tail: string) =>
  // eslint-disable-next-line no-control-regex -- control characters are what the URL parser encodes
  tail.replace(/[\u0000-\u0020"<>`\u007f-\u{10ffff}]/gu, (c) => encodeURIComponent(c));

/**
 * What a pattern and a tab's address are compared as (decision 6): `host[:port]/path?query#hash`
 * for `http`, `https` and text without a scheme, with the host lower-cased, a leading `www.` and a
 * trailing dot removed, user info and a default port left out; any other scheme's address whole,
 * its scheme lower-cased.
 */
export function dropAddress(url: string): string {
  const http = HTTP.exec(url);
  if (!http) {
    const other = OTHER_SCHEME.exec(url);
    if (other) return other[1]!.toLowerCase() + url.slice(other[0].length - 1);
  }
  const rest = http ? url.slice(http[0].length) : url;
  const end = rest.search(/[/?#]/);
  let authority = end < 0 ? rest : rest.slice(0, end);
  let tail = end < 0 ? "" : rest.slice(end);
  if (!tail.startsWith("/")) tail = `/${tail}`;
  authority = authority.slice(authority.lastIndexOf("@") + 1).toLowerCase();
  const port = /:\d*$/.exec(authority)?.[0] ?? "";
  let host = authority.slice(0, authority.length - port.length).replace(/\.$/, "");
  if (host.startsWith("www.") && host.length > 4) host = host.slice(4);
  const scheme = http ? http[1]!.toLowerCase() : undefined;
  // Without a scheme, either default port is the address with no port, as `http` and `https`
  // are one to the comparison.
  const defaults = scheme === "https" ? [":443"] : scheme === "http" ? [":80"] : [":80", ":443"];
  const defaultPort = port === ":" || defaults.includes(port);
  return `${asciiHost(host)}${defaultPort ? "" : port}${encodeTail(tail)}`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Behaviour 3, 4: the tab's address starts with the pattern, ending on a boundary (the end, or
 * before `/`, `?` or `#`, as a route's `url` does), each `*` standing for one or more characters
 * other than `/`, `?` and `#`.
 */
export function dropMatches(
  pattern: string,
  url: string,
  { literal = false }: { literal?: boolean } = {},
): boolean {
  const p = dropAddress(pattern);
  // A bookmark's URL (decision 21) has no wildcard: a `*` in it is a character of the address.
  const body = literal ? escape(p) : p.split("*").map(escape).join("[^/?#]+");
  const boundary = p.endsWith("/") ? "" : "(?=$|[/?#])";
  return new RegExp(`^${body}${boundary}`).test(dropAddress(url));
}

/** The schemes a miss may open once URL fixup has read the text: never one it would hand to
 * another program or turn into a search (decision 14). */
const OPENABLE = new Set(["http", "https", "file", "about", "moz-extension"]);

/** Whether the URL fixup made of a miss's text, without keyword lookup, may be opened. */
export function dropOpenable(spec: string): boolean {
  const named = /^([a-z][a-z0-9+.-]*):/i.exec(spec);
  const scheme = named ? named[1]!.toLowerCase() : undefined;
  return !!scheme && OPENABLE.has(scheme) && !refusedScheme(spec);
}

export interface DropCandidate {
  /** the host's key for the tab */
  id: string;
  /** the address tab search shows for it (decision 8) */
  url: string;
  /** 0: the active workspace of the window the command ran in, 1: that window's other
   * workspaces, 2: another window (decision 19) */
  tier: number;
  lastAccessed: number;
  /** its place in the fixed order of the second press (decision 17) */
  ring: number;
  /** the agent workspace's or a conversation's tab: never a match (decision 11) */
  agent?: boolean;
  /** a tab of the private workspace (decision 10) */
  private?: boolean;
}

export type DropPick = { kind: "go"; id: string } | { kind: "stay" } | { kind: "miss" };

/**
 * The tab `:drop` goes to (Behaviour 5, 6). Only the tabs on the command's side of the private
 * line, and never an agent's, are matched. When the selected tab is not a match, the best tier,
 * then the most recently used, wins; when it is, the next match in the fixed order, wrapping, or
 * nothing with one match.
 * @param selected  the id of the selected tab of the window the command ran in
 * @param literal  the pattern is a bookmark's address, with no wildcard (decision 21)
 */
export function pickDropTab(
  pattern: string,
  candidates: readonly DropCandidate[],
  {
    selected,
    private: inPrivate = false,
    literal = false,
  }: { selected: string | null; private?: boolean; literal?: boolean },
): DropPick {
  const matches = candidates.filter(
    (c) => !c.agent && !!c.private === inPrivate && dropMatches(pattern, c.url, { literal }),
  );
  if (!matches.length) return { kind: "miss" };
  const ring = [...matches].sort((a, b) => a.ring - b.ring);
  const at = ring.findIndex((c) => c.id === selected);
  if (at >= 0) {
    if (ring.length === 1) return { kind: "stay" };
    return { kind: "go", id: ring[(at + 1) % ring.length]!.id };
  }
  const best = [...matches].sort((a, b) => a.tier - b.tier || b.lastAccessed - a.lastAccessed)[0]!;
  return { kind: "go", id: best.id };
}
