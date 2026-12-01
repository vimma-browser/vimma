// Wall-clock budgets in the core's tests. Each one checks that code runs in linear time, not how
// fast it is: a backtracking regex or a quadratic loop over 200,000 characters takes seconds or
// more, the linear code milliseconds. Under Stryker (stryker.config.mjs) the code is instrumented
// and counts every statement it runs for each test, several times slower (toml's 500 ms check
// took 2.1 s in the dry run), so there the budget is STRYKER_SLOWDOWN times longer: the dry run
// passes, and a mutant that makes the code quadratic still fails the test. Tests of a tight speed
// budget (a bench, not a complexity check) carry the tag `timing` instead and stay out of the run.

import { GCProfiler, getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** How much longer a budget is while Stryker runs the tests. */
export const STRYKER_SLOWDOWN = 20;

/** Whether Stryker runs the tests, on code it instrumented. */
export const INSTRUMENTED = process.env.STRYKER_MUTATOR_WORKER !== undefined;

/**
 * The time a test may take, in milliseconds: `ms`, or STRYKER_SLOWDOWN times it under Stryker,
 * whose test runner processes have STRYKER_MUTATOR_WORKER set.
 */
export function budget(ms: number): number {
  return INSTRUMENTED ? ms * STRYKER_SLOWDOWN : ms;
}

// A wall-clock budget fails on a loaded machine: with the whole suite running in parallel at load
// 15, a linear merge of 16,000 bookmarks took over 5 s against a 3 s budget. growth() compares the
// code with itself instead: eight times the input takes 7 to 10 times as long when the code is
// linear, 64 times when a quadratic part leads, and about 15 to 30 already when a quadratic part
// adds a second or two to the large size (a lookup by scan instead of by Map). Load and Stryker
// slow both sizes of a pair alike, so LINEAR_GROWTH needs no budget(); a test that uses growth()
// does several times the work, so its timeout does.
//
// The smallest ratio of the pairs, not the smallest large run over the smallest small run: under
// load (24 to 33) the latter gave up to 12.0 for the linear merge and export, against at most 8.9
// for the smallest ratio. The smallest ratio leans toward passing, as a spike in a small run
// lowers its pair's ratio: a quadratic export once gave 8.5 under load, though 17 or more in
// every other run.
//
// A full collection before each run (#1672): a large run leaves tens of MiB of dead objects
// behind (102 MiB over the four large runs of budget.test.ts), and without a collection a later
// run starts on them and pays for a mark-compact sized by the whole heap, not by its own work. On
// Node 22 the export's ratios then climbed pair by pair (7.8, 9.2, 12.0, idle, on Linux) and gave
// 13.9, 14.4, 12.6 on the macOS runner, though every step of the export visits each item once.
// With the collection the export's smallest ratio is 3.9 to 6.7 idle and 2.0 to 7.2 on two busy
// CPUs, on Node 22 and 26; the busy runs read lower because the collector's helper threads slow
// the small run that follows, which leans toward passing, as the smallest ratio already does. A
// namer that scans every name taken so far (a quadratic part) still fails at 25.8 to 40.2. The
// collection runs before `run` builds its input, outside the clock. `gc` comes as Jest's leak
// detector takes it, from a context made after `--expose-gc` is set, rather than from vitest's
// `execArgv`: Stryker's vitest runner uses worker threads, which refuse that flag at start.
//
// The collector's pauses during a run are left out too (#1692). Scavenges start when the young
// generation fills, so the small run of a pair can finish before the first one while the large
// run pays for several, each copying what the run keeps live: page-parts' text of 160,000 links
// had no collection in its small runs and two or three in its large ones, which read 9.5 to 10.8
// idle and over 12 on a busy runner, whose busy CPUs also slow the collector's helper threads.
// Without the pauses the same pairs read 7.4 to 8.3. The pauses are what V8's sizing of its
// heap costs at that moment, not the code's work; a quadratic part still does its extra work
// outside them. GCProfiler times each pause on the main thread, synchronously, so `prepare`
// builds the input before the profiler starts and only the code under test is counted.

/**
 * The most `growth()` may give for code that runs in linear time. It admits n log n as well:
 * log(16,000) / log(2,000) times 8 is about 10.2, so code that sorts sits near the limit.
 */
export const LINEAR_GROWTH = 12;

/** `gc()` as `node --expose-gc` defines it: a full garbage collection. */
export function collector(): () => void {
  setFlagsFromString("--expose-gc");
  return runInNewContext("gc") as () => void;
}

// A string made by `repeat`, `+` or a template is a rope (a V8 cons string), which V8 copies into
// one flat string the first time the code reads a character of it. Copied inside the clock, the
// rope of a large run lands in the large-object space (over 128 KiB), on pages mapped afresh for
// it, as the collection before each run hands the last ones back: agent-markdown's 400,000
// characters took 98 page faults in every large run and none in the small runs, whose copy fits
// pages the young generation already holds. Faults cost little on an idle Linux machine, but the
// macOS runner gave 25.0, 41.0, 25.9 for a heading parse that visits each character once (#1768),
// and on two CPUs shared with programs that map and free memory another of its inputs read 14.5,
// 14.7, 14.6, its large runs 9.3 ms against 3.4 ms idle. flat() makes that copy in `prepare`,
// outside the clock, as a reply read from the network arrives flat; the large runs then take no
// fault.
//
// A run is timed by two clocks, and the smaller reading counts (#1844). The wall clock also runs
// while the scheduler gives the CPU to another process, which happens to a run that outlasts its
// time slice. On two CPUs shared with four busy loops, agent-markdown's large runs of `[]]]]]]]`
// (4.6 ms of CPU) were switched out once or twice each and took 6.4 to 6.8 ms, while the small
// runs (0.6 ms) never were: the pairs read up to 11.4 by the wall clock and at most 7.9 in CPU
// time. A macOS time slice is 10 ms, and its runner gave 24.8, 15.9 and 21.7 for `[a]`. The
// process's CPU time (process.cpuUsage) leaves that wait out but adds what V8's other threads
// (the compiler, the collector's helpers) and the collector's pauses take. The pauses come off
// the wall clock alone: GCProfiler times them by the wall clock, so taken off the CPU time they
// would also take off a wait inside a pause, and could leave less than the run's own work, even
// below zero. Each reading can then only overcount the run's own work, so the smaller is the
// closer; a quadratic part is work that both count. process.threadCpuUsage would leave the other
// threads out, but on Linux it moves only at the scheduler's ticks (0.0 ms for a 0.4 ms run),
// while the process's reading is exact for the thread that asks. It counts one test file's
// threads only in a process of its own, as Vitest's default `forks` pool and Stryker's single
// worker run them; in a `threads` pool it would include other files' work, and the wall clock
// would count.

/** `text` as one flat string, so that the code under test reads it without copying it first. */
export function flat(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
}

/**
 * How many times longer the code under test takes for `size` than for `size / 8`. `prepare(n)`
 * builds the input outside the clock (a string through flat()) and returns the code under test,
 * which growth() times; each run starts from a collected heap, and the collector's pauses during
 * the run and the time it waited for a CPU are left out. One pair warms the JIT up (without it
 * the first small run is the slow one), then three pairs run back to back; the smallest ratio
 * counts, so one pair that load spared is enough, while a quadratic part is slow in every pair.
 * `ratios` lists them all, for the failure message.
 */
export function growth(prepare: (size: number) => () => unknown, size: number) {
  const collect = collector();
  const timed = (n: number) => {
    collect();
    const work = prepare(n);
    const profiler = new GCProfiler();
    profiler.start();
    const cpu = process.cpuUsage();
    const start = performance.now();
    work();
    const wall = performance.now() - start;
    const used = process.cpuUsage(cpu);
    const paused = profiler.stop().statistics.reduce((sum, gc) => sum + gc.cost, 0) / 1000;
    return Math.min(wall - paused, (used.user + used.system) / 1000);
  };
  const small = Math.round(size / 8);
  timed(small);
  timed(size);
  const ratios: number[] = [];
  for (let pair = 0; pair < 3; pair++) {
    const before = timed(small);
    ratios.push(timed(size) / before);
  }
  return {
    smallest: Math.min(...ratios),
    ratios: `ratios of ${size} to ${small}: ${ratios.map((r) => r.toFixed(1)).join(", ")}`,
  };
}

// Garbage the code makes in proportion to its input is a cost growth() cannot leave out (#1844).
// A run that overflows the young generation pays for scavenges, whose pauses growth() subtracts,
// and also for V8 growing the young generation it then allocates into: fresh pages, each a page
// fault inside the clock, which the small run of a pair never takes. agent-markdown's 400,000
// characters of `[a]` made a 104-byte regex match object per mark, 13.9 MB in a large run and
// 1.7 MB in a small one; the large run's young generation grew from 4 to 8 MiB with 988 page
// faults, and its pair read 11.6 on an idle Linux machine against 7.4 for the pairs whose young
// generation kept its size. Both of growth()'s clocks count a page fault. allocated() measures
// that garbage, so that a test can keep it out of the code rather than out of the clock.

// One collector for every call: a context made per call would be garbage that a collection
// during `work` counts as freed.
const collectBefore = collector();

/**
 * The bytes `work` allocates on the JavaScript heap, from a collected heap: what is left at its
 * end, plus what the collector freed while it ran.
 */
export function allocated(work: () => unknown): number {
  collectBefore();
  const profiler = new GCProfiler();
  profiler.start();
  const before = getHeapStatistics().used_heap_size;
  work();
  const after = getHeapStatistics().used_heap_size;
  const freed = profiler
    .stop()
    .statistics.reduce(
      (sum, gc) =>
        sum + gc.beforeGC.heapStatistics.usedHeapSize - gc.afterGC.heapStatistics.usedHeapSize,
      0,
    );
  return after - before + freed;
}
