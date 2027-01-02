/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which conversation owns which agent-workspace tab (docs/specs/builtin-agent.md B17,
// Behaviour 30), so one conversation's model cannot read or act in another's pages. A tab
// belongs to the conversation that opened it, was given it, or owns its opener; a tab moved
// there by the user belongs to none until given. MCP connections (conversation null) see only
// the tabs no conversation owns (agentTabVisible, below). Kept in memory: after a restart no tab
// is owned, and a tab that carries its conversation's id in the session is offered back
// (agent-chat-v2 Behaviour 20).

import type { Identity } from "../workspaces/workspacedefs.ts";

/** A conversation's gate connection (`builtin:<n>`). */
export type ConvId = string | number;

/**
 * The ownership rules, keyed by the tab itself: in the browser the tab element, since unloading
 * a tab gives its browser a new id but keeps the element, and a tab moved between workspaces is
 * reopened as a new element, which belongs to none. ctl/agent-tabs.mts builds the one the
 * browser uses and keeps around it what needs Firefox (the session marks, the windows' tabs).
 *
 * A released tab (agent-chat-v2 Behaviour 18) is kept as null, owned by none, so that its
 * opener's conversation does not take it back through the opener walk (ownerOf).
 */
export class TabOwners<T extends object, C extends ConvId = ConvId> {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare owners: WeakMap<T, C | null>;
  /** Each conversation's tabs, in the order they came to be owned, to let them go with it. */
  declare ownedBy: Map<C, Set<WeakRef<T>>>;
  declare opener: (tab: T) => T | null | undefined;
  declare onOwn: (tab: T, conv: C) => void;

  /**
   * @param o.opener  the tab a page or the user opened `tab` from (tabbrowser's `openerTab`)
   * @param o.onOwn  called each time a tab comes to be owned, given or through its opener
   */
  constructor({
    opener,
    onOwn = () => {},
  }: {
    opener: (tab: T) => T | null | undefined;
    onOwn?: (tab: T, conv: C) => void;
  }) {
    this.owners = new WeakMap();
    this.ownedBy = new Map();
    this.opener = opener;
    this.onOwn = onOwn;
  }

  /** `tab` is conversation `conv`'s: it opened the tab, or was given it. */
  own(tab: T, conv: C): void {
    const was = this.owners.get(tab);
    this.owners.set(tab, conv);
    const set = this.refs(conv);
    this.ownedBy.set(conv, set);
    // Once per tab, so that giving and releasing it again and again does not grow the set.
    if (was !== conv) set.add(new WeakRef(tab));
    this.onOwn(tab, conv);
  }

  /**
   * The conversation `tab` belongs to, or null. A tab opened from an owned tab, or from a tab
   * opened so, belongs to that conversation, even when the opener has closed since: the opener
   * and its owner stay known. Found so, the tab is owned from then on (own), so a later change
   * of its opener's owner does not move it.
   */
  ownerOf(tab: T): C | null {
    const seen: Set<T> = new Set();
    for (let t = tab as T | null | undefined; t && !seen.has(t); t = this.opener(t)) {
      seen.add(t);
      const conv = this.owners.get(t);
      if (conv === null) return null;
      if (conv !== undefined) {
        if (t !== tab) this.own(tab, conv);
        return conv;
      }
    }
    return null;
  }

  /**
   * Conversation `conv`'s tab becomes a tab no conversation owns (agent-chat-v2 Behaviour 18).
   * Another's tab, or one no conversation owns, stays as it is. Every tab of `tabs` opened from
   * this one stays the conversation's: its owner is fixed first, before the opener walk would
   * find the released tab, so a release moves exactly the one tab, whether or not anything had
   * asked who owns the others. Returns whether it was released.
   * @param tabs  every open tab
   */
  release(tab: T, conv: C, tabs: Iterable<T>): boolean {
    if (this.ownerOf(tab) !== conv) return false;
    // Asked of the tab itself, ownerOf changes nothing: it is owned directly.
    for (const t of tabs) this.ownerOf(t);
    this.owners.set(tab, null);
    const set = this.refs(conv);
    for (const ref of set) if (ref.deref() === tab) set.delete(ref);
    return true;
  }

  /**
   * A conversation that left memory: its tabs go back to no one (B17), and so do the tabs
   * opened from them that nothing had asked about. A tab given to another since stays that one's.
   */
  forget(conv: C): void {
    for (const ref of this.refs(conv)) {
      const tab = ref.deref();
      if (tab && this.owners.get(tab) === conv) this.owners.delete(tab);
    }
    this.ownedBy.delete(conv);
  }

  /**
   * Conversation `conv`'s tabs still alive and its own, in the order they came to be owned: a
   * tab given away and back is listed once, where it came back (its last WeakRef in the set).
   */
  tabsOf(conv: C): T[] {
    // A collected tab (deref undefined) has no entry, so the owner check drops it too.
    const tabs = [...this.refs(conv)]
      .map((ref) => ref.deref())
      .filter((tab): tab is T => this.owners.get(tab as T) === conv);
    return tabs.filter((tab, i) => tabs.lastIndexOf(tab) === i);
  }

  /** Conversation `conv`'s set of WeakRefs, or a new empty one. */
  refs(conv: C): Set<WeakRef<T>> {
    return this.ownedBy.get(conv) ?? new Set();
  }
}

/**
 * The session's custom tab value that names the conversation a tab belongs to, by the
 * conversation's stored id (docs/specs/agent-chat-v2.md V11): after a restart, it says which
 * restored tabs to offer back. Ownership itself stays in memory.
 */
export const TAB_CONVERSATION_KEY = "vimma-agent-conversation";

/**
 * The prompt line's question when a reopened conversation has restored tabs to offer
 * (agent-chat-v2 Behaviour 20).
 * @param n  how many tabs, at least one
 */
export const restoredTabsQuestion = (n: number) =>
  n === 1
    ? "Give the agent tab this conversation had? y/N"
    : `Give the ${n} agent tabs this conversation had? y/N`;

/**
 * What a tab is called in the transcript (`you gave tab "…"`): its label, on one line, cut at
 * 60 characters.
 */
export const transcriptTabTitle = (label: string | null | undefined) =>
  [
    ...String(label ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, 60)
    .join("");

/**
 * A container for each conversation (docs/specs/agent-chat-v2.md Behaviours 36-41, V22-V28):
 * inside the one agent workspace, a conversation's tabs are in a container Vimma makes for it,
 * named after the conversation's stored id, so that its cookies, logins and site storage are
 * its own. The name is how the container is found again after a restart, and how one whose
 * conversation is gone is told from a container of the user's: nothing else records it.
 */
const CONTAINER_PREFIX = "vimma agent ";
/** A stored id, as AgentStore names a conversation's file: a lower-case UUID. */
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTAINER_NAME =
  /^vimma agent ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * The name of conversation `uid`'s container.
 * @param uid  its stored id
 */
export function conversationContainerName(uid: string): string {
  if (!UID.test(uid)) throw new Error("a conversation's container is named by its stored id");
  return `${CONTAINER_PREFIX}${uid}`;
}

/**
 * The stored id of the conversation whose container has name `name`, or null for any other
 * container.
 */
export function conversationOfContainer(name: string | null | undefined): string | null {
  // Stryker disable next-line StringLiteral: no other string stands in for a missing name, as
  // "null" and "undefined" do not match the pattern either
  return CONTAINER_NAME.exec(String(name ?? ""))?.[1] ?? null;
}

/**
 * Whether a viewer may see and act on a tab of the agent workspace (builtin-agent B17;
 * agent-chat-v2 Behaviours 36 and 41): the tab is in the viewer's container and owned as the
 * viewer is. A conversation's container is its own (null before its first tab), and it sees
 * there only the tabs it owns; an MCP connection (`conn` null) sees the shared container's tabs
 * that no conversation owns. A tab in a conversation's container owned by none, as after a
 * restart until the user's y, is therefore no agent's, and a conversation reaches no tab
 * outside its container, even one it owns.
 */
export function agentTabVisible(
  tab: { container: number; owner: ConvId | null },
  viewer: { conn: ConvId | null; container: number | null },
): boolean {
  if (viewer.container === null || viewer.container <= 0) return false;
  return tab.container === viewer.container && tab.owner === viewer.conn;
}

/**
 * The startup cleanup (agent-chat-v2 V26): the conversations' containers whose conversation is
 * no longer stored, as after a crash between deleting the file and deleting the container, or a
 * `keep_days` run while Vimma was closed. A container a workspace owns, one whose name is not
 * Vimma's, and one of a conversation in `keep` (in memory, not saved yet) are left alone.
 * @param identities  ContextualIdentityService.getPublicIdentities()
 * @param o  the stored ids, every workspace's container, and the ids to keep
 * @returns the containers to delete
 */
export function planConversationCleanup(
  identities: readonly Identity[],
  {
    stored,
    workspaceContainers,
    keep,
  }: {
    stored: Iterable<string>;
    workspaceContainers: readonly (number | null)[];
    keep: Iterable<string>;
  },
): number[] {
  const alive = new Set([...stored, ...keep]);
  return identities
    .filter((i) => {
      const uid = conversationOfContainer(i.name);
      return (
        uid !== null &&
        !alive.has(uid) &&
        i.userContextId > 0 &&
        !workspaceContainers.includes(i.userContextId)
      );
    })
    .map((i) => i.userContextId);
}

// ---------------------------------------------------------------------------------------------
// The tabs each agent session opened (docs/specs/agent-one-question.md behaviours 15 to 19,
// decisions 15 to 18; security.md M6 and the rules on a session's tabs). Apart from TabOwners'
// conversations above, which decide what a conversation sees: these decide which tabs an agent
// may close, which count toward `[mcp] max_tabs`, and which Vimma closes when the session ends.
// Recorded by Vimma from its own opens and the tabs' openers, never from what an agent says.

/** `[mcp] max_tabs` (decision 16): enough to compare several pages, few enough to stop a loop. */
export const MAX_TABS = Object.freeze({ default: 6, min: 1, max: 30 });

/**
 * The session an agent connection's tabs are kept under: its `vimma-ctl mcp` process when it has
 * one, so that a reconnect of that process keeps them (mcp-session-grants S3), else the
 * connection; a conversation of Vimma's own agent is its connection.
 * @param session  the process's id, as the gate took it
 */
export function sessionTabsKey(conn: ConvId, session?: string): string {
  if (typeof conn === "string" && conn.startsWith("builtin:")) return conn;
  return session ? `session:${session}` : `conn:${conn}`;
}

/** A conversation's task `n`: its tabs are the conversation's, and closed when it ends. */
export const taskTabsKey = (conn: ConvId, n: number) => `${conn}#${n}`;

/** The session a key of sessionTabsKey or taskTabsKey is of. */
export function sessionOfTabsKey(key: string): string {
  const at = key.indexOf("#");
  return at < 0 ? key : key.slice(0, at);
}

/**
 * Which session opened which tab: a tab is a session's when that session opened it, started in
 * it as the idle tab, or a page opened it from one of those (TabOwners' opener walk).
 */
export class SessionTabs<T extends object> {
  declare owners: TabOwners<T, string>;

  constructor({ opener }: { opener: (tab: T) => T | null | undefined }) {
    this.owners = new TabOwners<T, string>({ opener });
  }

  /** Session or task `key` opened `tab`, or started in it; a task's tab moves to the next. */
  opened(tab: T, key: string): void {
    this.owners.own(tab, key);
  }

  /** The session that opened `tab`, or null. */
  sessionOf(tab: T): string | null {
    const key = this.owners.ownerOf(tab);
    return key === null ? null : sessionOfTabsKey(String(key));
  }

  /** Whether session `session` opened `tab`. */
  isOwn(tab: T, session: string): boolean {
    return this.sessionOf(tab) === session;
  }

  /** Session `session`'s tabs among `tabs`, in their order. */
  of(session: string, tabs: Iterable<T>): T[] {
    return [...tabs].filter((t) => this.isOwn(t, session));
  }

  /** The tabs among `tabs` of exactly `key`: one task's. */
  ofKey(key: string, tabs: Iterable<T>): T[] {
    return [...tabs].filter((t) => this.owners.ownerOf(t) === key);
  }

  /** The session ended: no tab is its own any longer, none of its tasks' either. */
  forget(session: string): void {
    for (const key of [...this.owners.ownedBy.keys()]) {
      if (sessionOfTabsKey(String(key)) === session) this.owners.forget(key);
    }
  }
}

/**
 * Each session's main tab, and each task's of a conversation (docs/specs/agent-main-tab.md
 * behaviour 1): the tab a `vimma_open` without `tab` loads into. Held weakly, so that a closed
 * tab is never kept alive by it; the browser checks that the tab is still the session's own and
 * in the agent workspace before each load.
 */
export class MainTabs<T extends object> {
  declare main: Map<string, WeakRef<T>>;

  constructor() {
    this.main = new Map();
  }

  /** `tab` is the main tab of session or task `key`. */
  set(key: string, tab: T): void {
    this.main.set(key, new WeakRef(tab));
  }

  /** The main tab of `key`, or null. */
  get(key: string): T | null {
    return this.main.get(key)?.deref() ?? null;
  }

  /** `key` has no main tab any longer. */
  clear(key: string): void {
    this.main.delete(key);
  }

  /** Session `session` ended: its main tab, and each of its tasks', are forgotten. */
  forget(session: string): void {
    for (const key of [...this.main.keys()]) {
      if (sessionOfTabsKey(key) === session) this.main.delete(key);
    }
  }
}

/** Where an open loads (agent-main-tab behaviours 1 to 3). */
export type OpenPlace = "tab" | "main" | "idle" | "new";

/**
 * Where `vimma_open` loads: the tab it names; else, without `new_tab`, the session's main tab;
 * else the agent workspace's idle tab, which adds no tab; else a new tab.
 */
export function openPlace(a: {
  tab: boolean;
  newTab: boolean;
  main: boolean;
  idle: boolean;
}): OpenPlace {
  if (a.tab) return "tab";
  if (a.main && !a.newTab) return "main";
  return a.idle ? "idle" : "new";
}

/** The result's words for an open that loaded into the session's main tab (behaviour 5). */
export const MAIN_TAB_LOADED = "loaded into your main tab";

/**
 * The pages an idle tab may have shown (behaviour 15): Firefox's blank and new tab pages and
 * Vimma's start page, which is what a workspace's new tab shows.
 */
const IDLE_URLS: ReadonlySet<string> = new Set([
  "about:blank",
  "about:newtab",
  "about:home",
  "chrome://browser/content/vimma/start/start.html",
  "chrome://browser/content/blanktab.html",
]);

/** Whether a tab whose history holds `urls` has shown no page but a blank or start page. */
export function idleHistory(urls: readonly string[]): boolean {
  return urls.every((u) => IDLE_URLS.has(u));
}

/**
 * The idle tab an open uses (behaviour 15): of several, the selected one, else the one selected
 * last; of several selected (one in each window), the one selected last.
 */
export function pickIdleTab<T>(
  idle: readonly { tab: T; selected: boolean; lastAccessed: number }[],
): T | null {
  const selected = idle.filter((i) => i.selected);
  const from = selected.length ? selected : idle;
  let best: (typeof idle)[number] | null = null;
  for (const i of from) if (!best || i.lastAccessed > best.lastAccessed) best = i;
  return best ? best.tab : null;
}

/** The result's words for an open that used the idle tab (behaviour 15). */
export const IDLE_TAB_LOADED = "loaded into the agent workspace's open tab";

/** The refusal of `vimma_close_tab` on a tab the session did not open (behaviour 18). */
export const NOT_YOUR_TAB = "this tab is not one you opened, so the user closes it: leave it open";

/**
 * The refusal of an open past `[mcp] max_tabs` (behaviour 16): the session's open tabs and both
 * ways on, so that the agent goes on without the user.
 * @param ids  the session's open tabs
 */
export function tabCapRefusal(ids: readonly string[]): string {
  const n = ids.length;
  const list = ids.join(", ");
  return n === 1
    ? `you have 1 tab open (${list}): close it with vimma_close_tab, or load the address into it with tab`
    : `you have ${n} tabs open (${list}): close one with vimma_close_tab, or load the address into one of them with tab`;
}

/** What an open of a new tab says of the session's tabs (behaviour 16). */
export function tabsOpenNote(n: number): string {
  return n === 1
    ? "you have 1 tab open"
    : `you have ${n} tabs open: close those you no longer need`;
}

/**
 * What Vimma closes when a session or a task ends (behaviour 17), window by window: each
 * window's tabs of the agent workspace, in strip order. The session's tabs close, but a tab
 * handed to the user and not yet visited and a tab selected in a window that shows the agent
 * workspace, which are kept; a window whose agent workspace would be left with no tab has its
 * last one blanked (reopened with the start page) instead, so the next task finds an idle tab.
 */
export function planTabsEnd<T>(
  windows: readonly (readonly { tab: T; mine: boolean; handed: boolean; selected: boolean }[])[],
): { close: T[]; keep: T[]; blank: T[] } {
  const out: { close: T[]; keep: T[]; blank: T[] } = { close: [], keep: [], blank: [] };
  for (const tabs of windows) {
    const mine = tabs.filter((t) => t.mine);
    const keep = mine.filter((t) => t.handed || t.selected).map((t) => t.tab);
    const close = mine.filter((t) => !t.handed && !t.selected).map((t) => t.tab);
    const last = close.length && keep.length + tabs.length - mine.length === 0 ? close.pop() : null;
    out.close.push(...close);
    out.keep.push(...keep);
    if (last !== null && last !== undefined) out.blank.push(last);
  }
  return out;
}

/** The notice of a session's end (behaviour 17), or null when it closed and kept nothing. */
export function tabsEndNotice(who: string, closed: number, kept: number): string | null {
  const tabs = (n: number) => `${n} tab${n === 1 ? "" : "s"}`;
  if (closed && kept) return `closed ${tabs(closed)} of ${who} · kept ${kept} it left for you`;
  if (closed) return `closed ${tabs(closed)} of ${who}`;
  if (kept) return `kept ${tabs(kept)} of ${who} it left for you`;
  return null;
}
