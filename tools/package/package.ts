#!/usr/bin/env node
/**
 * Release packages from a `./mach package` tarball (spec m6-packaging): the release tarball, the
 * AppImage, the .deb, the .rpm (spec rpm-package), the vimma-bin PKGBUILD + SRCINFO (a release
 * asset, an AUR variant in aur/ and a pacman-repository variant in pacman/), and SHA256SUMS.
 * Each carries vimma-ctl next to the vimma
 * binary (spec ship-vimma-ctl), so whatever updates the browser updates the client with it.
 *
 * Usage:
 *   node tools/package/package.ts --tarball <vimma-*.linux-x86_64.tar.xz> --ctl <vimma-ctl>
 *     --ctl-licenses <dir> --out <dir> --maintainer "Name <email>" [--tag vX.Y.Z]
 *     [--repo vimma-browser/vimma] [--sbom <file> --ctl-component <file>]
 *     [--appimagetool <path> --runtime <path>] [--no-deb] [--no-rpm]
 * --ctl-licenses and --ctl-component are what tools/package/ctl-notices.ts writes for --ctl.
 * Without --appimagetool no AppImage is built (its AppDir still is, in the work dir).
 * The version is surfer.json brands.vimma.release.displayVersion; --tag must be exactly v<that>.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { REPO } from "../repo.ts";
import { PKGBUILD_INSTALL_COMMAND } from "../../packages/vimma-core/src/updates/updates.ts";
import { addCtlComponent } from "./sbom.ts";
import { NIX_OUT_PLACEHOLDER, nixPackage } from "./nix.ts";

/** SemVer with an optional pre-release, as version-files.mjs accepts (plan §7). */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
const APP = "vimma";
const DESCRIPTION =
  "Keyboard-first web browser built on Firefox, with Neovim-style modes and a tmux-style prefix keymap";

/**
 * vimma-open, the desktop entry's launcher and `BROWSER=vimma-open`'s command: it names the
 * programs that opened a link for `[[routes]]` rules (specs workspace-routing and app-routes).
 * Installed as `vimma-open` next to the `vimma` binary.
 */
export const LAUNCHER = fileURLToPath(new URL("vimma-open.sh", import.meta.url));
const LAUNCHER_NAME = `${APP}-open`;

/** The control client (spec ship-vimma-ctl), installed next to the `vimma` binary. */
const CTL_NAME = `${APP}-ctl`;
/** Its notices (#516), from tools/package/ctl-notices.ts, in a directory next to it. */
const CTL_LICENSES = `${CTL_NAME}-licenses`;
/** What the static Linux vimma-ctl's notices must hold: it links musl and Rust's std. */
export const CTL_LICENSE_FILES = ["README.txt", "rust-std-COPYRIGHT.html", "musl-COPYRIGHT"];

/** GNU LGPL 2.1 text (gnu.org/licenses/old-licenses/lgpl-2.1.txt), for the AppImage runtime. */
const LGPL_TEXT = fileURLToPath(new URL("notices/LGPL-2.1.txt", import.meta.url));

/** hicolor sizes we ship, all rendered into configs/branding/vimma/ (spec m0-branding). */
export const ICON_SIZES = [16, 22, 24, 32, 48, 64, 128, 256, 512];

/**
 * Mozilla's desktop-file MIME list (python/mozbuild/mozbuild/repackaging/desktop_file.py) without
 * x-scheme-handler/chrome and x-scheme-handler/mailto: a browser grabbing mail links surprises.
 */
const MIME_TYPES = [
  "application/json",
  "application/pdf",
  "application/rdf+xml",
  "application/rss+xml",
  "application/x-xpinstall",
  "application/xhtml+xml",
  "application/xml",
  "audio/flac",
  "audio/ogg",
  "audio/webm",
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/webp",
  "text/html",
  "text/xml",
  "video/ogg",
  "video/webm",
  "x-scheme-handler/http",
  "x-scheme-handler/https",
];

const DESKTOP_ACTIONS = [
  ["new-window", "New Window", `${APP} --new-window %u`],
  ["new-private-window", "New Private Window", `${APP} --private-window %u`],
  ["open-profile-manager", "Open the Profile Manager", `${APP} --ProfileManager`],
];

/**
 * Libraries Firefox's binaries link against (t64 names first: Ubuntu 24.04, Debian 13). The
 * package job's smoke install checks the list resolves.
 */
const DEB_DEPENDS = [
  "libc6 (>= 2.31)",
  "libasound2t64 | libasound2",
  "libatk1.0-0t64 | libatk1.0-0",
  "libcairo-gobject2",
  "libcairo2",
  "libdbus-1-3",
  "libfontconfig1",
  "libfreetype6",
  "libgdk-pixbuf-2.0-0",
  "libglib2.0-0t64 | libglib2.0-0",
  "libgtk-3-0t64 | libgtk-3-0",
  "libpango-1.0-0",
  "libpangocairo-1.0-0",
  "libx11-6",
  "libx11-xcb1",
  "libxcb-shm0",
  "libxcb1",
  "libxcomposite1",
  "libxcursor1",
  "libxdamage1",
  "libxext6",
  "libxfixes3",
  "libxi6",
  "libxrandr2",
  "libxrender1",
  "libxtst6",
];

export type SurferConfig = {
  version?: { version?: unknown };
  brands?: Record<string, { release?: { displayVersion?: unknown } }>;
};

/**
 * The release version: surfer.json brands.vimma.release.displayVersion (release-please bumps it).
 * @param tag the release tag; must be exactly `v<version>`
 */
export function releaseVersion(config: SurferConfig, tag?: string): string {
  const version = config.brands?.vimma?.release?.displayVersion;
  if (typeof version !== "string" || !SEMVER.test(version)) {
    throw new Error(
      `surfer.json brands.vimma.release.displayVersion is not SemVer: ${String(version)}`,
    );
  }
  if (tag !== undefined && tag !== `v${version}`) {
    throw new Error(
      `tag ${tag} does not match surfer.json's version ${version} (want v${version})`,
    );
  }
  return version;
}

/** @param version SemVer; a pre-release sorts before its release with `~` in dpkg */
export const debVersion = (version: string) => version.replace("-", "~");

/**
 * rpm allows no `-` in a Version, and sorts `~` before the release as dpkg does (rpm 4.10+).
 * @param version SemVer
 */
export const rpmVersion = (version: string) => version.replace("-", "~");

/** The .rpm's Release: every Vimma version is packaged once. */
const RPM_RELEASE = "1";

/**
 * The AUR gets releases only: release.yml accepts vX.Y.Z tags only, and a pre-release would need
 * a pkgver without its hyphen but a download URL with it.
 */
