/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// config.toml for every window (spec: docs/specs/m5-config-load.md). One per app. Reads
// `$XDG_CONFIG_HOME/vimma/config.toml` (default `~/.config/vimma/config.toml`), and routes.toml
// beside it (docs/specs/routes-file.md), polls them every 2 s (Firefox has no portable file
// watcher; fileSignature compares their time, size and text), and reads them at once on `:source`. vimma-core parses and validates (reloadConfig:
// a file is applied whole or not at all, else the last good config stays); this module does
// the I/O and hands each part to the module that uses it. `:source <path>` puts another file in
// force the same way, until config.toml changes or a plain `:source`. Writes: the first run and
// `:config` create a missing config.toml from the commented template, never touching an existing
// one; `:route add` appends one `[[routes]]` table to the routes file (routes.toml when it
// exists, else config.toml; routes-file decision 7), checked to parse first; the built-in agent's setup, `:siteunbind --save` / `:sitebind --delete` and the setup's
// keys (setConfigKeys, docs/specs/setup-v2.md decision 5) edit their own lines (rewriteConfig);
// a yes to an agent's proposal creates its own file in apis/, never over one (ApiHost.addProposed),
// `:api remove` / `:api restore` move a service's files aside and back, and `:api rename` moves
// one to its new name.
// Every edit of config.toml and of bookmarks.toml, and every apply of bookmarks.toml to Places,
// runs in one queue (docs/specs/bookmarks-file.md D11).
// config.toml's `import` line names more files (docs/specs/config-imports.md): each is read as
// config.toml is, all are polled together, and core judges them as one config.

import {
  MAX_CONFIG_FILE_BYTES,
  addAgentProviderText,
  appendRouteText,
  configReader,
  IMPORTS_CHANGED,
  formatConfigError,
  hideUserInfo,
  keyPlaces,
  rawUpdatesCheck,
  rawUpdatesCheckFiles,
  reloadConfig,
  resolveSourcePath,
  setConfigKeysText,
} from "../core/config.mjs";
import { MAX_BOOKMARKS_FILE_BYTES, inlineBookmarkTables } from "../core/bookmarks-file.mjs";
import { MAX_IMPORTS, readImports } from "../core/imports.mjs";
import { serialQueue } from "../core/bookmarks-edit.mjs";
import {
  MAX_ROUTES_FILE_BYTES,
  ROUTES_FILE,
  appendRouteFileText,
  parseRoutesFile,
  routesInForce,
} from "../core/routes-file.mjs";
import {
  APIS_DIR,
  MAX_SERVICES,
  MAX_SERVICE_FILE_BYTES,
  newestRemoved,
  removedName,
  serviceFiles,
} from "../core/apis-file.mjs";
import { formatConfigTemplate } from "../core/defaults.mjs";
import { editSiteUnbindText } from "../core/site-edit.mjs";
import { updatesCheckAfterRead } from "../core/updates.mjs";
import { tomlLiteral } from "../core/toml.mjs";
import { routeBlockFor } from "../core/routes.mjs";
import {
  CONFIG_EDIT_TOPIC,
  CONFIG_RELOAD_TOPIC,
  PDF_OUTLINE_PREF,
  VimmaHost,
} from "../host/VimmaHost.sys.mjs";
import { NewTabPlacement, openUrl } from "../host/tab-ops.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { PrivateSwap } from "../host/private-swap.mjs";
import { CloseLastTab } from "../host/close-last-ops.mjs";
import { TabSearch } from "../host/tab-search.mjs";
import { SearchHost } from "../search/SearchHost.sys.mjs";
import { ApiHooks } from "../services/api-hooks.mjs";
import { PaneViews } from "../split/PaneView.mjs";
import { Passwords } from "../services/Passwords.sys.mjs";
import { ThemeHost } from "../ui/theme-host.mjs";
import { BookmarksToolbar } from "../ui/bookmarks-toolbar.mjs";
import { Toolbar } from "../ui/toolbar.mjs";
import { PanelNumbers } from "../ui/side-panel.mjs";
import { TabLine, TabLineConfig } from "../ui/tabline.mjs";
import { TabColors } from "../ui/tab-colors.mjs";
import { LoadProgressConfig } from "../ui/load-progress.mjs";
import { StatusBar } from "../ui/statusbar.mjs";
import { NoticeConfig } from "../ui/notice.mjs";
import { DownloadConfig } from "../host/download-ops.mjs";
import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { WorkspaceRouter } from "../workspaces/WorkspaceRouter.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import {
  BookmarksFileImpl,
  fileSignature,
  hexDigest,
  signatureHead,
} from "./BookmarksFile.sys.mjs";

import type {
  ActiveConfig,
  AgentProviderConfig,
  ConfigError,
  ConfigReader,
  ParseResult,
  Place,
  ResolvedConfig,
} from "../core/config.mjs";
import type { ConfigFiles, FileRead } from "../core/imports.mjs";
import type { RoutesFile } from "../core/routes-file.mjs";
import type { BookmarkletsSetting } from "../core/bookmarks.mjs";
import type { WriteBack } from "../core/bookmarks-file.mjs";
import type { Path, TomlEdit } from "../core/toml.mjs";
import type { ServiceFileRead } from "../services/ApiHost.sys.mjs";

const lazy = {} as Lazy<
  | "clearTimeout"
  | "setTimeout"
  | "PrivateBrowsingUtils"
  | "TextFiles"
  | "ApiHost"
  | "VimmaUpdates"
  | "WhatsNew"
>;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  TextFiles: "chrome://browser/content/vimma/services/TextFiles.sys.mjs",
  ApiHost: "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
  VimmaUpdates: "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
  WhatsNew: "chrome://browser/content/vimma/updates/WhatsNew.sys.mjs",
});

/** A full path overrides the XDG location (tests; `~/` is expanded). */
const PATH_PREF = "vimma.config.path";
/**
 * Notified after every read of the config, applied or refused, so that a page showing a value
 * in force (the setup's steps, setup-v2 behaviour 12) draws it again.
 */
export const CONFIG_READ_TOPIC = "vimma-config-read";
const POLL_PREF = "vimma.config.pollMs";
/** Set once the first run has looked for config.toml: a file deleted later stays deleted. */
const FIRST_RUN_PREF = "vimma.config.firstRunDone";
/**
 * A created config.toml and its folder are the user's alone: the file can name intranet hosts
 * ([workspaces] home, [[routes]]), and the XDG base directory spec asks for 0700 folders.
 */
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const DEFAULT_POLL_MS = 2000;

/** IOUtils rejects with a DOMException named NotFoundError for a missing file. */
const notFound = (e: unknown) => (e as Thrown)?.name === "NotFoundError";

const home = () => Services.dirsvc.get("Home", Ci.nsIFile).path;

/** The config file: the pref, else `$XDG_CONFIG_HOME/vimma/config.toml` (absolute only). */
function configPath() {
  const pref = Services.prefs.getStringPref(PATH_PREF, "");
  if (pref.startsWith("~/")) return PathUtils.join(home(), ...pref.slice(2).split("/"));
  if (pref) return pref;
  const xdg = Services.env.get("XDG_CONFIG_HOME");
  // The XDG spec: a relative value is invalid and ignored.
  const base = xdg.startsWith("/") ? xdg : PathUtils.join(home(), ".config");
  return PathUtils.join(base, "vimma", "config.toml");
}

/**
 * routes.toml: beside config.toml's path, not a symlink's target, so that a `stow`-style folder
 * of links finds it beside its link (routes-file decision 1).
 */
function routesPath() {
  return PathUtils.join(PathUtils.parent(configPath()) ?? "/", ROUTES_FILE);
}

/** routes.toml's stat at the last read ("missing" when absent); "" forces one. */
let routesSignature = "";
/** routes.toml existed at the last read: it is the routes file (routes-file Behaviour 3). */
let routesPresent = false;
/**
 * routes.toml's last good read, which a file with errors keeps in force (Behaviour 5); null
 * when it is missing or no read has succeeded since it appeared.
 */
let routesGood: RoutesFile | null = null;
/** routes.toml's errors, each with `file` */
let routesFileErrors: ConfigError[] = [];
/** config.toml's routes that routes.toml leaves out (Behaviours 3, 4) */
let routesWarnings: ConfigError[] = [];
/** The text of the config in force and its file, for each rule's line (about:vimma). */
let appliedText = "";
let appliedPath = "";
/**
 * The last text use() was given, to read it again when routes.toml appears or goes, since that
 * decides whether its `routes` are checked (parseConfig's routesFile).
 */
let lastUse: {
  path: string;
  text: string;
  left: ConfigError[];
  files: ConfigFiles | null;
} | null = null;
/**
 * The files config.toml's last read imported, by path, each with its signature as readConfig
 * made it ("missing" for an absent optional file), which every poll compares (behaviour 15).
 */
let importSignatures = new Map<string, string>();
/** A poll found an imported file gone: the next one that finds it gone too reads again (B16). */
let importGoneOnce = false;
/**
 * What config.toml's last read found at each path its imports named, for the writers' check of
 * the merged config (docs/specs/config-imports.md decision 7); empty before a read with imports.
 */
let importReads: ReadonlyMap<string, FileRead> = new Map();
/**
 * The files of the last read that had any, config.toml's or `:source <file>`'s, with what was
 * read at each path, for about:vimma's list (behaviour 26); null when no file was read.
 */
let lastRead: { files: ConfigFiles } | null = null;

/** the config in force; null until the first read */
let active: ActiveConfig | null = null;
/** The config in force is the defaults standing in for a file with errors, never applied. */
let fallback = false;
/**
 * what the last read told VimmaUpdates: the setting in effect, which an unreadable `check` keeps
 * (#967); null before the first read
 */
let updates: { check: boolean; held: boolean } | null = null;
/** `[updates] release_notes` of the config in force, for WhatsNew; null before the first read. */
let releaseNotes: boolean | null = null;

/**
 * A window has finished its delayed startup. The update client, the release notes and recorded
 * APIs load after the first paint (docs/specs/startup-lazy-modules.md, decision 6), so what a
 * read decides for them reaches them from then on: the update check waits for the read anyway,
 * and it is due seconds after the window is up.
 */
