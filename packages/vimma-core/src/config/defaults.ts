/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Default configuration, as the object a TOML parser would produce from defaults.toml.
 * packages/vimma-core/defaults.toml is generated from this (npm run gen-docs).
 */

import { DEFAULT_HINT_CHARS } from "../page/hints.ts";
import { PANES_MAX_DEFAULT, PANES_MAX_LIMIT } from "../panes/panes.ts";
import { MAX_SPLITS_DEFAULT, MAX_SPLITS_LIMIT } from "../panes/splits.ts";
import { MAIN_SIZE_DEFAULT } from "../panes/layouts.ts";
import {
  DEFAULT_THEME_NAME,
  FONT_SIZE_DEFAULT,
  LOGO_TEXT_KEY,
  SPLIT_OVERRIDE_KEYS,
  THEME_COLOR_KEYS,
} from "./theme.ts";
import { SCROLL_STEP_DEFAULT, SCROLL_STEP_MAX, SCROLL_STEP_MIN } from "../page/scroll.ts";
import { SLEEP_AFTER } from "../workspaces/tabsleep.ts";
import { CLOSE_LAST_DEFAULT } from "../workspaces/closelast.ts";
import { NEW_TAB_PLACE_DEFAULT } from "../workspaces/tabs.ts";
import { TAB_SEARCH_CLOSED_DEFAULT } from "../ui/tabsearch-closed.ts";
import { API_RATE, LOAD_RATE, OPEN_RATE } from "../agent/agent.ts";
import { SAVE_MAX_CHARS } from "../agent/agent-save.ts";
import { MAX_TABS } from "../agent/agent-owners.ts";
import { NOTICE_BASE_MS } from "../ui/notice.ts";
import type { InsertSiteMode } from "../keys/editable.ts";
import type { CloseLast } from "../workspaces/closelast.ts";
import type { NewTabPlace } from "../workspaces/tabs.ts";
import type { TabSearchClosed } from "../ui/tabsearch-closed.ts";
import type { DownloadNotify } from "../ui/downloads.ts";
import type { ProgressSetting } from "../ui/load-progress.ts";
import type { BookmarksToolbarSetting } from "../ui/bookmarks-toolbar.ts";

export type TabLineSetting = "off" | "always" | "auto";

/**
 * `[files] text_extensions` by default (docs/specs/local-text-files.md behaviour 8, decision 5):
 * text formats that the desktop's MIME database types as something Firefox does not show, and a
 * few that have no entry there today but may elsewhere.
 */
export const TEXT_EXTENSIONS_DEFAULT = Object.freeze([
  "toml",
  "yaml",
  "yml",
  "ini",
  "conf",
  "cfg",
  "env",
  "lock",
  "json5",
  "jsonc",
  "sql",
  "rb",
  "pl",
  "pm",
  "php",
  "fish",
  "nu",
  "ps1",
  "bat",
  "cmd",
  "m4",
  "desktop",
  "ts",
  "mts",
  "cts",
  "tsx",
  "jsx",
  "dart",
  "srt",
]);

/** `[ui] tabline`'s words (docs/specs/tab-line.md decision 3). */
export const TABLINE_SETTINGS = Object.freeze<TabLineSetting[]>(["off", "always", "auto"]);

/**
 * `[statusbar] show`'s words (docs/specs/statusbar-hide.md behaviour 1 and decision 1): the bar
 * always takes the window's last line, or it leaves the layout and shows over the page only when
 * it has something to say. No word hides it for good (decision 3).
 */
export const STATUSBAR_SHOW_SETTINGS = Object.freeze(["always", "auto"] as const);
export type StatusbarShowSetting = (typeof STATUSBAR_SHOW_SETTINGS)[number];

/** `[ui] tabline_width`, the columns of one tab's name (docs/specs/tab-line.md decision 4). */
export const TABLINE_WIDTH = Object.freeze({ min: 4, max: 60, default: 14 });
/**
 * `[ui] tabline_width`'s value: the columns of each name, or "auto", where the names share the
 * line's free width and never get fewer columns than the default (issue #2844).
 */
export type TabLineWidth = number | "auto";

export type UnbindTable = { all?: boolean } & Record<string, string[] | "all" | boolean>;

export type UserConfig = {
  keys?: Record<string, string | string[]>;
  modal?: { leader?: string; timeout_ms?: number } & Record<string, unknown>;
  /**
   * `[unbind]`: per mode, default keys removed, or `"all"` for every default of that mode; `all`
   * removes every default in every mode (docs/specs/unbind-all.md)
   */
  unbind?: UnbindTable;
  /**
   * `[addons.keys]`: keys for an add-on's popup or one of its commands, by `<id>` or
   * `<id>/<command>` (docs/specs/keyboard-logins.md behaviour 12)
   */
  addons?: { keys?: Record<string, string | string[]> };
  /** `[commands]`: a name for a command line (docs/specs/command-chains.md behaviour 13) */
  commands?: Record<string, string>;
  /** ignored: older files carry it (spec m5-core-config-and-theme) */
  schema?: unknown;
  workspaces?: Record<string, WorkspaceInput>;
  theme?: ThemeInput;
  panes?: {
    max?: number;
    max_splits?: number;
    layout?: "dwindle" | "manual";
    main_size?: number;
    new_tab?: "alone" | "pane";
  };
  /**
   * per-site insert mode, keys the page keeps (docs/specs/site-unbind.md), whether its tabs
   * may sleep (docs/specs/tab-sleep.md) and their colour (docs/specs/tab-colors.md)
   */
  sites?: Record<
    string,
    { insert?: InsertSiteMode; unbind?: string[]; sleep?: boolean; tab_color?: string }
  >;
  /**
   * minutes a tab stays loaded unseen, and whether Firefox unloads tabs when memory runs low
   * (docs/specs/tab-sleep.md); what closing a window's last tab does
   * (docs/specs/close-last-tab.md); where tab search lists recently closed tabs
   * (docs/specs/tab-search.md, decision 3); where a new tab goes in the tab line
   * (docs/specs/new-tab-place.md)
   */
  tabs?: {
    sleep_after?: number;
    sleep_on_low_memory?: boolean;
    close_last?: CloseLast;
    search_closed?: TabSearchClosed;
    new_tab?: NewTabPlace;
  };
  /** `[[routes]]` (workspace-routing) */
  routes?: Record<string, string>[];
  /** `[[tab_rules]]` (docs/specs/tab-colors.md); unknown, since tab-rules.ts checks each rule */
  tab_rules?: unknown;
  /** where links from other programs that no rule matches open (docs/specs/app-routes.md) */
  routing?: { default_workspace?: string };
  /** Firefox's own shortcuts that are off (docs/specs/key-handling-batch.md) */
  firefox?: { disable?: "all" | readonly string[]; enable?: readonly string[] };
  /**
   * the bookmarks panel's root (docs/specs/bookmarks.md) and who may run bookmarklets
   * (docs/specs/bookmarklets.md)
   */
  bookmarks?: {
    root?: "workspace" | "toolbar" | "all";
    bookmarklets?: "none" | "user" | "agent";
    write_back?: "all" | "vimma" | "none";
  };
  /** the side panel's and bookmarks panel's row numbers (docs/specs/side-panel-counts.md) */
  panel?: { numbers?: "absolute" | "relative" | "hybrid" };
  /**
   * how far j, k, h and l scroll, in CSS pixels (docs/specs/m1-actor-insert-scroll.md,
   * "Follow-up: scroll step")
   */
  scroll?: { step?: number };
  /** where the private workspace is shown (docs/specs/private-swap.md) */
  private?: { placement?: "swap" | "window" };
  /** update checks (docs/specs/m6a-updater.md) and the release notes page after an update
   * (docs/specs/whats-new.md) */
  updates?: {
    check?: boolean;
    release_notes?: boolean;
    /** the older name of `release_notes`, still read (docs/specs/whats-new.md, decision 17) */
    whats_new?: boolean;
  };
  /**
   * Firefox's toolbar at startup (docs/specs/toolbar-toggle.md), its Bookmarks Toolbar
   * (docs/specs/bookmarks-toolbar-hidden.md) and Vimma's outline beside a PDF
   * (docs/specs/pdf-mode.md decision 19), the tab line (docs/specs/tab-line.md), how long a
   * notice stays (docs/specs/m2-tab-keys.md, Since changed), and where the hidden toolbar's
   * address bar opens (docs/specs/urlbar-position.md)
   */
  ui?: {
    toolbar?: "shown" | "hidden";
    bookmarks_toolbar?: BookmarksToolbarSetting;
    pdf_outline?: "shown" | "hidden";
    tabline?: TabLineSetting;
    tabline_width?: TabLineWidth;
    tabline_mouse?: boolean;
    notice_ms?: number;
    urlbar_position?: "top" | "center" | "bottom";
  };
  /**
   * saving and filling saved logins, Firefox's `signon.rememberSignons` and
   * `signon.autofillForms` (docs/specs/password-storage.md), and the password manager the login
   * key uses with the command it runs there (docs/specs/keyboard-logins.md behaviours 2 and 7)
   */
  passwords?: { save?: boolean; fill_on_load?: boolean; manager?: string; fill_command?: string };
  /**
   * whether the status bar keeps its tab and title while the tab line is drawn
   * (docs/specs/tab-line.md decision 16), and what it shows of a page load's progress
   * (docs/specs/statusbar-load-progress.md behaviour 1)
   */
  statusbar?: { tab?: boolean; progress?: ProgressSetting; show?: StatusbarShowSetting };
  /**
   * the notice when a download ends, and the desktop notification while Vimma is not in use
   * (docs/specs/download-notifications.md decisions 8, 10 and 11)
   */
  downloads?: { notice?: boolean; notify?: DownloadNotify };
  /**
   * the extensions whose local files open as text in the tab, `file:` addresses only
   * (docs/specs/local-text-files.md behaviour 6)
   */
  files?: { text_extensions?: string[] };
  /** AI agents and the agent workspace (docs/specs/vimma-mcp.md) */
  mcp?: {
    enabled?: boolean;
    workspace?: string;
    ask_timeout?: number;
    grant_minutes?: number;
    grant_max_minutes?: number;
    max_read_chars?: number;
    notify?: boolean;
    download_dir?: string;
    download_max_mb?: number;
    clamav_max_age_days?: number;
    open_per_minute?: number;
    load_per_minute?: number;
    max_tabs?: number;
    ask?: string;
    api_per_minute?: number;
    api_propose?: string;
    save_max_chars?: number;
    record_max_minutes?: number;
    record_max_requests?: number;
    recorded_reads_per_day?: number;
    recorded_writes_per_day?: number;
    sites?: string[];
  };
  /** the default search engine and `@alias` keywords (docs/specs/search-engines.md) */
  search?: { default?: string; aliases?: Record<string, string> };
  /**
   * the built-in agent (docs/specs/builtin-agent.md), checked field by field by config.ts before
   * it is resolved
   */
  agent?: Record<string, unknown>;
};

