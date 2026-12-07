/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What a conversation says outside its chat window when its task ends or asks a checkpoint
// (docs/specs/agent-chat-v2.md Behaviours 6-7, V5): the browser window's notice names the
// conversation and, for a checkpoint, the site; the desktop notification names neither, nor any
// address, because it shows outside Vimma (a lock screen, a shared screen).

import { builtinLabel } from "./agent.ts";
import { askedText, checkpointAction } from "./agent-prompt.mjs";
import type { What } from "./agent-prompt.mjs";

export type ChatNotices = { notice: string; alert: string };
/** What builtinLabel reads. */
export type LabelProvider = { kind?: string; cli?: string };

/** The desktop notification's "who" for every conversation: one name, no title. */
const ALERT_WHO = "Vimma's agent:";

const who = (title: string, provider?: LabelProvider) =>
  builtinLabel(title || "New conversation", provider);

/**
 * A conversation's task ended. `end`: the transcript's end line, whose words the notice repeats
 * for any end but `done`; a done task's notice gives its steps instead of a CLI's cost, which
 * stays on the end line.
 * @param outcome  the task's: done, stopped, budget or error
 * @param provider  the conversation's, so an agent CLI's is named after it
 */
export function chatEndNotices(
  title: string,
  outcome: string,
  end: string,
  steps: number,
  provider?: LabelProvider,
): ChatNotices {
  const done = outcome === "done";
  const what = done ? `done · ${steps} ${steps === 1 ? "step" : "steps"}` : end;
  const ended = done ? "done" : outcome === "error" ? "failed" : "stopped";
  return { notice: `${who(title, provider)}: ${what}`, alert: `${ALERT_WHO} task ${ended}` };
}

/**
 * A conversation's task asks a checkpoint `q` (core isCheckpoint).
 * @param provider  the conversation's
 */
export function chatAskNotices(
  title: string,
  q: { tool: string; what: What },
  provider?: LabelProvider,
): ChatNotices {
  return {
    notice: `${who(title, provider)} asks to ${checkpointAction(q)}`,
    alert: `${ALERT_WHO} ${askedText(q)}`,
  };
}
