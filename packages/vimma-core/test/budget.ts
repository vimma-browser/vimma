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
// A full collection before each side (#1672): a large run leaves tens of MiB of dead objects behind
// (102 MiB over the four large runs of budget.test.ts), and without a collection a later run starts
// on them and pays for a mark-compact sized by the whole heap, not by its own work. On Node 22 the
// export's ratios then climbed pair by pair (7.8, 9.2, 12.0, idle, on Linux) and gave 13.9, 14.4,
// 12.6 on the macOS runner, though every step of the export visits each item once. With the
// collection the export's smallest ratio was 3.9 to 6.7 idle and 2.0 to 7.2 on two busy CPUs, on
// Node 22 and 26, with one small run per pair; the busy runs read lower because the collector's
// helper threads slow the small run that follows, which leans toward passing, as the smallest ratio
// already does. A namer that scans every name taken so far (a quadratic part) still fails at 25.8
// to 40.2. The collection runs before `prepare` builds inputs, outside the clock. `gc` comes as
// Jest's leak detector takes it, from a context made after `--expose-gc` is set, rather than from
// vitest's `execArgv`: Stryker's vitest runner uses worker threads, which refuse that flag at
// start.
//
// The collector's pauses during a run are left out too (#1692). Scavenges start when the young
// generation fills, so a single small run could finish before the first one while the large run
// paid for several, each copying what the run keeps live: page-parts' text of 160,000 links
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
// Each side of a pair is timed by two clocks, and the smaller reading counts (#1844). The wall
// clock also runs while the scheduler gives the CPU to another process, which happens to a run that
// outlasts its time slice. On two CPUs shared with four busy loops, agent-markdown's large runs of
// `[]]]]]]]` (4.6 ms of CPU) were switched out once or twice each and took 6.4 to 6.8 ms, while the
// small runs (0.6 ms) never were: the pairs read up to 11.4 by the wall clock and at most 7.9 in
// CPU time. A macOS time slice is 10 ms, and its runner gave 24.8, 15.9 and 21.7 for `[a]`. The
// process's CPU time (process.cpuUsage) leaves that wait out but adds what V8's other threads (the
// compiler, the collector's helpers) and the collector's pauses take. The pauses come off the wall
// clock alone: GCProfiler times them by the wall clock, so taken off the CPU time they would also
// take off a wait inside a pause, and could leave less than the run's own work, even below zero.
// Each reading can then only overcount the run's own work, so the smaller is the closer; a
// quadratic part is work that both count. Each side of a pair takes its own smaller reading
// (#1873), so a large side that waited is read by the CPU time, with the other threads' work,
// against small runs read by the wall clock without it: that reads linear code a little high, the
// price of never counting a side's wait. Reading both sides by the clock that reads the large run
// lower counted a small side's wait whenever only the small side waited: on two CPUs shared with
// four busy loops, a scan of every key seen so far (a quadratic part) read 27.4 at its lowest that
// way, against 35.4 by each side's own reading. Reading both by the CPU time whenever either side
// waited counted the collector's work on its own threads: budget.test.ts's large run that collects
// read up to 590 in one pair. process.threadCpuUsage would leave the other threads out, but on
// Linux it moves only at the scheduler's ticks (0.0 ms for a 0.4 ms run), while the process's
// reading is exact for the thread that asks. It counts one test file's threads only in a process of
// its own, as Vitest's default `forks` pool and Stryker's single worker run them; in a `threads`
// pool it would include other files' work, and the wall clock would count.

/** `text` as one flat string, so that the code under test reads it without copying it first. */
export function flat(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
}

// Eight small runs stand against each large run (#1873). On the macOS runner the same work does not
// take the same time from one moment to the next: a loop of register arithmetic took 3.0 ms at its
// fastest, 3.35 ms at the median of 300 runs, 4.9 ms at the 90th percentile and 12.4 ms at most,
// and the main thread's own CPU time swung as much as the wall clock did, so the slowness is not a
// wait that either clock leaves out. A small run of 5 ms then falls in a fast moment or a slow one
// on its own, while the large run of 50 ms averages over many, so one pair's ratio swung by itself:
// the openapi index's single pairs read 4.5 to 12.1 there (10th to 90th percentile of 45), 5 of
// them over 12, and the smallest of three pairs was over 12 in about one run in 200, for the index
// and for agent-markdown and page-parts alike. Eight small runs back to back, each on an input of
// its own, last as long as the large run and meet slow spells as often: the same pairs read 5.7 to
// 9.9, 1 of 45 over 12. Interleaved with growth() as it was, with one small run per pair, 77 times
// each on two macOS runners, the smallest of three pairs was over 12 in 4 calls with one small run
// (page-parts' find twice, agent-markdown's `[a]` and budget.test.ts's collecting check once each)
// and in none with eight; agent-markdown's pairs over 12 fell from 31 to 19 of 231, page-parts'
// from 40 to 16. Both sides also allocate as much, so they collect as often, and the small runs'
// results are kept until the eighth ends, as the large run keeps its own until it ends. The ratio
// keeps its scale: eight times the large run over the eight small runs, about 8 for linear code, 64
// for quadratic code (eight runs of an eighth of the input cost an eighth of one run of the whole),
// and a fixed cost per run weighs as it did with one small run.