export type WorkspaceInput = {
  color?: string;
  icon?: string;
  home?: string;
  autofill?: boolean;
};

export type ThemeInput = {
  source?: "omarchy" | "file";
  /** the built-in palette: "vimma" */
  name?: string;
  /** the built-in palette's variant */
  appearance?: "system" | "dark" | "light";
  font?: string;
  /** CSS pixels; the TOML parser gives a bigint */
  font_size?: number | bigint;
  /** CSS pixels; left out, the link-hint labels follow font_size */
  hint_font_size?: number | bigint;
  colors?: Record<string, string>;
};

/**
 * Herdr's default keymap (https://herdr.dev/docs/keyboard/), plus vimma's own global chords and
 * Firefox's own keys as Vimma bindings (docs/specs/firefox-keys.md: the inventory's a and b rows
 * in FIREFOX_SHORTCUTS, which a test keeps in step with this table).
 */
const keys = {
  prefix: "ctrl+b",
  show_keybinds: ["prefix+?"],
  new_tab: ["prefix+c", "ctrl+t"],
  // The prefix's n, p and digits step between views, where a split is one stop; the other tab
  // keys count each pane as a tab (docs/specs/next-view.md decisions 11 and 13).
  next_view: ["prefix+n"],
  previous_view: ["prefix+p"],
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [`select_view_${i + 1}`, [`prefix+${i + 1}`]]),
  ),
  next_tab: ["ctrl+tab", "ctrl+pagedown"],
  previous_tab: ["ctrl+shift+tab", "ctrl+pageup"],
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [
      `select_tab_${i + 1}`,
      // Firefox's alt+1..8 (Linux); its alt+9 is the last tab.
      i < 8 ? [`alt+${i + 1}`] : [],
    ]),
  ),
  rename_tab: ["prefix+shift+t"],
  close_tab: ["prefix+shift+x", "ctrl+f4"],
  select_last_tab: ["alt+9"],
  // tmux's prefix ; (last-pane): a pane of a split is a tab, so it covers last-window too.
  alternate_tab: ["prefix+;"],
  move_tab_left: ["ctrl+shift+pageup"],
  move_tab_right: ["ctrl+shift+pagedown"],
  restore_tab: ["ctrl+shift+t"],
  split_vertical: ["prefix+v"],
  split_horizontal: ["prefix+minus"],
  focus_pane_left: ["prefix+h"],
  focus_pane_down: ["prefix+j"],
  focus_pane_up: ["prefix+k"],
  focus_pane_right: ["prefix+l"],
  swap_pane_left: ["prefix+shift+h"],
  swap_pane_down: ["prefix+shift+j"],
  swap_pane_up: ["prefix+shift+k"],
  swap_pane_right: ["prefix+shift+l"],
  zoom: ["prefix+z"],
  // docs/specs/zoom-next-pane.md design decision 11: zoom_previous has no default key.
  zoom_next: ["prefix+shift+z"],
  // tmux's break-pane key, and the x of its kill-pane: the tab stays open with both.
  break_pane: ["prefix+!", "prefix+x"],
  resize_mode: ["prefix+r"],
  // docs/specs/tiling-layouts.md: tmux's split-window on enter, next-layout on space.
  new_pane: ["prefix+enter"],
  next_layout: ["prefix+space"],
  // docs/specs/multiple-splits.md decision 13: S for splits, next to w for workspaces.
  split_picker: ["prefix+shift+s"],
  next_workspace: ["prefix+)"],
  previous_workspace: ["prefix+("],
  // tmux's last session; prefix+ctrl+6 for layouts where ^ is a dead key (Finnish, German).
  last_workspace: ["prefix+^", "prefix+ctrl+6"],
  workspace_picker: ["prefix+w"],
  new_workspace: ["prefix+shift+n"],
  rename_workspace: ["prefix+shift+w"],
  close_workspace: ["prefix+shift+d"],
  // docs/specs/private-workspace.md: ctrl+shift+p is Firefox's "New Private Window", done
  // Vimma's way (go to the one private workspace, or open it).
  private_workspace: ["prefix+shift+p", "ctrl+shift+p"],
  // docs/specs/temporary-containers.md decision 14 (since changed): t for temporary, a pane
  // beside the signed-in page, its main use; temporary_tab (`:tmp`) has no default key.
  temporary_pane: ["prefix+t"],
  goto_picker: ["prefix+g", "ctrl+shift+a"],
  // docs/specs/live-grep.md decision 2: prefix+f is the find group, Telescope's <leader>fg.
  live_grep: ["prefix+f g"],
  toggle_sidebar: ["prefix+b"],
  // docs/specs/toolbar-toggle.md: u for URL bar; tmux leaves it free.
  toggle_toolbar: ["prefix+u"],
  history_back: ["alt+left"],
  history_forward: ["alt+right"],
  reload: ["f5", "ctrl+r"],
  focus_urlbar: ["ctrl+l", "alt+d"],
  find_next: ["ctrl+g", "f3"],
  find_previous: ["ctrl+shift+g", "shift+f3"],
  // docs/specs/page-suggestions.md decision 7: next to prefix+c (new tab); ctrl+n is insert
  // mode's suggestion key, and a window opened while typing is disruptive.
  new_window: ["prefix+shift+c"],
  close_window: ["ctrl+shift+w"],
  restore_window: ["ctrl+shift+n"],
  quit: ["ctrl+q"],
  reload_hard: ["ctrl+f5", "ctrl+shift+r"],
  go_home: ["alt+home"],
  page_zoom_in: ["ctrl+plus", "ctrl+="],
  page_zoom_out: ["ctrl+minus", "ctrl+_"],
  page_zoom_reset: ["ctrl+0"],
  toggle_fullscreen: ["f11"],
  save_page: ["ctrl+s"],
  print_page: ["ctrl+p"],
  downloads: ["ctrl+shift+y"],
  addons_manager: ["ctrl+shift+f"],
  history_library: ["ctrl+shift+h"],
  bookmarks_library: ["ctrl+shift+o"],
  mute_tab: ["ctrl+m"],
  picture_in_picture: ["ctrl+}"],
  reader_view: ["ctrl+alt+r"],
  screenshot: ["ctrl+shift+s"],
  clear_history: ["ctrl+shift+delete"],
  web_search: ["ctrl+j"],
  about_processes: ["shift+esc"],
  bookmark_all_tabs: ["ctrl+shift+d"],
  toggle_bookmarks_toolbar: ["ctrl+shift+b"],
  open_tabs_sidebar: ["ctrl+alt+u"],
  toggle_firefox_sidebar: ["ctrl+alt+z"],
  switch_text_direction: ["ctrl+shift+x"],
  caret_browsing: ["f7"],
  find_forward: ["ctrl+f"],
  devtools: ["ctrl+shift+i", "f12"],
  browser_toolbox: ["ctrl+alt+shift+i"],
  browser_console: ["ctrl+shift+j"],
  responsive_design: ["ctrl+shift+m"],
  devtools_inspector: ["ctrl+shift+c"],
  devtools_console: ["ctrl+shift+k"],
  devtools_debugger: ["ctrl+shift+z"],
  devtools_network: ["ctrl+shift+e"],
  devtools_style_editor: ["shift+f7"],
  devtools_performance: ["shift+f5"],
  devtools_storage: ["shift+f9"],
  devtools_accessibility: ["shift+f12"],
  toggle_bookmarks: ["prefix+shift+b"],
  add_bookmark: ["prefix+a"],
  agent_prompt: ["prefix+shift+a"],
  agent_chat: ["prefix+i"],
  copy_mode: ["prefix+["],
  addon_picker: ["prefix+e"],
  // docs/specs/keyboard-logins.md decision 14: s for sign in, in every mode, since the caret is
  // often already in the login field; gl in [modal.normal] is the shorter way.
  login_fill: ["prefix+s"],
  // docs/specs/downloads.md decision 2: the feature's initial, beside the other pickers.
  downloads_picker: ["prefix+d"],
};

