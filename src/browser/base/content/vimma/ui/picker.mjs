/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The `prefix+g` goto picker, which is tab search (specs: docs/specs/m2-picker-rename.md,
// docs/specs/tab-search.md), and the `prefix+w`
// workspace picker (docs/specs/m3-workspaces.md, sub-spec 5). A modal <dialog> in the chrome
// document, as the help overlay. Keys reach it only through VimmaHost (`key`), which consumes
// every one while it is open; the logic is core picker.mjs, this only renders it.

import { focusOpener } from "./toolbar.mjs";
import { addonRowText } from "../core/addons.mjs";
import { commandRowText } from "../core/addon-commands.mjs";
import { truncate } from "../core/statusbar.mjs";
import { AGENT_GLYPH } from "../core/agent.mjs";
import { API_LIST_HINT, API_VIEW_KEYS, PICK_KEY, pickKey, shownName } from "../core/api-list.mjs";
import { ApiRecordPick, PICK_HINT } from "./api-record-picker.mjs";
import {
  itemId,
  openPicker,
  pickerKey,
  pickerSelection,
  sectionOf,
  setPickerItems,
} from "../core/picker.mjs";
import { accessibleName, countText, rowRange, sectionHeading } from "../core/tabsearch.mjs";
import { LAST_TAB_TITLE } from "../core/closelast.mjs";
import { temporaryCountText } from "../core/tempcontainers.mjs";

/** @import { AnyItem, AddonOp, PickerItem, PickerState, WorkspaceItem } from "../core/picker.mjs" */
/** @import { AddonItem } from "../core/addons.mjs" */
/** @import { CommandItem } from "../core/addon-commands.mjs" */
/** @import { LogItem } from "../core/picker.mjs" */
/** @import { PermissionItem, PermissionOp } from "../core/sitepermissions.mjs" */
/** @import { PopupItem } from "../core/popups.mjs" */
/** @import { DownloadItem } from "../core/downloads.mjs" */
/** @import { SplitItem } from "../core/splits.mjs" */
/** @import { BookmarkItem } from "../core/bookmark-open.mjs" */
/**
 * @typedef {{ title: string, lines: import("../core/api-list.mjs").ViewLine[], hint: string,
 *   pick?: true, kept?: true }} ApiView  `hint`: the keys that act in the view; `pick`: a seen
 *   list's or a kept recorded service's, from which PICK_KEY opens the picker of its
 *   operations; `kept`: the kept service's
 */
/** @import { PickState } from "../core/api-list.mjs" */

export const PICKER_ID = "vimma-picker";
export const WORKSPACE_PICKER_ID = "vimma-workspace-picker";
export const ADDON_PICKER_ID = "vimma-addon-picker";
export const COMMAND_PICKER_ID = "vimma-command-picker";
export const MCP_LOG_ID = "vimma-mcp-log";
export const MESSAGES_ID = "vimma-messages";
export const PERMISSION_PICKER_ID = "vimma-permission-picker";
export const POPUP_PICKER_ID = "vimma-popup-picker";
export const DOWNLOAD_PICKER_ID = "vimma-downloads-picker";
export const SPLIT_PICKER_ID = "vimma-split-picker";
export const BOOKMARK_PICKER_ID = "vimma-bookmark-picker";
export const API_LIST_ID = "vimma-api-list";
const STYLESHEET = "chrome://browser/skin/vimma/picker.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** @type {WeakSet<BrowserWindow>} windows our stylesheet is loaded into */
const styled = new WeakSet();

/**
 * @typedef {object} PickerHost
 * @property {() => AnyItem[]} items  what to list, in order
 * @property {() => string | null} activeId  selected when the picker opens
 * @property {(id: string) => void} select  Enter on a row; the picker has closed already
 * @property {(id: string) => void} [reopen]  Enter on a recently closed row; closed already
 * @property {(id: string) => void} [move]  `m` on a workspace row; the picker has closed already
 * @property {(op: AddonOp, id: string) => void} [addon]  an add-on key; the picker stays open
 * @property {(op: PermissionOp, id: string) => void} [permission]  a site permission key; the
 *   picker stays open
 * @property {(key: string, id: string) => void} [download]  a key on a download row, Enter
 *   included; the picker stays open unless the host closes it
 * @property {(key: string, id: string) => void} [api]  a key on a service file's row of
 *   `:api list`; the picker stays open unless the host closes it
 */

/**
 * A look's row callbacks. Each is given rows of its own picker's kind only (the host's items), so
 * they are method signatures: a look may take the narrower item it gets (PickerItem, AddonItem…).
 * @typedef {{
 *   cells(item: AnyItem): [index: string, right: string],
 *   heading(item: AnyItem, count: number): string,
 *   rowClass(item: AnyItem): string,
 *   swatch(item: AnyItem): string,
 * }} LookRows
 */

/**
 * What one kind of picker shows: its dialog id, heading, hint, and a row's cells after the index.
 * @typedef {object} PickerLook
 * @property {string} id
 * @property {string} title
 * @property {string} listLabel
 * @property {string} hint
 * @property {LookRows["cells"]} cells
 * @property {string} [empty]  the list's one row when there are no items
 * @property {LookRows["heading"]} [heading]  a section's heading, for a picker
 *   listed in sections (core sectionOf) other than tab search
 * @property {LookRows["rowClass"]} [rowClass]  a class for a row
 * @property {LookRows["swatch"]} [swatch]  a colour shown before the row's index (a CSS
 *   value), as `--vimma-picker-swatch`
 * @property {boolean} [tabs]  tab search (docs/specs/tab-search.md): typing from the first
 *   key, section headings, a muted cell for workspace, window and markers, host highlights,
 *   accessible names and a live count
 * @property {boolean} [typeFirst]  typing from the first key, Esc closes, and only the rows
 *   around the selection in the DOM, as tab search, for a list that can be long (bookmarks)
 * @property {(item: AnyItem) => string | undefined} [rowHint]  the hint while `item` is
 *   selected, for a picker whose keys depend on the row (`:api`, recorded-apis decision 71)
 */

/** @type {PickerLook} */
const GOTO = {
  id: PICKER_ID,
  title: "Tabs",
  listLabel: "Tabs",
  hint: "type to search · ctrl+j/k move · Tab section · Enter go · Esc close",
  cells: (/** @type {PickerItem} */ item) => [
    item.closed ? "" : String(item.tabIndex),
    item.closedWindow ? closedWindowText(item.tabCount ?? 0) : hostOf(item.url),
  ],
  tabs: true,
};

/** @param {number} n */
function closedWindowText(n) {
  return `${n} ${n === 1 ? "tab" : "tabs"}`;
}

/**
 * Tab search's muted cell: workspace (`◇` for the agent's), window, markers (decision 4).
 * @param {PickerItem} item
 * @returns {{ text: string, className: string }[]}
 */
function metaParts(item) {
  /** @type {{ text: string, className: string }[]} */
  const parts = [];
  if (item.agent) parts.push({ text: AGENT_GLYPH, className: "vimma-picker-agent" });
  if (item.workspaceName) parts.push({ text: item.workspaceName, className: "" });
  if (item.window) parts.push({ text: `w${item.window}`, className: "" });
  if (item.playing) parts.push({ text: "♪", className: "vimma-picker-playing" });
  if (item.muted) parts.push({ text: "muted", className: "" });
  if (item.pinned) parts.push({ text: "pinned", className: "" });
  if (item.closed) {
    parts.push({
      text: item.closedWindow ? "closed window" : "closed",
      className: "vimma-picker-closed",
    });
  }
  return parts;
}

/** @type {PickerLook} */
const WORKSPACES = {
  id: WORKSPACE_PICKER_ID,
  title: "Workspaces",
  listLabel: "Workspaces",
  hint: "j/k move · / search · Enter switch · m move tab here · Esc close",
  cells: (/** @type {WorkspaceItem & { countText?: string }} */ item) => {
    // The private workspace's row: its count only, `new` while closed (private-workspace 5).
    if (item.countText !== undefined) {
      return ["", `${item.countText}${item.active ? " · current" : ""}`];
    }
    const tabs = `${item.tabCount} ${item.tabCount === 1 ? "tab" : "tabs"}`;
    const foreign = item.foreignCount ? `, ${item.foreignCount} foreign` : "";
    // docs/specs/temporary-containers.md behaviour 4.
    const temp = item.temporaryCount ? `, ${temporaryCountText(item.temporaryCount)}` : "";
    const current = item.active ? " · current" : "";
    return [String(item.workspaceIndex), `${tabs}${foreign}${temp}${current}`];
  },
};

/** The hint of the picker opened after the window's last tab closed (close-last-tab, 3). */
const LAST_TAB_HINT = "j/k move · / search · Enter go · Esc keep the new tab";

/** @type {PickerLook} docs/specs/addon-manager.md */
const ADDONS = {
  id: ADDON_PICKER_ID,
  title: "Add-ons",
  listLabel: "Add-ons",
  hint: "Enter popup · o options · x on/off · d remove · u update · P private · / search",
  cells: (/** @type {AddonItem} */ item) => [item.enabled ? "●" : "○", addonRowText(item)],
  empty: "No add-ons installed. Get them at addons.mozilla.org.",
};

/** The add-on picker's hint with `c` (docs/specs/keyboard-logins.md behaviour 11). */
export const ADDON_COMMANDS_HINT = ADDONS.hint.replace(
  "Enter popup · ",
  "Enter popup · c commands · ",
);

/** How wide an add-on's name may be in the command picker's right-hand cell, in columns. */
const COMMAND_ADDON_WIDTH = 24;

/**
 * docs/specs/keyboard-logins.md behaviour 11: every command of the enabled add-ons, its
 * description (or name) as the title, then its add-on and shortcut, with the Vimma action that
 * has the shortcut's chord.
 * @type {PickerLook}
 */
const COMMANDS = {
  id: COMMAND_PICKER_ID,
  title: "Add-on commands",
  listLabel: "Commands of the enabled add-ons",
  hint: "j/k move · / search · Enter run · Esc close",
  // The name is cut first, so that a long one never hides the mark of a taken shortcut.
  cells: (/** @type {CommandItem} */ item) => [
    "",
    [truncate(item.addon, COMMAND_ADDON_WIDTH, "end"), commandRowText(item)]
      .filter(Boolean)
      .join(" · "),
  ],
  empty: "No enabled add-on declares a command.",
};

/** @type {PickerLook} docs/specs/site-permissions.md */
const PERMISSIONS = {
  id: PERMISSION_PICKER_ID,
  title: "Site permissions",
  listLabel: "Site permissions",
  hint: "a allow · b block · r reset · Enter next · / search · Esc close",
  cells: (/** @type {PermissionItem} */ item) => [item.set ? "●" : "", item.detail],
};

/** @type {PickerLook} docs/specs/downloads.md: newest first, `active` then `recent`. */
const DOWNLOADS = {
  id: DOWNLOAD_PICKER_ID,
  title: "Downloads",
  listLabel: "Downloads, newest first",
  hint: "o open · O app · s folder · p pause · c cancel · r retry · d remove · D delete · ! allow · y link · Y path · u page · L all · / search",
  cells: (/** @type {DownloadItem} */ item) => [
    item.state,
    [item.detail, item.host, item.ended, item.workspace].filter(Boolean).join(" · "),
  ],
  empty: "No downloads yet.",
  heading: (/** @type {DownloadItem} */ item, count) =>
    `${item.section === "active" ? "Active" : "Recent"} · ${count}`,
  // A failed or blocked download's state word is in the error colour, as on the status bar.
  rowClass: (/** @type {DownloadItem} */ item) =>
    item.state === "failed" || item.state === "blocked" ? "vimma-picker-problem" : "",
};

/** @type {PickerLook} `:mcp log` (docs/specs/mcp-drive.md D14): newest first, read only. */
export const MCP_LOG = {
  id: MCP_LOG_ID,
  title: "Agent calls",
  listLabel: "Agent calls, newest first",
  hint: "j/k move · / search · Esc close",
  cells: (/** @type {LogItem} */ item) => [item.time, item.outcome],
  empty: "No agent calls since :mcp on.",
};

/** @type {PickerLook} `:messages` (issue #1686): the window's last notices, newest first. */
export const MESSAGES = {
  id: MESSAGES_ID,
  title: "Messages",
  listLabel: "Notices, newest first",
  hint: "j/k move · / search · Esc close",
  cells: (/** @type {LogItem} */ item) => [item.time, item.outcome],
  empty: "No notices in this window yet.",
  rowClass: (/** @type {LogItem} */ item) => (item.outcome ? "vimma-picker-problem" : ""),
};

/**
 * `:api` and `:api list` (docs/specs/agent-apis.md decision 60): the service files of apis/, by
 * name, one line each; a file with an error in the error colour. Its keys follow the downloads
 * picker: j/k move, `/` searches, letters act (behaviour 61).
 * @type {PickerLook}
 */
const APIS = {
  id: API_LIST_ID,
  title: "APIs for agents",
  listLabel: "Service files in apis/ and tried services, by name",
  // recorded-apis decision 71: the keys that act on the selected row, from its item.
  hint: API_LIST_HINT,
  rowHint: (item) => ("kind" in item && item.kind === "api" ? item.hint : undefined),
  cells: (/** @type {import("../core/api-list.mjs").ApiItem} */ item) => [item.state, item.detail],
  empty: "No APIs added. An agent can propose one, or add <name>.toml to the apis folder.",
  // Behaviour 64: the stored tokens that no service uses, after the services, under a heading.
  heading: (/** @type {import("../core/api-list.mjs").ApiItem} */ item, count) =>
    item.section === "tokens" ? `Tokens without a service · ${count}` : "",
  rowClass: (/** @type {import("../core/api-list.mjs").ApiItem} */ item) =>
    item.state === "error" ? "vimma-picker-problem" : "",
};

/** @type {PickerLook} docs/specs/popup-blocked.md: the pop-up blocked bar's options. */
const POPUPS = {
  id: POPUP_PICKER_ID,
  title: "Blocked pop-ups",
  listLabel: "Blocked pop-ups on this page",
  hint: "j/k move · / search · Enter run · Esc close",
  cells: (/** @type {PopupItem} */ item) => ["", item.detail],
};

/**
 * docs/specs/bookmark-open.md decision 4: every bookmark, its folders and host on the right (a
 * bookmarklet says so instead of showing its script).
 * @type {PickerLook}
 */
const BOOKMARKS = {
  id: BOOKMARK_PICKER_ID,
  title: "Bookmarks",
  listLabel: "Bookmarks",
  hint: "type to search · ctrl+j/k move · Enter open · Esc close",
  cells: (/** @type {BookmarkItem} */ item) => ["", item.detail],
  typeFirst: true,
};

/**
 * docs/specs/multiple-splits.md decision 12: the workspace's splits, each with its colour, its
 * label, the panes' titles and its pane count; a digit shows that split.
 * @type {PickerLook}
 */
const SPLITS = {
  id: SPLIT_PICKER_ID,
  title: "Splits",
  listLabel: "Splits in this workspace",
  hint: "1-9 or Enter show · j/k move · / search · Esc close",
  cells: (/** @type {SplitItem} */ item) => [
    item.label,
    `${item.paneCount} panes${item.active ? " · shown" : ""}`,
  ],
  swatch: (/** @type {SplitItem} */ item) => `var(--vimma-split-${item.number})`,
};

/**
 * The host of a URL, or the URL itself when it has none (about:, data:).
 * @param {string} url
 */
function hostOf(url) {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export class GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {PickerHost} host
   * @param {PickerLook} [look]
   */
  constructor(win, host, look = GOTO) {
    this.win = win;
    this.host = host;
    this.look = look;
    /** @type {HTMLDialogElement | null} */
    this.dialog = null;
    /** @type {HTMLElement | null} */
    this.query = null;
    /** @type {HTMLElement | null} */
    this.list = null;
    /** @type {PickerState | null} */
    this.state = null;
    /** @type {Element | null} focused before open; close() falls back if it is gone */
    this.opener = null;
    /** @type {HTMLElement | null} tab search's live count */
    this.count = null;
    /** @type {string | null} the query the live count was last said for */
    this.counted = null;
  }

  get isOpen() {
    return !!this.dialog?.open;
  }

  /**
   * @param {{ query?: string }} [options]  tab search's query already typed (`:tabsearch text`)
   */
  open({ query = "" } = {}) {
    if (this.isOpen) return;
    this.opener = Services.focus.focusedElement;
    const dialog = this.dialog ?? this.build();
    this.counted = null;
    this.state = openPicker(this.openingItems(), {
      activeId: this.openingId(),
      ...(this.look.tabs || this.look.typeFirst ? { typeFirst: true, query } : {}),
    });
    this.render();
    dialog.showModal();
    // The list, not the dialog: aria-activedescendant names the active row only while the
    // element carrying it has focus (m7-a11y).
    /** @type {HTMLElement} */ (this.list).focus();
  }

  /**
   * One key, as formatKey writes it.
   * @param {string} key
   */
  key(key) {
    if (!this.state) return;
    const { state, effect } = pickerKey(this.state, key);
    if (state !== this.state) {
      this.state = state;
      this.render();
    }
    if (effect?.type === "close") this.close();
    if (effect?.type === "select") {
      const selecting = this.selecting();
      this.close();
      selecting(effect.id);
    }
    if (effect?.type === "reopen") {
      this.close();
      this.host.reopen?.(effect.id);
    }
    if (effect?.type === "move") {
      const moving = this.moving();
      this.close();
      moving(effect.id);
    }
    if (effect?.type === "addon") this.host.addon?.(effect.op, effect.id);
    if (effect?.type === "permission") this.host.permission?.(effect.op, effect.id);
    if (effect?.type === "download") this.host.download?.(effect.key, effect.id);
    if (effect?.type === "api") this.host.api?.(effect.key, effect.id);
  }

  /**
   * New rows while open (an add-on toggled); the selected row stays selected if it survives.
   * @param {AnyItem[]} items
   */
  setItems(items) {
    if (!this.state) return;
    this.state = setPickerItems(this.state, items);
    this.render();
  }

  /**
   * As HelpOverlay.close: focus returns where it was, or to the selected browser when the tab
   * changed underneath or that element is gone.
   * @param {{ tabChanged?: boolean }} [options]
   */
  close({ tabChanged = false } = {}) {
    if (!this.isOpen) return;
    /** @type {HTMLDialogElement} */ (this.dialog).close();
    this.state = null;
    const opener = this.opener;
    this.opener = null;
    if (tabChanged || !opener?.isConnected) {
      /** @type {{ gBrowser?: { selectedBrowser: HTMLElement } }} */ (
        /** @type {unknown} */ (this.win)
      ).gBrowser?.selectedBrowser.focus();
    } else {
      // close() gave focus back to the opener directly, which the hidden address bar refuses.
      focusOpener(this.win, opener);
    }
  }

  /**
   * What `m` on a workspace row runs, taken before close() resets the picker.
   * @returns {(id: string) => void}
   */
  moving() {
    return (id) => this.host.move?.(id);
  }

  /**
   * What Enter on a row runs, taken before close() resets the picker.
   * @returns {(id: string) => void}
   */
  selecting() {
    return (id) => this.host.select(id);
  }

  /** The items to open with. @returns {AnyItem[]} */
  openingItems() {
    return this.host.items();
  }

  /** The item selected at first. @returns {string | null} */
  openingId() {
    return this.host.activeId();
  }

  /** Close and remove the dialog (VimmaHost.uninit). */
  destroy() {
    this.close();
    this.dialog?.remove();
    this.dialog = this.query = this.list = this.count = null;
  }

  /** @private */
  render() {
    const state = /** @type {PickerState} */ (this.state);
    const doc = this.win.document;
    const query = /** @type {HTMLElement} */ (this.query);
    const searching = state.mode === "search" || state.query !== "";
    query.textContent = searching ? `/${state.query}` : "";
    query.hidden = !searching;
    // Tab search is always typing: its hint stays (it names the keys that move).
    const typing = !!(this.look.tabs || this.look.typeFirst);
    /** @type {HTMLElement} */ (query.nextElementSibling).hidden = searching && !typing;

    /**
     * @param {string} tag
     * @param {string} className
     * @param {string} [text]
     */
    const el = (tag, className, text = "") => {
      const node = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
      node.className = className;
      node.textContent = text;
      return node;
    };
    /**
     * `text` with `ranges` marked, into `node`.
     * @param {HTMLElement} node
     * @param {string} text
     * @param {[number, number][]} ranges
     */
    const marked = (node, text, ranges) => {
      let at = 0;
      for (const [start, end] of ranges) {
        node.append(text.slice(at, start));
        node.append(el("mark", "", text.slice(start, end)));
        at = end;
      }
      node.append(text.slice(at));
      return node;
    };
    const list = /** @type {HTMLElement} */ (this.list);
    const tabs = !!this.look.tabs;
    const { start, end } = typing
      ? rowRange(state.matches.length, state.selected)
      : { start: 0, end: state.matches.length };
    // Section headings in the grouped view (blank query): not options, so j/k and screen readers
    // skip them; each option's name carries its section instead (tab-search decision 11).
    const grouped = (tabs || !!this.look.heading) && !state.query.trim();
    /** @type {Map<string, number>} */
    const sizes = new Map();
    if (grouped) {
      for (const m of state.matches) {
        const key = sectionOf(m.item);
        sizes.set(key, (sizes.get(key) ?? 0) + 1);
      }
    }
    /** @type {HTMLElement[]} */
    const nodes = [];
    /** @param {string} text */
    const more = (text) => {
      const li = el("li", "vimma-picker-more", text);
      li.setAttribute("role", "none");
      nodes.push(li);
    };
    if (start > 0) more(`… ${start} more above`);
    // rowRange keeps start within the matches, so with start > 0 the row above it exists.
    let section =
      start > 0
        ? sectionOf(
            /** @type {import("../core/picker.mjs").Match} */ (state.matches[start - 1]).item,
          )
        : null;
    for (let i = start; i < end; i++) {
      const m = /** @type {import("../core/picker.mjs").Match} */ (state.matches[i]);
      if (grouped && sectionOf(m.item) !== section) {
        section = sectionOf(m.item);
        const count = sizes.get(section) ?? 0;
        const text = this.look.heading
          ? this.look.heading(m.item, count)
          : sectionHeading(/** @type {PickerItem} */ (m.item), count);
        // An empty heading is none: `:api`'s services have none above them (agent-apis 64).
        if (text) {
          const heading = el("li", "vimma-picker-heading", text);
          heading.setAttribute("role", "presentation");
          nodes.push(heading);
        }
      }
      const row = el("li", "vimma-picker-row");
      row.id = `${this.look.id}-${i}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === state.selected));
      row.dataset.id = itemId(m.item);
      if ("tabId" in m.item) row.dataset.tabId = m.item.tabId;
      if (m.item.active) row.classList.add("vimma-picker-active");
      if ("enabled" in m.item && !m.item.enabled) row.classList.add("vimma-picker-disabled");
      const extra = this.look.rowClass?.(m.item);
      if (extra) row.classList.add(extra);
      const swatch = this.look.swatch?.(m.item);
      if (swatch) {
        row.classList.add("vimma-picker-swatched");
        row.style.setProperty("--vimma-picker-swatch", swatch);
      }
      const title = marked(
        el("span", "vimma-picker-title"),
        m.item.display,
        m.highlights.display ?? [],
      );
      const [index, right] = this.look.cells(m.item);
      row.append(el("span", "vimma-picker-index", index), title);
      if (tabs) {
        const item = /** @type {PickerItem} */ (m.item);
        row.setAttribute("aria-label", accessibleName(item));
        const meta = el("span", "vimma-picker-meta");
        for (const part of metaParts(item)) {
          if (meta.childNodes.length) meta.append(" ");
          meta.append(el("span", part.className, part.text));
        }
        // The host cell shows the URL match's highlights where they fall in the host.
        const host = el("span", "vimma-picker-host");
        const at = item.url.indexOf(right);
        const ranges = (m.highlights.url ?? [])
          .map(([a, b]) => /** @type {[number, number]} */ ([a - at, b - at]))
          .filter(([a, b]) => at >= 0 && a >= 0 && b <= right.length);
        row.append(meta, marked(host, right, ranges));
      } else {
        row.append(el("span", "vimma-picker-host", right));
      }
      nodes.push(row);
    }
    if (end < state.matches.length) more(`… ${state.matches.length - end} more, type to narrow`);
    list.replaceChildren(...nodes);
    if (tabs && this.count && this.counted !== state.query) {
      // Said when the query changes, not on every move (tab-search decision 11).
      this.counted = state.query;
      this.count.textContent = countText(state.matches.length);
    }
    if (!state.items.length && this.look.empty) {
      // Not an option: the listbox is empty, and describes itself with this line.
      const empty = el("li", "vimma-picker-empty", this.look.empty);
      empty.id = `${this.look.id}-empty`;
      empty.setAttribute("role", "none");
      list.append(empty);
      list.setAttribute("aria-describedby", empty.id);
    } else {
      list.removeAttribute("aria-describedby");
    }
    if (this.look.rowHint) {
      const hint = /** @type {HTMLElement} */ (query.nextElementSibling);
      const m = state.matches[state.selected];
      hint.textContent = (m && this.look.rowHint(m.item)) ?? this.look.hint;
    }
    const current = state.matches.length
      ? list.querySelector(`#${this.look.id}-${state.selected}`)
      : undefined;
    if (current) {
      list.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    } else {
      list.removeAttribute("aria-activedescendant");
    }
  }

  /**
   * @private
   * @returns {HTMLDialogElement}
   */
  build() {
    const doc = this.win.document;
    if (!styled.has(this.win)) {
      this.win.windowUtils.loadSheetUsingURIString(STYLESHEET, this.win.windowUtils.AUTHOR_SHEET);
      styled.add(this.win);
    }
    /** @param {string} tag */
    const el = (tag) => /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));

    const dialog = /** @type {HTMLDialogElement} */ (el("dialog"));
    dialog.id = this.look.id;
    dialog.className = "vimma-picker";
    dialog.tabIndex = -1;
    dialog.setAttribute("aria-label", this.look.title);
    dialog.setAttribute("aria-modal", "true");
    const header = el("header");
    const h1 = el("h1");
    h1.textContent = this.look.title;
    const query = el("span");
    query.className = "vimma-picker-query";
    const hint = el("span");
    hint.className = "vimma-picker-hint";
    hint.textContent = this.look.hint;
    header.append(h1, query, hint);
    if (this.look.tabs) {
      dialog.classList.add("vimma-picker-tabs");
      const count = el("span");
      count.className = "vimma-picker-count";
      count.setAttribute("role", "status");
      count.setAttribute("aria-live", "polite");
      header.append(count);
      this.count = count;
    }
    const list = el("ul");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", this.look.listLabel);
    // Focusable by script only: keys reach the picker through VimmaHost, not Tab.
    list.tabIndex = -1;
    dialog.append(header, list);
    doc.body.append(dialog);
    this.dialog = dialog;
    this.query = query;
    this.list = list;
    return dialog;
  }
}

