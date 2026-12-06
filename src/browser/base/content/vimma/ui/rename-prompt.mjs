/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tab rename prompt (spec: docs/specs/m2-picker-rename.md): one line at the window's foot,
// styled as the `:` command line (cmdline.css). Its input is a chrome text field, so the host is
// in insert and keys type; the input's own keydown takes Enter (apply) and Esc (cancel).
// The same line asks y/N questions (`ask`, m3-workspaces 4a: closing a workspace): `y` says
// yes, any other key no. And it asks for free text (`prompt`, docs/specs/bookmarks.md: add,
// rename, move a bookmark), with Tab completion of the text before the caret.

import { focusOpener } from "./toolbar.mjs";
import { loadCmdlineSheet } from "./cmdline.mjs";

export const RENAME_ID = "vimma-rename";
export const RENAME_INPUT_ID = "vimma-rename-input";
const ABOVE_ID = "vimma-rename-above";
const STATUSBAR_ID = "vimma-statusbar";
const HTML_NS = "http://www.w3.org/1999/xhtml";
const RENAME_LABEL = "rename tab: ";
const RENAME_PLACEHOLDER = "empty: back to the page title";
/**
 * Set on the chrome root while the line is open, with its height: cmdline.css moves the notice
 * above it, as above the command line, so that no notice covers the end of a y/N question.
 */
const OPEN_ATTR = "vimma-rename-open";
const HEIGHT_VAR = "--vimma-rename-height";

/**
 * @typedef {object} RenameCallbacks
 * @property {(tab: Element, text: string) => void} apply  Enter; the prompt has closed already
 * @property {() => void} [changed]  after it opens or closes (the status bar's mode)
 */

export class RenamePrompt {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {RenameCallbacks} callbacks
   */
  constructor(win, { apply, changed = () => {} }) {
    this.win = win;
    this.apply = apply;
    this.changed = changed;
    /** @type {HTMLElement | null} */
    this.el = null;
    /** @type {HTMLInputElement | null} */
    this.input = null;
    /** @type {Element | null} the tab being renamed */
    this.tab = null;
    /** @type {Element | null} focused before open */
    this.opener = null;
    /** @type {HTMLElement | null} the prompt text before the input */
    this.label = null;
    /** @type {HTMLElement | null} a `prompt`'s line above the input's row */
    this.above = null;
    /** @type {(() => void) | null} a y/N question's yes, while one is open */
    this.yes = null;
    /** @type {(() => void) | null} a y/N question's no: any answer but y, or the prompt closed */
    this.no = null;
    /** A y/N question takes no answer before this time (Date.now()); 0: at once. */
    this.answerAfter = 0;
    /** @type {Record<string, () => void> | null} a `choose` question's answers, by key */
    this.choices = null;
    /** A `choose` question matches keys as typed (`T` is not `t`), not lower-cased. */
    this.exact = false;
    /** @type {((text: string) => void) | null} a `prompt`'s Enter, while one is open */
    this.submit = null;
    /** @type {(() => void) | null} a `prompt`'s Esc, while one is open */
    this.escape = null;
    /** A `prompt` drops repeats of a held key until a key is pressed afresh. */
    this.dropHeld = false;
    /** @type {((before: string) => string[]) | null} a `prompt`'s Tab candidates */
    this.completer = null;
    /** @type {{ candidates: string[], index: number, after: string } | null} while Tab cycles */
    this.cycle = null;
    /** @type {ResizeObserver | null} */
    this.resizeObserver = null;
  }

  get isOpen() {
    return !!this.el && !this.el.hidden;
  }

  /**
   * @param {Element} tab
   * @param {string} current  its label now, to edit ("" for none)
   */
  open(tab, current) {
    if (!this.show(RENAME_LABEL, RENAME_PLACEHOLDER, "Rename tab")) return;
    const input = /** @type {HTMLInputElement} */ (this.input);
    this.tab = tab;
    input.value = current;
    input.select();
  }

  /**
   * A y/N question: `y` runs `yes`; any other key, Enter (the default, N) or Esc says no.
   * @param {string} question  ends with "y/N"
   * @param {() => void} yes  after the prompt has closed
   * @param {() => void} [no]  any other answer, or the question closed or replaced unanswered
   *   (docs/specs/bookmarks-file.md Behaviour 7: no answer applies nothing)
   * @param {{ settleMs?: number }} [options]  keys within `settleMs` of it showing are ignored
   * @returns {boolean} whether it opened (not over a page in DOM fullscreen)
   */
  ask(question, yes, no, { settleMs = 0 } = {}) {
    if (!this.show(`${question} `, "", question, "alertdialog")) return false;
    this.yes = yes;
    this.no = no ?? null;
    this.answerAfter = settleMs ? Date.now() + settleMs : 0;
    return true;
  }

