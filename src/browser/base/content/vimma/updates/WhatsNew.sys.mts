/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What's new after an update (docs/specs/whats-new.md): the seen version and the bundled notes, for
// `:whatsnew` (host/whats-new-ops.mjs), its page (about/whats-new.mjs) and the message after an
// update (host/update-ui.mts), which alone waits for its feature pref (decisions 13 and 16). The
// rules are core's (core/whats-new.mjs, decision 6); this brings the prefs, the setting and the build's files. The notes come from the
// build (tools/whats-new), never from the network (decision 3).

import { FEATURE_PREF, SEEN_PREF, whatsNewPage, whatsNewStart } from "../core/whats-new.mjs";
import type { BundledNotes, BundledRelease } from "../core/whats-new.mjs";
import { VimmaUpdates } from "./VimmaUpdates.sys.mjs";

const lazy = {} as Lazy<"AppConstants" | "SessionStore">;
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

/** Firefox's milestone of the last start without an address (BrowserContentHandler). */
const MILESTONE_PREF = "browser.startup.homepage_override.mstone";

export const WHATS_NEW_URL = "about:vimma-whatsnew";
/** Packaged by jar.mn from tools/whats-new's output. */
const NOTES_URL = "chrome://browser/content/vimma/updates/whats-new.json";

/** What the page draws: core's grouping, and the lines only a source build lists. */
export type WhatsNewData = {
  running: string;
  /** null: the build carries no notes (an import without tools/whats-new) */
  notes: {
    since: string | null;
    unseen: BundledRelease[];
    earlier: BundledRelease[];
    notShown: number | null;
    unreleased: readonly string[];
  } | null;
};

// SEEN_PREF as this session first read it. The page groups the releases since this value
// (decision 5), while the pref moves to the running version as soon as the message is shown or
// `:whatsnew` runs (behaviour 1): read from the pref, the page would lose its "Since" group the
// moment the message that points to it was shown. Every write goes through record(), which reads
// it first.
let seenAtStart: string | null = null;

// `[updates] whats_new` of the config in force (ConfigHost), null before its first read: the
// session's decision waits for it, so that a file that turns the message off is read first.
let enabled: boolean | null = null;
// The session's decision, taken once (whatsNewStart), and the message it left to show, if any.
let decision: Promise<void> | null = null;
let due: string | null = null;
// Bumped by _resetForTests, so that a decision still under way from before is dropped.
let generation = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (e) {
      console.error("vimma: what's new listener", e);
    }
  }
}

/**
 * Whether the profile is new (decision 15): Firefox's first-run signal, which it sets only when
 * the first window opens without an address (BrowserContentHandler.getFirstWindowArgs). A start
 * with one, such as a link opened from another application, skips that check and leaves its
 * milestone unsaved, so a profile with no milestone has never started without an address and
 * counts as new too: when in doubt, the profile is told nothing.
 */
function newProfile(): boolean {
  if (Cu.isInAutomation && WhatsNew._newProfileForTests !== null) {
    return WhatsNew._newProfileForTests;
  }
  if (!Services.prefs.prefHasUserValue(MILESTONE_PREF)) return true;
  try {
    return Cc["@mozilla.org/browser/clh;1"].getService(Ci.nsIBrowserHandler).firstRunProfile;
  } catch {
    return false;
  }
}

/** What this session's first start does (behaviours 2, 3, 6 to 8 and 10). */
async function decide(): Promise<void> {
  const at = generation;
  const seen = WhatsNew.seenAtStart();
  // After the startup restore, so that a window restored into the agent workspace is in it
  // before the message may show (decision 14).
  const [notes, about] = await Promise.all([
    readNotes(),
    VimmaUpdates.describe(),
    lazy.SessionStore.promiseAllWindowsRestored,
  ]);
  if (at !== generation) return;
  const start = whatsNewStart({
    running: WhatsNew.running,
    seen,
    newProfile: newProfile(),
    installType: about.installType,
    // As config.toml says now: a read during the wait may have turned the message off.
    enabled: enabled !== false,
    releases: notes?.releases ?? [],
  });
  if (start.record !== null) WhatsNew.record();
  due = start.announce?.text ?? null;
}

