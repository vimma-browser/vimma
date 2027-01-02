## 14. Build and release supply chain (`release.yml`, `aur.yml`, `homebrew.yml`, `nix.yml`, `nightly.yml`, `macos.yml`, `flatpak.yml`, `site-dispatch.yml`, `release-pgo-trial.yml`)

Vimma's binaries are built from Mozilla's Firefox source, this repository, and the npm packages
that drive the build, chiefly Surfer. These rules keep what reaches a build pinned and reviewed.
Spec: [build-supply-chain](../specs/build-supply-chain.md), [ADR-001](../adr/001-engine-firefox-surfer.md).

**Reach:** Mozilla's archive and Taskcluster, the npm registry, this repository, and GitHub's hosted
runners; for the Flatpak build only (B12), Docker Hub's Fedora image, Fedora's package mirrors and
Flathub (`dl.flathub.org`); for the Nix package's checks only, `pkgbuild.yml`'s on pull requests
(B9) and `nix.yml`'s `check` job on a release's tag (B27), Nix's release tarball on
`releases.nixos.org`, nixpkgs' source from github.com's archive downloads (`codeload.github.com`)
and `cache.nixos.org`; for `nix.yml`'s push only (B27), the `vimma-browser/nix` repository over SSH;
for the macOS builds only (B28), Apple's `swcdn.apple.com`, and for `macos.yml`'s `build` only, the
Actions cache entry that holds Apple's SDK package. Dependabot pull requests run and
auto-merge today, whether or not a build runs.

The macOS build, `macos.yml` ([ADR-018](../adr/018-macos-cross-build.md)), also runs on pull
requests that touch it. It holds no secret and only a read-only token, builds on hosted runners
under B1, B2 and B5 like the release build, and adds two downloads: rcodesign, pinned by SHA-256,
and the macOS SDK, pinned by SHA-512 (B28). The SDK package is the one thing it restores from
the Actions cache, and only after the same SHA-512 check as a download (B28).
Its ad hoc signature proves nothing about who built the app. Its `smoke` job builds `vimma-ctl`
with the toolchain of `rust-toolchain.toml` and the crates of `Cargo.lock` (`--locked`), as
`ci.yml` does, to drive the app through the e2e smoke scenarios; that binary is never packaged.
`release.yml`'s macOS jobs, which run only while the variable `MACOS_RELEASE_ENABLED` is `true`,
hold every rule below that the Linux jobs hold: the same tag checks, the `build` environment for
the key, cosign under the same identity, and the same refusal to replace a published release's
files (B6, B9, B10). Apple's Developer ID signing and notarisation add the `macos-sign`
environment and its secrets (B14). No Linux job needs them, so a macOS failure holds back no Linux release.
[`no Linux job needs a macOS job`](../../tools/package/test/release-workflow.test.ts),
[`macos-build checks the tag like build, then cross-builds with the key`](../../tools/package/test/release-workflow.test.ts),
[`the build jobs check out clean and restore nothing from the Actions cache but the checked SDK`](../../tools/test/full-build-workflows.test.ts),
[`reads no secret, deploys to no environment and only reads the repository`](../../tools/package/test/macos.test.ts),
[`pins one rcodesign release and its SHA-256, checked before the file is used`](../../tools/package/test/macos.test.ts)