function aurVersion(version: string) {
  if (version.includes("-")) throw new Error(`AUR: ${version} is a pre-release; releases only`);
  return version;
}

/**
 * cosign keyless identity of a genuine release signature: release.yml of this repo, run from
 * main. release.yml starts only by workflow_dispatch on main (release-please.yml's release-build
 * job, or a manual re-run), and v0.1.1, the first signed release, was signed the same way, so no
 * other ref is accepted. docs/runbook/, docs/guide.md and aur.yml use it.
 */
export const IDENTITY_REGEXP =
  "^https://github\\.com/vimma-browser/vimma/\\.github/workflows/release\\.yml@refs/heads/main$";

/** The AppImage runtime release fetch-appimagetool.sh pins (its single source). */
export const RUNTIME_RELEASE = (() => {
  const script = readFileSync(new URL("fetch-appimagetool.sh", import.meta.url), "utf8");
  const release = /^RUNTIME_RELEASE=(\S+)$/m.exec(script)?.[1];
  if (!release) throw new Error("fetch-appimagetool.sh: no RUNTIME_RELEASE=");
  return release;
})();
const RUNTIME_SOURCE = `https://github.com/AppImage/type2-runtime/tree/${RUNTIME_RELEASE}`;

/** usr/share/doc/vimma/APPIMAGE-RUNTIME-NOTICE.txt in the AppImage (LGPL-2.1 section 6). */
export function runtimeNotice() {
  return `The first part of this AppImage file is the AppImage type-2 runtime, unmodified, from
type2-runtime ${RUNTIME_RELEASE} (MIT): ${RUNTIME_SOURCE}

The runtime is statically linked with:
  - libfuse 3.15.0 (GNU LGPL-2.1-or-later; full text in LGPL-2.1.txt next to this file),
    with the patch in that repository's patches/libfuse/
  - squashfuse 0.5.2 (BSD-2-Clause), musl libc (MIT), zstd (BSD-3-Clause)

Source: the complete corresponding source of the runtime and the scripts that build it are at
the URL above (scripts/common/install-dependencies.sh names and checksums the libfuse and
squashfuse sources it builds). Vimma passes no changes to them.

You may modify libfuse and relink the runtime, or replace the runtime altogether: run
  ./vimma-<version>-x86_64.AppImage --appimage-extract
to unpack the application into squashfs-root/, then build a new AppImage from that directory
with appimagetool --runtime-file <your runtime> squashfs-root <new>.AppImage, or run
squashfs-root/AppRun directly. Vimma itself is MPL-2.0; see about:license for its other
components.
`;
}

/** Appended to the GitHub Release notes by release.yml's publish job. */
export function thirdPartyNotes() {
  return `### Third-party notice

The AppImage starts with the unmodified AppImage type-2 runtime ${RUNTIME_RELEASE} (MIT), which
statically links libfuse 3.15.0 under the LGPL-2.1-or-later. Its source:
${RUNTIME_SOURCE}. The licence text and how to relink or replace the runtime are in
\`usr/share/doc/vimma/\` inside the AppImage (\`--appimage-extract\`). \`vimma-ctl\` links Rust's
standard library, and on Linux musl and LLVM's libunwind, into its binary; their notices are in
\`vimma-ctl-licenses/\` next to it, or in \`Vimma.app/Contents/Resources/\` on macOS. Vimma is
MPL-2.0; the CycloneDX SBOM lists the other components.
`;
}

/**
 * The update steps release.yml puts at the top of the release notes. Vimma 0.1.6 on a Mac shows
 * the Linux tarball command in its update notice; the notes are the one page it links to.
 */
export function updatingNotes(version: string, repo: string) {
  return `### Updating

- **macOS:** \`brew upgrade --cask vimma\`, or download \`${APP}-${version}-macos-aarch64.dmg\`
  below and drag Vimma over the copy in Applications.
- **Linux:** \`:update\` shows the command for how you installed Vimma; the user guide's
  [Updates](https://github.com/${repo}/blob/main/docs/guide.md#updates) section lists them all.
`;
}

export function artifactNames(version: string) {
  return {
    tarball: `${APP}-${version}-linux-x86_64.tar.xz`,
    appimage: `${APP}-${version}-x86_64.AppImage`,
    deb: `${APP}_${debVersion(version)}_amd64.deb`,
    rpm: `${APP}-${rpmVersion(version)}-${RPM_RELEASE}.x86_64.rpm`,
    sbom: `${APP}-${version}.cdx.json`,
    // Not `.SRCINFO`: GitHub renames an asset whose name starts with a period
    // (docs.github.com, REST "Upload a release asset"), so SHA256SUMS would name a missing file.
    pkgbuild: "PKGBUILD",
    srcinfo: "SRCINFO",
    // The Nix package (spec nix-package); nix.yml pushes it to vimma-browser/nix as package.nix.
    nix: "vimma.nix",
    checksums: "SHA256SUMS",
  };
}

/**
 * INI as Firefox writes application.ini: `[Section]`, `Key=Value`, `#` and `;` comments.
 */
export function parseIni(text: string): Record<string, Record<string, string>> {
  const ini: Record<string, Record<string, string>> = {};
  let section: Record<string, string> | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header?.[1]) {
      section = ini[header[1]] ??= {};
    } else if (section && line.includes("=")) {
      const at = line.indexOf("=");
      section[line.slice(0, at)] = line.slice(at + 1);
    }
  }
  return ini;
}

/**
 * @param appDir the packaged app dir (the tarball's vimma/)
 */
export function readAppIni(appDir: string): { name: string; remotingName: string } {
  const app = parseIni(readFileSync(join(appDir, "application.ini"), "utf8")).App ?? {};
  if (!app.Name || !app.RemotingName) {
    throw new Error(`${appDir}/application.ini has no [App] Name or RemotingName`);
  }
  return { name: app.Name, remotingName: app.RemotingName };
}

/**
 * The vimma.desktop file shared by the AppImage, the .deb, the .rpm and the PKGBUILD.
 * @param options wmClass: application.ini RemotingName
 *   (also Wayland app_id); launcher: the installed vimma-open's absolute path, for a package that
 *   installs the entry (the AppImage's is rewritten to the .AppImage by whatever integrates it).
 */
