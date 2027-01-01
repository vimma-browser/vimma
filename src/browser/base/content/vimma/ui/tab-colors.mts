/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Tab colours and names (docs/specs/tab-colors.md): each tab's colour and the `[[tab_rules]]`
// rule that names it, kept beside the address they were looked up for, so that a redraw of the
// tab line or the side panel costs no lookup and a lookup runs only when a tab's address or the
// config changes (decisions 8 and 25). vimma-core matches the address (tab-rules.ts); the side
// panel's rows carry the colour, and displayLabel joins the name with the title at each draw.
// The name is display only: the page's title, tab.label and what the control socket and the
// agent tools report are not touched (decision 23).

import { resolveTabRules, tabColorFor, tabNameFor } from "../core/tab-rules.mjs";

import type { TabName, TabRule, TabRules } from "../core/tab-rules.mjs";

type SiteColorRule = { readonly match: string; readonly tabColor?: string };
type Known = { rules: TabRules; url: string; color: string | null; name: TabName | null };

/** each browser's colour and name, and the rules and the address they were looked up for */
const known: WeakMap<MozBrowser, Known> = new WeakMap();
/** every window's redraw, for a change of the rules */
const watchers: Set<() => void> = new Set();

/**
 * The colour and name rules from config.toml, for every window; ConfigHost sets them. A change
 * redraws every window's tab line and side panel, which look each tab up again (behaviours 11
 * and 20).
 */
export const TabColors = {
  rules: resolveTabRules([], []),
  /** the rules' text, to tell a change from a read that changed nothing else */
  key: JSON.stringify(resolveTabRules([], [])),

  /** `[sites]` and `[[tab_rules]]`, as the config resolved them (behaviour 3) */
  configure(sites: readonly SiteColorRule[], list: readonly TabRule[]) {
    const rules = resolveTabRules(sites, list);
    const key = JSON.stringify(rules);
    if (key === this.key) return;
    this.key = key;
    this.rules = rules;
    for (const fn of watchers) {
      try {
        fn();
      } catch (e) {
        console.error("vimma: tab colours not redrawn", e);
      }
    }
  },

  /**
   * The colour of the page `browser` shows: its committed address (decision 9), which a lazy
   * or sleeping tab's browser answers from the session without loading it (behaviour 9).
   */
  of(browser: MozBrowser | null | undefined): string | null {
    if (!browser) return null;
    return TabColors.lookUp(browser, browser.currentURI?.spec ?? "").color;
  },

  /**
   * The `[[tab_rules]]` name of the page `browser` shows, by the same address as its colour
   * (behaviour 20), or null.
   */
  nameOf(browser: MozBrowser | null | undefined): TabName | null {
    if (!browser) return null;
    return TabColors.lookUp(browser, browser.currentURI?.spec ?? "").name;
  },

  /** The colour and name of `url` for `browser`, kept for the next draw. */
  lookUp(browser: MozBrowser, url: string): Known {
    const was = known.get(browser);
    if (was && was.url === url && was.rules === TabColors.rules) return was;
    const rules = TabColors.rules;
    const now = { rules, url, color: tabColorFor(url, rules), name: tabNameFor(url, rules) };
    known.set(browser, now);
    return now;
  },

  /**
   * Calls `changed` when a tab of `win` changes colour or name: a tab of any workspace, selected
   * or not, takes its new address's colour and name when the address is committed, also within
   * the document (behaviours 9 and 20), since no tab event is certain to follow a background
   * tab's navigation or a pushState; and every window's tabs when the rules change.
   * @returns stop
   */
  watch(win: BrowserWindow, changed: () => void): () => void {
    const listener = {
      onLocationChange(
        browser: MozBrowser,
        progress: nsIWebProgress | null,
        _request: unknown,
        location: nsIURI | null,
      ) {
        if (!progress?.isTopLevel) return;
        const before = known.get(browser);
        const was = before && before.rules === TabColors.rules ? before : null;
        const now = TabColors.lookUp(browser, location?.spec ?? browser.currentURI?.spec ?? "");
        // The name is the rule object itself, the same for the same rule (tabNameFor).
        if (now.color !== (was?.color ?? null) || now.name !== (was?.name ?? null)) changed();
      },
    };
    // A window's state is built before browser-init.js's onDOMContentLoaded makes gBrowser: the
    // listener goes on once it exists, as WindowWorkspaces' does.
    let added = false;
    let stopped = false;
    const add = () => {
      if (added || stopped || !win.gBrowser) return;
      added = true;
      win.removeEventListener("DOMContentLoaded", add);
      win.removeEventListener("load", add);
      win.gBrowser.addTabsProgressListener(listener);
    };
    add();
    if (!added) {
      win.addEventListener("DOMContentLoaded", add);
      win.addEventListener("load", add);
    }
    watchers.add(changed);
    return () => {
      stopped = true;
      watchers.delete(changed);
      win.removeEventListener("DOMContentLoaded", add);
      win.removeEventListener("load", add);
      if (added) win.gBrowser?.removeTabsProgressListener(listener);
    };
  },
};
