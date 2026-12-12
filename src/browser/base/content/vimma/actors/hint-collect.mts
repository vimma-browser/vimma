/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Link-hint target collection in one frame (spec: docs/specs/m1-hints.md). Runs in the content
// process, in VimmaChild. Finds what a user could click in the viewport, or the text blocks on it
// for element focus (docs/specs/element-focus.md), skips what is hidden or covered, and reports
// subframes so the parent can ask their own child.

import {
  HINT_REPLY_MAX_FRAMES,
  HINT_REPLY_MAX_HREF,
  HINT_REPLY_MAX_TARGETS,
  HINT_FILTER_MAX_TEXT,
  HINT_REPLY_MAX_TEXT,
  innermostHover,
} from "../core/hints.mjs";
import { needsBlockText, pickBlocks } from "../core/blocks.mjs";

/** @import { BlockDescriptor, BlockKind } from "../core/blocks.mjs" */
/** @import { HoverKind } from "../core/hints.mjs" */

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** @typedef {"link" | "input" | "click" | "block" | "hover"} TargetKind */
/**
 * @typedef {object} Found
 * @property {Element} el
 * @property {Rect} rect      viewport-clipped, in this frame's CSS pixels
 * @property {TargetKind} kind
 * @property {string} [href]  links only
 * @property {BlockKind} [blockKind]  blocks only
 * @property {Rect} [box]  blocks only: the border box, viewport-clipped, for the outline
 * @property {HoverKind} [hoverKind]  hover targets only: what made the element one
 * @property {true} [hoverOnly]  an agent's list asked with the kind hover: an element only
 *   hovering does something with (docs/specs/hover.md decision 10), listed as kind hover
 */
/** @typedef {{ bc: BrowsingContext, el: Element, rect: Rect }} FoundFrame */

/** At most this many targets and subframes per frame (the parent's caps); the rest are dropped. */
const MAX_TARGETS = HINT_REPLY_MAX_TARGETS;
const MAX_FRAMES = HINT_REPLY_MAX_FRAMES;

/**
 * The walk for elements an area hit test leaves out under a `clip-path` (onScreenElements)
 * reads at most this many boxes, so that a page cannot make a collection slow: a page with more
 * loses the rest of its clipped controls' labels, not its time.
 */
const CLIP_WALK_MAX_READS = 10000;

/**
 * Hintable by what they are: the HTML and ARIA vocabulary Vimium (`LocalHints.isClickable`) and
 * Tridactyl (`DOM.HINTTAGS_selectors`) both use. `[contenteditable]` is filtered to roots below.
 */
const STRONG = [
  "a[href]",
  "button",
  "input:not([type=hidden])",
  "select",
  "textarea",
  "summary",
  "[contenteditable]:not([contenteditable=false])",
].join(",");

/**
 * Hintable by a hint of behaviour the markup declares; dropped inside another target, so a
 * link's span is not.
 */
const DECLARED = [
  "label",
  "[onclick]",
  "[onmousedown]",
  ...[
    "button",
    "link",
    "checkbox",
    "radio",
    "switch",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "treeitem",
    "combobox",
    "textbox",
    "searchbox",
  ].map((r) => `[role=${r}]`),
].join(",");

/**
 * Hintable only by inference: focusable, or a listener (below). Such an element that holds an
 * entry of a list (ENTRIES) is the list's wrapper (a menu's items with a React onClick, a
 * focusable listbox), not a control: it gets no label. Holding any other control does not make
 * it yield, so a row that opens on click and holds a checkbox keeps its label, and so does the
 * checkbox (no inferred target hides a declared one, below).
 */
const FOCUSABLE = "[tabindex]:not([tabindex^='-'])";

/** The entries of menus, lists, trees and tab lists. */
const ENTRIES = ["menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem", "tab"]
  .map((r) => `[role=${r}]`)
  .join(",");

const LINKS = "a[href]";

/** Listener types that make an element clickable (Tridactyl watches addEventListener for these). */
const LISTENER_TYPES = ["click", "mousedown"];

/**
 * Listener types on an ancestor that make a pointer-cursor element a target (delegatedTargets):
 * those a label's press sends (VimmaChild #press), so that following the label reaches them.
 */
const DELEGATED_TYPES = ["click", "mousedown"];

/** Rows with a roving tabindex: one has `0`, the others `-1`, and a key or click moves it. */
const ROVING_ROWS = "[role=row][tabindex]";

