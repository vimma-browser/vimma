/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Tools for converting vimma-core's modules to TypeScript (#1246,
// docs/adr/027-core-typescript-erased.md, decision 8), and the browser modules
// (docs/adr/028-browser-typescript-erased.md, decision 9). A conversion renames `x.mjs` to `x.ts`
// (core) or `x.mts` (a browser module under src/browser/base/content/vimma/) and moves its types
// from JSDoc into syntax, and must change nothing in the program Firefox loads:
//
//   node tools/core-ts.ts same-program <base>   each core .ts module and each browser .mts module
//                                               against the .mjs of its name at <base>, or the
//                                               TypeScript source when it had converted already:
//                                               the same program once its types are erased, and
//                                               each Stryker comment before the same statement
//   node tools/core-ts.ts fix-imports           rewrite the relative imports that name a core
//                                               module by its old extension, after a rename or a
//                                               merge, in packages/ and tools/
//
// Both go when the last module has converted.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as espree from "espree";
import { isBrowserSource } from "./sync-browser.ts";
import { isCoreModule, stripTypes } from "./sync-core.ts";

const SRC = "packages/vimma-core/src";
const VIMMA = "src/browser/base/content/vimma";

interface AstNode {
  type: string;
  loc?: { start: { line: number }; end: { line: number } };
  range?: [number, number];
  [key: string]: unknown;
}

interface Comment {
  type: "Line" | "Block";
  value: string;
  range: [number, number];
  loc: { end: { line: number } };
}

const isNode = (v: unknown): v is AstNode =>
  typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string";

/** Positions, and what espree attaches to the program besides it, are not the program. */
const NOT_PROGRAM = new Set(["loc", "range", "start", "end", "comments", "tokens"]);

/** The nodes whose `source` is a module specifier, compared without its .mjs or .ts suffix. */
const HAS_SOURCE = new Set([
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportAllDeclaration",
  "ImportExpression",
]);

/** A specifier with its .mjs or .ts suffix as `.*`, so `./x.mjs` and `./x.ts` match and `./x` does not. */
const specifier = (v: unknown) =>
  isNode(v) && v.type === "Literal" && typeof v["value"] === "string"
    ? v["value"].replace(/\.(?:mjs|ts)$/, ".*")
    : v;

function parse(text: string): AstNode & { comments: Comment[] } {
  return espree.parse(text, {
    ecmaVersion: "latest",
    sourceType: "module",
    loc: true,
    range: true,
    comment: true,
  }) as unknown as AstNode & { comments: Comment[] };
}

/**
 * Where two syntax trees first differ, as the line in each, or null when they are the same
 * program: positions and comments aside, and an import of `./x.ts` the same as one of `./x.mjs`.
 */
function firstDifference(a: unknown, b: unknown, at: [number, number]): [number, number] | null {
  if (isNode(a) && isNode(b)) {
    const here: [number, number] = [a.loc?.start.line ?? at[0], b.loc?.start.line ?? at[1]];
    if (a.type !== b.type) return here;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (NOT_PROGRAM.has(key)) continue;
      if (key === "source" && HAS_SOURCE.has(a.type)) {
        const [sa, sb] = [specifier(a[key]), specifier(b[key])];
        if (isNode(sa) || isNode(sb) || sa !== sb) {
          const d = isNode(sa) && isNode(sb) ? firstDifference(sa, sb, here) : here;
          if (d) return d;
        }
        continue;
      }
      const d = firstDifference(a[key], b[key], here);
      if (d) return d;
    }
    return null;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length || i >= b.length) {
        const extraA: unknown = a[i];
        const extraB: unknown = b[i];
        return [
          isNode(extraA) ? (extraA.loc?.start.line ?? at[0]) : at[0],
          isNode(extraB) ? (extraB.loc?.start.line ?? at[1]) : at[1],
        ];
      }
      const d = firstDifference(a[i], b[i], at);
      if (d) return d;
    }
    return null;
  }
  // A regular expression literal's value is a RegExp, compared by its text.
  if (a instanceof RegExp && b instanceof RegExp) return String(a) === String(b) ? null : at;
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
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

