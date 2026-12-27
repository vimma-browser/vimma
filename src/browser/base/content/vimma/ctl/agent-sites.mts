/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The sites a task starts with, on the host side (docs/specs/agent-task-sites.md; security.md
// M95): those the user named in a conversation or gave it a tab of, the services of `apis/`, the
// default search engine and the hosts of config.toml's `[mcp] sites` (agent-browser-parity P24,
// M107), worked out here as registrable domains; the sites of the addresses and of the plans
// (P23, M109) the user answered yes, for as long as the connection lasts (T3); and the guard that stops a
// redirect of a load an agent addressed itself to a site outside them (T6). The sites a grant
// holds are the gate's (T5): this module never imports the gate.

import { hostsInText } from "../core/task-sites.mjs";
import { isLocalName, isPrivateAddress } from "../core/agent-plan.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { SearchHost } from "../search/SearchHost.sys.mjs";
import { McpHost, TASK_SITES_TOPIC } from "../host/mcp-ops.mjs";

import type { ConnId } from "../core/agent.mjs";

/**
 * The registrable domain of `host` (eTLD+1), in its ASCII form, or the host itself when it has
 * none (an address, a single label); "" for what is not a host.
 */
export function siteOfHost(host: string) {
  let ascii;
  try {
    ascii = new URL(`http://${host}/`).hostname;
  } catch {
    return "";
  }
  try {
    return Services.eTLD.getBaseDomainFromHost(ascii);
  } catch {
    return ascii;
  }
}

/**
 * Sites whose page answered an agent's load from an address of the user's own machine or
 * network (security.md M117): a router's own name, a wildcard DNS name or a rebinding has a
 * public suffix, so only the address tells. For the life of the browser, as a name may resolve
 * there again.
 */
const answeredFromHome: Set<string> = new Set();

/**
 * Whether `site` (siteOfHost's) is one of the user's own hosts, which reach their machine or
 * network and trust whoever reaches them (docs/specs/agent-one-question.md behaviour 12,
 * decision 8): `localhost`, a local name, an address, or a name under no known public suffix,
 * the test a plan's sites pass (M109). "" is no site, so it is not one.
 */
export function isOwnSite(site: string) {
  if (!site) return false;
  if (isLocalName(site) || answeredFromHome.has(site)) return true;
  try {
    return !Services.eTLD.getKnownPublicSuffixFromHost(site);
  } catch {
    return true;
  }
}

/** The site of an http or https address, or "" for any other. */
export function siteOfUrl(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? siteOfHost(u.hostname) : "";
  } catch {
    return "";
  }
}

/** The sites the user named in a conversation's messages, or gave it a tab of (T2). */
const userSites: Map<ConnId, Set<string>> = new Map();

/**
 * The named sites `d` in `:mcp sites` ended (docs/specs/agent-browser-parity.md behaviour 14): a
 * conversation reads its earlier messages again at each send, and those must not bring one back;
 * a new message that names it does.
 */
const endedSites: Map<ConnId, Set<string>> = new Map();

const told = () => Services.obs.notifyObservers(null, TASK_SITES_TOPIC);

/**
 * The user sent `text` to conversation `conn`: the hosts it names are the task's sites for as
 * long as the conversation is open (T2).
 * @param options  `restored`: a message sent before, read again, which brings back no site `d`
 *   ended
 */
export function noteUserText(conn: ConnId, text: string, { restored = false } = {}) {
  for (const host of hostsInText(text)) noteUserSite(conn, siteOfHost(host), { restored });
}

/** The user gave conversation `conn` a tab on `site` (T2). */
export function noteUserSite(conn: ConnId, site: string, { restored = false } = {}) {
  if (!site) return;
  const ended = endedSites.get(conn);
  if (ended?.has(site)) {
    if (restored) return;
    ended.delete(site);
  }
  const sites = userSites.get(conn) ?? new Set();
  if (sites.has(site)) return;
  sites.add(site);
  userSites.set(conn, sites);
  told();
}

