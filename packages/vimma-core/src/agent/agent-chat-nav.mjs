/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Moving around the chat window's transcript and taking text out of it, pure
// (docs/specs/agent-chat-v2.md Behaviours 30-32, V18): find (`/`, `n`, `N`), the input's
// history (`ctrl+p`, `ctrl+n`) and the final reply of a task (`Y`). The window's keys are in
// agent-chat.mjs's chatKey; ui/agent-chat-nav.mjs runs these against the open conversation.

import { entryView } from "./agent-chat.mjs";
import { inlineText, parseMarkdown } from "./agent-markdown.mjs";

/**
 * @typedef {import("./agent-chat.mjs").Entry} Entry
 * @typedef {import("./agent-markdown.mjs").Block} Block
 * @typedef {{ at: number, draft: string }} HistoryState  `at`: the sent message the input
 *   shows; `draft`: what was typed before the first ctrl+p, given back past the newest
 */

/**
 * The marks Transcript.user adds to a message (agent-chat.mjs). A message the user sent is
 * recalled as they wrote it, so the mark goes; one written with a mark's words at its end loses
 * them, which only shortens what is recalled.
 */
const SENT_MARK = / \((?:added during the task|sent after the running task)\)$/;

/** @param {Block[]} blocks @returns {string[]} */
function blockTexts(blocks) {
  return blocks.flatMap((b) => {
    switch (b.type) {
      case "p":
      case "heading":
        return [inlineText(b.children)];
      case "code":
        return [b.text];
      case "hr":
        return [];
      case "quote":
        return blockTexts(b.children);
      case "list":
        return b.items.map((item) => `${item.marker} ${inlineText(item.children)}`);
      default:
        return [b.head, ...b.rows].map((row) => row.map(inlineText).join(" "));
    }
  });
}

/**
 * The text a find looks in: what the entry shows, a reply as its Markdown draws it (so `**` and
 * table pipes are not in the way of a word), every other entry as its lines.
 * @param {Entry} entry
 */
export function entrySearchText(entry) {
  if (entry.kind === "agent") return blockTexts(parseMarkdown(entry.text)).join("\n");
  return entryView(entry).lines.join("\n");
}

/**
 * The next or previous entry holding `query`, ignoring case, from the one selected (`from`, -1
 * for none: next starts at the top, previous at the bottom), wrapping past either end. The
 * selected entry itself comes last, so the only match is found again as a wrap.
 * @param {readonly Entry[]} entries @param {number} from @param {string} query
 * @param {"next" | "previous"} dir
 * @returns {{ index: number, wrapped: boolean, nth: number, count: number } | null}
 */
export function findEntry(entries, from, query, dir) {
  const needle = query.toLowerCase();
  if (!needle) return null;
  const matches = entries.flatMap((e, i) =>
    entrySearchText(e).toLowerCase().includes(needle) ? [i] : [],
  );
  if (!matches.length) return null;
  const forward = dir === "next";
  const ahead = forward
    ? matches.find((i) => i > from)
    : [...matches].reverse().find((i) => i < (from < 0 ? entries.length : from));
  const index = ahead ?? /** @type {number} */ (forward ? matches[0] : matches[matches.length - 1]);
  return {
    index,
    wrapped: ahead === undefined,
    nth: matches.indexOf(index) + 1,
    count: matches.length,
  };
}

/**
 * The messages the user sent in a conversation, oldest first, as they wrote them.
 * @param {readonly Entry[]} entries
 */
export function sentMessages(entries) {
  return entries.filter((e) => e.kind === "user").map((e) => e.text.replace(SENT_MARK, ""));
}

/**
 * One step of the input's history: `previous` (ctrl+p) shows the message sent before the one
 * shown, `next` (ctrl+n) the one after it, and past the newest the text that was being typed.
 * Null: there is nothing further that way, and the input stays as it is.
 * @param {readonly string[]} sent  sentMessages
 * @param {HistoryState | null} state  null: the input holds the user's own text
 * @param {"previous" | "next"} dir @param {string} value  the input's text now
 * @returns {{ state: HistoryState | null, value: string } | null}
 */
export function historyStep(sent, state, dir, value) {
  if (dir === "previous") {
    const at = (state?.at ?? sent.length) - 1;
    if (at < 0) return null;
    return {
      state: { at, draft: state ? state.draft : value },
      value: /** @type {string} */ (sent[at]),
    };
  }
  if (!state) return null;
  const at = state.at + 1;
  if (at >= sent.length) return { state: null, value: state.draft };
  return { state: { at, draft: state.draft }, value: /** @type {string} */ (sent[at]) };
}

/** A message that starts a task: any but one added while a task ran. @param {Entry} e */
const startsTask = (e) => e.kind === "user" && !e.text.endsWith(" (added during the task)");

/** A message an agent CLI holds until the task running ends (Transcript.user's `after`). */
const queued = (/** @type {Entry} */ e) => e.text.endsWith(" (sent after the running task)");

/**
 * The final reply of the task entry `at` belongs to. Each entry belongs to the oldest task still
 * open: a task opens at the message that starts it and closes at its end line, or, in a stored
 * conversation, which keeps no end lines, at the next message that starts a task. A message sent
 * after a running task (an agent CLI's) waits without closing it, so that task's last reply and
 * end line, which come after the message, stay its own. An entry after every task closed belongs
 * to the last one, so a reply that comes after its end line is its final reply. `ended`: the task
 * closed, so the reply is its last; a running task's is the latest so far. Null: the entry belongs
 * to no task, or its task has no reply.
 * @param {readonly Entry[]} entries @param {number} at
 * @returns {{ text: string, ended: boolean } | null}
 */
export function finalReply(entries, at) {
  /** @type {{ reply: string | null, ended: boolean }[]} */
  const tasks = [];
  /** @type {number[]} the open tasks, oldest first */
  let open = [];
  let mine = -1;
  entries.forEach((e, i) => {
    if (startsTask(e)) {
      if (!queued(e)) {
        for (const t of open) /** @type {{ ended: boolean }} */ (tasks[t]).ended = true;
        open = [];
      }
      tasks.push({ reply: null, ended: false });
      open.push(tasks.length - 1);
      if (i === at) mine = tasks.length - 1;
      return;
    }
    const owner = open[0] ?? tasks.length - 1;
    if (i === at) mine = owner;
    if (owner < 0) return;
    const task = /** @type {{ reply: string | null, ended: boolean }} */ (tasks[owner]);
    if (e.kind === "agent") task.reply = e.text;
    if (e.kind === "end" && open.length) {
      task.ended = true;
      open.shift();
    }
  });
  const task = tasks[mine];
  return !task || task.reply === null ? null : { text: task.reply, ended: task.ended };
}
