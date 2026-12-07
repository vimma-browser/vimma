/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which conversation owns which agent-workspace tab (docs/specs/builtin-agent.md B17,
// Behaviour 30), so one conversation's model cannot read or act in another's pages. A tab
// belongs to the conversation that opened it, was given it, or owns its opener; a tab moved
// there by the user belongs to none until given. MCP connections (conversation null) see only
// the tabs no conversation owns. Kept in memory: after a restart no tab is owned, and a tab that
// carries its conversation's id in the session is offered back (agent-chat-v2 Behaviour 20).

/** @typedef {string | number} TabId */
/** @typedef {string | number} ConvId  a conversation's gate connection (`builtin:<n>`) */

export class TabOwners {
  constructor() {
    /** @type {Map<number, ConvId>} */
    this.owners = new Map();
  }

  /** @param {TabId} tab @param {ConvId} conv */
  opened(tab, conv) {
    this.owners.set(Number(tab), conv);
  }

  /** A tab a page opened (a `target=_blank` link, `window.open`). @param {TabId} tab @param {TabId} opener */
  openedBy(tab, opener) {
    const conv = this.owners.get(Number(opener));
    if (conv === undefined) this.owners.delete(Number(tab));
    else this.owners.set(Number(tab), conv);
  }

  /** @param {TabId} tab @param {ConvId} conv */
  given(tab, conv) {
    this.owners.set(Number(tab), conv);
  }

  /** Moved to the agent workspace without being given (the picker's `m`). @param {TabId} tab */
  moved(tab) {
    this.owners.delete(Number(tab));
  }

  /** @param {TabId} tab */
  closed(tab) {
    this.owners.delete(Number(tab));
  }

  /** @param {TabId} tab @returns {ConvId | null} */
  owner(tab) {
    return this.owners.get(Number(tab)) ?? null;
  }

  /** @param {ConvId} conv @returns {number[]} */
  tabsOf(conv) {
    return [...this.owners].filter(([, c]) => c === conv).map(([t]) => t);
  }

  /**
   * Whether `conv` (null for an MCP connection) may see and act on `tab`.
   * @param {TabId} tab @param {ConvId | null} conv
   */
  visible(tab, conv) {
    return this.owner(tab) === conv;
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
 * @param {number} n  how many tabs, at least one
 */
export const restoredTabsQuestion = (n) =>
  n === 1
    ? "Give the agent tab this conversation had? y/N"
    : `Give the ${n} agent tabs this conversation had? y/N`;

/**
 * What a tab is called in the transcript (`you gave tab "…"`): its label, on one line, cut at
 * 60 characters.
 * @param {string | null | undefined} label
 */
export const transcriptTabTitle = (label) =>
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
 * @param {string} uid  its stored id
 * @returns {string}
 */
export function conversationContainerName(uid) {
  if (!UID.test(uid)) throw new Error("a conversation's container is named by its stored id");
  return `${CONTAINER_PREFIX}${uid}`;
}

/**
 * The stored id of the conversation whose container has name `name`, or null for any other
 * container.
 * @param {string | null | undefined} name
 * @returns {string | null}
 */
export function conversationOfContainer(name) {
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
 * @param {{ container: number, owner: ConvId | null }} tab
 * @param {{ conn: ConvId | null, container: number | null }} viewer
 */
export function agentTabVisible(tab, viewer) {
  if (viewer.container === null || viewer.container <= 0) return false;
  return tab.container === viewer.container && tab.owner === viewer.conn;
}

/**
 * The startup cleanup (agent-chat-v2 V26): the conversations' containers whose conversation is
 * no longer stored, as after a crash between deleting the file and deleting the container, or a
 * `keep_days` run while Vimma was closed. A container a workspace owns, one whose name is not
 * Vimma's, and one of a conversation in `keep` (in memory, not saved yet) are left alone.
 * @param {readonly import("../workspaces/workspacedefs.mjs").Identity[]} identities
 *   ContextualIdentityService.getPublicIdentities()
 * @param {{ stored: Iterable<string>, workspaceContainers: readonly (number | null)[],
 *   keep: Iterable<string> }} o  the stored ids, every workspace's container, and the ids to keep
 * @returns {number[]}  the containers to delete
 */
export function planConversationCleanup(identities, { stored, workspaceContainers, keep }) {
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