/**
 * The default keys that differ on macOS (docs/specs/macos-build.md decision 29): Firefox's macOS
 * chords where Linux's are `alt` chords, since Option types characters on a Mac (Option+1 is
 * `¡`) or moves the caret by word (Option+left), so those keydowns never reach a binding.
 * engine/browser/base/content/browser-sets.inc.xhtml, Firefox 159: goBackKb / goForwardKb are
 * accel+arrow on XP_MACOSX (lines 228-231), goBackKb2 / goForwardKb2 accel+[ and accel+] on
 * XP_UNIX, macOS included (232-235), focusURLBar accel+L without the alt+D twin (146-151), and
 * key_selectTab1..8 / key_selectLastTab accel+1..9 outside XP_GNOME (382-396). goHome stays
 * alt+home (236): Option+Home types nothing. Every other key is Linux's on both.
 */
export const MAC_KEYS: Readonly<Record<string, string[]>> = Object.freeze({
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [`select_tab_${i + 1}`, [`meta+${i + 1}`]]),
  ),
  select_last_tab: ["meta+9"],
  history_back: ["meta+left", "meta+["],
  history_forward: ["meta+right", "meta+]"],
  focus_urlbar: ["ctrl+l", "meta+l"],
});

/**
 * The default `[keys]` of a platform: Linux's, with MAC_KEYS on macOS.
 */
export function defaultKeys({ mac = false }: { mac?: boolean } = {}): Readonly<
  Record<string, string | string[]>
> {
  return mac ? MAC_MERGED : keys;
}

/**
 * zathura's keys that the PDF viewer leaves to Vimma's meaning (docs/specs/pdf-mode.md decision
 * 21), as `[modal.pdf]` lines: config.toml shows them commented out, for those who want zathura's.
 */
export const ZATHURA_PDF_KEYS: Readonly<Record<string, string>> = Object.freeze({
  d: "pdf.dual_page",
  r: "pdf.rotate",
  H: "pdf.page_top",
  L: "pdf.page_bottom",
  P: "pdf.page_top",
  F: "hint.show_target",
  "<C-f>": "pdf.screen_down",
  "<F5>": "pdf.presentation",
});

