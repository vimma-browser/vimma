# Spec: whats-new

Status: implemented (Delivery 1 to 5: the rule in `whats-new.ts`, the pref, the notes bundled
by `tools/whats-new/`, the page with `:whatsnew`, the message with `[updates] whats_new`, and
`:whatsnew` on by default; Delivery 6: the message on by default, `vimma.feature.whatsNew`
removed, and the key renamed to `[updates] release_notes` with `whats_new` read as its older
name, decisions 17 and 18) · Area:
`packages/vimma-core/src/updates/whats-new.ts` (new),
`tools/whats-new/` (new, the build step that bundles the notes), `tools/release/changelog.ts`,
`src/browser/base/content/vimma/updates/`, `host/update-ui.mts`, the `about:vimma-whatsnew` page
(new), `packages/vimma-core/src/config/`, `jar.mn`,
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
message off. `:whatsnew` and its page are on by default. The message is held back by
`vimma.feature.whatsNew`, which stays `false` until releases come at most once a week, because a
message after each of several releases a week is noise (decision 16).
(Since changed: the message does not wait for the release cadence, and the line that turns it
off is `release_notes = false` under `[updates]`; decisions 17 and 18.)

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

The message (behaviour 3) and what a start decides and records (behaviours 2, 6 to 8 and 10) hold
only while `vimma.feature.whatsNew` is `true`. While it is `false`, a start shows no message and
writes no pref; `:whatsnew` and its page (behaviours 4 and 5) are there either way, and the command
records the seen version as behaviour 1 says (decision 16). The parts of behaviours 8 and 10 about
the page hold either way. `[updates] whats_new` is accepted in `config.toml` but does nothing,
because `[updates]` refuses a key it does not know (it may be a misspelt `check`), so a file that
sets it must load whether the flag is on or off.
(Since changed: Delivery 6 removes `vimma.feature.whatsNew`, so every behaviour here holds with
the default prefs, and the key is `[updates] release_notes`, with `whats_new` still read as its
older name; decisions 17 and 18.)
"Version" means Vimma's version (`AppConstants.MOZ_APP_VERSION_DISPLAY`, `0.1.31`), never the
Firefox version.

1. **The seen version.** The profile keeps the newest Vimma version whose notes it was told
   about, in the pref `vimma.whatsnew.seen`. It is written when the message of behaviour 3 is
   shown, when `:whatsnew` opens the notes, and by behaviours 2 and 6.
2. **A new profile sees nothing.** The first start of a new profile sets the seen version to
   the running version and shows no message, since the first-run setup is what a new profile
   reads. A profile that predates the feature is told once (behaviour 10).
3. **One message after an update.** When the running version is newer than the seen version
   and the releases after the seen version, up to the running one, hold at least one
   hand-written line (Research, "Where the notes are"), the focused browser window shows one
   message in the notice area above the status bar, for
   example `Vimma 0.3.1 · :whatsnew shows what changed`, and after skipped versions
   `Vimma 0.3.1 · :whatsnew shows what changed in 4 releases`. It is shown once per version,
   across restarts; it never takes focus or keys; `:messages` keeps it. It waits as the update
   message does ([update-notices](update-notices.md), Behaviour 2): with no browser window
   focused, or over a page in DOM full screen; and while the update message shows, because the
   notice area holds one message at a time (the update message waits for it in turn). It also
   waits for the startup restore of the session and for the window's workspaces, because a
   window restored into the agent workspace would otherwise show it for a moment before the
   restore makes that workspace the one shown. It is not shown in a private window, and it
   waits while the agent workspace is the active workspace. An update whose releases hold no
   hand-written line shows no message and leaves the seen version as it is, so the next
   message counts those releases too and the page groups them with the later ones.
4. **`:whatsnew`.** The command opens the page `about:vimma-whatsnew` in a tab of the current
   workspace, or selects that tab when it is already open. Run in the agent workspace, it
   opens the page in the workspace that was active before the agent workspace and switches to
   it; the page **must not** open in the agent workspace. The page lists the releases newest first. With an unseen
   update it starts with the releases since the seen version under one heading
   (`Since 0.2.7`), and the earlier ones follow. Each release shows its version, its date, the
   Firefox version it is built on, and its changes: the hand-written lines first, then the
   `Added`, `Changed` and `Fixed` lists (decision 12). A release that fixes security issues
   says so on its heading.