/**
 * Listener types that say hovering an element does something (docs/specs/hover.md decision 4),
 * read as LISTENER_TYPES are; with the attributes that declare it.
 */
const HOVER_LISTENER_TYPES = [
  "mouseover",
  "mouseenter",
  "pointerover",
  "pointerenter",
  "pointermove",
  "mousemove",
];
// A label too, which `f` drops beside its control: a real pointer over it hovers the control.
const HOVER_DECLARED = "[title], [aria-haspopup]:not([aria-haspopup=false]), label";

/** Elements a listener never makes a target: delegation roots (React, jQuery `on`). */
const NEVER = new Set(["html", "body", "head", "script", "style", "iframe", "frame"]);

/** Inputs that take text: a hint focuses them (insert) instead of clicking. */
const TEXTLESS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * @param {Element} el
 * @returns {TargetKind}
 */
function kindOf(el) {
  const name = el.localName;
  if (name === "a") return "link";
  if (name === "textarea" || name === "select") return "input";
  if (name === "input")
    return TEXTLESS.has(/** @type {HTMLInputElement} */ (el).type) ? "click" : "input";
  if (/** @type {HTMLElement} */ (el).isContentEditable) return "input";
  return "click";
}

/**
 * The first box of `el` that shows in the viewport, clipped to it; for an inline link that
 * wraps, the first line on screen. An anchor with no box of its own (a floated image inside)
 * uses its first child's.
 * @param {Element} el
 * @param {number} vw
 * @param {number} vh
 * @returns {Rect | null}
 */
function visibleRect(el, vw, vh) {
  for (const source of [el, el.firstElementChild]) {
    if (!source) continue;
    for (const r of source.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const x = Math.max(r.left, 0);
      const y = Math.max(r.top, 0);
      const right = Math.min(r.right, vw);
      const bottom = Math.min(r.bottom, vh);
      if (right - x >= 1 && bottom - y >= 1) return { x, y, width: right - x, height: bottom - y };
    }
  }
  return null;
}

/**
 * @param {Element} el
 * @param {Set<Element>} candidates
 */
function insideCandidate(el, candidates) {
  for (let p = parentOf(el); p; p = parentOf(p)) if (candidates.has(p)) return true;
  return false;
}

/**
 * The parent element of a node, stepping out of a shadow root to its host.
 * @param {Node} node
 * @returns {Element | null}
 */
export function parentOf(node) {
  const p = node.parentNode;
  if (!p) return null;
  if (p.nodeType === 1) return /** @type {Element} */ (p);
  return /** @type {ShadowRoot} */ (p).host ?? null;
}

/**
 * Every element with a box in the viewport that takes pointer events: one hit test over the
 * whole viewport (`nodesFromRect`, as `elementsFromPoint` but for an area). For event delivery
 * every painted frame gets an item of its own, so the element of each box is in the list
 * itself, and the list does not retarget, so elements in open and closed shadow trees are too.
 * Off-screen, `visibility: hidden`, `display: none` and scrolled-away elements are never
 * visited; the costlier checks below run only on what is on screen.
 * @param {Window} win
 * @param {number} vw
 * @param {number} vh
 * @returns {Set<Element>}
 */
function onScreenElements(win, vw, vh) {
  /** @type {Set<Element>} */
  const out = new Set();
  const hit = win.windowUtils.nodesFromRect(0, 0, 0, vw, vh, 0, false, true, false);
  for (const node of hit) if (node.nodeType === 1) out.add(/** @type {Element} */ (node));
  // An area hit test checks a `clip-path` at the area's centre alone
  // (nsDisplayEffectsBase::HitTest, layout/painting/nsDisplayList.cpp): an element clipped so,
  // and all it holds, is left out unless its clip holds the viewport's centre (#2020: rounded
  // buttons, pills and cards). So the children it left out that are on screen are walked: one
  // with a `clip-path`, and all on screen inside it, are added, and the occlusion check
  // (`unoccluded`), whose point hit tests do check the clip, decides which of them show. Others
  // are walked too, since a clipped element may sit inside one that takes no pointer events or
  // has no box (`display: contents`). The walk reads at most CLIP_WALK_MAX_READS boxes
  // (docs/specs/m1-hints.md, "Follow-up: controls under a clip-path").
  /** @type {[Element, boolean][]} element, and whether a left-out clip holds it */
  const queue = [...out].map((el) => /** @type {[Element, boolean]} */ ([el, false]));
  let reads = 0;
  walk: for (let next = queue.pop(); next; next = queue.pop()) {
    const [el, clipped] = next;
    const shadow = /** @type {{ openOrClosedShadowRoot?: ShadowRoot | null }} */ (el)
      .openOrClosedShadowRoot;
    for (const list of shadow ? [el.children, shadow.children] : [el.children]) {
      for (const child of list) {
        if (out.has(child)) continue;
        if (++reads > CLIP_WALK_MAX_READS) break walk;
        const box = boxOnScreen(win, child, vw, vh);
        if (box === undefined) continue;
        const inClip = clipped || (!!box && win.getComputedStyle(child)?.clipPath !== "none");
        // A subframe gets no occlusion check later (visibleFrames): one the walk finds must
        // take a click now, or it would be labelled in the part a clip hides.
        if (inClip && box && (!FRAMES_SET.has(child.localName) || unoccluded(child, box))) {
          out.add(child);
        }
        queue.push([child, inClip]);
      }
    }
  }
  return out;
}