let windowUp = false;

/** apis/ and the recorded APIs' notices have nothing of theirs to show until ApiHost loads. */
const apiHostLoaded = () =>
  Cu.isESModuleLoaded("chrome://browser/content/vimma/services/ApiHost.sys.mjs");

/** `[updates]` as the last read decided it, to the update client and the release notes. */
function tellUpdates() {
  if (!windowUp || updates === null || releaseNotes === null) return;
  lazy.VimmaUpdates.configure(updates);
  lazy.WhatsNew.configure({ releaseNotes });
}
/** the last read's errors; [] when it was applied */
let errors: ConfigError[] = [];
/** what the last applied read left out (an unknown agent CLI, #742) */
let warnings: ConfigError[] = [];
/** The file `errors` are about: config.toml, or the file `:source <path>` named. */
let errorsPath = "";
/** the file `:source <path>` put in force; null: config.toml */
let sourced: string | null = null;
/** What the file looked like at the last read (fileSignature); "" forces one. */
let signature = "";
/**
 * Why the last read of config.toml failed (not UTF-8, no permission, …), null when it read. It
 * is read again at each poll until it reads, as a failure may pass without a change the
 * signature sees (a folder's permissions, a transient I/O error), but without counting as a
 * change of the file: `:source <file>` stays in force, and nothing is said again.
 */
let failed: string | null = null;
/**
 * A poll found config.toml gone after a read of it: the next poll that finds it gone too applies
 * the defaults (an editor's save, or a `git checkout`, can leave it gone for a moment).
 */
let goneOnce = false;
let running: Promise<void> | null = null;
/** Another read was asked for while one ran (`:source` during a poll). */
let again = false;
let timer: number | null = null;
const windows: Set<BrowserWindow> = new Set();
/**
 * `[ui] toolbar` of the last config applied; null before the first. The pref is written only
 * when it changes, so ctrl+b u lasts until a restart or an edit of that line, as a tmux `set`
 * lasts until .tmux.conf is sourced (docs/specs/toolbar-toggle.md decision 4).
 */
let appliedToolbar: string | null = null;
/** `[ui] urlbar_position` of the last config applied; null before the first. */
let appliedUrlbarPosition: string | null = null;
/** `[ui] pdf_outline` of the last config applied; null before the first. */
let appliedPdfOutline: string | null = null;
/**
 * `[bookmarks] bookmarklets` of the last config.toml read that applied, for the bookmarks.toml
 * mirror.
 */
let appliedBookmarklets: BookmarkletsSetting = "none";
/**
 * `[bookmarks] write_back` of the last config.toml read that applied (bookmarks-file D12).
 */
let appliedWriteBack: WriteBack = "all";
/**
 * The one queue of edits (docs/specs/bookmarks-file.md D11): config.toml's (rewriteConfig) and
 * bookmarks.toml's, and the bookmarks mirror's applies to Places. A task never waits for a task
 * it queues: an edit's re-read runs after the edit's task ends.
 */
const edits = serialQueue();
/** bookmarks.toml's errors and warnings (docs/specs/bookmarks-file.md) */
let bookmarksErrors: ConfigError[] = [];

/**
 * bookmarks.toml beside config.toml (docs/specs/bookmarks-file.md): fed config.toml's text after
 * each read and polled with it; its errors join the status bar's.
 */
const bookmarksFile = new BookmarksFileImpl({
  configPath,
  queue: edits,
  writeFile: (path, compute) =>
    writeFileNow(
      path,
      path === configPath() ? checkedBookmarksEdit(compute) : compute,
      MAX_BOOKMARKS_FILE_BYTES,
    ),
  reloadConfig: () => {
    ConfigHost.reload().catch((e) => console.error("vimma: config.toml not read", e));
  },
  showErrors: (list) => {
    bookmarksErrors = list.map((e) => ({
      ...(e.line ? { line: e.line } : {}),
      path: "",
      message: e.message,
      file: e.file,
    }));
    showErrors();
  },
});
/** `[ui] tabline` of the last config applied, null before the first (tab-line decision 5). */
let appliedTabline = null as string | null;
/** `[statusbar] show` of the last config applied, null before the first (statusbar-hide 11). */
let appliedStatusbarShow = null as string | null;

function applyToWindow(win: BrowserWindow, config: ResolvedConfig) {
  const view = PaneViews.get(win);
  if (!view) return;
  view.max = config.panes.max;
  view.maxSplits = config.panes.maxSplits;
  view.newTab = config.panes.newTab;
  view.mode = config.panes.layout;
  view.mainSize = config.panes.mainSize;
}

/**
 * @param locate  where each key of the files it was read from is, for `[search]`'s problems
 */
function apply(next: ActiveConfig, locate: (path: Path) => Place) {
  const { config, keymap } = next;
  VimmaHost.configure({
    keymap,
    hintChars: config.hintChars,
    hintFilter: config.hintFilter,
    sites: config.sites,
    firefox: config.firefox,
    insertEditing: config.insertEditing,
    bookmarksRoot: config.bookmarks.root,
    bookmarklets: config.bookmarks.bookmarklets,
  });
  for (const win of windows) applyToWindow(win, config);
  ThemeHost.setConfig(config.theme);
  PrivateSwap.configure(config.private.placement);
  CloseLastTab.configure(config.tabs.closeLast);
  NewTabPlacement.configure(config.tabs.newTab);
  TabSearch.configure(config.tabs.searchClosed);
  // A file with errors keeps the saved-password prefs in force even before any good read
  // (Passwords.sys.mts): the defaults would turn saving and fill on load back on.
  Passwords.configure(fallback ? null : config.passwords);
  PanelNumbers.set(config.panel.numbers);
  VimmaActors.setScrollStep(config.scroll.step);
  // As Passwords: the defaults standing in for a file with errors would let proposals through
  // that the file's `[mcp] api_propose = "off"` refuses, so `[mcp]` stays unknown until a good read.
  McpHost.configure(fallback ? null : config.mcp);
  McpHost.configureAgent(config.agent);
  McpHost.configureHelp(config, keymap);
  if (config.ui.toolbar !== appliedToolbar) {
    appliedToolbar = config.ui.toolbar;
    Toolbar.setHidden(config.ui.toolbar === "hidden");
  }
  // docs/specs/urlbar-position.md decision 3: written as `[ui] toolbar` is, at startup and when
  // the line changes; with no toggle, the pref then follows the file.
  if (config.ui.urlbarPosition !== appliedUrlbarPosition) {
    appliedUrlbarPosition = config.ui.urlbarPosition;
    Toolbar.setUrlbarPosition(config.ui.urlbarPosition);
  }
  // docs/specs/tab-line.md decision 5: as `[ui] toolbar`, so `:tabline` lasts until the line changes.
  if (config.ui.tabline !== appliedTabline) {
    appliedTabline = config.ui.tabline;
    TabLine.setting = config.ui.tabline;
  }
  // docs/specs/tab-colors.md behaviour 11: the open tabs take the new rules' colours.
  TabColors.configure(config.sites, config.tabRules);
  TabLineConfig.set({
    width: config.ui.tablineWidth,
    statusTab: config.statusbar.tab,
    mouse: config.ui.tablineMouse,
  });
  // docs/specs/statusbar-hide.md decisions 8 and 11: as `[ui] tabline`, so a toggle lasts until
  // the line changes; every window observes the pref.
  if (config.statusbar.show !== appliedStatusbarShow) {
    appliedStatusbarShow = config.statusbar.show;
    StatusBar.setting = config.statusbar.show;
  }
  // docs/specs/statusbar-load-progress.md decision 14: every window's bar draws it again.
  LoadProgressConfig.set(config.statusbar.progress);
  // Issue #1686: the next notice of any window takes it.
  NoticeConfig.base = config.ui.noticeMs;
  // docs/specs/download-notifications.md decision 8: the next download's end reads it.
  DownloadConfig.notice = config.downloads.notice;
  DownloadConfig.notify = config.downloads.notify;
  // docs/specs/local-text-files.md behaviour 6: the next file: load reads it. A lazy getter,
  // though the first read loads it: the module stays out of the eager import graph.
  void lazy.TextFiles.configure(config.files.textExtensions);
  // docs/specs/pdf-mode.md decision 19: Vimma's outline beside a PDF, applied as `[ui] toolbar`
  // is, at startup and when the line changes.
  if (config.ui.pdfOutline !== appliedPdfOutline) {
    appliedPdfOutline = config.ui.pdfOutline;
    Services.prefs.setBoolPref(PDF_OUTLINE_PREF, config.ui.pdfOutline === "hidden");
  }
  // docs/specs/bookmarks-toolbar-hidden.md decisions 4 and 7, applied as `[ui] toolbar` is.
  BookmarksToolbar.configure(
    config.ui.bookmarksToolbar,
    (text) => {
      const [win] = windows;
      if (win) VimmaHost.say(win, text);
    },
    keymap.howToRun("toggle_bookmarks"),
  );
  // Said once, usually at startup, where 1.5 s is easily missed: it stays until the next key.
  BookmarksToolbar.noticeHiddenToolbar(
    config.ui.bookmarksToolbar,
    { toolbarSet: config.ui.toolbarSet, toolbarHidden: Toolbar.hidden },
    (text) => {
      const [win] = windows;
      return !!win && VimmaHost.say(win, text, { untilKey: true });
    },
  );
  // docs/specs/search-engines.md: its problems arrive later and join the file's (showErrors).
  SearchHost.setConfig(config.search, locate).catch((e) =>
    console.error("vimma: [search] not applied", e),
  );
  // `[mcp] workspace` names the agent workspace the reconcile ensures (vimma-mcp decision 8).
  WorkspaceStore.setConfig(config.workspaces, { agent: config.mcp.workspace }).catch((e) =>
    console.error("vimma: [workspaces] not applied", e),
  );
}

