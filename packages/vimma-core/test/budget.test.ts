// growth() in budget.ts: the measurement the core's linear-time tests rest on (#1672).
import { getHeapStatistics } from "node:v8";
import { describe, expect, test, vi } from "vitest";
import { LINEAR_GROWTH, PAIRS, allocated, budget, collector, growth } from "./budget.ts";

const MIB = 1024 * 1024;

/**
 * The code under test of the checks below: one function that every run calls, as a module's
 * function is, so that V8 optimizes it in growth()'s warm-up and both sides of a pair run that
 * code (budget.ts). `after` runs at its end, in the large runs only.
 */
function sumOf(items: number[], after?: () => void): number {
  let sum = 0;
  for (const i of items) sum += i % 7;
  after?.();
  return sum;
}

/** A quadratic part: each key compared with every key before it, as a lookup by scan is. */
function scanSeen(keys: string[]): number {
  const seen: string[] = [];
  let hits = 0;
  for (const key of keys) {
    for (const s of seen) if (s === key) hits++;
    seen.push(key);
  }
  return hits;
}

describe("growth()", () => {
  // Each large run below leaves its objects dead behind it. Without a collection between runs,
  // a later run starts on that garbage (102 MiB of it by the last run) and pays for collecting
  // it: the export's ratio reached 12.6 on the macOS runner, though its code is linear.
  // The heap is read as each side of a pair starts building its inputs, after its collection:
  // the first input after a run (the eight small runs share one collection).
  test(
    "starts each side of a pair from a collected heap, so no run pays for earlier runs",
    () => {
      const starts: number[] = [];
      let sideStarts = true;
      growth((size) => {
        if (sideStarts) starts.push(getHeapStatistics().used_heap_size);
        sideStarts = false;
        const held = Array.from({ length: size }, (_, i) => ({ i, name: `item ${i}` }));
        return () => {
          sideStarts = true;
          return held.length;
        };
      }, 400_000);
      const spread = (Math.max(...starts) - Math.min(...starts)) / MIB;
      expect(
        spread,
        `heap at each run's start, MiB above the lowest: ${spread.toFixed(1)}`,
      ).toBeLessThan(4);
    },
    budget(60_000),
  );

  // The collector runs when the young generation fills, so the small run of a pair can finish
  // before the first collection while the large run pays for several: page-parts' links (#1692)
  // read 7.4 to 8.3 without the collector's pauses and 9.5 to 10.8 with them, idle, and over 12
  // on a busy runner. Here the large run alone pays for a full collection of a heap held live
  // for it, as a run that overflows the young generation pays for scavenges.
  test(
    "leaves out the collector's pauses, which only the large run of a pair may pay for",
    () => {
      const held = Array.from({ length: 1_000_000 }, (_, i) => ({ i, name: `item ${i}` }));
      const collect = collector();
      const g = growth((size) => {
        const items = Array.from({ length: size }, (_, i) => i);
        return () => sumOf(items, size > 100_000 ? collect : undefined);
      }, 800_000);
      expect(held.length).toBe(1_000_000);
      expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
    },
    budget(60_000),
  );

  // On a busy machine the scheduler takes the CPU away from a run that outlasts its time slice:
  // a large run of a few milliseconds waits for another process's slice (10 ms on macOS) while a
  // small run of half a millisecond finishes first (#1844). Here the large run alone sleeps, as
  // a run that was preempted waits.
  test(
    "leaves out the time a run waits off the CPU, which only the large run may wait",
    () => {
      const sleeper = new Int32Array(new SharedArrayBuffer(4));
      const sleep = () => void Atomics.wait(sleeper, 0, 0, 30);
      const g = growth((size) => {
        const items = Array.from({ length: size }, (_, i) => i);
        return () => sumOf(items, size > 100_000 ? sleep : undefined);
      }, 800_000);
      expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
    },
    budget(60_000),
  );

  // The same work does not take the same time from one moment to the next on the macOS runner
  // (#1873): a register-only loop of 3.0 ms took up to 12.4 ms there. A small run of a few
  // milliseconds may fall in a fast moment and the large run of a pair span a slow one, so each
  // pair stands eight small runs, on inputs of their own and back to back, against the large
  // run: both sides last as long, and a slow spell weighs on both alike. The warm-up runs the
  // large size first, so that a path only the large input takes is optimized before the first
  // pair, not during its small runs.
  test(
    "warms up large first, then times eight small runs against each large run",
    () => {
      const steps: string[] = [];
      const g = growth((size) => {
        const side = size < 800_000 ? "s" : "L";
        steps.push(`build ${side}`);
        const items = Array.from({ length: size }, (_, i) => i);
        return () => {
          steps.push(`run ${side}`);
          return sumOf(items);
        };
      }, 800_000);
      const small = [...Array<string>(8).fill("build s"), ...Array<string>(8).fill("run s")];
      const large = ["build L", "run L"];
      const pair = [...small, ...large];
      const pairs = g.pairs.length;
      expect(steps).toEqual([
        ...large,
        ...small,
        ...Array.from({ length: pairs }, () => pair).flat(),
      ]);
    },
    budget(60_000),
  );

  // The smallest ratio counts, so the first pair under the limit settles a check: growth() stops
  // there, and runs every pair only for code that reads over the limit in each. The clocks are
  // scripted, so that the pairs read 13, then 12 (the limit, so not under it), then 11.96, which
  // the message shows as 12.0: timed for real, a pair of 11.95 to 12 once failed this check when
  // it was read back from the message (#1873), so the check reads `pairs`, the ratios compared.
  test("stops at the first pair under the limit", () => {
    // Milliseconds per side, in growth()'s order: the large and small warm-up, then small and
    // large per pair.
    const sides = [10, 1, 1, 1.625, 1, 1.5, 1, 1.495];
    const cpu = vi.spyOn(process, "cpuUsage").mockImplementation((since) => {
      if (!since) return { user: 0, system: 0 };
      return { user: (sides.shift() ?? 1) * 1000, system: 0 };
    });
    // The wall clock reads far longer than the CPU time, so the scripted CPU time counts.
    let wall = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => (wall += 1e6));
    try {
      const g = growth(() => () => 0, 800_000);
      const read = g.pairs;
      expect(sides, "every scripted side ran").toEqual([]);
      expect(read.length, g.ratios).toBe(3);
      expect(
        read.slice(0, -1).every((r) => r >= LINEAR_GROWTH),
        g.ratios,
      ).toBe(true);
      expect(read.at(-1), g.ratios).toBeLessThan(LINEAR_GROWTH);
    } finally {
      cpu.mockRestore();
      now.mockRestore();
    }
  });
});

