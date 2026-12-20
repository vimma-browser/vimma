import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { desktopEntry, LAUNCHER, packageMarker } from "../package.ts";
import {
  ffmpegAttrs,
  nixIndented,
  nixPackage,
  NIX_OUT_PLACEHOLDER,
  tarballSha256From,
} from "../nix.ts";

// Spec nix-package, decisions 3 to 6: the Nix package of the release tarball, the release asset
// vimma.nix that nix.yml pushes to vimma-browser/nix as package.nix.
const SHA = "9e9c826be2078a20b29f0d62993dbdb92019d001357e57054136c99bf89f89dd";
const SRI = `sha256-${Buffer.from(SHA, "hex").toString("base64")}`;
const COMMIT = "c91f413acbf2d69f6fcffbab4b327b5319dcd34d";
const LAUNCHER_TEXT = readFileSync(LAUNCHER, "utf8");
const DESKTOP = desktopEntry({
  wmClass: "vimma-vimma",
  launcher: `${NIX_OUT_PLACEHOLDER}/lib/vimma/vimma-open`,
});
const input = {
  version: "0.1.31",
  tarballSha256: SHA,
  commit: COMMIT,
  firefoxVersion: "162.0",
  repo: "vimma-browser/vimma",
  desktopId: "vimma-vimma",
  desktop: DESKTOP,
  launcher: LAUNCHER_TEXT,
};

/**
 * What Nix makes of an indented string's body (the text between `''` and `''`), as Nix 2.35's
 * lexer (`unescapeStr`, src/libexpr/lexer.l) and `stripIndentation`
 * (src/libexpr/include/nix/expr/parser-state.hh) read it. It throws on an interpolation and on a
 * `''` that would end the string early, the two ways a text could add code to the expression.
 * The smoke test (tools/package/nix-smoke.sh) checks the same round trip through Nix itself.
 */
function nixUnindent(body: string): string {
  // Each piece is a character with whether it was escaped: an escaped character counts as more
  // than a space when Nix measures indentation.
  const pieces: { c: string; escaped: boolean }[] = [];
  for (let i = 0; i < body.length;) {
    if (body.startsWith("'''", i)) {
      pieces.push({ c: "'", escaped: true }, { c: "'", escaped: true });
      i += 3;
    } else if (body.startsWith("''$", i)) {
      pieces.push({ c: "$", escaped: true });
      i += 3;
    } else if (body.startsWith("''\\", i)) {
      const next = body[i + 3];
      if (next === undefined) throw new Error("''\\ at the end");
      const map: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
      pieces.push({ c: map[next] ?? next, escaped: true });
      i += 4;
    } else if (body.startsWith("''", i)) {
      throw new Error(`'' at ${i} ends the string early`);
    } else if (body.startsWith("${", i)) {
      throw new Error(`\${ at ${i} starts an interpolation`);
    } else {
      pieces.push({ c: body[i] as string, escaped: false });
      i += 1;
    }
  }
  const lines: { c: string; escaped: boolean }[][] = [[]];
  for (const p of pieces) {
    (lines.at(-1) as { c: string; escaped: boolean }[]).push(p);
    if (p.c === "\n" && !p.escaped) lines.push([]);
  }
  const blank = (line: { c: string; escaped: boolean }[]) =>
    line.every((p) => (p.c === " " || p.c === "\n") && !p.escaped);
  // The opening line, after `''`, is dropped when it holds only spaces.
  if (lines.length > 1 && blank(lines[0] as { c: string; escaped: boolean }[])) lines.shift();
  let min = Infinity;
  for (const line of lines) {
    if (blank(line)) continue;
    let n = 0;
    while (line[n]?.c === " " && !line[n]?.escaped) n++;
    min = Math.min(min, n);
  }
  if (min === Infinity) min = Infinity;
  const stripped = lines.map((line) => {
    let n = 0;
    while (n < min && line[n]?.c === " " && !line[n]?.escaped) n++;
    return line.slice(n);
  });
  const last = stripped.at(-1) as { c: string; escaped: boolean }[];
  if (last.length > 0 && last.every((p) => p.c === " " && !p.escaped)) stripped.pop();
  return stripped.map((line) => line.map((p) => p.c).join("")).join("");
}

