/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:tutor [N]` (docs/specs/tutor.md, behaviours 1, 14 and 15): about:vimma-tutor in a tab of the
// current workspace, or that tab selected when it is open there, at lesson N or after the last one
// finished; never in the agent workspace, whose tabs an agent lists, reads and closes. The page
// (tutor/, a higher layer) learns which lesson to show through TUTOR_SHOW_TOPIC, so this module
// never imports it. Everything here exists only while vimma.feature.tutor is on (decision 20).

import {
  DONE_PREF,
  FEATURE_PREF,
  TUTOR_SHOW_TOPIC,
  TUTOR_URL,
  parseDone,
  startLesson,
  tutorLesson,
} from "../core/tutor.mjs";
import { inAgentWorkspace, leaveAgentWorkspace } from "./whats-new-ops.mjs";

import type { WindowState } from "./VimmaHost.sys.mjs";

const lazy = {} as Lazy<"PrivateBrowsingUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const tutorOn = (): boolean => Services.prefs.getBoolPref(FEATURE_PREF, false);

/** Hidden while the feature is off: the action id for the command line, its name for the help. */
const TUTOR_IDS: readonly string[] = Object.freeze(["app.tutor"]);
const TUTOR_NAMES: readonly string[] = Object.freeze(["tutor"]);

/** The ids to hide now: none while the feature is on (CONTRIBUTING.md, "Unfinished features"). */
export const tutorHiddenIds = (): readonly string[] => (tutorOn() ? [] : TUTOR_IDS);
export const tutorHiddenNames = (): readonly string[] => (tutorOn() ? [] : TUTOR_NAMES);

/**
 * Opens or selects the page and asks it to show the lesson (behaviour 1). A private window reads
 * no progress (behaviour 14), so `:tutor` alone opens lesson 1 there.
 * @param text  the command's argument: a lesson's number, or nothing
 * @returns the error notice's text, or null
 */
export function openTutor(s: WindowState, text: string | undefined): string | null {
  // A key bound to the action while the feature is off says what the command line would.
  if (!tutorOn()) return 'not a command: "tutor"';
  const arg = tutorLesson(text ?? "");
  if ("error" in arg) return arg.error;
  const win = s.win;
  if (inAgentWorkspace(win)) {
    const refused = leaveAgentWorkspace(win, ":tutor");
    if (refused) return refused;
  }
  const done = lazy.PrivateBrowsingUtils.isWindowPrivate(win)
    ? []
    : parseDone(Services.prefs.getStringPref(DONE_PREF, ""));
  const lesson = arg.lesson ?? startLesson(done);
  const gBrowser = win.gBrowser;
  // The workspace's tabs are the visible ones; a contents link leaves a fragment on the address.
  const open = gBrowser.visibleTabs.find(
    (t: MozTabbrowserTab) => t.linkedBrowser?.currentURI?.specIgnoringRef === TUTOR_URL,
  );
  const tab = open ?? gBrowser.addTrustedTab(TUTOR_URL);
  gBrowser.selectedTab = tab;
  Services.obs.notifyObservers(
    tab.linkedBrowser,
    TUTOR_SHOW_TOPIC,
    lesson === null ? "" : String(lesson),
  );
  return null;
}
