# Spec: whats-new

Status: draft · Area: `packages/vimma-core/src/updates/whats-new.ts` (new),
`tools/whats-new/` (new, the build step that bundles the notes), `tools/release/changelog.ts`,
`src/browser/base/content/vimma/updates/`, `host/update-ui.mjs`, `about/` or a page of its own
(open question 1), `packages/vimma-core/src/config/`, `jar.mn`,
`src/browser/branding/vimma/pref/firefox-branding.js`; `docs/guide.md`, `docs/config.md`,
`docs/limits.md` · Upstream patches: none · ADR: none

Issue: [#2305](https://github.com/vimma-browser/vimma/issues/2305)

Engine paths are relative to `engine/` and were checked against Firefox 162.0
(`config/milestone.txt`). Vimma facts were checked against this repository's `main` at release
0.1.31. release-please facts are from `release-please-config.json` (schema v17.11.2) and
`docs/runbook/ci-releases.md`. Anything not confirmed is marked **not checked**.

## Summary

After an update, Vimma says once that it is a new version and where its notes are, and
`:whatsnew` shows what changed in every release since the one the profile last ran. The notes
are part of the build, so reading them needs no network. One line of `config.toml` turns the
message off. The feature is built behind `vimma.feature.whatsNew`, which stays `false` until
releases come at most once a week, because a message after each of several releases a week is
noise.

## Problem

- Nothing in Vimma says what an update changed. Before the update, the status bar and a
  one-time message name the new version ([update-notices](update-notices.md)); after it, the
  only trace is the version on the start page and in `about:vimma`.
- The notes exist, but outside the browser: `CHANGELOG.md` in the repository and each GitHub
  release's text. A user who updates through `pacman`, `apt`, `dnf`, Homebrew or Nix never
  visits either, so a new key, a changed default or a new `config.toml` key goes unnoticed. A
  changed default is the worst case: the browser behaves differently and does not say why.
- A user who skips versions has several entries to find and read in the right order.
- Firefox's own answer, a web page opened in a tab at the first start after an update
  (Research), is switched off in Vimma (`startup.homepage_override_url` is empty,
  `src/browser/branding/vimma/pref/firefox-branding.js:9`), and could not serve here: it loads
  a page from the network, takes the focus at startup, and follows Firefox's version, which
  does not change in most Vimma releases.

## Behaviour

Every behaviour below holds only while `vimma.feature.whatsNew` is `true`. While it is `false`,
none of it shows: no message, no command, no page, no `config.toml` key and no pref written.
"Version" means Vimma's version (`AppConstants.MOZ_APP_VERSION_DISPLAY`, `0.1.31`), never the
Firefox version.

1. **The seen version.** The profile keeps the newest Vimma version whose notes it was told
   about, in the pref `vimma.whatsnew.seen`. It is written when the message of behaviour 3 is
   shown, when `:whatsnew` opens the notes, and by behaviours 2 and 6.
2. **A new profile sees nothing.** The first start of a new profile sets the seen version to
   the running version and shows no message, since the first-run setup is what a new profile
   reads. (What a profile that predates the feature sees is open question 7.)
3. **One message after an update.** When the running version is newer than the seen version,
   the focused browser window shows one message in the notice area above the status bar, for
   example `Vimma 0.3.1 · :whatsnew shows what changed`, and after skipped versions
   `Vimma 0.3.1 · :whatsnew shows what changed in 4 releases`. It is shown once per version,
   across restarts; it never takes focus or keys; `:messages` keeps it. It waits as the update
   message does ([update-notices](update-notices.md), Behaviour 2): with no browser window
   focused, or over a page in DOM full screen. It is not shown in a private window, and it
   waits while the agent workspace is the active workspace (open question 6).
4. **`:whatsnew`.** The command opens the notes in a tab of the current workspace, or selects
   that tab when it is already open. The page lists the releases newest first. With an unseen
   update it starts with the releases since the seen version under one heading
   (`Since 0.2.7`), and the earlier ones follow. Each release shows its version, its date, the
   Firefox version it is built on, and its changes: the hand-written lines first, then the
   `Added`, `Changed` and `Fixed` lists (open question 4). A release that fixes security issues
   says so on its heading.
5. **The page is an ordinary page.** `j` / `k` and the other scroll keys move it, link hints
   follow its links, and the key that closes a tab closes it. It follows the Vimma theme. It
   names the `config.toml` line that turns the message off. Its only links go to the
   project's pages on GitHub (the release, an issue), and nothing is requested until one is
   followed.
6. **Downgrades and equal versions.** When the running version is older than the seen version,
   the seen version becomes the running version and nothing is shown. An equal version shows
   nothing.
7. **Turning it off.** `whats_new = false` under `[updates]` in `config.toml` (the name is open
   question 3) stops the message. `:whatsnew` keeps working, since it only acts when asked. The
   seen version is still recorded, so turning the message back on does not replay old releases.
8. **Source builds.** A build that is not a package (install type `source`,
   `packages/vimma-core/src/updates/updates.ts`) shows no message, as it shows no update
   notice; `:whatsnew` works and also lists the lines under `[Unreleased]`.
9. **More releases than the build carries.** The build carries the newest 20 releases. When the
   seen version is older than the oldest of them, the page says how many earlier releases are
   not shown and links to the full changelog.

## Research

### How Firefox does it

- **The milestone check.** `needHomepageOverride`
  (`browser/components/BrowserContentHandler.sys.mjs:157-212`) compares
  `Services.appinfo.platformVersion` with the pref `browser.startup.homepage_override.mstone`
  and the build ID with `browser.startup.homepage_override.buildID`. No saved milestone means a
  new profile (`OVERRIDE_NEW_PROFILE`), a different one an update (`OVERRIDE_NEW_MSTONE`), and
  the value `ignore` turns the check off (line 163). Vimma's e2e launcher sets `ignore`
  (`tools/e2e/launcher.ts:98`).
- **The page.** After an update, the handler formats `startup.homepage_override_url` and opens
  it as a start page of the first window (lines 889-1051). The URL takes `%VERSION%` and
  `%OLD_VERSION%`, so the server can vary the page by the version the user came from
  (`browser/branding/nightly/pref/firefox-branding.js:7`,
  `https://www.firefox.com/%LOCALE%/whatsnew/%VERSION%/?oldversion=%OLD_VERSION%`). The page
  is a web page: showing it is a request that carries both versions and the locale.
- **The update record decides.** When Firefox's updater installed the update, its record is
  read (`spinForLastUpdateInstalled`, line 911) and `getPostUpdateOverridePage`
  (lines 228-263) returns no page when the update's `actions` hold `silent` or lack `showURL`,
  and otherwise the update's own `openURL` or the default. A Nimbus experiment can replace the
  URL, restricted to three Mozilla hosts (lines 973-981), or turn every such page off
  (`startup.homepage_override_nimbus_disable_wnp`).
- **Official builds leave it empty.** `browser/branding/official/pref/firefox-branding.js:7`
  sets `startup.homepage_override_url` to `""`; release Firefox shows a page only when an
  update or an experiment names one.
- **The upgrade dialog.** `browser.startup.upgradeDialog.enabled` defaults to `false`
  (`browser/app/profile/firefox.js:375`). The dialog is a modal window offered once per
  hard-coded dialog version (106) and only after a major version change
  (`browser/components/BrowserGlue.sys.mjs:1603-1640`).
- **What Vimma can reuse.** Nothing of the trigger: `platformVersion` is the Firefox version,
  which Vimma keeps apart from its own (spec [m0-app-version](m0-app-version.md)), so the
  milestone moves only on a Firefox bump, and most installs are updated by a package manager
  that leaves no update record. Vimma keeps a seen version of its own instead (decision 2).

### How Vimma updates

- Vimma tells the user about a newer release and, for most install types, installs nothing: the
  package manager does (`docs/guide.md`, "Updates"). The install types are `tarball`,
  `appimage`, `deb`, `rpm`, `aur`, `pkgbuild-release`, `pacman`, `flatpak`, `nix`, `packaged`,
  `homebrew`, `dmg` and `source` (`InstallType`, `packages/vimma-core/src/updates/updates.ts`).
  Only the AppImage and a tarball built with Firefox's updater replace themselves.
- So the only signal every install type shares is that the version that starts differs from
  the one that ran before. No package hook, update record or manifest field is common to them.
- The signed update manifest names the newest version and its urgency; it carries no notes
  (`app.releaseNotesURL` is empty, `firefox-branding.js:28`).

### Where the notes are

- `CHANGELOG.md` holds one entry per release, headed
  `## [0.1.30](compare link) · Firefox 161.0.1 (2026-12-07)`. release-please writes the `* `
  items from the commit subjects of types `feat` (`### Added`), `fix` (`### Fixed`), and
  `perf`, `upstream`, `deps` and `revert` (`### Changed`); the other types are hidden
  (`release-please-config.json`).
- Hand-written `- ` items under `## [Unreleased]` "say what users see" and are moved into the
  release's entry above release-please's list (`docs/runbook/ci-releases.md`;
  `tools/release/changelog.ts`, `move`). At 0.1.31 the file has 32 release entries and 182
  hand-written items, and is 289 kB.
- The release commit holds its own entry, so a build of a release tag can read its notes from
  the checkout. Each GitHub release shows the same text. vimma.dev has no page of release
  notes (its pages are the front page, install, keys, about and support).
- **Cadence.** 13 releases were published in the four weeks from 2026-11-11 to 2026-12-09
  (`gh release list`). The intended cadence is weekly, with security releases within one to
  three days (the repository's instructions for contributors, "Releases").

### Surfaces Vimma already has

- **The notice area** above the status bar (`ui/notice.mjs`): text that never takes focus,
  stays longer the longer it is, and is kept by `:messages`. The update message uses it.
- **The question line** at the window's foot, used for the security update question. It takes
  `y` and `n` when it opens.
- **The status bar's update segment**: a lasting reminder that a newer version is out.
- **`about:vimma`** (`about/`): a page in the parent process with script allowed
  (`AboutVimma.sys.mjs:155-156`); `:update` opens its Updates section. `j` / `k` scroll it.
- **The start page** (`start/`): the home page and new-tab page, with the version in its
  footer. **`about:vimma-setup`** (`setup/`): the first-run setup, offered once per profile.
- **The help overlay**: an overlay over the page, closed with Esc.

## Design

1. **Behind `vimma.feature.whatsNew`, default `false`.** Every sub-PR lands behind the pref, so
   that `main` stays releasable while the feature is built. Unlike other feature prefs, it is
   not removed by the pull request that finishes the feature, because what holds the feature
   back is the release cadence and not missing code; the pull request that turns it on removes
   it (open question 5 is the condition).
2. **A seen version in the profile, compared with the running version.** The trigger is
   `MOZ_APP_VERSION_DISPLAY` against the pref `vimma.whatsnew.seen`, because that is the one
   signal every install type gives (Research, "How Vimma updates"). Rejected: Firefox's
   milestone prefs, because they follow the Firefox version; the updater's record, because
   package managers leave none.
3. **The notes are part of the build.** A build step reads `CHANGELOG.md` and writes the newest
   20 releases as JSON into the browser's files, so that the notes work offline, match the
   binary exactly and cause no request. It reuses the parser in `tools/release/changelog.ts`
   so that the release notes and the bundled notes cannot disagree on what an entry holds, and
   it runs in `npm run import`, where `tools/version-files` already turns `surfer.json` into
   generated files. Rejected: fetching the notes from GitHub or vimma.dev when the page opens,
   because the request would tell a server that this address runs Vimma, which version it runs
   and which it came from, and the page would be empty offline.
4. **Twenty releases, then a link.** The build carries the newest 20 entries, because the whole
   changelog is 289 kB and grows with every release, while a user rarely skips more than a few
   releases; older ones are one link away. Rejected: the whole file, for its size; only the
   running release, because a user who skipped versions would miss the changes in between.
5. **Skipped versions are shown together.** The page groups every release newer than the seen
   version under one heading and the message counts them, so that a user who updates once a
   month reads one list rather than being told about the last release only. One message covers
   them all, because the seen version jumps to the running version when it is shown.
6. **The rule is pure.** `whats-new.ts` in vimma-core decides from the running version, the
   seen version, the install type, the setting and the bundled versions whether to announce
   and what the page groups, since version comparison and its edge cases (a downgrade, a
   missing pref, an unparsable value) are cheapest to test in Vitest. The host brings the
   prefs and the windows.
7. **Notes are rendered as text.** The page sets each line with `textContent` and builds its
   links itself from a version or an issue number, to `https://github.com/vimma-browser/vimma/`
   only, because a page with chrome privileges must never turn text from a file into markup.
   Markdown in a line (backticks, bold) is shown as plain text in the first version.
8. **No message in a private window.** The message is skipped there and waits for a normal
   window, so that a private window shows nothing that depends on the profile's history, as
   the security question already does.

## Security and privacy

- **No request.** The trigger reads two local values and the notes are in the build. Nothing is
  sent when the message shows or when the page opens. Following a link on the page is an
  ordinary navigation to GitHub, made by the user.
- **No new input from outside.** The notes come from the repository at build time, through the
  release process that already produces the binary. They are data to the page, never markup
  (decision 7), so a changelog line cannot inject script into a privileged page.
- **One pref written.** `vimma.whatsnew.seen` holds a version string. It leaves the machine
  only as any pref does (Firefox Sync does not sync it, since it is not on the sync list).
- **Agents.** The page is not opened in the agent workspace and the message waits while that
  workspace is active (open question 6), so an agent's tab list and screenshots never hold a
  tab the user did not put there. The notes are public text, so nothing secret is at stake.
- Not in the scope of `docs/security/`: no control socket command, MCP tool, content actor,
  updater code path or workflow secret is added. The build step runs in the existing build
  and reads only the checkout.

## Tests

Written first and seen to fail.

- **Vitest (`packages/vimma-core/test/updates/whats-new.test.ts`):** a new profile records the
  version and announces nothing; a newer running version announces once and names the count of
  releases; an equal version announces nothing; a downgrade resets the seen version and
  announces nothing; the setting off announces nothing and still records; install type
  `source` announces nothing; an unparsable seen version is treated as open question 7
  decides; grouping puts the releases after the seen version under one heading; a seen version
  older than the oldest bundled entry yields the count of releases not shown.
- **Vitest (`tools/whats-new/test/`):** the build step keeps hand-written items before
  release-please's, drops hidden sections, keeps 20 entries, carries the date, the Firefox
  version and the security mark, and fails on a changelog it cannot parse.
- **Mochitest (`tests/browser/browser_vimma_whats_new.js`):** with the pref off, no message,
  no `:whatsnew` and no pref written; with it on and an older seen version, the message shows
  once and not after a restart of the module; `:whatsnew` opens the page, selects it when
  open, and sets the seen version; the page renders a line holding `<script>` as text; no
  message in a private window; with the agent workspace active the message waits and
  `:whatsnew` does not open a tab there.
- **e2e (`tests/e2e/`):** a scenario starts with an older seen version, runs `:whatsnew` and
  takes the page's screenshot, in the built-in and the Omarchy theme.
- **`tools/test/feature-prefs.test.ts`** already fails if the pref's default is not `false`.

## Docs and changelog

- `docs/guide.md`: a part of "Updates" on the message, `:whatsnew` and the setting; the
  command in the command table; "Features at a glance" when the flag is turned on.
- `docs/config.md` and `defaults.toml` (generated): the `[updates]` key.
- `docs/limits.md`: Markdown in a line is shown as plain text; 20 releases.
- `CHANGELOG.md`: nothing while the flag is off; one hand-written line when it is turned on.

## Delivery

Each sub-PR is behind `vimma.feature.whatsNew` and independently mergeable. None starts before
the open questions are answered.

1. The pure rule in vimma-core and the pref, with its Vitest tests.
2. The build step and the bundled JSON, with its tests and the `jar.mn` line.
3. The page and `:whatsnew`, with the mochitest and screenshots.
4. The message, the `config.toml` key and the generated config docs.
5. Turning it on, once the condition of open question 5 holds: the pref and its reads go, and
   the guide, limits and changelog line land.

## Open questions

1. **Which surface shows it?**
   - A. A message in the notice area, shown once, and `:whatsnew` that opens a page of its own
     (`about:vimma-whatsnew`) in a tab. Takes no focus and no keys, costs nothing to ignore,
     and the notes get a full page; the message is easy to miss, and `:messages` and the
     command are the way back.
   - B. A tab with the page, opened at the first start after an update, as Firefox does. Hard
     to miss; it takes the focus at startup, adds a tab to the restored session, and with
     frequent releases becomes a tab to close.
   - C. An overlay over the page, like the help overlay, closed with Esc. Hard to miss and
     gone in one key; it covers what the user started Vimma to do and is a second place where
     keys are captured.
   - D. A status bar segment (`new: 0.3.1`) that stays until `:whatsnew` is run. Never missed;
     the status bar gains a segment that nags until it is answered.
   - E. As A, but the notes are a section of `about:vimma` instead of a page of their own.
     One page fewer; `about:vimma` is a diagnostics page and gets long.

   Recommendation: **A**, because it is the pattern the update message already uses (nothing
   modal, nothing that takes keys), and a user who does not care never has to dismiss
   anything.

2. **Which releases trigger the message?**
   - A. Every release.
   - B. Only when the releases since the seen version hold at least one hand-written line
     (the `- ` items written for users under `[Unreleased]`). A release of fixes or a Firefox
     bump alone stays silent; its notes are still on the page.
   - C. Only a minor or major version change (`0.2.x` to `0.3.0`). release-please bumps the
     patch number only (`"versioning": "always-bump-patch"`), so a minor bump is a deliberate
     act, and a rare one.
   - D. Only a release marked notable by a new marker in the changelog or the release PR.

   Recommendation: **B**, because the hand-written lines already are the project's way of
   saying "users will notice this", so no new marker is needed, and a week of fixes does not
   earn a message. A needs the weekly cadence to be bearable; C would hide most new features
   for months; D adds a step to every release.

3. **What is the setting called, and what is its default once the flag is on?**
   - A. `[updates] whats_new = true`: on by default, `false` turns the message off.
   - B. `[updates] whats_new = false`: off by default, opt-in.
   - C. Another name: `[updates] release_notes`, or `[ui] whats_new`.

   Recommendation: **A**, because the message is one line that takes no focus, and an opt-in
   would be found only by the users who read release notes anyway. `[updates]` already holds
   `check`, and the key reads as a sentence there.

4. **What does the page show for a release?**
   - A. The bundled changelog entry as it is: the hand-written lines first, then
     release-please's `Added`, `Changed` and `Fixed` lists. Nothing extra to write per
     release; the lists are commit subjects, some of them terse or internal.
   - B. Only the hand-written lines, with a link to the full entry on GitHub. Reads well; a
     release without such lines shows only its version and the link.
   - C. Highlights written for this page, apart from the changelog. Best to read; one more
     text to write, check and keep in step for every release.

   Recommendation: **A**, with the hand-written lines set apart as the highlights, because it
   needs no new writing step, works offline in full, and the commit subjects are already
   written as changelog lines. C can replace it later without changing the trigger.

5. **When is the flag turned on?**
   - A. When, for four weeks in a row, at most one release a week was published, not counting
     security releases (checked with `gh release list`).
   - B. With a named version, such as the first beta, whatever the cadence then is.
   - C. As soon as it is built, relying on question 2's answer B to keep it quiet.

   Recommendation: **A**, because the reason it is off is the number of releases, so the
   condition should measure that; four weeks shows the cadence holds and is not one quiet
   week. With 13 releases in the last four weeks, it is not met today.

6. **What happens in the agent workspace?**
   - A. Never there: the message waits while the agent workspace is active, and `:whatsnew`
     run there opens the page in the workspace the user came from and switches to it.
   - B. As A, but `:whatsnew` there is refused with a message that names the reason.
   - C. No special case: the page opens where the command was run.

   Recommendation: **A**, because a tab in the agent workspace appears in an agent's tab list
   and screenshots and an agent may close it, while the user who typed the command still
   wants the page. Whether an agent can open a chrome page such as this one by address was
   **not checked** and is tested in sub-PR 3 either way.

7. **First install, and a profile from before the feature.** A new profile is told nothing
   (behaviour 2). For an existing profile with no seen version, which is every profile at the
   moment the flag is turned on:
   - A. Treat it as an update from an unknown version: show the message once, and the page
     opens on the running release alone. Everyone learns the feature exists and how to turn it
     off.
   - B. Treat it as a new profile: record the version, show nothing until the next update.
   - C. Tell a new profile too, in the first-run setup's last step, that `:whatsnew` exists.

   Recommendation: **A**, because the first message is how an existing user learns that the
   notes are in the browser, and it names the setting. A new profile is told apart by Firefox's
   first-run signal (`OVERRIDE_NEW_PROFILE`, Research) or the setup's own
   `vimma.setup.offered` pref; which of the two is reliable in a profile that skipped the setup
   was **not checked** and is settled in sub-PR 1.
