import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";
import { readPhases, sample, summarise } from "../build-figures.ts";
import type { Sample } from "../build-figures.ts";

// docs/specs/release-pgo-lto.md, decision 11 and "CI time and limits": the trial run measures the
// optimised build's time, memory and disk, and what the LTO link needs, on the hosted runner.

const SCRIPT = fileURLToPath(new URL("../build-figures.ts", import.meta.url));

/** A /proc with meminfo and the given processes (name and VmRSS in kB). */
function fakeProc(procs: [number, string, number | null][], mem = { total: 16e6, avail: 4e6 }) {
  const dir = tempDir("vimma-figures-proc-");
  writeFileSync(
    join(dir, "meminfo"),
    `MemTotal: ${mem.total} kB\nMemFree: 1 kB\nMemAvailable: ${mem.avail} kB\n` +
      `SwapTotal: 16000000 kB\nSwapFree: 14000000 kB\n`,
  );
  for (const [pid, name, rss] of procs) {
    mkdirSync(join(dir, String(pid)));
    writeFileSync(
      join(dir, String(pid), "status"),
      `Name:\t${name}\nState:\tR\n${rss === null ? "" : `VmRSS:\t ${rss} kB\n`}`,
    );
  }
  mkdirSync(join(dir, "self"));
  return dir;
}

const s = (t: number, mem: number, swap: number, disk: number, procs: [string, number][]) =>
  ({ t, mem, swap, disk, procs: procs.map(([name, rss]) => ({ name, rss })) }) as Sample;

describe("tools/release/build-figures.ts", () => {
  it("samples memory, swap, disk and the largest processes", () => {
    const proc = fakeProc([
      [10, "rustc", 6_000_000],
      [11, "ld.lld", 9_000_000],
      [12, "bash", 4_000],
      [13, "kthreadd", null],
      [14, "clang++", 1_000_000],
      [15, "sccache", 50_000],
    ]);
    const r = sample({ proc, disk: proc, now: () => 1000 });
    expect(r.t).toBe(1000);
    // MemTotal - MemAvailable and SwapTotal - SwapFree, in MB.
    expect(r.mem).toBe(Math.round(12e6 / 1024));
    expect(r.swap).toBe(Math.round(2e6 / 1024));
    expect(r.disk).toBeGreaterThan(0);
    expect(r.procs).toEqual([
      { name: "ld.lld", rss: Math.round(9e6 / 1024) },
      { name: "rustc", rss: Math.round(6e6 / 1024) },
      { name: "clang++", rss: Math.round(1e6 / 1024) },
    ]);
  });

  it("reads phases, and a phase that never ended ends at the last sample", () => {
    expect(readPhases("build start 100\nbuild end 400\nmochitests start 400\n", 1000)).toEqual([
      { name: "build", start: 100, end: 400 },
      { name: "mochitests", start: 400, end: 1000, unfinished: true },
    ]);
  });

  it("sums up each phase's time and peaks, and the linker's span and memory", () => {
    const samples = [
      s(100, 2000, 0, 30, [["bash", 10]]),
      s(160, 9000, 500, 40, [["rustc", 7000]]),
      s(220, 15000, 4000, 55, [
        ["ld.lld", 1500],
        ["rustc", 900],
      ]),
      s(280, 14000, 6000, 60, [["ld.lld", 11000]]),
      s(340, 5000, 100, 62, [["ld.lld", 600]]),
      s(400, 3000, 0, 70, [["firefox", 800]]),
    ];
    const phases = readPhases("build start 100\nbuild end 340\npackage start 340\n", 400);
    const r = summarise(samples, phases);
    expect(r.phases).toEqual([
      { name: "build", minutes: 4, memGB: 14.6, swapGB: 5.9, diskGB: 62, unfinished: false },
      { name: "package", minutes: 1, memGB: 4.9, swapGB: 0.1, diskGB: 70, unfinished: true },
    ]);
    expect(r.largest.slice(0, 2)).toEqual([
      { name: "ld.lld", rssGB: 10.7 },
      { name: "rustc", rssGB: 6.8 },
    ]);
    // A linker over 1 GB from 220 to 280: a minute, at most 10.7 GB itself, while the runner
    // used at most 14.6 GB of memory and 5.9 GB of swap.
    expect(r.link).toEqual({ minutes: 1, rssGB: 10.7, memGB: 14.6, swapGB: 5.9 });
    expect(summarise(samples.slice(0, 2), phases).link).toBeNull();
  });

  it("the commands write samples and a Markdown summary", () => {
    const dir = tempDir("vimma-figures-");
    const proc = fakeProc([[20, "ld.lld", 2_000_000]]);
    const out = join(dir, "samples.jsonl");
    const once = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "sample",
        "--out",
        out,
        "--proc",
        proc,
        "--disk",
        dir,
        "--count",
        "2",
        "--interval",
        "0",
      ],
      { encoding: "utf8" },
    );
    expect(once.stderr).toBe("");
    expect(once.status).toBe(0);
    const lines = readFileSync(out, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    const t = (JSON.parse(lines[0] ?? "{}") as Sample).t;
    writeFileSync(join(dir, "phases"), `build start ${t}\nbuild end ${t + 120}\n`);
    const r = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "summary",
        "--samples",
        out,
        "--phases",
        join(dir, "phases"),
        "--json",
        join(dir, "f.json"),
      ],
      { encoding: "utf8" },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("| build | 2 |");
    expect(r.stdout).toContain("ld.lld");
    expect(JSON.parse(readFileSync(join(dir, "f.json"), "utf8")).phases[0].name).toBe("build");
  });
});
