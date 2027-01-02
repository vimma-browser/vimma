/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tab line (spec: docs/specs/tab-line.md): one row of text at the top of the window listing
// the current workspace's tabs. vimma-core decides what it says (tabline.ts); this module draws
// it into #navigator-toolbox before #nav-bar, at most once per frame, and never reads layout on
// the render path: the row's width and its font's column come from a ResizeObserver, as the
// status bar's do. It has no tab stop and no key handler (decision 17), and a pointer handler only
// under `[ui] tabline_mouse` (docs/specs/tab-line-mouse.md): a press switches, a double press
// closes.

import { DEFAULT_CONFIG, TABLINE_SETTINGS, TABLINE_WIDTH } from "../core/defaults.mjs";
import { temporaryMarker } from "../core/tempcontainers.mjs";
import { AGENT_GLYPH } from "../core/agent.mjs";
import { CHECKPOINT_GLYPH } from "../core/agent-prompt.mjs";
import {
  fitTabLine,
  nextTabLineSetting,
  tabLabelCase,
  tabLineEntries,
  tabLinePress,
  tabLineShown,
} from "../core/tabline.mjs";

import type { TabLineLabels, TabLineFit, TabLineHold } from "../core/tabline.mjs";
import type { Mode } from "../core/modes.mjs";
import type { TabLineSetting, TabLineWidth } from "../core/defaults.mjs";
import type { PanelState } from "../core/sidepanel.mjs";

export const TABLINE_ID = "vimma-tabline";
/** `[ui] tabline` in force, in every window (decision 5); `:tabline` writes it too. */
export const TABLINE_PREF = "vimma.ui.tabline";
/** Set on the root while the line is drawn: the status bar and tests read it. */
export const TABLINE_ATTR = "vimma-tabline";
const STYLESHEET = "chrome://browser/skin/vimma/tabline.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** Characters in the probe that measures one column of the line's font. */
const PROBE_CHARS = 10;
// As the status bar's: a title, a rename (SSTabRestoring), sound and the tabs themselves.
const TAB_EVENTS = [
  "TabSelect",
  "TabOpen",
  "TabClose",
  "TabMove",
  "TabAttrModified",
  "TabShow",
  "TabHide",
  "SSTabRestoring",
  // A tab put to sleep, and one woken (docs/specs/tab-sleep.md, behaviour 14): its entry is
  // drawn muted while it has no loaded page.
  "TabBrowserDiscarded",
  "TabBrowserInserted",
  "SSTabRestored",
];
// A held run (tab-line-mouse decision 10) ends when the list of tabs changes, or the current tab
// changes other than by a press.
const HOLD_EVENTS = ["TabSelect", "TabOpen", "TabClose", "TabMove", "TabShow", "TabHide"];
/** windows our sheet is loaded into (loading one twice throws) */
const styled: WeakSet<Window> = new WeakSet();
const instances: Set<TabLine> = new Set();

/**
 * A mini window (Firefox 162) is a single-tab window like a popup (tab-bar-visibility.mjs): its
 * second tab shows Firefox's strip, as a popup's does, and a popup has no line (no workspaces, so
 * no rows). Only the line is left out: the window keeps its workspaces, which keep the tab's own
 * when it goes back to the window it came from.
 */
const lineless = (win: Window) => win.document.documentElement.hasAttribute("mini-window");

/**
 * `[ui] tabline_width`, `[ui] tabline_mouse` and `[statusbar] tab` from config.toml, for every
 * window; ConfigHost sets them. A change redraws every line and status bar, and turns every
 * line's pointer handler on or off.
 */
export const TabLineConfig = {
  width: TABLINE_WIDTH.default as TabLineWidth,
  statusTab: true,
  mouse: false,
  set({ width, statusTab, mouse }: { width: TabLineWidth; statusTab: boolean; mouse: boolean }) {
    if (width === this.width && statusTab === this.statusTab && mouse === this.mouse) return;
    this.width = width;
    this.statusTab = statusTab;
    this.mouse = mouse;
    for (const line of instances) {
      line.listen(mouse);
      line.schedule();
      line.host.changed();
    }
  },
};