/** Each `// Stryker disable` or `restore` comment, with the statement after it. */
interface StrykerComment {
  text: string;
  /** where that statement sits in the tree, as keys from the program */
  path: string;
  /** its line, and how many lines below the comment it starts */
  line: number;
  gap: number;
}

/** The Stryker comments of a parsed module, each with the first node that starts after it. */
function strykerComments(ast: AstNode & { comments: Comment[] }): StrykerComment[] {
  const nodes: { start: number; depth: number; path: string; line: number }[] = [];
  const walk = (value: unknown, path: string, depth: number): void => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}.${i}`, depth));
      return;
    }
    if (!isNode(value)) return;
    if (value.range && value.loc) {
      nodes.push({ start: value.range[0], depth, path, line: value.loc.start.line });
    }
    for (const [key, child] of Object.entries(value)) {
      if (!NOT_PROGRAM.has(key)) walk(child, path ? `${path}.${key}` : key, depth + 1);
    }
  };
  walk(ast, "", 0);
  // The outermost node first among those that start at one offset: the statement, not its head.
  nodes.sort((x, y) => x.start - y.start || x.depth - y.depth);
  return ast.comments
    .filter((c) => /\bStryker\s+(?:disable|restore)\b/.test(c.value))
    .map((c) => {
      const next = nodes.find((n) => n.start >= c.range[1]);
      const text = c.type === "Line" ? `//${c.value}` : `/*${c.value}*/`;
      return {
        text: text.replace(/\s+/g, " ").trim(),
        path: next?.path ?? "",
        line: next?.line ?? 0,
        gap: next ? next.line - c.loc.end.line : 0,
      };
    });
}

/**
 * Whether a TypeScript module, its types erased as sync-core erases them, is the program of the
 * JavaScript module it replaces: the same syntax tree, positions, comments and the extension of
 * import specifiers aside, and each Stryker comment before the same statement at the same
 * distance (`next-line` means the line right below it).
 * @param before  the .mjs module's text, or a .ts module's with its types erased
 * @param after  the .ts module's text
 * @param file  the .ts module's path, for messages
 * @param was  the extension `before` had, for messages
 * @returns  one message per difference; none when the program is the same
 */
export function programDifferences(
  before: string,
  after: string,
  file: string,
  was: ".mjs" | ".ts" | ".mts" = ".mjs",
): string[] {
  let erased: string;
  try {
    erased = stripTypes(after, file);
  } catch (e) {
    return [(e as Error).message];
  }
  const [a, b] = [parse(before), parse(erased)];
  const d = firstDifference(a, b, [1, 1]);
  // A comment's place is a path in the tree, which means the same in both only when the trees are.
  if (d) return [`${file}:${d[1]}: the program differs from the ${was} at line ${d[0]}`];
  const [sa, sb] = [strykerComments(a), strykerComments(b)];
  if (sa.length !== sb.length) {
    return [`${file}: ${sb.length} Stryker comments, where the ${was} has ${sa.length}`];
  }
  const i = sa.findIndex(
    (c, j) =>
      c.text !== sb[j]?.text ||
      c.path !== sb[j]?.path ||
      // Only `next-line` depends on the distance; `disable all` and `restore` cover a range, and
      // a conversion may drop the JSDoc between such a comment and its statement.
      (/\bnext-line\b/.test(c.text) && c.gap !== sb[j]?.gap),
  );
  const [ca, cb] = [sa[i], sb[i]];
  if (!ca || !cb) return [];
  return [
    `${file}: the Stryker comments differ from the ${was}'s: \`${cb.text}\` before line ` +
      `${cb.line} instead of the statement at the ${was}'s line ${ca.line}`,
  ];
}

/** Paths under `dir`, relative to `root` with `/`, of the files `keep` accepts. */
function filesUnder(root: string, dir: string, keep: (name: string) => boolean): string[] {
  if (!existsSync(join(root, dir))) return [];
  const skip = new Set(["node_modules", "target", ".git"]);
  const out: string[] = [];
  const walk = (abs: string) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const p = join(abs, e.name);
      if (e.isDirectory()) {
        if (!skip.has(e.name)) walk(p);
      } else if (keep(e.name)) {
        out.push(relative(root, p).split(sep).join("/"));
      }
    }
  };
  walk(join(root, dir));
  return out.sort();
}