5. **The page is an ordinary page.** `j` / `k` and the other scroll keys move it, link hints
   follow its links, and the key that closes a tab closes it. It follows the Vimma theme. It
   names the `config.toml` line that turns the message off. Its only links go to the
   project's pages on GitHub (the release, an issue), and nothing is requested until one is
   followed.
6. **Downgrades and equal versions.** When the running version is older than the seen version,
   the seen version becomes the running version and nothing is shown. An equal version shows
   nothing.
7. **Turning it off.** `whats_new = false` under `[updates]` in `config.toml` stops the
   message; the default is `true`. `:whatsnew` keeps working, since it only acts when asked.
   The seen version is still recorded, so turning the message back on does not replay old
   releases. (Since changed: the key is `release_notes`, so `release_notes = false` under
   `[updates]` stops the message and the default is `true`. `:whatsnew` and its page work
   whatever the key says, and no pref hides them; decisions 16 and 17.)
8. **Source builds.** A build that is not a package (install type `source`,
   `packages/vimma-core/src/updates/updates.ts`) shows no message, as it shows no update
   notice, and records the seen version as behaviour 7 does, because a message that was not
   shown on purpose should not be replayed by a later packaged build of the same profile;
   `:whatsnew` works and also lists the lines under `[Unreleased]`.
9. **More releases than the build carries.** The build carries the newest 20 releases. When the
   seen version is older than the oldest of them, the page says how many earlier releases are
   not shown and links to the full changelog. The number is the gap in patch numbers, because
   release-please bumps only the patch; across a minor or major version the page says only
   that earlier releases are not shown. The message's count includes them, and when their
   number is unknown the message names no count rather than one that is too low.
10. **A profile from before the feature.** A profile that is not new and has no seen version,
    or one that cannot be parsed, is treated as updated from an unknown version: the message
    is shown once, whatever lines the running release holds, without a count of releases, and
    the page opens on the running release alone, with the earlier ones after it. The seen
    version then becomes the running version.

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

- **The notice area** above the status bar (`ui/notice.mts`): text that never takes focus,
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
   it (decision 13 is the condition). Since Delivery 5 the pref holds back only the message
   (decision 16). (Since changed: the pref is removed without waiting for that condition;
   decision 18.)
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
   generated files. (Since changed: the parser moved from `tools/release/changelog.ts` to
   `tools/whats-new/changelog-entries.ts`, which both import, because the browser jobs skip a
   change under `tools/release/`, and a step of `npm run import` must not depend on one.)
   Rejected: fetching the notes from GitHub or vimma.dev when the page opens, because the
   request would tell a server that this address runs Vimma, which version it runs and which it
   came from, and the page would be empty offline.
4. **Twenty releases, then a link.** The build carries the newest 20 entries, because the whole
   changelog is 289 kB and grows with every release, while a user rarely skips more than a few
   releases; older ones are one link away. Rejected: the whole file, for its size; only the
   running release, because a user who skipped versions would miss the changes in between.
5. **Skipped versions are shown together.** The page groups every release newer than the seen
   version under one heading and the message counts them, so that a user who updates once a
   month reads one list rather than being told about the last release only. One message covers
   them all, because the seen version jumps to the running version when it is shown. The page
   groups by the seen version as the session first read it, not as the pref holds it now,
   because the message writes the running version as it is shown, and the page it points to
   would otherwise have lost its first heading.
6. **The rule is pure.** `whats-new.ts` in vimma-core decides from the running version, the
   seen version, the install type, the setting and the bundled versions whether to announce
   and what the page groups, since version comparison and its edge cases (a downgrade, a
   missing pref, an unparsable value) are cheapest to test in Vitest. The host brings the
   prefs and the windows.
