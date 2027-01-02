import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./temp-dir.ts";
import { DEFAULT_BUDGET_MS } from "../e2e/runner.ts";
import { jobs } from "./workflow-runners.ts";
import type { Job, Step } from "./workflow-types.ts";

// The Linux suites in e2e.yml (issue #2005, docs/runbook/ci-pr-mochitests.md). As one job they
// took 47.7 of its 50 minutes in December 2026, the mochitests alone growing about 0.75 min a day.
// They now run as parallel jobs: four mochitest shards, split by file on the measured times as
// the macOS shards are (tools/mochitest-shards.ts), and one job for the e2e harness tests, the
// scenarios, the site gate and the agent bench. The required check keeps its name: an aggregate
// job "mochitest (artifact build)" needs them all, so ruleset "main" does not change.
const TEXT = readFileSync(new URL("../../.github/workflows/e2e.yml", import.meta.url), "utf8");
const REQUIRED = "mochitest (artifact build)";
// A shard: about 3 min of setup (npm ci, vimma-ctl, the Firefox source, the artifact build) plus
// a quarter of the slowest measured mochitests, 57.8 min over the three shards of #2782's runs
// of 30 December 2026, when shard 2 of three reached the 25-minute limit.
const SHARD_MINUTES = 3 + 57.8 / 4;

const ALL = jobs(TEXT) as Map<string, Job>;
const all = () => ALL;
const suites = () => all().get("suites") ?? {};
const aggregate = () => all().get("mochitest") ?? {};
const include = () =>
  ((suites().strategy?.matrix ?? {}) as { include?: Record<string, unknown>[] }).include ?? [];
const steps = (job: Job) => job.steps ?? [];
/** @returns the step whose `run:` contains text */
const runStep = (job: Job, text: string): Step => {
  const found = steps(job).find((s) => String(s.run ?? "").includes(text));
  if (!found) throw new Error(`no step runs ${text}`);
  return found;
};
const byId = (job: Job, id: string): Step => {
  const found = steps(job).find((s) => s.id === id);
  if (!found) throw new Error(`no step ${id}`);
  return found;
};

/** @returns the exit status and output of a step's script under bash -e */
function runScript(script: string, env: Record<string, string>) {
  return spawnSync("bash", ["-e", "-c", script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
  });
}