  /**
   * A question with several answers (docs/specs/bookmarks.md: a deleted workspace's bookmarks):
   * a key of `choices` (lower case; `Enter` for the default) runs its answer; any other key or
   * Esc answers nothing.
   * @param {string} question
   * @param {Record<string, () => void>} choices
   * @param {{ settleMs?: number, exact?: boolean }} [options]  keys within `settleMs` of it
   *   showing are ignored; `exact`: a key answers only as typed (`T` is not `t`; `Escape` and
   *   `Enter` by name)
   * @returns {boolean} whether it opened (not over a page in DOM fullscreen)
   */
  choose(question, choices, { settleMs = 0, exact = false } = {}) {
    if (!this.show(`${question} `, "", question, "alertdialog")) return false;
    this.choices = choices;
    this.exact = exact;
    this.answerAfter = settleMs ? Date.now() + settleMs : 0;
    return true;
  }

  /**
   * A line of free text: Enter calls `submit` with it once the prompt has closed, Esc cancels.
   * Tab (shift+Tab back) cycles `complete`'s candidates for the text before the caret, keeping
   * the text after it.
   * @param {{ label: string, value?: string, caret?: number, placeholder?: string,
   *   complete?: (before: string) => string[], submit: (text: string) => void,
   *   escape?: () => void, dropHeld?: boolean, above?: string }} options  `escape`: Esc alone,
   *   not a close for
   *   any other reason (focus moving away, a tab switch, another question taking the line), so
   *   that what it reopens never stands over a question or a tab the user went to; `dropHeld`:
   *   a key still held from before the prompt (the key that opened it, repeating) types nothing
   *   until a key is pressed afresh; `above`: text on its own line above the input's row, said
   *   with the prompt (aria-describedby), for what a long label would leave no room to type
   *   beside
   * @returns {boolean} whether it opened
   */
  prompt({
    label,
    value = "",
    caret = value.length,
    placeholder = "",
    complete,
    submit,
    escape,
    dropHeld = false,
    above = "",
  }) {
    if (!this.show(label, placeholder, label.trim())) return false;
    const input = /** @type {HTMLInputElement} */ (this.input);
    if (above) {
      const line = /** @type {HTMLElement} */ (this.above);
      line.textContent = above;
      line.hidden = false;
      input.setAttribute("aria-describedby", ABOVE_ID);
    }
    input.value = value;
    input.setSelectionRange(caret, caret);
    this.escape = escape ?? null;
    this.dropHeld = dropHeld;
    this.submit = submit;
    this.completer = complete ?? null;
    return true;
  }

  /**
   * @private
   * @param {string} label
   * @param {string} placeholder
   * @param {string} ariaLabel
   * @param {"dialog" | "alertdialog"} [role]  a y/N question is an alertdialog (m7-a11y)
   * @returns {boolean} whether it opened (not over a page in DOM fullscreen)
   */
  show(label, placeholder, ariaLabel, role = "dialog") {
    if (this.win.document.documentElement.hasAttribute("inDOMFullscreen")) return false;
    const dropped = this.no;
    this.no = null;
    const input = this.input ?? this.build();
    if (!this.isOpen) this.opener = Services.focus.focusedElement;
    this.tab = null;
    this.yes = null;
    this.choices = null;
    this.submit = this.completer = this.cycle = this.escape = null;
    this.dropHeld = false;
    /** @type {HTMLElement} */ (this.label).textContent = label;
    this.clearAbove();
    input.placeholder = placeholder;
    input.setAttribute("aria-label", ariaLabel);
    // A non-modal dialog at the window's foot, named as its input: a screen reader says what
    // is asked as focus lands in it.
    const el = /** @type {HTMLElement} */ (this.el);
    el.setAttribute("role", role);
    el.setAttribute("aria-label", ariaLabel);
    input.value = "";
    /** @type {HTMLElement} */ (this.el).hidden = false;
    this.win.document.documentElement.setAttribute(OPEN_ATTR, "true");
    input.focus();
    this.changed();
    dropped?.();
    return true;
  }

  /**
   * Hides the prompt; focus goes back where it was (`restoreFocus`), or to the selected browser
   * after a tab switch or when that element is gone.
   * @param {{ restoreFocus?: boolean, tabChanged?: boolean }} [options]
   */
  close({ restoreFocus = true, tabChanged = false } = {}) {
    if (!this.isOpen) return;
    this.clearAbove();
    const no = this.no;
    this.no = null;
    const opener = this.opener;
    this.opener = null;
    this.tab = null;
    this.yes = null;
    this.choices = null;
    this.submit = this.completer = this.cycle = this.escape = null;
    this.dropHeld = false;
    if (tabChanged || (restoreFocus && !opener?.isConnected)) {
      /** @type {{ gBrowser?: { selectedBrowser: HTMLElement } }} */ (
        /** @type {unknown} */ (this.win)
      ).gBrowser?.selectedBrowser.focus();
    } else if (restoreFocus) {
      focusOpener(this.win, /** @type {Element} */ (opener));
    }
    /** @type {HTMLElement} */ (this.el).hidden = true;
    this.win.document.documentElement.removeAttribute(OPEN_ATTR);
    this.changed();
    no?.();
  }

  /** Close and remove the element (VimmaHost.uninit). */
  destroy() {
    this.close({ restoreFocus: false });
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.win.document.documentElement.style.removeProperty(HEIGHT_VAR);
    this.el?.remove();
    this.el = this.input = null;
  }

