import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { featurePrefDefaults, featurePrefFallbacks, listSourceFiles } from "./feature-prefs.ts";
import { tempDir } from "./temp-dir.ts";

// docs/specs/firefox-versions.md, decision 16: main stays releasable because a Firefox security
// bump can release it with no person in the loop. A feature merged in parts lands behind
// pref("vimma.feature.<name>", false) until the sub-PR that finishes it removes the pref.
const brandingUrl = new URL(
  "../../src/browser/branding/vimma/pref/firefox-branding.js",
  import.meta.url,
);
const vimmaDir = new URL("../../src/browser/base/content/vimma/", import.meta.url);
const coreDir = new URL("../../packages/vimma-core/src/", import.meta.url);

describe("featurePrefDefaults", () => {
  it("reads each vimma.feature.* default with its line", () => {
    const text = [
      'pref("vimma.startpage.newtab", true);',
      'pref("vimma.feature.tiling", false);',
      'pref( "vimma.feature.mcp" , true );',
    ].join("\n");
    expect(featurePrefDefaults(text)).toEqual([
      { name: "vimma.feature.tiling", value: "false", line: 2 },
      { name: "vimma.feature.mcp", value: "true", line: 3 },
    ]);
  });

  it("keeps a default that is not a literal so the check can reject it", () => {
    expect(featurePrefDefaults('pref("vimma.feature.x", "false");')[0]?.value).toBe('"false"');
    expect(featurePrefDefaults('pref("vimma.feature.x", 0);')[0]?.value).toBe("0");
  });

  it("finds sticky_pref and lockPref definitions too", () => {
    const text = 'sticky_pref("vimma.feature.a", true);\nlockPref("vimma.feature.b", true);';
    expect(featurePrefDefaults(text).map((p) => p.name)).toEqual([
      "vimma.feature.a",
      "vimma.feature.b",
    ]);
  });

  it("ignores a commented-out line", () => {
    expect(featurePrefDefaults('// pref("vimma.feature.x", true);')).toEqual([]);
  });
});

describe("featurePrefFallbacks", () => {
  it("finds a getBoolPref read of a vimma.feature.* pref whose fallback is true", () => {
    const text = [
      'Services.prefs.getBoolPref("vimma.feature.a", false);',
      'Services.prefs.getBoolPref("vimma.feature.b", true);',
      'Services.prefs.getBoolPref(\n  "vimma.feature.c",\n  true,\n);',
    ].join("\n");
    expect(featurePrefFallbacks(text)).toEqual(["vimma.feature.b", "vimma.feature.c"]);
  });
});

describe("vimma.feature.* prefs on main", () => {
  it("every vimma.feature.* pref defaults to false", () => {
    const text = readFileSync(brandingUrl, "utf8");
    const notOff = featurePrefDefaults(text).filter((p) => p.value !== "false");
    expect(notOff).toEqual([]);
  });

  // #1246: core's TypeScript modules are read too, from packages/ (core/ is a git-ignored copy).
  it("reads .js, .mjs and .ts sources, not declaration files", () => {
    const dir = tempDir("vimma-feature-prefs-");
    mkdirSync(join(dir, "panes"));
    for (const f of ["a.js", "b.mjs", "panes/c.ts", "panes/d.d.ts", "e.md", "f.mts", "g.d.mts"]) {
      writeFileSync(join(dir, f), "");
    }
    const found = listSourceFiles(pathToFileURL(`${dir}/`)).map((u) =>
      relative(dir, fileURLToPath(u)),
    );
    // A browser module may be .mts (docs/specs/browser-typescript.md); a .d.mts declares only.
    expect(found.sort()).toEqual(["a.js", "b.mjs", "f.mts", "panes/c.ts"]);
  });

  it("no vimma.feature.* read falls back to true when the pref is missing", () => {
    const found = [vimmaDir, coreDir]
      .flatMap(listSourceFiles)
      .flatMap((file) =>
        featurePrefFallbacks(readFileSync(file, "utf8")).map((name) => `${file.pathname}: ${name}`),
      );
    expect(found).toEqual([]);
  });
});
