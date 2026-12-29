/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Registers the Vimma JSWindowActor pair and sends it the host's commands (spec:
// docs/specs/m1-actor-insert-scroll.md). The host talks to content only through here; the agent
// commands of ctl/ send theirs through AgentActors.sys.mts.

import {
  HINT_AGENT_FRAMES_MS,
  HINT_REPLY_MAX_TARGETS,
  HINT_TOP_TIMEOUT_MS,
  hintCollectReason,
  parseBlockReply,
  parseHintReply,
  parseHoverReply,
} from "../core/hints.mjs";
import { INSERT_ENTER } from "../core/editable.mjs";
import { parseScrollPosition } from "../core/find.mjs";
import { SCROLL_STEP_DEFAULT, scrollStep } from "../core/scroll.mjs";
import { parseScrollAreasReply } from "../core/scroll-areas.mjs";
import { suggestionStep } from "../core/suggestions.mjs";
import { parseFrameHintsReply } from "../core/frame-hints.mjs";
import { NAME, actorFor } from "./actor-for.mjs";
import { isEmbeddedExtensionFrame } from "./extension-frame.mjs";
import { pressKeyLater } from "./enter-key.mjs";
import { forgetMark } from "./submit-marks.mjs";

import type { BlockReply, OffscreenCount } from "../core/hints.mjs";
import type { GrepAsk } from "./grep-page.mjs";
import type { BlockMessage } from "./block.mjs";
import type { BlockKind } from "../core/blocks.mjs";
import type { AgentElementInfo } from "../core/agent-element.mjs";

// System modules have no timer globals; Firefox's actors import them the same way.
const { clearTimeout, setTimeout } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs",
);

const BASE = "chrome://browser/content/vimma/actors/";
/** Cocoa's key bindings run in text fields (docs/specs/page-suggestions.md, Behaviour 3). */
const MAC = (Services.appinfo as { OS?: string }).OS === "Darwin";
/** What the parent actor's URL must look like: a system module of host/ (ADR-026). */
const PARENT_URI = /^chrome:\/\/browser\/content\/vimma\/host\/[\w-]+\.sys\.mjs$/;
/** start/StartPage.sys.mjs START_PAGE_URL; a match pattern needs no import for one string. */
const START_PAGE_MATCH = "chrome://browser/content/vimma/start/start.html";

export type ScrollKind =
  "down" | "up" | "left" | "right" | "half_down" | "half_up" | "top" | "bottom";

export type Rect = { x: number; y: number; width: number; height: number };
/** A hint target in the parent: where to draw it and how to reach its element again. */
export interface HintTarget {
  /** in the top frame's CSS pixels */
  rect: Rect;
  kind: "link" | "input" | "click" | "block" | "hover";
  /** links only */
  href?: string;
  /**
   * an agent's links: what the link says (mcp-drive D12); the user's targets with
   * `hint_filter = "text"`: what the target says, for the filter
   * (docs/specs/hint-text-filter.md decision 6), never drawn, logged or sent on
   */
  text?: string;
  /** text blocks only */
  blockKind?: BlockKind;
  /** text blocks only: the border box, for the outline */
  box?: Rect;
  /** an agent's `vimma_elements` only: what the element is (docs/specs/mcp-forms.md F5) */
  info?: AgentElementInfo;
  /**
   * an agent's `vimma_elements` only: the element's form; `key` tells forms of different frames
   * apart
   */
  form?: { key: string; method: string; action: string; fixed?: true };
  /**
   * an agent's `vimma_elements` asked with a `query` only: a match wholly above or below its
   * frame's viewport (docs/specs/agent-browser-parity.md P14); `rect` is its box, not clipped
   */
  offscreen?: true;
  /**
   * in an extension's frame embedded in the page: collected and pressed through the
   * VimmaFrameHints actor (docs/specs/keyboard-logins.md, decision 9)
   */
  frameHints?: true;
  /** the collection it came from */
  gen: number;
  /** the element's index in its frame's collection */
  id: number;
  /** its frame */
  bc: CanonicalBrowsingContext;
  /** the frame's document at collection time */
  wg: WindowGlobalParent;
}
/** A frame and its document (WindowGlobalParent) when it was chosen: null when it had none. */
export type FrameRef = { bc: CanonicalBrowsingContext; wg: WindowGlobalParent | null };
/** A scroll area of a page's frame, in the top frame's CSS pixels (scrollAreas). */
export type ScrollArea = {
  bc: CanonicalBrowsingContext;
  wg: WindowGlobalParent;
  frame: number;
  index: number;
  rect: Rect;
  current: boolean;
  chosen: boolean;
};

let registered = false;

/** Hint collections so far; a reply or an activation from an older one is ignored. */
let hintGen = 0;
/**
 * The generation of each tab's last blur (Esc). Per tab, so a content process cannot count the
 * Esc presses of other tabs.
 */
const blurGens: WeakMap<MozBrowser, number> = new WeakMap();

/**
 * The keydowns the parent let through to each document (WindowGlobalParent) since its last
 * blur (insert-focus behaviour 8), which that blur names so the frame can tell the keys it
 * handled before the blur was asked for from those it handled after.
 */
const keysSent: WeakMap<WindowGlobalParent, number> = new WeakMap();
/**
 * The live collection of each window, and of each agent tab (docs/specs/mcp-drive.md D12):
 * another window's `f` must not void a window's, and an agent's `f`, keyed by its tab's
 * <browser>, neither voids the user's hint mode in the same window nor is voided by it.
 */
const liveGen: WeakMap<object, number> = new WeakMap();

/**
 * Per browser, how its last collection's top frame ended (hintCollectReason), or "threw" when
 * its query rejected. Only read by tests, to say why a collection was empty (#605).
 */
const lastReasons: WeakMap<MozBrowser, string> = new WeakMap();

/** How long a subframe may take to answer (ms) before its targets are left out. */
const FRAME_TIMEOUT_PREF = "vimma.hints.frameTimeoutMs";
const FRAME_TIMEOUT_DEFAULT = 150;

/** The hints actor of an extension's frame in a page (docs/security/13-page-modes.md, K18). */
const FRAME_HINTS = "VimmaFrameHints";

/** The VimmaFrameHints actor of a frame's current document, or null. */
function frameHintsActorFor(bc: CanonicalBrowsingContext): JSWindowActorParent | null {
  try {
    return bc.currentWindowGlobal?.getActor(FRAME_HINTS) ?? null;
  } catch {
    return null;
  }
}

/** At most this many targets in all frames (each frame: core HINT_REPLY_MAX_TARGETS). */
const MAX_HINTS = HINT_REPLY_MAX_TARGETS;
/** At most this deep in frames. */
const MAX_FRAME_DEPTH = 8;
/** Schemes `gF` opens; the page's principal must be allowed to load them too. */
const OPENABLE = new Set(["http:", "https:", "file:"]);

