// growth() in budget.ts: the measurement the core's linear-time tests rest on (#1672).
import { getHeapStatistics } from "node:v8";
import { describe, expect, test } from "vitest";
import { LINEAR_GROWTH, collector, growth } from "./budget.ts";

const MIB = 1024 * 1024;

describe("growth()", () => {
  // Each large run below leaves its objects dead behind it. Without a collection between runs,
  // a later run starts on that garbage (102 MiB of it by the last run) and pays for collecting
  // it: the export's ratio reached 12.6 on the macOS runner, though its code is linear.
  test("starts each run from a collected heap, so no run pays for the runs before it", () => {
    const starts: number[] = [];
    growth((size) => {
      starts.push(getHeapStatistics().used_heap_size);
      const held = Array.from({ length: size }, (_, i) => ({ i, name: `item ${i}` }));
      return () => held.length;
    }, 400_000);
    const spread = (Math.max(...starts) - Math.min(...starts)) / MIB;
    expect(
      spread,
      `heap at each run's start, MiB above the lowest: ${spread.toFixed(1)}`,
    ).toBeLessThan(4);
  });

  // The collector runs when the young generation fills, so the small run of a pair can finish
  // before the first collection while the large run pays for several: page-parts' links (#1692)
  // read 7.4 to 8.3 without the collector's pauses and 9.5 to 10.8 with them, idle, and over 12
  // on a busy runner. Here the large run alone pays for a full collection of a heap held live
  // for it, as a run that overflows the young generation pays for scavenges.
  test("leaves out the collector's pauses, which only the large run of a pair may pay for", () => {
    const held = Array.from({ length: 1_000_000 }, (_, i) => ({ i, name: `item ${i}` }));
    const collect = collector();
    const g = growth((size) => {
      const items = Array.from({ length: size }, (_, i) => i);
      return () => {
        let sum = 0;
        for (const i of items) sum += i % 7;
        if (size > 100_000) collect();
        return sum;
      };
    }, 800_000);
    expect(held.length).toBe(1_000_000);
    expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
  });
});