/**
 * `prefix+w`: the workspaces, Enter switches, `m` moves the current tab (m3-workspaces 5).
 * `openFor` (`m` on a side-panel row): Enter or `m` moves that row's tab instead.
 */
export class WorkspacePicker extends GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {PickerHost & { moveRow?: (tab: Element, id: string) => void }} host
   */
  constructor(win, host) {
    super(win, host, WORKSPACES);
    /** @type {Element | null} the side-panel row's tab while opened for one */
    this.row = null;
    /**
     * Its rows and Enter while opened after the window's last tab closed.
     * @type {{ rows: WorkspaceItem[], choose: (id: string) => void } | null}
     */
    this.lastTab = null;
  }

  /**
   * `[tabs] close_last = "picker"` (docs/specs/close-last-tab.md, behaviour 3): the window's last
   * tab has closed; `rows` are where to go on, the first one selected. Esc leaves the new tab.
   * @param {WorkspaceItem[]} rows
   * @param {(id: string) => void} choose  Enter on a row; the picker has closed already
   */
  openLastTab(rows, choose) {
    if (this.isOpen) this.close();
    this.lastTab = { rows, choose };
    this.open();
    this.#heading(LAST_TAB_TITLE, LAST_TAB_HINT);
  }

  openingItems() {
    return this.lastTab?.rows ?? super.openingItems();
  }

  openingId() {
    return this.lastTab ? null : super.openingId();
  }

  /** @returns {(id: string) => void} */
  selecting() {
    return this.lastTab?.choose ?? super.selecting();
  }

  /**
   * @param {Element} tab  the tab to move
   * @param {string} title  its title, for the heading
   */
  openFor(tab, title) {
    if (this.isOpen) return;
    this.open();
    this.row = tab;
    this.#heading(`Move "${title}" to`, "j/k move · / search · Enter move here · Esc close");
  }

  /**
   * Opened for a row, Enter and `m` both mean "move it here": Enter must not switch workspace.
   * @param {string} key
   */
  key(key) {
    // After the last tab closed, `m` has no tab to move but the new one (behaviour 3).
    if (this.lastTab && key === "m") return;
    super.key(this.row && key === "enter" ? "m" : key);
  }

  /** @returns {(id: string) => void} */
  moving() {
    const row = this.row;
    if (!row) return super.moving();
    const host = /** @type {{ moveRow?: (tab: Element, id: string) => void }} */ (this.host);
    return (id) => host.moveRow?.(row, id);
  }

  /** @param {{ tabChanged?: boolean }} [options] */
  close(options) {
    if (this.row || this.lastTab) {
      this.row = null;
      this.lastTab = null;
      this.#heading(WORKSPACES.title, WORKSPACES.hint);
    }
    super.close(options);
  }

  /**
   * @param {string} title
   * @param {string} hint
   */
  #heading(title, hint) {
    const h1 = this.dialog?.querySelector("h1");
    const hintEl = this.dialog?.querySelector(".vimma-picker-hint");
    if (h1) h1.textContent = title;
    if (hintEl) hintEl.textContent = hint;
    this.dialog?.setAttribute("aria-label", title);
  }
}

