#!/usr/bin/env node
// Rebuilds packages/vimma-core/src/vendor/js-yaml/js-yaml.mjs from an unpacked js-yaml npm
// tarball (docs/specs/agent-apis.md, decision 45). Usage:
//   npm pack js-yaml@<version> && tar xzf js-yaml-<version>.tgz
//   node tools/vendor-js-yaml.ts package
// (node_modules/js-yaml, the devDependency of the same version, gives the same file.)
// js-yaml's dist/js-yaml.mjs is already one ES module with no imports, so it is copied as it is,
// with two changes: its source-map comment is dropped (the map is not vendored), and Surfer's
// licence marker is added as the second line and the last. `surfer license-check` wants an MPL
// header in every file under src/ and accepts another licence only through that marker, which it
// matches with one global regex for the whole run: after a match the next file is searched from
// where the last match ended. smol-toml.mjs carries the marker on its last line only, so this
// file, the longer of the two, carries it at its top as well and is read either way round
// (its test, test/vendor-js-yaml.test.ts here in tools/, runs Surfer's check over both, in both
// orders).
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MARKER = "// Ignore license in this file: MIT (the header above); see README.md.";

/**
 * The vendored file's text, from upstream's dist/js-yaml.mjs.
 * @param src  dist/js-yaml.mjs @param version  the package's version
 */
export function vendoredText(src: string, version: string): string {
  const header = `/*! js-yaml ${version} https://github.com/nodeca/js-yaml @license MIT */\n`;
  if (!src.startsWith(header)) throw new Error("dist/js-yaml.mjs: no licence header");
  const body = src
    .slice(header.length)
    .replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n")
    .trimEnd();
  // Lines that start with import or export … from, not the examples in its doc comments.
  if (/^(?:import|export)\b[^\n]*\bfrom\s*["']|^import\s*["']|\bimport\s*\(/m.test(body)) {
    throw new Error("dist/js-yaml.mjs: it imports another module, which one copied file loses");
  }
  if (body.includes("sourceMappingURL")) throw new Error("dist/js-yaml.mjs: source map left");
  return (
    `${header}${MARKER}\n` +
    `// Vendored for vimma: js-yaml ${version}, copied by tools/vendor-js-yaml.ts; do not edit.\n` +
    "// Modified for vimma: the source-map comment removed and these comments added; code\n" +
    "// unchanged. The notice ships in about:license (licence/body.html).\n\n" +
    `${body}\n\n${MARKER}\n`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pkg = process.argv[2];
  if (!pkg) {
    console.error("usage: node tools/vendor-js-yaml.ts <unpacked package dir>");
    process.exit(2);
  }
  const { name, version } = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  if (name !== "js-yaml") throw new Error(`expected js-yaml, got ${name}`);
  const out = new URL("../packages/vimma-core/src/vendor/js-yaml/", import.meta.url);
  const src = readFileSync(join(pkg, "dist", "js-yaml.mjs"), "utf8");
  writeFileSync(new URL("js-yaml.mjs", out), vendoredText(src, version));
  copyFileSync(join(pkg, "LICENSE"), new URL("LICENSE", out));
  console.log(`vendored js-yaml ${version} -> ${out.pathname}js-yaml.mjs`);
}