export function desktopEntry({
  wmClass,
  launcher,
}: {
  wmClass: string;
  launcher?: string;
}): string {
  // Firefox's GNOME shell service finds its own entry by comparing the Exec program, looked up
  // on PATH, with MOZ_APP_LAUNCHER (which Vimma sets at startup to the vimma-open next to its
  // binary): only an absolute Exec matches, so Make Default sets this entry and not a userapp-
  // one (#855). Characters that Exec would need quoted or escaped are refused rather than quoted.
  if (launcher !== undefined && !/^\/[A-Za-z0-9._/-]+$/.test(launcher)) {
    throw new Error(`launcher must be an absolute path of [A-Za-z0-9._/-], got: ${launcher}`);
  }
  const lines = [
    "[Desktop Entry]",
    "Version=1.5",
    "Type=Application",
    "Name=Vimma",
    "GenericName=Web Browser",
    "Comment=Browse the web from the keyboard",
    // vimma-open walks /proc to the app that opened the link (spec workspace-routing).
    `Exec=${launcher ?? LAUNCHER_NAME} %u`,
    `Icon=${APP}`,
    "Terminal=false",
    "StartupNotify=true",
    `StartupWMClass=${wmClass}`,
    "Categories=Network;WebBrowser;",
    `MimeType=${MIME_TYPES.join(";")};`,
    "Keywords=Internet;WWW;Browser;Web;Explorer;vim;",
    `Actions=${DESKTOP_ACTIONS.map(([id]) => id).join(";")};`,
  ];
  for (const [id, name, exec] of DESKTOP_ACTIONS) {
    lines.push("", `[Desktop Action ${id}]`, `Name=${name}`, `Exec=${exec}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Structural checks for when desktop-file-validate is not installed.
 * @returns problems, empty when fine
 */
export function checkDesktopEntry(text: string): string[] {
  const errors = [];
  const groups: Map<string, Map<string, string>> = new Map();
  let group: Map<string, string> | undefined;
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header?.[1]) {
      if (groups.has(header[1])) errors.push(`duplicate group [${header[1]}]`);
      group = new Map();
      groups.set(header[1], group);
    } else if (!group) {
      errors.push(`line before the first group: ${line}`);
    } else if (!/^[A-Za-z0-9-]+(\[[^\]]+\])?=/.test(line)) {
      errors.push(`not a key=value line: ${line}`);
    } else {
      const at = line.indexOf("=");
      group.set(line.slice(0, at), line.slice(at + 1));
    }
  }
  if ([...groups.keys()][0] !== "Desktop Entry") errors.push("first group is not [Desktop Entry]");
  const entry = groups.get("Desktop Entry") ?? new Map();
  for (const key of ["Type", "Name", "Exec", "Icon"]) {
    if (!entry.get(key)) errors.push(`[Desktop Entry] has no ${key}`);
  }
  for (const key of ["Categories", "MimeType", "Keywords", "Actions"]) {
    const value = entry.get(key);
    if (value !== undefined && !value.endsWith(";")) errors.push(`${key} does not end with ;`);
  }
  for (const action of (entry.get("Actions") ?? "").split(";").filter(Boolean)) {
    const actionGroup = groups.get(`Desktop Action ${action}`);
    if (!actionGroup) errors.push(`action ${action} has no [Desktop Action ${action}] group`);
    else if (!actionGroup.get("Name")) errors.push(`action ${action} has no Name`);
  }
  return errors;
}

/** The AppImage entry point. */
export function appRun() {
  return [
    "#!/bin/sh",
    "# Vimma AppImage entry point (spec m6-packaging).",
    'HERE="$(dirname "$(readlink -f "$0")")"',
    "# The image is mounted at a new path on every start; Firefox keys dedicated profiles by",
    "# install path, so without this every launch would open a fresh profile.",
    "export MOZ_LEGACY_PROFILES=1",
    '# "Make default browser" and remoting record the .AppImage, not the temporary mount.',
    "# Set only when the AppImage runtime started us ($APPIMAGE), never to an empty value.",
    'if [ -n "${APPIMAGE:-}" ]; then export MOZ_APP_LAUNCHER="$APPIMAGE"; fi',
    `# A link named ${CTL_NAME} runs the control client shipped inside (spec ship-vimma-ctl):`,
    "# $ARGV0 is the name the AppImage runtime was started by, $0 that of an extracted AppRun.",
    'case "$(basename -- "${ARGV0:-$0}")" in',
    `  ${CTL_NAME}) exec "$HERE/usr/lib/${APP}/${CTL_NAME}" "$@" ;;`,
    "esac",
    "# One link (the desktop entry's %u) through vimma-open, which names the app that opened it",
    "# (spec workspace-routing); anything else, such as a desktop action's flag, straight to vimma.",
    'if [ "$#" -eq 1 ]; then',
    '  case "$1" in',
    `    -*) ;;`,
    `    *) exec "$HERE/usr/lib/${APP}/${LAUNCHER_NAME}" "$1" ;;`,
    "  esac",
    "fi",
    `exec "$HERE/usr/lib/${APP}/${APP}" "$@"`,
    "",
  ].join("\n");
}

function checkMaintainer(maintainer: string) {
  if (!/^[^<>\n]+ <[^<>\s]+@[^<>\s]+>$/.test(maintainer)) {
    throw new Error(`maintainer must be "Name <email>", got: ${JSON.stringify(maintainer)}`);
  }
}

/**
 * @returns DEBIAN/control
 */
export function debControl({
  version,
  maintainer,
  installedKiB,
}: {
  version: string;
  maintainer: string;
  installedKiB: number;
}): string {
  checkMaintainer(maintainer);
  return [
    `Package: ${APP}`,
    `Version: ${debVersion(version)}`,
    "Architecture: amd64",
    `Maintainer: ${maintainer}`,
    `Installed-Size: ${installedKiB}`,
    `Depends: ${DEB_DEPENDS.join(", ")}`,
    "Recommends: libpulse0",
    "Provides: gnome-www-browser, www-browser",
    "Section: web",
    "Priority: optional",
    "Homepage: https://github.com/vimma-browser/vimma",
    `Description: ${DESCRIPTION}`,
    " Vimma is a Firefox fork driven from the keyboard: a modal page layer, a",
    " prefix keymap, workspaces as containers and an always-visible status bar.",
    "",
  ].join("\n");
}

const POSTINST = `#!/bin/sh
set -e
# Priority 40, below Firefox's 100: Vimma never becomes the default browser by itself.
if [ "$1" = "configure" ] || [ "$1" = "abort-upgrade" ] || [ "$1" = "abort-remove" ]; then
  update-alternatives --install /usr/bin/x-www-browser x-www-browser /usr/bin/${APP} 40
  update-alternatives --install /usr/bin/gnome-www-browser gnome-www-browser /usr/bin/${APP} 40
fi
`;

const PRERM = `#!/bin/sh
set -e
if [ "$1" = "remove" ] || [ "$1" = "deconfigure" ]; then
  update-alternatives --remove x-www-browser /usr/bin/${APP}
  update-alternatives --remove gnome-www-browser /usr/bin/${APP}
fi
`;

const COPYRIGHT = `Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Vimma
Source: https://github.com/vimma-browser/vimma

Files: *
Copyright: Vimma contributors; Mozilla Foundation and contributors (Firefox)
License: MPL-2.0
 Third-party components and their licences are listed in about:license and in
 the release's CycloneDX SBOM (vimma-<version>.cdx.json). vimma-ctl is static:
 the notices of the libraries in it are in /usr/lib/vimma/vimma-ctl-licenses/.

License: MPL-2.0
 This Source Code Form is subject to the terms of the Mozilla Public License,
 v. 2.0. If a copy of the MPL was not distributed with this file, You can
 obtain one at https://mozilla.org/MPL/2.0/.
`;

/**
 * The .spec rpmbuild turns into the .rpm (spec rpm-package): it copies `stage`, the root laid out
 * as the .deb's, into the build root and lists what it owns. Requirements come from rpmbuild's
 * ELF scan, as sonames such as `libgtk-3.so.0()(64bit)`, which Fedora and openSUSE both provide,
 * where package names would differ between them. The libraries Vimma bundles in /usr/lib/vimma
 * are neither offered to the system (a dnf or zypper resolve could pick Vimma's libnss3.so for
 * another package) nor required from it.
 *   stage: the absolute path of the staged root; bundled: the base names of the shared libraries
 *   under it
 */
export function rpmSpec({
  version,
  maintainer,
  stage,
  bundled,
}: {
  version: string;
  maintainer: string;
  stage: string;
  bundled: string[];
}): string {
  checkMaintainer(maintainer);
  // rpm expands macros in tag values, so a % in Packager could run a command in rpmbuild.
  if (maintainer.includes("%"))
    throw new Error(`rpm: maintainer must not contain %: ${maintainer}`);
  // The path goes into a shell command and through rpm's macro expander unquoted.
  if (!/^\/[A-Za-z0-9._/-]+$/.test(stage)) {
    throw new Error(`rpm stage must be an absolute path of [A-Za-z0-9._/-], got: ${stage}`);
  }
  for (const lib of bundled) {
    if (!/^[A-Za-z0-9._+-]+$/.test(lib)) throw new Error(`bundled library name: ${lib}`);
  }
  // A regex as rpm reads it after macro expansion, which turns `\\` into one backslash. Each name
  // ends at the `(` that starts its soname's qualifiers, so libnss3.so matches
  // `libnss3.so(NSS_3.2)(64bit)` and not libnss3.so.1.
  const escape = (name: string) => name.replace(/[.+]/g, (c) => `\\\\${c}`);
  const names = [...new Set(bundled)].sort().map(escape);
  const icons = ICON_SIZES.map(
    (size) => `/usr/share/icons/hicolor/${size}x${size}/apps/${APP}.png`,
  );
  return [
    `Name: ${APP}`,
    `Version: ${rpmVersion(version)}`,
    `Release: ${RPM_RELEASE}`,
    `Summary: ${DESCRIPTION}`,
    "License: MPL-2.0",
    "URL: https://github.com/vimma-browser/vimma",
    `Packager: ${maintainer}`,
    "Requires: hicolor-icon-theme",
    // Firefox loads libpulse at run time, so the ELF scan does not see it.
    "Recommends: libpulse.so.0()(64bit)",
    // What Fedora's firefox provides: a web browser.
    "Provides: webclient",
    `%global __provides_exclude_from ^/usr/lib/${APP}/`,
    ...(names.length ? [`%global __requires_exclude ^(${names.join("|")})\\\\(`] : []),
    // The binaries go in as mach built them: rpmbuild's strip and debuginfo passes would change
    // them, and its /usr/lib/.build-id links could clash with another package's.
    "%global debug_package %{nil}",
    "%global __os_install_post %{nil}",
    "%global _build_id_links none",
    // xz, as the .deb: every supported Fedora and openSUSE reads it.
    "%global _binary_payload w6.xzdio",
    "",
    "%description",
    "Vimma is a Firefox fork driven from the keyboard: a modal page layer, a",
    "prefix keymap, workspaces as containers and an always-visible status bar.",
    "",
    "%install",
    `cp -a ${stage}/. %{buildroot}/`,
    "",
    "%files",
    "%defattr(-,root,root,-)",
    `/usr/lib/${APP}`,
    `/usr/bin/${APP}`,
    `/usr/bin/${LAUNCHER_NAME}`,
    `/usr/bin/${CTL_NAME}`,
    `/usr/share/applications/${APP}-${APP}.desktop`,
    ...icons,
    `/usr/share/icons/hicolor/scalable/apps/${APP}.svg`,
    `/usr/share/doc/${APP}`,
    "",
  ].join("\n");
}

/**
 * The base names of the shared libraries in `dir` and below, as the ELF scan names them.
 */
function sharedLibraries(dir: string): string[] {
  const libs: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) libs.push(...sharedLibraries(join(dir, entry.name)));
    else if (/\.so(?:\.|$)/.test(entry.name)) libs.push(entry.name);
  }
  return libs;
}

