// `[unbind] all` and `[unbind] <mode> = "all"` in config.toml (docs/specs/unbind-all.md
// behaviour 7): `all` takes true or false, a mode a list of keys or "all", and every other value
// is an error at its line with a suggestion where one is close.
import { describe, test, expect } from "vitest";
import { parseConfig } from "../src/config/config.ts";

/** [line, path, message, suggestion?] for each error, or "ok" when the file loads. */
function problems(...lines: string[]) {
  const r = parseConfig(["# config.toml", ...lines].join("\n") + "\n");
  if (r.config) {
    expect(r.errors).toEqual([]);
    return "ok";
  }
  return r.errors.map((e) => [e.line, e.path, e.message, ...(e.suggestion ? [e.suggestion] : [])]);
}

describe("config.toml: [unbind] all", () => {
  test('[unbind] all takes a boolean, a mode takes a list or "all"; other values fail with a suggestion', () => {
    expect(problems("[unbind]", "all = true")).toBe("ok");
    expect(problems("[unbind]", "all = false")).toBe("ok");
    expect(problems("[unbind]", 'normal = "all"', 'pdf = "all"')).toBe("ok");
    expect(problems("[unbind]", "all = true", 'visual = ["y"]', 'insert = "all"')).toBe("ok");
    expect(problems("[unbind]", 'all = "yes"')).toEqual([
      [3, "unbind.all", "expected true or false, got a string"],
    ]);
    expect(problems("[unbind]", 'normal = "al"')).toEqual([
      [3, "unbind.normal", 'expected a list of keys or "all", got a string', "all"],
    ]);
    expect(problems("[unbind]", "normal = true")).toEqual([
      [3, "unbind.normal", 'expected a list of keys or "all", got a boolean'],
    ]);
    expect(problems("[unbind]", "al = true")).toEqual([
      [3, "unbind.al", 'unknown mode "al"', "all"],
    ]);
  });

  test("the switch reaches the keymap the config loads", () => {
    const r = parseConfig('[unbind]\nall = true\n\n[modal.normal]\nx = "tab.close"\n');
    expect(r.errors).toEqual([]);
    const seqs = r.keymap?.sequences("normal").map((s) => s.seq);
    expect(seqs).toContain("x");
    expect(seqs).not.toContain("j");
  });
});