/**
 * Runs programDifferences on each TypeScript module of the package, and each browser module
 * written as .mts (outside core/ and erased/, which sync-core and sync-browser write), in the
 * working tree at `root`, against the .mjs module of the same path at the commit `base`, or, for
 * a module that was TypeScript already there, against that source with its types erased: a later
 * conversion branch must not change those modules' programs either.
 * @returns  how many modules were compared, and the problems
 */
export function sameProgramAt(root: string, base: string): { files: number; problems: string[] } {
  const modules = [
    ...filesUnder(root, SRC, (n) => isCoreModule(n) && n.endsWith(".ts")).filter(
      (p) => !p.startsWith(`${SRC}/vendor/`),
    ),
    ...filesUnder(root, VIMMA, (n) => n.endsWith(".mts")).filter((p) =>
      isBrowserSource(p.slice(VIMMA.length + 1)),
    ),
  ];
  const problems: string[] = [];
  let files = 0;
  for (const file of modules) {
    const was = file.replace(/\.m?ts$/, ".mjs");
    const show = (path: string): string | null => {
      try {
        return execFileSync("git", ["show", `${base}:${path}`], {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch {
        return null;
      }
    };
    const after = readFileSync(join(root, file), "utf8");
    const mjs = show(was);
    if (mjs !== null) {
      files++;
      problems.push(...programDifferences(mjs, after, file));
      continue;
    }
    const ts = show(file);
    if (ts === null) {
      problems.push(`${file}: no ${was} at ${base} to compare with`);
      continue;
    }
    files++;
    if (ts === after) continue;
    let erased: string;
    try {
      erased = stripTypes(ts, file);
    } catch (e) {
      problems.push(`${file} at ${base}: ${(e as Error).message}`);
      continue;
    }
    problems.push(
      ...programDifferences(erased, after, file, file.endsWith(".mts") ? ".mts" : ".ts"),
    );
  }
  return { files, problems };
}

/** A relative module specifier in quotes that ends in .mjs or .ts, as code and JSDoc write it. */
const RELATIVE = /(["'])(\.{1,2}\/[^"'\s]*?)\.(mjs|ts)\1/g;

/**
 * Rewrites, in the modules and tests under packages/ and tools/, each relative specifier that
 * names a core module by an extension it no longer has: `./x.mjs` once `x.ts` exists and `x.mjs`
 * does not, and back. Any quoted relative path counts, not only an import's (core has no other
 * such string; one would reach Firefox rewritten). Only targets inside packages/vimma-core/src are touched; any other path,
 * missing or not, is left as it is.
 * @returns  the files changed, relative to `root`
 */
export function fixImports(root: string): string[] {
  const core = resolve(root, SRC) + sep;
  const changed: string[] = [];
  const files = ["packages", "tools"].flatMap((dir) =>
    filesUnder(root, dir, (n) => /\.(?:m?js|ts|mts)$/.test(n)),
  );
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    const from = dirname(join(root, file));
    const fixed = text.replace(RELATIVE, (whole, quote: string, stem: string, ext: string) => {
      if (existsSync(resolve(from, `${stem}.${ext}`))) return whole;
      const other = ext === "mjs" ? "ts" : "mjs";
      const target = resolve(from, `${stem}.${other}`);
      if (!target.startsWith(core) || !existsSync(target)) return whole;
      return `${quote}${stem}.${other}${quote}`;
    });
    if (fixed !== text) {
      writeFileSync(join(root, file), fixed);
      changed.push(file);
    }
  }
  return changed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const [command, base] = process.argv.slice(2);
  if (command === "same-program" && base) {
    const { files, problems } = sameProgramAt(root, base);
    for (const p of problems) console.error(p);
    console.log(`same-program: ${files} TypeScript module(s) against ${base}`);
    process.exitCode = problems.length ? 1 : 0;
  } else if (command === "fix-imports") {
    const changed = fixImports(root);
    for (const f of changed) console.log(`fix-imports: ${f}`);
    console.log(`fix-imports: ${changed.length} file(s) changed`);
  } else {
    console.error("usage: node tools/core-ts.ts same-program <base> | fix-imports");
    process.exitCode = 2;
  }
}
