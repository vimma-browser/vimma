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

import {
  MAX_CONFIG_FILE_BYTES,
  addAgentProviderText,
  appendRouteText,
  formatConfigError,
  rawUpdatesCheck,
  reloadConfig,
  resolveSourcePath,
  setConfigKeysText,
} from "../core/config.mjs";
import { MAX_BOOKMARKS_FILE_BYTES, inlineBookmarkTables } from "../core/bookmarks-file.mjs";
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
import { locateKeys, tomlLiteral } from "../core/toml.mjs";
import { routeBlockFor } from "../core/routes.mjs";
import {
  CONFIG_EDIT_TOPIC,
  CONFIG_RELOAD_TOPIC,
  PDF_OUTLINE_PREF,
  VimmaHost,
} from "../host/VimmaHost.sys.mjs";
import { openUrl } from "../host/tab-ops.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { PrivateSwap } from "../host/private-swap.mjs";
import { CloseLastTab } from "../host/close-last-ops.mjs";
import { SearchHost } from "../search/SearchHost.sys.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { API_RECORD_PREF } from "../services/ApiRecorder.sys.mjs";
import { PaneViews } from "../split/PaneView.mjs";
import { Passwords } from "../services/Passwords.sys.mjs";
import { ThemeHost } from "../ui/theme-host.mjs";
import { BookmarksToolbar } from "../ui/bookmarks-toolbar.mjs";
import { Toolbar } from "../ui/toolbar.mjs";
import { PanelNumbers } from "../ui/side-panel.mjs";
import { TabLine, TabLineConfig } from "../ui/tabline.mjs";
import { NoticeConfig } from "../ui/notice.mjs";
import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { VimmaUpdates } from "../updates/VimmaUpdates.sys.mjs";
import { WorkspaceRouter } from "../workspaces/WorkspaceRouter.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import {
  BookmarksFileImpl,
  fileSignature,
  hexDigest,
  signatureHead,
} from "./BookmarksFile.sys.mjs";

/** @import { ActiveConfig, ConfigError, ResolvedConfig } from "../core/config.mjs" */
/** @import { RoutesFile } from "../core/routes-file.mjs" */

const lazy = /** @type {Lazy<"clearTimeout" | "setTimeout" | "PrivateBrowsingUtils">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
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
const notFound = (/** @type {unknown} */ e) => /** @type {Thrown} */ (e)?.name === "NotFoundError";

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
 * @type {RoutesFile | null}
 */
let routesGood = null;
/** @type {ConfigError[]} routes.toml's errors, each with `file` */
let routesFileErrors = [];
/** @type {ConfigError[]} config.toml's routes that routes.toml leaves out (Behaviours 3, 4) */
let routesWarnings = [];
/** The text of the config in force and its file, for each rule's line (about:vimma). */
let appliedText = "";
let appliedPath = "";
/**
 * The last text use() was given, to read it again when routes.toml appears or goes, since that
 * decides whether its `routes` are checked (parseConfig's routesFile).
 * @type {{ path: string, text: string, left: ConfigError[] } | null}
 */
let lastUse = null;

/** @type {ActiveConfig | null} the config in force; null until the first read */
let active = null;
/** The config in force is the defaults standing in for a file with errors, never applied. */
let fallback = false;
/**
 * @type {{ check: boolean, held: boolean } | null} what the last read told VimmaUpdates: the
 * setting in effect, which an unreadable `check` keeps (#967); null before the first read
 */
let updates = null;
/** @type {ConfigError[]} the last read's errors; [] when it was applied */
let errors = [];
/** @type {ConfigError[]} what the last applied read left out (an unknown agent CLI, #742) */
let warnings = [];
/** The file `errors` are about: config.toml, or the file `:source <path>` named. */
let errorsPath = "";
/** @type {string | null} the file `:source <path>` put in force; null: config.toml */
let sourced = null;
/** What the file looked like at the last read (fileSignature); "" forces one. */
let signature = "";
/**
 * Why the last read of config.toml failed (not UTF-8, no permission, …), null when it read. It
 * is read again at each poll until it reads, as a failure may pass without a change the
 * signature sees (a folder's permissions, a transient I/O error), but without counting as a
 * change of the file: `:source <file>` stays in force, and nothing is said again.
 * @type {string | null}
 */