7. **Notes are rendered as text.** The page sets each line with `textContent` and builds its
   links itself from a version or an issue number, to `https://github.com/vimma-browser/vimma/`
   only, because a page with chrome privileges must never turn text from a file into markup.
   Bold and backticks in a line are drawn as bold and code elements whose text is set the same
   way, and `#N` as a link to issue N, because the scopes are written in bold and literal
   asterisks on every line read as noise; a Markdown link shows as its text (Delivery 2).
8. **No message in a private window.** The message is skipped there and waits for a normal
   window, so that a private window shows nothing that depends on the profile's history, as
   the security question already does. For the same reason `:whatsnew` in a private window
   lists the releases without the group since the seen version, and records nothing.
9. **A message, and a page of its own.** The update is announced by one message in the notice
   area, and `:whatsnew` opens the notes as the page `about:vimma-whatsnew` in a tab, because
   that is the pattern the update message already uses (nothing modal, nothing that takes
   keys), a user who does not care never has to dismiss anything, and the notes get a full
   page. The message is easy to miss, so `:messages` and the command are the way back.
   Rejected: a tab opened at the first start after an update, as Firefox does, because it
   takes the focus at startup and adds a tab to the restored session; an overlay over the
   page, because it covers what the user started Vimma to do and is a second place where keys
   are captured; a status bar segment that stays until `:whatsnew` is run, because it nags
   until it is answered; the notes as a section of `about:vimma`, because that is a
   diagnostics page and would get long.
10. **Only hand-written lines earn a message.** The message is shown only when the releases
    since the seen version hold at least one hand-written line (the `- ` items written for
    users under `[Unreleased]`), because those lines already are the project's way of saying
    that users will notice a change, so no new marker is needed, and a week of fixes or a
    Firefox bump alone does not earn a message. The notes of a silent release are still on
    the page, and the seen version does not move past it, so that the next message and the
    page's first heading cover it. Rejected: every release, because it is bearable only at a
    weekly cadence; only a minor or major version change, because release-please bumps the
    patch number only (`"versioning": "always-bump-patch"`), which would hide most new
    features for months; a marker for notable releases, because it adds a step to every
    release.
11. **`[updates] whats_new`, default `true`.** The message is on by default, because it is one
    line that takes no focus, and an opt-in would be found only by the users who read release
    notes anyway. The key is under `[updates]` because that table already holds `check`, and
    the key reads as a sentence there. Rejected: off by default, for the reason above;
    `[updates] release_notes` and `[ui] whats_new`, because the first names the page rather
    than the message it switches, and the second is apart from the other update settings.
    (Since changed: the key is `[updates] release_notes`, still on by default and still under
    `[updates]`; decision 17 reverses the choice of name and says what happens to a file that
    sets `whats_new`.)
12. **The page shows the bundled changelog entry.** Each release shows its hand-written lines
    first, set apart as the highlights, then release-please's `Added`, `Changed` and `Fixed`
    lists, because that needs no new writing step, works offline in full, and the commit
    subjects are already written as changelog lines. Rejected: only the hand-written lines
    with a link to the full entry, because a release without such lines would show only its
    version and the link; highlights written for this page, because they are one more text
    to write, check and keep in step for every release. Such highlights can replace the lists
    later without changing the trigger.
13. **The message is turned on after four quiet weeks.** `vimma.feature.whatsNew` is turned on
    when, for four weeks in a row, at most one release a week was published, not counting
    security releases (checked with `gh release list`), because the reason it is off is the
    number of releases, so the condition measures that, and four weeks show that the cadence
    holds and is not one quiet week. With 13 releases in the four weeks to 2026-12-09
    (Research, "Where the notes are"), the condition is not met at release 0.1.31. Rejected:
    a named version such as the first beta, because the cadence then is unknown; as soon as it
    is built, because decision 10 alone does not keep several releases a week quiet when each
    holds a hand-written line. (Since changed: the message is turned on without this
    condition; decision 18.)
