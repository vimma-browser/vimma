/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What an agent can reach (docs/specs/vimma-mcp.md, decision 7): the tabs of the agent workspace
// **and** of its connection's container, in a normal window (private windows have no workspaces
// and are never enumerated), and of those only the ones its connection may see
// (docs/specs/builtin-agent.md B17). A conversation of the built-in agent has a container of its
// own inside the agent workspace; MCP connections share the workspace's own (agent-chat-v2
// Behaviours 36-41, V22-V23). Also the check after the user's yes that the tab and URL are
// still the ones asked about (decision 19). Nothing here asks the user: the agent commands ask
// through AgentGate first and call these before and after. agent-commands.mts,
// agent-api-commands.mts and agent-page-commands.mts are its only importers (RESTRICTED in
// tools/layering/layers.ts); agent-waits.mts imports only its Tab type, which is erased.

import { isBuiltinConn } from "../core/agent.mjs";
import { agentTabTitle } from "../core/agent-keys.mjs";
import {
  MainTabs,
  SessionTabs,
  TAB_CONVERSATION_KEY,
  TabOwners,
  agentTabVisible,
  idleHistory,
  pickIdleTab,
  sessionTabsKey,
  taskTabsKey,
} from "../core/agent-owners.mjs";
import { workspaceOfTab } from "../core/workspaces.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { AgentError, denied } from "./agent-errors.mjs";

import type { ConnId } from "../core/agent.mjs";

type LazyName = "BrowserWindowTracker" | "PrivateBrowsingUtils" | "SessionStore";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

export type Win = BrowserWindow;
export type Tab = MozTabbrowserTab;
/**
 * The agent workspace as one connection sees it: `userContextId` is that connection's
 * container, the workspace's own for an MCP connection, the conversation's for a built-in one
 * (NO_CONTAINER before its first tab).
 */
export interface AgentWorkspace {
  id: string;
  name: string;
  userContextId: number;
}

/** A conversation's container before its first tab: no tab has it, so it sees none. */
const NO_CONTAINER = -1;

/**
 * Which built-in conversation owns which agent tab (docs/specs/builtin-agent.md B17, Behaviour
 * 30): core's TabOwners, keyed by the tab element and walking tabbrowser's `openerTab`. In
 * memory only: after a restart no tab is owned. An owned tab carries its conversation's stored
 * id in the session (TAB_CONVERSATION_KEY, agent-chat-v2 V11), which only says which restored
 * tabs to offer back: it never makes a tab owned without the user's y (V12).
 */
const owners: TabOwners<Tab, ConnId> = new TabOwners({
  opener: (tab: Tab) => tab.openerTab,
  onOwn: (tab: Tab, conn: ConnId) => setMark(tab, storedIds.get(conn) ?? ""),
});
/**
 * Which agent session opened which tab (docs/specs/agent-one-question.md behaviours 15 to 19):
 * apart from `owners`, which decides what a conversation sees, this decides which tabs a session
 * may close, which count toward `[mcp] max_tabs` and which Vimma closes when it ends. A
 * conversation's tabs are kept under its task, so that a task's end closes that task's.
 */
const sessions: SessionTabs<Tab> = new SessionTabs({ opener: (tab: Tab) => tab.openerTab });
/** Each MCP connection's session, by its `vimma-ctl mcp` process when the gate took one. */
const sessionKeys: Map<ConnId, string> = new Map();
/** Each conversation's task number, which its tabs are kept under. */
const tasks: Map<ConnId, number> = new Map();
/**
 * Each session's main tab, and each task's of a conversation (docs/specs/agent-main-tab.md
 * behaviour 1), by the key its tabs are kept under: where an open without `tab` loads.
 */
const mainTabs: MainTabs<Tab> = new MainTabs();
/** The tabs an open is loading into now, which a second open without `tab` does not take. */
const opening: WeakSet<Tab> = new WeakSet();

/** The tab each conversation's agent used last (`gt`). */
const lastUsed: Map<ConnId, WeakRef<Tab>> = new Map();
/** Each conversation's stored id, which its tabs carry (V11). */
const storedIds: Map<ConnId, string> = new Map();

