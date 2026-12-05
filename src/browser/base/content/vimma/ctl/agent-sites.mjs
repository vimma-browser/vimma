/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The sites a task starts with, on the host side (docs/specs/agent-task-sites.md; security.md
// M95): those the user named in a conversation or gave it a tab of, the services of `apis/` and
// the default search engine, worked out here as registrable domains; and the guard that stops a
// redirect of a load an agent addressed itself to a site outside them (T6). The sites a grant
// adds (the site of each address the user answers yes for) are the gate's (`AgentGate.addTaskSites`), which `agent-commands.mjs` asks: this module never
// imports the gate.

import { hostsInText } from "../core/task-sites.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { SearchHost } from "../search/SearchHost.sys.mjs";

/** @import { ConnId } from "../core/agent.mjs" */

/**
 * The registrable domain of `host` (eTLD+1), in its ASCII form, or the host itself when it has
 * none (an address, a single label); "" for what is not a host.
 * @param {string} host
 */
export function siteOfHost(host) {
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
 * The site of an http or https address, or "" for any other.
 * @param {string} url
 */
export function siteOfUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? siteOfHost(u.hostname) : "";
  } catch {
    return "";
  }
}

/** The sites the user named in a conversation's messages, or gave it a tab of (T2). */
/** @type {Map<ConnId, Set<string>>} */
const userSites = new Map();

/**
 * The user sent `text` to conversation `conn`: the hosts it names are the task's sites for as
 * long as the conversation is open (T2).
 * @param {ConnId} conn @param {string} text
 */
export function noteUserText(conn, text) {
  for (const host of hostsInText(text)) noteUserSite(conn, siteOfHost(host));
}

/**
 * The user gave conversation `conn` a tab on `site` (T2).
 * @param {ConnId} conn @param {string} site
 */
export function noteUserSite(conn, site) {
  if (!site) return;
  const sites = userSites.get(conn) ?? new Set();
  sites.add(site);
  userSites.set(conn, sites);
}

/** The conversation is gone. @param {ConnId} conn */
export function forgetUserSites(conn) {
  userSites.delete(conn);
}

/**
 * Whether `site` is one of the sites every task of `conn` starts with (T2): one the user named in
 * the conversation or gave it a tab of, a site of a service in force for it (a recorded service's
 * site, the host of a service's `base`, its `sites`), or the default search engine's. The gate
 * holds the others (T3).
 * @param {ConnId} conn @param {string} site
 */
export function startsWith(conn, site) {
  if (!site) return false;
  if (userSites.get(conn)?.has(site)) return true;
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
 * @typedef {{ site: string, taskSite: (site: string) => boolean, onStop: (host: string) => void,
 *   until: number, doc: number, stopped: string, wake: (() => void) | null }} Addressed  `doc`:
 *   the tab's document the load replaces, -1 for a new tab's initial one
 */

/** By the browserId of the agent tab the load is in. @type {Map<number, Addressed>} */
const addressed = new Map();
/** @type {((subject: unknown) => void) | null} */
let observer = null;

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
 * @param {unknown} subject
 */
function onResponse(subject) {
  let channel;
  try {
    const qi = /** @type {{ QueryInterface(iid: unknown): nsIHttpChannel }} */ (subject);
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
  /** @type {number} */
  let status;
  /** @type {string} */
  let location;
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
  channel.cancel(Cr.NS_BINDING_ABORTED);
  watch.stopped = host || "an address without a host";
  watch.wake?.();
  try {
    watch.onStop(watch.stopped);
  } catch (e) {
    console.error("vimma agent sites:", e);
  }
}

/** @param {number} id */
function forget(id) {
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
   * @param {MozBrowser} browser @param {string} site
   * @param {{ taskSite: (site: string) => boolean, onStop: (host: string) => void }} how
   */
  watch(browser, site, { taskSite, onStop }) {
    const id = browser.browserId;
    if (!id) return;
    const now = Date.now();
    for (const [other, w] of addressed) if (w.until < now) forget(other);
    forget(id);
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
   * @param {MozBrowser} browser
   * @returns {Promise<string>}
   */
  stopped(browser) {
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

  /** The tab's watch ends (its step is over). @param {MozBrowser} browser */
  end(browser) {
    forget(browser.browserId);
  },
};
