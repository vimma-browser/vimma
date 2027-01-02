// Runs e2e scenarios one after another, each in a fresh session, with a per-scenario timeout
// and a total budget (docs/architecture/testing.md). Pending scenarios are reported, never passed.
import { runSteps } from "./scenario.ts";
import type { Control, Scenario, StepContext, UpdateControl } from "./scenario.ts";

export type Status = "pass" | "fail" | "timeout" | "pending" | "skipped";
export type Result = { name: string; status: Status; ms: number; error?: string };
export type Session = {
  ctl: StepContext["ctl"];
  screenshot: (name: string) => Promise<string | void>;
  restart?: (how: "quit" | "kill") => Promise<void>;
  control?: Control;
  profile?: string;
  text?: (text: string) => string;
  update?: UpdateControl;
  apis?: StepContext["apis"];
  model?: StepContext["model"];
  teardown: () => Promise<void>;
};

/**
 * The whole suite's wall time, warm-up aside. 15 minutes, because the slowest CI run took about
 * 10.7 s a scenario (start and quit included), and the 54 scenarios CI runs filled the 600 s that
 * fit 54 at 11 s; 900 s fits 81 (test/runner.test.ts, "the default budget"). Each scenario keeps
 * its own hard timeout: the budget only stops a suite that has grown or slowed down as a whole.
 */
export const DEFAULT_BUDGET_MS = 900 * 1000;
export const DEFAULT_SCENARIO_SECONDS = 60;
/** How long a timed-out scenario may take to stop before the runner moves on. */
export const DEFAULT_SETTLE_MS = 10_000;
export type StartSession = (
  scenario: Scenario,
  options: { signal: AbortSignal },
) => Promise<Session>;

export async function runScenarios(
  scenarios: Scenario[],
  {
    startSession,
    budgetMs = DEFAULT_BUDGET_MS,
    runPending = false,
    settleMs = DEFAULT_SETTLE_MS,
    pollMs,
    now = Date.now,
    log = () => {},
  }: {
    startSession: StartSession;
    budgetMs?: number;
    settleMs?: number;
    runPending?: boolean;
    pollMs?: number;
    now?: () => number;
    log?: (line: string) => void;
  },
): Promise<Result[]> {
  const budgetEnd = now() + budgetMs;
  const results: Result[] = [];
  for (const scenario of scenarios) {
    if (scenario.pending && !runPending) {
      results.push({ name: scenario.name, status: "pending", ms: 0, error: scenario.pending });
      continue;
    }
    const left = budgetEnd - now();
    if (left <= 0) {
      results.push({
        name: scenario.name,
        status: "skipped",
        ms: 0,
        error: `not started: the ${budgetMs / 1000} s budget is spent`,
      });
      continue;
    }
    const timeoutMs = Math.min((scenario.timeoutSeconds ?? DEFAULT_SCENARIO_SECONDS) * 1000, left);
    log(`RUN     ${scenario.name}`);
    // the settle wait comes out of the budget too, so a hung scenario cannot overrun it
    const settle = Math.min(settleMs, left - timeoutMs);
    results.push(await runOne(scenario, { startSession, timeoutMs, pollMs, settleMs: settle }));
  }
  return results;
}

/**
 * One scenario with a hard timeout: at the deadline its AbortSignal fires,
 * which cancels the launch (Xvfb, browser) and kills a running vimma-ctl; the runner then waits
 * at most `settleMs` for the scenario to notice before it moves on, and a session that only
 * arrives after that is torn down when it does.
 */