/** The body of the indented string an expression gives `name`. */
function stringBody(text: string, name: string): string {
  const start = text.indexOf(`  ${name} = ''\n`);
  if (start < 0) throw new Error(`no ${name}`);
  const from = start + `  ${name} = ''`.length;
  // The string ends at the first `''` that is not part of an escape.
  for (let i = from; i < text.length;) {
    if (text.startsWith("'''", i)) i += 3;
    else if (text.startsWith("''$", i)) i += 3;
    else if (text.startsWith("''\\", i)) i += 4;
    else if (text.startsWith("''", i)) return text.slice(from, i);
    else i += 1;
  }
  throw new Error(`${name} never ends`);
}

const roundTrip = (text: string, indent = "    ") => nixUnindent(`\n${nixIndented(text, indent)}`);

describe("nixPackage", () => {
  const text = nixPackage(input);

  it("renders the version, the tarball's release URL and its SRI hash from its SHA256SUMS line", () => {
    const sums = `${"0".repeat(64)}  PKGBUILD\n${SHA}  vimma-0.1.31-linux-x86_64.tar.xz\n`;
    const fromSums = nixPackage({ ...input, tarballSha256: tarballSha256From(sums, "0.1.31") });
    expect(fromSums).toBe(text);
    expect(text).toContain('  version = "0.1.31";\n');
    expect(text).toContain(
      '    url = "https://github.com/vimma-browser/vimma/releases/download/v${version}/vimma-${version}-linux-x86_64.tar.xz";\n',
    );
    expect(text).toContain(`    hash = "${SRI}";\n`);
    expect(() => tarballSha256From(sums, "0.1.30")).toThrow(/vimma-0\.1\.30-linux-x86_64/);
  });

  it("refuses a version that is not X.Y.Z, a pre-release included", () => {
    for (const bad of ["0.1.31-rc.1", "0.1", "v0.1.31", '0.1.31"', "0.1.31\n"]) {
      expect(() => nixPackage({ ...input, version: bad }), bad).toThrow(/version/);
    }
  });

  it("refuses a hash that is not 64 lower-case hex digits", () => {
    for (const bad of [SHA.toUpperCase(), SHA.slice(1), `${SHA}0`, SRI]) {
      expect(() => nixPackage({ ...input, tarballSha256: bad }), bad).toThrow(/sha256/);
    }
  });

  it("refuses a commit that is not 40 lower-case hex digits", () => {
    for (const bad of [COMMIT.toUpperCase(), COMMIT.slice(1), "main", `${COMMIT}"`]) {
      expect(() => nixPackage({ ...input, commit: bad }), bad).toThrow(/commit/);
    }
  });

  it("refuses a Firefox version that is not digits and dots", () => {
    for (const bad of ["162.0b1", "", ".", "162..0", '162.0"', "162.0 "]) {
      expect(() => nixPackage({ ...input, firefoxVersion: bad }), bad).toThrow(/Firefox/);
    }
  });

  it.each(["vimma", 'evil/repo"', "a/b c", "owner/name${x}", "a/b/c"])("refuses repo %j", (bad) => {
    expect(() => nixPackage({ ...input, repo: bad })).toThrow(/owner\/name/);
  });

  it("refuses a desktop file ID outside [A-Za-z0-9._-]", () => {
    for (const bad of ["vimma vimma", "vimma/vimma", 'v"', "v${x}", ""]) {
      expect(() => nixPackage({ ...input, desktopId: bad }), bad).toThrow(/desktop/);
    }
  });

  it("records the commit the release was built from", () => {
    expect(text).toContain(`  commit = "${COMMIT}";\n`);
    expect(text).toMatch(/passthru = \{[^}]*\binherit commit firefoxVersion ffmpeg;/s);
    expect(text).toContain('  firefoxVersion = "162.0";\n');
  });

  it("the desktop entry's Exec, after the build's substitution, is the store's lib/vimma/vimma-open", () => {
    const entry = nixUnindent(stringBody(text, "desktopEntry"));
    expect(entry).toBe(DESKTOP);
    const out = "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-vimma-0.1.31";
    expect(entry.replaceAll(NIX_OUT_PLACEHOLDER, out)).toMatch(
      new RegExp(`^Exec=${out}/lib/vimma/vimma-open %u$`, "m"),
    );
    expect(text).toContain(
      'install -Dm644 "$desktopEntryPath" "$out/share/applications/vimma-vimma.desktop"',
    );
    expect(text).toContain(
      `substituteInPlace "$out/share/applications/vimma-vimma.desktop" --replace-fail ${NIX_OUT_PLACEHOLDER} "$out"`,
    );
  });

  it('writes the marker packageMarker("nix") gives', () => {
    expect(packageMarker("nix")).toBe("vimma-package=nix\n");
    expect(nixUnindent(stringBody(text, "marker"))).toBe(packageMarker("nix"));
    expect(text).toContain('install -Dm644 "$markerPath" "$out/lib/vimma/is-packaged-app"');
    expect(text).toMatch(/passAsFile = \[\n\s+"vimmaOpen"\n\s+"desktopEntry"\n\s+"marker"\n\s+\];/);
  });

  it("embeds vimma-open.sh so that unescaping the Nix string gives it back byte for byte", () => {
    expect(nixUnindent(stringBody(text, "vimmaOpen"))).toBe(LAUNCHER_TEXT);
  });

  it("wraps vimma with exactly the environment of decision 5, without MOZ_ALLOW_DOWNGRADE", () => {
    const wrap = /makeWrapper "\$out\/lib\/vimma\/vimma" "\$out\/bin\/vimma" \\\n([^]*?)\n\n/.exec(
      text,
    )?.[1];
    expect(wrap).toBeDefined();
    expect((wrap as string).split(" \\\n").map((s) => s.trim())).toEqual([
      '--prefix LD_LIBRARY_PATH : "${lib.makeLibraryPath libs}:${lib.makeSearchPathOutput "lib" "lib64" libs}"',
      '--suffix GTK_PATH : "${libcanberra-gtk3}/lib/gtk-3.0"',
      '--suffix PATH : "${lib.makeBinPath [ xdg-utils ]}"',
      "--set MOZ_LEGACY_PROFILES 1",
      "--set-default MOZ_ENABLE_WAYLAND 1",
      // A bash array in a Nix indented string: ''${ keeps Nix from reading it.
      `"''\${gappsWrapperArgs[@]}"`,
      '--suffix XDG_DATA_DIRS : "${adwaita-icon-theme}/share"',
    ]);
    const libs = /^ {2}libs = \[\n([^\]]*)\n {2}\];$/m.exec(text)?.[1];
    expect(libs?.split("\n").map((s) => s.trim())).toEqual([
      "udev",
      "libva",
      "libgbm",
      "libnotify",
      "libdbusmenu-gtk3",
      "libxscrnsaver",
      "cups",
      "pciutils",
      "vulkan-loader",
      "speechd-minimal",
      "ffmpeg",
      "libkrb5",
      "libglvnd",
      "libpulseaudio",
      "libcanberra-gtk3",
    ]);
    expect(text).not.toContain("MOZ_ALLOW_DOWNGRADE");
    expect(text).not.toContain("MOZ_APP_LAUNCHER");
    expect(text).not.toContain("policies.json");
    expect(text).not.toContain("mozilla.cfg");
    expect(text).toContain("  dontWrapGApps = true;\n");
  });

  it("patches the ELF files as firefox-bin does, naming each run-time library's lib output", () => {
    expect(text).toMatch(
      /nativeBuildInputs = \[[^\]]*\bautoPatchelfHook\b[^\]]*\bpatchelfUnstable\b/s,
    );
    expect(text).toContain('  patchelfFlags = [ "--no-clobber-old-sections" ];\n');
    expect(text).toMatch(/buildInputs = \[[^\]]*\balsa-lib\b/s);
    expect(text).toContain(
      "  runtimeDependencies = map lib.getLib [\n    curl\n    pciutils\n    libva\n  ];\n",
    );
    expect(text).toContain('  appendRunpaths = [ "${lib.getLib pipewire}/lib" ];\n');
  });

  it("installs the script as libexec/vimma-open and wraps it as lib/vimma/vimma-open with VIMMA_BIN", () => {
    expect(text).toContain('install -Dm755 "$vimmaOpenPath" "$out/libexec/vimma-open"');
    expect(text).toContain(
      'makeWrapper "$out/libexec/vimma-open" "$out/lib/vimma/vimma-open" --set VIMMA_BIN "$out/bin/vimma"',
    );
    expect(text).toContain('ln -s ../lib/vimma/vimma-open "$out/bin/vimma-open"');
    expect(text).toContain('ln -s ../lib/vimma/vimma-ctl "$out/bin/vimma-ctl"');
  });

  it("puts the release's vimma-ctl back after autoPatchelf", () => {
    expect(text).toContain("  dontAutoPatchelf = true;\n");
    const fixup = stringBody(text, "postFixup");
    const patch = fixup.indexOf('autoPatchelf -- "$out"');
    const restore = fixup.indexOf(
      'cp "$NIX_BUILD_TOP/$sourceRoot/vimma-ctl" "$out/lib/vimma/vimma-ctl"',
    );
    expect(patch).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(patch);
  });

  it("takes FFmpeg as optional arguments, newest first, only majors Firefox names, never ffmpeg", () => {
    expect(ffmpegAttrs("162.0")).toEqual([
      "ffmpeg_9",
      "ffmpeg_8",
      "ffmpeg_7",
      "ffmpeg_6",
      "ffmpeg_4",
    ]);
    // libavcodec 63 from Firefox 153.1 (wrapper.nix:87-92); 62 and older in every Firefox Vimma ships.
    expect(ffmpegAttrs("153.1")).toEqual([
      "ffmpeg_9",
      "ffmpeg_8",
      "ffmpeg_7",
      "ffmpeg_6",
      "ffmpeg_4",
    ]);
    expect(ffmpegAttrs("153.0.1")).toEqual(["ffmpeg_8", "ffmpeg_7", "ffmpeg_6", "ffmpeg_4"]);
    for (const attr of ffmpegAttrs("162.0")) expect(text).toContain(`  ${attr} ? null,\n`);
    expect(text).toMatch(
      /ffmpegs = \[\n\s+ffmpeg_9\n\s+ffmpeg_8\n\s+ffmpeg_7\n\s+ffmpeg_6\n\s+ffmpeg_4\n\s+\];/,
    );
    expect(text).toContain("lib.findFirst (p: p != null)");
    expect(text).toMatch(
      /throw "vimma: this nixpkgs has none of ffmpeg_9, ffmpeg_8, ffmpeg_7, ffmpeg_6, ffmpeg_4/,
    );
    expect(text).not.toMatch(/\bffmpeg\s*[,?]/);
    expect(text).not.toMatch(/\bffmpeg_5\b/);
  });

  it("removes the updater files and installs the 16 to 128 px icons", () => {
    expect(text).toContain(
      'rm -f "$out/lib/vimma/updater" "$out/lib/vimma/updater.ini" "$out/lib/vimma/update-settings.ini" "$out/lib/vimma/icons/updater.png"',
    );
    expect(text).toContain("for size in 16 32 48 64 128; do");
    expect(text).toContain(
      `install -Dm644 "browser/chrome/icons/default/default$size.png" "$out/share/icons/hicolor/''\${size}x''\${size}/apps/vimma.png"`,
    );
  });

  it("offers x86_64-linux only", () => {
    expect(text).toContain('    platforms = [ "x86_64-linux" ];\n');
    expect(text).toContain("    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];\n");
  });

  it("is a valid Nix expression, when nix-instantiate is installed", () => {
    const probe = spawnSync("nix-instantiate", ["--version"]);
    if (probe.error) return;
    const r = spawnSync("nix-instantiate", ["--parse", "-"], { input: text });
    expect(r.status, r.stderr?.toString()).toBe(0);
  });
});