/**
 * Sets the errors of the last read and hands them to the status bar, which names the file.
 * @param list  [] when the file was applied
 * @param kept  a config was in force before (else: the defaults are)
 * @param left  what an applied file left out, or took from a default
 */
function report(path: string, list: ConfigError[], kept: boolean, left: ConfigError[] = []) {
  errors = list;
  warnings = left;
  errorsPath = path;
  if (warnings.length) {
    const lines = warnings.map((e) => formatConfigError(e, e.filePath ?? path));
    console.warn(`vimma: ${path} applied with warnings:\n  ${lines.join("\n  ")}`);
  }
  if (errors.length) {
    // Logged once per change of the file (or :source): the signature holds until then.
    const lines = errors.map((e) => formatConfigError(e, e.filePath ?? path));
    console.error(
      `vimma: ${path} has ${errors.length} error(s); ${
        kept ? "keeping the previous config" : "using the defaults"
      }:\n  ${lines.join("\n  ")}`,
    );
  }
  showErrors();
  Services.obs.notifyObservers(null, CONFIG_READ_TOPIC);
}

/**
 * The status bar's errors: the last read's, or what it left out, then `[search]`'s, which only
 * the profile's engines reveal once the file is applied (search-engines decision 9).
 */
function showErrors() {
  const warning = (e: ConfigError) => ({ ...e, warning: true });
  VimmaHost.configure({
    configErrors: [
      ...errors,
      ...warnings.map(warning),
      ...SearchHost.errors,
      ...bookmarksErrors,
      ...routesFileErrors,
      ...routesWarnings.map(warning),
      ...(apiHostLoaded() ? lazy.ApiHost.statusErrors : []),
    ],
    configFile: PathUtils.filename(errorsPath || configPath()),
  });
}
SearchHost.onErrors = showErrors;

/**
 * Applies `text` (the contents of `path`) when it is valid, else reports its errors.
 * @param left  more that an applied file leaves out
 * @param files  `text` with the files its `import` line names (readFiles), judged together
 * @returns whether it was applied
 */
function use(
  path: string,
  text: string,
  left: ConfigError[] = [],
  files: ConfigFiles | null = null,
): boolean {
  lastUse = { path, text, left, files };
  const previous = active;
  const r = reloadConfig(active, files ?? text, {
    mac: Services.appinfo.OS === "Darwin",
    routesFile: routesPresent,
  });
  active = r.active;
  const wasFallback = fallback;
  fallback = previous === null ? r.errors.length > 0 : fallback && r.errors.length > 0;
  if (active !== previous) apply(active, keyPlaces(files ?? text));
  if (!r.errors.length) {
    appliedText = text;
    appliedPath = path;
  }
  applyRoutes();
  // A file with errors still decides update checks when its `check` can be read, as a valid file
  // does, so a value only a newer build accepts never keeps the user from that release; an
  // unreadable `check` never turns checks on: it keeps the setting in effect (off when the config
  // in force has them off), or, when the defaults stand in, holds checks (`:update` aside)
  // (docs/specs/m6a-updater.md decision 31 and its note, #741, #967).
  updates = updatesCheckAfterRead({
    errors: r.errors.length,
    inForce: active.config.updates.check,
    raw: r.errors.length ? (files ? rawUpdatesCheckFiles(files) : rawUpdatesCheck(text)) : null,
    hadConfig: previous !== null && !wasFallback,
    previous: updates,
  });
  releaseNotes = active.config.updates.releaseNotes;
  tellUpdates();
  report(path, r.errors, previous !== null, [...r.warnings, ...(r.errors.length ? [] : left)]);
  return r.errors.length === 0;
}

/**
 * The rules and default workspace in force, from routes.toml when it exists, else from the
 * config in force (routes-file Behaviours 3 to 6), handed to WorkspaceRouter, which caches them
 * for a cold start.
 */
function applyRoutes() {
  if (!active) return;
  // routes.toml never read well since it appeared: its last good rules are those in force when
  // they came from it, as the cache holds them at a cold start; never config.toml's (B5).
  const { file, lines } = WorkspaceRouter.routesSource;
  const kept =
    file === ROUTES_FILE
      ? {
          routes: WorkspaceRouter.routes,
          lines,
          defaultWorkspace: WorkspaceRouter.defaultWorkspace,
        }
      : null;
  const r = routesInForce({
    config: active.config,
    configText: appliedText,
    file: routesPresent
      ? (routesGood ?? {
          routes: kept?.routes ?? null,
          defaultWorkspace: kept?.defaultWorkspace ?? null,
          lines: kept ? [...kept.lines] : [],
          errors: [],
        })
      : null,
    configFile: PathUtils.filename(appliedPath || configPath()),
  });
  WorkspaceRouter.setRoutes(r.routes, { file: r.file, lines: r.lines });
  WorkspaceRouter.setDefaultWorkspace(r.defaultWorkspace);
  const shown = JSON.stringify(routesWarnings);
  routesWarnings = r.warnings;
  if (JSON.stringify(routesWarnings) !== shown) {
    if (routesWarnings.length) {
      const where = appliedPath || configPath();
      const lines = routesWarnings.map((e) => formatConfigError(e, where));
      console.warn(`vimma: ${where}:\n  ${lines.join("\n  ")}`);
    }
    showErrors();
  }
}

/**
 * Whether `path` is a symbolic link, to something or to nothing (lstat).
 */
function isLink(path: string) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  try {
    return file.isSymlink();
  } catch {
    return false;
  }
}

/**
 * Whether something is at `path`, following links (a synchronous stat, for a check inside an
 * edit's compute).
 */
function existsNow(path: string) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file.exists();
}

/** A failed read of routes.toml: no rule from it, never config.toml's in its place. */
const unreadRoutes = (message: string) => ({
  routes: null,
  defaultWorkspace: null,
  lines: [],
  errors: [{ file: ROUTES_FILE, path: "", message }],
});

/**
 * routes.toml's stat signature: "missing" only when nothing is there; "unreadable" for a link to
 * nothing, which is still the user's routes file, and for a stat that fails otherwise, so that
 * routes.toml's trouble never keeps config.toml from loading.
 */
async function routesStat(path: string): Promise<string> {
  try {
    const now = await fileSignature(path, MAX_ROUTES_FILE_BYTES);
    return now === "missing" && isLink(path) ? "unreadable" : now;
  } catch (e) {
    console.error(`vimma: cannot stat ${path}`, e);
    return "unreadable";
  }
}

/**
 * Reads routes.toml (its stat `now`): a file with errors keeps the last good read in force
 * (routes-file Behaviour 5); a missing one makes config.toml the routes file again (Behaviour 6).
 */
async function readRoutes(now: string) {
  const path = routesPath();
  let r: RoutesFile;
  if (now === "missing") {
    routesPresent = false;
    routesGood = null;
    routesFileErrors = [];
    return;
  }
  if (now === "unreadable") r = unreadRoutes("cannot be read (a link to nothing, or no access)");
  else {
    // As config.toml is read: a regular file only, within decision 4's bound.
    const got = await readConfig(path, MAX_ROUTES_FILE_BYTES);
    if ("missing" in got && !isLink(path)) {
      routesSignature = "missing";
      return readRoutes("missing");
    }
    if ("text" in got) r = parseRoutesFile(got.text);
    else r = unreadRoutes("problem" in got ? got.problem : "cannot be read");
  }
  routesPresent = true;
  routesFileErrors = r.errors;
  if (r.errors.length) {
    const lines = r.errors.map((e) => formatConfigError(e, ROUTES_FILE));
    console.error(
      `vimma: ${path} has ${r.errors.length} error(s); ${
        routesGood ? "keeping the previous routes" : "no route applies until it reads"
      }:\n  ${lines.join("\n  ")}`,
    );
  } else routesGood = r;
}

/**
 * Reads config.toml (or routes.toml) for a poll: its text, or why it was not read, with its
 * signature as fileSignature makes it, but from this one read: hashing the file first and then
 * reading it took a second pass over it, which made the first config arrive after
 * WorkspaceStore's init, so its first workspace was not the one shown at the start. Only a
 * regular file is read (a FIFO would block this read and every later one), never more than the
 * limit, even if it grows meanwhile, and as strict UTF-8.
 */
async function readConfig(
  path: string,
  maxBytes: number = MAX_CONFIG_FILE_BYTES,
): Promise<({ text: string } | { problem: string } | { missing: true }) & { signature: string }> {
  let signature = "unreadable";
  try {
    const info = await IOUtils.stat(path);
    signature = signatureHead(path, info);
    if (info.type !== "regular") return { problem: "not a regular file; not read", signature };
    const tooLarge = {
      problem:
        maxBytes < 1024 * 1024
          ? `larger than ${maxBytes / 1024} KiB; not read`
          : `larger than ${maxBytes / (1024 * 1024)} MiB; not read`,
      signature,
    };
    if ((info.size ?? 0) > maxBytes) return tooLarge;
    signature += "|unreadable";
    const bytes = await IOUtils.read(path, { maxBytes: maxBytes + 1 });
    if (bytes.length > maxBytes) return tooLarge;
    signature = `${signatureHead(path, info)}|${hexDigest(bytes)}`;
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), signature };
    } catch {
      return { problem: "not UTF-8 text; not read", signature };
    }
  } catch (e) {
    if (notFound(e)) return { missing: true, signature: "missing" };
    // Logged by report() once, not at every poll's retry.
    const denied = (e as Thrown)?.name === "NotAllowedError";
    return { problem: `cannot be read${denied ? " (no permission)" : ""}; not read`, signature };
  }
}

/**
 * What readConfig gave for an imported file, as readImports takes it: a link to nothing is the
 * user's file all the same, so it is an error even for an optional file, as for config.toml.
 */
function fileRead(path: string, got: Awaited<ReturnType<typeof readConfig>>): FileRead {
  if ("text" in got) return { text: got.text };
  if ("problem" in got) return { error: got.problem };
  return isLink(path) ? { error: "a link to a missing file; not read" } : { missing: true };
}

