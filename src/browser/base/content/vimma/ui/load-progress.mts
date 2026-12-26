/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The status bar's load progress (docs/specs/statusbar-load-progress.md): a tabs progress
// listener keeps each tab's load estimate, and the line along the bar's top edge draws the
// selected tab's. vimma-core decides the estimate and what `[statusbar] progress` shows
// (load-progress.ts); the status bar asks this module for the percentage and renders it.

import { nextEstimate, progressView } from "../core/load-progress.mjs";

import type { ProgressSetting, ProgressView } from "../core/load-progress.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";
/** The fade's length; statusbar.css's `[state="done"]` and `[state="stopped"]` transitions. */
const FADE_MS = 300;
const instances: Set<LoadProgress> = new Set();

/**
 * `[statusbar] progress` from config.toml, for every window; ConfigHost sets it. A change
 * redraws every status bar, also in the middle of a load (decision 14).
 */
export const LoadProgressConfig = {
  setting: "off" as ProgressSetting,
  set(setting: ProgressSetting) {
    if (setting === this.setting) return;
    this.setting = setting;
    for (const progress of instances) progress.changed();
  },
};

/** An nsresult that is a failure: its top bit set, as Components.isSuccessCode reads it. */
const failure = (status: number) => status >>> 31 === 1;

/** One window's estimates and line. */
export class LoadProgress {
  declare win: BrowserWindow;
  /** the status bar's redraw */
  declare changed: () => void;
  declare line: HTMLElement | null;
  /** each browser's estimate for its current load (decision 3) */
  declare estimates: WeakMap<MozBrowser, number>;
  /**
   * whether each browser's last top-level network stop failed (decision 6); absent while a load
   * runs, and when it ended with no stop seen
   */
  declare failed: WeakMap<MozBrowser, boolean>;
  /** each browser's top-level document loads so far, to tell a replaced load from its successor */
  declare loads: WeakMap<MozBrowser, number>;
  /** the browser whose load the line shows or fades, and which of its loads */
  declare shown: MozBrowser | null;
  declare shownLoad: number;
  declare fade: number;
  declare listener: {
    onProgressChange: (
      browser: MozBrowser,
      webProgress: unknown,
      request: unknown,
      curSelf: number,
      maxSelf: number,
      curTotal: number,
      maxTotal: number,
    ) => void;
    onStateChange: (
      browser: MozBrowser,
      webProgress: { isTopLevel?: boolean } | null,
      request: unknown,
      flags: number,
      status: number,
    ) => void;
  };
  declare onTabAttr: (e: Event) => void;

  constructor(win: BrowserWindow, changed: () => void) {
    this.win = win;
    this.changed = changed;
    this.line = null;
    this.estimates = new WeakMap();
    this.failed = new WeakMap();
    this.loads = new WeakMap();
    this.shown = null;
    this.shownLoad = 0;
    this.fade = 0;
    const W = Ci.nsIWebProgressListener;
    this.listener = {
      // The totals are the only arguments that mean something for a remote tab (Research).
      onProgressChange: (browser, _wp, _req, _cs, _ms, curTotal, maxTotal) => {
        const prev = this.estimates.get(browser) ?? null;
        const next = nextEstimate(prev, curTotal, maxTotal);
        if (next === null || next === prev) return;
        this.estimates.set(browser, next);
        if (LoadProgressConfig.setting !== "off" && browser === this.selected()) this.changed();
      },
      onStateChange: (browser, webProgress, _req, flags, status) => {
        if (!webProgress?.isTopLevel || !(flags & W.STATE_IS_NETWORK)) return;
        if (flags & W.STATE_START) {
          // A new document load starts from nothing (behaviour 6), also when it replaces one
          // that kept the tab busy.
          this.estimates.delete(browser);
          this.failed.delete(browser);
          this.loads.set(browser, (this.loads.get(browser) ?? 0) + 1);
          if (browser === this.selected()) this.changed();
        } else if (flags & W.STATE_STOP) {
          this.failed.set(browser, failure(status));
          if (browser === this.selected()) this.changed();
        }
      },
    };
    this.onTabAttr = (e) => {
      const changed = (e as CustomEvent<{ changed?: string[] }>).detail?.changed;
      if (!changed?.includes("busy")) return;
      const tab = e.target as MozTabbrowserTab;
      const browser = tab.linkedBrowser;
      // Decision 3: each load starts from nothing, and an ended one leaves nothing behind.
      this.estimates.delete(browser);
      if (tab.hasAttribute("busy")) this.failed.delete(browser);
    };
  }

