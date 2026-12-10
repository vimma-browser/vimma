/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixImports, programDifferences, sameProgramAt } from "../core-ts.ts";
import { tempDir } from "./temp-dir.ts";

// #1246 (docs/adr/027-core-typescript-erased.md, decision 8): converting a core module to
// TypeScript renames it and moves its types from comments into syntax, and must not change the
// program. same-program proves that per file; fix-imports rewrites the specifiers a rename leaves
// stale.

const MJS = [
  "// The comment and the JSDoc go; the program stays.",
  'import { b } from "./b.mjs";',
  "/** @typedef {{ n: number }} T */",
  "/**",
  " * @param {T} t",
  " * @returns {number}",
  " */",
  "export function f(t) {",
  "  // Stryker disable next-line ConditionalExpression: a shortcut only",
  "  if (t.n > 0) return /** @type {number} */ (b(t.n));",
  "  return 0;",
  "}",
  "export class C {",
  "  /** @type {number} */",
  "  n;",
  "  constructor() {",
  "    this.n = 1;",
  "  }",
  "}",
  "",
].join("\n");

const TS = [
  'import type { Other } from "./other.ts";',
  'import { b } from "./b.ts";',
  "type T = { n: number; o?: Other };",
  "",
  "",
  "",
  "",
  "export function f(t: T): number {",
  "  // Stryker disable next-line ConditionalExpression: a shortcut only",
  "  if (t.n > 0) return b(t.n) as number;",
  "  return 0;",
  "}",
  "export class C {",
  "",
  "  n: number;",
  "  constructor() {",
  "    this.n = 1;",
  "  }",
  "}",
  "",
].join("\n");

describe("programDifferences", () => {
  it("finds none between a .mjs module and its conversion", () => {
    expect(programDifferences(MJS, TS, "panes/x.ts")).toEqual([]);
  });

  it("finds a changed condition, with the line in the .ts file", () => {
    const changed = TS.replace("t.n > 0", "t.n >= 0");
    expect(programDifferences(MJS, changed, "panes/x.ts")).toEqual([
      "panes/x.ts:10: the program differs from the .mjs at line 10",
    ]);
  });

  it("finds a type import that became a run-time import", () => {
    const changed = TS.replace("import type { Other }", "import { Other }");
    expect(programDifferences(MJS, changed, "panes/x.ts")).toEqual([
      "panes/x.ts:1: the program differs from the .mjs at line 2",
    ]);
  });

  it("finds a class field that lost a declaration the .mjs had, or gained one", () => {
    const declared = TS.replace("  n: number;", "  declare n: number;");
    expect(programDifferences(MJS, declared, "panes/x.ts")).toEqual([
      "panes/x.ts:16: the program differs from the .mjs at line 15",
    ]);
  });

  it("finds a Stryker comment that no longer sits before the same statement", () => {
    const moved = TS.replace(
      "  // Stryker disable next-line ConditionalExpression: a shortcut only\n  if",
      "  if",
    ).replace(
      "  return 0;",
      "  // Stryker disable next-line ConditionalExpression: a shortcut only\n  return 0;",
    );
    expect(programDifferences(MJS, moved, "panes/x.ts")).toEqual([
      "panes/x.ts: the Stryker comments differ from the .mjs's: " +
        "`// Stryker disable next-line ConditionalExpression: a shortcut only` " +
        "before line 11 instead of the statement at the .mjs's line 10",
    ]);
  });

  it("finds a Stryker next-line comment parted from its statement by a blank line", () => {
    const parted = TS.replace("a shortcut only\n  if", "a shortcut only\n\n  if");
    expect(programDifferences(MJS, parted, "panes/x.ts")).toHaveLength(1);
  });

  it("lets a range comment move away from its statement, but not a next-line one", () => {
    const mjs =
      "// Stryker disable all\n/** @param {number} n */\nexport function f(n) {\n  return n;\n}\n";
    const ts = "// Stryker disable all\nexport function f(n: number) {\n  return n;\n}\n";
    expect(programDifferences(mjs, ts, "panes/x.ts")).toEqual([]);
    const next = (s: string) => s.replace("disable all", "disable next-line");
    expect(programDifferences(next(mjs), next(ts), "panes/x.ts")).toHaveLength(1);
  });

  it("tells an import without an extension from one with it", () => {
    const mjs = 'import { b } from "./b";\n';
    expect(programDifferences(mjs, 'import { b } from "./b.ts";\n', "panes/x.ts")).toHaveLength(1);
    expect(
      programDifferences(
        'import { b } from "./b.mjs";\n',
        'import { b } from "./b.ts";\n',
        "panes/x.ts",
      ),
    ).toEqual([]);
  });

  it("reports syntax that cannot be erased", () => {
    expect(programDifferences(MJS, "export enum E { A }\n", "panes/x.ts")[0]).toMatch(
      /^sync-core: panes\/x\.ts:1:/,
    );
  });
});

