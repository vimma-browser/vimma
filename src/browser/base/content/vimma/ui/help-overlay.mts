/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The `prefix+?` bindings overlay (spec: docs/specs/m0-help-overlay.md). A modal <dialog> in the
// chrome document, so it sits above every page: about:preferences, pdf.js, remote content.
// Keys reach it only through VimmaHost; it owns no key handling of its own.

import { scrollKey } from "./scroll-keys.mjs";
import { focusOpener } from "./toolbar.mjs";
import {
  KEY_FILTER_MARK,
  bindingTable,
  defaultsOffText,
  keyLegend,
  searchBindings,
} from "../core/help.mjs";
import { helpEmptyText, helpPlaceholder } from "../core/key-hints.mjs";

import type { Keymap } from "../core/keymap.mjs";
import type { BindingRow } from "../core/help.mjs";

export const HELP_OVERLAY_ID = "vimma-help";
const STYLESHEET = "chrome://browser/skin/vimma/help-overlay.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** windows our stylesheet is loaded into */
const styled: WeakSet<BrowserWindow> = new WeakSet();

export class HelpOverlay {
  declare win: BrowserWindow;
  declare keymap: Keymap;
  declare firefoxOn: () => readonly { chord: string; id: string; label: string }[];
  declare hidden: () => readonly string[];
  /** told when the filter or the open state changes, for the host's state listeners */
  declare changed: () => void;
  /** the Firefox rows the dialog was built with, to rebuild when they change */
  declare firefoxBuilt: string;
  declare rows: BindingRow[];
  declare runnable: ReadonlySet<string> | undefined;
  declare dialog: HTMLDialogElement | null;
  declare input: HTMLInputElement | null;
  /** the line a filter that matches no row shows */
  declare empty: HTMLElement | null;
  /** the section above the groups that lists the rows bound to the key the filter names */
  declare keyMatches: HTMLElement | null;
  /** focused before open; close() falls back if it is gone */
  declare opener: Element | null;

  /**
   * @param win  a browser window
   * @param keymap  the keymap the dispatcher uses, so help cannot drift from behaviour
   * @param runnable  action ids the host runs (VimmaHost's RUNNABLE);
   *   the others are dimmed, under a legend (core's isRunnable).
   *   Without it every row counts as runnable and there is no legend.
   * @param firefoxOn  the Firefox keys `[firefox] enable` keeps on, read at each open: Firefox
   *   adds keys late (DevTools), so the list can change without a new keymap
   * @param hidden  action names not listed now: an unfinished feature's, while its pref is off
   *   (CONTRIBUTING.md, "Unfinished features")
   * @param changed  called after the filter changes and after the dialog closes: typing into the
   *   filter is the input's own and ends no key the host handles, so nothing else says so
   */
  constructor(
    win: BrowserWindow,
    keymap: Keymap,
    runnable?: ReadonlySet<string>,
    firefoxOn: () => readonly { chord: string; id: string; label: string }[] = () => [],
    hidden: () => readonly string[] = () => [],
    changed: () => void = () => {},
  ) {
    this.win = win;
    this.keymap = keymap;
    this.firefoxOn = firefoxOn;
    this.hidden = hidden;
    this.changed = changed;
    // Listed at the first open (open() sees no Firefox rows built yet), not here: every window
    // makes its overlay before it first paints, and listing every binding is not cheap.
    this.firefoxBuilt = "";
    this.rows = [];
    this.runnable = runnable;
    this.dialog = null;
    this.input = null;
    this.empty = null;
    this.keyMatches = null;
    this.opener = null;
  }

  /**
   * A new keymap (config.toml reloaded, m5-config-load): the rows are rebuilt from it; an open
   * overlay closes, so it never lists bindings that no longer apply.
   */
  setKeymap(keymap: Keymap) {
    this.destroy(); // the dialog is built from the rows once; the next open builds it anew
    this.keymap = keymap;
    this.firefoxBuilt = ""; // the next open() lists the rows again, the Firefox ones with them
    this.rows = [];
  }

