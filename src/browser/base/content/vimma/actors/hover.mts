/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Hovering an element in one document (docs/specs/hover.md decisions 2, 5, 6, 12 and 13). Runs in
// the content process, in VimmaChild. `:hover` follows the real pointer only: an event a script
// or this actor dispatches does not set it (EventStateManager::NotifyMouseOver is reached only
// from a widget mouse move), so the hover is a `:hover` pseudo-class lock
// (InspectorUtils.addPseudoClassLock, chrome-only, the DevTools "force element state") on the
// element and on each element a real pointer there would hover with it, with the pointer and
// mouse events a pointer entering it sends. A lock is one bit per state, not a count
// (Element::LockStyleStates, dom/base/Element.cpp), so only the elements this module locked are
// unlocked, and an element already locked (by DevTools) is left alone.
//
// Who dispatches the events decides their trust (decision 3): VimmaChild passes the dispatch
// function, and this module has no trust option of its own.

type Dispatch = (target: Element, event: Event) => void;

const HOVER = ":hover";
/** The system group sees the real mouse even when the page stops it (chrome-only option). */
const SYSTEM_CAPTURE = {
  capture: true,
  mozSystemGroup: true,
} as AddEventListenerOptions;

/**
 * The elements a real pointer over `el` hovers with it, innermost first: the element and its
 * flattened-tree ancestors, through slots and shadow hosts (EventStateManager::
 * UpdateAncestorState walks GetFlattenedTreeParent), with the control of each `<label>` among
 * them, which a real pointer hovers too (GetLabelTarget) and a lock on the label does not.
 * `path` is the walk itself, for the enter and leave events; `extra` the labels' controls.
 */
export function hoverChain(el: Element): { path: Element[]; extra: Element[] } {
  const path: Element[] = [];
  const extra: Element[] = [];
  for (let n = el as Node | null; n; n = n.flattenedTreeParentNode) {
    if (n.nodeType !== 1) break;
    const e = n as Element;
    path.push(e);
    if (e.localName === "label") {
      const control = (e as HTMLLabelElement).control;
      if (control && !path.includes(control)) extra.push(control);
    }
  }
  return { path, extra };
}

/**
 * The point a pointer resting on `el` would be at: the centre of its first box that has a size,
 * as a press takes it (VimmaChild #press uses the border box).
 */
