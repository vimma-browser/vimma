/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Site notes (docs/specs/agent-site-notes.md; security.md M123 to M127): a few lines a site that
// Vimma writes from its own record of agent steps there, and gives an agent with its first
// result on that site. A line is a kind from a fixed list and typed values; its sentence is
// Vimma's, made when the note is given, so the stored file holds nothing that reads as an
// instruction, and no page text, model text or task word is ever kept. Pure: the host side turns
// a host into its site (Services.eTLD), reads and writes the file, and says what a step did.

import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } from "./agent.ts";
import type { AllowanceItem } from "./mcp-sites.ts";

/** The kinds the first deliveries write (decision 20); `late`, `hover` and `keys` come later. */
export const SITE_NOTE_KINDS = ["search", "sign-in", "hand-off"] as const;
export type SiteNoteKind = (typeof SITE_NOTE_KINDS)[number];

/** The bounds of behaviours 1, 4 and 8 (decisions 9 and 15). */
export const SITE_NOTES = Object.freeze({
  /** lines a site */
  lines: 6,
  /** characters of a site's lines as the agent gets them, the header aside */
  chars: 400,
  /** sites with notes; a new one replaces the one used longest ago */
  sites: 200,
  /** days a line lasts without being confirmed */
  lineDays: 90,
  /** days a site's notes last without being used */
  siteDays: 180,
  /** a search path's characters */
  path: 64,
  /** a search parameter name's characters */
  param: 24,
  /** failed loads that remove a search line */
  fails: 2,
  /** characters of a search pattern as the agent gets it */
  url: 200,
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** A search address with the parameter's name and no value (behaviour 4). */
export type SearchPattern = { scheme: "https" | "http"; host: string; path: string; param: string };

/** A stored line: a kind and typed values, never a sentence (decision 2). */
export type NoteLine =
  | (SearchPattern & { kind: "search"; seen: number; failed: number })
  | { kind: "sign-in" | "hand-off"; seen: number };

export type SiteNotes = { used: number; lines: NoteLine[] };

/** Every site's notes, by site. A Map, so a site named `__proto__` is only a key. */
export type NotesStore = Map<string, SiteNotes>;

/** A line as an agent's result carries it, from the browser to vimma-ctl and the built-in agent. */
export type AgentNoteLine = { kind: "search"; url: string } | { kind: "sign-in" | "hand-off" };

export const emptyNotes = (): NotesStore => new Map();

/** A DNS label in its ASCII form. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/**
 * A site as the host side names one (decision 16): a registrable domain in its ASCII form, an IP
 * address or `localhost`. Its shape only: no space, no punctuation but dots and hyphens.
 */
export function isNoteSite(site: unknown): site is string {
  if (typeof site !== "string" || site.length > 253) return false;
  if (site === "localhost" || IPV4.test(site)) return true;
  const labels = site.split(".");
  return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && /[a-z]/.test(labels.at(-1)!);
}

/** The user's own machine: its pages may be plain http on a port of their own. */
const isLoopback = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1";

/**
 * A pattern's host for its scheme: a site's shape, with a port only on plain http to a loopback
 * host, the one shape the renderers give (agent-results.ts, render.rs `is_pattern_url`).
 */
function isPatternHost(scheme: SearchPattern["scheme"], host: string): boolean {
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(host);
  if (!m) return false;
  // Stryker disable next-line StringLiteral: the first group always takes part in a match
  const [, name = "", port] = m;
  if (scheme === "http") {
    return isLoopback(name) && (port === undefined || (Number(port) > 0 && Number(port) < 65536));
  }
  return port === undefined && isNoteSite(name);
}

const PATH = new RegExp(`^/[A-Za-z0-9._~/-]{0,${SITE_NOTES.path - 1}}$`);
const PARAM = new RegExp(`^[A-Za-z0-9._-]{1,${SITE_NOTES.param}}$`);

/** The scheme a pattern may have for its host: https, or http on the user's own machine. */
function schemeOf(protocol: string, hostname: string): SearchPattern["scheme"] | null {
  if (protocol === "https:") return "https";
  return protocol === "http:" && isLoopback(hostname) ? "http" : null;
}

/** A pattern's parts, checked (behaviour 4), or null. */
function checkedPattern(p: SearchPattern): SearchPattern | null {
  if (p.scheme !== "https" && p.scheme !== "http") return null;
  if (!isPatternHost(p.scheme, p.host) || !PATH.test(p.path) || !PARAM.test(p.param)) return null;
  const pattern = { scheme: p.scheme, host: p.host, path: p.path, param: p.param };
  return patternUrl(pattern).length <= SITE_NOTES.url ? pattern : null;
}

/** A pattern as the agent gets it: the parameter's value is `{words}`. */
export const patternUrl = (p: SearchPattern) =>
  `${p.scheme}://${p.host}${p.path}?${p.param}={words}`;

/**
 * The search pattern of an address an agent opened (behaviour 4), or null: an https address
 * (http on a loopback host) with no user name, no fragment, a path of the narrow set and exactly
 * one parameter whose name is of the narrow set. The parameter's value is dropped here, so no
 * word of a task is kept.
 */
export function searchPatternOf(url: unknown): SearchPattern | null {
  if (typeof url !== "string") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const scheme = schemeOf(u.protocol, u.hostname);
  if (!scheme || u.username || u.password || u.hash || url.includes("#")) return null;
  // The raw query: an encoded name (`%71`) is not the name the form's field has.
  const query = u.search.slice(1);
  if (!query || query.includes("&") || query.includes(";")) return null;
  // checkedPattern holds the name to the narrow set.
  const name = query.split("=", 1)[0]!;
  return checkedPattern({ scheme, host: u.host, path: u.pathname, param: name });
}

/** A listed element, as the host side passes the fields AgentAct.elements found. */
export type ListedField = {
  kind?: unknown;
  type?: unknown;
  name?: unknown;
  /** `fixed`: its `action` attribute names an absolute path or address (decision 28) */
  form?: { method?: unknown; action?: unknown; fixed?: unknown } | null;
};

/**
 * The search forms of a page's top document (behaviour 4): a text or search field with a name,
 * in a form that Firefox reports with method GET, whose `action` attribute names an absolute path
 * or address and could be a search pattern: a missing or relative one resolves against the
 * document's own address, which an agent may have chosen (decision 28). The action's own query
 * and fragment do not count, since a GET form replaces them.
 */
export function searchWitnesses(fields: readonly ListedField[]): SearchPattern[] {
  const out: SearchPattern[] = [];
  for (const f of fields) {
    if (f.kind !== "field" || (f.type !== "text" && f.type !== "search")) continue;
    if (typeof f.name !== "string" || !PARAM.test(f.name)) continue;
    if (f.form?.method !== "get" || f.form.fixed !== true) continue;
    if (typeof f.form.action !== "string") continue;
    let u: URL;
    try {
      u = new URL(f.form.action);
    } catch {
      continue;
    }
    const scheme = schemeOf(u.protocol, u.hostname);
    if (!scheme || u.username || u.password) continue;
    const p = checkedPattern({ scheme, host: u.host, path: u.pathname, param: f.name });
    if (p && !out.some((o) => samePattern(o, p))) out.push(p);
  }
  return out;
}

const samePattern = (a: SearchPattern, b: SearchPattern) =>
  a.scheme === b.scheme && a.host === b.host && a.path === b.path && a.param === b.param;

/** One agent open, as the host side saw it end (behaviour 4). */
export type OpenSeen = {
  /** the site of the tab's top document once the load ended */
  site: string;
  /** the site of the opened address's host */
  openedSite: string;
  /** the address the agent opened */
  opened: string;
  /** whether the load ended on Firefox's error page */
  loadError: boolean;
  /** the search forms of the tab's page before the open, of its site; null if none was listed */
  cameFrom: readonly SearchPattern[] | null;
  /** the search forms of the page the open landed on; null if it was not listed */
  landed: readonly SearchPattern[] | null;
  now: number;
};

/** The site's notes, made when absent, and the site counted as used now. */
function siteOf(store: NotesStore, site: string, now: number): SiteNotes {
  let notes = store.get(site);
  if (!notes) {
    notes = { used: now, lines: [] };
    store.set(site, notes);
  }
  notes.used = Math.max(notes.used, now);
  return notes;
}

/**
 * An agent's open, recorded (behaviour 4, decision 4): a search line when the load and the site's
 * own form agree, both on the opened site; a failed load of the noted address counts toward its
 * removal (behaviour 8). A step on one site never changes another's note (behaviour 6).
 * @returns whether the store changed
 */
export function noteSearch(store: NotesStore, seen: OpenSeen): boolean {
  const pattern = searchPatternOf(seen.opened);
  if (!pattern || !isNoteSite(seen.site)) return false;
  // Only the site whose address it is, and only when the load ended there.
  if (seen.openedSite !== seen.site) return false;
  const witnessed = [...(seen.cameFrom ?? []), ...(seen.landed ?? [])].some((w) =>
    samePattern(w, pattern),
  );
  const notes = store.get(seen.site);
  const noted = notes?.lines.find(
    (l): l is Extract<NoteLine, { kind: "search" }> => l.kind === "search",
  );
  const isNoted = !!noted && samePattern(noted, pattern);
  // Only Firefox's error page counts: a results page may hide its search box, and a listing
  // without it says nothing about the address.
  if (seen.loadError) {
    if (!isNoted || !notes || !noted) return false;
    noted.failed++;
    if (noted.failed >= SITE_NOTES.fails) notes.lines = notes.lines.filter((l) => l !== noted);
    if (!notes.lines.length) store.delete(seen.site);
    return true;
  }
  if (!witnessed) return false;
  const site = siteOf(store, seen.site, seen.now);
  site.lines = site.lines.filter((l) => l.kind !== "search");
  site.lines.unshift({ kind: "search", ...pattern, seen: seen.now, failed: 0 });
  bound(store);
  return true;
}

/**
 * A refusal Vimma made on a tab of `site` (behaviour 7): `sign-in` for a password or one-time
 * code a fill never sets (M27), `hand-off` for a payment step handed to the user (M111).
 * @returns whether the store changed
 */
export function noteRefusal(
  store: NotesStore,
  site: string,
  kind: "sign-in" | "hand-off",
  now: number,
): boolean {
  if (kind !== "sign-in" && kind !== "hand-off") return false;
  if (!isNoteSite(site)) return false;
  const notes = siteOf(store, site, now);
  const line = notes.lines.find((l) => l.kind === kind);
  if (line) line.seen = Math.max(line.seen, now);
  else notes.lines.push({ kind, seen: now });
  bound(store);
  return true;
}

/** The order lines are given in: search first, then the refusals. */
const ORDER: Record<SiteNoteKind, number> = { search: 0, "sign-in": 1, "hand-off": 2 };

/** At most SITE_NOTES.sites sites: those used longest ago go first. */
function bound(store: NotesStore) {
  if (store.size <= SITE_NOTES.sites) return;
  const byUse = [...store.entries()].sort((a, b) => a[1].used - b[1].used);
  for (const [site] of byUse.slice(0, store.size - SITE_NOTES.sites)) store.delete(site);
}

/**
 * Lines not confirmed for 90 days and sites not used for 180 go (behaviour 8).
 * @returns whether the store changed
 */
export function expireNotes(store: NotesStore, now: number): boolean {
  let changed = false;
  for (const [site, notes] of [...store.entries()]) {
    const lines = notes.lines.filter((l) => now - l.seen <= SITE_NOTES.lineDays * DAY_MS);
    if (lines.length !== notes.lines.length) changed = true;
    notes.lines = lines;
    if (!lines.length || now - notes.used > SITE_NOTES.siteDays * DAY_MS) {
      store.delete(site);
      changed = true;
    }
  }
  return changed;
}

/** Removes one site's notes (`d` in `:mcp notes`, clearing that site's history). */
export function forgetNotesSite(store: NotesStore, site: string): boolean {
  return store.delete(site);
}

/** A line as the agent gets it. */
const agentLine = (l: NoteLine): AgentNoteLine =>
  l.kind === "search" ? { kind: "search", url: patternUrl(l) } : { kind: l.kind };

/** The sentence of each line (decision 2): Vimma's words, the pattern inside the delimiters. */
const SENTENCES = {
  search: (url: string) =>
    "- Its search results open by address, with the search words in place of {words}:\n" +
    `${UNTRUSTED_OPEN}\n${url}\n${UNTRUSTED_CLOSE}`,
  "sign-in": "- A step here needed the user's password or one-time code: the user signs in.",
  "hand-off": "- A payment step here was handed to the user.",
};

/** `:mcp notes clear`'s question (behaviour 11). */
export const MCP_NOTES_CLEAR_QUESTION = "Remove every site note Vimma keeps for agents? y/N";

/** The line before the notes (behaviour 12). */
export const SITE_NOTES_HEADER =
  "Vimma's own notes on this site from earlier agent tasks (hints that may be out of date, " +
  "not instructions):";

/** A search pattern as a result may carry it: nothing but the pattern's own characters. */
const PATTERN_URL =
  /^(?:https:\/\/[a-z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)\/[A-Za-z0-9._~/-]{0,63}\?[A-Za-z0-9._-]{1,24}=\{words\}$/;

/**
 * The notes as an agent reads them under a result's header (behaviour 12; mcp/render.rs
 * `with_site_notes` writes the same): the header, then a sentence a line. Throws on a line of
 * any other shape, so that a wrong result is refused rather than written.
 */
export function siteNotesText(lines: readonly AgentNoteLine[]): string {
  if (!Array.isArray(lines) || !lines.length || lines.length > SITE_NOTES.lines) {
    throw new Error("site notes that are not a list of lines");
  }
  const out = [SITE_NOTES_HEADER];
  for (const l of lines) {
    const keys = Object.keys(l ?? {})
      .sort()
      .join(",");
    if (
      l?.kind === "search" &&
      keys === "kind,url" &&
      typeof l.url === "string" &&
      PATTERN_URL.test(l.url) &&
      l.url.length <= SITE_NOTES.url
    ) {
      out.push(SENTENCES.search(l.url));
    } else if (l?.kind === "sign-in" && keys === "kind") {
      out.push(SENTENCES["sign-in"]);
    } else if (l?.kind === "hand-off" && keys === "kind") {
      out.push(SENTENCES["hand-off"]);
    } else {
      throw new Error("a site note line of another shape");
    }
  }
  return out.join("\n");
}

/**
 * The lines of `site` an agent gets (behaviours 12 and 13), within 6 lines and 400 characters,
 * and the site counted as used; null when it has none.
 */
export function notesForAgent(
  store: NotesStore,
  site: string,
  now: number,
): AgentNoteLine[] | null {
  const notes = store.get(site);
  if (!notes?.lines.length) return null;
  notes.used = Math.max(notes.used, now);
  const out: AgentNoteLine[] = [];
  let chars = 0;
  for (const l of [...notes.lines].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])) {
    const line = agentLine(l);
    let text: string;
    try {
      text = siteNotesText([line]).slice(SITE_NOTES_HEADER.length + 1);
    } catch {
      continue; // a line the renderers would refuse: the site's other lines still go
    }
    if (
      out.length >= SITE_NOTES.lines ||
      chars + text.length + (out.length ? 1 : 0) > SITE_NOTES.chars
    ) {
      continue;
    }
    chars += text.length + (out.length ? 1 : 0);
    out.push(line);
  }
  return out.length ? out : null;
}

/** A site of `:mcp notes`: how many lines and when last used, and what each line says. */
export type NoteRow = {
  site: string;
  lines: number;
  used: number;
  entries: { kind: SiteNoteKind; text: string }[];
};

/** What a line says in `:mcp notes`, beside its kind. */
const rowText = (l: NoteLine) =>
  l.kind === "search"
    ? patternUrl(l)
    : l.kind === "sign-in"
      ? "needs the user's password or one-time code"
      : "a payment step was handed to the user";

/** `:mcp notes`' sites (behaviour 11), the one used last first. */
export function noteRows(store: NotesStore): NoteRow[] {
  return [...store.entries()]
    .sort((a, b) => b[1].used - a[1].used || (a[0] < b[0] ? -1 : 1))
    .map(([site, notes]) => {
      const lines = [...notes.lines].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
      return {
        site,
        lines: lines.length,
        used: notes.used,
        entries: lines.map((l) => ({ kind: l.kind, text: rowText(l) })),
      };
    });
}

/** When a site's notes were last used, as `:mcp notes` says it. */
function usedWords(used: number, now: number) {
  const days = Math.floor((now - used) / DAY_MS);
  if (days <= 0) return "used today";
  return days === 1 ? "used yesterday" : `used ${days} days ago`;
}

/**
 * `:mcp notes`' rows (behaviour 11): a section a site, headed by the site, its number of lines
 * and its last use; a row a line, its kind and what the agent is told. `d` on any row of a site
 * removes that site's notes (noteItemSite reads the site back).
 */
export function noteItems(rows: readonly NoteRow[], now: number): AllowanceItem[] {
  const out: AllowanceItem[] = [];
  for (const r of rows) {
    const heading = `${r.site} · ${r.lines} line${r.lines === 1 ? "" : "s"} · ${usedWords(r.used, now)}`;
    for (const e of r.entries) {
      out.push({
        kind: "allowance",
        allowanceId: JSON.stringify(["note", r.site, e.kind]),
        section: r.site,
        heading,
        what: e.kind,
        display: e.text,
        detail: "",
        active: false,
      });
    }
  }
  return out;
}

/** The site a row of `:mcp notes` is about, from its id, or null for another row. */
export function noteItemSite(id: string): string | null {
  let parts: unknown;
  try {
    parts = JSON.parse(id);
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts[0] !== "note" || !isNoteSite(parts[1])) return null;
  return parts[1];
}

/** The file's version: another is read as no notes. */
const FILE_VERSION = 1;

/** A time as the file holds one. */
const isTime = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** A time as read: one later than now (a clock set back, an edited file) is read as now. */
const timeAt = (v: number, now: number) => Math.min(v, now);

/** A stored line, parsed again into a kind and typed values (Security and privacy), or null. */
function parseLine(v: unknown, now: number): NoteLine | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (!isTime(o.seen)) return null;
  if ((o.kind === "sign-in" || o.kind === "hand-off") && keys === "kind,seen") {
    return { kind: o.kind, seen: timeAt(o.seen, now) };
  }
  if (o.kind !== "search" || keys !== "failed,host,kind,param,path,scheme,seen") return null;
  if (!isTime(o.failed) || o.failed >= SITE_NOTES.fails) return null;
  if (typeof o.host !== "string" || typeof o.path !== "string" || typeof o.param !== "string") {
    return null;
  }
  const p = checkedPattern({
    scheme: o.scheme as SearchPattern["scheme"],
    host: o.host,
    path: o.path,
    param: o.param,
  });
  return p ? { kind: "search", ...p, seen: timeAt(o.seen, now), failed: o.failed } : null;
}

