/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:vimma (spec: docs/specs/m5-about-vimma.md): what Vimma is doing, for the user and for a
// bug report. Firefox's own about: pages are a C++ table (AboutRedirector.cpp); this one is
// registered at runtime as an nsIAboutModule factory, the way BrowserTestUtils.registerAboutPage
// does it, so it needs no upstream patch. The page is chrome://browser/content/vimma/about/
// about.html loaded under the about:vimma URL, in the parent process (no URI_*_IN_CHILD flag),
// with the system principal its chrome: channel carries; web content cannot link to it (no
// URI_SAFE_FOR_UNTRUSTED_CONTENT). `collect` gathers the data; the page only renders it.

import { bindingTable } from "../core/help.mjs";
import { compileKeymap } from "../core/keymap.mjs";
import { formatConfigError } from "../core/config.mjs";
import type { ConfigError } from "../core/config.mjs";
import { leaves } from "../core/panes.mjs";
import { describeRoute } from "../core/routes.mjs";
import { redactReport, workspaceReport } from "../core/report.mjs";
import { ConfigHost } from "../config/ConfigHost.sys.mjs";
import { ENABLED_PREF, VimmaControl } from "../ctl/VimmaControl.sys.mjs";
import { VimmaHost } from "../host/VimmaHost.sys.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { tutorHiddenNames } from "../host/tutor-ops.mjs";
import { ControlHost } from "../host/control-ops.mjs";
import { PrivateSwap } from "../host/private-swap.mjs";
import { SearchHost } from "../search/SearchHost.sys.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { apiCounts, apiCountsText } from "../core/api-list.mjs";
import { PaneViews } from "../split/PaneView.mjs";
import { ThemeHost } from "../ui/theme-host.mjs";
import { VimmaUpdates } from "../updates/VimmaUpdates.sys.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceRouter } from "../workspaces/WorkspaceRouter.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { KeyLog } from "../host/key-log.mjs";
import type { KeyEvent } from "../host/key-log.mjs";

type LazyName = "AppConstants" | "BrowserWindowTracker" | "PrivateBrowsingUtils";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const ABOUT_URL = "about:vimma";
const PAGE_URL = "chrome://browser/content/vimma/about/about.html";
/** Generated at import by tools/version-files (patchManifest) and packaged by jar.mn. */
const PATCHES_URL = "chrome://browser/content/vimma/about/patches.json";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma";

export interface AboutData {
  version: { vimma: string; firefox: string; buildId: string; channel: string };
  patches: { patches: { path: string; hunks: number }[]; hunks: number } | null;
  modes: { window: number; current: boolean; mode: string }[];
  keys: KeyEvent[];
  /** `warnings`: what a loaded file left out or took from a default */
  config: {
    path: string;
    file: "pending" | "missing" | "read";
    errors: string[];
    warnings: string[];
    /** the files an import line read, in merge order (docs/specs/config-imports.md B26) */
    files: { path: string; state: string }[];
    /**
     * `errors`, `warnings` and `[search]`'s errors for the report: an imported file by its name
     * alone, since a folder outside home is not redacted and can name the user or their employer
     */
    named: { errors: string[]; warnings: string[]; search: string[] };
  };
  bindings: { name: string; group: string; bindings: string[]; overridden: boolean }[];
  /**
   * `[search]`; `template`: the alias whose template made the default engine
   * (docs/specs/search-engines.md, decision 14)
   */
  search: {
    default: string | null;
    fromConfig: boolean;
    template: string | null;
    aliases: { alias: string; engine: string; unencrypted: boolean }[];
    errors: string[];
  };
  /** name: the Omarchy theme's, or the built-in palette's when that is shown */
  theme: {
    source: string;
    omarchy: boolean | null;
    polling: boolean;
    builtin: string;
    appearance: { value: string; from: "config" | "pref" | "default" };
    path: string;
    state: string;
    mtime: number | null;
    lastError: string | null;
    warnings: string[];
    name: string | null;
  };
  /**
   * `live`: the window's open unpinned tabs (null without workspaces), beside the model's; the
   * rest from WindowWorkspaces.health
   */
  workspaces: {
    count: number;
    window: { name: string; active: boolean; tabs: number; panes: number }[];
    live: number | null;
    pendingMs: number | null;
    recovered: { reason: string; afterMs: number; agoMs: number } | null;
    lastError: string | null;
  };
  /**
   * `status`: full control's state with the minutes `:control on` left
   * (docs/specs/vimma-mcp.md 29 D)
   */
  control: { enabled: boolean; port: number | null; status: string };
  /**
   * agents (docs/specs/vimma-mcp.md): the switch and the agent workspace, with its tab count;
   * never its URLs or titles
   */
  mcp: {
    enabled: boolean;
    from: "session" | "config" | "pref";
    workspace: string | null;
    adopted: boolean;
    tabs: number;
  };
  /** Hyprland, or none needed on macOS, and the private placement */
  windowManager: string;
  /** Firefox's own shortcuts that are on and off (docs/specs/firefox-keys.md) */
  firefoxKeys: {
    on: { chord: string; id: string; label: string }[];
    off: { chord: string; id: string; command: string }[];
    unmatched: string[];
  };
  routes: RoutesData;
  /** how many APIs are in use (docs/specs/agent-apis.md behaviour 67) */
  apis: ApisData;
  /** the last update check and how to update (docs/specs/m6a-updater.md) */
  updates: Awaited<ReturnType<typeof VimmaUpdates.describe>>;
}