/**
 * How the package was installed, written to /opt/vimma/is-packaged-app as `vimma-package=<it>`
 * so the updater can show the matching hint (spec m6a-updater, section 3): `pkgbuild-release`
 * for the PKGBUILD downloaded from the release, `aur` for the copy pushed to the AUR, `pacman`
 * for the binary vimma-bin release.yml builds for the pacman repository (spec
 * package-repositories, decision 10). The .deb, the .rpm and the AppImage carry `deb`, `rpm` and
 * `appimage` (packageMarker); the tarball carries none.
 */
export type InstallSource = "pkgbuild-release" | "aur" | "pacman";
const INSTALL_SOURCES = ["pkgbuild-release", "aur", "pacman"];

/**
 * The file Firefox tests for to treat an install as owned by a package manager
 * (widget/gtk/WidgetUtilsGtk.cpp IsPackagedAppFileExists; Mozilla's own .deb writes it,
 * python/mozbuild/mozbuild/repackaging/deb.py). Its content is Vimma's.
 */
export const PACKAGED_APP_FILE = "is-packaged-app";

/**
 * The marker's content for a package type, the line the PKGBUILD's package() also writes.
 */
export function packageMarker(type: "deb" | "rpm" | "appimage" | "nix" | InstallSource) {
  return `vimma-package=${type}\n`;
}

/**
 * The one command that installs or updates Vimma on Arch Linux from the latest release. Its
 * source is vimma-core, so the update check's pkgbuild-release hint is the same text.
 */
