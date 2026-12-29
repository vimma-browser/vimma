/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Child side of the Vimma actor (spec: docs/specs/m1-actor-insert-scroll.md). One per frame,
// including out-of-process iframes: reports focus changes in its own document as an
// EditableDescriptor (vimma-core editable.ts) and runs blur and focus-input commands; scroll
// commands go to its PageScroll (page-scroll.mts), live grep's to its GrepPage (grep-page.mts),
// an agent's clicks, fills and reads to its AgentPage (agent-page.mts).

import { INSERT_EDIT_COMMANDS, isEditable } from "../core/editable.mjs";
import { inputIndex } from "../core/pageurl.mjs";
import { suggestionListOpen } from "../core/suggestions.mjs";
import { HINT_SIZE_WAIT_MS } from "../core/hints.mjs";
import {
  collectTargets,
  countOffScreen,
  findOffScreen,
  linkText,
  parentOf,
  targetText,
  viewportSize,
} from "./hint-collect.mjs";
import { describeAgentElements, matchInfoOf } from "./agent-fields.mjs";
import { agentElementMatches } from "../core/agent-act.mjs";
import { NAMELESS_RUN_MAX } from "../core/agent-runs.mjs";
import { Caret, isCaretMessage } from "./caret.mjs";
import { focusedLink, linkAroundSelection, linkUrls, linksOfSelection } from "./link-at.mjs";
import { BlockFocus } from "./block.mjs";
import { PdfView } from "./pdf-view.mjs";
import {
  PageScroll,
  SETTLE_MAX_MS,
  WHEEL_WAIT_MS,
  scrollersUnder,
  wheelCanScroll,
} from "./page-scroll.mjs";
import { GrepPage } from "./grep-page.mjs";
import { AgentPage } from "./agent-page.mjs";
import { asUserGesture } from "./user-gesture.mjs";
import { dispatchAsPage } from "./page-events.mjs";
import { DocumentHover } from "./hover.mjs";
import { loginFieldReply, loginListReply, openLoginList } from "./login-field.mjs";

import type { EditableDescriptor } from "../core/editable.mjs";
import type { FieldSnapshot } from "../core/suggestions.mjs";
import type { BlockMessage } from "./block.mjs";
import type { PdfOutlineMessage, PdfStateMessage } from "./pdf-view.mjs";

/**
 * A message the parent (host/VimmaParent.sys.mts) sends this child, by name, with its data as
 * the parent sends it. Each handler still checks what it reads, as before: the types say what
 * is sent, not what has been checked.
 */
export type ChildMessage =
  | {
      name: "Vimma:Scroll";
      data: {
        kind: Parameters<PageScroll["scroll"]>[0];
        count: number;
        instant?: boolean;
        step?: unknown;
      };
    }
  | { name: "Vimma:PdfTheme"; data: { css?: unknown } | undefined }
  | { name: "Vimma:PdfOp"; data: unknown }
  | { name: "Vimma:PdfLinkPage"; data: { gen?: unknown; id?: unknown } | undefined }
  | { name: "Vimma:Blur"; data: { gen?: unknown; keys?: unknown } | undefined }
  | { name: "Vimma:FocusInput"; data: { count?: number } | undefined }
  | { name: "Vimma:Edit"; data: { command: string } }
  | { name: "Vimma:Selection"; data: { max?: unknown } | undefined }
  | { name: "Vimma:ScrollTo"; data: Parameters<PageScroll["scrollTo"]>[0] }
  | { name: "Vimma:ScrollAreaPick"; data: { index?: unknown } | undefined }
  | { name: "Vimma:Grep"; data: Parameters<GrepPage["search"]>[0] }
  | { name: "Vimma:GrepPreview"; data: Parameters<GrepPage["preview"]>[0] }
  | { name: "Vimma:GrepJump"; data: Parameters<GrepPage["jump"]>[0] }
  | {
      name: "Vimma:CollectHints";
      data: {
        gen: number;
        linksOnly: boolean;
        blocks?: boolean;
        texts?: boolean;
        elements?: boolean;
        hover?: boolean;
        hoverToo?: boolean;
        regionsToo?: boolean;
        filterTexts?: boolean;
        keep?: number;
      };
    }
  | {
      name: "Vimma:HintsMoved";
      data:
        | {
            gen?: unknown;
            x?: unknown;
            y?: unknown;
            dx?: unknown;
            dy?: unknown;
            shift?: unknown;
            other?: unknown;
          }
        | undefined;
    }
  | { name: "Vimma:ActivateHint"; data: { gen: number; id: number } }
  | { name: "Vimma:Hover"; data: { op?: unknown; gen?: unknown; id?: unknown } | undefined }
  | { name: "Vimma:HoverEmbedder"; data: { op?: unknown; frame?: unknown } | undefined }
  | { name: "Vimma:AgentElement"; data: Parameters<AgentPage["element"]>[0] }
  | { name: "Vimma:AgentQuiet"; data: Parameters<AgentPage["quiet"]>[0] }
  | { name: "Vimma:AgentConsole"; data: Parameters<AgentPage["consoleEntries"]>[0] }
  | { name: "Vimma:AgentWaitText"; data: Parameters<AgentPage["waitText"]>[0] }
  | { name: "Vimma:AgentStorage"; data: Parameters<AgentPage["pageStorage"]>[0] }
  | { name: "Vimma:Caret"; data: unknown }
  | { name: "Vimma:LinkUrls"; data: { from?: unknown } | null | undefined }
  | { name: "Vimma:Block"; data: BlockMessage }
  | { name: "Vimma:LoginList"; data: { field?: unknown; frames?: unknown } | undefined }
  | {
      name:
        | "Vimma:PdfZoom"
        | "Vimma:PdfWhere"
        | "Vimma:ScrollFraction"
        | "Vimma:FocusLast"
        | "Vimma:SuggestionsOpen"
        | "Vimma:ScrollPosition"
        | "Vimma:FindAnchor"
        | "Vimma:FindClosed"
        | "Vimma:FindStep"
        | "Vimma:GrepEnd"
        | "Vimma:AgentCards"
        | "Vimma:AgentSecretFields"
        | "Vimma:AgentTypedEditors"
        | "Vimma:AgentTotal"
        | "Vimma:AgentSensitiveShown"
        | "Vimma:AgentOutline"
        | "Vimma:AgentText"
        | "Vimma:Painted"
        | "Vimma:LoginField"
        | "Vimma:LoginOpen"
        | "Vimma:ScrollAreas"
        | "Vimma:ScrollAreaClear"
        | "Vimma:ReportFocus";
      data?: unknown;
    };

const lazy = {} as Lazy<"clearTimeout" | "setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});
/** The longest a page's "Vimma:Painted" waits for its paint (the parent waits 300 ms). */
const PAINTED_MAX_MS = 1000;
/** Focus on these moves into another document, whose own child reports. */
const FRAMES = new Set(["iframe", "frame", "browser"]);

/** Candidates for `i`; isEditable decides. */
const TEXT_FIELDS = "input, textarea, [contenteditable]";

/** A character that is not collapsible white space. */
const NOT_COLLAPSIBLE = /[^ \t\n\r\f]/;

/** Elements that hold no text: the caret goes before them, as HTMLEditor's endOfDocument does. */
const VOID_LEAVES = new Set(["br", "hr", "img", "input", "wbr", "embed", "video", "audio"]);

/**
 * Whether `sel` is collapsed at the start of `root`'s text: the state a focus leaves a field in
 * that neither the user nor the page put a caret in. In an editor (`html`), collapsible white
 * space before the first block is no text: the focus may put the caret before it.
 */
function atStart(sel: Selection | null, root: Element | null, html = false) {
  if (!sel || !root || sel.rangeCount !== 1 || !sel.isCollapsed || !sel.anchorNode) return false;
  if (!root.contains(sel.anchorNode)) return false;
  const before = root.ownerDocument.createRange();
  before.setStart(root, 0);
  before.setEnd(sel.anchorNode, sel.anchorOffset);
  const text = before.toString();
  return html ? !NOT_COLLAPSIBLE.test(text) : text === "";
}

/** Elements whose content is no text of the editor: the caret never goes into them. */
const NOT_EDITOR_TEXT = new Set([
  "script",
  "style",
  "template",
  "textarea",
  "select",
  "iframe",
  "object",
  "svg",
  "math",
  "head",
]);

/**
 * Whether `node` holds text the caret can end at: an element that is rendered and not one of
 * NOT_EDITOR_TEXT, or text beyond collapsible white space.
 */
function holdsCaret(node: Node) {
  if (node.nodeType === 3) return NOT_COLLAPSIBLE.test(node.nodeValue ?? "");
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return !NOT_EDITOR_TEXT.has(el.localName) && el.checkVisibility();
}

/**
 * The end of an editor's last leaf, where its text ends (HTMLEditor's
 * CollapseSelectionToEndOfLastLeafNodeOfDocument, which only acts on a whole editable document):
 * the end of the last text, inside the last block, not after it, so typed text joins that line.
 * A non-editable element (a mention chip) is a leaf the caret goes after, as HTMLEditUtils'
 * TreatNonEditableNodeAsLeafNode makes it: inside it, typing does nothing.
 */
function endOfLastLeaf(root: Element): { node: Node; offset: number } {
  let node: Node = root;
  for (;;) {
    let child = node.lastChild;
    while (child && !holdsCaret(child)) child = child.previousSibling;
    if (!child) return { node, offset: node.childNodes.length };
    if (child.nodeType === 3) return { node: child, offset: (child as Text).length };
    const el = child as HTMLElement;
    const index = Array.prototype.indexOf.call(node.childNodes, child);
    if (!el.isContentEditable) return { node, offset: index + 1 };
    if (VOID_LEAVES.has(el.localName)) return { node, offset: index };
    node = child;
  }
}

/** The focused element, through open and closed shadow roots. */
function deepActiveElement(doc: Document): Element | null {
  let el = doc.activeElement;
  while (el?.openOrClosedShadowRoot?.activeElement) el = el.openOrClosedShadowRoot.activeElement;
  return el;
}

/**
 * The nearest dialog around `el`, across shadow roots, when it is an element with the role
 * `dialog` or `alertdialog` that can take focus and is not editable; else null. A native
 * `<dialog>` is left out: the
 * browser's own cancel closes it on Esc wherever focus is in it.
 */
function dialogAround(el: Element): Element | null {
  for (let p = parentOf(el); p; p = parentOf(p)) {
    if (p.localName === "dialog") return null;
    if (!DIALOG_ROLES.has(roleOf(p))) continue;
    // An editable dialog would put the tab back in insert on the next key the page gets.
    if (isEditable(describe(p)).editable) return null;
    return Services.focus.elementIsFocusable(p, 0) ? p : null;
  }
  return null;
}

