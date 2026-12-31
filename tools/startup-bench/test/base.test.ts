import { describe, expect, it, vi } from "vitest";
import {
  baseLaneDir,
  buildAt,
  checkoutOf,
  ensureBaseLane,
  firefoxVersionOf,
  readBaseline,
} from "../base.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";

/** A file system of the given paths (and every folder above them). */
function fs(...paths: string[]) {
  const all = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/");
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join("/") || "/");
  }
  return (p: string) => all.has(p.replace(/\/+$/, "") || "/");
}

/** The given paths as files; the folders above them are not files. */
function files(...paths: string[]) {
  const all = new Set(paths);
  return (p: string) => all.has(p);
}

describe("the baseline's build", () => {
  const lane = "/w/lane";
  const bin = `${lane}/engine/obj-artifact/dist/bin`;
  const exists = fs(`${bin}/vimma`, `${bin}/browser/application.ini`, `${lane}/package.json`);
  const isFile = files(`${bin}/vimma`, `${bin}/browser/application.ini`, `${lane}/package.json`);

  it("finds the artifact build from a lane, its engine, its objdir, its dist/bin or the binary", () => {
    const want = {
      binary: `${bin}/vimma`,
      env: { XUL_APP_FILE: `${bin}/browser/application.ini` },
    };
    for (const dir of [
      lane,
      `${lane}/engine`,
      `${lane}/engine/obj-artifact`,
      bin,
      `${bin}/vimma`,
    ]) {
      expect(buildAt(dir, isFile)).toEqual(want);
    }
  });

  it("finds a full build without XUL_APP_FILE, which only the artifact build needs", () => {
    const full = "/w/main/engine/obj-x86_64-pc-linux-gnu/dist/bin";
    const has = files(`${full}/vimma`, `${full}/browser/application.ini`);
    expect(buildAt("/w/main", has)).toEqual({ binary: `${full}/vimma`, env: {} });
    expect(buildAt(`${full}/vimma`, has)).toEqual({ binary: `${full}/vimma`, env: {} });
  });

  it("refuses a folder with no build in it, naming what it tried", () => {
    expect(() => buildAt("/w/empty", files())).toThrow(
      /no Vimma build in \/w\/empty.*obj-artifact/s,
    );
  });

  it("takes only a file for the binary, so a folder named vimma is never one", () => {
    const vbin = "/w/vimma/engine/obj-artifact/dist/bin";
    const has = files(`${vbin}/vimma`, `${vbin}/browser/application.ini`);
    expect(buildAt("/w/vimma", has).binary).toBe(`${vbin}/vimma`);
    expect(() => buildAt("/w", has)).toThrow(/no Vimma build in \/w;/);
  });

  it("names the checkout a build sits in, for the table's base commit", () => {
    expect(checkoutOf(`${bin}/vimma`, exists)).toBe(lane);
    expect(checkoutOf("/opt/vimma/vimma", fs("/opt/vimma/vimma"))).toBeNull();
  });
});

describe("the baseline commit", () => {
  it("is the commit baseline.json pins", () => {
    expect(readBaseline(JSON.stringify({ $comment: "x", commit: SHA }))).toBe(SHA);
    expect(() => readBaseline(JSON.stringify({ commit: "main" }))).toThrow(/full commit id/);
  });

  it("reads the Firefox version a commit builds on from its surfer.json", () => {
    expect(firefoxVersionOf('{"version":{"product":"firefox","version":"162.0.2"}}')).toBe(
      "162.0.2",
    );
    expect(firefoxVersionOf("{}")).toBeNull();
  });
});

describe("the baseline lane", () => {
  const main = "/w/main";
  const dir = baseLaneDir(main, SHA);

  function deps(
    over: {
      exists?: (p: string) => boolean;
      isFile?: (p: string) => boolean;
      head?: string | null;
    } = {},
  ) {
    const steps: string[] = [];
    return {
      steps,
      exists: over.exists ?? fs(main),
      isFile: over.isFile ?? files(),
      headOf: vi.fn(() => over.head ?? null),
      run: vi.fn((cmd: string, args: string[], cwd: string) => {
        steps.push(`${cwd}: ${cmd} ${args.join(" ")}`);
      }),
      markReady: vi.fn((p: string) => steps.push(`ready ${p}`)),
      log: () => {},
    };
  }

  it("lives under the main checkout's worktrees, named by the commit, so lanes share it", () => {
    expect(dir).toBe(`/w/main/.claude/worktrees/startup-bench-base-${SHA.slice(0, 12)}`);
  });

  it("is made once: a worktree at the commit, its packages, then a lane with its build", () => {
    const bin = `${dir}/engine/obj-artifact/dist/bin`;
    const d = deps({ isFile: files(`${bin}/vimma`) });
    const build = ensureBaseLane(main, SHA, d);
    expect(d.steps).toEqual([
      `${main}: git worktree add --detach ${dir} ${SHA}`,
      `${dir}: npm ci`,
      `${dir}: npm run lane:setup -- --no-verify`,
      `ready ${dir}`,
    ]);
    expect(build.binary).toBe(`${dir}/engine/obj-artifact/dist/bin/vimma`);
  });

  it("is reused when its build is ready at that commit, after its own syncs", () => {
    const bin = `${dir}/engine/obj-artifact/dist/bin`;
    const d = deps({
      exists: fs(
        main,
        `${dir}/.startup-bench-ready`,
        `${bin}/vimma`,
        `${bin}/browser/application.ini`,
      ),
      isFile: files(`${bin}/vimma`),
      head: SHA,
    });
    expect(ensureBaseLane(main, SHA, d).binary).toBe(`${bin}/vimma`);
    // Its own sync scripts, which a commit before them lacks (--if-present): its copies then
    // match its sources even after an edit in the lane.
    expect(d.steps).toEqual([
      `${dir}: npm run --if-present sync-core`,
      `${dir}: npm run --if-present sync-browser`,
    ]);
  });

  it("is not marked ready when its setup left no build", () => {
    const d = deps();
    expect(() => ensureBaseLane(main, SHA, d)).toThrow(/no Vimma build/);
    expect(d.markReady).not.toHaveBeenCalled();
  });

  it("is refused, never removed, when it is half made or at another commit", () => {
    const half = deps({ exists: fs(main, `${dir}/package.json`), head: SHA });
    expect(() => ensureBaseLane(main, SHA, half)).toThrow(/not ready.*lane:teardown/s);
    const moved = deps({ exists: fs(main, `${dir}/.startup-bench-ready`), head: "f".repeat(40) });
    expect(() => ensureBaseLane(main, SHA, moved)).toThrow(/at ffffffffffff, not 0123456789ab/);
    expect(half.run).not.toHaveBeenCalled();
    expect(moved.run).not.toHaveBeenCalled();
  });
});
