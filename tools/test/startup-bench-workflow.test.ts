import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jobs } from "./workflow-runners.ts";
import { runJobs } from "./workflow-if.ts";
import { tempDir } from "./temp-dir.ts";
import type { Job, Step } from "./workflow-types.ts";

// docs/specs/startup-benchmark.md, behaviours 8 and 10, decision 8: startup-bench.yml measures
// every night in a job that can write nothing, and a second job, the only one with an issue
// token, keeps the one startup-regression issue. Until the thresholds are set (delivery 5) the
// measurement runs with --report-only, and that job does not start.
const TEXT = readFileSync(
  new URL("../../.github/workflows/startup-bench.yml", import.meta.url),
  "utf8",
);
const JOBS = jobs(TEXT) as Map<string, Job>;

const job = (id: string): Job => {
  const j = JOBS.get(id);
  if (!j) throw new Error(`no job ${id}`);
  return j;
};
const steps = (id: string): Step[] => (job(id).steps ?? []) as Step[];
const step = (id: string, name: RegExp): Step => {
  const s = steps(id).find((x) => name.test(String(x.name ?? "")));
  if (!s) throw new Error(`no step ${name} in ${id}`);
  return s;
};

const MAIN = { event_name: "schedule", ref: "refs/heads/main", repository: "vimma-browser/vimma" };

/** The jobs that start for one run, with the measuring job's outputs. */
function started(outputs: Record<string, string>, github: Record<string, string> = MAIN) {
  const ran = runJobs(JOBS as Map<string, Record<string, unknown>>, {
    github,
    vars: {},
    outputs: { measure: outputs },
  });
  return [...ran].filter(([, j]) => j.result !== "skipped").map(([id]) => id);
}

