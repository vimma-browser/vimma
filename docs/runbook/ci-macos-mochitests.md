### macOS mochitests (`e2e.yml`, spec macos-build)

The job `mochitest-macos` runs the front-end tests on hosted Apple Silicon Macs (`macos-15`), as
sub-PR 1 of [macos-build](../specs/macos-build.md) describes, in four shards that run in
parallel on runners of their own: `mochitest (artifact build, macOS, shard 1/4)` to `shard 4/4`.
Each shard's steps: `npm ci`; in shard 1 only, the whole Vitest suite (`npm test`); GNU tar and
`gpgv` from Homebrew when the image lacks them; `tools/upstream/firefox-source.sh`;
`npm run import`; `node tools/artifact-build/artifact-build.ts`, which fetches Mozilla's
`macosx64-aarch64-opt` build of the same release; and `npm run mochitest -- --artifact --shard=N/4`, headless, with one
pref set (below). `df -k .` records the free disk before the download, after the unpack and after
the tests, because GitHub documents only 14 GB for hosted Macs. On a failure a shard uploads
`mochitest-macos-logs-N` for its number N (its TBPL log and the objdir's `config.log`, kept 7
days). `fail-fast` is off, so one shard's failure does not cancel the others.

**Why shards** ([#1569](https://github.com/vimma-browser/vimma/issues/1569)). As one job,
green runs took 35 to 44 minutes in November 2026, 33 of them in the mochitests. The hosted Mac is
a shared virtual machine with 3 vCPU and 7 GB, and its speed varies by 1.3 to 1.5 times between
runs, so one long job left every test close to its limits, and most macOS-only flakes that month
were timing failures on the slow runs. Larger macOS runners are billed and are not used.

**Why three** ([#2005](https://github.com/vimma-browser/vimma/issues/2005)). Two shards were
enough at first, and the suite then grew by about 0.85 minutes of mochitests a day per shard: in
the 331 green shard jobs of 1 to 4 December 2026 a shard took 30.1 minutes (median; p95 34.7, max
36.8), 22 of them in the mochitests, and jobs on slow runners were cancelled at the 37-minute
limit with tests still running. The two shards were within 1 % of each other, so a better split
could not help. Each shard also ran the same Vitest suite, about 3 minutes; it now runs in shard
1 only. Three shards of about 14 minutes of tests each, plus about 5 minutes of setup and the
artifact build (and Vitest in shard 1), use about as many macOS minutes per run as the two did.
The hosted Macs are also the scarce runner here (a shard waited up to 97 minutes for one in the
same days), which is why the count stays as low as the time limit allows. When the shards
approach their limit again, the next step is another entry in the matrix and `--shard=N/M`; the
split needs no other change. The Linux mochitests use the same split
([ci-pr-mochitests.md](ci-pr-mochitests.md), "The Linux jobs"); keep the two counts equal, so a
shard holds the same files on both.

**Why four.** On 30 December 2026 the Linux shards of the same split reached their 25-minute
limit ([ci-pr-mochitests.md](ci-pr-mochitests.md), "Why four"), and the counts stay equal. The
macOS shards then held 59.4 minutes of tests in all (3563 s), so four hold about 15 minutes each,
and a shard job takes about 20 to 23 minutes with its setup.

**How the files are split.** `--shard=N/M` (`tools/mochitest-shards.ts`) takes the test files of
`tests/browser/browser.toml` and assigns them, longest first, each to the shard with the least
time so far, using `tools/mochitest-times.json`: each file's median seconds over the 28 green
macOS shard jobs of 29 and 30 December 2026, from their `TEST_START` and `TEST_END` lines
(at least 1 s a file). A file the table does not
name, such as a new test, counts as the median file, so it lands in a shard without an edit to
the table. The split depends only on the manifest and the table. mach runs a shard's files in
the alphabetical order of their paths, not the manifest's order that a run of the whole
directory follows, so a file can run after files that never precede it in a full run: a file that
assumes nothing earlier left a row in the window fails only in some shard (`vimma-request-view`
in `browser_vimma_statusbar.ts`, [#2005](https://github.com/vimma-browser/vimma/issues/2005)).
With that table the four shards hold 890 to 891 s of tests each; mochitest's own
`--total-chunks`, which cuts the manifest into runs of equal file counts, left two halves 13 %
apart in November. When the shards drift apart by more than a few minutes, or the table
misses many files (a unit test fails at a tenth of the manifest), refresh the table from the
`TEST_START` and `TEST_END` lines of recent green job logs
(`gh api repos/vimma-browser/vimma/actions/jobs/<id>/logs`).

**Time limit.** `timeout-minutes` is 34, about 1.5 times a shard, as for the macOS build
([#1546](https://github.com/vimma-browser/vimma/issues/1546)): the growing suite does not hit the
limit, and a hung run still fails with its own log. When it was set, a shard of two took 23.6 to
27.2 minutes in three runs in November 2026 (median 24.5; about 16.4 of them in the mochitests),
against 40 to 44 minutes for the single job. It was 37 for three shards; with four, shard 1
(with Vitest) is expected at about 23 minutes and the others at about 20.

**Per-file time limit** ([#1570](https://github.com/vimma-browser/vimma/issues/1570)). The
shards pass `--setpref=testing.browserTestHarness.timeout=68`, so a test file's limit is 68 s
instead of the harness's 45 s, and a file's `requestLongerTimeout(n)` gives it 68 × n s. The
limits were set on Linux, and this runner varies: over 106 macOS jobs from 23 to 26 November 2026
(green and red, re-run attempts included), the median file took between 0.67 and 1.46 times its
own median time depending on the run, and the slowest times came close to 45 s or past it:

| File                                 | Median | Slowest | Linux median |
| ------------------------------------ | ------ | ------- | ------------ |
| `browser_vimma_workspace_desync.js`  | 25.2 s | 54.4 s  | 9.4 s        |
| `browser_vimma_insert_scroll.js`     | 23.7 s | 44.1 s  | 10.9 s       |
| `browser_vimma_hints.js`             | 26.6 s | 42.4 s  | 18.4 s       |
| `browser_vimma_insert_focus.js`      | 18.4 s | 41.8 s  | 13.9 s       |
| `browser_vimma_live_grep.js`         | 25.8 s | 38.3 s  | 20.0 s       |
| `browser_vimma_element.js`           | 19.6 s | 36.7 s  | 15.8 s       |
| `browser_vimma_cmdline.js`           | 19.8 s | 35.2 s  | 14.1 s       |
| `browser_vimma_mcp_prompt.js`        | 33.6 s | 35.1 s  | 33.4 s       |
| `browser_vimma_pdf_outline.js`       | 24.2 s | 34.4 s  | 17.8 s       |
| `browser_vimma_split_contract.js`    | 17.1 s | 33.7 s  | 6.2 s        |
| `browser_vimma_control.js`           | 23.9 s | 33.4 s  | 22.4 s       |
| `browser_vimma_workspace_restore.js` | 15.3 s | 32.3 s  | 6.6 s        |
| `browser_vimma_private_swap.js` (×2) | 53.0 s | 73.0 s  | 44.0 s       |

Those are the files whose slowest time left less than 1.5 times headroom under their limit. 1.5
times 45 s covers the runner's measured spread and leaves each of them at least 1.5 times
headroom over its slowest time (`browser_vimma_insert_scroll.js`: 44.1 s of 68). One setting for
the job, rather than `requestLongerTimeout` in each of these files, because the cause is the
runner and not the file: `requestLongerTimeout` would raise the limit on Linux as well, where
the same files have the headroom (their Linux medians in the table), and a new file would meet the same runner without one. Mozilla's
harness does the same for its slower builds (90 s for debug and ASan, 120 s for TSan). The Linux
job keeps 45 s, so a file that grows towards the limit still fails there first, and gets split.
The one file that ran past 45 s, `browser_vimma_workspace_desync.ts`, was split instead
([#1566](https://github.com/vimma-browser/vimma/issues/1566)): its three cases that close the
last window took half its time, and they are now `browser_vimma_workspace_desync_last_window.ts`.
The harness reads the pref (`testing.browserTestHarness.timeout`) directly; mach's `--timeout`
would set it too, but also cuts the no-output limit of the whole run to that value plus 30 s,
which a file with `requestLongerTimeout(6)` can need. Re-measure from the `TEST_START` and
`TEST_END` lines of recent job logs (`gh run view --log`, attempts included with
`gh api .../runs/<id>/jobs?filter=all`) when a file's slowest time comes within 1.5 times of 68 s.

It runs on every pull request except one the browser jobs skip ("Pull requests the browser jobs
skip"), gated by the same `changes` job as the Linux job, and on a manual run without a `firefox-version`. It does not run when `upstream.yml` or
`upstream-beta.yml` call `e2e.yml` with a version, because a macOS failure must never block a
Linux release (spec macos-build, decision 13). It does not build `vimma-ctl`, so
`browser_vimma_control.ts` skips there; vimma-ctl's own macOS tests run in `ci.yml` (`vimma-ctl
on macOS`). The e2e smoke scenarios run on macOS in the smoke jobs of `macos.yml` and
`release.yml` instead ("macOS build" below), against the built `.dmg`.

**Informational, not required.** The job is new and its runner type has no history in this
repository, so a flaky macOS run would otherwise block every pull request (spec macos-build,
decision 34). It fails visibly, with no `continue-on-error`, and the ruleset "main" must not list
it among the required checks ("Merging and branch protection" above). It becomes a candidate for
a required check once it has been green and not flaky for about two weeks, as the Linux job was.
The timeouts that kept it red on every run are explained below.

**Background tabs and QoS** ([#605](https://github.com/vimma-browser/vimma/issues/605)). Firefox
lowers a content process to background priority when none of its tabs is shown, and on macOS
(`threads.lower_mainthread_priority_in_background`, on by default there and off on Linux
releases) it also moves that process's main thread to the background QoS class. A real Mac runs
those threads on its efficiency cores. The hosted runner is a virtual machine with three
identical cores, where they starve: the job failed on every pull request, each time in a few of
the files that load or read hidden tabs (the agent workspace's, the MCP tools', live grep's
window scope), as fixed waits of 5 s, the 20 s page load of an agent read or the 45 s file limit
ran out. An A/B run of the same commit had 15 failures with the default and 1 with the pref off.
Two changes follow from it:

- Agent commands raise the content process of the tab they work on to foreground priority while
  they run (`raisePriority` in `ctl/agent-waits.mts`, through `nsIRemoteTab.priorityHint`, as the
  tab switcher does for a tab about to be shown), so an agent on a real Mac is not slowed by
  this either. `browser_vimma_mcp_agent.ts` checks it on every platform.
- The job runs the mochitests with
  `--setpref=threads.lower_mainthread_priority_in_background.enabled=false`, because a test's own
  loads and page scripts in hidden tabs measure the runner's scheduler rather than Vimma.

A failure in a hidden-tab test on this job is therefore a real one again. A test that reads
what a background tab's process sends the parent (session history, a title, typed keys) waits
for it, as `TabStateFlusher.flush` or a polled value does, instead of reading it once.

**A slower machine, not a different one.** The runner's main thread is often busy for longer
than on Linux, and the remaining flakes all came from that, each with a fix in the code or in
what a test waits for:

- A page-first key (`ctrl+l`) pressed into a tab whose content process is still starting was
  lost: Firefox sends a page that is not ready for input no key and dispatches the keypress at
  the `<browser>` again, and Vimma waited for a reply that never came. Vimma now runs the key
  from that second keypress (`browser_vimma_browser_keys.ts`,
  `a_page_first_key_runs_in_a_tab_whose_process_is_still_starting`; it was the tabstrip file's
  first `ctrl+l`, right after `browser_vimma_tab_search.ts` started new processes).
- A Hyprland request timed out when the main thread was held past its 500 ms (a window opening)
  with the reply already queued behind the timer. The 500 ms now count in steps of at most
  50 ms, so time the main thread was held does not use them up (`HyprIpc.sys.mts`;
  `browser_vimma_private_swap.ts`, `a_reply_held_up_by_a_busy_main_thread_still_counts`).
- The toolbar's overflow menu was compared after a fixed 300 ms while CustomizableUI was still
  moving buttons, one layout flush per button. The test now waits for
  `overflowable.isHandlingOverflow()` to end, as Firefox's own tests do.
- A focus wait lost its target in a tab opened a moment before. A new tab starts on the initial
  `about:blank`, and its page then replaces that document with a new window global, after the
  tab shows in the side panel and while `webProgress` reports no load. SpecialPowers'
  `EnsureFocus`, sent to the first document, failed with "Actor 'SpecialPowers' destroyed".
  `browser_vimma_tabline.ts` now waits until each tab it opens has its page's document
  ([#1350](https://github.com/vimma-browser/vimma/issues/1350)).
- A wait for a reload ended on the document the reload was about to replace. pdf.js sends
  `textlayerrendered` once for each page it draws, page 2 a few milliseconds after page 1; a wait
  for that event, set for the next reload before the previous load had drawn page 2, took page 2's
  event, and the focus wait that followed failed with "Actor 'SpecialPowers' destroyed" when the reload replaced the
  document. `browser_vimma_pdf_keys.ts` now waits until the window global is replaced and the new
  document has drawn a text layer ([#1511](https://github.com/vimma-browser/vimma/issues/1511)).
- The harness lists repeating timers once as the run starts, and a repeating timer is out of
  that list while it fires: ConfigHost's poll firing at that moment was reported as left by the
  first file (`browser_vimma_a11y.ts`). The poll is now a one-shot timer set again at each tick.
- A tab switch takes 300 to 400 ms here, and tests acted on the tab before it was shown. A page
  that is not active yet has `navigator.credentials.create` turned down with `NotAllowedError`
  at once, so the security key prompt never came (`browser_vimma_webauthn_prompts.ts`); a click
  into an add-on's frame reached nothing (`browser_vimma_extension_frames.ts`,
  `browser_vimma_login_guard.ts`); and a scroll followed by `f` was checked before the page had
  drawn it (`browser_vimma_hints_scroll.ts`). `focusContent` and `clickInFrame` now wait for the
  selected tab with `tabShown` in `head.ts`, and `VIMMA_SLOW_TAB_SWITCH` reproduces such a switch
  on Linux ("Testing" in [testing.md](testing.md)).
- Live grep's picker closes as Enter's jump begins; the jump then waits for its tab switch and
  its frame, and ends the other frames. A step pressed after the picker closed could see those
  ends during its own jump (`browser_vimma_live_grep.ts`). The tests now wait until the jump is
  done.
- pdf.js draws a page's text layer and its links (the annotation layer) side by side, the links
  after a second request to its worker. A wait for the text layer ended before the links were
  drawn, and `f` labelled only the toolbar (`browser_vimma_pdf_marks.ts`). Its load now waits for
  both layers, as Mozilla's own pdf.js tests do.

A new flake on this job is looked for in the same places first: an event or reply that a busy
main thread delays, a tab switch the test did not wait for, and a fixed wait that a test should
replace with the condition it waits for.

When it fails:

- **Vitest:** a test that assumes Linux (a path, `/proc`, a shell tool). Make the test or the
  code portable, or gate the macOS difference on `process.platform === "darwin"`; never loosen a
  Linux expectation.
- **Source, import or artifact build:** compare with the Linux job in the same run. If only macOS
  fails, read the step log and `config.log`; a missing Taskcluster index for
  `macosx64-aarch64-opt` means Mozilla's build for that revision has expired or does not exist.
- **Mochitests:** reproduce on a Mac with "Building on macOS" in
  [CONTRIBUTING.md](../../CONTRIBUTING.md). Fix the test or the code; a test that cannot pass on
  macOS gets `skip-if = ["os == 'mac'"]` in `tests/browser/browser.toml` with a comment naming
  its issue.

**Merging past a red shard.** The macOS shards are not required checks, and a red shard does not
block a merge when all of these hold: the failing test is in a file the pull request does not
touch, and `main` also shows that failure (a recent run on `main` or on another pull request).
The failure then gets an issue labelled `flaky` and `owner:mac` (or a comment on the existing
one), the pull request body names it, and the shard is re-run at most once. A failure in a file
the pull request touches still blocks the merge, as does a failure that `main` does not show. The
reason: these are shared 3-vCPU runners whose speed varies by 1.3 to 1.5 times between runs, so
an unrelated timing failure there says more about the runner than about the change.
