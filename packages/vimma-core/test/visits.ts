// The work code does, counted rather than timed. growth() (budget.ts) compares the code with
// itself by the clock, which also counts what the machine does with the code's memory: a planner
// that fills Sets and Maps of 60,000 keys runs slower per key than one that fills them with 7,500,
// though each key costs it one insertion (#2823). visits() counts the elements the code steps
// through instead: each element an array method reads, and each step of an array's, a Map's or a
// Set's iterator (for…of, spread, destructuring, Array.from). The count is the same on any machine,
// loaded or not, and under Stryker, whose instrumentation adds no such step. A scan of a list
// inside a loop over it shows as the square of its length. A loop by index (`for (let i …)`) and
// a string's characters are not counted; a test that needs them keeps growth().

/** Array methods that step through the array, each counted as its length. */
const SCANS = [
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "lastIndexOf",
  "map",
  "reduce",
  "reduceRight",
  "some",
  "sort",
] as const;

/** Iterators, each step counted. */
const ITERATORS: [object, (string | symbol)[]][] = [
  [Array.prototype, ["values", "keys", "entries", Symbol.iterator]],
  [Map.prototype, ["values", "keys", "entries", Symbol.iterator]],
  [Set.prototype, ["values", "keys", "entries", Symbol.iterator]],
];

/** %IteratorPrototype%, which gives a wrapper the helpers (map, toArray) the real one has. */
const ITERATOR_PROTOTYPE = Object.getPrototypeOf(Object.getPrototypeOf([].values())) as object;

/** How many elements `work` steps through by array methods and iterators. */
export function visits(work: () => unknown): number {
  let count = 0;
  const restore: (() => void)[] = [];
  const replace = (target: object, key: string | symbol, make: (f: Function) => Function) => {
    const own = Object.getOwnPropertyDescriptor(target, key);
    const original = own?.value as Function;
    Object.defineProperty(target, key, { ...own, value: make(original) });
    restore.push(() => Object.defineProperty(target, key, own!));
  };
  for (const name of SCANS) {
    replace(
      Array.prototype,
      name,
      (original) =>
        function (this: unknown[], ...args: unknown[]) {
          count += this.length;
          return original.apply(this, args);
        },
    );
  }
  for (const [target, keys] of ITERATORS) {
    for (const key of keys) {
      replace(
        target,
        key,
        (original) =>
          function (this: unknown) {
            const inner = original.call(this) as Iterator<unknown>;
            return Object.setPrototypeOf(
              {
                next() {
                  const step = inner.next();
                  if (!step.done) count++;
                  return step;
                },
              },
              ITERATOR_PROTOTYPE,
            );
          },
      );
    }
  }
  // Patching steps through ITERATORS with the patched iterators, and restoring with them too:
  // only the steps between the two marks are the work's.
  const before = count;
  let after: number;
  try {
    work();
  } finally {
    after = count;
    // Array.prototype.values and [Symbol.iterator] are one function: restored in reverse, each
    // key gets back the function it had.
    for (const undo of restore.reverse()) undo();
  }
  return after - before;
}