/**
 * The part of `el`'s box in the viewport (from its top left corner); null for an element with
 * no box that may still hold boxes (`display: contents`), undefined for one wholly off screen
 * or not rendered.
 * @param {Window} win  `el`'s window
 * @param {Element} el
 * @param {number} vw
 * @param {number} vh
 * @returns {Rect | null | undefined}
 */
function boxOnScreen(win, el, vw, vh) {
  const b = el.getBoundingClientRect();
  if (b.width === 0 && b.height === 0 && b.x === 0 && b.y === 0) {
    return win.getComputedStyle(el)?.display === "contents" ? null : undefined;
  }
  const x = Math.max(b.left, 0);
  const y = Math.max(b.top, 0);
  const width = Math.min(b.right, vw) - x;
  const height = Math.min(b.bottom, vh) - y;
  return width >= 1 && height >= 1 ? { x, y, width, height } : undefined;
}

/**
 * Whether a click at some point of `rect` lands on `el`: the centre, then the four corners
 * one pixel in. A fixed header or a modal over it fails all five. The viewport hit test above
 * cannot tell this: it reports everything under the area, covered or not.
 * @param {Element} el
 * @param {Rect} rect
 */
function unoccluded(el, rect) {
  const root = /** @type {Document | ShadowRoot} */ (el.getRootNode());
  const { x, y, width: w, height: h } = rect;
  const points = [
    [x + w / 2, y + h / 2],
    [x + 1, y + 1],
    [x + w - 1, y + 1],
    [x + 1, y + h - 1],
    [x + w - 1, y + h - 1],
  ];
  for (const [px, py] of points) {
    const hit = root.elementFromPoint(/** @type {number} */ (px), /** @type {number} */ (py));
    if (hit && (hit === el || el.contains(hit))) return true;
  }
  return false;
}

/**
 * Visible text anywhere inside: stops at the first text node with a character, so a deep
 * nesting of blocks is not read whole for each of them.
 * @param {Element} el
 */
function hasText(el) {
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/\S/.test(/** @type {Text} */ (n).data)) return true;
  }
  return false;
}

/** A direct text child with a visible character. */
/** @param {Element} el */
function hasDirectText(el) {
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3 && /\S/.test(/** @type {Text} */ (n).data)) return true;
  }
  return false;
}

/**
 * The first line box of a block that shows in the viewport, clipped to it: where its label
 * goes, so a long paragraph partly scrolled off is labelled where the reader is looking, and
 * where its row is decided (element-focus decision 4).
 * @param {Element} el
 * @param {number} vw
 * @param {number} vh
 * @returns {Rect | null}
 */
function firstLineRect(el, vw, vh) {
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const x = Math.max(r.left, 0);
    const y = Math.max(r.top, 0);
    const right = Math.min(r.right, vw);
    const bottom = Math.min(r.bottom, vh);
    if (right - x >= 1 && bottom - y >= 1) return { x, y, width: right - x, height: bottom - y };
  }
  return null;
}

/**
 * The text blocks on screen (element-focus decision 3): the child describes each on-screen
 * element and its ancestors, core's pickBlocks decides which get a label. The cheap reads
 * (tag, role, attributes, a direct text child) come first; `display` and the text are read
 * only where they decide.
 * @param {Set<Element>} onScreen
 * @param {Window} win
 * @param {number} vw
 * @param {number} vh
 * @returns {Found[]}
 */
