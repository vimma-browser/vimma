/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ADR-025 decision 1: Node code under tools/ is TypeScript. Its .mjs files moved to .ts area by
// area (#946), and so did vimma-core's tests (#1114) and, since ADR-027, its modules (#1246):
// sync-core erases a .ts module's types on the way to Firefox. With every one moved, a .mjs, .js
// or .cjs file there fails here. Outside the rule: the hooks of tools/claude-plugin and the guards
// workflows run from the base branch (BASE_GUARDS), which stay .mjs (decision 7), a script a
// browser page loads, which is a .js file in a fixtures/ folder, and the vendored TOML parser,
// third-party text kept unchanged (ADR-027, decision 1). The plugin's tests are inside the rule:
// only Vitest runs them, on the engines' Node.
//
// ADR-028: the browser modules under src/browser/base/content/vimma/ moved to .mts the same way
// (#2174), so a .mjs module there fails too. core/ and erased/ are copies that sync-core and
// sync-browser write.
//
// ADR-029, decision 14: the mochitests and their head files move to .ts the same way (#2443).
// mochitest-js-allowlist.txt lists the `browser_vimma_*.js` and `head*.js` files still waiting
// under tests/browser/: a new one fails, so a new test is .ts, and so does a listed one that is
// gone, so the list only shrinks. The scripts pages load (`file_vimma_*.js`), the .sjs handlers
// and the fake agents stay as they are (decision 9).
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** The browser modules' folder. */
const VIMMA = "src/browser/base/content/vimma/";
/** vimma-core's tests: Vitest alone loads them. */
const CORE_TESTS = "packages/vimma-core/test/";
/** vimma-core's modules, which sync-core erases for Firefox (ADR-027); vendor/ is outside. */
const CORE_SRC = "packages/vimma-core/src/";
const CORE_VENDOR = "packages/vimma-core/src/vendor/";
/** The mochitests' folder, and the list of its JavaScript tests and head files left to convert. */
const MOCHITESTS = "tests/browser/";
const MOCHITEST_LIST = new URL("mochitest-js-allowlist.txt", import.meta.url);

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

/** What breaks the rule: Node JavaScript under tools/ or in vimma-core. */
function ratchetErrors(tracked: string[]): string[] {
  return tracked.filter(nodeJavaScript).map((p) => `${p} is new: write it as .ts (ADR-025)`);
}

/** Whether a tracked path is a browser module the rule covers: .mjs outside core/ and erased/. */
function browserModule(p: string): boolean {
  if (!p.startsWith(VIMMA) || !p.endsWith(".mjs")) return false;
  const rest = p.slice(VIMMA.length);
  return !rest.startsWith("core/") && !rest.startsWith("erased/");
}

/** What breaks the browser rule: a .mjs module outside core/ and erased/. */
function browserRatchetErrors(tracked: string[]): string[] {
  return tracked.filter(browserModule).map((p) => `${p} is new: write it as .mts (ADR-028)`);
}

/** The listed paths: one per line, `#` starts a comment line. */
function readAllowlist(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

/** Whether a tracked path is a JavaScript test or head file under tests/browser/. */
function mochitestJavaScript(p: string): boolean {
  if (!p.startsWith(MOCHITESTS)) return false;
  return /^(?:browser_vimma_[^/]*|head[^/]*)\.js$/.test(p.slice(MOCHITESTS.length));
}

/** What breaks the mochitest ratchet: a .js test or head file off the list, a listed one gone. */
function mochitestRatchetErrors(tracked: string[], listed: string[]): string[] {
  const js = tracked.filter(mochitestJavaScript);
  return [
    ...js.filter((p) => !listed.includes(p)).map((p) => `${p} is new: write it as .ts (ADR-029)`),
    ...listed
      .filter((p) => !js.includes(p))
      .map(
        (p) => `${p} is listed but not tracked: take it off tools/test/mochitest-js-allowlist.txt`,
      ),
  ];
}

describe("the mochitests left as JavaScript (ADR-029, #2443)", () => {
  it("fails on a new .js test or head file and on a listed one that is gone", () => {
    const T = MOCHITESTS;
    const tracked = [
      `${T}browser_vimma_old.js`,
      `${T}browser_vimma_new.js`,
      `${T}head_vimma_new.js`,
      `${T}browser_vimma_moved.ts`,
      `${T}head.ts`,
      `${T}file_vimma_page.js`,
      `${T}file_vimma_handler.sjs`,
      `${T}browser.toml`,
      "tests/e2e/fixtures/bench-shop/app.js",
    ];
    const listed = [`${T}browser_vimma_old.js`, `${T}browser_vimma_moved.js`, `${T}head.js`];
    expect(mochitestRatchetErrors(tracked, listed)).toEqual([
      `${T}browser_vimma_new.js is new: write it as .ts (ADR-029)`,
      `${T}head_vimma_new.js is new: write it as .ts (ADR-029)`,
      `${T}browser_vimma_moved.js is listed but not tracked: take it off tools/test/mochitest-js-allowlist.txt`,
      `${T}head.js is listed but not tracked: take it off tools/test/mochitest-js-allowlist.txt`,
    ]);
  });

  it("lists exactly the .js tests and head files git tracks, sorted", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "--", MOCHITESTS], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    const listed = readAllowlist(readFileSync(MOCHITEST_LIST, "utf8"));
    expect(listed.length).toBeGreaterThan(0);
    expect(new Set(listed).size).toBe(listed.length);
    expect(mochitestRatchetErrors(tracked, listed)).toEqual([]);
    expect(listed).toEqual([...listed].sort());
  });
});

