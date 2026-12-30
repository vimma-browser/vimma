import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { applyShard, manifestTests, shardTests } from "../mochitest-shards.ts";

// The macOS and Linux mochitest jobs run as four shards each (issues #1569 and #2005,
// docs/runbook/ci-macos-mochitests.md, docs/runbook/ci-pr-mochitests.md).
// The split is by file, balanced on the measured per-file times in tools/mochitest-times.json.
const MANIFEST = readFileSync(new URL("../../tests/browser/browser.toml", import.meta.url), "utf8");
const TIMES = JSON.parse(
  readFileSync(new URL("../mochitest-times.json", import.meta.url), "utf8"),
) as Record<string, number>;

/**
 * The names browser.toml gives the test files in a listing of tests/browser/: a test written as
 * `browser_x.ts` is listed as `browser_x.js`, the name the harness loads (ADR-029, decision 1).
 */
function manifestNames(listing: string[]): string[] {
  return listing
    .filter((f) => /^browser_.*\.(?:js|ts)$/.test(f) && !f.endsWith(".d.ts"))
    .map((f) => f.replace(/\.ts$/, ".js"));
}

const toml = `[DEFAULT]
support-files = ["head.js"]

["browser_vimma_a.js"]
support-files = ["file_vimma_a.html"]

["browser_vimma_b.js"]
skip-if = ["os == 'mac'"] # #1

["browser_vimma_c.js"]

["browser_vimma_d.js"]
`;