function collectBlocks(onScreen, win, vw, vh) {
  /** @type {BlockDescriptor[]} */
  const descs = [];
  /** @type {Element[]} */
  const elements = [];
  /** @type {Map<Element, number>} */
  const index = new Map();
  /** @param {Element} el */
  const describe = (el) => {
    const role = el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase() || undefined;
    /** @type {BlockDescriptor} */
    const d = {
      parent: -1,
      tag: el.localName,
      role,
      hidden: el.hasAttribute("hidden"),
      ariaHidden: el.getAttribute("aria-hidden") === "true",
      editable: /** @type {HTMLElement} */ (el).isContentEditable === true,
      host: el.parentNode?.nodeType === 11,
      onScreen: onScreen.has(el),
    };
    if (!d.onScreen) return d;
    d.directText = hasDirectText(el);
    if (needsBlockText(d)) d.text = d.directText || hasText(el);
    if (d.directText || role === "code") d.display = win.getComputedStyle(el)?.display;
    return d;
  };
  for (const el of onScreen) {
    if (index.has(el)) continue;
    // Ancestors first, so each descriptor's parent comes before it.
    /** @type {Element[]} */
    const chain = [];
    for (let e = /** @type {Element | null} */ (el); e && !index.has(e); e = parentOf(e)) {
      chain.push(e);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const e = /** @type {Element} */ (chain[i]);
      const d = describe(e);
      const p = parentOf(e);
      d.parent = p ? (index.get(p) ?? -1) : -1;
      index.set(e, descs.length);
      descs.push(d);
      elements.push(e);
    }
  }
  /** @type {Found[]} */
  const out = [];
  for (const { index: i, kind } of pickBlocks(descs)) {
    if (out.length >= MAX_TARGETS) break;
    const el = /** @type {Element} */ (elements[i]);
    const rect = firstLineRect(el, vw, vh);
    if (!rect || !unoccluded(el, rect)) continue;
    const b = el.getBoundingClientRect();
    const x = Math.max(b.left, 0);
    const y = Math.max(b.top, 0);
    const box = { x, y, width: Math.min(b.right, vw) - x, height: Math.min(b.bottom, vh) - y };
    if (box.width < 1 || box.height < 1) continue;
    out.push({ el, rect, kind: "block", blockKind: kind, box });
  }
  return out;
}

/**
 * The frame's viewport in its CSS pixels, without its scrollbars; 0 by 0 until the frame has
 * been given a size.
 * @param {Window} win
 */
export function viewportSize(win) {
  const doc = win.document;
  return {
    vw: doc.documentElement?.clientWidth || win.innerWidth,
    vh: doc.documentElement?.clientHeight || win.innerHeight,
  };
}

/**
 * The hint targets of one frame, in no particular order (core orders them), and its visible
 * subframes.
 * @param {Window} win  the frame's content window
 * @param {{ linksOnly: boolean, blocks?: boolean, disabled?: boolean, hover?: boolean,
 *   hoverToo?: boolean }} options
 *   `F` hints links only; `blocks` hints text blocks instead of what can be clicked (element
 *   focus); `disabled` keeps disabled controls (an agent's `vimma_elements`,
 *   docs/specs/mcp-forms.md F5); `hover` hints what can be hovered (docs/specs/hover.md);
 *   `hoverToo` adds to what can be clicked what only hovering does something with (an agent's
 *   list asked with the kind hover, hover.md decision 10)
 * @returns {{ targets: Found[], frames: FoundFrame[] }}
 */
