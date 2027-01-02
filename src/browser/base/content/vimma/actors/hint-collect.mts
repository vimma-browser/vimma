/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Link-hint target collection in one frame (spec: docs/specs/m1-hints.md). Runs in the content
// process, in VimmaChild. Finds what a user could click in the viewport, or the text blocks on it
// for element focus (docs/specs/element-focus.md), skips what is hidden or covered, and reports
// subframes so the parent can ask their own child.

import {
  HINT_MAX_COORD,
  OFFSCREEN_CLOCK_READS,
  OFFSCREEN_MAX_READS,
  OFFSCREEN_QUERY_MAX,
  HINT_REPLY_MAX_FRAMES,
  HINT_REPLY_MAX_HREF,
  HINT_REPLY_MAX_TARGETS,
  HINT_FILTER_MAX_TEXT,
  HINT_REPLY_MAX_TEXT,
  innermostHover,
} from "../core/hints.mjs";
import { needsBlockText, pickBlocks } from "../core/blocks.mjs";

import type { BlockDescriptor, BlockKind } from "../core/blocks.mjs";
import type { HoverKind, OffscreenCount } from "../core/hints.mjs";

export type Rect = { x: number; y: number; width: number; height: number };
export type TargetKind = "link" | "input" | "click" | "block" | "hover";
export interface Found {
  el: Element;
  /** Viewport-clipped, in this frame's CSS pixels. */
  rect: Rect;
  kind: TargetKind;
  /** Links only. */
  href?: string;
  /** Blocks only. */
  blockKind?: BlockKind;
  /** Blocks only: the border box, viewport-clipped, for the outline. */
  box?: Rect;
  /** Hover targets only: what made the element one. */
  hoverKind?: HoverKind;
  /**
   * An agent's list asked with the kind hover: an element only hovering does something with
   * (docs/specs/hover.md decision 10), listed as kind hover.
   */
  hoverOnly?: true;
  /**
   * An agent's list asked with a `query`: a match wholly above or below the viewport
   * (findOffScreen), its `rect` its first box, not clipped.
   */
  offscreen?: true;
  /**
   * An agent's list asked with the kind region: a figure, a table or an image, listed for its
   * image only (docs/specs/agent-browser-parity-2.md behaviour 12); `clipped` when its box
   * reaches past the viewport (behaviour 15).
   */
  region?: true;
  clipped?: true;
}
export type FoundFrame = { bc: BrowsingContext; el: Element; rect: Rect };

/** At most this many targets and subframes per frame (the parent's caps); the rest are dropped. */
const MAX_TARGETS = HINT_REPLY_MAX_TARGETS;
const MAX_FRAMES = HINT_REPLY_MAX_FRAMES;

/**
 * The walk for elements an area hit test leaves out under a `clip-path` (onScreenElements)
 * reads at most this many boxes, so that a page cannot make a collection slow: a page with more
 * loses the rest of its clipped controls' labels, not its time.
 */
const CLIP_WALK_MAX_READS = 10000;

const SVG_NS = "http://www.w3.org/2000/svg";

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

/** What makes a widget's own text no name of it: its entries, and what a person types in. */
const NOT_WIDGET_TEXT = [
  ENTRIES,
  // A radio group's entries.
  "[role=radio]",
  "input",
  "select",
  "textarea",
  "[contenteditable]:not([contenteditable=false])",
].join(",");

/**
 * Whether the widget `el` holds an entry or a field (docs/specs/agent-browser-parity-2.md
 * behaviour 1): its text would then repeat its entries' own lines, or carry what the user typed
 * into an editor inside it, so it is listed with none. One query, so that it costs no walk.
 */
export const holdsEntryOrField = (el: Element): boolean => !!el.querySelector(NOT_WIDGET_TEXT);

const LINKS = "a[href]";

/**
 * The roles of a widget that takes keys (docs/specs/agent-browser-parity-2.md behaviour 1): an
 * agent sends its keys to the widget, so an agent's list gives it a line of its own even when its
 * entries make it yield above (decision 1).
 */
const KEY_WIDGETS = [
  "listbox",
  "menu",
  "menubar",
  "tablist",
  "tree",
  "radiogroup",
  "combobox",
  "slider",
]
  .map((r) => `[role=${r}]`)
  .join(",");

/**
 * Whether `el` is a widget that takes keys (agent-browser-parity-2 behaviour 1): one of
 * KEY_WIDGETS' roles, in the tab order or naming an active descendant. Decided by its role and
 * attributes only, never by its entries or its text (decision 2), so that a key that rewrites
 * its options or moves its active one cannot take it out of the list.
 */
export function isKeyWidget(el: Element): boolean {
  if (!el.matches(KEY_WIDGETS)) return false;
  const tabIndex = (el as HTMLElement).tabIndex;
  return (
    (typeof tabIndex === "number" && tabIndex >= 0) || el.hasAttribute("aria-activedescendant")
  );
}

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

function kindOf(el: Element): TargetKind {
  const name = el.localName;
  if (name === "a") return "link";
  if (name === "textarea" || name === "select") return "input";
  if (name === "input") return TEXTLESS.has((el as HTMLInputElement).type) ? "click" : "input";
  if ((el as HTMLElement).isContentEditable) return "input";
  return "click";
}

/**
 * The first box of `el` that shows in the viewport, clipped to it; for an inline link that
 * wraps, the first line on screen. An anchor with no box of its own (a floated image inside)
 * uses its first child's.
 */
