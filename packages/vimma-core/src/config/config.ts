/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * config.toml: parse, validate, merge with defaults, keep the last good one.
 * See docs/specs/m5-core-config-and-theme.md (v1) and docs/specs/m3-m4-core-prep.md (v2).
 * Core does no I/O: the host passes file contents.
 */
import { closest, removedAction, resolveActionName, suggestAction } from "../keys/actions.ts";
import { BOOKMARKS_TOOLBAR_SETTINGS } from "../ui/bookmarks-toolbar.ts";
import { NOTICE_BASE_MS } from "../ui/notice.ts";
import {
  DEFAULT_CONFIG,
  TABLINE_SETTINGS,
  STATUSBAR_SHOW_SETTINGS,
  TABLINE_WIDTH,
  TEXT_EXTENSIONS_DEFAULT,
  WORKSPACE_DEFAULTS,
  formatConfigTemplate,
} from "./defaults.ts";
import { INSERT_SITE_MODES } from "../keys/editable.ts";
import { SLEEP_AFTER } from "../workspaces/tabsleep.ts";
import { CLOSE_LAST_DEFAULT, CLOSE_LAST_VALUES } from "../workspaces/closelast.ts";
import { NEW_TAB_PLACE_DEFAULT, NEW_TAB_PLACE_VALUES } from "../workspaces/tabs.ts";
import { PROGRESS_DEFAULT, PROGRESS_SETTINGS } from "../ui/load-progress.ts";
import { TAB_SEARCH_CLOSED_DEFAULT, TAB_SEARCH_CLOSED_VALUES } from "../ui/tabsearch-closed.ts";
import { DEFAULT_HINT_CHARS, hintLabels } from "../page/hints.ts";
import { KeymapError, compileKeymap } from "../keys/keymap.ts";
import {
  USER_COMMAND_NAME,
  parseCommandLine,
  splitChain,
  userCommandClash,
} from "../keys/cmdline.ts";
import { MODES, isKeymapTable } from "../keys/modes.ts";
import { PANES_MAX_DEFAULT, PANES_MAX_LIMIT } from "../panes/panes.ts";
import { MAX_SPLITS_DEFAULT, MAX_SPLITS_LIMIT } from "../panes/splits.ts";
import { MAIN_SIZE_DEFAULT } from "../panes/layouts.ts";
import {
  APPEARANCES,
  BUILTIN_THEMES,
  DEFAULT_THEME_NAME,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MESSAGE,
  FONT_SIZE_MIN,
  THEME_COLOR_KEYS,
  isHexColor,
  normalizeHex,
} from "./theme.ts";
import { mergeConfigFiles, readImports } from "./imports.ts";
import { ROUTE_KEYS, resolveRoutes, routeBlockFor, validateRoutes } from "./routes.ts";
import { TAB_COLORS, TAB_COLOR_ALIASES, tabColorName } from "./tab-rules.ts";
import {
  formatPath,
  locateKeys,
  parsePath,
  parseToml,
  setTomlKeys,
  tomlLiteral,
  tomlTypeName,
} from "./toml.ts";
import { canonicalChord, isShortcutChord } from "../keys/firefox-keys.ts";
import { KeyNotationError, formatKey, parseKey } from "../keys/keys.ts";
import { BOOKMARKLETS_SETTINGS, BOOKMARKS_ROOTS } from "../ui/bookmarks.ts";
import {
  BOOKMARKS_SETTING_NAMES,
  WRITE_BACK_SETTINGS,
  inlineSettingNameMessage,
} from "./bookmarks-file.ts";
import { PANEL_NUMBERS } from "../ui/sidepanel.ts";
import { SCROLL_STEP_DEFAULT, SCROLL_STEP_MAX, SCROLL_STEP_MIN } from "../page/scroll.ts";
import {
  DOWNLOADS_TOKEN,
  quarantineProblem,
  resolveDownloadDir,
} from "../agent/agent-downloads.ts";
import { DOWNLOAD_NOTIFY_VALUES } from "../ui/downloads.ts";
import { SEARCH_KEYS, resolveSearch, validateSearch } from "./search.ts";
import { MAX_PRICE, checkEndpoint } from "../agent/agent-providers.ts";
import {
  CLI_IDS,
  DEFAULT_MAX_MINUTES,
  MAX_MINUTES,
  MAX_MODEL,
  modelProblem,
} from "../agent/agent-cli.ts";
import { hasControl } from "../text/strings.ts";
import { hasUnsafeTargetChar } from "../ui/addon-run.ts";
import { API_RATE } from "../agent/agent.ts";
import { SAVE_MAX_CHARS } from "../agent/agent-save.ts";
import { MAX_TABS } from "../agent/agent-owners.ts";
import { configSiteHost, quotedEntry } from "../agent/task-sites.ts";

import type { Keymap } from "../keys/keymap.ts";
import type { CloseLast } from "../workspaces/closelast.ts";
import type { TabSearchClosed } from "../ui/tabsearch-closed.ts";
import type { NewTabPlace } from "../workspaces/tabs.ts";
import type { ProgressSetting } from "../ui/load-progress.ts";
import type { DownloadNotify } from "../ui/downloads.ts";
import type {
  StatusbarShowSetting,
  TabLineSetting,
  TabLineWidth,
  UnbindTable,
  UserConfig,
} from "./defaults.ts";
import type { Path, TomlEdit } from "./toml.ts";
import type { ConfigFiles, FileRead, ImportEnv } from "./imports.ts";
import type { ThemeConfig } from "./theme.ts";
import type { InsertSiteMode, InsertSiteRule } from "../keys/editable.ts";
import type { Route } from "./routes.ts";
import type { BookmarkletsSetting, BookmarksRoot } from "../ui/bookmarks.ts";
import type { WriteBack } from "./bookmarks-file.ts";
import type { PanelNumbers } from "../ui/sidepanel.ts";
import type { ResolvedSearch } from "./search.ts";
import type { BookmarksToolbarSetting } from "../ui/bookmarks-toolbar.ts";

/**
 * A `[sites."<host>"]` table: its insert mode, whether its tabs may sleep
 * (docs/specs/tab-sleep.md, decision 12), and its tabs' colour, only when it sets one
 * (docs/specs/tab-colors.md, behaviour 1).
 */
export type SiteRule = InsertSiteRule & { sleep: boolean; tabColor?: string };

/** The names a `tab_color` takes, for its problems' text. */
const TAB_COLOR_LIST = `${TAB_COLORS.slice(0, -1).join(", ")} or ${TAB_COLORS.at(-1)}`;

/**
 * What is wrong with a `tab_color` value, or null for one of the names
 * (docs/specs/tab-colors.md, behaviours 4 and 13).
 */
function tabColorProblem(v: unknown): { message: string; suggestion?: string } | null {
  if (typeof v !== "string") {
    return { message: `expected a colour name, got ${tomlTypeName(v)}; use ${TAB_COLOR_LIST}` };
  }
  if (tabColorName(v)) return null;
  if (v === "gray" || (Object.hasOwn(COLOR_ALIASES, v) && COLOR_ALIASES[v] === "gray")) {
    return {
      message: `"${v}" is not a tab colour: a tab's number is drawn in it already; use ${TAB_COLOR_LIST}`,
    };
  }
  const near = closest(v, [...TAB_COLORS, ...Object.keys(TAB_COLOR_ALIASES)]);
  return near
    ? { message: `unknown colour "${v}"`, suggestion: near }
    : { message: `unknown colour "${v}"; use ${TAB_COLOR_LIST}` };
}

/** A site's resolved `tabColor`: the colour's own name, and no field without one. */
const siteTabColor = (v: string | undefined) => {
  const color = v === undefined ? null : tabColorName(v);
  return color ? { tabColor: color } : {};
};

export type ConfigError = {
  /** 1-based; absent when nothing in the file locates it */
  line?: number;
  /** syntax errors only */
  column?: number;
  /** config path (`keys.new_tab[1]`); "" for syntax errors */
  path: string;
  message: string;
  suggestion?: string;
  /**
   * the file it is in, when not the config file the list is about (bookmarks.toml's errors,
   * docs/specs/bookmarks-file.md)
   */
  file?: string;
  /** the path of `file` as named, for an imported file (docs/specs/config-imports.md) */
  filePath?: string;
  /** left out of a file that applies, not a reason it was refused */
  warning?: boolean;
};

export type Workspace = {
  name: string;
  /** canonical Firefox container colour */
  color: string;
  icon: string;
  home?: string;
  autofill: boolean;
};

export type ResolvedConfig = {
  /** as written; compileKeymap merges */
  keys: Record<string, string | string[]>;
  /** as written; compileKeymap merges */
  modal: Record<string, unknown>;
  unbind: UnbindTable;
  /** `[commands]` as written; the keymap carries them to the host (userCommands) */
  commands: Record<string, string>;
  /** file order = workspace order */
  workspaces: Workspace[];
  theme: ThemeConfig;
  /**
   * `[panes]`; `mainSize` is `main_size` as a share (0.6), docs/specs/tiling-layouts.md;
   * `maxSplits` is `max_splits`, docs/specs/multiple-splits.md; `newTab` is `new_tab`,
   * docs/specs/new-tab-in-split.md
   */
  panes: {
    max: number;
    layout: "dwindle" | "manual";
    mainSize: number;
    maxSplits: number;
    newTab: "alone" | "pane";
  };
  /** `[modal] hint_chars` */
  hintChars: string;
  /** `[modal] hint_filter` (docs/specs/hint-text-filter.md) */
  hintFilter: "label" | "text";
  /** `[sites."<host>"]` in file order */
  sites: SiteRule[];
  /** `[[routes]]` in file order */
  routes: Route[];
  /** `[routing]`, app-routes */
  routing: { defaultWorkspace: string | null };
  /** `[firefox]`, chords canonical */
  firefox: FirefoxKeySetting;
  /** `[modal] insert_editing` */
  insertEditing: boolean;
  /** `[bookmarks]` (`bookmarklets`: docs/specs/bookmarklets.md B1) */
  bookmarks: { root: BookmarksRoot; bookmarklets: BookmarkletsSetting; writeBack: WriteBack };
  /** `[panel]`, side-panel-counts */
  panel: { numbers: PanelNumbers };
  /**
   * `[scroll]`: j/k/h/l in CSS pixels, docs/specs/m1-actor-insert-scroll.md "Follow-up: scroll
   * step"
   */
  scroll: { step: number };
  /** `[private]`, private-swap */
  private: { placement: PrivatePlacement };
  /** `[mcp]`, docs/specs/vimma-mcp.md */
  mcp: McpConfig;
  /**
   * `[ui]`: toolbar-toggle; `toolbarSet`, the file has a `toolbar` line (bookmarks-toolbar-hidden
   * decision 8, changed for issue #1399); `bookmarksToolbar` is null when unset
   * (docs/specs/bookmarks-toolbar-hidden.md decision 3: Firefox's pref decides); `pdfOutline`,
   * whether the PDF viewer opens with Vimma's outline shown (docs/specs/pdf-mode.md decision 19);
   * `tabline` and `tablineWidth`, the tab line (docs/specs/tab-line.md decisions 3 and 4);
   * `tablineMouse`, whether a press on it switches and closes (docs/specs/tab-line-mouse.md);
   * `noticeMs`, the base of how long a notice stays (docs/specs/m2-tab-keys.md, Since changed);
   * `urlbarPosition`, where the hidden toolbar's address bar opens (docs/specs/urlbar-position.md)
   */
  ui: {
    toolbar: ToolbarSetting;
    toolbarSet: boolean;
    bookmarksToolbar: BookmarksToolbarSetting | null;
    pdfOutline: ToolbarSetting;
    tabline: TabLineSetting;
    tablineWidth: TabLineWidth;
    tablineMouse: boolean;
    noticeMs: number;
    urlbarPosition: UrlbarPosition;
  };
  /**
   * `[statusbar]`: whether the status bar keeps its tab and title while the tab line is drawn
   * (docs/specs/tab-line.md decision 16); `progress`, what the bar shows of a page load's
   * progress (docs/specs/statusbar-load-progress.md behaviour 1); `show`, whether the bar always
   * takes the window's last line (docs/specs/statusbar-hide.md behaviour 1)
   */
  statusbar: { tab: boolean; progress: ProgressSetting; show: StatusbarShowSetting };
  /**
   * `[downloads]`: the notice when a download ends, and the desktop notification while Vimma is
   * not in use (docs/specs/download-notifications.md decisions 8, 10 and 11)
   */
  downloads: { notice: boolean; notify: DownloadNotify };
  /**
   * `[files]`: `textExtensions` is `text_extensions`, the extensions whose local files open as
   * text, lower-case and each once (docs/specs/local-text-files.md behaviours 6 and 7)
   */
  files: { textExtensions: string[] };
  /**
   * `[tabs]`: `sleepAfter` is `sleep_after`, minutes a tab stays loaded unseen, 0 never;
   * `sleepOnLowMemory` is `sleep_on_low_memory`, whether Firefox's low-memory unloader runs
   * (docs/specs/tab-sleep.md); `closeLast` is `close_last`, what closing a window's last tab
   * does (docs/specs/close-last-tab.md); `searchClosed` is `search_closed`, where tab search
   * lists recently closed tabs (docs/specs/tab-search.md, decision 3); `newTab` is `new_tab`,
   * where a new tab goes in the tab line (docs/specs/new-tab-place.md)
   */
  tabs: {
    sleepAfter: number;
    sleepOnLowMemory: boolean;
    closeLast: CloseLast;
    searchClosed: TabSearchClosed;
    newTab: NewTabPlace;
  };
  /**
   * `[passwords]`: `save` is Firefox's `signon.rememberSignons`, `fillOnLoad` its
   * `signon.autofillForms` (docs/specs/password-storage.md); `manager` the password manager the
   * login key uses and `fillCommand` (`fill_command`) the command it runs there
   * (docs/specs/keyboard-logins.md behaviours 2 and 7)
   */
  passwords: { save: boolean; fillOnLoad: boolean; manager: string; fillCommand: string };
  /** `[search]`, null without it; docs/specs/search-engines.md */
  search: ResolvedSearch | null;
  /** `[updates]`: docs/specs/m6a-updater.md, and `release_notes`, docs/specs/whats-new.md */
  updates: { check: boolean; releaseNotes: boolean };
  /** `[agent]`, docs/specs/builtin-agent.md */
  agent: AgentConfig;
};

/**
 * A model provider of `[[agent.providers]]`: where requests go and which model, never a key (B8).
 * An agent CLI's (docs/specs/builtin-agent-cli.md C4) names which supported CLI it is, its
 * model (empty: the CLI's own default) and its time limit; its endpoint is empty, since the
 * CLI decides where its requests go, and its program's path is a pref setup writes.
 */
export type AgentProviderConfig = {
  name: string;
  kind: "openai" | "anthropic" | "cli";
  endpoint: string;
  model: string;
  vision: boolean;
  priceIn?: number;
  priceOut?: number;
  cli?: string;
  maxMinutes?: number;
  /** The provider's own tool profile, which wins over `[agent] tools` (agent-tools-core). */
  tools?: "core" | "full";
};
/**
 * `[agent]` (docs/specs/builtin-agent.md Behaviour 8). `default` is a provider's name, or null.
 */
export type AgentConfig = {
  default: string | null;
  localOnly: boolean;
  maxRunning: number;
  /** Null: no step limit. */
  maxSteps: number | null;
  maxTokens: number;
  maxCost: number;
  keepDays: number | null;
  keepResults: number | null;
  /**
   * `tools` (docs/specs/agent-tools-core.md behaviour 1): unset, null, and the provider decides.
   * Optional so that a config made in code without it means unset.
   */
  tools?: "core" | "full" | null;
  providers: AgentProviderConfig[];
};

