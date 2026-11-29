/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A brief chrome-level toast (spec: docs/specs/m2-tab-keys.md), e.g. "Split right: not
// implemented yet". A manual popover in the chrome document: top layer, above remote content and
// the help overlay, and it never takes focus. One per window; a new message replaces the old one.
//
// Screen readers (spec m7-a11y) hear it through two live regions that are always in the tree,
// visually hidden: a polite one, and an assertive one for errors. A region that appears with its
// text (the popover) is not reliably announced, so the popover itself is aria-hidden. The same
// text again while it is still shown is not announced again.
//
// How long it stays grows with its length, and each window keeps its last notices for
// `:messages` (core notice.mjs; docs/specs/m2-tab-keys.md, Since changed; issue #1686).

import { NOTICE_BASE_MS, noticeDuration, rememberNotice } from "../core/notice.mjs";

/** @import { NoticeEntry } from "../core/notice.mjs" */

export const NOTICE_ID = "vimma-notice";
export const NOTICE_LIVE_ID = "vimma-notice-live";
export const NOTICE_ALERT_ID = "vimma-notice-alert";
const STYLESHEET = "chrome://browser/skin/vimma/notice.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** @type {WeakSet<BrowserWindow>} windows our stylesheet is loaded into */
const styled = new WeakSet();

/** `[ui] notice_ms` from config.toml, for every window; ConfigHost sets it. */
export const NoticeConfig = { base: /** @type {number} */ (NOTICE_BASE_MS.default) };

export class Notice {
  /** @param {BrowserWindow} win  a browser window */
  constructor(win) {
    this.win = win;
    /** @type {HTMLElement | null} */
    this.el = null;
    /** @type {HTMLElement | null} */
    this.polite = null;
    /** @type {HTMLElement | null} */
    this.alert = null;
    /** @type {number | null} */
    this.timer = null;
    /** Shown until the next key (`untilKey`) rather than for a time. */
    this.untilKey = false;
    /** How long the last notice was given, in ms (core noticeDuration). */
    this.ms = 0;
    /** @type {NoticeEntry[]} the window's last notices, oldest first, for `:messages` */
    this.history = [];
  }

  /**
   * Shows `text`, except while a page is in DOM fullscreen (a video): the toast would sit over
   * it, and Firefox's own chrome is hidden there too (`inDOMFullscreen` on the root, set by
   * browser-fullScreenAndPointerLock.js).
   * It goes into `:messages` either way: one that was not shown is the one to read there.
   * @param {string} text
   * @param {{ error?: boolean, ms?: number, untilKey?: boolean }} [options]  error: something was
   *   refused or failed; said assertively, and it stays at least 6 s. ms: how long it stays when
   *   that is longer than its reading time (core noticeDuration). untilKey: it stays until the
   *   host sees the next key (`keyPressed`) instead, for a refusal that says what to do
   *   (docs/specs/multiple-splits.md, 4)
   * @returns {boolean} whether it is shown
   */
  show(text, { error = false, ms, untilKey = false } = {}) {
    this.history = rememberNotice(this.history, { text, error, at: Date.now() });
    if (this.win.document.documentElement.hasAttribute("inDOMFullscreen")) return false;
    const fresh = !this.el;
    const el = this.el ?? this.build();
    const shown = el.matches(":popover-open");
    if (fresh) {
      // A region that is new to the accessible tree misses its first change: speak a frame on.
      this.win.requestAnimationFrame(() => this.#say(text, error));
    } else if (!shown || el.textContent !== text) {
      this.#say(text, error);
    }
    el.textContent = text;
    if (!shown) el.showPopover();
    if (this.timer !== null) this.win.clearTimeout(this.timer);
    this.ms = noticeDuration(text, { base: NoticeConfig.base, error, ...(ms ? { ms } : {}) });
    this.timer = untilKey ? null : this.win.setTimeout(() => this.hide(), this.ms);
    this.untilKey = untilKey;
    return true;
  }

  /** A key was pressed: a notice shown `untilKey` goes. Called before the key's own action. */
  keyPressed() {
    if (this.untilKey) this.hide();
  }

  hide() {
    if (this.timer !== null) this.win.clearTimeout(this.timer);
    this.timer = null;
    this.untilKey = false;
    if (this.el?.matches(":popover-open")) this.el.hidePopover();
  }

  /** Hide and remove the elements (VimmaHost.uninit). */
  destroy() {
    this.hide();
    this.el?.remove();
    this.polite?.parentElement?.remove();
    this.el = this.polite = this.alert = null;
  }

  /**
   * @param {string} text
   * @param {boolean} error
   */
  #say(text, error) {
    if (!this.polite || !this.alert) return; // destroyed in between
    const [speak, quiet] = error ? [this.alert, this.polite] : [this.polite, this.alert];
    quiet.textContent = "";
    speak.textContent = text;
  }

  /**
   * @private
   * @returns {HTMLElement}
   */
  build() {
    if (!styled.has(this.win)) {
      this.win.windowUtils.loadSheetUsingURIString(STYLESHEET, this.win.windowUtils.AUTHOR_SHEET);
      styled.add(this.win);
    }
    const doc = this.win.document;
    /** @param {string} tag */
    const el = (tag) => /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
    const toast = el("div");
    toast.id = NOTICE_ID;
    toast.popover = "manual";
    toast.setAttribute("aria-hidden", "true");
    const regions = el("div");
    regions.className = "vimma-notice-live";
    const polite = el("div");
    polite.id = NOTICE_LIVE_ID;
    polite.setAttribute("role", "status");
    polite.setAttribute("aria-live", "polite");
    polite.setAttribute("aria-atomic", "true");
    const alert = el("div");
    alert.id = NOTICE_ALERT_ID;
    alert.setAttribute("role", "alert");
    alert.setAttribute("aria-live", "assertive");
    alert.setAttribute("aria-atomic", "true");
    regions.append(polite, alert);
    doc.body.append(toast, regions);
    this.el = toast;
    this.polite = polite;
    this.alert = alert;
    return toast;
  }
}