/**
 * The sites of the addresses the user answered yes on each connection, with or without a grant
 * (T3), for as long as it lasts: the user saw each of them.
 */
const yesSites: Map<ConnId, Set<string>> = new Map();

/** The user answered yes to a question of `conn` that showed an address on `site` (T3). */
export function noteAnsweredSite(conn: ConnId, site: string) {
  if (!site) return;
  const sites = yesSites.get(conn) ?? new Set();
  if (sites.has(site)) return;
  sites.add(site);
  yesSites.set(conn, sites);
  told();
}

/** Whether the user answered yes to an address on `site` for `conn` (T3). */
export function isAnsweredSite(conn: ConnId, site: string) {
  return !!yesSites.get(conn)?.has(site);
}

/**
 * The sites of the plans the user answered yes on each connection (agent-browser-parity P23), for
 * as long as it lasts, as an answered address's (T3): the question showed each of them.
 */
const plannedSites: Map<ConnId, Set<string>> = new Map();

/** The user answered yes to a plan of `conn` that named `sites` (P23). */
export function notePlannedSites(conn: ConnId, sites: readonly string[]) {
  const mine = plannedSites.get(conn) ?? new Set();
  const before = mine.size;
  for (const site of sites) if (site) mine.add(site);
  plannedSites.set(conn, mine);
  if (mine.size !== before) told();
}

/** Whether a plan of `conn` the user answered yes named `site` (P23). */
export function isPlannedSite(conn: ConnId, site: string) {
  return !!plannedSites.get(conn)?.has(site);
}

/**
 * The sites `conn`'s task holds outside its grant, for `:mcp sites`
 * (docs/specs/agent-browser-parity.md behaviour 14), and `d` on one of their rows, handed to the
 * host below, as host/ may not import ctl/ (ADR-026 decision 4).
 */
export const TaskSites = {
  /**
   * Those answered yes (T3), those of a plan answered yes (P23) and those named in a
   * conversation or given a tab of (T2).
   */
  of(conn: ConnId) {
    return {
      answered: [...(yesSites.get(conn) ?? [])],
      planned: [...(plannedSites.get(conn) ?? [])],
      named: [...(userSites.get(conn) ?? [])],
      config: [...configSites()],
    };
  },

  /** Whether `site` is one of `[mcp] sites` in config.toml as last read (P24). */
  inConfig: (site: string) => configSites().has(site),

  /**
   * Whether `site` is every task's (the default search engine's, a service's in force for
   * `conn`): `d` cannot take it away, so the list leaves it out.
   */
  everyTask,

  /**
   * `site` is no longer one of `conn`'s task by an answer or by its name in a conversation, and a
   * name in an earlier message does not bring it back; what the grant holds is the gate's to end.
   * @returns whether it was
   */
  end(conn: ConnId, site: string) {
    const answered = !!yesSites.get(conn)?.delete(site);
    const planned = !!plannedSites.get(conn)?.delete(site);
    const named = !!userSites.get(conn)?.delete(site);
    const ended = endedSites.get(conn) ?? new Set();
    ended.add(site);
    endedSites.set(conn, ended);
    if (answered || planned || named) told();
    return answered || planned || named;
  },
};

McpHost.useTaskSites(TaskSites);

/** The connection or the conversation is gone. */
export function forgetUserSites(conn: ConnId) {
  userSites.delete(conn);
  yesSites.delete(conn);
  plannedSites.delete(conn);
  endedSites.delete(conn);
}

/**
 * The sites of config.toml's `[mcp] sites` as last read (agent-browser-parity P24): each host's
 * registrable domain, so a host stands for its whole site as a host named in a message does (T2),
 * and a page's site is compared with it whole, never by suffix. Read at each check, so a new read
 * of the file applies to the next call; a file with errors leaves `[mcp]` unknown and lists none.
 */
function configSites(): Set<string> {
  const sites: Set<string> = new Set();
  for (const host of McpHost.config?.sites ?? []) {
    const site = siteOfHost(host);
    if (site) sites.add(site);
  }
  return sites;
}

