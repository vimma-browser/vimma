// The caps of recordings and recorded services in `[mcp]` (docs/specs/recorded-apis.md,
// behaviours 34 and 35): four integer keys, each an error outside its bounds, none of which turns
// its cap off. docs/security/08-config-toml.md F12.
import { describe, expect, test } from "vitest";
import { MCP_BOUNDS, parseConfig, reloadConfig } from "../src/config/config.mjs";
import {
  DEFAULT_CONFIG,
  formatConfigTemplate,
  formatDefaultsToml,
} from "../src/config/defaults.mjs";

// A config.toml whose first line is a comment, so the key's error is on line 3.
const cfg = (...lines: string[]) => ["# config.toml", ...lines].join("\n") + "\n";

/** [line, path, message] for each error, or "ok" when the file is valid. */
function problems(text: string) {
  const r = parseConfig(text);
  if (r.config) {
    expect(r.errors).toEqual([]);
    return "ok";
  }
  return r.errors.map((e) => [e.line, e.path, e.message]);
}

const KEYS = [
  ["record_max_minutes", "recordMaxMinutes", 30, 1, 120, " (minutes)"],
  ["record_max_requests", "recordMaxRequests", 1000, 10, 5000, " (requests)"],
  ["recorded_reads_per_day", "recordedReadsPerDay", 1000, 1, 5000, " (per day)"],
  ["recorded_writes_per_day", "recordedWritesPerDay", 200, 0, 1000, " (per day)"],
] as const;

describe("[mcp]'s caps of recordings and recorded services (recorded-apis behaviour 34)", () => {
  test("the defaults: 30 minutes, 1,000 requests, 1,000 reads and 200 writes a day", () => {
    const mcp = parseConfig("").config?.mcp;
    expect(mcp).toMatchObject({
      recordMaxMinutes: 30,
      recordMaxRequests: 1000,
      recordedReadsPerDay: 1000,
      recordedWritesPerDay: 200,
    });
    expect(DEFAULT_CONFIG.mcp).toMatchObject({
      record_max_minutes: 30,
      record_max_requests: 1000,
      recorded_reads_per_day: 1000,
      recorded_writes_per_day: 200,
    });
  });

  test("each key takes its own bounds and no more", () => {
    for (const [key, field, , min, max, unit] of KEYS) {
      expect(MCP_BOUNDS[field]).toEqual({ min, max });
      const message = `must be an integer between ${min} and ${max}${unit}`;
      expect(problems(cfg("[mcp]", `${key} = ${min}`))).toBe("ok");
      expect(problems(cfg("[mcp]", `${key} = ${max}`))).toBe("ok");
      expect(problems(cfg("[mcp]", `${key} = ${min - 1}`))).toEqual([[3, `mcp.${key}`, message]]);
      expect(problems(cfg("[mcp]", `${key} = ${max + 1}`))).toEqual([[3, `mcp.${key}`, message]]);
      expect(parseConfig(cfg("[mcp]", `${key} = ${min}`)).config?.mcp[field]).toBe(min);
      expect(parseConfig(cfg("[mcp]", `${key} = ${max}`)).config?.mcp[field]).toBe(max);
    }
  });

  test("each key is an integer: a float, a string or a boolean is an error", () => {
    for (const [key] of KEYS) {
      for (const [v, got] of [
        ["12.5", "a float"],
        ['"30"', "a string"],
        ["true", "a boolean"],
      ]) {
        expect(problems(cfg("[mcp]", `${key} = ${v}`))).toEqual([
          [3, `mcp.${key}`, `expected an integer, got ${got}`],
        ]);
      }
    }
  });

  test("no value turns a cap off: -1 and inf are errors, and 0 is a cap only for writes", () => {
    for (const [key] of KEYS) {
      expect(problems(cfg("[mcp]", `${key} = inf`))).toEqual([
        [3, `mcp.${key}`, "expected an integer, got a float"],
      ]);
    }
    for (const [key, , , min, max, unit] of KEYS) {
      const message = `must be an integer between ${min} and ${max}${unit}`;
      expect(problems(cfg("[mcp]", `${key} = -1`))).toEqual([[3, `mcp.${key}`, message]]);
      if (min > 0) {
        expect(problems(cfg("[mcp]", `${key} = 0`))).toEqual([[3, `mcp.${key}`, message]]);
      }
    }
    // 0 writes a day lets no recorded service write: a cap at its tightest, not off.
    expect(parseConfig(cfg("[mcp]", "recorded_writes_per_day = 0")).config?.mcp).toMatchObject({
      recordedWritesPerDay: 0,
    });
  });

  test("an error in a cap keeps the config last loaded in force, as for every [mcp] key", () => {
    const first = reloadConfig(null, cfg("[mcp]", "recorded_reads_per_day = 50")).active;
    expect(first.config.mcp.recordedReadsPerDay).toBe(50);
    const r = reloadConfig(first, cfg("[mcp]", "recorded_reads_per_day = 5001"));
    expect(r.kept).toBe(true);
    expect(r.active).toBe(first);
    expect(r.errors).toEqual([
      expect.objectContaining({
        line: 3,
        path: "mcp.recorded_reads_per_day",
        message: "must be an integer between 1 and 5000 (per day)",
      }),
    ]);
    // A valid change applies at the next read (behaviour 35).
    const next = reloadConfig(first, cfg("[mcp]", "recorded_reads_per_day = 70"));
    expect(next.kept).toBe(false);
    expect(next.active.config.mcp.recordedReadsPerDay).toBe(70);
  });

  test("defaults.toml and the :config template list the four keys with their defaults and bounds", () => {
    // The feature is on in every build, so the reference names the keys a user may set
    // (CONTRIBUTING.md, "Unfinished features": they were left out while it was behind a pref).
    const notes = {
      record_max_minutes: ":api record stops after this many minutes (1–120)",
      record_max_requests: ":api record stops after this many requests (10–5000)",
      recorded_reads_per_day: "reads a recorded service may make a day (1–5000)",
      recorded_writes_per_day: "its writes a day; 0 allows none (0–1000)",
    };
    const defaults = formatDefaultsToml().split("\n");
    // The template is the same reference with every line commented out.
    const template = formatConfigTemplate().split("\n");
    for (const [key, , value] of KEYS) {
      // `key = value`, spaces, `# note`: the note's column differs between the two.
      const is = (l: string) => {
        const [code, note, ...more] = l.split(/ +# /);
        return code === `${key} = ${value}` && note === notes[key] && more.length === 0;
      };
      expect(defaults.filter(is), key).toHaveLength(1);
      expect(
        template.filter((l) => l.startsWith("# ") && is(l.slice(2))),
        key,
      ).toHaveLength(1);
    }
    // In [mcp], after the other limits on API calls.
    const at = (key: string) => defaults.findIndex((l) => l.startsWith(`${key} =`));
    expect(at("record_max_minutes")).toBeGreaterThan(at("save_max_chars"));
    expect(
      defaults.slice(at("save_max_chars"), at("recorded_writes_per_day")).join("\n"),
    ).not.toMatch(/^\[|^# \[/m);
    // What the reference shows is what an empty file resolves to.
    for (const [key, field, value] of KEYS) {
      expect(parseConfig(formatDefaultsToml()).config?.mcp[field], key).toBe(value);
    }
  });
});
