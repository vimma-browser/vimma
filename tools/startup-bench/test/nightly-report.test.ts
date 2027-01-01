import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { main, renderReport, runStatus } from "../nightly-report.ts";
import type { ReportDeps } from "../nightly-report.ts";
import { toJson } from "../report.ts";
import type { BenchRun, Sample } from "../report.ts";

// docs/specs/startup-benchmark.md, behaviours 8 and 10: the report the nightly workflow writes
// from a run's JSON, which its summary shows and its issue job posts.

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const GOOD = "c".repeat(40);
const RUN_URL = "https://github.com/vimma-browser/vimma/actions/runs/1";

const sample = (over: Partial<Sample> = {}): Sample => ({
  main: 40,
  createTopLevelWindow: 300,
  firstPaint2: 1180,
  delayedStartupFinished: 1500,
  sessionRestored: 1600,
  vimmaScript: 110,
  vimmaModules: 299,
  tabs: 1,
  loadedTabs: 1,
  contentProcesses: 3,
  ...over,
});

/** @param slower how much slower HEAD's vimma.js is; @param lost pairs lost of 10 */
function fakeRun({ slower = 0, lost = 0 } = {}): BenchRun {
  const pairs = 10;
  return {
    head: HEAD,
    base: BASE,
    build: "/w/head/engine/obj-artifact/dist/bin/vimma",
    baseBuild: "/w/base/engine/obj-artifact/dist/bin/vimma",
    machine: "runner x4 | node 22",
    pairs,
    cases: [
      {
        name: "warm",
        attempted: pairs,
        pairs: Array.from({ length: pairs - lost }, (_, i) => ({
          pair: i,
          first: i % 2 ? "base" : "head",
          head: sample({ firstPaint2: 1180 + i, vimmaScript: (110 + i) * (1 + slower) }),
          base: sample({ firstPaint2: 1180 + i, vimmaScript: 110 + i }),
        })),
        errors: Array.from({ length: lost }, (_, i) => `pair ${i}: head: read timeout`),
      },
    ],
  };
}

describe("the nightly report", () => {
  it("a_run_past_a_threshold_is_regressed_one_that_lost_pairs_is_incomplete", () => {
    expect(runStatus(fakeRun())).toBe("clean");
    expect(runStatus(fakeRun({ slower: 0.3 }))).toBe("regressed");
    expect(runStatus(fakeRun({ lost: 3 }))).toBe("incomplete");
    // A regression is reported even when another case lost pairs: its pairs still agree.
    expect(runStatus(fakeRun({ slower: 0.3, lost: 2 }))).toBe("regressed");
  });

  it("the_report_holds_the_table_the_baseline_and_the_commits_since_the_last_good_run", () => {
    const text = renderReport({
      run: fakeRun({ slower: 0.3 }),
      gate: "check",
      runUrl: RUN_URL,
      lastGood: { sha: GOOD, url: "https://github.com/vimma-browser/vimma/actions/runs/0" },
      commits: [
        { sha: "d".repeat(40), subject: "feat(ui): something (#12)" },
        { sha: "e".repeat(40), subject: "build(deps): bump @types/node (#13)" },
      ],
    });
    expect(text).toContain("warm vimmaScript: +30.0 %");
    expect(text).toMatch(/case +metric +head +base +change/);
    expect(text).toContain(`\`${BASE.slice(0, 12)}\``);
    expect(text).toContain("tools/startup-bench/baseline.json");
    expect(text).toContain(`\`${GOOD.slice(0, 12)}\``);
    expect(text).toContain(`${"d".repeat(12)} feat(ui): something (#12)`);
    expect(text).toContain(RUN_URL);
  });

  it("commit_subjects_mention_nobody_and_link_no_issue", () => {
    const text = renderReport({
      run: fakeRun({ slower: 0.3 }),
      gate: "check",
      runUrl: RUN_URL,
      lastGood: { sha: GOOD, url: RUN_URL },
      commits: [{ sha: "e".repeat(40), subject: "build(deps): bump @types/node (#13)" }],
    });
    // Outside a code block, "@types" would notify an account and "#13" would link the issue.
    const outside = text.replace(/```text\n[\s\S]*?\n```/g, "");
    expect(outside).not.toContain("@types");
    expect(outside).not.toContain("#13");
    expect(text).toContain("@types/node (#13)");
  });

  it("a_long_subject_or_error_is_cut_and_no_line_can_end_a_code_block", () => {
    const run = fakeRun({ slower: 0.3, lost: 1 });
    (run.cases[0] as { errors: string[] }).errors = [
      `pair 9: head: ${"x".repeat(2000)}\n\`\`\`\n@someone #13 ${"y".repeat(50)}`,
    ];
    const text = renderReport({
      run,
      gate: "check",
      runUrl: RUN_URL,
      lastGood: { sha: GOOD, url: RUN_URL },
      commits: [{ sha: "e".repeat(40), subject: `fix: ${"z".repeat(5000)}` }],
    });
    for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(400);
    // Every block's fence is longer than any run of backticks inside it.
    const outside = text.replace(/(`{3,})text\n[\s\S]*?\n\1(?!`)/g, "");
    expect(outside).not.toContain("@someone");
    expect(outside).not.toContain("#13");
  });

  it("a_report_only_run_lists_commits_since_the_last_successful_run", () => {
    const text = renderReport({
      run: fakeRun(),
      gate: "report-only",
      runUrl: RUN_URL,
      lastGood: { sha: GOOD, url: RUN_URL },
      commits: [{ sha: "d".repeat(40), subject: "fix: one" }],
    });
    expect(text).toContain("Commits since the last successful run");
    expect(text).not.toContain("without a regression");
  });

  it("a_long_commit_list_is_cut_and_says_how_many_more", () => {
    const commits = Array.from({ length: 130 }, (_, i) => ({
      sha: i.toString(16).padStart(40, "0"),
      subject: `fix: change ${i}`,
    }));
    const text = renderReport({
      run: fakeRun({ slower: 0.3 }),
      gate: "check",
      runUrl: RUN_URL,
      lastGood: { sha: GOOD, url: RUN_URL },
      commits,
    });
    expect(text).toContain("fix: change 99\n");
    expect(text).not.toContain("fix: change 100\n");
    expect(text).toContain("and 30 more");
  });

  it("without_an_earlier_good_run_or_a_commit_list_it_says_so", () => {
    const none = renderReport({
      run: fakeRun(),
      gate: "check",
      runUrl: RUN_URL,
      lastGood: null,
      commits: null,
    });
    expect(none).toContain("No earlier run completed without a regression");
    expect(
      renderReport({
        run: fakeRun(),
        gate: "report-only",
        runUrl: RUN_URL,
        lastGood: null,
        commits: null,
      }),
    ).toContain("No earlier successful run");
    const same = renderReport({
      run: fakeRun(),
      gate: "report-only",
      runUrl: RUN_URL,
      lastGood: { sha: HEAD, url: RUN_URL },
      commits: [],
    });
    expect(same).toContain("none: the same commit");
  });

  it("a_report_only_run_says_that_no_issue_is_opened", () => {
    const text = renderReport({
      run: fakeRun({ slower: 0.3 }),
      gate: "report-only",
      runUrl: RUN_URL,
      lastGood: null,
      commits: null,
    });
    expect(text).toMatch(/report only/i);
    expect(text).toContain("no issue");
    expect(text).toContain("warm vimmaScript: +30.0 %");
  });
});

