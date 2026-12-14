/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent role's commands (docs/specs/vimma-mcp.md, decision 4): list, read, open and close
// tabs of the agent workspace, run Vimma's own page keys in one, following its links by label
// (docs/specs/mcp-drive.md, `agent-keys`), show one to the user (`agent-show`), and list one's
// buttons, fields and links with labels (docs/specs/mcp-forms.md, `agent-elements`), click one
// by its label (`agent-activate`), fill fields by their labels (`agent-fill`), take a screenshot
// of one (`agent-screenshot`), read its script errors and failed requests (`agent-console`), and
// nothing else. What an agent can reach is decided in
// the browser, when each command runs (decision 7): a tab of the agent workspace **and** of its
// container, in a normal window (private windows have no workspaces and are never enumerated);
// agent-tabs.mts holds that test. Every command but hello and ping asks through AgentGate first,
// here (decision 12), and after the yes the tab and URL must still be the ones asked about, or
// nothing happens (decision 19, agent-tabs.mts's stillAsAsked, called by each handler here).

import {
  ACT_RATE,
  AGENT_TOOLS,
  API_RATE,
  BOOKMARKLET_RATE,
  CallRate,
  CONSOLE_RATE,
  ELEMENTS_RATE,
  KEYS_RATE,
  LOAD_RATE,
  LoadRate,
  OPEN_RATE,
  OpenRate,
  SCREENSHOT_RATE,
  SHOW_RATE,
  isBuiltinConn,
  mcpClientName,
  wrapUntrusted,
} from "../core/agent.mjs";
import { ListedSites, actDetail, fillDetail } from "../core/agent-act.mjs";
import { needsWords, serviceFileName } from "../core/apis-file.mjs";
import {
  ApiAgentError,
  callAsk,
  callWhat,
  derivedReadWhat,
  findResult,
  findWhat,
  noSiteCookie,
  recordedFindResult,
  recordedRow,
  requestText,
  savedLine,
  serviceRow,
  signInAskDue,
  signInContainer,
  signInWhat,
  signInWord,
  siteServices,
  writeRecord,
} from "../core/api-agent.mjs";
import { buildRecordedRequest, pendingRefusal } from "../core/recorded-request.mjs";
import { needsCookie } from "../core/recorded-description.mjs";
import { notCoveredText } from "../core/recorded-uncovered.mjs";
import { derivedReads } from "../core/recorded-derive.mjs";
import { staleError } from "../core/recorded-drift.mjs";
import { recordedProposeWhat } from "../core/recorded-propose.mjs";
import {
  ApiProposeError,
  PROPOSALS_PER_CONNECTION,
  PROPOSE_RATE,
  checkProposal,
  proposeWhat,
  takenAs,
} from "../core/api-propose.mjs";
import { addressForAgent, ApiRequestError, buildRequest, readKey } from "../core/api-request.mjs";
import {
  BATCH_PACE_MS,
  IdempotencyKeys,
  batchCap,
  batchItemWhat,
  batchResult,
  batchSummary,
  batchWhat,
  buildBatch,
  buildRecordedBatch,
} from "../core/api-batch.mjs";
import {
  allowanceNotice,
  allowanceOffer,
  allowanceOutcome,
  coveredBy,
  allowancePath,
  writeKey,
} from "../core/api-allowance.mjs";
import { isRead, shownPath } from "../core/openapi-index.mjs";
import { ApiReplyError, parseFields, replyCap } from "../core/api-reply.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { ApiRecorder } from "../services/ApiRecorder.sys.mjs";
import { BATCH_WAIT_MAX_MS, pauseNotice } from "../core/api-rate.mjs";
import { recordStartedNotice, tokenRefusedNotice } from "../core/api-services.mjs";
import { RECORD_RATE, RECORD_STARTS, RecordAsks } from "../core/record-ask.mjs";
import {
  AGENT_PAGE_URL_MAX,
  agentUrl,
  markdownInPageLinks,
  markdownWithoutUserinfo,
  parseAgentKeys,
  shownKeys,
} from "../core/agent-keys.mjs";
import {
  clientName,
  fillFits,
  notSignedInNotice,
  notSignedInWhy,
  refusedNotice,
  offersKeep,
  sharedSignInNotice,
  shownNotice,
  staleNotice,
  staleWhy,
} from "../core/agent-prompt.mjs";
import { ctlIsCurrent, ctlVersionNotice } from "../core/ctl-version.mjs";
import {
  SAVES_PER_CONNECTION,
  SAVE_MAX_CHARS,
  SAVE_RATE,
  SAVE_TOOL,
  SaveError,
  prepareSave,
  saveWhat,
} from "../core/agent-save.mjs";
import { downloadSavedNotice, formatBytes } from "../core/agent-downloads.mjs";
import {
  AGENT_COMMANDS,
  API_HINT_COMMANDS,
  MAX_LINE_LENGTH,
  MAX_READ_CHARS,
  MAX_RETRY_AFTER,
  parseAgentRequest,
} from "../core/control.mjs";
import { ELEMENT_REPLY_CAPS } from "../core/agent-element.mjs";
import { PAGE_PARTS, readPart } from "../core/page-parts.mjs";
import { AGENTS_OFF, bookmarkletDecision } from "../core/bookmarks.mjs";
import { AgentActors } from "../actors/AgentActors.sys.mjs";
import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { AgentUi } from "../host/agent-ui.mjs";
import {
  bookmarkletPage,
  bookmarkletsNamed,
  bookmarkletsSetting,
  fetchBookmark,
  runBookmarklet,
} from "../host/bookmark-ops.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { HoverOps } from "../host/hover-ops.mjs";
import { VimmaHost } from "../host/VimmaHost.sys.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { CHANGED_TOPIC, WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { AgentAct } from "./AgentAct.sys.mjs";
import { AgentConsole } from "./AgentConsole.sys.mjs";
import { AgentDownloads } from "./AgentDownloads.sys.mjs";
import { AgentDrive } from "./AgentDrive.sys.mjs";
import { AgentGate } from "../host/AgentGate.sys.mjs";
import { AgentShot } from "./AgentShot.sys.mjs";
import { AgentError, denied, loginWaits } from "./agent-errors.mjs";
import { LoginGuard } from "../host/login-guard.mjs";
import {
  agentPrincipal,
  agentTabs,
  agentUri,
  agentWorkspace,
  describeTab,
  findAgentTab,
  forgetOwners,
  isAgentTab,
  lastTabOf,
  markedTabs,
  normalWindows,
  // Renamed: fill's handler has a local `own` (a form's own submit), which would shadow it.
  own as ownTab,
  ownerOf,
  release as releaseTab,
  sameAgentWorkspace,
  setStoredId,
  siteOfTab,
  stillAsAsked,
  tabId,
  tabTitle,
  tabUrl,
  unmark,
  used as usedTab,
} from "./agent-tabs.mjs";
import {
  cut,
  fieldOf,
  firstActing,
  jsonBytes,
  linkOf,
  payStep,
  unmarked,
  wf,
} from "./agent-steps.mjs";
import { LOAD_TIMEOUT_MS, docOf, notLoading, raisePriority, within } from "./agent-waits.mjs";
import {
  RedirectGuard,
  forgetUserSites,
  siteOfHost,
  siteOfUrl,
  startsWith,
} from "./agent-sites.mjs";
import { siteKey } from "../core/task-sites.mjs";

export { AgentError };

/** @import { ConnId, LogOutcome } from "../core/agent.mjs" */
/** @import { ApiService } from "../core/apis-file.mjs" */
/** @import { FindOutcome, FindRow } from "../core/api-agent.mjs" */
/** @import { GateWhat } from "../host/AgentGate.sys.mjs" */
/** @import { AgentArgs, AgentCommand } from "../core/control.mjs" */
/** @import { HintTarget } from "../actors/VimmaActors.sys.mjs" */
/** @import { AgentWorkspace, Tab, Win } from "./agent-tabs.mjs" */
import { allowanceKey, isConsequential, mayAllowHere } from "../core/agent-checkpoint.mjs";

/**
 * @typedef {"AppConstants" | "BrowserWindowTracker" | "clearTimeout" | "setTimeout"} LazyName
 */
const lazy = /** @type {Lazy<LazyName>} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** How long the extractor may take on a loaded page: a hostile page must not hold a read. */
const EXTRACT_TIMEOUT_MS = 30000;
/** How long a read waits for the page's outline (lean-page-reading Design 3) before going on. */
const OUTLINE_TIMEOUT_MS = 5000;
/** Room in the 1 MiB reply line for everything but the text (protocol, decision 4). */
const REPLY_OVERHEAD = 64 * 1024;

/**
 * A call's `what.write` (its body's fields as its question shows them), for a covered write's
 * notice (agent-apis behaviour 42); undefined for a `what` without one.
 * @param {object} what
 */
const writeOf = (what) => /** @type {{ write?: unknown }} */ (what).write;

const DEFAULT_MAX_READ = 200000;
/**
 * Each connection's opens of a new tab and its loads into an existing agent tab, asked or under a
 * grant, each at most `[mcp] open_per_minute` and `load_per_minute` a minute (vimma-mcp decision
 * 46): read at every call, so a changed config.toml holds from the next call.
 */
const opens = new OpenRate(() => McpHost.config?.openPerMinute ?? OPEN_RATE.max);
const loads = new LoadRate(() => McpHost.config?.loadPerMinute ?? LOAD_RATE.max);
/** Each connection's `agent-keys`: at most KEYS_RATE a minute, counted when asked (D15). */
const keyCalls = new CallRate(KEYS_RATE);
/** Each connection's `agent-show`: at most SHOW_RATE a minute, counted when asked (D7). */
const showCalls = new CallRate(SHOW_RATE);
/** Why `agent-bookmarklet` refuses a title that names no bookmarklet, or several (B16). */
const NOT_ONE_BOOKMARKLET =
  "no single bookmarklet has that title: check it is one you saved, and that no other " +
  "bookmarklet shares it";
/**
 * Each connection's `agent-bookmarklet`: at most BOOKMARKLET_RATE a minute, counted before the
 * bookmark is looked up (bookmarklets B16).
 */
const bookmarkletCalls = new CallRate(BOOKMARKLET_RATE);
/** Each connection's `agent-elements`: at most ELEMENTS_RATE a minute, counted when asked (F26). */
const elementCalls = new CallRate(ELEMENTS_RATE);
/**
 * Each connection's `agent-activate`, `agent-fill` and `agent-hover`: at most ACT_RATE a minute
 * together, counted when asked (F26; docs/specs/hover.md decision 9, security.md M67).
 */
const actCalls = new CallRate(ACT_RATE);
/** What the shared rate's refusal names. */
const ACT_CALLS = "vimma_activate, vimma_fill and vimma_hover calls";
/** Each connection's `agent-screenshot`: at most SCREENSHOT_RATE a minute, counted when asked (F21). */
const shotCalls = new CallRate(SCREENSHOT_RATE);
/** Each connection's `agent-console`: at most CONSOLE_RATE a minute, counted when asked (F26). */
const consoleCalls = new CallRate(CONSOLE_RATE);
/**
 * The API tools' rates, each service's pause and the loop breaker (agent-apis behaviours 47 to 49):
 * ApiHost's one instance, since a service's counts and pause hold across connections.
 */
const apiRates = ApiHost.rates;
/** `[mcp] api_per_minute` in force, read at every call. */
const apiPerMinute = () => McpHost.config?.apiPerMinute ?? API_RATE.max;

/**
 * The `busy` denial of an API rate, a service's pause or the loop breaker (agent-apis behaviours
 * 47 to 49). The message says the whole wait; `retryAfter` is held to the protocol's minute, so
 * an agent told to wait longer is told again when it calls back.
 * @param {ConnId} conn @param {import("../core/api-rate.mjs").ApiRefusal} refusal
 */
function apiBusy(conn, { message, retryAfter, loop }) {
  const wait = Math.min(MAX_RETRY_AFTER, Math.max(1, Math.ceil(retryAfter)));
  const e = new AgentError(
    "denied",
    message,
    "busy",
    currentCtl.has(conn) || isBuiltinConn(conn) ? wait : undefined,
  );
  e.noRetry = !!loop;
  return e;
}
/**
 * Each connection's `agent-api-propose`, at most PROPOSE_RATE a minute and
 * PROPOSALS_PER_CONNECTION in all, counted before anything is checked or asked (agent-apis
 * behaviour 22): a steered agent cannot wear the user down with questions.
 */
const proposals = new CallRate(PROPOSE_RATE);
/** @type {Map<ConnId, number>} each connection's proposals so far */
const proposalCounts = new Map();
/**
 * Each caller's `agent-api-record` starts, at most RECORD_RATE a minute and RECORD_STARTS in a
 * conversation's task or on an MCP connection, counted before anything is checked or asked, and
 * the sites whose start the user answered no in that task or connection
 * (docs/specs/recorded-apis.md behaviour 49, decision 33).
 */
const recordStarts = new CallRate(RECORD_RATE);
const recordAsks = new RecordAsks();
/**
 * Each connection's `agent-save`, at most SAVE_RATE a minute and SAVES_PER_CONNECTION in all,
 * counted before anything is checked or asked, whether then answered yes or no
 * (docs/specs/agent-export.md behaviour 12).
 */
const saves = new CallRate(SAVE_RATE);
/** @type {Map<ConnId, number>} each connection's saves so far */
const saveCounts = new Map();
/**
 * The entries each connection's own proposal wrote, as `name origin` (agent-apis behaviour 25):
 * that connection is not asked again at their first call. Forgotten with the connection.
 * @type {Map<ConnId, Set<string>>}
 */
const proposedHere = new Map();
/**
 * The services each connection's page tools have named (agent-apis behaviour 21): a page on a
 * host a service's `sites` holds names it once per connection. Forgotten with the connection.
 * @type {Map<ConnId, Set<string>>}
 */
const apiHinted = new Map();
// docs/specs/agent-apis.md decision 59: a service the user removed leaves no record behind, so
// one added again under its name is asked about as a new one.
ApiHost.onRemoved((name) => {
  for (const mine of proposedHere.values()) {
    for (const key of [...mine]) if (key.startsWith(`${name} `)) mine.delete(key);
  }
  for (const told of apiHinted.values()) told.delete(name);
  AgentGate.endApiAllowances(name);
});
// docs/specs/agent-apis.md behaviour 41: a standing write allowance ends when its service's file
// or token changes, since `m` was pressed for the service as it stood.
ApiHost.onChanged((name) => AgentGate.endWriteAllowances(name));
/**
 * Each connection's last element list of each site (agent-speed S4): what its next list of the
 * site leaves out. A connection is one conversation, so a new one gets every list in full.
 */
const listedSites = new ListedSites();
/** The longest title an `agent-elements` reply carries, in code points. */
const ELEMENTS_TITLE_MAX = 1024;
/**
 * A page's URL as a reply gives it to the agent (security.md M7, #1209): without its user name
 * and password, cut at AGENT_PAGE_URL_MAX. The tab's own URL, compared in stillAsAsked, keeps them.
 * @param {string} url
 */
const pageUrl = (url) => wf(agentUrl(url, AGENT_PAGE_URL_MAX));
/**
 * A tab's title as a reply gives it to the agent (security.md M21, #1209): for a label Firefox
 * made of a URL, the tab's URL without its user name and password; cut at `max` code points.
 * @param {Tab} tab @param {number} [max]
 */
const pageTitle = (tab, max = Infinity) => wf(cut(tabTitle(tab), max).text);
/** The longest an `agent-keys` call runs after the yes (mcp-drive D15). */
const KEYS_CALL_MS = 60000;
/**
 * How long after a step with `read` starts its read's question may still wait (lean-page-reading
 * Design 13): the step's own question, its load and the extraction stay within vimma-ctl's
 * 390 s for a call's answer, so that a step that ran is never reported as unanswered.
 */
const STEP_READ_MS = 330000;

/**
 * Whether the user is using the tab of `browser` (mcp-drive D13), or a screenshot of it is
 * being taken, which the agent's own steps must not change (mcp-forms F21).
 * @param {MozBrowser} browser
 */
const inUse = (browser) => VimmaHost.inUse(browser) || AgentShot.capturing(browser);

/**
 * The connections whose vimma-ctl is at least as new as Vimma (agent-hello's `ctl`): only they
 * get a rate refusal's `retryAfter`, which an older client's strict parser would reject.
 * @type {Set<ConnId>}
 */
const currentCtl = new Set();

/**
 * The `busy` denial of a used-up rate (issue #592): it names the limit and, to a current
 * vimma-ctl or a built-in conversation, says when the next call is allowed, so an agent does not wait for a question that
 * is not there.
 * @param {CallRate} rate @param {ConnId} conn @param {string} calls  e.g. "vimma_keys calls"
 */
function rateDenied(rate, conn, calls) {
  const { message, retryAfter } = rate.refusal(conn, Date.now(), calls);
  // A built-in conversation reads the result in this process, so it is always current.
  const wait = currentCtl.has(conn) || isBuiltinConn(conn) ? retryAfter : undefined;
  return new AgentError("denied", message, "busy", wait);
}

/**
 * The connection's state: its hello; the way to withdraw each request's waiting question
 * (`cancels`); the requests in flight (`running`); and those of them withdrawn while no question
 * waited (`withdrawn`), which ask none after (lean-page-reading Design 13: a step's read).
 * @typedef {{ agent?: { client: string, via?: string }, cancels?: Map<number, () => void>,
 *   running?: Set<number>, withdrawn?: Set<number> }} AgentConn
 */

/**
 * Ask, and wait: resolves when allowed, throws `denied` otherwise. While the question waits,
 * `agent-cancel` with the request's id `rid` can withdraw it (decision 17: MCP's
 * notifications/cancelled); the connection's `state.cancels` keeps the way to, until answered.
 * With `until`, the question is withdrawn then (a step of a call that must end by then);
 * `always`: asked even under a grant, and never granted (mcp-drive D4); `covered`: a form the
 * grant runs all the same (docs/specs/mcp-consequence.md K1, K5); `grants`: with `always` and
 * a `covered` key, `a` makes the grant when there is none and covers that key (a token
 * service's read, docs/specs/agent-apis.md behaviour 16).
 * @param {ConnId} conn @param {string} command @param {GateWhat} what
 * @param {AgentConn} state @param {number | undefined} rid @param {number} [until]
 * @param {boolean} [always] @param {true | string} [covered] @param {boolean} [grants]
 */
async function ask(
  conn,
  command,
  what,
  state,
  rid,
  until,
  always = false,
  covered = undefined,
  grants = false,
) {
  const tool = /** @type {Record<string, string>} */ (AGENT_TOOLS)[command];
  /** @type {number | null} */
  let timer = null;
  const onCancel = (/** @type {() => void} */ cancel) => {
    if (rid !== undefined) (state.cancels ??= new Map()).set(rid, cancel);
    if (until !== undefined) timer = lazy.setTimeout(cancel, Math.max(0, until - Date.now()));
  };
  try {
    const outcome = await AgentGate.request(conn, /** @type {string} */ (tool), what, {
      always,
      ...(covered === undefined ? {} : { covered }),
      ...(grants ? { grants } : {}),
      onCancel,
    });
    if (!outcome.allow) {
      // A vimma-ctl older than Vimma rejects a reason it does not know (issue #1786): it is told
      // `muted`, as before `ignored` was told apart.
      const older = outcome.reason === "ignored" && !currentCtl.has(conn) && !isBuiltinConn(conn);
      throw denied(older ? "muted" : outcome.reason);
    }
    // The user pressed the login key on the tab while the question waited (M93): the yes runs
    // nothing there.
    const asked = agentTab(conn, /** @type {{ tab?: unknown }} */ (what)?.tab);
    if (asked && LoginGuard.isOn(asked.linkedBrowser)) {
      AgentGate.note(conn, /** @type {string} */ (tool), what, "in-use");
      throw loginWaits();
    }
    if (outcome.answered) answeredSites(conn, command, what);
    return outcome;
  } finally {
    if (rid !== undefined) state.cancels?.delete(rid);
    if (timer !== null) lazy.clearTimeout(timer);
  }
}

/**
 * Whether `conn` has a grant in force.
 * @param {ConnId} conn
 */
const granted = (conn) => AgentGate.grants().some((g) => g.conn === conn);

/**
 * Whether `site` is one of the sites of `conn`'s task (docs/specs/agent-task-sites.md T2-T4): one
 * every task of it starts with, or one its grant in force holds.
 * @param {ConnId} conn @param {string} site
 */
const isTaskSite = (conn, site) =>
  startsWith(conn, site) || !!yesSites.get(conn)?.has(site) || AgentGate.hasTaskSite(conn, site);

/**
 * The sites of the addresses the user answered yes on each connection, with or without a grant
 * (agent-task-sites T3), for as long as it lasts: the user saw each of them.
 * @type {Map<ConnId, Set<string>>}
 */
const yesSites = new Map();

/**
 * The user answered a question of `conn` yes (agent-task-sites T3): the site of the address the
 * question showed joins the task's for as long as the connection lasts. Not for a
 * show or a checkpoint, whose yes is to look at a page or to send one step, nor for a site
 * question, whose `y` the gate adds by its own key; the sites of other tabs are never added, since
 * a link the page offered may have taken them anywhere.
 * @param {ConnId} conn @param {string} command @param {GateWhat} what
 */
function answeredSites(conn, command, what) {
  const w = /** @type {{ url?: unknown, pay?: unknown, submit?: unknown, newSite?: unknown }} */ (
    what
  );
  if (command === "agent-show" || w.pay || w.submit || w.newSite) return;
  const site = typeof w.url === "string" ? siteOfUrl(w.url) : "";
  if (!site) return;
  const sites = yesSites.get(conn) ?? new Set();
  sites.add(site);
  yesSites.set(conn, sites);
}

/**
 * The site of the document of a field an agent fills (agent-task-sites T5): its principal's, so
 * that an about:srcdoc or about:blank frame counts as the site whose script reads it; the tab's
 * when the frame's principal has no host.
 * @param {HintTarget} target @param {Tab} tab
 */
function frameSite(target, tab) {
  try {
    const principal = target.wg?.documentPrincipal;
    if (principal?.isContentPrincipal && principal.host) return siteOfHost(principal.host);
  } catch {
    // no principal to read: the tab's site below
  }
  return siteOfTab(tab);
}

/**
 * Asks for a call that sends what the agent wrote to `site` (agent-task-sites T5): under a
 * grant, a site outside the task's asks once, and its `y` adds the site for the rest of the
 * grant; any other call asks as `ask` does. A call that a grant let run without its question
 * (one made while it waited, or another answer's) asks for its site then, as it would have.
 * @param {ConnId} conn @param {string} command @param {GateWhat} what @param {AgentConn} state
 * @param {number | undefined} rid @param {string} site  its registrable domain, "" for none
 */
async function askAddress(conn, command, what, state, rid, site) {
  const key = siteKey(site);
  const newSite = { newSite: { site: wf(site), key } };
  const off = !!site && granted(conn) && !isTaskSite(conn, site);
  const outcome = await ask(
    conn,
    command,
    off ? { ...what, ...newSite } : what,
    state,
    rid,
    undefined,
    off,
    off ? key : undefined,
  );
  if (!off && site && outcome.grant && !outcome.answered && !isTaskSite(conn, site)) {
    return ask(conn, command, { ...what, ...newSite }, state, rid, undefined, true, key);
  }
  return outcome;
}

/**
 * What a show's or a payment's question says of `tab`'s page (agent-task-sites T7): under a
 * grant, that it is on a site the task has not used; and whether it asks for a password or a
 * payment card.
 * @param {ConnId} conn @param {Tab} tab
 * @returns {Promise<{ offTask?: true, secrets?: { password: boolean, card: boolean } }>}
 */
async function pageFacts(conn, tab) {
  const site = siteOfTab(tab);
  const secrets = await AgentAct.secretFields(tab.linkedBrowser);
  return {
    ...(site && granted(conn) && !isTaskSite(conn, site)
      ? { offTask: /** @type {true} */ (true) }
      : {}),
    ...(secrets.password || secrets.card ? { secrets } : {}),
  };
}

/**
 * The element list of `tab`'s page as `agent-elements` makes it (mcp-forms F2-F7; security.md
 * M25, M31), for that command and for a step asked with `elements` (issue #584), so both are
 * one code path. `still` runs once the list is made and throws when the tab is no longer as
 * asked (M8); only after it do the labels become the connection's (M25), and the list the
 * connection's last of the page's site, which its next list of the site leaves out the lines of
 * (agent-speed S4), unless `full`. `filters` are the list's `query` and `kinds` (builtin-agent B2).
 * @param {ConnId} conn @param {Tab} tab @param {() => void} still
 * @param {ListOptions} [options]
 * @returns {Promise<{ elements: string, dropped: number, repeated?: string[] }
 *   | { refused: string }>}
 */
async function pageElements(conn, tab, still, { query, kinds, hrefs, full = false } = {}) {
  // Where the page is scrolled before the list is made: labels are drawn on a screenshot only
  // while it has not moved since (F20).
  const scroll = await VimmaActors.scrollPosition(tab.linkedBrowser);
  let listed;
  try {
    listed = await AgentAct.elements(tab, {
      query,
      kinds,
      hrefs,
      seen: (site) => (full ? undefined : listedSites.get(conn, site)),
    });
  } catch (e) {
    // Fixed text: an error's message could carry the page's words past the untrusted header.
    console.error("vimma agent-elements:", e);
    listed = { refused: "Vimma could not list this page's elements" };
  }
  if ("refused" in listed) return listed;
  still();
  AgentDrive.remember(conn, tab.linkedBrowser, listed.labels, "elements", scroll);
  if (listed.site) listedSites.set(conn, listed.site, listed.lines);
  return {
    elements: listed.elements,
    dropped: listed.dropped,
    ...(listed.repeated.length ? { repeated: listed.repeated } : {}),
  };
}

/**
 * An element list's options: its filters (builtin-agent B2), whether its links keep their hrefs
 * (lean-page-reading Design 12; kept unless false) and whether to give every line (agent-speed
 * S4).
 * @typedef {{ query?: string, kinds?: string[], hrefs?: boolean, full?: boolean }} ListOptions
 */

/**
 * Takes a slot of the connection's `agent-elements` rate for a step asked with `elements`
 * (issue #584; mcp-forms F26): counted when asked, as a list of its own, so returning the list
 * with a step is no way past the rate. Refused as `busy` before anything else of the step.
 * @param {ConnId} conn @param {string} tool @param {GateWhat} what
 */
function takeListSlot(conn, tool, what) {
  if (elementCalls.take(conn, Date.now())) return;
  AgentGate.note(conn, tool, what, "busy");
  throw rateDenied(elementCalls, conn, "vimma_elements calls");
}

/**
 * A step's element list, asked with `elements` (issue #584): the page in `tab` after the step,
 * once `ready` says it is, listed as `agent-elements` lists it, with the tab's URL and title as
 * they were at the last check that it is still the agent's (M8); or, with that URL and title,
 * why there is no list, in STEP_UNLISTED's words: `loading`, `changed` (the page's URL changed
 * while it was listed), `error` (the load ended on Firefox's error page, named in `loadError`;
 * issue #643) or `failed`. A tab that left the agent workspace or closed meanwhile is a
 * `failed` refusal that says nothing of its page, noted in `:mcp log` (M23).
 * @param {ConnId} conn @param {string} tool @param {GateWhat} what  the step's, for the log
 * @param {AgentWorkspace} agent @param {Win} win @param {Tab} tab
 * @param {() => Promise<boolean>} ready @param {ListOptions} filters  the step's `query`, `kinds` and `hrefs`
 * @returns {Promise<{ url: string, title: string }
 *   & ({ elements: string, dropped: number, repeated?: string[] }
 *     | { unlisted: string, loadError?: string })>}
 */
