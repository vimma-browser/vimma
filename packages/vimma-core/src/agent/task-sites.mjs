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

/** The allowance key of a site the task may write to (T3). @param {string} site */
export const siteKey = (site) => `site:${site}`;

/**
 * Whether an allowance key is a task's site (T3) rather than a form's button (K5).
 * @param {unknown} key
 */
export const isSiteKey = (key) => typeof key === "string" && key.startsWith("site:");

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
 * @param {string} text
 * @returns {string[]}
 */
export function hostsInText(text) {
  /** @type {string[]} */
  const hosts = [];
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
 * @param {{ password?: unknown, card?: unknown } | null | undefined} secrets
 */
export function secretWords(secrets) {
  const password = !!secrets?.password;
  const card = !!secrets?.card;
  if (password && card) return "asks for a password and a payment card";
  if (password) return "asks for a password";
  if (card) return "asks for a payment card";
  return "";
}
