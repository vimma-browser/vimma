/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Workspace routing (spec: docs/specs/workspace-routing.md): `[[routes]]` rules pick the
 * container a link from outside the browser opens in; what the user opens inside Vimma stays in
 * the active workspace (decision 9). One per app. The routing points, each only filling in a
 * container for a tab or window being created (never moving a tab, so nothing here can loop):
 * - `externalUserContextId` and `externalWhere`, from BrowserDOMWindow-sys-mjs.patch: links
 *   from other apps;
 * - `firstTab`, from Tabbrowser-sys-mjs.patch hunk 2 (through WorkspaceStore): the first tab of
 *   a cold start from a link or of a window opened for another app's link, with their apps.
 * `routeLinkIn`, from URILoadingHelper-sys-mjs.patch, routes nothing any more.
 * The programs that opened a link come from vimma-open as `-vimma-from <names>` on the remote
 * command line (a handler registered here) or, at a cold start, as `VIMMA_FROM`: up to eight
 * names, nearest first (docs/specs/app-routes.md).
 * A command line's link that arrives before the profile's routes were ever read (no
 * `vimma.routes.cache` yet, and no read in this process) is held by a second handler and opened
 * as a link from another program once they are (#1898): the first window's first tab is set up
 * before config.toml's first read whenever startup wins that race, which made such a cold start
 * open its link unrouted. They are an untrusted hint: tokens only, ever
 * compared with a rule's `app` and nothing else.
 * Links from other apps and new windows never take the agent workspace's container, not even
 * by a rule (docs/specs/vimma-mcp.md, decision 42): such a rule is passed over, and an agent
 * CLI's rule drops every name of its links (app-routes, decision 5). `[routing]
 * default_workspace` takes the links from other apps that no rule matches (decision 16).
 */

import {
  defaultWorkspaceFor,
  isAppToken,
  matchRoute,
  parseAppList,
  shadowedBy,
} from "../core/routes.mjs";
import { formatRoutesCache, parseRoutesCache } from "../core/routes-file.mjs";
import { WorkspaceStore } from "./WorkspaceStore.sys.mjs";

import type { Route } from "../core/routes.mjs";
import type { WorkspaceDefinition } from "../core/workspacedefs.mjs";

const lazy = {} as Lazy<"PrivateBrowsingUtils" | "URILoadingHelper" | "setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  URILoadingHelper: "resource:///modules/URILoadingHelper.sys.mjs",
});

/** `ucid`, unless it is the agent workspace's container (or 0, no container): then null. */
function notAgent(ucid: number | null | undefined): number | null {
  return !ucid || WorkspaceStore.isAgentContainer(ucid) ? null : ucid;
}

/**
 * `ucid` for a link from another app: notAgent's, and null for a temporary container too
 * (docs/specs/temporary-containers.md, decision 8), since a link from outside was not opened by
 * the throwaway session and lands with the workspace's sign-ins.
 */
function forOutside(ucid: number | null | undefined): number | null {
  return WorkspaceStore.isTemporaryContainer(ucid) ? null : notAgent(ucid);
}

const FLAG = "vimma-from";
const ENV = "VIMMA_FROM";
const CONTRACT = "@vimma.org/routing/from-clh;1";
/** Before "x-default" (nsDefaultCommandLineHandler), which opens the URL. */
const CATEGORY_ENTRY = "k-vimma-from";
const LINK_CONTRACT = "@vimma.org/routing/held-link-clh;1";
/**
 * After "m-browser" (nsBrowserContentHandler), which takes its own flags and their values off
 * the command line, and before "x-default", which opens what is left as links.
 */
const LINK_CATEGORY_ENTRY = "w-vimma-held-link";
/** The flags x-default opens a link from (BrowserContentHandler.sys.mjs, dch_handle). */
const URL_FLAGS = ["url", "url-background"];
/** How long a held link waits for the first read once a window has started, at most. */
const HOLD_LIMIT_MS = 10_000;
/** The rules in force at the last change, so a cold start routes before config.toml is read. */
const CACHE_PREF = "vimma.routes.cache";
/** `[routing] default_workspace` at the last change, for a cold start too. */
const DEFAULT_PREF = "vimma.routes.defaultWorkspace";

const cached = parseRoutesCache(Services.prefs.getStringPref(CACHE_PREF, "[]"));
let routes: Route[] = cached.routes;
/**
 * The file the rules came from and each one's line, for about:vimma, `:route add`'s message and
 * ConfigHost's last good routes.toml rules at a cold start (docs/specs/routes-file.md Behaviours
 * 5 and 13). Before the first read: the cache's file, lines unknown.
 */
let source: { file: string; lines: readonly number[] } = { file: cached.file, lines: [] };
let defaultWorkspace: string | null = Services.prefs.getStringPref(DEFAULT_PREF, "") || null;
/** The programs of the command line being handled, until the current task ends. */
let pendingApps: string[] = [];
/** `VIMMA_FROM`, read and cleared once per process, at init or the first window's first tab. */
let envRead = false;
/**
 * The cold start's programs, until the first window has routed its first tab or finished
 * starting; null when none were given.
 */
let startupApps: string[] | null = null;
/**
 * Until the first window has asked for its first tab or finished starting: that window is the
 * cold start's, whose URL list (an nsIArray) came from the command line.
 */
let coldStart = true;
/** Whether ConfigHost has set the rules in this process (its first read of config.toml). */
let routesRead = false;
/** A command line's link held until the routes are read, with its programs. */
type HeldLink = { url: string; flag: string; apps: string[] };
let held: HeldLink[] = [];
/** Called once the routes are read; then cleared. */
let onRoutesRead: (() => void)[] = [];
/** HOLD_LIMIT_MS passed without a read: links are no longer held in this process. */
let holdExpired = false;

/**
 * A tab an app rule placed: the link's names and host (app-routes, decision 14). The hint,
 * `:route move` and about:vimma match the tab with these names while it stays on that host, so
 * a `domain` rule below the app rule does not call it misplaced. Memory only, never shown with
 * a URL.
 */
type Placed = { names: readonly string[]; host: string };
const placed: WeakMap<MozTabbrowserTab, Placed> = new WeakMap();
/**
 * The open an app rule just routed, until TabOpen adopts the tab openURI creates for it (in the
 * same task) or the task ends.
 */
let pendingPlace: (Placed & { ucid: number }) | null = null;
/**
 * The most recent link from another program, for about:vimma (decision 15): its names and what
 * it matched, never its URL. Memory only.
 */
type LastLink = {
  names: readonly string[];
  rule: number | null;
  workspace: string | null;
  by: "rule" | "default" | "none";
};
let lastLink: LastLink | null = null;

/** The host of `url`, or null (a URL with none, such as about:blank). */
function hostOf(url: string) {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** Holds `place` for the tab the routed open creates, until the current task ends. */
function placeNext(place: Placed & { ucid: number }) {
  pendingPlace = place;
  Services.tm.dispatchToMainThread(() => {
    if (pendingPlace === place) pendingPlace = null;
  });
}

/**
 * Reads `VIMMA_FROM` once and clears it, whether or not anything uses it: it must never reach
 * the processes Vimma starts or a later window.
 */
function readStartupEnv() {
  if (envRead) return;
  envRead = true;
  const raw = Services.env.get(ENV);
  if (!raw) return;
  Services.env.set(ENV, "");
  const names = parseAppList(raw);
  startupApps = names.length ? names : null;
}

/**
 * The startup app is for the first window's first tab only: dropped once a window has started
 * (a private first window, or containers off, never asks for it).
 */
function armStartupDrop() {
  const done = () => {
    startupApps = null;
    coldStart = false;
    Services.obs.removeObserver(done, "browser-delayed-startup-finished");
  };
  Services.obs.addObserver(done, "browser-delayed-startup-finished");
}
let registered = false;

function unroutable(win: Window | null | undefined) {
  return !win || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.toolbar?.visible === false;
}

/** What a command line's `url` loads as (`example.com` → `http://example.com/`), or `url` itself. */
function fixup(url: string) {
  try {
    return (
      Services.uriFixup.getFixupURIInfo(url, Ci.nsIURIFixup.FIXUP_FLAG_NONE).preferredURI?.spec ??
      url
    );
  } catch {
    return url;
  }
}

/** `-vimma-from <names>`: held for the command line being handled, then dropped. */
const handler = {
  handle(cmdLine: nsICommandLine) {
    let raw: string | null;
    try {
      raw = cmdLine.handleFlagWithParam(FLAG, false);
    } catch {
      return; // the flag without a value: x-default reports it
    }
    if (raw === null) return;
    holdApps(parseAppList(raw));
  },
  helpInfo: `  --${FLAG} <names>  The programs that opened the link, nearest first (vimma-open), for [[routes]].\n`,
  QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler"]),
};

/** `names` as the programs of the command line being handled, until the current task ends. */
function holdApps(names: string[]) {
  if (!names.length) return;
  pendingApps = names;
  // x-default opens the URL inside this same task (handURIToExistingBrowser → openURI).
  Services.tm.dispatchToMainThread(() => {
    if (pendingApps === names) pendingApps = [];
  });
}

/** Whether the profile's routes have been read: in this process, or at an earlier start. */
function routesKnown() {
  return routesRead || holdExpired || Services.prefs.prefHasUserValue(CACHE_PREF);
}

/**
 * The links x-default would open from `cmdLine`, by its own rules: each `-url` or
 * `-url-background` value, and each argument that is not a flag, where an unknown flag takes the
 * argument after it. Each with the indexes it takes up.
 */
function commandLineLinks(cmdLine: nsICommandLine) {
  const links: { url: string; flag: string; from: number; to: number }[] = [];
  for (let i = 0; i < cmdLine.length; i++) {
    const arg = cmdLine.getArgument(i);
    const flag = /^--?([a-z-]+)$/i.exec(arg)?.[1]?.toLowerCase();
    if (flag && URL_FLAGS.includes(flag) && i + 1 < cmdLine.length) {
      links.push({ url: cmdLine.getArgument(i + 1), flag, from: i, to: i + 1 });
      i++;
    } else if (arg.startsWith("-")) i++;
    else links.push({ url: arg, flag: "url", from: i, to: i });
  }
  return links;
}

/** An absolute http(s) URL, which a rule can route: anything else is left to x-default. */
function routableLink(text: string) {
  try {
    const uri = Services.io.newURI(text);
    return uri.schemeIs("http") || uri.schemeIs("https") ? uri.spec : null;
  } catch {
    return null;
  }
}

/**
 * Holds a command line's one link while the profile's routes have never been read, so that it
 * is routed by them rather than opened before they arrive (#1898). The first window then opens
 * as for a start with no link. Containers off, a private-only browser, a command line another
 * handler has settled, several links or one a rule cannot match: left to x-default as before.
 */
const linkHandler = {
  handle(cmdLine: nsICommandLine) {
    // Once a link is held, later ones wait behind it, so they open in the order they came.
    if ((routesKnown() && !held.length) || cmdLine.preventDefault) return;
    const initial = cmdLine.state === Ci.nsICommandLine.STATE_INITIAL_LAUNCH;
    // x-default ignores a remote line that says it is an autostart (dch_handle).
    if (!initial && cmdLine.findFlag("os-autostart", true) !== -1) return;
    if (!Services.prefs.getBoolPref("privacy.userContext.enabled", false)) return;
    if (lazy.PrivateBrowsingUtils.permanentPrivateBrowsing) return;
    if (cmdLine.findFlag("screenshot", true) !== -1) return;
    const links = commandLineLinks(cmdLine);
    const [link] = links;
    const url = link && links.length === 1 ? routableLink(link.url) : null;
    if (!link || !url) return;
    cmdLine.removeArguments(link.from, link.to);
    // A remote line left with no link would have x-default open an empty window; the first
    // start's window is wanted.
    if (!initial) cmdLine.preventDefault = true;
    // The cold start's programs are taken now: the first window, which no longer carries the
    // link, would otherwise drop them.
    const apps = (initial ? WorkspaceRouter.takeStartupApps() : null) ?? pendingApps;
    held.push({ url, flag: link.flag, apps: [...apps] });
    if (held.length === 1) {
      whenReadyToOpen()
        .then(openHeld)
        .catch((e) => console.error("vimma: opening the held links failed", e));
    }
  },
  helpInfo: "",
  QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler"]),
};

/** Resolves once a browser window has finished starting. */
function windowStarted(): Promise<void> {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if ((win as BrowserWindow).gBrowserInit?.delayedStartupFinished) return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = () => {
      Services.obs.removeObserver(done, "browser-delayed-startup-finished");
      resolve();
    };
    Services.obs.addObserver(done, "browser-delayed-startup-finished");
  });
}

