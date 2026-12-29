#!/usr/bin/env node
/**
 * Startup benchmark (docs/specs/startup-benchmark.md, issue #2739): launches Vimma as a user
 * starts it and measures how long the window takes to appear, in pairs of launches of the
 * working tree's build and the baseline's, and prints one row a case and metric: both medians,
 * the paired change and its 95 % interval (stats.ts).
 *
 * Why pairs and not a recorded number: a recorded number carries the recording machine's speed
 * and load, and GitHub's hosted runners differ by more than 10 % from job to job on unchanged code
 * (tools/bench/bench.ts, issue #342). Two launches seconds apart share all of that.
 *
 * This version measures the tool's own noise: both sides launch the lane's build (`--base HEAD`),
 * each with its own profiles. The baseline commit's build, baseline.json and --check follow
 * (the spec's Delivery section).
 *
 * Usage: npm run startup-bench -- [--base HEAD] [--cases warm] [--pairs 20] [--json out.json]
 *
 * Runs under its own Xvfb from :100 up (or DISPLAY when that is one from :100 up), with
 * throwaway profiles and HOME under one temporary folder, all removed at the end, also after an
 * error or an interrupt; it never reads an installed Vimma, its profile or a running Vimma.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { displayMode, findBuild, startXvfb } from "../e2e/launcher.ts";
import { CASES, isCase, prepareCase } from "./cases.ts";
import { killAll, launch } from "./launch.ts";
import { schedule } from "./order.ts";
import { formatTable, lossFailures, toJson } from "./report.ts";
import type { CaseName, PreparedCase } from "./cases.ts";
import type { Side } from "./order.ts";
import type { BenchRun, CaseRun, Sample } from "./report.ts";

export const DEFAULT_PAIRS = 20;

export interface Options {
  base: string;
  cases: CaseName[];
  pairs: number;
  json: string | null;
}

export function parseArgs(argv: readonly string[]): Options {
  const o: Options = { base: "HEAD", cases: ["warm"], pairs: DEFAULT_PAIRS, json: null };
  const value = (i: number, flag: string) => {
    const v = argv[i];
    if (v === undefined || v.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--base") o.base = value(++i, a);
    else if (a === "--json") o.json = value(++i, a);
    else if (a === "--pairs") {
      const n = Number(value(++i, a));
      if (!Number.isInteger(n) || n < 1)
        throw new UsageError("--pairs takes a whole number from 1");
      o.pairs = n;
    } else if (a === "--cases") {
      const names = value(++i, a)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const n of names) {
        if (!isCase(n)) throw new UsageError(`unknown case "${n}"; the cases: ${CASES.join(", ")}`);
      }
      o.cases = [...new Set(names)] as CaseName[];
      if (o.cases.length === 0) throw new UsageError("--cases names no case");
    } else throw new UsageError(`unknown option ${a}`);
  }
  return o;
}

class UsageError extends Error {}

export interface RunRequest {
  head: string;
  base: string;
  cases: CaseName[];
  pairs: number;
}

export interface Deps {
  log: (line: string) => void;
  error: (line: string) => void;
  /** The full commit id `ref` names, or null when it names none. */
  resolveCommit: (ref: string) => string | null;
  run: (request: RunRequest) => Promise<BenchRun>;
}

/**
 * @returns the exit code: 0; 1 when a case lost too many pairs; 2 on a usage error; 3 when the
 *   run could not start; 128 and the signal's number after an interrupt
 */