/**
 * `[mcp]` (vimma-mcp decision 26). `enabled` is there only when the file sets it: then it wins
 * over `:mcp on|off` (the pref), as `[theme] appearance` wins over `:theme`. `downloadDir` as
 * written (`~` not expanded yet).
 */
export type McpConfig = {
  enabled?: boolean;
  workspace: string;
  askTimeout: number;
  grantMinutes: number;
  grantMaxMinutes: number;
  maxReadChars: number;
  notify: boolean;
  downloadDir: string;
  downloadMaxMb: number;
  clamavMaxAgeDays: number;
  openPerMinute: number;
  loadPerMinute: number;
  maxTabs?: number;
  /**
   * When an agent is asked (docs/specs/agent-one-question.md decision 9): `start`, once when its
   * task starts; `sends`, also before each form it sends and each new site.
   */
  ask?: "start" | "sends";
  apiPerMinute?: number;
  apiPropose?: "ask" | "off";
  saveMaxChars?: number;
  recordMaxMinutes?: number;
  recordMaxRequests?: number;
  recordedReadsPerDay?: number;
  recordedWritesPerDay?: number;
  /**
   * `sites` (docs/specs/agent-browser-parity.md P24): the hosts every agent task starts with,
   * each valid, lower case and in its ASCII form, once.
   */
  sites?: readonly string[];
};

export type PrivatePlacement = "swap" | "window";
export type ToolbarSetting = "shown" | "hidden";
/** `[ui] urlbar_position` (docs/specs/urlbar-position.md behaviour 1); "bottom" comes later. */
export type UrlbarPosition = "top" | "center";
export type { BookmarksToolbarSetting };

/**
 * Which of Firefox's own shortcuts are off (docs/specs/key-handling-batch.md § 1).
 */
export type FirefoxKeySetting = { disable: "all" | string[]; enable: string[] };

export type ActiveConfig = { config: ResolvedConfig; keymap: Keymap };

export { MAX_CONFIG_FILE_BYTES, resolveSourcePath } from "./imports.ts";

// Firefox container colours and icons (ContextualIdentityService.sys.mjs); workspacedefs.ts too.
export const CONTAINER_COLORS = [
  "gray",
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
  "violet",
  "blue",
  "cyan",
  "green",
];
const COLOR_ALIASES: Record<string, string> = { turquoise: "cyan", toolbar: "gray" };
export const CONTAINER_ICONS = [
  "fingerprint",
  "briefcase",
  "dollar",
  "cart",
  "vacation",
  "gift",
  "food",
  "fruit",
  "pet",
  "tree",
  "chill",
  "circle",
  "fence",
];
/** config.toml's top-level tables. */
export const TOP_KEYS = [
  "keys",
  "modal",
  "unbind",
  "commands",
  "workspaces",
  "theme",
  "panes",
  "sites",
  "routes",
  "routing",
  "firefox",
  "bookmarks",
  "private",
  "mcp",
  "ui",
  "search",
  "updates",
  "agent",
  "panel",
  "scroll",
  "statusbar",
  "downloads",
  "files",
  "tabs",
  "passwords",
  "addons",
];
// `[commands]` too: a binding may run one of its names, so a bad name makes the keymap wait.
const KEYMAP_SECTIONS = new Set([
  "keys",
  "modal",
  "unbind",
  "commands",
  "firefox",
  "sites",
  "addons",
]);
/**
 * `[addons]`: only `[addons.keys]`, whose entries compileKeymap checks
 * (docs/specs/keyboard-logins.md behaviour 12).
 */
const ADDONS_KEYS = ["keys"];
const WORKSPACE_KEYS = ["color", "icon", "home", "autofill"];
const THEME_KEYS = [
  "source",
  "name",
  "appearance",
  "font",
  "font_size",
  "hint_font_size",
  "colors",
];
const THEME_NAMES = Object.keys(BUILTIN_THEMES);
/**
 * Built-in palettes Vimma no longer has (#1383). A file that names one still applies, with the
 * default palette and a warning, so an old config.toml is not refused whole for it.
 */
const REMOVED_THEME_NAMES = ["tokyo-night"];
const THEME_SOURCES = ["omarchy", "file"];
const PANES_KEYS = ["max", "layout", "main_size", "max_splits", "new_tab"];
/** `[panes] layout` (docs/specs/tiling-layouts.md): where a pane opened without a direction goes. */
export const PANES_LAYOUT_MODES = Object.freeze(["dwindle", "manual"]);
/**
 * `[panes] new_tab` (docs/specs/new-tab-in-split.md): where a new tab opened while a split shows
 * goes, alone beside the split or into the focused pane.
 */
export const PANES_NEW_TAB_MODES = Object.freeze(["alone", "pane"]);
/** `[panes] main_size` bounds, in percent. */
export const MAIN_SIZE_MIN = 20;
export const MAIN_SIZE_MAX = 80;
const SITE_KEYS = ["insert", "unbind", "sleep", "tab_color"];
/**
 * `[tabs]` (docs/specs/tab-sleep.md, decision 11; docs/specs/close-last-tab.md;
 * docs/specs/tab-search.md, decision 3; docs/specs/new-tab-place.md).
 */
const TABS_KEYS = ["sleep_after", "sleep_on_low_memory", "close_last", "search_closed", "new_tab"];
/**
 * `[passwords]` (docs/specs/password-storage.md, decision 9; `manager` and `fill_command`,
 * docs/specs/keyboard-logins.md behaviours 2 and 7).
 */
const PASSWORDS_KEYS = ["save", "fill_on_load", "manager", "fill_command"];
/**
 * The longest `[passwords] manager` and `fill_command`: an add-on id or a command name
 * (docs/security/08-config-toml.md F13).
 */
const MAX_LOGIN_SETTING = 128;

const MODAL_KEYS = ["leader", "timeout_ms", "hint_chars", "hint_filter", "insert_editing"];
/**
 * `[modal] hint_filter` (docs/specs/hint-text-filter.md, behaviour 1): what typing in hint mode
 * narrows by, the labels or the targets' text.
 */
export const HINT_FILTER_MODES = Object.freeze(["label", "text"]);
const FIREFOX_KEYS = ["disable", "enable"];
const FIREFOX_DISABLE = 'must be "all" or a list of keys like "ctrl+w"';
/** The top-level key older files carry: accepted with any value and ignored (#1379). */
const SCHEMA_KEY = "schema";
/** `[bookmarks]` (docs/specs/bookmarks.md, decision 2; docs/specs/bookmarklets.md, B1). */
const BOOKMARKS_KEYS = ["root", "bookmarklets", "write_back"];
/** `[routing]` (docs/specs/app-routes.md, decision 16). */
const ROUTING_KEYS = ["default_workspace"];
/** `[panel]` (docs/specs/side-panel-counts.md, decision 6). */
const PANEL_KEYS = ["numbers"];
/** `[scroll]` (docs/specs/m1-actor-insert-scroll.md, "Follow-up: scroll step"). */
const SCROLL_KEYS = ["step"];
/** `[private] placement` (docs/specs/private-swap.md, decision 1). */
export const PRIVATE_PLACEMENTS = Object.freeze<PrivatePlacement[]>(["swap", "window"]);
const PRIVATE_KEYS = ["placement"];
/** `[ui] toolbar` (docs/specs/toolbar-toggle.md, decision 3). */
export const TOOLBAR_SETTINGS = Object.freeze<ToolbarSetting[]>(["shown", "hidden"]);
/**
 * `[ui] urlbar_position` (docs/specs/urlbar-position.md decisions 1 and 14): "bottom" stays an
 * unknown value until its half of the design lands, so a release never holds half of it.
 */
export const URLBAR_POSITIONS = Object.freeze<UrlbarPosition[]>(["top", "center"]);
const UI_KEYS = [
  "toolbar",
  "bookmarks_toolbar",
  "pdf_outline",
  "tabline",
  "tabline_width",
  "tabline_mouse",
  "notice_ms",
  "urlbar_position",
];
/**
 * `[statusbar]` (docs/specs/tab-line.md, decision 16; docs/specs/statusbar-load-progress.md;
 * docs/specs/statusbar-hide.md).
 */
const STATUSBAR_KEYS = ["tab", "progress", "show"];
/** `[downloads]` (docs/specs/download-notifications.md decisions 8 and 11). */
const DOWNLOADS_KEYS = ["notice", "notify"];
/** `[files]` (docs/specs/local-text-files.md decision 11). */
const FILES_KEYS = ["text_extensions"];
/**
 * An entry of `[files] text_extensions` (behaviour 7): an extension without its dot, in characters
 * no file URL escapes, so it compares with the name as written.
 */
const TEXT_EXTENSION = /^[A-Za-z0-9_+-]{1,20}$/;
/** Firefox's words for the bookmarks toolbar's states, and the Vimma word each means. */
const FIREFOX_VISIBILITY_WORDS = Object.freeze({ always: "shown", never: "hidden" });
/** `[updates]` (docs/specs/m6a-updater.md, Security and privacy, "Off"; docs/specs/whats-new.md,
 * decision 17). */
const UPDATES_KEYS = ["check", "release_notes"];
/** The older name of `[updates] release_notes`, still read (docs/specs/whats-new.md, decision 17):
 * 0.1.32 and 0.1.33 documented it, and `[updates]` refuses a key it does not know. */
const UPDATES_OLD_RELEASE_NOTES = "whats_new";
/** `[mcp]` (docs/specs/vimma-mcp.md, decision 26) and its bounds. */
const MCP_KEYS = [
  "enabled",
  "workspace",
  "ask_timeout",
  "grant_minutes",
  "grant_max_minutes",
  "max_read_chars",
  "notify",
  "download_dir",
  "download_max_mb",
  "clamav_max_age_days",
  "open_per_minute",
  "load_per_minute",
  // docs/specs/agent-one-question.md behaviour 16: the tabs one agent session may hold open.
  "max_tabs",
  // docs/specs/agent-one-question.md decision 9: when an agent is asked.
  "ask",
  // docs/specs/agent-apis.md behaviour 4: the most API calls of one agent connection a minute.
  "api_per_minute",
  // docs/specs/agent-apis.md behaviour 22: whether an agent may propose a service.
  "api_propose",
  // docs/specs/agent-export.md behaviour 9: the most characters of a vimma_save file.
  "save_max_chars",
  // docs/specs/recorded-apis.md behaviour 34: the caps of a recording and of a recorded service.
  "record_max_minutes",
  "record_max_requests",
  "recorded_reads_per_day",
  "recorded_writes_per_day",
  // docs/specs/agent-browser-parity.md P24: the hosts every agent task starts with.
  "sites",
];
export const MCP_BOUNDS = Object.freeze({
  askTimeout: Object.freeze({ min: 10, max: 300 }),
  grantMaxMinutes: Object.freeze({ min: 1, max: 1440 }),
  maxReadChars: Object.freeze({ min: 1000, max: 500000 }),
  downloadMaxMb: Object.freeze({ min: 1, max: 4096 }),
  clamavMaxAgeDays: Object.freeze({ min: 1, max: 90 }),
  // vimma-mcp decision 46: at least 1, since a limit stays on; at most 600 (ten a second), past
  // which an agent's own round trips are slower than the limit and it would bound nothing.
  openPerMinute: Object.freeze({ min: 1, max: 600 }),
  loadPerMinute: Object.freeze({ min: 1, max: 600 }),
  // docs/specs/agent-one-question.md decision 16.
  maxTabs: Object.freeze({ min: MAX_TABS.min, max: MAX_TABS.max }),
  // docs/specs/agent-apis.md decision 17: the same bounds, for the same reasons.
  apiPerMinute: Object.freeze({ min: 1, max: 600 }),
  // docs/specs/agent-export.md decision 17: 1,000 keeps a save useful; 5,000,000 keeps the text,
  // held whole in memory and shown whole by `:mcp request`, near save_as's 5 MiB.
  saveMaxChars: Object.freeze({ min: SAVE_MAX_CHARS.min, max: SAVE_MAX_CHARS.max }),
  // docs/specs/recorded-apis.md behaviour 34. Every lower bound keeps its cap on: no value turns
  // one off. 0 writes a day is allowed, since it is the tightest cap (no recorded write at all).
  recordMaxMinutes: Object.freeze({ min: 1, max: 120 }),
  recordMaxRequests: Object.freeze({ min: 10, max: 5000 }),
  recordedReadsPerDay: Object.freeze({ min: 1, max: 5000 }),
  recordedWritesPerDay: Object.freeze({ min: 0, max: 1000 }),
});

/**
 * The recorded-apis caps (behaviour 34) share one branch of validateMcp, each with its own bound
 * and unit; their defaults are DEFAULT_CONFIG's.
 */
const RECORDED_CAP_KEYS = Object.freeze({
  record_max_minutes: { field: "recordMaxMinutes", unit: " (minutes)" },
  record_max_requests: { field: "recordMaxRequests", unit: " (requests)" },
  recorded_reads_per_day: { field: "recordedReadsPerDay", unit: " (per day)" },
  recorded_writes_per_day: { field: "recordedWritesPerDay", unit: " (per day)" },
} satisfies Record<string, { field: keyof typeof MCP_BOUNDS; unit: string }>);

/**
 * `[agent]`'s defaults (docs/specs/builtin-agent.md B10, B17). Kept here rather than in
 * DEFAULT_CONFIG while the built-in agent is unfinished, so defaults.toml does not list it.
 * The budgets are agent-budget.ts's DEFAULT_LIMITS. `keep_results` has no default here: unset
 * (null), it depends on the provider (agent-loop.ts, keepResultsFor).
 */
export const AGENT_DEFAULTS = Object.freeze({
  maxRunning: 3,
  maxSteps: null,
  maxTokens: 2_000_000,
  maxCost: 2,
});
const AGENT_KEYS = [
  "default",
  "local_only",
  "max_running",
  "max_steps",
  "max_tokens",
  "max_cost",
  "keep_days",
  "keep_results",
  "tools",
  "providers",
];
const AGENT_PROVIDER_KEYS = [
  "name",
  "kind",
  "endpoint",
  "model",
  "vision",
  "price_in",
  "price_out",
  "tools",
];
/** `tools`' values (docs/specs/agent-tools-core.md behaviour 1). */
const TOOLS_PROFILES = ["core", "full"];
/** An agent CLI provider's keys (docs/specs/builtin-agent-cli.md, Behaviour 2). */
const AGENT_CLI_KEYS = ["name", "kind", "cli", "model", "max_minutes"];

/**
 * Every setting the parser takes, by table, from the same lists it checks against. docs/config.md
 * must have a row for each (tools/config-reference). Tables whose keys you choose, such as
 * `[keys]`, `[modal.<mode>]`, `[unbind]`, `[addons.keys]` and `[search.aliases]`, are not here.
 * Used by tools/config-reference/test/config-reference.test.ts.
 */