describe("the nightly report's command line", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  function deps(over: Partial<ReportDeps> = {}): ReportDeps & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      lastGood: () => {
        calls.push("lastGood");
        return { sha: GOOD, url: RUN_URL };
      },
      commits: (from, to) => {
        calls.push(`commits ${from.slice(0, 1)}..${to.slice(0, 1)}`);
        return [{ sha: "d".repeat(40), subject: "fix: one" }];
      },
      error: (line) => calls.push(`error ${line}`),
      ...over,
    };
  }

  it("writes_the_report_and_its_status_from_the_run_json", async () => {
    dir = mkdtempSync(join(tmpdir(), "nightly-report-"));
    const json = join(dir, "run.json");
    writeFileSync(json, JSON.stringify(toJson(fakeRun({ slower: 0.3 }))));
    const d = deps();
    const code = await main(
      ["--json", json, "--gate", "report-only", "--run-url", RUN_URL, "--out", dir],
      d,
    );
    expect(code).toBe(0);
    expect(readFileSync(join(dir, "status"), "utf8")).toBe("regressed\n");
    expect(readFileSync(join(dir, "report.md"), "utf8")).toContain("warm vimmaScript: +30.0 %");
    expect(d.calls).toEqual(["lastGood", "commits c..a"]);
  });

  it("a_missing_or_broken_json_or_gate_is_refused", async () => {
    dir = mkdtempSync(join(tmpdir(), "nightly-report-"));
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{");
    const args = (json: string, gate = "check") => [
      "--json",
      json,
      "--gate",
      gate,
      "--run-url",
      RUN_URL,
      "--out",
      dir as string,
    ];
    expect(await main(args(join(dir, "none.json")), deps())).toBe(2);
    expect(await main(args(broken), deps())).toBe(2);
    const json = join(dir, "run.json");
    writeFileSync(json, JSON.stringify(toJson(fakeRun())));
    expect(await main(args(json, "sometimes"), deps())).toBe(2);
  });

  it("asks_gh_for_the_last_successful_run_on_main_and_git_for_the_commits", () => {
    // The real command, with a fake gh on PATH and a repository of three commits.
    dir = mkdtempSync(join(tmpdir(), "nightly-report-"));
    const repo = join(dir, "repo");
    const git = (...a: string[]) =>
      execFileSync("git", a, {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
        },
      }).trim();
    execFileSync("git", ["init", "-q", repo]);
    git("commit", "-q", "--allow-empty", "-m", "chore: the good one");
    const good = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "feat: after it");
    git("commit", "-q", "--allow-empty", "-m", "fix: and @someone's (#7)");
    const head = git("rev-parse", "HEAD");
    const bin = join(dir, "bin");
    execFileSync("mkdir", [bin]);
    const log = join(dir, "gh.log");
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n` +
        `printf '[{"headSha":"${good}","url":"https://example.invalid/runs/9"}]\\n'\n`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    const run = { ...fakeRun(), head };
    const json = join(dir, "run.json");
    writeFileSync(json, JSON.stringify(toJson(run)));
    const out = join(dir, "out");
    const script = fileURLToPath(new URL("../nightly-report.ts", import.meta.url));
    execFileSync(
      process.execPath,
      [script, "--json", json, "--gate", "report-only", "--run-url", RUN_URL, "--out", out],
      { cwd: repo, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    );
    const asked = readFileSync(log, "utf8");
    expect(asked).toContain("run list --workflow startup-bench.yml --branch main");
    expect(asked).toContain("--status success");
    const report = readFileSync(join(out, "report.md"), "utf8");
    expect(report).toContain(`${head.slice(0, 12)} fix: and @someone's (#7)`);
    expect(report).toContain("feat: after it");
    expect(report).not.toContain("chore: the good one");
    expect(readFileSync(join(out, "status"), "utf8")).toBe("clean\n");
  });
});