/**
 * Whether `site` is one of the sites every task of `conn` starts with (T2): one the user named in
 * the conversation or gave it a tab of, one of `[mcp] sites` (P24), a site of a service in force
 * for it (a recorded service's site, the host of a service's `base`, its `sites`), or the default
 * search engine's. The gate holds the others (T3). Only the site question reads this: a grant and
 * every checkpoint are asked as before (M107).
 */
export function startsWith(conn: ConnId, site: string) {
  if (!site) return false;
  return !!userSites.get(conn)?.has(site) || configSites().has(site) || everyTask(conn, site);
}

/** Whether `site` is the default search engine's or a service's in force for `conn` (T2). */
function everyTask(conn: ConnId, site: string) {
  if (!site) return false;
  const search = SearchHost.defaultHost;
  if (search && site === siteOfHost(search)) return true;
  return ApiHost.servicesFor(conn).some(
    ({ service }) =>
      service.site === site ||
      siteOfUrl(service.base) === site ||
      service.sites.some((h) => siteOfHost(h) === site),
  );
}

/**
 * A load an agent addressed itself, while it has not yet made its first document (T6): the site
 * it was addressed to, whether another site is the task's, and what to do when one of its
 * redirects is stopped.
 */
interface Addressed {
  site: string;
  taskSite: (site: string) => boolean;
  onStop: (host: string) => void;
  until: number;
  /** The tab's document the load replaces, -1 for a new tab's initial one. */
  doc: number;
  stopped: string;
  wake: (() => void) | null;
}

/** By the browserId of the agent tab the load is in. */
const addressed: Map<number, Addressed> = new Map();
let observer: ((subject: unknown) => void) | null = null;

/** How long a load stays watched at most: as long as an agent's step waits for a page. */
const WATCH_MS = 30_000;

/** The notifications of a response, from the network or the cache, before it is acted on. */
const TOPICS = [
  "http-on-examine-response",
  "http-on-examine-cached-response",
  // A cached redirect the server confirmed with a 304.
  "http-on-examine-merged-response",
];

/**
 * The response to a top-level document request in a watched tab (T6): a redirect to a site
 * other than the one the agent addressed and outside the task's sites cancels the request, which
 * the network does before it follows the redirect (`nsHttpChannel::ProcessResponse` notifies
 * these observers, then `ContinueProcessResponse1` handles a 3xx), so the next request is never
 * sent. A redirect the page's script makes is a new load, not watched.
 */
function onResponse(subject: unknown) {
  let channel;
  try {
    const qi = subject as { QueryInterface(iid: unknown): nsIHttpChannel };
    channel = qi.QueryInterface(Ci.nsIHttpChannel);
  } catch {
    return;
  }
  const info = channel.loadInfo;
  const bc = info?.browsingContext;
  if (!bc || bc.parent || info.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) {
    return;
  }
  const id = bc.browserId;
  const watch = addressed.get(id);
  if (!watch) return;
  const wg = bc.currentWindowGlobal;
  if (Date.now() > watch.until || (wg && !wg.isInitialDocument && watch.doc !== wg.innerWindowId)) {
    forget(id);
    return;
  }
  // M117: a page that answers from the user's own machine or network is one of their hosts,
  // whatever its name says; unless the task already has its site, the load stops before the
  // page is read, and the agent's next open of it asks.
  const from = homeSite(channel);
  if (from) {
    answeredFromHome.add(from);
    if (!watch.taskSite(from)) {
      let host: string;
      try {
        host = String(channel.URI.asciiHost);
      } catch {
        host = from;
      }
      stop(channel, watch, id, host, "address");
      return;
    }
  }
  let status: number;
  let location: string;
  try {
    status = channel.responseStatus;
    location = channel.getResponseHeader("Location");
  } catch {
    return; // no status or no Location: not a redirect
  }
  if (status < 300 || status > 399 || !location) return;
  let host = "";
  try {
    host = new URL(location, channel.URI.spec).hostname;
  } catch {
    // not a host: cancelled below as a site of its own
  }
  const site = siteOfHost(host);
  if (site && (site === watch.site || watch.taskSite(site))) return;
  stop(channel, watch, id, host || "an address without a host", "redirect");
}

