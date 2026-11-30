/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A task's budget (docs/specs/builtin-agent.md B10, Behaviour 34-35). Steps are tool calls,
// since those are what the user sees; tokens are what the provider reports, or an estimate;
// cost exists only with the prices the user entered, because providers return none. The loop
// checks it in code, so nothing the model writes raises it.
//
// An agent CLI's task (docs/specs/builtin-agent-cli.md C10, C13) counts the steps that reach the
// gate, the tokens the CLI reports, and wall-clock time against its `max_minutes`, because a CLI
// can spend time and money on its own tools without a step Vimma counts. The cost a CLI reports
// is its own estimate at list prices, so it is shown and never stops the task.

import { DOWNLOAD_TOOL } from "./agent-downloads.mjs";

/** @typedef {{ maxSteps: number, maxTokens: number, maxCost: number }} Limits */
/** @typedef {{ priceIn?: number, priceOut?: number }} Prices  per million tokens */
/**
 * @typedef {{ limit: "steps" | "tokens" | "cost" | "minutes", used: number, max: number }}
 *   Exceeded
 */
/** @typedef {{ cli: string, maxMinutes: number, start?: number }} CliRun */

/**
 * `[agent]`'s defaults (docs/agent-bench.md): a scripted agent on the shortest path needs 51
 * steps and 490,000 tokens for a ten-item list, and every measured model took detours.
 */
export const DEFAULT_LIMITS = Object.freeze({ maxSteps: 100, maxTokens: 2_000_000, maxCost: 2 });

const MINUTE_MS = 60_000;

/**
 * The ms a CLI run has worked: since its start, less the time checkpoints waited
 * (docs/specs/agent-chat-v2.md V3), a wait still going included.
 * @param {{ start: number, waited: number, waitingSince: number | null }} run @param {number} now
 */
const workedMs = (run, now) =>
  now - run.start - run.waited - (run.waitingSince === null ? 0 : now - run.waitingSince);

/** Whole minutes a CLI run has worked. @param {Parameters<typeof workedMs>[0]} run @param {number} now */
const minutesOf = (run, now) => Math.floor(workedMs(run, now) / MINUTE_MS);

export class Budget {
  /** @param {Partial<Limits>} [limits] @param {Prices} [prices] @param {CliRun} [run] */
  constructor(limits = {}, prices = {}, run) {
    /** @type {Limits} */
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.prices =
      typeof prices.priceIn === "number" && typeof prices.priceOut === "number"
        ? { priceIn: prices.priceIn, priceOut: prices.priceOut }
        : null;
    this.steps = 0;
    this.input = 0;
    this.output = 0;
    this.estimated = false;
    /** What was used before the last `renew`, so a continued task gets the same budget again. */
    this.base = { steps: 0, tokens: 0, cost: 0 };
    /**
     * An agent CLI's run: its name, its time limit, when it started, the ms checkpoints waited,
     * and since when one waits now.
     */
    this.cli = run
      ? {
          cli: run.cli,
          maxMinutes: run.maxMinutes,
          start: run.start ?? Date.now(),
          waited: 0,
          /** @type {number | null} */
          waitingSince: null,
        }
      : null;
    /** Whether the CLI reported tokens; its last reported cost (a run's total so far). */
    this.tokensReported = false;
    /** @type {number | null} */
    this.reportedCost = null;
  }

  step() {
    this.steps++;
  }

  /**
   * A count that is not finite, or is below 0, adds nothing: it would keep the sums from ever
   * reaching a limit (security.md M41). The providers drop such counts already.
   * @param {{ input: number, output: number, estimated: boolean }} usage
   */
  addUsage({ input, output, estimated }) {
    if (Number.isFinite(input)) this.input += Math.max(0, input);
    if (Number.isFinite(output)) this.output += Math.max(0, output);
    this.estimated ||= estimated;
    this.tokensReported = true;
  }

  /**
   * The cost an agent CLI reported for its run so far: shown, never a limit (C13).
   * @param {number} usd
   */
  reportCost(usd) {
    this.reportedCost = usd;
  }

  get tokens() {
    return this.input + this.output;
  }

  /** The cost so far in the user's currency, or null for a provider without prices. */
  cost() {
    if (!this.prices) return null;
    return (this.input * this.prices.priceIn + this.output * this.prices.priceOut) / 1e6;
  }

