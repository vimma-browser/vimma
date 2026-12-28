/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Site notes in the browser (docs/specs/agent-site-notes.md; security.md M123 to M127): the
// store in <profile>/vimma-site-notes.json, what Vimma saw an agent step do (a listed page's
// search forms, an open's end, a refusal), the notes a connection is given once a site, and their
// removal by the user, `:mcp forget` and clearing history. The note itself is core's
// (agent-site-notes.ts): this module passes it only typed facts, never page text or a call's
// arguments but the opened address, whose value core drops. Behind vimma.feature.agent_site_notes
// until the bench's measurement is in (decision 12).

import {
  emptyNotes,
  expireNotes,
  forgetNotesSite,
  noteRefusal,
  noteRows,
  noteSearch,
  notesFileData,
  notesForAgent,
  parseNotesFile,
  searchWitnesses,
} from "../core/agent-site-notes.mjs";

import type { ConnId } from "../core/agent.mjs";

const lazy = {} as Lazy<"AsyncShutdown">;
ChromeUtils.defineESModuleGetters(lazy, {
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
});
import type {
  AgentNoteLine,
  ListedField,
  NoteRow,
  NotesStore,
  SearchPattern,
} from "../core/agent-site-notes.mjs";

/**
 * The registrable domain of `host`, in its ASCII form, or the host itself when it has none (an
 * address, a single label); "" for what is not a host. As ctl/agent-sites.mts works out a task's
 * sites, which services/ may not import (ADR-026).
 */
function siteOfHost(host: string) {
  let ascii;
  try {
    ascii = new URL(`http://${host}/`).hostname;
  } catch {
    return "";
  }
  try {
    return Services.eTLD.getBaseDomainFromHost(ascii);
  } catch {
    return ascii;
  }
}

/** The site of an http or https address, or "" for any other. */
function siteOfUrl(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? siteOfHost(u.hostname) : "";
  } catch {
    return "";
  }
}

const FEATURE_PREF = "vimma.feature.agent_site_notes";
const FILE_NAME = "vimma-site-notes.json";
/** The notes file is read as data and holds sites only, but no other user needs to read it. */
const FILE_MODE = 0o600;
/** Told after the notes change, for `:mcp notes`. */
export const SITE_NOTES_TOPIC = "vimma:agent-site-notes-changed";

const path = () => PathUtils.join(PathUtils.profileDir, FILE_NAME);

let store: NotesStore = emptyNotes();
let loading: Promise<void> | null = null;
/** Writes in the order the changes came, so an older store never lands after a newer one. */
let writing: Promise<void> = Promise.resolve();

/**
 * The search forms of the page an agent listed last in a tab, with its site, document and the
 * store's generation then: a list made before a removal is no witness after it.
 */
type Listed = { site: string; doc: number; gen: number; forms: SearchPattern[] };
let listedIn: WeakMap<object, Listed> = new WeakMap();
/** Counts removals, so that a witness seen before one writes nothing after it. */
let generation = 0;

/** The sites each connection was given notes of (behaviour 12: once a connection and site). */
const given: Map<ConnId, Set<string>> = new Map();

const docOf = (browser: MozBrowser) =>
  Number(browser.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0);

/** The site of the tab's top document, from its principal, or "". */
function topSite(browser: MozBrowser) {
  const principal = browser.browsingContext?.currentWindowGlobal?.documentPrincipal;
  try {
    if (!principal?.isContentPrincipal) return "";
    if (!principal.schemeIs("http") && !principal.schemeIs("https")) return "";
    return String(principal.baseDomain || principal.asciiHost || "");
  } catch {
    return "";
  }
}

function load() {
  loading ??= (async () => {
    try {
      const data: unknown = JSON.parse(await IOUtils.readUTF8(path()));
      store = parseNotesFile(data, Date.now(), (h) => siteOfHost(h) || null);
    } catch (e) {
      // No file yet is no notes; a file that does not parse is read as none, and replaced at the
      // next change.
      if ((e as DOMException)?.name !== "NotFoundError") console.error("vimma site notes:", e);
      store = emptyNotes();
    }
  })();
  return loading;
}

/** Writes the store after a change, and tells `:mcp notes`. */
function changed() {
  const data = JSON.stringify(notesFileData(store));
  const empty = store.size === 0;
  writing = writing
    .then(async () => {
      if (empty) {
        await IOUtils.remove(path(), { ignoreAbsent: true });
        return;
      }
      await IOUtils.writeUTF8(path(), data, { tmpPath: `${path()}.tmp` });
      await IOUtils.setPermissions(path(), FILE_MODE);
    })
    .catch((e) => console.error("vimma site notes: not saved:", e));
  Services.obs.notifyObservers(null, SITE_NOTES_TOPIC);
}

