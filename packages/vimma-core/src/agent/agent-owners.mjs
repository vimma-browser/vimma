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
