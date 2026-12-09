/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tree walk: every file the check covers, read once each as UTF-8, and every check run in
// the order its errors are reported.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EXCEPTIONS, LAYERS, RESTRICTED } from "./layers.ts";
import { encodingErrors } from "./encoding.ts";
import { getterNames } from "./hand-ons.ts";
import { eagerCycles, exceptionErrors, folderOf, layerErrors } from "./layer-rules.ts";
import { ADR, type Edge, type Scan, VIMMA } from "./model.ts";
import {
  danglingEdges,
  fileTypeErrors,
  generatedFolderErrors,
  jarErrors,
  jarModules,
  mozBuildErrors,
} from "./packaging.ts";
import { htmlImports } from "./pages.ts";
import { patchErrors } from "./patches.ts";
import { restrictedErrors } from "./restricted.ts";
import { scanModule } from "./scan.ts";
import { coreErrors } from "./vimma-core.ts";
import { isCoreModule, stripTypes } from "../sync-core.ts";
import { isBrowserSource, modulePath } from "../sync-browser.ts";

/**
 * Every module and page of vimma/ that git tracks, relative to vimma/, a module written in
 * TypeScript (`<path>.mts`) included as the file it is (docs/specs/browser-typescript.md).
 */
export function trackedFiles(root: string): string[] {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--", ...["mjs", "mts", "js", "html"].map((ext) => `${VIMMA}*.${ext}`)],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean)
    .map((f) => f.slice(VIMMA.length));
}

/**
 * Every module and page of vimma/ that git tracks, by the path it is named and served by: a
 * TypeScript source `<path>.mts` as `<path>.mjs` (modulePath).
 */
export const trackedModules = (root: string): string[] => trackedFiles(root).map(modulePath);

/**
 * The text the check parses: a TypeScript module's with its types erased as sync-browser erases
 * them, which keeps every line and column, so a problem's line is the .mts file's. It throws on
 * syntax that cannot be erased, naming the file, line and column.
 */
function programText(text: string, file: string): string {
  return isBrowserSource(file) ? stripTypes(text, file, undefined, "layering") : text;
}

/**
 * A module with two sources, `<path>.mjs` and `<path>.mts`: two files for one URL, of which the
 * check and jar.mn would each pick one.
 * @param files  every file git tracks under vimma/, relative to it
 */
export function twinErrors(files: string[]): string[] {
  const all = new Set(files);
  return files
    .filter((f) => isBrowserSource(f) && all.has(modulePath(f)))
    .map((f) => {
      const name = modulePath(f);
      const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
      return `vimma/${f}: ${name} has two sources, ${base(name)} and ${base(f)}; remove one`;
    });
}

/** Encoding problems of the files the tree check has read (readText). */
let encodingProblems: string[] = [];

/** The one way the tree check reads a file: as UTF-8, with its encoding checked. */
function readText(path: string, label: string): string {
  const bytes = readFileSync(path);
  const problems = encodingErrors(bytes, label);
  encodingProblems.push(...problems);
  // A file whose bytes are not what the check reads them as is reported, not parsed: the
  // parser's own error would hide the reason.
  return problems.length ? "" : bytes.toString("utf8");
}

/** Every edge of the tree, and every specifier in it that cannot be read. */
export function treeScan(root: string): Scan {
  // A declaration file holds no module code; fileTypeErrors reports it instead of a parse crash.
  const scans = trackedFiles(root)
    .filter((f) => !f.endsWith(".d.mts"))
    .map((f) => {
      const text = readText(join(root, VIMMA, f), `vimma/${f}`);
      if (f.endsWith(".html")) return htmlImports(text, f);
      let program: string;
      try {
        program = programText(text, f);
      } catch (e) {
        return { edges: [], problems: [(e as Error).message] };
      }
      return scanModule(program, modulePath(f));
    });
  return {
    edges: scans.flatMap((s) => s.edges),
    problems: scans.flatMap((s) => s.problems),
    handOns: scans.flatMap((s) => s.handOns ?? []),
    names: scans.flatMap((s) => s.names ?? []),
  };
}

/** The Firefox patches git tracks under src/, with their text. */
function trackedPatches(root: string): { file: string; text: string }[] {
  return execFileSync("git", ["ls-files", "-z", "--", "src/**/*.patch"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)
    .map((file) => ({ file, text: readText(join(root, file), file) }));
}

/** The files git tracks under a folder of the repository, relative to the repository. */
function gitFiles(root: string, folder: string): string[] {
  return execFileSync("git", ["ls-files", "-z", "--", folder], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
}

/** Everything `npm run layering` checks in the tree at `root`, and the edges it read. */
export function treeErrors(root: string): { edges: Edge[]; errors: string[] } {
  encodingProblems = [];
  const { edges, problems, handOns = [], names = [] } = treeScan(root);
  const data = Object.fromEntries(
    Object.keys(RESTRICTED).map((m) => {
      // The restricted module's own file: `<path>.mjs`, or its TypeScript source `<path>.mts`.
      const ts = `${m.replace(/\.mjs$/, "")}.mts`;
      const file = existsSync(join(root, VIMMA, ts)) ? ts : m;
      const path = join(root, VIMMA, file);
      let names = new Set<string>();
      try {
        if (existsSync(path))
          names = getterNames(programText(readText(path, `vimma/${file}`), file), m);
      } catch {
        // treeScan reports the module's erasure.
      }
      return [m, names];
    }),
  );
  const jar = readText(join(root, VIMMA, "jar.mn"), "vimma/jar.mn");
  const vimmaFiles = gitFiles(root, VIMMA).map((f) => f.slice(VIMMA.length));
  const mozBuild = join(root, VIMMA, "moz.build");
  const core = gitFiles(root, "packages/vimma-core/src/").filter(isCoreModule);
  const errors = [
    ...problems,
    ...fileTypeErrors(vimmaFiles),
    ...twinErrors(vimmaFiles),
    ...generatedFolderErrors(vimmaFiles),
    ...(existsSync(mozBuild) ? mozBuildErrors(readText(mozBuild, "vimma/moz.build")) : []),
    ...core.flatMap((f) => coreErrors(readText(join(root, f), f), f)),
    ...jarErrors(jar, new Set(vimmaFiles)),
    ...danglingEdges(edges, new Set(trackedModules(root)), jarModules(jar)),
    ...exceptionErrors(EXCEPTIONS),
    ...layerErrors(edges, LAYERS, EXCEPTIONS),
    ...restrictedErrors(edges, RESTRICTED, handOns, data, names),
    ...patchErrors(trackedPatches(root), RESTRICTED),
    ...eagerCycles(edges),
    ...missingReadmes(root).map(
      (d) => `vimma/${d}/ has no README.md: say what it owns and what it may import (${ADR})`,
    ),
    // Last, after every read above.
    ...encodingProblems,
  ];
  return { edges, errors };
}

/** Folders of vimma/ that git tracks and that have no README.md. */
export function missingReadmes(root: string): string[] {
  const files = execFileSync("git", ["ls-files", "-z", "--", VIMMA], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)
    .map((f) => f.slice(VIMMA.length));
  const folders = [...new Set(files.filter((f) => f.includes("/")).map(folderOf))].sort();
  return folders.filter((d) => !existsSync(join(root, VIMMA, d, "README.md")));
}