export async function main(argv: readonly string[], deps: Deps): Promise<number> {
  let options: Options;
  let head: string | null;
  let base: string | null;
  try {
    options = parseArgs(argv);
    head = deps.resolveCommit("HEAD");
    if (!head) throw new UsageError("no HEAD commit");
    base = deps.resolveCommit(options.base);
    if (!base) throw new UsageError(`unknown commit "${options.base}"`);
    if (base !== head) {
      throw new UsageError(
        `--base ${options.base} is not HEAD: building another commit's chrome comes with the ` +
          "baseline build; this version measures its own noise with --base HEAD",
      );
    }
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    deps.error(`startup-bench: ${e.message}`);
    return 2;
  }
  let run: BenchRun;
  try {
    run = await deps.run({ head, base, cases: options.cases, pairs: options.pairs });
  } catch (e) {
    if (e instanceof Interrupted) {
      deps.error("startup-bench: interrupted; every browser it started has exited");
      return e.code;
    }
    // A run that could not start (no build, no Xvfb, a case's profile that would not start)
    deps.error(`startup-bench: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
  deps.log(formatTable(run));
  if (options.json) writeFileSync(options.json, `${JSON.stringify(toJson(run), null, 2)}\n`);
  const failures = lossFailures(run);
  for (const f of failures) deps.error(`startup-bench: ${f}`);
  return failures.length ? 1 : 0;
}

/** Why a launch's reading cannot count, or null. */
function unusable(sample: Sample | null, error: string | null, expectedTabs: number) {
  if (error || !sample) return error ?? "no reading";
  if (sample.tabs !== expectedTabs) return `restored ${sample.tabs} tabs, not ${expectedTabs}`;
  return null;
}

/** A run ended by a signal; main exits with the shell's code for it. */
export class Interrupted extends Error {
  readonly code: number;
  constructor(code: number) {
    super("interrupted");
    this.code = code;
  }
}

/** The signals that end a run, with the exit code each gives (128 + its number). */
const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/** Launches the pairs of every case in schedule order; the real `run` of Deps. */
async function runBench(request: RunRequest): Promise<BenchRun> {
  const build = findBuild({ artifact: true });
  const mode = displayMode({ xvfb: false });
  if (mode === "headless") throw new Error("startup-bench runs on Linux under X only");
  // A signal only kills the browsers and stops further launches; the loop then ends and the
  // finally below removes the profiles and Xvfb once, after the last launch has returned.
  let interrupted: number | null = null;
  const onSignal = (signal: NodeJS.Signals) => {
    interrupted ??= SIGNALS[signal as keyof typeof SIGNALS];
    void killAll();
  };
  for (const signal of Object.keys(SIGNALS)) process.on(signal, onSignal);
  let xvfb: Awaited<ReturnType<typeof startXvfb>> | null = null;
  let root: string | null = null;
  try {
    xvfb = mode === "xvfb" ? await startXvfb({ width: 1280, height: 800 }) : null;
    const display = xvfb ? xvfb.display : (process.env.DISPLAY as string);
    root = mkdtempSync(join(tmpdir(), "vimma-startup-bench-"));
    const check = () => {
      if (interrupted !== null) throw new Interrupted(interrupted);
    };
    const prepared = new Map<string, PreparedCase>();
    for (const name of request.cases) {
      for (const side of ["head", "base"] as const) {
        check();
        const dir = mkdtempSync(join(root, `${side}-`));
        const ready = await prepareCase(name, { build, display, root: dir }).catch((e) => {
          check();
          throw e;
        });
        prepared.set(`${name}/${side}`, ready);
      }
    }
    const runs = new Map<string, CaseRun>(
      request.cases.map((name) => [name, { name, attempted: 0, pairs: [], errors: [] }]),
    );
    for (const slot of schedule(request.cases, request.pairs)) {
      check();
      const c = runs.get(slot.case) as CaseRun;
      c.attempted++;
      const order: Side[] = slot.first === "head" ? ["head", "base"] : ["base", "head"];
      const got: Partial<Record<Side, Sample>> = {};
      const problems: string[] = [];
      for (const side of order) {
        const prep = prepared.get(`${slot.case}/${side}`) as PreparedCase;
        const r = await launch({ build, display, profile: prep.profile() });
        check();
        const why = unusable(r.sample, r.error, prep.expectedTabs);
        if (why) problems.push(`${side}: ${why}`);
        else got[side] = r.sample as Sample;
      }
      if (got.head && got.base) {
        c.pairs.push({ pair: slot.pair, first: slot.first, head: got.head, base: got.base });
      } else c.errors.push(`pair ${slot.pair}: ${problems.join("; ")}`);
      process.stderr.write(".");
    }
    process.stderr.write("\n");
    return {
      head: request.head,
      base: request.base,
      build: build.binary,
      machine: `${cpus()[0]?.model ?? "unknown"} x${cpus().length} | node ${process.versions.node}`,
      pairs: request.pairs,
      cases: [...runs.values()],
    };
  } finally {
    await killAll();
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    await xvfb?.stop();
    for (const signal of Object.keys(SIGNALS)) process.off(signal, onSignal);
  }
}

function resolveCommit(ref: string): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), {
    log: (s) => console.log(s),
    error: (s) => console.error(s),
    resolveCommit,
    run: runBench,
  });
}
