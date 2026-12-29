import { describe, expect, it } from "vitest";
import {
  bootstrapInterval,
  isRegression,
  lostTooMany,
  median,
  random,
  summarise,
} from "../stats.ts";
import type { Pair } from "../stats.ts";

/**
 * Launch times as a shared runner gives them: a tight core with a spread of a few per cent and,
 * one launch in ten, a slow outlier that hit a busy core or a cold disk (in 20 warm launches on
 * one machine, vimma.js ranged from 98 to 270 ms around a median of 111 ms). Each side draws its
 * own noise, so an outlier lands on one side of a pair only.
 */
function noisyPairs(seed: number, n: number, slowdown: number): Pair[] {
  const next = random(seed);
  const gauss = () => {
    // Box-Muller: one standard normal draw from two uniform ones
    const u = Math.max(next(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  const launch = (ms: number) => {
    const core = ms * (1 + 0.03 * gauss());
    return next() < 0.1 ? core * (1.5 + next()) : core;
  };
  return Array.from({ length: n }, () => ({
    head: launch(100 * (1 + slowdown)),
    base: launch(100),
  }));
}

describe("the paired change", () => {
  it("the_paired_change_is_the_median_of_the_pair_ratios", () => {
    const pairs = [
      { head: 110, base: 100 }, // 1.10
      { head: 90, base: 100 }, // 0.90
      { head: 120, base: 100 }, // 1.20
      { head: 210, base: 200 }, // 1.05
      { head: 100, base: 100 }, // 1.00
    ];
    const s = summarise(pairs, "time");
    expect(s.change).toBeCloseTo(0.05, 10);
    expect(s.head).toBe(110);
    expect(s.base).toBe(100);
    expect(s.n).toBe(5);
  });

  it("a_slow_outlier_on_one_side_does_not_move_the_result", () => {
    const pairs = Array.from({ length: 11 }, (_, i) => ({ head: 100 + i, base: 100 + i }));
    const quiet = summarise(pairs, "time");
    const withOutlier = summarise(
      pairs.map((p, i) => (i === 3 ? { ...p, head: p.head * 3 } : p)),
      "time",
    );
    expect(quiet.change).toBe(0);
    expect(withOutlier.change).toBe(0);
  });

  it("the_interval_is_the_same_for_the_same_samples", () => {
    const pairs = noisyPairs(7, 20, 0);
    const a = summarise(pairs, "time");
    const b = summarise(pairs, "time");
    expect(a.low).not.toBeNull();
    expect([a.low, a.high]).toEqual([b.low, b.high]);
    expect(a.low as number).toBeLessThanOrEqual(a.change as number);
    expect(a.high as number).toBeGreaterThanOrEqual(a.change as number);
  });

  it("the interval of an odd count's median is a pair of observed ratios, and narrows with more pairs", () => {
    const ratios = noisyPairs(3, 21, 0).map((p) => p.head / p.base);
    const [low, high] = bootstrapInterval(ratios);
    expect(ratios).toContain(low);
    expect(ratios).toContain(high);
    const wide = bootstrapInterval(noisyPairs(3, 10, 0).map((p) => p.head / p.base));
    const narrow = bootstrapInterval(noisyPairs(3, 80, 0).map((p) => p.head / p.base));
    expect(narrow[1] - narrow[0]).toBeLessThan(wide[1] - wide[0]);
  });

  it("a pair whose baseline read nothing is left out of the ratios", () => {
    const s = summarise(
      [
        { head: 100, base: 100 },
        { head: 100, base: 0 },
        { head: 110, base: 100 },
      ],
      "time",
    );
    expect(s.n).toBe(2);
  });

  it("median takes the middle sample, or the mean of the middle two, and refuses none", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow(/empty/);
  });
});

describe("what counts as a regression", () => {
  it("a_ten_per_cent_slowdown_in_noisy_samples_is_a_regression", () => {
    // 20 pairs, as the nightly run takes, against the 5 % threshold of the user-felt metrics.
    // The interval's whole width must clear the threshold, so not every set shows it (172 of 200
    // with this noise): four in five is the floor, and the confirming measurement at twice the
    // pairs (decision 12) is what a borderline night gets.
    let found = 0;
    for (let seed = 1; seed <= 200; seed++) {
      if (isRegression(summarise(noisyPairs(seed, 20, 0.1), "time"), 0.05)) found++;
    }
    expect(found).toBeGreaterThanOrEqual(160);
  });

  it("unchanged_code_in_noisy_samples_is_not_a_regression", () => {
    const alarms: number[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      if (isRegression(summarise(noisyPairs(seed, 20, 0), "time"), 0.05)) alarms.push(seed);
    }
    expect(alarms).toEqual([]);
  });

  it("a_new_module_is_reported_without_an_interval", () => {
    const pairs = Array.from({ length: 20 }, () => ({ head: 300, base: 299 }));
    const s = summarise(pairs, "count");
    expect(s.change).toBe(1);
    expect(s.low).toBeNull();
    expect(s.high).toBeNull();
    expect(isRegression(s, 0)).toBe(true);
    expect(
      isRegression(
        summarise(
          pairs.map(() => ({ head: 299, base: 299 })),
          "count",
        ),
        0,
      ),
    ).toBe(false);
  });

  it("a metric no pair read has no change and is no regression", () => {
    const s = summarise([], "time");
    expect(s.n).toBe(0);
    expect(s.change).toBeNull();
    expect(isRegression(s, 0.05)).toBe(false);
  });
});

describe("lost launches", () => {
  it("a_case_that_lost_more_than_one_pair_in_ten_fails_the_run", () => {
    expect(lostTooMany(20, 2)).toBe(false);
    expect(lostTooMany(20, 3)).toBe(true);
    expect(lostTooMany(1, 0)).toBe(false);
    // one pair of a smoke run is a tenth of nothing: losing it leaves nothing to report
    expect(lostTooMany(1, 1)).toBe(true);
  });
});
