// The cases' profiles (docs/specs/startup-benchmark.md, behaviour 3, decision 10), with a fake
// launcher that writes into the profile what a real start writes there: a startup cache and a
// session. The real launches are in launch.test.ts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CASES, prepareCase } from "../cases.ts";
import type { LaunchResult } from "../launch.ts";

const build = { binary: "/engine/obj-artifact/dist/bin/vimma", env: {} };

interface Call {
  profile: string;
  script?: string;
  scriptArgs?: unknown[];
  /** What the profile held when the browser started. */
  held: string[];
}

let root: string;
let calls: Call[];
/** What the fake's script run answers, by the launch's number. */
let answer: (n: number, call: Call) => unknown;

function fakeLaunch({
  profile,
  script,
  scriptArgs,
}: {
  profile: string;
  script?: string;
  scriptArgs?: unknown[];
}): Promise<LaunchResult> {
  const call: Call = {
    profile,
    held: existsSync(profile) ? readdirSync(profile).sort() : [],
    ...(script ? { script } : {}),
    ...(scriptArgs ? { scriptArgs } : {}),
  };
  calls.push(call);
  mkdirSync(join(profile, "startupCache"), { recursive: true });
  writeFileSync(join(profile, "startupCache", "scriptCache.bin"), "cache");
  writeFileSync(join(profile, "sessionstore.jsonlz4"), `session of launch ${calls.length}`);
  return Promise.resolve({
    sample: null,
    error: null,
    pid: 1,
    ...(script ? { scriptResult: answer(calls.length, call) } : {}),
  });
}

const prepare = (name: (typeof CASES)[number]) =>
  prepareCase(name, { build, display: ":100", root, launch: fakeLaunch });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "startup-bench-cases-"));
  calls = [];
  answer = () => 1;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the startup benchmark's cases", () => {
  it("runs four cases: warm, fresh, restore-30 and cache-dropped", () => {
    expect([...CASES]).toEqual(["warm", "fresh", "restore-30", "cache-dropped"]);
  });

  it("warm_reuses_one_profile_that_started_once", async () => {
    const warm = await prepare("warm");
    expect(calls).toHaveLength(1);
    expect(warm.profile()).toBe(calls[0]?.profile);
    expect(warm.profile()).toBe(warm.profile());
    expect(warm.expectedTabs).toBe(1);
  });

  it("fresh_gives_every_launch_a_new_profile_and_removes_the_one_before", async () => {
    const fresh = await prepare("fresh");
    expect(calls).toHaveLength(0);
    const first = fresh.profile();
    expect(readdirSync(first)).toEqual([]);
    await fakeLaunch({ profile: first });
    const second = fresh.profile();
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(false);
    expect(readdirSync(second)).toEqual([]);
    // the first start's welcome: the start page and the setup page
    expect(fresh.expectedTabs).toBe(2);
  });

  it("cache_dropped_removes_the_startup_cache_before_each_launch_and_keeps_the_rest", async () => {
    const dropped = await prepare("cache-dropped");
    expect(calls).toHaveLength(1);
    const profile = dropped.profile();
    expect(profile).toBe(calls[0]?.profile);
    expect(existsSync(join(profile, "startupCache"))).toBe(false);
    expect(existsSync(join(profile, "sessionstore.jsonlz4"))).toBe(true);
    await fakeLaunch({ profile });
    expect(existsSync(join(profile, "startupCache"))).toBe(true);
    expect(dropped.profile()).toBe(profile);
    expect(existsSync(join(profile, "startupCache"))).toBe(false);
    expect(dropped.expectedTabs).toBe(1);
  });

  it("restore_30_seeds_thirty_local_pages_in_three_workspaces_once", async () => {
    answer = () => ({ tabs: 30, workspaces: 3 });
    const restore = await prepare("restore-30");
    expect(calls).toHaveLength(1);
    const urls = calls[0]?.scriptArgs?.[0] as string[];
    expect(urls).toHaveLength(30);
    expect(new Set(urls).size).toBe(30);
    for (const url of urls) {
      expect(url).toMatch(/^file:\/\//);
      expect(readFileSync(fileURLToPath(url), "utf8")).toMatch(/<title>/);
    }
    expect(calls[0]?.script).toMatch(/newWorkspace/);
    expect(restore.expectedTabs).toBe(30);
  });

  it("restore_30_gives_every_launch_the_seeded_session_back", async () => {
    answer = () => ({ tabs: 30, workspaces: 3 });
    const restore = await prepare("restore-30");
    const seeded = readFileSync(join(calls[0]?.profile as string, "sessionstore.jsonlz4"), "utf8");
    const profile = restore.profile();
    expect(readFileSync(join(profile, "sessionstore.jsonlz4"), "utf8")).toBe(seeded);
    // a measured launch saves its own session at quit, which the next launch must not restore
    await fakeLaunch({ profile });
    expect(restore.profile()).toBe(profile);
    expect(readFileSync(join(profile, "sessionstore.jsonlz4"), "utf8")).toBe(seeded);
  });

  it("a_seed_that_did_not_make_thirty_tabs_in_three_workspaces_fails_the_case", async () => {
    answer = () => ({ tabs: 30, workspaces: 1 });
    await expect(prepare("restore-30")).rejects.toThrow(/restore-30.*1 workspace/);
    answer = () => ({ tabs: 12, workspaces: 3 });
    await expect(prepare("restore-30")).rejects.toThrow(/restore-30.*12 tabs/);
  });
});
