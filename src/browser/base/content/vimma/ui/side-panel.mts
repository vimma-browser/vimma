/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The side panel (spec: docs/specs/m3-workspaces.md, "Side panel" and sub-spec 6): our own box,
// the first child of #browser, not a SidebarController panel (decision 4). It lists the current
// workspace's tabs; keys reach it only through VimmaHost (`action`) in `panel` mode. The logic
// is core sidepanel.ts, this only renders it.

import { focusOpener } from "./toolbar.mjs";
import { WORKSPACE_COLOR_TOKENS } from "../core/statusbar.mjs";
import {
  gutterOf,
  inRange,
  markSummary,
  openPanel,
  panelKey,
  refreshPanel,
  rowNumber,
  rowSplitName,
} from "../core/sidepanel.mjs";
import { splitLabel } from "../core/splits.mjs";
import { PRIVATE_COLOR_TOKEN, PRIVATE_GLYPH } from "../core/privatews.mjs";
import { temporaryMarker } from "../core/tempcontainers.mjs";
import { sidePanelHint, workspaceNeighbours } from "../core/key-hints.mjs";

import type {
  PanelNumbers as Numbers,
  PanelOptions,
  PanelState,
  PanelTabInfo,
} from "../core/sidepanel.mjs";
import type { Workspaces } from "../core/workspaces.mjs";
import type { Keymap } from "../core/keymap.mjs";

export const PANEL_ID = "vimma-panel";
const STYLESHEET = "chrome://browser/skin/vimma/side-panel.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** windows our stylesheet is loaded into (once: a second load throws) */
const styled: WeakSet<BrowserWindow> = new WeakSet();
/** Tab events that change a row: re-render while open. */
const TAB_EVENTS = [
  "TabOpen",
  "TabClose",
  "TabSelect",
  "TabAttrModified",
  "TabMove",
  // A tab put to sleep, and one woken: its row is muted while it has no loaded page
  // (docs/specs/tab-sleep.md, behaviour 14).
  "TabBrowserDiscarded",
  "TabBrowserInserted",
  "SSTabRestored",
];

/**
 * `[panel] numbers` from config.toml (docs/specs/side-panel-counts.md decision 6), for the side
 * panel and the bookmarks panel of every window; ConfigHost sets it. A panel reads it when it
 * renders, so a change shows from the next key or the next time it opens.
 */
export const PanelNumbers: { mode: Numbers; set(mode: Numbers): void } = {
  mode: "absolute",
  set(mode: Numbers) {
    this.mode = mode;
  },
};

/**
 * How many rows a panel's list shows, for ctrl+d / ctrl+u (half of it): its height over its
 * first row's, at least 1.
 */
export function rowsShown(list: HTMLElement | null) {
  const row = list?.querySelector("[role=option], [role=treeitem]");
  const height = row?.getBoundingClientRect().height ?? 0;
  if (!list || !height) return 1;
  return Math.max(1, Math.floor(list.clientHeight / height));
}

