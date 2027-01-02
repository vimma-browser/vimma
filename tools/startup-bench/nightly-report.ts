#!/usr/bin/env node
/**
 * The nightly startup benchmark's report (docs/specs/startup-benchmark.md, behaviours 8 and 10):
 * from one run's JSON (startup-bench.ts --json), the Markdown the workflow shows as its summary
 * and the issue job posts, and the run's status.
 *
 * Usage: node tools/startup-bench/nightly-report.ts --json <run.json>
 *   --gate check|report-only --run-url <url> --out <dir>
 *
 * Writes <dir>/report.md and <dir>/status: `regressed` (a metric past its threshold),
 * `incomplete` (a case lost more than one pair in ten, and nothing regressed) or `clean`.
 * The commits it lists run from the last successful run of startup-bench.yml on main (asked of
 * gh, which needs GH_TOKEN with actions: read) to the measured head (asked of git, in a checkout
 * with the history). In the workflow a run fails when it regressed or lost pairs, so the last
 * successful run is the last one without a regression.
 *
 * Runs on Node's standard library only, so the workflow needs no npm install for it.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatTable, lossFailures, regressions } from "./report.ts";
import type { BenchRun } from "./report.ts";

export type Status = "regressed" | "incomplete" | "clean";
export type Gate = "check" | "report-only";

export interface Commit {
  sha: string;
  subject: string;
}

/** The last run of the workflow on main that succeeded: its head and its page. */
export interface LastGood {
  sha: string;
  url: string;
}

export interface ReportInput {
  run: BenchRun;
  gate: Gate;
  runUrl: string;
  lastGood: LastGood | null;
  /** From lastGood's head to the run's head, newest first; null: they could not be listed. */
  commits: Commit[] | null;
}

/** The most commits an issue lists, so that its body stays far below GitHub's 65536 characters. */
export const MAX_COMMITS = 100;

/**
 * A regression counts even when another case lost pairs, since its own pairs agree; a run that
 * lost pairs and regressed nothing says nothing either way (behaviour 5).
 */
export function runStatus(run: BenchRun): Status {
  if (regressions(run).length) return "regressed";
  if (lossFailures(run).length) return "incomplete";
  return "clean";
}

const short = (sha: string) => sha.slice(0, 12);

/** The longest line a report keeps, so that a body stays far below GitHub's 65536 characters. */
export const MAX_LINE = 300;

/** One line of at most MAX_LINE characters: a launch error can span lines. */
function oneLine(text: string): string {
  const flat = text.replace(/\s*\r?\n\s*/g, " ");
  return flat.length > MAX_LINE ? `${flat.slice(0, MAX_LINE - 1)}…` : flat;
}

/**
 * A code block whose fence is longer than any run of backticks in it, so that no line inside
 * can end it early and let the rest render as Markdown.
 */
