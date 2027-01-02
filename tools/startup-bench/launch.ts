// One measured start of a Vimma build (docs/specs/startup-benchmark.md, behaviour 4 and 7,
// decision 1): spawn it under the given X display with Marionette on a free loopback port, read
// the startup timeline once the first window's delayed startup and session restore are done, and
// quit it through Marionette, which writes the session as a user's quit does. The browser runs in
// its own process group, which is killed whatever happened, so no browser outlives a launch.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { browserEnv, userJs } from "../e2e/launcher.ts";
import { Marionette } from "./marionette.ts";
import type { Build } from "../e2e/launcher.ts";
import type { Sample } from "./report.ts";

/**
 * The profile's prefs: no request leaves the machine (telemetry upload, studies, remote
 * settings, update checks, Safe Browsing lists, the add-on API of the setup page) and nothing
 * stops a quit or asks about the default browser. Everything else keeps the build's defaults,
 * so the start measured is a user's. Marionette's own recommended prefs are off for the same
 * reason: they also turn off session restore (engine/remote/shared/RecommendedPreferences.sys.mjs).
 * Telemetry still records, as Glean holds delayedStartupFinished; only its upload goes nowhere.
 */
export const BENCH_PREFS: ReadonlyArray<readonly [string, boolean | number | string]> = [
  ["remote.prefs.recommended", false],
  ["browser.shell.checkDefaultBrowser", false],
  ["browser.warnOnQuit", false],
  ["browser.warnOnQuitShortcut", false],
  ["browser.tabs.warnOnClose", false],
  ["browser.sessionstore.resume_from_crash", true],
  ["toolkit.startup.max_resumed_crashes", -1],
  ["datareporting.policy.dataSubmissionEnabled", false],
  ["datareporting.policy.dataSubmissionPolicyBypassNotification", true],
  ["toolkit.telemetry.server", "data:,"],
  ["telemetry.fog.test.localhost_port", -1],
  ["app.normandy.enabled", false],
  ["app.normandy.api_url", ""],
  ["app.shield.optoutstudies.enabled", false],
  ["app.update.disabledForTesting", true],
  ["vimma.update.enabled", false],
  // A seen version newer than any build: no release notes tab after an "update" (whats-new).
  ["vimma.whatsnew.seen", "1000.0.0"],
  ["vimma.setup.amoApi", "http://127.0.0.1:1/"],
  ["extensions.update.enabled", false],
  ["extensions.getAddons.cache.enabled", false],
  ["extensions.systemAddon.update.enabled", false],
  ["browser.search.update", false],
  ["browser.region.network.url", ""],
  ["browser.safebrowsing.update.enabled", false],
  ["browser.safebrowsing.provider.mozilla.updateURL", ""],
  ["services.settings.server", "data:,#remote-settings-dummy/v1"],
  ["network.captive-portal-service.enabled", false],
  ["network.connectivity-service.enabled", false],
  ["browser.topsites.contile.enabled", false],
  ["dom.push.connection.enabled", false],
  ["geo.provider.network.url", ""],
];

/** How long Marionette may take to listen, and the read to answer. */
export const CONNECT_TIMEOUT_MS = 60_000;
export const READ_TIMEOUT_MS = 60_000;
/** How long a quit may take before the process group is killed. */
export const QUIT_TIMEOUT_MS = 20_000;
/** At most this much of the browser's stderr is kept, for a failed launch's report. */
const STDERR_KEEP = 4000;

/**
 * Chrome code run through Marionette once the window is up: waits for delayed startup and the
 * session restore, then reads the timeline (behaviour 4). sessionRestored is recorded a moment
 * after promiseAllWindowsRestored, by an idle task, so the read waits up to 5 s for it.
 * Glean's testGetValue deadlocks the main thread until FOG is initialized
 * (toolkit/components/glean/xpcom/nsIFOG.idl, `initialized`), and FOG is initialized by an idle
 * task that awaits file reads first (browser/components/StartupTelemetry.sys.mjs, initFOG). On a
 * new profile's first start under load, that task can still be pending when Marionette answers,
 * so the read waits for `Services.fog.initialized` before reading Glean.
 */