function visibleRect(el: Element, vw: number, vh: number): Rect | null {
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

function insideCandidate(el: Element, candidates: Set<Element>): boolean {
  for (let p = parentOf(el); p; p = parentOf(p)) if (candidates.has(p)) return true;
  return false;
}

/**
 * The parent element of a node, stepping out of a shadow root to its host.
 */
export function parentOf(node: Node): Element | null {
  const p = node.parentNode;
  if (!p) return null;
  if (p.nodeType === 1) return p as Element;
  return (p as ShadowRoot).host ?? null;
}

/** Display types whose element a hit test never reports, only the boxes it holds. */
const NO_HIT_BOX = new Set([
  "table-row",
  "table-row-group",
  "table-header-group",
  "table-footer-group",
  "contents",
]);

/**
 * Every element with a box in the viewport that takes pointer events: one hit test over the
 * whole viewport (`nodesFromRect`, as `elementsFromPoint` but for an area). For event delivery
 * every painted frame gets an item of its own, so the element of each box is in the list
 * itself, and the list does not retarget, so elements in open and closed shadow trees are too.
 * Off-screen, `visibility: hidden`, `display: none` and scrolled-away elements are never
 * visited; the costlier checks below run only on what is on screen.
 */
function onScreenElements(win: Window, vw: number, vh: number): Set<Element> {
  const out = new Set<Element>();
  const hit = win.windowUtils.nodesFromRect(0, 0, 0, vw, vh, 0, false, true, false);
  for (const node of hit) if (node.nodeType === 1) out.add(node as Element);
  // An area hit test checks a `clip-path` at the area's centre alone
  // (nsDisplayEffectsBase::HitTest, layout/painting/nsDisplayList.cpp): an element clipped so,
  // and all it holds, is left out unless its clip holds the viewport's centre (#2020: rounded
  // buttons, pills and cards). So the children it left out that are on screen are walked: one
  // with a `clip-path`, and all on screen inside it, are added, and the occlusion check
  // (`unoccluded`), whose point hit tests do check the clip, decides which of them show. Others
  // are walked too, since a clipped element may sit inside one that takes no pointer events or
  // has no box (`display: contents`). The walk reads at most CLIP_WALK_MAX_READS boxes
  // (docs/specs/m1-hints.md, "Follow-up: controls under a clip-path"). The shapes inside an
  // `svg` are hit-tested the same way, by the area's centre alone (#2681: the keys of a board
  // drawn as SVG; DisplaySVGItem::HitTest, layout/svg/DisplaySVGItem.cpp, asks for the rect's
  // centre), so they are walked and added as a clipped element's children are.
  /** Element, and whether a left-out clip holds it. */
  const queue: [Element, boolean][] = [...out].map((el) => [el, false] as [Element, boolean]);
  let reads = 0;
  walk: for (let next = queue.pop(); next; next = queue.pop()) {
    const [el, clipped] = next;
    const shadow = (el as { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot;
    for (const list of shadow ? [el.children, shadow.children] : [el.children]) {
      for (const child of list) {
        if (out.has(child)) continue;
        if (++reads > CLIP_WALK_MAX_READS) break walk;
        const box = boxOnScreen(win, child, vw, vh);
        if (box === undefined) continue;
        const inClip =
          clipped ||
          (!!box &&
            (child.namespaceURI === SVG_NS || win.getComputedStyle(child)?.clipPath !== "none"));
        // A subframe gets no occlusion check later (visibleFrames): one the walk finds must
        // take a click now, or it would be labelled in the part a clip hides.
        if (inClip && box && (!FRAMES_SET.has(child.localName) || unoccluded(child, box))) {
          out.add(child);
        }
        queue.push([child, inClip]);
      }
    }
  }
  // A table row or row group puts nothing of its own in a hit test, only its cells do
  // (nsTableRowFrame::BuildDisplayList, layout/tables/nsTableRowFrame.cpp), and an element with
  // `display: contents` has no box: the test found what they hold and never them (#2392: a
  // flyout menu whose entries are links laid out as table rows). So such an ancestor of what it
  // found is added; each ancestor's style is read once.
  const read = new Set<Element>();
  for (const el of [...out]) {
    for (let p = parentOf(el); p && !out.has(p) && !read.has(p); p = parentOf(p)) {
      read.add(p);
      if (NO_HIT_BOX.has(win.getComputedStyle(p)?.display ?? "")) out.add(p);
    }
  }
  return out;
}

/**
 * The part of `el`'s box in the viewport (from its top left corner); null for an element with
 * no box that may still hold boxes (`display: contents`), undefined for one wholly off screen
 * or not rendered.
 * @param win  `el`'s window
 */
function boxOnScreen(win: Window, el: Element, vw: number, vh: number): Rect | null | undefined {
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

/** A point in a frame's viewport, in CSS pixels: x, then y. */
type Point = [number, number];

/**
 * Whether a click at some point of `rect` lands on `el`: the centre, then the four corners
 * one pixel in. A fixed header or a modal over it fails all five. The viewport hit test above
 * cannot tell this: it reports everything under the area, covered or not. A rotated or skewed
 * element, such as a corner ribbon partly off the screen, may cover none of these points of its
 * bounding box, so its own drawn boxes are tried too (turnedPoints).
 */
function unoccluded(el: Element, rect: Rect): boolean {
  const root = el.getRootNode() as Document | ShadowRoot;
  const { x, y, width: w, height: h } = rect;
  const points: Point[] = [
    [x + w / 2, y + h / 2],
    [x + 1, y + 1],
    [x + w - 1, y + 1],
    [x + 1, y + h - 1],
    [x + w - 1, y + h - 1],
  ];
  const lands = ([px, py]: Point) => {
    const hit = root.elementFromPoint(px, py);
    return !!hit && (hit === el || el.contains(hit));
  };
  return points.some(lands) || turnedPoints(el, rect).some(lands);
}

/**
 * Points inside `el`'s drawn boxes that are not upright rectangles (a transform turned or skewed
 * them), and inside `rect`: each box's centre, and the points a quarter of the way from each of
 * its corners to the centre. None for an upright element, so that only a turned one costs more
 * hit tests. The boxes are in its document's viewport pixels (getBoxQuads' default), as `rect`.
 */
function turnedPoints(el: Element, rect: Rect): Point[] {
  const out: Point[] = [];
  let quads: DOMQuad[];
  try {
    quads = (el as Element & { getBoxQuads(): DOMQuad[] }).getBoxQuads();
  } catch {
    return out; // no layout to read, as when the frame is being torn down
  }
  for (const { p1, p2, p3, p4 } of quads) {
    if (p1.y === p2.y && p2.x === p3.x && p3.y === p4.y && p4.x === p1.x) continue;
    const cx = (p1.x + p2.x + p3.x + p4.x) / 4;
    const cy = (p1.y + p2.y + p3.y + p4.y) / 4;
    out.push([cx, cy]);
    for (const p of [p1, p2, p3, p4]) out.push([p.x + (cx - p.x) * 0.75, p.y + (cy - p.y) * 0.75]);
  }
  const { x, y, width: w, height: h } = rect;
  return out.filter(([px, py]) => px >= x && px < x + w && py >= y && py < y + h);
}

/**
 * Visible text anywhere inside: stops at the first text node with a character, so a deep
 * nesting of blocks is not read whole for each of them.
 */
function hasText(el: Element): boolean {
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/\S/.test((n as Text).data)) return true;
  }
  return false;
}

/** A direct text child with a visible character. */
function hasDirectText(el: Element): boolean {
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3 && /\S/.test((n as Text).data)) return true;
  }
  return false;
}

