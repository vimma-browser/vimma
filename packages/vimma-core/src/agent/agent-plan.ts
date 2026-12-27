/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `vimma_plan` (docs/specs/agent-browser-parity.md P23; security.md M109): an agent states its
// task in one line and the sites it will use, and the user answers once. The question shows the
// sites as the agent's claim; `y` or `a` answers as the first call's question does, and the
// sites join the task's sites (agent-task-sites T3), so that writing there raises no site
// question. Nothing else changes: the checkpoints, the show question and the downloads that ask
// still ask, and a site outside the plan asks as before. Pure: the host turns each host into its
// registrable domain.

import { configSiteHost, quotedEntry } from "./task-sites.ts";

/** The MCP tool. */
export const PLAN_TOOL = "vimma_plan";

/**
 * The longest task, in characters: one line the question shows whole, so that the user reads
 * every word the agent wrote beside the sites.
 */
export const MAX_PLAN_TASK = 120;

/** The most sites one plan names: each is shown whole, in bold, on the question's line. */
export const MAX_PLAN_SITES = 10;

/** The longest host name an entry may be, in characters (a DNS name's limit). */
export const MAX_PLAN_HOST = 253;

/** A line break, a control, format (bidi, zero-width), private or unassigned character. */
const NOT_PLAIN = /[\p{C}\p{Zl}\p{Zp}]/u;

/** Why `task` is not a plan's task, in behaviour 2's form, or null. */
export function planTaskProblem(task: unknown): string | null {
  if (typeof task !== "string" || !task.trim()) {
    return `the task is empty: pass task, one line of at most ${MAX_PLAN_TASK} characters`;
  }
  if (NOT_PLAIN.test(task)) {
    return "the task holds a line break or a control character: pass it as one line of plain text";
  }
  if ([...task].length > MAX_PLAN_TASK) {
    return `the task is longer than ${MAX_PLAN_TASK} characters: say it in one shorter line`;
  }
  return null;
}

/**
 * Names that reach the user's own machine or network, never a public site: special-use names
 * (RFC 6761 `localhost`, RFC 6762 `local`, RFC 8375 `home.arpa`, ICANN's `internal`) and the
 * private-use ones routers and companies commonly set up. Firefox resolves `*.localhost` to the
 * machine itself (network.dns.native-is-localhost).
 */
const LOCAL_SUFFIXES = Object.freeze([
  "localhost",
  "localdomain",
  "local",
  "home.arpa",
  "internal",
  "intranet",
  "lan",
  "corp",
  "home",
  "private",
]);

/** An IPv4 address, or a name of numbers and dots the URL parser reads as one. */
const NUMBERS = /^[0-9.]+$/;

/**
 * Whether `host` (as a URL's hostname gives it, in ASCII) reaches the user's own machine or
 * network by its form alone: no host, an address of numbers or an IPv6 address, a single label,
 * or a name under a local suffix. A name under no known public suffix is one too, which only the
 * browser's list can tell (docs/specs/agent-one-question.md behaviour 12, decision 8).
 */
export function isLocalName(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!h || h.includes(":") || NUMBERS.test(h) || !h.includes(".")) return true;
  return LOCAL_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

/**
 * An entry of a plan's `sites`: a host name as `[mcp] sites` takes one (configSiteHost), in its
 * ASCII form, or why it is not one, in behaviour 2's form. A local name (no dot, or under a local
 * suffix) or an address of numbers is refused: a plan is the agent's claim, and a yes by habit must not let an agent write
 * to the user's own devices unasked; the user's config.toml can list one (P24).
 */
export function planSiteHost(entry: string): { host: string } | { problem: string } {
  const quoted = quotedEntry(String(entry));
  const found = configSiteHost(String(entry));
  if ("problem" in found) {
    // configSiteHost says "it is not a host name" for a name it cannot read: name the next step.
    const next = found.problem.startsWith("it is not")
      ? "write it as the browser shows it, such as shop.example"
      : found.problem;
    return { problem: `${quoted} in sites is not a host name: ${next}` };
  }
  if (NUMBERS.test(found.host)) {
    return {
      problem: `${quoted} in sites is an address of numbers: a plan names sites by their names; open it with vimma_open, which asks the user`,
    };
  }
  const host = found.host;
  if (!host.includes(".") || LOCAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) {
    return {
      problem: `${quoted} in sites is a local name: a plan names public sites; open it with vimma_open, which asks the user`,
    };
  }
  return found;
}
