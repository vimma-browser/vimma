/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's scripted model for e2e scenarios (docs/specs/agent-apis.md, Delivery
// 14): a scenario's `model` maps a task, as typed into the chat window, to the turns that answer
// it, and the harness serves them as an OpenAI-compatible provider on 127.0.0.1 with the promo's
// server (tools/promo/agent.ts startModelServer, through the agent bench's scriptedFetch), as
// tests/browser/head_vimma_agent_model.js serves the mochitests' `SCRIPT:` tasks. The script
// sits in the scenario rather than in the typed text, so a task types as a person would type it.

import { startModelServer } from "../promo/agent.ts";
import type { Script, ScriptTurn } from "../agent-bench/scripted.ts";

/** A turn of a task: a tool call with its arguments, or the reply that ends the task. */
export type ModelStep = { call: string; args?: Record<string, unknown> } | { reply: string };
/** A task's text (how a typed message starts) to its turns. */
export type ModelTasks = Record<string, ModelStep[]>;

/** What a message after the last step gets: a reply, so a task that runs on still ends. */
const DONE: ScriptTurn = { text: "done" };
/** What a message no task starts gets: the scenario's wait then fails, naming the last result. */
const UNKNOWN: ScriptTurn = { text: "e2e: no scripted task starts this message" };

/** A message's text: its content, or the text blocks of a content list. */
function text(message: { content?: unknown }): string {
  const c = message.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.map((b) => (typeof b?.text === "string" ? (b.text as string) : "")).join("");
  }
  return "";
}

/**
 * The script for `tasks`: the latest user message that one of them starts (the longest, so
 * "read the shop again" is not "read the shop") picks the task, and the model's n-th turn after
 * it is the task's n-th step. `results` lists every tool result the model has been sent, once
 * each, oldest first, for the scenario's `wait-for-model`.
 */
export function modelScript(tasks: ModelTasks): { script: Script; results: () => string[] } {
  const keys = Object.keys(tasks).sort((a, b) => b.length - a.length);
  const seen: string[] = [];
  const script: Script = ({ messages }) => {
    for (const m of messages) {
      if (m.role !== "tool") continue;
      const t = text(m);
      if (!seen.includes(t)) seen.push(t);
    }
    for (let at = messages.length - 1; at >= 0; at--) {
      if (messages[at].role !== "user") continue;
      const said = text(messages[at]).trim();
      const key = keys.find((k) => said.startsWith(k));
      if (key === undefined) continue;
      const turn = messages.slice(at + 1).filter((m: { role: string }) => m.role === "assistant");
      const step = (tasks[key] as ModelStep[])[turn.length];
      if (!step) return DONE;
      return "call" in step
        ? { calls: [{ name: step.call, args: step.args ?? {} }] }
        : { text: step.reply };
    }
    return UNKNOWN;
  };
  return { script, results: () => [...seen] };
}

/**
 * The model's port: the fixture pages' plus 1000 (29471 by default), so the chat window's
 * header names the same endpoint in every run, as the pages' fixed port does for the URL bar
 * (pages.ts PAGE_PORT); any free port when the pages take any.
 */
export function modelPort(pagePort: number): number {
  return pagePort === 0 ? 0 : pagePort + 1000;
}

/** config.toml's `[agent]` table, with the scripted model as the default provider. */
export function agentConfig(endpoint: string): string {
  return [
    "[agent]",
    'default = "scripted"',
    "",
    "[[agent.providers]]",
    'name = "scripted"',
    'kind = "openai"',
    `endpoint = "${endpoint}"`,
    'model = "scripted"',
    "",
  ].join("\n");
}

/** The scripted model for `tasks`, served on 127.0.0.1:`port` (0: any free port). */
export async function startScriptedModel({ port, tasks }: { port: number; tasks: ModelTasks }) {
  const { script, results } = modelScript(tasks);
  const server = await startModelServer({ port, script });
  return { endpoint: server.endpoint, results, close: server.close };
}
