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
// tree, parsed as a script as the harness loads it, positions and comments aside. The tree's shape
// records grouping, so a regrouping that changes the program is a difference. It also checks that
// each cast types the expression it typed before: a JSDoc cast `/** @type {T} */ (a ?? b)` written
// as `a ?? b as T` casts only `b` and erases to the same program, so the tree alone cannot see it.
// It does not see how a file is loaded, so a batch's pass counts are compared in a lane as well. A
// .ts test with neither at <base> is new, has nothing to compare with, and is listed without
// failing.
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
    range: true,
  }) as unknown as AstNode;
}

/** A cast: the source range of the expression it types (parentheses aside), and its line. */
interface Cast {
  start: number;
  end: number;
  line: number;
}

const lineAt = (text: string, at: number) => text.slice(0, at).split("\n").length;

/** A JSDoc comment with a `@type` or `@satisfies` tag, a cast of the parenthesised expression after it. */
const JSDOC_CAST = /^\*[\s\S]*@(?:type|satisfies)\b/;

/**
 * The JSDoc casts in a script: as TypeScript reads them, a block comment `/** … *\/` with a `@type`
 * or `@satisfies` tag directly before a parenthesised expression casts that expression.
 */
function jsdocCasts(text: string): Cast[] {
  const ast = espree.parse(text, {
    ecmaVersion: "latest",
    sourceType: "script",
    range: true,
    comment: true,
    tokens: true,
  }) as unknown as {
    comments: { type: string; value: string; range: [number, number] }[];
    tokens: { type: string; value: string; range: [number, number] }[];
  };
  const { tokens } = ast;
  const isPunct = (i: number, v: string) =>
    tokens[i]?.type === "Punctuator" && tokens[i].value === v;
  /** The index of the `)` that closes the `(` at token `open`. */
  const closing = (open: number) => {
    let depth = 0;
    for (let i = open; i < tokens.length; i++) {
      if (isPunct(i, "(")) depth++;
      else if (isPunct(i, ")") && --depth === 0) return i;
    }
    return -1;
  };
  const casts: Cast[] = [];
  let t = 0;
  for (const c of ast.comments) {
    if (c.type !== "Block" || !JSDOC_CAST.test(c.value)) continue;
    while ((tokens[t]?.range[0] ?? Infinity) < c.range[1]) t++;
    const paren = tokens[t];
    if (!paren || !isPunct(t, "(") || text.slice(c.range[1], paren.range[0]).trim() !== "") {
      continue;
    }
    let open = t;
    let close = closing(open);
    // `((e))` casts `e`.
    while (isPunct(open + 1, "(") && closing(open + 1) === close - 1) {
      open++;
      close--;
    }
    const first = tokens[open + 1];
    const last = tokens[close - 1];
    if (close < 0 || !first || !last) continue;
    const start = first.range[0];
    casts.push({ start, end: last.range[1], line: lineAt(text, start) });
  }
  return casts;
}

/**
 * Stand-ins for the casts, in the erased text where the cast's syntax was blanked, that a script
 * parser groups as TypeScript groups the cast. They take the place of a TypeScript parser:
 * typescript 7 offers only an unstable API, and another parser would be a new dependency. A cast
 * that is assigned to, `(a as T) = 1`, cannot be placed (a `<` is no target) and is reported.
 * `as` and `satisfies` are left-associative binary operators at the precedence of `<`, and `!` is
 * a postfix at the precedence of a member access.
 */
const AS_MARK = "<__vimma_cast__";
const NONNULL_MARK = ".__vimma_nonnull__";

/**
 * The casts in a TypeScript source (`as`, `satisfies` and the non-null `!`), with ranges in its
 * erased text `erased`, which is `source` with its type syntax blanked.
 */
function syntaxCasts(source: string, erased: string): Cast[] {
  // Each blanked run, and the casts at its start: `b! as T` is a `!` and an `as`.
  const marks: { at: number; mark: string }[] = [];
  for (let i = 0; i < source.length;) {
    if (source[i] === erased[i]) {
      i++;
      continue;
    }
    let end = i;
    while (end < source.length && (source[end] !== erased[end] || /\s/.test(source[end] ?? ""))) {
      end++;
    }
    let at = i;
    for (;;) {
      const rest = source.slice(at, end);
      const word = /^(?:as|satisfies)(?![\w$])/.exec(rest);
      if (word) {
        marks.push({ at, mark: AS_MARK });
        break;
      }
      // A `!` before `:` is a definite assignment, `let x!: T`, not a cast.
      if (rest[0] !== "!" || /^!\s*:/.test(rest)) break;
      marks.push({ at, mark: NONNULL_MARK });
      at += (/^!\s*/.exec(rest) as RegExpExecArray)[0].length;
    }
    i = end;
  }
  let marked = "";
  let from = 0;
  for (const { at, mark } of marks) {
    marked += erased.slice(from, at) + mark;
    from = at;
  }
  marked += erased.slice(from);
  /** A position in `marked` as a position in `erased`. */
  const unmark = (p: number) => {
    let shift = 0;
    for (const { at, mark } of marks) if (at + shift < p) shift += mark.length;
    return p - shift;
  };
  const casts: Cast[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isNode(node)) return;
    const operand =
      node.type === "BinaryExpression" &&
      isNode(node.right) &&
      node.right.type === "Identifier" &&
      node.right.name === AS_MARK.slice(1)
        ? node.left
        : node.type === "MemberExpression" &&
            isNode(node.property) &&
            node.property.type === "Identifier" &&
            node.property.name === NONNULL_MARK.slice(1)
          ? node.object
          : null;
    if (isNode(operand)) {
      const [s, e] = operand.range as [number, number];
      const start = unmark(s);
      let end = unmark(e);
      while (end > start && /\s/.test(erased[end - 1] ?? "")) end--;
      casts.push({ start, end, line: lineAt(erased, start) });
    }
    for (const [key, value] of Object.entries(node)) if (!NOT_PROGRAM.has(key)) visit(value);
  };
  visit(parse(marked));
  return casts;
}

