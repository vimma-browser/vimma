/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ADR-025 decision 1: new Node code under tools/ is TypeScript, and the .mjs files there move to
// .ts area by area (#946). mjs-allowlist.txt lists the .mjs files still waiting: a new .mjs, .js
// or .cjs file fails here, and so does a listed file that is gone, so each move takes its files
// off the list. Outside the rule: the hooks of tools/claude-plugin and the guards workflows run
// from the base branch (BASE_GUARDS), which stay .mjs (decision 7), and a script a browser page
// loads, which is a .js file in a fixtures/ folder. The plugin's tests are inside the rule: only
// Vitest runs them, on the engines' Node. So are vimma-core's tests (#1114), and since ADR-027 its
// modules too (#1246): sync-core erases a .ts module's types on the way to Firefox, so a new core
// module is .ts and the listed ones move folder by folder. The vendored TOML parser stays .mjs,
// because it is third-party text kept unchanged (ADR-027, decision 1).
//
// ADR-028: the browser modules under src/browser/base/content/vimma/ move to .mts the same way
// (#2174). browser-mjs-allowlist.txt lists the .mjs modules still waiting there, apart from core's
// list so that the two waves never edit one file: a new browser .mjs module fails, and so does a
// listed one that is gone. core/ and erased/ are copies that sync-core and sync-browser write.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const LIST = new URL("mjs-allowlist.txt", import.meta.url);
const BROWSER_LIST = new URL("browser-mjs-allowlist.txt", import.meta.url);
/** The browser modules' folder. */
const VIMMA = "src/browser/base/content/vimma/";
/** vimma-core's tests: Vitest alone loads them. */
const CORE_TESTS = "packages/vimma-core/test/";
/** vimma-core's modules, which sync-core erases for Firefox (ADR-027); vendor/ is outside. */
const CORE_SRC = "packages/vimma-core/src/";
const CORE_VENDOR = "packages/vimma-core/src/vendor/";