/** what the line needs from VimmaHost */
interface TabLineHost {
  /** the side panel's rows (SidePanel.snapshot) */
  rows: () => PanelState | null;
  /** gb's labels while they show */
  labels: () => TabLineLabels | null;
  /** the tabs an agent acts in, by id (docs/specs/agent-browser-parity.md behaviour 13) */
  agents?: () => ReadonlySet<string>;
  /** the tabs handed to the user, by id (docs/specs/agent-one-question.md behaviour 7) */
  handed?: () => ReadonlySet<string>;
  /** host state changes; returns unsubscribe */
  subscribe: (fn: () => void) => () => void;
  /** whether the line is drawn changed: the status bar may differ */
  changed: () => void;
  /** the mode a press is judged in (core tabLinePress) */
  mode: () => Mode;
  /** the selected tab's id, as the entries name it */
  current: () => string;
  /** a press switches, as a gb label does */
  select: (tabId: string) => void;
  /** a double press closes, as the side panel's x does */
  close: (tabId: string) => void;
}

export class TabLine {
  declare win: EarlyBrowserWindow;
  declare host: TabLineHost;
  declare line: HTMLElement | null;
  declare list: HTMLElement | null;
  declare probe: HTMLElement | null;
  declare width: number;
  declare column: number;
  declare frame: number;
  declare last: string;
  /** whether the last render drew the line */
  declare drawn: boolean;
  declare resize: ResizeObserver | null;
  declare unsubscribe: (() => void) | null;
  /** Each drawn entry's tab: a press names its tab by id, never by text (decision 6). */
  declare ids: WeakMap<Element, string>;
  declare fit: TabLineFit | null;
  /** the run kept under the pointer (tab-line-mouse decision 10) */
  declare hold: TabLineHold | null;
  /** the tab the last first press landed on (core tabLinePress) */
  declare armed: string | null;
  declare pressing: boolean;
  declare listening: boolean;
  /** a close by double press is running (its page may be asking first) */
  declare closing: boolean;
  /** presses wait for the pointer to move after a close */
  declare afterClose: boolean;
  declare moved: () => void;
  declare update: () => void;
  declare start: () => void;
  declare press: (e: MouseEvent) => void;
  declare unhold: () => void;
  declare left: () => void;

  static get(win: BrowserWindow) {
    for (const line of instances) if (line.win === win) return line;
    return null;
  }

  /**
   * The pref, else `[ui] tabline`'s default ("auto", decision 3), so a window drawn before the
   * config is read agrees with it, as the toolbar's pref does (toolbar-toggle decision 3).
   */
  static get setting(): TabLineSetting {
    const fallback = DEFAULT_CONFIG.ui?.tabline ?? "auto";
    const v = Services.prefs.getStringPref(TABLINE_PREF, fallback);
    return (TABLINE_SETTINGS as readonly string[]).includes(v) ? (v as TabLineSetting) : fallback;
  }

  static set setting(setting: TabLineSetting) {
    Services.prefs.setStringPref(TABLINE_PREF, setting);
  }

  /**
   * `:tabline` (decision 6): hides the line where `win` draws it, else shows it, in every window.
   * @returns whether it is shown now
   */
  static toggle(win: BrowserWindow): boolean {
    const next = nextTabLineSetting(!!TabLine.get(win)?.drawn);
    TabLine.setting = next;
    return next !== "off";
  }

  /** @param win  a browser window, possibly before its body exists */
  constructor(win: BrowserWindow, host: TabLineHost) {
    this.win = win as EarlyBrowserWindow;
    this.host = host;
    this.line = null;
    this.list = null;
    this.probe = null;
    this.width = 0;
    this.column = 0;
    this.frame = 0;
    this.last = "";
    this.drawn = false;
    this.resize = null;
    this.unsubscribe = null;
    this.ids = new WeakMap();
    this.fit = null;
    this.hold = null;
    this.armed = null;
    this.pressing = false;
    this.listening = false;
    this.closing = false;
    this.afterClose = false;
    this.moved = () => {
      this.afterClose = false;
    };
    this.update = () => this.schedule();
    this.start = () => this.build();
    this.press = (e: MouseEvent) => this.onPress(e);
    this.unhold = () => {
      if (!this.pressing) this.dropHold();
    };
    this.left = () => {
      this.afterClose = false;
      this.dropHold();
    };
  }