/** The stored id `tab` carries, or "". */
function markOf(tab: Tab) {
  try {
    return String(lazy.SessionStore.getCustomTabValue(tab, TAB_CONVERSATION_KEY) || "");
  } catch {
    // a tab SessionStore does not track (closing): it carries nothing
    return "";
  }
}

/** @param uid "" removes the mark */
function setMark(tab: Tab, uid: string) {
  try {
    if (uid) lazy.SessionStore.setCustomTabValue(tab, TAB_CONVERSATION_KEY, uid);
    else if (markOf(tab)) lazy.SessionStore.deleteCustomTabValue(tab, TAB_CONVERSATION_KEY);
  } catch (e) {
    console.error("vimma agent: a tab's conversation mark could not be written", e);
  }
}

export function own(tab: Tab, conn: ConnId) {
  owners.own(tab, conn);
}

/** Conversation `conn`'s stored id, which the tabs it comes to own carry in the session (V11). */
export function setStoredId(conn: ConnId, uid: string) {
  storedIds.set(conn, uid);
}

/**
 * The tabs a restart left with stored id `uid` (V11): in the conversation's container of the
 * agent workspace (agent-chat-v2 Behaviour 41), in a normal window, owned by no conversation,
 * which no agent reaches until the user's y. A tab moved out was reopened without it. Working
 * out ownership may claim a tab through its opener (ownerOf), which then is not offered: after a
 * restart no tab has an opener, so that is a tab opened from an owned one since.
 */
export function markedTabs(uid: string): Tab[] {
  const agent = WorkspaceStore.agent;
  const container = uid ? WorkspaceStore.conversationContainer(uid) : null;
  if (!agent || container === null) return [];
  const ws = { id: agent.id, name: agent.name, userContextId: container };
  return normalWindows().flatMap((win) =>
    win.gBrowser.tabs.filter(
      (t: Tab) => markOf(t) === uid && inAgentWorkspace(win, t, ws) && ownerOf(t) === null,
    ),
  );
}

/**
 * Every tab, in every window, that carries stored id `uid` loses it: its conversation was
 * deleted, or the offer of its tabs back was declined (agent-chat-v2 Behaviour 20).
 */
export function unmark(uid: string) {
  if (!uid) return;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.closed || !win.gBrowser) continue;
    for (const tab of win.gBrowser.tabs) if (markOf(tab) === uid) setMark(tab, "");
  }
}

/** The conversation `tab` belongs to, or null (core TabOwners.ownerOf: opener walk). */
export function ownerOf(tab: Tab): ConnId | null {
  return owners.ownerOf(tab);
}

/**
 * Whether connection `conn`, whose container is `container`, may see `tab`: a conversation only
 * its own tabs in its own container, an MCP connection only those of the shared container no
 * conversation owns (B17; core agentTabVisible).
 */
const visibleTo = (tab: Tab, conn: ConnId, container: number) =>
  agentTabVisible(
    { container: tab.userContextId, owner: ownerOf(tab) },
    { conn: isBuiltinConn(conn) ? conn : null, container },
  );

/**
 * The container connection `conn`'s tabs are in (agent-chat-v2 V22, V23): the agent
 * workspace's own for an MCP connection; for a conversation, its own, which `create` makes with
 * its first tab, and NO_CONTAINER until then. A conversation whose stored id is unknown has
 * none and makes none.
 * @param shared the agent workspace's container
 */
function containerOf(conn: ConnId, shared: number, create: boolean = false): number {
  if (!isBuiltinConn(conn)) return shared;
  const uid = storedIds.get(conn);
  if (!uid) {
    if (create)
      throw new AgentError(
        "failed",
        "this conversation has no container: tell the user, and stop here",
      );
    return NO_CONTAINER;
  }
  const known = WorkspaceStore.conversationContainer(uid);
  if (known !== null) return known;
  if (!create) return NO_CONTAINER;
  try {
    return WorkspaceStore.createConversationContainer(uid);
  } catch (e) {
    console.error("vimma agent: a conversation's container could not be made", e);
    throw new AgentError(
      "failed",
      "this conversation's container could not be made: tell the user, and stop here",
    );
  }
}