  /**
   * @private
   * @param {KeyboardEvent} e
   */
  onKeyDown(e) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (this.submit && this.dropHeld) {
      if (e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      this.dropHeld = false;
    }
    const yes = this.yes;
    const choices = this.choices;
    if (choices) {
      if (["Shift", "CapsLock"].includes(e.key)) return;
      // A key held from before, or typed within the settle time of a question that came after a
      // wait (`:api add`'s download), is not an answer.
      if (e.repeat || (this.answerAfter && Date.now() < this.answerAfter)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      this.close();
      const key = e.key === "Enter" || this.exact ? e.key : e.key.toLowerCase();
      if (Object.hasOwn(choices, key)) choices[key]?.();
    } else if (yes) {
      // Modifier keys alone (shift for `Y`) are not an answer.
      if (["Shift", "CapsLock"].includes(e.key)) return;
      // Nor is a key held down from before the question (the D of ctrl+b shift+d repeating),
      // or typed as a question from outside a key appears.
      if (e.repeat || (this.answerAfter && Date.now() < this.answerAfter)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === "y" || e.key === "Y") {
        this.no = null;
        this.close();
        yes();
      } else this.close();
    } else if (this.submit && e.key === "Tab") {
      this.complete(e.shiftKey ? -1 : 1);
    } else if (this.submit && e.key === "Enter") {
      const submit = this.submit;
      const text = /** @type {HTMLInputElement} */ (this.input).value;
      this.close();
      submit(text);
    } else if (e.key === "Enter") {
      const tab = this.tab;
      const text = /** @type {HTMLInputElement} */ (this.input).value;
      this.close();
      if (tab?.isConnected) this.apply(tab, text);
    } else if (e.key === "Escape") {
      const escape = this.escape;
      this.close();
      escape?.();
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * Tab in a `prompt`: the next candidate for the text before the caret (-1: the previous).
   * @private
   * @param {1 | -1} direction
   */
  complete(direction) {
    const input = /** @type {HTMLInputElement} */ (this.input);
    if (!this.completer) return;
    if (!this.cycle) {
      const before = input.value.slice(0, input.selectionStart ?? input.value.length);
      const after = input.value.slice(input.selectionEnd ?? input.value.length);
      const candidates = this.completer(before);
      if (!candidates.length) return;
      this.cycle = { candidates, index: direction > 0 ? 0 : candidates.length - 1, after };
    } else {
      const n = this.cycle.candidates.length;
      this.cycle.index = (this.cycle.index + direction + n) % n;
    }
    const pick = /** @type {string} */ (this.cycle.candidates[this.cycle.index]);
    input.value = pick + this.cycle.after;
    input.setSelectionRange(pick.length, pick.length);
  }

  /**
   * Focus moving elsewhere in the window cancels; the window losing focus keeps the prompt.
   * @private
   */
  onFocusOut() {
    this.win.setTimeout(() => {
      const doc = this.win.document;
      if (this.isOpen && doc.activeElement !== this.input && doc.hasFocus()) {
        this.close({ restoreFocus: false });
      }
    }, 0);
  }

  /**
   * Empties and hides the line above: it is the one `prompt` that asked for it, and no other
   * question's, and a page's text in it (the picker's kept values) does not stay in the window
   * once the line closes.
   * @private
   */
  clearAbove() {
    if (!this.above) return;
    this.above.hidden = true;
    this.above.textContent = "";
    this.input?.removeAttribute("aria-describedby");
  }

  /**
   * @private
   * @returns {HTMLInputElement}
   */
  build() {
    const doc = this.win.document;
    loadCmdlineSheet(this.win);
    /**
     * @param {string} tag
     * @param {string} [className]
     */
    const el = (tag, className) => {
      const node = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
      if (className) node.className = className;
      return node;
    };
    const container = el("div");
    container.id = RENAME_ID;
    container.hidden = true;
    const panel = el("div", "vimma-cmdline-panel");
    const above = el("div", "vimma-cmdline-above");
    above.id = ABOVE_ID;
    above.hidden = true;
    const row = el("div", "vimma-cmdline-row");
    const prompt = el("span", "vimma-cmdline-prompt");
    prompt.textContent = RENAME_LABEL;
    prompt.setAttribute("aria-hidden", "true");
    const input = /** @type {HTMLInputElement} */ (el("input"));
    input.id = RENAME_INPUT_ID;
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = RENAME_PLACEHOLDER;
    input.setAttribute("aria-label", "Rename tab");
    this.label = prompt;
    this.above = above;
    input.addEventListener("keydown", (e) => this.onKeyDown(e));
    input.addEventListener("input", () => (this.cycle = null));
    input.addEventListener("focusout", () => this.onFocusOut());
    row.append(prompt, input);
    panel.append(above, row);
    container.append(panel);
    const statusBar = doc.getElementById(STATUSBAR_ID);
    const browser = doc.getElementById("browser");
    if (statusBar) statusBar.before(container);
    else if (browser) browser.after(container);
    else doc.body.append(container);
    // The panel's height as a long question wraps, for the notice above it (as ui/cmdline.mjs).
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
    return input;
  }
}
