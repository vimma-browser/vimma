/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { headFiles, headTypes } from "../gen-mochitest-head.ts";
import { tempDir } from "./temp-dir.ts";

// The shared helpers of tests/browser (head.ts, which the harness loads into every test, and the
// head_*.js and head_*.ts files tests load with loadSubScript) are declared to the type check by
// types/mochitest/head.d.ts, which tsc generates from their types (npm run gen-mochitest-head).
describe("types/mochitest/head.d.ts (#959)", () => {
  it("covers every head file in tests/browser", () => {
    expect(headFiles()).toEqual(
      expect.arrayContaining([
        "tests/browser/head.ts",
        "tests/browser/head_vimma_agent_cli.ts",
        "tests/browser/head_vimma_agent_model.ts",
        "tests/browser/head_vimma_api_record.ts",
        "tests/browser/head_vimma_api_record_probe.ts",
        "tests/browser/head_vimma_apis.ts",
        "tests/browser/head_vimma_aus.ts",
        "tests/browser/head_vimma_control.ts",
        "tests/browser/head_vimma_drop.ts",
        "tests/browser/head_vimma_extension_frames.ts",
        "tests/browser/head_vimma_extensions.ts",
        "tests/browser/head_vimma_grep.ts",
        "tests/browser/head_vimma_setup_chapters.ts",
        "tests/browser/head_vimma_tutor.ts",
        "tests/browser/head_vimma_workspace_desync.ts",
      ]),
    );
    for (const f of headFiles()) expect(f).toMatch(/^tests\/browser\/head(_[a-z_]+)?\.[jt]s$/);
  });

  it("is what the head files declare: run npm run gen-mochitest-head after editing one", async () => {
    const file = readFileSync(new URL("../../types/mochitest/head.d.ts", import.meta.url), "utf8");
    expect(file).toBe(await headTypes());
  }, 60_000);

  // ADR-029, decision 8: a head file converts to head*.ts, and its declarations come from its
  // annotations instead of its JSDoc. A head file stays a script, whose top-level names are
  // global: one that imports or exports is a module, and its helpers would vanish from the tests.
  describe("head files written as .ts (ADR-029)", () => {
    function heads(files: Record<string, string>): string {
      const dir = tempDir("vimma-mochitest-head-");
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
      return dir;
    }

    it("reads head*.ts beside head*.js, but not a declaration file or a test", () => {
      const dir = heads({
        "head.ts": "",
        "head_vimma_a.js": "",
        "head_vimma_b.ts": "",
        "head.d.ts": "",
        "browser_vimma_x.ts": "",
        "file_vimma_y.js": "",
      });
      expect(headFiles(dir)).toEqual([
        "tests/browser/head.ts",
        "tests/browser/head_vimma_a.js",
        "tests/browser/head_vimma_b.ts",
      ]);
    });

    it("declares a .ts head file's helpers from its annotations, beside a .js one's", async () => {
      const dir = heads({
        "head.ts": [
          "type Pair = { a: number; b: string };",
          "function makePair(a: number): Pair {",
          '  return { a, b: "x" };',
          "}",
          "const LIMIT: number = 3;",
          "",
        ].join("\n"),
        "head_vimma_old.js":
          "/** @param {string} s @returns {number} */\nfunction len(s) {\n  return s.length;\n}\n",
      });
      const text = await headTypes(dir);
      expect(text).toContain("// tests/browser/head.ts\n");
      expect(text).toContain("declare function makePair(a: number): Pair;");
      expect(text).toContain("declare const LIMIT: number;");
      expect(text).toContain("// tests/browser/head_vimma_old.js\n");
      expect(text).toContain("declare function len(s: string): number;");
    }, 60_000);

    it("fails on a head file that has become a module", async () => {
      const dir = heads({
        "head.ts": 'import type { T } from "./types.ts";\nfunction f(t: T): T {\n  return t;\n}\n',
        "head_vimma_ok.ts": "function g(): number {\n  return 1;\n}\n",
      });
      await expect(headTypes(dir)).rejects.toThrow(
        "gen-mochitest-head: tests/browser/head.ts is a module (it imports or exports), so its " +
          "helpers would not be global in the tests; a head file names a type as " +
          'import("…").T (ADR-029, decision 7)',
      );
    }, 60_000);
  });
});
