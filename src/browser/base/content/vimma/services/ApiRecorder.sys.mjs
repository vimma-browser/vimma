/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The recorder of recorded site APIs (docs/specs/recorded-apis.md), behind
// vimma.feature.api_record. `:api record <name>` (host/api-ops.mjs) checks the refusals of
// behaviour 1, asks the question of behaviour 2, then starts a recording of the current tab's
// site: a DevTools NetworkObserver that keeps only the script-made requests of the agent
// workspace's own container whose top-level page and address are on the site (behaviour 7), and
// hands each one, with its reply, to RecordingShapes (core recorded-shape.mjs), which keeps
// shapes and drops the values. The raw traffic lives in this process's memory between a
// request's start and its reply's end, and never reaches a file, the console or a model
// (behaviour 13). A recording stops on the command, with its tab, with the agent workspace, at
// quit, with MCP or the feature turned off, and at its caps of time and requests (behaviours 4,
// 33 and 35). A stopped recording's shapes stay in memory as its seen list until Vimma quits,
// `:api remove <name>` or a new recording of the name (behaviour 14).
//
// What it needs of higher folders (MCP's state, the agent workspace, the config, a page's
// payment card fields, the notice) vimma.js hands to `init`, since services/ imports core/ only
// (ADR-026, decision 4).

import { isLocalHost, isServiceName, serviceFileName } from "../core/apis-file.mjs";
import { isOwnHost, readDescription, siteProblem } from "../core/recorded-description.mjs";
import { RecordingShapes } from "../core/recorded-shape.mjs";
import { recordStopText } from "../core/api-services.mjs";

/** @import { RecordedDescription } from "../core/recorded-description.mjs" */
/** @import { Observation } from "../core/recorded-shape.mjs" */

const lazy =
  /** @type {Lazy<"PrivateBrowsingUtils" | "NetworkObserver" | "ApiHost" | "setTimeout" | "clearTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  NetworkObserver: "resource://devtools/shared/network-observer/NetworkObserver.sys.mjs",
  // Lazy: ApiHost reads the seen lists, so neither module may need the other to load first.
  ApiHost: "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
});

/** Off until the feature is finished (CONTRIBUTING.md, "Unfinished features"). */
export const API_RECORD_PREF = "vimma.feature.api_record";

/**
 * Why a recording stopped (behaviour 4).
 * @typedef {"command" | "tab-closed" | "workspace-closed" | "quit" | "mcp-off" | "feature-off"
 *   | "time" | "requests"} StopReason
 */
/**
 * A stopped recording's seen list (behaviour 14): shapes only, frozen.
 * @typedef {{ name: string, site: string, description: RecordedDescription, stoppedAt: number,
 *   reason: StopReason }} SeenRecording
 */
/**
 * What the recorder needs of higher folders, handed to `init` by vimma.js: whether MCP is on and
 * the topic told of its changes; the agent workspace (its own container, not its
 * conversations') and the topic told of a workspace change; the config's caps; whether a tab's
 * page shows a payment card field in any frame (M33); and the notice of a stop.
 * @typedef {object} RecorderDeps
 * @property {{ readonly state: { enabled: boolean } }} mcp
 * @property {string} [mcpTopic]  told of `:mcp off`'s hold and of `[mcp] enabled`
 * @property {string} [mcpPref]  `:mcp on|off`'s pref, whose change the topic does not tell
 * @property {{ readonly agent: { userContextId: number | null } | null }} [workspaces]
 * @property {string} [workspacesTopic]
 * @property {{ readonly config: { mcp?: { recordMaxMinutes?: number,
 *   recordMaxRequests?: number } } | null }} [configHost]
 * @property {{ agentCards(browser: MozBrowser, ms: number, options?: { lateMs?: number }):
 *   Promise<boolean> }} [actors]
 * @property {RecorderHost} [host]
 * @property {(name: string, host: RecorderHost) => void} [stopped]  told, with `host`, of every
 *   stop but the command's and quit's that left a seen list, so that a new recording of a kept
 *   service asks its diff (behaviour 30); a module's function, never one of a window's scope
 */
