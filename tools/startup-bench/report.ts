// What a startup benchmark run measured, and the table it prints
// (docs/specs/startup-benchmark.md, behaviours 1 and 4, decision 6).
import { lostTooMany, summarise } from "./stats.ts";
import type { Kind, Summary } from "./stats.ts";
import type { Side } from "./order.ts";

/**
 * The metrics of one launch, in milliseconds since the process started, but for the counts.
 * null: the launch did not record it.
 */
export interface Sample {
  main: number | null;
  createTopLevelWindow: number | null;
  firstPaint2: number | null;
  delayedStartupFinished: number | null;
  sessionRestored: number | null;
  /** vimma.js's own run, from its vimma-script-start mark to its vimma-script-end mark. */
  vimmaScript: number | null;
  /** Vimma's modules loaded when the read ran (Cu.loadedESModules). */
  vimmaModules: number | null;
  /** What the launch restored, so a case that restored something else is seen (behaviour 5). */
  tabs: number;
  loadedTabs: number;
  contentProcesses: number;
}

export type Metric = Exclude<keyof Sample, "tabs" | "loadedTabs" | "contentProcesses">;

/**
 * The compared metrics, in the table's order, with how each is compared. `main` and
 * `createTopLevelWindow` come before any of Vimma's code runs: they are printed as the check
 * that both sides ran on the same machine state (decision 6).
 */
export const METRICS: ReadonlyArray<{ name: Metric; kind: Kind }> = [
  { name: "main", kind: "time" },
  { name: "createTopLevelWindow", kind: "time" },
  { name: "firstPaint2", kind: "time" },
  { name: "delayedStartupFinished", kind: "time" },
  { name: "sessionRestored", kind: "time" },
  { name: "vimmaScript", kind: "time" },
  { name: "vimmaModules", kind: "count" },
];

export interface PairSample {
  pair: number;
  first: Side;
  head: Sample;
  base: Sample;
}

export interface CaseRun {
  name: string;
  /** Pairs launched, lost ones included. */
  attempted: number;
  /** The pairs in which both launches read; only these count. */
  pairs: PairSample[];
  /** One line a lost pair: which side, and why. */
  errors: string[];
}

export interface BenchRun {
  head: string;
  base: string;
  build: string;
  machine: string;
  pairs: number;
  cases: CaseRun[];
}

export function summariseCase(c: CaseRun): Record<Metric, Summary> {
  const out = {} as Record<Metric, Summary>;
  for (const { name, kind } of METRICS) {
    const pairs = c.pairs.flatMap((p) => {
      const head = p.head[name];
      const base = p.base[name];
      return head === null || base === null ? [] : [{ head, base }];
    });
    out[name] = summarise(pairs, kind);
  }
  return out;
}

/** The cases that lost more than one pair in ten, as lines saying so (behaviour 5). */
export function lossFailures(run: BenchRun): string[] {
  return run.cases
    .filter((c) => lostTooMany(c.attempted, c.attempted - c.pairs.length))
    .map(
      (c) =>
        `${c.name}: ${c.attempted - c.pairs.length} of ${c.attempted} pairs lost (more than one in ten)`,
    );
}

const ms = (v: number | null) => (v === null ? "-" : String(Math.round(v)));
const pct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} %`;

function changeText(s: Summary): [string, string] {
  if (s.change === null) return ["-", ""];
  if (s.kind === "count") return [`${s.change >= 0 ? "+" : ""}${s.change}`, ""];
  return [pct(s.change), `[${pct(s.low as number)}, ${pct(s.high as number)}]`];
}

/** The table: one row a case and metric, both medians, the paired change and its interval. */
export function formatTable(run: BenchRun): string {
  const header = ["case", "metric", "head", "base", "change", "95 % interval", "pairs"];
  const rows: string[][] = [header];
  for (const c of run.cases) {
    const summary = summariseCase(c);
    for (const { name } of METRICS) {
      const s = summary[name];
      const [change, interval] = changeText(s);
      rows.push([c.name, name, ms(s.head), ms(s.base), change, interval, String(s.n)]);
    }
  }
  const widths = header.map((_, i) => Math.max(...rows.map((r) => (r[i] as string).length)));
  const lines = rows.map((r) =>
    r
      .map((cell, i) =>
        i >= 2 && i !== 5 ? cell.padStart(widths[i] as number) : cell.padEnd(widths[i] as number),
      )
      .join("  ")
      .trimEnd(),
  );
  const errors = run.cases.flatMap((c) => c.errors.map((e) => `${c.name}: ${e}`));
  const notes = [
    `head ${run.head.slice(0, 12)}, base ${run.base.slice(0, 12)}, ${run.pairs} pairs a case`,
    `build ${run.build}`,
    `machine ${run.machine}`,
  ];
  return [...lines, "", ...notes, ...(errors.length ? ["", "lost pairs:", ...errors] : [])].join(
    "\n",
  );
}

/** The JSON a run saves: every sample, the errors and each case's summary. */
export function toJson(run: BenchRun): unknown {
  return { ...run, cases: run.cases.map((c) => ({ ...c, summary: summariseCase(c) })) };
}