/**
 * `prefix+e` / `:addons` (docs/specs/addon-manager.md): the installed extensions. AddonManager
 * answers asynchronously, so `load` fetches the rows first and `items` hands them over.
 */
export class AddonPicker extends GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {Omit<PickerHost, "items" | "activeId"> & { load: () => Promise<AnyItem[]>,
   *   refuse?: (rows: AnyItem[]) => string | null, notice?: (text: string) => void,
   *   hint?: () => string | null }} host
   *   refuse: why the loaded rows do not open the picker, said through `notice` instead; hint:
   *   the hint line, read at each open (null: the look's)
   * @param {PickerLook} [look]
   */
  constructor(win, host, look = ADDONS) {
    /** @type {AnyItem[]} */
    let rows = [];
    super(win, { ...host, items: () => rows, activeId: () => null }, look);
    this.load = host.load;
    this.refuse = host.refuse ?? (() => null);
    this.notice = host.notice ?? (() => {});
    this.hint = host.hint ?? null;
    /** @param {AnyItem[]} next */
    this.setRows = (next) => {
      rows = next;
    };
    /** @type {Promise<void> | null} while the rows load for open() */
    this.opening = null;
  }

  /**
   * Opens once the rows are in. Resolves when it is open (or did not open).
   * @returns {Promise<void>}
   */
  openAsync() {
    if (this.isOpen) return Promise.resolve();
    this.opening ??= this.load()
      .then((rows) => {
        const refused = this.refuse(rows);
        if (refused) {
          this.notice(refused);
          return;
        }
        this.setRows(rows);
        super.open();
        const hint = this.dialog?.querySelector(".vimma-picker-hint");
        if (this.hint && hint) hint.textContent = this.hint() ?? this.look.hint;
      })
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  open() {
    this.openAsync().catch((e) => console.error("vimma: add-on picker", e));
  }

  /**
   * Reloads the rows while open (after `x`, `shift+p`, `u`).
   * @returns {Promise<void>}
   */
  async refresh() {
    const rows = await this.load();
    this.setRows(rows);
    if (this.isOpen) this.setItems(rows);
  }
}

/**
 * `:addoncommands` and `c` in the add-on picker (docs/specs/keyboard-logins.md behaviour 11):
 * every enabled add-on's commands, or one add-on's. The host reads the rows first (`openWith`),
 * so that `c` can keep the add-on picker open while they load; Enter runs the row's command.
 */
export class CommandPicker extends GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {Omit<PickerHost, "items" | "activeId">} host
   */
  constructor(win, host) {
    /** @type {AnyItem[]} */
    let rows = [];
    super(win, { ...host, items: () => rows, activeId: () => null }, COMMANDS);
    /** @param {AnyItem[]} next */
    this.setRows = (next) => {
      rows = next;
    };
  }

  /**
   * Opens with these rows; open already, it keeps its own.
   * @param {AnyItem[]} rows
   */
  openWith(rows) {
    if (this.isOpen) return;
    this.setRows(rows);
    this.open();
  }
}

