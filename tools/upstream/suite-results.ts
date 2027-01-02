#!/usr/bin/env node
/**
 * suite-results.json for e2e.yml's Beta mode (spec upstream-beta-canary, decision 4). In Beta
 * mode the checks and suites run with continue-on-error, so every one of them runs; this records
 * what each step did and what failed, for the Beta canary's issue.
 *
 * The Linux suites run as parallel jobs (issue #2005): four mochitest shards and one job for the
 * e2e scenarios, the site gate and the agent bench. Each job hands over its part, a folder with
 * its steps context (steps.json) and its mochitest TBPL log or e2e report; the aggregate job
 * "mochitest (artifact build)" combines them into one suite-results.json:
 *
 *   node tools/upstream/suite-results.ts --version 159.0b1 --out suite-results.json \
 *     --part mochitest=parts/suite-part-mochitest-1 ... --part e2e=parts/suite-part-e2e
 *
 * The mochitest failures are the `TEST-UNEXPECTED-* | test | message` lines of the TBPL log
 * mozlog writes for --log-tbpl (testing/mozbase/mozlog/mozlog/formatters/tbplformatter.py; mach
 * prints its own format to the console, without them); the e2e failures come
 * from the harness's --report-json. A missing log or report is recorded, not an error: the step
 * that writes it may not have run, and a job that was cancelled or timed out hands over nothing.
 * Prints a summary; exits 1 when any step did not succeed, so the run shows the failure after
 * every suite has reported, 2 on usage errors.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The step ids e2e.yml gives the build, the checks and the suites, in order. */
export const STEPS = [
  "brandings",
  "import",
  "branding",
  "upstream-prefs",
  "artifact-build",
  "mochitest",
  "e2e",
  "sites-offline",
  "agent-bench",
  "startup-bench",
];

/** The build and check steps every Linux job runs before its suites. */
const SHARED = ["brandings", "import", "branding", "upstream-prefs", "artifact-build"];

/** The steps each kind of part runs: the shared ones, then its suites. */
export const PART_STEPS = {
  mochitest: [...SHARED, "mochitest"],
  e2e: [...SHARED, "e2e", "sites-offline", "agent-bench", "startup-bench"],
};

export type Kind = keyof typeof PART_STEPS;

/**
 * Worst first when parts disagree. "not run": a job runs every step of its part unless an earlier
 * step failed, so one it skipped, or never reached, did not run there (the canary reports it,
 * while it leaves "skipped" out). "missing": a part that should have run the step handed nothing
 * over (its job was cancelled or timed out). "skipped" is left only for a step no part runs. An
 * outcome GitHub may add later ranks as a failure.
 */
const RANK: Record<string, number> = {
  cancelled: 4,
  "not run": 3,
  missing: 2,
  skipped: 1,
  success: 0,
};
const rank = (outcome: string) => RANK[outcome] ?? 5;

export type MochitestFailure = { status: string; test: string; message: string };
export type E2eReport = {
  passed: number;
  failed: Array<{ name: string; status: string; error: string }>;
  pending: Array<{ name: string; reason: string }>;
};

