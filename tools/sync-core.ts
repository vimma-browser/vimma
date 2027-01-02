// Copies packages/vimma-core/src into the chrome tree (git-ignored; see m0-key-capture spec).
//
// The package groups its modules in folders by area (agent/, keys/, workspaces/, …; #937); the
// copy is flat, core/<name>.mjs, so browser code and mochitests import `../core/<name>.mjs` and
// chrome://browser/content/vimma/core/<name>.mjs whichever folder the module lives in, and a move
// inside the package touches nothing under src/ or tests/. That needs module names to be unique
// across folders (coreLayout refuses two of the same name) and each module's relative imports
// rewritten for the flat copy (rewriteSpecifiers); test/sync-core.test.ts checks both, and that
// the copy differs from the package in nothing else. vendor/ keeps its own folder.
//
// A module may be TypeScript, `x.ts` (#1246, docs/adr/027-core-typescript-erased.md). Firefox
// loads only JavaScript, so its types are erased: replaced with spaces (stripTypes), so the copy
// keeps the source's lines and columns and a stack trace points into the .ts file without a source
// map. The erased text lands at core/x.mjs, the name a .mjs module would have, and core/x.d.mts
// re-exports the .ts source, so the browser code's tsc, which reads core/ through its
// `../core/x.mjs` imports, checks against the source's types (a .d.mts wins over the .mjs beside
// it). jar.mn packs core/**/*.mjs: the .d.mts never ships.
import { transformSync } from "amaro";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isCoreModule, isTypeScript } from "./core-modules.ts";

/**
 * Where each file of the package lands in core/: a module at the top, whatever its folder; a
 * vendored file at its own path. Throws on two modules that would land on the same name.
 * @param files  paths relative to packages/vimma-core/src, with `/`
 * @returns  source path -> path in core/
 */
export function coreLayout(files: readonly string[]): Map<string, string> {
  const layout = new Map<string, string>();
  const owner = new Map<string, string>();
  const claim = (to: string, file: string) => {
    const other = owner.get(to);
    if (other !== undefined) {
      throw new Error(`sync-core: ${other} and ${file} both become core/${to}; rename one`);
    }
    owner.set(to, file);
  };
  for (const file of files) {
    const to = file.startsWith("vendor/") ? file : flatName(posix.basename(file));
    claim(to, file);
    // A TypeScript module's types file goes beside it (syncCore), so nothing else may go there.
    if (!file.startsWith("vendor/") && isTypeScript(file)) claim(shimName(to), file);
    layout.set(file, to);
  }
  return layout;
}

export { isCoreModule };

/** The name a module has in core/: `x.ts` becomes `x.mjs`, the name Firefox and jar.mn know. */
const flatName = (name: string) => (isTypeScript(name) ? `${name.slice(0, -3)}.mjs` : name);

/** core/x.d.mts for core/x.mjs: what tsc reads for an import of `./x.mjs`. */
const shimName = (flat: string) => `${flat.slice(0, -4)}.d.mts`;

/** Erases a TypeScript module's types; the one place the stripper is chosen. */
export type Stripper = (text: string) => string;

/**
 * amaro, Node's own type stripper, in strip-only mode: each type becomes spaces, and syntax that
 * cannot be erased (an enum, a parameter property, a namespace with code) throws. Node's
 * `node:module` stripTypeScriptTypes is the same engine, but experimental in Node 22 and 24 (it
 * warns on stderr) and its version follows the contributor's Node; amaro's is locked in
 * package-lock.json. Switching is a change to this function only.
 */
export const amaroStrip: Stripper = (text) => transformSync(text, { mode: "strip-only" }).code;

const LINE_BREAK = /[\n\r\u2028\u2029]/;

/**
 * The offset of the first character where `out` is not `source` with some characters blanked
 * (replaced by a space, line breaks kept), or -1. Strings are compared in UTF-16 units, as amaro
 * blanks them: one space for each unit of a type's text.
 */