describe("the Linux suites in e2e.yml", () => {
  it("run as four mochitest shards and one e2e job, each to the end even when another fails", () => {
    const strategy = (suites().strategy ?? {}) as Record<string, unknown>;
    expect(strategy["fail-fast"]).toBe(false);
    expect(include()).toEqual([
      {
        part: "mochitest-1",
        shard: 1,
        name: "mochitest (artifact build, Linux, shard 1/4)",
        timeout: 25,
      },
      {
        part: "mochitest-2",
        shard: 2,
        name: "mochitest (artifact build, Linux, shard 2/4)",
        timeout: 25,
      },
      {
        part: "mochitest-3",
        shard: 3,
        name: "mochitest (artifact build, Linux, shard 3/4)",
        timeout: 25,
      },
      {
        part: "mochitest-4",
        shard: 4,
        name: "mochitest (artifact build, Linux, shard 4/4)",
        timeout: 25,
      },
      { part: "e2e", name: "e2e scenarios (artifact build, Linux)", timeout: 30 },
    ]);
    expect(suites().name).toBe("${{ matrix.name }}");
    expect(suites()["runs-on"]).toBe("ubuntu-24.04");
  });

  // The same split as macOS, so an order dependency a shard's file list exposes shows on both.
  it("split the files as the macOS shards do", () => {
    const mac = (all().get("mochitest-macos")?.strategy?.matrix ?? {}) as { shard?: number[] };
    const shards = include().filter((e) => e.part !== "e2e");
    expect(shards.map((e) => e.shard)).toEqual(mac.shard);
    const mochitest = runStep(suites(), "npm run mochitest");
    expect(mochitest.if).toBe("matrix.part != 'e2e'");
    expect(mochitest.env).toEqual({
      BETA: "${{ steps.mode.outputs.beta }}",
      SHARD: "${{ matrix.shard }}",
    });
    expect(mochitest.run).toContain(`"--shard=$SHARD/${shards.length}"`);
    expect(mochitest.run).not.toContain("tests/browser/");
  });

  it("run the e2e harness tests, scenarios, site gate, agent bench and startup bench in the e2e job only", () => {
    for (const text of [
      "vitest run tools/e2e/",
      "getent",
      "npm run e2e --",
      "npm run sites --",
      "npm run agent-bench --",
      "vitest run tools/startup-bench/test/launch.test.ts",
      "npm run startup-bench --",
    ]) {
      expect(runStep(suites(), text).if, text).toBe("matrix.part == 'e2e'");
    }
    for (const name of ["site-compat-offline", "e2e-output"]) {
      const upload = steps(suites()).find((s) => s.with?.name === name);
      expect(String(upload?.if), name).toMatch(/^matrix\.part == 'e2e' && \(failure\(\) \|\| /);
    }
  });

  // docs/specs/startup-benchmark.md, decision 9: proves the launcher against this build, without
  // the launch tests skipping for want of their switch, and gates nothing on one pair's numbers.
  it("smoke-test the startup benchmark: its launch tests, and one warm pair against HEAD", () => {
    const step = runStep(suites(), "npm run startup-bench --");
    expect(step.id).toBe("startup-bench");
    expect(step.env).toMatchObject({ VIMMA_STARTUP_BENCH_LAUNCH: "1" });
    expect(step.run).toContain("vitest run tools/startup-bench/test/launch.test.ts");
    expect(step.run).toContain("npm run startup-bench -- --cases warm --pairs 1 --base HEAD");
    expect(step.run).not.toMatch(/--check|--report-only/);
  });

  it("build vimma-ctl in every job: the mochitests require it (VIMMA_REQUIRE_CTL)", () => {
    const build = runStep(suites(), "cargo build --locked");
    expect(build.if).toBeUndefined();
  });

  it("stop each mochitest shard at about 1.5 times a shard's measured run", () => {
    expect(suites()["timeout-minutes"]).toBe("${{ matrix.timeout }}");
    const shards = include().filter((e) => String(e.part).startsWith("mochitest-"));
    expect(shards).toHaveLength(4);
    for (const e of shards) {
      expect(e.timeout, String(e.name)).toBeGreaterThanOrEqual(SHARD_MINUTES * 1.4);
      expect(e.timeout, String(e.name)).toBeLessThanOrEqual(SHARD_MINUTES * 1.7);
    }
  });

  // The scenarios' budget (tools/e2e/runner.ts) plus the rest of the job: about 3 min of setup,
  // the e2e harness tests, the site gate, the agent bench and the startup bench's smoke run, which
  // took about 4 min beside the scenarios. 10 min for them leaves the budget the job's to spend,
  // so a suite that runs out of budget still fails with its own report, not the job's timeout.
  it("stop the e2e job only after the scenarios' whole budget and the rest of the job", () => {
    const e2e = include().find((e) => e.part === "e2e");
    expect(e2e?.timeout).toBeGreaterThanOrEqual(DEFAULT_BUDGET_MS / 60_000 + 10);
  });

  it("report no check under the required name themselves", () => {
    for (const e of include()) expect(e.name).not.toBe(REQUIRED);
  });
});

describe("the required check, mochitest (artifact build)", () => {
  // A skipped required check counts as passed, and GitHub creates the aggregate's check only once
  // the suites end, 13 to 16 minutes after a run starts. So the aggregate skips only where the
  // suites can never run (a change that cannot reach the browser). On a draft it runs and fails,
  // so that after "ready for review" the head shows a failure, not a skipped pass, until the
  // suites end. On a cancelled run of the pinned version (a pull request's, or a manual run that
  // GitHub also records on the branch's head) it still runs and fails; on a cancelled run of
  // another version (the upstream autopilot, the canary) it does not run, so that their callers
  // still read the run as cancelled.
  it("needs every Linux suite job, and skips only where they cannot run", () => {
    expect(aggregate().name).toBe(REQUIRED);
    expect(aggregate().needs).toEqual(["changes", "suites"]);
    expect(suites().needs).toBe("changes");
    const gate = "needs.changes.outputs.browser-tests != 'false'";
    const draft =
      "!(github.event.pull_request.draft == true && " +
      "(github.event.action == 'opened' || github.event.action == 'synchronize'))";
    expect(suites().if).toBe(
      `\${{ !startsWith(github.ref, 'refs/tags/') && !cancelled() && ${gate} && ${draft} }}`,
    );
    expect(aggregate().if).toBe(
      `\${{ !startsWith(github.ref, 'refs/tags/') && ((inputs.firefox-version == '' && always()) || !cancelled()) && ${gate} }}`,
    );
    expect(aggregate().strategy).toBeUndefined();
  });

  it("fails unless every suite job succeeded", () => {
    const check = runStep(aggregate(), "RESULT");
    expect(check.env).toEqual({ RESULT: "${{ needs.suites.result }}" });
    // every step of a job skipped, it concludes success: this one runs on a cancelled run too
    expect(check.if).toBe("always()");
    expect(steps(aggregate())[0]).toBe(check);
    expect(runScript(String(check.run), { RESULT: "success" }).status).toBe(0);
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      const r = runScript(String(check.run), { RESULT: result });
      expect(r.status, result).toBe(1);
      expect(r.stdout, result).toContain("::error::");
    }
    // on a draft, the failure says how to run the suites
    expect(runScript(String(check.run), { RESULT: "skipped" }).stdout).toContain(
      "mark it ready for review",
    );
  });

  it("runs no browser and holds no write permission", () => {
    expect(aggregate()["runs-on"]).toBe("ubuntu-latest");
    expect(aggregate()["timeout-minutes"]).toBeLessThanOrEqual(10);
    expect(aggregate().permissions).toBeUndefined();
    for (const s of steps(aggregate())) {
      expect(String(s.run ?? "")).not.toMatch(/npm (ci|run|test)|mach|artifact-build/);
    }
  });
});

