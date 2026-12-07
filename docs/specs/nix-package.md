# Spec: nix-package

Status: draft · Area: `tools/package/nix.ts` (new), `tools/package/nix-smoke.sh` (new),
`tools/package/package.ts`, `tools/package/test/`, `.github/workflows/release.yml`,
`.github/workflows/pkgbuild.yml`, `.github/workflows/nix.yml` (new),
`packages/vimma-core/src/updates/updates.mjs`, `src/browser/base/content/vimma/about/about.mjs`,
the `vimma-browser/nix` repository (new; its name is open question 1); `docs/guide.md`,
`docs/limits.md`, `docs/runbook/`, `docs/security/`, `README.md`, `ARCHITECTURE.md` · Upstream
patches: none · ADR: none

Issue: [#2160](https://github.com/vimma-browser/vimma/issues/2160)

Nix facts were checked with Nix 2.35.6 on NixOS 26.11, whose system channel is nixpkgs
26.11.937.dd3cfcafd316; nixpkgs paths (`N/`) are relative to that nixpkgs' source tree. Vimma
facts were checked against release 0.1.28 (Firefox 161.0.1, build ID 20261206102915) and this
repository's `main`. No Firefox source tree was read for this spec: a claim about Firefox cites
the Vimma spec that read the engine, or the shipped binary. Anything not confirmed is marked
**not checked**.

## Summary

NixOS users install Vimma from a Nix flake, `github:vimma-browser/nix`, or from the same
repository's `default.nix` in a configuration without flakes, and update it with the rest of
their system. The package repackages the signed release tarball for the Nix store, as nixpkgs
repackages Firefox's own tarball, and keeps what the other Linux packages give: the desktop entry
with `vimma-open`, `vimma-ctl`, one profile across updates, and Vimma's update notice. A workflow
pushes each release's package to that repository when the release is published, so Nix users get
a security release without a step by hand.

## Problem

- The release files do not run on NixOS. Run unchanged on NixOS 26.11, the tarball's `vimma`
  stops with "Could not start dynamically linked executable: …/vimma" and "NixOS cannot run
  dynamically linked executables intended for generic linux environments out of the box"
  (<https://nix.dev/permalink/stub-ld>), exit 127. Only its `vimma-ctl` runs, since it is
  static. The AppImage under `appimage-run` or `programs.appimage.binfmt` was **not checked**.
  The `.deb`, the `.rpm` and the `PKGBUILD` are for other package managers.
- No package source serves NixOS. Vimma's repositories are apt, dnf, zypper and pacman
  ([package-repositories](package-repositories.md)), Vimma is not offered as a Flatpak
  (docs/guide.md, "Flatpak"; #465), and nixpkgs 26.11 has no `vimma` attribute.
- A NixOS user who packages the tarball themselves meets steps that are easy to miss (Research):
  Firefox's relocations need a patchelf flag; nixpkgs' ELF patching breaks `vimma-ctl`; without
  `MOZ_LEGACY_PROFILES` every update starts on an empty profile; without a wrapper of its own,
  `vimma-open` starts Vimma without the libraries it loads; and nixpkgs' Firefox wrapper skips
  `vimma-open`, on which app routes and the default-browser check depend.

## Behaviour

1. **Install.** Three routes install the same package:
   - a flake input of a NixOS or Home Manager configuration,
     `inputs.vimma.url = "github:vimma-browser/nix";`, with
     `inputs.vimma.packages.x86_64-linux.default` in `environment.systemPackages` or
     `home.packages` (or `pkgs.vimma` through `overlays.default`), installed by the next rebuild;
   - `nix profile add github:vimma-browser/nix#vimma`, into the user's profile;
   - the repository's `default.nix` in a configuration without flakes, imported with
     `fetchTarball` from `https://github.com/vimma-browser/nix/archive/main.tar.gz`, or from a
     revision's archive with its hash to pin it, and called with the configuration's `pkgs`.

   Each puts `vimma`, `vimma-ctl` and `vimma-open` on `PATH` and installs the desktop entry
   `vimma-vimma.desktop` and the hicolor icons. Only x86_64-linux is offered, and Nix refuses
   the package on any other system.

2. **The version line.** `vimma --version` prints `Vimma X.Y.Z · Firefox F`, the line every
   other package of the release prints (0.1.28: `Vimma 0.1.28 · Firefox 161.0.1`).
3. **An update keeps the profile.** A new release is a new store path. Vimma started from it
   opens the profile the previous one used: no new profile directory, and `profiles.ini`
   unchanged.
4. **`vimma-ctl` finds Vimma.** `vimma-ctl state`, with no `--profile`, reaches the running
   Vimma once its control socket is on, as with the other packages.
5. **Links reach the running Vimma.** `vimma-open <url>`, the desktop entry's command, hands the
   link to the running Vimma, and starts Vimma through its wrapper when none runs, so routes by
   app apply ([app-routes](app-routes.md)).
6. **Make Default.** Settings' Make Default, and the first-run setup's Default browser step,
   make `vimma-vimma.desktop` the default browser, as for the `.deb` (#855). **Not checked
   yet:** the implementing pull request checks it on NixOS.
7. **Updates.** Firefox's updater is off, with no "Your browser is being managed by your
   organization" banner. Vimma's update check is on: the status bar announces a new release,
   `about:vimma` names the install type, and `:update` shows the steps for Nix (open
   question 4).
8. **A rollback meets the downgrade protection.** Started from a generation older than the one
   that last used the profile, Vimma stops at Firefox's prompt that the profile was used by a
   newer version instead of opening it. The guide says how to go back on purpose. The rollback
   itself was **not checked**.
9. **Publishing.** A published release's package reaches the Nix repository within minutes, with
   no step beyond publishing the release; a failed push opens or comments on the
   `release-failure` issue.

## Research

### The release files on NixOS

- The tarball `vimma-0.1.28-linux-x86_64.tar.xz` (SHA-256
  `9e9c826be2078a20b29f0d62993dbdb92019d001357e57054136c99bf89f89dd`, its line in the
  release's `SHA256SUMS`) holds `vimma`, `vimma-bin`, `vimma-ctl` with `vimma-ctl-licenses/`,
  Firefox's updater (`updater`, `updater.ini`, `update-settings.ini`) and the icons
  `browser/chrome/icons/default/default{16,32,48,64,128}.png`. It has no `vimma-open`, desktop
  file or `is-packaged-app`: each package adds those ([m6-packaging](m6-packaging.md)).
- Its `vimma-ctl` prints `vimma-ctl 0.1.28 (protocol 2)` on NixOS. It is a static-pie musl
  binary: ELF type `DYN`, no `.interp` section (`patchelf --print-interpreter` finds none), and
  a `DYNAMIC` segment.
- nixpkgs 26.11.937 has no `vimma` attribute (`builtins.hasAttr "vimma" (import <nixpkgs> { })`
  is `false`).

### nixpkgs' packages of Firefox binaries

- `N/pkgs/applications/networking/browsers/firefox-bin/default.nix` and
  `N/pkgs/by-name/fl/floorp-bin-unwrapped/package.nix` repackage Mozilla's and Floorp's release
  tarballs, for x86_64-linux, aarch64-linux and aarch64-darwin. Both use `autoPatchelfHook` with
  `patchelfUnstable` and `patchelfFlags = [ "--no-clobber-old-sections" ]`, since Firefox's
  binaries use "relrhack" to process their relocations from a fixed offset (the comment at
  firefox-bin's line 103); `wrapGAppsHook3`; curl, pciutils and libva as `runtimeDependencies`;
  pipewire in `appendRunpaths`; and a `distribution/policies.json` with
  `DisableAppUpdate = true`. floorp-bin removes `updater`, `updater.ini` and
  `update-settings.ini` (line 97).
- `wrapFirefox`, `N/pkgs/applications/networking/browsers/firefox/wrapper.nix`, which wraps both
  (`N/pkgs/top-level/all-packages.nix`, `firefox-bin` and `floorp-bin`):
  - puts the libraries Firefox loads with `dlopen` on `LD_LIBRARY_PATH` (lines 106-139: udev,
    libva, libgbm, libnotify, libdbusmenu-gtk3, libxscrnsaver, cups, pciutils, vulkan-loader,
    speechd-minimal, pipewire, ffmpeg, libkrb5, libglvnd, libpulseaudio, alsa-lib),
    libcanberra-gtk3 on `GTK_PATH`, xdg-utils on `PATH`, and `MOZ_ENABLE_WAYLAND=1` as a default
    (lines 347-368);
  - always sets `MOZ_LEGACY_PROFILES=1` (lines 333-335), and `MOZ_ALLOW_DOWNGRADE=1` only with
    `allowDowngrade`, which defaults to false because "Using a profile last written to by a newer
    version of firefox is possible in many cases but can lead to partial data loss without
    warning" (lines 79-82 and 337-341);
  - pins FFmpeg by the browser's version, because "Firefox dlopens libavcodec by hardcoded
    soname, so each ffmpeg major needs explicit browser support" (lines 87-92): `ffmpeg_9`
    (libavcodec 63, Firefox 154 and ESR 153.1) from version 153.1, else `ffmpeg_8`. The test is
    `lib.versionAtLeast browser.version "153.1"`, the wrapped package's own version, which for a
    Vimma package would be Vimma's (0.1.28), not Firefox's;
  - touches `is-packaged-app` ("Disable update checks", lines 432-433), always writes
    `distribution/policies.json` and an autoconfig `mozilla.cfg` (lines 566-600), and gives its
    desktop item `exec = "${launcherName} --name ${wmClass} %U"` (line 234), which starts the
    browser itself.
- In this nixpkgs, `ffmpeg` is 9.0.2, the same as `ffmpeg_9`; `ffmpeg_8` is 8.1.3.
- auto-patchelf takes an ELF file for a static executable only when its type is `ET_EXEC` and it
  has no `.interp` (`N/pkgs/by-name/au/auto-patchelf/source/auto-patchelf.py:34-37`), so it
  patches a static-pie binary (`ET_DYN`) as a library. `autoPatchelfHook` runs from
  `postFixupHooks` (`N/pkgs/by-name/au/autoPatchelfHook/auto-patchelf.sh:86-104`), which stdenv's
  `runHook` runs after a package's own `postFixup` (`N/pkgs/stdenv/generic/setup.sh`, `runHook`).

### Nix 2.35.6

- `nix profile add <flake>#<attribute>` adds a package to the user's profile, and
  `nix profile upgrade <name>` upgrades an element by evaluating its unlocked flake reference
  again (`nix profile upgrade --help`). With a local `path:` flake in a directory named `nix`,
  the default package's profile element is named `nix`, `…#vimma` gives `vimma`, and a
  directory named `vimma-nix` gives `vimma-nix`. The name a `github:` reference gives was **not
  checked**, since the repository does not exist yet.
- A file added with `nix-store --add-fixed sha256` under the release asset's name gets the store
  path of `fetchurl`'s output for that file name and hash: for the 0.1.28 tarball, both are
  `/nix/store/6j3jlwa6lrha3kjhc3vpcvf1axw9xlks-vimma-0.1.28-linux-x86_64.tar.xz`. So a test can
  supply a tarball that is not on GitHub yet without changing the expression.
- `fetchTarball` without a hash fetches its URL again once Nix's tarball cache is older than
  `tarball-ttl`, 3600 seconds by default (`nix config show tarball-ttl`).
- In a Nix indented string (`''…''`), `'''` is a literal `''` and `''$` a literal `$`. Written
  with `''` as `'''` and `${` as `''${`, `tools/package/vimma-open.sh` (12,262 bytes, with `''`
  on 2 lines and `${` on 30) comes back byte for byte from `nix-instantiate --eval --raw`, at
  column 0 and indented. Those two rules cannot write a `'` right before `${`: it becomes
  `'''${`, which Nix reads as `''` followed by an interpolation (`echo "'${name}'"` fails with
  `undefined variable 'name'`).

### The prototype

A package of the 0.1.28 tarball, built with `nix-build` from nixpkgs 26.11.937 (output 333 MB),
and a smoke test under Xvfb with a throwaway home and its own D-Bus session bus:

- auto-patchelf reported "0 dependencies could not be satisfied"; `vimma --version` printed
  `Vimma 0.1.28 · Firefox 161.0.1`; `desktop-file-validate` passed on its
  `vimma-vimma.desktop`.
- Without a restore step, `vimma-ctl` got a `RUNPATH` (pipewire's, from `appendRunpaths`) and
  died with `Segmentation fault (core dumped)`, exit 139, for the reason above. With the
  tarball's copy put back after auto-patchelf, it printed `vimma-ctl 0.1.28 (protocol 2)`, and
  its SHA-256 equals the tarball's copy.
- Two builds with identical files at different store paths, A and B, stood for an install and
  its update. A, on an empty home, wrote a `profiles.ini` with one `[Profile0]` (`Default=1`), no
  `[Install…]` section and no `installs.ini`, since its wrapper sets `MOZ_LEGACY_PROFILES=1`. B,
  on the same home, made no new profile directory and left `profiles.ini` unchanged, and its
  `vimma-ctl state` without `--profile` connected (`mode: insert`, `workspace: main`, `tabs: 1`)
  once a `user.js` turned the control socket on. vimma-ctl reads the first `[Install…]`
  section's `Default`, else the `[Profile…]` with `Default=1`
  (`tools/vimma-ctl/src/discovery.rs:197-198`).
- B's `vimma-open file://…/page.html` exited 0, and `vimma-ctl state` then listed the page in
  the running Vimma. That `vimma-open` is wrapped with `VIMMA_BIN=$out/bin/vimma`, since
  otherwise it starts the bare binary next to it, without the wrapper's environment
  (`tools/package/vimma-open.sh`, "VIMMA_BIN (the browser)").
- about:vimma showed updates "on, every 12 hours" and the install type "a package this version
  does not know", because `vimma-package=nix` is not a type `installTypeFrom` knows; the
  `ctrl+b ?` overlay drew.
- The installed `vimma-open` differed from the tag's `tools/package/vimma-open.sh` only in its
  first line, which nixpkgs' `patchShebangs` rewrites from `#!/bin/sh` to the store's `sh`.
- The 0.1.28 `libxul.so` names `libavcodec.so.53` to `libavcodec.so.63`, and the variables
  `MOZ_LEGACY_PROFILES` and `MOZ_ALLOW_DOWNGRADE` (a search of the binary).
- **Not checked:** Make Default on NixOS (Firefox's GNOME shell service matching the entry's
  absolute `vimma-open`), a Wayland session (the test ran on X11 under Xvfb), H.264 or Widevine
  playback with `ffmpeg_9`, a rollback to an older generation, and the element name of a
  `github:` flake reference.

### Vimma facts the design depends on

- `tools/package/package.ts`: `desktopEntry()` writes the entry every package installs, and for
  an installed package its `Exec` is the absolute path of `vimma-open`, so that Make Default
  sets this entry rather than a `userapp-` one of its own (#855). The desktop file ID is
  application.ini's `RemotingName`, `vimma-vimma`; `MIME_TYPES` and `DESKTOP_ACTIONS` hold the
  entry's types and actions, and `packageMarker()` the `is-packaged-app` line. The AppImage's
  `appRun()` sets `MOZ_LEGACY_PROFILES=1`, because its mount path changes on every start
  ([m6-packaging](m6-packaging.md), "AppImage specifics").
- `src/browser/base/content/vimma/services/AppLauncher.sys.mjs`, `start()`: when `vimma-open`
  is in the directory of the running binary (`XREExeF`), Vimma gives Firefox's shell service that
  absolute path as `MOZ_APP_LAUNCHER`, replacing any value it inherited.
- `is-packaged-app` turns Firefox's updater off without a policy, so no "managed by your
  organization" banner shows ([m6a-updater](m6a-updater.md), "How Firefox finds, checks and
  applies an update"; [m6-packaging](m6-packaging.md), "Arch Linux without the AUR", decision
  4). The `DisableAppUpdate` policy was rejected for Vimma, because it locks the setting and
  shows that banner ([m0-updater](m0-updater.md)).
- `packages/vimma-core/src/updates/updates.mjs`: `installTypeFrom()` gives `packaged` for a
  marker it does not know, and `updateSteps()` then says "Update Vimma with the tool you
  installed it with, or from the release page." `INSTALL_TYPES` in
  `src/browser/base/content/vimma/about/about.mjs` names each type on about:vimma, and
  `tools/package/install-type.ts` prints the type an installed directory gets.
- A `config.toml` that is a link into the Nix store is read, and polled by its content
  ([m5-config-load](m5-config-load.md), since #1474); `:route add` refuses a read-only one with
  the lines to add by hand ([routes-file](routes-file.md), decision 7).
- `docs/guide.md`, "FAQ and troubleshooting": a build refuses a profile that a newer build has
  used, and `--allow-downgrade` starts it anyway.

## Design

### Distribution

1. **A binary package of the release tarball.** The package repackages
   `vimma-X.Y.Z-linux-x86_64.tar.xz`, the tarball `release.yml` built and signed, for the Nix
   store, as nixpkgs repackages Mozilla's and Floorp's tarballs for `firefox-bin` and
   `floorp-bin`, so that Nix users run the binaries every other package carries and install them
   in seconds. It is x86_64-linux only, because that is the one Linux build a release carries.
   Rejected: building from source, because every user would compile Firefox, about 40 minutes
   and 35 GB of disk on a 16-thread machine (docs/guide.md, "Release files"), unless the
   project ran a binary cache, which it does not.
2. **A repository of its own, `vimma-browser/nix`** (open question 1), holding a flake and a
   `default.nix` for configurations without flakes, so that each release reaches Nix users by a
   push the release workflows make, with no change to this repository. Rejected: a flake in this
   repository, because each release would then need a pull request here that the project's rules
   hold back:
   - **A commit after the release.** The tarball's hash exists only once `release.yml` has built
     the tagged commit, since merging the release pull request creates the tag and the build
     follows (docs/runbook/ci-releases.md, "Releases"). A flake at a release's tag therefore
     names the previous release, and the hash can reach `main` only in a later commit.
   - **A pull request for it.** `main` takes squash-merged pull requests only, and its ruleset
     has no bypass actors (docs/runbook/ci-merging-and-branch-protection.md).
   - **A credential that starts CI.** A pull request opened with `GITHUB_TOKEN` starts no
     workflow (`release-please.yml`, at its `token:`; docs/runbook/ci-releases.md), so the bump
     would need a personal token, as release-please's optional `RELEASE_PLEASE_TOKEN` is, or a
     new GitHub App with write access to this repository. The project keeps personal tokens out
     of its workflows where it can: `site-dispatch.yml` is tested to hold none
     (docs/security/14-build-and-release-supply-chain.md, B15).
   - **A review by a person.** Dependabot's auto-merge holds back every change to a release-path
     package for review (docs/runbook/ci-dependabot.md), and a change to what a release installs
     is in an area `docs/security/` covers, which gets a separate review before it merges
     (CONTRIBUTING.md, "Reporting bugs and requesting features", the `security` label). Each
     release would leave a pull request waiting.
   - **Every required check.** No required workflow has a `paths` filter, because a required
     check whose workflow never starts blocks the merge
     (docs/runbook/ci-merging-and-branch-protection.md), and `BROWSER_SKIP` is an allowlist
     (docs/runbook/ci-docs-only-pull-requests.md), so a hash bump would run every required job,
     the mochitests included.
   - **A large input that moves daily.** A flake input fetches the whole repository: a
     `git archive` of `main` is about 25 MiB as a `tar.gz` (56 MiB as a tar), and `main` had 861
     commits from 2026-11-07 to 2026-12-07 (`git rev-list --count`), so a user following it
     would download it again at almost every lock update. Its own `flake.lock` would need updates
     through the same gate, and Dependabot covers npm, cargo, rust-toolchain and GitHub Actions
     only (`.github/dependabot.yml`).
3. **Generated here, distributed there.** `tools/package/nix.ts`, beside
   `tools/package/cask.ts`, renders the package from the constants the other packages use:
   `desktopEntry()`, with the MIME types and desktop actions it holds, and `packageMarker()`
   (`tools/package/package.ts`). Vitest tests it. `release.yml`'s `package` job writes it as the
   release asset `vimma.nix`, as the macOS jobs write `vimma.rb` for Homebrew, and lists it in
   `SHA256SUMS`; the `sign` job signs it with the other files. `nix.yml` pushes it to the Nix
   repository as `package.nix` when the release is published, as `homebrew.yml` pushes the cask
   to the tap. Reason: the logic and the tests that catch its drift stay with the code they
   follow, and the Nix repository only distributes a file that the signed release contains, so
   anyone can check its `package.nix` against `SHA256SUMS` and that file's cosign bundle.

### The package

4. **Vimma's own wrapper, not nixpkgs' `wrapFirefox`,** because wrapFirefox's desktop item starts
   the browser itself (wrapper.nix:234) and so skips `vimma-open`, while app routes and the
   default-browser check depend on the entry's `Exec` being the absolute `vimma-open` path
   (#855). wrapFirefox also always writes `distribution/policies.json` and an autoconfig
   `mozilla.cfg`, files Firefox reads to change its behaviour that no other Vimma package ships,
   and it would choose FFmpeg by Vimma's version rather than Firefox's (Research). The package
   takes wrapFirefox's list of run-time libraries and its environment, and nothing else from it.
5. **The package, as the prototype builds it.**
   - **ELF patching:** `autoPatchelfHook` with `patchelfUnstable` and
     `--no-clobber-old-sections`, because Firefox's binaries process their relocations from a
     fixed offset (relrhack), and curl, pciutils and libva as run-time dependencies and pipewire
     on the run path, as firefox-bin has them.
   - **Run-time libraries:** wrapFirefox's list on `LD_LIBRARY_PATH`, libcanberra-gtk3 on
     `GTK_PATH`, xdg-utils on `PATH` and `MOZ_ENABLE_WAYLAND=1` as a default, since Firefox loads
     these with `dlopen` and nothing links them. FFmpeg is pinned by Firefox's version as
     wrapFirefox pins it, `ffmpeg_9` (libavcodec 63) from Firefox 154, because Firefox loads only
     the libavcodec majors it names, so a Firefox bump that adds a libavcodec major also changes
     the pin. A pin behind Firefox still loads (the 0.1.28 `libxul.so` names 53 to 63); a pin
     ahead of it leaves Firefox no FFmpeg it can load, and the formats Vimma's `PKGBUILD` names
     FFmpeg for (H.264, AAC and MP3, `AUR_OPTDEPENDS`) would not play (**not checked**). nixpkgs'
     `ffmpeg` alias is never used, since it moves on its own.
   - **`vimma-ctl` is put back** byte for byte from the tarball once auto-patchelf has run,
     because auto-patchelf patches a static-pie binary as a library and the patched `vimma-ctl`
     segfaults (Research). The package sets `dontAutoPatchelf` and calls `autoPatchelf` in its
     own `postFixup`, so that the restore comes after it.
   - **`MOZ_LEGACY_PROFILES=1`** in the wrapper, because each update is a new store path and
     Firefox keys dedicated profiles by install path, so without it every update would start on
     a new, empty profile; the AppImage sets it for the same reason.
   - **`vimma-open`** in `lib/vimma/`, next to the binary, wrapped with
     `VIMMA_BIN=$out/bin/vimma`, because Vimma names the `vimma-open` beside its binary as
     Firefox's launcher (`AppLauncher`, Research), and without `VIMMA_BIN` it would start the
     bare binary without the wrapper's environment. `bin/vimma-open` links to it.
   - **The desktop entry** is `share/applications/vimma-vimma.desktop`, the text
     `desktopEntry()` gives with `Exec` the absolute store path of `lib/vimma/vimma-open`, so
     that Make Default finds this entry as it finds the `.deb`'s.
   - **The marker** `lib/vimma/is-packaged-app` reads `vimma-package=nix`, which turns
     Firefox's updater off without a `policies.json`, so that no "managed by your organization"
     banner shows ([m0-updater](m0-updater.md)), and tells Vimma's update check how Vimma was
     installed (decision 7).
   - **No updater files:** `updater`, `updater.ini` and `update-settings.ini` are removed, as
     floorp-bin removes them, since the store is read-only and an update replaces the whole
     package.
   - **Icons:** the tarball's 16 to 128 px icons go into the hicolor theme, as the `PKGBUILD`
     installs them, so that the package downloads nothing else; a menu that asks for 256 px
     scales the 128 px one.
   - **`vimma-open` is embedded** in the expression from the release commit's
     `tools/package/vimma-open.sh`, as the `PKGBUILD` writes it inline, so that the package
     downloads only the tarball and its `vimma-open` always matches the release. It is escaped
     for a Nix indented string: `''` becomes `'''`, and `${` becomes `''${`. Those two rules
     cannot write a `'` right before `${` (Research), which the script does not contain; `nix.ts`
     refuses a script that does, as `pkgbuild()` refuses a line equal to its here-document's
     delimiter, so that the pull request adding one fails its own tests. Rejected: fetching it
     from the tag on `raw.githubusercontent.com`, as the prototype did, because the package
     would then depend on the repository's layout at that tag, the reason
     [m6-packaging](m6-packaging.md) gives for the `PKGBUILD` ("Arch Linux without the AUR",
     decision 2), and on a second download.
6. **No `MOZ_ALLOW_DOWNGRADE`.** The wrapper leaves it unset, so a rollback to an older
   generation meets Firefox's downgrade protection, because opening a profile that a newer
   version wrote can lose data without warning; wrapFirefox keeps the same default for that
   reason (wrapper.nix:79-82). The guide's NixOS section says so, and how to start an older
   generation on purpose: `--allow-downgrade`, with that risk, or a profile of its own, as its
   FAQ says for any older build.

### Updates

7. **Vimma's update check stays on, with `nix` as an install type.** A Nix install keeps the
   notice every install gets, so that a user learns of a release, a security release above all,
   before their lock file moves: a flake input or a channel changes only when its user updates
   it. The marker `vimma-package=nix` gives the install type `nix` (`installTypeFrom` and the
   `InstallType` typedef in `packages/vimma-core/src/updates/updates.mjs`); about:vimma names
   it (`INSTALL_TYPES` in `src/browser/base/content/vimma/about/about.mjs`), and `updateSteps()`
   gives its steps, whose wording is open question 4. The status bar's one-time message keeps
   `· :update shows the command`, because no one command fits every Nix install, unlike the
   Flatpak's, which the message names ([flatpak](flatpak.md), decision 10). Vimma never changes
   a file of a Nix install, since the store is read-only and the user's configuration decides
   what is installed. Rejected: no notice, because nothing else tells a user of a release before
   they update their lock; the generic `packaged` steps, because they say nothing about Nix.

### Publishing

8. **The Nix repository's contents.** It holds:
   - `flake.nix`, with the outputs `packages.x86_64-linux.vimma`,
     `packages.x86_64-linux.default` and `overlays.default` (which adds `vimma`), and nixpkgs as
     its one input;
   - `default.nix`, `{ pkgs ? import <nixpkgs> { } }: pkgs.callPackage ./package.nix { }`, for
     configurations without flakes, which bring their own nixpkgs;
   - `package.nix`, which each release's push replaces and nobody edits there by hand;
   - `flake.lock`, whose nixpkgs revision supplies the run-time libraries of every flake user
     who does not bring their own nixpkgs (open question 2);
   - a README with the install routes; and
   - a check workflow that builds the package and runs `tools/package/nix-smoke.sh` from this
     repository, at the tag of the release `package.nix` names, on each push and pull request,
     so that one script checks the package in both repositories.

   The check builds against the locked nixpkgs and against `nixos-unstable`, because users who
   make the flake follow their own nixpkgs bring theirs, and attribute names move between
   nixpkgs releases. Its ruleset matches the tap's: no deletion or force push, changes by pull
   request only, and the deploy key bypassing it, so that only the release push (and, with
   option (a) of open question 2, the lock refresh) changes what Nix users install without a
   reviewed pull request. So do its Actions settings: actions pinned by full commit SHA, and a
   person's approval for a fork's workflow runs (docs/runbook/ci-release-packages.md, "Release
   packages", step 7).

9. **`nix.yml` pushes the package, as `homebrew.yml` pushes the cask**
   (docs/security/14-build-and-release-supply-chain.md, B11):
   - **`start`**, run by a published release (`released`, never a pre-release), holds only
     `actions: write` and `contents: read`, no environment and no secret, runs no repository
     code, and starts `main`'s copy of `nix.yml` for the tag once the release's metadata lists
     `vimma.nix`, because a release event runs the tag's copy of the workflow, which anyone with
     write access can edit on a tag of their own (B11). `release.yml`'s `publish` job uploads
     the Linux files, `vimma.nix` among them, only to a draft unless a re-run sets
     `replace_published`, so a published release without `vimma.nix` fails `start` and reaches
     the `failure` job; `homebrew.yml` instead leaves that case to `macos-tap`, because the macOS
     files can land after publishing.
   - **The push job** runs only by `workflow_dispatch` from `main`, in a `nix` environment whose
     only deployment policy is the branch `main` and which holds a write deploy key of the Nix
     repository alone. It has no GitHub token and runs no repository code and no Nix. It takes
     `vimma.nix` from the release's public download URL, which answers 404 for a draft; checks it
     against `SHA256SUMS` and, with signing on, `SHA256SUMS` against `IDENTITY_REGEXP` with
     cosign; checks the version in `vimma.nix` against the tag; never replaces a newer package
     with an older one; and pushes only `package.nix`, over SSH with github.com's host key
     pinned, never with `--force`.
   - **`failure`**, holding only `issues: write`, opens or comments on the `release-failure`
     issue when `start` or the push fails, so that the Nix repository is never left on an older
     release unnoticed.
   - **The gate:** every part, `vimma.nix` in `release.yml` included, stays off until the
     repository variable `NIX_RELEASE_ENABLED` is `true`, as `MACOS_RELEASE_ENABLED` gates the
     macOS jobs and Homebrew, so that `main` stays releasable while the pieces land. Without the
     key, the push job is skipped with a notice.

   Rejected: a step in `release.yml`, because it would put the key in the build's workflow and
   push before the release is published; rendering the package in `nix.yml`, because the job
   that holds the key would then run repository code.

10. **nixpkgs is not part of this spec.** A maintainer may submit Vimma to nixpkgs later, by
    hand, because nixpkgs' policy requires a responsible person who reviewed the contribution and
    can answer for it, an `Assisted-by:` commit trailer for LLM-based tools, and pull request
    text and commit message bodies without LLM output (nixpkgs `CONTRIBUTING.md`,
    "Automation/AI policy"). A workflow that opened pull requests there could meet none of these,
    and the Nix repository already serves each release within minutes.
11. **Out of scope**, each for a reason of its own:
    - **NixOS and Home Manager modules,** a later spec, because a `config.toml` linked from the
      Nix store already works ([m5-config-load](m5-config-load.md),
      [routes-file](routes-file.md)), so a module adds convenience, not a capability.
    - **aarch64-linux,** because no Linux aarch64 build of Vimma exists.
    - **macOS through Nix,** because the Homebrew cask serves macOS
      ([macos-homebrew](macos-homebrew.md)).
    - **A development shell for contributors on NixOS,** a separate item, because it changes with
      the code, not with releases.

## Security and privacy

- **Who decides what Nix users install.** Whoever can push to the Nix repository: the release
  push, with a deploy key that only `nix.yml`'s push job on `main` can read, and the repository's
  administrators through a pull request under its ruleset. Homebrew users place the same trust
  in the tap (B11). A flake user's lock file pins a revision of the Nix repository, so a bad push
  reaches them only when they update it; a configuration that imports `default.nix` through
  `fetchTarball` without a hash takes the newest revision at a rebuild once Nix's tarball cache
  has expired (Research), and the guide says how to pin it.
- **What the package pins.** `package.nix` pins the tarball by the SHA-256 in the signed
  `SHA256SUMS`, and Nix refuses a download with any other hash. `nix.yml` pushes a `vimma.nix`
  only after checking it against `SHA256SUMS` and `SHA256SUMS` against `release.yml`'s cosign
  identity, and `package.nix` stays byte for byte the release's `vimma.nix`, so a user can check
  it with the release's checksums and signature. The Nix repository's `flake.lock` also decides
  what flake users run, since it names the nixpkgs revision that supplies the run-time
  libraries; how it moves, and with which credential, is open question 2.
- **The push job's limits** are those of B11: `workflow_dispatch` from `main` only; the `nix`
  environment, whose only deployment policy is `main`, so no tag or other branch can read the
  key; no GitHub token; no repository code and no Nix; public download URLs only; github.com's
  host key pinned; `package.nix` only; no `--force`; never an older package over a newer one.
  `start` holds `actions: write` and `contents: read`, no environment and no secret. A stolen
  key can change the Nix repository but not the release, and users' locks keep the revision
  they had until they update.
- **What runs on the user's machine.** Nix evaluates `package.nix` and builds it in its
  sandbox: the build unpacks the pinned tarball, patches it, and writes the wrapper, the desktop
  entry and the marker from fixed text; `vimma-open` is the release's own script. `nix.ts`
  accepts only an `X.Y.Z` version, a lower-case 64-digit SHA-256, a Firefox version of digits
  and dots and a desktop file ID of `[A-Za-z0-9._-]`, the values it places in Nix strings, so no
  input can add code to the expression.
- **No new run-time surface.** Vimma gains one install type, which selects fixed text; nothing in
  Vimma reads the Nix store or runs Nix.
- The pull request that adds `nix.yml` adds a section beside B11 to
  docs/security/14-build-and-release-supply-chain.md, with a test link for each claim, and gets a
  review by a fresh session before it merges, since it adds a workflow that holds a deploy key
  and publishes what users install.

## Tests

Written first and seen to fail, by layer.

**Vitest, `tools/package/test/nix.test.ts`:**

- `renders the version, the tarball's release URL and its SRI hash from its SHA256SUMS line`
- `refuses a version that is not X.Y.Z, a pre-release included`
- `refuses a hash that is not 64 lower-case hex digits`
- `writes the desktop entry desktopEntry() gives, with Exec the store's lib/vimma/vimma-open`
- `writes the marker packageMarker("nix") gives`
- `embeds vimma-open.sh so that unescaping the Nix string gives it back byte for byte`
- `refuses a vimma-open.sh with a ' right before ${`
- `wraps vimma with MOZ_LEGACY_PROFILES=1 and without MOZ_ALLOW_DOWNGRADE`
- `wraps vimma-open with VIMMA_BIN set to the wrapped vimma`
- `puts the release's vimma-ctl back after autoPatchelf`
- `pins ffmpeg_9 from Firefox 154, never the ffmpeg alias`
- `removes the updater files and installs the 16 to 128 px icons`
- `offers x86_64-linux only`

**Vitest, `packages/vimma-core/test/updates.test.ts`:**

- `the marker vimma-package=nix gives the install type nix`
- `nix: the steps of open question 4, with no download`

**Vitest, workflows** (`tools/package/test/release-workflow.test.ts`, with a `nix.yml` block
beside its `homebrew.yml` one):

- `package writes vimma.nix and lists it in SHA256SUMS before the sign job runs`
- `package writes vimma.nix only while NIX_RELEASE_ENABLED is true`
- `runs when a release is published, or by dispatch with a tag; never on a push or a PR`
- `a published release only starts the push on main`
- `the start step fails on a published release without vimma.nix`
- `checks the tag's form before anything is fetched`
- `the push job runs only by dispatch, when the Nix release is enabled, here, from main`
- `takes vimma.nix from the published release only, with no GitHub token`
- `checks SHA256SUMS's signature against the documented identity when signing is on`
- `takes the key from the nix environment, and only the push step sees it`
- `pushes package.nix over SSH with github.com's pinned host key, never with --force`
- `never replaces a newer package with an older one`
- `the failure report covers start and the push`

**Mochitest, `tests/browser/browser_vimma_update_check.js`:** with the install type set to `nix`,
`:update` shows the Nix steps and about:vimma names the type.

**Smoke script, `tools/package/nix-smoke.sh`,** from the prototype's, under Xvfb with a
throwaway home and its own D-Bus session bus. With `--stub` it builds a stub tarball's package;
otherwise the release tarball's, added to the store with `nix-store --add-fixed` so that nothing
is downloaded. It checks:

- `vimma --version` prints the release's line, `vimma-ctl --version` runs, `is-packaged-app`
  reads `vimma-package=nix`, and `tools/package/install-type.ts` gives `nix` (behaviours 2
  and 7);
- `desktop-file-validate` passes on the entry, whose `Exec` is the package's own
  `lib/vimma/vimma-open`, and the installed `vimma-open` equals `tools/package/vimma-open.sh`
  after its first line (behaviours 1 and 5);
- two builds at different store paths share one profile, with no `[Install…]` section
  (behaviour 3);
- `vimma-ctl state` without `--profile` reaches the second build, and `vimma-open` hands it a
  `file:` page that `vimma-ctl state` then lists (behaviours 4 and 5);
- with a newer build in the profile's `compatibility.ini`, Vimma does not open the profile, so
  `vimma-ctl state` finds no Vimma (behaviour 8; how Firefox's prompt shows under Xvfb is for
  the implementing pull request to confirm);
- for the release tarball, the FFmpeg pin's libavcodec major is one that `libxul.so` names
  (decision 5).

**The Nix repository's check:** the same build and smoke script against the locked nixpkgs and
`nixos-unstable` (behaviour 1, the flake route).

**Hand checks on NixOS,** reported in the implementing pull requests: Make Default from Settings
and from the first-run setup (behaviour 6); a Wayland session; H.264 playback;
`nix profile add github:vimma-browser/nix#vimma` and `nix profile upgrade` against the real
repository, with the element's name (open question 4); a flake input with
`nixos-rebuild switch`; a rollback with `nixos-rebuild switch --rollback` or
`nix profile rollback` (behaviour 8); the first published release's push (behaviour 9).

## Docs and changelog

- `docs/guide.md`, "Installing": a NixOS section (the three routes, pinning a `fetchTarball`
  import, updating, making the flake follow the user's nixpkgs, the rollback and
  `--allow-downgrade`, x86_64-linux only), and the section's opening paragraph names it.
  "Updates": the Nix row of the table of commands.
- `README.md`: the install lines for NixOS.
- `docs/limits.md`: x86_64-linux only; a flake user's libraries come from the Nix repository's
  lock unless their configuration makes it follow their own nixpkgs; a rollback meets the
  downgrade prompt; Vimma is not in nixpkgs.
- `docs/runbook/ci-release-packages.md`: the `vimma.nix` asset, `nix.yml` with its jobs and its
  retry (`gh workflow run nix.yml -f tag=vX.Y.Z`), `nix.yml` among the workflows to run again
  after `replace_published` (a rebuilt tarball has a new hash, so the pushed `package.nix` no
  longer builds until then), and the one-time setup: the repository, its ruleset and Actions
  settings as the tap's, the `nix` environment, the deploy key and `NIX_RELEASE_ENABLED`.
  `docs/runbook/ci-release-download-counts.md`: the release files `nix.yml` and the Nix
  repository's check download.
- `ARCHITECTURE.md`: `nix.yml` and `tools/package/nix.ts`.
- `docs/security/14-build-and-release-supply-chain.md`: the section above, and `nix.yml` in its
  title.
- vimma.dev's install page, which lives in `vimma-browser/vimma-site`: the NixOS section, in a
  change to that repository.
- `CHANGELOG.md` is written from the commits. The user-visible line comes with sub-PR 3, for
  example `feat(release): install vimma on nixos from vimma-browser/nix`.

## Delivery

Each sub-PR is mergeable on its own, tested, and leaves every other package unchanged. No
`vimma.feature.*` pref is needed, because the install type changes nothing until a package
writes its marker, and `NIX_RELEASE_ENABLED` gates every release step (decision 9). Building
starts once the spec is accepted.

1. **`feat(updates): the nix install type`.** Decision 7: `installTypeFrom`, `updateSteps` and
   the `InstallType` typedef, about:vimma's label, their Vitest and mochitest tests, and the
   guide's row in "Updates".
2. **`feat(release): generate the nix package`.** `tools/package/nix.ts` and its tests,
   `vimma.nix` in `release.yml`'s `package` job and in `SHA256SUMS`,
   `tools/package/nix-smoke.sh`, and the checks of open question 3, all behind
   `NIX_RELEASE_ENABLED`.
3. **`feat(release): publish the nix package to vimma-browser/nix`.** The Nix repository's files
   (decision 8, with the lock refresh of open question 2), `nix.yml` and its tests, and the
   section in `docs/security/`. Security-sensitive: a review by a fresh session before it
   merges.
4. **`docs: install vimma on nixos`.** The guide, README, limits and runbook pages above; it may
   join sub-PR 3.

Only the maintainer can do the one-time setup, as for the tap: create the Nix repository, set its
ruleset and Actions settings, create the `nix` environment with `main` as its only deployment
policy, make the deploy key and store it there (with option (a) of open question 2, also the
Nix repository's own credential), and set `NIX_RELEASE_ENABLED`. The runbook gives the commands.

## Open questions

1. **The repository's name.** (a) `vimma-browser/nix`: short, users write
   `github:vimma-browser/nix`, and the organisation already says whose it is. (b)
   `vimma-browser/vimma-nix`. (c) `vimma-browser/nix-vimma`. A `nix profile add` of the flake's
   default package may name the profile element after the repository, as Nix names a local
   flake's after its directory (Research; not checked for `github:`), so (a) could give an
   element called `nix`; the guide's command names `#vimma`, which gives `vimma` under any name.
   **Recommendation: (a).**
2. **Keeping the Nix repository's `flake.lock` current.** For flake users who do not override
   nixpkgs, the run-time libraries (FFmpeg, GTK, curl and the rest) come from the revision the
   lock pins. (a) A weekly workflow in the Nix repository updates the lock, builds, runs the smoke
   test and pushes only when both pass, from a job of its own that runs neither Nix nor the
   script: the libraries do not wait for a Vimma release, and the key that this repository's
   workflow holds never runs Nix; it needs a write credential of its own in the Nix repository.
   (b) The release push also updates the lock: fewer parts, but the job that holds the deploy
   key then runs Nix, and the pin moves only with releases. (c) No refresh, and the guide tells
   users to set `inputs.nixpkgs.follows` or `--override-input nixpkgs nixpkgs`: stale libraries
   for everyone who does not. In each, the input follows `nixos-unstable`, the branch the check
   builds against besides the lock, so that the lock moves to what nixpkgs ships now and needs
   no edit at each NixOS release; a release branch changes less, but its name needs an edit
   every six months. **Recommendation: (a).**
3. **Where the generated package is built and tested before users get it.** (a) A stub
   tarball's build and smoke test on pull requests that touch `tools/package/`, as `pkgbuild.yml`
   does for the `PKGBUILD` and the `.rpm`, and a build and smoke test of the real tarball in
   `release.yml`'s `package` job before anything is signed, as `arch-smoke.sh` and
   `rpm-smoke.sh` run there, with Nix from its official installer pinned by SHA-256 the way
   `tools/package/fetch-appimagetool.sh` pins its tools. Nix's build sandbox uses user
   namespaces, which Ubuntu 24.04's AppArmor withholds from unprivileged processes on GitHub's
   runners ([flatpak](flatpak.md), decision 9); a multi-user install, whose daemon builds as
   root, is expected to avoid that (**not checked**). (b) Only the Nix repository's check, after
   the push: a broken generator reaches users first. (c) As (a), but with a third-party installer
   action pinned by SHA: one more action in this repository's supply chain. (d) As (a), but with
   Nix from the `nixos/nix` container image pinned by digest, as `arch-smoke.sh` and
   `rpm-smoke.sh` pin theirs: no installer on the runner, but Nix's sandbox inside a container
   needs `--privileged`, as `flatpak-smoke.sh`'s container has, or the sandbox off, and the
   smoke test's Xvfb and D-Bus run inside the container (**not checked**).
   **Recommendation: (a).**
4. **What `:update` shows for a Nix install.** Every route runs the same store path, so Vimma
   cannot tell a `nix profile` install from a NixOS or Home Manager configuration. (a) A text
   naming both routes (update the flake input or channel that provides Vimma and rebuild, or
   upgrade the profile element), with the profile upgrade, `nix profile upgrade vimma`, as the
   only command, since a configuration's input name and rebuild command are the user's own;
   about:vimma calls the type "Nix". The element name that
   `nix profile add github:vimma-browser/nix#vimma` gives was not checked, and the implementing
   pull request confirms it. (b) The text alone, with no command. (c) A command for every route
   (`nix flake update vimma && sudo nixos-rebuild switch`, `home-manager switch`,
   `nix profile upgrade …`): it guesses names that are the user's. **Recommendation: (a).**
