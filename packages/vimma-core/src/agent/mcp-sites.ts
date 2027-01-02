/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:mcp sites` (docs/specs/agent-browser-parity.md behaviour 14; security.md M101): for each
// connected agent, its grant and how long it lasts, the sites its task may use, and the buttons
// allowed with `a always here`, one row each, so the user sees what they allowed and ends one
// allowance with `d` without ending the rest. Pure: the host gathers the gate's state and the
// task's sites, and acts on the row a key names.

import { isBuiltinConn } from "./agent.ts";
import { pageText } from "./agent-checkpoint.ts";
import { clientName } from "./agent-prompt.ts";
import { isSiteKey } from "./task-sites.ts";
import { truncate } from "../ui/statusbar.ts";
import type { ConnId } from "./agent.ts";
import type { Label } from "./agent-prompt.ts";

/** The key that ends the selected row's allowance: the picker's, which reads it. */
export { MCP_SITES_KEY } from "../ui/picker.ts";

/** The widest an agent's name or a button's text is shown, in columns. */
const NAME_COLUMNS = 60;

/**
 * One connected agent as the host reads it. `grant`: when its grant ends, 0 for none, Infinity
 * for the whole connection; `allowed`: the keys its grant holds (AgentQueue.allowances);
 * `answered`: the sites of addresses the user answered yes, which last as long as the connection
 * (agent-task-sites T3); `named`: the sites the user named in a conversation or gave it a tab of
 * (T2); `planned`: the sites of the agent's plans the user answered yes, which last as long as
 * the connection too (agent-browser-parity P23); `everyTask`: whether a site is every task's (the default search engine's, a service's),
 * which `d` cannot take away and which is therefore not listed; `config`: the sites of
 * config.toml's `[mcp] sites` (P24), every task's too, but listed apart, since the user put them
 * there and may want to see them.
 */
export type SitesAgent = {
  conn: ConnId;
  label: Label;
  grant: number;
  allowed: readonly { key: string; left?: number }[];
  answered: readonly string[];
  named: readonly string[];
  planned?: readonly string[];
  everyTask?: (site: string) => boolean;
  config?: readonly string[];
};

/** A row of `:mcp sites`: `what` is its first cell, `display` the allowance, `detail` its end. */
export type AllowanceItem = {
  kind: "allowance";
  allowanceId: string;
  /** the agent's connection, so that two agents of one name are two sections */
  section: string;
  /** the section's heading: the agent as its questions name it */
  heading: string;
  /** `:mcp notes` lists a site note's kind here (docs/specs/agent-site-notes.md behaviour 11) */
  what: "grant" | "site" | "config" | "button" | "search" | "sign-in" | "hand-off";
  display: string;
  detail: string;
  /** never */
  active: boolean;
};

/** What `d` on a row ends, read back from its id. */
export type SitesRow =
  | { what: "grant"; conn: ConnId }
  | { what: "site"; conn: ConnId; site: string }
  | { what: "config"; conn: ConnId; site: string }
  | { what: "button"; conn: ConnId; key: string };

/** Where a site of `[mcp] sites` comes from, as its row says. */
const CONFIG_DETAIL = "[mcp] sites in config.toml";

/** A form allowance's key (agent-checkpoint allowanceKey) as its parts, or null for another. */
function buttonOf(key: string) {
  let parts: unknown;
  try {
    parts = JSON.parse(key);
  } catch /* Stryker disable next-line BlockStatement: parts stays undefined, refused below */ {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== 4) return null;
  if (!parts.every((p) => typeof p === "string")) return null;
  const [site, method, to, text] = parts as [string, string, string, string];
  return { site, method, to, text };
}

/** Page or agent text as one line of at most NAME_COLUMNS, without reordering characters. */
const shown = (s: string) => truncate(pageText(s), NAME_COLUMNS, "end");

/**
 * A form's destination: its scheme and host whole, since a short address is where a look-alike
 * host hides, and a long path cut in the middle; the row's cell cuts what the window cannot show.
 */
function destination(to: string) {
  const text = pageText(to);
  const at = text.indexOf("/", text.indexOf("//") + 2);
  if (text.indexOf("//") < 0 || at < 0) return text;
  // Stryker disable next-line StringLiteral: truncate cuts in the middle for any word but "end"
  return text.slice(0, at) + truncate(text.slice(at), 2 * NAME_COLUMNS, "middle");
}

/**
 * A button as the list and the notice name it: its text in quotes, cut, and its site whole, so
 * that a long name keeps the suffix that says whose it is.
 */
const buttonName = (b: { site: string; text: string }) =>
  `"${shown(b.text)}" on ${pageText(b.site)}`;

function grantDetail(a: SitesAgent, now: number) {
  if (!(a.grant > now)) return "";
  if (a.grant === Infinity) {
    return isBuiltinConn(a.conn) ? "until the task ends" : "until the agent quits";
  }
  return `${Math.max(1, Math.ceil((a.grant - now) / 60_000))}m left`;
}

/**
 * The rows of `:mcp sites`, an agent at a time in the order given: its grant, then the sites
 * its task may use by name, each once with the longest of its ends (a site of `[mcp] sites` as
 * that, whatever else holds it, since `d` cannot end it), then the buttons allowed in the order
 * allowed. A token service's cover is neither a site nor a button and is not listed
 * here; it ends with the grant.
 * @param now  the time, for the grant's minutes left
 */
export function sitesItems(agents: readonly SitesAgent[], now: number): AllowanceItem[] {
  const out: AllowanceItem[] = [];
  for (const a of agents) {
    const section = JSON.stringify(a.conn);
    const heading = truncate(clientName(a.label), NAME_COLUMNS, "end");
    const row = (what: AllowanceItem["what"], id: unknown[], display: string, detail: string) =>
      out.push({
        kind: "allowance",
        allowanceId: JSON.stringify(id),
        section,
        heading,
        what,
        display,
        detail,
        active: false,
      });
    const granted = a.grant > now;
    const allows = granted ? "requests run without asking" : "no grant: each request asks";
    row("grant", ["grant", a.conn], allows, grantDetail(a, now));
    // Stryker disable next-line ArrayDeclaration: an entry that is not an object names no key, so no row
    const keys = granted ? a.allowed : [];
    const sites: Map<string, string> = new Map();
    for (const { key } of keys) {
      if (isSiteKey(key)) sites.set(key.slice("site:".length), "allowed until the grant ends");
    }
    for (const site of a.answered) sites.set(site, "allowed until the agent quits");
    for (const site of a.planned ?? []) sites.set(site, "in its plan, until the agent quits");
    for (const site of a.named) sites.set(site, "named in the conversation");
    const config = new Set(a.config ?? []);
    for (const site of config) sites.set(site, CONFIG_DETAIL);
    for (const site of [...sites.keys()].sort()) {
      if (!site || a.everyTask?.(site)) continue;
      if (config.has(site)) row("config", ["config", a.conn, site], pageText(site), CONFIG_DETAIL);
      else row("site", ["site", a.conn, site], pageText(site), sites.get(site) as string);
    }
    for (const { key, left } of keys) {
      const b = isSiteKey(key) ? null : buttonOf(key);
      if (!b) continue;
      const sends = left === undefined ? "" : ` · ${left} send${left === 1 ? "" : "s"} left`;
      row(
        "button",
        ["button", a.conn, key],
        buttonName(b),
        `${shown(b.method)} ${destination(b.to)}${sends}`,
      );
    }
  }
  return out;
}

const isConn = (c: unknown): c is ConnId =>
  (typeof c === "string" && c !== "") || Number.isSafeInteger(c);

/** The row a `:mcp sites` id names, or null for an id it did not make. */
export function sitesRow(id: string): SitesRow | null {
  let parts: unknown;
  try {
    parts = JSON.parse(id);
  } catch /* Stryker disable next-line BlockStatement: parts stays undefined, refused below */ {
    return null;
  }
  if (!Array.isArray(parts) || !isConn(parts[1])) return null;
  const [what, conn, value] = parts as [unknown, ConnId, unknown];
  if (what === "grant" && parts.length === 2) return { what, conn };
  if (typeof value !== "string" || !value || parts.length !== 3) return null;
  if (what === "site" || what === "config") return { what, conn, site: value };
  if (what === "button") return { what, conn, key: value };
  return null;
}

/**
 * What `d` says. `ended`: there was such an allowance to end.
 * @param name  the agent, as the row's heading names it
 */
export function sitesEndText(row: SitesRow, name: string, ended: boolean): string {
  if (row.what === "grant") {
    return ended
      ? `mcp: ended ${name}'s grant; each request asks again`
      : `mcp: ${name} has no grant to end`;
  }
  if (!ended) return "mcp: that allowance had already ended";
  // P24: only the user's file lists it, so only an edit of the file takes it away.
  if (row.what === "config") {
    return `mcp: ${pageText(row.site)} is in ${CONFIG_DETAIL}; remove it there for writing there to ask`;
  }
  if (row.what === "site") {
    return `mcp: ${pageText(row.site)} is no longer a site of ${name}'s task; writing there asks again`;
  }
  const b = buttonOf(row.key);
  return `mcp: ${name} asks again before ${b ? buttonName(b) : "that button"}`;
}
