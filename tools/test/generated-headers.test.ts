// A generated file's header names the sources it was made from, so a reader knows which file to
// edit instead. A source that is renamed (vimma-core's .mjs to .ts, ADR-027) leaves the header
// naming a file that is gone; this test reads every tracked header and checks each path in it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HEADER = /Generated (from|by) /;
const PATH = /[\w./-]+\.(?:mjs|ts|js|rs|py|json|mn)\b/g;
// A path in a header that is not under the repository root is short for one under core's src
// ("`packages/vimma-core/src/keys/actions.ts` and `config/defaults.ts`").
const BASES = ["", "packages/vimma-core/src/"];

/** Every tracked file's header lines: `file:line` -> the line's text. */
function headerLines(): Map<string, string> {
  const out = execFileSync("git", ["grep", "-n", "-E", HEADER.source], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const lines = new Map<string, string>();
  for (const row of out.split("\n").filter(Boolean)) {
    const [file = "", line = "", ...text] = row.split(":");
    // Snapshots repeat a generator's output; the generator's own source is checked instead.
    if (file.endsWith(".snap")) continue;
    lines.set(`${file}:${line}`, text.join(":"));
  }
  return lines;
}

describe("generated file headers", () => {
  it("name only sources that exist", () => {
    const lines = headerLines();
    expect(lines.size).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const [where, text] of lines) {
      for (const path of text.match(PATH) ?? []) {
        if (!BASES.some((base) => existsSync(join(ROOT, base, path)))) {
          missing.push(`${where}: ${path}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("are read from the generated bindings and defaults", () => {
    const lines = headerLines();
    for (const file of [
      "docs/bindings.md",
      "docs/bindings.json",
      "packages/vimma-core/defaults.toml",
    ]) {
      expect([...lines.keys()].some((k) => k.startsWith(`${file}:`))).toBe(true);
      expect(readFileSync(join(ROOT, file), "utf8")).toMatch(HEADER);
    }
  });
});
