/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The `:` command line (spec: docs/specs/m1-cmdline.md). A chrome-level <input> in our own
// container at the bottom of the window, above the status bar when there is one. VimmaHost
// opens and cancels it (`command.open`, `command.cancel` on Esc) and runs what it parses; the
// input's own keydown handles the line's editing keys: Tab / shift+Tab, Up / Down and Enter.
// Up / Down walk history, or the completion list once Down enters it
// (docs/specs/cmdline-arrow-completion.md); the host's suggestion keys, ctrl+p / ctrl+n by
// default, do the same through `arrow` (issue #2518).

import { focusOpener, isTabSwitchBlur, pageAfterTabSwitch } from "./toolbar.mjs";
import {
  cmdlineArrow,
  completeCommandLine,
  createHistory,
  historyNext,
  historyPrevious,
  parseChain,
  pushHistory,
} from "../core/cmdline.mjs";

import type {
  Candidate,
  CommandError,
  ChainResult,
  CompletionArgs,
  History,
  UserCommands,
} from "../core/cmdline.mjs";

export const CMDLINE_ID = "vimma-cmdline";
export const CMDLINE_INPUT_ID = "vimma-cmdline-input";
const LIST_ID = "vimma-cmdline-completions";
const STATUSBAR_ID = "vimma-statusbar";
const STYLESHEET = "chrome://browser/skin/vimma/cmdline.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** windows our stylesheet is loaded into */
const styled: WeakSet<BrowserWindow> = new WeakSet();

/** Set on the chrome root while the line is open (cmdline.css moves the notice above it). */
const OPEN_ATTR = "vimma-cmdline-open";
/** The open line's height on the chrome root, for the notice. */
const HEIGHT_VAR = "--vimma-cmdline-height";

/** the entries; cursors stay per command line */
type HistoryStore = { history: History };

/**
 * The entries every non-private window of the session shares, in memory (Vim's history is
 * global too). A private window gets its own store, dropped with the window, and never writes
 * here. Persisting this later (a file in the profile, not a pref) must keep that rule: nothing
 * typed in a private window is stored (spec, Settled).
 */
const sharedHistory: HistoryStore = { history: createHistory() };

/**
 * Loads cmdline.css into `win` once (loading it twice throws); the rename prompt shares it.
 */
export function loadCmdlineSheet(win: BrowserWindow) {
  if (styled.has(win)) return;
  win.windowUtils.loadSheetUsingURIString(STYLESHEET, win.windowUtils.AUTHOR_SHEET);
  styled.add(win);
}

function isPrivate(win: BrowserWindow) {
  const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
    "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  );
  return PrivateBrowsingUtils.isWindowPrivate(win);
}

interface Callbacks {
  run: (result: Extract<ChainResult, { kind: "run" }>) => void;
  /** after it opens, closes, loses focus to a dialog or gets it back (the status bar's mode) */
  changed?: () => void;
  /** what commands' arguments complete to (`{ addon: names }`), for the line as it stands */
  args?: (line: string) => CompletionArgs;
  /** action ids whose commands do not exist now (an unfinished feature's, while its pref is off) */
  hidden?: () => readonly string[];
  /** `[commands]` of config.toml: names that run a chain (docs/specs/command-chains.md) */
  commands?: () => UserCommands;
  /** a candidate's keys in normal mode, as the keymap in force has them (#2858) */
  keys?: (candidate: Candidate) => readonly string[];
}

export class CommandLine {
  declare win: BrowserWindow;
  declare run: (result: Extract<ChainResult, { kind: "run" }>) => void;
  declare changed: () => void;
  declare args: (line: string) => CompletionArgs;
  declare hidden: () => readonly string[];
  declare commands: () => UserCommands;
  declare keys: (candidate: Candidate) => readonly string[];
  declare el: HTMLElement | null;
  declare input: HTMLInputElement | null;
  declare list: HTMLElement | null;
  declare error: HTMLElement | null;
  /** focused before open; close() returns focus there */
  declare opener: Element | null;
  /**
   * While Tab or Up / Down cycle the list; `typed` is the line before, which an arrow past
   * either end puts back, with `index` -1 until the next key.
   */
  declare cycle: { candidates: Candidate[]; index: number; typed: string } | null;
  declare store: HistoryStore;
  /** This line's own history cursor: another window browsing the shared entries keeps it. */
  declare cursor: { index: number | null; draft: string };
  declare resizeObserver: ResizeObserver | null;
  /** While a dialog has focus over the open line: watches where focus goes next. */
  declare afterDialog: ((e: FocusEvent) => void) | null;