function codeBlock(lines: readonly string[]): string[] {
  const longest = Math.max(0, ...lines.flatMap((l) => (l.match(/`+/g) ?? []).map((m) => m.length)));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [`${fence}text`, ...lines, fence];
}

/**
 * The report. Everything taken from commit messages sits in a code block, where GitHub neither
 * notifies an `@name` nor links a `#number`: a nightly issue must not ping the authors of
 * `build(deps): bump @types/node` or cross-reference every pull request it lists.
 */
export function renderReport(input: ReportInput): string {
  const { gate, runUrl, lastGood, commits } = input;
  const run: BenchRun = {
    ...input.run,
    cases: input.run.cases.map((c) => ({ ...c, errors: c.errors.map(oneLine) })),
  };
  const status = runStatus(run);
  const regressed = regressions(run);
  const lost = lossFailures(run);
  const heading = {
    regressed: `${regressed.length} ${regressed.length === 1 ? "metric" : "metrics"} past the threshold`,
    incomplete: "incomplete: a case lost more than one pair in ten",
    clean: "no metric past its threshold",
  }[status];
  const out = [
    `## Startup benchmark: ${heading}`,
    "",
    `Head \`${short(run.head)}\` against the baseline \`${short(run.base)}\` ` +
      `(tools/startup-bench/baseline.json), ${run.pairs} pairs a case.`,
  ];
  if (gate === "report-only") {
    out.push(
      "",
      "Report only: no issue is opened or closed until the thresholds are set from the nightly " +
        "runs' spread (docs/specs/startup-benchmark.md, decision 11).",
    );
  }
  if (regressed.length) out.push("", "Past the threshold:", "", ...regressed.map((r) => `- ${r}`));
  if (lost.length) out.push("", "Lost pairs:", "", ...lost.map((l) => `- ${l}`));
  out.push("", ...codeBlock(formatTable(run).split("\n")), "");
  // While the gate is report-only a run past a threshold still succeeds (decision 11).
  const since =
    gate === "check"
      ? "Commits since the last run without a regression"
      : "Commits since the last successful run";
  if (!lastGood) {
    out.push(
      gate === "check"
        ? "Commits: No earlier run completed without a regression."
        : "Commits: No earlier successful run.",
    );
  } else if (commits === null) {
    out.push(`${since} (\`${short(lastGood.sha)}\`, ` + `${lastGood.url}): could not be listed.`);
  } else if (commits.length === 0) {
    out.push(`${since} (${lastGood.url}): none: the same commit.`);
  } else {
    const shown = commits.slice(0, MAX_COMMITS);
    const more = commits.length - shown.length;
    out.push(
      `${since} (\`${short(lastGood.sha)}\`, ` + `${lastGood.url}), newest first:`,
      "",
      ...codeBlock([
        ...shown.map((c) => oneLine(`${short(c.sha)} ${c.subject}`)),
        ...(more > 0 ? [`and ${more} more`] : []),
      ]),
    );
  }
  out.push("", `Run: ${runUrl}`, "");
  return out.join("\n");
}

export interface ReportDeps {
  lastGood: () => LastGood | null;
  commits: (from: string, to: string) => Commit[] | null;
  error: (line: string) => void;
}

class UsageError extends Error {}

function parseArgs(argv: readonly string[]) {
  const got: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] as string;
    const value = argv[i + 1];
    if (!["--json", "--gate", "--run-url", "--out"].includes(flag))
      throw new UsageError(`unknown option ${flag}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    got[flag.slice(2)] = value;
  }
  for (const need of ["json", "gate", "run-url", "out"]) {
    if (!got[need]) throw new UsageError(`--${need} is required`);
  }
  if (got.gate !== "check" && got.gate !== "report-only")
    throw new UsageError(`--gate is check or report-only, not ${got.gate}`);
  return got as { json: string; gate: Gate; "run-url": string; out: string };
}

/** @returns 0 when the report was written; 2 on a usage error or a JSON it cannot read */
export async function main(argv: readonly string[], deps: ReportDeps): Promise<number> {
  let args: ReturnType<typeof parseArgs>;
  let run: BenchRun;
  try {
    args = parseArgs(argv);
    try {
      run = JSON.parse(readFileSync(args.json, "utf8")) as BenchRun;
    } catch (e) {
      throw new UsageError(`cannot read ${args.json}: ${e instanceof Error ? e.message : e}`);
    }
    if (typeof run?.head !== "string" || !Array.isArray(run.cases))
      throw new UsageError(`${args.json} is not a startup-bench run`);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    deps.error(`nightly-report: ${e.message}`);
    return 2;
  }
  const lastGood = deps.lastGood();
  const commits = lastGood ? deps.commits(lastGood.sha, run.head) : null;
  const report = renderReport({ run, gate: args.gate, runUrl: args["run-url"], lastGood, commits });
  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, "report.md"), report);
  writeFileSync(join(args.out, "status"), `${runStatus(run)}\n`);
  return 0;
}

/** The real lastGood of ReportDeps: null when gh has no such run or cannot answer. */
function lastGoodRun(): LastGood | null {
  try {
    const text = execFileSync(
      "gh",
      [
        "run",
        "list",
        "--workflow",
        "startup-bench.yml",
        "--branch",
        "main",
        "--status",
        "success",
        "--limit",
        "1",
        "--json",
        "headSha,url",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    );
    const [first] = JSON.parse(text) as Array<{ headSha?: unknown; url?: unknown }>;
    if (typeof first?.headSha !== "string" || !/^[0-9a-f]{40}$/.test(first.headSha)) return null;
    return { sha: first.headSha, url: typeof first.url === "string" ? first.url : "" };
  } catch (e) {
    console.error(`nightly-report: gh run list: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** The real commits of ReportDeps, first parent only: main's squash merges, one a pull request. */
function commitsBetween(from: string, to: string): Commit[] | null {
  try {
    const text = execFileSync(
      "git",
      ["log", "--first-parent", "--format=%H %s", `${from}..${to}`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    );
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => ({ sha: line.slice(0, 40), subject: line.slice(41) }));
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), {
    lastGood: lastGoodRun,
    commits: commitsBetween,
    error: (line) => console.error(line),
  });
}
