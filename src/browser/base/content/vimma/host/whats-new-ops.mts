/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:whatsnew` (docs/specs/whats-new.md, behaviour 4 and decision 14), and the same page opened once
// after an update (behaviours 11 to 13, decisions 19 to 23 and 26): about:vimma-whatsnew in a tab
// of the current workspace, or that tab selected when it is open there; never in the agent
// workspace, whose tabs an agent lists, reads and closes.

import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";

import type { WindowState } from "./VimmaHost.sys.mjs";

// The notes' module loads when the page or `:whatsnew` first needs it, after the first paint
// (docs/specs/startup-lazy-modules.md, decision 4).
const lazy = {} as Lazy<"PrivateBrowsingUtils" | "WhatsNew">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  WhatsNew: "chrome://browser/content/vimma/updates/WhatsNew.sys.mjs",
});

/** WhatsNew's page (WHATS_NEW_URL), named here so that this module does not load the notes. */
const WHATS_NEW_URL = "about:vimma-whatsnew";

/** Whether the window shows the agent workspace. */
export function inAgentWorkspace(win: BrowserWindow): boolean {
  const agent = WorkspaceStore.agent;
  return !!agent && WindowWorkspaces.get(win)?.model?.active === agent.id;
}

/** The first-run setup's page (SetupHost), named here so this module does not load the setup. */
const SETUP_URL = "about:vimma-setup";

/** The windows whose workspaces were built, or found to have none. */
const built = new WeakSet<object>();

/**
 * Whether the page after an update waits in `win` because of its workspaces (decision 23):
 * it shows the agent workspace, or may yet, while its workspaces are not built or a session
 * restore into it is under way, which can bring the agent workspace back as the one shown.
 */
export function workspaceHoldsPage(win: BrowserWindow): boolean {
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
 * was shown first. The cycle and the alternate both pass over the agent workspace. `:tutor` leaves
 * it the same way (docs/specs/tutor.md, decision 18).
 * @param command  the command that opens a page, for the refusal
 * @returns why it could not, or null
 */
export function leaveAgentWorkspace(win: BrowserWindow, command = ":whatsnew"): string | null {
  const ww = WindowWorkspaces.get(win);
  if (!ww) return null;
  if (ww.last() !== null || inAgentWorkspace(win)) ww.next();
  return inAgentWorkspace(win)
    ? `${command} opens no page in the agent workspace, and this window has no other`
    : null;
}

/**
 * Whether `tab` shows `url`, or is loading it: until a new tab's load commits, its currentURI is
 * still about:blank and the address it was opened with is kept for the address bar, as the
 * browser's userTypedValue on Firefox 162 and its urlbarOverrideValue from Firefox 163, which
 * renames it (browser-custom-element.mjs). The userTypedValue read goes with the bump to 163.
 */
function shows(tab: MozTabbrowserTab | undefined, url: string): boolean {
  const browser = tab?.linkedBrowser as MozTabBrowser | undefined;
  return (
    browser?.currentURI?.spec === url ||
    (browser?.urlbarOverrideValue ?? browser?.userTypedValue) === url
  );
}

/** The window's tab of the workspace shown that has the page, if any: the others' are hidden. */
function openPage(win: BrowserWindow): MozTabbrowserTab | undefined {
  return win.gBrowser.visibleTabs.find((t: MozTabbrowserTab) => shows(t, WHATS_NEW_URL));
}

/**
 * The page after an update (behaviour 12), in `win`, which UpdateUi found focused, normal and
 * showing a user workspace: selects the tab of the workspace shown that has it, or opens one
 * after that workspace's last tab, selected and owned by the tab selected before, so that the
 * restored tabs keep their positions and closing the page at once returns to where the restore
 * left the user (decision 20). Over the first-run setup it opens without the selection, since the
 * setup asks for answers and the notes can wait a tab away (decision 26). Either way the notes
 * count as seen.
 */
export function openAfterUpdate(win: BrowserWindow): void {
  const gBrowser = win.gBrowser;
  const before = gBrowser.selectedTab;
  // The setup is offered at the first window's delayed startup, about when the restore ends, so
  // it may still be loading here.
  const setup = shows(before, SETUP_URL);
  const open = openPage(win);
  if (open) {
    if (!setup) gBrowser.selectedTab = open;
  } else {
    const last = gBrowser.visibleTabs.at(-1);
    gBrowser.addTrustedTab(WHATS_NEW_URL, {
      inBackground: setup,
      ...(setup ? {} : { ownerTab: before }),
      ...(last ? { tabIndex: gBrowser.tabs.indexOf(last) + 1 } : {}),
    });
  }
  lazy.WhatsNew.opened();
}

/**
 * Opens or selects the page and records the running version as seen (behaviour 1), except in a
 * private window, where the page shows nothing of the profile's history (decision 8).
 * @returns the notice's text, or null
 */
export function openWhatsNew(s: WindowState): string | null {
  const win = s.win;
  if (inAgentWorkspace(win)) {
    const refused = leaveAgentWorkspace(win);
    if (refused) return refused;
  }
  const gBrowser = win.gBrowser;
  const open = openPage(win);
  if (open) gBrowser.selectedTab = open;
  else gBrowser.selectedTab = gBrowser.addTrustedTab(WHATS_NEW_URL);
  if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) lazy.WhatsNew.record();
  return null;
}
