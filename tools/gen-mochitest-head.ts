/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Regenerates types/mochitest/head.d.ts: the global declarations of tests/browser's shared
// helpers, emitted by tsc from their JSDoc, or from their annotations for a head file written as
// head*.ts (docs/adr/029-mochitests-typescript-erased.md, decision 8). The harness loads head.js
// into every test's scope, and a test loads a head_*.js file into its own with
// Services.scriptloader.loadSubScript, so a test file uses their names without importing them;
// the type check of the tests (tests/tsconfig.json) sees them through this file, and
// tests/tsconfig.head.json checks the head files themselves. Every head file is
// declared to every test, which is wider than a test that loads none of a head_*.js file sees at
// run time: such a test fails on the missing name the first time it runs.
// tools/test/mochitest-head-types.test.ts fails when this file drifts from the head files. A head
// file must stay a script: one that imports or exports is a module, whose names are not global,
// and fails here.
//
//   npm run gen-mochitest-head

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OUT = "types/mochitest/head.d.ts";
const TSC = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));
const TESTS = join(ROOT, "tests/browser");

/** The names of the shared helper files in `dir`, JavaScript or TypeScript, sorted. */
function headNames(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => /^head(_[a-z_]+)?\.[jt]s$/.test(name))
    .sort();
}

/**
 * The shared helper files of tests/browser, sorted, as `tests/browser/<name>`.
 * @param dir  the folder to read; tests pass another
 */
export function headFiles(dir: string = TESTS): string[] {
  return headNames(dir).map((name) => `tests/browser/${name}`);
}

/**
 * The text of types/mochitest/head.d.ts, as the head files declare it now.
 * @param dir  the folder of the head files; tests pass another
 */
export async function headTypes(dir: string = TESTS): Promise<string> {
  const names = headNames(dir);
  // The filesystem's root as tsc's, so that a folder outside the checkout can be read with the
  // checkout's declaration files.
  const top = parse(dir).root;
  const out = mkdtempSync(join(tmpdir(), "vimma-mochitest-head-"));
  try {
    // A script (not a module) declares its top-level names globally, which is how the harness
    // runs a head file. No --checkJs, and --noCheck: the head files are checked in
    // tests/tsconfig.head.json, and the browser modules they import with the root tsconfig.json;
    // this only emits. A browser module written as .mts is always checked otherwise, and this
    // program lacks the module maps (types/*-modules.d.ts) its imports are typed with.
    const tsc = spawnSync(
      process.execPath,
      [
        TSC,
        "--ignoreConfig",
        "--allowJs",
        "--declaration",
        "--emitDeclarationOnly",
        "--noCheck",
        // A head file reaches core's .ts sources through sync-core's core/<name>.d.mts (ADR-027).
        "--allowImportingTsExtensions",
        "--outDir",
        out,
        "--rootDir",
        top,
        "--module",
        "preserve",
        "--moduleDetection",
        "legacy",
        "--target",
        "es2024",
        "--types",
        "",
        "--skipLibCheck",
        "--strict",
        ...names.map((name) => join(dir, name)),
        "types/firefox.d.ts",
        "types/firefox-downloads.d.ts",
        "types/mochitest/harness.d.ts",
        "types/mochitest/firefox.d.ts",
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    if (tsc.status !== 0) throw new Error(`tsc failed:\n${tsc.stdout}${tsc.stderr}`);
    const parts = names.map((name) => {
      const file = `tests/browser/${name}`;
      const emitted = join(out, relative(top, join(dir, name))).replace(/\.[jt]s$/, ".d.ts");
      const dts = readFileSync(emitted, "utf8");
      // tsc writes a module's declarations with `export`, `export {}` for a module that exports
      // nothing, and keeps its imports; a script's have neither.
      if (/^(?:export|import)\b/m.test(dts)) {
        throw new Error(
          `gen-mochitest-head: ${file} is a module (it imports or exports), so its helpers ` +
            "would not be global in the tests; a head file names a type as " +
            'import("…").T (ADR-029, decision 7)',
        );
      }
      return `// ${file}\n\n${dts.trim()}\n`;
    });
    const text =
      "// Generated by tools/gen-mochitest-head.ts from tests/browser's head files: do not edit.\n" +
      "// Run `npm run gen-mochitest-head` after changing one.\n\n" +
      parts.join("\n");
    const config = (await resolveConfig(join(ROOT, OUT))) ?? {};
    return format(text, { ...config, parser: "typescript" });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(join(ROOT, OUT), await headTypes());
}
