/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `:mcp request`: the waiting question's whole text, such as the file a save writes
// (docs/specs/agent-export.md behaviour 7), which its one-line question cannot show. The text is
// the gate's frozen copy of what a yes acts on (core requestView). A panel at the window's foot,
// styled as the `:` command line (cmdline.css), read-only: it takes keys only to scroll and
// close (VimmaHost hands them here as to a picker), and never answers the question, which comes
// back once the view closes.

import { loadCmdlineSheet } from "./cmdline.mjs";

export const REQUEST_VIEW_ID = "vimma-request-view";
const STATUSBAR_ID = "vimma-statusbar";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** One line's scroll at the default 13px text, in CSS pixels, where the line height is `normal`. */
const LINE_PX = 20;
const LINE_FONT_PX = 13;
/** How often an open view checks that its question still waits. */
const WAIT_CHECK_MS = 200;
/**
 * Set on the chrome root while the view is open, with its height: cmdline.css moves the notice
 * above it, as above the command line, so that no notice covers the end of the text a yes acts
 * on or the keys row under it (issue #1815).
 */
const OPEN_ATTR = "vimma-request-view-open";
const HEIGHT_VAR = "--vimma-request-view-height";

export class RequestView {
  /**
   * @param {BrowserWindow} win
   * @param {{ changed?: () => void }} [callbacks]  changed: after it opens or closes
   */
  constructor(win, { changed = () => {} } = {}) {
    this.win = win;
    this.changed = changed;
    /** @type {HTMLElement | null} */
    this.el = null;
    /** @type {HTMLElement | null} */
    this.title = null;
    /** @type {HTMLElement | null} */
    this.body = null;
    /** @type {HTMLElement | null} the keys line at its foot */
    this.keys = null;
    /** @type {number | null} the check that its question still waits */
    this.timer = null;
    /** @type {ResizeObserver | null} */
    this.resizeObserver = null;
  }

  get isOpen() {
    return !!this.el && !this.el.hidden;
  }

  /**
   * Shows `view`; its text goes in as text, never markup. It stays open only while `waits`
   * holds: once its question is answered, withdrawn or timed out it closes and calls `gone`, so a
   * new question with other values never comes back on the line behind an old body.
   * @param {{ title: string, body: string, answer?: string }} view  `answer`: the question's own
   *   answers, when they are not y and n
   * @param {() => boolean} waits  the question shown still waits
   * @param {() => void} [gone]  the question ended while the view was open
   * @returns {boolean} whether it opened (not over a page in DOM fullscreen)
   */
  open(view, waits, gone = () => {}) {
    if (this.win.document.documentElement.hasAttribute("inDOMFullscreen")) return false;
    if (!this.el) this.build();
    /** @type {HTMLElement} */ (this.title).textContent = view.title;
    // A proposal is answered with t, k or n (agent-apis behaviour 30), a widening with t or n.
    /** @type {HTMLElement} */ (this.keys).textContent =
      `j k scroll · q closes · answer the question with ${view.answer ?? "y or n"} once it is back`;
    const body = /** @type {HTMLElement} */ (this.body);
    body.textContent = view.body;
    body.scrollTop = 0;
    /** @type {HTMLElement} */ (this.el).hidden = false;
    this.win.document.documentElement.setAttribute(OPEN_ATTR, "true");
    this.stopWatching();
    this.timer = this.win.setInterval(() => {
      if (this.isOpen && waits()) return;
      const was = this.isOpen;
      this.close();
      if (was) gone();
    }, WAIT_CHECK_MS);
    this.changed();
    return true;
  }

  /** @private */
  stopWatching() {
    if (this.timer !== null) this.win.clearInterval(this.timer);
    this.timer = null;
  }

  close() {
    this.stopWatching();
    if (!this.isOpen) return;
    /** @type {HTMLElement} */ (this.el).hidden = true;
    this.win.document.documentElement.removeAttribute(OPEN_ATTR);
    this.changed();
  }

  /**
   * A key while open: j and k (or the arrows) a line, space and ctrl+d or ctrl+u (or the page
   * keys) a page, g and G the ends; q, Esc and Enter close. Every other key does nothing.
   * @param {string} key  as formatKey writes it
   */
  key(key) {
    const body = this.body;
    if (!body) return;
    // A line of the body's text at the size in force (`[theme] font_size`, ui-font-size
    // decision 14): its line height, or today's 20px in proportion where that is `normal`.
    const style = this.win.getComputedStyle(body);
    const line =
      parseFloat(style.lineHeight) ||
      (parseFloat(style.fontSize) * LINE_PX) / LINE_FONT_PX ||
      LINE_PX;
    const page = Math.max(line, body.clientHeight - line);
    switch (key) {
      case "j":
      case "down":
        body.scrollTop += line;
        break;
      case "k":
      case "up":
        body.scrollTop -= line;
        break;
      case "space":
      case "ctrl+d":
      case "pagedown":
        body.scrollTop += page;
        break;
      case "ctrl+u":
      case "pageup":
        body.scrollTop -= page;
        break;
      case "g":
      case "home":
        body.scrollTop = 0;
        break;
      case "G":
      case "shift+g":
      case "end":
        body.scrollTop = body.scrollHeight;
        break;
      case "q":
      case "esc":
      case "enter":
        this.close();
        break;
    }
  }

  /** Close and remove the element (VimmaHost.uninit). */
  destroy() {
    this.close();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.win.document.documentElement.style.removeProperty(HEIGHT_VAR);
    this.el?.remove();
    this.el = this.title = this.body = this.keys = null;
  }

  /** @private */
  build() {
    const doc = this.win.document;
    loadCmdlineSheet(this.win);
    /** @param {string} tag @param {string} [className] */
    const el = (tag, className) => {
      const node = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
      if (className) node.className = className;
      return node;
    };
    const container = el("div");
    container.id = REQUEST_VIEW_ID;
    container.hidden = true;
    container.setAttribute("role", "dialog");
    container.setAttribute("aria-label", "The waiting request's text, whole");
    const panel = el("div", "vimma-cmdline-panel");
    const title = el("div", "vimma-cmdline-row vimma-request-view-title");
    const body = el("pre", "vimma-request-view-body");
    const keys = el("div", "vimma-cmdline-row vimma-request-view-keys");
    panel.append(title, body, keys);
    container.append(panel);
    const statusBar = doc.getElementById(STATUSBAR_ID);
    const browser = doc.getElementById("browser");
    if (statusBar) statusBar.before(container);
    else if (browser) browser.after(container);
    else doc.body.append(container);
    // The panel's height, for the notice above it (as ui/cmdline.mjs).
    const Observer = /** @type {BrowserWindow & { ResizeObserver: typeof ResizeObserver }} */ (
      this.win
    ).ResizeObserver;
    this.resizeObserver = new Observer(() => {
      if (!this.isOpen) return;
      const height = Math.ceil(panel.getBoundingClientRect().height);
      doc.documentElement.style.setProperty(HEIGHT_VAR, `${height}px`);
    });
    this.resizeObserver.observe(panel);
    this.el = container;
    this.title = title;
    this.body = body;
    this.keys = keys;
  }
}