/**
 * `:site` (docs/specs/site-permissions.md): the selected tab's site permissions. The heading
 * names the site, so it is set on each open.
 */
export class PermissionPicker extends GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {PickerHost} host
   */
  constructor(win, host) {
    super(win, host, PERMISSIONS);
  }

  /** @param {string} title */
  openWithTitle(title) {
    this.open();
    const h1 = this.dialog?.querySelector("h1");
    if (h1) h1.textContent = title;
    this.dialog?.setAttribute("aria-label", title);
  }
}

/**
 * `:popups` (docs/specs/popup-blocked.md): the selected page's blocked
 * pop-ups and the bar's options, read asynchronously from Firefox's pop-up blocker.
 */
export class PopupPicker extends AddonPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {ConstructorParameters<typeof AddonPicker>[1]} host
   */
  constructor(win, host) {
    super(win, host, POPUPS);
  }
}

/**
 * `prefix+d` / `:downloads` (docs/specs/downloads.md): the window's downloads, read when it
 * opens and kept live by the host while it is open (`update`); `closed` lets the host stop
 * listening.
 */
export class DownloadPicker extends AddonPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {ConstructorParameters<typeof AddonPicker>[1] & { closed?: () => void }} host
   */
  constructor(win, host) {
    super(win, host, DOWNLOADS);
    this.closed = host.closed ?? (() => {});
  }

  /**
   * New rows while open: progress, a new download, a state change.
   * @param {AnyItem[]} rows
   */
  update(rows) {
    this.setRows(rows);
    if (this.isOpen) this.setItems(rows);
  }

  /** @param {{ tabChanged?: boolean }} [options] */
  close(options) {
    const open = this.isOpen;
    super.close(options);
    if (open) this.closed();
  }
}

