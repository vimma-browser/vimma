/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Tab colours (docs/specs/tab-colors.md): each tab's colour, kept beside the address it was
// looked up for, so that a redraw of the tab line or the side panel costs no lookup and a lookup
// runs only when a tab's address or the config changes (decision 8). vimma-core matches the
// address (tab-rules.ts); the side panel's rows carry the colour, and the stylesheets draw it.

import { resolveTabRules, tabColorFor } from "../core/tab-rules.mjs";

import type { TabRule, TabRules } from "../core/tab-rules.mjs";

type SiteColorRule = { readonly match: string; readonly tabColor?: string };
type Known = { rules: TabRules; url: string; color: string | null };

/** each browser's colour, and the rules and the address it was looked up for */
const known: WeakMap<MozBrowser, Known> = new WeakMap();
/** every window's redraw, for a change of the rules */
const watchers: Set<() => void> = new Set();

/**
 * The colour rules from config.toml, for every window; ConfigHost sets them. A change redraws
 * every window's tab line and side panel, which look each tab up again (behaviour 11).
 */
export const TabColors = {
  rules: resolveTabRules([], []),
  /** the rules' colour-relevant text, to tell a change from a read that changed nothing else */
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
    return TabColors.lookUp(browser, browser.currentURI?.spec ?? "");
  },

  /** The colour of `url` for `browser`, kept for the next draw. */
  lookUp(browser: MozBrowser, url: string): string | null {
    const was = known.get(browser);
    if (was && was.url === url && was.rules === TabColors.rules) return was.color;
    const color = tabColorFor(url, TabColors.rules);
    known.set(browser, { rules: TabColors.rules, url, color });
    return color;
  },

  /**
   * Calls `changed` when a tab of `win` changes colour: a tab of any workspace, selected or not,
   * takes its new address's colour when the address is committed (behaviour 9), since no tab
   * event is certain to follow a background tab's navigation; and every window's tabs when the
   * rules change.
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
        const was = before && before.rules === TabColors.rules ? before.color : null;
        const now = TabColors.lookUp(browser, location?.spec ?? browser.currentURI?.spec ?? "");
        if (now !== was) changed();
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
