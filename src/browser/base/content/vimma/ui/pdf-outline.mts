/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The PDF viewer's outline panel (docs/specs/pdf-mode.md decision 10): a box in the side panel's
// slot, built by its helpers (side-panel.mts) and styled by side-panel.css, showing the outline
// the host parsed (parsePdfOutline). Keys reach it only through VimmaHost (`action`) in `index`
// mode; the logic is core pdfoutline.ts. Titles are text only (docs/security/ section 20,
// V8; section 6, C1), and at most RENDER_CAP rows are in the DOM.

import { RENDER_CAP, renderStart } from "../core/bookmarks.mjs";
import { outlineHint } from "../core/key-hints.mjs";
import {
  OUTLINE_TRUNCATED_TEXT,
  openOutline,
  outlineKey,
  outlineRows,
  selectOutlinePage,
  setOutlineQuery,
} from "../core/pdfoutline.mjs";
import {
  buildPanelBox,
  emptyRow,
  giveFocusBack,
  panelElement,
  rememberFocus,
  rowsShown,
} from "./side-panel.mjs";

import type { OutlineEffect, OutlineRow, OutlineState, PdfOutline } from "../core/pdfoutline.mjs";
import type { Opener } from "./side-panel.mjs";
import type { Keymap } from "../core/keymap.mjs";

export const OUTLINE_ID = "vimma-outline";
export const OUTLINE_FILTER_ID = "vimma-outline-filter";
const HTML_NS = "http://www.w3.org/1999/xhtml";

export interface OutlinePanelHost {
  /** the keymap in force, which the footer names keys from (docs/specs/unbind-all.md 11) */
  keymap: () => Keymap;
  /** a follow, for the host */
  effect: (browser: MozBrowser, effect: OutlineEffect) => void;
  /** the tab left the document the outline was read from */
  left: (browser: MozBrowser) => void;
  /** the user hid an outline shown beside the document */
  hidden?: (browser: MozBrowser) => void;
}