/** The ARIA roles of a dialog. */
const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);

/** Its first ARIA role token, lower case, or "". */
const roleOf = (el: Element) =>
  (el.getAttribute("role") ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";

/**
 * A field as core suggestions.ts reads it (docs/specs/page-suggestions.md decision 4): its
 * role, aria-expanded, and the elements its aria-controls and aria-owns name, looked up in its
 * own tree (a shadow root or the document).
 */
function fieldSnapshot(el: Element): FieldSnapshot {
  const root = el.getRootNode() as Document | ShadowRoot;
  const ids = `${el.getAttribute("aria-controls") ?? ""} ${el.getAttribute("aria-owns") ?? ""}`
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 16);
  const popups = [];
  for (const id of ids) {
    const p = root.getElementById?.(id);
    if (!p) continue;
    popups.push({
      role: roleOf(p),
      rendered: p.getClientRects().length > 0,
      visible: p.checkVisibility({ visibilityProperty: true }),
      hasOption: !!p.querySelector('[role~="option"]'),
    });
  }
  return { role: roleOf(el), expanded: el.getAttribute("aria-expanded") ?? "", popups };
}

/** The nearest ancestor with role="combobox" (the ARIA 1.1 wrapper), across shadow roots. */
function comboboxAncestor(el: Element): Element | null {
  let node: Node | null = el.parentNode;
  while (node) {
    if (node.nodeType === 1 && roleOf(node as Element) === "combobox") {
      return node as Element;
    }
    node = node.parentNode ?? (node as ShadowRoot).host ?? null;
  }
  return null;
}

function describe(el: Element): EditableDescriptor {
  const doc = el.ownerDocument;
  const d: EditableDescriptor = {
    tagName: el.localName,
    disabled: el.matches(":disabled"),
    role: el.getAttribute("role"),
    ariaReadOnly: el.getAttribute("aria-readonly") === "true",
    ariaDisabled: !!el.closest('[aria-disabled="true"]'),
    designMode: doc.designMode === "on",
    classes: [...el.classList],
  };
  const html = el as HTMLInputElement;
  if (el.localName === "input") d.type = html.type;
  if (el.localName === "input" || el.localName === "textarea") d.readOnly = html.readOnly;
  if (typeof html.isContentEditable === "boolean") d.isContentEditable = html.isContentEditable;
  return d;
}

const isNode = (t: EventTarget | null): t is Node => !!t && "nodeType" in t;

/** How often, in ms, a collection waiting for its page's first size looks again (#sized). */
const SIZE_POLL_MS = 25;

/** Whether the frame has been given a viewport size. */
function hasSize(win: Window) {
  const { vw, vh } = viewportSize(win);
  return vw > 0 && vh > 0;
}

/** A find text no page contains (a noncharacter): resets the find buffer without moving. */
const NO_MATCH = "\uffff";
/** nsITypeAheadFind.FIND_INITIAL: a new search, as typing in the find bar starts. */
const FIND_INITIAL = 0;

/** Whether the selection is a range at least partly inside the viewport. */
function selectionOnScreen(sel: Selection, win: Window) {
  if (!sel.rangeCount || sel.isCollapsed) return false;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  return r.bottom > 0 && r.top < win.innerHeight;
}

/** nsISelectionListener reasons (spec m1-copy-mode, mouse selection). */
const MOUSEUP_REASON = 4;
const JS_REASON = 256;

/**
 * Messages that do not wait behind a held blur (receiveMessage), because each must come before
 * another actor's message the parent sends after it on the same channel: a find's anchor and
 * step before the Finder's own (#1307, #442), and the paint question before the window's new
 * size (native-swap). None moves focus. The anchor reads focus, and takes a blur still to come
 * as done (#findAnchor). pdf.js's own find goes out after a Vimma:PdfOp `jump` too, and that one
 * waits: pdf.js scrolls to its match later, so the jump comes first in effect.
 */
const AHEAD_OF_A_BLUR = new Set(["Vimma:FindAnchor", "Vimma:FindStep", "Vimma:Painted"]);

/** How many keydowns a document remembers the focus of, for a late Vimma:Blur (#keys). */
const KEYS_KEPT = 16;

/**
 * The beforeinput types of text the user puts into an editor themselves: typed, composed,
 * pasted or dropped. Not insertReplacementText, setUserInput's (TextControlState.cpp), which is
 * how an agent's fill sets a value.
 */
const TYPED_INPUT = new Set([
  "insertText",
  "insertCompositionText",
  "insertFromComposition",
  "insertFromPaste",
  "insertFromDrop",
]);

const isIndex = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/**
 * Whether `el` is a link or inside one, through shadow roots to their hosts: a press on it
 * passes through the link, whose handling sets the window's link preview.
 */
function inLink(el: Element) {
  let n: Element | null = el;
  while (n) {
    if (n.matches(":any-link")) return true;
    n = n.parentElement ?? (n.parentNode as ShadowRoot | null)?.host ?? null;
  }
  return false;
}

/** Where an element's border box starts in the viewport. */
function corner(el: Element) {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y };
}

/** The user's last hint collection in a frame (VimmaChild #hints). */
type Hints = {
  gen: number;
  els: WeakRef<Element>[];
  at: { x: number; y: number }[];
  frames: { el: WeakRef<Element>; at: { x: number; y: number } }[];
  page: { x: number; y: number };
};

/** No hint collection: what `#hints` holds before the first one and after a label was followed. */
const HINTS_NONE: Hints = { gen: -1, els: [], at: [], frames: [], page: { x: 0, y: 0 } };

export class VimmaChild extends JSWindowActorChild {
  /**
   * Test-only (browser_vimma_mcp_fill.ts): the name of a page function an agent's form
   * submission calls just before its own check, so that a test can change the form in the one
   * moment a busy page could. Only chrome code in the content process can set it, and it is read
   * only in automation (`Cu.isInAutomation`), never in a release; null otherwise.
   */
  static _beforeSubmitCheckForTests: string | null = null;

  /**
   * Test-only (browser_vimma_mcp_follow.ts): how many hint collections in this process wait for
   * their page's first size now (#sized), so that a test can act during the wait.
   */
  static _sizeWaitsForTests = 0;

  /**
   * Test-only (browser_vimma_mcp_follow.ts): how often, in ms, a collection waiting for its
   * page's size looks again, instead of SIZE_POLL_MS, so that a test can order two collections.
   * Read only in automation (`Cu.isInAutomation`); null otherwise.
   */
  static _sizePollMsForTests: number | null = null;

