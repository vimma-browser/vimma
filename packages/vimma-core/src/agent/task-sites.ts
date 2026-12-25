/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Task sites (docs/specs/agent-task-sites.md; security.md M95, M96): reading the web is free, and
// writing to a new site asks once. Under a grant, an address an agent writes itself (an open, a
// fill, a proposal's description) to a site outside the task's sites asks once per site, and the
// gate holds each site the user allowed as an allowance key of the grant (`site:<site>`, the
// AgentQueue's `allowed` set, mcp-consequence K5), which ends with the grant. A link the page
// offers carries none of the agent's text, so following it stays unasked. Pure: the host side
// turns a host into its registrable domain (Services.eTLD).

/** What a question adds for an address on a site the task has not used (T5). */
export const NEW_SITE = "a site this task has not used";

/** The hint of that question: `y` adds the site to the task for the rest of the grant. */
export const NEW_SITE_HINT = "y allow this site · n deny";

/** The allowance key of a site the task may write to (T3). */
export const siteKey = (site: string) => `site:${site}`;

/** Whether an allowance key is a task's site (T3) rather than a form's button (K5). */
export const isSiteKey = (key: unknown) => typeof key === "string" && key.startsWith("site:");

/** The most hosts one message gives the task (T2): a long paste adds no more. */
export const MAX_TEXT_HOSTS = 64;

// A host name as a person writes one: labels of letters, digits and hyphens joined by dots,
// starting with a letter or digit, ending in a label of two or more letters; or an IPv4 address,
// or `localhost`, which a person names for a device or a server of their own. Not preceded or
// followed by a character that would make it the middle of a longer name.
const HOST =
  /(?<![\p{L}\p{N}.-])(?:[\p{L}\p{N}][\p{L}\p{N}-]*(?:\.[\p{L}\p{N}][\p{L}\p{N}-]*)*\.\p{L}{2,}|(?:\d{1,3}\.){3}\d{1,3}|localhost)(?![\p{L}\p{N}-]|\.[\p{L}\p{N}])/giu;

/**
 * The host names the user's own message names (T2), lower case, each once, in the order
 * written, at most MAX_TEXT_HOSTS: an address, a bare name (`k-ruoka.fi`) or an e-mail address's
 * domain. The site of each is the host side's to work out.
 */
export function hostsInText(text: string): string[] {
  const hosts: string[] = [];
  for (const m of String(text).matchAll(HOST)) {
    const host = m[0].toLowerCase();
    if (!hosts.includes(host)) hosts.push(host);
    if (hosts.length >= MAX_TEXT_HOSTS) break;
  }
  return hosts;
}

/**
 * The show and pay questions' words for the fields a page asks for (T7): a password field, a
 * payment card field, or both; empty when it has neither.
 */
export function secretWords(
  secrets: { password?: unknown; card?: unknown } | null | undefined,
): string {
  const password = !!secrets?.password;
  const card = !!secrets?.card;
  if (password && card) return "asks for a password and a payment card";
  if (password) return "asks for a password";
  if (card) return "asks for a payment card";
  return "";
}

/**
 * An entry's characters that would hide, reorder or fake its quotes in a warning, written as
 * `\uXXXX`: a quote, marks that sit on the next character, spaces other than the plain one, and
 * every control, format, private, unassigned or surrogate code unit.
 */
const UNSEEN = /["\p{C}\p{M}\p{Zl}\p{Zp}]|(?! )\p{Zs}/gu;

/** An entry of `[mcp] sites` as a warning quotes it, on one line and in reading order. */
export const quotedEntry = (entry: string) =>
  `"${entry.replace(UNSEEN, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;

/** A label as a host name has one: letters, digits and inner hyphens. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * An entry of `[mcp] sites` (docs/specs/agent-browser-parity.md P24; security.md M105): a host
 * name as written, in its ASCII form, which the host side turns into its site; or why it is not
 * one. Strict, because the list removes a question: only a bare host is taken, never a pattern,
 * an address, a port or a user name, which could be read as more or other than the user meant,
 * and a name the URL parser would rewrite (`1.2`, `0x7f.0.0.1`) is refused rather than guessed.
 */
export function configSiteHost(entry: string): { host: string } | { problem: string } {
  const not = (problem: string) => ({ problem });
  if (!entry || /[\s\p{C}\p{Z}[\]%]/u.test(entry)) return not("it is not a host name");
  if (entry.includes("*")) return not("a host covers its whole site, so no wildcard is needed");
  if (/[/\\]/.test(entry)) return not("write the host alone, without https:// or a path");
  if (entry.includes("@")) return not("write the host alone, without a user name");
  if (entry.includes(":")) return not("write the host alone, without a port");
  if (entry.startsWith(".") || entry.endsWith(".")) {
    return not("write the host alone, without a leading or trailing dot");
  }
  let host: string;
  try {
    host = new URL(`http://${entry}/`).hostname;
  } catch {
    return not("it is not a host name");
  }
  if (!host.split(".").every((l) => LABEL.test(l))) return not("it is not a host name");
  // Label by label as written: an ASCII label must come out as written (case aside), and an
  // international one as its own `xn--` label, so that no character the parser folds into ASCII,
  // drops or turns into a dot (a fullwidth letter or dot, a joiner, a variation selector) gives a
  // site other than the one written.
  const written = entry.split(".");
  const parsed = host.split(".");
  const asWritten =
    written.length === parsed.length &&
    written.every((label, i) => {
      const ascii = [...label].every((c) => c.charCodeAt(0) < 0x80);
      return ascii ? parsed[i] === label.toLowerCase() : parsed[i]!.startsWith("xn--");
    });
  if (!asWritten) return not("it is not a host name as written; write it as the browser shows it");
  return { host };
}
