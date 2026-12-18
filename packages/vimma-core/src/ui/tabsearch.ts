/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tab search (docs/specs/tab-search.md): what the goto picker lists across windows and recently
 * closed tabs and windows, its sections, the private filter, the caps and the accessible names.
 * Pure; the host (host/tab-search.mts) collects the windows and SessionStore's closed data.
 */
import { AGENT_GLYPH } from "../agent/agent.ts";
import { markerWords, sectionOf } from "./picker.ts";
import { displayLabel } from "../workspaces/tablabels.ts";

import type { PickerItem } from "./picker.ts";
import type { TabSearchClosed } from "./tabsearch-closed.ts";

export { sectionOf };
export { TAB_SEARCH_CLOSED_DEFAULT, TAB_SEARCH_CLOSED_VALUES } from "./tabsearch-closed.ts";
export type { TabSearchClosed } from "./tabsearch-closed.ts";

/** Closed tabs listed, as Firefox's `browser.sessionstore.max_tabs_undo` (decision 3). */
export const CLOSED_TAB_CAP = 25;
/** Closed windows listed, as Firefox's `browser.sessionstore.max_windows_undo`. */
export const CLOSED_WINDOW_CAP = 5;
/** Rows rendered at once; the rest are a "… N more" row (decision 10). */
export const ROW_CAP = 200;

/** A recently closed tab, as the host reads it from SessionStore. */
export type ClosedTab = {
  closedId: number;
  title: string;
  /** the current entry of its saved history */
  url: string;
  closedAt: number;
  /** closed in a private window */
  private: boolean;
  /** the workspace that owns its container, or "" */
  workspaceName: string;
  /** that workspace is the agent workspace */
  agent?: boolean;
};
/** A recently closed window. */
export type ClosedWindow = { closedId: number; title: string; tabCount: number; closedAt: number };
export type TabSearchInput = {
  /** the window searching is (part of) the private workspace */
  private: boolean;
  /** this window first, then the others, most recent first */
  windows: { private: boolean; items: PickerItem[] }[];
  closedTabs: ClosedTab[];
  /** never a private one (Firefox keeps none) */
  closedWindows: ClosedWindow[];
  /** `[tabs] search_closed`; "off" lists no closed tab or window */
  searchClosed?: TabSearchClosed;
};

export function closedTabItem(c: ClosedTab): PickerItem {
  const markers = markerWords({ agent: c.agent, closed: true });
  return Object.freeze({
    tabId: `closed:${c.closedId}`,
    workspaceId: "",
    workspaceName: c.workspaceName,
    workspaceIndex: 0,
    tabIndex: 0,
    title: c.title,
    url: c.url,
    label: null,
    display: displayLabel({ label: null, title: c.title, url: c.url }),
    active: false,
    markers,
    closed: true,
    ...(c.agent ? { agent: true } : {}),
  });
}

export function closedWindowItem(c: ClosedWindow): PickerItem {
  return Object.freeze({
    tabId: `closedwin:${c.closedId}`,
    workspaceId: "",
    workspaceName: "",
    workspaceIndex: 0,
    tabIndex: 0,
    title: c.title,
    url: "",
    label: null,
    display: c.title || "Closed window",
    active: false,
    markers: "closed window",
    closed: true,
    closedWindow: true,
    tabCount: c.tabCount,
  });
}

/**
 * Sorts recently closed tabs or windows newest first. SessionStore stamps `closedAt` in whole
 * milliseconds and keeps entries closed in the same one oldest first, so ties go by `closedId`,
 * which it hands out in closing order.
 */
export function newestClosedFirst(
  a: { closedAt: number; closedId: number },
  b: { closedAt: number; closedId: number },
) {
  return b.closedAt - a.closedAt || b.closedId - a.closedId;
}

/**
 * Everything tab search lists, in order (decision 3): this window's tabs, the other windows',
 * then "Recently closed": closed tabs newest first, then closed windows. A normal window never
 * lists a private tab, open or closed, and a private window lists private ones only (decision 5).
 * `search_closed = "off"` leaves the closed ones out.
 */
export function tabSearchItems(input: TabSearchInput): PickerItem[] {
  const same = input.windows.filter((w) => w.private === input.private);
  const open = same.flatMap((w, i) =>
    i === 0 ? w.items : w.items.map((item) => Object.freeze({ ...item, window: i + 1 })),
  );
  if (input.searchClosed === "off") return open;
  const tabs = input.closedTabs
    .filter((c) => c.private === input.private)
    .sort(newestClosedFirst)
    .slice(0, CLOSED_TAB_CAP)
    .map(closedTabItem);
  const windows = input.private
    ? []
    : [...input.closedWindows]
        .sort(newestClosedFirst)
        .slice(0, CLOSED_WINDOW_CAP)
        .map(closedWindowItem);
  return [...open, ...tabs, ...windows];
}

/**
 * A section's heading row: `work · 12`, `personal · 40 · w2`, `Recently closed · 9`.
 * @param item the section's first item
 */
export function sectionHeading(item: PickerItem, count: number) {
  if (item.closed) return `Recently closed · ${count}`;
  const name = item.agent ? `${AGENT_GLYPH} ${item.workspaceName}` : item.workspaceName;
  const window = item.window ? ` · w${item.window}` : "";
  return `${name || "tabs"} · ${count}${window}`;
}

/**
 * An option's accessible name (decision 11): the tab, its workspace, its window or "recently
 * closed", and its markers as words. A listbox cannot hold headings, so the section is here.
 */
export function accessibleName(item: PickerItem) {
  if (item.closedWindow) {
    const n = item.tabCount ?? 0;
    return `${item.display}, closed window, ${n} ${n === 1 ? "tab" : "tabs"}`;
  }
  const parts = [item.display];
  if (item.workspaceName) parts.push(item.workspaceName);
  if (item.window) parts.push(`window ${item.window}`);
  if (item.closed) parts.push("recently closed");
  for (const word of (item.markers ?? "").split(" ")) {
    if (!word || word === "closed") continue;
    // The agent workspace's name usually says it already.
    if (word === "agent" && item.workspaceName === "agent") continue;
    parts.push(word);
  }
  return parts.join(", ");
}

/** What the live region says after the query changes (decision 11). */
export function countText(n: number) {
  if (!n) return "no tabs match";
  return `${n} ${n === 1 ? "tab" : "tabs"}`;
}

/**
 * The rows rendered: at most `cap`, a window that keeps the selection inside it, so `j`/`k` and
 * `Tab` reach every row while hundreds of tabs render as 200 (decision 10).
 */
export function rowRange(
  total: number,
  selected: number,
  cap = ROW_CAP,
): { start: number; end: number } {
  if (total <= cap) return { start: 0, end: total };
  const start = Math.max(0, Math.min(selected - Math.floor(cap / 2), total - cap));
  return { start, end: start + cap };
}