/**
 * The agent workspace as connection `conn` sees it, or a refusal when there is none
 * (containers off). With `create`, a conversation's container is made if it has none yet: only
 * for a step that opens a tab or sends a request in it.
 */
export function agentWorkspace(
  conn: ConnId,
  { create = false }: { create?: boolean } = {},
): AgentWorkspace {
  const w = WorkspaceStore.agent;
  if (!w || w.userContextId === null || w.userContextId === undefined) {
    throw new AgentError(
      "failed",
      "there is no agent workspace in Vimma (containers off?): ask the user to turn " +
        "containers on, then try again",
    );
  }
  return { id: w.id, name: w.name, userContextId: containerOf(conn, w.userContextId, create) };
}

/**
 * Whether the agent workspace is still the one `asked` was taken from, as connection `conn`
 * sees it: the same workspace and the same container for `conn` (decision 19). A conversation
 * asked before it had a container may find the one another of its steps made meanwhile, as when
 * an agent CLI sends its first two opens at once: that container is its own by its name.
 */
export function sameAgentWorkspace(asked: AgentWorkspace, conn: ConnId) {
  const now = WorkspaceStore.agent;
  if (!now || now.id !== asked.id || now.userContextId === null) return false;
  const container = containerOf(conn, now.userContextId);
  if (container === asked.userContextId) return true;
  return isBuiltinConn(conn) && asked.userContextId === NO_CONTAINER;
}

/** Normal browser windows: never a private one (decision 7). */
export function normalWindows() {
  const out: Win[] = [];
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.closed || !win.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) continue;
    out.push(win);
  }
  return out;
}

/**
 * Whether `tab` belongs to the agent: its container is the agent workspace's, and its window's
 * model has it in that workspace, not adopted there as a foreign tab (decision 7); and it is
 * one connection `conn` may see (B17).
 */
export function isAgentTab(win: Win, tab: Tab, agent: AgentWorkspace, conn: ConnId) {
  return inAgentWorkspace(win, tab, agent) && visibleTo(tab, conn, agent.userContextId);
}

/**
 * Whether `tab` is in container `agent.userContextId` and its window's model has it in the agent
 * workspace, not adopted there as a foreign tab (decision 7), whoever owns it.
 */
function inAgentWorkspace(win: Win, tab: Tab, agent: AgentWorkspace) {
  if (tab.closing || tab.pinned || tab.userContextId !== agent.userContextId) return false;
  const ww = WindowWorkspaces.get(win);
  const model = ww?.model;
  if (!ww || !model || ww.isForeign(tab)) return false;
  return workspaceOfTab(model, ww.idOf(tab))?.id === agent.id;
}

/**
 * The agent's tabs, in window and strip order. With `name`, after the user's yes to the list, a
 * lazy one (restored, or unloaded under memory pressure) gets its browser, which gives it the
 * id agents name it by; its page loads only when it is read (spec B2). Without, nothing is
 * touched: a lazy tab has no id yet, so no agent can name it.
 */
export function agentTabs(
  agent: AgentWorkspace,
  conn: ConnId,
  name: boolean = false,
): { win: Win; tab: Tab }[] {
  return normalWindows().flatMap((win) =>
    win.gBrowser.tabs
      .filter((t: Tab) => isAgentTab(win, t, agent, conn))
      .flatMap((tab: Tab) => {
        if (name && !tab.linkedPanel) win.gBrowser.insertBrowser(tab);
        return [{ win, tab }];
      }),
  );
}

export const tabId = (tab: Tab) => String(tab.linkedBrowser.browserId);
/**
 * The tab's URL. A tab not loaded yet (lazy, or restored and pending) shows about:blank in its
 * browser: its URL is in its session history, as SessionStore keeps it.
 */
