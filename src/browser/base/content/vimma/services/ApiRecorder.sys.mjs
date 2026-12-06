/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The recorder of recorded site APIs (docs/specs/recorded-apis.md), behind
// vimma.feature.api_record. `:api record <name>` (host/api-ops.mjs) checks the refusals of
// behaviour 1, asks the question of behaviour 2, then starts a recording of the current tab's
// site; an agent's `vimma_api_record` (ctl/agent-commands.mjs) starts one on its tab after the
// user's `y` (behaviours 46 to 52). Either is a DevTools NetworkObserver that keeps only the
// script-made requests of the agent containers, the agent workspace's own and each
// conversation's own (decision 36), whose top-level page and address are on the site (behaviour
// 7), and
// hands each one, with its reply, to RecordingShapes (core recorded-shape.mjs), which keeps
// shapes and drops the values. The raw traffic lives in this process's memory between a
// request's start and its reply's end, and never reaches a file, the console or a model
// (behaviour 13). A recording stops on the command, with its tab (the user's only, behaviour 51),
// with the agent workspace, at quit, with MCP or the feature turned off, at its caps of time and
// requests (behaviours 4, 33 and 35), and, for an agent's, when its agent stops it or its task
// or connection ends (behaviour 51); its agent's stop first waits, briefly, for the requests
// already observed (behaviour 52, decision 52). A stopped recording's shapes stay as its seen
// list until a keep, `:api remove <name>`, a new recording of the name or 7 days after its stop
// (behaviour 14): in memory, and while no service file has its name, also in the profile's
// vimma/api-recordings/<name>.json, mode 0600, which the next start reads back (decision 67).
// Two kinds of script request it does not record are counted (behaviour 69, core
// recorded-uncovered.mjs): those to the site's own hosts whose replies are pages, and those to
// another company's host with a JSON reply, by host, of which only the reply's media type is read.
//
// What it needs of higher folders (MCP's state, the agent workspace, the config, a page's
// payment card fields, the notice) vimma.js hands to `init`, since services/ imports core/ only
// (ADR-026, decision 4).

import { isLocalHost, isServiceName, serviceFileName, serviceStem } from "../core/apis-file.mjs";
import { isOwnHost, readDescription, siteProblem } from "../core/recorded-description.mjs";
import { RecordingShapes, isJsonType } from "../core/recorded-shape.mjs";
import { Uncovered, isPageData, isSearchAddress } from "../core/recorded-uncovered.mjs";
import { recordName, recordStopText } from "../core/api-services.mjs";
import {
  MAX_WAITING,
  MAX_WAITING_CHARS,
  WAIT_MS,
  readWaiting,
  waitingText,
} from "../core/recorded-waiting.mjs";

/** @import { RecordedDescription } from "../core/recorded-description.mjs" */
/** @import { Observation } from "../core/recorded-shape.mjs" */
/** @import { NotCovered } from "../core/recorded-uncovered.mjs" */

const lazy =
  /** @type {Lazy<"PrivateBrowsingUtils" | "NetworkObserver" | "ApiHost" | "AsyncShutdown" | "setInterval" | "setTimeout" | "clearTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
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
 *   | "time" | "requests" | "agent" | "task-ended" | "agent-gone"} StopReason
 */
/**
 * A stopped recording's seen list (behaviour 14): shapes, and beside them the values the filter
 * of behaviours 57 and 58 kept (`constants`, never in the description), frozen.
 * @typedef {{ name: string, site: string, description: RecordedDescription, stoppedAt: number,
 *   reason: StopReason, constants: ConstantValues }} SeenRecording
 * @typedef {{ headers: [string, string][], defaults: [string, string | number | boolean][],
 *   scoped?: [string, string | number | boolean, string[]][], carried?: [string, string[]][],
 *   more: number }} ConstantValues  `scoped`: the values kept with the operations that sent
 *   them, and `carried` every operation that sent each such name (decision 61)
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
 * @property {{ readonly agent: { userContextId: number | null } | null,
 *   isConversationContainer(userContextId: number | undefined): boolean }} [workspaces]  the agent
 *   workspace's own container, and whether a container is an agent's (its own or a
 *   conversation's, M80)
 * @property {string} [workspacesTopic]
 * @property {{ readonly config: { mcp?: { recordMaxMinutes?: number,
 *   recordMaxRequests?: number } } | null }} [configHost]
 * @property {{ agentCards(browser: MozBrowser, ms: number, options?: { lateMs?: number }):
 *   Promise<boolean>,
 *   agentStorage(wg: WindowGlobalParent, keys: string[] | undefined, ms: number):
 *   Promise<[string, string, string][] | Map<string, string> | null> }} [actors]  also the page
 *   storage of a top-level page, for behaviour 71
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
 * @property {number} userContextId  the container of the tab it started on: an agent's
 * @property {number} agentAt  the agent workspace's own container as it started
 * @property {MozTabbrowserTab} tab  the tab it started on
 * @property {{ conn: string | number, who: string } | null} by  the agent that asked for it, or null for
 *   the user's `:api record` (behaviour 46)
 * @property {RecordingShapes} shapes
 * @property {Uncovered} uncovered  what it does not cover (behaviour 69): counts and host names
 * @property {WeakMap<nsIChannel, string>} others  the script requests to another company's host
 *   whose reply has yet to come, never observed: only the reply's media type is read
 * @property {InstanceType<typeof lazy.NetworkObserver>} observer
 * @property {Set<PendingRequest>} pending
 * @property {WeakMap<nsIChannel, { browser: MozBrowser, pageHost: string, pageUrl: string } | null>} decided
 *   whether each channel seen is observed, as first decided
 * @property {WeakMap<MozBrowser, { check: Promise<boolean>, at: number }>} cards  a tab's
 *   latest card-field check in flight, and when it started
 * @property {WeakMap<WindowGlobalParent, { read: Promise<[string, string, string][]>,
 *   at: number }>} stored  a page's latest read of its page storage, and when it started
 * @property {number} startedAt
 * @property {number} endsAt
 * @property {number} minutes  the caps it started with (behaviour 35)
 * @property {number} maxRequests
 * @property {(() => void)[]} undo  removes its listeners
 * @property {boolean} closing  an agent's stop waits for the requests already observed to end
 *   (behaviour 52): no request sent after it is observed
 * @property {Set<() => void>} settlers  told each time an observed request ends, and at the stop
 * @property {Promise<void>} [settling]  the wait of an agent's stop, once one started it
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
/**
 * The longest an agent's stop waits for the requests observed before it to end (behaviour 52):
 * as long as a reply's card check may take, so that a reply in by then is not lost to the check.
 */
