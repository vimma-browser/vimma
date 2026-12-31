// stryker.config.mjs sets ignoreStatic: with per-test coverage, code that runs before the first
// test (a module's top level: tables, constants) is static, and its mutants are left out. A core
// test that first loads a source module with `await import()` inside a test runs that module's
// top level, and that of every module it imports, under the test's id instead: Stryker then counts
// each of those constants as covered by that test and runs them as ordinary mutants, which survive
// in dozens per file (#2819). This test fails on such a load, so the noise does not return to the
// weekly survivor issue. A dynamic import of a module the file already imports at its top level
// returns the cached module and runs nothing, so it is allowed.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const coreTests = join(root, "packages/vimma-core/test");
const coreSrc = join(root, "packages/vimma-core/src") + sep;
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

/** Source modules `file` loads with `await import()` or `return import()` that its top-level
 * value imports do not already load. `import("…")` in a type position (`typeof import(…)`,
 * `: import(…).T`) loads nothing and is not matched. */
function dynamicSourceLoads(file: string, source: string): string[] {
  const at = (spec: string) => resolve(dirname(file), spec);
  const staticValueImports = new Set(
    [...source.matchAll(/^import\s+(?!type\b)[^;]*?\bfrom\s+(["'])([^"'\n]+)\1/gm)].map(
      ([, , spec = ""]) => at(spec),
    ),
  );
  return [...source.matchAll(/\b(?:await|return)\s+import\(\s*(["'])([^"'\n]+)\1\s*\)/g)]
    .map(([, , spec = ""]) => at(spec))
    .filter((path) => path.startsWith(coreSrc) && !staticValueImports.has(path));
}

describe("core tests and Stryker's static mutants", () => {
  it("finds a source module loaded inside a test, and allows one the file imports already", () => {
    const file = join(coreTests, "x.test.ts");
    const inTest = 'test("a", async () => {\n  const m = await import("../src/a.ts");\n});\n';
    expect(dynamicSourceLoads(file, inTest)).toEqual([join(coreSrc, "a.ts")]);
    expect(dynamicSourceLoads(file, `import { b } from "../src/a.ts";\n${inTest}`)).toEqual([]);
    expect(dynamicSourceLoads(file, `import type { B } from "../src/a.ts";\n${inTest}`)).toEqual([
      join(coreSrc, "a.ts"),
    ]);
    const typeOnly =
      'let t: typeof import("../src/a.ts");\nconst c = {} as import("../src/a.ts").C;';
    expect(dynamicSourceLoads(file, typeOnly)).toEqual([]);
    expect(dynamicSourceLoads(file, 'await import("node:crypto");')).toEqual([]);
  });

  it("no core test first loads a source module inside a test", () => {
    const offenders = testFiles(coreTests).flatMap((file) =>
      dynamicSourceLoads(file, readFileSync(file, "utf8")).map(
        (path) => `${rel(file)} loads ${rel(path)}`,
      ),
    );
    expect(offenders).toEqual([]);
  });
});
