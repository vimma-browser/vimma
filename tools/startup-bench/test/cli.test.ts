import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Interrupted, main, parseArgs } from "../startup-bench.ts";
import type { Deps } from "../startup-bench.ts";
import type { BenchRun, Sample } from "../report.ts";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);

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

function fakeRun(lost = 0, pairs = 4): BenchRun {
  return {
    head: HEAD,
    base: HEAD,
    build: "/engine/obj-artifact/dist/bin/vimma",
    machine: "test machine",
    pairs,
    cases: [
      {
        name: "warm",
        attempted: pairs,
        pairs: Array.from({ length: pairs - lost }, (_, i) => ({
          pair: i,
          first: i % 2 ? "base" : "head",
          head: sample({ firstPaint2: 1180 + i }),
          base: sample({ firstPaint2: 1170 + i }),
        })),
        errors: Array.from({ length: lost }, (_, i) => `pair ${i}: head: read timeout`),
      },
    ],
  };
}

function deps(over: Partial<Deps> = {}): Deps & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    log: (s) => out.push(s),
    error: (s) => err.push(s),
    resolveCommit: (ref) => ({ HEAD, [HEAD]: HEAD, main: OTHER })[ref] ?? null,
    run: vi.fn(async () => fakeRun()),
    ...over,
  };
}

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("startup-bench's command line", () => {
  it("an_unknown_case_or_commit_is_refused_before_any_launch", async () => {
    const d = deps();
    expect(await main(["--cases", "warm,lukewarm"], d)).toBe(2);
    expect(d.err.join("\n")).toMatch(/unknown case "lukewarm".*warm/s);
    expect(await main(["--base", "no-such-commit"], d)).toBe(2);
    expect(d.err.join("\n")).toMatch(/unknown commit "no-such-commit"/);
    expect(d.run).not.toHaveBeenCalled();
  });

  it("refuses a baseline other than the working tree's commit until the baseline build exists", async () => {
    const d = deps();
    expect(await main(["--base", "main"], d)).toBe(2);
    expect(d.err.join("\n")).toMatch(/--base HEAD/);
    expect(d.run).not.toHaveBeenCalled();
  });

  it("refuses an unknown option and a pair count that is not a whole positive number", () => {
    expect(() => parseArgs(["--gate"])).toThrow(/unknown option --gate/);
    expect(() => parseArgs(["--pairs", "0"])).toThrow(/--pairs/);
    expect(() => parseArgs(["--pairs", "2.5"])).toThrow(/--pairs/);
    expect(() => parseArgs(["--json"])).toThrow(/--json/);
  });

  it("defaults to 20 pairs of the warm case against HEAD", () => {
    expect(parseArgs([])).toMatchObject({ base: "HEAD", cases: ["warm"], pairs: 20, json: null });
  });

  it("prints a row a case and metric and writes the samples as JSON", async () => {
    dir = mkdtempSync(join(tmpdir(), "startup-bench-cli-"));
    const json = join(dir, "out.json");
    const d = deps();
    expect(await main(["--pairs", "4", "--json", json], d)).toBe(0);
    expect(d.run).toHaveBeenCalledWith(
      expect.objectContaining({ cases: ["warm"], pairs: 4, head: HEAD, base: HEAD }),
    );
    const table = d.out.join("\n");
    for (const metric of [
      "main",
      "createTopLevelWindow",
      "firstPaint2",
      "delayedStartupFinished",
      "sessionRestored",
      "vimmaScript",
      "vimmaModules",
    ]) {
      expect(table).toMatch(new RegExp(`warm\\s+${metric}\\b`));
    }
    expect(table).toMatch(/warm\s+firstPaint2\s+1182\s+1172\s+\+0\.9 %/);
    const saved = JSON.parse(readFileSync(json, "utf8"));
    expect(saved.cases[0].pairs).toHaveLength(4);
    expect(saved.cases[0].summary.firstPaint2.n).toBe(4);
  });

  it("a run that lost more than one pair in ten of a case exits 1 and names the case", async () => {
    const d = deps({ run: vi.fn(async () => fakeRun(2, 10)) });
    expect(await main(["--pairs", "10"], d)).toBe(1);
    expect(d.err.join("\n")).toMatch(/warm: 2 of 10 pairs lost/);
    expect(d.out.join("\n")).toMatch(/read timeout/);
  });

  it("a run that cannot start exits 3 with one line, and an interrupt with the signal's code", async () => {
    const broken = deps({
      run: vi.fn(async () => {
        throw new Error("no artifact build at /engine");
      }),
    });
    expect(await main([], broken)).toBe(3);
    expect(broken.err).toEqual(["startup-bench: no artifact build at /engine"]);
    const stopped = deps({
      run: vi.fn(async () => {
        throw new Interrupted(130);
      }),
    });
    expect(await main([], stopped)).toBe(130);
  });
});
