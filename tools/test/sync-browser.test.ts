/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tools/sync-browser.ts erases the types of the browser modules written as .mts into one
// git-ignored folder, vimma/erased/, that jar.mn packages under each module's own URL
// (docs/specs/browser-typescript.md, Behaviours 1 to 5 and 10, and decision 4).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { builtChromeDir, syncsSources } from "../built-chrome.ts";
import { removeDanglingLinks, sourceOf, staleBuildErrors, syncBrowser } from "../sync-browser.ts";
import { tempDir } from "./temp-dir.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** A vimma/ folder with these files, relative to it. */
function tree(files: Record<string, string>): string {
  const dir = join(tempDir("vimma-sync-browser-"), "vimma");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Every file under `dir`, relative to it, with forward slashes, sorted. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

/** Every path under `dir` (files and folders) with each file's bytes. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = relative(dir, join(e.parentPath, e.name)).split(sep).join("/");
    out[path] = e.isFile() ? readFileSync(join(dir, path), "base64") : "<dir>";
  }
  return out;
}

/** The real vimma/ folder copied into a temporary one, without the git-ignored core/ and erased/. */
function realCopy(prefix: string): string {
  const vimma = join(tempDir(prefix), "vimma");
  execFileSync("cp", ["-r", join(ROOT, "src/browser/base/content/vimma"), vimma]);
  execFileSync("rm", ["-rf", join(vimma, "core"), join(vimma, "erased")]);
  return vimma;
}

const TYPED = [
  'import type { Tab } from "./tab-ops.mjs";',
  'import { open } from "../core/open.mjs";',
  "export const name: string = open as unknown as string;",
  "export function size(t: Tab): number {",
  "  return (t as { n: number }).n;",
  "}",
  "",
].join("\n");

describe("sync-browser", () => {
  it("sync-browser writes erased/<path>/<name>.mjs for each .mts, .sys.mts included", () => {
    const vimma = tree({
      "host/tab-ops.mts": TYPED,
      "host/Gate.sys.mts": "export class Gate {\n  declare n: number;\n}\n",
      "ui/plain.mjs": "export const plain = 1;\n",
      "core/x.mts": "export const x: number = 1;\n",
      "host/types.d.mts": "export type T = number;\n",
    });
    syncBrowser(vimma);
    expect(filesUnder(join(vimma, "erased"))).toEqual(["host/Gate.sys.mjs", "host/tab-ops.mjs"]);
    const erased = readFileSync(join(vimma, "erased/host/tab-ops.mjs"), "utf8");
    expect(erased.length).toBe(TYPED.length);
    expect(erased.split("\n").map((l) => l.trimEnd())).toEqual([
      // The type-only import opens the module: amaro 2 writes a `;` over its first letter.
      ";",
      'import { open } from "../core/open.mjs";',
      "export const name         = open                     ;",
      "export function size(t     )         {",
      "  return (t                 ).n;",
      "}",
      "",
    ]);
  });

  it("sync-browser refuses erased text that is not the source with blanks", () => {
    const vimma = tree({ "host/a.mts": TYPED, "host/b.mts": TYPED });
    // A copy from an earlier run must not stay loadable once the step refuses the source.
    mkdirSync(join(vimma, "erased/host"), { recursive: true });
    writeFileSync(join(vimma, "erased/host/a.mjs"), "export const old = 1;\n");
    const faulty = (text: string) => text.replace("open", "evil");
    expect(() => syncBrowser(vimma, faulty)).toThrow(
      /sync-browser: host\/a\.mts:2:10: the erased text is not only blanks/,
    );
    expect(existsSync(join(vimma, "erased/host/a.mjs"))).toBe(false);
    expect(existsSync(join(vimma, "erased/host/b.mjs"))).toBe(false);
  });

  it("sync-browser fails on an enum, a parameter property and a namespace with code", () => {
    for (const [source, line] of [
      ["export const a = 1;\nenum E { A }\n", 2],
      ["export class C {\n  constructor(private x: number) {}\n}\n", 2],
      ["export const a = 1;\n\nnamespace N { export const y = 1; }\n", 3],
    ] as const) {
      const vimma = tree({ "ui/x.mts": source });
      expect(() => syncBrowser(vimma), source).toThrow(
        new RegExp(`sync-browser: ui/x\\.mts:${line}:\\d+: `),
      );
      expect(existsSync(join(vimma, "erased/ui/x.mjs"))).toBe(false);
    }
  });

  it("sync-browser removes an erased file whose source is gone", () => {
    const vimma = tree({ "host/a.mts": TYPED, "ui/b.mts": "export const b: number = 1;\n" });
    syncBrowser(vimma);
    expect(filesUnder(join(vimma, "erased"))).toEqual(["host/a.mjs", "ui/b.mjs"]);
    execFileSync("rm", [join(vimma, "ui/b.mts")]);
    // A stray file an older step or a person left there goes too: only erased copies are served.
    writeFileSync(join(vimma, "erased/host/stray.mjs"), "export const s = 1;\n");
    syncBrowser(vimma);
    expect(filesUnder(join(vimma, "erased"))).toEqual(["host/a.mjs"]);
    expect(existsSync(join(vimma, "erased/ui"))).toBe(false);
    execFileSync("rm", [join(vimma, "host/a.mts")]);
    syncBrowser(vimma);
    expect(existsSync(join(vimma, "erased"))).toBe(false);
  });

  it("sync-browser leaves an unchanged erased file untouched", () => {
    const vimma = tree({ "host/a.mts": TYPED });
    syncBrowser(vimma);
    const path = join(vimma, "erased/host/a.mjs");
    const before = statSync(path);
    const { written } = syncBrowser(vimma);
    expect(written).toEqual([]);
    const after = statSync(path);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    // A changed source is written through a new file renamed over the old one, never in place.
    writeFileSync(join(vimma, "host/a.mts"), `${TYPED}export const more: number = 2;\n`);
    expect(syncBrowser(vimma).written).toEqual(["host/a.mjs"]);
    expect(statSync(path).ino).not.toBe(before.ino);
    expect(readdirSync(join(vimma, "erased/host"))).toEqual(["a.mjs"]);
  });

  it("with no .mts file, the packaged tree is unchanged", () => {
    // The real vimma/ folder, copied, its .mts modules taken out: jar.mn and every file it names,
    // before and after the step.
    const vimma = realCopy("vimma-sync-browser-real-");
    for (const p of Object.keys(snapshot(vimma)).filter((p) => p.endsWith(".mts"))) {
      rmSync(join(vimma, p));
    }
    const before = snapshot(vimma);
    expect(Object.keys(before).some((p) => p.endsWith(".mts"))).toBe(false);
    syncBrowser(vimma);
    expect(snapshot(vimma)).toEqual(before);
  });

  it("with the .mts modules, the step adds their erased copies and changes nothing else", () => {
    const vimma = realCopy("vimma-sync-browser-real-mts-");
    const before = snapshot(vimma);
    const sources = Object.keys(before).filter((p) => p.endsWith(".mts"));
    expect(sources.length).toBeGreaterThan(0);
    syncBrowser(vimma);
    const after = snapshot(vimma);
    const added = Object.keys(after).filter((p) => !(p in before));
    const copies = sources.map((p) => `erased/${p.slice(0, -4)}.mjs`);
    // Each copy and the folders that hold it, and nothing more; every file that was there before
    // has the same bytes.
    const folders = copies.flatMap((c) => {
      const parts = c.split("/");
      return parts.slice(1).map((_, n) => parts.slice(0, n + 1).join("/"));
    });
    expect(added.sort()).toEqual([...new Set([...copies, ...folders])].sort());
    for (const p of Object.keys(before)) expect(after[p], p).toBe(before[p]);
    // A copy is its source with blanks over the types, and jar.mn packages it.
    const jar = readFileSync(join(vimma, "jar.mn"), "utf8");
    for (const [i, source] of sources.entries()) {
      const text = readFileSync(join(vimma, source), "utf8");
      const copy = readFileSync(join(vimma, copies[i]!), "utf8");
      expect(copy.length, source).toBe(text.length);
      // A `;` may stand over a declaration's first letter on a line otherwise blank: the one
      // amaro 2 writes (stripTypes checks where).
      const declaration = (j: number) =>
        /(^|\n)[ \t]*$/.test(text.slice(0, j)) &&
        /^(export|import|type|interface|function|namespace)\b/.test(text.slice(j)) &&
        /^;[ ]*(\n|$)/.test(copy.slice(j));
      expect(
        copy.split("").every((c, j) => c === text[j] || c === " " || (c === ";" && declaration(j))),
        source,
      ).toBe(true);
      expect(jar, source).toContain(`(${copies[i]})`);
    }
  });

  it("a link at erased/ or core/ is replaced by a folder, and nothing behind it is touched", () => {
    const base = tempDir("vimma-sync-browser-canary-");
    const canary = join(base, "canary");
    mkdirSync(join(canary, "sub"), { recursive: true });
    writeFileSync(join(canary, "keep.txt"), "keep");
    writeFileSync(join(canary, "sub/keep.txt"), "keep");
    const vimma = join(base, "vimma");
    mkdirSync(join(vimma, "host"), { recursive: true });
    writeFileSync(join(vimma, "host/a.mts"), TYPED);
    symlinkSync(canary, join(vimma, "erased"));
    syncBrowser(vimma);
    expect(filesUnder(canary)).toEqual(["keep.txt", "sub/keep.txt"]);
    expect(lstatSync(join(vimma, "erased")).isDirectory()).toBe(true);
    expect(filesUnder(join(vimma, "erased"))).toEqual(["host/a.mjs"]);
    // With no .mts file too, where the step only clears erased/.
    const empty = join(base, "empty");
    mkdirSync(empty);
    symlinkSync(canary, join(empty, "erased"));
    syncBrowser(empty);
    expect(filesUnder(canary)).toEqual(["keep.txt", "sub/keep.txt"]);
    expect(existsSync(join(empty, "erased"))).toBe(false);
    // A link inside erased/ where a folder goes is replaced, not written through.
    rmSync(join(vimma, "erased/host"), { recursive: true });
    symlinkSync(canary, join(vimma, "erased/host"));
    syncBrowser(vimma);
    expect(filesUnder(canary)).toEqual(["keep.txt", "sub/keep.txt"]);
    expect(lstatSync(join(vimma, "erased/host")).isDirectory()).toBe(true);
  });

  it("sync-browser removes a dangling link under engine/", () => {
    const base = tempDir("vimma-sync-browser-links-");
    const src = join(base, "src/vimma");
    const engine = join(base, "engine/vimma");
    mkdirSync(join(src, "host"), { recursive: true });
    mkdirSync(join(engine, "host"), { recursive: true });
    mkdirSync(join(engine, "erased/host"), { recursive: true });
    writeFileSync(join(src, "host/kept.mjs"), "");
    symlinkSync(join(src, "host/kept.mjs"), join(engine, "host/kept.mjs"));
    symlinkSync(join(src, "host/gone.mjs"), join(engine, "host/gone.mjs"));
    symlinkSync(join(src, "erased/host/gone.mjs"), join(engine, "erased/host/gone.mjs"));
    expect(removeDanglingLinks(engine).sort()).toEqual(["erased/host/gone.mjs", "host/gone.mjs"]);
    expect(lstatSync(join(engine, "host/kept.mjs")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(engine, "erased"))).toBe(false);
    expect(removeDanglingLinks(join(base, "no-engine"))).toEqual([]);
  });

  it("a link at engine/'s vimma folder is not swept, so nothing behind it is touched", () => {
    const base = tempDir("vimma-sync-browser-toplink-");
    const canary = join(base, "canary");
    mkdirSync(join(canary, "empty"), { recursive: true });
    symlinkSync(join(base, "nowhere"), join(canary, "dangling.mjs"));
    symlinkSync(canary, join(base, "vimma"));
    expect(removeDanglingLinks(join(base, "vimma"))).toEqual([]);
    expect(readdirSync(canary).sort()).toEqual(["dangling.mjs", "empty"]);
  });
});

describe("the stale-build message", () => {
  const JAR = [
    "browser.jar:",
    "        content/browser/vimma/vimma.js                    (vimma.js)",
    "        content/browser/vimma/host/tab-ops.mjs            (erased/host/tab-ops.mjs)",
    "        content/browser/vimma/ui/plain.mjs                (ui/plain.mjs)",
    "        content/browser/vimma/core                        (core/**/*.mjs)",
    "        content/browser/vimma/about/patches.json          (/browser/config/vimma/patches.json)",
    "% override chrome://browser/skin/a.svg chrome://browser/skin/vimma/b.svg",
  ].join("\n");

  /** A built chrome folder whose links lead to engine/ paths, as fastermake writes them. */
  function built(links: Record<string, string>): string {
    const chrome = join(tempDir("vimma-sync-browser-built-"), "vimma");
    for (const [url, to] of Object.entries(links)) {
      mkdirSync(dirname(join(chrome, url)), { recursive: true });
      symlinkSync(`/repo/engine/browser/base/content/vimma/${to}`, join(chrome, url));
    }
    return chrome;
  }

  it("sync-browser fails with the import instruction when a built link does not lead to the file jar.mn names", () => {
    const stale = built({
      "vimma.js": "vimma.js",
      "host/tab-ops.mjs": "host/tab-ops.mjs",
      "ui/plain.mjs": "ui/plain.mjs",
    });
    const errors = staleBuildErrors(JAR, stale);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^sync-browser: the build is older than jar\.mn: .*host\/tab-ops\.mjs leads to host\/tab-ops\.mjs, and jar\.mn names erased\/host\/tab-ops\.mjs\. Run `npm run import`, then `npx surfer build --ui`/,
    );
    // A module jar.mn names that the build does not have yet is stale too.
    const missing = built({
      "vimma.js": "vimma.js",
      "host/tab-ops.mjs": "erased/host/tab-ops.mjs",
    });
    expect(staleBuildErrors(JAR, missing)).toEqual([
      expect.stringMatching(/ui\/plain\.mjs is not in the build, and jar\.mn names ui\/plain\.mjs/),
    ]);
  });

  it("a build whose links lead where jar.mn says, a copied build or none passes", () => {
    const fresh = built({
      "vimma.js": "vimma.js",
      "host/tab-ops.mjs": "erased/host/tab-ops.mjs",
      "ui/plain.mjs": "ui/plain.mjs",
    });
    expect(staleBuildErrors(JAR, fresh)).toEqual([]);
    // A copied file is not a link: what it holds cannot be traced, so it is not judged.
    const copied = tempDir("vimma-sync-browser-copied-");
    mkdirSync(join(copied, "host"));
    mkdirSync(join(copied, "ui"));
    for (const f of ["vimma.js", "host/tab-ops.mjs", "ui/plain.mjs"]) {
      writeFileSync(join(copied, f), "");
    }
    expect(staleBuildErrors(JAR, copied)).toEqual([]);
  });

  it("builtChromeDir finds the chrome folder of a dist/bin build, and none in a packaged one", () => {
    const base = tempDir("vimma-sync-browser-bin-");
    const chrome = join(base, "dist/bin/browser/chrome/browser/content/browser/vimma");
    expect(builtChromeDir(join(base, "dist/bin/vimma"))).toBe(null);
    mkdirSync(chrome, { recursive: true });
    expect(builtChromeDir(join(base, "dist/bin/vimma"))).toBe(chrome);
  });

  it("builtChromeDir finds the chrome folder of a macOS build, full or artifact", () => {
    const base = tempDir("vimma-sync-browser-mac-");
    const resources = join(base, "dist/Vimma.app/Contents/Resources");
    const chrome = join(resources, "browser/chrome/browser/content/browser/vimma");
    mkdirSync(chrome, { recursive: true });
    // A full build's binary, and the artifact build's, named beside application.ini's browser/.
    expect(builtChromeDir(join(base, "dist/Vimma.app/Contents/MacOS/vimma"))).toBe(chrome);
    expect(builtChromeDir(join(resources, "vimma"))).toBe(chrome);
  });

  it("builtChromeDir follows a link to a build's binary", () => {
    const base = tempDir("vimma-sync-browser-link-");
    const chrome = join(base, "dist/bin/browser/chrome/browser/content/browser/vimma");
    mkdirSync(chrome, { recursive: true });
    writeFileSync(join(base, "dist/bin/vimma"), "");
    symlinkSync(join(base, "dist/bin/vimma"), join(base, "vimma"));
    expect(builtChromeDir(join(base, "vimma"))).toBe(realpathSync(chrome));
  });

  // The macOS smoke jobs run e2e against a dmg's Vimma.app with no npm package: e2e makes the
  // copies, which need amaro, only for a build that reads them.
  it("e2e makes the copies for a linked build only, never for a packaged one or a tarball", () => {
    const base = tempDir("vimma-sync-browser-syncs-");
    mkdirSync(join(base, "obj/dist/bin/browser/chrome/browser/content/browser/vimma"), {
      recursive: true,
    });
    mkdirSync(join(base, "dmg/Vimma.app/Contents/Resources/browser"), { recursive: true });
    expect(syncsSources(join(base, "obj/dist/bin/vimma"))).toBe(true);
    expect(syncsSources(join(base, "dmg/Vimma.app/Contents/MacOS/vimma"))).toBe(false);
    expect(syncsSources(undefined)).toBe(false);
    expect(readFileSync(join(ROOT, "tools/e2e/e2e.ts"), "utf8")).toMatch(
      /if \(runnable\.length && syncsSources\(binary\)\) \{\n\s+const \{ syncSources \} = await import/,
    );
  });
});

describe("the commands that start a build", () => {
  const scripts = (
    JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    }
  ).scripts;

  it("import, start, mochitest, e2e and typecheck run sync-browser first", () => {
    expect(scripts["sync-browser"]).toBe("node tools/sync-browser.ts");
    const steps = (s: string | undefined) => (s ?? "").split(" && ");
    const imp = steps(scripts.import);
    expect(imp.indexOf("npm run sync-browser")).toBeGreaterThan(imp.indexOf("npm run sync-core"));
    expect(imp.indexOf("npm run sync-core")).toBeGreaterThanOrEqual(0);
    expect(imp.indexOf("npm run sync-browser")).toBeLessThan(
      imp.findIndex((s) => s.startsWith("surfer import")),
    );
    const tc = steps(scripts.typecheck);
    expect(tc.slice(0, 2)).toEqual(["npm run sync-core", "npm run sync-browser"]);
    // start, mochitest and e2e run both syncs, then judge the build they are about to launch,
    // before the launch. start and e2e load sync-browser where they call it, so that the macOS
    // smoke jobs run e2e.ts with no npm ci (smoke-imports.test.ts).
    const STATIC = /import \{[^}]*\bsyncSources\b[^}]*\} from "\.\.?\/(\.\.\/)?sync-browser\.ts";/;
    const DYNAMIC = /const \{ syncSources \} = await import\("\.\.?\/sync-browser\.ts"\);/;
    for (const [tool, launch, imports] of [
      ["tools/start.ts", "spawn(bin", DYNAMIC],
      ["tools/mochitest.ts", "runWithBus(", STATIC],
      ["tools/e2e/e2e.ts", "startPageServer(", DYNAMIC],
    ] as const) {
      const text = readFileSync(join(ROOT, tool), "utf8");
      expect(text, tool).toMatch(imports);
      const call = text.indexOf("syncSources(");
      expect(call, tool).toBeGreaterThan(0);
      expect(call, tool).toBeLessThan(text.indexOf(launch));
    }
  });

  it("mochitest erases the .ts tests on every run; import after surfer import (ADR-029)", () => {
    const steps = (scripts.import ?? "").split(" && ");
    expect(steps.indexOf("node tools/sync-tests.ts")).toBeGreaterThan(
      steps.findIndex((s) => s.startsWith("surfer import")),
    );
    expect(readFileSync(join(ROOT, "tools/mochitest.ts"), "utf8")).toMatch(
      /syncSources\([^;]*\{ tests: true \}\);/,
    );
    // Only the mochitests load the erased tests: start and e2e leave them to mochitest.
    for (const tool of ["tools/start.ts", "tools/e2e/e2e.ts"]) {
      expect(readFileSync(join(ROOT, tool), "utf8"), tool).not.toMatch(/tests: true/);
    }
  });
});

// docs/specs/browser-typescript.md, decision 10: a test that reads a module of vimma/ by path
// finds it once it is written as .mts.
describe("sourceOf", () => {
  it("names a module's .mts source where it has one, and its .mjs otherwise", () => {
    const root = tempDir("vimma-source-of-");
    const vimma = join(root, "src/browser/base/content/vimma");
    mkdirSync(join(vimma, "start"), { recursive: true });
    writeFileSync(join(vimma, "start/start.mts"), "export const a: number = 1;\n");
    writeFileSync(join(vimma, "start/b.mjs"), "export const b = 1;\n");
    expect(sourceOf(root, "src/browser/base/content/vimma/start/start.mjs")).toBe(
      "src/browser/base/content/vimma/start/start.mts",
    );
    expect(sourceOf(root, "src/browser/base/content/vimma/start/b.mjs")).toBe(
      "src/browser/base/content/vimma/start/b.mjs",
    );
    expect(sourceOf(root, "src/browser/base/content/vimma/start/c.mjs")).toBe(
      "src/browser/base/content/vimma/start/c.mjs",
    );
  });
});