const modal = {
  leader: " ",
  timeout_ms: 800,
  hint_chars: DEFAULT_HINT_CHARS,
  // Letters type a hint's label; "text" filters by the targets' text (hint-text-filter).
  hint_filter: "label",
  // ctrl+w, ctrl+u, ctrl+h edit text fields as in Vim's insert mode (key-handling-batch).
  insert_editing: true,
  normal: {
    j: "scroll.down",
    k: "scroll.up",
    h: "scroll.left",
    l: "scroll.right",
    d: "scroll.half_down",
    u: "scroll.half_up",
    "<C-d>": "scroll.half_down",
    "<C-u>": "scroll.half_up",
    "<C-e>": "scroll.down",
    "<C-y>": "scroll.up",
    gg: "scroll.top",
    G: "scroll.bottom",
    gs: "scroll.area_next",
    gS: "scroll.area_prev",
    H: "history.back",
    L: "history.forward",
    "<C-o>": "history.back",
    "<C-i>": "history.forward",
    // Firefox's Unix back / forward; in a text field they do nothing (firefox-keys Q2).
    "<C-[>": "history.back",
    "<C-]>": "history.forward",
    // Firefox's stop, after the page had Esc (firefox-keys decision 7): Esc still leaves insert
    // mode, closes dialogs and cancels a pending key first.
    "<Esc>": "page.stop",
    r: "page.reload",
    f: "hint.follow",
    // f follows links and F focuses text blocks; background-tab hints sit beside gf
    // (element-focus decision 2).
    F: "hint.element",
    gF: "hint.follow_new_tab",
    // docs/specs/hover.md decision 14: beside the other g keys, easier to type than ;h.
    gh: "hint.hover",
    "/": "find.forward",
    "?": "find.backward",
    n: "find.next",
    N: "find.previous",
    i: "mode.insert",
    I: "urlbar.focus",
    // Vim's v and V: copy mode with a selection begun (issue #2748); ctrl+b [ is caret only.
    v: "mode.visual_select",
    V: "mode.visual_line",
    ":": "command.open",
    t: "tab.new",
    x: "tab.close",
    gt: "tab.next",
    gT: "tab.previous",
    // docs/specs/tab-line.md decision 12: Vim's "go to buffer", beside gt.
    gb: "tabline.hint",
    b: "goto.picker",
    // Workspaces as Vim buffers: the alternate (ctrl+6 where ^ is a dead key), unimpaired's ]w.
    "<C-^>": "workspace.last",
    "<C-6>": "workspace.last",
    "]w": "workspace.next",
    "[w": "workspace.previous",
    // unimpaired's quickfix keys over the last live grep's results (live-grep decision 8).
    "]q": "grep.next",
    "[q": "grep.previous",
    // The workspace's splits, as ]w / [w step workspaces (multiple-splits decision 13).
    "]s": "pane.next_split",
    "[s": "pane.previous_split",
    yy: "page.yank_url",
    // docs/specs/copy-link-url.md decisions 11, 14 and 15: the focused link, in every mode.
    gy: "link.yank",
    p: "page.open_clipboard",
    P: "page.open_clipboard_new_tab",
    gi: "page.focus_input",
    // docs/specs/keyboard-logins.md decision 14: the login key, beside gi.
    gl: "login.fill",
    gu: "page.url_up",
    gU: "page.url_root",
    gf: "page.view_source",
    "<C-w>h": "pane.focus_left",
    "<C-w>j": "pane.focus_down",
    "<C-w>k": "pane.focus_up",
    "<C-w>l": "pane.focus_right",
    "<C-w>H": "pane.swap_left",
    "<C-w>J": "pane.swap_down",
    "<C-w>K": "pane.swap_up",
    "<C-w>L": "pane.swap_right",
    "<C-w>o": "pane.zoom",
    "<C-w><": "pane.resize_narrower",
    "<C-w>>": "pane.resize_wider",
    "<C-w>+": "pane.resize_taller",
    "<C-w>-": "pane.resize_shorter",
  },
  // docs/specs/pdf-mode.md: zathura's keys in the PDF viewer, only on the keys normal mode leaves
  // free (decision 21), so that every Vimma key does the same in a PDF as on a page. gg and G
  // still go to the top and the bottom; in a PDF their count is a page (decision 6). zathura's
  // d, r, H, L, P, F, ctrl+f and F5 are commands there, and ZATHURA_PDF_KEYS puts them back.
  pdf: {
    J: "pdf.next_page",
    K: "pdf.previous_page",
    gg: "pdf.first_page",
    G: "pdf.last_page",
    "+": "pdf.zoom_in",
    zi: "pdf.zoom_in",
    zI: "pdf.zoom_in",
    "-": "pdf.zoom_out",
    zo: "pdf.zoom_out",
    zO: "pdf.zoom_out",
    "=": "pdf.zoom_set",
    zz: "pdf.zoom_set",
    zZ: "pdf.zoom_set",
    z0: "pdf.zoom_set",
    a: "pdf.fit_page",
    s: "pdf.fit_width",
    D: "pdf.first_page_alone",
    w: "pdf.single_page",
    R: "page.reload",
    Y: "page.yank_url",
    // The outline panel (decision 10); shift+Tab still moves focus through pdf.js's toolbar.
    "<Tab>": "pdf.outline",
    // Marks (decision 11) and zathura's c, which copies a link's target (decision 16).
    m: "pdf.mark_set",
    "'": "pdf.mark_go",
    c: "hint.copy_target",
  },
  // Vim's insert-mode completion keys, in a page's suggestion list (page-suggestions), and
  // ctrl+j and ctrl+k beside them, the keys of most pickers' lists (issue #1261). Outside a list
  // ctrl+j stays the field's Enter and ctrl+k the page's.
  insert: {
    "<Esc>": "mode.normal",
    "<C-n>": "page.suggestion_next",
    "<C-p>": "page.suggestion_prev",
    "<C-j>": "page.suggestion_next",
    "<C-k>": "page.suggestion_prev",
  },
  visual: {
    "<Esc>": "mode.normal",
    h: "caret.left",
    j: "caret.down",
    k: "caret.up",
    l: "caret.right",
    w: "caret.word_forward",
    b: "caret.word_backward",
    0: "caret.line_start",
    $: "caret.line_end",
    gg: "caret.top",
    G: "caret.bottom",
    e: "caret.word_end",
    ge: "caret.word_end_backward",
    W: "caret.bigword_forward",
    B: "caret.bigword_backward",
    E: "caret.bigword_end",
    "^": "caret.first_nonblank",
    "{": "caret.paragraph_backward",
    "}": "caret.paragraph_forward",
    f: "caret.find_forward",
    F: "caret.find_backward",
    t: "caret.till_forward",
    T: "caret.till_backward",
    ";": "caret.find_repeat",
    ",": "caret.find_repeat_reverse",
    v: "selection.toggle",
    V: "selection.line",
    o: "selection.swap",
    iw: "selection.inner_word",
    aw: "selection.a_word",
    ip: "selection.inner_block",
    ap: "selection.a_block",
    y: "selection.yank",
    Y: "selection.yank_lines",
    gy: "link.yank",
    I: "urlbar.focus",
  },
  // Vim's command-line ctrl+n and ctrl+p: Down and Up on the `:` line, through its completion
  // list or history (issue #2518). Not ctrl+j, which is the line's Enter (key-handling-batch § 2).
  command: {
    "<Esc>": "command.cancel",
    "<C-n>": "page.suggestion_next",
    "<C-p>": "page.suggestion_prev",
  },
  hint: { "<Esc>": "hint.cancel" },
  // A focused text block (docs/specs/element-focus.md decision 7): v and V select it in copy
  // mode, y copies it, + and - grow and shrink the focus, j and k move it, F picks another.
  element: {
    "<Esc>": "mode.normal",
    v: "element.visual",
    V: "element.visual_line",
    y: "element.yank",
    gy: "link.yank",
    "+": "element.parent",
    "-": "element.child",
    j: "element.next",
    k: "element.prev",
    F: "hint.element",
  },
  help: { "<Esc>": "help.close", "/": "help.filter", q: "help.close" },
  panel: {
    // A digit is a count (docs/specs/side-panel-counts.md decision 1): `4j`, `12G`, `4 Enter`.
    j: "panel.down",
    "<Down>": "panel.down",
    k: "panel.up",
    "<Up>": "panel.up",
    gg: "panel.first",
    G: "panel.last",
    "<C-d>": "panel.half_down",
    "<C-u>": "panel.half_up",
    "<CR>": "panel.open",
    "<Esc>": "panel.close",
    // The selected tab; the panel stays open on the next row (key-handling-batch). The bookmarks
    // panel shares the mode and ignores it (d deletes there).
    x: "panel.close_tab",
    // Marks for Enter to show together (m4-side-panel-multiselect), ranger's keys; in the
    // bookmarks panel, marks for Enter, t and w to open together (bookmark-folder-open).
    "<Space>": "panel.mark",
    V: "panel.visual",
    // The row's tab to a workspace chosen in the workspace picker, as `m` there moves the
    // selected tab (m3-workspaces); in the bookmarks panel the bookmark to a folder.
    m: "panel.move",
    // The highlighted tab, or the marked ones, to sleep (docs/specs/tab-sleep.md decision 15):
    // it reads as "zzz". Nothing in the bookmarks panel.
    z: "panel.sleep",
    // Closes the panel, then focuses the address bar (as I does in normal mode).
    I: "urlbar.focus",
    // The bookmarks panel (docs/specs/bookmarks.md), neo-tree's keys; nothing in the tabs panel.
    h: "bookmarks.collapse",
    l: "bookmarks.expand",
    t: "bookmarks.open_tab",
    // The marked bookmarks, or the highlighted one or folder, in a workspace chosen in the
    // workspace picker (docs/specs/bookmark-folder-open.md decision 7): "workspace".
    w: "bookmarks.open_in_workspace",
    s: "bookmarks.open_vsplit",
    S: "bookmarks.open_hsplit",
    a: "bookmarks.add",
    A: "bookmarks.add_folder",
    r: "bookmarks.rename",
    d: "bookmarks.delete",
    y: "bookmarks.yank",
    "/": "bookmarks.filter",
  },
  // The PDF viewer's outline panel (docs/specs/pdf-mode.md decision 10): zathura's index keys,
  // and `/` for Vimma's filter, where the arrow keys move. No ctrl chord Vimma leaves to Firefox
  // elsewhere (ctrl+p, ctrl+j, ctrl+c): a chord bound in any mode turns Firefox's key off in every
  // tab (firefox-keys decision 2), and these would stop print and copy.
  index: {
    j: "index.down",
    "<Down>": "index.down",
    k: "index.up",
    "<Up>": "index.up",
    l: "index.expand",
    zo: "index.expand",
    h: "index.collapse",
    zc: "index.collapse",
    zO: "index.expand_subtree",
    zC: "index.collapse_subtree",
    L: "index.expand_all",
    zR: "index.expand_all",
    H: "index.collapse_all",
    zM: "index.collapse_all",
    gg: "index.first",
    G: "index.last",
    "<C-d>": "index.half_down",
    "<C-u>": "index.half_up",
    "<CR>": "index.follow",
    "<Space>": "index.follow",
    "<Tab>": "index.close",
    "<Esc>": "index.close",
    "<C-[>": "index.close",
    q: "index.close",
    "/": "index.filter",
  },
  // ctrl+b r (m4-split-panes sub-spec 5, ADR-014): each key moves the focused pane's divider a
  // step; a count repeats it (3l).
  resize: {
    h: "pane.resize_narrower",
    l: "pane.resize_wider",
    j: "pane.resize_taller",
    k: "pane.resize_shorter",
    "<Left>": "pane.resize_narrower",
    "<Right>": "pane.resize_wider",
    "<Down>": "pane.resize_taller",
    "<Up>": "pane.resize_shorter",
    "<lt>": "pane.resize_narrower",
    ">": "pane.resize_wider",
    "+": "pane.resize_taller",
    "-": "pane.resize_shorter",
    "<Esc>": "pane.resize_exit",
    "<CR>": "pane.resize_exit",
    q: "pane.resize_exit",
  },
};

/** keys with MAC_KEYS over it, in keys' order. */
const MAC_MERGED = Object.freeze({ ...keys, ...MAC_KEYS });

/** Values a `[workspaces.<name>]` table takes for keys it leaves out. */
export const WORKSPACE_DEFAULTS = Object.freeze({ color: "gray", icon: "circle", autofill: true });

const theme: ThemeInput = {
  source: "omarchy",
  name: DEFAULT_THEME_NAME,
  font: "monospace",
  font_size: FONT_SIZE_DEFAULT,
  colors: {},
};

