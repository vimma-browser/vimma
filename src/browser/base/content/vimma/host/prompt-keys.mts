/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Firefox's permission prompts (doorhangers) from the keyboard (docs/specs/toolbar-toggle.md
// decision 11a). VimmaHost hands every keydown here from its capture listener, after the agent
// question's: `y` clicks the prompt's main button, `n` its secondary one, `Tab` moves focus onto
// its buttons (where Firefox's own Tab, arrow keys, Enter and Space work), and Esc stays
// Firefox's. As the agent question line (agent-ui.mts), the prompt never takes focus by itself,
// a key counts only once it is armed, and a key typed on through it (any key) starts the delay
// again, so typing never answers it; keys typed in a field are the field's, the prompt's own
// fields included (the password prompt's username and password). The delay is
// Firefox's own for these prompts (security.notification_enable_delay), whose buttons also
// refuse a click before it (PopupNotifications._onButtonEvent). A line in the prompt names the
// keys once it is armed.
//
// The delay counts from Firefox's own clock for the prompt, `notification.timeShown`, which
// Firefox moves forward whenever the panel is repositioned or resized ("popuppositioned") or the
// window is activated. A key armed on a clock of our own could reach a button Firefox still
// refuses, and the key would be lost. For the same reason the keys line keeps its place in the
// panel while hidden: showing it must not resize the panel and so restart Firefox's delay.
//
// The notice Firefox shows after an add-on install ("<name> was added", an app menu notification,
// ExtensionsUI.showInstallNotification) takes them too (issue #868): `y` presses its OK button and
// `p` toggles its "Pin extension to toolbar" checkbox (its access key in Firefox's English
// strings), and `Tab` moves focus onto that checkbox, where Firefox's Space toggles it; `n` stays
// Vimma's, since the notice has no second button and stays open until answered. Firefox gives the
// app menu's notices no delay of their own (PanelUI._onNotificationButtonEvent), so the clock is
// ours: from when the notice showed, changed in place, or took the keys back from a prompt over
// it, or the window was last activated, or the last key since. Only that notice takes the keys:
// the same panel shows the update notices, whose main button restarts the browser.
// Esc presses the notice's OK as well (issue #2106): Firefox runs no Esc for the app menu's
// notices, whose panel never takes focus, so nothing else closed it from the keyboard. An add-on
// that opens its own page on install with a field focused (a password manager's welcome page)
// leaves the tab in insert mode, since Vimma does not reach extension pages: there `y` and `p` are
// the field's, Vimma's Esc leaves no field, and Esc is the notice's one key. In a field Vimma
// reaches, Esc leaves the field first, as before.
//
// Firefox's pop-up blocked bar takes the same keys with the same guards while no prompt is open
// (docs/specs/popup-blocked.md), with Esc to close it. Firefox gives the bar no delay of its own,
// so its clock is ours: from when the selected page's bar was first seen, or the last key since.
// The status bar names its keys (popupHint) and VimmaHost redraws it when they come to count; the
// bar names them too, in the prompt's keys line beside its button, hidden while the keys wait.
//
// Firefox's other notification bars over the page (a private window's "Site looks broken?
// Reload", a crashed plugin's; docs/specs/notification-bars.md, issue #1473) take `Tab`, which
// moves focus onto their buttons, and `Esc`, which closes them, with the pop-up bar's guards and
// clock. Their buttons are whatever the feature behind the bar chose, so no letter answers them.
// The bar names its keys in the same line; the status bar does not, as the bar says what it is.
//
// Firefox's passkey and security key prompts (WebAuthn, docs/specs/webauthn-prompts.md) are
// doorhangers too, but make Cancel their main button: `n` presses the button Esc runs and `y` the
// other one (core doorhangerButtons), and with several passkeys the line names the list Firefox
// keeps on the first passkey's button. The PIN entry is a tab dialog (dialog-keys.mts).
//
// Firefox's dialogs over a tab or the window ("Leave page?", a page's confirm) take the same keys
// with the same guards (docs/specs/firefox-dialogs.md, host/dialog-keys.mts); a key typed in one
// is the dialog's alone.

