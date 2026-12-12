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
// After the token, a second line asks for its expiry date (behaviour 76), shown as typed, since a
// date is no secret: the token leaves its input on the first Enter and is held only until the
// field closes, so that a refused date is typed again without the token.
// Only the user's own `:api token` opens it: no agent command, page or control-socket command
// reaches `open`.

import { loadCmdlineSheet } from "./cmdline.mjs";

export const API_TOKEN_ID = "vimma-api-token";
export const API_TOKEN_INPUT_ID = "vimma-api-token-input";
export const API_TOKEN_DATE_ROW_ID = "vimma-api-token-date-row";
export const API_TOKEN_DATE_ID = "vimma-api-token-date";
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
 * used; what storing the token does). `line` 0: a tried service, which has no file. `basic`: the
 * field takes a user name and password as `user name:password` (agent-apis behaviour 53).
 */
export type TokenTarget = {
  name: string;
  origin: string;
  file: string;
  line: number;
  proposed: boolean;
  note?: string;
  basic?: boolean;
};
/**
 * The field's checks: the token's (why it would be refused, never repeating it), and the date
 * line's (the date to keep, null when none was typed, or why it is refused).
 */
type FieldChecks = {
  token?: (text: string) => string | null;
  date?: (text: string) => { expires: string | null } | { error: string };
};
/** What the date line takes, typed or pasted: anything else is refused before it shows. */
const DATE_CHARS = /^[0-9-]*$/;
const DATE_CHARS_ERROR =
  "the expiry date takes digits and - only (YYYY-MM-DD); what was typed there was not used";

export class ApiTokenField {
  declare win: BrowserWindow;
  declare changed: () => void;
  declare el: HTMLElement | null;
  declare input: HTMLInputElement | null;
  declare info: HTMLElement | null;
  declare warn: HTMLElement | null;
  /** the input's prompt, which names what it takes */
  declare prompt: HTMLElement | null;
  /** Enter, while open */
  declare store: ((token: string, expires: string | null) => void) | null;
  /** while open */
  declare checks: FieldChecks;
  /** The token, between its Enter and the date's, never in an input meanwhile. */
  declare held: string;
  /** said in place of the token's input once it is taken */
  declare tokenTaken: HTMLElement | null;
  declare dateRow: HTMLElement | null;
  declare dateInput: HTMLInputElement | null;
  /** why a token or a date was refused */
  declare error: HTMLElement | null;
  /** a focus move closed it with something typed, while open */
  declare lost: (() => void) | null;
  /** focused before open */
  declare opener: Element | null;
  declare resizeObserver: ResizeObserver | null;

  /**
   * @param callbacks  changed: after it opens or closes
   */
  constructor(win: BrowserWindow, { changed = () => {} }: { changed?: () => void } = {}) {
    this.win = win;
    this.changed = changed;
    this.el = null;
    this.input = null;
    this.info = null;
    this.warn = null;
    this.prompt = null;
    this.store = null;
    this.checks = {};
    this.held = "";
    this.tokenTaken = null;
    this.dateRow = null;
    this.dateInput = null;
    this.error = null;
    this.lost = null;
    this.opener = null;
    this.resizeObserver = null;
  }

  get isOpen() {
    return !!this.el && !this.el.hidden;
  }