// eslint-disable-next-line no-control-regex -- a log copied from a terminal carries colour escapes
const ANSI = /\u001b\[[0-9;]*m/g;
const UNEXPECTED = /(TEST-UNEXPECTED-[A-Z-]+) \| (.+?) \| (.*)$/;

/**
 * @param log a mochitest run's TBPL log
 * @returns each unexpected result once, in order
 */
export function mochitestFailures(log: string): MochitestFailure[] {
  const seen = new Map<string, MochitestFailure>();
  for (const raw of log.split("\n")) {
    const m = UNEXPECTED.exec(raw.replace(ANSI, ""));
    if (!m) continue;
    const failure = { status: m[1] ?? "", test: (m[2] ?? "").trim(), message: (m[3] ?? "").trim() };
    const key = `${failure.status}|${failure.test}|${failure.message}`;
    if (!seen.has(key)) seen.set(key, failure);
  }
  return [...seen.values()];
}

export type Part = {
  kind: Kind;
  /** the part's folder, for the summary */
  name: string;
  /** GitHub's steps context of the part's job (a step that did not run is not in it); null when
   * the job handed nothing over */
  steps: Record<string, { outcome?: string | null }> | null;
  mochitestLog: string | null;
  e2eReport: E2eReport | null;
};

/**
 * One outcome per step: the worst among the parts that run it. A shared step counts only the
 * parts that handed something over (the others ran it too); a suite step counts every part of its
 * kind, a missing one as "missing".
 */
function combinedOutcome(id: string, parts: Part[]): string {
  const outcomes: string[] = [];
  for (const part of parts) {
    if (!PART_STEPS[part.kind].includes(id)) continue;
    if (part.steps === null) {
      if (!SHARED.includes(id)) outcomes.push("missing");
      continue;
    }
    const outcome = part.steps[id]?.outcome || "skipped";
    outcomes.push(outcome === "skipped" ? "not run" : outcome);
  }
  if (!outcomes.length) return "skipped";
  return outcomes.reduce((worst, o) => (rank(o) > rank(worst) ? o : worst));
}

/** @returns the e2e parts' reports as one, or null when none wrote a report */
function combinedReport(parts: Part[]): E2eReport | null {
  const reports = parts.flatMap((p) => (p.e2eReport ? [p.e2eReport] : []));
  if (reports.length <= 1) return reports[0] ?? null;
  return {
    passed: reports.reduce((n, r) => n + r.passed, 0),
    failed: reports.flatMap((r) => r.failed),
    pending: reports.flatMap((r) => r.pending),
  };
}

export function suiteResults({ version, parts }: { version: string; parts: Part[] }) {
  const outcomes: Record<string, string> = {};
  for (const id of STEPS) outcomes[id] = combinedOutcome(id, parts);
  const shards = parts.filter((p) => p.kind === "mochitest");
  const logs = shards.flatMap((p) => (p.mochitestLog === null ? [] : [p.mochitestLog]));
  return {
    version,
    ok: Object.values(outcomes).every((o) => o === "success"),
    steps: outcomes,
    mochitest: {
      // every shard's log, or the count of unexpected results would cover only some of them
      log: shards.length > 0 && logs.length === shards.length,
      failures: mochitestFailures(logs.join("\n")),
    },
    e2e: combinedReport(parts),
  };
}

function usage(message: string) {
  process.stderr.write(`suite-results: ${message}\n`);
  return 2;
}

const readIf = (path: string): string | null =>
  existsSync(path) ? readFileSync(path, "utf8") : null;

/** @param spec `kind=folder` @returns the part, or an error message */
function readPart(spec: string): Part | string {
  const at = spec.indexOf("=");
  const kind = spec.slice(0, at);
  const dir = spec.slice(at + 1);
  if (at < 1 || !dir || !Object.hasOwn(PART_STEPS, kind)) {
    return `--part ${spec}: expected ${Object.keys(PART_STEPS).join(" or ")}=<folder>`;
  }
  const stepsText = readIf(`${dir}/steps.json`);
  let steps = null;
  if (stepsText !== null) {
    try {
      steps = JSON.parse(stepsText);
    } catch (e) {
      return `${dir}/steps.json is not JSON: ${(e as Error).message}`;
    }
  }
  const reportText = readIf(`${dir}/e2e-report.json`);
  let e2eReport: E2eReport | null = null;
  try {
    e2eReport = reportText === null ? null : JSON.parse(reportText);
  } catch (e) {
    process.stderr.write(
      `suite-results: ${dir}/e2e-report.json is not JSON: ${(e as Error).message}\n`,
    );
  }
  return {
    kind: kind as Kind,
    name: basename(dir),
    steps,
    mochitestLog: readIf(`${dir}/mochitest.tbpl.log`),
    e2eReport,
  };
}

function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        version: { type: "string" },
        part: { type: "string", multiple: true },
        out: { type: "string" },
      },
    }));
  } catch (e) {
    return usage((e as Error).message);
  }
  const { version, out } = values;
  if (!version || !out || !values.part?.length) {
    return usage("--version, --out and at least one --part are required");
  }
  const parts: Part[] = [];
  for (const spec of values.part) {
    const part = readPart(spec);
    if (typeof part === "string") return usage(part);
    parts.push(part);
  }
  const results = suiteResults({ version, parts });
  writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);

  console.log(`Firefox ${version}: ${results.ok ? "every step succeeded" : "failures"}`);
  for (const p of parts) {
    if (p.steps === null) console.log(`  ${p.name}: nothing handed over (its job did not finish)`);
  }
  const e2eReport = results.e2e;
  for (const [id, outcome] of Object.entries(results.steps)) {
    let extra = "";
    if (id === "mochitest") {
      extra = results.mochitest.log
        ? `, ${results.mochitest.failures.length} unexpected`
        : ", no log";
    }
    if (id === "e2e") extra = e2eReport ? `, ${e2eReport.failed.length} failed` : ", no report";
    console.log(`  ${id}: ${outcome}${extra}`);
  }
  for (const f of results.mochitest.failures) console.log(`${f.status} | ${f.test} | ${f.message}`);
  for (const f of e2eReport?.failed ?? []) console.log(`e2e ${f.status} | ${f.name} | ${f.error}`);
  return results.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
