### Startup benchmark (`tools/startup-bench`, spec startup-benchmark)

The startup benchmark launches Vimma as a user starts it and measures how long the window takes
to appear ([docs/specs/startup-benchmark.md](../specs/startup-benchmark.md)). It compares pairs
of launches, one of the working tree's build and one of the baseline's, seconds apart, because a
recorded number carries the speed and load of the machine that recorded it ("Bench baseline"
explains the same choice for the key-to-action bench).

The baseline is the commit `tools/startup-bench/baseline.json` pins, built once in a lane of its
own and reused, or a build that exists already (`--base-build`). Every pull request runs its
launch tests and one pair of `warm` in the e2e job, so a change that breaks the tool fails there,
and `startup-bench.yml` measures `main` every night ("The nightly run", below).

#### Running it

In a worktree with a lane (`npm run lane:setup`), on Linux:

```sh
npm run startup-bench -- --pairs 20 --json /tmp/startup.json
npm run startup-bench -- --base-build ../other-lane --pairs 10   # against a build you have
npm run startup-bench -- --base main --pairs 10                  # against main, built once
```

- `--cases <names>`: the cases to run, comma-separated (default: all four).
  - `warm`: a profile that has started once before, with one tab; the start that made it is not
    counted.
  - `fresh`: a new profile for every launch, as a user's first start; it shows the start page and
    the setup page, so it expects two tabs. Each profile is removed before the next is made.
  - `restore-30`: a session of 30 local pages in three workspaces of ten (main and two the tool
    creates, `bench-2` and `bench-3`), restored at start. The tool writes the pages into its
    temporary folder, seeds the session once and copies it back into the same profile folder
    before each launch, so every launch restores the same session.
  - `cache-dropped`: a warm profile whose `startupCache` folder is removed before each launch, as
    the first start after an update.
- `--pairs <n>`: pairs a case (default 20). A launch takes about 3 to 4 s, so 20 pairs of one
  case take about 2 min 30 s, and of all four about 10 min.
- `--json <file>`: every sample, the lost pairs and the summaries.
- `--base <commit>`: the baseline commit (default: the one `baseline.json` pins). Its build is
  made once in a baseline lane (below) and reused by every later run on the machine. `--base HEAD`
  launches the lane's own build on both sides, which measures the tool's own noise.
- `--base-build <dir>`: measure against a build that exists instead of building a commit: a
  lane (a worktree with an engine), an engine, an objdir, its `dist/bin` or the binary. Use it to
  compare against a second lane, such as one at `main`, without waiting for a build. The table
  names the commit of the checkout the build sits in. It excludes `--base`.
- `--check`: exit 1 when a metric of any case is past its threshold, and name it on stderr.
  `--report-only` prints the same lines under the table and exits 0. The thresholds are the
  spec's estimates (decision 11) until the nightly's first 30 nights measure a hosted runner's
  spread: `vimmaScript` +10 %; `firstPaint2`, `delayedStartupFinished` and `sessionRestored`
  +5 %, each with its whole interval past it; any increase of `vimmaModules`.

Before any launch it runs sync-core and sync-browser for the working tree, as `npm start` and
`npm run mochitest` do, so the lane's build loads the code the tree holds, never what the
git-ignored `erased/` and `core/` copies last received, such as the code before an edit or a
revert. A reused baseline lane runs its own commit's sync scripts the same way. A `--base-build`
is measured as its checkout's copies stand: after an edit there, run `npm run sync-core` and
`npm run sync-browser` in it first.

It exits 0 after a run, 1 when a case lost more than one pair in ten (or, with `--check`, a metric
regressed), 2 on a usage error, 3 when the run could not start (no build, a sync that failed, a
baseline that would not build, no Xvfb, a profile that would not start), and 128 plus the
signal's number after an interrupt.

#### The baseline lane

For `--base <commit>` other than `HEAD`, the command makes
`.claude/worktrees/startup-bench-base-<12 hex>` in the main checkout: a detached worktree at the
commit, its `npm ci`, and its own `npm run lane:setup -- --no-verify`, which copies the main
checkout's engine and builds the commit's chrome into it (about 2 min, most of it `npm ci`). Build
output goes to stderr. When it is done it writes `.startup-bench-ready` there, and every later run
on the machine, from any lane, reuses it. A baseline lane without that file is being built by
another run, or its build failed or was interrupted: the command refuses it and removes nothing,
so remove it by hand (below) when no other run is building it.