14. **Never in the agent workspace.** The message waits while the agent workspace is active,
    and `:whatsnew` run there opens the page in the workspace the user came from and switches
    to it, because a tab in the agent workspace appears in an agent's tab list and
    screenshots and an agent may close it, while the user who typed the command still wants
    the page. Rejected: refusing the command there with a message, because the user would
    have to switch workspaces and type it again; no special case, for the reason above.
    An agent cannot open the page by address either: `agent-open` loads only http and https,
    and the page's module has no `URI_SAFE_FOR_UNTRUSTED_CONTENT` or `MAKE_LINKABLE` flag, so
    no web page can link to it (`tests/browser/browser_vimma_whats_new.js`).
15. **An existing profile is told once; a new one is not.** A profile that is not new and has
    no seen version, which is every profile at the moment the flag is turned on, is treated
    as updated from an unknown version (behaviour 10), because the first message is how an
    existing user learns that the notes are in the browser, and it names the setting. A new
    profile is told nothing (behaviour 2). It is told apart by Firefox's first-run signal,
    `nsIBrowserHandler.firstRunProfile`, which `BrowserContentHandler` sets for the session
    when the profile had no saved milestone (`OVERRIDE_NEW_PROFILE`, Research;
    `browser/components/BrowserContentHandler.sys.mjs`), because it is set as the first window
    opens, before any startup step of Vimma's, whatever the setup does. Rejected: the setup's `vimma.setup.offered` pref, because
    the setup never sets it when `vimma.config.path` names another config file or a test
    harness runs the browser, and sets it during the first start itself, so its value would
    depend on which startup step reads it first. Also rejected: treating an existing profile
    as new, because its user would not hear of the feature before the next release with a
    hand-written line; telling a new profile in the first-run setup's last step, because the
    setup already is what a new profile reads and the message comes with its first update.
    A profile with no saved milestone counts as new too, because Firefox checks the milestone,
    and sets the first-run signal, only when the first window opens without an address
    (`getFirstWindowArgs`): a first start with one, such as a link opened from another
    application, leaves the signal off and the milestone unsaved, and an existing profile that
    was always started that way is told nothing rather than a new one being told.

16. **`:whatsnew` is on before the message.** `:whatsnew`, its completion, its help row and
    `about:vimma-whatsnew` are there with the default prefs, and `vimma.feature.whatsNew` holds
    back only the message after an update, because the release cadence that keeps the message
    off (decision 13) does not apply to a page the user opens on purpose, and 0.1.32's release
    notes listed the command while it was hidden. The pref keeps its name and its meaning for
    the message, because a user who set it to `true` to try the feature keeps everything it
    gave them, every `vimma.feature.*` pref still defaults to `false`
    (`tools/test/feature-prefs.test.ts`), and the pull request that turns the message on still
    removes one pref (decision 1). While the pref is off, a start decides nothing and writes no
    seen version; only `:whatsnew` records one (behaviour 1), so that when the message is turned
    on, a profile that never opened the page is told once as behaviour 10 says (decision 15),
    and one that did is told about the releases since it last looked and no earlier ones.
    Rejected: a new `vimma.feature.whatsNewNotice` for the message with
    `vimma.feature.whatsNew` defaulting to `true`, because a user who had set the old pref to
    `true` would lose the message, and a feature pref would default to `true`; recording the
    running version at each start while the message is off, because no existing profile would
    then hear of the notes when the message is turned on, and the page's first group would
    leave out releases the user never read. (Since changed: the message no longer waits for
    decision 13, and Delivery 6 removes the pref; decision 18. What this decision says about
    `:whatsnew` stands.)