export const DEFAULT_CONFIG: Readonly<UserConfig> = Object.freeze<UserConfig>({
  keys,
  modal,
  unbind: {},
  commands: {},
  workspaces: {},
  theme,
  panes: {
    max: PANES_MAX_DEFAULT,
    max_splits: MAX_SPLITS_DEFAULT,
    layout: "dwindle",
    main_size: MAIN_SIZE_DEFAULT * 100,
    new_tab: "alone",
  },
  sites: {},
  firefox: { disable: "all", enable: [] },
  bookmarks: {
    root: "workspace",
    bookmarklets: "none",
    write_back: "all",
  },
  panel: { numbers: "absolute" },
  scroll: { step: SCROLL_STEP_DEFAULT },
  private: { placement: "swap" },
  ui: {
    // Hidden since 19 Nov 2026 (docs/specs/toolbar-toggle.md decision 3): the status bar carries
    // the site and its security cues (decision 12). branding's vimma.ui.toolbar.hidden agrees.
    toolbar: "hidden",
    pdf_outline: "shown",
    // "auto" since 20 Nov 2026 (docs/specs/tab-line.md decision 3): a lone tab's window keeps
    // its row, and a second tab shows the line. ui/tabline.mts falls back to it too.
    tabline: "auto",
    tabline_width: TABLINE_WIDTH.default,
    // Off: the line reacts to no press until asked (docs/specs/tab-line-mouse.md decision 1).
    tabline_mouse: false,
    notice_ms: NOTICE_BASE_MS.default,
    // Top: where a browser user looks for the address bar (docs/specs/urlbar-position.md
    // decision 2).
    urlbar_position: "top",
  },
  statusbar: { tab: true, progress: "off", show: "always" },
  // Decision 11: no file name, since a notification can show on a lock screen.
  downloads: { notice: true, notify: "plain" },
  files: { text_extensions: [...TEXT_EXTENSIONS_DEFAULT] },
  passwords: { save: true, fill_on_load: true, manager: "auto", fill_command: "" },
  updates: { check: true, release_notes: true },
  // docs/specs/vimma-mcp.md, decision 26. No `enabled`: left out, `:mcp on|off` decides.
  mcp: {
    workspace: "agent",
    ask_timeout: 50,
    grant_minutes: 0,
    grant_max_minutes: 480,
    max_read_chars: 200000,
    notify: true,
    // `<downloads>`: the system's downloads folder (XDG_DOWNLOAD_DIR on Linux), not a fixed
    // `~/Downloads` (#1984).
    download_dir: "<downloads>/vimma-agent",
    download_max_mb: 200,
    clamav_max_age_days: 7,
    // vimma-mcp decision 46: agent-open's two rates, from the agent gate's own defaults.
    open_per_minute: OPEN_RATE.max,
    load_per_minute: LOAD_RATE.max,
    // docs/specs/agent-one-question.md decision 16: the tabs one agent session may hold open.
    max_tabs: MAX_TABS.default,
    // docs/specs/agent-one-question.md decision 9: one question when a task starts.
    ask: "start",
    // docs/specs/agent-apis.md decision 17 and behaviour 22.
    api_per_minute: API_RATE.max,
    api_propose: "ask",
    // docs/specs/agent-export.md decision 17: the most characters one vimma_save file holds.
    save_max_chars: SAVE_MAX_CHARS.default,
    // docs/specs/recorded-apis.md behaviour 34: the caps of a recording and of a recorded
    // service's day.
    record_max_minutes: 30,
    record_max_requests: 1000,
    recorded_reads_per_day: 1000,
    recorded_writes_per_day: 200,
    // docs/specs/agent-browser-parity.md P24: none, so every new site asks until the user lists it.
    sites: [],
  },
});

const tomlString = (s: string) => JSON.stringify(s);

// Stryker disable next-line Regex: tomlKey gets action names, which are word characters alone
const tomlKey = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k));

function tomlValue(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(", ")}]`;
  // Stryker disable next-line ConditionalExpression: JSON.stringify writes a default's numbers and booleans as String() does
  if (typeof v === "string") return tomlString(v);
  return String(v);
}

/**
 * One line of the annotated file: a setting written as its default (`code`) with a note on what
 * it takes and what changing it does; a commented example (`example`) for a key with no default;
 * or a note alone (no `code`).
 */
export type RefLine = { code?: string; note?: string; example?: boolean };

/** `[files] text_extensions`' note, in the file and in the reference. */
const TEXT_EXTENSIONS_NOTE =
  "extensions without the dot; a list here replaces this one, [] turns it off";

/** formatConfigTemplate comments every setting out, so a line of this file may take 98 columns. */
const REF_WIDTH = 98;
/** Notes start here at the latest, so that one long value does not push a table's notes right. */
const NOTE_COLUMN_MAX = 32;

/**
 * `text` in lines of at most `width` characters, broken between words.
 */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
}

/**
 * Lines with their notes after the values, lined up, as people write a config file.
 */
function annotate(entries: RefLine[]): string[] {
  const code = (e: RefLine) => (e.example ? `# ${e.code}` : `${e.code}`);
  // A setting counts 2 columns more: the template comments it out, and its note keeps its column.
  const widths = entries
    .filter((e) => e.code !== undefined && e.note)
    .map((e) => code(e).length + (e.example ? 0 : 2));
  const column = Math.min(NOTE_COLUMN_MAX, Math.max(0, ...widths) + 2);
  return entries.flatMap((e) => {
    if (e.code === undefined) return wrap(e.note ?? "", REF_WIDTH - 2).map((l) => `# ${l}`);
    if (!e.note) return [code(e)];
    const line = `${code(e).padEnd(Math.max(column, code(e).length + 2))}# ${e.note}`;
    // One short line per setting: a longer note is a mistake here, not something to wrap.
    // Stryker disable next-line ConditionalExpression: a guard for whoever adds a setting; no line of the file is that long
    if (line.length > REF_WIDTH)
      // Stryker disable next-line StringLiteral,CallExpression: the guard above never throws for the file as it is
      throw new Error(`defaults.toml: over ${REF_WIDTH} columns: ${line}`);
    return [line];
  });
}

/**
 * A setting at its default.
 */
const set = (key: string, value: unknown, note: string): RefLine => ({
  code: `${key} = ${tomlValue(value)}`,
  note,
});

/**
 * A commented example: a key without a default, or a table that is not there by default.
 */
const example = (code: string, note?: string): RefLine => ({ code, note, example: true });

const say = (note: string): RefLine => ({ note });

/**
 * What each `[theme.colors]` palette key colours, for the reference (colors.toml's names), with an
 * example near the dark built-in palette's colour. No example starts with three digits: the
 * reference's check reads `#` and three digits as an issue number.
 */
const THEME_COLOR_NOTES: Readonly<Record<string, readonly [string, string]>> = {
  mode: ["dark", '"dark" or "light": keeps the palette so, over [theme] appearance'],
  accent: ["#2cf5d2", "focus rings, the NORMAL badge, matched letters, the logo's V"],
  selection: ["#1a3a36", "a selected row in pickers, the command line and the panel"],
  muted: ["#2a4444", "borders, and the gap between split panes"],
  background: ["#0a1213", "the side panel, the start page and Firefox's pages"],
  dark_background: ["#0a0e0f", "the status bar, command line, pickers and notices"],
  darker_background: ["#0a0b0c", "the darkest surface; no Vimma surface uses it"],
  lighter_background: ["#0e1b1c", "a raised surface; no Vimma surface uses it"],
  foreground: ["#c2d6d3", "text"],
  dark_foreground: ["#7f9a96", "secondary text, such as a sleeping tab"],
  light_foreground: ["#dbeae8", "light text; no Vimma surface uses it"],
  bright_foreground: ["#f5fffd", "emphasised text: the page title, a selected row"],
  red: ["#ff6b6b", "terminal red; errors, the prefix badge"],
  yellow: ["#f2c94c", "terminal yellow; warnings, COMMAND badge, Omarchy's link hints"],
  orange: ["#f59e5b", "terminal orange; the HINT badge"],
  green: ["#9be37a", "terminal green; success, the INSERT badge"],
  cyan: ["#5cc8f0", "terminal cyan; the HELP badge"],
  blue: ["#7b9cf5", "terminal blue; the PANEL badge"],
  magenta: ["#ff4fb8", "terminal magenta; link hints (built-in palette), VISUAL badge"],
  brown: ["#a67c52", "terminal brown; the RESIZE badge"],
  bright_red: ["#ff8f8f", "terminal bright red; no Vimma surface uses it"],
  bright_yellow: ["#ffdd7a", "terminal bright yellow; no Vimma surface uses it"],
  bright_green: ["#c0f29e", "terminal bright green; a temporary tab's marker"],
  bright_cyan: ["#9af2e2", "terminal bright cyan; no Vimma surface uses it"],
  bright_blue: ["#a9c0ff", "terminal bright blue; the INDEX badge"],
  bright_magenta: ["#c79bf0", "terminal bright magenta; the ELEMENT badge"],
  [LOGO_TEXT_KEY]: ["#8a8a8a", 'the logo\'s "imma"; unset: white on dark, text color on light'],
  hint_background: ["#1e3a8a", "link-hint labels; unset: magenta (built-in) or yellow (Omarchy)"],
  hint_text: ["#ffffff", "link-hint letters, as given; unset: picked to read on the label"],
  hint_typed: ["#f2c94c", "the hint letters typed so far (underlined); unset: as hint_text"],
};

/**
 * Every key `[theme.colors]` accepts, as commented examples: the palette's keys, the split
 * colours, the logo's letters, then the link hints'.
 */
function themeColorLines(): RefLine[] {
  return THEME_COLOR_KEYS.map((key) => {
    const split = SPLIT_OVERRIDE_KEYS.indexOf(key);
    if (split >= 0) {
      return example(`${key} = "#ff8800"`, `split ${split + 1}'s color in the panel and picker`);
    }
    const entry = THEME_COLOR_NOTES[key];
    // A key added to THEME_COLOR_KEYS without a line here would go undocumented.
    // Stryker disable next-line ConditionalExpression,StringLiteral,CallExpression: a guard for whoever adds a key; every key has its note
    if (!entry) throw new Error(`defaults.toml: no note for [theme.colors] ${key}`);
    return example(`${key} = "${entry[0]}"`, entry[1]);
  });
}

/**
 * `[keys]` and `[modal]` with every default binding (`full`), or with one of each for the guide.
 */