const ReferrerInfo = Components.Constructor(
  "@mozilla.org/referrer-info;1",
  "nsIReferrerInfo",
  "init",
);

function offset(r: Rect, by: { x: number; y: number }): Rect {
  return { x: r.x + by.x, y: r.y + by.y, width: r.width, height: r.height };
}

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right - x >= 1 && bottom - y >= 1 ? { x, y, width: right - x, height: bottom - y } : null;
}

/**
 * `browser` still has focus, and `frame` is still its focused frame: a key pressed later goes
 * where the user typed or nowhere.
 */
function stillFocused(browser: MozBrowser, frame: CanonicalBrowsingContext) {
  return (
    Services.focus.focusedElement === browser &&
    Services.focus.focusedContentBrowsingContext === frame
  );
}

/** The browser's focused frame when it is a subframe, then its top frame. */
function framesFor(browser: MozBrowser): CanonicalBrowsingContext[] {
  const top = browser.browsingContext;
  if (!top) return [];
  const focused = Services.focus.focusedContentBrowsingContext;
  return focused && focused !== top && focused.top === top ? [focused, top] : [top];
}

/** `[scroll] step` (docs/specs/m1-actor-insert-scroll.md, "Follow-up: scroll step"). */
let step = SCROLL_STEP_DEFAULT;

