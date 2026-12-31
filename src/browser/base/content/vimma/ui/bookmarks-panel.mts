/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The bookmarks panel (spec: docs/specs/bookmarks.md): a box in the side panel's slot, built by
// its helpers (side-panel.mts) and styled by side-panel.css, listing Places' bookmarks as a
// tree. Keys reach it only through VimmaHost (`action`) in `panel` mode; the logic is core
// bookmarks.ts, the Places calls host/bookmark-ops.mts. Text only, at most RENDER_CAP rows.

import {
  RENDER_CAP,
  bookmarkRowMark,
  bookmarksKey,
  bookmarksMarkSummary,
  openBookmarks,
  refreshBookmarks,
  renderStart,
  setBookmarksQuery,
} from "../core/bookmarks.mjs";
import {
  PanelNumbers,
  addressBarFocused,
  closeOnPageClick,
  buildPanelBox,
  emptyRow,
  giveFocusBack,
  panelElement,
  rememberFocus,
  rowsShown,
  setPanelHint,
} from "./side-panel.mjs";
import { rowNumber } from "../core/sidepanel.mjs";
import { bookmarksPanelHint, shownKey } from "../core/key-hints.mjs";

import type {
  BookmarkletsSetting,
  BookmarksEffect,
  BookmarksState,
  Folder,
  Row,
} from "../core/bookmarks.mjs";
import type { Opener } from "./side-panel.mjs";
import type { Keymap } from "../core/keymap.mjs";

export const BOOKMARKS_ID = "vimma-bookmarks";
export const FILTER_ID = "vimma-bookmarks-filter";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** Places events in one burst (an import, Sync) re-read the tree once, after this delay. */
const RELOAD_DELAY_MS = 30;

export interface BookmarksPanelHost {
  /** the keymap in force, which the footer and the empty text name keys from (unbind-all 11) */
  keymap: () => Keymap;
  /** the tree from Places */
  load: () => Promise<Folder>;
  /** Places changes; returns the unsubscribe */
  observe: (fn: () => void) => () => void;
  /** an open, run, add, rename, move, delete, yank or refusal for the host to carry out */
  effect: (effect: BookmarksEffect) => void;
  /**
   * who may run bookmarklets (docs/specs/bookmarklets.md B1), read at each key so a config
   * reload applies at once
   */
  bookmarklets: () => BookmarkletsSetting;
  /**
   * a click into the page closed it, after the page took focus: the mode shown is read again
   * (#2459)
   */
  clicked?: () => void;
}

/**
 * An empty workspace folder or Bookmarks Toolbar (docs/specs/bookmarks.md, decisions 2 and
 * 11): what the panel shows, how to add to it, and how to see the bookmarks it leaves out. Not
 * a row: the tree describes itself with it, as with "no bookmarks".
 */
function emptyState(doc: Document, list: HTMLElement, tree: Folder, addKey: string | undefined) {
  const li = emptyRow(
    doc,
    list,
    `${BOOKMARKS_ID}-empty`,
    "",
    "vimma-panel-empty vimma-bookmarks-empty",
  );
  const el = (tag: string, text: string) => panelElement(doc, tag, "", text);
  // The key in force; with none, the line is left out (docs/specs/unbind-all.md behaviour 11).
  const add = el("p", "Press ");
  add.append(el("kbd", addKey ?? ""), " to add the current page here.");
  if (tree.root === "workspace") {
    const others = el("p", "Bookmarks outside workspace folders show with ");
    others.append(
      el("code", 'root = "toolbar"'),
      " or ",
      el("code", 'root = "all"'),
      " under ",
      el("code", "[bookmarks]"),
      " in config.toml.",
    );
    li.append(
      panelElement(doc, "p", "vimma-bookmarks-empty-title", `No bookmarks in ${tree.title} yet`),
      el("p", `This panel shows workspace ${tree.title}'s folder in the Bookmarks Toolbar.`),
      ...(addKey ? [add] : []),
      others,
    );
    return li;
  }
  const all = el("p", "To list every bookmark, set ");
  all.append(el("code", 'root = "all"'), " under ", el("code", "[bookmarks]"), " in config.toml.");
  li.append(
    panelElement(doc, "p", "vimma-bookmarks-empty-title", "The Bookmarks Toolbar is empty"),
    el("p", "This panel shows the Bookmarks Toolbar."),
    ...(addKey ? [add] : []),
    all,
  );
  return li;
}