Every full build (`nightly.yml` and `release.yml`'s `build`, `release.yml`'s `macos-build`,
`macos.yml`'s `build`) runs `tools/ci/memory-watch.sh` beside `surfer build`, in a job that may hold
the Safe Browsing key file. The watch reads only `/proc`, `free`, `df` and the kernel log (`sudo -n
dmesg`), makes no network call, and writes only to the step log and `Build memory` warnings, with
the kernel's line cut to characters that cannot end or escape the annotation. Its one change to the
runner is `sudo -n choom` on the processes whose executable is `Runner.Worker` or `Runner.Listener`,
which it gives back as it stops. The builds set `--disable-debug-symbols` (#1572): the packages were
stripped before as after, and compilers emit the same code with or without debug info, so what
changes is the objdir's unstripped binaries and the binaries' linker build ID (the GNU build ID on
Linux, `LC_UUID` on macOS), which hashes the linked file; nothing reads either.
[`%s builds with 3 jobs under a memory watch it stops on exit`](../../tools/test/full-build-workflows.test.ts),
[`configs/%s/mozconfig builds without debug symbols`](../../tools/test/full-build-workflows.test.ts)

Every job of these workflows that sets up Node takes the exact version in `.nvmrc` of the commit it
checked out (`node-version-file: .nvmrc`), never a bare major such as `node-version: 22`, which
resolves to whichever 22.x the runner's tool cache or the version manifest has that day: the
release tools run on the Node their tests ran on. Every release tag has `.nvmrc`; the build jobs
of the same commit read it too, so a tree without it could not be released anyway.
[`every setup-node step takes .nvmrc's version`](../../tools/test/runner-node.test.ts)

- B1. Nothing is **ever** built from, or reported on, a Firefox source tarball unless its SHA-512
  is listed in a `SHA512SUMS` carrying exactly one good signature by a valid signing subkey of
  Mozilla's release key `14F26682D0916CDD81E37B6D61B7B526D98F0353`, pinned in
  `tools/upstream/mozilla-release-key.asc` ([ADR-021](../adr/021-mozilla-release-key.md)); a
  revoked or expired subkey, another key, a second signature, a signed message in place of a
  detached signature, or a missing signature fails. The verdict comes from `gpgv`'s status lines,
  never its exit status, which is 0 for the revoked, compromised subkey. Every verification goes
  through `tools/upstream/verify-sha512.py`, called by `firefox-source.sh` (every build, PR CI
  included) and `source-check.sh` (the autopilot and the Beta canary); a tarball already on disk
  is verified like a downloaded one. `source-check.sh` hashes the tarball as it streams it, and a
  stream that does not reach the hash leaves the hash of fewer bytes, which fails the check
  rather than stopping it. On a contributor's machine, `npx surfer download` checks
  nothing, so `npm run import`, the first step of every local build and lane, refuses an
  `engine/` until `npm run verify-source` has verified the tarball it came from for
  `surfer.json`'s version (a record in `engine/.git`, which `firefox-source.sh` writes too). That
  record guards against building an unverified download, not against someone who can already
  write to `engine/`.
  `firefox-source.sh` also refuses a `surfer.json` with a `version.candidate`, which Surfer would
  fetch from `candidates/` unverified.
  A pull request that changes the pinned key file, or a line of `verify-sha512.py` that names
  `PINNED_FINGERPRINT` or `KEY_FILE`, fails the required check "Mozilla release key unchanged or
  approved" (`.github/workflows/key-guard.yml`, `tools/ci/key-guard.mjs`) until a maintainer adds
  the `key-rotation-approved` label, which needs triage access to the repository. No automation
  or agent adds that label; a maintainer adds it only after the checks in `docs/runbook/ci-mozillas-release-key.md`,
  "Mozilla's release key", and removes it if a later push changes the key again, since the label
  stays on the pull request across pushes. The check runs on `pull_request_target`, so its workflow
  and `tools/ci/key-guard.mjs` are the default branch's copies: a pull request cannot change how
  this run judges it. A pull request that edits `key-guard.yml` can still add a same-named check
  from a `pull_request` workflow of its own (see same-named checks below), which is why the
  guard's own files need the label. It runs on every push, label change and edit. Whatever the
  pull request's base, the run judges against `main`; `edited` is kept so that after a change of
  base branch the newest check on the head is `main`'s guard, beside any check the other branch's
  workflows left there. The job is fenced so that nothing from the head runs: a
  read-only token (contents and pull requests) that is not kept in the checkout and is unset before
  the head is fetched and the guard runs, no secret, the base checked out, and the head commit
  fetched by its hash and read as git objects, never checked out, installed from or run. Every run
  finishes (no concurrency group cancels one), so a run passes only when both its own event and
  the pull request, read with that token when the step runs, carry the label: a run started before
  the label was removed fails too, and a failed read of the labels fails the check. The base it
  judges against is `main`'s tip when the run starts (`github.sha`, which `pull_request_target`
  sets to the default branch's tip, the commit checked out), not the event's `base.sha`, which can be older: against an older base, a head that merges
  `main` and then reverts a rotation made since would show no change, while its merge would revert
  the key. A fork's run needs no approval on `pull_request_target`, so anyone can start runs by
  editing a pull request or pushing to it; an honest run takes seconds and one API call, and the
  job is never skipped on such events, since a skipped job reports success. The accepted cost is
  that a flood of edits can use the token's rate limit and runner slots, and make other pull
  requests' runs fail closed (exit 2); the response is to lock the pull request or block the
  account, then re-run.
  It is the only workflow on `pull_request_target`. It is skipped only on a merged pull request:
  release-please relabels a merged release pull request after its branch is deleted. A skipped job
  reports success, which is safe only once merged, because the head's content is already in `main`. A label
  change on a closed, unmerged pull request still runs the check, so its head commit cannot gain a
  passing check that a later pull request with the same head would inherit.
  A pull request that changes the guard itself (`.github/workflows/key-guard.yml`,
  `tools/ci/key-guard.mjs` or its tests) needs the same label: its own run uses the base's copy, but
  once merged the change decides every later run. The script still exempts the pull request that
  first adds the guard to a base branch without one, but the workflow reads the script from the base
  and fails closed when the base has none.
  What the check guarantees is narrower than "a key change cannot merge without the label". The
  `main` ruleset requires the check by its name, and every workflow reports through the same GitHub
  Actions app, so a pull request that adds a job of the same name to another workflow reports a
  second check of that name, one it controls and can time to finish after the guard. This is a
  working way around the check: for a fork it waits only on a maintainer approving the fork's
  workflow run, and for a branch of this repository only on review. While the required check names
  no source app, a commit status of the same name, which anyone who can write to the repository can
  post on the head, stands in for it too. The ruleset requires no approving review, so the label
  binds people without triage access, and binds agents by rule (they never add it), not by a GitHub
  setting. A pull request that adds or changes a workflow is therefore reviewed for a job that
  borrows a required check's name (`docs/review-checklist.md`). The check's scope is the key, the
  fingerprint and the guard: it does not see a change that weakens `verify-sha512.py` elsewhere (its
  call sites or its status checks); review of `tools/upstream/` covers that.
  [`test_good_signature_from_mozillas_current_subkey_passes`](../../tools/upstream/test_verify_sha512.py),
  [`test_signature_by_the_revoked_compromised_subkey_fails`](../../tools/upstream/test_verify_sha512.py),
  [`test_signature_by_another_key_fails`](../../tools/upstream/test_verify_sha512.py),
  [`test_a_second_signature_beside_mozillas_fails`](../../tools/upstream/test_verify_sha512.py),
  [`test_signature_by_an_expired_subkey_fails`](../../tools/upstream/test_verify_sha512.py),
  [`test_one_changed_byte_in_sha512sums_fails_the_signature`](../../tools/upstream/test_verify_sha512.py),
  [`test_missing_signature_or_gpgv_cannot_check_and_exits_two`](../../tools/upstream/test_verify_sha512.py),
  [`test_pinned_key_is_mozillas_primary_with_the_compromised_subkey_revoked`](../../tools/upstream/test_verify_sha512.py),
  [`a SHA512SUMS without a good signature fails before engine/ is touched`](../../tools/upstream/test/firefox-source.test.ts),
  [`the source check fails on a SHA512SUMS whose signature is not good`](../../tools/upstream/test/source-check.test.ts),
  [`fails, never hangs, when the tarball does not reach the hasher`](../../tools/upstream/test/source-check.test.ts),
  [`test_a_signed_message_in_place_of_a_detached_signature_fails`](../../tools/upstream/test_verify_sha512.py),
  [`fails a tampered tarball`](../../tools/upstream/test/verify-source.test.ts),
  [`--require refuses an engine/ never verified, or verified for another version`](../../tools/upstream/test/verify-source.test.ts),
  [`npm run import refuses an engine/ whose source was never verified`](../../tools/test/upstream-workflow.test.ts),
  [`every verify-sha512.py call passes a signature`](../../tools/test/upstream-workflow.test.ts),
  [`refuses a surfer.json with a version.candidate, before anything is fetched`](../../tools/upstream/test/firefox-source.test.ts),
  [`fails a changed key file without the label`](../../tools/ci/test/key-guard.test.mjs),
  [`fails a change to %s without the label, and passes it with`](../../tools/ci/test/key-guard.test.mjs),
  [`passes the pull request that first adds the guard to a base without one`](../../tools/ci/test/key-guard.test.mjs),
  [`fails a changed fingerprint without the label, and passes it with`](../../tools/ci/test/key-guard.test.mjs),
  [`passes event values to run: through env only`](../../tools/ci/test/key-guard.test.mjs),
  [`runs on pull_request_target, never pull_request, for every label change, push and edit`](../../tools/ci/test/key-guard.test.mjs),
  [`checks out only the base and reads the head as git objects, never running it`](../../tools/ci/test/key-guard.test.mjs),
  [`judges a head it only fetched, from a checkout of the base`](../../tools/ci/test/key-guard.test.mjs),
  [`no workflow but the key guard runs on pull_request_target`](../../tools/test/upstream-workflow.test.ts),
  [`skips the whole job once the pull request is merged, and still runs on a closed unmerged one`](../../tools/ci/test/key-guard.test.mjs),
  [`still judges when started through a symlinked path`](../../tools/ci/test/key-guard.test.mjs),
  [`lets every run finish: no concurrency group cancels one`](../../tools/ci/test/key-guard.test.mjs),
  [`fails a run whose event carried the label after the label was removed`](../../tools/ci/test/key-guard.test.mjs),
  [`fails a run whose event lacked the label, even when the pull request has it now`](../../tools/ci/test/key-guard.test.mjs),
  [`keeps the token from the guard: it is unset before node runs`](../../tools/ci/test/key-guard.test.mjs),
  [`judges against the base branch as it is now: a stale base hides a reverted rotation`](../../tools/ci/test/key-guard.test.mjs),
  [`ends with the guard step: one checkout, then the one run step`](../../tools/ci/test/key-guard.test.mjs)
- B2. A nightly or release build **never** builds from an `engine/` it did not extract in the
  same job from the tarball it verified, and **never** restores a tree, an objdir or a compiler
  cache from the Actions cache; a release **must** build in a fresh objdir with an empty
  compiler cache. `macos.yml`'s `build` restores one input from the Actions cache, Apple's SDK
  package, which it uses only with the SHA-512 that the verified source pins (B28); no release
  job restores it.
  [`a tarball already on disk is verified again and engine/ is extracted from it afresh`](../../tools/upstream/test/firefox-source.test.ts),
  [`no workflow reads or writes engine/.vimma-firefox-version`](../../tools/test/full-build-workflows.test.ts),
  [`the build jobs check out clean and restore nothing from the Actions cache but the checked SDK`](../../tools/test/full-build-workflows.test.ts),
  [`a release builds in a fresh objdir with an empty compiler cache`](../../tools/test/full-build-workflows.test.ts)
- B3. Surfer **must** be pinned to one exact version, locked by its integrity hash, and a
  Dependabot change to any package on the release path (Surfer, `ajv`, `amaro` and every package
  they depend on, computed from `package-lock.json` by `tools/deps/release-path.ts`) **never** merges
  without a person, security updates and grouped updates included. The `classify` job decides
  from the lockfile diff, running the base commit's code on the head commit's lockfile read as
  data, with a read-only token and no secrets. It checks out only the base commit, sets up
  `.nvmrc`'s Node there, and only then fetches the head commit, whose lockfile it writes to
  `$RUNNER_TEMP`: setup-node's `npm` and `yarn` read the base commit's configuration, and no file
  of the pull request ever reaches the workspace. It shows the published diff (`npm diff`) in its
  summary and the `release-path-diff` artifact. A failed classification, an update whose
  dependency names are missing, and a Surfer name in Dependabot's metadata wait for a person too.
  [`package.json pins Surfer to an exact version, locked by integrity`](../../tools/test/build-supply-chain.test.ts),
  [`a Surfer update is never auto-merged, security updates included`](../../tools/test/build-supply-chain.test.ts),
  [`Surfer is held whatever the separator, quoting or case, or when only the title names it`](../../tools/test/build-supply-chain.test.ts),
  [`an update whose dependency list is empty waits for a person`](../../tools/test/build-supply-chain.test.ts),
  [`the release-path group comes before the minor and patch group`](../../tools/test/build-supply-chain.test.ts),
  [`dependabot-automerge classifies on base-branch code with a read-only token`](../../tools/test/build-supply-chain.test.ts),
  [`classify sets up Node on the base commit alone, before any of the head commit`](../../tools/test/build-supply-chain.test.ts),
  [`classify's order check catches %s`](../../tools/test/build-supply-chain.test.ts),
  [`a release-path change is never auto-merged, security updates included`](../../tools/test/build-supply-chain.test.ts),
  [`the release path is Surfer, ajv, amaro and everything they depend on`](../../tools/deps/test/release-path.test.ts),
  [`the roots cover every package the release build job imports`](../../tools/deps/test/release-path.test.ts),
  [`a changed release-path package needs review, security updates included`](../../tools/deps/test/release-path.test.ts),
  [`a change only outside the release path may auto-merge`](../../tools/deps/test/release-path.test.ts),
  [`a transitive release-path package bumped in a grouped update needs review`](../../tools/deps/test/release-path.test.ts),
  [`only registry names and exact versions are handed to npm diff`](../../tools/deps/test/release-path.test.ts)
- B4. An npm install **never** runs install scripts, and the build **must** run Surfer only from
  `node_modules`, never a package `npx` fetches, and **never** lets Surfer fetch an add-on.
  [`.npmrc turns install scripts off for every install`](../../tools/test/build-supply-chain.test.ts),
  [`the full builds install with npm ci --ignore-scripts and run Surfer with npx --no`](../../tools/test/build-supply-chain.test.ts),
  [`no workflow lets npx fetch a package`](../../tools/test/build-supply-chain.test.ts),
  [`surfer.json lists no add-ons`](../../tools/test/build-supply-chain.test.ts)
  An agent running under the `vimma-guardrails` Claude Code plugin is held to the same lockfile:
  its Bash guard (`tools/claude-plugin/hooks/lib/install-rules.mjs`) refuses npm's install,
  update, dedupe and `audit fix` commands, an npx or `npm exec` that could fetch a package or run
  a bin from outside the checkout (anything but `--no` or a bin already in `node_modules/.bin`;
  never with a prefix, global, workspace, `--yes`, `--package` or `--call` setting, as a flag or an
  `npm_config_` variable), the installs and runners of pnpm, Yarn, Bun and corepack, Python
  packages without `--require-hashes`, a crate installed without `--locked`, and a download that a
  shell or interpreter runs. It reads commands the way its other rules do, through quoting,
  wrappers, `sh -c`, here-strings, `find -exec` and the command an npx runs; a name built at run
  time, an alias or a script file the command runs is beyond it. It is a guardrail for agents,
  and `npm ci` in CI is the check that holds.
  [`installs outside the lockfile`](../../tools/claude-plugin/test/bash-guard.test.ts),
  [`npx and npm exec`](../../tools/claude-plugin/test/bash-guard.test.ts),
  [`Python packages, crates and piped downloads`](../../tools/claude-plugin/test/bash-guard.test.ts)
- B5. A workflow **never** targets a self-hosted runner: every job runs on a standard
  GitHub-hosted image or calls a workflow file of this repository, and a `runs-on` expression
  that cannot be resolved to a hosted image fails. The test parses each workflow as YAML and
  fails on any shape it does not recognise. A job of a workflow that a pull request, a comment,
  an issue or another workflow run can trigger is held to this as the permanent guard; the build
  jobs run only from `main` (the nightly also on its schedule), and only once `NIGHTLY_ENABLED`
  or `RELEASE_ENABLED` is set. **⚠ setting:** fork pull request approval is
  `all_external_contributors`
  (`gh api repos/vimma-browser/vimma/actions/permissions/fork-pr-contributor-approval`), so a
  fork's own workflow files run only once a person approves the run; and the organization has
  no self-hosted runner (`gh api orgs/vimma-browser/actions/runners`, organization owners only),
  since an organization runner shared with this repository is invisible to every
  repository-level check.
  [`no workflow an outsider can trigger runs a job on a self-hosted runner`](../../tools/test/self-hosted-runner.test.ts),
  [`a runs-on expression in such a workflow fails unless it resolves to a hosted image`](../../tools/test/self-hosted-runner.test.ts),
  [`a quoted job id is a job of its own`](../../tools/test/self-hosted-runner.test.ts),
  [`a job written as a flow mapping is checked`](../../tools/test/self-hosted-runner.test.ts),
  [`a matrix key is read only from the job's own strategy.matrix`](../../tools/test/self-hosted-runner.test.ts),
  [`triggers are read in every spelling YAML allows`](../../tools/test/self-hosted-runner.test.ts),
  [`no workflow names a self-hosted runner, and both build jobs run on ubuntu-24.04`](../../tools/test/self-hosted-runner.test.ts),
  [`each build job runs only from main`](../../tools/test/self-hosted-runner.test.ts)
- B6. The Safe Browsing key **must** be available only to jobs in the `build` environment,
  deployable only from `main`, and only the build jobs of `nightly.yml` and `release.yml`
  (`build` and, for the macOS `.dmg`, `macos-build`) use it. The environment's deployment rule is enforced by GitHub, outside any
  workflow file, so a branch's or tag's edited workflow cannot read the key by dropping an
  `if:`. No tag may deploy: a tag ruleset restricts moving a tag, not creating one. The key
  still ships inside every keyed binary (spec m0-safebrowsing-key): this limits who can use it
  from CI, not who can read it. **⚠ setting:** the `build` environment, with `main` as its only
  deployment rule, holds `SAFEBROWSING_API_KEY`, and no repository secret of that name exists
  (`gh api repos/vimma-browser/vimma/actions/secrets`; docs/runbook/ci-google-safe-browsing-key.md, "Google Safe Browsing
  key"). While a repository secret of that name remains, any job of any branch can read it.
  [`the Safe Browsing key comes only from the build environment, in the release and nightly builds`](../../tools/test/build-supply-chain.test.ts)
- B7. A change to Mozilla's release key **must** open a `security` issue within 4 hours of
  appearing in Mozilla's `KEY` file, and 60 days before the pinned signing subkey expires.
  `upstream.yml`'s `detect` job (every 4 hours) downloads
  `nightly/latest-mozilla-central/KEY` and `tools/upstream/mozilla-key-check.py` compares it
  with the pinned key in a throwaway `GNUPGHOME`; it never edits the keyring. A new subkey or
  revocation, a different primary key (never adopted: ADR-021 is reviewed) or the expiry warning
  becomes one open issue per title, written by the `key` job, which runs only `gh` with
  `issues: write`. **⚠ limit:** a failed download or parse warns and does not fail the run, so
  release detection, which drives security bumps, never waits on it.
  [`test_a_new_subkey_or_revocation_in_mozillas_key_is_reported`](../../tools/upstream/test_mozilla_key_check.py),
  [`test_a_different_primary_key_is_reported_and_never_adopted`](../../tools/upstream/test_mozilla_key_check.py),
  [`test_a_signing_subkey_expiring_within_60_days_is_reported`](../../tools/upstream/test_mozilla_key_check.py),
  [`test_an_unchanged_key_reports_nothing`](../../tools/upstream/test_mozilla_key_check.py),
  [`detect compares Mozilla's KEY with the pinned key; a change opens a security issue`](../../tools/test/upstream-workflow.test.ts)
- B8. Unless the repository variables `NIGHTLY_RELEASE_ENABLED` and `UPDATES_ENABLED` are both
  `true`, the nightly **never** creates, replaces or deletes a release, and no job of it can
  write contents. Its `build` job, which runs npm, Surfer, `mach` and the
  mochitests, holds `contents: read` only, whatever the variables, and keeps its package as a
  workflow artifact for 7 days. The failure issue comes from a `report` job with
  `issues: write` and `actions: read`, which checks out and runs no repository code, reads no
  secret, and quotes only the log the build job redacted before uploading it, with backticks
  escaped so no log line can end its code fence, and the names of the run's failed jobs and
  steps (run metadata, never another job's log). With both variables `true` (spec
  [m6a-updater](../specs/m6a-updater.md), decisions 42 and 43), a nightly is also public:
  `mar-sign` signs its MAR on the channel `vimma-nightly` (UP14); `mar`, with no secret and a
  read-only token, checks the signed MAR as `release.yml`'s `mar` does and writes a
  `SHA256SUMS` that lists exactly the tarball and the MAR, named by build ID; `sign`, holding
  only `id-token: write` and running no repository code, signs that `SHA256SUMS` with cosign as
  `nightly.yml@refs/heads/main`, an identity that `release.yml`'s `IDENTITY_REGEXP` and the
  release manifest's check never accept; and `publish`, the **only** job with
  `contents: write`, checks out and runs no repository code. It uploads only files that
  `SHA256SUMS` lists (and the sums and their signature) to the rolling `nightly` release, which
  it creates as a pre-release that is never Latest, with its `nightly` tag at that commit, and
  never deletes; no job moves a tag. It refuses to touch the release when it is a draft or a full
  release, and when it already holds a newer build (a re-run of an older night). It removes only
  the files of builds older than this one, keeping the previous build's and those of the build
  the published nightly manifest offers, and removes none when the update host does not answer.
  A scheduled run builds only when `main` changed (decision 44): the `changes` job, with
  `contents: read`, no secret and no environment, runs `gh release view` and
  `tools/update/nightly-change.ts` to compare `main`'s commit and Firefox version with the
  record that `publish` writes first in the release notes. On a match no job in the `build`
  environment starts, so the Safe Browsing key is not read that day, and `manifest` re-signs the
  recorded build (UP7); anything the record cannot vouch for builds, and a manual run always
  builds, as does a failed change check. The record only chooses between building and re-signing:
  whoever can edit the release's notes and files (write access) can delay a build or cause one,
  and can choose which build is re-signed only among genuine `nightly.yml@refs/heads/main`
  builds, since `nightly-prepare` still requires the release's `SHA256SUMS` under that cosign
  identity, the MAR on the channel `vimma-nightly`, and a build no older than the published
  offer.
  `SHA256SUMS` covers the newest build alone; a kept older build is still pinned by the manifest's
  SHA-512. Release and tag events made with
  `GITHUB_TOKEN` start no workflow, so `aur.yml`, `homebrew.yml`, `site-dispatch.yml` and
  `update-publish.yml`'s `start` never run for it. **⚠ limit:** the artifact is not private. The
  repository is public, so anyone signed in to GitHub can download it for the 7 days it is
  kept, and its name and size are listed without signing in. It holds the same package, and the
  same compiled-in Safe Browsing key, as a keyed release build. **⚠ limit:** a public nightly
  is `main` as it was that night, reviewed through pull requests and checked by CI and the full
  mochitest suite, not soaked as a release is; whether that may go public is the release gate,
  decided by setting the variable. **⚠ setting:** `NIGHTLY_RELEASE_ENABLED` is unset until
  public nightly releases start (`gh variable list`; docs/runbook/ci-full-builds.md, "Full builds").
  [`the workflow and its build job can only read the repository`](../../tools/test/nightly-workflow.test.ts),
  [`the build job keeps the package as a workflow artifact for 7 days`](../../tools/test/nightly-workflow.test.ts),
  [`every job after the build runs only with NIGHTLY_RELEASE_ENABLED and UPDATES_ENABLED`](../../tools/test/nightly-workflow.test.ts),
  [`only publish can write contents, and it runs no repository code`](../../tools/test/nightly-workflow.test.ts),
  [`the nightly release is a pre-release, never Latest or deleted, and no v* tag is touched`](../../tools/test/nightly-workflow.test.ts),
  [`publish uploads only files SHA256SUMS lists, after checking them`](../../tools/test/nightly-workflow.test.ts),
  [`cosign signs SHA256SUMS as nightly.yml on main, running no repository code`](../../tools/test/nightly-workflow.test.ts),
  [`refuses a nightly release whose state is %s, and uploads nothing`](../../tools/test/nightly-workflow.test.ts),
  [`refuses a re-run of an older night once a newer build is on the release`](../../tools/test/nightly-workflow.test.ts),
  [`keeps this build, the previous one and the one the live manifest offers`](../../tools/test/nightly-workflow.test.ts),
  [`removes nothing when the update host does not answer, nor any newer build`](../../tools/test/nightly-workflow.test.ts),
  [`a failure of any job is reported by its own job, from the redacted log artifact`](../../tools/test/nightly-workflow.test.ts),
  [`the report job names the repository, since it checks nothing out`](../../tools/test/nightly-workflow.test.ts),
  [`names the failed job and step in the issue`](../../tools/test/nightly-workflow.test.ts),
  [`reads the run's jobs with a read-only actions token, beside its issues one`](../../tools/test/nightly-workflow.test.ts),
  [`a scheduled run on an unchanged commit builds nothing and re-signs the recorded build`](../../tools/test/nightly-workflow.test.ts),
  [`a scheduled run on a changed commit builds, publishes and offers the new build`](../../tools/test/nightly-workflow.test.ts),
  [`a manual run builds, whatever the change check says`](../../tools/test/nightly-workflow.test.ts),
  [`the change check reads with contents: read alone, no secret and no environment`](../../tools/test/nightly-workflow.test.ts),
  [`a skipped day starts no job in the build environment and none that reads the Safe Browsing key`](../../tools/test/nightly-workflow.test.ts),
  [`builds when %s`](../../tools/update/test/nightly-change.test.ts),
  [`only the nightly's failure-issue step, its publish job and its change check get GH_TOKEN`](../../tools/test/full-build-workflows.test.ts)
- B9. Every file `release.yml` uploads to a release, the Arch Linux `PKGBUILD` and `SRCINFO`
  included, **must** be listed in that release's `SHA256SUMS` and get a cosign bundle from the
  `sign` job, so a user can verify any asset, and the `PKGBUILD`, which pacman runs as root, is
  checked the same way as the binaries. The `PKGBUILD` pins the SHA-256 of the tarball it
  installs, and its generator accepts only `owner/name` for the repository and
  `[A-Za-z0-9._-]` for the desktop file ID, the two values it places in shell words. It is built
  and installed with `makepkg -si` on Arch Linux before anything is signed. While the repository
  variable `NIX_RELEASE_ENABLED` is `true` (spec [nix-package](../specs/nix-package.md),
  decisions 3, 5 and 9), `package` also writes the Nix package `vimma.nix`, which `SHA256SUMS`
  lists and `sign` gives a cosign bundle, as it does every `dist/vimma*` file. It pins the tarball
  by the SHA-256 that `SHA256SUMS` lists, and its generator, `tools/package/nix.ts`, accepts only
  an `X.Y.Z` version, a SHA-256 of 64 lower-case hex digits, a commit of 40, a Firefox version of
  digits and dots, `owner/name` for the repository and `[A-Za-z0-9._-]` for the desktop file ID,
  the values it places in Nix strings. The `vimma-open` script and the desktop entry it embeds
  are protected by the escape, not by validation: every `''` and `${` in them is quoted, and a
  `'` before `${` or at the end escaped, so no text can close the string or start an
  interpolation, the two ways to add code to the expression; two whitespace rules keep Nix's
  indentation stripping from changing the text; and a NUL byte is refused. No job of
  `release.yml` runs Nix. `pkgbuild.yml`'s `nix` job runs it on pull requests only, so Nix never
  runs in `main`'s cache scope, with a read-only token, no secret, no repository variable, and
  it restores and saves no Actions cache: it installs Nix from its release tarball pinned by SHA-256
  (`tools/package/install-nix.sh`), builds a stub tarball's package against the nixpkgs revision
  that `tools/package/nixpkgs.json` pins by hash, and checks it with `tools/package/nix-smoke.sh`.
  The release tarball's own package is built and checked once the release is published, before
  it reaches the Nix repository (the spec's decision 13). The `.rpm` for
  Fedora and openSUSE built while `PACKAGE_REPOS_ENABLED` is not `true` (every release before
  0.1.24) carries no OpenPGP signature of its own: `SHA256SUMS` and its cosign bundle cover it
  as they cover the `.deb`, which is why the zypper command for such a file passes
  `--allow-unsigned-rpm`, and dnf skips its OpenPGP check for a local file by default. Its spec
  is generated, and its generator accepts only an absolute path
  of `[A-Za-z0-9._/-]` for the staged root and the output directory, `[A-Za-z0-9._+-]` for the
  bundled library names and a maintainer line without `%`, the values it places in a shell
  command or in text rpm expands as macros. It is built by `rpmbuild`
  from Ubuntu's archive on the hosted runner and installed with dnf and zypper in Fedora and
  openSUSE containers pinned by digest, before anything is signed. While the repository
  variable `PACKAGE_REPOS_ENABLED` is `true` (spec
  [package-repositories](../specs/package-repositories.md), decisions 9 and 10), the `.rpm` does
  carry an OpenPGP signature, and the release adds the pacman package
  `vimma-bin-X.Y.Z-1-x86_64.pkg.tar.zst` and its detached signature: `package` builds the
  package from the `PKGBUILD` variant whose marker is `vimma-package=pacman`, in the pinned Arch
  image, with every `makepkg` download agent replaced by `false`, so the bytes are the release
  tarball's under its pinned SHA-256, and installs it with `pacman -U`. The package goes into
  the `packages-unsigned` artifact, never the `release` artifact, which a step checks just before
  its upload, so a re-run with the variable unset cannot ship it unsigned; `package-sign`, a job of
  `update-publish.yml` that `release.yml` calls, holding only `id-token: write` in the
  `package-signing` environment, checks that the files are the caller's tag's `.rpm` and pacman
  package before it signs (the package as libarchive, pacman's reader, and GNU tar both list it,
  the same list, with only files, directories and symlinks, no name twice and makepkg's metadata
  entries first, so a crafted pax header cannot hide an `.INSTALL` from the check), signs them
  with the Cloud KMS package key through
  `tools/package/openpgp-kms.ts` (the only repository file it runs, checked out alone from
  `main` with the certificate and `.nvmrc`), checks both signatures against the committed
  certificate and writes `SHA256SUMS` again; and `packages`, with no secret, checks that result
  again (`tools/package/check-signed-packages.sh`: the `.rpm`'s payload, name and main header
  digest unchanged, both signatures under the committed certificate, `SHA256SUMS` exactly
  package's with the signed files) and only then adds the pacman package to the release, before
  `mar`, `sign` and `publish` use it. Both jobs run their steps with `pipefail`, so a failed read
  inside a pipeline stops them. A skipped or failed `package-sign` stops the
  release. `package-sign` trusts what the secret-free `package` job built, which runs `npm ci`
  and the tag's own code: its checks catch a malformed file or a wrong name, not a package a
  compromised build made on purpose, which the package key then signs and dnf, zypper and
  pacman trust as root. That is the same accepted risk as a compromised build signing what it
  builds anyway (B14), only with a stronger signal at the user's end. The
  `package-signing` environment, with a `main`-only deployment branch policy, and the KMS
  binding's `job_workflow_ref` condition are what bind the key to this job: GitHub creates an
  unprotected environment the first time a job names it, so `PACKAGE_REPOS_ENABLED` is set only
  after both exist (spec Delivery, and the runbook's one-time setup). Without the variable,
  none of these jobs runs, a step checks that no pacman package is in `dist/`, and the release
  is as described above. **⚠ setting:**
  signatures exist only while the repository variable `SIGNING_ENABLED` is `true`; without it
  `publish` uploads the assets and `SHA256SUMS` unsigned. The macOS `.dmg` and its Homebrew cask
  `vimma.rb` are listed in their own `SHA256SUMS-macos`, so `SHA256SUMS`, which `aur.yml` and the
  update manifest read, never changes when they are added; `macos-sign` signs all three with the
  same identity, after a hosted Mac has checked the checksum, the signature, the version line,
  Vimma's icon catalog, the bundle identifier and the mounted volume's window art and icon
  against the committed files, has driven the app headless through the e2e smoke scenarios with
  its own `vimma-ctl` (a job with a read-only token and no secret, before anything is signed),
  and has installed the `.dmg` through the cask.
  The macOS icon files in `configs/branding/vimma/` are binaries in the tree;
  `macos.yml` regenerates them from their sources and fails if they differ. `firefox.icns`,
  `document.icns`, `disk.icns`, `background.png` and the layer image inside `Assets.car` are
  compared byte for byte. The dmg's `dsstore` is a binary nothing regenerates: Finder writes it
  (`tools/package/macos-dsstore.sh`), review reads it as a binary, and a test parses it and
  checks the layout, the background alias and that it names no home directory. The
  flattened fallback images inside `Assets.car`, which macOS 15 and earlier draw, differ on
  every `actool` run, so the check compares only their names, pixel sizes and sizes on disk; a
  change to their pixels that keeps the size is left to review, which reads `Assets.car` as a
  binary to be regenerated, never edited.
  [`writes SHA256SUMS that sha256sum -c accepts, for every release file`](../../tools/package/test/package.test.ts),
  [`signs and uploads the PKGBUILD and SRCINFO with the other assets`](../../tools/package/test/release-workflow.test.ts),
  [`macos-smoke runs the dmg on a hosted Mac and ties its version line to the tag`](../../tools/package/test/release-workflow.test.ts),
  [`macos-sign signs the dmg and its checksums, and runs no repository code`](../../tools/package/test/release-workflow.test.ts),
  [`macos-publish adds only the macOS files, and replaces them only when told`](../../tools/package/test/release-workflow.test.ts),
  [`regenerates the icon files on a Mac with a pinned Xcode and fails on drift`](../../tools/package/test/macos.test.ts),
  [`fails an app that still carries Firefox's unofficial icon`](../../tools/package/test/macos.test.ts),
  [`macos-smoke checks the mounted dmg's window art and volume icon`](../../tools/package/test/release-workflow.test.ts),
  [`macos-smoke runs the e2e smoke scenarios through the app's vimma-ctl`](../../tools/package/test/release-workflow.test.ts),
  [`fails a volume with other art, such as Firefox's`](../../tools/package/test/macos.test.ts),
  [`names no home directory or Firefox volume`](../../tools/package/test/macos.test.ts),
  [`builds and installs the release PKGBUILD on Arch Linux before anything is signed`](../../tools/package/test/release-workflow.test.ts),
  [`signs and uploads the .rpm with the other vimma* assets`](../../tools/package/test/rpm-smoke.test.ts),
  [`smoke-tests the .rpm on Fedora and openSUSE before the files are uploaded for signing`](../../tools/package/test/rpm-smoke.test.ts),
  [`pins a Fedora and an openSUSE image by digest`](../../tools/package/test/rpm-smoke.test.ts),
  [`refuses the stage path %j, which the shell or the macro expander would change`](../../tools/package/test/package.test.ts),
  [`refuses a bundled library name it could not quote`](../../tools/package/test/package.test.ts),
  [`refuses a maintainer with a %, which rpm would expand as a macro`](../../tools/package/test/package.test.ts),
  [`an output dir rpm's macro expander would change, before rpmbuild runs`](../../tools/package/test/package.test.ts),
  [`needs nothing but itself: the tarball is its only source`](../../tools/package/test/package.test.ts),
  [`refuses repo %j`](../../tools/package/test/package.test.ts),
  [`refuses desktop id %j`](../../tools/package/test/package.test.ts),
  [`package writes vimma.nix and lists it in SHA256SUMS before the sign job runs`](../../tools/package/test/release-workflow.test.ts),
  [`package writes vimma.nix only while NIX_RELEASE_ENABLED is true`](../../tools/package/test/release-workflow.test.ts),
  [`writes vimma.nix for the release tarball and lists it in SHA256SUMS`](../../tools/package/test/package.test.ts),
  [`refuses a version that is not X.Y.Z, a pre-release included`](../../tools/package/test/nix.test.ts),
  [`refuses a hash that is not 64 lower-case hex digits`](../../tools/package/test/nix.test.ts),
  [`refuses a commit that is not 40 lower-case hex digits`](../../tools/package/test/nix.test.ts),
  [`refuses a Firefox version that is not digits and dots`](../../tools/package/test/nix.test.ts),
  [`refuses repo %j`](../../tools/package/test/nix.test.ts),
  [`refuses a desktop file ID outside [A-Za-z0-9._-]`](../../tools/package/test/nix.test.ts),
  [`applies the quoting rules in one pass, left to right`](../../tools/package/test/nix.test.ts),
  [`round-trips every text of up to five characters over space, newline, ' and $`](../../tools/package/test/nix.test.ts),
  [`embeds vimma-open.sh so that unescaping the Nix string gives it back byte for byte`](../../tools/package/test/nix.test.ts),
  [`refuses text with a NUL byte`](../../tools/package/test/nix.test.ts),
  [`no job of release.yml installs or runs Nix`](../../tools/package/test/release-workflow.test.ts),
  [`the pull-request check of the Nix package reads no repository variable`](../../tools/package/test/release-workflow.test.ts),
  [`the pull-request check of the Nix package runs on pull requests only, not on a push`](../../tools/package/test/release-workflow.test.ts),
  [`restores and saves no Actions cache, and holds a read-only token`](../../tools/package/test/release-workflow.test.ts),
  [`installs Nix from its official tarball, pinned by version and SHA-256`](../../tools/package/test/nix-smoke.test.ts),
  [`names a revision of a NixOS stable branch by its commit and its hash`](../../tools/package/test/nix-smoke.test.ts),
  [`release.yml calls update-publish.yml's package-sign`](../../tools/package/test/release-workflow.test.ts),
  [`signs the .rpm and the pacman package before mar and sign`](../../tools/package/test/release-workflow.test.ts),
  [`the pacman package is in SHA256SUMS and gets a cosign bundle`](../../tools/package/test/release-workflow.test.ts),
  [`nothing is signed while PACKAGE_REPOS_ENABLED is not true`](../../tools/package/test/release-workflow.test.ts),
  [`package builds the pacman package from pacman/PKGBUILD and installs it with pacman -U`](../../tools/package/test/release-workflow.test.ts),
  [`package-sign uses the package-signing environment and runs only the signer`](../../tools/update/test/update-workflow.test.ts),
  [`no job in update-signing names the package key, and no job in package-signing names the update key`](../../tools/update/test/update-workflow.test.ts),
  [`package-sign signs only the caller's tag's .rpm and pacman package`](../../tools/update/test/update-workflow.test.ts),
  [`refuses a pacman package signed by another key`](../../tools/package/test/check-signed-packages.test.ts),
  [`refuses an unsigned .rpm, and one whose payload changed`](../../tools/package/test/check-signed-packages.test.ts),
  [`refuses a SHA256SUMS that is not package's with the signed packages`](../../tools/package/test/check-signed-packages.test.ts),
  [`refuses an .rpm whose main header changed`](../../tools/package/test/check-signed-packages.test.ts),
  [`refuses a release artifact that already holds a pacman package`](../../tools/package/test/check-signed-packages.test.ts),
  [`accepts a real .rpm signed by the key, and refuses one signed by another`](../../tools/package/test/check-signed-packages.test.ts),
  [`the release artifact never holds a pacman package`](../../tools/package/test/release-workflow.test.ts),
  [`package-sign's check stops on an unreadable payload or a changed header, with pipefail`](../../tools/update/test/update-workflow.test.ts),
  [`package-sign refuses a pacman package whose tar readers could disagree`](../../tools/update/test/update-workflow.test.ts)

- B10. A release **must** be signed only by `release.yml` run from `main` through
  `workflow_dispatch`: `release-please.yml`'s `release-build` job dispatches it with
  `GITHUB_TOKEN` (`actions: write` only, no repository code) for the tag release-please just
  created, and a manual re-run is the same dispatch. Every signature names one identity,
  `release.yml@refs/heads/main` (`IDENTITY_REGEXP`), which a workflow on another branch cannot
  obtain; the jobs' `refs/heads/main` guard only stops accidental runs from a branch. The
  `build` job refuses a tag that is not `vX.Y.Z`, resolves it to one commit and refuses that
  commit unless it is on `main`, and every job checks out that commit (`macos-build` also takes
  `fetch-macos-sdk.sh` from the commit on `main` that `release.yml` runs from, B28), so only code
  that reached `main` through review is signed; `publish` refuses to upload if the tag has moved
  since. The assets go to the release while it is still a draft, which only collaborators see;
  publishing it **never** starts a build, and `publish` refuses a published release unless the
  run sets `replace_published`. `macos-publish`, which ends hours later, may add the macOS files
  to a published release that has none, since that changes no file a user or the AUR already
  has; it re-checks the tag's commit and replaces existing macOS files only with
  `replace_published`. **⚠ setting:** a tag ruleset on `refs/tags/v*` that restricts
  updates and deletions (docs/runbook/ci-release-packages.md, "Release packages", step 10) keeps a release tag from
  being moved at all. The AUR, public the moment a push lands, **never** gets a package for
  a draft: `aur.yml` runs when a release is published (or by hand), holds no GitHub token,
  takes the `PKGBUILD` and `SRCINFO` only from the release's public download URLs, which answer
  404 for a draft, checks them against `SHA256SUMS` and the `PKGBUILD`'s version against the
  tag, and with signing on checks `SHA256SUMS` against `IDENTITY_REGEXP` before it pushes. The
  AUR key is a secret of the `aur` environment, which only `main` and `v*` tags may use. **⚠ limit:** a collaborator can publish a draft
  before its build has finished; the release is then public without its assets for that time,
  and `aur.yml` fails and opens a `release-failure` issue instead of pushing.
  [`starts only by workflow_dispatch with a tag, so publishing a release rebuilds nothing`](../../tools/package/test/release-workflow.test.ts),
  [`job %s runs only when enabled, here, from main`](../../tools/package/test/release-workflow.test.ts),
  [`builds only a vX.Y.Z tag whose commit is on main`](../../tools/package/test/release-workflow.test.ts),
  [`macos-publish adds only the macOS files, and replaces them only when told`](../../tools/package/test/release-workflow.test.ts),
  [`release-build starts release.yml on main for the tag release-please just created`](../../tools/package/test/release-workflow.test.ts),
  [`accepts release.yml at refs/heads/main`](../../tools/package/test/package.test.ts),
  [`refuses %s`](../../tools/package/test/package.test.ts),
  [`never pushes to the AUR`](../../tools/package/test/release-workflow.test.ts),
  [`runs when a release is published, or by hand with a tag; never for a draft`](../../tools/package/test/release-workflow.test.ts),
  [`takes the PKGBUILD from the published release only, with no GitHub token`](../../tools/package/test/release-workflow.test.ts),
  [`checks the release's signature against the documented identity when signing is on`](../../tools/package/test/release-workflow.test.ts),
  [`uploads to the release by its tag and leaves the draft on that tag`](../../tools/package/test/release-workflow.test.ts),
  [`builds, packages and publishes the one commit it checked`](../../tools/package/test/release-workflow.test.ts),
  [`uploads only to a draft unless told to replace a published release`](../../tools/package/test/release-workflow.test.ts),
  [`takes the AUR key from the aur environment`](../../tools/package/test/release-workflow.test.ts)

- B11. The Homebrew tap, `vimma-browser/homebrew-tap`, is public the moment a push lands, and
  `brew` runs a cask's Ruby on the user's Mac, so it **must** get only a cask that `release.yml`
  built for a published release, as the AUR does (B10). `tools/package/cask.ts` renders the cask
  in `macos-build` from the `.dmg`'s SHA-256, and accepts only an `X.Y.Z` release version, a
  lowercase SHA-256 and an `owner/name` repository, the values it places in Ruby strings. The
  cask has no `preflight`, `postflight`, `installer` or `script` stanza, runs nothing at install,
  pins the `.dmg`'s SHA-256, and zaps only Vimma's own paths under `~/Library`, never
  `~/.config/vimma`. The `vimma` it links onto `PATH` is `Contents/Resources/bin/vimma`
  (`tools/package/macos-vimma.sh`), not the binary, because Firefox's launcher started through a
  link from outside the bundle finds no XPCOM (#2461). The wrapper is part of the app that
  `macos-dmg.sh` signs, so the signature (and notarisation, B14) seals it as a resource, and for
  a Developer ID release `macos-notarise` compares it through the app's manifest. It **must**
  only resolve its own real path (with `/usr/bin/readlink`, by its path), refuse to run anywhere
  but a bundle's `Contents/Resources/bin/vimma`, and `exec` that bundle's `Contents/MacOS/vimma`
  with its arguments unchanged, reading no environment variable, so it gives a caller nothing
  that running the binary beside it directly does not.
  `macos-smoke` runs `brew style`, an offline `brew audit --cask --strict`, and
  installs the `.dmg` through the cask before anything is signed, running `vimma --version`
  through the installed link; `pkgbuild.yml` does the same with
  a stub `.dmg` on every pull request that changes `tools/package/`. Both load the cask from a
  throwaway local tap and trust only that one cask (`brew trust --cask`) for the check, so
  Homebrew's tap trust stays on for every other tap on the runner. `homebrew.yml`'s `homebrew`
  job, which pushes, runs only by `workflow_dispatch` from `main`, and only while
  `MACOS_RELEASE_ENABLED` is `true`; it holds no GitHub token, runs no repository code, and takes `vimma.rb` only from the release's public
  download URLs, which answer 404 for a draft. It checks the cask against `SHA256SUMS-macos` and
  its version against the tag, and with signing on checks `SHA256SUMS-macos` against
  `IDENTITY_REGEXP` before it pushes over SSH to github.com, whose host key is pinned. It pushes
  only `Casks/vimma.rb`, never with `--force`, and never replaces a newer cask with an older one.
  Two jobs start it, each, as `main` has it, holding only `actions: write` and `contents: read`, no environment and no
  secret, and running no repository code: `homebrew.yml`'s own `start` job, which a published release
  (`released`, never a pre-release) runs, and `release.yml`'s `macos-tap` job, which runs when the
  macOS files reach the release. Each starts `homebrew.yml` on `main` with the tag only once
  `vimma.rb` is on the published release, so whichever of the publish and the macOS files comes
  last starts the push. Each learns that from the release's metadata, read with the job's own
  `GITHUB_TOKEN` (`contents: read`; without a token the runner shares GitHub's unauthenticated
  limit of 60 requests an hour per IP, #1170) from the API's `releases/tags/<tag>`, which answers 404 for a draft; it also requires `draft` to be
  false and the file's upload to be complete, never requests the file itself (any request for a
  release file counts as a download, docs/runbook/ci-release-download-counts.md, "Release download counts"), and fails on
  any answer other than 200 or 404 and on a 200 that is not a release, so a rate limit or an outage never passes for a release
  without the cask. Starting `homebrew.yml` grants nothing: its `homebrew` job still downloads
  the cask and checks it as above. `start` runs the tag's copy of `homebrew.yml`, which anyone with write
  access can edit on a tag of their own: an edited copy may ask for any permissions and read the
  repository's and organisation's secrets, but it gets nothing a write-access user cannot already
  get by pushing a branch. It cannot deploy to the `homebrew` environment, so it cannot reach the
  tap's key. `start` checks the tag's form before it fetches anything. A failed `start` (a
  malformed tag, a dispatch GitHub refuses) or a failed push opens or comments on the
  `release-failure` issue from the `failure` job, which holds only `issues: write`, so the tap is
  never left on an older release unnoticed. The tap's key is a write deploy key of the tap alone, a secret
  of the `homebrew` environment, which only `main` may use. No tag may deploy to it (as in B6): a
  tag ruleset restricts moving a tag, not creating one, and a run's workflow file and its `if:`
  come from its ref, so a tag on an unmerged commit could carry a `homebrew.yml` that skips every
  check and pushes any Ruby to the tap. For the same reason the `homebrew` job requires
  `workflow_dispatch`: a release event runs the tag's copy of the file, so that run only starts
  `main`'s copy, as `update-publish.yml` does (UP7). **⚠ setting:** the `homebrew`
  environment's only deployment policy is the branch `main`. **⚠ setting:** the tap's
  ruleset on `main` forbids deletion and force pushes and requires a pull request; deploy keys
  bypass it, so the workflow pushes directly, and admins bypass it only through a pull request
  (docs/runbook/ci-release-packages.md, "Release packages", step 7). The tap's own
  [`check.yml`](https://github.com/vimma-browser/homebrew-tap/blob/main/.github/workflows/check.yml)
  runs `brew style` and the same offline `brew audit --cask --strict` checks, on the latest stable
  Homebrew, on the tap's pull requests and on each push to its `main`, on a GitHub-hosted
  `macos-15` runner with a `contents: read` token, no secret, no `pull_request_target` trigger
  and `Homebrew/actions/setup-homebrew` pinned by commit SHA. A fork's pull request can replace
  `check.yml` itself, so those settings do not bound it: what does is GitHub's token for a fork's
  pull request, which is read-only and gets no secret, and the tap's approval policy for fork
  runs. **⚠ setting:** the tap's fork pull request approval is `all_external_contributors`, so
  a fork's workflow runs only once a person approves it. **⚠ setting:** the tap's Actions
  permissions set `sha_pinning_required`, so GitHub refuses an action not pinned to a full
  commit SHA (docs/runbook/ci-release-packages.md, "Release packages", step 7, for both). The check is not
  required, so it never holds `homebrew.yml`'s push; it reports a pushed cask that Homebrew
  would reject. **⚠ limit:** while `MACOS_SIGNING` is not `developer-id` (B14), the `.dmg` is
  ad hoc signed and not notarised, so Gatekeeper cannot vouch for it; the cask's caveats then tell
  users to choose Open Anyway in System Settings, and never to remove the quarantine flag. A
  notarised release's cask has no caveats.
  [`names the release dmg for the version and pins its sha256`](../../tools/package/test/cask.test.ts),
  [`refuses a pre-release, a version that is not SemVer, and a bad sha256`](../../tools/package/test/cask.test.ts),
  [`refuses repo %j`](../../tools/package/test/cask.test.ts),
  [`declares arm64, the minimum macOS, the app and the vimma binary, and no flight blocks`](../../tools/package/test/cask.test.ts),
  [`zaps Application Support and Caches, never ~/.config/vimma`](../../tools/package/test/cask.test.ts),
  [`caveats point to Open Anyway, never to xattr or --no-quarantine`](../../tools/package/test/cask.test.ts),
  [`checks the cask with brew style and an offline brew audit --cask --strict`](../../tools/package/test/cask.test.ts),
  [`refuses to install outside GitHub Actions`](../../tools/package/test/cask.test.ts),
  [`runs vimma --version through the installed link and compares it with the app's binary`](../../tools/package/test/cask.test.ts),
  [`runs the bundle's binary through an absolute link, with every argument unchanged`](../../tools/package/test/macos-vimma.test.ts),
  [`refuses to run from outside an app bundle`](../../tools/package/test/macos-vimma.test.ts),
  [`puts the vimma wrapper into Contents/Resources/bin, executable, before signing the app`](../../tools/package/test/macos.test.ts),
  [`macos-smoke checks the cask with brew and installs the dmg through it`](../../tools/package/test/release-workflow.test.ts),
  [`macos-tap starts homebrew.yml on main once the cask is on a published release`](../../tools/package/test/release-workflow.test.ts),
  [`every step that asks api.github.com sends the job's token`](../../tools/test/github-api-auth-workflow.test.ts),
  [`takes the cask from the published release only, with no GitHub token`](../../tools/package/test/release-workflow.test.ts),
  [`runs when a release is published, or by dispatch with a tag; never on a push or a PR`](../../tools/package/test/release-workflow.test.ts),
  [`reads the release event nowhere but the start condition, TAG and the concurrency group`](../../tools/package/test/release-workflow.test.ts),
  [`a published release only starts the tap push on main`](../../tools/package/test/release-workflow.test.ts),
  [`the start step dispatches main's copy once the cask is on the published release`](../../tools/package/test/release-workflow.test.ts),
  [`the start step refuses the tag %j before anything is fetched`](../../tools/package/test/release-workflow.test.ts),
  [`the homebrew job runs only by dispatch, when the macOS release is enabled, here, from main`](../../tools/package/test/release-workflow.test.ts),
  [`the failure report covers start and the push, when the macOS release is enabled, here`](../../tools/package/test/release-workflow.test.ts),
  [`a release without the cask is an error`](../../tools/package/test/release-workflow.test.ts),
  [`the download step refuses %s`](../../tools/package/test/release-workflow.test.ts),
  [`checks SHA256SUMS-macos's signature against the documented identity when signing is on`](../../tools/package/test/release-workflow.test.ts),
  [`takes the tap key from the homebrew environment`](../../tools/package/test/release-workflow.test.ts),
  [`the tap key reaches only the push step`](../../tools/package/test/release-workflow.test.ts),
  [`pushes Casks/vimma.rb to the tap over SSH with github.com's pinned host key`](../../tools/package/test/release-workflow.test.ts),
  [`never replaces a newer cask with an older one`](../../tools/package/test/release-workflow.test.ts),
  [`reads the release's metadata and never requests a release file`](../../tools/test/release-asset-checks.test.ts),
  [`starts nothing, green, when %s`](../../tools/test/release-asset-checks.test.ts),
  [`fails when the release API answers %i`](../../tools/test/release-asset-checks.test.ts),
  [`no workflow requests a release file only to see that it exists`](../../tools/test/release-asset-checks.test.ts)

- B27. The Nix repository, `vimma-browser/nix`, decides what Nix users install: Nix evaluates its
  `package.nix` and builds it on the user's machine, and its `flake.lock` names the nixpkgs that
  supplies the run-time libraries of every flake user who does not bring their own (spec
  [nix-package](../specs/nix-package.md), decisions 8, 9, 12 and 13). So its `package.nix`
  **must** only ever be the `vimma.nix` that `release.yml` built for a published release, as the
  tap gets only the release's cask (B11). `nix.yml`'s `push` job, which pushes, runs only by
  `workflow_dispatch` from `main`, and only while `RELEASE_ENABLED` and `NIX_RELEASE_ENABLED` are
  `true`. It holds no GitHub token, runs no repository code and no Nix, restores no Actions cache,
  and takes `vimma.nix` only from the release's public download URLs, which answer 404 for a
  draft. It checks the file against `SHA256SUMS`, its one `version` line against the tag, and,
  with signing on, `SHA256SUMS` against `IDENTITY_REGEXP` with cosign. When `start` passed on the
  SHA-256 that the `check` job built and tested, it refuses a `vimma.nix` with any other, so a
  `replace_published` run between the check and the push cannot get an unchecked package pushed.
  It pushes only `package.nix`, as a commit that changes that file alone, over SSH to github.com,
  whose host key is pinned, never with `--force`, and never replaces a newer package with an
  older one. When the Nix repository's `main` moved since its clone (the weekly lock refresh
  changes `flake.lock`), it commits again on the new tip and pushes once more, then fails. A
  published release (`released`, never a pre-release), and a dispatch on the release's tag, which
  is the runbook's retry, run the tag's copy of `nix.yml`, which anyone with write access can edit
  on a tag of their own, so the jobs on the tag's ref hold no secret and no environment. `check`
  holds `contents: read` alone: it reads the release's metadata with that token, downloads
  `vimma.nix`, `SHA256SUMS` and the tarball, checks both files against `SHA256SUMS`, checks that
  `vimma.nix` names the tag's version and the tag's commit, and only then installs Nix from its
  release tarball, pinned by version and SHA-256 (`tools/package/install-nix.sh`), builds the
  package against the nixpkgs that `tools/package/nixpkgs.json` pins by revision and hash, and
  runs `tools/package/nix-smoke.sh` on the release tarball. No token reaches Nix, which fetches
  nixpkgs by revision from github.com's archive downloads, not through the API. It runs only when
  the ref is a tag, refuses a dispatch whose `tag` input is not its ref, and is the one release-path
  job that may run Nix on a tag (B26): its cache entries are scoped to the tag, and no job of the
  release path restores a cache. `start` `needs: check`, holds only `actions: write` and
  `contents: read`, runs no repository code, and starts `main`'s copy for the tag only once the
  release's metadata lists `vimma.nix`, read as B11's `start` reads it; it passes on `check`'s
  SHA-256 once it is 64 lower-case hex digits, takes its tag from the event, never from `check`,
  and fails when the release lists `vimma.nix` but `check` gave no SHA-256. Every event value,
  the tag and that SHA-256 included, reaches a `run:` script only through `env`, and each script
  checks its form before any other use. A failed `check`, `start` or push opens or comments on the
  `release-failure` issue from the `failure` job, which holds only `issues: write`, on the tag's
  runs and on `main`'s, and whose re-run line dispatches `nix.yml` on the tag, so that the check
  runs again first. The release key, `NIX_SSH_KEY`, is a write deploy key of the Nix repository
  alone, a secret of the `nix` environment, which only `main` may use, so no tag and no other
  branch can read it (as in B6 and B11). The lock refresh, `update-lock.yml` in the Nix
  repository, holds a second write deploy key there, in that repository's `lock-refresh`
  environment, limited to `main`; its push job runs no Nix and pushes only a commit that changes
  `flake.lock` alone, with the nixpkgs input's owner, repository and `nixos-unstable` unchanged and
  a newer revision on that branch, and the job that runs Nix holds no key. **⚠ limit:** the Nix
  repository's ruleset lets deploy keys bypass its pull-request rule as one class of actor, so it
  cannot hold either key to its own file: a holder of either key can push any file, a workflow
  file included, and can force-push or delete `main`, and so reach what the other key reaches. What bounds each key is which job can
  read it and what that job does. **⚠ limit:** a dispatch of `main`'s copy without the `sha256`
  input, which the runbook keeps for an earlier tag whose own `check` cannot run, pushes the
  release's `vimma.nix` without the build check, with a warning; every other check above still
  applies. The SHA-256 comes from the tag's copy of `nix.yml`, so it shows that the build check
  ran only when that copy is the release's own; what users get is bounded by `SHA256SUMS`, its
  signature and the version check, whoever dispatches the push. Neither `check` nor `start` acts on
  a pre-release. **⚠ limit:** a fix to `check` on `main` applies only from the next release's tag,
  since a tag's run uses the tag's copy. **⚠ setting:** the `nix` environment's only deployment
  policy is the branch `main`, and so is the Nix repository's `lock-refresh` environment's.
  **⚠ setting:** the Nix repository's ruleset on `main` forbids deletion and force pushes and
  requires a pull request; deploy keys bypass it, and admins bypass it only through a pull request.
  Its Actions settings set `sha_pinning_required`, fork pull request approval
  `all_external_contributors` and a read-only default token, as the tap's (docs/runbook/ci-release-packages.md,
  "Release packages", step 8, for all three). The Nix repository's own `check.yml` builds the
  pushed package through the flake and `default.nix` against the lock, the stable branch and
  `nixos-unstable`, with a read-only token and no secret, after the push; it is not required, so
  it never holds a push.
  [`has the start job, the push job and its failure report`](../../tools/package/test/release-workflow.test.ts),
  [`runs when a release is published, or by dispatch with a tag; never on a push or a PR`](../../tools/package/test/release-workflow.test.ts),
  [`reads the release event nowhere but the start condition, TAG and the concurrency group`](../../tools/package/test/release-workflow.test.ts),
  [`the push job runs only by dispatch, when the Nix release is enabled, here, from main`](../../tools/package/test/release-workflow.test.ts),
  [`passes the tag, the check's SHA-256 and every event value to run: through env only`](../../tools/package/test/release-workflow.test.ts),
  [`has a check job that runs only on the tag's ref, before start`](../../tools/package/test/release-workflow.test.ts),
  [`the check job holds contents: read only, with no environment and no secret`](../../tools/package/test/release-workflow.test.ts),
  [`the check job refuses a dispatch whose tag input is not its ref (%s)`](../../tools/package/test/release-workflow.test.ts),
  [`the check job checks vimma.nix and the tarball against SHA256SUMS before it installs Nix`](../../tools/package/test/release-workflow.test.ts),
  [`the check job refuses %s`](../../tools/package/test/release-workflow.test.ts),
  [`the check job builds vimma.nix against the pinned nixpkgs and runs nix-smoke.sh`](../../tools/package/test/release-workflow.test.ts),
  [`the check job gives the SHA-256 of the vimma.nix it checked as an output`](../../tools/package/test/release-workflow.test.ts),
  [`start needs the check job, so the push starts only once the check has passed`](../../tools/package/test/release-workflow.test.ts),
  [`start holds actions: write and contents: read, no environment and no secret`](../../tools/package/test/release-workflow.test.ts),
  [`start passes the check's SHA-256 of vimma.nix to main's copy once its form is checked`](../../tools/package/test/release-workflow.test.ts),
  [`start fails when the release lists vimma.nix but the check gave no SHA-256`](../../tools/package/test/release-workflow.test.ts),
  [`start takes its tag from the release event or the tag input, never from the check job`](../../tools/package/test/release-workflow.test.ts),
  [`takes the key from the nix environment`](../../tools/package/test/release-workflow.test.ts),
  [`the key reaches only the push step`](../../tools/package/test/release-workflow.test.ts),
  [`takes vimma.nix from the published release only, with no GitHub token`](../../tools/package/test/release-workflow.test.ts),
  [`runs no repository code and no Nix, and restores no Actions cache`](../../tools/package/test/release-workflow.test.ts),
  [`the download step refuses %s`](../../tools/package/test/release-workflow.test.ts),
  [`the push refuses a vimma.nix whose SHA-256 is not the one the check gave`](../../tools/package/test/release-workflow.test.ts),
  [`without the check's SHA-256, the push takes the release's vimma.nix unchecked`](../../tools/package/test/release-workflow.test.ts),
  [`checks SHA256SUMS's signature against the documented identity when signing is on`](../../tools/package/test/release-workflow.test.ts),
  [`pushes package.nix over SSH with github.com's pinned host key, never with --force`](../../tools/package/test/release-workflow.test.ts),
  [`never replaces a newer package with an older one`](../../tools/package/test/release-workflow.test.ts),
  [`rebases once onto a moved main, then fails`](../../tools/package/test/release-workflow.test.ts),
  [`the failure report also covers check and start, on the release event and on the tag`](../../tools/package/test/release-workflow.test.ts),
  [`the failure issue's re-run line runs nix.yml on the tag's ref, so that the check runs`](../../tools/package/test/release-workflow.test.ts),
  [`on a main that moved to a newer package, the retry pushes nothing`](../../tools/package/test/release-workflow.test.ts),
  [`no job restores or saves an Actions cache`](../../tools/package/test/release-workflow.test.ts),
  [`only nix.yml's check job runs Nix on a tag's ref, with a read-only token and no secret`](../../tools/test/workflow-tag-refs.test.ts),
  [`every step that asks api.github.com sends the job's token`](../../tools/test/github-api-auth-workflow.test.ts),
  [`reads the release's metadata and never requests a release file`](../../tools/test/release-asset-checks.test.ts)

- B12. The Flatpak build, `flatpak.yml` (spec [flatpak](../specs/flatpak.md)), publishes nothing,
  holds no secret and no environment, and each job's token only reads the repository. It
  **must** build a release only from the release's public download URL, which answers 404 for a
  draft, pinned to the tarball's SHA-256 in that release's `SHA256SUMS`, and with signing on
  only after `SHA256SUMS` passes `cosign verify-blob` against `IDENTITY_REGEXP`; flatpak-builder
  then refuses a tarball with any other hash. Event values reach its scripts only through `env`.
  The manifest generator accepts only a SemVer version, a lower-case SHA-256 and a bare file
  name, and its build commands are fixed strings. The build runs in a privileged container from
  the `fedora:44` image pinned by digest, on Flathub runtimes pinned by commit. A release event
  runs the tag's copy of the workflow, which has the same read-only token. The app's sandbox
  grants Firefox's Flatpak permissions and `~/.local/state/omarchy` read-only, never the home
  directory and nothing under `~/.config` but `gtk-3.0` read-only, so the Omarchy hook
  (section 7) is never installed from it. The container is privileged, since Flatpak's sandbox
  needs it inside docker, and runs the release build, which reaches the network; that is safe
  only on a GitHub-hosted runner, which every job is held to (B5). **⚠
  limit:** Fedora's packages (`flatpak`, `flatpak-builder`) are installed at their current
  versions from Fedora's signed repositories; the digest fixes only the base image.
  [`builds a published release from its download URL, checked against SHA256SUMS`](../../tools/package/test/flatpak.test.ts),
  [`checks the release's signature against the documented identity when signing is on`](../../tools/package/test/flatpak.test.ts),
  [`holds no secret and only reads the repository`](../../tools/package/test/flatpak.test.ts),
  [`passes event values to run: through env only`](../../tools/package/test/flatpak.test.ts),
  [`refuses %s`](../../tools/package/test/flatpak.test.ts),
  [`puts no input into a build command, so none can change what the build runs`](../../tools/package/test/flatpak.test.ts),
  [`pins the Fedora image by digest and the runtime and SDK by commit`](../../tools/package/test/flatpak.test.ts),
  [`grants Firefox's Flatpak permissions and the Omarchy theme read-only, never the home`](../../tools/package/test/flatpak.test.ts)
- B13. `vimma-ctl` ships inside the release packages (spec
  [ship-vimma-ctl](../specs/ship-vimma-ctl.md)). `release.yml`'s `ctl` job builds it from the
  commit `build` checked, and `macos-ctl` from the commit it checks as `build` does; `macos-build`
  **must** refuse a Mac binary built from any other commit. Both jobs **must** hold only a
  read-only token, no environment and no secret, since compiling the client needs none. The
  crate has no dependencies, so cargo downloads no crate, and the toolchain comes through the
  runner's rustup at the version `rust-toolchain.toml` pins. The binary reaches users only inside
  the packages, which `SHA256SUMS` lists and the `sign` jobs sign (B9, B10); it is never an asset
  of its own. Its notices, and on Linux its SBOM entry, come from the same jobs, after the binary is
  checked: `tools/package/ctl-notices.ts` copies the notices from the toolchain's sysroot and
  musl's `COPYRIGHT` from the repository (pinned by SHA-256 in `tools/package/vendor/README.md`),
  and reads every version from the build, so the SBOM names what is in the binary; `package`
  checks the merged SBOM against the CycloneDX schema before it is signed.
  [`ctl builds the checked commit's vimma-ctl, static, without the build environment`](../../tools/package/test/release-workflow.test.ts),
  [`ctl gathers vimma-ctl's notices and SBOM entry from the toolchain that built it`](../../tools/package/test/release-workflow.test.ts),
  [`package ships vimma-ctl's notices, lists it in the SBOM and checks both`](../../tools/package/test/release-workflow.test.ts),
  [`refuses a musl version it has no COPYRIGHT for`](../../tools/package/test/ctl-notices.test.ts),
  [`macos-ctl builds vimma-ctl on a Mac from the commit it checked, like build`](../../tools/package/test/release-workflow.test.ts),
  [`macos-build signs the Mac vimma-ctl into the app, from the same commit`](../../tools/package/test/release-workflow.test.ts),
  [`package puts vimma-ctl into every package and checks it in each`](../../tools/package/test/release-workflow.test.ts)
- B14. A macOS release is signed with Vimma's Apple Developer ID and notarised only while the
  repository variable `MACOS_SIGNING` is `developer-id` (spec
  [macos-build](../specs/macos-build.md), decisions 23 to 28). The four Apple secrets,
  `APPLE_DEVELOPER_ID_P12` (the Developer ID Application certificate and its private key, as
  base64 PKCS #12), `APPLE_DEVELOPER_ID_P12_PASSWORD`, `APPLE_NOTARY_API_KEY` (an App Store
  Connect API key, as the JSON `rcodesign encode-app-store-connect-api-key` writes) and
  `APPLE_TEAM_ID`, **must** be secrets of the `macos-sign` environment only, and only
  `release.yml`'s `macos-notarise` job reads them. Signing is split over three jobs, each on its
  own runner, so that no program the build produced ever runs where the secrets are: the
  disk-image tools that `macos-build`'s `mach` bootstrapped (`dmg`, `hfsplus`, `newfs_hfs`),
  handed over as an artifact and not checked against a pinned hash, parse the untrusted disk image
  in `macos-unpack` and pack the signed app in `macos-pack`, neither of which holds a secret, so a
  replaced tool, or a process it leaves behind, never sees a credential. `macos-notarise` **must
  not** run any binary from an artifact: it downloads the unpacked volume only as a tar file,
  fetches rcodesign by `fetch-rcodesign.sh`, which checks its SHA-256, and runs only that and
  `tools/package/macos-sign-app.sh`, which calls rcodesign and standard system tools. It holds a
  read-only token and no OIDC permission, and checks out the commit `macos-build` built. The
  job must equal its golden copy, `tools/package/test/macos-notarise.golden.txt`, line for line
  apart from the commits its actions are pinned to, and the workflow's top-level keys and `env:`
  are fixed, so any change to a command, a step key (`shell:`, `env:`, `working-directory:`) or a
  job key (`defaults:`, `container:`) is a visible change to that file in review. Before any
  credential is written, the app is unpacked and the SHA-256 of its manifest
  (`macos-app-manifest.sh`: every path, type, executable bit and SHA-256, computed with coreutils
  and `sha256sum` only) must equal `macos-build`'s job output `manifest_sha256`, the hash of the
  manifest of the app `macos-dmg.sh` signed ad hoc there. The script refuses any name that is not
  printable ASCII before it prints anything, and the step hashes its output only when the script
  succeeded, under `shell: bash` (`-eo pipefail`) for every step of the job, so a manifest it
  stopped writing partway, which could otherwise match while hiding a subtree, is never accepted.
  Only the hash reaches this job, as a job
  output, because an artifact can be deleted and uploaded again by any job of the run with its
  `ACTIONS_RUNTIME_TOKEN`, while a job's outputs cannot be changed by another job. So a replaced
  `macos-volume` artifact, or an app a replaced unpack tool changed, is refused before any
  credential exists. A replaced `macos-signed-app` or `macos` artifact would have to carry
  Vimma's Developer ID signature, notarised, for the tag's version line, or `macos-smoke`'s
  signature, team and version checks fail. The manifest refuses any symlink, as Vimma.app has none,
  and the sign script refuses a symlink again, as well as a name rcodesign's scope syntax could
  misread (such as `:` or `@`) and an `Info.plist` whose `CFBundleExecutable` is not one plain
  file name (letters, digits, `.`, `_`, `+`, `-` and spaces, since Firefox's helpers such as
  "Vimma GPU Helper" have spaces in their names), so
  rcodesign cannot be led to read or write a file outside the bundle. The
  shell's `printf` writes the p12, its password and the key to files of mode 600 under
  `$RUNNER_TEMP`; rcodesign gets only their paths, never a secret on a command line; an
  `always()` step deletes them before the signed app is uploaded; no step echoes a secret. Before
  signing, the certificate's subject must be a Developer ID Application certificate whose team
  ID is `APPLE_TEAM_ID`. rcodesign's `--for-notarization` refuses any other certificate and a
  signature without Apple's timestamp. With `MACOS_SIGNING` set, a missing secret fails the
  release; it never falls back to an ad hoc `.dmg`. A hosted Mac then checks the published app
  with `codesign -dvv`, `spctl --assess` and `stapler validate`, and requires its team ID to be
  the repository variable `MACOS_TEAM_ID` (public in every signature, so not a secret), before
  `macos-sign` cosigns it; Gatekeeper alone would accept any team's notarised app. **⚠
  setting:** the `macos-sign` environment's only deployment policy is the branch `main`, so no
  branch or tag can run an edited workflow that reads the secrets (as in B6), and no repository
  secret of these names exists. It has no required reviewer, since a Firefox security release
  is built and signed into its draft without a person. **⚠ limit:** whoever can merge to `main` can change `release.yml` to
  misuse the secrets, as for every other environment. **⚠ limit:** the manifest hash comes from
  the same release run as the build, so it guards against `macos-unpack`, not against a
  compromised build, which signs what it builds anyway. Nor does it catch a disk-image tool that
  is already malicious inside `macos-build`: `macos-dmg.sh` runs mach's `unpack_dmg` with the same
  tools before it writes the manifest, so the manifest describes whatever that tool produced, and
  such a tool, running inside `macos-build`, could also write the `manifest_sha256` output itself.
  **⚠ limit:** nothing pins the
  disk-image tools themselves. A replaced tool in `macos-pack` could pack a different app than
  the one notarised, which `macos-smoke`'s signature checks then fail; it could also add other
  entries to the `.dmg`, which is not signed, or point its Applications link elsewhere, and
  `macos-dmg-check.sh` checks only the art files, not that nothing else is on the volume.
  **A leaked p12** lets its holder sign any Mac software that Gatekeeper accepts as Vimma's team,
  and, with any API key of the team, notarise it, until Apple revokes the certificate. The
  response is in `docs/runbook/ci-macos-build.md`, "Developer ID signing": unset `MACOS_SIGNING` so releases go
  out ad hoc, delete the secrets, ask Apple to revoke the certificate, then issue a new one. Once
  Apple revokes it, Gatekeeper refuses software signed with it; whether Vimma releases signed
  before the leak keep opening depends on the date Apple revokes it from (**unverified**: no
  revocation has been tried). **A leaked API key** lets its holder notarise and read the team's
  notarisation history, not sign: revoke it in App Store Connect (Users and Access,
  Integrations) and create a new one. The certificate's expiry is read from the certificate
  (its `notAfter` date, or the certificate list on developer.apple.com), not assumed, and it is
  renewed as the runbook's "Rotating" paragraph says, with a reminder 60 days before that date.
  [`the Apple secrets come from the macos-sign environment, in macos-notarise alone`](../../tools/package/test/release-workflow.test.ts),
  [`the macos-sign job runs no binary of the build: only the pinned rcodesign`](../../tools/package/test/release-workflow.test.ts),
  [`runs rcodesign and no disk-image tool, mach, node or other program of the build`](../../tools/package/test/macos-developer-id.test.ts),
  [`refuses a symlink that leaves the app, before rcodesign runs`](../../tools/package/test/macos-developer-id.test.ts),
  [`refuses every symlink, even one that stays inside the app, and an app that is a link`](../../tools/package/test/macos-developer-id.test.ts),
  [`refuses a file name outside [A-Za-z0-9._+ -] in a path it scopes a setting to (%j)`](../../tools/package/test/macos-developer-id.test.ts),
  [`signs the released 0.1.10 bundle's layout, spaced helper names passed intact`](../../tools/package/test/macos-developer-id.test.ts),
  [`refuses a CFBundleExecutable with a / or .., and a binary Info.plist`](../../tools/package/test/macos-developer-id.test.ts),
  [`changes when a byte, an executable bit or a file name changes`](../../tools/package/test/macos-developer-id.test.ts),
  [`macos-notarise checks the app against macos-build's manifest hash before the credentials`](../../tools/package/test/release-workflow.test.ts),
  [`the check catches %s`](../../tools/package/test/release-workflow.test.ts),
  [`a manifest script that stops partway never passes the hash check`](../../tools/package/test/release-workflow.test.ts),
  [`refuses a name with a newline, a control character or a non-ASCII byte, printing nothing`](../../tools/package/test/macos-developer-id.test.ts),
  [`%s runs only when MACOS_SIGNING is developer-id, after %s`](../../tools/package/test/release-workflow.test.ts),
  [`writes the credentials to owner-only files and fails when one is missing`](../../tools/package/test/release-workflow.test.ts),
  [`removes the credentials in an always() step before anything is uploaded`](../../tools/package/test/release-workflow.test.ts),
  [`macos-smoke takes the ad hoc dmg only when Developer ID is off`](../../tools/package/test/release-workflow.test.ts),
  [`macos-smoke checks the Developer ID of Vimma's team, notarisation and Gatekeeper`](../../tools/package/test/release-workflow.test.ts),
  [`fails %s`](../../tools/package/test/macos-developer-id.test.ts),
  [`checks the certificate is a Developer ID Application of APPLE_TEAM_ID before signing (%j)`](../../tools/package/test/macos-developer-id.test.ts),
  [`passes the password and the API key as files, never on a command line`](../../tools/package/test/macos-developer-id.test.ts),
  [`signs in one rcodesign run, nested code inside-out with mach macos-sign's settings`](../../tools/package/test/macos-developer-id.test.ts),
  [`the browser gets Firefox's production entitlements without the restricted pair`](../../tools/package/test/macos-developer-id.test.ts)

- B15. `site-dispatch.yml` (spec [site-keys-mirror](../specs/site-keys-mirror.md)) tells
  `vimma-browser/vimma-site` about a published release (`vimma-release`, never for a
  pre-release) or a change to `docs/bindings.json` on `main` (`vimma-bindings`). Its `dispatch`
  job holds the private key of the org's GitHub App `vimma-site-dispatch`, the secret
  `SITE_DISPATCH_APP_KEY` of the `site-dispatch` environment, with the app's client ID in the
  variable `SITE_DISPATCH_APP_ID`. The key **must** reach only `main`'s copy of the workflow:
  with it a token can push to `vimma-site`'s branches, and `release-sync.yml` there sets
  auto-merge on its `release-sync/<tag>` pull requests and keeps commits pushed to them by hand,
  while `vimma-site`'s `main` ruleset asks for no approval, only the `build` check. A commit
  pushed to an open release-sync branch therefore merges itself and deploys to vimma.dev.
  `dispatch` **must** declare `environment: site-dispatch` and run only for a push to `main` or a
  `workflow_dispatch` on `refs/heads/main`. Its `GITHUB_TOKEN` has no permission, it checks
  nothing out and runs no repository code. `actions/create-github-app-token`, pinned by commit
  SHA, **must** mint the token for `vimma-site` alone with `contents: write`, what the
  `repository_dispatch` endpoint requires; the token lasts an hour, and the one API call goes to
  `vimma-site`'s `dispatches`. Without the variable or the key the job fails, so a release the
  site was never told about shows as a red run. A published release runs only `start`, from the
  tag's copy of the file, which anyone with write access can edit on a tag of their own; `start` holds only `actions: write`, no environment and
  no secret, runs no repository code, and starts `site-dispatch.yml` on `main` with
  `release=true`, as `homebrew.yml` does (B11). An edited copy on a tag or branch may ask for any
  permissions and read the repository's and organisation's secrets, but gets nothing a
  write-access user cannot already get by pushing a branch: it cannot deploy to the
  `site-dispatch` environment, so it cannot reach the key. Event values, the release's tag among
  them, reach the shell only through `env`. **⚠ setting:** the `site-dispatch` environment's
  only deployment policy is the branch `main`, and the repository holds no
  `SITE_DISPATCH_APP_KEY` of its own (docs/runbook/ci-vimma-devs-keys.md, "vimma.dev's keys"). **⚠ setting:** the
  app holds only Contents read and write (with Metadata read) and is installed on `vimma-site`
  alone, so a leaked key reaches no other repository and cannot change `vimma-site`'s workflows
  (that needs the Workflows permission). **⚠ limit:** the Cloudflare Workers and Pages app builds
  `vimma-site`'s pushed branches, so a leaked key could also get a branch of its own built as a
  preview.
  [`the job that uses the key deploys to site-dispatch and runs only from main`](../../tools/test/site-dispatch-workflow.test.ts),
  [`the release event never reaches the key: start only starts main's copy`](../../tools/test/site-dispatch-workflow.test.ts),
  [`has no permission at the top level, and only start asks for one: actions: write`](../../tools/test/site-dispatch-workflow.test.ts),
  [`mints the app token for vimma-browser/vimma-site alone, with contents: write only`](../../tools/test/site-dispatch-workflow.test.ts),
  [`holds the app's key and no other secret, and no personal token`](../../tools/test/site-dispatch-workflow.test.ts),
  [`pins every action by full commit SHA and checks nothing out`](../../tools/test/site-dispatch-workflow.test.ts),
  [`sends the dispatch to vimma-site only`](../../tools/test/site-dispatch-workflow.test.ts),
  [`passes the tag and every event value to run: through env only`](../../tools/test/site-dispatch-workflow.test.ts),
  [`finds every form of run: script, so none escapes the env-only check`](../../tools/test/site-dispatch-workflow.test.ts),
  [`keeps the release event's run, a release dispatch and a bindings dispatch apart`](../../tools/test/site-dispatch-workflow.test.ts),
  [`fails without the app's ID or key instead of skipping the dispatch`](../../tools/test/site-dispatch-workflow.test.ts),
  [`never runs for a pre-release or outside vimma-browser/vimma`](../../tools/test/site-dispatch-workflow.test.ts)
- B16. The fonts in `tests/e2e/fonts/` are binary files from outside the project that a browser
  opens: the e2e harness gives them to the scenarios' browser on Linux (issue #944), and
  no package ships them. Each **must** be an unchanged copy of an upstream release (DejaVu 2.37,
  whose tarball's SHA-256 matched on GitHub and SourceForge; Liberation 2.1.5, whose font matched
  Ubuntu's package but for one glyph), and its own SHA-256 **must** be the one
  `tests/e2e/fonts/README.md` records, so a changed file fails the tests rather than reaching a
  browser unreviewed. The harness lets the content sandbox read that one folder in the
  throwaway profile only.
  [`lists every font file with the SHA-256 it has`](../../tools/e2e/test/fonts.test.ts),
  [`offers no font outside the vendored folder`](../../tools/e2e/test/fonts.test.ts),
  [`lets content processes read the pinned fonts' folder as well, when asked`](../../tools/e2e/test/launcher.test.ts)
- B17. D2 draws the two SVG pictures in `ARCHITECTURE.md` (issue #943). It is a build tool from
  outside the project (terrastruct/d2, MPL-2.0) that runs on a contributor's machine and is
  never shipped. `tools/diagrams/render.ts` **must** pin its release by version (v0.9.0) and by
  the SHA-256 of each platform's tarball, copied from the release's `SHA256SUMS`, and **must**
  check the downloaded bytes in memory before handing them to `tar` on stdin. It unpacks into a
  folder beside the cache and moves it into place, and records the binary's own SHA-256, so an
  interrupted or altered install is downloaded again rather than run. D2 **must** run only when
  a person runs `npm run diagrams`: no workflow, no other npm script, `npm ci`, lint or test
  renders. CI runs only `npm run diagrams:check`, which needs no D2 and fails on an SVG that is
  behind its source, was edited by hand, or holds a script, `foreignObject`, an event handler or
  an address other than the SVG namespaces and D2's embedded `data:` fonts.
  `VIMMA_D2=<path>` uses a binary the person chose; only the version it reports is checked.
  The SVGs embed subsets of D2's default fonts, Source Sans Pro and Source Code Pro (SIL OFL
  1.1). **⚠ limit:** the pin trusts the release that GitHub served when the sums were copied.
  [`is a fixed release, with a SHA-256 for each platform contributors use`](../../tools/diagrams/test/render.test.ts),
  [`a download whose checksum differs is refused`](../../tools/diagrams/test/render.test.ts),
  [`is unpacked aside and moved into place, with its hash recorded and checked on use`](../../tools/diagrams/test/render.test.ts),
  [`a half-unpacked cache, with no recorded hash, is not used`](../../tools/diagrams/test/render.test.ts),
  [`VIMMA_D2 of the pinned version is used, with no cache folder needed`](../../tools/diagrams/test/render.test.ts),
  [`no workflow and no npm script but diagrams renders: CI only checks`](../../tools/diagrams/test/render.test.ts),
  [`fails when an SVG was edited after the render`](../../tools/diagrams/test/render.test.ts),
  [`the committed SVGs hold none of them`](../../tools/diagrams/test/render.test.ts)
- B18. A guard that a workflow runs from the base branch (`git show "$BASE:tools/…"`: the
  classifier of docs-only, browser and Rust changes in ci.yml and e2e.yml (B22), the release key guard in key-guard.yml) judges the
  pull request whose checkout it runs in, so **nothing** of that checkout may run before it. In
  such a job exactly one step runs the guard, and only `actions/checkout`, pinned by its full
  commit, comes before it, with no input but `fetch-depth` and `persist-credentials`, and no
  `run:` step of any kind: a script from the checkout, `make`,
  corepack, pnpm, bun or node by its path would each run the pull request's code, so the rule
  refuses every `run:` step rather than judging commands. Setting up a tool counts:
  `actions/setup-node` prints the versions of `npm` and `yarn` in the checkout, and a package
  manager reads its configuration, which can name a program to start, from the current
  directory, so a pull request could run its own code before the guard and change what the guard
  answers. The guard step's `run:` text is pinned exactly, so a command appended after it fails
  the test; it has no `shell:` or `working-directory:`, and its environment holds only the event
  values it reads, each pinned (`BASE` is the base commit, in key-guard.yml the default branch's
  tip `github.sha`, `HEAD`, the event's labels, the pull
  request's number, and key-guard.yml's read-only token, which the step unsets before its node
  runs): `NODE_OPTIONS` or
  `BASH_ENV` would make its own node or bash load a file from the checkout. The job's keys come
  from a short allow-list (no `container:`, `services:`, `defaults:`, `env:` or
  `continue-on-error:`), and so do its workflow's (no `defaults:` or `env:`), since each changes
  how the guard step runs or what its failure means. key-guard.yml, on `pull_request_target`,
  checks out the base, not the pull request, and is held to the same rule. All four guard jobs (ci.yml `check` and `vimma-ctl-macos`, e2e.yml `changes`,
  key-guard.yml) meet this with no exception. These guards therefore run on the runner image's
  own Node and stay `.mjs` (ADR-025, decision 7). The `actions/setup-node` steps that run before
  other tools, on trusted refs only, set `YARN_IGNORE_PATH`, which Yarn 1 honours, and
  `package-manager-cache: false`.
  [`nothing runs in the pull request's checkout before a guard from the base`](../../tools/test/runner-node.test.ts),
  [`refuses %s before or around a guard from the base`](../../tools/test/runner-node.test.ts),
  [`refuses a workflow-level defaults or env in a guard's workflow`](../../tools/test/runner-node.test.ts),
  [`a setup-node before a guard or a token-holding tool never caches by itself`](../../tools/test/runner-node.test.ts)
- B19. Every `actions/checkout` in a job that a pull request runs (a workflow with a
  `pull_request*`, `merge_group`, `issue_comment` or `workflow_run` trigger, or one such a
  workflow calls) **must** set
  `persist-credentials: false`. Without it the checkout writes the job's token into
  `.git/config`, where every later step reads it, and in these jobs the later steps are the pull
  request's own `npm ci`, scripts and tests; a read-only token still reads the repository and its
  API as the workflow. No step in these jobs needs the stored token: they read the history the
  checkout fetched (`fetch-depth: 0` where commitlint or a classifier needs the range), and a
  fetch of a missing commit works without credentials while the repository is public. The one
  exception is claude.yml `spec-pr`, which pushes the `claude/spec-*` branch with the checkout's
  credentials and runs only after `spec`, which only an `issues` event starts; the test checks
  that condition as well as the list.
  [`every checkout a pull request runs sets persist-credentials: false, but the listed ones`](../../tools/test/checkout-credentials.test.ts),
  [`a listed checkout runs only after a job that no pull request event starts`](../../tools/test/checkout-credentials.test.ts),
  [`follows a reusable workflow that a pull request workflow calls`](../../tools/test/checkout-credentials.test.ts)
- B20. Every dependency **must** come from a lockfile, by its hash. `npm ci` is the only npm
  install that any tracked file runs or tells a person or an agent to run: workflows, scripts (an
  extensionless file with a shebang and `mozconfig` included), `package.json`, runbooks,
  contributor and agent instructions, code and the Claude plugin alike, and **never** npm's
  install or update commands, in any spelling npm accepts and with any options before them, nor a
  command that fetches the package it names (create, init or link with a package). npx and
  `npm exec` run only a binary of a devDependency, as the lockfile records it, never with `--yes`
  or `--package`, and never with a package the code fills in unless `--no` keeps npx to what is
  installed. npm and npx spawned from code are read from their argument lists, in JavaScript
  (`execFileSync("npm", ["ci"])`, `Bun.spawn(["npm", "ci"])`) and Python (`["npm", "ci"]`),
  under any path or `.cmd` name and on either side of a ternary, and from every string literal: a
  list item the code fills in after the literals counts as any word, npx passes `--no` first,
  since without a terminal npm assumes `--yes`, and a program name held in a variable or given
  arguments that are not a list starting with a literal is refused, since what it runs cannot be
  read. Any other program spawned with a literal list is read as a command with its arguments,
  and each literal argument as a command of its own, so a shell given one with `-c` is read too.
  A script's line continued with a backslash is read with the lines it runs on to, and a
  workflow's or composite action's `run:` as the shell gets it, with continued lines and folded
  scalars joined. Where the test can read them, Yarn, pnpm and Bun install nothing and run nothing
  they fetch, and corepack, which downloads them, is not used; a deliberately hidden spelling,
  such as a command name kept in a shell variable or a quoted verb, is out of its reach and left to
  review. No download is run by a shell or an interpreter, whether piped to it or substituted into
  it. pip installs only with `--require-hashes`; a crate is installed only with `--locked`, from a
  git source only at a fixed `--rev`; Cargo.lock is never rewritten by a command, and every cargo
  command a workflow runs passes `--locked`. Every `uses:` of a workflow or composite action is a
  file of this repository, an action at a full 40-character commit or a Docker image by digest,
  and so is every job's container and service image. `package-lock.json` is version 3 and every
  entry is resolved from `registry.npmjs.org` with a `sha512` integrity, with no exception:
  Surfer's dependency `is-apple-silicon`, which Surfer names by git, is taken from the registry by
  a root `overrides` entry, so npm fetches no package from git (spec, R5). No
  `package.json` names a dependency by git, URL, path, tag or a range wider than a caret, and the
  repository holds one lockfile and one `.npmrc`, which sets nothing but `ignore-scripts`. The
  test reads every file git tracks, so a new file is held to this without being listed. Its
  exceptions are explicit and checked: lines that name a command only to forbid it, test names,
  and two lines of a runbook that run wrangler in `vimma-browser/vimma-updates`, another
  repository, are allowed by their exact text, and the test fails when an allowed line is gone or
  no longer needs its allowance; the guard's own tests and the Claude plugin's Bash guard and its
  tests mark their fixtures as blocks, which no other file may. System packages from the runner's
  distribution (`apt-get`, `brew`, `dnf`) are signed by their distribution and outside this rule.
  [`no tracked file installs a package outside the lockfile or pipes a download to a shell`](../../tools/test/supply-chain.test.ts),
  [`reads an npx call from code whose arguments span lines`](../../tools/test/supply-chain.test.ts),
  [`reports a joined run: command once, on the line it starts on`](../../tools/test/supply-chain.test.ts),
  [`finds the command in %s: %j`](../../tools/test/supply-chain.test.ts),
  [`leaves prose and safe commands in %s: %j`](../../tools/test/supply-chain.test.ts),
  [`refuses %s`](../../tools/test/supply-chain.test.ts),
  [`allows %s`](../../tools/test/supply-chain.test.ts),
  [`each allowed line is still there and still faults without its allowance`](../../tools/test/supply-chain.test.ts),
  [`every cargo command a workflow runs keeps to Cargo.lock`](../../tools/test/supply-chain.test.ts),
  [`every action, reusable workflow and composite action step is pinned by full commit`](../../tools/test/supply-chain.test.ts),
  [`every job's container and service image is pinned by digest`](../../tools/test/supply-chain.test.ts),
  [`every package comes from registry.npmjs.org with a sha512 integrity`](../../tools/test/supply-chain.test.ts),
  [`refuses an entry with %s`](../../tools/test/supply-chain.test.ts),
  [`no package.json names a dependency by git, URL, path, tag or bundle`](../../tools/test/supply-chain.test.ts),
  [`one lockfile and one .npmrc, which sets no other registry`](../../tools/test/supply-chain.test.ts)
- B21. The package repositories' signing key (spec
  [package-repositories](../specs/package-repositories.md), decisions 3 to 6 and 11 to 16)
  **must** sign only metadata that a job of `update-publish.yml` on `main` has checked against
  the published releases, and only while the repository variable `PACKAGE_REPOS_ENABLED` is
  `true`. The key is the Cloud KMS key `vimma-packages/package-signing`, RSA-4096 with
  PKCS#1 v1.5 and SHA-256 at the `HSM` level, whose private half never leaves KMS; its IAM
  binding admits only GitHub OIDC tokens whose subject is the `package-signing` environment of
  `vimma-browser/vimma` (by the owner's and repository's numeric IDs), and `update-primary`'s
  binding admits only `update-signing`, so neither environment can sign with the other's key.
  `package-signing` admits `main` alone, and the Workload Identity provider admits only tokens
  from `update-publish.yml` at `refs/heads/main` (docs/runbook/ci-update-keys-and-update-host.md,
  steps 7b and 9). The jobs in `package-signing` hold `id-token: write` and nothing else, take
  the key version from `GCP_PACKAGE_KEY_VERSION` and refuse one that does not name
  `vimma-packages/package-signing`, never name the update key or `update-signing` (and the
  update key's jobs never name this key or this environment), and run from the repository only
  `tools/package/openpgp-kms.ts`, `tools/package/repos.ts` (whose `select` and `verify` start no
  other program) and the committed certificate `configs/package-signing/vimma-packages.asc`,
  checked out alone from `main`. No job sets `KMS_ENDPOINT`, so the signer talks only to Cloud
  KMS; it refuses a key version that is not `RSA_SIGN_PKCS1_4096_SHA256` at the `HSM` level, a
  reply whose CRC32Cs or key name do not match, and a public key or signature that is not the
  certificate's. Every step of these jobs runs with `pipefail`. `repo-prepare`, with no secret,
  chooses the releases (the newest published releases that carry the pacman package, at most
  five; the newest published release must be one of them, so the repositories never stop at
  an older version), checks each release's `SHA256SUMS` against `release.yml`'s cosign
  signature (B10), each downloaded package against it and each `.rpm` and pacman package
  against the committed certificate, builds the metadata and stops while the certificate is
  not committed. Before KMS signs anything, `repo-sign` chooses the releases again from
  GitHub's list, reads their `SHA256SUMS` from GitHub, never from the job before, checks each
  against `release.yml`'s cosign signature (anyone who can write the repository's contents could
  replace a release file, but not sign it as `release.yml` on `main`), and refuses metadata
  that is not exactly `repos.ts`'s for them: a file more or less, a symlink, a package under
  another SHA-256, size or under a second hash, an index whose checksum in `Release` or
  `repomd.xml` does not match, other releases than the chosen ones, a `Release` whose `Date` is
  not within the last hour (a later one would make apt refuse every later `Release`), or a
  setup file, key, `_redirects` or `_headers` that differs. It reads each file in the shape the
  build writes and no other, and refuses it unless writing back what it read gives the same
  bytes, so no client can read in it something the check did not: `Packages` and `Release`
  only with the fields Vimma's packages have, each once, compared without case as apt compares
  them, LF only, no control character, BOM or U+FFFD, and `Release`'s `Date` in
  apt-ftparchive's own form, a real day with its weekday; the rpm XML without comments, CDATA, DOCTYPE, processing
  instructions, other entities, `xml:` attributes, characters XML forbids or `]]>`, each
  package's elements and `<format>`'s children in createrepo_c's order, and each index file
  named after its own checksum and type with the sizes `repomd.xml` gives; every gzip file one
  member and nothing after it; and pacman's databases only as `repos.ts` writes them itself
  from repo-add's entries (ustar directory and files, no pax header, nothing after the end),
  compared decompressed, after which `repo-sign` writes their gzip itself, so it signs its own
  output. The relations are pinned to the ones `tools/package/package.ts` gives Vimma's
  packages, and to those a kept release built by an earlier package.ts still declares, recorded
  from its own packages in `tools/package/test/fixtures/relations-<tag>.json` (`RELATIONS` in
  `repos.ts`; a test checks package.ts ⊆ `RELATIONS` ⊆ package.ts ∪ the recorded releases):
  apt's `Depends`, `Recommends` and `Provides`; the `.rpm`'s requires (its declared ones and
  the exact sonames and symbol versions rpmbuild's ELF scan found in 0.1.22), its one
  recommends (`libpulse.so.0()(64bit)`) and its provides (the desktop file's `mimehandler()`
  ones among them); and pacman's `%DEPENDS%`, `%OPTDEPENDS%`, `%PROVIDES%` and `%CONFLICTS%`.
  An rpm relation carries no flags or version, but `vimma` and `vimma(x86-64)` provided at
  exactly the release's own version, since a version Vimma's `.rpm` does not declare can make
  an upgrade unsatisfiable, which dnf skips silently and so keeps users on the old release.
  Anything else, such as `Conflicts`, `Breaks`, `Replaces`, `Pre-Depends`, `rpm:obsoletes`,
  `rpm:conflicts`, `rpm:suggests`, `rpm:supplements`, `%REPLACES%`, or a dependency on any
  other package, is refused, and the file lists may name only Vimma's own paths: for the
  `.rpm`, `/usr/lib/vimma`, `/usr/bin/vimma*`, its desktop file, icons and documentation; for
  `vimma.files`, `opt/vimma`, its launchers in `usr/bin`, its desktop file and icons. It then checks each signature with `gpgv` against
  the committed certificate, and `publish` checks all of it again, the cosign signatures too,
  before it commits the tree in the manifest's commit to `vimma-updates`. The commit replaces
  the old repodata, whose file names change with their content, so a dnf or zypper that read
  the old `repomd.xml` a moment before the deploy can get a 404 for an index file once; its next
  refresh reads the new one. The public key's three copies, `vimma-packages.asc`
  and `repomd.xml.key` on the host and the key inline in `apt/vimma.sources`, must equal the
  committed certificate byte for byte before anything is pushed, and `publish` checks the copy
  `updates.vimma.dev` serves after it deploys, with a 302 to the release for the newest `.deb`,
  `.rpm`, pacman package and its `.sig`; it retries the whole set for up to 10 minutes and passes
  only on a round where every check holds, because a Workers deploy still rolling out can answer
  one request from the new version and the next from the old; the log shows each round's failed
  check. The host serves metadata only: `_redirects` sends each package that the metadata lists to
  `https://github.com/vimma-browser/vimma/releases/download/<tag>/<file>` with one static rule
  per file, built from names in `[A-Za-z0-9._~+-]`, and no placeholder. `publish` replaces the
  host's `_redirects` and `_headers` only when each is absent, one `repos.ts` writes, or (for
  `_headers`) the manifest's rule alone, so a rule added there by hand stops the push instead of
  being dropped in silence. The homepage each package manager shows (apt's `Homepage`, the
  rpm entry's `url`, pacman's `%URL%`) must be absent or Vimma's own GitHub page, so metadata
  from a compromised `repo-prepare` cannot get a link of its choosing signed; the other free text
  (the packager line, the summary and the description) is not pinned, changes nothing that is installed, and is
  left to that risk. While the repositories are on, a failed `repo-prepare` or
  `repo-sign` (a KMS outage, a lagging release list, a repository tool whose output changed)
  holds back the release's update manifest too, because the two announce a release together
  (decision 15); for a security release that cannot wait, the runbook's step 9 ships the
  manifest alone by unsetting `PACKAGE_REPOS_ENABLED` and running the manifest again. apt's `Release` has no
  `Valid-Until`, so the host can keep a user on older signed metadata (a freeze); Vimma's own
  update check still reports the newer release. Disabling the key version or removing its IAM
  binding stops every signature at once; KMS's Data Access audit log records each one.
  [`repo-prepare and repo-sign run in the Linux release's run on main, only with PACKAGE_REPOS_ENABLED`](../../tools/update/test/update-workflow.test.ts),
  [`nothing is signed while PACKAGE_REPOS_ENABLED is not true`](../../tools/update/test/update-workflow.test.ts),
  [`repo-prepare stops with what to do while the certificate is not committed`](../../tools/update/test/update-workflow.test.ts),
  [`repo-prepare checks each kept release against its cosign-signed SHA256SUMS and the packages' signatures`](../../tools/update/test/update-workflow.test.ts),
  [`repo-sign uses the package-signing environment and runs only the signer and repos.ts's checks`](../../tools/update/test/update-workflow.test.ts),
  [`repo-sign checks the metadata against the releases it chooses itself before KMS signs`](../../tools/update/test/update-workflow.test.ts),
  [`repo-sign takes only a version of the vimma-packages/package-signing key`](../../tools/update/test/update-workflow.test.ts),
  [`no job sets KMS_ENDPOINT`](../../tools/update/test/update-workflow.test.ts),
  [`the repositories' jobs, and publish's steps for them, run with pipefail`](../../tools/update/test/update-workflow.test.ts),
  [`publish waits for repo-sign while the repositories are on, and runs without it otherwise`](../../tools/update/test/update-workflow.test.ts),
  [`the host's key equals the committed key`](../../tools/update/test/update-workflow.test.ts),
  [`publish waits through a deploy that still answers some paths from the old version`](../../tools/update/test/update-workflow.test.ts),
  [`publish fails with the last answer when a path never redirects`](../../tools/update/test/update-workflow.test.ts),
  [`publish fails when the host serves another key`](../../tools/update/test/update-workflow.test.ts),
  [`publish fails when the host never serves the pushed InRelease`](../../tools/update/test/update-workflow.test.ts),
  [`publish pushes the metadata in the manifest's commit`](../../tools/update/test/update-workflow.test.ts),
  [`publish refuses to replace a _headers or _redirects it did not write`](../../tools/update/test/update-workflow.test.ts),
  [`replaces only host files it wrote, or the manifest's rule alone`](../../tools/package/test/repos.test.ts),
  [`accepts each _headers an earlier repos.ts wrote, as recorded`](../../tools/package/test/repos.test.ts),
  [`takes no homepage but Vimma's own, in each format`](../../tools/package/test/repos.test.ts),
  [`keeps the newest published releases that carry the repository packages, newest first`](../../tools/package/test/repos.test.ts),
  [`refuses a newest release without the pacman package, and a tag it does not keep`](../../tools/package/test/repos.test.ts),
  [`refuses an answer that is not a list of releases`](../../tools/package/test/repos.test.ts),
  [`accepts the metadata build wrote for the releases' own files, and SHA-256 alone in apt's`](../../tools/package/test/repos.test.ts),
  [`refuses metadata whose %s checksum is not the one the release's SHA256SUMS lists`](../../tools/package/test/repos.test.ts),
  [`refuses metadata for other releases than the ones chosen, such as an older set`](../../tools/package/test/repos.test.ts),
  [`refuses an extra file, a symlink, and a setup file, key, _redirects or _headers that is not repos.ts's`](../../tools/package/test/repos.test.ts),
  [`refuses a second hash in Packages, and Packages.gz or Release that does not match Packages`](../../tools/package/test/repos.test.ts),
  [`refuses repodata whose repomd.xml does not match its files`](../../tools/package/test/repos.test.ts),
  [`signed: wants the four signatures, and an InRelease whose text is Release's`](../../tools/package/test/repos.test.ts),
  [`writes one static redirect per kept package file, and no placeholder`](../../tools/package/test/repos.test.ts),
  [`refuses a tag or file name outside [A-Za-z0-9._~+-]`](../../tools/package/test/repos.test.ts),
  [`no job in update-signing names the package key, and no job in package-signing names the update key`](../../tools/update/test/update-workflow.test.ts),
  [`refuses %s`](../../tools/package/test/repos.test.ts),
  [`RELATIONS holds what package.ts declares and what recorded releases declare, nothing more`](../../tools/package/test/repos.test.ts),
  [`refuses an entry that %s`](../../tools/package/test/repos.test.ts),
  [`refuses an attribute on a text element`](../../tools/package/test/repos.test.ts),
  [`refuses a Packages that %s`](../../tools/package/test/repos.test.ts),
  [`refuses a primary.xml that %s`](../../tools/package/test/repos.test.ts),
  [`refuses a pacman database that %s`](../../tools/package/test/repos.test.ts),
  [`refuses %s in primary.xml`](../../tools/package/test/repos.test.ts),
  [`refuses a pacman database whose gzip member is followed by %s`](../../tools/package/test/repos.test.ts),
  [`refuses a Release Date in another form: %s`](../../tools/package/test/repos.test.ts),
  [`refuses repodata whose file name is not its checksum and type, or whose sizes differ`](../../tools/package/test/repos.test.ts),
  [`compares pacman's databases decompressed, and re-gzips them itself when asked`](../../tools/package/test/repos.test.ts),
  [`refuses a pax size that hides entries behind desc`](../../tools/package/test/repos.test.ts),
  [`refuses a Release whose Date is not within the last hour, before signing`](../../tools/package/test/repos.test.ts),
  [`refuses package sizes that are not the release assets' sizes`](../../tools/package/test/repos.test.ts),
  [`writes pacman's database itself: no MD5SUM, and the same bytes from the same desc`](../../tools/package/test/repos.test.ts),
  [`talks only to Cloud KMS, or to a fake on a literal loopback address`](../../tools/package/test/openpgp-kms.test.ts),
  [`refuses a key that is not the certificate's`](../../tools/package/test/openpgp-kms.test.ts)
- B22. A pull request **must not** be able to skip the work of a required check that its
  changes can reach. `tools/ci/docs-only.mjs`, run from the base branch (B18), lets the mochitest
  jobs of e2e.yml skip only when every changed path is on an allowlist of paths that no required
  job of e2e.yml reads (prose Markdown, workflows other than e2e.yml, named configs and `tools/`
  folders, and Vitest files outside `tools/e2e/` and `tools/branding/`), and lets ci.yml's cargo
  steps skip only when none of vimma-ctl's inputs changed. A path the allowlist does not name,
  a new folder included, runs everything, and so do an empty answer (any event but
  `pull_request`, a failed classifier, a base whose classifier predates the answer) and an
  empty change. A skipped job still reports success, so the required check names stay; the
  lint, typecheck and Vitest steps of the check job, commitlint, Semgrep, CodeQL and the release
  key guard are never gated by these two answers. The allowlist holds only while no file that the browser jobs
  run imports a skipped file, which a test checks over every tracked script.
  The classifier guards against a path misjudged in good faith; a pull request runs its own copy
  of the workflows, so it could rewrite an `if:` outright, and review of `.github/workflows/`
  keeps the workflows themselves honest (as for the key guard, B10). The informational macOS
  job's `npm test` skips with the mochitests, so a tooling change gets no macOS Vitest run.
  **⚠ limit:** the test follows imports, not a path that a script the browser jobs run passes
  to node or a shell; such a call to a skipped tool must move that tool off the allowlist. The
  pull request that adds the call changes a file the browser jobs read, so it runs them.
  [`#1600's files skip the browser jobs`](../../tools/ci/test/docs-only.test.ts),
  [`%s runs the browser jobs, and the reason names it`](../../tools/ci/test/docs-only.test.ts),
  [`no file that runs the browser jobs imports a file that skips them`](../../tools/ci/test/docs-only.test.ts),
  [`%s runs cargo, and the reason names it`](../../tools/ci/test/docs-only.test.ts),
  [`e2e.yml: the mochitest jobs run unless the change cannot reach the browser`](../../tools/ci/test/docs-only.test.ts),
  [`ci.yml: Markdown checks run on every change, the rest unless docs-only`](../../tools/ci/test/docs-only.test.ts)
- B23. claude.yml `spec` runs Claude Code with the Claude credential on a runner where Claude
  edits files and runs the tests it writes, so what reaches the model and what those commands
  see **must** stay narrow. The job runs only on an issue the maintainer opened and labelled
  (someone else's request is copied into a new issue). Claude gets the issue's title and body
  from the label event, saved to a file outside the checkout, and no `gh` tool: anyone can
  comment on a public issue, and `gh issue view --comments` would hand those comments to the
  model. The maintainer reads the issue's comments before adding `claude:go` and puts everything
  Claude should follow in the body. The tool list is pinned whole: edits only inside the checkout
  and never in `.git/`, reads only inside the checkout and the issue's folder (the default
  permission mode's reach, with no bare `Read` rule), no MCP server and no web tool. The job sets
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, which claude-code-action turns on by itself only for
  `allowed_non_write_users`: Claude Code then removes the Anthropic, cloud and Actions secrets
  from its tools' environments, runs them under bubblewrap in their own PID namespace (so the
  Claude process's `/proc/<pid>/environ` is out of reach) and keeps to the default permission
  mode, where only the allowlist decides. The job's setup-node saves no npm cache: an `issues`
  run uses `main`'s cache scope, which every pull request restores, and the commands Claude runs
  can write `~/.npm`. The patch is made with `/usr/bin/git` with hooks and fsmonitor off, and a
  patch holding what looks like an Anthropic credential is neither uploaded nor pushed.
  **⚠ limit:** the scrub is best-effort, as the action's documentation says. Claude's own process
  still holds the credential, so a model steered by the issue text could try to write it into a
  committed file in another form than the one the patch check matches; the artifact (7 days)
  and the `claude/spec-*` branch are public before anyone reviews them, and GitHub's secret
  scanning, which reports Anthropic keys to Anthropic for revocation, is the backstop. The
  commands Claude runs have network access and can read the job's `GITHUB_TOKEN`, which the
  action stores in the checkout's `origin` URL; that token is read-only (contents and issues) and
  expires with the job. The issue's author is the maintainer, so the body is the maintainer's
  text up to the label event.
  [`gives Claude no gh tool`](../../tools/test/claude-workflow.test.ts),
  [`runs only on the maintainer's own issue`](../../tools/test/claude-workflow.test.ts),
  [`saves only the issue's title and body before Claude, and the prompt names that file`](../../tools/test/claude-workflow.test.ts),
  [`keeps the Claude credential from the commands Claude runs`](../../tools/test/claude-workflow.test.ts),
  [`exports the patch with the system git and checks it for a credential before the upload`](../../tools/test/claude-workflow.test.ts),
  [`the header asks the maintainer to read the issue's comments before claude:go`](../../tools/test/claude-workflow.test.ts),
  [`a setup-node before a guard or a token-holding tool never caches by itself`](../../tools/test/runner-node.test.ts)
- B24. `tools/sync-core.ts` erases the types of a vimma-core module written in TypeScript
  (#1246, [ADR-027](../adr/027-core-typescript-erased.md)) before the copy that the release
  build packs, so what Firefox loads is not the reviewed file byte for byte. The erasure **must**
  only blank text: on every run, sync-core checks that the output is the source with some
  characters replaced by U+0020, the same length in UTF-16 code units and the same line breaks,
  with every other character in its place and no surrogate pair split, and stops the build
  otherwise. The one other character it accepts is the `;` amaro 2 writes over the first letter
  of a declaration it erases, and only in that layout, read in the source as well as the output
  so that blanking cannot make it: the source has `export`, `import`, `type`, `interface`,
  `function` or `namespace` first on its line; the rest of that line of the output is blank; only
  `\n` ends the lines involved; and the nearest line above that is not blank or a comment is
  the same in source and output and ends in a `}` with no comment, string or template
  substitution on it, or is a script's `"use strict";` with only comments above it, or holds
  only such a `;` in the same column, or does not exist and no string statement follows. Such a
  `;` is an empty statement where the source already ends one (a word at the start of a line
  never continues an expression that ends in `}`, and a `}` never leaves a statement body open),
  so it adds no code. A fault in the stripper, or
  a compromised one, can then only remove text and **never** adds code that is not in the
  reviewed file. **⚠ limit:** a removal can still change what runs: a blanked `!` inverts a
  condition, and blanked comment or string delimiters turn reviewed comment text into code;
  inside a template literal whose text has a line ending in `}`, an accepted `;` changes the text
  as a blank would. Such a change has to pass the parser and the tests that run
  the erased copy (the mochitests and the e2e scenarios load it), which is the backstop, as
  ADR-027 decision 4 says. The stripper is `amaro` in strip-only mode (the engine Node itself
  uses), locked in `package-lock.json` and a release-path root (B3), so its updates wait for a
  person. Syntax that has no erasure (an enum, a namespace with code, a parameter property) is
  refused by tsc (`erasableSyntaxOnly`) and by amaro; sync-core refuses a default export, which
  the generated `core/<name>.d.mts` would hide from tsc, and a `.ts` file under `vendor/`, which
  it would copy without erasing. The `.d.mts` files that let the browser code's tsc read the
  source's types are not packed: jar.mn packs `core/**/*.mjs`. The browser code itself never
  imports a `.ts` file. Firefox loads amaro's erasure while the unit tests (Vite) and the tools
  (Node) erase the same source themselves; a test compares amaro's syntax tree with Node's,
  empty statements aside.
  [`flatCore writes keys/keys.ts as keys.mjs, the source with its types blanked`](../../tools/test/sync-core.test.ts),
  [`refuses an erasure that does more than blank characters`](../../tools/test/sync-core.test.ts),
  [`accepts the semicolon amaro writes over a declaration that opens the module or follows a brace`](../../tools/test/sync-core.test.ts),
  [`refuses a semicolon where amaro writes none, and any other character in its place`](../../tools/test/sync-core.test.ts),
  [`stripTypes refuses syntax that is not erasable, naming the file and line`](../../tools/test/sync-core.test.ts),
  [`refuses a default export in a .ts module, which the shim cannot pass on`](../../tools/test/sync-core.test.ts),
  [`refuses a TypeScript file under vendor/, which would be copied without erasure`](../../tools/test/sync-core.test.ts),
  [`syncCore writes a .d.mts beside each .ts module that re-exports its source, none for .mjs`](../../tools/test/sync-core.test.ts),
  [`gives the program Node runs: amaro and node:module erase a module alike`](../../tools/test/sync-core.test.ts),
  [`emits a flat copy that Node imports, module by module`](../../tools/test/sync-core.test.ts),
  [`checks vimma-core's sources as sync-core erases them`](../../tools/test/typecheck.test.ts),
  [`lints a vimma-core .ts module under the purity rule, and fails on an enum`](../../tools/test/typescript-tools.test.ts),
  [`keeps .ts specifiers out of the code Firefox loads`](../../tools/test/typescript-tools.test.ts),
  [`the roots cover every package the release build job imports`](../../tools/deps/test/release-path.test.ts)
- B25. `tools/sync-browser.ts` erases the types of a browser module written in TypeScript,
  `vimma/<path>.mts` outside `core/` (#2174, `docs/specs/browser-typescript.md`), into
  `vimma/erased/<path>.mjs`, a git-ignored folder that `jar.mn` packages under the module's own
  URL (the packaging rule, `12-agents-mcp.md`). It calls sync-core's `stripTypes`, so the erasure
  **must** pass the same blanks-only check as B24, with the same ⚠ limit: what Firefox loads is
  the reviewed `.mts` file with spaces over its types (and amaro's `;` where B24 accepts it), and
  nothing is rewritten afterwards. A
  module whose erasure fails loses its erased copy, so the text of an earlier run **never** stays
  loadable, and the step stops with the file, line and column. The step **must** remove every
  file under `erased/` that has no `.mts` source and every dangling link under
  `engine/browser/base/content/vimma/`, so that a deleted or renamed module **never** stays
  loadable in a local build; it writes a file only when its text changed, through a temporary
  file and a rename, and it never follows a link at `erased/` or inside it (a link is removed
  and a folder made in its place; sync-core treats `core/` the same way). The sweep of dangling
  links runs only when `engine/browser/base/content/vimma/` is a real folder, never through a
  link there. The layering check refuses any path git tracks at `vimma/erased` or `vimma/core`,
  in any case, since macOS's file system does not tell `Erased/` from `erased/`. With no `.mts`
  file the step only removes leftovers of earlier runs, so a build packs the same tree as before
  it existed. `npm run import` runs it before `surfer import`, and `npm start`,
  `npm run mochitest`, `npm run e2e` and `npm run typecheck` run it first (`npm run e2e` only
  for a build that links its chrome files to the checkout: a packaged build reads its own from
  `omni.ja`, and the macOS smoke jobs run the harness with no npm package); the release build
  runs `npm run import`, so it packs the erased copies of the commit it builds. `npm start`,
  `npm run mochitest` and `npm run e2e` also refuse a local build in which a file `jar.mn` names
  one by one (not the `core/` pattern) is missing or is a link to another file than `jar.mn`
  names, with the commands that rebuild it; a build whose chrome files are copies, or packed in
  `omni.ja`, is not judged. ⚠ The check compares the end of a link's target with the path
  `jar.mn` names, not the checkout it leads into, so a build linked into another checkout's
  `engine/` passes; this concerns local runs only, since the release build runs
  `npm run import` in its own checkout. The stripper is the same locked `amaro` (B3, B24).
  [`sync-browser writes erased/<path>/<name>.mjs for each .mts, .sys.mts included`](../../tools/test/sync-browser.test.ts),
  [`sync-browser refuses erased text that is not the source with blanks`](../../tools/test/sync-browser.test.ts),
  [`sync-browser fails on an enum, a parameter property and a namespace with code`](../../tools/test/sync-browser.test.ts),
  [`sync-browser removes an erased file whose source is gone`](../../tools/test/sync-browser.test.ts),
  [`sync-browser removes a dangling link under engine/`](../../tools/test/sync-browser.test.ts),
  [`a link at engine/'s vimma folder is not swept, so nothing behind it is touched`](../../tools/test/sync-browser.test.ts),
  [`sync-browser leaves an unchanged erased file untouched`](../../tools/test/sync-browser.test.ts),
  [`a link at erased/ or core/ is replaced by a folder, and nothing behind it is touched`](../../tools/test/sync-browser.test.ts),
  [`replaces the link with a folder and leaves what it pointed at alone`](../../tools/test/sync-core.test.ts),
  [`a tracked file or link there fails, since sync-core and sync-browser own those paths`](../../tools/layering/test/layering.test.ts),
  [`with no .mts file, the packaged tree is unchanged`](../../tools/test/sync-browser.test.ts),
  [`import, start, mochitest, e2e and typecheck run sync-browser first`](../../tools/test/sync-browser.test.ts),
  [`sync-browser fails with the import instruction when a built link does not lead to the file jar.mn names`](../../tools/test/sync-browser.test.ts)
- B26. Only the release path's jobs **may** run on a release tag's ref, and only with actions
  that touch no Actions cache. Every run on the same tag shares that tag's cache scope: a published
  release's runs of `aur.yml` (whose `aur` job holds `AUR_SSH_KEY`), `flatpak.yml`,
  `homebrew.yml`, `nix.yml`, `site-dispatch.yml` and `update-publish.yml`, their re-runs, and any workflow
  that someone with write access dispatches on the tag (spec
  [nix-package](../specs/nix-package.md), decision 13). Those release-path jobs restore no cache;
  a dispatch on a tag could otherwise start jobs that do, such as the `cache: npm` of `ci.yml`,
  `e2e.yml`, `fuzz.yml`, `mutation.yml`, `pkgbuild.yml`, `sites.yml` and `startup-bench.yml`, or CodeQL's TRAP cache in
  `codeql.yml`. So every other job that a tag's run can start carries the guard
  `!startsWith(github.ref, 'refs/tags/')` as an operand of its condition's outermost `&&`, or a
  condition such as `github.ref == 'refs/heads/main'` that a tag's ref fails on any tag name, or
  depends on such jobs under a condition that a skipped need skips (`failure()` only when every
  job it depends on, directly or through other jobs, is kept off). The guard reads `github.ref`, the ref the cache
  scope is keyed by: a tag's ref always starts with `refs/tags/`, and a branch's with
  `refs/heads/`, whatever the branch is named, so no branch is mistaken for a tag. On a pull
  request (`refs/pull/N/merge`), a push to `main` and a scheduled run the guard is true, so no
  required check is skipped by it. `nix.yml`'s `check` job is the one release-path job that
  installs and runs Nix, with a read-only token and no environment or secret (B27); a test fails
  on any other job that a tag's run can start and that installs or runs Nix. The release path's
  jobs use only `actions/checkout`,
  `sigstore/cosign-installer`, and `actions/setup-node` with `package-manager-cache: false` and no
  `cache:`, because a run on a tag can also restore what runs on `main` saved, a scope the guard
  does not close; restoring nothing keeps those jobs out of both. A test reads every job of every workflow, a called workflow's jobs with their caller's
  events included, and counts as able to run on a tag any job whose condition it cannot judge, so
  a new workflow that a tag can start, or a new action on the release path, fails it until it is
  guarded or allowed. **⚠ limit:** a run on a tag uses the workflows of the tag's commit, so the
  guard holds only on tags made after it: an earlier release's tag runs unguarded workflows in its
  own scope, which no release-path job of a later release shares. A tag on another commit can
  only be pushed by someone with write access, who can change the workflows anyway.
  [`a job that a release event or a dispatch on a tag can start is on the release path`](../../tools/test/workflow-tag-refs.test.ts),
  [`a release-path job uses only actions that touch no cache, with their cache inputs off`](../../tools/test/workflow-tag-refs.test.ts),
  [`every release-path job runs on a published release's tag`](../../tools/test/workflow-tag-refs.test.ts),
  [`only nix.yml's check job runs Nix on a tag's ref, with a read-only token and no secret`](../../tools/test/workflow-tag-refs.test.ts),
  [`finds a step that installs or runs Nix`](../../tools/test/workflow-tag-refs.test.ts),
  [`a guard that a tag passes, or that sits under ||, keeps nothing off`](../../tools/test/workflow-tag-refs.test.ts),
  [`a dependent job is kept off only when a skipped need skips it`](../../tools/test/workflow-tag-refs.test.ts),
  [`counts a release, a tag push and a called workflow's caller, not a branch push or a PR`](../../tools/test/workflow-tag-refs.test.ts)
- B28. The macOS builds (`macos.yml`'s `build` and `release.yml`'s `macos-build`) **must** take
  the macOS SDK only from `tools/package/fetch-macos-sdk.sh`, run after `firefox-source.sh` and
  before the build, which reads it through `MACOS_SDK_DIR` (configure's `--with-macos-sdk`) and
  so never bootstraps the SDK itself. The script takes the package's URL, its SHA-512 and the
  SDK's path inside it from the verified Firefox source (Firefox's `macos-sdk.yml` toolchain
  list, the entry named for the `MacOSX<version>.sdk` that `toolchain.configure` requires), so
  the pin is Mozilla's, covered by B1, and moves with each Firefox update. One override replaces
  it: Apple withdrew the package that Firefox 162 pins (SDK 27.2, Apple's product 142-50405), so
  while Firefox's SHA-512 is exactly that package's, the script uses Vimma's own pin of the
  package that succeeds it (SDK 27.3, product 142-28105): its URL, SHA-512 and path. Any other
  Firefox pin is used as it is. That pin was taken from a download over HTTPS whose size and
  table-of-contents digest match the entry in Apple's software update catalogue, whose files
  match that table of contents, and whose signature over it verifies up to Apple's root
  certificate; it does not rest on another project's copy of the hash. `e2e.yml` fails the
  Firefox update that moves the pin until the override is removed. The script **must** refuse a
  URL outside `https://swcdn.apple.com/` and a value that is not a SHA-512, fetch over HTTPS
  only and without following a redirect, accept the file only when its SHA-512 is the pinned
  one, and unpack it with Firefox's own `taskcluster/scripts/misc/unpack-sdk.py`, which checks
  the SHA-512 again as it reads the file. It fetches the file in pieces of 4 MiB, each tried again
  every 5 seconds until it arrives whole or 25 minutes have passed, in a step limited to 30
  minutes; each try is limited to 300 seconds, and a wrong joined file starts over.
  `release.yml`'s `macos-build` runs the script of the commit `release.yml` itself runs from, not
  the tag's copy: Apple can withdraw a package after the tag is made, and the tag must not move.
  That commit is on `main` (the job's condition), is named by its hash (`GITHUB_SHA`), and already
  decides every step of the job, so this trusts no one new. A release's inputs are therefore the
  tag and that script; rebuilding a tag from its own tree alone uses the tag's copy. No artifact or release asset holds
  the SDK, since redistributing it is not known to be permitted (spec macos-build): a public
  repository's artifacts can be downloaded by any signed-in GitHub user.
  `macos.yml`'s `build` keeps the package in the Actions cache, so that a build does not depend on
  Apple still serving it (#2511). The cache is readable only by this repository's runs, so it stores
  the package for the repository's builds rather than distributing it; a fork's pull request run,
  once approved, restores the entry too and could copy it out, but the same package is public on
  `swcdn.apple.com`. The cache is a transport,
  never a source of trust. The key is `macos-sdk-<version>-<sha512>`, printed by
  `fetch-macos-sdk.sh --cache-key` from the same verified pins, so another SDK or another hash is
  another entry. The restore names no `restore-keys`; with no exact entry GitHub still restores an
  entry whose key starts with that key, and an exact entry, once saved, wins. The script uses
  a restored file only when it is a regular file whose SHA-512 is the pinned one, the check a
  download passes, and `unpack-sdk.py` checks it again; any other file is deleted, the step warns
  with the `gh cache delete` command for the entry (an entry is never replaced under its key),
  and the package is fetched from Apple. Restore and save are `actions/cache`'s separate
  `restore` and `save` actions, pinned by commit. The save runs only when `github.ref` is
  `refs/heads/main` and the event is not a pull request (a scheduled or dispatched run on
  `main`), after a miss, and only on a file the script put in the cache folder once its SHA-512
  matched. A pull request's run restores `main`'s entry but never writes one, and the job never
  runs on a tag. `release.yml`'s `macos-build` keeps fetching from Apple and touches no cache
  (B26): a SHA-512 check covers the package's bytes, not the restore. `actions/cache` unpacks an
  entry with `tar -P`, so a forged entry could write files anywhere the runner's user can before
  any check runs, and any job in `main`'s scope that is made to run hostile code can write an
  entry under a key no run has saved yet; a job that holds the Safe Browsing key and builds a
  release restores nothing.
  ⚠ limit: the restore in `macos.yml`'s `build` trusts `main`'s cache scope as the pull request
  jobs already do (`cache: npm`). An entry forged while no exact entry exists for the key (before
  the first save, after each eviction, one forced by filling the repository's 10 GB of cache
  included, and after each change of the SDK pin) would run code in that job, which holds no
  secret and a read-only token. Its ad hoc signed `.dmg` is not a release, and a scheduled run's
  `.dmg` is only as trustworthy as `main`'s cache scope: do not install it as if it were one. ⚠ limit: GitHub evicts an entry no run has used for 7 days, and the build runs weekly;
  after an eviction the next run on `main` fetches from Apple and saves it again. ⚠ limit: when
  Apple withdraws the pinned package, every macOS build without a cache entry fails at the
  deadline until the script pins another one; the Linux builds do not depend on it.
  [`fetches Firefox's pinned SDK piece by piece past 403s and cut-off pieces, then unpacks it`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`throws away pieces whose whole has the wrong SHA-512 and fetches them again`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`stops at its deadline, unpacking nothing, so the job fails with its own message`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`%s gives the macOS SDK step its own timeout`](../../tools/test/full-build-workflows.test.ts),
  [`no workflow uploads the macOS SDK, and only macos.yml's build caches it`](../../tools/test/full-build-workflows.test.ts),
  [`macos.yml restores the SDK package by its pinned key, and only a run on main saves it`](../../tools/test/full-build-workflows.test.ts),
  [`release.yml's macos-build fetches the SDK from Apple and touches no Actions cache`](../../tools/test/full-build-workflows.test.ts),
  [`prints the cache key: the SDK version and the pinned SHA-512, fetching nothing`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`uses a cached package with the pinned SHA-512 and does not ask Apple`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`ignores a cached package with another SHA-512, warns, and fetches from Apple`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`keeps a fetched package for the cache only once its SHA-512 is the pinned one`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`keeps nothing for the cache when the fetch fails`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`replaces a restored link instead of writing through it`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`refuses an SDK URL outside Apple's https://swcdn.apple.com/`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`fetches Apple's current package at our pinned URL and refuses any other bytes`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`unpacks our pinned package by its own SHA-512 and path`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`names our pin, not Firefox's, in the cache key`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`--check-override passes only while Firefox's pin is the withdrawn package`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`e2e.yml fails a Firefox update that leaves the macOS SDK override behind`](../../tools/test/full-build-workflows.test.ts),
  [`release.yml's macos-build runs the SDK script of the workflow's own commit`](../../tools/test/full-build-workflows.test.ts),
  [`refuses when no toolchain is the SDK Firefox's configure asks for`](../../tools/package/test/fetch-macos-sdk.test.ts),
  [`%s fetches the macOS SDK itself before building`](../../tools/test/full-build-workflows.test.ts),
  [`only the macOS builds fetch the macOS SDK`](../../tools/test/full-build-workflows.test.ts)
- B29. A build with `VIMMA_PGO=use` (spec [release-pgo-lto](../specs/release-pgo-lto.md):
  `release-pgo-trial.yml`, and `release.yml`'s Linux `build` job while the repository variable
  `RELEASE_PGO_ENABLED` is `true`) **must** take its compiler profile only from
  `tools/release/pgo-profile.ts`, run after `firefox-source.sh` and before the build. The script
  reads the Firefox revision from the verified source's `sourcestamp.txt` (B1), asks Mozilla's
  Taskcluster index for that revision's `linux64-profile` task, and accepts the task's
  chain-of-trust file only when it names that task and that revision. It downloads
  `profdata.tar.xz` over HTTPS only, follows each redirect itself and only over HTTPS to
  Taskcluster's own hosts (at most five), refuses more than 256 MB,
  and **must** fail unless the archive's SHA-256 is the one the chain-of-trust file lists. The
  archive may hold only `merged.profdata` and Mozilla's jar log `en-US.log`, each once; only
  `merged.profdata` is unpacked, and it must be a plain file. A revision without a profile task
  fails: no build is optimised from another revision's profile. The profile is never restored
  from the Actions cache (B2), and the job logs the task and the SHA-256 it used.
  `configs/common/mozconfig` adds the profile and LTO options only for `VIMMA_PGO=use` with
  `VIMMA_PGO_PROFILE` naming a non-empty file by an absolute path of letters, digits, `.`, `_`,
  `-` and `/` (mach's loader echoes each option unquoted, so configure gets the path that was
  checked), and stops configure for any other value, so a missing profile never becomes configure's default path in the objdir, and an
  unset `VIMMA_PGO` (the nightly, pull requests, local builds, `release.yml` with the variable
  off) changes nothing. A profile steers the optimiser (which code is inlined, laid out or specialised) and
  cannot change what the code does; it is parsed by `llvm-profdata`
  and clang, which come from the same Taskcluster through `--enable-bootstrap` with the same
  check, so it adds no party the build does not already trust
  ([11](11-out-of-scope-and-trust-boundaries.md)).
  Such a build **must** compile Rust with the version `tools/release/rust-toolchain.ts` reads
  from the verified source's `taskcluster/kinds/toolchain/rust.yml` (the `--channel` of the one
  task aliased `linux64-rust`, accepted only as a plain `MAJOR.MINOR.PATCH`), installed by the
  runner's rustup from the Rust project's channel over HTTPS, which checks each component
  against the SHA-256 its channel manifest lists, and **must** fail unless `rustc --version`
  then names that version and configure's log shows it took that version; every workflow that
  sets `VIMMA_PGO` must run that step. It is the compiler the build already trusts at another version: no
  installer script is downloaded and run, and nothing is restored from the Actions cache.
  The jar log run (`tools/release/jarlog-run.ts`) starts the packaged build once, in a new
  profile and with a `HOME` of its own, both in a temporary folder deleted afterwards, with
  `MOZ_DISABLE_NONLOCAL_CONNECTIONS=1`, which aborts the browser on a connection to a public
  address, and prefs that turn off its background network and Vimma's update check;
  the log it leaves holds only archive and file names from the package. The trial's `build` job
  holds no secret and no environment, has a read-only token and checks out without credentials,
  and signs and publishes nothing; only its `report` job, which runs nothing from the
  repository and quotes no log, may write an issue.
  In `release.yml`, `VIMMA_PGO` is set in the `build` job alone, from the variable, and every
  step it adds runs only while it is `use`: with the variable off, the job runs the steps and
  uploads the files it did before, under its old 230-minute timeout (300 minutes with it on).
  The optimised release changes no other job, no published file name, the build ID rule (one
  `MOZ_BUILD_DATE`, and `build-id.ts` checks the second package as the first), the signing
  identity (B10) or the update chain. Before its tarball is uploaded the job **must** fail
  unless configure's `config.log` and `config.status` name the pinned Rust, `about:buildconfig`
  in that tarball lists `--enable-profile-use=cross` and `--enable-lto=cross`, and each
  `omni.ja` starts with the jar log's reads (`tools/release/pgo-checks.ts`); the release's SBOM
  names the profile by its task, revision and SHA-256 (`tools/package/sbom.ts`, which checks
  the record's form), and the run keeps that record and the jar log as an artifact no other job
  downloads. The jar log run starts the build in the job that holds the Safe Browsing key file,
  before `mach package` needs that file for the last time: the browser gets only `PATH`, the
  display and locale variables, not the file's path, and the key is compiled into the binary
  it runs anyway, so the run reaches nothing the job's own build code could not.
  ⚠ limit: the chain-of-trust file's own signature (`chain-of-trust.json.sig`) is not checked,
  as `mach` does not check it for a toolchain: the file and the archive come over HTTPS from
  Mozilla's Taskcluster, so the check catches a damaged or swapped download, not a compromise of
  Taskcluster, which would already reach the compiler. ⚠ limit: `MOZ_DISABLE_NONLOCAL_CONNECTIONS`
  does not block loopback, private or link-local addresses (the runner's metadata address
  included) nor name lookups; the run's job holds no secret, and its prefs, not that variable,
  are what keep the browser from asking. ⚠ limit: the unpacked size of `merged.profdata` is not
  capped; only an archive with the listed SHA-256 is unpacked. ⚠ limit: rustup does not check a
  signature on the channel manifest, only HTTPS to `static.rust-lang.org`, the same trust every
  other Rust build of the repository places in the runner's rustup (B13).
  [`VIMMA_PGO unset adds no option`](../../tools/test/mozconfig-pgo.test.ts),
  [`VIMMA_PGO=use adds profile-use, lto and the profile path`](../../tools/test/mozconfig-pgo.test.ts),
  [`VIMMA_PGO=use without a profile stops configure`](../../tools/test/mozconfig-pgo.test.ts),
  [`an unknown VIMMA_PGO value stops configure`](../../tools/test/mozconfig-pgo.test.ts),
  [`VIMMA_PGO=use refuses a profile path that the shell would split or expand`](../../tools/test/mozconfig-pgo.test.ts),
  [`a profile with another SHA-256 is refused`](../../tools/release/test/pgo-profile.test.ts),
  [`a task without profdata.tar.xz is refused`](../../tools/release/test/pgo-profile.test.ts),
  [`the archive may hold only merged.profdata and en-US.log`](../../tools/release/test/pgo-profile.test.ts),
  [`takes the SHA-256 only from the chain-of-trust file of the task and revision asked for`](../../tools/release/test/pgo-profile.test.ts),
  [`follows a redirect only over HTTPS and only to Taskcluster's storage, at every hop`](../../tools/release/test/pgo-profile.test.ts),
  [`refuses a revision that has no profile task`](../../tools/release/test/pgo-profile.test.ts),
  [`names the channel of the task Mozilla's Linux build uses as linux64-rust`](../../tools/release/test/rust-toolchain.test.ts),
  [`refuses a channel that is not a fixed version`](../../tools/release/test/rust-toolchain.test.ts),
  [`pins Rust to the verified source's toolchain list for VIMMA_PGO=use, before any mach call`](../../tools/test/release-pgo-trial-workflow.test.ts),
  [`fails unless configure itself took the pinned Rust`](../../tools/test/release-pgo-trial-workflow.test.ts),
  [`every workflow that sets VIMMA_PGO pins Rust with rust-toolchain.ts`](../../tools/test/release-pgo-trial-workflow.test.ts),
  [`the jar log run sets MOZ_DISABLE_NONLOCAL_CONNECTIONS and a new profile`](../../tools/release/test/jarlog-run.test.ts),
  [`the build job holds no secret, no environment and only a read-only token`](../../tools/test/release-pgo-trial-workflow.test.ts),
  [`fetches the profile from the verified source's revision before any mach call`](../../tools/test/release-pgo-trial-workflow.test.ts),
  [`only a scheduled run that did not succeed reports, from a job that runs nothing from the repository`](../../tools/test/release-pgo-trial-workflow.test.ts),
  [`sets VIMMA_PGO for the build job only while RELEASE_PGO_ENABLED is true`](../../tools/package/test/release-workflow.test.ts),
  [`every step this spec adds is conditional on RELEASE_PGO_ENABLED`](../../tools/package/test/release-workflow.test.ts),
  [`with RELEASE_PGO_ENABLED off, a release runs the steps it ran before`](../../tools/package/test/release-workflow.test.ts),
  [`stops at 230 minutes as before, and at 300 for the optimised build`](../../tools/package/test/release-workflow.test.ts),
  [`fetches the profile and pins Rust from the verified source, before any mach call`](../../tools/package/test/release-workflow.test.ts),
  [`fails unless configure itself took the pinned Rust`](../../tools/package/test/release-workflow.test.ts),
  [`the Rust check reads configure's answer from %s`](../../tools/package/test/release-workflow.test.ts),
  [`records the jar log from the package, packages again and checks it while the key is there`](../../tools/package/test/release-workflow.test.ts),
  [`MOZ_BUILD_DATE is set before the first mach call and never again`](../../tools/package/test/release-workflow.test.ts),
  [`the build job's uploads are unchanged`](../../tools/package/test/release-workflow.test.ts),
  [`names the profile by its task, revision and SHA-256, and the SBOM stays valid`](../../tools/package/test/sbom.test.ts),
  [`refuses a record with %s`](../../tools/package/test/sbom.test.ts),
  [`writes the record the release's SBOM names the profile by`](../../tools/release/test/pgo-profile.test.ts),
  [`the build jobs check out clean and restore nothing from the Actions cache but the checked SDK`](../../tools/test/full-build-workflows.test.ts)
- B30. The nightly startup benchmark (`startup-bench.yml`, spec
  [startup-benchmark](../specs/startup-benchmark.md), decisions 8 and 19) **must** measure in a
  job that holds no secret and a token that can only read (`contents: read`, and `actions: read`
  to find its last successful run, with the token passed as `GH_TOKEN` only to the step that
  asks), with checkouts that keep no
  credentials; that job builds `main` and the baseline commit from Firefox tarballs verified as
  in B1, and launches them only on loopback with throwaway profiles. Only the `report` job holds
  `issues: write`; it checks out and runs no repository code, and posts the report the measuring
  job wrote, on `main` only. The report quotes the benchmark's own table, commit ids and the
  subjects of `main`'s commits, each line cut to 300 characters and inside a code block whose
  fence is longer than any run of backticks in it, so that no commit message or launch error
  notifies an account or links an issue; a report of 60000 bytes or more is not posted. While the workflow runs with `--report-only`
  (decision 11), the `report` job does not start at all. The workflow runs on a schedule and by
  hand, never on a pull request or a push, and not on a tag (B26).
  [`the_measuring_job_has_no_secret_and_cannot_write`](../../tools/test/startup-bench-workflow.test.ts),
  [`the job holding the issue token runs no repository code`](../../tools/test/startup-bench-workflow.test.ts),
  [`a_report_only_run_opens_no_issue`](../../tools/test/startup-bench-workflow.test.ts),
  [`measures the baseline's own build, on the same Firefox, with every case`](../../tools/test/startup-bench-workflow.test.ts),
  [`commit_subjects_mention_nobody_and_link_no_issue`](../../tools/startup-bench/test/nightly-report.test.ts)
