/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The proof that converting a mochitest or a head file to TypeScript changes no test
// (docs/adr/029-mochitests-typescript-erased.md, decision 11). A conversion renames
// tests/browser/<name>.js to <name>.ts and moves its types from JSDoc into syntax; the harness
// loads the erased text (tools/sync-tests.ts), so that text must be the program the .js was:
//
//   node tools/mochitest-same-program.ts <base>
//
// compares each .ts file under tests/browser/ with the .js of its name at the commit <base>, or,
// for a file that was .ts there already, with that source with its types erased: the same syntax
// tree, parsed as a script as the harness loads it, positions and comments aside. It does not see
// how a file is loaded, so a batch's pass counts are compared in a lane as well. A .ts test with
// neither at <base> is new, has nothing to compare with, and is listed without failing.
//
// It is removed together with tools/test/mochitest-js-allowlist.txt when the last test has
// converted.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as espree from "espree";
import { stripTypes } from "./sync-core.ts";

const TESTS = "tests/browser";

interface AstNode {
  type: string;
  loc?: { start: { line: number }; end: { line: number } };
  [key: string]: unknown;
}

const isNode = (v: unknown): v is AstNode =>
  typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string";

/** Positions, and what espree attaches to the program besides it, are not the program. */
const NOT_PROGRAM = new Set(["loc", "range", "start", "end", "comments", "tokens"]);

/** The text parsed as a classic script, which is how the harness loads a test and a head file. */
function parse(text: string): AstNode {
  return espree.parse(text, {
    ecmaVersion: "latest",
    sourceType: "script",
    loc: true,
  }) as unknown as AstNode;
}

/** Where two syntax trees first differ, as the line in each, or null when they are the same. */
function firstDifference(a: unknown, b: unknown, at: [number, number]): [number, number] | null {
  if (isNode(a) && isNode(b)) {
    const here: [number, number] = [a.loc?.start.line ?? at[0], b.loc?.start.line ?? at[1]];
    if (a.type !== b.type) return here;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (NOT_PROGRAM.has(key)) continue;
      const d = firstDifference(a[key], b[key], here);
      if (d) return d;
    }
    return null;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length || i >= b.length) {
        // The extra node's line in the longer list; in the shorter, the end of its last node.
        const line = (list: unknown[], fallback: number) => {
          const node: unknown = list[i] ?? list[list.length - 1];
          if (!isNode(node)) return fallback;
          return (i < list.length ? node.loc?.start.line : node.loc?.end.line) ?? fallback;
        };
        return [line(a, at[0]), line(b, at[1])];
      }
      const d = firstDifference(a[i], b[i], at);
      if (d) return d;
    }
    return null;
  }
  // A regular expression literal's value is a RegExp, compared by its text.
  if (a instanceof RegExp && b instanceof RegExp) return String(a) === String(b) ? null : at;
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstDifference(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        at,
      );
      if (d) return d;
    }
    return null;
  }
  return Object.is(a, b) ? null : at;
}

/**
 * Whether a test written in TypeScript, its types erased as tools/sync-tests.ts erases them, is
 * the program of the JavaScript it replaces: the same syntax tree as a script, positions and
 * comments aside.
 * @param before  the .js file's text, or a .ts file's with its types erased
 * @param after  the .ts file's text
 * @param file  the .ts file's path, for messages
 * @param was  the extension `before` had, for messages
 * @returns  one message per difference; none when the program is the same
 */
export function programDifferences(
  before: string,
  after: string,
  file: string,
  was: ".js" | ".ts" = ".js",
): string[] {
  let erased: string;
  try {
    erased = stripTypes(after, file, undefined, "same-program");
  } catch (e) {
    return [(e as Error).message];
  }
  let a: AstNode;
  let b: AstNode;
  try {
    a = parse(before);
  } catch (e) {
    return [`${file}: the ${was} does not parse as a script: ${(e as Error).message}`];
  }
  try {
    b = parse(erased);
  } catch (e) {
    const at = e as { lineNumber?: number; message: string };
    return [`${file}:${at.lineNumber ?? 1}: ${at.message}`];
  }
  const d = firstDifference(a, b, [1, 1]);
  return d ? [`${file}:${d[1]}: the program differs from the ${was} at line ${d[0]}`] : [];
}

/** The .ts files under `root`'s tests/browser/, declaration files aside, relative to `root`. */
function sources(root: string): string[] {
  let found;
  try {
    found = readdirSync(join(root, TESTS), { recursive: true, withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return found
    .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".d.ts"))
    .map((e) => relative(root, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

/**
 * Runs programDifferences on each .ts file under tests/browser/ in the working tree at `root`,
 * against the .js file of its name at the commit `base`, or, for a file that was .ts there
 * already, against that source with its types erased: a later batch must not change the programs
 * of the files converted before it either. A file with neither at `base` is new: it is listed in
 * `added`, not compared, and is no problem.
 * @returns  how many files were compared, the problems, and the new files
 */
export function sameProgramAt(
  root: string,
  base: string,
): { files: number; problems: string[]; added: string[] } {
  const show = (path: string): string | null => {
    try {
      return execFileSync("git", ["show", `${base}:${path}`], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch {
      return null;
    }
  };
  const problems: string[] = [];
  const added: string[] = [];
  let files = 0;
  for (const file of sources(root)) {
    const was = `${file.slice(0, -3)}.js`;
    const after = readFileSync(join(root, file), "utf8");
    const js = show(was);
    if (js !== null) {
      files++;
      problems.push(...programDifferences(js, after, file));
      continue;
    }
    const ts = show(file);
    if (ts === null) {
      added.push(file);
      continue;
    }
    files++;
    if (ts === after) continue;
    let erased: string;
    try {
      erased = stripTypes(ts, file, undefined, "same-program");
    } catch (e) {
      problems.push(`${file} at ${base}: ${(e as Error).message}`);
      continue;
    }
    problems.push(...programDifferences(erased, after, file, ".ts"));
  }
  return { files, problems, added };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const [base] = process.argv.slice(2);
  if (base) {
    const { files, problems, added } = sameProgramAt(root, base);
    for (const p of problems) console.error(p);
    for (const a of added) console.log(`same-program: ${a} is new at ${base}, not compared`);
    console.log(`same-program: ${files} TypeScript test file(s) against ${base}`);
    process.exitCode = problems.length ? 1 : 0;
  } else {
    console.error("usage: node tools/mochitest-same-program.ts <base>");
    process.exitCode = 2;
  }
}
