# Spec: startup-benchmark

Status: accepted (deliveries 1 to 4 built: the launcher, the four cases, the statistics, the
baseline lane, `--base-build`, `baseline.json`, `--check`, the smoke run in the e2e job, and the
nightly workflow with its report, report only) · Area: tools (`tools/startup-bench/` (new), `package.json`), chrome
(`src/browser/base/content/vimma/vimma.js`, two `performance.mark` calls), CI
(`.github/workflows/startup-bench.yml` (new), `.github/workflows/e2e.yml`), docs
(`docs/runbook/`, `ARCHITECTURE.md`) · Upstream patches: none · ADR: none

Issue: [#2739](https://github.com/vimma-browser/vimma/issues/2739)

## Summary

A benchmark launches Vimma the way a user starts it and measures how long the window takes to
appear, against the same measurement of a baseline commit taken in the same run. It runs every
night and opens an issue when startup has become slower, so that a regression is found within a
day of the change that caused it instead of by a user some releases later.

## Problem

Vimma has two performance checks: key-to-action in `vimma-core` (`npm run bench`) and
key-to-paint in the window (`browser_vimma_perf.ts`). Neither starts the browser, so nothing
measures startup. A startup investigation found Vimma's first paint about 320 ms behind the
Firefox it is built on (1270 ms against 950 ms, warm profile, on a machine that ran other jobs),
with about 116 ms spent in Vimma's window script `vimma.js` and 299 of Vimma's modules loaded
before the first paint. That cost had built up one static import at a time, and no check saw it
grow. The numbers were taken with a throwaway script and temporary probes, which no one can run
again.

Two things make startup hard to check:

- **A recorded number does not work.** GitHub's hosted runners differ by more than 10 % from job
  to job on unchanged code, which is why the key-to-action bench measures the baseline commit
  alongside the working tree in the same processes (`tools/bench/bench.ts`, its header; #342). A
  browser launch is noisier than a function call: in 20 warm launches on one machine, `vimma.js`
  ranged from 98 to 270 ms around a median of 111 ms.
- **The effect is small against the whole.** #2733 removed 19 ms from `vimma.js`, which is 17 %
  of the script but under 2 % of the time to first paint. A gate on first paint alone would not
  have seen it.

## Behaviour

1. `npm run startup-bench` launches the lane's build under Xvfb with throwaway profiles, once for
   the working tree and once for the baseline commit in each pair, and prints one row a case and
   metric: both medians, the paired change and its interval. It **must not** read or write an
   installed Vimma, its profile or a running Vimma's socket.
2. It takes `--base <commit>` (default: the commit in `tools/startup-bench/baseline.json`) or
   `--base-build <dir>` (decision 15), `--cases <names>`, `--pairs <n>`, `--json <file>`,
   `--check` and `--report-only`.
3. The cases are:
   - `warm`: a profile that has started once before; the launch that made it is not counted.
   - `fresh`: a new profile for every launch, as a user's first start, the first-run welcome
     included.
   - `restore-30`: a profile whose last session held 30 tabs in three workspaces of ten, pages of
     local fixture files, restored at start.
   - `cache-dropped`: a warm profile whose `startupCache` folder is removed before each launch,
     as the first start after an update.
4. Each launch records, in milliseconds since the process started: `main`,
   `createTopLevelWindow`, `firstPaint2` and `sessionRestored` from
   `Services.startup.getStartupInfo()`; `delayedStartupFinished` from Glean's
   `browserTimings.startupTimeline`; the duration of `vimma.js` from its two marks; and the
   number of Vimma modules loaded when the read happens. It also records the number of tabs,
   the number of tabs whose page loaded, and the number of content processes, so that a case
   that restored something else than it should is seen.
5. A launch that fails, times out or restores the wrong number of tabs **must** be reported as an
   error and left out of the statistics, and the run **must** fail when more than one pair in ten
   of a case is lost.
6. With `--check`, the command exits 1 when a gated metric of any case regresses past its
   threshold (Design, decision 6), and prints which.
7. Every browser the command started **must** have exited when the command ends, also after an
   error or an interrupt, and its profiles are removed.
8. The nightly workflow runs `--check` on `main`, after its first 30 nights (behaviour 10). A
   regression opens the one issue labelled `startup-regression`, or adds a comment to it, with
   the table, the baseline commit and the commits since the last run without a regression. A
   later run without a regression closes it. No pull request is blocked by it.
9. With `--check`, a case that regresses **must** be measured again in the same run with twice
   the pairs, and counts as a regression only when the second measurement is also past the
   threshold; the output shows both.
10. With `--report-only`, as the workflow runs it for its first 30 nights, the command prints and
    saves the same table, exits 0 on a regression, and the workflow opens no issue.

## Research

Checked against the engine tree of Firefox 162.0.2 and Vimma's `main` at #2733.

- **The startup timeline.** `nsIAppStartup.getStartupInfo()`
  (`toolkit/components/startup/public/nsIAppStartup.idl:273`) returns the events of
  `toolkit/components/startup/StartupTimeline.h` as dates: `process`, `main`,
  `createTopLevelWindow` (line 22), `firstPaint2` (line 19) and `sessionRestored` (line 21) among
  them.
- **Delayed startup.** `browser/base/content/browser-init.js:784` sets
  `Glean.browserTimings.startupTimeline.delayedStartupFinished` when the first window's delayed
  startup ends. It is readable in the parent process with `testGetValue()`.
- **Marionette** is started with the `-marionette` argument and speaks length-prefixed JSON over
  a loopback port (`marionette.port`). Running a script in the chrome context needs
  `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` in the environment
  (`remote/components/RemoteAgent.sys.mjs:28`,
  `remote/shared/webdriver/Assert.sys.mjs:130`). `Marionette:Quit`
  (`remote/marionette/driver.sys.mjs:4748`) quits the browser cleanly, which writes the session
  that `restore-30` restores. A working launcher of about 260 lines, written for the
  investigation, proved the approach on the artifact build, the release build and Firefox: free
  port, `user.js` prefs, connect with retry, one `WebDriver:ExecuteAsyncScript` that awaits
  `delayedStartupPromise` and `SessionStore.promiseAllWindowsRestored`, then quit.
- **The artifact build is the right subject for a nightly check.** It runs Firefox's own
  optimised binaries with Vimma's chrome, which is where Vimma's startup cost comes from: in the
  investigation it painted at 1186 ms, and at 954 ms with `vimma.js` skipped, against 950 ms for
  Firefox. It builds in minutes on a hosted runner, as the e2e job does. A cost that only a full
  build has (a `mozconfig` or packaging change) is outside what it sees.
- **How the key-to-action bench pairs** (`tools/bench/bench.ts`, `tools/bench/compare.ts`): both
  sides run in the same processes, sample by sample, in an order that alternates between
  processes to cancel the lean of the load order, and the change is the median of the paired
  ratios. The same principles carry over; the same code does not, because a browser launch
  cannot share a process with another.
- **Firefox's own startup recorder** (`browser/components/StartupRecorder.sys.mjs`) exists only
  in Nightly, Developer Edition and debug builds, so the module count is read with
  `Cu.loadedESModules` (`js/xpconnect/idl/xpccomponents.idl:789`) by the harness.
- Not checked: the launch-to-launch noise of each metric on a hosted runner (decisions 11
  and 12 depend on it; the first delivery measures it), the job's run time on a hosted runner
  (estimated below from local launches), and whether Firefox trusts a profile's startup cache
  after the chrome files under the same build have changed (decision 3 avoids the question).

## Design

1. **Marionette launches and reads, in a tool of its own.** `tools/startup-bench/` holds the
   launcher, the cases, the statistics and the command, in TypeScript that Node runs unbuilt
   (ADR-025). Marionette is used because the measurement must not depend on the thing it
   measures: the control socket starts only after delayed startup and only with its pref, and it
   has no command that reads the startup timeline. Rejected: the e2e harness's launcher with a
   new control-socket command, because a timing command on the socket is a product surface for a
   test's sake, and turning the socket on changes what starts. Rejected: a mochitest, because
   the mochitest harness starts the browser itself, with its own prefs and extensions, and a test
   cannot restart it.
2. **`vimma.js` marks its own start and end.** Two `performance.mark` calls
   (`vimma-script-start`, `vimma-script-end`) in the window script, read by the harness with
   `performance.getEntriesByName`. The script's duration is the metric that moves when Vimma's
   code changes and the one the investigation had to add probes for; a mark costs microseconds
   and exposes nothing outside the chrome window. Rejected: profiler markers, because reading
   them needs the profiler running, which changes the timing.
3. **Each side has its own build directory and its own profiles.** The command builds the
   baseline commit's chrome into a second copy of the lane's engine and launches the two builds
   in turn. Two directories, because swapping source files under one build between launches
   would leave both sides' compiled code in caches keyed by the same URLs (Research, not
   checked), and would put a rebuild between the two launches of a pair, when the point of
   pairing is that they run seconds apart. The Firefox binaries are the same files on both
   sides, so only Vimma's code differs. Rejected: one engine whose source files the tool swaps
   between blocks of launches, with a profile a side, because it needs the unchecked cache
   behaviour to hold and separates the two sides of a comparison by a rebuild; it remains the
   fallback if a second copy does not fit a hosted runner's disk.
4. **Pairs, interleaved, in alternating order.** A pair is one launch of each side, back to
   back; pair `n` starts with the working tree when `n` is even and with the baseline when it is
   odd, because the second launch of a pair finds the binaries in the page cache hot and the
   order would otherwise lean the result. The cases rotate within a round (one pair of each case,
   then the next round), so that a change in the runner's load during the run falls on all cases
   and both sides. Default: 20 pairs a case.
5. **The statistic is the median of the paired ratios, with an interval.** For each metric, each
   pair gives working tree over baseline; the result is the median of those ratios and a 95 %
   bootstrap interval of that median over the pairs (a fixed seed, so a rerun of the same samples
   prints the same table). The median, because a launch that hit a slow disk or a busy core is an
   outlier on one side only; the interval, because the gate must tell a real change from the
   spread of 20 pairs. Absolute medians are printed for reading, and never gated.
6. **Three kinds of metric, gated differently.**
   - The number of Vimma modules loaded is deterministic: any increase over the baseline is
     reported, and no interval is needed.
   - `vimma.js` duration is Vimma's own code: a regression is a paired change whose whole
     interval lies above the threshold.
   - `firstPaint2`, `delayedStartupFinished` and `sessionRestored` are what the user feels but
     carry the whole browser's noise: gated the same way with their own threshold.
     `main` and `createTopLevelWindow` happen before any Vimma code runs and are printed only,
     as the check that the two sides ran on the same machine state.

   The thresholds are decision 11. They differ by kind because one threshold would be either
   deaf to a 17 % change in Vimma's script or loud about 2 % of first-paint noise.

7. **The baseline is a pinned commit.** `tools/startup-bench/baseline.json` names it, as
   `packages/vimma-core/bench/baseline.json` does for the key-to-action bench, and it moves in a
   pull request whose body says why (after a release, or after an accepted slowdown). A pinned
   commit makes every accepted regression a reviewed change and catches slow drift, since the
   comparison does not follow `main`. Rejected: the latest release tag, because the comparison
   would restart at every release and a slowdown spread over several releases would never be
   seen. Rejected: the commit of the previous night's run, because a slowdown that arrives in
   steps under the threshold would never be seen; the issue's list of commits since the last
   good run gives most of what it offers.
8. **Nightly, in a workflow of its own.** `startup-bench.yml` runs on a schedule and on
   `workflow_dispatch`, builds the artifact build as the e2e job does, runs
   `npm run startup-bench -- --check --json`, uploads the JSON, and a second job with
   `issues: write` opens, updates or closes the issue (behaviour 8). It is not a job of
   `nightly.yml`, because that workflow signs and publishes and builds only when `main` changed,
   and a job that launches browsers 160 times has no place beside signing keys. It is not run on
   pull requests, because four cases of 20 pairs are about 13 minutes of launches (estimated
   from 5 s a launch locally) on top of the build, for a signal that one night's delay does not
   weaken. The release runbook gains a line to look at the issue before releasing. Rejected: a
   job whose failure fails the nightly, because it would hold back a nightly build for a
   measurement. Rejected: a required check on the release pull request, because it finds a
   regression weeks after its cause.
9. **A smoke run on pull requests keeps the tool working.** The e2e job runs
   `npm run startup-bench -- --cases warm --pairs 1 --base HEAD` without `--check`: two launches
   that prove the launcher, the read and the quit still work against the current build, so that
   a change that breaks the harness fails its own pull request and not the next night.
10. **The seeded session is made by the tool, from fixture files.** `restore-30` creates its
    profile by launching once, creating two workspaces, opening ten `file://` fixture pages in
    each of the three, and quitting through Marionette; the launches that follow restore it. The
    pages are local files, so that no launch touches the network and a site's speed is not part
    of the number. The seed profile is copied for each launch, because a restored session that
    was itself saved by a measured launch would drift from run to run.

11. **Report only for 30 nights, then thresholds from the measured spread.** For its first 30
    nights the workflow runs with `--report-only` (behaviour 10), because the noise of a whole
    launch on a hosted runner has not been measured, and a gate that raises false alarms in its
    first week is ignored afterwards. The thresholds are then set from the spread seen on
    unchanged code, and are these unless the 30 nights say otherwise: `vimma.js` more than 10 %
    slower; first paint, delayed startup or session restore more than 5 % slower; any new module
    before the first paint; each with its whole interval past the threshold. Rejected: gating
    from the first night at these numbers, because they are estimates. Rejected: looser
    thresholds of 20 % and 10 %, because they would have missed the 17 % change of #2733.
12. **A regression is confirmed in the same job.** A case past its threshold is measured again
    at once with twice the pairs, and the issue opens only when the second measurement agrees
    (behaviour 9), because this costs no day and a false alarm has to happen twice running, on
    fresh samples. Rejected: opening the issue after one measurement, because one noisy night
    would open it. Rejected: waiting for two nights in a row, because it delays every real
    regression by a day.
13. **A fourth case measures the first start after an update.** `cache-dropped` removes the
    profile's `startupCache` folder before each launch, because every user pays this start once
    a release, its cost follows the amount of source loaded (in the investigation `vimma.js`
    took 359 ms against 116 ms), and the lazy-loading work (#2738) has a target for it.
    Rejected: three cases, because that target would then have no measurement.
14. **Linux only.** The tool and the workflow run on Linux, because the tool depends on Xvfb for
    a window nobody sees and the macOS runners are the scarcer ones. macOS is a follow-up issue
    once the Linux numbers are trusted. Rejected: both platforms from the start, because the
    noise and the thresholds would have to be found twice before either is known.

15. **The baseline lane is shared, and a build that exists can stand in for it.** For a commit
    other than `HEAD`, the command makes a detached worktree at
    `.claude/worktrees/startup-bench-base-<12 hex>` (the commit's first 12 hex digits) in the main
    checkout and runs that commit's
    own `npm ci` and lane setup there, which copy the main checkout's engine and build the
    commit's chrome; a file written at the end marks it ready, and every later run on the machine
    reuses it. The commit's own lane setup, because its import matches its tree. In the main
    checkout and named by the commit, because the lanes of one machine compare against the same
    baseline, and a lane built for each would cost a build per lane. A lane that is not ready, or
    that sits at another commit, is refused and never removed, because another run may be
    building it. A baseline commit on another Firefox version than `HEAD` is refused, because the
    lane copies the main checkout's engine, which only matches `HEAD`'s Firefox, and decision 3
    keeps Firefox's binaries the same on both sides; `baseline.json` moves past a Firefox update.
    `--base-build <dir>` measures against a build that exists instead (a lane, an engine, an
    objdir, its `dist/bin` or the binary), with the commit of the checkout it sits in, because
    comparing a change against a second lane at `main` is the common case while developing and
    that lane is already built. Rejected: an environment variable naming the baseline's binary,
    because it is invisible in the command and in the table. Rejected: removing the baseline lane
    at the end of each run, because the next run would build it again.
16. **The module count is gated as read.** The count is read when delayed startup and the
    session restore are done, so the increase `--check` gates counts modules loaded after the
    first paint too, and a module moved from before the first paint to after it shows no change.
    Reading the count at the first paint would need a probe in the measured code, against
    decision 2's two marks.
17. **The confirming measurement waits for the thresholds.** Until delivery 5, `--check` reports
    a case past its threshold on one measurement (behaviour 9 comes with delivery 5), because
    the thresholds are estimates until the report-only nights and a second measurement against
    an estimate adds run time without adding certainty.

18. **The cases' profiles, as built.** `restore-30` writes its 30 pages into the run's own
    temporary folder, so that a run depends on no file outside it, and seeds its session in the
    profile folder the launches use, copying the seed back into that same folder before each
    launch, because a profile records its own path (its add-on and cache files) and a copy at
    another path would start as a moved profile, which no user's start is. A workspace is a
    container, so the seed opens each workspace's pages in that workspace's container. `fresh`
    expects the two tabs of a first start (the start page and the setup page) and removes each
    profile before making the next, because 40 first-start profiles of about 50 MB each would
    take 2 GB of the about 7 GB a hosted runner has left after the build. Without `--cases`, a
    run measures all four cases, as the nightly workflow runs them. The e2e job's smoke run
    (decision 9) also runs the launch tests, because they cover what one warm pair does not
    (each case's profile, no browser left after an error or an interrupt), and with its switch
    set a missing build fails them instead of skipping them.

19. **The nightly builds the baseline from its own checkout.** On the hosted runner,
    `startup-bench.yml` adds a worktree at the baseline commit, verifies and unpacks the same
    Firefox tarball into it as into `main`'s checkout (downloaded once), makes that commit's own
    artifact build, and passes it with `--base-build`; the workflow refuses a baseline on another
    Firefox than `main` itself, since `--base-build` cannot check it. Not the baseline lane of
    decision 15, because a lane resets its engine copy with the engine's git history, which a CI
    engine does not have (`tools/upstream/firefox-source.sh` unpacks without it), and a second
    unpack of a verified tarball gives the same clean tree without that history. The two engines
    need about 14 GB, which the runner has once its Android SDK and .NET are removed. The report
    lists the commits since the last successful run of the workflow, because the run fails on a
    regression (with `--check`) and on lost pairs, so that run is the last one without a
    regression, and it needs no state kept between runs.

## Security and privacy

The tool starts browsers with Marionette and system access enabled, which gives whoever reaches
the port full control of that browser. It does so only for the processes it starts itself, on a
loopback port, with a throwaway profile and a throwaway `HOME`, and it ends them (behaviour 7);
the product gains no switch, pref or command. The two marks in `vimma.js` are visible only to
chrome code. The profiles' prefs turn off telemetry upload, update checks and the default-browser
check, and the cases load local files only, so a run makes no request to the network. The
workflow has no secret; its measuring job has `contents: read` and `actions: read` (to find the
last successful run), and only the reporting job has `issues: write`, in which no repository
code runs. The issue's text is the tool's own table, commit ids and the subjects of `main`'s
commits, never page content; the subjects sit in a code block, where GitHub notifies no `@name`
and links no `#number`.

## Tests

Written first and seen to fail.

- **vitest** `tools/startup-bench/test/stats.test.ts`:
  - `the_paired_change_is_the_median_of_the_pair_ratios`
  - `a_slow_outlier_on_one_side_does_not_move_the_result`
  - `the_interval_is_the_same_for_the_same_samples`
  - `a_ten_per_cent_slowdown_in_noisy_samples_is_a_regression`
  - `unchanged_code_in_noisy_samples_is_not_a_regression` (over 200 seeded sample sets)
  - `a_new_module_is_reported_without_an_interval`
  - `a_case_that_lost_more_than_one_pair_in_ten_fails_the_run` (behaviour 5)
  - `a_regression_counts_only_when_twice_the_pairs_agree` (behaviour 9)
- **vitest** `tools/startup-bench/test/marionette.test.ts`, against a fake server:
  - `frames_are_length_prefixed_json`
  - `a_reply_split_over_two_packets_is_read_whole`
  - `an_error_reply_rejects_the_command`
- **vitest** `tools/startup-bench/test/base.test.ts` (decision 15): the build found from a lane,
  an engine, an objdir, a `dist/bin` or the binary; the baseline lane made once, reused when
  ready, refused when half made or at another commit; the baseline commit from `baseline.json`
  and its Firefox version from `surfer.json`.
- **vitest** `tools/startup-bench/test/order.test.ts`:
  - `pairs_alternate_which_side_starts`, `cases_rotate_within_a_round` (decision 4)
- **vitest** `tools/startup-bench/test/cli.test.ts`:
  - `check_exits_1_on_a_regression_and_names_it` (behaviour 6)
  - `an_unknown_case_or_commit_is_refused_before_any_launch` (behaviour 2)
  - `report_only_exits_0_on_a_regression` (behaviour 10)
- **Tool run against the lane's build** (`tools/startup-bench/test/launch.test.ts`, run by the
  e2e job, skipped without a build):
  - `a_warm_launch_reports_every_metric` (behaviour 4)
  - `restore_30_restores_30_tabs_in_three_workspaces` (behaviours 3 and 5)
  - `cache_dropped_starts_without_a_startup_cache` (behaviour 3)
  - `no_browser_is_left_after_an_error` (behaviour 7)
- **vitest** `tools/startup-bench/test/nightly-report.test.ts` (the workflow's report): the
  table, the baseline and the commits since the last successful run; commit subjects in a code
  block; the run's status (`regressed`, `incomplete`, `clean`).
- **vitest** `tools/test/startup-bench-workflow.test.ts`:
  - `the_measuring_job_has_no_secret_and_cannot_write` and
    `the_report_opens_updates_and_closes_one_issue` (behaviour 8)
  - `a_report_only_run_opens_no_issue` (behaviour 10)

## Docs and changelog

- `docs/runbook/ci-startup-bench.md` (new): how to run it, how to read the table, what to do when
  the issue opens, how and when to move the baseline.
- `docs/runbook/ci-releases.md`: a line to look at the `startup-regression` issue before a
  release.
- `ARCHITECTURE.md`: `tools/startup-bench/` and the workflow (arch-lint names both).
- `docs/review-checklist.md`: no change; the check is nightly.
- `docs/guide.md` and the changelog: nothing user-visible.

## Delivery

1. The launcher, the `warm` case and the statistics, with `npm run startup-bench` printing the
   table (no gate, no baseline build: `--base HEAD` measures the tool's own noise). Its pull
   request reports the noise of each metric on a hosted runner.
2. The baseline side (decision 3), `baseline.json` and `--check`.
3. The `fresh`, `restore-30` and `cache-dropped` cases, and the smoke run in the e2e job.
4. `startup-bench.yml` running `--report-only`, the issue report behind it, and the runbook
   pages.
5. After 30 nights: the thresholds set from the measured spread (decision 11), `--check` in the
   workflow with the confirming measurement (decision 12). `Status: implemented`.

## Open questions

None.
