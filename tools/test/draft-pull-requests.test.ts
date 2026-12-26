import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { jobs, parseWorkflow } from "./workflow-runners.ts";
import type { Job, Step } from "./workflow-types.ts";

// Issue #443: release-please opens its release pull request as a draft, and the heavy required
// checks (the artifact build with the mochitests, Semgrep, CodeQL) skip a draft pull request, so
// the rebuilds after each merge to main cost minutes instead of a full run each. Marking the pull
// request ready for review runs them once (docs/runbook/ci-draft-pull-requests.md, "Draft pull
// requests"). Every required check still reports on a draft, and CodeQL uploads no results for one,
// so the ruleset's code scanning rule keeps the pull request blocked until the run after "ready for
// review".
const ROOT = new URL("../../", import.meta.url);
const dir = new URL(".github/workflows/", ROOT);
const read = (name: string) => readFileSync(new URL(name, dir), "utf8");

/** The `main` ruleset's required checks (ruleset 24842084, rule required_status_checks). */
const REQUIRED = [
  "lint, typecheck, test, commitlint, licences",
  "semgrep (javascript, typescript, rust, secrets, github-actions)",
  "CodeQL (javascript-typescript)",
  "CodeQL (rust)",
  "mochitest (artifact build)",
  "Mozilla release key unchanged or approved",
];

/**
 * When a draft skips: only on `opened` and `synchronize`, the two events that bring a new head,
 * which has no earlier run, so no real result is replaced by a skipped success. `reopened` and
 * `ready_for_review` on a draft, and a re-run of such a run, run everything: converting a pull
 * request to a draft and reopening it must not turn a failed check green on the same head. On an
 * event that is not a pull request, `github.event.pull_request` is null and everything runs.
 */
const SKIP =
  "github.event.pull_request.draft == true && " +
  "(github.event.action == 'opened' || github.event.action == 'synchronize')";
const RUNS = `!(${SKIP})`;

/**
 * The jobs that skip a draft, with how: `job` skips the whole job by its `if:` (a skipped job
 * reports success under its name), `steps` skips every step and lets the job report success.
 * A matrix job must use `steps`: skipped by its own `if:`, it reports one check named with the
 * unexpanded `${{ matrix.language }}`, and the required names would never report.
 */
const HEAVY: { file: string; job: string; skip: "job" | "steps"; checks: string[] }[] = [
  {
    file: "semgrep.yml",
    job: "scan",
    skip: "job",
    checks: ["semgrep (javascript, typescript, rust, secrets, github-actions)"],
  },
  {
    file: "codeql.yml",
    job: "analyze",
    skip: "steps",
    checks: ["CodeQL (javascript-typescript)", "CodeQL (rust)"],
  },
];

/**
 * Issue #2005: the Linux suites run as the jobs of `suites`, which skip a draft, under the
 * aggregate required check "mochitest (artifact build)", which does not. GitHub creates a job's
 * check only once the jobs it needs end, so a skipped success of the draft run would stay the
 * head's newest result for the 13 to 16 minutes the suites take after "ready for review". The
 * aggregate runs on a draft instead and fails, which a draft cannot be merged with anyway.
 */
const SUITES = { file: "e2e.yml", job: "suites", check: "mochitest" };

/**
 * @returns the check names the job reports
 */
function checkNames(job: Job): string[] {
  const name = String(job.name ?? "");
  const m = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/.exec(name);
  if (!m?.[1]) return [name];
  const key = m[1];
  const matrix = job.strategy?.matrix;
  const include = matrix?.include;
  const values = Array.isArray(include)
    ? include.map((e: Record<string, unknown>) => e[key])
    : matrix?.[key];
  if (!Array.isArray(values)) throw new Error(`job ${name}: matrix.${key} is not a list`);
  return values.map((v) => name.replace(m[0], String(v)));
}

const condition = (cond: unknown) => String(cond ?? "").replace(/^\$\{\{\s*|\s*\}\}$/g, "");