17. **`[updates] release_notes` replaces `whats_new`.** The key that switches the message is
    `release_notes` under `[updates]`, default `true`: `release_notes = false` stops the
    message after an update, and `true` or no line shows it. This reverses the name chosen in
    decision 11, because `release_notes` says what the user gets, and it is the name a user
    looks for when searching the config reference for this setting. Decision 11's objection,
    that the name describes the page rather than the message, is met where the key is
    documented: its line in `defaults.toml` and `docs/config.md`, the guide and the page's
    footer each say that it switches the message only. `:whatsnew` and
    `about:vimma-whatsnew` **must** work whatever `release_notes` says and with no pref set
    (behaviour 4, decision 16), because the command only acts when asked, and a user who
    turns the message off still needs a way to read the notes.

    A boolean `whats_new` under `[updates]` stays valid as the older name of the key: the file
    loads, the value has the same effect, and loading it gives a warning that names
    `release_notes`, in the list where a skipped unknown key is reported. When a file sets
    both, `release_notes` decides. `whats_new` leaves `docs/config.md` and `defaults.toml`,
    and a boolean of either name alone says nothing about `[updates] check`
    (`rawUpdatesCheck`, `packages/vimma-core/src/config/config.ts`). The older name is kept
    because releases 0.1.32 and 0.1.33 accept it and list it in `docs/config.md` and
    `defaults.toml`, and 0.1.33's page names `whats_new = false` as the line to write, so
    files that set it exist; and because `[updates]` fails closed on a key it does not know
    (`validate` in `config.ts`; [m6a-updater](m6a-updater.md), decision 31): the whole file
    is refused, the defaults stand in for it, and update checks are held. Rejected: treating
    `whats_new` as an unknown key, because a user who followed the page's own advice would
    lose every setting in the file and their update checks at the next update; skipping it
    with a warning as other tables skip an unknown key, because `[updates]` would then need
    an exception to the fail-closed rule that protects an opt-out of update checks, and the
    user's `false` would be dropped; accepting it without effect, because a user who wrote
    `whats_new = false` would be shown the message they turned off.

18. **The message is on without waiting for the cadence.** Delivery 6 lands now, not after
    the four quiet weeks of decision 13, and removes `vimma.feature.whatsNew`, its default,
    every read of it and the test setup that sets it, as the rule for feature prefs asks of
    the pull request that finishes a feature (`CONTRIBUTING.md`, "Unfinished features");
    the pref is not kept with a default of `true`, because `tools/test/feature-prefs.test.ts`
    fails on one. Decision 13 is reversed because what it guarded against is small and
    already bounded: the message is one line that takes no focus, it is shown once per
    version however many releases were skipped (decision 5), a release without a
    hand-written line shows none (decision 10), and `release_notes = false` stops it for
    good (decision 17). Vimma's users set the browser up in a text file and are the readers
    release notes are written for, and `:whatsnew` already works, so holding the message
    back only hides a finished feature. In the first release without the pref, a profile
    that never opened the page is told once, as behaviour 10 says, and one that did is told
    about the releases since it last looked (decisions 15 and 16). The rename of decision 17
    lands in the same pull request, so that no release shows the message while naming a
    line to turn it off that the next release renames. Rejected: keeping the condition of
    decision 13, because it ties a finished feature to the release cadence while the user
    already has the means to turn the message off.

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
  workspace is active (decision 14), so an agent's tab list and screenshots never hold a
  tab the user did not put there. The notes are public text, so nothing secret is at stake.
- The notes are untrusted text to the page (decision 7), recorded with the other chrome text in
  `docs/security/06-chrome-ui-rendering.md`, C1.
- Not otherwise in the scope of `docs/security/`: no control socket command, MCP tool, content actor,
  updater code path or workflow secret is added. The build step runs in the existing build
  and reads only the checkout.

## Tests

Written first and seen to fail.

- **Vitest (`packages/vimma-core/test/updates/whats-new.test.ts`):** a new profile records the
  version and announces nothing; a newer running version announces once and names the count of
  releases; an equal version announces nothing; a downgrade resets the seen version and
  announces nothing; the setting off announces nothing and still records; install type
  `source` announces nothing; releases without a hand-written line announce nothing and keep
  the seen version; a profile that is not new and has no seen version announces once without
  a count, and the page opens on the running release alone; an unparsable seen version is
  treated as a missing one; the setting defaults to on; grouping puts the releases after the seen version under one heading; a seen version
  older than the oldest bundled entry yields the count of releases not shown.
- **Vitest (`tools/whats-new/test/`):** the build step keeps hand-written items before
  release-please's, drops hidden sections, keeps 20 entries, carries the date, the Firefox
  version and the security mark, and fails on a changelog it cannot parse.