async function runOne(
  scenario: Scenario,
  {
    startSession,
    timeoutMs,
    pollMs,
    settleMs,
  }: { startSession: StartSession; timeoutMs: number; pollMs?: number; settleMs: number },
): Promise<Result> {
  const started = Date.now();
  const controller = new AbortController();
  let session: Session | null = null;
  let movedOn = false;
  let tornDown: Promise<void> | null = null;
  const teardown = (s: Session) => (tornDown ??= s.teardown());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });
  const work = (async () => {
    let s: Session;
    try {
      s = await startSession(scenario, { signal: controller.signal });
    } catch (e) {
      throw new Error(`launch: ${(e as Error).message}`, { cause: e });
    }
    session = s;
    if (movedOn) {
      await teardown(s); // arrived after the runner gave up on it
      return;
    }
    if (controller.signal.aborted) return;
    await runSteps(scenario, {
      ctl: s.ctl,
      screenshot: s.screenshot,
      restart: s.restart,
      control: s.control,
      profile: s.profile,
      text: s.text,
      update: s.update,
      apis: s.apis,
      model: s.model,
      pollMs,
      signal: controller.signal,
    });
  })();
  let result: Result;
  try {
    const outcome = await Promise.race([work.then(() => "done"), timedOut]);
    result =
      outcome === "timeout"
        ? {
            name: scenario.name,
            status: "timeout",
            ms: Date.now() - started,
            error: `did not finish within ${timeoutMs / 1000} s`,
          }
        : { name: scenario.name, status: "pass", ms: Date.now() - started };
  } catch (e) {
    result = {
      name: scenario.name,
      status: "fail",
      ms: Date.now() - started,
      error: (e as Error).message,
    };
  } finally {
    clearTimeout(timer);
  }
  // After a timeout, give the aborted steps or launch a moment to stop, but never wait longer
  // than settleMs: a hard deadline cannot depend on the scenario cooperating.
  let settle: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.catch(() => {}),
    new Promise((resolve) => (settle = setTimeout(resolve, settleMs))),
  ]);
  clearTimeout(settle);
  movedOn = true;
  const s = session as Session | null;
  if (s) {
    try {
      await teardown(s);
    } catch (e) {
      const why = `teardown: ${(e as Error).message}`;
      // A failed step's own message stays first; the teardown's (a crash's output) follows it.
      result =
        result.status === "pass"
          ? { ...result, status: "fail", error: why }
          : { ...result, error: `${result.error ?? result.status}\n${why}` };
    }
  }
  return result;
}

export function exitCode(results: Result[]) {
  if (results.length === 0) return 1;
  return results.some(
    (r) => r.status === "fail" || r.status === "timeout" || r.status === "skipped",
  )
    ? 1
    : 0;
}

export function formatReport(results: Result[]) {
  const lines = results.map((r) => {
    const label = r.status === "pass" ? "PASS" : r.status.toUpperCase();
    const time =
      r.status === "pending" || r.status === "skipped" ? "" : `  ${(r.ms / 1000).toFixed(1)} s`;
    const why = r.error ? `\n          ${r.error}` : "";
    return `${label.padEnd(8)}${r.name}${time}${why}`;
  });
  const count = (...s: Status[]) => results.filter((r) => s.includes(r.status)).length;
  lines.push(
    "",
    `${count("pass")} passed, ${count("fail", "timeout", "skipped")} failed, ${count("pending")} pending`,
  );
  return lines.join("\n");
}

/**
 * The results for `--report-json` (spec upstream-beta-canary, decision 4): e2e.yml's Beta mode
 * puts the failures into suite-results.json. Failed means what exitCode counts as failed.
 */
export function reportJson(results: Result[]): {
  passed: number;
  failed: Array<{ name: string; status: Status; error: string }>;
  pending: Array<{ name: string; reason: string }>;
} {
  return {
    passed: results.filter((r) => r.status === "pass").length,
    failed: results
      .filter((r) => r.status === "fail" || r.status === "timeout" || r.status === "skipped")
      .map((r) => ({ name: r.name, status: r.status, error: r.error ?? r.status })),
    pending: results
      .filter((r) => r.status === "pending")
      .map((r) => ({ name: r.name, reason: r.error ?? "" })),
  };
}

/** GitHub Actions workflow commands: an error per failure, a notice per pending scenario. */
export function githubAnnotations(results: Result[]) {
  const clean = (s: string) => s.replace(/\r?\n/g, " ");
  return results.flatMap((r) => {
    if (r.status === "pending") {
      return [
        `::notice title=e2e pending::${r.name} is pending, not run and not passed: ${clean(r.error ?? "")}`,
      ];
    }
    if (r.status === "pass") return [];
    return [`::error title=e2e ${r.name}::${clean(r.error ?? r.status)}`];
  });
}

/**
 * Issue #901: GitHub annotations for the warm-up start before the first scenario. An error for a
 * warm-up that failed (the first line of its report: the rest is in the log), and a warning for
 * one slower than SLOW_LAUNCH_MS, so a cold start that grows shows before it fails anything.
 */
export function warmUpAnnotations({
  error,
  warmUp,
}: {
  error?: string | null;
  warmUp?: { slow: boolean; line: string } | null;
}): string[] {
  if (error) return [`::error title=e2e warm-up::${error.split(/\r?\n/)[0]}`];
  if (warmUp?.slow) return [`::warning title=e2e warm-up::${warmUp.line}`];
  return [];
}
