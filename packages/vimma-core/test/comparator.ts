// A sort comparator, checked by its sign rather than through the order it gives. V8's sort only
// asks whether the comparator is below 0, so a sorted list cannot tell `>` from `>=` or 0 from 1;
// SpiderMonkey, which runs the core in Firefox, sorts by merge and may ask more. The comparator is
// taken from the sort call and checked on every pair, in both orders, and on a tie.
import { expect, vi } from "vitest";

/**
 * The comparator `run` hands to Array.prototype.sort, on the first list whose items all pass
 * `isItem`.
 */
export function comparatorOf<T>(run: () => unknown, isItem: (x: unknown) => boolean) {
  const sort = vi.spyOn(Array.prototype, "sort");
  try {
    run();
    const i = sort.mock.contexts.findIndex((c) => (c as unknown[]).every(isItem));
    const compare = sort.mock.calls[i]?.[0];
    if (!compare) throw new Error("no sort call on the items");
    return compare as (a: T, b: T) => number;
  } finally {
    sort.mockRestore();
  }
}

/** `cmp` gives every pair of `sorted` the sign of their order, and 0 for `tie` and its copy. */
export function expectOrderSigns<T>(cmp: (a: T, b: T) => number, sorted: T[], tie: T) {
  sorted.forEach((a, i) =>
    sorted.forEach((b, j) => {
      expect(Math.sign(cmp(a, b)), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`).toBe(
        Math.sign(i - j),
      );
    }),
  );
  expect(cmp(tie, structuredClone(tie))).toBe(0);
}

/** An object with the key `key`. */
export const hasKey = (key: string) => (x: unknown) =>
  typeof x === "object" && x !== null && key in x;
