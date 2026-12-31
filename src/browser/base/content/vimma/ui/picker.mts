/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The `prefix+g` goto picker, which is tab search (specs: docs/specs/m2-picker-rename.md,
// docs/specs/tab-search.md), and the `prefix+w`
// workspace picker (docs/specs/m3-workspaces.md, sub-spec 5). A modal <dialog> in the chrome
// document, as the help overlay. Keys reach it only through VimmaHost (`key`), which consumes
// every one while it is open; the logic is core picker.ts, this only renders it.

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
import { folderViewKey, markedText } from "../core/bookmark-folder.mjs";
import { LAST_TAB_TITLE } from "../core/closelast.mjs";
import { temporaryCountText } from "../core/tempcontainers.mjs";

import type {
  AnyItem,
  AddonOp,
  Match,
  PickerItem,
  PickerState,
  WorkspaceItem,
} from "../core/picker.mjs";
import type { AddonItem } from "../core/addons.mjs";
import type { CommandItem } from "../core/addon-commands.mjs";
import type { LogItem } from "../core/picker.mjs";
import type { PermissionItem, PermissionOp } from "../core/sitepermissions.mjs";
import type { PopupItem } from "../core/popups.mjs";
import type { DownloadItem } from "../core/downloads.mjs";
import type { SplitItem } from "../core/splits.mjs";
import type { BookmarkItem } from "../core/bookmark-open.mjs";
import type { ApiItem, PickState, ViewLine } from "../core/api-list.mjs";
import type { LogFilter } from "../core/agent-prompt.mjs";
import type { AllowanceItem } from "../core/mcp-sites.mjs";
/**
 * `hint`: the keys that act in the view; `pick`: a seen list's or a kept recorded service's, from
 * which PICK_KEY opens the picker of its operations; `kept`: the kept service's
 */
type ApiView = { title: string; lines: ViewLine[]; hint: string; pick?: true; kept?: true };

export const PICKER_ID = "vimma-picker";
export const WORKSPACE_PICKER_ID = "vimma-workspace-picker";
export const ADDON_PICKER_ID = "vimma-addon-picker";
export const COMMAND_PICKER_ID = "vimma-command-picker";
export const MCP_LOG_ID = "vimma-mcp-log";
export const MCP_SITES_ID = "vimma-mcp-sites";
export const MCP_NOTES_ID = "vimma-mcp-notes";
export const MESSAGES_ID = "vimma-messages";
export const PERMISSION_PICKER_ID = "vimma-permission-picker";
export const POPUP_PICKER_ID = "vimma-popup-picker";
export const DOWNLOAD_PICKER_ID = "vimma-downloads-picker";
export const SPLIT_PICKER_ID = "vimma-split-picker";
export const BOOKMARK_PICKER_ID = "vimma-bookmark-picker";
export const API_LIST_ID = "vimma-api-list";
const STYLESHEET = "chrome://browser/skin/vimma/picker.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** windows our stylesheet is loaded into */
const styled: WeakSet<BrowserWindow> = new WeakSet();

interface PickerHost {
  /** what to list, in order */
  items: () => AnyItem[];
  /** selected when the picker opens */
  activeId: () => string | null;
  /** Enter on a row; the picker has closed already */
  select: (id: string) => void;
  /** Enter on a recently closed row; closed already */
  reopen?: (id: string) => void;
  /**
   * `ctrl+x` on an open tab's row (tab search); the picker stays open unless the host closes it,
   * and `listed` lists the rows again once the tab has closed
   */
  closeTab?: (id: string, listed: () => void) => void;
  /** what a refused key says (`ctrl+x` on a pinned tab) */
  refused?: (text: string) => void;
  /**
   * while open: `changed` runs when the rows change outside the picker (tab search: the recently
   * closed list); returns what stops it
   */
  watch?: (changed: () => void) => () => void;
  /** tab search's `[tabs] search_closed = "last"`: a query's closed matches after the open ones */
  closedLast?: () => boolean;
  /** `m` on a workspace row; the picker has closed already */
  move?: (id: string) => void;
  /** an add-on key; the picker stays open */
  addon?: (op: AddonOp, id: string) => void;
  /** a site permission key; the picker stays open */
  permission?: (op: PermissionOp, id: string) => void;
  /** a key on a download row, Enter included; the picker stays open unless the host closes it */
  download?: (key: string, id: string) => void;
  /** a key on a service file's row of `:api list`; the picker stays open unless the host closes it */
  api?: (key: string, id: string) => void;
  /** `d` on a row of `:mcp sites`; the picker stays open */
  allowance?: (id: string) => void;
}

/**
 * A look's row callbacks. Each is given rows of its own picker's kind only (the host's items), so
 * they are method signatures: a look may take the narrower item it gets (PickerItem, AddonItem…).
 */
type LookRows = {
  cells(item: AnyItem): [index: string, right: string];
  heading(item: AnyItem, count: number): string;
  rowClass(item: AnyItem): string;
  swatch(item: AnyItem): string;
  checked(item: AnyItem): boolean | null;
};

/**
 * What one kind of picker shows: its dialog id, heading, hint, and a row's cells after the index.
 */
interface PickerLook {
  id: string;
  title: string;
  listLabel: string;
  hint: string;
  cells: LookRows["cells"];
  /** the list's one row when there are no items */
  empty?: string;
  /** a section's heading, for a picker listed in sections (core sectionOf) other than tab search */
  heading?: LookRows["heading"];
  /** a class for a row */
  rowClass?: LookRows["rowClass"];
  /** a colour shown before the row's index (a CSS value), as `--vimma-picker-swatch` */
  swatch?: LookRows["swatch"];
  /**
   * tab search (docs/specs/tab-search.md): typing from the first key, section headings, a muted
   * cell for workspace, window and markers, host highlights, accessible names and a live count
   */
  tabs?: boolean;
  /**
   * typing from the first key, Esc closes, and only the rows around the selection in the DOM, as
   * tab search, for a list that can be long (bookmarks)
   */
  typeFirst?: boolean;
  /**
   * the hint while `item` is selected, for a picker whose keys depend on the row (`:api`,
   * recorded-apis decision 71)
   */
  rowHint?: (item: AnyItem) => string | undefined;
  /**
   * whether a row is marked, or null while the list has no marks: a marked row is announced as
   * checked (docs/specs/bookmark-folder-open.md behaviour 7)
   */
  checked?: LookRows["checked"];
}

const GOTO: PickerLook = {
  id: PICKER_ID,
  title: "Tabs",
  listLabel: "Tabs",
  hint: "type to search · ctrl+j/k move · Tab section · Enter go · ctrl+x close tab · Esc close",
  cells: (item: PickerItem) => [
    item.closed ? "" : String(item.tabIndex),
    item.closedWindow ? closedWindowText(item.tabCount ?? 0) : hostOf(item.url),
  ],
  tabs: true,
};

function closedWindowText(n: number) {
  return `${n} ${n === 1 ? "tab" : "tabs"}`;
}

/**
 * Tab search's muted cell: workspace (`◇` for the agent's), window, markers (decision 4).
 */
function metaParts(item: PickerItem): { text: string; className: string }[] {
  const parts: { text: string; className: string }[] = [];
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

const WORKSPACES: PickerLook = {
  id: WORKSPACE_PICKER_ID,
  title: "Workspaces",
  listLabel: "Workspaces",
  hint: "j/k move · / search · Enter switch · m move tab here · Esc close",
  cells: (item: WorkspaceItem & { countText?: string }) => {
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

/** The target picker's hint (docs/specs/bookmark-folder-open.md behaviour 9). */
const TARGET_HINT = "j/k move · / search · Enter open here · Esc back";

/** The hint of the picker opened after the window's last tab closed (close-last-tab, 3). */
const LAST_TAB_HINT = "j/k move · / search · Enter go · Esc keep the new tab";

/** docs/specs/addon-manager.md */
const ADDONS: PickerLook = {
  id: ADDON_PICKER_ID,
  title: "Add-ons",
  listLabel: "Add-ons",
  hint: "Enter popup · o options · x on/off · d remove · u update · P private · / search",
  cells: (item: AddonItem) => [item.enabled ? "●" : "○", addonRowText(item)],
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
 */
const COMMANDS: PickerLook = {
  id: COMMAND_PICKER_ID,
  title: "Add-on commands",
  listLabel: "Commands of the enabled add-ons",
  hint: "j/k move · / search · Enter run · Esc close",
  // The name is cut first, so that a long one never hides the mark of a taken shortcut.
  cells: (item: CommandItem) => [
    "",
    [truncate(item.addon, COMMAND_ADDON_WIDTH, "end"), commandRowText(item)]
      .filter(Boolean)
      .join(" · "),
  ],
  empty: "No enabled add-on declares a command.",
};

/** docs/specs/site-permissions.md */
const PERMISSIONS: PickerLook = {
  id: PERMISSION_PICKER_ID,
  title: "Site permissions",
  listLabel: "Site permissions",
  hint: "a allow · b block · r reset · Enter next · / search · Esc close",
  cells: (item: PermissionItem) => [item.set ? "●" : "", item.detail],
};

/** docs/specs/downloads.md: newest first, `active` then `recent`. */
const DOWNLOADS: PickerLook = {
  id: DOWNLOAD_PICKER_ID,
  title: "Downloads",
  listLabel: "Downloads, newest first",
  hint: "o open · O app · t tab · s folder · p pause · c cancel · r retry · d remove · D delete · ! allow · y link · Y path · u page · L all · / search",
  cells: (item: DownloadItem) => [
    item.state,
    [item.detail, item.host, item.ended, item.workspace].filter(Boolean).join(" · "),
  ],
  empty: "No downloads yet.",
  heading: (item: DownloadItem, count) =>
    `${item.section === "active" ? "Active" : "Recent"} · ${count}`,
  // A failed or blocked download's state word is in the error colour, as on the status bar.
  rowClass: (item: DownloadItem) =>
    item.state === "failed" || item.state === "blocked" ? "vimma-picker-problem" : "",
};

/** `:mcp log` (docs/specs/mcp-drive.md D14): newest first, read only. */
export const MCP_LOG: PickerLook = {
  id: MCP_LOG_ID,
  title: "Agent calls",
  listLabel: "Agent calls, newest first",
  hint: "j/k move · / search · Esc close",
  cells: (item: LogItem) => [item.time, item.outcome],
  empty: "No agent calls since :mcp on.",
};

/**
 * `:mcp sites` (docs/specs/agent-browser-parity.md behaviour 14): each connected agent under its
 * name, its grant, its task's sites and the buttons `a` allowed; `d` ends the selected one.
 */
export const MCP_SITES: PickerLook = {
  id: MCP_SITES_ID,
  title: "Agent grants and sites",
  listLabel: "Each connected agent's grant, its task's sites and its allowed buttons",
  hint: "d end · j/k move · / search · Esc close",
  cells: (item: AllowanceItem) => [item.what, item.detail],
  empty: "No agent is connected.",
  heading: (item: AllowanceItem) => item.heading,
};

/**
 * `:mcp notes` (docs/specs/agent-site-notes.md behaviour 11): each site with notes under its
 * name, its number of lines and last use, a row a line as the agent gets it; `d` removes the
 * site's notes.
 */
export const MCP_NOTES: PickerLook = {
  id: MCP_NOTES_ID,
  title: "Agent site notes",
  listLabel: "The notes Vimma keeps for agents, a site at a time, the one used last first",
  hint: "d remove the site's notes · j/k move · / search · Esc close",
  cells: (item: AllowanceItem) => [item.what, item.detail],
  empty: "No site notes.",
  heading: (item: AllowanceItem) => item.heading,
};

/** `:messages` (issue #1686): the window's last notices, newest first. */
export const MESSAGES: PickerLook = {
  id: MESSAGES_ID,
  title: "Messages",
  listLabel: "Notices, newest first",
  hint: "j/k move · / search · Esc close",
  cells: (item: LogItem) => [item.time, item.outcome],
  empty: "No notices in this window yet.",
  rowClass: (item: LogItem) => (item.outcome ? "vimma-picker-problem" : ""),
};

/**
 * `:api` and `:api list` (docs/specs/agent-apis.md decision 60): the service files of apis/, by
 * name, one line each; a file with an error in the error colour. Its keys follow the downloads
 * picker: j/k move, `/` searches, letters act (behaviour 61).
 */
const APIS: PickerLook = {
  id: API_LIST_ID,
  title: "APIs for agents",
  listLabel: "Service files in apis/ and tried services, by name",
  // recorded-apis decision 71: the keys that act on the selected row, from its item.
  hint: API_LIST_HINT,
  rowHint: (item) => ("kind" in item && item.kind === "api" ? item.hint : undefined),
  cells: (item: ApiItem) => [item.state, item.detail],
  empty: "No APIs added. An agent can propose one, or add <name>.toml to the apis folder.",
  // Behaviour 64: the stored tokens that no service uses, after the services, under a heading.
  heading: (item: ApiItem, count) =>
    item.section === "tokens" ? `Tokens without a service · ${count}` : "",
  rowClass: (item: ApiItem) => (item.state === "error" ? "vimma-picker-problem" : ""),
};

/** docs/specs/popup-blocked.md: the pop-up blocked bar's options. */
const POPUPS: PickerLook = {
  id: POPUP_PICKER_ID,
  title: "Blocked pop-ups",
  listLabel: "Blocked pop-ups on this page",
  hint: "j/k move · / search · Enter run · Esc close",
  cells: (item: PopupItem) => ["", item.detail],
};

/**
 * docs/specs/bookmark-open.md decision 4: every bookmark, its folders and host on the right (a
 * bookmarklet says so instead of showing its script).
 */
const BOOKMARKS: PickerLook = {
  id: BOOKMARK_PICKER_ID,
  title: "Bookmarks",
  listLabel: "Bookmarks",
  hint: "type to search · ctrl+j/k move · Enter open · Esc close",
  cells: (item: BookmarkItem) => ["", item.detail],
  typeFirst: true,
};

/** The folder view's keys (docs/specs/bookmark-folder-open.md behaviours 4, 5 and 8). */
const FOLDER_HINT =
  "type to search · ctrl+space mark · ctrl+a all · Enter open · ctrl+o open in workspace";

/**
 * docs/specs/multiple-splits.md decision 12: the workspace's splits, each with its colour, its
 * label, the panes' titles and its pane count; a digit shows that split.
 */
const SPLITS: PickerLook = {
  id: SPLIT_PICKER_ID,
  title: "Splits",
  listLabel: "Splits in this workspace",
  hint: "1-9 or Enter show · j/k move · / search · Esc close",
  cells: (item: SplitItem) => [
    item.label,
    `${item.paneCount} panes${item.active ? " · shown" : ""}`,
  ],
  swatch: (item: SplitItem) => `var(--vimma-split-${item.number})`,
};

/**
 * The host of a URL, or the URL itself when it has none (about:, data:).
 */
function hostOf(url: string) {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export class GotoPicker {
  declare win: BrowserWindow;
  declare host: PickerHost;
  declare look: PickerLook;
  declare dialog: HTMLDialogElement | null;
  declare query: HTMLElement | null;
  declare list: HTMLElement | null;
  declare state: PickerState | null;
  /** focused before open; close() falls back if it is gone */
  declare opener: Element | null;
  /** tab search's live count */
  declare count: HTMLElement | null;
  /** the query the live count was last said for */
  declare counted: string | null;
  /** stops the host's watch (PickerHost.watch) while open */
  declare unwatch: (() => void) | null;

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: PickerHost, look: PickerLook = GOTO) {
    this.win = win;
    this.host = host;
    this.look = look;
    this.dialog = null;
    this.query = null;
    this.list = null;
    this.state = null;
    this.opener = null;
    this.count = null;
    this.counted = null;
    this.unwatch = null;
  }

  get isOpen() {
    return !!this.dialog?.open;
  }

  /**
   * @param options  tab search's query already typed (`:tabsearch text`)
   */
  open({ query = "" }: { query?: string } = {}) {
    if (this.isOpen) return;
    this.opener = Services.focus.focusedElement;
    const dialog = this.dialog ?? this.build();
    this.counted = null;
    this.state = openPicker(this.openingItems(), {
      activeId: this.openingId(),
      ...(this.look.tabs || this.look.typeFirst ? { typeFirst: true, query } : {}),
      ...(this.host.closedLast?.() ? { closedLast: true } : {}),
    });
    this.render();
    dialog.showModal();
    this.unwatch = this.host.watch?.(() => this.relist()) ?? null;
    // The list, not the dialog: aria-activedescendant names the active row only while the
    // element carrying it has focus (m7-a11y).
    (this.list as HTMLElement).focus();
  }

  /**
   * One key, as formatKey writes it.
   */
  key(key: string) {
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
    if (effect?.type === "closeTab") this.host.closeTab?.(effect.id, () => this.relist());
    if (effect?.type === "refuse") this.host.refused?.(effect.text);
    if (effect?.type === "move") {
      const moving = this.moving();
      this.close();
      moving(effect.id);
    }
    if (effect?.type === "addon") this.host.addon?.(effect.op, effect.id);
    if (effect?.type === "permission") this.host.permission?.(effect.op, effect.id);
    if (effect?.type === "download") this.host.download?.(effect.key, effect.id);
    if (effect?.type === "api") this.host.api?.(effect.key, effect.id);
    if (effect?.type === "allowance") this.host.allowance?.(effect.id);
  }

  /**
   * New rows while open (an add-on toggled); the selected row stays selected if it survives.
   */
  setItems(items: AnyItem[]) {
    if (!this.state) return;
    this.state = setPickerItems(this.state, items);
    this.render();
  }

  /** The host's rows again, while open (a tab closed from the list). */
  relist() {
    if (this.isOpen) this.setItems(this.host.items());
  }

  /**
   * As HelpOverlay.close: focus returns where it was, or to the selected browser when the tab
   * changed underneath or that element is gone.
   */
  close({ tabChanged = false }: { tabChanged?: boolean } = {}) {
    if (!this.isOpen) return;
    // At once: the dialog's close event is a queued task, which a closing window may never run.
    this.unwatch?.();
    this.unwatch = null;
    (this.dialog as HTMLDialogElement).close();
    this.state = null;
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

  /**
   * What `m` on a workspace row runs, taken before close() resets the picker.
   */
  moving(): (id: string) => void {
    return (id) => this.host.move?.(id);
  }

  /**
   * What Enter on a row runs, taken before close() resets the picker.
   */
  selecting(): (id: string) => void {
    return (id) => this.host.select(id);
  }

  /** The items to open with. */
  openingItems(): AnyItem[] {
    return this.host.items();
  }

  /** The item selected at first. */
  openingId(): string | null {
    return this.host.activeId();
  }

  /** Close and remove the dialog (VimmaHost.uninit). */
  destroy() {
    this.close();
    this.dialog?.remove();
    this.dialog = this.query = this.list = this.count = null;
  }

  protected render() {
    const state = this.state as PickerState;
    const doc = this.win.document;
    const query = this.query as HTMLElement;
    const searching = state.mode === "search" || state.query !== "";
    query.textContent = searching ? `/${state.query}` : "";
    query.hidden = !searching;
    // Tab search is always typing: its hint stays (it names the keys that move).
    const typing = !!(this.look.tabs || this.look.typeFirst);
    (query.nextElementSibling as HTMLElement).hidden = searching && !typing;

    const el = (tag: string, className: string, text = "") => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
      node.className = className;
      node.textContent = text;
      return node;
    };
    /**
     * `text` with `ranges` marked, into `node`.
     */
    const marked = (node: HTMLElement, text: string, ranges: [number, number][]) => {
      let at = 0;
      for (const [start, end] of ranges) {
        node.append(text.slice(at, start));
        node.append(el("mark", "", text.slice(start, end)));
        at = end;
      }
      node.append(text.slice(at));
      return node;
    };
    const list = this.list as HTMLElement;
    const tabs = !!this.look.tabs;
    const { start, end } = typing
      ? rowRange(state.matches.length, state.selected)
      : { start: 0, end: state.matches.length };
    // Section headings in the grouped view (blank query): not options, so j/k and screen readers
    // skip them; each option's name carries its section instead (tab-search decision 11).
    const grouped = (tabs || !!this.look.heading) && !state.query.trim();
    const sizes: Map<string, number> = new Map();
    if (grouped) {
      for (const m of state.matches) {
        const key = sectionOf(m.item);
        sizes.set(key, (sizes.get(key) ?? 0) + 1);
      }
    }
    const nodes: HTMLElement[] = [];
    const more = (text: string) => {
      const li = el("li", "vimma-picker-more", text);
      li.setAttribute("role", "none");
      nodes.push(li);
    };
    if (start > 0) more(`… ${start} more above`);
    // rowRange keeps start within the matches, so with start > 0 the row above it exists.
    let section = start > 0 ? sectionOf((state.matches[start - 1] as Match).item) : null;
    for (let i = start; i < end; i++) {
      const m = state.matches[i] as Match;
      if (grouped && sectionOf(m.item) !== section) {
        section = sectionOf(m.item);
        const count = sizes.get(section) ?? 0;
        const text = this.look.heading
          ? this.look.heading(m.item, count)
          : sectionHeading(m.item as PickerItem, count);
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
      const checked = this.look.checked?.(m.item) ?? null;
      if (checked !== null) row.setAttribute("aria-checked", String(checked));
      if (checked) row.classList.add("vimma-picker-marked");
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
        const item = m.item as PickerItem;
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
          .map(([a, b]) => [a - at, b - at] as [number, number])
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
      const hint = query.nextElementSibling as HTMLElement;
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

  private build(): HTMLDialogElement {
    const doc = this.win.document;
    if (!styled.has(this.win)) {
      this.win.windowUtils.loadSheetUsingURIString(STYLESHEET, this.win.windowUtils.AUTHOR_SHEET);
      styled.add(this.win);
    }
    const el = (tag: string) => doc.createElementNS(HTML_NS, tag) as HTMLElement;

    const dialog = el("dialog") as HTMLDialogElement;
    dialog.id = this.look.id;
    dialog.className = "vimma-picker";
    dialog.tabIndex = -1;
    dialog.setAttribute("aria-label", this.look.title);
    dialog.setAttribute("aria-modal", "true");
    // However the dialog closes, the host's watch ends with it.
    dialog.addEventListener("close", () => {
      this.unwatch?.();
      this.unwatch = null;
    });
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
  /** the side-panel row's tab while opened for one */
  declare row: Element | null;
  /** Its rows and Enter while opened after the window's last tab closed. */
  declare lastTab: { rows: WorkspaceItem[]; choose: (id: string) => void } | null;
  /**
   * While opened to choose where a set of bookmarks opens (docs/specs/bookmark-folder-open.md
   * behaviour 9): its rows, Enter, and what Esc returns to.
   */
  declare target: {
    rows: WorkspaceItem[];
    choose: (id: string) => void;
    back: () => void;
  } | null;

  /**
   * @param win  a browser window
   */
  constructor(
    win: BrowserWindow,
    host: PickerHost & { moveRow?: (tab: Element, id: string) => void },
  ) {
    super(win, host, WORKSPACES);
    this.row = null;
    this.lastTab = null;
    this.target = null;
  }

  /**
   * `[tabs] close_last = "picker"` (docs/specs/close-last-tab.md, behaviour 3): the window's last
   * tab has closed; `rows` are where to go on, the first one selected. Esc leaves the new tab.
   * @param choose  Enter on a row; the picker has closed already
   */
  openLastTab(rows: WorkspaceItem[], choose: (id: string) => void) {
    if (this.isOpen) this.close();
    this.lastTab = { rows, choose };
    this.open();
    this.#heading(LAST_TAB_TITLE, LAST_TAB_HINT);
  }

  /**
   * The target picker (docs/specs/bookmark-folder-open.md behaviour 9): `rows` are where a set
   * can open, the current workspace first selected; Enter runs `choose`, Esc closes and runs
   * `back` (the view or the panel again, with its marks), `m` does nothing.
   */
  openTarget(rows: WorkspaceItem[], title: string, choose: (id: string) => void, back: () => void) {
    if (this.isOpen) this.close();
    this.target = { rows, choose, back };
    this.open();
    this.#heading(title, TARGET_HINT);
  }

  override openingItems() {
    return this.target?.rows ?? this.lastTab?.rows ?? super.openingItems();
  }

  override openingId() {
    return this.lastTab ? null : super.openingId();
  }

  override selecting(): (id: string) => void {
    return this.target?.choose ?? this.lastTab?.choose ?? super.selecting();
  }

  /**
   * @param tab  the tab to move
   * @param title  its title, for the heading
   */
  openFor(tab: Element, title: string) {
    if (this.isOpen) return;
    this.open();
    this.row = tab;
    this.#heading(`Move "${title}" to`, "j/k move · / search · Enter move here · Esc close");
  }

  /**
   * Opened for a row, Enter and `m` both mean "move it here": Enter must not switch workspace.
   */
  override key(key: string) {
    // After the last tab closed, `m` has no tab to move but the new one (behaviour 3); a set
    // has no tab to move either.
    if ((this.lastTab || this.target) && key === "m") return;
    const target = this.target;
    if (target && this.state?.mode === "browse" && (key === "esc" || key === "q")) {
      this.close();
      target.back();
      return;
    }
    super.key(this.row && key === "enter" ? "m" : key);
  }

  override moving(): (id: string) => void {
    const row = this.row;
    if (!row) return super.moving();
    const host = this.host as { moveRow?: (tab: Element, id: string) => void };
    return (id) => host.moveRow?.(row, id);
  }

  override close(options?: { tabChanged?: boolean }) {
    if (this.row || this.lastTab || this.target) {
      this.row = null;
      this.lastTab = null;
      this.target = null;
      this.#heading(WORKSPACES.title, WORKSPACES.hint);
    }
    super.close(options);
  }

  #heading(title: string, hint: string) {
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
  declare load: () => Promise<AnyItem[]>;
  declare refuse: (rows: AnyItem[]) => string | null;
  declare notice: (text: string) => void;
  declare hint: (() => string | null) | null;
  declare setRows: (next: AnyItem[]) => void;
  /** while the rows load for open() */
  declare opening: Promise<void> | null;

  /**
   * @param win  a browser window
   * @param host  refuse: why the loaded rows do not open the picker, said through `notice`
   *   instead; hint: the hint line, read at each open (null: the look's)
   */
  constructor(
    win: BrowserWindow,
    host: Omit<PickerHost, "items" | "activeId"> & {
      load: () => Promise<AnyItem[]>;
      refuse?: (rows: AnyItem[]) => string | null;
      notice?: (text: string) => void;
      hint?: () => string | null;
    },
    look: PickerLook = ADDONS,
  ) {
    let rows: AnyItem[] = [];
    super(win, { ...host, items: () => rows, activeId: () => null }, look);
    this.load = host.load;
    this.refuse = host.refuse ?? (() => null);
    this.notice = host.notice ?? (() => {});
    this.hint = host.hint ?? null;
    this.setRows = (next: AnyItem[]) => {
      rows = next;
    };
    this.opening = null;
  }

  /**
   * Opens once the rows are in. Resolves when it is open (or did not open).
   */
  openAsync(): Promise<void> {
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

  override open() {
    this.openAsync().catch((e) => console.error("vimma: add-on picker", e));
  }

  /**
   * Reloads the rows while open (after `x`, `shift+p`, `u`).
   */
  async refresh(): Promise<void> {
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
  declare setRows: (next: AnyItem[]) => void;

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: Omit<PickerHost, "items" | "activeId">) {
    let rows: AnyItem[] = [];
    super(win, { ...host, items: () => rows, activeId: () => null }, COMMANDS);
    this.setRows = (next: AnyItem[]) => {
      rows = next;
    };
  }

  /**
   * Opens with these rows; open already, it keeps its own.
   */
  openWith(rows: AnyItem[]) {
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
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: PickerHost) {
    super(win, host, PERMISSIONS);
  }

  openWithTitle(title: string) {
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
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: ConstructorParameters<typeof AddonPicker>[1]) {
    super(win, host, POPUPS);
  }
}

/**
 * `prefix+d` / `:downloads` (docs/specs/downloads.md): the window's downloads, read when it
 * opens and kept live by the host while it is open (`update`); `closed` lets the host stop
 * listening.
 */
export class DownloadPicker extends AddonPicker {
  declare closed: () => void;

  /**
   * @param win  a browser window
   */
  constructor(
    win: BrowserWindow,
    host: ConstructorParameters<typeof AddonPicker>[1] & { closed?: () => void },
  ) {
    super(win, host, DOWNLOADS);
    this.closed = host.closed ?? (() => {});
  }

  /**
   * New rows while open: progress, a new download, a state change.
   */
  update(rows: AnyItem[]) {
    this.setRows(rows);
    if (this.isOpen) this.setItems(rows);
  }

  override close(options?: { tabChanged?: boolean }) {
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
  declare viewOf: (id: string) => Promise<ApiView | null>;
  declare pickOf: (id: string) => Promise<{ state: PickState } | { error: string }>;
  declare keepPicked: (
    id: string,
    keep: { name: string; only: string[]; readOps: string[] },
    state: PickState,
  ) => void;
  /** Whether the view shown is a seen list's, from which `p` opens the picker. */
  declare viewPick: boolean;
  /** the picker shown in place of the view */
  declare picking: PickState | null;
  declare pick: ApiRecordPick | null;
  /**
   * The picker's last key while it is held down: VimmaHost passes the key without its
   * event, so a key up says that the next press is a fresh one (decision 65).
   */
  declare heldKey: string | null;
  /** the row whose view is shown in place of the list */
  declare viewing: string | null;
  /** Bumped by each view asked for and by close, so that a view read late is not shown. */
  declare viewAsks: number;
  declare viewList: HTMLElement | null;
  /** the row openAt selects as the list opens */
  declare selectOnOpen: string | null;

  /**
   * @param win  a browser window
   * @param host  view: the row's view, read when it is opened, null when its service is gone;
   *   pick: the picker of a seen list's row, nothing marked; keep: Enter in the picker, with
   *   what is marked and the picker as it was
   */
  constructor(
    win: BrowserWindow,
    host: ConstructorParameters<typeof AddonPicker>[1] & {
      view?: (id: string) => Promise<ApiView | null>;
      pick?: (id: string) => Promise<{ state: PickState } | { error: string }>;
      keep?: (
        id: string,
        keep: { name: string; only: string[]; readOps: string[] },
        state: PickState,
      ) => void;
    },
  ) {
    super(win, host, APIS);
    this.viewOf = host.view ?? (async () => null);
    this.pickOf = host.pick ?? (async () => ({ error: "no picker here" }));
    this.keepPicked = host.keep ?? (() => {});
    this.viewPick = false;
    this.picking = null;
    this.pick = null;
    this.heldKey = null;
    win.addEventListener("keyup", () => (this.heldKey = null), true);
    this.viewing = null;
    this.viewAsks = 0;
    this.viewList = null;
    this.selectOnOpen = null;
  }

  /**
   * Opens the list with row `id` selected, as it was before a key closed it for a question
   * (behaviour 61); the first row when that row is gone.
   */
  openAt(id: string) {
    this.selectOnOpen = id;
    this.open();
  }

  override openingId(): string | null {
    const id = this.selectOnOpen;
    this.selectOnOpen = null;
    return id;
  }

  override key(key: string) {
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
   * @param repeat  the key is held, not pressed afresh
   */
  private pickKey(id: string, state: PickState, key: string, repeat: boolean) {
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
   */
  async openPick(id: string) {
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
   */
  async openPickWith(id: string, state: PickState) {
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

  private showPick(id: string, state: PickState) {
    const dialog = this.dialog as HTMLDialogElement;
    this.pick ??= new ApiRecordPick(this.win, dialog);
    this.viewing = id;
    this.picking = state;
    const query = this.query as HTMLElement;
    query.hidden = true;
    (query.nextElementSibling as HTMLElement).hidden = false;
    (this.list as HTMLElement).hidden = true;
    if (this.viewList) {
      this.viewList.hidden = true;
      this.viewList.replaceChildren();
    }
    this.heading(this.pick.show(state), PICK_HINT);
  }

  private hidePick() {
    this.picking = null;
    this.pick?.hide();
  }

  /**
   * Reads the rows again, and the view when one is shown, after a key that changed the service.
   */
  async reread(): Promise<void> {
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
   */
  async openView(id: string) {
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

  private showView(id: string, view: ApiView) {
    const dialog = this.dialog as HTMLDialogElement;
    const doc = this.win.document;
    const el = (tag: string, className: string, text = "") => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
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
    const query = this.query as HTMLElement;
    query.hidden = true;
    (query.nextElementSibling as HTMLElement).hidden = false;
    (this.list as HTMLElement).hidden = true;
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
    const list = this.list as HTMLElement;
    list.hidden = false;
    // Drawn again from the list's own state: its query, the hint, the selected row.
    if (this.state) this.setItems([...this.state.items]);
    list.focus();
  }

  override destroy() {
    super.destroy();
    this.viewList = null;
    this.pick = null;
  }

  private heading(title: string, hint: string) {
    const h1 = this.dialog?.querySelector("h1");
    if (h1) h1.textContent = title;
    this.dialog?.setAttribute("aria-label", title);
    const shown = this.dialog?.querySelector(".vimma-picker-hint");
    if (shown) shown.textContent = hint;
  }

  override close(options?: { tabChanged?: boolean }) {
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
  declare setFilter: (next: LogFilter | null) => void;

  /**
   * @param win  a browser window
   * @param host  items: the log's rows under the filter, newest first
   */
  constructor(
    win: BrowserWindow,
    host: Omit<PickerHost, "items"> & { items: (filter: LogFilter | null) => AnyItem[] },
  ) {
    let filter: LogFilter | null = null;
    super(win, { ...host, items: () => host.items(filter) }, MCP_LOG);
    this.setFilter = (next: LogFilter | null) => {
      filter = next;
    };
  }

  /**
   * Opens the log, the rows of `filter` only when one is given.
   */
  openWith(filter: LogFilter | null = null) {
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
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: PickerHost) {
    super(win, host, SPLITS);
  }
}

/**
 * `:bookmarkopen` and `:bookmarktab` (docs/specs/bookmark-open.md): the host reads the bookmarks
 * and opens it with them and the typed text as its query; `where` is where Enter opens the row.
 */
export class BookmarkPicker extends GotoPicker {
  declare setRows: (next: AnyItem[]) => void;
  declare where: "current" | "tab";
  declare rows: BookmarkItem[];
  /** the page the picker was opened on */
  declare page: { browser: MozBrowser; uri: string } | null;
  /** what Enter does with the row's guid in place of opening it: `:drop`'s (drop.md) */
  declare choose: ((id: string) => void) | null;
  /** the folder view's marks, by guid; null in the other bookmark pickers */
  declare marks: ReadonlySet<string> | null;
  /** the folder view's Enter with marks: the marked rows in tree order, and the view's query */
  declare onSet: ((rows: BookmarkItem[], marks: ReadonlySet<string>, query: string) => void) | null;
  /** the folder view's ctrl+o: the marked rows, or the selected one, and the view's marks and query */
  declare onTarget:
    ((rows: BookmarkItem[], marks: ReadonlySet<string>, query: string) => void) | null;
  /** the head's `3 marked` */
  declare marked: HTMLElement | null;

  /**
   * @param win  a browser window
   */
  constructor(win: BrowserWindow, host: Omit<PickerHost, "items" | "activeId">) {
    let rows: AnyItem[] = [];
    super(win, { ...host, items: () => rows, activeId: () => null }, BOOKMARKS);
    this.setRows = (next: AnyItem[]) => {
      rows = next;
    };
    this.where = "current";
    this.rows = [];
    this.page = null;
    this.choose = null;
    this.marks = null;
    this.onSet = null;
    this.onTarget = null;
    this.marked = null;
  }

  /**
   * The folder view's `ctrl+space`, `ctrl+a`, `ctrl+o` and Enter with marks
   * (docs/specs/bookmark-folder-open.md behaviours 5, 8 and 9); every other key, and every key of
   * the other bookmark pickers, is the picker's (behaviour 19).
   */
  override key(key: string) {
    const marks = this.marks;
    const own = ["ctrl+space", "ctrl+a", "ctrl+o", "enter"];
    if (!marks || !this.state || !own.includes(key)) {
      super.key(key);
      return;
    }
    const next = folderViewKey(this.state, marks, key);
    if (next.effect?.type === "openSet" || next.effect?.type === "target") {
      const ids = new Set(next.effect.ids);
      const rows = this.rows.filter((r) => ids.has(r.bookmarkId));
      const run = next.effect.type === "openSet" ? this.onSet : this.onTarget;
      const query = this.state.query;
      this.close();
      run?.(rows, marks, query);
      return;
    }
    if (next.effect) {
      super.key(key);
      return;
    }
    this.marks = next.marks;
    this.state = next.state;
    this.render();
  }

  protected override render() {
    super.render();
    const header = this.dialog?.querySelector("header");
    if (!header) return;
    if (!this.marked) {
      // Said as it changes, as tab search's live count is.
      const span = this.win.document.createElementNS(HTML_NS, "span") as HTMLElement;
      span.className = "vimma-picker-marks";
      span.setAttribute("role", "status");
      span.setAttribute("aria-live", "polite");
      header.querySelector("h1")?.after(span);
      this.marked = span;
    }
    const text = markedText(this.marks?.size ?? 0);
    this.marked.textContent = text;
    this.marked.hidden = !text;
  }

  /** Enter's action, `choose` when the opener gave one. */
  override selecting(): (id: string) => void {
    return this.choose ?? super.selecting();
  }

  /**
   * The row listed under `id`, for the host's check that it did not change (decision 6).
   */
  row(id: string) {
    return this.rows.find((r) => r.bookmarkId === id);
  }

  /**
   * @param page  where a bookmarklet must still run
   * @param choose  what Enter does with the row's guid, in place of opening it
   * @param title  the heading, `Bookmarks: <folder>` for `:bookmarkfolder`
   *   (docs/specs/bookmark-folder-open.md behaviour 1)
   * @param folder  the folder view's marks, what its Enter with marks runs and what its ctrl+o
   *   runs (behaviours 5, 8 and 9)
   */
  openWith(
    items: BookmarkItem[],
    query: string,
    where: "current" | "tab",
    page: { browser: MozBrowser; uri: string },
    choose: ((id: string) => void) | null = null,
    title: string = BOOKMARKS.title,
    folder: {
      marks: ReadonlySet<string>;
      onSet: (rows: BookmarkItem[], marks: ReadonlySet<string>, query: string) => void;
      onTarget: (rows: BookmarkItem[], marks: ReadonlySet<string>, query: string) => void;
    } | null = null,
  ) {
    if (this.isOpen) return;
    this.setRows(items);
    this.rows = items;
    this.where = where;
    this.page = page;
    this.choose = choose;
    this.marks = folder?.marks ?? null;
    this.onSet = folder?.onSet ?? null;
    this.onTarget = folder?.onTarget ?? null;
    // The look is read as the dialog is built: set before opening, and the built heading after.
    this.look = folder
      ? {
          ...BOOKMARKS,
          title,
          hint: FOLDER_HINT,
          cells: (item: BookmarkItem) => [this.marks?.has(item.bookmarkId) ? "●" : "", item.detail],
          checked: (item: BookmarkItem) =>
            this.marks?.size ? this.marks.has(item.bookmarkId) : null,
        }
      : title === BOOKMARKS.title
        ? BOOKMARKS
        : { ...BOOKMARKS, title };
    this.open({ query });
    const h1 = this.dialog?.querySelector("h1");
    if (h1) h1.textContent = title;
    const hint = this.dialog?.querySelector(".vimma-picker-hint");
    if (hint) hint.textContent = this.look.hint;
    this.dialog?.setAttribute("aria-label", title);
  }
}