export class OutlinePanel {
  declare win: BrowserWindow;
  declare host: OutlinePanelHost;
  declare box: HTMLElement | null;
  declare list: HTMLElement | null;
  declare filter: HTMLInputElement | null;
  declare state: OutlineState | null;
  /** the <browser> whose document the outline is */
  declare browser: MozBrowser | null;
  declare opener: Opener | null;
  declare start: number;
  declare listening: boolean;
  /** The keys are the panel's (`index` mode); false while it is only shown (decision 19). */
  declare focused: boolean;
  /** Shown beside the document when it opened: following an entry leaves it shown. */
  declare beside: boolean;
  declare onTabSelect: () => void;
  declare progress: {
    onLocationChange: (
      browser: MozBrowser,
      _p: unknown,
      _r: unknown,
      _l: unknown,
      flags: number,
    ) => void;
  };

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: OutlinePanelHost) {
    this.win = win;
    this.host = host;
    this.box = null;
    this.list = null;
    this.filter = null;
    this.state = null;
    this.browser = null;
    this.opener = null;
    this.start = 0;
    this.listening = false;
    this.focused = false;
    this.beside = false;
    // The outline belongs to one document: it closes when its tab stops being the selected one.
    this.onTabSelect = () => {
      const selected = this.win.gBrowser?.selectedBrowser;
      if (selected !== this.browser) this.close();
    };
    // And when its tab loads another document (V11); a jump inside the PDF stays.
    this.progress = {
      /** Tabbrowser's tabs progress listener (Tabbrowser.sys.mjs, TabProgressListener). */
      onLocationChange: (
        browser: MozBrowser,
        _p: unknown,
        _r: unknown,
        _l: unknown,
        flags: number,
      ) => {
        if (browser !== this.browser) return;
        if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) return;
        this.host.left(browser);
        this.close();
      },
    };
  }

  get isOpen() {
    return !!this.state;
  }

  /** Open with the keys: `index` mode (decision 19: it may be shown without them). */
  get isActive() {
    return !!this.state && this.focused;
  }

  /** Typing goes to the filter, not the keymap, while it has focus. */
  get filterFocused() {
    return !!this.filter && this.win.document.activeElement === this.filter;
  }

  /**
   * Shows `outline` for `browser`'s document, with the entry for `page` selected. With `focus`
   * false it is only shown beside the document (decision 19): the keys stay the document's.
   */
  open(browser: MozBrowser, outline: PdfOutline, page: number, focus = true) {
    const box = this.box ?? this.build();
    if (this.state && this.browser === browser && !this.focused && focus) {
      // Shown beside the document already: Tab gives it the keys, as it was.
      this.focus();
      return;
    }
    if (!this.state) this.beside = !focus;
    this.browser = browser;
    this.state = openOutline(outline, page);
    this.start = 0;
    this.endFilter();
    this.render();
    box.hidden = false;
    const gBrowser = this.win.gBrowser;
    if (!this.listening) {
      gBrowser?.tabContainer.addEventListener("TabSelect", this.onTabSelect);
      gBrowser?.addTabsProgressListener(this.progress);
      this.listening = true;
    }
    if (focus) this.focus();
  }

  /** Gives it the keys: `index` mode, focus in the tree. */
  focus() {
    if (!this.state) return;
    if (!this.focused) this.opener = rememberFocus(this.win);
    this.focused = true;
    // The tree, which carries aria-activedescendant (m7-a11y).
    (this.list as HTMLElement).focus();
  }

  /**
   * The document's page, for an outline shown beside it: its entry is selected as it changes.
   */
  followPage(page: number) {
    if (!this.state || this.focused) return;
    const next = selectOutlinePage(this.state, page);
    if (next === this.state) return;
    this.state = next;
    this.render();
  }

  /** Gives the keys back to the document; the outline stays shown. */
  release() {
    if (!this.state || !this.focused) return;
    this.focused = false;
    this.endFilter();
    giveFocusBack(this.win, this.box as HTMLElement, this.opener);
    this.opener = null;
  }

  /** The user closes it (Tab, Esc, q): the host keeps it hidden for the document. */
  hide() {
    const browser = this.browser;
    this.close();
    if (browser) this.host.hidden?.(browser);
  }

  /** Closes it; focus goes back where it was (the page). */
  close() {
    if (!this.state) return;
    const focused = this.focused;
    this.state = null;
    this.browser = null;
    this.focused = false;
    this.beside = false;
    if (this.listening) {
      const gBrowser = this.win.gBrowser;
      gBrowser?.tabContainer.removeEventListener("TabSelect", this.onTabSelect);
      gBrowser?.removeTabsProgressListener(this.progress);
      this.listening = false;
    }
    const box = this.box as HTMLElement;
    // Focus first, then hide (side-panel.mts giveFocusBack).
    if (focused) giveFocusBack(this.win, box, this.opener);
    this.opener = null;
    this.endFilter();
    box.hidden = true;
  }

  /**
   * One `[modal.index]` action.
   */
  action(action: { id: string }) {
    if (!this.state) return;
    // Set with the state (open) and cleared with it (close).
    const browser = this.browser as MozBrowser;
    const { state, effect } = outlineKey(this.state, { id: action.id, page: rowsShown(this.list) });
    if (state !== this.state) {
      const leftFilter = this.state.query !== null && state.query === null;
      this.state = state;
      if (leftFilter) this.endFilter();
      this.render();
    }
    if (!effect) return;
    if (effect.type === "filter") this.startFilter();
    else {
      // Following an entry of an outline shown beside the document leaves it shown; closing
      // hides it for the document (decision 19).
      if (effect.type === "follow" && this.beside) this.release();
      else this.hide();
      if (effect.type === "follow") this.host.effect(browser, effect);
    }
  }

  private startFilter() {
    const filter = this.filter as HTMLInputElement;
    filter.hidden = false;
    filter.value = this.state?.query ?? "";
    filter.focus();
  }

  private endFilter() {
    const filter = this.filter;
    if (!filter) return;
    const focused = this.filterFocused;
    filter.hidden = true;
    filter.value = "";
    if (focused) this.list?.focus();
  }

  private onFilterInput() {
    if (!this.state) return;
    this.state = setOutlineQuery(this.state, (this.filter as HTMLInputElement).value);
    this.start = 0;
    this.render();
  }

  /**
   * The filter's own keys, which reach the input rather than the keymap: Enter goes to the
   * match, the arrow keys move, Tab closes the outline. Esc, ctrl+n and ctrl+p come through the
   * host as `index` actions.
   */
  private onFilterKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const ids: Record<string, string> = {
      Enter: "index.follow",
      ArrowDown: "index.down",
      ArrowUp: "index.up",
    };
    const id = ids[e.key];
    if (!id && e.key !== "Tab") return;
    e.preventDefault();
    e.stopPropagation();
    if (id) this.action({ id });
    else this.hide();
  }

  /** Close and remove the box (VimmaHost.uninit). */
  destroy() {
    this.close();
    this.box?.remove();
    this.box = this.list = this.filter = null;
  }

  private render() {
    const doc = this.win.document;
    const list = this.list as HTMLElement;
    const state = this.state;
    if (!state) return;
    const footer = this.box?.querySelector(".vimma-panel-hint");
    const hint = outlineHint(this.host.keymap());
    if (footer && footer.textContent !== hint) footer.textContent = hint;
    const rows = outlineRows(state);
    const filtering = state.query !== null;
    const selected = Math.max(
      0,
      rows.findIndex((r) => r.selected),
    );
    const start = renderStart(rows.length, selected, this.start);
    this.start = start;
    const end = Math.min(rows.length, start + RENDER_CAP);
    const items: HTMLElement[] = [];
    const more = (text: string) => {
      const li = panelElement(doc, "li", "vimma-outline-more", text);
      li.setAttribute("role", "none");
      return li;
    };
    list.removeAttribute("aria-describedby");
    if (start > 0) items.push(more(`… ${start} more`));
    for (let i = start; i < end; i++) {
      items.push(this.row(rows[i] as OutlineRow, i, filtering));
    }
    if (end < rows.length) items.push(more(`… ${rows.length - end} more`));
    if (!rows.length) {
      items.push(emptyRow(doc, list, `${OUTLINE_ID}-empty`, filtering ? "no match" : "no outline"));
    }
    if (state.outline.truncated && !filtering) items.push(more(OUTLINE_TRUNCATED_TEXT));
    list.replaceChildren(...items);
    const current = doc.getElementById(`${OUTLINE_ID}-${selected}`);
    if (current && rows.length) {
      list.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    } else {
      list.removeAttribute("aria-activedescendant");
    }
  }

  /**
   * One entry's row: its twisty, its title (the filter's matches marked) and its page, or in
   * the filter the titles above it. Text only.
   */
  private row(r: OutlineRow, i: number, filtering: boolean) {
    const doc = this.win.document;
    const row = panelElement(doc, "li", "vimma-panel-row");
    row.id = `${OUTLINE_ID}-${i}`;
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", String(r.depth + 1));
    row.setAttribute("aria-selected", String(r.selected));
    row.dataset.entry = String(r.index);
    row.style.setProperty("--vimma-depth", String(r.depth));
    if (r.parent && !filtering) row.setAttribute("aria-expanded", String(r.open));
    const twisty = panelElement(
      doc,
      "span",
      "vimma-outline-twisty",
      r.parent && !filtering ? (r.open ? "▾" : "▸") : "",
    );
    twisty.setAttribute("aria-hidden", "true"); // aria-expanded says it
    const title = panelElement(doc, "span", "vimma-panel-title");
    let at = 0;
    for (const [s, e] of r.ranges) {
      title.append(r.title.slice(at, s), panelElement(doc, "mark", "", r.title.slice(s, e)));
      at = e;
    }
    title.append(r.title.slice(at) || (r.ranges.length ? "" : "untitled"));
    row.append(twisty, title);
    const page = r.page ? String(r.page) : r.kind === "url" ? "link" : "";
    if (page) row.append(panelElement(doc, "span", "vimma-outline-page", page));
    if (filtering && r.path) row.append(panelElement(doc, "span", "vimma-panel-host", r.path));
    return row;
  }

  private build(): HTMLElement {
    const { box, header, list } = buildPanelBox(this.win, {
      id: OUTLINE_ID,
      label: "Outline",
      hint: outlineHint(this.host.keymap()),
    });
    const doc = this.win.document;
    list.setAttribute("role", "tree");
    list.setAttribute("aria-label", "Outline");
    list.id = `${OUTLINE_ID}-tree`;
    const filter = doc.createElementNS(HTML_NS, "input") as HTMLInputElement;
    filter.id = OUTLINE_FILTER_ID;
    filter.className = "vimma-outline-filter";
    filter.type = "text";
    filter.spellcheck = false;
    filter.autocomplete = "off";
    filter.placeholder = "filter";
    filter.setAttribute("aria-label", "Filter the outline");
    filter.setAttribute("aria-controls", list.id);
    filter.hidden = true;
    filter.addEventListener("input", () => this.onFilterInput());
    filter.addEventListener("keydown", (e) => this.onFilterKey(e));
    header.append(panelElement(doc, "span", "vimma-panel-name", "Outline"), filter);
    this.box = box;
    this.list = list;
    this.filter = filter;
    return box;
  }
}
