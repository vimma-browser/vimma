#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Records the jar log of one start of a packaged build (docs/specs/release-pgo-lto.md,
 * decisions 4 and 5, behaviour 8).
 *
 *   xvfb-run -a node tools/release/jarlog-run.ts --binary <unpacked>/vimma/vimma \
 *     --log <objdir>/jarlog/en-US.log [--quiet-ms 10000]
 *
 * Starts the browser once, in a new profile and with a HOME of its own, both deleted afterwards,
 * with MOZ_JAR_LOG_FILE naming the log: the parent process then appends "<archive> <member>" for
 * the first read of each member of an archive under the application directory
 * (modules/libjar/nsZipArchive.cpp), which `./mach package` uses to put those members first
 * (R3). MOZ_DISABLE_NONLOCAL_CONNECTIONS=1 makes the browser abort on a connection to a public
 * address (netwerk/base/nsSocketTransport2.cpp; loopback, private and link-local addresses are not
 * blocked, and name lookups still go out), and the profile's prefs turn off what would try one
 * (JARLOG_PREFS), so the order depends on no remote host. The run waits until the log holds a read from omni.ja and one of
 * Vimma's own chrome files from browser/omni.ja (the first window has loaded Vimma), and then
 * until the log has not grown for --quiet-ms (startup and its idle tasks are done), and quits the
 * browser with SIGTERM, or SIGKILL after a grace period. A browser that exits first, or never
 * reads Vimma's chrome, fails the run.
 *
 * Node built-ins only. X11 only: WAYLAND_DISPLAY is not passed on, so the window opens on the
 * DISPLAY the caller gives (xvfb-run in CI).
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PROFILE_PREFS, userJs } from "../e2e/profile-prefs.ts";

/**
 * The e2e harness's profile prefs (first-run pages, telemetry, updates and background network
 * off), less those that only a test needs: the control socket, which loads modules a user's start
 * does not, and the settings that fix pixels for screenshots.
 */
const TEST_ONLY = new Set([
  "vimma.control.enabled",
  "vimma.theme.source",
  "ui.prefersReducedMotion",
  "gfx.webrender.software",
  "focusmanager.testmode",
  "layout.css.devPixelsPerPx",
  "ui.systemUsesDarkTheme",
  "layout.css.prefers-color-scheme.content-override",
  "browser.urlbar.placeholderName",
  "browser.urlbar.placeholderName.private",
]);
export const JARLOG_PREFS: ReadonlyArray<readonly [string, boolean | number | string]> = [
  ...PROFILE_PREFS.filter(([name]) => !TEST_ONLY.has(name)),
  // Vimma's update check asks updates.vimma.dev seconds after the start, through Firefox's
  // checker and the URL in application.ini; app.update.disabledForTesting holds only under a
  // test harness.
  ["vimma.update.enabled", false],
];

/** Passed on from the caller's environment; everything else is set here. */
const PASSED = ["PATH", "DISPLAY", "XAUTHORITY", "LANG", "LC_ALL", "TMPDIR"];
const VIMMA_CHROME = /^browser\/omni\.ja chrome\/browser\/content\/browser\/vimma\//m;
const OMNI = /^omni\.ja \S/m;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A deadline to race against: unref'd, so a won race leaves no timer holding the process. */
const deadline = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

/** Reads per archive, from the log's lines. */
function counts(text: string) {
  const archives: Record<string, number> = {};
  let lines = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const m = /^(\S+) \S/.exec(line);
    if (!m?.[1])
      throw new Error(`the jar log has a line that is not '<archive> <member>': ${line}`);
    archives[m[1]] = (archives[m[1]] ?? 0) + 1;
    lines++;
  }
  return { lines, archives };
}

export async function jarlogRun({
  binary,
  log,
  quietMs = 10_000,
  pollMs = 500,
  graceMs = 30_000,
  timeoutMs = 180_000,
  env = process.env,
  warn = (line: string) => console.log(`::warning::${line}`),
}: {
  binary: string;
  log: string;
  quietMs?: number;
  pollMs?: number;
  graceMs?: number;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  warn?: (line: string) => void;
}): Promise<{ lines: number; archives: Record<string, number> }> {
  const file = resolve(log);
  mkdirSync(dirname(file), { recursive: true });
  // The browser appends: a log left by an earlier run would put its reads first.
  rmSync(file, { force: true });
  const root = mkdtempSync(join(tmpdir(), "vimma-jarlog-"));
  const profile = join(root, "profile");
  const home = join(root, "home");
  mkdirSync(profile);
  mkdirSync(home);
  writeFileSync(join(profile, "user.js"), userJs(JARLOG_PREFS));
  const childEnv: NodeJS.ProcessEnv = {};
  for (const name of PASSED) if (env[name] !== undefined) childEnv[name] = env[name];
  Object.assign(childEnv, {
    HOME: home,
    MOZ_JAR_LOG_FILE: file,
    MOZ_DISABLE_NONLOCAL_CONNECTIONS: "1",
    MOZ_CRASHREPORTER_DISABLE: "1",
  });

  // Its own process group, so the content processes can be stopped with it.
  const child = spawn(resolve(binary), ["--no-remote", "--profile", profile], {
    env: childEnv,
    detached: true,
    stdio: ["ignore", "ignore", "inherit"],
  });
  let exited: string | null = null;
  const done = new Promise<void>((r) =>
    child.on("exit", (code, signal) => {
      exited = signal ? `signal ${signal}` : `code ${code}`;
      r();
    }),
  );
  child.on("error", (e) => {
    exited = `error ${e.message}`;
  });
  const killGroup = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      // the group is gone already
    }
  };

  try {
    const start = Date.now();
    let size = -1;
    let changed = start;
    let ready = false;
    for (;;) {
      await sleep(pollMs);
      if (exited) {
        throw new Error(`the browser exited (${exited}) before its first window loaded Vimma`);
      }
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (text.length !== size) {
        size = text.length;
        changed = Date.now();
      }
      ready ||= OMNI.test(text) && VIMMA_CHROME.test(text);
      if (ready && Date.now() - changed >= quietMs) break;
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          ready
            ? `the browser was still reading after ${timeoutMs} ms`
            : `no read of Vimma's chrome from browser/omni.ja within ${timeoutMs} ms`,
        );
      }
    }
    child.kill("SIGTERM");
    const quit = await Promise.race([done.then(() => true), deadline(graceMs).then(() => false)]);
    if (!quit) {
      warn(`the browser did not quit within ${graceMs} ms of SIGTERM; stopped with SIGKILL`);
      killGroup();
      await done;
    }
    return counts(readFileSync(file, "utf8"));
  } finally {
    killGroup();
    if (!exited) await Promise.race([done, deadline(graceMs)]);
    rmSync(root, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      binary: { type: "string" },
      log: { type: "string" },
      "quiet-ms": { type: "string" },
    },
  });
  if (!values.binary || !values.log) {
    throw new Error("usage: jarlog-run.ts --binary <vimma> --log <en-US.log> [--quiet-ms N]");
  }
  const quietMs = values["quiet-ms"] ? Number(values["quiet-ms"]) : undefined;
  const r = await jarlogRun({ binary: values.binary, log: values.log, quietMs });
  const parts = Object.entries(r.archives).map(([a, n]) => `${a} ${n}`);
  console.log(`jar log: ${r.lines} reads (${parts.join(", ")})`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.log(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
