/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's conversation list (docs/specs/builtin-agent.md Behaviour 19): a row for
// each conversation, by title, provider and model. A running conversation's row shows how far
// its task is in place of its last use, which is now (agent-chat-v2 Behaviour 34).

import { lastUseText } from "./agent-store.ts";
import { stepsText } from "./agent-chat.ts";
import type { BudgetStatus } from "./agent-chat.ts";

/** A conversation's row. `waiting`: a question of its connection waits in the gate. */
export function listRow(
  c: {
    title: string;
    provider: { name: string; model: string; cli?: string };
    running: boolean;
    waiting: boolean;
    budget?: BudgetStatus | null;
    used: number;
  },
  now: number,
): { label: string; detail: string } {
  const head = [c.provider.name, c.provider.model || c.provider.cli];
  const b = c.budget ?? null;
  // An agent CLI's cost is the one it reported; a model's, the one Vimma counts from the
  // prices the user entered. Both are estimates, so `≈`.
  const cost = b ? (b.cli ? b.reportedCost : b.cost) : null;
  const progress = c.running
    ? [...(b ? [stepsText(b)] : []), ...(typeof cost === "number" ? [`≈ $${cost.toFixed(2)}`] : [])]
    : [lastUseText(c.used, now)];
  return {
    label: `${c.running ? "● " : ""}${c.title || "New conversation"}`,
    detail: [...head, ...progress, ...(c.waiting ? ["asks"] : [])].join(" · "),
  };
}