export function tabUrl(tab: Tab) {
  const uri = String(tab.linkedBrowser.currentURI?.spec ?? "about:blank");
  if (uri !== "about:blank" || (tab.linkedPanel && !tab.hasAttribute("pending"))) return uri;
  try {
    const state = JSON.parse(lazy.SessionStore.getTabState(tab));
    const entries = Array.isArray(state?.entries) ? state.entries : [];
    const entry = entries[(Number(state.index) || entries.length) - 1];
    if (typeof entry?.url === "string" && entry.url) return entry.url;
  } catch {
    // no session for it: what the browser says
  }
  return uri;
}

/**
 * The tab's title as the agent may see it (security.md M21, #1209): core's agentTabTitle, with
 * the URL the tab is at and the URL it is loading.
 */
export function tabTitle(tab: Tab) {
  return agentTabTitle(
    tab.label,
    tab.labelIsContentTitle,
    tabUrl(tab),
    loadingUrl(tab.linkedBrowser),
  );
}

/**
 * The URL a browser is loading, which Tabbrowser keeps for the address bar until the load ends:
 * userTypedValue on Firefox 162, urlbarOverrideValue from Firefox 163, which renames it. The
 * userTypedValue read goes with the bump to 163, here, in AgentDrive's keys result and in
 * whats-new-ops's shows.
 */
export function loadingUrl(b: MozTabBrowser | null | undefined): string | null | undefined {
  return b?.urlbarOverrideValue ?? b?.userTypedValue;
}

/**
 * The agent tab with id `id`, or invalid-args: a tab of any other workspace, container or
 * window is unknown to the agent (decision 7), and so is another conversation's tab, in the same
 * words, so that no connection learns which tabs the others have (B17). Nothing is asked.
 */
export function findAgentTab(agent: AgentWorkspace, id: string, conn: ConnId) {
  const all = agentTabs(agent, conn);
  const index = all.findIndex(({ tab }) => tabId(tab) === id);
  const found = all[index];
  if (!found) {
    throw new AgentError("invalid-args", `tab ${id} is not a tab of the agent workspace`);
  }
  // A command named the tab, asked or not, ran or not: `gt` goes to it.
  if (isBuiltinConn(conn)) used(found.tab, conn);
  return { ...found, index: index + 1 };
}

export function describeTab(tab: Tab) {
  return { tab: tabId(tab), title: String(tab.label ?? ""), url: tabUrl(tab) };
}

/**
 * The URL an agent may load: http or https, checked on what the URL parser made of the text too
 * (the validator checked the text).
 */
export function agentUri(url: string) {
  let uri: nsIURI;
  try {
    uri = Services.io.newURI(url);
  } catch {
    throw new AgentError("invalid-args", "url is not a valid URL");
  }
  if (uri.scheme !== "http" && uri.scheme !== "https") {
    throw new AgentError("invalid-args", "url scheme must be http or https");
  }
  return uri;
}

/** A principal for loads an agent asks for: no authority, in the agent's container. */
export function agentPrincipal(userContextId: number) {
  return Services.scriptSecurityManager.createNullPrincipal({ userContextId });
}

/**
 * The site of the page in `tab`, its registrable domain, or its host when it has none
 * (mcp-drive D18): what an allowance of `a` is for (docs/specs/mcp-consequence.md K5).
 */
export function siteOfTab(tab: Tab) {
  const uri = tab.linkedBrowser.currentURI;
  try {
    return Services.eTLD.getBaseDomain(uri);
  } catch {
    try {
      return String(uri?.asciiHost ?? "");
    } catch {
      return "";
    }
  }
}

/** After the yes: the tab must still be the agent's with the URL asked about (decision 19). */
export function stillAsAsked(asked: AgentWorkspace, id: string, url: string, conn: ConnId) {
  if (!sameAgentWorkspace(asked, conn)) throw denied("changed");
  let found;
  try {
    found = findAgentTab(asked, id, conn);
  } catch {
    throw denied("changed");
  }
  if (tabUrl(found.tab) !== url) throw denied("changed");
  return found;
}

/**
 * A conversation that left memory: its tabs go back to no one (B17). With its stored id (a
 * deleted conversation), its tabs lose their mark too; without (a restart, as tests make one),
 * they keep it, to be offered back (agent-chat-v2 Behaviour 20).
 */
