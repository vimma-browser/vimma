/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tools/sync-tests.ts erases the mochitests written as .ts into real .js files in the engine's
// test folder, in place of the links Surfer makes (docs/adr/029-mochitests-typescript-erased.md,
// decisions 2 to 4).
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { syncTests } from "../sync-tests.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * A checkout's two folders: `tests`, the repository's tests/browser/, and `engine`, the engine's
 * copy of it, each with these files; a value `{ link }` makes a link to that path instead.
 */
function folders(
  tests: Record<string, string>,
  engine: Record<string, string | { link: string }> = {},
): { root: string; tests: string; engine: string } {
  const root = tempDir("vimma-sync-tests-");
  const dirs = { tests: join(root, "tests/browser"), engine: join(root, "engine/tests/browser") };
  mkdirSync(dirs.tests, { recursive: true });
  mkdirSync(dirs.engine, { recursive: true });
  for (const [path, text] of Object.entries(tests)) {
    mkdirSync(dirname(join(dirs.tests, path)), { recursive: true });
    writeFileSync(join(dirs.tests, path), text);
  }
  for (const [path, entry] of Object.entries(engine)) {
    mkdirSync(dirname(join(dirs.engine, path)), { recursive: true });
    if (typeof entry === "string") writeFileSync(join(dirs.engine, path), entry);
    else symlinkSync(entry.link, join(dirs.engine, path));
  }
  return { root, ...dirs };
}

/** The entries of `dir`, sorted, each marked as a file, a link or a folder. */
function entries(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .map((e) => `${e.name} ${e.isSymbolicLink() ? "link" : e.isFile() ? "file" : "dir"}`)
    .sort();
}

/** The error `run` throws, which must be an Error. */
function thrown(run: () => unknown): Error {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    return e as Error;
  }
  throw new Error("expected a throw");
}

const TEST = [
  '"use strict";',
  "",
  "add_task(async function test_size(): Promise<void> {",
  "  const tab: { n: number } = { n: 2 };",
  "  is(tab.n as number, 2, 'marker');",
  "});",
  "",
].join("\n");

