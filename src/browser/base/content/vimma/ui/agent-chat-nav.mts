/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The chat window's find, input history, `Y` and links (docs/specs/agent-chat-v2.md Behaviours
// 30-33, V18-V19), run against the open conversation; the rules are core's
// (agent-chat-nav.ts, agent-chat-links.ts). A reply's link is model output: `gx` shows its
// whole URL on the prompt line and opens it, after a y, only through the host's openLink, which
// opens an http or https address as the conversation's tab in the agent workspace
// (docs/security/12-agents-mcp-built-in-agent.md M42). The hints are labels of Vimma's, set as
// text beside each link the window drew; nothing of the reply becomes markup or a link.

import {
  entryTargets,
  guideTarget,
  linkHintKey,
  linkHints,
  linkQuestion,
  linkTarget,
} from "../core/agent-chat-links.mjs";
import { findEntry, finalReply, historyStep, sentMessages } from "../core/agent-chat-nav.mjs";

import type { AgentChatWindow } from "./agent-chat.mjs";
import type { Entry } from "../core/agent-chat.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";

/** The window's hint line while a find or the link hints are active. */
const FIND_HINT = "n next match · N previous · Esc ends the find";
const LINK_HINT = "type a link's label · Esc";

const entriesOf = (chat: AgentChatWindow) =>
  chat.conversation === null ? [] : chat.services.chat.transcript(chat.conversation).entries;

/**
 * The hint line for the window's mode, or null for its usual one.
 */
export const modeHint = (chat: AgentChatWindow) =>
  chat.linkHints ? LINK_HINT : chat.find ? FIND_HINT : null;

/**
 * Ends a find, the input's history and the link hints: the conversation changed, or the window
 * closed.
 */
export function resetNav(chat: AgentChatWindow) {
  chat.find = "";
  chat.history = null;
  if (chat.linkHints) chat.drawn = -1;
  chat.linkHints = null;
}

function select(chat: AgentChatWindow, i: number) {
  chat.entry = i;
  chat.render();
  chat.log?.querySelectorAll(".vimma-agent-chat-entry")[i]?.scrollIntoView({ block: "nearest" });
}

/**
 * Moves to the next or previous match of the active find, and says where it is.
 * @param at  the entry selected
 */
function findStep(chat: AgentChatWindow, at: number, dir: "next" | "previous") {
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
 * @param what  chatKey's
 * @param at  the entry selected
 */
export function navAction(chat: AgentChatWindow, what: string, at: number) {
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
 */
function followLink(chat: AgentChatWindow, at: number) {
  const entry = entriesOf(chat)[at];
  const targets = entry ? entryTargets(entry) : [];
  const urls = targets.map((t) => t.url);
  if (!targets.length) {
    chat.host.say("agent: that entry has no link");
    return;
  }
  if (targets.length === 1 || (new Set(urls).size === 1 && !targets.some((t) => t.own))) {
    follow(chat, targets[0] as { url: string; own: boolean });
    return;
  }
  chat.linkHints = {
    entry: at,
    ref: entry as Entry,
    text: entry?.text ?? "",
    labels: linkHints(targets.length),
    urls,
    own: targets.map((t) => t.own),
    typed: "",
  };
  chat.drawn = -1;
  chat.render();
}

/**
 * Whether the hints still stand over the entry they were made for: a transcript cleared or
 * changed under them (ctrl+b chords reach the keymap while they show) ends them.
 */
function hintsCurrent(chat: AgentChatWindow) {
  const hints = chat.linkHints;
  if (!hints) return false;
  const entry = entriesOf(chat)[hints.entry];
  return entry === hints.ref && entry.text === hints.text;
}

/**
 * A key while the link hints show. Every key is theirs: one that picks no label ends them.
 * @param key  core formatKey
 */
export function linkHintsKey(chat: AgentChatWindow, key: string) {
  const hints = chat.linkHints;
  if (!hints) return;
  const r = hintsCurrent(chat)
    ? linkHintKey(hints.labels, hints.typed, key)
    : ({ kind: "end" } as { kind: "end" });
  if (r.kind === "more") {
    hints.typed = r.typed;
    return;
  }
  chat.linkHints = null;
  chat.drawn = -1;
  chat.render();
  if (r.kind === "pick") {
    follow(chat, { url: hints.urls[r.index] as string, own: hints.own[r.index] === true });
  }
}

/**
 * A picked link: a section of the source line opens at once (docs/specs/agent-help.md behaviour
 * 24, decision 12, security.md M140), since Vimma built its address from the guide's index; any
 * link of the reply is the model's and is asked about in full.
 */
function follow(chat: AgentChatWindow, target: { url: string; own: boolean }) {
  const guide = target.own ? guideTarget(target.url) : null;
  if (guide) chat.host.openGuide(guide);
  else if (target.own) chat.host.say("agent: that section has no address in the guide", true);
  else askToOpen(chat, target.url);
}

/**
 * The URL in full on the prompt line, then, after y, the host opens it in the agent workspace.
 * @param url  as the reply wrote it
 */
function askToOpen(chat: AgentChatWindow, url: string) {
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
 * @param i  the entry's index
 */
export function hintEntry(chat: AgentChatWindow, i: number, node: HTMLElement) {
  const hints = chat.linkHints;
  if (!hints || hints.entry !== i || !hintsCurrent(chat)) return node;
  const doc = node.ownerDocument;
  node.querySelectorAll(".vimma-agent-chat-md-link").forEach((link, n) => {
    const label = hints.labels[n];
    if (!label) return;
    const hint = doc.createElementNS(HTML_NS, "span") as HTMLElement;
    hint.className = "vimma-agent-chat-hint";
    hint.textContent = label;
    link.prepend(hint);
  });
  return node;
}

/**
 * ctrl+p and ctrl+n in the input (Behaviour 31): the messages sent in this conversation, and past
 * the newest the text that was being typed.
 */
export function historyKey(chat: AgentChatWindow, dir: "previous" | "next") {
  const input = chat.input;
  if (!input) return;
  const r = historyStep(sentMessages(entriesOf(chat)), chat.history, dir, input.value);
  if (!r) return;
  chat.history = r.state;
  input.value = r.value;
  input.setSelectionRange(r.value.length, r.value.length);
}