export const CONFIG_SETTINGS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  modal: MODAL_KEYS,
  firefox: FIREFOX_KEYS,
  "workspaces.<name>": WORKSPACE_KEYS,
  theme: THEME_KEYS.filter((k) => k !== "colors"),
  panes: PANES_KEYS,
  "sites.<host>": SITE_KEYS,
  routes: ROUTE_KEYS,
  routing: ROUTING_KEYS,
  bookmarks: BOOKMARKS_KEYS,
  private: PRIVATE_KEYS,
  mcp: MCP_KEYS,
  ui: UI_KEYS,
  search: SEARCH_KEYS.filter((k) => k !== "aliases"),
  updates: UPDATES_KEYS,
  agent: AGENT_KEYS.filter((k) => k !== "providers"),
  "agent.providers": [...new Set([...AGENT_PROVIDER_KEYS, ...AGENT_CLI_KEYS])],
  panel: PANEL_KEYS,
  scroll: SCROLL_KEYS,
  statusbar: STATUSBAR_KEYS,
  downloads: DOWNLOADS_KEYS,
  files: FILES_KEYS,
  tabs: TABS_KEYS,
  passwords: PASSWORDS_KEYS,
});
/**
 * Keys that would make config.toml name a program, its arguments or its environment: a file
 * users copy from others must never run a command (security.md F3; builtin-agent-cli C4).
 */
const PROGRAM_KEYS = new Set(["command", "path", "args", "env"]);
const PROGRAM_IN_CONFIG =
  "a CLI provider names no program, arguments or environment: setup confirms the program's path";
const PROVIDER_KINDS = ["openai", "anthropic", "cli"];
/** Fields that would hold a key or a password: config.toml is shared and kept in dotfiles (B8). */
const SECRET_KEYS = new Set(["key", "api_key", "apikey", "token", "password", "secret"]);
const SECRET_IN_CONFIG =
  "an API key must not be in config.toml: Vimma keeps it in login storage, set in the agent's setup";
/** An unknown key of `[agent]`, a provider or `[mcp]` named like a credential (#1474). */
const SECRET_LIKE = /key|token|secret|passw|auth|bearer|credential/i;
const MAX_PROVIDER_NAME = 32;