/** Whether `notes` has the shape tools/whats-new writes; anything else is treated as none. */
function isNotes(notes: unknown): notes is BundledNotes {
  const n = notes as BundledNotes | null;
  return !!n && Array.isArray(n.releases) && Array.isArray(n.unreleased);
}

async function readNotes(): Promise<BundledNotes | null> {
  if (Cu.isInAutomation && WhatsNew._notesForTests) return WhatsNew._notesForTests;
  try {
    const notes: unknown = await (await fetch(NOTES_URL)).json();
    return isNotes(notes) ? notes : null;
  } catch {
    return null;
  }
}

export const WhatsNew = {
  /**
   * Whether the message after an update may show: only its feature pref holds it back, while
   * `:whatsnew` and its page are always there (decision 16). Read at each call, so that turning
   * the pref on or off applies at once.
   */
  get messageOn(): boolean {
    return Services.prefs.getBoolPref(FEATURE_PREF, false);
  },

  /** Vimma's version, never Firefox's. */
  get running(): string {
    return (
      (Cu.isInAutomation && WhatsNew._runningForTests) || lazy.AppConstants.MOZ_APP_VERSION_DISPLAY
    );
  },

  /** The seen version as the session found it, "" when unset. */
  seenAtStart(): string {
    seenAtStart ??= Services.prefs.getStringPref(SEEN_PREF, "");
    return seenAtStart;
  },

  /**
   * `[updates] whats_new` of the config in force, after each read of config.toml. Turned off
   * while a message waits, the message is recorded instead (behaviour 7).
   */
  configure({ whatsNew }: { whatsNew: boolean }): void {
    if (enabled === whatsNew) return;
    enabled = whatsNew;
    if (!whatsNew && due !== null) {
      due = null;
      this.record();
    }
    notify();
  },

  /**
   * The message after an update that waits to be shown, or null (behaviour 3). The first call
   * with the feature on and config.toml read takes the session's decision, which listeners hear
   * of once it is taken. A message is dropped once `:whatsnew` has recorded the running version.
   */
  message(): string | null {
    if (!this.messageOn || enabled === null) return null;
    if (!decision) {
      const at = generation;
      decision = decide()
        .catch((e) => console.error("vimma: what's new", e))
        .then(() => {
          if (at === generation && due !== null) notify();
        });
      return null;
    }
    if (due !== null && Services.prefs.getStringPref(SEEN_PREF, "") === this.running) due = null;
    return due;
  },

  /** The message was shown: the notes count as seen up to the running version (behaviour 1). */
  shown(): void {
    due = null;
    this.record();
  },

  /** Calls `listener` when a message may have become due; returns its removal. */
  addListener(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** The notes were seen up to the running version (behaviour 1). */
  record(): void {
    this.seenAtStart();
    Services.prefs.setStringPref(SEEN_PREF, this.running);
  },

  /**
   * What the page lists. In a private window no release is grouped as unseen, because the seen
   * version is the profile's history (decision 8).
   */
  async page({ privateWindow }: { privateWindow: boolean }): Promise<WhatsNewData> {
    const running = this.running;
    const notes = await readNotes();
    if (!notes) return { running, notes: null };
    const seen = privateWindow ? running : this.seenAtStart();
    const source = (await VimmaUpdates.describe()).installType === "source";
    return {
      running,
      notes: {
        ...whatsNewPage({ running, seen, releases: notes.releases }),
        unreleased: source ? notes.unreleased : [],
      },
    };
  },

  /** Test-only, honoured only in automation. */
  _notesForTests: null as BundledNotes | null,
  _runningForTests: null as string | null,
  _newProfileForTests: null as boolean | null,
  /** Settles once the session's decision is taken (at once before it starts). */
  _decisionForTests(): Promise<void> {
    return decision ?? Promise.resolve();
  },
  /** A new session, as after a restart: the decision is taken again from the prefs. */
  _resetForTests(): void {
    seenAtStart = null;
    decision = null;
    due = null;
    generation++;
  },
};