import {
  barHint,
  barKey,
  doorhangerButtons,
  doorhangerHint,
  doorhangerKey,
  popupBarHint,
  popupBarKey,
} from "../core/prompt-keys.mjs";
import { chordFromEvent, formatKey } from "../core/keys.mjs";
import { DialogKeys } from "./dialog-keys.mjs";
import { answerPopupBar, inAgentTab, isPopupBar, pageBar, popupLocked } from "./popup-ops.mjs";

import type { Chord } from "../core/keys.mjs";

const DELAY_PREF = "security.notification_enable_delay";
const DEFAULT_DELAY_MS = 500;
const PANEL_ID = "notification-popup";
/** The app menu's notices (panelUI.inc.xhtml). */
const NOTICE_PANEL_ID = "appMenu-notification-popup";
/** The one of them that takes the keys: after an add-on install (browser-addons.js). */
const NOTICE_ID = "addon-installed";
const PIN_ID = "addon-pin-toolbarbutton-checkbox";
const HINT_CLASS = "vimma-prompt-keys";
/** On the keys line once the prompt is armed; without it the line is invisible, not gone. */
const ARMED_ATTR = "armed";
const HTML_NS = "http://www.w3.org/1999/xhtml";
const EVENTS = ["popupshowing", "popupshown", "popuppositioned", "popuphidden", "activate"];

/** What the keys need from VimmaHost. */
interface PromptKeysHost {
  /** focus is in an editable field (insert mode) */
  inField: () => boolean;
  /** a picker, prompt, panel or the command line of Vimma's */
  otherOpen: () => boolean;
  /** a key sequence is under way (after ctrl+b) */
  pending: () => boolean;
  /**
   * focus is in a tab's page Vimma does not reach (an extension's own page), which stays in
   * insert mode and takes every key
   */
  unreached: () => boolean;
  /**
   * the mode types its own letters (hint, copy, element mode); `otherOpen` covers it too, this
   * only words the keys line
   */
  modeKeys: () => boolean;
  /** the pop-up blocked bar's keys line changed: redraw the status bar */
  changed: () => void;
}

/**
 * `node` and the nodes around it, out through each shadow root to its host.
 * @param node  an element, possibly in a shadow root
 */
function hostChain(node: Node | null): Node[] {
  const chain: Node[] = [];
  for (let el = node; el; el = el.parentNode ?? hostOf(el)) chain.push(el);
  return chain;
}

/** @param node  a shadow root's host, else null */
const hostOf = (node: Node) => (node as Partial<ShadowRoot>).host ?? null;

/** A prompt (a <popupnotification>) of the panels the keys answer. */
const isPrompt = (el: Element | null | undefined): el is MozPopupNotification =>
  el?.localName === "popupnotification";

/**
 * The notification a prompt shows: PopupNotifications' in the doorhanger, whose `timeShown` is
 * null until it shows; AppMenuNotifications' in the notice panel (panelUI.js), null once gone.
 */
const notificationOf = (n: MozPopupNotification): { readonly timeShown?: unknown } | null =>
  (n as { readonly notification?: { readonly timeShown?: unknown } | null }).notification ?? null;