function centreOf(el: Element) {
  for (const r of el.getClientRects()) {
    if (r.width >= 1 && r.height >= 1) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/**
 * What the status bar says of a hovered element (decision 8): its accessible name, else its text,
 * else its title. Raw: the parent cleans and cuts it (core hoverStatusText).
 */
function hoverText(el: Element): string {
  const html = el as HTMLElement;
  const label = el.getAttribute("aria-label")?.trim();
  if (label) return label.slice(0, 4096);
  const text = (typeof html.innerText === "string" ? html.innerText : el.textContent) ?? "";
  if (text.trim()) return text.slice(0, 4096);
  return (el.getAttribute("title") ?? el.getAttribute("alt") ?? el.localName).slice(0, 4096);
}

/**
 * Locks `:hover` on each element that has no lock yet; returns those it locked.
 */
function lockAll(elements: Iterable<Element>): Element[] {
  const locked: Element[] = [];
  for (const e of elements) {
    if (InspectorUtils.hasPseudoClassLock(e, HOVER)) continue;
    InspectorUtils.addPseudoClassLock(e, HOVER);
    locked.push(e);
  }
  return locked;
}

function unlockAll(refs: Iterable<WeakRef<Element>>): void {
  for (const ref of refs) {
    const e = ref.deref();
    if (!e) continue;
    try {
      InspectorUtils.removePseudoClassLock(e, HOVER);
    } catch {
      // A dead wrapper: its document is gone, and its lock with it.
    }
  }
}

interface Held {
  el: WeakRef<Element>;
  /** The enter path, innermost first, as locked or not. */
  path: WeakRef<Element>[];
  /** The elements this hover locked. */
  locked: WeakRef<Element>[];
  dispatch: Dispatch;
  /** Told when the hover ends by itself (decisions 5 and 13). */
  onEnd: () => void;
  observers: MutationObserver[];
  slots: { slot: Element; fn: () => void }[];
  move: ((e: Event) => void) | null;
}

/** One document's hover, and the `<iframe>` chain it locks for a hovered subframe (decision 12). */
export class DocumentHover {
  #held: Held | null = null;
  #embedder: { frame: WeakRef<Element>; locked: WeakRef<Element>[] } | null = null;
  /** The actor is dispatching hover events: its own trusted mousemove is no user's move. */
  #dispatching = false;
  /** The last trusted mousemove's screen point not dispatched here (decision 5). */
  #lastMove: { x: number; y: number } | null = null;

  /** Whether an element of this document is hovered. */
  get held(): boolean {
    return !!this.#held;
  }

  /**
   * Hovers `el`: a new hover, a move from the element held (the two share their common
   * ancestors, as a real move does), or the same element again (one pointermove and one
   * mousemove, as a mouse moved within it).
   */
  hover(
    el: Element,
    { dispatch, onEnd }: { dispatch: Dispatch; onEnd: () => void },
  ): { hovered: true; text: string } {
    const win = el.ownerDocument.defaultView as Window;
    // Read before the events: a menu they open is not the element's own text.
    const text = hoverText(el);
    const prev = this.#held;
    const prevEl = prev?.el.deref() ?? null;
    if (prev && prevEl === el) {
      // The same element: no enter or leave, and no lock changes (hover.md decision 9).
      prev.dispatch = dispatch;
      prev.onEnd = onEnd;
      const at = centreOf(el);
      this.#send(dispatch, [[el, this.#event(win, "pointermove", at, null)]]);
      this.#send(dispatch, [[el, this.#event(win, "mousemove", at, null)]]);
      return { hovered: true, text };
    }
    const { path, extra } = hoverChain(el);
    const pathSet = new Set(path);
    const oldPath: Element[] = [];
    if (prev) {
      for (const ref of prev.path) {
        const e = ref.deref();
        if (e) oldPath.push(e);
      }
      this.#stopWatching(prev);
      this.#held = null;
      // Unlock what the old hover locked and the new one does not keep.
      const kept = new Set([...path, ...extra]);
      unlockAll(prev.locked.filter((r) => !kept.has(r.deref() as Element)));
      const stillLocked = prev.locked
        .map((r) => r.deref())
        .filter((e) => e && kept.has(e))
        .map((e) => new WeakRef(e as Element));
      // Leave events for what stops being hovered (decision 6), before the enter events.
      const leaving = oldPath.filter((e) => !pathSet.has(e) && e.isConnected);
      if (prevEl?.isConnected) this.#leave(prev.dispatch, win, prevEl, leaving, el);
      const locked = [...stillLocked, ...lockAll([...path, ...extra]).map((e) => new WeakRef(e))];
      this.#begin(el, path, locked, dispatch, onEnd);
      this.#enter(
        dispatch,
        win,
        el,
        path.filter((e) => !oldPath.includes(e)),
        prevEl,
      );
    } else {
      const locked = lockAll([...path, ...extra]).map((e) => new WeakRef(e));
      this.#begin(el, path, locked, dispatch, onEnd);
      this.#enter(dispatch, win, el, path, null);
    }
    return { hovered: true, text };
  }

  /**
   * Ends the hover: unlocks this hover's own locks and, with `events`, sends the leave events
   * on the elements still in the document (decision 6). No events on a `pagehide`, since the page
   * is going away (decision 5).
   */
  release({ events = true }: { events?: boolean } = {}): boolean {
    const held = this.#held;
    if (!held) return false;
    this.#held = null;
    this.#stopWatching(held);
    unlockAll(held.locked);
    const el = held.el.deref();
    if (events && el?.isConnected) {
      const path = held.path.map((r) => r.deref()).filter(Boolean) as Element[];
      this.#leave(
        held.dispatch,
        el.ownerDocument.defaultView as Window,
        el,
        path.filter((e) => e.isConnected),
        null,
      );
    }
    return true;
  }

  /**
   * Locks the chain of the `<iframe>` element of a hovered subframe (decision 12): locks only, no
   * events. Replaces any embedder lock this document held.
   */
  lockEmbedder(frame: Element): void {
    this.releaseEmbedder();
    const { path, extra } = hoverChain(frame);
    this.#embedder = {
      frame: new WeakRef(frame),
      locked: lockAll([...path, ...extra]).map((e) => new WeakRef(e)),
    };
  }

  releaseEmbedder(): boolean {
    const held = this.#embedder;
    this.#embedder = null;
    if (held) unlockAll(held.locked);
    return !!held;
  }

  /** The document is going away, also into the back-forward cache (decision 5). */
  pageHidden(): boolean {
    const had = this.release({ events: false });
    this.releaseEmbedder();
    return had;
  }

  #begin(
    el: Element,
    path: Element[],
    locked: WeakRef<Element>[],
    dispatch: Dispatch,
    onEnd: () => void,
  ): void {
    const held: Held = {
      el: new WeakRef(el),
      path: path.map((e) => new WeakRef(e)),
      locked,
      dispatch,
      onEnd,
      observers: [],
      slots: [],
      move: null,
    };
    this.#held = held;
    this.#watch(held, el, path);
  }

  /**
   * Watches for the element leaving its place (decision 13): mutations in its document and in
   * each shadow tree on its chain, and slot reassignments on it; and for the real mouse moving
   * (decision 5).
   */
  #watch(held: Held, el: Element, path: Element[]): void {
    const doc = el.ownerDocument;
    const win = el.ownerDocument.defaultView as Window;
    const check = () => {
      if (this.#held !== held) return;
      if (this.#inPlace(held, el, doc)) return;
      this.release();
      held.onEnd();
    };
    const roots: Node[] = [doc];
    for (const e of path) {
      const root = e.openOrClosedShadowRoot;
      if (root) roots.push(root);
      if (e.localName === "slot") {
        e.addEventListener("slotchange", check);
        held.slots.push({ slot: e, fn: check });
      }
    }
    for (const root of roots) {
      const observer = new win.MutationObserver(check);
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["slot"],
      });
      held.observers.push(observer);
    }
    this.#lastMove = null;
    held.move = (e) => {
      if (this.#held !== held || this.#dispatching || !e.isTrusted) return;
      const m = e as MouseEvent;
      const at = { x: m.screenX, y: m.screenY };
      const last = this.#lastMove;
      this.#lastMove = at;
      // Firefox's own moves after a scroll or a reflow send no DOM mousemove (hover.md
      // Research), so any trusted one is a real pointer; one at the point already seen is not a
      // move.
      if (last && last.x === at.x && last.y === at.y) return;
      this.release();
      held.onEnd();
    };
    win.addEventListener("mousemove", held.move, SYSTEM_CAPTURE);
  }

  #inPlace(held: Held, el: Element, doc: Document): boolean {
    if (!el.isConnected || el.ownerDocument !== doc) return false;
    const { path } = hoverChain(el);
    if (path.length !== held.path.length) return false;
    return path.every((e, i) => held.path[i]?.deref() === e);
  }

  #stopWatching(held: Held): void {
    for (const o of held.observers) o.disconnect();
    held.observers = [];
    for (const { slot, fn } of held.slots) slot.removeEventListener("slotchange", fn);
    held.slots = [];
    if (held.move) {
      const el = held.el.deref();
      const win = el?.ownerDocument?.defaultView;
      try {
        if (win) win.removeEventListener("mousemove", held.move, SYSTEM_CAPTURE);
      } catch {
        // The window is gone, with its listeners.
      }
      held.move = null;
    }
  }

  /**
   * An event as a mouse pointer gives it (decision 2): the page's own constructor, at the
   * element's centre, with no buttons; pointer events of type mouse, primary, pointer 1, which
   * menu libraries look for.
   */
  #event(
    win: Window,
    type: string,
    at: { x: number; y: number },
    related: Element | null,
  ): MouseEvent {
    const bubbles = !type.endsWith("enter") && !type.endsWith("leave");
    const init = {
      bubbles,
      cancelable: bubbles,
      composed: true,
      view: win,
      clientX: at.x,
      clientY: at.y,
      button: 0,
      buttons: 0,
      relatedTarget: related,
    };
    if (type.startsWith("pointer")) {
      return new win.PointerEvent(type, {
        ...init,
        pointerType: "mouse",
        pointerId: 1,
        isPrimary: true,
      });
    }
    return new win.MouseEvent(type, init);
  }

  #send(dispatch: Dispatch, list: [Element, Event][]): void {
    this.#dispatching = true;
    try {
      for (const [target, event] of list) dispatch(target, event);
    } finally {
      this.#dispatching = false;
    }
  }

  /**
   * The events of a pointer entering `el` (decision 2, experiments F and X3): pointerover,
   * pointerenter from the outermost newly hovered element down, pointermove, then the same
   * for the mouse events.
   * @param entering  innermost first
   */
  #enter(
    dispatch: Dispatch,
    win: Window,
    el: Element,
    entering: Element[],
    related: Element | null,
  ): void {
    const at = centreOf(el);
    const outerFirst = [...entering].reverse();
    const list: [Element, Event][] = [];
    for (const [over, enter, move] of [
      ["pointerover", "pointerenter", "pointermove"],
      ["mouseover", "mouseenter", "mousemove"],
    ]) {
      list.push([el, this.#event(win, over as string, at, related)]);
      for (const e of outerFirst) {
        list.push([e, this.#event(win, enter as string, at, related)]);
      }
      list.push([el, this.#event(win, move as string, at, null)]);
    }
    this.#send(dispatch, list);
  }

  /**
   * The events of a pointer leaving `el` (decision 6): pointerout, pointerleave innermost first,
   * then mouseout and mouseleave.
   * @param leaving  innermost first
   */
  #leave(
    dispatch: Dispatch,
    win: Window,
    el: Element,
    leaving: Element[],
    related: Element | null,
  ): void {
    const at = centreOf(el);
    const list: [Element, Event][] = [];
    for (const [out, leave] of [
      ["pointerout", "pointerleave"],
      ["mouseout", "mouseleave"],
    ]) {
      list.push([el, this.#event(win, out as string, at, related)]);
      for (const e of leaving) {
        list.push([e, this.#event(win, leave as string, at, related)]);
      }
    }
    this.#send(dispatch, list);
  }
}
