// docs/specs/builtin-agent.md B10, Behaviour 34-35: a task's budget of steps, tokens and cost,
// which the model cannot raise.
import { describe, expect, test } from "vitest";
import {
  Budget,
  DEFAULT_LIMITS,
  budgetLimitText,
  cliClockPaused,
} from "../src/agent/agent-budget.ts";
import type { Limits } from "../src/agent/agent-budget.ts";

describe("Budget", () => {
  test("the defaults are those of [agent]", () => {
    expect(DEFAULT_LIMITS).toEqual({ maxSteps: null, maxTokens: 2_000_000, maxCost: 2 });
    expect(new Budget().limits).toEqual(DEFAULT_LIMITS);
  });

  // Issue #2672: a step count bounds neither what a task does (the gate does) nor what it
  // spends (max_tokens, max_cost, max_minutes do), so with no max_steps set it never stops one.
  test("with no max_steps a task never stops on steps", () => {
    const b = new Budget();
    for (let i = 0; i < 100_000; i++) b.step();
    expect(b.exceeded()).toBe(null);
    expect(b.canStep()).toBe(true);
    expect(b.status()).toMatchObject({ steps: 100_000, maxSteps: null });
    b.renew();
    expect(b.status()).toMatchObject({ steps: 100_000, maxSteps: null });
  });

  test("with no max_steps the other limits still stop a task", () => {
    const b = new Budget(
      { maxSteps: null, maxTokens: 1000, maxCost: 1 },
      { priceIn: 1, priceOut: 1 },
    );
    b.step();
    b.addUsage({ input: 900, output: 100, estimated: false });
    expect(b.exceeded()).toEqual({ limit: "tokens", used: 1000, max: 1000 });
    const cli = new Budget({ maxSteps: null }, {}, { cli: "codex", maxMinutes: 1, start: 0 });
    expect(cli.exceeded(60_000)).toEqual({ limit: "minutes", used: 1, max: 1 });
  });

  test("a task stops at max_steps", () => {
    const b = new Budget({ maxSteps: 2 });
    expect(b.canStep()).toBe(true);
    b.step();
    expect(b.canStep()).toBe(true);
    b.step();
    expect(b.canStep()).toBe(false);
    expect(b.exceeded()).toEqual({ limit: "steps", used: 2, max: 2 });
  });

  // Issue #1225, security.md M41: a count that is not finite, or is below 0, would make the
  // sums limits never reach (a negative count) or NaN, which no limit compares against.
  test.each([-1, -1e300, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN])(
    "a usage count of %s adds nothing",
    (bad) => {
      const b = new Budget({ maxTokens: 1000 });
      b.addUsage({ input: 1500, output: 0, estimated: false });
      b.addUsage({ input: bad, output: 2, estimated: false });
      b.addUsage({ input: 3, output: bad, estimated: false });
      expect(b.tokens).toBe(1505);
      expect(b.exceeded()).toEqual({ limit: "tokens", used: 1505, max: 1000 });
    },
  );

  // Issue #1225: totals that reached Infinity make a continued task's use Infinity - Infinity,
  // NaN, which `>=` never finds at a limit.
  test("a use that is not a number is at the limit", () => {
    const b = new Budget({ maxTokens: 1000, maxCost: 1 }, { priceIn: 1, priceOut: 1 });
    b.addUsage({ input: Number.MAX_VALUE, output: Number.MAX_VALUE, estimated: false });
    b.renew();
    expect(b.exceeded()?.limit).toBe("tokens");
  });

  test("a task stops at max_tokens, input and output summed over its requests", () => {
    const b = new Budget({ maxTokens: 1000 });
    b.addUsage({ input: 600, output: 300, estimated: false });
    expect(b.exceeded()).toBe(null);
    expect(b.canStep()).toBe(true);
    b.addUsage({ input: 50, output: 50, estimated: false });
    expect(b.exceeded()).toEqual({ limit: "tokens", used: 1000, max: 1000 });
    expect(b.canStep()).toBe(false);
  });

  // A provider that caches the prompt reads it again on every call, at a tenth of the input
  // price: counted in full, a long task of cheap calls stopped at max_tokens after about 70.
  test("cached prompt reads count a tenth toward max_tokens, shown in full", () => {
    const b = new Budget();
    for (let i = 0; i < 70; i++)
      b.addUsage({ input: 29_000, cacheRead: 28_000, output: 300, estimated: false });
    expect(b.exceeded()).toBe(null);
    // 70 × (1,000 new + 2,800 for the reads + 300 output)
    expect(b.counted).toBe(287_000);
    expect(b.tokens).toBe(70 * 29_300);
    expect(b.status().tokens).toBe(70 * 29_300);
  });

  test("a runaway that writes new input still stops at max_tokens", () => {
    const b = new Budget();
    let calls = 0;
    while (b.canStep() && calls < 1000) {
      b.addUsage({ input: 50_000, cacheRead: 0, output: 300, estimated: false });
      calls++;
    }
    expect(calls).toBe(40);
    expect(b.exceeded()).toEqual({ limit: "tokens", used: 40 * 50_300, max: 2_000_000 });
  });

  test("the reads' tenth rounds up to whole tokens, and the limit's line says so", () => {
    const b = new Budget({ maxTokens: 100 });
    b.addUsage({ input: 95, cacheRead: 5, output: 4, estimated: false });
    expect(b.counted).toBe(90 + 1 + 4);
    // The tenth is of all the reads so far: 8 reads are still one token.
    b.addUsage({ input: 3, cacheRead: 3, output: 0, estimated: false });
    expect(b.counted).toBe(95);
    expect(b.exceeded()).toBe(null);
    b.addUsage({ input: 5, output: 0, estimated: false });
    expect(b.exceeded()).toEqual({ limit: "tokens", used: 100, max: 100 });
    expect(budgetLimitText(b.exceeded()!)).toBe(
      "stopped: 100 tokens, the limit of [agent] max_tokens",
    );
  });

  test("continue grants the same budget again, counted with the reads' weight", () => {
    const b = new Budget({ maxTokens: 1000 });
    b.addUsage({ input: 10_000, cacheRead: 10_000, output: 0, estimated: false });
    expect(b.exceeded()).toEqual({ limit: "tokens", used: 1000, max: 1000 });
    b.renew();
    expect(b.exceeded()).toBe(null);
    b.addUsage({ input: 9000, cacheRead: 9000, output: 99, estimated: false });
    expect(b.exceeded()).toBe(null);
    b.addUsage({ input: 1, output: 0, estimated: false });
    expect(b.exceeded()).toEqual({ limit: "tokens", used: 1000, max: 1000 });
  });

  // security.md M41: reads that are not a count would make the sums NaN or lower the count of
  // the input that came with them.
  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY, "5"])(
    "cache reads of %s take nothing off the input",
    (bad) => {
      const b = new Budget();
      b.addUsage({ input: 1000, cacheRead: bad as number, output: 0, estimated: false });
      expect(b.counted).toBe(1000);
    },
  );

  test("cache reads count no more than the input they are part of", () => {
    const b = new Budget();
    b.addUsage({ input: 1000, cacheRead: 2000, output: 0, estimated: false });
    b.addUsage({ input: 500, output: 0, estimated: false });
    expect(b.counted).toBe(100 + 500);
  });

  test("cost prices cache reads at a tenth of the input price", () => {
    const b = new Budget({}, { priceIn: 3, priceOut: 15 });
    b.addUsage({ input: 1_000_000, cacheRead: 1_000_000, output: 0, estimated: false });
    expect(b.cost()).toBeCloseTo(0.3, 10);
    b.addUsage({ input: 1_000_000, cacheRead: 0, output: 1_000_000, estimated: false });
    expect(b.cost()).toBeCloseTo(0.3 + 3 + 15, 10);
  });

  test("a task stops at max_cost for a provider with prices", () => {
    const b = new Budget({ maxCost: 0.01 }, { priceIn: 3, priceOut: 15 });
    b.addUsage({ input: 1000, output: 200, estimated: false });
    expect(b.cost()).toBeCloseTo(0.006, 10);
    expect(b.exceeded()).toBe(null);
    b.addUsage({ input: 1000, output: 100, estimated: false });
    expect(b.cost()).toBeCloseTo(0.0105, 10);
    expect(b.exceeded()).toMatchObject({ limit: "cost", max: 0.01 });
  });

  test("cost is computed only with prices", () => {
    for (const prices of [undefined, {}, { priceIn: 3 }, { priceOut: 15 }]) {
      const b = new Budget({ maxCost: 0 }, prices);
      b.addUsage({ input: 10_000, output: 10_000, estimated: false });
      expect(b.cost()).toBe(null);
      expect(b.exceeded()).toBe(null);
    }
    const free = new Budget({}, { priceIn: 0, priceOut: 0 });
    free.addUsage({ input: 10, output: 10, estimated: false });
    expect(free.cost()).toBe(0);
  });

  test("an estimate marks the counts", () => {
    const b = new Budget();
    b.addUsage({ input: 1, output: 1, estimated: false });
    expect(b.status().estimated).toBe(false);
    b.addUsage({ input: 1, output: 1, estimated: true });
    expect(b.status()).toEqual({
      steps: 0,
      maxSteps: null,
      tokens: 4,
      estimated: true,
      cost: null,
    });
  });

  test("continue grants the same budget again", () => {
    const b = new Budget({ maxSteps: 2, maxTokens: 100 }, { priceIn: 1, priceOut: 1 });
    b.step();
    b.step();
    b.addUsage({ input: 90, output: 20, estimated: false });
    expect(b.canStep()).toBe(false);
    b.renew();
    expect(b.canStep()).toBe(true);
    expect(b.exceeded()).toBe(null);
    // The totals stay, for the status bar and the task summary.
    expect(b.status()).toMatchObject({ steps: 2, tokens: 110 });
    b.step();
    b.step();
    expect(b.exceeded()).toEqual({ limit: "steps", used: 2, max: 2 });
  });

  // docs/specs/agent-chat-v2.md Behaviour 13: the counts go on, and each limit is given once
  // more, so the header and the status bar read `114/200 steps` after a continue.
  test("after continue the shown limit is the steps used plus max_steps", () => {
    const b = new Budget({ maxSteps: 100 });
    for (let i = 0; i < 100; i++) b.step();
    expect(b.status()).toMatchObject({ steps: 100, maxSteps: 100 });
    b.renew();
    b.step();
    expect(b.status()).toMatchObject({ steps: 101, maxSteps: 200 });
  });

  test("max_cost stops at the limit itself, counted from the last continue", () => {
    // priceIn 1 per million: 1000 input tokens cost exactly 0.001.
    const b = new Budget({ maxCost: 0.001 }, { priceIn: 1, priceOut: 0 });
    b.addUsage({ input: 999, output: 0, estimated: false });
    expect(b.exceeded()).toBe(null);
    b.addUsage({ input: 1, output: 0, estimated: false });
    expect(b.exceeded()).toEqual({ limit: "cost", used: 0.001, max: 0.001 });
    b.renew();
    expect(b.exceeded()).toBe(null);
    b.addUsage({ input: 500, output: 0, estimated: false });
    // 0.0015 spent in all, 0.0005 of it since the continue: under the limit.
    expect(b.exceeded()).toBe(null);
    b.addUsage({ input: 500, output: 0, estimated: false });
    const e = b.exceeded();
    expect(e).toMatchObject({ limit: "cost", max: 0.001 });
    expect(e?.used).toBeCloseTo(0.001, 12);
  });

  test("the transcript names the limit", () => {
    expect(budgetLimitText({ limit: "steps", used: 60, max: 60 })).toBe(
      "stopped: 60 steps, the limit of [agent] max_steps",
    );
    expect(budgetLimitText({ limit: "tokens", used: 1_000_200, max: 1_000_000 })).toBe(
      "stopped: 1000200 tokens, the limit of [agent] max_tokens",
    );
    expect(budgetLimitText({ limit: "cost", used: 2.0134, max: 2 })).toBe(
      "stopped: cost 2.01, the limit of [agent] max_cost",
    );
  });
});