/** The private workspace's name (privatews.ts): never the agent workspace's. */
const PRIVATE_WORKSPACE_NAME = "private";
const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const DOMAIN = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*\\.?$`, "i");
// Hex digits, dots and colons, bracketed or not; with a colon (tested apart: a pattern placing
// the colon inside the run backtracks quadratically on a long key).
const IPV6 = /^(?:\[[0-9a-f:.]*\]|[0-9a-f:.]*)$/i;
const BAD_HOST = 'must be a hostname like "docs.google.com", without scheme, port, path or *';
const MAX_TIMEOUT_MS = 10000;
export const MAX_WORKSPACE_NAME = 32;
const MAX_FONT = 200;
const FONT_FORBIDDEN = /["';{}\\<>]/;
const HOME = /^(?:https?:\/\/|about:)\S+$/;

const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

export type Problem = { path: Path; message: string; suggestion?: string };

/**
 * A `[sites."<host>"]` key: a hostname as `URL.hostname` gives it (a domain, an IPv4 address or
 * an IPv6 address, bracketed or not), optionally with a trailing dot.
 */
const isSiteHost = (host: string) => DOMAIN.test(host) || (host.includes(":") && IPV6.test(host));

/**
 * The same host as matchSiteRule compares it: case, a trailing dot and IPv6 brackets ignored.
 */
const siteKey = (host: string) =>
  // Stryker disable next-line MethodExpression: isSiteHost passes ASCII hosts only; either case compares the same
  host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[(.*)\]$/, "$1");

/**
 * What the user probably meant by a key that is not a hostname: the host of a URL, a host
 * without its port, a wildcard domain without `*.` (a rule already covers subdomains).
 */
function hostSuggestion(key: string): string | undefined {
  const host = key
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^\*\./, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d*$/, "");
  // Stryker disable next-line ConditionalExpression: the one caller asks only for a key isSiteHost refused, so an unchanged key is refused again
  return host !== key && isSiteHost(host) ? host : undefined;
}

function isHintCharset(chars: unknown): boolean {
  try {
    hintLabels(0, chars as string);
    return true;
  } /* Stryker disable next-line BlockStatement: the one caller reads undefined as false */ catch {
    return false;
  }
}

/**
 * docs/specs/command-chains.md behaviour 15 (since changed): a `[commands]` line or a `:` binding
 * with a step that ran a skipped name, by its full name or a short form, is left out with a
 * warning, because a key or chain meant for the user's own command must never start a different,
 * possibly destructive, built-in one. A `:` binding that ran a `[commands]` line left out so is
 * left out too. Each step is read with the names as written, before any was skipped, so that a
 * short form that named the user's command is caught rather than refusing the file.
 * @param written  `[commands]` as written, the skipped names included
 */
function skipRunsOfClashed(
  raw: Record<string, unknown>,
  written: Record<string, string>,
  clashed: Map<string, string>,
  warnings: Problem[],
) {
  const dropped = new Set<string>();
  /** Why `line` must not run now, or undefined. */
  const why = (line: string) => {
    for (const step of splitChain(line)) {
      const word = /^[\s:]*([^\s:]\S*)/.exec(step)?.[1]?.toLowerCase();
      // Stryker disable next-line ConditionalExpression: a step without a word parses as empty, which names no command, so the check below skips it too
      if (word === undefined) continue;
      const parsed = parseCommandLine(step, { commands: written });
      const name = clashed.has(word) ? word : parsed.kind === "user" ? parsed.command : undefined;
      if (name === undefined || !(clashed.has(name) || dropped.has(name))) continue;
      const shown = name === word ? `:${name}` : `:${name} (as :${word})`;
      const clash = clashed.get(name);
      return clash ? `runs ${shown}, which is now ${clash}` : `runs ${shown}, which was left out`;
    }
    return undefined;
  };
  // Stryker disable next-line ConditionalExpression: a name clashes only in a [commands] table, so the one caller comes here with one
  if (isTable(raw.commands)) {
    for (const [name, v] of Object.entries(raw.commands)) {
      const reason = typeof v === "string" ? why(v) : undefined;
      if (!reason) continue;
      warnings.push({ path: ["commands", name], message: `${reason}; it is left out` });
      dropped.add(name);
      delete raw.commands[name];
    }
  }
  if (!isTable(raw.modal)) return;
  for (const [mode, t] of Object.entries(raw.modal)) {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: validate has already deleted an unknown mode or failed the file on it, and fails it on a mode that is not a table, whose warnings are then dropped
    if (!isKeymapTable(mode) || !isTable(t)) continue;
    for (const [text, v] of Object.entries(t)) {
      if (typeof v !== "string" || !v.startsWith(":")) continue;
      const reason = why(v);
      if (!reason) continue;
      warnings.push({ path: ["modal", mode, text], message: `${reason}; it is unbound` });
      delete t[text];
    }
  }
}

/**
 * Checks every table and value and returns every problem; keymap contents are left to
 * compileKeymap. A `schema` line, which older files carry, is accepted with any value and ignored
 * (spec m5-core-config-and-theme, "Since changed": no schema).
 * @param warnings  receives what is left out without failing the file
 */
// Stryker disable next-line ArrayDeclaration: parseConfig, the only caller, always passes its own warnings list
function validate(raw: Record<string, unknown>, warnings: Problem[] = []): Problem[] {
  const problems: Problem[] = [];
  const fail = (path: Path, message: string, suggestion?: string) =>
    problems.push(suggestion ? { path, message, suggestion } : { path, message });
  const typeError = (path: Path, v: unknown, expected: string) =>
    fail(path, `expected ${expected}, got ${tomlTypeName(v)}`);
  const table = (path: Path, v: unknown): v is Record<string, unknown> => {
    if (isTable(v)) return true;
    typeError(path, v, "a table");
    return false;
  };
  const unknownKey = (path: Path, key: string, known: readonly string[]) => {
    // A `keys.prefix = …` line pasted below another table's header lands in that table as a
    // table of its own (#1270); a plain value or a near miss is an ordinary unknown key.
    let parent: Record<string | number, unknown> = raw;
    for (const seg of path.slice(0, -1)) {
      parent = parent[seg] as Record<string | number, unknown>;
    }
    const v = parent[key];
    const near = closest(key, known);
    if (path.length > 1 && TOP_KEYS.includes(key) && isTable(v) && !near) {
      fail(path, `unknown key "${key}": a ${key}.… line belongs under [${key}], without "${key}."`);
    } else if ((path[0] === "agent" || path[0] === "mcp") && SECRET_LIKE.test(key)) {
      // A credential-looking name where a provider's settings live keeps B8's nudge: the key
      // belongs in login storage, not in a file that may be shared.
      fail(path, SECRET_IN_CONFIG);
    } else if (
      near ||
      // Stryker disable next-line ConditionalExpression,EqualityOperator: a path of one key comes only from a top-level key that is not in TOP_KEYS
      (path.length > 1 && TOP_KEYS.includes(key)) ||
      path[0] === "updates" ||
      strayCheck({ [key]: v })
    ) {
      // A table's name under another table is a misplaced line, not a newer key. `[updates]`,
      // and a boolean `check` anywhere, fail closed: the file may mean an opt-out of update
      // checks (docs/specs/m6a-updater.md decision 31).
      fail(path, `unknown key "${key}"`, near);
    } else {
      // Most likely a key a newer Vimma added, in a file shared between versions: only it is
      // left out, so that the older build still loads the rest (#1474). A near miss of a key
      // this build knows is a typo, and stays an error.
      warnings.push({ path, message: `unknown key "${key}"; skipped` });
      delete parent[key];
    }
  };

  for (const [key, v] of Object.entries(raw)) {
    // A `schema` line, which older files carry, is ignored; it is no key to suggest (#1379).
    if (key === SCHEMA_KEY) continue;
    if (!TOP_KEYS.includes(key)) unknownKey([key], key, TOP_KEYS);
    else if (key === "routes") {
      // An array of tables (workspace-routing); routes.ts checks it.
      for (const p of validateRoutes(v)) problems.push({ ...p, path: [key, ...p.path] });
    } else table([key], v);
  }

  if (isTable(raw.modal)) {
    for (const [key, v] of Object.entries(raw.modal)) {
      const path = ["modal", key];
      if (key === "leader") {
        if (typeof v !== "string") typeError(path, v, "a key string");
      } else if (key === "timeout_ms") {
        if (typeof v !== "bigint") typeError(path, v, "an integer");
        else if (v < 0n || v > BigInt(MAX_TIMEOUT_MS)) {
          fail(path, `must be an integer between 0 and ${MAX_TIMEOUT_MS}`);
        }
      } else if (key === "hint_chars") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!isHintCharset(v)) {
          fail(path, "must be at least 2 distinct characters, none uppercase or whitespace");
        }
      } else if (key === "hint_filter") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!HINT_FILTER_MODES.includes(v)) {
          fail(path, 'must be "label" or "text"', closest(v, HINT_FILTER_MODES));
        }
      } else if (key === "insert_editing") {
        if (typeof v !== "boolean") typeError(path, v, "a boolean");
      } else if (isKeymapTable(key)) {
        table(path, v);
      } else {
        unknownKey(path, key, [...MODES, "pdf", ...MODAL_KEYS]);
      }
    }
  }

  // An action this build does not know, with no close match, is most likely one a newer Vimma
  // added: only that binding is left out, as for an unknown key (#1474). A near miss of a real
  // action and a removed action stay errors (compileKeymap gives the suggestion or the reason),
  // and so does malformed key notation, a bad value like any other.
  const newerAction = (name: string) =>
    !resolveActionName(name) && !removedAction(name) && !suggestAction(name);
  if (isTable(raw.keys)) {
    for (const [name, v] of Object.entries(raw.keys)) {
      if (name === "prefix" || resolveActionName(name)) continue;
      const path = ["keys", name];
      if ((TOP_KEYS.includes(name) && isTable(v)) || strayCheck({ [name]: v })) {
        // A misplaced table's line (#1270) or an update opt-out: unknownKey's errors.
        // Stryker disable next-line ArrayDeclaration: no near miss is wanted, and no key is near "Stryker was here"
        unknownKey(path, name, []);
        continue;
      }
      if (!newerAction(name)) continue;
      warnings.push({ path, message: `unknown action "${name}"; skipped` });
      delete raw.keys[name];
    }
  }
  if (isTable(raw.modal)) {
    for (const [mode, t] of Object.entries(raw.modal)) {
      if (!isKeymapTable(mode) || !isTable(t)) continue;
      for (const [text, v] of Object.entries(t)) {
        if (typeof v !== "string" || v.startsWith(":") || !newerAction(v)) continue;
        warnings.push({ path: ["modal", mode, text], message: `unknown action "${v}"; skipped` });
        delete t[text];
      }
    }
  }

  if (isTable(raw.firefox)) {
    for (const [key, v] of Object.entries(raw.firefox)) {
      const path = ["firefox", key];
      if (!FIREFOX_KEYS.includes(key)) {
        unknownKey(path, key, FIREFOX_KEYS);
        continue;
      }
      if (key === "disable" && v === "all") continue;
      if (!Array.isArray(v)) {
        if (key === "disable") fail(path, FIREFOX_DISABLE);
        else typeError(path, v, "a list of key strings");
        continue;
      }
      v.forEach((chord, i) => {
        const at = [...path, i];
        if (typeof chord !== "string") {
          typeError(at, chord, "a key string");
          return;
        }
        try {
          const c = parseKey(chord);
          // Firefox's stop (esc, shift+esc) is the inventory's only key without ctrl, alt or meta
          // that `all` turns off and a user can want back (docs/specs/firefox-keys.md decision 9).
          if (!isShortcutChord(c) && !["esc", "shift+esc"].includes(formatKey(c))) {
            fail(
              at,
              "Firefox's shortcuts have ctrl, alt or meta, are function keys, or are esc or shift+esc",
            );
          }
        } catch (e) {
          /* c8 ignore next */
          // Stryker disable next-line ConditionalExpression: parseKeys throws only KeyNotationError, so the rethrow never runs
          if (!(e instanceof KeyNotationError)) throw e;
          fail(at, e.message);
        }
      });
    }
  }

  // docs/specs/command-chains.md behaviours 14 and 15 (since changed); compileKeymap parses each
  // line.
  /** Each `[commands]` name skipped for a clash, with what it clashes with. */
  const clashed = new Map<string, string>();
  const written = isTable(raw.commands)
    ? Object.fromEntries(
        // Stryker disable next-line MethodExpression,ConditionalExpression: a line that is not a string fails the file, whose warnings (the only output this list changes) are then dropped
        Object.entries(raw.commands).filter((e): e is [string, string] => typeof e[1] === "string"),
      )
    : {};
  if (isTable(raw.commands)) {
    for (const [name, v] of Object.entries(raw.commands)) {
      const path = ["commands", name];
      const clash = USER_COMMAND_NAME.test(name) ? userCommandClash(name) : undefined;
      if (!USER_COMMAND_NAME.test(name)) {
        fail(
          path,
          "a command's name is 1 to 32 lower-case letters, digits and _, starting with a letter",
        );
      } else if (clash) {
        // Behaviour 15 (since changed): only this name is dropped, so that a command a newer
        // Vimma adds never costs the user the rest of the file.
        warnings.push({ path, message: `"${name}" is ${clash}; rename it: skipped` });
        clashed.set(name, clash);
        delete raw.commands[name];
      } else if (typeof v !== "string") typeError(path, v, "a command line");
    }
  }
  // Stryker disable next-line ConditionalExpression: a shortcut; with no clashed name skipRunsOfClashed finds no step to leave out
  if (clashed.size) skipRunsOfClashed(raw, written, clashed, warnings);

  // docs/specs/unbind-all.md behaviour 7: `all` is a switch, a mode a list or "all".
  if (isTable(raw.unbind)) {
    for (const [mode, v] of Object.entries(raw.unbind)) {
      const path = ["unbind", mode];
      if (mode === "all") {
        if (typeof v !== "boolean") typeError(path, v, "true or false");
      } else if (!isKeymapTable(mode)) {
        fail(path, `unknown mode "${mode}"`, closest(mode, ["all", ...MODES, "pdf"]));
      } else if (!Array.isArray(v) && v !== "all") {
        const message = `expected a list of keys or "all", got ${tomlTypeName(v)}`;
        // Stryker disable next-line ConditionalExpression: closest finds nothing for a value that is not a string (it has no length)
        fail(path, message, typeof v === "string" ? closest(v, ["all"]) : undefined);
      }
    }
  }

  if (isTable(raw.workspaces)) {
    for (const [name, ws] of Object.entries(raw.workspaces)) {
      const path = ["workspaces", name];
      const length = [...name].length;
      if (length < 1 || length > MAX_WORKSPACE_NAME) {
        fail(path, `workspace name must be 1 to ${MAX_WORKSPACE_NAME} characters`);
        continue;
      }
      if (hasControl(name)) {
        fail(path, "workspace name must not contain control characters");
        continue;
      }
      if (!table(path, ws)) continue;
      for (const [key, v] of Object.entries(ws)) {
        const at = [...path, key];
        if (key === "color") {
          if (typeof v !== "string") typeError(at, v, "a string");
          else if (!CONTAINER_COLORS.includes(v) && !Object.hasOwn(COLOR_ALIASES, v)) {
            fail(
              at,
              `unknown colour "${v}"`,
              closest(v, [...CONTAINER_COLORS, ...Object.keys(COLOR_ALIASES)]),
            );
          }
        } else if (key === "icon") {
          if (typeof v !== "string") typeError(at, v, "a string");
          else if (!CONTAINER_ICONS.includes(v))
            fail(at, `unknown icon "${v}"`, closest(v, CONTAINER_ICONS));
        } else if (key === "home") {
          if (typeof v !== "string") typeError(at, v, "a string");
          else if (!HOME.test(v))
            fail(at, "must be an http://, https:// or about: URL without spaces");
        } else if (key === "autofill") {
          if (typeof v !== "boolean") typeError(at, v, "a boolean");
        } else {
          unknownKey(at, key, WORKSPACE_KEYS);
        }
      }
    }
  }

  if (isTable(raw.panes)) {
    for (const [key, v] of Object.entries(raw.panes)) {
      const path = ["panes", key];
      if (key === "layout") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!PANES_LAYOUT_MODES.includes(v)) {
          fail(path, `must be "dwindle" or "manual"`, closest(v, PANES_LAYOUT_MODES));
        }
      } else if (key === "main_size") {
        if (typeof v !== "bigint") typeError(path, v, "an integer");
        else if (v < BigInt(MAIN_SIZE_MIN) || v > BigInt(MAIN_SIZE_MAX)) {
          fail(path, `must be an integer between ${MAIN_SIZE_MIN} and ${MAIN_SIZE_MAX} (percent)`);
        }
      } else if (key === "new_tab") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!PANES_NEW_TAB_MODES.includes(v)) {
          fail(path, `must be "alone" or "pane"`, closest(v, PANES_NEW_TAB_MODES));
        }
      } else if (key === "max_splits") {
        if (typeof v !== "bigint") typeError(path, v, "an integer");
        else if (v < 1n || v > BigInt(MAX_SPLITS_LIMIT)) {
          fail(path, `must be an integer between 1 and ${MAX_SPLITS_LIMIT}`);
        }
      } else if (key !== "max") unknownKey(path, key, PANES_KEYS);
      else if (typeof v !== "bigint") typeError(path, v, "an integer");
      else if (v < 1n || v > BigInt(PANES_MAX_LIMIT)) {
        fail(path, `must be an integer between 1 and ${PANES_MAX_LIMIT}`);
      }
    }
  }

  if (isTable(raw.bookmarks)) {
    for (const [key, v] of Object.entries(raw.bookmarks)) {
      const path = ["bookmarks", key];
      // An inline `[bookmarks.<workspace>]` table (docs/specs/bookmarks-file.md D2): its lines are
      // the mirror's to check (config/bookmarks-file.ts), so that a bad bookmark never stops the
      // rest of config.toml; a table named after a setting cannot be one (Behaviour 8).
      if (isTable(v)) {
        if (BOOKMARKS_SETTING_NAMES.includes(key)) fail(path, inlineSettingNameMessage(key));
        continue;
      }
      if (!BOOKMARKS_KEYS.includes(key)) unknownKey(path, key, BOOKMARKS_KEYS);
      else if (typeof v !== "string") typeError(path, v, "a string");
      else if (key === "bookmarklets") {
        // docs/specs/bookmarklets.md B1-B3: only this file sets who may run bookmarklets.
        if (!BOOKMARKLETS_SETTINGS.includes(v as BookmarkletsSetting)) {
          fail(path, 'must be "none", "user" or "agent"', closest(v, BOOKMARKLETS_SETTINGS));
        }
      } else if (key === "write_back") {
        // docs/specs/bookmarks-file.md Behaviour 9, D12: only config.toml says which changes
        // reach the bookmarks file.
        if (!WRITE_BACK_SETTINGS.includes(v as WriteBack)) {
          fail(path, 'must be "all", "vimma" or "none"', closest(v, WRITE_BACK_SETTINGS));
        }
      } else if (!BOOKMARKS_ROOTS.includes(v as BookmarksRoot)) {
        fail(path, 'must be "workspace", "toolbar" or "all"', closest(v, BOOKMARKS_ROOTS));
      }
    }
  }

  if (isTable(raw.routing)) {
    for (const [key, v] of Object.entries(raw.routing)) {
      const path = ["routing", key];
      if (!ROUTING_KEYS.includes(key)) unknownKey(path, key, ROUTING_KEYS);
      else if (typeof v !== "string") typeError(path, v, "a string");
      else if ([...v].length < 1 || [...v].length > MAX_WORKSPACE_NAME) {
        fail(path, `workspace name must be 1 to ${MAX_WORKSPACE_NAME} characters`);
      } else if (hasControl(v)) fail(path, "workspace name must not contain control characters");
    }
  }

  if (isTable(raw.panel)) {
    for (const [key, v] of Object.entries(raw.panel)) {
      const path = ["panel", key];
      if (key !== "numbers") unknownKey(path, key, PANEL_KEYS);
      else if (typeof v !== "string") typeError(path, v, "a string");
      else if (!PANEL_NUMBERS.includes(v as PanelNumbers)) {
        fail(path, 'must be "absolute", "relative" or "hybrid"', closest(v, PANEL_NUMBERS));
      }
    }
  }

  if (isTable(raw.scroll)) {
    for (const [key, v] of Object.entries(raw.scroll)) {
      const path = ["scroll", key];
      if (key !== "step") unknownKey(path, key, SCROLL_KEYS);
      else if (typeof v !== "bigint") typeError(path, v, "an integer");
      else if (v < BigInt(SCROLL_STEP_MIN) || v > BigInt(SCROLL_STEP_MAX)) {
        fail(
          path,
          `must be an integer between ${SCROLL_STEP_MIN} and ${SCROLL_STEP_MAX} (CSS pixels)`,
        );
      }
    }
  }

  if (isTable(raw.private)) {
    for (const [key, v] of Object.entries(raw.private)) {
      const path = ["private", key];
      if (key !== "placement") unknownKey(path, key, PRIVATE_KEYS);
      else if (typeof v !== "string") typeError(path, v, "a string");
      else if (!PRIVATE_PLACEMENTS.includes(v as PrivatePlacement)) {
        fail(path, 'must be "swap" or "window"', closest(v, PRIVATE_PLACEMENTS));
      }
    }
  }

  if (isTable(raw.ui)) {
    for (const [key, v] of Object.entries(raw.ui)) {
      const path = ["ui", key];
      if (!UI_KEYS.includes(key)) unknownKey(path, key, UI_KEYS);
      else if (key === "tabline_mouse") {
        // docs/specs/tab-line-mouse.md behaviour 1.
        if (typeof v !== "boolean") typeError(path, v, "a boolean");
      } else if (key === "tabline_width") {
        // docs/specs/tab-line.md decision 4; "auto" since issue #2844.
        const range = `must be "auto" or an integer between ${TABLINE_WIDTH.min} and ${TABLINE_WIDTH.max} (columns)`;
        if (typeof v === "string") {
          if (v !== "auto") fail(path, range);
        } else if (typeof v !== "bigint") typeError(path, v, 'an integer or "auto"');
        else if (v < BigInt(TABLINE_WIDTH.min) || v > BigInt(TABLINE_WIDTH.max)) fail(path, range);
      } else if (key === "notice_ms") {
        // docs/specs/m2-tab-keys.md (Since changed): the base every notice time scales with.
        if (typeof v !== "bigint") typeError(path, v, "an integer");
        else if (v < BigInt(NOTICE_BASE_MS.min) || v > BigInt(NOTICE_BASE_MS.max)) {
          fail(
            path,
            `must be an integer between ${NOTICE_BASE_MS.min} and ${NOTICE_BASE_MS.max} (milliseconds)`,
          );
        }
      } else if (typeof v !== "string") typeError(path, v, "a string");
      else if (key === "tabline") {
        if (!TABLINE_SETTINGS.includes(v as TabLineSetting)) {
          fail(path, 'must be "off", "always" or "auto"', closest(v, TABLINE_SETTINGS));
        }
      } else if (key === "urlbar_position") {
        if (!URLBAR_POSITIONS.includes(v as UrlbarPosition)) {
          fail(path, 'must be "top" or "center"', closest(v, URLBAR_POSITIONS));
        }
      } else if (key === "bookmarks_toolbar") {
        if (!BOOKMARKS_TOOLBAR_SETTINGS.includes(v as BookmarksToolbarSetting)) {
          const word = (FIREFOX_VISIBILITY_WORDS as Record<string, string>)[v];
          fail(
            path,
            'must be "shown", "hidden" or "newtab"',
            word ?? closest(v, BOOKMARKS_TOOLBAR_SETTINGS),
          );
        }
      } else if (!TOOLBAR_SETTINGS.includes(v as ToolbarSetting)) {
        fail(path, 'must be "shown" or "hidden"', closest(v, TOOLBAR_SETTINGS));
      }
    }
  }

  if (isTable(raw.statusbar)) {
    for (const [key, v] of Object.entries(raw.statusbar)) {
      const path = ["statusbar", key];
      if (key === "progress") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!PROGRESS_SETTINGS.includes(v as ProgressSetting)) {
          fail(path, 'must be "off", "line", "percent" or "both"', closest(v, PROGRESS_SETTINGS));
        }
      } else if (key === "show") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!STATUSBAR_SHOW_SETTINGS.includes(v as StatusbarShowSetting)) {
          fail(path, 'must be "always" or "auto"', closest(v, STATUSBAR_SHOW_SETTINGS));
        }
      } else if (key !== "tab") unknownKey(path, key, STATUSBAR_KEYS);
      else if (typeof v !== "boolean") typeError(path, v, "a boolean");
    }
  }

  if (isTable(raw.downloads)) {
    for (const [key, v] of Object.entries(raw.downloads)) {
      const path = ["downloads", key];
      if (key === "notify") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!DOWNLOAD_NOTIFY_VALUES.includes(v as DownloadNotify)) {
          fail(path, 'must be "plain", "names" or "off"', closest(v, DOWNLOAD_NOTIFY_VALUES));
        }
      } else if (key !== "notice") unknownKey(path, key, DOWNLOADS_KEYS);
      else if (typeof v !== "boolean") typeError(path, v, "a boolean");
    }
  }

  if (isTable(raw.files)) {
    for (const [key, v] of Object.entries(raw.files)) {
      const path = ["files", key];
      if (key !== "text_extensions") unknownKey(path, key, FILES_KEYS);
      // As `[mcp] sites`: a list of strings, or the file is not applied; an entry that is no
      // extension is reported and left out (resolveTextExtensions), and the rest still apply.
      else if (!Array.isArray(v)) typeError(path, v, "a list of extensions");
      else {
        const other = v.find((e) => typeof e !== "string");
        if (other !== undefined) typeError(path, other, "a list of extensions");
        else {
          for (const entry of v as string[]) {
            if (!TEXT_EXTENSION.test(entry)) {
              warnings.push({
                path,
                message:
                  `${quotedEntry(entry)} is not a file name ending: write 1 to 20 letters, ` +
                  "digits, _, + or -, without the dot; it is left out",
              });
            }
          }
        }
      }
    }
  }

  if (isTable(raw.tabs)) {
    for (const [key, v] of Object.entries(raw.tabs)) {
      const path = ["tabs", key];
      if (key === "sleep_on_low_memory") {
        // Decision 21: Firefox's low-memory unloader, on by default.
        if (typeof v !== "boolean") typeError(path, v, "a boolean");
      } else if (key === "close_last") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!CLOSE_LAST_VALUES.includes(v as CloseLast)) {
          fail(
            path,
            'must be "picker", "new_tab", "ask", "quit" or "keep"',
            closest(v, CLOSE_LAST_VALUES),
          );
        }
      } else if (key === "search_closed") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!TAB_SEARCH_CLOSED_VALUES.includes(v as TabSearchClosed)) {
          fail(path, 'must be "last", "ranked" or "off"', closest(v, TAB_SEARCH_CLOSED_VALUES));
        }
      } else if (key === "new_tab") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!NEW_TAB_PLACE_VALUES.includes(v as NewTabPlace)) {
          fail(path, 'must be "end", "after" or "before"', closest(v, NEW_TAB_PLACE_VALUES));
        }
      } else if (key !== "sleep_after") unknownKey(path, key, TABS_KEYS);
      else if (typeof v !== "bigint") typeError(path, v, "an integer");
      else if (v !== 0n && (v < BigInt(SLEEP_AFTER.min) || v > BigInt(SLEEP_AFTER.max))) {
        fail(
          path,
          `must be 0 (never) or an integer between ${SLEEP_AFTER.min} and ${SLEEP_AFTER.max} (minutes)`,
        );
      }
    }
  }

  if (isTable(raw.passwords)) {
    for (const [key, v] of Object.entries(raw.passwords)) {
      const path = ["passwords", key];
      if (!PASSWORDS_KEYS.includes(key)) unknownKey(path, key, PASSWORDS_KEYS);
      else if (key === "manager" || key === "fill_command") {
        // An add-on id or a command name, fixed when the file loads (security F13).
        const min = key === "manager" ? 1 : 0;
        if (typeof v !== "string") typeError(path, v, "a string");
        else if ([...v].length < min || [...v].length > MAX_LOGIN_SETTING) {
          fail(path, `must be ${min} to ${MAX_LOGIN_SETTING} characters`);
        } else if (hasControl(v)) fail(path, "must not contain control characters");
        else if (hasUnsafeTargetChar(v)) {
          fail(path, "must not contain a control or invisible character");
        }
      } else if (typeof v !== "boolean") typeError(path, v, "a boolean");
    }
  }

  if (isTable(raw.addons)) {
    for (const [key, v] of Object.entries(raw.addons)) {
      if (key === "keys") table(["addons", key], v);
      else unknownKey(["addons", key], key, ADDONS_KEYS);
    }
  }

  if (isTable(raw.updates)) {
    for (const [key, v] of Object.entries(raw.updates)) {
      const path = ["updates", key];
      if (key === UPDATES_OLD_RELEASE_NOTES) {
        if (typeof v !== "boolean") typeError(path, v, "a boolean");
        else {
          warnings.push({
            path,
            message:
              '"whats_new" is the older name of "release_notes" and still works; ' +
              "rename it to release_notes",
          });
        }
      } else if (!UPDATES_KEYS.includes(key)) unknownKey(path, key, UPDATES_KEYS);
      else if (typeof v !== "boolean") typeError(path, v, "a boolean");
    }
  }

  if (isTable(raw.mcp)) validateMcp(raw.mcp, { fail, typeError, unknownKey, warnings });

  if (isTable(raw.agent)) {
    validateAgent(raw.agent, { fail, typeError, unknownKey, warnings });
  }

  // docs/specs/search-engines.md, decision 2.
  if (isTable(raw.search)) problems.push(...validateSearch(raw.search, unknownKey));

  if (isTable(raw.sites)) {
    const seen: Map<string, string> = new Map();
    for (const [host, site] of Object.entries(raw.sites)) {
      const path = ["sites", host];
      if (!isSiteHost(host)) {
        fail(path, BAD_HOST, hostSuggestion(host));
        continue;
      }
      const first = seen.get(siteKey(host));
      if (first !== undefined) {
        fail(path, `same host as ${JSON.stringify(first)}`);
        continue;
      }
      seen.set(siteKey(host), host);
      if (!table(path, site)) continue;
      for (const [key, v] of Object.entries(site)) {
        const at = [...path, key];
        if (key === "unbind") {
          // Each entry's key is checked by compileKeymap, which knows the prefix
          // (docs/specs/site-unbind.md behaviour 4 and 5).
          if (!Array.isArray(v)) typeError(at, v, "a list of keys");
          else v.forEach((k, i) => typeof k !== "string" && typeError([...at, i], k, "a string"));
        } else if (key === "sleep") {
          // docs/specs/tab-sleep.md, decision 12.
          if (typeof v !== "boolean") typeError(at, v, "a boolean");
        } else if (key === "tab_color") {
          // docs/specs/tab-colors.md, behaviour 13: reported and left out, so a mistyped colour
          // never keeps the rest of the file from applying.
          const problem = tabColorProblem(v);
          if (problem) {
            warnings.push({ path: at, ...problem });
            delete (site as Record<string, unknown>)[key];
          }
        } else if (key !== "insert") unknownKey(at, key, SITE_KEYS);
        else if (typeof v !== "string") typeError(at, v, "a string");
        else if (!INSERT_SITE_MODES.includes(v as InsertSiteMode)) {
          fail(at, 'must be "auto", "never" or "always"', closest(v, INSERT_SITE_MODES));
        }
      }
    }
  }

  if (isTable(raw.theme)) {
    for (const [key, v] of Object.entries(raw.theme)) {
      const path = ["theme", key];
      if (key === "source") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!THEME_SOURCES.includes(v)) {
          fail(path, `must be "omarchy" or "file"`, closest(v, THEME_SOURCES));
        }
      } else if (key === "name") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (REMOVED_THEME_NAMES.includes(v)) {
          warnings.push({
            path,
            message:
              `"${v}" was removed: the built-in palette is "${DEFAULT_THEME_NAME}" (dark and ` +
              `light), used instead; for Omarchy's colours, use source = "omarchy"`,
          });
        } else if (!THEME_NAMES.includes(v)) {
          const names = THEME_NAMES.map((n) => `"${n}"`).join(" or ");
          const other = 'for other colours, use source = "omarchy" or [theme.colors]';
          fail(path, `must be ${names}; ${other}`, closest(v, THEME_NAMES));
        }
      } else if (key === "appearance") {
        // docs/specs/theme-appearance.md B1: left out, `:theme` (a pref) decides.
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!(APPEARANCES as readonly unknown[]).includes(v)) {
          fail(path, `must be "system", "dark" or "light"`, closest(v, [...APPEARANCES]));
        }
      } else if (key === "font") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (v.length < 1 || v.length > MAX_FONT)
          fail(path, `must be 1 to ${MAX_FONT} characters`);
        else if (FONT_FORBIDDEN.test(v) || hasControl(v)) {
          fail(path, `must not contain quotes, ; { } \\ < > or control characters`);
        }
      } else if (key === "font_size" || key === "hint_font_size") {
        // docs/specs/ui-font-size.md decision 9: refused, not clamped, with the range for any
        // value that is not one of its integers.
        if (typeof v !== "bigint" || v < BigInt(FONT_SIZE_MIN) || v > BigInt(FONT_SIZE_MAX)) {
          fail(path, FONT_SIZE_MESSAGE);
        }
      } else if (key === "colors") {
        if (!table(path, v)) continue;
        for (const [name, c] of Object.entries(v)) {
          const at = [...path, name];
          if (!THEME_COLOR_KEYS.includes(name)) {
            fail(at, `unknown colour key "${name}"`, closest(name, THEME_COLOR_KEYS));
          } else if (name === "mode") {
            if (c !== "dark" && c !== "light") fail(at, `must be "dark" or "light"`);
          } else if (!isHexColor(c)) {
            fail(at, `must be a hex colour like "#7aa2f7"`);
          }
        }
      } else {
        unknownKey(path, key, THEME_KEYS);
      }
    }
  }
  return problems;
}

