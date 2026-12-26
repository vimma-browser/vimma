#!/usr/bin/env node
/**
 * The Nix package of a release tarball (spec nix-package, decisions 3 to 6). release.yml's package
 * job writes it, through package.ts, as the release asset `vimma.nix`, listed in SHA256SUMS, while
 * the repository variable NIX_RELEASE_ENABLED is `true`; nix.yml pushes the published release's
 * copy to vimma-browser/nix as package.nix. tools/package/nix-smoke.sh builds and checks it.
 *
 * Usage:
 *   node tools/package/nix.ts --tarball <vimma-X.Y.Z-linux-x86_64.tar.xz> --commit <sha> --out <vimma.nix>
 *     [--tag vX.Y.Z] [--repo vimma-browser/vimma]
 * The version is surfer.json brands.vimma.release.displayVersion and the Firefox version its
 * version.version; --commit is the commit the release was built from, which the Nix repository's
 * check fetches nix-smoke.sh and vimma-open.sh at.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { REPO } from "../repo.ts";
import {
  desktopEntry,
  LAUNCHER,
  packageMarker,
  parseIni,
  releaseVersion,
  sha256File,
} from "./package.ts";

/**
 * What the expression's desktop entry names as `$out` until the build replaces it: desktopEntry()
 * refuses the `$` of `$out`, and `substituteInPlace --replace-fail` fails the build if it is
 * missing.
 */
export const NIX_OUT_PLACEHOLDER = "/vimma-nix-out";

/**
 * nixpkgs' FFmpeg attributes with the libavcodec major each holds, newest first, and the first
 * Firefox version that loads that major. Firefox loads libavcodec only by the sonames it names
 * (nixpkgs' firefox/wrapper.nix keeps the same tiers): 63 from Firefox 154, uplifted to ESR 153.1
 * (bug 2057577); 62 and older in every Firefox Vimma has shipped. nixpkgs 26.11 has no ffmpeg_5,
 * and its `ffmpeg` alias moves on its own, so neither is listed. A Firefox bump that names a new
 * major adds a row at the top.
 */
const FFMPEG: [attr: string, libavcodec: number, sinceFirefox: string][] = [
  ["ffmpeg_9", 63, "153.1"],
  ["ffmpeg_8", 62, "0"],
  ["ffmpeg_7", 61, "0"],
  ["ffmpeg_6", 60, "0"],
  ["ffmpeg_4", 58, "0"],
];

/** `a` >= `b`, comparing dot-separated numbers as nixpkgs' lib.versionAtLeast does for these. */
function versionAtLeast(a: string, b: string) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

/** The FFmpeg attributes a Firefox version can load, newest first (decision 5). */
export function ffmpegAttrs(firefoxVersion: string): string[] {
  return FFMPEG.filter(([, , since]) => versionAtLeast(firefoxVersion, since)).map(([a]) => a);
}

/**
 * The tarball's SHA-256 from a release's SHA256SUMS.
 * @param version the release version, X.Y.Z
 */
export function tarballSha256From(sums: string, version: string): string {
  const name = `vimma-${version}-linux-x86_64.tar.xz`;
  for (const line of sums.split("\n")) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (match?.[2] === name) return match[1] as string;
  }
  throw new Error(`SHA256SUMS has no line for ${name}`);
}

/**
 * `text` as the body of a Nix indented string (`''…''`) whose lines are indented by `indent`,
 * which Nix strips again, so the string's value is `text` byte for byte (decision 5, checked
 * against Nix 2.35's lexer and stripIndentation in Research). One pass, left to right: `''`
 * becomes `'''`, `${` becomes `''${`, and a `'` right before `${` or at the end becomes `''\'`, so
 * nothing can close the string or start an interpolation. Then two rules keep Nix's indentation
 * stripping exact: the first space of the first line that begins with a space becomes `''\ `, an
 * escape Nix counts as more than a space, so it strips only `indent`; and a last line of only
 * spaces, which Nix would drop, begins with the same escape (it is that line, when the first rule
 * picked it). Empty lines stay empty. The caller writes `''`, a newline, this body and `''`, with
 * the closing `''` on a line of its own when the text ends with a newline.
 * @throws on a NUL byte: Vimma's launcher and desktop entry are text, in which one is a fault.
 */
