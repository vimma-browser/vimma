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
 * The baseline is the commit baseline.json pins, or --base <commit>, built once in a lane of its
 * own (base.ts) and reused; --base-build <dir> takes a build that exists instead, such as another
 * lane's. With --base HEAD both sides launch the lane's build, which measures the tool's own noise.
 *
 * Usage: npm run startup-bench -- [--base <commit> | --base-build <dir>]
 *   [--cases warm,fresh,restore-30,cache-dropped] [--pairs 20] [--json out.json]
 *   [--check | --report-only]
 *
 * Runs under its own Xvfb from :100 up (or DISPLAY when that is one from :100 up), with
 * throwaway profiles and HOME under one temporary folder, all removed at the end, also after an
 * error or an interrupt; it never reads an installed Vimma, its profile or a running Vimma.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { displayMode, findBuild, startXvfb } from "../e2e/launcher.ts";
import { buildAt, checkoutOf, ensureBaseLane, firefoxVersionOf, readBaseline } from "./base.ts";
import { READY_FILE } from "./base.ts";
import { CASES, isCase, prepareCase } from "./cases.ts";
import { killAll, launch } from "./launch.ts";
import { schedule } from "./order.ts";
import { formatTable, lossFailures, regressions, toJson } from "./report.ts";
import type { Build } from "../e2e/launcher.ts";
import type { CaseName, PreparedCase } from "./cases.ts";
import type { Side } from "./order.ts";
import type { BenchRun, CaseRun, Sample } from "./report.ts";

export const DEFAULT_PAIRS = 20;

export interface Options {
  /** The baseline commit; null: the one baseline.json pins. */
  base: string | null;
  /** A build that exists to measure against instead of building the baseline commit. */
  baseBuild: string | null;
  cases: CaseName[];
  pairs: number;
  json: string | null;
  /** "check": exit 1 on a regression; "report-only": name it and exit 0; null: no gate. */
  gate: "check" | "report-only" | null;
}