// docs/specs/builtin-agent-cli.md C10, C13, Behaviour 14-16: an agent CLI's task. Steps are the
// gate's count; tokens and cost are the CLI's own report; wall-clock time is Vimma's.
describe("an agent CLI's budget", () => {
  const MIN = 60_000;
  const cli = (limits: Partial<Limits> = {}) =>
    new Budget(limits, {}, { cli: "claude-code", maxMinutes: 30, start: 0 });

  test("a cli task stops at max_minutes", () => {
    const b = cli();
    expect(b.exceeded(29 * MIN)).toBe(null);
    expect(b.exceeded(30 * MIN)).toEqual({ limit: "minutes", used: 30, max: 30 });
    expect(budgetLimitText({ limit: "minutes", used: 30, max: 30 })).toBe(
      "stopped: 30 minutes, the limit of max_minutes",
    );
    // A model provider's task has no time limit.
    expect(new Budget().exceeded(10_000 * MIN)).toBe(null);
  });

  test("reported cost is shown and max_cost does not stop a cli task", () => {
    const b = cli({ maxCost: 0.5 });
    b.reportCost(3.25);
    expect(b.exceeded(MIN)).toBe(null);
    expect(b.status(MIN)).toMatchObject({ cost: null, reportedCost: 3.25, cli: "claude-code" });
    // Each result reports the run's total so far: the last one counts, not their sum.
    b.reportCost(3.5);
    expect(b.status(MIN).reportedCost).toBe(3.5);
  });

  test("reported tokens count toward max_tokens", () => {
    const b = cli({ maxTokens: 1000 });
    b.addUsage({ input: 900, output: 99, estimated: false });
    expect(b.exceeded(MIN)).toBe(null);
    b.addUsage({ input: 1, output: 0, estimated: false });
    expect(b.exceeded(MIN)).toEqual({ limit: "tokens", used: 1000, max: 1000 });
    expect(b.status(MIN)).toMatchObject({ tokens: 1000, tokensReported: true });
  });

  test("steps are the gate's, counted as any provider's", () => {
    const b = cli({ maxSteps: 2 });
    b.step();
    b.step();
    expect(b.exceeded(MIN)).toEqual({ limit: "steps", used: 2, max: 2 });
  });

  test("minutes count from the run's start, or from now when it gives none", () => {
    const late = new Budget({}, {}, { cli: "codex", maxMinutes: 30, start: 1000 * MIN });
    expect(late.minutes(1000 * MIN)).toBe(0);
    expect(late.exceeded(1029 * MIN)).toBe(null);
    expect(late.exceeded(1030 * MIN)).toEqual({ limit: "minutes", used: 30, max: 30 });
    const before = Date.now();
    const now = new Budget({}, {}, { cli: "codex", maxMinutes: 30 });
    expect(now.minutes(before + 5 * MIN + 59_000)).toBe(5);
    expect(now.exceeded(before + 29 * MIN)).toBe(null);
  });

  // agent-chat-v2 Behaviour 5, V3: a checkpoint's wait is not the agent's time.
  test("the time a checkpoint waits is left out of max_minutes", () => {
    const b = cli();
    b.waiting(true, 10 * MIN);
    b.waiting(true, 11 * MIN); // a second checkpoint while one waits changes nothing
    expect(b.minutes(70 * MIN)).toBe(10);
    expect(b.exceeded(70 * MIN)).toBe(null);
    expect(b.msLeft(70 * MIN)).toBe(20 * MIN);
    b.waiting(false, 100 * MIN);
    expect(b.minutes(100 * MIN)).toBe(10);
    expect(b.status(105 * MIN)).toMatchObject({ minutes: 15 });
    expect(b.msLeft(105 * MIN)).toBe(15 * MIN);
    expect(b.exceeded(119 * MIN)).toBe(null);
    expect(b.exceeded(120 * MIN)).toEqual({ limit: "minutes", used: 30, max: 30 });
    expect(b.msLeft(125 * MIN)).toBe(0);
    b.waiting(false, 130 * MIN); // no wait to end
    expect(b.minutes(130 * MIN)).toBe(40);
  });

  // agent-chat-v2 V3: the clock stands only while every call the CLI has in flight waits on an
  // untimed checkpoint; a call beside it, or a download's question, is work going on.
  test("the clock stands while every call in flight waits on a checkpoint", () => {
    const show = { conn: "builtin:1", tool: "vimma_show", deadline: null };
    const pay = { conn: "builtin:1", tool: "vimma_activate", deadline: null };
    const download = { conn: "builtin:1", tool: "vimma_download", deadline: null };
    const timed = { conn: "builtin:1", tool: "vimma_open", deadline: 5000 };
    const other = { conn: "builtin:2", tool: "vimma_show", deadline: null };
    expect(cliClockPaused([show], "builtin:1", 1)).toBe(true);
    expect(cliClockPaused([show, pay], "builtin:1", 2)).toBe(true);
    // A second call came after the question, and runs: work.
    expect(cliClockPaused([show], "builtin:1", 2)).toBe(false);
    // Its question has a deadline: a step's, not a checkpoint's.
    expect(cliClockPaused([show, timed], "builtin:1", 2)).toBe(false);
    // A download asks beside the calls: it holds none of them.
    expect(cliClockPaused([download], "builtin:1", 0)).toBe(false);
    expect(cliClockPaused([download], "builtin:1", 1)).toBe(false);
    expect(cliClockPaused([other], "builtin:1", 1)).toBe(false);
    expect(cliClockPaused([], "builtin:1", 0)).toBe(false);
  });

  test("a model's task has no minutes to leave out", () => {
    const b = new Budget();
    b.waiting(true, 0);
    expect(b.minutes(MIN)).toBe(null);
    expect(b.msLeft(MIN)).toBe(Infinity);
  });

  test("no report shows steps and time only", () => {
    const b = cli();
    b.step();
    expect(b.status(6 * MIN + 1000)).toMatchObject({
      steps: 1,
      tokens: 0,
      tokensReported: false,
      reportedCost: null,
      minutes: 6,
    });
  });
});
