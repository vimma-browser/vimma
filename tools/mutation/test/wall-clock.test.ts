// Stryker runs the core's tests on code it instrumented, several times slower than the real code
// (packages/vimma-core/test/budget.ts). A core test that checks linear time against a fixed
// wall-clock bound passes on the real code and can fail Stryker's initial test run, which then
// stops the weekly mutation run. Such a bound goes through budget(), which lengthens it under
// Stryker, or the test carries the tag `timing`, which the suite Stryker runs leaves out
// (packages/vimma-core/vitest.config.mjs). This test fails on a bound that does neither.
// growth() compares the code with itself and needs neither.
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
