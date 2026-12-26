# Spec: nix-package

Status: implemented (sub-PRs 1 to 5; 0.1.35 is the first release `nix.yml` pushed to
`vimma-browser/nix`) · Area: `tools/package/nix.ts` (new), `tools/package/nix-smoke.sh` (new),
`tools/package/nixpkgs.json` (new), `tools/package/package.ts`, `tools/package/test/`,
`.github/workflows/` (`nix.yml` new, `release.yml`, `pkgbuild.yml`, and the tag-ref guard of
decision 13), `tools/test/workflow-tag-refs.test.ts` (new),
`packages/vimma-core/src/updates/updates.ts`, `src/browser/base/content/vimma/about/about.mts`, the
`vimma-browser/nix` repository (new); `docs/guide.md`,
`docs/limits.md`, `docs/runbook/`, `docs/security/`, `README.md`, `ARCHITECTURE.md` · Upstream
patches: none · ADR: none

Issue: [#2160](https://github.com/vimma-browser/vimma/issues/2160)

Nix facts were checked with Nix 2.35.6 on NixOS 26.11, whose system channel is nixpkgs
26.11.937.dd3cfcafd316; nixpkgs paths (`N/`) are relative to that nixpkgs' source tree, and Nix
paths (`src/`) to Nix 2.35.6's. Vimma facts were checked against release 0.1.28 (Firefox
161.0.1, build ID 20261206102915) and this repository's `main`. No Firefox source tree was read
for this spec: a claim about Firefox cites the Vimma spec that read the engine, or the shipped
binary. Anything not confirmed is marked **not checked**.

## Summary

NixOS users install Vimma from a Nix flake, `github:vimma-browser/nix#vimma`, or from the same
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
     `inputs.vimma.packages.x86_64-linux.vimma` in `environment.systemPackages` or
     `home.packages` (or `pkgs.vimma` through `overlays.default`), installed by the next rebuild;
   - `nix profile add github:vimma-browser/nix#vimma`, into the user's profile as the element
     `vimma`;
   - the repository's `default.nix` in a configuration without flakes, imported with
     `fetchTarball` from `https://github.com/vimma-browser/nix/archive/main.tar.gz`, or from a
     revision's archive with its hash to pin it, and called with the configuration's `pkgs`.

   Each puts `vimma`, `vimma-ctl` and `vimma-open` on `PATH` and installs the desktop entry
   `vimma-vimma.desktop` and the hicolor icons. Only x86_64-linux is offered: through
   `default.nix` or the overlay, nixpkgs' `meta.platforms` check refuses the package on any
   other system, and the flake has no `packages.<system>.vimma` for one.

2. **The version line.** `vimma --version` prints `Vimma X.Y.Z · Firefox F`, the line every
   other package of the release prints (0.1.28: `Vimma 0.1.28 · Firefox 161.0.1`).
3. **An update keeps the profile.** A new release is a new store path. Vimma started from it
   opens the profile the previous one used: no new profile directory, and `profiles.ini`
   unchanged.
4. **`vimma-ctl` finds Vimma.** `vimma-ctl state`, with no `--profile`, reaches the running
   Vimma once its control socket is on, as with the other packages.
5. **Links reach Vimma.** `vimma-open <url>`, the desktop entry's command, hands the link to the
   running Vimma, or, when none runs, starts Vimma through its wrapper, with the wrapper's
   environment, so routes by app apply ([app-routes](app-routes.md)).
