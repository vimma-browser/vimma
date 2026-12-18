// One `npm run mochitest` at a time starts its test servers, so parallel lanes do not collide on
// the harness's ports (issue #2417, docs/runbook/parallel-browser-lanes.md).
//
// Desktop mochitests take fixed ports (HTTP 8888, ssltunnel 4443, WebSocket 9988; mozprofile's
// DEFAULT_PORTS) with no option to change them (only Android's options have --http-port and
// --ssl-port), and Marionette 2828 unless --marionette names another. runtests.py moves a server to a free port when it finds the fixed
// one taken, but it checks before it binds: the servers bind about a second later and Marionette
// later still, once the browser is up. Two runs that start inside that window both keep a port,
// and one run's harness then talks to the other's server or browser (startup timeouts,
// "could not open connection to the real server", add-on installs failing with
// ERROR_FILE_ACCESS). Holding a lock from before mach starts until the browser's Marionette
// listens closes the window; the run after it finds the ports taken and moves. The harness checks
// again for each manifest it starts; Vimma's tests are one manifest, so the first start is all.
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

/** The lock is a listening socket: the kernel frees it when its holder dies, so none goes stale. */
export const START_LOCK_PORT = 28470;

/** The lock's port, from VIMMA_MOCHITEST_LOCK_PORT when set; null (no lock) for 0. */
export function startLockPort(env: Record<string, string | undefined>): number | null {
  const raw = env.VIMMA_MOCHITEST_LOCK_PORT;
  if (raw === undefined || raw === "") return START_LOCK_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(port >= 0 && port <= 65535))
    throw new Error(`VIMMA_MOCHITEST_LOCK_PORT must be a port number (0 for no lock), not ${raw}`);
  return port === 0 ? null : port;
}

/** Whether mach's raw log shows the browser's Marionette listening, its last fixed port. */
export function harnessStarted(rawLog: string): boolean {
  return /\\tMarionette\\tINFO\\tListening on port \d+/.test(rawLog);
}

function listen(port: number): Promise<Server | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(null));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolve(server));
  });
}

/**
 * Takes the start lock, waiting for another run to release it; after `waitMs` goes ahead
 * without it, as the harness still moves off ports it finds in use.
 * @returns the release function (safe to call twice)
 */
export async function acquireStartLock(
  port: number,
  { waitMs = 120_000, log = console.error }: { waitMs?: number; log?: (m: string) => void } = {},
): Promise<() => void> {
  const deadline = Date.now() + waitMs;
  let said = false;
  for (;;) {
    const server = await listen(port);
    if (server) {
      let open = true;
      return () => {
        if (open) server.close();
        open = false;
      };
    }
    if (!said)
      log(
        `npm run mochitest: waiting for another run to start its test servers (port ${port}; ` +
          "VIMMA_MOCHITEST_LOCK_PORT=N to change)",
      );
    said = true;
    if (Date.now() >= deadline) {
      log(
        `npm run mochitest: starting anyway after ${waitMs / 1000} s; ` +
          "the harness moves off ports in use",
      );
      return () => {};
    }
    await sleep(Math.min(250, Math.max(0, deadline - Date.now())));
  }
}

/**
 * Calls `release` once `rawLog` shows the harness started (harnessStarted), or at `deadlineMs`.
 * @returns a function that stops watching
 */
export function releaseWhenStarted(
  rawLog: string,
  release: () => void,
  {
    pollMs = 250,
    deadlineMs = 90_000,
    log = console.error,
  }: { pollMs?: number; deadlineMs?: number; log?: (m: string) => void } = {},
): () => void {
  const deadline = Date.now() + deadlineMs;
  const timer = setInterval(() => {
    let text = "";
    try {
      text = readFileSync(rawLog, "utf8");
    } catch {
      // mach has not created it yet.
    }
    const started = harnessStarted(text);
    if (started || Date.now() >= deadline) {
      clearInterval(timer);
      // A changed Marionette log line would hold every parallel run this long: say so.
      if (!started)
        log(
          `npm run mochitest: no Marionette start seen in ${deadlineMs / 1000} s; ` +
            "letting the next run start",
        );
      release();
    }
  }, pollMs);
  timer.unref();
  return () => clearInterval(timer);
}
