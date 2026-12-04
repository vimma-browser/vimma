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
  { file: "e2e.yml", job: "mochitest", skip: "job", checks: ["mochitest (artifact build)"] },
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
 * The jobs a heavy required check needs, which do its work (issue #2005: the Linux suites run as
 * parallel jobs under the aggregate "mochitest (artifact build)"). Each skips a draft under the
 * same `if:` as the check it feeds, so the two skip together and the check reports success.
 */
const FEEDS: { file: string; job: string; feeds: string }[] = [
  { file: "e2e.yml", job: "suites", feeds: "mochitest" },
];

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

  it("the jobs a required check needs skip a draft under that check's own if:", () => {
    for (const feed of FEEDS) {
      const all = jobs(read(feed.file)) as Map<string, Job>;
      const job = all.get(feed.job) as Job;
      const check = all.get(feed.feeds) as Job;
      expect(check.needs, feed.job).toContain(feed.job);
      // the check also runs on a cancelled run (always()), so that it fails there
      expect(condition(job.if), feed.job).toBe(
        condition(check.if).replace(/^always\(\)/, "!cancelled()"),
      );
      expect(condition(job.if).endsWith(` && ${RUNS}`), feed.job).toBe(true);
      for (const name of checkNames(job)) expect(REQUIRED, name).not.toContain(name);
    }
  });

  it("each runs on every pull request push and when a draft is marked ready", () => {
    for (const heavy of HEAVY) {
      const on = parseWorkflow(read(heavy.file)).on as { pull_request: { types: string[] } };
      expect(on.pull_request.types, heavy.file).toEqual(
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
        if (FEEDS.some((f) => f.file === file && f.job === id)) continue;
        expect(JSON.stringify(job), `${file} ${id}`).not.toContain("pull_request.draft");
      }
    }
  });
});
