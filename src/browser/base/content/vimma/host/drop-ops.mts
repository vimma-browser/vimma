/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:drop <pattern> [url]` and `:drop <bookmark title> [url]` (docs/specs/drop.md): go to the tab
// that already shows a site, or open it in a new tab. Core drop.ts checks the text, finds the
// bookmark a title names and picks the tab; this gathers tab search's open rows of every window
// on this side of the private line, goes to the winner as Enter in tab search does, or opens the
// URL through `:tabnew`'s path in the workspace a route names.

import { bookmarkOpenItems } from "../core/bookmark-open.mjs";
import {
  dropBookmark,
  dropBookmarkTarget,
  dropMissText,
  dropNotUrlText,
  dropOpenable,
  parseDrop,
  pickDropTab,
} from "../core/drop.mjs";
import { PRIVATE_NAME } from "../core/privatews.mjs";
import { WorkspaceRouter } from "../workspaces/WorkspaceRouter.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { pageSeen } from "./bookmark-actions.mjs";
import { fetchBookmark, loadAllBookmarks } from "./bookmark-ops.mjs";
import { gotoItems, pickerWorkspaces, tabById } from "./goto.mjs";
import { isPrivateWorkspace } from "./private-ops.mjs";
import { BLOCKED_URL_TEXT, openUrl } from "./tab-ops.mjs";
import { goToTab } from "./tab-search.mjs";

import type { DropBookmark, DropCandidate } from "../core/drop.mjs";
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
 * (decision 18). Errors are said before any tab is looked for (decision 20). Text that is not a
 * URL is a bookmark's title (decision 15), looked up in Places first.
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
  if (parsed.kind === "title") {
    dropByTitle(s, parsed.title, parsed.open).catch((e) => {
      console.error("vimma: drop could not read the bookmarks", e);
      s.notice.show(`drop: ${e?.message ?? e}`, { error: true });
    });
    return;
  }
  goOrOpen(s, parsed.pattern, parsed.open);
}

/**
 * A title (Behaviour 9, 10): every bookmark is read afresh; one titled exactly `title` is gone to
 * by its host and path (decision 21), several open the bookmark picker with the title as its
 * query, where Enter drops to the chosen one; none, or a part of a title, is an error.
 */
async function dropByTitle(s: WindowState, title: string, open: string | null) {
  const page = pageSeen(s.win);
  const items = bookmarkOpenItems(await loadAllBookmarks());
  const target = dropBookmarkTarget(items, title, open);
  if (target.kind !== "pick") {
    goToBookmark(s, target);
    return;
  }
  // Read while the bookmarks loaded: another picker, the help or a prompt opened since keeps
  // the keys, so this one stays shut rather than show over it (as `:bookmarkopen`'s).
  const busy =
    s.cmdline.isOpen || s.rename.isOpen || !!s.win.document.querySelector("dialog[open]");
  if (busy) return;
  const picker = s.bookmarkPicker;
  // `choose` replaces the picker's own Enter, so its `where` and `page` (where a bookmark would
  // open or a bookmarklet run) are never used: `:drop` neither opens in place nor runs script.
  picker.openWith(items, target.query, "tab", page, (id) => {
    const listed = picker.row(id)?.listed;
    dropToPicked(s, id, listed, open).catch((e) => {
      console.error("vimma: drop could not read the bookmark", e);
      s.notice.show(`drop: ${e?.message ?? e}`, { error: true });
    });
  });
}

/**
 * Enter in the picker of a shared title: the bookmark read again by its guid, refused if it
 * changed since it was listed (bookmark-open decision 6), then gone to as a single title is.
 */
async function dropToPicked(
  s: WindowState,
  guid: string,
  listed: string | undefined,
  open: string | null,
) {
  const bm = await fetchBookmark(guid);
  if (!bm) {
    s.notice.show("bookmark: it is no longer there", { error: true });
    return;
  }
  if (listed !== undefined && bm.url !== listed) {
    s.notice.show("bookmark: it changed since it was listed: pick it again", { error: true });
    return;
  }
  goToBookmark(s, dropBookmark(bm.url, open));
}

/** A bookmark's target: its tab, its whole URL on a miss, or why not (a bookmarklet never runs). */
function goToBookmark(s: WindowState, target: DropBookmark) {
  if (target.kind === "refused") s.notice.show(BLOCKED_URL_TEXT, { error: true });
  else if (target.kind === "error") s.notice.show(target.message, { error: true });
  else goOrOpen(s, target.pattern, target.open, { literal: true });
}

/**
 * Goes to the tab `pattern` picks, or opens `open` when none matches; `literal`: the pattern is
 * a bookmark's address, whose `*` is no wildcard.
 */
function goOrOpen(
  s: WindowState,
  pattern: string,
  open: string | null,
  { literal = false }: { literal?: boolean } = {},
) {
  const win = s.win;
  const { list, where, inPrivate } = candidates(win);
  const selected = [...where].find(([, v]) => v.tab === win.gBrowser.selectedTab)?.[0] ?? null;
  const pick = pickDropTab(pattern, list, { selected, private: inPrivate, literal });
  if (pick.kind === "stay") return;
  if (pick.kind === "go") {
    const to = where.get(pick.id)!;
    goToTab(win, to.win, to.tabId);
    return;
  }
  if (open === null) {
    s.notice.show(dropMissText(pattern), { error: true });
    return;
  }
  const url = fixedUp(open);
  if (url === null) {
    s.notice.show(dropNotUrlText(open), { error: true });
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
