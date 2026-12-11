/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What's new after an update (docs/specs/whats-new.md): the feature pref, the seen version and the
// bundled notes, for `:whatsnew` (host/whats-new-ops.mjs) and its page (about/whats-new.mjs). The
// rules are core's (core/whats-new.mjs, decision 6); this brings the prefs and the build's files.
// The notes come from the build (tools/whats-new), never from the network (decision 3).

import { FEATURE_PREF, SEEN_PREF, whatsNewPage } from "../core/whats-new.mjs";
import type { BundledNotes, BundledRelease } from "../core/whats-new.mjs";
import { VimmaUpdates } from "./VimmaUpdates.sys.mjs";

const lazy = {} as Lazy<"AppConstants">;
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
});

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
  /** Read at each call, so that turning the pref on or off applies at once. */
  get on(): boolean {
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
  _resetForTests(): void {
    seenAtStart = null;
  },
};