/** Cancels the watched load of the tab `id` at `host`, and says why. */
function stop(
  channel: nsIHttpChannel,
  watch: Addressed,
  id: number,
  host: string,
  why: "redirect" | "address",
) {
  channel.cancel(Cr.NS_BINDING_ABORTED);
  watch.stopped = host;
  stoppedWhy.set(id, why);
  watch.wake?.();
  try {
    watch.onStop(watch.stopped);
  } catch (e) {
    console.error("vimma agent sites:", e);
  }
}

/** Why the last watched load of each tab was stopped, by browserId. */
const stoppedWhy: Map<number, "redirect" | "address"> = new Map();

/**
 * The site of a response that came straight from an address of the user's own machine or
 * network (isPrivateAddress), or "": not through a proxy, whose address says nothing of the
 * page's, and not from the cache, which has none. A name of the user's own already asks.
 */
function homeSite(channel: nsIHttpChannel): string {
  try {
    if (channel.QueryInterface(Ci.nsIProxiedChannel).proxyInfo) return "";
  } catch {
    // not a proxied channel: read the address
  }
  let addr: string;
  let host: string;
  try {
    addr = String(channel.QueryInterface(Ci.nsIHttpChannelInternal).remoteAddress ?? "");
    host = String(channel.URI.asciiHost);
  } catch {
    return "";
  }
  if (!addr || !isPrivateAddress(addr)) return "";
  const site = siteOfHost(host);
  return site && !isLocalName(site) ? site : "";
}

function forget(id: number) {
  addressed.get(id)?.wake?.();
  addressed.delete(id);
  if (!addressed.size && observer) {
    for (const topic of TOPICS) Services.obs.removeObserver(observer, topic);
    observer = null;
  }
}

export const RedirectGuard = {
  /**
   * Watch the load an agent just addressed in `browser` to `site` (T6) until its first document
   * replaces the tab's current one, or WATCH_MS.
   */
  watch(
    browser: MozBrowser,
    site: string,
    { taskSite, onStop }: { taskSite: (site: string) => boolean; onStop: (host: string) => void },
  ) {
    const id = browser.browserId;
    if (!id) return;
    const now = Date.now();
    for (const [other, w] of addressed) if (w.until < now) forget(other);
    forget(id);
    stoppedWhy.delete(id);
    if (!observer) {
      observer = onResponse;
      for (const topic of TOPICS) Services.obs.addObserver(observer, topic);
    }
    const wg = browser.browsingContext?.currentWindowGlobal;
    addressed.set(id, {
      site,
      taskSite,
      onStop,
      until: now + WATCH_MS,
      // The document the load replaces: once another is there, the load has arrived.
      doc: wg && !wg.isInitialDocument ? wg.innerWindowId : -1,
      stopped: "",
      wake: null,
    });
  },

  /**
   * Resolves with the host of a redirect the guard stopped in `browser`'s watched load, or ""
   * once the watch ends without one.
   */
  stopped(browser: MozBrowser): Promise<string> {
    const watch = addressed.get(browser.browserId);
    if (!watch) return Promise.resolve("");
    if (watch.stopped) return Promise.resolve(watch.stopped);
    return new Promise((resolve) => {
      const before = watch.wake;
      watch.wake = () => {
        before?.();
        resolve(watch.stopped);
      };
    });
  },

  /** Whether the last load the guard stopped in `browser` answered from the user's network. */
  stoppedAtHome(browser: MozBrowser): boolean {
    return stoppedWhy.get(browser.browserId) === "address";
  },

  /** The tab's watch ends (its step is over). */
  end(browser: MozBrowser) {
    forget(browser.browserId);
  },
};