- **Mochitest (`tests/browser/browser_vimma_whats_new.js`, and
  `browser_vimma_whats_new_message.js` for the message and `[updates] whats_new`):** with the
  default prefs, `:whatsn` completes to `whatsnew`, the help overlay and `about:vimma` list the
  action, the command opens the page, and a start shows no message and writes no pref; with the
  pref off, `:whatsnew` records the seen version and turning the message on replays nothing it
  showed; with it on and an older seen version, the message shows
  once and not after a restart of the module; `:whatsnew` opens the page, selects it when
  open, and sets the seen version; the page renders a line holding `<script>` as text; no
  message in a private window; with the agent workspace active the message waits, and
  `:whatsnew` opens the page in the workspace that was active before it, switches to that
  workspace and opens no tab in the agent workspace.
- **Screenshots:** the page with an older seen version, in the built-in and the Omarchy theme,
  taken by hand for each change to the page rather than as an e2e baseline, because the page
  shows the notes the build carries, which change with every release, so a baseline would
  fail at each one; the mochitest checks the page with notes of its own.
- **`tools/test/feature-prefs.test.ts`** already fails if the pref's default is not `false`.
- (Since changed, decisions 17 and 18, the tests Delivery 6 adds or turns round.)
  **Vitest (`packages/vimma-core/test/config-edges.test.ts`, `config-reference.test.ts`,
  `updates.test.ts`, `updates/whats-new.test.ts`):** `[updates] release_notes` defaults to
  `true` and `false` turns the message off; a value that is not a boolean is an error; a
  boolean `whats_new` loads with a warning that names `release_notes` and has the same
  effect; with both set, `release_notes` decides; a boolean `release_notes` or `whats_new`
  alone leaves `[updates] check` reading as missing, and any other key there without `check`
  still reads as unreadable; no feature pref is exported. **Mochitest (the two files above):**
  with the default prefs and an older seen version, the message shows once;
  `release_notes = false` stops it and `:whatsnew` still opens the page; `whats_new = false`
  stops it too and the config loads with the warning; no task sets `vimma.feature.whatsNew`.

## Docs and changelog

- `docs/guide.md`: a part of "Updates" on `:whatsnew`, the command in the command table and a
  line in "Features at a glance" when the command is turned on (Delivery 5); the message and
  the setting when the message is turned on (Delivery 6). (Since changed: the setting is
  `release_notes`, the guide says that `:whatsnew` works whatever it is set to, and the
  sentence that the message comes later goes; decisions 17 and 18.)
- `docs/config.md` and `defaults.toml` (generated): the `[updates]` key. (Since changed: they
  list `release_notes` and no longer `whats_new`; decision 17.)
- `docs/security/16-update-check.md`, UP4, and the note under
  [m6a-updater](m6a-updater.md), decision 31: the keys of `[updates]` that say nothing about
  `check` are a boolean `release_notes` and a boolean `whats_new` (decision 17).
- `docs/limits.md`: a Markdown link in a line shows as its text; 20 releases.
- `CHANGELOG.md`: nothing while the feature is built; one hand-written line when the command is
  turned on, and one when the message is.

## Delivery

Sub-PRs 1 to 4 land behind `vimma.feature.whatsNew`; each sub-PR is independently mergeable.

1. The pure rule in vimma-core and the pref, with its Vitest tests.
2. The build step and the bundled JSON, with its tests and the `jar.mn` line.
3. The page and `:whatsnew`, with the mochitest and screenshots.
4. The message, the `config.toml` key and the generated config docs. (Since changed: built
   with the key `whats_new`; Delivery 6 renames it, decision 17.)
5. `:whatsnew` and its page on by default, the pref left to hold back the message
   (decision 16), with the guide, limits and changelog line.
6. The message on, once the condition of decision 13 holds: the pref and its reads go, and
   the guide's part on the message and the setting, and a changelog line, land. (Since
   changed: it does not wait for decision 13, and the same pull request renames the key to
   `[updates] release_notes` with `whats_new` kept as its older name, and updates the page's
   footer, the generated config docs and the security page; decisions 17 and 18.)

## Open questions

None. The questions this spec raised are answered in Design, decisions 9 to 16; decisions 17
and 18 change two of the answers.
