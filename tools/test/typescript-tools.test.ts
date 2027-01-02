/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "amaro";
import { ESLint } from "eslint";
import * as espree from "espree";
import vitestConfig from "../../vitest.config.ts";

// ADR-025: tools/ may be TypeScript that Node runs as it is, by erasing the types. These pin what
// that needs from Node, Vitest and eslint; tools/test/typecheck.test.ts pins tsc's side.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("fixtures/ts-run/main.ts", import.meta.url));
const ROOT_TS_CONFIGS = ["commitlint.config.ts", "vitest.config.ts"];
// vimma-core's tests (ADR-025 decision 6, since changed; #1114): Vitest alone loads them. Its
// modules (ADR-027, #1246): sync-core erases their types on the way to Firefox.
const CORE_TESTS = "packages/vimma-core/test/";
const CORE_SRC = "packages/vimma-core/src/";
/** The vendored TOML parser: third-party text kept as it is published (ADR-027, decision 1). */
const CORE_VENDOR = "packages/vimma-core/src/vendor/";
/** The browser modules' folder: a module there may be `<path>.mts` (ADR-028). */
const VIMMA = "src/browser/base/content/vimma/";

/**
 * A browser module written in TypeScript: `.mts` under vimma/, outside core/ (sync-core's copy)
 * and erased/ (sync-browser's), the files sync-browser erases.
 */
const browserModule = (p: string) =>
  p.startsWith(VIMMA) &&
  p.endsWith(".mts") &&
  !p.endsWith(".d.mts") &&
  !/^(?:core|erased)\//.test(p.slice(VIMMA.length));

/**
 * A mochitest or head file written in TypeScript: `.ts` directly in tests/browser/, the files
 * sync-tests erases (ADR-029, decision 1).
 */
const mochitest = (p: string) => /^tests\/browser\/[^/]+\.ts$/.test(p) && !p.endsWith(".d.ts");

/**
 * The TypeScript files outside the places ADR-025, ADR-027, ADR-028 and ADR-029 allow it: tools/,
 * the root configs, vimma-core's tests and modules (as `.ts` only, the one extension their
 * tsconfigs, eslint, Vitest and sync-core read), but not under vendor/, the browser modules (as
 * `.mts` only, what sync-browser erases), and the mochitests (as `.ts` only, what sync-tests
 * erases).
 */
function outsideTypeScriptHomes(paths: string[]): string[] {
  return paths.filter(
    (p) =>
      !p.startsWith("tools/") &&
      !browserModule(p) &&
      !mochitest(p) &&
      !(
        (p.startsWith(CORE_TESTS) || (p.startsWith(CORE_SRC) && !p.startsWith(CORE_VENDOR))) &&
        p.endsWith(".ts")
      ) &&
      !ROOT_TS_CONFIGS.includes(p),
  );
}

/**
 * The modules a .ts file loads when Node runs it: its import and export declarations and its
 * import() calls with a string, read from the program Node runs (types stripped as Node strips
 * them), so a module path in a string or a comment is not one. A type-only import is erased.
 */
function importSpecifiers(code: string): string[] {
  const program = espree.parse(transformSync(code, { mode: "strip-only" }).code, {
    ecmaVersion: "latest",
    sourceType: "module",
  });
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    type Source = {
      type: string;
      value?: unknown;
      expressions?: unknown[];
      quasis?: { value: { cooked: string } }[];
    };
    const n = node as { type?: string; source?: Source };
    const source = n.source;
    // import(`./x.ts`) without substitutions names its module as plainly as a string does
    const spec =
      source?.type === "Literal"
        ? source.value
        : source?.type === "TemplateLiteral" && source.expressions?.length === 0
          ? source.quasis?.[0]?.value.cooked
          : undefined;
    if (
      (n.type === "ImportDeclaration" ||
        n.type === "ExportNamedDeclaration" ||
        n.type === "ExportAllDeclaration" ||
        n.type === "ImportExpression") &&
      typeof spec === "string"
    )
      found.push(spec);
    for (const value of Object.values(node)) if (value && typeof value === "object") visit(value);
  };
  visit(program);
  return found;
}

