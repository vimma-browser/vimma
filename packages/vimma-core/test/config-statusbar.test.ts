// docs/specs/statusbar-load-progress.md behaviour 1: `[statusbar] progress`.
import { describe, test, expect } from "vitest";
import { parseConfig } from "../src/config/config.ts";
import { DEFAULT_CONFIG, formatDefaultsToml } from "../src/config/defaults.ts";

import type { ResolvedConfig } from "../src/config/config.ts";

const cfg = (...lines: string[]) => ["# config.toml", ...lines].join("\n") + "\n";

function ok(text: string) {
  const r = parseConfig(text);
  expect(r.errors).toEqual([]);
  return r.config as ResolvedConfig;
}

function errors(text: string) {
  const r = parseConfig(text);
  expect(r.config).toBeNull();
  return r.errors.map((e) => ({
    line: e.line,
    path: e.path,
    message: e.message,
    ...(e.suggestion ? { suggestion: e.suggestion } : {}),
  }));
}

const MESSAGE = 'must be "off", "line", "percent" or "both"';

describe("[statusbar] progress", () => {
  test('defaults to "off"', () => {
    expect(ok(cfg()).statusbar.progress).toBe("off");
    expect(DEFAULT_CONFIG.statusbar).toMatchObject({ progress: "off" });
    expect(formatDefaultsToml()).toMatch(/^\[statusbar\]\n(#.*\n|\w+ = .*\n)*progress = "off"/m);
  });

  test.each([["off"], ["line"], ["percent"], ["both"]])('"%s" is accepted', (v) => {
    expect(ok(cfg("[statusbar]", `progress = "${v}"`)).statusbar.progress).toBe(v);
  });

  test("keeps tab beside it", () => {
    expect(ok(cfg("[statusbar]", "tab = false", 'progress = "line"')).statusbar).toEqual({
      tab: false,
      progress: "line",
    });
  });

  test("any other value is an error that names the four, with the nearest when close", () => {
    expect(errors(cfg("[statusbar]", 'progress = "lines"'))).toEqual([
      { line: 3, path: "statusbar.progress", message: MESSAGE, suggestion: "line" },
    ]);
    expect(errors(cfg("[statusbar]", 'progress = "on"'))).toEqual([
      { line: 3, path: "statusbar.progress", message: MESSAGE, suggestion: "off" },
    ]);
  });

  test.each([
    ["true", "a boolean"],
    ["1", "an integer"],
  ])("progress = %s is a type error", (v, got) => {
    expect(errors(cfg("[statusbar]", `progress = ${v}`))).toEqual([
      { line: 3, path: "statusbar.progress", message: `expected a string, got ${got}` },
    ]);
  });

  test("an unknown key suggests the nearest", () => {
    expect(errors(cfg("[statusbar]", 'progres = "line"'))).toEqual([
      {
        line: 3,
        path: "statusbar.progres",
        message: 'unknown key "progres"',
        suggestion: "progress",
      },
    ]);
  });
});
