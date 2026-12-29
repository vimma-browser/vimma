// The statistics of the startup benchmark (docs/specs/startup-benchmark.md, decisions 5 and 6).
// A launch cannot share a process with another, so where tools/bench pairs samples within one
// process, this pairs whole launches: one of each side, seconds apart. The change of a metric is
// the median of the pairs' ratios, because a launch that hit a slow disk or a busy core is an
// outlier on one side of one pair only, and a mean would carry it into the result.

/** One pair's reading of a metric: the working tree's launch and the baseline's. */
export interface Pair {
  head: number;
  base: number;
}

/**
 * How a metric is compared. "time": the median ratio, with a bootstrap interval. "count": the
 * number of Vimma modules, which does not vary between launches of one build, so any difference
 * is real and the change is the difference of the medians, with no interval.
 */
export type Kind = "time" | "count";

export interface Summary {
  kind: Kind;
  /** Pairs in which both sides read the metric. */
  n: number;
  /** Medians of each side, for reading; never gated. */
  head: number | null;
  base: number | null;
  /** "time": median ratio minus one (0.05 is 5 % slower). "count": head minus base. */
  change: number | null;
  /** The 95 % interval of `change` ("time" only). */
  low: number | null;
  high: number | null;
}

/** Resamples of the bootstrap: enough for the interval's ends to settle to a tenth of a per cent. */
export const RESAMPLES = 2000;
/** The seed of the bootstrap, fixed so a rerun over the same samples prints the same table. */
export const SEED = 0x5eed;

export function median(xs: readonly number[]): number {
  if (xs.length === 0) throw new RangeError("median of an empty sample");
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/** A seeded generator of uniform numbers in [0, 1) (mulberry32). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The 95 % percentile-bootstrap interval of the median of `xs`. Each end is the median of a
 * resample, and for an odd count that is one of the observed values.
 */
export function bootstrapInterval(
  xs: readonly number[],
  { resamples = RESAMPLES, seed = SEED, level = 0.95 } = {},
): [number, number] {
  if (xs.length === 0) throw new RangeError("interval of an empty sample");
  const next = random(seed);
  const medians: number[] = [];
  const resample = new Array<number>(xs.length);
  for (let r = 0; r < resamples; r++) {
    for (let i = 0; i < xs.length; i++) resample[i] = xs[Math.floor(next() * xs.length)] as number;
    medians.push(median(resample));
  }
  medians.sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  // as many resamples below the low end as above the high end
  const k = Math.ceil(tail * medians.length) - 1;
  return [
    medians[Math.max(k, 0)] as number,
    medians[medians.length - 1 - Math.max(k, 0)] as number,
  ];
}

/**
 * The paired change of one metric over a case's pairs. A pair where either side read nothing (a
 * metric the build does not record) is left out.
 */
export function summarise(pairs: readonly Pair[], kind: Kind): Summary {
  const read = pairs.filter(
    (p) => Number.isFinite(p.head) && Number.isFinite(p.base) && (kind === "count" || p.base > 0),
  );
  const none = { kind, n: 0, head: null, base: null, change: null, low: null, high: null };
  if (read.length === 0) return none;
  const head = median(read.map((p) => p.head));
  const base = median(read.map((p) => p.base));
  if (kind === "count") {
    return { kind, n: read.length, head, base, change: head - base, low: null, high: null };
  }
  const ratios = read.map((p) => p.head / p.base);
  const [low, high] = bootstrapInterval(ratios);
  return {
    kind,
    n: read.length,
    head,
    base,
    change: median(ratios) - 1,
    low: low - 1,
    high: high - 1,
  };
}

/**
 * Whether a metric regressed past `threshold`: for a time, the whole interval above it, so the
 * spread of the pairs alone never counts; for a count, any increase over it.
 */
export function isRegression(s: Summary, threshold: number): boolean {
  if (s.change === null) return false;
  if (s.kind === "count") return s.change > threshold;
  return s.low !== null && s.low > threshold;
}

/**
 * Behaviour 5: a case that lost more than one pair in ten (a launch that failed, timed out or
 * restored the wrong tabs) fails the run, as its remaining pairs no longer measure what it says.
 */
export function lostTooMany(attempted: number, lost: number): boolean {
  return lost * 10 > attempted;
}