export function collectTargets(
  win,
  { linksOnly, blocks = false, disabled = false, hover = false, hoverToo = false },
) {
  if (hover) return collectHover(win);
  if (hoverToo) return withHoverOnly(win, collectTargets(win, { linksOnly: false, disabled }));
  const { vw, vh } = viewportSize(win);
  if (blocks) {
    const onScreen = onScreenElements(win, vw, vh);
    return { targets: collectBlocks(onScreen, win, vw, vh), frames: visibleFrames(win, onScreen) };
  }
  const els = Services.els;

  /** @type {Set<Element>} */
  const strong = new Set();
  /** @type {Set<Element>} */
  const declared = new Set();
  /** @type {Set<Element>} */
  const inferred = new Set();
  /** @type {Element[]} */
  const frameEls = [];
  /** @type {Element[]} on screen and none of the above: looked at for a delegated handler */
  const rest = [];
  const strongSelector = linksOnly ? LINKS : STRONG;
  for (const el of onScreenElements(win, vw, vh)) {
    const name = el.localName;
    if (name === "iframe" || name === "frame") {
      frameEls.push(el);
    } else if (el.matches(strongSelector)) {
      strong.add(el);
    } else if (!linksOnly && !NEVER.has(name)) {
      if (el.matches(DECLARED)) {
        declared.add(el);
      } else if (
        el.matches(FOCUSABLE) ||
        LISTENER_TYPES.some((type) => els.hasListenersFor(el, type))
      ) {
        inferred.add(el);
      } else {
        rest.push(el);
      }
    }
  }
  // Rows and pills whose click handler is on an ancestor (a list's, the body's, the
  // document's): no role, tabindex or listener of their own, so they are found by their roving
  // tabindex or their pointer cursor (docs/specs/m1-hints.md, "Follow-up: delegated click
  // handlers"). Each yields its label to no ancestor that is a target only by inference: the
  // list's listener is what handles them, and its own label clicked whatever its centre held.
  const delegated = rest.length ? delegatedTargets(win, rest) : new Set();
  /** @type {Set<Element>} ancestors already made to yield: each is walked past once */
  const yielded = new Set();
  for (const el of delegated) {
    inferred.add(el);
    for (let p = parentOf(el); p && !yielded.has(p); p = parentOf(p)) {
      yielded.add(p);
      if (!delegated.has(p)) inferred.delete(p);
    }
  }
  if (inferred.size) {
    for (const el of declared) {
      if (!el.matches(ENTRIES)) continue;
      for (let p = parentOf(el); p; p = parentOf(p)) inferred.delete(p);
    }
  }

  /** @type {Set<Element>} */
  /** @type {Set<Element>} */
  const named = new Set([...strong, ...declared]);
  /** @type {Set<Element>} */
  const all = new Set([...named, ...inferred]);
  /** @type {Found[]} */
  const targets = [];
  /** @type {Set<Element>} */
  const shown = new Set();
  /** @type {Element[]} */
  const labels = [];
  for (const el of all) {
    if (targets.length >= MAX_TARGETS) break;
    // A declared target is dropped only inside a strong or declared one: a row that opens on
    // click does not hide the checkbox in it.
    if (!strong.has(el) && insideCandidate(el, declared.has(el) ? named : all)) continue;
    if (
      el.localName !== "a" &&
      /** @type {HTMLElement} */ (el).isContentEditable &&
      /** @type {HTMLElement} */ (parentOf(el))?.isContentEditable
    ) {
      continue; // only the editing host of a contenteditable region
    }
    if (!disabled && /** @type {HTMLInputElement} */ (el).disabled) continue;
    const rect = visibleRect(el, vw, vh);
    if (!rect) continue;
    if (!unoccluded(el, rect)) continue;
    /** @type {Found} */
    const found = { el, rect, kind: kindOf(el) };
    // An SVG <a> has an SVGAnimatedString href, and F cannot open a URL over the cap: no href.
    const href = /** @type {HTMLAnchorElement} */ (el).href;
    if (found.kind === "link" && typeof href === "string" && href.length <= HINT_REPLY_MAX_HREF) {
      found.href = href;
    }
    targets.push(found);
    shown.add(el);
    if (el.localName === "label") labels.push(el);
  }
  // A label next to its visible control is a second hint for the same thing; keep the control.
  const dropped = new Set(
    labels.filter((l) => {
      const control = /** @type {HTMLLabelElement} */ (l).control;
      return control && shown.has(control);
    }),
  );
  const kept = dropped.size ? targets.filter((t) => !dropped.has(t.el)) : targets;

  return { targets: kept, frames: visibleFrames(win, frameEls) };
}

/**
 * The elements among `rest` (on screen, and targets by nothing else) that a click handler on an
 * ancestor handles: a row with a roving tabindex (`role=row` with any `tabindex`), and the
 * outermost element of a run with the pointer cursor, when a click or mousedown listener is on
 * it, an ancestor, the document or the window. The cursor is read only for these,
 * and a parent's once.
 * @param {Window} win
 * @param {Element[]} rest
 * @returns {Set<Element>}
 */
