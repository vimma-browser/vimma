/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Hides Firefox's navigation toolbar (spec: docs/specs/toolbar-toggle.md). The pref
// vimma.ui.toolbar.hidden is one state for every window; toolbar.css hides the bar, keyed on a
// root attribute that follows it live. While the bar is hidden, each window keeps a set of
// reasons to reveal it, each asking for one of three sizes: the minimal bar (the URL field
// alone, to type an address), the prompt bar (the field with the site's identity and the
// prompts' icons, for a prompt or a panel hanging from them) or the full toolbar (a panel or an
// add-on popup hanging from a button). The reasons: the URL bar about to take focus, focus
// inside the bar, a doorhanger or a panel anchored in it, a mouse button held on it, an add-on
// popup. The largest size asked for wins; with none the bar hides again. Every reveal that focus
// or a popup needs happens before it, from Firefox's own events (`beforefocus`, `beforeselect`,
// `PopupNotificationsBeforeAnchor`, `popupshowing`), so nothing is focused in, or anchored to, a
// hidden element. The pref vimma.ui.urlbar.position places the minimal bar
// (docs/specs/urlbar-position.md); toolbar.css moves it, keyed on a root attribute.

export const TOOLBAR_PREF = "vimma.ui.toolbar.hidden";
export const HIDDEN_ATTR = "vimma-toolbar-hidden";
export const REVEALED_ATTR = "vimma-toolbar-revealed";
export const MINIMAL_ATTR = "vimma-toolbar-minimal";
export const PROMPT_ATTR = "vimma-toolbar-prompt";
export const URLBAR_POSITION_PREF = "vimma.ui.urlbar.position";
export const URLBAR_POSITION_ATTR = "vimma-urlbar-position";
/**
 * The positions toolbar.css moves the minimal bar to; "top", or any other value, leaves it where
 * Firefox puts it (docs/specs/urlbar-position.md decisions 3 and 14).
 */
const MOVED_POSITIONS: readonly string[] = ["center", "bottom"];
export const REVEAL_FAILED = "toolbar shown: the address bar could not be revealed";
export const PROMPT_REVEAL_FAILED = "toolbar shown: a prompt's icon could not be revealed";
const STYLESHEET = "chrome://browser/skin/vimma/toolbar.css";
/**
 * The address bar's icons a doorhanger falls back to when its own anchor is hidden (browser.js,
 * getVisibleAnchorElement).
 */
const FALLBACK_ANCHORS = [
  "#trust-icon-container",
  "#urlbar .searchmode-switcher-icon",
  "#identity-icon",
  "#remote-control-icon",
];
/** F6 moves focus later than its keydown (after a remote page's reply): this long at most. */
const F6_MS = 1000;
/** A reveal held for a popup that has not opened after this long ends. */
const AWAIT_POPUP_MS = 5000;
/** Where Firefox's own toolbox rules apply instead of ours (toolbar.css). */
const FIREFOX_OWNS =
  "[customizing], [popup-window], [taskbartab], [mini-window], [inFullscreen], [inDOMFullscreen]";
const VISIBLE = { visibilityProperty: true };
/** In the URL field itself: the minimal bar is enough for them (its input, the suggestions). */
const IN_FIELD = ".urlbar-input-box, .urlbarView";
const WINDOW_EVENTS = [
  "keydown",
  "beforefocus",
  "beforeselect",
  "focusin",
  "focusout",
  "popupshowing",
  "popuphidden",
  "PopupNotificationsBeforeAnchor",
  "mousedown",
  "mouseup",
];

type Size = "minimal" | "prompt" | "full";
/**
 * A popupshowing or popuphidden target: a popup, or, for a popup in a shadow tree, its host
 * (the window's capture listener sees the event retargeted), which has no anchor.
 */
type PopupTarget = Element & Partial<Pick<XULPopupElement, "anchorNode" | "triggerNode">>;
/** smallest first */
const SIZES: readonly Size[] = ["minimal", "prompt", "full"];

/** what the toolbar needs from VimmaHost */
interface ToolbarHost {
  /** the notice */
  say: (text: string) => void;
  /** about:vimma's key log */
  log: (text: string) => void;
  /** the status bar may say something else now */
  changed: () => void;
}