/**
 * `text` (the contents of `path`) with every file its `import` line names, read as config.toml
 * is (readConfig: a regular file within the size cap, strict UTF-8), round by round as core's
 * readImports asks for them (docs/specs/config-imports.md behaviours 4 to 8).
 * @returns the files for parseConfig, and each imported file's signature for the poll
 */
async function readFiles(
  path: string,
  text: string,
): Promise<{
  files: ConfigFiles;
  signatures: Map<string, string>;
  reads: ReadonlyMap<string, FileRead>;
}> {
  const signatures = new Map<string, string>();
  const reads = new Map<string, FileRead>();
  const env = { home: home(), xdgConfigHome: Services.env.get("XDG_CONFIG_HOME") };
  // Each round goes one file deeper, and the file cap bounds the depth, so readImports is done
  // within MAX_IMPORTS + 2 rounds. A round past that would be a fault, never a loop: it refuses
  // the config as a file that was not read does, update checks included (complete: false).
  for (let round = 0; round < MAX_IMPORTS + 2; round++) {
    const r = readImports({ path, text }, env, reads);
    if (!("need" in r)) return { files: r, signatures, reads };
    await Promise.all(
      r.need.map(async (p) => {
        const got = await readConfig(p);
        signatures.set(p, got.signature);
        reads.set(p, fileRead(p, got));
      }),
    );
  }
  const message = `import: the files were not all read after ${MAX_IMPORTS + 2} rounds`;
  return {
    files: { files: [], errors: [{ path: "", message }], warnings: [], complete: false },
    signatures,
    reads,
  };
}

/**
 * Whether a file config.toml's last read imported changed, appeared or went away since
 * (behaviour 15). A file gone for one poll is not a change yet, as for config.toml: an editor's
 * save can leave it gone for a moment (behaviour 16).
 */
async function importsChanged(): Promise<boolean> {
  const now = await Promise.all(
    [...importSignatures].map(async ([path, was]) => {
      const sig = await fileSignature(path, MAX_CONFIG_FILE_BYTES).catch(() => "unreadable");
      return { was, sig };
    }),
  );
  const changed = now.filter(({ was, sig }) => was !== sig);
  const gone = changed.every(({ was, sig }) => sig === "missing" && was !== "missing");
  if (changed.length && gone && !importGoneOnce) {
    importGoneOnce = true;
    return false;
  }
  importGoneOnce = false;
  return changed.length > 0;
}

/**
 * How Vimma's writers judge config.toml's text (docs/specs/config-imports.md decision 7): with
 * the files its import line names, as the last read found them.
 */
function writerFiles(): ConfigReader {
  const env = { home: home(), xdgConfigHome: Services.env.get("XDG_CONFIG_HOME") };
  return configReader(configPath(), env, importReads, { mac: Services.appinfo.OS === "Darwin" });
}

/**
 * The bookmarks write-back's edit of config.toml's inline tables, checked as every other writer
 * checks its edit (docs/specs/config-imports.md behaviour 24): a config that loads must still
 * load, its imports merged, after the edit. A config that does not load now is left to say so
 * itself, as before.
 */
function checkedBookmarksEdit<R extends { text: string | null }>(
  compute: (text: string | null) => R | { error: string },
): (text: string | null) => R | { error: string } {
  return (text) => {
    const r = compute(text);
    const files = writerFiles();
    if ("error" in r || r.text === null || text === null) return r;
    // An import line changed since the last read names files not read yet: refused as every
    // other writer refuses it, never let through as a config that "does not load now".
    if (!files.fresh(text)) {
      return { error: IMPORTS_CHANGED };
    }
    if (files.parse(text).errors.length) return r;
    const first = files.parse(r.text).errors[0];
    if (!first) return r;
    return {
      error: `config.toml would not load with the change: ${formatConfigError(first, first.file ?? "config.toml")}`,
    };
  };
}

/**
 * config.toml could not be read: said in the status bar, as an error in the file is, and the
 * config in force stays (the defaults, before any read). A read that fails the same way again,
 * at the next poll, is not said again.
 */
function refuse(path: string, message: string) {
  const list: ConfigError[] = [{ path: "", message }];
  if (active && errorsPath === path && JSON.stringify(errors) === JSON.stringify(list)) return;
  const previous = active;
  if (!active) {
    active = reloadConfig(null, "", { mac: Services.appinfo.OS === "Darwin" }).active;
    fallback = true;
    apply(active, keyPlaces(""));
    applyRoutes();
  }
  // An unreadable config.toml may say `[updates] check = false`: hold checks off.
  updates = { check: false, held: true };
  releaseNotes = active.config.updates.releaseNotes;
  tellUpdates();
  report(path, list, previous !== null);
}

/** @param force  read even when the stat is unchanged (`:source`) */
async function check(force: boolean) {
  const path = configPath();
  // Both files at once, so that the first read is no later than config.toml's alone: a config
  // that arrives before WorkspaceStore is ready is the one its init reads (its first workspace
  // shown at the start), and a later one only adds to the workspaces init made.
  const [got, routesNow, importsNow] = await Promise.all([
    readConfig(path),
    routesStat(routesPath()),
    importsChanged(),
  ]);
  const seen = got.signature;
  // A link to nothing is the user's config.toml all the same: said, never the defaults.
  const now = seen === "missing" && isLink(path) ? "dangling" : seen;
  const routesChanged = force || routesNow !== routesSignature;
  // An imported file's change counts as config.toml's own, before the grace below, so that
  // config.toml gone for one poll is never read as missing because an import changed with it.
  let configChanged = force || importsNow || now !== signature;
  if (configChanged && !force && now === "missing" && active && signature !== "missing") {
    configChanged = goneOnce;
    goneOnce = !goneOnce;
  } else goneOnce = false;
  const readable = now !== "missing" && now !== "dangling";
  const retry = !configChanged && failed !== null && readable && sourced === null;
  if (!routesChanged && !configChanged && !retry) return;
  const read = (configChanged || retry) && readable ? got : null;
  const wasPresent = routesPresent;
  if (routesChanged) {
    routesSignature = routesNow;
    await readRoutes(routesNow);
  }
  /** routes.toml changed while config.toml is not read now: its rules apply all the same. */
  const routesOnly = () => {
    if (!routesChanged) return;
    // Its arrival or removal decides whether the config's rules are checked, so the config is
    // read again; otherwise only the routes change.
    if (wasPresent !== routesPresent && lastUse) {
      use(lastUse.path, lastUse.text, lastUse.left, lastUse.files);
    } else applyRoutes();
    showErrors();
  };
  if (!configChanged && !(retry && read && "text" in read)) {
    routesOnly();
    // routesOnly may have read the config's last text again: config.toml still cannot be read,
    // which is said again (its update hold too), now with the retry's reason when it changed.
    if (failed !== null && sourced === null) {
      if (read && "problem" in read) failed = read.problem;
      refuse(path, failed);
    }
    return;
  }
  if (now === "dangling" || (read && "problem" in read)) {
    sourced = null; // config.toml changed: it is the file in force again
    signature = now;
    // Its imports are unknown until it reads: none is polled, so a change in one does not hash
    // every file again at each poll while config.toml cannot be read.
    importSignatures = new Map();
    importReads = new Map();
    lastRead = null;
    failed = read && "problem" in read ? read.problem : "a link to a missing file; not read";
    routesOnly();
    refuse(path, failed);
    return;
  }
  if (read && "missing" in read && active !== null) {
    // Removed between the stat and the read: seen as gone at the next poll. Before the first
    // read the defaults apply at once, as for a file that is not there.
    signature = "";
    importSignatures = new Map();
    importReads = new Map();
    lastRead = null;
    routesOnly();
    return;
  }
  sourced = null; // config.toml changed (or a plain :source): it is the file in force again
  failed = null;
  const missing = now === "missing" || (read !== null && "missing" in read);
  const gone = missing && active !== null && signature !== "missing";
  signature = missing ? "missing" : now;
  const text = read && "text" in read ? read.text : "";
  let files: ConfigFiles | null = null;
  importSignatures = new Map();
  importReads = new Map();
  lastRead = null;
  if (!missing) {
    ({ files, signatures: importSignatures, reads: importReads } = await readFiles(path, text));
    lastRead = { files };
  }
  const applied = use(path, text, [], files);
  if (gone && !force) {
    // Said once, when a poll finds the file gone; `:source` and a reset say nothing more.
    const [win] = windows;
    if (win) VimmaHost.say(win, `${PathUtils.filename(path)} missing; using the defaults`);
  }
  // Bookmarklets as the last config.toml that applied says (bookmarks-file D12, D13): a file
  // with errors keeps the previous value, and `:source <file>` never reaches here.
  if (applied) {
    appliedBookmarklets = active?.config.bookmarks.bookmarklets ?? "none";
    appliedWriteBack = active?.config.bookmarks.writeBack ?? "all";
  }
  bookmarksFile.configRead(missing ? null : text, appliedBookmarklets, appliedWriteBack);
}

/**
 * `:source <path>`: that file replaces the config in force, all or nothing, as config.toml
 * does. Unlike config.toml, a missing file is an error: the user named it.
 * @param path  absolute
 */
async function source(path: string) {
  // routes.toml stays the routes file under a sourced config, and is read now too
  // (docs/specs/routes-file.md Behaviour 7, decision 12).
  routesSignature = await routesStat(routesPath());
  await readRoutes(routesSignature);
  // As config.toml and its imports are read (readConfig): a regular file within the cap, as
  // strict UTF-8, so that a FIFO named here never blocks this read and every later one.
  const got = await readConfig(path);
  if (!("text" in got)) {
    const message = "problem" in got ? got.problem : "no such file";
    lastRead = null;
    report(path, [{ path: "", message }], true);
    return;
  }
  const { text } = got;
  // docs/specs/bookmarks-file.md Behaviour 6: a config tried out with `:source` never changes
  // bookmarks, so its inline tables are left out, each with a warning.
  const ignored = inlineBookmarkTables(text).map((t) => ({
    line: t.line,
    path: `bookmarks.${t.name}`,
    message: "ignored: :source <file> does not change bookmarks",
  }));
  // Its own imports, relative to its folder, and nothing of config.toml (behaviour 17); the poll
  // still watches config.toml's files, whose change puts config.toml in force again.
  const { files } = await readFiles(path, text);
  lastRead = { files };
  if (use(path, text, ignored, files)) sourced = path;
}

