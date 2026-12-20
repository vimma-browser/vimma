import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./temp-dir.ts";

// `npm run typecheck` (ci.yml's "Typecheck" step) checks five programs under the same strict
// options: the browser code without Node's types (issue #945), tools/ with them, tests included
// (issue #947), the core's tests with them (issue #959), the browser tests under tests/ with the
// mochitest harness's declarations (issue #959), and the tests' .sjs handlers (issue #1070).
const json = (path: string) =>
  JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));

describe("npm run typecheck", () => {
  const root = json("tsconfig.json");
  const tools = json("tools/tsconfig.json");
  const coreTests = json("packages/vimma-core/test/tsconfig.json");
  const browserTests = json("tests/tsconfig.json");

  it("checks the browser code, tools/, the core's tests and the browser tests", () => {
    const script = json("package.json").scripts.typecheck;
    expect(script).toMatch(/\btsc -p tsconfig\.json\b/);
    expect(script).toMatch(/\btsc -p tools\/tsconfig\.json\b/);
    expect(script).toMatch(/\btsc -p packages\/vimma-core\/test\/tsconfig\.json\b/);
    // Every file under tests/ is free of type errors, so the program is plain tsc: the ratchet
    // list that held back the files not fixed yet is gone (issue #959, emptied by #1069).
    expect(script).toMatch(/\btsc -p tests\/tsconfig\.json\b/);
    expect(script).toMatch(/\btsc -p tests\/tsconfig\.head\.json\b/);
    expect(script).not.toMatch(/mochitest-typecheck/);
    // tsc reads no .sjs file, so the handlers are checked as copies (issue #1070).
    expect(script).toMatch(/\bnode tools\/sjs-typecheck\.ts\b/);
  });

  // #1246: a core module may be TypeScript, which sync-core erases for Firefox. The core gets
  // tools/'s rules for what can be erased, without Node's types (ADR-005); the root program reads
  // the .ts sources too, since the browser code's imports reach them through sync-core's .d.mts.
  it("checks vimma-core's sources as sync-core erases them", () => {
    const core = json("packages/vimma-core/tsconfig.json");
    expect(json("package.json").scripts.typecheck).toMatch(
      /\btsc -p packages\/vimma-core\/tsconfig\.json\b/,
    );
    expect(core.extends).toBe("../../tsconfig.json");
    expect(core.compilerOptions).toEqual({
      types: [],
      erasableSyntaxOnly: true,
      verbatimModuleSyntax: true,
      allowImportingTsExtensions: true,
    });
    expect(core.include).toEqual(["src/**/*.mjs", "src/**/*.ts"]);
    // The vendored parser is upstream's text, typed by its own .d.mts.
    expect(core.exclude).toEqual(["src/vendor/"]);
    expect(root.include).toContain("packages/*/src/**/*.ts");
    expect(root.compilerOptions.allowImportingTsExtensions).toBe(true);
  });

  // #2400: checks that cost a few fixes each and catch real slips (a case that falls through, a
  // method that overrides without saying so, a path that returns nothing, a name or statement
  // left behind). Every program extends the root, so each one has them.
  it("turns on the strictness checks beyond strict", () => {
    expect(root.compilerOptions).toMatchObject({
      strict: true,
      noUncheckedIndexedAccess: true,
      noFallthroughCasesInSwitch: true,
      noImplicitOverride: true,
      noImplicitReturns: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      allowUnreachableCode: false,
    });
  });

  it("keeps Node's types out of the browser code's check", () => {
    expect(root.compilerOptions.types).toEqual([]);
    for (const glob of root.include) expect(glob).not.toMatch(/^tools\//);
  });

  it("checks tools/ with the root's strict options plus Node's types", () => {
    expect(tools.extends).toBe("../tsconfig.json");
    expect(tools.compilerOptions.types).toEqual(["node"]);
    expect(tools.include).toContain("**/*.mjs");
    // Rust is not in it; the tests are, .mjs and .ts alike (issue #947), except the key guard's
    // own test: editing it needs the key-rotation-approved label
    // (docs/security/14-build-and-release-supply-chain.md B1).
    // The whole list is pinned, so no other glob (a folder, "**/*.test.mjs") can drop tests.
    expect(tools.exclude).toEqual([
      "vimma-ctl/",
      "**/node_modules/**",
      "ci/test/key-guard.test.mjs",
    ]);
  });

  // ADR-025: Node runs tools/**/*.ts as they are, by erasing the types; nothing compiles them.
  it("checks tools/**/*.ts, tests included, as Node runs them", () => {
    expect(tools.include).toContain("**/*.ts");
    for (const glob of tools.exclude) expect(glob).not.toMatch(/(?:^|\/)test\/\*\*$|\.ts$/);
    expect(tools.compilerOptions).toEqual({
      types: ["node"],
      // Only syntax Node can erase: no enums, namespaces, parameter properties or `import =`.
      erasableSyntaxOnly: true,
      // Type-only imports say so, since Node removes them without looking at what they import.
      verbatimModuleSyntax: true,
      // Imports name the file Node loads: `./x.ts`.
      allowImportingTsExtensions: true,
    });
    expect(root.compilerOptions.noEmit).toBe(true);
  });

  // The core's tests read files and spawn nothing in the browser, so they get Node's types; the
  // core itself stays in the root program, without them (ADR-005).
  it("checks the core's tests and bench with the root's strict options plus Node's types", () => {
    expect(coreTests.extends).toBe("../../../tsconfig.json");
    expect(coreTests.compilerOptions.types).toEqual(["node"]);
    expect(coreTests.include).toEqual(expect.arrayContaining(["**/*.mjs", "../bench/**/*.mjs"]));
    expect(root.include.some((g: string) => g.includes("/test/"))).toBe(false);
  });

  // The core's tests move to TypeScript (ADR-025 decision 6, since changed; #1114): Vitest runs
  // them by erasing the types, so they get tools/'s rules for what Node can erase.
  it("checks the core's .ts tests as Node runs them", () => {
    expect(coreTests.include).toContain("**/*.ts");
    expect(coreTests.compilerOptions).toEqual({
      types: ["node"],
      erasableSyntaxOnly: true,
      verbatimModuleSyntax: true,
      allowImportingTsExtensions: true,
    });
  });

  // Every core test file is checked: a new one is in the program as soon as it exists, and none
  // may be left out (issue #959).
  it("leaves no core test file out", () => {
    expect(coreTests.exclude ?? []).toEqual([]);
  });

  // The browser tests run in Firefox, not Node: no Node types, the harness's globals from
  // types/mochitest/ instead, and every file under tests/ that is JavaScript, and every test and
  // head file under tests/browser/ written as .ts (ADR-029, decision 7), so a new test is
  // checked from its first commit; tools/sjs-typecheck.ts checks the .sjs handlers.
  it("checks every JavaScript file under tests/ with the mochitest harness's declarations", () => {
    expect(browserTests.extends).toBe("../tsconfig.json");
    expect(browserTests.include).toEqual([
      "browser/**/*.js",
      "browser/**/*.ts",
      "e2e/**/*.js",
      "../types/*.d.ts",
      "../types/mochitest/*.d.ts",
    ]);
    // Nothing else stays out, the product's typing of Firefox's modules included: the tests' own
    // imports of Firefox modules are in types/mochitest/firefox-test-modules.d.ts, and a URL
    // neither map has gives `unknown`, as in the product's check (#938). The head files are
    // checked by tests/tsconfig.head.json (below).
    expect(browserTests.exclude).toEqual(["browser/head*.js", "browser/head*.ts"]);
    // The harness's declarations stay out of the browser code's check.
    expect(root.include).toContain("types/*.d.ts");
    expect(root.include.some((g: string) => g.includes("mochitest"))).toBe(false);
  });

  // Each relaxed or added option has its reason; nothing else of the root's may change.
  it("relaxes only what a mochitest needs, and says why", () => {
    expect(browserTests.compilerOptions).toEqual({
      types: [],
      // findLast and findLastIndex (ES2023), which the Firefox that runs the tests has.
      target: "es2024",
      // Each test file runs in a scope of its own, with head.js loaded into it: a file's
      // top-level names are its own, as a module's are.
      moduleDetection: "force",
      // `gBrowser.tabs[1]` and the like: a missing entry throws at its use and fails the test,
      // so it cannot pass by accident, and a guard at each of the thousands of such reads would
      // say nothing more.
      noUncheckedIndexedAccess: false,
      // Back to the default, an editor hint (null clears the root's value): Assert.ok narrows
      // with `asserts value`, so a `throw` after a failed Assert.ok(false, …), which does not
      // throw, reads as unreachable.
      allowUnreachableCode: null,
      // The root skips the declaration files, but here they are the types/mochitest/*.d.ts
      // that name the product's types for the tests: an error in one (a wrong import path, a
      // member read off a nullable type) would make its type `any` and every test annotation
      // naming it would check nothing, with no error shown.
      skipLibCheck: false,
      // ADR-029, decision 7: a test or head file written as .ts uses only syntax that
      // tools/sync-tests.ts can erase, and imports a type with `import type`, which erases to
      // blanks. The root sets both too; they are stated here so that the tests keep them.
      erasableSyntaxOnly: true,
      verbatimModuleSyntax: true,
    });
  });

  // #2400: tsc checks each file of tests/tsconfig.json as a module, so a head file's helpers,
  // which the harness or loadSubScript makes the tests' globals, would all read as unused locals.
  // The head files get a program of their own with the tests' options, unused parameters
  // included, but not unused locals: eslint's no-unused-vars still checks those, with each head
  // file's `/* exported */` list naming its helpers.
  it("checks the head files apart, with every option of the tests but unused locals", () => {
    const heads = json("tests/tsconfig.head.json");
    expect(heads.extends).toBe("./tsconfig.json");
    expect(heads.include).toEqual([
      "browser/head*.js",
      "browser/head*.ts",
      "../types/*.d.ts",
      "../types/mochitest/*.d.ts",
    ]);
    // The base's exclusion of the head files is undone here.
    expect(heads.exclude).toEqual([]);
    expect(heads.compilerOptions).toEqual({ noUnusedLocals: false });
  });

  // ADR-029, decisions 7 and 13: a test written as .ts is checked with the tests' options before
  // any converts. #2400: a name or parameter a test leaves unused fails the check, and so does a
  // head file's unused parameter, but not a head file's helper, which only the tests use. Run with
  // tests/tsconfig.json and tests/tsconfig.head.json themselves over a small tree.
  it("checks a mochitest written as .ts, and fails on syntax that cannot be erased", () => {
    const root = tempDir("vimma-typecheck-tests-");
    const T = "tests/browser/";
    const files: Record<string, string> = {
      "package.json": '{ "type": "module" }\n',
      "types/harness.d.ts": "declare function add_task(task: () => Promise<void>): void;\n",
      [`${T}head.ts`]: "function helperCount(): number {\n  return 1;\n}\n",
      "types/mochitest/head.d.ts": "declare function helperCount(): number;\n",
      [`${T}browser_vimma_ok.ts`]: [
        'import type { Pair } from "./types.ts";',
        "add_task(async function test_ok() {",
        "  const p: Pair = { a: helperCount() };",
        "  void p;",
        "});",
        "",
      ].join("\n"),
      [`${T}types.ts`]: "export type Pair = { a: number };\n",
      [`${T}browser_vimma_wrong.ts`]: "const n: number = helperCount() + 'x';\nvoid n;\n",
      // Syntax sync-tests cannot erase, and a type imported as a value, which it would keep.
      [`${T}browser_vimma_enum.ts`]: "enum E {\n  A,\n}\nvoid E.A;\n",
      [`${T}browser_vimma_verbatim.ts`]:
        'import { Pair } from "./types.ts";\nconst p: Pair = { a: 1 };\nvoid p;\n',
      // A leftover local and a parameter nothing reads; a callback's `_name` is accepted.
      [`${T}browser_vimma_unused.ts`]: [
        "const leftover = 1;",
        "function twice(n: number, unread: number): number {",
        "  return n * 2;",
        "}",
        "add_task(async () => void [1].map((_x, i) => twice(i, 0)));",
        "",
      ].join("\n"),
      // A helper no other head file calls, which the tests do, and a parameter nothing reads.
      [`${T}head_vimma_x.ts`]: [
        "function helperTwice(",
        "  n: number,",
        "  unread: number,",
        "): number {",
        "  return n * 2;",
        "}",
        "",
      ].join("\n"),
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    copyFileSync(new URL("../../tsconfig.json", import.meta.url), join(root, "tsconfig.json"));
    for (const config of ["tests/tsconfig.json", "tests/tsconfig.head.json"]) {
      copyFileSync(new URL(`../../${config}`, import.meta.url), join(root, config));
    }
    const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
    const errors = (config: string) => {
      const run = spawnSync(process.execPath, [tsc, "-p", config, "--pretty", "false"], {
        cwd: root,
        encoding: "utf8",
      });
      return `${run.stdout}${run.stderr}`
        .split("\n")
        .map((line) => /^(\S+)\((\d+),\d+\): error (TS\d+)/.exec(line))
        .flatMap((m) => (m ? [`${m[1]}:${m[2]} ${m[3]}`] : []))
        .sort();
    };
    expect(errors("tests/tsconfig.json")).toEqual([
      `${T}browser_vimma_enum.ts:1 TS1294`,
      `${T}browser_vimma_unused.ts:1 TS6133`,
      `${T}browser_vimma_unused.ts:2 TS6133`,
      `${T}browser_vimma_verbatim.ts:1 TS1484`,
      `${T}browser_vimma_wrong.ts:1 TS2322`,
    ]);
    expect(errors("tests/tsconfig.head.json")).toEqual([`${T}head_vimma_x.ts:3 TS6133`]);
  }, 60_000);

  // docs/specs/browser-typescript.md, Behaviour 7 and decision 8: a browser module written as
  // .mts is checked, with tools/'s rules for what can be erased, and a .mjs module and a URL
  // import are checked against its types; sync-browser's erased copies are never read. Run with
  // the root tsconfig.json itself over a small tree.
  it("checks a browser .mts module and its importers, and never reads erased/", () => {
    const root = tempDir("vimma-typecheck-");
    const V = "src/browser/base/content/vimma/";
    const files: Record<string, string> = {
      [`${V}start/gate.mts`]:
        "export function grant(n: number): string {\n  return String(n);\n}\n",
      [`${V}start/user.mjs`]: `import { grant } from "./gate.mjs";\nexport const a = grant("x");\n`,
      [`${V}start/url.mjs`]: [
        "const { grant } = ChromeUtils.importESModule(",
        `  "chrome://browser/content/vimma/start/gate.mjs",`,
        ");",
        `export const b = grant("x");`,
        "",
      ].join("\n"),
      // Syntax sync-browser cannot erase, and a type imported as a value, which it would keep.
      [`${V}start/enum.mts`]: "export enum E {\n  A,\n}\n",
      [`${V}start/types.mts`]: "export type T = number;\n",
      [`${V}start/verbatim.mts`]: `import { T } from "./types.mjs";\nexport const t: T = 1;\n`,
      // An erased copy that would fail the check if it were read (an implicit any).
      [`${V}erased/start/gate.mjs`]: "export function grant(n) {\n  return n;\n}\n",
      "types/modules.d.ts": [
        "interface VimmaModules {",
        `  "chrome://browser/content/vimma/start/gate.mjs": typeof import("../${V}start/gate.mts");`,
        "}",
        "declare const ChromeUtils: {",
        "  importESModule<U extends keyof VimmaModules>(url: U): VimmaModules[U];",
        "};",
        "",
      ].join("\n"),
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    copyFileSync(new URL("../../tsconfig.json", import.meta.url), join(root, "tsconfig.json"));
    const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
    const run = spawnSync(process.execPath, [tsc, "-p", "tsconfig.json", "--pretty", "false"], {
      cwd: root,
      encoding: "utf8",
    });
    const errors = `${run.stdout}${run.stderr}`
      .split("\n")
      .map((line) => /^(\S+)\((\d+),\d+\): error (TS\d+)/.exec(line))
      .flatMap((m) => (m ? [`${m[1]}:${m[2]} ${m[3]}`] : []))
      .sort();
    expect(errors).toEqual([
      `${V}start/enum.mts:1 TS1294`,
      `${V}start/url.mjs:4 TS2345`,
      `${V}start/user.mjs:2 TS2345`,
      `${V}start/verbatim.mts:1 TS1484`,
    ]);
  }, 60_000);

  it("pins @types/node to the Node major in .nvmrc", () => {
    const major = readFileSync(new URL("../../.nvmrc", import.meta.url), "utf8").split(".")[0];
    const range = json("package.json").devDependencies["@types/node"];
    expect(range).toMatch(new RegExp(`^[~^]${major}\\.`));
  });
});
