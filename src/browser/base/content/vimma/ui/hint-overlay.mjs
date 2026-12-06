/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Link-hint labels (spec: docs/specs/m1-hints.md), drawn in the chrome document over the
// page's <browser>, never in the page: the page cannot see, restyle or remove them. The layer
// is a child of the browser's .browserStack (a XUL stack, so it covers exactly the browser),
// ignores the mouse and clips to the content area. Element focus outlines the chosen text block
// in a layer of its own beside it (docs/specs/element-focus.md, decision 6), and `gs` the scroll
// area it chose for a moment (docs/specs/scroll-area.md, decision 8).

/** @import { Hint } from "../core/hints.mjs" */
/** @import { HintTarget } from "../actors/VimmaActors.sys.mjs" */

export const HINT_OVERLAY_ID = "vimma-hints";
export const ELEMENT_OUTLINE_ID = "vimma-element";
export const SCROLL_AREA_OUTLINE_ID = "vimma-scroll-area";
const STYLESHEET = "chrome://browser/skin/vimma/hints.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** @type {WeakSet<BrowserWindow>} windows our stylesheet is loaded into */
const styled = new WeakSet();

export class HintOverlay {
  /** @param {BrowserWindow} win  a browser window */
  constructor(win) {
    this.win = win;
    /** @type {HTMLElement | null} */
    this.layer = null;
    /** @type {Map<string, HTMLElement>} label → its element, of the hints shown */
    this.labels = new Map();
    /** @type {Map<HintTarget, HTMLElement>} target → its element, of every one drawn */
    this.byTarget = new Map();
    /** @type {HTMLElement | null} the element-focus outline's layer */
    this.ring = null;
    /** @type {HTMLElement | null} the scroll area outline's layer, while it shows */
    this.area = null;
    /** @type {number} */
    this.areaTimer = 0;
  }

