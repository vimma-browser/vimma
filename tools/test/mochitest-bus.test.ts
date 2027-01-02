import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it, onTestFinished } from "vitest";
import { SOCKET_PATH_MAX } from "../e2e/launcher.ts";
import { runWithBus, startTestBus } from "../mochitest-bus.ts";

/**
 * A fresh folder under /tmp itself, removed when the test ends: a unix socket path has at most
 * 107 bytes, and TMPDIR may be long.
 */
const busDir = () => {
  const dir = mkdtempSync("/tmp/vmb-");
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const has = (bin: string) => {
  try {
    execFileSync("/bin/sh", ["-c", `command -v ${bin}`], { encoding: "utf8" });
    return true;
  } catch {
    return false;
  }
};
const dbus = has("dbus-daemon") && has("dbus-send");
const keyring = dbus && has("gnome-keyring-daemon") && has("secret-tool");

/** Whether process `pid` still runs. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Issue #1837: a mochitest run gets a session bus of its own, so its notifications never reach
// the developer's desktop, with a throwaway Secret Service on it, so the tests that store through
// OSKeyStore (libsecret, wherever it is installed) pass without the developer's keyring.
describe("startTestBus", () => {
  it.skipIf(!keyring)(
    "runs a private bus with a throwaway Secret Service, kept inside its folder",
    async () => {
      const dir = busDir();
      const bus = await startTestBus(dir);
      try {
        expect(bus.address).toMatch(/^unix:path=/);
        expect(bus.address).toContain(dir);
        expect(bus.secrets).toBe(true);
        const env = { PATH: process.env.PATH ?? "/usr/bin", DBUS_SESSION_BUS_ADDRESS: bus.address };
        execFileSync("secret-tool", ["store", "--label=probe", "vimma-test", "probe"], {
          env,
          input: "s3cret",
          timeout: 10_000,
        });
        const back = execFileSync("secret-tool", ["lookup", "vimma-test", "probe"], {
          env,
          encoding: "utf8",
          timeout: 10_000,
        });
        expect(back).toBe("s3cret");
        expect(readdirSync(join(dir, "home", ".local", "share", "keyrings"))).toContain(
          "login.keyring",
        );
      } finally {
        await bus.stop();
      }
      for (const pid of bus.pids) expect(alive(pid)).toBe(false);
    },
    30_000,
  );

  // The e2e harness starts it in the scenario's profile, under TMPDIR, which can be too deep for
  // the bus's and gnome-keyring's sockets.
  it.skipIf(!keyring)(
    "runs the bus and the Secret Service from a folder too deep for a socket path",
    async () => {
      // As long as a socket path can be: gnome-keyring-daemon cuts a longer path to this length,
      // and then finds the folder itself there.
      const parent = busDir();
      const dir = join(parent, "d".repeat(SOCKET_PATH_MAX - parent.length - 1));
      mkdirSync(dir);
      const bus = await startTestBus(dir);
      const socket = /^unix:path=([^,]+)/.exec(bus.address)?.[1] ?? "";
      try {
        expect(bus.noSecrets).toBe(null);
        expect(bus.secrets).toBe(true);
        expect(existsSync(socket)).toBe(true);
      } finally {
        await bus.stop();
      }
      expect(existsSync(dirname(socket))).toBe(false);
      expect(readdirSync(parent)).toEqual([basename(dir)]);
    },
    30_000,
  );

  it.skipIf(!dbus)("without gnome-keyring-daemon, is a bus alone", async () => {
    const dir = busDir();
    const bus = await startTestBus(dir, { keyringDaemon: join(dir, "no-gnome-keyring-daemon") });
    try {
      expect(bus.address).toMatch(/^unix:path=/);
      expect(bus.secrets).toBe(false);
      expect(bus.noSecrets).toMatch(/cannot start .*no-gnome-keyring-daemon/);
      expect(existsSync(join(dir, "home", ".local", "share", "keyrings"))).toBe(false);
    } finally {
      await bus.stop();
    }
    for (const pid of bus.pids) expect(alive(pid)).toBe(false);
  });

  it.skipIf(!keyring)("without dbus-send, says so at once instead of waiting", async () => {
    const dir = busDir();
    const started = Date.now();
    const bus = await startTestBus(dir, { dbusSend: join(dir, "no-dbus-send") });
    try {
      expect(bus.secrets).toBe(false);
      expect(bus.noSecrets).toMatch(/cannot run .*no-dbus-send/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await bus.stop();
    }
    for (const pid of bus.pids) expect(alive(pid)).toBe(false);
  });

  it("fails when dbus-daemon cannot start, so the caller turns D-Bus off instead", async () => {
    const dir = busDir();
    await expect(startTestBus(dir, { dbusDaemon: join(dir, "no-dbus-daemon") })).rejects.toThrow(
      /no-dbus-daemon/,
    );
  });
});

/** A stand-in for a started bus that records its stop. */
function fakeBus() {
  const bus = { address: "unix:path=/fake/bus", stopped: 0, stop: async () => void bus.stopped++ };
  return bus;
}

/** Waits for `file` to exist (the fake mach's sign that it runs). */
async function until(file: string) {
  for (let i = 0; i < 100 && !existsSync(file); i++) await sleep(50);
  expect(existsSync(file)).toBe(true);
}

describe("runWithBus", () => {
  const sh = (dir: string, script: string) =>
    ["/bin/sh", ["-c", script.replaceAll("$DIR", dir)]] as const;

  it("runs the command on the bus, passes its exit status on, then stops the bus", async () => {
    const dir = busDir();
    const bus = fakeBus();
    const [cmd, args] = sh(dir, 'printf %s "$DBUS_SESSION_BUS_ADDRESS" > $DIR/addr; exit 3');
    const status = await runWithBus(cmd, [...args], {
      env: { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: "disabled:" },
      startBus: async () => bus,
    });
    expect(status).toBe(3);
    expect(readFileSync(join(dir, "addr"), "utf8")).toBe("unix:path=/fake/bus");
    expect(bus.stopped).toBe(1);
  });

  it("without a bus, keeps the address it was given (D-Bus off)", async () => {
    const dir = busDir();
    const [cmd, args] = sh(dir, 'printf %s "$DBUS_SESSION_BUS_ADDRESS" > $DIR/addr');
    for (const startBus of [null, async () => null]) {
      const status = await runWithBus(cmd, [...args], {
        env: { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: "disabled:" },
        startBus,
      });
      expect(status).toBe(0);
      expect(readFileSync(join(dir, "addr"), "utf8")).toBe("disabled:");
    }
  });

  it("passes SIGTERM and SIGHUP on to the command and still stops the bus", async () => {
    for (const signal of ["SIGTERM", "SIGHUP"] as const) {
      const dir = busDir();
      const bus = fakeBus();
      const [cmd, args] = sh(
        dir,
        `trap 'exit 7' TERM HUP; : > $DIR/ready; while :; do sleep 0.05; done`,
      );
      const run = runWithBus(cmd, [...args], {
        env: { PATH: process.env.PATH },
        startBus: async () => bus,
      });
      await until(join(dir, "ready"));
      process.emit(signal, signal);
      expect(await run).toBe(7);
      expect(bus.stopped).toBe(1);
    }
  });

  it("on a signal while the bus starts, stops the bus and never runs the command", async () => {
    const dir = busDir();
    const bus = fakeBus();
    const [cmd, args] = sh(dir, ": > $DIR/ran");
    const status = await runWithBus(cmd, [...args], {
      env: { PATH: process.env.PATH },
      startBus: async () => {
        process.emit("SIGINT", "SIGINT");
        return bus;
      },
    });
    expect(status).toBe(130);
    expect(bus.stopped).toBe(1);
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  it("leaves no signal handler behind", async () => {
    const before = process.listenerCount("SIGTERM");
    await runWithBus("/bin/true", [], { env: { PATH: process.env.PATH }, startBus: null });
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });
});
