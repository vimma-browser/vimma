### Releases (`release-please.yml`)

[release-please](https://github.com/googleapis/release-please-action) (v5.0.0, pinned
by SHA) keeps one release PR open, `chore(main): release X.Y.Z`, updated on every push to `main`.
It holds the next version and that release's `CHANGELOG.md` entry, and opens as a draft
(`"draft-pull-request": true`). **Merging it is the release**:
release-please tags `vX.Y.Z` and creates the GitHub Release with the same notes, **as a draft**
(below). Its `release-build` job then starts `release.yml`, which builds, signs and uploads the
packages to that draft (below, "Release packages"). Publishing the finished draft is the
maintainer's one click.

- **Releasing, step by step:** mark the release PR ready for review (`gh pr ready <n>`, or
  "Ready for review" on the PR); that runs the mochitests, Semgrep and CodeQL, which its draft
  rebuilds skipped ("Draft pull requests" above). Merge it once every required check is green;
  the code scanning rule keeps it blocked until CodeQL has analyzed the final head. If `main`
  gets another merge first, release-please rebuilds the PR, which stays ready, and the full
  checks run again on the new head. release-please opens only new release PRs as drafts: to
  turn the open one into a draft, run `gh pr ready --undo <n>` (no run starts, and the results
  on its head stay as they are).
- **Look at startup before merging it.** An open issue labelled `startup-regression` means
  startup has become slower than the baseline since the last release: read it and decide whether
  to release anyway (docs/runbook/ci-startup-bench.md, "The nightly run"). Until the nightly's
  thresholds are set it opens no issue, so read the summary of the last `startup-bench.yml` run
  instead (`gh run list --workflow startup-bench.yml --limit 1`, then its page). It blocks
  nothing: a measurement never holds a release back by itself.
- **Version source:** `surfer.json` `brands.vimma.release.displayVersion`, the version
  `vimma --version` and the About dialog show (spec m0-app-version), and `vimma-ctl --version`
  too, since `tools/vimma-ctl/build.rs` reads it (spec ship-vimma-ctl). The release
  PR bumps it through `extra-files` (jsonpath `$.brands.vimma.release.displayVersion`), plus
  `.release-please-manifest.json`, which must always match it (tested in
  `tools/package/test/release-workflow.test.ts`). The Firefox pin `version.version` is never
  touched; `upstream.yml` owns it. Release type `simple`: there is no root `version.txt`, so
  nothing else is written.
- **Bumps** (`release-please-config.json`, spec release-versioning): every release bumps the
  patch, whatever its commits are, breaking changes included (`"versioning":
"always-bump-patch"`): 0.1.1 → 0.1.2 → 0.1.3. The maintainer decides when to move to 0.2.0 or
  1.0.0 (below). Changelog sections: `feat` → Added, `fix` → Fixed; `perf`, `deps`, `upstream`
  and `revert` → Changed; `docs`, `test`, `build`, `ci`, `chore` and `refactor` are left out. A
  breaking change still gets its "BREAKING CHANGES" heading in the notes.
- **Moving to 0.2.0 (or 1.0.0), when you decide:** merge a PR whose squash commit ends with the
  footer `Release-As: 0.2.0`. Squash merges use the PR body as the commit body, so make that line
  the last paragraph of the PR body, on its own line, after the generated-by lines (any PR will
  do, such as the next small docs fix). release-please reads the footer before the versioning strategy, so the
  open release PR becomes `chore(main): release 0.2.0`; merge that. The footer applies once: the
  next release PR starts after the `v0.2.0` tag (which `force-tag-creation` creates even for a
  draft), so it no longer sees that commit, and patch bumps go on: 0.2.1, 0.2.2. **Use the
  footer, not `"release-as"` in the config.** The config option is applied before any commit is
  read, so it pins every later release PR to 0.2.0 until a second PR removes it; forget that,
  and every later release PR proposes 0.2.0 again. If the footer was not picked up (the release
  PR still shows the old next version), look at the squash commit's message on `main`:
  `Release-As:` must be in its last paragraph.
