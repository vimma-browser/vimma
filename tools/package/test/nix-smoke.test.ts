import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";

// Spec nix-package, Tests: the smoke script that builds the Nix package and checks it, run on a
// stub tarball by pkgbuild.yml's nix job and, from sub-PR 4, on the release tarball by nix.yml's
// check job and by the Nix repository's check.
const SCRIPT = fileURLToPath(new URL("../nix-smoke.sh", import.meta.url));
const script = readFileSync(SCRIPT, "utf8");
const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/**
 * A package tree with ELF files (by their first four bytes) whose run paths a stub patchelf
 * reports from a side file, `<file>.rpath`.
 */
function fixture(rpaths: Record<string, string>) {
  const dir = tempDir("vimma-nix-runpath-");
  const pkg = join(dir, "pkg");
  const bin = join(dir, "bin");
  mkdirSync(join(pkg, "lib/vimma"), { recursive: true });
  mkdirSync(join(pkg, "lib/vimma/gmp-clearkey"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(
    join(bin, "patchelf"),
    '#!/bin/sh\n[ "$1" = --print-rpath ] || exit 2\ncat "$2.rpath" 2>/dev/null || true\n',
  );
  chmodSync(join(bin, "patchelf"), 0o755);
  for (const [file, rpath] of Object.entries(rpaths)) {
    writeFileSync(join(pkg, file), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));
    writeFileSync(join(pkg, `${file}.rpath`), rpath);
  }
  // Not an ELF file: never asked for its run path, whatever its side file says.
  writeFileSync(join(pkg, "lib/vimma/vimma-open"), "#!/bin/sh\n");
  writeFileSync(join(pkg, "lib/vimma/vimma-open.rpath"), "/missing");
  return { pkg, bin, dir };
}

function checkRunpaths(rpaths: Record<string, string>, extra: (pkg: string) => void = () => {}) {
  const { pkg, bin } = fixture(rpaths);
  extra(pkg);
  return spawnSync("bash", [SCRIPT, "--check-runpaths", pkg], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
}

describe("nix-smoke.sh", () => {
  it("is valid bash", () => {
    const r = spawnSync("bash", ["-n"], { input: script });
    expect(r.status, r.stderr?.toString()).toBe(0);
  });

  it("the run-path check fails on an ELF file whose run path names a missing folder, $ORIGIN resolved", () => {
    const r = checkRunpaths({
      "lib/vimma/libxul.so": "$ORIGIN:$ORIGIN/gmp-clearkey",
      "lib/vimma/pingsender": "$ORIGIN/../missing:$ORIGIN",
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(
      /lib\/vimma\/pingsender: run path folder .*\/missing does not exist/,
    );
    expect(r.stdout + r.stderr).not.toMatch(/libxul\.so/);
    expect(r.stdout + r.stderr).not.toMatch(/vimma-open/);

    const absolute = checkRunpaths({ "lib/vimma/vimma-bin": "/nowhere/lib" });
    expect(absolute.status).not.toBe(0);
    expect(absolute.stdout + absolute.stderr).toMatch(/\/nowhere\/lib does not exist/);
  });

  it("the run-path check passes when each folder exists", () => {
    const r = checkRunpaths({
      "lib/vimma/libxul.so": "$ORIGIN:$ORIGIN/gmp-clearkey",
      "lib/vimma/vimma-bin": "${ORIGIN}",
      "lib/vimma/gmp-clearkey/libclearkey.so": "",
      "lib/vimma/vimma-ctl": "",
    });
    expect(r.stdout + r.stderr).toMatch(/run paths: 4 ELF files, every folder exists/);
    expect(r.status, r.stderr).toBe(0);
  });

  it("needs only bash and Nix outside --stub: no Node and no repository tool", () => {
    // Everything before the stub's own block, and the checks after it.
    const stub = /^if \[ "\$stub" = 1 \]; then\n[^]*?\nfi$/m.exec(script)?.[0] ?? "";
    expect(stub).toContain("node ");
    const rest = script.replace(stub, "").replace(/^\s*#.*$/gm, "");
    // A path into this repository's tools/, other than the two files the Nix repository's check
    // checks out beside this script ($tools/ is the Nix tool set).
    expect(rest).not.toMatch(
      /\bnode\b|\bnpm\b|\bnpx\b|(?<![$\w])tools\/(?!package\/vimma-open\.sh|package\/nixpkgs\.json)/,
    );
    // Xvfb, the D-Bus daemon, desktop-file-validate and patchelf come from the pinned nixpkgs.
    expect(script).toMatch(/xvfb\s+dbus\s+desktop-file-utils\s+patchelf/);
  });

  it("adds a release tarball to the store under its asset name, so that nothing is downloaded", () => {
    expect(script).toContain('nix-store --add-fixed sha256 "$tarball"');
  });

  it("builds against the nixpkgs pin unless given another nixpkgs", () => {
    expect(script).toContain('pin="$here/nixpkgs.json"');
    expect(script).toContain("builtins.fetchTarball");
    expect(script).toContain('"https://github.com/NixOS/nixpkgs/archive/${pin.rev}.tar.gz"');
  });

  it("checks the version line, vimma-ctl, the marker, the updater files and policies.json", () => {
    expect(script).toContain('[ "$("$a/bin/vimma" --version)" = "$expected" ]');
    expect(script).toContain('"$a/bin/vimma-ctl" --version');
    expect(script).toContain('[ "$(cat "$a/lib/vimma/is-packaged-app")" = vimma-package=nix ]');
    expect(script).toContain('test ! -e "$a/lib/vimma/distribution/policies.json"');
    for (const f of ["updater", "updater.ini", "update-settings.ini", "icons/updater.png"]) {
      expect(script).toContain(`"$a/lib/vimma/${f}"`);
    }
  });

  it("checks the desktop entry and that vimma-open survives the round trip through Nix", () => {
    expect(script).toContain('desktop-file-validate "$a/share/applications/vimma-vimma.desktop"');
    expect(script).toContain('grep -qx "Exec=$a/lib/vimma/vimma-open %u"');
    expect(script).toMatch(
      /cmp <\(tail -n \+2 "\$a\/libexec\/vimma-open"\) <\(tail -n \+2 "\$here\/vimma-open\.sh"\)/,
    );
  });

  it("on a release tarball: libxul's run path, the profile across two builds, downgrades and FFmpeg", () => {
    expect(script).toContain('--print-rpath "$a/lib/vimma/libxul.so"');
    expect(script).toMatch(/\[Install/);
    expect(script).toContain('cmp "$work/profiles.ini.a" "$root/profiles.ini"');
    expect(script).toContain("MOZ_LEGACY_PROFILES=1");
    expect(script).toContain("--allow-downgrade");
    expect(script).toContain("libavcodec.so.$major");
  });
});

describe("the nixpkgs pin", () => {
  const pin = JSON.parse(read("tools/package/nixpkgs.json"));

  it("names a revision of a NixOS stable branch by its commit and its hash", () => {
    expect(Object.keys(pin).sort()).toEqual(["branch", "rev", "sha256"]);
    expect(pin.branch).toMatch(/^nixos-\d\d\.(05|11)$/);
    expect(pin.rev).toMatch(/^[0-9a-f]{40}$/);
    expect(pin.sha256).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
  });
});

describe("install-nix.sh", () => {
  const installer = read("tools/package/install-nix.sh");

  it("is valid bash", () => {
    const r = spawnSync("bash", ["-n"], { input: installer });
    expect(r.status, r.stderr?.toString()).toBe(0);
  });

  it("installs Nix from its official tarball, pinned by version and SHA-256", () => {
    expect(installer).toMatch(/^NIX_VERSION=\d+\.\d+\.\d+$/m);
    expect(installer).toMatch(/^NIX_SHA256=[0-9a-f]{64}$/m);
    expect(installer).toContain(
      '"https://releases.nixos.org/nix/nix-${NIX_VERSION}/nix-${NIX_VERSION}-x86_64-linux.tar.xz"',
    );
    expect(installer).toContain('echo "$NIX_SHA256  $tarball" | sha256sum --check');
    // The tarball's own installer, never the install script from the web.
    expect(installer).not.toMatch(/curl[^\n]*\| *(sh|bash)/);
    expect(installer).toMatch(/\/install" --daemon --yes --no-channel-add/);
  });
});