describe("sync-tests", () => {
  it("erases each .ts into a real .js beside Surfer's links, and leaves the links be", () => {
    const f = folders(
      { "browser_vimma_size.ts": TEST, "browser_vimma_other.js": "ok();\n" },
      { "browser_vimma_other.js": { link: "../../../tests/browser/browser_vimma_other.js" } },
    );
    const result = syncTests(f.tests, f.engine);
    expect(result).toEqual({ written: ["browser_vimma_size.js"], removed: [], relinked: [] });
    const out = readFileSync(join(f.engine, "browser_vimma_size.js"), "utf8");
    expect(out).not.toMatch(/Promise<void>|: \{|as number/);
    expect(out).toContain("add_task(async function test_size()");
    expect(entries(f.engine)).toEqual([
      "browser_vimma_other.js link",
      "browser_vimma_size.js file",
    ]);
    expect(readlinkSync(join(f.engine, "browser_vimma_other.js"))).toBe(
      "../../../tests/browser/browser_vimma_other.js",
    );
  });

  it("keeps every line and column, so a reported line is the .ts file's line", () => {
    const f = folders({ "head_vimma_size.ts": TEST });
    syncTests(f.tests, f.engine);
    const out = readFileSync(join(f.engine, "head_vimma_size.js"), "utf8");
    expect(out.length).toBe(TEST.length);
    const src = TEST.split("\n");
    const lines = out.split("\n");
    expect(lines.length).toBe(src.length);
    expect(lines[4]?.indexOf("'marker'")).toBe(src[4]?.indexOf("'marker'"));
  });

  it("replaces a link with the erased file, never writing through it", () => {
    const f = folders({ "browser_vimma_size.ts": TEST });
    const target = join(f.root, "elsewhere/browser_vimma_size.js");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "original();\n");
    symlinkSync(target, join(f.engine, "browser_vimma_size.js"));
    syncTests(f.tests, f.engine);
    expect(lstatSync(join(f.engine, "browser_vimma_size.js")).isFile()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("original();\n");
    expect(readFileSync(join(f.engine, "browser_vimma_size.js"), "utf8")).toContain("test_size");
  });

  it("removes a real .js with no .ts source and a dangling link; relinks a .js source", () => {
    const f = folders(
      { "browser_vimma_back.js": "back();\n" },
      {
        "browser_vimma_gone.js": "erased earlier();\n",
        "browser_vimma_moved.js": { link: "../../../tests/browser/browser_vimma_moved.js" },
        // A test converted back to .js: its erased file must not shadow the source.
        "browser_vimma_back.js": "erased earlier();\n",
        "file_vimma_page.html": "<p>kept</p>\n",
      },
    );
    const result = syncTests(f.tests, f.engine);
    expect(result).toEqual({
      written: [],
      removed: ["browser_vimma_gone.js", "browser_vimma_moved.js"],
      relinked: ["browser_vimma_back.js"],
    });
    expect(entries(f.engine)).toEqual(["browser_vimma_back.js link", "file_vimma_page.html file"]);
    expect(readFileSync(join(f.engine, "browser_vimma_back.js"), "utf8")).toBe("back();\n");
  });

  it("links a source file that has no entry in the engine, as `surfer import` would", () => {
    // A commit in between that lacked the file removed its link as dangling; back on a commit
    // that has it, the harness would find no test there (#2443).
    const f = folders({
      "browser_vimma_back.js": "back();\n",
      "file_vimma_page.html": "<p>p</p>\n",
    });
    const result = syncTests(f.tests, f.engine);
    expect(result).toEqual({
      written: [],
      removed: [],
      relinked: ["browser_vimma_back.js", "file_vimma_page.html"],
    });
    expect(entries(f.engine)).toEqual(["browser_vimma_back.js link", "file_vimma_page.html link"]);
    expect(readlinkSync(join(f.engine, "browser_vimma_back.js"))).toBe(
      join(f.tests, "browser_vimma_back.js"),
    );
    expect(readFileSync(join(f.engine, "file_vimma_page.html"), "utf8")).toBe("<p>p</p>\n");
  });

  it("re-points a link that leads elsewhere, and replaces a real file over a source", () => {
    const f = folders(
      { "browser_vimma_a.js": "a();\n", "file_vimma_page.html": "<p>new</p>\n" },
      { "file_vimma_page.html": "<p>stale copy</p>\n" },
    );
    const other = join(f.root, "other-checkout/browser_vimma_a.js");
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, "another checkout's a();\n");
    symlinkSync(other, join(f.engine, "browser_vimma_a.js"));
    const result = syncTests(f.tests, f.engine);
    expect(result.relinked).toEqual(["browser_vimma_a.js", "file_vimma_page.html"]);
    expect(readFileSync(join(f.engine, "browser_vimma_a.js"), "utf8")).toBe("a();\n");
    expect(readFileSync(join(f.engine, "file_vimma_page.html"), "utf8")).toBe("<p>new</p>\n");
    expect(readFileSync(other, "utf8")).toBe("another checkout's a();\n");
  });

  it("follows a test through checkouts: .js, .ts, removed, .js again, with no import", () => {
    const f = folders(
      { "browser_vimma_t.js": "js();\n" },
      { "browser_vimma_t.js": { link: "../../../tests/browser/browser_vimma_t.js" } },
    );
    const js = join(f.tests, "browser_vimma_t.js");
    const ts = join(f.tests, "browser_vimma_t.ts");
    const at = join(f.engine, "browser_vimma_t.js");
    const checkout = (files: { js?: boolean; ts?: boolean }) => {
      rmSync(js, { force: true });
      rmSync(ts, { force: true });
      if (files.js) writeFileSync(js, "js();\n");
      if (files.ts) writeFileSync(ts, TEST);
      syncTests(f.tests, f.engine);
    };
    checkout({ ts: true });
    expect(entries(f.engine)).toEqual(["browser_vimma_t.js file"]);
    expect(readFileSync(at, "utf8")).toContain("test_size");
    checkout({ js: true });
    expect(entries(f.engine)).toEqual(["browser_vimma_t.js link"]);
    expect(readFileSync(at, "utf8")).toBe("js();\n");
    checkout({});
    expect(entries(f.engine)).toEqual([]);
    checkout({ js: true });
    expect(entries(f.engine)).toEqual(["browser_vimma_t.js link"]);
    expect(readFileSync(at, "utf8")).toBe("js();\n");
    checkout({ ts: true });
    checkout({});
    checkout({ ts: true });
    expect(entries(f.engine)).toEqual(["browser_vimma_t.js file"]);
  });

  it("names a file it cannot link, and still links and erases the others", () => {
    const f = folders({
      "file_vimma_page.html": "<p>p</p>\n",
      "browser_vimma_a.js": "a();\n",
      "browser_vimma_size.ts": TEST,
    });
    mkdirSync(join(f.engine, "file_vimma_page.html"));
    const e = thrown(() => syncTests(f.tests, f.engine));
    expect(e.message).toBe(
      `sync-tests: file_vimma_page.html: ${join(f.engine, "file_vimma_page.html")} is a folder; ` +
        "run `npm run import`",
    );
    expect(entries(f.engine)).toEqual([
      "browser_vimma_a.js link",
      "browser_vimma_size.js file",
      "file_vimma_page.html dir",
    ]);
  });

  it("does nothing with no .ts source", () => {
    const f = folders(
      { "browser_vimma_a.js": "a();\n" },
      { "browser_vimma_a.js": { link: "../../../tests/browser/browser_vimma_a.js" } },
    );
    expect(syncTests(f.tests, f.engine)).toEqual({ written: [], removed: [], relinked: [] });
    expect(entries(f.engine)).toEqual(["browser_vimma_a.js link"]);
  });

  it("writes an unchanged erased file only once", () => {
    const f = folders({ "browser_vimma_size.ts": TEST });
    expect(syncTests(f.tests, f.engine).written).toEqual(["browser_vimma_size.js"]);
    expect(syncTests(f.tests, f.engine).written).toEqual([]);
  });

  it("refuses a .ts with a .js twin in tests/browser, and writes nothing", () => {
    const f = folders({ "browser_vimma_size.ts": TEST, "browser_vimma_size.js": "old();\n" });
    const e = thrown(() => syncTests(f.tests, f.engine));
    expect(e.message).toBe(
      "sync-tests: browser_vimma_size.ts and browser_vimma_size.js are both in tests/browser/, " +
        "and both would load as browser_vimma_size.js; remove the .js",
    );
    expect(entries(f.engine)).toEqual([]);
  });

  it("refuses an import left in a head file, which would load as a syntax error", () => {
    const head = [
      'import type { Tab } from "./tab.mjs";',
      'import { open } from "chrome://browser/content/vimma/core/open.mjs";',
      "function helper(t: Tab) { return open(t); }",
      "",
    ].join("\n");
    const f = folders({ "head_vimma_x.ts": head });
    const e = thrown(() => syncTests(f.tests, f.engine));
    expect(e.message).toBe(
      "sync-tests: head_vimma_x.ts:2:1: Cannot use import statement outside a module; a test " +
        "or head file loads as a script, so it cannot import or export " +
        "(ChromeUtils.importESModule loads a module)",
    );
    expect(existsSync(join(f.engine, "head_vimma_x.js"))).toBe(false);
  });

  it("refuses an export too", () => {
    const f = folders({ "head_vimma_x.ts": "const a = 1;\nexport function b(): number {}\n" });
    expect(thrown(() => syncTests(f.tests, f.engine)).message).toMatch(
      /^sync-tests: head_vimma_x\.ts:2:1: Unexpected token 'export'; a test or head file loads as a script/,
    );
  });

  it("a failed erasure removes that file's earlier copy and still writes the others", () => {
    const f = folders(
      {
        "browser_vimma_bad.ts": "const a = 1;\nenum Kind { A }\n",
        "browser_vimma_good.ts": TEST,
      },
      { "browser_vimma_bad.js": "an earlier run's copy();\n" },
    );
    const e = thrown(() => syncTests(f.tests, f.engine));
    expect(e.message).toMatch(/^sync-tests: browser_vimma_bad\.ts:2:1: /);
    expect(e.message).toContain("TypeScript enum declarations are not supported in type stripping");
    expect(entries(f.engine)).toEqual(["browser_vimma_good.js file"]);
  });

  it("refuses an engine folder that is a link, which would write into its target", () => {
    const f = folders({ "browser_vimma_size.ts": TEST });
    const linked = join(f.root, "engine/linked");
    symlinkSync(f.tests, linked);
    const e = thrown(() => syncTests(f.tests, linked));
    expect(e.message).toBe(
      `sync-tests: ${linked} is not a folder of its own (a link or a file), so nothing is ` +
        "written; run `npm run import`",
    );
    expect(readdirSync(f.tests)).toEqual(["browser_vimma_size.ts"]);
  });

  it("reports a syntax error with the line and column of the .ts source", () => {
    const f = folders({ "browser_vimma_x.ts": "let a: number = 1;\n  let a = 2;\n" });
    expect(thrown(() => syncTests(f.tests, f.engine)).message).toBe(
      "sync-tests: browser_vimma_x.ts:2:7: Identifier 'a' has already been declared",
    );
  });

  it("refuses an engine folder that leads into tests/ through a link above it", () => {
    const f = folders({ "browser_vimma_size.ts": TEST, "browser_vimma_a.js": "a();\n" });
    const engineParent = join(f.root, "engine2");
    mkdirSync(engineParent);
    symlinkSync(join(f.root, "tests"), join(engineParent, "tests"));
    const engine = join(engineParent, "tests/browser");
    const e = thrown(() => syncTests(f.tests, engine));
    expect(e.message).toBe(
      `sync-tests: ${engine} is tests/browser/ itself, or inside it, through a link, so nothing ` +
        "is written; run `npm run import`",
    );
    expect(entries(f.tests)).toEqual(["browser_vimma_a.js file", "browser_vimma_size.ts file"]);
    expect(readFileSync(join(f.tests, "browser_vimma_a.js"), "utf8")).toBe("a();\n");
  });

  it("does nothing before an import has made the engine folder", () => {
    const f = folders({ "browser_vimma_size.ts": TEST });
    const missing = join(f.root, "engine/none/browser");
    expect(syncTests(f.tests, missing)).toEqual({ written: [], removed: [], relinked: [] });
    expect(existsSync(missing)).toBe(false);
  });

  it("removes a temporary file an interrupted run left", () => {
    const f = folders(
      { "browser_vimma_size.ts": TEST },
      { ".browser_vimma_size.js.4242.tmp": "half", ".browser_vimma_a.js.17.link": "x" },
    );
    const result = syncTests(f.tests, f.engine);
    expect(result.removed).toEqual([
      ".browser_vimma_a.js.17.link",
      ".browser_vimma_size.js.4242.tmp",
    ]);
    expect(readdirSync(f.engine)).toEqual(["browser_vimma_size.js"]);
  });

  it("leaves no temporary file behind", () => {
    const f = folders({ "browser_vimma_size.ts": TEST, "head.ts": "var x: number = 1;\n" });
    syncTests(f.tests, f.engine);
    expect(readdirSync(f.engine).sort()).toEqual(["browser_vimma_size.js", "head.js"]);
  });
});