- **Every release starts as a draft.** `"draft": true` makes each GitHub Release a draft: only
  collaborators see it, and its download URLs answer 404 to everyone else. `release.yml` fills
  it with the packages while it is a draft, so a failed build is found before anything is public,
  and publishing it is one click on a release that already has its files. GitHub creates no tag
  for a draft, so `"force-tag-creation": true` makes release-please create `vX.Y.Z` first;
  without the tag, the next release PR would not find this release and would list every commit
  since the first one, and `release.yml` would have nothing to build. To ship a draft once its
  build is green: Releases → the draft → Edit → "Publish release". Before the click, check that
  each pull request in it that fixes a vulnerability in Vimma has the `security-fix` label: the
  update's urgency is read from the labels when the release is published, and the manifest run
  warns about each change labelled `security` that it counted as normal. Publishing builds nothing;
  it starts `aur.yml`, which pushes the AUR package (below, "Release packages").
  Once a release is published, `update-rehearsal.yml` checks each day that the release before
  it updates to it from `updates.vimma.dev` (docs/runbook/ci-update-keys-and-update-host.md,
  "The update rehearsal").
- **Keep drafts on, also once the release gate opens** (no public release until the maintainer
  has daily-driven Vimma). The gate is the click on "Publish release", not the config. Without
  `"draft"`, release-please would create a published release two hours before its files exist,
  and `aur.yml`, started by that publish, would fail on the missing files. A test keeps `draft`
  and `force-tag-creation` on.
- **The changelog line is the commit subject; the body explains why** (CONTRIBUTING.md). release-please
  writes subjects only. Firefox bumps are `upstream: firefox X.Y.Z (MFSA YYYY-N)` (upstream.yml),
  so a security dot release alone still produces a release PR (ADR-015: merged within 3 days).
- **A release shows the hand-written lines first, then release-please's list** (issue #529).
  `CHANGELOG.md` on `main` starts with `## [Unreleased]`, whose `- ` items under `### Added`,
  `### Changed`, `### Fixed` (or another Keep a Changelog heading) say what users see.
  release-please puts its new entry above that heading, so `tools/release/changelog.ts` moves
  the items in two places:
  - `move`, in the `firefox-notes` job, on every rebuild of the release PR: each item goes into
    the same section of the new entry, above release-please's `* ` items (a section release-please
    did not write is added after its own), and an empty `## [Unreleased]` stays at the top. It is
    part of that job's one `chore(release)` commit, with the Firefox edit below.
    `"always-update": true` in `release-please-config.json` makes release-please rebuild the branch
    from `main` on every run, not only when its own notes change: without it, a merge that adds
    only a changelog line would leave the release PR with the old lines and a conflict with `main`
    on `CHANGELOG.md`.
  - `notes`, in the `release-title` job, when the release is created: release-please writes a
    release's notes from the release PR's body, which holds only its own list, so the job adds
    the hand-written items of that version's entry in the tag's `CHANGELOG.md`, above the list.
    The update steps and third-party notice `release.yml` adds later go around them.

  `npm run changelog-lint` (part of `npm run lint`) fails when `## [Unreleased]` is not the first
  `## ` heading, appears twice, or holds anything but those headings and `- ` items (an item may
  continue on lines indented by two spaces), since `move` refuses what it cannot carry whole.
  Check by hand: `node tools/release/changelog.ts move CHANGELOG.md` on the release branch's file
  prints the edited file. The release PR's head without the `firefox-notes` commit fails CI's
  `changelog-lint` step, so it cannot be merged by hand or by auto-merge. If the job failed (a
  `move` error, or a 409 because release-please rebuilt the branch meanwhile), fix `[Unreleased]`
  on `main` if `move` named a line, then run release-please again: `gh workflow run
release-please.yml`. If `release-title` warns that a release's notes lack the hand-written
  lines, add them by hand: `node tools/release/changelog.ts notes <notes.md> --changelog
CHANGELOG.md --version X.Y.Z` on the tag's checkout prints the notes to paste.