describe("startup-bench workflow", () => {
  it("runs every night and by hand, never on pull requests or pushes", () => {
    expect(TEXT).toMatch(/^ {4}- cron: "\d+ \d+ \* \* \*"/m);
    expect(TEXT).toMatch(/^ {2}workflow_dispatch:/m);
    expect(TEXT).not.toMatch(/^ {2}(pull_request\w*|push):/m);
    // Not at nightly.yml's time, so the two never wait for each other's runners.
    const nightly = readFileSync(
      new URL("../../.github/workflows/nightly.yml", import.meta.url),
      "utf8",
    );
    const cron = (t: string) => /- cron: "(\d+ \d+) /.exec(t)?.[1];
    expect(cron(TEXT)).not.toBe(cron(nightly));
  });

  it("the_measuring_job_has_no_secret_and_cannot_write", () => {
    expect(TEXT).toMatch(/^permissions: \{\}$/m);
    expect(TEXT).not.toContain("secrets.");
    expect(job("measure").permissions).toEqual({ contents: "read", actions: "read" });
    for (const s of steps("measure").filter((x) =>
      String(x.uses ?? "").startsWith("actions/checkout"),
    ))
      expect((s.with as Record<string, unknown>)["persist-credentials"]).toBe(false);
    // The token reaches only the step that asks which run was the last good one.
    const withToken = steps("measure").filter((s) => JSON.stringify(s.env ?? {}).includes("token"));
    expect(withToken.map((s) => s.name)).toEqual([expect.stringMatching(/^Report/)]);
  });

  it("measures the baseline's own build, on the same Firefox, with every case", () => {
    const run = String(step("measure", /^Startup benchmark/).run);
    expect(run).toMatch(/npm run startup-bench -- "--\$GATE" --base-build "\$RUNNER_TEMP\/base"/);
    expect(run).toContain("--json");
    expect(run).not.toContain("--cases");
    expect(run).not.toContain("--pairs");
    const firefox = String(step("measure", /same Firefox/).run);
    expect(firefox).toContain("tools/startup-bench/baseline.json");
    expect(firefox).toMatch(/surfer\.json/);
    expect(firefox).toContain("exit 1");
    // The commit reaches git's arguments: a full id only, before any use.
    expect(firefox).toMatch(/\[\[ \$commit =~ \^\[0-9a-f\]\{40\}\$ \]\]/);
    expect(firefox.indexOf("=~")).toBeLessThan(firefox.indexOf("git show"));
    const base = step("measure", /^Check out the baseline/);
    expect(base.run).toMatch(/git worktree add --detach "\$RUNNER_TEMP\/base" "\$COMMIT"/);
    expect(base.env).toEqual({ COMMIT: "${{ steps.baseline.outputs.commit }}" });
  });

  it("a_report_only_run_opens_no_issue", () => {
    expect(job("measure").env).toMatchObject({ GATE: "report-only" });
    expect(job("measure").outputs).toMatchObject({ gate: "${{ env.GATE }}" });
    expect(started({ gate: "report-only", status: "regressed" })).toEqual(["measure"]);
    expect(started({ gate: "check", status: "regressed" })).toEqual(["measure", "report"]);
    // A run on another branch, or one that measured nothing, leaves the issue alone.
    expect(
      started({ gate: "check", status: "regressed" }, { ...MAIN, ref: "refs/heads/other" }),
    ).toEqual(["measure"]);
    expect(started({ gate: "check", status: "" })).toEqual(["measure"]);
  });

  it("the job holding the issue token runs no repository code", () => {
    expect(job("report").permissions).toEqual({ issues: "write" });
    const text = JSON.stringify(steps("report"));
    expect(text).not.toContain("actions/checkout");
    expect(text).not.toMatch(/\b(node|npm|npx)\b/);
  });

  describe("the_report_opens_updates_and_closes_one_issue", () => {
    const script = String(step("report", /^Issue/).run);

    /** Runs the issue step with a fake gh; @returns the gh commands it ran */
    function issueStepRaw(status: string, openIssue: string, report = "the table\n") {
      const dir = tempDir("startup-bench-workflow-");
      const bin = join(dir, "bin");
      mkdirSync(bin);
      mkdirSync(join(dir, "out"));
      writeFileSync(join(dir, "out/report.md"), report);
      const log = join(dir, "gh.log");
      writeFileSync(
        join(bin, "gh"),
        `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n` +
          `case "$1 $2" in "issue list") printf '%s' '${openIssue}';; esac\n`,
      );
      chmodSync(join(bin, "gh"), 0o755);
      const r = spawnSync("bash", ["-e", "-c", script], {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          STATUS: status,
          RUN_URL: "https://example.invalid/runs/1",
        },
      });
      let ran = "";
      try {
        ran = readFileSync(log, "utf8");
      } catch {
        // gh never ran
      }
      const gh = ran
        .trim()
        .split("\n")
        .filter((l) => l && !l.startsWith("label ") && !l.startsWith("issue list"));
      return { status: r.status, stderr: r.stderr, gh };
    }

    function issueStep(status: string, openIssue: string) {
      const r = issueStepRaw(status, openIssue);
      expect(r.status, r.stderr).toBe(0);
      return r.gh;
    }

    it("a regression opens the issue when none is open", () => {
      expect(issueStep("regressed", "")).toEqual([
        expect.stringMatching(/^issue create --title .* --label startup-regression --body-file /),
      ]);
    });

    it("a regression with the issue open adds a comment", () => {
      expect(issueStep("regressed", "42")).toEqual([
        expect.stringMatching(/^issue comment 42 --body-file /),
      ]);
    });

    it("a run without a regression closes the open issue", () => {
      expect(issueStep("clean", "42")).toEqual([
        expect.stringMatching(/^issue comment 42 --body-file /),
        "issue close 42 --reason completed",
      ]);
      expect(issueStep("clean", "")).toEqual([]);
    });

    it("a report too large to post fails the step and posts nothing", () => {
      const r = issueStepRaw("regressed", "", "x".repeat(70000));
      expect(r.status).not.toBe(0);
      expect(r.gh.filter((l) => /^issue (create|comment|close)/.test(l))).toEqual([]);
    });

    it("a run that lost pairs leaves the issue as it is", () => {
      expect(issueStep("incomplete", "42")).toEqual([]);
      expect(issueStep("incomplete", "")).toEqual([]);
    });

    it("keeps the label and asks only for open issues with it", () => {
      expect(script).toContain("gh label create startup-regression --force");
      expect(script).toMatch(/gh issue list --label startup-regression --state open/);
    });
  });

  it("every action it uses is pinned by a full commit SHA", () => {
    const uses = [...TEXT.matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map((m) => m[1] ?? "");
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });
});