/**
 * Gives focus back to `el`, the element that had it when an overlay opened. The address bar's
 * field goes through `gURLBar.focus()`, whose `beforefocus` reveals the hidden bar (the default,
 * docs/specs/toolbar-toggle.md decisions 3 and 7): the field focused directly stays collapsed
 * and refuses focus, which lost it. With the bar shown, the two are the same.
 */
export function focusOpener(win: Window, el: Element) {
  const urlbar = (win as unknown as { gURLBar?: { inputField: Element; focus(): void } }).gURLBar;
  if (urlbar && el === urlbar.inputField) urlbar.focus();
  else (el as HTMLElement).focus();
}

/**
 * Whether `event`, a focusout in the chrome, is Firefox's tab switch blurring the focused element
 * as it shows the tab selected last. The AsyncTabSwitcher shows that tab only once its page has
 * painted or its load timer gives up, a few hundred ms later on a busy macOS machine, and then
 * calls Tabbrowser's
 * `_adjustFocusBeforeTabSwitch`, which blurs any chrome element but the address bar. A line
 * opened in between (`:` right after `]s` or `gt`) would close as on a move of focus by the
 * user. That blur moves focus to nowhere (no relatedTarget) while the switcher still shows
 * another tab than the one asked for; a click or a focus change has a target. The window losing
 * focus has none either, and pageAfterTabSwitch's hasFocus check leaves that case alone.
 */
export function isTabSwitchBlur(win: Window, event: FocusEvent) {
  if (event.relatedTarget) return false;
  const switcher = (win as unknown as { gBrowser?: { _switcher: AsyncTabSwitcher | null } })
    .gBrowser?._switcher;
  return !!switcher && switcher.visibleTab !== switcher.requestedTab;
}

/**
 * After a tab switch's blur (isTabSwitchBlur), Firefox focuses the new tab's page or leaves focus
 * on the window. Returns that page when focus is in one of the two, so the line can take focus
 * back and return to that page, not the old tab's, when it closes; null after any other move.
 * A tab whose address bar or find bar had focus gets it back from Firefox (the tab's own state,
 * restored on purpose): the line gives way to it, as on any focus move.
 */
export function pageAfterTabSwitch(win: Window): Element | null {
  const browser = (win as unknown as { gBrowser?: { selectedBrowser: Element } }).gBrowser
    ?.selectedBrowser;
  const active = win.document.activeElement;
  if (!browser || !win.document.hasFocus()) return null;
  return active === browser || active === win.document.body ? browser : null;
}

const instances: WeakMap<Window, Toolbar> = new WeakMap();
/** windows our stylesheet is loaded into (loading it twice throws) */
const styled: WeakSet<Window> = new WeakSet();

export class Toolbar {
  declare win: EarlyBrowserWindow;
  declare host: ToolbarHost;
  /** why the bar is revealed, and how much each reason asks for */
  declare reasons: Map<unknown, Size>;
  /** reasons that end once a popup anchored in the bar shows */
  declare awaiting: Set<unknown>;
  /** what the root attributes said last: "" or a size */
  declare shown: "" | Size;
  /** inside a PopupNotificationsBeforeAnchor: Firefox is anchoring right now */
  declare anchoring: boolean;
  declare onPref: () => void;
  declare onPosition: () => void;
  declare onEvent: (e: Event) => void;

  static get(win: BrowserWindow) {
    return instances.get(win) ?? null;
  }

  /** Whether the toolbar is hidden, in every window. */
  static get hidden() {
    return Services.prefs.getBoolPref(TOOLBAR_PREF, true);
  }

  static setHidden(hidden: boolean) {
    Services.prefs.setBoolPref(TOOLBAR_PREF, hidden);
  }

  /** Where the minimal bar opens, in every window: `[ui] urlbar_position`. */
  static get urlbarPosition() {
    return Services.prefs.getStringPref(URLBAR_POSITION_PREF, "top");
  }

  /** Written from config.toml only: there is no toggle, so the pref follows the file. */
  static setUrlbarPosition(position: string) {
    if (position !== Toolbar.urlbarPosition) {
      Services.prefs.setStringPref(URLBAR_POSITION_PREF, position);
    }
  }

