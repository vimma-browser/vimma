import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";
import {
  DEFAULT_BUDGET_MS,
  exitCode,
  formatReport,
  githubAnnotations,
  runScenarios,
  warmUpAnnotations,
} from "../runner.ts";
import { loadScenarios } from "../scenario.ts";
import { shotFailure } from "../screenshot.ts";

const scn = (name: string, over: object = {}) => ({
  name,
  description: name,
  steps: [{ "assert-state": { mode: "insert" } }],
  ...over,
});

/** A session factory over a scripted fake ctl; records launches and teardowns. */
function sessions(statesByName: Record<string, object> = {}) {
  const events: string[] = [];
  return {
    events,
    startSession: async (s: { name: string }) => {
      events.push(`launch ${s.name}`);
      if (s.name.includes("nolaunch")) throw new Error("no control socket within 30000 ms");
      const state = statesByName[s.name] ?? { mode: "insert" };
      return {
        ctl: {
          state: async () => state,
          sendKeys: async () => {},
          open: async () => "2",
        },
        screenshot: async () => {},
        teardown: async () => void events.push(`teardown ${s.name}`),
      };
    },
  };
}

describe("runScenarios", () => {
  it("hands the steps the session's services and scripted model", async () => {
    const scenario = scn("m0-apis", {
      apis: { "api.shop.example": "apis/shop.json" },
      model: { t: [{ reply: "x" }] },
      steps: [{ "wait-for-api": [{ method: "GET" }] }, { "wait-for-model": { contains: ["oat"] } }],
    });
    const results = await runScenarios([scenario], {
      startSession: async () => ({
        ctl: { state: async () => ({}), sendKeys: async () => {}, open: async () => "2" },
        screenshot: async () => {},
        apis: { requests: () => [{ method: "GET" }] },
        model: { results: () => ["oat drink"] },
        teardown: async () => {},
      }),
    });
    expect(results.map((r) => [r.status, r.error])).toEqual([["pass", undefined]]);
  });

  it("passes, fails with the step, and tears every session down", async () => {
    const { events, startSession } = sessions({ "m0-bad": { mode: "help" } });
    const results = await runScenarios([scn("m0-good"), scn("m0-bad")], { startSession });
    expect(results.map((r) => r.status)).toEqual(["pass", "fail"]);
    expect(results[1]?.error).toMatch(/step 1 \(assert-state\)/);
    expect(events).toEqual([
      "launch m0-good",
      "teardown m0-good",
      "launch m0-bad",
      "teardown m0-bad",
    ]);
    expect(exitCode(results)).toBe(1);
  });

  // Issue #953: a differing screenshot lets the steps go on, but the scenario still fails, with
  // the message, and the run exits 1. The session's screenshot is e2e.ts's: shotFailure of
  // checkBaseline's result.
  it("fails a scenario whose screenshot differs, after its last step, and exits 1", async () => {
    const events: string[] = [];
    const results = await runScenarios(
      [scn("m0-shot", { steps: [{ screenshot: "m0-shot" }, { keys: "j" }] })],
      {
        startSession: async () => ({
          ctl: {
            state: async () => ({}),
            sendKeys: async (k: string) => void events.push(`keys ${k}`),
            open: async () => "2",
          },
          screenshot: async () =>
            shotFailure({ status: "mismatch", message: "m0-shot: 2.52 % of pixels differ" }),
          teardown: async () => void events.push("teardown"),
        }),
      },
    );
    expect(results[0]?.status).toBe("fail");
    expect(results[0]?.error).toMatch(/step 1 \(screenshot\): m0-shot: 2\.52 % of pixels differ/);
    expect(events).toEqual(["keys j", "teardown"]);
    expect(exitCode(results)).toBe(1);
  });

  // A browser that crashed fails the step first; why it crashed comes from the teardown.
  it("adds a teardown's error to a failed step's, keeping the step's first", async () => {
    const results = await runScenarios([scn("m0-crash")], {
      startSession: async () => ({
        ctl: {
          state: async () => ({ mode: "help" }),
          sendKeys: async () => {},
          open: async () => "2",
        },
        screenshot: async () => {},
        teardown: async () => {
          throw new Error("the browser died (SIGSEGV)");
        },
      }),
    });
    expect(results[0]?.status).toBe("fail");
    expect(results[0]?.error).toMatch(/^step 1 \(assert-state\)[^]*\nteardown: the browser died/);
  });

  it("hands the session's profile to the steps (wait-for-profile-file)", async () => {
    const profile = tempDir("vimma-e2e-runner-");
    writeFileSync(join(profile, "search.json.mozlz4"), "");
    const { startSession } = sessions();
    const [r] = await runScenarios(
      [scn("m0-file", { steps: [{ "wait-for-profile-file": "search.json.mozlz4" }] })],
      { startSession: async (s) => ({ ...(await startSession(s)), profile }) },
    );
    expect(r).toMatchObject({ status: "pass" });
  });

  it("reports a launch failure as a failure of that scenario", async () => {
    const { startSession } = sessions();
    const [r] = await runScenarios([scn("m0-nolaunch")], { startSession });
    expect(r).toMatchObject({ status: "fail" });
    expect(r?.error).toMatch(/launch: no control socket/);
  });

  it("times a scenario out and still tears it down", async () => {
    const { events, startSession } = sessions({ "m0-slow": { mode: "insert" } });
    const results = await runScenarios(
      [
        scn("m0-slow", {
          timeoutSeconds: 0.3,
          steps: [{ "wait-for-state": { mode: "help" }, timeoutSeconds: 30 }],
        }),
      ],
      { startSession, pollMs: 10 },
    );
    expect(results[0]).toMatchObject({ status: "timeout" });
    expect(results[0]?.error).toMatch(/0\.3 s/);
    expect(events).toContain("teardown m0-slow");
    expect(exitCode(results)).toBe(1);
  });

  it("reports pending scenarios without launching them, and never as passed", async () => {
    const { events, startSession } = sessions();
    const results = await runScenarios([scn("m0-wip", { pending: "needs the control server" })], {
      startSession,
    });
    expect(results).toEqual([
      expect.objectContaining({
        name: "m0-wip",
        status: "pending",
        error: "needs the control server",
      }),
    ]);
    expect(events).toEqual([]);
    expect(exitCode(results)).toBe(0);
    expect(formatReport(results)).toMatch(
      /PENDING\s+m0-wip[^]*needs the control server[^]*0 passed, 0 failed, 1 pending/,
    );
  });

  it("runs a pending scenario with runPending", async () => {
    const { events, startSession } = sessions();
    const results = await runScenarios([scn("m0-wip", { pending: "x" })], {
      startSession,
      runPending: true,
    });
    expect(results[0]?.status).toBe("pass");
    expect(events).toEqual(["launch m0-wip", "teardown m0-wip"]);
  });

  it("skips what does not fit the total budget and fails the run", async () => {
    const { events, startSession } = sessions();
    let t = 0;
    const now = () => t;
    const slowStart = async (s: { name: string }) => {
      t += 4000;
      return startSession(s);
    };
    const results = await runScenarios([scn("m0-a"), scn("m0-b")], {
      startSession: slowStart,
      budgetMs: 3000,
      now,
    });
    expect(results.map((r) => r.status)).toEqual(["pass", "skipped"]);
    expect(results[1]?.error).toMatch(/budget/);
    expect(events).toEqual(["launch m0-a", "teardown m0-a"]);
    expect(exitCode(results)).toBe(1);
  });

  it("caps a scenario's timeout at what is left of the budget", async () => {
    const { startSession } = sessions();
    const results = await runScenarios(
      [
        scn("m0-slow", {
          timeoutSeconds: 60,
          steps: [{ "wait-for-state": { mode: "help" }, timeoutSeconds: 60 }],
        }),
      ],
      { startSession, budgetMs: 300, pollMs: 10 },
    );
    expect(results[0]).toMatchObject({ status: "timeout" });
  });

  // Timeouts must be hard: a hanging launch or vimma-ctl must not overrun.
  it("aborts a hanging launch at the timeout and returns on time", async () => {
    const signals: AbortSignal[] = [];
    const started = Date.now();
    const results = await runScenarios([scn("m0-hang", { timeoutSeconds: 0.3 })], {
      startSession: (_s, { signal }) => {
        signals.push(signal);
        return new Promise(() => {}); // never resolves, even when aborted
      },
      settleMs: 200,
    });
    expect(results[0]).toMatchObject({ status: "timeout" });
    expect(signals[0]?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("tears down a session that arrives after the timeout", async () => {
    const events: string[] = [];
    const results = await runScenarios([scn("m0-late", { timeoutSeconds: 0.2 })], {
      startSession: () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                ctl: { state: async () => ({}), sendKeys: async () => {}, open: async () => "" },
                screenshot: async () => {},
                teardown: async () => void events.push("teardown"),
              }),
            500,
          ),
        ),
      settleMs: 50,
    });
    expect(results[0]?.status).toBe("timeout");
    await new Promise((r) => setTimeout(r, 600));
    expect(events).toEqual(["teardown"]);
  });

  it("does not wait on a step that ignores the abort, and still tears down", async () => {
    const events: string[] = [];
    const started = Date.now();
    const results = await runScenarios([scn("m0-stuck", { timeoutSeconds: 0.3 })], {
      startSession: async () => ({
        ctl: {
          state: () => new Promise(() => {}),
          sendKeys: async () => {},
          open: async () => "",
        },
        screenshot: async () => {},
        teardown: async () => void events.push("teardown"),
      }),
      settleMs: 200,
    });
    expect(results[0]?.status).toBe("timeout");
    expect(events).toEqual(["teardown"]);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("an empty selection is not a pass", () => {
    expect(exitCode([])).toBe(1);
  });
});

describe("the default budget", () => {
  // The slowest CI suite ran at about 10.7 s of wall time a scenario, start and quit included:
  // 451 s for the first 42 of 47 scenarios on #2596 (2026-12-25), where 7.5 minutes ran out
  // before the last five; earlier, 300.1 s for 32 on #1884. A suite whose committed scenarios no
  // longer fit at that pace times out at random on the slowest runners; this fails first, in the
  // pull request that adds the scenario.
  const WORST_SECONDS_PER_SCENARIO = 11;

  it("fits every committed scenario at the slowest measured CI pace", () => {
    const dir = fileURLToPath(new URL("../../../tests/e2e/scenarios/", import.meta.url));
    // CI reports a pending scenario without starting it, and an update scenario too (no --updater)
    const runs = loadScenarios(dir).filter((s) => !s.pending && !s.update);
    expect(runs.length * WORST_SECONDS_PER_SCENARIO * 1000).toBeLessThanOrEqual(DEFAULT_BUDGET_MS);
  });

  // docs/runbook/testing.md: past 81 scenarios the suite is split into two jobs rather than given
  // a larger budget, so a change to the budget updates that rule too.
  it("leaves room for 81 scenarios at that pace, so the suite stays one job for a while", () => {
    expect(Math.floor(DEFAULT_BUDGET_MS / 1000 / WORST_SECONDS_PER_SCENARIO)).toBe(81);
  });
});

describe("report", () => {
  const results = [
    { name: "m0-a", status: "pass", ms: 1200 },
    { name: "issue-7-x", status: "fail", ms: 300, error: "step 2 (keys): boom" },
    { name: "m1-b", status: "pending", ms: 0, error: "needs the server" },
  ];
  it("lists each scenario and the totals", () => {
    const text = formatReport(results as any);
    expect(text).toMatch(/PASS\s+m0-a\s+1\.2 s/);
    expect(text).toMatch(/FAIL\s+issue-7-x[^]*step 2 \(keys\): boom/);
    expect(text).toMatch(/1 passed, 1 failed, 1 pending/);
  });
  it("emits GitHub annotations: errors for failures, a notice for pending", () => {
    expect(githubAnnotations(results as any)).toEqual([
      "::error title=e2e issue-7-x::step 2 (keys): boom",
      "::notice title=e2e pending::m1-b is pending, not run and not passed: needs the server",
    ]);
  });
});

// Issue #901: the warm-up start before the first scenario.
describe("warmUpAnnotations", () => {
  it("annotates a failed warm-up with the first line of its report only", () => {
    expect(
      warmUpAnnotations({
        error: "warm-up: the build did not start: no usable control socket\nbrowser stderr …",
      }),
    ).toEqual([
      "::error title=e2e warm-up::warm-up: the build did not start: no usable control socket",
    ]);
  });

  it("warns when the warm-up start was slow, so a cold-start regression shows", () => {
    const line = "warm-up: the build's first start took 31.2 s (…)";
    expect(warmUpAnnotations({ warmUp: { slow: true, line } })).toEqual([
      `::warning title=e2e warm-up::${line}`,
    ]);
    expect(warmUpAnnotations({ warmUp: { slow: false, line } })).toEqual([]);
    expect(warmUpAnnotations({})).toEqual([]);
  });
});