interface SidePanelHost {
  /**
   * a click into the page closed it, after the page took focus: the mode shown is read again
   * (#2459)
   */
  clicked?: () => void;
  /** the window's workspaces, tabs in window order */
  model: () => Workspaces | null;
  /** the keymap in force, which the header and the footer name keys from (unbind-all 11) */
  keymap: () => Keymap;
  info: (tabId: string) => PanelTabInfo | undefined;
  /** the active workspace's colour name */
  color: () => string | undefined;
  /** the private workspace's head and neighbours (docs/specs/private-workspace.md decision 6) */
  where?: () => PanelOptions | undefined;
  /** a row was picked; the panel closes right after */
  select: (tabId: string) => void;
  /** a refusal for the notice */
  say: (text: string) => void;
  /** `x`: close that tab; the panel stays open */
  closeTab: (tabId: string) => void;
  /**
   * `z`: put those tabs to sleep, each said by its row number (docs/specs/tab-sleep.md
   * Behaviour 12); the panel stays open, and the discard's TabBrowserDiscarded redraws the rows
   * muted
   */
  sleep: (tabs: { id: string; number: number }[]) => void;
  /** `m`: ask which workspace gets that tab; the panel has closed already */
  move?: (tabId: string) => void;
  /**
   * `Enter` with marks: show those tabs as the workspace's panes
   * (docs/specs/m4-side-panel-multiselect.md), or with `alone` keep them as a hidden view and show
   * that tab by itself (side-panel-unsplit decision 25); a refusal's text, or null once done (the
   * panel then closes)
   */
  together: (tabIds: string[], focus: string, alone?: string) => string | null;
  /**
   * the active workspace's split, its tabs (row ids), focused pane's tab and whether it is a
   * hidden view; null without one (docs/specs/side-panel-unsplit.md); with several splits also
   * each split and the shown one's number (docs/specs/multiple-splits.md)
   */
  split?: () => {
    panes: string[];
    focus: string | null;
    hidden?: boolean;
    splits?: { number: number; tabs: string[] }[];
    shown?: number | null;
  } | null;
  /**
   * `Enter` down to one mark or none: end the split and show that tab alone
   * (side-panel-unsplit); the panel then closes
   */
  alone?: (tabId: string) => void;
}

