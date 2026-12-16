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