/**
 * The path of each expression in a syntax tree, by its source range. Expressions can share a
 * range, such as an optional chain and its member access, so the outermost one wins, the same in
 * both trees. A statement is no expression: a statement without its `;` has its expression's range.
 */
function pathsByRange(tree: AstNode): Map<string, string> {
  const paths = new Map<string, string>();
  const visit = (node: unknown, path: string) => {
    if (Array.isArray(node)) return node.forEach((n, i) => visit(n, `${path}/${i}`));
    if (!isNode(node)) return;
    const [s, e] = node.range as [number, number];
    const statement = node.type === "Program" || node.type.endsWith("Statement");
    if (!statement && !paths.has(`${s}:${e}`)) paths.set(`${s}:${e}`, path);
    for (const [key, value] of Object.entries(node)) {
      if (!NOT_PROGRAM.has(key)) visit(value, `${path}/${key}`);
    }
  };
  visit(tree, "");
  return paths;
}

/**
 * The casts that type another expression after the conversion. A cast before has moved when no
 * cast after is on its expression, but one is on an expression that holds it or that it holds,
 * not across a function, whose body types values of its own. A cast that goes, such as for an
 * annotation, or one that comes, such as a `!`, is no move unless the other is near: so
 * `x = /** @type {T} *\/ (f(a))` as `x = f(a!)` is one, because `x` no longer has the type `T`.
 */
function movedCasts(
  before: Cast[],
  beforeTree: AstNode,
  after: Cast[],
  afterTree: AstNode,
): { was: Cast; now: Cast }[] {
  const pathsBefore = pathsByRange(beforeTree);
  const pathsAfter = pathsByRange(afterTree);
  const now = after.map((c) => ({ c, path: pathsAfter.get(`${c.start}:${c.end}`) }));
  const nowPaths = new Set(now.map((n) => n.path));
  /** Whether `inner` is an expression inside `outer`, and not inside a function there. */
  const holds = (outer: string, inner: string) =>
    inner.startsWith(`${outer}/`) && !inner.slice(outer.length).includes("/body");
  const moved: { was: Cast; now: Cast }[] = [];
  for (const c of before) {
    const p = pathsBefore.get(`${c.start}:${c.end}`);
    if (p === undefined || nowPaths.has(p)) continue;
    const n = now.find((n) => n.path !== undefined && (holds(p, n.path) || holds(n.path, p)));
    if (n) moved.push({ was: c, now: n.c });
  }
  return moved;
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
 * the program of the source it replaces, with each cast on the expression it typed there: the same
 * syntax tree as a script, positions and comments aside.
 * @param before  the .js file's text, or the .ts file's text at the base
 * @param after  the .ts file's text
 * @param file  the .ts file's path, for messages
 * @param was  the extension `before` has
 * @returns  one message per difference; none when the program and its casts are the same
 */
export function programDifferences(
  before: string,
  after: string,
  file: string,
  was: ".js" | ".ts" = ".js",
): string[] {
  let erased: string;
  let program = before;
  try {
    if (was === ".ts")
      program = stripTypes(before, `${file} at the base`, undefined, "same-program");
    erased = stripTypes(after, file, undefined, "same-program");
  } catch (e) {
    return [(e as Error).message];
  }
  let a: AstNode;
  let b: AstNode;
  try {
    a = parse(program);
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
  if (d) return [`${file}:${d[1]}: the program differs from the ${was} at line ${d[0]}`];
  let castsBefore: Cast[];
  let castsAfter: Cast[];
  try {
    castsBefore = was === ".ts" ? syntaxCasts(before, program) : jsdocCasts(program);
    castsAfter = syntaxCasts(after, erased);
  } catch (e) {
    const at = e as { lineNumber?: number; message: string };
    return [`${file}:${at.lineNumber ?? 1}: the casts cannot be placed: ${at.message}`];
  }
  return movedCasts(castsBefore, a, castsAfter, b).map(
    (m) =>
      `${file}:${m.now.line}: the cast at line ${m.was.line} of the ${was} types another expression here`,
  );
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
    problems.push(...programDifferences(ts, after, file, ".ts"));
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
