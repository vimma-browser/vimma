/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the goto picker lists (spec: docs/specs/m2-picker-rename.md): core pickerItems over the
// window's tabs. Tab ids are `tab.linkedPanel`, or for a lazy tab (no panel until it is first
// selected, as every restored background tab is) the window model's uuid (m3-workspaces 3), or
// in a window without workspaces an id core tabIds keeps for it.

import { pageUrl } from "../core/pageurl.mjs";
import { pickerItems } from "../core/picker.mjs";
import { tabIds } from "../core/tabs.mjs";
import { getTabLabel } from "../workspaces/tab-labels.mjs";
import { selectableTabs } from "./tab-ops.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { TabColors } from "../ui/tab-colors.mjs";

import type { PickerItem } from "../core/picker.mjs";
import type { Workspaces } from "../core/workspaces.mjs";

type Tab = MozTabbrowserTab;

/**
 * The ids of a window without workspaces. One set for every window: tab search lists several
 * windows' tabs together, so an id must not repeat across them.
 */
const windowTabIds: ReturnType<typeof tabIds<Tab>> = tabIds();

const gBrowserOf = (win: BrowserWindow) => win.gBrowser;

/**
 * The workspace model the picker lists: the window's workspaces (m3-workspaces 2b), every
 * workspace's tabs in the window's tab order; selecting one in another workspace switches to it
 * (WindowWorkspaces' TabSelect). A window without workspaces (a private window, a popup, or
 * every window when containers are off) lists its visible tabs.
 */
export function pickerWorkspaces(win: BrowserWindow): Workspaces {
  const ww = WindowWorkspaces.get(win);
  const model = ww?.model;
  if (ww && model) {
    const order = new Map(gBrowserOf(win).tabs.map((t, i) => [ww.idOf(t), i]));
    const at = (id: string) => order.get(id) ?? Infinity;
    const panel = (id: string) => ww.tabOf(id)?.linkedPanel || id;
    return {
      ...model,
      workspaces: model.workspaces.map((w) => ({
        ...w,
        tabs: [...w.tabs].sort((a, b) => at(a) - at(b)).map(panel),
        activeTab: w.activeTab && panel(w.activeTab),
        panes: null,
      })),
    };
  }
  const tabs = selectableTabs(win);
  const workspace = {
    id: "window",
    name: "",
    container: "",
    tabs: tabs.map((t) => windowTabIds.idOf(t)),
    activeTab: selectedTabId(win),
    panes: null,
  };
  return { workspaces: [workspace], active: workspace.id, next: 1 };
}

/** A tab's id, as the side panel's rows and the tab line name it. */
export function tabIdOf(tab: Tab) {
  return windowTabIds.idOf(tab);
}

/**
 * The selected tab's id, as the picker's rows name it: its panel, the same in a window with
 * workspaces or without, since the selected tab is loaded.
 */
export function selectedTabId(win: BrowserWindow) {
  return windowTabIds.idOf(gBrowserOf(win).selectedTab);
}

export function tabById(win: BrowserWindow, tabId: string): Tab | undefined {
  const tab = windowTabIds.find(gBrowserOf(win).tabs, tabId);
  if (tab) return tab;
  return WindowWorkspaces.get(win)?.tabOf(tabId) ?? undefined;
}

/**
 * Every tab the picker lists, with its title, URL, rename and audio and pinned state. Nothing
 * here loads a lazy tab: its browser answers title and URL from SessionStore (tab-search,
 * decision 9).
 * @param options  `name`: the workspace name of a window without workspaces (the private
 *   workspace)
 */
export function gotoItems(
  win: BrowserWindow,
  {
    agentId = null,
    window,
    name,
  }: { agentId?: string | null; window?: number; name?: string } = {},
): PickerItem[] {
  const base = pickerWorkspaces(win);
  const model =
    name === undefined
      ? base
      : { ...base, workspaces: base.workspaces.map((w) => (w.name ? w : { ...w, name })) };
  const labels: Record<string, string> = {};
  for (const id of model.workspaces.flatMap((w) => w.tabs)) {
    const tab = tabById(win, id);
    const label = tab && getTabLabel(tab);
    if (label) labels[id] = label;
  }
  return pickerItems(
    model,
    (id) => {
      const tab = tabById(win, id);
      if (!tab) return undefined;
      const browser = tab.linkedBrowser;
      return {
        title: browser.contentTitle || tab.label,
        url: pageUrl(browser.currentURI?.spec ?? ""),
        // docs/specs/tab-colors.md behaviour 19: shown and found by the name its rule gives.
        name: TabColors.nameOf(browser),
        playing: !!tab.soundPlaying,
        muted: !!tab.muted,
        pinned: !!tab.pinned,
      };
    },
    labels,
    { agentId, ...(window !== undefined ? { window } : {}) },
  );
}
