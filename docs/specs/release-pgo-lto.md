# Spec: release-pgo-lto

Status: accepted (deliveries 1 to 3 of 4 implemented: the mozconfig branch and the trial workflow, `release.yml` behind `RELEASE_PGO_ENABLED`, and the variable on from release 0.1.37; delivery 4, macOS, waits for a second Linux release built this way) · Area: `configs/common/mozconfig`, `.github/workflows/release.yml`, a trial
workflow (new), `tools/release/` (profile fetch and checks, new), `tools/test/`,
`docs/security/14-build-and-release-supply-chain.md`, `docs/runbook/ci-full-builds.md`,
`docs/runbook/ci-releases.md`, `docs/runbook/ci-macos-build.md`, `ARCHITECTURE.md` · Upstream
patches: none · ADR: [ADR-010](../adr/010-pr-artifact-builds.md) (a build-configuration change is
proved on a full build)

Issue: [#2737](https://github.com/vimma-browser/vimma/issues/2737)

## Summary

Vimma's release binaries are compiled at `-O2` and nothing more. Mozilla's own Firefox builds add
three optimisations: profile-guided optimisation (PGO), which compiles the code paths a
recorded browser run used for speed and the rest for size; link-time optimisation (LTO), which
optimises across source files and across C++ and Rust; and a jar log, which orders the files in
`omni.ja` by when startup reads them. This spec adds the same three to Vimma's release builds,
so that Vimma starts and runs as fast as the Firefox it is built from. A repository variable
turns them off again without a code change.

## Problem

`configs/linux/mozconfig` and `configs/macos/mozconfig` set `--enable-release` and
`--enable-optimize`, and neither a profile, LTO nor a jar log. Every build uses them: the
release, the nightly and a local full build.

Measured on one machine, warm (the binary and its files in the page cache), the first paint of
the first window:

| Build                                                                                            | First paint |
| ------------------------------------------------------------------------------------------------ | ----------- |
| Vimma 0.1.35 as released (Vimma's own compile)                                                   | 1270 ms     |
| Vimma's chrome on Mozilla's shippable linux64 binaries (an artifact build, ADR-010; PGO and LTO) | 1186 ms     |

The difference is about 85 ms, 7 %. It understates what the compiler options are worth, for two
reasons. The released build reads its chrome from a packed `omni.ja`, while the artifact build
reads loose files from its object directory, which is slower; and the two builds are not of the
same Vimma version. Startup is also the smallest part of the gain: the same options speed up
page load, scripting and scrolling for as long as the browser runs, which the measurement does
not cover.

## Behaviour

1. While the repository variable `RELEASE_PGO_ENABLED` is `true`, the Linux x86_64 binaries of a
   release **must** be compiled with `--enable-profile-use=cross` and `--enable-lto=cross`, and
   the packaged `about:buildconfig` page **must** list both options.
2. In such a release, the files that a start of that same build read from `omni.ja` and
   `browser/omni.ja` **must** come first in each archive, in the order they were read.
3. While `RELEASE_PGO_ENABLED` is unset or anything but `true`, a release **must** be built with
   the options it has today, and no job, step or download that this spec adds may run.
4. A nightly build, a pull request's artifact build and a local build **must not** change: with
   `VIMMA_PGO` unset, the mozconfigs produce the configure options they produce today.
5. `VIMMA_PGO=use` without a readable profile at the path it is given **must** stop configure
   with a message that names the missing file, never fall back to an unprofiled build.
6. Profile data that is not the file named by its expected SHA-256 **must** fail the job before
   the compile starts.
7. The files a release publishes, their names, the build ID rule (one `MOZ_BUILD_DATE` for every
   `mach` call of the job, #563), the updater's certificates and the jobs that sign **must not**
   change.
8. The run that records the jar log, and any run of an instrumented build, **must** use a new
   profile directory and reach no host but the loopback interface.

## Research

Firefox paths and line numbers are from the Firefox 162.0.2 source tree, the version
`surfer.json` pins.

**R1. The configure options.** `build/moz.configure/lto-pgo.configure` defines
`--enable-profile-generate` and `--enable-profile-use`, each taking the one value `cross`
(lines 9-36); `--with-pgo-profile-path`, an absolute path to a merged `.profdata` file, which
defaults to `<objdir>/instrumented/merged.profdata` (68-98); `--with-pgo-jarlog` (217-223); and
`--enable-lto` with the values `full`, `thin` and `cross` (254-259). `cross` makes the profile
and the LTO cover Rust as well as C and C++, and fails with GCC (226-246, 343-344). An
instrumented build never uses LTO: configure logs "Disabling LTO because
--enable-profile-generate is specified" (338-340). When no mode is named, clang gets full LTO only
for a profile-use build under `MOZ_AUTOMATION` that targets x86_64 Linux or Windows, and thin LTO
otherwise (318-336): the comment there says full LTO "is costly in terms of compilation time".
With a profile, clang compiles with `-fprofile-use=<profdata>` and
`-Wno-error=backend-plugin`, so a function whose profile no longer matches its source is
compiled without one and the build goes on (200-207).

**R2. Mozilla's three stages.** Mozilla's shippable Linux build is three Taskcluster tasks.

- _Instrumented build_ (`taskcluster/kinds/instrumented-build/kind.yml:49-59`): the mozconfig
  variant `profile-generate`, which adds `--enable-profile-generate=cross` and `--disable-tests`
  (`browser/config/mozconfigs/linux64/profile-generate:5-6`), and packages the result.
- _Profile generation_ (`taskcluster/kinds/generate-profile/kind.yml:34-58`): at most 1200 s,
  under Xvfb (`NEED_XVFB`), running `taskcluster/scripts/misc/run-profileserver.sh`. The script
  moves the packaged instrumented build into `obj-firefox/dist` "so the jarlog entries will match
  the paths when the final PGO stage packages the build" (35-38), runs
  `build/pgo/profileserver.py` against it (40) and uploads `profdata.tar.xz`, which holds
  `merged.profdata` and the jar log `en-US.log` (42). `profileserver.py` serves its pages from
  the source tree on `localhost` ports 8888 and 8000, starts the browser once to create the
  profile and once to run the training pages (Speedometer 3, image decoding and others), has
  each process write its own `.profraw` file (`LLVM_PROFILE_FILE`, 388-389), names the jar log
  in `MOZ_JAR_LOG_FILE` (424-428) and merges the raw files with `llvm-profdata merge` (485-503).
- _Final build_ (`taskcluster/kinds/build/linux.yml:1284-1303`): `use-pgo: true` makes the
  build depend on the profile task, fetch `profdata.tar.xz` and set
  `TASKCLUSTER_PGO_PROFILE_USE` (`taskcluster/gecko_taskgraph/transforms/build.py:239-248`),
  and `build/mozconfig.common:25-30` then sets `MOZ_LTO=cross`, `--enable-profile-use=cross`,
  `--with-pgo-jarlog` and `--with-pgo-profile-path`. It runs on the worker type
  `b-linux-docker-xlarge-amd` for at most 9000 s.

`MOZ_PGO=1 ./mach build` runs the same three stages on one machine: it builds into
`<objdir>/instrumented`, packages that build, runs `profileserver.py` with the jar log at
`<objdir>/jarlog/en-US.log`, and builds again with `MOZ_PROFILE_USE=1`
(`python/mozbuild/mozbuild/build_commands.py:309-369`). It sets neither option to `cross`.

**R3. The jar log.** Any build writes one: in the parent process, `nsZipArchive` logs the first
read of each member of an archive under the application directory when `MOZ_JAR_LOG_FILE` is set
(`modules/libjar/nsZipArchive.cpp:930-934`); no build option guards it. Packaging passes
`--jarlog` when the file `PGO_JARLOG_PATH` names exists, or else `<objdir>/jarlog/en-US.log`
(`toolkit/mozapps/installer/upload-files.mk:7-17`, `packager.mk:38`), so a log written there is
used by the next `./mach package` without a configure option. The packager moves the logged
members to the front of each archive in log order and skips names the archive does not hold
(`python/mozbuild/mozpack/mozjar.py:694-709`), and fails when the log has no entry at all for
`omni.ja` or `browser/omni.ja` (`toolkit/mozapps/installer/packager.py:269-290`). The log names
members by path, so a log from Mozilla's build names none of the files under
`chrome/browser/content/browser/vimma/` that Vimma reads at startup.

**R4. Mozilla publishes its profile for each release revision.** The profile task is indexed by
revision. For the revision that Firefox 162.0.2's `sourcestamp.txt` names,
`b9752a64d66f3a56ba7c6ae2811da23650f41a50`, the index
`gecko.v2.mozilla-release.revision.<revision>.firefox.linux64-profile` resolves to a task whose
artifact `public/build/profdata.tar.xz` is 19.3 MB, and `…firefox.macosx64-aarch64-profile` to
one of 16.9 MB; both tasks also publish `public/chain-of-trust.json` and its signature, and
expire one year after the build (read from `firefox-ci-tc.services.mozilla.com` on 2026-12-29).
The artifact build already finds Mozilla's binaries by the same revision (ADR-010), and
`--enable-bootstrap` fetches clang and Rust from the same Taskcluster, checked against the
SHA-256 in each task's chain-of-trust file (spec
[build-supply-chain](build-supply-chain.md), R13). Not checked: how many functions of Mozilla's
profile fail to match Vimma's patched tree, and whether a release tarball's revision always has
a profile task.

**R5. What a build costs today.** On a standard hosted runner (4 CPUs, 16 GB of memory), a cold
`surfer build` took 113 min and the whole job 124 min, with 26 GB of disk and 86 GB free
beforehand; without debug symbols and with 3 jobs the build peaks at 7.1 GB of memory and does
not swap (`docs/runbook/ci-full-builds.md`, "Full builds"). The nightly's Build step took
136 min and its whole job 167 min in the run measured there, 73 min under its 240-minute
timeout. `release.yml`'s `build` job has `timeout-minutes: 230`, and
GitHub ends any job on a hosted runner after 6 hours. Larger hosted runners are not free for
public repositories and need a paid plan: 16 CPUs with 64 GB cost $0.042 per minute (spec
build-supply-chain, R11). Floorp, the one fork that builds on the free runner, took 181 and
187 minutes for the two compiling stages of its profile-guided build (the same R11). The memory
and time of an LTO link of `libxul.so` on a 16 GB runner have not been measured for Vimma; the
runbook's figures are all for a link "with lld, no LTO".

**R6. macOS.** `macos-build` cross-compiles `aarch64-apple-darwin` on a Linux runner, so the
instrumented binary cannot run where it is built. Mozilla profiles its Apple Silicon build on its
own Mac workers (`taskcluster/kinds/generate-profile/kind.yml:415-427`, worker type
`b-osx-arm64`, at most 7200 s), and keeps Apple's `ld64` linker for PGO and LTO builds "because
of performance regressions when using lld" (`build/macosx/mozconfig.common:5-8`); configure
refuses cross-language LTO with `ld64` on Darwin unless `MOZ_LD64_KNOWN_GOOD` is set
(`lto-pgo.configure:350-363`). Zen Browser profiles an instrumented build on hosted Macs (spec
[macos-build](macos-build.md), "Zen Browser's macOS pipeline"). Which linker Vimma's cross build
uses has not been checked.

## Design

Decisions 1 to 11 are the mechanism; decisions 12 to 17 choose the profile, the LTO mode, how
the optimised build is tested between releases, security releases, macOS and the result that
keeps the change.

1. **The options are opt-in through `VIMMA_PGO`, read by `configs/common/mozconfig`.** Unset, the
   mozconfig adds nothing. `VIMMA_PGO=use` adds `--enable-profile-use=cross`,
   `--enable-lto=cross` and `--with-pgo-profile-path="$VIMMA_PGO_PROFILE"`; any other value stops configure. This follows
   `VIMMA_UPDATES` in the same file, because the nightly, the pull-request lanes and local
   builds share these mozconfigs, and each would pay for an optimised build (a second compile,
   or a slow link) without shipping its result.
2. **`VIMMA_PGO=use` fails without its profile.** The mozconfig checks that `VIMMA_PGO_PROFILE`
   names a non-empty file before it adds the options, because configure's own default path
   (R1) would make a release depend on whatever an earlier step left in the objdir, and a
   release that is silently unoptimised is found only by measuring it.
3. **Both the profile and LTO are cross-language.** Vimma passes `cross` to both options, as
   Mozilla does (R2), because Rust code (`gkrust`) is a large part of `libxul.so` and a C++-only
   profile leaves it, and every call between the two languages, as it is today.
4. **The jar log always comes from a run of Vimma's own packaged build.** After `./mach
package`, the job starts the packaged build once under Xvfb with `MOZ_JAR_LOG_FILE` set, waits
   for the first window to finish starting, quits, puts the log at `<objdir>/jarlog/en-US.log`
   and packages again (R3). Mozilla's `en-US.log` is never used, because it names none of
   Vimma's own chrome files, which are what Vimma's startup adds to Firefox's; and the run uses
   the packaged build because the log's paths must be those of the package.
5. **Runs of the built browser are offline and hold nothing.** The jar log run, and any training
   run, uses a new profile directory, `MOZ_DISABLE_NONLOCAL_CONNECTIONS=1` as the e2e update
   scenarios do (`tools/e2e/update-host.ts`), and pages served from the source tree on the
   loopback interface (R2),
   so that what the release build learns from does not depend on a remote host, and so that the
   run leaves nothing behind for a later step.
6. **A repository variable gates the whole change.** `release.yml` sets `VIMMA_PGO` and runs the
   added steps only while `RELEASE_PGO_ENABLED` is `true`, like `UPDATES_ENABLED` and
   `MACOS_RELEASE_ENABLED`, so that turning the optimised build off is a settings change that
   takes effect at the next run and needs no pull request while a release is waiting.
7. **Everything after the compile is unchanged.** The `build` job still uploads the same
   tarball, MAR tools and SBOM, and `ctl`, `package`, `mar`, `sign` and `publish` are not
   edited, because the signing and update chain is specified and tested against those files and
   has no reason to know how the binary was compiled. The second `./mach package` of decision 4
   runs under the same `MOZ_BUILD_DATE`, so that the package's `application.ini` and the binary
   still name one build ID (#563).
8. **Debug symbols stay off.** `--disable-debug-symbols` remains, because it is what keeps the
   Rust stage inside the runner's memory (#1572), and LTO adds memory use at the link.
9. **The profile is a recorded input of the release.** The step that obtains the profile logs
   its SHA-256 and, when it is Mozilla's, the Taskcluster task it came from, and the release's
   SBOM names it, because a release's signature attests "built from these verified inputs"
   (`docs/security/11-out-of-scope-and-trust-boundaries.md`) and the profile becomes one of
   them.
10. **Linux x86_64 first, macOS in a later pull request.** macOS waits until the Linux build has
    shipped, because its build is a cross-compile with a different linker and its own limits
    (R6), and a failure there should not hold back or be confused with the Linux change.
11. **The optimised build is proved on a full build before `release.yml` changes.** A trial
    workflow, started by hand, builds `main` with `VIMMA_PGO`, runs the whole mochitest suite on
    the result and uploads the package and the job's time, memory and disk figures. `release.yml`
    is edited only after one trial run is green and measured, since ADR-010 requires a full
    build for a change under `configs/`, and since a release is the wrong place to learn that
    the link does not fit in 16 GB.

12. **The profile is Mozilla's published one for the pinned Firefox revision.** The job resolves
    the revision in the source tarball's `sourcestamp.txt` to Mozilla's `linux64-profile` task
    (R4), downloads `profdata.tar.xz`, checks it against the SHA-256 in the task's
    chain-of-trust file and uses its `merged.profdata`; the jar log is Vimma's own (decision 4).
    This is one compile, and the profile covers Firefox's compiled code, which is nearly all of
    Vimma's, because almost all of Vimma's own code is chrome JavaScript that a compiler profile
    does not touch. A function whose profile does not match a patched file is compiled without
    one (R1). When a revision has no profile task, the job fails and the release is built with
    the variable off (decision 6), so that a release is never optimised from a profile of
    another revision. Rejected: Vimma's own three stages as Mozilla runs them (R2), because a
    second compile makes a release about 2 hours longer, a second job runs an instrumented
    browser, and two builds of a tag differ; it is reconsidered if Delivery 1 measures a gap to
    Mozilla's binaries. Rejected: the three stages with Mozilla's profile as a fallback, because
    it is two code paths to maintain.
13. **Thin LTO on the standard runner.** `--enable-lto=cross` without a mode gives thin LTO
    outside `MOZ_AUTOMATION` (R1), and Vimma does not name one, because thin LTO links in
    parallel with less memory than full LTO and the standard runner has 16 GB. If the trial run
    shows that the thin link does not fit the runner's memory or the job's time, `VIMMA_PGO=use`
    drops `--enable-lto=cross` and keeps the profile and the jar log, since those two cost no
    link memory. Rejected: full LTO as in Mozilla's Linux build, because it very likely needs a
    larger runner, about $7.50 a release on 16 CPUs for three hours, and a paid plan (R5); it is
    reconsidered only for a measured gap to Mozilla's binaries.
14. **The trial workflow also runs weekly on `main`.** It builds with `VIMMA_PGO`, runs the full
    mochitest suite and opens an issue when it fails, so that an optimiser or linker fault is
    found within a week and not first in a release. Rejected: building the nightly with
    `VIMMA_PGO`, because the nightly's margin under its 240-minute timeout is 73 minutes (R5)
    and a failed LTO link would also cost the nightly's other checks. Rejected: release-time
    checks only, because the smoke check and the package job's install-and-start run no test
    suite.
15. **Security releases are built the same way.** A release that only bumps Firefox uses
    `VIMMA_PGO` like any other, because with decision 12 the added time is minutes against a
    target of one to three days, and one build path is the one every week's trial run has
    tested. `RELEASE_PGO_ENABLED` (decision 6) is the way out when such a build fails.
    Rejected: skipping the optimised build for Firefox bumps, because it makes the urgent
    release the one built by the less exercised path.
16. **macOS follows after two Linux releases, with Mozilla's Apple Silicon profile.** Once two
    Linux releases have shipped with the variable on, `macos-build` uses Mozilla's
    `macosx64-aarch64-profile` (R4) and LTO, behind its own repository variable and without a
    jar log at first, because the cross build cannot run its result and a log would need a job
    on a Mac. A trial run of `macos.yml` settles the linker and `MOZ_LD64_KNOWN_GOOD` (R6)
    before `release.yml`'s macOS jobs change, since neither has been checked for Vimma's cross
    build. Rejected: Vimma's own profile from an instrumented build on a hosted `macos-15`
    runner, as Zen does, because it adds a job on the scarcer macOS runners and an ad hoc signed
    instrumented app for the same profile Mozilla already publishes.
17. **A threshold keeps it on.** `RELEASE_PGO_ENABLED` is set, and stays set, only if the
    measurement of "Proof" shows at least 5 % faster warm first paint or at least 5 % higher
    Speedometer 3, with the `build` job under 4 hours, so that a longer and more complex release
    build is kept only for a gain users can notice. Below the threshold the mozconfig branch and
    the trial workflow are removed.
18. **A `VIMMA_PGO=use` build compiles Rust with the version Mozilla builds that Firefox with.**
    The job reads the `--channel` of the task that the verified source's
    `taskcluster/kinds/toolchain/rust.yml` aliases `linux64-rust` (1.95.0 for Firefox 162),
    installs it with rustup, which checks each component against the SHA-256 in the channel's
    manifest, and sets `RUSTUP_TOOLCHAIN` for the rest of the job
    (`tools/release/rust-toolchain.ts`). Cross-language LTO links Rust and C++ bitcode, so
    rustc's LLVM must read what the bootstrapped clang wrote; the first trial run, with the
    runner's newer Rust (1.100.1, LLVM 23) and clang 22.1.8, failed at the first such link. This
    is the compiler pair Mozilla ships and tests the release with, it keeps decision 3, and
    reading it from the source moves it with each Firefox bump. Other builds keep the Rust they
    have. Rejected: C++-only LTO, because Rust code and the calls between the languages would
    stay unoptimised across files (decision 3). Rejected: one pinned Rust for every build, because
    it reaches far beyond this spec.

### CI time and limits

One compile, as today (decision 12). Added to the 124-minute job: the profile fetch (seconds),
the slower LTO compile and link, and about 5 minutes for the jar log run and the second
`./mach package`. The LTO share is not measured (R5); Floorp's 181 to 187 minutes for the two
compiling stages of a profile-guided build on the same runner is the nearest figure, and
decision 17 caps the job at 4 hours. The `build` job's `timeout-minutes` rises from 230 to at
most 330, below GitHub's 6-hour limit so that a hung link still fails with its own log. The disk
guard stays at 50 GB: LTO object files are larger, and the trial run's measured peak decides
whether the guard or the free space must change. Standard runners cost nothing for a public
repository, so the cost is time: a release is ready later by the added minutes.

### Reproducibility, signing and the update chain

Vimma's releases are not bit-for-bit reproducible today, and do not claim to be (spec
build-supply-chain, decision 20). This change does not alter that claim, but it changes what a
rebuild depends on. With Mozilla's profile (decision 12), the same tag gives the compiler the same inputs as
before plus one fixed, hashed file, which Mozilla's Taskcluster keeps for a year (R4). The jar
log comes from a run of the build and can differ between two builds of a tag, in the order of
`omni.ja`'s members only; it is kept as an artifact of the release run.

What must not change, and why this design leaves it alone:

- **B1, B2 and B5** (`docs/security/14-build-and-release-supply-chain.md`): the source is still
  the verified tarball, extracted in the job; the objdir and compiler cache are still fresh; every
  job is still on a standard hosted runner. The profile is never restored from the Actions cache.
- **B6:** the Safe Browsing key stays in the `build` environment. No job is added, and no
  instrumented build exists (decision 12).
- **The signing identity (B10) and the jobs that hold signing secrets:** unchanged, and they
  still run no program the build produced.
- **The update chain:** the MAR is built from the same package, signed by the same job and
  checked by the same `check-build.ts`; the build ID rule holds (decision 7). An optimised
  release updates from an unoptimised one, and back, like any other pair, because a complete MAR
  replaces every file.

### Proof

The trial run's package is measured against a package of the same commit built without
`VIMMA_PGO` (the nightly's `vimma-nightly` artifact when the commit matches, or a second trial
run with the variable off). Both are unpacked on the same machine and started in turn by a
harness that launches the binary under Xvfb through Marionette with a prepared profile, waits
for the first window's startup to finish and reads the startup timeline: 20 warm starts each,
interleaved, medians compared. Reported: first paint, the time to the end of startup, the size
of `libxul.so`, and a Speedometer 3 score from each build as the runtime figure. The same
measurement is repeated on the first release that ships with the variable on.

### Rollback

- **Before a release is published:** set `RELEASE_PGO_ENABLED` to `false` and start
  `release.yml` again for the same tag (`gh workflow run release.yml -f tag=vX.Y.Z`). It builds
  afresh and replaces the draft's files; nothing public has changed.
- **After a release is published:** set the variable to `false`; the next release is built as
  today, and the updater moves users to it. No downgrade path is needed, since the fault is in
  how a version was compiled, not in a version number.
- **Permanently:** revert the `release.yml` pull request. The mozconfig's `VIMMA_PGO` branch is
  inert without the variable.

## Security and privacy

No new surface in the browser: the change is in how the binaries are compiled and in what order
`omni.ja` stores its files. The build gains inputs, covered by a new rule in
`docs/security/14-build-and-release-supply-chain.md` that the implementing pull request adds
and that gets the separate review release changes require:

- **The profile.** A profile cannot add code, but it steers the optimiser, and it is parsed by
  `llvm-profdata` and clang. Mozilla's profile comes from the Taskcluster that already supplies
  the compiler, checked the way `mach` checks a toolchain: against the SHA-256 in the task's
  chain-of-trust file (R4). That is the trust the build already places in Mozilla's toolchains
  (`docs/security/11-out-of-scope-and-trust-boundaries.md`), not a new party. No profile
  is made by a job of Vimma's (decision 12).
- **Running the browser in a release job.** The jar log run starts the built browser in the
  `build` job, which holds the Safe Browsing key. That job already runs the build's own code
  (the build system, and `vimma --version` in the smoke check), so the run adds no party;
  decision 5 keeps it off the network.
- **No user data.** Training pages are Mozilla's benchmarks and the jar log lists file names
  from the package.

## Tests

Written first and seen to fail. Vitest in `tools/`:

- `tools/test/mozconfig-pgo.test.ts`, beside `mozconfig-updater.test.ts`: `VIMMA_PGO unset
adds no option` (behaviour 4); `VIMMA_PGO=use adds profile-use, lto and the profile path`
  (1); `VIMMA_PGO=use without a profile stops configure` and `an unknown VIMMA_PGO value
stops configure` (5).
- The profile fetch tool's test: `a profile with another SHA-256 is refused`, `a task without
profdata.tar.xz is refused`, `the archive may hold only merged.profdata and en-US.log` (6).
- `tools/package/test/release-workflow.test.ts`: `every step this spec adds is conditional on
RELEASE_PGO_ENABLED` (3); `the build job's uploads are unchanged` and `MOZ_BUILD_DATE is set
before the first mach call and never again` (7); `the jar log run sets
MOZ_DISABLE_NONLOCAL_CONNECTIONS and a new profile` (8).
- A test of the archive-order check: `omni.ja starting with the logged members passes` and `an
archive in build order fails` (2).

Checks in the workflow, on the real build:

- The smoke check reads `about:buildconfig`'s source from the package and fails unless both
  options are listed (1), and runs the archive-order check on `omni.ja` and `browser/omni.ja`
  against the jar log (2).
- The trial workflow runs the full mochitest suite on the optimised build (decision 11).

Not a test: the startup and Speedometer figures of "Proof", reported in the pull requests of
Delivery 1 and 3.

## Docs and changelog

- `docs/runbook/ci-full-builds.md`: the optimised build's measured time, memory and disk, and
  the trial workflow. `docs/runbook/ci-releases.md`: `RELEASE_PGO_ENABLED` and the rollback
  steps. `docs/runbook/ci-macos-build.md`: the macOS part, when it lands.
- `docs/security/14-build-and-release-supply-chain.md`: the new rule for the profile and the
  browser run, with links to its tests; `ARCHITECTURE.md`: the trial workflow.
- `docs/guide.md`: none, because no key, command or setting changes.
- Changelog, from the commit subject of the pull request that turns it on for releases:
  `perf(release): linux builds use profile-guided and link-time optimisation`.

## Delivery

1. **Mozconfig and trial workflow, by hand and weekly (decision 14).** `VIMMA_PGO` in `configs/common/mozconfig` with its tests,
   the profile step, the jar log run and the archive-order check, and the trial workflow. Proved
   by one green trial run on `main`, with its time, memory, disk and the figures of "Proof" in
   the pull request. Changes no release.
2. **`release.yml` behind `RELEASE_PGO_ENABLED`.** The same steps in the `build` job, the
   timeout, the security rule and the runbook. Security-sensitive: reviewed separately. The
   variable stays unset, so the next release is unchanged.
3. **Turn it on.** Set the variable, ship one release, repeat the measurement on the published
   package and record it in the runbook.
4. **macOS**, as decision 16 describes, behind its own repository variable.

## Open questions

None.
