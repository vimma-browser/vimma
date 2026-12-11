/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The import graph of a script: the repository files it reaches through relative imports, and
// every other module it names. Tests use it to keep a script a CI job runs without `npm ci` free
// of npm packages (mutation.yml's report job, the macOS smoke jobs). It reads literal `import`
// and `export … from` specifiers only: a `require()` or a computed `import()` goes unseen.
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

const STATIC =
  /(?:^|\n)\s*(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']/g;
const DYNAMIC = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/**
 * Every module specifier `text` imports or re-exports; with `dynamic`, its `import("…")` calls
 * too. A dynamic import loads only when the code reaches it, so a graph without them is what
 * loading the script needs.
 */
export function specifiers(text: string, { dynamic = true } = {}): string[] {
  const found = [...text.matchAll(STATIC)].map((m) => m[1] ?? m[2] ?? "");
  if (dynamic) found.push(...[...text.matchAll(DYNAMIC)].map((m) => m[1] ?? ""));
  return found;
}

/**
 * The repository files `entries` reach through relative imports, and every other specifier with
 * the file that names it.
 * @param root  the repository
 * @param entries  scripts, relative to `root`
 */
export function importGraph(
  root: string,
  entries: readonly string[],
  { dynamic = true } = {},
): { files: string[]; external: string[] } {
  const files = new Set<string>();
  const external = new Set<string>();
  const queue = [...entries];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of specifiers(readFileSync(resolve(root, file), "utf8"), { dynamic })) {
      if (!spec.startsWith(".")) {
        external.add(`${spec} (from ${file})`);
        continue;
      }
      const target = resolve(root, dirname(file), spec);
      if (!existsSync(target)) throw new Error(`${file}: ${spec} does not exist`);
      queue.push(relative(root, target).split(sep).join("/"));
    }
  }
  return { files: [...files].sort(), external: [...external].sort() };
}