  /** @param win  a browser window, from its first script (before the body exists) */
  constructor(win: BrowserWindow, host: ToolbarHost) {
    this.win = win as EarlyBrowserWindow;
    this.host = host;
    this.reasons = new Map();
    this.awaiting = new Set();
    this.shown = "" as "" | Size;
    this.anchoring = false;
    this.onPref = () => this.apply();
    this.onPosition = () => this.applyPosition();
    this.onEvent = (e: Event) => this.handleEvent(e);
  }

  init() {
    const win = this.win;
    if (!styled.has(win)) {
      win.windowUtils.loadSheetUsingURIString(STYLESHEET, win.windowUtils.AUTHOR_SHEET);
      styled.add(win);
    }
    instances.set(win, this);
    Services.prefs.addObserver(TOOLBAR_PREF, this.onPref);
    Services.prefs.addObserver(URLBAR_POSITION_PREF, this.onPosition);
    for (const type of WINDOW_EVENTS) win.addEventListener(type, this.onEvent, true);
    win.document.documentElement.toggleAttribute(HIDDEN_ATTR, Toolbar.hidden);
    this.applyPosition();
  }

  uninit() {
    const win = this.win;
    Services.prefs.removeObserver(TOOLBAR_PREF, this.onPref);
    Services.prefs.removeObserver(URLBAR_POSITION_PREF, this.onPosition);
    for (const type of WINDOW_EVENTS) win.removeEventListener(type, this.onEvent, true);
    for (const attr of [
      HIDDEN_ATTR,
      REVEALED_ATTR,
      MINIMAL_ATTR,
      PROMPT_ATTR,
      URLBAR_POSITION_ATTR,
    ]) {
      win.document.documentElement.removeAttribute(attr);
    }
    instances.delete(win);
  }

  /**
   * Mirrors the position pref into the root attribute, set only for a moved position, so that
   * "top" and an unknown value are the bar as it always was.
   */
  applyPosition() {
    const position = Toolbar.urlbarPosition;
    const root = this.win.document.documentElement;
    if (MOVED_POSITIONS.includes(position)) root.setAttribute(URLBAR_POSITION_ATTR, position);
    else root.removeAttribute(URLBAR_POSITION_ATTR);
  }

  /** Hidden, and in a state where our rules apply (toolbar.css), not Firefox's own. */
  get applies() {
    const root = this.win.document.documentElement;
    return root.hasAttribute(HIDDEN_ATTR) && !root.matches(FIREFOX_OWNS);
  }

  /** Adds a reason to reveal the bar. */
  hold(key: unknown, size: Size) {
    if (this.reasons.get(key) === size) return;
    this.reasons.set(key, size);
    this.update();
  }

  release(key: unknown) {
    this.awaiting.delete(key);
    if (this.reasons.delete(key)) this.update();
  }

  /**
   * A reason that holds until a popup anchored in the bar shows (that popup's own reason then
   * holds the bar), or AWAIT_POPUP_MS if none does: an add-on popup about to open.
   */
  holdForPopup(key: unknown, size: Size) {
    this.awaiting.add(key);
    this.hold(key, size);
    this.win.setTimeout(() => {
      if (this.awaiting.has(key)) this.release(key);
    }, AWAIT_POPUP_MS);
  }

  /** The pref changed: before hiding, move focus out of the bar (decision 14). */
  apply() {
    const hidden = Toolbar.hidden;
    const doc = this.win.document;
    if (hidden && this.focusInBar()) {
      // Focus in the bar: the window is up, with its gBrowser.
      (this.win as BrowserWindow).gBrowser.selectedBrowser.focus();
      this.reasons.delete("urlbar");
      this.reasons.delete("focus");
    }
    doc.documentElement.toggleAttribute(HIDDEN_ATTR, hidden);
    this.update();
    // The status bar carries the hidden toolbar's cues (decision 12).
    this.host.changed();
  }