/**
 * The window host's notice, question and whether a window's keys are free for one.
 * @typedef {{ say(win: BrowserWindow, text: string, options?: { ms?: number }): boolean,
 *   choose(win: BrowserWindow, question: string, choices: Record<string, () => void>,
 *     options?: { settleMs?: number, exact?: boolean }): boolean,
 *   promptBusy(win: BrowserWindow): boolean,
 *   onStateChange(win: BrowserWindow, fn: () => void): () => void }} RecorderHost
 */
/**
 * A running recording. `pending` holds the requests whose replies have not ended: their raw
 * values, dropped with the recording.
 * @typedef {object} Recording
 * @property {string} name
 * @property {string} site
 * @property {number} userContextId  the agent workspace's own container
 * @property {MozTabbrowserTab} tab  the tab it started on
 * @property {RecordingShapes} shapes
 * @property {InstanceType<typeof lazy.NetworkObserver>} observer
 * @property {Set<PendingRequest>} pending
 * @property {WeakMap<nsIChannel, { browser: MozBrowser, pageHost: string } | null>} decided
 *   whether each channel seen is observed, as first decided
 * @property {WeakMap<MozBrowser, { check: Promise<boolean>, at: number }>} cards  a tab's
 *   latest card-field check in flight, and when it started
 * @property {number} startedAt
 * @property {number} endsAt
 * @property {number} minutes  the caps it started with (behaviour 35)
 * @property {number} maxRequests
 * @property {(() => void)[]} undo  removes its listeners
 */

/** Behaviour 33's defaults, used when no config was read. */
const DEFAULT_MINUTES = 30;
const DEFAULT_REQUESTS = 1000;
/**
 * The longest request or reply body kept for shaping; a longer one is shaped without it. A JSON
 * API's replies are far smaller, and the cap bounds what a page can make the parent hold.
 */
const MAX_BODY_CHARS = 512 * 1024;
/** A stop the user did not ask for stays long enough to be read. */
const STOP_NOTICE_MS = 8000;
/**
 * How long a page's frames have to say whether they show a payment card field; a frame still to
 * answer then gets as long again (behaviour 8), so that one slow to answer on a busy machine
 * does not leave a basket page's requests out, while one that never answers still does.
 */
const CARDS_MS = 3000;
/**
 * The most requests observed at once: past it a new request is not observed, so that a page
 * cannot make the parent hold bodies, or ask its frames for card fields, without bound.
 */
const MAX_PENDING = 64;

/** @type {RecorderDeps | null} */
let deps = null;
/** @type {Map<string, SeenRecording>} by name */
const seenLists = new Map();
/** @type {Set<(name: string) => void>} */
const listeners = new Set();
/** @type {Recording | null} */
let recording = null;

const featureOn = () => Services.prefs.getBoolPref(API_RECORD_PREF, false);

/** @param {string} name */
function changed(name) {
  for (const listener of listeners) {
    try {
      listener(name);
    } catch (e) {
      console.error("vimma: recorder listener", e);
    }
  }
}

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** Today as "YYYY-MM-DD", in local time, as a kept service's age is counted. */
function today() {
  const d = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The agent workspace's own container, or 0 when there is none. */
function agentContainer() {
  return deps?.workspaces?.agent?.userContextId ?? 0;
}

/** Every tab of every browser window. @returns {MozTabbrowserTab[]} */
function allTabs() {
  /** @type {MozTabbrowserTab[]} */
  const tabs = [];
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const gBrowser = /** @type {BrowserWindow} */ (win).gBrowser;
    if (gBrowser) tabs.push(...gBrowser.tabs);
  }
  return tabs;
}

