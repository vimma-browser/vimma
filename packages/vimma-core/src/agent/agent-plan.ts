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

/** IPv6 groups as numbers, or null; `dotted` lets the last one be IPv4's dotted form (two groups). */
function groups(parts: string[], dotted: boolean): number[] | null {
  const out: number[] = [];
  for (const [i, p] of parts.entries()) {
    const v4 = dotted && i === parts.length - 1 ? ipv4(p) : null;
    if (v4) out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
    // A dotted part that is no IPv4 address fails here too, by its dots.
    else if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
    else out.push(parseInt(p, 16));
  }
  return out;
}

/**
 * An IPv6 address as its sixteen bytes, or null: eight groups, or fewer around one `::`, the last
 * two of which may be written as an IPv4 address (RFC 4291 section 2.2), in lower case.
 */
function ipv6(addr: string): number[] | null {
  const halves = addr.split("::");
  const split = (s: string) => (s ? s.split(":") : []);
  let words: number[] | null;
  if (halves.length === 1) {
    words = groups(split(addr), true);
    if (words?.length !== 8) return null;
  } else if (halves.length === 2) {
    const head = groups(split(halves[0]!), false);
    const tail = groups(split(halves[1]!), true);
    if (!head || !tail || head.length + tail.length > 7) return null;
    words = [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    return null;
  }
  return words.flatMap((w) => [w >> 8, w & 255]);
}

/**
 * Where a local-use NAT64 address (64:ff9b:1::/48, RFC 8215) may carry its IPv4 address: the
 * network picks a prefix of 48, 56, 64 or 96 bits inside it, and RFC 6052 section 2.2 places the
 * four bytes after it, skipping byte 8. The address does not say which, so each is read.
 */
const LOCAL_NAT64 = [
  [6, 7, 9, 10],
  [7, 9, 10, 11],
  [9, 10, 11, 12],
  [12, 13, 14, 15],
];

/**
 * Whether `addr`, the address a response came from (`nsIHttpChannelInternal.remoteAddress`), is
 * of the user's own machine or network (docs/specs/agent-one-question.md behaviour 12; security.md
 * M117): loopback, private, shared, link-local or unspecified IPv4, and loopback, unspecified,
 * unique local or link-local IPv6, or IPv6 that carries such an IPv4 address: IPv4-mapped
 * (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96), IPv4-compatible (::/96), and NAT64 (64:ff9b::/96 and 64:ff9b:1::/48), whose
 * gateway passes the connection on to the IPv4 address inside. A name with a public suffix can
 * resolve to one (a router's own name, a wildcard DNS name, a rebinding), so the name alone
 * cannot tell.
 */
export function isPrivateAddress(addr: string): boolean {
  const a = addr
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  const v4 = ipv4(a);
  if (v4) return privateV4(v4);
  const b = ipv6(a);
  if (!b) return false;
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  // ::/96 (with :: and ::1), ::ffff:0:0/96 and ::ffff:0:0:0/96 (RFC 6145).
  const ffff = (i: number) => b[i] === 255 && b[i + 1] === 255;
  if (zero(0, 10) && (zero(10, 12) || ffff(10))) return privateV4(b.slice(12));
  if (zero(0, 8) && ffff(8) && zero(10, 12)) return privateV4(b.slice(12));
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (zero(4, 12)) return privateV4(b.slice(12));
    // Byte 8 and the bytes after the IPv4 address are not checked: a translator need not check
    // them either. A reading that starts with 0 is the zero bytes of another form's, since
    // 0.0.0.0/8 reaches no host.
    return (
      b[4] === 0 &&
      b[5] === 1 &&
      LOCAL_NAT64.some((at) => {
        const v4 = at.map((i) => b[i]!);
        return v4[0] !== 0 && privateV4(v4);
      })
    );
  }
  // fc00::/7 unique local, fe80::/10 link-local.
  return (b[0]! & 0xfe) === 0xfc || (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80);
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