/**
 * One read at a time. A forced read asked for during a running one runs after it, so `:source`
 * always sees the file as it is when it was typed.
 */
function poll(force: boolean = false): Promise<void> {
  if (running) {
    if (force) again = true;
    return running;
  }
  running = check(force)
    .catch((e) => console.error("vimma: config check failed", e))
    .then(() => checkApis(force))
    .catch((e) => console.error("vimma: apis/ check failed", e))
    .then(() => sayTokenExpiry())
    .catch((e) => console.error("vimma: the API tokens' expiry check failed", e))
    .then(() => sayNewOperations())
    .catch((e) => console.error("vimma: the API new operations notice failed", e))
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        poll(true);
      }
    });
  return running;
}

/** The folder apis/'s signature at the last read; "" while the feature is off or before one. */
let apisSignature = "";

/** The folder of service files beside config.toml (docs/specs/agent-apis.md behaviour 27). */
const apisDir = () => PathUtils.join(PathUtils.parent(configPath()) ?? "/", APIS_DIR);

/**
 * Every name in the folder, or null when it is missing (or is not a folder).
 */
async function folderNames(dir: string): Promise<string[] | null> {
  try {
    const info = await IOUtils.stat(dir);
    if (info.type !== "directory") return null;
    return (await IOUtils.getChildren(dir)).map((p) => PathUtils.filename(p));
  } catch {
    return null;
  }
}

/**
 * The folder apis/ beside config.toml (docs/specs/agent-apis.md behaviours 27 to 29), its service
 * files read as routes.toml is and handed to ApiHost. A file's errors put only its own service out
 * of force and join the status bar's.
 * @param force  read even when unchanged (`:source`)
 */
async function checkApis(force: boolean) {
  // Read once a window is up, which then polls (ConfigHost.init).
  if (!windowUp) return;
  const dir = apisDir();
  const names = await folderNames(dir);
  const files: ServiceFileRead[] = [];
  // A folder that is there but cannot be listed is an error the status bar shows, not "none".
  if (names === null && (isLink(dir) || existsNow(dir))) {
    files.push({
      fileName: "",
      path: dir,
      problem: "not a folder Vimma can read; no service read",
    });
  }
  const { read, over } = serviceFiles(names ?? []);
  const signatures = [];
  for (const fileName of read) {
    const path = PathUtils.join(dir, fileName);
    const got = await readConfig(path, MAX_SERVICE_FILE_BYTES);
    signatures.push(`${fileName}=${got.signature}`);
    if ("text" in got) files.push({ fileName, path, text: got.text });
    else if ("missing" in got) {
      // A link to nothing, or a file gone between the listing and the read.
      files.push({ fileName, path, problem: "a link to a missing file, or gone; not read" });
    } else files.push({ fileName, path, problem: got.problem });
  }
  const signature =
    `${names === null ? "missing" : (names ?? []).join("/")}|` + signatures.join("|");
  if (!force && signature === apisSignature) return;
  apisSignature = signature;
  const shown = JSON.stringify(lazy.ApiHost.statusErrors);
  await lazy.ApiHost.folderRead({ dir, names: names ?? [], files, over });
  if (JSON.stringify(lazy.ApiHost.statusErrors) !== shown) showErrors();
  sayNewApiFiles();
}

/**
 * The one-time notice of a service file Vimma did not write (decision 61): said in a window once
 * there is one, so that a file found at start is said when the first window opens.
 */
function sayNewApiFiles() {
  if (!apiHostLoaded()) return;
  const win = [...windows].find((w) => !lazy.PrivateBrowsingUtils.isWindowPrivate(w));
  if (!win) return;
  const text = lazy.ApiHost.takeNewFilesNotice();
  if (text) VimmaHost.say(win, text, { untilKey: true });
}

/**
 * The notice of a token whose expiry date nears or passed (docs/specs/agent-apis.md behaviour 76),
 * once a stage: checked on every poll, not on a daily timer, so that a new local day is seen
 * within one poll also after a suspend, which a timer's monotonic clock does not count.
 */
async function sayTokenExpiry() {
  if (!apiHostLoaded()) return;
  const win = [...windows].find((w) => !lazy.PrivateBrowsingUtils.isWindowPrivate(w));
  if (!win) return;
  const text = await lazy.ApiHost.takeExpiryNotices();
  // The window may have closed meanwhile: the next one says it, since it was marked said.
  const to = win.closed
    ? [...windows].find((w) => !lazy.PrivateBrowsingUtils.isWindowPrivate(w))
    : win;
  if (text && to) VimmaHost.say(to, text, { untilKey: true });
}

/**
 * The notice of operations a daily revalidation added under a service's `only` since they were
 * approved (docs/specs/agent-apis.md behaviours 56 and 65): the revalidation runs inside an
 * agent's call, which has no window of its own, so the next poll says it.
 */
function sayNewOperations() {
  if (!apiHostLoaded()) return;
  const win = [...windows].find((w) => !lazy.PrivateBrowsingUtils.isWindowPrivate(w));
  if (!win) return;
  const text = lazy.ApiHost.takeNewOperationsNotices();
  if (text) VimmaHost.say(win, text, { untilKey: true });
}

/**
 * Runs `task` once no read is running, and holds polls off while it runs.
 */
async function exclusive(task: () => Promise<void>) {
  while (running) await running;
  running = task()
    .catch((e) => console.error("vimma: config read failed", e))
    .finally(() => {
      running = null;
    });
  await running;
}

/**
 * `:source <path>`: the path as typed, expanded as core's resolveSourcePath says; a relative
 * one is next to config.toml.
 */
function sourcePath(arg: string) {
  return resolveSourcePath(arg, {
    home: home(),
    xdgConfigHome: Services.env.get("XDG_CONFIG_HOME"),
    configDir: PathUtils.parent(configPath()) ?? "/",
  });
}

/**
 * Creates `path` from the commented template, its folder too (0700, only when missing), with
 * mode 0600. Never overwrites: "create" fails on a file (or symlink) that is there.
 * @returns whether this call created it
 */
async function createFromTemplate(path: string): Promise<boolean> {
  if (await IOUtils.exists(path)) return false;
  const parent = PathUtils.parent(path);
  if (parent && !(await IOUtils.exists(parent))) {
    await IOUtils.makeDirectory(parent, { createAncestors: true, permissions: DIR_MODE });
  }
  await IOUtils.writeUTF8(path, formatConfigTemplate(), { mode: "create" });
  await IOUtils.setPermissions(path, FILE_MODE, false);
  return true;
}

/** `path` with the home folder as `~`, for a notice. */
function tilde(path: string) {
  const h = home();
  return path.startsWith(h + "/") ? `~${path.slice(h.length)}` : path;
}

/**
 * First run: creates a missing config.toml from the template (as `:config` would), with one
 * notice, and marks the profile done either way. An existing file, even empty, is left alone.
 */
async function firstRun(win: BrowserWindow): Promise<"created" | "exists" | "failed"> {
  const path = configPath();
  let created;
  try {
    created = await createFromTemplate(path);
  } catch (e) {
    if (!(await IOUtils.exists(path))) {
      console.warn(`vimma: cannot create ${path}`, e);
      return "failed"; // tried again at the next start
    }
    created = false; // appeared meanwhile: someone else's
  }
  Services.prefs.setBoolPref(FIRST_RUN_PREF, true);
  if (!created) return "exists";
  VimmaHost.say(win, `created ${tilde(path)}`);
  return "created";
}

/**
 * Why startup does not create config.toml, or null when it may: another file is in force
 * (`vimma.config.path`), the profile's first run is done, or a test harness runs the browser.
 */
function firstRunBlocked(): "path" | "done" | "automation" | null {
  if (Services.prefs.getStringPref(PATH_PREF, "")) return "path";
  if (Services.prefs.getBoolPref(FIRST_RUN_PREF, false)) return "done";
  if (Cu.isInAutomation) return "automation";
  return null;
}

/**
 * `:config`: config.toml in a new tab (view-source, read-only), first created from the
 * commented template, folders too, when it does not exist. An existing file is never written.
 */
async function edit(win: BrowserWindow) {
  const path = configPath();
  // A link to nothing: "create" would fail on the link, and the user's link is not ours to
  // replace or follow with a new file.
  if (isLink(path) && !existsNow(path)) {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    const name = PathUtils.filename(path);
    VimmaHost.say(win, `:config: ${name} is a link to ${tilde(file.target)}, which does not exist`);
    return;
  }
  try {
    await createFromTemplate(path);
  } catch (e) {
    if (!(await IOUtils.exists(path))) {
      console.error(`vimma: cannot create ${path}`, e);
      VimmaHost.say(win, `:config: cannot create ${path}`);
      return;
    }
  }
  openUrl(win, `view-source:${PathUtils.toFileURI(path)}`, "tab");
}

/**
 * A one-shot timer set again at each tick, not an interval: a repeating timer leaves the timer
 * list while it fires, and the browser-test harness, which lists repeating timers once as a
 * run starts, then reports it as left behind by whichever test file runs first.
 */
function startTimer() {
  if (timer !== null) lazy.clearTimeout(timer);
  const ms = Math.max(50, Services.prefs.getIntPref(POLL_PREF, DEFAULT_POLL_MS));
  timer = lazy.setTimeout(() => {
    startTimer();
    poll();
    bookmarksFile.tick().catch((e) => console.error("vimma: bookmarks.toml check failed", e));
  }, ms);
}

function onPref(_subject: unknown, _topic: string, pref: string) {
  if (pref === POLL_PREF) startTimer();
  else ConfigHost.reload(); // another path: read it now
}

/**
 * `:source`: the file read, then a word on it in the window it was typed in, since a file that
 * applies changes nothing visible at once. Errors and warnings are in the status bar already.
 * @param subject  that window (null from an older caller)
 * @param data  `:source`'s path as typed, "" or null without one
 */