function delegatedTargets(win, rest) {
  const els = Services.els;
  /** @type {Map<Element, boolean>} */
  const pointer = new Map();
  /** @param {Element} el */
  const isPointer = (el) => {
    let p = pointer.get(el);
    if (p === undefined) {
      p = win.getComputedStyle(el)?.cursor === "pointer";
      pointer.set(el, p);
    }
    return p;
  };
  /** @type {Map<EventTarget, boolean>} */
  const listens = new Map();
  /** @param {EventTarget} t */
  const listensItself = (t) => {
    let l = listens.get(t);
    if (l === undefined) {
      l = DELEGATED_TYPES.some((type) => els.hasListenersFor(t, type));
      listens.set(t, l);
    }
    return l;
  };
  const top = listensItself(win.document) || listensItself(win);
  /** @type {Map<Element, boolean>} whether a listener is on the element or an ancestor */
  const handledMemo = new Map();
  /**
   * Shared between elements, so the pass is linear in the elements on screen and their
   * ancestors however deep the page nests them.
   * @param {Element} el
   */
  const handled = (el) => {
    /** @type {Element[]} */
    const chain = [];
    let found = top;
    for (let p = /** @type {Element | null} */ (el); p; p = parentOf(p)) {
      const known = handledMemo.get(p);
      if (known !== undefined) {
        found = known;
        break;
      }
      chain.push(p);
      if (listensItself(p)) {
        found = true;
        break;
      }
    }
    // Every element walked shares the answer: a listener at or above the one where it stopped.
    for (const p of chain) handledMemo.set(p, found);
    return found;
  };
  /** @type {Set<Element>} */
  const out = new Set();
  for (const el of rest) {
    if (el.matches(ROVING_ROWS)) {
      if (handled(el)) out.add(el);
      continue;
    }
    if (!isPointer(el)) continue;
    const parent = parentOf(el);
    if (parent && isPointer(parent)) continue;
    if (handled(el)) out.add(el);
  }
  return out;
}

/**
 * What can be hovered in one frame (docs/specs/hover.md decision 4): every target `f` labels,
 * elements with a hover listener, a `title` or `aria-haspopup`, and text blocks as `F` finds
 * them, so that a row whose controls a CSS `:hover` rule reveals is reached through its text.
 * Innermost wins (core innermostHover): a block or a listener element holding another candidate
 * gets no label of its own.
 * @param {Window} win
 * @returns {{ targets: Found[], frames: FoundFrame[] }}
 */
function collectHover(win) {
  const { vw, vh } = viewportSize(win);
  const clickable = collectTargets(win, { linksOnly: false });
  const onScreen = onScreenElements(win, vw, vh);
  /** @type {Map<Element, Found & { hoverKind: HoverKind }>} */
  const found = new Map();
  for (const t of clickable.targets) {
    found.set(t.el, {
      el: t.el,
      rect: t.rect,
      kind: "hover",
      hoverKind: /** @type {HoverKind} */ (kindOf(t.el)),
    });
  }
  const els = Services.els;
  for (const el of onScreen) {
    if (found.has(el) || NEVER.has(el.localName) || FRAMES_SET.has(el.localName)) continue;
    const listens =
      el.matches(HOVER_DECLARED) || HOVER_LISTENER_TYPES.some((t) => els.hasListenersFor(el, t));
    if (!listens) continue;
    const rect = visibleRect(el, vw, vh);
    if (!rect || !unoccluded(el, rect)) continue;
    found.set(el, { el, rect, kind: "hover", hoverKind: "listener" });
  }
  for (const b of collectBlocks(onScreen, win, vw, vh)) {
    if (found.has(b.el)) continue;
    found.set(b.el, { el: b.el, rect: b.rect, kind: "hover", hoverKind: "block" });
  }
  const list = [...found.values()];
  /** @type {Map<Element, number>} */
  const index = new Map(list.map((t, i) => [t.el, i]));
  const candidates = list.map((t) => {
    let parent = -1;
    for (let p = parentOf(t.el); p && parent < 0; p = parentOf(p)) parent = index.get(p) ?? -1;
    return { kind: t.hoverKind, parent };
  });
  const keep = innermostHover(candidates);
  const targets = list.filter((_, i) => keep[i]).slice(0, MAX_TARGETS);
  return { targets, frames: clickable.frames };
}