/**
 * The first line box of a block that shows in the viewport, clipped to it: where its label
 * goes, so a long paragraph partly scrolled off is labelled where the reader is looking, and
 * where its row is decided (element-focus decision 4).
 */
function firstLineRect(el: Element, vw: number, vh: number): Rect | null {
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
 */
function collectBlocks(onScreen: Set<Element>, win: Window, vw: number, vh: number): Found[] {
  const descs: BlockDescriptor[] = [];
  const elements: Element[] = [];
  const index = new Map<Element, number>();
  const describe = (el: Element) => {
    const role = el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase() || undefined;
    const d: BlockDescriptor = {
      parent: -1,
      tag: el.localName,
      role,
      hidden: el.hasAttribute("hidden"),
      ariaHidden: el.getAttribute("aria-hidden") === "true",
      editable: (el as HTMLElement).isContentEditable === true,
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
    const chain: Element[] = [];
    for (let e = el as Element | null; e && !index.has(e); e = parentOf(e)) {
      chain.push(e);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const e = chain[i] as Element;
      const d = describe(e);
      const p = parentOf(e);
      d.parent = p ? (index.get(p) ?? -1) : -1;
      index.set(e, descs.length);
      descs.push(d);
      elements.push(e);
    }
  }
  const out: Found[] = [];
  for (const { index: i, kind } of pickBlocks(descs)) {
    if (out.length >= MAX_TARGETS) break;
    const el = elements[i] as Element;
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
 */
export function viewportSize(win: Window): { vw: number; vh: number } {
  const doc = win.document;
  return {
    vw: doc.documentElement?.clientWidth || win.innerWidth,
    vh: doc.documentElement?.clientHeight || win.innerHeight,
  };
}

/**
 * The hint targets of one frame, in no particular order (core orders them), and its visible
 * subframes.
 * @param win  the frame's content window
 * @param options
 *   `F` hints links only; `blocks` hints text blocks instead of what can be clicked (element
 *   focus); `disabled` keeps disabled controls (an agent's `vimma_elements`,
 *   docs/specs/mcp-forms.md F5); `hover` hints what can be hovered (docs/specs/hover.md);
 *   `hoverToo` adds to what can be clicked what only hovering does something with (an agent's
 *   list asked with the kind hover, hover.md decision 10); `widgets` adds each widget that takes
 *   keys (isKeyWidget) that is not a target already, wherever it is (an agent's list,
 *   docs/specs/agent-browser-parity-2.md behaviours 1 and 2; the user's hints stay as they are,
 *   decision 1)
 */
export function collectTargets(
  win: Window,
  {
    linksOnly,
    blocks = false,
    disabled = false,
    hover = false,
    hoverToo = false,
    widgets = false,
    regions = false,
  }: {
    linksOnly: boolean;
    blocks?: boolean;
    disabled?: boolean;
    hover?: boolean;
    hoverToo?: boolean;
    widgets?: boolean;
    regions?: boolean;
  },
): { targets: Found[]; frames: FoundFrame[] } {
  if (hover) return collectHover(win);
  if (regions && !linksOnly && !blocks) {
    return withRegions(win, collectTargets(win, { linksOnly: false, disabled, hoverToo, widgets }));
  }
  if (hoverToo) {
    return withHoverOnly(win, collectTargets(win, { linksOnly: false, disabled, widgets }));
  }
  const { vw, vh } = viewportSize(win);
  if (blocks) {
    const onScreen = onScreenElements(win, vw, vh);
    return { targets: collectBlocks(onScreen, win, vw, vh), frames: visibleFrames(win, onScreen) };
  }
  const els = Services.els;

  const strong = new Set<Element>();
  const declared = new Set<Element>();
  const inferred = new Set<Element>();
  /** Inferred targets with a click or mousedown listener of their own (listeningParts). */
  const listening: Element[] = [];
  const frameEls: Element[] = [];
  /** On screen and none of the above: looked at for a delegated handler. */
  const rest: Element[] = [];
  /** Widgets that take keys, for an agent's list (`widgets`). */
  const keyWidgets: Element[] = [];
  const strongSelector = linksOnly ? LINKS : STRONG;
  for (const el of onScreenElements(win, vw, vh)) {
    const name = el.localName;
    if (widgets && !linksOnly && !NEVER.has(name) && isKeyWidget(el)) keyWidgets.push(el);
    if (name === "iframe" || name === "frame") {
      frameEls.push(el);
    } else if (el.matches(strongSelector)) {
      strong.add(el);
    } else if (!linksOnly && !NEVER.has(name)) {
      if (el.matches(DECLARED)) {
        declared.add(el);
      } else if (LISTENER_TYPES.some((type) => els.hasListenersFor(el, type))) {
        inferred.add(el);
        listening.push(el);
      } else if (el.matches(FOCUSABLE)) {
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
  const delegated = rest.length ? delegatedTargets(win, rest) : new Set<Element>();
  /** Ancestors already made to yield: each is walked past once. */
  const yielded = new Set<Element>();
  for (const el of delegated) {
    inferred.add(el);
    for (let p = parentOf(el); p && !yielded.has(p); p = parentOf(p)) {
      yielded.add(p);
      if (!delegated.has(p)) inferred.delete(p);
    }
  }
  // A container that listens for the mouse itself (a board's pan, zoom and selection) yields
  // to the parts inside it that listen for a click of their own (docs/specs/m1-hints.md,
  // "Follow-up: parts of a listening container"): a label of the container sends its events to
  // the container, never to a part, so it would leave every part unreachable.
  const shownAt = new Map<Element, Rect | null>();
  const shownRect = (el: Element) => {
    let r = shownAt.get(el);
    if (r === undefined) {
      const box = visibleRect(el, vw, vh);
      r = box && unoccluded(el, box) ? box : null;
      shownAt.set(el, r);
    }
    return r;
  };
  if (listening.length > 1) {
    const named = new Set<Element>([...strong, ...declared]);
    /** Ancestors already made to yield: each is walked past once. */
    const passed = new Set<Element>();
    for (const el of listening) {
      // A part of a link or button is dropped below as before, and one that does not show
      // would leave the container's area without any label.
      if (insideCandidate(el, named) || !shownRect(el)) continue;
      for (let p = parentOf(el); p && !passed.has(p); p = parentOf(p)) {
        passed.add(p);
        inferred.delete(p);
      }
    }
  }
  if (inferred.size) {
    for (const el of [...declared, ...strong]) {
      if (!el.matches(ENTRIES)) continue;
      for (let p = parentOf(el); p; p = parentOf(p)) inferred.delete(p);
    }
  }

  const named = new Set<Element>([...strong, ...declared]);
  const all = new Set<Element>([...named, ...inferred]);
  const targets: Found[] = [];
  const shown = new Set<Element>();
  const labels: Element[] = [];
  for (const el of all) {
    if (targets.length >= MAX_TARGETS) break;
    // A declared target is dropped only inside a strong or declared one: a row that opens on
    // click does not hide the checkbox in it.
    if (!strong.has(el) && insideCandidate(el, declared.has(el) ? named : all)) continue;
    if (
      el.localName !== "a" &&
      (el as HTMLElement).isContentEditable &&
      (parentOf(el) as HTMLElement)?.isContentEditable
    ) {
      continue; // only the editing host of a contenteditable region
    }
    if (!disabled && (el as HTMLInputElement).disabled) continue;
    const rect = shownRect(el);
    if (!rect) continue;
    const found: Found = { el, rect, kind: kindOf(el) };
    // An SVG <a> has an SVGAnimatedString href, and F cannot open a URL over the cap: no href.
    const href = (el as HTMLAnchorElement).href;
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
      const control = (l as HTMLLabelElement).control;
      return control && shown.has(control);
    }),
  );
  const kept = dropped.size ? targets.filter((t) => !dropped.has(t.el)) : targets;
  // agent-browser-parity-2 behaviour 2: a widget that takes keys is listed whatever its entries
  // or the targets around it made of it above, so long as it shows.
  for (const el of keyWidgets) {
    if (kept.length >= MAX_TARGETS) break;
    if (shown.has(el) && !dropped.has(el)) continue;
    if (!disabled && (el as HTMLInputElement).disabled) continue;
    // Only the editing host of a contenteditable region, as above and off screen.
    if ((parentOf(el) as HTMLElement | null)?.isContentEditable) continue;
    const rect = shownRect(el);
    if (rect) kept.push({ el, rect, kind: kindOf(el) });
  }

  return { targets: kept, frames: visibleFrames(win, frameEls) };
}

/** What the off-screen count reads: the targets by what they are and by declared behaviour. */
const NAMED = [STRONG, DECLARED].join(",");
const COUNTED = [NAMED, FOCUSABLE].join(",");
/** What the off-screen walk reads: COUNTED, and the widgets that take keys (isKeyWidget). */
const WALKED = [COUNTED, KEY_WIDGETS].join(",");
/**
 * The longest the off-screen count may take in one frame, in ms: well inside the list's own
 * time limit, whatever the page's elements cost to read.
 */
const OFFSCREEN_MAX_MS = 50;

/**
 * How many elements of the kinds an agent's list gives are wholly above and wholly below this
 * frame's viewport (docs/specs/agent-browser-parity.md behaviour 8, issue #2580), so that an
 * agent can tell a long page from a short one without scrolling to find out. Only the count
 * leaves the frame, never anything of the elements.
 *
 * It is the list's rules where they cost no more than a box read: an element with no box of a
 * pixel or more (on it or its first child, as `visibleRect`) or that `visibility: hidden` hides
 * is not counted, nor a target inside another (the list keeps the outer one), a label of a
 * field (the list keeps the field), an editable region's inner elements, or a frame (its own
 * elements are counted against its own viewport by its own frame, when the list reaches it).
 * A widget that takes keys (isKeyWidget) is counted wherever it is, as the list keeps it
 * (docs/specs/agent-browser-parity-2.md behaviour 2).
 * Targets only a listener or a pointer cursor makes, and those only hovering does something
 * with, are not counted: finding them reads every element of the page, which the list does only
 * on screen. Nor are elements in shadow trees. An element in the viewport's band, but left out
 * of the list (covered, scrolled away sideways or inside a scrolled box) is neither above nor
 * below, and one no scrolling brings into view (scrollReaches: placed before the page's start,
 * in a fixed layer moved off the viewport) is not counted, so that the count never sends an
 * agent scrolling for it. Every element the selector gives is one of at most
 * OFFSCREEN_MAX_READS reads, skipped or counted, and the whole count takes at most
 * OFFSCREEN_MAX_MS, looked at every OFFSCREEN_CLOCK_READS reads, so that a page of many or
 * deeply nested elements cannot make the list slow or time it out; past either the count is
 * `capped`.
 * @param win  the frame's content window, its layout flushed by the collection before
 * @param limits  the reads and milliseconds allowed; only a test gives other ones, to check
 *   each limit apart from the other, which machine speed decides between
 */
export function countOffScreen(
  win: Window,
  limits: { reads: number; ms: number } = { reads: OFFSCREEN_MAX_READS, ms: OFFSCREEN_MAX_MS },
): OffscreenCount {
  const count = { above: 0, below: 0 };
  const capped = walkOffScreen(win, limits, (_el, where) => {
    count[where]++;
  });
  return capped ? { ...count, capped: true } : count;
}

/**
 * The longest one frame looks for a query's matches off screen, in ms: each element is described
 * to be matched, which costs more than the count's box read, and still well inside the list's
 * own time limit.
 */
const OFFSCREEN_QUERY_MAX_MS = 200;

/**
 * The elements of the kinds an agent's list gives that are wholly above or below this frame's
 * viewport and that `matches` takes (docs/specs/agent-browser-parity.md P14): a list asked with a
 * `query` reaches the whole page, by the off-screen count's rules (countOffScreen), so that what
 * it lists off screen is what the count would count. At most `limits.max` are given, each with
 * its first box, in this frame's CSS pixels and not clipped, as a target marked `offscreen`; the
 * matches past them are counted
 * above and below. One further than HINT_MAX_COORD from the viewport is left out, as a reply
 * that holds it is refused. The walk reads at most `limits.reads` elements for at most
 * `limits.ms`, matching included, so that a page of many elements cannot make the list slow;
 * past either it is `capped`, and its counts are a floor. Beyond the count's rules, only what a
 * person could reach by scrolling is given (reachable): nothing behind a modal dialog, inert,
 * taking no pointer events, or clipped away by a box that does not scroll.
 * @param win  the frame's content window, its layout flushed by the collection before
 * @param matches  whether an element passes the list's query and kinds, by its description
 * @param limits  only a test gives other ones, to check each limit apart from the other
 * @param taken  the targets this frame gives on screen, so that the reply stays within
 *   HINT_REPLY_MAX_TARGETS, which a reply past it would be refused for
 */
export function findOffScreen(
  win: Window,
  matches: (el: Element) => boolean,
  limits: { reads: number; ms: number; max: number } = {
    reads: OFFSCREEN_MAX_READS,
    ms: OFFSCREEN_QUERY_MAX_MS,
    max: OFFSCREEN_QUERY_MAX,
  },
  taken = 0,
): { found: Found[]; more: OffscreenCount } {
  const found: Found[] = [];
  const more = { above: 0, below: 0 };
  const max = Math.min(limits.max, MAX_TARGETS - taken);
  // The page's modal dialog, if any: what is outside it is inert (HTML, "blocked by a modal
  // dialog"), which no `inert` attribute shows.
  const modals = win.document.querySelectorAll(":modal");
  const modal = modals[modals.length - 1] ?? null;
  const capped = walkOffScreen(win, limits, (el, where, box) => {
    const far = [box.left, box.top, box.right, box.bottom].some(
      (n) => Math.abs(n) >= HINT_MAX_COORD,
    );
    if (far || !matches(el) || !reachable(win, el, box, modal)) return;
    if (found.length >= max) {
      more[where]++;
      return;
    }
    const rect = { x: box.left, y: box.top, width: box.width, height: box.height };
    const t: Found = { el, rect, kind: kindOf(el), offscreen: true };
    // As the list's own links (collectTargets).
    const href = (el as HTMLAnchorElement).href;
    if (t.kind === "link" && typeof href === "string" && href.length <= HINT_REPLY_MAX_HREF) {
      t.href = href;
    }
    found.push(t);
  });
  return { found, more: capped ? { ...more, capped: true } : more };
}

/** How many ancestors `reachable` reads at most, so that a deep nesting cannot make it slow. */
const REACH_MAX_DEPTH = 256;

/**
 * Whether a person could scroll `el`, off screen with its first box `box`, into view and click
 * it: the on-screen list's hit test (onScreenElements, unoccluded) cannot run on what is off
 * screen, so what it rules out is ruled out from the style and boxes: an element outside the
 * page's modal dialog, inert or taking no pointer events, wholly outside an ancestor that clips
 * its overflow without scrolling (a collapsed menu, a box of no height). What no scroll reaches
 * at all (a trap for bots placed before the page's start) the walk has left out already
 * (scrollReaches). Whether something covers it there is known only once it is in view, where a
 * step checks it (bringIntoView).
 */
function reachable(win: Window, el: Element, box: DOMRect, modal: Element | null): boolean {
  if (modal && !modal.contains(el)) return false;
  if (el.closest("[inert]")) return false;
  if (win.getComputedStyle(el)?.pointerEvents === "none") return false;
  const doc = win.document;
  let depth = 0;
  for (let p = parentOf(el); p && p !== doc.body && p !== doc.documentElement; p = parentOf(p)) {
    if (++depth > REACH_MAX_DEPTH) break;
    const style = win.getComputedStyle(p);
    if (!style) continue;
    const { overflowX: x, overflowY: y } = style;
    if (scrolling(x) || scrolling(y)) continue;
    if (x === "visible" && y === "visible") continue;
    const r = p.getBoundingClientRect();
    const outY = y !== "visible" && (box.bottom <= r.top || box.top >= r.bottom);
    const outX = x !== "visible" && (box.right <= r.left || box.left >= r.right);
    if (outY || outX) return false;
  }
  return true;
}

/** Overflow values with which a person can scroll a box (overlay is Gecko's alias of auto). */
const scrolling = (o: string) => o === "auto" || o === "scroll" || o === "overlay";

/**
 * What a person's scrolling moves an element with: the page, a box between it and the page
 * that scrolls on its own (that box), or nothing, for an element in a `position: fixed` layer.
 */
type Mover = "page" | "fixed" | Element;

/** What one walk has learnt: each element's Mover for what flows inside it, each box's reach. */
type ReachMemo = { movers: Map<Element, Mover>; boxes: Map<Element, boolean> };

/**
 * The part of the page that scrolling it can show, in this frame's viewport pixels now: from
 * its start to its end, which is the viewport where the page cannot scroll. Read from the
 * window, which has the root's scroll range even when no element is the scrolling element.
 */
function pageReach(win: Window, vw: number, vh: number) {
  return {
    top: win.scrollMinY - win.scrollY,
    left: win.scrollMinX - win.scrollX,
    bottom: win.scrollMaxY - win.scrollY + vh,
    right: win.scrollMaxX - win.scrollX + vw,
  };
}

type Reach = ReturnType<typeof pageReach>;

/**
 * Whether scrolling can bring `el`, off screen with its first box `box`, into view (#2617): one
 * the page moves must lie within what the page scrolls to (pageReach), so a skip link placed
 * above the page's start, or anything past a page that cannot scroll, is out of reach. One in a
 * fixed layer moved off the viewport (a skip link at a negative top, a bottom sheet moved below
 * the screen) never comes into view by scrolling. One in a box that scrolls on its own is taken
 * to be within reach when that box itself is, as the box's own scroll may show it.
 */
function scrollReaches(
  win: Window,
  el: Element,
  box: DOMRect,
  reach: Reach,
  vw: number,
  vh: number,
  memo: ReachMemo,
): boolean {
  const mover = moverOf(win, el, memo.movers);
  if (mover === "fixed") return false;
  if (mover === "page") return within(box, reach);
  let known = memo.boxes.get(mover);
  if (known === undefined) {
    const r = mover.getBoundingClientRect();
    const onScreen = r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
    known = onScreen || scrollReaches(win, mover, r, reach, vw, vh, memo);
    memo.boxes.set(mover, known);
  }
  return known;
}

const within = (box: DOMRect, reach: Reach) =>
  box.bottom > reach.top &&
  box.top < reach.bottom &&
  box.right > reach.left &&
  box.left < reach.right;

/**
 * Whether a box with `style` is the containing block of an absolutely positioned element in it:
 * positioned, or one of the properties that make it so for fixed ones too (CSS Transforms 1,
 * Filter Effects 1, CSS Containment 2, and `will-change` naming one of them).
 */
function holdsPlaced(style: CSSStyleDeclaration): boolean {
  return (
    style.position !== "static" ||
    style.transform !== "none" ||
    style.translate !== "none" ||
    style.rotate !== "none" ||
    style.scale !== "none" ||
    style.perspective !== "none" ||
    style.filter !== "none" ||
    style.backdropFilter !== "none" ||
    /\b(transform|translate|rotate|scale|perspective|filter|backdrop-filter)\b/.test(
      style.willChange,
    ) ||
    /\b(paint|layout|strict|content)\b/.test(style.contain)
  );
}

/** The parent in the tree that lays it out: a slotted element's slot, a shadow root's host. */
const flatParent = (el: Element) => el.openOrClosedAssignedSlot ?? parentOf(el);

/**
 * What moves `el` when a person scrolls (Mover), from its own position and its ancestors', in
 * the tree that lays it out (flatParent), so that what a shadow tree's scrolling box shows
 * through a slot is that box's. An absolutely positioned element is placed, clipped and
 * scrolled by its containing block, the nearest positioned or transformed ancestor: the boxes
 * between, such as an app's scrolling box that is not positioned, do not move it.
 * @param movers  each element's Mover for what flows inside it, learnt in one walk, so that the
 *   ancestors of many elements are each read once
 */
function moverOf(win: Window, el: Element, movers: Map<Element, Mover>): Mover {
  const own = win.getComputedStyle(el)?.position;
  if (own === "fixed") return "fixed";
  const doc = win.document;
  const scroller = doc.scrollingElement;
  let escaping = own === "absolute";
  const chain: Element[] = [];
  let mover: Mover = "page";
  let depth = 0;
  for (let p = flatParent(el); p && p !== doc.documentElement; p = flatParent(p)) {
    if (++depth > REACH_MAX_DEPTH) break;
    let style: CSSStyleDeclaration | null = null;
    if (escaping) {
      style = win.getComputedStyle(p);
      if (style && !holdsPlaced(style)) continue;
      escaping = false;
    }
    const known = movers.get(p);
    if (known) {
      mover = known;
      break;
    }
    chain.push(p);
    style ??= win.getComputedStyle(p);
    if (!style) continue;
    // Its own scroll before its position, since a box that scrolls inside a fixed layer still
    // brings its contents into view; and only a box with something to scroll, which <body>,
    // whose overflow the viewport takes, never has.
    if (
      p !== scroller &&
      (scrolling(style.overflowX) || scrolling(style.overflowY)) &&
      (p.scrollTopMax > 0 || p.scrollLeftMax > 0 || p.scrollTopMin < 0 || p.scrollLeftMin < 0)
    ) {
      mover = p;
      break;
    }
    if (style.position === "fixed") {
      mover = "fixed";
      break;
    }
    // What flows inside an absolutely positioned box moves as that box does.
    if (style.position === "absolute") escaping = true;
  }
  for (const p of chain) movers.set(p, mover);
  return mover;
}

/**
 * Calls `visit` with each element of the kinds an agent's list gives that is wholly above or
 * below this frame's viewport, by the rules countOffScreen states, and its first box; true when
 * it stopped at `limits`.
 */
function walkOffScreen(
  win: Window,
  limits: { reads: number; ms: number },
  visit: (el: Element, where: "above" | "below", box: DOMRect) => void,
): boolean {
  const { vw, vh } = viewportSize(win);
  const reach = pageReach(win, vw, vh);
  const memo: ReachMemo = { movers: new Map(), boxes: new Map() };
  const until = ChromeUtils.now() + limits.ms;
  let reads = 0;
  for (const el of win.document.querySelectorAll(WALKED)) {
    if (++reads > limits.reads) return true;
    if (reads % OFFSCREEN_CLOCK_READS === 0 && ChromeUtils.now() > until) return true;
    const name = el.localName;
    if (NEVER.has(name) || FRAMES_SET.has(name)) continue;
    const widget = isKeyWidget(el);
    if (!widget && !el.matches(COUNTED)) continue;
    if (name === "label" && (el as HTMLLabelElement).control) continue;
    // Only the editing host of a contenteditable region, as the list.
    if (name !== "a" && (parentOf(el) as HTMLElement | null)?.isContentEditable) continue;
    // As the list: a strong target is never inside another, a declared one only inside a strong
    // or declared one, one only focusable inside any, and a widget that takes keys inside none.
    if (!widget && !el.matches(STRONG)) {
      const outer = el.matches(DECLARED) ? NAMED : COUNTED;
      if (parentOf(el)?.closest(outer)) continue;
    }
    const box = firstBox(el);
    const where = !box ? null : box.bottom <= 0 ? "above" : box.top >= vh ? "below" : null;
    if (!where || !el.checkVisibility({ visibilityProperty: true })) continue;
    if (!scrollReaches(win, el, box as DOMRect, reach, vw, vh, memo)) continue;
    visit(el, where, box as DOMRect);
  }
  return false;
}

/**
 * Scrolls `el` into the middle of its frame's viewport, at once, when none of it is in the
 * viewport (agent-browser-parity P14): an agent's step on an element a query found off screen
 * acts on it where a person would see it, and its press's mouse events carry a point on screen.
 * One with any part on screen is left where it is. Its ancestors' scrolling boxes and frames
 * move with it, as for any scrollIntoView. Once there, a click must reach it (reachableNow): one
 * still off screen, or covered there by something else, is `unreachable`, and a step on it is
 * refused as hidden.
 * @returns "on" when it was left where it was, "shown" when it scrolled into view, else
 *   "unreachable"
 */
export function bringIntoView(el: Element): "on" | "shown" | "unreachable" {
  const win = el.ownerDocument.defaultView;
  if (!win) return "on";
  const { vw, vh } = viewportSize(win);
  if (visibleRect(el, vw, vh) || !firstBox(el)) return "on";
  el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  return reachableNow(el) ? "shown" : "unreachable";
}

/**
 * Whether a click on `el` lands on it now: part of it in its frame's viewport, and a hit test
 * there finding it or what it holds (unoccluded), as the list's own targets are found.
 */
export function reachableNow(el: Element): boolean {
  const win = el.ownerDocument.defaultView;
  if (!win) return false;
  const { vw, vh } = viewportSize(win);
  const rect = visibleRect(el, vw, vh);
  return !!rect && unoccluded(el, rect);
}

/** The first box of a pixel or more of `el` or its first child (as `visibleRect`), unclipped. */
function firstBox(el: Element): DOMRect | null {
  for (const source of [el, el.firstElementChild]) {
    if (!source) continue;
    for (const r of source.getClientRects()) if (r.width >= 1 && r.height >= 1) return r;
  }
  return null;
}

/**
 * The elements among `rest` (on screen, and targets by nothing else) that a click handler on an
 * ancestor handles: a row with a roving tabindex (`role=row` with any `tabindex`), and the
 * outermost element of a run with the pointer cursor, when a click or mousedown listener is on
 * it, an ancestor, the document or the window. The cursor is read only for these,
 * and a parent's once.
 */
function delegatedTargets(win: Window, rest: Element[]): Set<Element> {
  const els = Services.els;
  const pointer = new Map<Element, boolean>();
  const isPointer = (el: Element) => {
    let p = pointer.get(el);
    if (p === undefined) {
      p = win.getComputedStyle(el)?.cursor === "pointer";
      pointer.set(el, p);
    }
    return p;
  };
  const listens = new Map<EventTarget, boolean>();
  const listensItself = (t: EventTarget) => {
    let l = listens.get(t);
    if (l === undefined) {
      l = DELEGATED_TYPES.some((type) => els.hasListenersFor(t, type));
      listens.set(t, l);
    }
    return l;
  };
  const top = listensItself(win.document) || listensItself(win);
  /** Whether a listener is on the element or an ancestor. */
  const handledMemo = new Map<Element, boolean>();
  /**
   * Shared between elements, so the pass is linear in the elements on screen and their
   * ancestors however deep the page nests them.
   */
  const handled = (el: Element) => {
    const chain: Element[] = [];
    let found = top;
    for (let p = el as Element | null; p; p = parentOf(p)) {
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
  const out = new Set<Element>();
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
 */
function collectHover(win: Window): { targets: Found[]; frames: FoundFrame[] } {
  const { vw, vh } = viewportSize(win);
  const clickable = collectTargets(win, { linksOnly: false });
  const onScreen = onScreenElements(win, vw, vh);
  const found = new Map<Element, Found & { hoverKind: HoverKind }>();
  for (const t of clickable.targets) {
    found.set(t.el, {
      el: t.el,
      rect: t.rect,
      kind: "hover",
      hoverKind: kindOf(t.el) as HoverKind,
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
  const index = new Map<Element, number>(list.map((t, i) => [t.el, i]));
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
 */
function withHoverOnly(
  win: Window,
  clickable: { targets: Found[]; frames: FoundFrame[] },
): { targets: Found[]; frames: FoundFrame[] } {
  const listed = new Set(clickable.targets.map((t) => t.el));
  const extra = collectHover(win)
    .targets.filter(
      (t) =>
        (t.hoverKind === "listener" || t.hoverKind === "block") &&
        !listed.has(t.el) &&
        // A rich text editor's text is what the user wrote: never listed (security.md M31).
        !(t.el as HTMLElement).isContentEditable,
    )
    .map((t) => ({
      el: t.el,
      rect: t.rect,
      kind: "click" as TargetKind,
      hoverOnly: true as true,
    }));
  const targets = [...clickable.targets, ...extra].slice(0, MAX_TARGETS);
  return { targets, frames: clickable.frames };
}

/**
 * What can be a region of an agent's list (docs/specs/agent-browser-parity-2.md behaviour 12): a
 * figure, a table, a graphic, and an element whose role says it is one of these or a landmark
 * region.
 */
const REGIONS =
  "figure, table, img, svg, canvas, video, [role~='figure'], [role~='img'], [role~='table'], " +
  "[role~='region']";
/**
 * Regions that hold what is inside them: a graphic or a table inside one of these is shown by
 * its image and named by its caption, so it is not listed apart. A landmark region (`region`)
 * is not one, since a page's section holds figures an agent wants alone.
 */
const HOLDING =
  "figure, table, img, svg, canvas, video, [role~='figure'], [role~='img'], [role~='table']";
/** The least width and height of a region's box, in CSS pixels (behaviour 12). */
const REGION_MIN = 48;
/** The most regions one frame lists: as many as a list holds lines. */
const REGIONS_MAX = 200;

/**
 * What can be clicked, with the regions on screen after it (docs/specs/agent-browser-parity-2.md
 * behaviours 12 and 21, decision 25), each marked `region`: a REGIONS element at least
 * REGION_MIN by REGION_MIN, shown (the occlusion check of a target), not inside another region
 * that holds what is in it (HOLDING), and not inside a listed element, nor one itself, unless
 * that element holds another listed element: a graphic inside a link or a button is that
 * control, whose label already gives its image, while one inside a listed container whose parts
 * are listed (a board, a list box drawn as a picture) is the picture of those parts. Their kind
 * for the overlay is `click`; the agent's list says `region` (agent-fields
 * describeAgentElements). The user's hints never collect them.
 */
function withRegions(
  win: Window,
  clickable: { targets: Found[]; frames: FoundFrame[] },
): { targets: Found[]; frames: FoundFrame[] } {
  const listed = new Set(clickable.targets.map((t) => t.el));
  /** Listed elements that hold another listed element. */
  const containers = new Set<Element>();
  for (const t of clickable.targets) {
    for (let p = parentOf(t.el); p; p = parentOf(p)) {
      if (containers.has(p)) break;
      if (listed.has(p)) containers.add(p);
    }
  }
  const { vw, vh } = viewportSize(win);
  // The document's own regions, and those in shadow trees that the viewport's hit test found.
  const candidates = new Set<Element>(win.document.querySelectorAll(REGIONS));
  for (const el of onScreenElements(win, vw, vh)) if (el.matches(REGIONS)) candidates.add(el);
  const regions: Found[] = [];
  const chosen = new Set<Element>();
  /** Whether a listed element, or a region that holds what is in it, has `el` (or is it). */
  const held = (el: Element) => {
    for (let p: Element | null = el; p; p = parentOf(p)) {
      if (listed.has(p) && !containers.has(p)) return true;
      if (p !== el && chosen.has(p) && p.matches(HOLDING)) return true;
    }
    return false;
  };
  // Only those on screen go on to the sort and the ancestor walks, which a page of many
  // figures would otherwise make long.
  const onScreen = [...candidates].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
  });
  // Document order, so that an outer region is chosen before what it holds.
  const ordered = onScreen.sort((a, b) =>
    a === b ? 0 : a.compareDocumentPosition(b) & 4 /* DOCUMENT_POSITION_FOLLOWING */ ? -1 : 1,
  );
  for (const el of ordered) {
    if (regions.length >= REGIONS_MAX) break;
    if (NEVER.has(el.localName) || held(el)) continue;
    let b: Rect = el.getBoundingClientRect();
    // A table's caption is drawn outside the table's own box (in Gecko's table wrapper), so its
    // image would cut off the words that name it.
    const caption = isHTML(el, "table") ? el.caption : null;
    if (caption) b = union(b, caption.getBoundingClientRect());
    if (b.width < REGION_MIN || b.height < REGION_MIN) continue;
    const shown = visibleRect(el, vw, vh);
    if (!shown || !unoccluded(el, shown)) continue;
    const rect = clip(b, vw, vh) ?? shown;
    chosen.add(el);
    const clipped = b.x < 0 || b.y < 0 || b.x + b.width > vw || b.y + b.height > vh;
    regions.push({ el, rect, kind: "click", region: true, ...(clipped ? { clipped: true } : {}) });
  }
  const targets = [...clickable.targets, ...regions].slice(0, MAX_TARGETS);
  return { targets, frames: clickable.frames };
}

/** The smallest box holding both. */
function union(a: Rect, b: Rect): Rect {
  if (!(b.width > 0 && b.height > 0)) return { x: a.x, y: a.y, width: a.width, height: a.height };
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

/** The part of `r` in a viewport `vw` by `vh`, or null when none of it is. */
function clip(r: Rect, vw: number, vh: number): Rect | null {
  const x = Math.max(r.x, 0);
  const y = Math.max(r.y, 0);
  const right = Math.min(r.x + r.width, vw);
  const bottom = Math.min(r.y + r.height, vh);
  return right - x >= 1 && bottom - y >= 1 ? { x, y, width: right - x, height: bottom - y } : null;
}

const FRAMES_SET = new Set(["iframe", "frame"]);

/**
 * The subframes among `candidates`, with their viewports in this frame's CSS pixels.
 */
export function visibleFrames(win: Window, candidates: Iterable<Element>): FoundFrame[] {
  const frames: FoundFrame[] = [];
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
 * @param el  an iframe or frame
 */
export function frameViewport(win: Window, el: Element): Rect | null {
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
 */
export function isHTMLElement(node: unknown): node is HTMLElement {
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
 */
export function isHTML<K extends keyof (HTMLElementTagNameMap & HTMLElementDeprecatedTagNameMap)>(
  node: unknown,
  name: K,
): node is (HTMLElementTagNameMap & HTMLElementDeprecatedTagNameMap)[K] {
  return isHTMLElement(node) && node.localName === name;
}

/**
 * What a link says, for an agent's link list (docs/specs/mcp-drive.md D12): its rendered text,
 * else its accessible label, its title or the alt of an image in it; whitespace collapsed, at
 * most HINT_REPLY_MAX_TEXT code units. The parent checks and cuts it again.
 */
export function linkText(el: Element): string {
  const html = el as HTMLElement;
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
 */
function isField(el: Element): boolean {
  const name = el.localName;
  if (name === "textarea" || name === "select") return true;
  if (name === "input") return !VALUE_BUTTONS.has((el as HTMLInputElement).type);
  return isHTMLElement(el) && el.isContentEditable;
}

/**
 * The first text inside `el`, in document order, collapsed, up to `max` code units: a walk over
 * its text nodes that stops there, because a text block can hold a whole article and only its
 * start is matched (hint-text-filter decision 6, Limits).
 */
function leadingText(el: Element, max: number): string {
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  let out = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentNode as Element | null;
    if (!parent || UNSHOWN.has(parent.localName)) continue;
    // What the user writes in an editable region stays in the page (decision 6).
    if (isHTMLElement(parent) && parent.isContentEditable) continue;
    // A slice bounds the work on one huge text node; past it this node adds nothing more.
    out = (out + (n as Text).data.slice(0, max * 4)).replace(/\s+/g, " ");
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
 * @param kind  the target's kind
 * @param hoverKind  a hover target's
 */
export function targetText(el: Element, kind: string, hoverKind?: string): string {
  const max = HINT_FILTER_MAX_TEXT;
  const clean = (s: string | null | undefined) =>
    (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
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
      const text = clean((label as HTMLElement).innerText);
      if (text) return text;
    }
  } else if (isHTML(el, "textarea")) {
    const text = clean(el.placeholder);
    if (text) return text;
  }
  if (isHTML(el, "textarea") || isHTML(el, "select")) {
    for (const label of el.labels ?? []) {
      const text = clean((label as HTMLElement).innerText);
      if (text) return text;
    }
  }
  return clean(
    el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.querySelector("img[alt]")?.getAttribute("alt"),
  );
}