describe("browser modules are .mts (ADR-028, #2174)", () => {
  it("fails on a browser .mjs module outside core/ and erased/", () => {
    const V = VIMMA;
    const tracked = [
      `${V}host/new.mjs`,
      `${V}actors/Foo.sys.mjs`,
      `${V}start/start.mts`,
      `${V}vimma.js`,
      `${V}core/keys.mjs`,
      `${V}erased/start/start.mjs`,
      "src/browser/branding/vimma/pref/x.mjs",
    ];
    expect(browserRatchetErrors(tracked)).toEqual([
      `${V}host/new.mjs is new: write it as .mts (ADR-028)`,
      `${V}actors/Foo.sys.mjs is new: write it as .mts (ADR-028)`,
    ]);
  });

  it("finds no browser .mjs module that git tracks", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "--", VIMMA], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(tracked.some((p) => p.endsWith(".mts"))).toBe(true);
    expect(browserRatchetErrors(tracked)).toEqual([]);
  });
});

describe("Node code under tools/ and vimma-core are .ts (ADR-025, ADR-027, #946, #1114, #1246)", () => {
  it("fails on a .mjs file under tools/, but not on a .ts one or one outside", () => {
    const tracked = ["tools/a/moved.ts", "tools/b/new.mjs", "src/x.mjs"];
    expect(ratchetErrors(tracked)).toEqual(["tools/b/new.mjs is new: write it as .ts (ADR-025)"]);
  });

  it("sees new .js and .cjs Node files too, but not a script a page loads from fixtures/", () => {
    const tracked = [
      "tools/b/new.js",
      "tools/b/new.cjs",
      "tools/promo/fixtures/probe.js",
      "tools/e2e/test/fixtures/page/app.js",
      "tools/b/fixtures/node-helper.mjs",
    ];
    expect(ratchetErrors(tracked)).toEqual([
      "tools/b/new.js is new: write it as .ts (ADR-025)",
      "tools/b/new.cjs is new: write it as .ts (ADR-025)",
      "tools/b/fixtures/node-helper.mjs is new: write it as .ts (ADR-025)",
    ]);
  });

  it("leaves tools/claude-plugin's hooks out: they stay .mjs (decision 7)", () => {
    expect(ratchetErrors(["tools/claude-plugin/hooks/guard.mjs"])).toEqual([]);
  });

  it("sees the plugin's tests: only Vitest runs them, on the engines' Node", () => {
    expect(ratchetErrors(["tools/claude-plugin/test/plugin.test.mjs"])).toEqual([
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
      ratchetErrors([
        "packages/vimma-core/test/keys.test.mjs",
        "packages/vimma-core/test/fuzz/harness.mjs",
        "packages/vimma-core/test/keys.test.ts",
        "packages/vimma-core/bench/cases.mjs",
        "packages/other/test/x.test.mjs",
      ]),
    ).toEqual([
      "packages/vimma-core/test/keys.test.mjs is new: write it as .ts (ADR-025)",
      "packages/vimma-core/test/fuzz/harness.mjs is new: write it as .ts (ADR-025)",
    ]);
  });

  it("sees vimma-core's modules, but not the vendored TOML parser (ADR-027, #1246)", () => {
    expect(
      ratchetErrors([
        "packages/vimma-core/src/keys/keys.mjs",
        "packages/vimma-core/src/panes/panes.mjs",
        "packages/vimma-core/src/panes/new.js",
        "packages/vimma-core/src/panes/layouts.ts",
        "packages/vimma-core/src/vendor/smol-toml/smol-toml.mjs",
      ]),
    ).toEqual([
      "packages/vimma-core/src/keys/keys.mjs is new: write it as .ts (ADR-025)",
      "packages/vimma-core/src/panes/panes.mjs is new: write it as .ts (ADR-025)",
      "packages/vimma-core/src/panes/new.js is new: write it as .ts (ADR-025)",
    ]);
  });

  it("leaves the base-branch guards out: they stay .mjs (decision 7)", () => {
    expect(ratchetErrors(BASE_GUARDS)).toEqual([]);
    expect(ratchetErrors(["tools/ci/tree-covered.mjs"])).toEqual([
      "tools/ci/tree-covered.mjs is new: write it as .ts (ADR-025)",
    ]);
  });

  it("finds no .mjs, .js or .cjs file the rule covers that git tracks", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "--", "tools", CORE_TESTS, CORE_SRC], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(tracked.some((p) => p.endsWith(".ts"))).toBe(true);
    expect(ratchetErrors(tracked)).toEqual([]);
  });
});
