/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `:drop <pattern> [url]` (docs/specs/drop.md): go to the tab that already shows a site, or open
 * it. This module splits the text into its arguments, tells a URL from anything else, matches a
 * tab's address against a pattern, and picks the tab to go to; host/drop-ops.mts gathers the
 * tabs and goes or opens.
 */
import { looksLikeUrl, refusedScheme } from "../page/pageurl.ts";

export const DROP_TOO_MANY = "drop: takes a pattern and at most one URL to open";

/** Behaviour 10: also the message for a title until bookmark titles come (delivery 2). */
export const dropNotUrlText = (text: string) =>
  `drop: "${text}" is not a URL or a bookmark's title`;

/** Behaviour 8: a glob with no match and no URL to open. */
export const dropMissText = (pattern: string) => `drop: no tab matches "${pattern}"`;

export type DropParse =
  /** `open`: the URL a miss opens, null for a glob without a second argument (decision 13) */
  | { kind: "ok"; pattern: string; glob: boolean; open: string | null }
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

/**
 * The command's text checked as a whole before any tab is looked for (decision 20): too many
 * arguments, then the pattern, then the URL to open.
 */
export function parseDrop(text: string): DropParse {
  const args = dropSplit(text);
  if (!args.length) return { kind: "error", message: ":drop needs an argument" };
  if (args.length > 2) return { kind: "error", message: DROP_TOO_MANY };
  for (const arg of args) {
    if (refusedScheme(arg)) return { kind: "refused" };
    // Decision 14: one word that reads as a URL, never a search, so a typo in a binding sends
    // nothing to a search engine. Quoted text with a space is a title (delivery 2), not a URL.
    if (/\s/.test(arg) || !looksLikeUrl(arg)) {
      return { kind: "error", message: dropNotUrlText(arg) };
    }
  }
  const pattern = args[0]!;
  const glob = pattern.includes("*");
  return { kind: "ok", pattern, glob, open: args[1] ?? (glob ? null : pattern) };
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
  const scheme = http?.[1]!.toLowerCase();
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
export function dropMatches(pattern: string, url: string): boolean {
  const p = dropAddress(pattern);
  const body = p.split("*").map(escape).join("[^/?#]+");
  const boundary = p.endsWith("/") ? "" : "(?=$|[/?#])";
  return new RegExp(`^${body}${boundary}`).test(dropAddress(url));
}

/** The schemes a miss may open once URL fixup has read the text: never one it would hand to
 * another program or turn into a search (decision 14). */
const OPENABLE = new Set(["http", "https", "file", "about", "moz-extension"]);

/** Whether the URL fixup made of a miss's text, without keyword lookup, may be opened. */
export function dropOpenable(spec: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(spec)?.[1]!.toLowerCase();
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
 */
export function pickDropTab(
  pattern: string,
  candidates: readonly DropCandidate[],
  { selected, private: inPrivate = false }: { selected: string | null; private?: boolean },
): DropPick {
  const matches = candidates.filter(
    (c) => !c.agent && !!c.private === inPrivate && dropMatches(pattern, c.url),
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