async function stepList(conn, tool, what, agent, win, tab, ready, filters) {
  /** The tab's page now, after checking that it is still an agent tab; or the refusal. */
  const page = () => {
    const still =
      sameAgentWorkspace(agent, conn) && !win.closed && isAgentTab(win, tab, agent, conn);
    if (!still) {
      AgentGate.note(conn, tool, what, "stopped", "changed");
      throw new AgentError("failed", "the tab left the agent workspace before its page was listed");
    }
    return {
      url: pageUrl(tabUrl(tab)),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
    };
  };
  if (!(await ready())) return { ...page(), unlisted: "loading" };
  const before = page();
  const loadError = AgentAct.loadError(tab.linkedBrowser);
  if (loadError) {
    AgentGate.note(conn, tool, what, "failed", "not loaded");
    return { ...before, unlisted: "error", loadError };
  }
  const url = tabUrl(tab);
  /** @type {{ url: string, title: string } | null} */
  let after = null;
  let moved = false;
  const listed = await pageElements(
    conn,
    tab,
    () => {
      after = page();
      if (tabUrl(tab) !== url) {
        moved = true;
        throw new Error("moved");
      }
    },
    filters,
  ).catch((e) => {
    if (moved) return null;
    throw e;
  });
  if (!listed) return { ...(after ?? before), unlisted: "changed" };
  if ("refused" in listed) {
    AgentGate.note(conn, tool, what, "failed", "unlisted");
    return { ...page(), unlisted: "failed" };
  }
  return { .../** @type {{ url: string, title: string }} */ (after ?? before), ...listed };
}

/**
 * A step's read, asked with `read` (lean-page-reading Design 13; security.md M7, M8): once
 * `ready` says the page the step left `tab` on is ready, its overview, made by `agent-read`
 * itself, so that it asks its own question naming that page, or runs under the grant, exactly as
 * `vimma_read_page` would. It starts only once the step's own question was answered and its work
 * done, so it never outruns a checkpoint. Or why there is none, in STEP_UNREAD's words:
 * `loading`, `error` (Firefox's error page, named in `loadError`), `denied` (the read's question
 * was answered no or not at all; the step stands), `changed` (the page moved on while the read
 * was asked or made) or `failed`. A tab that left the agent workspace meanwhile is a `failed`
 * refusal that says nothing of its page, as for a step's list (M23). The read's question is
 * withdrawn at `until`, the step's call's end (STEP_READ_MS), and a call the agent withdrew
 * before it asks none.
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {string} tool @param {GateWhat} what  the step's, for the log
 * @param {AgentWorkspace} agent @param {Win} win @param {Tab} tab
 * @param {() => Promise<boolean>} ready @param {number} until
 */
async function stepRead(conn, state, rid, tool, what, agent, win, tab, ready, until) {
  const still = () => {
    if (!(sameAgentWorkspace(agent, conn) && !win.closed && isAgentTab(win, tab, agent, conn))) {
      AgentGate.note(conn, tool, what, "stopped", "changed");
      throw new AgentError("failed", "the tab left the agent workspace before its page was read");
    }
  };
  const isReady = await ready();
  still();
  if (!isReady) return { unread: "loading" };
  const loadError = AgentAct.loadError(tab.linkedBrowser);
  if (loadError) return { unread: "error", loadError };
  // A call the agent withdrew ends whole, as any call it withdraws, and asks nothing more.
  if (rid !== undefined && state.withdrawn?.has(rid)) throw denied("cancelled");
  if (Date.now() >= until) return { unread: "denied" };
  try {
    const read = await COMMANDS["agent-read"](
      conn,
      state,
      { tab: tabId(tab), overview: true },
      rid,
      until,
    );
    return { read };
  } catch (e) {
    if (e instanceof AgentError && e.reason === "cancelled") {
      // Withdrawn at `until`: unanswered in the call's time, which the step's own result keeps.
      if (Date.now() >= until && !state.withdrawn?.has(/** @type {number} */ (rid))) {
        return { unread: "denied" };
      }
      throw e;
    }
    if (e instanceof AgentError && e.code === "denied") {
      // A queue too full to ask is no answer of the user's (`busy`): the read could not be made.
      if (e.reason === "busy") return { unread: "failed" };
      return { unread: e.reason === "changed" ? "changed" : "denied" };
    }
    // The step ran whatever the read met (a page the extractor cannot answer for, say): it is
    // said as done, with fixed words for the read, never the error's, which may hold the page's.
    if (!(e instanceof AgentError)) console.error("vimma step read:", e);
    return { unread: "failed" };
  }
}

/**
 * The release of a raise of the agent tab an agent names by `id`, or null when it names none
 * that `conn` may see: a command that refuses it then runs as it would.
 * @param {ConnId} conn @param {unknown} id
 */
function raiseNamedTab(conn, id) {
  if (typeof id !== "string") return null;
  let found;
  try {
    found = agentTabs(agentWorkspace(conn), conn).find(({ tab }) => tabId(tab) === id);
  } catch {
    return null;
  }
  return found ? raisePriority(found.tab.linkedBrowser) : null;
}

/**
 * A tab's page, ready (AgentAct.ready: loaded, or past its DOMContentLoaded and quiet a moment;
 * issue #579): a lazy tab (restored, or unloaded under memory pressure) gets its browser and
 * loads `url` in the background first (spec B2). Never selected, never shown.
 * @param {Win} win @param {Tab} tab @param {string} url @param {number} userContextId
 */
async function loadedPage(win, tab, url, userContextId) {
  const browser = tab.linkedBrowser;
  if (!tab.linkedPanel) win.gBrowser.insertBrowser(tab);
  if (tab.hasAttribute("pending") || !browser.browsingContext?.currentWindowGlobal) {
    browser.loadURI(agentUri(url), { triggeringPrincipal: agentPrincipal(userContextId) });
  }
  const ready = await AgentAct.ready(
    browser,
    (wg) => !tab.hasAttribute("pending") && !wg.isInitialDocument,
    Date.now() + LOAD_TIMEOUT_MS,
  );
  const wg = browser.browsingContext?.currentWindowGlobal;
  if (!ready || !wg) throw new AgentError("failed", "the page did not load in time");
  return wg;
}

/** The clients (name and vimma-ctl version) told about once this session. */
const ctlNoticed = new Set();

/**
 * The rest of a proposal that names a service in force for this agent (docs/specs/agent-apis.md
 * behaviours 37 and 55, decision 48), after the question of any command for an agent without a
 * grant: refused as taken when it adds nothing, refused with the description's tags above 100
 * operations or for an entry that keeps none, and otherwise asked every time, under any grant,
 * with `t` and `n` alone (a checkpoint), showing the operations it adds, what the service may do
 * and the purpose. After `t` the widened service is in force for this connection alone, as a try
 * is; `:api keep` writes it.
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {import("../core/api-propose.mjs").Proposal} proposal
 * @param {Record<string, unknown>} before  the question asked before, for the log
 * @returns {Promise<{ widened: string, operations: number, tried?: undefined,
 *   added?: undefined }>}
 */
async function widenService(conn, state, rid, proposal, before) {
  const tool = "vimma_api_propose";
  const prepared = await ApiHost.prepareWidening(proposal, conn);
  refuseProposal(conn, before);
  if ("taken" in prepared) {
    AgentGate.note(conn, tool, before, "stopped", "not asked");
    throw new AgentError("invalid-args", prepared.taken);
  }
  if ("error" in prepared) {
    AgentGate.note(conn, tool, before, "stopped", "not asked");
    throw new AgentError("failed", prepared.error);
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed; nothing was asked");
  }
  const what = proposeWhat(proposal, {
    lifetime: isBuiltinConn(conn) ? "conversation" : "connection",
    widen: prepared.widen,
    access: prepared.access,
  });
  const outcome = await ask(conn, "agent-api-propose", what, state, rid, undefined, true);
  refuseProposal(conn, what);
  // Decision 48: only `t` answers a widening (the gate refuses `k` there too).
  if (outcome.choice !== "try") {
    AgentGate.note(conn, tool, what, "stopped", "no answer");
    throw new AgentError("failed", "the user did not answer whether to try it");
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed; nothing was tried");
  }
  const done = ApiHost.tryWidening(proposal, prepared, conn, state.agent?.client ?? "an agent");
  if ("error" in done) {
    AgentGate.note(conn, tool, what, "stopped", "not tried");
    throw new AgentError("failed", done.error);
  }
  AgentGate.note(conn, tool, what, "tried");
  // Behaviour 25: the question showed base whole, so this connection is not asked again at the
  // service's first call.
  let mine = proposedHere.get(conn);
  if (!mine) proposedHere.set(conn, (mine = new Set()));
  mine.add(`${proposal.name} ${proposal.origin}`);
  return { widened: proposal.name, operations: done.operations };
}

/**
 * What `agent-api-propose` returns (agent-apis behaviours 24, 31 and 55): the name added, tried or
 * widened, its operations, and for a recording (recorded-apis behaviours 18 and 44) the marker
 * and whose sign-in its calls use.
 * @typedef {{ tried?: string, added?: string, widened?: string, operations: number,
 *   recorded?: true, sign_in?: "workspace" | "conversation" | "shared" }} ProposeOutcome
 */

/** The day's cap of a recorded service's reads in force (recorded-apis behaviours 33 to 35). */
const recordedReadsPerDay = () => McpHost.config?.recordedReadsPerDay ?? 1000;
/** The day's cap of a recorded service's writes in force (behaviours 33 to 35). */
const recordedWritesPerDay = () => McpHost.config?.recordedWritesPerDay ?? 200;

/**
 * What the read Vimma makes for a derived value of the write `forId` needs of its caller
 * (docs/specs/recorded-apis.md behaviour 27, decision 12): it counts as a read of `conn` towards
 * the rates (agent-apis behaviour 47) and the day's cap of reads, and it is a `:mcp log` row of
 * Vimma's own; its reply goes to no agent (ApiHost.call).
 * @param {ConnId} conn @param {ApiService} service @param {string} forId
 * @returns {import("../services/ApiHost.sys.mjs").DerivedRead}
 */
function ownRead(conn, service, forId) {
  return {
    cap: recordedReadsPerDay,
    take: () => {
      const kind = service.proposed ? "proposed-read" : "read";
      const taken = apiRates.take(kind, conn, service, Date.now(), apiPerMinute());
      return "slot" in taken ? { release: () => apiRates.release(taken.slot) } : { refusal: taken };
    },
    note: (request, outcome, why) =>
      AgentGate.note(conn, "vimma_api_call", derivedReadWhat(request, forId), outcome, why),
  };
}

/**
 * Whether the reads a call's derived values need would pass the day's cap of reads (behaviours
 * 27 and 33), checked before anything is asked as the call's own cap is, with `own` reads of the
 * call itself counted beside them; null when they fit.
 * @param {string} name
 * @param {readonly Readonly<import("../core/api-request.mjs").ApiRequest>[]} requests
 * @param {number} [own]
 */
function derivedReadsOver(name, requests, own = 0) {
  // A parameter's read and a header's are made apart, also when they are the same (behaviour 63).
  const n = requests.reduce(
    (sum, r) =>
      sum +
      derivedReads(r.recorded?.derived ?? []).length +
      derivedReads(r.recorded?.pending ?? []).length,
    0,
  );
  return n ? ApiHost.recordedOver(name, "read", recordedReadsPerDay(), n + own) : null;
}

/**
 * How a recorded call is counted towards agent-apis behaviour 47's rates so far: as a read until
 * its operation says it writes, then as a write (or a batch's writes), once.
 * @typedef {{ kind: "read" | "write", slot: import("../core/api-rate.mjs").ApiSlot }} Rated
 */

/**
 * Counts a recorded write (or a batch's `n`) towards the write rate in place of the read it was
 * counted as (agent-apis behaviour 47); already a write, it is left as it is.
 * @param {ConnId} conn @param {ApiService} service @param {Rated} rated @param {number} n
 * @param {(refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError} busy
 * @returns {Rated}
 */
function rateAsWrite(conn, service, rated, n, busy) {
  if (rated.kind === "write") return rated;
  apiRates.release(rated.slot);
  const taken = apiRates.take("write", conn, service, Date.now(), apiPerMinute(), n);
  if (!("slot" in taken)) throw busy(taken);
  return { kind: "write", slot: taken.slot };
}

/**
 * The container a recorded service's call is made in, by its words (recorded-apis behaviours 24
 * and 43, decision 25): the agent workspace's own for an MCP agent, and for a conversation while
 * the service's file says `shared_sign_in = true`; else the conversation's own, NO_CONTAINER
 * (none) when it has none yet, which holds no cookie. It is never made here: a call sends
 * nothing from a container that holds no cookie for the site.
 * @param {ConnId} conn @param {ApiService} service
 * @returns {{ signIn: "conversation" | "workspace", userContextId: number }}
 */
function recordedContainer(conn, service) {
  const signIn = signInContainer(service, { conversation: isBuiltinConn(conn) });
  const shared = WorkspaceStore.agent?.userContextId;
  if (signIn === "workspace") {
    if (typeof shared !== "number" || shared <= 0) {
      throw new AgentError("failed", "there is no agent workspace in Vimma (containers off?)");
    }
    return { signIn, userContextId: shared };
  }
  return { signIn, userContextId: agentWorkspace(conn).userContextId };
}

/**
 * The one sign-in question of each recorded service that waits (docs/specs/recorded-apis.md
 * behaviour 41), by the service's name: its answer as the line it wrote, `unanswered` for a
 * question that ended without one (a stop, a timeout), `changed` when the file changed while it
 * waited, `failed` when the line could not be written.
 * @type {Map<string, Promise<"yes" | "no" | "unanswered" | "changed" | "failed">>}
 */
const signInAsks = new Map();

/**
 * Each conversation's task's marks (recorded-apis behaviours 41 and 44): the services whose
 * sign-in question ended unanswered in that task, which it does not ask again, and those whose
 * notice it showed, once a task.
 * @type {Map<ConnId, { task: number, unanswered: Set<string>, told: Set<string> }>}
 */
const signInTasks = new Map();

/** `conn`'s marks for the task it runs now. @param {ConnId} conn */
function taskMarks(conn) {
  const task = AgentGate.taskNumber(conn);
  let marks = signInTasks.get(conn);
  if (!marks || marks.task !== task) {
    marks = { task, unanswered: new Set(), told: new Set() };
    signInTasks.set(conn, marks);
  }
  return marks;
}

/**
 * Behaviour 44's notice, in Vimma's own interface only and once for each task: the
 * conversation is not signed in on the site, and the two remedies. It names `shared_sign_in`,
 * so it never reaches a tool result or a model.
 * @param {ConnId} conn @param {ApiService} service
 */
function tellNotSignedIn(conn, service) {
  const marks = taskMarks(conn);
  if (marks.told.has(service.name)) return;
  marks.told.add(service.name);
  AgentGate.notify(notSignedInNotice(service.name, service.site));
}

/**
 * Behaviour 41's question for `service`, raised by `request` (one read or write, or every
 * request of a batch, so that the question says how many a `y` lets through): asked under any
 * grant with `y` and `n` only, a checkpoint that waits while the
 * conversation's task runs. `y` writes `shared_sign_in = true` and `n` writes `false`, each
 * only while the file is as it was when asked; the gate shows the notice of each. At most one
 * waits for a service: another call that would raise it waits for that answer, and is
 * withdrawn by its own stop.
 * The answer's notice is shown here, once the line is written, so that it says what the file
 * holds.
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {ApiService} service @param {Parameters<typeof signInWhat>[1]} request
 * @param {number} rev  the service's revision when `service` was read
 * @returns {Promise<"yes" | "no" | "unanswered" | "changed" | "failed" | "withdrawn">}
 */
async function askSignIn(conn, state, rid, service, request, rev) {
  const name = service.name;
  const waiting = signInAsks.get(name);
  if (!waiting) {
    /** @param {boolean} on */
    const write = async (on) => {
      const r = await ApiHost.setSharedSignIn(name, on, { rev });
      if ("error" in r) {
        AgentGate.notify(
          r.changed
            ? `${name}: the file changed while the question waited; nothing was written`
            : `${name}: the answer could not be kept; nothing was written`,
        );
        return r.changed ? "changed" : "failed";
      }
      AgentGate.notify(sharedSignInNotice(name, r.site, on));
      return on ? "yes" : "no";
    };
    const asked = (async () => {
      try {
        await ask(
          conn,
          "agent-api-call",
          signInWhat(service, request),
          state,
          rid,
          undefined,
          true,
        );
      } catch (e) {
        if (!(e instanceof AgentError)) throw e;
        return e.reason === "user" ? write(false) : "unanswered";
      }
      return write(true);
    })();
    signInAsks.set(name, asked);
    try {
      return await asked;
    } finally {
      if (signInAsks.get(name) === asked) signInAsks.delete(name);
    }
  }
  // A call that waits for another's question: its own stop withdraws it.
  /** @type {Promise<"withdrawn">} */
  const withdrawn = new Promise((resolve) => {
    if (rid !== undefined) (state.cancels ??= new Map()).set(rid, () => resolve("withdrawn"));
  });
  try {
    return await Promise.race([waiting, withdrawn]);
  } finally {
    if (rid !== undefined) state.cancels?.delete(rid);
  }
}

/**
 * How many of a recorded service's operations in force are marked stale (recorded-apis behaviour
 * 29); 0 when its description cannot be read, which its calls say themselves. Read through
 * ApiHost.recordedCall, which loads the marks kept in the profile, so that the first find after
 * a restart counts them too.
 * @param {ApiService} service @param {ConnId} conn
 */
async function staleInForce(service, conn) {
  const rc = await ApiHost.recordedCall(service.name, conn);
  if ("error" in rc) return 0;
  return (service.only ?? []).filter((id) => ApiHost.isStale(service.name, rc.description, id))
    .length;
}

/** Why a recorded call was refused, in a few words of its notice (behaviour 24). */
const OFF_WHY = "you turned it off (:api)";
const UNREAD_WHY = "its recording could not be read";
const ARGS_WHY = "the agent's arguments do not fit the operation";
const PENDING_WHY = "it needs a value Vimma reads from the site only under a grant";
/** @param {string} name */
const readsOnlyWhy = (name) => `it reads only until you keep it (:api keep ${name})`;

/**
 * The operations whose stale mark the user was told of, by the description they were marked
 * under (behaviour 29): two calls sent before either reply marked the operation each come back
 * stale, and the mark is said once. A new recording is a new description, so its marks are said
 * again.
 * @type {WeakMap<object, Set<string>>}
 */
const staleTold = new WeakMap();

/**
 * The notice of an operation's stale mark, once for its description.
 * @param {ApiService} service @param {object} description
 * @param {{ id: string, method: string, path: string }} op
 */
function tellStale(service, description, op) {
  const told = staleTold.get(description) ?? new Set();
  staleTold.set(description, told);
  if (told.has(op.id)) return;
  told.add(op.id);
  AgentGate.notify(staleNotice(service.name, service.site ?? "", op.method, op.path));
}

/**
 * The refusal of a recorded call or batch before anything is sent (recorded-apis behaviour 24):
 * M1's question first for an agent without a grant (RA8), so that it learns nothing of the
 * recording before the user answers; then the tool error. The user is told the call was not
 * made, where, and `why`: under a grant by the gate's notice of the call, which reads the
 * reason in its `what`; after an answer by a notice of its own, since no notice of the gate
 * follows a yes, and in a conversation by its transcript's line.
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {ApiService} service
 * @returns {(code: string, message: string, why: string) => Promise<never>}
 */
function recordedRefusal(conn, state, rid, service) {
  return async (code, message, why) => {
    const what = {
      service: service.name,
      detail: service.name,
      host: service.site ?? "",
      refused: why,
    };
    const outcome = await ask(conn, "agent-api-call", what, state, rid);
    // A conversation's transcript has the line already (docs/specs/builtin-agent.md Behaviour 12).
    if (outcome.answered && !isBuiltinConn(conn)) AgentGate.notify(refusedNotice(what));
    throw new AgentError(code, message);
  };
}

/**
 * A call of a recorded service, a read or a single write (docs/specs/recorded-apis.md behaviours
 * 22 to 29, 31, 33 and 36 to 40, decisions 9, 11, 14, 21 to 24 and 26; security RA9 to RA11, M87
 * to M89). Every check that does not depend on a container comes first (behaviour 24, step 1):
 * the operation in `only` or in this agent's try, which reads only, its arguments and the
 * path-argument checks and `write` (buildRecordedRequest), the stale mark, the day's cap (of the
 * reads its derived values need too) and the rates; then the call's container and its
 * cookie for the site (steps 2 and 3). For an agent without a grant, a check that fails is said
 * after the question every command asks it (M1, RA8), so that it learns nothing of the recording
 * first; the day's cap is `busy` before anything is asked. A read then asks as any command does:
 * under a grant nothing (decision 26), without one the question that names the call's sign-in
 * and an old description's age. A write asks every time, unless a standing allowance covers it
 * (behaviours 36 to 40). ApiHost.call checks the mark, the cap and the cookie again after every
 * wait, sends the call with the container's session (a write at the pace of one a second), and
 * reads the reply for drift.
 * @param {ConnId} conn @param {AgentConn} state
 * @param {{ service: string, operation: string, args?: Record<string, unknown>,
 *   body?: Record<string, unknown> | Record<string, unknown>[], fields?: string[], max_chars?: number, save_as?: string }} args
 * @param {number | undefined} rid
 * @param {{ service: ApiService, rev: number, rated: Rated,
 *   busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError }} call  `rev`: the
 *   service's revision when `service` was read, before any wait; `rated`: how the call is
 *   counted towards the rates so far
 * @returns {Promise<import("../services/ApiHost.sys.mjs").CallResult>}
 */