const reloadObserver = (subject: unknown, _topic: string, data: string | null) => {
  ConfigHost.reload(data ?? "")
    .then(() => {
      const win = subject as BrowserWindow | null;
      if (!win || errors.length) return;
      const name = PathUtils.filename(ConfigHost.path);
      const missing = !sourced && signature === "missing";
      VimmaHost.say(win, missing ? `${name} missing; using the defaults` : `sourced ${name}`);
    })
    .catch((e) => console.error("vimma: :source failed", e));
};

/** @param subject  the window `:config` was typed in */
const editObserver = (subject: unknown) => {
  edit(subject as BrowserWindow).catch((e) => console.error("vimma: :config failed", e));
};

/** @param win  the first window, for the first run's notice */
function start(win: BrowserWindow) {
  Services.prefs.addObserver(PATH_PREF, onPref);
  Services.prefs.addObserver(POLL_PREF, onPref);
  Services.obs.addObserver(reloadObserver, CONFIG_RELOAD_TOPIC);
  Services.obs.addObserver(editObserver, CONFIG_EDIT_TOPIC);
  startTimer();
  bookmarksFile.start();
  // Never blocks startup: the windows start on the built-in keymap and swap when read. The
  // first run's file, all comments, means the defaults: read after it either way.
  const created = firstRunBlocked() ? Promise.resolve() : firstRun(win);
  const first = created
    .catch((e) => console.warn("vimma: first run config not created", e))
    .finally(() => poll(true));
  // Its [workspaces] decide the workspace shown at the start, also when an imported file holds
  // them, which takes more rounds of reads than WorkspaceStore's load (config-imports).
  WorkspaceStore.awaitConfig(first);
}

function stop() {
  bookmarksFile.stop();
  if (timer !== null) lazy.clearTimeout(timer);
  timer = null;
  Services.prefs.removeObserver(PATH_PREF, onPref);
  Services.prefs.removeObserver(POLL_PREF, onPref);
  Services.obs.removeObserver(reloadObserver, CONFIG_RELOAD_TOPIC);
  Services.obs.removeObserver(editObserver, CONFIG_EDIT_TOPIC);
}

/**
 * An edit of config.toml: `compute` gets the file's text (null when it does not exist) and
 * returns the new text with whatever the caller wants back, `{ text: null }` to leave the file
 * alone, or `{ error }`. Written as writeFileNow writes, in the one edit queue (D11); then the
 * file is read, after the edit's task has ended, so the read never waits on the edit.
 */
async function rewriteConfig<R extends { text: string | null }>(
  compute: (text: string | null) => R | { error: string },
): Promise<R | { error: string }> {
  // One edit at a time: two that read the same text would both pass writeFileNow's check, and
  // the second rename would drop the first edit after both said they were written.
  const r = await edits.run(() => writeFileNow(configPath(), compute, MAX_CONFIG_FILE_BYTES));
  if (!("error" in r) && r.text !== null) await ConfigHost.reload();
  return r;
}

/**
 * `path` as an edit reads it: the file a symlink points to (`target`), its stat and its text, both
 * null when it does not exist. Refused for a link to nothing, a file that is not a regular one,
 * or one over `maxBytes`.
 */
async function readForEdit(
  path: string,
  maxBytes: number = Infinity,
): Promise<
  | {
      text: string | null;
      target: string;
      before: Awaited<ReturnType<IOUtilsNamespace["stat"]>> | null;
    }
  | { error: string }
> {
  let text: string | null = null;
  let before: Awaited<ReturnType<IOUtilsNamespace["stat"]>> | null = null;
  let target = path;
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    // isSymlink is lstat: a missing file throws, and is created from the template.
    let link = false;
    try {
      link = file.isSymlink();
    } catch (e) {
      if ((e as Thrown)?.result !== Cr.NS_ERROR_FILE_NOT_FOUND) throw e;
    }
    if (link) {
      // A link to nothing: writing would replace the user's link with a plain file.
      if (!file.exists()) return { error: `${path} is a link to a missing file; nothing written` };
      target = file.target;
    }
    before = await IOUtils.stat(target);
    // Only a regular file is read and replaced (a FIFO would block, a folder is not ours).
    if (before.type !== "regular")
      return { error: `${path} is not a regular file; nothing written` };
    // The size as well: a file swapped since its caller read it is never read whole.
    if ((before.size ?? 0) > maxBytes) return { error: `${path} is too large; nothing written` };
    text = await IOUtils.readUTF8(target);
  } catch (e) {
    if (!notFound(e)) return { error: `cannot read ${path}` };
  }
  return { text, before, target };
}

/**
 * One edit of `path` (config.toml, or bookmarks.toml beside it), run inside the edit queue: the
 * new text goes through a 0600 temporary file in the same folder, given the file's permissions
 * and renamed over the file, or over the file a symlink points to, so a dotfile link stays a link
 * and a crash never leaves half a file. A link to nothing is never replaced. Nothing is written
 * when the file changed while it was edited (`changed`: the caller may compute again from the new
 * text). A missing file is created, with its folder, only by a `compute` that takes null.
 * @param maxBytes  a larger file is not read (the bookmarks file's limit)
 */
async function writeFileNow<R extends { text: string | null }>(
  path: string,
  compute: (text: string | null) => R | { error: string },
  maxBytes: number = Infinity,
): Promise<R | { error: string; changed?: boolean }> {
  const read = await readForEdit(path, maxBytes);
  if ("error" in read) return read;
  const { text, before, target } = read;
  const r = compute(text);
  if ("error" in r || r.text === null) return r;
  const dir = PathUtils.parent(target) ?? "/";
  const tmp = PathUtils.join(
    dir,
    `.${PathUtils.filename(target)}.${Services.uuid.generateUUID().toString().slice(1, 9)}`,
  );
  try {
    if (!(await IOUtils.exists(dir))) {
      await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: DIR_MODE });
    }
    // Empty and with the file's permissions before the text goes in, so that a 0600 file is
    // never readable more widely, even for a moment.
    await IOUtils.writeUTF8(tmp, "", { mode: "create" });
    await IOUtils.setPermissions(tmp, before ? before.permissions : FILE_MODE, false);
    await IOUtils.writeUTF8(tmp, r.text, { mode: "overwrite" });
    // The file's text as well as its time: an edit within the time's resolution changes it. The
    // type first: a file swapped for a FIFO would block the read, and the edit queue with it.
    const stat = await IOUtils.stat(target).catch(() => null);
    const now =
      stat === null || stat.type === "regular"
        ? await IOUtils.readUTF8(target).catch(() => null)
        : null;
    if (now !== text || (stat?.lastModified ?? null) !== (before?.lastModified ?? null)) {
      await IOUtils.remove(tmp);
      return { error: `${path} changed meanwhile; nothing written`, changed: true };
    }
    await IOUtils.move(tmp, target);
  } catch (e) {
    console.error(`vimma: cannot write ${path}`, e);
    await IOUtils.remove(tmp, { ignoreAbsent: true }).catch(() => {});
    return { error: `cannot write ${path}` };
  }
  return r;
}

/**
 * `:route add`'s write (ConfigHost.addRoute), run inside the edit queue (routes-file
 * Behaviour 8, decision 7): appended to the routes file, routes.toml when it exists, else
 * config.toml (created from the template when missing), through writeFileNow, so that a file
 * changed meanwhile is never written over and a symlinked file stays a link. It never creates
 * routes.toml. A file that cannot be written (a read-only link into a generated store) is said
 * so, with the lines to add by hand.
 * @returns `added`: the file written
 */
async function writeRoute(rule: {
  domain: string;
  workspace: string;
}): Promise<{ error: string } | { added: string }> {
  const routes = routesPath();
  const inRoutes = isLink(routes) || (await IOUtils.exists(routes));
  const path = inRoutes ? routes : configPath();
  const name = inRoutes ? ROUTES_FILE : "config.toml";
  const r = await writeFileNow(
    path,
    (text) => {
      const hook = Cu.isInAutomation ? ConfigHost._duringRouteWriteForTests : null;
      hook?.(path);
      if (!inRoutes) {
        // Decided again now: a routes.toml made meanwhile (a `git pull`) would leave the rule in
        // config.toml, where it no longer applies.
        if (isLink(routes) || existsNow(routes)) {
          return { error: `${ROUTES_FILE} appeared meanwhile; nothing written` };
        }
        const a = appendRouteText(text, rule, {
          mac: Services.appinfo.OS === "Darwin",
          files: writerFiles(),
        });
        if ("error" in a) return a;
        return { text: "create" in a ? a.create : text + a.append };
      }
      if (text === null) return { error: `${ROUTES_FILE} went away meanwhile; nothing written` };
      const a = appendRouteFileText(text, rule);
      return "error" in a ? a : { text: text + a.append };
    },
    inRoutes ? MAX_ROUTES_FILE_BYTES : MAX_CONFIG_FILE_BYTES,
  );
  if (!("error" in r)) return { added: name };
  if (!r.error.startsWith("cannot write")) return { error: r.error };
  const lines = routeBlockFor("", rule).trimEnd().split("\n").join(" / ");
  return { error: `cannot write ${name} (read-only?); add by hand: ${lines}` };
}

/**
 * An edit's error as the user should read it: a config.toml that cannot be written (a link into
 * a read-only store such as Nix's, a read-only folder, or a full disk) is said so, with the lines
 * to add by hand, as `:route add` says it (writeRoute).
 */
function readOnly(error: string, lines: string[]) {
  if (!error.startsWith("cannot write") || !lines.length) return error;
  // A URL's user and password are not shown: the status bar may be on a shared screen.
  const shown = lines.map(hideUserInfo);
  const name = PathUtils.filename(configPath());
  return `cannot write ${name} (read-only?); add by hand: ${shown.join(" / ")}`;
}

/**
 * A new file at `path` with `text`, never over one that is there (docs/specs/agent-apis.md
 * behaviour 24, decision 27): the folder is created with mode 0700 when missing, the text goes
 * into a 0600 temporary file beside it, which is moved into place only if nothing has the name,
 * so a file written meanwhile by the user or a sync is never replaced.
 */
