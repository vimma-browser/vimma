// The order of the startup benchmark's launches (docs/specs/startup-benchmark.md, decision 4).

/** The working tree's build, or the baseline commit's. */
export type Side = "head" | "base";

export interface Slot {
  case: string;
  /** The pair's number within its case, from 0; also the round it runs in. */
  pair: number;
  /** Which side launches first in this pair. */
  first: Side;
}

/**
 * Every launch pair of a run, in the order they run. A round takes one pair of each case, so a
 * change in the machine's load during the run falls on every case, and the round's first case
 * moves on by one each round, so none always runs right after another's launches. Within a
 * pair, the working tree launches first in even pairs and the baseline in odd ones: the second
 * launch finds the binaries in the page cache, and a fixed order would lean the result.
 */
export function schedule(cases: readonly string[], pairs: number): Slot[] {
  if (!Number.isInteger(pairs) || pairs < 1) throw new RangeError("pairs must be 1 or more");
  if (cases.length === 0) throw new RangeError("no case to run");
  const slots: Slot[] = [];
  for (let pair = 0; pair < pairs; pair++) {
    const first: Side = pair % 2 ? "base" : "head";
    for (let i = 0; i < cases.length; i++) {
      slots.push({ case: cases[(pair + i) % cases.length] as string, pair, first });
    }
  }
  return slots;
}
