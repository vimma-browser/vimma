/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { transformSync } from "amaro";
import * as espree from "espree";
import { describe, expect, it } from "vitest";

import { ACTIONS } from "../../packages/vimma-core/src/keys/actions.ts";
import { COMMANDS } from "../../packages/vimma-core/src/keys/cmdline.ts";
import { formatConfigTemplate } from "../../packages/vimma-core/src/config/defaults.ts";
import { CHAPTERS } from "../../packages/vimma-core/src/system/setup-steps.ts";
import { HALVES, LESSONS } from "../../packages/vimma-core/src/system/tutor.ts";

// What Vimma itself shows describes its keys in its own terms: the tutorial, the key list, the
// setup pages, the config template and every other text the browser renders name no other editor,
// terminal tool, browser, browser extension or AI product. A comparison helps a newcomer only if
// they know the other program, and it goes stale when that program changes; the README, the guide
// and vimma.dev keep the Vim- and tmux-style framing, where readers choose the browser.
//
// Firefox is not in the list: it is the engine, and its settings, about:config and its import
// wizard are named by it. The names the check allows (ALLOWED) are those of programs and API
// formats Vimma works with, which the reader has to recognise to choose one.

/** Other programs' names, as words: `Vimma` is not `Vim`, and `chrome://` is not a name. */
const NAMES =
  /\b(?:[Vv]im|Neovim|nvim|Emacs|tmux|qutebrowser|Vimium|Tridactyl|Surfingkeys|Chrome|Chromium|Brave|Edge|Opera|Vivaldi|Safari|Arc|Zen|ChatGPT|OpenAI|Claude|Gemini|Copilot|Perplexity|Codex|Mistral|opencode)\b(?!:\/\/)/g;

/** The API format a model endpoint speaks, which the reader picks by that name anywhere. */
const API_FORMAT = /\bOpenAI-compatible\b/g;

/**
 * Strings that name another program because Vimma works with it, by file: the agent CLIs the chat
 * window runs, which the reader picks by name, and the built-in agent's tool text, which only the
 * model reads (generated from vimma-ctl's MCP tools).
 */
const ALLOWED: Readonly<Record<string, RegExp>> = {
  "packages/vimma-core/src/agent/agent-cli.ts": /^(?:Claude Code|Codex|Gemini CLI|Mistral Vibe)$/,
  "packages/vimma-core/src/agent/agent-tools-data.ts": /\bas Vim writes them\b/,
  // the browser console's lines for a developer, naming the CLI whose files were not removed
  "src/browser/base/content/vimma/agent/AgentCli.sys.mts": /^vimma agent: Gemini CLI's/,
};

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Every string inside `value`, however deep. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

/**
 * The text a reader sees on a page of ours: what lies between its tags, outside comments, so that
 * attribute values (the CSP names `chrome:`) are not read. A scan, not a sanitizer: the pages are
 * our own files, and nothing it returns is rendered.
 */
function pageText(html: string): string {
  const parts: string[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    parts.push(html.slice(at, open === -1 ? html.length : open));
    if (open === -1) break;
    const comment = html.startsWith("<!--", open);
    const close = comment ? html.indexOf("-->", open + 4) : html.indexOf(">", open + 1);
    if (close === -1) break;
    at = close + (comment ? 3 : 1);
  }
  return parts.join(" ");
}

const names = (text: string) => text.replace(API_FORMAT, "").match(NAMES);
const named = (texts: readonly string[]) => texts.filter(names);

describe("Vimma's own text names no other program", () => {
  it("the tutorial: its parts, titles, goals, steps, notes and lines before the steps", () => {
    expect(named(strings(HALVES))).toEqual([]);
    expect(named(LESSONS.flatMap((l) => strings({ ...l, check: null })))).toEqual([]);
  });

  it("the key list's action descriptions and the command line's", () => {
    expect(named(ACTIONS.map((a) => a.description))).toEqual([]);
    expect(named(strings(COMMANDS))).toEqual([]);
  });

  it("the setup pages and the config template", () => {
    expect(named(strings(CHAPTERS))).toEqual([]);
    expect(named(formatConfigTemplate().split("\n"))).toEqual([]);
  });

  // The guard for new text: every string and template literal in vimma-core and the browser
  // modules, as tokens, so that a comment that compares with tmux or Vim (the reason for a key)
  // stays allowed. A test's strings are not read: only these folders ship.
  it("every string in vimma-core's and the browser modules' source", () => {
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "packages/vimma-core/src/*.ts",
        "src/browser/base/content/vimma/*.mts",
        "src/browser/base/content/vimma/*.js",
      ],
      { cwd: ROOT, encoding: "utf8" },
    )
      .split("\n")
      .filter((f) => f && !f.includes("/vendor/") && !f.endsWith(".d.ts"));
    expect(files.length).toBeGreaterThan(100);
    const found: string[] = [];
    for (const file of files) {
      const source = readFileSync(ROOT + file, "utf8");
      // A string token is a slice of the source, quotes included, so a name with word boundaries
      // in it has them in the source too: a file whose text names no program has no string that
      // does. About one file in six names one, mostly in comments; tokenizing every file took
      // this test past five seconds on a loaded CI runner with coverage on.
      if (!names(source)) continue;
      // strip-only keeps every offset, so the lines reported are the source's
      const js = transformSync(source, { mode: "strip-only" }).code;
      // offsets, not lines: a line for every token cost a third of the tokenizing
      const tokens = espree.tokenize(js, {
        ecmaVersion: "latest",
        sourceType: "module",
        range: true,
      });
      for (const t of tokens) {
        if (t.type !== "String" && t.type !== "Template") continue;
        if (!names(t.value) || ALLOWED[file]?.test(t.value.slice(1, -1))) continue;
        const line = js.slice(0, t.range?.[0]).split("\n").length;
        found.push(`${file}:${line}: ${t.value}`);
      }
    }
    expect(found).toEqual([]);
  });

  it("the text of Vimma's own pages", () => {
    const pages = execFileSync("git", ["ls-files", "src/browser/base/content/vimma/*.html"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    expect(pages.length).toBeGreaterThan(5);
    const found = pages.flatMap((page) => {
      const text = pageText(readFileSync(ROOT + page, "utf8"));
      return names(text) ? [`${page}: ${names(text)?.join(", ")}`] : [];
    });
    expect(found).toEqual([]);
  });
});