const SETTLE_MS = 2 * CARDS_MS;

/**
 * How long a page has to hand over its page storage's values (behaviour 71); one that does not
 * answer by then adds none, so the request counts against a parameter from it.
 */
const STORAGE_MS = 2000;
/**
 * How long one read of a page's storage serves the requests made after it: short, since a page
 * writes an entry right before the first request that sends it.
 */
const STORAGE_SHARE_MS = 100;

/** @type {RecorderDeps | null} */
let deps = null;
/**
 * Where the recordings that were not kept wait (decision 67): a file a name, the profile's own,
 * so that one profile's recordings never show in another's.
 */
const waitingDir = () => PathUtils.join(PathUtils.profileDir, "vimma", "api-recordings");
/** The files hold the values the filter kept: the user's alone, as a kept service's file is. */
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
/** A write cut short leaves `.<name>.json.<8 hex>`, removed at the next start. */
const PARTIAL = /^\.[a-z][a-z0-9-]*\.json\.[0-9a-f]{8}$/;
/** The reads and writes of the waiting files, one after another, in the order asked. */
let saving = Promise.resolve();
/** Whether the start's read was queued and the quit's wait for the writes is in place. */
let waitingStarted = false;
/** @type {Map<string, SeenRecording>} by name */
const seenLists = new Map();
/** @type {Set<(name: string) => void>} */
const listeners = new Set();
/** @type {Recording | null} */
let recording = null;
/**
 * The last recording each agent asked for, as it stopped (behaviour 52): a stop that comes after
 * a cap or the user's command answers with it. Forgotten with the connection.
 * @type {Map<string | number, { name: string, site: string, reason: StopReason, operations: number,
 *   excluded: number, telemetry: number, notCovered: NotCovered | null,
 *   list: WeakRef<SeenRecording> | null }>}  `list`: the seen list it left, which a later
 *   recording of the name replaces (behaviour 54); weak, so that `:api remove` and a replacement
 *   free its values here too
 */
const lastBy = new Map();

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

/** @param {SeenRecording} list */
const expired = (list) => Date.now() - list.stoppedAt > WAIT_MS;

/**
 * Holds `list` as its name's seen list and writes its waiting file; an expired list goes, and
 * past MAX_WAITING the lists that stopped first go with their files (decision 67).
 * @param {SeenRecording} list
 */
function hold(list) {
  seenLists.set(list.name, list);
  persist(list.name);
  trim(list);
}

/**
 * Drops the expired lists and, past MAX_WAITING, those that stopped first, with their files;
 * `keep` stays whatever its age, since it was just held.
 * @param {SeenRecording | null} [keep]
 */
function trim(keep = null) {
  const old = [...seenLists.values()].filter((l) => l !== keep && expired(l));
  const rest = [...seenLists.values()]
    .filter((l) => !old.includes(l))
    .sort((a, b) => b.stoppedAt - a.stoppedAt || (a.name < b.name ? -1 : 1));
  for (const l of [...old, ...rest.slice(MAX_WAITING)]) {
    seenLists.delete(l.name);
    persist(l.name);
    changed(l.name);
  }
}

/** How often a running Vimma removes the recordings that expired, with their files. */
const SWEEP_MS = 60 * 60 * 1000;

/**
 * The lists read back from the profile: one whose name a service file holds by now (a keep
 * whose removal of the file a crash cut short, or a file the user added) is a stale copy, never
 * the recording that behaviour 30 compares with the kept description.
 * @type {WeakSet<SeenRecording>}
 */
const restored = new WeakSet();

/**
 * Whether a service file holds `name`: its seen list then only waits for the diff of behaviour
 * 30 in this session, and a keep wrote what is kept.
 * @param {string} name
 */
function filed(name) {
  try {
    const fileName = serviceFileName(name);
    return lazy.ApiHost.rows.some((r) => r.fileName === fileName);
  } catch {
    return false;
  }
}

/**
 * Queues the write of `name`'s waiting file as its seen list is now, or its removal when it has
 * none or a service file holds the name. The text is made now, so that the files follow the
 * order of the changes.
 * @param {string} name
 */