/**
 * Why `name` cannot record `site`, or null: a service file of that name that is not a recording
 * of the same site, a broken file of that name, or a try of `:api add` (behaviour 1).
 * @param {string} name @param {string} site
 */
function nameTaken(name, site) {
  const host = lazy.ApiHost;
  if (host.hasTry(name)) return `${name} is an API you are trying: :api drop ${name} first`;
  const fileName = serviceFileName(name);
  const row = host.rows.find((r) => r.fileName === fileName);
  if (!row) return null;
  const service = row.service;
  if (service && service.source === "recorded" && service.site === site) return null;
  return (
    `the name ${name} is taken by apis/${fileName}` +
    (service?.source === "recorded" ? `, a recording of ${service.site}` : "") +
    ": choose another name"
  );
}

/**
 * The tab and the host of the top-level page that made the request on `channel`, when the
 * request is one behaviour 7 observes: a page's `fetch` or `XMLHttpRequest`, in the recording's
 * container outside private browsing, made by a page (never Vimma's own channels, whose loading
 * principal is the system's, and never a service worker's own request, which has no tab), from a
 * tab whose top-level page is https on the site, to https on one of the site's own hosts. The
 * document that made it must be https on the site too, so that a frame of another site in the
 * site's page (an advertiser's, say) or an add-on's script is not taken for the site. A request
 * whose upload is over MAX_BODY_CHARS is not observed: the observer would read it whole on the
 * main thread before it could be cut. Decided once a channel, at its first notification, so
 * that every later one agrees; and turned away while MAX_PENDING requests are open.
 * @param {Recording} r @param {nsIChannel} channel
 * @returns {{ browser: MozBrowser, pageHost: string } | null}
 */
function observedBy(r, channel) {
  if (r.decided.has(channel)) return r.decided.get(channel) ?? null;
  let by = null;
  try {
    by = r.pending.size < MAX_PENDING ? decide(r, channel) : null;
  } catch {
    // A channel being torn down: nothing to observe.
  }
  r.decided.set(channel, by);
  return by;
}

/**
 * A content principal on https on the site: a page of the site, not of a frame of another site,
 * an add-on or the system.
 * @param {string} site @param {nsIPrincipal | null | undefined} principal
 */
function ofSite(site, principal) {
  if (!principal?.isContentPrincipal || !principal.schemeIs("https")) return false;
  try {
    return isOwnHost(site, principal.asciiHost.toLowerCase());
  } catch {
    return false;
  }
}

/** @param {Recording} r @param {nsIChannel} channel */
function decide(r, channel) {
  const li = channel.loadInfo;
  if (!li) return null;
  const attrs = li.originAttributes;
  if (attrs.userContextId !== r.userContextId || attrs.privateBrowsingId !== 0) return null;
  const type = li.externalContentPolicyType;
  if (type !== Ci.nsIContentPolicy.TYPE_FETCH && type !== Ci.nsIContentPolicy.TYPE_XMLHTTPREQUEST) {
    return null;
  }
  if (!ofSite(r.site, li.loadingPrincipal) || !ofSite(r.site, li.triggeringPrincipal)) {
    return null;
  }
  const uri = channel.URI;
  if (uri?.scheme !== "https" || !isOwnHost(r.site, uri.asciiHost.toLowerCase())) return null;
  const upload = channel.QueryInterface(Ci.nsIUploadChannel).uploadStream;
  if (upload && upload.available() > MAX_BODY_CHARS) return null;
  const top = li.browsingContext?.top;
  const page = top?.currentWindowGlobal?.documentURI;
  if (!top || !page || page.scheme !== "https") return null;
  const pageHost = page.asciiHost.toLowerCase();
  if (!isOwnHost(r.site, pageHost)) return null;
  const browser = /** @type {MozBrowser | null} */ (top.embedderElement);
  const win = /** @type {BrowserWindow | null} */ (top.topChromeWindow);
  const tab = browser && win?.gBrowser?.getTabForBrowser(browser);
  if (!browser || !tab || tab.userContextId !== r.userContextId) return null;
  return { browser, pageHost };
}