export function nixIndented(text: string, indent: string): string {
  if (text.includes("\0")) throw new Error("nix: refusing text with a NUL byte");
  let quoted = "";
  for (let i = 0; i < text.length;) {
    if (text.startsWith("''", i)) {
      quoted += "'''";
      i += 2;
    } else if (text.startsWith("${", i)) {
      quoted += "''${";
      i += 2;
    } else if (text[i] === "'" && (text.startsWith("${", i + 1) || i + 1 === text.length)) {
      quoted += "''\\'";
      i += 1;
    } else {
      quoted += text[i];
      i += 1;
    }
  }
  const lines = quoted.split("\n");
  const first = lines.findIndex((line) => line.startsWith(" "));
  if (first >= 0) lines[first] = `''\\${lines[first]}`;
  const last = lines.length - 1;
  if (last !== first && /^ +$/.test(lines[last] as string)) lines[last] = `''\\${lines[last]}`;
  return lines.map((line) => (line === "" ? "" : `${indent}${line}`)).join("\n");
}

/** `text` as a whole Nix indented string, its lines indented by `indent` + 2 spaces. */
function nixString(text: string, indent: string): string {
  const body = nixIndented(text, `${indent}  `);
  return `''\n${body}${text.endsWith("\n") || text === "" ? indent : ""}''`;
}

export type NixInput = {
  version: string;
  tarballSha256: string;
  commit: string;
  firefoxVersion: string;
  repo: string;
  desktopId: string;
  /** desktopEntry()'s text for the launcher `${NIX_OUT_PLACEHOLDER}/lib/vimma/vimma-open` */
  desktop: string;
  /** tools/package/vimma-open.sh */
  launcher: string;
};

/**
 * The values placed in Nix strings are checked here; the launcher's and the desktop entry's text
 * are quoted by nixIndented instead, since they may hold anything but a NUL byte.
 */