- **The Firefox version in titles and headings** (spec firefox-versions). release-please can only
  title a release `vX.Y.Z` and head its entry `## [X.Y.Z](compare) (date)`, so two jobs after it
  edit both with `tools/release/firefox-notes.ts` (idempotent: a second pass changes nothing):
  - `firefox-notes`, on every run while the release PR is open: reads `CHANGELOG.md` and
    `surfer.json` from `release-please--branches--main` through the API, and when the newest
    heading lacks it, pushes one `chore(release)` commit that makes it
    `## [X.Y.Z](compare) · Firefox <version> (date)` and turns each bump line into
    `Firefox <version> ([MFSA YYYY-N](advisory))`. The push uses `RELEASE_PLEASE_TOKEN` (a
    `GITHUB_TOKEN` push would leave the release PR without required checks); without the token the
    job logs a notice and does nothing. release-please rebuilds the branch (dropping the commit)
    on every run, and the job then adds it back in the same run. The PR body keeps
    release-please's heading.
  - `release-title`, when a release was created: checks out its tag, titles it with
    `node tools/release/version-line.ts` (`Vimma X.Y.Z · Firefox <version>`, which must start
    with the tag's version) and applies the same edit to its notes, through `GITHUB_TOKEN`
    (`contents: write`). It changes only the name and the notes; a draft stays a draft. The
    edit resends the tag it verified (`tag_name`): GitHub detaches a draft from its tag when an
    edit leaves `tag_name` out (it becomes `untagged-…`), and publishing that draft would create
    a new tag on `main`'s head and build that commit. The job fails if the edited release names
    any other tag. To reattach a detached draft (`gh release edit` cannot find it by tag), find
    its id with `gh api repos/vimma-browser/vimma/releases --jq '.[] | [.id, .tag_name]'` and run
    `gh api --method PATCH repos/vimma-browser/vimma/releases/<id> -f tag_name=vX.Y.Z`.

  Check either by hand: `node tools/release/firefox-notes.ts CHANGELOG.md --surfer surfer.json`
  prints the edited file, and `node tools/release/version-line.ts` the title.

- **First release (one-time).** No `v0.1.0` tag exists, and the manifest's `0.1.0` (what every
  build so far shows) counts as released, so the first release is **0.1.1**: the release PR
  `chore(main): release 0.1.1` on branch `release-please--branches--main` lists every
  `feat`/`fix` since the first commit and puts its entry above the hand-written
  `## [Unreleased]` section. Just before merging it, edit `CHANGELOG.md` on that branch: replace
  the generated `0.1.1` list with the `[Unreleased]` sections and delete that heading. The
  generated list also has a false "BREAKING CHANGES" item (cd70146's body has a line starting
  `BREAKING CHANGE:`). release-please rewrites the branch on every push to `main`, so make the
  edit last, on top of the `firefox-notes` commit (pull the branch first; keep the
  `· Firefox <version>` in the `0.1.1` heading). From then on every entry is generated.
- **A merged security bump releases itself** (`security-release`, spec firefox-versions,
  ADR-020), while `AUTO_SECURITY_RELEASE` is `true`, as it is now. After a push to `main` that
  is the squash merge of the autopilot's `upstream/firefox-<version>` PR labelled `upstream` and
  `security`, `tools/release/security-release.ts` sets the open release PR to auto-merge with
  `RELEASE_PLEASE_TOKEN`, pinned to its head commit (`--match-head-commit`), and comments on the
  bump PR. A draft release PR is first marked ready for review through the same token, since
  GitHub never merges a draft; that starts the full checks the draft skipped, and the job sets
  auto-merge only once the newest mochitest and Semgrep checks on the head are no longer the
  draft's skips (the draft's mochitest check is a failure, never a skip, and holds the merge
  until the ready run's Linux suites end; it polls the head's check runs for up to 3 minutes, and fails without setting
  auto-merge if they do not start; a person then merges the ready PR). GitHub merges it
  when the required checks pass; that merge's push starts this workflow again, which tags and
  creates the draft release and starts `release.yml`. Publishing the draft stays a person's
  step, for security releases too, because a person checks what ships before installs take it
  (spec m6a-updater, decision 23); everything before it is automatic, so the one to three day
  cadence holds. Any other push logs a notice naming the check that did not hold (the run's
  summary), and the job never merges the first release PR (it requires an existing release).
  Commits merged after the bump and before the checks finish ship in the same release.
  `RELEASE_PLEASE_TOKEN` is required: with the variable on and no token, the job fails.
