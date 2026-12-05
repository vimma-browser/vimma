/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The hints actor of an extension's frame embedded in a web page (docs/specs/keyboard-logins.md,
// behaviour 10 and decisions 9 and 17; docs/security/13-page-modes.md, K18). Such a frame is
// often a password manager's menu, which lists the user's account names, so this actor is kept
// far smaller than VimmaChild, which never attaches to an extension's document (K7): it answers
// two queries of the parent's, sends nothing unasked and listens to no event. `Collect` replies
// with each target's rectangle and kind and an index, and nothing else: no text, link address or
// field value ever leaves the frame, and the parent checks the reply's shape
// (core frame-hints.mjs, parseFrameHintsReply). `Press` presses one target of the last
// collection, as the user's own hint does in a page (VimmaChild's Vimma:ActivateHint). A box
// found only by its listeners, half or more of it covered by the targets inside, gets no label
// of its own (containers). A
// top-level extension page (an options page in a tab, a popup) is no frame in a page, and gets
// null.

import { FRAME_HINTS_MAX_TARGETS } from "../core/frame-hints.mjs";
import { collectTargets, viewportSize } from "./hint-collect.mjs";
import { asUserGesture } from "./user-gesture.mjs";

/** @import { FrameHintTarget } from "../core/frame-hints.mjs" */