// The code under test is a function that every run calls, as a module's function is, and
// `prepare` returns a call of it, not a loop of its own (#1873). V8 optimizes a function while it
// runs, and the two sides of a pair reach its optimized code in different ways: each of eight
// small runs enters it on its next call, while one large run leaves unoptimized code only by
// on-stack replacement in the middle of its loop, later. A function that lives across the runs is
// optimized in the warm-up and stays so, while a closure made in `prepare` is a new function for
// every run. budget.test.ts's sum over 800,000 items, written as such a closure, was optimized
// again in every side of a pair (V8's --trace-opt), and its large runs took 4 to 9 ms of CPU on an
// idle machine and 16 to 24 ms in 11 of 12 runs with 16 busy loops on 16 CPUs, against 1.0 to 1.2
// ms and 2.1 to 3.6 ms as one function that every run called. Under that load its smallest ratio
// was 12.2 to 16.7, over the limit in 5 of 6 runs; as one function, 51 of its 54 pairs read 7.2 to
// 8.8.
//
// The warm-up runs the large size first. A large input can take a path the small ones never
// took, as budget.test.ts's large runs end in a collection or a sleep, and V8 then throws away
// the code it optimized from the small runs alone, at the large run's end. Warmed up with the
// small runs first, the first pair's small runs paid for optimizing it again, and that pair read
// 1.7 to 3.4 under load: a pair that low would hide a quadratic part, as the smallest ratio
// counts. After a large warm-up, the small warm-up runs optimize the code for both sizes outside
// the clock, and the same first pair read 7.2 to 8.8.

/** How many times the large size is the small one, and how many small runs stand against it. */
const RUNS = 8;

// Seven pairs, and the smallest ratio counts (#1873). Eight small runs against one large run read
// code close to its true growth, and code that sorts sits near the limit (LINEAR_GROWTH):
// bookmarks-merge.test.ts's merge took 14.0 µs per bookmark at 2,000 and 17.3 µs at 16,000 on
// Linux, and on the macOS runner its pairs read 10.5 at the median, 39 of 231 over 12. They varied
// independently within a call (all three over 11 in 2 of 77 calls, against 3.3 expected), so the
// smallest of three would be over 12 in about one call in 200, of five in one in 7,300, and of
// seven in one in 250,000. A quadratic part is slow in every pair: the openapi index with a scan of
// the operations found so far read 14.2 to 26.8 in each of the 30 pairs of six runs with 16 busy
// loops on 16 CPUs, and 14.5 to 41.1 in each of 231 pairs on the macOS runner.
//
// growth() stops at the first pair under LINEAR_GROWTH: the smallest ratio is then under the limit
// whatever the later pairs read, so they could not change a check's outcome. Linear code usually
// pays for one pair after the warm-up, and only code that reads over the limit in its first six
// pairs runs all seven. Run in full, seven pairs took 68 s of agent-markdown's check of unmatched
// marks under CI's coverage, against 15 s with one small run and three pairs.

/** How many pairs growth() times at most after its warm-up; the smallest ratio counts. */
export const PAIRS = 7;

/**
 * How many times longer the code under test takes for `size` than for `size / 8`. `prepare(n)`
 * builds an input outside the clock (a string through flat()) and returns a call of the code
 * under test, a function that outlives the runs; growth() times it once for `size`, and eight
 * times back to back for `size / 8`, each on an input of its own. Each side starts from a
 * collected heap, and the collector's pauses during it and the time it waited for a CPU are left
 * out. One large run, then eight small ones, warm the JIT up (without them the first runs are the
 * slow ones), then up to seven pairs run back to back, until one reads under LINEAR_GROWTH; the
 * smallest ratio counts, so one pair that load spared is enough, while a quadratic part is slow in
 * every pair. `pairs` lists the ratios of the pairs run, and `ratios` the same to one decimal, for
 * the failure message. Since growth() stops at the first pair under LINEAR_GROWTH, `smallest`
 * means something only against that limit.
 */
export function growth(prepare: (size: number) => () => unknown, size: number) {
  const collect = collector();
  const timed = (n: number, runs: number) => {
    collect();
    const works = Array.from({ length: runs }, () => prepare(n));
    const results: unknown[] = [];
    const profiler = new GCProfiler();
    profiler.start();
    const cpu = process.cpuUsage();
    const start = performance.now();
    for (const work of works) results.push(work());
    const wall = performance.now() - start;
    const used = process.cpuUsage(cpu);
    const paused = profiler.stop().statistics.reduce((sum, gc) => sum + gc.cost, 0) / 1000;
    return Math.min(wall - paused, (used.user + used.system) / 1000);
  };
  const small = Math.round(size / RUNS);
  timed(size, 1);
  timed(small, RUNS);
  const ratios: number[] = [];
  for (let pair = 0; pair < PAIRS && ratios.every((r) => r >= LINEAR_GROWTH); pair++) {
    const before = timed(small, RUNS);
    ratios.push((RUNS * timed(size, 1)) / before);
  }
  return {
    smallest: Math.min(...ratios),
    pairs: ratios,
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