function check(input: NixInput) {
  if (!/^\d+\.\d+\.\d+$/.test(input.version)) {
    throw new Error(
      `nix: version must be X.Y.Z (releases only), got: ${JSON.stringify(input.version)}`,
    );
  }
  if (!/^[0-9a-f]{64}$/.test(input.tarballSha256)) {
    throw new Error(
      `nix: sha256 must be 64 lower-case hex digits, got: ${JSON.stringify(input.tarballSha256)}`,
    );
  }
  if (!/^[0-9a-f]{40}$/.test(input.commit)) {
    throw new Error(
      `nix: commit must be 40 lower-case hex digits, got: ${JSON.stringify(input.commit)}`,
    );
  }
  if (!/^\d+(?:\.\d+)*$/.test(input.firefoxVersion)) {
    throw new Error(
      `nix: Firefox version must be digits and dots, got: ${JSON.stringify(input.firefoxVersion)}`,
    );
  }
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(input.repo)) {
    throw new Error(`nix: repo must be owner/name, got: ${JSON.stringify(input.repo)}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(input.desktopId)) {
    throw new Error(
      `nix: desktop id must be [A-Za-z0-9._-]+, got: ${JSON.stringify(input.desktopId)}`,
    );
  }
}

/** The SRI form Nix's `hash` takes of a hex SHA-256. */
const sri = (hex: string) => `sha256-${Buffer.from(hex, "hex").toString("base64")}`;

/**
 * package.nix for the release: nixpkgs' callPackage gives it its arguments. Decision 5 says why
 * each part is as it is; the comments in the text say it to whoever reads the Nix repository.
 */
export function nixPackage(input: NixInput): string {
  check(input);
  const ffmpegs = ffmpegAttrs(input.firefoxVersion);
  if (ffmpegs.length === 0) throw new Error(`nix: no FFmpeg for Firefox ${input.firefoxVersion}`);
  const desktopFile = `$out/share/applications/${input.desktopId}.desktop`;
  return `# Vimma ${input.version} (Firefox ${input.firefoxVersion}) for Nix: the release tarball repackaged
# for the Nix store, x86_64-linux only. Generated by tools/package/nix.ts in ${input.repo}
# (docs/specs/nix-package.md) for the release built from commit
# ${input.commit}; edit the generator, not this file. The release lists
# this file in its SHA256SUMS, which is signed with cosign.
{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  patchelfUnstable,
  wrapGAppsHook3,
  makeWrapper,
  alsa-lib,
  dbus-glib,
  gtk3,
  libxtst,
  adwaita-icon-theme,
  curl,
  pciutils,
  libva,
  pipewire,
  udev,
  libgbm,
  libnotify,
  libdbusmenu-gtk3,
  libxscrnsaver,
  cups,
  vulkan-loader,
  speechd-minimal,
  libkrb5,
  libglvnd,
  libpulseaudio,
  libcanberra-gtk3,
  xdg-utils,
  # The FFmpeg versions whose libavcodec this release's libxul.so loads, newest first. Each
  # defaults to null, so a nixpkgs without the newest still finds an older one.
${ffmpegs.map((a) => `  ${a} ? null,\n`).join("")}}:

let
  version = "${input.version}";
  firefoxVersion = "${input.firefoxVersion}";
  # The commit the release was built from: nix-smoke.sh and vimma-open.sh come from it.
  commit = "${input.commit}";
  ffmpegs = [
${ffmpegs.map((a) => `    ${a}\n`).join("")}  ];
  ffmpeg = lib.findFirst (p: p != null) (throw "vimma: this nixpkgs has none of ${ffmpegs.join(", ")}, the FFmpeg versions Firefox ${input.firefoxVersion} can load") ffmpegs;
  # Libraries Firefox loads with dlopen, which libxul.so's run path does not name: nixpkgs'
  # wrapFirefox list for firefox-bin.
  libs = [
    udev
    libva
    libgbm
    libnotify
    libdbusmenu-gtk3
    libxscrnsaver
    cups
    pciutils
    vulkan-loader
    speechd-minimal
    ffmpeg
    libkrb5
    libglvnd
    libpulseaudio
    libcanberra-gtk3
  ];
  # tools/package/vimma-open.sh at the release's commit, byte for byte.
  vimmaOpen = ${nixString(input.launcher, "  ")};
  desktopEntry = ${nixString(input.desktop, "  ")};
  marker = ${nixString(packageMarker("nix"), "  ")};
in
stdenv.mkDerivation {
  pname = "vimma";
  inherit version;

  src = fetchurl {
    url = "https://github.com/${input.repo}/releases/download/v\${version}/vimma-\${version}-linux-x86_64.tar.xz";
    hash = "${sri(input.tarballSha256)}";
  };

  inherit vimmaOpen desktopEntry marker;
  passAsFile = [
    "vimmaOpen"
    "desktopEntry"
    "marker"
  ];

  nativeBuildInputs = [
    autoPatchelfHook
    patchelfUnstable
    wrapGAppsHook3
    makeWrapper
  ];
  buildInputs = [
    gtk3
    adwaita-icon-theme
    alsa-lib
    dbus-glib
    libxtst
  ];
  # auto-patchelf adds these to the run path of every dynamic executable: pingsender loads
  # libcurl, gfxtest libpci and libva. lib.getLib names the output that holds the library.
  runtimeDependencies = map lib.getLib [
    curl
    pciutils
    libva
  ];
  appendRunpaths = [ "\${lib.getLib pipewire}/lib" ];
  # Firefox's binaries process their relocations from a fixed offset (relrhack).
  patchelfFlags = [ "--no-clobber-old-sections" ];
  # Run by hand in postFixup, so that vimma-ctl can be put back after it.
  dontAutoPatchelf = true;
  # bin/vimma is wrapped by hand below; the hook would also wrap libexec/vimma-open.
  dontWrapGApps = true;

  installPhase = ''
    runHook preInstall
    mkdir -p "$out/lib"
    cp -r . "$out/lib/vimma"
    # The store is read-only and an update replaces the whole package.
    rm -f "$out/lib/vimma/updater" "$out/lib/vimma/updater.ini" "$out/lib/vimma/update-settings.ini" "$out/lib/vimma/icons/updater.png"
    # Turns Firefox's updater off without a policy, and tells Vimma how it was installed.
    install -Dm644 "$markerPath" "$out/lib/vimma/is-packaged-app"
    install -Dm755 "$vimmaOpenPath" "$out/libexec/vimma-open"
    install -Dm644 "$desktopEntryPath" "${desktopFile}"
    substituteInPlace "${desktopFile}" --replace-fail ${NIX_OUT_PLACEHOLDER} "$out"
    for size in 16 32 48 64 128; do
      install -Dm644 "browser/chrome/icons/default/default$size.png" "$out/share/icons/hicolor/''\${size}x''\${size}/apps/vimma.png"
    done
    runHook postInstall
  '';

  postFixup = ''
    autoPatchelf -- "$out"
    # vimma-ctl is a static-pie binary, which auto-patchelf patches as a library, and the patched
    # one crashes: the release's own copy goes back.
    cp "$NIX_BUILD_TOP/$sourceRoot/vimma-ctl" "$out/lib/vimma/vimma-ctl"

    # MOZ_LEGACY_PROFILES: each update is a new store path, and Firefox keys dedicated profiles
    # by install path. Nothing allows a downgrade, so a rollback meets Firefox's downgrade check.
    makeWrapper "$out/lib/vimma/vimma" "$out/bin/vimma" \\
      --prefix LD_LIBRARY_PATH : "\${lib.makeLibraryPath libs}:\${lib.makeSearchPathOutput "lib" "lib64" libs}" \\
      --suffix GTK_PATH : "\${libcanberra-gtk3}/lib/gtk-3.0" \\
      --suffix PATH : "\${lib.makeBinPath [ xdg-utils ]}" \\
      --set MOZ_LEGACY_PROFILES 1 \\
      --set-default MOZ_ENABLE_WAYLAND 1 \\
      "''\${gappsWrapperArgs[@]}" \\
      --suffix XDG_DATA_DIRS : "\${adwaita-icon-theme}/share"

    # Vimma gives Firefox the vimma-open beside its binary as the launcher, and the desktop entry
    # runs it: it must start the wrapper above, not the bare binary.
    makeWrapper "$out/libexec/vimma-open" "$out/lib/vimma/vimma-open" --set VIMMA_BIN "$out/bin/vimma"
    ln -s ../lib/vimma/vimma-open "$out/bin/vimma-open"
    ln -s ../lib/vimma/vimma-ctl "$out/bin/vimma-ctl"
  '';

  passthru = {
    inherit commit firefoxVersion ffmpeg;
  };

  meta = {
    description = "Keyboard-first web browser built on Firefox";
    homepage = "https://github.com/${input.repo}";
    license = lib.licenses.mpl20;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [ "x86_64-linux" ];
    mainProgram = "vimma";
  };
}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      tarball: { type: "string" },
      commit: { type: "string" },
      out: { type: "string" },
      tag: { type: "string" },
      repo: { type: "string", default: REPO },
    },
  });
  try {
    if (!values.tarball || !values.commit || !values.out) {
      throw new Error("usage: nix.ts --tarball <file> --commit <sha> --out <file>");
    }
    const surfer = JSON.parse(readFileSync(new URL("../../surfer.json", import.meta.url), "utf8"));
    const ini = parseIni(
      execFileSync("tar", ["-xJOf", values.tarball, "vimma/application.ini"], { encoding: "utf8" }),
    ).App;
    if (!ini?.RemotingName)
      throw new Error(`${values.tarball}: application.ini has no RemotingName`);
    const text = nixPackage({
      version: releaseVersion(surfer, values.tag),
      tarballSha256: sha256File(values.tarball),
      commit: values.commit,
      firefoxVersion: String(surfer.version?.version),
      repo: values.repo,
      desktopId: ini.RemotingName,
      desktop: desktopEntry({
        wmClass: ini.RemotingName,
        launcher: `${NIX_OUT_PLACEHOLDER}/lib/vimma/vimma-open`,
      }),
      launcher: readFileSync(LAUNCHER, "utf8"),
    });
    writeFileSync(values.out, text);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
