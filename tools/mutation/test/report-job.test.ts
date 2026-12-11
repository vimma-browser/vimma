import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * mutation.yml's report job runs merge.ts and report.ts from a sparse checkout and installs no
 * npm package, so that the step holding nothing but repository code stays small and the job with
 * the issues token runs no third-party code. An import that reaches a package, or a file outside
 * the sparse checkout, breaks that job only after every shard has run (as it did when shard.ts
 * imported sync-core.ts, which imports amaro).
 */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const REPORT_SCRIPTS = ["tools/mutation/merge.ts", "tools/mutation/report.ts"];

/** The report job's `sparse-checkout` folder, read from the workflow. */
function sparseFolder(): string {
  const yml = readFileSync(resolve(root, ".github/workflows/mutation.yml"), "utf8");
  const report = yml.slice(yml.indexOf("\n  report:"));
  const folder = /sparse-checkout:\s*(\S+)/.exec(report)?.[1];
  if (!folder) throw new Error("mutation.yml: no sparse-checkout in the report job");
  return folder;
}

/**
 * Whether git's cone mode checks out `path`: anything under the folder, and the files directly
 * in the folder's parents (the repository's root included).
 */
function inCone(path: string, folder: string): boolean {
  if (path.startsWith(`${folder}/`)) return true;
  const parent = posix.dirname(path);
  return parent === "." || folder === parent || folder.startsWith(`${parent}/`);
}

const SPECIFIER =
  /(?:^|\n)\s*(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** Every module specifier `text` imports or re-exports, static or dynamic. */
const specifiers = (text: string): string[] =>
  [...text.matchAll(SPECIFIER)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");

/** The repository files the scripts reach through relative imports, and every other specifier. */
function importGraph(entries: readonly string[]) {
  const files = new Set<string>();
  const external = new Set<string>();
  const queue = [...entries];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of specifiers(readFileSync(resolve(root, file), "utf8"))) {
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

describe("the mutation report job's scripts", () => {
  const graph = importGraph(REPORT_SCRIPTS);

  it("import only Node's built-in modules, so the job needs no npm ci", () => {
    expect(graph.external.filter((e) => !e.startsWith("node:"))).toEqual([]);
  });

  it("import only files the job's sparse checkout holds", () => {
    const folder = sparseFolder();
    expect(graph.files.filter((f) => !inCone(f, folder))).toEqual([]);
  });

  it("follow imports through the files they reach", () => {
    expect(graph.files).toContain("tools/mutation/shard.ts");
    expect(specifiers('import { a } from "x";\nexport * from "./y.ts";\nimport "z";')).toEqual([
      "x",
      "./y.ts",
      "z",
    ]);
  });
});