/**
 * Resolves once the routes are read and a window has started, and the workspaces the read
 * named have their containers (WorkspaceStore applies `[workspaces]` once it is ready); after
 * HOLD_LIMIT_MS with a window up at the latest, so that a read that never comes loses no link.
 */
async function whenReadyToOpen() {
  await windowStarted();
  if (!routesRead) {
    await new Promise<void>((resolve) => {
      onRoutesRead.push(resolve);
      lazy.setTimeout(() => {
        if (!routesRead) holdExpired = true;
        resolve();
      }, HOLD_LIMIT_MS);
    });
  }
  await WorkspaceStore.init().catch(() => {});
  await new Promise<void>((resolve) => Services.tm.dispatchToMainThread(() => resolve()));
}

/** Opens the held links as a remote command line's, with their programs: then routed. */
function openHeld() {
  const links = held;
  held = [];
  const x = Cc["@mozilla.org/browser/final-clh;1"].getService(Ci.nsICommandLineHandler);
  try {
    for (const { url, flag, apps } of links) {
      try {
        const cmdLine = Cu.createCommandLine(
          [`-${flag}`, url],
          null,
          Ci.nsICommandLine.STATE_REMOTE_EXPLICIT,
        );
        // Each link's own programs, none included: never the previous link's.
        pendingApps = apps;
        x.handle(cmdLine);
      } catch (e) {
        console.error("vimma: opening a held link failed", e);
      }
    }
  } finally {
    pendingApps = [];
  }
}

