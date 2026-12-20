// npm start (tools/start.ts): argument parsing, build selection, user.js merging, profile
// preparation, the vimma-ctl it hands the build, and the already-running check. Nothing here
// launches a browser or cargo.
import { afterEach, describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceOf } from "../sync-browser.ts";
import {
  MAC_READ_PATH_PREF,
  READ_PATH_PREF,
  VIMMA_CTL_BINARY,
  VIMMA_CTL_PREF,
  browserCommand,
  ensureVimmaCtl,
  devPrefs,
  startPrefs,
  CONFIG_PATH_PREF,
  mergeUserJs,
  parseStartArgs,
  prepareProfile,
  profileInUse,
  selectBuild,
  vimmaCtlInputs,
  vimmaCtlStale,
} from "../start.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

const dirs: string[] = [];
// The real path: on macOS tmpdir() is under /var, a link to /private/var.
const tempDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "vimma-start-test-")));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("parseStartArgs", () => {
  it("defaults to the persistent dev profile, no import, not fresh", () => {
    expect(parseStartArgs([], "/home/u")).toEqual({
      profile: "/home/u/.cache/vimma-dev-profile",
      fresh: false,
      import: false,
      help: false,
      browserArgs: [],
    });
  });

  it("takes --profile, --fresh, --import, and passes what follows -- to the browser", () => {
    expect(
      parseStartArgs(["--profile", "p", "--import", "--", "--jsconsole", "about:blank"], "/h"),
    ).toMatchObject({
      profile: join(process.cwd(), "p"),
      import: true,
      fresh: false,
      browserArgs: ["--jsconsole", "about:blank"],
    });
    expect(parseStartArgs(["--fresh"], "/h").fresh).toBe(true);
  });

  it("refuses --fresh with --profile, and unknown flags", () => {
    expect(() => parseStartArgs(["--fresh", "--profile", "p"], "/h")).toThrow(/either/);
    expect(() => parseStartArgs(["--bogus"], "/h")).toThrow();
  });
});

describe("selectBuild", () => {
  const engine = "/repo/engine";
  const exists = (present: string[]) => (p: string) => present.includes(p);
  const full = "/repo/engine/obj-x86_64-pc-linux-gnu/dist/bin/vimma";
  const artifact = "/repo/engine/obj-artifact/dist/bin/vimma";

  const linux = { platform: "linux", arch: "x64" };

  it("prefers the full build, which needs no XUL_APP_FILE", () => {
    expect(selectBuild({ engine, exists: exists([full, artifact]), ...linux })).toEqual({
      kind: "full",
      binary: full,
      env: {},
    });
  });

  it("falls back to the artifact build with XUL_APP_FILE, as tools/mochitest.ts runs it", () => {
    expect(selectBuild({ engine, exists: exists([artifact]), ...linux })).toEqual({
      kind: "artifact",
      binary: artifact,
      env: { XUL_APP_FILE: "/repo/engine/obj-artifact/dist/bin/browser/application.ini" },
    });
  });

  it("says how to build one when there is none", () => {
    expect(() => selectBuild({ engine, exists: exists([]), ...linux })).toThrow(
      /surfer build[^]*artifact/,
    );
  });

  describe("on Apple Silicon", () => {
    const mac = { platform: "darwin", arch: "arm64" };
    const macFull = "/repo/engine/obj-aarch64-apple-darwin/dist/Vimma.app/Contents/MacOS/vimma";
    const macArtifact = "/repo/engine/obj-artifact/dist/Vimma.app/Contents/MacOS/vimma";

    it("runs the full build's .app", () => {
      expect(selectBuild({ engine, exists: exists([macFull, macArtifact]), ...mac })).toEqual({
        kind: "full",
        binary: macFull,
        env: {},
      });
    });

    it("falls back to the artifact build's .app with XUL_APP_FILE", () => {
      expect(selectBuild({ engine, exists: exists([macArtifact]), ...mac })).toEqual({
        kind: "artifact",
        binary: macArtifact,
        env: {
          XUL_APP_FILE:
            "/repo/engine/obj-artifact/dist/Vimma.app/Contents/Resources/browser/application.ini",
        },
      });
    });

    it("ignores the Linux paths", () => {
      expect(() => selectBuild({ engine, exists: exists([full, artifact]), ...mac })).toThrow(
        /Vimma\.app[^]*surfer build/,
      );
    });
  });
});

