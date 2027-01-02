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
  if (h.includes(":") || NUMBERS.test(h) || !h.includes(".")) return true;
  return LOCAL_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

/** An IPv4 address as its four numbers, or null. */
function ipv4(addr: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (!m) return null;
  const n = m.slice(1).map(Number);
  return n.every((x) => x <= 255) ? n : null;
}

/** Whether an IPv4 address is of the user's machine or network (RFC 1918, 6598, 3927, 1122). */
function privateV4([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Whether `addr`, the address a response came from (`nsIHttpChannelInternal.remoteAddress`), is
 * of the user's own machine or network (docs/specs/agent-one-question.md behaviour 12; security.md
 * M117): loopback, private, shared, link-local or unspecified IPv4, and loopback, unspecified,
 * unique local, link-local or IPv4-mapped such IPv6. A name with a public suffix can resolve to
 * one (a router's own name, a wildcard DNS name, a rebinding), so the name alone cannot tell.
 */
export function isPrivateAddress(addr: string): boolean {
  const a = addr
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  const v4 = ipv4(a);
  if (v4) return privateV4(v4);
  if (!a.includes(":") || !/^[0-9a-f:.]+$/.test(a)) return false;
  const mapped = /^::ffff:(.+)$/.exec(a)?.[1];
  if (mapped) {
    const dotted = ipv4(mapped);
    if (dotted) return privateV4(dotted);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (!hex) return false;
    // Only the first two bytes say whose network it is (privateV4 reads no more).
    const hi = parseInt(hex[1]!, 16);
    return privateV4([hi >> 8, hi & 255]);
  }
  if (a === "::" || a === "::1") return true;
  const first = parseInt(a.split(":")[0] || "0", 16);
  // fc00::/7 unique local, fe80::/10 link-local.
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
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