export class PromptKeys {
  declare win: BrowserWindow;
  declare host: PromptKeysHost;
  /** the last key while it was open, on ChromeUtils.now()'s clock as `timeShown` is */
  declare lastKeyAt: number;
  /** when the add-on notice last showed or the window was activated, its `timeShown` */
  declare noticeShownAt: number;
  /** the AppMenuNotifications notice `noticeShownAt` was stamped for */
  declare noticeSeen: { readonly timeShown?: unknown } | null;
  /** watches the notice panel's content change in place */
  declare noticeChanged: MutationObserver | null;
  declare armTimer: number;
  /** the bar last seen, and when it was first seen */
  declare barSeen: { bar: MozNotificationMessage; at: number } | null;
  /** the last key in the window, on ChromeUtils.now()'s clock */
  declare barKeyAt: number;
  declare barTimer: number;
  /** watches the seen bar's box for its removal */
  declare barGone: MutationObserver | null;
  declare onPopup: (e: Event) => void;
  declare dialogKeys: DialogKeys;

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: PromptKeysHost) {
    this.win = win;
    this.host = host;
    this.lastKeyAt = 0;
    this.noticeShownAt = Infinity;
    this.noticeSeen = null;
    this.noticeChanged = null;
    this.armTimer = 0;
    this.barSeen = null;
    this.barKeyAt = 0;
    this.barTimer = 0;
    this.barGone = null;
    this.onPopup = (e: Event) => this.popup(e);
    this.dialogKeys = new DialogKeys(win, host);
  }

  init() {
    for (const type of EVENTS) this.win.addEventListener(type, this.onPopup, true);
    this.dialogKeys.init();
  }

  uninit() {
    this.dialogKeys.uninit();
    for (const type of EVENTS) this.win.removeEventListener(type, this.onPopup, true);
    this.win.clearTimeout(this.armTimer);
    this.win.clearTimeout(this.barTimer);
    this.barGone?.disconnect();
    this.noticeChanged?.disconnect();
  }

  get delay() {
    return Math.max(0, Services.prefs.getIntPref(DELAY_PREF, DEFAULT_DELAY_MS));
  }

  /** The prompt shown in the open doorhanger panel, or null. */
  get notification() {
    return this.topmost("open");
  }

  /** The prompt the keys answer: the doorhanger's first, then the add-on notice. */
  get current() {
    return this.notification ?? this.noticeIn("open");
  }

  /**
   * The add-on notice while the app menu's notice panel is in `state`, or null.
   */
  noticeIn(state: string): MozPopupNotification | null {
    const panel = this.win.document.getElementById(NOTICE_PANEL_ID) as XULPopupElement | null;
    if (panel?.state !== state) return null;
    for (const n of panel.children) {
      if (isPrompt(n) && !n.hidden && n.getAttribute("popupid") === NOTICE_ID) return n;
    }
    return null;
  }

  isNotice(n: MozPopupNotification) {
    return n.getAttribute("popupid") === NOTICE_ID && n.parentElement?.id === NOTICE_PANEL_ID;
  }

  /**
   * The checkbox `p` toggles in `n` while it shows: the add-on notice's pin, else null.
   */
  toggleOf(n: MozPopupNotification): XULElement | null {
    if (!this.isNotice(n)) return null;
    // A XUL <checkbox> (panelUI.inc.xhtml).
    const box = n.querySelector(`#${PIN_ID}`) as XULElement | null;
    return box && !box.hidden ? box : null;
  }

  /**
   * The topmost prompt, the one Firefox's own Esc answers (PopupNotifications), while the panel
   * is in `state`.
   */
  topmost(state: string): MozPopupNotification | null {
    const panel = this.win.document.getElementById(PANEL_ID) as XULPopupElement | null;
    if (panel?.state !== state) return null;
    const n = panel.firstElementChild;
    return isPrompt(n) ? n : null;
  }

  /**
   * When `n` is armed, on ChromeUtils.now()'s clock: Firefox's delay from when it last showed
   * the prompt, and ours from the last key. Infinity while Firefox has not stamped it.
   */
  armedAt(n: MozPopupNotification) {
    const shown = this.isNotice(n) ? this.noticeShownAt : notificationOf(n)?.timeShown;
    if (typeof shown !== "number") return Infinity;
    return Math.max(shown, this.lastKeyAt) + this.delay;
  }

  popup(e: Event) {
    if (e.type === "activate") {
      // Firefox restarts its delay for an open prompt when the window is activated; the add-on
      // notice's clock does the same.
      if (this.noticeIn("open")) this.noticeShownAt = ChromeUtils.now();
      const n = this.current;
      if (n) this.arm(n);
      return;
    }
    const id = (e.target as Element).id;
    if (id === NOTICE_PANEL_ID) {
      this.noticePopup(e);
      return;
    }
    if (id !== PANEL_ID) return;
    if (e.type === "popuphidden") {
      this.win.clearTimeout(this.armTimer);
      // An add-on notice under the prompt takes the keys now, and waits from now: keys typed
      // while the prompt was up counted for the prompt's clock alone.
      const notice = this.noticeIn("open");
      if (notice) {
        this.noticeShownAt = ChromeUtils.now();
        this.arm(notice);
      }
      // The pop-up blocked bar's keys line and cue follow whether a prompt is open.
      this.host.changed();
      return;
    }
    if (e.type === "popupshowing") {
      // Firefox has filled the panel by now. The line goes in before it lays out, so that the
      // panel opens at its final size.
      this.lastKeyAt = 0;
      const n = this.topmost("showing");
      if (n) this.hintFor(n);
      // The prompt takes the keys from an add-on notice under it; the notice's line goes.
      this.noticeIn("open")?.querySelector(`.${HINT_CLASS}`)?.removeAttribute(ARMED_ATTR);
      return;
    }
    // popupshown, and popuppositioned: Firefox has just restarted its delay.
    const n = this.notification;
    if (n) this.arm(n);
    if (e.type === "popupshown") this.host.changed();
  }

  /**
   * The app menu's notice panel: the add-on notice's keys line and its own clock.
   */
  noticePopup(e: Event) {
    const panel = e.target as Element;
    if (e.type === "popupshowing") {
      const n = this.noticeIn("showing");
      if (n) this.hintFor(n);
      this.watchNotices(panel);
    } else if (e.type === "popupshown") {
      this.noticeShown();
      this.host.changed();
    } else if (e.type === "popuphidden") {
      this.noticeShownAt = Infinity;
      this.noticeSeen = null;
      if (!this.notification) this.win.clearTimeout(this.armTimer);
      this.host.changed();
    }
  }

  /** The add-on notice is seen anew: its wait starts now. */
  noticeShown() {
    const n = this.noticeIn("open");
    this.noticeShownAt = n ? ChromeUtils.now() : Infinity;
    this.noticeSeen = n ? notificationOf(n) : null;
    const current = this.current;
    if (current) this.arm(current);
  }

  /**
   * Watches the notice panel's content while it stays open: Firefox fills the open panel with a
   * new notice in place, with no popup event (PanelUI._showNotificationPanel returns early when
   * the panel is open), and shows the pin checkbox only once the add-on's toolbar button exists,
   * which may be after the notice opens (browser-addons.js, BrowserActionWidgetObserver). Either
   * changes what a key does, so the wait starts again and the keys line follows.
   */
  watchNotices(panel: Element) {
    if (this.noticeChanged) return;
    const observer = new this.win.MutationObserver(() => {
      if (!this.noticeIn("open") && this.noticeSeen === null) return;
      this.noticeShown();
      this.host.changed();
    });
    observer.observe(panel, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
    this.noticeChanged = observer;
  }

  /**
   * The buttons `y` and `n` press in `n` (core doorhangerButtons), and the buttons themselves.
   */
  buttonsOf(n: MozPopupNotification) {
    const options = ((notificationOf(n) ?? {}) as { options?: { escAction?: string } }).options;
    const which = doorhangerButtons({
      popupid: n.getAttribute("popupid") ?? "",
      escAction: options?.escAction,
      secondary: !n.hasAttribute("secondarybuttonhidden"),
    });
    const el = (b: "main" | "secondary" | null) =>
      b === "main" ? n.button : b === "secondary" ? n.secondaryButton : null;
    const label = (b: "main" | "secondary" | null) =>
      b === "main"
        ? // The add-on notice keeps Firefox's default label on the button itself (OK).
          n.getAttribute("buttonlabel") || n.button?.getAttribute("label") || ""
        : b === "secondary"
          ? (n.getAttribute("secondarybuttonlabel") ?? "")
          : "";
    return {
      yes: el(which.yes),
      no: el(which.no),
      yesLabel: label(which.yes),
      noLabel: label(which.no),
      // The other passkeys are in the secondary button's list (PopupNotifications._refreshPanel
      // shows its dropmarker for a second secondary action).
      more: which.yes === "secondary" && !n.hasAttribute("dropmarkerhidden"),
    };
  }

  /**
   * The keys line in `n`, made and labelled after its buttons if need be; hidden while it is
   * made.
   */
  hintFor(n: MozPopupNotification): Element {
    let hint = n.querySelector(`.${HINT_CLASS}`);
    if (!hint) {
      hint = this.win.document.createElementNS(HTML_NS, "div");
      hint.className = HINT_CLASS;
      // The buttons say what they do; the line is a reminder of the keys, not a second label.
      hint.setAttribute("aria-hidden", "true");
      (n.buttonGroup ?? n).before(hint);
    }
    const focus = this.focusIn(n);
    const buttons = this.buttonsOf(n);
    const text = doorhangerHint({
      main: buttons.yesLabel,
      secondary: buttons.noLabel,
      more: buttons.more,
      toggle: this.toggleOf(n)?.getAttribute("label") ?? "",
      // Hint, copy and element mode keep y and n as well; Esc leaves them too.
      inField: (focus.inField || this.host.modeKeys()) && !focus.inPrompt,
      escCloses: this.isNotice(n),
      unreached: focus.unreached && !focus.inPrompt,
    });
    if (hint.textContent !== text) {
      hint.removeAttribute(ARMED_ATTR);
      hint.textContent = text;
    }
    return hint;
  }

  /**
   * Where focus is, as `doorhangerKey` needs it: in a field (insert mode), inside the prompt `n`,
   * and in one of the prompt's own text fields.
   */
  focusIn(n: MozPopupNotification) {
    const focused = this.win.document.commandDispatcher?.focusedElement ?? null;
    // A prompt opened with `autofocus` (the add-on install prompt, ExtensionsUI) focuses the
    // panel itself and no element in it, so no field has focus; PopupNotifications sets
    // `noautofocus` back on the panel when it closes.
    const panelFocused = !focused && !n.parentElement?.hasAttribute("noautofocus");
    const inPrompt = panelFocused || hostChain(focused).includes(n);
    // The password prompt's fields keep their <input> in a shadow root.
    let inner = focused;
    while (inner?.shadowRoot?.activeElement) inner = inner.shadowRoot.activeElement;
    const field = inner as Partial<HTMLInputElement> | null;
    const editable =
      !!field &&
      (field.mozIsTextField?.(false) || field.localName === "textarea" || field.isContentEditable);
    return {
      inField: !panelFocused && this.host.inField(),
      inPrompt,
      promptField: inPrompt && editable,
      unreached: !panelFocused && this.host.unreached(),
    };
  }

  /**
   * After the mode may have changed (focus left a field, or went into one): the keys line of an
   * open prompt follows.
   */
  refresh() {
    const n = this.current;
    const hint = n?.querySelector(`.${HINT_CLASS}`);
    if (!n || !hint) return;
    const before = hint.textContent;
    if (this.hintFor(n).textContent !== before) this.arm(n);
  }

  /**
   * Hides the keys line of `n` and shows it again once the prompt is armed.
   */
  arm(n: MozPopupNotification) {
    this.win.clearTimeout(this.armTimer);
    const hint = this.hintFor(n);
    const check = () => {
      // Firefox may have restarted its delay meanwhile; wait for the later deadline.
      const left = this.armedAt(n) - ChromeUtils.now();
      // Labels Firefox fills in late (Fluent) are in by now.
      if (left <= 0) this.hintFor(n).setAttribute(ARMED_ATTR, "");
      else if (left !== Infinity) this.armTimer = this.win.setTimeout(check, Math.ceil(left));
    };
    hint.removeAttribute(ARMED_ATTR);
    // The first look waits for the end of the event at hand: Firefox restamps `timeShown` in its
    // own listeners for the same events, which may run after this one.
    this.armTimer = this.win.setTimeout(check, 0);
  }

  /**
   * The selected page's bar the keys answer (pageBar), stamped with when it was first seen; null
   * while a permission prompt is open, whose keys come first.
   */
  bar(): MozNotificationMessage | null {
    const bar = this.current ? null : pageBar(this.win);
    if (this.barSeen?.bar !== bar) {
      this.barSeen = bar ? { bar, at: ChromeUtils.now() } : null;
      this.watchBar(bar);
    }
    return bar;
  }

  /**
   * Redraws the status bar when the bar leaves its box. Its close button, the options menu and
   * a navigation remove it without an event Vimma hears: Firefox's own eventCallback is the only
   * hook (notificationbox.js, _removeNotificationElement).
   */
  watchBar(bar: MozNotificationMessage | null) {
    this.barGone?.disconnect();
    this.barGone = null;
    const box = bar?.parentNode;
    if (!bar || !box) return;
    const observer = new this.win.MutationObserver(() => {
      if (bar.isConnected) return;
      observer.disconnect();
      if (this.barGone === observer) this.barGone = null;
      this.host.changed();
    });
    observer.observe(box, { childList: true });
    this.barGone = observer;
  }

  /** When the bar's keys count, on ChromeUtils.now()'s clock. */
  barArmedAt() {
    return Math.max(this.barSeen?.at ?? Infinity, this.barKeyAt) + this.delay;
  }

  /**
   * The pop-up blocked bar's keys line for the status bar once its keys count, else null (no
   * bar, another bar, a prompt open, or still waiting: the status bar is redrawn when the wait
   * ends). The line in the bar follows: armed with the same text, hidden while the keys wait,
   * and gone in the agent workspace, where no key answers the bar. Another bar has the line
   * alone.
   */
  popupHint(): string | null {
    const bar = this.bar();
    if (!bar) {
      // An open permission prompt takes the keys first: the bar's line must not offer them.
      pageBar(this.win)?.querySelector(`.${HINT_CLASS}`)?.removeAttribute(ARMED_ATTR);
      return null;
    }
    if (inAgentTab(this.win)) {
      bar.querySelector(`.${HINT_CLASS}`)?.remove();
      return null;
    }
    // Hint, copy and element mode, a picker and the command line keep the keys as well.
    const inField = this.host.inField() || this.host.modeKeys() || this.host.otherOpen();
    const popup = isPopupBar(bar);
    const text = popup
      ? popupBarHint({ inField, locked: popupLocked() })
      : barHint({ inField, dismissable: bar.dismissable, inBar: this.inBar(bar) });
    if (!popup && !firstBarButton(bar) && !bar.dismissable) return null;
    const hint = this.barHintFor(bar, text);
    const left = this.barArmedAt() - ChromeUtils.now();
    if (left > 0) {
      hint?.removeAttribute(ARMED_ATTR);
      this.win.clearTimeout(this.barTimer);
      this.barTimer = this.win.setTimeout(() => this.host.changed(), Math.ceil(left));
      return null;
    }
    hint?.setAttribute(ARMED_ATTR, "");
    return popup ? text : null;
  }

  /**
   * The keys line in the bar, made beside its buttons if need be. The bar's
   * buttons live in its light DOM, in the `actions` slot's container (notificationbox.js,
   * NotificationMessage.connectedCallback); null until the bar has made it.
   */
  barHintFor(bar: MozNotificationMessage, text: string): Element | null {
    const box = bar.buttonContainer;
    if (!box) return null;
    let hint = box.querySelector(`.${HINT_CLASS}`);
    if (!hint) {
      hint = this.win.document.createElementNS(HTML_NS, "span");
      hint.className = HINT_CLASS;
      // The bar's button and message say what they do; the line is a reminder of the keys.
      hint.setAttribute("aria-hidden", "true");
      box.prepend(hint);
    }
    if (hint.textContent !== text) hint.textContent = text;
    return hint;
  }

  /**
   * A keydown while no prompt is open: the pop-up bar's y, n or Esc, another bar's Tab or Esc.
   * @returns whether it was the bar's key (consumed)
   */
  onBarKey(e: KeyboardEvent, chord: Chord): boolean {
    const now = ChromeUtils.now();
    const bar = this.bar();
    const armed = !!bar && now >= this.barArmedAt();
    // Every key counts, with or without a bar: a key that switches to a tab with a bar starts
    // that bar's wait too.
    this.barKeyAt = now;
    if (!bar) return false;
    if (armed) this.host.changed();
    if (this.host.otherOpen()) return false;
    if (!isPopupBar(bar)) return this.onOtherBarKey(e, chord, bar, armed);
    const result = popupBarKey(formatKey(chord), {
      open: true,
      armed,
      inField: this.host.inField(),
      pending: this.host.pending(),
      repeat: e.repeat,
      agent: inAgentTab(this.win),
      locked: popupLocked(),
    });
    if (result.kind === "pass") return false;
    e.preventDefault();
    e.stopPropagation();
    if (result.kind !== "wait") {
      answerPopupBar(this.win, result.kind);
      // Closing the bar fires no event the status bar hears.
      this.host.changed();
    }
    return true;
  }

  /**
   * Whether focus is on `bar`: one of its buttons, or its close button in its shadow root.
   */
  inBar(bar: MozNotificationMessage) {
    return hostChain(this.win.document.activeElement).includes(bar);
  }

  /**
   * The bar's own button that has focus, when it is enabled, else null (focus elsewhere, on the
   * close button, or on a button Firefox's clickjacking delay disabled again). Its buttons carry
   * the class `notification-button` (notificationbox.js, NotificationMessage.setButtons); a
   * focused one is the active element itself, or the host of the button that has focus.
   */
  focusedBarButton(bar: MozNotificationMessage): HTMLButtonElement | null {
    const chain = hostChain(this.win.document.activeElement);
    const button = [...(bar.buttonContainer?.children ?? [])].find(
      (b) => b.classList.contains("notification-button") && chain.includes(b),
    );
    const enabled = button && !(button as HTMLButtonElement).disabled;
    return enabled ? (button as HTMLButtonElement) : null;
  }

  /**
   * A keydown while a bar other than the pop-up blocked bar shows: Tab, Esc, or Enter on one of
   * its buttons.
   * @returns whether it was the bar's key (consumed)
   */
  onOtherBarKey(
    e: KeyboardEvent,
    chord: Chord,
    bar: MozNotificationMessage,
    armed: boolean,
  ): boolean {
    const pressed = this.focusedBarButton(bar);
    const first = firstBarButton(bar);
    const result = barKey(formatKey(chord), {
      open: true,
      // Firefox disables the bar's buttons again whenever the window regains focus
      // (notificationbox.js, _startClickJackingDelay), on a clock Vimma does not see: a disabled
      // button takes no focus, so a Tab then would be lost.
      armed: armed && !first?.disabled,
      // Focus on the bar's own buttons is insert mode: Firefox's Tab and Space work there, and
      // Enter is barKey's.
      inField: this.host.inField(),
      inBar: this.inBar(bar),
      onButton: !!pressed,
      pending: this.host.pending(),
      repeat: e.repeat,
      agent: inAgentTab(this.win),
      buttons: !!first,
      dismissable: bar.dismissable,
    });
    if (result.kind === "pass") return false;
    e.preventDefault();
    e.stopPropagation();
    if (result.kind === "close") {
      bar.dismiss();
      // Closing the bar fires no event the status bar hears.
      this.host.changed();
    } else if (result.kind === "press") {
      // A click runs the button's callback, as Linux's Enter does, and closes the bar unless
      // the callback keeps it (notificationbox.js, NotificationMessage.handleEvent).
      pressed?.click();
      this.host.changed();
    } else (first ?? bar.closeButton)?.focus();
    return true;
  }

  /**
   * A keydown in the window, before any binding.
   * @returns whether it was the prompt's or the bar's key (consumed)
   */
  onKey(e: KeyboardEvent): boolean {
    const chord = chordFromEvent(e);
    if (!chord) return false; // a bare modifier
    const dialog = this.dialogKeys.dialogOf(e);
    if (dialog) return this.dialogKeys.onKey(e, dialog, formatKey(chord));
    const n = this.current;
    if (!n) return this.onBarKey(e, chord);
    // A notice whose content changed in place (another add-on's) unseen by the panel's watcher
    // is seen anew: its wait starts now.
    if (this.isNotice(n) && notificationOf(n) !== this.noticeSeen) this.noticeShown();
    const now = ChromeUtils.now();
    const armed = now >= this.armedAt(n);
    this.lastKeyAt = now;
    this.arm(n);
    if (this.host.otherOpen()) return false;
    const toggle = this.toggleOf(n);
    const result = doorhangerKey(formatKey(chord), {
      open: true,
      armed,
      ...this.focusIn(n),
      pending: this.host.pending(),
      repeat: e.repeat,
      toggle: !!toggle,
      // Only the notice leaves `n` to Vimma: it stays open until answered.
      secondary: !this.isNotice(n) || !n.hasAttribute("secondarybuttonhidden"),
      listOpen: listOpen(n),
      // Firefox's doorhangers run their own Esc (PopupNotifications._handleWindowKeyPress).
      escCloses: this.isNotice(n),
      composing: e.isComposing,
    });
    if (result.kind === "pass") return false;
    e.preventDefault();
    e.stopPropagation();
    // A click runs the button's own action, with Firefox's delay check (_onButtonEvent).
    // The notice's Esc presses OK, its only answer, as y does.
    if (result.kind === "allow" || result.kind === "close") this.buttonsOf(n).yes?.click();
    else if (result.kind === "block") this.buttonsOf(n).no?.click();
    else if (result.kind === "toggle") toggle?.click();
    // The add-on notice's checkbox comes first: Space toggles it there, and Tab goes on to OK.
    else if (result.kind === "focus") (toggle ?? n.footerFocusableButtons?.[0])?.focus();
    return true;
  }
}

/**
 * Whether the list on the prompt's secondary button (popupnotification.js, `menupopup`: the
 * other passkeys) is open or opening.
 */
function listOpen(n: MozPopupNotification) {
  const state = (n as { menupopup?: XULPopupElement }).menupopup?.state;
  return state === "open" || state === "showing";
}

/**
 * The bar's first button, or null for a bar without one. Firefox makes them in
 * NotificationMessage.setButtons (notificationbox.js): XUL `<button>`s up to Firefox 161,
 * `<moz-button>`s from 162, each with the class `notification-button`. Both take focus (a
 * moz-button hands it to the button in its shadow root) and have `disabled`, which Firefox's
 * clickjacking delay sets.
 */
function firstBarButton(bar: MozNotificationMessage): HTMLButtonElement | null {
  return (bar.buttonContainer?.querySelector(".notification-button") ??
    null) as HTMLButtonElement | null;
}
