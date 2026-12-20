import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it, onTestFinished } from "vitest";
import { mochitestCommand } from "../mochitest.ts";
import {
  START_LOCK_PORT,
  acquireStartLock,
  harnessStarted,
  releaseWhenStarted,
  startLockPort,
} from "../mochitest-start-lock.ts";

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const quiet = { log: () => {} };

describe("startLockPort", () => {
  it("is 28470 by default, beside e2e's 28471", () => {
    expect(START_LOCK_PORT).toBe(28470);
    expect(startLockPort({})).toBe(28470);
  });

  it("takes VIMMA_MOCHITEST_LOCK_PORT, and 0 turns the lock off", () => {
    expect(startLockPort({ VIMMA_MOCHITEST_LOCK_PORT: "28500" })).toBe(28500);
    expect(startLockPort({ VIMMA_MOCHITEST_LOCK_PORT: "0" })).toBeNull();
  });

  it("refuses a value that is not a port", () => {
    expect(() => startLockPort({ VIMMA_MOCHITEST_LOCK_PORT: "lots" })).toThrow(
      new Error("VIMMA_MOCHITEST_LOCK_PORT must be a port number (0 for no lock), not lots"),
    );
    for (const bad of ["70000", " ", "1e3", "-1"])
      expect(() => startLockPort({ VIMMA_MOCHITEST_LOCK_PORT: bad })).toThrow(
        new Error(`VIMMA_MOCHITEST_LOCK_PORT must be a port number (0 for no lock), not ${bad}`),
      );
  });
});

describe("harnessStarted", () => {
  // Lines as mach's --log-raw wrote them in a lane's run (mozlog's raw JSON).
  const server = '{"action": "log", "level": "INFO", "message": "runtests.py | Server pid: 1"}';
  const marionette =
    '{"action": "process_output", "process": "2", "data": "1797382536450\\tMarionette' +
    '\\tINFO\\tListening on port 2828"}';

  it("waits for the browser's Marionette, the last fixed port the harness takes", () => {
    expect(harnessStarted(server)).toBe(false);
    expect(harnessStarted(`${server}\n${marionette}\n`)).toBe(true);
  });
});

describe("acquireStartLock", () => {
  it("lets one run start at a time and hands over when released", async () => {
    const port = await freePort();
    const first = await acquireStartLock(port, { ...quiet, waitMs: 5000 });
    let second: (() => void) | null = null;
    const waiting = acquireStartLock(port, { ...quiet, waitMs: 5000 }).then((release) => {
      second = release;
    });
    await sleep(400);
    expect(second).toBeNull();
    first();
    await waiting;
    expect(second).toBeTypeOf("function");
    second!();
  });

  it("goes ahead after waitMs when the lock is never released", async () => {
    const port = await freePort();
    const held = await acquireStartLock(port, { ...quiet, waitMs: 5000 });
    onTestFinished(held);
    const said: string[] = [];
    const started = Date.now();
    const release = await acquireStartLock(port, { log: (m) => said.push(m), waitMs: 300 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    release();
    expect(said).toEqual([
      `npm run mochitest: waiting for another run to start its test servers (port ${port}; ` +
        "VIMMA_MOCHITEST_LOCK_PORT=N to change)",
      "npm run mochitest: starting anyway after 0.3 s; the harness moves off ports in use",
    ]);
  });
});

describe("releaseWhenStarted", () => {
  it("releases once the raw log shows the browser listening, or at the deadline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vmsl-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "raw.json");
    let released = 0;
    const said: string[] = [];
    const log = (m: string) => said.push(m);
    const stop = releaseWhenStarted(file, () => released++, { pollMs: 20, deadlineMs: 5000, log });
    onTestFinished(stop);
    await sleep(100);
    writeFileSync(file, '{"action": "log", "message": "runtests.py | Server pid: 1"}\n');
    await sleep(100);
    expect(released).toBe(0);
    appendFileSync(file, '{"data": "1\\tMarionette\\tINFO\\tListening on port 2828"}\n');
    await sleep(100);
    expect(released).toBe(1);

    let late = 0;
    expect(said).toEqual([]);
    releaseWhenStarted(join(dir, "never.json"), () => late++, { pollMs: 20, deadlineMs: 150, log });
    await sleep(300);
    expect(late).toBe(1);
    expect(said).toEqual([
      "npm run mochitest: no Marionette start seen in 0.15 s; letting the next run start",
    ]);
  });
});

describe("mochitestCommand", () => {
  it("adds a raw log for the start lock to watch, before the test paths", () => {
    const { args } = mochitestCommand(["tests/browser/"], "/repo/engine/", undefined, {
      platform: "linux",
      rawLog: "/tmp/x/raw.json",
    });
    expect(args).toEqual([
      "mochitest",
      "--headless",
      "--log-raw=/tmp/x/raw.json",
      "browser/base/zen-components/tests/browser/",
    ]);
  });
});