function firstUnblanked(source: string, out: string): number {
  const n = Math.min(source.length, out.length);
  const semicolons = new Set<number>();
  for (let i = 0; i < n; i++) {
    const a = source[i] ?? "";
    const b = out[i] ?? "";
    if (b === a || (b === " " && !LINE_BREAK.test(a))) continue;
    if (b === ";" && declarationSemicolon(source, out, i, semicolons)) {
      semicolons.add(i);
      continue;
    }
    return i;
  }
  if (source.length !== out.length) return n;
  // Half of a surrogate pair blanked leaves the other half alone, which is written to disk as
  // U+FFFD: a changed character, not a blank.
  const lone = LONE_SURROGATE.exec(out);
  if (lone && out[lone.index] === source[lone.index] && !LONE_SURROGATE.test(source)) {
    return lone.index;
  }
  return -1;
}

/**
 * The first word of each declaration amaro 2 erases whole in Vimma's code: `import type`,
 * `export type` and `export interface`, a type alias, an interface, a function overload, and a
 * namespace that holds only types.
 */
const DECLARATION =
  /^(?:export|import|type|interface|function|namespace)(?![\p{ID_Continue}$\u200C\u200D])/u;

/**
 * Whether the `;` at `out[i]` is the one amaro 2 writes over the first character of a
 * declaration it erases, so that the statements around it stay apart (`f() {}` and a `(` on the
 * line after the declaration would otherwise run together). It is accepted only in the layout
 * amaro writes it in, read in the source as well as in `out`, so that a stripper cannot make the
 * layout by blanking: the source character is the first letter of a DECLARATION word that opens
 * its line (indentation aside); the rest of that line of `out` is blank; no line break but `\n`
 * comes between it and the line above; and the nearest line above that is neither blank nor a
 * comment is the same in the source and in `out` and ends in `}` (CLOSING_LINE), or is a
 * script's `"use strict";` with nothing but comments above it, or there is none (the top of the
 * module, unless a string statement follows, which the `;` would keep from being a directive);
 * or that line holds only an accepted `;` in the same column (the declaration before, erased the
 * same way). A `;` there is an empty statement where the source already ends one: a word at the
 * start of a line cannot continue an expression that ends in `}`, and the `;` cannot be the body
 * of an `if`, a loop or a label, whose heads do not end in `}`. Any other `;` is a changed
 * character, as before.
 * @param semicolons  the offsets of the `;` accepted so far
 */
