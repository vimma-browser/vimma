// Runs our mochitests through mach. `surfer import` symlinks tests/ under this engine path.
// --artifact: against the artifact build (ADR-010, tools/artifact-build/artifact-build.ts).
// --shard=N/M: shard N of M, split by file on the measured times (tools/mochitest-shards.ts).
// --desktop-dbus: keep the caller's D-Bus session bus (see NO_BUS).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactAppIni, refreshAppIni } from "./artifact-build/artifact-build.ts";
import { headedDisplayError, x11Only } from "./display-env.ts";
import { machPythonOrExit } from "./mach-python.ts";
import { runWithBus, startTestBus } from "./mochitest-bus.ts";
import type { RunBus } from "./mochitest-bus.ts";
import { applyShard } from "./mochitest-shards.ts";
import { acquireStartLock, releaseWhenStarted, startLockPort } from "./mochitest-start-lock.ts";
import { selectBuild } from "./start.ts";
import { syncSources } from "./sync-browser.ts";

const ENGINE_TESTS = "browser/base/zen-components/";

/**
 * Not the desktop's D-Bus session bus, so neither notifications nor anything else reach the
 * developer's desktop (issue #1837). With no notification server on the bus, Firefox's system
 * backend shows nothing (libnotify finds no server caps); alerts.useSystemBackend stays on, as
 * Firefox's own alert window instead would stay open and fail the tests' window checks: on Linux the run replaces this with a private bus that has
 * a throwaway Secret Service on it (tools/mochitest-bus.ts), and keeps it when that bus cannot
 * start. Unset is not enough: GLib then uses $XDG_RUNTIME_DIR/bus, the desktop's bus.
 * `--desktop-dbus` keeps the caller's bus.
 */
const NO_BUS = { DBUS_SESSION_BUS_ADDRESS: "disabled:" };

/**
 * Whether the build under test should have a Google Safe Browsing key (spec m0-safebrowsing-key):
 * VIMMA_EXPECT_SAFEBROWSING_KEY if set (the nightly deletes its key file after packaging), else
 * whether the key file configs/common/mozconfig reads exists.
 */
export function expectSafeBrowsingKey(
  env: Record<string, string | undefined>,
  home: string,
  exists: (path: string) => boolean,
): boolean {
  const explicit = env.VIMMA_EXPECT_SAFEBROWSING_KEY;
  if (explicit === "1" || explicit === "0") return explicit === "1";
  const keyfile =
    env.VIMMA_SAFEBROWSING_KEYFILE || join(home, ".config", "vimma", "keys", "safebrowsing");
  return exists(keyfile);
}

/**
 * The name the harness loads for a path given on the command line: a test or head file's `.ts`
 * source is erased into the engine as `.js` (tools/sync-tests.ts), and browser.toml names that.
 */
const jsPath = (path: string) =>
  path.endsWith(".ts") && !path.endsWith(".d.ts") ? `${path.slice(0, -3)}.js` : path;

/**
 * @param argv arguments after `npm run mochitest --`
 * @param engine absolute path of engine/, with a trailing slash
 * @param expectKey passed to the tests as VIMMA_EXPECT_SAFEBROWSING_KEY
 * @param host the OS, the real path of the repo's src/, the raw log the start lock watches, and
 *   the checkout's path, which the tests read as VIMMA_REPO (head.ts, repoPath)
 * @returns mach arguments and extra env
 */
