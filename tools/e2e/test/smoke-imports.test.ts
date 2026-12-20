// The macOS smoke jobs (macos.yml's smoke, release.yml's macos-smoke) run e2e.ts and the other
// scripts they name against a dmg's Vimma.app with Node alone: they run no `npm ci`, so the job
// that checks a release installs no third-party code. An import that reaches an npm package
// breaks them at load, as e2e.ts did when it imported sync-browser.ts, which imports amaro
// through sync-core.ts.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { importGraph, specifiers } from "../../test/import-graph.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/** The scripts a workflow's job runs with `node`, read from its steps. */
function jobScripts(workflow: string, job: string): string[] {
  const yml = readFileSync(resolve(root, ".github/workflows", workflow), "utf8");
  const start = yml.indexOf(`\n  ${job}:\n`);
  if (start < 0) throw new Error(`${workflow}: no job ${job}`);
  const next = yml.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/);
  const text = next < 0 ? yml.slice(start) : yml.slice(start, start + 1 + next);
  return [...new Set([...text.matchAll(/\bnode (tools\/\S+\.ts)\b/g)].map((m) => m[1] ?? ""))];
}

describe.each([
  ["macos.yml", "smoke"],
  ["release.yml", "macos-smoke"],
])("%s's %s job", (workflow, job) => {
  const scripts = jobScripts(workflow, job);

  it("runs e2e.ts", () => {
    expect(scripts).toContain("tools/e2e/e2e.ts");
  });

  it("loads only Node's built-in modules, so it needs no npm ci", () => {
    const graph = importGraph(root, scripts, { dynamic: false });
    expect(graph.external.filter((e) => !e.startsWith("node:"))).toEqual([]);
  });

  // A dynamic import runs only where the code reaches it: sync-browser.ts for a linked build
  // (sync-browser.test.ts) is the one allowed to need a package, so a new one is looked at.
  it("reaches a package only through sync-browser.ts's dynamic import", () => {
    const graph = importGraph(root, scripts);
    expect(graph.external.filter((e) => !e.startsWith("node:"))).toEqual([
      "amaro (from tools/sync-core.ts)",
    ]);
  });
});

describe("the import graph", () => {
  it("tells a dynamic import from a static one", () => {
    const text = 'import { a } from "./a.ts";\nconst b = await import("./b.ts");';
    expect(specifiers(text, { dynamic: false })).toEqual(["./a.ts"]);
    expect(specifiers(text)).toEqual(["./a.ts", "./b.ts"]);
  });
});
