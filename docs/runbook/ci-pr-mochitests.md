### PR mochitests (`e2e.yml`, ADR-010)

PRs run `tests/browser/` on an **artifact build**: our front end built on Mozilla's compiled
binaries for the release in `surfer.json`, on GitHub-hosted runners, in four shards (below). No
runner, secret or variable to set up. The whole suite locally, next to the full build (≈ 0.6 GB,
`engine/obj-artifact`):

```sh
npm run import
node tools/artifact-build/artifact-build.ts     # ~25 s warm; first run downloads 163 MB
npm run mochitest -- --artifact tests/browser/
```

It runs on every PR except one whose changes cannot reach the browser ("Pull requests the browser
jobs skip" above), a docs-only one included. For a PR opened with `GITHUB_TOKEN`, mark it ready
for review or `gh workflow run e2e.yml --ref <branch>`.

**The Linux jobs** ([#2005](https://github.com/vimma-browser/vimma/issues/2005)). The job
`suites` runs five jobs in parallel, each on a runner of its own:

- `mochitest (artifact build, Linux, shard 1/4)` to `shard 4/4`:
  `npm run mochitest -- --artifact --shard=N/4`, the same split of `tests/browser/` as the macOS
  shards ("macOS mochitests" in [ci-macos-mochitests.md](ci-macos-mochitests.md), "How the files
  are split");
- `e2e scenarios (artifact build, Linux)`: the e2e harness's own tests, `npm run e2e -- --artifact`,
  the site snapshot gate and the agent bench.

Each builds `vimma-ctl` (`browser_vimma_control.ts` needs it) and repeats the Firefox download,
the import, the checks and the artifact build, about 3 minutes. `fail-fast` is off, so one job's
failure does not cancel the others. The required check `mochitest (artifact build)` is a short
job that needs all five and fails unless every one succeeded, so ruleset "main" names the same
check as before. A change that cannot reach the browser skips the five and the check, which then
reports success. A skipped check counts as passed, and GitHub creates this one only once the five
end, so elsewhere it never skips: on a draft pull request, whose suites skip, it runs and fails
("Draft pull requests" in [ci-draft-pull-requests.md](ci-draft-pull-requests.md)), and on a
cancelled run of the pinned version (a pull request's, or a manual run without a version) it runs
(`always()`) and fails, so a head whose suites never finished cannot show it as passed. On a
cancelled run of another version (the upstream autopilot, the Beta canary) it does not run, so
their callers still read the run as cancelled.

**Why shards.** As one job, the green runs of 18 November to 4 December 2026 took 38.1 minutes
(median of 205; p95 45.1) against a 50-minute limit, and the mochitests step grew from 18.4 to
30.3 minutes in those days, about 0.75 minutes a day; on the head of #2006 the job took 47.7
minutes. Three shards use the macOS split unchanged (the same table, the same count), so each
shard holds the same files on both systems and an order dependency the split exposes shows on
both. On the Linux times of that run the three hold 12.6, 12.0 and 12.0 minutes of tests. A
shard job takes about 13 to 16 minutes and the e2e job about 10; the macOS shards, which also
queue for a Mac, end later. `timeout-minutes` is 25, about 1.5 times a shard on the slowest
measured runner.

**Why four.** By 30 December 2026 the three shards held 16.7 to 22.2 minutes of tests on the
Linux runner (57.8 in all on the runs of #2782), and shard 2's job reached the 25-minute limit
with tests still running. A better split could not fix that: on the macOS times the three were
already within 2 minutes of each other, and the Linux runner orders the files' times a little
differently. Four shards hold about 15 minutes of tests each, so a shard job takes about 18
minutes. When a shard's job approaches 20 minutes again, add a fifth shard to both matrices
(`--shard=N/5` in both mochitest steps) and a fifth `--part` to the aggregate's suite-results
step; the split needs no other change. One shard locally: `npm run mochitest -- --artifact
--shard=2/4`.

**Beta mode** (spec upstream-beta-canary, decision 4). Each Linux job hands over its part, its
steps context with its TBPL log or e2e report (artifact `suite-part-<part>`, kept a day), and the
aggregate combines them with `tools/upstream/suite-results.ts` into the one `suite-results`
artifact the canary reads. A step a job never reached, because an earlier one failed, is
recorded as `not run`; a job that was cancelled or timed out hands over nothing, and its suites
are recorded as `missing`.

What it does not cover: compiled-in build config (C++ defines such as `--version`'s display
version and `MOZ_APP_NAME`, `--disable-crashreporter`; ADR-010 "Known gaps"). Tests of that carry
`skip-if = ["artifact"]` in `tests/browser/browser.toml`. **Until the nightly runner is live they
run only locally**, so a PR touching `*.patch`, `configs/`, `moz.configure` or branding must
report plain `npm run mochitest -- tests/browser/` on the full build (PR template checkbox).

The tool checks Mozilla's index first and prints how long the release build stays indexed. If it
fails, the message names the revision from `engine/sourcestamp.txt` and the expiry: check that
`surfer.json` points at a real release. It also refuses a display version ending in `aN`/`bN`
or containing `esr`, which would make mach search the wrong tree.

Fork PRs run the same job with a read-only token and no secrets; GitHub asks you to approve
every run from an external contributor (Settings → Actions → General; the approval policy is
`all_external_contributors`).