/**
 * `[mcp]` (vimma-mcp decision 26): every value bounded, `grant_minutes` at most the
 * `grant_max_minutes` in force, `workspace` a workspace name that is not the private one's.
 */
function validateMcp(
  mcp: Record<string, unknown>,
  {
    fail,
    typeError,
    unknownKey,
    warnings,
  }: {
    fail: (path: Path, message: string, suggestion?: string) => void;
    typeError: (path: Path, v: unknown, expected: string) => void;
    unknownKey: (path: Path, key: string, known: readonly string[]) => void;
    warnings: Problem[];
  },
) {
  const integer = (path: Path, v: unknown, min: number, max: number, unit = "") => {
    if (typeof v !== "bigint") typeError(path, v, "an integer");
    else if (v < BigInt(min) || v > BigInt(max)) {
      fail(path, `must be an integer between ${min} and ${max}${unit}`);
    }
  };
  const max = mcp.grant_max_minutes;
  const { grantMaxMinutes: g } = MCP_BOUNDS;
  const maxValid = typeof max === "bigint" && max >= BigInt(g.min) && max <= BigInt(g.max);
  // Stryker disable next-line OptionalChaining: DEFAULT_CONFIG always has [mcp]
  const grantMax = maxValid ? Number(max) : DEFAULT_CONFIG.mcp?.grant_max_minutes;
  for (const [key, v] of Object.entries(mcp)) {
    const path = ["mcp", key];
    if (key === "enabled" || key === "notify") {
      if (typeof v !== "boolean") typeError(path, v, "a boolean");
    } else if (key === "workspace") {
      if (typeof v !== "string") typeError(path, v, "a string");
      else if ([...v].length < 1 || [...v].length > MAX_WORKSPACE_NAME) {
        fail(path, `must be 1 to ${MAX_WORKSPACE_NAME} characters`);
      } else if (hasControl(v)) fail(path, "must not contain control characters");
      else if (v === PRIVATE_WORKSPACE_NAME) {
        fail(path, `must not be "${PRIVATE_WORKSPACE_NAME}", the private workspace's name`);
      }
    } else if (key === "ask_timeout") {
      integer(path, v, MCP_BOUNDS.askTimeout.min, MCP_BOUNDS.askTimeout.max, " (seconds)");
    } else if (key === "grant_max_minutes") {
      integer(path, v, g.min, g.max, " (minutes)");
    } else if (key === "grant_minutes") {
      if (typeof v !== "bigint") typeError(path, v, "an integer");
      // 0: a bare `a` grants the whole connection (docs/specs/mcp-session-grants.md S1).
      else if (v < 0n || (grantMax !== undefined && v > BigInt(grantMax))) {
        fail(path, `must be an integer between 0 and grant_max_minutes (${grantMax})`);
      }
    } else if (key === "max_read_chars") {
      integer(path, v, MCP_BOUNDS.maxReadChars.min, MCP_BOUNDS.maxReadChars.max);
    } else if (key === "download_max_mb") {
      const { min, max: top } = MCP_BOUNDS.downloadMaxMb;
      integer(path, v, min, top, " (MB)");
    } else if (key === "clamav_max_age_days") {
      const { min, max: top } = MCP_BOUNDS.clamavMaxAgeDays;
      integer(path, v, min, top, " (days)");
    } else if (key === "open_per_minute" || key === "load_per_minute" || key === "api_per_minute") {
      const { min, max: top } =
        MCP_BOUNDS[
          // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral: the three per-minute bounds are the same
          key === "open_per_minute"
            ? "openPerMinute"
            : // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral: the three per-minute bounds are the same
              key === "load_per_minute"
              ? "loadPerMinute"
              : "apiPerMinute"
        ];
      integer(path, v, min, top, " (per minute)");
    } else if (key === "max_tabs") {
      integer(path, v, MCP_BOUNDS.maxTabs.min, MCP_BOUNDS.maxTabs.max);
    } else if (key === "ask") {
      // docs/specs/agent-one-question.md, new rule D: any other value is the careful mode, and
      // the rest of the file still applies, so a typo never leaves agents with fewer questions.
      if (v !== "start" && v !== "sends") {
        warnings.push({
          path,
          message: 'must be "start" or "sends": Vimma asks at each send until it is',
        });
      }
    } else if (Object.hasOwn(RECORDED_CAP_KEYS, key)) {
      const { field, unit } = RECORDED_CAP_KEYS[key as keyof typeof RECORDED_CAP_KEYS];
      const { min, max: top } = MCP_BOUNDS[field];
      integer(path, v, min, top, unit);
    } else if (key === "save_max_chars") {
      const { min, max: top } = MCP_BOUNDS.saveMaxChars;
      integer(path, v, min, top, " (characters)");
    } else if (key === "api_propose") {
      if (typeof v !== "string") typeError(path, v, "a string");
      else if (v !== "ask" && v !== "off")
        fail(path, 'must be "ask" or "off"', closest(v, ["ask", "off"]));
    } else if (key === "sites") {
      // P24: a list of strings, or the file is not applied; an entry that is no host name is
      // reported and left out (resolveMcp), so one typo does not undo the rest of the file.
      if (!Array.isArray(v)) typeError(path, v, "a list of host names");
      else {
        const other = v.find((e) => typeof e !== "string");
        if (other !== undefined) typeError(path, other, "a list of host names");
        else {
          for (const entry of v as string[]) {
            const r = configSiteHost(entry);
            if ("problem" in r) {
              warnings.push({
                path,
                message: `${quotedEntry(entry)} is not a site: ${r.problem}; it is left out`,
              });
            }
          }
        }
      }
    } else if (key === "download_dir") {
      const problem = downloadDirProblem(v);
      if (problem === "type") typeError(path, v, "a string");
      else if (problem) fail(path, problem);
    } else unknownKey(path, key, MCP_KEYS);
  }
}

/**
 * `[agent]` (docs/specs/builtin-agent.md Behaviour 8-9): bounded numbers, providers by endpoint
 * and model only, a key field an error whose message never repeats the value (B8), and every
 * endpoint checked as each request is (B11), `local_only` included.
 */
function validateAgent(
  agent: Record<string, unknown>,
  {
    fail,
    typeError,
    unknownKey,
    warnings,
  }: {
    fail: (path: Path, message: string, suggestion?: string) => void;
    typeError: (path: Path, v: unknown, expected: string) => void;
    unknownKey: (path: Path, key: string, known: readonly string[]) => void;
    warnings: Problem[];
  },
) {
  const integer = (path: Path, v: unknown, min: number, max: number, unit = "") => {
    if (typeof v !== "bigint") typeError(path, v, "an integer");
    else if (v < BigInt(min) || v > BigInt(max)) {
      fail(path, `must be an integer between ${min} and ${max}${unit}`);
    }
  };
  const text = (path: Path, v: unknown, max: number): boolean => {
    if (typeof v !== "string") typeError(path, v, "a string");
    else if ([...v].length < 1 || [...v].length > max) fail(path, `must be 1 to ${max} characters`);
    else if (hasControl(v)) fail(path, "must not contain control characters");
    else return true;
    return false;
  };
  const toolsProfile = (path: Path, v: unknown) => {
    if (typeof v !== "string") typeError(path, v, "a string");
    else if (!TOOLS_PROFILES.includes(v)) {
      fail(path, 'must be "core" or "full"', closest(v, TOOLS_PROFILES));
    }
  };
  const localOnly = agent.local_only === true;
  for (const [key, v] of Object.entries(agent)) {
    const path = ["agent", key];
    // Stryker disable next-line MethodExpression,ConditionalExpression: a secret key the check misses reaches unknownKey, which fails it with the same message (SECRET_LIKE ignores case)
    if (SECRET_KEYS.has(key.toLowerCase())) fail(path, SECRET_IN_CONFIG);
    else if (key === "local_only") {
      if (typeof v !== "boolean") typeError(path, v, "a boolean");
    } else if (key === "default") text(path, v, MAX_PROVIDER_NAME);
    else if (key === "max_running") integer(path, v, 1, 10);
    else if (key === "max_steps") integer(path, v, 1, 100_000);
    else if (key === "max_tokens") integer(path, v, 1000, 100_000_000);
    else if (key === "keep_days") integer(path, v, 1, 3650, " (days)");
    else if (key === "keep_results") integer(path, v, 0, 1000);
    else if (key === "tools") toolsProfile(path, v);
    else if (key === "max_cost") {
      if (typeof v !== "number" && typeof v !== "bigint") typeError(path, v, "a number");
      else if (!(Number(v) > 0 && Number(v) <= 1000)) {
        fail(path, "must be a number above 0 and at most 1000");
      }
    } else if (key === "providers") {
      if (!Array.isArray(v)) typeError(path, v, "[[agent.providers]] tables");
    } else unknownKey(path, key, AGENT_KEYS);
  }
  const providers = Array.isArray(agent.providers) ? agent.providers : [];
  const names: Set<string> = new Set();
  providers.forEach((p, i) => {
    const at = ["agent", "providers", i];
    if (!isTable(p)) {
      typeError(at, p, "a table");
      return;
    }
    // `default` and the stored key name a provider by it (B24): it cannot be left out.
    if (!("name" in p)) fail(at, 'a provider needs "name"');
    if (p.kind === "cli") {
      validateCliProvider(p, at, {
        fail,
        typeError,
        unknownKey,
        text,
        localOnly,
        names,
        warnings,
      });
      return;
    }
    if (!("kind" in p && "endpoint" in p && "model" in p)) {
      fail(at, 'a provider needs "kind", "endpoint" and "model"');
    }
    if ("price_in" in p !== "price_out" in p) fail(at, "price_in and price_out go together");
    for (const [key, v] of Object.entries(p)) {
      const path = [...at, key];
      // Stryker disable next-line MethodExpression,ConditionalExpression: a secret key the check misses reaches unknownKey, which fails it with the same message (SECRET_LIKE ignores case)
      if (SECRET_KEYS.has(key.toLowerCase())) fail(path, SECRET_IN_CONFIG);
      else if (key === "name") {
        if (!text(path, v, MAX_PROVIDER_NAME)) continue;
        if (names.has(v as string)) fail(path, `a second provider named "${v}"`);
        names.add(v as string);
      } else if (key === "kind") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else if (!PROVIDER_KINDS.includes(v)) {
          fail(path, 'must be "openai", "anthropic" or "cli"', closest(v, PROVIDER_KINDS));
        }
      } else if (key === "endpoint") {
        if (typeof v !== "string") typeError(path, v, "a string");
        else {
          const refused = checkEndpoint(v, { localOnly });
          if (refused) fail(path, refused);
        }
      } else if (key === "model") text(path, v, MAX_MODEL);
      else if (key === "vision") {
        if (typeof v !== "boolean") typeError(path, v, "a boolean");
      } else if (key === "tools") toolsProfile(path, v);
      else if (key === "price_in" || key === "price_out") {
        if (typeof v !== "number" && typeof v !== "bigint") typeError(path, v, "a number");
        else if (!(Number(v) >= 0 && Number(v) <= MAX_PRICE)) {
          fail(path, `must be a number from 0 to ${MAX_PRICE} (per million tokens)`);
        }
      } else unknownKey(path, key, AGENT_PROVIDER_KEYS);
    }
  });
  if (typeof agent.default === "string" && !names.has(agent.default)) {
    fail(["agent", "default"], `no provider is named "${agent.default}"`);
  }
}