function keymapLines(full: boolean): { keys: string[]; modal: string[] } {
  const keyLines = [
    "[keys]",
    ...annotate([
      set("prefix", keys.prefix, "the prefix: prefix+c means ctrl+b, then c"),
      full
        ? say("Each action's keys, in place of its defaults; ctrl+b ? lists every action by name.")
        : set(
            "new_tab",
            keys.new_tab,
            "an action's keys, in place of its defaults; ctrl+b ? lists all",
          ),
    ]),
  ];
  if (full) {
    for (const [name, value] of Object.entries(keys)) {
      if (name !== "prefix") keyLines.push(`${tomlKey(name)} = ${tomlValue(value)}`);
    }
    keyLines.push(
      "# On macOS these default to Firefox's macOS keys instead, since Option types characters:",
    );
    for (const [name, value] of Object.entries(MAC_KEYS)) {
      keyLines.push(`# ${tomlKey(name)} = ${tomlValue(value)}`);
    }
  }
  const modalLines = [
    "[modal]",
    ...annotate([
      set(
        "leader",
        modal.leader,
        'what <leader> means in bindings such as "<leader>ff" (" " is space)',
      ),
      set(
        "timeout_ms",
        modal.timeout_ms,
        "how long a sequence like gg waits for its next key (0–10000 ms)",
      ),
      set(
        "hint_chars",
        modal.hint_chars,
        "link-hint letters, the first ones most used (2 or more, no capitals)",
      ),
      set(
        "hint_filter",
        modal.hint_filter,
        '"text": letters filter hints by their text, numbers pick',
      ),
      set(
        "insert_editing",
        modal.insert_editing,
        "in text fields ctrl+w, ctrl+u, ctrl+h delete; ctrl+j, ctrl+m: Enter",
      ),
    ]),
    "",
    "# Bindings by mode, in angle-bracket notation (<C-d> is ctrl+d): normal, insert, visual,",
    "# command, hint, element, help, panel, index, resize and pdf (the PDF viewer).",
  ];
  if (!full) {
    modalLines.push(
      "[modal.normal]",
      ...annotate([
        { code: `"gt" = "tab.next"`, note: "a default: g t goes to the next tab" },
        example(`"<leader>ff" = "goto.picker"`, "one of yours: leader f f opens the goto picker"),
      ]),
    );
    return { keys: keyLines, modal: modalLines };
  }
  let first = true;
  for (const [mode, table] of Object.entries(modal)) {
    if (typeof table !== "object") continue;
    if (!first) modalLines.push("");
    first = false;
    modalLines.push(`[modal.${mode}]`);
    for (const [seq, action] of Object.entries(table)) {
      modalLines.push(`${tomlString(seq)} = ${tomlString(action)}`);
    }
    if (mode === "pdf") {
      modalLines.push(
        "# PDF actions in place of Vimma's d, r, H, L, P, F, ctrl+f and F5, for the PDF viewer:",
      );
      for (const [seq, action] of Object.entries(ZATHURA_PDF_KEYS)) {
        modalLines.push(`# ${tomlString(seq)} = ${tomlString(action)}`);
      }
    }
  }
  return { keys: keyLines, modal: modalLines };
}

/**
 * Every table of defaults.toml, in order, as its lines. The file :config writes and the
 * config.toml reference in docs/guide.md (npm run gen-docs) are both made of these, so they
 * agree: every key config.toml takes, at its default or as a commented example when it has none,
 * with a note on what it takes and what changing it does.
 * @param opts brief: `[keys]` and `[modal.normal]` with one binding each
 */
