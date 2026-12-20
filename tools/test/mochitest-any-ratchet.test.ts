/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { anys } from "./jsdoc-any.ts";
import { tempDir } from "./temp-dir.ts";

// Issue #1243: the browser mochitests are type-checked JavaScript (tests/tsconfig.json), and an
// `any` in a test hides what it hides in product code: a renamed result field or a wrong argument
// shape type-checks and only fails, or silently passes, at run time. Each has its real type now,
// the control client's replies included; this count keeps new ones out. A change that needs a
// new `any` says why in its pull request and raises MAX_ANY. A test or head file written as .ts
// (ADR-029) counts each `any` in its types too, as vimma-core's ratchet does.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TESTS = join(ROOT, "tests/browser");
/** The `any` types (with a bare `*` or `?`) left in tests/browser after #1243: none. */
const MAX_ANY = 0;

/**
 * The mochitests and their head files, .js or .ts but not a declaration file, and their .sjs
 * handlers (tsc checks the .js and .ts, tools/sjs-typecheck.ts the handlers).
 */
function sources(dir: string = TESTS): string[] {
  return readdirSync(dir)
    .filter((name) => /\.(?:s?js|ts)$/.test(name) && !name.endsWith(".d.ts"))
    .sort()
    .map((name) => join(dir, name));
}

describe("the browser mochitests' any ratchet (#1243)", () => {
  it("counts each any in a test or head file written as .ts, and in a .js one's JSDoc", () => {
    const dir = tempDir("vimma-mochitest-any-");
    const files: Record<string, string> = {
      "browser_vimma_x.ts": [
        "add_task(async function test_x() {",
        "  const reply = (await send()) as any;",
        "  const many: Record<string, any> = {}; // any",
        '  Assert.ok(reply && many, "any");',
        "});",
        "",
      ].join("\n"),
      "head_vimma_y.ts": "function y(a: unknown): number {\n  return a as number;\n}\n",
      "head.d.ts": "declare function z(a: any): void;\n",
      "browser_vimma_z.js": "/** @param {any} a */\nfunction z(a) {}\n",
      "file_vimma_page.sjs": "/** @param {*} r */\nfunction handleRequest(r) {}\n",
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    expect(sources(dir).flatMap((p) => anys(dir, p))).toEqual([
      "browser_vimma_x.ts:2: as any",
      "browser_vimma_x.ts:3: : Record<string, any>",
      "browser_vimma_z.js: any",
      "file_vimma_page.sjs: *",
    ]);
  });

  it(`has at most ${MAX_ANY} any in tests/browser`, () => {
    const found = sources().flatMap((p) => anys(ROOT, p));
    expect(found.length, found.join("\n")).toBeLessThanOrEqual(MAX_ANY);
  });
});