  init() {
    instances.add(this);
    Services.prefs.addObserver(TABLINE_PREF, this.update);
    if (this.win.document.readyState === "loading") {
      this.win.addEventListener("DOMContentLoaded", this.start, { once: true });
    } else {
      this.build();
    }
  }

  uninit() {
    const win = this.win;
    instances.delete(this);
    Services.prefs.removeObserver(TABLINE_PREF, this.update);
    win.removeEventListener("DOMContentLoaded", this.start);
    if (this.frame) win.cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.resize?.disconnect();
    this.resize = null;
    this.listen(false);
    if (this.line) for (const type of TAB_EVENTS) win.removeEventListener(type, this.update, true);
    this.line?.remove();
    this.probe?.remove();
    this.line = this.list = this.probe = null;
    win.document.documentElement.removeAttribute(TABLINE_ATTR);
  }

  /** Mark dirty; one render per frame however many triggers fire. */
  schedule() {
    if (this.frame || !this.line) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  /**
   * The tab ids in line order, as drawn or as they would be: gb labels them (decision 12).
   */
  tabIds(): string[] {
    if (lineless(this.win)) return [];
    return (this.host.rows()?.rows ?? []).map((r) => r.tabId);
  }

  private build() {
    const win = this.win as BrowserWindow;
    const doc = win.document;
    const navBar = doc.getElementById("nav-bar");
    if (this.line || !navBar) return;
    if (!styled.has(win)) {
      win.windowUtils.loadSheetUsingURIString(STYLESHEET, win.windowUtils.AUTHOR_SHEET);
      styled.add(win);
    }
    const el = (tag: string, className: string) => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
      node.className = className;
      return node;
    };
    const line = el("div", "vimma-tabline");
    line.id = TABLINE_ID;
    // Not a live region: the switch is said by the status bar's, not every change (decision 18).
    line.setAttribute("aria-label", "Tab line");
    line.hidden = true;
    // gb's labels are drawn in the link hints' case (core tabLabelCase), by CSS: the text stays
    // the letters to type.
    line.dataset.case = tabLabelCase();
    this.list = el("div", "vimma-tabline-list");
    line.append(this.list);
    // The probe and the width are the toolbox's, which keep their size while the line is hidden,
    // so gb on a line that is off fits at the window's real width from the first frame.
    this.probe = el("span", "vimma-tabline-probe");
    this.probe.setAttribute("aria-hidden", "true");
    this.probe.textContent = "0".repeat(PROBE_CHARS);
    const toolbox = navBar.parentElement as Element;
    // Above the address bar, which toolbar.css takes out of the flow when hidden (decision 2).
    navBar.before(line, this.probe);
    this.line = line;

    this.resize = new win.ResizeObserver((entries) => {
      let refit = false;
      for (const entry of entries) {
        if (entry.target === toolbox) {
          const w = entry.contentBoxSize[0]?.inlineSize ?? entry.contentRect.width;
          // Collapsed (browser full screen): the last width stands.
          if (w > 0 && w !== this.width) {
            this.width = w;
            refit = true;
          }
        } else if (entry.target === this.probe) {
          const w = entry.contentRect.width / PROBE_CHARS;
          if (w > 0 && w !== this.column) {
            this.column = w;
            refit = true;
          }
        }
      }
      if (refit) this.schedule();
    });
    this.resize.observe(toolbox);
    this.resize.observe(this.probe);
    for (const type of TAB_EVENTS) win.addEventListener(type, this.update, true);
    this.unsubscribe = this.host.subscribe(this.update);
    this.listen(TabLineConfig.mouse);
    this.schedule();
  }

  /**
   * Adds the pointer handler while `[ui] tabline_mouse` is on and removes it when it turns off,
   * so the default is a line with no pointer handler (tab-line-mouse decision 4). Without
   * `wantsUntrusted`: only the user's own press counts (decision 20).
   */
  listen(on: boolean) {
    const line = this.line;
    if (!line || on === this.listening) return;
    this.listening = on;
    const win = this.win;
    if (on) {
      line.addEventListener("mousedown", this.press);
      line.addEventListener("mousemove", this.moved);
      line.addEventListener("mouseleave", this.left);
      for (const type of HOLD_EVENTS) win.addEventListener(type, this.unhold, true);
    } else {
      line.removeEventListener("mousedown", this.press);
      line.removeEventListener("mousemove", this.moved);
      line.removeEventListener("mouseleave", this.left);
      for (const type of HOLD_EVENTS) win.removeEventListener(type, this.unhold, true);
      this.armed = null;
      this.afterClose = false;
      this.dropHold();
    }
  }

