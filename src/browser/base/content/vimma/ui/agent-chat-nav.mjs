/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The chat window's find, input history, `Y` and links (docs/specs/agent-chat-v2.md Behaviours
// 30-33, V18-V19), run against the open conversation; the rules are core's
// (agent-chat-nav.mjs, agent-chat-links.mjs). A reply's link is model output: `gx` shows its
// whole URL on the prompt line and opens it, after a y, only through the host's openLink, which
// opens an http or https address as the conversation's tab in the agent workspace
// (docs/security/12-agents-mcp-built-in-agent.md M42). The hints are labels of Vimma's, set as
// text beside each link the window drew; nothing of the reply becomes markup or a link.

import {
  entryLinks,
  linkHintKey,
  linkHints,
  linkQuestion,
  linkTarget,
} from "../core/agent-chat-links.mjs";
import { findEntry, finalReply, historyStep, sentMessages } from "../core/agent-chat-nav.mjs";

/**
 * @typedef {import("./agent-chat.mjs").AgentChatWindow} AgentChatWindow
 * @typedef {import("../core/agent-chat.mjs").Entry} Entry
 */

const HTML_NS = "http://www.w3.org/1999/xhtml";

/** The window's hint line while a find or the link hints are active. */
const FIND_HINT = "n next match · N previous · Esc ends the find";
const LINK_HINT = "type a link's label · Esc";

/** @param {AgentChatWindow} chat */
const entriesOf = (chat) =>
  chat.conversation === null ? [] : chat.services.chat.transcript(chat.conversation).entries;

/**
 * The hint line for the window's mode, or null for its usual one.
 * @param {AgentChatWindow} chat
 */
export const modeHint = (chat) => (chat.linkHints ? LINK_HINT : chat.find ? FIND_HINT : null);

/**
 * Ends a find, the input's history and the link hints: the conversation changed, or the window
 * closed.
 * @param {AgentChatWindow} chat
 */
export function resetNav(chat) {
  chat.find = "";
  chat.history = null;
  if (chat.linkHints) chat.drawn = -1;
  chat.linkHints = null;
}

/** @param {AgentChatWindow} chat @param {number} i */
function select(chat, i) {
  chat.entry = i;
  chat.render();
  chat.log?.querySelectorAll(".vimma-agent-chat-entry")[i]?.scrollIntoView({ block: "nearest" });
}

/**
 * Moves to the next or previous match of the active find, and says where it is.
 * @param {AgentChatWindow} chat @param {number} at  the entry selected
 * @param {"next" | "previous"} dir
 */
function findStep(chat, at, dir) {
  const r = findEntry(entriesOf(chat), at, chat.find, dir);
  if (!r) {
    chat.host.say(`agent: "${chat.find}" is not in the transcript`);
    chat.find = "";
    chat.render();
    return;
  }
  select(chat, r.index);
  const wrapped = r.wrapped ? (dir === "next" ? " · from the top" : " · from the bottom") : "";
  chat.host.say(`agent: "${chat.find}" ${r.nth} of ${r.count}${wrapped}`);
}

/**
 * A key of the window's normal mode that belongs here; false for any other.
 * @param {AgentChatWindow} chat @param {string} what  chatKey's
 * @param {number} at  the entry selected
 */
export function navAction(chat, what, at) {
  switch (what) {
    case "find":
      chat.host.prompt({
        label: "/",
        value: "",
        placeholder: "text to find in the transcript",
        submit: (text) => {
          if (!text) return;
          chat.find = text;
          // From the entry selected when / was pressed: the next one holding the text.
          findStep(chat, at, "next");
        },
      });
      return true;
    case "find-next":
      findStep(chat, at, "next");
      return true;
    case "find-previous":
      findStep(chat, at, "previous");
      return true;
    case "find-end":
      chat.find = "";
      chat.render();
      return true;
    case "yank-reply": {
      const reply = finalReply(entriesOf(chat), at);
      if (!reply) {
        chat.host.say("agent: that task has no reply to copy");
        return true;
      }
      chat.host.copy(reply.text);
      chat.host.say(
        reply.ended ? "agent: copied the task's final reply" : "agent: copied the reply so far",
      );
      return true;
    }
    case "link":
      followLink(chat, at);
      return true;
    default:
      return false;
  }
}