  /**
   * What prefix and leader stand for in the rows: `prefix = ctrl+b · leader = space`. Read at the
   * open, so that making the overlay compiles no lazy keymap (keymap.ts lazyKeymap).
   */
  get legend() {
    return keyLegend(this.keymap);
  }

  get isOpen() {
    return !!this.dialog?.open;
  }

  /** The filter holds more than spaces while the overlay is open; its text stays here. */
  get filtered() {
    return this.isOpen && !!this.input?.value.trim();
  }

  get filterFocused() {
    return this.isOpen && this.win.document.activeElement === this.input;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    if (this.isOpen) return;
    this.opener = Services.focus.focusedElement;
    const firefox = this.firefoxOn();
    if (JSON.stringify(firefox) !== this.firefoxBuilt) {
      this.destroy();
      this.firefoxBuilt = JSON.stringify(firefox);
      this.rows = bindingTable(this.keymap, { runnable: this.runnable, firefox });
    }
    const dialog = this.dialog ?? this.build();
    (this.input as HTMLInputElement).value = "";
    this.applyFilter();
    dialog.showModal();
    dialog.scrollTop = 0;
    // Not redundant: showModal() focuses the first focusable descendant, the filter input.
    dialog.focus();
  }

  /**
   * HTMLDialogElement.close() returns focus to where it was before showModal(). When the tab
   * changed underneath (`tabChanged`) or that element is gone, focus the selected browser
   * instead of a dying one or nothing.
   */
  close({ tabChanged = false }: { tabChanged?: boolean } = {}) {
    if (!this.isOpen) return;
    (this.dialog as HTMLDialogElement).close();
    const opener = this.opener;
    this.opener = null;
    if (tabChanged || !opener?.isConnected) {
      (
        this.win as unknown as { gBrowser?: { selectedBrowser: HTMLElement } }
      ).gBrowser?.selectedBrowser.focus();
    } else {
      // close() gave focus back to the opener directly, which the hidden address bar refuses.
      focusOpener(this.win, opener);
    }
  }

  /** Close and remove the dialog (VimmaHost.uninit). */
  destroy() {
    this.close();
    this.dialog?.remove();
    this.dialog = null;
    this.input = null;
    this.empty = null;
    this.keyMatches = null;
  }

  /**
   * A key help mode leaves unbound: the scroll keys of the other read-only views (scroll-keys.mts,
   * issue #2517), so j, k, ctrl+d, ctrl+u, gg and G move through the rows.
   * @param key  as formatKey writes it
   */
  scrollKey(key: string): boolean {
    return this.isOpen && scrollKey(this.win, this.dialog as HTMLDialogElement, key);
  }

  focusFilter() {
    this.input?.focus();
  }

  private applyFilter() {
    const dialog = this.dialog as HTMLDialogElement;
    const query = (this.input as HTMLInputElement).value;
    const hidden = this.hidden();
    const found = searchBindings(this.rows, query, this.keymap);
    // docs/specs/m0-help-overlay.md, "Looking a key up": the rows bound to the key leave their
    // groups for a section of their own above them, showing the bindings that matched.
    const exact = found.exact.filter((m) => !hidden.includes(m.row.name));
    const moved = new Set(exact.map((m) => m.row.name));
    const shown = new Set(
      found.others.map((r) => r.name).filter((name) => !hidden.includes(name) && !moved.has(name)),
    );
    const top = this.keyMatches as HTMLElement;
    // The key keeps its case: the heading's capitals would turn p into P, another key.
    const heading = this.el("h2", "", "Bound to ");
    heading.append(this.el("span", "vimma-help-key-name", this.filterKey(query)));
    top.replaceChildren(heading);
    for (const m of exact) top.append(this.rowElement(m.row, m.keys, "vimma-help-key-match"));
    top.hidden = exact.length === 0;
    for (const section of dialog.querySelectorAll("section")) {
      if (section === top) continue;
      let any = false;
      for (const row of section.querySelectorAll("[data-action]")) {
        const visible = shown.has((row as HTMLElement).dataset.action ?? "");
        (row as HTMLElement).hidden = !visible;
        any ||= visible;
      }
      (section as HTMLElement).hidden = !any;
    }
    // An empty box reads as broken. Commands with no key are listed nowhere here, so the line
    // points at the command line's completion, where they are.
    const empty = this.empty as HTMLElement;
    empty.hidden = shown.size + exact.length > 0;
    empty.textContent = empty.hidden ? "" : helpEmptyText(this.keymap, query);
  }