function declarationSemicolon(
  source: string,
  out: string,
  i: number,
  semicolons: ReadonlySet<number>,
): boolean {
  const start = out.lastIndexOf("\n", i - 1) + 1;
  const endAt = out.indexOf("\n", i);
  const end = endAt < 0 ? out.length : endAt;
  if (!/^[ \t]*$/.test(source.slice(start, i))) return false;
  if (!DECLARATION.test(source.slice(i, i + 12))) return false;
  if (!/^ *$/.test(out.slice(i + 1, end))) return false;
  const above = codeLineAbove(out, start);
  if (above === undefined) return false;
  // A `\r`, U+2028 or U+2029 ends a line (and a `//` comment) where the scan above sees none.
  if (/[\r\u2028\u2029]/.test(source.slice(above ?? 0, end))) return false;
  if (above === null) {
    return codeLineAbove(source, start) === null && !/["']/.test(nextCode(out, end));
  }
  const text = out.slice(above, out.indexOf("\n", above));
  const code = text.trim();
  if (code === ";") {
    const column = text.indexOf(";");
    return column === i - start && semicolons.has(above + column);
  }
  if (codeLineAbove(source, start) !== above || !source.startsWith(text, above)) return false;
  if (CLOSING_LINE.test(code)) return true;
  return DIRECTIVE.test(code) && codeLineAbove(source, above) === null;
}

/**
 * A line of code that ends in `}` and holds no comment, string or template substitution, so that
 * its `}` is code (`}`, `class Broken extends Error {}`).
 */
const CLOSING_LINE = /^(?!.*(?:\/\/|\/\*|\$\{))[^"'`]*\}$/;

/** A script's `"use strict";`, which a `;` after it leaves a directive. */
const DIRECTIVE = /^(["'])use strict\1;$/;

/**
 * The offset of the nearest line above the line at `start` that is neither blank nor a comment;
 * null when there is none (the top of the module); undefined when a comment's lines cannot be
 * told apart from code (a block comment that shares a line with code, or holds a second `/*`),
 * which refuses the `;`.
 */
function codeLineAbove(text: string, start: number): number | null | undefined {
  let end = start - 1;
  while (end >= 0) {
    const from = text.lastIndexOf("\n", end - 1) + 1;
    const line = text.slice(from, end).trim();
    if (line === "" || line.startsWith("//")) {
      end = from - 1;
      continue;
    }
    if (!line.endsWith("*/")) return from;
    // A block comment: back to the line it opens on, which must hold nothing before it, and
    // nothing may follow its first `*/` or open another `/*` inside it.
    let open = from;
    while (!text.slice(open, end).trimStart().startsWith("/*")) {
      if (open === 0) return undefined;
      open = text.lastIndexOf("\n", open - 2) + 1;
    }
    const comment = text.slice(open, end).trim();
    if (comment.indexOf("*/", 2) !== comment.length - 2 || comment.includes("/*", 2)) {
      return undefined;
    }
    end = open - 1;
  }
  return null;
}

/** The first character of code at or after `from`, past blanks and comments, or "" at the end. */
function nextCode(text: string, from: number): string {
  let j = from;
  while (j < text.length) {
    if (/\s/.test(text[j] ?? "")) j++;
    else if (text.startsWith("//", j)) {
      const rest = text.slice(j).search(/[\n\r\u2028\u2029]/);
      if (rest < 0) return "";
      j += rest;
    } else if (text.startsWith("/*", j)) {
      const close = text.indexOf("*/", j + 2);
      if (close < 0) return "";
      j = close + 2;
    } else return text[j] ?? "";
  }
  return "";
}

/** A surrogate code unit that is not half of a pair (with the u flag, pairs are one character). */
const LONE_SURROGATE = /\p{Cs}/u;

/**
 * A TypeScript module's text with its types erased by `strip`, checked to be the source with some
 * characters replaced by spaces and nothing else: same length, same line breaks, every other
 * character in its place, but for the `;` amaro 2 writes over the first character of a declaration
 * it erases on a line of its own after a `}`, after a script's `"use strict";` or at the top of
 * the module (declarationSemicolon).
 * A fault in the stripper, or a compromised one, can then only remove text, and add at most an
 * empty statement where the source already ends one, never code, to what Firefox loads. A removal
 * can still change the program (a blanked `!`, or comment delimiters blanked so the comment's text
 * runs), so it has to pass the parser and the tests that run the erased copy, as ADR-027 decision
 * 4 says. amaro itself moves or adds text in other layouts, refused here too: a return type on its
 * own line before `=>` (it moves the `)`), and a `;` over a declaration after a line that ends in
 * neither `;` nor `}`, at the top of a function body, before a script's directive, or with code
 * or a comment after its first line.
 * @param file  the module's path, for messages: relative to packages/vimma-core/src, or to vimma/
 *   for a browser module (tools/sync-browser.ts)
 * @param strip  the stripper; tests pass a faulty one
 * @param tool  the step named in messages
 */
export function stripTypes(
  text: string,
  file: string,
  strip: Stripper = amaroStrip,
  tool = "sync-core",
): string {
  let out: string;
  try {
    out = strip(text);
  } catch (e) {
    // amaro's lines count from 1 and its columns from 0.
    const at = e as { startLine?: unknown; startColumn?: unknown; message?: unknown };
    const where =
      typeof at.startLine === "number" && typeof at.startColumn === "number"
        ? `${file}:${at.startLine}:${at.startColumn + 1}`
        : file;
    throw new Error(`${tool}: ${where}: ${String(at.message ?? e)}`, { cause: e });
  }
  const bad = firstUnblanked(text, out);
  if (bad >= 0) {
    const before = text.slice(0, bad);
    const line = before.split("\n").length;
    const column = bad - before.lastIndexOf("\n");
    throw new Error(
      `${tool}: ${file}:${line}:${column}: the erased text is not only blanks over the ` +
        "source (a character was added, changed or moved), so it is not what was reviewed. " +
        "Keep a return type on the line of its `)`, end the line before a type alias with `;`, " +
        "and start a type declaration on its own line, after a statement and not first in a " +
        "function body",
    );
  }
  return out;
}

/**
 * The line of a default export in an erased module, or 0. core/x.d.mts re-exports with
 * `export *`, which leaves a default export out, so tsc would not see it.
 */
function defaultExportLine(text: string): number {
  // `export default …`, and `default` in an export list: `{ a as default }`, `{ default }`.
  for (const m of text.matchAll(/\bexport\s+default\b|\bexport\s*\{[^}]*\bdefault\b/g)) {
    if (!inStringOnLine(text, m.index)) return text.slice(0, m.index).split("\n").length;
  }
  return 0;
}

/**
 * A relative module path where a module is imported: after `from` (an import, an export-from, a
 * JSDoc `@import`), after a bare `import`, or as the argument of `import(` (a dynamic import, or
 * a type in JSDoc). Groups: the text before the quote, the quote, the path.
 */
const IMPORT_SPECIFIER =
  /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.\.?\/[^"'\s]+?\.(?:m?js|ts))\2/g;

/**
 * Any quoted relative path, in any quotes, imported or not: a module, a query string, a data file,
 * a path without an extension.
 */
const QUOTED_PATH = /(["'`])(\.\.?\/[^"'`\n]*)\1/g;

/** A string on one line: its quote, its text, and its closing quote ("" when the line ends first). */
const STRING_ON_LINE = /(["'`])(?:\\.|(?!\1).)*?(\1|$)/g;

/** `import(`, whose argument must be a plain string so that the rewrite can see it. */
const DYNAMIC_IMPORT = /\bimport\s*\(/g;
const PLAIN_ARGUMENT = /^\s*(["'])[^"'`\n]*\1\s*\)/;

/**
 * True when `at` sits inside a string opened earlier on its line.
 */
function inStringOnLine(text: string, at: number) {
  const line = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
  return [...line.matchAll(STRING_ON_LINE)].some((q) => q[2] === "");
}

/**
 * The relative module paths rewriteSpecifiers would rewrite in `text`, in order: the offset of
 * each path's opening quote and the path. Pure and never throws; the rewrite edits exactly these
 * positions and no others, so test/sync-core.test.ts can hold them against a parser's view
 * of where the module's imports are.
 */
export function importPositions(text: string): { offset: number; spec: string }[] {
  const positions: { offset: number; spec: string }[] = [];
  for (const m of text.matchAll(IMPORT_SPECIFIER)) {
    if (!inStringOnLine(text, m.index)) {
      positions.push({ offset: m.index + (m[1] ?? "").length, spec: m[3] ?? "" });
    }
  }
  return positions;
}

/**
 * A module's text with each relative import pointed at the file's place in core/. Only import
 * positions are rewritten, so text that merely looks like a path, in a string or a comment, is
 * never changed: an import's words inside a string opened earlier on the same line are text too.
 * Throws, with the file and line, on what the copy could get wrong: an import of a file the
 * package does not have, a quoted relative path anywhere else (a string, a comment, `new URL`,
 * a data file), and a dynamic import of anything but a plain string. The check and the rewrite
 * use the same set of import positions, so they cannot disagree.
 *
 * Limits: a string is read on its own line, so an apostrophe earlier on an import's line (a
 * comment saying "don't") makes the import look like text and the sync fails, loudly; and a
 * string or template literal that spans lines is not seen from its later lines, so an import's
 * words on such a later line would be taken for an import. No module has either today, and the
 * parser check in test/sync-core.test.ts fails on the second if one ever does.
 * @param file  the module's path relative to packages/vimma-core/src
 * @param layout  from coreLayout
 */
export function rewriteSpecifiers(text: string, file: string, layout: Map<string, string>): string {
  const where = (offset: number) =>
    `sync-core: ${file}:${text.slice(0, offset).split("\n").length}:`;
  for (const m of text.matchAll(DYNAMIC_IMPORT)) {
    if (!PLAIN_ARGUMENT.test(text.slice(m.index + m[0].length))) {
      throw new Error(
        `${where(m.index)} a dynamic import() of something other than a plain string, which ` +
          "the flat copy cannot rewrite",
      );
    }
  }
  /** Offsets of the quotes that open an import's path. */
  const imports = new Set(importPositions(text).map((p) => p.offset));
  for (const m of text.matchAll(QUOTED_PATH)) {
    if (!imports.has(m.index)) {
      throw new Error(
        `${where(m.index)} ${m[0]} is a relative path but not an import; the flat copy would ` +
          "break it, so reword it or import it",
      );
    }
  }
  const from = layout.get(file) ?? file;
  return text.replace(
    IMPORT_SPECIFIER,
    (all: string, before: string, quote: string, spec: string, offset: number) => {
      // Not an import (inside a string): the check above has already refused its path.
      if (!imports.has(offset + before.length)) return all;
      const target = posix.join(posix.dirname(file), spec);
      const to = layout.get(target);
      if (to === undefined) {
        throw new Error(`${where(offset)} "${spec}" names ${target}, not a file of the package`);
      }
      const path = posix.relative(posix.dirname(from), to);
      return `${before}${quote}${path.startsWith(".") ? path : `./${path}`}${quote}`;
    },
  );
}

/**
 * What jar.mn packs (core/**\/*.mjs), from .mjs and .ts modules, plus the vendored .d.mts types so
 * `npm run typecheck` of chrome code that imports theme.mjs or config.mjs sees the same types as
 * packages/ (jar.mn does not pack them). Vendored LICENSE/README stay in packages/ (the .mjs files
 * carry their own licence headers).
 */
const wanted = (path: string) =>
  !/\.test\.(mjs|ts)$/.test(path) && (/\.(mjs|d\.mts)$/.test(path) || isTypeScript(path));

/** The package's files that go into core/, relative to `from`, with `/`, sorted. */
function flatSources(from: string): string[] {
  return readdirSync(from, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(from, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter(wanted)
    .sort();
}

/**
 * The flat copy of the package at `from`, without writing it: each file's path in core/ and its
 * text, a TypeScript module's with its types erased. The promo recorder serves modules from it too.
 * @param from  packages/vimma-core/src
 * @param strip  the type stripper (stripTypes)
 * @returns  path in core/ -> text
 */
export function flatCore(from: string, strip: Stripper = amaroStrip): Map<string, string> {
  const layout = coreLayout(flatSources(from));
  const out = new Map<string, string>();
  for (const [file, dest] of layout) {
    let text = readFileSync(join(from, file), "utf8");
    // Vendored files keep their folder, so their own imports hold; upstream's text stays byte for
    // byte what vendor-smol-toml.ts generated.
    if (file.startsWith("vendor/")) {
      if (isTypeScript(file)) {
        throw new Error(
          `sync-core: ${file}: a TypeScript file under vendor/, which is copied as it is and so ` +
            "would not be erased; vendor the JavaScript build with its .d.mts",
        );
      }
      out.set(dest, text);
      continue;
    }
    if (isTypeScript(file)) {
      // Erased first, so a type-only import is gone before the rewrite, and the rewrite's checks
      // read the program Firefox gets, at the source's lines.
      text = stripTypes(text, file, strip);
      const line = defaultExportLine(text);
      if (line > 0) {
        throw new Error(
          `sync-core: ${file}:${line}: a default export, which core/${shimName(dest)}'s ` +
            "`export *` does not pass on to tsc; export it by name",
        );
      }
    }
    out.set(dest, rewriteSpecifiers(text, file, layout));
  }
  return out;
}

/**
 * The MPL header: the shims are files under src/, and `surfer license-check` refuses any file
 * there without it.
 */
const SHIM_HEADER =
  "/* This Source Code Form is subject to the terms of the Mozilla Public\n" +
  " * License, v. 2.0. If a copy of the MPL was not distributed with this\n" +
  " * file, You can obtain one at http://mozilla.org/MPL/2.0/. */\n";

/**
 * core/x.d.mts for each TypeScript module: the MPL header, then one line that re-exports its
 * source, by a path relative to `to`, so tsc checks the browser code's imports of core/x.mjs
 * against the .ts file's own types.
 * @returns  path in core/ -> text
 */
function shims(from: string, to: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [file, dest] of coreLayout(flatSources(from))) {
    if (file.startsWith("vendor/") || !isTypeScript(file)) continue;
    const source = relative(dirname(join(to, dest)), join(from, file))
      .split(sep)
      .join("/");
    out.set(
      shimName(dest),
      `${SHIM_HEADER}export * from ${JSON.stringify(source.startsWith(".") ? source : `./${source}`)};\n`,
    );
  }
  return out;
}

/**
 * Makes the folder `to` hold exactly `files` (path relative to `to` -> text): writes a file only
 * when its text changed, through a temporary file renamed over it, and removes every other file,
 * every link, each folder left empty, and `to` itself when `files` is empty. A build running from
 * the folder (in a local objdir each chrome file is a link into it) then never reads a missing or
 * half-written module, and an unchanged module keeps its file. A link is never followed, `to`
 * included: it is removed and a folder made in its place.
 * @returns  the files written, relative to `to`
 */
export function writeTree(to: string, files: Map<string, string>): string[] {
  // A link (or a file) where a folder goes is removed itself, never followed: `to` is a
  // git-ignored path, and a link committed there could otherwise point the prune below at any
  // folder on the machine.
  const ownFolder = (dir: string) => {
    const kind = lstatOrNull(dir);
    if (kind && !kind.isDirectory()) rmSync(dir);
    if (!kind || !kind.isDirectory()) mkdirSync(dir);
  };
  /** Removes what `files` does not name under `dir`; true when `dir` is then empty. */
  const prune = (dir: string): boolean => {
    let empty = true;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(to, path).split(sep).join("/");
      // A Dirent of a link is never a directory, so the walk does not follow one.
      if (entry.isDirectory()) {
        if (prune(path)) rmdirSync(path);
        else empty = false;
      } else if (files.has(rel) && entry.isFile()) empty = false;
      else rmSync(path);
    }
    return empty;
  };
  const top = lstatOrNull(to);
  if (top && !top.isDirectory()) rmSync(to);
  else if (top && prune(to) && files.size === 0) rmdirSync(to);
  const written: string[] = [];
  for (const [path, text] of files) {
    const dest = join(to, path);
    if (lstatOrNull(dest)?.isFile() && readFileSync(dest, "utf8") === text) continue;
    let dir = to;
    for (const segment of [
      "",
      ...posix
        .dirname(path)
        .split("/")
        .filter((s) => s !== "."),
    ]) {
      dir = join(dir, segment);
      ownFolder(dir);
    }
    const temp = join(dirname(dest), `.${posix.basename(path)}.${process.pid}.tmp`);
    writeFileSync(temp, text, { flag: "wx" });
    renameSync(temp, dest);
    written.push(path);
  }
  return written;
}

/** The lstat of `path`, or null when nothing is there. */
export function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Replaces `to` with the flat copy of the package at `from`.
 * @param from  packages/vimma-core/src
 * @param to  the chrome tree's core/
 * @param strip  the type stripper (stripTypes)
 * @returns  the files written, relative to `to`
 */
export function syncCore(from: string, to: string, strip: Stripper = amaroStrip): string[] {
  const core = new Map([...flatCore(from, strip), ...shims(from, to)]);
  mkdirSync(dirname(to), { recursive: true });
  writeTree(to, core);
  return [...core.keys()];
}

/**
 * `npm run sync-core` in the checkout at `root`: the copy, then the links `surfer import` made
 * for renamed or removed modules dropped.
 * @returns  the number of entries in core/
 */
export function syncCoreTree(root: string): number {
  const to = join(root, "src/browser/base/content/vimma/core");
  syncCore(join(root, "packages/vimma-core/src"), to);
  const linked = join(root, "engine/browser/base/content/vimma/core");
  if (existsSync(linked)) {
    for (const f of readdirSync(linked)) {
      if (!existsSync(join(to, f))) rmSync(join(linked, f), { recursive: true });
    }
  }
  return readdirSync(to).length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const entries = syncCoreTree(root);
  console.log(
    `sync-core: ${entries} entries -> ${join(root, "src/browser/base/content/vimma/core")}/`,
  );
}