/**
 * One observed request while its reply comes in: the NetworkObserver's "owner", which it hands
 * the bodies. Its values go to RecordingShapes when the reply ends, and are dropped then.
 */
class PendingRequest {
  /** @type {string | null} */ requestBody = null;
  /** @type {string | null} */ replyBody = null;

  /**
   * @param {Recording} r @param {nsIHttpChannel} channel @param {string} pageHost
   * @param {Promise<boolean>} payment  whether the page showed a card field at the request
   */
  constructor(r, channel, pageHost, payment) {
    this.recording = r;
    this.channel = channel;
    this.pageHost = pageHost;
    this.payment = payment;
  }

  /** Whether the recording it belongs to still runs: after the stop nothing more is kept. */
  get live() {
    return recording === this.recording && this.recording.pending.has(this);
  }

  /** @param {{ text?: string, size?: number }} data */
  addRequestPostData({ text, size }) {
    if (!this.live) return;
    this.requestBody =
      typeof text === "string" && (size ?? text.length) <= MAX_BODY_CHARS ? text : null;
  }

  /** @param {{ text?: string, encoding?: string }} response */
  addResponseContent(response) {
    if (!this.live) return;
    // A body the observer could not read as text comes base64-encoded: not JSON.
    this.replyBody =
      typeof response?.text === "string" && response.encoding !== "base64" ? response.text : null;
  }

  /** @param {{ truncated?: boolean, blockedReason?: unknown }} details */
  addResponseContentComplete(details) {
    if (!this.live) return;
    // blockedReason is 0 for a request nothing blocked (NetworkUtils.getBlockedReason).
    finish(this, !!details?.truncated || !!details?.blockedReason).catch((e) =>
      // The error's name only: a message could quote what the page sent.
      console.error("vimma: a recorded request could not be shaped", e?.name),
    );
  }

  addCacheDetails() {}
  addEventTimings() {}
  addRawHeaders() {}
  addResponseCache() {}
  addResponseStart() {}
  addSecurityInfo() {}
  addServerTimings() {}
  addServiceWorkerTimings() {}
}

/**
 * The reply of `p` ended: its observation goes to the shapes, unless the recording stopped
 * meanwhile, and the caps are checked.
 * @param {PendingRequest} p @param {boolean} cut  the reply was truncated or blocked
 */
async function finish(p, cut) {
  const r = p.recording;
  // The bodies leave the request now, whatever happens next, and die with this call.
  const { requestBody, replyBody } = p;
  p.requestBody = null;
  p.replyBody = null;
  if (recording !== r || !r.pending.has(p)) return;
  // Still pending while its card check runs, so that MAX_PENDING bounds the bodies held here.
  const paymentSignal = await p.payment;
  if (!r.pending.delete(p) || recording !== r) return;
  const channel = p.channel;
  /** @type {[string, string][]} */
  const requestHeaders = [];
  let status;
  let replyContentType;
  let requestContentType = "";
  try {
    channel.visitRequestHeaders({
      visitHeader: (name, value) => {
        requestHeaders.push([name, value]);
      },
    });
    status = channel.responseStatus;
    replyContentType = channel.contentType ?? "";
  } catch {
    return; // no reply: a failed or cancelled request
  }
  try {
    requestContentType = channel.getRequestHeader("Content-Type");
  } catch {
    // none
  }
  /** @type {Observation} */
  const observation = {
    method: channel.requestMethod,
    url: channel.URI.spec,
    pageHost: p.pageHost,
    requestHeaders,
    requestContentType,
    requestBody,
    status,
    replyContentType,
    // A redirect hands the reply of its target, maybe on another host, to the first request.
    replyBody: cut || (status >= 300 && status < 400) ? null : replyBody,
    paymentSignal,
  };
  const before = r.shapes.operations;
  const outcome = r.shapes.observe(observation);
  if (outcome === "ignored") return;
  if (r.shapes.observed >= r.maxRequests) {
    ApiRecorder.stop("requests");
    return;
  }
  if (r.shapes.operations !== before) changed(r.name);
}

