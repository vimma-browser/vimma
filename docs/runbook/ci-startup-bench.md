### Startup benchmark (`tools/startup-bench`, spec startup-benchmark)

The startup benchmark launches Vimma as a user starts it and measures how long the window takes
to appear ([docs/specs/startup-benchmark.md](../specs/startup-benchmark.md)). It compares pairs
of launches, one of the working tree's build and one of the baseline's, seconds apart, because a
recorded number carries the speed and load of the machine that recorded it ("Bench baseline"
explains the same choice for the key-to-action bench).

This version measures the tool's own noise: both sides launch the lane's artifact build, each
with its own profiles (`--base HEAD`). Building the baseline commit, `--check`, the other cases
and the nightly workflow follow in the spec's later deliveries.

#### Running it

In a worktree with a lane (`npm run lane:setup`), on Linux:

```sh
npm run startup-bench -- --pairs 20 --json /tmp/startup.json
```

- `--cases warm`: the cases to run, comma-separated. `warm` is a profile that has started once
  before, with one tab; the start that made it is not counted.
- `--pairs <n>`: pairs a case (default 20). A launch takes about 3 to 4 s, so 20 pairs of `warm`
  take about 2 min 30 s.
- `--json <file>`: every sample, the lost pairs and the summaries.
- `--base HEAD`: the baseline commit; only the working tree's own commit for now.

It exits 0 after a run, 1 when a case lost more than one pair in ten, 2 on a usage error, 3 when
the run could not start (no build, no Xvfb, a profile that would not start), and 128 plus the
signal's number after an interrupt.

It starts its own Xvfb from :100 up (or draws on `DISPLAY` when that is an Xvfb from :100 up),
with throwaway profiles and `HOME` under one temporary folder, and no request leaves the machine.
Every browser it started has exited and the folder is removed when it ends, also after an error
or an interrupt (`ctrl+c`, `SIGTERM`, a closed terminal). It never touches an installed Vimma,
its profile or a running Vimma.

The launch tests (`tools/startup-bench/test/launch.test.ts`) start real browsers, so `npm test`
skips them; run them with the lane's build:

```sh
VIMMA_STARTUP_BENCH_LAUNCH=1 npx vitest run tools/startup-bench
```

#### Reading the table

```text
case  metric                  head  base  change  95 % interval       pairs
warm  firstPaint2             1129  1297  +0.0 %  [-4.9 %, +7.1 %]       20
warm  vimmaScript               96   103  -2.4 %  [-12.9 %, +6.1 %]      20
warm  vimmaModules             330   330      +0                         20
```

- **Metrics**, in milliseconds since the process started: `main` and `createTopLevelWindow`
  come before any of Vimma's code and only show that both sides ran on the same machine state;
  `firstPaint2` (the window's first paint), `delayedStartupFinished` and `sessionRestored` are what
  the user feels; `vimmaScript` is the run of `vimma.js`, between its `vimma-script-start` and
  `vimma-script-end` marks; `vimmaModules` counts Vimma's modules loaded once the session is
  restored.
- **head** and **base** are each side's median, for reading only. They can differ by more than
  the change when the machine's load moved during the run: the change compares each pair's two
  launches, which ran seconds apart.
- **change** is the median of the pairs' ratios (head over base), and the **interval** is its
  95 % bootstrap interval with a fixed seed, so the same samples print the same table. A change
  counts only when its whole interval lies past a threshold (spec, decision 6). For
  `vimmaModules` the change is the difference in modules, which does not vary between launches.
- **Lost pairs** are listed under the table with their reason (a launch that failed, timed out,
  or restored another number of tabs than the case makes). The command exits 1 when a case lost
  more than one pair in ten.

#### Noise measured so far

On a developer machine (16 threads) that ran other jobs at the same time, 20 pairs of `warm`
with both sides on one build: first paint between 957 and 5236 ms over the 40 launches, around a
median of 1211 ms, and a paired change of 0.0 % with an interval of [-4.9 %, +7.1 %];
`vimmaScript` between 75 and 464 ms, around 97 ms, interval [-12.9 %, +6.1 %]. The noise on a
hosted runner is what the nightly workflow's first 30 nights measure (spec, decision 11).