  /** Scrolling in this frame (docs/specs/m1-actor-insert-scroll.md). */
  #scroll = new PageScroll(
    this,
    () => deepActiveElement(this.document),
    // The status bar's scroll area marker (docs/specs/scroll-area.md decision 6).
    (chosen) => this.sendAsyncMessage("Vimma:ScrollAreaChosen", { chosen }),
  );
  /**
   * The last hint collection (m1-hints): its generation, its elements by target id, and, to
   * tell whether a wheel moved them, where each was in the viewport (`at`, by target id), where
   * each subframe was (`frames`: their targets move with them) and where the page was scrolled
   * to (`page`).
   */
  #hints: Hints = HINTS_NONE;
  /** The agent's page work in this frame (docs/specs/mcp-forms.md, mcp-checkpoints.md). */
  #agent = new AgentPage(this, {
    onPage: (el) => this.#onPage(el),
    press: (el, still, detail) => this.#press(el, still, { agent: true, detail }),
    dblclick: (el) => this.#agentDblclick(el),
    asAgent: (fn) => this.#asAgent(fn),
    beforeSubmitCheck: () => this.#beforeSubmitCheck(),
    hover: (el) => this.#agentHover(el),
    releaseHover: () => this.#agentHoverRelease(),
    key: (el, type, fields) => this.#agentKey(el, type, fields),
  });
  /**
   * This document's hover, the user's or an agent's (one at a time, docs/specs/hover.md decision
   * 7), and its `<iframe>` locks.
   */
  #hover = new DocumentHover();
  /** The hovered element is in a link: its release clears the link preview its hover set. */
  #hoverInLink = false;
  /** The hover held is an agent's (`vimma_hover`): only its own release ends it. */
  #hoverByAgent = false;
  /** Copy mode in this document (m1-copy-mode). */
  #caret = new Caret();
  /** Element focus in this document (docs/specs/element-focus.md). */
  #block = new BlockFocus();
  /** the pdf.js viewer's adapter, in its top document only */
  #pdf: PdfView | null = null;
  /**
   * How many `Vimma:PdfOp` messages this actor has received, whether or not they reached the
   * viewer: the state report carries it, so the parent knows which report came after an
   * operation it sent (`state.pdf`, #1006).
   */
  #pdfOps = 0;
  /** Live grep in this frame (docs/specs/live-grep.md): its text model and matcher key. */
  #grep = new GrepPage(this, {
    activeElement: () => deepActiveElement(this.document),
    editable: (el) => isEditable(describe(el)).editable,
    selCon: () => this.#selCon(),
  });
  /** The document's selection while a listener for mouse selections is on it. */
  #watched: Selection | null = null;
  /** A drag and drop started since the last mousedown: its end is no selection gesture. */
  #dragging = false;
  /** the text field that last took focus here, for `i` */
  #lastField: WeakRef<Element> | null = null;
  /**
   * The editable elements the user has been in on this page (a key, a click, a focus from their
   * input): `i` and `gi` keep their caret, and put any other field's at the end of its text
   * (docs/specs/insert-focus.md, behaviour 9).
   */
  #userFields: WeakSet<Element> = new WeakSet();
  /** This actor is focusing an element (`i`, a hint): the focus is the user's, not the find's. */
  #focusing = false;
  /**
   * The dialog Esc's blur is focusing (#blur): its own focusin is a recheck. Another element a
   * page's handler focuses meanwhile is the page's focus, reported as a focusin.
   */
  #dialogFocusing: Element | null = null;
  /**
   * An agent's press is running (#press): the page's listeners for its trusted click() run as
   * "handling user input" (EventListenerManager::HandleEventInternal pushes it for every trusted
   * click), so a field they focus would read as the user's. It is the page's (issue #1325).
   */
  #agentPress = false;
  /** When this frame last sent Vimma:UserInput, in ChromeUtils.now() ms (#noteTyping). */
  #typedAt = -Infinity;
  /**
   * The generation of the last Vimma:Blur (Esc) this document had, echoed in its focus reports
   * so that the parent can tell a report sent before that blur (docs/specs/insert-focus.md).
   */
  #blurGen = 0;
  /**
   * The trusted keydowns this document had since its last Vimma:Blur, and for the last
   * KEYS_KEPT of them, by their number in that count, the element that had focus when each
   * arrived. The content process usually handles input before other messages, so a key typed
   * right after Esc can reach the page before Esc's blur does; the blur then must not take the
   * focus that key gave (#850, insert-focus behaviour 8). No key itself is kept.
   */
  #keys: { count: number; focus: { n: number; el: WeakRef<Element> | null }[] } = {
    count: 0,
    focus: [],
  };
  /**
   * No trusted keyup has come since this document's last keydown: that key's keypress may still
   * be on its way (#blurAfterKeys). A keyup, its own or another key's, comes after it. A keyup
   * that goes to another document leaves it set, and the next blur here waits one task for
   * nothing.
   */
  #keyOpen = false;
  /**
   * Esc's blur (Vimma:Blur's data) while it waits for the key events sent before it
   * (#blurAfterKeys); null otherwise.
   */
  #heldBlur: { gen?: unknown; keys?: unknown } | null = null;
  /** How many of Vimma's messages wait behind a held blur (receiveMessage). */
  #waiting = 0;
  /** How many of them are blurs (a second Esc): the user has left the field (#findAnchor). */
  #blursWaiting = 0;
  /** The document is going away (didDestroy): a held blur or message is dropped. */
  #gone = false;
  /** the text field a find focused and we blurred */
  #findMatchField: WeakRef<HTMLInputElement> | null = null;
  /**
   * the text field whose focus the current find step gave back (#442): the finder still names
   * it as its match, but it focuses it only once per step, so a later focus there (the page's
   * script) is not the find's. Vimma:FindStep starts a step.
   */
  #findGaveBack: WeakRef<Element> | null = null;
  /** Tells the parent about a selection the user made with the mouse (spec m1-copy-mode). */
  #selectionListener = {
    QueryInterface: ChromeUtils.generateQI(["nsISelectionListener"]),
    notifySelectionChanged: (_doc: Document, sel: Selection, reason: number) => {
      // Firefox ends every mouse selection (drag, double and triple click, shift+click) with a
      // MOUSEUP_REASON notification (nsFrameSelection::SetDragState); a script's has JS_REASON.
      if (!(reason & MOUSEUP_REASON) || reason & JS_REASON) return;
      if (this.#dragging) {
        this.#dragging = false;
        return;
      }
      if (sel.isCollapsed || this.#inEditable()) return;
      this.sendAsyncMessage("Vimma:MouseSelection");
    },
  };

  actorCreated() {
    this.#watchSelection();
  }

  didDestroy() {
    this.#gone = true;
    // No events: the document is going away (docs/specs/hover.md decision 5).
    try {
      this.#hover.pageHidden();
    } catch {
      // A dead wrapper: the document and its locks are gone; the rest of the cleanup still runs.
    }
    this.#pdf?.destroy();
    this.#pdf = null;
    this.#grep.end();
    this.#block.destroy();
    try {
      this.#watched?.removeSelectionListener(this.#selectionListener);
    } catch {
      // the document is gone with its selection
    }
    this.#watched = null;
  }

  /**
   * The adapter's state or outline message; its timer can fire while the document goes away.
   */
  #sendPdf(data: PdfStateMessage | PdfOutlineMessage, name = "Vimma:PdfState") {
    try {
      this.sendAsyncMessage(name, data);
    } catch {
      // the actor is being destroyed: the next document reports for itself
    }
  }

  /**
   * The theme's token sheet for the viewer (docs/specs/pdf-mode.md decision 20; security.md
   * section 20, V12): the parent answers only the top viewer's current actor.
   */
  #askTheme() {
    this.sendQuery("Vimma:PdfTheme").then(
      (css) => this.#pdf?.setTheme(css),
      () => {
        // the actor went with its document
      },
    );
  }

  /** Listens to this document's selection (again, if the PresShell replaced it). */
  #watchSelection() {
    const sel = this.contentWindow?.getSelection() ?? null;
    if (!sel || sel === this.#watched) return;
    try {
      this.#watched?.removeSelectionListener(this.#selectionListener);
    } catch {
      // the old selection went away with its PresShell
    }
    sel.addSelectionListener(this.#selectionListener);
    this.#watched = sel;
  }

  /**
   * Whether the focused field's suggestion list is open (docs/specs/page-suggestions.md): one
   * boolean, from the page's own attributes and Firefox's autocomplete popup for this frame.
   */
  #suggestionsOpen() {
    const doc = this.document;
    if (!doc?.hasFocus()) return false;
    const el = deepActiveElement(doc);
    let autocompletePopup = false;
    try {
      autocompletePopup = !!this.manager?.getActor("AutoComplete")?.popupOpen;
    } catch {
      // No AutoComplete actor in this frame (a system page): no Firefox popup.
    }
    if (!el || el === doc.body) {
      return suggestionListOpen({ focused: null, combobox: null, autocompletePopup });
    }
    const combo = comboboxAncestor(el);
    return suggestionListOpen({
      focused: fieldSnapshot(el),
      combobox: combo ? fieldSnapshot(combo) : null,
      autocompletePopup,
    });
  }

  /** Whether the focus is in something editable, whose selection is insert mode's. */
  #inEditable() {
    const doc = this.document;
    if (doc.designMode === "on") return true;
    const el = deepActiveElement(doc);
    return !!el && el !== doc.body && isEditable(describe(el)).editable;
  }

  handleEvent(event: Event) {
    if (event.type === "pagehide") {
      // Registered for trusted events only; checked again, as a forged one could skip a step.
      if (!event.isTrusted) return;
      this.#agent.pageHidden();
      // A new document starts from the default rule (docs/specs/scroll-area.md, behaviour 4).
      // The parent hears of it here: a document kept in the back-forward cache is not destroyed,
      // so its frame-gone report never comes.
      if (this.#scroll.clearArea()) {
        this.sendAsyncMessage("Vimma:ScrollAreaChosen", { chosen: false });
      }
      // Also into the back-forward cache, which keeps the elements and so their locks
      // (docs/specs/hover.md decision 5, experiment X1).
      if (this.#hover.pageHidden()) this.#hoverEnded();
      this.#hoverByAgent = false;
      return;
    }
    if (event.type === "wheel") {
      this.#scroll.wheeled(event as WheelEvent);
      return;
    }
    const doc = this.document;
    switch (event.type) {
      case "focusin": {
        this.#scroll.focusMoved();
        // Unretargeted: the element itself, also inside an open or closed shadow root.
        const target = event.originalTarget as Element | null;
        if (target && this.#focusedByFind(target)) {
          this.#unfocusFindMatch(target as HTMLInputElement);
          return;
        }
        const el = target?.nodeType === 1 ? target : deepActiveElement(doc);
        if (el && !FRAMES.has(el.localName) && isEditable(describe(el)).editable) {
          this.#lastField = new WeakRef(el);
          // A click or Tab put the caret there; Vimma's own focus and the page's script did not.
          if (
            !this.#focusing &&
            !this.#agentPress &&
            this.contentWindow?.windowUtils.isHandlingUserInput
          ) {
            this.#userFields.add(el);
          }
        }
        this.#report(el, el && el === this.#dialogFocusing ? "recheck" : "focusin");
        return;
      }
      case "keydown": {
        if (!event.isTrusted) return;
        const el = deepActiveElement(doc);
        const keys = this.#keys;
        keys.focus.push({ n: keys.count++, el: el ? new WeakRef(el) : null });
        this.#keyOpen = true;
        if (el && el !== doc.body && isEditable(describe(el)).editable) this.#userFields.add(el);
        if (keys.focus.length > KEYS_KEPT) keys.focus.shift();
        return;
      }
      case "keyup":
        if (event.isTrusted) this.#keyOpen = false;
        return;
      case "keypress": {
        // macOS only (VimmaActors registers it there alone). The parent marked this keypress:
        // it is a suggestion key's, sent here for the page to have first (VimmaHost,
        // _suggestionKeySent). The page has had the keydown by now; the focused field has not
        // had this keypress. While the field's suggestion list is open, the field does not get
        // it, so Cocoa's moveDown: or moveUp: moves no caret and the parent, whose reply then
        // comes back not prevented, presses the arrow key. With no list open the field keeps
        // its key; so it does when Firefox's own popup has only just opened, since this frame
        // hears of that in a message a key may overtake (AutoComplete:PopupOpened).
        // Stopped, not prevented: a prevented keypress reads as one the page took. And stopped
        // for this target's later listeners too: a contenteditable's editor listens on this
        // same target, the window's parent (HTMLEditor::GetDOMEventTarget), after this actor.
        const e = event as KeyboardEvent & { multipleActionsPrevented: boolean };
        if (!e.isTrusted || !e.multipleActionsPrevented || e.defaultPrevented) return;
        if (this.#suggestionsOpen()) e.stopImmediatePropagation();
        return;
      }
      case "focusout":
        // Focus moving to another element of this document reports its own focusin; checking
        // in between would flicker insert → normal → insert.
        if ((event as FocusEvent).relatedTarget) return;
        this.#recheck();
        return;
      case "focus": {
        // The window gained focus (a click into this frame, back from a subframe or another
        // tab): the user is back on its focused element, which counts as a focusin. An editable
        // document root (designMode, contenteditable <body>) gets only this event.
        if (event.originalTarget !== this.contentWindow) return;
        this.#scroll.focusMoved();
        this.#report(deepActiveElement(doc) ?? doc.body, "focusin");
        return;
      }
      case "blur":
        // The window lost focus, perhaps to a frame of its own: an extension's frame has no
        // actor of Vimma's to report its focus, so the parent looks at the focused frame itself
        // (docs/specs/keyboard-logins.md decision 8). The message carries nothing to trust.
        if (event.originalTarget !== this.contentWindow) return;
        this.sendAsyncMessage("Vimma:FrameFocus");
        return;
      case "mousedown": {
        this.#dragging = false;
        this.#watchSelection();
        // A click into an editable root whose window already has focus, or into a field that
        // already has focus (the page put it back after Esc), fires no focus event.
        const el = this.#editableRoot() ?? this.#focusedFieldUnder(event.originalTarget);
        if (el) {
          if (event.isTrusted) this.#userFields.add(el);
          this.#report(el, "focusin");
        }
        // A trusted mousedown is the user's (an agent's is untrusted, #press), though it may
        // move no focus (a toolbar item that prevents its mousedown): what the page focuses after
        // it is not the page's own doing, and a field the page focused is the user's now. The
        // parent takes it only from the frame that has focus (VimmaParent); a click into another
        // frame focuses it, and that focus report is the user's.
        if (event.isTrusted) {
          this.sendAsyncMessage("Vimma:Click");
          // The user's click, or `f` (#press dispatches its mousedown from here, so trusted),
          // picks the scroll area under it; an agent's press is untrusted and never does
          // (docs/specs/scroll-area.md decision 5).
          this.#scroll.clicked(event.originalTarget);
        }
        return;
      }
      case "compositionstart":
      case "drop":
        // Text the user puts in without a key Vimma sees as one: an IME's composition (its
        // keydowns are "Process"), an on-screen keyboard, dictation or an emoji picker that
        // commits through one, and a drop from another application (issue #1325). Trusted
        // only: an agent's fill sets values with setUserInput, which fires neither.
        if (event.isTrusted) this.#noteTyping(true);
        return;
      case "beforeinput": {
        // Text typed, composed, pasted or dropped into an editor. An agent's fill sets values
        // with setUserInput, whose beforeinput is insertReplacementText, never one of these;
        // its insertion into a rich text editor is an insertText, but runs as the agent's
        // (agent-browser-parity P15), and the tab is not the user's for it.
        const type = (event as InputEvent).inputType;
        if (event.isTrusted && TYPED_INPUT.has(type) && !this.#agentPress) this.#noteTyping(false);
        return;
      }
      case "dragstart":
        this.#dragging = true;
        return;
      case "documentloaded":
      case "pagesloaded":
        // Only pdf.js's own events (chrome-only, trusted); PdfView.attach checks the principal.
        if (!event.isTrusted) return;
        if (this.#pdf) this.#pdf.schedule();
        else {
          this.#pdf = PdfView.attach(
            this,
            (state) => this.#sendPdf(state),
            (outline) => this.#sendPdf(outline, "Vimma:PdfOutline"),
            () => this.#pdfOps,
          );
          if (this.#pdf) this.#askTheme();
        }
    }
  }

  /**
   * Whether Firefox's finder focused `el`, a text field its match is in (#164): when the find
   * bar closes on it (Finder.focusContent) or `n` reaches it while the page has focus
   * (nsTypeAheadFind focuses the field itself). No user input is being handled then, and the
   * finder's last match is in this very field.
   */
  #focusedByFind(el: Element) {
    if (this.#focusing || this.contentWindow?.windowUtils.isHandlingUserInput) return false;
    return this.#foundEditable() === el && this.#findGaveBack?.deref() !== el;
  }

  /** The text field the finder's last match is in, if this frame has searched. */
  #foundEditable() {
    try {
      // Only a frame that has searched has a Finder; reading it must not create one.
      const finder = this.manager.getActor("Finder")._finder;
      return finder?._fastFind?.foundEditable ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Gives back the focus a find put into a text field, and keeps its match highlighted: the
   * tab stays in normal mode, `n` and `N` go on from the match (the finder starts from the
   * field's selection), and no key types into the field.
   */
  #unfocusFindMatch(el: HTMLInputElement) {
    // Where the find bar's close focuses the field, it then collapses the field's selection
    // (Finder.focusContent): the match is the selection now, before that.
    const { selectionStart: start, selectionEnd: end } = el;
    // After the finder is done: `n` focuses the field in the middle of its search.
    Services.tm.dispatchToMainThread(() => {
      if (!el.isConnected || deepActiveElement(this.document) !== el) return;
      if (el.selectionStart === el.selectionEnd && start !== null && end !== null && start < end) {
        el.setSelectionRange(start, end);
      }
      el.blur();
      // Only from the blur on: until then the step's focus can still reach the field again (the
      // close's Finder.focusContent, and the window's activation when the page gets focus back).
      this.#findGaveBack = new WeakRef(el);
      this.#findMatchField = new WeakRef(el);
      this.#showFindMatch(el);
    });
  }

  /**
   * Draws the match in a blurred text field the way the finder draws one: blurring hides the
   * field's selection, and the finder shows its match as ATTENTION.
   */
  #showFindMatch(el: HTMLInputElement) {
    const controller = el.editor?.selectionController;
    controller?.setDisplaySelection(Ci.nsISelectionController.SELECTION_ATTENTION);
    controller?.repaintSelection(Ci.nsISelectionController.SELECTION_NORMAL);
  }

  /**
   * The find bar closed on a match (sent after its close, so after the finder's
   * Finder:FindbarClose). That message's enableSelection sets the match's field back to
   * SELECTION_ON, and it can reach this process after #unfocusFindMatch blurred the field: the
   * two Finder messages are separate IPC messages, and the blur runs in between when the second
   * comes late. Shows the match as the find's again.
   */
  #findClosed() {
    const el = this.#findMatchField?.deref();
    this.#findMatchField = null;
    // Still focused: the blur is yet to run, and shows the match itself.
    if (!el?.isConnected || deepActiveElement(this.document) === el) return;
    if (this.#foundEditable() === el) this.#showFindMatch(el);
  }

  /**
   * Focuses `el` for the user: a find's match in it does not stop its focusin report.
   */
  #focus(el: HTMLElement) {
    this.#focusing = true;
    try {
      el.focus();
    } finally {
      this.#focusing = false;
    }
  }

  /**
   * The focused document root when it is editable as a whole (designMode, or a contenteditable
   * <body>/<html>), else null.
   */
  #editableRoot(): Element | null {
    const doc = this.document;
    const el = deepActiveElement(doc) ?? doc.body;
    if (!el || (el !== doc.body && el !== doc.documentElement)) return null;
    const editable = doc.designMode === "on" || (el as HTMLElement).isContentEditable;
    return editable ? el : null;
  }

  /**
   * The focused element, if it is editable and `target` is in it.
   */
  #focusedFieldUnder(target: EventTarget | null): Element | null {
    const el = deepActiveElement(this.document);
    if (!el || el === this.document.body || !isEditable(describe(el)).editable) return null;
    // The flattened tree: a click in a text field lands in its anonymous editor, which
    // contains() does not see, and in a shadow root, which it does not cross.
    for (let n = isNode(target) ? target : null; n; n = n.flattenedTreeParentNode) {
      if (n === el) return el;
    }
    return null;
  }

  /**
   * Esc's blur (Vimma:Blur), after the key events the parent sent this document before it
   * (insert-focus behaviour 10). Keys are input and the blur is a message, and the content
   * process does not always run input first: within a refresh interval of its last paint it
   * runs messages ahead of input (InputTaskManager.cpp,
   * GetPriorityModifierForEventLoopTurnForStrictVsyncAlignment). A key typed into a field
   * paints, so on a busy page the blur could take the field's focus before the keys typed after
   * it, which went to the page's body and were lost (#1873). While a key may still be on its
   * way (fewer keydowns here than `keys`, or the last of them with no keyup after it, as its
   * keypress comes before that), the blur waits for the input this process has already received: a
   * task of input priority runs after it, in order (TaskController.h, Task::PriorityCompare).
   * Vimma's messages that come meanwhile wait behind it the same way (receiveMessage), so `i`
   * right after Esc focuses after the blur, and `j` scrolls after the keys are in.
   */
  #blurAfterKeys(data: { gen?: unknown; keys?: unknown }) {
    const sent = data.keys;
    const count = this.#keys.count;
    if (!isIndex(sent) || count > sent || (count === sent && !this.#keyOpen)) {
      this.#blur(data);
      return;
    }
    this.#heldBlur = data;
    this.#afterInput(() => {
      this.#heldBlur = null;
      if (!this.#gone) this.#blur(data);
    });
  }

  /**
   * Runs `task` after the input this process has already received (#blurAfterKeys).
   */
  #afterInput(task: () => void) {
    Services.tm.dispatchToMainThread(task, Ci.nsIRunnablePriority.PRIORITY_INPUT_HIGH);
  }

  /**
   * Esc's blur: the focused element loses focus, unless a key typed after Esc moved it
   * (#keptByLaterKeys).
   */
  #blur(data: { gen?: unknown; keys?: unknown }) {
    if (isIndex(data.gen)) this.#blurGen = data.gen;
    const el = deepActiveElement(this.document);
    if (this.#keptByLaterKeys(data.keys, el)) {
      // The focus a later key gave stays, and decides the mode with this blur's gen.
      this.#report(el ?? this.document.body, "focusin");
      return;
    }
    if (!el || el === this.document.body) return;
    // In a dialog that can take focus, the dialog keeps it: a dialog that closes on Esc may
    // listen on itself rather than on the document (Element's search), and the next Esc, which
    // the page has first, must reach it (docs/specs/insert-focus.md, behaviour 14).
    const dialog = dialogAround(el);
    if (dialog) {
      // Reported as a recheck, which can only leave insert and which the hold of Esc never sets
      // aside: on a site whose every focus counts as a field (`insert = "always"`), a focusin
      // would take the tab back to insert at the next key the page gets.
      this.#dialogFocusing = dialog;
      try {
        (dialog as HTMLElement).focus({ preventScroll: true });
      } finally {
        this.#dialogFocusing = null;
      }
    } else (el as HTMLElement).blur();
    // The page's focus handlers ran: one may have removed this frame, and its actor with it.
    if (this.#gone) return;
    if (deepActiveElement(this.document) === el) (el as HTMLElement).blur();
  }

  /**
   * Whether keys the page handled after Esc's blur was asked for, but before it arrived, moved
   * the focus (insert-focus behaviour 8). `sent`: the keys the parent let through to this
   * document before it asked; the ones this document counted beyond that came after. Starts
   * the count again from nothing, so that a count that drifted (more keys here than the parent
   * saw) lasts until this blur only; the parent then counts more, and a blur falls back to a
   * plain one.
   * @param el  the focused element now
   */
  #keptByLaterKeys(sent: unknown, el: Element | null) {
    const before = isIndex(sent) ? sent : this.#keys.count;
    const first = this.#keys.focus.find((k) => k.n === before);
    this.#keys = { count: 0, focus: [] };
    return !!first && (first.el?.deref() ?? null) !== el;
  }

  /**
   * Tells the parent the user put text in this frame (Vimma:UserInput), so that a field the page
   * focused by itself is theirs (docs/specs/mcp-drive.md D13). A beforeinput is sent at most once
   * a second: one a second apart keeps the tab theirs, as any input within 5 s does.
   * @param always  a composition or a drop, always sent
   */
  #noteTyping(always: boolean) {
    const now = ChromeUtils.now();
    if (!always && now - this.#typedAt < 1000) return;
    this.#typedAt = now;
    this.sendAsyncMessage("Vimma:UserInput");
  }

  /**
   * Runs an agent's step that may run page listeners as "handling user input" (a click(), a
   * checkbox's click() in a fill): a focus they make is the page's, not the user's (#report).
   */
  #asAgent<T>(fn: () => T): T {
    const before = this.#agentPress;
    this.#agentPress = true;
    try {
      return fn();
    } finally {
      this.#agentPress = before;
    }
  }

  #recheck() {
    // A document that lost focus does not speak for the tab: the one that gained it does.
    if (!this.document.hasFocus()) return;
    this.#report(deepActiveElement(this.document) ?? this.document.body, "recheck");
  }

  #report(el: Element | null, trigger: "focusin" | "recheck") {
    if (!el || FRAMES.has(el.localName)) return;
    // `user`: the focus came from the user's input in this page (a click, Tab, a key the page
    // answered) or from this actor for a Vimma key (`i`, a hint), not from the page's script on
    // its own; after Esc only such a focus enters insert (docs/specs/insert-focus.md).
    const user =
      this.#focusing ||
      (!this.#agentPress && !!this.contentWindow?.windowUtils.isHandlingUserInput);
    this.sendAsyncMessage("Vimma:Focus", {
      descriptor: describe(el),
      trigger,
      user,
      gen: this.#blurGen,
    });
  }

  /**
   * Resolves once this page has painted at a new size, and that paint has reached the screen,
   * or after PAINTED_MAX_MS (a page whose refresh does not run, or that gets no new size). The
   * parent asks before it sends the size, over the same channel, so the page has its old size
   * now (native-swap, pagesPainted). Each refresh's frame callback, before that refresh lays out
   * and paints, looks at the page's size; once it has changed, a paint after that point is at
   * the new size. A paint before it, while this message waits for the size, is not: the page
   * paints whenever its refresh runs, also between the question and the size (#1680). Reading
   * innerWidth applies a size that came while the page could not lay out
   * (PresShell::FlushDelayedResize), which the refresh's paint would apply anyway. A paint is
   * on screen when the MozAfterPaint of its transaction fires
   * (nsPresContext::NotifyDidPaintForSubtree, on the compositor's DidComposite); the event goes
   * to the chrome event handler, which the page cannot reach.
   */
  #painted(): Promise<void> {
    const win = this.contentWindow;
    const handler = this.docShell?.chromeEventHandler;
    if (!win || !handler) return Promise.resolve();
    const utils = win.windowUtils;
    let size: string;
    try {
      size = `${win.innerWidth}x${win.innerHeight}`;
    } catch {
      // No docshell or pres context any more: the window is going away, and nothing of it will
      // paint.
      return Promise.resolve();
    }
    /** The last transaction before the page had its new size; null until then. */
    let before = null as number | null;
    return new Promise((resolve) => {
      let over = false;
      const done = () => {
        if (over) return;
        over = true;
        lazy.clearTimeout(timer);
        handler.removeEventListener("MozAfterPaint", onPaint);
        resolve();
      };
      // The parent stops waiting long before this; it only ends a wait nothing else ends, such
      // as that of a page that is not drawn, whose refresh never runs.
      const timer = lazy.setTimeout(done, PAINTED_MAX_MS);
      const onPaint = (e: Event) => {
        const id = (e as Event & { transactionId: number }).transactionId;
        if (e.isTrusted && before !== null && id > before) done();
      };
      // A transaction without invalidations fires no MozAfterPaint: each refresh checks whether
      // one was painted since and none waits for the screen any more.
      const check = () => {
        if (over) return;
        try {
          // Read also while no size came: it throws once the window has no docshell.
          const last = utils.lastTransactionId;
          if (before !== null && last > before && !utils.isMozAfterPaintPending) done();
          else win.requestAnimationFrame(frame);
        } catch {
          // The window was torn down since the last refresh (its tab closed, #1521): no paint
          // of it is coming, so the wait ends here rather than by its timer.
          done();
        }
      };
      const frame = () => {
        if (over) return;
        try {
          if (before === null && `${win.innerWidth}x${win.innerHeight}` !== size) {
            before = utils.lastTransactionId;
          }
        } catch {
          done();
          return;
        }
        Services.tm.dispatchToMainThread(check);
      };
      handler.addEventListener("MozAfterPaint", onPaint);
      win.requestAnimationFrame(frame);
    });
  }

  receiveMessage(msg: ChildMessage) {
    if ((!this.#heldBlur && !this.#waiting) || AHEAD_OF_A_BLUR.has(msg.name)) {
      return this.#receive(msg, false);
    }
    // Behind a held blur, in order: the keys typed before Esc, the blur, then this message.
    const blur = msg.name === "Vimma:Blur";
    this.#waiting++;
    if (blur) this.#blursWaiting++;
    return new Promise((resolve, reject) => {
      this.#afterInput(() => {
        this.#waiting--;
        if (blur) this.#blursWaiting--;
        try {
          resolve(this.#gone ? undefined : this.#receive(msg, true));
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  /** @param queued  it waited behind a held blur: the input received before it has run */
  #receive(msg: ChildMessage, queued: boolean) {
    switch (msg.name) {
      case "Vimma:Scroll":
        // pdf.js's presentation mode shows one page at a time: the scroll keys turn pages.
        if (this.#pdf?.turnPage(msg.data.kind, msg.data.count)) return true;
        return this.#scroll.scroll(
          msg.data.kind,
          msg.data.count,
          msg.data.instant === true,
          msg.data.step,
        );
      case "Vimma:PdfTheme":
        // A theme change (V12): the token sheet again.
        this.#pdf?.setTheme(msg.data?.css);
        return undefined;
      case "Vimma:PdfOp":
        // An operation name and a number (docs/security/20-pdf-viewer.md section 20, V7), checked
        // again by the adapter; only the top-level viewer has one. A report follows each, even when
        // it changed nothing, so the parent hears that it was run (`state.pdf`).
        this.#pdfOps++;
        this.#pdf?.run(msg.data);
        this.#pdf?.schedule();
        return undefined;
      case "Vimma:PdfZoom":
        // The tab's full zoom changed (#1040): a report at the new zoom, which a zoom that keeps
        // the page's layout would not otherwise bring. No data, nothing run in the viewer.
        this.#pdf?.schedule();
        return undefined;
      case "Vimma:PdfWhere":
        // Where the view is, for a mark (docs/specs/pdf-mode.md decision 11).
        return this.#pdf?.position() ?? null;
      case "Vimma:PdfLinkPage": {
        // `F` on an internal link of the last hints (decision 16): the page it goes to.
        const { gen, id } = msg.data ?? {};
        if (!this.#pdf || !isIndex(gen) || !isIndex(id) || gen !== this.#hints.gen) return 0;
        const el = this.#hints.els[id]?.deref();
        const pdf = this.#pdf;
        return el?.isConnected ? new Promise((resolve) => pdf.linkPage(el, resolve)) : 0;
      }
      case "Vimma:Painted":
        // A hidden window is about to be shown at a new size (private-swap-macos, #773).
        return this.#painted();
      case "Vimma:ScrollFraction":
        // Where an agent tab is scrolled to (docs/specs/mcp-drive.md D16).
        return this.#scroll.fraction();
      case "Vimma:Blur":
        // A blur that waited behind another message has had the keys sent before it: holding it
        // again would put it behind the messages that came after it.
        if (queued) this.#blur(msg.data ?? {});
        else this.#blurAfterKeys(msg.data ?? {});
        return undefined;
      case "Vimma:FocusInput":
        return this.#focusInput(msg.data?.count);
      case "Vimma:FocusLast":
        return this.#focusLast();
      case "Vimma:ReportFocus": {
        // The parent set aside this document's report of a focus its script made after Esc, and
        // a key the user pressed into the page has ended that hold: the focus as it is now
        // decides the mode (docs/specs/insert-focus.md, behaviour 13). Carries no data.
        const doc = this.document;
        if (doc.hasFocus()) this.#report(deepActiveElement(doc) ?? doc.body, "focusin");
        return undefined;
      }
      case "Vimma:SuggestionsOpen":
        return this.#suggestionsOpen();
      case "Vimma:LoginField":
        return loginFieldReply(this.document);
      case "Vimma:LoginOpen":
        return openLoginList(this.document, (el) => this.#focusAtEnd(el), this.manager);
      case "Vimma:LoginList":
        return loginListReply(this.document, msg.data);
      case "Vimma:Edit": {
        // ctrl+w, ctrl+u, ctrl+h after the page left them alone (key-handling-batch § 2): the
        // editor's own command on the focused text field, so undo works.
        const command = msg.data?.command;
        if (!INSERT_EDIT_COMMANDS.includes(command)) return undefined;
        if (this.document.hasFocus() && this.#inEditable()) this.docShell?.doCommand(command);
        return undefined;
      }
      case "Vimma:ScrollAreas":
        return this.#scroll.scrollAreas();
      case "Vimma:ScrollAreaPick":
        return this.#scroll.pickArea(msg.data?.index);
      case "Vimma:ScrollAreaClear":
        this.#scroll.clearArea();
        return undefined;
      case "Vimma:ScrollPosition":
        return this.#scroll.position();
      case "Vimma:FindAnchor":
        return this.#findAnchor();
      case "Vimma:FindClosed":
        return this.#findClosed();
      case "Vimma:FindStep":
        this.#findGaveBack = null;
        return undefined;
      case "Vimma:Selection": {
        // An agent's read (docs/specs/vimma-mcp.md, decision 4): the page's selected text, if
        // any, cut at `max` characters; a copy, nothing in the page changes.
        const max = Math.max(0, Math.min(Number(msg.data?.max) || 0, 500000));
        const text = this.contentWindow?.getSelection()?.toString() ?? "";
        // By code point: a cut through a surrogate pair would leave half a character.
        return text ? [...text].slice(0, max).join("") : null;
      }
      case "Vimma:ScrollTo":
        this.#scroll.scrollTo(msg.data);
        return undefined;
      case "Vimma:Grep":
        return this.#grep.search(msg.data);
      case "Vimma:GrepPreview":
        return this.#grep.preview(msg.data);
      case "Vimma:GrepJump":
        return this.#grep.jump(msg.data);
      case "Vimma:GrepEnd":
        this.#grep.end();
        return undefined;
      case "Vimma:CollectHints":
        return this.#collectHints(msg.data);
      case "Vimma:HintsMoved":
        return this.#hintsMoved(msg.data);
      case "Vimma:ActivateHint":
        return this.#activateHint(msg.data);
      case "Vimma:Hover":
        return this.#hoverMessage(msg.data);
      case "Vimma:HoverEmbedder":
        this.#hoverEmbedder(msg.data);
        return undefined;
      case "Vimma:AgentElement":
        return this.#agent.element(msg.data);
      case "Vimma:AgentQuiet":
        return this.#agent.quiet(msg.data);
      case "Vimma:AgentConsole":
        return this.#agent.consoleEntries(msg.data);
      case "Vimma:AgentWaitText":
        return this.#agent.waitText(msg.data);
      case "Vimma:AgentCards":
        return this.#agent.cards();
      case "Vimma:AgentSecretFields":
        return this.#agent.secretFields();
      case "Vimma:AgentTypedEditors":
        return this.#agent.typedEditors();
      case "Vimma:AgentStorage":
        return this.#agent.pageStorage(msg.data);
      case "Vimma:AgentTotal":
        return this.#agent.total();
      case "Vimma:AgentOutline":
        return this.#agent.outline();
      case "Vimma:AgentText":
        return this.#agent.text(msg.data);
      case "Vimma:AgentSensitiveShown":
        return this.#agent.sensitiveShown();
      case "Vimma:Caret": {
        // Only the frame with focus has the user's caret (the parent sends to that one).
        const win = this.contentWindow;
        if (!isCaretMessage(msg.data) || !win || !this.document.hasFocus()) return false;
        const selCon = this.#selCon();
        if (!selCon) return false;
        return this.#caret.run(win, selCon, msg.data);
      }
      case "Vimma:LinkUrls":
        return this.#linkUrls(msg.data);
      case "Vimma:Block": {
        // Element focus (docs/specs/element-focus.md): the parent sends to the frame whose
        // block a label chose, and to the frames around it, which only report their scrolls.
        const win = this.contentWindow;
        if (!win) return null;
        return this.#block.run(win, msg.data, {
          take: (gen, id) => {
            if (gen !== this.#hints.gen) return null;
            const el = this.#hints.els[id]?.deref() ?? null;
            this.#hints = HINTS_NONE;
            return el;
          },
          // `v` on a block: copy mode starts with the block selected, as with a mouse selection.
          enterCopyMode: (line) => {
            const selCon = this.#selCon();
            if (!selCon) return false;
            if (this.#caret.run(win, selCon, { op: "enter" }) !== true) return false;
            if (line) this.#caret.run(win, selCon, { op: "line" });
            return true;
          },
          send: (name, data) => this.sendAsyncMessage(name, data),
        });
      }
    }
  }

  /**
   * `gy` (docs/specs/copy-link-url.md): the URLs of the links at copy mode's caret or selection
   * (`caret`), or of the focused link, else of the one link around the selection on screen
   * (`focus`, normal mode).
   * Only the frame with focus answers, as for copy mode; null for a malformed message, an
   * unfocused frame, or `caret` while copy mode is off here.
   */
  #linkUrls(data: { from?: unknown } | null | undefined) {
    const from = data && typeof data === "object" ? data.from : undefined;
    if (from !== "caret" && from !== "focus") return null;
    const win = this.contentWindow;
    if (!win || !this.document.hasFocus()) return null;
    const sel = win.getSelection();
    if (from === "caret")
      return this.#caret.on && sel ? linkUrls(linksOfSelection(win, sel)) : null;
    const link =
      focusedLink(this.document) ??
      (sel && selectionOnScreen(sel, win) ? linkAroundSelection(win, sel) : null);
    return linkUrls(link ? [link] : []);
  }

  /**
   * The frame's nsISelectionController, got as ViewSourcePageChild gets it; null once the frame
   * has lost its docshell.
   */
  #selCon() {
    return (
      this.docShell
        ?.QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsISelectionDisplay)
        .QueryInterface(Ci.nsISelectionController) ?? null
    );
  }

  /**
   * Where a find starts (spec m1-find): Vim searches from the cursor, so a selection or caret
   * still on screen stays where it is; otherwise the caret goes to the top of the viewport (left
   * alone when an element has focus: Firefox starts there; and in pdf.js, which finds itself).
   * Then the find's typed-text buffer is reset with a search that cannot match: nsITypeAheadFind
   * starts its first search at the first rendered match from the document start (its viewport
   * clip is ignored), and a search that extends the previous text continues from the previous
   * search's start; a non-empty, unrelated buffer makes it start at the caret.
   */
  #findAnchor() {
    const win = this.contentWindow;
    const doc = this.document;
    if (!win || doc.contentType === "application/pdf") return;
    const sel = win.getSelection();
    const active = deepActiveElement(doc);
    // A blur still to come (Esc's, behaviour 10) has left the field as far as the user knows.
    const leaving = this.#heldBlur !== null || this.#blursWaiting > 0;
    const focused = !leaving && active && active !== doc.body && active !== doc.documentElement;
    if (sel && !focused && !selectionOnScreen(sel, win)) {
      try {
        const pos = win.scrollY || win.scrollX ? doc.caretPositionFromPoint(1, 1) : null;
        if (pos?.offsetNode) sel.collapse(pos.offsetNode, pos.offset);
        else sel.removeAllRanges();
      } catch {
        // a position that cannot hold the caret (inside a text control): leave the selection
      }
    }
    try {
      // FinderChild's Finder (toolkit/actors/FinderChild.sys.mjs) owns this frame's
      // nsITypeAheadFind; Firefox has no API to start a find at a point.
      const typeahead = this.manager.getActor("Finder")?.finder?._fastFind;
      typeahead?.find(NO_MATCH, false, FIND_INITIAL, true);
    } catch (e) {
      console.error("vimma: find start", e);
    }
  }

  /**
   * The hint targets of this frame (m1-hints). Rects are in this frame's CSS pixels; the parent
   * offsets them by the frame rects the embedding frame's child reports. An agent's collection
   * (`texts`, docs/specs/mcp-drive.md D12) gets each link's text too; an agent's
   * `vimma_elements` (`elements`, docs/specs/mcp-forms.md F2-F6) gets every kind, disabled
   * controls included, each described, with the frame's forms, and keeps its elements apart from
   * the user's (F4). A top frame without a size yet is given time to get one first (#sized).
   * A smooth scroll this frame started is finished first; one taken over since is waited for
   * (m1-hints, issues #1308 and #1337).
   * @param data  `hoverToo`: an agent's list asked with the kind hover also lists what only hovering does
   *   something with (docs/specs/hover.md decision 10); `filterTexts`: the user's collection
   *   with `hint_filter = "text"` gets each target's text for the filter, never a field's value
   *   (docs/specs/hint-text-filter.md decision 6); `query` and `kinds`: an agent's list asked
   *   with a query reaches the whole page, its matches off screen after what is on screen, each
   *   marked, and its off-screen count is of the matches past them
   *   (docs/specs/agent-browser-parity.md P14)
   */
  async #collectHints(data: {
    gen: number;
    linksOnly: boolean;
    blocks?: boolean;
    texts?: boolean;
    elements?: boolean;
    hover?: boolean;
    hoverToo?: boolean;
    regionsToo?: boolean;
    filterTexts?: boolean;
    probe?: boolean;
    query?: unknown;
    kinds?: unknown;
    also?: unknown;
    keep?: unknown;
  }) {
    const gen = data?.gen;
    const win = this.contentWindow;
    if (!isIndex(gen) || !win) return null;
    const elements = data.elements === true;
    const texts = data.texts === true && !elements;
    const filterTexts = data.filterTexts === true && !elements && !texts;
    // A wheel before these labels answers for none of them (PageScroll.wheelSeen).
    if (!elements && !texts) this.#scroll.forgetWheels();
    // Collections that wait can end out of order. Generations only grow, so a stored newer
    // generation means a newer collection of the same kind answered meanwhile; the elements it
    // stored are the ones the parent acts on, and they stay.
    const overtaken = () => {
      const stored = elements ? this.#agent.listed : texts ? null : this.#hints;
      return !!stored && stored.gen > gen;
    };
    if (!this.browsingContext?.parent && !hasSize(win)) {
      if (!(await this.#sized(win)) || overtaken()) return null;
    }
    // Labels go where the targets are once a scroll ends, not where it is passing (#1308): a
    // smooth scroll this frame started is finished at once; one that something else took over,
    // or a snapped one, is waited for, a snapped one also before it has moved (#1400).
    const running = this.#scroll.finish();
    if (running) {
      await this.#scroll.settled(new Set([running.target]), running.starting);
      if (overtaken() || !this.contentWindow) return null;
    }
    const t0 = ChromeUtils.now();
    const { targets: shown, frames } = collectTargets(win, {
      linksOnly: data.linksOnly === true && !elements,
      blocks: data.blocks === true && !elements,
      disabled: elements,
      hover: data.hover === true && !elements && !texts,
      hoverToo: data.hoverToo === true && elements,
      // agent-browser-parity-2 behaviour 1: an agent sends keys to a widget; a person's hint
      // clicks, and a click on a list's wrapper does nothing a person wants (decision 1).
      widgets: elements,
      // agent-browser-parity-2 behaviour 12: an agent's list asked with the kind region only.
      regions: data.regionsToo === true && elements && data.probe !== true,
    });
    // An agent's wait (agent-browser-parity behaviour 10) looks and keeps nothing.
    const probe = elements && data.probe === true;
    // agent-browser-parity P14: a query reaches the whole page; a wait's stays on screen.
    const kinds =
      Array.isArray(data.kinds) && data.kinds.every((k) => typeof k === "string")
        ? (data.kinds as string[])
        : undefined;
    // docs/specs/agent-act-by-match.md behaviour 12: a fill's matches are found in one
    // collection, so each further match's words and kinds are searched for too.
    const tests: { query: string; kinds?: string[] }[] =
      typeof data.query === "string"
        ? [
            { query: data.query, ...(kinds ? { kinds } : {}) },
            ...(Array.isArray(data.also) ? (data.also as unknown[]) : []).flatMap((t) => {
              const o = t as { query?: unknown; kinds?: unknown };
              return typeof o?.query === "string" &&
                Array.isArray(o.kinds) &&
                o.kinds.every((k) => typeof k === "string")
                ? [{ query: o.query, kinds: o.kinds as string[] }]
                : [];
            }),
          ]
        : [];
    const fits = (info: Parameters<typeof agentElementMatches>[0]) =>
      tests.some((t) => agentElementMatches(info, t));
    const whole =
      elements && !probe && typeof data.query === "string"
        ? findOffScreen(
            win,
            (el) => {
              try {
                return fits(matchInfoOf(el));
              } catch {
                // An element the description cannot read is not matched, as a list leaves it out.
                return false;
              }
            },
            undefined,
            shown.length,
          )
        : null;
    let targets = whole ? [...shown, ...whole.found] : shown;
    let described = elements
      ? describeAgentElements(
          targets.map((t) => t.el),
          new Set(targets.filter((t) => t.hoverOnly).map((t) => t.el)),
          targets.map((t) => (t.offscreen ? null : t.rect)),
          {
            regions: targets.map((t) => (t.region ? { clipped: !!t.clipped } : null)),
          },
        )
      : null;
    // A long run of alike nameless elements (a large grid) is listed up to NAMELESS_RUN_MAX
    // (m1-hints, "Follow-up: parts of a listening container"): each one's caption gives its
    // place, and a query's matches past the cap are kept, so that none is out of reach. Only a
    // list without a query says how many it left out: a query's list leaves out what it does not
    // match anyway.
    let alike = 0;
    if (described && !probe) {
      const query = typeof data.query === "string" ? data.query : undefined;
      const infos = described.elements;
      const places = described.places;
      const keep = targets.map(
        (_, i) =>
          (places[i]?.n ?? 0) <= NAMELESS_RUN_MAX || (query !== undefined && fits(infos[i]!)),
      );
      const left = keep.filter((k) => !k).length;
      if (left) {
        targets = targets.filter((_, i) => keep[i]);
        described = { ...described, elements: infos.filter((_, i) => keep[i]) };
        if (query === undefined) alike = left;
      }
    }
    // An agent's collection is never followed through the user's targets: the user's targets of
    // this frame stay as they were, and an agent's elements are kept apart.
    let kept = false;
    if (elements) {
      if (!probe) {
        kept = this.#agent.store({ gen, els: targets.map((t) => new WeakRef(t.el)) }, data.keep);
      }
    } else if (!texts) {
      this.#hints = {
        gen,
        els: targets.map((t) => new WeakRef(t.el)),
        // The border box, read again: a target's rect above is clipped to the viewport and, for
        // a block, its first line, so it would not show every move. Layout is flushed already.
        at: targets.map((t) => corner(t.el)),
        frames: frames.map((f) => ({ el: new WeakRef(f.el), at: corner(f.el) })),
        page: { x: win.scrollX, y: win.scrollY },
      };
    }
    // agent-browser-parity behaviour 8: how many more there are above and below the list; with a
    // query, how many more matches (P14).
    const offscreen = whole ? whole.more : elements && !probe ? countOffScreen(win) : null;
    return {
      targets: targets.map((t, id) => ({
        id,
        rect: t.rect,
        kind: t.kind,
        href: t.href,
        text: texts
          ? linkText(t.el)
          : filterTexts
            ? targetText(t.el, t.kind, t.hoverKind)
            : undefined,
        blockKind: t.blockKind,
        box: t.box,
        hoverKind: t.hoverKind,
        agent: described?.elements[id],
        ...(t.offscreen ? { offscreen: true } : {}),
      })),
      frames: frames.map((f) => ({ id: f.bc.id, rect: f.rect })),
      ...(described
        ? {
            forms: described.forms,
            ...(offscreen ? { offscreen } : {}),
            ...(alike ? { alike } : {}),
          }
        : {}),
      // agent-browser-parity P14, since changed: the parent says the agent's labels stand only
      // when every frame that answered still holds them.
      ...(kept ? { kept: true } : {}),
      ms: ChromeUtils.now() - t0,
    };
  }

  /**
   * A wheel over the page while the labels of collection `gen` show (m1-hints, issue #1337):
   * resolves, once the scroll it started under the point `x`, `y` (viewport CSS pixels) has
   * ended (PageScroll.settled), whether the labels may no longer sit on their targets. False
   * only when every target of this frame is where it was collected: the wheel was at the
   * page's end, or the page took it for itself (a map, a canvas app). True when the wheel was
   * over a subframe, whose scroll this frame does not see, or when `gen` is not this frame's
   * last collection.
   * The wait starts once the wheel has reached the page (issues #1375 and #1430), and a wheel
   * that can scroll its way (`dx`, `dy`, `shift`) is waited for from its first scroll event:
   * the page hands its smooth scroll to APZ, which learns of it at the next paint, and on a busy
   * machine that came after the quiet time, which had the labels kept where the page had been.
   * A wheel with ctrl, alt or meta (`other`: zoom, history) or over a subframe is waited for as
   * before, from now.
   */
  async #hintsMoved(
    data:
      | {
          gen?: unknown;
          x?: unknown;
          y?: unknown;
          dx?: unknown;
          dy?: unknown;
          shift?: unknown;
          other?: unknown;
        }
      | undefined,
  ): Promise<boolean> {
    const win = this.contentWindow;
    const gen = data?.gen;
    if (!win || !isIndex(gen) || gen !== this.#hints.gen) return true;
    const x = Number(data?.x);
    const y = Number(data?.y);
    const point = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    const dx = Number(data?.dx);
    const dy = Number(data?.dy);
    const under = scrollersUnder(win, point);
    const scrolling =
      !!point &&
      !under.frame &&
      Number.isFinite(dx) &&
      Number.isFinite(dy) &&
      data?.other === false;
    if (!scrolling) {
      await this.#scroll.settled(under.targets);
    } else {
      const until = ChromeUtils.now() + SETTLE_MAX_MS;
      const seen = await this.#scroll.wheelSeen(point, WHEEL_WAIT_MS);
      if (gen !== this.#hints.gen) return true;
      // Only a wheel that can scroll and has not moved anything yet waits for its first
      // scroll event. One the page cancelled may still be scrolled by its script a frame later
      // (a smooth-scrolling library), one under way or that cannot scroll has nothing to wait
      // for, and one not seen in time (its point read otherwise, as under a pinch zoom) is
      // unknown: those wait for quiet from now, after the wheel has reached the page.
      const starting =
        !!seen &&
        !seen.prevented &&
        !this.#targetsMoved(win) &&
        wheelCanScroll(win, under.targets, { dx, dy, shift: data?.shift === true });
      await this.#scroll.settled(under.targets, starting, until - ChromeUtils.now());
    }
    this.#scroll.forgetWheels();
    if (under.frame || gen !== this.#hints.gen) return true;
    return this.#targetsMoved(win);
  }

  /**
   * Whether any target of this frame's last collection, or the page, is no longer where it was
   * collected.
   */
  #targetsMoved(win: Window) {
    const { els, at, frames, page } = this.#hints;
    const moved = (a: { x: number; y: number }, b: { x: number; y: number } | undefined) =>
      !b || Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5;
    if (moved({ x: win.scrollX, y: win.scrollY }, page)) return true;
    const gone = (el: Element | undefined) => !el?.isConnected;
    return (
      els.some((ref, i) => {
        const el = ref.deref();
        return gone(el) || moved(corner(el as Element), at[i]);
      }) ||
      frames.some((f) => {
        const el = f.el.deref();
        return gone(el) || moved(corner(el as Element), f.at);
      })
    );
  }

  /**
   * Waits, at most HINT_SIZE_WAIT_MS, for this top frame's viewport to have a size; false when
   * its document went away meanwhile. The parent sends a tab its size after a layout of its
   * <browser>, and on a busy chrome (its refresh driver waiting on a slow compositor) that can
   * come after the page loaded: a fresh hidden tab can be complete at 0 by 0, where no element is
   * on screen, and an agent's `f` there listed no link (#605). Out of time, the page is collected
   * as it is.
   */
  async #sized(win: Window) {
    const doc = win.document;
    const until = ChromeUtils.now() + HINT_SIZE_WAIT_MS;
    const test = Cu.isInAutomation ? VimmaChild._sizePollMsForTests : null;
    const poll = test ?? SIZE_POLL_MS;
    VimmaChild._sizeWaitsForTests++;
    try {
      while (!hasSize(win) && ChromeUtils.now() < until) {
        // A chrome timer: a hidden tab's page timers are held to one a second.
        await new Promise((resolve) => lazy.setTimeout(resolve, poll));
        try {
          if (!this.manager?.isCurrentGlobal || this.document !== doc) {
            return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    } finally {
      VimmaChild._sizeWaitsForTests--;
    }
  }

  /**
   * Whether `el` is still in this frame's document, and that document is still the frame's.
   * Connected alone is not enough: a page can adopt a listed element into another document (a
   * frame of its own), where a click or fill would act outside the frame the parent checked
   * (security.md M25). Nor is this actor's document: once a navigation in this process has
   * replaced the page, the actor keeps the old document until it is destroyed, while its
   * window is no longer current (JSWindowActorChild::GetContentWindow returns null; issue
   * #1028).
   */
  #onPage(el: Element | null | undefined): el is Element {
    try {
      return (
        !!el?.isConnected && el.ownerDocument === this.document && !!this.manager?.isCurrentGlobal
      );
    } catch {
      return false; // the actor was destroyed with its document
    }
  }

  /**
   * The page function an agent's form submission calls just before its check, for a test
   * (`_beforeSubmitCheckForTests`); null outside automation, whoever set it (security.md M28).
   */
  #beforeSubmitCheck() {
    const test = Cu.isInAutomation ? VimmaChild._beforeSubmitCheckForTests : null;
    return test;
  }

  /**
   * Follows a target of the last collection: a text field gets focus (its focusin report enters
   * insert), a select opens its list, anything else a click. Only the parent sends this, for a
   * label the user typed in chrome, so the press is the user's gesture in the page: their
   * transient user activation, as a click would give (user-gesture.mts; issue #1303). An
   * agent's click reaches #press through AgentPage, never through here (mcp-forms F8).
   */
  #activateHint(data: { gen: number; id: number }) {
    if (!isIndex(data?.gen) || !isIndex(data?.id) || data.gen !== this.#hints.gen) return false;
    const el = this.#hints.els[data.id]?.deref();
    this.#hints = HINTS_NONE;
    // Not on a page this process has replaced since the labels were drawn (issue #1028).
    const win = this.contentWindow;
    if (!win || !this.#onPage(el)) return false;
    const html = el as HTMLElement;
    // Before the text fields: a select is one for insert mode (core isEditable), and its focus
    // alone left the list closed.
    if (el.localName === "select") {
      const select = el as HTMLSelectElement;
      this.#focus(html);
      // A disabled select opens nothing: no activation is given for it.
      if (select.disabled || select.matches(":disabled")) return true;
      try {
        asUserGesture(win, () => select.showPicker());
      } catch {
        // A hidden select, or one the page removed on focus: it keeps focus, and Alt+Down
        // opens it.
      }
      return true;
    }
    if (el.localName !== "a" && isEditable(describe(el)).editable) {
      this.#focusAtEnd(html);
      return true;
    }
    return asUserGesture(win, () => this.#press(el));
  }

  /**
   * The user's hover (docs/specs/hover.md decision 3): `hover` a target of the last collection,
   * or `release` it. Only the parent sends this, for a label the user typed in chrome, for
   * `hover.release` and for the release triggers, so the events are dispatched by this actor and
   * reach the page trusted, as a real pointer's do. An agent's hover never comes through here.
   */
  #hoverMessage(data: { op?: unknown; gen?: unknown; id?: unknown } | undefined): {
    hovered: boolean;
    text?: string;
  } {
    if (data?.op === "release") {
      if (this.#hover.release()) this.#afterHoverLink();
      this.#hoverByAgent = false;
      return { hovered: false };
    }
    if (data?.op !== "hover" || !isIndex(data.gen) || !isIndex(data.id)) return { hovered: false };
    if (data.gen !== this.#hints.gen) return { hovered: false };
    const el = this.#hints.els[data.id]?.deref();
    // Not on a page this process has replaced since the labels were drawn (issue #1028).
    if (!this.contentWindow || !this.#onPage(el)) return { hovered: false };
    const wasLink = this.#hoverInLink;
    this.#hoverInLink = inLink(el);
    // Moving off a link onto something else: the preview its hover set goes, as a mouse's would.
    const reply = this.#hover.hover(el, {
      dispatch: (target, event) => target.dispatchEvent(event),
      onEnd: () => this.#hoverEnded(),
    });
    this.#hoverByAgent = false;
    if (wasLink && !this.#hoverInLink) this.#leaveLink();
    return reply;
  }

  /**
   * An agent's hover (docs/specs/hover.md decision 3, security.md M67), from AgentPage for the
   * `hover` op of `Vimma:AgentElement`, which the parent sends only from `agent-hover` after the
   * gate: the events are dispatched as the page's own, untrusted, as an agent's click's mouse
   * events are (M26), and never set the link preview. A user's hover of a link it replaces lets
   * the preview go, as a mouse moving off the link would.
   * @param el  an element of the agent's current list, on this page
   */
  #agentHover(el: Element) {
    const wasLink = this.#hoverInLink;
    this.#hoverInLink = false;
    this.#hover.hover(el, {
      dispatch: (target, event) => dispatchAsPage(target, [event]),
      onEnd: () => this.#hoverEnded(),
    });
    this.#hoverByAgent = true;
    if (wasLink) this.#leaveLink();
    return true;
  }

  /**
   * One event of an agent's key (`vimma_press`, docs/specs/agent-browser-parity.md P16;
   * security.md M108), built with the page's own KeyboardEvent and dispatched as the page's
   * script would (page-events.mts), so the page sees it untrusted: Firefox runs none of its
   * default actions (EditorBase and HTMLInputElement act only on a trusted key, so no text is
   * typed, no caret or focus moves and no form is submitted), the page's listeners do not run
   * as "handling user input", and it never reaches the browser window's keys, which are in
   * another process. No modifier is set.
   * @returns whether the page prevented its default; null when it was not sent
   */
  #agentKey(
    el: Element,
    type: "keydown" | "keypress" | "keyup",
    {
      key,
      code,
      keyCode,
      charCode,
    }: { key: string; code: string; keyCode: number; charCode: number },
  ): boolean | null {
    const win = this.contentWindow;
    if (!win || !this.#onPage(el)) return null;
    const event = new win.KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      key,
      code,
      keyCode,
      charCode,
      which: keyCode || charCode,
    });
    dispatchAsPage(el, [event]);
    return event.defaultPrevented;
  }

  /** An agent's release: only an agent's hover, never the user's. */
  #agentHoverRelease() {
    if (!this.#hoverByAgent || !this.#hover.held) return false;
    this.#hoverByAgent = false;
    this.#hover.release();
    return true;
  }

  /** The hover ended in this document by itself: the parent clears its status. */
  #hoverEnded() {
    this.#afterHoverLink();
    this.#hoverByAgent = false;
    try {
      this.sendAsyncMessage("Vimma:HoverEnded");
    } catch {
      // the actor is being destroyed: the parent hears of it from didDestroy
    }
  }

  /** A hover over a link put its URL in the link preview (a trusted mouseover): it goes. */
  #afterHoverLink() {
    if (this.#hoverInLink) this.#leaveLink();
    this.#hoverInLink = false;
  }

  /**
   * Locks (or releases) the `<iframe>` element's chain of a hovered subframe (docs/specs/hover.md
   * decision 12). The parent names the subframe by the browsing context it asked to hover; it is
   * taken only when it is this frame's own child, embedded in this frame's document.
   */
  #hoverEmbedder(data: { op?: unknown; frame?: unknown } | undefined) {
    if (data?.op === "release") {
      this.#hover.releaseEmbedder();
      return;
    }
    if (data?.op !== "lock" || !isIndex(data.frame)) return;
    const child = BrowsingContext.get(data.frame as number);
    const frame = child?.embedderElement;
    if (!child || child.parent !== this.browsingContext || !frame) return;
    if (frame.ownerDocument !== this.document || !this.#onPage(frame)) return;
    this.#hover.lockEmbedder(frame);
  }

  /**
   * A click as the user's hints and an agent's `vimma_activate` make it: mouseover, mousedown
   * and mouseup, for pages that act on them (menus, Google's jsaction), then click(), whose
   * activation behaviour follows links. The user's hint dispatches the mouse events from this
   * actor, so the page sees them trusted (EventDispatcher::DispatchDOMEvent stamps an event
   * that system code dispatches), as it would a real press. An agent's are dispatched as the
   * page's own script would (page-events.mts; issue #1321), so they are untrusted: Gecko then
   * neither focuses a link on the mousedown nor shows its URL in the user's window, and the
   * page runs their listeners without "handling user input". click() is called by this actor
   * in both cases, so the page sees a trusted click (mcp-forms F8). Neither gives transient
   * user activation itself: the user's hint wraps the press in asUserGesture, an agent's never.
   * `still`: checked after the mouse events; when false, no click. `detail`: the click count
   * the mouse events carry, 1 and 2 for the presses of an agent's double-click
   * (agent-browser-parity P17); click() sets its own.
   * @returns whether it clicked
   */
  #press(
    el: Element,
    still: () => boolean = () => true,
    { agent = false, detail }: { agent?: boolean; detail?: 1 | 2 } = {},
  ): boolean {
    // A page this process has replaced since (#onPage): nothing to press.
    const win = this.contentWindow;
    if (!win || !this.#onPage(el)) return false;
    const html = el as HTMLElement;
    const init = { ...this.#pointAt(el, win), ...(detail ? { detail } : {}) };
    const events = ["mouseover", "mousedown", "mouseup"].map(
      (type) => new win.MouseEvent(type, { ...init, buttons: type === "mousedown" ? 1 : 0 }),
    );
    if (agent) {
      // Untrusted: they set no link preview, so there is no hover to end, and the user's own
      // hover in their window is left alone.
      dispatchAsPage(el, events);
    } else {
      for (const event of events) el.dispatchEvent(event);
      if (inLink(el)) this.#leaveLink();
    }
    if (!this.#onPage(el) || !still()) return false;
    // SVG elements have no click(): dispatch the click event for them.
    const click = () =>
      typeof html.click === "function"
        ? html.click()
        : el.dispatchEvent(new win.MouseEvent("click", init));
    if (agent) this.#asAgent(click);
    else click();
    return true;
  }

  /** A left button's mouse event at the middle of `el`, as #press sends them. */
  #pointAt(el: Element, win: Window) {
    const r = el.getBoundingClientRect();
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
      button: 0,
    };
  }

  /**
   * The dblclick that ends an agent's double-click (agent-browser-parity P17; security.md M110),
   * after its two presses: untrusted, as the press's own mouse events are, so that it gives the
   * page no user activation and no default action of the browser's (a dblclick has none but
   * the text selection a trusted one makes, which this does not).
   * @returns whether it was sent
   */
  #agentDblclick(el: Element): boolean {
    const win = this.contentWindow;
    if (!win || !this.#onPage(el)) return false;
    dispatchAsPage(el, [new win.MouseEvent("dblclick", { ...this.#pointAt(el, win), detail: 2 })]);
    return true;
  }

  /**
   * Ends the link hover #press began on a link: its trusted mouseover, and the focus its trusted
   * mousedown gives the link (Element::PostHandleEventForLinks), each put the link's URL in the
   * window's link preview (Element::GetEventTargetParentForLinks), where it stayed until another
   * document loaded, since no pointer leaves the link (#1309). This is what a mouseout does there
   * (nsDocShell::OnLeaveLink), without one: the page sees the pointer stay on the element, so a
   * menu that opened on the hover stays open. Only after a press in a link: the call clears
   * whatever the window shows, the user's own hover included. The user's hints only: an agent's
   * press sends untrusted events, which never set the preview (page-events.mts, #1321).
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

  /**
   * Focuses the text field that last took focus in this document, if it is still in it, visible
   * and editable (`i`, docs/specs/insert-focus.md).
   * @returns whether it took focus
   */
  #focusLast(): boolean {
    const el = this.#lastField?.deref() as HTMLElement | undefined;
    if (!el?.isConnected || el.ownerDocument !== this.document) return false;
    if (!isEditable(describe(el)).editable || !el.checkVisibility({ visibilityProperty: true })) {
      return false;
    }
    return this.#focusAtEnd(el);
  }

  /**
   * Focuses the visible text field a count picks (`i`, `gi`: the first; `3gi`: the third,
   * clamped to the last), in document order, among those that can take focus: a
   * `role=searchbox` that is not a field (`contenteditable="false"`, no `tabindex`) cannot, and
   * insert with nothing focused would give every key to the page's shortcuts (#2020).
   * @returns whether one took focus
   */
  #focusInput(count?: number): boolean {
    const fields = [...this.document.querySelectorAll(TEXT_FIELDS)].filter(
      (el) =>
        el.localName !== "select" &&
        isEditable(describe(el)).editable &&
        el.checkVisibility({ visibilityProperty: true }) &&
        Services.focus.elementIsFocusable(el, 0),
    );
    const el = fields[inputIndex(Number(count) || undefined, fields.length)] as
      HTMLElement | undefined;
    return !!el && this.#focusAtEnd(el);
  }

  /**
   * Focuses `el` for `i`, `gi` or a hint, and puts its caret at the end of its text unless the
   * user has been in it or the page moved its selection on focus: a page fills its field from
   * markup with the selection at 0, where a scripted focus keeps it (#1522).
   * @returns whether it took focus
   */
  #focusAtEnd(el: HTMLElement): boolean {
    this.#focus(el);
    if (deepActiveElement(this.document) !== el) return false;
    if (this.#userFields.has(el)) return true;
    try {
      if (el.localName === "input" || el.localName === "textarea") {
        // The field's own editor: setSelectionRange throws, and selectionStart is null, for an
        // email or number input.
        const editor = (el as HTMLInputElement).editor;
        if (!editor || !atStart(editor.selection, editor.rootElement)) return true;
        editor.endOfDocument();
      } else if (el.isContentEditable) {
        const sel = this.document.getSelection();
        if (!sel || !atStart(sel, el, true)) return true;
        const end = endOfLastLeaf(el);
        sel.collapse(end.node, end.offset);
        // A text field's focus scrolls its caret into view (nsFocusManager::ScrollIntoView), an
        // editor's only its box: in an editor taller than the view, its end is off screen.
        this.#selCon()?.scrollSelectionIntoView(
          Ci.nsISelectionController.SELECTION_NORMAL,
          Ci.nsISelectionController.SELECTION_FOCUS_REGION,
          0,
        );
      }
    } catch {
      // A field the page removed or made read-only while it took focus keeps its caret.
    }
    return true;
  }
}