/**
 * What can be clicked, with what only hovering does something with (a hover listener, a `title`
 * or `aria-haspopup`, a text block) after it, by the hover collection's own rules (innermost
 * wins), each marked `hoverOnly` (docs/specs/hover.md decision 10). Their kind for the overlay
 * is `click`: the agent's list says `hover` (agent-fields describeAgentElements).
 * @param {Window} win @param {{ targets: Found[], frames: FoundFrame[] }} clickable
 * @returns {{ targets: Found[], frames: FoundFrame[] }}
 */
function withHoverOnly(win, clickable) {
  const listed = new Set(clickable.targets.map((t) => t.el));
  const extra = collectHover(win)
    .targets.filter(
      (t) =>
        (t.hoverKind === "listener" || t.hoverKind === "block") &&
        !listed.has(t.el) &&
        // A rich text editor's text is what the user wrote: never listed (security.md M31).
        !(/** @type {HTMLElement} */ (t.el).isContentEditable),
    )
    .map((t) => ({
      el: t.el,
      rect: t.rect,
      kind: /** @type {TargetKind} */ ("click"),
      hoverOnly: /** @type {true} */ (true),
    }));
  const targets = [...clickable.targets, ...extra].slice(0, MAX_TARGETS);
  return { targets, frames: clickable.frames };
}

const FRAMES_SET = new Set(["iframe", "frame"]);

/**
 * The subframes among `candidates`, with their viewports in this frame's CSS pixels.
 * @param {Window} win
 * @param {Iterable<Element>} candidates
 * @returns {FoundFrame[]}
 */
export function visibleFrames(win, candidates) {
  /** @type {FoundFrame[]} */
  const frames = [];
  for (const el of candidates) {
    if (!isHTML(el, "iframe") && !isHTML(el, "frame")) continue;
    if (frames.length >= MAX_FRAMES) break;
    const bc = el.browsingContext;
    if (!bc) continue;
    const rect = frameViewport(win, el);
    if (rect) frames.push({ bc, el, rect });
  }
  return frames;
}

/**
 * A frame element's viewport in its document's CSS pixels: inside its border and padding.
 * Null when it has no room to show anything.
 * @param {Window} win
 * @param {Element} el  an iframe or frame
 * @returns {Rect | null}
 */
export function frameViewport(win, el) {
  const r = el.getBoundingClientRect();
  const style = win.getComputedStyle(el);
  if (!style) return null;
  const pl = parseFloat(style.paddingLeft) || 0;
  const pt = parseFloat(style.paddingTop) || 0;
  const width = el.clientWidth - pl - (parseFloat(style.paddingRight) || 0);
  const height = el.clientHeight - pt - (parseFloat(style.paddingBottom) || 0);
  if (width < 1 || height < 1) return null;
  return { x: r.left + el.clientLeft + pl, y: r.top + el.clientTop + pt, width, height };
}

const XHTML = "http://www.w3.org/1999/xhtml";

/**
 * Whether `node` is an HTML element, whose interface is HTMLElement's or one under it: an element
 * of another namespace (SVG, MathML, a page's `createElementNS`) has none of their members.
 * @param {unknown} node
 * @returns {node is HTMLElement}
 */
export function isHTMLElement(node) {
  return (
    !!node &&
    typeof node === "object" &&
    "nodeType" in node &&
    node.nodeType === 1 /* Node.ELEMENT_NODE */ &&
    "namespaceURI" in node &&
    node.namespaceURI === XHTML
  );
}

/**
 * Whether `node` is the HTML element `name`. An element's interface follows its namespace and
 * local name, so a page's `createElementNS(other, "input")`, which a selector or a local name
 * test takes for one, is no HTMLInputElement and has none of its members.
 * @template {keyof (HTMLElementTagNameMap & HTMLElementDeprecatedTagNameMap)} K
 * @param {unknown} node @param {K} name
 * @returns {node is (HTMLElementTagNameMap & HTMLElementDeprecatedTagNameMap)[K]}
 */
export function isHTML(node, name) {
  return isHTMLElement(node) && node.localName === name;
}

/**
 * What a link says, for an agent's link list (docs/specs/mcp-drive.md D12): its rendered text,
 * else its accessible label, its title or the alt of an image in it; whitespace collapsed, at
 * most HINT_REPLY_MAX_TEXT code units. The parent checks and cuts it again.
 * @param {Element} el
 * @returns {string}
 */
