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
    // the command, interrupted after its first pair, with its own temporary folder to look in
    const tmp = mkdtempSync(join(root, "tmp-"));
    const command = join(import.meta.dirname, "..", "startup-bench.ts");
    const child = spawn(process.execPath, [command, "--pairs", "10"], {
      env: { ...process.env, TMPDIR: tmp, DISPLAY: display.display },
      stdio: ["ignore", "ignore", "pipe"],
    });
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
