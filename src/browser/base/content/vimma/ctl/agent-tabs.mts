/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What an agent can reach (docs/specs/vimma-mcp.md, decision 7): the tabs of the agent workspace
// **and** of its connection's container, in a normal window (private windows have no workspaces
// and are never enumerated), and of those only the ones its connection may see
// (docs/specs/builtin-agent.md B17). A conversation of the built-in agent has a container of its
// own inside the agent workspace; MCP connections share the workspace's own (agent-chat-v2
// Behaviours 36-41, V22-V23). Also the check after the user's yes that the tab and URL are still the ones asked about
// (decision 19). Nothing here asks the user: agent-commands.mts asks through AgentGate first and
// calls these before and after. It is its one importer (RESTRICTED in tools/layering/layers.ts).

import { isBuiltinConn } from "../core/agent.mjs";
import { agentTabTitle } from "../core/agent-keys.mjs";
import { TAB_CONVERSATION_KEY, agentTabVisible } from "../core/agent-owners.mjs";
import { workspaceOfTab } from "../core/workspaces.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { AgentError, denied } from "./agent-errors.mjs";

import type { ConnId } from "../core/agent.mjs";

type LazyName = "PrivateBrowsingUtils" | "SessionStore";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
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
 * 30), by the tab element: unloading a tab gives its browser a new id but keeps the element, and
 * a tab moved between workspaces is reopened as a new element, which belongs to none. In memory
 * only: after a restart no tab is owned. A released tab (agent-chat-v2 Behaviour 18) is kept as
 * null, owned by none, so that its opener's conversation does not take it back through
 * `openerTab` (ownerOf). An owned tab carries its conversation's stored id in the session
 * (TAB_CONVERSATION_KEY, agent-chat-v2 V11), which only says which restored tabs to offer back:
 * it never makes a tab owned without the user's y (V12).
 */
const owners: WeakMap<Tab, ConnId | null> = new WeakMap();
/** Each conversation's tabs, to let them go with it. */
const ownedBy: Map<ConnId, Set<WeakRef<Tab>>> = new Map();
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
  const was = owners.get(tab);
  owners.set(tab, conn);
  let set = ownedBy.get(conn);
  if (!set) ownedBy.set(conn, (set = new Set()));
  // Once per tab, so that giving and releasing it again and again does not grow the set.
  if (was !== conn) set.add(new WeakRef(tab));
  setMark(tab, storedIds.get(conn) ?? "");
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

/**
 * The conversation `tab` belongs to, or null. A tab a page or the user opened from an owned tab
 * (its `openerTab`, set by tabbrowser's addTab), or from a tab opened so, belongs to that
 * conversation, even when the opener has closed since: the element and its owner stay known.
 */
export function ownerOf(tab: Tab): ConnId | null {
  const seen: Set<Tab> = new Set();
  for (let t = tab as Tab | null | undefined; t && !seen.has(t); t = t.openerTab) {
    seen.add(t);
    const conn = owners.get(t);
    if (conn === null) return null;
    if (conn !== undefined) {
      if (t !== tab) own(tab, conn);
      return conn;
    }
  }
  return null;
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
    if (create) throw new AgentError("failed", "this conversation has no container");
    return NO_CONTAINER;
  }
  const known = WorkspaceStore.conversationContainer(uid);
  if (known !== null) return known;
  if (!create) return NO_CONTAINER;
  try {
    return WorkspaceStore.createConversationContainer(uid);
  } catch (e) {
    console.error("vimma agent: a conversation's container could not be made", e);
    throw new AgentError("failed", "this conversation's container could not be made");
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
    throw new AgentError("failed", "there is no agent workspace in Vimma (containers off?)");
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
 * userTypedValue read goes with the bump to 163, here and in AgentDrive's keys result.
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
  for (const ref of ownedBy.get(conn) ?? []) {
    const tab = ref.deref();
    if (tab && owners.get(tab) === conn) owners.delete(tab);
  }
  ownedBy.delete(conn);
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
  if (!isBuiltinConn(conn) || ownerOf(tab) !== conn) return false;
  // Every tab opened from this one stays the conversation's: its owner is fixed now, before the
  // opener walk would find the released tab, so a release moves exactly the selected tab,
  // whether or not a listing had already asked who owns the others.
  for (const win of normalWindows()) for (const t of win.gBrowser.tabs) if (t !== tab) ownerOf(t);
  owners.set(tab, null);
  // Released, it is no longer the conversation's to be offered after a restart (V11).
  setMark(tab, "");
  const set = ownedBy.get(conn);
  for (const ref of set ?? []) if (ref.deref() === tab) set?.delete(ref);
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
  const owned = [...(ownedBy.get(conn) ?? [])].map((ref) => ref.deref()).reverse();
  return owned.find(mine) ?? null;
}