/**
 * Whether `browser`'s page shows a payment card field in any frame now (M33): one check in
 * flight for a tab at a time, which the requests made in its first CARDS_MS share; a later
 * request starts its own, since a slow frame may hold a check open twice as long and the
 * answers of the others would then be old. A check that fails, or no way to check, counts as a
 * card field, so that a doubt leaves the request out.
 * @param {Recording} r @param {MozBrowser} browser
 * @returns {Promise<boolean>}
 */
function cardsOf(r, browser) {
  const running = r.cards.get(browser);
  // Monotonic, so that a change of the clock neither stretches nor ends a check's sharing.
  const now = ChromeUtils.now();
  if (running && now - running.at < CARDS_MS) return running.check;
  const check = (
    deps?.actors?.agentCards(browser, CARDS_MS, { lateMs: CARDS_MS }) ?? Promise.resolve(true)
  )
    .catch(() => true)
    .finally(() => {
      if (r.cards.get(browser)?.check === check) r.cards.delete(browser);
    });
  r.cards.set(browser, { check, at: now });
  return check;
}

/**
 * The caps a recording starts with (behaviours 33 to 35): the config's, else the defaults.
 */
function caps() {
  const mcp = deps?.configHost?.config?.mcp;
  return {
    minutes: mcp?.recordMaxMinutes ?? DEFAULT_MINUTES,
    maxRequests: mcp?.recordMaxRequests ?? DEFAULT_REQUESTS,
  };
}

/** A minute, or less in automation (`ApiRecorder.limits.minuteMs`), so a test can reach it. */
function minuteMs() {
  return (Cu.isInAutomation && ApiRecorder.limits.minuteMs) || 60_000;
}

/**
 * The listeners that stop `r` (behaviour 4): its tab closing, the agent workspace closed or
 * removed, quit, MCP or the feature turned off, and its time cap; their removals go to `r.undo`.
 * @param {Recording} r
 */