describe("browserCommand", () => {
  it("runs with the profile, then the extra arguments, and keeps remoting on", () => {
    // Firefox 157 ignores --no-remote (nsAppRunner strips it); without it the dev instance
    // still answers the Omarchy hook's -vimma-reload-theme (spec m5-omarchy-theme).
    expect(browserCommand({ binary: "/b/vimma" }, "/p", ["about:blank"])).toEqual([
      "/b/vimma",
      ["--profile", "/p", "about:blank"],
    ]);
  });
});

describe("devPrefs", () => {
  it("lets content processes read the repo's src/ (absolute, trailing slash)", () => {
    const root = tempDir();
    expect(devPrefs(root, "linux")).toEqual([[READ_PATH_PREF, `${root}/src/`]]);
    expect(READ_PATH_PREF).toBe("security.sandbox.content.read_path_whitelist");
  });

  it("resolves a symlinked checkout, since the objdir's links resolve to the real path", () => {
    const real = tempDir();
    const link = join(tempDir(), "link");
    symlinkSync(real, link);
    expect(devPrefs(link, "linux")[0]?.[1]).toBe(`${real}/src/`);
  });

  it("on macOS sets the mac sandbox's testing read path instead (a subpath, no slash)", () => {
    const real = tempDir();
    const link = join(tempDir(), "link");
    symlinkSync(real, link);
    expect(devPrefs(link, "darwin")).toEqual([[MAC_READ_PATH_PREF, `${real}/src`]]);
    expect(MAC_READ_PATH_PREF).toBe("security.sandbox.content.mac.testing_read_path1");
  });
});

describe("startPrefs", () => {
  it("turns on the browser toolbox, remote debugging and dump() for npm start only", () => {
    const root = tempDir();
    const prefs = new Map(startPrefs(root, "linux"));
    expect(prefs.get(READ_PATH_PREF)).toBe(`${root}/src/`);
    expect(prefs.get("devtools.chrome.enabled")).toBe(true);
    expect(prefs.get("devtools.debugger.remote-enabled")).toBe(true);
    expect(prefs.get("browser.dom.window.dump.enabled")).toBe(true);
    expect(prefs.get("devtools.console.stdout.chrome")).toBe(true);
    // Left at the shipped 0: devtools.chrome.enabled already lifts the console's paste guard.
    expect(prefs.has("devtools.selfxss.count")).toBe(false);
    // devPrefs is shared with the e2e harness, which needs none of these.
    expect(new Map(devPrefs(root, "linux")).has("devtools.chrome.enabled")).toBe(false);
  });

  it("gives the profile its own config.toml, never the installed Vimma's", () => {
    // Without the pref every build reads and writes $XDG_CONFIG_HOME/vimma/config.toml, so a
    // dev build's setup once added a provider an installed release could not read.
    const root = tempDir();
    const prefs = new Map(startPrefs(root, "linux", "/p/dev"));
    expect(prefs.get(CONFIG_PATH_PREF)).toBe("/p/dev/vimma/config.toml");
    expect(CONFIG_PATH_PREF).toBe("vimma.config.path");
  });

  it("carries the mac read path on macOS", () => {
    const root = tempDir();
    const prefs = new Map(startPrefs(root, "darwin"));
    expect(prefs.get(MAC_READ_PATH_PREF)).toBe(`${root}/src`);
    expect(prefs.has(READ_PATH_PREF)).toBe(false);
    expect(prefs.get("devtools.chrome.enabled")).toBe(true);
  });

  it("names the checkout's vimma-ctl for the agent CLI, which a build here has none beside", () => {
    const root = tempDir();
    const ctl = join(root, VIMMA_CTL_BINARY);
    expect(new Map(startPrefs(root, "linux", "/p/dev", ctl)).get(VIMMA_CTL_PREF)).toBe(ctl);
    expect(new Map(startPrefs(root, "linux", "/p/dev", null)).has(VIMMA_CTL_PREF)).toBe(false);
    // the pref findVimmaCtl reads after the folder beside the binary
    const product = readFileSync(
      join(REPO, sourceOf(REPO, "src/browser/base/content/vimma/agent/AgentCli.sys.mjs")),
      "utf8",
    );
    expect(product).toContain(`export const VIMMA_CTL_PREF = ${JSON.stringify(VIMMA_CTL_PREF)};`);
  });

  it("replaces a vimma-ctl an earlier start from another checkout named", () => {
    // One dev profile serves every worktree; the pref must follow the checkout that starts it.
    const merged = mergeUserJs(`user_pref("${VIMMA_CTL_PREF}", "/old/vimma-ctl");\n`, [
      [VIMMA_CTL_PREF, "/new/vimma-ctl"],
    ]);
    expect(merged).toBe(`user_pref("${VIMMA_CTL_PREF}", "/new/vimma-ctl");\n`);
  });
});