export function parseArgs(argv: readonly string[]): Options {
  const o: Options = {
    base: null,
    baseBuild: null,
    cases: [...CASES],
    pairs: DEFAULT_PAIRS,
    json: null,
    gate: null,
  };
  const value = (i: number, flag: string) => {
    const v = argv[i];
    if (v === undefined || v.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--base") o.base = value(++i, a);
    else if (a === "--base-build") o.baseBuild = value(++i, a);
    else if (a === "--check" || a === "--report-only") {
      const gate = a === "--check" ? "check" : "report-only";
      if (o.gate && o.gate !== gate)
        throw new UsageError("--check and --report-only exclude each other");
      o.gate = gate;
    } else if (a === "--json") o.json = value(++i, a);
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
  if (o.base !== null && o.baseBuild !== null) {
    throw new UsageError("--base and --base-build exclude each other");
  }
  return o;
}

class UsageError extends Error {}

export interface RunRequest {
  head: string;
  /** The baseline's commit, or "unknown" for a --base-build outside a checkout. */
  base: string;
  /** The baseline side's build; null: the lane's own, as the baseline is HEAD. */
  baseBuild: Build | null;
  cases: CaseName[];
  pairs: number;
}

/** What the baseline side launches: a lane built for a commit, or a build that exists. */
export type BaseTarget = { kind: "lane"; commit: string } | { kind: "dir"; dir: string };

export interface Deps {
  log: (line: string) => void;
  error: (line: string) => void;
  /** The full commit id `ref` names, or null when it names none. */
  resolveCommit: (ref: string) => string | null;
  /** The commit baseline.json pins. */
  baseline: () => string;
  /** The Firefox version a commit builds on (its surfer.json), or null. */
  firefoxVersion: (commit: string) => string | null;
  /** The baseline's build, and the commit it was built from when that is known. */
  prepareBase: (target: BaseTarget) => Promise<{ build: Build; commit: string | null }>;
  /**
   * Writes HEAD's sources into the git-ignored copies the lane's build loads (sync-core and
   * sync-browser), as npm start and npm run mochitest do; throws when they cannot be written.
   */
  syncHead: () => Promise<void> | void;
  run: (request: RunRequest) => Promise<BenchRun>;
}

/**
 * @returns the exit code: 0; 1 when a case lost too many pairs, or with --check regressed; 2 on
 *   a usage error; 3 when the run could not start (the baseline's build included); 128 and the
 *   signal's number after an interrupt
 */
export async function main(argv: readonly string[], deps: Deps): Promise<number> {
  let options: Options;
  let head: string | null;
  let base: string | null = null;
  try {
    options = parseArgs(argv);
    head = deps.resolveCommit("HEAD");
    if (!head) throw new UsageError("no HEAD commit");
    if (options.baseBuild === null) {
      const ref = options.base ?? deps.baseline();
      base = deps.resolveCommit(ref);
      if (!base) throw new UsageError(`unknown commit "${ref}"`);
      // Decision 3: only Vimma's code may differ between the sides, and a lane copies the main
      // checkout's engine, which is HEAD's Firefox.
      const theirs = deps.firefoxVersion(base);
      const ours = deps.firefoxVersion(head);
      if (base !== head && theirs !== ours) {
        throw new UsageError(
          `the baseline ${base.slice(0, 12)} builds on Firefox ${theirs ?? "unknown"} and HEAD on ` +
            `${ours ?? "unknown"}: both sides must run the same Firefox. Move ` +
            "tools/startup-bench/baseline.json past the Firefox update, or pass --base-build",
        );
      }
    }
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    deps.error(`startup-bench: ${e.message}`);
    return 2;
  }
  let run: BenchRun;
  try {
    // Without it the run measures whatever erased/ and core/ last received, such as the code
    // before a local edit or revert.
    await deps.syncHead();
    let baseBuild: Build | null = null;
    if (options.baseBuild !== null) {
      const got = await deps.prepareBase({ kind: "dir", dir: options.baseBuild });
      baseBuild = got.build;
      base = got.commit ?? "unknown";
    } else if (base !== head) {
      baseBuild = (await deps.prepareBase({ kind: "lane", commit: base as string })).build;
    }
    run = await deps.run({
      head,
      base: base as string,
      baseBuild,
      cases: options.cases,
      pairs: options.pairs,
    });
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
  if (options.gate === null) return failures.length ? 1 : 0;
  const regressed = regressions(run);
  if (options.gate === "report-only") {
    deps.log(["", "past the threshold:", ...(regressed.length ? regressed : ["none"])].join("\n"));
    return failures.length ? 1 : 0;
  }
  for (const r of regressed) deps.error(`startup-bench: regression: ${r}`);
  return failures.length || regressed.length ? 1 : 0;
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
  const builds: Record<Side, Build> = { head: build, base: request.baseBuild ?? build };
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
        const ready = await prepareCase(name, { build: builds[side], display, root: dir }).catch(
          (e) => {
            check();
            throw e;
          },
        );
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
        const r = await launch({ build: builds[side], display, profile: prep.profile() });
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
      baseBuild: builds.base.binary,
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

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

const git = (args: string[], cwd?: string) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** The real prepareBase of Deps: a lane for the commit (base.ts), or the build at a folder. */
async function prepareBase(target: BaseTarget): Promise<{ build: Build; commit: string | null }> {
  if (target.kind === "dir") {
    const build = buildAt(target.dir, isFile);
    const checkout = checkoutOf(build.binary, existsSync);
    let commit: string | null = null;
    try {
      if (checkout) commit = git(["rev-parse", "HEAD"], checkout);
    } catch {
      // a checkout whose git cannot answer: the table says "unknown"
    }
    return { build, commit };
  }
  const mainCheckout = /^worktree (.+)$/m.exec(git(["worktree", "list", "--porcelain"]))?.[1];
  if (!mainCheckout) throw new Error("no main checkout in git worktree list");
  const build = ensureBaseLane(mainCheckout, target.commit, {
    exists: existsSync,
    isFile,
    headOf: (dir) => {
      try {
        return git(["rev-parse", "HEAD"], dir);
      } catch {
        return null;
      }
    },
    // Build output goes to stderr, so the table on stdout stays the command's only output there.
    run: (cmd, args, cwd) => {
      execFileSync(cmd, args, { cwd, stdio: ["ignore", 2, 2] });
    },
    markReady: (dir) => writeFileSync(join(dir, READY_FILE), `${target.commit}\n`),
    log: (line) => console.error(line),
  });
  return { build, commit: target.commit };
}

const REPO = fileURLToPath(new URL("../../", import.meta.url));

/** The real syncHead of Deps. Loaded on use, as sync-browser.ts loads amaro. */
async function syncHead(): Promise<void> {
  const { syncSources } = await import("../sync-browser.ts");
  syncSources(REPO, findBuild({ artifact: true }).binary);
}

const BASELINE_JSON = fileURLToPath(new URL("baseline.json", import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), {
    log: (s) => console.log(s),
    error: (s) => console.error(s),
    resolveCommit,
    baseline: () => readBaseline(readFileSync(BASELINE_JSON, "utf8")),
    firefoxVersion: (commit) => {
      try {
        return firefoxVersionOf(git(["show", `${commit}:surfer.json`]));
      } catch {
        return null;
      }
    },
    prepareBase,
    syncHead,
    run: runBench,
  });
}