export function mochitestCommand(
  argv: string[],
  engine: string,
  expectKey?: boolean,
  host: { platform?: string; src?: string; rawLog?: string; repo?: string } = {},
): { args: string[]; env: Record<string, string> } {
  const { platform = process.platform, rawLog, repo } = host;
  const flags = argv.filter((a) => a.startsWith("-"));
  const paths = argv.filter((a) => !a.startsWith("-"));
  const mapped = (paths.length ? paths : ["tests/browser/"]).map(
    (p) => ENGINE_TESTS + jsPath(p.replace(/^\.\//, "")),
  );
  const headless = flags.includes("--headed") ? [] : ["--headless"];
  const keyEnv =
    expectKey === undefined ? [] : [`--setenv=VIMMA_EXPECT_SAFEBROWSING_KEY=${expectKey ? 1 : 0}`];
  const artifact = flags.includes("--artifact");
  const bus = flags.includes("--desktop-dbus") ? {} : NO_BUS;
  const ours = ["--headed", "--artifact", "--desktop-dbus"];
  const rest = flags.filter((f) => !ours.includes(f));
  // engine/'s chrome files link into src/, outside the tree the mac content sandbox may read;
  // mach turns this into security.sandbox.content.mac.testing_read_path2. Linux runs do not need it.
  if (platform === "darwin") {
    const src = host.src ?? realpathSync(fileURLToPath(new URL("../src", import.meta.url)));
    rest.unshift(`--sandbox-read-whitelist=${src}`);
  }
  if (rawLog) rest.unshift(`--log-raw=${rawLog}`);
  // Issue #2443: a test erased from TypeScript is a real file under engine/, not surfer's link
  // into the checkout, so it cannot find the repository from its own path.
  if (repo) rest.unshift(`--setenv=VIMMA_REPO=${repo}`);
  if (!artifact)
    return {
      args: ["mochitest", ...headless, ...keyEnv, ...rest, ...mapped],
      env: { ...bus },
    };
  return {
    args: [
      "mochitest",
      ...headless,
      ...keyEnv,
      `--setenv=XUL_APP_FILE=${artifactAppIni(engine, platform)}`,
      ...rest,
      ...mapped,
    ],
    env: { MOZCONFIG: `${engine}mozconfig.artifact`, ...bus },
  };
}

/**
 * The test browser's environment: ours plus `extra`, without HYPRLAND_INSTANCE_SIGNATURE, so no
 * test (even --headed) talks to the developer's own Hyprland (docs/specs/private-swap.md), and on
 * X11 only (tools/display-env.ts), so a --headed run opens on DISPLAY's Xvfb, not on the desktop.
 */
export function childEnv(env: Record<string, string | undefined>, extra: Record<string, string>) {
  const out = x11Only({ ...env, ...extra });
  delete out.HYPRLAND_INSTANCE_SIGNATURE;
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const engine = new URL("../engine/", import.meta.url).pathname;
  const expectKey = expectSafeBrowsingKey(process.env, homedir(), existsSync);
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  let argv = process.argv.slice(2);
  const displayError = argv.includes("--headed") ? headedDisplayError(process.env) : null;
  if (displayError) {
    console.error(`npm run mochitest: ${displayError}`);
    process.exit(2);
  }
  if (argv.some((a) => a.startsWith("--shard"))) {
    try {
      const times = JSON.parse(read("./mochitest-times.json")) as Record<string, number>;
      const shardFlag = argv.find((a) => a.startsWith("--shard")) ?? "";
      argv = applyShard(argv, read("../tests/browser/browser.toml"), times);
      // DIAGNOSTIC (draft only): macOS shard 3's failing order, and two small control shards.
      const keep = argv.filter((a) => a.startsWith("-"));
      const diag: Record<string, string[]> = {
        "--shard=3/3": read("./diag-shard3.txt").split("\n").filter(Boolean),
        "--shard=2/3": ["agent_apis_local", "agent_picker_race", "api_record_seen", "tutor_lessons_zdiag"].map((f) => `browser_vimma_${f}.js`),
        "--shard=1/3": ["browser_vimma_tutor_zdiag_alone.js"],
      };
      const list = diag[shardFlag];
      if (list) argv = [...keep, ...list.map((f) => `tests/browser/${f}`)];
    } catch (e) {
      console.error(`npm run mochitest: ${(e as Error).message}`);
      process.exit(2);
    }
  }
  let lockPort: number | null = null;
  try {
    lockPort = startLockPort(process.env);
  } catch (e) {
    console.error(`npm run mochitest: ${(e as Error).message}`);
    process.exit(2);
  }
  // Parallel lanes: one run at a time starts its servers (tools/mochitest-start-lock.ts). Taken
  // first, so a ctrl+c while waiting leaves no log folder behind.
  const release = lockPort ? await acquireStartLock(lockPort) : () => {};
  const logDir = lockPort ? mkdtempSync(join(tmpdir(), "vimma-mochitest-log-")) : null;
  const rawLog = logDir ? join(logDir, "raw.json") : undefined;
  const repo = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
  const { args, env } = mochitestCommand(argv, engine, expectKey, { rawLog, repo });
  // The build mach runs: obj-artifact with --artifact, else the full build, found as start.ts
  // finds it on every platform; its chrome files are checked against jar.mn. builtChromeDir reads
  // only the binary's folder, so the artifact build's is the one beside application.ini's
  // browser/ (dist/bin, or Vimma.app/Contents/Resources on macOS).
  let binary: string | undefined = env.MOZCONFIG
    ? join(dirname(dirname(artifactAppIni(engine))), "vimma")
    : undefined;
  try {
    const build = selectBuild({ engine });
    if (!env.MOZCONFIG && build.kind === "full") binary = build.binary;
  } catch {
    // No build at all: mach reports that itself.
  }
  try {
    syncSources(fileURLToPath(new URL("../", import.meta.url)), binary, { tests: true });
  } catch (e) {
    console.error(`npm run mochitest: ${(e as Error).message}`);
    process.exit(1);
  }
  // A bare `./mach build` since the artifact build regenerates application.ini, not our copy.
  if (env.MOZCONFIG) refreshAppIni(engine);
  const python = machPythonOrExit(engine, "npm run mochitest");
  const command: [string, ...string[]] = python ? [python, "./mach"] : ["./mach"];
  const stopWatching = rawLog ? releaseWhenStarted(rawLog, release) : () => {};
  let status: number;
  try {
    status = await runWithBus(command[0], [...command.slice(1), ...args], {
      cwd: engine,
      env: childEnv(process.env, env),
      startBus: env.DBUS_SESSION_BUS_ADDRESS ? privateBus : null,
    });
  } finally {
    stopWatching();
    release();
    if (logDir) rmSync(logDir, { recursive: true, force: true });
  }
  process.exit(status);
}

/**
 * On Linux, the private bus of tools/mochitest-bus.ts, with the folder it lives in removed at
 * stop; null (D-Bus stays off) elsewhere or when dbus-daemon cannot start.
 */
async function privateBus(): Promise<RunBus | null> {
  if (process.platform !== "linux") return null;
  // Under /tmp itself: a unix socket path has at most 107 bytes, and TMPDIR may be long.
  const dir = mkdtempSync("/tmp/vimma-mochitest-");
  const removeDir = () => rmSync(dir, { recursive: true, force: true });
  try {
    const bus = await startTestBus(dir);
    if (bus.noSecrets && hasLibsecret())
      console.error(
        `npm run mochitest: no Secret Service on the test bus (${bus.noSecrets}); with ` +
          "libsecret installed, the tests that store through OSKeyStore fail " +
          "(docs/runbook/testing.md)",
      );
    return { address: bus.address, stop: () => bus.stop().finally(removeDir) };
  } catch (e) {
    removeDir();
    console.error(`npm run mochitest: D-Bus off for this run: ${(e as Error).message}`);
    return null;
  }
}

/** Whether libsecret, which Firefox's OSKeyStore loads when present, is installed (or unknown). */
function hasLibsecret(): boolean {
  const res = spawnSync("ldconfig", ["-p"], { encoding: "utf8" });
  return res.status !== 0 || res.stdout.includes("libsecret-1.so.0");
}