/**
 * The `[[routes]]` rules in force, and the one for the tab `:route` was typed in (by its uuid in
 * the page's `?tab=`): its host only, never its URL.
 */
interface RoutesData {
  /** `line`: in `file`, 0 when not known */
  rules: {
    index: number;
    match: string;
    workspace: string;
    skipped: string | null;
    shadowedBy: number | null;
    agent: boolean;
    line: number;
  }[];
  /** the routes file the rules came from (docs/specs/routes-file.md) */
  file: string;
  tab: { host: string; workspace: string; rule: number | null; target: string | null } | null;
  /**
   * the most recent link from another program (docs/specs/app-routes.md, decision 15): its names
   * and what it matched, never its URL
   */
  last: {
    names: readonly string[];
    rule: number | null;
    workspace: string | null;
    by: "rule" | "default" | "none";
  } | null;
  /** `[routing] default_workspace` */
  defaultWorkspace: { name: string; state: string } | null;
}

/**
 * The "APIs" section (docs/specs/agent-apis.md behaviour 67, decision 58): counts only, because
 * the services a person set up say which services they use and the report is pasted into public
 * issues; none in a private window, which has no APIs (decision 18).
 */
interface ApisData {
  /** the page is in a private window: nothing is counted */
  private: boolean;
  /** null in a private window */
  counts: ReturnType<typeof apiCounts> | null;
}

async function apisOf(win: BrowserWindow): Promise<ApisData> {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return { private: true, counts: null };
  return { private: false, counts: apiCounts(await ApiHost.list()) };
}

/**
 * The agents section (docs/specs/vimma-mcp.md, decision 27): on or off and why, and the agent
 * workspace with its tab count.
 */
function mcpOf(): AboutData["mcp"] {
  const agent = WorkspaceStore.agent;
  const ucid = agent?.userContextId ?? null;
  let tabs = 0;
  if (ucid !== null) {
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      if (lazy.PrivateBrowsingUtils.isWindowPrivate(w)) continue;
      // Its conversations' containers count as its own (docs/specs/agent-chat-v2.md V22).
      tabs += [...(w.gBrowser?.tabs ?? [])].filter(
        (t) => WorkspaceStore.workspaceOfContainer(t.userContextId)?.id === agent?.id,
      ).length;
    }
  }
  return {
    ...McpHost.state,
    workspace: agent?.name ?? null,
    adopted: !!agent && !WorkspaceStore.agentIsOurs(),
    tabs,
  };
}