/** The listed paths: one per line, `#` starts a comment line. */
function readAllowlist(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

/**
 * The guards ci.yml, e2e.yml and key-guard.yml run from the base branch on the runner's own Node,
 * with nothing of the pull request run before them, and key-guard's test, which the guard's
 * GUARD_PATHS names: they stay .mjs for good (ADR-025, decision 7).
 */
const BASE_GUARDS = [
  "tools/ci/docs-only.mjs",
  "tools/ci/key-guard.mjs",
  "tools/ci/test/key-guard.test.mjs",
];

/**
 * Whether a tracked path is JavaScript that Node runs under tools/, one of vimma-core's tests or
 * one of its modules, which the rule covers.
 */
function nodeJavaScript(p: string): boolean {
  if (p.startsWith(CORE_TESTS)) return /\.(?:mjs|cjs|js)$/.test(p);
  if (p.startsWith(CORE_SRC)) return !p.startsWith(CORE_VENDOR) && /\.(?:mjs|cjs|js)$/.test(p);
  if (!p.startsWith("tools/") || p.startsWith("tools/claude-plugin/hooks/")) return false;
  if (BASE_GUARDS.includes(p)) return false;
  if (p.endsWith(".js") && p.includes("/fixtures/")) return false; // a script a page loads
  return /\.(?:mjs|cjs|js)$/.test(p);
}

const NOT_MJS = "is a hook file that is not .mjs: hooks stay .mjs (ADR-025, decision 7)";

/**
 * The plugin's hooks run on each contributor's own Node, where a .ts file fails open (decision 7):
 * everything under hooks/ is .mjs, but for hooks.json, which tells Claude Code what to run.
 */
function hookErrors(tracked: string[]): string[] {
  return tracked
    .filter((p) => p.startsWith("tools/claude-plugin/hooks/"))
    .filter((p) => !p.endsWith(".mjs") && p !== "tools/claude-plugin/hooks/hooks.json")
    .map((p) => `${p} ${NOT_MJS}`);
}

/** What breaks the ratchet: Node JavaScript under tools/ off the list, a listed file gone. */
function ratchetErrors(tracked: string[], listed: string[]): string[] {
  const mjs = tracked.filter(nodeJavaScript);
  return [
    ...mjs.filter((p) => !listed.includes(p)).map((p) => `${p} is new: write it as .ts (ADR-025)`),
    ...listed
      .filter((p) => !mjs.includes(p))
      .map((p) => `${p} is listed but not tracked: take it off tools/test/mjs-allowlist.txt`),
  ];
}

/** Whether a tracked path is a browser module the rule covers: .mjs outside core/ and erased/. */
function browserModule(p: string): boolean {
  if (!p.startsWith(VIMMA) || !p.endsWith(".mjs")) return false;
  const rest = p.slice(VIMMA.length);
  return !rest.startsWith("core/") && !rest.startsWith("erased/");
}

/** What breaks the browser ratchet: a .mjs module off the list, a listed module gone. */
function browserRatchetErrors(tracked: string[], listed: string[]): string[] {
  const mjs = tracked.filter(browserModule);
  return [
    ...mjs.filter((p) => !listed.includes(p)).map((p) => `${p} is new: write it as .mts (ADR-028)`),
    ...listed
      .filter((p) => !mjs.includes(p))
      .map(
        (p) => `${p} is listed but not tracked: take it off tools/test/browser-mjs-allowlist.txt`,
      ),
  ];
}

describe("the browser .mjs modules left (ADR-028, #2174)", () => {
  it("a browser .mjs module is on the allowlist or fails", () => {
    const V = VIMMA;
    const tracked = [
      `${V}host/old.mjs`,
      `${V}host/new.mjs`,
      `${V}start/start.mts`,
      `${V}vimma.js`,
      `${V}core/keys.mjs`,
      `${V}erased/start/start.mjs`,
      "src/browser/branding/vimma/pref/x.mjs",
    ];
    expect(browserRatchetErrors(tracked, [`${V}host/old.mjs`, `${V}start/start.mjs`])).toEqual([
      `${V}host/new.mjs is new: write it as .mts (ADR-028)`,
      `${V}start/start.mjs is listed but not tracked: take it off tools/test/browser-mjs-allowlist.txt`,
    ]);
  });

  it("lists exactly the browser .mjs modules git tracks, sorted", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "--", VIMMA], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    const listed = readAllowlist(readFileSync(BROWSER_LIST, "utf8"));
    expect(browserRatchetErrors(tracked, listed)).toEqual([]);
    expect(listed).toEqual([...listed].sort());
  });
});