  /**
   * @param win  a browser window
   * @param callbacks  `run` gets a parsed line once the command line has closed
   */
  constructor(
    win: BrowserWindow,
    {
      run,
      changed = () => {},
      args = () => ({}),
      hidden = () => [],
      commands = () => ({}),
      keys = () => [],
    }: Callbacks,
  ) {
    this.win = win;
    this.run = run;
    this.changed = changed;
    this.args = args;
    this.hidden = hidden;
    this.commands = commands;
    this.keys = keys;
    this.el = null;
    this.input = null;
    this.list = null;
    this.error = null;
    this.opener = null;
    this.cycle = null;
    this.store = isPrivate(win) ? { history: createHistory() } : sharedHistory;
    this.cursor = { index: null, draft: "" };
    this.resizeObserver = null;
    this.afterDialog = null;
  }

  get isOpen() {
    return !!this.el && !this.el.hidden;
  }

  /** Open with focus in its input: not while a dialog over the window or the tab has it. */
  get focused() {
    return this.isOpen && this.win.document.activeElement === this.input;
  }

  /** @param text  the line to start with (`open ` for an unbound `open_url` key) */
  open(text = "") {
    const root = this.win.document.documentElement;
    // Not over a fullscreen page (a video): Firefox hides its chrome there, as the bar does.
    if (!this.isOpen && root.hasAttribute("inDOMFullscreen")) return;
    const input = this.input ?? this.build().input;
    if (!this.isOpen) {
      this.opener = Services.focus.focusedElement;
      input.value = text;
      this.cycle = null;
      this.showError(null);
      this.resetCursor();
      (this.el as HTMLElement).hidden = false;
      root.setAttribute(OPEN_ATTR, "true");
      this.refreshList();
    }
    input.focus();
    this.changed();
  }

  /**
   * Puts `text` on the line and, with `run`, submits it as if typed there and Enter pressed:
   * into the history, an error shown on the open line, a command run once the line has closed.
   * A line left open with other text is closed first, so that text is never the one run. For a
   * `:` line typed in the start page's address bar (host/urlbar-commands.mts).
   */
  enter(text: string, { run }: { run: boolean }) {
    this.close({ restoreFocus: false });
    this.open(text);
    if (run && this.isOpen) this.submit();
  }

  /**
   * Hides the line. Focus goes back to what had it before `:` unless focus already moved on
   * (`restoreFocus: false`); after a tab switch, or when that element is gone, to the selected
   * browser.
   */
  close({
    restoreFocus = true,
    tabChanged = false,
  }: { restoreFocus?: boolean; tabChanged?: boolean } = {}) {
    if (!this.isOpen) return;
    this.stopWatching();
    const opener = this.opener;
    this.opener = null;
    this.cycle = null;
    this.resetCursor();
    // Focus first, then hide: hiding the focused input would drop focus to nowhere.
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
  }

  /** Close and remove the element (VimmaHost.uninit). */
  destroy() {
    this.close({ restoreFocus: false });
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.win.document.documentElement.style.removeProperty(HEIGHT_VAR);
    this.el?.remove();
    this.el = this.input = this.list = this.error = null;
  }

