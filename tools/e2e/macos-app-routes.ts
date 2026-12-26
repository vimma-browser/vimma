// The macOS app-routes smoke (docs/specs/app-routes.md, Tests, "macOS smoke"; macos.yml): a
// window-less helper app (tools/package/test/link-opener.swift) opens a link with Vimma through
// NSWorkspace, as Slack or Ghostty do, and the link must open in the workspace of the rule that
// names the helper, both while Vimma runs and when the link starts it. A link opened with
// `open -a` carries no names even when VIMMA_FROM is set in the caller's environment
// (MacApplicationDelegate-mm.patch, R7 in docs/security/02-workspace-routing.md). The bundle's
// own vimma-open (Contents/Resources/vimma-open), run under stub processes named after a
// terminal and its shell as `BROWSER=vimma-open` runs it, names them, both while Vimma runs and
// when it starts Vimma through LaunchServices, and returns at once.
//
//   node tools/e2e/macos-app-routes.ts --app <Vimma.app>
//
// It starts Vimma with windows, through LaunchServices, and registers apps in ~/Applications
// (LaunchServices launches nothing from a temporary directory), so it runs only on a CI runner:
// a headless start never receives Apple Events, because it does not run AppKit's event loop
// while it starts (MacApplicationDelegate.mm, InitializeMacApp).
import { execFile, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { ControlClient } from "./control-client.ts";
import { createProfile, waitForDiscovery } from "./launcher.ts";
import { startPageServer } from "./pages.ts";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const run = promisify(execFile);

export const OPENER_ID = "dev.vimma.test.link-opener";
export const OPENER_EXE = "link-opener";
/** The same helper as a bare executable, outside any bundle (decision 12: it names nothing). */
export const BARE_EXE = "vimma-bare-opener";
/** The stub processes vimma-open runs under, farthest first: a terminal and its shell. */
export const TERMINAL_CHAIN = ["ghostty", "zsh"];
/** The page the terminal's rule routes to `dev`. */
export const TERMINAL_PAGE = (base: string) => `${base}lean-read.html`;
const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/**
 * config.toml for every start: the helper's bundle identifier routes `article.html` to `work`,
 * its executable name routes `long.html` to `dev`, as would the bare helper's name for
 * `form.html` if it were passed, a link from the stub terminal routes `lean-read.html` to `dev`,
 * and any other link from the page server goes to `admin` by its domain. `home`, which no rule
 * names, is shown at the start.
 * @param base the page server's base URL, with a trailing slash
 */
export function smokeConfig(base: string): string {
  const host = new URL(base).hostname;
  return `schema = 2

[workspaces.home]
[workspaces.work]
[workspaces.dev]
[workspaces.admin]

[[routes]]
app = "${OPENER_ID}"
url = "${base}article.html"
workspace = "work"

[[routes]]
app = "${OPENER_EXE}"
url = "${base}long.html"
workspace = "dev"

[[routes]]
app = "${BARE_EXE}"
url = "${base}form.html"
workspace = "dev"

[[routes]]
app = "${TERMINAL_CHAIN[0]}"
url = "${TERMINAL_PAGE(base)}"
workspace = "dev"

[[routes]]
domain = "${host}"
workspace = "admin"
`;
}

/** The helper bundle's Info.plist: no Dock icon, no window. */
export function openerInfoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>${OPENER_ID}</string>
  <key>CFBundleExecutable</key>
  <string>${OPENER_EXE}</string>
  <key>CFBundleName</key>
  <string>Vimma link opener</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
`;
}

/**
 * swiftc's arguments for the helper's executable `out` from `source`. Without `-target`, swiftc
 * sets the binary's minimum macOS (`minos`) from the toolchain's SDK, which can be newer than the
 * Mac running it (minos 28.0 from an Xcode with the 26.5 SDK, #1898), and LaunchServices then
 * refuses to start the app (-10825). 13.0 matches the stub chain's -mmacosx-version-min.
 */
export function openerBuildArgs(out: string, source: string): string[] {
  return ["-target", "arm64-apple-macos13.0", "-O", "-o", out, source];
}

/** Throws unless this is a GitHub Actions runner: the smoke opens windows and registers apps. */
export function refuseOutsideCi(env: Record<string, string | undefined>) {
  if (env.GITHUB_ACTIONS !== "true") {
    throw new Error(
      "macos-app-routes runs only on a CI runner: it starts Vimma with windows through " +
        "LaunchServices and registers apps in ~/Applications",
    );
  }
}

type State = { workspace?: string | null; tabs?: Array<{ url?: string }> } | null;

/** Whether `state` shows `workspace` with a tab on `url` in it. */
export function stateShows(state: State, { workspace, url }: { workspace: string; url: string }) {
  return state?.workspace === workspace && (state.tabs ?? []).some((t) => t.url === url);
}

/**
 * A VIMMA_FROM the cold start's caller inherits, a name no rule of smokeConfig matches: the link
 * shown in dev proves vimma-open's own names replaced it (R7).
 */
export const INHERITED_FROM = "nobody-matches";

/**
 * vimma-open's environment: the runner's, with VIMMA_FROM set to `from` or else removed, plus
 * XRE_PROFILE_PATH, which Firefox's profile selection takes before anything else
 * (nsToolkitProfileService.cpp, SelectStartupProfile). So the vimma that forwards a link looks for
 * the test profile's instance, and a Vimma that `open -a` starts, which inherits open's
 * environment, runs on that profile.
 */
export function vimmaOpenEnv(
  profile: string,
  env: Record<string, string | undefined>,
  from?: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && k !== "VIMMA_FROM") out[k] = v;
  if (from !== undefined) out.VIMMA_FROM = from;
  out.XRE_PROFILE_PATH = profile;
  return out;
}

/**
 * Copies of tools/package/test/process-stub.c named after TERMINAL_CHAIN, in `root`: macOS names a
 * process after its executable, so each copy shows as the program it stands for.
 */
async function buildChain(root: string) {
  const dir = join(root, "chain");
  mkdirSync(dir);
  const stub = join(dir, "process-stub");
  await run("xcrun", [
    "cc",
    "-mmacosx-version-min=13.0",
    "-O",
    "-o",
    stub,
    join(REPO, "tools/package/test/process-stub.c"),
  ]);
  for (const name of TERMINAL_CHAIN) await run("cp", [stub, join(dir, name)]);
  return TERMINAL_CHAIN.map((name) => join(dir, name));
}

/**
 * Runs the bundle's vimma-open on `url` under the stub chain, as a CLI in a terminal does with
 * `BROWSER=vimma-open`, and waits for it: it must hand the link off and exit 0 at once.
 */
async function openFromTerminal(
  chain: string[],
  vimma: string,
  url: string,
  profile: string,
  from?: string,
) {
  const [top, ...rest] = chain;
  if (!top) throw new Error("no stub chain");
  const started = Date.now();
  await run(top, [...rest, join(vimma, "Contents/Resources/vimma-open"), url], {
    env: vimmaOpenEnv(profile, process.env, from),
    timeout: 20_000,
  });
  console.log(`vimma-open: returned in ${Date.now() - started} ms`);
}

/** The parent pid of `pid`, from ps. */
async function parentOf(pid: number) {
  const { stdout } = await run("/bin/ps", ["-o", "ppid=", "-p", String(pid)]);
  return Number(stdout.trim());
}

/** Copies Vimma into ~/Applications and builds the helper there; both registered. */
async function install(app: string) {
  const dir = join(homedir(), "Applications");
  mkdirSync(dir, { recursive: true });
  const vimma = join(dir, "Vimma.app");
  const opener = join(dir, "VimmaLinkOpener.app");
  rmSync(vimma, { recursive: true, force: true });
  rmSync(opener, { recursive: true, force: true });
  await run("ditto", [app, vimma]);
  mkdirSync(join(opener, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(opener, "Contents/Info.plist"), openerInfoPlist());
  await run(
    "swiftc",
    openerBuildArgs(
      join(opener, "Contents/MacOS", OPENER_EXE),
      join(REPO, "tools/package/test/link-opener.swift"),
    ),
  );
  // Ad hoc, so the arm64 binary may run; swiftc signs it, but not as part of a bundle.
  await run("codesign", ["--force", "--sign", "-", opener]);
  const bare = join(dir, ".vimma-bare-opener", BARE_EXE);
  mkdirSync(dirname(bare), { recursive: true });
  await run("cp", [join(opener, "Contents/MacOS", OPENER_EXE), bare]);
  await run("codesign", ["--force", "--sign", "-", bare]);
  await run(LSREGISTER, ["-f", vimma]);
  await run(LSREGISTER, ["-f", opener]);
  return {
    vimma,
    opener,
    bare,
    remove: async () => {
      for (const a of [opener, vimma]) {
        await run(LSREGISTER, ["-u", a]).catch(() => {});
        rmSync(a, { recursive: true, force: true });
      }
      rmSync(dirname(bare), { recursive: true, force: true });
    },
  };
}

/** A profile with the control socket on and the smoke's config.toml. */
function profile(root: string, base: string) {
  const dir = createProfile(root);
  mkdirSync(join(dir, "vimma"), { recursive: true });
  writeFileSync(join(dir, "vimma", "config.toml"), smokeConfig(base));
  return dir;
}

/** Has the helper app open `url` with `vimma`, started through LaunchServices; its pid. */
async function openWithHelper(
  apps: { vimma: string; opener: string },
  root: string,
  url: string,
  vimmaArgs: string[] = [],
) {
  const out = join(mkdtempSync(join(root, "opener-")), "result");
  // -n: the previous helper may still run (it stays for the receiver's look-up); without it,
  // LaunchServices only activates that one and drops these arguments.
  await run("open", ["-n", "-a", apps.opener, "--args", apps.vimma, url, out, ...vimmaArgs]);
  const deadline = Date.now() + 60_000;
  while (!existsSync(out)) {
    if (Date.now() > deadline) throw new Error(`the link opener wrote no result for ${url}`);
    await sleep(250);
  }
  const line = readFileSync(out, "utf8").trim();
  console.log(`link opener: ${line}`);
  if (!line.startsWith("opened ")) throw new Error(`the link opener failed: ${line}`);
}

/**
 * Runs the bare helper as a plain process, not through LaunchServices, to open `url` with the
 * running `vimma`: AppKit still checks it in as a running application, with no bundle.
 */
async function openWithBareHelper(
  apps: { vimma: string; bare: string },
  root: string,
  url: string,
) {
  const out = join(mkdtempSync(join(root, "bare-")), "result");
  const child = spawn(apps.bare, [apps.vimma, url, out], { detached: true, stdio: "ignore" });
  child.unref();
  const deadline = Date.now() + 60_000;
  while (!existsSync(out)) {
    if (Date.now() > deadline) throw new Error(`the bare link opener wrote no result for ${url}`);
    await sleep(250);
  }
  const line = readFileSync(out, "utf8").trim();
  console.log(`bare link opener: ${line}`);
  if (!line.startsWith("opened ")) throw new Error(`the bare link opener failed: ${line}`);
}

/** Waits for `state` to show `workspace` with `url`'s tab; the last state on failure. */
async function expectShown(
  client: ControlClient,
  what: { workspace: string; url: string },
  label: string,
) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const r = await client.call("state", {});
    const state: State = r?.ok ? r.result : null;
    if (stateShows(state, what)) {
      console.log(`ok: ${label}: ${what.url} opened in ${what.workspace}`);
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `${label}: want ${what.url} in ${what.workspace}, last state: ${JSON.stringify(state)}`,
      );
    }
    await sleep(500);
  }
}

/** Waits for `state` to show `workspace`. */
async function expectWorkspace(client: ControlClient, workspace: string) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const r = await client.call("state", {});
    if (r?.ok && r.result?.workspace === workspace) return;
    if (Date.now() > deadline) throw new Error(`${workspace} was never shown`);
    await sleep(500);
  }
}

/**
 * Connects to the Vimma that owns `dir`'s control socket; `stalePid`: an earlier Vimma's, whose
 * discovery file may still be there.
 */
async function connect(dir: string, stalePid: number | null = null) {
  const discovery = await waitForDiscovery(dir, { timeoutMs: 120_000, intervalMs: 250, stalePid });
  const client = await ControlClient.connect({ ...discovery, role: "full" });
  return { client, pid: discovery.pid };
}

/** Quits the Vimma at `pid` and waits until it has exited. */
async function quit({ client, pid }: { client: ControlClient; pid: number }) {
  client.close();
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 30_000;
  while (alive()) {
    if (Date.now() > deadline) {
      process.kill(pid, "SIGKILL");
      break;
    }
    await sleep(250);
  }
}

async function main() {
  refuseOutsideCi(process.env);
  const { values } = parseArgs({ options: { app: { type: "string" } } });
  if (!values.app) throw new Error("usage: macos-app-routes.ts --app <Vimma.app>");
  // Resolved (TMPDIR is under /var, a link to /private/var): vimma-open names the profile by
  // XRE_PROFILE_PATH, which must be the very path the running Vimma was given.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vimma-app-routes-")));
  const pages = await startPageServer(join(REPO, "tests/e2e/fixtures"));
  const apps = await install(values.app);
  const article = `${pages.base}article.html`;
  const long = `${pages.base}long.html`;
  const form = `${pages.base}form.html`;
  const failures: string[] = [];
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
    } catch (e) {
      console.log(`FAIL: ${(e as Error).message}`);
      failures.push(label);
    }
  };
  try {
    await check("running", async () => {
      const dir = profile(root, pages.base);
      await run("open", ["-a", apps.vimma, "--args", "--profile", dir]);
      const vimma = await connect(dir);
      try {
        await openWithHelper(apps, root, article);
        await expectShown(vimma.client, { workspace: "work", url: article }, "running, bundle id");
        await openWithHelper(apps, root, long);
        await expectShown(vimma.client, { workspace: "dev", url: long }, "running, executable");
        await openWithBareHelper(apps, root, form);
        await expectShown(vimma.client, { workspace: "admin", url: form }, "running, no bundle");
      } finally {
        await quit(vimma);
      }
    });
    await check("cold start", async () => {
      const dir = profile(root, pages.base);
      await openWithHelper(apps, root, article, ["--profile", dir]);
      const vimma = await connect(dir);
      try {
        await expectShown(vimma.client, { workspace: "work", url: article }, "cold start");
      } finally {
        await quit(vimma);
      }
    });
    await check("cold start, routes read before", async () => {
      // A profile that has read its routes at an earlier start: the cache routes the first tab
      // at once. The fresh profile above has never read them: its link waits for the first read
      // (#1898), whichever of the read and the first tab comes first.
      const dir = profile(root, pages.base);
      await run("open", ["-a", apps.vimma, "--args", "--profile", dir]);
      const first = await connect(dir);
      // config.toml read: its first workspace is shown.
      await expectWorkspace(first.client, "home");
      await quit(first);
      await openWithHelper(apps, root, article, ["--profile", dir]);
      const vimma = await connect(dir, first.pid);
      try {
        await expectShown(vimma.client, { workspace: "work", url: article }, "cold start, read");
      } finally {
        await quit(vimma);
      }
    });
    await check("inherited VIMMA_FROM", async () => {
      const dir = profile(root, pages.base);
      await run("open", [
        "--env",
        `VIMMA_FROM=${OPENER_ID}`,
        "-a",
        apps.vimma,
        article,
        "--args",
        "--profile",
        dir,
      ]);
      const vimma = await connect(dir);
      try {
        await expectShown(vimma.client, { workspace: "admin", url: article }, "inherited");
      } finally {
        await quit(vimma);
      }
    });
    const chain = await buildChain(root);
    const lean = TERMINAL_PAGE(pages.base);
    await check("vimma-open, running", async () => {
      const dir = profile(root, pages.base);
      await run("open", ["-a", apps.vimma, "--args", "--profile", dir]);
      const vimma = await connect(dir);
      try {
        await openFromTerminal(chain, apps.vimma, lean, dir);
        await expectShown(vimma.client, { workspace: "dev", url: lean }, "vimma-open, running");
      } finally {
        await quit(vimma);
      }
    });
    await check("vimma-open, cold start", async () => {
      const dir = profile(root, pages.base);
      // Returns before Vimma has started: the started Vimma is launchd's child, not the chain's.
      // The caller's VIMMA_FROM names nothing a rule matches; vimma-open's names replace it.
      await openFromTerminal(chain, apps.vimma, lean, dir, INHERITED_FROM);
      const vimma = await connect(dir);
      try {
        const parent = await parentOf(vimma.pid);
        if (parent !== 1) throw new Error(`vimma-open, cold start: Vimma's parent is ${parent}`);
        console.log("ok: vimma-open, cold start: Vimma is launchd's child");
        await expectShown(vimma.client, { workspace: "dev", url: lean }, "vimma-open, cold start");
      } finally {
        await quit(vimma);
      }
    });
  } finally {
    await apps.remove();
    await pages.close();
    rmSync(root, { recursive: true, force: true });
  }
  if (failures.length) {
    console.log(`failed: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