  /** Builds the line into `bar` and starts listening. */
  attach(bar: HTMLElement) {
    const line = this.win.document.createElementNS(HTML_NS, "div") as HTMLElement;
    line.className = "vimma-sb-progress";
    line.setAttribute("aria-hidden", "true");
    line.hidden = true;
    bar.append(line);
    this.line = line;
    this.win.gBrowser.addTabsProgressListener(this.listener);
    this.win.addEventListener("TabAttrModified", this.onTabAttr, true);
    instances.add(this);
  }

  detach() {
    instances.delete(this);
    if (this.fade) this.win.clearTimeout(this.fade);
    this.fade = 0;
    if (this.line) {
      this.win.removeEventListener("TabAttrModified", this.onTabAttr, true);
      this.win.gBrowser?.removeTabsProgressListener(this.listener);
    }
    this.line?.remove();
    this.line = null;
    this.shown = null;
  }

  private selected(): MozBrowser | null {
    return this.win.gBrowser?.selectedBrowser ?? null;
  }

  /**
   * Draws the line for the selected tab and returns what the setting shows (behaviours 2 to 10);
   * the status bar passes `percent` to statusSegments. Called from the bar's render, once a
   * frame at most.
   */
  render(browser: MozBrowser, loading: boolean): ProgressView {
    const setting = LoadProgressConfig.setting;
    const view = progressView(setting, loading, this.estimates.get(browser) ?? null);
    const line = this.line;
    if (!line) return view;
    if (view.line !== null) {
      // A switch from another tab, the start of a load (also one that replaced the load drawn),
      // or a line that was not drawing this load: the width is set at once, never slid from the
      // old one (decision 11).
      const load = this.loads.get(browser) ?? 0;
      if (
        this.shown !== browser ||
        this.shownLoad !== load ||
        line.hidden ||
        line.getAttribute("state") !== "loading"
      ) {
        this.stopFade();
        this.jump(line);
      }
      this.shown = browser;
      this.shownLoad = load;
      line.setAttribute("state", "loading");
      line.style.width = `${view.line * 100}%`;
      line.hidden = false;
      return view;
    }
    if (line.hidden) return view;
    const state = line.getAttribute("state");
    const drawing = setting === "line" || setting === "both";
    // Another load replaced the one drawn, before the new one has an estimate: as a stopped load
    // (behaviour 8).
    const replaced = loading && this.shownLoad !== (this.loads.get(browser) ?? 0);
    if (this.shown === browser && drawing && (!loading || replaced) && state === "loading") {
      // The load ended (behaviours 7 to 9): a success fills and fades, a stop or a failure
      // fades at its width, and reduced motion removes the line at once.
      if (this.win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        this.hide();
      } else if (!replaced && this.failed.get(browser) === false) {
        line.setAttribute("state", "done");
        line.style.width = "100%";
        this.startFade();
      } else {
        line.setAttribute("state", "stopped");
        this.startFade();
      }
    } else if (this.shown !== browser || !drawing || (state !== "done" && state !== "stopped")) {
      // Another tab, the setting changed, or a load without an estimate: gone at once.
      this.hide();
    }
    return view;
  }

  /** Suppresses the transition for the change made in this frame. */
  private jump(line: HTMLElement) {
    line.setAttribute("instant", "");
    // The next frame's callbacks run after this frame's style flush, which saw no transition.
    this.win.requestAnimationFrame(() => line.removeAttribute("instant"));
  }

  private startFade() {
    this.stopFade();
    this.fade = this.win.setTimeout(() => {
      this.fade = 0;
      this.hide();
    }, FADE_MS);
  }

  private stopFade() {
    if (this.fade) this.win.clearTimeout(this.fade);
    this.fade = 0;
  }

  private hide() {
    this.stopFade();
    const line = this.line;
    if (!line) return;
    line.hidden = true;
    line.removeAttribute("state");
    line.style.width = "0%";
    this.shown = null;
  }
}
