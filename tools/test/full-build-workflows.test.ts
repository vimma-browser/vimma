import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";

// Spec build-supply-chain, decisions 3 to 10 and rules B1 (builds) and B2: the nightly, the
// release and the macOS cross build (spec macos-build, decision 6) build on GitHub-hosted runners from Firefox source that firefox-source.sh verified and
// extracted in the same job, and restore nothing from the Actions cache. Text checks, like
// release-workflow.test.ts: no YAML dependency.
const DIR = new URL("../../.github/workflows/", import.meta.url);
const workflow = (name: string) => readFileSync(new URL(name, DIR), "utf8");
const ALL = readdirSync(DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((name) => ({ name, text: workflow(name) }));

/**
 * The YAML block of job `id` (up to the next job at the same indent).
 */
function job(text: string, id: string) {
  const body = text.slice(text.indexOf("\njobs:\n") + 7);
  const parts = body.split(/^ {2}([a-z][a-z0-9-]*):\n/m).slice(1);
  for (let i = 0; i < parts.length; i += 2) if (parts[i] === id) return parts[i + 1] ?? "";
  throw new Error(`no job ${id}`);
}

const BUILDS = [
  { name: "nightly.yml", block: job(workflow("nightly.yml"), "build") },
  { name: "release.yml", block: job(workflow("release.yml"), "build") },
  { name: "macos.yml", block: job(workflow("macos.yml"), "build") },
  { name: "release.yml macos-build", block: job(workflow("release.yml"), "macos-build") },
];

/**
 * Index of `needle` in `block`, failing the test when it is missing.
 */
function at(block: string, needle: string) {
  const i = block.indexOf(needle);
  expect(i, needle).toBeGreaterThan(-1);
  return i;
}

describe("full builds (nightly.yml, release.yml, macos.yml)", () => {
  it.each(BUILDS)("$name gets Firefox source only through firefox-source.sh", ({ block }) => {
    const source = at(block, "run: tools/upstream/firefox-source.sh");
    expect(at(block, "npm run import")).toBeGreaterThan(source);
    expect(block).not.toMatch(/surfer download/);
  });

  // Firefox's --enable-bootstrap fetches the SDK in one try and stops the build on Apple's
  // CDN's first 403 or cut-off transfer (#2511). fetch-macos-sdk.sh fetches the same package,
  // pinned by the SHA-512 in the verified source, so the build must find it before configure.
  it.each([...BUILDS.slice(2).map(({ name, block }) => [name, block])])(
    "%s fetches the macOS SDK itself before building",
    (_name, block) => {
      const sdk = at(block, 'tools/package/fetch-macos-sdk.sh engine "$RUNNER_TEMP/macos-sdk"');
      expect(sdk).toBeGreaterThan(at(block, "run: tools/upstream/firefox-source.sh"));
      const env = at(block, 'echo "MACOS_SDK_DIR=$RUNNER_TEMP/macos-sdk" >> "$GITHUB_ENV"');
      expect(env).toBeGreaterThan(sdk);
      expect(at(block, "npx --no -- surfer build")).toBeGreaterThan(env);
    },
  );

  // B28: the SDK is never stored outside the job, since redistributing it is not known to be
  // permitted.
  it("no workflow uploads or caches the macOS SDK", () => {
    for (const { name, text } of ALL) {
      for (const m of text.matchAll(
        /uses: actions\/(?:upload-artifact|cache)[^\n]*\n((?: {8,}.*\n)*)/g,
      )) {
        expect(m[1], name).not.toMatch(/macos-sdk|RUNNER_TEMP\s*$|runner\.temp\s*}}\s*$/m);
      }
    }
  });

  it.each([...BUILDS.slice(2).map(({ name, block }) => [name, block])])(
    "%s gives the macOS SDK step its own timeout",
    (_name, block) => {
      const start = at(block, "- name: macOS SDK (Firefox's pinned package, from Apple)");
      const step = block.slice(start, block.indexOf("\n      - ", start + 1));
      expect(step).toMatch(/^ {8}timeout-minutes: 30$/m);
    },
  );

  it("only the macOS builds fetch the macOS SDK", () => {
    for (const { name, text } of ALL) {
      if (name === "macos.yml" || name === "release.yml") continue;
      expect(text, name).not.toContain("fetch-macos-sdk.sh");
    }
    for (const { name, block } of BUILDS.slice(0, 2)) {
      expect(block, name).not.toContain("fetch-macos-sdk.sh");
    }
  });

  it("no workflow runs surfer download itself", () => {
    for (const { name, text } of ALL) expect(text, name).not.toMatch(/surfer download/);
    // The PR and site-compat jobs use the same script, so every path verifies the same way.
    for (const name of ["e2e.yml", "sites.yml"]) {
      expect(workflow(name), name).toContain("tools/upstream/firefox-source.sh");
    }
  });

  it("no workflow reads or writes engine/.vimma-firefox-version", () => {
    for (const { name, text } of ALL) expect(text, name).not.toContain(".vimma-firefox-version");
  });

  it("the build jobs check out clean and restore nothing from the Actions cache", () => {
    for (const { name, block } of BUILDS) {
      expect(block, name).toContain("uses: actions/checkout@");
      expect(block, name).not.toMatch(/clean: false/);
      expect(block, name).not.toMatch(/actions\/cache/);
      expect(block, name).not.toContain("SCCACHE_GHA_ENABLED");
      // setup-node pins the version, but without its `cache` input (no npm cache restored).
      const node = block.slice(at(block, "uses: actions/setup-node@"));
      const inputs = node.slice(0, node.search(/\n {6}- /));
      expect(inputs, name).toContain("node-version-file: .nvmrc");
      expect(inputs, name).not.toMatch(/\bcache:/);
    }
  });

  it("a release builds in a fresh objdir with an empty compiler cache", () => {
    const block = BUILDS[1]?.block ?? "";
    const fresh = at(block, "- name: Fresh objdir and compiler cache for this release");
    expect(block).toMatch(/rm -rf "\$objdir" "\$cache"/);
    expect(block).toContain('echo "MOZ_OBJDIR=$objdir"; echo "SCCACHE_DIR=$cache"');
    expect(at(block, "npx --no -- surfer build")).toBeGreaterThan(fresh);
  });

  it.each(BUILDS)("$name checks for 50 GB free before downloading Firefox source", ({ block }) => {
    const guard = at(block, "- name: Disk guard");
    const step = block.slice(guard, block.indexOf("\n      - ", guard + 1));
    expect(step).toMatch(/df --output=avail -BG/);
    expect(step).toMatch(/-lt 50 \]/);
    expect(at(block, "run: tools/upstream/firefox-source.sh")).toBeGreaterThan(guard);
  });

  // mach's taskgraph hashes the files a repository tracks to find Mozilla's toolchains for
  // --enable-bootstrap; in an empty repository it finds none. Without .git, engine/ is a source
  // tarball to mach, and every file counts.
  it.each(BUILDS)(
    "$name drops engine/'s empty repository between import and build",
    ({ block }) => {
      const imp = at(block, "npm run import");
      const drop = at(block, "rm -rf engine/.git");
      expect(drop).toBeGreaterThan(imp);
      expect(at(block, "npx --no -- surfer build")).toBeGreaterThan(drop);
    },
  );

  // Measured on ubuntu-24.04 (docs/runbook/ci-full-builds.md, "Full builds"): the Rust stage peaks
  // at 15.3 GB of the runner's 16 GB of memory plus 10.4 GB of swap; without the swap file the
  // first measured build was killed after 38 minutes.
  it.each(BUILDS)("$name adds a 16 GB swap file before building", ({ block }) => {
    const swap = at(block, "- name: Swap file");
    const step = block.slice(swap, block.indexOf("\n      - ", swap + 1));
    expect(step).toMatch(/fallocate -l 16G/);
    expect(step).toMatch(/swapon/);
    expect(at(block, "npx --no -- surfer build")).toBeGreaterThan(swap);
  });

  // A token that can write issues never reaches npm, Surfer, mach or the mochitests: the nightly's
  // build job holds none, and only the failure-issue step, in a job of its own that runs nothing
  // from the repository, gets GH_TOKEN; so do the publish job, which runs no repository code, and
  // the change check's one step, whose job holds contents: read and no secret (spec m6a-updater,
  // decision 44).
  it("only the nightly's failure-issue step, its publish job and its change check get GH_TOKEN", () => {
    const text = workflow("nightly.yml");
    const holders = [];
    for (const id of ["changes", "build", "mar", "sign", "publish", "report"]) {
      const block = job(text, id);
      const steps = block.split(/\n(?= {6}- )/).slice(1);
      for (const step of steps.filter((s) => /^ +GH_TOKEN:/m.test(s))) {
        holders.push(`${id}: ${/- (?:name|uses): (.*)/.exec(step)?.[1]}`);
      }
      const head = block.slice(0, block.indexOf("\n    steps:\n"));
      if (/^ +GH_TOKEN:/m.test(head)) holders.push(`${id}: every step`);
    }
    // publish runs no repository code: gh, sha256sum and the checked files (B8).
    expect(holders).toEqual([
      "changes: Decide whether to build",
      "publish: every step",
      "report: Open or update the failure issue",
    ]);
    for (const id of ["build", "mar", "sign"])
      expect(job(text, id), id).not.toContain("github.token");
  });

  // Issues #1033 and #1572: hosted runners were lost in the Build step, whose memory peak is the
  // Rust stage (it swapped about 10 GB with debug symbols). Every full build, the macOS cross
  // builds too, runs at most 3 jobs (mach picks 4 for 16 GB; configs/macos/mozconfig asks for 4),
  // watches memory each minute, and keeps the runner agent away from the OOM killer
  // (docs/runbook/ci-full-builds.md, "Full builds").
  it.each([...BUILDS.map(({ name, block }) => [name, block])])(
    "%s builds with 3 jobs under a memory watch it stops on exit",
    (_name, block) => {
      const start = at(block, "- name: Build\n");
      const step = block.slice(start, block.indexOf("\n      - ", start + 1));
      expect(step).toMatch(/npx --no -- surfer build --jobs 3\b/);
      expect(step).toMatch(/tools\/ci\/memory-watch\.sh[^\n]*&\n/);
      expect(step).toMatch(/watch=\$!\n/);
      // The watch gives the runner agent its oom_score_adj back as it stops: wait for that, or
      // the next step could start shielded from the OOM killer.
      expect(step).toMatch(
        /trap 'kill "\$watch" 2>\/dev\/null \|\| true; wait "\$watch" \|\| true' EXIT\n/,
      );
      expect(step.indexOf("trap ")).toBeLessThan(step.indexOf("surfer build"));
    },
  );

  // Issue #1572: rustc held 10.6 to 13.8 GB for gkrust alone with full debug info, and the build
  // swapped 9 to 14 GB; without it the Linux build peaked at 7.1 GB and never swapped. The
  // packages are stripped, and with no crash reporter nothing reads the symbols.
  it.each(["linux", "macos"])("configs/%s/mozconfig builds without debug symbols", (platform) => {
    const mozconfig = readFileSync(
      new URL(`../../configs/${platform}/mozconfig`, import.meta.url),
      "utf8",
    );
    expect(mozconfig).toMatch(/^ac_add_options --disable-debug-symbols$/m);
    expect(mozconfig).not.toMatch(/^ac_add_options --enable-debug-symbols/m);
  });

  it("the Linux builds' timeouts leave room for a 3-job build", () => {
    const minutes = (block: string) => Number(/^ {4}timeout-minutes: (\d+)$/m.exec(block)?.[1]);
    expect(minutes(BUILDS[0]?.block ?? "")).toBe(240);
    expect(minutes(BUILDS[1]?.block ?? "")).toBe(230);
  });

  it.each(BUILDS)("$name stops itself before GitHub's 6-hour job limit", ({ block }) => {
    const minutes = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(block)?.[1]);
    expect(minutes).toBeGreaterThan(0);
    expect(minutes).toBeLessThanOrEqual(345);
  });
});