  private update() {
    let size = "" as "" | Size;
    for (const s of this.reasons.values()) {
      if (!size || SIZES.indexOf(s) > SIZES.indexOf(size)) size = s;
    }
    const shown = this.win.document.documentElement.hasAttribute(HIDDEN_ATTR) ? size : "";
    this.reveal(shown);
    if (shown === this.shown) return;
    this.shown = shown;
    // Doorhanger anchors may have come or gone; Firefox re-anchors (not while it anchors).
    if (!this.anchoring) {
      try {
        this.win.UpdatePopupNotificationsVisibility?.();
      } catch (e) {
        console.error("vimma: toolbar", e);
      }
    }
    this.host.changed();
  }

  /** Sets the root attributes toolbar.css reveals the bar from. */
  reveal(size: "" | Size) {
    const root = this.win.document.documentElement;
    root.toggleAttribute(REVEALED_ATTR, !!size);
    // The prompt bar is the minimal one with the site's identity and the prompts' icons.
    root.toggleAttribute(MINIMAL_ATTR, size === "minimal" || size === "prompt");
    root.toggleAttribute(PROMPT_ATTR, size === "prompt");
  }

  handleEvent(e: Event) {
    switch (e.type) {
      case "keydown":
        this.keyDown(e as KeyboardEvent);
        break;
      case "beforefocus":
      case "beforeselect":
        this.beforeUrlbarFocus(e.target as Element);
        break;
      case "focusin":
        this.focusChanged();
        this.release("f6");
        break;
      case "focusout":
        // Focus is still on its way: look once it has landed.
        if (this.inBar(e.target)) this.win.setTimeout(() => this.focusChanged(), 0);
        break;
      case "popupshowing":
        this.popupShowing(e.target as PopupTarget | null);
        break;
      case "popuphidden":
        this.popupHidden(e.target as PopupTarget | null);
        break;
      case "PopupNotificationsBeforeAnchor":
        this.beforeAnchor(e.target as Element);
        break;
      case "mousedown":
        this.pressed(e.target);
        break;
      case "mouseup":
        // After the click this mouseup makes, which opens the icon's panel (reason d).
        if (this.reasons.has("pointer")) this.win.setTimeout(() => this.release("pointer"), 0);
        break;
    }
  }

  /**
   * Reason a: the URL bar is about to take focus. Revealed now, before `focus()` runs, so focus
   * lands on a laid-out field. If it is still not visible, the toolbar comes back (decision 13).
   */
  private beforeUrlbarFocus(target: Element) {
    const urlbar = this.win.gURLBar;
    if (!target?.closest?.("#urlbar") || !this.inBar(target)) return;
    this.hold("urlbar", "minimal");
    // Focus can fail or not happen at all: drop the reason once things settle.
    this.win.setTimeout(() => this.focusChanged(), 0);
    if (!this.applies || urlbar.checkVisibility(VISIBLE)) return;
    this.revealFailed(REVEAL_FAILED);
  }

  /**
   * The safety net (decision 13): what had to be revealed is still not visible, so the toolbar
   * comes back for good, before Firefox focuses or anchors to it.
   */
  private revealFailed(text: string) {
    this.host.log(text);
    console.error(`vimma: ${text}`);
    Toolbar.setHidden(false);
    this.host.say(text);
  }

  /**
   * F6 and shift+F6 move focus between the page and the URL bar through the focus manager
   * (EventStateManager), which skips a collapsed bar and fires no `beforefocus`: reveal the
   * minimal bar first, as F11's toolbox does on F6 (FullScreen._keyToggleCallback).
   */
  private keyDown(e: KeyboardEvent) {
    if (e.key !== "F6" || e.ctrlKey || e.altKey || e.metaKey) return;
    if (!this.applies || this.win.gURLBar?.focused) return;
    this.hold("f6", "minimal");
    this.win.setTimeout(() => this.release("f6"), F6_MS);
  }

  /**
   * Reasons a and b: the URL bar (focused, or its results open) asks for minimal; focus on an
   * item of the bar for the size that shows it: the site's identity and the prompts' icons in
   * the prompt bar, the buttons only in the full one.
   */
  private focusChanged() {
    const urlbar = this.win.gURLBar;
    if (urlbar?.focused || urlbar?.view?.isOpen) this.hold("urlbar", "minimal");
    else this.release("urlbar");
    const focused = this.focusedElement();
    if (focused && this.inBar(focused)) this.hold("focus", this.sizeFor(focused));
    else this.release("focus");
  }

