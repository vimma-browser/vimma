/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The user's export of a conversation or a reply, pure (docs/specs/agent-export.md, behaviours
// 1 to 5): the stored entries grouped into tasks, the Markdown a file holds, its name, and which
// task a transcript entry belongs to. It reads what the store holds (agent-store.ts), so an
// export after a restart equals one before it, and step lines, which are not stored, are left
// out (decision 4). The browser's agent/AgentExport.sys.mts writes the file.

import { chatText } from "./agent-chat.ts";
import type { StoredEntry } from "./agent-store.ts";

/** `summary`: the task's summary and its record lines, one a line. */
export type ExportTask = { users: string[]; reply: string | null; summary: string[] };
/** `model`: the model's label; `first` and `last`: the first and the last message's times. */
export type ExportSource = {
  title: string;
  model: string;
  first: number;
  last: number;
  entries: StoredEntry[];
  running: boolean;
};

/** Characters of the title a file name keeps (behaviour 3). */
const NAME_CHARS = 60;
/**
 * UTF-8 bytes of the title a file name keeps: with `-reply`, the date, ` (9999)` and `.md` it
 * stays under the 255 bytes Linux allows a name, whatever letters the title has.
 */
const NAME_BYTES = 200;
/** Names tried, the first included, before an export gives up. */
const MAX_TRIES = 10_000;

/**
 * Vimma's task summary (agent-store.ts taskSummary) as the transcript of a reopened
 * conversation shows it: a notice that ends a task, as an `end` line ends a live one.
 */
const SUMMARY =
  /^task (?:done|stopped|stopped at its budget|stopped at a checkpoint|failed) · \d+ steps? · /;

const pad = (n: number) => String(n).padStart(2, "0");