/** How far `j` and `k` scroll a service's view, in CSS pixels: about one line. */
const VIEW_STEP_PX = 24;

/**
 * `:api` and `:api list` (docs/specs/agent-apis.md decision 60): the service files, read when it
 * opens and read again after a key that changes them (`refresh`). `Enter` on a row shows that
 * service's view in place of the list, and `Esc` or `q` there returns to the list (behaviour 60,
 * decision 53). In a seen list's view, `p` shows the picker of its operations in place of the
 * view, and `Esc` or `q` there returns to the view (docs/specs/recorded-apis.md behaviour 20).
 */
export class ApiListPicker extends AddonPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {ConstructorParameters<typeof AddonPicker>[1] & {
   *   view?: (id: string) => Promise<ApiView | null>,
   *   pick?: (id: string) => Promise<{ state: PickState } | { error: string }>,
   *   keep?: (id: string, keep: { name: string, only: string[], readOps: string[] },
   *     state: PickState) => void }} host  view: the row's view, read when it is opened, null
   *   when its service is gone; pick: the picker of a seen list's row, nothing marked; keep:
   *   Enter in the picker, with what is marked and the picker as it was
   */
  constructor(win, host) {
    super(win, host, APIS);
    this.viewOf = host.view ?? (async () => null);
    this.pickOf = host.pick ?? (async () => ({ error: "no picker here" }));
    this.keepPicked = host.keep ?? (() => {});
    /** Whether the view shown is a seen list's, from which `p` opens the picker. */
    this.viewPick = false;
    /** @type {PickState | null} the picker shown in place of the view */
    this.picking = null;
    /** @type {ApiRecordPick | null} */
    this.pick = null;
    /**
     * The picker's last key while it is held down: VimmaHost passes the key without its
     * event, so a key up says that the next press is a fresh one (decision 65).
     * @type {string | null}
     */
    this.heldKey = null;
    win.addEventListener("keyup", () => (this.heldKey = null), true);
    /** @type {string | null} the row whose view is shown in place of the list */
    this.viewing = null;
    /** Bumped by each view asked for and by close, so that a view read late is not shown. */
    this.viewAsks = 0;
    /** @type {HTMLElement | null} */
    this.viewList = null;
    /** @type {string | null} the row openAt selects as the list opens */
    this.selectOnOpen = null;
  }

  /**
   * Opens the list with row `id` selected, as it was before a key closed it for a question
   * (behaviour 61); the first row when that row is gone.
   * @param {string} id
   */
  openAt(id) {
    this.selectOnOpen = id;
    this.open();
  }

  /** @returns {string | null} */
  openingId() {
    const id = this.selectOnOpen;
    this.selectOnOpen = null;
    return id;
  }

  /** @param {string} key */
  key(key) {
    if (this.picking !== null && this.viewing !== null) {
      const repeat = this.heldKey === key;
      this.heldKey = key;
      this.pickKey(this.viewing, this.picking, key, repeat);
      return;
    }
    if (this.viewing !== null) {
      // j/k scroll, since a small window may not show the last line; behaviour 61's keys act on
      // the service shown, and every other key, `d` among them, does nothing here.
      if (key === "esc" || key === "q") this.showList();
      else if (key === "j" || key === "down") this.dialog?.scrollBy({ top: VIEW_STEP_PX });
      else if (key === "k" || key === "up") this.dialog?.scrollBy({ top: -VIEW_STEP_PX });
      else if (key === PICK_KEY && this.viewPick) {
        this.openPick(this.viewing).catch((e) => {
          console.error("vimma: api picker", e);
          this.notice("the seen list could not be read");
        });
      } else if (API_VIEW_KEYS.includes(key)) this.host.api?.(key, this.viewing);
      return;
    }
    // recorded-apis decision 71: PICK_KEY on a seen list's or a kept recorded service's row opens
    // its picker at once, as Enter then PICK_KEY would; Esc there shows its view. While a search
    // is typed, the key is a letter of the query.
    const m = this.state?.mode === "browse" ? pickerSelection(this.state) : null;
    if (key === PICK_KEY && m && "kind" in m.item && m.item.kind === "api" && m.item.pick) {
      const id = m.item.apiId;
      this.viewing = id;
      this.openPick(id).catch((e) => {
        console.error("vimma: api picker", e);
        this.notice("the seen list could not be read");
      });
      return;
    }
    super.key(key);
  }

  /**
   * One key in the picker of a seen list (core pickKey): a move, a mark or a label is drawn, a
   * notice is said, Enter hands the marks to the host for the purpose prompt, and Esc or `q`
   * shows the view again.
   * @private
   * @param {string} id @param {PickState} state @param {string} key
   * @param {boolean} repeat  the key is held, not pressed afresh
   */
  pickKey(id, state, key, repeat) {
    const r = pickKey(state, key, { repeat });
    if (!r) return;
    if ("back" in r) {
      this.hidePick();
      this.openView(id).catch((e) => console.error("vimma: api view", e));
      return;
    }
    if ("keep" in r) {
      this.keepPicked(id, r.keep, state);
      return;
    }
    if (r.say) this.notice(r.say);
    if (r.state !== state) this.showPick(id, r.state);
  }

  /**
   * Shows the picker of the seen list of row `id` in place of its view, nothing marked, or says
   * why it does not open.
   * @param {string} id
   */
  async openPick(id) {
    const asked = ++this.viewAsks;
    const r = await this.pickOf(id);
    if (asked !== this.viewAsks || !this.isOpen) return;
    if ("error" in r) {
      this.notice(r.error);
      await this.refresh();
      this.showList();
      return;
    }
    this.showPick(id, r.state);
  }

  /**
   * Opens the list with the picker `state` of row `id` shown, as it was before Enter closed it for
   * the purpose prompt; nothing marked when a new recording replaced its seen list meanwhile.
   * @param {string} id @param {PickState} state
   */
  async openPickWith(id, state) {
    await this.openAsync();
    if (!this.isOpen) return;
    this.viewing = id;
    const asked = ++this.viewAsks;
    const r = await this.pickOf(id);
    if (asked !== this.viewAsks || !this.isOpen) return;
    if ("error" in r) {
      this.notice(r.error);
      this.showList();
      return;
    }
    const same = r.state.description === state.description;
    if (!same) this.notice("a new recording replaced the seen list; nothing is marked");
    // A pending second `r` does not outlast the prompt (decision 65): Enter came in between.
    const kept = { ...state };
    delete kept.confirm;
    this.showPick(id, same ? kept : r.state);
  }

  /**
   * @private
   * @param {string} id @param {PickState} state
   */
  showPick(id, state) {
    const dialog = /** @type {HTMLDialogElement} */ (this.dialog);
    this.pick ??= new ApiRecordPick(this.win, dialog);
    this.viewing = id;
    this.picking = state;
    const query = /** @type {HTMLElement} */ (this.query);
    query.hidden = true;
    /** @type {HTMLElement} */ (query.nextElementSibling).hidden = false;
    /** @type {HTMLElement} */ (this.list).hidden = true;
    if (this.viewList) {
      this.viewList.hidden = true;
      this.viewList.replaceChildren();
    }
    this.heading(this.pick.show(state), PICK_HINT);
  }

  /** @private */
  hidePick() {
    this.picking = null;
    this.pick?.hide();
  }

  /**
   * Reads the rows again, and the view when one is shown, after a key that changed the service.
   * @returns {Promise<void>}
   */
  async reread() {
    if (!this.isOpen) return;
    if (this.viewing === null) {
      await this.refresh();
      return;
    }
    // The rows behind the view are read again too, so that Esc shows the service as it is now
    // (behaviour 56's count after `c`); they are drawn when the list shows again.
    const rows = await this.load();
    this.setRows(rows);
    if (this.viewing === null) {
      this.setItems(rows);
      return;
    }
    const { state } = this;
    if (state) this.state = setPickerItems(state, rows);
    await this.openView(this.viewing);
  }

  /**
   * Reads row `id`'s view and shows it in place of the list, unless the list closed or another
   * view was asked for meanwhile. A row whose service is gone reads the list again.
   * @param {string} id
   */
  async openView(id) {
    this.hidePick();
    const asked = ++this.viewAsks;
    const view = await this.viewOf(id);
    if (asked !== this.viewAsks || !this.isOpen) return;
    if (!view) {
      this.notice("that service is no longer listed; the list is read again");
      await this.refresh();
      return;
    }
    this.showView(id, view);
  }

  /**
   * @private
   * @param {string} id @param {ApiView} view
   */
  showView(id, view) {
    const dialog = /** @type {HTMLDialogElement} */ (this.dialog);
    const doc = this.win.document;
    /** @param {string} tag @param {string} className @param {string} [text] */
    const el = (tag, className, text = "") => {
      const node = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
      node.className = className;
      node.textContent = text;
      return node;
    };
    let lines = this.viewList;
    if (!lines) {
      lines = el("ul", "vimma-api-view");
      // A list of lines that reads only: no option is selected, so no listbox (m7-a11y).
      lines.setAttribute("role", "list");
      lines.tabIndex = -1;
      dialog.append(lines);
      this.viewList = lines;
    }
    lines.setAttribute("aria-label", view.title);
    lines.replaceChildren(
      ...view.lines.map((line) => {
        const li = el("li", `vimma-picker-row${line.problem ? " vimma-picker-problem" : ""}`);
        li.setAttribute("role", "listitem");
        li.append(
          el("span", "vimma-picker-index", line.label),
          el("span", "vimma-picker-title", line.text),
        );
        return li;
      }),
    );
    this.viewing = id;
    this.viewPick = !!view.pick;
    this.heading(view.title, view.hint);
    // A search's query line is the list's, and hides the hint while it shows.
    const query = /** @type {HTMLElement} */ (this.query);
    query.hidden = true;
    /** @type {HTMLElement} */ (query.nextElementSibling).hidden = false;
    /** @type {HTMLElement} */ (this.list).hidden = true;
    lines.hidden = false;
    lines.scrollTop = 0;
    lines.focus();
  }

  /** The list again, as it was, in place of the view. */
  showList() {
    this.hidePick();
    if (this.viewing === null) return;
    this.viewing = null;
    this.viewPick = false;
    this.viewAsks++;
    this.heading(this.look.title, this.look.hint);
    // Emptied, not only hidden: its lines would otherwise be rows of the dialog beside the list's.
    if (this.viewList) {
      this.viewList.hidden = true;
      this.viewList.replaceChildren();
    }
    const list = /** @type {HTMLElement} */ (this.list);
    list.hidden = false;
    // Drawn again from the list's own state: its query, the hint, the selected row.
    if (this.state) this.setItems([...this.state.items]);
    list.focus();
  }

  destroy() {
    super.destroy();
    this.viewList = null;
    this.pick = null;
  }

  /**
   * @private
   * @param {string} title @param {string} hint
   */
  heading(title, hint) {
    const h1 = this.dialog?.querySelector("h1");
    if (h1) h1.textContent = title;
    this.dialog?.setAttribute("aria-label", title);
    const shown = this.dialog?.querySelector(".vimma-picker-hint");
    if (shown) shown.textContent = hint;
  }

  /** @param {{ tabChanged?: boolean }} [options] */
  close(options) {
    this.viewAsks++;
    this.showList();
    super.close(options);
  }
}

