/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How a task of the agent chat goes on after it ends (docs/specs/agent-chat-v2.md Behaviours
// 12-14, V6, V7): the hint under the end line, whether a `continue` renews the budget, and the
// task text `r` puts back in the input. Kept apart from agent-chat.mjs, which draws the lines.

import type { StoredEntry } from "./agent-store.mjs";

/**
 * `exceeded`: the limit a budget's end met; `status`: the provider's HTTP status when it refused
 * the request; `waited`: a rate limit or network error that outlasted the waits; `login`: an agent
 * CLI's own login command, when its output said it is not logged in.
 */
export type Ended = {
  outcome: string;
  exceeded?: unknown;
  error?: string;
  status?: number;
  waited?: boolean;
  login?: string;
};

export const CONTINUE_HINT = 'send "continue" to go on from here';
export const RECALL_HINT = "r brings the task back to the input";

/**
 * The muted line under a task's end line (Behaviour 12), or null: a task that is done needs
 * none, and an error Vimma has no next step for gets none rather than a guess.
 */
export function endHint(result: Ended): string | null {
  // A budget's end without its limit is drawn as a failure (agent-chat.mjs), with no hint.
  if (result.outcome === "budget") return result.exceeded ? CONTINUE_HINT : null;
  if (result.outcome === "stopped") return RECALL_HINT;
  if (result.outcome !== "error") return null;
  if (result.login) return result.login;
  if (result.status === 401 || result.status === 403) return "Esc m to change the model or its key";
  // Anthropic, OpenAI and the local servers answer an unknown model with 404.
  if (result.status === 404) return "Esc m to change the model";
  return result.waited ? RECALL_HINT : null;
}

/**
 * Whether `text` continues the last task with its budget renewed (Behaviour 13, V7): exactly
 * `continue`, right after a task of a model provider stopped at its budget. An agent CLI's run
 * is a new process with counts of its own, so for one it is an ordinary message.
 * @param last  the conversation's last task
 * @param kind  the provider's kind
 */
export const isContinue = (text: string, last: { outcome: string } | null, kind: string) =>
  last?.outcome === "budget" && kind !== "cli" && text.trim().toLowerCase() === "continue";

/**
 * The text of the conversation's last task (Behaviour 14): the first message after the summary
 * before it, since a message added while the task ran is stored after it. Null with none.
 */
export function lastTaskText(stored: readonly StoredEntry[]): string | null {
  let end = stored.length;
  // A task's record lines follow its summary (agent-chat-v2 Behaviour 22).
  while (stored[end - 1]?.kind === "record") end--;
  if (stored[end - 1]?.kind === "summary") end--;
  let start = end;
  // Stryker disable next-line OptionalChaining: start > 0 keeps start - 1 inside the array
  while (start > 0 && stored[start - 1]?.kind !== "summary") start--;
  return stored.slice(start, end).find((e) => e.kind === "user")?.text ?? null;
}
