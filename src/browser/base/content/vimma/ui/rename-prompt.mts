/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tab rename prompt (spec: docs/specs/m2-picker-rename.md): one line at the window's foot,
// styled as the `:` command line (cmdline.css). Its input is a chrome text field, so the host is
// in insert and keys type; the input's own keydown takes Enter (apply) and Esc (cancel).
// The same line asks y/N questions (`ask`, m3-workspaces 4a: closing a workspace): `y` says
// yes, any other key no. And it asks for free text (`prompt`, docs/specs/bookmarks.md: add,
// rename, move a bookmark), with Tab completion of the text before the caret.

import { focusOpener, isTabSwitchBlur, pageAfterTabSwitch } from "./toolbar.mjs";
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

interface RenameCallbacks {
  /** Enter; the prompt has closed already */
  apply: (tab: Element, text: string) => void;
  /** after it opens or closes (the status bar's mode) */
  changed?: () => void;
}

export class RenamePrompt {
  declare win: BrowserWindow;
  declare apply: (tab: Element, text: string) => void;
  declare changed: () => void;
  declare el: HTMLElement | null;
  declare input: HTMLInputElement | null;
  /** the tab being renamed */
  declare tab: Element | null;
  /** focused before open */
  declare opener: Element | null;
  /** the prompt text before the input */
  declare label: HTMLElement | null;
  /** a `prompt`'s line above the input's row */
  declare above: HTMLElement | null;
  /** a y/N question's yes, while one is open */
  declare yes: (() => void) | null;
  /** a y/N question's no: any answer but y, or the prompt closed */
  declare no: (() => void) | null;
  /** A y/N question takes no answer before this time (Date.now()); 0: at once. */
  declare answerAfter: number;
  /** a `choose` question's answers, by key */
  declare choices: Record<string, () => void> | null;
  /** A `choose` question matches keys as typed (`T` is not `t`), not lower-cased. */
  declare exact: boolean;
  /** a `prompt`'s Enter, while one is open */
  declare submit: ((text: string) => void) | null;
  /** a `prompt`'s Esc, while one is open */
  declare escape: (() => void) | null;
  /** A `prompt` drops repeats of a held key until a key is pressed afresh. */
  declare dropHeld: boolean;
  /** a `prompt`'s Tab candidates */
  declare completer: ((before: string) => string[]) | null;
  /** while Tab cycles */
  declare cycle: { candidates: string[]; index: number; after: string } | null;
  declare resizeObserver: ResizeObserver | null;

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, { apply, changed = () => {} }: RenameCallbacks) {
    this.win = win;
    this.apply = apply;
    this.changed = changed;
    this.el = null;
    this.input = null;
    this.tab = null;
    this.opener = null;
    this.label = null;
    this.above = null;
    this.yes = null;
    this.no = null;
    this.answerAfter = 0;
    this.choices = null;
    this.exact = false;
    this.submit = null;
    this.escape = null;
    this.dropHeld = false;
    this.completer = null;
    this.cycle = null;
    this.resizeObserver = null;
  }

  get isOpen() {
    return !!this.el && !this.el.hidden;
  }

  /**
   * @param current  its label now, to edit ("" for none)
   */
  open(tab: Element, current: string) {
    if (!this.show(RENAME_LABEL, RENAME_PLACEHOLDER, "Rename tab")) return;
    const input = this.input as HTMLInputElement;
    this.tab = tab;
    input.value = current;
    input.select();
  }

  /**
   * A y/N question: `y` runs `yes`; any other key, Enter (the default, N) or Esc says no.
   * @param question  ends with "y/N"
   * @param yes  after the prompt has closed
   * @param no  any other answer, or the question closed or replaced unanswered
   *   (docs/specs/bookmarks-file.md Behaviour 7: no answer applies nothing)
   * @param options  keys within `settleMs` of it showing are ignored
   * @returns whether it opened (not over a page in DOM fullscreen)
   */
  ask(
    question: string,
    yes: () => void,
    no?: () => void,
    { settleMs = 0 }: { settleMs?: number } = {},
  ): boolean {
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
   * @param options  keys within `settleMs` of it showing are ignored; `exact`: a key answers
   *   only as typed (`T` is not `t`; `Escape` and `Enter` by name)
   * @returns whether it opened (not over a page in DOM fullscreen)
   */
  choose(
    question: string,
    choices: Record<string, () => void>,
    { settleMs = 0, exact = false }: { settleMs?: number; exact?: boolean } = {},
  ): boolean {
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
   * @param options  `escape`: Esc alone, not a close for
   *   any other reason (focus moving away, a tab switch, another question taking the line), so
   *   that what it reopens never stands over a question or a tab the user went to; `dropHeld`:
   *   a key still held from before the prompt (the key that opened it, repeating) types nothing
   *   until a key is pressed afresh; `above`: text on its own line above the input's row, said
   *   with the prompt (aria-describedby), for what a long label would leave no room to type
   *   beside
   * @returns whether it opened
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
  }: {
    label: string;
    value?: string;
    caret?: number;
    placeholder?: string;
    complete?: (before: string) => string[];
    submit: (text: string) => void;
    escape?: () => void;
    dropHeld?: boolean;
    above?: string;
  }): boolean {
    if (!this.show(label, placeholder, label.trim())) return false;
    const input = this.input as HTMLInputElement;
    if (above) {
      const line = this.above as HTMLElement;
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
   * @param role  a y/N question is an alertdialog (m7-a11y)
   * @returns whether it opened (not over a page in DOM fullscreen)
   */
  private show(
    label: string,
    placeholder: string,
    ariaLabel: string,
    role: "dialog" | "alertdialog" = "dialog",
  ): boolean {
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
    (this.label as HTMLElement).textContent = label;
    this.clearAbove();
    input.placeholder = placeholder;
    input.setAttribute("aria-label", ariaLabel);
    // A non-modal dialog at the window's foot, named as its input: a screen reader says what
    // is asked as focus lands in it.
    const el = this.el as HTMLElement;
    el.setAttribute("role", role);
    el.setAttribute("aria-label", ariaLabel);
    input.value = "";
    (this.el as HTMLElement).hidden = false;
    this.win.document.documentElement.setAttribute(OPEN_ATTR, "true");
    input.focus();
    this.changed();
    dropped?.();
    return true;
  }

  /**
   * Hides the prompt; focus goes back where it was (`restoreFocus`), or to the selected browser
   * after a tab switch or when that element is gone.
   */
  close({
    restoreFocus = true,
    tabChanged = false,
  }: { restoreFocus?: boolean; tabChanged?: boolean } = {}) {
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
      (
        this.win as unknown as { gBrowser?: { selectedBrowser: HTMLElement } }
      ).gBrowser?.selectedBrowser.focus();
    } else if (restoreFocus) {
      focusOpener(this.win, opener as Element);
    }
    (this.el as HTMLElement).hidden = true;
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

  private onKeyDown(e: KeyboardEvent) {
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
      const text = (this.input as HTMLInputElement).value;
      this.close();
      submit(text);
    } else if (e.key === "Enter") {
      const tab = this.tab;
      const text = (this.input as HTMLInputElement).value;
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
   */
  private complete(direction: 1 | -1) {
    const input = this.input as HTMLInputElement;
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
    const pick = this.cycle.candidates[this.cycle.index] as string;
    input.value = pick + this.cycle.after;
    input.setSelectionRange(pick.length, pick.length);
  }

  /**
   * Focus moving elsewhere in the window cancels; the window losing focus keeps the prompt, and
   * so does Firefox's tab switch blurring it as it shows the new tab (isTabSwitchBlur).
   */
  private onFocusOut(event: FocusEvent) {
    const switchBlur = isTabSwitchBlur(this.win, event);
    this.win.setTimeout(() => {
      const doc = this.win.document;
      if (!this.isOpen || doc.activeElement === this.input) return;
      const page = switchBlur ? pageAfterTabSwitch(this.win) : null;
      if (page) {
        this.opener = page;
        this.input?.focus();
        return;
      }
      if (doc.hasFocus()) {
        this.close({ restoreFocus: false });
      }
    }, 0);
  }

  /**
   * Empties and hides the line above: it is the one `prompt` that asked for it, and no other
   * question's, and a page's text in it (the picker's kept values) does not stay in the window
   * once the line closes.
   */
  private clearAbove() {
    if (!this.above) return;
    this.above.hidden = true;
    this.above.textContent = "";
    this.input?.removeAttribute("aria-describedby");
  }

  private build(): HTMLInputElement {
    const doc = this.win.document;
    loadCmdlineSheet(this.win);
    const el = (tag: string, className?: string) => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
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
    const input = el("input") as HTMLInputElement;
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
    input.addEventListener("focusout", (e) => this.onFocusOut(e));
    row.append(prompt, input);
    panel.append(above, row);
    container.append(panel);
    const statusBar = doc.getElementById(STATUSBAR_ID);
    const browser = doc.getElementById("browser");
    if (statusBar) statusBar.before(container);
    else if (browser) browser.after(container);
    else doc.body.append(container);
    // The panel's height as a long question wraps, for the notice above it (as ui/cmdline.mts).
    const Observer = (this.win as BrowserWindow & { ResizeObserver: typeof ResizeObserver })
      .ResizeObserver;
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