/** @param {unknown} n */
const isIndex = (n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;

/** @typedef {{ gen: number, els: WeakRef<Element>[], kinds: FrameHintTarget["kind"][] }} Collected */

/**
 * No collection yet, or its targets used: a press then does nothing.
 * @type {Collected}
 */
const NONE = Object.freeze({ gen: -1, els: [], kinds: [] });

/** What a page names as a control or a place to click, rather than finding it by its listeners. */
const NAMED = "a, button, input, select, textarea, summary, label, [role], [tabindex]";

/**
 * The targets that are a framework's root rather than an entry: a box found only by its
 * listeners whose box the targets inside it cover at least half of. A menu built with a
 * framework that listens once at its root (React's root element, in Proton Pass's dropdown.html)
 * has that root as a target with the box of its entries, and the root's label would press the
 * root, which none of the entries' handlers answers (docs/specs/keyboard-logins.md, Research, "A
 * manager's list in a frame"); a press on an entry reaches the root's listener as the click
 * bubbles. A row that listens itself and holds a small button keeps its label, since the button
 * covers little of it and may do something else. One walk up from each target, so the cost is
 * the targets times the depth.
 * @param {{ el: Element, rect: { width: number, height: number } }[]} found
 * @returns {Set<Element>}
 */
function containers(found) {
  /** @type {Map<Element, number>} the area of the targets inside each element */
  const inside = new Map();
  for (const t of found) {
    const area = t.rect.width * t.rect.height;
    for (let p = t.el.parentElement; p; p = p.parentElement) {
      inside.set(p, (inside.get(p) ?? 0) + area);
    }
  }
  /** @type {Set<Element>} */
  const out = new Set();
  for (const t of found) {
    const covered = inside.get(t.el);
    if (covered === undefined || t.el.matches(NAMED)) continue;
    if (covered >= (t.rect.width * t.rect.height) / 2) out.add(t.el);
  }
  return out;
}

export class VimmaFrameHintsChild extends JSWindowActorChild {
  /**
   * The last collection's elements and kinds, by the index each was sent with.
   * @type {Collected}
   */
  #hints = NONE;

  /**
   * @param {{ name: string, data: unknown }} msg
   * @returns {unknown}
   */
  receiveMessage(msg) {
    // Nothing in a top-level document. The parent asks only a frame that its principal and its
    // top's name as an extension's in a web page (isEmbeddedExtensionFrame; K18).
    if (!this.browsingContext?.parent) return null;
    switch (msg.name) {
      case "VimmaFrameHints:Collect":
        return this.#collect(/** @type {{ gen?: unknown } | undefined} */ (msg.data));
      case "VimmaFrameHints:Press":
        return this.#press(/** @type {{ gen?: unknown, id?: unknown } | undefined} */ (msg.data));
      default:
        return null;
    }
  }

  /**
   * The targets on screen in this frame, as `f` finds them in a page, each as a plain rectangle
   * in this frame's CSS pixels and a kind. A rect is built of four numbers here, never a DOMRect,
   * whose sides do not survive the structured clone as own keys (parseFrameHintsReply).
   * @param {{ gen?: unknown } | undefined} data
   * @returns {{ targets: FrameHintTarget[], ms: number } | null}
   */
  #collect(data) {
    const gen = data?.gen;
    const win = this.contentWindow;
    if (!isIndex(gen) || !win) return null;
    const t0 = ChromeUtils.now();
    const { vw, vh } = viewportSize(win);
    /** @type {FrameHintTarget[]} */
    const targets = [];
    /** @type {WeakRef<Element>[]} */
    const els = [];
    /** @type {FrameHintTarget["kind"][]} */
    const kinds = [];
    const found = collectTargets(win, { linksOnly: false }).targets;
    const roots = containers(found);
    for (const t of found) {
      if (targets.length >= FRAME_HINTS_MAX_TARGETS) break;
      if (roots.has(t.el)) continue;
      const x = Math.max(0, t.rect.x);
      const y = Math.max(0, t.rect.y);
      const width = Math.min(vw, t.rect.x + t.rect.width) - x;
      const height = Math.min(vh, t.rect.y + t.rect.height) - y;
      if (!(width >= 1 && height >= 1)) continue;
      const kind = t.kind === "input" ? "input" : "click";
      targets.push({ id: els.length, rect: { x, y, width, height }, kind });
      els.push(new WeakRef(t.el));
      kinds.push(kind);
    }
    this.#hints = { gen: /** @type {number} */ (gen), els, kinds };
    return { targets, ms: ChromeUtils.now() - t0 };
  }

  /**
   * Presses target `id` of collection `gen`: a select opens its list, a text field takes focus,
   * anything else gets the pointer's events and a click, as the user's gesture (user-gesture.mjs),
   * for the label the user typed in chrome. Once, like a page's hint.
   * @param {{ gen?: unknown, id?: unknown } | undefined} data
   * @returns {boolean}
   */
  #press(data) {
    const { gen, id } = data ?? {};
    if (!isIndex(gen) || !isIndex(id) || gen !== this.#hints.gen) return false;
    const el = this.#hints.els[/** @type {number} */ (id)]?.deref();
    const kind = this.#hints.kinds[/** @type {number} */ (id)];
    this.#hints = NONE;
    const win = this.contentWindow;
    if (!win || !el?.isConnected || el.ownerDocument !== this.document) return false;
    const html = /** @type {HTMLElement} */ (el);
    if (el.localName === "select") {
      html.focus();
      const select = /** @type {HTMLSelectElement} */ (el);
      if (select.disabled || select.matches(":disabled")) return true;
      try {
        asUserGesture(win, () => select.showPicker());
      } catch {
        // A hidden select, or one the menu removed on focus: it keeps focus.
      }
      return true;
    }
    if (kind === "input") {
      html.focus();
      return true;
    }
    const r = el.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
      button: 0,
    };
    return asUserGesture(win, () => {
      for (const type of ["mouseover", "mousedown", "mouseup"]) {
        el.dispatchEvent(
          new win.MouseEvent(type, { ...init, buttons: type === "mousedown" ? 1 : 0 }),
        );
      }
      if (!el.isConnected) return false;
      // SVG elements have no click(): dispatch the click event for them.
      if (typeof html.click === "function") html.click();
      else el.dispatchEvent(new win.MouseEvent("click", init));
      if (el.closest(":any-link")) this.#leaveLink();
      return true;
    });
  }

  /**
   * Clears the link preview the press's trusted mouseover and mousedown put in the window's
   * status (Element::GetEventTargetParentForLinks), as VimmaChild does after a hint on a link: no
   * pointer is there to move off it.
   */
  #leaveLink() {
    try {
      this.docShell?.treeOwner
        ?.QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIWebBrowserChrome)
        .setLinkStatus("");
    } catch {
      // A frame being torn down has no tree owner left; nothing shows its link then.
    }
  }
}