  /**
   * Whether `e` is a press this line handles, so the window's own press handling (which ends
   * hint mode and a focused block) leaves it alone.
   */
  takes(e: Event) {
    const target = e.target as Node | null;
    return this.listening && !!target && !!this.line?.contains(target);
  }

  private dropHold() {
    if (!this.hold) return;
    this.hold = null;
    this.schedule();
  }

  /**
   * A press on the line (docs/specs/tab-line-mouse.md): core decides, the host acts. A switch
   * keeps the run in view, so the entries hold still under the pointer (decision 10).
   */
  private onPress(e: MouseEvent) {
    // A close in flight: its "leave this page?" question spins a nested event loop inside this
    // handler, and a second close of the same tab would skip the question (Tabbrowser
    // beginRemoveTab, #tabsPendingPermitUnload). After a close, presses wait for the pointer to
    // move: GTK counts clicks only up to 3 (nsWindow.cpp), so a fourth press of the same burst
    // would arrive as a first press on the entry that slid under the pointer (behaviour 7).
    if (this.closing || this.afterClose) return;
    const target = e.target as Element | null;
    const entry = target?.closest?.(".vimma-tabline-tab");
    const tabId = (entry && this.ids.get(entry)) ?? null;
    const { effect, armed } = tabLinePress({
      tabId,
      button: e.button,
      detail: e.detail,
      // The selected tab, not the current row: a tab pinned since the draw has no row.
      current: this.host.current(),
      mode: this.host.mode(),
      armed: this.armed,
    });
    this.armed = armed;
    if (effect.kind === "none") return;
    if (effect.kind === "close") {
      this.closing = true;
      this.afterClose = true;
      try {
        this.host.close(effect.tabId);
      } finally {
        this.closing = false;
      }
      return;
    }
    const fit = this.fit;
    const first = fit?.items[0];
    const last = fit?.items.at(-1);
    if (fit && first && last && (fit.before || fit.after)) {
      this.hold = { first: first.tabId, last: last.tabId };
    }
    this.pressing = true;
    try {
      this.host.select(effect.tabId);
    } finally {
      this.pressing = false;
    }
    // A tab without a browser (asleep, or never loaded) is named by its workspace id until it is
    // selected, then by its new panel: the second press and the hold name it by the new id.
    const now = this.host.current();
    if (now !== effect.tabId) {
      if (this.armed === effect.tabId) this.armed = now;
      const hold = this.hold;
      if (hold) {
        this.hold = {
          first: hold.first === effect.tabId ? now : hold.first,
          last: hold.last === effect.tabId ? now : hold.last,
        };
      }
    }
  }

  private render() {
    const line = this.line;
    if (!line) return;
    const labels = this.host.labels();
    const setting = TabLine.setting;
    // Off, or under "auto" with one tab, and no labels: nothing to list, so the panel's rows are
    // not built and the default costs a tab event nothing. The window's visible tabs are its
    // workspace's.
    const win = this.win as BrowserWindow;
    const idle =
      lineless(win) ||
      (!labels &&
        (setting === "off" || (setting === "auto" && win.gBrowser.visibleTabs.length < 2)));
    const panel = idle ? null : this.host.rows();
    const rows = panel?.rows ?? [];
    const drawn = !idle && tabLineShown(setting, rows.length, !!labels) && rows.length > 0;
    if (drawn !== this.drawn) {
      this.drawn = drawn;
      line.hidden = !drawn;
      this.win.document.documentElement.toggleAttribute(TABLINE_ATTR, drawn);
      this.host.changed();
    }
    if (!drawn) return;
    // Before the first measure (a window just opened): a generous width; the observer refits.
    const columns =
      this.column > 0 && this.width > 0 ? Math.floor(this.width / this.column + 0.01) : 200;
    const hold = this.hold;
    const fit = fitTabLine(
      tabLineEntries(rows, panel?.panes ?? [], this.host.agents?.(), this.host.handed?.()),
      {
        width: columns,
        nameWidth: TabLineConfig.width,
        labels,
        hold,
      },
    );
    // Core could not keep the run: the line fits itself again from here on.
    if (hold && (fit.items[0]?.tabId !== hold.first || fit.items.at(-1)?.tabId !== hold.last)) {
      this.hold = null;
    }
    this.fit = fit;
    // "auto" (issue #2844): with every tab in view the entries stretch to fill the line, by CSS;
    // a line that scrolls keeps the default's columns, where stretching would only add uneven
    // gaps.
    line.toggleAttribute("fill", TabLineConfig.width === "auto" && !fit.before && !fit.after);
    const key = JSON.stringify([fit, labels?.typed ?? null]);
    if (key === this.last) return;
    this.last = key;
    (this.list as HTMLElement).replaceChildren(...this.draw(fit));
  }