export function configTables({ brief = false }: { brief?: boolean } = {}): {
  name: string;
  lines: string[];
}[] {
  const c = DEFAULT_CONFIG as Required<UserConfig>;
  const panes = c.panes as Required<NonNullable<UserConfig["panes"]>>;
  const bookmarks = c.bookmarks as Required<NonNullable<UserConfig["bookmarks"]>>;
  const ui = c.ui as Required<NonNullable<UserConfig["ui"]>>;
  const m = c.mcp as Required<NonNullable<UserConfig["mcp"]>>;
  const keymap = keymapLines(!brief);
  return [
    { name: "keys", lines: keymap.keys },
    { name: "modal", lines: keymap.modal },
    {
      name: "unbind",
      // docs/specs/unbind-all.md behaviours 4 and 6: no file can leave a mode without a way out.
      lines: [
        ...annotate([
          say(
            "Each mode keeps a key that leaves it, and normal mode one for the : line and one for",
          ),
          say("the key list: removing the last is an error until another key has that action."),
        ]),
        "[unbind]",
        ...annotate([
          // docs/specs/unbind-all.md behaviours 1 and 2.
          set("all", false, "true removes every default binding: the keys are the file's"),
          set(
            "normal",
            [],
            'default bindings removed in normal mode, or "all"; one such line per mode',
          ),
        ]),
      ],
    },
    {
      // docs/specs/command-chains.md behaviours 13 to 19. None by default.
      name: "commands",
      lines: annotate([
        say(
          "Names for command lines: :browse below runs its line when typed, bound to a : key or in a chain.",
        ),
        say("A name is lower-case letters, digits and _, not one of Vimma's commands or actions."),
        example("[commands]"),
        example('browse = "wsnext | tabrename WS-Browse | tabline"', "up to 16 commands"),
      ]),
    },
    {
      name: "firefox",
      lines: [
        "[firefox]",
        ...annotate([
          set(
            "disable",
            c.firefox.disable,
            'Firefox\'s own shortcuts that are off: "all", or a list of keys',
          ),
          set(
            "enable",
            c.firefox.enable,
            'Firefox\'s shortcuts given back as Firefox runs them, such as ["ctrl+j"]',
          ),
        ]),
      ],
    },
    {
      name: "workspaces",
      lines: [
        "# Workspaces in ctrl+b ) order, each a Firefox container. None by default.",
        "# Colors: gray, yellow, orange, red, pink, purple, violet, blue, cyan, green.",
        "# Icons: circle, fingerprint, briefcase, dollar, cart, vacation, gift, food, fruit, pet,",
        "# tree, chill, fence.",
        "[workspaces]",
        ...annotate([
          example("[workspaces.work]", "a workspace named work (1 to 32 characters)"),
          example(
            `color = ${tomlString(WORKSPACE_DEFAULTS.color)}`,
            "the container's color, from the list above",
          ),
          example(
            `icon = ${tomlString(WORKSPACE_DEFAULTS.icon)}`,
            "the container's icon, from the list above",
          ),
          example(
            'home = "https://intra.example"',
            "opens when you go to the workspace and it has no tab",
          ),
        ]),
      ],
    },
    {
      name: "theme",
      lines: [
        "[theme]",
        ...annotate([
          set(
            "source",
            theme.source,
            '"omarchy" follows Omarchy where installed; "file" always uses name',
          ),
          set(
            "name",
            theme.name,
            'the built-in palette: "vimma", vimma.dev\'s colors, dark and light',
          ),
          example(
            'appearance = "system"',
            '"system", "dark" or "light" variant; unset, :theme sets it',
          ),
          set("font", theme.font, "the font of Vimma's interface: font names, separated by commas"),
          set(
            "font_size",
            theme.font_size,
            "px, 9 to 32: the command line and pickers; the other text in proportion",
          ),
          example(
            "hint_font_size = 16",
            "px, 9 to 32: link-hint labels; unset, 11/13 of font_size",
          ),
        ]),
      ],
    },
    {
      name: "theme.colors",
      lines: [
        "[theme.colors]",
        ...annotate([
          say("Each key sets one color over the theme; unset, the theme's own color applies."),
          ...themeColorLines(),
        ]),
      ],
    },
    {
      name: "panes",
      lines: [
        "[panes]",
        ...annotate([
          set(
            "max",
            panes.max,
            `most panes a workspace shows (1–${PANES_MAX_LIMIT}); past it a new split is refused`,
          ),
          set(
            "max_splits",
            panes.max_splits,
            `most splits a workspace keeps (1–${MAX_SPLITS_LIMIT})`,
          ),
          set(
            "layout",
            panes.layout,
            'where ctrl+b enter splits: "dwindle" (longer side) or "manual" (right)',
          ),
          set(
            "main_size",
            panes.main_size,
            "the main pane's share in the main-* layouts, in percent (20–80)",
          ),
          set(
            "new_tab",
            panes.new_tab,
            'a tab opened in a split: "alone" beside it, or "pane" in the focused pane',
          ),
        ]),
      ],
    },
    {
      name: "bookmarks",
      lines: [
        "[bookmarks]",
        ...annotate([
          set(
            "root",
            bookmarks.root,
            'where the bookmarks panel starts: "workspace", "toolbar" or "all"',
          ),
          set(
            "bookmarklets",
            bookmarks.bookmarklets,
            'who may run bookmarklets: "none", "user" (you) or "agent" (asks you)',
          ),
          set(
            "write_back",
            bookmarks.write_back,
            'changes saved to bookmarks.toml: "all", "vimma" (Vimma\'s own), "none"',
          ),
        ]),
      ],
    },
    {
      name: "panel",
      lines: [
        "[panel]",
        ...annotate([
          set(
            "numbers",
            c.panel.numbers,
            'side panel rows: "absolute" (tab numbers), "relative" (for 4j), "hybrid"',
          ),
        ]),
      ],
    },
    {
      name: "scroll",
      lines: [
        "[scroll]",
        ...annotate([
          set(
            "step",
            c.scroll.step,
            `how far j, k, h and l scroll, in CSS pixels (${SCROLL_STEP_MIN}–${SCROLL_STEP_MAX})`,
          ),
        ]),
      ],
    },
    {
      name: "private",
      lines: [
        "[private]",
        ...annotate([
          set(
            "placement",
            c.private.placement,
            '"swap" takes this window\'s place (Hyprland, macOS); "window": beside it',
          ),
        ]),
      ],
    },
    {
      name: "ui",
      lines: [
        "# toolbar, bookmarks_toolbar, pdf_outline, tabline and urlbar_position apply at startup and",
        "# when their line changes, so ctrl+b u, ctrl+shift+b and :tabline last until then.",
        "# At notice_ms 1500 a notice stays 3 s to 10 s by its length, an error at least 6 s.",
        "[ui]",
        ...annotate([
          set(
            "toolbar",
            ui.toolbar,
            'Firefox\'s toolbar, address bar included: "hidden" or "shown"',
          ),
          example(
            'bookmarks_toolbar = "shown"',
            '"shown", "hidden" or "newtab"; unset, hidden until ctrl+shift+b',
          ),
          set(
            "pdf_outline",
            ui.pdf_outline,
            'a PDF\'s outline as it opens: "shown", or "hidden" until Tab',
          ),
          set(
            "tabline",
            ui.tabline,
            'the tab line: "auto" (with 2 or more tabs), "always" or "off"',
          ),
          set(
            "tabline_width",
            ui.tabline_width,
            `each tab name's width in the tab line: ${TABLINE_WIDTH.min}–${TABLINE_WIDTH.max} columns, or "auto"`,
          ),
          set(
            "tabline_mouse",
            ui.tabline_mouse,
            "true: a click on a tab line entry selects, a double click closes",
          ),
          set(
            "notice_ms",
            ui.notice_ms,
            `notices' base time in ms (${NOTICE_BASE_MS.min}–${NOTICE_BASE_MS.max}); times scale with it`,
          ),
          set(
            "urlbar_position",
            ui.urlbar_position,
            'where the address bar opens: "top", "center" or "bottom"',
          ),
        ]),
      ],
    },
    {
      name: "statusbar",
      lines: [
        "[statusbar]",
        ...annotate([
          set(
            "tab",
            c.statusbar.tab,
            "false drops the bar's tab number and title while the tab line shows them",
          ),
          set(
            "progress",
            c.statusbar.progress,
            'page load progress: "off", "line", "percent" or "both" (Firefox\'s estimate)',
          ),
          set(
            "show",
            c.statusbar.show,
            '"auto" hides the bar while a loaded page is read; "always" keeps it',
          ),
        ]),
      ],
    },
    {
      name: "downloads",
      lines: [
        "[downloads]",
        ...annotate([
          set(
            "notice",
            c.downloads.notice,
            "false: no notice when a download ends; the status bar still shows it",
          ),
          set(
            "notify",
            c.downloads.notify,
            'desktop notification when away: "plain", "names" (with the file) or "off"',
          ),
        ]),
      ],
    },
    {
      name: "files",
      lines: [
        "# Local files whose extension is listed open in the tab as text instead of as a download,",
        "# for file:// addresses only; a file whose first bytes hold a NUL byte still downloads.",
        "[files]",
        // The list is longer than a line: the file breaks it, and the reference's table, which
        // reads one line per key, takes it whole.
        ...(brief
          ? [`text_extensions = ${tomlValue(TEXT_EXTENSIONS_DEFAULT)}  # ${TEXT_EXTENSIONS_NOTE}`]
          : [
              `text_extensions = [  # ${TEXT_EXTENSIONS_NOTE}`,
              ...wrap(
                TEXT_EXTENSIONS_DEFAULT.map((e) => `${tomlString(e)},`).join(" "),
                REF_WIDTH - 4,
              ).map((l) => `  ${l}`),
              "]",
            ]),
      ],
    },
    {
      name: "tabs",
      // On for everyone since docs/specs/tab-sleep.md's Delivery slice 4.
      lines: [
        "[tabs]",
        ...annotate([
          set(
            "sleep_after",
            SLEEP_AFTER.default,
            `minutes unseen before a tab sleeps (${SLEEP_AFTER.min}–${SLEEP_AFTER.max}); 0: never`,
          ),
          set(
            "sleep_on_low_memory",
            true,
            "false: Firefox never unloads tabs when memory runs low",
          ),
          set(
            "close_last",
            CLOSE_LAST_DEFAULT,
            'closing the last tab: "picker", "new_tab", "ask", "quit" or "keep"',
          ),
          set(
            "search_closed",
            TAB_SEARCH_CLOSED_DEFAULT,
            'closed tabs in tab search: "last" (after open), "ranked" or "off"',
          ),
          set(
            "new_tab",
            NEW_TAB_PLACE_DEFAULT,
            'where a new tab opens: "end", "after" or "before"',
          ),
        ]),
      ],
    },
    {
      name: "passwords",
      lines: [
        "# save and fill_on_load are Firefox's own saved passwords (about:logins); a change made in",
        "# Settings wins over them. manager and fill_command are for the login key (gl, ctrl+b s).",
        "[passwords]",
        ...annotate([
          set("save", c.passwords.save, "false: never offer to save, fill or list a saved login"),
          set(
            "fill_on_load",
            c.passwords.fill_on_load,
            "false: a saved login fills only when you pick it in the field's list",
          ),
          set(
            "manager",
            c.passwords.manager,
            '"browser", a manager such as "bitwarden", or an add-on id',
          ),
          set(
            "fill_command",
            c.passwords.fill_command,
            "the add-on's command the key runs; empty: the known one, or its popup",
          ),
        ]),
      ],
    },
    {
      // docs/specs/keyboard-logins.md behaviour 12. None by default.
      name: "addons.keys",
      lines: annotate([
        say("Keys for an add-on's popup or one of its commands, in Vimma's key notation."),
        example("[addons.keys]"),
        example('"uBlock0@raymondhill.net" = ["<leader>u"]', "the add-on's popup"),
        example('"keepassxc-browser@keepassxc.org/fill_totp" = ["prefix+o"]', "one command"),
      ]),
    },
    {
      name: "updates",
      lines: [
        "# Every 12 hours Vimma asks updates.vimma.dev for a newer version, naming only the update",
        "# channel and the platform.",
        "[updates]",
        ...annotate([
          set(
            "check",
            c.updates.check,
            "false stops every update check, even when this file has a mistake",
          ),
          set(
            "release_notes",
            c.updates.release_notes,
            "false: no release notes page after an update; :whatsnew still opens it",
          ),
        ]),
      ],
    },
    {
      name: "mcp",
      lines: [
        "# AI agents over MCP (any MCP client), only in the agent workspace.",
        "[mcp]",
        ...annotate([
          example(
            "enabled = false",
            "unset: :mcp on and :mcp off set it; set here, it always wins",
          ),
          set("workspace", m.workspace, 'the agent workspace\'s name; not "private"'),
          set(
            "ask_timeout",
            m.ask_timeout,
            "seconds a request waits for your answer, then is denied (10–300)",
          ),
          set(
            "grant_minutes",
            m.grant_minutes,
            "a bare a: 0 grants until the agent quits, else that many minutes",
          ),
          set(
            "grant_max_minutes",
            m.grant_max_minutes,
            "the longest grant a count before a gives, in minutes (1–1440)",
          ),
          set(
            "max_read_chars",
            m.max_read_chars,
            "the most text one page read returns, in characters (1000–500000)",
          ),
          set(
            "notify",
            m.notify,
            "notify of agents' questions and task ends while Vimma is hidden",
          ),
          set("download_dir", m.download_dir, "where agent downloads are saved; never opened"),
          set(
            "download_max_mb",
            m.download_max_mb,
            "agent downloads larger than this are refused, in MB (1–4096)",
          ),
          set(
            "clamav_max_age_days",
            m.clamav_max_age_days,
            "days before ClamAV definitions stop counting a file clean (1–90)",
          ),
          set("open_per_minute", m.open_per_minute, "new tabs an agent may open a minute (1–600)"),
          set(
            "load_per_minute",
            m.load_per_minute,
            "pages an agent may load into its open tabs a minute (1–600)",
          ),
          set(
            "max_tabs",
            m.max_tabs,
            "tabs one agent may hold open; an open past it is refused (1–30)",
          ),
          set("ask", m.ask, '"start" asks once a task; "sends" also at each form and site'),
          set(
            "api_per_minute",
            m.api_per_minute,
            "API reads (apis/) of one agent or service a minute (1–600)",
          ),
          set(
            "api_propose",
            m.api_propose,
            '"off" refuses an agent\'s proposal of an API for apis/',
          ),
          set(
            "save_max_chars",
            m.save_max_chars,
            "the most characters in a file the agent saves (1000–5000000)",
          ),
          set(
            "record_max_minutes",
            m.record_max_minutes,
            ":api record stops after this many minutes (1–120)",
          ),
          set(
            "record_max_requests",
            m.record_max_requests,
            ":api record stops after this many requests (10–5000)",
          ),
          set(
            "recorded_reads_per_day",
            m.recorded_reads_per_day,
            "reads a recorded service may make a day (1–5000)",
          ),
          set(
            "recorded_writes_per_day",
            m.recorded_writes_per_day,
            "its writes a day; 0 allows none (0–1000)",
          ),
          set("sites", m.sites, "hosts that skip the new-site question; checkpoints ask"),
        ]),
      ],
    },
    {
      name: "agent",
      lines: annotate([
        say(
          "Vimma's own agent (ctrl+b i). A model you pick in its window is added here, never a key.",
        ),
        example("[agent]"),
        example(
          'default = "local"',
          "the provider new conversations use (unset: the first one picked)",
        ),
        example("local_only = false", "true refuses every model that is not on this machine"),
        example(`max_running = 3`, "how many tasks run at once (1–10)"),
        example("max_steps = 500", "tool calls before a task stops (unset: no limit; 1–100000)"),
        example(
          `max_tokens = 2000000`,
          "tokens before a task stops; cache reads 1/10 (1000–100000000)",
        ),
        example(`max_cost = 2`, "a task stops at this cost, with prices set (above 0, up to 1000)"),
        example(
          "keep_days = 30",
          "delete conversations unused this long (1–3650 days); unset, kept",
        ),
        example("keep_results = 6", "tool results kept whole (0: all); unset, 20 local, 6 hosted"),
        example(
          'tools = "core"',
          '"core": the tools most tasks use, in short texts; unset, "full"',
        ),
        example("help = true", "a question that names Vimma may search this build's guide"),
        example("[[agent.providers]]", "a model behind an API, one table each; never its key"),
        example('name = "local"', "what default and the model picker call it (1–32 characters)"),
        example(
          'kind = "openai"',
          '"openai" (OpenAI-compatible API) or "anthropic" (Messages API)',
        ),
        example('endpoint = "http://127.0.0.1:11434/v1"', "https://, or http:// on this machine"),
        example('model = "qwen3:14b-ctx32768"', "the model's name at that endpoint"),
        example("vision = false", "true: the model reads images, so the agent gets screenshots"),
        example("price_in = 3", "the price per million input tokens, for max_cost; with price_out"),
        example("price_out = 15", "the price per million output tokens"),
        example('tools = "full"', "this model's tool texts, which win over [agent] tools"),
        example("[[agent.providers]]", "an agent CLI (named by cli below) on its own login"),
        example('name = "claude"', "the provider's name"),
        example('kind = "cli"', "an agent CLI: no endpoint, the CLI decides where requests go"),
        example('cli = "claude-code"', 'which CLI: "claude-code", "codex", "gemini" or "vibe"'),
        example('model = "sonnet"', "the CLI's own model option; unset, its default"),
        example("max_minutes = 30", "the longest one task may run, in minutes (1–1440)"),
      ]),
    },
    {
      name: "sites",
      lines: annotate([
        say(
          "Per site: a host covers its subdomains; the most specific table wins. None by default.",
        ),
        example('[sites."docs.google.com"]'),
        example(
          'insert = "always"',
          'text fields take insert mode: "auto" (when detected), "never" or "always"',
        ),
        example(
          'unbind = ["t"]',
          "keys the page gets instead of Vimma; esc and the prefix stay Vimma's",
        ),
        example("sleep = false", "its tabs never go to sleep on their own"),
        example('tab_color = "red"', "its tabs in the tab line and side panel: a workspace color"),
      ]),
    },
    {
      name: "tab_rules",
      lines: annotate([
        say("Tab colors and names by domain or URL prefix: the first rule that matches and"),
        say("sets a color wins, over a tab_color in [sites], and so does the first that sets"),
        say("a name; a rename wins over a rule's name. None by default."),
        example("[[tab_rules]]"),
        example(
          'url = "https://github.com/vimma-browser/"',
          "a URL prefix; file: and about: pages too",
        ),
        example('color = "green"', "its tabs in the tab line and side panel: a workspace color"),
        example("[[tab_rules]]"),
        example(
          'domain = "*.corp.example"',
          "in place of url, as in [[routes]]; *. for subdomains only",
        ),
        example('color = "orange"', "the color of those tabs"),
        example("[[tab_rules]]"),
        example('domain = "github.com"', "github.com and its subdomains"),
        example('prefix = "[GH] "', "text before the page's title; suffix: after it"),
        example('suffix = " · gh"', "a rule may have both, and a color"),
        example("[[tab_rules]]"),
        example('url = "https://calendar.example.com/"', "every page under this address"),
        example('label = "calendar"', "in place of the page's title; not with prefix or suffix"),
      ]),
    },
    {
      name: "routes",
      lines: annotate([
        say("Which workspace a link opens in: the first rule that matches wins. None by default."),
        say("A routes.toml beside this file, when it exists, holds them (and [routing]) instead."),
        example("[[routes]]"),
        example(
          'domain = "github.com"',
          'github.com and its subdomains; "*.corp.example": subdomains only',
        ),
        example('app = "slack"', "links that program opens; with domain, both must match"),
        example('workspace = "work"', "the workspace the link opens in"),
        example("[[routes]]"),
        example(
          'url = "file:///home/me/notes/"',
          "a URL prefix in place of a domain, for file: and about: pages",
        ),
        example('workspace = "work"', "the workspace those pages open in"),
      ]),
    },
    {
      name: "routing",
      lines: annotate([
        example("[routing]"),
        example(
          'default_workspace = "work"',
          "links from programs that no rule matches; unset, Firefox guesses",
        ),
      ]),
    },
    {
      name: "search",
      lines: annotate([
        say("Search engines. None by default."),
        example("[search]"),
        example(
          'default = "DuckDuckGo"',
          'an installed engine\'s name or "@gh" (below); wins at every start',
        ),
        example("[search.aliases]", "typed as @gh before the words: address bar, :open, :tabnew"),
        example('gh = "https://github.com/search?q=%s"', "a URL with one %s becomes an engine"),
        example('w = "Wikipedia (en)"', "an installed engine's name gets this alias"),
      ]),
    },
  ];
}