let failed = null;
/**
 * A poll found config.toml gone after a read of it: the next poll that finds it gone too applies
 * the defaults (an editor's save, or a `git checkout`, can leave it gone for a moment).
 */
let goneOnce = false;
/** @type {Promise<void> | null} */
let running = null;
/** Another read was asked for while one ran (`:source` during a poll). */
let again = false;
/** @type {number | null} */
let timer = null;
/** @type {Set<BrowserWindow>} */
const windows = new Set();
/**
 * `[ui] toolbar` of the last config applied; null before the first. The pref is written only
 * when it changes, so ctrl+b u lasts until a restart or an edit of that line, as a tmux `set`
 * lasts until .tmux.conf is sourced (docs/specs/toolbar-toggle.md decision 4).
 * @type {string | null}
 */
let appliedToolbar = null;
/** `[ui] pdf_outline` of the last config applied; null before the first. @type {string | null} */
let appliedPdfOutline = null;
/**
 * `[bookmarks] bookmarklets` of the last config.toml read that applied, for the bookmarks.toml
 * mirror. @type {import("../core/bookmarks.mjs").BookmarkletsSetting}
 */
let appliedBookmarklets = "none";
/**
 * `[bookmarks] write_back` of the last config.toml read that applied (bookmarks-file D12).
 * @type {import("../core/bookmarks-file.mjs").WriteBack}
 */
let appliedWriteBack = "all";
/**
 * The one queue of edits (docs/specs/bookmarks-file.md D11): config.toml's (rewriteConfig) and
 * bookmarks.toml's, and the bookmarks mirror's applies to Places. A task never waits for a task
 * it queues: an edit's re-read runs after the edit's task ends.
 */
const edits = serialQueue();
/** @type {ConfigError[]} bookmarks.toml's errors and warnings (docs/specs/bookmarks-file.md) */
let bookmarksErrors = [];

/**
 * bookmarks.toml beside config.toml (docs/specs/bookmarks-file.md): fed config.toml's text after
 * each read and polled with it; its errors join the status bar's.
 */
