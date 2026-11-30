/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The masked token field of `:api token <name>` (docs/specs/agent-apis.md behaviour 5, decision
// 22): a panel of its own at the window's foot, styled as the `:` command line (cmdline.css) but
// never that line, since the line shows and keeps what is typed. It names the service, the
// origin the token will be sent to and the file and line of the entry, and warns on an entry an
// agent proposed. Its input is a password field that never reveals what it holds, as the built-in
// agent's key field (ui/agent-chat-key.mjs): no eye button, no copy, cut, drag or context menu.
// What is typed goes only to the `store` callback on Enter; any way out of the field empties it.
// Only the user's own `:api token` opens it: no agent command, page or control-socket command
// reaches `open`.

import { loadCmdlineSheet } from "./cmdline.mjs";

export const API_TOKEN_ID = "vimma-api-token";
export const API_TOKEN_INPUT_ID = "vimma-api-token-input";
const STATUSBAR_ID = "vimma-statusbar";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/**
 * Set on the chrome root while the field is open, with its height: cmdline.css moves the notice
 * above it, as above the command line, so that no notice covers the end of its lines (issue #1815).
 */
const OPEN_ATTR = "vimma-api-token-open";
const HEIGHT_VAR = "--vimma-api-token-height";
// `::-moz-reveal` parses only in user-agent sheets, so this one rule goes in as an agent sheet.
const NO_REVEAL_SHEET =
  "data:text/css," + encodeURIComponent(`#${API_TOKEN_INPUT_ID}::-moz-reveal { display: none; }`);

/**
 * What the field shows about where the token goes.
 * `note`: a line of its own above the input (what followed the name on the command line was not
 * used).
 * @typedef {{ name: string, origin: string, file: string, line: number, proposed: boolean,
 *   note?: string }} TokenTarget
 */

export class ApiTokenField {
  /**
   * @param {BrowserWindow} win
   * @param {{ changed?: () => void }} [callbacks]  changed: after it opens or closes
   */
  constructor(win, { changed = () => {} } = {}) {
    this.win = win;
    this.changed = changed;
    /** @type {HTMLElement | null} */
    this.el = null;
    /** @type {HTMLInputElement | null} */
    this.input = null;
    /** @type {HTMLElement | null} */
    this.info = null;
    /** @type {HTMLElement | null} */
    this.warn = null;
    /** @type {((token: string) => void) | null} Enter, while open */
    this.store = null;
    /** @type {(() => void) | null} a focus move closed it with something typed, while open */
    this.lost = null;
    /** @type {Element | null} focused before open */
    this.opener = null;
    /** @type {ResizeObserver | null} */
    this.resizeObserver = null;
  }

  get isOpen() {
    return !!this.el && !this.el.hidden;
  }

  /**
   * Opens the field for `target`; Enter hands what was typed to `store` once the field has
   * closed and emptied. `lost` is called when focus moving elsewhere closed it with something
   * typed, so that the user is told nothing was stored.
   * @param {TokenTarget} target @param {(token: string) => void} store
   * @param {() => void} [lost]
   * @returns {boolean} whether it opened (not over a page in DOM fullscreen)
   */
  open(target, store, lost) {
    if (this.win.document.documentElement.hasAttribute("inDOMFullscreen")) return false;
    if (!this.input) this.build();
    if (!this.isOpen) this.opener = Services.focus.focusedElement;
    // A new input each time: an old one's undo history could bring back the last token typed.
    const input = this.newInput();
    /** @type {HTMLInputElement} */ (this.input).replaceWith(input);
    this.input = input;
    this.store = store;
    this.lost = lost ?? null;
    const where = `${target.file}:${target.line}`;
    /** @type {HTMLElement} */ (this.info).textContent =
      `token for ${target.name} · sent only to ${target.origin} · ${where} · Enter stores it, Esc cancels`;
    const warn = /** @type {HTMLElement} */ (this.warn);
    // agent-apis behaviour 25, decision 22: a look-alike host is caught here or not at all.
    const lines = [
      target.proposed
        ? `⚠ ${target.name} came from an agent's proposal: check that ${target.origin} is the service's own address before you enter a token`
        : "",
      target.note ?? "",
    ].filter(Boolean);
    warn.textContent = lines.join(" · ");
    warn.hidden = !lines.length;
    const label = `Token for ${target.name}, sent only to ${target.origin}`;
    input.setAttribute("aria-label", label);
    /** @type {HTMLElement} */ (this.el).setAttribute("aria-label", label);
    /** @type {HTMLElement} */ (this.el).hidden = false;
    this.win.document.documentElement.setAttribute(OPEN_ATTR, "true");
    input.focus();
    this.changed();
    return true;
  }

  /**
   * Hides and empties the field; focus goes back where it was.
   * @param {{ restoreFocus?: boolean }} [options]
   */
  close({ restoreFocus = true } = {}) {
    if (!this.isOpen) return;
    const input = /** @type {HTMLInputElement} */ (this.input);
    input.value = "";
    this.store = null;
    this.lost = null;
    const opener = this.opener;
    this.opener = null;
    /** @type {HTMLElement} */ (this.el).hidden = true;
    this.win.document.documentElement.removeAttribute(OPEN_ATTR);
    if (restoreFocus) {
      if (opener?.isConnected) /** @type {HTMLElement} */ (opener).focus();
      else
        /** @type {{ gBrowser?: { selectedBrowser: HTMLElement } }} */ (
          /** @type {unknown} */ (this.win)
        ).gBrowser?.selectedBrowser.focus();
    }
    this.changed();
  }

  /** Close and remove the element (VimmaHost.uninit). */
  destroy() {
    this.close({ restoreFocus: false });
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.win.document.documentElement.style.removeProperty(HEIGHT_VAR);
    this.el?.remove();
    this.el = this.input = this.info = this.warn = null;
  }

  /**
   * @private
   * @param {KeyboardEvent} e
   */
  onKeyDown(e) {
    if (e.isComposing) return;
    if (e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const store = this.store;
      const input = /** @type {HTMLInputElement} */ (this.input);
      const token = input.value;
      // Out of the field at once: it holds the token only while it is typed.
      input.value = "";
      // The token goes to `store` even if closing throws (an opener gone mid-focus): a store
      // skipped there would leave the user with nothing stored and nothing said.
      try {
        this.close();
      } finally {
        store?.(token);
      }
    } else if (e.key === "Escape") {
      this.close();
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * Focus moving elsewhere in the window cancels, and empties the field; the window losing focus
   * keeps it.
   * @private
   */
  onFocusOut() {
    this.win.setTimeout(() => {
      const doc = this.win.document;
      if (this.isOpen && doc.activeElement !== this.input && doc.hasFocus()) {
        const lost = this.input?.value ? this.lost : null;
        this.close({ restoreFocus: false });
        lost?.();
      }
    }, 0);
  }

  /**
   * @private
   * @returns {HTMLInputElement}
   */
  build() {
    const doc = this.win.document;
    loadCmdlineSheet(this.win);
    try {
      this.win.windowUtils.loadSheetUsingURIString(
        NO_REVEAL_SHEET,
        this.win.windowUtils.AGENT_SHEET,
      );
    } catch (e) {
      // The eye button would then show but do nothing: the listeners below still cancel it.
      console.error("vimma: the token field's sheet did not load", e);
    }
    /** @param {string} tag @param {string} [className] */
    const el = (tag, className) => {
      const node = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
      if (className) node.className = className;
      return node;
    };
    const container = el("div");
    container.id = API_TOKEN_ID;
    container.hidden = true;
    container.setAttribute("role", "dialog");
    const panel = el("div", "vimma-cmdline-panel");
    const info = el("div", "vimma-cmdline-row vimma-api-token-info");
    const warn = el("div", "vimma-cmdline-row vimma-api-token-warn");
    warn.hidden = true;
    const row = el("div", "vimma-cmdline-row");
    const prompt = el("span", "vimma-cmdline-prompt");
    prompt.textContent = "token: ";
    prompt.setAttribute("aria-hidden", "true");
    const input = this.newInput();
    row.append(prompt, input);
    panel.append(info, warn, row);
    container.append(panel);
    const statusBar = doc.getElementById(STATUSBAR_ID);
    const browser = doc.getElementById("browser");
    if (statusBar) statusBar.before(container);
    else if (browser) browser.after(container);
    else doc.body.append(container);
    // The panel's height as its lines wrap, for the notice above it (as ui/cmdline.mjs).
    const Observer = /** @type {BrowserWindow & { ResizeObserver: typeof ResizeObserver }} */ (
      this.win
    ).ResizeObserver;
    this.resizeObserver = new Observer(() => {
      if (!this.isOpen) return;
      const height = Math.ceil(panel.getBoundingClientRect().height);
      doc.documentElement.style.setProperty(HEIGHT_VAR, `${height}px`);
    });
    this.resizeObserver.observe(panel);
    this.el = container;
    this.input = input;
    this.info = info;
    this.warn = warn;
    return input;
  }

  /**
   * An empty password input with its listeners.
   * @private
   * @returns {HTMLInputElement}
   */
  newInput() {
    const input = /** @type {HTMLInputElement} */ (
      this.win.document.createElementNS(HTML_NS, "input")
    );
    input.id = API_TOKEN_INPUT_ID;
    input.type = "password";
    input.spellcheck = false;
    input.autocomplete = "off";
    // A token is never shown again: every reveal a user can ask for goes through the cancelable
    // MozWillToggleReveal, and a masked field already refuses copy and cut; the context menu
    // goes too, since its only use here would be the reveal item. ctrl+v still pastes.
    for (const type of ["MozWillToggleReveal", "contextmenu", "copy", "cut", "dragstart"]) {
      input.addEventListener(type, (e) => e.preventDefault());
    }
    input.addEventListener("keydown", (e) => this.onKeyDown(e));
    input.addEventListener("focusout", () => this.onFocusOut());
    return input;
  }
}
