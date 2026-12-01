// The D-Bus session bus a mochitest run gives its browser (issue #1837): a private one, so the
// browser's notifications and every other D-Bus call stay off the developer's desktop, with a
// throwaway Secret Service on it when gnome-keyring is installed. Firefox's OSKeyStore uses
// libsecret wherever the library is installed, so without a Secret Service the tests that store
// through it fail, and with the desktop's they write into the developer's own keyring.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { killTree, startSessionBus } from "./e2e/launcher.ts";

export type TestBus = {
  /** DBUS_SESSION_BUS_ADDRESS for the browser */
  address: string;
  /** whether a Secret Service answers on the bus */
  secrets: boolean;
  /** the processes started, for a caller that checks they are gone */
  pids: number[];
  stop: () => Promise<void>;
};

/** The throwaway keyring's password; the keyring lives and dies inside the run's folder. */
const PASSWORD = "vimma-test";

/** Whether `name` has an owner on the bus at `address`. */
function owned(address: string, name: string, dbusSend: string): boolean {
  const res = spawnSync(
    dbusSend,
    [
      // --session, not --address: only a registered connection may ask the bus anything.
      "--session",
      "--print-reply=literal",
      "--dest=org.freedesktop.DBus",
      "/org/freedesktop/DBus",
      "org.freedesktop.DBus.NameHasOwner",
      `string:${name}`,
    ],
    {
      encoding: "utf8",
      timeout: 2000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", DBUS_SESSION_BUS_ADDRESS: address },
    },
  );
  return res.status === 0 && /\btrue\b/.test(res.stdout);
}

/**
 * Starts a session bus with no service folders in `dir` (keep its path short: a unix socket path
 * has at most 107 bytes), then gnome-keyring-daemon on it with its home, data and runtime folders
 * inside `dir` and a login keyring unlocked from the start, so nothing prompts. Rejects when the
 * bus cannot start; a missing or silent gnome-keyring-daemon gives a bus with `secrets: false`.
 */
export async function startTestBus(
  dir: string,
  {
    dbusDaemon = "dbus-daemon",
    dbusSend = "dbus-send",
    keyringDaemon = "gnome-keyring-daemon",
    timeoutMs = 10_000,
  }: { dbusDaemon?: string; dbusSend?: string; keyringDaemon?: string; timeoutMs?: number } = {},
): Promise<TestBus> {
  const bus = await startSessionBus(dir, { bin: dbusDaemon, timeoutMs });
  const home = join(dir, "home");
  const run = join(dir, "run");
  mkdirSync(join(home, ".local", "share"), { recursive: true });
  mkdirSync(run, { recursive: true, mode: 0o700 });
  let keyring: ChildProcess | null = spawn(
    keyringDaemon,
    ["--foreground", "--components=secrets", "--unlock"],
    {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        XDG_DATA_HOME: join(home, ".local", "share"),
        XDG_RUNTIME_DIR: run,
        DBUS_SESSION_BUS_ADDRESS: bus.address,
      },
    },
  );
  let failed = false;
  keyring.on("error", () => (failed = true));
  keyring.stdin?.on("error", () => (failed = true));
  keyring.stdin?.end(PASSWORD);
  let secrets = false;
  const until = Date.now() + timeoutMs;
  while (!failed && keyring.exitCode === null && Date.now() < until) {
    if (keyring.pid && owned(bus.address, "org.freedesktop.secrets", dbusSend)) {
      secrets = true;
      break;
    }
    await sleep(100);
  }
  const pids = [bus.pid, keyring.pid].filter((p): p is number => p !== undefined);
  if (!secrets) {
    await killTree(keyring, { graceMs: 1000 });
    keyring = null;
  }
  return {
    address: bus.address,
    secrets,
    pids,
    stop: async () => {
      if (keyring) await killTree(keyring, { graceMs: 1000 });
      await bus.stop();
    },
  };
}
