import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../test/temp-dir.ts";
import { bundledNotes, writeNotes } from "../whats-new.ts";

// The build step of spec whats-new (decisions 3, 4 and 12): CHANGELOG.md's newest releases as
// JSON in the build, hand-written lines first, then release-please's Added, Changed and Fixed.

const fixture = readFileSync(new URL("fixtures/CHANGELOG.md", import.meta.url), "utf8");
const changelog = readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
const manifest = JSON.parse(
  readFileSync(new URL("../../../.release-please-manifest.json", import.meta.url), "utf8"),
) as Record<string, string>;

/** A changelog of `n` releases, 0.1.n down to 0.1.1, in release-please's format. */
function releases(n: number): string {
  const entries = Array.from({ length: n }, (_, i) => {
    const v = n - i;
    return [
      `## [0.1.${v}](https://github.com/vimma-browser/vimma/compare/v0.1.${v - 1}...v0.1.${v}) · Firefox 161.0 (2026-11-${String(v).padStart(2, "0")})`,
      "",
      "",
      "### Fixed",
      "",
      `* fix ${v} ([abcdef${v}](https://github.com/vimma-browser/vimma/commit/abcdef${v}))`,
      "",
    ].join("\n");
  });
  return ["# Changelog", "", "## [Unreleased]", "", ...entries].join("\n");
}

describe("bundledNotes", () => {
  const notes = bundledNotes(fixture);
  const [newest, middle, oldest] = notes.releases;

  it("lists the releases newest first with their date and Firefox version", () => {
    expect(notes.releases.map((r) => [r.version, r.date, r.firefox])).toEqual([
      ["0.5.2", "2026-12-09", "162.0"],
      ["0.5.1", "2026-12-07", null],
      ["0.5.0", "2026-12-01", "161.0.1"],
    ]);
  });

  it("keeps the hand-written lines apart from release-please's, joined across lines", () => {
    expect(newest?.highlights).toEqual([
      "**keys:** a hand-written line that says what users see, with `code` and a link that " +
        "continues on the next line (#21)",
    ]);
    expect(middle?.highlights).toEqual([
      "A hand-written security line about `[keys] prefix` (#19).",
    ]);
  });

  it("keeps release-please's Added, Changed and Fixed lists, with link targets and commits dropped", () => {
    expect(newest?.added).toEqual([
      "**hints:** type link text to filter hints (#24), closes #20",
      "a line without a scope <script>alert(1)</script>",
    ]);
    expect(newest?.changed).toEqual(["Firefox 162.0 (MFSA 2026-136) (#22), closes #23"]);
    expect(newest?.fixed).toEqual([
      "**keys:** ]s and [s step between splits (#806), closes #682",
      "**apis:** a fix (#25)",
    ]);
  });

  it("drops the sections release-please hides", () => {
    expect(JSON.stringify(notes)).not.toContain("hidden section");
  });

  it("marks a release that fixes security issues", () => {
    // 0.5.2 by its Firefox advisory, 0.5.1 by its Security section.
    expect(notes.releases.map((r) => r.security)).toEqual([true, true, false]);
  });

  it("carries an empty release", () => {
    expect(oldest).toMatchObject({ highlights: [], added: [], changed: [], fixed: [] });
  });

  it("carries the lines under [Unreleased] apart, without a version", () => {
    expect(notes.unreleased).toEqual([
      "**pages:** a line under `[Unreleased]`, which a source build lists (#30)",
    ]);
  });

  it("keeps the newest 20 releases", () => {
    const many = bundledNotes(releases(23));
    expect(many.releases).toHaveLength(20);
    expect(many.releases[0]?.version).toBe("0.1.23");
    expect(many.releases.at(-1)?.version).toBe("0.1.4");
    expect(bundledNotes(releases(3)).releases).toHaveLength(3);
  });

  it.each([
    ["no [Unreleased] heading", fixture.replace("## [Unreleased]", "## Unreleased")],
    ["no release", "# Changelog\n\n## [Unreleased]\n"],
    ["a release without a date", fixture.replace(" · Firefox 162.0 (2026-12-09)", "")],
  ])("fails on a changelog with %s", (_name, markdown) => {
    expect(() => bundledNotes(markdown)).toThrow(/CHANGELOG/);
  });
});

describe("the real CHANGELOG.md", () => {
  const notes = bundledNotes(changelog);

  it("parses, newest release first, as release-please wrote it", () => {
    expect(notes.releases.length).toBe(Math.min(20, changelog.match(/^## \[\d/gm)?.length ?? 0));
    expect(notes.releases[0]?.version).toBe(manifest["."]);
    for (const r of notes.releases) {
      expect(r.date, r.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.firefox, r.version).toMatch(/^\d+\.\d+/);
    }
  });

  it("holds no link target, only the text", () => {
    const lines = [
      notes.unreleased,
      ...notes.releases.flatMap((r) => [r.highlights, r.added, r.changed, r.fixed]),
    ].flat();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toMatch(/\]\(|\(\[#\d/);
  });
});

describe("writeNotes", () => {
  it("writes whats-new.json, which parses back to the notes", () => {
    const dir = join(tempDir("vimma-whats-new-"), "out");
    const file = writeNotes(fixture, dir);
    expect(file).toBe(join(dir, "whats-new.json"));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(bundledNotes(fixture));
  });
});