export function forgetOwners(conn: ConnId, uid?: string) {
  owners.forget(conn);
  if (isBuiltinConn(conn)) forgetConversationTabs(conn);
  lastUsed.delete(conn);
  storedIds.delete(conn);
  if (uid) unmark(uid);
}

/** A conversation's agent named or opened `tab` (agent-chat-v2 Behaviour 17). */
export function used(tab: Tab, conn: ConnId) {
  lastUsed.set(conn, new WeakRef(tab));
}

/**
 * `:agent release` (agent-chat-v2 Behaviour 18): conversation `conn`'s tab becomes a tab no
 * conversation owns, which MCP connections see. Another's tab, or one no conversation owns,
 * stays as it is. Returns whether it was released.
 */
export function release(tab: Tab, conn: ConnId) {
  if (!isBuiltinConn(conn)) return false;
  // The tabs opened from it stay the conversation's (core TabOwners.release), so every tab of
  // every normal window is named, read only once the release is allowed.
  function* all(): Generator<Tab> {
    for (const win of normalWindows()) yield* win.gBrowser.tabs as Tab[];
  }
  if (!owners.release(tab, conn, all())) return false;
  // Released, it is no longer the conversation's to be offered after a restart (V11).
  setMark(tab, "");
  if (lastUsed.get(conn)?.deref() === tab) lastUsed.delete(conn);
  return true;
}

/**
 * The tab `gt` goes to (agent-chat-v2 Behaviour 17): the one conversation `conn`'s agent used
 * last, while it is still the conversation's agent tab, else the conversation's tab it came to
 * last; null with none.
 */
export function lastTabOf(agent: AgentWorkspace, conn: ConnId): Tab | null {
  const mine = (tab: Tab | undefined) => {
    const win = tab?.ownerDocument?.defaultView as unknown as Win | null | undefined;
    if (!tab || !win || win.closed || !tab.isConnected) return false;
    return !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && isAgentTab(win, tab, agent, conn);
  };
  const last = lastUsed.get(conn)?.deref();
  if (mine(last)) return last as Tab;
  const owned = owners.tabsOf(conn).reverse();
  return owned.find(mine) ?? null;
}

/**
 * MCP connection `conn` said hello as `vimma-ctl mcp` process `session` (the gate's, when it took
 * it): its tabs are that session's, which a reconnect of the process keeps (mcp-session-grants S3).
 * @returns the session's key
 */
export function setSession(conn: ConnId, session?: string): string {
  const key = sessionTabsKey(conn, session);
  sessionKeys.set(conn, key);
  return key;
}

/** The session connection `conn`'s tabs are kept under. */
export function sessionOfConn(conn: ConnId): string {
  return sessionKeys.get(conn) ?? sessionTabsKey(conn);
}

/** The key the tabs `conn` opens now are kept under: a conversation's running task, or its session. */
function openKey(conn: ConnId) {
  return isBuiltinConn(conn) ? taskTabsKey(conn, tasks.get(conn) ?? 0) : sessionOfConn(conn);
}

/** Connection `conn` opened `tab`, or started in it as the idle tab (behaviour 15). */
export function opened(tab: Tab, conn: ConnId) {
  sessions.opened(tab, openKey(conn));
}

/** Whether `conn`'s session opened `tab`, or a page opened it from one of those (rule E). */
export function isOwnTab(tab: Tab, conn: ConnId): boolean {
  return sessions.isOwn(tab, sessionOfConn(conn));
}

/** The agent tabs `conn` sees that its session opened, in window and strip order (behaviour 16). */
export function ownTabs(agent: AgentWorkspace, conn: ConnId): Tab[] {
  return agentTabs(agent, conn)
    .map(({ tab }) => tab)
    .filter((tab) => isOwnTab(tab, conn));
}

/**
 * Whether `tab` is the session's of `key`, exactly: one task's, for a task's end. `opener` walks
 * as isOwnTab does, so a tab a page opened from the task's tab is the task's.
 */
export function isKeyTab(tab: Tab, key: string): boolean {
  return sessions.ofKey(key, [tab]).length === 1;
}