async function createFileNow(
  path: string,
  text: string,
): Promise<{ text: string } | { error: string }> {
  const dir = PathUtils.parent(path) ?? "/";
  const name = PathUtils.filename(path);
  const tmp = PathUtils.join(
    dir,
    `.${name}.${Services.uuid.generateUUID().toString().slice(1, 9)}`,
  );
  try {
    if (!(await IOUtils.exists(dir))) {
      await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: DIR_MODE });
    }
    if (isLink(path) || (await IOUtils.exists(path))) {
      return { error: `${APIS_DIR}/${name} exists now; nothing was written` };
    }
    await IOUtils.writeUTF8(tmp, "", { mode: "create" });
    await IOUtils.setPermissions(tmp, FILE_MODE, false);
    await IOUtils.writeUTF8(tmp, text, { mode: "overwrite" });
    await IOUtils.move(tmp, path, { noOverwrite: true });
  } catch (e) {
    await IOUtils.remove(tmp, { ignoreAbsent: true }).catch(() => {});
    if (isLink(path) || existsNow(path)) {
      return { error: `${APIS_DIR}/${name} exists now; nothing was written` };
    }
    console.error(`vimma: cannot write ${path}`, e);
    return { error: `cannot write ${APIS_DIR}/${name}; nothing was written` };
  }
  return { text };
}

/**
 * Moves the files of the folder apis/ named `fileNames` aside, each to its removed name with one
 * copy number for all of them (docs/specs/agent-apis.md decision 59), never over a removed copy
 * that is there; returns the names they took. A file that is gone is skipped.
 */
async function trashFilesNow(
  fileNames: string[],
): Promise<{ moved: [string, string][] } | { error: string }> {
  const dir = apisDir();
  const present = (await folderNames(dir)) ?? [];
  let n = 1;
  // One copy number free for every file, so that `:api restore` brings them back together.
  for (;;) {
    const names = fileNames.map((f) => removedName(f, present, n));
    if (names.some((x) => x === null)) {
      return { error: "too many removed copies of it in apis/; nothing was moved" };
    }
    const top = Math.max(...names.map((x) => (x as { n: number }).n));
    if (names.every((x) => (x as { n: number }).n === top)) {
      n = top;
      break;
    }
    n = top;
  }
  const moved: [string, string][] = [];
  for (const f of fileNames) {
    const from = PathUtils.join(dir, f);
    if (!isLink(from) && !(await IOUtils.exists(from))) continue;
    const to = (removedName(f, present, n) as { name: string }).name;
    try {
      // A link is moved as a link: the file it points to is never touched.
      await IOUtils.move(from, PathUtils.join(dir, to), { noOverwrite: true });
      moved.push([f, to]);
    } catch (e) {
      console.error(`vimma: cannot move ${from} aside`, e);
      return { error: `cannot move ${APIS_DIR}/${f} aside` };
    }
  }
  return { moved };
}

/**
 * Brings back the newest removed copy of `fileName` and of each of `withIt` that has the same
 * copy number (`:api restore`, decision 59), never over a file that is there.
 * @param fileName  `<name>.toml`
 * @param withIt  `<name>.json`
 */
async function restoreFilesNow(
  fileName: string,
  withIt: string[],
): Promise<{ restored: string[]; kept: string[] } | { error: string }> {
  const dir = apisDir();
  const present = (await folderNames(dir)) ?? [];
  const newest = newestRemoved(fileName, present);
  if (!newest) return { error: `no removed copy of ${APIS_DIR}/${fileName}` };
  if (present.includes(fileName)) {
    return { error: `${APIS_DIR}/${fileName} is there; nothing was restored` };
  }
  const restored: string[] = [];
  const kept: string[] = [];
  for (const f of [fileName, ...withIt]) {
    const copy =
      f === fileName ? newest.name : `${f}.removed${newest.n === 1 ? "" : `.${newest.n}`}`;
    if (!present.includes(copy)) continue;
    if (present.includes(f)) {
      kept.push(copy);
      continue;
    }
    try {
      await IOUtils.move(PathUtils.join(dir, copy), PathUtils.join(dir, f), { noOverwrite: true });
      restored.push(f);
    } catch (e) {
      console.error(`vimma: cannot restore ${copy}`, e);
      if (f === fileName) return { error: `cannot restore ${APIS_DIR}/${fileName}` };
      kept.push(copy);
    }
  }
  return { restored, kept };
}

/**
 * Moves the service file `fromFile` of apis/ to `toFile` (`:api rename`, docs/specs/agent-apis.md
 * behaviour 75), never over a file, and only when `check` accepts its text as read now: a file
 * changed since the folder was read is not moved under a name given for what it was.
 * A link is moved as a link. `check` null: the move back after a token that could not be moved.
 */
async function renameFileNow(
  fromFile: string,
  toFile: string,
  check: ((text: string) => boolean) | null,
): Promise<{ ok: true } | { error: string }> {
  const dir = apisDir();
  const from = PathUtils.join(dir, fromFile);
  const to = PathUtils.join(dir, toFile);
  const taken = { error: `${APIS_DIR}/${toFile} exists now; nothing was renamed` };
  if (isLink(to) || existsNow(to)) return taken;
  if (check) {
    const got = await readConfig(from, MAX_SERVICE_FILE_BYTES);
    if (!("text" in got) || !check(got.text)) {
      return { error: `${APIS_DIR}/${fromFile} changed since it was read; nothing was renamed` };
    }
  }
  try {
    await IOUtils.move(from, to, { noOverwrite: true });
  } catch (e) {
    if (isLink(to) || existsNow(to)) return taken;
    console.error(`vimma: cannot rename ${from}`, e);
    return { error: `cannot rename ${APIS_DIR}/${fromFile}; nothing was renamed` };
  }
  return { ok: true };
}

/**
 * The folder apis/'s one writer (docs/specs/agent-apis.md behaviour 24 and decisions 27 and 59;
 * docs/security/08-config-toml.md F1, F10): a proposal's new file after the user's yes, and the
 * moves of `:api remove`, `:api restore` and `:api rename`, and the one-line edits of
 * `:api confirm`, `:api set` and the token step, each run in the one edit queue so that none races
 * another edit. ApiHost decides what is written (`compute`, which checks the text again); this
 * module only writes it.
 */
ApiHooks.connectFile({
  dir: () => apisDir(),
  create: (fileName, compute, beside) =>
    edits.run(async () => {
      const path = PathUtils.join(apisDir(), fileName);
      // Counted again inside the queue: a file added meanwhile must not push the user's
      // last-named file past the 32nd (behaviour 27).
      if (serviceFiles((await folderNames(apisDir())) ?? []).read.length >= MAX_SERVICES) {
        return {
          error: `${APIS_DIR}/ holds ${MAX_SERVICES} service files already; nothing was written`,
        };
      }
      const r = compute(isLink(path) || existsNow(path) ? "" : null);
      if ("error" in r) return r;
      if (!beside) return createFileNow(path, r.text);
      // docs/specs/recorded-apis.md behaviour 21: a recorded service's description goes first,
      // so that its service file never stands without it, and goes again when that file cannot
      // be written.
      const besidePath = PathUtils.join(apisDir(), beside.fileName);
      const first = await createFileNow(besidePath, beside.text);
      if ("error" in first) return first;
      const made = await createFileNow(path, r.text);
      if ("error" in made) await IOUtils.remove(besidePath, { ignoreAbsent: true }).catch(() => {});
      return made;
    }),
  trash: (fileNames) => edits.run(() => trashFilesNow(fileNames)),
  restore: (fileName, withIt) => edits.run(() => restoreFilesNow(fileName, withIt)),
  rename: (fromFile, toFile, check) => edits.run(() => renameFileNow(fromFile, toFile, check)),
  // docs/specs/agent-apis.md behaviours 43 to 45: one line of a service's file, through the same
  // writer as config.toml's edits, never a file that is gone or changed meanwhile. `maxBytes`:
  // a recorded description, replaced on the user's `y` (recorded-apis behaviour 30), is larger.
  edit: (fileName, compute, maxBytes = MAX_SERVICE_FILE_BYTES) =>
    edits.run(async () => {
      const path = PathUtils.join(apisDir(), fileName);
      const shown = `${APIS_DIR}/${fileName}`;
      const r = await writeFileNow(
        path,
        (text) =>
          text === null ? { error: `${shown} is gone; nothing was written` } : compute(text),
        maxBytes,
      );
      if (!("error" in r)) return { ok: true as const };
      // writeFileNow names the file by its path; the notice names it as the folder's.
      return { error: r.error.split(path).join(shown) };
    }),
  reload: () => ConfigHost.reload(),
});