/**
 * `gx` (Behaviour 33): the selected entry's one link is asked about; several get hints first.
 * @param {AgentChatWindow} chat @param {number} at
 */
function followLink(chat, at) {
  const entry = entriesOf(chat)[at];
  const urls = entry ? entryLinks(entry) : [];
  if (!urls.length) {
    chat.host.say("agent: that entry has no link");
    return;
  }
  if (new Set(urls).size === 1) {
    askToOpen(chat, /** @type {string} */ (urls[0]));
    return;
  }
  chat.linkHints = {
    entry: at,
    ref: /** @type {Entry} */ (entry),
    text: entry?.text ?? "",
    labels: linkHints(urls.length),
    urls,
    typed: "",
  };
  chat.drawn = -1;
  chat.render();
}

/**
 * Whether the hints still stand over the entry they were made for: a transcript cleared or
 * changed under them (ctrl+b chords reach the keymap while they show) ends them.
 * @param {AgentChatWindow} chat
 */
function hintsCurrent(chat) {
  const hints = chat.linkHints;
  if (!hints) return false;
  const entry = entriesOf(chat)[hints.entry];
  return entry === hints.ref && entry.text === hints.text;
}

/**
 * A key while the link hints show. Every key is theirs: one that picks no label ends them.
 * @param {AgentChatWindow} chat @param {string} key  core formatKey
 */
export function linkHintsKey(chat, key) {
  const hints = chat.linkHints;
  if (!hints) return;
  const r = hintsCurrent(chat)
    ? linkHintKey(hints.labels, hints.typed, key)
    : /** @type {{ kind: "end" }} */ ({ kind: "end" });
  if (r.kind === "more") {
    hints.typed = r.typed;
    return;
  }
  chat.linkHints = null;
  chat.drawn = -1;
  chat.render();
  if (r.kind === "pick") askToOpen(chat, /** @type {string} */ (hints.urls[r.index]));
}

/**
 * The URL in full on the prompt line, then, after y, the host opens it in the agent workspace.
 * @param {AgentChatWindow} chat @param {string} url  as the reply wrote it
 */
function askToOpen(chat, url) {
  const target = linkTarget(url);
  if ("refused" in target) {
    chat.host.say(`agent: ${target.refused}`, true);
    return;
  }
  const id = chat.conversation;
  if (id === null) return;
  chat.host.ask(linkQuestion(target.href), () => chat.host.openLink(id, target.href));
}

/**
 * The hinted entry's links get their labels, in drawing order (core entryLinks' order).
 * @param {AgentChatWindow} chat @param {number} i  the entry's index @param {HTMLElement} node
 */
export function hintEntry(chat, i, node) {
  const hints = chat.linkHints;
  if (!hints || hints.entry !== i || !hintsCurrent(chat)) return node;
  const doc = node.ownerDocument;
  node.querySelectorAll(".vimma-agent-chat-md-link").forEach((link, n) => {
    const label = hints.labels[n];
    if (!label) return;
    const hint = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, "span"));
    hint.className = "vimma-agent-chat-hint";
    hint.textContent = label;
    link.prepend(hint);
  });
  return node;
}

/**
 * ctrl+p and ctrl+n in the input (Behaviour 31): the messages sent in this conversation, and past
 * the newest the text that was being typed.
 * @param {AgentChatWindow} chat @param {"previous" | "next"} dir
 */
export function historyKey(chat, dir) {
  const input = chat.input;
  if (!input) return;
  const r = historyStep(sentMessages(entriesOf(chat)), chat.history, dir, input.value);
  if (!r) return;
  chat.history = r.state;
  input.value = r.value;
  input.setSelectionRange(r.value.length, r.value.length);
}
