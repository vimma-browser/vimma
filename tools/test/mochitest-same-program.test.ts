/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { programDifferences, sameProgramAt } from "../mochitest-same-program.ts";
import { tempDir } from "./temp-dir.ts";

// ADR-029, decision 11: converting a mochitest or a head file to TypeScript renames it and moves
// its types from comments into syntax, and must change nothing in the program the harness loads.
// The check compares each .ts file under tests/browser/ with the .js of its name at a base commit,
// as a script, ignoring positions and comments.

const JS = [
  '"use strict";',
  "// The comment and the JSDoc go; the program stays.",
  "/** @typedef {{ n: number }} T */",
  "",
  "/**",
  " * @param {T} t",
  " * @returns {Promise<number>}",
  " */",
  "async function waitFor(t) {",
  "  if (t.n > 0) return /** @type {number} */ (await later(t.n));",
  "  return 0;",
  "}",
  "",
  "add_task(async function test_waits() {",
  '  Assert.equal(await waitFor({ n: 1 }), 1, "it waited");',
  "});",
  "",
].join("\n");

const TS = [
  '"use strict";',
  'import type { Other } from "chrome://browser/content/vimma/core/other.mjs";',
  "type T = { n: number; o?: Other };",
  "",
  "",
  "",
  "",
  "",
  "async function waitFor(t: T): Promise<number> {",
  "  if (t.n > 0) return (await later(t.n)) as number;",
  "  return 0;",
  "}",
  "",
  "add_task(async function test_waits() {",
  '  Assert.equal(await waitFor({ n: 1 }), 1, "it waited");',
  "});",
  "",
].join("\n");

const FILE = "tests/browser/browser_vimma_x.ts";

describe("programDifferences", () => {
  it("finds none between a .js test and its conversion", () => {
    expect(programDifferences(JS, TS, FILE)).toEqual([]);
  });

  it("finds a changed condition, with the line in the .ts file", () => {
    expect(programDifferences(JS, TS.replace("t.n > 0", "t.n >= 0"), FILE)).toEqual([
      `${FILE}:10: the program differs from the .js at line 10`,
    ]);
  });

  it("finds a changed assertion message and a dropped task", () => {
    expect(programDifferences(JS, TS.replace('"it waited"', '"waited"'), FILE)).toEqual([
      `${FILE}:15: the program differs from the .js at line 15`,
    ]);
    const dropped = TS.replace(/add_task[\s\S]*\}\);\n/, "");
    expect(programDifferences(JS, dropped, FILE)).toEqual([
      `${FILE}:12: the program differs from the .js at line 14`,
    ]);
  });

  it("reads both as scripts: a value import is a difference, not a module", () => {
    const changed = TS.replace("import type { Other }", "import { Other }");
    expect(programDifferences(JS, changed, FILE)).toEqual([
      `${FILE}:2: 'import' and 'export' may appear only with 'sourceType: module'`,
    ]);
  });

  // Parentheses are not nodes in the syntax tree, but the tree's shape records the grouping they
  // chose, so a regrouping that changes the program is a difference wherever its parentheses were.
  it("finds a regrouping that changes the program, with or without a cast in it", () => {
    for (const [js, ts] of [
      ["x = (a + b) * c;", "x = a + b * c;"],
      ["x = -(a ** b);", "x = (-a as number) ** b;"],
      ["x = /** @type {T} */ (a ?? b).c;", "x = a ?? (b as T).c;"],
      ["x = /** @type {T} */ (a?.b).c;", "x = a?.b!.c;"],
      ["x = /** @type {T} */ (a?.b)();", "x = a?.b!();"],
      ["x = !/** @type {T} */ (a).b;", "x = (!a as T).b;"],
      ["x = typeof /** @type {T} */ (a) === b;", "x = typeof (a === b as T);"],
      ["new (/** @type {T} */ (a()))();", "new (a as T)();"],
    ] as [string, string][]) {
      expect(programDifferences(js, ts, FILE), ts).toEqual([
        `${FILE}:1: the program differs from the .js at line 1`,
      ]);
    }
  });

  // A JSDoc cast types the parenthesised expression it precedes; in TypeScript `as`, `satisfies`
  // and `!` bind tighter than `??`, `||`, `&&`, equality and assignment, and looser than member
  // access, so a cast written without its parentheses can move to another expression and leave the
  // program unchanged. The types are then not the ones the .js had.
  it("finds a cast that moved to another expression, though the program is the same", () => {
    for (const [js, ts] of [
      ["x = /** @type {T} */ (a ?? b);", "x = a ?? b as T;"],
      ["x = /** @type {T} */ (a || b);", "x = a || b satisfies T;"],
      ["x = /** @type {T} */ (a === b);", "x = a === b as T;"],
      ["x = /** @type {T} */ (c ? a : b);", "x = c ? a : b as T;"],
      ["x = /** @type {T} */ (a).b;", "x = a.b as T;"],
      ["x = /** @type {T} */ (a.b).c;", "x = a.b.c!;"],
      ["x = !/** @type {T} */ (a.b);", "x = !a.b as T;"],
      ["async () => /** @type {T} */ (await a);", "async () => await (a as T);"],
    ] as [string, string][]) {
      expect(programDifferences(js, ts, FILE), ts).toEqual([
        `${FILE}:1: the cast at line 1 of the .js types another expression here`,
      ]);
    }
  });

  it("keeps a cast that stays on its expression, in any of its spellings", () => {
    for (const [js, ts] of [
      ["x = /** @type {T} */ (a ?? b);", "x = (a ?? b) as T;"],
      ["x = /** @type {T} */ (a ?? b);", "x = ((a ?? b)) satisfies T;"],
      ["x = /** @type {T} */ (a).b;", "x = (a as T).b;"],
      ["x = /** @type {T} */ (a).b;", "x = a!.b;"],
      ["x = /** @type {T} */ (a?.b).c;", "x = (a?.b)!.c;"],
      ["x = /** @satisfies {T} */ ({ a });", "x = { a } satisfies T;"],
      ["async () => f(/** @type {T} */ (await a()));", "async () => f((await a()) as T);"],
      ["const g = () => /** @type {T} */ ({});", "const g = () => ({}) as T;"],
      ["x = /** @type {U} */ (/** @type {unknown} */ (a));", "x = a as unknown as U;"],
      // A cast that goes, for an annotation, and one that comes, are not moves.
      ["const y = /** @type {T} */ (a);", "const y: T = a;"],
      ["x = a.b.c;", "x = a.b!.c;"],
      ["x = /** @type {T} */ (f(() => a.b));", "x = f(() => a.b!);"],
      // A cast that is a whole statement, and one broken over a line.
      ["/** @type {T} */ (a)", "a as T"],
      ["x = /** @type {T} */ (a ??\n  b);", "x = (a ??\n  b) as {\n  c: 1;\n};"],
      // Neither a definite assignment nor an `as` inside a mapped type is a cast.
      ["let y;\nx = /** @type {T} */ (a);", "let y!: T;\nx = a as T;"],
      ["x = /** @type {T} */ (a);", "type M = { [K in keyof T as `g${K}`]: 1 };\nx = a as T;"],
    ] as [string, string][]) {
      expect(programDifferences(js, ts, FILE), ts).toEqual([]);
    }
  });

  it("finds a cast that moved since the base, when the file was .ts there", () => {
    expect(programDifferences("x = (a ?? b) as T;", "x = a ?? b as T;", FILE, ".ts")).toEqual([
      `${FILE}:1: the cast at line 1 of the .ts types another expression here`,
    ]);
  });

  it("says where a cast it cannot place is", () => {
    // `as` stands in as `<`, whose result cannot be assigned to.
    expect(programDifferences("x;\n/** @type {T} */ (a) = 1;", "x;\n(a as T) = 1;", FILE)).toEqual([
      `${FILE}:2: the casts cannot be placed: Assigning to rvalue`,
    ]);
  });

  it("reports syntax that cannot be erased", () => {
    expect(programDifferences(JS, "enum E { A }\n", FILE)[0]).toMatch(
      /^same-program: tests\/browser\/browser_vimma_x\.ts:1:/,
    );
  });
});