6. **Make Default.** Settings' Make Default, and the first-run setup's Default browser step,
   make `vimma-vimma.desktop` the default browser, as for the `.deb` (#855), and Vimma stays the
   default across updates. **Not checked yet:** the implementing pull request checks both on
   NixOS.
   (Since changed: still not checked on a NixOS desktop. Sub-PR 5 checked the published
   0.1.35 package in the official `nixos/nix` container, where there is no desktop to make
   Vimma the default of; Make Default stays a hand check for a NixOS machine.)
7. **Updates.** Firefox's updater is off, with no "Your browser is being managed by your
   organization" banner. Vimma's update check is on: the status bar announces a new release,
   `about:vimma` names the install type, and `:update` shows the steps for Nix (decision 7).
8. **`:restart` keeps the running generation.** `:restart` restarts through Firefox, which runs
   the binary that is already running, so after an update Vimma comes back on the old
   generation; quitting Vimma and starting it again runs the new one (decision 7).
   **Not checked yet:** this follows from `restartPlan()` (Research), and the implementing pull
   request checks it on NixOS.
   (Since changed: still not checked on NixOS, for the same reason; the guide, limits.md and
   `:update` say to quit and start Vimma after an update, as decided.)
9. **A rollback meets the downgrade protection.** Started from a generation older than the one
   that last used the profile, Vimma stops at Firefox's prompt that the profile was used by a
   newer version instead of opening it. The guide says how to go back on purpose. The rollback
   itself was **not checked**.
10. **Publishing.** A published release's package reaches the Nix repository within minutes, with no
    step beyond publishing the release; a failed push in `nix.yml`, or a failed check before it
    (decision 13), opens or comments on the `release-failure` issue.

## Research

### The release files on NixOS

- The tarball `vimma-0.1.28-linux-x86_64.tar.xz` (89,533,208 bytes; SHA-256
  `9e9c826be2078a20b29f0d62993dbdb92019d001357e57054136c99bf89f89dd`, its line in the
  release's `SHA256SUMS`) holds `vimma`, `vimma-bin`, `vimma-ctl` with `vimma-ctl-licenses/`,
  Firefox's updater (`updater`, `updater.ini`, `update-settings.ini`, `icons/updater.png`) and
  the icons `browser/chrome/icons/default/default{16,32,48,64,128}.png`. It has no
  `distribution/` folder, and no `vimma-open`, desktop file or `is-packaged-app`: each package
  adds those ([m6-packaging](m6-packaging.md)).
- Its `vimma-ctl` prints `vimma-ctl 0.1.28 (protocol 2)` on NixOS. It is a static-pie musl
  binary: ELF type `DYN`, no `.interp` section (`patchelf --print-interpreter` finds none), and
  a `DYNAMIC` segment.
- nixpkgs 26.11.937 has no `vimma` attribute (`builtins.hasAttr "vimma" (import <nixpkgs> { })`
  is `false`).

### nixpkgs' packages of Firefox binaries

- `N/pkgs/applications/networking/browsers/firefox-bin/default.nix` and
  `N/pkgs/by-name/fl/floorp-bin-unwrapped/package.nix` repackage Mozilla's and Floorp's release
  tarballs on Linux, and their `.dmg` on aarch64-darwin: firefox-bin for i686-linux,
  x86_64-linux, aarch64-linux and aarch64-darwin (`mozillaPlatforms`, lines 38-43), floorp-bin
  for x86_64-linux, aarch64-linux and aarch64-darwin (its `sources.json`). Both use
  `autoPatchelfHook` with `patchelfUnstable` and `patchelfFlags = [ "--no-clobber-old-sections" ]`,
  since Firefox's binaries use "relrhack" to process their relocations from a fixed offset (the
  comment at firefox-bin's line 103), and `wrapGAppsHook3`, and both ship a
  `distribution/policies.json` with `DisableAppUpdate = true`. firefox-bin has alsa-lib among its
  build inputs, `curl`, `pciutils` and `libva.out` as `runtimeDependencies`, and pipewire in
  `appendRunpaths` (lines 86-101). floorp-bin removes `updater`, `icons/updater.png`,
  `updater.ini` and `update-settings.ini` (line 97).
- `wrapFirefox`, `N/pkgs/applications/networking/browsers/firefox/wrapper.nix`, which wraps both
  (`N/pkgs/top-level/all-packages.nix`, `firefox-bin` and `floorp-bin`):
  - puts on `LD_LIBRARY_PATH` the libraries Firefox loads with `dlopen` (lines 106-143): udev,
    libva, libgbm, libnotify, libdbusmenu-gtk3, libxscrnsaver, cups, pciutils, vulkan-loader,
    speechd-minimal, libglvnd, libpulseaudio and libcanberra-gtk3; FFmpeg with `withFFmpeg` and
    libkrb5 with `withGSSAPI`; and pipewire and alsa-lib only with `withPipewire` and
    `withALSA` (lines 94-95, 122 and 137), which firefox-bin's `passthru` does not set (it sets
    `withFFmpeg` and `withGSSAPI`, lines 131-132). It also puts libcanberra-gtk3 on `GTK_PATH`,
    adwaita-icon-theme's `share` at the end of `XDG_DATA_DIRS`, and its own `bin` and xdg-utils
    at the end of `PATH`, and sets `MOZ_ENABLE_WAYLAND=1` as a default (lines 318-368);
  - sets `MOZ_APP_LAUNCHER` to the launcher's bare name and `MOZ_LEGACY_PROFILES=1`
    (lines 329-335), and `MOZ_ALLOW_DOWNGRADE=1` only with `allowDowngrade`, which defaults to
    false because "Using a profile last written to by a newer version of firefox is possible in
    many cases but can lead to partial data loss without warning" (lines 79-82 and 337-341);
  - pins FFmpeg by the browser's version, because "Firefox dlopens libavcodec by hardcoded
    soname, so each ffmpeg major needs explicit browser support", with versioned pins, "never the
    ffmpeg alias" (lines 87-92): `ffmpeg_9` (libavcodec 63, Firefox 154 and ESR 153.1) from
    version 153.1, else `ffmpeg_8` (libavcodec 62). The test is
    `lib.versionAtLeast browser.version "153.1"`, the wrapped package's own version, which for a
    Vimma package would be Vimma's (0.1.28), not Firefox's;
  - touches `is-packaged-app` ("Disable update checks", lines 432-433), always writes
    `distribution/policies.json` and an autoconfig `mozilla.cfg` (lines 566-600), and gives its
    desktop item `exec = "${launcherName} --name ${wmClass} %U"` (line 234), which starts the
    browser by its bare name.
- In this nixpkgs, the `ffmpeg_N` attributes are `ffmpeg_9` (9.0.2), `ffmpeg_8` (8.1.3),
  `ffmpeg_7` (7.1.5), `ffmpeg_6` (6.1.6) and `ffmpeg_4` (4.4.8), with no `ffmpeg_5`, and their
  library outputs hold `libavcodec.so.63`, `.62`, `.61`, `.60` and `.58`, in that order; `ffmpeg`
  is 9.0.2, the same as `ffmpeg_9`.
- auto-patchelf takes an ELF file for a static executable only when its type is `ET_EXEC` and it
  has no `.interp` (`N/pkgs/by-name/au/auto-patchelf/source/auto-patchelf.py:34-37`), so it
  patches a static-pie binary (`ET_DYN`) as a library. `autoPatchelfHook` runs from
  `postFixupHooks` (`N/pkgs/by-name/au/autoPatchelfHook/auto-patchelf.sh:86-104`), which stdenv's
  `runHook` runs after a package's own `postFixup` (`N/pkgs/stdenv/generic/setup.sh`, `runHook`).
- auto-patchelf adds the run-time dependencies, each with `/lib` appended (`auto-patchelf.sh:80`),
  to the run path of a file with an `.interp` section, a dynamic executable, and of no library
  (`auto-patchelf.py:40-44` and 403-408). A bare package name stands for the package's first
  output: curl's is `bin`, which holds only `bin/`, and libva's is `dev`. `lib.getLib` gives the
  `lib` output, else `out` (`N/lib/attrsets.nix:2026`): curl's `out`, which holds
  `libcurl.so.4`, pciutils' `out`, with `libpci.so.3`, and libva's `out`, with `libva.so.2`.
- `callPackage` gives a function argument that nixpkgs lacks its default value: a function of
  `ffmpeg_10 ? null`, `ffmpeg_9 ? null` and `ffmpeg_8 ? null` gets 9.0.2 and 8.1.3 from nixpkgs
  26.11 and `null` for `ffmpeg_10`, which it does not have.

### Nix 2.35.6

- `nix profile add` names a profile element after its flake reference and the attribute path it
  resolved, `originalRef#attrPath` (`src/nix/profile.cc`, line 43, `getNameFromElement` at line
  105, and line 379), through `getNameFromURL` (`src/libflake/url-name.cc`): the last attribute
  unless it is `default`, else, for a `github:` reference, the repository's name. A name already
  in the profile gets `-1`, `-2` and so on (`addElement`, `src/nix/profile.cc:194-200`). So
  `github:vimma-browser/nix#vimma` gives the element `vimma` whatever the repository is called,
  the bare `github:vimma-browser/nix` gives `nix`, and `github:vimma-browser/vimma-nix` gives
  `vimma-nix`. This was read from the source, and seen with a local `path:` flake (a folder named
  `nix` gave `nix`, `#vimma` gave `vimma`), not run against GitHub.
- `nix profile upgrade <name>` upgrades an element by evaluating its unlocked flake reference
  again (`nix profile upgrade --help`).
- A file added with `nix-store --add-fixed sha256` under the release asset's name gets the store
  path of `fetchurl`'s output for that file name and hash: for the 0.1.28 tarball, both are
  `/nix/store/6j3jlwa6lrha3kjhc3vpcvf1axw9xlks-vimma-0.1.28-linux-x86_64.tar.xz`. So a test can
  supply a tarball that is not on GitHub yet without changing the expression.
- `fetchTarball` without a hash fetches its URL again once Nix's tarball cache is older than
  `tarball-ttl`, 3600 seconds by default (`nix config show tarball-ttl`).
- In a Nix indented string (`''…''`), `'''` stands for `''`, `''$` for `$`, `''\n`, `''\r` and
  `''\t` for a newline, a carriage return and a tab, and `''\` followed by any other character
  for that character (`unescapeStr`, `src/libexpr/lexer.l`). Writing only `''` as `'''` and `${`
  as `''${` breaks where a `'` comes right before `${`: it becomes `'''${`, which Nix reads as
  `''` followed by an interpolation (`echo "'${name}'"` fails with `undefined variable 'name'`);
  and a `'` that ends the text joins the closing `''`. Written as `''\'`, such a `'` comes back as
  it was (`''\'''${"x"}` evaluates to `'${"x"}`).
- Nix strips from the start of every line as many spaces as the least indented line that holds
  more than spaces begins with, an escaped character such as `''\ ` counting as more than a
  space, and drops a last line of only spaces (`stripIndentation`,
  `src/libexpr/include/nix/expr/parser-state.hh`). A text of only spaces and newlines, written
  without an escape, has no such line, so Nix strips every space at the start of its lines: the
  string `''`, newline, space, newline, `''` is a single newline.
- Nix refuses a NUL byte written as itself in a string, indented or not ("input string … cannot
  be represented as Nix string because it contains null bytes"), but keeps one written after
  `''\`, or after `\` in a `"…"` string, since `unescapeStr` does not check the escaped byte: an
  indented string holding `a`, `''\` followed by a NUL byte, `b` and a newline has length 4, and
  its SHA-256 is that of those four bytes.
- With the rules of decision 5, 7,163 texts come back byte for byte from Nix, compared by
  `builtins.hashString "sha256"`, written at column 0, indented by four spaces, and indented by
  four spaces with empty lines left empty: `tools/package/vimma-open.sh` (12,262 bytes, unchanged
  since 0.1.28) as it is, indented by two spaces and without its last newline; every text of up
  to six characters over space, newline and `a`; 3,000 random texts over those three, and 3,000
  over `'`, `$`, `{`, `}`, `\`, space, newline, tab, carriage return, `a` and `x`; and 67 edge
  cases (`'` before `${`, `'''`, `''${`, `$${`, a `'` at the end, the empty text, texts of only
  spaces and newlines, texts whose every line is indented, a last line of only spaces, tabs,
  carriage returns, control characters and non-ASCII text). A first rule that applied only when
  every line holding more than spaces began with a space would lose the spaces of 128 of them
  at column 0, each a text of only spaces and newlines.

### The prototype

A package of the 0.1.28 tarball, built with `nix-build` from nixpkgs 26.11.937 (output about
333 MiB, 348,688,823 bytes), and a smoke test under Xvfb with a throwaway home and its own D-Bus
session bus:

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
  the running Vimma. `bin/vimma-open` links to `lib/vimma/vimma-open`, a wrapper that sets
  `VIMMA_BIN=$out/bin/vimma` and runs the release's script, installed as `libexec/vimma-open`;
  without `VIMMA_BIN` the script starts the bare binary next to it, without the wrapper's
  environment (`tools/package/vimma-open.sh`, "VIMMA_BIN (the browser)").
- Its `bin/vimma` set `LD_LIBRARY_PATH`, `GTK_PATH`, `PATH`, `MOZ_LEGACY_PROFILES`,
  `MOZ_ENABLE_WAYLAND` and wrapGAppsHook3's `GDK_PIXBUF_MODULE_FILE`, `GIO_EXTRA_MODULES` and
  `XDG_DATA_DIRS`, and not `MOZ_APP_LAUNCHER`. Its `LD_LIBRARY_PATH` held wrapFirefox's list for
  firefox-bin without libcanberra-gtk3 (which was on `GTK_PATH` only), and curl, pipewire and
  alsa-lib besides; its `XDG_DATA_DIRS` had no adwaita-icon-theme.
- about:vimma showed updates "on, every 12 hours" and the install type "a package this version
  does not know", because `vimma-package=nix` is not a type `installTypeFrom` knows; the
  `ctrl+b ?` overlay drew.
- The installed `libexec/vimma-open` differed from the tag's `tools/package/vimma-open.sh` only
  in its first line, which nixpkgs' `patchShebangs` rewrites from `#!/bin/sh` to the store's
  `sh`.
- It removed `updater`, `updater.ini` and `update-settings.ini`, and kept `icons/updater.png`.
- The 0.1.28 `libxul.so` names `libavcodec.so.53` to `libavcodec.so.63`, `libpipewire-0.3.so.0`,
  `libpulse.so.0` and `libcanberra.so.0`, and the variables `MOZ_LEGACY_PROFILES` and
  `MOZ_ALLOW_DOWNGRADE` (a search of the binary). It links `libasound.so.2`
  (`patchelf --print-needed`), and in the prototype its run path held alsa-lib's and pipewire's
  `lib`. Of the tarball's other files, `pingsender` names `libcurl.so.4`, and is the only ELF
  file in it that names libcurl, and `gfxtest` names `libpci.so.3` and `libva.so.2`.
- The prototype named curl, pciutils and `libva.out` as run-time dependencies, so auto-patchelf
  put their `lib` folders at the front of the run paths of its four dynamic executables,
  `vimma`, `vimma-bin`, `pingsender` and `gfxtest`, and of no library. curl's entry was its
  `bin` output's `lib`, which does not exist: of every run-path folder of every ELF file in the
  package, it is the only one missing, on those four files. `libcurl.so.4`, in curl's `out`,
  reached the prototype only through the wrapper's `LD_LIBRARY_PATH`. `pingsender` sends
  Firefox's telemetry pings, and nothing in Vimma uploads them
  (`src/browser/branding/vimma/pref/firefox-branding.js:64-68`), so the gap is not expected to
  show (**not checked**).
- On a laptop with an Intel Core i5-1235U (10 cores, 12 threads), 15 GiB of memory and an NVMe disk,
  under NixOS 26.11 and Nix 2.35.6, with every input already in its store, a fresh build of the
  prototype (`nix-build --no-out-link` of a derivation changed by one attribute) took 13 s, 3.4 s of
  it unpacking the tarball, and the prototype's smoke test, without its screenshots, which starts
  Vimma twice under Xvfb and runs `vimma-ctl` and `vimma-open`, took 14 s. Against an empty store,
  `nix-build --dry-run` lists 422 store paths to fetch from `cache.nixos.org` for the package and
  the smoke test's Xvfb, D-Bus, `desktop-file-utils` and `patchelf`: 327.7 MiB to download, 1.3 GiB
  unpacked. Nix 2.35.6's installer fetches `nix-2.35.6-x86_64-linux.tar.xz`, 26 MiB
  (27,377,140 bytes), and the 0.1.28 tarball 85 MiB (89,533,208 bytes). In 0.1.28's release run (run
  47638586974), the `release` artifact (about 370 MiB: the tarball, the AppImage, the `.deb`, the
  `.rpm` and the SBOM) took 5 s to download in `sign`, 27 s in `packages` and 28 s in `publish`. How
  long the installer and the fetch take on GitHub's runners is **not checked**.
- **Not checked:** Make Default on NixOS (Firefox's GNOME shell service matching the entry's
  absolute `vimma-open`), and across an update; a cold start through `vimma-open` with no Vimma
  running; `:restart` after an update; a Wayland session (the test ran on X11 under Xvfb); H.264
  or Widevine playback with `ffmpeg_9`; a rollback to an older generation; and the element name
  of a `github:` reference, run against GitHub.

### Vimma facts the design depends on

- `tools/package/package.ts`: `desktopEntry()` writes the entry every package installs, and
  refuses a launcher that is not an absolute path of `[A-Za-z0-9._/-]` (lines 303-316): Firefox's
  GNOME shell service finds its own entry by comparing the `Exec` program with
  `MOZ_APP_LAUNCHER`, so only an absolute `Exec` makes Make Default set this entry rather than a
  `userapp-` one of its own (#855). The desktop file ID is application.ini's `RemotingName`,
  `vimma-vimma`; `MIME_TYPES` and `DESKTOP_ACTIONS` hold the entry's types and actions, and
  `packageMarker()` the `is-packaged-app` line. The AppImage's `appRun()` sets
  `MOZ_LEGACY_PROFILES=1`, because its mount path changes on every start
  ([m6-packaging](m6-packaging.md), "AppImage specifics").
- `src/browser/base/content/vimma/services/AppLauncher.sys.mjs`, `start()` (lines 552-588):
  when `vimma-open` is in the directory of the running binary (`XREExeF`), Vimma gives Firefox's
  shell service that absolute path as `MOZ_APP_LAUNCHER`, replacing any value it inherited. For
  a Nix install, `MOZ_APP_LAUNCHER`, like the entry's `Exec`, is therefore a store path that
  changes with every update, where wrapFirefox uses bare names that `PATH` resolves
  (wrapper.nix:234 and 329-331).
- `is-packaged-app` turns Firefox's updater off without a policy, so no "managed by your
  organization" banner shows ([m6a-updater](m6a-updater.md), "How Firefox finds, checks and
  applies an update"; [m6-packaging](m6-packaging.md), "Arch Linux without the AUR", decision
  4). The `DisableAppUpdate` policy was rejected for Vimma, because it locks the setting and
  shows that banner ([m0-updater](m0-updater.md)).
- `packages/vimma-core/src/updates/updates.ts`: `installTypeFrom()` gives `packaged` for a
  marker it does not know, and `updateSteps()` then says "Update Vimma with the tool you
  installed it with, or from the release page." `INSTALL_TYPES` in
  `src/browser/base/content/vimma/about/about.mts` names each type on about:vimma, and
  `tools/package/install-type.ts` prints the type an installed directory gets.
  `announcement()` in `update-notices.ts` names a command in the one-time message only for the
  Flatpak (lines 86-89), and `restartPlan()` in `packages/vimma-core/src/updates/restart.ts`
  gives every install type but the AppImage Firefox's own restart, which "restarts, into the
  version already running" (lines 33-47).
- `tools/package/cask.ts` refuses a repository that is not `owner/name`, since it places it in
  the cask's text (`refuses repo %j` in `tools/package/test/cask.test.ts`).
- A `config.toml` that is a link into the Nix store is read, and polled by its content
  ([m5-config-load](m5-config-load.md), since #1474); `:route add` refuses a read-only one with
  the lines to add by hand ([routes-file](routes-file.md), decision 7).
- `docs/guide.md`, "FAQ and troubleshooting": a build refuses a profile that a newer build has
  used, and `--allow-downgrade` starts it anyway.
- The Actions cache is kept per ref. A run can restore the caches created on its own ref, on the
  default branch and, for a pull request, on its base and head branches, and no run can restore
  those created for another tag (GitHub's documentation, [Restrictions for accessing a
  cache](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache)).
  Only runs that `push`, `workflow_dispatch`, `repository_dispatch`, `delete`, `registry_package`,
  `page_build` or `schedule` start "can create or overwrite caches in the default branch's scope"
  ([Cache access for low-trust workflow
  triggers](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#cache-access-for-low-trust-workflow-triggers)).
  A `release` event's run has the release's tag as its ref, and a `workflow_dispatch` run the branch
  or tag it was started on ([Events that trigger
  workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)).
  `release.yml` runs by `workflow_dispatch`, and its jobs only on `main`'s ref. `cache: npm`
  restores npm's cache in `ci.yml` (lines 77 and 125), `e2e.yml` (194 and 537), `fuzz.yml` (54),
  `mutation.yml` (58), `pkgbuild.yml` (143) and `sites.yml` (51), in runs on `main` and on pull
  requests, which also restore `main`'s caches; `claude.yml` turns that cache off (lines 122-123)
  because its job runs in `main`'s cache scope (docs/security/14-build-and-release-supply-chain.md,
  B23). The CodeQL action that `codeql.yml`'s `analyze` job runs, `github/codeql-action/init` at
  915412ff (v4.39.5), keeps caches of its own: it saves the extractor's TRAP caches only on the
  default branch (`uploadTrapCaches` in `src/trap-caching.ts`), and a pull request's run restores
  `main`'s TRAP caches when overlay analysis is off, and `main`'s overlay-base database when it is
  on (`src/overlay/caching.ts`).
- Every run on a release's tag shares that tag's cache scope. A published release runs the release
  event's jobs of `aur.yml`, `flatpak.yml`, `homebrew.yml`, `site-dispatch.yml` and
  `update-publish.yml` on its tag, and their re-runs run there too: `aur.yml`'s `aur` job, which
  holds `AUR_SSH_KEY` in the `aur` environment, whose deployment refs are `main` and `v*` tags;
  `flatpak.yml`'s `release` job; the `start` jobs of the other three; and the `failure` jobs that
  follow a failed job. None of these jobs restores an Actions cache: none runs `actions/cache`; of
  them, only `flatpak.yml`'s `release` job runs `setup-node`, without `cache:`, and `setup-node`
  caches nothing by itself while `package.json` names npm in neither `packageManager` nor
  `devEngines.packageManager` (`tools/test/runner-node.test.ts`); and `sigstore/cosign-installer` at
  881c63bd, which `aur` and that job run, is a composite action of shell steps, none of which
  touches the cache.
- Any workflow with a `workflow_dispatch` trigger can also be started on a tag. A dispatch on a tag
  can start jobs in 15 workflows, none of them on the release path: `ci.yml`, `codeql.yml`,
  `e2e.yml`, `fuzz.yml`, `macos.yml`, `mutation.yml`, `patch-audit.yml`, `pkgbuild.yml`,
  `release-please.yml`, `semgrep.yml`, `sites.yml`, `spec-status.yml`, `update-rehearsal.yml`,
  `upstream-beta.yml` and `upstream.yml`, whose jobs have either no condition on the ref or one that
  a tag passes; every other job that `workflow_dispatch` can start requires `main`'s ref. On a tag's
  ref, the jobs of `ci.yml`, `e2e.yml`, `fuzz.yml`, `mutation.yml`, `pkgbuild.yml` and `sites.yml`
  that restore `cache: npm` restore it in the tag's scope, and so do `upstream.yml` and
  `upstream-beta.yml` through `e2e.yml`, which they call. `codeql.yml`'s `analyze` restores a TRAP
  cache there: on a ref that is neither the default branch nor a pull request, the CodeQL action at
  915412ff turns overlay analysis off (`checkOverlayEnablement` in `src/config-utils.ts`), so TRAP
  caching is on by default on GitHub's runners (`isTrapCachingEnabled`, in the same file), and it
  restores, for `javascript-typescript`, whose extractor declares a TRAP cache
  (`javascript/resources/codeql-extractor.yml` at `codeql-cli/v2.27.6`, the CLI the action bundles),
  any cache whose key has the TRAP cache's prefix (`downloadTrapCaches`).

## Design

### Distribution

1. **A binary package of the release tarball.** The package repackages
   `vimma-X.Y.Z-linux-x86_64.tar.xz`, the tarball `release.yml` built and signed, for the Nix
   store, as nixpkgs repackages Mozilla's and Floorp's tarballs for `firefox-bin` and
   `floorp-bin`, so that Nix users run the binaries every other package carries. Each install
   downloads the tarball, about 85 MiB (89,533,208 bytes for 0.1.28), and the run-time libraries
   from nixpkgs' binary cache, and runs auto-patchelf locally over an output of about 333 MiB,
   since the project runs no binary cache of its own. It is x86_64-linux only, because that is
   the one Linux build a release carries. Rejected: building from source, because every user
   would compile Firefox, about 40 minutes and 35 GB of disk on a 16-thread machine
   (docs/guide.md, "Release files"), unless the project ran a binary cache, which it does not.
2. **A repository of its own, `vimma-browser/nix`,** holding a flake and a `default.nix` for
   configurations without flakes, so that each release reaches Nix users by a push the release
   workflows make, with no change to this repository. The name gives the shortest reference,
   `github:vimma-browser/nix#vimma`, and the organisation already says whose it is. The bare
   `nix profile add github:vimma-browser/nix`, without `#vimma`, names the profile element `nix`,
   which says nothing of what it holds and becomes `nix-1` beside another `nix` element; but every
   command the project publishes names `#vimma`, which gives the element `vimma` under any
   repository name (decision 8), so only a form the project does not publish differs, and the
   shorter reference is the one users type. Rejected: `vimma-browser/vimma-nix` and
   `vimma-browser/nix-vimma`, because they are longer in every command and improve only the bare
   form's element name (`vimma-nix`, `nix-vimma`); the second is a tool-first name like the
   tap's, which Homebrew requires and Nix does not. Rejected: a flake in this repository, because
   each release would then need a pull request here that the project's rules hold back:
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
     `git archive` of `main` is about 25 MiB as a `tar.gz` (56 MiB as a tar), and `main` had 867
     commits in the 30 days to 2026-12-07 00:00 UTC
     (`git rev-list --count --since=2026-11-07T00:00:00Z --until=2026-12-07T00:00:00Z origin/main`),
     so a user following it would download it again at almost every lock update. Its own
     `flake.lock` would need updates through the same gate, and Dependabot covers npm, cargo,
     rust-toolchain and GitHub Actions only (`.github/dependabot.yml`).
3. **Generated here, distributed there.** `tools/package/nix.ts`, beside
   `tools/package/cask.ts`, renders the package from the constants the other packages use:
   `desktopEntry()`, with the MIME types and desktop actions it holds, and `packageMarker()`
   (`tools/package/package.ts`). Vitest tests it. `release.yml`'s `package` job writes it as the
   release asset `vimma.nix`, as the macOS jobs write `vimma.rb` for Homebrew, and lists it in
   `SHA256SUMS`; the `sign` job gives it a cosign bundle, as it does every `dist/vimma*` file.
   `nix.yml` pushes it to the Nix repository as `package.nix` when the release is published, as
   `homebrew.yml` pushes the cask to the tap. Reason: the logic and the tests that catch its
   drift stay with the code they follow, and the Nix repository only distributes a file that the
   signed release contains, so anyone can check its `package.nix` against `SHA256SUMS` and the
   cosign bundles.

### The package

4. **Vimma's own wrapper, not nixpkgs' `wrapFirefox`,** because wrapFirefox's desktop item starts
   the browser by its bare name (wrapper.nix:234) and so skips `vimma-open`, while app routes
   and the default-browser check depend on the entry's `Exec` being the absolute `vimma-open`
   path (#855). wrapFirefox also always writes `distribution/policies.json` and an autoconfig
   `mozilla.cfg`, files Firefox reads to change its behaviour that no other Vimma package ships;
   it sets `MOZ_APP_LAUNCHER` to a bare name, which Vimma sets itself; and it would choose FFmpeg
   by Vimma's version rather than Firefox's (Research). The package takes wrapFirefox's list of
   run-time libraries and the rest of its environment, as decision 5 lists them, and nothing
   else from it.
5. **The package, as the prototype builds it, with these changes:** each run-time dependency
   named by the output that holds its library; FFmpeg chosen when the expression is evaluated;
   the wrapper's environment brought in line with wrapFirefox's for firefox-bin
   (libcanberra-gtk3 added to `LD_LIBRARY_PATH` and adwaita-icon-theme to `XDG_DATA_DIRS`, with
   curl, pipewire and alsa-lib left to the run paths); the updater's icon removed; and
   `vimma-open` embedded rather than downloaded.
   - **ELF patching,** as firefox-bin does it: `autoPatchelfHook` with `patchelfUnstable` and
     `--no-clobber-old-sections`, because Firefox's binaries process their relocations from a
     fixed offset (relrhack); alsa-lib, which `libxul.so` links, among the build inputs; curl,
     pciutils and libva as run-time dependencies, which auto-patchelf adds to the run path of
     every dynamic executable and of no library (Research), so that `pingsender` finds libcurl
     and `gfxtest` libpci and libva; and pipewire appended to every run path. Each run-time
     dependency is named with `lib.getLib`, where firefox-bin writes a bare `curl` and
     `libva.out`, because `lib.getLib` names the output that holds the library whatever the
     package's first output is: a bare `curl` names its `bin` output, whose `lib` folder does not
     exist, which left the prototype's `pingsender` with libcurl only through `LD_LIBRARY_PATH`
     (Research). The smoke test checks that every run-path folder exists.
   - **The wrapper's environment** (`bin/vimma`), exactly: `LD_LIBRARY_PATH` with wrapFirefox's
     libraries as it wraps firefox-bin (udev, libva, libgbm, libnotify, libdbusmenu-gtk3,
     libxscrnsaver, cups, pciutils, vulkan-loader, speechd-minimal, FFmpeg, libkrb5, libglvnd,
     libpulseaudio, libcanberra-gtk3); `GTK_PATH` with libcanberra-gtk3's GTK modules; xdg-utils
     at the end of `PATH`; `MOZ_LEGACY_PROFILES=1`; `MOZ_ENABLE_WAYLAND=1` as a default;
     wrapGAppsHook3's `gappsWrapperArgs` (`GDK_PIXBUF_MODULE_FILE`, `GIO_EXTRA_MODULES`,
     `XDG_DATA_DIRS`); and adwaita-icon-theme's `share` at the end of `XDG_DATA_DIRS`. These are
     libraries Firefox loads with `dlopen`, which `libxul.so`'s run path does not name. pipewire
     and alsa-lib are not on `LD_LIBRARY_PATH`, as wrapFirefox leaves them off for firefox-bin,
     because `libxul.so`'s run path already holds both (Research); nor is curl, which wrapFirefox
     does not list either, because only `pingsender` loads it, through its run path. The wrapper
     sets neither `MOZ_APP_LAUNCHER` nor wrapFirefox's own `bin` on `PATH`, which both serve
     wrapFirefox's bare launcher name, because Vimma sets `MOZ_APP_LAUNCHER` to the absolute
     `vimma-open` beside its binary (`AppLauncher`, Research).
   - **FFmpeg is chosen when the expression is evaluated.** `package.nix` takes, as optional
     arguments that default to `null`, every `ffmpeg_N` attribute of nixpkgs whose libavcodec
     major the release's `libxul.so` names, newest first, and uses the first one the user's
     nixpkgs has. For 0.1.28, whose `libxul.so` names libavcodec 53 to 63, they are `ffmpeg_9`,
     `ffmpeg_8`, `ffmpeg_7`, `ffmpeg_6` and `ffmpeg_4` (libavcodec 63, 62, 61, 60 and 58), the
     ones nixpkgs 26.11 has (Research). `nix.ts` keeps that list per Firefox version, as
     wrapFirefox keeps its tiers (lines 87-92), so a Firefox bump that adds a libavcodec major
     adds an attribute in front. Reason: evaluation takes the newest one present, so a nixpkgs
     without the newest major, an older one included, still finds a supported one, while a
     required argument would stop every evaluation on a nixpkgs that lacks it. With none of them
     present, evaluation stops with a message naming them, rather than installing a Vimma that
     cannot play H.264, AAC or MP3, the formats Vimma's `PKGBUILD` names FFmpeg for
     (`AUR_OPTDEPENDS`). An attribute whose libavcodec major Firefox does not name is never on
     the list, because Firefox loads libavcodec only by the names it holds (wrapper.nix:87-89);
     an older major on the list loads as the newest does, since `libxul.so` names each (playback
     **not checked**). nixpkgs' `ffmpeg` alias is never used, since it moves on its own.
   - **`vimma-ctl` is put back** byte for byte from the tarball once auto-patchelf has run,
     because auto-patchelf patches a static-pie binary as a library and the patched `vimma-ctl`
     segfaults (Research). The package sets `dontAutoPatchelf` and calls `autoPatchelf` in its
     own `postFixup`, so that the restore comes after it.
   - **`MOZ_LEGACY_PROFILES=1`,** because each update is a new store path and Firefox keys
     dedicated profiles by install path, so without it every update would start on a new, empty
     profile; the AppImage sets it for the same reason.
   - **`vimma-open`:** the release's script is installed as `libexec/vimma-open`, and
     `lib/vimma/vimma-open`, next to the binary, is a wrapper that sets
     `VIMMA_BIN=$out/bin/vimma` and runs it, because Vimma names the `vimma-open` beside its
     binary as Firefox's launcher (`AppLauncher`, Research), and without `VIMMA_BIN` the script
     would start the bare binary without the wrapper's environment. `bin/vimma-open` links to the
     wrapper.
   - **The desktop entry** is `share/applications/vimma-vimma.desktop`, with `Exec` the absolute
     store path of `lib/vimma/vimma-open`, so that Make Default finds this entry as it finds the
     `.deb`'s. Its text is the one `desktopEntry()` gives for a placeholder launcher,
     `/vimma-nix-out/lib/vimma/vimma-open`, and the build replaces `/vimma-nix-out` with the
     store path (`substituteInPlace --replace-fail`), because `desktopEntry()` refuses the `$` of
     `$out` (`tools/package/package.ts:303-316`), and the replacement fails the build if the
     placeholder is missing.
   - **The marker** `lib/vimma/is-packaged-app` reads `vimma-package=nix`, which turns
     Firefox's updater off without a `policies.json`, so that no "managed by your organization"
     banner shows ([m0-updater](m0-updater.md)), and tells Vimma's update check how Vimma was
     installed (decision 7).
   - **No updater files:** `updater`, `icons/updater.png`, `updater.ini` and
     `update-settings.ini` are removed, as floorp-bin removes them, since the store is read-only
     and an update replaces the whole package.
   - **Icons:** the tarball's 16 to 128 px icons go into the hicolor theme, as the `PKGBUILD`
     installs them, so that the package downloads nothing else; a menu that asks for 256 px
     scales the 128 px one.
   - **`vimma-open` is embedded** in the expression from the release commit's
     `tools/package/vimma-open.sh`, as the `PKGBUILD` writes it inline, so that the package
     downloads only the tarball and its `vimma-open` always matches the release. It is written as
     a Nix indented string, escaped in one pass, left to right: `''` becomes `'''`; `${` becomes
     `''${`; and a `'` right before `${`, or at the end of the text, becomes `''\'`. Two rules
     keep Nix's indentation handling from changing the text: the first space of the first line
     that begins with a space becomes `''\ `, so that Nix strips only the expression's own
     indentation, even from a text of only spaces and newlines; and a last line of only spaces,
     with no newline after it, begins with `''\ ` (the first rule's, when it is that line), so
     that Nix keeps it (Research). Only the first applies to `vimma-open.sh`, at its first
     indented line, line 43; the script ends with a newline. With these rules, and the same
     indentation on every line, Nix strips exactly the indentation the expression adds, so a
     text comes back as it was written; each of the 7,163 texts tried did (Research). `nix.ts`
     refuses a text with a NUL byte, because `vimma-open.sh` is a shell script and the desktop
     entry a text file, in which a NUL byte is a fault to stop on, not text to carry; Nix itself
     refuses a NUL byte written as itself but keeps one written after `''\` (Research). No other
     text is refused, so an edit to `vimma-open.sh` cannot otherwise block a release. Vitest
     covers each rule and their order, and the smoke test's comparison of the installed script
     with `tools/package/vimma-open.sh` checks the round trip through Nix itself. The desktop
     entry's text is written the same way. Rejected: fetching it from the tag on
     `raw.githubusercontent.com`, as the prototype did, because the package would then depend on
     the repository's layout at that tag, the reason [m6-packaging](m6-packaging.md) gives for
     the `PKGBUILD` ("Arch Linux without the AUR", decision 2), and on a second download.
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
   `InstallType` type in `packages/vimma-core/src/updates/updates.ts`); about:vimma names it
   "Nix" (`INSTALL_TYPES` in `src/browser/base/content/vimma/about/about.mts`), and
   `updateSteps()` gives its steps as fixed text with no download and no part taken from the
   manifest.
   - **`:update` names both routes and one command.** Its text says to update the flake input or
     channel that provides Vimma and rebuild, or to upgrade the profile element `vimma` (or the
     name `nix profile list` shows), and then to quit Vimma and start it again; its one command
     is `nix profile upgrade vimma`. Every route runs the same store path, so Vimma cannot tell a
     `nix profile` install from a NixOS or Home Manager configuration. The command is the same
     for everyone who installed with the published command (the element is `vimma`, Research),
     while a configuration's input name and rebuild command are the user's own, so the text has
     words for those and a configuration user reads past one command that is not theirs. The
     steps have the shape of Homebrew's, a text and one command. The element name was read from
     Nix's source and seen with a local flake; the implementing pull request confirms it against
     the real repository. Rejected: the text alone, because there is then nothing to copy, and
     the one-time message's "`:update` shows the command" would point at none; a command for
     every route (`nix flake update vimma && sudo nixos-rebuild switch`, `home-manager switch`,
     `nix profile upgrade vimma`), because it guesses the input's name and the rebuild command.
   - **`:restart` is unchanged, and the docs say to quit and start.** `:restart` restarts
     through Firefox, which runs the binary already running, so after an update Vimma comes back
     on the old generation (behaviour 8). `:update`'s text, the guide's Nix rows and limits.md
     say that a Nix update needs Vimma quit and started again, and nothing else changes, because
     Nix users already quit and start every other program after a switch, and Vimma keeps one
     restart path for every package but the AppImage; the cost is a `:restart` that looks as if
     it should update and does not. Rejected: a `:restart` that quits and starts the `vimma` its
     environment finds, as the AppImage's restart starts its own file again, because it would
     run whatever `PATH` or a profile's link names, which are the user's and which Vimma cannot
     tell is the binary the user means, and a profile install and a system install can both be
     present.

   The status bar's one-time message keeps `· :update shows the command`, because no one command
   fits every Nix install, unlike the Flatpak's, which the message names ([flatpak](flatpak.md),
   decision 10). Vimma never changes a file of a Nix install, since the store is read-only and
   the user's configuration decides what is installed. Rejected: no notice, because nothing else
   tells a user of a release before they update their lock; the generic `packaged` steps, because
   they say nothing about Nix.

### Publishing

8. **The Nix repository's contents.** It holds:
   - `flake.nix`, with the outputs `packages.x86_64-linux.vimma`,
     `packages.x86_64-linux.default` and `overlays.default` (which adds `vimma`), and nixpkgs as
     its one input;
   - `default.nix`, `{ pkgs ? import <nixpkgs> { } }: pkgs.callPackage ./package.nix { }`, for
     configurations without flakes, which bring their own nixpkgs;
   - `package.nix`, which each release's push replaces and nobody edits there by hand;
   - `flake.lock`, whose nixpkgs revision supplies the run-time libraries of every flake user
     who does not bring their own nixpkgs (decision 12);
   - a README with the install routes; and
   - a check workflow that, on each push and pull request, builds the package through the flake
     and through `default.nix`, and runs `tools/package/nix-smoke.sh` from this repository, so
     that one script checks the package in both repositories. It checks out that script and
     `tools/package/vimma-open.sh` alone (a sparse checkout) at the commit the release was built
     from, which `package.nix` records, rather than by the tag's name, because a tag ruleset
     that stops a release tag from moving is recommended, not required
     (docs/runbook/ci-release-packages.md, "Release packages", step 10). Until the first
     release's push, the repository has no `package.nix`, and the check says so and passes.

   The check builds against the locked nixpkgs, the current NixOS stable branch (`nixos-26.11` now)
   and `nixos-unstable`, because users who make the flake follow their own nixpkgs bring theirs, and
   attribute names move between nixpkgs releases. Every command the project publishes, in the guide,
   the README, vimma.dev and the Nix repository's README, names `#vimma`, because Nix names a
   profile element after the last attribute, so the element is `vimma` whatever the repository is
   called, while the bare reference names it after the repository (Research). The repository's
   ruleset matches the tap's: no deletion or force push, changes by pull request only, with no
   approval required, and deploy keys bypassing it, so that only the release push and the lock
   refresh (decision 12) change what Nix users install without a pull request; the bypass covers
   every deploy key of the repository, not one of them (Security and privacy). Its Actions settings
   match the tap's too: actions pinned by full commit SHA, and a person's approval for a fork's
   workflow runs (docs/runbook/ci-release-packages.md, "Release packages", step 7). No workflow
   there restores anything from the Actions cache, because its check runs the Nix closure on its
   `main`, in the cache scope of every other run there, and the lock refresh's push job holds a key.
   Its files other than `package.nix` and `flake.lock` change by pull request there, the first of
   them before `NIX_RELEASE_ENABLED` is set (Delivery).

   (Since changed: the Nix repository's check also takes `tools/package/install-nix.sh` and
   `tools/package/nixpkgs.json` in its sparse checkout, reads the stable branch from that commit's
   `nixpkgs.json` rather than naming it, so that a new NixOS release needs no edit there, and
   first checks that the commit `package.nix` records is on this repository's `main`, because
   GitHub serves a fork's commits through the parent repository too. Nix gets the job's read-only
   token, through `NIX_CONFIG`'s `access-tokens`, only in the step that resolves a branch, because
   GitHub's API answered an unauthenticated runner with HTTP 403. Only a pull request's older run
   of the check is cancelled, so that a lock push cannot cancel the check of a release push. Its
   Actions settings also make the default token read-only and keep Actions from approving pull
   requests, and secret scanning and push protection are on, as defaults that cost nothing there.)

9. **`nix.yml` pushes the package, as `homebrew.yml` pushes the cask**
   (docs/security/14-build-and-release-supply-chain.md, B11):
   - **`check`** (decision 13) builds the published release's `vimma.nix` against the pinned nixpkgs
     and runs the smoke test before `start` runs, which `needs:` it. It runs only on the tag's ref:
     in the published release's run, and in a dispatch started on the tag, the runbook's retry, in
     which `start` then runs too. It holds `contents: read` alone, with no OIDC token, no
     environment and no secret, and, as `start` does, builds nothing and says so in a notice for a
     release without `vimma.nix`. It gives the SHA-256 of the `vimma.nix` it checked as a job
     output.
   - **`start`**, run by a published release (`released`, never a pre-release) and by a dispatch on
     the tag, holds only `actions: write` and `contents: read`, no environment and no secret, runs
     no repository code, and starts `main`'s copy of `nix.yml` for the tag once the release's
     metadata lists `vimma.nix`, because a release event runs the tag's copy of the workflow, which
     anyone with write access can edit on a tag of their own (B11). A release without `vimma.nix`
     starts nothing and says so in a notice, as every release-metadata check does
     (`tools/test/release-asset-checks.test.ts`), because a release built while
     `NIX_RELEASE_ENABLED` is `true` always has it: the `package` job writes it before `sign`, and
     `publish` uploads the Linux files only to a draft unless a re-run sets `replace_published`. A
     release without it was built before the gate opened, and the next release brings the package.
     `start` takes from `check` only its result and that SHA-256, which it passes to `main`'s copy
     as an input once it has checked its form, and its tag comes from the release event or the
     dispatch's `tag` input, never from `check`. When the release lists `vimma.nix` but `check` gave
     no SHA-256, `start` fails rather than start a push without one.
   - **The push job** runs only by `workflow_dispatch` from `main`, in a `nix` environment whose
     only deployment policy is the branch `main` and which holds a write deploy key of the Nix
     repository alone, as the `homebrew` environment holds the tap's (B11). `GITHUB_TOKEN` cannot
     write to another repository, so the push needs a stored credential, and a deploy key is the
     one chosen because it reaches that one repository's git contents and nothing else, belongs to
     no person's account, and gets the setup, the runbook steps and the review the tap's key
     already has. It has no GitHub token, runs no repository code and no Nix, and restores no
     Actions cache. It takes `vimma.nix` from the release's public download URL, which answers 404
     for a draft; checks it against `SHA256SUMS` and, with signing on, `SHA256SUMS` against
     `IDENTITY_REGEXP` with cosign; refuses a `vimma.nix` whose
     SHA-256 is not the one `start` passed on from `check`, when it passed one; checks the version
     in `vimma.nix` against the tag; never replaces a newer package with an older one; and pushes
     only `package.nix`, over SSH with github.com's host key pinned, never with `--force`. When the
     Nix repository's `main` has moved since its clone, as the lock refresh (decision 12) can move
     it, the job fetches, rebases its one-file commit and pushes again, once, since the two
     writers change different files; otherwise it fails.
   - **`failure`**, holding only `issues: write`, opens or comments on the `release-failure` issue
     when `start`, the push or `check` fails, so that a failed push never leaves the Nix repository
     on an older release unnoticed. It reports a
     failed `check` or `start` in a dispatch on the tag, the runbook's retry, as it does in the
     release event's run, so its condition takes in the tag's ref beside the release event and
     `main`, the two that `homebrew.yml`'s takes; and the issue's re-run line is
     `gh workflow run nix.yml --ref vX.Y.Z -f tag=vX.Y.Z`, so that the retry runs the check.
   - **Values in the hand-off:** in every job of `nix.yml`, `check`, `start` and the push job among
     them, the tag, `check`'s SHA-256, and every other event value reach the shell only
     through `env`, never written into a `run:` script, and each one's form is checked before any
     other use, as `key-guard.yml` (B1), `flatpak.yml` (B12) and `site-dispatch.yml` (B15) pass
     theirs, because a value written into a script becomes part of the script before the shell reads
     it.
   - **The gate:** every Nix release step, `vimma.nix` in `release.yml` included, stays off
     until the repository variable `NIX_RELEASE_ENABLED` is `true`, as `MACOS_RELEASE_ENABLED`
     gates the macOS jobs and Homebrew, so that `main` stays releasable while the pieces land.
     Without the key, the push job is skipped with a notice. The pull-request check of decision
     13 is not gated, as `pkgbuild.yml`'s checks read no repository variable, so that a change to
     `nix.ts` is tested before the gate opens.

   Rejected: a step in `release.yml`, because it would put the key in the build's workflow and
   push before the release is published; rendering the package in `nix.yml`, because the job
   that holds the key would then run repository code; a fine-grained personal token limited to
   the Nix repository's contents in place of the deploy key, because it is tied to one person's
   account, and the project keeps personal tokens out of its workflows where it can (B15),
   although such a token, without the "Workflows" permission, could not change workflow files as
   a deploy key can; a GitHub App with write access to that repository's contents, because, although
   `site-dispatch.yml` already uses an app (B15), the tap's push uses a deploy key, and the Nix
   push follows the tap so that both package pushes share one setup, one runbook and one review;
   the app's short-lived tokens, and a ruleset bypass that could name the app alone, do not
   outweigh a second model for the same job.

10. **nixpkgs is not part of this spec.** A maintainer may submit Vimma to nixpkgs later, by
    hand, because nixpkgs requires a responsible person in the loop who reviews each
    contribution before it is submitted (`N/CONTRIBUTING.md:916`, "Automation/AI policy"). A
    workflow could carry the disclosure that policy asks for, but not that person, so each
    release would wait on someone, the cost decision 2 rejects for a flake in this repository.
11. **Out of scope**, each for a reason of its own:
    - **NixOS and Home Manager modules,** a later spec, because a `config.toml` linked from the
      Nix store already works ([m5-config-load](m5-config-load.md),
      [routes-file](routes-file.md)), so a module adds convenience, not a capability.
    - **aarch64-linux,** because no Linux aarch64 build of Vimma exists.
    - **macOS through Nix,** because the Homebrew cask serves macOS
      ([macos-homebrew](macos-homebrew.md)).
    - **A development shell for contributors on NixOS,** a separate item, because it changes with
      the code, not with releases.

### The lock refresh and the check before the push

12. **A weekly workflow in the Nix repository keeps `flake.lock` current, with a deploy key of its
    own.** For flake users who do not override nixpkgs, the run-time libraries (FFmpeg, GTK, curl
    and the rest) come from the revision the lock pins, so a stale lock means stale libraries. The
    nixpkgs input follows `nixos-unstable`, the branch the check builds against besides the lock
    and the stable branch, so that the lock moves to what nixpkgs ships now and needs no edit at
    each NixOS release; following a release branch would change less often, but its name would
    need an edit every six months. Each week the workflow updates the lock, builds the package and
    runs the smoke test, and a job of its own pushes only when both pass. That job holds a second
    write deploy key of the Nix repository, in an environment of that repository limited to
    `main`, and runs neither Nix nor the script. It pushes only when the commit changes
    `flake.lock` alone, the nixpkgs input's owner, repository and ref are unchanged, and the new
    revision is on that ref. It and the release push each change their own file, so a push that
    finds `main` moved fetches, rebases and pushes again, once, and otherwise fails to an issue in
    the Nix repository. Reason: the libraries, FFmpeg and GTK among them, get their security fixes
    every week whatever Vimma's release cadence, and the key that pushes releases never runs Nix;
    the cost is a second writer to `main` and a second long-lived key to keep (Security and
    privacy). Rejected: the release push also updating the lock, because the job that holds the
    release key would then run Nix, and the libraries would move only with Vimma's releases; no
    refresh, with the guide telling users to set `inputs.nixpkgs.follows` or
    `--override-input nixpkgs nixpkgs`, because every flake user who does not would run stale
    libraries.

    (Since changed: the lock refresh runs three jobs. `update` runs Nix with a read-only token and
    no key. `verify`, with no key either, takes nothing from `update`: it reads the release commit
    itself, resolves `nixos-unstable` with `nix flake prefetch`, which evaluates nothing, and gives
    the revision, its `narHash` and its `lastModified`. `push` writes the lock from `main`'s lock
    and `verify`'s values, and pushes only when that equals the lock `update` tested. Beyond the
    input's owner, repository and ref, it checks that only the nixpkgs node's `rev`, `narHash` and
    `lastModified` change, that `lastModified` does not go back, and, through GitHub's compare API,
    that the new revision is newer than the old one and on `nixos-unstable`; its retry on a moved
    `main` refuses when `main`'s `flake.lock` itself moved. Reason: the job that holds the key
    pushes a lock it wrote from values it derived itself, not bytes from the job that ran a
    nixpkgs closure. A failed run opens or comments on a "flake.lock refresh failed" issue there.)

13. **The real tarball's package is built and tested in `nix.yml`'s `check` job, after the release
    is published and before the push.** `check` builds the published release's `vimma.nix` against
    the pinned nixpkgs, with Nix from its official installer pinned by SHA-256 the way
    `tools/package/fetch-appimagetool.sh` pins its tools, and runs the smoke test on the release
    tarball, both checked against `SHA256SUMS` first. Reason: it keeps a package that the real
    tarball breaks from Nix users, while Nix runs in no job of `release.yml`, in no run on
    `main`'s ref, whose cache other workflows restore, and in no job that holds a key, but only on
    a release's tag, whose cache scope sub-PR 3 keeps from every job that could restore it; and a
    failed check or an outage of Nix's hosts holds back only the Nix update.
    - **Where it runs.** `check` holds `contents: read` alone, with no OIDC token, no environment
      and no secret, so it never sees the deploy key. It runs only when `github.ref` is a tag: in
      the run a published release starts, whose ref is the release's tag, and in a
      `workflow_dispatch` started with `--ref` set to the tag, which the runbook's retry uses. A
      dispatch from a branch runs no Nix, because its run would be in that branch's cache scope. The
      cache entries `check` could write are scoped to the tag, and no run on `main` or on a pull
      request can restore them, since a run restores only the caches of its own ref, of the default
      branch and, for a pull request, of its base and head branches (GitHub's documentation,
      "Restrictions for accessing a cache"; Research). Every run on the same tag shares that scope:
      the release event's runs of `aur.yml`, whose `aur` job holds `AUR_SSH_KEY`, `flatpak.yml`,
      `homebrew.yml`, `site-dispatch.yml` and `update-publish.yml`, their re-runs, and any workflow
      dispatched on the tag (Research). None of the release event's jobs restores an Actions cache
      today, and this decision relies on that; but a dispatch on the tag can start jobs outside the
      release path in 15 workflows, and those of `ci.yml`, `e2e.yml`, `fuzz.yml`, `mutation.yml`,
      `pkgbuild.yml` and `sites.yml` restore `cache: npm` there, and `codeql.yml`'s `analyze`
      CodeQL's TRAP cache (Research). So sub-PR 3 keeps every job outside the release path off a
      tag's ref, behind a ref guard, because only the release path has a reason to run on a release
      tag, whose commit was already tested on `main`, and because a guard does not depend on knowing
      how each action uses the cache. The release path's jobs that can run on a tag use only actions
      on an allowlist of actions that touch no cache: `actions/checkout`,
      `sigstore/cosign-installer`, and `actions/setup-node` with `package-manager-cache: false` and
      no `cache:`. A test holds both, so that a new workflow that can run on a tag, or a new action
      that can use the cache, fails it. No job of `nix.yml` restores a cache.
    - **How the push waits for it.** The push runs from `main`'s copy of `nix.yml`, in a run that
      `start` dispatches (decision 9), so it cannot `needs:` a job of the release's run; `start`
      `needs: check` instead, and starts the push only once the check has passed, passing on the
      SHA-256 of the `vimma.nix` that `check` checked. The push refuses a `vimma.nix` with another
      SHA-256, so a `replace_published` run between the check and the push cannot get an unchecked
      package pushed. The push job takes nothing else from `check`: it downloads `vimma.nix` from
      the release itself and checks it against `SHA256SUMS`, and `SHA256SUMS` against its cosign
      bundle, as `homebrew.yml` checks the cask, and it runs no Nix. `check` runs from the tag's
      copy of `nix.yml`, as `start` does, so it stops a broken package, not someone with write
      access, whom the push job's own checks bound (B11). A dispatch of `main`'s copy without that
      SHA-256 pushes without a check, so the runbook's retry dispatches the tag instead.
    - **Trade-offs.** A package that the real tarball breaks is found only once the release is out
      in the other formats: Nix users stay on the previous version until a fixed release, and
      `nix.yml`'s `failure` job tells the maintainer on the `release-failure` issue. In return, a
      failed check or an outage of Nix's hosts holds back no other format, a security release
      included, and `release.yml` gains no job and no time. Nix users get each update one check
      later: about 5 minutes, with `timeout-minutes: 20`, four times that, because two of its steps
      fetch from Nix's hosts. The 5 minutes are an estimate from the figures in Research: on a
      laptop, one build of the prototype took 13 s and its smoke test 14 s, and the smoke script
      builds the package twice, at two store paths (behaviour 3); a fresh runner also installs Nix
      (a 26 MiB tarball) and fetches 328 MiB from `cache.nixos.org` and the 85 MiB release tarball.
      The time on GitHub's runners is **not checked**; sub-PR 2's pull-request check measures the
      installer and the fetch there. A retry on a tag runs that tag's copy of `check`, so a fix to
      `check` on `main` applies only from the next release, and an earlier tag can then be pushed
      only unchecked, by a dispatch of `main`'s copy.
    - **The pull-request check.** A second check builds a stub tarball's package and runs the smoke
      test on pull requests that touch `tools/package/`, as `pkgbuild.yml` does for the
      `PKGBUILD`, and no variable gates it (decision 9). Unlike `pkgbuild.yml`, which also runs on
      a push to `main` and by `workflow_dispatch`, it runs on `pull_request` only, because a run
      on `main`'s ref would run Nix in the cache scope that seven workflows restore (Research). No
      change reaches `main` without a pull request (decision 2), and what two merges combine,
      which no pull request's check saw because the ruleset does not require up-to-date branches
      (`pkgbuild.yml`'s `covered` job), is covered by `check` at release time.
    - **The nixpkgs pin.** The nixpkgs these checks build against, a revision of the current NixOS
      stable branch, is pinned in this repository by revision and hash in one small file,
      `tools/package/nixpkgs.json`, moved by hand to each new NixOS stable release, because the
      Nix repository's lock does not exist when sub-PR 2 lands; the pull-request check uses the
      same pin, so that a change here is checked against the stable release, and the Nix
      repository's check adds `nixos-unstable`. The installer's daemon builds as root, so the
      user-namespace limit that Ubuntu 24.04's AppArmor puts on unprivileged processes on
      GitHub's runners ([flatpak](flatpak.md), decision 9) is not expected to matter (**not
      checked**). The hosts `check` reaches join the "Reach" line of
      docs/security/14-build-and-release-supply-chain.md: nixpkgs' source on github.com, the
      installer on `releases.nixos.org`, and `cache.nixos.org`.
    - **Rejected: the check in `release.yml`'s `package` job,** with the same pinned installer,
      because the installer, a root daemon and a nixpkgs closure from `cache.nixos.org` would then
      run on the host that writes `dist/`, which `sign` signs, while `arch-smoke.sh` and
      `rpm-smoke.sh` run their package managers in containers pinned by digest, with `dist/`
      mounted read-only; because `package` can replace the run's artifacts, as every job can,
      before the jobs of the package key and the update key download what they sign; and because
      it would run on `main`'s ref, in `main`'s cache scope. The same job with a third-party
      installer action pinned by commit SHA is rejected for those reasons and because it adds one
      more action to this repository's supply chain. With Nix from the `nixos/nix` container image
      pinned by digest and `dist/` mounted read-only, it is rejected because Nix's sandbox inside
      a container needs the sandbox off or `--privileged`, as `flatpak-smoke.sh`'s container has,
      and a privileged container can reach the host's devices and mounts, so the read-only mount
      would no longer protect `dist/` (**not checked**).
    - **Rejected: only the Nix repository's check, after the push,** because a broken generator
      would reach users first.
    - **Rejected: a job of its own in `release.yml`, between `mar` and `sign`,** with a token that
      only reads, for three reasons. Every release, a security release for the other formats
      included, would wait on the Nix build and on Nix's hosts. Any job of a run can replace an
      artifact (`release.yml`, at `macos-build`'s `manifest_sha256` output), so every job that
      downloads an artifact after the Nix job has started, which are `sign`, `publish` and the
      macOS jobs, would have to check each artifact against an output of the job that wrote it,
      as `macos-notarise` checks `manifest_sha256`, which widens the change well beyond the Nix
      job. And `release.yml` runs on `main`'s ref, started by `workflow_dispatch`, one of the
      triggers whose runs "can create or overwrite caches in the default branch's scope" (GitHub's
      documentation, "Cache access for low-trust workflow triggers"; Research), so the Nix job
      could write cache entries there, which `cache: npm` restores in six workflows and the CodeQL
      action in `codeql.yml`'s pull-request runs, and no artifact check closes that.

## Security and privacy

- **Who decides what Nix users install.** Whoever can push to the Nix repository's `main`: the
  release push, with a deploy key that only `nix.yml`'s push job on `main` can read; the lock
  refresh, with a second deploy key of its own (decision 12); and the repository's
  administrators through a pull request under its ruleset. Homebrew users place the same trust
  in the tap (B11). A flake user's lock file pins a revision of the Nix repository, so a bad push
  reaches them only when they update it; a configuration that imports `default.nix` through
  `fetchTarball` without a hash takes the newest revision at a rebuild once Nix's tarball cache
  has expired (Research), and the guide says how to pin it.
- **Two deploy keys, each read by one job.** Both are write deploy keys of the Nix repository
  alone. A deploy key reaches that one repository's git contents, every branch, tag and workflow
  file included, and nothing else: no issues, settings or secrets, and no other repository. It
  belongs to no person's account and never expires, so it is rotated by hand, as the runbook
  describes for the tap's key. The release key is a secret of the `nix` environment of this
  repository, whose only deployment policy is the branch `main`, so only a job on `main`'s ref
  that names the environment can read it, and `nix.yml`'s push job is the only one that does; no
  run on a tag or on another branch can (decision 9). The lock refresh's key is a secret of an
  environment of the Nix repository, limited to `main` in the same way, and the refresh's push
  job is the only job there that names it; that job runs neither Nix nor the smoke script, and
  the job that runs them holds no key (decision 12). So the release key never meets Nix, and
  neither key is in a job that runs a nixpkgs closure. A deployment policy limits the ref, not
  the job, so each repository's reviews keep any other job from naming these environments.
- **The ruleset's bypass is per class, not per key.** The Nix repository's ruleset, like the
  tap's, lets deploy keys push past its pull-request rule, and it names them as one class of actor,
  as the tap's does (`actor_type: DeployKey`, with no key's ID;
  docs/runbook/ci-release-packages.md, "Release packages", step 7), so it cannot
  hold one key to `package.nix` and the other to `flake.lock`: either key can push any file to
  the repository, a workflow file included, and a workflow pushed to its `main` could name the
  refresh's environment; so a holder of either key can reach what the other key reaches, and
  the second key adds no reach the first lacks. What bounds each key is therefore which job can read
  it and what that job does. The release push commits only `package.nix`, after the checks
  below. The lock refresh pushes only a commit that changes `flake.lock` alone, with the nixpkgs
  input's owner, repository and ref unchanged and the new revision on that ref. The second key is
  the cost of weekly library fixes: one more long-lived secret with the same reach as the first,
  to store, scope and rotate.
- **What the package pins.** `package.nix` pins the tarball by the SHA-256 in the signed
  `SHA256SUMS`, and Nix refuses a download with any other hash. `nix.yml` pushes a `vimma.nix`
  only after checking it against `SHA256SUMS` and `SHA256SUMS` against `release.yml`'s cosign
  identity, and `package.nix` stays byte for byte the release's `vimma.nix`, so a user can check
  it with the release's checksums and signature. The Nix repository's `flake.lock` also decides
  what flake users run, since it names the nixpkgs revision that supplies the run-time
  libraries; how it moves, and with which credential, is decision 12.
- **The push job's limits** are those of B11: `workflow_dispatch` from `main` only; the `nix`
  environment, whose only deployment policy is `main`, so no tag or other branch can read the key;
  no GitHub token; no repository code, no Nix and no Actions cache; public download URLs only;
  github.com's host key pinned; `package.nix` only; no `--force`, and one rebase onto a moved
  `main`; never an older package over a newer one; no `vimma.nix` but the one whose SHA-256 `check`
  gave, when `start` passes one on. `start` holds `actions: write` and `contents: read`, no
  environment and no secret. A stolen key can change the Nix repository but not the release, and
  users' locks keep the revision they had until they update.
- **What runs on the user's machine.** Nix evaluates `package.nix` and builds it in its
  sandbox: the build unpacks the pinned tarball, patches it, and writes the wrapper, the desktop
  entry and the marker from fixed text; `vimma-open` is the release's own script. `nix.ts`
  accepts only an `X.Y.Z` version, a lower-case 64-digit SHA-256, a commit of 40 lower-case hex
  digits, a Firefox version of digits and dots, a desktop file ID of `[A-Za-z0-9._-]` and a
  repository of the form `owner/name`, which `cask.ts` checks the same way: the values it places
  in Nix strings. The embedded `vimma-open` and the desktop entry's text are protected by the
  escape, not by validation: every `''` and `${` in them is quoted, and a `'` before `${` or at
  the end escaped, so no text can close the string or start an interpolation, the two ways to
  add code to the expression, and the whitespace rules keep Nix from changing the text. `nix.ts`
  also refuses a NUL byte, which neither file should hold (decision 5). Each check and each
  escape rule has a test.
- **What runs in CI.** Building the real tarball's package runs Nix's installer, its daemon and a
  nixpkgs closure from `cache.nixos.org` on a GitHub runner. They run in `nix.yml`'s `check` job
  (decision 13), after the release is published and before the push: a job with a read-only token
  and no environment or secret, run only on the release's tag, whose cache entries no run on `main`
  or on a pull request can restore, and whose failure holds back only the Nix update. Every run on
  the same tag shares that scope: the release event's runs of `aur.yml`, whose `aur` job holds
  `AUR_SSH_KEY` in the `aur` environment, `flatpak.yml`, `homebrew.yml`, `site-dispatch.yml` and
  `update-publish.yml`, their re-runs, and any dispatch started on the tag. None of the release
  event's jobs restores an Actions cache today, and the design relies on this. A dispatch on the
  tag, though, can start jobs outside the release path in 15 workflows, and some restore a cache
  there: `cache: npm` in six of them and CodeQL's TRAP cache in `codeql.yml` (Research). So sub-PR 3
  keeps every job outside the release path off a tag's ref, and holds the release path's jobs to
  actions that touch no cache, a tested rule in docs/security/14. `start` starts the push job, which
  holds the deploy key, only once `check` has passed, and the push takes from `check` only the
  SHA-256 of the `vimma.nix` it checked, which the file it pushes must match, and runs no Nix. No
  job of `release.yml` runs Nix, because there it would run on `main`'s ref, in the cache scope
  whose entries `cache: npm` restores in six workflows and the CodeQL action in `codeql.yml`'s
  pull-request runs (Research), and beside the artifacts that the signing jobs download. The
  pull-request check runs on pull requests only, so that it too stays out of `main`'s cache scope.
  The nixpkgs these checks build against is pinned by revision and hash in this repository. The
  weekly lock refresh runs Nix in the Nix repository, in a job that holds no key (decision 12).
- **No new run-time surface.** Vimma gains one install type, which selects fixed text; nothing in
  Vimma reads the Nix store or runs Nix.
- **`docs/security/` changes, each with test links:** sub-PR 1 adds a `nix` entry to UP6 in
  docs/security/16-update-check.md (fixed text, no download, typed by the marker only). Sub-PR 2
  adds to docs/security/14-build-and-release-supply-chain.md `nix.ts`'s validation and escape, in B9
  beside the `PKGBUILD`'s, because `vimma.nix` is a release asset that the `package` job writes, as
  it writes the `PKGBUILD` (the cask's validation is in B11, with the tap's checks). Sub-PR 3 adds a
  rule of its own (decision 13): only the release path's jobs run on a release tag's ref, and only
  with actions that touch no cache, with the test links of `tools/test/workflow-tag-refs.test.ts`.
  Sub-PR 4 adds a section beside B11 for `nix.yml`, its `check` job and the two deploy keys
  included, names `nix.yml` in the page's title, and adds the hosts `check` reaches to the page's
  "Reach" line. Each of the four is security-sensitive and gets a review by a fresh session before
  it merges.

## Tests

Written first and seen to fail, by layer.

**Vitest, `tools/package/test/nix.test.ts`:**

- `renders the version, the tarball's release URL and its SRI hash from its SHA256SUMS line`
- `refuses a version that is not X.Y.Z, a pre-release included`
- `refuses a hash that is not 64 lower-case hex digits`
- `refuses a commit that is not 40 lower-case hex digits`
- `refuses a Firefox version that is not digits and dots`
- `refuses repo %j`
- `refuses a desktop file ID outside [A-Za-z0-9._-]`
- `records the commit the release was built from`
- `the desktop entry's Exec, after the build's substitution, is the store's lib/vimma/vimma-open`
- `writes the marker packageMarker("nix") gives`
- `escapes '' as ''', ${ as ''${, and a ' before ${ or at the end as ''\'`
- `applies the quoting rules in one pass, left to right`
- `keeps a text of only spaces and newlines, indented lines and a space-only last line, with ''\ `
- `refuses text with a NUL byte`
- `embeds vimma-open.sh so that unescaping the Nix string gives it back byte for byte`
- `wraps vimma with exactly the environment of decision 5, without MOZ_ALLOW_DOWNGRADE`
- `installs the script as libexec/vimma-open and wraps it as lib/vimma/vimma-open with VIMMA_BIN`
- `puts the release's vimma-ctl back after autoPatchelf`
- `takes FFmpeg as optional arguments, newest first, only majors Firefox names, never ffmpeg`
- `removes the updater files and installs the 16 to 128 px icons`
- `offers x86_64-linux only`

**Vitest, `tools/package/test/nix-smoke.test.ts`,** as `rpm-smoke.test.ts` tests its script:

- `is valid bash`
- `the run-path check fails on an ELF file whose run path names a missing folder, $ORIGIN resolved`,
  and passes when each folder exists (a fixture package and a stub `patchelf`)

**Vitest, `packages/vimma-core/test/`:**

- `updates.test.ts`: `the marker vimma-package=nix gives the install type nix`;
  `nix: the steps of decision 7, with no download`
- `update-notices.test.ts`:
  `a Nix install's message points to :update, for an ordinary and a security release`
- `restart.test.ts`: `a Nix install restarts through Firefox` (decision 7)

**Vitest, workflows.** `tools/package/test/release-workflow.test.ts`, for `release.yml` and the
pull-request check:

- `package writes vimma.nix and lists it in SHA256SUMS before the sign job runs`
- `package writes vimma.nix only while NIX_RELEASE_ENABLED is true`
- `the pull-request check of the Nix package reads no repository variable`
- `the pull-request check of the Nix package runs on pull requests only, not on a push`

The same file's `nix.yml` block, beside the `homebrew.yml` one and named as its tests are:

- `has the start job, the push job and its failure report`
- `runs when a release is published, or by dispatch with a tag; never on a push or a PR`
- `reads the release event nowhere but the start condition, TAG and the concurrency group`
- `the push job runs only by dispatch, when the Nix release is enabled, here, from main`
- `the failure report covers start and the push, when the Nix release is enabled, here`
- `a published release only starts the push on main`
- `the start step dispatches main's copy once vimma.nix is on the published release`
- `the start step does nothing, green, when %s`: `RELEASE_ENABLED` or `NIX_RELEASE_ENABLED` is
  not `true`
- `the start step refuses the tag %j before anything is fetched`
- `runs one push per tag at a time, the release event's run apart`
- `takes vimma.nix from the published release only, with no GitHub token`
- `the download step accepts the release's vimma.nix listed in SHA256SUMS`
- `the download step fails on a release without vimma.nix`: the push job runs only once `start`
  has seen the file on the release, so a missing one there is a fault, unlike in `start`
  (decision 9)
- `the download step refuses %s`: a `vimma.nix` that does not match `SHA256SUMS`, a
  `SHA256SUMS` without it, a missing `SHA256SUMS`, a `vimma.nix` of another version
- `takes the key from the nix environment`
- `checks SHA256SUMS's signature against the documented identity when signing is on`
- `checks the tag's form before anything is fetched`
- `passes the tag, the check's SHA-256 and every event value to run: through env only`, as
  `tools/ci/test/key-guard.test.mjs`,
  `tools/package/test/flatpak.test.ts` and `tools/test/site-dispatch-workflow.test.ts` test it for
  their workflows (docs/security/14, B1, B12 and B15)
- `the key reaches only the push step`
- `pushes package.nix over SSH with github.com's pinned host key, never with --force`
- the push step: `commits the package as vimma X.Y.Z`,
  `pushes nothing when the Nix repository already has this package`,
  `never replaces a newer package with an older one`, `rebases once onto a moved main, then fails`
- `the failure issue tells how to re-run the push`
- `no job restores or saves an Actions cache`

For the `check` job (decision 13), also:

- `has a check job that runs only on the tag's ref, before start`
- `the check job holds contents: read only, with no environment and no secret`
- `the check job builds nothing, green, when %s`: `RELEASE_ENABLED` or `NIX_RELEASE_ENABLED` is not
  `true`, or the release has no `vimma.nix`
- `the check job refuses a dispatch whose tag input is not its ref`
- `the check job checks vimma.nix and the tarball against SHA256SUMS before it installs Nix`
- `the check job builds vimma.nix against the pinned nixpkgs and runs nix-smoke.sh`
- `start needs the check job, so the push starts only once the check has passed`
- `start runs only on the tag's ref: the published release's run, or a dispatch on the tag`
- `the runs on the tag's ref have a concurrency group apart from the push's`
- `the check job gives the SHA-256 of the vimma.nix it checked as an output`
- `start passes the check's SHA-256 of vimma.nix to main's copy once its form is checked`
- `start fails when the release lists vimma.nix but the check gave no SHA-256`
- `start takes its tag from the release event or the tag input, never from the check job`
- `the push checks the form of the check's SHA-256, when given, before anything is fetched`
- `the push takes a vimma.nix whose SHA-256 is the one the check gave`
- `the push refuses a vimma.nix whose SHA-256 is not the one the check gave`
- `without the check's SHA-256, the push takes the release's vimma.nix unchecked`
- `the failure report also covers check and start, on the release event and on the tag`
- `the failure issue's re-run line runs nix.yml on the tag's ref, so that the check runs`

`nix.yml`'s start step joins the release-metadata checks of
`tools/test/release-asset-checks.test.ts`, and so gets its tests:
`reads the release's metadata and never requests a release file`,
`starts the run once vimma.nix is on the published release`, `starts nothing, green, when %s`,
`fails when the release API answers %i` and `fails when %s`. It also joins the list of
`finds the release-metadata checks` in `tools/test/github-api-auth-workflow.test.ts`.

For the tag-ref guard (decision 13), in `tools/test/workflow-tag-refs.test.ts` (new, sub-PR 3),
over every job of every workflow, a called workflow's jobs included, with job conditions read by
`tools/test/workflow-if.ts`, so that a new workflow that can run on a tag, or a new action that can
use the cache, fails them:

- `a job that a release event or a dispatch on a tag can start is on the release path`: the jobs a
  published release runs on its tag, and `nix.yml`'s on the tag's ref once sub-PR 4 adds them; every
  other job's condition keeps it off a tag's ref
- `a release-path job uses only actions that touch no cache, with their cache inputs off`:
  `actions/checkout`, `sigstore/cosign-installer`, and `actions/setup-node` with
  `package-manager-cache: false` and no `cache:`

**Mochitest, `tests/browser/browser_vimma_update_check.js`:** with the install type set to `nix`,
`:update` shows the Nix steps and about:vimma names the type.

**Smoke script, `tools/package/nix-smoke.sh`,** under Xvfb with a throwaway home and its own
D-Bus session bus. It needs only bash and Nix: Xvfb, `dbus-daemon`, `desktop-file-validate` and
`patchelf` come through Nix from the nixpkgs the package is built against, and `vimma-ctl` from
the package itself; it runs no Node and no repository tool, so that the Nix repository's check
can run it as it is. With `--stub` it builds a stub tarball's package; otherwise the release
tarball's, added to the store with `nix-store --add-fixed` so that nothing is downloaded. It
checks:

- `vimma --version` prints the release's line, `vimma-ctl --version` runs, and
  `is-packaged-app` reads `vimma-package=nix` (behaviours 2 and 7);
- `lib/vimma/distribution/policies.json` is absent, and so are the updater files (decision 5);
- `libxul.so`'s run path holds alsa-lib's and pipewire's `lib`, which the wrapper leaves off
  `LD_LIBRARY_PATH` (decision 5);
- every folder in the run path of every ELF file in the package exists, `$ORIGIN` resolved
  (decision 5);
- `desktop-file-validate` passes on the entry, whose `Exec` is the package's own
  `lib/vimma/vimma-open`, and `libexec/vimma-open` equals `tools/package/vimma-open.sh` after
  its first line, the escape's round trip through Nix (behaviours 1 and 5, decision 5);
- two builds at different store paths share one profile, with no `[Install…]` section
  (behaviour 3);
- with no Vimma running, `vimma-open file://…` starts one, `vimma-ctl state` lists the page, and
  the started process's `/proc/<pid>/environ` holds the wrapper's `LD_LIBRARY_PATH` and
  `MOZ_LEGACY_PROFILES=1` (behaviour 5);
- `vimma-ctl state` without `--profile` reaches the second build, and `vimma-open` hands it a
  `file:` page that `vimma-ctl state` then lists (behaviours 4 and 5);
- with a newer build in the profile's `compatibility.ini`, Vimma does not open the profile:
  `vimma-ctl state` finds no Vimma, and `compatibility.ini` is unchanged; the same build with
  `--allow-downgrade` opens it and `vimma-ctl state` reaches it (behaviour 9; how Firefox's
  prompt shows under Xvfb is for the implementing pull request to confirm);
- for the release tarball, the chosen FFmpeg's libavcodec major is one that `libxul.so` names
  (decision 5).

**The Nix repository's check:** the same build and smoke script, through the flake and through
`default.nix`, against the locked nixpkgs, the current NixOS stable branch and `nixos-unstable`,
with the script and `vimma-open.sh` checked out at the release's commit (behaviour 1,
decision 8). The lock refresh's workflow (decision 12) is tested in that repository, in the pull
request that adds it: its push job reads the key from the environment limited to `main`, runs no
Nix, and refuses a commit that changes any file but `flake.lock`, or the nixpkgs input's owner,
repository or ref.

**Hand checks on NixOS,** reported in the implementing pull requests:

- Make Default from Settings and from the first-run setup (behaviour 6).
- Make Default across an update: Make Default on build A, switch to build B, garbage-collect A;
  Vimma is still the default, and a link from another app opens in B (behaviour 6). The entry's
  `Exec` and `MOZ_APP_LAUNCHER` are store paths that change with every update, where
  wrapFirefox's are bare names. If Make Default recorded the path rather than the entry's ID, as
  a `userapp-` entry would, links from other apps would stop opening once A is collected.
- `:restart` after an update: build A running, build B installed, `:restart`, then see which
  version runs (behaviour 8, decision 7).
- A Wayland session, and H.264 playback.
- `nix profile add github:vimma-browser/nix#vimma` and `nix profile upgrade vimma` against the
  real repository, with the element's name (decision 7).
- A flake input with `nixos-rebuild switch`.
- A rollback with `nixos-rebuild switch --rollback` or `nix profile rollback` (behaviour 9).
- The first published release's push (behaviour 10).

(Since changed: the first push, 0.1.35's, succeeded (behaviour 10). In the official `nixos/nix`
container (Nix 2.36.1), `nix profile add github:vimma-browser/nix#vimma` named the element `vimma`,
`nix profile upgrade vimma` ran against it, `default.nix` through `fetchTarball` built the same
store path, `vimma --version` printed `Vimma 0.1.35 · Firefox 162.0.1`, and Vimma started under
Xvfb with about:vimma's install type `Nix` (behaviours 1, 2 and 7, decision 7). The checks that
need a NixOS desktop, a Wayland session or a second release are still hand checks.)

## Docs and changelog

- `docs/guide.md`, "Installing": a NixOS section (the three routes, each command naming
  `#vimma`; pinning a `fetchTarball` import; updating, and quitting Vimma and starting it again
  afterwards, since `:restart` keeps the running generation; making the flake follow the user's
  nixpkgs; the rollback and `--allow-downgrade`; x86_64-linux only), and the section's opening
  paragraph names it. "Making Vimma your default browser": a Nix row. "Updates": the Nix row of
  the table of commands, which says to quit Vimma and start it again.
- `README.md`: the install lines for NixOS, naming `#vimma`.
- `docs/limits.md`: x86_64-linux only; the package is checked against the current NixOS stable
  release and nixos-unstable, and an older nixpkgs may lack an attribute it needs; a flake
  user's libraries come from the Nix repository's lock unless their configuration makes it
  follow their own nixpkgs; after an update, `:restart` keeps the old generation, so quit Vimma
  and start it again; a rollback meets the downgrade prompt; Vimma is not in nixpkgs; a release
  whose files a `replace_published` run replaced no longer matches the hash that an earlier
  Nix-repository revision holds; and a `profiles.ini` that an earlier tarball or `.deb` run left
  with an `[Install…]` section sends `vimma-ctl` without `--profile` to that install's profile
  (`tools/vimma-ctl/src/discovery.rs:197-198`), which need not be the one the Nix package opens.
- `docs/runbook/ci-release-packages.md`: the `vimma.nix` asset; `nix.yml` with its jobs and its
  retry (`gh workflow run nix.yml --ref vX.Y.Z -f tag=vX.Y.Z`, so that the check runs before the
  push; without `--ref`, the dispatch runs `main`'s copy, which pushes unchecked); `nix.yml` among
  the workflows to run again after `replace_published`, whose warning (lines 247-252) also names Nix
  users whose lock or `fetchTarball` pins an earlier Nix-repository revision: they hold the old hash
  and cannot fetch the tarball once it has left their store; and the one-time setup: the repository,
  its ruleset and Actions settings as the tap's, the `nix` environment, the deploy key,
  `NIX_RELEASE_ENABLED`, and the lock refresh's deploy key and its environment in the Nix
  repository, with how to rotate each key.
  `docs/runbook/ci-release-download-counts.md`: `nix.yml`'s `start` among the checks that read
  only the release's metadata, and the release files that `nix.yml`'s push job, its `check` job
  and the Nix repository's check download.
- `ARCHITECTURE.md`: `nix.yml`, `tools/package/nix.ts`, `tools/package/nix-smoke.sh` and the
  nixpkgs pin.
- `docs/security/16-update-check.md` and `docs/security/14-build-and-release-supply-chain.md`:
  the changes listed under Security and privacy, the "Reach" line included.
- vimma.dev's install page, which lives in `vimma-browser/vimma-site`: the NixOS section, naming
  `#vimma`, in a change to that repository.
- `CHANGELOG.md`, written from the commits: "about:vimma and :update show the steps for a nix
  install" with sub-PR 1, and "install and update vimma with nix from vimma-browser/nix" with
  sub-PR 4. Sub-PR 1's line can reach a release before any Nix package exists; it is still a `feat`
  line, because it says what that release's Vimma does with a Nix install, which holds from then on,
  and the first Nix package installs a Vimma that has it, since `NIX_RELEASE_ENABLED` is set only
  after sub-PRs 1 to 4 have landed (Delivery). Sub-PR 2 is `build(release)`, sub-PR 3 `ci` and
  sub-PR 5 `docs`, types the changelog hides (`release-please-config.json`): sub-PR 2 adds a release
  asset that stays off until `NIX_RELEASE_ENABLED` is set, which no user sees, sub-PR 3 changes only
  which refs workflow jobs run on, and sub-PR 5's pages document what sub-PR 4's line announces.

## Delivery

Each sub-PR is mergeable on its own, tested, and leaves every other package unchanged. No
`vimma.feature.*` pref is needed, because the install type changes nothing until a package writes
its marker, and `NIX_RELEASE_ENABLED` gates every Nix release step (decision 9). Sub-PRs
1 to 4 touch areas `docs/security/` covers, so each is security-sensitive and gets a review by a
fresh session before it merges.

1. **`feat(updates): about:vimma and :update show the steps for a nix install`.** Decision 7:
   `installTypeFrom`, `updateSteps` and the `InstallType` type, about:vimma's label, their Vitest
   and mochitest tests, and the `nix` entry in UP6 of docs/security/16-update-check.md.
2. **`build(release): generate the nix package as the release asset vimma.nix`.**
   `tools/package/nix.ts` and its tests, `vimma.nix` in `release.yml`'s `package` job, behind
   `NIX_RELEASE_ENABLED`, and in `SHA256SUMS`, `tools/package/nix-smoke.sh` and its tests, the
   nixpkgs pin, and the pull-request check of decision 13, not gated, with `nix.ts`'s validation
   and escape in B9 of docs/security/14-build-and-release-supply-chain.md. The pull-request check
   runs Nix's installer and fetches the package's closure on GitHub's runners, so their time there
   is measured before `NIX_RELEASE_ENABLED` is set.
3. **`ci: keep jobs outside the release path off release tags`.** Decision 13: the ref guard on
   every job outside the release path that a dispatch on a tag can start, in the 15 workflows that
   Research lists; `package-manager-cache: false` on `flatpak.yml`'s `setup-node`;
   `tools/test/workflow-tag-refs.test.ts`; and the rule in docs/security/14. It lands before
   `nix.yml` and on its own, because it changes 16 workflows that sub-PR 4 does not touch, and a
   review can judge it apart from the Nix job.
4. **`feat(release): install and update vimma with nix from vimma-browser/nix`.** `nix.yml`, with
   the `check` job of decision 13, `start`, the push job and `failure`, and
   their tests; its jobs on the tag's ref in sub-PR 3's list of release-path jobs; the section
   beside B11 in docs/security/14, `nix.yml` in its title and the hosts `check` reaches in its
   "Reach" line; and the runbook pages.
5. **`docs: install vimma on nixos`.** The guide (the NixOS section, the default-browser row and the
   "Updates" row), README, limits and vimma.dev pages above; it may join sub-PR 4.

A pull request here cannot change another repository, so the Nix repository's own files
(`flake.nix`, `default.nix`, the README, the check workflow and the lock-refresh workflow of
decision 12) land in a first pull request in that repository, reviewed by a fresh
session before it merges, as the tap keeps its own `check.yml`. The order is: the maintainer creates
the Nix repository and its settings; that first pull request lands; then, once sub-PRs 1 to 4 have
merged, `NIX_RELEASE_ENABLED` is set, so that the first package installs a Vimma that knows the
`nix` install type and the next release's push finds a repository ready for it. Only the maintainer
can do the one-time setup, as for the tap: create the Nix repository, set its ruleset and Actions
settings, create the `nix` environment with `main` as its only deployment policy, make the deploy
key and store it there (and the lock refresh's deploy key, in an environment of the Nix
repository limited to `main`), and set `NIX_RELEASE_ENABLED` last. The
runbook gives the commands.

## Open questions

None. The questions this spec raised are answered in Design, decisions 2, 7, 9, 12 and 13.