/**
 * `:mcp log` (docs/specs/mcp-drive.md D14), and its rows for a filter (docs/specs/agent-apis.md
 * behaviour 62, decision 54): `:mcp log <text>`, `:api log <name>` and `l` in `:api`. The
 * heading and the empty row say the filter, so that a short list is not taken for the whole log.
 */
export class McpLogPicker extends GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {Omit<PickerHost, "items"> & {
   *   items: (filter: import("../core/agent-prompt.mjs").LogFilter | null) => AnyItem[] }} host
   *   items: the log's rows under the filter, newest first
   */
  constructor(win, host) {
    /** @type {import("../core/agent-prompt.mjs").LogFilter | null} */
    let filter = null;
    super(win, { ...host, items: () => host.items(filter) }, MCP_LOG);
    /** @param {import("../core/agent-prompt.mjs").LogFilter | null} next */
    this.setFilter = (next) => {
      filter = next;
    };
  }

  /**
   * Opens the log, the rows of `filter` only when one is given.
   * @param {import("../core/agent-prompt.mjs").LogFilter | null} [filter]
   */
  openWith(filter = null) {
    if (this.isOpen) return;
    this.setFilter(filter);
    const what = !filter
      ? ""
      : "service" in filter
        ? ` of API ${shownName(filter.service)}`
        : ` with "${shownName(filter.text)}"`;
    // The look is read as the dialog is built and as each row is drawn: set before opening.
    this.look = what
      ? { ...MCP_LOG, title: `Agent calls${what}`, empty: `No agent calls${what} since :mcp on.` }
      : MCP_LOG;
    this.open();
    const h1 = this.dialog?.querySelector("h1");
    if (h1) h1.textContent = this.look.title;
    this.dialog?.setAttribute("aria-label", this.look.title);
  }
}