- **Names.** `include-component-in-tag` is off, so tags are `vX.Y.Z`, the branch is
  `release-please--branches--main` and the PR title `chore(main): release X.Y.Z`.

One-time setup:

1. Settings → Actions → General → Workflow permissions → tick "Allow GitHub Actions to create and
   approve pull requests" (the same setting as for upstream bumps).
2. Optional: the release PR, opened with `GITHUB_TOKEN`, triggers no CI until it is marked
   ready for review (by a person, so the event starts the workflows). Run
   `gh workflow run ci.yml --ref release-please--branches--main` before merging, or store a
   fine-grained token for this repo only (Contents, Pull requests and Issues: read/write) as
   `gh secret set RELEASE_PLEASE_TOKEN`; the workflow uses it when present.
3. Nothing more for the release build: tags and releases created with `GITHUB_TOKEN` trigger no
   workflows, but `release-build` starts `release.yml` with a `workflow_dispatch`, which
   `GITHUB_TOKEN` may send ([GitHub Docs, "Triggering a workflow from a
   workflow"](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#triggering-a-workflow-from-a-workflow)),
   so `RELEASE_PLEASE_TOKEN` is not needed for it.

The release-please job's token has `contents`, `pull-requests` and `issues: write` (labels go
through the issues API); it runs no repository code. `firefox-notes` reads with `contents` and
`pull-requests: read` and writes only through `RELEASE_PLEASE_TOKEN`; `release-title` has
`contents: write` and nothing else. Both run only `main`'s `tools/release/` (the tag is a commit
on `main`), never code from the release branch, and keep no token in their checkout.
`security-release` has `contents: read` (it checks out `main`) and reads and merges only through
`RELEASE_PLEASE_TOKEN`.
`release-build` has `actions: write` and nothing else, runs no repository code, and only sends
the `workflow_dispatch` for `release.yml` on `main` with the new tag; it runs only when a release
was created and `RELEASE_ENABLED` is `true`.

Turning on security releases (`AUTO_SECURITY_RELEASE`). The variable is on
(`gh variable get AUTO_SECURITY_RELEASE` prints `true`); these steps are for turning it on again
after it was stopped:

1. Check that `RELEASE_PLEASE_TOKEN` is set and unexpired (`gh secret list`), and that
   Settings → General → "Allow auto-merge" is on (`gh api repos/vimma-browser/vimma --jq
.allow_auto_merge` prints `true`).
2. `gh variable set AUTO_SECURITY_RELEASE --body true`.
3. Dry run, while `"draft": true` keeps everything private: open a PR from a branch named
   `upstream/firefox-<the version on main>` that changes only a comment, titled
   `upstream: firefox <that version>`, labelled `upstream` and `security`, and merge it. In that
   merge's `release-please` run, `security-release` should report the release PR set to
   auto-merge and comment on the PR; the release PR should then merge on its own once green,
   and a draft titled `Vimma 0.1.x · Firefox <version>` should appear. If the release PR waits
   for an approval instead (the ruleset's `require_extra_approval_for_unattributed_changes`),
   record it and turn the variable off until that is resolved. Afterwards delete the draft and
   its tag (`gh release delete v0.1.x --cleanup-tag`); the version moves on.
4. To stop the chain: `gh variable delete AUTO_SECURITY_RELEASE`, or for one release PR
   `gh pr merge --disable-auto <n>`.

#### Optimised release builds (`RELEASE_PGO_ENABLED`)

While the repository variable `RELEASE_PGO_ENABLED` is `true` (in any case: GitHub compares
without regard to case), `release.yml`'s Linux `build` job
compiles the release as `release-pgo-trial.yml` does (spec
[release-pgo-lto](../specs/release-pgo-lto.md)): Mozilla's published profile for the pinned
Firefox revision, cross-language thin LTO with the Rust version Mozilla builds that Firefox with,
and a jar log from one offline start of the package, which orders `omni.ja` for startup. Unset or
anything else, the job builds as before and none of the added steps runs. macOS is not affected.

What the optimised build gains, measured on the trial packages of one commit
(runs 52561391690 and 52561396731): warm first paint 477 → 431 ms (−9.8 %) and Speedometer 3
23.2 → 29.3 (+26 %). What it costs: the compile took 140 min where it took 76 without it, and
the link peaked at 3.3 GB within 5.2 GB for the runner. The release `build` job took 98 to 111 min
in December 2026 without the variable; its timeout is 300 min with it, 230 min otherwise. Run the
trial first if `main` has changed the build since its last green run
(`docs/runbook/ci-full-builds.md`, "Optimised build trial").

The variable has been on since 0.1.37, the first release built this way (`release.yml` run
53139333120): the `build` job took 122 min, 113 of them in the Build step, and the job's checks
passed (`about:buildconfig` lists both options; 682 of 2708 members of `omni.ja` and 730 of 5775 of
`browser/omni.ja` come first in the jar log's order). Measured on the published
`linux-x86_64.tar.xz` packages of 0.1.36 and 0.1.37, unpacked on one machine and started in turn
under Xvfb with the startup benchmark's launcher (`tools/startup-bench`): warm first paint, median of
20 interleaved pairs, 455 → 406 ms (−10.7 %, 95 % interval −13.4 to −9.8 %), session restored
494 → 450 ms (−8.8 %); Speedometer 3, median of 5 interleaved runs from the Firefox source's copy
served on loopback, 21.7 → 27.4 (+26 %). The two releases also differ in Vimma's own code, which
the startup figure includes; `libxul.so` is the size the trial measured for each build
(192,458,656 and 189,258,600 bytes).

```sh
gh variable set RELEASE_PGO_ENABLED --body true    # on, from the next release.yml run
gh variable get RELEASE_PGO_ENABLED                # what the next run reads
```

The job proves what it built before anything is uploaded, and fails otherwise: rustc in
configure's `config.log` and `config.status` is the version the source's toolchain list names
(step "Configure used the pinned Rust"); `about:buildconfig` in the packaged tarball lists
`--enable-profile-use=cross` and `--enable-lto=cross`, and each `omni.ja` starts with the jar
log's reads in their order (step "Check the optimised package"). The profile's Taskcluster task
and SHA-256 are in the log of step "Mozilla's PGO profile for this Firefox revision" and in the
release's SBOM (component `linux64-profile`); the run keeps that record and the jar log as its
`pgo` artifact for 90 days. The checks prove the options and the order, not how much of
Mozilla's profile matched Vimma's patched sources: clang compiles a function whose profile no
longer matches without one, silently.

**Rollback.** The variable is read when a run starts, so turning it off needs no pull request:

1. Before the draft is published: `gh variable set RELEASE_PGO_ENABLED --body false`, then run
   `release.yml` again for the same tag (`gh workflow run release.yml -f tag=vX.Y.Z`). It builds
   afresh and replaces the draft's files; nothing public has changed.
2. After the release is published: set the variable to `false`; the next release is built as
   before and the updater moves users to it. A complete MAR replaces every file, so an optimised
   and an unoptimised release update to each other like any other pair.
3. For good: revert the pull request that added the steps to `release.yml`. The mozconfig's
   `VIMMA_PGO` branch does nothing while the variable is off.

A release that fails in an added step (no profile task for the revision, a Rust or LTO failure,
a check of the package) is rebuilt with the variable off as in step 1, and the failure is
reproduced with `release-pgo-trial.yml` before the variable is turned on again.

#### Release announcements on Discord

Each published stable release is posted once to Vimma's Discord announcement channel, so people who
follow the server hear about it without watching GitHub. The post comes from `update-publish.yml`'s
`announce` job, after its `publish` job has pushed the Linux update manifest and `updates.vimma.dev`
serves it: the message never goes out before installs can update. It runs in the Linux run only,
because that is the one run every published release starts (the macOS run waits for the `.dmg`,
which can come hours later). `prepare` notes whether either published copy of the manifest already
offered the tag before the run, and `announce` posts only when neither did, so re-running a finished
run, or publishing the same tag's manifest again by hand, posts nothing a second time. The one
exception: after a manifest that offers nothing (`-f offer=nothing`), publishing the same tag again
posts it again. A dry run (`-f dry_run=true`), a draft, a pre-release, `-f offer=nothing` and the
macOS manifest post nothing.

The message is built by `tools/release/discord-announce.ts` from the GitHub release: the title
`Vimma X.Y.Z · Firefox N` linking to the release, the lines of the version's Security, breaking
changes, Added, Changed, Deprecated, Removed and Fixed sections (without the pull request and commit
links), and links to the full release notes and to [vimma.dev/install](https://vimma.dev/install/).
It stays within Discord's 4096-character embed description, cutting at a whole line and ending with
how many lines the notes have beyond it. The payload sets `allowed_mentions` to parse nothing, so no
text in a release can ping `@everyone`, `@here`, a role or a user (docs/security/16-update-check.md,
UP15). The post step builds the payload in memory from the release JSON and posts it in the same
process; no file is read on the way to the request. The release body is cut at 15,000 characters
before it is passed on, because Linux takes at most 128 KiB in one environment variable; the embed
shows 4096 characters, so only a giant release's "N more" count can come out low.

See the message a release would get, without posting it:

```sh
RELEASE_JSON=$(gh release view vX.Y.Z --json tagName,name,body,url,isDraft,isPrerelease) \
  node tools/release/discord-announce.ts post --dry-run
```

Setting it up, once:

1. In Discord, make the channel an announcement channel: the channel's settings → Overview →
   Announcement Channel (the server needs Community enabled).
2. In the same channel's settings: Integrations → Create Webhook (or Webhooks → New Webhook). A
   webhook made there posts to that channel. Name it `Vimma releases`, give it Vimma's icon, and
   copy its URL (Copy Webhook URL).
3. Store the URL as the repository secret `DISCORD_WEBHOOK_URL`: Settings → Secrets and
   variables → Actions → New repository secret, or `gh secret set DISCORD_WEBHOOK_URL` and paste
   it at the prompt (never on the command line, which keeps it in the shell's history). Without
   the secret, `announce` logs a notice and exits 0; it never fails a release.

On each release: a webhook cannot crosspost, so the post stays in Vimma's own server until it is
published. Open the message in the announcement channel and click **Publish** to send it to
every server that follows the channel. Crossposting from CI would need a bot token with the
Manage Messages permission, which this workflow does not hold.

If the post failed (Discord down, a deleted webhook), the run opens or comments on the
`release-failure` issue, saying that the update is live. Fix the webhook or the secret, then
re-run the failed job of that run: `gh run rerun <run id> --failed`. A new manifest run posts
nothing, since the manifest already offers the version. If `publish` itself failed after its
push (the host did not serve the manifest within 10 minutes), `announce` never ran, and no
later run will post either: the issue says so. Then post by hand: build the message as above and
paste its `content` and `description` into the channel, then click Publish.

Rotating the webhook: anyone who has its URL can post to the channel as the webhook, with any
name and avatar, until it is deleted. If the URL leaked (a log, a screenshot, a paste):
delete the webhook in the channel's Integrations → Webhooks, create a new one, and
replace the secret with `gh secret set DISCORD_WEBHOOK_URL`. Nothing else holds the URL.