/**
 * The main tab of `conn`'s session, or of a conversation's running task (agent-main-tab
 * behaviour 1), or null: none yet, or it is closed, left the agent workspace, is no longer the
 * session's own, is handed to the user (`handed`), or an open of the session is loading into it
 * now (behaviour 3: two opens at once are two pages at once).
 */
export function mainTabOf(
  agent: AgentWorkspace,
  conn: ConnId,
  handed: (tab: Tab) => boolean,
): Tab | null {
  const tab = mainTabs.get(openKey(conn));
  return tab && usableMain(tab, agent, conn, handed) && !opening.has(tab) ? tab : null;
}

/** Whether `tab` may be `conn`'s main tab now: behaviour 1's checks, but for an open into it. */
function usableMain(
  tab: Tab,
  agent: AgentWorkspace,
  conn: ConnId,
  handed: (tab: Tab) => boolean,
): boolean {
  const win = tab.ownerDocument?.defaultView as unknown as Win | null | undefined;
  if (!win || win.closed || !tab.isConnected || tab.closing) return false;
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return false;
  return isAgentTab(win, tab, agent, conn) && isOwnTab(tab, conn) && !handed(tab);
}

/**
 * `tab` is the main tab of `conn`'s session or running task, unless it has one already that
 * could still be one (behaviour 3), which stays the main tab.
 */
export function claimMainTab(
  tab: Tab,
  conn: ConnId,
  agent: AgentWorkspace,
  handed: (tab: Tab) => boolean,
) {
  const key = openKey(conn);
  const now = mainTabs.get(key);
  if (now && usableMain(now, agent, conn, handed)) return;
  mainTabs.set(key, tab);
}

/**
 * An open loads into `tab` until `done` settles: a second open without `tab` meanwhile opens a
 * tab of its own rather than load over it (behaviour 3).
 */
export function loadingInto<R>(tab: Tab, done: Promise<R>): Promise<R> {
  opening.add(tab);
  return done.finally(() => opening.delete(tab));
}

/** The session `tab` was opened by, or null. */
export function sessionOfTab(tab: Tab): string | null {
  return sessions.sessionOf(tab);
}

/** The session of `key` ended: no tab is its own any longer. */
export function forgetSession(key: string) {
  sessions.forget(key);
  mainTabs.forget(key);
}

/**
 * A conversation's next task begins: its tabs from now on are that task's (behaviour 17).
 * @param last  the tab the conversation's agent used last
 * @param from  the tab selected where the user started the task (agent-main-tab behaviour 4):
 *   by default, the selected tab of the normal window used last, where the chat's Enter was
 */
export function startTask(
  conn: ConnId,
  last: Tab | null,
  from: Tab | null = startedFrom(),
): string {
  const n = (tasks.get(conn) ?? 0) + 1;
  tasks.set(conn, n);
  const key = taskTabsKey(conn, n);
  // The last task's main tab is not this one's.
  mainTabs.clear(taskTabsKey(conn, n - 1));
  // The next task goes on in the tab the last one's agent used last (decision 17).
  if (last && isOwnTab(last, conn)) sessions.opened(last, key);
  // agent-main-tab behaviour 4: its main tab is the conversation's tab the user started it
  // from; else, started from the agent workspace's idle tab, none yet, so that its first open
  // takes that tab; else the tab used last. A tab of another workspace is never one.
  let agent: AgentWorkspace | null = null;
  try {
    agent = agentWorkspace(conn);
  } catch {
    // no agent workspace: the task's first open says so
  }
  const own = (tab: Tab | null): tab is Tab => {
    const win = tab?.ownerDocument?.defaultView as unknown as Win | null | undefined;
    if (!agent || !tab || !win || win.closed || !tab.isConnected) return false;
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return false;
    return isOwnTab(tab, conn) && isAgentTab(win, tab, agent, conn);
  };
  // The tab stays the task's that opened it, so that this task's end does not close a tab an
  // earlier task left open.
  if (own(from)) {
    mainTabs.set(key, from);
  } else if (!(from && idleTab()?.tab === from) && own(last)) mainTabs.set(key, last);
  return key;
}

