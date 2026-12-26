/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { coreModules, jarModules, moduleTypes } from "../gen-vimma-modules.ts";
import { tempDir } from "./temp-dir.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = new URL("../../types/vimma-modules.d.ts", import.meta.url);
const FIREFOX = new URL("../../types/firefox-modules.d.ts", import.meta.url);
const TEST_FIREFOX = new URL("../../types/mochitest/firefox-test-modules.d.ts", import.meta.url);

/**
 * The module URLs that the JavaScript under `dir` (relative to the repository) imports with
 * ChromeUtils.importESModule, each a literal string; `only` keeps the URLs that match it, and
 * `files` the files it reads.
 */
function importedUrls(dir: string, only = /^/, files = /\.(m?js|m?ts)$/): string[] {
  const urls = new Set<string>();
  const base = resolve(ROOT, dir);
  const all = readdirSync(base, { recursive: true, encoding: "utf8" });
  // erased/ holds sync-browser's copies of the .mts modules, read at their source.
  const read = (f: string) =>
    files.test(f) &&
    !/\.d\.m?ts$/.test(f) &&
    !f.includes("node_modules") &&
    !/(?:^|\/)erased\//.test(f);
  for (const file of all.filter(read)) {
    const text = readFileSync(join(base, file), "utf8");
    for (const m of text.matchAll(/importESModule\(\s*["']([^"']+)["']/g)) {
      const url = m[1] ?? "";
      if (only.test(url)) urls.add(url);
    }
  }
  return [...urls].sort();
}

// Vimma's code imports its own modules by chrome:// URL; types/vimma-modules.d.ts maps each URL to
// its source module, so ChromeUtils.importESModule gives the importer the module's own types (npm
// run gen-vimma-modules). The Firefox modules the product imports are in
// types/firefox-modules.d.ts, and those only the browser tests import in
// types/mochitest/firefox-test-modules.d.ts.
describe("types/vimma-modules.d.ts (#959, #938)", () => {
  it("reads the modules of a jar.mn, not its folders or other files", () => {
    const jar = [
      "browser.jar:",
      "        content/browser/vimma/vimma.js                    (vimma.js)",
      "        content/browser/vimma/host/VimmaHost.sys.mjs      (host/VimmaHost.sys.mjs)",
      "        content/browser/vimma/core                        (core/**/*.mjs)",
      "        content/browser/vimma/about/x.mjs                 (/browser/config/vimma/x.mjs)",
      "        skin/classic/browser/vimma/a.css                  (/browser/themes/shared/vimma/a.css)",
      "% override chrome://browser/skin/a.svg chrome://browser/skin/vimma/empty.svg",
    ].join("\n");
    expect([...jarModules(jar, "src/v")]).toEqual([
      ["host/VimmaHost.sys.mjs", "src/v/host/VimmaHost.sys.mjs"],
      ["about/x.mjs", "src/browser/config/vimma/x.mjs"],
    ]);
  });

  // #1246: a core module written as .ts is served as core/<name>.mjs, like any other; its
  // .d.mts shim is a type file, not a URL.
  it("maps a TypeScript core module to its core/<name>.mjs URL", () => {
    const src = tempDir("vimma-modules-core-");
    mkdirSync(join(src, "keys"));
    mkdirSync(join(src, "page"));
    writeFileSync(join(src, "keys/keys.ts"), "export const k: number = 1;\n");
    writeFileSync(join(src, "page/find.mjs"), "export const f = 1;\n");
    expect([...coreModules(src)].sort()).toEqual([
      ["core/find.mjs", "src/browser/base/content/vimma/core/find.mjs"],
      ["core/keys.mjs", "src/browser/base/content/vimma/core/keys.mjs"],
    ]);
  });

  // #1246: the product's imports are read from core's TypeScript modules too.
  it("reads the module URLs a TypeScript core module imports, not a declaration file's", () => {
    const src = tempDir("vimma-modules-urls-");
    writeFileSync(join(src, "a.mjs"), 'ChromeUtils.importESModule("resource://a.sys.mjs");\n');
    writeFileSync(join(src, "b.ts"), 'ChromeUtils.importESModule("resource://b.sys.mjs");\n');
    writeFileSync(join(src, "c.d.ts"), 'ChromeUtils.importESModule("resource://c.sys.mjs");\n');
    expect(importedUrls(src)).toEqual(["resource://a.sys.mjs", "resource://b.sys.mjs"]);
  });

  // docs/specs/browser-typescript.md, Behaviour 6 and decision 4: a module written as .mts is
  // packaged from its erased copy under the URL it always had, and typed as its .mts source.
  it("maps a line with an erased source to the same URL and the .mts file", () => {
    const jar = [
      "browser.jar:",
      "        content/browser/vimma/start/start.mjs             (erased/start/start.mjs)",
      "        content/browser/vimma/start/StartPage.sys.mjs     (erased/start/StartPage.sys.mjs)",
      "        content/browser/vimma/host/tab-ops.mjs            (host/tab-ops.mjs)",
    ].join("\n");
    expect([...jarModules(jar, "src/v")]).toEqual([
      ["start/start.mjs", "src/v/start/start.mts"],
      ["start/StartPage.sys.mjs", "src/v/start/StartPage.sys.mts"],
      ["host/tab-ops.mjs", "src/v/host/tab-ops.mjs"],
    ]);
  });

  it("reads the module URLs a browser .mts module imports, not its erased copy's", () => {
    const src = tempDir("vimma-modules-mts-");
    mkdirSync(join(src, "erased/start"), { recursive: true });
    mkdirSync(join(src, "start"));
    writeFileSync(
      join(src, "start/a.mts"),
      'ChromeUtils.importESModule("resource://a.sys.mjs");\n',
    );
    writeFileSync(
      join(src, "erased/start/a.mjs"),
      'ChromeUtils.importESModule("resource://old.sys.mjs");\n',
    );
    expect(importedUrls(src)).toEqual(["resource://a.sys.mjs"]);
  });

  it("maps every Vimma module a test imports, so none is left `any`", async () => {
    const file = readFileSync(OUT, "utf8");
    const urls = importedUrls("tests", /^chrome:\/\/browser\/content\/vimma\//);
    expect(urls.filter((url) => !file.includes(`"${url}":`))).toEqual([]);
    expect(urls.length).toBeGreaterThan(50);
  });

  it("maps every module the product imports, Vimma's and Firefox's, so none is `unknown`", () => {
    const maps = readFileSync(OUT, "utf8") + readFileSync(FIREFOX, "utf8");
    const urls = [...importedUrls("src"), ...importedUrls("packages/vimma-core/src")];
    expect(urls.filter((url) => !maps.includes(`"${url}":`))).toEqual([]);
    expect(urls).toContain("resource://gre/modules/AppConstants.sys.mjs");
    expect(urls.length).toBeGreaterThan(30);
  });

  // The tests' program reads all three maps; any other URL gives `unknown` there too (#938).
  it("maps every module a test imports, Firefox's too, so none is `unknown`", () => {
    const maps = [OUT, FIREFOX, TEST_FIREFOX].map((url) => readFileSync(url, "utf8")).join("");
    const urls = importedUrls("tests");
    expect(urls.filter((url) => !maps.includes(`"${url}":`))).toEqual([]);
    expect(urls).toContain("resource://testing-common/Sinon.sys.mjs");
    expect(urls.length).toBeGreaterThan(100);
  });

  // The .sjs handlers' program (tools/sjs-typecheck.ts) reads only the two shared maps, not the
  // tests' types/mochitest/firefox-test-modules.d.ts.
  it("maps every module an .sjs handler imports in the shared maps", () => {
    const maps = [OUT, FIREFOX].map((url) => readFileSync(url, "utf8")).join("");
    const urls = importedUrls("tests", /^/, /\.sjs$/);
    expect(urls.filter((url) => !maps.includes(`"${url}":`))).toEqual([]);
  });

  it("is what jar.mn and vimma-core lay out: run npm run gen-vimma-modules after a move", async () => {
    expect(readFileSync(OUT, "utf8")).toBe(await moduleTypes());
  }, 60_000);
});
