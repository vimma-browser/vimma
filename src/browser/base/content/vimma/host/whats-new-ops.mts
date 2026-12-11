/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:whatsnew` (docs/specs/whats-new.md, behaviour 4 and decision 14): about:vimma-whatsnew in a tab
// of the current workspace, or that tab selected when it is open there; never in the agent
// workspace, whose tabs an agent lists, reads and closes.

import { WHATS_NEW_URL, WhatsNew } from "../updates/WhatsNew.sys.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";

import type { WindowState } from "./VimmaHost.sys.mjs";

const lazy = {} as Lazy<"PrivateBrowsingUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

/** Hidden while the feature is off: the action id for the command line, its name for the help. */
export const WHATS_NEW_IDS: readonly string[] = Object.freeze(["app.whats_new"]);
export const WHATS_NEW_NAMES: readonly string[] = Object.freeze(["whats_new"]);

/** The ids to hide now: none while the feature is on (CONTRIBUTING.md, "Unfinished features"). */
export const whatsNewHiddenIds = (): readonly string[] => (WhatsNew.on ? [] : WHATS_NEW_IDS);
export const whatsNewHiddenNames = (): readonly string[] => (WhatsNew.on ? [] : WHATS_NEW_NAMES);

/** Whether the window shows the agent workspace. */
function inAgentWorkspace(win: BrowserWindow): boolean {
  const agent = WorkspaceStore.agent;
  return !!agent && WindowWorkspaces.get(win)?.model?.active === agent.id;
}

/** The windows whose workspaces were built, or found to have none. */
const built = new WeakSet<object>();

/**
 * Whether the message after an update waits in `win` because of its workspaces (decision 14):
 * it shows the agent workspace, or may yet, while its workspaces are not built or a session
 * restore into it is under way, which can bring the agent workspace back as the one shown.
 */
export function workspaceHoldsMessage(win: BrowserWindow): boolean {
  const ww = WindowWorkspaces.get(win);
  // None: the window's workspaces failed to start (VimmaHost.init), so it has no agent workspace.
  if (!ww) return false;
  if (!built.has(ww)) {
    ww.ready.then(() => built.add(ww));
    return true;
  }
  return ww.health().pending || inAgentWorkspace(win);
}

/**
 * Leaves the agent workspace for the one shown before it (decision 14), or the next one when it
 * was shown first. The cycle and the alternate both pass over the agent workspace.
 * @returns why it could not, or null
 */
function leaveAgentWorkspace(win: BrowserWindow): string | null {
  const ww = WindowWorkspaces.get(win);
  if (!ww) return null;
  if (ww.last() !== null || inAgentWorkspace(win)) ww.next();
  return inAgentWorkspace(win)
    ? ":whatsnew opens no page in the agent workspace, and this window has no other"
    : null;
}

/**
 * Opens or selects the page and records the running version as seen (behaviour 1), except in a
 * private window, where the page shows nothing of the profile's history (decision 8).
 * @returns the notice's text, or null
 */
export function openWhatsNew(s: WindowState): string | null {
  // A key bound to whats_new reaches here while the command does not exist.
  if (!WhatsNew.on) return 'not a command: "whatsnew"';
  const win = s.win;
  if (inAgentWorkspace(win)) {
    const refused = leaveAgentWorkspace(win);
    if (refused) return refused;
  }
  const gBrowser = win.gBrowser;
  // The workspace's tabs are the visible ones: the others' are hidden.
  const open = gBrowser.visibleTabs.find(
    (t: MozTabbrowserTab) => t.linkedBrowser?.currentURI?.spec === WHATS_NEW_URL,
  );
  if (open) gBrowser.selectedTab = open;
  else gBrowser.selectedTab = gBrowser.addTrustedTab(WHATS_NEW_URL);
  if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) WhatsNew.record();
  return null;
}
