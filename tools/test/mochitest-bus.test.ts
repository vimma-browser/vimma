import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startTestBus } from "../mochitest-bus.ts";
import { tempDir } from "./temp-dir.ts";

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
      // Short: a unix socket path has at most 107 bytes.
      const dir = tempDir("vmb-");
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

  it.skipIf(!dbus)("without gnome-keyring-daemon, is a bus alone", async () => {
    const dir = tempDir("vmb-");
    const bus = await startTestBus(dir, { keyringDaemon: join(dir, "no-gnome-keyring-daemon") });
    try {
      expect(bus.address).toMatch(/^unix:path=/);
      expect(bus.secrets).toBe(false);
      expect(existsSync(join(dir, "home", ".local", "share", "keyrings"))).toBe(false);
    } finally {
      await bus.stop();
    }
    for (const pid of bus.pids) expect(alive(pid)).toBe(false);
  });

  it("fails when dbus-daemon cannot start, so the caller turns D-Bus off instead", async () => {
    const dir = tempDir("vmb-");
    await expect(startTestBus(dir, { dbusDaemon: join(dir, "no-dbus-daemon") })).rejects.toThrow(
      /no-dbus-daemon/,
    );
  });
});
