/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent role's commands (docs/specs/vimma-mcp.md, decision 4), and nothing else: the page
// commands (agent-page-commands.mts) list, read, open and close tabs of the agent workspace, run
// Vimma's own page keys in one, show one to the user, and list, click, hover and fill its
// elements; the API commands (agent-api-commands.mts) find, call, propose and record a service's
// operations and save a reply. This module runs every command (runAgentCommand): it checks the
// hello and the arguments, holds the login wait, clears a connection's state when it ends, and
// keeps what both halves share, above all `ask`, which they borrow (lendApiCommands,
// lendPageCommands). What an agent can reach is decided in the browser, when each command runs
// (decision 7): a tab of the agent workspace **and** of its container, in a normal window
// (private windows have no workspaces and are never enumerated); agent-tabs.mts holds that test.
// Every command but hello and ping asks through AgentGate first, through `ask` here (decision
// 12), and after the yes the tab and URL must still be the ones asked about, or nothing happens
// (decision 19, agent-tabs.mts's stillAsAsked, called by each page command).

import {
  AGENT_TOOLS,
  CallRate,
  PLAN_RATE,
  RECONNECT_MS,
  isBuiltinConn,
  mcpClientName,
} from "../core/agent.mjs";
import { planTabsEnd, tabsEndNotice } from "../core/agent-owners.mjs";
import { PLAN_TOOL, planSiteHost, planTaskProblem } from "../core/agent-plan.mjs";
import { siteServices, startCover } from "../core/api-agent.mjs";
import { writeCover } from "../core/api-allowance.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { ApiRecorder } from "../services/ApiRecorder.sys.mjs";
import { ctlIsCurrent, ctlVersionNotice } from "../core/ctl-version.mjs";
import { AGENT_COMMANDS, API_HINT_COMMANDS, parseAgentRequest } from "../core/control.mjs";
import { AGENT_HELP_PREF } from "../core/guide-page.mjs";
import { compileKeymap } from "../core/keymap.mjs";
import { HoverOps } from "../host/hover-ops.mjs";
import { CHANGED_TOPIC, WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { AgentDrive } from "./AgentDrive.sys.mjs";
import { AgentGate } from "../host/AgentGate.sys.mjs";
import { AgentDownloads } from "./AgentDownloads.sys.mjs";
import { AgentSiteNotes } from "../services/AgentSiteNotes.sys.mjs";
import { AgentTabMarks } from "../host/agent-marks.mjs";
import { AgentHandoff } from "../host/agent-handoff.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { actingName } from "../core/agent-prompt.mjs";
import { AgentError, denied, loginWaits } from "./agent-errors.mjs";
import { LoginGuard } from "../host/login-guard.mjs";
import {
  agentTabs,
  agentWorkspace,
  describeTab,
  findAgentTab,
  forgetOwners,
  forgetSession,
  isAgentTab,
  isKeyTab,
  lastTabOf,
  markedTabs,
  ownTabs,
  sessionOfTab,
  setSession,
  startTask,
  taskKey,
  workspaceTabs,
  // Renamed: AgentTabOwners' give and release call them, beside its own `release`.
  own as ownTab,
  ownerOf,
  release as releaseTab,
  setStoredId,
  tabId,
  unmark,
} from "./agent-tabs.mjs";
import { wf } from "./agent-steps.mjs";
import { raisePriority } from "./agent-waits.mjs";
import {
  forgetUserSites,
  isAnsweredSite,
  isOwnSite,
  isPlannedSite,
  noteAnsweredSite,
  notePlannedSites,
  siteOfHost,
  siteOfUrl,
  startsWith,
} from "./agent-sites.mjs";
import { quotedEntry, siteKey } from "../core/task-sites.mjs";
import type { ConnId } from "../core/agent.mjs";
import type { GateWhat } from "../host/AgentGate.sys.mjs";
import type { AgentArgs, AgentCommand } from "../core/control.mjs";
import type { AgentWorkspace, Tab, Win } from "./agent-tabs.mjs";
import {
  apiCommands,
  endRecordingOf as endApiRecording,
  apiRates,
  idempotency,
  lendApiCommands,
  proposalCounts,
  proposals,
  proposedHere,
  recordAsks,
  recordStarts,
  recordToolsOf as apiRecordTools,
  signInTasks,
} from "./agent-api-commands.mjs";
import {
  actCalls,
  consoleCalls,
  elementCalls,
  keyCalls,
  lendPageCommands,
  listedSites,
  loads,
  opens,
  pageCommands,
  shotCalls,
  showCalls,
  takeWidgetsListed,
} from "./agent-page-commands.mjs";

export { AgentError };

/** Ends the recording `conn` started (agent-api-commands.mts): AgentChat's way to it. */
export function endRecordingOf(conn: ConnId, reason: "task-ended" | "agent-gone") {
  return endApiRecording(conn, reason);
}
/** The recording tools `conn` may use (agent-api-commands.mts): AgentChat's way to them. */
export function recordToolsOf(conn: ConnId) {
  return apiRecordTools(conn);
}
/**
 * Whether `conn`'s calls listed a widget that takes keys since the last ask, which clears it
 * (agent-page-commands.mts; docs/specs/agent-tools-core.md behaviour 6): AgentChat's way to it.
 */
export function widgetsListedOf(conn: ConnId) {
  return takeWidgetsListed(conn);
}

type LazyName = "AppConstants" | "clearTimeout" | "setTimeout";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/**
 * The services each connection's page tools have named (agent-apis behaviour 21): a page on a
 * host a service's `sites` holds names it once per connection. Forgotten with the connection.
 */
const apiHinted: Map<ConnId, Set<string>> = new Map();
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
 * The connections whose vimma-ctl is at least as new as Vimma (agent-hello's `ctl`): only they
 * get a rate refusal's `retryAfter`, which an older client's strict parser would reject.
 */
const currentCtl: Set<ConnId> = new Set();

/**
 * The `busy` denial of a used-up rate (issue #592): it names the limit and, to a current
 * vimma-ctl or a built-in conversation, says when the next call is allowed, so an agent does not wait for a question that
 * is not there.
 * @param calls  e.g. "vimma_keys calls"
 */
function rateDenied(rate: CallRate, conn: ConnId, calls: string) {
  const { message, retryAfter } = rate.refusal(conn, Date.now(), calls);
  // A built-in conversation reads the result in this process, so it is always current.
  const wait = currentCtl.has(conn) || isBuiltinConn(conn) ? retryAfter : undefined;
  return new AgentError("denied", message, "busy", wait);
}

/**
 * The connection's state: its hello; the way to withdraw each request's waiting question
 * (`cancels`); the requests in flight (`running`); and those of them withdrawn while no question
 * waited (`withdrawn`), which ask none after (lean-page-reading Design 13: a step's read).
 */
export type AgentConn = {
  agent?: { client: string; via?: string };
  cancels?: Map<number, () => void>;
  running?: Set<number>;
  withdrawn?: Set<number>;
};

/**
 * The ways `ask` puts its question, named at each call because they decide whether the user is
 * asked at all; no index signature, so a misspelt key in an object literal fails the type check.
 */
type AskOptions = {
  until?: number | undefined;
  always?: boolean;
  covered?: true | string | undefined;
  grants?: boolean;
};

/**
 * Ask, and wait: resolves when allowed, throws `denied` otherwise. While the question waits,
 * `agent-cancel` with the request's id `rid` can withdraw it (decision 17: MCP's
 * notifications/cancelled); the connection's `state.cancels` keeps the way to, until answered.
 * Its options: with `until`, the question is withdrawn then (a step of a call that must end by
 * then); `always`: asked even under a grant, and never granted (mcp-drive D4); `covered`: a form
 * the grant runs all the same (docs/specs/mcp-consequence.md K1, K5); `grants`: with `always`
 * and a `covered` key, `a` makes the grant when there is none and covers that key (a token
 * service's read, docs/specs/agent-apis.md behaviour 16).
 */
async function ask(
  conn: ConnId,
  command: string,
  what: GateWhat,
  state: AgentConn,
  rid: number | undefined,
  { until, always = false, covered, grants = false }: AskOptions = {},
) {
  const tool = (AGENT_TOOLS as Record<string, string>)[command];
  let timer: number | null = null;
  const onCancel = (cancel: () => void) => {
    if (rid !== undefined) (state.cancels ??= new Map()).set(rid, cancel);
    if (until !== undefined) timer = lazy.setTimeout(cancel, Math.max(0, until - Date.now()));
  };
  try {
    // agent-one-question behaviour 2: the start question names the token services its `a`
    // covers, in the mode `start` only; `sends` keeps each service's first read asking (M70).
    const tokens =
      McpHost.askMode === "start" && AgentGate.wouldStart(conn)
        ? await startTokens(conn)
        : undefined;
    const outcome = await AgentGate.request(conn, tool as string, what, {
      always,
      ...(covered === undefined ? {} : { covered }),
      ...(grants ? { grants } : {}),
      ...(tokens?.length ? { tokens } : {}),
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
    const asked = agentTab(conn, (what as { tab?: unknown })?.tab);
    if (asked && LoginGuard.isOn(asked.linkedBrowser)) {
      AgentGate.note(conn, tool as string, what, "in-use");
      throw loginWaits();
    }
    if (outcome.answered) answeredSites(conn, command, what);
    // docs/specs/agent-browser-parity.md behaviour 13: allowed, the call acts in the tab it
    // named, which is marked until 3 s after the call ends (runAgentCommand).
    if (asked) AgentTabMarks.acting(state, rid, asked, actingName(AgentGate.labelOf(conn), conn));
    return outcome;
  } finally {
    if (rid !== undefined) state.cancels?.delete(rid);
    if (timer !== null) lazy.clearTimeout(timer);
  }
}

/**
 * The token services in force for `conn` whose reads the start question names, with the cover
 * of each (docs/specs/agent-one-question.md behaviour 2): one with a stored token, checked without
 * decrypting it, so that no agent makes Vimma ask for the primary password (agent-apis behaviour
 * 9). A failure names none, so their first reads ask.
 */
async function startTokens(conn: ConnId): Promise<{ name: string; key: string; write?: string }[]> {
  try {
    const named: { name: string; key: string; write?: string }[] = [];
    for (const { service, tried } of ApiHost.servicesFor(conn)) {
      const key = tried ? null : startCover(service);
      if (key && (await ApiHost.mayHaveToken(service.name, conn))) {
        // agent-one-question decision 7: named as writing when its file says `write = true`.
        const write = writeCover(service);
        named.push({ name: service.name, key, ...(write ? { write } : {}) });
      }
    }
    return named;
  } catch (e) {
    console.error("vimma agent: the start question's services", e);
    return [];
  }
}

/** Whether `conn` has a grant in force. */
const granted = (conn: ConnId) => AgentGate.grants().some((g) => g.conn === conn);

/**
 * Whether `site` is one of the sites of `conn`'s task (docs/specs/agent-task-sites.md T2-T4): one
 * every task of it starts with, or one its grant in force holds. In the mode `start` every public
 * site is (docs/specs/agent-one-question.md behaviour 12, decision 8), so the site question and
 * the redirect guard are left for the user's own hosts.
 */
const isTaskSite = (conn: ConnId, site: string) =>
  (McpHost.askMode === "start" && !!site && !isOwnSite(site)) ||
  startsWith(conn, site) ||
  isAnsweredSite(conn, site) ||
  isPlannedSite(conn, site) ||
  AgentGate.hasTaskSite(conn, site);

/** Each connection's `agent-plan`: at most PLAN_RATE a minute, counted when asked (P23). */
const planCalls = new CallRate(PLAN_RATE);

/**
 * The user answered a question of `conn` yes (agent-task-sites T3): the site of the address the
 * question showed joins the task's for as long as the connection lasts. Not for a
 * show or a checkpoint, whose yes is to look at a page or to send one step, nor for a site
 * question, whose `y` the gate adds by its own key; the sites of other tabs are never added, since
 * a link the page offered may have taken them anywhere.
 */
function answeredSites(conn: ConnId, command: string, what: GateWhat) {
  const w = what as { url?: unknown; pay?: unknown; submit?: unknown; newSite?: unknown };
  if (command === "agent-show" || w.pay || w.submit || w.newSite) return;
  noteAnsweredSite(conn, typeof w.url === "string" ? siteOfUrl(w.url) : "");
}

/**
 * Asks for a call that sends what the agent wrote to `site` (agent-task-sites T5): under a
 * grant, a site outside the task's asks once, and its `y` adds the site for the rest of the
 * grant; any other call asks as `ask` does. A call that a grant let run without its question
 * (one made while it waited, or another answer's) asks for its site then, as it would have.
 * @param site  its registrable domain, "" for none
 */
async function askAddress(
  conn: ConnId,
  command: string,
  what: GateWhat,
  state: AgentConn,
  rid: number | undefined,
  site: string,
) {
  const key = siteKey(site);
  const newSite = { newSite: { site: wf(site), key } };
  const off = !!site && granted(conn) && !isTaskSite(conn, site);
  const outcome = await ask(conn, command, off ? { ...what, ...newSite } : what, state, rid, {
    always: off,
    covered: off ? key : undefined,
  });
  if (!off && site && outcome.grant && !outcome.answered && !isTaskSite(conn, site)) {
    return ask(conn, command, { ...what, ...newSite }, state, rid, { always: true, covered: key });
  }
  return outcome;
}

/**
 * The release of a raise of the agent tab an agent names by `id`, or null when it names none
 * that `conn` may see: a command that refuses it then runs as it would.
 */
function raiseNamedTab(conn: ConnId, id: unknown) {
  if (typeof id !== "string") return null;
  let found;
  try {
    found = agentTabs(agentWorkspace(conn), conn).find(({ tab }) => tabId(tab) === id);
  } catch {
    return null;
  }
  return found ? raisePriority(found.tab.linkedBrowser) : null;
}

/** The clients (name and vimma-ctl version) told about once this session. */
const ctlNoticed = new Set();

const COMMANDS = {
  ...apiCommands(),

  /** The connection's first command (decision 4): labels for the question. Neither is proof. */
  "agent-hello"(
    conn: ConnId,
    state: AgentConn,
    { client, via, ctl, session }: AgentArgs["agent-hello"],
  ) {
    state.agent = {
      // No MCP client may pass as a conversation (docs/specs/builtin-agent.md Behaviour 31).
      client: mcpClientName(client.name),
      ...(client.version ? { version: client.version } : {}),
      ...(via ? { via } : {}),
    };
    AgentGate.connect(conn, state.agent, session);
    sessionBegins(conn, actingName(state.agent, conn));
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

  /** Answered beside the gate (runHelp; runAgentCommand calls it before anything else). */
  "agent-help"(conn: ConnId, _state: AgentConn, args: AgentArgs["agent-help"]) {
    return runHelp(conn, args);
  },

  /**
   * Withdraw the question of this connection's request `id`, if it still waits (decision 17).
   * Another connection's requests are not in `state`, so out of reach.
   */
  "agent-cancel"(_conn: ConnId, state: AgentConn, { id }: AgentArgs["agent-cancel"]) {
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
   * A task and the sites it will use, asked in one question (docs/specs/agent-browser-parity.md
   * P23, security.md M109): every time, under a grant too; `y` or `a` answers as the first
   * call's question does, and the sites join the task's for as long as the connection lasts, so
   * that writing there raises no site question (M95). Nothing else: every checkpoint, the show
   * question and the downloads that ask still ask. Each site is shown as its registrable domain,
   * which is what the yes allows. Vimma's own agent has no plan: the user's messages name its
   * task and sites (agent-task-sites T2), and its `Enter` is its grant.
   */
  async "agent-plan"(
    conn: ConnId,
    state: AgentConn,
    { task, sites }: AgentArgs["agent-plan"],
    rid: number | undefined,
  ) {
    if (isBuiltinConn(conn)) throw new AgentError("unknown-command", "unknown command agent-plan");
    const problem = planTaskProblem(task);
    if (problem) throw new AgentError("invalid-args", problem);
    const shown: string[] = [];
    for (const entry of sites) {
      const found = planSiteHost(entry);
      if ("problem" in found) throw new AgentError("invalid-args", found.problem);
      const problem = planSuffixProblem(entry, found.host);
      if (problem) throw new AgentError("invalid-args", problem);
      const site = siteOfHost(found.host);
      if (!site) {
        throw new AgentError(
          "invalid-args",
          `${quotedEntry(entry)} in sites is not a host name: write it as the browser shows it, such as shop.example`,
        );
      }
      if (!shown.includes(site)) shown.push(site);
    }
    const what = {
      plan: true,
      task,
      sites: shown,
      title: task,
      detail: shown.join(", "),
      granted: granted(conn),
    };
    if (!planCalls.take(conn, Date.now())) {
      AgentGate.note(conn, PLAN_TOOL, what, "busy");
      throw rateDenied(planCalls, conn, "vimma_plan calls");
    }
    // The gate asks a plan under any grant and lets its `a` make the grant (core AgentQueue).
    // `a` makes a grant only when none is in force as the plan is asked, as its hint says.
    await ask(conn, "agent-plan", what, state, rid, { always: true, grants: !what.granted });
    notePlannedSites(conn, shown);
    return { sites: shown, granted: granted(conn) };
  },
  ...pageCommands(),
};

/**
 * A built-in conversation's context was cleared (builtin-agent B22), or its loop left out a block
 * of older results (agent-speed S5): its next element list of any site comes in full, since the
 * model may no longer have the lines a compact list would leave out (agent-speed S4).
 */
export function forgetListedSites(conn: ConnId) {
  listedSites.forget(conn);
}

/**
 * Each MCP connection's session of tabs (docs/specs/agent-one-question.md behaviour 17): its key,
 * the name its notice gives it, and whether a reconnect of its `vimma-ctl mcp` process may claim
 * it within the window of M5.
 */
const live: Map<ConnId, { key: string; who: string; parked: boolean }> = new Map();
/** The sessions whose connection closed, each with the timer that ends it. */
const ending: Map<string, number> = new Map();

/** For tests only (Cu.isInAutomation): the reconnect window a session's end waits, in ms. */
export const AgentTabEnds = { _windowMsForTests: null as number | null };

const endWindow = () =>
  Cu.isInAutomation && AgentTabEnds._windowMsForTests !== null
    ? AgentTabEnds._windowMsForTests
    : RECONNECT_MS;

/** MCP connection `conn` said hello: its session's tabs are its own, a pending end withdrawn. */
function sessionBegins(conn: ConnId, who: string) {
  const session = AgentGate.sessionOf(conn);
  const key = setSession(conn, session);
  live.set(conn, { key, who, parked: session !== undefined });
  const timer = ending.get(key);
  if (timer !== undefined) {
    lazy.clearTimeout(timer);
    ending.delete(key);
  }
}

/**
 * Closes the tabs of the agent workspace that `mine` names, as a session's or a task's end does
 * (behaviour 17, core planTabsEnd): but for a tab handed to the user and not yet visited and a
 * tab the user is looking at, and with a window's last one blanked instead of closed.
 */
function closeTabsOf(mine: (tab: Tab) => boolean): { closed: number; kept: number } {
  const plan = planTabsEnd(
    workspaceTabs().map(({ tabs }) =>
      tabs.map((tab) => ({
        tab,
        mine: mine(tab),
        // Handed over until its lock ends (M112), not only until the first visit, so that a
        // checkout the user is paying in, and left for a moment, stays.
        handed: AgentHandoff.what(tab) !== null,
        selected: !!tab.selected,
      })),
    ),
  );
  const shared = WorkspaceStore.agent?.userContextId;
  let closed = 0;
  for (const tab of [...plan.close, ...plan.blank]) {
    const win = tab.ownerDocument?.defaultView as unknown as Win | null;
    if (!win || win.closed || tab.closing) continue;
    if (plan.blank.includes(tab)) {
      // The workspace's last tab: a start page takes its place, in the workspace's own
      // container, so that the next task finds an idle tab (decision 17).
      const ww = WindowWorkspaces.get(win);
      if (!ww || shared === null || shared === undefined) continue;
      ww.quietly(() =>
        win.gBrowser.addTrustedTab(win.BROWSER_NEW_TAB_URL, {
          userContextId: shared,
          tabIndex: tab.index + 1,
          inBackground: true,
          skipAnimation: true,
        }),
      );
    }
    win.gBrowser.removeTab(tab, {
      closeWindowWithLastTab: false,
      skipPermitUnload: true,
      animate: false,
    });
    closed++;
  }
  return { closed, kept: plan.keep.length };
}

/** Session `key` ended, unless a reconnect claimed it: Vimma closes the tabs it opened. */
function endSession(key: string, who: string) {
  ending.delete(key);
  if ([...live.values()].some((l) => l.key === key)) return;
  // A tab the user gave a conversation since is that conversation's now.
  const { closed, kept } = closeTabsOf((tab) => sessionOfTab(tab) === key && ownerOf(tab) === null);
  forgetSession(key);
  const notice = tabsEndNotice(who, closed, kept);
  if (notice) AgentGate.notify(notice);
}

/**
 * MCP connection `conn` closed: its session ends now, or, when a reconnect of its `vimma-ctl mcp`
 * process may claim it, once the window of M5 has passed without one (decision 17).
 */
function sessionCloses(conn: ConnId) {
  const s = live.get(conn);
  if (!s) return;
  live.delete(conn);
  if ([...live.values()].some((l) => l.key === s.key)) return;
  if (!s.parked) endSession(s.key, s.who);
  else if (!ending.has(s.key)) {
    ending.set(
      s.key,
      lazy.setTimeout(() => endSession(s.key, s.who), endWindow()),
    );
  }
}

// docs/specs/agent-one-question.md behaviour 19: `:mcp` names each connected agent's open tabs.
McpHost.useAgentTabs(() => {
  const seen = new Set<string>();
  const out: { who: string; ids: string[] }[] = [];
  for (const [conn, l] of live) {
    if (seen.has(l.key)) continue;
    seen.add(l.key);
    let ids: string[] = [];
    try {
      ids = ownTabs(agentWorkspace(conn), conn).map((t) => tabId(t));
    } catch {
      // no agent workspace: no tabs
    }
    out.push({ who: l.who, ids });
  }
  return out;
});

/** The connection closed: forget its opens and loads. */
export function forgetAgentConnection(conn: ConnId) {
  sessionCloses(conn);
  signInTasks.delete(conn);
  forgetUserSites(conn);
  opens.forget(conn);
  loads.forget(conn);
  keyCalls.forget(conn);
  showCalls.forget(conn);
  planCalls.forget(conn);
  helpCalls?.forget(conn);
  elementCalls.forget(conn);
  listedSites.forget(conn);
  actCalls.forget(conn);
  shotCalls.forget(conn);
  takeWidgetsListed(conn);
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
  AgentSiteNotes.forget(conn);
  AgentDownloads.forgetSaves(conn);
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
    let agent: AgentWorkspace | null = null;
    try {
      agent = agentWorkspace(conn);
    } catch {
      // no agent workspace any more: every agent's hover ends
    }
    const win = browser.ownerDocument?.defaultView as unknown as Win | null;
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    return !!agent && !!win && !!tab && !win.closed && isAgentTab(win, tab, agent, conn);
  });
}
Services.obs.addObserver(recheckHovers, CHANGED_TOPIC);

/**
 * A built-in conversation's own hello (docs/specs/builtin-agent.md B4): the connection is
 * registered with the gate under the conversation's label, never renamed as an MCP client's is.
 * Only AgentChat calls it, with a `builtin:` id that no socket connection has.
 */
export function builtinHello(
  conn: ConnId,
  state: AgentConn,
  label: { client: string; via?: string },
) {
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
  give(tab: Tab, conn: ConnId) {
    ownTab(tab, conn);
    // An MCP agent's hover on a tab it no longer sees ends, as on a tab leaving its reach.
    recheckHovers();
  },
  ownerOf(tab: Tab): ConnId | null {
    return ownerOf(tab);
  },
  /** @param uid  a deleted conversation's stored id: its tabs lose their mark */
  forget(conn: ConnId, uid?: string) {
    forgetOwners(conn, uid);
  },
  /** The stored id the tabs of conversation `conn` carry. */
  storedId(conn: ConnId, uid: string) {
    setStoredId(conn, uid);
  },
  /** The restored tabs owned by none that carry `uid`. */
  marked(uid: string): Tab[] {
    return markedTabs(uid);
  },
  unmark(uid: string) {
    unmark(uid);
  },
  /** Conversation `conn`'s tab goes to no one, so MCP connections see it; whether it was its. */
  release(tab: Tab, conn: ConnId) {
    if (!releaseTab(tab, conn)) return false;
    // The conversation's hover on that tab ends, as it does when a tab leaves its reach.
    recheckHovers();
    return true;
  },
  /**
   * Conversation `conn`'s container (agent-chat-v2 V22), made now if it has none: where a tab
   * given to it is reopened (V25). Throws when there is no agent workspace.
   */
  container(conn: ConnId): number {
    return agentWorkspace(conn, { create: true }).userContextId;
  },
  /**
   * Deletes the container of the conversation with stored id `uid`, with its tabs, cookies and
   * site data (agent-chat-v2 Behaviour 40); whether there was one.
   */
  deleteContainer(uid: string): Promise<boolean> {
    return WorkspaceStore.deleteConversationContainer(uid);
  },
  /**
   * Deletes the conversations' containers whose stored id is in neither `stored` nor `keep`
   * (agent-chat-v2 V26), once the workspaces are read.
   */
  async cleanContainers(ids: {
    stored: Iterable<string>;
    keep: () => Iterable<string>;
  }): Promise<number[]> {
    await WorkspaceStore.init();
    return WorkspaceStore.cleanConversationContainers(ids);
  },
  /**
   * A task of conversation `conn` begins (docs/specs/agent-one-question.md behaviour 17): the tabs
   * its agent opens from now on are this task's, and so is the tab the last task used last.
   * The tab selected where the user started it is its main tab when it is the conversation's
   * own (docs/specs/agent-main-tab.md behaviour 4).
   */
  taskStarted(conn: ConnId) {
    startTask(conn, this.lastTab(conn));
  },
  /**
   * The task of conversation `conn` ended: Vimma closes the tabs it opened, but the one its agent
   * used last, a tab handed to the user and the tab the user is looking at (behaviour 17).
   * @returns the transcript's notice, or null when nothing was closed or kept
   */
  taskEnded(conn: ConnId): string | null {
    const key = taskKey(conn);
    const last = this.lastTab(conn);
    const { closed, kept } = closeTabsOf((tab) => tab !== last && isKeyTab(tab, key));
    return tabsEndNotice("this task", closed, kept);
  },
  /** The conversation's agent tab it used last, or null. */
  lastTab(conn: ConnId): Tab | null {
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
   */
  find(conn: ConnId, id: string): Tab | null {
    try {
      return findAgentTab(agentWorkspace(conn), id, conn).tab;
    } catch {
      return null;
    }
  },
};

/** Each command's result, as its handler gives it. */
/** What became of the connection's downloads, which any result may name (withDownloads). */
type Downloads = { downloads?: { name: string; outcome: string }[] };
export type AgentResults = {
  [C in AgentCommand]: Awaited<ReturnType<(typeof COMMANDS)[C]>> & Downloads;
};

/** The handlers by command, each with its own arguments (core AgentArgs) and result. */
type Handlers = {
  [C in AgentCommand]: (
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs[C],
    rid: number | undefined,
  ) => AgentResults[C] | Promise<AgentResults[C]>;
};

/** Starts a parsed command's handler: the arguments are the ones its command takes. */
function start<C extends AgentCommand>(
  request: { command: C; args: AgentArgs[C] },
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
) {
  const handlers: Handlers = COMMANDS;
  return handlers[request.command](conn, state, request.args, rid);
}

/**
 * The agent tab `id` that `conn` may name, or null: a tab of another workspace or window is no
 * business of the login wait, and gets the handler's own refusal.
 */
function agentTab(conn: ConnId, id: unknown): Tab | null {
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
 * @returns throws the refusal in place of the outcome
 */
function loginHold(conn: ConnId, command: string, id: unknown): (result: unknown) => void {
  const tool = (AGENT_TOOLS as Record<string, string>)[command] ?? command;
  const named = agentTab(conn, id);
  if (named && LoginGuard.isOn(named.linkedBrowser)) {
    AgentGate.note(conn, tool, describeTab(named), "in-use");
    throw loginWaits();
  }
  const since = LoginGuard.armings();
  // The tab is found again at the end: it may have moved to another window meanwhile.
  return (result) => {
    const shown = (result as { tab?: unknown } | null)?.tab;
    for (const tab of [agentTab(conn, id), agentTab(conn, shown)]) {
      const browser = tab?.linkedBrowser;
      if (browser && (LoginGuard.isOn(browser) || LoginGuard.armedSince(browser, since))) {
        AgentGate.note(conn, tool, describeTab(tab as Tab), "stopped", "in-use");
        throw loginWaits();
      }
    }
  };
}

/**
 * Why a plan's host is no site of its own, or null: a name under no known public domain is a
 * local network's (a router's `fritzbox`, a company's own suffix), and a public suffix itself
 * (`co.uk`, `github.io`) is shared by many unrelated sites, so a yes to it would read as one to
 * all of them (agent-browser-parity P23, security.md M109).
 */
function planSuffixProblem(entry: string, host: string): string | null {
  const quoted = quotedEntry(entry);
  let known: string;
  try {
    known = Services.eTLD.getKnownPublicSuffixFromHost(host);
  } catch {
    // An unreadable host has no known suffix.
    known = "";
  }
  if (!known) {
    return `${quoted} in sites is not under a public domain: a plan names public sites; open it with vimma_open, which asks the user`;
  }
  try {
    Services.eTLD.getBaseDomainFromHost(host);
  } catch {
    return `${quoted} in sites is a public suffix, shared by many sites: name the site under it, such as shop.example.co.uk`;
  }
  return null;
}

/**
 * Run an agent command, validated already. Its arguments are parsed again (core
 * parseAgentRequest), so whatever reaches a handler has the shape it reads, and the result is
 * that command's handler's. `state` is the connection's: `agent` once its hello is in. Rejects
 * with AgentError for every refusal.
 */
export async function runAgentCommand<C extends AgentCommand>(
  conn: ConnId,
  state: AgentConn,
  command: C,
  args: unknown,
  rid?: number,
): Promise<AgentResults[C]>;
export async function runAgentCommand(
  conn: ConnId,
  state: AgentConn,
  command: string,
  args: unknown,
  rid?: number,
): Promise<AgentResults[AgentCommand]>;
/** @param rid  the request's id, which `agent-cancel` names */
export async function runAgentCommand(
  conn: ConnId,
  state: AgentConn,
  command: string,
  args: unknown,
  rid?: number,
): Promise<AgentResults[AgentCommand]> {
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
  // docs/specs/agent-help.md behaviour 22, decision 9: beside the gate. It names no tab, holds no
  // login wait, tells of no download and asks nothing.
  if (request.command === "agent-help") return COMMANDS["agent-help"](conn, state, request.args);
  // The tab the command names runs at foreground priority from the request until its reply,
  // the wait for the user's answer included (issue #605). The handler starts before this
  // function first awaits, as any other command: questions keep the order their requests came
  // in.
  const tab = "tab" in request.args ? request.args.tab : undefined;
  const hold = request.command === "agent-hello" ? null : loginHold(conn, request.command, tab);
  const release = request.command === "agent-hello" ? null : raiseNamedTab(conn, tab);
  if (rid !== undefined) (state.running ??= new Set()).add(rid);
  const began = Date.now();
  try {
    let result;
    try {
      result = await start(request, conn, state, rid);
    } catch (e) {
      // An error is withheld as a result is, since its text may come from the page; one that is
      // already `in-use` (the check after the yes) was logged as such.
      if ((e as { reason?: unknown })?.reason !== "in-use") hold?.(null);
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
    return await withSiteNotes(
      conn,
      request,
      await withDownloads(conn, request.command, began, withApiHint(conn, request, result)),
    );
  } finally {
    release?.();
    AgentTabMarks.ended(state, rid);
    if (rid !== undefined) {
      state.running?.delete(rid);
      state.withdrawn?.delete(rid);
    }
  }
}

/** `agent-help`'s tool, as the log names it. */
const HELP_TOOL = "vimma_help";
/** Each connection's `agent-help` calls (behaviour 23), made at the first call. */
let helpCalls: CallRate | null = null;
/** The default keymap of this platform, which the keys in force are told apart from. */
let defaultKeymap: ReturnType<typeof compileKeymap> | null = null;

/**
 * `agent-help` (docs/specs/agent-help.md behaviours 15 to 23, decision 9; security.md M139): an
 * answer from the documents the build carries, the keymap in force and the closed-valued
 * settings, with no question and no grant, and making none. Refused unless the feature is on and
 * the user set `[agent] help = true`, the one consent it needs; limited to HELP_RATE a minute for
 * each connection; listed in `:mcp log`. It reads no page, tab, file of the user's or history,
 * sends no request and writes nothing but its log row and its count. The documents and the
 * result's builder load on the first call, not with this module.
 */
/**
 * core helpAnswer over the documents the build carries and the keymap and settings in force:
 * `agent-help`'s answer, and the brief a question that names Vimma brings into a task of the
 * chat window (docs/specs/agent-help.md behaviour 30). It checks no setting and counts nothing:
 * its callers do. The documents and the builder load at the first call.
 */
export async function guideAnswer(args: AgentArgs["agent-help"]) {
  const { helpAnswer } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/core/guide-help.mjs",
  );
  const { GuideDocs } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/GuideDocs.sys.mjs",
  );
  const guide = await GuideDocs.load();
  defaultKeymap ??= compileKeymap(
    {},
    { mac: (Services.appinfo as { OS?: string }).OS === "Darwin" },
  );
  const { config, keymap } = McpHost.helpProfile;
  return helpAnswer(
    guide,
    { keymap: keymap ?? defaultKeymap, defaults: defaultKeymap, config },
    args,
  );
}

async function runHelp(conn: ConnId, args: AgentArgs["agent-help"]) {
  const asked = { detail: args.about ?? `section ${args.section}` };
  if (!Services.prefs.getBoolPref(AGENT_HELP_PREF, false) || McpHost.agentConfig?.help !== true) {
    throw new AgentError(
      "failed",
      `${HELP_TOOL} is off in this profile: ask the user to turn it on with help = true under ` +
        "[agent] in config.toml",
    );
  }
  const { HELP_RATE } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/core/guide-help.mjs",
  );
  helpCalls ??= new CallRate(HELP_RATE);
  if (!helpCalls.take(conn, Date.now())) {
    AgentGate.note(conn, HELP_TOOL, asked, "busy");
    throw rateDenied(helpCalls, conn, `${HELP_TOOL} calls`);
  }
  const answer = await guideAnswer(args);
  if ("refused" in answer) {
    AgentGate.note(conn, HELP_TOOL, asked, "failed");
    throw new AgentError("failed", answer.refused);
  }
  AgentGate.note(conn, HELP_TOOL, { detail: args.about ?? answer.section.title }, "unasked");
  return {
    text: answer.text,
    section: { number: answer.section.number, title: answer.section.title, url: answer.url },
  };
}

/** The steps whose result waits a moment for the outcome of a download they started. */
const STEP_COMMANDS: readonly string[] = [
  "agent-open",
  "agent-activate",
  "agent-press",
  "agent-keys",
  "agent-fill",
];
/** How long a step's result waits for its download's outcome (security.md M120). */
const STEP_DOWNLOAD_WAIT_MS = 5_000;

/**
 * docs/specs/agent-one-question.md behaviour 10 (security.md M120): a result names what became
 * of the connection's downloads since its last result: a step's waits a moment for a download
 * that started since the step began; a download not done by then is named in a later result too.
 */
async function withDownloads<T>(
  conn: ConnId,
  command: string,
  began: number,
  result: T,
): Promise<T> {
  // A ping's or a hello's reply reaches no model (vimma-ctl drops it): it tells nothing.
  if (command === "agent-ping" || command === "agent-hello") return result;
  const wait = STEP_COMMANDS.includes(command) ? STEP_DOWNLOAD_WAIT_MS : 0;
  const downloads = await AgentDownloads.told(conn, wait, began);
  if (!downloads.length || !result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }
  return { ...result, downloads };
}

/**
 * docs/specs/agent-apis.md behaviour 21, decision 23: a page tool's result for a page whose
 * host a service's `sites` holds names that service, once per service and connection, so an
 * agent working on a service's pages learns its API is set up. Only names from apis/ go in.
 * An open that waits for no page returns only its tab, so its own address stands for the page.
 */
function withApiHint<T>(conn: ConnId, request: { command: string; args: object }, result: T): T {
  if (!API_HINT_COMMANDS.includes(request.command)) return result;
  const shown = (result as { url?: unknown } | null)?.url;
  const opened = (request.args as { url?: unknown }).url;
  const url = typeof shown === "string" ? shown : request.command === "agent-open" ? opened : null;
  // Behaviour 58: no hint for a service the user turned off.
  const on = ApiHost.services.filter((s) => s.enabled);
  if (typeof url !== "string" || !on.length) return result;
  let told = apiHinted.get(conn);
  if (!told) apiHinted.set(conn, (told = new Set()));
  const api = siteServices(on, url, told);
  return api.length ? { ...result, api } : result;
}

/**
 * docs/specs/agent-site-notes.md behaviours 12 and 13: a page tool's result about a site that
 * has notes carries them, the first time this connection reaches the site. The page is the one
 * the result shows, as for the API hint; an open that waits for no page names its own address.
 */
async function withSiteNotes<T>(
  conn: ConnId,
  request: { command: string; args: object },
  result: T,
): Promise<T> {
  if (!API_HINT_COMMANDS.includes(request.command) || !AgentSiteNotes.on) return result;
  const shown = (result as { url?: unknown } | null)?.url;
  const opened = (request.args as { url?: unknown }).url;
  const url = typeof shown === "string" ? shown : request.command === "agent-open" ? opened : null;
  if (typeof url !== "string") return result;
  let notes;
  try {
    notes = await AgentSiteNotes.forResult(conn, url);
  } catch (e) {
    console.error("vimma site notes:", e);
    return result;
  }
  return notes ? { ...result, notes } : result;
}

/** What this module lends the API commands (agent-api-commands.mts lendApiCommands). */
export type ApiLent = {
  ask: typeof ask;
  askAddress: typeof askAddress;
  currentCtl: typeof currentCtl;
  granted: typeof granted;
  rateDenied: typeof rateDenied;
};
/** What this module lends the page commands (agent-page-commands.mts lendPageCommands). */
export type PageLent = {
  ask: typeof ask;
  askAddress: typeof askAddress;
  granted: typeof granted;
  isTaskSite: typeof isTaskSite;
  rateDenied: typeof rateDenied;
  AgentTabOwners: typeof AgentTabOwners;
};
lendApiCommands({ ask, askAddress, currentCtl, granted, rateDenied });
lendPageCommands({ ask, askAddress, granted, isTaskSite, rateDenied, AgentTabOwners });
