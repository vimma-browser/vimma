// The startup benchmark's cases (docs/specs/startup-benchmark.md, behaviour 3, decisions 10 and
// 13). Each side of a run prepares its own copy of a case, so the two never share a profile
// (decision 3).
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { launch as realLaunch } from "./launch.ts";
import type { Build } from "../e2e/launcher.ts";
import type { LaunchResult } from "./launch.ts";

/** The cases, in the order a round starts them (order.ts rotates it). */
export const CASES = ["warm", "fresh", "restore-30", "cache-dropped"] as const;
export type CaseName = (typeof CASES)[number];

export function isCase(name: string): name is CaseName {
  return (CASES as readonly string[]).includes(name);
}

export interface PreparedCase {
  name: CaseName;
  /** The profile for the next measured launch, made ready for it. */
  profile(): string;
  /** The tabs a launch of this case must restore; another count loses the pair (behaviour 5). */
  expectedTabs: number;
}

/** What prepareCase starts a browser with: launch.ts's, or a test's fake. */
export type Launcher = (o: {
  build: Build;
  display: string;
  profile: string;
  script?: string;
  scriptArgs?: unknown[];
}) => Promise<LaunchResult>;

/**
 * Chrome code for the launch that makes a warm profile: one tab with the new-tab page, the
 * others closed, so every measured launch restores the same single tab whatever the first run
 * opened beside it.
 */
const ONE_TAB = `
const done = arguments[arguments.length - 1];
const win = Services.wm.getMostRecentWindow("navigator:browser");
const gb = win.gBrowser;
const keep = gb.addTrustedTab(win.BROWSER_NEW_TAB_URL);
gb.selectedTab = keep;
for (const t of [...gb.tabs]) if (t !== keep) gb.removeTab(t, { animate: false });
win.setTimeout(() => done(gb.tabs.length), 500);
`;

/** The tabs of a first start: the start page and the setup page's welcome. */
export const FIRST_RUN_TABS = 2;

/** restore-30's session: this many workspaces of PAGES_PER_WORKSPACE local pages each. */
export const WORKSPACES = 3;
export const PAGES_PER_WORKSPACE = 10;

/**
 * Chrome code for the launch that makes restore-30's session (decision 10): two workspaces
 * besides main, ten tabs of the given file: pages in each, the first of main's selected, and
 * every other tab closed. A workspace is a container, so a tab opened in a workspace's container
 * belongs to it. Answers the tabs and the workspaces they are in; the quit that follows saves
 * the session.
 */
const SEED_SESSION = `
const [urls, done] = arguments;
(async () => {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const gb = win.gBrowser;
  const { WorkspaceStore } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
  );
  const { WindowWorkspaces } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
  );
  const main = WorkspaceStore.definitions.workspaces.find((w) => w.name === "main");
  const defs = [
    main,
    WorkspaceStore.newWorkspace("bench-2"),
    WorkspaceStore.newWorkspace("bench-3"),
  ];
  const before = [...gb.tabs];
  const per = urls.length / defs.length;
  const ours = urls.map((url, i) =>
    gb.addTrustedTab(url, { userContextId: defs[Math.floor(i / per)].userContextId }),
  );
  WindowWorkspaces.get(win).switchTo({ id: main.id });
  gb.selectedTab = ours[0];
  for (const t of before) gb.removeTab(t, { animate: false });
  await new Promise((r) => win.setTimeout(r, 1000));
  done({ tabs: gb.tabs.length, workspaces: new Set(gb.tabs.map((t) => t.userContextId)).size });
})().catch((e) => done({ error: String(e) }));
`;

/** Writes restore-30's pages, small local files, so no launch touches the network. */
function writePages(dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  return Array.from({ length: WORKSPACES * PAGES_PER_WORKSPACE }, (_, i) => {
    const file = join(dir, `page-${String(i + 1).padStart(2, "0")}.html`);
    writeFileSync(
      file,
      `<!doctype html>\n<meta charset="utf-8">\n<title>Page ${i + 1}</title>\n` +
        `<h1>Page ${i + 1}</h1>\n<p>A local page of the startup benchmark's restore-30 case.</p>\n`,
    );
    return pathToFileURL(file).href;
  });
}

/** A profile that has started once, with one tab; that start is not counted. */
async function warmProfile(
  name: CaseName,
  {
    build,
    display,
    root,
    launch,
  }: { build: Build; display: string; root: string; launch: Launcher },
): Promise<string> {
  const profile = mkdtempSync(join(root, `${name}-`));
  const first = await launch({ build, display, profile, script: ONE_TAB });
  if (first.error) throw new Error(`${name}: the profile's first start failed: ${first.error}`);
  if (first.scriptResult !== 1)
    throw new Error(`${name}: the first start left ${String(first.scriptResult)} tabs, not 1`);
  return profile;
}

export async function prepareCase(
  name: CaseName,
  {
    build,
    display,
    root,
    launch = realLaunch,
  }: { build: Build; display: string; root: string; launch?: Launcher },
): Promise<PreparedCase> {
  switch (name) {
    case "warm": {
      const profile = await warmProfile(name, { build, display, root, launch });
      return { name, profile: () => profile, expectedTabs: 1 };
    }
    case "cache-dropped": {
      // The first start after an update: Firefox drops the profile's startup cache when the
      // build changes, and compiles every script again (decision 13).
      const profile = await warmProfile(name, { build, display, root, launch });
      return {
        name,
        profile: () => {
          rmSync(join(profile, "startupCache"), { recursive: true, force: true });
          return profile;
        },
        expectedTabs: 1,
      };
    }
    case "fresh": {
      // A user's first start: a new profile every launch, the one before removed, as a run
      // leaves 40 of them otherwise.
      let last: string | null = null;
      return {
        name,
        profile: () => {
          if (last) rmSync(last, { recursive: true, force: true });
          last = mkdtempSync(join(root, "fresh-"));
          return last;
        },
        expectedTabs: FIRST_RUN_TABS,
      };
    }
    case "restore-30": {
      // Decision 10: the session is seeded once and copied back before every launch, because a
      // session saved by a measured launch would drift from run to run. The copy goes back to
      // the same folder, so the paths a profile records stay its own.
      const urls = writePages(join(root, "pages"));
      const profile = mkdtempSync(join(root, "restore-30-"));
      const seeded = await launch({
        build,
        display,
        profile,
        script: SEED_SESSION,
        scriptArgs: [urls],
      });
      if (seeded.error) throw new Error(`restore-30: the seeding start failed: ${seeded.error}`);
      const got = (seeded.scriptResult ?? {}) as {
        tabs?: number;
        workspaces?: number;
        error?: string;
      };
      if (got.error) throw new Error(`restore-30: the seeding failed: ${got.error}`);
      if (got.tabs !== urls.length || got.workspaces !== WORKSPACES) {
        throw new Error(
          `restore-30: the seed made ${String(got.tabs)} tabs in ${String(got.workspaces)} ` +
            `workspaces, not ${urls.length} in ${WORKSPACES}`,
        );
      }
      const seed = join(root, "restore-30-seed");
      cpSync(profile, seed, { recursive: true, verbatimSymlinks: true });
      return {
        name,
        profile: () => {
          rmSync(profile, { recursive: true, force: true });
          cpSync(seed, profile, { recursive: true, verbatimSymlinks: true });
          return profile;
        },
        expectedTabs: urls.length,
      };
    }
  }
}