function persist(name) {
  if (!isServiceName(name)) return;
  const list = seenLists.get(name);
  const text = list && !filed(name) ? waitingText(list) : null;
  const path = PathUtils.join(waitingDir(), `${name}.json`);
  saving = saving
    .then(() =>
      text === null ? IOUtils.remove(path, { ignoreAbsent: true }) : writeWaiting(path, text),
    )
    .catch((e) => {
      console.error("vimma: a recording's waiting file could not be written", e?.name);
    });
}

/**
 * Writes `text` to `path` through a file made empty with mode 0600 before any text is in it, so
 * that the values are never readable more widely, even for a moment, then moved into place.
 * @param {string} path @param {string} text
 */
async function writeWaiting(path, text) {
  const dir = waitingDir();
  await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: DIR_MODE });
  // A folder made more widely by hand is narrowed: the values are the user's alone.
  await IOUtils.setPermissions(dir, DIR_MODE, false);
  const tmp = PathUtils.join(
    dir,
    `.${PathUtils.filename(path)}.${Services.uuid.generateUUID().toString().slice(1, 9)}`,
  );
  try {
    await IOUtils.writeUTF8(tmp, "", { mode: "create" });
    await IOUtils.setPermissions(tmp, FILE_MODE, false);
    await IOUtils.writeUTF8(tmp, text, { mode: "overwrite" });
    await IOUtils.move(tmp, path);
  } catch (e) {
    await IOUtils.remove(tmp, { ignoreAbsent: true }).catch(() => {});
    throw e;
  }
}

/**
 * The start's read of the waiting files (decision 67): each one that reads back and is not
 * expired becomes its name's seen list, unless a recording of this session already left one;
 * an expired or unreadable file and a write cut short are removed, and past MAX_WAITING the
 * oldest. A file of another name is left alone, since the folder is in the user's profile.
 */