export { PKGBUILD_INSTALL_COMMAND };

export type AurInput = {
  version: string;
  maintainer: string;
  repo: string;
  tarballSha256: string;
  desktop: string;
  desktopId: string;
  launcher: string;
  installSource: InstallSource;
};

const AUR_DEPENDS = [
  "alsa-lib",
  "dbus",
  "gtk3",
  "hicolor-icon-theme",
  "libxt",
  "mime-types",
  "ttf-font",
];
const AUR_OPTDEPENDS = [
  "ffmpeg: H.264, AAC and MP3 playback",
  "libpulse: PulseAudio audio (also via pipewire-pulse)",
  "networkmanager: location detection via available Wi-Fi networks",
];

/**
 * `repo` and `desktopId` go into double-quoted shell words that makepkg runs (as root when
 * pacman installs), so only the characters a GitHub `owner/name` and a desktop file ID use pass.
 */
function checkShellWords(input: AurInput) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(input.repo)) {
    throw new Error(`repo must be owner/name, got: ${JSON.stringify(input.repo)}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(input.desktopId)) {
    throw new Error(`desktop id must be [A-Za-z0-9._-]+, got: ${JSON.stringify(input.desktopId)}`);
  }
}

function aurSource(input: AurInput) {
  checkShellWords(input);
  const v = aurVersion(input.version);
  const url = `https://github.com/${input.repo}/releases/download/v${v}/${APP}-${v}-linux-x86_64.tar.xz`;
  return { file: `${APP}-${v}-linux-x86_64.tar.xz`, url };
}

/**
 * `content` as a quoted here-document writing `target`: nothing in it is expanded, and it must
 * end with a newline and contain no line equal to the delimiter, which would end it early.
 */
function heredoc(target: string, delimiter: string, content: string) {
  if (!content.endsWith("\n")) throw new Error(`${delimiter}: content must end with a newline`);
  if (content.split("\n").includes(delimiter)) {
    throw new Error(`content has a line ${delimiter}, which would end its here-document`);
  }
  return `  cat > "${target}" <<'${delimiter}'\n${content}${delimiter}\n`;
}

/**
 * The vimma-bin PKGBUILD, installing the release tarball to /opt/vimma. Its only source is the
 * tarball; the desktop file and vimma-open are written inline, so the PKGBUILD alone installs
 * Vimma (spec m6-packaging, "Arch Linux without the AUR").
 */
export function pkgbuild(input: AurInput): string {
  checkMaintainer(input.maintainer);
  checkShellWords(input);
  if (!INSTALL_SOURCES.includes(input.installSource)) {
    throw new Error(`unknown install source: ${String(input.installSource)}`);
  }
  const list = (items: string[]) => items.map((s) => `'${s}'`).join(" ");
  const desktopPath = `$pkgdir/usr/share/applications/${input.desktopId}.desktop`;
  const launcherPath = `$pkgdir/opt/${APP}/${LAUNCHER_NAME}`;
  return `# Maintainer: ${input.maintainer}
# Generated by tools/package/package.ts in ${input.repo} (spec m6-packaging); edit it there.
# Install or update from the latest release (it builds in ~/.cache/vimma-build):
#   ${PKGBUILD_INSTALL_COMMAND}
pkgname=${APP}-bin
pkgver=${aurVersion(input.version)}
pkgrel=1
pkgdesc="${DESCRIPTION}"
arch=('x86_64')
url="https://github.com/${input.repo}"
license=('MPL-2.0')
depends=(${list(AUR_DEPENDS)})
optdepends=(${AUR_OPTDEPENDS.map((s) => `'${s}'`).join("\n            ")})
provides=('${APP}')
conflicts=('${APP}')
options=('!strip' '!debug')
source=("${APP}-\${pkgver}-linux-x86_64.tar.xz::https://github.com/${input.repo}/releases/download/v\${pkgver}/${APP}-\${pkgver}-linux-x86_64.tar.xz")
sha256sums=('${input.tarballSha256}')

package() {
  install -d "$pkgdir/opt" "$pkgdir/usr/bin" "$pkgdir/usr/share/applications"
  cp -a "$srcdir/${APP}" "$pkgdir/opt/${APP}"
  ln -s /opt/${APP}/${APP} "$pkgdir/usr/bin/${APP}"
  # The tarball's control client (spec ship-vimma-ctl).
  ln -s /opt/${APP}/${CTL_NAME} "$pkgdir/usr/bin/${CTL_NAME}"
  # Tells Vimma how it was installed (spec m6a-updater, section 3).
  printf '%s\\n' 'vimma-package=${input.installSource}' > "$pkgdir/opt/${APP}/${PACKAGED_APP_FILE}"
${heredoc(launcherPath, "VIMMA_OPEN_EOF", input.launcher)}  chmod 755 "${launcherPath}"
  ln -s /opt/${APP}/${LAUNCHER_NAME} "$pkgdir/usr/bin/${LAUNCHER_NAME}"
${heredoc(desktopPath, "VIMMA_DESKTOP_EOF", input.desktop)}  chmod 644 "${desktopPath}"
  local size
  for size in 16 32 48 64 128; do
    install -Dm644 "$srcdir/${APP}/browser/chrome/icons/default/default\${size}.png" \\
      "$pkgdir/usr/share/icons/hicolor/\${size}x\${size}/apps/${APP}.png"
  done
}
`;
}

/**
 * .SRCINFO for the PKGBUILD above, in makepkg --printsrcinfo's order and format.
 */
export function srcinfo(input: AurInput): string {
  const { file, url } = aurSource(input);
  const fields = [
    ["pkgdesc", DESCRIPTION],
    ["pkgver", aurVersion(input.version)],
    ["pkgrel", "1"],
    ["url", `https://github.com/${input.repo}`],
    ["arch", "x86_64"],
    ["license", "MPL-2.0"],
    ...AUR_DEPENDS.map((d) => ["depends", d]),
    ...AUR_OPTDEPENDS.map((d) => ["optdepends", d]),
    ["provides", APP],
    ["conflicts", APP],
    ["options", "!strip"],
    ["options", "!debug"],
    ["source", `${file}::${url}`],
    ["sha256sums", input.tarballSha256],
  ];
  const body = fields.map(([key, value]) => `\t${key} = ${value}`).join("\n");
  return `pkgbase = ${APP}-bin\n${body}\n\npkgname = ${APP}-bin\n`;
}

export const sha256File = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * @returns `sha256sum` output for the files, by base name, sorted
 */
export function sha256sums(files: string[]): string {
  return files
    .map((file) => `${sha256File(file)}  ${basename(file)}\n`)
    .sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1))
    .join("");
}