describe("growth() and a quadratic part", () => {
  // The checks above show only that linear code reads under the limit, which a measurement that
  // reads all code low passes too: growth() with one small run per pair, timing a loop in a
  // closure made in `prepare`, read the check that collects at 0.7 to 2.8, where linear code
  // reads 8 (#1873).
  test(
    "reads a quadratic part over the limit, in every pair",
    () => {
      const g = growth((size) => {
        const keys = Array.from({ length: size }, (_, i) => `k${i}`);
        return () => scanSeen(keys);
      }, 8000);
      expect(g.smallest, g.ratios).toBeGreaterThan(LINEAR_GROWTH);
      expect(g.pairs, g.ratios).toHaveLength(PAIRS);
    },
    budget(60_000),
  );
});

describe("allocated()", () => {
  // 200,000 objects of a few dozen bytes each overflow the young generation several times, so
  // most of them are collected before the run ends; what the collector freed still counts.
  test("counts what a run allocates, also what the collector freed during it", () => {
    const bytes = allocated(() => {
      let last;
      for (let i = 0; i < 200_000; i++) last = { i, name: `item ${i}` };
      return last;
    });
    expect(bytes / MIB).toBeGreaterThan(8);
    expect(allocated(() => 1 + 1) / MIB).toBeLessThan(0.1);
  });
});