async function recordedCall(conn, state, args, rid, { service, rev, busy, rated }) {
  const name = service.name;
  const refuse = recordedRefusal(conn, state, rid, service);
  const tried = ApiHost.isTried(name, conn);
  const rc = await ApiHost.recordedCall(name, conn);
  if (ApiHost.isOff(name)) return refuse("failed", offApi(name), OFF_WHY);
  if ("error" in rc) return refuse("failed", `${name}: ${rc.error}`, UNREAD_WHY);
  let maxChars;
  try {
    parseFields(args.fields);
    maxChars = replyCap(service.maxChars, args.max_chars);
  } catch (e) {
    if (e instanceof ApiReplyError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  if (args.save_as !== undefined) {
    return refuse(
      "invalid-args",
      `save_as saves a published API's reply; ${name} was recorded from its site: call it ` +
        "without save_as, with fields to keep the reply small",
      ARGS_WHY,
    );
  }
  const op = (service.only ?? []).includes(args.operation)
    ? rc.index.operations.find((o) => o.id === args.operation)
    : undefined;
  // agent-apis behaviour 31: a try reads only; behaviour 19: so does an operation that only a
  // widening this agent tries adds, until the user keeps it.
  if (op && !isRead(op) && tried) {
    return refuse("invalid-args", triedReadsOnly(name, op.id), readsOnlyWhy(name));
  }
  if (op && !isRead(op) && ApiHost.outsideKept(name, op.id)) {
    return refuse("invalid-args", widenedReadsOnly(name, op.id), readsOnlyWhy(name));
  }
  /** @type {Readonly<import("../core/api-request.mjs").ApiRequest>} */
  let request;
  try {
    request = recordedRequest(service, rc.index, args);
    // M89: a write whose question could not show every field of its body is refused here,
    // before the sign-in question of behaviour 41 could be asked for a call never sent.
    if (!request.read) callWhat(request);
  } catch (e) {
    if (e instanceof ApiRequestError || e instanceof ApiAgentError) {
      return refuse("invalid-args", e.message, ARGS_WHY);
    }
    throw e;
  }
  // Behaviour 63: a derived parameter the agent left out is fetched only under a grant, since
  // the read would come before any question; without one the call is refused as a wrong
  // argument is, after M1's question (RA8).
  if (request.recorded?.pending?.length && !granted(conn)) {
    return refuse("invalid-args", pendingRefusal(request), PENDING_WHY);
  }
  const entry = /** @type {import("../core/openapi-index.mjs").Operation} */ (op);
  // agent-apis behaviour 47: a write has its own count.
  const rate = request.read ? rated : rateAsWrite(conn, service, rated, 1, busy);
  // Behaviour 29, RA11: a stale operation is refused before anything is asked or sent, and a
  // standing allowance for it ends (behaviour 39), whoever's call marked it.
  if (ApiHost.isStale(name, rc.description, entry.id)) {
    if (!request.read) AgentGate.endWrite(conn, writeKey(service, entry.id));
    return refuse("failed", staleError(name, entry.id), staleWhy(name, entry.method, entry.path));
  }
  // Behaviour 33, RA10: over the day's cap of the call's kind, `busy` with the time it frees.
  // The cap in force is read again at each check, so that a lowered one denies a call that
  // waited (behaviour 35).
  const cap = request.read ? recordedReadsPerDay : recordedWritesPerDay;
  const over =
    ApiHost.recordedOver(name, request.read ? "read" : "write", cap()) ??
    derivedReadsOver(name, [request], request.read ? 1 : 0);
  if (over) throw busy(over);
  // agent-apis behaviour 49, step 1 of behaviour 24: the fourth read of the same bytes in a
  // minute is refused before anything is asked; a read that is then not sent is taken back.
  const same = request.read ? apiRates.sameRead(conn, service, readKey(request), Date.now()) : null;
  if (same && !("release" in same)) throw busy(same);
  try {
    return await recordedSend(conn, state, args, rid, {
      service,
      rev,
      busy,
      request,
      entry,
      rc,
      cap,
      maxChars,
      tried,
      refuse,
      same,
      rated: rate,
    });
  } catch (e) {
    same?.release();
    throw e;
  }
}

/**
 * A recorded call's request (behaviour 23), built with the values its file keeps or its try
 * holds (behaviour 61), and with the values Vimma fetched for the derived parameters the agent
 * left out (behaviour 63), when there are any.
 * @param {ApiService} service @param {import("../core/openapi-index.mjs").ApiIndex} index
 * @param {{ operation: unknown, args?: unknown, body?: unknown }} call
 * @param {ReadonlyMap<string, string>} [fetched]
 * @throws {ApiRequestError}
 */
function recordedRequest(service, index, call, fetched) {
  return buildRecordedRequest(
    {
      name: service.name,
      only: service.only,
      write: service.write,
      site: service.site ?? "",
      headers: service.headers,
      defaults: service.defaults ?? [],
    },
    index,
    call.operation,
    { args: call.args, body: call.body, ...(fetched ? { fetched } : {}) },
  );
}

/**
 * The request of a recorded call or of a batch's item with the values of its derived parameters
 * fetched (behaviour 63, decision 41), under the caller's grant, in the call's container, after
 * its sign-in check and before its question, so that the question shows the request whole; the
 * fetched values are held to every check of an agent's argument as the request is built again.
 * A request with no pending parameter is returned as it is. A value that cannot be fetched, the
 * day's cap or the rates of the read it needs, and a change of the service end the call with
 * nothing sent.
 * @param {ConnId} conn @param {ApiService} service
 * @param {{ index: import("../core/openapi-index.mjs").ApiIndex,
 *   description: import("../core/recorded-description.mjs").RecordedDescription }} rc
 * @param {{ operation: unknown, args?: unknown, body?: unknown }} call
 * @param {Readonly<import("../core/api-request.mjs").ApiRequest>} request
 * @param {{ entry: import("../core/openapi-index.mjs").Operation, userContextId: number,
 *   signIn: "conversation" | "workspace", cap: () => number,
 *   busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError }} how
 * @returns {Promise<Readonly<import("../core/api-request.mjs").ApiRequest>>}
 */
async function withFetched(conn, service, rc, call, request, how) {
  if (!request.recorded?.pending?.length) return request;
  // The grant is read again before each fetch: a batch fetches item by item, and a revoke
  // between them stops the next read (behaviour 63).
  if (!granted(conn)) throw new AgentError("denied", `${service.name}: the grant ended`, "changed");
  const got = await ApiHost.fetchParams(request, {
    asked: service,
    owner: conn,
    allowed: () => granted(conn),
    userContextId: how.userContextId,
    recorded: {
      operation: how.entry,
      description: rc.description,
      signIn: how.signIn,
      cap: how.cap,
      ownRead: ownRead(conn, service, how.entry.id),
    },
  });
  if (!("fetched" in got)) {
    if ("refusal" in got && got.refusal) throw how.busy(got.refusal);
    if (got.net === "paused") {
      throw how.busy(
        apiRates.paused(conn, service, Date.now()) ?? {
          message: "error" in got ? got.error : "",
          retryAfter: 1,
        },
      );
    }
    if (got.net === "changed") {
      const why = "error" in got ? got.error : `${service.name} changed; nothing was sent`;
      throw new AgentError("denied", why, "changed");
    }
    throw new AgentError(
      "failed",
      "error" in got ? got.error : `${service.name}: nothing was sent`,
    );
  }
  try {
    return recordedRequest(service, rc.index, call, got.fetched);
  } catch (e) {
    // A fetched value that fails a check of an agent's argument (behaviour 23).
    if (e instanceof ApiRequestError) throw new AgentError("failed", e.message);
    throw e;
  }
}

/**
 * Steps 2 and 3 of recorded-apis behaviour 24, for a call or a batch that passed every check of
 * step 1: the call's container, and its cookie for the site, with the sign-in question of
 * behaviour 41 in the refusal's place when it is due. A write's standing allowance ends with that
 * refusal (behaviour 39), under `key`. A service whose recording sent no cookie needs none
 * (decision 57), so its call is never refused for none and never asks.
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {{ service: ApiService, rev: number, tried: boolean,
 *   request: Parameters<typeof signInWhat>[1], key: string | null,
 *   description: import("../core/recorded-description.mjs").RecordedDescription,
 *   refuse: (code: string, message: string, why: string) => Promise<never> }} call  `request`:
 *   what the question would show (a call's request, or every request of a batch)
 * @returns {Promise<ReturnType<typeof recordedContainer> | "again">}  "again": the user's yes
 *   wrote the line, and the call starts again at step 1
 */
async function recordedSignIn(
  conn,
  state,
  rid,
  { service, rev, tried, request, key, description, refuse },
) {
  const name = service.name;
  /** @type {ReturnType<typeof recordedContainer>} */
  let container;
  try {
    container = recordedContainer(conn, service);
  } catch (e) {
    if (e instanceof AgentError) return refuse(e.code, e.message, e.message);
    throw e;
  }
  const { signIn } = container;
  const site = /** @type {string} */ (service.site);
  if (!needsCookie(description) || ApiHost.hasSiteCookie(site, container.userContextId)) {
    return container;
  }
  if (key) AgentGate.endWrite(conn, key);
  const conversation = isBuiltinConn(conn);
  // Behaviours 41 and 44: a conversation's call of a kept service whose file has no
  // `shared_sign_in` line may ask whether the service may use the agent workspace's sign-in,
  // when that container holds a cookie for the site, once a service.
  if (!conversation || tried || service.sharedSignIn !== null) {
    return refuse("failed", noSiteCookie(signIn), notSignedInWhy(signIn, site));
  }
  const shared = WorkspaceStore.agent?.userContextId ?? 0;
  // This task's marks, taken before the question waits, so that an unanswered end marks the
  // task that asked and not one that started meanwhile.
  const marks = taskMarks(conn);
  const due =
    !marks.unanswered.has(name) &&
    signInAskDue(service, {
      conversation,
      tried,
      ownCookie: false,
      workspaceCookie: ApiHost.hasSiteCookie(site, shared),
    });
  if (!due) {
    tellNotSignedIn(conn, service);
    return refuse("failed", noSiteCookie(signIn), notSignedInWhy(signIn, site));
  }
  const answer = await askSignIn(conn, state, rid, service, request, rev);
  if (answer === "yes") return "again";
  if (answer === "changed") {
    throw new AgentError("denied", `${name} changed while the user was asked`, "changed");
  }
  if (answer === "withdrawn") throw denied("cancelled");
  if (answer === "failed") {
    throw new AgentError("failed", `the user's answer for ${name} could not be kept`);
  }
  if (answer === "unanswered") {
    marks.unanswered.add(name);
    tellNotSignedIn(conn, service);
  }
  throw new AgentError("failed", noSiteCookie(signIn));
}

/**
 * Steps 2 to 5 of recorded-apis behaviour 24 for a call that passed every check of step 1
 * (recordedCall): the call's container and its cookie, the sign-in question of behaviour 41 in
 * its place when it is due, the call's own question or the standing allowance that covers a
 * write (behaviours 36 to 40), and the send.
 * @param {ConnId} conn @param {AgentConn} state
 * @param {Parameters<typeof recordedCall>[2]} args @param {number | undefined} rid
 * @param {{ service: ApiService, rev: number,
 *   busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError,
 *   request: Readonly<import("../core/api-request.mjs").ApiRequest>,
 *   entry: import("../core/openapi-index.mjs").Operation,
 *   rc: { description: import("../core/recorded-description.mjs").RecordedDescription,
 *     index: import("../core/openapi-index.mjs").ApiIndex, age: string | null },
 *   cap: () => number, maxChars: number, tried: boolean,
 *   refuse: (code: string, message: string, why: string) => Promise<never>,
 *   same: { release: () => void } | null, rated: Rated }} call
 * @returns {Promise<import("../services/ApiHost.sys.mjs").CallResult>}
 */
async function recordedSend(conn, state, args, rid, call) {
  const { service, rev, busy, entry, rc, cap, maxChars, tried, refuse, same, rated } = call;
  let { request } = call;
  const tool = "vimma_api_call";
  const name = service.name;
  const key = request.read ? null : writeKey(service, entry.id);
  // Behaviours 24 and 43: the call's container, and its cookie for the site (decision 21).
  const container = await recordedSignIn(conn, state, rid, {
    service,
    rev,
    tried,
    request,
    key,
    description: rc.description,
    refuse,
  });
  if (container === "again") {
    // Behaviour 41: the call starts again at step 1, held to the file as the answer wrote it;
    // its read of the same bytes is counted there, and the rates not again.
    same?.release();
    const now = ApiHost.serviceFor(name, conn);
    if (!now) throw new AgentError("failed", noApi(name));
    return recordedCall(conn, state, args, rid, {
      service: now,
      rev: ApiHost.revision(name),
      busy,
      rated,
    });
  }
  const { signIn, userContextId } = container;
  const site = /** @type {string} */ (service.site);
  // Behaviour 63: the derived parameters the agent left out, fetched under its grant before the
  // question, which then shows them; a standing allowance compares them as any argument.
  request = await withFetched(conn, service, rc, args, request, {
    entry,
    userContextId,
    signIn,
    cap,
    busy,
  });
  // Behaviours 25, 26 and 31: the question, when one is asked, names the call's sign-in and an
  // old description's age; what is asked is what is sent (agent-apis decision 16), and
  // `:mcp request` shows a write's whole body.
  /** @type {ReturnType<typeof callWhat> & { whole?: string, more?: unknown }} */
  let what;
  try {
    what = callWhat(request, { session: site, signIn, age: rc.age });
    if (!request.read) what = { ...what, whole: requestText(request) };
  } catch (e) {
    // A write whose question could not show every field of its body (agent-apis behaviour 17).
    if (e instanceof ApiAgentError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  const here = !!proposedHere.get(conn)?.has(`${name} ${service.origin}`);
  const how = callAsk(service, request, { proposedHere: here });
  // Behaviours 36 to 40: a single write of an operation the user allowed with `m` runs without a
  // question while the service's file is as it was, the operation is as it was recorded, it is
  // shaped like the write that was asked and goes from the same container, and the allowance has
  // writes left under the grant; any other asks, and the allowance stays for those that fit. A
  // write that asks under a grant may offer `m`, bound to this container.
  /** @type {{ used: number, of: number, gen: number } | null} */
  let covered = null;
  if (key) {
    const held = AgentGate.writeAllowances().find((a) => a.conn === conn && a.key === key);
    const now = ApiHost.revision(name);
    const heldRev = /** @type {{ rev?: unknown } | undefined} */ (held?.data)?.rev;
    // The entry in force, not the one this call read before its waits.
    const current = ApiHost.serviceFor(name, conn);
    if (held && (heldRev !== now || rev !== now || !current)) {
      AgentGate.endWrite(conn, key);
    } else if (
      held &&
      current &&
      coveredBy(held.data, current, entry, request, now, userContextId) &&
      // A pause sends nothing and leaves the allowance as it was, so it is checked first.
      !apiRates.paused(conn, service, Date.now())
    ) {
      covered = AgentGate.takeWrite(conn, key);
    }
    if (!covered && rev === now) {
      const offer = allowanceOffer(service, entry, request, {
        granted: AgentGate.grants().some((g) => g.conn === conn),
        tried,
        batch: false,
        container: userContextId,
      });
      if (offer) what = { ...what, more: { ...offer, rev } };
    }
  }
  // agent-chat-v2 Behaviour 21: a built-in conversation hears how each write it was allowed
  // ended, sent with its status or not sent.
  let allowed = false;
  /** Whether this covered write was counted for the pay question as it was let go. */
  let counted = false;
  const told = (/** @type {typeof sent | undefined} */ outcome) => {
    const wrote =
      allowed && !request.read && isBuiltinConn(conn) ? writeRecord(request, outcome) : null;
    // agent-chat-v2 V32: a covered write names its allowance, whose writes are one record line.
    const under = covered && key ? { under: { key, path: shownPath(entry) } } : {};
    if (wrote) AgentGate.wrote(conn, { ...wrote, ...under });
    // recorded-apis decision 50: counted as it was let go; one that was not sent is taken back.
    if (counted && !outcome?.sent) AgentGate.coveredUnsent(conn, new URL(request.url).host);
  };
  /** A pause that held a write at its turn of the pace (behaviour 28), said as `busy`. */
  const paceHeld = {
    by: /** @type {import("../core/api-rate.mjs").ApiRefusal | null} */ (null),
  };
  // A withdrawal while the write waits for its turn (MCP's notifications/cancelled, the stop of
  // Vimma's own agent) stops it before it is sent, as a batch's next request is stopped.
  let withdrawn = false;
  /** @type {Awaited<ReturnType<typeof ApiHost.call>>} */
  let sent;
  try {
    if (covered) {
      const pause = apiRates.paused(conn, service, Date.now());
      if (pause) throw busy(pause);
      // Behaviour 40: shown as it happens, a log row, a notice, a transcript line.
      AgentGate.allowed(
        conn,
        tool,
        what,
        allowanceOutcome(entry.id, covered.used, covered.of),
        allowanceNotice(request, covered.used, covered.of, writeOf(what)),
      );
    } else {
      await ask(
        conn,
        "agent-api-call",
        what,
        state,
        rid,
        undefined,
        how.always ?? false,
        how.covered,
        how.grants ?? false,
      );
    }
    allowed = true;
    if (rid !== undefined && !request.read) {
      (state.cancels ??= new Map()).set(rid, () => {
        withdrawn = true;
      });
    }
    const late = apiRates.paused(conn, service, Date.now());
    if (late) throw busy(late);
    // Behaviour 24, step 5: the call's container read again after the wait, since the agent
    // workspace can change while the question waits (`[mcp] workspace`); ApiHost.call reads the
    // service's file, the stale mark, the cap and the cookie again.
    const now = recordedContainer(conn, service);
    if (now.userContextId !== userContextId || now.signIn !== signIn) {
      AgentGate.note(conn, tool, what, "changed");
      throw new AgentError("denied", `${name} changed while the user was asked`, "changed");
    }
    sent = await ApiHost.call(request, {
      asked: service,
      owner: conn,
      userContextId,
      fields: args.fields,
      maxChars,
      serviceMax: service.maxChars,
      recorded: {
        operation: entry,
        description: rc.description,
        signIn,
        cap,
        // Behaviour 27: the read a derived value comes from, made after the yes, for each write.
        ownRead: ownRead(conn, service, entry.id),
      },
      // Behaviour 28: a write, a covered one too, at the pace of one request a second to the
      // service, its turn taken right before its channel opens. A write that waited there is
      // sent only while its agent is still there and has not withdrawn it, and a covered one
      // only while its allowance holds (behaviour 39: the grant, a failed write, a change of the
      // service end it for the writes it counted and has not sent).
      ...(request.read
        ? {}
        : {
            pace: async (last) => {
              if (!(await batchTurn(service, last))) return false;
              if (
                withdrawn ||
                !AgentGate.isConnected(conn) ||
                (rid !== undefined && !!state.withdrawn?.has(rid))
              ) {
                return WITHDRAWN_ONE;
              }
              if (covered && key && !AgentGate.holdsWrite(conn, key, covered.gen)) {
                return ENDED_ALLOWANCE;
              }
              // recorded-apis decision 50: a pay question that came while this covered write
              // waited holds it, as busy, its count given back, so that the question's count is
              // the count when the user answers.
              if (covered && AgentGate.payWaiting(conn)) {
                paceHeld.by = { message: PAY_WAITING, retryAfter: PAY_WAITING_SECONDS };
                return paceHeld.by.message;
              }
              paceHeld.by = apiRates.paused(conn, service, Date.now());
              // recorded-apis decision 50: counted as it is let go, once, for the pay question.
              if (!paceHeld.by && covered && !counted) {
                counted = true;
                AgentGate.coveredSent(conn, new URL(request.url).host);
              }
              return paceHeld.by?.message ?? null;
            },
            opened: () => batchOpened(service),
          }),
    });
  } catch (e) {
    if (rid !== undefined && !request.read) state.cancels?.delete(rid);
    told(undefined);
    // Behaviour 39: a `busy` refusal sends nothing and leaves the allowance as it was.
    if (covered && key && e instanceof AgentError && e.reason === "busy") {
      AgentGate.returnWrite(conn, key, covered.gen);
    } else if (covered && key) {
      AgentGate.endWrite(conn, key);
    }
    throw e;
  }
  if (rid !== undefined && !request.read) state.cancels?.delete(rid);
  told(sent);
  const refusal = paceHeld.by ?? ("refusal" in sent ? sent.refusal : undefined);
  if (covered && key) {
    // Behaviour 39: a pause, the site's back-off or the day's cap sent nothing and leave the
    // allowance; any other outcome than a reply that fits the description ends it (a status of
    // 400 or above, a redirect, drift, a GraphQL `errors`, a timeout, a cookie that went).
    if (refusal || sent.net === "paused") AgentGate.returnWrite(conn, key, covered.gen);
    else if (!("result" in sent) || sent.fits !== true) AgentGate.endWrite(conn, key);
  }
  if (NOT_SENT.has(sent.net) && !("sent" in sent && sent.sent)) same?.release();
  if (paceHeld.by) throw busy(paceHeld.by);
  // A pause started by the reply, or by the read Vimma made for a derived value, is said.
  if (sent.pause) AgentGate.notify(pauseNotice(name, sent.pause));
  if (sent.net === "paused" && "error" in sent) {
    throw busy(
      apiRates.paused(conn, service, Date.now()) ?? { message: sent.error, retryAfter: 1 },
    );
  }
  if (sent.status !== undefined) apiRates.replied(conn, service, sent.status);
  if (refusal) throw busy(refusal);
  if ("error" in sent && sent.net === "changed") {
    AgentGate.note(conn, tool, what, "changed");
    throw new AgentError("denied", sent.error, "changed");
  }
  if ("result" in sent) {
    AgentGate.note(conn, tool, what, "replied", String(sent.result.status));
    return sent.result;
  }
  AgentGate.note(
    conn,
    tool,
    what,
    "stopped",
    sent.net === "stale" ? "stale" : sent.status ? String(sent.status) : stopWhy(sent.net),
  );
  // Behaviour 29: this reply marked the operation stale. Said once, here: the calls after it
  // are refused before anything is sent, each with its own notice.
  if (sent.net === "stale") tellStale(service, rc.description, entry);
  // Behaviour 44: a 401 or 403 in a conversation's own container, for a file with no line.
  if (
    sent.net === "sign-in" &&
    signIn === "conversation" &&
    !tried &&
    service.sharedSignIn === null
  ) {
    tellNotSignedIn(conn, service);
  }
  throw new AgentError("failed", sent.error);
}

/**
 * A recording's proposal (docs/specs/recorded-apis.md behaviours 5 and 16 to 19, RA8): checked
 * against the description of that name before anything is asked, then asked every time, under
 * any grant, with `t`, `k` and `n` (a widening with `t` and `n`), naming every operation, reads
 * first, and the purpose last. A proposal that lists a search sent by `POST` that Vimma picked
 * also offers `r`, which keeps as `k` does and labels those searches reads (behaviour 68, RA19). A check that fails is said only after the question any command
 * asks an agent without a grant (M1), so that an agent the user has not allowed learns nothing
 * of the recordings, their names, ids or whether one runs; a proposal that passes them asks only
 * its own question, which is a checkpoint that the user answers for the operations it names.
 * After `t` the operations are tried for this connection alone, reads only; after `k` the
 * service's two files are written and its writes are on (decision 27).
 * @param {ConnId} conn @param {AgentConn} state
 * @param {AgentArgs["agent-api-propose"]} args @param {number | undefined} rid
 * @param {Record<string, unknown>} named  the proposal as the log names it before its checks
 * @returns {Promise<ProposeOutcome>}
 */
async function proposeRecorded(conn, state, args, rid, named) {
  const tool = "vimma_api_propose";
  const prepared = await ApiHost.prepareRecorded(args, conn);
  if ("error" in prepared) {
    await ask(conn, "agent-api-propose", named, state, rid);
    refuseProposal(conn, named);
    AgentGate.note(conn, tool, named, "stopped", "not asked");
    throw new AgentError(prepared.args ? "invalid-args" : "failed", prepared.error);
  }
  if (ApiHost.isOff(args.name)) {
    await ask(conn, "agent-api-propose", named, state, rid);
    throw new AgentError("failed", offApi(args.name));
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed; nothing was asked");
  }
  const conversation = isBuiltinConn(conn);
  const widen = prepared.current !== null;
  const service = prepared.current ?? { sharedSignIn: null };
  const what = recordedProposeWhat(prepared.proposal, {
    lifetime: conversation ? "conversation" : "connection",
    ...(widen
      ? {
          adds: prepared.adds,
          keepWrites: prepared.keepWrites,
          // Decision 70: `k` on a kept service's widening, with what it turns on and sends.
          keeps: prepared.keeps,
          writesOff: prepared.writesOff,
          carried: prepared.carried,
        }
      : {}),
    // Behaviour 19: said on a widening only when a conversation's calls of the operations it
    // adds use the agent workspace's sign-in, which its own pages do not have.
    signIn: signInWord(service, { conversation }) === "shared" ? "workspace" : "conversation",
  });
  // Behaviour 17: every time, under any grant, the conversation's included; a checkpoint, so its
  // answer makes no grant, and only `t` or `k` allows it (on a widening, `k` only where its
  // question offers it, decision 70).
  const outcome = await ask(conn, "agent-api-propose", what, state, rid, undefined, true);
  refuseProposal(conn, what);
  const trying = outcome.choice === "try";
  // Behaviour 68: `r` is the user's key on this question, which the gate takes only where the
  // question it froze offers it; the labels are Vimma's own pick, held in `prepared`.
  const asReads = outcome.choice === "reads";
  const keeping = outcome.choice === "keep" && offersKeep({ tool, what });
  if (!trying && !keeping && (widen || !asReads)) {
    AgentGate.note(conn, tool, what, "stopped", "no answer");
    throw new AgentError("failed", "the user did not answer whether to try or keep it");
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed; nothing was tried");
  }
  const done = trying
    ? ApiHost.tryRecorded(prepared, conn, state.agent?.client ?? "an agent")
    : await ApiHost.keepRecorded(prepared, {
        owner: conn,
        searchesAsReads: asReads,
        // What the question named, so that the labels are exactly the ones the user saw.
        shown: (Array.isArray(what.searches) ? what.searches : []).map((s) => String(s[0])),
      });
  if ("error" in done) {
    AgentGate.note(conn, tool, what, "stopped", trying ? "not tried" : "not written");
    throw new AgentError("failed", done.error);
  }
  AgentGate.note(conn, tool, what, trying ? "tried" : "added");
  // Behaviour 18: the keep's notice says what it turned on and how to turn it off.
  const notice = /** @type {{ notice?: string }} */ (done).notice ?? "";
  if (notice) AgentGate.notify(notice);
  const kept = ApiHost.serviceFor(args.name, conn);
  const signIn = signInWord(kept ?? service, { conversation });
  const marks = {
    operations: done.operations,
    recorded: /** @type {const} */ (true),
    sign_in: signIn,
  };
  // A kept widening is a keep: the agent is told the service is kept, writes as its file says.
  if (widen && trying) return { widened: args.name, ...marks };
  return trying ? { tried: args.name, ...marks } : { added: args.name, ...marks };
}

const RECORD_TOOL = "vimma_api_record";

/** The refusal of a start while Vimma records nothing (recorded-apis behaviours 32 and 47). */
const RECORD_UNAVAILABLE =
  "Vimma records no site's API now (MCP is off): do the task on the site's pages";

/** The refusal of a start while `[mcp] api_propose` is "off" (recorded-apis behaviour 47). */
const RECORD_OFF =
  'proposals are off ([mcp] api_propose = "off" in config.toml), so Vimma records no site\'s ' +
  "API for an agent: do the task on the site's pages";

/**
 * The refusal of a conversation's start for a kept service whose calls from a conversation use
 * the agent workspace's sign-in (`shared_sign_in = true`, recorded-apis behaviours 42 and 47):
 * its recording would come from the conversation's own signed-out pages (decision 31). Null
 * otherwise.
 * @param {ConnId} conn @param {string} name
 */
function sharedRefusal(conn, name) {
  if (!isBuiltinConn(conn)) return null;
  const row = ApiHost.rows.find((r) => r.fileName === serviceFileName(name));
  if (row?.service?.sharedSignIn !== true) return null;
  return new AgentError(
    "invalid-args",
    `${name} is kept with the agent workspace's sign-in for every conversation, which this ` +
      "conversation's pages do not have: the user records it again in the agent workspace " +
      `with :api record ${name}`,
  );
}

/**
 * A start (recorded-apis behaviours 47 to 49): counted, checked, asked, checked again, started.
 * @param {ConnId} conn @param {AgentConn} state @param {string} name @param {string} id
 * @param {number | undefined} rid
 */
async function startRecording(conn, state, name, id, rid) {
  const task = AgentGate.taskNumber(conn);
  /** @type {Record<string, unknown>} */
  const named = { name, detail: name };
  // Behaviour 49: counted before anything is checked or asked, whatever becomes of the start.
  if (!recordStarts.take(conn, Date.now())) {
    AgentGate.note(conn, RECORD_TOOL, named, "busy");
    throw rateDenied(recordStarts, conn, "vimma_api_record starts");
  }
  if (!recordAsks.take(conn, task)) {
    AgentGate.note(conn, RECORD_TOOL, named, "busy");
    throw new AgentError(
      "denied",
      `this agent has asked for ${RECORD_STARTS} recordings` +
        `${isBuiltinConn(conn) ? " in this task" : ""}, the most it may`,
      "busy",
    );
  }
  if (!ApiRecorder.enabled) throw new AgentError("failed", RECORD_UNAVAILABLE);
  // Behaviour 47: `[mcp] api_propose = "off"` refuses a start, as it refuses a proposal, since an
  // agent's recording leads to one (decision 35).
  const refusal = proposeRefusal();
  if (refusal) throw new AgentError("failed", refusal === PROPOSE_OFF ? RECORD_OFF : refusal);
  const agent = agentWorkspace(conn);
  const { tab } = findAgentTab(agent, id, conn);
  const checked = ApiRecorder.checkTab(tab, name);
  const site = "site" in checked ? checked.site : siteOfTab(tab);
  // `tab`: the login wait (M93) holds the yes back while the user fills a login there.
  const what = { name, site, host: site, tab: id, detail: `${name} on ${site}` };
  // Behaviour 49: after a no, nothing more is asked about the site, the question every command
  // asks included, so that a second start tells an agent without a grant nothing either.
  if (recordAsks.refused(conn, site, task)) throw saidNo(conn, site);
  if ("error" in checked && !("busy" in checked)) {
    throw new AgentError("invalid-args", checked.error);
  }
  const shared = sharedRefusal(conn, name);
  if (shared) throw shared;
  if ("busy" in checked) {
    // RA8, RA14: an agent without a grant learns that a recording runs only after the question
    // every command asks it (M1), whose no holds for the site as a start's own does; under a
    // grant this asks nothing. Every other refusal comes first, so which one an agent gets
    // never depends on whether something records. The text names neither its name nor its site.
    await askNoting(conn, state, rid, what, task, false);
    throw new AgentError("failed", checked.error);
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed; nothing was asked");
  }
  // Behaviour 48, decision 30: every time, under any grant; a checkpoint, so its yes makes no
  // grant, and only `y` or a no answers it.
  await askNoting(conn, state, rid, { ...what, record: true }, task, true);
  // M8: the yes is for this tab on this site, as the question named them; behaviour 48: every
  // check is made again.
  const fail = (/** @type {string} */ why) => {
    AgentGate.note(conn, RECORD_TOOL, what, "stopped", "changed");
    // The yes showed no notice of its own (agent-ui.mjs), so the user learns nothing runs.
    AgentGate.notify(`recording ${name} did not start: ${why}`);
    return new AgentError("failed", `${why}; nothing was recorded`);
  };
  if (!AgentGate.isConnected(conn)) throw fail("the connection closed");
  const refusedNow = proposeRefusal();
  if (refusedNow) throw fail(refusedNow === PROPOSE_OFF ? "proposals were turned off" : refusedNow);
  if (sharedRefusal(conn, name))
    throw fail(`${name} is now kept with the agent workspace's sign-in`);
  if (!sameAgentWorkspace(agent, conn)) throw fail("the agent workspace changed");
  let now;
  try {
    now = findAgentTab(agentWorkspace(conn), id, conn).tab;
  } catch {
    throw fail(`tab ${id} is no longer one of yours`);
  }
  if (now !== tab) throw fail(`tab ${id} is no longer the tab asked about`);
  const who = clientName(state.agent ?? { client: "" });
  const started = ApiRecorder.startFor({ tab, name, site, by: { conn, who } });
  if ("error" in started) throw fail(started.error);
  AgentGate.notify(recordStartedNotice(name, site, who));
  const caps = ApiRecorder.caps;
  return {
    recording: name,
    site,
    state: /** @type {const} */ ("recording"),
    minutes: caps?.minutes ?? 0,
    requests: caps?.requests ?? 0,
  };
}

/**
 * Asks, and holds the user's no for the site (behaviour 49): a start's own question
 * (`always`), or the question every command asks an agent without a grant (M1).
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {Record<string, unknown>} what @param {number} task @param {boolean} always
 */
async function askNoting(conn, state, rid, what, task, always) {
  try {
    await ask(conn, "agent-api-record", what, state, rid, undefined, always);
  } catch (e) {
    const reason = /** @type {{ reason?: unknown }} */ (e)?.reason;
    if (reason !== "user") throw e;
    recordAsks.sayNo(conn, String(what.site), task);
    throw saidNo(conn, String(what.site));
  }
}

/**
 * The error after the user's no to a start of `site` (behaviour 49): an MCP agent is told that
 * the user can record with `:api record`.
 * @param {ConnId} conn @param {string} site
 */
const saidNo = (conn, site) =>
  new AgentError(
    "denied",
    `the user said no to recording ${site}: do the task without a recording` +
      (isBuiltinConn(conn) ? "" : "; the user can start one with :api record <name>"),
    "user",
  );

/**
 * A stop (recorded-apis behaviour 52): no question; only the caller's own recording, and the
 * counts of its last one when that had ended already. An agent that asked for none learns
 * nothing of another recording. The stop waits for the requests already observed to end, since
 * an agent stops right after its last step, while a page it opened may still wait for its replies.
 * @param {ConnId} conn
 */
async function stopRecordingOf(conn) {
  // Whether this call ended it: not when another stop (the user's, a cap, a second stop of the
  // agent's own) came first while it waited.
  const now = ApiRecorder.running?.by === conn && (await ApiRecorder.stopSettled("agent"));
  const last = ApiRecorder.lastOf(conn);
  if (!last) throw new AgentError("failed", "no recording that you started runs");
  // Logged when it ended a recording: a stop asks nothing, so a row for each call would let an
  // agent push other rows out of the bounded log.
  if (now) {
    AgentGate.note(conn, RECORD_TOOL, { stop: true, name: last.name, detail: last.name }, "yes");
  }
  // Behaviour 53: a kept recorded service of that name gets the diff's question after the stop.
  const kept =
    ApiHost.rows.find((r) => r.fileName === serviceFileName(last.name))?.service?.source ===
    "recorded";
  return {
    recording: last.name,
    site: last.site,
    state: /** @type {const} */ ("stopped"),
    operations: last.operations,
    excluded: last.excluded,
    // Behaviour 66: present only when some were, so a result without any reads as before.
    ...(last.telemetry > 0 ? { telemetry: last.telemetry } : {}),
    // Behaviour 69: one line inside the delimiters, since it names hosts a page chose.
    ...(last.notCovered ? { not_covered: wrapUntrusted(notCoveredText(last.notCovered)) } : {}),
    ...(now ? {} : { reason: last.reason }),
    ...(kept && last.operations > 0 ? { replace_asked: true } : {}),
  };
}

/**
 * The recording that `conn` asked for ends (recorded-apis behaviour 51): its conversation's
 * task ended (`task-ended`), by its reply, its budget or the user's stop.
 * @param {ConnId} conn @param {"task-ended" | "agent-gone"} reason
 */
export function endRecordingOf(conn, reason) {
  ApiRecorder.endFor(conn, reason);
}

/**
 * What a conversation's next request to its model offers of the recording's tools
 * (recorded-apis behaviour 54, decision 35), read for each request. `record`: a start could
 * pass, with MCP on and `[mcp] api_propose` read and not "off"; whether a
 * recording runs, the user's or another agent's, changes nothing, so the list tells the model
 * nothing of the user's recordings (RA8). `apis`: a recording that `conn` itself asked for runs,
 * or the seen list it left still waits with no service file of its name, so that the task that
 * recorded, or a later one, can propose from it. A later list of the name, whoever recorded it,
 * is not the conversation's, and the user's own seen lists never count (M94).
 * @param {ConnId} conn
 */
export function recordToolsOf(conn) {
  const record = ApiRecorder.enabled && proposeRefusal() === null;
  if (ApiRecorder.running?.by === conn) return { record, apis: true };
  const last = ApiRecorder.lastOf(conn);
  const list = last?.list?.deref();
  const waits =
    !!last &&
    !!list &&
    ApiRecorder.seen(last.name) === list &&
    !ApiHost.rows.some((r) => r.fileName === serviceFileName(last.name));
  return { record, apis: waits };
}

/** The refusal of a proposal without spec and base while MCP is off, when nothing records. */
const RECORDED_UNAVAILABLE =
  "a proposal without spec and base names operations of a recording, which Vimma takes only " +
  "while MCP is on: for a published API, give spec and base";

/** The refusal while `[mcp] api_propose` is "off" (agent-apis behaviour 22). */
const PROPOSE_OFF =
  'proposals are off ([mcp] api_propose = "off" in config.toml): tell the user the service\'s ' +
  "name, its description's address and its base, for them to add in Vimma";

/**
 * The refusal before a good read of config.toml (at startup, or while the file has errors), when
 * `[mcp] api_propose` is not known.
 */
const PROPOSE_UNREAD =
  "Vimma has not read a valid config.toml yet, so it cannot tell whether proposals are on: " +
  "try again in a moment, and if this stays, tell the user that config.toml has errors";

/**
 * Why a proposal is refused now, or null: `[mcp] api_propose` is "off" (agent-apis behaviour
 * 22), or config.toml has not been read yet, when the user's "off" would not be known.
 */
function proposeRefusal() {
  const mcp = McpHost.config;
  if (!mcp) return PROPOSE_UNREAD;
  return mcp.apiPropose === "off" ? PROPOSE_OFF : null;
}

/**
 * Throws the refusal of `proposeRefusal`, if any, after logging it for `what` when given.
 * @param {ConnId} conn @param {Record<string, unknown>} [what]
 */
function refuseProposal(conn, what) {
  const refusal = proposeRefusal();
  if (refusal === null) return;
  if (what) {
    const why = refusal === PROPOSE_OFF ? "proposals off" : "config.toml not read";
    AgentGate.note(conn, "vimma_api_propose", what, "stopped", why);
  }
  throw new AgentError("failed", refusal);
}

/**
 * @param {Pick<ApiService, "name" | "auth">} service  one that signs in, with no token for its
 *   base
 */
const noToken = ({ name, auth }) =>
  `${name} needs ${needsWords(auth)} and has none: tell the user to run :api token ${name} on its ` +
  `own and type ${auth === "basic" ? "them" : "the token"} in the masked field it opens (no agent can)`;

/** @param {string} name  a service name the validator accepted */
const noApi = (name) =>
  `no service ${name} in Vimma: vimma_api_find with no arguments lists the services`;
/**
 * agent-apis behaviour 58, decision 51: a service the user turned off, said so that an agent that
 * used it earlier stops instead of proposing it again.
 * @param {string} name
 */
const offApi = (name) =>
  `${name} is turned off by the user: do not call or propose it; use the service's pages instead`;

/** What ApiHost.call answers when no request went out: such a read is not counted as sent. */
const NOT_SENT = new Set(["changed", "off", "no-token", "unchecked", "paused", "unresolved"]);

/** Why a call that ran stopped, as its `:mcp log` row says. @param {string} kind */
const stopWhy = (kind) =>
  ({
    local: "local address",
    unchecked: "local network check off",
    "too-large": "over 5 MiB",
    timeout: "timeout",
    unresolved: "did not resolve",
    "no-token": "no token",
  })[kind] ?? "failed";

/** Batches asked this session, which numbers each in `:mcp log` (agent-apis behaviour 38). */
let batches = 0;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => lazy.setTimeout(resolve, ms));

/**
 * When each service last got a request of a batch, by name and origin, on the monotonic clock
 * (a wall clock set back would stall a batch for as long): the pace of a second between requests
 * (decision 44) holds for the service, so two batches to it share it.
 * @type {Map<string, number>}
 */
const batchLast = new Map();

/** @param {{ name: string, origin: string }} service */
const batchKey = (service) => `${service.name} ${service.origin}`;

/**
 * How long until a second has passed since the service's last request of a batch.
 * @param {{ name: string, origin: string }} service
 */
const batchLeft = (service) =>
  (batchLast.get(batchKey(service)) ?? -Infinity) + BATCH_PACE_MS - ChromeUtils.now();

/**
 * Waits until a second has passed since the service's last request of a batch. A timer may fire
 * a little early, so the wait is checked again on waking.
 * @param {{ name: string, origin: string }} service
 */
async function batchWait(service) {
  for (;;) {
    const wait = batchLeft(service);
    if (wait <= 0) return;
    await sleep(wait);
  }
}

/**
 * Takes the service's turn, after batchWait, as ApiHost.call's last step before the request goes
 * out. The second counts from there, not from a slot each second: a timer that fires late (a busy
 * main thread; macOS coalesces timers) or a first request slowed by the token store or the name
 * lookup would otherwise leave the next request less than a second after it. `last`, a recorded
 * call's second name lookup (api-net.mts, `ready`), runs after the wait and before the turn, so
 * that no lookup sits between the turn and the channel's open; another request may take the
 * turn while it runs, and then the wait and `last` run again.
 * @param {{ name: string, origin: string }} service
 * @param {() => Promise<boolean>} [last]
 * @returns {Promise<boolean>} false when `last` did
 */
async function batchTurn(service, last) {
  for (;;) {
    await batchWait(service);
    if (!last) break;
    if (!(await last())) return false;
    if (batchLeft(service) <= 0) break;
  }
  // Taken before any await, so a second batch woken at the same moment waits again.
  const now = ChromeUtils.now();
  batchLast.set(batchKey(service), now);
  // Entries of services idle for longer than the pace go, so the map holds only busy ones.
  for (const [k, t] of batchLast) if (t + BATCH_PACE_MS < now) batchLast.delete(k);
  return true;
}

/**
 * The request whose turn batchTurn took has opened its channel: the service's second counts from
 * now. The steps between the turn and the open wait for nothing, but a garbage collection or a
 * busy runner can hold the main thread there (987 ms between two writes on the macOS job), and
 * the second would otherwise start before the request went out.
 * @param {{ name: string, origin: string }} service
 */
function batchOpened(service) {
  const key = batchKey(service);
  batchLast.set(key, Math.max(batchLast.get(key) ?? -Infinity, ChromeUtils.now()));
}

/** A batch's item after the agent withdrew the call or went away. */
const WITHDRAWN = "the agent withdrew the call; nothing more was sent";
/** A single write withdrawn, or whose agent went away, while it waited for its turn. */
const WITHDRAWN_ONE = "the agent withdrew the call; nothing was sent";
/** A covered write held while a pay question waits (recorded-apis decision 50). */
const PAY_WAITING =
  "a payment question waits for the user's answer; this write was not sent, and the standing " +
  "allowance still covers it once the question is answered";
/** When the agent may send a write PAY_WAITING held again, in seconds. */
const PAY_WAITING_SECONDS = 5;
/** A covered write whose allowance ended while it waited for its turn (recorded-apis behaviour 39). */
const ENDED_ALLOWANCE =
  "the standing allowance for this operation ended before it was sent; nothing was sent, and " +
  "the next write asks";

/** A wait in whole seconds, as a log row says it. @param {number} ms */
const seconds = (ms) => `${Math.ceil(ms / 1000)} s`;

/** What ApiHost.call answers when a write may have reached the service (decision 44). */
const MAYBE_SENT = new Set(["timeout", "error", "too-large"]);

/**
 * The idempotency keys of each connection's writes (agent-apis behaviour 51): a random UUID,
 * the same one again for a byte-identical write sent after an unknown outcome or a status of 500
 * or above.
 */
const idempotency = new IdempotencyKeys(() => Services.uuid.generateUUID().toString().slice(1, -1));

/**
 * Sends one write with its idempotency key, and keeps or forgets the key by how it ended.
 * @param {Readonly<import("../core/api-request.mjs").ApiRequest>} request
 * @param {Parameters<typeof ApiHost.call>[1] & { owner: ConnId }} options
 */
async function callWithKey(request, options) {
  const idempotencyKey = request.read ? undefined : idempotency.key(options.owner, request);
  const sent = await ApiHost.call(request, { ...options, idempotencyKey });
  idempotency.settle(options.owner, request, idempotencyKey, {
    unknown: MAYBE_SENT.has(sent.net) && sent.sent === true,
    status: sent.status,
  });
  return sent;
}

/** A tried service reads only (agent-apis behaviour 31, decision 35). @param {string} name */
const triedReadsOnly = (name, /** @type {string} */ what) =>
  `${name} is tried and reads only: ${what} changes something. Tell the user to keep it with ` +
  `:api keep ${name} and turn on its writes, if they want this`;

/**
 * A write that only a widening the agent tries adds (recorded-apis behaviour 19), with what the
 * user does to give it writes: the keep turns them on or names `:api set` (behaviour 18).
 * @param {string} name @param {string} id
 */
const widenedReadsOnly = (name, id) =>
  `${id} is in ${name} only through a widening that is tried, which reads only: it changes ` +
  `something. Tell the user to keep the widening with :api keep ${name} and turn on its writes ` +
  "if they are off, if they want this";

/**
 * Counts one save of `conn` against SAVE_RATE and SAVES_PER_CONNECTION (agent-export behaviour
 * 12), before anything is checked, asked or sent, whether then answered yes or no; a `save_as`
 * counts as a vimma_save does, so that a granted agent cannot raise save questions, each holding
 * a file's text, at the read rate (the review of Delivery 3). Throws `busy` over either.
 * @param {ConnId} conn @param {unknown} name  the name asked for
 */
function takeSave(conn, name) {
  const named = { name, detail: `"${name}"` };
  if (!saves.take(conn, Date.now())) {
    AgentGate.note(conn, SAVE_TOOL, named, "busy");
    throw rateDenied(saves, conn, "saves (vimma_save, save_as)");
  }
  const made = saveCounts.get(conn) ?? 0;
  if (made >= SAVES_PER_CONNECTION) {
    AgentGate.note(conn, SAVE_TOOL, named, "busy");
    throw new AgentError(
      "denied",
      `this agent has saved ${SAVES_PER_CONNECTION} files, the most one connection may`,
      "busy",
    );
  }
  saveCounts.set(conn, made + 1);
}

/**
 * The agent download folder a save writes to, checked now (M12), or the refusal M12 gives,
 * said and logged as a vimma_save's is (docs/specs/agent-export.md behaviour 8).
 * @param {ConnId} conn @param {string} name  the name asked for
 */
async function saveFolderOrRefuse(conn, name) {
  const folder = await AgentDownloads.saveFolder();
  if (!folder.problem) return folder;
  const why = `the agent download folder ${folder.shown} is not usable: ${folder.problem}`;
  AgentGate.note(conn, SAVE_TOOL, { name, detail: `"${name}"` }, "failed");
  AgentGate.notify(`refused saving "${name}": ${why}`);
  throw new AgentError("failed", why);
}

/**
 * A read's reply saved whole with `save_as` (docs/specs/agent-export.md behaviours 14 to 17,
 * decisions 10 and 11; security.md M75), once the reply has arrived: asked every time, under any
 * grant, with y and n only, as a vimma_save is, showing the service, the name Vimma will use, the
 * type, the size and the rows; `:mcp request` shows the file's text whole. The yes writes the
 * file as a vimma_save's (AgentDownloads.writeSave); a no writes nothing and discards the reply.
 * Either way the agent gets nothing of the reply's values: after a yes the header and one line,
 * after a no a refusal. The call's `:mcp log` row gains the file's name and size.
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {{ service: string, what: ReturnType<typeof callWhat>,
 *   result: { header: string, status: number,
 *     save: { file: import("../core/agent-save.mjs").PreparedSave, columns: string[] | null,
 *       pages: number, remain: string } } }} saving
 */
async function saveReply(conn, state, rid, { service, what, result }) {
  const tool = "vimma_api_call";
  const { file, columns, pages, remain } = result.save;
  const status = String(result.status);
  /** @param {string} why */
  const unsaved = (why) => AgentGate.note(conn, tool, what, "replied", `${status}, ${why}`);
  let folder;
  try {
    folder = await saveFolderOrRefuse(conn, file.name);
  } catch (e) {
    unsaved("not saved");
    throw e;
  }
  const shownName = await AgentDownloads.freeSaveName(folder.dir, file.name);
  const plain = saveWhat(file, { name: shownName, dir: folder.shown });
  // Behaviour 23: the pages read and why following stopped, in the question and the log row.
  const paged = `${pages > 1 ? ` from ${pages} pages` : ""}${remain ? `, ${remain}` : ""}`;
  const asked = {
    ...plain,
    service,
    detail: `${service} → ${plain.detail}${paged}`,
    ...(pages > 1 ? { pages } : {}),
    ...(remain ? { remain } : {}),
  };
  try {
    await ask(conn, "agent-save", asked, state, rid, undefined, true);
  } catch (e) {
    unsaved("not saved");
    // Behaviour 14: a no refuses the file, not the call, which was allowed and sent; any other
    // end of the question (a timeout, a mute) says so too (the review of Delivery 3).
    if (e instanceof AgentError && e.reason === "user") {
      throw new AgentError("failed", "the user declined to save the reply");
    }
    if (e instanceof AgentError && e.code === "denied") {
      throw new AgentError("failed", `the read was sent and nothing was saved: ${e.message}`);
    }
    throw e;
  }
  let written;
  try {
    written = await AgentDownloads.writeSave(file, {
      dir: folder.dir,
      // M13: keeping a file ClamAV could not scan is asked again, under no grant.
      ask: (more) => AgentGate.request(conn, SAVE_TOOL, { ...asked, ...more }, { always: true }),
    });
  } catch (e) {
    if (!(e instanceof AgentDownloads.SaveRefused)) throw e;
    AgentGate.note(conn, SAVE_TOOL, asked, "stopped", "not saved");
    unsaved("not saved");
    AgentGate.notify(`deleted "${shownName}": ${e.message}`);
    throw new AgentError("failed", `the file was not saved: ${e.message}`);
  }
  AgentGate.notify(
    downloadSavedNotice({ name: written.saved, dir: folder.shown, scan: written.scan }),
  );
  AgentGate.note(
    conn,
    tool,
    { ...what, detail: `${what.detail} → "${written.saved}" ${formatBytes(file.bytes)}` },
    "replied",
    status,
  );
  return {
    header: result.header,
    status: result.status,
    saved: savedLine({
      name: written.saved,
      rows: file.rows,
      lines: file.lines,
      bytes: file.bytes,
      dir: folder.shown,
      columns,
      pages,
      remain,
    }),
  };
}

/**
 * A batch of writes of one service under one question (docs/specs/agent-apis.md behaviour 38,
 * decisions 34 and 44; Delivery 12). Every item is built and checked before anything is asked,
 * and one that fails refuses the batch; the items count towards the write rate together, and a
 * batch over it is refused before its question. The question is asked every time, under any
 * grant, with y and n only, and its list of every body opens with it (host/agent-ui.mjs). After
 * the yes the items are sent in order, one a second, each through ApiHost.call, which checks the
 * service's entry and its token again before each; the batch stops at the first request that
 * fails (400 or above, a timeout, a refusal), and the rest are not sent. Each item is a
 * `:mcp log` row with its batch's number.
 * @param {ConnId} conn @param {AgentConn} state
 * @param {{ service: string, calls: { operation: string, args?: Record<string, unknown>,
 *   body?: Record<string, unknown> | Record<string, unknown>[] }[], fields?: string[], max_chars?: number }} args
 * @param {number | undefined} rid
 */
async function apiBatch(conn, state, args, rid) {
  const tool = "vimma_api_call";
  const busy = (/** @type {import("../core/api-rate.mjs").ApiRefusal} */ refusal) => {
    AgentGate.note(conn, tool, { service: args.service, detail: args.service }, "busy");
    return apiBusy(conn, refusal);
  };
  // Behaviour 60: the service's view names the agent beside a loop pause and a last call.
  apiRates.name(conn, state.agent?.client ?? "");
  const service = ApiHost.serviceFor(args.service, conn);
  // Read with the entry, as a single call's (agent-apis behaviour 41).
  const rev = service ? ApiHost.revision(service.name) : 0;
  if (!service) {
    const taken = apiRates.take("read", conn, null, Date.now(), apiPerMinute());
    if (!("slot" in taken)) throw busy(taken);
    // Behaviour 58 (M84): a service the user turned off says so, as for a single call.
    throw new AgentError(
      "failed",
      ApiHost.isOff(args.service) ? offApi(args.service) : noApi(args.service),
    );
  }
  const paused = apiRates.paused(conn, service, Date.now());
  if (paused) throw busy(paused);
  // Counted as a read until the index has built the items, as a single call is (behaviour 47).
  const readKind = service.proposed ? "proposed-read" : "read";
  let taken = apiRates.take(readKind, conn, service, Date.now(), apiPerMinute());
  if (!("slot" in taken)) throw busy(taken);
  if (service.source === "recorded") {
    return recordedBatch(conn, state, args, rid, {
      service,
      rev,
      busy,
      rated: { kind: "read", slot: taken.slot },
    });
  }
  // A batch holds writes only, and a tried service reads only (behaviour 31).
  if (ApiHost.isTried(service.name, conn)) {
    throw new AgentError("invalid-args", triedReadsOnly(service.name, "a batch of writes"));
  }
  const withToken = service.auth !== "none";
  if (withToken && !(await ApiHost.mayHaveToken(service.name, conn))) {
    throw new AgentError("failed", noToken(service));
  }
  let maxChars;
  try {
    parseFields(args.fields);
    maxChars = replyCap(service.maxChars, args.max_chars);
  } catch (e) {
    if (e instanceof ApiReplyError) throw new AgentError("invalid-args", e.message);
    throw e;
  }
  const indexed = await ApiHost.index(service.name, { owner: conn });
  // Turned off while its description downloaded: refused before the question (M84).
  if (ApiHost.isOff(service.name)) throw new AgentError("failed", offApi(service.name));
  if ("error" in indexed) throw new AgentError("failed", `${service.name}: ${indexed.error}`);
  /** @type {readonly Readonly<import("../core/api-request.mjs").ApiRequest>[]} */
  let requests;
  try {
    requests = buildBatch(service, indexed.index, args.calls);
  } catch (e) {
    if (e instanceof ApiAgentError) throw new AgentError("invalid-args", e.message);
    throw e;
  }
  // Behaviours 38 and 47: each item is a write, counted before anything is asked, so a batch
  // that would pass the write rate is refused whole.
  apiRates.release(taken.slot);
  taken = apiRates.take("write", conn, service, Date.now(), apiPerMinute(), requests.length);
  if (!("slot" in taken)) throw busy(taken);
  const marks = { token: withToken, ...(service.proposed ? { proposed: service.base } : {}) };
  // The question, `:mcp request`'s list and the log are made from the frozen requests that will
  // be sent, and the gate keeps its own frozen copy (M62): what is asked is what is sent.
  const number = ++batches;
  // Behaviour 51: a batch of one operation is summed up when the summary leaves nothing out.
  const summary = batchSummary(service, indexed.index, args.calls, requests) ?? undefined;
  const what = batchWhat(requests, { ...marks, batch: number, summary });
  // Decision 34: every time, under any grant (a checkpoint), with y and n only; its yes makes
  // no grant, and one no counts once towards the mute.
  await ask(conn, "agent-api-call", what, state, rid, undefined, true);
  return sendAsked(conn, state, rid, {
    service,
    requests,
    what,
    marks,
    number,
    maxChars,
    fields: args.fields,
  });
}

/**
 * Sends a batch after its yes (sendBatch), stopped before its next request by a withdrawal
 * (MCP's notifications/cancelled, the stop of Vimma's own agent, which call the connection's
 * cancels).
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {Parameters<typeof sendBatch>[3] & { fields: string[] | undefined }} batch
 */
async function sendAsked(conn, state, rid, { fields, ...batch }) {
  let withdrawn = false;
  // Its review: a withdrawal ends a wait after a 429 at once, rather than after up to a minute.
  let wake = () => {};
  if (rid !== undefined) {
    (state.cancels ??= new Map()).set(rid, () => {
      withdrawn = true;
      wake();
    });
  }
  /** Waits `ms`, or less when the call is withdrawn meanwhile. @param {number} ms */
  const wait = (ms) =>
    new Promise((resolve) => {
      const timer = lazy.setTimeout(resolve, ms);
      wake = () => {
        lazy.clearTimeout(timer);
        resolve(undefined);
      };
    });
  try {
    return await sendBatch(conn, state, rid, batch, fields, () => withdrawn, wait);
  } finally {
    if (rid !== undefined) state.cancels?.delete(rid);
  }
}

/**
 * A batch of writes of a recorded service under one question (docs/specs/recorded-apis.md
 * behaviours 24, 26, 28 and 33; agent-apis behaviours 38 and 51). Step 1 of behaviour 24 for
 * every item before anything is asked: a try reads only, each item built as a single recorded
 * call is (buildRecordedBatch), a stale operation, the write rate and the day's cap for all the
 * items together, and of the reads their derived values need; for an agent without a grant a
 * refusal is said after the question every command asks it (M1, RA8). Then the call's container
 * and its cookie, with the sign-in question of behaviour 41 raised once for the batch, and the
 * batch's one question, every time and with `y` and `n` only, naming the sign-in and an old
 * description's age. After the yes the items are sent in order, one a second, each in that
 * container and checked again as any recorded call is (ApiHost.call).
 * @param {ConnId} conn @param {AgentConn} state
 * @param {Parameters<typeof apiBatch>[2]} args @param {number | undefined} rid
 * @param {{ service: ApiService, rev: number, rated: Rated,
 *   busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError }} call
 */
async function recordedBatch(conn, state, args, rid, { service, rev, busy, rated }) {
  const name = service.name;
  const refuse = recordedRefusal(conn, state, rid, service);
  const tried = ApiHost.isTried(name, conn);
  const rc = await ApiHost.recordedCall(name, conn);
  if (ApiHost.isOff(name)) return refuse("failed", offApi(name), OFF_WHY);
  if ("error" in rc) return refuse("failed", `${name}: ${rc.error}`, UNREAD_WHY);
  // agent-apis behaviour 31: a batch holds writes only, and a try reads only.
  if (tried) {
    return refuse("invalid-args", triedReadsOnly(name, "a batch of writes"), readsOnlyWhy(name));
  }
  let maxChars;
  try {
    parseFields(args.fields);
    maxChars = replyCap(service.maxChars, args.max_chars);
  } catch (e) {
    if (e instanceof ApiReplyError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  /** @type {readonly Readonly<import("../core/api-request.mjs").ApiRequest>[]} */
  let requests;
  try {
    requests = buildRecordedBatch(
      {
        name,
        only: service.only,
        write: service.write,
        site: service.site ?? "",
        headers: service.headers,
        defaults: service.defaults ?? [],
      },
      rc.index,
      args.calls,
    );
  } catch (e) {
    if (e instanceof ApiAgentError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  // Behaviour 19: a batch holds writes only, and a widening's own operations read only until kept.
  const widened = requests.findIndex((r) => ApiHost.outsideKept(name, r.operation));
  if (widened >= 0) {
    const id = /** @type {(typeof requests)[number]} */ (requests[widened]).operation;
    return refuse(
      "invalid-args",
      `calls[${widened}]: ${widenedReadsOnly(name, id)}`,
      readsOnlyWhy(name),
    );
  }
  const entries = requests.map(
    (r) =>
      /** @type {import("../core/openapi-index.mjs").Operation} */ (
        rc.index.operations.find((o) => o.id === r.operation)
      ),
  );
  // Behaviour 63: as a single call's, a batch's left-out derived parameter is fetched only under
  // a grant.
  const pendingOne = requests.find((r) => r.recorded?.pending?.length);
  if (pendingOne && !granted(conn)) {
    return refuse("invalid-args", pendingRefusal(pendingOne), PENDING_WHY);
  }
  const rate = rateAsWrite(conn, service, rated, requests.length, busy);
  const stale = entries.find((e) => ApiHost.isStale(name, rc.description, e.id));
  if (stale) {
    return refuse("failed", staleError(name, stale.id), staleWhy(name, stale.method, stale.path));
  }
  // Behaviour 33, RA10: the batch's writes together, before anything is asked.
  const cap = recordedWritesPerDay;
  const over =
    ApiHost.recordedOver(name, "write", cap(), requests.length) ?? derivedReadsOver(name, requests);
  if (over) throw busy(over);
  // Behaviour 41: the question says how many requests the batch holds, and shows the first.
  const container = await recordedSignIn(conn, state, rid, {
    service,
    rev,
    tried,
    request: requests,
    key: null,
    description: rc.description,
    refuse,
  });
  if (container === "again") {
    const now = ApiHost.serviceFor(name, conn);
    if (!now) throw new AgentError("failed", noApi(name));
    return recordedBatch(conn, state, args, rid, {
      service: now,
      rev: ApiHost.revision(name),
      busy,
      rated: rate,
    });
  }
  const { signIn, userContextId } = container;
  const site = /** @type {string} */ (service.site);
  // Behaviour 63: each request's derived parameters, fetched before the batch's one question.
  /** @type {Readonly<import("../core/api-request.mjs").ApiRequest>[]} */
  const fetchedRequests = [];
  for (const [i, request] of requests.entries()) {
    const got = await withFetched(conn, service, rc, args.calls[i] ?? { operation: "" }, request, {
      entry: /** @type {import("../core/openapi-index.mjs").Operation} */ (entries[i]),
      userContextId,
      signIn,
      cap,
      busy,
    });
    // The question must show every field of the request it fetched for, as buildRecordedBatch
    // checked before the fetch (agent-apis behaviour 17).
    if (got !== request) {
      try {
        callWhat(got, { session: site, signIn });
      } catch (e) {
        if (e instanceof ApiAgentError) {
          throw new AgentError("invalid-args", `calls[${i}]: ${e.message}`);
        }
        throw e;
      }
    }
    fetchedRequests.push(got);
  }
  requests = fetchedRequests;
  const number = ++batches;
  const marks = { token: false, session: site, signIn };
  const what = batchWhat(requests, { ...marks, age: rc.age, batch: number });
  // Decision 34 of agent-apis: every time, under any grant (a checkpoint), with y and n only.
  await ask(conn, "agent-api-call", what, state, rid, undefined, true);
  const late = apiRates.paused(conn, service, Date.now());
  if (late) throw busy(late);
  // Behaviour 24, step 5: the container read again after the wait; ApiHost.call reads the file,
  // the stale mark, the cap and the cookie again before each item.
  const now = recordedContainer(conn, service);
  if (now.userContextId !== userContextId || now.signIn !== signIn) {
    AgentGate.note(conn, "vimma_api_call", what, "changed");
    throw new AgentError("denied", `${name} changed while the user was asked`, "changed");
  }
  return sendAsked(conn, state, rid, {
    service,
    requests,
    what,
    marks,
    number,
    maxChars,
    fields: args.fields,
    recorded: { userContextId, signIn, description: rc.description, entries, cap },
  });
}

/**
 * What sendBatch needs of a recorded service's batch: the call's container, by its words, and
 * what ApiHost.call checks each item against (each item's index entry, the description, the
 * day's cap of writes).
 * @typedef {{ userContextId: number, signIn: "conversation" | "workspace",
 *   description: import("../core/recorded-description.mjs").RecordedDescription,
 *   entries: readonly import("../core/openapi-index.mjs").Operation[], cap: () => number }}
 *   RecordedBatch
 */

/**
 * The sending half of apiBatch, after the yes.
 * @param {ConnId} conn @param {AgentConn} state @param {number | undefined} rid
 * @param {{ service: import("../core/apis-file.mjs").ApiService,
 *   requests: readonly Readonly<import("../core/api-request.mjs").ApiRequest>[],
 *   what: ReturnType<typeof batchWhat>, marks: Parameters<typeof callWhat>[1],
 *   number: number, maxChars: number, recorded?: RecordedBatch }} batch  `recorded`: a recorded
 *   service's batch, each item sent in the call's container as a recorded call
 *   (recordedBatch)
 * @param {string[] | undefined} fields @param {() => boolean} withdrawn
 * @param {(ms: number) => Promise<unknown>} wait  sleeps, ended early by a withdrawal
 */
async function sendBatch(conn, state, rid, batch, fields, withdrawn, wait) {
  const tool = "vimma_api_call";
  const { service, requests, what, marks, number, maxChars, recorded } = batch;
  const busy = (/** @type {import("../core/api-rate.mjs").ApiRefusal} */ refusal) => {
    AgentGate.note(conn, tool, { service: service.name, detail: service.name }, "busy");
    return apiBusy(conn, refusal);
  };
  const rows = requests.map((request, i) =>
    batchItemWhat(callWhat(request, marks), {
      batch: number,
      index: i + 1,
      count: requests.length,
    }),
  );
  /** Every item's row as not sent, before a refusal of the whole batch. */
  const noneSent = () => {
    for (const row of rows) AgentGate.note(conn, tool, row, "stopped", "not sent");
  };
  const userContextId =
    recorded?.userContextId ?? agentWorkspace(conn, { create: true }).userContextId;
  const cap = batchCap(maxChars, requests.length);
  /** The agent went away or withdrew the call. */
  const gone = () =>
    withdrawn() ||
    !AgentGate.isConnected(conn) ||
    (rid !== undefined && !!state.withdrawn?.has(rid));
  /** @type {import("../core/api-batch.mjs").BatchItem[]} */
  const items = [];
  for (const [i, request] of requests.entries()) {
    const row = /** @type {(typeof rows)[number]} */ (rows[i]);
    const stopped = items.some((it) => it.kind !== "sent");
    if (stopped) {
      items.push({ kind: "not-sent" });
      AgentGate.note(conn, tool, row, "stopped", "not sent");
      continue;
    }
    // Decision 44: a second to the service from the start of the one before; the turn itself
    // is taken in ApiHost.call, after its own waits.
    await batchWait(service);
    // An agent that went away or withdrew the call gets nothing more sent for it.
    if (gone()) {
      items.push({ kind: "failed", error: WITHDRAWN });
      AgentGate.note(conn, tool, row, "stopped", "withdrawn");
      continue;
    }
    // Behaviours 48 and 49: a pause that began meanwhile holds for the rest of the batch.
    const late = apiRates.paused(conn, service, Date.now());
    if (late && i === 0) {
      noneSent();
      throw busy(late);
    }
    if (late) {
      items.push({ kind: "failed", error: late.message });
      AgentGate.note(conn, tool, row, "busy");
      continue;
    }
    /** @type {import("../core/api-batch.mjs").Waited | undefined} */
    let waited;
    /** @type {import("../core/api-batch.mjs").BatchItem | null} */
    let stop = null;
    /** @type {Awaited<ReturnType<typeof ApiHost.call>>} */
    let sent;
    for (;;) {
      sent = await callWithKey(request, {
        asked: service,
        owner: conn,
        userContextId,
        fields,
        cap,
        serviceMax: service.maxChars,
        // recorded-apis behaviours 24 and 26: a recorded item carries the container's session,
        // checked again before it is sent.
        ...(recorded
          ? {
              recorded: {
                operation: /** @type {import("../core/openapi-index.mjs").Operation} */ (
                  recorded.entries[i]
                ),
                description: recorded.description,
                signIn: recorded.signIn,
                cap: recorded.cap,
                // recorded-apis behaviour 27: each item's derived value read for it alone.
                ownRead: ownRead(
                  conn,
                  service,
                  /** @type {import("../core/openapi-index.mjs").Operation} */ (recorded.entries[i])
                    .id,
                ),
              },
            }
          : {}),
        // The turn may wait again for another batch to the service: a withdrawal or a loop
        // pause (behaviour 49) that began meanwhile still stops this request.
        pace: async (last) => {
          if (!(await batchTurn(service, last))) return false;
          if (gone()) return WITHDRAWN;
          return apiRates.paused(conn, service, Date.now())?.message ?? null;
        },
        opened: () => batchOpened(service),
      });
      // agent-chat-v2 Behaviour 21: a conversation's record has a line for each write of the
      // batch that reached the network, as for a single write.
      const wrote = isBuiltinConn(conn) ? writeRecord(request, sent) : null;
      if (wrote) AgentGate.wrote(conn, wrote);
      if (sent.status !== undefined) apiRates.replied(conn, service, sent.status);
      if (sent.pause) AgentGate.notify(pauseNotice(service.name, sent.pause));
      // Behaviour 29, as for a single call: the write whose reply marked its operation stale.
      const marked = recorded?.entries[i];
      if (sent.net === "stale" && recorded && marked) {
        tellStale(service, recorded.description, marked);
      }
      // Behaviour 63, as for a single call: a write of the batch whose 401 marked the token.
      if (sent.tokenRefused) AgentGate.notify(tokenRefusedNotice(service.name));
      // Behaviour 51, decision 44: a 429, or a 403 with Retry-After, that names a wait of a
      // minute or less was not carried out, so the batch waits it out and sends that request
      // once more under the same yes, after the same checks; a second refusal, a longer wait
      // or one not named stops it, and behaviour 48 has paused the service.
      if (waited || !("result" in sent) || sent.retryIn === undefined) break;
      const pause = apiRates.servicePause(service, Date.now());
      const ms = Math.max(sent.retryIn, pause ? pause.until - Date.now() : 0);
      if (ms > BATCH_WAIT_MAX_MS) break;
      waited = { status: sent.result.status, ms };
      AgentGate.note(conn, tool, row, "replied", `${sent.result.status}, waiting ${seconds(ms)}`);
      await wait(ms);
      await batchWait(service);
      if (gone()) {
        stop = { kind: "failed", error: WITHDRAWN, waited };
        AgentGate.note(conn, tool, row, "stopped", "withdrawn");
        break;
      }
      // A loop pause of behaviour 49 that began meanwhile holds for the second try too.
      const again = apiRates.paused(conn, service, Date.now());
      if (again) {
        stop = { kind: "failed", error: again.message, waited };
        AgentGate.note(conn, tool, row, "busy");
        break;
      }
    }
    if (stop) {
      items.push(stop);
      continue;
    }
    const after = waited ? { waited } : {};
    if ("result" in sent) {
      const result = sent.result;
      // A batch takes no save_as (docs/specs/agent-export.md decision 12): no reply is a file.
      if (result.save || result.page) throw new AgentError("failed", "a batch saves no reply");
      AgentGate.note(conn, tool, row, "replied", String(result.status));
      items.push(
        result.status >= 400
          ? { kind: "failed", result, ...after }
          : { kind: "sent", result, ...after },
      );
      continue;
    }
    // Behaviour 18: the entry or its token changed while the question waited, so nothing at
    // all was sent; the agent is told so as for a single write. A second try after a wait is
    // past the first request.
    if (i === 0 && !waited && sent.net === "changed") {
      AgentGate.note(conn, tool, what, "changed");
      noneSent();
      throw new AgentError("denied", sent.error, "changed");
    }
    if (i === 0 && !waited && sent.net === "paused") {
      noneSent();
      throw busy(
        apiRates.paused(conn, service, Date.now()) ?? { message: sent.error, retryAfter: 1 },
      );
    }
    // Its review: a reply below 400 whose body Vimma refused was carried out.
    if (sent.status !== undefined && sent.status < 400) {
      AgentGate.note(conn, tool, row, "replied", String(sent.status));
      items.push({
        kind: "sent",
        result: {
          // recorded-apis behaviour 61: without a value Vimma filled in.
          header: `${request.method} ${addressForAgent(request)} → ${sent.status}`,
          body: wrapUntrusted(""),
          status: sent.status,
          problem: sent.error,
        },
        ...after,
      });
      continue;
    }
    AgentGate.note(
      conn,
      tool,
      row,
      sent.net === "changed" ? "changed" : "stopped",
      stopWhy(sent.net),
    );
    // Decision 44: a write that timed out, or whose connection failed or whose reply was too
    // large after it went out, may have been made.
    items.push(
      MAYBE_SENT.has(sent.net) && sent.sent === true
        ? { kind: "unknown", error: sent.error, ...after }
        : { kind: "failed", error: sent.error, ...after },
    );
  }
  return batchResult(items);
}

const COMMANDS = {
  /**
   * The services of apis/, a service's operations, or one operation's signature
   * (docs/specs/agent-apis.md behaviours 9, 10, 15 and 20). Asked as every agent command is, and
   * run under the connection's grant; the description is downloaded and indexed after the yes,
   * so a find the user refused fetches nothing. A call fetches it before its question, since it
   * needs the index to build the request it asks about (docs/security/12-agents-mcp.md M70).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-api-find"]} args
   * @param {number | undefined} rid
   * @returns {Promise<{ services: FindRow[], proposals?: boolean } | FindOutcome>}
   */
  async "agent-api-find"(conn, state, args, rid) {
    const tool = "vimma_api_find";
    const what = findWhat(args);
    // agent-apis behaviour 47: counted for the connection and for the service it names, before
    // anything is asked, so a find counts whether it was asked, ran under a grant or was refused.
    const named = args.service === undefined ? null : ApiHost.serviceFor(args.service, conn);
    const taken = apiRates.take("find", conn, named, Date.now(), apiPerMinute());
    if (!("slot" in taken)) {
      AgentGate.note(conn, tool, what, "busy");
      throw apiBusy(conn, taken);
    }
    if (args.service === undefined) {
      await ask(conn, "agent-api-find", what, state, rid);
      // agent-apis behaviours 31 and 55: this connection's tries, and `:api add`'s, are listed
      // after the kept services, marked tried.
      const conversation = isBuiltinConn(conn);
      const services = await Promise.all(
        ApiHost.servicesFor(conn).map(async ({ service: s, tried }) => {
          // Behaviour 54: the operations its servers place elsewhere than base are counted.
          const counts = await ApiHost.cachedCounts(s.name, conn);
          // recorded-apis behaviours 15 and 44: a recorded service's row names no token and
          // says whose sign-in this caller's calls use.
          if (s.source === "recorded") {
            const row = recordedRow({ name: s.name, site: s.site ?? "" }, counts?.kept ?? null, {
              signIn: signInWord(s, { conversation }),
              tried,
              proposed: s.proposed,
            });
            // Behaviour 29: the row counts the operations in force that are stale, so that an
            // agent knows before it calls one that it must use the site's pages for them.
            const stale = await staleInForce(s, conn);
            return stale ? { ...row, stale } : row;
          }
          return serviceRow(
            s,
            counts?.kept ?? null,
            // A try of `:api add` may hold the user's token in memory (behaviour 45).
            await ApiHost.mayHaveToken(s.name, conn),
            { tried, leftOut: counts?.outside ?? 0 },
          );
        }),
      );
      // recorded-apis gap G4: the stopped recordings' seen lists, so that an agent learns the
      // name it proposes their operations by; none while MCP is off, when no proposal of one is
      // taken.
      for (const seen of ApiHost.proposableSeen(conn)) {
        services.push(
          recordedRow({ name: seen.name, site: seen.site }, seen.operations, {
            signIn: signInWord({ sharedSignIn: null }, { conversation }),
            approved: false,
          }),
        );
      }
      // agent-apis behaviour 22: while proposals are off, the agent is not pointed to them.
      return McpHost.config?.apiPropose === "off" ? { services, proposals: false } : { services };
    }
    const service = ApiHost.serviceFor(args.service, conn);
    // MCP on or not: the built-in agent's conversations reach a seen list with MCP off.
    const seen = !service && ApiHost.seenNamed(args.service, conn);
    // recorded-apis RA8: a name with nothing is said only after the question any command asks
    // an agent without a grant, as a seen list's operations are, so that such an agent cannot
    // tell which names the user recorded.
    await ask(conn, "agent-api-find", what, state, rid);
    if (!service && !seen) {
      throw new AgentError(
        "failed",
        ApiHost.isOff(args.service) ? offApi(args.service) : noApi(args.service),
      );
    }
    if (seen || service?.source === "recorded") {
      // recorded-apis behaviours 15 and 22, I13: every seen operation, those not approved
      // marked, from the description Vimma recorded.
      const found = await ApiHost.recordedFind(args.service, conn);
      if (!found) throw new AgentError("failed", noApi(args.service));
      if ("error" in found) throw new AgentError("failed", `${args.service}: ${found.error}`);
      try {
        return recordedFindResult(args.service, found.index, args, {
          only: found.only,
          readOps: found.readOps,
          notCovered: found.notCovered,
          stale: found.stale,
        });
      } catch (e) {
        if (e instanceof ApiAgentError) throw new AgentError("failed", e.message);
        throw e;
      }
    }
    if (!service) throw new AgentError("failed", noApi(args.service));
    const indexed = await ApiHost.index(service.name, { owner: conn });
    // Behaviour 58: turned off while the question waited or the description downloaded; the
    // agent is told so in its own words, never the command that turns the service on.
    if (ApiHost.isOff(service.name)) throw new AgentError("failed", offApi(service.name));
    if ("error" in indexed) {
      throw new AgentError("failed", `${service.name}: ${indexed.error}`);
    }
    try {
      return findResult(service, indexed.index, args);
    } catch (e) {
      if (e instanceof ApiAgentError) throw new AgentError("failed", e.message);
      throw e;
    }
  },

  /**
   * One call of a service (docs/specs/agent-apis.md behaviours 7, 8, 11 to 20; Deliveries 4 to
   * 6): the request is built and checked against the operation before anything
   * is asked, asked with the service, the method and the whole address, and after the yes sent
   * exactly as asked, only if the service's entry is still the one it was built from. A service
   * with `auth = "token"` and no token for the origin of its base is refused before anything is
   * asked; with one, its read asks even under a grant until `a` on that question covers the
   * service for the rest of the grant (behaviour 16), and ApiHost attaches the token, which this
   * module never sees. A write asks every time, under any grant, with y and n only (behaviour
   * 17), and is sent only to a name that does not resolve to a local address (decision 25).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-api-call"]} args
   * @param {number | undefined} rid
   */
  async "agent-api-call"(conn, state, args, rid) {
    if (args.calls) return apiBatch(conn, state, { ...args, calls: args.calls }, rid);
    const tool = "vimma_api_call";
    const busy = (/** @type {import("../core/api-rate.mjs").ApiRefusal} */ refusal) => {
      AgentGate.note(conn, tool, { service: args.service, detail: args.service }, "busy");
      return apiBusy(conn, refusal);
    };
    // Behaviour 60: the service's view names the agent beside a loop pause and a last call.
    apiRates.name(conn, state.agent?.client ?? "");
    const service = ApiHost.serviceFor(args.service, conn);
    // agent-apis behaviour 41: the revision of the entry this call is built from, read with it,
    // so that a change during the waits below is never taken for the entry as it was (review
    // of Delivery 13).
    const rev = service ? ApiHost.revision(service.name) : 0;
    if (!service) {
      // Counted for the connection, so that even a loop of calls to no service is bounded.
      const taken = apiRates.take("read", conn, null, Date.now(), apiPerMinute());
      if (!("slot" in taken)) throw busy(taken);
      throw new AgentError(
        "failed",
        ApiHost.isOff(args.service) ? offApi(args.service) : noApi(args.service),
      );
    }
    // agent-apis behaviours 48 and 49: a service that asked Vimma to wait, and a connection the
    // loop breaker paused, are refused before anything is counted, asked or sent.
    const paused = apiRates.paused(conn, service, Date.now());
    if (paused) throw busy(paused);
    // Behaviour 47: a call is counted as a read until the index says it is a write, so that a call
    // that fails before then (a description that does not download) still counts. A read of a
    // service an agent proposed (tried, or kept and still marked) has the lower rate.
    const readKind = service.proposed ? "proposed-read" : "read";
    let taken = apiRates.take(readKind, conn, service, Date.now(), apiPerMinute());
    if (!("slot" in taken)) throw busy(taken);
    if (service.source === "recorded") {
      return recordedCall(conn, state, { ...args, operation: args.operation ?? "" }, rid, {
        service,
        rev,
        busy,
        rated: { kind: "read", slot: taken.slot },
      });
    }
    const tried = ApiHost.isTried(service.name, conn);
    const withToken = service.auth !== "none";
    const here = !!proposedHere.get(conn)?.has(`${service.name} ${service.origin}`);
    // Without decrypting (ApiHost.mayHaveToken): before the question, no agent may make Vimma ask
    // for the primary password or a keyring. The token itself is read after the yes.
    if (withToken && !(await ApiHost.mayHaveToken(service.name, conn))) {
      throw new AgentError("failed", noToken(service));
    }
    // Checked before the index is fetched, so a bad cap or field list costs no request.
    let maxChars;
    try {
      parseFields(args.fields);
      maxChars = replyCap(service.maxChars, args.max_chars);
    } catch (e) {
      if (e instanceof ApiReplyError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    const indexed = await ApiHost.index(service.name, { owner: conn });
    if (ApiHost.isOff(service.name)) throw new AgentError("failed", offApi(service.name));
    if ("error" in indexed) throw new AgentError("failed", `${service.name}: ${indexed.error}`);
    const op = indexed.index.operations.find((o) => o.id === args.operation);
    if (op && !isRead(op, service.readOps)) {
      // A write has its own count (behaviour 47), and no longer counts towards api_per_minute.
      apiRates.release(taken.slot);
      taken = apiRates.take("write", conn, service, Date.now(), apiPerMinute());
      if (!("slot" in taken)) throw busy(taken);
    }
    // agent-apis behaviour 31, decision 35: a tried service reads only; a write to it is refused
    // before anything is asked, with what the user does to give it writes.
    if (tried && op && !isRead(op, service.readOps)) {
      throw new AgentError("invalid-args", triedReadsOnly(service.name, op.id));
    }
    /** @type {Readonly<import("../core/api-request.mjs").ApiRequest>} */
    let request;
    try {
      request = buildRequest(service, indexed.index, args.operation, {
        args: args.args,
        body: args.body,
      });
    } catch (e) {
      if (e instanceof ApiRequestError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    // docs/specs/agent-export.md behaviour 13, decision 12: `save_as` keeps a read's reply; on a
    // write it is refused before anything is asked, as is a folder M12 refuses.
    if (args.save_as !== undefined && !request.read) {
      throw new AgentError(
        "invalid-args",
        `save_as saves a read's reply, and ${args.operation} changes something: call it without save_as`,
      );
    }
    if (args.save_as !== undefined) takeSave(conn, args.save_as);
    // The question is made from the request that will be sent, and the gate keeps its own
    // frozen copy of it (M62): what is asked is what is sent (decision 16).
    /** @type {ReturnType<typeof callWhat> & { whole?: string, more?: unknown }} */
    let what;
    try {
      what = callWhat(request, {
        token: withToken,
        ...(service.proposed ? { proposed: service.base } : {}),
      });
      // Delivery 8: `:mcp request` shows a waiting write's whole body, made from the same frozen
      // request, since its question cuts each value at 40 columns (behaviour 17).
      if (!request.read) what = { ...what, whole: requestText(request) };
    } catch (e) {
      // A write whose question could not show every field of its body (behaviour 17).
      if (e instanceof ApiAgentError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    // agent-apis behaviour 17, decision 15: a write asks every time, under any grant (the
    // built-in agent's conversation grant included, and a token service's cover), with y and n
    // only; the gate treats it as a checkpoint, so its yes makes no grant. A service with
    // `write = false` refused it in buildRequest, before anything was asked. Behaviours 16 and
    // 25: a token service's read, and a proposed entry's on a connection whose proposal did not
    // write it, ask under a grant too, until `a` there covers the service for this connection;
    // the key is the service's name and its base's origin, so a cover is never another
    // service's, nor this one's after its base moved to another origin.
    const how = callAsk(service, request, { proposedHere: here });
    // agent-apis behaviours 39 to 42 and 50 (Delivery 13): a single write of an operation the
    // user allowed with `m` runs without a question while its service's file and token are as
    // they were, it is shaped like the write that was asked (decision 42), and the allowance
    // has writes left under the grant; any other asks, and the allowance stays for those that
    // fit. A write that asks under a grant may offer `m`.
    const key = op && !request.read ? writeKey(service, op.id) : null;
    /** @type {{ used: number, of: number, gen: number } | null} */
    let covered = null;
    if (op && key) {
      const held = AgentGate.writeAllowances().find((a) => a.conn === conn && a.key === key);
      const now = ApiHost.revision(service.name);
      const heldRev = /** @type {{ rev?: unknown } | undefined} */ (held?.data)?.rev;
      // The entry in force, not the one this call read before its waits.
      const current = ApiHost.serviceFor(service.name, conn);
      if (held && (heldRev !== now || rev !== now || !current)) {
        AgentGate.endWrite(conn, key);
      } else if (
        held &&
        current &&
        coveredBy(held.data, current, op, request, now) &&
        // Behaviour 50: a pause sends nothing and leaves the allowance as it was, so it is
        // checked before a write is counted.
        !apiRates.paused(conn, service, Date.now())
      ) {
        covered = AgentGate.takeWrite(conn, key);
      }
      if (!covered && rev === now) {
        const offer = allowanceOffer(service, op, request, {
          granted: AgentGate.grants().some((g) => g.conn === conn),
          tried,
          batch: false,
        });
        if (offer) what = { ...what, more: { ...offer, rev } };
      }
    }
    // Behaviour 49: the fourth read of the same bytes in a minute is refused before it is asked,
    // and pauses this connection's calls to the service. A read that is then not sent (a no, a
    // changed entry) is taken back, since only reads sent count.
    const same = request.read
      ? apiRates.sameRead(conn, service, readKey(request), Date.now())
      : null;
    if (same && !("release" in same)) throw busy(same);
    /** @type {Awaited<ReturnType<typeof ApiHost.call>>} */
    let sent;
    // agent-chat-v2 Behaviour 21: a built-in conversation hears how each write it was allowed
    // ended, sent with its status or not sent, so its record holds the line in the task that
    // asked it; a write not sent makes no line.
    let allowed = false;
    /** Whether this covered write was counted for the pay question as it was let go. */
    let counted = false;
    const told = (/** @type {typeof sent | undefined} */ outcome) => {
      const wrote = allowed && isBuiltinConn(conn) ? writeRecord(request, outcome) : null;
      // agent-chat-v2 V32: a covered write names its allowance, whose writes are one line.
      const under =
        covered && key && op ? { under: { key, path: allowancePath(service, op) } } : {};
      if (wrote) AgentGate.wrote(conn, { ...wrote, ...under });
      // recorded-apis decision 50: counted as it was let go; one not sent is taken back.
      if (counted && !outcome?.sent) AgentGate.coveredUnsent(conn, new URL(request.url).host);
    };
    try {
      if (covered && op) {
        // A pause is checked before the write is said to run, so that no row says `allowed`
        // for a write that was not sent (second review of Delivery 13).
        const pause = apiRates.paused(conn, service, Date.now());
        if (pause) throw busy(pause);
        // Behaviour 42: shown as it happens, a log row, a notice, a transcript line.
        AgentGate.allowed(
          conn,
          tool,
          what,
          allowanceOutcome(op.id, covered.used),
          allowanceNotice(request, covered.used, undefined, writeOf(what)),
        );
      } else {
        await ask(
          conn,
          "agent-api-call",
          what,
          state,
          rid,
          undefined,
          how.always ?? false,
          how.covered,
          how.grants ?? false,
        );
      }
      allowed = true;
      // Behaviours 48 and 49: a pause that began while the question waited holds for this call
      // too; ApiHost checks the service's once more right before it sends.
      const late = apiRates.paused(conn, service, Date.now());
      if (late) throw busy(late);
      // agent-export behaviour 8: a folder M12 refuses costs no request. Checked after the
      // call's question, so that an agent the user has not allowed learns nothing of the folder
      // and makes no notice (M1; the review of Delivery 3).
      if (args.save_as !== undefined) await saveFolderOrRefuse(conn, args.save_as);
      // recorded-apis decision 50: counted for the pay question as it is let go.
      if (covered) {
        counted = true;
        AgentGate.coveredSent(conn, new URL(request.url).host);
      }
      // What is asked is what is sent (decision 16): ApiHost sends only while the entry is still
      // the one the request was built from, checked again after the token is read (M8).
      // Behaviour 51: a write of an operation that declares `Idempotency-Key` carries Vimma's
      // key, the same one when the agent sends it again after an unknown outcome.
      sent = await callWithKey(request, {
        asked: service,
        owner: conn,
        // A conversation's call carries its own container (agent-chat-v2 V27), made if it has
        // none yet, so that its connections are partitioned with its pages.
        userContextId: agentWorkspace(conn, { create: true }).userContextId,
        fields: args.fields,
        maxChars,
        serviceMax: service.maxChars,
        ...(args.save_as === undefined
          ? {}
          : {
              saveAs: args.save_as,
              // docs/specs/agent-export.md behaviour 20: each next page of a save counts as a
              // read against the service's rates and its back-off, and its reply is told as the
              // first page's is; the read's question or grant covers it.
              follow: {
                live: () => AgentGate.isConnected(conn),
                before: () => {
                  const now = Date.now();
                  const held = apiRates.paused(conn, service, now);
                  if (held) return held;
                  const page = apiRates.take(readKind, conn, service, now, apiPerMinute());
                  return "slot" in page ? null : page;
                },
                after: (got) => {
                  if (got.status !== undefined) apiRates.replied(conn, service, got.status);
                  if (got.pause) AgentGate.notify(pauseNotice(service.name, got.pause));
                  if (got.tokenRefused) AgentGate.notify(tokenRefusedNotice(service.name));
                },
              },
            }),
      });
    } catch (e) {
      same?.release();
      told(undefined);
      // Behaviour 50: a `busy` refusal sends nothing and leaves the allowance as it was.
      if (covered && key && e instanceof AgentError && e.reason === "busy") {
        AgentGate.returnWrite(conn, key, covered.gen);
      } else if (covered && key) {
        AgentGate.endWrite(conn, key);
      }
      throw e;
    }
    told(sent);
    // Behaviour 41: a covered write that fails (a status of 400 or above, a timeout, a refusal)
    // ends the allowance, so that the next write asks with the failure in view; a pause the
    // service asked for sent nothing, and leaves it.
    if (covered && key && sent.net === "paused") AgentGate.returnWrite(conn, key, covered.gen);
    else if (covered && key) {
      const fine = "result" in sent && sent.status !== undefined && sent.status < 400;
      if (!fine) AgentGate.endWrite(conn, key);
    }
    // A read that went out counts towards behaviour 49's same-bytes limit; one never sent does not.
    if (NOT_SENT.has(sent.net) && !("sent" in sent && sent.sent)) same?.release();
    if (sent.net === "paused" && "error" in sent) {
      throw busy(
        apiRates.paused(conn, service, Date.now()) ?? { message: sent.error, retryAfter: 1 },
      );
    }
    // Behaviour 49: a reply of 400 or above lengthens this connection's run of failures on the
    // service, and any other reply ends it, also one whose body the result refused. Behaviour 66:
    // a pause the reply started is said, with the service's name, the time it resumes and the
    // cause, never an address or a token.
    if (sent.status !== undefined) apiRates.replied(conn, service, sent.status);
    if (sent.pause) AgentGate.notify(pauseNotice(service.name, sent.pause));
    // Behaviour 63: a 401 that marked the token refused is said once, with the command that
    // enters it again; the agent's error stays as behaviour 14 has it.
    if (sent.tokenRefused) AgentGate.notify(tokenRefusedNotice(service.name));
    // docs/specs/agent-export.md behaviour 22: a save's next page over the rates fails the call
    // as busy, after its first page was sent.
    if ("refusal" in sent && sent.refusal) throw busy(sent.refusal);
    if ("error" in sent && sent.net === "changed") {
      AgentGate.note(conn, tool, what, "changed");
      throw new AgentError("denied", sent.error, "changed");
    }
    if ("result" in sent && sent.result.save) {
      return saveReply(conn, state, rid, { service: service.name, what, result: sent.result });
    }
    if ("result" in sent) {
      AgentGate.note(conn, tool, what, "replied", String(sent.result.status));
      return sent.result;
    }
    AgentGate.note(conn, tool, what, "stopped", stopWhy(sent.net));
    throw new AgentError("failed", sent.error);
  },
  /**
   * A service the agent found, proposed for apis/ (docs/specs/agent-apis.md behaviours 22
   * to 25 and 35 to 36, decisions 21, 30 and 31). Refused before anything is asked while
   * `[mcp] api_propose` is "off", over the rates, and for a name that is malformed or taken, an
   * address that fails behaviour 4, or a purpose or `only` of another shape. Then the
   * description is downloaded, after the question of any command for an agent without a grant
   * (M1), and refused with nothing more asked when it does not name `base`'s origin or holds no
   * operation or more than 100 under `only`. Asked every time, under any grant, with t, k and n
   * only (a checkpoint), showing the name, the purpose, `base` whole, the operations counted and
   * `spec` whole. After `t` the service is tried in memory, after `k` its file is written; this
   * connection is then not asked again at the entry's first call. A proposal without spec and
   * base names operations of a recording (recorded-apis behaviour 16): proposeRecorded, or a
   * refusal before anything is asked while MCP is off.
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-api-propose"]} args
   * @param {number | undefined} rid
   * @returns {Promise<ProposeOutcome>}
   */
  async "agent-api-propose"(conn, state, args, rid) {
    const tool = "vimma_api_propose";
    const named = { name: args.name, detail: args.name };
    if (!proposals.take(conn, Date.now())) {
      AgentGate.note(conn, tool, named, "busy");
      throw rateDenied(proposals, conn, "vimma_api_propose calls");
    }
    // Counted first (M73), so that retries of a refused proposal are held to the rate.
    refuseProposal(conn, named);
    const made = proposalCounts.get(conn) ?? 0;
    if (made >= PROPOSALS_PER_CONNECTION) {
      AgentGate.note(conn, tool, named, "busy");
      throw new AgentError(
        "denied",
        `this agent has made ${PROPOSALS_PER_CONNECTION} proposals, the most one connection may`,
        "busy",
      );
    }
    proposalCounts.set(conn, made + 1);
    // docs/specs/recorded-apis.md behaviour 16, I13: without spec and base (the validator lets
    // through both or neither) the proposal names operations of a recording. While MCP is off,
    // when `:api record` is refused and only a conversation of the built-in agent gets here, it
    // is refused before anything is asked, with words that send an agent that forgot the two
    // addresses back to them rather than the user to a command that would be refused; with MCP
    // on, a name nobody recorded is told who starts one (behaviour 5). Counted above, as any
    // refused proposal is (M73).
    if (args.spec === undefined || args.base === undefined) {
      if (!ApiRecorder.enabled) throw new AgentError("invalid-args", RECORDED_UNAVAILABLE);
      return proposeRecorded(conn, state, args, rid, named);
    }
    // agent-apis behaviours 37 and 55: a name in force for this agent (a kept service, or its
    // own try) is not taken here; the proposal may widen it, checked once its values are.
    const widens = typeof args.name === "string" && ApiHost.widenable(args.name, conn);
    let proposal;
    try {
      // A name a running try holds is taken too (agent-apis behaviour 31).
      proposal = checkProposal(args, {
        taken: ApiHost.takenNames.filter((n) => !widens || n !== args.name),
      });
    } catch (e) {
      if (e instanceof ApiProposeError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    // The validator requires it; `:api add` alone, which the user types, has none.
    if (proposal.purpose === null) {
      throw new AgentError("invalid-args", "purpose is required: what you mean to do with it");
    }
    // agent-apis decision 31: the description is read before the question, so that the
    // question can count its operations and a base it does not name costs no question. An agent
    // without a grant is asked first, as for any command (M1), since the download is a request
    // to an address it chose; under a grant this runs, as an open would.
    const before = {
      name: proposal.name,
      spec: proposal.spec,
      specHost: new URL(proposal.spec).host,
      detail: `${proposal.name} · description ${proposal.spec}`,
    };
    // Another spec or base is another service: refused as taken before anything is asked
    // (behaviour 37).
    const inForce = widens ? ApiHost.serviceFor(proposal.name, conn) : null;
    const taken = inForce ? takenAs(inForce, proposal) : null;
    if (taken) throw new AgentError("invalid-args", taken);
    // agent-task-sites T5: under a grant, a description on a site outside the task's asks once.
    await askAddress(conn, "agent-api-propose", before, state, rid, siteOfUrl(proposal.spec));
    refuseProposal(conn, before);
    if (widens) return widenService(conn, state, rid, proposal, before);
    const prepared = await ApiHost.prepareProposal(proposal);
    // The setting may have changed while the description downloaded.
    refuseProposal(conn, before);
    if ("error" in prepared) {
      AgentGate.note(conn, tool, before, "stopped", "not asked");
      throw new AgentError("failed", prepared.error);
    }
    if (!AgentGate.isConnected(conn)) {
      throw new AgentError("failed", "the connection closed; nothing was asked");
    }
    // agent-apis behaviour 55: the hint names how long a try lasts, the conversation of Vimma's
    // own agent or the connection of an MCP client. Behaviour 36: the purpose and the operations
    // `only` keeps of the description's.
    const what = proposeWhat(proposal, {
      lifetime: isBuiltinConn(conn) ? "conversation" : "connection",
      operations: prepared.scope,
    });
    // agent-apis behaviours 23 and 30: every time, under any grant, the built-in agent's
    // conversation grant included; the gate treats it as a checkpoint, so its answer makes no
    // grant, and only `t` or `k` allows it, saying which.
    const outcome = await ask(conn, "agent-api-propose", what, state, rid, undefined, true);
    // The setting may have changed while the question waited.
    refuseProposal(conn, what);
    // Only `t` or `k` allows a proposal (the gate refuses any other yes); a yes without either
    // is refused here too, rather than taken for the lasting answer.
    if (outcome.choice !== "try" && outcome.choice !== "keep") {
      AgentGate.note(conn, tool, what, "stopped", "no answer");
      throw new AgentError("failed", "the user did not answer whether to try or keep it");
    }
    const trying = outcome.choice === "try";
    const done = trying
      ? ApiHost.tryProposed(proposal, prepared, conn, state.agent?.client ?? "an agent")
      : await ApiHost.addProposed(proposal, prepared);
    // The connection may have closed while the question waited: its try would have no owner.
    if (trying && !("error" in done) && !AgentGate.isConnected(conn)) {
      ApiHost.endTriesOf(conn);
      throw new AgentError("failed", "the connection closed; nothing was tried");
    }
    if ("error" in done) {
      AgentGate.note(conn, tool, what, "stopped", trying ? "not tried" : "not written");
      throw new AgentError("failed", done.error);
    }
    AgentGate.note(conn, tool, what, trying ? "tried" : "added");
    // Behaviours 25 and 31: the connection that proposed it is not asked at its first call,
    // while it is tried and once it is kept.
    let mine = proposedHere.get(conn);
    if (!mine) proposedHere.set(conn, (mine = new Set()));
    mine.add(`${proposal.name} ${proposal.origin}`);
    return trying
      ? { tried: proposal.name, operations: done.operations }
      : { added: proposal.name, operations: done.operations };
  },

  /**
   * A recording an agent asks for (docs/specs/recorded-apis.md behaviours 46 to 53, security
   * M94 and RA14). A start is counted first (behaviour 49), then refused before anything is asked
   * when a check fails (behaviour 47), and then asked every time, under any grant, with `y` and
   * `n` only (behaviour 48); after the `y` its checks are made again, with the tab's site (M8),
   * and only then does the recording start. A stop asks nothing and ends only the recording this
   * caller asked for (behaviour 52).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-api-record"]} args
   * @param {number | undefined} rid
   */
  async "agent-api-record"(conn, state, args, rid) {
    if (args.action === "stop") return stopRecordingOf(conn);
    return startRecording(conn, state, args.name, args.tab, rid);
  },

  /**
   * A file of the agent's content (docs/specs/agent-export.md behaviours 6 to 12; security.md
   * M75): Vimma's own agent's only, refused before anything else for any other connection
   * (runAgentCommand). Over the rates, a name or content the checks refuse, or a folder M12
   * refuses, is refused before anything is asked. Asked every time, under any grant, the
   * conversation's included, with y and n only (a checkpoint, decision 6), showing the name
   * Vimma will use, the type, the size, the rows or lines and the folder; `:mcp request` shows
   * the text whole from the gate's frozen copy, which is what the yes writes. After the yes the
   * file is written and checked as M13 checks a download (AgentDownloads.writeSave).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-save"]} args
   * @param {number | undefined} rid
   */
  async "agent-save"(conn, state, { name, content }, rid) {
    takeSave(conn, name);
    let file;
    try {
      file = prepareSave(name, content, {
        maxChars: McpHost.config?.saveMaxChars ?? SAVE_MAX_CHARS.default,
      });
    } catch (e) {
      if (e instanceof SaveError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    const folder = await saveFolderOrRefuse(conn, name);
    const shownName = await AgentDownloads.freeSaveName(folder.dir, file.name);
    const what = saveWhat(file, { name: shownName, dir: folder.shown });
    await ask(conn, "agent-save", what, state, rid, undefined, true);
    let written;
    try {
      written = await AgentDownloads.writeSave(file, {
        dir: folder.dir,
        // M13: keeping a file ClamAV could not scan is asked again, under no grant.
        ask: (more) => AgentGate.request(conn, SAVE_TOOL, { ...what, ...more }, { always: true }),
      });
    } catch (e) {
      if (!(e instanceof AgentDownloads.SaveRefused)) throw e;
      AgentGate.note(conn, SAVE_TOOL, what, "stopped", "not saved");
      AgentGate.notify(`deleted "${shownName}": ${e.message}`);
      throw new AgentError("failed", `the file was not saved: ${e.message}`);
    }
    AgentGate.notify(
      downloadSavedNotice({ name: written.saved, dir: folder.shown, scan: written.scan }),
    );
    return {
      saved: written.saved,
      rows: file.rows,
      lines: file.lines,
      bytes: file.bytes,
      dir: folder.shown,
    };
  },

  /**
   * The connection's first command (decision 4): labels for the question. Neither is proof.
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-hello"]} args
   */
  "agent-hello"(conn, state, { client, via, ctl, session }) {
    state.agent = {
      // No MCP client may pass as a conversation (docs/specs/builtin-agent.md Behaviour 31).
      client: mcpClientName(client.name),
      ...(client.version ? { version: client.version } : {}),
      ...(via ? { via } : {}),
    };
    AgentGate.connect(conn, state.agent, session);
    // An older vimma-ctl keeps its own tools, since every command is checked here all the same;
    // the user learns why an agent lacks newer ones (spec ship-vimma-ctl, decision 6).
    // Once per client name and version a session, so a client that reconnects, or opens
    // connection after connection, cannot keep the notice line for itself.
    const vimma = lazy.AppConstants.MOZ_APP_VERSION_DISPLAY;
    if (ctlIsCurrent(ctl, vimma)) currentCtl.add(conn);
    const notice = ctlVersionNotice(ctl, vimma);
    const key = `${client.name}\0${ctl ?? ""}`;
    if (notice && !ctlNoticed.has(key)) {
      ctlNoticed.add(key);
      AgentGate.notify(notice, { hold: true });
    }
    const agent = WorkspaceStore.agent;
    return { workspace: agent?.name ?? WorkspaceStore.agentName ?? "agent", exists: !!agent };
  },

  "agent-ping"() {
    return {};
  },

  /**
   * Withdraw the question of this connection's request `id`, if it still waits (decision 17).
   * Another connection's requests are not in `state`, so out of reach.
   * @param {ConnId} _conn @param {AgentConn} state @param {AgentArgs["agent-cancel"]} args
   */
  "agent-cancel"(_conn, state, { id }) {
    const cancel = state.cancels?.get(id);
    if (!cancel) {
      // A request between questions (a step whose read would ask next) asks no more.
      if (state.running?.has(id)) (state.withdrawn ??= new Set()).add(id);
      return { cancelled: false };
    }
    state.cancels?.delete(id);
    cancel();
    return { cancelled: true };
  },

  /**
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-tabs"]} _args
   * @param {number | undefined} rid
   */
  async "agent-tabs"(conn, state, _args, rid) {
    const agent = agentWorkspace(conn);
    await ask(conn, "agent-tabs", { count: agentTabs(agent, conn).length }, state, rid);
    // The list as it is now, checked again (decision 7).
    const now = agentWorkspace(conn);
    if (now.id !== agent.id) throw denied("changed");
    return {
      tabs: agentTabs(now, conn, true).map(({ tab }) => ({
        id: tabId(tab),
        url: pageUrl(tabUrl(tab)),
        title: pageTitle(tab),
        loading: tab.hasAttribute("busy") || tab.hasAttribute("pending") || !tab.linkedPanel,
      })),
    };
  },

  /**
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-read"]} args
   * @param {number | undefined} rid
   * @param {number} [until]  a step's read: when its question is withdrawn (stepRead)
   */
  async "agent-read"(conn, state, args, rid, until) {
    const { tab: id, format = "markdown", max_chars, overview, section, find, offset } = args;
    // A part (docs/specs/lean-page-reading.md Design 2, 10): without one the whole text, as
    // today, so that a script's read keeps its result.
    const parted =
      overview === true || section !== undefined || find !== undefined || offset !== undefined;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    await ask(conn, "agent-read", what, state, rid, until);
    const { win, tab } = stillAsAsked(agent, id, what.url, conn);
    const most = Math.min(McpHost.config?.maxReadChars ?? DEFAULT_MAX_READ, MAX_READ_CHARS);
    const limit = Math.min(max_chars ?? Infinity, most);
    // A part is cut from the whole text up to the read cap, as a read without max_chars gets it:
    // a section or range past max_chars characters is still in it (Design 4, 6).
    const extracted = parted ? most : limit;
    const wg = await loadedPage(win, tab, what.url, agent.userContextId);
    let extractor;
    try {
      extractor = wg.getActor("PageExtractor");
    } catch {
      throw new AgentError("failed", "Vimma cannot read this page (an error page or a viewer)");
    }
    const options = {
      removeBoilerplate: true,
      useSimpleText: format === "text",
      sufficientLength: extracted,
      sourceUrl: what.url,
    };
    const extractBy = Date.now() + EXTRACT_TIMEOUT_MS;
    /** @type {unknown} */
    let result;
    try {
      result = await within(EXTRACT_TIMEOUT_MS, extractor.getText(options));
    } catch (e) {
      // Firefox's extractor fails on a page with an SVG link (issue #1830): its reply cannot be
      // cloned (DataCloneError), or its markdown of blocks inside the link throws (TypeError).
      // The text alone, then, read again in the page's process, within the same time.
      const name = e && typeof e === "object" && "name" in e ? e.name : null;
      if (name !== "DataCloneError" && name !== "TypeError") throw e;
      const left = Math.max(0, extractBy - Date.now());
      result = { text: await within(left, AgentActors.agentText(wg, options)) };
    }
    // The page's process's answer (PageExtractorChild), checked as any.
    const read = fieldOf(result, "text");
    if (typeof read !== "string") {
      throw new AgentError("failed", "Vimma could not read text from this page");
    }
    // The extractor resolves each link against the page's URL, user name and password included;
    // a link to the page itself it leaves on a null principal's URL, given the page's here.
    let { text, truncated } = cut(
      wf(markdownWithoutUserinfo(markdownInPageLinks(read, what.url))),
      extracted,
    );
    /** @type {import("../core/page-parts.mjs").ReadPartInfo | undefined} */
    let part;
    if (parted) {
      // The outline, forms and counts from the live page (Design 3); a page that does not
      // answer gives none, and its overview and finds stand on the text alone.
      // Asked of the document the text came from; one gone since gives none.
      const live = await AgentActors.agentOutline(wg, OUTLINE_TIMEOUT_MS);
      const got = readPart(
        text,
        { url: what.url, ...(live ?? { outline: [], forms: [], counts: {} }) },
        {
          ...(overview === true ? { overview } : {}),
          ...(section !== undefined ? { section } : {}),
          ...(find !== undefined ? { find } : {}),
          ...(offset !== undefined ? { offset } : {}),
          links: args.links === true,
          maxChars: limit,
        },
      );
      if ("error" in got) {
        // The count names the outline of the page asked about, never one it navigated to.
        stillAsAsked(agent, id, what.url, conn);
        throw new AgentError("invalid-args", got.error);
      }
      // Every part within the read cap, as the whole text is (Behaviour 7).
      const capped = cut(wf(got.text), most);
      text = capped.text;
      truncated ||= capped.truncated;
      part = got.part;
    }
    const picked = await VimmaActors.selection(
      tab.linkedBrowser,
      overview === true ? Math.min(limit, PAGE_PARTS.opening) : limit,
    );
    /** @type {string | null} */
    let selection = picked === null ? null : wf(picked);
    let language = null;
    try {
      const meta = fieldOf(await extractor.getPageMetadata(), "language");
      language = typeof meta === "string" && meta ? wf(meta) : null;
    } catch {
      // metadata is a nicety; the text stands without it
    }
    const title = pageTitle(tab);
    const background = !(tab.selected && Services.focus.activeWindow === win);
    // Last, once everything is collected (security.md M8): the page may have navigated or the
    // tab moved while it was read, and then nothing of it is sent.
    stillAsAsked(agent, id, what.url, conn);
    // Page JS can set the selection, so it is as untrusted as the text.
    const reply = () => ({
      url: pageUrl(what.url),
      title,
      text: wrapUntrusted(text),
      truncated,
      selection: selection === null ? null : wrapUntrusted(selection),
      language,
      background,
      ...(part ? { part } : {}),
    });
    // The whole reply line must fit the protocol's 1 MiB (decision 4): cut the longer of the
    // text and the selection until it does.
    while (jsonBytes(reply()) > MAX_LINE_LENGTH - REPLY_OVERHEAD) {
      truncated = true;
      if (selection !== null && jsonBytes(selection) >= jsonBytes(text)) {
        const n = Math.floor([...selection].length * 0.9);
        selection = n > 0 ? cut(selection, n).text : null;
      } else if (text.length) {
        text = cut(text, Math.floor([...text].length * 0.9)).text;
      } else {
        throw new AgentError("failed", "the page's reply does not fit the protocol's line");
      }
    }
    return reply();
  },

  /**
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-open"]} args
   * @param {number | undefined} rid
   */
  async "agent-open"(
    conn,
    state,
    { url, tab: id, elements = false, query, kinds, hrefs, read = false },
    rid,
  ) {
    // The call's end for a read after the step (lean-page-reading Design 13).
    const readBy = Date.now() + STEP_READ_MS;
    let agent = agentWorkspace(conn);
    const uri = agentUri(url);
    const into = id === undefined ? null : findAgentTab(agent, id, conn);
    const current = into ? describeTab(into.tab) : null;
    // The tab's own URL is `current`; `url` is what it would load.
    const what = {
      url: uri.spec,
      host: uri.host,
      ...(current ? { tab: current.tab, title: current.title, current: current.url } : {}),
      ...(elements ? { elements: true } : {}),
    };
    // Checked before the question too, as clicks and fills are: without a grant every open
    // asks, and an open over the rate must not be asked. Only the take after it counts. A load
    // into a tab adds none, so it has the load rate (decision 46).
    const [rate, calls] = into ? [loads, "loads"] : [opens, "new tabs"];
    if (!rate.can(conn, Date.now())) {
      throw rateDenied(rate, conn, calls);
    }
    if (elements) takeListSlot(conn, "vimma_open", what);
    const site = siteOfUrl(uri.spec);
    await askAddress(conn, "agent-open", what, state, rid, site);
    if (!rate.take(conn, Date.now())) {
      throw rateDenied(rate, conn, calls);
    }
    /**
     * The open's result: with `elements`, once the page it loaded is ready, its list too; with
     * `read`, then its overview (lean-page-reading Design 13).
     * @param {Win} win @param {Tab} tab @param {number} before  the top document it replaces
     */
    const opened = async (win, tab, before, from = "") => {
      const browser = tab.linkedBrowser;
      // agent-task-sites T6: under a grant, a redirect of this load to a site outside the task's
      // is stopped before it is sent; the agent may open that address, which asks.
      if (granted(conn)) {
        RedirectGuard.watch(browser, site, {
          taskSite: (s) => isTaskSite(conn, s),
          onStop: (host) =>
            AgentGate.note(
              conn,
              "vimma_open",
              { ...what, detail: `${uri.spec} · stopped a redirect to ${host}` },
              "stopped",
              "redirect",
            ),
        });
      }
      if (!elements && !read) return { tab: tabId(tab) };
      /** The host of a redirect the guard stopped, which ends the wait. */
      let stopped = "";
      const guard = RedirectGuard.stopped(browser).then((host) => {
        stopped = host;
        // A watch that ended without a stop leaves the wait to the load.
        return host ? false : new Promise(() => {});
      });
      const until = Date.now() + LOAD_TIMEOUT_MS;
      // A URL that differs from the page's only by its fragment stays in the same document.
      const unhashed = (/** @type {string} */ u) => u.replace(/#.*$/s, "");
      const sameDocument = uri.spec.includes("#") && unhashed(uri.spec) === unhashed(from);
      // A tab closed during the wait ends it at once: stepList then refuses it.
      /** @type {() => void} */
      let unlisten = () => {};
      const closed = new Promise((resolve) => {
        const onClose = () => resolve(false);
        tab.addEventListener("TabClose", onClose, { once: true });
        unlisten = () => tab.removeEventListener("TabClose", onClose);
      });
      const ready = () =>
        Promise.race([
          AgentAct.ready(
            browser,
            (wg) =>
              !wg.isInitialDocument &&
              (wg.innerWindowId !== before || (sameDocument && tabUrl(tab) === uri.spec)),
            until,
          ),
          /** @type {Promise<boolean>} */ (closed),
          /** @type {Promise<boolean>} */ (guard),
        ]);
      try {
        const list = elements
          ? await stepList(conn, "vimma_open", what, agent, win, tab, ready, {
              query,
              kinds,
              hrefs,
            })
          : null;
        const page =
          read && !stopped
            ? await stepRead(conn, state, rid, "vimma_open", what, agent, win, tab, ready, readBy)
            : null;
        if (stopped) {
          throw new AgentError(
            "failed",
            `Vimma stopped a redirect to ${wf(stopped)}, a site this task has not used; ` +
              "open that address with vimma_open to ask the user",
          );
        }
        return { tab: tabId(tab), ...list, ...page };
      } finally {
        unlisten();
      }
    };
    if (current) {
      const { win, tab } = stillAsAsked(agent, current.tab, current.url, conn);
      const before = docOf(tab.linkedBrowser);
      // A download of this load is this connection's (decision 31): its grant covers it.
      AgentDownloads.openedBy(tab.linkedBrowser, conn, uri.spec);
      tab.linkedBrowser.loadURI(uri, { triggeringPrincipal: agentPrincipal(tab.userContextId) });
      return opened(win, tab, before, current.url);
    }
    if (!sameAgentWorkspace(agent, conn)) throw denied("changed");
    // A conversation deleted while the open was asked gets no tab, and no container made for it.
    if (isBuiltinConn(conn) && !AgentGate.isConnected(conn)) throw denied("changed");
    // A conversation's first tab makes its container (agent-chat-v2 Behaviour 36).
    agent = agentWorkspace(conn, { create: true });
    const principal = agentPrincipal(agent.userContextId);
    // The most recently focused normal window, in the background (decision 10): the agent's
    // container explicitly, so no routing rule moves it, and no workspace switch.
    const win =
      lazy.BrowserWindowTracker.getTopWindow({ private: false, allowPopups: false }) ??
      normalWindows()[0];
    const ww = win && WindowWorkspaces.get(win);
    if (!win || !ww?.model) throw new AgentError("failed", "no normal browser window to open in");
    const tab = ww.quietly(() =>
      win.gBrowser.addTab(uri.spec, {
        triggeringPrincipal: principal,
        userContextId: agent.userContextId,
        inBackground: true,
        skipAnimation: true,
      }),
    );
    if (isBuiltinConn(conn)) {
      AgentTabOwners.give(tab, conn);
      usedTab(tab, conn);
    }
    AgentDownloads.openedBy(tab.linkedBrowser, conn, uri.spec);
    if (!elements && !read) return opened(win, tab, 0);
    // The page it waits for loads at foreground priority, as on a tab the command names.
    const release = raisePriority(tab.linkedBrowser);
    return opened(win, tab, 0).finally(release);
  },

  /**
   * Vimma's own page keys in an agent tab, in the background (mcp-drive D8-D17): parsed and
   * whitelisted in core before anything is asked, refused while the user is using the tab.
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-keys"]} args
   * @param {number | undefined} rid
   */
  async "agent-keys"(conn, state, { tab: id, keys }, rid) {
    const agent = agentWorkspace(conn);
    const parsed = parseAgentKeys(keys);
    if (!parsed.ok) throw new AgentError("invalid-args", parsed.error);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index, keys: shownKeys(parsed.steps) };
    /**
     * A denial outside the gate goes into `:mcp log` too (D14, M23).
     * @param {LogOutcome & string} outcome @param {unknown} [error]
     */
    const refuse = (outcome, error = denied(outcome)) => {
      AgentGate.note(conn, "vimma_keys", what, outcome);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot be retried
    // in a loop, nor used to watch unasked whether the user is typing in a tab (D15).
    if (!keyCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(keyCalls, conn, "vimma_keys calls"));
    }
    if (inUse(asked.tab.linkedBrowser)) throw refuse("in-use");
    // mcp-checkpoints C6: a key that acts (a follow, gu, gU, H, L) on a page where it may pay
    // asks as a payment. The first such step, on the page as it is now, is asked in the call's
    // own question, so one step never asks twice; later ones ask when they come (`askPay`).
    const first = firstActing(parsed.steps);
    const firstPay = first ? await payStep(asked.tab.linkedBrowser, conn, first.step) : null;
    // The link the question named: a list made while it waits may give its label to another.
    const firstLink =
      first?.step.action === "hint.follow"
        ? linkOf(asked.tab.linkedBrowser, conn, first.step)
        : null;
    const pageAsked = docOf(asked.tab.linkedBrowser);
    // A key step shows the call's keys, not only its own, so the yes covers nothing unseen.
    if (firstPay) {
      Object.assign(what, { pay: firstPay.keys ? { ...firstPay, keys: what.keys } : firstPay });
      Object.assign(what, await pageFacts(conn, asked.tab));
    }
    const outcome = await ask(conn, "agent-keys", what, state, rid, undefined, !!firstPay);
    let found;
    try {
      found = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e);
    }
    const { win, tab } = found;
    if (inUse(tab.linkedBrowser)) throw refuse("in-use");
    const deadline = Date.now() + KEYS_CALL_MS;
    // A lazy tab (restored, or unloaded under memory pressure) loads first, in the background.
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      await loadedPage(win, tab, what.url, agent.userContextId);
    }
    const principal = agentPrincipal(agent.userContextId);
    /** Each load is this connection's: the load rate, its downloads (D12, decision 46). */
    const countLoad = (/** @type {string} */ url) => {
      if (!loads.take(conn, Date.now())) return false;
      AgentDownloads.openedBy(tab.linkedBrowser, conn, url);
      return true;
    };
    const result = await AgentShot.acting(tab.linkedBrowser, () =>
      AgentDrive.run(tab, parsed.steps, {
        conn,
        // D18: a follow to another site is a vimma_open of its URL, asked unless the connection's
        // grant is in force; the tab and the page it replaces are shown as for any open.
        askOpen: async (url, until) => {
          const uri = agentUri(url);
          const now = describeTab(tab);
          const open = { url: uri.spec, host: uri.host, tab: now.tab, title: now.title };
          try {
            await ask(conn, "agent-open", { ...open, current: now.url }, state, rid, until);
            return null;
          } catch (e) {
            return /** @type {AgentError} */ (e).reason ?? "user";
          }
        },
        // D14, M23: a follow goes into `:mcp log` with the URL it loaded, and under a grant its
        // notice names the host.
        followed: (url, keys) => {
          const uri = agentUri(url);
          AgentGate.note(
            conn,
            "vimma_keys",
            { title: what.title, keys: `${keys} → ${uri.spec}` },
            "followed",
          );
          if (outcome.grant) {
            AgentGate.announce(
              conn,
              "vimma_keys",
              { ...what, followed: uri.host },
              outcome.grant.until,
            );
          }
        },
        // mcp-checkpoints C1, C6: a step that may pay asks under any grant, y or n only.
        askPay: async (step, index, found, until) => {
          const browser = tab.linkedBrowser;
          const already =
            firstPay &&
            first?.index === index &&
            docOf(browser) === pageAsked &&
            (step.action !== "hint.follow" || found?.target === firstLink?.target);
          if (already) return null;
          const pay = await payStep(browser, conn, step, found);
          if (!pay) return null;
          const at = {
            ...describeTab(tab),
            index: what.index,
            keys: step.keys,
            pay,
            ...(await pageFacts(conn, tab)),
          };
          try {
            await ask(conn, "agent-keys", at, state, rid, until, true);
            return null;
          } catch (e) {
            return /** @type {AgentError} */ (e).reason ?? "user";
          }
        },
        canLoad: () => loads.can(conn, Date.now()),
        stillAgent: () =>
          sameAgentWorkspace(agent, conn) && !win.closed && isAgentTab(win, tab, agent, conn),
        load: (url) => {
          const uri = agentUri(url);
          if (!countLoad(uri.spec)) return false;
          tab.linkedBrowser.loadURI(uri, { triggeringPrincipal: principal });
          return true;
        },
        countLoad,
        deadline,
      }),
    );
    // A call that stopped early says so in the log, after its yes or grant (M23).
    if (result.stopped) AgentGate.note(conn, "vimma_keys", what, "stopped", result.stopped);
    return result;
  },

  /**
   * The agent workspace brought to the front with one agent tab selected (mcp-drive D2-D7):
   * always asked, never under a grant, and applied only to the normal window that holds the
   * tab, through the ordinary workspace switch, so ctrl+^ returns. No window is raised or
   * focused.
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-show"]} args
   * @param {number | undefined} rid
   */
  async "agent-show"(conn, state, { tab: id }, rid) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Counted when asked, before the question, so a refused show cannot loop (D7).
    if (!showCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_show", what, "busy");
      throw rateDenied(showCalls, conn, "vimma_show calls");
    }
    // agent-task-sites T7: whether the page is on a site the task has not used, and asks for a
    // password or a card.
    Object.assign(what, await pageFacts(conn, asked.tab));
    // AgentQueue asks vimma_show every time whatever is passed (ALWAYS_ASK); always is said here
    // too, so the gate's own options agree (D4).
    await ask(conn, "agent-show", what, state, rid, undefined, true);
    let found;
    try {
      found = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      AgentGate.note(conn, "vimma_show", what, "changed");
      throw e;
    }
    const { win, tab } = found;
    // normalWindows() never lists a private window, so this is a normal one (D5).
    const ww = WindowWorkspaces.get(win);
    const before = ww?.model?.active;
    const refused = ww ? ww.showTab(tab) : "no workspaces in that window";
    if (refused) {
      // After a yes the log holds `yes`; this row says the show did not happen (M23).
      AgentGate.note(conn, "vimma_show", what, "failed");
      throw new AgentError("failed", refused);
    }
    const label = { client: state.agent?.client, via: state.agent?.via };
    const answered = AgentUi.askingWindow();
    const where = {
      otherWindow: !!answered && answered !== win,
      // Already on the agent workspace: only the tab changed, and ctrl+^ goes elsewhere.
      switched: before !== ww?.model?.active,
    };
    AgentGate.notify(shownNotice({ tool: "vimma_show", conn, label, what }, where));
    return { shown: true };
  },

  /**
   * One of the user's bookmarklets, named by its exact title, run in an agent tab's page
   * (docs/specs/bookmarklets.md B12-B16; security.md M63). Only at `[bookmarks] bookmarklets =
   * "agent"`, refused before anything else below it (B13). The agent sends a title, never
   * script: the URL that runs is the stored bookmark's, read again after the yes (B15). Always
   * asked, never under a grant (B14). The result says only that it ran (B16).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-bookmarklet"]} args
   * @param {number | undefined} rid
   */
  async "agent-bookmarklet"(conn, state, { tab: id, name }, rid) {
    if (bookmarkletsSetting() !== "agent") throw new AgentError("failed", AGENTS_OFF);
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const base = { ...describeTab(asked.tab), index: asked.index };
    /**
     * Logs a call that ended before or after the question (M23), and returns its error.
     * @param {LogOutcome} outcome @param {unknown} error @param {GateWhat} [what]
     */
    const refuse = (outcome, error, what = base) => {
      AgentGate.note(conn, "vimma_bookmarklet", what, outcome);
      return error;
    };
    // Counted before the bookmark is looked up, so titles cannot be probed quickly (B16).
    if (!bookmarkletCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(bookmarkletCalls, conn, "vimma_bookmarklet calls"));
    }
    // One refusal for none and for several, so the agent learns no more than whether exactly
    // one bookmarklet has the title, at the rate above (B16).
    const named = await bookmarkletsNamed(name);
    const bookmark = named.length === 1 ? named[0] : undefined;
    if (!bookmark) throw refuse("failed", new AgentError("failed", NOT_ONE_BOOKMARKLET));
    if (!bookmarkletPage(asked.tab.linkedBrowser)) {
      throw refuse("failed", new AgentError("failed", "bookmarklets run only on web pages"));
    }
    if (inUse(asked.tab.linkedBrowser)) throw refuse("in-use", denied("in-use"));
    const what = { ...base, bookmarklet: bookmark.path };
    // AgentQueue asks it every time (ALWAYS_ASK); always is said here too (B14).
    await ask(conn, "agent-bookmarklet", what, state, rid, undefined, true);
    // The bookmark as stored now: a change to it while the question waited runs nothing (B15).
    const stored = await fetchBookmark(bookmark.guid);
    if (!stored || stored.url !== bookmark.url || stored.title !== bookmark.title) {
      throw refuse("changed", denied("changed"), what);
    }
    // Then the tab and its page as asked (M8), right before the run, with no await between.
    let found;
    try {
      found = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const browser = found.tab.linkedBrowser;
    if (inUse(browser)) throw refuse("in-use", denied("in-use"), what);
    // The level may have changed while the question waited: decided again, as the agent.
    const decided = bookmarkletDecision({
      url: stored.url,
      setting: bookmarkletsSetting(),
      by: "agent",
      where: "current",
    });
    if (decided.kind !== "run") {
      const text = decided.kind === "refuse" ? decided.text : "only a bookmarklet can be run";
      throw refuse("failed", new AgentError("failed", text), what);
    }
    const refused = runBookmarklet(browser, stored.url, { popups: false });
    if (refused) throw refuse("failed", new AgentError("failed", refused), what);
    return { ran: true };
  },

  /**
   * The buttons, fields, links and other clickable elements on screen in an agent tab, with
   * labels (mcp-forms F2-F7): read-only, so it runs while the user uses the tab (F27); nothing
   * on the page is touched and the tab stays in the background (M25).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-elements"]} args
   * @param {number | undefined} rid
   */
  async "agent-elements"(conn, state, { tab: id, query, kinds, hrefs, full = false }, rid) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Counted when asked, before the question, so a refused list cannot loop (F26).
    if (!elementCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_elements", what, "busy");
      throw rateDenied(elementCalls, conn, "vimma_elements calls");
    }
    await ask(conn, "agent-elements", what, state, rid);
    /** After the yes, and once the list is made, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_elements", what, "changed");
        throw e;
      }
    };
    const { win, tab } = still();
    // A lazy tab (restored, or unloaded under memory pressure) loads first, in the background.
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      await loadedPage(win, tab, what.url, agent.userContextId);
    }
    // Only once the tab is as asked: a list of a page that moved on leaves no labels (M25).
    const listed = await pageElements(conn, tab, still, { query, kinds, hrefs, full });
    if ("refused" in listed) {
      AgentGate.note(conn, "vimma_elements", what, "failed");
      throw new AgentError("failed", listed.refused);
    }
    // A page sets its URL and title: capped, so the reply stays within its 1 MiB line.
    return {
      url: pageUrl(what.url),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...listed,
    };
  },

  /**
   * An image of an agent tab's viewport (mcp-forms F18-F21): read-only, so it runs while the user
   * uses the tab (F27); taken in the background, the tab never selected or shown (M25), and
   * refused while a sensitive field on screen has a value. With `labels`, the labels of the
   * connection's current `vimma_elements` list of the page are drawn on it, if it has not
   * scrolled since.
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-screenshot"]} args
   * @param {number | undefined} rid
   */
  async "agent-screenshot"(conn, state, { tab: id, labels = false, full = false }, rid) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Only a web page is captured (F18): refused before anything is asked or counted, and
    // AgentShot checks the page's principal again around the drawing.
    if (!/^https?:/i.test(what.url)) {
      throw new AgentError("failed", "screenshots are taken only of http and https pages");
    }
    // Counted when asked, before the question, so a refused screenshot cannot loop (F21).
    if (!shotCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_screenshot", what, "busy");
      throw rateDenied(shotCalls, conn, "vimma_screenshot calls");
    }
    await ask(conn, "agent-screenshot", what, state, rid);
    /** After the yes, and once the image is made, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_screenshot", what, "changed");
        throw e;
      }
    };
    const { win, tab } = still();
    // A lazy tab (restored, or unloaded under memory pressure) loads first, in the background.
    if (!tab.linkedPanel || tab.hasAttribute("pending")) {
      await loadedPage(win, tab, what.url, agent.userContextId);
    }
    const browser = tab.linkedBrowser;
    /** @type {Map<string, HintTarget> | null} */
    let drawn = null;
    let stale = false;
    if (labels) {
      const list = AgentDrive.elementLabels(conn, browser);
      const now = list ? await VimmaActors.scrollPosition(browser) : null;
      const moved = !list?.scroll || !now || now.x !== list.scroll.x || now.y !== list.scroll.y;
      if (list && !moved) drawn = list.byLabel;
      else stale = true;
    }
    let shot;
    try {
      shot = await AgentShot.capture(win, tab, drawn, full);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-screenshot:", e);
      shot = { refused: "Vimma could not take a screenshot of this page" };
    }
    if ("refused" in shot) {
      AgentGate.note(conn, "vimma_screenshot", what, "failed");
      throw new AgentError("failed", shot.refused);
    }
    // Last, once the image is made (M8): a page that moved on meanwhile is not sent.
    still();
    return {
      url: pageUrl(what.url),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      mimeType: shot.mimeType,
      data: shot.data,
      width: shot.width,
      height: shot.height,
      ...(labels ? { labels: shot.drawn } : {}),
      ...(stale ? { stale: true } : {}),
    };
  },

  /**
   * An agent tab's script errors, its page's console errors and warnings, and its failed requests
   * (mcp-forms F22-F24; security.md M30, M31): read-only, so it runs while the user uses the tab
   * (F27). Nothing runs in the page: the errors come from Firefox's own caches and the requests
   * from AgentConsole's log; the tab stays in the background (M25).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-console"]} args
   * @param {number | undefined} rid
   */
  async "agent-console"(conn, state, { tab: id, since = 0 }, rid) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    // Only a web page's (as F2): a privileged about: page, the start page or a local file moved
    // into the agent workspace is not the agent's to read. Refused before anything is asked.
    if (!/^https?:/i.test(what.url)) {
      throw new AgentError("failed", "console output is read only of http and https pages");
    }
    // Counted when asked, before the question, so a refused read cannot loop (F26).
    if (!consoleCalls.take(conn, Date.now())) {
      AgentGate.note(conn, "vimma_console", what, "busy");
      throw rateDenied(consoleCalls, conn, "vimma_console calls");
    }
    await ask(conn, "agent-console", what, state, rid);
    /** After the yes, and once the lists are made, the tab must still be as asked (M8). */
    const still = () => {
      try {
        return stillAsAsked(agent, id, what.url, conn);
      } catch (e) {
        AgentGate.note(conn, "vimma_console", what, "changed");
        throw e;
      }
    };
    const { tab } = still();
    let read;
    try {
      read = await AgentConsole.read(tab.linkedBrowser, since);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-console:", e);
      AgentGate.note(conn, "vimma_console", what, "failed");
      throw new AgentError("failed", "Vimma could not read this page's errors");
    }
    still();
    return {
      url: pageUrl(what.url),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...read,
    };
  },

  /**
   * A click on one element of an agent tab, by its label from the connection's last
   * `vimma_elements` there (mcp-forms F8-F11, F15-F17; security.md M26, M28, M29): refused
   * before the question when it is not clickable, asked every time when it submits a form or may
   * pay (mcp-checkpoints C1, C6; M33), and run in the background with the child's `click()`. A
   * tab the user is using is `in-use` (F27).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-activate"]} args
   * @param {number | undefined} rid
   */
  async "agent-activate"(
    conn,
    state,
    { tab: id, label, elements = false, query, kinds, hrefs, read = false },
    rid,
  ) {
    // The call's end for a read after the step (lean-page-reading Design 13).
    const readBy = Date.now() + STEP_READ_MS;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const browser = asked.tab.linkedBrowser;
    const base = {
      ...describeTab(asked.tab),
      index: asked.index,
      label,
      detail: label,
      ...(elements ? { elements: true } : {}),
    };
    /**
     * A refusal outside the gate goes into `:mcp log` too (M23, M32).
     * @param {LogOutcome} outcome @param {unknown} error @param {GateWhat} [what]
     */
    const refuse = (outcome, error, what = base) => {
      AgentGate.note(conn, "vimma_activate", what, outcome);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot loop (F26).
    if (!actCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(actCalls, conn, ACT_CALLS));
    }
    if (elements) takeListSlot(conn, "vimma_activate", base);
    if (inUse(browser)) throw refuse("in-use", denied("in-use"));
    const found = AgentDrive.element(conn, browser, label);
    if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
    let checked;
    try {
      checked = await AgentAct.clickable(browser, found.target, label);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-activate:", e);
      checked = { refused: "Vimma could not check this element" };
    }
    if ("refused" in checked) {
      throw refuse("failed", new AgentError("failed", checked.refused));
    }
    // A click may load a page, which takes the load rate (F11): a yes must not end in "too many loads".
    if (!loads.can(conn, Date.now())) {
      throw refuse("busy", rateDenied(loads, conn, "loads"));
    }
    const element = checked.element;
    /** @type {{ method: string, action: string, host: string, fields: number } | undefined} */
    let submit;
    if (element.submit) {
      let host = "";
      try {
        host = Services.io.newURI(element.submit.action).host;
      } catch {
        // no host to show in bold
      }
      submit = { ...element.submit, action: wf(element.submit.action), host: wf(host) };
    }
    // mcp-checkpoints C6: a click that may pay; Behaviour 4: what a submission sends.
    const pay = await AgentAct.payment(browser, { target: found.target, text: element.text });
    const sent = submit ? await AgentAct.sent(found.target, "click") : null;
    // mcp-consequence K1-K5: under a grant a form that pays nothing and sends no text, personal
    // details, secret or file runs unasked; `a` on the question of one that may be allowed makes
    // its button on this site run so for the rest of the grant.
    /** @type {true | string | undefined} */
    let covered;
    /** @type {{ site: string, key: string } | null} */
    let here = null;
    if (submit && element.submit && !pay) {
      const step = { pay: false, sent };
      const site = siteOfTab(asked.tab);
      const key = mayAllowHere(step)
        ? allowanceKey({
            site,
            method: element.submit.method,
            action: element.submit.action,
            text: element.text ?? "",
          })
        : null;
      if (key) here = { site: wf(site), key };
      covered = isConsequential(step) ? (key ?? undefined) : true;
    }
    // docs/specs/agent-typed-sends.md Y1-Y3: a click that sends no form and follows no link, in a
    // document where the agent typed text or personal details, may be a script sending them: it
    // asks as such a form does, and `a` allows that button on this site for the rest of the grant.
    /** @type {(import("../core/agent-checkpoint.mjs").SentFields & { text: string, site: string }) | null} */
    let typed = null;
    /** The generation of the typed fields the question shows, which the click names (Y4). */
    let typedGen = /** @type {number | undefined} */ (undefined);
    // Y5: a button, or a link that leads to no other document (`javascript:`, or this page with
    // another fragment), as a page's script sends from; not an option, tab or other clickable.
    const scriptLink =
      !!element.href &&
      (/^javascript:/i.test(element.href) ||
        element.href.replace(/#.*$/s, "") === tabUrl(asked.tab).replace(/#.*$/s, ""));
    const sends = element.kind === "button" ? !element.href : scriptLink;
    if (!element.submit && !pay && sends) {
      const left = await AgentAct.typed(found.target);
      typedGen = left?.gen;
      const step = { pay: false, sent: left };
      if (!left || ((left.fields.length > 0 || left.more > 0) && isConsequential(step))) {
        const site = siteOfTab(asked.tab);
        const key = mayAllowHere(step)
          ? allowanceKey({
              site,
              method: "script",
              action: tabUrl(asked.tab),
              text: element.text ?? "",
            })
          : null;
        if (key) here = { site: wf(site), key };
        covered = key ?? undefined;
        typed = {
          ...(left
            ? { fields: left.fields, hidden: left.hidden, more: left.more }
            : { fields: [], hidden: 0, more: 0, unread: /** @type {true} */ (true) }),
          text: wf(element.text ?? ""),
          site: wf(site),
        };
      }
    }
    const grantedNow = granted(conn);
    const what = {
      ...base,
      kind: element.kind,
      text: wf(element.text ?? ""),
      detail: wf(actDetail(label, element)),
      ...(submit ? { submit } : {}),
      // The marks of K2 decided whether it asks; the question and the log show what it sends.
      ...(sent ? { sent: unmarked(sent) } : {}),
      ...(pay ? { pay } : {}),
      ...(pay ? await pageFacts(conn, asked.tab) : {}),
      ...(typed ? { typed } : {}),
      ...(here && grantedNow ? { here } : {}),
    };
    // F15, mcp-checkpoints C1: a submission or a payment asks every time, also under a grant,
    // and its yes neither makes nor ends a grant, but for a form the grant covers (above).
    await ask(
      conn,
      "agent-activate",
      what,
      state,
      rid,
      undefined,
      !!submit || !!pay || !!typed,
      covered,
    );
    let found2;
    try {
      found2 = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const { win, tab } = found2;
    if (inUse(tab.linkedBrowser)) throw refuse("in-use", denied("in-use"), what);
    const result = await AgentShot.acting(tab.linkedBrowser, () =>
      AgentAct.activate(tab.linkedBrowser, found.target, {
        // agent-typed-sends Y4: the child clicks only while no fill came after the question.
        ...(typedGen !== undefined ? { typed: typedGen } : {}),
        // The child clicks only if the element still submits there, and lets only that through.
        submit: element.submit
          ? {
              method: element.submit.method,
              action: element.submit.action,
              // mcp-consequence K1, K5: what the child checks again just before the press.
              ...(covered === true ? { check: "harmless" } : {}),
              ...(typeof covered === "string" ? { check: "allowed" } : {}),
            }
          : null,
        href: element.href ?? null,
        inUse: () => inUse(tab.linkedBrowser),
      }),
    );
    if ("refused" in result) {
      if (result.blocked) {
        const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
        AgentGate.note(conn, "vimma_activate", stopped, "stopped", "unasked submission");
      }
      throw refuse("failed", new AgentError("failed", result.refused), what);
    }
    if (result.navigated) {
      // The page the labels named is gone, and the load was this connection's.
      AgentDrive.drop(conn, tab.linkedBrowser);
      loads.take(conn, Date.now());
    }
    const now = WorkspaceStore.agent;
    if (!now || now.id !== agent.id || win.closed || !isAgentTab(win, tab, agent, conn)) {
      // The tab left the agent workspace while the click's page loaded: nothing of it is said.
      AgentGate.note(conn, "vimma_activate", what, "stopped", "changed");
      throw new AgentError("failed", "the tab left the agent workspace after the click");
    }
    if (result.blocked) {
      // M23, M28: a submission Vimma stopped is a row of its own, naming where it would have gone.
      const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
      AgentGate.note(conn, "vimma_activate", stopped, "stopped", "unasked submission");
    }
    if (result.stopped) AgentGate.note(conn, "vimma_activate", what, "stopped", result.stopped);
    // The page the click left, once it is ready: a page still loading is not listed (#584).
    const list = elements
      ? await stepList(conn, "vimma_activate", what, agent, win, tab, async () => notLoading(tab), {
          query,
          kinds,
          hrefs,
        })
      : null;
    // Then its overview (lean-page-reading Design 13), asked as a read of that page.
    const page = read
      ? await stepRead(
          conn,
          state,
          rid,
          "vimma_activate",
          what,
          agent,
          win,
          tab,
          async () => notLoading(tab),
          readBy,
        )
      : null;
    return {
      url: pageUrl(tabUrl(tab)),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...list,
      ...page,
      loading: result.loading,
      navigated: result.navigated,
      ...(result.dialog ? { dialog: result.dialog } : {}),
      ...(result.blocked ? { blocked: result.blocked } : {}),
      ...(result.stopped ? { stopped: result.stopped } : {}),
      ...(result.changed ? { changed: result.changed } : {}),
    };
  },

  /**
   * Hovers one element of an agent tab, by its label from the connection's last
   * `vimma_elements` there, as a mouse resting on it would (docs/specs/hover.md decision 9;
   * security.md M67); or, with `release`, ends the connection's hover in the tab. A hover is
   * asked, granted, rate-limited with clicks and logged as a click is, refused only for a
   * label that names nothing on an http or https page, and denied while the user uses the tab
   * (F27). It runs in the background through `Vimma:AgentElement`, so the page sees untrusted
   * events, and holds until released. A release is neither asked nor counted: it ends only the
   * hover this connection began, which was asked, and runs page code only when there is one.
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-hover"]} args
   * @param {number | undefined} rid
   */
  async "agent-hover"(conn, state, args, rid) {
    const { tab: id } = args;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const browser = asked.tab.linkedBrowser;
    if (args.release === true) {
      const released = HoverOps.agentRelease(browser, conn);
      return {
        url: pageUrl(tabUrl(asked.tab)),
        title: pageTitle(asked.tab, ELEMENTS_TITLE_MAX),
        released,
      };
    }
    const { label, elements = false, query, kinds, hrefs } = args;
    // A release or the connection's end that overtakes this call ends it (M67).
    const call = HoverOps.agentCall(browser, conn);
    /** The user's own hover in the tab is theirs: an agent's would replace it. */
    const usersTab = (/** @type {MozBrowser} */ b) => inUse(b) || HoverOps.userHovering(b);
    const base = {
      ...describeTab(asked.tab),
      index: asked.index,
      label,
      detail: label,
      ...(elements ? { elements: true } : {}),
    };
    /**
     * A refusal outside the gate goes into `:mcp log` too (M23, M32).
     * @param {LogOutcome} outcome @param {unknown} error @param {GateWhat} [what]
     */
    const refuse = (outcome, error, what = base) => {
      AgentGate.note(conn, "vimma_hover", what, outcome);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot loop (F26).
    if (!actCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(actCalls, conn, ACT_CALLS));
    }
    if (elements) takeListSlot(conn, "vimma_hover", base);
    if (usersTab(browser)) throw refuse("in-use", denied("in-use"));
    const found = AgentDrive.element(conn, browser, label);
    if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
    let checked;
    try {
      checked = await AgentAct.hoverable(browser, found.target);
    } catch (e) {
      // Fixed text: an error's message could carry the page's words past the untrusted header.
      console.error("vimma agent-hover:", e);
      checked = { refused: "Vimma could not check this element" };
    }
    if ("refused" in checked) throw refuse("failed", new AgentError("failed", checked.refused));
    // A hover's handlers may load a page, which takes the load rate (F11).
    if (!loads.can(conn, Date.now())) throw refuse("busy", rateDenied(loads, conn, "loads"));
    const { element } = checked;
    const what = {
      ...base,
      kind: wf(element.kind),
      text: wf(element.text),
      detail: wf(`${label} ${element.kind} "${element.text}"`),
    };
    await ask(conn, "agent-hover", what, state, rid);
    let found2;
    try {
      found2 = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const { win, tab } = found2;
    if (usersTab(tab.linkedBrowser)) throw refuse("in-use", denied("in-use"), what);
    if (!call.stillWanted()) {
      throw refuse(
        "stopped",
        new AgentError("failed", "the hover was released before it ran"),
        what,
      );
    }
    const run = HoverOps.agentBegin(tab.linkedBrowser, found.target, conn);
    const result = await AgentShot.acting(tab.linkedBrowser, () =>
      AgentAct.activate(tab.linkedBrowser, found.target, {
        submit: null,
        href: null,
        inUse: () => usersTab(tab.linkedBrowser),
        hover: true,
        still: call.stillWanted,
      }),
    );
    const hovered = HoverOps.agentRan(
      tab.linkedBrowser,
      run,
      found.target,
      conn,
      !("refused" in result) && !result.navigated,
      element.text,
    );
    if ("refused" in result) {
      if (result.blocked) {
        const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
        AgentGate.note(conn, "vimma_hover", stopped, "stopped", "unasked submission");
      }
      throw refuse("failed", new AgentError("failed", result.refused), what);
    }
    if (result.navigated) {
      // The page the labels named is gone, and the load was this connection's.
      AgentDrive.drop(conn, tab.linkedBrowser);
      loads.take(conn, Date.now());
    }
    const now = WorkspaceStore.agent;
    if (!now || now.id !== agent.id || win.closed || !isAgentTab(win, tab, agent, conn)) {
      HoverOps.agentRelease(tab.linkedBrowser, conn);
      AgentGate.note(conn, "vimma_hover", what, "stopped", "changed");
      throw new AgentError("failed", "the tab left the agent workspace after the hover");
    }
    if (result.blocked) {
      const stopped = { ...what, detail: `${what.detail} · stopped a form to ${result.blocked}` };
      AgentGate.note(conn, "vimma_hover", stopped, "stopped", "unasked submission");
    }
    if (result.stopped) AgentGate.note(conn, "vimma_hover", what, "stopped", result.stopped);
    const list = elements
      ? await stepList(conn, "vimma_hover", what, agent, win, tab, async () => notLoading(tab), {
          query,
          kinds,
          hrefs,
        })
      : null;
    return {
      url: pageUrl(tabUrl(tab)),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...list,
      loading: result.loading,
      navigated: result.navigated,
      hovered: hovered && HoverOps.status(tab.linkedBrowser) !== null,
      ...(result.dialog ? { dialog: result.dialog } : {}),
      ...(result.blocked ? { blocked: result.blocked } : {}),
      ...(result.stopped ? { stopped: result.stopped } : {}),
      ...(result.changed ? { changed: result.changed } : {}),
    };
  },

  /**
   * Fills fields of an agent tab, by their labels from the connection's last `vimma_elements`
   * there (mcp-forms F12-F14; security.md M27): every field is checked before the question and
   * any refused one refuses the call; a fill that submits asks every time (F15, M28); the fields
   * are set in the background, in order, each checked again in its child just before. A tab the
   * user is using is `in-use` (F27). Fills share the clicks' rate (F26).
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-fill"]} args
   * @param {number | undefined} rid
   */
  async "agent-fill"(
    conn,
    state,
    { tab: id, fields, submit: submitArg, elements = false, query, kinds, hrefs, read = false },
    rid,
  ) {
    // The call's end for a read after the step (lean-page-reading Design 13).
    const readBy = Date.now() + STEP_READ_MS;
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const browser = asked.tab.linkedBrowser;
    const labels = fields.map((f) => f.label).join(" ");
    const base = {
      ...describeTab(asked.tab),
      index: asked.index,
      detail: labels,
      ...(elements ? { elements: true } : {}),
    };
    /**
     * A refusal outside the gate goes into `:mcp log` too (M23, M32).
     * @param {LogOutcome} outcome @param {unknown} error @param {GateWhat} [what]
     * @param {string} [why]
     */
    const refuse = (outcome, error, what = base, why) => {
      AgentGate.note(conn, "vimma_fill", what, outcome, why);
      return error;
    };
    // Counted when asked, before anything else is learnt, so a refused call cannot loop (F26).
    if (!actCalls.take(conn, Date.now())) {
      throw refuse("busy", rateDenied(actCalls, conn, ACT_CALLS));
    }
    if (elements) takeListSlot(conn, "vimma_fill", base);
    if (inUse(browser)) throw refuse("in-use", denied("in-use"));
    /** @type {{ label: string, target: HintTarget, value: string | boolean, name: string,
     *   field: import("../core/agent-act.mjs").FillTarget }[]} */
    const steps = [];
    for (const { label, value } of fields) {
      const found = AgentDrive.element(conn, browser, label);
      if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
      let checked;
      try {
        checked = await AgentAct.fillable(browser, found.target, label, value);
      } catch (e) {
        // Fixed text: an error's message could carry the page's words past the untrusted header.
        console.error("vimma agent-fill:", e);
        checked = { refused: "Vimma could not check this field" };
      }
      if ("refused" in checked) throw refuse("failed", new AgentError("failed", checked.refused));
      steps.push({ label, target: found.target, value, name: checked.name, field: checked.field });
    }
    /** @type {{ by: "click" | "form", target: HintTarget, submit: { method: string,
     *   action: string, fields: number } } | null} */
    let submitting = null;
    if (typeof submitArg === "string") {
      const found = AgentDrive.element(conn, browser, submitArg);
      if ("refused" in found) throw refuse("failed", new AgentError("failed", found.refused));
      let checked;
      try {
        checked = await AgentAct.clickable(browser, found.target, submitArg);
      } catch (e) {
        console.error("vimma agent-fill:", e);
        checked = { refused: "Vimma could not check this element" };
      }
      if ("refused" in checked) throw refuse("failed", new AgentError("failed", checked.refused));
      if (!checked.element.submit) {
        const message = `label "${submitArg}" is not a submit button: submit takes a submit button's label, or true`;
        throw refuse("failed", new AgentError("failed", message));
      }
      // The question names the button's form: it must be the one whose fields are filled.
      const key = found.target.form?.key;
      if (!key || steps.some((s) => s.target.form?.key !== key)) {
        const message = `label "${submitArg}" submits another form: submit takes a submit button of the same form as the fields`;
        throw refuse("failed", new AgentError("failed", message));
      }
      submitting = { by: "click", target: found.target, submit: checked.element.submit };
    } else if (submitArg === true) {
      const first = steps[0];
      const key = first?.target.form?.key;
      if (!first || !key || steps.some((s) => s.target.form?.key !== key)) {
        const message = "submit: true sends one form: every field must be in one form";
        throw refuse("failed", new AgentError("failed", message));
      }
      const own = first.field.submit;
      if (!own) {
        const message =
          "that form cannot be sent from here (its default button is disabled, or it only closes a dialog)";
        throw refuse("failed", new AgentError("failed", message));
      }
      submitting = { by: "form", target: first.target, submit: own };
    }
    if (submitting && submitting.submit.action.length >= ELEMENT_REPLY_CAPS.action) {
      const message = "that form's destination is too long to show; nothing was asked";
      throw refuse("failed", new AgentError("failed", message));
    }
    // A fill may load a page (a change handler's, or the submit), which takes the load rate (F11).
    if (!loads.can(conn, Date.now())) {
      throw refuse("busy", rateDenied(loads, conn, "loads"));
    }
    /** @type {{ method: string, action: string, host: string, fields: number } | undefined} */
    let submit;
    if (submitting) {
      let host = "";
      try {
        host = Services.io.newURI(submitting.submit.action).host;
      } catch {
        // no host to show in bold
      }
      submit = { ...submitting.submit, action: wf(submitting.submit.action), host: wf(host) };
    }
    const shownFields = steps.map((s) => ({
      label: s.label,
      name: wf(s.name),
      value: typeof s.value === "string" ? wf(s.value) : s.value,
    }));
    // mcp-checkpoints C6: a fill that submits through a control that may pay; Behaviour 4: what
    // else the form sends besides the fields this call fills.
    const pay = submitting
      ? await AgentAct.payment(browser, { target: submitting.target, by: submitting.by })
      : null;
    const sent = submitting
      ? await AgentAct.sent(
          submitting.target,
          submitting.by,
          steps.map((s) => s.target),
        )
      : null;
    const what = {
      ...base,
      fields: shownFields,
      detail: wf(fillDetail(shownFields, submitting?.submit)),
      ...(submit ? { submit } : {}),
      ...(sent ? { sent } : {}),
      ...(pay ? { pay } : {}),
      ...(pay ? await pageFacts(conn, asked.tab) : {}),
    };
    // F15: one yes sends what the question shows, so it must show every value whole.
    if (submit && !fillFits(what)) {
      const message =
        "a fill that submits must show every value whole in its question, and this one does not fit: fill first with vimma_fill, then submit with fewer or shorter values, or activate the submit button";
      throw refuse("failed", new AgentError("failed", message), what);
    }
    // F15, mcp-checkpoints C1: a submission asks every time, also under a grant, and its yes
    // neither makes nor ends a grant. agent-task-sites T5: under a grant, text typed into a frame
    // of a site outside the task's asks once for that site.
    if (submit) {
      await ask(conn, "agent-fill", what, state, rid, undefined, true);
    } else {
      // Each site the fields belong to asks for itself, one after another.
      const sites = [...new Set(steps.map((s) => frameSite(s.target, asked.tab)))];
      const off = sites.filter((x) => !isTaskSite(conn, x));
      for (const site of off.length ? off : sites.slice(0, 1)) {
        await askAddress(conn, "agent-fill", what, state, rid, site);
      }
    }
    let found2;
    try {
      found2 = stillAsAsked(agent, id, what.url, conn);
    } catch (e) {
      throw refuse("changed", e, what);
    }
    const { win, tab } = found2;
    if (inUse(tab.linkedBrowser)) throw refuse("in-use", denied("in-use"), what);
    const result = await AgentShot.acting(tab.linkedBrowser, () =>
      AgentAct.fill(
        tab.linkedBrowser,
        steps.map((s) => ({
          label: s.label,
          target: s.target,
          value: s.value,
          expect: { field: /** @type {string} */ (s.field.field), type: s.field.type ?? null },
        })),
        {
          submit: submitting
            ? {
                by: submitting.by,
                target: submitting.target,
                // Only that submission is let through, to the method and destination asked about.
                submit: { method: submitting.submit.method, action: submitting.submit.action },
              }
            : null,
          inUse: () => inUse(tab.linkedBrowser),
          still: () => {
            try {
              stillAsAsked(agent, id, what.url, conn);
              return true;
            } catch {
              return false;
            }
          },
        },
      ),
    );
    /** M23, M28: a submission Vimma stopped is a row of its own, naming where it would have gone. */
    const noteBlocked = (/** @type {string} */ host) =>
      AgentGate.note(
        conn,
        "vimma_fill",
        { ...what, detail: `${what.detail} · stopped a form to ${host}` },
        "stopped",
        "unasked submission",
      );
    if ("refused" in result) {
      if (result.blocked) noteBlocked(result.blocked);
      if (result.navigated) {
        // A page the fill's handlers loaded takes this connection's load rate all the same (F11).
        AgentDrive.drop(conn, tab.linkedBrowser);
        loads.take(conn, Date.now());
      }
      if (result.changed) {
        throw refuse("stopped", new AgentError("failed", result.refused), what, "changed");
      }
      throw refuse("failed", new AgentError("failed", result.refused), what);
    }
    if (result.navigated) {
      // The page the labels named is gone, and the load was this connection's.
      AgentDrive.drop(conn, tab.linkedBrowser);
      loads.take(conn, Date.now());
    }
    const now = WorkspaceStore.agent;
    if (!now || now.id !== agent.id || win.closed || !isAgentTab(win, tab, agent, conn)) {
      // The tab left the agent workspace during the fill: nothing of it is said.
      AgentGate.note(conn, "vimma_fill", what, "stopped", "changed");
      throw new AgentError("failed", "the tab left the agent workspace during the fill");
    }
    if (result.blocked) noteBlocked(result.blocked);
    if (result.stopped) AgentGate.note(conn, "vimma_fill", what, "stopped", result.stopped);
    // The page after the fill, once it is ready: a page still loading is not listed (#584).
    const list = elements
      ? await stepList(conn, "vimma_fill", what, agent, win, tab, async () => notLoading(tab), {
          query,
          kinds,
          hrefs,
        })
      : null;
    // Then its overview (lean-page-reading Design 13), asked as a read of that page.
    const page = read
      ? await stepRead(
          conn,
          state,
          rid,
          "vimma_fill",
          what,
          agent,
          win,
          tab,
          async () => notLoading(tab),
          readBy,
        )
      : null;
    return {
      url: pageUrl(tabUrl(tab)),
      title: pageTitle(tab, ELEMENTS_TITLE_MAX),
      ...list,
      ...page,
      filled: result.filled,
      ...(result.reset ? { reset: result.reset } : {}),
      loading: result.loading,
      navigated: result.navigated,
      ...(result.dialog ? { dialog: result.dialog } : {}),
      ...(result.blocked ? { blocked: result.blocked } : {}),
      ...(result.stopped ? { stopped: result.stopped } : {}),
    };
  },

  /**
   * @param {ConnId} conn @param {AgentConn} state @param {AgentArgs["agent-close"]} args
   * @param {number | undefined} rid
   */
  async "agent-close"(conn, state, { tab: id }, rid) {
    const agent = agentWorkspace(conn);
    const asked = findAgentTab(agent, id, conn);
    const what = { ...describeTab(asked.tab), index: asked.index };
    await ask(conn, "agent-close", what, state, rid);
    const { win, tab } = stillAsAsked(agent, id, what.url, conn);
    win.gBrowser.removeTab(tab, { closeWindowWithLastTab: false, skipPermitUnload: true });
    return { closed: true };
  },
};

/**
 * A built-in conversation's context was cleared (builtin-agent B22), or its loop left out a block
 * of older results (agent-speed S5): its next element list of any site comes in full, since the
 * model may no longer have the lines a compact list would leave out (agent-speed S4).
 * @param {ConnId} conn
 */
export function forgetListedSites(conn) {
  listedSites.forget(conn);
}

/**
 * The connection closed: forget its opens and loads.
 * @param {ConnId} conn
 */
export function forgetAgentConnection(conn) {
  signInTasks.delete(conn);
  forgetUserSites(conn);
  yesSites.delete(conn);
  opens.forget(conn);
  loads.forget(conn);
  keyCalls.forget(conn);
  showCalls.forget(conn);
  elementCalls.forget(conn);
  listedSites.forget(conn);
  actCalls.forget(conn);
  shotCalls.forget(conn);
  consoleCalls.forget(conn);
  apiRates.forget(conn);
  idempotency.forget(conn);
  proposals.forget(conn);
  proposalCounts.delete(conn);
  // recorded-apis behaviour 51: an agent's recording ends with its connection.
  ApiRecorder.endFor(conn, "agent-gone");
  ApiRecorder.forgetAgent(conn);
  recordStarts.forget(conn);
  recordAsks.forget(conn);
  proposedHere.delete(conn);
  // agent-apis behaviour 31: a try ends with its connection; `:api keep` still keeps it.
  ApiHost.endTriesOf(conn);
  apiHinted.delete(conn);
  saves.forget(conn);
  saveCounts.delete(conn);
  currentCtl.delete(conn);
  AgentDrive.forget(conn);
  // docs/specs/hover.md decision 9: a connection's hovers end with it.
  HoverOps.forgetConn(conn);
}

// docs/specs/hover.md decision 9: an agent's hover ends when its tab leaves the agent workspace
// (the workspace renamed away, deleted, or the agent workspace changed), or its connection's
// reach (a tab released, agent-chat-v2 Behaviour 18).
function recheckHovers() {
  HoverOps.recheckAgents((browser, conn) => {
    /** @type {AgentWorkspace | null} */
    let agent = null;
    try {
      agent = agentWorkspace(conn);
    } catch {
      // no agent workspace any more: every agent's hover ends
    }
    const win = /** @type {Win | null} */ (
      /** @type {unknown} */ (browser.ownerDocument?.defaultView)
    );
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    return !!agent && !!win && !!tab && !win.closed && isAgentTab(win, tab, agent, conn);
  });
}
Services.obs.addObserver(recheckHovers, CHANGED_TOPIC);

/**
 * A built-in conversation's own hello (docs/specs/builtin-agent.md B4): the connection is
 * registered with the gate under the conversation's label, never renamed as an MCP client's is.
 * Only AgentChat calls it, with a `builtin:` id that no socket connection has.
 * @param {ConnId} conn @param {AgentConn} state
 * @param {{ client: string, via?: string }} label
 */
export function builtinHello(conn, state, label) {
  if (!isBuiltinConn(conn)) throw new AgentError("bad-request", "not a built-in connection");
  if (state.agent) throw new AgentError("bad-request", "agent-hello was already sent");
  state.agent = { ...label };
  AgentGate.connect(conn, state.agent);
}

/**
 * Tab ownership for the built-in agent (B17): giving a tab to a conversation (Behaviour 17),
 * releasing it and finding the one its agent used last (agent-chat-v2 Behaviours 17-18), a
 * deleted conversation's tabs going back to no one, and the tabs a restart left marked with a
 * conversation's stored id (Behaviour 20, V11). It stays here, not in agent-tabs.mts, so that
 * the tab model has one importer (tools/layering/layers.ts, RESTRICTED): the built-in agent
 * reaches ownership through these calls only.
 */
export const AgentTabOwners = {
  /** @param {Tab} tab @param {ConnId} conn */
  give(tab, conn) {
    ownTab(tab, conn);
    // An MCP agent's hover on a tab it no longer sees ends, as on a tab leaving its reach.
    recheckHovers();
  },
  /** @param {Tab} tab @returns {ConnId | null} */
  ownerOf(tab) {
    return ownerOf(tab);
  },
  /**
   * @param {ConnId} conn
   * @param {string} [uid]  a deleted conversation's stored id: its tabs lose their mark
   */
  forget(conn, uid) {
    forgetOwners(conn, uid);
  },
  /** The stored id the tabs of conversation `conn` carry. @param {ConnId} conn @param {string} uid */
  storedId(conn, uid) {
    setStoredId(conn, uid);
  },
  /** The restored tabs owned by none that carry `uid`. @param {string} uid @returns {Tab[]} */
  marked(uid) {
    return markedTabs(uid);
  },
  /** @param {string} uid */
  unmark(uid) {
    unmark(uid);
  },
  /**
   * Conversation `conn`'s tab goes to no one, so MCP connections see it; whether it was its.
   * @param {Tab} tab @param {ConnId} conn
   */
  release(tab, conn) {
    if (!releaseTab(tab, conn)) return false;
    // The conversation's hover on that tab ends, as it does when a tab leaves its reach.
    recheckHovers();
    return true;
  },
  /**
   * Conversation `conn`'s container (agent-chat-v2 V22), made now if it has none: where a tab
   * given to it is reopened (V25). Throws when there is no agent workspace.
   * @param {ConnId} conn @returns {number}
   */
  container(conn) {
    return agentWorkspace(conn, { create: true }).userContextId;
  },
  /**
   * Deletes the container of the conversation with stored id `uid`, with its tabs, cookies and
   * site data (agent-chat-v2 Behaviour 40); whether there was one.
   * @param {string} uid @returns {Promise<boolean>}
   */
  deleteContainer(uid) {
    return WorkspaceStore.deleteConversationContainer(uid);
  },
  /**
   * Deletes the conversations' containers whose stored id is in neither `stored` nor `keep`
   * (agent-chat-v2 V26), once the workspaces are read.
   * @param {{ stored: Iterable<string>, keep: () => Iterable<string> }} ids
   * @returns {Promise<number[]>}
   */
  async cleanContainers(ids) {
    await WorkspaceStore.init();
    return WorkspaceStore.cleanConversationContainers(ids);
  },
  /** The conversation's agent tab it used last, or null. @param {ConnId} conn @returns {Tab | null} */
  lastTab(conn) {
    let agent;
    try {
      agent = agentWorkspace(conn);
    } catch {
      return null;
    }
    return lastTabOf(agent, conn);
  },
  /**
   * The conversation's open agent tab with id `id`, or null: closed, moved out of the agent
   * workspace, or no longer its own.
   * @param {ConnId} conn @param {string} id
   * @returns {Tab | null}
   */
  find(conn, id) {
    try {
      return findAgentTab(agentWorkspace(conn), id, conn).tab;
    } catch {
      return null;
    }
  },
};

/**
 * Each command's result, as its handler gives it.
 * @typedef {{ [C in AgentCommand]: Awaited<ReturnType<(typeof COMMANDS)[C]>> }} AgentResults
 */

/**
 * The handlers by command, each with its own arguments (core AgentArgs) and result.
 * @typedef {{ [C in AgentCommand]: (conn: ConnId, state: AgentConn, args: AgentArgs[C],
 *   rid: number | undefined) => AgentResults[C] | Promise<AgentResults[C]> }} Handlers
 */

/**
 * Starts a parsed command's handler: the arguments are the ones its command takes.
 * @template {AgentCommand} C
 * @param {{ command: C, args: AgentArgs[C] }} request @param {ConnId} conn
 * @param {AgentConn} state @param {number | undefined} rid
 */
function start(request, conn, state, rid) {
  /** @type {Handlers} */
  const handlers = COMMANDS;
  return handlers[request.command](conn, state, request.args, rid);
}

/**
 * The agent tab `id` that `conn` may name, or null: a tab of another workspace or window is no
 * business of the login wait, and gets the handler's own refusal.
 * @param {ConnId} conn @param {unknown} id
 * @returns {Tab | null}
 */
function agentTab(conn, id) {
  if (typeof id !== "string") return null;
  try {
    return agentTabs(agentWorkspace(conn), conn).find(({ tab }) => tabId(tab) === id)?.tab ?? null;
  } catch {
    return null;
  }
}

/**
 * The login wait (docs/specs/keyboard-logins.md behaviour 16, security M93) for a command of
 * `conn`'s that names agent tab `id`: refused, and logged as `in-use`, before anything is asked
 * while the user fills a login there. The returned check withholds the command's outcome, its
 * result or its error, when the user's login key came while it ran, on that tab or on the tab
 * its result names. MCP agents and Vimma's own agent both run here.
 * @param {ConnId} conn @param {string} command @param {unknown} id
 * @returns {(result: unknown) => void}  throws the refusal in place of the outcome
 */
function loginHold(conn, command, id) {
  const tool = /** @type {Record<string, string>} */ (AGENT_TOOLS)[command] ?? command;
  const named = agentTab(conn, id);
  if (named && LoginGuard.isOn(named.linkedBrowser)) {
    AgentGate.note(conn, tool, describeTab(named), "in-use");
    throw loginWaits();
  }
  const since = LoginGuard.armings();
  // The tab is found again at the end: it may have moved to another window meanwhile.
  return (result) => {
    const shown = /** @type {{ tab?: unknown } | null} */ (result)?.tab;
    for (const tab of [agentTab(conn, id), agentTab(conn, shown)]) {
      const browser = tab?.linkedBrowser;
      if (browser && (LoginGuard.isOn(browser) || LoginGuard.armedSince(browser, since))) {
        AgentGate.note(conn, tool, describeTab(/** @type {Tab} */ (tab)), "stopped", "in-use");
        throw loginWaits();
      }
    }
  };
}

/**
 * Run an agent command, validated already. Its arguments are parsed again (core
 * parseAgentRequest), so whatever reaches a handler has the shape it reads, and the result is
 * that command's handler's. `state` is the connection's: `agent` once its hello is in. Rejects
 * with AgentError for every refusal.
 * @overload
 * @param {ConnId} conn @param {AgentConn} state @param {C} command @param {unknown} args
 * @param {number} [rid]
 * @returns {Promise<AgentResults[C]>}
 * @template {AgentCommand} C
 */
/**
 * @overload
 * @param {ConnId} conn @param {AgentConn} state @param {string} command @param {unknown} args
 * @param {number} [rid]
 * @returns {Promise<AgentResults[AgentCommand]>}
 */
/**
 * @param {ConnId} conn
 * @param {AgentConn} state
 * @param {string} command
 * @param {unknown} args
 * @param {number} [rid]  the request's id, which `agent-cancel` names
 * @returns {Promise<AgentResults[AgentCommand]>}
 */
export async function runAgentCommand(conn, state, command, args, rid) {
  if (command === "agent-hello") {
    if (state.agent) throw new AgentError("bad-request", "agent-hello was already sent");
  } else if (!state.agent) {
    throw new AgentError("bad-request", "agent-hello must be the connection's first command");
  }
  // agent-export decision 13: `agent-save` is Vimma's own agent's; an MCP client has no such
  // command, so a socket connection learns no more than of any unknown one.
  if (!AGENT_COMMANDS.includes(command) || (command === "agent-save" && !isBuiltinConn(conn))) {
    throw new AgentError("unknown-command", `unknown command ${command}`);
  }
  const request = parseAgentRequest(command, args);
  if (!request) throw new AgentError("invalid-args", `${command}: invalid arguments`);
  // The tab the command names runs at foreground priority from the request until its reply,
  // the wait for the user's answer included (issue #605). The handler starts before this
  // function first awaits, as any other command: questions keep the order their requests came
  // in.
  const tab = "tab" in request.args ? request.args.tab : undefined;
  const hold = request.command === "agent-hello" ? null : loginHold(conn, request.command, tab);
  const release = request.command === "agent-hello" ? null : raiseNamedTab(conn, tab);
  if (rid !== undefined) (state.running ??= new Set()).add(rid);
  try {
    let result;
    try {
      result = await start(request, conn, state, rid);
    } catch (e) {
      // An error is withheld as a result is, since its text may come from the page; one that is
      // already `in-use` (the check after the yes) was logged as such.
      if (/** @type {{ reason?: unknown }} */ (e)?.reason !== "in-use") hold?.(null);
      throw e;
    }
    try {
      hold?.(result);
    } catch (e) {
      // A start whose result the login wait withholds records nothing (M93, RA14): its agent is
      // told it failed, so the recording must not run on unknown to it.
      if (request.command === "agent-api-record" && ApiRecorder.running?.by === conn) {
        ApiRecorder.stop("agent");
      }
      throw e;
    }
    return withApiHint(conn, request, result);
  } finally {
    release?.();
    if (rid !== undefined) {
      state.running?.delete(rid);
      state.withdrawn?.delete(rid);
    }
  }
}

/**
 * docs/specs/agent-apis.md behaviour 21, decision 23: a page tool's result for a page whose
 * host a service's `sites` holds names that service, once per service and connection, so an
 * agent working on a service's pages learns its API is set up. Only names from apis/ go in.
 * An open that waits for no page returns only its tab, so its own address stands for the page.
 * @template T
 * @param {ConnId} conn @param {{ command: string, args: object }} request @param {T} result
 * @returns {T}
 */
function withApiHint(conn, request, result) {
  if (!API_HINT_COMMANDS.includes(request.command)) return result;
  const shown = /** @type {{ url?: unknown } | null} */ (result)?.url;
  const opened = /** @type {{ url?: unknown }} */ (request.args).url;
  const url = typeof shown === "string" ? shown : request.command === "agent-open" ? opened : null;
  // Behaviour 58: no hint for a service the user turned off.
  const on = ApiHost.services.filter((s) => s.enabled);
  if (typeof url !== "string" || !on.length) return result;
  let told = apiHinted.get(conn);
  if (!told) apiHinted.set(conn, (told = new Set()));
  const api = siteServices(on, url, told);
  return api.length ? { ...result, api } : result;
}