  /**
   * Opens the field for `target`; Enter on the token asks for its expiry date, and Enter on
   * that line hands the token and the date the date check took to `store` once the field has closed
   * and emptied. `lost` is called when focus moving elsewhere closed it with something typed, so
   * that the user is told nothing was stored.
   * @param checks  without a date check, the token's Enter stores it with no date
   * @returns whether it opened (not over a page in DOM fullscreen)
   */
  open(
    target: TokenTarget,
    store: (token: string, expires: string | null) => void,
    lost?: () => void,
    checks: FieldChecks = {},
  ): boolean {
    if (this.win.document.documentElement.hasAttribute("inDOMFullscreen")) return false;
    if (!this.input) this.build();
    if (!this.isOpen) this.opener = Services.focus.focusedElement;
    // A new input each time: an old one's undo history could bring back the last token typed.
    const input = this.newInput();
    (this.input as HTMLInputElement).replaceWith(input);
    this.input = input;
    this.store = store;
    this.lost = lost ?? null;
    this.checks = checks;
    this.held = "";
    this.showDateLine(false);
    // A try has no file (line 0): its place is said in words (agent-apis behaviour 45).
    const where = target.line ? `${target.file}:${target.line}` : target.file;
    const what = target.basic ? "user name:password" : "token";
    (this.prompt as HTMLElement).textContent = `${what}: `;
    (this.info as HTMLElement).textContent =
      `${what} for ${target.name} · sent only to ${target.origin} · ${where} · Enter takes it, Esc cancels`;
    const warn = this.warn as HTMLElement;
    // agent-apis behaviour 25, decision 22: a look-alike host is caught here or not at all.
    const lines = [
      target.proposed
        ? `⚠ ${target.name} came from an agent's proposal: check that ${target.origin} is the service's own address before you enter a token`
        : "",
      target.note ?? "",
    ].filter(Boolean);
    warn.textContent = lines.join(" · ");
    warn.hidden = !lines.length;
    const label = `${target.basic ? "User name and password, as user name:password," : "Token"} for ${target.name}, sent only to ${target.origin}`;
    input.setAttribute("aria-label", label);
    (this.dateInput as HTMLInputElement).setAttribute(
      "aria-label",
      `Expiry date of the token for ${target.name}, as YYYY-MM-DD; Enter with none skips it`,
    );
    (this.el as HTMLElement).setAttribute("aria-label", label);
    (this.el as HTMLElement).hidden = false;
    this.win.document.documentElement.setAttribute(OPEN_ATTR, "true");
    input.focus();
    this.changed();
    return true;
  }