/** A git repository in a temp dir with these files committed; returns its root. */
function repo(files: Record<string, string>): string {
  const root = tempDir("vimma-core-ts-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  return root;
}

const SRC = "packages/vimma-core/src";

describe("sameProgramAt", () => {
  it("compares each .ts module with the .mjs of its name at the base commit", () => {
    const root = repo({
      [`${SRC}/panes/x.mjs`]: MJS,
      [`${SRC}/panes/b.mjs`]: "export const b = (n) => n;\n",
      [`${SRC}/keys/k.mjs`]: "export const k = 1;\n",
    });
    renameSync(join(root, SRC, "panes/x.mjs"), join(root, SRC, "panes/x.ts"));
    writeFileSync(join(root, SRC, "panes/x.ts"), TS);
    writeFileSync(join(root, SRC, "panes/x.d.ts"), "export {};\n");
    writeFileSync(join(root, SRC, "panes/new.ts"), "export const z: number = 1;\n");
    expect(sameProgramAt(root, "HEAD")).toEqual({
      files: 1,
      problems: [`${SRC}/panes/new.ts: no ${SRC}/panes/new.mjs at HEAD to compare with`],
    });
    writeFileSync(join(root, SRC, "panes/x.ts"), TS.replace("t.n > 0", "t.n < 0"));
    expect(sameProgramAt(root, "HEAD").problems).toContain(
      `${SRC}/panes/x.ts:10: the program differs from the .mjs at line 10`,
    );
  });

  it("compares a module already .ts at the base with that .ts, its types erased", () => {
    const root = repo({
      [`${SRC}/panes/x.ts`]: TS,
      [`${SRC}/panes/b.ts`]: "export const b = (n: number): number => n;\n",
      [`${SRC}/keys/k.mjs`]: MJS,
    });
    renameSync(join(root, SRC, "keys/k.mjs"), join(root, SRC, "keys/k.ts"));
    writeFileSync(join(root, SRC, "keys/k.ts"), TS);
    // A type that changes erases to the same program.
    writeFileSync(join(root, SRC, "panes/b.ts"), "export const b = (n: unknown): unknown => n;\n");
    expect(sameProgramAt(root, "HEAD")).toEqual({ files: 3, problems: [] });
  });

  it("finds a changed program in a module already .ts at the base", () => {
    const root = repo({ [`${SRC}/panes/x.ts`]: TS });
    writeFileSync(join(root, SRC, "panes/x.ts"), TS.replace("t.n > 0", "t.n < 0"));
    expect(sameProgramAt(root, "HEAD").problems).toEqual([
      `${SRC}/panes/x.ts:10: the program differs from the .ts at line 10`,
    ]);
  });
});

// docs/specs/browser-typescript.md, Behaviour 9: a browser module converts from `x.mjs` to
// `x.mts`, keeping its `.mjs` specifiers, and must not change its program either.
const VIMMA = "src/browser/base/content/vimma";
const BROWSER_MJS = [
  'import { b } from "./b.mjs";',
  "/** @param {number} n */",
  "export function f(n) {",
  "  return n > 0 ? b(n) : 0;",
  "}",
  "export class C {",
  "  constructor() {",
  "    /** @type {number} */",
  "    this.n = 1;",
  "  }",
  "}",
  "",
].join("\n");
const BROWSER_MTS = [
  'import { b } from "./b.mjs";',
  'import type { Other } from "./other.mjs";',
  "export function f(n: number): number {",
  "  return n > 0 ? b(n) : 0;",
  "}",
  "export class C {",
  "  declare n: number | Other;",
  "  constructor() {",
  "    this.n = 1;",
  "  }",
  "}",
  "",
].join("\n");

describe("sameProgramAt: browser modules", () => {
  /** A repository whose browser module start/x.mjs became the given start/x.mts. */
  function converted(mts: string): string {
    const root = repo({
      [`${VIMMA}/start/x.mjs`]: BROWSER_MJS,
      [`${VIMMA}/start/b.mjs`]: "export const b = (n) => n;\n",
    });
    renameSync(join(root, VIMMA, "start/x.mjs"), join(root, VIMMA, "start/x.mts"));
    writeFileSync(join(root, VIMMA, "start/x.mts"), mts);
    // sync-browser's copy and a declaration file are not modules to compare.
    mkdirSync(join(root, VIMMA, "erased/start"), { recursive: true });
    writeFileSync(join(root, VIMMA, "erased/start/x.mjs"), "export const changed = 1;\n");
    writeFileSync(join(root, VIMMA, "start/y.d.mts"), "export {};\n");
    return root;
  }

  it("compares a .mts module with the .mjs of its name at the base commit", () => {
    expect(sameProgramAt(converted(BROWSER_MTS), "HEAD")).toEqual({ files: 1, problems: [] });
  });

  it("fails on a field without declare, a stray value import and an edited condition", () => {
    const cases = [
      BROWSER_MTS.replace("declare n", "n"),
      BROWSER_MTS.replace("import type { Other }", "import { Other }"),
      BROWSER_MTS.replace("n > 0", "n >= 0"),
    ];
    expect(cases.map((mts) => sameProgramAt(converted(mts), "HEAD").problems)).toEqual([
      [`${VIMMA}/start/x.mts:7: the program differs from the .mjs at line 7`],
      [`${VIMMA}/start/x.mts:2: the program differs from the .mjs at line 3`],
      [`${VIMMA}/start/x.mts:4: the program differs from the .mjs at line 4`],
    ]);
  });
});

describe("fixImports", () => {
  it("rewrites the specifiers that name a renamed core module, in code and in JSDoc", () => {
    const root = tempDir("vimma-core-ts-fix-");
    const files: Record<string, string> = {
      [`${SRC}/panes/x.ts`]: "export const x = 1;\n",
      [`${SRC}/keys/k.mjs`]: [
        'import { x } from "../panes/x.mjs";',
        '/** @import { X } from "../panes/x.mjs" */',
        '/** @type {import("../panes/x.mjs").X} */',
        'export const k = () => import("../panes/x.mjs");',
        'export const s = "../panes/x.mjs is a module";',
        'export { y } from "./y.mjs";',
        "",
      ].join("\n"),
      [`${SRC}/keys/y.mjs`]: "export const y = 1;\n",
      "packages/vimma-core/test/x.test.ts": 'import { x } from "../src/panes/x.mjs";\n',
      "tools/gen.ts": 'import { k } from "../packages/vimma-core/src/keys/k.ts";\n',
      "tools/other.ts": 'import { o } from "./missing.mjs";\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, dirname(path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    expect(fixImports(root).sort()).toEqual([
      `${SRC}/keys/k.mjs`,
      "packages/vimma-core/test/x.test.ts",
      "tools/gen.ts",
    ]);
    const read = (p: string) => readFileSync(join(root, p), "utf8");
    expect(read(`${SRC}/keys/k.mjs`)).toBe(
      [
        'import { x } from "../panes/x.ts";',
        '/** @import { X } from "../panes/x.ts" */',
        '/** @type {import("../panes/x.ts").X} */',
        'export const k = () => import("../panes/x.ts");',
        'export const s = "../panes/x.mjs is a module";',
        'export { y } from "./y.mjs";',
        "",
      ].join("\n"),
    );
    expect(read("packages/vimma-core/test/x.test.ts")).toBe(
      'import { x } from "../src/panes/x.ts";\n',
    );
    expect(read("tools/gen.ts")).toBe(
      'import { k } from "../packages/vimma-core/src/keys/k.mjs";\n',
    );
    expect(read("tools/other.ts")).toBe('import { o } from "./missing.mjs";\n');
    expect(fixImports(root)).toEqual([]);
  });
});