/** The selected tab of the normal window used last, or null. */
function startedFrom(): Tab | null {
  const win = lazy.BrowserWindowTracker.getTopWindow({ private: false, allowPopups: false });
  return (win?.gBrowser?.selectedTab as Tab | undefined) ?? null;
}

/** The key of conversation `conn`'s running (or last) task. */
export function taskKey(conn: ConnId): string {
  return taskTabsKey(conn, tasks.get(conn) ?? 0);
}

/** A conversation left memory: its tasks' tabs are no session's. */
export function forgetConversationTabs(conn: ConnId) {
  sessions.forget(sessionTabsKey(conn));
  mainTabs.forget(sessionTabsKey(conn));
  tasks.delete(conn);
}

/**
 * The pages `tab` has shown: its current one and its session history, as the parent holds it
 * (SHIP), or SessionStore's copy for a tab with no browser yet or one not restored yet.
 */
function shownUrls(tab: Tab): string[] {
  const urls = [tabUrl(tab)];
  const sh = tab.linkedPanel ? tab.linkedBrowser.browsingContext?.sessionHistory : null;
  if (sh && !tab.hasAttribute("pending")) {
    for (let i = 0; i < sh.count; i++) urls.push(String(sh.getEntryAtIndex(i)?.URI?.spec ?? ""));
    return urls;
  }
  try {
    const state = JSON.parse(lazy.SessionStore.getTabState(tab));
    for (const e of Array.isArray(state?.entries) ? state.entries : []) urls.push(String(e?.url));
  } catch {
    // no session for it: its current page alone
  }
  return urls;
}

/**
 * Whether `tab` of the agent workspace's own container is idle (behaviour 15): it has shown only
 * a blank or start page, is not loading (nor holds an address the user is typing), and no
 * conversation and no agent session has it.
 */
function isIdle(tab: Tab): boolean {
  if (ownerOf(tab) !== null || sessions.sessionOf(tab) !== null) return false;
  if (tab.hasAttribute("busy") || loadingUrl(tab.linkedBrowser)) return false;
  // A tab a page opened keeps that page as its opener, which could navigate it under the agent;
  // a new tab has none.
  if (tab.openerTab || tab.linkedBrowser?.browsingContext?.opener) return false;
  // A shown new tab whose address bar has the focus is one the user is about to type in.
  const win = tab.ownerDocument?.defaultView as unknown as Win | null;
  if (tab.selected && win?.gURLBar?.focused) return false;
  return idleHistory(shownUrls(tab));
}

/**
 * The agent workspace's idle tab (behaviour 15, decision 15), or null: in the workspace's own
 * container, in a normal window, not pinned; with several, the selected one, else the one
 * selected last.
 */
export function idleTab(): { win: Win; tab: Tab } | null {
  const w = WorkspaceStore.agent;
  if (!w || w.userContextId === null || w.userContextId === undefined) return null;
  const shared = { id: w.id, name: w.name, userContextId: w.userContextId };
  const idle = normalWindows().flatMap((win) =>
    win.gBrowser.tabs
      .filter((t: Tab) => inAgentWorkspace(win, t, shared) && isIdle(t))
      .map((tab: Tab) => ({
        tab: { win, tab },
        selected: !!tab.selected,
        lastAccessed: Number(tab.lastAccessed) || 0,
      })),
  );
  return pickIdleTab(idle);
}

/**
 * Every normal window's tabs of the agent workspace, in strip order, whatever their container
 * or owner: what a session's end weighs, so that the workspace's last tab is never closed
 * (behaviour 17).
 */
export function workspaceTabs(): { win: Win; tabs: Tab[] }[] {
  const agent = WorkspaceStore.agent;
  if (!agent) return [];
  return normalWindows().map((win) => {
    const ww = WindowWorkspaces.get(win);
    const model = ww?.model;
    const tabs =
      ww && model
        ? win.gBrowser.tabs.filter(
            (t: Tab) =>
              !t.closing &&
              !t.pinned &&
              !ww.isForeign(t) &&
              workspaceOfTab(model, ww.idOf(t))?.id === agent.id,
          )
        : [];
    return { win, tabs };
  });
}