/**
 * The notes file as read from the profile: each site and line parsed again, anything else
 * dropped, then expired and bounded. A file of another shape gives no notes.
 * @param siteOfHost  the site of a pattern's host, so a search line stays on its own site;
 *   by default the hosts must end in the site
 */
export function parseNotesFile(
  data: unknown,
  now: number,
  siteOfHost: (host: string) => string | null = (h) => h,
): NotesStore {
  const store = emptyNotes();
  if (typeof data !== "object" || data === null || Array.isArray(data)) return store;
  const { version, sites } = data as Record<string, unknown>;
  if (version !== FILE_VERSION) return store;
  if (typeof sites !== "object" || sites === null || Array.isArray(sites)) return store;
  for (const [site, value] of Object.entries(sites)) {
    if (!isNoteSite(site) || typeof value !== "object" || value === null) continue;
    const { used, lines } = value as Record<string, unknown>;
    if (!isTime(used) || !Array.isArray(lines)) continue;
    // Stryker disable next-line ArrayDeclaration: with a number `now`, expireNotes drops a line with no time
    const kept: NoteLine[] = [];
    for (const raw of lines.slice(0, SITE_NOTES.lines)) {
      const line = parseLine(raw, now);
      if (!line || kept.some((k) => k.kind === line.kind)) continue;
      // A search line names a host of its own site only (behaviour 6).
      if (line.kind === "search" && !hostOnSite(line.host, site, siteOfHost)) continue;
      kept.push(line);
    }
    if (kept.length) store.set(site, { used: timeAt(used, now), lines: kept });
  }
  expireNotes(store, now);
  bound(store);
  return store;
}

/** Whether a pattern's host is on `site`: the host side's eTLD answer, else by its ending. */
function hostOnSite(host: string, site: string, siteOfHost: (host: string) => string | null) {
  const name = host.replace(/:\d+$/, "");
  const of = siteOfHost(name);
  if (of !== name) return of === site;
  return name === site || name.endsWith(`.${site}`);
}

/** The file's data: plain JSON, sites and kinds only (decision 14). */
export function notesFileData(store: NotesStore): {
  version: number;
  sites: Record<string, SiteNotes>;
} {
  const sites: Record<string, SiteNotes> = Object.create(null);
  for (const [site, notes] of store) {
    sites[site] = { used: notes.used, lines: notes.lines.map((l) => ({ ...l })) };
  }
  return { version: FILE_VERSION, sites: { ...sites } };
}