  /** The key as the filter names it, without `key:` and the spaces around it. */
  private filterKey(query: string) {
    const text = query.trim();
    return text.toLowerCase().startsWith(KEY_FILTER_MARK)
      ? text.slice(KEY_FILTER_MARK.length).trim()
      : text;
  }

  private el(tag: string, className?: string, text?: string) {
    const node = this.win.document.createElementNS(HTML_NS, tag) as HTMLElement;
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** One binding row; `keys` are the bindings it shows, all of the row's by default. */
  private rowElement(r: BindingRow, keys = r.bindings, extraClass = "") {
    const row = this.el("div", `vimma-help-row ${extraClass}`.trim());
    row.dataset.action = r.name;
    row.dataset.runnable = String(r.runnable);
    // Screen readers get the mark the dimming shows.
    if (!r.runnable) row.setAttribute("aria-description", "not implemented yet");
    row.append(
      this.el("span", "vimma-help-override", r.overridden ? "*" : ""),
      this.el("span", "vimma-help-keys", keys.length ? keys.join(", ") : "(unbound)"),
      this.el("span", "vimma-help-name", r.name),
      this.el("span", "vimma-help-description", r.description),
    );
    return row;
  }

  private build(): HTMLDialogElement {
    const doc = this.win.document;
    if (!styled.has(this.win)) {
      // Loading the same sheet twice throws NS_ERROR_ILLEGAL_VALUE (re-init, a second overlay).
      this.win.windowUtils.loadSheetUsingURIString(STYLESHEET, this.win.windowUtils.AUTHOR_SHEET);
      styled.add(this.win);
    }

    const el = this.el.bind(this);

    const dialog = el("dialog") as HTMLDialogElement;
    dialog.id = HELP_OVERLAY_ID;
    dialog.addEventListener("close", () => this.changed());
    dialog.tabIndex = -1;
    dialog.setAttribute("aria-label", "Key bindings");
    // showModal() makes it modal already; said out loud for older assistive tech (m7-a11y).
    dialog.setAttribute("aria-modal", "true");

    const header = el("header");
    header.append(el("h1", "", "Key bindings"));
    const input = el("input") as HTMLInputElement;
    input.type = "search";
    // The keys in force (docs/specs/unbind-all.md behaviour 11).
    input.placeholder = helpPlaceholder(this.keymap);
    input.setAttribute("aria-label", "Filter bindings");
    input.addEventListener("input", () => {
      this.applyFilter();
      this.changed();
    });
    header.append(input);
    dialog.append(header);
    dialog.append(el("p", "vimma-help-key-legend", this.legend));
    // docs/specs/unbind-all.md behaviour 10: the list is the file's keymap, not the defaults.
    const off = defaultsOffText(this.keymap);
    if (off) dialog.append(el("p", "vimma-help-defaults-off", off));
    if (this.runnable) {
      dialog.append(el("p", "vimma-help-legend", "Dimmed rows: not implemented yet"));
    }
    const empty = el("p", "vimma-help-empty");
    empty.setAttribute("role", "status");
    empty.hidden = true;
    dialog.append(empty);
    const keyMatches = el("section", "vimma-help-key-matches");
    keyMatches.hidden = true;
    dialog.append(keyMatches);

    let section: HTMLElement | null = null;
    let group = "";
    for (const r of this.rows) {
      if (!section || r.group !== group) {
        group = r.group;
        section = el("section");
        section.append(el("h2", "", group));
        dialog.append(section);
      }
      const row = this.rowElement(r);
      section.append(row);
    }

    doc.body.append(dialog);
    this.dialog = dialog;
    this.input = input;
    this.empty = empty;
    this.keyMatches = keyMatches;
    return dialog;
  }
}