describe("draft pull requests", () => {
  it("release-please opens the release pull request as a draft", () => {
    const config = JSON.parse(readFileSync(new URL("release-please-config.json", ROOT), "utf8"));
    expect(config["draft-pull-request"]).toBe(true);
  });

  it("every required check is reported by exactly one job", () => {
    const reported: string[] = [];
    for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
      for (const job of (jobs(read(file)) as Map<string, Job>).values()) {
        reported.push(...checkNames(job).filter((n) => REQUIRED.includes(n)));
      }
    }
    expect(reported.sort()).toEqual([...REQUIRED].sort());
  });

  it("the mochitests, Semgrep and CodeQL skip a draft and still report their required checks", () => {
    for (const heavy of HEAVY) skipsDraft(heavy);
  });

  function skipsDraft(heavy: (typeof HEAVY)[number]) {
    const job = jobs(read(heavy.file)).get(heavy.job) as Job;
    expect(checkNames(job)).toEqual(heavy.checks);
    const steps = job.steps as Step[];
    if (heavy.skip === "job") {
      expect(job.strategy, "a matrix job skipped by its if: reports no required name").toBe(
        undefined,
      );
      expect(condition(job.if).endsWith(` && ${RUNS}`), condition(job.if)).toBe(true);
      for (const step of steps) expect(String(step.if ?? "")).not.toContain("draft");
    } else {
      expect(String(job.if ?? "")).not.toContain("draft");
      // Every step skips on a draft except the notice that says why, which runs only there.
      const notice = steps.filter((s) => condition(s.if) === SKIP);
      expect(notice).toHaveLength(1);
      expect(String(notice[0]?.run)).toContain("::notice::");
      for (const step of steps.filter((s) => !notice.includes(s))) {
        expect(condition(step.if), String(step.uses ?? step.name)).toBe(RUNS);
      }
    }
  }

  it("the Linux suites skip a draft; their required check runs on one and fails", () => {
    const all = jobs(read(SUITES.file)) as Map<string, Job>;
    const suites = all.get(SUITES.job) as Job;
    const check = all.get(SUITES.check) as Job;
    expect(checkNames(check)).toEqual(["mochitest (artifact build)"]);
    expect(check.needs).toContain(SUITES.job);
    expect(condition(suites.if).endsWith(` && ${RUNS}`), condition(suites.if)).toBe(true);
    for (const name of checkNames(suites)) expect(REQUIRED, name).not.toContain(name);
    expect(JSON.stringify(check)).not.toContain("draft ==");
    const result = (check.steps as Step[])[0] as Step;
    expect(result.env).toEqual({ RESULT: "${{ needs.suites.result }}" });
    expect(String(result.run)).toContain("exit 1");
  });

  it("each runs on every pull request push and when a draft is marked ready", () => {
    for (const file of [...HEAVY.map((h) => h.file), SUITES.file]) {
      const on = parseWorkflow(read(file)).on as { pull_request: { types: string[] } };
      expect(on.pull_request.types, file).toEqual(
        expect.arrayContaining(["opened", "synchronize", "reopened", "ready_for_review"]),
      );
    }
  });

  it("CodeQL still uploads an analysis for every pull request that is not a draft", () => {
    const job = jobs(read("codeql.yml")).get("analyze") as Job;
    const uses = (job.steps as Step[]).map((s) => [String(s.uses ?? ""), condition(s.if)]);

    expect(uses).toEqual(
      expect.arrayContaining([
        [expect.stringMatching(/^github\/codeql-action\/init@/), RUNS],
        [expect.stringMatching(/^github\/codeql-action\/analyze@/), RUNS],
      ]),
    );
    expect(Object.keys(parseWorkflow(read("codeql.yml")).on ?? {})).toEqual(
      expect.arrayContaining(["push", "pull_request"]),
    );
  });

  it("no other job reads the draft flag, so the cheap required checks run on drafts", () => {
    for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
      for (const [id, job] of jobs(read(file))) {
        if (HEAVY.some((h) => h.file === file && h.job === id)) continue;
        if (file === SUITES.file && id === SUITES.job) continue;
        expect(JSON.stringify(job), `${file} ${id}`).not.toContain("pull_request.draft");
      }
    }
  });
});