/** An nsIAboutModule that is its own nsIFactory. */
const aboutModule = {
  QueryInterface: ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"]),
  getURIFlags() {
    return Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI;
  },
  getChromeURI() {
    return Services.io.newURI(PAGE_URL);
  },
  newChannel(uri: nsIURI, loadInfo: nsILoadInfo) {
    const channel = Services.io.newChannelFromURIWithLoadInfo(
      Services.io.newURI(PAGE_URL),
      loadInfo,
    );
    channel.originalURI = uri;
    return channel;
  },
  createInstance(iid: nsIJSIID<unknown>): unknown {
    return aboutModule.QueryInterface(iid);
  },
};

let registered = false;

async function fetchJson(url: string) {
  try {
    const response = await fetch(url);
    return await response.json();
  } catch {
    return null; // not packaged (an import without version-files): the page says so
  }
}

/** The theme directory's sibling `theme.name` (omarchy-theme-set writes it), or null. */
async function omarchyThemeName(dir: string) {
  try {
    return (await IOUtils.readUTF8(PathUtils.join(PathUtils.parent(dir) ?? dir, "theme.name")))
      .trim()
      .slice(0, 80);
  } catch {
    return null;
  }
}

/** The rules, and the match for the tab with uuid `tabId` in `win` (spec workspace-routing). */
function routesOf(win: BrowserWindow, tabId: string | null): RoutesData {
  const names = WorkspaceStore.definitions.workspaces.map((d) => d.name);
  const marks = WorkspaceRouter.ruleMarks();
  const { file, lines } = WorkspaceRouter.routesSource;
  const rules = WorkspaceRouter.routes.map((r, i) => ({
    index: r.index,
    line: lines[i] ?? 0,
    match: describeRoute(r),
    workspace: r.workspace,
    skipped: names.includes(r.workspace) ? null : "no such workspace",
    shadowedBy: marks[i]?.shadowedBy ?? null,
    agent: marks[i]?.agent ?? false,
  }));
  const last = WorkspaceRouter.lastLink;
  const defaultWorkspace = WorkspaceRouter.defaultWorkspaceState();
  const ww = WindowWorkspaces.get(win);
  const tab = tabId && ww?.model ? ww.tabOf(tabId) : null;
  if (!tab) return { rules, file, tab: null, last, defaultWorkspace };
  const uri = tab.linkedBrowser.currentURI;
  let host: string;
  try {
    host = uri.host;
  } catch {
    host = uri.scheme;
  }
  const hit = WorkspaceRouter.matchTab(tab);
  const inWs = WorkspaceStore.workspaceOfContainer(tab.userContextId);
  return {
    rules,
    file,
    last,
    defaultWorkspace,
    tab: {
      host,
      workspace: inWs?.name ?? "no workspace's container",
      rule: hit?.route.index ?? null,
      target: hit?.workspace.name ?? null,
    },
  };
}

/** The workspaces of `win`: each one's name, tab count and pane count. */
function workspacesOf(win: BrowserWindow) {
  const ww = WindowWorkspaces.get(win);
  const model = ww?.model;
  if (!model) return [];
  const view = PaneViews.get(win);
  /** A workspace not shown since a restore: its saved split, the one it will show. */
  const unvisited = (id: string) => {
    const s = ww.unvisitedSplits(id);
    const n = s && (s.shown ?? s.last);
    return s ? (s.splits.find((x) => x.number === n) ?? s.splits[0] ?? null) : null;
  };
  return model.workspaces.map((w) => {
    const active = w.id === model.active;
    const panes = active ? (view?.panes ?? null) : (view?.parked(w.id) ?? unvisited(w.id));
    return {
      name: w.name,
      active,
      tabs: w.tabs.length,
      panes: panes ? leaves(panes).length : 1,
    };
  });
}

/**
 * How `win`'s workspace model stands against its live tabs (WindowWorkspaces.health); no
 * counts for a window without workspaces.
 */
function healthOf(win: BrowserWindow) {
  const ww = WindowWorkspaces.get(win);
  if (!ww?.model) return { live: null, pendingMs: null, recovered: null, lastError: null };
  const { live, pendingMs, recovered, lastError } = ww.health();
  return { live, pendingMs, recovered, lastError };
}