  private draw(fit: TabLineFit) {
    const doc = this.win.document;
    const el = (className: string, text: string = "") => {
      const node = doc.createElementNS(HTML_NS, "span") as HTMLElement;
      node.className = className;
      node.textContent = text;
      return node;
    };
    /** A glyph shown, its words read in its place (m7-a11y: no meaning by glyph alone). */
    const glyph = (shown: string, words: string) => {
      const seen = el("vimma-tabline-glyph", shown);
      seen.setAttribute("aria-hidden", "true");
      return [seen, el("vimma-tabline-sr", words)];
    };
    const out: HTMLElement[] = [];
    if (fit.before) {
      const more = el("vimma-tabline-more", `‹${fit.before}`);
      more.dataset.side = "before";
      out.push(more);
    }
    for (const item of fit.items) {
      const tab = el("vimma-tabline-tab");
      tab.dataset.number = String(item.number);
      this.ids.set(tab, item.tabId);
      if (item.current) tab.setAttribute("current", "");
      // Muted by CSS, in the same columns, and said in words (tab-sleep, decision 17).
      if (item.asleep) tab.setAttribute("asleep", "");
      // Its number and name in the colour, by CSS; the text is the same without it
      // (docs/specs/tab-colors.md, behaviours 5 and 14).
      if (item.color) tab.dataset.color = item.color;
      if (item.label) {
        // The letters still to type: the typed ones narrowed the line already (decision 13).
        const label = el("vimma-tabline-label", item.rest ?? item.label);
        label.dataset.label = item.label;
        tab.append(label, doc.createTextNode(" "));
      }
      tab.append(el("vimma-tabline-number", String(item.number)));
      if (item.pane) tab.append(...glyph("▪", " in a pane"));
      // In the fixed columns before the name, so a cut name never hides it (temporary-containers
      // decision 16); its colour is the CSS's, and the text says it without colour.
      if (item.temporary) {
        const marker = temporaryMarker(item.temporary);
        const seen = el("vimma-tabline-temporary", marker);
        seen.setAttribute("aria-hidden", "true");
        tab.append(doc.createTextNode(" "), seen, el("vimma-tabline-sr", ` temporary ${marker}`));
      }
      // agent-browser-parity behaviour 13, P11: drawn by Vimma, static, in the fixed columns
      // too, and said in words.
      if (item.agent) {
        const seen = el("vimma-tabline-agent", AGENT_GLYPH);
        seen.setAttribute("aria-hidden", "true");
        tab.append(doc.createTextNode(" "), seen, el("vimma-tabline-sr", " agent at work"));
      }
      // agent-one-question behaviour 7: a tab an agent handed to the user, until it is selected.
      if (item.handed) {
        const seen = el("vimma-tabline-handed", CHECKPOINT_GLYPH);
        seen.setAttribute("aria-hidden", "true");
        tab.append(doc.createTextNode(" "), seen, el("vimma-tabline-sr", " handed to you"));
      }
      if (item.name) tab.append(doc.createTextNode(" "), el("vimma-tabline-name", item.name));
      if (item.playing) tab.append(doc.createTextNode(" "), ...glyph("♪", "playing sound"));
      if (item.asleep) tab.append(el("vimma-tabline-sr", " asleep"));
      out.push(tab);
    }
    if (fit.after) {
      const more = el("vimma-tabline-more", `${fit.after}›`);
      more.dataset.side = "after";
      out.push(more);
    }
    return out;
  }
}