function writeFile(path: string, content: string, mode: number = 0o644) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
  writeFileSync(path, content);
  chmodSync(path, mode);
}

function installFile(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true, mode: 0o755 });
  copyFileSync(from, to);
  chmodSync(to, 0o644);
}

/** @param to where vimma-open goes, executable */
function installLauncher(to: string) {
  installFile(LAUNCHER, to);
  chmodSync(to, 0o755);
}

/**
 * vimma-ctl as release.yml's ctl job built it, into the unpacked app next to `vimma`, so every
 * package below and the release tarball carry it (spec ship-vimma-ctl).
 */
function installCtl(from: string | undefined, to: string) {
  if (!from) throw new Error(`--ctl: the ${CTL_NAME} binary to ship is required`);
  const stat = existsSync(from) ? statSync(from) : null;
  if (!stat?.isFile() || !(stat.mode & 0o111)) {
    throw new Error(`--ctl ${from}: not an executable ${CTL_NAME} file`);
  }
  if (existsSync(to)) throw new Error(`the mach tarball already has ${APP}/${CTL_NAME}`);
  copyFileSync(from, to);
  chmodSync(to, 0o755);
}

/**
 * vimma-ctl's notices as ctl-notices.ts wrote them in the ctl job, next to the binary (#516):
 * the static binary links musl and Rust's standard library, whose MIT terms ask for their
 * notices in every copy. Files 0644 and directories 0755, as download-artifact keeps no modes.
 */
function installCtlLicenses(from: string | undefined, to: string) {
  if (!from) throw new Error(`--ctl-licenses: the ${CTL_LICENSES} directory to ship is required`);
  for (const file of CTL_LICENSE_FILES) {
    if (!existsSync(join(from, file))) throw new Error(`--ctl-licenses ${from}: no ${file}`);
  }
  if (existsSync(to)) throw new Error(`the mach tarball already has ${APP}/${CTL_LICENSES}`);
  const copy = (src: string, dest: string) => {
    mkdirSync(dest, { mode: 0o755 });
    chmodSync(dest, 0o755);
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const path = join(src, entry.name);
      if (entry.isDirectory()) copy(path, join(dest, entry.name));
      else if (entry.isFile()) installFile(path, join(dest, entry.name));
      else throw new Error(`--ctl-licenses: ${path} is neither a file nor a directory`);
    }
  };
  copy(from, to);
}

/** Whether `tar` is GNU tar, as on the release runner; macOS has bsdtar. */
export const gnuTar = () =>
  execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("GNU");

/**
 * The release tarball: mach's top-level `vimma/`, now with vimma-ctl, packed again. Owner and
 * group 0, so it unpacks as mach's did; with GNU tar, which builds every release, names are
 * sorted too, so its listing does not depend on the runner's file system. bsdtar, for the tests
 * on a Mac, has no sort option.
 * @param extract the directory holding `vimma/`
 */
export function packTarball(extract: string, to: string) {
  const owner = gnuTar()
    ? ["--sort=name", "--owner=0", "--group=0", "--numeric-owner"]
    : ["--uid", "0", "--gid", "0", "--numeric-owner"];
  execFileSync("tar", [...owner, "-cJf", to, "-C", extract, APP]);
}

/**
 * `cp -a` keeps modes and symlinks of the packaged app exactly as mach made them.
 */
function copyApp(appDir: string, to: string) {
  mkdirSync(dirname(to), { recursive: true, mode: 0o755 });
  execFileSync("cp", ["-a", appDir, to]);
}

/**
 * hicolor icons and the desktop file under <root>/usr/share.
 */
function installShare(root: string, brandDir: string, desktop: string, desktopId: string) {
  writeFile(join(root, `usr/share/applications/${desktopId}.desktop`), desktop);
  for (const size of ICON_SIZES) {
    installFile(
      join(brandDir, `logo${size}.png`),
      join(root, `usr/share/icons/hicolor/${size}x${size}/apps/${APP}.png`),
    );
  }
  installFile(
    join(brandDir, "logo.svg"),
    join(root, `usr/share/icons/hicolor/scalable/apps/${APP}.svg`),
  );
}

/**
 * Installed-Size in KiB, as dpkg-gencontrol counts it: each file rounded up, symlinks as 1.
 */
function installedKiB(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += installedKiB(path);
    else if (entry.isSymbolicLink()) total += 1;
    else total += Math.ceil(lstatSync(path).size / 1024);
  }
  return total;
}

/**
 * `ctl` and `ctlLicenses` are optional in the type only: packageRelease checks both itself and
 * throws when either is missing, so a caller that lost one is refused rather than shipping a
 * release without the client.
 */
export type PackageOptions = {
  tarball: string;
  ctl?: string;
  ctlLicenses?: string;
  outDir: string;
  config: SurferConfig;
  maintainer: string;
  repo: string;
  brandDir: string;
  tag?: string;
  sbom?: string;
  ctlComponent?: string;
  appimagetool?: string;
  runtime?: string;
  buildDeb?: boolean;
  buildRpm?: boolean;
  workDir?: string;
  /**
   * The commit the release was built from: with it, the release gains the Nix package `vimma.nix`
   * (spec nix-package, decision 3), which release.yml asks for only while NIX_RELEASE_ENABLED is
   * `true`.
   */
  nixCommit?: string;
};

export type PackageResult = {
  version: string;
  files: string[];
  appDir: string;
  debRoot: string;
  rpmRoot: string;
  aurDir: string;
};

/**
 * Every release file from one `./mach package` tarball; see the file comment. The AppDir and the
 * deb and rpm roots are built in `workDir`, which stays; without one they are built in a temp dir
 * that is removed before this returns or throws, and `appDir`/`debRoot`/`rpmRoot` no longer exist.
 */