/** A factory for `object`, an XPCOM component of its own. */
const factoryOf = (object: { QueryInterface: (iid: nsIJSIID<unknown>) => unknown }) => ({
  createInstance(iid: nsIJSIID<unknown>) {
    return object.QueryInterface(iid);
  },
  QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
});

/** Registers `object` as a command-line handler under `entry`, once per process. */
function registerHandler(
  contract: string,
  entry: string,
  name: string,
  object: { QueryInterface: (iid: nsIJSIID<unknown>) => unknown },
) {
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  if (registrar.isContractIDRegistered(contract)) return;
  registrar.registerFactory(
    Components.ID(Services.uuid.generateUUID().toString()),
    name,
    contract,
    factoryOf(object),
  );
  Services.catMan.addCategoryEntry("command-line-handler", entry, contract, false, true);
}

export const WorkspaceRouter = {
  /**
   * BrowserGlue's browser-before-ui-startup category (jar.mn), at final-ui-startup: the
   * command-line handlers, before the cold start's command line is run (nsAppRunner.cpp).
   */
  beforeUIStartup() {
    this.init();
  },

  /** Once per process (here and vimma.js): the `-vimma-from` and held-link handlers. */
  init() {
    readStartupEnv();
    if (registered) return;
    registered = true;
    armStartupDrop();
    registerHandler(CONTRACT, CATEGORY_ENTRY, "Vimma -vimma-from", handler);
    registerHandler(LINK_CONTRACT, LINK_CATEGORY_ENTRY, "Vimma held link", linkHandler);
  },

  /** The rules in force (ConfigHost sets them from routes.toml or config.toml). */
  get routes() {
    return routes;
  },

  /** The file the rules in force came from, and each rule's line (0: not known). */
  get routesSource() {
    return source;
  },

  /**
   * @param next  core `routesInForce(...).routes`
   * @param from  where they are written
   */
  setRoutes(
    next: Route[],
    from: { file: string; lines: readonly number[] } = { file: "config.toml", lines: [] },
  ) {
    routes = next;
    source = from;
    routesRead = true;
    try {
      Services.prefs.setStringPref(CACHE_PREF, formatRoutesCache(next, from.file));
    } catch (e) {
      console.warn("vimma: routes not cached", e);
    }
    const waiting = onRoutesRead;
    onRoutesRead = [];
    for (const resolve of waiting) resolve();
  },

  /** `[routing] default_workspace` (ConfigHost sets it from config.toml), or null. */
  setDefaultWorkspace(name: string | null) {
    defaultWorkspace = name;
    try {
      Services.prefs.setStringPref(DEFAULT_PREF, name ?? "");
    } catch (e) {
      console.warn("vimma: the default workspace was not cached", e);
    }
  },

  /** `[routing] default_workspace`, or null. */
  get defaultWorkspace() {
    return defaultWorkspace;
  },

  /** The programs of the command line being handled, nearest first; empty when none. */
  get apps() {
    return pendingApps;
  },

  /**
   * The first rule for `url` opened by `apps` whose workspace exists, with that workspace.
   * `external`: a link from another program, which passes over rules naming the agent
   * workspace (app-routes, decision 5).
   */
  match(
    url: string,
    apps: readonly string[] = [],
    { external = false }: { external?: boolean } = {},
  ): { route: Route; workspace: WorkspaceDefinition } | null {
    if (!routes.length || WorkspaceStore.disabled) return null;
    const defs = WorkspaceStore.definitions.workspaces;
    const route = matchRoute(
      routes,
      { url, apps },
      { workspaces: defs.map((d) => d.name), skip: external ? agentNames() : [] },
    );
    const workspace = route && defs.find((d) => d.name === route.workspace);
    return route && workspace && workspace.userContextId !== null ? { route, workspace } : null;
  },

  /**
   * The container for a link from another program: a rule's (never the agent workspace's),
   * else `[routing] default_workspace`'s, else null.
   */
  externalContainer(url: string, apps: readonly string[]): number | null {
    if (WorkspaceStore.disabled) return null;
    const names = apps.filter((a) => isAppToken(a));
    const match = this.match(url, names, { external: true });
    const hit = notAgent(match?.workspace.userContextId);
    if (match && hit !== null) {
      lastLink = { names, rule: match.route.index, workspace: match.workspace.name, by: "rule" };
      const host = hostOf(url);
      if (match.route.app !== undefined && host) placeNext({ names, host, ucid: hit });
      return hit;
    }
    lastLink = { names, rule: null, workspace: null, by: "none" };
    if (defaultWorkspace === null) return null;
    const defs = WorkspaceStore.definitions.workspaces;
    const name = defaultWorkspaceFor(defaultWorkspace, {
      workspaces: defs.map((d) => d.name),
      skip: agentNames(),
    });
    const ucid = notAgent(defs.find((d) => d.name === name)?.userContextId);
    if (ucid !== null) lastLink = { names, rule: null, workspace: name, by: "default" };
    return ucid;
  },

  /**
   * WindowWorkspaces, on TabOpen: the tab openURI created for the link an app rule just
   * routed takes that link's names (decision 14).
   */
  adoptTab(tab: MozTabbrowserTab) {
    const place = pendingPlace;
    if (!place || tab?.userContextId !== place.ucid) return;
    pendingPlace = null;
    placed.set(tab, { names: place.names, host: place.host });
  },

  /**
   * WindowWorkspaces, on a tab's top-level location change: a tab that left the host its app
   * rule placed it on is matched by the rules alone from then on (its own navigation).
   */
  noteLocation(tab: MozTabbrowserTab, url: string) {
    const rec = placed.get(tab);
    const host = rec && hostOf(url);
    if (rec && host && host !== rec.host) placed.delete(tab);
  },

  /**
   * The rule for `tab`'s page (or `url`, the location it is changing to): with the names of the
   * link an app rule placed it for while it stays on that host, else with none (decision 14).
   * For the hint, `:route move` and about:vimma. Matched as a link from another program, the
   * only open rules route (workspace-routing, decision 9), so a rule naming the agent workspace
   * is passed over: it routes nothing, and `:route move` would otherwise reopen the page, with
   * any token in its URL, in the agent's container (vimma-mcp, decision 42).
   */
  matchTab(tab: MozTabbrowserTab, url: string = tab?.linkedBrowser?.currentURI?.spec ?? "") {
    const rec = placed.get(tab);
    const names = rec && hostOf(url) === rec.host ? rec.names : [];
    return this.match(url, names, { external: true });
  },

  /**
   * `:drop`'s miss (docs/specs/drop.md, decision 18): the container of the workspace a rule names
   * for `url`, matched as a link from another program with no program named, so a rule naming
   * the agent workspace is passed over and an `app` rule does not match. Null when no rule does
   * (the tab opens in the active workspace), and in a window no rule routes into or out of (a
   * private window, a popup). `[routing] default_workspace` does not apply: a command has an
   * active workspace to fall back on.
   */
  dropContainer(url: string, win: Window | null): number | null {
    if (unroutable(win)) return null;
    return notAgent(this.match(fixup(url), [], { external: true })?.workspace.userContextId);
  },

  /** The most recent link from another program: its names and what it matched, or null. */
  get lastLink() {
    return lastLink;
  },

  /**
   * For about:vimma (decision 15), per rule: the earlier rule that wins over it wherever it
   * applies (core `shadowedBy`), and whether it names the agent workspace, which links from
   * other programs pass over.
   */
  ruleMarks(): { shadowedBy: number | null; agent: boolean }[] {
    const agents = agentNames();
    const options = {
      workspaces: WorkspaceStore.definitions.workspaces.map((d) => d.name),
      skip: agents,
    };
    return routes.map((r, i) => ({
      shadowedBy: shadowedBy(routes, i, options)?.index ?? null,
      agent: agents.includes(r.workspace),
    }));
  },

  /** `[routing] default_workspace` for about:vimma: its name and whether it applies. */
  defaultWorkspaceState(): {
    name: string;
    state: "in force" | "no such workspace" | "agent";
  } | null {
    if (defaultWorkspace === null) return null;
    const names = WorkspaceStore.definitions.workspaces.map((d) => d.name);
    if (!names.includes(defaultWorkspace)) {
      return { name: defaultWorkspace, state: "no such workspace" };
    }
    if (agentNames().includes(defaultWorkspace)) return { name: defaultWorkspace, state: "agent" };
    return { name: defaultWorkspace, state: "in force" };
  },

  /**
   * URILoadingHelper.openLinkIn, before it fills in a new window's container: what the user or
   * a page opens inside the browser (the URL bar, `:open`, bookmarks, a link) is never routed
   * (spec workspace-routing, decision 9), so `params.userContextId` is returned unchanged. The
   * patch keeps calling this until its hunk next changes (ADR-003's register line).
   * @returns `params.userContextId`, for openLinkIn's own copy
   */
  routeLinkIn(
    _win: Window | null,
    _url: string,
    _where: string,
    params: OpenLinkInParams,
  ): number | null | undefined {
    return params.userContextId;
  },

  /**
   * BrowserDOMWindow, for a link from another app: the container a rule gives it, else
   * `[routing] default_workspace`'s, else Firefox's guess (`guess`: unless `browser.link.force_default_user_context_id_for_external_opens`),
   * else the window's workspace's; never the agent workspace's (vimma-mcp decision 42), so a
   * login link clicked in a mail app is never readable by an agent. Null where the workspace
   * default is null (a private window, containers off): addTab then does as upstream.
   * @param win  the window it opens in
   * @param guess  whether Firefox's guess from the open tabs is on
   */
  externalUserContextId(uri: nsIURI, win: BrowserWindow | null, guess: boolean): number | null {
    let ucid = null;
    try {
      if ((routes.length || defaultWorkspace !== null) && !unroutable(win)) {
        ucid = this.externalContainer(uri.spec, pendingApps);
      }
    } catch (e) {
      console.error("vimma: routing an external link failed", e);
    }
    try {
      if (ucid === null && guess) ucid = forOutside(lazy.URILoadingHelper.guessUserContextId(uri));
      return ucid ?? WorkspaceStore.nonAgentUserContextId(win);
    } catch (e) {
      // addTab still gets the link (as fromExternal), and its default skips the agent's too.
      console.error("vimma: choosing an external link's container failed", e);
      return null;
    }
  },

  /**
   * BrowserDOMWindow, for a link from another app once `aWhere` is resolved: "the current tab"
   * becomes a new tab when the selected tab is the agent workspace's (vimma-mcp decision 42) or
   * a temporary container's (temporary-containers decision 8).
   * @param where  an nsIBrowserDOMWindow OPEN_* value
   */
  externalWhere(where: number, win: BrowserWindow): number {
    const { OPEN_CURRENTWINDOW, OPEN_NEWTAB } = Ci.nsIBrowserDOMWindow;
    if (where !== OPEN_CURRENTWINDOW) return where;
    try {
      const ucid = win.gBrowser?.selectedTab?.userContextId;
      return ucid && forOutside(ucid) === null ? OPEN_NEWTAB : where;
    } catch (e) {
      console.error("vimma: checking the current tab for a link from another app failed", e);
      return OPEN_NEWTAB;
    }
  },

  /**
   * A new window's first tab (WorkspaceStore.firstTabUserContextId): for a cold start from a link
   * or a window opened for another program's link (`fromExternal`), the container that link
   * takes, as a link from another program does (`externalContainer`, `[routing]
   * default_workspace` included), opened by the cold start's programs (`VIMMA_FROM`, read once
   * and cleared); null for any other window: one opened inside Vimma (`ctrl+n` to a routed home
   * page, a URL opened in a new window) is never routed (spec workspace-routing, decision 9).
   */
  firstTab(win: BrowserWindow | null): number | null {
    try {
      // A cold start's programs; else an external link opened as a window during its command line.
      const apps = this.takeStartupApps() ?? pendingApps;
      const first = coldStart;
      coldStart = false;
      if (!win || (!routes.length && defaultWorkspace === null) || unroutable(win)) return null;
      const url = singleUrl(win.arguments?.[0]);
      // At a cold start BrowserContentHandler passes the command line's URLs as an nsIArray in
      // arguments[0], without `fromExternal` (openBrowserWindow's list branch); its default
      // arguments (the home page) arrive as a string, also for a Smart Window, whose nsIArray
      // is the argument list itself.
      const external =
        fromExternal(win.arguments?.[1]) || (first && win.arguments?.[0] instanceof Ci.nsIArray);
      if (!url || !external) return null;
      WorkspaceStore.ensureLoaded();
      const ucid = this.externalContainer(fixup(url), apps);
      const place = pendingPlace;
      pendingPlace = null;
      // The first tab is made by #setupInitialBrowserAndTab, which fires no TabOpen: it is the
      // window's first tab once this window's setup task has ended (never whichever tab a
      // restore may have selected by then).
      if (place) {
        Services.tm.dispatchToMainThread(() => {
          const tab = win.closed ? null : win.gBrowser?.tabs?.[0];
          if (tab?.userContextId === place.ucid) {
            placed.set(tab, { names: place.names, host: place.host });
          }
        });
      }
      return ucid;
    } catch (e) {
      console.error("vimma: routing a new window failed", e);
      return null;
    }
  },

  /** vimma-open's programs at a cold start (`VIMMA_FROM`), once: null after the first call. */
  takeStartupApps() {
    readStartupEnv();
    const apps = startupApps;
    startupApps = null;
    return apps;
  },

  /**
   * Tests: read and clear `VIMMA_FROM` again, as init does, for the next new window; the rules
   * count as unread in this process until the next setRoutes, as at a cold start.
   */
  resetStartupAppForTesting() {
    envRead = false;
    startupApps = null;
    coldStart = true;
    routesRead = false;
    holdExpired = false;
    readStartupEnv();
    armStartupDrop();
  },
};

