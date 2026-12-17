import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";
import { cask } from "../cask.ts";

// Spec macos-homebrew, decisions 4 to 9: the Homebrew cask, a release asset that homebrew.yml
// pushes to vimma-browser/homebrew-tap as Casks/vimma.rb.
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const surfer = JSON.parse(readFileSync(join(repo, "surfer.json"), "utf8"));
const VERSION = surfer.brands.vimma.release.displayVersion;
const SHA = "a".repeat(64);
const input = { version: "0.1.6", dmgSha256: SHA, repo: "vimma-browser/vimma" };

describe("cask", () => {
  const text = cask(input);

  it("names the release dmg for the version and pins its sha256", () => {
    expect(text).toMatch(/^cask "vimma" do\n/);
    expect(text).toContain('  version "0.1.6"\n');
    expect(text).toContain(`  sha256 "${SHA}"\n`);
    expect(text).toContain(
      '  url "https://github.com/vimma-browser/vimma/releases/download/v#{version}/vimma-#{version}-macos-aarch64.dmg"\n',
    );
  });

  it("refuses a pre-release, a version that is not SemVer, and a bad sha256", () => {
    expect(() => cask({ ...input, version: "0.1.6-rc.1" })).toThrow(/pre-release/);
    expect(() => cask({ ...input, version: '0.1.6"' })).toThrow(/version/);
    expect(() => cask({ ...input, dmgSha256: "A".repeat(64) })).toThrow(/sha256/);
    expect(() => cask({ ...input, dmgSha256: "a".repeat(63) })).toThrow(/sha256/);
  });

  it.each(["vimma", 'evil/repo"', "a/b c", "owner/name#{x}"])("refuses repo %j", (bad) => {
    expect(() => cask({ ...input, repo: bad })).toThrow(/owner\/name/);
  });

  it("declares arm64, the minimum macOS, the app and the vimma binary, and no flight blocks", () => {
    expect(text).toContain("  depends_on arch: :arm64\n");
    expect(text).toContain("  depends_on macos: :sequoia\n");
    expect(text).toContain('  app "Vimma.app"\n');
    // the bundle's wrapper, not its binary: started through a link from outside the bundle,
    // Firefox's launcher finds no XPCOM (#2461)
    expect(text).toContain('  binary "#{appdir}/Vimma.app/Contents/Resources/bin/vimma"\n');
    expect(text).not.toContain('binary "#{appdir}/Vimma.app/Contents/MacOS/vimma"\n');
    // vimma-ctl ships inside the app (spec ship-vimma-ctl) and goes on the PATH beside vimma
    expect(text).toContain('  binary "#{appdir}/Vimma.app/Contents/MacOS/vimma-ctl"\n');
    // vimma-open lives in the bundle's Resources (app-routes, Delivery item 4), so that
    // `BROWSER=vimma-open` names the terminal behind a command-line tool's link
    expect(text).toContain('  binary "#{appdir}/Vimma.app/Contents/Resources/vimma-open"\n');
    // Vimma has no macOS updater, so brew upgrade replaces the app (decision 7)
    expect(text).not.toMatch(/auto_updates true/);
    expect(text).not.toMatch(/preflight|postflight|installer |script:/);
    expect(text).toContain("  livecheck do\n    url :url\n    strategy :github_latest\n  end\n");
  });

  // The bundle identifier is surfer.json's appId (spec macos-homebrew, open question 4).
  it("quits and zaps by surfer.json's bundle identifier", () => {
    const id = surfer.appId;
    expect(id).toBe("dev.vimma.browser");
    expect(text).toContain(`  uninstall quit: "${id}"\n`);
    expect(text).toContain(`"~/Library/Preferences/${id}.plist"`);
    expect(text).toContain(`"~/Library/Saved Application State/${id}.savedState"`);
  });

  it("zaps Application Support and Caches, never ~/.config/vimma", () => {
    const zap = text.slice(text.indexOf("  zap trash: ["), text.indexOf("  ]\n") + 4);
    expect(zap).toContain('"~/Library/Application Support/Vimma"');
    expect(zap).toContain('"~/Library/Caches/Vimma"');
    expect(text).not.toContain(".config");
  });

  // Homebrew deprecates --no-quarantine as a circumvention of macOS security (Research).
  it("caveats point to Open Anyway, never to xattr or --no-quarantine", () => {
    const caveats = text.slice(text.indexOf("  caveats <<~EOS\n"));
    expect(caveats).toContain("Open Anyway");
    expect(caveats).toContain("Privacy & Security");
    expect(text).not.toMatch(/xattr|quarantine/);
  });

  // Spec macos-build, sub-PR 7: a notarised app opens like any other, so its cask needs no note.
  it("a notarised release's cask has no caveats and is otherwise the same", () => {
    const notarised = cask({ ...input, notarised: true });
    expect(notarised).not.toMatch(/caveats|Open Anyway|notarised/);
    expect(notarised).toBe(text.slice(0, text.indexOf("\n  caveats <<~EOS\n")) + "end\n");
  });
});