/** A git repository in a temp dir with these files committed; returns its root. */
function repo(files: Record<string, string>): string {
  const root = tempDir("vimma-mochitest-same-program-");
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

const T = "tests/browser";

describe("sameProgramAt", () => {
  it("compares each .ts test and head file with the .js of its name at the base commit", () => {
    const root = repo({
      [`${T}/browser_vimma_x.js`]: JS,
      [`${T}/head.js`]: "function helper() {\n  return 1;\n}\n",
      [`${T}/browser_vimma_y.js`]: JS,
      [`${T}/file_vimma_page.js`]: "document.title = 'x';\n",
    });
    renameSync(join(root, T, "browser_vimma_x.js"), join(root, T, "browser_vimma_x.ts"));
    writeFileSync(join(root, T, "browser_vimma_x.ts"), TS);
    renameSync(join(root, T, "head.js"), join(root, T, "head.ts"));
    writeFileSync(join(root, T, "head.ts"), "function helper(): number {\n  return 1;\n}\n");
    // A declaration file is no test, and a test that is new has nothing to compare with: it is
    // listed, and is no problem.
    writeFileSync(join(root, T, "head.d.ts"), "declare function helper(): number;\n");
    writeFileSync(join(root, T, "browser_vimma_new.ts"), "const z: number = 1;\n");
    expect(sameProgramAt(root, "HEAD")).toEqual({
      files: 2,
      problems: [],
      added: [`${T}/browser_vimma_new.ts`],
    });
    writeFileSync(join(root, T, "browser_vimma_x.ts"), TS.replace("t.n > 0", "t.n < 0"));
    expect(sameProgramAt(root, "HEAD").problems).toContain(
      `${T}/browser_vimma_x.ts:10: the program differs from the .js at line 10`,
    );
  });

  it("compares a test already .ts at the base with that .ts, its types erased", () => {
    const root = repo({ [`${T}/browser_vimma_x.ts`]: TS, [`${T}/browser_vimma_y.js`]: JS });
    renameSync(join(root, T, "browser_vimma_y.js"), join(root, T, "browser_vimma_y.ts"));
    writeFileSync(join(root, T, "browser_vimma_y.ts"), TS);
    // A type that changes erases to the same program.
    writeFileSync(join(root, T, "browser_vimma_x.ts"), TS.replace("Promise<number>", "unknown"));
    expect(sameProgramAt(root, "HEAD")).toEqual({ files: 2, problems: [], added: [] });
    writeFileSync(join(root, T, "browser_vimma_x.ts"), TS.replace("t.n > 0", "t.n < 0"));
    expect(sameProgramAt(root, "HEAD").problems).toEqual([
      `${T}/browser_vimma_x.ts:10: the program differs from the .ts at line 10`,
    ]);
  });
});