export const ConfigHost = {
  /**
   * Test-only (browser_vimma_routes_file.ts): run, with the file's path, while `:route add`
   * computes the new text, so that a test can change the file meanwhile; read only in
   * automation (`Cu.isInAutomation`).
   */
  _duringRouteWriteForTests: null as ((path: string) => void) | null,

  /**
   * routes.toml's errors, and config.toml's routes it leaves out (docs/specs/routes-file.md
   * Behaviours 3 to 5), as the status bar shows them after config.toml's.
   */
  get routesProblems(): readonly ConfigError[] {
    return [...routesFileErrors, ...routesWarnings];
  },

  /** routes.toml beside config.toml's path, whether or not it exists. */
  get routesFile() {
    return routesPath();
  },

  /** The bookmarks.toml mirror (docs/specs/bookmarks-file.md), for tests and about:vimma. */
  bookmarksFile,

  /**
   * `:bookmarks forget` (docs/specs/bookmarks-file.md Behaviour 19), which vimma.js hands the
   * host through host-services. A function of its own, so it can be handed over alone.
   * @returns what to tell the user
   */
  bookmarksForget(): Promise<string> {
    return bookmarksFile.forget();
  },

  /**
   * `:bookmarks export` and `export!` (docs/specs/bookmarks-file.md Behaviour 17), which vimma.js
   * hands the host through host-services.
   * @param win  the window the command was typed in
   * @param replace  `export!`
   * @returns what to tell the user
   */
  bookmarksExport(win: BrowserWindow | null, replace: boolean): Promise<string> {
    return bookmarksFile.exportFile(win, replace);
  },

  /** The words `:bookmarks` completes to while the feature is on: export, export! and forget. */
  bookmarksWords() {
    return bookmarksFile.words();
  },

  /**
   * The last read's errors, which kept the file from applying (`[search]`'s, found after it
   * applied, are not among them), and the file they are about: why the agent window has no model
   * (docs/specs/builtin-agent.md, Behaviour 6). A method, not a getter, so that vimma.js can hand
   * the host this function on its own (HostServices).
   */
  refused(): { errors: readonly ConfigError[]; file: string } {
    return { errors, file: PathUtils.filename(errorsPath || configPath()) };
  },

  /**
   * Once per browser window (vimma.js), after VimmaHost and PaneViews: the config in force now,
   * and polling while any window is open.
   */
  init(win: BrowserWindow) {
    if (windows.has(win)) return;
    const first = windows.size === 0;
    windows.add(win);
    if (active) applyToWindow(win, active.config);
    sayNewApiFiles();
    win.addEventListener(
      "unload",
      () => {
        windows.delete(win);
        if (!windows.size) stop();
      },
      { once: true },
    );
    if (first) start(win);
    win.delayedStartupPromise.then(() => {
      if (windowUp || win.closed) return;
      windowUp = true;
      tellUpdates();
      // apis/, unread until now: the next read takes it.
      poll();
    });
  },

  /**
   * Reads config.toml now, changed or not (`:source`, a new path), or with `arg` (`:source
   * <path>`) that file instead.
   * @param arg  a path as typed
   * @returns settled once the read is applied or reported
   */
  async reload(arg: string = ""): Promise<void> {
    const path = sourcePath(arg);
    if (path) {
      await exclusive(() => source(path));
      return;
    }
    await poll(true);
    // A read was running: ours was queued behind it.
    while (running) await running;
    await bookmarksFile.tick(true);
  },

  /**
   * `:route add`: a `domain` rule appended to the routes file (routes.toml when it exists, else
   * config.toml, created from the template when missing; routes-file decision 7), then the files
   * read. Refused, with nothing written, when the file would not parse with the rule or changed
   * meanwhile. Run in the one edit queue (setup-v2 decision 5), so that a rewrite of config.toml
   * never races it.
   * @returns `added`: the file, for the notice
   */
  async addRoute(rule: {
    domain: string;
    workspace: string;
  }): Promise<{ error: string } | { added: string }> {
    const r = await edits.run(() => writeRoute(rule));
    if ("error" in r) return r;
    // ConfigHost, not `this`: vimma.js hands the host this method on its own (HostServices).
    await ConfigHost.reload();
    return r;
  },

  /**
   * Keys set in config.toml by their lines alone (docs/specs/setup-v2.md decision 5): the
   * setup's one writer, run as `addAgentProvider` writes, then the file read. Nothing is written
   * when the file does not load now, would not load with the edits (parseConfig, before the
   * rename), changed meanwhile, or already says so.
   * `keys` may be a plan run on the file's text inside the queue, so that what is written is
   * judged against the file at that moment (setup-v2 decision 4); a plan of no keys writes
   * nothing, not even a missing file.
   * @returns why not, or null once written (or already so) and read
   */
  async setConfigKeys(
    keys: readonly TomlEdit[] | ((text: string | null) => readonly TomlEdit[] | { error: string }),
  ): Promise<string | null> {
    let planned: readonly TomlEdit[] = [];
    /** Tables the file writes as `table.key = …` lines only (bare names: setTomlKeys's rule). */
    const dottedTables = new Set();
    const r = await rewriteConfig((text) => {
      const edits = typeof keys === "function" ? keys(text) : keys;
      if ("error" in edits) return edits;
      if (!edits.length) return { text: null };
      planned = edits;
      for (const e of edits) {
        const header = new RegExp(`^[ \\t]*\\[[ \\t]*${e.table}[ \\t]*\\]`, "m");
        const dotted = new RegExp(`^[ \\t]*${e.table}[ \\t]*\\.`, "m");
        if (!header.test(text ?? "") && dotted.test(text ?? "")) dottedTables.add(e.table);
      }
      return setConfigKeysText(text, edits, {
        mac: Services.appinfo.OS === "Darwin",
        files: writerFiles(),
      });
    });
    if (!("error" in r)) return null;
    return readOnly(
      r.error,
      planned.map((e) =>
        // As the file writes the table: a `scroll.step = …` file takes a dotted line.
        dottedTables.has(e.table)
          ? `${e.table}.${e.key} = ${tomlLiteral(e.value)}`
          : `[${e.table}] ${e.key} = ${tomlLiteral(e.value)}`,
      ),
    );
  },

  /**
   * The built-in agent's setup (docs/specs/builtin-agent.md Behaviour 2-3): the provider picked
   * in the chat window goes into config.toml as `[[agent.providers]]`, by name, kind, endpoint,
   * model and vision only (its key stays in login storage), and with `makeDefault` becomes
   * `[agent] default`, so that it survives a restart; then the file is read. The file's other
   * lines stay as they are. Written through a 0600 temporary file renamed over the file a
   * symlinked config.toml points to, so a dotfile link stays a link; nothing is written when the
   * file does not parse, would not with the edit, or changed while it was edited.
   * @returns the name it has in the file
   */
  async addAgentProvider(
    provider: AgentProviderConfig,
    { makeDefault }: { makeDefault: boolean },
  ): Promise<{ name: string } | { error: string }> {
    let added: string[] = [];
    const r = await rewriteConfig((text) => {
      const out = addAgentProviderText(text, provider, {
        makeDefault,
        mac: Services.appinfo.OS === "Darwin",
        files: writerFiles(),
      });
      if (!("error" in out)) added = out.added;
      return out;
    });
    return "error" in r ? { error: readOnly(r.error, added) } : { name: r.name };
  },

  /**
   * `:siteunbind --save` and `:sitebind --delete` (docs/specs/site-unbind-command.md decision
   * 10): canonical keys added to, or removed from, `[sites."<table>"] unbind`, the file's other
   * lines kept, then the file read. Written as `addAgentProvider` writes; nothing is written
   * when the file has errors, would not load with the edit, changed meanwhile, or already says
   * so (a key it lists, or none of the keys to remove).
   */
  async editSiteUnbind(
    table: string,
    change: { add?: string[]; remove?: string[] },
  ): Promise<{ added: string[]; already: string[]; removed: string[] } | { error: string }> {
    const r = await rewriteConfig((text) => {
      const edit = editSiteUnbindText(text, table, change, {
        mac: Services.appinfo.OS === "Darwin",
        files: writerFiles(),
      });
      if ("error" in edit) return edit;
      return { ...edit, text: edit.text === text ? null : edit.text };
    });
    if ("error" in r) return r;
    return { added: r.added, already: r.already, removed: r.removed };
  },

  /**
   * config.toml's text as Vimma's writers judge it (the setup's plan and its check): parsed with
   * the files it imports as last read (docs/specs/config-imports.md decision 7). Null: no file,
   * the defaults.
   */
  parseConfigText(text: string | null): ParseResult {
    return writerFiles().parse(text ?? "");
  },

  /**
   * config.toml's text as a poll reads it (readConfig: a regular file within the cap, strict
   * UTF-8), for the setup's check: null when it is missing, `{ problem }` when it cannot be read.
   */
  async readConfigText(): Promise<string | null | { problem: string }> {
    const got = await readConfig(configPath());
    if ("text" in got) return got.text;
    return "problem" in got ? { problem: got.problem } : null;
  },

  /** The files config.toml imports, as core's writers take them. */
  get writerFiles(): ConfigReader {
    return writerFiles();
  },

  /**
   * The files of the last read in merge order, config.toml (or the sourced file) last, each with
   * its path and state: "read", "optional, absent", or why it was not read
   * (docs/specs/config-imports.md behaviour 26). Empty without an import line.
   */
  get files(): { path: string; state: string }[] {
    if (!lastRead || lastRead.files.files.length < 2) return [];
    return lastRead.files.files.map((f) => ({
      path: f.path,
      state:
        f.state === "read"
          ? "read"
          : f.state === "absent"
            ? "optional, absent"
            : (f.reason ?? "not read"),
    }));
  },

  /**
   * One poll of the files, as the timer runs it: read only what changed (tests hold the timer
   * off with a long `vimma.config.pollMs` and poll by hand).
   */
  async poll(): Promise<void> {
    await poll();
    while (running) await running;
  },

  firstRun,

  /** Why startup leaves config.toml alone, or null when it creates a missing one. */
  get firstRunBlocked() {
    return firstRunBlocked();
  },

  /** The resolved config in force (core's ResolvedConfig), null before the first read. */
  get config() {
    return active?.config ?? null;
  },

  /** The last read's errors, [] when it was applied (the status bar shows the first). */
  get errors() {
    return errors;
  },

  /**
   * What the last read left out of a file it applied, such as a provider whose `cli` this build
   * does not know (#742); [] otherwise. The status bar shows them after the errors.
   */
  get warnings() {
    return warnings;
  },

  /** The file whose config is in force: config.toml, or the one `:source <path>` read. */
  get path() {
    return sourced ?? configPath();
  },

  /** config.toml, or the file `vimma.config.path` names; never a `:source <path>` one. */
  get configFile() {
    return configPath();
  },

  /** The file `errors` are about (about:vimma). */
  get errorsPath() {
    return errorsPath || configPath();
  },

  /** The keymap in force (core's Keymap), null before the first read (about:vimma). */
  get keymap() {
    return active?.keymap ?? null;
  },

  /**
   * The file as last read (about:vimma): "pending" before the first read, "missing" (the
   * defaults), else "read" (applied, or the previous config kept when `errors` is not empty).
   */
  get file(): "pending" | "missing" | "read" {
    if (!active) return "pending";
    if (sourced) return "read";
    return signature === "missing" ? "missing" : "read";
  },
};
