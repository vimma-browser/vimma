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
//
// Cache reads, the part of a call's input a provider read from its prompt cache, count a tenth
// toward `max_tokens` and are priced at a tenth of `price_in`, because providers price them so:
// a CLI re-reads a cached prompt of tens of thousands of tokens on every model call, and counted
// in full, a long task of cheap calls stopped after about seventy of them. New input, cache
// writes and output count in full. The transcript and the status bar show the tokens in full.

import { DOWNLOAD_TOOL } from "./agent-downloads.ts";

/** `maxSteps` null: no step limit (issue #2672). */
export type Limits = { maxSteps: number | null; maxTokens: number; maxCost: number };
/** Per million tokens. */
export type Prices = { priceIn?: number; priceOut?: number };
export type Exceeded = {
  limit: "steps" | "tokens" | "cost" | "minutes";
  used: number;
  max: number;
};
export type CliRun = { cli: string; maxMinutes: number; start?: number };
type RunClock = { start: number; waited: number; waitingSince: number | null };

/**
 * `[agent]`'s defaults (docs/agent-bench.md): a scripted agent on the shortest path needs 51
 * steps and 490,000 tokens for a ten-item list, and every measured model took detours. No step
 * limit (issue #2672): a step count guards nothing the gate does not, and a task in a site's
 * editor needs several steps for each change, while tokens, cost and minutes bound what it spends.
 */
export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxSteps: null,
  maxTokens: 2_000_000,
  maxCost: 2,
});

const MINUTE_MS = 60_000;
/** What a cache read counts toward `max_tokens` and costs, against a token of new input. */
const CACHE_READ_WEIGHT = 0.1;

/**
 * The ms a CLI run has worked: since its start, less the time checkpoints waited
 * (docs/specs/agent-chat-v2.md V3), a wait still going included.
 */
const workedMs = (run: RunClock, now: number) =>
  now - run.start - run.waited - (run.waitingSince === null ? 0 : now - run.waitingSince);

/** Whole minutes a CLI run has worked. */
const minutesOf = (run: RunClock, now: number) => Math.floor(workedMs(run, now) / MINUTE_MS);

export class Budget {
  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare limits: Limits;
  declare prices: { priceIn: number; priceOut: number } | null;
  declare steps: number;
  declare input: number;
  declare output: number;
  /** The part of `input` read from a prompt cache. */
  declare cacheRead: number;
  declare estimated: boolean;
  /** What was used before the last `renew`, so a continued task gets the same budget again. */
  declare base: { steps: number; tokens: number; cost: number };
  /**
   * An agent CLI's run: its name, its time limit, when it started, the ms checkpoints waited,
   * and since when one waits now.
   */
  declare cli: {
    cli: string;
    maxMinutes: number;
    start: number;
    waited: number;
    waitingSince: number | null;
  } | null;
  /** Whether the CLI reported tokens. */
  declare tokensReported: boolean;
  /** The CLI's last reported cost (a run's total so far). */
  declare reportedCost: number | null;

