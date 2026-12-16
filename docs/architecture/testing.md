# Testing: from a pull request to the nightly runs

This page follows a change through Vimma's tests: what a contributor runs before pushing, what
each pull request runs and which of those checks the ruleset requires, and what runs later on a
schedule. For each layer it says what the layer proves, where it runs, and how to run it
locally, and it ends with what no layer covers. [ARCHITECTURE.md](../../ARCHITECTURE.md),
"Testing", is the one-table summary and "Automation and release infrastructure" lists every
workflow; the commands are in [CONTRIBUTING.md](../../CONTRIBUTING.md), "Testing", and the
procedures, switches and recovery in [docs/runbook/](../runbook/README.md), "Testing" and "CI and
automation". The specs are [m0-pipeline](../specs/m0-pipeline.md),
[ci-quality-gates](../specs/ci-quality-gates.md), [m0-e2e-harness](../specs/m0-e2e-harness.md),
[m7-fuzzing](../specs/m7-fuzzing.md) and [site-compat](../specs/site-compat.md), and the decision
to test pull requests on artifact builds is [ADR-010](../adr/010-pr-artifact-builds.md).

```mermaid
sequenceDiagram
  participant Dev as Contributor
  participant CI as ci.yml, check job
  participant E2E as e2e.yml, Linux jobs
  participant Scan as semgrep, CodeQL, key guard
  participant Main as main
  participant Sched as nightly, fuzz, sites, mutation
  Dev->>Dev: npm test, typecheck, lint, one mochitest file
  Dev->>CI: push the pull request
  CI->>CI: lint, typecheck, Vitest with coverage, bench, cargo, licences, commitlint
  Dev->>E2E: the same push
  E2E->>E2E: artifact build; three mochitest shards; e2e, site snapshots, agent bench
  Dev->>Scan: the same push
  CI-->>Main: required: lint, typecheck, test, commitlint, licences
  E2E-->>Main: required: mochitest (artifact build)
  Scan-->>Main: required: Semgrep, both CodeQL analyses, the key guard
  Note over E2E,Main: mochitest-macos only reports
  Main->>CI: push to main: skipped when a pull request passed the same tree
  Main->>Sched: on a schedule: full build, fuzzing, live sites, mutants
```

## The required checks

The ruleset on `main` (`gh api repos/vimma-browser/vimma/rules/branches/main` shows the current one)
requires these checks: `lint, typecheck, test, commitlint, licences` (the `check` job of `ci.yml`),
`mochitest (artifact build)` (`e2e.yml`), the Semgrep scan, the two CodeQL analyses, and
`Mozilla release key unchanged or approved` (`key-guard.yml`). Green checks are not all a merge
needs: the ruleset also blocks one while CodeQL reports a security alert of high severity or more,
or another alert at error level, and while a review thread is unresolved. A docs-only pull request
(`tools/ci/docs-only.mjs`, as the base branch has it) skips the steps Markdown cannot affect and the
mochitest jobs, and each still reports success. The same classifier skips the mochitest jobs for a
pull request whose every path is one the browser jobs never read (an allowlist of workflows,
tooling and configs), and vimma-ctl's cargo steps when none of its inputs changed. The `opened` and `synchronize` events of a draft skip
the slow suites, the Linux mochitest shards with the e2e job, the Semgrep scan and both CodeQL
analyses, until the pull request is marked ready; `mochitest (artifact build)` then reports a
failure, the others success. The details are in docs/runbook/,
"Docs-only pull requests", "Draft pull requests" and "Once per tree".

## 1. Unit tests: Vitest

**What it proves.** vimma-core's logic, with no Firefox: the dispatcher, keymap, config and
theme parsing, the workspace and pane models, the control protocol validator, the agent gate's
queue, update manifests and the rest; and the Node tools under `tools/`, including tests of the
workflows themselves (`tools/test/`) and the e2e harness against a fake control server.

**Where.** `vitest.config.ts` takes every `*.test.mjs` under `packages/**/test/` and
`tools/**/test/`, and every `*.test.ts` under `packages/vimma-core/test/` and `tools/**/test/`,
with a global setup (`tools/test/tmp-guard.ts`) that fails a test leaving files in its temporary
folder. The `check` job runs `npm run coverage`, which fails below 90 % of lines, functions, branches and statements
in `packages/vimma-core/src/` (the vendored smol-toml excluded).
There is no coverage figure for the browser code.