/**
 * Render DEFAULT_CONFIG as defaults.toml.
 */
export function formatDefaultsToml(): string {
  return [
    "# vimma default configuration.",
    "# Generated from packages/vimma-core/src/config/defaults.ts by `npm run gen-docs`; do not edit.",
    "# Copy any line into ~/.config/vimma/config.toml to change it.",
    "",
    // docs/specs/config-imports.md: a top-level key, so it stands before the first table.
    "# Other files read as parts of this config, each merged before the file that names it,",
    "# so this file has the last word. A ? marks a file that may be absent.",
    '# import = ["keys.toml", "?local.toml"]',
    "",
    configTables()
      .map((t) => t.lines.join("\n"))
      .join("\n\n"),
    "",
  ].join("\n");
}

/** The lines of defaults.toml's header, which the template replaces. */
const DEFAULTS_HEADER = 3;

/**
 * What `:config` writes when config.toml does not exist yet (spec m5-config-load): defaults.toml
 * with every setting commented out, so the file means exactly the defaults until a line is
 * uncommented. Table headers stay, so an uncommented line lands in its table. A setting keeps its
 * note's column: the `# ` it gains comes out of the spaces before the note.
 */
export function formatConfigTemplate(): string {
  const body = formatDefaultsToml()
    .split("\n")
    .slice(DEFAULTS_HEADER)
    .map((line) =>
      line === "" || /^\s*#/.test(line) || line.startsWith("[")
        ? line
        : `# ${line.replace(/ {2}( {2,}# )/, "$1")}`,
    );
  return [
    "# Vimma config. Every setting is commented out: its default, or an example where it has none.",
    "# To uncomment a setting, remove the first `# ` of its line (and of its [table] if commented).",
    "# A save reloads this file within 2 seconds, :source at once; :config opens this file.",
    "# ctrl+b ? lists every key.",
    "# Reference: https://vimma.dev/docs/config/",
    ...body,
  ].join("\n");
}