export const READ_SCRIPT = `
const [done] = arguments;
(async () => {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  await win.delayedStartupPromise;
  await win.SessionStore.promiseAllWindowsRestored;
  for (let i = 0; i < 100 && !Services.startup.getStartupInfo().sessionRestored; i++) {
    await new Promise((r) => win.setTimeout(r, 50));
  }
  // no limit of its own: a FOG that never initializes is the launch's read timeout
  while (!Services.fog.initialized) await new Promise((r) => win.setTimeout(r, 50));
  const info = Services.startup.getStartupInfo();
  const t0 = info.process.getTime();
  const at = (k) => (info[k] ? info[k].getTime() - t0 : null);
  let delayed = null;
  try {
    delayed = Glean.browserTimings.startupTimeline.delayedStartupFinished.testGetValue() ?? null;
  } catch {}
  const mark = (name) => win.performance.getEntriesByName(name, "mark")[0]?.startTime ?? null;
  const start = mark("vimma-script-start");
  const end = mark("vimma-script-end");
  const tabs = win.gBrowser.tabs;
  done({
    main: at("main"),
    createTopLevelWindow: at("createTopLevelWindow"),
    firstPaint2: at("firstPaint2"),
    sessionRestored: at("sessionRestored"),
    delayedStartupFinished: delayed,
    vimmaScript: start !== null && end !== null ? end - start : null,
    vimmaModules: Cu.loadedESModules.filter((u) => u.startsWith("chrome://browser/content/vimma/")).length,
    tabs: tabs.length,
    loadedTabs: tabs.filter((t) => t.linkedPanel && !t.hasAttribute("pending")).length,
    contentProcesses: ChromeUtils.getAllDOMProcesses().length - 1,
  });
})().catch((e) => done({ error: String(e) }));
`;

/** The browsers the command has running, by process group, for the interrupt handler. */
const running = new Set<number>();
/** Set by killAll: the command is ending, and no further browser may start. */
let stopped = false;

/** Whether killAll has run: the command is ending. */
export function isStopped(): boolean {
  return stopped;
}

/**
 * Kills every browser the command started that still runs (behaviour 7), and waits up to
 * `waitMs` for their process groups to be gone, so that none writes into a profile being removed.
 */
export async function killAll(waitMs = 5000): Promise<void> {
  stopped = true;
  const pids = [...running];
  running.clear();
  for (const pid of pids) killGroup(pid);
  await groupsGone(pids, waitMs);
}

/** How long a launch waits for its killed process group to be gone. */
const GROUP_GONE_TIMEOUT_MS = 5000;

/**
 * Waits up to `waitMs` until no process of the groups `pids` lead is left. A SIGKILLed process
 * stays in its group until the kernel has torn it down and its parent (or init, for the content
 * processes whose parent died first) has reaped it, so a group just killed can still answer.
 */
async function groupsGone(pids: number[], waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (pids.some(aliveGroup) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
}

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // gone already
  }
}

/** Whether any process of the group `pid` leads still runs. */
export function aliveGroup(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const address = s.address();
      s.close(() =>
        address && typeof address !== "string"
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

export interface LaunchResult {
  sample: Sample | null;
  /** Why the launch did not read, or null. */
  error: string | null;
  /** The browser's process id, which also names its process group. */
  pid: number | null;
  /** What `script` returned, when one was given. */
  scriptResult?: unknown;
}

const timeout = (ms: number, what: string) =>
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error(what)), ms).unref());

/**
 * One start of `build` on `profile`: the read, then `script` (chrome code that calls its last
 * argument when done, run with `scriptArgs` before it) when given, then the quit.
 */