**Locally.** `npm test`, or `npx vitest run <file>`.

## 2. Properties and fuzzing

**What it proves.** That the parsers of outside input (the control protocol, `config.toml`, the
routing rules, key notation, the command line, the Omarchy theme reader, agent keys, and
vimma-ctl's JSON and protocol decoders) hold their invariants on generated input: a result is
either well formed or a located error, never an exception, and an accepted value holds only what
the schema allows.

**Where.** The fast-check properties in `packages/vimma-core/test/fuzz/` go through `harness.ts`:
in every Vitest run they use a fixed seed (`FIXED_SEED`), so a red run is red again on a re-run, and
`RUNS` (100) cases times each property's `weight`, which takes most to 500, 1000 or 2000 cases and a
slow one to 20. `properties.test.ts` holds more properties of the key notation and the dispatcher.
On the Rust side, `tools/vimma-ctl/tests/protocol_props.rs` and `mcp_props.rs` use proptest and run
with `cargo test`. `fuzz.yml` runs both sets every night (02:41 UTC) from a random seed with many
more cases; a failure uploads the seed and the failing cases and opens or comments on one issue
labelled `fuzz-failure`.

**Locally.** `VIMMA_FUZZ_SEED=<seed> npx vitest run packages/vimma-core/test/fuzz`, and
docs/runbook/ci-fuzzing.md, "Fuzzing: reproducing a failing seed".

## 3. Contract fixtures

**What it proves.** That a file or message written by one version is read correctly by the next,
and that the browser and `vimma-ctl` agree on the protocol.

**Where.** `tests/contract/` holds the fixtures by version: `config/v1/` and `v2/` (valid files,
invalid ones and their expected errors, for the `schema` line older config.toml files carry),
`control/v1/` and `v2/`, `state/v1/` (the window snapshot), `workspaces/v1/` (the definitions
file), and sample Omarchy themes in `theme/`. vimma-core's tests
read them all (for example [contract.test.ts](../../packages/vimma-core/test/contract.test.ts)),
and vimma-ctl's tests in `tools/vimma-ctl/src/protocol.rs` and `src/mcp/` read the `control/` ones,
so both sides of the socket check the same lines. A new version of a format adds a folder;
config.toml has no version any more, since its keys only grow (#1379).

**Locally.** `npm test` and `cargo test` in `tools/vimma-ctl`.

## 4. vimma-ctl: Rust

**What it proves.** The CLI, the MCP server's argument checks and tool list, the protocol client
and the discovery file checks, against a fake server.

**Where.** The `check` job runs `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D
warnings`, `cargo test --locked` and the crate licence check. The job `vimma-ctl on macOS` runs
clippy and the tests on a Mac and is not required.

**Locally.** `cargo test` and `cargo clippy -- -D warnings` in `tools/vimma-ctl`.

## 5. The bench gate

**What it proves.** That core's key-to-action time stays under 50 µs a key and does not regress:
the suite no more than 10 % slower than the baseline commit, and no case more than 25 %.

**Where.** A step of the `check` job, `npm run bench -- --check` (`tools/bench/bench.ts`, cases
in `packages/vimma-core/bench/cases.mjs`). It measures the working tree and the baseline commit
named in `baseline.json` in the same processes, so the runner's speed cancels out. Why it does
not flake and how to move the baseline on purpose: docs/runbook/ci-bench-baseline.md, "Bench
baseline".

**Locally.** `npm run bench`.

## 6. Mochitests on an artifact build

**What it proves.** The browser code in a real Firefox: key capture and dispatch, every runner,
the actors in real pages, the UI, workspaces and panes over real tabs, the control socket and the
agent gate, theme and config loading. The files are `tests/browser/browser_vimma_*.js` with their
`file_vimma_*` fixtures, each listed in `tests/browser/browser.toml`. `browser_vimma_perf.js`
also checks key-to-paint times against budgets set from CI runs.

**Where.** Three jobs of `e2e.yml` on hosted Linux runners, `mochitest (artifact build, Linux,
shard 1/3)` to `shard 3/3`, which the required check `mochitest (artifact build)` needs. Each
downloads Firefox's source for `surfer.json`'s release and checks it
(`tools/upstream/firefox-source.sh`), runs `npm run import`, makes the artifact build
(`tools/artifact-build/artifact-build.ts`: Vimma's front end over Mozilla's compiled binaries
for the same release), and runs its third of the suite,
`npm run mochitest -- --artifact --shard=N/3`, with `VIMMA_REQUIRE_CTL=1`, so the vimma-ctl task
fails rather than skips. Files that test
compiled-in parts are marked `skip-if = ["artifact"]` in `browser.toml` (at present the crash
reporter, the `--version` line and the updater); `nightly.yml` runs the whole suite on a full
build. The separate job `mochitest-macos` only reports: on three hosted Macs at once, as
`mochitest (artifact build, macOS, shard 1/3)` to `shard 3/3`, it runs a third of the same suite
each (`--shard=N/3`, split by file on measured times) and `npm test` in shard 1, without
`vimma-ctl` (so `browser_vimma_control.js` skips), and it has no draft skip.

**Locally.** In a worktree, `npm run lane:setup` once (a copy of the primary checkout's engine,
docs/runbook/parallel-browser-lanes.md, "Parallel browser lanes"), then
`npm run mochitest -- --artifact tests/browser/browser_vimma_<name>.js`. A suspected race: the
same file with `--repeat=N` on two busy CPUs (docs/runbook/testing.md, "Mochitests that send keys to
a page").

**Time limit.** The harness stops a file after 45 s, and the rest of the suite with it. A file
that runs about 15 s on a quiet runner can pass that on a loaded machine, so heavy pages get
files of their own: each `about:preferences` tab builds its pane on the parent's main thread,
which takes seconds under load, so the Settings tests are in
`browser_vimma_firefox_settings_trim.js` and `browser_vimma_firefox_settings_hidden.js`, and a
test opens each pane once (#992). `requestLongerTimeout(N)` is the last resort, with its reason
in a comment; both files take `2` for their Settings tabs.

**Hidden surfaces.** A test that Vimma hides one of Firefox's surfaces shows that Vimma's rule is
what hides it: a bare `display: none` check passes whatever Vimma's rules say once Firefox hides
the element itself (`hidden`, a group's `data-hidden-by-setting-group`, a pane not shown).
`browser_vimma_firefox_settings_hidden.js` takes `firefox-pages.css` off the page, waits for
Firefox to show the surface, then asserts `display: none` with the sheet back (#997);
`browser_vimma_settings_managed.js` checks only an element with nothing on it or above it that
Firefox hides.

**Type checking.** `npm run typecheck` checks the mochitests and their helpers too, without a
browser: `tests/tsconfig.json` with the harness's globals declared in `types/mochitest/`
(`harness.d.ts` for `add_task`, `Assert`, `BrowserTestUtils`, `SpecialPowers` and the rest,
`firefox.d.ts` for the Firefox members only tests use, `vimma.d.ts` for Vimma's types a test
names, and `head.d.ts`, which `npm run gen-mochitest-head` generates from the `head*.js` files),
and `types/vimma-modules.d.ts`, which `npm run gen-vimma-modules` generates from `jar.mn` and
vimma-core's layout. The head files themselves are checked in `tests/tsconfig.head.json`, with
the same options except `noUnusedLocals`, which is off: tsc checks each file as a module, so a
head file's helpers, which only the tests use, would read as unused. eslint's `no-unused-vars`
checks those against each head file's `/* exported */` list.
Every file in the program, a new one included, must be free of type errors. The `.sjs` handlers
that httpd.js runs to serve test pages are checked by `tools/sjs-typecheck.ts`: tsc reads no
`.sjs` file, so it checks byte-for-byte `.js` copies in a temporary folder with
`tests/tsconfig.json`'s options except `noUnusedLocals`, which is off (httpd.js calls a handler's
`handleRequest` by name), and reports each error at the `.sjs` file's own line. That
program has Firefox's declarations and the sandbox's globals (`getState`, `setSharedState` and
the rest, in `types/sjs/`), not the harness's. It also has the DOM lib, so a DOM global the
sandbox lacks (`setTimeout`, `document`) is not caught; a handler that waits uses `nsITimer`.
`Assert.equal` and its kin take an expected value of
the actual one's type, and `Assert.ok` refuses a promise, so a test that compares a value with
the wrong kind of thing, or asserts on a promise it forgot to await, fails the check.
`ChromeUtils.importESModule` with a literal `chrome://browser/content/vimma/` URL returns the
type of the module that URL serves (`types/vimma-modules.d.ts` maps each one to its source), so a
call into one of Vimma's modules, the members a test reads from it and the JSDoc types a test
gives those values are checked against the product's own JSDoc; a literal Vimma URL that the map
does not have (a typo) is an error. A Firefox module's URL gives the members the product and
the tests read of it: `types/firefox-modules.d.ts` for a module the product imports too,
`types/mochitest/firefox-test-modules.d.ts` for one only the tests import. A URL neither map has
gives `unknown`, as in the product's check, and `tools/test/vimma-modules.test.ts` fails on a
literal one. A head file's own imports reach the tests through `head.d.ts`, whose generator
emits a destructured `importESModule` as `any`; a head file that
shares a Vimma module with its tests types it by name instead (`/** @type
{VimmaModules["<url>"]["<export>"]} */ const X = ChromeUtils.importESModule("<url>").X;`, as
`head_vimma_grep.js` does), and `head.d.ts` keeps that type. The declarations themselves are
checked too:
`tests/tsconfig.json` turns off the root's `skipLibCheck`, because an error in a
`types/mochitest/*.d.ts` file (a wrong import path, a member read off a type that may be null) would
make the type it declares `any`, and every annotation naming that type would check nothing, with no
error shown. Not checked: a module imported from a URL held in a variable, and what the product
itself types loosely: an agent question's `what` (a `Record` of `any`, as the question line reads
it), a child's console entries before the parent checks them. A test that knows more than the
product's type (a window whose workspaces are built, a workspace with its container, a check that
was refused) casts to a named type from `vimma.d.ts`, such as `LiveWorkspaces`, `ContainedWorkspace`
or `RefusedUpdate`, which says what it assumes.

## 7. End-to-end scenarios and screenshots

**What it proves.** That a real build, started as a user starts it with a fresh profile, does
what a scenario says, driven only from outside through the control socket, and that the screens
it photographs match their baselines.

**Where.** In the job `e2e scenarios (artifact build, Linux)` of `e2e.yml`, beside the mochitest
shards and with the same setup, which the required check `mochitest (artifact build)` also needs:
first the harness's own tests (`npx vitest run tools/e2e/`, with a real Xvfb and vimma-ctl), then
the scenarios, `npm run e2e -- --artifact`. `tools/e2e/e2e.ts` runs each JSON scenario in
`tests/e2e/scenarios/` in its own temporary profile and browser under its own Xvfb, sends keys
and reads state with vimma-ctl, and can restart the browser on the same profile, or kill it as a
crash would. A screenshot is compared with `tests/e2e/baselines/<name>.png` (`screenshot.ts`): a
pixel differs when a channel is more than 2 off, and more than 0.5 % of differing pixels fails.
A scenario marked pending is reported as a notice and passes nothing; the suite has a 7.5-minute
budget; `--update-baselines` is refused when `CI` is set, so a baseline changes only in a
reviewed commit that says why.

The browser gets an allowlisted environment (`browserEnv` in `launcher.ts`): none of the
desktop's scaling, theme, locale or Wayland variables, but fixed ones (`LANG=C.UTF-8`, `TZ=UTC`,
`GTK_THEME=Adwaita`) and `HOME` inside the profile; the profile pins the pixel ratio and a light
theme.
On Linux the browser renders with the fonts vendored in `tests/e2e/fonts/`, and the fixture
pages are served on the fixed port 28471 (a second run on the machine stops with a message
rather than take another port), so two runs draw the same pixels. A baseline comes from CI's
runner: CI compares with it at 0.00 %, and a local run at up to 0.13 % (the line under the
toolbar, drawn in a GTK colour, and the system's FreeType). A scenario carries on past a screenshot that differs and fails at its end, so one CI run
supplies every image of a re-record (docs/runbook/testing.md, "End-to-end tests", "Baselines").

The same job then runs the site snapshot gate (section 8) and the agent bench with its scripted
provider (`npm run agent-bench -- --artifact --check --lists L04 --two-shops`,
[docs/agent-bench.md](../agent-bench.md)),
which needs no model.

**Locally.** `npm run e2e -- --xvfb --artifact --filter <name>`; throwaway scenarios with
`--scenarios`, `--baselines` and `--out` in folders of your own.

## 8. Site compatibility

**What it proves.** That hints, scrolling, find, `yy`, insert and Esc, and `ctrl+b` work on real
sites, and that Vimma's code logs no error there.

**Where.** Two layers of `tools/sites/`. The snapshot gate in `e2e.yml`,
`npm run sites -- --offline --artifact`, replays pages recorded in `tests/e2e/fixtures/sites/`
with every host but 127.0.0.1 unreachable, and fails the pull request when a check that passed
on the recording fails now. The live suite, `sites.yml`, loads every site of
`tools/sites/sites.json` each night (04:30 UTC); it is a report, never a gate, and a new
regression against the previous night opens or updates one issue labelled `site-compat`.

**Locally.** The offline gate, `npm run sites -- --offline --artifact`. The live suite belongs to
the nightly runner: repeated visits from one address draw the sites' bot checks.

## 9. Mutation testing

**What it proves.** Whether core's tests notice a change to the code: Stryker mutates
`packages/vimma-core/src/` (not the vendored parser) and runs the tests against each mutant.

**Where.** `mutation.yml`, Sundays at 04:23 UTC, incremental from the last run's results and
from scratch on the first Sunday of a month. Surviving mutants go into one issue labelled
`mutation`, rewritten by each run (`tools/mutation/report.ts`); they never fail the run, only a
broken Stryker run does.

**Locally.** `npm run mutation`; reading the report: docs/runbook/ci-mutation-testing.md, "Mutation testing".

## 10. The rest of a pull request's checks

The `check` job also runs eslint, prettier, the wording checks (`tools/md-wording/`), spec-lint,
arch-lint, changelog-lint, a check that the generated docs are current (`npm run gen-docs`), the
Python tests of the upstream tools (`npm run test:py`), the test links of
[docs/security/](../security/README.md) (`npm run security-links`), the npm and crate licence checks,
the MPL headers and commitlint. Semgrep and CodeQL scan the code. The workflows that build
packages (`pkgbuild.yml`, `flatpak.yml`, `macos.yml`) have triggers of their own, listed in
ARCHITECTURE.md.

## What is not covered

- **Full builds on pull requests.** Pull requests test the front end on Mozilla's binaries. A
  change to a `.patch`, C++, `moz.build`, `configs/` or branding is compiled only by a full
  build: the nightly, the macOS build of `macos.yml`, a release, or the contributor's own full
  build, whose mochitest run the pull request must report
  ([CONTRIBUTING.md](../../CONTRIBUTING.md), "Testing"). The nightly runs in the night (about
  00:00 to 02:00 UTC) only while the repository variable `NIGHTLY_ENABLED` is `true`. Its `changes` job
  (`tools/update/nightly-change.ts`) skips a scheduled build only when public nightlies are on
  and the rolling release already records the same commit and Firefox version; anything else,
  a doubt included, builds.
- **The updater end to end.** The e2e updater scenarios need a `VIMMA_UPDATES=1` build packaged
  with `mach package`, which no pull request job makes; they are reported pending in CI and run
  by hand (docs/runbook/testing.md, "End-to-end tests").
- **macOS.** Its mochitest job reports without blocking, and its e2e runs headless, without
  screenshots, in the smoke jobs of `macos.yml` and `release.yml`.
- **Window managers and desktops.** The e2e browser runs on X11 under Xvfb at one size and one pixel
  ratio, so Wayland and HiDPI screens are not exercised there. Hyprland is a fake made of two Unix
  sockets in `browser_vimma_private_swap.js`; the Omarchy hook script runs with fake `busctl`,
  `vimma-ctl` and `vimma` in `tools/omarchy/test/`.
- **Real sites and real accounts.** Only the recorded pages gate; the live suite is a report,
  and no test logs in to a real account.
- **Real model providers.** The agent bench in CI uses a scripted provider; a run against real
  models is by hand ([docs/agent-bench.md](../agent-bench.md)).
- **Coverage of the browser code.** The coverage gate and mutation testing reach vimma-core only;
  the browser code under `src/` has its mochitests and e2e scenarios but no coverage figure.
- **Windows**, which is not a target.

When a test fails on CI and passes locally, the rule is a fix for its cause, never a retry or a
sleep: reproduce it in a lane first, then follow docs/runbook/testing.md, "Testing".