/**
 * An agent CLI provider (docs/specs/builtin-agent-cli.md Behaviour 2, 6, C4, C10, C11): which
 * supported CLI, its model and its time limit only. A program, its arguments or its
 * environment is an error, and so is `local_only`, since Vimma cannot see where a CLI sends
 * what it reads. A `cli` this build does not know is a warning and the provider is skipped
 * (resolveAgent), because a newer build's file, or one shared in dotfiles between versions,
 * must not take the rest of the file down with it; its other mistakes stay errors.
 */
function validateCliProvider(
  p: Record<string, unknown>,
  at: Path,
  {
    fail,
    typeError,
    unknownKey,
    text,
    localOnly,
    names,
    warnings,
  }: {
    fail: (path: Path, message: string, suggestion?: string) => void;
    typeError: (path: Path, v: unknown, expected: string) => void;
    unknownKey: (path: Path, key: string, known: readonly string[]) => void;
    text: (path: Path, v: unknown, max: number) => boolean;
    localOnly: boolean;
    names: Set<string>;
    warnings: Problem[];
  },
) {
  if (!("cli" in p)) fail(at, 'a CLI provider needs "cli"');
  for (const [key, v] of Object.entries(p)) {
    const path = [...at, key];
    // Stryker disable next-line MethodExpression,ConditionalExpression: a secret key the check misses reaches unknownKey, which fails it with the same message (SECRET_LIKE ignores case)
    if (SECRET_KEYS.has(key.toLowerCase())) fail(path, SECRET_IN_CONFIG);
    else if (PROGRAM_KEYS.has(key)) fail(path, PROGRAM_IN_CONFIG);
    else if (key === "kind") {
      if (localOnly) {
        fail(path, "an agent CLI may send page text off this machine ([agent] local_only)");
      }
    } else if (key === "name") {
      if (!text(path, v, MAX_PROVIDER_NAME)) continue;
      if (names.has(v as string)) fail(path, `a second provider named "${v}"`);
      names.add(v as string);
    } else if (key === "cli") {
      if (typeof v !== "string") typeError(path, v, "a string");
      else if (!CLI_IDS.includes(v)) {
        const quoted = CLI_IDS.map((c) => `"${c}"`);
        const ids =
          // Stryker disable next-line ConditionalExpression,EqualityOperator: Vimma knows several agent CLIs, so the list always has more than one
          quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}` : quoted[0];
        const suggestion = closest(v, [...CLI_IDS]);
        warnings.push({
          path,
          message: `unknown agent CLI ${JSON.stringify(v)}: this provider is skipped (this version knows ${ids})`,
          ...(suggestion ? { suggestion } : {}),
        });
      }
    } else if (key === "model") {
      // The rule the command line applies (C2), so a bad model is reported with its line.
      const problem = text(path, v, MAX_MODEL) && modelProblem(v as string);
      if (problem) fail(path, problem);
    } else if (key === "max_minutes") {
      if (typeof v !== "bigint") typeError(path, v, "an integer");
      else if (v < 1n || v > BigInt(MAX_MINUTES)) {
        fail(path, `must be an integer between 1 and ${MAX_MINUTES} (minutes)`);
      }
    } else if (key === "endpoint") {
      fail(path, "a CLI provider has no endpoint: the CLI decides where it sends requests");
    } else unknownKey(path, key, AGENT_CLI_KEYS);
  }
}

/**
 * A `[[agent.providers]]` table that validateAgent passed, its integers numbers (toNumbers): an
 * endpoint provider, or an agent CLI (validateCliProvider).
 */
export type AgentProviderInput = {
  name: string;
  kind: "openai" | "anthropic";
  endpoint: string;
  model: string;
  vision?: boolean;
  price_in?: number;
  price_out?: number;
  tools?: "core" | "full";
};
export type AgentCliProviderInput = {
  name: string;
  kind: "cli";
  cli: string;
  model?: string;
  max_minutes?: number;
};
/**
 * `[agent]` as validateAgent passed it, its integers numbers (toNumbers).
 */
export type AgentInput = {
  default?: string;
  local_only?: boolean;
  max_running?: number;
  max_steps?: number;
  max_tokens?: number;
  max_cost?: number;
  keep_days?: number;
  keep_results?: number;
  tools?: "core" | "full";
  providers?: (AgentProviderInput | AgentCliProviderInput)[];
};

/**
 * `[agent]` with the defaults filled in (camelCase, as ResolvedConfig keeps it).
 * @param agent valid
 */
function resolveAgent(agent: AgentInput | undefined): AgentConfig {
  const listed = Array.isArray(agent?.providers) ? agent.providers : [];
  const providers = listed.filter((p) => p.kind !== "cli" || CLI_IDS.includes(p.cli));
  // A default that names a skipped provider (validateCliProvider) sets none.
  // Stryker disable next-line OptionalChaining: without [agent] there are no providers, so this never runs
  const named = providers.some((p) => p.name === agent?.default);
  const num = <D extends number | null>(v: unknown, d: D): number | D =>
    v === undefined ? d : Number(v);
  return {
    // named: a provider's name, a string (validateAgent), equals it, so `[agent]` is there.
    default: named ? agent!.default! : null,
    localOnly: agent?.local_only ?? false,
    maxRunning: num(agent?.max_running, AGENT_DEFAULTS.maxRunning),
    maxSteps: num(agent?.max_steps, AGENT_DEFAULTS.maxSteps),
    maxTokens: num(agent?.max_tokens, AGENT_DEFAULTS.maxTokens),
    maxCost: num(agent?.max_cost, AGENT_DEFAULTS.maxCost),
    keepDays: num(agent?.keep_days, null),
    keepResults: num(agent?.keep_results, null),
    tools: agent?.tools ?? null,
    providers: providers.map((p) =>
      p.kind === "cli" ? resolveCliProvider(p) : resolveProvider(p),
    ),
  };
}

/**
 * A model provider, resolved.
 * @param p valid
 */
function resolveProvider(p: AgentProviderInput): AgentProviderConfig {
  return {
    name: p.name,
    kind: p.kind,
    endpoint: p.endpoint,
    model: p.model,
    // B7: a model that sees images is the rule for Anthropic's, the exception for local ones.
    vision: p.vision ?? p.kind === "anthropic",
    ...(p.price_in === undefined
      ? {}
      : { priceIn: Number(p.price_in), priceOut: Number(p.price_out) }),
    ...(p.tools === undefined ? {} : { tools: p.tools }),
  };
}

/**
 * An agent CLI provider, resolved: no endpoint (the CLI decides), no vision of Vimma's (its
 * screenshots go through vimma-ctl), and its time limit.
 * @param p valid
 */
function resolveCliProvider(p: AgentCliProviderInput): AgentProviderConfig {
  return {
    name: p.name,
    kind: "cli",
    cli: p.cli,
    endpoint: "",
    model: p.model ?? "",
    vision: false,
    maxMinutes: Number(p.max_minutes ?? DEFAULT_MAX_MINUTES),
  };
}

/**
 * Why `[mcp] download_dir` is not a quarantine folder (decision 31 b), or null: `~/…`,
 * `<downloads>/…` (the system's downloads folder, #1984) or an absolute path, never home, `/` or
 * the Downloads folder itself. The browser checks the real folders as well, when it uses them.
 * @returns `"type"` for a value that is not a string
 */
function downloadDirProblem(v: unknown): string | null {
  if (typeof v !== "string") return "type";
  if (hasControl(v)) return "must not contain control characters";
  if (v.startsWith("$")) return "must not start with $: write ~/ for your home folder";
  const token = v === DOWNLOADS_TOKEN || v.startsWith(`${DOWNLOADS_TOKEN}/`);
  if (!(token || v === "~" || v.startsWith("~/") || v.startsWith("/"))) {
    return `must start with ~/, / or ${DOWNLOADS_TOKEN}/`;
  }
  if (v.split("/").includes("..")) return "must not contain ..";
  // `~` stands for a home folder no real path can be: the checks see `~/…` as under home, and
  // `<downloads>` as the Downloads folder in it, so that `<downloads>` alone is that folder itself.
  const HOME = "/~";
  return quarantineProblem(resolveDownloadDir(v, HOME, `${HOME}/Downloads`), HOME);
}

/** `[files] text_extensions`' valid entries, lower-cased, each once in file order (behaviour 7). */
function resolveTextExtensions(entries: readonly string[]): string[] {
  const list: string[] = [];
  for (const entry of entries) {
    const ext = entry.toLowerCase();
    if (TEXT_EXTENSION.test(entry) && !list.includes(ext)) list.push(ext);
  }
  return list;
}

/** `[mcp] sites`' valid entries (P24), as configSiteHost writes them, each once in file order. */
function configSites(entries: readonly string[]): string[] {
  const hosts: string[] = [];
  for (const entry of entries) {
    const r = configSiteHost(entry);
    if ("host" in r && !hosts.includes(r.host)) hosts.push(r.host);
  }
  return hosts;
}

/**
 * `[mcp]` with the defaults filled in (camelCase, as ResolvedConfig keeps it).
 * @param mcp valid
 */
function resolveMcp(mcp: UserConfig["mcp"]): McpConfig {
  const d = DEFAULT_CONFIG.mcp as Required<Omit<NonNullable<UserConfig["mcp"]>, "enabled">>;
  return {
    ...(mcp?.enabled === undefined ? {} : { enabled: mcp.enabled }),
    workspace: mcp?.workspace ?? d.workspace,
    askTimeout: mcp?.ask_timeout ?? d.ask_timeout,
    grantMinutes: mcp?.grant_minutes ?? d.grant_minutes,
    grantMaxMinutes: mcp?.grant_max_minutes ?? d.grant_max_minutes,
    maxReadChars: mcp?.max_read_chars ?? d.max_read_chars,
    notify: mcp?.notify ?? d.notify,
    downloadDir: mcp?.download_dir ?? d.download_dir,
    downloadMaxMb: mcp?.download_max_mb ?? d.download_max_mb,
    clamavMaxAgeDays: mcp?.clamav_max_age_days ?? d.clamav_max_age_days,
    openPerMinute: mcp?.open_per_minute ?? d.open_per_minute,
    loadPerMinute: mcp?.load_per_minute ?? d.load_per_minute,
    maxTabs: mcp?.max_tabs ?? d.max_tabs,
    // New rule D: left out, the default; any value but the two, "sends" (validate warned).
    ask: mcp?.ask === undefined ? "start" : mcp.ask === "start" ? "start" : "sends",
    apiPerMinute: mcp?.api_per_minute ?? API_RATE.max,
    apiPropose: mcp?.api_propose === "off" ? "off" : "ask",
    saveMaxChars: mcp?.save_max_chars ?? d.save_max_chars,
    sites: configSites(mcp?.sites ?? d.sites),
    recordMaxMinutes: mcp?.record_max_minutes ?? d.record_max_minutes,
    recordMaxRequests: mcp?.record_max_requests ?? d.record_max_requests,
    recordedReadsPerDay: mcp?.recorded_reads_per_day ?? d.recorded_reads_per_day,
    recordedWritesPerDay: mcp?.recorded_writes_per_day ?? d.recorded_writes_per_day,
  };
}

/** UserConfig as validate() passed it: `[modal]`'s own settings have the types it checked. */
export type ValidUserConfig = UserConfig & {
  modal?: { hint_chars?: string; hint_filter?: "label" | "text"; insert_editing?: boolean };
};

/**
 * TOML integers parsed as BigInt back to numbers, once validation has bounded them.
 * @returns `v`'s shape, its BigInts numbers. The first overload stands for "validate() passed
 *   it": parseConfig calls this only on a config that validated, as the JSDoc cast it replaces did.
 */
function toNumbers(v: Record<string, unknown>): ValidUserConfig;
function toNumbers(v: unknown): unknown;
function toNumbers(v: unknown): unknown {
  if (typeof v === "bigint") return Number(v);
  // Stryker disable next-line ConditionalExpression: a list's integers (a provider's prices and max_minutes) are read through Number()
  if (Array.isArray(v)) return v.map(toNumbers);
  if (!isTable(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    Object.defineProperty(out, k, { value: toNumbers(x), enumerable: true, writable: true });
  }
  return out;
}

/**
 * `[firefox]` with the defaults filled in and every chord canonical, each once.
 * @param firefox valid
 */
function resolveFirefox(firefox: UserConfig["firefox"]): FirefoxKeySetting {
  const disable = firefox?.disable ?? "all";
  return {
    disable: disable === "all" ? "all" : [...new Set(disable.map(canonicalChord))],
    enable: [...new Set((firefox?.enable ?? []).map(canonicalChord))],
  };
}

/**
 * Fill every section of a valid config (as parsed) with defaults and normalise values.
 * @param workspaceOrder workspace names in file order; JS objects list
 *   number-like keys first, so parseConfig passes the order it read from the text
 * @param siteOrder `[sites]` hosts in file order, for the same reason
 */
export function mergeWithDefaults(
  user: ValidUserConfig,
  workspaceOrder?: string[],
  siteOrder?: string[],
): ResolvedConfig {
  const theme = user.theme ?? {};
  const defTheme = DEFAULT_CONFIG.theme as Required<NonNullable<UserConfig["theme"]>>;
  const defPasswords = DEFAULT_CONFIG.passwords as Required<NonNullable<UserConfig["passwords"]>>;
  const colors: Record<string, string> = {};
  for (const [k, v] of Object.entries(theme.colors ?? {}))
    colors[k] = isHexColor(v) ? normalizeHex(v) : v;
  return {
    keys: user.keys ?? {},
    modal: user.modal ?? {},
    unbind: user.unbind ?? {},
    commands: user.commands ?? {},
    workspaces: (workspaceOrder ?? Object.keys(user.workspaces ?? {})).map((name) => {
      const w = (user.workspaces as NonNullable<UserConfig["workspaces"]>)[name] ?? {};
      const color = w.color ?? WORKSPACE_DEFAULTS.color;
      return {
        name,
        color: (Object.hasOwn(COLOR_ALIASES, color) && COLOR_ALIASES[color]) || color,
        icon: w.icon ?? WORKSPACE_DEFAULTS.icon,
        ...(w.home === undefined ? {} : { home: w.home }),
        autofill: w.autofill ?? WORKSPACE_DEFAULTS.autofill,
      };
    }),
    theme: {
      source: theme.source ?? defTheme.source,
      // A name that is not built in gives the default; validate() lets only a removed one
      // (REMOVED_THEME_NAMES) through, with a warning.
      name:
        // Stryker disable next-line EqualityOperator: "vimma" is the one built-in palette and the default, so either way the name is the default's
        theme.name !== undefined && THEME_NAMES.includes(theme.name) ? theme.name : defTheme.name,
      // Only when the file sets it: config.toml then wins over `:theme` (theme-appearance B4).
      ...(theme.appearance === undefined ? {} : { appearance: theme.appearance }),
      font: theme.font ?? defTheme.font,
      fontSize: Number(theme.font_size ?? defTheme.font_size ?? FONT_SIZE_DEFAULT),
      // Only when the file sets it: left out, the labels follow font_size (issue #2846).
      ...(theme.hint_font_size === undefined ? {} : { hintFontSize: Number(theme.hint_font_size) }),
      colors,
    },
    panes: {
      max: user.panes?.max ?? PANES_MAX_DEFAULT,
      layout: user.panes?.layout ?? "dwindle",
      mainSize: (user.panes?.main_size ?? MAIN_SIZE_DEFAULT * 100) / 100,
      maxSplits: user.panes?.max_splits ?? MAX_SPLITS_DEFAULT,
      newTab: user.panes?.new_tab ?? "alone",
    },
    hintChars: user.modal?.hint_chars ?? DEFAULT_HINT_CHARS,
    hintFilter: user.modal?.hint_filter ?? "label",
    sites: (siteOrder ?? Object.keys(user.sites ?? {})).map((match) => ({
      match,
      insert: (user.sites as NonNullable<UserConfig["sites"]>)[match]?.insert ?? "auto",
      sleep: (user.sites as NonNullable<UserConfig["sites"]>)[match]?.sleep ?? true,
      ...siteTabColor((user.sites as NonNullable<UserConfig["sites"]>)[match]?.tab_color),
    })),
    routes: resolveRoutes(user.routes ?? []),
    routing: { defaultWorkspace: user.routing?.default_workspace ?? null },
    firefox: resolveFirefox(user.firefox),
    insertEditing: user.modal?.insert_editing ?? true,
    bookmarks: {
      root: user.bookmarks?.root ?? "workspace",
      bookmarklets: user.bookmarks?.bookmarklets ?? "none",
      writeBack: user.bookmarks?.write_back ?? "all",
    },
    panel: { numbers: user.panel?.numbers ?? "absolute" },
    scroll: { step: user.scroll?.step ?? SCROLL_STEP_DEFAULT },
    private: { placement: user.private?.placement ?? "swap" },
    mcp: resolveMcp(user.mcp),
    ui: {
      toolbar: user.ui?.toolbar ?? "hidden",
      toolbarSet: user.ui?.toolbar !== undefined,
      bookmarksToolbar: user.ui?.bookmarks_toolbar ?? null,
      pdfOutline: user.ui?.pdf_outline ?? "shown",
      tabline: user.ui?.tabline ?? "auto",
      tablineWidth: user.ui?.tabline_width ?? TABLINE_WIDTH.default,
      tablineMouse: user.ui?.tabline_mouse ?? false,
      noticeMs: user.ui?.notice_ms ?? NOTICE_BASE_MS.default,
      urlbarPosition: user.ui?.urlbar_position ?? "top",
    },
    statusbar: {
      tab: user.statusbar?.tab ?? true,
      progress: user.statusbar?.progress ?? PROGRESS_DEFAULT,
      show: user.statusbar?.show ?? "always",
    },
    downloads: {
      notice: user.downloads?.notice ?? true,
      notify: user.downloads?.notify ?? "plain",
    },
    files: {
      textExtensions: resolveTextExtensions(user.files?.text_extensions ?? TEXT_EXTENSIONS_DEFAULT),
    },
    tabs: {
      sleepAfter: user.tabs?.sleep_after ?? SLEEP_AFTER.default,
      sleepOnLowMemory: user.tabs?.sleep_on_low_memory ?? true,
      closeLast: user.tabs?.close_last ?? CLOSE_LAST_DEFAULT,
      searchClosed: user.tabs?.search_closed ?? TAB_SEARCH_CLOSED_DEFAULT,
      newTab: user.tabs?.new_tab ?? NEW_TAB_PLACE_DEFAULT,
    },
    // Firefox's defaults (decisions 6 and 8).
    passwords: {
      save: user.passwords?.save ?? true,
      fillOnLoad: user.passwords?.fill_on_load ?? true,
      manager: user.passwords?.manager ?? defPasswords.manager,
      fillCommand: user.passwords?.fill_command ?? defPasswords.fill_command,
    },
    search: resolveSearch(user.search),
    updates: {
      check: user.updates?.check ?? true,
      // release_notes decides when both are set (docs/specs/whats-new.md, decision 17).
      releaseNotes: user.updates?.release_notes ?? user.updates?.whats_new ?? true,
    },
    // validateAgent checked `[agent]` field by field; UserConfig keeps it as it was parsed.
    agent: resolveAgent(user.agent as AgentInput | undefined),
  };
}

export type ParseResult = {
  /** null whenever errors is non-empty */
  config: ResolvedConfig | null;
  keymap: Keymap | null;
  /** in file order */
  errors: ConfigError[];
  /**
   * what was left out of a file that applies, in file order: a provider whose `cli` this build
   * does not know; and what applies differently from the defaults: a default key that a `[keys]`
   * binding of the user's took (#1633)
   */
  warnings: ConfigError[];
};

/**
 * compileKeymap names actions canonically; a problem says what the user wrote (prev_workspace).
 * A message quotes the user's own text ("ctrl+previous_workspace") and names actions unquoted,
 * so only the unquoted parts are renamed.
 * @param at compileKeymap's path, `keys.previous_workspace[0]`
 */
function asWritten(at: string, message: string, user: UserConfig): Problem {
  let path = parsePath(at);
  // A quoted part, escapes included: a key text in JSON.stringify's quotes may hold a \".
  const parts = message.split(/("(?:[^"\\]|\\.)*")/);
  for (const written of Object.keys(user.keys ?? {})) {
    const name = resolveActionName(written)?.name;
    // With the action's own name in the file too, the problem is at whichever line it names.
    if (!name || name === written || Object.hasOwn(user.keys!, name)) continue;
    if (path[0] === "keys" && path[1] === name) path = ["keys", written, ...path.slice(2)];
    const word = new RegExp(`\\b${name}\\b`, "g");
    // Stryker disable next-line EqualityOperator: split() with one capture group gives an odd count, so i never equals the length
    for (let i = 0; i < parts.length; i += 2) parts[i] = parts[i]!.replace(word, written);
  }
  return { path, message: parts.join("") };
}

/** Where a problem is: its line, and its file when not the root (config-imports behaviour 20). */
export type Place = { line?: number; file?: string; filePath?: string };

/**
 * Where each key path of a config is: the line, and the file when not the root, of the value in
 * force (the last file that sets it), for problems found after the config applied, such as
 * `[search]`'s (docs/specs/config-imports.md behaviour 20). A text or files that do not parse or
 * merge locate nothing.
 */
export function keyPlaces(input: string | ConfigFiles): (path: Path) => Place {
  if (typeof input === "string") {
    const lineOf = locateKeys(input);
    return (path) => {
      const line = lineOf(path);
      return line === undefined ? {} : { line };
    };
  }
  if (input.errors.length) return () => ({});
  const merged = mergeConfigFiles(input);
  // Stryker disable next-line StringLiteral: a file without text sets no key, so no path is ever located in it
  const lineOfs = input.files.map((f) => locateKeys(f.text ?? ""));
  return (path) => {
    const i = merged.errors.length ? undefined : merged.origins.last(path);
    if (i === undefined) return {};
    const f = input.files[i]!;
    const line = lineOfs[i]!(path);
    return {
      ...(line === undefined ? {} : { line }),
      ...(f.root ? {} : { file: f.name, filePath: f.path }),
    };
  };
}

/**
 * @param input contents of config.toml, or config.toml with the files its `import` line names
 *   (readImports, docs/specs/config-imports.md): those are merged, then judged as one file
 *   (behaviour 14), and each problem names the file and line its key came from
 * @param options `mac`: compile over macOS's
 *   default keys (compileKeymap); `routesFile`: routes.toml is the routes file, so the text's
 *   `routes` and `[routing]` are left out before validation, and a stale rule there can neither
 *   apply nor keep the rest from applying (docs/specs/routes-file.md Behaviours 3 and 4).
 */
export function parseConfig(
  input: string | ConfigFiles,
  { mac = false, routesFile = false }: { mac?: boolean; routesFile?: boolean } = {},
): ParseResult {
  const failed = (errors: ConfigError[]): ParseResult => ({
    config: null,
    keymap: null,
    errors,
    warnings: [],
  });

  let raw: Record<string, unknown>;
  /** where a key path is, and its place in file order: the file's index, then the line */
  let placeOf: (path: Path, first?: boolean) => Place & { order: [number, number] };
  /** a key's file in merge order, for a key bound in two files (behaviour 12) */
  let fileOf: ((path: Path) => number) | undefined;
  const importWarnings: ConfigError[] = [];
  if (typeof input === "string") {
    const parsed = parseToml(input, { integersAsBigInt: true });
    if (!parsed.ok) return failed([{ path: "", ...parsed.error }]);
    raw = parsed.value;
    const lineOf = locateKeys(input);
    placeOf = (path) => {
      const line = lineOf(path);
      return { ...(line === undefined ? {} : { line }), order: [0, line ?? Infinity] };
    };
  } else {
    if (input.errors.length) return failed(input.errors);
    const merged = mergeConfigFiles(input);
    if (merged.errors.length) return failed(merged.errors);
    raw = merged.raw;
    const files = input.files;
    // Stryker disable next-line StringLiteral: a file without text sets no key, so no path is ever located in it
    const lineOfs = files.map((f) => locateKeys(f.text ?? ""));
    placeOf = (path, first = false) => {
      const i = (first ? merged.origins.first : merged.origins.last)(path);
      // Stryker disable next-line ObjectLiteral,ArrayDeclaration,ConditionalExpression: every problem and every workspace or site placed here is under a key some file set, so its file is known
      if (i === undefined) return { order: [Infinity, Infinity] };
      const f = files[i]!;
      const line = lineOfs[i]!(path);
      return {
        ...(line === undefined ? {} : { line }),
        ...(f.root ? {} : { file: f.name, filePath: f.path }),
        order: [i, line ?? Infinity],
      };
    };
    fileOf = (path) => merged.origins.last(path) ?? files.length;
    importWarnings.push(...input.warnings);
  }
  if (routesFile) {
    delete raw.routes;
    delete raw.routing;
  }
  const byPlace = (a: { order: number[] }, b: { order: number[] }) =>
    a.order[0]! - b.order[0]! || a.order[1]! - b.order[1]!;
  const located = (problems: Problem[]): ConfigError[] =>
    problems
      .map(({ path, message, suggestion }) => {
        const { order, ...place } = placeOf(path);
        const error = {
          ...place,
          path: formatPath(path),
          message,
          ...(suggestion ? { suggestion } : {}),
        };
        return { order, error };
      })
      .sort(byPlace)
      .map(({ error }) => error);

  const warnings: Problem[] = [];
  const problems = validate(raw, warnings);
  const user = toNumbers(raw);

  let keymap: Keymap | null = null;
  if (!problems.some((p) => KEYMAP_SECTIONS.has(p.path[0] as string))) {
    try {
      keymap = compileKeymap(
        {
          keys: user.keys,
          modal: user.modal,
          unbind: user.unbind,
          commands: user.commands,
          firefox: user.firefox,
          sites: user.sites,
          addons: user.addons,
        },
        { mac, ...(fileOf ? { placeOf: fileOf } : {}) },
      );
      for (const w of keymap.warnings) warnings.push(asWritten(w.path, w.message, user));
    } catch (e) {
      /* c8 ignore next */ // Stryker disable next-line ConditionalExpression: compileKeymap throws only KeymapError
      if (!(e instanceof KeymapError)) throw e;
      const { path, message } = asWritten(e.path, e.detail, user);
      problems.push({ path, message, ...(e.suggestion ? { suggestion: e.suggestion } : {}) });
    }
  }
  if (problems.length) return failed(located(problems));
  // Workspaces and sites in the order the files list them: the first file that names one, then
  // its line there (JS objects list number-like keys first).
  const fileOrder = (table: "workspaces" | "sites") =>
    Object.keys(user[table] ?? {})
      .map((name) => ({ name, order: placeOf([table, name], true).order }))
      .sort(byPlace)
      .map(({ name }) => name);
  return {
    config: mergeWithDefaults(user, fileOrder("workspaces"), fileOrder("sites")),
    keymap,
    errors: [],
    warnings: [...importWarnings, ...located(warnings)],
  };
}

/**
 * Apply new config text atomically: on any error the previous config stays active (plan M5).
 * @param active the config in use, null before the first load
 * @param options as parseConfig takes them
 * @returns kept: the text was not applied; `active` is the previous config, or the defaults.
 *   warnings: what an applied text left out or took from a default (parseConfig)
 */
export function reloadConfig(
  active: ActiveConfig | null,
  text: string | ConfigFiles,
  { mac = false, routesFile = false }: { mac?: boolean; routesFile?: boolean } = {},
): { active: ActiveConfig; errors: ConfigError[]; warnings: ConfigError[]; kept: boolean } {
  const r = parseConfig(text, { mac, routesFile });
  // Stryker disable next-line LogicalOperator: parseConfig returns a config and a keymap together or neither
  if (r.config && r.keymap) {
    return {
      active: { config: r.config, keymap: r.keymap },
      errors: [],
      warnings: r.warnings,
      kept: false,
    };
  }
  const fallback = active ?? {
    config: mergeWithDefaults({}),
    keymap: compileKeymap({}, { mac }),
  };
  return { active: fallback, errors: r.errors, warnings: [], kept: true };
}

/**
 * A boolean `check` in some table other than `[updates]`, such as `[ui.updates]` or `[ui]`: an
 * opt-out written in the wrong place. No other section has a `check` key.
 */
function strayCheck(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(strayCheck);
  if (!isTable(value)) return false;
  return Object.entries(value).some(
    ([k, v]) => (k === "check" && typeof v === "boolean") || strayCheck(v),
  );
}

/**
 * `[updates] check` as the file says it, even when the file as a whole has errors elsewhere
 * (docs/specs/m6a-updater.md decision 31): a boolean; "missing" when the TOML parses and says
 * nothing about it; null when it cannot be read (the TOML does not parse, `updates` is not a
 * table, `check` is not a boolean, `[updates]` has a key other than a boolean `release_notes` or
 * `whats_new` but no `check`, such as a misspelt `chekc = false`, the file has a top-level key
 * no section is named, such as `[update]`, or a boolean `check` sits in another table), since
 * the file may then mean `check = false`.
 */
export function rawUpdatesCheck(text: string): boolean | "missing" | null {
  const parsed = parseToml(text, { integersAsBigInt: true });
  if (!parsed.ok) return null;
  const { updates, ...rest } = parsed.value;
  // As parseConfig judges them: a table no section is named that is a near miss of one may be a
  // misspelt `[updates]`; any other is skipped there, so it holds nothing here either (#1474).
  const unknown = (key: string) =>
    key !== SCHEMA_KEY && !TOP_KEYS.includes(key) && closest(key, TOP_KEYS) !== undefined;
  if (Object.keys(rest).some(unknown) || strayCheck(rest)) return null;
  if (updates === undefined) return "missing";
  if (!isTable(updates)) return null;
  if (updates.check === undefined) {
    // A boolean `release_notes`, or `whats_new`, its older name, says nothing about checks
    // (docs/specs/whats-new.md, decision 17); any other key may be a misspelt `check`, and any
    // other value of either may hold a `check`.
    const harmless = ([k, v]: [string, unknown]) =>
      (k === "release_notes" || k === UPDATES_OLD_RELEASE_NOTES) && typeof v === "boolean";
    return Object.entries(updates).every(harmless) ? "missing" : null;
  }
  return typeof updates.check === "boolean" ? updates.check : null;
}

/**
 * `[updates] check` across config.toml and the files it imports (docs/specs/config-imports.md
 * behaviour 22, decision 14), for updatesCheckAfterRead as rawUpdatesCheck gives it for one file:
 * the last file in merge order that states a boolean `check` decides, "missing" when none does.
 * null when a file was not read (missing, unreadable, over a limit, an import line with an error,
 * so a path never followed) or does not parse, or any file's `check` cannot be read: one of them
 * may mean `check = false`. An optional file that is absent says nothing.
 */
export function rawUpdatesCheckFiles(cf: ConfigFiles): boolean | "missing" | null {
  if (!cf.complete) return null;
  let check: boolean | "missing" = "missing";
  for (const file of cf.files) {
    if (file.state === "absent") continue;
    if (file.text === undefined) return null;
    const r = rawUpdatesCheck(file.text);
    if (r === null) return null;
    if (r !== "missing") check = r;
  }
  return check;
}

/**
 * config.toml's text judged with the files its `import` line names, as the host last read them
 * (docs/specs/config-imports.md decision 7), for Vimma's writers: they edit config.toml alone,
 * but whether it loads, and which value is in force, are the merged config's.
 */
export type ConfigReader = {
  /** parseConfig over `text` and its imports; never reads a file the last read did not */
  parse: (text: string) => ParseResult;
  /** whether every file `text`'s import lines name was in the last read */
  fresh: (text: string) => boolean;
  /**
   * The imported file whose value at `path` is in force with config.toml as `text`; null when
   * config.toml holds it, no file does, or the files do not read (`parse` says why).
   * `shown`: its path with `~` for the home folder, for a message; `value`: the value in force.
   */
  heldIn: (
    text: string,
    path: Path,
  ) => { name: string; path: string; shown: string; value: unknown } | null;
};

/** A writer's refusal when config.toml's import line names a file the last read did not. */
export const IMPORTS_CHANGED =
  "the files config.toml imports changed since the last read; try again";

/**
 * A ConfigReader over `reads`, what the host read for each path config.toml's last read named.
 * A text whose import line names a path not among them is refused (its file was never read, so
 * whatever it holds is unknown): the next poll reads it.
 * @param root  config.toml's path as named
 */
export function configReader(
  root: string,
  env: ImportEnv,
  reads: ReadonlyMap<string, FileRead>,
  { mac = false }: { mac?: boolean } = {},
): ConfigReader {
  const filesOf = (text: string) => {
    const r = readImports({ path: root, text }, env, reads);
    return "need" in r ? null : r;
  };
  const changed: ConfigError = { path: "", message: IMPORTS_CHANGED };
  return {
    parse(text) {
      const files = filesOf(text);
      if (!files) return { config: null, keymap: null, errors: [changed], warnings: [] };
      return parseConfig(files, { mac });
    },
    fresh: (text) => filesOf(text) !== null,
    heldIn(text, path) {
      const files = filesOf(text);
      if (!files || files.errors.length) return null;
      const merged = mergeConfigFiles(files);
      let value: unknown = merged.raw;
      for (const k of path) {
        value = isTable(value) && Object.hasOwn(value, k) ? value[k] : undefined;
      }
      if (value === undefined) return null;
      const file = files.files[merged.origins.last(path)!]!;
      if (file.root) return null;
      const home = env.home;
      const shown =
        home && file.path.startsWith(`${home}/`) ? `~${file.path.slice(home.length)}` : file.path;
      return { name: file.name, path: file.path, shown, value };
    },
  };
}

/** How a writer judges config.toml's text: with its imports, or alone. */
const readerOf = (files: ConfigReader | undefined, mac: boolean) =>
  files?.parse ?? ((text: string) => parseConfig(text, { mac }));

/**
 * A writer's refusal for a config that does not load before its edit: config.toml's own error is
 * said as before, an imported file's with its file and line (behaviour 20).
 */
function notLoading(first: ConfigError, fallback: string, files?: ConfigReader): string {
  // config.toml's own error under imports may be about a file its import line names (a missing
  // or unreadable one), so it is said with its line.
  if (!first.file)
    return files ? `${fallback}: ${formatConfigError(first, "config.toml")}` : fallback;
  return `${first.file} does not load now; fix it first: ${formatConfigError(first, first.file)}`;
}

/** A URL's user and password, hidden: a message may be on a shared screen. */
export const hideUserInfo = (line: string) => line.replace(/(:\/\/)[^/\s]*@/, "$1…@");

/**
 * `:route add` (spec workspace-routing) while config.toml is the routes file (routes-file): the
 * text to append to config.toml for a `domain` rule, in the file's line endings, or the whole
 * file to create when it is missing (`text` null: the template plus the rule).
 * The result must parse: a file with errors now or an inline `routes = [...]`
 * is refused with the reason, and nothing is written.
 * @param text config.toml as it is, null when missing
 * @param options check it with macOS's default keys (compileKeymap), and with the files
 *   config.toml imports (`files`, docs/specs/config-imports.md behaviour 24)
 */
export function appendRouteText(
  text: string | null,
  rule: { domain: string; workspace: string },
  { mac = false, files }: { mac?: boolean; files?: ConfigReader } = {},
): { append: string } | { create: string } | { error: string } {
  const base = text ?? formatConfigTemplate();
  const parse = readerOf(files, mac);
  const now = text === null ? undefined : parse(text).errors[0];
  if (now) {
    return {
      error: notLoading(
        now,
        "config.toml does not parse now; fix it first (:config shows it)",
        files,
      ),
    };
  }
  const added = routeBlockFor(base, rule);
  const after = parse(base + added);
  const first = after.errors[0];
  if (first) {
    return {
      error: `config.toml does not parse with the rule added: ${first.path ? `${first.path}: ` : ""}${first.message}`,
    };
  }
  return text === null ? { create: base + added } : { append: added };
}

/**
 * Keys set in config.toml text (docs/specs/setup-v2.md decision 5), for ConfigHost.setConfigKeys:
 * each by its line alone (setTomlKeys), every other line kept. Refused, with nothing to write,
 * when the file does not load now or would not load with the edit, so that a setting can never
 * leave a file the next read rejects. `{ text: null }` when the text would not change.
 * @param text config.toml, null when it does not exist (the template is used)
 * @param options check it with macOS's default keys (compileKeymap), and with the files
 *   config.toml imports (`files`, docs/specs/config-imports.md behaviour 24)
 */
export function setConfigKeysText(
  text: string | null,
  edits: readonly TomlEdit[],
  { mac = false, files }: { mac?: boolean; files?: ConfigReader } = {},
): { text: string | null } | { error: string } {
  const base = text ?? formatConfigTemplate();
  const parse = readerOf(files, mac);
  const now = parse(base).errors[0];
  if (now) {
    return {
      error: notLoading(
        now,
        "config.toml does not parse now; fix it first (:config shows it)",
        files,
      ),
    };
  }
  const r = setTomlKeys(base, edits);
  if (!r.ok) return { error: `config.toml:${r.error.line}: ${r.error.message}` };
  if (r.text === text) return { text: null };
  const first = parse(r.text).errors[0];
  if (first) {
    // Stryker disable next-line StringLiteral: setTomlKeys writes TOML and leaves the import line, so a problem without a path is caught above
    const where = first.path ? `${first.path}: ` : "";
    return { error: `config.toml would not load with the edit: ${where}${first.message}` };
  }
  return { text: r.text };
}

/** @param raw  parsed TOML @returns everything but `[agent]`, comparable */
const withoutAgent = (raw: Record<string, unknown>): string =>
  // Stryker disable next-line ObjectLiteral: a guard: the block goes after the file's last line, under its own header
  JSON.stringify({ ...raw, agent: undefined });

/**
 * The provider setup picked, added to config.toml text (docs/specs/builtin-agent.md Behaviour 2,
 * B12) as `[[agent.providers]]` with its name, kind, endpoint, model, vision and prices only,
 * and, with `makeDefault`, named by `[agent] default`. A provider the file has already (the same
 * kind, endpoint and model) is not added again; a taken name gets a number. Every other line of
 * the file stays as it is: the new table goes at the end, `default` is set by its line alone.
 * Refused, with nothing to write, when the file does not parse now or would not with the edit,
 * or when a new provider would join a list an imported file holds (`files`,
 * docs/specs/config-imports.md behaviour 25).
 * @param text config.toml, null when it does not exist (the template is used)
 * @returns `added`: the lines the edit adds, as one would type them, for a file that cannot be written
 */
export function addAgentProviderText(
  text: string | null,
  provider: {
    name: string;
    kind: string;
    endpoint: string;
    model: string;
    vision?: boolean;
    priceIn?: number;
    priceOut?: number;
    cli?: string;
    maxMinutes?: number;
  },
  {
    makeDefault,
    mac = false,
    files,
  }: { makeDefault: boolean; mac?: boolean; files?: ConfigReader },
): { text: string; name: string; added: string[] } | { error: string } {
  // What the file could not read back as given; said before the guard below would (#1284).
  // Stryker disable next-line StringLiteral: no CLI id is "", nor the mutant's text
  if (provider.kind === "cli" && !CLI_IDS.includes(provider.cli ?? "")) {
    return { error: `unknown agent CLI ${JSON.stringify(provider.cli ?? "")}` };
  }
  if (provider.kind === "cli" && provider.endpoint) {
    return { error: "a CLI provider has no endpoint: the CLI decides where it sends requests" };
  }
  if (typeof provider.model !== "string") {
    return { error: 'the provider has no model (an agent CLI takes "" for its own default)' };
  }
  const base = text ?? formatConfigTemplate();
  const parse = readerOf(files, mac);
  const before = parse(base);
  // Stryker disable next-line LogicalOperator: parseConfig returns a config exactly when it has no errors
  if (before.errors.length || !before.config) {
    const fallback = "config.toml does not parse now; fix it first (:config shows it)";
    return { error: before.errors[0] ? notLoading(before.errors[0], fallback, files) : fallback };
  }
  const providers = before.config.agent.providers;
  const known = providers.find(
    (p) =>
      p.kind === provider.kind &&
      p.endpoint === provider.endpoint &&
      p.model === provider.model &&
      p.cli === provider.cli,
  );
  let name = known?.name ?? provider.name;
  if (!known) {
    const taken = new Set(providers.map((p) => p.name));
    for (let n = 2; taken.has(name); n++) name = `${provider.name}-${n}`;
  }
  let out = base;
  // the lines to add by hand when the file cannot be written
  const added: string[] = [];
  if (makeDefault && before.config.agent.default !== name) {
    added.push(`[agent] default = ${tomlLiteral(name)}`);
    // With `agent` made only by `[[agent.providers]]`, setTomlKeys puts `[agent]` before them.
    const r = setTomlKeys(out, [{ table: "agent", key: "default", value: name }]);
    if (!r.ok) return { error: `config.toml cannot take [agent] default: ${r.error.message}` };
    out = r.text;
  }
  if (!known) {
    // An agent CLI by name, kind, cli, model and time limit only: its program's path is a pref
    // (C4). A limit other than the default is kept, so that `D` on a model of a provider with
    // its own `max_minutes` does not lose it after a restart.
    const minutes = provider.maxMinutes;
    const block =
      provider.kind === "cli"
        ? [
            "[[agent.providers]]",
            `name = ${tomlLiteral(name)}`,
            `kind = "cli"`,
            // Stryker disable next-line StringLiteral: a CLI provider's cli is a known id here (the check above)
            `cli = ${tomlLiteral(provider.cli ?? "")}`,
            ...(provider.model ? [`model = ${tomlLiteral(provider.model)}`] : []),
            ...(Number.isInteger(minutes) && minutes !== DEFAULT_MAX_MINUTES
              ? [`max_minutes = ${minutes}`]
              : []),
          ]
        : [
            "[[agent.providers]]",
            `name = ${tomlLiteral(name)}`,
            `kind = ${tomlLiteral(provider.kind)}`,
            `endpoint = ${tomlLiteral(provider.endpoint)}`,
            `model = ${tomlLiteral(provider.model)}`,
            `vision = ${provider.vision === true}`,
            ...(typeof provider.priceIn === "number" && typeof provider.priceOut === "number"
              ? [`price_in = ${provider.priceIn}`, `price_out = ${provider.priceOut}`]
              : []),
          ];
    // In the file's line endings: a CRLF file stays CRLF.
    added.push(...block);
    const eol = base.includes("\r\n") ? "\r\n" : "\n";
    const glue = out === "" ? "" : out.endsWith("\n") ? eol : eol + eol;
    out = `${out}${glue}${block.join(eol)}${eol}`;
    // A list an imported file holds stays there (docs/specs/config-imports.md behaviour 25): a
    // list in config.toml would replace it whole, so the lines are the user's to add there.
    const held = files?.heldIn(base, ["agent", "providers"]);
    if (held) {
      // `[agent] default` is a scalar config.toml would win, so it is named for config.toml.
      const lines = block.map(hideUserInfo).join(" / ");
      const asDefault = added.length > block.length ? `; then in config.toml: ${added[0]}` : "";
      return {
        error: `[[agent.providers]] is in ${held.shown}; nothing written; add there by hand: ${lines}${asDefault}`,
      };
    }
  }
  const after = parse(out);
  const first = after.errors[0];
  // Stryker disable next-line LogicalOperator: parseConfig returns a config exactly when it has no errors
  if (first || !after.config) {
    const why = first ? `${first.path ? `${first.path}: ` : ""}${first.message}` : "";
    return { error: `config.toml does not parse with the provider added: ${why}` };
  }
  const agent = after.config.agent;
  const read = agent.providers.find((p) => p.name === name);
  const rawBefore = parseToml(base);
  const rawAfter = parseToml(out);
  if (
    !read ||
    read.endpoint !== provider.endpoint ||
    // Stryker disable next-line ConditionalExpression: a new model is written with tomlLiteral, which reads back as given; a known provider is matched by model
    read.model !== provider.model ||
    // Stryker disable next-line ConditionalExpression: a new kind reads back as written, a known one matched by kind
    read.kind !== provider.kind ||
    // Stryker disable next-line ConditionalExpression: default is written in config.toml, whose scalars win over its imports, and names the provider read back
    (makeDefault && agent.default !== name) ||
    !rawBefore.ok ||
    !rawAfter.ok ||
    // Stryker disable next-line ConditionalExpression: a guard: the block goes after the file's last line, under its own header, and setTomlKeys sets default alone
    withoutAgent(rawBefore.value) !== withoutAgent(rawAfter.value)
  ) {
    return { error: "the edit would change other keys of config.toml; nothing written" };
  }
  return { text: out, name, added };
}

/**
 * `config.toml:12:5: keys.new_tabb: unknown action "new_tabb" (did you mean "new_tab"?)`
 * @param file as the user should see it, e.g. ~/.config/vimma/config.toml
 */
export function formatConfigError(e: ConfigError, file: string) {
  const where = e.line ? `:${e.line}${e.column ? `:${e.column}` : ""}` : "";
  const path = e.path ? `${e.path}: ` : "";
  const hint = e.suggestion ? ` (did you mean "${e.suggestion}"?)` : "";
  return `${file}${where}: ${path}${e.message}${hint}`;
}