export class SidePanel {
  declare win: BrowserWindow;
  declare host: SidePanelHost;
  declare box: HTMLElement | null;
  declare list: HTMLElement | null;
  /** the marks' count, a status (m4-side-panel-multiselect) */
  declare count: HTMLElement | null;
  declare state: PanelState | null;
  /** focus before open, for close */
  declare opener: Opener | null;
  declare onTabEvent: () => void;
  declare onSwitchDone: () => void;
  declare onFocusIn: () => void;
  /** stops closePageClicks' listeners, while open */
  declare unwatchClicks: (() => void) | null;

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: SidePanelHost) {
    this.win = win;
    this.host = host;
    this.box = null;
    this.list = null;
    this.count = null;
    this.state = null;
    this.opener = null;
    this.unwatchClicks = null;
    this.onTabEvent = () => this.refresh();
    // Firefox moves focus to the page at the end of every tab switch (Tabbrowser.sys.mjs
    // _adjustFocusBeforeTabSwitch blurs chrome, AsyncTabSwitcher then focuses the browser), so a
    // switch made from the panel (ctrl+b ), prefix+c) would leave it without focus.
    this.onSwitchDone = () => {
      const el = this.win.document.activeElement;
      if (this.isOpen && el?.localName === "browser") this.list?.focus();
    };
    this.onFocusIn = () => {
      if (this.isOpen && addressBarFocused(this.win)) this.close();
    };
  }

  get isOpen() {
    return !!this.state;
  }

  /** @returns whether it opened (a window without workspaces has nothing to list) */
  open(): boolean {
    if (this.isOpen) return true;
    const model = this.host.model();
    if (!model) return false;
    const box = this.box ?? this.build();
    this.opener = rememberFocus(this.win);
    this.state = openPanel(model, this.host.info, this.#options());
    this.render();
    box.hidden = false;
    const tabs = this.#tabContainer();
    for (const type of TAB_EVENTS) tabs?.addEventListener(type, this.onTabEvent);
    this.win.addEventListener("TabSwitchDone", this.onSwitchDone);
    this.win.addEventListener("focusin", this.onFocusIn);
    this.unwatchClicks = closeOnPageClick(this.win, () => {
      this.close();
      this.host.clicked?.();
    });
    // The list, which carries aria-activedescendant (m7-a11y).
    (this.list as HTMLElement).focus();
    return true;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  /**
   * Closes it; focus goes to the selected page when it was in the panel, or nowhere (a tab
   * switch just blurred the panel: Tabbrowser's _adjustFocusBeforeTabSwitch).
   */
  close() {
    if (!this.isOpen) return;
    this.state = null;
    const tabs = this.#tabContainer();
    for (const type of TAB_EVENTS) tabs?.removeEventListener(type, this.onTabEvent);
    this.win.removeEventListener("TabSwitchDone", this.onSwitchDone);
    this.win.removeEventListener("focusin", this.onFocusIn);
    this.unwatchClicks?.();
    this.unwatchClicks = null;
    const box = this.box as HTMLElement;
    // Focus first, then hide: hiding the focused list would drop focus to the body.
    giveFocusBack(this.win, box, this.opener);
    this.opener = null;
    box.hidden = true;
  }

  /**
   * One `[modal.panel]` action (panel.down, panel.up, panel.first, panel.last, panel.half_down,
   * panel.half_up, panel.open, panel.select, panel.close, panel.close_tab,
   * panel.close_active_tab, panel.mark, panel.visual, panel.move, panel.sleep), with its count.
   */
  action(action: { id: string; arg?: number; count?: number; shown?: string | null }) {
    if (!this.state) return;
    const page = rowsShown(this.list);
    const { state, effect } = panelKey(this.state, { ...action, page });
    if (state !== this.state) {
      this.state = state;
      this.render();
    }
    if (effect?.type === "close") this.close();
    if (effect?.type === "refuse") this.host.say(effect.text);
    // The highlight is on the next row already: the TabClose refresh keeps it there.
    if (effect?.type === "closeTab") this.host.closeTab(effect.id);
    if (effect?.type === "sleep") this.host.sleep(effect.tabs);
    // Closed first, so the picker that asks where takes focus from the page, not the panel.
    if (effect?.type === "move") {
      this.close();
      this.host.move?.(effect.id);
    }
    // Select first, so closing focuses the new page, not the one being left.
    if (effect?.type === "select") {
      this.host.select(effect.id);
      this.close();
    }
    // Ending the split first, then closing focuses the tab shown alone (side-panel-unsplit).
    if (effect?.type === "alone") {
      this.host.alone?.(effect.id);
      this.close();
    }
    // Refused (past [panes] max): nothing changed, so the panel stays open with its marks.
    if (effect?.type === "together") {
      const refused = this.host.together(effect.ids, effect.focus, effect.alone);
      if (refused) this.host.say(refused);
      else this.close();
    }
  }

  /** The model or a tab changed (ctrl+b ), a new tab, a title): list it again. */
  refresh() {
    if (!this.state) return;
    const model = this.host.model();
    if (!model) {
      this.close();
      return;
    }
    this.state = refreshPanel(this.state, model, this.host.info, this.#options());
    this.render();
  }

  /**
   * What the panel would list now, open or not: the tab line's source, so its numbers, names and
   * tabs are the panel's (docs/specs/tab-line.md decision 7). Null without workspaces.
   */
  snapshot(): PanelState | null {
    const model = this.host.model();
    return model ? openPanel(model, this.host.info, this.#options()) : null;
  }

  /** Close and remove the box (VimmaHost.uninit). */
  destroy() {
    this.close();
    this.box?.remove();
    this.box = this.list = this.count = null;
  }

  #options(): PanelOptions {
    const split = this.host.split?.();
    return {
      color: this.host.color(),
      ...this.host.where?.(),
      ...(split ? { panes: split.panes, paneFocus: split.focus, paneHidden: !!split.hidden } : {}),
      // Several splits (docs/specs/multiple-splits.md behaviour 6): labels, stripes, header.
      ...(split?.splits ? { splits: split.splits, shownSplit: split.shown ?? null } : {}),
    };
  }

  #tabContainer() {
    return (this.win as unknown as { gBrowser?: { tabContainer: EventTarget } }).gBrowser
      ?.tabContainer;
  }

  private render() {
    const state = this.state as PanelState;
    const doc = this.win.document;
    const el = (tag: string, className: string, text = "") => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
      node.className = className;
      node.textContent = text;
      return node;
    };
    const box = this.box as HTMLElement;
    const header = box.querySelector(".vimma-panel-header") as HTMLElement;
    const { workspace: w } = state;
    const tokens = WORKSPACE_COLOR_TOKENS as Record<string, string>;
    // The private workspace: ◆ in the theme's magenta, no number (private-workspace 6).
    const dot = el("span", "vimma-panel-dot", w.private ? PRIVATE_GLYPH : "●");
    dot.setAttribute("aria-hidden", "true"); // the workspace's colour, nothing to read
    const colour = w.private
      ? PRIVATE_COLOR_TOKEN
      : (w.color && tokens[w.color]) || "--vimma-accent";
    dot.style.color = `var(${colour})`;
    const keymap = this.host.keymap();
    const neighbours =
      state.previous === null
        ? ""
        : workspaceNeighbours(keymap, state.previous, state.next as string);
    // The footer names the keys in force (docs/specs/unbind-all.md behaviour 11).
    const footer = box.querySelector(".vimma-panel-hint") as HTMLElement;
    setPanelHint(footer, sidePanelHint(keymap));
    header.replaceChildren(
      dot,
      el("span", "vimma-panel-name", w.private ? w.name : `${w.index}:${w.name}`),
      el("span", "vimma-panel-neighbours", neighbours),
    );

    // m4-side-panel-multiselect decision 14: a persistent status, so a change is announced.
    const summary = markSummary(state);
    const count = this.count as HTMLElement;
    if (count.textContent !== summary) count.textContent = summary;

    const list = this.list as HTMLElement;
    list.setAttribute("aria-label", `Tabs in ${w.name}`);
    // aria-selected stays the highlight (m7-a11y); marks are the options' checked state, given
    // only while there is something marked, a range or a split (side-panel-unsplit), so a plain
    // list reads as before.
    const checkable = state.marked.length > 0 || state.anchor !== null || state.panes.length > 0;
    const marked = new Set(state.marked);
    const numbers = PanelNumbers.mode;
    const numberOf = (r: PanelState["rows"][number], i: number) =>
      numbers === "absolute" ? r.number : rowNumber(numbers, i, state.selected);
    list.replaceChildren(
      ...state.rows.map((r, i) => {
        const row = el("li", "vimma-panel-row");
        row.id = `${PANEL_ID}-${i}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(i === state.selected));
        row.dataset.tabId = r.tabId;
        if (r.active) row.classList.add("vimma-panel-active");
        // Its number and title in the colour, by CSS (docs/specs/tab-colors.md, behaviour 6).
        if (r.color) row.dataset.color = r.color;
        // Muted by CSS with nothing else changed, and described, so the state is not shown by
        // colour alone (tab-sleep, decision 17).
        if (r.asleep) {
          row.setAttribute("asleep", "");
          row.setAttribute("aria-description", "asleep");
        }
        const isMarked = marked.has(r.tabId);
        const ranged = inRange(state, i);
        if (checkable) row.setAttribute("aria-checked", String(isMarked));
        if (isMarked) row.classList.add("vimma-panel-marked");
        if (ranged) row.classList.add("vimma-panel-in-range");
        const glyph = gutterOf(state, i);
        // A pane that leaves the split on Enter (side-panel-unsplit decision 16).
        if (glyph === "○") row.classList.add("vimma-panel-leaving");
        const gutter = el("span", "vimma-panel-mark", glyph);
        gutter.setAttribute("aria-hidden", "true"); // aria-checked says it
        const marks = [r.playing ? "♪" : "", r.foreign ? "foreign" : ""].filter(Boolean);
        row.append(
          gutter,
          el("span", "vimma-panel-number", String(numberOf(r, i))),
          el("span", "vimma-panel-title", r.display),
          el("span", "vimma-panel-host", r.host),
        );
        // A temporary tab's `tmp1` leads the marks, in its own colour (temporary-containers
        // decision 16): a span of its own inside them, so the row's columns stay as they are.
        if (marks.length || r.temporary) {
          const box = el("span", "vimma-panel-marks", marks.join(" "));
          if (r.temporary) {
            const text = temporaryMarker(r.temporary);
            const marker = el("span", "vimma-panel-temporary", text);
            // Read as the tab line reads it, "temporary tmp1", like the split label's name.
            marker.setAttribute("aria-label", `temporary ${text}`);
            box.prepend(marker, marks.length ? " " : "");
          }
          row.append(box);
        }
        // Its split's colour as a stripe and its label as text (docs/specs/multiple-splits.md
        // decision 10); the label's accessible name ends the row's with ", split 2".
        if (r.split !== null) {
          row.dataset.split = String(r.split);
          row.style.setProperty("--vimma-row-split", `var(--vimma-split-${r.split})`);
          const label = el("span", "vimma-panel-split", splitLabel(r.split));
          label.setAttribute("aria-label", rowSplitName(r));
          row.append(label);
        }
        return row;
      }),
    );
    if (!state.rows.length) list.append(emptyRow(doc, list, `${PANEL_ID}-empty`, "no tabs"));
    else list.removeAttribute("aria-describedby");
    const current = list.children[state.selected];
    if (current && state.rows.length) {
      list.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    } else {
      list.removeAttribute("aria-activedescendant");
    }
  }

  private build(): HTMLElement {
    const { box, header, list } = buildPanelBox(this.win, {
      id: PANEL_ID,
      label: "Side panel",
      hint: sidePanelHint(this.host.keymap()),
    });
    const count = panelElement(this.win.document, "div", "vimma-panel-count");
    count.setAttribute("role", "status");
    header.after(count);
    this.box = box;
    this.list = list;
    this.count = count;
    return box;
  }
}

/** focus when a panel opened */
export type Opener = { el: Element | null; tab: Element | null };
type PanelTabs = { selectedTab: Element; selectedBrowser: HTMLElement };

function tabsOf(win: BrowserWindow) {
  return (win as unknown as { gBrowser?: PanelTabs }).gBrowser;
}

/**
 * Where focus is as a panel opens, to give it back when it closes (spec m7-a11y).
 */
export function rememberFocus(win: BrowserWindow): Opener {
  return { el: Services.focus.focusedElement, tab: tabsOf(win)?.selectedTab ?? null };
}

/**
 * Whether the address bar has focus: a panel open then closes (#1481). A new tab (ctrl+t, Vimma's
 * new tab, the + button) focuses it on the new tab page, as does a click into it; left open, the
 * modal `panel` mode kept every key typed there, and `m` opened the workspace picker.
 */
export function addressBarFocused(win: BrowserWindow) {
  const urlbar = (win as unknown as { gURLBar?: { focused: boolean } }).gURLBar;
  return !!urlbar?.focused;
}

/** Whether `e` is the user's, on a tab's <browser>: the chrome window sees it before the page. */
function onPage(e: MouseEvent, win: BrowserWindow) {
  if (!e.isTrusted) return false;
  const target = e.target as Node | null;
  if ((target as Element | null)?.localName === "browser") return true;
  // A page loaded in this process (about:preferences, about:vimma-tutor) is a document of its
  // own here, and the chrome window sees the click on its node, not on the <browser>. This module
  // has no `Node` global (it is loaded as a system module), hence the document's node type, 9.
  const doc = target?.nodeType === 9 ? (target as Document) : target?.ownerDocument;
  const top = doc?.defaultView?.browsingContext?.top as CanonicalBrowsingContext | undefined;
  const browser = top?.embedderElement;
  return browser?.localName === "browser" && browser.ownerDocument === win.document;
}

/**
 * Calls `close` when the user clicks into a page: a panel open then closes (#2459), so the field
 * clicked gets the keys typed next, not the modal `panel` mode (`x` closed the highlighted tab).
 * Only the click: focus also moves to the page after every tab switch (one made from the panel
 * included) and when its own script asks, and the panel stays open for those. After the button's
 * release has gone to the page, not at its press or in the release's own listener: the page
 * widens as the panel goes, and a release forwarded after that (the chrome window sees it first)
 * landed elsewhere on the page, so a centred link was not followed.
 * @returns a function that stops listening
 */
export function closeOnPageClick(win: BrowserWindow, close: () => void): () => void {
  let pressed = false;
  const down = (e: MouseEvent) => {
    pressed = onPage(e, win);
  };
  const up = (e: MouseEvent) => {
    if (pressed && onPage(e, win)) win.setTimeout(close, 0);
    pressed = false;
  };
  win.addEventListener("mousedown", down, true);
  win.addEventListener("mouseup", up, true);
  return () => {
    win.removeEventListener("mousedown", down, true);
    win.removeEventListener("mouseup", up, true);
  };
}

/**
 * Before a panel hides: when focus is in it, or nowhere, it goes back where it was when the
 * panel opened; to the selected page instead after a tab switch (a row picked, ctrl+b c) or
 * when that element is gone. Focus elsewhere (a click into the page) stays put.
 * @param box  the panel
 */
export function giveFocusBack(win: BrowserWindow, box: Element, opener: Opener | null) {
  const doc = win.document;
  const el = doc.activeElement;
  if (el && el !== doc.body && !box.contains(el)) return;
  const tabs = tabsOf(win);
  const back = opener?.el;
  if (back?.isConnected && !box.contains(back) && opener?.tab === tabs?.selectedTab) {
    focusOpener(win, back);
  } else {
    tabs?.selectedBrowser.focus();
  }
}

/**
 * A line in a list that is not a row ("no tabs", "loading…"): no option or treeitem, so the list
 * counts no row for it, and the list describes itself with it (m7-a11y).
 */
export function emptyRow(
  doc: Document,
  list: HTMLElement,
  id: string,
  text: string,
  className = "vimma-panel-empty",
) {
  const row = panelElement(doc, "li", className, text);
  row.id = id;
  row.setAttribute("role", "none");
  list.setAttribute("aria-describedby", id);
  return row;
}

/**
 * An element in the XHTML namespace with a class and text (never HTML).
 */
export function panelElement(doc: Document, tag: string, className: string, text = "") {
  const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
  node.className = className;
  node.textContent = text;
  return node;
}

/**
 * Writes a panel's key hint (core/key-hints.ts) as a box per part, with the separator kept in
 * the part before it, so that a narrow panel wraps the footer between parts and never between
 * a key and its word (side-panel.css). textContent stays the hint itself.
 */
export function setPanelHint(footer: Element, hint: string) {
  if (footer.textContent === hint) return;
  const doc = footer.ownerDocument;
  const parts = hint.split(" · ");
  footer.replaceChildren(
    ...parts.flatMap((p, i) => {
      const box = panelElement(doc, "span", "", i < parts.length - 1 ? `${p} ·` : p);
      return i < parts.length - 1 ? [box, doc.createTextNode(" ")] : [box];
    }),
  );
}

/**
 * A hidden panel box in the left slot (the first child of #browser), styled by side-panel.css:
 * a header, a listbox and a key hint. The side panel and the bookmarks panel
 * (docs/specs/bookmarks.md) are each one.
 */
export function buildPanelBox(
  win: BrowserWindow,
  { id, label, hint }: { id: string; label: string; hint: string },
) {
  const doc = win.document;
  if (!styled.has(win)) {
    win.windowUtils.loadSheetUsingURIString(STYLESHEET, win.windowUtils.AUTHOR_SHEET);
    styled.add(win);
  }
  // A XUL vbox, as Firefox's own children of the #browser hbox (browser-box.inc.xhtml).
  const box = (doc as unknown as { createXULElement: (tag: string) => Element }).createXULElement(
    "vbox",
  ) as HTMLElement;
  box.id = id;
  box.className = "vimma-side-panel";
  box.hidden = true;
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", label);
  box.tabIndex = -1;
  const header = panelElement(doc, "header", "vimma-panel-header");
  const list = panelElement(doc, "ul", "");
  list.setAttribute("role", "listbox");
  // Focusable by script only: it carries aria-activedescendant; keys come through VimmaHost.
  list.tabIndex = -1;
  const footer = panelElement(doc, "footer", "vimma-panel-hint");
  setPanelHint(footer, hint);
  box.append(header, list, footer);
  (doc.getElementById("browser") as Element).prepend(box);
  return { box, header, list };
}
