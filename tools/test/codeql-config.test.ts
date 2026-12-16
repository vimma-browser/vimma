/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// .github/codeql/codeql-config.yml: CodeQL, a required scan, skips vendored third-party code,
// which is fixed upstream, but only where it is, so a folder of our own named vendor/ is still
// scanned. Its javascript-typescript extractor reads .mts files (CodeQL's supported languages
// list them under TypeScript), so the browser modules written as .mts need no entry here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { load } from "js-yaml";

const CONFIG = new URL("../../.github/codeql/codeql-config.yml", import.meta.url);
const config = load(readFileSync(CONFIG, "utf8")) as { paths: string[]; "paths-ignore": string[] };

describe("codeql-config.yml", () => {
  it("skips the vendored folders by their paths, not every folder named vendor/", () => {
    const ignored = config["paths-ignore"].filter((p) => /(^|\/)vendor(\/|$)/.test(p));
    expect(ignored).toEqual(["packages/vimma-core/src/vendor", "tools/package/vendor"]);
  });

  // ADR-029, decision 13: the mochitests move from .js to .ts (#2443); the extractor reads both,
  // as long as tests/ stays among the paths and nothing under it is ignored.
  it("scans tests/, where the mochitests live as .js and as .ts", () => {
    expect(config.paths).toContain("tests");
    expect(config["paths-ignore"].filter((p) => /^tests(\/|$)|\.[jt]s$/.test(p))).toEqual([]);
  });

  it("scans the browser modules' folder, where the .mts modules live", () => {
    expect(config.paths).toContain("src/browser/base/content/vimma");
  });
});