async function loadWaiting() {
  const dir = waitingDir();
  /** @type {string[]} */
  let paths;
  try {
    paths = await IOUtils.getChildren(dir);
  } catch {
    return; // no folder: nothing waits
  }
  // With the feature off nothing can list, keep or forget a recording, so its values do not
  // stay on disk unseen: a start with the feature off removes the waiting files.
  const off = !featureOn();
  const now = Date.now();
  /** @type {{ path: string, list: SeenRecording }[]} */
  const found = [];
  for (const path of paths) {
    const file = PathUtils.filename(path);
    if (PARTIAL.test(file) || (off && /^[a-z][a-z0-9-]*\.json$/.test(file))) {
      await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
      continue;
    }
    const name = file.endsWith(".json") ? file.slice(0, -".json".length) : "";
    if (!isServiceName(name)) continue;
    /** @type {ReturnType<typeof readWaiting>} */
    let read = { error: "unreadable" };
    try {
      // The type first: a FIFO in its place would block the read. UTF-8 is at most 4 bytes a
      // character, and readWaiting holds the text to its cap.
      const stat = await IOUtils.stat(path);
      if (stat.type === "regular" && (stat.size ?? 0) <= 4 * MAX_WAITING_CHARS) {
        read = readWaiting(await IOUtils.readUTF8(path), now);
      }
    } catch {
      // Unreadable: removed below.
    }
    if ("error" in read || read.waiting.name !== name) {
      await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
      continue;
    }
    const w = read.waiting;
    found.push({
      path,
      list: {
        name: w.name,
        site: w.site,
        description: w.description,
        stoppedAt: w.stoppedAt,
        reason: /** @type {StopReason} */ (w.reason),
        constants: w.constants,
      },
    });
  }
  found.sort((a, b) => b.list.stoppedAt - a.list.stoppedAt);
  for (const { path } of found.slice(MAX_WAITING)) {
    await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
  }
  for (const { list } of found.slice(0, MAX_WAITING)) {
    if (seenLists.has(list.name)) continue;
    const frozen = deepFreeze(list);
    restored.add(frozen);
    seenLists.set(list.name, frozen);
    changed(list.name);
  }
  trim();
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

/**
 * Whether `userContextId` is an agent container: the agent workspace's own, or a conversation's
 * (decision 36). Never 0, the container of no workspace.
 * @param {number | undefined} userContextId
 */
function isAgentContainer(userContextId) {
  if (!userContextId) return false;
  return (
    userContextId === agentContainer() || !!deps?.workspaces?.isConversationContainer(userContextId)
  );
}

/**
 * The site a recording of `tab` would observe (behaviour 1): the registrable domain of its https
 * page, or why there is none.
 * @param {MozTabbrowserTab} tab
 * @returns {{ site: string } | { error: string }}
 */
function tabSite(tab) {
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
  return { site };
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
 * The name of the kept recorded service of `site`, or null (decision 69): a new recording with no
 * name records it again, and one under another name says it is kept. With several, the first by
 * file name, the order `:api` lists them in.
 * @param {string} site
 */
function keptName(site) {
  const row = lazy.ApiHost.rows.find(
    (r) => r.service?.source === "recorded" && r.service.site === site,
  );
  return row ? serviceStem(row.fileName) : null;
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
 * request is one behaviour 7 observes: a page's `fetch` or `XMLHttpRequest`, in an agent
 * container outside private browsing (decision 36), made by a page (never Vimma's own channels, whose loading
 * principal is the system's, and never a service worker's own request, which has no tab), from a
 * tab whose top-level page is https on the site, to https on one of the site's own hosts. The
 * document that made it must be https on the site too, so that a frame of another site in the
 * site's page (an advertiser's, say) or an add-on's script is not taken for the site. A request
 * whose upload is over MAX_BODY_CHARS is not observed: the observer would read it whole on the
 * main thread before it could be cut. Decided once a channel, at its first notification, so
 * that every later one agrees; and turned away while MAX_PENDING requests are open, and once an
 * agent's stop waits for the requests it observed already.
 * @param {Recording} r @param {nsIChannel} channel
 * @returns {{ browser: MozBrowser, pageHost: string, pageUrl: string } | null}
 */
function observedBy(r, channel) {
  if (r.decided.has(channel)) return r.decided.get(channel) ?? null;
  let by = null;
  try {
    by = r.pending.size < MAX_PENDING && !r.closing ? decide(r, channel) : null;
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
  // The cheap test first: the container's is a lookup, made for every request.
  const type = li.externalContentPolicyType;
  if (type !== Ci.nsIContentPolicy.TYPE_FETCH && type !== Ci.nsIContentPolicy.TYPE_XMLHTTPREQUEST) {
    return null;
  }
  if (attrs.privateBrowsingId !== 0 || !isAgentContainer(attrs.userContextId)) return null;
  if (!ofSite(r.site, li.loadingPrincipal) || !ofSite(r.site, li.triggeringPrincipal)) {
    return null;
  }
  const uri = channel.URI;
  if (uri?.scheme !== "https") return null;
  const host = uri.asciiHost.toLowerCase();
  const own = isOwnHost(r.site, host);
  if (own) {
    const upload = channel.QueryInterface(Ci.nsIUploadChannel).uploadStream;
    if (upload && upload.available() > MAX_BODY_CHARS) return null;
  }
  const top = li.browsingContext?.top;
  const page = top?.currentWindowGlobal?.documentURI;
  if (!top || !page || page.scheme !== "https") return null;
  const pageHost = page.asciiHost.toLowerCase();
  if (!isOwnHost(r.site, pageHost)) return null;
  const browser = /** @type {MozBrowser | null} */ (top.embedderElement);
  const win = /** @type {BrowserWindow | null} */ (top.topChromeWindow);
  const tab = browser && win?.gBrowser?.getTabForBrowser(browser);
  if (!browser || !tab || tab.userContextId !== attrs.userContextId) return null;
  if (!own) {
    // Behaviour 69: another company's host is never observed. Its name waits for the reply's
    // media type (watch's examine observer); no address, header or body of it is read.
    r.others.set(channel, host);
    return null;
  }
  return { browser, pageHost, pageUrl: page.spec };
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
   * @param {string} pageUrl  the top page's address, which only the merge of literals reads
   * @param {Promise<boolean>} payment  whether the page showed a card field at the request
   * @param {Promise<[string, string, string][]>} storage  the top page's storage values as the
   *   request went (behaviour 71)
   */
  constructor(r, channel, pageHost, pageUrl, payment, storage) {
    this.recording = r;
    this.channel = channel;
    this.pageHost = pageHost;
    this.pageUrl = pageUrl;
    this.payment = payment;
    this.storage = storage;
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
 * The values of the cookies `userContextId` holds for `site` and its hosts.
 * @param {string} site @param {number} userContextId @returns {string[]}
 */
function jarValues(site, userContextId) {
  try {
    // Any partition key: a cookie set as Partitioned (CHIPS) is the container's too.
    const pattern = JSON.stringify({ userContextId, privateBrowsingId: 0 });
    return Services.cookies.getCookiesWithOriginAttributes(pattern, site).map((c) => c.value);
  } catch {
    return [];
  }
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
  const storage = await p.storage;
  if (!r.pending.delete(p)) return;
  try {
    if (recording === r) shape(r, p, paymentSignal, requestBody, replyBody, cut, storage);
  } finally {
    // Once its observation is in the shapes, so that a stop that waited for it keeps it.
    for (const settled of r.settlers) settled();
  }
}

/**
 * The observation of `p`, whose reply ended, to the shapes, and the caps checked.
 * @param {Recording} r @param {PendingRequest} p @param {boolean} paymentSignal
 * @param {string | null} requestBody @param {string | null} replyBody
 * @param {boolean} cut  the reply was truncated or blocked
 * @param {[string, string, string][]} storage  the top page's storage values (behaviour 71)
 */
function shape(r, p, paymentSignal, requestBody, replyBody, cut, storage) {
  const channel = p.channel;
  /** @type {[string, string][]} */
  const requestHeaders = [];
  /** @type {string[]} */
  const replyCookies = [];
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
    // The values the reply's Set-Cookie set, for test 2 of behaviour 57 alone: a value a site
    // sets as a cookie is a credential's origin even when the page never sends it back as one.
    // Necko joins several Set-Cookie headers with a line break.
    channel.visitOriginalResponseHeaders({
      visitHeader: (name, value) => {
        if (name.toLowerCase() !== "set-cookie") return;
        for (const line of value.split("\n")) {
          const pair = line.split(";")[0] ?? "";
          const at = pair.indexOf("=");
          // A cookie without a name is all value (RFC 6265bis, section 5.6).
          replyCookies.push(
            pair
              .slice(at + 1)
              .trim()
              .replace(/^"(.*)"$/, "$1"),
          );
        }
      },
    });
  } catch {
    // no headers to read
  }
  try {
    requestContentType = channel.getRequestHeader("Content-Type");
  } catch {
    // none
  }
  const redirect = status >= 300 && status < 400;
  // Behaviour 69: a reply that is a page (HTML, React Server Components) is counted and its body
  // goes unread. The request still goes to the shapes, which leave it no shape but let a value
  // it carried otherwise refuse a name (behaviour 57), as they did before it was counted.
  const pageData = !redirect && isPageData(replyContentType);
  /** @type {Observation} */
  const observation = {
    method: channel.requestMethod,
    url: channel.URI.spec,
    pageHost: p.pageHost,
    pageUrl: p.pageUrl,
    requestHeaders,
    requestContentType,
    requestBody,
    status,
    replyContentType,
    // A redirect hands the reply of its target, maybe on another host, to the first request.
    replyBody: cut || redirect || pageData ? null : replyBody,
    paymentSignal,
    replyCookies,
    // Decision 57: a fetch a service worker answered shows no Cookie header (the internal
    // redirect to the intercepted channel copies none, HttpBaseChannel.cpp
    // IsHeaderBlacklistedForRedirectCopy), so the container's jar is read too.
    jarCookie: jarValues(r.site, channel.loadInfo?.originAttributes?.userContextId ?? 0).length > 0,
    storage,
  };
  const before = r.shapes.operations;
  const outcome = r.shapes.observe(observation);
  if (pageData) r.uncovered.pageData();
  if (outcome === "ignored") return;
  if (r.shapes.observed >= r.maxRequests) {
    ApiRecorder.stop("requests");
    return;
  }
  if (r.shapes.operations !== before) changed(r.name);
}

/**
 * Resolves once every request `r` observes now has ended, or `r` stopped, or after `ms`.
 * @param {Recording} r @param {number} ms @returns {Promise<void>}
 */
function settled(r, ms) {
  const waited = new Set(r.pending);
  if (waited.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    /** @type {ReturnType<typeof lazy.setTimeout> | undefined} */
    let timer;
    const check = () => {
      if (recording === r && [...waited].some((p) => r.pending.has(p))) return;
      lazy.clearTimeout(timer);
      r.settlers.delete(check);
      resolve();
    };
    timer = lazy.setTimeout(() => {
      r.settlers.delete(check);
      resolve();
    }, ms);
    r.settlers.add(check);
  });
}

/**
 * Whether `wg` is a top-level page of `https://<host>` in the container `userContextId`, outside
 * private browsing, whose page storage is the site's own for that container (behaviour 71).
 * @param {WindowGlobalParent | null | undefined} wg @param {string} host
 * @param {number} userContextId
 */
function ownTopPage(wg, host, userContextId) {
  const principal = wg?.documentPrincipal;
  if (!wg || wg.browsingContext?.parent || !principal?.isContentPrincipal) return false;
  const attrs = /** @type {{ userContextId: number, privateBrowsingId: number,
    firstPartyDomain?: string, partitionKey?: string }} */ (principal.originAttributes);
  try {
    return (
      principal.schemeIs("https") &&
      principal.asciiHost === host &&
      // The default port only: nsIPrincipal has no port of its own, its hostPort names one.
      !/:\d+$/.test(principal.hostPort) &&
      attrs.userContextId === userContextId &&
      attrs.privateBrowsingId === 0 &&
      attrs.firstPartyDomain === "" &&
      attrs.partitionKey === ""
    );
  } catch {
    return false;
  }
}

/**
 * The page storage values of `browser`'s top-level page on `pageHost` now (behaviour 71), for a
 * request it is sending: one read in flight for a page at a time, which the requests of its first
 * STORAGE_SHARE_MS share. A page that does not answer, or is not such a page, gives none.
 * @param {Recording} r @param {MozBrowser} browser @param {string} pageHost
 * @returns {Promise<[string, string, string][]>}
 */
function storageOf(r, browser, pageHost) {
  const wg = browser.browsingContext?.currentWindowGlobal;
  const reader = deps?.actors?.agentStorage;
  // The request's own container, which decide() checked against the tab's.
  const userContextId = browser.browsingContext?.originAttributes?.userContextId ?? 0;
  if (
    !wg ||
    !reader ||
    !isAgentContainer(userContextId) ||
    !ownTopPage(wg, pageHost, userContextId)
  ) {
    return Promise.resolve([]);
  }
  const running = r.stored.get(wg);
  const now = ChromeUtils.now();
  if (running && now - running.at < STORAGE_SHARE_MS) return running.read;
  const read = reader(wg, undefined, STORAGE_MS)
    .then((got) => (Array.isArray(got) ? got : []))
    .catch(() => /** @type {[string, string, string][]} */ ([]));
  r.stored.set(wg, { read, at: now });
  return read;
}

/**
 * The text of the page storage entries `keys` of a top-level page of `https://<host>` in the
 * container `userContextId` (behaviour 71), read from the first tab that shows one, for a call's
 * derived parameter: null when no tab shows such a page, else the entries it holds by key (none
 * when it did not answer in STORAGE_MS). Read in
 * the page's own process, since the parent cannot open a page's storage without a document of it.
 * @param {number} userContextId @param {string} host @param {string[]} keys
 * @returns {Promise<Map<string, string> | null>}
 */
async function pageStorage(userContextId, host, keys) {
  const reader = deps?.actors?.agentStorage;
  if (!reader) return null;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const browserWin = /** @type {BrowserWindow} */ (win);
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(browserWin)) continue;
    for (const tab of browserWin.gBrowser?.tabs ?? []) {
      if (tab.userContextId !== userContextId) continue;
      const wg = tab.linkedBrowser?.browsingContext?.currentWindowGlobal;
      if (!ownTopPage(wg, host, userContextId)) continue;
      // The first such page only: one that does not answer gives no entry, and the call ends
      // as a missing value, rather than waiting on page after page.
      const got = await reader(/** @type {WindowGlobalParent} */ (wg), keys, STORAGE_MS);
      return got instanceof Map ? got : new Map();
    }
  }
  return null;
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
 * An agent's recording does not stop with a tab, since an agent closes tabs as it works
 * (behaviour 51, decision 31): its agent's task or connection ends it (ctl/agent-commands.mjs).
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

  // Behaviour 69: a script request to another company's host (decide) is counted by its host
  // when its reply is JSON by its media type, the one thing read of its reply; its address is
  // read only as a search's or not, so that a search host is named before busier ones.
  /** @param {unknown} subject */
  const onReply = (subject) => {
    if (recording !== r || !(subject instanceof Ci.nsIHttpChannel)) return;
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    observedBy(r, channel);
    const host = r.others.get(channel);
    if (host === undefined) return;
    r.others.delete(channel);
    let type;
    try {
      type = channel.contentType ?? "";
    } catch {
      return;
    }
    if (!isJsonType(type)) return;
    r.uncovered.otherHost(host, r.uncovered.wantsSearch(host) && isSearchAddress(channel.URI.spec));
  };
  for (const topic of [
    "http-on-examine-response",
    "http-on-examine-cached-response",
    "http-on-examine-merged-response",
  ]) {
    Services.obs.addObserver(onReply, topic);
    undo.push(() => Services.obs.removeObserver(onReply, topic));
  }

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
  if (!r.by) {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      win.addEventListener("TabClose", onAnyTabClose);
      undo.push(() => win.removeEventListener("TabClose", onAnyTabClose));
    }
    r.tab.addEventListener("TabClose", onTabClose);
    undo.push(() => r.tab.removeEventListener("TabClose", onTabClose));
  }

  // Removed, or another workspace made the agent's: the containers recorded are no longer the
  // agent's.
  if (deps?.workspacesTopic) {
    observe(deps.workspacesTopic, () => {
      if (agentContainer() !== r.agentAt) ApiRecorder.stop("workspace-closed");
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

/**
 * Starts observing `site` from `tab`, checked already: the observer, then every stop, and only
 * then the recording that the observer keeps requests for.
 * @param {MozTabbrowserTab} tab @param {string} name @param {string} site
 * @param {{ conn: string | number, who: string } | null} by
 * @returns {{ ok: true, site: string } | { error: string }}
 */
function begin(tab, name, site, by) {
  const { minutes, maxRequests } = caps();
  const startedAt = Date.now();
  /** @type {Recording} */
  const r = /** @type {Recording} */ (
    /** @type {unknown} */ ({
      name,
      site,
      userContextId: tab.userContextId,
      agentAt: agentContainer(),
      tab,
      by,
      shapes: new RecordingShapes({ site }),
      uncovered: new Uncovered(),
      others: new WeakMap(),
      pending: new Set(),
      decided: new WeakMap(),
      cards: new WeakMap(),
      stored: new WeakMap(),
      startedAt,
      endsAt: startedAt + minutes * minuteMs(),
      minutes,
      maxRequests,
      undo: [],
      closing: false,
      settlers: new Set(),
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
        by?.pageUrl ?? "",
        by ? cardsOf(r, by.browser) : Promise.resolve(true),
        by ? storageOf(r, by.browser, by.pageHost) : Promise.resolve([]),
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
}

export const ApiRecorder = {
  /**
   * Tests only (honoured in automation): `minuteMs` is how long a minute of
   * `record_max_minutes` lasts, so that a test reaches the time cap; `settleMs` is how long an
   * agent's stop waits at most, so that a test reaches that bound.
   * @type {{ minuteMs: number | null, settleMs: number | null }}
   */
  limits: { minuteMs: null, settleMs: null },

  /**
   * The page storage entries `keys` of the site's page on `host` in the container
   * `userContextId`, for a recorded call's derived parameter (behaviour 71): null when no tab of
   * that container shows a top-level page of `https://<host>`.
   */
  pageStorage,

  /**
   * Once per process (vimma.js); later calls change nothing.
   * @param {RecorderDeps} d
   */
  init(d) {
    deps ??= d;
    if (waitingStarted) return;
    waitingStarted = true;
    saving = saving.then(loadWaiting);
    // A Vimma left running removes an expired recording's values within the hour too.
    lazy.setInterval(trim, SWEEP_MS);
    try {
      // A stop at quit writes its file after quit-application-granted; the profile must still
      // be there for it.
      lazy.AsyncShutdown.profileBeforeChange.addBlocker(
        "Vimma: the recordings that wait are written",
        () => saving,
      );
    } catch (e) {
      // Already shutting down: nothing more is written.
      console.error("vimma: the recordings' writes are not awaited at quit", e);
    }
  },

  /** The feature's pref is on and MCP is on: only then may a recording start. */
  get enabled() {
    return featureOn() && deps?.mcp.state.enabled === true;
  },

  /**
   * Behaviour 1's refusals, before the notice of behaviour 2, and behaviour 32's: the feature
   * off, a private window, MCP off, a recording already running, a tab outside every agent
   * container (decision 36: the agent workspace's own, or a conversation's), a page that is not
   * https or is on a local or unnamed host, and a name taken. Without a name, the kept recorded
   * service of the tab's site is recorded again, or the site gives one (decision 69); `keptAs`
   * names the kept service of the site that a recording under another name would sit beside.
   * @param {BrowserWindow} win @param {string | null} name
   * @returns {{ site: string, name: string, keptAs?: string } | { error: string }}
   */
  check(win, name) {
    if (!featureOn()) return { error: `recorded APIs are off (${API_RECORD_PREF})` };
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      return { error: "a private window has no agent workspace to record" };
    }
    if (deps?.mcp.state.enabled !== true) return { error: "MCP is off: :mcp on, then record" };
    if (name !== null && !isServiceName(name)) {
      return { error: `a service cannot have the name ${name}` };
    }
    // The user is told which recording runs, before the tab's refusals, as behaviour 1 orders them.
    if (recording) {
      return {
        error: `${recording.name} is recording ${recording.site}: :api record stop first`,
      };
    }
    const tab = win.gBrowser?.selectedTab;
    // Decision 69: the user's refusal names the way to the agent workspace; an agent's tab is
    // always in an agent container, so checkTab's words stay for it.
    if (!tab || !isAgentContainer(tab.userContextId)) {
      return {
        error:
          "this tab is not in the agent workspace. :ws agent, open the site there, then record",
      };
    }
    let wanted = name;
    if (wanted === null) {
      const at = tabSite(tab);
      if ("error" in at) return at;
      wanted = keptName(at.site) ?? recordName(at.site);
    }
    const checked = this.checkTab(tab, wanted);
    if ("error" in checked) return { error: checked.error };
    const keptAs = keptName(checked.site);
    return keptAs && keptAs !== wanted
      ? { site: checked.site, name: wanted, keptAs }
      : { site: checked.site, name: wanted };
  },

  /**
   * The refusals that hold for a start on `tab`, whoever asks (behaviours 1 and 47): the feature
   * or MCP off, a name that is no service's, a tab outside every agent container, a page that is
   * not https or is on a local or unnamed host, a name taken, and last a recording already
   * running (`busy`, with the tab's site). Busy comes last so that which refusal an agent gets
   * never depends on whether something records (RA8). The private window is the user's check: an
   * agent's tab is never in one.
   * @param {MozTabbrowserTab} tab @param {string} name
   * @returns {{ site: string } | { error: string } | { error: string, busy: true, site: string }}
   */
  checkTab(tab, name) {
    if (!featureOn()) return { error: `recorded APIs are off (${API_RECORD_PREF})` };
    if (deps?.mcp.state.enabled !== true) return { error: "MCP is off: :mcp on, then record" };
    if (!isServiceName(name)) return { error: `a service cannot have the name ${name}` };
    if (!isAgentContainer(tab.userContextId)) {
      return { error: "the current tab is not in the agent workspace: record in a tab of it" };
    }
    const at = tabSite(tab);
    if ("error" in at) return at;
    const { site } = at;
    const taken = nameTaken(name, site);
    if (taken) return { error: taken };
    if (recording) {
      return { error: "a recording already runs in Vimma: one runs at a time", busy: true, site };
    }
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
    return begin(
      /** @type {MozTabbrowserTab} */ (win.gBrowser.selectedTab),
      name,
      checked.site,
      null,
    );
  },

  /**
   * After the user's `y` to an agent's start (behaviour 48): checks `tab` again and starts
   * observing its site for that agent, which stops it, and whose task or connection ends it.
   * @param {{ tab: MozTabbrowserTab, name: string, site: string,
   *   by: { conn: string | number, who: string } }} start  `site`: the one the user was asked about
   * @returns {{ ok: true, site: string } | { error: string }}
   */
  startFor({ tab, name, site, by }) {
    const checked = this.checkTab(tab, name);
    if ("error" in checked) return { error: checked.error };
    // M8: the yes was for the site the question named; nothing starts on another.
    if (checked.site !== site) return { error: `the tab is on ${checked.site} now, not ${site}` };
    lastBy.delete(by.conn);
    return begin(tab, name, checked.site, { conn: by.conn, who: by.who });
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
    for (const settled of [...r.settlers]) settled();
    /** @type {RecordedDescription | null} */
    let description = null;
    /** @type {ConstantValues} */
    let constants = { headers: [], defaults: [], more: 0 };
    try {
      // Test 2 (behaviour 57) also refuses the container's cookies for the site: those set by
      // a page's script, a navigation or a redirect, which no observed reply carried.
      const held = jarValues(r.site, r.userContextId);
      r.shapes.addOrigin(held);
      // Decision 57: a cookie that no observed request carried still means the site sets one,
      // so its calls need one.
      if (held.length) r.shapes.heldCookie();
      description = r.shapes.description(today());
      // Behaviour 69: kept with the shapes, counts and at most three host names.
      const notCovered = r.uncovered.summary();
      if (notCovered) description = { ...description, notCovered };
      // Behaviour 58: the values that passed stay with the seen list, the raw traffic goes.
      constants = r.shapes.constants();
    } catch (e) {
      console.error(
        "vimma: a recording's shapes did not make a description",
        /** @type {Error} */ (e)?.name,
      );
    } finally {
      r.shapes.clear();
      r.uncovered.clear();
    }
    const read = description
      ? readDescription(JSON.stringify(description))
      : { error: "no description" };
    /** @type {SeenRecording | null} */
    let list = null;
    if ("error" in read) {
      // Not the error's text: it may quote a name the site sent.
      console.error("vimma: a recording's shapes did not make a description");
    } else {
      list = deepFreeze({
        name: r.name,
        site: r.site,
        description: read.description,
        stoppedAt: Date.now(),
        reason,
        constants,
      });
      hold(list);
    }
    const operations = "error" in read ? 0 : read.description.operations.length;
    const notCovered = "error" in read ? null : (read.description.notCovered ?? null);
    // Behaviour 52: the agent that asked for it is told the counts by its stop, also after a
    // cap or the user's command ended it.
    if (r.by) {
      lastBy.set(r.by.conn, {
        name: r.name,
        site: r.site,
        reason,
        operations,
        excluded: description?.excluded ?? 0,
        telemetry: description?.telemetry ?? 0,
        notCovered,
        list: list && new WeakRef(list),
      });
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
          operations,
          excluded: description?.excluded ?? 0,
          telemetry: description?.telemetry ?? 0,
          notCovered,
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
   * An agent's stop (behaviour 52): no request sent from now on is observed, and the recording
   * stops with `reason` once every request it observed has ended, its reply in and its card
   * check answered, or after `ms`. An agent stops right after its last step, and a page that
   * step opened may still be waiting for the replies to the requests it made as it loaded, a
   * results page's search among them. Another stop meanwhile ends the wait.
   * @param {StopReason} reason @param {number} [ms]  the bound, SETTLE_MS unless given
   * @returns {Promise<boolean>} whether this call stopped it: false when another stop came first
   */
  async stopSettled(reason, ms) {
    const r = recording;
    if (!r) return false;
    r.closing = true;
    // One wait a recording, which a second stop meanwhile shares rather than starting its own.
    r.settling ??= settled(r, ms ?? ((Cu.isInAutomation && this.limits.settleMs) || SETTLE_MS));
    await r.settling;
    if (recording !== r) return false;
    this.stop(reason);
    return true;
  },

  /** Whether an agent's stop waits for the requests its recording observed already. */
  get stopping() {
    return !!recording?.closing;
  },

  /**
   * The recording that runs, or null. `by`: the connection of the agent that asked for it, null
   * for the user's.
   * @returns {{ name: string, site: string, operations: number, excluded: number,
   *   telemetry: number, notCovered: NotCovered | null, startedAt: number, endsAt: number,
   *   by: string | number | null } | null}
   */
  get running() {
    const r = recording;
    return (
      r && {
        name: r.name,
        site: r.site,
        operations: r.shapes.operations,
        excluded: r.shapes.excluded,
        telemetry: r.shapes.telemetry,
        notCovered: r.uncovered.summary(),
        startedAt: r.startedAt,
        endsAt: r.endsAt,
        by: r.by?.conn ?? null,
      }
    );
  },

  /**
   * The last recording that agent `conn` asked for, as it stopped, or null (behaviour 52).
   * @param {string | number} conn
   */
  lastOf(conn) {
    return lastBy.get(conn) ?? null;
  },

  /**
   * Agent `conn` is gone: its running recording stops with `reason`, and its last one is
   * forgotten once that stop is told nobody (behaviour 51).
   * @param {string | number} conn @param {StopReason} reason
   */
  endFor(conn, reason) {
    if (recording?.by?.conn === conn) this.stop(reason);
  },

  /** @param {string | number} conn */
  forgetAgent(conn) {
    lastBy.delete(conn);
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
    const list = featureOn() ? seenLists.get(name) : undefined;
    if (!list || expired(list)) return null;
    if (restored.has(list) && filed(name)) {
      seenLists.delete(name);
      persist(name);
      return null;
    }
    return list;
  },

  /** The names of the seen lists, sorted; none while the feature is off. */
  get seenNames() {
    if (!featureOn()) return [];
    return [...seenLists.values()]
      .filter((list) => !expired(list))
      .map((list) => list.name)
      .sort();
  },

  /**
   * Drops the seen list `name` (`:api remove`) and its waiting file; whether there was one.
   * @param {string} name
   */
  forget(name) {
    if (!seenLists.delete(name)) return false;
    persist(name);
    changed(name);
    return true;
  },

  /**
   * Writes or removes the waiting file of `name` as things are now (decision 67): the file goes
   * once a service file holds the name, so a keep leaves no copy of the seen list behind.
   * @param {string} name
   */
  resave(name) {
    persist(name);
  },

  /** The writes and removals asked so far, done. */
  saved() {
    return saving;
  },

  /**
   * Automation only: what a restart does to the seen lists. Memory is emptied and the waiting
   * files are read again, as the start reads them.
   */
  async reloadForTests() {
    if (!Cu.isInAutomation) throw new Error("reloadForTests runs only in automation");
    await saving;
    const names = [...seenLists.keys()];
    seenLists.clear();
    lastBy.clear();
    for (const name of names) changed(name);
    saving = saving.then(loadWaiting);
    await saving;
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
   * readDescription, as a written one must. `constants`: the values it kept, none by default.
   * @param {string} name @param {RecordedDescription} description
   * @param {{ headers: [string, string][], defaults: [string, string | number | boolean][],
   *   more: number }} [constants]
   * @param {{ stoppedAt?: number }} [options]  when it stopped: now unless given
   */
  setSeenForTests(
    name,
    description,
    constants = { headers: [], defaults: [], more: 0 },
    { stoppedAt = Date.now() } = {},
  ) {
    if (!Cu.isInAutomation) throw new Error("setSeenForTests runs only in automation");
    if (!isServiceName(name)) throw new Error(`a service cannot have the name ${name}`);
    const read = readDescription(JSON.stringify(description));
    if ("error" in read) throw new Error(read.error);
    hold(
      deepFreeze({
        name,
        site: read.description.site,
        description: read.description,
        stoppedAt,
        reason: /** @type {StopReason} */ ("command"),
        constants,
      }),
    );
    changed(name);
  },
};