describe("manifestTests", () => {
  it("lists the manifest's test files in order, without DEFAULT or support files", () => {
    expect(manifestTests(toml)).toEqual([
      "browser_vimma_a.js",
      "browser_vimma_b.js",
      "browser_vimma_c.js",
      "browser_vimma_d.js",
    ]);
  });

  it("finds every browser_*.js section of the real manifest", () => {
    const sections = MANIFEST.match(/^\["browser_[^"]+\.js"\]$/gm) ?? [];
    expect(manifestTests(MANIFEST)).toHaveLength(sections.length);
    expect(sections.length).toBeGreaterThan(100);
  });

  // Since issue #2005 the required Linux mochitests run only what the shards pick, so a section
  // this parser missed (another spelling of its header, a file in a subfolder) would run nowhere.
  it("misses no section of the real manifest and no test file on disk", () => {
    const headers = [...MANIFEST.matchAll(/^[ \t]*\[(.*)$/gm)]
      .map((m) => m[1] ?? "")
      .filter((h) => h !== "DEFAULT]");
    const files = manifestTests(MANIFEST);
    expect(headers.map((h) => `[${h}`)).toEqual(files.map((f) => `["${f}"]`));
    const dir = new URL("../../tests/browser/", import.meta.url);
    const onDisk = manifestNames(readdirSync(dir));
    expect([...files].sort()).toEqual(onDisk.sort());
  });

  it("finds a test written as .ts under the .js name the manifest gives it", () => {
    expect(
      manifestNames([
        "browser_vimma_a.js",
        "browser_vimma_b.ts",
        "head.ts",
        "file_vimma_c.js",
        "browser.toml",
      ]),
    ).toEqual(["browser_vimma_a.js", "browser_vimma_b.js"]);
  });

  it("puts each test of the real manifest in exactly one shard", () => {
    const files = manifestTests(MANIFEST);
    for (const total of [2, 3, 4]) {
      const all = Array.from({ length: total }, (_, i) => shardTests(files, TIMES, i + 1, total));
      expect(all.flat().sort(), String(total)).toEqual([...files].sort());
    }
  });
});

describe("shardTests", () => {
  it("puts the longest files first on the least loaded shard", () => {
    const times = { "browser_vimma_a.js": 10, "browser_vimma_b.js": 6, "browser_vimma_c.js": 5 };
    const files = manifestTests(toml);
    // d has no time, so it counts as the median, 6. a goes to 1, b to 2, d to 2 (6 < 10), c to 1.
    expect(shardTests(files, times, 1, 2)).toEqual(["browser_vimma_a.js", "browser_vimma_c.js"]);
    expect(shardTests(files, times, 2, 2)).toEqual(["browser_vimma_b.js", "browser_vimma_d.js"]);
  });

  it.each([2, 3, 4])(
    "splits the real manifest into %i disjoint shards that cover every file",
    (m) => {
      const files = manifestTests(MANIFEST);
      const shards = Array.from({ length: m }, (_, i) => shardTests(files, TIMES, i + 1, m));
      expect(shards.flat().sort()).toEqual([...files].sort());
      expect(new Set(shards.flat()).size).toBe(files.length);
    },
  );

  it.each([2, 3, 4])("balances the measured times of %i shards within 2 per cent", (m) => {
    const files = manifestTests(MANIFEST);
    // A file the table does not name counts as the median file, as in the split itself.
    const known = Object.values(TIMES).sort((a, b) => a - b);
    const median = known[Math.floor(known.length / 2)] ?? 1;
    const load = (n: number) =>
      shardTests(files, TIMES, n, m).reduce((s, f) => s + (TIMES[f] ?? median), 0);
    const loads = Array.from({ length: m }, (_, i) => load(i + 1));
    expect((Math.max(...loads) - Math.min(...loads)) / Math.max(...loads)).toBeLessThan(0.02);
  });

  // A file the table does not name counts as the median file: a table that misses many files
  // splits on guesses (issue #2005: 59 of 266 files were missing when the shards hit their limit).
  it("has a measured time for nearly every file of the manifest", () => {
    const files = manifestTests(MANIFEST);
    const missing = files.filter((f) => !Object.hasOwn(TIMES, f));
    expect(missing.length / files.length).toBeLessThan(0.1);
  });

  it("puts a new file, with no measured time, in exactly one shard", () => {
    const files = [...manifestTests(MANIFEST), "browser_vimma_zz_new.js"];
    const hits = [1, 2, 3, 4].filter((n) =>
      shardTests(files, TIMES, n, 4).includes("browser_vimma_zz_new.js"),
    );
    expect(hits).toHaveLength(1);
  });

  it("is the same split whatever the order of the times table's keys", () => {
    const files = manifestTests(MANIFEST);
    const reversed = Object.fromEntries(Object.entries(TIMES).reverse());
    expect(shardTests(files, reversed, 1, 2)).toEqual(shardTests(files, TIMES, 1, 2));
  });

  it("keeps the manifest's order within a shard", () => {
    const files = manifestTests(MANIFEST);
    const one = shardTests(files, TIMES, 1, 2);
    expect(one).toEqual(files.filter((f) => one.includes(f)));
  });
});

describe("applyShard", () => {
  it("replaces --shard=N/M with the shard's test paths", () => {
    const times = { "browser_vimma_a.js": 10, "browser_vimma_b.js": 6, "browser_vimma_c.js": 5 };
    expect(applyShard(["--artifact", "--shard=2/2", "--verbose"], toml, times)).toEqual([
      "--artifact",
      "--verbose",
      "tests/browser/browser_vimma_b.js",
      "tests/browser/browser_vimma_d.js",
    ]);
  });

  it("leaves arguments without --shard alone", () => {
    expect(applyShard(["--artifact", "tests/browser/"], toml, {})).toEqual([
      "--artifact",
      "tests/browser/",
    ]);
  });

  it("refuses a shard out of range or malformed", () => {
    for (const bad of ["--shard=0/2", "--shard=3/2", "--shard=1", "--shard=a/b", "--shard=1/0"]) {
      expect(() => applyShard([bad], toml, {}), bad).toThrow(/--shard/);
    }
  });

  it("refuses a shard together with test paths", () => {
    expect(() => applyShard(["--shard=1/2", "tests/browser/"], toml, {})).toThrow(/--shard/);
  });
});