/**
 * What a row shows under its title: a bookmark's site (its folder path in the filter's flat
 * list), nothing for a folder.
 */
function subtitle(row: Row, filtering: boolean) {
  if (row.kind === "folder") return "";
  if (filtering) return row.path;
  try {
    const url = new URL(row.url);
    return url.host || url.protocol;
  } catch {
    return row.url;
  }
}

export class BookmarksPanel {
  declare win: BrowserWindow;
  declare host: BookmarksPanelHost;
  declare box: HTMLElement | null;
  declare list: HTMLElement | null;
  declare filter: HTMLInputElement | null;
  /** the header's title */
  declare name: HTMLElement | null;
  /** the head's `3 marked`, a status so a change is announced (bookmark-folder-open, 7) */
  declare count: HTMLElement | null;
  /** null until the tree has loaded */
  declare state: BookmarksState | null;
  declare opened: boolean;
  /** Kept from one opening to the next, for this window's session. */
  declare expanded: readonly string[];
  declare lastGuid: string | null;
  /** The first rendered row and the rows it was rendered from. */
  declare start: number;
  declare rendered: readonly Row[] | null;
  /** The marks and range the rendered rows show. */
  declare renderedMarks: string;
  /** Whether the rendered rows carry numbers (`[panel] numbers`). */
  declare numbered: boolean;
  declare unobserve: (() => void) | null;
  declare reloadTimer: number | null;
  declare generation: number;
  /** the window's workspace, as the host last said it */
  declare workspace: string | null;
  /** The next load starts afresh: a workspace switch (other folders, other rows). */
  declare fresh: boolean;
  /** focus before open, for close */
  declare opener: Opener | null;
  declare onSwitchDone: () => void;
  declare onFocusIn: () => void;
  /** stops closePageClicks' listeners, while open */
  declare unwatchClicks: (() => void) | null;

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: BookmarksPanelHost) {
    this.win = win;
    this.host = host;
    this.box = null;
    this.list = null;
    this.filter = null;
    this.name = null;
    this.count = null;
    this.state = null;
    this.opened = false;
    this.expanded = [];
    this.lastGuid = null;
    this.start = 0;
    this.rendered = null;
    this.renderedMarks = "";
    this.numbered = false;
    this.unobserve = null;
    this.reloadTimer = null;
    this.generation = 0;
    this.workspace = null;
    this.fresh = false;
    this.opener = null;
    this.unwatchClicks = null;
    this.onSwitchDone = () => {
      const el = this.win.document.activeElement;
      if (this.isOpen && el?.localName === "browser") this.list?.focus();
    };
    // As the side panel (side-panel.mts addressBarFocused).
    this.onFocusIn = () => {
      if (this.isOpen && addressBarFocused(this.win)) this.close();
    };
  }

  get isOpen() {
    return this.opened;
  }

  /** Whether the Places observer is in place (only while open). */
  get observing() {
    return !!this.unobserve;
  }

  /** Typing goes to the filter, not the keymap, while it has focus. */
  get filterFocused() {
    return !!this.filter && this.win.document.activeElement === this.filter;
  }

  /** The current tree, once loaded. */
  get tree() {
    return this.state?.tree ?? null;
  }

  open() {
    if (this.opened) return;
    const box = this.box ?? this.build();
    this.opener = rememberFocus(this.win);
    this.opened = true;
    this.state = null;
    this.rendered = null;
    this.render();
    box.hidden = false;
    this.unobserve = this.host.observe(() => this.scheduleReload());
    this.win.addEventListener("TabSwitchDone", this.onSwitchDone);
    this.win.addEventListener("focusin", this.onFocusIn);
    this.unwatchClicks = closeOnPageClick(this.win, () => {
      this.close();
      this.host.clicked?.();
    });
    // The tree, which carries aria-activedescendant (m7-a11y).
    (this.list as HTMLElement).focus();
    this.reload();
  }

  toggle() {
    if (this.opened) this.close();
    else this.open();
  }

  /** Closes it; focus goes to the page when it was in the panel. */
  close() {
    if (!this.opened) return;
    this.opened = false;
    this.generation++;
    if (this.state) {
      this.expanded = this.state.expanded;
      this.lastGuid = this.state.rows[this.state.selected]?.guid ?? null;
    }
    this.state = null;
    this.unobserve?.();
    this.unobserve = null;
    if (this.reloadTimer !== null) this.win.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    this.win.removeEventListener("TabSwitchDone", this.onSwitchDone);
    this.win.removeEventListener("focusin", this.onFocusIn);
    this.unwatchClicks?.();
    this.unwatchClicks = null;
    const box = this.box as HTMLElement;
    // Focus first, then hide (side-panel.mts giveFocusBack).
    giveFocusBack(this.win, box, this.opener);
    this.opener = null;
    (this.filter as HTMLInputElement).hidden = true;
    box.hidden = true;
  }

  /** Focus back on the list (after a prompt, Enter in the filter). */
  focus() {
    if (this.opened) this.list?.focus();
  }

  /**
   * Drops the marks and an open range, the panel kept open: `t` spent them on a set
   * (docs/specs/bookmark-folder-open.md behaviour 8).
   */
  clearMarks() {
    if (!this.state || (!this.state.marked.length && this.state.anchor === null)) return;
    this.state = Object.freeze({ ...this.state, marked: Object.freeze([]), anchor: null });
    this.rendered = null;
    this.render();
  }

  /**
   * One `[modal.panel]` action: `panel.*` and `bookmarks.*`, with its count.
   */
  action(action: { id: string; arg?: number; count?: number }) {
    // Still loading: only Esc means something.
    if (!this.state) {
      if (action.id === "panel.close") this.close();
      return;
    }
    const page = rowsShown(this.list);
    const { state, effect } = bookmarksKey(
      this.state,
      { ...action, page },
      { bookmarklets: this.host.bookmarklets() },
    );
    if (state !== this.state) {
      this.state = state;
      if (!state.query) this.endFilter();
      this.render();
    }
    if (!effect) return;
    if (effect.type === "close") this.close();
    else if (effect.type === "filter") this.startFilter();
    else this.host.effect(effect);
  }

  /** Re-reads Places soon, once for a burst of changes. */
  scheduleReload() {
    if (!this.opened || this.reloadTimer !== null) return;
    this.reloadTimer = this.win.setTimeout(() => {
      this.reloadTimer = null;
      this.reload();
    }, RELOAD_DELAY_MS);
  }

  /**
   * The window's workspace (an id and name, or null): a change re-reads the panel afresh, as
   * it shows that workspace's folder (docs/specs/bookmarks.md, decision 11).
   */
  setWorkspace(key: string | null) {
    if (key === this.workspace) return;
    const switched = this.workspace?.split("\n")[0] !== key?.split("\n")[0];
    this.workspace = key;
    if (!this.opened) return;
    if (switched) this.fresh = true;
    this.scheduleReload();
  }

  private reload() {
    const generation = ++this.generation;
    this.host
      .load()
      .then((tree) => {
        if (!this.opened || generation !== this.generation) return;
        const fresh = this.fresh;
        this.fresh = false;
        this.state =
          this.state && !fresh
            ? refreshBookmarks(this.state, tree)
            : openBookmarks(tree, {
                expanded: fresh ? [] : this.expanded,
                selectedGuid: fresh ? null : this.lastGuid,
              });
        if (fresh) this.endFilter();
        this.render();
      })
      .catch((e) => console.error("vimma: bookmarks could not be read", e));
  }

  private startFilter() {
    const filter = this.filter as HTMLInputElement;
    filter.hidden = false;
    filter.value = this.state?.query ?? "";
    filter.focus();
  }

  private endFilter() {
    const filter = this.filter as HTMLInputElement;
    const focused = this.filterFocused;
    filter.hidden = true;
    filter.value = "";
    if (focused) this.list?.focus();
  }

  private onFilterInput() {
    if (!this.state) return;
    this.state = setBookmarksQuery(this.state, (this.filter as HTMLInputElement).value);
    this.render();
  }

  /**
   * Enter keeps the filter and gives the keys back to the list. Esc comes through the host as
   * panel.close, which clears it.
   */
  private onFilterKey(e: KeyboardEvent) {
    if (e.key !== "Enter" || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (!this.state?.query) this.endFilter();
    else this.list?.focus();
  }

  /** Close and remove the box (VimmaHost.uninit). */
  destroy() {
    this.close();
    this.box?.remove();
    this.box = this.list = this.filter = this.name = this.count = null;
  }

  private render() {
    const doc = this.win.document;
    const list = this.list as HTMLElement;
    const state = this.state;
    if (!state) {
      list.replaceChildren(emptyRow(doc, list, `${BOOKMARKS_ID}-empty`, "loading…"));
      list.setAttribute("aria-busy", "true");
      list.removeAttribute("aria-activedescendant");
      return;
    }
    list.removeAttribute("aria-busy");
    // The footer names the keys in force (docs/specs/unbind-all.md behaviour 11).
    const footer = this.box?.querySelector(".vimma-panel-hint");
    if (footer) setPanelHint(footer, bookmarksPanelHint(this.host.keymap()));
    const { rows, selected } = state;
    const filtering = !!state.query.trim();
    const toolbar = state.tree.root === "toolbar" || state.tree.root === "workspace";
    const name =
      state.tree.root === "workspace"
        ? state.tree.title
        : state.tree.root === "toolbar"
          ? "Bookmarks Toolbar"
          : "Bookmarks";
    if (this.name && this.name.textContent !== name) this.name.textContent = name;
    // docs/specs/bookmark-folder-open.md behaviours 6 and 7: the head counts the marked
    // bookmarks; a row's mark shows as ● and is its checked state, as in the side panel.
    const summary = bookmarksMarkSummary(state);
    if (this.count && this.count.textContent !== summary) this.count.textContent = summary;
    const start = renderStart(rows.length, selected, this.start);
    // The tree has no stable numbers: distances only, with "relative" or "hybrid"
    // (docs/specs/side-panel-counts.md decision 7).
    const numbered = PanelNumbers.mode !== "absolute";
    // Marks and an open range draw on the rows, so they are part of what was rendered.
    const marks = `${state.marked.join("\n")}\t${state.anchor ?? ""}\t${state.anchor === null ? "" : selected}`;
    if (
      rows === this.rendered &&
      start === this.start &&
      numbered === this.numbered &&
      marks === this.renderedMarks
    ) {
      // Only the highlight moved, within the rendered window.
      for (const li of list.querySelectorAll("[role=treeitem][aria-selected=true]")) {
        li.setAttribute("aria-selected", "false");
      }
    } else {
      this.start = start;
      this.rendered = rows;
      this.numbered = numbered;
      this.renderedMarks = marks;
      // Checked only while something is marked or a range is open, so a plain tree reads as
      // before (m4-side-panel-multiselect decision 14).
      const checkable = state.marked.length > 0 || state.anchor !== null;
      const end = Math.min(rows.length, start + RENDER_CAP);
      const items = [];
      /** A "… n more" line: not a row of the tree. */
      const more = (text: string) => {
        const li = panelElement(doc, "li", "vimma-bookmarks-more", text);
        li.setAttribute("role", "none");
        return li;
      };
      list.removeAttribute("aria-describedby");
      if (start > 0) items.push(more(`… ${start} more`));
      for (let i = start; i < end; i++) {
        const r = rows[i] as Row;
        const row = panelElement(doc, "li", "vimma-panel-row");
        row.id = `${BOOKMARKS_ID}-${i}`;
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", String(r.depth + 1));
        row.setAttribute("aria-selected", "false");
        row.dataset.guid = r.guid;
        row.style.setProperty("--vimma-depth", String(r.depth));
        if (r.kind === "folder") {
          row.classList.add("vimma-bookmarks-folder");
          row.setAttribute("aria-expanded", String(r.open));
        }
        const mark = bookmarkRowMark(state, i);
        if (checkable) {
          row.setAttribute("aria-checked", String(mark === "marked" || mark === "held"));
        }
        if (mark === "marked") row.classList.add("vimma-panel-marked");
        if (mark === "held") row.classList.add("vimma-bookmarks-held");
        if (mark === "range") row.classList.add("vimma-panel-in-range");
        const gutter = panelElement(
          doc,
          "span",
          "vimma-panel-mark",
          mark === "range" ? "│" : mark ? "●" : "",
        );
        gutter.setAttribute("aria-hidden", "true"); // aria-checked says it
        row.append(gutter);
        const twisty = panelElement(
          doc,
          "span",
          "vimma-bookmarks-twisty",
          r.kind === "folder" ? (r.open ? "▾" : "▸") : "",
        );
        twisty.setAttribute("aria-hidden", "true"); // aria-expanded says it
        if (numbered) {
          row.classList.add("vimma-bookmarks-numbered");
          const number = panelElement(doc, "span", "vimma-panel-number");
          number.setAttribute("aria-hidden", "true"); // a distance, for 4j: nothing to read
          row.append(number);
        }
        row.append(twisty, panelElement(doc, "span", "vimma-panel-title", r.title));
        const sub = subtitle(r, filtering);
        if (sub) row.append(panelElement(doc, "span", "vimma-panel-host", sub));
        items.push(row);
      }
      if (end < rows.length) items.push(more(`… ${rows.length - end} more`));
      if (!rows.length && toolbar && !filtering) {
        const add = this.host.keymap().keysIn("bookmarks_add", "panel")[0];
        const addKey = add === undefined ? undefined : shownKey(add);
        items.push(emptyState(doc, list, state.tree, addKey));
      } else if (!rows.length) {
        const text = filtering ? "no match" : "no bookmarks";
        items.push(emptyRow(doc, list, `${BOOKMARKS_ID}-empty`, text));
      }
      list.replaceChildren(...items);
    }
    if (numbered) {
      for (const li of list.querySelectorAll("[role=treeitem]")) {
        const i = Number((li as HTMLElement).id.slice(BOOKMARKS_ID.length + 1));
        const number = li.querySelector(".vimma-panel-number");
        if (number) number.textContent = String(rowNumber("relative", i, selected));
      }
    }
    const current = doc.getElementById(`${BOOKMARKS_ID}-${selected}`);
    if (current && rows.length) {
      current.setAttribute("aria-selected", "true");
      list.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    } else {
      list.removeAttribute("aria-activedescendant");
    }
  }

  private build(): HTMLElement {
    const { box, header, list } = buildPanelBox(this.win, {
      id: BOOKMARKS_ID,
      label: "Bookmarks",
      hint: bookmarksPanelHint(this.host.keymap()),
    });
    const doc = this.win.document;
    // Folders open and close: a tree of treeitems with levels, not a flat listbox (m7-a11y).
    list.setAttribute("role", "tree");
    list.setAttribute("aria-label", "Bookmarks");
    list.id = `${BOOKMARKS_ID}-tree`;
    const filter = doc.createElementNS(HTML_NS, "input") as HTMLInputElement;
    filter.id = FILTER_ID;
    filter.className = "vimma-bookmarks-filter";
    filter.type = "text";
    filter.spellcheck = false;
    filter.autocomplete = "off";
    filter.placeholder = "filter";
    filter.setAttribute("aria-label", "Filter bookmarks");
    filter.setAttribute("aria-controls", list.id);
    filter.hidden = true;
    filter.addEventListener("input", () => this.onFilterInput());
    filter.addEventListener("keydown", (e) => this.onFilterKey(e));
    const name = panelElement(doc, "span", "vimma-panel-name", "Bookmarks");
    header.append(name, filter);
    const count = panelElement(doc, "div", "vimma-panel-count");
    count.setAttribute("role", "status");
    header.after(count);
    this.count = count;
    this.name = name;
    this.box = box;
    this.list = list;
    this.filter = filter;
    return box;
  }
}
