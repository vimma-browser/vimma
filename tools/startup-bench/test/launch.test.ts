// Runs the real launcher against the lane's build. Opt-in with VIMMA_STARTUP_BENCH_LAUNCH=1, so
// that `npm test` in a checkout with a build starts no browser; skipped without a build either.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBuild, startXvfb } from "../../e2e/launcher.ts";
import { prepareCase } from "../cases.ts";
import { aliveGroup, launch } from "../launch.ts";
import type { Display } from "../../e2e/launcher.ts";

const build = (() => {
  try {
    return findBuild({ artifact: true });
  } catch {
    return null;
  }
})();
const enabled = process.env.VIMMA_STARTUP_BENCH_LAUNCH === "1" && build !== null;

// With the switch set, as the e2e job sets it, a missing build fails instead of skipping every
// launch test, so the step cannot pass on tests that never ran.
it.runIf(process.env.VIMMA_STARTUP_BENCH_LAUNCH === "1")("the_switch_requires_a_build", () => {
  expect(build, "VIMMA_STARTUP_BENCH_LAUNCH=1 and no artifact build found").not.toBeNull();
});

/** Chrome code: the address of every tab. */
const URLS = `
const done = arguments[arguments.length - 1];
const win = Services.wm.getMostRecentWindow("navigator:browser");
done(win.gBrowser.tabs.map((t) => t.linkedBrowser.currentURI.spec));
`;

/** Chrome code: the tabs, the workspaces (containers) they are in, and how many are local pages. */
const WORKSPACES = `
const done = arguments[arguments.length - 1];
const tabs = Services.wm.getMostRecentWindow("navigator:browser").gBrowser.tabs;
done({
  tabs: tabs.length,
  workspaces: new Set(tabs.map((t) => t.userContextId)).size,
  local: tabs.filter((t) => t.linkedBrowser.currentURI.schemeIs("file")).length,
});
`;

describe.skipIf(!enabled)("a launch of the lane's build", () => {
  let display: Display;
  let root: string;
  beforeAll(async () => {
    display = await startXvfb({ width: 1280, height: 800 });
    root = mkdtempSync(join(tmpdir(), "startup-bench-launch-"));
  }, 30_000);
  afterAll(async () => {
    await display?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("a_warm_launch_reports_every_metric", async () => {
    if (!build) return;
    const warm = await prepareCase("warm", { build, display: display.display, root });
    const r = await launch({ build, display: display.display, profile: warm.profile() });
    expect(r.error).toBeNull();
    const s = r.sample;
    if (!s) throw new Error("no sample");
    const unread = Object.entries(s).filter(([, v]) => v === null);
    expect(unread.map(([k]) => k)).toEqual([]);
    for (const k of [
      "main",
      "createTopLevelWindow",
      "firstPaint2",
      "delayedStartupFinished",
      "sessionRestored",
      "vimmaScript",
    ] as const) {
      expect(s[k], k).toBeGreaterThan(0);
    }
    expect(s.firstPaint2 as number).toBeGreaterThan(s.createTopLevelWindow as number);
    expect(s.vimmaScript as number).toBeLessThan(s.firstPaint2 as number);
    expect(s.vimmaModules).toBeGreaterThan(50);
    expect(s.tabs).toBe(warm.expectedTabs);
    expect(s.contentProcesses).toBeGreaterThan(0);
    expect(existsSync(warm.profile())).toBe(true);
  }, 120_000);

  it("a_fresh_launch_starts_a_new_profile_with_the_first_run_welcome", async () => {
    if (!build) return;
    const fresh = await prepareCase("fresh", { build, display: display.display, root });
    const profile = fresh.profile();
    expect(readdirSync(profile)).toEqual([]);
    const r = await launch({ build, display: display.display, profile, script: URLS });
    expect(r.error).toBeNull();
    expect(r.sample?.tabs).toBe(fresh.expectedTabs);
    expect(r.scriptResult).toContain("about:vimma-setup");
    const next = fresh.profile();
    expect(existsSync(profile)).toBe(false);
    expect(readdirSync(next)).toEqual([]);
  }, 120_000);

  it("restore_30_restores_30_tabs_in_three_workspaces", async () => {
    if (!build) return;
    const restore = await prepareCase("restore-30", { build, display: display.display, root });
    for (let i = 0; i < 2; i++) {
      const r = await launch({
        build,
        display: display.display,
        profile: restore.profile(),
        script: WORKSPACES,
      });
      expect(r.error).toBeNull();
      expect(r.sample?.tabs).toBe(30);
      expect(r.sample?.loadedTabs).toBeGreaterThan(0);
      expect(r.scriptResult).toEqual({ tabs: 30, workspaces: 3, local: 30 });
    }
  }, 180_000);

  it("cache_dropped_starts_without_a_startup_cache", async () => {
    if (!build) return;
    const dropped = await prepareCase("cache-dropped", { build, display: display.display, root });
    for (let i = 0; i < 2; i++) {
      const profile = dropped.profile();
      expect(existsSync(join(profile, "startupCache"))).toBe(false);
      expect(existsSync(join(profile, "prefs.js"))).toBe(true);
      const r = await launch({ build, display: display.display, profile });
      expect(r.error).toBeNull();
      expect(r.sample?.tabs).toBe(dropped.expectedTabs);
      // the start wrote a new cache, which the next launch must not find
      expect(existsSync(join(profile, "startupCache"))).toBe(true);
    }
  }, 180_000);

  it("no_browser_is_left_after_an_error", async () => {
    if (!build) return;
    const profile = mkdtempSync(join(root, "p-"));
    const r = await launch({
      build,
      display: display.display,
      profile,
      readTimeoutMs: 1,
    });
    expect(r.error).toMatch(/read timeout/);
    expect(r.pid).toBeGreaterThan(0);
    expect(aliveGroup(r.pid as number)).toBe(false);
  }, 120_000);

  it("an_interrupt_leaves_no_browser_and_no_profile", async () => {
    // the command, interrupted after its first pair, with its own temporary folder to look in;
    // --base HEAD, so that no baseline lane is built first (a CI runner has none)
    const tmp = mkdtempSync(join(root, "tmp-"));
    const command = join(import.meta.dirname, "..", "startup-bench.ts");
    const child = spawn(
      process.execPath,
      [command, "--cases", "warm", "--base", "HEAD", "--pairs", "10"],
      {
        env: { ...process.env, TMPDIR: tmp, DISPLAY: display.display },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    const exit = new Promise<number | null>((resolve) =>
      child.once("exit", (code) => resolve(code)),
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no pair finished")), 90_000);
      let err = "";
      child.stderr.on("data", (d: Buffer) => {
        // a progress dot, not a dot in a warning Node prints first
        err += d.toString();
        if (/(^|\n)\.+$/.test(err)) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    child.kill("SIGINT");
    expect(await exit).toBe(130);
    expect(readdirSync(tmp)).toEqual([]);
    const ours = readdirSync("/proc")
      .filter((p) => /^\d+$/.test(p))
      .filter((p) => {
        try {
          return readFileSync(`/proc/${p}/cmdline`, "utf8").includes(tmp);
        } catch {
          return false;
        }
      });
    expect(ours).toEqual([]);
  }, 180_000);
});