  /**
   * Reason h: a mouse button goes down on the revealed bar. A click on the site's identity or a
   * prompt's icon takes focus from the field, or closes the prompt hanging from it, before the
   * click lands: the bar keeps its size until the button is up, so the click reaches the icon,
   * whose panel then holds the bar (reason d).
   */
  private pressed(target: EventTarget | null) {
    if (this.shown && this.inBar(target)) this.hold("pointer", this.shown);
  }

  /**
   * The size of bar that shows `node`: the minimal bar holds the URL field and its suggestions;
   * the prompt bar the rest of the field (the site's identity, the prompts' icons, page
   * actions); the full bar everything else.
   */
  private sizeFor(node: Element): Size {
    if (!node.closest("#urlbar")) return "full";
    return node.closest(IN_FIELD) ? "minimal" : "prompt";
  }

  /**
   * Reason c: a doorhanger is about to anchor in the bar, or to an element outside it that is
   * hidden. For the latter Firefox falls back to an icon in the address bar
   * (browser.js, getVisibleAnchorElement), and in search mode the minimal bar's engine icon is
   * one, in the middle of the window or at its foot when the bar is moved: the prompt bar puts
   * the fallback at the top, beside the site's identity (docs/security/06-chrome-ui-rendering.md
   * C3).
   */
  private beforeAnchor(anchor: Element) {
    const outside = !this.inBar(anchor);
    if (outside && (!this.applies || anchor.checkVisibility(VISIBLE))) return;
    this.anchoring = true;
    try {
      this.hold("doorhanger", outside ? "prompt" : this.sizeFor(anchor));
      // A prompt must never open unanchored (docs/security/06-chrome-ui-rendering.md C3): if its
      // icon, or for an anchor outside the bar every fallback, is still not visible, the toolbar
      // comes back before Firefox picks a fallback anchor.
      const visible = outside ? this.fallbackShown() : anchor.checkVisibility(VISIBLE);
      if (this.applies && !visible) this.revealFailed(PROMPT_REVEAL_FAILED);
    } finally {
      this.anchoring = false;
    }
    // A prompt that never opens (its notifications filtered out) leaves no popuphidden.
    this.win.setTimeout(() => this.doorhangerClosed(), AWAIT_POPUP_MS);
  }

  /** Whether one of the icons Firefox falls back to in the address bar is visible. */
  private fallbackShown() {
    const doc = this.win.document;
    return FALLBACK_ANCHORS.some((sel) => doc.querySelector(sel)?.checkVisibility(VISIBLE));
  }

  private doorhangerClosed() {
    if ((this.win.PopupNotifications?.panel.state ?? "closed") === "closed") {
      this.release("doorhanger");
    }
  }

  /**
   * Reason d: a panel or menu anchored in the bar holds it at the size its anchor needs, until
   * it closes, as F11's toolbox does (FullScreen._setPopupOpen).
   */
  private popupShowing(popup: PopupTarget | null) {
    if (popup?.localName === "tooltip") return;
    const anchor = popup?.anchorNode ?? popup?.triggerNode;
    if (!this.inBar(anchor)) return;
    // inBar is true only for a node with `closest`, which only an element has.
    this.hold(popup, this.sizeFor(anchor as Element));
    for (const key of [...this.awaiting]) {
      this.awaiting.delete(key);
      this.reasons.delete(key);
    }
    this.update();
  }

  private popupHidden(popup: PopupTarget | null) {
    this.release(popup);
    // A doorhanger that moves to another anchor hides and opens again: look after that.
    if (popup === this.win.PopupNotifications?.panel) {
      this.win.setTimeout(() => this.doorhangerClosed(), 0);
    }
  }

  private focusInBar() {
    const focused = this.focusedElement();
    return !!focused && this.inBar(focused);
  }

  private focusedElement(): Element | null {
    return this.win.document.commandDispatcher?.focusedElement ?? null;
  }

  /** @param node  only an element has `closest`; any other target is outside the bar */
  private inBar(node: (EventTarget & { closest?: Element["closest"] }) | null | undefined) {
    return !!node?.closest?.("#nav-bar");
  }
}