describe("nixIndented", () => {
  it("escapes '' as ''', ${ as ''${, and a ' before ${ or at the end as ''\\'", () => {
    expect(nixIndented("a''b", "")).toBe("a'''b");
    expect(nixIndented("a${b}", "")).toBe("a''${b}");
    expect(nixIndented("'${b}", "")).toBe("''\\'''${b}");
    expect(nixIndented("a'", "")).toBe("a''\\'");
    // A ' anywhere else stays itself.
    expect(nixIndented("it's $x {y}", "")).toBe("it's $x {y}");
  });

  it("applies the quoting rules in one pass, left to right", () => {
    // ''' is '' then a lone ' at the end; ''${ is '' then ${.
    expect(nixIndented("'''", "")).toBe("'''''\\'");
    expect(nixIndented("''${", "")).toBe("'''''${");
    expect(nixIndented("'''${", "")).toBe("'''''\\'''${");
    for (const text of ["'''", "''${", "'''${", "$${x}", "''\\n", "'$", "'{", "x'${'${'"]) {
      expect(roundTrip(text), JSON.stringify(text)).toBe(text);
    }
  });

  it("keeps a text of only spaces and newlines, indented lines and a space-only last line, with ''\\ ", () => {
    expect(nixIndented("  a\n b\n", "")).toBe("''\\  a\n b\n");
    expect(nixIndented("a\n  b\n", "    ")).toBe("    a\n    ''\\  b\n");
    expect(nixIndented("a\n  ", "")).toBe("a\n''\\  ");
    // The first rule's escape is also the last line's.
    expect(nixIndented("a\n  ", "  ")).toBe("  a\n  ''\\  ");
    for (const text of [
      "",
      "\n",
      " ",
      "  \n \n",
      "\n\n  ",
      "  a\n",
      "    a\n  b\n",
      "a\n  ",
      "a\n\tb\n",
      "\ta\r\n",
      "a\n \n b",
      "x'",
      "é ünïcödé\n",
    ]) {
      for (const indent of ["", "  ", "    "]) {
        expect(roundTrip(text, indent), `${JSON.stringify(text)} at ${indent.length}`).toBe(text);
      }
    }
  });

  it("round-trips every text of up to five characters over space, newline, ' and $", () => {
    const alphabet = [" ", "\n", "'", "$", "{", "a"];
    let texts = [""];
    for (let n = 0; n < 5; n++) {
      texts = texts.flatMap((t) => alphabet.map((c) => t + c));
      for (const text of texts) expect(roundTrip(text), JSON.stringify(text)).toBe(text);
    }
  });

  it("refuses text with a NUL byte", () => {
    expect(() => nixIndented("a\0b", "")).toThrow(/NUL/);
    expect(() => nixPackage({ ...input, launcher: "#!/bin/sh\n\0" })).toThrow(/NUL/);
    expect(() => nixPackage({ ...input, desktop: `${DESKTOP}\0` })).toThrow(/NUL/);
  });
});

describe("the command line", () => {
  it("is documented at the top of nix.ts", () => {
    const source = readFileSync(fileURLToPath(new URL("../nix.ts", import.meta.url)), "utf8");
    expect(source).toMatch(
      /node tools\/package\/nix\.ts --tarball <[^>]+> --commit <[^>]+> --out <[^>]+>/,
    );
  });
});