const bookmarksFile = new BookmarksFileImpl({
  configPath,
  queue: edits,
  writeFile: (path, compute) => writeFileNow(path, compute, MAX_BOOKMARKS_FILE_BYTES),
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
let appliedTabline = /** @type {string | null} */ (null);

/** @param {BrowserWindow} win @param {ResolvedConfig} config */
function applyToWindow(win, config) {
  const view = PaneViews.get(win);
  if (!view) return;
  view.max = config.panes.max;
  view.maxSplits = config.panes.maxSplits;
  view.newTab = config.panes.newTab;
  view.mode = config.panes.layout;
  view.mainSize = config.panes.mainSize;
}

/**
 * @param {ActiveConfig} next
 * @param {string} text  the file it was read from, to locate `[search]`'s problems
 */
function apply(next, text) {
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
  // A file with errors keeps the saved-password prefs in force even before any good read
  // (Passwords.sys.mjs): the defaults would turn saving and fill on load back on.
  Passwords.configure(fallback ? null : config.passwords);
  PanelNumbers.set(config.panel.numbers);
  VimmaActors.setScrollStep(config.scroll.step);
  // As Passwords: the defaults standing in for a file with errors would let proposals through
  // that the file's `[mcp] api_propose = "off"` refuses, so `[mcp]` stays unknown until a good read.
  McpHost.configure(fallback ? null : config.mcp);
  McpHost.configureAgent(config.agent);
  if (config.ui.toolbar !== appliedToolbar) {
    appliedToolbar = config.ui.toolbar;
    Toolbar.setHidden(config.ui.toolbar === "hidden");
  }
  // docs/specs/tab-line.md decision 5: as `[ui] toolbar`, so `:tabline` lasts until the line changes.
  if (config.ui.tabline !== appliedTabline) {
    appliedTabline = config.ui.tabline;
    TabLine.setting = config.ui.tabline;
  }
  TabLineConfig.set({
    width: config.ui.tablineWidth,
    statusTab: config.statusbar.tab,
    mouse: config.ui.tablineMouse,
  });
  // Issue #1686: the next notice of any window takes it.
  NoticeConfig.base = config.ui.noticeMs;
  // docs/specs/pdf-mode.md decision 19: Vimma's outline beside a PDF, applied as `[ui] toolbar`
  // is, at startup and when the line changes.
  if (config.ui.pdfOutline !== appliedPdfOutline) {
    appliedPdfOutline = config.ui.pdfOutline;
    Services.prefs.setBoolPref(PDF_OUTLINE_PREF, config.ui.pdfOutline === "hidden");
  }
  // docs/specs/bookmarks-toolbar-hidden.md decisions 4 and 7, applied as `[ui] toolbar` is.
  BookmarksToolbar.configure(config.ui.bookmarksToolbar, (text) => {
    const [win] = windows;
    if (win) VimmaHost.say(win, text);
  });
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
  SearchHost.setConfig(config.search, locateKeys(text)).catch((e) =>
    console.error("vimma: [search] not applied", e),
  );
  // `[mcp] workspace` names the agent workspace the reconcile ensures (vimma-mcp decision 8).
  WorkspaceStore.setConfig(config.workspaces, { agent: config.mcp.workspace }).catch((e) =>
    console.error("vimma: [workspaces] not applied", e),
  );
}

/**
 * Sets the errors of the last read and hands them to the status bar, which names the file.
 * @param {string} path
 * @param {ConfigError[]} list  [] when the file was applied
 * @param {boolean} kept  a config was in force before (else: the defaults are)
 * @param {ConfigError[]} [left]  what an applied file left out, or took from a default
 */
function report(path, list, kept, left = []) {
  errors = list;
  warnings = left;
  errorsPath = path;
  if (warnings.length) {
    const lines = warnings.map((e) => formatConfigError(e, path));
    console.warn(`vimma: ${path} applied with warnings:\n  ${lines.join("\n  ")}`);
  }
  if (errors.length) {
    // Logged once per change of the file (or :source): the signature holds until then.
    const lines = errors.map((e) => formatConfigError(e, path));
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
  /** @param {ConfigError} e */
  const warning = (e) => ({ ...e, warning: true });
  VimmaHost.configure({
    configErrors: [
      ...errors,
      ...warnings.map(warning),
      ...SearchHost.errors,
      ...bookmarksErrors,
      ...routesFileErrors,
      ...routesWarnings.map(warning),
      ...ApiHost.statusErrors,
    ],
    configFile: PathUtils.filename(errorsPath || configPath()),
  });
}
SearchHost.onErrors = showErrors;

/**
 * Applies `text` (the contents of `path`) when it is valid, else reports its errors.
 * @param {string} path
 * @param {string} text
 * @param {ConfigError[]} [left]  more that an applied file leaves out
 * @returns {boolean} whether it was applied
 */
function use(path, text, left = []) {
  lastUse = { path, text, left };
  const previous = active;
  const r = reloadConfig(active, text, {
    mac: Services.appinfo.OS === "Darwin",
    routesFile: routesPresent,
  });
  active = r.active;
  const wasFallback = fallback;
  fallback = previous === null ? r.errors.length > 0 : fallback && r.errors.length > 0;
  if (active !== previous) apply(active, text);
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
    raw: r.errors.length ? rawUpdatesCheck(text) : null,
    hadConfig: previous !== null && !wasFallback,
    previous: updates,
  });
  VimmaUpdates.configure(updates);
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
 * @param {string} path
 */
function isLink(path) {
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
 * @param {string} path
 */
function existsNow(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file.exists();
}

/** A failed read of routes.toml: no rule from it, never config.toml's in its place. */
const unreadRoutes = (/** @type {string} */ message) => ({
  routes: null,
  defaultWorkspace: null,
  lines: [],
  errors: [{ file: ROUTES_FILE, path: "", message }],
});

/**
 * routes.toml's stat signature: "missing" only when nothing is there; "unreadable" for a link to
 * nothing, which is still the user's routes file, and for a stat that fails otherwise, so that
 * routes.toml's trouble never keeps config.toml from loading.
 * @param {string} path
 * @returns {Promise<string>}
 */
async function routesStat(path) {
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
 * @param {string} now
 */
async function readRoutes(now) {
  const path = routesPath();
  /** @type {RoutesFile} */
  let r;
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
 * @param {string} path
 * @param {number} [maxBytes]
 * @returns {Promise<({ text: string } | { problem: string } | { missing: true }) &
 *   { signature: string }>}
 */
async function readConfig(path, maxBytes = MAX_CONFIG_FILE_BYTES) {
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
    const denied = /** @type {Thrown} */ (e)?.name === "NotAllowedError";
    return { problem: `cannot be read${denied ? " (no permission)" : ""}; not read`, signature };
  }
}

/**
 * config.toml could not be read: said in the status bar, as an error in the file is, and the
 * config in force stays (the defaults, before any read). A read that fails the same way again,
 * at the next poll, is not said again.
 * @param {string} path
 * @param {string} message
 */
function refuse(path, message) {
  /** @type {ConfigError[]} */
  const list = [{ path: "", message }];
  if (active && errorsPath === path && JSON.stringify(errors) === JSON.stringify(list)) return;
  const previous = active;
  if (!active) {
    active = reloadConfig(null, "", { mac: Services.appinfo.OS === "Darwin" }).active;
    fallback = true;
    apply(active, "");
    applyRoutes();
  }
  // An unreadable config.toml may say `[updates] check = false`: hold checks off.
  updates = { check: false, held: true };
  VimmaUpdates.configure(updates);
  report(path, list, previous !== null);
}

/** @param {boolean} force  read even when the stat is unchanged (`:source`) */
async function check(force) {
  const path = configPath();
  // Both files at once, so that the first read is no later than config.toml's alone: a config
  // that arrives before WorkspaceStore is ready is the one its init reads (its first workspace
  // shown at the start), and a later one only adds to the workspaces init made.
  const [got, routesNow] = await Promise.all([readConfig(path), routesStat(routesPath())]);
  const seen = got.signature;
  // A link to nothing is the user's config.toml all the same: said, never the defaults.
  const now = seen === "missing" && isLink(path) ? "dangling" : seen;
  const routesChanged = force || routesNow !== routesSignature;
  let configChanged = force || now !== signature;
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
      use(lastUse.path, lastUse.text, lastUse.left);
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
    failed = read && "problem" in read ? read.problem : "a link to a missing file; not read";
    routesOnly();
    refuse(path, failed);
    return;
  }
  if (read && "missing" in read && active !== null) {
    // Removed between the stat and the read: seen as gone at the next poll. Before the first
    // read the defaults apply at once, as for a file that is not there.
    signature = "";
    routesOnly();
    return;
  }
  sourced = null; // config.toml changed (or a plain :source): it is the file in force again
  failed = null;
  const missing = now === "missing" || (read !== null && "missing" in read);
  const gone = missing && active !== null && signature !== "missing";
  signature = missing ? "missing" : now;
  const text = read && "text" in read ? read.text : "";
  const applied = use(path, text);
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
 * @param {string} path  absolute
 */
async function source(path) {
  // routes.toml stays the routes file under a sourced config, and is read now too
  // (docs/specs/routes-file.md Behaviour 7, decision 12).
  routesSignature = await routesStat(routesPath());
  await readRoutes(routesSignature);
  let text;
  try {
    text = await IOUtils.readUTF8(path);
  } catch (e) {
    if (!notFound(e)) console.error(`vimma: cannot read ${path}`, e);
    report(path, [{ path: "", message: notFound(e) ? "no such file" : "cannot be read" }], true);
    return;
  }
  // docs/specs/bookmarks-file.md Behaviour 6: a config tried out with `:source` never changes
  // bookmarks, so its inline tables are left out, each with a warning.
  const ignored = inlineBookmarkTables(text).map((t) => ({
    line: t.line,
    path: `bookmarks.${t.name}`,
    message: "ignored: :source <file> does not change bookmarks",
  }));
  if (use(path, text, ignored)) sourced = path;
}

/**
 * One read at a time. A forced read asked for during a running one runs after it, so `:source`
 * always sees the file as it is when it was typed.
 * @param {boolean} [force]
 * @returns {Promise<void>}
 */
function poll(force = false) {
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
 * @param {string} dir
 * @returns {Promise<string[] | null>}
 */
async function folderNames(dir) {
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
 * @param {boolean} force  read even when unchanged (`:source`)
 */
async function checkApis(force) {
  const dir = apisDir();
  const names = await folderNames(dir);
  /** @type {import("../services/ApiHost.sys.mjs").ServiceFileRead[]} */
  const files = [];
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
  // docs/specs/recorded-apis.md decision 16: a recorded service is in force only while
  // vimma.feature.api_record is on, so a change of the pref reads the folder again.
  const recorded = Services.prefs.getBoolPref(API_RECORD_PREF, false);
  const signature =
    `${recorded}|${names === null ? "missing" : (names ?? []).join("/")}|` + signatures.join("|");
  if (!force && signature === apisSignature) return;
  apisSignature = signature;
  const shown = JSON.stringify(ApiHost.statusErrors);
  await ApiHost.folderRead({ dir, names: names ?? [], files, over });
  if (JSON.stringify(ApiHost.statusErrors) !== shown) showErrors();
  sayNewApiFiles();
}

/**
 * The one-time notice of a service file Vimma did not write (decision 61): said in a window once
 * there is one, so that a file found at start is said when the first window opens.
 */
function sayNewApiFiles() {
  const win = [...windows].find((w) => !lazy.PrivateBrowsingUtils.isWindowPrivate(w));
  if (!win) return;
  const text = ApiHost.takeNewFilesNotice();
  if (text) VimmaHost.say(win, text, { untilKey: true });
}

/**
 * The notice of a token whose expiry date nears or passed (docs/specs/agent-apis.md behaviour 76),
 * once a stage: checked on every poll, not on a daily timer, so that a new local day is seen
 * within one poll also after a suspend, which a timer's monotonic clock does not count.
 */
async function sayTokenExpiry() {
  const win = [...windows].find((w) => !lazy.PrivateBrowsingUtils.isWindowPrivate(w));
  if (!win) return;
  const text = await ApiHost.takeExpiryNotices();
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
  const win = [...windows].find((w) => !lazy.PrivateBrowsingUtils.isWindowPrivate(w));
  if (!win) return;
  const text = ApiHost.takeNewOperationsNotices();
  if (text) VimmaHost.say(win, text, { untilKey: true });
}

/**
 * Runs `task` once no read is running, and holds polls off while it runs.
 * @param {() => Promise<void>} task
 */
async function exclusive(task) {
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
 * @param {string} arg
 */
function sourcePath(arg) {
  return resolveSourcePath(arg, {
    home: home(),
    xdgConfigHome: Services.env.get("XDG_CONFIG_HOME"),
    configDir: PathUtils.parent(configPath()) ?? "/",
  });
}

/**
 * Creates `path` from the commented template, its folder too (0700, only when missing), with
 * mode 0600. Never overwrites: "create" fails on a file (or symlink) that is there.
 * @param {string} path
 * @returns {Promise<boolean>} whether this call created it
 */
async function createFromTemplate(path) {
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
function tilde(/** @type {string} */ path) {
  const h = home();
  return path.startsWith(h + "/") ? `~${path.slice(h.length)}` : path;
}

/**
 * First run: creates a missing config.toml from the template (as `:config` would), with one
 * notice, and marks the profile done either way. An existing file, even empty, is left alone.
 * @param {BrowserWindow} win
 * @returns {Promise<"created" | "exists" | "failed">}
 */
async function firstRun(win) {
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
 * @returns {"path" | "done" | "automation" | null}
 */
function firstRunBlocked() {
  if (Services.prefs.getStringPref(PATH_PREF, "")) return "path";
  if (Services.prefs.getBoolPref(FIRST_RUN_PREF, false)) return "done";
  if (Cu.isInAutomation) return "automation";
  return null;
}

/**
 * `:config`: config.toml in a new tab (view-source, read-only), first created from the
 * commented template, folders too, when it does not exist. An existing file is never written.
 * @param {BrowserWindow} win
 */
async function edit(win) {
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

/**
 * @param {unknown} _subject
 * @param {string} _topic
 * @param {string} pref
 */
function onPref(_subject, _topic, pref) {
  if (pref === POLL_PREF) startTimer();
  else ConfigHost.reload(); // another path: read it now
}

/**
 * `:source`: the file read, then a word on it in the window it was typed in, since a file that
 * applies changes nothing visible at once. Errors and warnings are in the status bar already.
 * @param {unknown} subject  that window (null from an older caller)
 * @param {string} _topic
 * @param {string | null} data  `:source`'s path as typed, "" or null without one
 */
const reloadObserver = (subject, _topic, data) => {
  ConfigHost.reload(data ?? "")
    .then(() => {
      const win = /** @type {BrowserWindow | null} */ (subject);
      if (!win || errors.length) return;
      const name = PathUtils.filename(ConfigHost.path);
      const missing = !sourced && signature === "missing";
      VimmaHost.say(win, missing ? `${name} missing; using the defaults` : `sourced ${name}`);
    })
    .catch((e) => console.error("vimma: :source failed", e));
};

/** @param {unknown} subject  the window `:config` was typed in */
const editObserver = (subject) => {
  edit(/** @type {BrowserWindow} */ (subject)).catch((e) =>
    console.error("vimma: :config failed", e),
  );
};

/** @param {BrowserWindow} win  the first window, for the first run's notice */
function start(win) {
  Services.prefs.addObserver(PATH_PREF, onPref);
  Services.prefs.addObserver(POLL_PREF, onPref);
  Services.obs.addObserver(reloadObserver, CONFIG_RELOAD_TOPIC);
  Services.obs.addObserver(editObserver, CONFIG_EDIT_TOPIC);
  startTimer();
  bookmarksFile.start();
  // Never blocks startup: the windows start on the built-in keymap and swap when read. The
  // first run's file, all comments, means the defaults: read after it either way.
  const created = firstRunBlocked() ? Promise.resolve() : firstRun(win);
  created
    .catch((e) => console.warn("vimma: first run config not created", e))
    .finally(() => poll(true));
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
 * @template {{ text: string | null }} R
 * @param {(text: string | null) => R | { error: string }} compute
 * @returns {Promise<R | { error: string }>}
 */
async function rewriteConfig(compute) {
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
 * @param {string} path
 * @param {number} [maxBytes]
 * @returns {Promise<{ text: string | null, target: string,
 *   before: Awaited<ReturnType<IOUtilsNamespace["stat"]>> | null } | { error: string }>}
 */
async function readForEdit(path, maxBytes = Infinity) {
  /** @type {string | null} */
  let text = null;
  /** @type {Awaited<ReturnType<IOUtilsNamespace["stat"]>> | null} */
  let before = null;
  let target = path;
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    // isSymlink is lstat: a missing file throws, and is created from the template.
    let link = false;
    try {
      link = file.isSymlink();
    } catch (e) {
      if (/** @type {Thrown} */ (e)?.result !== Cr.NS_ERROR_FILE_NOT_FOUND) throw e;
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
 * @template {{ text: string | null }} R
 * @param {string} path
 * @param {(text: string | null) => R | { error: string }} compute
 * @param {number} [maxBytes]  a larger file is not read (the bookmarks file's limit)
 * @returns {Promise<R | { error: string, changed?: boolean }>}
 */
async function writeFileNow(path, compute, maxBytes = Infinity) {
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
 * @param {{ domain: string, workspace: string }} rule
 * @returns {Promise<{ error: string } | { added: string }>}  `added`: the file written
 */
async function writeRoute(rule) {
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
        const a = appendRouteText(text, rule, { mac: Services.appinfo.OS === "Darwin" });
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
 * @param {string} error
 * @param {string[]} lines
 */
function readOnly(error, lines) {
  if (!error.startsWith("cannot write") || !lines.length) return error;
  // A URL's user and password are not shown: the status bar may be on a shared screen.
  const shown = lines.map((l) => l.replace(/(:\/\/)[^/@\s"]*@/, "$1…@"));
  const name = PathUtils.filename(configPath());
  return `cannot write ${name} (read-only?); add by hand: ${shown.join(" / ")}`;
}

/**
 * A new file at `path` with `text`, never over one that is there (docs/specs/agent-apis.md
 * behaviour 24, decision 27): the folder is created with mode 0700 when missing, the text goes
 * into a 0600 temporary file beside it, which is moved into place only if nothing has the name,
 * so a file written meanwhile by the user or a sync is never replaced.
 * @param {string} path @param {string} text
 * @returns {Promise<{ text: string } | { error: string }>}
 */
async function createFileNow(path, text) {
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
 * @param {string[]} fileNames
 * @returns {Promise<{ moved: [string, string][] } | { error: string }>}
 */
async function trashFilesNow(fileNames) {
  const dir = apisDir();
  const present = (await folderNames(dir)) ?? [];
  let n = 1;
  // One copy number free for every file, so that `:api restore` brings them back together.
  for (;;) {
    const names = fileNames.map((f) => removedName(f, present, n));
    if (names.some((x) => x === null)) {
      return { error: "too many removed copies of it in apis/; nothing was moved" };
    }
    const top = Math.max(...names.map((x) => /** @type {{ n: number }} */ (x).n));
    if (names.every((x) => /** @type {{ n: number }} */ (x).n === top)) {
      n = top;
      break;
    }
    n = top;
  }
  /** @type {[string, string][]} */
  const moved = [];
  for (const f of fileNames) {
    const from = PathUtils.join(dir, f);
    if (!isLink(from) && !(await IOUtils.exists(from))) continue;
    const to = /** @type {{ name: string }} */ (removedName(f, present, n)).name;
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
 * @param {string} fileName  `<name>.toml`
 * @param {string[]} withIt  `<name>.json`
 * @returns {Promise<{ restored: string[], kept: string[] } | { error: string }>}
 */
async function restoreFilesNow(fileName, withIt) {
  const dir = apisDir();
  const present = (await folderNames(dir)) ?? [];
  const newest = newestRemoved(fileName, present);
  if (!newest) return { error: `no removed copy of ${APIS_DIR}/${fileName}` };
  if (present.includes(fileName)) {
    return { error: `${APIS_DIR}/${fileName} is there; nothing was restored` };
  }
  /** @type {string[]} */
  const restored = [];
  /** @type {string[]} */
  const kept = [];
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
 * @param {string} fromFile @param {string} toFile
 * @param {((text: string) => boolean) | null} check
 * @returns {Promise<{ ok: true } | { error: string }>}
 */
async function renameFileNow(fromFile, toFile, check) {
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
ApiHost.connectFile({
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
      if (!("error" in r)) return { ok: /** @type {const} */ (true) };
      // writeFileNow names the file by its path; the notice names it as the folder's.
      return { error: r.error.split(path).join(shown) };
    }),
  reload: () => ConfigHost.reload(),
});

export const ConfigHost = {
  /**
   * Test-only (browser_vimma_routes_file.js): run, with the file's path, while `:route add`
   * computes the new text, so that a test can change the file meanwhile; read only in
   * automation (`Cu.isInAutomation`).
   * @type {((path: string) => void) | null}
   */
  _duringRouteWriteForTests: null,

  /**
   * routes.toml's errors, and config.toml's routes it leaves out (docs/specs/routes-file.md
   * Behaviours 3 to 5), as the status bar shows them after config.toml's.
   * @returns {readonly ConfigError[]}
   */
  get routesProblems() {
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
   * @returns {Promise<string>} what to tell the user
   */
  bookmarksForget() {
    return bookmarksFile.forget();
  },

  /**
   * `:bookmarks export` and `export!` (docs/specs/bookmarks-file.md Behaviour 17), which vimma.js
   * hands the host through host-services.
   * @param {BrowserWindow | null} win  the window the command was typed in
   * @param {boolean} replace  `export!`
   * @returns {Promise<string>} what to tell the user
   */
  bookmarksExport(win, replace) {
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
   * @returns {{ errors: readonly ConfigError[], file: string }}
   */
  refused() {
    return { errors, file: PathUtils.filename(errorsPath || configPath()) };
  },

  /**
   * Once per browser window (vimma.js), after VimmaHost and PaneViews: the config in force now,
   * and polling while any window is open.
   * @param {BrowserWindow} win
   */
  init(win) {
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
  },

  /**
   * Reads config.toml now, changed or not (`:source`, a new path), or with `arg` (`:source
   * <path>`) that file instead.
   * @param {string} [arg]  a path as typed
   * @returns {Promise<void>} settled once the read is applied or reported
   */
  async reload(arg = "") {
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
   * @param {{ domain: string, workspace: string }} rule
   * @returns {Promise<{ error: string } | { added: string }>}  `added`: the file, for the notice
   */
  async addRoute(rule) {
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
   * @param {readonly import("../core/toml.mjs").TomlEdit[]
   *   | ((text: string | null) => readonly import("../core/toml.mjs").TomlEdit[] | { error: string })} keys
   * @returns {Promise<string | null>} why not, or null once written (or already so) and read
   */
  async setConfigKeys(keys) {
    /** @type {readonly import("../core/toml.mjs").TomlEdit[]} */
    let planned = [];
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
      return setConfigKeysText(text, edits, { mac: Services.appinfo.OS === "Darwin" });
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
   * @param {import("../core/config.mjs").AgentProviderConfig} provider
   * @param {{ makeDefault: boolean }} opts
   * @returns {Promise<{ name: string } | { error: string }>} the name it has in the file
   */
  async addAgentProvider(provider, { makeDefault }) {
    /** @type {string[]} */
    let added = [];
    const r = await rewriteConfig((text) => {
      const out = addAgentProviderText(text, provider, {
        makeDefault,
        mac: Services.appinfo.OS === "Darwin",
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
   * @param {string} table
   * @param {{ add?: string[], remove?: string[] }} change
   * @returns {Promise<{ added: string[], already: string[], removed: string[] } | { error: string }>}
   */
  async editSiteUnbind(table, change) {
    const r = await rewriteConfig((text) => {
      const edit = editSiteUnbindText(text, table, change, {
        mac: Services.appinfo.OS === "Darwin",
      });
      if ("error" in edit) return edit;
      return { ...edit, text: edit.text === text ? null : edit.text };
    });
    if ("error" in r) return r;
    return { added: r.added, already: r.already, removed: r.removed };
  },

  /**
   * One poll of the files, as the timer runs it: read only what changed (tests hold the timer
   * off with a long `vimma.config.pollMs` and poll by hand).
   * @returns {Promise<void>}
   */
  async poll() {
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
   * @returns {"pending" | "missing" | "read"}
   */
  get file() {
    if (!active) return "pending";
    if (sourced) return "read";
    return signature === "missing" ? "missing" : "read";
  },
};