export async function launch({
  build,
  display,
  profile,
  script,
  scriptArgs = [],
  readTimeoutMs = READ_TIMEOUT_MS,
}: {
  build: Build;
  display: string;
  profile: string;
  script?: string;
  scriptArgs?: unknown[];
  readTimeoutMs?: number;
}): Promise<LaunchResult> {
  if (stopped) return { sample: null, error: "stopped: the command is ending", pid: null };
  const port = await freePort();
  if (stopped) return { sample: null, error: "stopped: the command is ending", pid: null };
  const home = join(profile, "home");
  const tmp = join(profile, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(profile, "user.js"), userJs([...BENCH_PREFS, ["marionette.port", port]]));
  const env = browserEnv(process.env, {
    display,
    home,
    tmp,
    // Marionette runs chrome-context scripts only with this (remote/components/RemoteAgent.sys.mjs)
    extra: { ...build.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
  });
  const child = spawn(
    build.binary,
    ["-no-remote", "-profile", profile, "-marionette", "-width", "1280", "-height", "800"],
    { env, stdio: ["ignore", "ignore", "pipe"], detached: true },
  );
  const pid = child.pid ?? null;
  if (pid !== null) running.add(pid);
  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-STDERR_KEEP);
  });
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
  // Marionette's connect stops retrying once the browser is gone or never started.
  const gone = new AbortController();
  void exited.then(() => gone.abort());
  const spawnError = new Promise<never>((_, reject) => child.once("error", reject));
  spawnError.catch(() => gone.abort());

  let sample: Sample | null;
  let error: string | null = null;
  let scriptResult: unknown;
  let m: Marionette | null = null;
  try {
    const exitedEarly = exited.then(() => {
      throw new Error("the browser exited before Marionette answered");
    });
    exitedEarly.catch(() => {});
    m = await Promise.race([
      Marionette.connect(port, Date.now() + CONNECT_TIMEOUT_MS, gone.signal),
      spawnError,
      exitedEarly,
    ]);
    const session = m;
    const run = async (source: string, args: unknown[], ms: number) => {
      // Marionette takes a script's time limit from the session, not from the command.
      await session.send("WebDriver:SetTimeouts", { script: ms });
      const reply = (await Promise.race([
        session.send("WebDriver:ExecuteAsyncScript", { script: source, args }),
        timeout(ms + 5000, "read timeout"),
      ])) as { value: unknown };
      return reply.value;
    };
    await m.send("WebDriver:NewSession", { capabilities: {} });
    await m.send("Marionette:SetContext", { value: "chrome" });
    // Another browser could have taken the port between freePort and this one's start: never
    // script or quit a browser this launch did not start.
    const owner = (await m.send("WebDriver:ExecuteScript", {
      script: "return Services.appinfo.processID;",
      args: [],
    })) as { value: unknown };
    if (owner.value !== pid) {
      m.close();
      m = null;
      throw new Error(`port ${port} answered for process ${String(owner.value)}, not ${pid}`);
    }
    const read = (await Promise.race([
      run(READ_SCRIPT, [], readTimeoutMs),
      timeout(readTimeoutMs, "read timeout"),
    ])) as Sample & { error?: string };
    if (read.error) throw new Error(`read failed: ${read.error}`);
    sample = read;
    if (script) scriptResult = await run(script, scriptArgs, READ_TIMEOUT_MS);
    await Promise.race([
      m.send("Marionette:Quit", { flags: ["eAttemptQuit"] }).catch(() => {}),
      timeout(QUIT_TIMEOUT_MS, "quit timeout"),
    ]);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    sample = null;
  } finally {
    m?.close();
  }
  if (pid !== null) {
    if (error) killGroup(pid);
    const killer = setTimeout(() => killGroup(pid), QUIT_TIMEOUT_MS);
    await exited;
    clearTimeout(killer);
    // content processes that outlived their parent
    killGroup(pid);
    await groupsGone([pid], GROUP_GONE_TIMEOUT_MS);
    running.delete(pid);
  }
  if (error && stderr) error += `\n${stderr.trim().split("\n").slice(-5).join("\n")}`;
  return { sample, error, pid, ...(script ? { scriptResult } : {}) };
}