  #style() {
    if (styled.has(this.win)) return;
    this.win.windowUtils.loadSheetUsingURIString(STYLESHEET, this.win.windowUtils.AUTHOR_SHEET);
    styled.add(this.win);
  }

  /**
   * Outlines a text block: a ring just outside its border box, in chrome over the page. Called
   * again as the block moves (a scroll, `j`), it moves the same ring; a null box (the block is
   * scrolled out of its frame) hides it until the next.
   * @param {MozBrowser} browser
   * @param {{ x: number, y: number, width: number, height: number } | null} box  in the top
   *   frame's CSS pixels
   */
  outline(browser, box) {
    // The selected tab's <browser>, so in the document: a tab switch ends the session first.
    const parent = /** @type {ParentNode} */ (
      browser.closest(".browserStack") ?? browser.parentNode
    );
    if (this.ring?.parentNode !== parent) this.clearOutline();
    this.#style();
    const doc = this.win.document;
    if (!this.ring) {
      const layer = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, "div"));
      layer.id = ELEMENT_OUTLINE_ID;
      // The status bar says what is focused (m7-a11y); the ring is a picture of where.
      layer.setAttribute("aria-hidden", "true");
      const ring = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, "div"));
      ring.className = "vimma-element-ring";
      layer.append(ring);
      parent.append(layer);
      this.ring = layer;
    }
    const ring = /** @type {HTMLElement} */ (this.ring.firstElementChild);
    ring.hidden = !box;
    if (!box) return;
    const zoom = Number(browser.fullZoom) || 1;
    // 2 px outside the border box, which is the ring's own width.
    ring.style.left = `${Math.round(box.x * zoom) - 2}px`;
    ring.style.top = `${Math.round(box.y * zoom) - 2}px`;
    ring.style.width = `${Math.round(box.width * zoom) + 4}px`;
    ring.style.height = `${Math.round(box.height * zoom) + 4}px`;
  }

  /**
   * Outlines the scroll area `gs` chose for `ms`, then removes the outline; a later call
   * replaces it.
   * @param {MozBrowser} browser
   * @param {{ x: number, y: number, width: number, height: number }} box  in the top frame's
   *   CSS pixels
   * @param {number} ms
   */
  flashArea(browser, box, ms) {
    this.clearArea();
    const parent = /** @type {ParentNode} */ (
      browser.closest(".browserStack") ?? browser.parentNode
    );
    this.#style();
    const doc = this.win.document;
    const layer = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, "div"));
    layer.id = SCROLL_AREA_OUTLINE_ID;
    // The status bar says an area is chosen; the outline is a picture of which.
    layer.setAttribute("aria-hidden", "true");
    const ring = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, "div"));
    ring.className = "vimma-scroll-area-ring";
    const zoom = Number(browser.fullZoom) || 1;
    // Just inside the area, so an area that fills the page keeps its whole outline in view.
    ring.style.left = `${Math.round(box.x * zoom)}px`;
    ring.style.top = `${Math.round(box.y * zoom)}px`;
    ring.style.width = `${Math.round(box.width * zoom)}px`;
    ring.style.height = `${Math.round(box.height * zoom)}px`;
    layer.append(ring);
    parent.append(layer);
    this.area = layer;
    this.areaTimer = this.win.setTimeout(() => this.clearArea(), ms);
  }

  /** Removes the scroll area outline. */
  clearArea() {
    if (this.areaTimer) this.win.clearTimeout(this.areaTimer);
    this.areaTimer = 0;
    this.area?.remove();
    this.area = null;
  }

  /** Removes the element-focus outline. */
  clearOutline() {
    this.ring?.remove();
    this.ring = null;
  }

  /**
   * Draws a label at the top left of each target.
   * @param {MozBrowser} browser  the <browser> the targets belong to
   * @param {readonly Hint<HintTarget>[]} hints
   * @param {"lower" | "upper"} [labelCase]  the case the labels are drawn in (core hintLabelCase)
   */
  show(browser, hints, labelCase = "upper") {
    this.#draw(
      browser,
      hints.map((h) => h.target),
      labelCase,
    );
    this.relabel(hints);
  }

  /**
   * Text filtering (docs/specs/hint-text-filter.md): a box on every target of the session, so
   * that a filter can show any of them again, with numbers on those `hints` holds.
   * @param {MozBrowser} browser
   * @param {readonly HintTarget[]} all  every target, in reading order
   * @param {readonly Hint<HintTarget>[]} hints  the targets the filter leaves, numbered
   */
  showText(browser, all, hints) {
    this.#draw(browser, all, "upper");
    this.relabel(hints);
  }

  /**
   * Shows `hints` with their labels and hides every other box: after a filter key the targets
   * left are numbered again (decision 8). The boxes stay where they were drawn.
   * @param {readonly Hint<HintTarget>[]} hints  targets drawn by `show` or `showText`
   */
  relabel(hints) {
    for (const el of this.byTarget.values()) el.hidden = true;
    this.labels.clear();
    for (const { label, target } of hints) {
      const el = this.byTarget.get(target);
      if (!el) continue;
      el.dataset.label = label;
      el.textContent = label; // the typed part gets its own span only once there is one
      el.hidden = false;
      this.labels.set(label, el);
    }
  }

  /**
   * @param {MozBrowser} browser
   * @param {readonly HintTarget[]} targets
   * @param {"lower" | "upper"} labelCase
   */
  #draw(browser, targets, labelCase) {
    this.hide();
    const doc = this.win.document;
    this.#style();
    const layer = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, "div"));
    layer.id = HINT_OVERLAY_ID;
    layer.dataset.case = labelCase;
    // Labels drawn over a page are a picture of where to type, thousands of them: out of the
    // accessible tree. The status bar says "hint mode" (m7-a11y).
    layer.setAttribute("aria-hidden", "true");
    // Content CSS pixels to chrome CSS pixels: the page's full zoom, from the parent, not
    // from content.
    const zoom = Number(browser.fullZoom) || 1;
    const fragment = doc.createDocumentFragment();
    for (const target of targets) {
      const el = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, "span"));
      el.className = "vimma-hint";
      el.style.left = `${Math.round(target.rect.x * zoom)}px`;
      el.style.top = `${Math.round(target.rect.y * zoom)}px`;
      el.hidden = true;
      fragment.append(el);
      this.byTarget.set(target, el);
    }
    layer.append(fragment);
    // The selected tab's <browser>, so in the document: a tab switch cancels the hints first.
    /** @type {ParentNode} */ (browser.closest(".browserStack") ?? browser.parentNode).append(
      layer,
    );
    this.layer = layer;
  }

  /**
   * Hides the labels that do not start with `typed` and marks the typed part of the others.
   * @param {string} typed
   */
  filter(typed) {
    for (const [label, el] of this.labels) {
      const match = label.startsWith(typed);
      el.hidden = !match;
      if (!match) continue;
      if (typed) this.#fill(el, label, typed);
      else el.textContent = label;
    }
  }

  /** Removes the labels. */
  hide() {
    this.layer?.remove();
    this.layer = null;
    this.labels.clear();
    this.byTarget.clear();
  }

  /**
   * @param {HTMLElement} el
   * @param {string} label
   * @param {string} typed
   */
  #fill(el, label, typed) {
    const doc = this.win.document;
    const done = doc.createElementNS(HTML_NS, "span");
    done.className = "vimma-hint-typed";
    done.textContent = typed;
    el.replaceChildren(done, label.slice(typed.length));
  }
}