function watch(r) {
  // Into the recording's own list as each is added, so that a throw leaves them removable.
  const undo = r.undo;
  /** @param {string} topic @param {() => void} fn */
  const observe = (topic, fn) => {
    const observer = () => fn();
    Services.obs.addObserver(observer, topic);
    undo.push(() => Services.obs.removeObserver(observer, topic));
  };

  // The tab: a tab moved to another window closes in the old one and is adopted by a new one.
  /** @param {Event} e */
  const onTabClose = (e) => {
    const adopted = /** @type {CustomEvent} */ (e).detail?.adoptedBy;
    if (adopted) {
      r.tab.removeEventListener("TabClose", onTabClose);
      r.tab = adopted;
      r.tab.addEventListener("TabClose", onTabClose);
      return;
    }
    // Decided a microtask later, once every tab a close of the agent workspace takes is gone.
    Promise.resolve().then(() => {
      if (recording !== r) return;
      const all = closedInTask > 1 && closedInTask >= openAtFirstClose;
      ApiRecorder.stop(all ? "workspace-closed" : "tab-closed");
    });
  };
  // Closing the agent workspace closes all its tabs one after another in one task
  // (ContextualIdentityService.closeContainerTabs), in any order, and a window left showing it
  // empty opens a new one: the tabs of the container that close in one task are counted until
  // the next task, against those open as the first of them closed.
  let closedInTask = 0;
  let openAtFirstClose = 0;
  /** @param {Event} e */
  const onAnyTabClose = (e) => {
    const closing = /** @type {MozTabbrowserTab} */ (e.target);
    if (closing.userContextId !== r.userContextId) return;
    if (closedInTask++ === 0) {
      openAtFirstClose = allTabs().filter(
        (t) => t.userContextId === r.userContextId && (t === closing || !t.closing),
      ).length;
      lazy.setTimeout(() => (closedInTask = 0), 0);
    }
  };
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    win.addEventListener("TabClose", onAnyTabClose);
    undo.push(() => win.removeEventListener("TabClose", onAnyTabClose));
  }
  r.tab.addEventListener("TabClose", onTabClose);
  undo.push(() => r.tab.removeEventListener("TabClose", onTabClose));

  // Removed, or another workspace made the agent's: the container recorded is no longer its.
  if (deps?.workspacesTopic) {
    observe(deps.workspacesTopic, () => {
      if (agentContainer() !== r.userContextId) ApiRecorder.stop("workspace-closed");
    });
  }
  const mcpOff = () => {
    if (deps?.mcp.state.enabled !== true) ApiRecorder.stop("mcp-off");
  };
  if (deps?.mcpTopic) observe(deps.mcpTopic, mcpOff);
  if (deps?.mcpPref) {
    const pref = deps.mcpPref;
    Services.prefs.addObserver(pref, mcpOff);
    undo.push(() => Services.prefs.removeObserver(pref, mcpOff));
  }
  observe("quit-application-granted", () => ApiRecorder.stop("quit"));
  const pref = () => {
    if (!featureOn()) ApiRecorder.stop("feature-off");
  };
  Services.prefs.addObserver(API_RECORD_PREF, pref);
  undo.push(() => Services.prefs.removeObserver(API_RECORD_PREF, pref));

  const timer = lazy.setTimeout(() => ApiRecorder.stop("time"), r.endsAt - r.startedAt);
  undo.push(() => lazy.clearTimeout(timer));
}

