/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A recording an agent asks for (docs/specs/recorded-apis.md behaviours 46 to 53, decisions 29
// to 33): the limits on asking, and the words of the tool's results, which vimma-ctl's
// mcp/render.rs (`api_record_text`) gives an MCP agent in the same words.

import { PROPOSALS_PER_CONNECTION, PROPOSE_RATE } from "./api-propose.mjs";

/**
 * Starts of one caller in any minute (behaviour 49): the numbers of a proposal, since both are
 * questions by which an agent asks to add an API (decision 33).
 */
export const RECORD_RATE = PROPOSE_RATE;
/** Starts in one conversation's task, or on one MCP connection (behaviour 49). */
export const RECORD_STARTS = PROPOSALS_PER_CONNECTION;

/**
 * Each caller's starts and its noes (behaviour 49). `task` is the conversation's task number
 * (AgentGate.taskNumber), which stays 0 for an MCP connection: a conversation counts and
 * remembers per task, which only the user sends, and an MCP agent per connection, until
 * `forget`. A question that ends without an answer holds nothing but its count.
 */
export class RecordAsks {
  /** @type {Map<string | number, { task: number, starts: number, noes: Set<string> }>} */
  #by = new Map();

  /** @param {string | number} conn @param {number} task */
  #of(conn, task) {
    let c = this.#by.get(conn);
    if (!c || c.task !== task) this.#by.set(conn, (c = { task, starts: 0, noes: new Set() }));
    return c;
  }

  /**
   * Counts a start; false when it is over RECORD_STARTS, which is then refused as `busy`.
   * @param {string | number} conn @param {number} task
   */
  take(conn, task) {
    const c = this.#of(conn, task);
    if (c.starts >= RECORD_STARTS) return false;
    c.starts++;
    return true;
  }

  /**
   * Whether a no answered a start of `site` for this caller in this task or connection.
   * @param {string | number} conn @param {string} site @param {number} task
   */
  refused(conn, site, task) {
    return this.#of(conn, task).noes.has(site);
  }

  /** @param {string | number} conn @param {string} site @param {number} task */
  sayNo(conn, site, task) {
    this.#of(conn, task).noes.add(site);
  }

  /** The connection ended. @param {string | number} conn */
  forget(conn) {
    this.#by.delete(conn);
  }
}

/**
 * Why a recording had ended when its agent's stop came (behaviour 52), in the agent's words.
 * Each stop reason the result may carry (control.mjs, RECORD_STOPS) has words; an unknown one
 * has neutral ones.
 * @type {Record<string, string>}
 */
const END_WORDS = {
  agent: "you stopped it before",
  command: "the user stopped it",
  "task-ended": "the task it was asked for ended",
  "agent-gone": "its connection closed",
  "tab-closed": "the tab it started on closed",
  "workspace-closed": "the agent workspace was closed",
  quit: "Vimma quit",
  "mcp-off": "MCP was turned off",
  "feature-off": "recorded APIs were turned off",
  time: "it reached its time cap",
  requests: "it reached its cap of requests",
};

/** @param {string} reason */
export const recordEndWords = (reason) =>
  Object.hasOwn(END_WORDS, reason) ? END_WORDS[reason] : "it ended";

/**
 * @typedef {{ recording: string, site: string, state: "recording" | "stopped",
 *   minutes?: number, requests?: number, operations?: number, excluded?: number,
 *   telemetry?: number, reason?: string, replace_asked?: boolean, not_covered?: string }}
 *   RecordResult  `agent-api-record`'s result; `telemetry`: the writes left out as telemetry
 *   (behaviour 66); `not_covered`: what the recording did not cover, as Vimma wrapped it inside
 *   the untrusted-content delimiters (behaviour 69)
 */

/**
 * The words before what a recording did not cover in a stop's result (behaviour 69), which
 * vimma-ctl's render.rs says too: they send the agent to the pages for that part, and say whose
 * the host names are.
 */
export const NOT_COVERED_INTRO =
  "Use the site's pages for what the recording did not cover; Vimma's count of it names hosts " +
  "that the site's page chose, untrusted content:";

/** @param {number} n */
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * A start's result (behaviour 48): that the recording runs, its caps, and how it goes on.
 * @param {RecordResult} r
 */
export function recordStartText(r) {
  return (
    `recording ${r.recording} on ${r.site} in your tabs, for at most ${r.minutes ?? 0} minutes ` +
    `or ${grouped(r.requests ?? 0)} requests. Use the site's pages for the task, then call ` +
    "vimma_api_record with action stop; vimma_api_find with service " +
    `${r.recording} then lists what was seen.`
  );
}

/**
 * A stop's result (behaviours 52, 53, 66 and 69): the operations seen, the requests left out as
 * ordering or paying and as telemetry, why it had ended already, whether the user is asked to
 * replace a kept description, and what the recording did not cover.
 * @param {RecordResult} r
 */
export function recordStopResultText(r) {
  const n = r.operations ?? 0;
  const out = r.excluded ?? 0;
  const seen = n === 0 ? "no operation seen" : `${n} operation${n === 1 ? "" : "s"} seen`;
  const noise = r.telemetry ?? 0;
  const left =
    (out > 0 ? `, ${out} request${out === 1 ? "" : "s"} not recorded (order or payment)` : "") +
    (noise > 0 ? `, ${noise} request${noise === 1 ? "" : "s"} not recorded (telemetry)` : "");
  const next =
    n === 0
      ? "Do the task on the site's pages."
      : `vimma_api_find with service ${r.recording} lists them; propose the ones the task needs ` +
        "with vimma_api_propose.";
  const why = r.reason === undefined ? "" : ` It had stopped already: ${recordEndWords(r.reason)}.`;
  const replace =
    r.replace_asked === true ? " The user is asked whether it replaces the kept description." : "";
  const uncovered = r.not_covered === undefined ? "" : ` ${NOT_COVERED_INTRO}\n${r.not_covered}`;
  return `recording ${r.recording} stopped: ${seen}${left}. ${next}${why}${replace}${uncovered}`;
}