  constructor(limits: Partial<Limits> = {}, prices: Prices = {}, run?: CliRun) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.prices =
      typeof prices.priceIn === "number" && typeof prices.priceOut === "number"
        ? { priceIn: prices.priceIn, priceOut: prices.priceOut }
        : null;
    this.steps = 0;
    this.input = 0;
    this.output = 0;
    this.cacheRead = 0;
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
          waitingSince: null,
        }
      : null;
    /** Whether the CLI reported tokens; its last reported cost (a run's total so far). */
    this.tokensReported = false;
    this.reportedCost = null;
  }

  step(): void {
    this.steps++;
  }

  /**
   * A count that is not finite, or is below 0, adds nothing: it would keep the sums from ever
   * reaching a limit (security.md M41). The providers drop such counts already. `cacheRead` is
   * the part of `input` read from a prompt cache, never more than that input, so that a wrong
   * count cannot take off what new input counts.
   */
  addUsage({
    input,
    output,
    estimated,
    cacheRead = 0,
  }: {
    input: number;
    output: number;
    estimated: boolean;
    cacheRead?: number;
  }): void {
    const added = Number.isFinite(input) ? Math.max(0, input) : 0;
    this.input += added;
    if (Number.isFinite(cacheRead)) this.cacheRead += Math.min(added, Math.max(0, cacheRead));
    if (Number.isFinite(output)) this.output += Math.max(0, output);
    this.estimated ||= estimated;
    this.tokensReported = true;
  }

  /** The cost an agent CLI reported for its run so far: shown, never a limit (C13). */
  reportCost(usd: number): void {
    this.reportedCost = usd;
  }

  /** Every token, as the transcript and the status bar show them. */
  get tokens(): number {
    return this.input + this.output;
  }

  /**
   * The input weighted as it is priced: a tenth for each cache read, rounded up over all of
   * them so that the count stays whole.
   */
  private get weightedInput(): number {
    return this.input - this.cacheRead + Math.ceil(this.cacheRead * CACHE_READ_WEIGHT);
  }

  /** The tokens `max_tokens` counts: cache reads a tenth, the rest in full. */
  get counted(): number {
    return this.weightedInput + this.output;
  }

  /** The cost so far in the user's currency, or null for a provider without prices. */
  cost(): number | null {
    if (!this.prices) return null;
    const input = this.input - this.cacheRead + this.cacheRead * CACHE_READ_WEIGHT;
    return (input * this.prices.priceIn + this.output * this.prices.priceOut) / 1e6;
  }

  /** Whole minutes an agent CLI's run has taken, or null for a model's task. */
  minutes(now: number): number | null {
    return this.cli ? minutesOf(this.cli, now) : null;
  }

  /**
   * A checkpoint of the task waits for the user (`on`), or none does any more: the time in
   * between is left out of `max_minutes`, because a budget limits what the agent does, and
   * while it waits it does nothing (docs/specs/agent-chat-v2.md Behaviour 5, V3).
   */
  waiting(on: boolean, now: number): void {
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
   */
  msLeft(now: number): number {
    const run = this.cli;
    if (!run) return Infinity;
    return Math.max(0, run.maxMinutes * MINUTE_MS - workedMs(run, now));
  }

  /**
   * `!(used < max)`, not `used >= max`: a use that is NaN (totals that reached Infinity, less
   * the same after `renew`) is at its limit, never under it.
   */
  exceeded(now: number = Date.now()): Exceeded | null {
    const steps = this.steps - this.base.steps;
    const maxSteps = this.limits.maxSteps;
    if (maxSteps !== null && !(steps < maxSteps))
      return { limit: "steps", used: steps, max: maxSteps };
    const tokens = this.counted - this.base.tokens;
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

  canStep(): boolean {
    return this.exceeded() === null;
  }

  /** `continue`: the same budget again, from what is used now. */
  renew(): void {
    this.base = { steps: this.steps, tokens: this.counted, cost: this.cost() ?? 0 };
  }

  /**
   * For the status bar: `◇ built-in 14/60 · 212k tok`, `~` when estimated; an agent CLI's also
   * its name, its reported cost and its minutes. `maxSteps` null: no step limit.
   */
  status(now: number = Date.now()) {
    return {
      steps: this.steps,
      // The counts go on after a continue, each limit given once more (agent-chat-v2 B13).
      maxSteps: this.limits.maxSteps === null ? null : this.base.steps + this.limits.maxSteps,
      tokens: this.tokens,
      estimated: this.estimated,
      cost: this.cost(),
      ...(this.cli
        ? {
            cli: this.cli.cli,
            tokensReported: this.tokensReported,
            reportedCost: this.reportedCost,
            minutes: this.minutes(now)!,
          }
        : {}),
    };
  }
}

/**
 * Whether an agent CLI's clock stands (docs/specs/agent-chat-v2.md V3): while every call it has
 * in flight waits on a checkpoint with no time limit, because then it does nothing. A call
 * beside them runs, and a download's question holds no call of the CLI's.
 * @param waiting  the gate's questions
 * @param conn  the CLI's conversation's connection
 * @param inFlight  the CLI's calls running, those waiting on a question included
 */
export function cliClockPaused(
  waiting: readonly { conn: unknown; tool: string; deadline: number | null }[],
  conn: unknown,
  inFlight: number,
): boolean {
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

/** The transcript's line for a task stopped at its budget (Behaviour 34). */
export function budgetLimitText(e: Exceeded): string {
  const used = e.limit === "cost" ? `cost ${e.used.toFixed(2)}` : `${e.used} ${e.limit}`;
  return `stopped: ${used}, the limit of ${KEYS[e.limit]}`;
}
