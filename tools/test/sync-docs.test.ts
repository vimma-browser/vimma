// docs/specs/agent-help.md, behaviours 1 and 2 and decisions 1 and 2: the build carries the guide
// and docs/limits.md as they are at the commit it is built from, with their heading index,
// written into a git-ignored folder that jar.mn packages.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { GUIDE_FILES, guideIndex } from "../../packages/vimma-core/src/system/guide-index.ts";
import { DOCS_DIR, INDEX_FILE, syncDocs } from "../sync-docs.ts";
import { tempDir } from "./temp-dir.ts";

const REPO = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, REPO), "utf8");

/** A checkout with only what syncDocs reads: docs/guide.md and docs/limits.md. */
function checkout(guide: string, limits = "# Known limits\n\n## Features\nnone\n"): string {
  const root = tempDir("sync-docs-");
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs/guide.md"), guide);
  writeFileSync(join(root, "docs/limits.md"), limits);
  return root;
}

describe("sync-docs", () => {
  test("copies the two documents and writes their index beside them", () => {
    const guide = "# Guide\n\n## Tabs\ntext\n";
    const root = checkout(guide);
    const written = syncDocs(root);
    const out = join(root, DOCS_DIR);
    expect(written.map((f) => f.slice(out.length + 1)).sort()).toEqual([
      "guide-index.json",
      "guide.md",
      "limits.md",
    ]);
    expect(readFileSync(join(out, "guide.md"), "utf8")).toBe(guide);
    const index = JSON.parse(readFileSync(join(out, INDEX_FILE), "utf8"));
    expect(index).toEqual(
      guideIndex([
        { file: "guide.md", text: guide },
        { file: "limits.md", text: readFileSync(join(root, "docs/limits.md"), "utf8") },
      ]),
    );
    expect(index.sections.map((s: { anchor: string }) => s.anchor)).toEqual([
      "guide",
      "tabs",
      "known-limits",
      "features",
    ]);
  });

  test("a second run with the same documents writes nothing", () => {
    const root = checkout("# Guide\n");
    syncDocs(root);
    const file = join(root, DOCS_DIR, "guide.md");
    const before = statSync(file).mtimeMs;
    expect(syncDocs(root)).toEqual([]);
    expect(statSync(file).mtimeMs).toBe(before);
  });

  test("fails, and writes nothing, when two headings of one file share an anchor", () => {
    const root = checkout("# Guide\n## Tabs\n## Tabs\n");
    expect(() => syncDocs(root)).toThrow(/guide\.md: the headings on lines 2 and 3 share/);
    expect(() => statSync(join(root, DOCS_DIR))).toThrow();
  });

  test("the repository's own documents index without an error", () => {
    const index = guideIndex(GUIDE_FILES.map((file) => ({ file, text: read(`docs/${file}`) })));
    expect(index.sections.length).toBeGreaterThan(150);
  });

  test("jar.mn packages the copies under their own paths, and git ignores them", () => {
    const jar = read("src/browser/base/content/vimma/jar.mn");
    for (const file of [...GUIDE_FILES, INDEX_FILE]) {
      expect(jar).toMatch(
        new RegExp(
          `^ +content/browser/vimma/docs/${file.replace(".", "\\.")} +\\(docs/${file.replace(".", "\\.")}\\)$`,
          "m",
        ),
      );
    }
    expect(read(".gitignore").split("\n")).toContain(`${DOCS_DIR}/`);
  });

  test("npm run import and the launch scripts' sync both run it", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    expect(scripts.import).toMatch(/npm run sync-browser && npm run sync-docs &&/);
    expect(scripts["sync-docs"]).toBe("node tools/sync-docs.ts");
    expect(read("tools/sync-browser.ts")).toMatch(/syncDocs\(root\);/);
  });
});
