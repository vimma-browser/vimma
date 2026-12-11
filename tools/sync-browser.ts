/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Erases the types of the browser modules written in TypeScript (docs/specs/browser-typescript.md,
// #2174). Firefox loads only JavaScript, and loads it through links: Surfer links each file under
// src/ into engine/, and a local objdir links each chrome file into engine/. So a module
// vimma/<path>/<name>.mts is erased, its types replaced with spaces by sync-core's stripTypes
// (one stripper and one blanks-only check for everything Firefox loads, ADR-027 decisions 3 and
// 4), into vimma/erased/<path>/<name>.mjs, a git-ignored folder under src/ that Surfer links and a
// content process may read. jar.mn packages that file under the URL the module always had,
// content/browser/vimma/<path>/<name>.mjs, so no import changes and a stack trace's line and
// column are the .mts file's.
//
// The step runs before anything reads the erased files: `npm run import` (before `surfer import`,
// so the links and the build see them), `npm run typecheck`, and, through syncSources, `npm start`,
// `npm run mochitest` and `npm run e2e`, which also refuse a build older than jar.mn.
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  amaroStrip,
  lstatOrNull,
  type Stripper,
  stripTypes,
  syncCoreTree,
  writeTree,
} from "./sync-core.ts";

/** The chrome tree's Vimma folder, relative to the repository and to engine/. */
export const VIMMA = "src/browser/base/content/vimma";
const ENGINE_VIMMA = "engine/browser/base/content/vimma";

/** The folder the erased modules go to, under vimma/. */
const ERASED = "erased";