/** A day in local time, as a file name and the heading write it. */
function day(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Text on one line, as a heading holds it. */
const oneLine = (text: string) => chatText(text).replace(/\s+/g, " ").trim();

/** A block of text as the file holds it: no control or bidi character, no trailing blank lines. */
const block = (text: string) => chatText(text).replace(/\n+$/, "");

/**
 * A line of the user's or the model's text that would read as one of the file's own: a heading
 * `## You` or `## Agent` at any level, or a list item that starts as Vimma's summary does.
 */
const OWN_LINE =
  /^ {0,3}(?:#{1,6}[ \t]*(?:you|agent)[ \t#]*|[-*+][ \t]+task (?:done|stopped|failed)\b.*)$/gim;

/**
 * A message or a reply in a conversation's file: as written, except that a line that would read
 * as a heading of the file or a summary gets a `\` before it, so that a reply a page steered
 * cannot pass its words off as the user's or Vimma's, as the window's indent keeps it from doing
 * there (security.md M78).
 */
const quoted = (text: string) => block(text).replace(OWN_LINE, (line) => `\\${line.trimStart()}`);

/**
 * The file's name (behaviour 3): the title in lower case with each run of characters other
 * than letters and digits made one `-`, cut at 60 characters and at NAME_BYTES UTF-8 bytes, then
 * `-reply` for a reply, the date and `.md`. An untitled conversation, or one whose title has no letter or digit, is
 * `conversation`. No name holds a path separator or starts with a dot. `now`: ms since the epoch.
 */
export function exportName(
  title: string,
  now: number,
  { reply = false }: { reply?: boolean } = {},
) {
  const chars = [
    ...String(title ?? "")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-"),
  ].slice(0, NAME_CHARS);
  // Stop at the first character over the byte limit rather than skip it: keeping narrower ones
  // after a skipped one would drop a letter from the middle and could join two `-` into a run.
  const encoder = new TextEncoder();
  let words = "";
  for (const ch of chars) {
    if (encoder.encode(words + ch).length > NAME_BYTES) break;
    words += ch;
  }
  // Stryker disable next-line Regex: each run of other characters became one -, so none is longer
  words = words.replace(/^-+|-+$/g, "");
  return `${words || "conversation"}${reply ? "-reply" : ""}-${day(now)}.md`;
}

/**
 * The names to try in turn: `name`, then ` (1)`, ` (2)` and so on before its extension, so that
 * a file in use is never replaced (behaviour 3). `name` ends in an extension, as exportName's do;
 * one without, or whose only dot starts it, gets the count at its end.
 */
export function* uniqueNames(name: string) {
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  yield name;
  for (let i = 1; i < MAX_TRIES; i++) yield `${base} (${i})${ext}`;
}

/**
 * The stored entries as tasks (behaviours 4 and 5): a task ends at its summary, and a message
 * sent while it ran is one of its messages. The task running now is left out; the last task of
 * a conversation that stopped before its summary (a crash) is kept, without one.
 */
export function exportTasks(
  entries: StoredEntry[],
  { running }: { running: boolean },
): ExportTask[] {
  const tasks: ExportTask[] = [];
  let task: ExportTask | null = null;
  for (const e of entries) {
    // A task's record lines follow its summary (agent-chat-v2 Behaviour 22), so they join the
    // task that summary ended.
    const ended = tasks.at(-1);
    if (e.kind === "record" && !task && ended) {
      ended.summary.push(chatText(e.text));
      continue;
    }
    // A record cut to its newest entries may start in the middle of a task.
    task ??= { users: [], reply: null, summary: [] };
    if (e.kind === "user") task.users.push(e.text);
    else if (e.kind === "agent") task.reply = e.text;
    else if (e.kind === "record") task.summary.push(chatText(e.text));
    else {
      task.summary = [...chatText(e.text).split("\n"), ...task.summary];
      tasks.push(task);
      task = null;
    }
  }
  if (task && !running) tasks.push(task);
  return tasks;
}

type ExportConversation = {
  title: string;
  model: string;
  first: number;
  last: number;
  tasks: ExportTask[];
};

/**
 * A conversation's file (behaviour 4): a heading with the title, a line with the model and the
 * dates of the first and the last message, then each task's messages under `## You`, its final
 * reply under `## Agent` as the model wrote it, and its summary and record lines as a list.
 * Control and bidi characters are removed, as the window removes them (security.md M4).
 */
export function conversationMarkdown({ title, model, first, last, tasks }: ExportConversation) {
  const dates = day(first) === day(last) ? day(first) : `${day(first)} to ${day(last)}`;
  const lines = [`# ${oneLine(title) || "conversation"}`, "", `${oneLine(model)} · ${dates}`, ""];
  for (const t of tasks) {
    for (const u of t.users) lines.push("## You", "", quoted(u), "");
    if (t.reply !== null) lines.push("## Agent", "", quoted(t.reply), "");
    if (t.summary.length) lines.push(...t.summary.map((s) => `- ${oneLine(s)}`), "");
  }
  return lines.join("\n");
}

/**
 * The task transcript entry `index` belongs to: the number of tasks that ended before it, at a
 * live task's `end` line or at a reopened task's summary notice. Matches exportTasks' order,
 * since both count the tasks that ended. `entries`: the transcript's.
 */
export function taskOfEntry(entries: readonly { kind: string; text: string }[], index: number) {
  let task = 0;
  for (const e of entries.slice(0, Math.max(0, index))) {
    if (e.kind === "end" || (e.kind === "notice" && SUMMARY.test(e.text))) task++;
  }
  return task;
}

/**
 * What an export writes, or why it writes nothing (behaviours 1, 4 and 5). Without `task` the
 * conversation (`E`); with it that task's final reply alone (`e`).
 */
export function exportPlan(
  c: ExportSource,
  { now, task }: { now: number; task?: number },
): { name: string; text: string } | { refused: string } {
  if (!c.entries.length) return { refused: "nothing to export" };
  const tasks = exportTasks(c.entries, { running: c.running });
  if (task !== undefined) {
    const reply = tasks[task]?.reply;
    if (reply === undefined || reply === null) return { refused: "this task has no reply" };
    return { name: exportName(c.title, now, { reply: true }), text: `${block(reply)}\n` };
  }
  if (!tasks.length) return { refused: "nothing to export" };
  return {
    name: exportName(c.title, now),
    text: conversationMarkdown({ ...c, tasks }),
  };
}

/**
 * The notice of a saved export (behaviour 2); `dir` as the user reads it, `~` for the home
 * folder.
 */
export function savedNotice(name: string, dir: string) {
  return `saved "${oneLine(name)}" to ${oneLine(dir)}`;
}