/** A checkout with vimma-ctl's crate in it, every file dated `at` (seconds). */
function fakeCheckout(at: number) {
  const root = tempDir();
  const files = [
    "surfer.json",
    "tools/vimma-ctl/Cargo.toml",
    "tools/vimma-ctl/Cargo.lock",
    "tools/vimma-ctl/build.rs",
    "tools/vimma-ctl/rust-toolchain.toml",
    "tools/vimma-ctl/src/main.rs",
    "tools/vimma-ctl/src/mcp/server.rs",
  ];
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "");
  }
  for (const f of [...files, "tools/vimma-ctl/src/mcp", "tools/vimma-ctl/src"]) {
    utimesSync(join(root, f), at, at);
  }
  return root;
}

/** A built vimma-ctl in `root`, dated `at` (seconds). */
function built(root: string, at: number) {
  const bin = join(root, VIMMA_CTL_BINARY);
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, "", { mode: 0o755 });
  utimesSync(bin, at, at);
  return bin;
}

describe("vimmaCtlInputs", () => {
  it("lists the crate's sources, manifests and toolchain, and the surfer.json build.rs reads", () => {
    const root = fakeCheckout(1000);
    const inputs = vimmaCtlInputs(root).map((p) => p.slice(root.length + 1));
    expect(inputs).toEqual(
      expect.arrayContaining([
        "surfer.json",
        "tools/vimma-ctl/Cargo.toml",
        "tools/vimma-ctl/Cargo.lock",
        "tools/vimma-ctl/build.rs",
        "tools/vimma-ctl/rust-toolchain.toml",
        "tools/vimma-ctl/src/main.rs",
        "tools/vimma-ctl/src/mcp/server.rs",
        // a folder's date changes when a file in it is removed or renamed
        "tools/vimma-ctl/src/mcp",
      ]),
    );
  });

  it("covers every file outside the crate that build.rs reruns on", () => {
    const rs = readFileSync(join(REPO, "tools/vimma-ctl/build.rs"), "utf8");
    const outside = [...rs.matchAll(/join\("\.\.\/\.\.\/([^"]+)"\)/g)].map((m) => m[1]);
    expect(outside).toContain("surfer.json");
    const inputs = vimmaCtlInputs(REPO);
    for (const f of outside) expect(inputs).toContain(join(REPO, f as string));
  });
});

describe("vimmaCtlStale", () => {
  it("is stale when vimma-ctl was never built", () => {
    const root = fakeCheckout(1000);
    expect(vimmaCtlStale(root)).toBe(true);
  });

  it("is fresh when built after every input changed", () => {
    const root = fakeCheckout(1000);
    built(root, 2000);
    expect(vimmaCtlStale(root)).toBe(false);
  });

  it("is stale when a source, a manifest or surfer.json changed after the build", () => {
    for (const f of [
      "tools/vimma-ctl/src/mcp/server.rs",
      "tools/vimma-ctl/Cargo.lock",
      "surfer.json",
    ]) {
      const root = fakeCheckout(1000);
      built(root, 2000);
      utimesSync(join(root, f), 3000, 3000);
      expect(vimmaCtlStale(root), f).toBe(true);
    }
  });
});

describe("ensureVimmaCtl", () => {
  const quiet = () => {
    const said: string[] = [];
    return { said, say: (m: string) => said.push(m) };
  };

  it("hands a fresh vimma-ctl over without running cargo", () => {
    const root = fakeCheckout(1000);
    const bin = built(root, 2000);
    const builds: string[] = [];
    const { said, say } = quiet();
    expect(ensureVimmaCtl(root, { build: (d) => (builds.push(d), true), say })).toBe(bin);
    expect(builds).toEqual([]);
    expect(said).toEqual([]);
  });

  it("builds a stale or missing vimma-ctl in its crate's folder first", () => {
    const root = fakeCheckout(1000);
    const builds: string[] = [];
    const { said, say } = quiet();
    const build = (dir: string) => {
      builds.push(dir);
      built(root, 2000);
      return true;
    };
    expect(ensureVimmaCtl(root, { build, say })).toBe(join(root, VIMMA_CTL_BINARY));
    expect(builds).toEqual([join(root, "tools/vimma-ctl")]);
    expect(said).toEqual(["start: building vimma-ctl (cargo build --release --locked)"]);
  });

  it("dates a vimma-ctl cargo left as it was, so the next start does not build again", () => {
    // A changed input cargo compiles nothing new from (a stray file in src/, a folder's date)
    // leaves the binary's date alone; without this every start would run cargo again.
    const root = fakeCheckout(2000);
    const bin = built(root, 1000);
    const { say } = quiet();
    expect(ensureVimmaCtl(root, { build: () => true, say })).toBe(bin);
    expect(vimmaCtlStale(root)).toBe(false);
  });

  it("names none when cargo reports success but put the binary elsewhere", () => {
    // CARGO_TARGET_DIR or a build.target-dir in ~/.cargo/config.toml moves cargo's output.
    const root = fakeCheckout(1000);
    const { said, say } = quiet();
    expect(ensureVimmaCtl(root, { build: () => true, say })).toBeNull();
    expect(said.at(-1)).toBe(
      `start: cargo built vimma-ctl, but not at ${join(root, VIMMA_CTL_BINARY)} ` +
        "(CARGO_TARGET_DIR or a cargo build.target-dir moves it); the agent CLI cannot run",
    );
  });

  it("keeps an older vimma-ctl when the build fails, and says so", () => {
    const root = fakeCheckout(2000);
    const bin = built(root, 1000);
    const { said, say } = quiet();
    expect(ensureVimmaCtl(root, { build: () => false, say })).toBe(bin);
    expect(said.at(-1)).toBe(
      `start: building vimma-ctl failed; the agent CLI uses the older ${bin}`,
    );
  });

  it("names none when there is no vimma-ctl and the build fails, and says what that costs", () => {
    const root = fakeCheckout(1000);
    const { said, say } = quiet();
    expect(ensureVimmaCtl(root, { build: () => false, say })).toBeNull();
    expect(said.at(-1)).toBe(
      "start: building vimma-ctl failed; the agent CLI cannot run until " +
        "(cd tools/vimma-ctl && cargo build --release --locked) succeeds",
    );
  });
});

describe("mergeUserJs", () => {
  const prefs = [[READ_PATH_PREF, "/repo/src/"]] as const;

  it("keeps a config path the profile's user.js already names", () => {
    const mine = `user_pref("${CONFIG_PATH_PREF}", "~/vimma-dev.toml");\n`;
    expect(mergeUserJs(mine, [[CONFIG_PATH_PREF, "/p/vimma/config.toml"]])).toBe(mine);
    expect(mergeUserJs("", [[CONFIG_PATH_PREF, "/p/vimma/config.toml"]])).toBe(
      `user_pref("${CONFIG_PATH_PREF}", "/p/vimma/config.toml");\n`,
    );
  });

  it("writes the pref into an empty user.js", () => {
    expect(mergeUserJs("", prefs)).toBe(`user_pref("${READ_PATH_PREF}", "/repo/src/");\n`);
  });

  it("keeps every other line, comments included", () => {
    const existing = '// mine\nuser_pref("a.b", true);\n\nuser_pref("c", "d");\n';
    const merged = mergeUserJs(existing, prefs);
    expect(merged.startsWith(existing)).toBe(true);
    expect(merged).toContain(`user_pref("${READ_PATH_PREF}", "/repo/src/");`);
  });

  it("is idempotent", () => {
    const once = mergeUserJs('user_pref("a", 1);\n', prefs);
    expect(mergeUserJs(once, prefs)).toBe(once);
  });

  it("adds the path to an existing whitelist instead of replacing it", () => {
    const existing = `user_pref("${READ_PATH_PREF}", "/opt/fonts/");\nuser_pref("z", 2);\n`;
    expect(mergeUserJs(existing, prefs)).toBe(
      `user_pref("${READ_PATH_PREF}", "/opt/fonts/,/repo/src/");\nuser_pref("z", 2);\n`,
    );
  });

  it("never drops a path that is already there", () => {
    const existing = `user_pref("${READ_PATH_PREF}", "/old/src/,/repo/src/");\n`;
    expect(mergeUserJs(existing, prefs)).toBe(existing);
  });

  it("adds a newline before appending to a file without one", () => {
    expect(mergeUserJs('user_pref("a", 1);', prefs)).toBe(
      `user_pref("a", 1);\nuser_pref("${READ_PATH_PREF}", "/repo/src/");\n`,
    );
  });
});

describe("prepareProfile", () => {
  it("creates the profile directory and its user.js", () => {
    const profile = join(tempDir(), "deep", "profile");
    prepareProfile(profile, [[READ_PATH_PREF, "/repo/src/"]]);
    expect(readFileSync(join(profile, "user.js"), "utf8")).toContain("/repo/src/");
  });

  it("merges into an existing user.js without clobbering it", () => {
    const profile = tempDir();
    writeFileSync(join(profile, "user.js"), 'user_pref("browser.startup.page", 3);\n');
    prepareProfile(profile, [[READ_PATH_PREF, "/repo/src/"]]);
    const js = readFileSync(join(profile, "user.js"), "utf8");
    expect(js).toContain('user_pref("browser.startup.page", 3);');
    expect(js).toContain(`user_pref("${READ_PATH_PREF}", "/repo/src/");`);
  });
});

describe("profileInUse", () => {
  const linux = { platform: "linux" };

  it("is null for a profile without a lock", () => {
    expect(profileInUse(tempDir(), linux)).toBeNull();
  });

  it("names the pid of a live lock (Firefox's lock symlink, ip:+pid)", () => {
    const profile = tempDir();
    symlinkSync(`127.0.0.1:+${process.pid}`, join(profile, "lock"));
    expect(profileInUse(profile, linux)).toEqual({ pid: process.pid });
  });

  it("ignores a stale lock left by a crash or a clean quit (its pid is gone)", () => {
    const profile = tempDir();
    symlinkSync("127.0.0.1:+12345", join(profile, "lock"));
    expect(profileInUse(profile, { alive: () => false, ...linux })).toBeNull();
  });

  it("names the pid holding a POSIX lock on .parentlock (/proc/locks), even without lock", () => {
    const profile = tempDir();
    writeFileSync(join(profile, ".parentlock"), "");
    const ino = statSync(join(profile, ".parentlock")).ino;
    const procLocks = () =>
      `1: POSIX  ADVISORY  WRITE 4242 00:2a:${ino} 0 EOF\n2: FLOCK  ADVISORY  WRITE 7 00:2a:1 0 EOF\n`;
    expect(profileInUse(profile, { procLocks, ...linux })).toEqual({ pid: 4242 });
    expect(profileInUse(profile, { procLocks: () => "", ...linux })).toBeNull();
  });

  it("treats an unreadable lock as in use (better a clear refusal than a second instance)", () => {
    const profile = tempDir();
    symlinkSync("garbage", join(profile, "lock"));
    expect(profileInUse(profile, linux)).toEqual({ pid: null });
  });

  // toolkit/profile/nsProfileLock.cpp: on macOS Firefox holds an fcntl lock on .parentlock (open
  // while it runs, left behind after) and makes no `lock` link; without fcntl, .parentlock
  // itself becomes the ip:+pid link. There is no /proc/locks, so lsof names the holder.
  describe("on macOS", () => {
    const NO_PROC = () => {
      throw new Error("no /proc/locks on macOS");
    };

    it("names the pid that has .parentlock open", () => {
      const profile = tempDir();
      writeFileSync(join(profile, ".parentlock"), "");
      const asked: string[] = [];
      const openers = (path: string) => {
        asked.push(path);
        return [4242];
      };
      expect(profileInUse(profile, { platform: "darwin", openers, procLocks: NO_PROC })).toEqual({
        pid: 4242,
      });
      expect(asked).toEqual([join(profile, ".parentlock")]);
    });

    it("is null when nothing has .parentlock open (left behind by a quit)", () => {
      const profile = tempDir();
      writeFileSync(join(profile, ".parentlock"), "");
      const openers = () => [];
      expect(profileInUse(profile, { platform: "darwin", openers, procLocks: NO_PROC })).toBeNull();
    });

    it("reads a .parentlock link (the fallback without fcntl) like Linux's lock link", () => {
      const profile = tempDir();
      symlinkSync("127.0.0.1:+4242", join(profile, ".parentlock"));
      const openers = () => [];
      const darwin = { platform: "darwin", openers, procLocks: NO_PROC };
      expect(profileInUse(profile, { ...darwin, alive: () => true })).toEqual({ pid: 4242 });
      expect(profileInUse(profile, { ...darwin, alive: () => false })).toBeNull();
    });

    it("ignores a Linux lock link", () => {
      const profile = tempDir();
      symlinkSync(`127.0.0.1:+${process.pid}`, join(profile, "lock"));
      const openers = () => [];
      expect(profileInUse(profile, { platform: "darwin", openers, procLocks: NO_PROC })).toBeNull();
    });
  });
});