/** Paths relative to `dir`, with `/`, of the files under it. */
function filesUnder(dir: string): string[] {
  return readdirIfThere(dir, { recursive: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

/**
 * The entries of `dir`, or none once it is gone. Asked of the listing itself, not of an existence
 * check before it, so a folder removed in between reads as empty rather than throwing.
 */
function readdirIfThere(dir: string, options: { recursive?: boolean } = {}) {
  try {
    return readdirSync(dir, { ...options, withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/**
 * A browser module written in TypeScript, by its path under vimma/: `x.mts` that is not a
 * declaration file, outside core/ (sync-core's) and erased/ (this step's).
 */
export const isBrowserSource = (path: string): boolean =>
  path.endsWith(".mts") &&
  !path.endsWith(".d.mts") &&
  !path.startsWith("core/") &&
  !path.startsWith(`${ERASED}/`);

/**
 * The path a module of vimma/ is named and served by: its own for JavaScript, `<path>.mjs` for a
 * TypeScript source `<path>.mts` (decision 2), so the tools that check modules by name read a
 * converted one under the name its importers, pages and jar.mn line use.
 */
export const modulePath = (source: string): string =>
  isBrowserSource(source) ? `${source.slice(0, -4)}.mjs` : source;

/**
 * The file a module of vimma/ is written in, from the path it is served at: `<path>.mts` once it
 * is TypeScript, else the path itself; both relative to the repository at `root`. For the tests
 * that read a module's text by its path.
 */
export function sourceOf(root: string, path: string): string {
  const ts = path.replace(/\.mjs$/, ".mts");
  return ts !== path && existsSync(join(root, ts)) ? ts : path;
}

/** Where a source's erased copy goes, under vimma/: `host/x.mts` -> `erased/host/x.mjs`. */
export const erasedPath = (source: string): string => `${ERASED}/${source.slice(0, -4)}.mjs`;

/**
 * Makes vimma/erased/ hold exactly the erased copy of each `.mts` module under `vimma`: each
 * written only when its text changed, through a temporary file and a rename, and every other file
 * there removed, with the folder itself once it is empty. With no `.mts` module the step only
 * removes leftovers of earlier runs, so a tree without them is left as it was. A module whose erasure fails (syntax with no erasure, or text that is not the source
 * with blanks) loses its copy, so the text from an earlier run cannot stay loadable; the step then
 * throws with every failure's file, line and column.
 * @param vimma  the chrome tree's vimma/ folder
 * @param strip  the type stripper; tests pass a faulty one
 * @returns  the copies written, relative to erased/
 */
export function syncBrowser(vimma: string, strip: Stripper = amaroStrip): { written: string[] } {
  const out = new Map<string, string>();
  const errors: string[] = [];
  for (const source of filesUnder(vimma).filter(isBrowserSource)) {
    const dest = erasedPath(source).slice(ERASED.length + 1);
    try {
      out.set(
        dest,
        stripTypes(readFileSync(join(vimma, source), "utf8"), source, strip, "sync-browser"),
      );
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  const written = writeTree(join(vimma, ERASED), out);
  if (errors.length) throw new Error(errors.join("\n"));
  return { written };
}

/**
 * Removes each link under `dir` whose target is gone, and each folder that leaves empty: the
 * links `surfer import` made for a module since deleted, renamed or no longer erased, which a
 * local build would otherwise still serve from its own link to them until the next import.
 * @param dir  engine/browser/base/content/vimma
 * @returns  the links removed, relative to `dir`
 */
export function removeDanglingLinks(dir: string): string[] {
  // A link at the top would lead the sweep into whatever it names (src/, say): only a real folder.
  if (!lstatOrNull(dir)?.isDirectory()) return [];
  const removed: string[] = [];
  /** True when `folder` is empty afterwards. */
  const walk = (folder: string): boolean => {
    let empty = true;
    for (const entry of readdirIfThere(folder)) {
      const path = join(folder, entry.name);
      // existsSync follows the link: false is a link whose target is gone.
      if (entry.isSymbolicLink() && !existsSync(path)) {
        rmSync(path, { force: true });
        removed.push(relative(dir, path).split(sep).join("/"));
      } else if (entry.isDirectory()) {
        if (walk(path)) rmSync(path, { recursive: true, force: true });
        else empty = false;
      } else empty = false;
    }
    return empty;
  };
  walk(dir);
  return removed;
}

/** A jar.mn entry that packages a file of vimma/ (a relative source, no pattern). */
const ENTRY = /^\s+content\/browser\/vimma\/(\S+)\s+\(([^/*\s][^*\s]*)\)$/;

/**
 * Where the build at `chrome` (its content/browser/vimma/ folder) is older than `jar`: a link
 * that leads to another file of vimma/ than the one jar.mn names for its URL (a module converted
 * or moved since the build), or a file jar.mn names that the build does not have. A local objdir
 * installs each chrome file as a link (Firefox's fastermake.py), so a link names its source; a
 * copied file says nothing about its source and is not judged.
 * @param jar  jar.mn's text
 * @param chrome  the build's chrome/browser/content/browser/vimma folder
 */
export function staleBuildErrors(jar: string, chrome: string): string[] {
  const stale: string[] = [];
  for (const text of jar.split("\n")) {
    const m = ENTRY.exec(text);
    if (!m) continue;
    const [, url = "", from = ""] = m;
    const built = join(chrome, url);
    let isLink: boolean;
    try {
      isLink = lstatSync(built).isSymbolicLink();
    } catch {
      stale.push(`${built} is not in the build, and jar.mn names ${from}`);
      continue;
    }
    if (!isLink) continue;
    const target = resolve(dirname(built), readlinkSync(built));
    const named = `/browser/base/content/vimma/${from}`;
    if (!target.split(sep).join("/").endsWith(named)) {
      const leads = /\/browser\/base\/content\/vimma\/(.+)$/.exec(target.split(sep).join("/"));
      stale.push(`${built} leads to ${leads?.[1] ?? target}, and jar.mn names ${from}`);
    }
  }
  return stale.map(
    (s) =>
      `sync-browser: the build is older than jar.mn: ${s}. Run \`npm run import\`, then ` +
      "`npx surfer build --ui` (in a lane, `node tools/artifact-build/artifact-build.ts`)",
  );
}

/**
 * The Vimma chrome folder of the build whose binary is `binary`, when the build keeps its chrome
 * files unpacked (an objdir's dist/bin, or a Vimma.app inside one); null for a packaged build,
 * whose chrome is inside omni.ja.
 */
export function builtChromeDir(binary: string): string | null {
  const bin = dirname(binary);
  const tail = "browser/chrome/browser/content/browser/vimma";
  for (const dir of [join(bin, tail), join(bin, "../Resources", tail)]) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

/**
 * What `npm start`, `npm run mochitest` and `npm run e2e` run before they launch a build: sync-core
 * and sync-browser in the checkout at `root`, the dangling links under engine/ removed, then, given
 * the build's binary, the stale-build check. Throws with the message to print.
 * @param root  the checkout
 * @param binary  the binary about to run, when its chrome files can be checked
 */
export function syncSources(root: string, binary?: string): void {
  syncCoreTree(root);
  syncBrowser(join(root, VIMMA));
  removeDanglingLinks(join(root, ENGINE_VIMMA));
  const chrome = binary === undefined ? null : builtChromeDir(binary);
  if (chrome === null) return;
  const errors = staleBuildErrors(readFileSync(join(root, VIMMA, "jar.mn"), "utf8"), chrome);
  if (errors.length) {
    const more = errors.length > 5 ? `\n(and ${errors.length - 5} more)` : "";
    throw new Error(errors.slice(0, 5).join("\n") + more);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  try {
    const { written } = syncBrowser(join(root, VIMMA));
    const removed = removeDanglingLinks(join(root, ENGINE_VIMMA));
    console.log(
      `sync-browser: ${written.length} written -> ${VIMMA}/${ERASED}/` +
        (removed.length ? `, ${removed.length} dangling links removed` : ""),
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
