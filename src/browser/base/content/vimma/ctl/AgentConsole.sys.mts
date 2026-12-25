/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An agent's read of a tab's script errors and failed requests (docs/specs/mcp-forms.md F22-F24;
// security.md M30, M31). Read-only by construction: nothing here evaluates code, starts the
// DevTools server, the Remote Agent or Marionette, or reads a page object's properties.
// - Script errors and the page's console.error and console.warn calls come from Firefox's own
//   caches, which keep them whether or not anyone asks: each frame's child reads its process's
//   nsIConsoleService and ConsoleAPIStorage by its document's inner window id, and the parent
//   reads its own nsIConsoleService by the same ids, for what Firefox logs in the parent.
// - Only the page's own: an add-on's content script logs, throws and fetches under the page's
//   window id and tab, and is left out by its script's file (isExtensionError) and its
//   request's principal; a frame of an add-on's in the page is not asked or read.
// - The requests of the agent workspace's tabs are logged by an http-on-stop-request observer,
//   one entry per channel (logRequestStop): the failed ones (HTTP status 400 and above, or a
//   channel error) and, apart, those that did not fail but for a redirect's leg
//   (agent-browser-parity P18), the last
//   AGENT_CONSOLE.log of each per tab, redacted as they are logged, in memory while MCP is on; a
//   tab's logs go when the tab closes, and every log goes when MCP turns off. A read lists the
//   failed ones, and with `requests: "all"` the others too; never a header or a body.
// agent-page-commands.mts asked first and checks the tab again afterwards.

import {
  AGENT_CONSOLE,
  DEFAULT_CONSOLE_LEVELS,
  consoleLists,
  isExtensionError,
  logRequestStop,
  newRequestLogs,
  newestConsoleEntries,
  requestFailure,
  tabRequests,
  unfailedFields,
  scriptErrorLevel,
  scriptErrorSource,
} from "../core/agent-act.mjs";
import { wrapUntrusted } from "../core/agent.mjs";
import { redactUrl } from "../core/agent-redact.mjs";
import { AgentActors } from "../actors/AgentActors.sys.mjs";
import { inExtensionFrame } from "../host/extension-frames.mjs";
import { MCP_CHANGED_TOPIC, MCP_ENABLED_PREF, McpHost } from "../host/mcp-ops.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";

import type { ConsoleEntry, ConsoleFilters, RequestLogs } from "../core/agent-act.mjs";

/** How long the frames may take to answer: a hung page must not hold the read. */
const FRAME_TIMEOUT_MS = 5000;

/** Each agent tab's requests, by its browser id. */
const logs: Map<number, RequestLogs> = new Map();

let initialised = false;

function isAgentContainer(userContextId: number | null | undefined) {
  const agent = WorkspaceStore.agent?.userContextId;
  if (typeof agent === "number" && agent > 0 && userContextId === agent) return true;
  // A conversation's container is the agent workspace's too (docs/specs/agent-chat-v2.md V22).
  return WorkspaceStore.isConversationContainer(userContextId);
}

/**
 * nsIContentPolicy's external types by number, as words (`fetch`, `image`, `document`). By name:
 * the interface's constants are not enumerable from a module.
 */
const TYPES = (() => {
  const words = [
    "OTHER",
    "SCRIPT",
    "IMAGE",
    "STYLESHEET",
    "OBJECT",
    "DOCUMENT",
    "SUBDOCUMENT",
    "PING",
    "XMLHTTPREQUEST",
    "OBJECT_SUBREQUEST",
    "DTD",
    "FONT",
    "MEDIA",
    "WEBSOCKET",
    "CSP_REPORT",
    "XSLT",
    "BEACON",
    "FETCH",
    "IMAGESET",
    "WEB_MANIFEST",
    "SAVEAS_DOWNLOAD",
    "SPECULATIVE",
    "UA_FONT",
    "PROXIED_WEBRTC_MEDIA",
    "WEB_IDENTITY",
    "WEB_TRANSPORT",
    "JSON",
  ];
  const names: Map<number, string> = new Map();
  for (const word of words) {
    const value = Ci.nsIContentPolicy[`TYPE_${word}`];
    if (typeof value === "number") names.set(value, word.toLowerCase());
  }
  return names;
})();

/**
 * nsIContentPolicy's internal preload types (nsContentUtils::IsPreloadType): a load Firefox starts
 * ahead of the element or import that needs it, from `<link rel=preload>` or the HTML parser's
 * speculative preload. By name, as TYPES; a name this Firefox lacks is skipped.
 */
const PRELOADS = new Set(
  ["SCRIPT", "MODULE", "IMAGE", "STYLESHEET", "FONT", "JSON", "TEXT", "FETCH"]
    .map((word) => Ci.nsIContentPolicy[`TYPE_INTERNAL_${word}_PRELOAD`])
    .filter((value) => typeof value === "number"),
);

const isAddons = (p: nsIPrincipal | null | undefined) =>
  !!p && (p.isExpandedPrincipal || !!p.addonPolicy || !!p.precursorPrincipal?.addonPolicy);

/**
 * Whether an add-on made the request, not the page (F22; security.md M30): its content script
 * (whose principal is an expanded one, the page's and the add-on's), a frame of its own in the
 * page or one inside such a frame, or anything else an add-on's principal started.
 */
const byAnAddon = (loadInfo: nsILoadInfo) =>
  isAddons(loadInfo.triggeringPrincipal) ||
  isAddons(loadInfo.loadingPrincipal) ||
  inExtensionFrame(loadInfo.browsingContext);

/** @param subject an nsIHttpChannel, stopped */
function onStopRequest(subject: unknown) {
  if (!McpHost.state.enabled) return;
  let channel: nsIHttpChannel;
  try {
    // QueryInterface gives the object as the interface asked or throws, as a subject without it
    // does: either way the catch below.
    const qi = subject as { QueryInterface(iid: unknown): nsIHttpChannel };
    channel = qi.QueryInterface(Ci.nsIHttpChannel);
  } catch {
    return;
  }
  const loadInfo = channel.loadInfo;
  const attrs = loadInfo?.originAttributes;
  // Never a private window's request, even one that carried the agent's container.
  if (!isAgentContainer(attrs?.userContextId) || attrs?.privateBrowsingId) return;
  if (byAnAddon(loadInfo)) return;
  const browserId = loadInfo.browsingContext?.top?.browserId;
  // A tab that is gone gets no new log (F24).
  if (!browserId || !BrowsingContext.getCurrentTopByBrowserId(browserId)) return;
  let status = 0;
  try {
    status = channel.responseStatus;
  } catch {
    // no response: the channel's status says why
  }
  const code = channel.status;
  const error = Components.isSuccessCode(code) ? null : ChromeUtils.getXPCOMErrorName(code);
  const failed = requestFailure(status, error);
  const fields = failed ?? unfailedFields(status, error);
  if (!fields) return;
  let uri: { spec: string } = channel.URI;
  try {
    // Without a user name and password a URL may carry.
    uri = Services.io.createExposableURI(uri);
  } catch {
    // keep the channel's
  }
  const entry = {
    method: String(channel.requestMethod),
    // Redacted as it is logged (agent-browser-parity P9), so no secret of an address is kept.
    url: redactUrl(String(uri.spec), AGENT_CONSOLE.url),
    ...fields,
    type: TYPES.get(loadInfo.externalContentPolicyType) ?? "other",
    // The parent's copy of the load info keeps the child's internal type
    // (ipc/glue/BackgroundUtils.cpp, LoadInfoToLoadInfoArgs).
    ...(PRELOADS.has(loadInfo.internalContentPolicyType) ? { preload: true } : {}),
    time: Date.now(),
  };
  let log = logs.get(browserId);
  if (!log) {
    log = newRequestLogs();
    logs.set(browserId, log);
  }
  logRequestStop(log, entry, channel.channelId, !!failed);
}

/** Drops the log of every tab that is gone or no longer in the agent workspace's container. */
function prune() {
  for (const id of logs.keys()) {
    const top = BrowsingContext.getCurrentTopByBrowserId(id);
    const attrs = top?.originAttributes;
    if (!top || !isAgentContainer(attrs?.userContextId) || attrs?.privateBrowsingId) {
      logs.delete(id);
    }
  }
}

function observe(subject: unknown, topic: string) {
  if (topic === "http-on-stop-request") onStopRequest(subject);
  else if (topic === "browsing-context-discarded") {
    // A tab that closes discards its top context; a process switch replaces it under the same
    // browser id, which then still has a current one. The subject is the context
    // (BrowsingContext::Detach notifies with it).
    const bc = subject as BrowsingContext | null;
    const id = bc?.browserId;
    if (!bc?.parent && id !== undefined && logs.has(id)) {
      Promise.resolve().then(prune);
    }
  } else if (!McpHost.state.enabled) logs.clear();
}

/**
 * The script errors after `since` of the first AGENT_CONSOLE.frames frames of `browser`'s page:
 * each frame's child answers for its own document, at most a reply's worth, and the parent's
 * console service adds what Firefox logged there for those documents. A frame that has no actor,
 * fails or does not answer in time adds nothing. `omitted` counts what the frames left out.
 */
async function pageErrors(
  browser: MozBrowser,
  since: number,
  levels: readonly string[],
): Promise<{ errors: ConsoleEntry[]; omitted: number }> {
  // An add-on's frame in the page, and any frame inside one, is the add-on's, not the page's.
  const frames = (browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? [])
    .filter((bc) => !inExtensionFrame(bc))
    .slice(0, AGENT_CONSOLE.frames);
  const ids = new Set(frames.map((bc) => bc.currentWindowGlobal?.innerWindowId).filter(Boolean));
  // Raw entries, checked and redacted only once the newest are chosen (newestConsoleEntries), so
  // a page of many frames that log without end costs the parent a bounded number of redactions.
  const out: unknown[] = [];
  const parents: unknown[] = [];
  let omitted = 0;
  const answers = await AgentActors.agentConsole(browser, FRAME_TIMEOUT_MS, {
    since,
    max: AGENT_CONSOLE.errors,
    levels,
    frames: AGENT_CONSOLE.frames,
    skip: inExtensionFrame,
  });
  for (const answer of answers) {
    omitted += answer.omitted;
    out.push(...answer.entries);
  }
  for (const m of Services.console.getMessageArray() ?? []) {
    if (!(m instanceof Ci.nsIScriptError) || !ids.has(m.innerWindowID)) continue;
    const own = { file: m.sourceName, category: m.category, hasException: m.hasException };
    if (isExtensionError({ ...own, fromChrome: m.isFromChromeContext })) continue;
    const level = scriptErrorLevel(m.flags);
    if (!level || !levels.includes(level)) continue;
    parents.push({
      level,
      source: scriptErrorSource(m.category),
      message: String(m.errorMessage),
      file: String(m.sourceName),
      line: m.lineNumber,
      column: m.columnNumber,
      time: m.timeStamp,
    });
  }
  const { entries, left } = newestConsoleEntries(out, since, AGENT_CONSOLE.errors, levels, parents);
  return { errors: entries, omitted: omitted + left };
}

/**
 * `s` as well-formed Unicode: a lone surrogate becomes U+FFFD, so the reply is one line
 * vimma-ctl's strict parser accepts (security.md M7).
 */
const wf = (s: string) => s.toWellFormed();

export const AgentConsole = {
  /** Once per app (vimma.js): the observers stay for the session. */
  init() {
    if (initialised) return;
    initialised = true;
    Services.obs.addObserver(observe, "http-on-stop-request");
    Services.obs.addObserver(observe, "browsing-context-discarded");
    Services.obs.addObserver(observe, MCP_CHANGED_TOPIC);
    Services.prefs.addObserver(MCP_ENABLED_PREF, observe);
  },

  /**
   * The errors and failed requests of the agent tab `browser` after `since` (F22, F24), with
   * `requests: "all"` its other requests too (P18), chosen by `filters` (agent-browser-parity
   * behaviour 11) and redacted (P9): Vimma's clock at the
   * read, each list wrapped in the untrusted-content delimiters, and how many entries were left
   * out, among them a frame's entries past what it answers, which were not matched at all.
   */
  async read(browser: MozBrowser, since: number, filters: ConsoleFilters = {}) {
    const time = Date.now();
    const levels = filters.levels ?? DEFAULT_CONSOLE_LEVELS;
    const { errors, omitted } = await pageErrors(browser, since, levels);
    prune();
    const log = logs.get(browser.browserId);
    const requests = log ? tabRequests(log, filters.requests === "all") : [];
    const lists = consoleLists(errors, requests, since, AGENT_CONSOLE.bytes, {
      ...filters,
      levels,
    });
    return {
      time,
      errors: wrapUntrusted(wf(lists.errors)),
      requests: wrapUntrusted(wf(lists.requests)),
      dropped: lists.dropped + omitted,
    };
  },

  /** Test-only: the failed requests logged for a tab. */
  _requestsForTests(browserId: number) {
    return [...(logs.get(browserId)?.failed.entries ?? [])];
  },

  /** Test-only: the requests that did not fail logged for a tab. */
  _succeededForTests(browserId: number) {
    return [...(logs.get(browserId)?.ok.entries ?? [])];
  },

  /** Test-only: the tabs that have a log. */
  _tabsForTests() {
    return [...logs.keys()];
  },
};
