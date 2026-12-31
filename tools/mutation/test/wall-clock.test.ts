// Stryker runs the core's tests on code it instrumented, several times slower than the real code
// (packages/vimma-core/test/budget.ts). A core test that checks linear time against a fixed
// wall-clock bound passes on the real code and can fail Stryker's initial test run, which then
// stops the weekly mutation run. Such a bound goes through budget(), which lengthens it under
// Stryker, or the test carries the tag `timing`, which the suite Stryker runs leaves out
// (packages/vimma-core/vitest.config.mjs). This test fails on a bound that does neither.
// growth() compares the code with itself and needs neither.
//
// budget() answers Stryker's slowdown, not a loaded machine's: a bound through it still reads the
// clock, and fails when other work shares the CPUs. agent-console-requests' bound of 3 s read 3.0
// to 4.7 s while other suites and builds ran beside it, and passed alone and in CI; four more
// bounds failed the same way under a CPU quota. A test of how much work code does counts it
// instead (visits() in packages/vimma-core/test/visits.ts), or compares the code with itself
// (growth()). The bounds that read the clock are listed below by file, and their number may only
// fall: a new one fails this test.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const coreTests = join(root, "packages/vimma-core/test");
// packages/vimma-core/vitest.config.mjs, the suite Stryker runs, leaves the fuzz properties out.
const skippedDirs = new Set([join(coreTests, "fuzz")]);

const rel = (abs: string) => relative(root, abs).split(sep).join("/");

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return skippedDirs.has(path) ? [] : testFiles(path);
    return /\.(?:mjs|ts)$/.test(entry.name) ? [path] : [];
  });
}

const CLOCK = String.raw`(?:performance\.now\(\)|Date\.now\(\))`;
/** `expect(<clock> - start).toBeLessThan(<bound>`, with the bound's text as group 1. */
const BOUND = new RegExp(
  String.raw`expect\(\s*${CLOCK}\s*-\s*[\w.]+\s*\)\s*\.toBeLessThan(?:OrEqual)?\(\s*([^;]*)`,
  "g",
);
/** The start of a test, whose text up to the bound says whether it carries the tag. */
const TEST_START = /\b(?:test|it)(?:\.each)?\(/g;

/** Wall-clock bounds through budget() that predate the count, by file; none may be added. */
const CLOCK_BOUNDS: Record<string, number> = {
  "actions.test.ts": 1,
  "agent-act.test.ts": 4,
  "agent-console-filters.test.ts": 3,
  "agent-gate.test.ts": 2,
  "agent-keys.test.ts": 3,
  "agent-path-userinfo.test.ts": 2,
  "agent-setup.test.ts": 1,
  "api-propose.test.ts": 1,
  "api-reply.test.ts": 4,
  "api-save.test.ts": 2,
  "appimage-update.test.ts": 1,
  "bookmarklets.test.ts": 1,
  "bookmarks-edit.test.ts": 1,
  "bookmarks-export.test.ts": 1,
  "bookmarks-file.test.ts": 4,
  "command-chains.test.ts": 1,
  "default-browser.test.ts": 1,
  "openapi-index.test.ts": 3,
  "picker.test.ts": 1,
  "recorded-shape.test.ts": 2,
  "report.test.ts": 3,
  "strings.test.ts": 1,
  "swagger-lift.test.ts": 1,
  "tabline.test.ts": 1,
  "theme.test.ts": 1,
  "toml.test.ts": 2,
  "updates.test.ts": 1,
};

/** Each `.toBeLessThan(budget(…)` in `source`, also of a time kept in a variable first. */
function budgetBounds(source: string): number {
  return [...source.matchAll(/\.toBeLessThan(?:OrEqual)?\(\s*budget\(/g)].length;
}

/** The line of each wall-clock bound in `source` that neither budget() nor `timing` covers. */
function fixedBounds(source: string): number[] {
  return [...source.matchAll(BOUND)].flatMap((match) => {
    const at = match.index;
    if ((match[1] ?? "").startsWith("budget(")) return [];
    const starts = [...source.slice(0, at).matchAll(TEST_START)];
    const from = starts.at(-1)?.index ?? 0;
    if (/tags:\s*(?:\[[^\]]*)?["']timing["']/.test(source.slice(from, at))) return [];
    return [source.slice(0, at).split("\n").length];
  });
}

describe("core tests' wall-clock bounds under Stryker", () => {
  it("finds a fixed bound, and allows one through budget() or in a test tagged timing", () => {
    const fixed =
      'test("a", () => {\n  const start = performance.now();\n  run();\n' +
      "  expect(performance.now() - start).toBeLessThan(200);\n});\n";
    expect(fixedBounds(fixed)).toEqual([4]);
    expect(fixedBounds(fixed.replace("Than(200)", "Than(budget(200))"))).toEqual([]);
    expect(fixedBounds(fixed.replace("performance.now()", "Date.now()"))).toEqual([4]);
    const tagged =
      'test(\n  "a",\n  { tags: ["timing"] },\n  () => {\n    const t = Date.now();\n' +
      "    expect(Date.now() - t).toBeLessThan(5);\n  },\n);\n";
    expect(fixedBounds(tagged)).toEqual([]);
    expect(fixedBounds(tagged.replace('"timing"', '"slow"'))).toEqual([6]);
  });

  it("no core test checks linear time against a fixed wall-clock bound", () => {
    const offenders = testFiles(coreTests).flatMap((file) =>
      fixedBounds(readFileSync(file, "utf8")).map((line) => `${rel(file)}:${line}`),
    );
    expect(offenders).toEqual([]);
  });
});

describe("core tests' wall-clock bounds under load", () => {
  it("counts a bound through budget(), with either clock", () => {
    const bound = (clock: string) =>
      `const t = ${clock};\nexpect(${clock} - t).toBeLessThan(budget(3000));\n`;
    expect(budgetBounds(bound("Date.now()") + bound("performance.now()"))).toBe(2);
    const kept = "const ms = performance.now() - t;\nexpect(ms).toBeLessThan(budget(500));\n";
    expect(budgetBounds(kept)).toBe(1);
    expect(budgetBounds("expect(visits(() => run())).toBeLessThanOrEqual(8 * small);\n")).toBe(0);
  });

  it("no core test adds a wall-clock bound; one that goes is taken off the list", () => {
    const found = Object.fromEntries(
      testFiles(coreTests)
        .map((file) => [rel(file).replace("packages/vimma-core/test/", ""), file] as const)
        .map(([name, file]) => [name, budgetBounds(readFileSync(file, "utf8"))] as const)
        .filter(([, count]) => count > 0),
    );
    expect(found).toEqual(CLOCK_BOUNDS);
  });
});
