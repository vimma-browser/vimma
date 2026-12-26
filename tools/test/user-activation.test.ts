/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/security/12-agents-mcp.md M26 and docs/specs/m1-hints.md (issue #1303): the user's own hint
// gives the page their transient user activation, and nothing else in Vimma can. Over every file
// of src/browser/base/content/vimma/ (comments left out, as they may name what is avoided): the
// calls that give activation are only in actors/user-gesture.mjs, the message that asks for it
// is only in the parent and child actors, and the functions that send it are called only from
// the host and its hint mode (host/hint-ops.mjs, which only the host imports), whose hint keys
// are typed in chrome. browser_vimma_security_invariants.ts checks the
// same chain inside those files.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { modulePath } from "../sync-browser.ts";
import { tempDir } from "./temp-dir.ts";

const VIMMA = fileURLToPath(new URL("../../src/browser/base/content/vimma/", import.meta.url));

/** `text` without its comments. */
const strip = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

/**
 * Each source file under `dir` with its code, comments stripped, by the path it is served at: a
 * module written as `<path>.mts` as `<path>.mjs` (docs/specs/browser-typescript.md). `core/` is
 * vimma-core's copy and `erased/` sync-browser's copy of the .mts modules.
 */
function sources(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const all = readdirSync(dir, { recursive: true, encoding: "utf8" });
  const read = (f: string) =>
    /\.(m?js|mts|html|xhtml)$/.test(f) && !f.endsWith(".d.mts") && !/^(core|erased)\//.test(f);
  for (const file of all.filter(read)) {
    const name = modulePath(file);
    if (out.has(name)) throw new Error(`${name} has two sources, .mjs and .mts`);
    out.set(name, strip(readFileSync(join(dir, file), "utf8")));
  }
  return out;
}

/** The files of `files` whose code matches `pattern`, sorted. */
function filesWith(files: Map<string, string>, pattern: RegExp): string[] {
  return [...files]
    .filter(([, code]) => pattern.test(code))
    .map(([file]) => file)
    .sort();
}

/** The rules, as functions of a tree's files, so that the test can show each one failing. */
const rules = {
  activation: (files: Map<string, string>) =>
    filesWith(files, /\bsetHandlingUserInput\b|\bnotifyUserGestureActivation\b/),
  message: (files: Map<string, string>) =>
    filesWith(files, /Vimma:ActivateHint|VimmaFrameHints:Press/),
  callers: (files: Map<string, string>) =>
    filesWith(files, /\.activateHint\(|\b_hintKey\(|\bHintOps\.key\(/),
  frameHints: (files: Map<string, string>) => filesWith(files, /VimmaFrameHints/),
};

describe("user activation comes only from the user's hint (M26, #1303)", () => {
  const tree = sources(VIMMA);

  it("reads the tree", () => {
    expect(tree.size).toBeGreaterThan(50);
    expect(tree.has("actors/user-gesture.mjs")).toBe(true);
  });

  it("only actors/user-gesture.mjs gives a page user activation", () => {
    expect(rules.activation(tree)).toEqual(["actors/user-gesture.mjs"]);
  });

  it("only the parent and child actors name Vimma:ActivateHint and VimmaFrameHints:Press", () => {
    expect(rules.message(tree)).toEqual([
      "actors/VimmaActors.sys.mjs",
      "actors/VimmaChild.sys.mjs",
      "actors/VimmaFrameHintsChild.sys.mjs",
    ]);
  });

  // security.md M92 and K18: an agent's collection never asks an extension's frame; only the
  // user's own f, in VimmaActors, names its actor.
  it("only VimmaActors and the frame's own child name the VimmaFrameHints actor", () => {
    expect(rules.frameHints(tree)).toEqual([
      "actors/VimmaActors.sys.mjs",
      "actors/VimmaFrameHintsChild.sys.mjs",
    ]);
  });

  it("only the host and its hint mode call activateHint, _hintKey and HintOps.key", () => {
    expect(rules.callers(tree)).toEqual(["host/VimmaHost.sys.mjs", "host/hint-ops.mjs"]);
  });

  // docs/specs/browser-typescript.md: a module written as .mts is read under the URL it is served
  // at, and sync-browser's erased copy of it is not read a second time.
  it("reads a .mts module under its .mjs name, and not its erased copy", () => {
    const dir = tempDir("vimma-user-activation-");
    mkdirSync(join(dir, "actors"));
    mkdirSync(join(dir, "erased/actors"), { recursive: true });
    const code =
      "export function press(w: Window): void {\n  w.windowUtils.setHandlingUserInput(true);\n}\n";
    writeFileSync(join(dir, "actors/user-gesture.mts"), code);
    writeFileSync(join(dir, "erased/actors/user-gesture.mjs"), code);
    expect(rules.activation(sources(dir))).toEqual(["actors/user-gesture.mjs"]);
  });

  // Two sources for one module would hide one of them under the shared name.
  it("refuses a module with both a .mjs and a .mts source", () => {
    const dir = tempDir("vimma-user-activation-twin-");
    mkdirSync(join(dir, "actors"));
    writeFileSync(join(dir, "actors/a.mjs"), "x.setHandlingUserInput(true);\n");
    writeFileSync(join(dir, "actors/a.mts"), "export {};\n");
    expect(() => sources(dir)).toThrow("actors/a.mjs has two sources");
  });

  it("each rule names a file that breaks it", () => {
    const broken = new Map(tree);
    broken.set(
      "ctl/AgentStray.sys.mjs",
      'win.windowUtils.setHandlingUserInput(true);\nactor.sendQuery("Vimma:ActivateHint", {});\n' +
        'VimmaActors.activateHint(target);\nwg.getActor("VimmaFrameHints");\n',
    );
    expect(rules.activation(broken)).toContain("ctl/AgentStray.sys.mjs");
    expect(rules.message(broken)).toContain("ctl/AgentStray.sys.mjs");
    expect(rules.callers(broken)).toContain("ctl/AgentStray.sys.mjs");
    expect(rules.frameHints(broken)).toContain("ctl/AgentStray.sys.mjs");
    // Hint mode's key function, called from outside the host, is a caller too.
    const keyCaller = new Map([["ctl/AgentKeys.sys.mjs", "HintOps.key(host, state, chord);\n"]]);
    expect(rules.callers(keyCaller)).toEqual(["ctl/AgentKeys.sys.mjs"]);
    // A mention in a comment is not a call.
    const note = strip("// setHandlingUserInput, Vimma:ActivateHint, x.activateHint(\n");
    const commented = new Map([["b.mjs", note]]);
    expect([rules.activation, rules.message, rules.callers].map((r) => r(commented))).toEqual([
      [],
      [],
      [],
    ]);
  });
});