export const AgentSiteNotes = {
  /** Whether notes are written and given (decision 12). */
  get on() {
    return Services.prefs.getBoolPref(FEATURE_PREF, false);
  },

  /**
   * An agent's list of the page in `browser` (behaviour 4): its top document's search forms,
   * kept for this tab until its next list, as the page an open there comes from.
   * @param fields  the top frame's listed fields, as AgentAct.elements found them
   */
  listed(browser: MozBrowser, fields: readonly ListedField[]) {
    if (!this.on) return;
    const site = topSite(browser);
    if (!site) {
      listedIn.delete(browser);
      return;
    }
    listedIn.set(browser, {
      site,
      doc: docOf(browser),
      gen: generation,
      forms: searchWitnesses(fields),
    });
  },

  /** What the tab's last list saw, before an open there (behaviour 4). */
  before(browser: MozBrowser): Listed | null {
    return this.on ? (listedIn.get(browser) ?? null) : null;
  },

  /**
   * An agent's open ended in `browser` (behaviour 4, decision 4): a search line when the load and
   * the site's own form agree, a failed load of a noted search counted toward its removal.
   * @param opened  the address the agent opened, whose parameter's value core drops
   * @param came  the tab's list before the open, from `before`
   * @param loadError  whether the tab shows Firefox's error page
   */
  async opened(
    browser: MozBrowser,
    { opened, came, loadError }: { opened: string; came: Listed | null; loadError: boolean },
  ) {
    if (!this.on) return;
    await load();
    const openedSite = siteOfUrl(opened);
    // The site the load ended on: an error page has no site of its own, so it is the opened one.
    const site = loadError ? openedSite : topSite(browser);
    const fresh = (l: Listed | null | undefined) => (l && l.gen === generation ? l : null);
    const after = fresh(listedIn.get(browser));
    // A list made after this open, of the document it landed on, is the landed page's.
    const landed = after && after !== came && after.doc === docOf(browser) ? after : null;
    came = fresh(came);
    const changedNow = noteSearch(store, {
      site,
      openedSite,
      opened,
      loadError,
      cameFrom: came && came.site === openedSite ? came.forms : null,
      landed: landed && landed.site === site ? landed.forms : null,
      now: Date.now(),
    });
    if (changedNow) changed();
  },

  /** The tab's top document now, for `refused`. */
  docOf,

  /**
   * A refusal Vimma made in `browser` (behaviour 7): `sign-in` for a password or one-time code
   * a fill never sets (M27), `hand-off` for a payment step handed to the user (M111). Noted for
   * the site of the tab's top document only (behaviour 6), and only while it is still the
   * document the step was checked on.
   * @param doc  the tab's top document before the check, from `docOf`
   */
  async refused(browser: MozBrowser, kind: "sign-in" | "hand-off", doc: number) {
    if (!this.on || !doc || docOf(browser) !== doc) return;
    const site = topSite(browser);
    if (!site) return;
    await load();
    if (noteRefusal(store, site, kind, Date.now())) changed();
  },

  /**
   * The notes a result about `url` carries for `conn` (behaviours 12 and 13): those of its site,
   * with the connection's first result on it; null otherwise.
   */
  async forResult(conn: ConnId, url: string): Promise<AgentNoteLine[] | null> {
    if (!this.on) return null;
    const site = siteOfUrl(url);
    if (!site) return null;
    let told = given.get(conn);
    if (told?.has(site)) return null;
    // The first result on the site, with notes or without: notes this connection's own steps
    // write later are no news to it.
    if (!told) given.set(conn, (told = new Set()));
    told.add(site);
    await load();
    return notesForAgent(store, site, Date.now());
  },

  /** The connection ended: a new one is given each site's notes again. */
  forget(conn: ConnId) {
    given.delete(conn);
  },

  /** `:mcp notes`' rows (behaviour 11), expired lines gone first. */
  async rows(): Promise<NoteRow[]> {
    await load();
    if (expireNotes(store, Date.now())) changed();
    return noteRows(store);
  },

  /** `:mcp notes`' rows as last read, without reading the file. */
  rowsNow(): NoteRow[] {
    return noteRows(store);
  },

  /** `d` in `:mcp notes`: one site's notes go. */
  async remove(site: string) {
    generation++;
    await load();
    if (forgetNotesSite(store, site)) changed();
  },

  /**
   * `:mcp notes clear`, `:mcp forget` and clearing all history: every note goes, and every
   * witness seen before. The file's removal is queued at once, without reading it first, so a
   * clear at shutdown is in the queue the shutdown blocker waits for.
   */
  async clear() {
    generation++;
    listedIn = new WeakMap();
    loading = Promise.resolve();
    store = emptyNotes();
    given.clear();
    changed();
    await writing;
  },
};

// Behaviour 10: clearing a site's history removes its notes, and clearing all of it all notes.
// A site's clear names a host or a site; its notes are by site.
Services.obs.addObserver((_s: unknown, _t: string, host: string | null) => {
  const site = host ? siteOfHost(host) : "";
  if (site) void AgentSiteNotes.remove(site);
}, "browser:purge-session-history-for-domain");
Services.obs.addObserver(() => void AgentSiteNotes.clear(), "browser:purge-session-history");
// A clear at shutdown (privacy.sanitize.sanitizeOnShutdown) lands before the profile goes.
lazy.AsyncShutdown.profileBeforeChange.addBlocker("vimma: site notes saved", () => writing);