Both sides must run the same Firefox, because the lane copies the main checkout's engine: a
baseline commit on another Firefox version than `HEAD` is refused. After a Firefox update, move
`baseline.json` past it in a pull request that says why, or compare with `--base-build`.

Remove a baseline lane you no longer need from inside it, then from the main checkout:

```sh
(cd .claude/worktrees/startup-bench-base-<12 hex> && npm run lane:teardown)
git worktree remove --force .claude/worktrees/startup-bench-base-<12 hex>
```

It starts its own Xvfb from :100 up (or draws on `DISPLAY` when that is an Xvfb from :100 up),
with throwaway profiles and `HOME` under one temporary folder, and no request leaves the machine.
Every browser it started has exited and the folder is removed when it ends, also after an error
or an interrupt (`ctrl+c`, `SIGTERM`, a closed terminal). It never touches an installed Vimma,
its profile or a running Vimma.

The launch tests (`tools/startup-bench/test/launch.test.ts`) start real browsers, so `npm test`
skips them; run them with the lane's build (about 40 s):

```sh
VIMMA_STARTUP_BENCH_LAUNCH=1 npx vitest run tools/startup-bench
```

The e2e job runs the same launch tests on every pull request, then
`npm run startup-bench -- --cases warm --pairs 1 --base HEAD` (spec, decision 9). It checks no
number: one pair gives no statistic. It fails when a launch, a case's profile or the quit fails,
so a change that breaks the tool fails its own pull request.

#### The nightly run

`startup-bench.yml` runs at 03:07 UTC every day and by hand (`gh workflow run startup-bench.yml`).
It measures `main` against the commit `baseline.json` pins, all four cases of 20 pairs, on a
hosted runner (about 10 min: 5 for the two setups, 5 for the 160 launches). Its summary page shows the table, what
is past a threshold, the lost pairs and the commits since the last successful run; the artifact
`startup-bench` holds the same report, the JSON of every sample and the log, for 90 days.

- **Two builds, one Firefox.** The runner checks out `main`, adds a worktree at the baseline
  commit outside the workspace, verifies and unpacks the same Firefox tarball into each (it is
  downloaded once), and makes each commit's own artifact build, then runs
  `npm run startup-bench -- --report-only --base-build <the baseline's worktree>`. A lane cannot
  be made there, because a CI engine has no git history for the lane's reset. A baseline on
  another Firefox than `main` fails the run in its first minute: move `baseline.json` past the
  Firefox update.
- **Report only, for now.** The thresholds are the spec's estimates until the first 30 nights
  show a hosted runner's spread (spec, decision 11), so the run exits 0 when something is past
  them, and the job that keeps the issue does not start. The run fails when a case lost more than
  one pair in ten, or the benchmark could not run.
- **The issue, once the gate is on.** With `GATE: check` in the workflow (the spec's delivery 5),
  a run with a regression opens the one issue labelled `startup-regression`, or comments on it
  when it is open, with the report; the next run without one comments and closes it; a run that
  lost pairs leaves it as it is. A regressed run then fails, so the last successful run, whose
  commits the report lists from, is the last one without a regression. The job with the issue
  token runs no repository code: it posts the report the measuring job wrote.
- **When the issue opens:** read the listed commits for the change that made startup slower, and
  measure the suspect locally against its parent (`--base <parent> --cases <the case>`). A fix
  closes the issue at the next night. A slowdown that is accepted moves `baseline.json` past it,
  in a pull request that says why.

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
hosted runner is what the nightly workflow's first 30 nights measure (spec, decision 11). Its
first run (main at c67710944803 against d197f7398af1, 20 pairs a case, 1 January 2027) gave
first paint intervals no wider than 3.5 points: warm [-1.7 %, +0.8 %], restore-30 [-3.1 %,
+1.1 %], fresh [-7.2 %, -3.7 %] and cache-dropped [-5.6 %, -4.0 %]; and `vimmaScript` about
21 to 26 % faster on `main` in every case, with intervals under 6 points wide.

On the same machine, 10 pairs of each of the four cases with both sides on one build (4 min 23 s):
first paint's interval was within [-4 %, +6 %] for `warm`, [-11 %, +4 %] for `restore-30` and [-5 %,
+5 %] for `cache-dropped`, and [+0.4 %, +20 %] for `fresh`, whose first start writes a new profile
and varies the most. First paint's median was about 770 ms warm, 780 ms with 30 tabs restored, 1350
ms without a startup cache and 1500 ms on a first start; `vimmaScript` about 36, 36, 165 and 170 ms.
