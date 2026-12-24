// docs/specs/statusbar-load-progress.md: the load estimate and what each setting shows.
import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import {
  PERCENT_CAP,
  PROGRESS_SETTINGS,
  nextEstimate,
  progressView,
} from "../src/ui/load-progress.ts";

describe("nextEstimate (decision 3, behaviour 6)", () => {
  test("a valid pair gives cur / max", () => {
    expect(nextEstimate(null, 25, 100)).toBe(0.25);
    expect(nextEstimate(0.1, 50, 100)).toBe(0.5);
    expect(nextEstimate(null, 100, 100)).toBe(1);
  });

  test("a lower fraction keeps the previous estimate", () => {
    expect(nextEstimate(0.6, 30, 100)).toBe(0.6);
    // The maximum grew as subresources were found: the fraction falls, the estimate does not.
    expect(nextEstimate(0.5, 50, 200)).toBe(0.5);
  });

  test.each([
    [10, 0],
    [10, -1],
    [0, 100],
    [-5, 100],
    [150, 100],
    [Number.NaN, 100],
    [10, Number.NaN],
  ])("cur %s, max %s is ignored", (cur, max) => {
    expect(nextEstimate(null, cur, max)).toBeNull();
    expect(nextEstimate(0.3, cur, max)).toBe(0.3);
  });

  test("the estimate never falls and stays within 0..1", async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: -10, max: 1000 }), fc.integer({ min: -1, max: 1000 }))),
        (pairs) => {
          let est: number | null = null;
          for (const [cur, max] of pairs) {
            const next = nextEstimate(est, cur, max);
            if (est !== null) expect(next).not.toBeNull();
            if (est !== null) expect(next as number).toBeGreaterThanOrEqual(est);
            if (next !== null) {
              expect(next).toBeGreaterThan(0);
              expect(next).toBeLessThanOrEqual(1);
            }
            est = next;
          }
        },
      ),
    );
  });
});

describe("progressView (behaviours 2 to 5, decision 8)", () => {
  test("the four settings", () => {
    expect(PROGRESS_SETTINGS).toEqual(["off", "line", "percent", "both"]);
  });

  test('"off" shows no line and no number', () => {
    expect(progressView("off", true, 0.5)).toEqual({ line: null, percent: null });
  });

  test('"percent" shows the number only', () => {
    expect(progressView("percent", true, 0.42)).toEqual({ line: null, percent: 0.42 });
  });

  test('"line" shows the line only', () => {
    expect(progressView("line", true, 0.42)).toEqual({ line: 0.42, percent: null });
  });

  test('"both" shows both', () => {
    expect(progressView("both", true, 0.42)).toEqual({ line: 0.42, percent: 0.42 });
  });

  test("the number is at least 0.01, so it never reads 0%; the line is not raised", () => {
    expect(progressView("both", true, 0.001)).toEqual({ line: 0.001, percent: 0.01 });
  });

  test("the number is capped at 0.99, the line is not", () => {
    expect(PERCENT_CAP).toBe(0.99);
    expect(progressView("both", true, 1)).toEqual({ line: 1, percent: 0.99 });
    expect(progressView("percent", true, 0.999)).toEqual({ line: null, percent: 0.99 });
  });

  test.each([["off"], ["line"], ["percent"], ["both"]] as const)(
    '"%s" shows nothing when not loading or without an estimate',
    (setting) => {
      expect(progressView(setting, false, 0.5)).toEqual({ line: null, percent: null });
      expect(progressView(setting, true, null)).toEqual({ line: null, percent: null });
      expect(progressView(setting, false, null)).toEqual({ line: null, percent: null });
    },
  );
});