/** The report's update line: on or off, the install type, the last result; no URL or path. */
function updatesLine(u: AboutData["updates"]) {
  const when = u.checkedAt ? new Date(u.checkedAt).toISOString() : "never";
  const result = u.offer
    ? `offer ${u.offer.line}${u.offer.urgent ? " (security)" : ""}`
    : u.outcome;
  return (
    `${u.enabled ? "on" : `off (${u.from})`}, ${u.installType}, channel ${u.channel}, ` +
    `last check ${when}: ${result}${u.reason ? ` (${u.reason})` : ""}`
  );
}

/** The report's line of the "APIs" section: the page's own words, which name no service. */
function apisLine(apis: ApisData) {
  return apis.counts ? apiCountsText(apis.counts) : "not used in a private window";
}

export const AboutVimma = {
  /** Once per process (vimma.js): about:vimma resolves from then on. */
  register() {
    if (registered) return;
    registered = true;
    const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
    if (registrar.isContractIDRegistered(CONTRACT)) return;
    registrar.registerFactory(
      Components.ID(Services.uuid.generateUUID().toString()),
      "about:vimma",
      CONTRACT,
      aboutModule,
    );
  },

  /**
   * Everything the page shows, read now. Never the control token, page URLs or titles. `win`:
   * the browser window the page is in (its workspaces are listed); `tab`: the uuid `:route`
   * passes (routing).
   */
  async collect(
    win: BrowserWindow,
    { tab = null }: { tab?: string | null } = {},
  ): Promise<AboutData> {
    const app = lazy.AppConstants;
    const keymap =
      ConfigHost.keymap ?? compileKeymap({}, { mac: Services.appinfo.OS === "Darwin" });
    const configPath = ConfigHost.path;
    const named = (e: ConfigError) => formatConfigError(e, e.file ?? ConfigHost.errorsPath);
    const hiddenNames = tutorHiddenNames();
    const theme = ThemeHost.status;
    // A normal window's page lists no private window (private-workspace decision 8b).
    const windows = (lazy.BrowserWindowTracker.orderedWindows as BrowserWindow[]).filter(
      (w) => w === win || !lazy.PrivateBrowsingUtils.isWindowPrivate(w),
    );
    return {
      version: {
        vimma: app.MOZ_APP_VERSION_DISPLAY,
        firefox: Services.appinfo.version,
        buildId: Services.appinfo.appBuildID,
        channel: app.MOZ_UPDATE_CHANNEL,
      },
      updates: await VimmaUpdates.describe(),
      patches: await fetchJson(PATCHES_URL),
      modes: windows.map((w, i) => ({
        window: i + 1,
        current: w === win,
        mode: VimmaHost.status(w).mode,
      })),
      keys: KeyLog.entries(),
      config: {
        path: configPath,
        file: ConfigHost.file,
        // An imported file's problem by its own path (docs/specs/config-imports.md B20).
        errors: ConfigHost.errors.map((e) =>
          formatConfigError(e, e.filePath ?? ConfigHost.errorsPath),
        ),
        warnings: ConfigHost.warnings.map((e) =>
          formatConfigError(e, e.filePath ?? ConfigHost.errorsPath),
        ),
        files: ConfigHost.files,
        named: {
          errors: ConfigHost.errors.map(named),
          warnings: ConfigHost.warnings.map(named),
          search: SearchHost.errors.map(named),
        },
      },
      search: {
        ...SearchHost.status,
        errors: SearchHost.errors.map((e) =>
          formatConfigError(e, e.filePath ?? ConfigHost.errorsPath),
        ),
      },
      bindings: bindingTable(keymap)
        // docs/specs/tutor.md behaviour 7: no tutor row while its feature is off.
        .filter((r) => !hiddenNames.includes(r.name))
        .map((r) => ({
          name: r.name,
          group: r.group,
          bindings: r.bindings,
          overridden: r.overridden,
        })),
      theme: {
        ...theme,
        name:
          theme.source === "omarchy" && theme.state !== "missing"
            ? await omarchyThemeName(theme.path)
            : `${theme.builtin} (built in)`,
      },
      workspaces: {
        count: WorkspaceStore.definitions.workspaces.length,
        window: workspacesOf(win),
        ...healthOf(win),
      },
      control: {
        enabled: Services.prefs.getBoolPref(ENABLED_PREF, false),
        port: VimmaControl.port,
        status: ControlHost.status(),
      },
      mcp: mcpOf(),
      routes: routesOf(win, tab),
      apis: await apisOf(win),
      firefoxKeys: VimmaHost.firefoxKeys(win),
      windowManager: PrivateSwap.status,
    };
  },

  /**
   * The workspace lines of the report past its first: a restore pending or never finished, the
   * last rebuild error. The page shows them under the workspace count.
   */
  workspaceNotes(data: AboutData): string[] {
    return workspaceReport(data.workspaces).slice(1);
  },

  /**
   * The report of `win` as it is now, for `:bug` (HostServices, so without `this`).
   */
  async reportNow(win: BrowserWindow): Promise<string> {
    return AboutVimma.report(await AboutVimma.collect(win));
  },

  /**
   * The plain-text report `:bug` copies: everything but the binding table's defaults, with URLs
   * and paths under $HOME redacted.
   */
  report(data: AboutData): string {
    const v = data.version;
    const lines = [
      "about:vimma report",
      `Vimma ${v.vimma} (Firefox ${v.firefox}, build ${v.buildId}, channel ${v.channel})`,
      `Updates: ${updatesLine(data.updates)}`,
      `Upstream patches: ${data.patches ? `${data.patches.patches.length} (${data.patches.hunks} hunks)` : "unknown"}`,
      ...(data.patches?.patches ?? []).map((p) => `  ${p.path} (${p.hunks})`),
      `Modes: ${data.modes.map((m) => `window ${m.window} ${m.mode}`).join(", ")}`,
      `Last keys: ${data.keys.map((k) => `${k.key}→${k.outcome}`).join(" ") || "none"}`,
      `Config: ${data.config.path} (${data.config.file})`,
      ...data.config.named.errors.map((e) => `  error: ${e}`),
      ...data.config.named.warnings.map((e) => `  warning: ${e}`),
      // Names only: a folder outside home can name the user or their employer.
      ...(data.config.files.length
        ? [
            `  files: ${data.config.files
              .map((f) => `${f.path.slice(f.path.lastIndexOf("/") + 1)} (${f.state})`)
              .join(", ")}`,
          ]
        : []),
      `Overrides: ${
        data.bindings
          .filter((b) => b.overridden)
          .map((b) => `${b.name}=${b.bindings.join("|") || "(unbound)"}`)
          .join(", ") || "none"
      }`,
      // Engine names only: a template's host can name the user's employer, and an engine Vimma
      // made from one is named after it.
      `Search: default ${
        data.search.template === null
          ? (data.search.default ?? "-")
          : `a config.toml template (@${data.search.template})`
      }` +
        `${data.search.fromConfig ? " (config.toml)" : ""}, ${data.search.aliases.length} aliases`,
      ...data.config.named.search.map((e) => `  error: ${e}`),
      `Theme: ${data.theme.source}, ${data.theme.state}, ${data.theme.path}` +
        (data.theme.name ? `, ${data.theme.name}` : ""),
      ...(data.theme.lastError ? [`  error: ${data.theme.lastError}`] : []),
      ...data.theme.warnings.map((w) => `  warning: ${w}`),
      ...workspaceReport(data.workspaces),
      // Only counts: a rule's domain can name the user's employer.
      `Routes: ${data.routes.rules.length}` +
        ` (${data.routes.rules.filter((r) => r.skipped).length} skipped)`,
      `Control socket: ${data.control.enabled ? `enabled, port ${data.control.port ?? "-"}` : "off"}`,
      `Agents (MCP): ${data.mcp.enabled ? "on" : "off"} (${data.mcp.from}), workspace ` +
        `${data.mcp.workspace ?? "none"}${data.mcp.adopted ? " (adopted)" : ""}, ${data.mcp.tabs}t`,
      `APIs: ${apisLine(data.apis)}`,
      `Window manager: ${data.windowManager}`,
      `Firefox shortcuts on: ${data.firefoxKeys.on.map((k) => k.chord).join(" ") || "none"}`,
    ];
    const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
    return redactReport(`${lines.join("\n")}\n`, home);
  },
};