// Spec upstream-beta-canary, decision 4: one suite-results.json for the canary, combined from the
// jobs' parts (tools/upstream/suite-results.ts).
describe("Beta mode across the Linux suite jobs", () => {
  const BETA = "!cancelled() && steps.mode.outputs.beta == 'true'";
  const AGGREGATE_BETA = "!cancelled() && needs.suites.outputs.beta == 'true'";

  it("each job hands over its steps, log and report as suite-part-<part>", () => {
    const handover = runStep(suites(), "steps.json");
    expect(handover.if).toBe(BETA);
    expect(handover.env).toEqual({ STEPS: "${{ toJSON(steps) }}", PART: "${{ matrix.part }}" });
    const upload = steps(suites()).find((s) => s.with?.name === "suite-part-${{ matrix.part }}");
    expect(upload?.if).toBe(BETA);
    // the folder above the part's own, so each artifact holds suite-part-<part>/ at its root
    expect(upload?.with?.path).toBe("${{ runner.temp }}/suite-parts/");
    expect(steps(suites()).indexOf(handover)).toBeLessThan(steps(suites()).indexOf(upload ?? {}));
    expect(suites().outputs).toEqual({ beta: "${{ steps.mode.outputs.beta }}" });

    const dir = tempDir("e2e-handover-");
    writeFileSync(join(dir, "mochitest.tbpl.log"), "TEST-PASS | a.js | ok\n");
    const r = runScript(String(handover.run), {
      RUNNER_TEMP: dir,
      STEPS: '{"import":{}}',
      PART: "mochitest-2",
    });
    expect(r.status, r.stderr).toBe(0);
    const part = join(dir, "suite-parts/suite-part-mochitest-2");
    expect(JSON.parse(readFileSync(join(part, "steps.json"), "utf8"))).toEqual({ import: {} });
    expect(readFileSync(join(part, "mochitest.tbpl.log"), "utf8")).toContain("a.js");
    expect(existsSync(join(part, "e2e-report.json"))).toBe(false);
  });

  it("the aggregate combines one part per suite job, then uploads suite-results as before", () => {
    const download = steps(aggregate()).find((s) =>
      String(s.uses ?? "").startsWith("actions/download-artifact@"),
    );
    expect(download?.if).toBe(AGGREGATE_BETA);
    // merged: download-artifact puts a lone artifact's files straight into path, without its
    // name's folder, so each artifact carries its own suite-part-<part>/ folder instead
    expect(download?.with).toEqual({
      pattern: "suite-part-*",
      path: "${{ runner.temp }}/parts",
      "merge-multiple": true,
    });

    const write = byId(aggregate(), "suite-results");
    expect(write.if).toBe(AGGREGATE_BETA);
    const tmp = tempDir("e2e-combine-");
    const record = join(tmp, "argv");
    writeFileSync(join(tmp, "node"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${record}"\nexit 0\n`, {
      mode: 0o755,
    });
    const r = runScript(String(write.run), {
      PATH: `${tmp}:${process.env.PATH}`,
      RUNNER_TEMP: "/t",
      VERSION: "159.0b1",
    });
    expect(r.status, r.stderr).toBe(0);
    const parts = readFileSync(record, "utf8")
      .trim()
      .split("\n")
      .flatMap((a, i, argv) => (argv[i - 1] === "--part" ? [a] : []));
    expect(parts).toEqual(
      include().map((e) => {
        const kind = e.part === "e2e" ? "e2e" : "mochitest";
        return `${kind}=/t/parts/suite-part-${String(e.part)}`;
      }),
    );

    const upload = steps(aggregate()).find((s) => s.with?.name === "suite-results");
    expect(upload?.if).toBe(AGGREGATE_BETA);
    expect(upload?.with?.path).toBe(
      "${{ runner.temp }}/suite-results.json\n${{ runner.temp }}/e2e-report.json\n",
    );
  });

  it("the aggregate checks out only tools/upstream, without credentials", () => {
    const checkout = steps(aggregate()).find((s) =>
      String(s.uses ?? "").startsWith("actions/checkout@"),
    );
    expect(checkout?.if).toBe(AGGREGATE_BETA);
    expect(checkout?.with).toEqual({
      "persist-credentials": false,
      "sparse-checkout": "tools/upstream",
    });
  });
});