describe("the .mjs files left under tools/ and in vimma-core (ADR-025, ADR-027, #946, #1114, #1246)", () => {
  it("fails on a new .mjs file and on a listed file that is gone", () => {
    const listed = ["tools/a/old.mjs", "tools/a/moved.mjs"];
    const tracked = ["tools/a/old.mjs", "tools/a/moved.ts", "tools/b/new.mjs", "src/x.mjs"];
    expect(ratchetErrors(tracked, listed)).toEqual([
      "tools/b/new.mjs is new: write it as .ts (ADR-025)",
      "tools/a/moved.mjs is listed but not tracked: take it off tools/test/mjs-allowlist.txt",
    ]);
  });

  it("sees new .js and .cjs Node files too, but not a script a page loads from fixtures/", () => {
    const tracked = [
      "tools/b/new.js",
      "tools/b/new.cjs",
      "tools/promo/fixtures/probe.js",
      "tools/e2e/test/fixtures/page/app.js",
      "tools/b/fixtures/node-helper.mjs",
    ];
    expect(ratchetErrors(tracked, [])).toEqual([
      "tools/b/new.js is new: write it as .ts (ADR-025)",
      "tools/b/new.cjs is new: write it as .ts (ADR-025)",
      "tools/b/fixtures/node-helper.mjs is new: write it as .ts (ADR-025)",
    ]);
  });

  it("leaves tools/claude-plugin's hooks out: they stay .mjs (decision 7)", () => {
    expect(ratchetErrors(["tools/claude-plugin/hooks/guard.mjs"], [])).toEqual([]);
  });

  it("sees the plugin's tests: only Vitest runs them, on the engines' Node", () => {
    expect(ratchetErrors(["tools/claude-plugin/test/plugin.test.mjs"], [])).toEqual([
      "tools/claude-plugin/test/plugin.test.mjs is new: write it as .ts (ADR-025)",
    ]);
  });

  it("fails on a hook file that is not .mjs, but not on hooks.json", () => {
    expect(
      hookErrors([
        "tools/claude-plugin/hooks/lib/x.ts",
        "tools/claude-plugin/hooks/x.js",
        "tools/claude-plugin/hooks/hooks.json",
        "tools/claude-plugin/hooks/lib/guard.mjs",
        "tools/claude-plugin/test/plugin.test.ts",
      ]),
    ).toEqual([
      `tools/claude-plugin/hooks/lib/x.ts ${NOT_MJS}`,
      `tools/claude-plugin/hooks/x.js ${NOT_MJS}`,
    ]);
  });

  it("finds only .mjs files and hooks.json under tools/claude-plugin/hooks", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "--", "tools/claude-plugin/hooks"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(tracked).toContain("tools/claude-plugin/hooks/hooks.json");
    expect(hookErrors(tracked)).toEqual([]);
  });

  it("sees vimma-core's tests: only Vitest runs them, on the engines' Node", () => {
    expect(
      ratchetErrors(
        [
          "packages/vimma-core/test/keys.test.mjs",
          "packages/vimma-core/test/fuzz/harness.mjs",
          "packages/vimma-core/test/keys.test.ts",
          "packages/vimma-core/bench/cases.mjs",
          "packages/other/test/x.test.mjs",
        ],
        [],
      ),
    ).toEqual([
      "packages/vimma-core/test/keys.test.mjs is new: write it as .ts (ADR-025)",
      "packages/vimma-core/test/fuzz/harness.mjs is new: write it as .ts (ADR-025)",
    ]);
  });

  it("sees vimma-core's modules, but not the vendored TOML parser (ADR-027, #1246)", () => {
    expect(
      ratchetErrors(
        [
          "packages/vimma-core/src/keys/keys.mjs",
          "packages/vimma-core/src/panes/panes.mjs",
          "packages/vimma-core/src/panes/new.js",
          "packages/vimma-core/src/panes/layouts.ts",
          "packages/vimma-core/src/vendor/smol-toml/smol-toml.mjs",
        ],
        ["packages/vimma-core/src/keys/keys.mjs"],
      ),
    ).toEqual([
      "packages/vimma-core/src/panes/panes.mjs is new: write it as .ts (ADR-025)",
      "packages/vimma-core/src/panes/new.js is new: write it as .ts (ADR-025)",
    ]);
  });

  it("leaves the base-branch guards out: they stay .mjs (decision 7)", () => {
    expect(ratchetErrors(BASE_GUARDS, [])).toEqual([]);
    expect(ratchetErrors(["tools/ci/tree-covered.mjs"], [])).toEqual([
      "tools/ci/tree-covered.mjs is new: write it as .ts (ADR-025)",
    ]);
  });

  it("reads one path per line and skips comments and blank lines", () => {
    expect(readAllowlist("# why\n\ntools/a/x.mjs\n  tools/b/y.mjs  \n")).toEqual([
      "tools/a/x.mjs",
      "tools/b/y.mjs",
    ]);
  });

  it("lists exactly the .mjs files git tracks under tools/ and in vimma-core, sorted", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "--", "tools", CORE_TESTS, CORE_SRC], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    const listed = readAllowlist(readFileSync(LIST, "utf8"));
    expect(ratchetErrors(tracked, listed)).toEqual([]);
    expect(listed).toEqual([...listed].sort());
  });
});