  /**
   * The line's own keys. The host has already seen the event: Esc and ctrl+b sequences never
   * get here; everything else passes through to the input.
   */
  private onKeyDown(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    switch (e.key) {
      case "Tab":
        this.complete(e.shiftKey ? -1 : 1);
        break;
      case "ArrowUp":
      case "ArrowDown":
        this.arrow(e.key === "ArrowUp" ? -1 : 1);
        break;
      case "Enter":
        this.submit();
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * Up (-1) or Down (1): the completion list or history (core `cmdlineArrow`). The host runs it
   * for ctrl+p and ctrl+n too, the suggestion keys (issue #2518), as Vim's command line has them.
   */
  arrow(direction: 1 | -1) {
    if (!this.focused) return;
    const input = this.input as HTMLInputElement;
    // Core's matches, not the list's rows: an error empties the list but keeps the line,
    // and Tab still completes it then.
    const shown =
      this.cycle?.candidates.length ??
      completeCommandLine(input.value, {
        args: this.args(input.value),
        hidden: this.hidden(),
        commands: this.commands(),
      }).candidates.length;
    const move = cmdlineArrow(
      {
        line: input.value,
        shown,
        selected: this.cycle && this.cycle.index >= 0 ? this.cycle.index : null,
        browsing: this.cursor.index !== null,
        atTyped: this.cycle?.index === -1,
      },
      direction,
    );
    if (move.kind === "select") {
      this.complete(direction);
      return;
    }
    if (move.kind === "leave") {
      const cycle = this.cycle as NonNullable<CommandLine["cycle"]>;
      input.value = cycle.typed;
      cycle.index = -1;
      this.renderList(cycle.candidates);
      return;
    }
    const step = direction < 0 ? historyPrevious : historyNext;
    const view = Object.freeze({ ...this.store.history, ...this.cursor });
    const next = step(view, input.value);
    this.cursor = { index: next.history.index, draft: next.history.draft };
    input.value = next.text;
    this.cycle = null;
    this.showError(null);
    this.refreshList();
  }

  private onInput() {
    this.cycle = null;
    this.resetCursor();
    this.showError(null);
    this.refreshList();
  }

  /**
   * Focus left the input. Moving elsewhere in the window (a click, `ctrl+b c`) closes the line
   * without running it; the window losing focus (alt+tab) keeps it, so it is there on return.
   * A dialog over the window or the tab (a page's `alert`, "Leave page?") keeps it too, as the
   * `/` prompt is kept: Firefox gives focus back to what had it when the dialog closes
   * (SubDialog.sys.mjs, `_topLevelPrevActiveElement`), and a closed line would leave focus on
   * nothing, in insert mode with no field (#1304). Firefox's tab switch blurring it as it shows
   * the new tab keeps it too, with focus back on it (isTabSwitchBlur).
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
      if (doc.hasFocus() && !this.isDialogOverLine(doc.activeElement)) {
        this.close({ restoreFocus: false });
        return;
      }
      if (doc.hasFocus()) this.watchAfterDialog();
      // The status bar leaves COMMAND while the dialog has the keys.
      this.changed();
    }, 0);
  }

  /**
   * A dialog frame over the selected tab or over the window (`gDialogBox`), the ones that can
   * open over the line and give focus back to it. Tab dialogs sit in the tab's container
   * (browser.js, `TabDialogBox._containerFor`).
   */
  private isDialogOverLine(el: Element | null) {
    if (!el?.classList.contains("dialogFrame")) return false;
    if (el.closest("#window-modal-dialog")) return true;
    const selected = (this.win as unknown as { gBrowser?: { selectedBrowser: Element } }).gBrowser
      ?.selectedBrowser;
    const container = selected?.closest(".browserSidebarContainer");
    return !!container && container.contains(el);
  }

  /**
   * Focus left the dialog: back on the line, it stays; on another dialog, the watch goes on;
   * anywhere else (the address bar, a click on the page), the line closes as on any focus move,
   * so it is never left open behind with no way back to it.
   */
  private watchAfterDialog() {
    if (this.afterDialog) return;
    this.afterDialog = (e: FocusEvent) => {
      const target = e.target as Element;
      if (target === this.input) this.stopWatching();
      else if (!this.isDialogOverLine(target)) this.close({ restoreFocus: false });
    };
    this.win.document.addEventListener("focusin", this.afterDialog, true);
  }

  private stopWatching() {
    if (!this.afterDialog) return;
    this.win.document.removeEventListener("focusin", this.afterDialog, true);
    this.afterDialog = null;
  }

  private resetCursor() {
    this.cursor = { index: null, draft: "" };
  }

  private submit() {
    const input = this.input as HTMLInputElement;
    const line = input.value;
    // The whole line, every step parsed before any runs (docs/specs/command-chains.md
    // behaviour 3); it goes into the history as one entry, as typed (behaviour 10).
    const result = parseChain(line, { hidden: this.hidden(), commands: this.commands() });
    this.store.history = pushHistory(this.store.history, line);
    this.resetCursor();
    if (result.kind === "error") {
      this.cycle = null;
      this.renderList([]);
      this.showError(result.error);
      return;
    }
    // Close first: the command then finds focus where `:` was pressed (a page for
    // `:scroll_down`), and may move it (`:tabnew` focuses the new tab's URL bar).
    this.close();
    if (result.kind === "run") this.run(result);
  }

  /**
   * Tab: the next candidate for the command word (shift+Tab: the previous), wrapping.
   */
  private complete(direction: 1 | -1) {
    const input = this.input as HTMLInputElement;
    if (!this.cycle) {
      const { candidates } = completeCommandLine(input.value, {
        args: this.args(input.value),
        hidden: this.hidden(),
        commands: this.commands(),
      });
      if (!candidates.length) return;
      this.cycle = {
        candidates,
        index: direction > 0 ? 0 : candidates.length - 1,
        typed: input.value,
      };
      this.renderList(candidates);
    } else {
      const n = this.cycle.candidates.length;
      const { index } = this.cycle;
      this.cycle.index = index < 0 ? (direction > 0 ? 0 : n - 1) : (index + direction + n) % n;
    }
    const { candidates, index } = this.cycle;
    input.value = (candidates[index] as Candidate).value;
    this.markSelected(index);
  }

  /**
   * Draws the list again for the line as it stands, once names it completes to have come in
   * (`:viewsource`'s folder, read in the background); not while Tab or an arrow cycles it.
   */
  refresh() {
    if (this.isOpen && !this.cycle) this.refreshList();
  }

  /**
   * The list follows typing while the line is just the command word.
   */
  private refreshList() {
    const value = (this.input as HTMLInputElement).value;
    const word = value.replace(/^[\s:]*/, "");
    this.renderList(
      word
        ? completeCommandLine(value, {
            args: this.args(value),
            hidden: this.hidden(),
            commands: this.commands(),
          }).candidates
        : [],
    );
  }

  private renderList(candidates: Candidate[]) {
    const list = this.list as HTMLElement;
    const doc = this.win.document;
    list.replaceChildren(
      ...candidates.map((c, i) => {
        const row = doc.createElementNS(HTML_NS, "li") as HTMLElement;
        row.id = `${LIST_ID}-${i}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        row.dataset.value = c.value;
        row.dataset.kind = c.kind;
        const name = doc.createElementNS(HTML_NS, "span");
        name.className = "vimma-cmdline-name";
        name.textContent = c.label ?? c.value;
        const description = doc.createElementNS(HTML_NS, "span");
        description.className = "vimma-cmdline-description";
        description.textContent = c.description;
        const keys = doc.createElementNS(HTML_NS, "span");
        keys.className = "vimma-cmdline-keys";
        keys.textContent = this.keys(c).join(", ");
        row.append(name, description, keys);
        return row;
      }),
    );
    list.hidden = candidates.length === 0;
    (this.input as HTMLInputElement).removeAttribute("aria-activedescendant");
    (this.input as HTMLInputElement).setAttribute("aria-expanded", String(candidates.length > 0));
  }

  private markSelected(index: number) {
    const list = this.list as HTMLElement;
    const input = this.input as HTMLInputElement;
    for (const [i, row] of [...list.children].entries()) {
      row.setAttribute("aria-selected", String(i === index));
      if (i === index) {
        input.setAttribute("aria-activedescendant", row.id);
        row.scrollIntoView({ block: "nearest" });
      }
    }
  }

  /**
   * @param error  null clears it
   */
  private showError(error: CommandError | null) {
    const el = this.error as HTMLElement;
    if (!error) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    const hint =
      error.code === "unknown-command" && error.suggestions.length
        ? `; did you mean ${error.suggestions.map((s) => `:${s}`).join(", ")}?`
        : "";
    el.textContent = `${error.message}${hint}`;
    el.hidden = false;
  }

  private build(): { input: HTMLInputElement } {
    const doc = this.win.document;
    loadCmdlineSheet(this.win);
    const el = (tag: string, className?: string) => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
      if (className) node.className = className;
      return node;
    };

    const container = el("div");
    container.id = CMDLINE_ID;
    container.hidden = true;
    const panel = el("div", "vimma-cmdline-panel");

    const list = el("ul");
    list.id = LIST_ID;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Completions");
    list.hidden = true;

    const row = el("div", "vimma-cmdline-row");
    const prompt = el("span", "vimma-cmdline-prompt");
    prompt.textContent = ":";
    prompt.setAttribute("aria-hidden", "true");
    const input = el("input") as HTMLInputElement;
    input.id = CMDLINE_INPUT_ID;
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-label", "Command line");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", LIST_ID);
    input.setAttribute("aria-expanded", "false");
    input.addEventListener("keydown", (e) => this.onKeyDown(e));
    input.addEventListener("input", () => this.onInput());
    input.addEventListener("focusout", (e) => this.onFocusOut(e));
    // Back from a dialog: COMMAND again. open() reports its own change, since it may find the
    // input focused already, with no focus event.
    input.addEventListener("focus", () => this.changed());
    row.append(prompt, input);

    const error = el("div", "vimma-cmdline-error");
    error.setAttribute("role", "alert");
    error.hidden = true;

    panel.append(list, row, error);
    container.append(panel);
    // In the body's flex column: before the status bar if there is one, else right after
    // #browser, so the line sits at the window's foot either way.
    const statusBar = doc.getElementById(STATUSBAR_ID);
    const browser = doc.getElementById("browser");
    if (statusBar) statusBar.before(container);
    else if (browser) browser.after(container);
    else doc.body.append(container);

    const Observer = (this.win as BrowserWindow & { ResizeObserver: typeof ResizeObserver })
      .ResizeObserver;
    const observer = new Observer(() => {
      if (!this.isOpen) return;
      const height = Math.ceil(panel.getBoundingClientRect().height);
      doc.documentElement.style.setProperty(HEIGHT_VAR, `${height}px`);
    });
    observer.observe(panel);
    this.resizeObserver = observer;

    this.el = container;
    this.input = input;
    this.list = list;
    this.error = error;
    return { input };
  }
}