export const VimmaActors = {
  /**
   * Registers the actor pair once per process; vimma.js calls this before VimmaHost.init.
   * @param parentURI  the parent actor's module, host/VimmaParent.sys.mts: it lives in
   *   host/, a higher layer that this folder does not name (ADR-026), so vimma.js passes it in
   * @throws {TypeError} unless `parentURI` is a host/ system module's chrome:// URL, before
   *   anything is registered, so a later call with the right one still registers the pair
   */
  register(parentURI: string) {
    // A wrong URL would register a parent that never loads: page reports dropped, no error.
    if (typeof parentURI !== "string" || !PARENT_URI.test(parentURI)) {
      throw new TypeError(
        `VimmaActors.register: the parent actor must be a host/ module, not ${JSON.stringify(parentURI)}`,
      );
    }
    if (registered) return;
    registered = true;
    ChromeUtils.registerWindowActor(NAME, {
      parent: { esModuleURI: parentURI },
      child: {
        esModuleURI: `${BASE}VimmaChild.sys.mjs`,
        events: {
          focusin: { capture: true },
          focusout: { capture: true },
          focus: { capture: true },
          // The window losing focus, perhaps to a frame of its own with no actor of Vimma's to
          // report that focus (an extension's menu; docs/specs/keyboard-logins.md decision 8).
          blur: { capture: true, createActor: false },
          // Counts the keys that reach the page, for a late Vimma:Blur (insert-focus
          // behaviour 8), and tells when a key's events have all come, for an early one
          // (behaviour 10). Trusted only, from outside the page, which cannot stop them.
          keydown: { capture: true, createActor: false },
          keyup: { capture: true, createActor: false },
          // Only for an editable document root; a frame never focused has no actor to ask.
          mousedown: { capture: true, createActor: false },
          // A drag and drop's end is no mouse selection (m1-copy-mode).
          dragstart: { capture: true, createActor: false },
          // Text the user puts in without a key Vimma sees as one, which makes a field the page
          // focused theirs (docs/specs/mcp-drive.md D13): an IME's composition, a drop from
          // another application, and what an editor gets typed, composed, pasted or dropped.
          compositionstart: { capture: true, createActor: false },
          drop: { capture: true, createActor: false },
          beforeinput: { capture: true, createActor: false },
          // pdf.js's viewer, once it has a document and once its pages are laid out
          // (docs/specs/pdf-mode.md decisions 2 and 20): chrome-only events, which only pdf.js
          // sends. The first lets the viewer take the theme before its pages are drawn.
          documentloaded: {},
          pagesloaded: {},
          // An agent's step still to run when its page is hidden is skipped then, while the
          // child can still tell the parent (issue #1028). The system group: the page cannot
          // stop it.
          pagehide: { mozSystemGroup: true, createActor: false },
          // Whether a wheel has reached the page, and whether the page cancelled it, for the
          // labels after a wheel (m1-hints, issue #1375). The system group runs after the
          // page's listeners; passive, as a listener that may cancel a wheel makes APZ wait
          // for the page before it scrolls.
          wheel: { mozSystemGroup: true, passive: true, createActor: false },
          // macOS only: a suggestion key's keypress, before the focused field runs Cocoa's key
          // binding on it (VimmaChild, "keypress"). The field's handler is in the system
          // group: an <input>'s or <textarea>'s on the field in the bubble phase
          // (TextInputListener), a contenteditable's at capture on the target these listeners
          // are on, added after them (EditorEventListener). So this one is at capture too.
          ...(MAC ? { keypress: { capture: true, mozSystemGroup: true, createActor: false } } : {}),
        },
      },
      allFrames: true,
      // The start page (start/start.html) loads in the parent process; it needs the actor
      // for normal mode like any page. A view-source: page (`gf`, View Page Source) is
      // Firefox's own rendering of a source as inert markup: no page script runs in it, and web
      // content cannot navigate to it (URI_DANGEROUS_TO_LOAD, nsViewSourceHandler.cpp).
      matches: [
        "http://*/*",
        "https://*/*",
        "file:///*",
        "about:*",
        "view-source:*",
        START_PAGE_MATCH,
      ],
      messageManagerGroups: ["browsers"],
      // The child only reports focus, scrolls its own page and answers about its own text; the
      // parent trusts nothing but a descriptor, which at worst flips that tab's mode, and
      // checks every other reply (core parseHintReply, parseGrepReply).
      safeForUntrustedWebProcess: true,
    });
    // An extension's frame embedded in a page gets hints of its own, from an actor that answers
    // two queries and sends nothing (keyboard-logins decision 9, K18). No parent module: only
    // the parent asks. Safe for an untrusted web process because such a frame loads in the
    // embedding page's process (ProcessIsolation.cpp), and the parent checks its reply whole.
    ChromeUtils.registerWindowActor(FRAME_HINTS, {
      child: { esModuleURI: `${BASE}VimmaFrameHintsChild.sys.mjs` },
      allFrames: true,
      matches: ["moz-extension://*/*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
  },

  /** Whether the browser's page has our actor (else the host keeps it in insert). */
  has(browser: MozBrowser) {
    return !!actorFor(browser.browsingContext);
  },

  /**
   * The j/k/h/l step in CSS pixels, from config.toml's `[scroll] step`; it applies from the next
   * scroll in every tab. A value config.toml could not set keeps the default.
   */
  setScrollStep(next: number) {
    step = scrollStep(next);
  },

  /**
   * Scrolls the focused frame, or the top frame if the focused one has nothing to scroll.
   * @param options  `instant`: no smooth scroll; `top`: the top frame's scroller only, whatever
   *   frame has focus (an agent's tab, docs/specs/mcp-drive.md D8)
   * @returns whether a frame had something to scroll
   */
  async scroll(
    browser: MozBrowser,
    kind: ScrollKind,
    count = 1,
    { instant = false, top = false }: { instant?: boolean; top?: boolean } = {},
  ): Promise<boolean> {
    const frames = top ? [browser.browsingContext] : framesFor(browser);
    for (const bc of frames) {
      if (await actorFor(bc)?.sendQuery("Vimma:Scroll", { kind, count, instant, step }))
        return true;
    }
    return false;
  },

  /**
   * The browsing context ids of the frames the scroll keys try, in order (framesFor): the
   * focused subframe, then the top frame.
   */
  scrollFrameOrder(browser: MozBrowser): number[] {
    return framesFor(browser).map((bc) => bc.id);
  },

  /**
   * The scroll areas of the page in `browser` and its frames (docs/specs/scroll-area.md), in
   * the top frame's CSS pixels: each frame's child finds its own, and the parent offsets and
   * clips them by the frame rects their embedders report, as collectHints does. Replies are
   * from content processes: a malformed one, or one that comes too late, drops that frame.
   * `index` is the area's place in its frame's own list, for pickScrollArea.
   */
  async scrollAreas(browser: MozBrowser): Promise<{ viewport: Rect | null; areas: ScrollArea[] }> {
    let viewport: Rect | null = null;
    const out: ScrollArea[] = [];
    const frameTimeout = Services.prefs.getIntPref(FRAME_TIMEOUT_PREF, FRAME_TIMEOUT_DEFAULT);
    /** Each frame at most once, whatever its embedder reports. */
    const visited = new Set();
    /**
     * @param clip  the frame's viewport in top-frame pixels, clipped by its ancestors
     * @param origin  its viewport origin in top-frame pixels
     */
    const visit = async (
      bc: CanonicalBrowsingContext,
      clip: Rect,
      origin: { x: number; y: number },
      depth: number,
    ) => {
      if (visited.has(bc.id)) return;
      visited.add(bc.id);
      const wg = bc.currentWindowGlobal;
      const actor = actorFor(bc);
      if (!wg || !actor) return;
      let raw: unknown;
      let timer: number | undefined;
      try {
        const late: Promise<null> = new Promise((resolve) => {
          timer = setTimeout(resolve, depth === 0 ? HINT_TOP_TIMEOUT_MS : frameTimeout, null);
        });
        raw = await Promise.race([actor.sendQuery("Vimma:ScrollAreas"), late]);
      } catch {
        return; // the frame navigated or its process went away
      } finally {
        clearTimeout(timer);
      }
      // From a content process, which may be compromised: a fresh, checked copy or nothing.
      const reply = parseScrollAreasReply(raw);
      if (!reply || bc.currentWindowGlobal !== wg) return;
      if (depth === 0) viewport = reply.viewport;
      reply.areas.forEach((a, index) => {
        const rect = intersect(offset(a.rect, origin), clip);
        if (rect)
          out.push({ bc, wg, frame: bc.id, index, rect, current: a.current, chosen: a.chosen });
      });
      if (depth >= MAX_FRAME_DEPTH) return;
      await Promise.all(
        reply.frames.map((f) => {
          // Only a frame this document embeds: a content process names no other.
          const child = bc.children.find((c) => c.id === f.id);
          if (!child) return null;
          const rect = offset(f.rect, origin);
          const clipped = intersect(rect, clip);
          return clipped && visit(child, clipped, { x: rect.x, y: rect.y }, depth + 1);
        }),
      );
    };
    const top = browser.browsingContext;
    if (top) {
      await visit(top, { x: 0, y: 0, width: Infinity, height: Infinity }, { x: 0, y: 0 }, 0);
    }
    return { viewport, areas: out };
  },

  /**
   * Makes area `index` of the frame's document the one the scroll keys move, while the frame
   * still shows that document (docs/specs/scroll-area.md).
   * @returns whether an area is chosen there (false: the default rule's own area), null when it
   *   did not happen
   */
  async pickScrollArea(
    bc: CanonicalBrowsingContext,
    wg: WindowGlobalParent,
    index: number,
  ): Promise<boolean | null> {
    if (bc.currentWindowGlobal !== wg) return null;
    // Bounded like the areas' query: the scroll keys after `gs` wait for this answer, so a
    // frame that never gives one must not hold them (scroll-area-ops.mts).
    const ms = bc.parent
      ? Services.prefs.getIntPref(FRAME_TIMEOUT_PREF, FRAME_TIMEOUT_DEFAULT)
      : HINT_TOP_TIMEOUT_MS;
    let timer: number | undefined;
    try {
      const late: Promise<null> = new Promise((resolve) => {
        timer = setTimeout(resolve, ms, null);
      });
      const query = actorFor(bc)?.sendQuery("Vimma:ScrollAreaPick", { index });
      const reply = await Promise.race([query, late]);
      return typeof reply === "boolean" ? reply : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Ends the scroll area choice held in the document `wg`, if it is still shown. Only that
   * document's existing actor hears of it: no other frame is messaged, and none gets an actor
   * for it.
   */
  clearScrollArea(wg: WindowGlobalParent) {
    if (wg.browsingContext?.currentWindowGlobal !== wg) return;
    try {
      wg.getExistingActor(NAME)?.sendAsyncMessage("Vimma:ScrollAreaClear");
    } catch {
      // The document went away: nothing of its choice is left.
    }
  },

  /**
   * Resolves once the page in `browser` has painted at the size it is sent after this question
   * (VimmaChild, #painted), or at once when it has no actor (docs/specs/private-swap-macos.md,
   * #773). Nothing comes back but the reply itself, and the caller bounds the wait.
   */
  async painted(browser: MozBrowser): Promise<void> {
    try {
      await actorFor(browser.browsingContext)?.sendQuery("Vimma:Painted");
    } catch {
      // The page went away or navigated: nothing of it is left to wait for.
    }
  },

  /**
   * How far the top frame is scrolled down, from 0 to 1 (docs/specs/mcp-drive.md D16). The
   * page's child answers, so the number is checked here.
   */
  async scrollFraction(browser: MozBrowser): Promise<number> {
    try {
      const y = await actorFor(browser.browsingContext)?.sendQuery("Vimma:ScrollFraction");
      return typeof y === "number" && Number.isFinite(y) ? Math.min(1, Math.max(0, y)) : 0;
    } catch {
      return 0;
    }
  },

  /**
   * Runs a text-field command (ctrl+w, ctrl+u, ctrl+h; docs/specs/key-handling-batch.md § 2)
   * in the focused frame, on its focused text field, if any. INSERT_ENTER (ctrl+j, ctrl+m) is
   * an Enter pressed here in the parent, which Firefox routes to the page's focused element as
   * it does a keyboard's.
   * @param command  one of core INSERT_EDIT_COMMANDS, or INSERT_ENTER
   * @param still  the caller's own check, made again just before an Enter
   */
  edit(browser: MozBrowser, command: string, still: () => boolean = () => true) {
    if (command === INSERT_ENTER) {
      // The frame focused now: a page that moves focus (into another frame) in the time before
      // the Enter gets none, rather than an Enter where the user did not type.
      const frame = Services.focus.focusedContentBrowsingContext;
      const win = browser.ownerDocument?.defaultView;
      if (!win || !frame) return;
      pressKeyLater(win, "Enter", () => stillFocused(browser, frame) && still());
      return;
    }
    actorFor(framesFor(browser)[0])?.sendAsyncMessage("Vimma:Edit", { command });
  },

  /**
   * ctrl+n or ctrl+p after the page left it alone (docs/specs/page-suggestions.md): asks the
   * focused frame whether its field's suggestion list is open, and if so presses ArrowDown or
   * ArrowUp there, from the parent, so the page gets a trusted key. The frame focused now: one
   * that loses focus before the press gets none.
   * @param actionId  page.suggestion_next or page.suggestion_prev
   * @param still  the caller's own check, made again just before the press
   * @returns whether a list was open; false means the caller falls back
   */
  async suggestion(
    browser: MozBrowser,
    actionId: string,
    still: () => boolean = () => true,
  ): Promise<boolean> {
    const frame = Services.focus.focusedContentBrowsingContext;
    const win = browser.ownerDocument?.defaultView;
    if (!win || !frame || frame.top !== browser.browsingContext) return false;
    let open = false;
    try {
      // The child answers one boolean; anything else from a compromised process is "no list".
      open = (await actorFor(frame)?.sendQuery("Vimma:SuggestionsOpen")) === true;
    } catch {
      // The frame went away (navigation): no list.
    }
    const step = suggestionStep(actionId, open);
    if (step.kind !== "press") return false;
    pressKeyLater(win, step.key, () => stillFocused(browser, frame) && still());
    return true;
  },

  /**
   * The top frame's selected text, at most `max` characters, or null (an agent's read,
   * docs/specs/vimma-mcp.md decision 4).
   */
  async selection(browser: MozBrowser, max: number): Promise<string | null> {
    try {
      const text = await actorFor(browser.browsingContext)?.sendQuery("Vimma:Selection", { max });
      return typeof text === "string" && text ? text : null;
    } catch {
      return null;
    }
  },

  /**
   * A keydown is on its way to `browser`'s focused frame: chrome left it alone, so Firefox
   * passes it to the page once chrome's handlers are done.
   */
  keySent(browser: MozBrowser) {
    const wg = framesFor(browser)[0]?.currentWindowGlobal;
    // A page of the parent process (the start page) has had the key already, in order with
    // the blur: no count, and its blur falls back to a plain one.
    if (wg && !wg.isInProcess) keysSent.set(wg, (keysSent.get(wg) ?? 0) + 1);
  },

  /**
   * Asks the focused frame to report its focused element again, as a focusin: the page focused
   * it while the hold of Esc set its report aside, and a key the user then pressed into the page
   * ended the hold (docs/specs/insert-focus.md, behaviour 13).
   */
  reportFocus(browser: MozBrowser) {
    actorFor(framesFor(browser)[0])?.sendAsyncMessage("Vimma:ReportFocus");
  },

  /**
   * Blurs the focused element of the focused frame (Esc in insert). Each blur has a new
   * generation, which the frame's later focus reports carry.
   * @returns the document the blur went to and its generation
   */
  blur(browser: MozBrowser): { windowId: number; gen: number } | null {
    const bc = framesFor(browser)[0];
    // An actor is its document's: a frame with one has a document.
    const wg = bc?.currentWindowGlobal;
    const actor = actorFor(bc);
    if (!wg || !actor) return null;
    const gen = (blurGens.get(browser) ?? 0) + 1;
    blurGens.set(browser, gen);
    const keys = wg.isInProcess ? undefined : (keysSent.get(wg) ?? 0);
    keysSent.delete(wg);
    actor.sendAsyncMessage("Vimma:Blur", { gen, keys });
    return { windowId: wg.innerWindowId, gen };
  },

  /** Test-only: the content-side time of the last collectHints, summed over frames, in ms. */
  _lastCollectMs: 0,

  /**
   * Test-only: why the last collectHints of this browser's top frame returned what it did.
   */
  lastCollectReason(browser: MozBrowser): string {
    return lastReasons.get(browser) ?? "never-collected";
  },

  /**
   * The hint targets on screen in the browser's page and its frames (m1-hints), in the top
   * frame's CSS pixels. Each frame's child collects its own; frames from other origins are
   * other processes, so the parent merges them, offset by the frame rects their embedder
   * reported and clipped to them. Replies are from content processes and checked like any
   * other message: a malformed one drops that frame.
   * @param action "hint.follow", "hint.follow_new_tab" or "hint.follow_new_tab_fg"
   *   (links only) or "hint.element"
   *   (text blocks, docs/specs/element-focus.md)
   * @param options  `filterTexts`: the user's hint session with text filtering
   *   (docs/specs/hint-text-filter.md decision 6): each target with its text, but those of an
   *   extension's frame (decision 17); `agent`: an
   *   agent's `f` in its tab (docs/specs/mcp-drive.md D12): links only, each with its text, live
   *   per tab, not per window; `hint.hover` collects what can be hovered (docs/specs/hover.md);
   *   with `elements`, an agent's `vimma_elements`
   *   (docs/specs/mcp-forms.md F2): every kind but blocks, disabled controls too, each
   *   described, kept apart from the user's; with `hoverToo` also what only hovering does
   *   something with (docs/specs/hover.md decision 10), and with `regionsToo` the regions on
   *   screen (docs/specs/agent-browser-parity-2.md behaviour 12); `extensionFrames`: the user's login key
   *   on a password manager's list (docs/specs/keyboard-logins.md, behaviour 18, decision 24):
   *   the targets of these extension frames only (by browsing context id), each while it shows
   *   the document that was checked, none of the page's; `offscreen`, with `elements`: filled
   *   with the sum of each listed frame's off-screen count (agent-browser-parity behaviour 8);
   *   `probe`, with `elements`: an agent's `vimma_wait` (agent-browser-parity behaviour 10), which
   *   reaches the frames a list reaches but keeps nothing in them, voids no other collection and
   *   is voided by none, and counts nothing off screen
   */
  async collectHints(
    browser: MozBrowser,
    action: string,
    {
      agent = false,
      elements = false,
      hoverToo = false,
      regionsToo = false,
      extensionFrames,
      filterTexts = false,
      offscreen,
      alike,
      probe = false,
      query: listQuery,
      kinds,
      also,
      keep,
      held,
    }: {
      agent?: boolean;
      elements?: boolean;
      hoverToo?: boolean;
      regionsToo?: boolean;
      extensionFrames?: ReadonlyMap<number, WindowGlobalParent>;
      filterTexts?: boolean;
      offscreen?: OffscreenCount;
      /**
       * An agent's list: filled with how many nameless elements the listed frames left out past
       * the cap of their run (m1-hints, "Follow-up: parts of a listening container").
       */
      alike?: { count: number };
      probe?: boolean;
      /** An agent's list: its query, which reaches the whole page, and its kinds (P14). */
      query?: string;
      kinds?: readonly string[];
      /**
       * A list that resolves a fill's matches (docs/specs/agent-act-by-match.md behaviour 12):
       * the further matches' words and kinds, searched for as the query is.
       */
      also?: readonly { query: string; kinds: readonly string[] }[];
      /**
       * An agent's list: the generation of the collection its current labels name, which each
       * frame keeps beside the new one (agent-browser-parity P14, since changed).
       */
      keep?: number;
      /**
       * An agent's list: set to whether its top frame answered this collection, and whether
       * every frame that answered still holds the collection of `keep` (P14, since changed);
       * `missed` once a frame below the top was asked and gave no usable answer, which leaves a
       * match's search incomplete (docs/specs/agent-act-by-match.md behaviour 7).
       */
      held?: { answered: boolean; kept: boolean; missed?: boolean };
    } = {},
  ): Promise<HintTarget[]> {
    const gen = ++hintGen;
    // A <browser>'s document has no view only once its window has closed, where liveGen.set
    // throws: the collection fails, as before the type said so.
    // A probe is its own: a list in progress on the same tab must not lose to it.
    const key =
      agent && elements && probe
        ? {}
        : agent
          ? browser
          : (browser.ownerDocument.defaultView as Window);
    liveGen.set(key, gen);
    const live = () => liveGen.get(key) === gen;
    const frameTimeout = Services.prefs.getIntPref(FRAME_TIMEOUT_PREF, FRAME_TIMEOUT_DEFAULT);
    const agentDeadline = Date.now() + HINT_AGENT_FRAMES_MS;
    /** How long the frame at `depth` may take, from now. */
    const timeoutAt = (depth: number) => {
      if (agent) return Math.max(0, agentDeadline - Date.now());
      return depth === 0 ? HINT_TOP_TIMEOUT_MS : frameTimeout;
    };
    /** Each frame at most once, whatever its embedder reports. */
    const visited = new Set();
    const linksOnly =
      (agent && !elements) ||
      action === "hint.follow_new_tab" ||
      action === "hint.follow_new_tab_fg" ||
      action === "hint.show_target" ||
      action === "hint.copy_target";
    const blocks = !agent && action === "hint.element";
    const hover = !agent && action === "hint.hover";
    const texts = agent && !elements;
    // agent-browser-parity P14: an agent's list asked with a query, not a wait's look.
    const whole = agent && elements && !probe && listQuery !== undefined;
    // The user's own collection only: an agent's hints keep their labels (decision 3).
    // The login key's list labels only an extension frame's targets: no page text is wanted.
    const filter = filterTexts && !agent && !extensionFrames;
    // An extension's frame in the page is asked only for the user's own `f`: never for an
    // agent's collection (M92), nor for an action that needs an address or a text, which never
    // leave that frame (keyboard-logins I9, G9).
    const frameHints = !agent && action === "hint.follow";
    const out: HintTarget[] = [];
    let ms = 0;
    /**
     * The targets of an extension's frame, through its own actor, checked whole by
     * parseFrameHintsReply; frames inside it get no labels (keyboard-logins G6).
     */
    const visitExtensionFrame = async (
      bc: CanonicalBrowsingContext,
      wg: WindowGlobalParent | null,
      frame: Rect,
      origin: { x: number; y: number },
    ) => {
      const actor = frameHintsActorFor(bc);
      if (!actor || !wg) return;
      let timer: number | undefined;
      let raw: unknown;
      try {
        const late: Promise<null> = new Promise((resolve) => {
          timer = setTimeout(resolve, frameTimeout, null);
        });
        raw = await Promise.race([actor.sendQuery("VimmaFrameHints:Collect", { gen }), late]);
      } catch {
        return; // the frame navigated or its process went away
      } finally {
        clearTimeout(timer);
      }
      const reply = parseFrameHintsReply(raw);
      if (!reply || !live() || bc.currentWindowGlobal !== wg) return;
      ms += reply.ms;
      for (const t of reply.targets) {
        if (out.length >= MAX_HINTS) break;
        const rect = intersect(offset(t.rect, origin), frame);
        if (!rect) continue;
        out.push({ gen, bc, wg, id: t.id, kind: t.kind, rect, frameHints: true });
      }
    };
    /**
     * @param frame the frame's viewport in top-frame pixels, as clipped by its ancestors
     * @param origin the frame's viewport origin in top-frame pixels
     */
    const visit = async (
      bc: CanonicalBrowsingContext,
      frame: Rect,
      origin: { x: number; y: number },
      depth: number,
    ) => {
      if (visited.has(bc.id)) return;
      visited.add(bc.id);
      const wg = bc.currentWindowGlobal;
      let raw: unknown;
      let timer: number | undefined;
      const actor = actorFor(bc);
      const queried = !!actor;
      if (!actor && depth > 0 && frameHints && isEmbeddedExtensionFrame(bc)) {
        // The document the login key checked is the manager's: one the page navigated the
        // frame to since is anyone's.
        if (!extensionFrames || extensionFrames.get(bc.id) === wg) {
          await visitExtensionFrame(bc, wg, frame, origin);
        }
        return;
      }
      try {
        // A busy or hung frame (its process spinning) must not hold up the others' labels.
        const late: Promise<null> = new Promise((resolve) => {
          timer = setTimeout(resolve, timeoutAt(depth), null);
        });
        const query = actor?.sendQuery("Vimma:CollectHints", {
          gen,
          linksOnly,
          blocks,
          texts,
          elements: agent && elements,
          hover,
          ...(agent && elements && hoverToo ? { hoverToo: true } : {}),
          ...(agent && elements && !probe && regionsToo ? { regionsToo: true } : {}),
          ...(agent && elements && probe ? { probe: true } : {}),
          ...(agent && elements && !probe && keep !== undefined ? { keep } : {}),
          ...(whole ? { query: listQuery, ...(kinds ? { kinds: [...kinds] } : {}) } : {}),
          ...(whole && also?.length
            ? { also: also.map((t) => ({ query: t.query, kinds: [...t.kinds] })) }
            : {}),
          ...(filter ? { filterTexts: true } : {}),
        });
        raw = await Promise.race([query, late]);
      } catch {
        if (depth === 0) lastReasons.set(browser, "threw");
        else if (held) held.missed = true;
        return; // the frame navigated or its process went away
      } finally {
        clearTimeout(timer);
      }
      // From a content process, which may be compromised: a fresh, checked copy or nothing.
      const reply = parseHintReply(raw, {
        blocks,
        texts,
        elements: agent && elements,
        hover,
        filterTexts: filter,
        whole,
      });
      if (depth === 0) {
        lastReasons.set(browser, hintCollectReason({ queried, raw, reply, live: live() }));
      }
      // A reply came from the actor of `wg`'s document, so there is one.
      if (!reply || !wg || !live()) {
        // A frame with no actor to ask (no Vimma document in it) is not one that failed to answer.
        if (depth > 0 && held && queried) held.missed = true;
        return;
      }
      if (held) {
        if (depth === 0) held.answered = true;
        if (!reply.kept) held.kept = false;
      }
      ms += reply.ms;
      if (offscreen && reply.offscreen) {
        offscreen.above += reply.offscreen.above;
        offscreen.below += reply.offscreen.below;
        if (reply.offscreen.capped) offscreen.capped = true;
      }
      if (alike && reply.alike) alike.count += reply.alike;
      // The login key's labels are the list's alone: the page is visited only for its frames.
      for (const t of extensionFrames ? [] : reply.targets) {
        if (out.length >= MAX_HINTS) break;
        // A query's match off screen (P14) is outside its frame's viewport by definition: its
        // box is kept as it is, for its order among the matches.
        const rect = t.offscreen
          ? offset(t.rect, origin)
          : intersect(offset(t.rect, origin), frame);
        if (!rect) continue;
        const target: HintTarget = { gen, bc, wg, id: t.id, kind: t.kind, href: t.href, rect };
        if (t.offscreen) target.offscreen = true;
        if (texts || filter) target.text = t.text ?? "";
        if (t.agent) {
          target.info = t.agent;
          const form = t.agent.form === undefined ? undefined : reply.forms?.[t.agent.form];
          if (form) target.form = { key: `${bc.id}:${t.agent.form}`, ...form };
        }
        if (t.box) {
          const box = intersect(offset(t.box, origin), frame);
          if (!box) continue;
          target.blockKind = t.blockKind;
          target.box = box;
        }
        out.push(target);
      }
      // The frames it names are its document's: once the frame shows another, none of them.
      if (depth >= MAX_FRAME_DEPTH || bc.currentWindowGlobal !== wg) return;
      const children = reply.frames.map((f) => {
        // Only a frame this document embeds: a content process names no other.
        const child = bc.children.find((c) => c.id === f.id);
        if (!child) return null;
        const rect = offset(f.rect, origin);
        const clipped = intersect(rect, frame);
        return clipped && visit(child, clipped, { x: rect.x, y: rect.y }, depth + 1);
      });
      await Promise.all(children);
    };
    // A browser without a frame loader has no context, and visit's first read throws on it: the
    // collection fails, as before the type said so.
    const top = browser.browsingContext as CanonicalBrowsingContext;
    const all = { x: 0, y: 0, width: Infinity, height: Infinity };
    await visit(top, all, { x: 0, y: 0 }, 0);
    this._lastCollectMs = ms;
    return live() ? out : [];
  },

  /**
   * A wheel over the page while the labels of collection `gen` show (m1-hints, issue #1337):
   * resolves once the scroll it started has ended, true unless the top frame says that none of
   * its targets moved (VimmaChild `Vimma:HintsMoved`). The reply is from a content process:
   * only `false` keeps the labels, and a frame that gave no answer within HINT_TOP_TIMEOUT_MS,
   * went away or threw counts as moved, so the labels are collected again as before.
   * @param gen  the collection whose labels show
   * @param wheel  its point in the page's CSS pixels, its deltas, whether shift was down, and
   *   whether ctrl, alt or meta was (the child tells from these whether it can scroll)
   */
  async hintsMoved(
    browser: MozBrowser,
    gen: number,
    wheel: { x: number; y: number; dx: number; dy: number; shift: boolean; other: boolean },
  ): Promise<boolean> {
    const actor = actorFor(browser.browsingContext);
    if (!actor) return true;
    let timer: number | undefined;
    try {
      const late: Promise<true> = new Promise((resolve) => {
        timer = setTimeout(resolve, HINT_TOP_TIMEOUT_MS, true);
      });
      const { x, y, dx, dy, shift, other } = wheel;
      const query = actor.sendQuery("Vimma:HintsMoved", { gen, x, y, dx, dy, shift, other });
      return (await Promise.race([query, late])) !== false;
    } catch {
      return true;
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Follows a target in its own frame: a click, or focus for a text field.
   */
  activateHint(target: HintTarget) {
    if (target.bc.currentWindowGlobal !== target.wg) return;
    // The user's own step through their hints: a submission it causes is theirs (mcp-forms F16).
    const id = target.bc.top?.browserId;
    if (id) forgetMark(id);
    if (target.frameHints) {
      frameHintsActorFor(target.bc)
        ?.sendQuery("VimmaFrameHints:Press", { gen: target.gen, id: target.id })
        .catch(() => {});
      return;
    }
    actorFor(target.bc)
      ?.sendQuery("Vimma:ActivateHint", { gen: target.gen, id: target.id })
      .catch(() => {});
  },

  /**
   * Hovers a target of the user's `gh` collection (docs/specs/hover.md): its frame locks `:hover`
   * on it and sends the pointer's events, trusted, as the user's. HoverOps then has the frames
   * around it lock their `<iframe>` chains (hoverEmbedders, decision 12). Resolves the
   * element's text for the status bar, or null when the frame did not hover it.
   */
  async hover(target: HintTarget): Promise<{ text: string } | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return null;
    const actor = actorFor(target.bc);
    if (!actor) return null;
    let raw: unknown;
    try {
      raw = await actor.sendQuery("Vimma:Hover", { op: "hover", gen: target.gen, id: target.id });
    } catch {
      return null; // the frame navigated or its process went away
    }
    // From a content process, which may be compromised: a checked copy, its text cleaned.
    const reply = parseHoverReply(raw);
    if (!reply?.hovered || target.bc.currentWindowGlobal !== target.wg) return null;
    return { text: reply.text };
  },

  /**
   * Ends the hover the user's `gh` began in frame `bc` while it shows document `wg`, and the
   * locks of the frames around it. A frame showing another document by now has no hover of ours.
   */
  releaseHover(bc: CanonicalBrowsingContext, wg: WindowGlobalParent) {
    if (bc.currentWindowGlobal === wg) {
      actorFor(bc)
        ?.sendQuery("Vimma:Hover", { op: "release" })
        .catch(() => {});
    }
    this.hoverEmbedders(bc, "release");
  },

  /**
   * Has each frame around `bc` lock (or release) its `<iframe>` element's chain for the hover in
   * `bc` (docs/specs/hover.md decision 12).
   */
  hoverEmbedders(bc: CanonicalBrowsingContext, op: "lock" | "release") {
    for (let child = bc, parent = bc.parent; parent; child = parent, parent = parent.parent) {
      try {
        actorFor(parent)?.sendAsyncMessage("Vimma:HoverEmbedder", { op, frame: child.id });
      } catch {
        // That frame's document went away, and its locks with it.
      }
    }
  },

  /**
   * Opens a link target in a new tab next to the browser's, in its container, as the page
   * itself would load it: the page's principal triggers the load, so a page cannot open what it
   * could not link to. `background` is passed to openLinkIn either way, so
   * browser.tabs.loadInBackground never decides (docs/specs/follow-link-switch.md decision 5). A
   * foreground tab is opened selected rather than selected afterwards: its TabOpen and TabSelect
   * in one task make it a new tab in a split, shown alone beside it, or in the focused pane with
   * `[panes] new_tab = "pane"` (decision 4; docs/specs/new-tab-in-split.md).
   * @returns `opened`; `refused` for a link it will not open, which the caller says so about; or
   *   `gone` when the target's document is no longer the frame's, and there is nothing to say
   */
  openInNewTab(
    browser: MozBrowser,
    target: HintTarget,
    { background }: { background: boolean },
  ): "opened" | "refused" | "gone" {
    const wg = target.bc.currentWindowGlobal;
    if (wg !== target.wg) return "gone";
    if (target.kind !== "link" || !target.href) return "refused";
    const url = URL.parse(target.href);
    if (!url || !OPENABLE.has(url.protocol)) return "refused";
    const principal = wg.documentPrincipal;
    try {
      Services.scriptSecurityManager.checkLoadURIWithPrincipal(
        principal,
        url.URI,
        Ci.nsIScriptSecurityManager.DISALLOW_INHERIT_PRINCIPAL,
      );
    } catch {
      return "refused";
    }
    // Its document's view: ownerGlobal reads undefined from this module.
    const view: Window | null = browser.ownerDocument.defaultView;
    // A tab's <browser> is in a browser window; once that has closed there is no view, and the
    // read of gBrowser below throws, as before the type said so.
    const win = view as BrowserWindow;
    const tab = win.gBrowser.getTabForBrowser(browser);
    win.openLinkIn(url.href, "tab", {
      inBackground: background,
      relatedToCurrent: true,
      userContextId: tab?.userContextId ?? 0,
      triggeringPrincipal: principal,
      originPrincipal: principal,
      originStoragePrincipal: wg.documentStoragePrincipal,
      triggeringRemoteType: wg.domProcess?.remoteType,
      referrerInfo: new ReferrerInfo(Ci.nsIReferrerInfo.EMPTY, true, wg.documentURI),
    });
    return "opened";
  },

  /**
   * Loads a link target's href in `browser` itself, as the page would load it: the page's
   * principal triggers the load and no event fires on the link, so no page handler runs (an
   * agent's follow, docs/specs/mcp-drive.md D12). It sends no referrer: the child does not
   * report the page's referrer policy or the link's `rel`, and none is the strictest of them.
   * The caller checked the scheme, the document and checkLoadURIWithPrincipal.
   * @param uri  the target's href
   */
  loadLink(browser: MozBrowser, target: HintTarget, uri: nsIURI) {
    const wg = target.wg;
    browser.loadURI(uri, {
      triggeringPrincipal: wg.documentPrincipal,
      referrerInfo: new ReferrerInfo(Ci.nsIReferrerInfo.NO_REFERRER, false, wg.documentURI),
    });
  },

  /**
   * Drops the window's collection in flight (Esc, tab switch): its reply is ignored.
   */
  cancelHints(win: Window) {
    liveGen.delete(win);
  },

  /**
   * `i`: focuses the text field the user was last in, if its frame still shows the same
   * document and still has it, else the first visible text field in the top frame. Only a frame
   * of this tab is asked, and only the document that reported the field (a frame that has since
   * loaded another page, perhaps from another site, is not).
   * @param last the frame and its document's inner window ID
   */
  async focusInput(
    browser: MozBrowser,
    last?: { frame: CanonicalBrowsingContext | null; windowId: number },
  ) {
    const top = browser.browsingContext;
    const frame = last?.frame;
    if (
      frame &&
      !frame.isDiscarded &&
      frame.top === top &&
      frame.currentWindowGlobal?.innerWindowId === last.windowId
    ) {
      try {
        if (await actorFor(frame)?.sendQuery("Vimma:FocusLast")) return;
      } catch {
        // The frame navigated or closed while asked: the top frame's first field it is.
      }
    }
    actorFor(top)?.sendAsyncMessage("Vimma:FocusInput");
  },

  /**
   * Focuses the visible text field a count picks in the top frame (`gi`, `3gi`).
   * @returns whether one took focus
   */
  async focusNthInput(browser: MozBrowser, count?: number): Promise<boolean> {
    try {
      return !!(await actorFor(browser.browsingContext)?.sendQuery("Vimma:FocusInput", { count }));
    } catch {
      return false;
    }
  },

  /**
   * The top frame's scroll position (where `/` started, spec m1-find), or null.
   */
  async scrollPosition(browser: MozBrowser): Promise<{ x: number; y: number } | null> {
    try {
      return parseScrollPosition(
        await actorFor(browser.browsingContext)?.sendQuery("Vimma:ScrollPosition"),
      );
    } catch {
      return null;
    }
  },

  /**
   * Makes the next find start where Vim's would (spec m1-find): at a selection still on screen,
   * else at the top of the viewport, not at the document's first match.
   * @returns resolves once the anchor is set (or could not be)
   */
  async findAnchor(browser: MozBrowser): Promise<void> {
    try {
      await actorFor(browser.browsingContext)?.sendQuery("Vimma:FindAnchor");
    } catch {
      // the page went away: its next find starts where Firefox's would
    }
  },

  /**
   * Tells every frame of `browser` that a find step starts (a search, `n` or `N`): the finder
   * may focus a text field it matches in again, even one whose focus an earlier step gave back
   * (VimmaChild #focusedByFind, #442). Sent before the step's own Finder messages, on the same
   * channel per frame, so each frame gets it first.
   */
  findStep(browser: MozBrowser) {
    for (const bc of browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? []) {
      actorFor(bc)?.sendAsyncMessage("Vimma:FindStep");
    }
  },

  /**
   * Tells the frame a find bar closed on that the close is through (VimmaChild #findClosed).
   * Sent after the find bar's close(), so the frame gets it after the finder's own messages.
   * @param bc  the frame the finder sent its close to
   */
  findClosed(bc: CanonicalBrowsingContext | null) {
    actorFor(bc)?.sendAsyncMessage("Vimma:FindClosed");
  },

  /**
   * Scrolls the top frame back to a position from `scrollPosition` (Esc in a find).
   */
  scrollTo(browser: MozBrowser, at: { x: number; y: number }) {
    actorFor(browser.browsingContext)?.sendAsyncMessage("Vimma:ScrollTo", at);
  },

  /**
   * A browser's frames for live grep (docs/specs/live-grep.md decision 12): its browsing
   * contexts in tree order, skipping those under a hidden embedder, as
   * FinderParent.gatherBrowsingContexts does.
   * At most `max` frames; `cut` says some were left out.
   */
  grepFrames(
    browser: MozBrowser,
    max: number,
  ): { frames: CanonicalBrowsingContext[]; cut: boolean } {
    const out: CanonicalBrowsingContext[] = [];
    let cut = false;
    const gather = (bc: CanonicalBrowsingContext | null, depth: number) => {
      if (!bc || bc.isUnderHiddenEmbedderElement || depth > MAX_FRAME_DEPTH) return;
      if (out.length >= max) {
        cut = true;
        return;
      }
      out.push(bc);
      for (const child of bc.children) gather(child, depth + 1);
    };
    gather(browser.browsingContext, 0);
    return { frames: out, cut };
  },

  /**
   * One live grep message (`Vimma:Grep`, `Vimma:GrepPreview`, `Vimma:GrepJump`,
   * `Vimma:GrepEnd`) to a frame's current document. The raw reply, unchecked: the caller
   * parses it (core grep.ts). Null when the frame has no actor, went away, or did not answer
   * within `ms`.
   */
  async grepAsk(
    bc: CanonicalBrowsingContext,
    name: string,
    data: GrepAsk,
    ms: number,
  ): Promise<unknown> {
    let timer: number | undefined;
    try {
      const query = actorFor(bc)?.sendQuery(name, data);
      if (!query) return null;
      const late: Promise<null> = new Promise((resolve) => {
        timer = setTimeout(resolve, ms, null);
      });
      return await Promise.race([query, late]);
    } catch {
      return null; // the frame navigated or its process went away
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Element focus (docs/specs/element-focus.md): one `Vimma:Block` op in the frame of a block,
   * for the collection `gen`. The reply is from a content process and checked (core
   * parseBlockReply): null for none, a malformed one, or a frame that since shows another
   * document.
   * @param frame  the frame and its document when the block was chosen
   * @param extra  the op's own fields (`id`, `count`, `line`)
   */
  async block(
    frame: FrameRef,
    gen: number,
    op: string,
    extra: Omit<BlockMessage, "op" | "gen"> = {},
  ): Promise<BlockReply | null> {
    if (frame.bc.currentWindowGlobal !== frame.wg) return null;
    try {
      const raw = await actorFor(frame.bc)?.sendQuery("Vimma:Block", { ...extra, op, gen });
      return parseBlockReply(raw, op);
    } catch {
      return null; // the frame navigated or its process went away
    }
  },

  /**
   * A `Vimma:Block` op with no reply (`track`, `blur`) to a frame, if it still shows the same
   * document.
   */
  blockNotify(frame: FrameRef, gen: number, op: "track" | "blur") {
    if (frame.bc.currentWindowGlobal !== frame.wg) return;
    try {
      actorFor(frame.bc)?.sendAsyncMessage("Vimma:Block", { op, gen });
    } catch {
      // the frame went away: nothing to tell
    }
  },

  /**
   * A frame and the frames around it up to the top, each with its WindowGlobalParent now.
   * @returns the frame first, the top last
   */
  frameChain(bc: CanonicalBrowsingContext): FrameRef[] {
    const out: FrameRef[] = [];
    for (
      let c = bc as CanonicalBrowsingContext | null;
      c && out.length <= MAX_FRAME_DEPTH;
      c = c.parent
    ) {
      out.push({ bc: c, wg: c.currentWindowGlobal });
    }
    return out;
  },

  /**
   * Where a box in the first frame of `chain` is in the top frame's CSS pixels, clipped to
   * every frame around it, as hint rects are: each frame's embedder is asked for its viewport.
   * Null when it shows in none of them, or a frame did not answer.
   * @param chain  from frameChain
   */
  async blockBox(chain: FrameRef[], gen: number, box: Rect): Promise<Rect | null> {
    let origin = { x: 0, y: 0 };
    let clip = { x: 0, y: 0, width: Infinity, height: Infinity } as Rect | null;
    for (let i = chain.length - 1; i > 0; i--) {
      const outer = chain[i] as FrameRef;
      const inner = chain[i - 1] as FrameRef;
      const reply = (await this.block(outer, gen, "frame", { id: inner.bc.id })) as {
        rect: Rect;
      } | null;
      if (!reply || !clip) return null;
      const rect = offset(reply.rect, origin);
      clip = intersect(clip, rect);
      origin = { x: rect.x, y: rect.y };
    }
    if (!clip) return null;
    return chain.length > 1 ? intersect(offset(box, origin), clip) : box;
  },

  /**
   * `gy` (docs/specs/copy-link-url.md): the focused frame's link URLs, from copy mode's caret or
   * selection (`caret`) or from the focused link or the selection on screen (`focus`). The reply
   * is from a content process and is returned unchecked, for core linkYank; null when the frame
   * navigated or went away.
   */
  async linkUrls(browser: MozBrowser, from: "caret" | "focus"): Promise<unknown> {
    try {
      return await actorFor(framesFor(browser)[0])?.sendQuery("Vimma:LinkUrls", { from });
    } catch {
      return null; // the frame navigated or its process went away
    }
  },

  /**
   * Copy mode (m1-copy-mode) in the focused frame: `enter`, a motion (caret.mts), `toggle`,
   * a selection op, `yank`, `yank_lines` or `exit`. The reply is from a content process:
   * anything but the expected type counts as a failure (false, or "" for `yank`).
   * @param char  a find's character (`f x`)
   */
  async caret(
    browser: MozBrowser,
    op: string,
    count?: number,
    char?: string,
  ): Promise<boolean | string> {
    const data: { op: string; count?: number; char?: string } = { op };
    if (count !== undefined) data.count = count;
    if (char !== undefined) data.char = char;
    let reply: unknown;
    try {
      reply = await actorFor(framesFor(browser)[0])?.sendQuery("Vimma:Caret", data);
    } catch {
      reply = null; // the frame navigated or its process went away
    }
    if (op === "yank" || op === "yank_lines") return typeof reply === "string" ? reply : "";
    return reply === true;
  },
};
