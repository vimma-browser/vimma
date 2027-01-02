/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:help <words>` and `:guide [words]` (docs/specs/agent-help.md, behaviours 4 to 6, 8 and 10):
// about:vimma-guide at the section the words match, or at its contents, in a tab of the current
// workspace, or that tab when it is open there; never in the agent workspace, whose tabs an agent
// lists and closes. No model is asked and no request is made: the search runs over the documents
// the build carries (services/GuideDocs.sys.mts). Loaded on the first such command or completion,
// not before the window's first paint (docs/specs/startup-lazy-modules.md).

import { AGENT_HELP_PREF, GUIDE_PAGE_URL, noMatchText, sectionUrl } from "../core/guide-page.mjs";
import { GuideDocs } from "../services/GuideDocs.sys.mjs";
import { inAgentWorkspace, leaveAgentWorkspace } from "./whats-new-ops.mjs";

import type { GuideCompletion } from "../core/cmdline.mjs";
import type { WindowState } from "./VimmaHost.sys.mjs";

/** Whether the feature is on (decision 19). */
export const guideOn = (): boolean => Services.prefs.getBoolPref(AGENT_HELP_PREF, false);

/** The window's tab of the workspace shown with the page, at any section: the others' are hidden. */
function pageTab(win: BrowserWindow): MozTabbrowserTab | undefined {
  return win.gBrowser.visibleTabs.find(
    (t: MozTabbrowserTab) => t.linkedBrowser?.currentURI?.specIgnoringRef === GUIDE_PAGE_URL,
  );
}

/** Opens `url` in the workspace's page tab, or in a new one, and selects it. */
function show(win: BrowserWindow, url: string): void {
  const gBrowser = win.gBrowser;
  const open = pageTab(win);
  if (!open) {
    gBrowser.selectedTab = gBrowser.addTrustedTab(url);
    return;
  }
  gBrowser.selectedTab = open;
  // A new fragment on the page's own document: the page draws that section (its hashchange).
  open.linkedBrowser.loadURI(Services.io.newURI(url), {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
}

/**
 * Opens the section `words` match, or the contents without words.
 * @param command  the command as the refusal names it
 * @returns the error notice's text, or null
 */
export async function openGuide(
  s: WindowState,
  words: string | undefined,
  command = ":guide",
): Promise<string | null> {
  // A key bound to `guide` reaches here while the command does not exist.
  if (!guideOn()) return 'not a command: "guide"';
  let url = GUIDE_PAGE_URL;
  if (words?.trim()) {
    const guide = await GuideDocs.load();
    const section = GuideDocs.find(guide, words);
    if (!section) return noMatchText(words);
    url = sectionUrl(section);
  }
  const win = s.win;
  if (inAgentWorkspace(win)) {
    const refused = leaveAgentWorkspace(win, command);
    if (refused) return refused;
  }
  show(win, url);
  return null;
}

/**
 * `gx` on a section of the chat window's source line (docs/specs/agent-help.md behaviour 24,
 * decision 12): `url`, a section's address in the page that core's guideTarget checked, opens in
 * the window's workspace, or in the one that was active before the agent workspace, as
 * `:help <words>` does. Without the feature, nothing opens.
 * @returns the error notice's text, or null
 */
export function openGuideSection(s: WindowState, url: string): string | null {
  if (!guideOn()) return "the guide is not in this build";
  if (!url.startsWith(`${GUIDE_PAGE_URL}#`)) return "not a section of the guide";
  const win = s.win;
  if (inAgentWorkspace(win)) {
    const refused = leaveAgentWorkspace(win, "gx");
    if (refused) return refused;
  }
  show(win, url);
  return null;
}

/** The last search for completion, so that redrawing the list does not search again. */
let last: { words: string; found: GuideCompletion[] } | null = null;

/**
 * The sections `words` match, for the command line's completion (behaviour 4): best first, each
 * with the titles above it. The documents load on the first call, and the list is drawn again
 * with `refresh` once they have.
 */
export function guideCompletions(words: string, refresh: () => void): GuideCompletion[] {
  if (!words || !guideOn()) return [];
  const guide = GuideDocs.loaded;
  if (!guide) {
    GuideDocs.load().then(refresh, (e) => console.error("vimma: the guide did not load", e));
    return [];
  }
  if (last?.words !== words) {
    last = {
      words,
      found: GuideDocs.search(guide, words).map((section) => ({
        name: guide.names[section.number - 1]!,
        path: section.parents.join(" › "),
      })),
    };
  }
  return last.found;
}
