/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Link-hint labels (spec: docs/specs/m1-hints.md), drawn in the chrome document over the
// page's <browser>, never in the page: the page cannot see, restyle or remove them. The layer
// is a child of the browser's .browserStack (a XUL stack, so it covers exactly the browser),
// ignores the mouse and clips to the content area. Element focus outlines the chosen text block
// in a layer of its own beside it (docs/specs/element-focus.md, decision 6), and `gs` the scroll
// area it chose for a moment (docs/specs/scroll-area.md, decision 8).

import type { Hint } from "../core/hints.mjs";
import type { HintTarget } from "../actors/VimmaActors.sys.mjs";

export const HINT_OVERLAY_ID = "vimma-hints";
export const ELEMENT_OUTLINE_ID = "vimma-element";
export const SCROLL_AREA_OUTLINE_ID = "vimma-scroll-area";
const STYLESHEET = "chrome://browser/skin/vimma/hints.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** windows our stylesheet is loaded into */
const styled: WeakSet<BrowserWindow> = new WeakSet();

export class HintOverlay {
  declare win: BrowserWindow;
  declare layer: HTMLElement | null;
  /** label → its element, of the hints shown */
  declare labels: Map<string, HTMLElement>;
  /** target → its element, of every one drawn */
  declare byTarget: Map<HintTarget, HTMLElement>;
  /** the element-focus outline's layer */
  declare ring: HTMLElement | null;
  /** the scroll area outline's layer, while it shows */
  declare area: HTMLElement | null;
  declare areaTimer: number;

  /** @param win  a browser window */
  constructor(win: BrowserWindow) {
    this.win = win;
    this.layer = null;
    this.labels = new Map();
    this.byTarget = new Map();
    this.ring = null;
    this.area = null;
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
   * @param box  in the top frame's CSS pixels
   */
  outline(
    browser: MozBrowser,
    box: { x: number; y: number; width: number; height: number } | null,
  ) {
    // The selected tab's <browser>, so in the document: a tab switch ends the session first.
    const parent = (browser.closest(".browserStack") ?? browser.parentNode) as ParentNode;
    if (this.ring?.parentNode !== parent) this.clearOutline();
    this.#style();
    const doc = this.win.document;
    if (!this.ring) {
      const layer = doc.createElementNS(HTML_NS, "div") as HTMLElement;
      layer.id = ELEMENT_OUTLINE_ID;
      // The status bar says what is focused (m7-a11y); the ring is a picture of where.
      layer.setAttribute("aria-hidden", "true");
      const ring = doc.createElementNS(HTML_NS, "div") as HTMLElement;
      ring.className = "vimma-element-ring";
      layer.append(ring);
      parent.append(layer);
      this.ring = layer;
    }
    const ring = this.ring.firstElementChild as HTMLElement;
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
   * @param box  in the top frame's CSS pixels
   */
  flashArea(
    browser: MozBrowser,
    box: { x: number; y: number; width: number; height: number },
    ms: number,
  ) {
    this.clearArea();
    const parent = (browser.closest(".browserStack") ?? browser.parentNode) as ParentNode;
    this.#style();
    const doc = this.win.document;
    const layer = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    layer.id = SCROLL_AREA_OUTLINE_ID;
    // The status bar says an area is chosen; the outline is a picture of which.
    layer.setAttribute("aria-hidden", "true");
    const ring = doc.createElementNS(HTML_NS, "div") as HTMLElement;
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
   * @param browser  the <browser> the targets belong to
   * @param labelCase  the case the labels are drawn in (core hintLabelCase)
   */
  show(
    browser: MozBrowser,
    hints: readonly Hint<HintTarget>[],
    labelCase: "lower" | "upper" = "upper",
  ) {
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
   * @param all  every target, in reading order
   * @param hints  the targets the filter leaves, numbered
   */
  showText(browser: MozBrowser, all: readonly HintTarget[], hints: readonly Hint<HintTarget>[]) {
    this.#draw(browser, all, "upper");
    this.relabel(hints);
  }

  /**
   * Shows `hints` with their labels and hides every other box: after a filter key the targets
   * left are numbered again (decision 8). The boxes stay where they were drawn.
   * @param hints  targets drawn by `show` or `showText`
   */
  relabel(hints: readonly Hint<HintTarget>[]) {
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

  #draw(browser: MozBrowser, targets: readonly HintTarget[], labelCase: "lower" | "upper") {
    this.hide();
    const doc = this.win.document;
    this.#style();
    const layer = doc.createElementNS(HTML_NS, "div") as HTMLElement;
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
      const el = doc.createElementNS(HTML_NS, "span") as HTMLElement;
      el.className = "vimma-hint";
      el.style.left = `${Math.round(target.rect.x * zoom)}px`;
      el.style.top = `${Math.round(target.rect.y * zoom)}px`;
      el.hidden = true;
      fragment.append(el);
      this.byTarget.set(target, el);
    }
    layer.append(fragment);
    // The selected tab's <browser>, so in the document: a tab switch cancels the hints first.
    ((browser.closest(".browserStack") ?? browser.parentNode) as ParentNode).append(layer);
    this.layer = layer;
  }

  /** Hides the labels that do not start with `typed` and marks the typed part of the others. */
  filter(typed: string) {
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

  #fill(el: HTMLElement, label: string, typed: string) {
    const doc = this.win.document;
    const done = doc.createElementNS(HTML_NS, "span");
    done.className = "vimma-hint-typed";
    done.textContent = typed;
    el.replaceChildren(done, label.slice(typed.length));
  }
}