export const ApiRecorder = {
  /**
   * Tests only (honoured in automation): `minuteMs` is how long a minute of
   * `record_max_minutes` lasts, so that a test reaches the time cap.
   * @type {{ minuteMs: number | null }}
   */
  limits: { minuteMs: null },

  /**
   * Once per process (vimma.js); later calls change nothing.
   * @param {RecorderDeps} d
   */
  init(d) {
    deps ??= d;
  },

  /** The feature's pref is on and MCP is on: only then may a recording start. */
  get enabled() {
    return featureOn() && deps?.mcp.state.enabled === true;
  },

  /**
   * Behaviour 1's refusals, before the notice of behaviour 2, and behaviour 32's: the feature
   * off, a private window, MCP off, a recording already running, a tab outside the agent
   * workspace, a page that is not https or is on a local or unnamed host, and a name taken.
   * @param {BrowserWindow} win @param {string} name
   * @returns {{ site: string } | { error: string }}
   */
  check(win, name) {
    if (!featureOn()) return { error: `recorded APIs are off (${API_RECORD_PREF})` };
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      return { error: "a private window has no agent workspace to record" };
    }
    if (deps?.mcp.state.enabled !== true) return { error: "MCP is off: :mcp on, then record" };
    if (!isServiceName(name)) return { error: `a service cannot have the name ${name}` };
    if (recording) {
      return {
        error: `${recording.name} is recording ${recording.site}: :api record stop first`,
      };
    }
    const tab = win.gBrowser?.selectedTab;
    const container = agentContainer();
    if (!tab || container === 0 || tab.userContextId !== container) {
      return { error: "the current tab is not in the agent workspace: record in a tab of it" };
    }
    const uri = tab.linkedBrowser?.currentURI;
    if (uri?.scheme !== "https") return { error: "the page is not https: only https is recorded" };
    const host = uri.asciiHost.toLowerCase();
    /** @type {string | null} */
    let site = null;
    if (!isLocalHost(host)) {
      try {
        site = Services.eTLD.getBaseDomainFromHost(host);
      } catch {
        // An IP address, or a name that is a public suffix: no site to name.
      }
    }
    if (site === null || siteProblem(site) !== null) {
      return { error: `${host} is a local address or no site's name: nothing to record` };
    }
    const taken = nameTaken(name, site);
    if (taken) return { error: taken };
    return { site };
  },

  /**
   * After the user's `y`: checks again and starts observing the current tab's site.
   * @param {BrowserWindow} win @param {string} name
   * @returns {{ ok: true, site: string } | { error: string }}
   */
  start(win, name) {
    const checked = this.check(win, name);
    if ("error" in checked) return checked;
    const { site } = checked;
    const tab = /** @type {MozTabbrowserTab} */ (win.gBrowser.selectedTab);
    const { minutes, maxRequests } = caps();
    const startedAt = Date.now();
    /** @type {Recording} */
    const r = /** @type {Recording} */ (
      /** @type {unknown} */ ({
        name,
        site,
        userContextId: agentContainer(),
        tab,
        shapes: new RecordingShapes({ site }),
        pending: new Set(),
        decided: new WeakMap(),
        cards: new WeakMap(),
        startedAt,
        endsAt: startedAt + minutes * minuteMs(),
        minutes,
        maxRequests,
        undo: [],
      })
    );
    r.observer = new lazy.NetworkObserver({
      collectSecurityInfo: false,
      bodyLimit: MAX_BODY_CHARS,
      /** @param {nsIChannel} channel */
      ignoreChannelFunction: (channel) => recording !== r || !observedBy(r, channel),
      /** @param {unknown} event @param {nsIChannel} channel */
      onNetworkEvent: (event, channel) => {
        // A blocked request gets no reply listener, so it would never end: not observed.
        const blocked = /** @type {{ blockedReason?: unknown } | null} */ (event)?.blockedReason;
        const by = recording === r && blocked === undefined ? observedBy(r, channel) : null;
        // The observer asks for an owner for each channel it did not ignore; one it hands back
        // for a channel no longer observed records nothing.
        const p = new PendingRequest(
          r,
          channel.QueryInterface(Ci.nsIHttpChannel),
          by?.pageHost ?? "",
          by ? cardsOf(r, by.browser) : Promise.resolve(true),
        );
        if (by) r.pending.add(p);
        return p;
      },
    });
    try {
      watch(r);
    } catch (e) {
      // Not started: the observer goes with whatever listeners were added.
      console.error("vimma: a recording could not watch its stops", /** @type {Error} */ (e)?.name);
      for (const undo of r.undo) {
        try {
          undo();
        } catch {
          // a window already gone
        }
      }
      r.observer.destroy();
      return { error: "the recording could not start" };
    }
    // Only now does the observer keep anything: every stop is in place.
    recording = r;
    changed(name);
    return { ok: true, site };
  },

  /**
   * Stops the recording and keeps its shapes as a seen list; idempotent. Any reason but
   * "command" (and "quit", with no window left to read it) shows a notice that names it.
   * @param {StopReason} [reason]
   */
  stop(reason = "command") {
    const r = recording;
    if (!r) return;
    recording = null;
    for (const undo of r.undo) {
      try {
        undo();
      } catch {
        // a window already gone
      }
    }
    try {
      r.observer.destroy();
    } catch (e) {
      console.error("vimma: a recording's observer did not stop", /** @type {Error} */ (e)?.name);
    }
    for (const p of r.pending) {
      p.requestBody = null;
      p.replyBody = null;
    }
    r.pending.clear();
    /** @type {RecordedDescription | null} */
    let description = null;
    try {
      description = r.shapes.description(today());
    } catch (e) {
      console.error(
        "vimma: a recording's shapes did not make a description",
        /** @type {Error} */ (e)?.name,
      );
    } finally {
      r.shapes.clear();
    }
    const read = description
      ? readDescription(JSON.stringify(description))
      : { error: "no description" };
    if ("error" in read) {
      // Not the error's text: it may quote a name the site sent.
      console.error("vimma: a recording's shapes did not make a description");
    } else {
      seenLists.set(
        r.name,
        deepFreeze({
          name: r.name,
          site: r.site,
          description: read.description,
          stoppedAt: Date.now(),
          reason,
        }),
      );
    }
    const win = /** @type {BrowserWindow | null} */ (
      Services.wm.getMostRecentWindow("navigator:browser")
    );
    if (reason !== "command" && reason !== "quit" && win) {
      deps?.host?.say(
        win,
        recordStopText({
          name: r.name,
          reason,
          operations: "error" in read ? 0 : read.description.operations.length,
          excluded: description?.excluded ?? 0,
          minutes: r.minutes,
          requests: r.maxRequests,
        }),
        { ms: STOP_NOTICE_MS },
      );
    }
    changed(r.name);
    // `:api record stop` asks the diff in its own window (host/api-ops.mjs); quit asks nothing.
    if (reason !== "command" && reason !== "quit" && !("error" in read)) {
      try {
        if (deps?.host) deps.stopped?.(r.name, deps.host);
      } catch (e) {
        console.error("vimma: a recording's stop listener", /** @type {Error} */ (e)?.name);
      }
    }
  },

  /**
   * The recording that runs, or null.
   * @returns {{ name: string, site: string, operations: number, excluded: number,
   *   startedAt: number, endsAt: number } | null}
   */
  get running() {
    const r = recording;
    return (
      r && {
        name: r.name,
        site: r.site,
        operations: r.shapes.operations,
        excluded: r.shapes.excluded,
        startedAt: r.startedAt,
        endsAt: r.endsAt,
      }
    );
  },

  /**
   * The status bar's mark, `● rec shop 9`, or null (behaviour 3).
   * @returns {{ name: string, count: number } | null}
   */
  status() {
    const r = recording;
    return r && { name: r.name, count: r.shapes.operations };
  },

  /**
   * The caps the running recording started with (behaviour 35), or null.
   * @returns {{ minutes: number, requests: number } | null}
   */
  get caps() {
    const r = recording;
    return r && { minutes: r.minutes, requests: r.maxRequests };
  },

  /**
   * A stopped recording's seen list, or null; none while the feature is off. MCP off leaves
   * it in view, since turning MCP off is one of the stops that keep one (behaviour 4).
   * @param {string} name
   * @returns {SeenRecording | null}
   */
  seen(name) {
    return (featureOn() && seenLists.get(name)) || null;
  },

  /** The names of the seen lists, sorted; none while the feature is off. */
  get seenNames() {
    return featureOn() ? [...seenLists.keys()].sort() : [];
  },

  /**
   * Drops the seen list `name` (`:api remove`); whether there was one.
   * @param {string} name
   */
  forget(name) {
    if (!seenLists.delete(name)) return false;
    changed(name);
    return true;
  },

  /**
   * Told of a start, a stop, a new seen operation and a forget, with the recording's name.
   * @param {(name: string) => void} listener
   * @returns {() => void} removes the listener
   */
  onChanged(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /**
   * Automation only: seeds the seen list `name` as a recording's stop by the command leaves
   * it, so that tests of the proposal need no recording. The description must pass
   * readDescription, as a written one must.
   * @param {string} name @param {RecordedDescription} description
   */
  setSeenForTests(name, description) {
    if (!Cu.isInAutomation) throw new Error("setSeenForTests runs only in automation");
    if (!isServiceName(name)) throw new Error(`a service cannot have the name ${name}`);
    const read = readDescription(JSON.stringify(description));
    if ("error" in read) throw new Error(read.error);
    seenLists.set(
      name,
      deepFreeze({
        name,
        site: read.description.site,
        description: read.description,
        stoppedAt: Date.now(),
        reason: /** @type {StopReason} */ ("command"),
      }),
    );
    changed(name);
  },
};
