// docs/specs/release-pgo-lto.md, decisions 1 to 3 and behaviours 1, 4 and 5: configs/common/mozconfig
// adds Mozilla's profile and cross-language LTO only when VIMMA_PGO=use names a profile file, and
// otherwise produces exactly the configure options it produced before. Sources the real
// mozconfigs under sh with ac_add_options and mk_add_options stubbed, as mach does, like
// mozconfig-updater.test.ts.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./temp-dir.ts";
import { artifactMozconfig } from "../artifact-build/artifact-build.ts";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const COMMON = read("configs/common/mozconfig");
const LINUX = read("configs/linux/mozconfig");
const MACOS = read("configs/macos/mozconfig");
const PGO = /profile|lto|pgo/i;

/** A topsrcdir with the version files the mozconfig checks for. */
function srcdir() {
  const dir = join(tempDir("vimma-mozconfig-pgo-"), "engine");
  mkdirSync(join(dir, "browser/config/vimma"), { recursive: true });
  for (const f of ["version.txt", "version_display.txt"]) {
    writeFileSync(join(dir, "browser/config/vimma", f), "162.0.2\n");
  }
  return dir;
}

/** A non-empty profile file at an absolute path. */
function profile() {
  const file = join(tempDir("vimma-pgo-profile-"), "merged.profdata");
  writeFileSync(file, "profdata");
  return file;
}

/** Sources `text` as mach would and returns the ac_add_options it passed, in order. */
function source(text: string, env: Record<string, string> = {}) {
  const dir = tempDir("vimma-mozconfig-pgo-run-");
  const file = join(dir, "mozconfig");
  writeFileSync(file, text);
  const script = [
    "ac_add_options() { printf 'AC %s\\n' \"$*\"; }",
    "mk_add_options() { printf 'MK %s\\n' \"$*\"; }",
    `. "${file}"`,
  ].join("\n");
  const r = spawnSync("sh", ["-c", script], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      topsrcdir: srcdir(),
      VIMMA_SAFEBROWSING_KEYFILE: "",
      ...env,
    },
  });
  const options = r.stdout.split("\n").filter((l) => /^(AC|MK) /.test(l));
  return { status: r.status, options, stderr: r.stderr };
}

/**
 * The Linux build's mozconfig as Surfer writes it: common, then the platform's. The macOS one is
 * the same with its own platform file.
 */
const linux = COMMON + "\n" + LINUX;
const macos = COMMON + "\n" + MACOS;

/**
 * The configure options both mozconfigs gave before VIMMA_PGO existed, recorded from the commit
 * that added it. A change here is a change to every nightly, pull-request and local build.
 */
const LINUX_BEFORE = [
  "AC --with-app-name=",
  "AC --enable-bootstrap",
  "AC --disable-crashreporter",
  "AC --with-version-file-path=browser/config/vimma",
  "AC --disable-updater",
  "AC --enable-application=browser",
  "AC --enable-hardening",
  "AC --enable-rust-simd",
  "AC --enable-release",
  "AC --enable-optimize",
  "AC --with-ccache=sccache",
  "AC --disable-debug",
  "AC --disable-debug-symbols",
];
const MACOS_BEFORE = [
  ...LINUX_BEFORE,
  "MK MOZ_MAKE_FLAGS=-j4",
  "AC --target=aarch64-apple-darwin",
  "AC --with-distribution-id=dev.vimma",
];

describe("configs/common/mozconfig: VIMMA_PGO", () => {
  it("VIMMA_PGO unset adds no option", () => {
    const r = source(linux);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.options).toEqual(LINUX_BEFORE);
    // An empty value is unset, as the trial workflow passes it for a baseline run.
    expect(source(linux, { VIMMA_PGO: "" }).options).toEqual(LINUX_BEFORE);
    const mac = source(macos);
    expect(mac.status).toBe(0);
    expect(mac.options).toEqual(MACOS_BEFORE);
  });

  it("VIMMA_PGO=use adds profile-use, lto and the profile path", () => {
    const file = profile();
    const r = source(linux, { VIMMA_PGO: "use", VIMMA_PGO_PROFILE: file });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.options.filter((o) => PGO.test(o))).toEqual([
      "AC --enable-profile-use=cross",
      "AC --enable-lto=cross",
      `AC --with-pgo-profile-path=${file}`,
    ]);
    // Everything else stays as it was: the options are added, never swapped for others.
    expect(r.options.filter((o) => !PGO.test(o))).toEqual(LINUX_BEFORE);
  });

  it("VIMMA_PGO=use without a profile stops configure", () => {
    const dir = tempDir("vimma-pgo-missing-");
    const empty = join(dir, "empty.profdata");
    writeFileSync(empty, "");
    for (const [path, named] of [
      [undefined, "VIMMA_PGO_PROFILE"],
      ["", "VIMMA_PGO_PROFILE"],
      [join(dir, "missing.profdata"), join(dir, "missing.profdata")],
      [empty, empty],
      [dir, dir],
      ["merged.profdata", "merged.profdata"],
    ] as const) {
      const env: Record<string, string> = { VIMMA_PGO: "use" };
      if (path !== undefined) env.VIMMA_PGO_PROFILE = path;
      const r = source(linux, env);
      expect(r.status, String(path)).not.toBe(0);
      expect(r.stderr, String(path)).toContain(named);
      expect(
        r.options.filter((o) => PGO.test(o)),
        String(path),
      ).toEqual([]);
    }
  });

  // mach's loader echoes each option unquoted, so a path with spaces or glob characters could
  // reach configure as another path than the one checked.
  it("VIMMA_PGO=use refuses a profile path that the shell would split or expand", () => {
    const dir = tempDir("vimma-pgo-odd-");
    for (const name of ["two words.profdata", "star*.profdata", "back\\slash.profdata"]) {
      const file = join(dir, name);
      writeFileSync(file, "profdata");
      const r = source(linux, { VIMMA_PGO: "use", VIMMA_PGO_PROFILE: file });
      expect(r.status, name).not.toBe(0);
      expect(r.stderr, name).toContain("VIMMA_PGO_PROFILE");
      expect(
        r.options.filter((o) => PGO.test(o)),
        name,
      ).toEqual([]);
    }
  });

  it("an unknown VIMMA_PGO value stops configure", () => {
    for (const value of ["1", "true", "generate", "USE", "use "]) {
      const r = source(linux, { VIMMA_PGO: value, VIMMA_PGO_PROFILE: profile() });
      expect(r.status, value).not.toBe(0);
      expect(r.stderr, value).toContain("VIMMA_PGO");
    }
  });

  it("stays valid shell in the artifact build (ADR-010), which never sets it", () => {
    const r = source(artifactMozconfig(linux));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.options.filter((o) => PGO.test(o))).toEqual([]);
  });
});
