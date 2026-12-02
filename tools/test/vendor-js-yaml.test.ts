// The vendored js-yaml (docs/specs/agent-apis.md, decision 45; packages/vimma-core/src/vendor/
// js-yaml/README.md): upstream's file with only the comments tools/vendor-js-yaml.ts adds, the
// same version as the devDependency, and accepted by Surfer's licence check beside smol-toml.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { vendoredText } from "../vendor-js-yaml.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const VENDOR = join(ROOT, "packages/vimma-core/src/vendor");
const VENDORED = join(VENDOR, "js-yaml/js-yaml.mjs");
const UPSTREAM = join(ROOT, "node_modules/js-yaml");

describe("vendored js-yaml", () => {
  it("is the devDependency's dist/js-yaml.mjs, changed only as the generator says", () => {
    // A failure after the devDependency moved: run `node tools/vendor-js-yaml.ts
    // node_modules/js-yaml`, so that the parser Vimma ships gets the same fixes.
    const { version } = JSON.parse(readFileSync(join(UPSTREAM, "package.json"), "utf8"));
    const upstream = readFileSync(join(UPSTREAM, "dist/js-yaml.mjs"), "utf8");
    expect(readFileSync(VENDORED, "utf8")).toBe(vendoredText(upstream, version));
    expect(readFileSync(join(VENDOR, "js-yaml/LICENSE"), "utf8")).toBe(
      readFileSync(join(UPSTREAM, "LICENSE"), "utf8"),
    );
  });

  it("refuses a dist file that imports another module or has no licence header", () => {
    const header = "/*! js-yaml 9.9.9 https://github.com/nodeca/js-yaml @license MIT */\n";
    expect(() => vendoredText(`${header}import { x } from "./y.js";\n`, "9.9.9")).toThrow(
      /imports another module/,
    );
    expect(() => vendoredText("export const a = 1;\n", "9.9.9")).toThrow(/no licence header/);
    expect(vendoredText(`${header}/**\n* import { load } from 'js-yaml'\n*/\n`, "9.9.9")).toContain(
      "import { load } from 'js-yaml'",
    );
  });

  it("passes Surfer's licence check beside smol-toml, whichever is read first", async () => {
    const require = createRequire(import.meta.url);
    const { isValidLicense } = require(
      join(ROOT, "node_modules/@zen-browser/surfer/dist/commands/license-check.js"),
    ) as { isValidLicense: (path: string) => Promise<boolean> };
    const files = [VENDORED, join(VENDOR, "smol-toml/smol-toml.mjs")];
    for (const order of [files, [...files].reverse()]) {
      // A file with neither header nor marker fails the regex, which starts it again at 0.
      expect(await isValidLicense(join(ROOT, "package.json"))).toBe(false);
      for (const file of order) expect(await isValidLicense(file), file).toBe(true);
    }
  });
});