export function linkText(el) {
  const html = /** @type {HTMLElement} */ (el);
  const raw =
    (typeof html.innerText === "string" ? html.innerText : el.textContent) ||
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    el.querySelector("img[alt]")?.getAttribute("alt") ||
    "";
  return raw.replace(/\s+/g, " ").trim().slice(0, HINT_REPLY_MAX_TEXT);
}

/** Inputs that are buttons and show their `value` (hint-text-filter decision 6). */
const VALUE_BUTTONS = new Set(["button", "submit", "reset"]);
/**
 * Elements whose text nodes the filter's walk skips: not shown, or a field's default value or
 * choices.
 */
const UNSHOWN = new Set(["script", "style", "noscript", "template", "textarea", "option"]);

/**
 * Whether `el` holds what the user writes: a text field, a text area, a list box or an editable
 * region. Its value is never read for the filter (hint-text-filter decision 6).
 * @param {Element} el
 */
function isField(el) {
  const name = el.localName;
  if (name === "textarea" || name === "select") return true;
  if (name === "input") return !VALUE_BUTTONS.has(/** @type {HTMLInputElement} */ (el).type);
  return isHTMLElement(el) && el.isContentEditable;
}

/**
 * The first text inside `el`, in document order, collapsed, up to `max` code units: a walk over
 * its text nodes that stops there, because a text block can hold a whole article and only its
 * start is matched (hint-text-filter decision 6, Limits).
 * @param {Element} el
 * @param {number} max
 */
function leadingText(el, max) {
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  let out = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = /** @type {Element | null} */ (n.parentNode);
    if (!parent || UNSHOWN.has(parent.localName)) continue;
    // What the user writes in an editable region stays in the page (decision 6).
    if (isHTMLElement(parent) && parent.isContentEditable) continue;
    // A slice bounds the work on one huge text node; past it this node adds nothing more.
    out = (out + /** @type {Text} */ (n).data.slice(0, max * 4)).replace(/\s+/g, " ");
    if (out.trimStart().length >= max) break;
  }
  return out;
}

/**
 * What a target says, for the user's text filter (docs/specs/hint-text-filter.md decision 6):
 * the first of these that is not empty, what is drawn before what is only announced. Its
 * rendered text unless it is a field; a button input's value; a field's placeholder; the
 * rendered text of the labels of a field, a check box or a radio button; its `aria-label`, its
 * `title`, the alt of an image inside. A text block, and a hover target that is one or was found
 * by its listeners, is read by its first text nodes. Never a field's value. White space
 * collapsed, at most HINT_FILTER_MAX_TEXT code units; the parent checks the bound again.
 * @param {Element} el
 * @param {string} kind  the target's kind
 * @param {string} [hoverKind]  a hover target's
 * @returns {string}
 */
export function targetText(el, kind, hoverKind) {
  const max = HINT_FILTER_MAX_TEXT;
  /** @param {string | null | undefined} s */
  const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const field = isField(el);
  // A target that wraps an editable region (a card around an editor) is read by the walk too,
  // which skips that region's text, as innerText would not.
  const walked =
    !field &&
    (kind === "block" ||
      hoverKind === "block" ||
      hoverKind === "listener" ||
      !!el.querySelector('[contenteditable]:not([contenteditable="false"])'));
  if (walked) {
    const text = clean(leadingText(el, max));
    if (text) return text;
  }
  const html = isHTMLElement(el) ? el : null;
  if (!walked && !field) {
    const text = clean(html ? html.innerText : el.textContent);
    if (text) return text;
  }
  if (isHTML(el, "input")) {
    if (VALUE_BUTTONS.has(el.type)) {
      const text = clean(el.value);
      if (text) return text;
    }
    if (field) {
      const text = clean(el.placeholder);
      if (text) return text;
    }
    for (const label of el.labels ?? []) {
      const text = clean(/** @type {HTMLElement} */ (label).innerText);
      if (text) return text;
    }
  } else if (isHTML(el, "textarea")) {
    const text = clean(el.placeholder);
    if (text) return text;
  }
  if (isHTML(el, "textarea") || isHTML(el, "select")) {
    for (const label of el.labels ?? []) {
      const text = clean(/** @type {HTMLElement} */ (label).innerText);
      if (text) return text;
    }
  }
  return clean(
    el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.querySelector("img[alt]")?.getAttribute("alt"),
  );
}