  /** Whole minutes an agent CLI's run has taken, or null for a model's task. @param {number} now */
  minutes(now) {
    return this.cli ? minutesOf(this.cli, now) : null;
  }

  /**
   * A checkpoint of the task waits for the user (`on`), or none does any more: the time in
   * between is left out of `max_minutes`, because a budget limits what the agent does, and
   * while it waits it does nothing (docs/specs/agent-chat-v2.md Behaviour 5, V3).
   * @param {boolean} on @param {number} now
   */
  waiting(on, now) {
    const run = this.cli;
    if (!run) return;
    if (on && run.waitingSince === null) run.waitingSince = now;
    else if (!on && run.waitingSince !== null) {
      run.waited += now - run.waitingSince;
      run.waitingSince = null;
    }
  }

  /**
   * The ms left before an agent CLI's run reaches `max_minutes` if it works on, 0 once it has;
   * Infinity for a model's task.
   * @param {number} now
   */
  msLeft(now) {
    const run = this.cli;
    if (!run) return Infinity;
    return Math.max(0, run.maxMinutes * MINUTE_MS - workedMs(run, now));
  }

  /**
   * `!(used < max)`, not `used >= max`: a use that is NaN (totals that reached Infinity, less
   * the same after `renew`) is at its limit, never under it.
   * @param {number} [now] @returns {Exceeded | null}
   */
  exceeded(now = Date.now()) {
    const steps = this.steps - this.base.steps;
    if (!(steps < this.limits.maxSteps))
      return { limit: "steps", used: steps, max: this.limits.maxSteps };
    const tokens = this.tokens - this.base.tokens;
    if (!(tokens < this.limits.maxTokens))
      return { limit: "tokens", used: tokens, max: this.limits.maxTokens };
    const cost = this.cost();
    if (cost !== null && !(cost - this.base.cost < this.limits.maxCost))
      return { limit: "cost", used: cost - this.base.cost, max: this.limits.maxCost };
    if (this.cli) {
      const minutes = minutesOf(this.cli, now);
      if (!(minutes < this.cli.maxMinutes))
        return { limit: "minutes", used: minutes, max: this.cli.maxMinutes };
    }
    return null;
  }

  canStep() {
    return this.exceeded() === null;
  }

  /** `continue`: the same budget again, from what is used now. */
  renew() {
    this.base = { steps: this.steps, tokens: this.tokens, cost: this.cost() ?? 0 };
  }

  /**
   * For the status bar: `◇ built-in 14/60 · 212k tok`, `~` when estimated; an agent CLI's also
   * its name, its reported cost and its minutes.
   * @param {number} [now]
   */
  status(now = Date.now()) {
    return {
      steps: this.steps,
      // The counts go on after a continue, each limit given once more (agent-chat-v2 B13).
      maxSteps: this.base.steps + this.limits.maxSteps,
      tokens: this.tokens,
      estimated: this.estimated,
      cost: this.cost(),
      ...(this.cli
        ? {
            cli: this.cli.cli,
            tokensReported: this.tokensReported,
            reportedCost: this.reportedCost,
            minutes: /** @type {number} */ (this.minutes(now)),
          }
        : {}),
    };
  }
}

/**
 * Whether an agent CLI's clock stands (docs/specs/agent-chat-v2.md V3): while every call it has
 * in flight waits on a checkpoint with no time limit, because then it does nothing. A call
 * beside them runs, and a download's question holds no call of the CLI's.
 * @param {readonly { conn: unknown, tool: string, deadline: number | null }[]} waiting  the
 *   gate's questions
 * @param {unknown} conn  the CLI's conversation's connection
 * @param {number} inFlight  the CLI's calls running, those waiting on a question included
 */
export function cliClockPaused(waiting, conn, inFlight) {
  const held = waiting.filter(
    (q) => q.conn === conn && q.deadline === null && q.tool !== DOWNLOAD_TOOL,
  ).length;
  return held > 0 && held >= inFlight;
}

const KEYS = {
  steps: "[agent] max_steps",
  tokens: "[agent] max_tokens",
  cost: "[agent] max_cost",
  minutes: "max_minutes",
};

/**
 * The transcript's line for a task stopped at its budget (Behaviour 34).
 * @param {Exceeded} e
 */
export function budgetLimitText(e) {
  const used = e.limit === "cost" ? `cost ${e.used.toFixed(2)}` : `${e.used} ${e.limit}`;
  return `stopped: ${used}, the limit of ${KEYS[e.limit]}`;
}
