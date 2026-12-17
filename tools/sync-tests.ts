/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Erases the mochitests written in TypeScript (docs/adr/029-mochitests-typescript-erased.md).
// The harness loads tests/browser/<name>.js through the link `surfer import` makes for each file
// in engine/browser/base/zen-components/tests/browser/. For a source tests/browser/<name>.ts this
// step writes <name>.js there as a real file, its types replaced with spaces by sync-core's
// stripTypes, so browser.toml, every loadSubScript URL and every reported line and column stay
// as they are (decisions 1, 2 and 5). The erased text is then parsed as a script, because a test
// and a head file load as scripts: a leftover import or export is reported here, with its line,
// instead of as a syntax error in every test that loads the file (decision 4).
//
// It links every other file of tests/browser/ there as Surfer does, so a checkout moved through
// a commit that lacked a file gets its link back without `npm run import`.
//
// `npm run mochitest` runs the step on every run (through syncSources), and `npm run import`
// after `surfer import`, whose links it replaces (decision 6).
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { amaroStrip, lstatOrNull, type Stripper, stripTypes } from "./sync-core.ts";

/** The engine's copy of tests/browser/, relative to the checkout. */
export const ENGINE_TESTS = "engine/browser/base/zen-components/tests/browser";

/** A test or head file written in TypeScript, by its path: `x.ts` that is not `x.d.ts`. */
const isSource = (path: string) => path.endsWith(".ts") && !path.endsWith(".d.ts");

/** `x.ts` -> `x.js`, the name browser.toml and the harness use. */
const jsName = (path: string) => `${path.slice(0, -3)}.js`;

/**
 * The entries under `dir`, relative to it with `/`: each file and link (a link's Dirent is never
 * a directory, so the walk does not follow one). None when `dir` is gone.
 */