describe("cask.ts", () => {
  const script = join(repo, "tools/package/cask.ts");
  const run = (args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("writes the cask for surfer.json's version with the dmg's SHA-256", () => {
    const dir = tempDir("vimma-cask-");
    const dmg = join(dir, "vimma.dmg");
    writeFileSync(dmg, "not really a dmg\n");
    const out = join(dir, "vimma.rb");
    const result = run(["--tag", `v${VERSION}`, "--dmg", dmg, "--out", out]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const sha = createHash("sha256").update("not really a dmg\n").digest("hex");
    expect(readFileSync(out, "utf8")).toBe(
      cask({ version: VERSION, dmgSha256: sha, repo: "vimma-browser/vimma" }),
    );
  });

  it("--notarised writes the cask without caveats", () => {
    const dir = tempDir("vimma-cask-");
    const dmg = join(dir, "vimma.dmg");
    writeFileSync(dmg, "signed dmg\n");
    const out = join(dir, "vimma.rb");
    const result = run(["--notarised", "--tag", `v${VERSION}`, "--dmg", dmg, "--out", out]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const sha = createHash("sha256").update("signed dmg\n").digest("hex");
    expect(readFileSync(out, "utf8")).toBe(
      cask({ version: VERSION, dmgSha256: sha, repo: "vimma-browser/vimma", notarised: true }),
    );
  });

  it("refuses a tag that is not surfer.json's version", () => {
    const dir = tempDir("vimma-cask-");
    const dmg = join(dir, "vimma.dmg");
    writeFileSync(dmg, "x");
    const result = run(["--tag", "v0.0.0", "--dmg", dmg, "--out", join(dir, "vimma.rb")]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/does not match/);
  });
});

// The script brew runs on a Mac: release.yml's macos-smoke and pkgbuild.yml's cask job.
describe("cask-check.sh", () => {
  const path = join(repo, "tools/package/cask-check.sh");
  const script = readFileSync(path, "utf8");

  it("checks the cask with brew style and an offline brew audit --cask --strict", () => {
    expect(script).toContain('brew style "$TAP/vimma"');
    expect(script).toContain('brew audit --cask --strict "$TAP/vimma"');
    expect(script).not.toMatch(/--online|--signing|--new/);
  });

  // An install places the dmg in Homebrew's download cache, so brew fetches nothing and still
  // checks the cask's sha256 against it; --zap then removes Vimma's profiles.
  it("installs from the download cache, then uninstalls with --zap", () => {
    expect(script).toContain('cache=$(brew --cache --cask "$TAP/vimma")');
    expect(script).toContain('brew install --cask "$TAP/vimma"');
    expect(script).toContain('brew uninstall --zap --cask "$TAP/vimma"');
    // the installed app keeps its signature, and `vimma` on the PATH is its wrapper (#2461)
    expect(script).toContain('codesign --verify --deep --strict "$APP"');
    expect(script).toContain(
      '[ "$(readlink "$(brew --prefix)/bin/vimma")" = "$APP/Contents/Resources/bin/vimma" ]',
    );
    expect(script).toContain(
      '[ "$(readlink "$(brew --prefix)/bin/vimma-ctl")" = "$APP/Contents/MacOS/vimma-ctl" ]',
    );
    expect(script).toContain(
      '[ "$(readlink "$(brew --prefix)/bin/vimma-open")" = "$APP/Contents/Resources/vimma-open" ]',
    );
    expect(script).toContain('[ ! -e "$(brew --prefix)/bin/vimma-open" ]');
  });

  // #2461: the stub app's vimma, compiled, finds its bundle as Firefox's launcher does and fails
  // as it does when started through a link, so the install check fails on a cask that links the
  // binary itself.
  it("runs vimma --version through the installed link and compares it with the app's binary", () => {
    expect(script).toContain('direct=$("$APP/Contents/MacOS/vimma" --version)');
    expect(script).toContain('linked=$("$(brew --prefix)/bin/vimma" --version)');
    expect(script).toContain('[ "$linked" = "$direct" ]');
    expect(script).toContain('|| die "$APP/Contents/MacOS/vimma --version failed"');
    expect(script).toContain(
      'cc -O2 -Wall -Werror -o "$app/Contents/MacOS/vimma" "$here/test/xpcom-stub.c"',
    );
    const stub = readFileSync(join(repo, "tools/package/test/xpcom-stub.c"), "utf8");
    expect(stub).toContain("CFBundleGetMainBundle()");
    expect(stub).toContain('fputs("Couldn\'t load XPCOM.\\n", stderr);');
    expect(script).toContain('cp "$here/macos-vimma.sh" "$app/Contents/Resources/bin/vimma"');
  });

  // --zap deletes ~/Library/Application Support/Vimma: on a developer's Mac, that is their profile.
  it("refuses to install outside GitHub Actions", () => {
    const dir = tempDir("vimma-cask-check-");
    const rb = join(dir, "vimma.rb");
    writeFileSync(rb, cask(input));
    const result = spawnSync("bash", [path, rb, join(dir, "vimma.dmg")], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: dir },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/GitHub Actions/);
  });

  // Homebrew 6 and later refuse to load a cask from an untrusted third-party tap, brew audit
  // included. The script trusts only the cask in the throwaway tap it made, and only on a
  // Homebrew that has `brew trust`; a stub brew on the PATH records what the script asks of it.
  /**
   * @param hasTrust whether the stub brew knows `brew trust` and `brew untrust`
   * @param longList whether `brew commands` lists many more commands after `trust`,
   *   more than a pipe holds, and fails when its reader stops reading, as brew does on SIGPIPE
   */
  function runWithStubBrew(
    hasTrust: boolean,
    longList: boolean = false,
  ): { status: number | null; stderr: string; calls: string[] } {
    const dir = tempDir("vimma-cask-check-brew-");
    const bin = join(dir, "bin");
    const tapRepo = join(dir, "tap");
    mkdirSync(bin);
    mkdirSync(tapRepo);
    const log = join(dir, "brew.log");
    const commands = hasTrust
      ? "audit\\ninstall\\nstyle\\ntrust\\nuntrust"
      : "audit\\ninstall\\nstyle";
    writeFileSync(
      join(bin, "brew"),
      [
        "#!/bin/bash",
        `echo "$*" >> '${log}'`,
        'case "$1" in',
        `  commands) printf '${commands}\\n'${longList ? " && seq -f 'command%g' 200000" : ""} ;;`,
        `  --repo) echo '${tapRepo}' ;;`,
        "  --version) echo 'Homebrew 0.0.0' ;;",
        hasTrust ? "" : '  trust|untrust) echo "Error: Unknown command: brew $1" >&2; exit 1 ;;',
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "brew"), 0o755);
    const rb = join(dir, "vimma.rb");
    writeFileSync(rb, cask(input));
    const result = spawnSync("bash", [path, rb], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: dir },
    });
    const calls = readFileSync(log, "utf8").trim().split("\n");
    return { status: result.status, stderr: result.stderr, calls };
  }

  it("trusts only the throwaway tap's cask before brew loads it, and untrusts it after", () => {
    const { status, stderr, calls } = runWithStubBrew(true);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    const trust = calls.indexOf("trust --cask vimma-check/local/vimma");
    expect(trust).toBeGreaterThan(calls.indexOf("tap-new --no-git vimma-check/local"));
    expect(trust).toBeLessThan(calls.indexOf("style vimma-check/local/vimma"));
    expect(trust).toBeLessThan(calls.indexOf("audit --cask --strict vimma-check/local/vimma"));
    expect(calls.filter((call) => /^(un)?trust /.test(call))).toEqual([
      "trust --cask vimma-check/local/vimma",
      "untrust --cask vimma-check/local/vimma",
    ]);
    expect(calls.indexOf("untrust --cask vimma-check/local/vimma")).toBeLessThan(
      calls.lastIndexOf("untap --force vimma-check/local"),
    );
  });

  // `brew commands` lists `trust` before the rest: a check that stops reading at the first match
  // leaves brew writing into a closed pipe, and under pipefail its failure would read as no trust.
  it("finds brew trust in a list longer than a pipe holds", () => {
    const { status, stderr, calls } = runWithStubBrew(true, true);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(calls.filter((call) => /^(un)?trust /.test(call))).toEqual([
      "trust --cask vimma-check/local/vimma",
      "untrust --cask vimma-check/local/vimma",
    ]);
  });

  it("runs on a Homebrew without brew trust", () => {
    const { status, stderr, calls } = runWithStubBrew(false);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(calls.filter((call) => /^(un)?trust/.test(call))).toEqual([]);
    expect(calls).toContain("audit --cask --strict vimma-check/local/vimma");
  });

  // A global switch would turn tap trust off for every tap on the machine, not this one cask.
  it("never turns tap trust off globally", () => {
    expect(script).not.toContain("HOMEBREW_NO_REQUIRE_TAP_TRUST");
    const trusts = script.split("\n").filter((line) => line.trim().startsWith("brew trust"));
    expect(trusts.map((line) => line.trim())).toEqual(['brew trust --cask "$TAP/vimma"']);
  });
});

// As pkgbuild.yml's arch job builds the PKGBUILD from a stub tarball, its cask job checks the
// cask and installs a stub dmg through it on a hosted Mac whenever the packaging code changes.
describe("pkgbuild.yml", () => {
  const file = readFileSync(join(repo, ".github/workflows/pkgbuild.yml"), "utf8");
  const block = file.slice(file.indexOf("\n  cask:\n"));

  it("checks the cask with a stub dmg on a hosted Mac", () => {
    expect(block).toMatch(/^ {4}runs-on: macos-15$/m);
    expect(block).toMatch(/^ {8}run: tools\/package\/cask-check\.sh --stub$/m);
    expect(block).toMatch(/persist-credentials: false/);
  });
});