/**
 * The split picker (docs/specs/multiple-splits.md behaviour 7): the shown workspace's splits,
 * read when it opens; a digit or Enter shows one.
 */
export class SplitPicker extends GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {PickerHost} host
   */
  constructor(win, host) {
    super(win, host, SPLITS);
  }
}

/**
 * `:bookmarkopen` and `:bookmarktab` (docs/specs/bookmark-open.md): the host reads the bookmarks
 * and opens it with them and the typed text as its query; `where` is where Enter opens the row.
 */
export class BookmarkPicker extends GotoPicker {
  /**
   * @param {BrowserWindow} win  a browser window
   * @param {Omit<PickerHost, "items" | "activeId">} host
   */
  constructor(win, host) {
    /** @type {AnyItem[]} */
    let rows = [];
    super(win, { ...host, items: () => rows, activeId: () => null }, BOOKMARKS);
    /** @param {AnyItem[]} next */
    this.setRows = (next) => {
      rows = next;
    };
    /** @type {"current" | "tab"} */
    this.where = "current";
    /** @type {BookmarkItem[]} */
    this.rows = [];
    /** @type {{ browser: MozBrowser, uri: string } | null} the page the picker was opened on */
    this.page = null;
  }

  /**
   * The row listed under `id`, for the host's check that it did not change (decision 6).
   * @param {string} id
   */
  row(id) {
    return this.rows.find((r) => r.bookmarkId === id);
  }

  /**
   * @param {BookmarkItem[]} items
   * @param {string} query
   * @param {"current" | "tab"} where
   * @param {{ browser: MozBrowser, uri: string }} page  where a bookmarklet must still run
   */
  openWith(items, query, where, page) {
    if (this.isOpen) return;
    this.setRows(items);
    this.rows = items;
    this.where = where;
    this.page = page;
    this.open({ query });
  }
}
