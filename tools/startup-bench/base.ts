// The baseline side of the startup benchmark (docs/specs/startup-benchmark.md, decisions 3, 7
// and 15): the build the working tree's is measured against. Either a lane made for the baseline
// commit (a detached worktree with its own engine copy and artifact build, reused while it lasts)
// or a build that exists already (--base-build), such as another lane's.
import { basename, dirname, join, resolve } from "node:path";
import { ARTIFACT_OBJDIR, FULL_OBJDIR } from "../e2e/launcher.ts";
import type { Build } from "../e2e/launcher.ts";

type Exists = (path: string) => boolean;

/** The file a finished baseline lane holds; a lane without it is half made or being made. */
export const READY_FILE = ".startup-bench-ready";

/** The commit baseline.json pins (decision 7). */
export function readBaseline(text: string): string {
  const commit = (JSON.parse(text) as { commit?: unknown }).commit;
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`baseline.json's commit must be a full commit id, not ${String(commit)}`);
  }
  return commit;
}

/** The Firefox version a commit builds on, from its surfer.json, or null. */
export function firefoxVersionOf(surferJson: string): string | null {
  const v = (JSON.parse(surferJson) as { version?: { version?: unknown } }).version?.version;
  return typeof v === "string" ? v : null;
}

/**
 * The build at `path`: a checkout with an engine, an engine, an objdir, a dist/bin or the binary.
 * Only a file counts as the binary, as a checkout folder is often named vimma too.
 * An artifact build runs Firefox's downloaded binaries with Vimma's front end, which they find
 * only through XUL_APP_FILE (tools/artifact-build/artifact-build.ts), so its env names it.
 */
export function buildAt(path: string, isFile: Exists): Build {
  const p = resolve(path);
  const tried: string[] = [];
  const at = (bin: string): Build | null => {
    const binary = join(bin, "vimma");
    tried.push(binary);
    if (!isFile(binary)) return null;
    const artifact = bin.split("/").includes(ARTIFACT_OBJDIR);
    return {
      binary,
      env: artifact ? { XUL_APP_FILE: join(bin, "browser/application.ini") } : {},
    };
  };
  if (basename(p) === "vimma" && isFile(p)) return at(dirname(p)) as Build;
  const objdirs = [ARTIFACT_OBJDIR, FULL_OBJDIR];
  const candidates = [
    join(p, "dist/bin"),
    p,
    ...objdirs.map((o) => join(p, o, "dist/bin")),
    ...objdirs.map((o) => join(p, "engine", o, "dist/bin")),
  ];
  for (const bin of candidates) {
    const found = at(bin);
    if (found) return found;
  }
  throw new Error(`no Vimma build in ${p}; tried:\n  ${tried.join("\n  ")}`);
}

/** The checkout a build sits in (the folder above its engine/), or null outside one. */
export function checkoutOf(binary: string, exists: Exists): string | null {
  for (let d = dirname(resolve(binary)); d !== dirname(d); d = dirname(d)) {
    if (exists(join(d, "engine")) && exists(join(d, "package.json"))) return d;
  }
  return null;
}

/**
 * Where the lane for a baseline commit lives: beside the agents' worktrees in the main checkout,
 * named by the commit, so every lane of the machine measures against the same one build.
 */
export function baseLaneDir(mainCheckout: string, commit: string): string {
  return join(mainCheckout, ".claude/worktrees", `startup-bench-base-${commit.slice(0, 12)}`);
}

export interface LaneDeps {
  exists: Exists;
  isFile: Exists;
  /** The commit a worktree's HEAD names, or null. */
  headOf: (dir: string) => string | null;
  /** Runs a command to its end; throws when it fails. */
  run: (cmd: string, args: string[], cwd: string) => void;
  markReady: (dir: string) => void;
  log: (line: string) => void;
}

/**
 * The baseline commit's build, in its own lane: made once (a detached worktree, its packages,
 * then the commit's own lane setup, which copies the main checkout's engine and builds the
 * commit's chrome into it), then reused. A lane that exists but is not ready, or that sits at
 * another commit, is refused and left as it is: another run may be making it, and removing a
 * worktree is the person's call.
 */
export function ensureBaseLane(mainCheckout: string, commit: string, d: LaneDeps): Build {
  const dir = baseLaneDir(mainCheckout, commit);
  const short = commit.slice(0, 12);
  if (d.exists(dir)) {
    const head = d.headOf(dir);
    if (head !== commit) {
      throw new Error(
        `the baseline lane ${dir} is at ${head ? head.slice(0, 12) : "no commit"}, not ${short}; ` +
          "remove it (npm run lane:teardown in it, then git worktree remove)",
      );
    }
    if (!d.exists(join(dir, READY_FILE))) {
      throw new Error(
        `the baseline lane ${dir} is not ready: another run may be building it, or a build ` +
          "failed; when none runs, remove it (npm run lane:teardown in it, then git worktree " +
          "remove) and run again",
      );
    }
    d.log(`startup-bench: reusing the baseline lane ${dir}`);
    // The commit's own sync scripts, so its copies match its sources even after an edit in the
    // lane; a commit from before a script skips it (--if-present). A new lane's setup ran them.
    d.run("npm", ["run", "--if-present", "sync-core"], dir);
    d.run("npm", ["run", "--if-present", "sync-browser"], dir);
    return buildAt(dir, d.isFile);
  }
  d.log(`startup-bench: building the baseline ${short} in ${dir} (a few minutes, once)`);
  d.run("git", ["worktree", "add", "--detach", dir, commit], mainCheckout);
  d.run("npm", ["ci"], dir);
  // The baseline's own lane setup, as its import matches its tree; its branding mochitest is
  // skipped, as the measured launches show whether the build starts.
  d.run("npm", ["run", "lane:setup", "--", "--no-verify"], dir);
  // A setup that exited 0 without a build must not leave a lane later runs take as ready.
  const build = buildAt(dir, d.isFile);
  d.markReady(dir);
  return build;
}
