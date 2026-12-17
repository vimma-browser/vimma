import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../test/temp-dir.ts";

// #2461: `vimma` on the PATH of a Homebrew install. Firefox's launcher, started through a link
// from outside the bundle, finds no XPCOM, so the cask links Contents/Resources/bin/vimma, which
// runs the bundle's binary by its own path with the same arguments.
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const WRAPPER = join(repo, "tools/package/macos-vimma.sh");

/**
 * A bundle in a temporary folder: the wrapper in Contents/Resources/bin, and a stub binary that,
 * like Firefox's launcher, fails unless started by its path in the bundle, and prints its
 * arguments one to a line. A Homebrew-like bin folder links to the wrapper.
 */
function bundle() {
  // the real path, as the wrapper resolves it: the stub compares its $0 with it
  const dir = realpathSync(tempDir("vimma-macos-vimma-"));
  const app = join(dir, "Applications/Vimma.app");
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents/Resources/bin"), { recursive: true });
  const binary = join(app, "Contents/MacOS/vimma");
  writeFileSync(
    binary,
    `#!/bin/sh
[ "$0" = '${binary}' ] || { echo "Couldn't load XPCOM." >&2; exit 1; }
for arg; do printf '%s\\n' "$arg"; done
exit 7
`,
  );
  chmodSync(binary, 0o755);
  const wrapper = join(app, "Contents/Resources/bin/vimma");
  copyFileSync(WRAPPER, wrapper);
  chmodSync(wrapper, 0o755);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  return { dir, app, binary, wrapper, bin };
}

const run = (path: string, args: string[], cwd?: string) =>
  spawnSync(path, args, { encoding: "utf8", cwd, env: { PATH: process.env.PATH ?? "" } });

describe("macos-vimma.sh", () => {
  it("runs the bundle's binary through an absolute link, with every argument unchanged", () => {
    const { wrapper, bin } = bundle();
    symlinkSync(wrapper, join(bin, "vimma"));
    const args = ["--version", "two words", "", "-P", "a'b\"c", "*"];
    const result = run(join(bin, "vimma"), args);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(args.map((a) => `${a}\n`).join(""));
    // exec: the binary's exit status is the wrapper's
    expect(result.status).toBe(7);
  });

  it("runs it through a relative link, a chain of links and from the PATH", () => {
    const { dir, wrapper, bin } = bundle();
    symlinkSync("../Applications/Vimma.app/Contents/Resources/bin/vimma", join(bin, "vimma"));
    mkdirSync(join(dir, "other"));
    symlinkSync(join(bin, "vimma"), join(dir, "other/vimma"));
    for (const path of [join(bin, "vimma"), join(dir, "other/vimma"), wrapper]) {
      const result = run(path, ["--version"]);
      expect(result.stderr, path).toBe("");
      expect(result.stdout, path).toBe("--version\n");
    }
    const viaPath = spawnSync("sh", ["-c", "vimma --version"], {
      encoding: "utf8",
      cwd: dir,
      env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    expect(viaPath.stderr).toBe("");
    expect(viaPath.stdout).toBe("--version\n");
  });

  it("refuses to run from outside an app bundle", () => {
    const dir = tempDir("vimma-macos-vimma-");
    const copy = join(dir, "vimma");
    copyFileSync(WRAPPER, copy);
    chmodSync(copy, 0o755);
    const result = run(copy, ["--version"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Contents\/Resources\/bin/);
    expect(result.stdout).toBe("");
  });

  it("is POSIX sh, so the shell macOS runs it with needs nothing more", () => {
    expect(readFileSync(WRAPPER, "utf8").split("\n")[0]).toBe("#!/bin/sh");
  });
});