describe("TypeScript under tools/ (ADR-025)", () => {
  it("Node runs a .ts file with no flag, and writes nothing to stderr", () => {
    const run = spawnSync(process.execPath, [FIXTURE], { encoding: "utf8" });
    // Tools' tests compare stderr, so an ExperimentalWarning there would break them.
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe("doubled 4\n");
    expect(run.status).toBe(0);
  });

  it("package.json asks for a Node that does that: 22.18 or later in 22, 24.3 or later in 24", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    // 22.17 and 23.0-23.5 cannot run .ts without a flag; 23.6-24.2 print an ExperimentalWarning.
    // Node 26 is left out: surfer's branding patch fails on it (tools/import/check-node.ts).
    expect(pkg.engines.node).toBe("^22.18.0 || ^24.3.0");
    const [major = 0, minor = 0] = readFileSync(new URL("../../.nvmrc", import.meta.url), "utf8")
      .split(".")
      .map(Number);
    expect(major > 22 || (major === 22 && minor >= 18)).toBe(true);
  });

  it("Vitest runs tools/**/test/**/*.test.ts and vimma-core's .ts tests", () => {
    expect(vitestConfig.test?.include).toContain("tools/**/test/**/*.test.ts");
    expect(vitestConfig.test?.include).toContain(`${CORE_TESTS}**/*.test.ts`);
  });

  // #1246: the coverage gate keeps counting a core module once it is converted to TypeScript.
  it("measures coverage of core's .mjs and .ts modules, not vendor/ or declaration files", () => {
    const coverage = vitestConfig.test?.coverage as
      { include?: string[]; exclude?: string[] } | undefined;
    const covered = (path: string) =>
      (coverage?.include ?? []).some((g) => matchesGlob(path, g)) &&
      !(coverage?.exclude ?? []).some((g) => matchesGlob(path, g));
    expect(
      [
        "packages/vimma-core/src/keys/keys.mjs",
        "packages/vimma-core/src/panes/panes.ts",
        "packages/vimma-core/src/panes/panes.d.ts",
        "packages/vimma-core/src/vendor/smol-toml/index.mjs",
        "packages/vimma-core/src/vendor/smol-toml/index.d.mts",
      ].filter(covered),
    ).toEqual(["packages/vimma-core/src/keys/keys.mjs", "packages/vimma-core/src/panes/panes.ts"]);
  });

  describe("eslint", () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (code: string, path: string = "tools/test/fixtures/ts-run/sample.ts") =>
      (await eslint.lintText(code, { filePath: `${ROOT}${path}` }))[0]?.messages ?? [];

    it("lints a .ts file under tools/ with the rules a .mjs file gets", async () => {
      const code = [
        "export function f(n: number): number {",
        "  const unused: string = 'x';",
        "  return n + notDefined;",
        "}",
        "",
      ].join("\n");
      const messages = await lint(code);
      expect(messages.filter((m) => m.fatal)).toEqual([]);
      expect(messages.map((m) => [m.ruleId, m.line, m.column])).toEqual([
        ["no-unused-vars", 2, 9],
        ["no-undef", 3, 14],
      ]);
      // The same code without its types gets the same findings in a .mjs file.
      const plain = code.replace(": number): number", ")").replace(": string", "");
      const mjs = await lint(plain, "tools/test/fixtures/ts-run/sample.mjs");
      expect(mjs.map((m) => m.ruleId)).toEqual(["no-unused-vars", "no-undef"]);
    });

    it("lints Node's globals as defined, and a typed clean file as clean", async () => {
      const code = "export const cwd: string = process.cwd();\n";
      expect(await lint(code)).toEqual([]);
    });

    it("lints a vimma-core test written as .ts as it lints tools/", async () => {
      const code = "const unused: string = process.cwd();\nexport const n: number = 1;\n";
      const messages = await lint(code, `${CORE_TESTS}sample.test.ts`);
      expect(messages.map((m) => [m.ruleId, m.fatal ?? false])).toEqual([
        ["no-unused-vars", false],
      ]);
    });

    // #1246: a core module written as .ts is linted as the code Firefox gets, and stays pure
    // (ADR-005).
    it("lints a vimma-core .ts module under the purity rule, and fails on an enum", async () => {
      const path = "packages/vimma-core/src/keys/sample.ts";
      const code = [
        'import { a } from "resource://gre/modules/A.sys.mjs";',
        'import { readFileSync } from "node:fs";',
        "export const b: unknown = [a, readFileSync, ChromeUtils];",
        "",
      ].join("\n");
      const messages = await lint(code, path);
      expect(messages.map((m) => [m.ruleId, m.line, m.fatal ?? false])).toEqual([
        ["no-restricted-imports", 1, false],
        ["no-restricted-imports", 2, false],
        ["no-restricted-globals", 3, false],
        ["no-undef", 3, false],
      ]);
      const enumMessages = await lint("export enum E {\n  A,\n}\n", path);
      expect(enumMessages).toHaveLength(1);
      expect(enumMessages[0]).toMatchObject({
        fatal: true,
        line: 1,
        message: expect.stringMatching(/enum declarations are not supported in type stripping/),
      });
    });

    // docs/specs/browser-typescript.md, decision 10: a browser module written as .mts is linted as
    // the code Firefox gets, with the chrome code's globals, before any module converts.
    it("lints a browser .mts module with the chrome code's globals, and fails on an enum", async () => {
      const path = "src/browser/base/content/vimma/start/sample.mts";
      const code = [
        "export function f(n: number): string {",
        "  const unused: string = 'x';",
        "  return Services.appinfo.version + n + notDefined;",
        "}",
        "",
      ].join("\n");
      const messages = await lint(code, path);
      expect(messages.map((m) => [m.ruleId, m.line, m.fatal ?? false])).toEqual([
        ["no-unused-vars", 2, false],
        ["no-undef", 3, false],
      ]);
      const enumMessages = await lint("export enum E {\n  A,\n}\n", path);
      expect(enumMessages).toHaveLength(1);
      expect(enumMessages[0]).toMatchObject({ fatal: true, line: 1 });
    });

    // ADR-029, decision 13: a mochitest or head file written as .ts is linted as the script the
    // harness loads, with the mochitest globals, before any converts.
    it("lints a mochitest written as .ts as a script with the harness's globals", async () => {
      const path = "tests/browser/browser_vimma_sample.ts";
      const code = [
        'import type { T } from "./types.ts";',
        "add_task(async function test_sample() {",
        "  const unused: T | null = null;",
        "  Assert.ok(gBrowser.tabs.length > 0, String(notDefined));",
        "});",
        "",
      ].join("\n");
      const messages = await lint(code, path);
      expect(messages.map((m) => [m.ruleId, m.line, m.fatal ?? false])).toEqual([
        ["no-unused-vars", 3, false],
        ["no-undef", 4, false],
      ]);
      // A value import makes a module, which the harness cannot load as a script.
      const imported = await lint('import { a } from "./a.mjs";\nvoid a;\n', path);
      expect(imported).toHaveLength(1);
      expect(imported[0]).toMatchObject({ fatal: true, line: 1 });
      const enumMessages = await lint("enum E {\n  A,\n}\n", "tests/browser/head_vimma_x.ts");
      expect(enumMessages).toHaveLength(1);
      expect(enumMessages[0]).toMatchObject({
        fatal: true,
        line: 1,
        message: expect.stringMatching(/enum declarations are not supported in type stripping/),
      });
    });

    it("leaves vimma/erased/ out: sync-browser's copies, linted at their .mts source", async () => {
      expect(
        await eslint.isPathIgnored(`${ROOT}src/browser/base/content/vimma/erased/start/a.mjs`),
      ).toBe(true);
    });

    // A block that grants one named module a global (the component registrar, Cu) must grant it
    // to that module's .mts source too, so that no conversion drops or moves a restriction.
    it("gives a block's named module the same options as .mjs and as .mts", async () => {
      const config = (await import("../../eslint.config.mjs")).default as { files?: string[] }[];
      const named = config
        .flatMap((block) => block.files ?? [])
        .filter((f) => f.startsWith("src/**/vimma/") && !/\*/.test(f.slice(f.lastIndexOf("/"))));
      expect(named.length).toBeGreaterThan(10);
      const problems: string[] = [];
      for (const pattern of named) {
        const file = `${ROOT}${pattern.replace("src/**/vimma/", "src/browser/base/content/vimma/")}`;
        const stem = file.replace(/\.(?:mjs|\{mjs,mts\})$/, "");
        const [mjs, mts] = await Promise.all(
          [".mjs", ".mts"].map((ext) => eslint.calculateConfigForFile(`${stem}${ext}`)),
        );
        if (
          JSON.stringify(mjs?.languageOptions?.globals) !==
          JSON.stringify(mts?.languageOptions?.globals)
        )
          problems.push(`${pattern}: its .mts source gets other globals than its .mjs`);
      }
      expect(problems).toEqual([]);
    });

    it("fails on syntax Node cannot erase, at its line and column", async () => {
      const messages = await lint("const a = 1;\nexport enum E {\n  A,\n}\nexport { a };\n");
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        fatal: true,
        line: 2,
        column: 8,
        message: expect.stringMatching(/enum declarations are not supported in type stripping/),
      });
    });
  });

  it("imports each relative module by the name of a file that exists, as Node needs", () => {
    // tsc accepts `./x.js` for x.ts and Vitest resolves it, but Node does not.
    // The root configs too: commitlint.config.ts imports from tools/.
    const files = execFileSync(
      "git",
      ["ls-files", "-z", "tools/**/*.ts", `${CORE_TESTS}**/*.ts`, ...ROOT_TS_CONFIGS],
      { cwd: ROOT, encoding: "utf8" },
    )
      .split("\0")
      .filter((p) => p && !p.endsWith(".d.ts"));
    expect(files.length).toBeGreaterThan(0);
    const missing = files.flatMap((file) =>
      importSpecifiers(readFileSync(join(ROOT, file), "utf8"))
        .filter((spec) => /^\.{1,2}\//.test(spec))
        .filter((spec) => !existsSync(join(ROOT, dirname(file), spec)))
        .map((spec) => `${file}: ${spec}`),
    );
    expect(missing).toEqual([]);
    // It parses every .ts file under tools/ and vimma-core's tests: about 4 s alone, more on a busy
    // runner, so Vitest's 5 s default fails it under load.
  }, 30_000);

  // #1246: the root program, which checks the browser code, allows `.ts` specifiers so that it can
  // read core's .ts sources through sync-core's .d.mts files; Firefox loads only JavaScript, so the
  // browser code itself must never import a .ts file.
  it("keeps .ts specifiers out of the code Firefox loads", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "-z", "src/**/*.js", "src/**/*.mjs", "src/**/*.mts"],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    )
      .split("\0")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(100);
    const TS_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'][^"'\n]+\.m?ts["']/g;
    const found = files.flatMap((file) =>
      [...readFileSync(join(ROOT, file), "utf8").matchAll(TS_IMPORT)].map(
        (m) => `${file}: ${m[0]}`,
      ),
    );
    expect(found).toEqual([]);
    expect('import { a } from "../core/a.ts";'.match(TS_IMPORT)).toHaveLength(1);
    // A browser module written as .mts is imported by the URL it is served at, `./a.mjs`
    // (docs/specs/browser-typescript.md, decision 2): Firefox has no `./a.mts`.
    expect('import { a } from "./a.mts";'.match(TS_IMPORT)).toHaveLength(1);
  });

  it("reads the imports from the program, not from strings or comments", () => {
    const code = [
      'import type { T } from "./types.ts";',
      'import { a } from "./a.ts";',
      'export { b } from "./b.ts";',
      'const c = await import("./c.ts");',
      "const e = await import(`./e.ts`);",
      '// from "./comment.mjs"',
      "const text = 'import { d } from \"./string.mjs\";';",
      "export const x: T = [a, c, e, text];",
      "",
    ].join("\n");
    expect(importSpecifiers(code)).toEqual(["./a.ts", "./b.ts", "./c.ts", "./e.ts"]);
  });

  it("keeps TypeScript in tools/ and vimma-core: Firefox loads the rest unbuilt", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "*.ts", "*.mts", "*.cts"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter((p) => p && !/\.d\.[mc]?ts$/.test(p));
    // The root configs whose tool loads TypeScript itself (Vite bundles vitest.config.ts,
    // commitlint loads its config through jiti) are Node-side tooling too (ADR-025).
    expect(outsideTypeScriptHomes(tracked)).toEqual([]);
  });

  // #1246: sync-core erases a core .ts module for Firefox (ADR-027); .mts and .cts it does not read.
  it("lets .ts through in vimma-core's src/, but not .mts, .cts or a .ts under vendor/", () => {
    const sample = [
      "packages/vimma-core/src/panes/panes.ts",
      "packages/vimma-core/src/panes/panes.mts",
      "packages/vimma-core/src/keys/keys.cts",
      "packages/vimma-core/src/vendor/smol-toml/x.ts",
      "packages/other/src/x.ts",
    ];
    expect(outsideTypeScriptHomes(sample)).toEqual([
      "packages/vimma-core/src/panes/panes.mts",
      "packages/vimma-core/src/keys/keys.cts",
      "packages/vimma-core/src/vendor/smol-toml/x.ts",
      "packages/other/src/x.ts",
    ]);
  });

  // docs/specs/browser-typescript.md, decision 2: a browser module is written as `<path>.mts`,
  // which sync-browser erases into erased/; core/ and erased/ are generated, never sources.
  it("lets a browser module's .mts through under vimma/, but not a .ts or one in core/ or erased/", () => {
    const V = "src/browser/base/content/vimma/";
    expect(
      outsideTypeScriptHomes([
        `${V}start/start.mts`,
        `${V}start/StartPage.sys.mts`,
        `${V}start/start.ts`,
        `${V}core/keys.mts`,
        `${V}erased/start/start.mts`,
        "src/browser/themes/shared/vimma/x.mts",
      ]),
    ).toEqual([
      `${V}start/start.ts`,
      `${V}core/keys.mts`,
      `${V}erased/start/start.mts`,
      "src/browser/themes/shared/vimma/x.mts",
    ]);
  });

  // ADR-029, decision 1: a test and a head file are `.ts`, never `.mts` (they load as scripts), in
  // tests/browser/ itself, where browser.toml and the harness find them.
  it("lets a mochitest's .ts through in tests/browser/, but not a .mts or one elsewhere", () => {
    expect(
      outsideTypeScriptHomes([
        "tests/browser/browser_vimma_x.ts",
        "tests/browser/head_vimma_x.ts",
        "tests/browser/browser_vimma_x.mts",
        "tests/browser/head.d.ts",
        "tests/browser/sub/browser_vimma_y.ts",
        "tests/e2e/x.ts",
      ]),
    ).toEqual([
      "tests/browser/browser_vimma_x.mts",
      "tests/browser/head.d.ts",
      "tests/browser/sub/browser_vimma_y.ts",
      "tests/e2e/x.ts",
    ]);
  });

  it("lets only .ts through in vimma-core's tests: .mts and .cts escape tsconfig, eslint and Vitest", () => {
    const sample = [
      "tools/a/b.mts",
      `${CORE_TESTS}keys.test.ts`,
      `${CORE_TESTS}keys.test.mts`,
      `${CORE_TESTS}fuzz/harness.cts`,
    ];
    expect(outsideTypeScriptHomes(sample)).toEqual([
      `${CORE_TESTS}keys.test.mts`,
      `${CORE_TESTS}fuzz/harness.cts`,
    ]);
  });
});
