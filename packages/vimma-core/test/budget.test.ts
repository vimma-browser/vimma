// growth() in budget.ts: the measurement the core's linear-time tests rest on (#1672).
import { getHeapStatistics } from "node:v8";
import { describe, expect, test } from "vitest";
import { growth } from "./budget.ts";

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
      return held.length > 0 ? 1 : 0;
    }, 400_000);
    const spread = (Math.max(...starts) - Math.min(...starts)) / MIB;
    expect(
      spread,
      `heap at each run's start, MiB above the lowest: ${spread.toFixed(1)}`,
    ).toBeLessThan(4);
  });
});