/**
 * Whether `window.arguments[1]` marks a window BrowserContentHandler opened for one URL from a
 * command line (`fromExternal`, browser/components/BrowserContentHandler.sys.mjs
 * openBrowserWindow): a cold start's link or another program's link opened as a window.
 */
function fromExternal(arg: unknown) {
  try {
    return arg instanceof Ci.nsIPropertyBag2 && arg.getPropertyAsBool("fromExternal") === true;
  } catch {
    return false;
  }
}

/** The names of the workspaces that count as the agent's, passed over for outside links. */
function agentNames() {
  return WorkspaceStore.definitions.workspaces
    .filter((d) => WorkspaceStore.isAgentContainer(d.userContextId))
    .map((d) => d.name);
}

/**
 * `window.arguments[0]` when it is one URL: a string, an nsISupportsString or an nsIArray of one
 * (browser-init.js `uriToLoadPromise`). A `|`-separated list is several pages: not routed.
 */
function singleUrl(arg: unknown): string | null {
  let url: string | null = null;
  if (typeof arg === "string") url = arg;
  else if (arg instanceof Ci.nsISupportsString) url = arg.data;
  else if (arg instanceof Ci.nsIArray && arg.length === 1) {
    url = arg.queryElementAt(0, Ci.nsISupportsString).data;
  }
  return url && !url.includes("|") ? url : null;
}
