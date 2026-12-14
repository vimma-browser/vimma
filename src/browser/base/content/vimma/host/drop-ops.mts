/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:drop <pattern> [url]` (docs/specs/drop.md): go to the tab that already shows a site, or open
// it in a new tab. Core drop.ts checks the text and picks the tab; this gathers tab search's
// open rows of every window on this side of the private line, goes to the winner as Enter in
// tab search does, or opens the URL through `:tabnew`'s path in the workspace a route names.

import {
  dropMissText,
  dropNotUrlText,
  dropOpenable,
  parseDrop,
  pickDropTab,
} from "../core/drop.mjs";
import { PRIVATE_NAME } from "../core/privatews.mjs";
import { WorkspaceRouter } from "../workspaces/WorkspaceRouter.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { gotoItems, pickerWorkspaces, tabById } from "./goto.mjs";
import { isPrivateWorkspace } from "./private-ops.mjs";
import { BLOCKED_URL_TEXT, openUrl } from "./tab-ops.mjs";
import { goToTab } from "./tab-search.mjs";

import type { DropCandidate } from "../core/drop.mjs";
import type { WindowState } from "./VimmaHost.sys.mjs";

const isBrowserWindow = (w: BrowserWindow) =>
  !w.closed && w.toolbar?.visible !== false && !!w.gBrowser;

/**
 * Every open tab of every browser window on `win`'s side of the private line (decision 10), with
 * the window each is in. `ring` follows windows from the oldest to the youngest, each window's
 * workspaces in their listed order, each workspace's tabs in tab order (decision 17).
 */
function candidates(win: BrowserWindow) {
  const inPrivate = isPrivateWorkspace(win);
  const agentId = WorkspaceStore.agent?.id ?? null;
  const list: DropCandidate[] = [];
  const where = new Map<string, { win: BrowserWindow; tabId: string; tab: MozTabbrowserTab }>();
  let windowIndex = 0;
  for (const w of Services.wm.getEnumerator("navigator:browser") as Iterable<BrowserWindow>) {
    if (!isBrowserWindow(w)) continue;
    const priv = isPrivateWorkspace(w);
    if (priv !== inPrivate) continue;
    const index = windowIndex++;
    const active = pickerWorkspaces(w).active;
    const items = gotoItems(w, { agentId, ...(priv ? { name: PRIVATE_NAME } : {}) });
    for (const item of items) {
      const tab = tabById(w, item.tabId);
      if (!tab) continue;
      const id = `${index}:${item.tabId}`;
      where.set(id, { win: w, tabId: item.tabId, tab });
      // A conversation's container is the agent workspace's too (agent-chat-v2 V22).
      const agent = !!item.agent || WorkspaceStore.isAgentContainer(tab.userContextId);
      list.push({
        id,
        url: item.url,
        tier: w !== win ? 2 : item.workspaceId === active ? 0 : 1,
        // Another window's selected tab reads `lastAccessed` as now; when it was last seen is
        // what tells two windows apart (decision 12).
        lastAccessed: (w === win ? tab.lastAccessed : tab.lastSeenActive) ?? 0,
        ring: index * 1e12 + item.workspaceIndex * 1e6 + item.tabIndex,
        ...(agent ? { agent } : {}),
        ...(priv ? { private: true } : {}),
      });
    }
  }
  return { list, where, inPrivate };
}

/**
 * `tab.drop` with its text: a match is selected and left as it is (decision 4); a miss opens
 * the URL in a new tab in front (decision 5), in the workspace a `[[routes]]` rule names for it
 * (decision 18). Errors are said before any tab is looked for (decision 20).
 */
export function dropTab(s: WindowState, text: string) {
  const parsed = parseDrop(text);
  if (parsed.kind === "refused") {
    s.notice.show(BLOCKED_URL_TEXT, { error: true });
    return;
  }
  if (parsed.kind === "error") {
    s.notice.show(parsed.message, { error: true });
    return;
  }
  const win = s.win;
  const { list, where, inPrivate } = candidates(win);
  const selected = [...where].find(([, v]) => v.tab === win.gBrowser.selectedTab)?.[0] ?? null;
  const pick = pickDropTab(parsed.pattern, list, { selected, private: inPrivate });
  if (pick.kind === "stay") return;
  if (pick.kind === "go") {
    const to = where.get(pick.id)!;
    goToTab(win, to.win, to.tabId);
    return;
  }
  if (parsed.open === null) {
    s.notice.show(dropMissText(parsed.pattern), { error: true });
    return;
  }
  const url = fixedUp(parsed.open);
  if (url === null) {
    s.notice.show(dropNotUrlText(parsed.open), { error: true });
    return;
  }
  const userContextId = WorkspaceRouter.dropContainer(url, win);
  const options = { fixup: false, ...(userContextId === null ? {} : { userContextId }) };
  if (!openUrl(win, url, "tab", options)) s.notice.show(BLOCKED_URL_TEXT, { error: true });
}

/**
 * What a miss opens: the text read by URL fixup without keyword lookup (`example.com` →
 * `http://example.com/`), so that no text ever becomes a search (decision 14), as `:tabnew`'s
 * fixup with keyword lookup would make of `notes.txt` or `team:calendar`; null when it reads as
 * no URL Vimma opens.
 */
function fixedUp(text: string): string | null {
  try {
    const spec = Services.uriFixup.getFixupURIInfo(text, Ci.nsIURIFixup.FIXUP_FLAG_NONE)
      .preferredURI?.spec;
    return spec && dropOpenable(spec) ? spec : null;
  } catch {
    return null;
  }
}
