// The D-Bus session bus a mochitest run gives its browser (issue #1837): a private one, so the
// browser's notifications and every other D-Bus call stay off the developer's desktop, with a
// throwaway Secret Service on it when gnome-keyring is installed. Firefox's OSKeyStore uses
// libsecret wherever the library is installed, so without a Secret Service the tests that store
// through it fail, and with the desktop's they write into the developer's own keyring.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { killTree, socketDir, startSessionBus } from "./e2e/launcher.ts";

export type TestBus = {
  /** DBUS_SESSION_BUS_ADDRESS for the browser */
  address: string;
  /** whether a Secret Service answers on the bus */
  secrets: boolean;
  /** why there is none, when there is none */
  noSecrets: string | null;
  /** the processes started, for a caller that checks they are gone */
  pids: number[];
  stop: () => Promise<void>;
};

/** The throwaway keyring's password; the keyring lives and dies inside the run's folder. */
const PASSWORD = "vimma-test";

/** Whether `name` has an owner on the bus at `address`; null when dbus-send cannot run. */
function owned(address: string, name: string, dbusSend: string): boolean | null {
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
  if ((res.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return null;
  return res.status === 0 && /\btrue\b/.test(res.stdout);
}

/**
 * Starts a session bus with no service folders in `dir`, then gnome-keyring-daemon on it with its
 * home and data folders inside `dir` and a login keyring unlocked from the start, so nothing
 * prompts. Its runtime folder, which holds its sockets, is inside `dir` too unless `dir` is too
 * deep for a socket path (socketDir); so is the bus's socket. Rejects when the bus cannot start;
 * a missing or silent gnome-keyring-daemon gives a bus with `secrets: false`.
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
  let keyring: ChildProcess | null = null;
  // gnome-keyring-daemon cuts a longer socket path short, and then binds somewhere else or fails.
  const runs = socketDir(join(dir, "run"), join("keyring", "control"));
  const stopAll = async () => {
    if (keyring) await killTree(keyring, { graceMs: 1000 });
    await bus.stop().finally(runs.remove);
  };
  try {
    const home = join(dir, "home");
    const run = runs.dir;
    mkdirSync(join(home, ".local", "share"), { recursive: true });
    mkdirSync(run, { recursive: true, mode: 0o700 });
    const started: ChildProcess = spawn(
      keyringDaemon,
      ["--foreground", "--components=secrets", "--unlock"],
      {
        detached: true,
        stdio: ["pipe", "ignore", "pipe"],
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          XDG_DATA_HOME: join(home, ".local", "share"),
          XDG_RUNTIME_DIR: run,
          DBUS_SESSION_BUS_ADDRESS: bus.address,
        },
      },
    );
    keyring = started;
    let err = "";
    let spawnError: string | null = null;
    started.on("error", (e) => (spawnError = `cannot start ${keyringDaemon}: ${e.message}`));
    started.stdin?.on("error", () => {});
    started.stderr?.on("data", (d) => (err = (err + d).slice(-500)));
    started.stdin?.end(PASSWORD);
    let noSecrets: string | null = null;
    const until = Date.now() + timeoutMs;
    for (;;) {
      if (spawnError) noSecrets = spawnError;
      else if (started.exitCode !== null || started.signalCode !== null)
        noSecrets = `${keyringDaemon} exited (${started.exitCode ?? started.signalCode}): ${err}`;
      else if (Date.now() >= until) noSecrets = `${keyringDaemon} did not answer: ${err}`;
      else if (started.pid) {
        const answer = owned(bus.address, "org.freedesktop.secrets", dbusSend);
        if (answer) break;
        if (answer === null) noSecrets = `cannot run ${dbusSend} (package dbus)`;
      }
      if (noSecrets) break;
      await sleep(100);
    }
    const pids = [bus.pid, started.pid].filter((p): p is number => p !== undefined);
    if (noSecrets) {
      await killTree(started, { graceMs: 1000 });
      keyring = null;
    }
    return {
      address: bus.address,
      secrets: !noSecrets,
      noSecrets: noSecrets?.trim() ?? null,
      pids,
      stop: stopAll,
    };
  } catch (e) {
    await stopAll();
    throw e;
  }
}

/** A started bus as runWithBus takes it. */
export type RunBus = { address: string; stop: () => Promise<void> };

/** The signals runWithBus stops the bus for, and their numbers for the exit status. */
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Runs `command` (mach) with `env`, on the bus `startBus` gives (none: `env` as it is), and stops
 * that bus after it exits, whatever ends the run: the bus's processes are detached, so a signal
 * to this process's group does not reach them. A terminal's ctrl+c reaches the command too;
 * SIGTERM and SIGHUP are passed on to it. A signal before the command starts stops the bus and
 * ends the run. Resolves to the command's exit status (128 + the signal's number for a signal).
 */
export async function runWithBus(
  command: string,
  args: string[],
  {
    cwd,
    env,
    startBus,
  }: {
    cwd?: string;
    env: Record<string, string | undefined>;
    startBus: (() => Promise<RunBus | null>) | null;
  },
): Promise<number> {
  let child: ChildProcess | null = null;
  let early: NodeJS.Signals | null = null;
  const onSignal = (signal: NodeJS.Signals) => {
    if (!child) early ??= signal;
    else if (signal !== "SIGINT") child.kill(signal);
  };
  for (const s of SIGNALS) process.on(s, onSignal);
  const stop = (bus: RunBus | null) =>
    bus?.stop().catch((e) => console.error(`npm run mochitest: stopping the test bus: ${e}`));
  const statusOf = (signal: NodeJS.Signals) => 128 + (constants.signals[signal] ?? 0);
  try {
    const bus = startBus ? await startBus() : null;
    if (early) {
      await stop(bus);
      return statusOf(early);
    }
    const spawned = spawn(command, args, {
      cwd,
      stdio: "inherit",
      env: bus ? { ...env, DBUS_SESSION_BUS_ADDRESS: bus.address } : env,
    });
    child = spawned;
    const status = await new Promise<number>((resolve) => {
      spawned.on("error", () => resolve(1));
      spawned.on("exit", (code, signal) => resolve(code ?? (signal ? statusOf(signal) : 1)));
    });
    await stop(bus);
    return status;
  } finally {
    for (const s of SIGNALS) process.off(s, onSignal);
  }
}
