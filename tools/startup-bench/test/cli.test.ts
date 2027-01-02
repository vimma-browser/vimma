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

function fakeRun(lost = 0, pairs = 4, slower = 0): BenchRun {
  return {
    head: HEAD,
    base: HEAD,
    build: "/engine/obj-artifact/dist/bin/vimma",
    baseBuild: "/engine/obj-artifact/dist/bin/vimma",
    machine: "test machine",
    pairs,
    cases: [
      {
        name: "warm",
        attempted: pairs,
        pairs: Array.from({ length: pairs - lost }, (_, i) => ({
          pair: i,
          first: i % 2 ? "base" : "head",
          head: sample({ firstPaint2: 1180 + i, vimmaScript: 110 * (1 + slower) }),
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
    resolveCommit: (ref) => ({ HEAD, [HEAD]: HEAD, main: OTHER, [OTHER]: OTHER })[ref] ?? null,
    baseline: () => OTHER,
    firefoxVersion: () => "162.0.2",
    prepareBase: vi.fn(async (target) =>
      target.kind === "lane"
        ? { build: { binary: `/lanes/${target.commit}/vimma`, env: {} }, commit: target.commit }
        : { build: { binary: `${target.dir}/vimma`, env: {} }, commit: null },
    ),
    syncHead: vi.fn(),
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
    expect(parseArgs(["--cases", "restore-30,cache-dropped,fresh"]).cases).toEqual([
      "restore-30",
      "cache-dropped",
      "fresh",
    ]);
    expect(await main(["--base", "no-such-commit"], d)).toBe(2);
    expect(d.err.join("\n")).toMatch(/unknown commit "no-such-commit"/);
    expect(d.run).not.toHaveBeenCalled();
  });

  it("refuses an unknown option and a pair count that is not a whole positive number", () => {
    expect(() => parseArgs(["--gate"])).toThrow(/unknown option --gate/);
    expect(() => parseArgs(["--pairs", "0"])).toThrow(/--pairs/);
    expect(() => parseArgs(["--pairs", "2.5"])).toThrow(/--pairs/);
    expect(() => parseArgs(["--json"])).toThrow(/--json/);
  });

  it("defaults to 20 pairs of every case against the pinned baseline, without a gate", () => {
    expect(parseArgs([])).toMatchObject({
      base: null,
      baseBuild: null,
      cases: ["warm", "fresh", "restore-30", "cache-dropped"],
      pairs: 20,
      json: null,
      gate: null,
    });
  });

  it("prints a row a case and metric and writes the samples as JSON", async () => {
    dir = mkdtempSync(join(tmpdir(), "startup-bench-cli-"));
    const json = join(dir, "out.json");
    const d = deps();
    expect(
      await main(["--cases", "warm", "--pairs", "4", "--json", json, "--base", "HEAD"], d),
    ).toBe(0);
    expect(d.run).toHaveBeenCalledWith(
      expect.objectContaining({
        cases: ["warm"],
        pairs: 4,
        head: HEAD,
        base: HEAD,
        baseBuild: null,
      }),
    );
    expect(d.prepareBase).not.toHaveBeenCalled();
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

  it("measures against the commit baseline.json pins, in a lane built for it", async () => {
    const d = deps();
    expect(await main([], d)).toBe(0);
    expect(d.prepareBase).toHaveBeenCalledWith({ kind: "lane", commit: OTHER });
    expect(d.run).toHaveBeenCalledWith(
      expect.objectContaining({
        head: HEAD,
        base: OTHER,
        baseBuild: { binary: `/lanes/${OTHER}/vimma`, env: {} },
      }),
    );
  });

  it("measures against another commit with --base, and the commit's own build", async () => {
    const d = deps();
    expect(await main(["--base", "main", "--pairs", "2"], d)).toBe(0);
    expect(d.prepareBase).toHaveBeenCalledWith({ kind: "lane", commit: OTHER });
    expect(d.run).toHaveBeenCalledWith(expect.objectContaining({ base: OTHER, pairs: 2 }));
  });

  it("measures against a build that exists with --base-build, building nothing", async () => {
    const d = deps();
    expect(await main(["--base-build", "/w/other-lane"], d)).toBe(0);
    expect(d.prepareBase).toHaveBeenCalledWith({ kind: "dir", dir: "/w/other-lane" });
    expect(d.run).toHaveBeenCalledWith(
      expect.objectContaining({
        base: "unknown",
        baseBuild: { binary: "/w/other-lane/vimma", env: {} },
      }),
    );
  });

  it("refuses --base with --base-build, and a baseline on another Firefox, before any launch", async () => {
    const d = deps();
    expect(await main(["--base", "main", "--base-build", "/w/x"], d)).toBe(2);
    expect(d.err.join("\n")).toMatch(/--base and --base-build exclude each other/);
    const bumped = deps({ firefoxVersion: (c) => (c === HEAD ? "163.0" : "162.0.2") });
    expect(await main(["--base", "main"], bumped)).toBe(2);
    expect(bumped.err.join("\n")).toMatch(
      /bbbbbbbbbbbb builds on Firefox 162\.0\.2 and HEAD on 163\.0.*baseline\.json/s,
    );
    expect(d.prepareBase).not.toHaveBeenCalled();
    expect(bumped.prepareBase).not.toHaveBeenCalled();
    expect(d.run).not.toHaveBeenCalled();
  });

  it("syncs HEAD's sources into the lane's build before any launch, so it never measures stale copies", async () => {
    const d = deps();
    expect(await main(["--base-build", "/w/other-lane"], d)).toBe(0);
    expect(d.syncHead).toHaveBeenCalledTimes(1);
    const synced = (d.syncHead as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0] as number;
    const ran = (d.run as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0] as number;
    expect(synced).toBeLessThan(ran);
  });

  it("a sync that fails exits 3 with its message, before any launch", async () => {
    const d = deps({
      syncHead: vi.fn(() => {
        throw new Error("erased/ui/x.mjs: Type annotation in a .mjs");
      }),
    });
    expect(await main([], d)).toBe(3);
    expect(d.err).toEqual(["startup-bench: erased/ui/x.mjs: Type annotation in a .mjs"]);
    expect(d.prepareBase).not.toHaveBeenCalled();
    expect(d.run).not.toHaveBeenCalled();
  });

  it("a baseline lane that cannot be built exits 3 before any launch", async () => {
    const d = deps({
      prepareBase: vi.fn(async () => {
        throw new Error("npm ci failed");
      }),
    });
    expect(await main([], d)).toBe(3);
    expect(d.err).toEqual(["startup-bench: npm ci failed"]);
    expect(d.run).not.toHaveBeenCalled();
  });

  it("check_exits_1_on_a_regression_and_names_it", async () => {
    const d = deps({ run: vi.fn(async () => fakeRun(0, 10, 0.2)) });
    expect(await main(["--check"], d)).toBe(1);
    expect(d.err.join("\n")).toMatch(/warm vimmaScript: \+20\.0 % .*past \+10 %/);
    const fine = deps({ run: vi.fn(async () => fakeRun(0, 10, 0)) });
    expect(await main(["--check"], fine)).toBe(0);
  });

  it("report_only_exits_0_on_a_regression", async () => {
    const d = deps({ run: vi.fn(async () => fakeRun(0, 10, 0.2)) });
    expect(await main(["--report-only"], d)).toBe(0);
    expect(d.out.join("\n")).toMatch(/warm vimmaScript: \+20\.0 % .*past \+10 %/);
    expect(parseArgs(["--check"]).gate).toBe("check");
    expect(() => parseArgs(["--check", "--report-only"])).toThrow(/exclude each other/);
  });
});