  /**
   * Hides and empties the field; focus goes back where it was.
   */
  close({ restoreFocus = true }: { restoreFocus?: boolean } = {}) {
    if (!this.isOpen) return;
    const input = this.input as HTMLInputElement;
    input.value = "";
    this.held = "";
    this.store = null;
    this.lost = null;
    this.checks = {};
    this.showDateLine(false);
    const opener = this.opener;
    this.opener = null;
    (this.el as HTMLElement).hidden = true;
    this.win.document.documentElement.removeAttribute(OPEN_ATTR);
    if (restoreFocus) {
      if (opener?.isConnected) (opener as HTMLElement).focus();
      else
        (
          this.win as unknown as { gBrowser?: { selectedBrowser: HTMLElement } }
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
    this.el = this.input = this.info = this.warn = this.prompt = null;
    this.tokenTaken = this.dateRow = this.dateInput = this.error = null;
  }

  /**
   * The date line shown, with the token's input said taken, or hidden and emptied with the
   * token's input back.
   */
  private showDateLine(shown: boolean) {
    const date = this.dateInput as HTMLInputElement;
    if (!shown) date.value = "";
    (this.dateRow as HTMLElement).hidden = !shown;
    this.say("");
    (this.input as HTMLInputElement).hidden = shown;
    (this.tokenTaken as HTMLElement).hidden = !shown;
  }

  private onKeyDown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (e.target === this.dateInput) this.takeDate();
      else this.takeToken();
    } else if (e.key === "Escape") {
      this.close();
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * A refusal on the field's own line, or none with "".
   */
  private say(text: string) {
    const error = this.error as HTMLElement;
    error.textContent = text;
    error.hidden = !text;
  }

  /**
   * Enter on the token: out of its input at once; a token that would be refused stays on its
   * line with the reason, before any date is asked; then the date line, or, without a date check,
   * stored as before.
   */
  private takeToken() {
    const input = this.input as HTMLInputElement;
    const token = input.value;
    // Out of the field at once: it holds the token only while it is typed.
    input.value = "";
    const refused = this.checks.token?.(token) ?? null;
    if (refused) {
      this.say(refused);
      return;
    }
    if (this.checks.date) {
      this.held = token;
      this.showDateLine(true);
      (this.dateInput as HTMLInputElement).focus();
      return;
    }
    this.finish(token, null);
  }

  /**
   * Enter on the date line: a refused date is said on the field's own line, which stays open with
   * the token held, so one mistyped digit does not mean typing the token again.
   */
  private takeDate() {
    const date = this.dateInput as HTMLInputElement;
    const checked = this.checks.date?.(date.value) ?? { expires: null };
    if ("error" in checked) {
      this.say(checked.error);
      date.select();
      return;
    }
    const token = this.held;
    this.held = "";
    this.finish(token, checked.expires);
  }

  private finish(token: string, expires: string | null) {
    const store = this.store;
    // The token goes to `store` even if closing throws (an opener gone mid-focus): a store
    // skipped there would leave the user with nothing stored and nothing said.
    try {
      this.close();
    } finally {
      store?.(token, expires);
    }
  }

  /**
   * Focus moving elsewhere in the window cancels, and empties the field; the window losing focus
   * keeps it.
   */
  private onFocusOut() {
    this.win.setTimeout(() => {
      const doc = this.win.document;
      const active = doc.activeElement;
      // From the token's input to the date line is a move within the field.
      if (this.isOpen && active !== this.input && active !== this.dateInput && doc.hasFocus()) {
        const lost = this.input?.value || this.held ? this.lost : null;
        this.close({ restoreFocus: false });
        lost?.();
      }
    }, 0);
  }

  private build(): HTMLInputElement {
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
    const el = (tag: string, className?: string) => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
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
    const taken = el("span", "vimma-api-token-taken");
    taken.textContent = "typed (not shown)";
    taken.hidden = true;
    row.append(prompt, input, taken);
    // The expiry date's line (behaviour 76): a plain text input, since a date is no secret.
    const dateRow = el("div", "vimma-cmdline-row");
    dateRow.id = API_TOKEN_DATE_ROW_ID;
    dateRow.hidden = true;
    const datePrompt = el("span", "vimma-cmdline-prompt");
    datePrompt.textContent = "expires (YYYY-MM-DD, Enter skips): ";
    datePrompt.setAttribute("aria-hidden", "true");
    const date = doc.createElementNS(HTML_NS, "input") as HTMLInputElement;
    date.id = API_TOKEN_DATE_ID;
    date.type = "text";
    date.spellcheck = false;
    date.autocomplete = "off";
    date.setAttribute("inputmode", "numeric");
    date.maxLength = 10;
    // A token pasted or typed here by mistake would show in clear: only a date's characters go in.
    date.addEventListener("beforeinput", (e) => {
      if (e.data !== null && !DATE_CHARS.test(e.data)) {
        e.preventDefault();
        this.say(DATE_CHARS_ERROR);
      }
    });
    date.addEventListener("paste", (e) => {
      if (!DATE_CHARS.test(e.clipboardData?.getData("text/plain") ?? "")) {
        e.preventDefault();
        this.say(DATE_CHARS_ERROR);
      }
    });
    date.addEventListener("drop", (e) => e.preventDefault());
    date.addEventListener("keydown", (e) => this.onKeyDown(e));
    date.addEventListener("focusout", () => this.onFocusOut());
    dateRow.append(datePrompt, date);
    const error = el("div", "vimma-cmdline-error");
    error.setAttribute("role", "alert");
    error.hidden = true;
    panel.append(info, warn, row, dateRow, error);
    container.append(panel);
    const statusBar = doc.getElementById(STATUSBAR_ID);
    const browser = doc.getElementById("browser");
    if (statusBar) statusBar.before(container);
    else if (browser) browser.after(container);
    else doc.body.append(container);
    // The panel's height as its lines wrap, for the notice above it (as ui/cmdline.mjs).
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
    this.info = info;
    this.warn = warn;
    this.prompt = prompt;
    this.tokenTaken = taken;
    this.dateRow = dateRow;
    this.dateInput = date;
    this.error = error;
    return input;
  }

  /**
   * An empty password input with its listeners.
   */
  private newInput(): HTMLInputElement {
    const input = this.win.document.createElementNS(HTML_NS, "input") as HTMLInputElement;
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