export function packageRelease(options: PackageOptions): PackageResult {
  if (options.workDir) return packageIn(options.workDir, options);
  const work = mkdtempSync(join(tmpdir(), "vimma-package-"));
  try {
    return packageIn(work, options);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * @param work scratch dir for the extracted tarball, the AppDir and the package roots
 */
function packageIn(work: string, options: PackageOptions): PackageResult {
  const version = releaseVersion(options.config, options.tag);
  checkMaintainer(options.maintainer);
  const names = artifactNames(version);
  const out = options.outDir;
  mkdirSync(out, { recursive: true });

  const extract = join(work, "extract");
  rmSync(extract, { recursive: true, force: true });
  mkdirSync(extract, { recursive: true });
  execFileSync("tar", ["-xJf", options.tarball, "-C", extract]);
  const app = join(extract, APP);
  if (!existsSync(join(app, APP))) {
    throw new Error(`${options.tarball} has no ${APP}/${APP}: not a ./mach package tarball?`);
  }
  const ini = readAppIni(app);
  if (ini.name !== "Vimma") {
    throw new Error(`${options.tarball}: application.ini has Name=${ini.name}, want Vimma`);
  }
  // Unmarked is what makes an install a tarball for the update check; a marker here would also
  // be copied into every package below, under the wrong type.
  if (existsSync(join(app, PACKAGED_APP_FILE))) {
    throw new Error(`${options.tarball} has ${APP}/${PACKAGED_APP_FILE}: the tarball carries none`);
  }
  const desktop = desktopEntry({ wmClass: ini.remotingName });
  // The .deb and the .rpm install vimma-open in /usr/lib/vimma, the PKGBUILD in /opt/vimma.
  const libDesktop = desktopEntry({
    wmClass: ini.remotingName,
    launcher: `/usr/lib/${APP}/${LAUNCHER_NAME}`,
  });
  const optDesktop = desktopEntry({
    wmClass: ini.remotingName,
    launcher: `/opt/${APP}/${LAUNCHER_NAME}`,
  });
  // Desktop file ID = RemotingName (X11 WM_CLASS, Wayland app_id, MPRIS), so shells match the
  // window to it without guessing (spec m6-packaging, Settled).
  const desktopId = ini.remotingName;
  const problems = [desktop, libDesktop, optDesktop].flatMap(checkDesktopEntry);
  if (problems.length) throw new Error(`desktop file: ${problems.join("; ")}`);

  installCtl(options.ctl, join(app, CTL_NAME));
  installCtlLicenses(options.ctlLicenses, join(app, CTL_LICENSES));
  if (options.sbom && !options.ctlComponent) {
    throw new Error("--sbom needs --ctl-component: the SBOM lists the vimma-ctl every package has");
  }

  const files: string[] = [];
  const tarball = join(out, names.tarball);
  packTarball(extract, tarball);
  chmodSync(tarball, 0o644);
  files.push(tarball);

  // AppImage
  const appDir = join(work, "AppDir");
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true, mode: 0o755 });
  copyApp(app, join(appDir, `usr/lib/${APP}`));
  installLauncher(join(appDir, `usr/lib/${APP}/${LAUNCHER_NAME}`));
  writeFile(join(appDir, `usr/lib/${APP}/${PACKAGED_APP_FILE}`), packageMarker("appimage"));
  installShare(appDir, options.brandDir, desktop, desktopId);
  writeFile(join(appDir, "AppRun"), appRun(), 0o755);
  writeFile(join(appDir, `${desktopId}.desktop`), desktop);
  installFile(LGPL_TEXT, join(appDir, `usr/share/doc/${APP}/LGPL-2.1.txt`));
  writeFile(join(appDir, `usr/share/doc/${APP}/APPIMAGE-RUNTIME-NOTICE.txt`), runtimeNotice());
  installFile(join(options.brandDir, "logo256.png"), join(appDir, `${APP}.png`));
  if (options.appimagetool) {
    if (!options.runtime) throw new Error("--appimagetool needs --runtime (the pinned runtime)");
    const appimage = join(out, names.appimage);
    execFileSync(
      options.appimagetool,
      ["--no-appstream", "--runtime-file", options.runtime, appDir, appimage],
      { env: { ...process.env, ARCH: "x86_64", APPIMAGE_EXTRACT_AND_RUN: "1" }, stdio: "inherit" },
    );
    chmodSync(appimage, 0o755);
    files.push(appimage);
  }

  // .deb
  const debRoot = join(work, "deb");
  rmSync(debRoot, { recursive: true, force: true });
  mkdirSync(debRoot, { recursive: true, mode: 0o755 });
  copyApp(app, join(debRoot, `usr/lib/${APP}`));
  installShare(debRoot, options.brandDir, libDesktop, desktopId);
  mkdirSync(join(debRoot, "usr/bin"), { recursive: true, mode: 0o755 });
  symlinkSync(`../lib/${APP}/${APP}`, join(debRoot, `usr/bin/${APP}`));
  installLauncher(join(debRoot, `usr/lib/${APP}/${LAUNCHER_NAME}`));
  writeFile(join(debRoot, `usr/lib/${APP}/${PACKAGED_APP_FILE}`), packageMarker("deb"));
  symlinkSync(`../lib/${APP}/${LAUNCHER_NAME}`, join(debRoot, `usr/bin/${LAUNCHER_NAME}`));
  symlinkSync(`../lib/${APP}/${CTL_NAME}`, join(debRoot, `usr/bin/${CTL_NAME}`));
  writeFile(join(debRoot, `usr/share/doc/${APP}/copyright`), COPYRIGHT);
  const size = installedKiB(debRoot);
  mkdirSync(join(debRoot, "DEBIAN"), { mode: 0o755 });
  chmodSync(join(debRoot, "DEBIAN"), 0o755);
  writeFile(
    join(debRoot, "DEBIAN/control"),
    debControl({ version, maintainer: options.maintainer, installedKiB: size }),
  );
  writeFile(join(debRoot, "DEBIAN/postinst"), POSTINST, 0o755);
  writeFile(join(debRoot, "DEBIAN/prerm"), PRERM, 0o755);
  if (options.buildDeb !== false) {
    const deb = join(out, names.deb);
    execFileSync("dpkg-deb", ["--root-owner-group", "-Zxz", "--build", debRoot, deb], {
      stdio: "inherit",
    });
    files.push(deb);
  }

  // .rpm: the .deb's layout, with its own marker and without dpkg's control files
  const rpmRoot = join(work, "rpm");
  rmSync(rpmRoot, { recursive: true, force: true });
  mkdirSync(rpmRoot, { recursive: true, mode: 0o755 });
  copyApp(app, join(rpmRoot, `usr/lib/${APP}`));
  installShare(rpmRoot, options.brandDir, libDesktop, desktopId);
  mkdirSync(join(rpmRoot, "usr/bin"), { recursive: true, mode: 0o755 });
  symlinkSync(`../lib/${APP}/${APP}`, join(rpmRoot, `usr/bin/${APP}`));
  installLauncher(join(rpmRoot, `usr/lib/${APP}/${LAUNCHER_NAME}`));
  writeFile(join(rpmRoot, `usr/lib/${APP}/${PACKAGED_APP_FILE}`), packageMarker("rpm"));
  symlinkSync(`../lib/${APP}/${LAUNCHER_NAME}`, join(rpmRoot, `usr/bin/${LAUNCHER_NAME}`));
  symlinkSync(`../lib/${APP}/${CTL_NAME}`, join(rpmRoot, `usr/bin/${CTL_NAME}`));
  writeFile(join(rpmRoot, `usr/share/doc/${APP}/copyright`), COPYRIGHT);
  if (options.buildRpm !== false) {
    // rpmbuild macro-expands its --define values too.
    const rpmOut = resolve(out);
    if (!/^\/[A-Za-z0-9._/-]+$/.test(rpmOut)) {
      throw new Error(`rpm output dir must be a path of [A-Za-z0-9._/-], got: ${rpmOut}`);
    }
    const top = join(work, "rpmbuild");
    rmSync(top, { recursive: true, force: true });
    mkdirSync(top, { recursive: true });
    const spec = join(top, `${APP}.spec`);
    writeFile(
      spec,
      rpmSpec({
        version,
        maintainer: options.maintainer,
        stage: rpmRoot,
        bundled: sharedLibraries(join(rpmRoot, `usr/lib/${APP}`)),
      }),
    );
    execFileSync(
      "rpmbuild",
      [
        "-bb",
        "--target",
        "x86_64",
        "--define",
        `_topdir ${top}`,
        "--define",
        `_rpmdir ${rpmOut}`,
        // Straight into the output dir under the release name, not RPMS/x86_64/.
        "--define",
        "_build_name_fmt %{NAME}-%{VERSION}-%{RELEASE}.%{ARCH}.rpm",
        spec,
      ],
      { stdio: "inherit" },
    );
    const rpm = join(out, names.rpm);
    if (!existsSync(rpm)) throw new Error(`rpmbuild wrote no ${names.rpm}`);
    chmodSync(rpm, 0o644);
    files.push(rpm);
  }

  if (options.sbom && options.ctlComponent) {
    const sbom = join(out, names.sbom);
    const bom = addCtlComponent(
      JSON.parse(readFileSync(options.sbom, "utf8")),
      JSON.parse(readFileSync(options.ctlComponent, "utf8")),
    );
    writeFile(sbom, `${JSON.stringify(bom, null, 2)}\n`);
    files.push(sbom);
  }

  // vimma-bin (releases only): the PKGBUILD and SRCINFO are release assets; aur/ holds the
  // variant aur.yml pushes to the AUR, and pacman/ the one release.yml builds the pacman
  // repository's package from. Each differs only in its install source.
  const aurDir = join(out, "aur");
  const pacmanDir = join(out, "pacman");
  rmSync(aurDir, { recursive: true, force: true });
  rmSync(pacmanDir, { recursive: true, force: true });
  if (!version.includes("-")) {
    const aur: Omit<AurInput, "installSource"> = {
      version,
      maintainer: options.maintainer,
      repo: options.repo,
      tarballSha256: sha256File(tarball),
      desktop: optDesktop,
      desktopId,
      launcher: readFileSync(LAUNCHER, "utf8"),
    };
    const info = srcinfo({ ...aur, installSource: "pkgbuild-release" });
    writeFile(join(out, names.pkgbuild), pkgbuild({ ...aur, installSource: "pkgbuild-release" }));
    writeFile(join(out, names.srcinfo), info);
    files.push(join(out, names.pkgbuild), join(out, names.srcinfo));
    writeFile(join(aurDir, "PKGBUILD"), pkgbuild({ ...aur, installSource: "aur" }));
    writeFile(join(aurDir, ".SRCINFO"), info);
    writeFile(join(pacmanDir, "PKGBUILD"), pkgbuild({ ...aur, installSource: "pacman" }));
  }

  // The Nix package pins the tarball by its SHA-256, so it is rendered once the tarball is final.
  if (options.nixCommit !== undefined) {
    const nix = join(out, names.nix);
    writeFile(
      nix,
      nixPackage({
        version,
        tarballSha256: sha256File(tarball),
        commit: options.nixCommit,
        firefoxVersion: String(options.config.version?.version),
        repo: options.repo,
        desktopId,
        desktop: desktopEntry({
          wmClass: ini.remotingName,
          launcher: `${NIX_OUT_PLACEHOLDER}/lib/${APP}/${LAUNCHER_NAME}`,
        }),
        launcher: readFileSync(LAUNCHER, "utf8"),
      }),
    );
    files.push(nix);
  }

  // Not assets either: release.yml puts them at the top and the end of the release notes.
  writeFile(join(out, "notes/updating.md"), updatingNotes(version, options.repo));
  writeFile(join(out, "notes/third-party.md"), thirdPartyNotes());

  writeFile(join(out, names.checksums), sha256sums(files));
  return {
    version,
    files: [...files, join(out, names.checksums)],
    appDir,
    debRoot,
    rpmRoot,
    aurDir,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      tarball: { type: "string" },
      ctl: { type: "string" },
      "ctl-licenses": { type: "string" },
      "ctl-component": { type: "string" },
      out: { type: "string" },
      maintainer: { type: "string" },
      tag: { type: "string" },
      repo: { type: "string", default: REPO },
      sbom: { type: "string" },
      appimagetool: { type: "string" },
      runtime: { type: "string" },
      "no-deb": { type: "boolean", default: false },
      "no-rpm": { type: "boolean", default: false },
      "nix-commit": { type: "string" },
    },
  });
  if (
    !values.tarball ||
    !values.ctl ||
    !values["ctl-licenses"] ||
    !values.out ||
    !values.maintainer
  ) {
    console.error(
      "usage: package.ts --tarball <file> --ctl <vimma-ctl> --ctl-licenses <dir> --out <dir> " +
        "--maintainer 'Name <email>' …",
    );
    process.exit(2);
  }
  const root = new URL("../../", import.meta.url);
  const result = packageRelease({
    tarball: values.tarball,
    ctl: values.ctl,
    ctlLicenses: values["ctl-licenses"],
    ctlComponent: values["ctl-component"],
    outDir: values.out,
    maintainer: values.maintainer,
    tag: values.tag,
    repo: values.repo ?? REPO,
    sbom: values.sbom,
    appimagetool: values.appimagetool,
    runtime: values.runtime,
    buildDeb: !values["no-deb"],
    buildRpm: !values["no-rpm"],
    nixCommit: values["nix-commit"],
    config: JSON.parse(readFileSync(new URL("surfer.json", root), "utf8")),
    brandDir: fileURLToPath(new URL("configs/branding/vimma/", root)),
  });
  console.log(`package: Vimma ${result.version}`);
  for (const file of result.files) console.log(`  ${file}`);
  console.log(`  ${result.aurDir}/ (the AUR's PKGBUILD and .SRCINFO)`);
}