function entriesUnder(dir: string) {
  let found;
  try {
    found = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return found
    .filter((e) => !e.isDirectory())
    .map((e) => ({
      path: relative(dir, join(e.parentPath, e.name)).split(sep).join("/"),
      link: e.isSymbolicLink(),
      file: e.isFile(),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Throws with the file, line and column when `text` does not parse as a classic script, the way
 * the harness loads a test and a head file. Node's own parser, compiling without running: no
 * package joins what `npm run import` runs on the release path (tools/deps/release-path.ts).
 */
function checkScript(text: string, file: string): void {
  try {
    new Script(text, { filename: file });
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    // V8 puts the place first in the stack: "<file>:<line>", the line's text, then a caret under
    // the token.
    const [first = "", source = "", caret = ""] = (e.stack ?? "").split("\n");
    const line = first.startsWith(`${file}:`) ? first.slice(file.length + 1) : "";
    const column = caret.indexOf("^");
    const where =
      /^\d+$/.test(line) && column >= 0 && source.length >= column
        ? `${file}:${line}:${column + 1}`
        : /^\d+$/.test(line)
          ? `${file}:${line}`
          : file;
    const hint = /\b(import|export)\b/.test(e.message)
      ? "; a test or head file loads as a script, so it cannot import or export " +
        "(ChromeUtils.importESModule loads a module)"
      : "";
    throw new Error(`sync-tests: ${where}: ${e.message}${hint}`, { cause: e });
  }
}

/** Writes `text` at `dest` through a temporary file and a rename, which replaces a link there. */
function writeReplacing(dest: string, text: string): void {
  const temp = join(dirname(dest), `.${dest.split(sep).at(-1)}.${process.pid}.tmp`);
  try {
    writeFileSync(temp, text, { flag: "wx" });
    renameSync(temp, dest);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

/** Replaces `at` with a link to `target`, through a temporary link and a rename. */
function linkReplacing(at: string, target: string): void {
  const temp = join(dirname(at), `.${at.split(sep).at(-1)}.${process.pid}.link`);
  try {
    symlinkSync(target, temp);
    renameSync(temp, at);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

/** A temporary file or link of writeReplacing or linkReplacing, left by a run that was killed. */
const LEFTOVER = /(^|\/)\.[^/]+\.\d+\.(tmp|link)$/;

/** Whether `inner` is `outer` or a path under it. */
const within = (inner: string, outer: string) =>
  inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);

/** What syncTests changed, relative to the engine's folder. */
export interface SyncTestsResult {
  written: string[];
  removed: string[];
  /**
   * Links made to a file of tests/ that is not a `.ts` source: where none was, where one was
   * dangling or led elsewhere, or where a real file (an erased copy of a test that is JavaScript
   * again) was in its place.
   */
  relinked: string[];
}

/**
 * Makes the engine's test folder hold the erased copy of each `.ts` under `tests`, and nothing
 * left over from an earlier run (decision 3):
 * - each `<path>.ts` is erased to `<path>.js` there as a real file, written only when its text
 *   changed, through a temporary file and a rename, so a link there is replaced and never written
 *   through;
 * - every other file of `tests` gets a link to it, as `surfer import` makes, in place of a missing
 *   entry, a dangling link, a link to another path, or a real file (an erased copy of a test that
 *   is JavaScript again), so switching the checkout between commits needs no import;
 * - a real `.js` file with no source is removed, and so are a link whose target is gone and a
 *   temporary file a killed run left; any other real file is left as it is.
 * An engine folder that is a link, or that leads into `tests` through a link above it, is refused,
 * so the step never writes into the repository. A `.ts` with a `.js` twin in `tests` fails the
 * step before anything is written. A file whose erasure or parse fails loses its copy, so an
 * earlier text cannot stay loadable, and a file that cannot be linked is named; the step then
 * throws with every failure.
 * @param tests  the repository's tests/browser/
 * @param engine  engine/browser/base/zen-components/tests/browser/
 * @param strip  the type stripper; tests pass a faulty one
 */
export function syncTests(
  tests: string,
  engine: string,
  strip: Stripper = amaroStrip,
): SyncTestsResult {
  const own = entriesUnder(tests).filter((e) => e.file);
  const sources = own.map((e) => e.path).filter(isSource);
  const present = new Set(own.map((e) => e.path));
  const twins = sources.filter((s) => present.has(jsName(s)));
  if (twins.length) {
    throw new Error(
      twins
        .map(
          (s) =>
            `sync-tests: ${s} and ${jsName(s)} are both in tests/browser/, and both would load ` +
            `as ${jsName(s)}; remove the .js`,
        )
        .join("\n"),
    );
  }
  const written: string[] = [];
  const removed: string[] = [];
  const relinked: string[] = [];
  const errors: string[] = [];
  const top = lstatOrNull(engine);
  if (top && !top.isDirectory()) {
    throw new Error(
      `sync-tests: ${engine} is not a folder of its own (a link or a file), so nothing is ` +
        "written; run `npm run import`",
    );
  }
  // Before an import there is nothing to replace, and nothing that would run the files.
  if (!top) return { written, removed, relinked };
  // A link above the folder (engine/ or one of its folders) could lead it into tests/ itself,
  // where a write or a relink would replace the sources.
  if (within(realpathSync(engine), realpathSync(tests))) {
    throw new Error(
      `sync-tests: ${engine} is tests/browser/ itself, or inside it, through a link, so nothing ` +
        "is written; run `npm run import`",
    );
  }

  const wanted = new Set<string>();
  for (const source of sources) {
    const dest = jsName(source);
    wanted.add(dest);
    const at = join(engine, dest);
    try {
      const text = stripTypes(
        readFileSync(join(tests, source), "utf8"),
        source,
        strip,
        "sync-tests",
      );
      checkScript(text, source);
      if (lstatOrNull(at)?.isFile() && readFileSync(at, "utf8") === text) continue;
      const parent = lstatOrNull(dirname(at));
      if (!parent?.isDirectory()) {
        throw new Error(
          `sync-tests: ${source}: ${dirname(at)} is not a folder of its own; run \`npm run import\``,
        );
      }
      writeReplacing(at, text);
      written.push(dest);
    } catch (e) {
      // Only a real file or a link is ours to remove; a folder in its place is left for the error.
      const kind = lstatOrNull(at);
      if (kind && !kind.isDirectory()) rmSync(at);
      errors.push((e as Error).message);
    }
  }

  // Every other file of tests/ is linked, as `surfer import` links it, so a checkout switch needs
  // no import: a link removed as dangling on a commit that lacked the file, one that leads into
  // another checkout, and an erased copy of a test that is JavaScript again are all made right.
  for (const path of own.map((e) => e.path).filter((p) => !isSource(p))) {
    wanted.add(path);
    const at = join(engine, path);
    const source = resolve(tests, path);
    const kind = lstatOrNull(at);
    try {
      // realpathSync throws on a source a checkout switch removed meanwhile: reported, as below.
      if (kind?.isSymbolicLink() && existsSync(at) && realpathSync(at) === realpathSync(source)) {
        continue;
      }
      // Surfer would make a missing subfolder; tests/browser/ has none, so an import makes it.
      if (kind?.isDirectory()) throw new Error(`${at} is a folder`);
      const parent = lstatOrNull(dirname(at));
      if (!parent?.isDirectory()) throw new Error(`${dirname(at)} is not a folder of its own`);
      linkReplacing(at, source);
      relinked.push(path);
    } catch (e) {
      errors.push(`sync-tests: ${path}: ${(e as Error).message}; run \`npm run import\``);
    }
  }

  for (const entry of entriesUnder(engine)) {
    if (wanted.has(entry.path)) continue;
    const at = join(engine, entry.path);
    // existsSync follows the link: false is a link whose target is gone.
    if (
      (entry.link && !existsSync(at)) ||
      LEFTOVER.test(entry.path) ||
      (entry.file && entry.path.endsWith(".js"))
    ) {
      rmSync(at);
      removed.push(entry.path);
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  return { written, removed, relinked };
}

/**
 * `node tools/sync-tests.ts` in the checkout at `root`.
 * @returns  as syncTests
 */
export function syncTestsTree(root: string): SyncTestsResult {
  return syncTests(join(root, "tests/browser"), join(root, ENGINE_TESTS));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  try {
    const { written, removed, relinked } = syncTestsTree(root);
    console.log(
      `sync-tests: ${written.length} written -> ${ENGINE_TESTS}/` +
        (removed.length ? `, ${removed.length} removed` : "") +
        (relinked.length ? `, ${relinked.length} linked to their source` : ""),
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
