// Runs our mochitests through mach. `surfer import` symlinks tests/ under this engine path.
// --artifact: against the artifact build (ADR-010, tools/artifact-build/artifact-build.ts).
// --shard=N/M: shard N of M, split by file on the measured times (tools/mochitest-shards.ts).
// --desktop-dbus: keep the caller's D-Bus session bus (see NO_BUS).
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { refreshAppIni } from "./artifact-build/artifact-build.ts";
import { machPythonOrExit } from "./mach-python.ts";
import { startTestBus } from "./mochitest-bus.ts";
import { applyShard } from "./mochitest-shards.ts";

const ENGINE_TESTS = "browser/base/zen-components/";

/**
 * Firefox's own notification windows instead of the desktop's notification server, so a test run
 * shows nothing on the developer's desktop (issue #1837). Tests that check notifications replace
 * nsIAlertsService.
 */
const NO_ALERTS = "--setpref=alerts.useSystemBackend=false";
/**
 * Not the desktop's D-Bus session bus, so neither notifications nor anything else reach the
 * developer's desktop (issue #1837): on Linux the run replaces this with a private bus that has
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
 * @param argv arguments after `npm run mochitest --`
 * @param engine absolute path of engine/, with a trailing slash
 * @param expectKey passed to the tests as VIMMA_EXPECT_SAFEBROWSING_KEY
 * @param host the OS, and the real path of the repo's src/
 * @returns mach arguments and extra env
 */
export function mochitestCommand(
  argv: string[],
  engine: string,
  expectKey?: boolean,
  host: { platform?: string; src?: string } = {},
): { args: string[]; env: Record<string, string> } {
  const { platform = process.platform } = host;
  const flags = argv.filter((a) => a.startsWith("-"));
  const paths = argv.filter((a) => !a.startsWith("-"));
  const mapped = (paths.length ? paths : ["tests/browser/"]).map(
    (p) => ENGINE_TESTS + p.replace(/^\.\//, ""),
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
  if (!artifact)
    return {
      args: ["mochitest", ...headless, NO_ALERTS, ...keyEnv, ...rest, ...mapped],
      env: { ...bus },
    };
  return {
    args: [
      "mochitest",
      ...headless,
      NO_ALERTS,
      ...keyEnv,
      `--setenv=XUL_APP_FILE=${engine}obj-artifact/dist/bin/browser/application.ini`,
      ...rest,
      ...mapped,
    ],
    env: { MOZCONFIG: `${engine}mozconfig.artifact`, ...bus },
  };
}

/**
 * The test browser's environment: ours plus `extra`, without HYPRLAND_INSTANCE_SIGNATURE, so no
 * test (even --headed) talks to the developer's own Hyprland (docs/specs/private-swap.md).
 */
export function childEnv(env: Record<string, string | undefined>, extra: Record<string, string>) {
  const out = { ...env, ...extra };
  delete out.HYPRLAND_INSTANCE_SIGNATURE;
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const engine = new URL("../engine/", import.meta.url).pathname;
  const expectKey = expectSafeBrowsingKey(process.env, homedir(), existsSync);
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  let argv = process.argv.slice(2);
  if (argv.some((a) => a.startsWith("--shard"))) {
    try {
      const times = JSON.parse(read("./mochitest-times.json")) as Record<string, number>;
      argv = applyShard(argv, read("../tests/browser/browser.toml"), times);
    } catch (e) {
      console.error(`npm run mochitest: ${(e as Error).message}`);
      process.exit(2);
    }
  }
  const { args, env } = mochitestCommand(argv, engine, expectKey);
  // A bare `./mach build` since the artifact build regenerates application.ini, not our copy.
  if (env.MOZCONFIG) refreshAppIni(engine);
  const python = machPythonOrExit(engine, "npm run mochitest");
  const command: [string, ...string[]] = python ? [python, "./mach"] : ["./mach"];
  const bus = env.DBUS_SESSION_BUS_ADDRESS ? await privateBus() : null;
  if (bus) env.DBUS_SESSION_BUS_ADDRESS = bus.address;
  const child = spawn(command[0], [...command.slice(1), ...args], {
    cwd: engine,
    stdio: "inherit",
    env: childEnv(process.env, env),
  });
  // A terminal's ctrl+c reaches mach too; this process stays to stop the bus after mach.
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  process.on("SIGINT", () => {});
  process.on("SIGTERM", forward);
  const status = await new Promise<number>((resolve) => {
    child.on("error", () => resolve(1));
    child.on("exit", (code) => resolve(code ?? 1));
  });
  await bus?.stop();
  process.exit(status);
}

/**
 * On Linux, the private bus of tools/mochitest-bus.ts, with the folder it lives in removed at
 * stop; null (D-Bus stays off) elsewhere or when dbus-daemon cannot start.
 */
async function privateBus(): Promise<{ address: string; stop: () => Promise<void> } | null> {
  if (process.platform !== "linux") return null;
  // Under /tmp itself: a unix socket path has at most 107 bytes, and TMPDIR may be long.
  const dir = mkdtempSync("/tmp/vimma-mochitest-");
  const removeDir = () => rmSync(dir, { recursive: true, force: true });
  try {
    const bus = await startTestBus(dir);
    if (!bus.secrets)
      console.error(
        "npm run mochitest: no gnome-keyring-daemon on the test bus; with libsecret installed, " +
          "tests that store through OSKeyStore fail (docs/runbook/testing.md)",
      );
    return { address: bus.address, stop: () => bus.stop().finally(removeDir) };
  } catch (e) {
    removeDir();
    console.error(`npm run mochitest: D-Bus off for this run: ${(e as Error).message}`);
    return null;
  }
}
