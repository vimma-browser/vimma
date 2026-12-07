/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isCoreModule } from "../sync-core.ts";
import { anyCount, anys, jsdocTypes } from "./jsdoc-any.ts";
import { tempDir } from "./temp-dir.ts";

// Issue #1225: vimma-core was JavaScript with JSDoc (ADR-025, decision 6), and `tsc --checkJs`
// accepts `any` there, which turns its checks off. The slices of #1225 replace each `any` with
// the real type; this count keeps new ones out, in the types of the modules converted to
// TypeScript too (ADR-027). Every slice is done and none is left: a change
// that needs a new `any` says why in its pull request and raises MAX_ANY.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(ROOT, "packages/vimma-core/src");
/** Third-party code, checked by its own project. */
const VENDOR = join(SRC, "vendor");
/** The `any` types (with a bare `*` or `?`) left in vimma-core's src/ after #1225: none. */
const MAX_ANY = 0;

/** Every module under `dir`, .mjs or .ts (isCoreModule), but vendor/. */
function sources(dir: string, vendor = VENDOR): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return path === vendor ? [] : sources(path, vendor);
      return isCoreModule(e.name) ? [path] : [];
    });
}

describe("vimma-core's any ratchet (#1225)", () => {
  it("counts `*` and `?`, which checkJs reads as any, and each any in a type", () => {
    expect(anyCount("*")).toBe(1);
    expect(anyCount(" ? ")).toBe(1);
    expect(anyCount("Record<string, any> | any[]")).toBe(2);
    expect(anyCount("Array<*>")).toBe(1);
    expect(anyCount("*[] | Map<string, *>")).toBe(2);
    expect(anyCount("* | null")).toBe(1);
    expect(anyCount("(*)")).toBe(1);
    expect(anyCount("x ** 2")).toBe(0);
    expect(anyCount("{ a: string,\n *   b: number }")).toBe(0);
    expect(anyCount("?string")).toBe(0);
    expect(anyCount("string")).toBe(0);
  });

  it("finds the type expressions of JSDoc tags, not prose", () => {
    const src = [
      "/** Takes any key. @param {Record<string, any>} a @returns {{ b: { c: any[] } }} */",
      "/**",
      " * @typedef {{ d: string,",
      " *   e: any }} F  any case",
      " */",
      "const any = 1; // { any }",
    ].join("\n");
    expect(jsdocTypes(src).map((t) => t.replace(/\s+/g, " "))).toEqual([
      "Record<string, any>",
      "{ b: { c: any[] } }",
      "{ d: string, * e: any }",
    ]);
  });

  // #1246: in a module converted to TypeScript the types are syntax, not JSDoc: each `any` in the
  // text sync-core erases counts, and an `any` in code (a comment, a name, a string) does not. In
  // a type, a property or literal named any counts too: an over-count, the safe direction.
  it("counts each any in a TypeScript module's types, and in its JSDoc", () => {
    const dir = tempDir("vimma-any-ratchet-");
    const file = join(dir, "panes.ts");
    writeFileSync(
      file,
      [
        "export function f(a: Record<string, any>, b?: number): unknown {",
        "  const c = a as any;",
        "  const company = 1; // any",
        '  return [c, b, company, "any"];',
        "}",
        "/** @param {any} x */",
        "export const g = (x: string): any[] => [x];",
        "",
      ].join("\n"),
    );
    expect(anys(dir, file)).toEqual([
      "panes.ts: any",
      "panes.ts:1: : Record<string, any> ?: number : unknown",
      "panes.ts:2: as any",
      "panes.ts:7: : string : any[]",
    ]);
  });

  it("reads core's .mjs and .ts modules, not vendor/ or declaration files", () => {
    const dir = tempDir("vimma-any-ratchet-src-");
    for (const sub of ["keys", "panes", "vendor"]) mkdirSync(join(dir, sub));
    for (const f of ["keys/a.mjs", "panes/b.ts", "panes/c.d.ts", "vendor/d.mjs", "e.md"]) {
      writeFileSync(join(dir, f), "");
    }
    expect(sources(dir, join(dir, "vendor")).map((p) => p.slice(dir.length + 1))).toEqual([
      "keys/a.mjs",
      "panes/b.ts",
    ]);
  });

  it("has no any in packages/vimma-core/src/agent, #1225's first slice", () => {
    const found = sources(join(SRC, "agent")).flatMap((p) => anys(ROOT, p));
    expect(found).toEqual([]);
  });

  it(`has at most ${MAX_ANY} any in packages/vimma-core/src`, () => {
    const found = sources(SRC).flatMap((p) => anys(ROOT, p));
    expect(found.length, found.join("\n")).toBeLessThanOrEqual(MAX_ANY);
  });
});
