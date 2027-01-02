// docs/specs/agent-help.md, behaviours 1 and 2 and decision 2: the index of the build's documents,
// one section per heading, keyed by file and anchor, built from the documents' text alone.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  GUIDE_FILES,
  guideIndex,
  headingAnchor,
  headingTitle,
  sectionBody,
  sectionText,
} from "../src/system/guide-index.ts";

const doc = (name: string) =>
  readFileSync(new URL(`../../../docs/${name}`, import.meta.url), "utf8");
const docs = () => GUIDE_FILES.map((file) => ({ file, text: doc(file) }));

describe("guide index", () => {
  test("guide_index_lists_every_heading_with_its_path_and_anchor", () => {
    const text = [
      "# Guide",
      "intro",
      "## Workspaces",
      "a workspace",
      "### Agent workspace",
      "#### Reading a page",
      "read it",
      "## The `[mcp]` caps, **again**",
      "### [Linked](https://example.com) title",
    ].join("\n");
    const index = guideIndex([
      { file: "guide.md", text },
      { file: "limits.md", text: "# Known limits\n\n## Features\nnone" },
    ]);
    expect(index.sections.map((s) => [s.number, s.file, s.anchor, s.level, s.title])).toEqual([
      [1, "guide.md", "guide", 1, "Guide"],
      [2, "guide.md", "workspaces", 2, "Workspaces"],
      [3, "guide.md", "agent-workspace", 3, "Agent workspace"],
      [4, "guide.md", "reading-a-page", 4, "Reading a page"],
      [5, "guide.md", "the-mcp-caps-again", 2, "The [mcp] caps, again"],
      [6, "guide.md", "linked-title", 3, "Linked title"],
      [7, "limits.md", "known-limits", 1, "Known limits"],
      [8, "limits.md", "features", 2, "Features"],
    ]);
    const reading = index.sections[3]!;
    expect(reading.parents).toEqual(["Guide", "Workspaces", "Agent workspace"]);
    expect(index.sections[4]!.parents).toEqual(["Guide"]);
    expect(index.sections[7]!.parents).toEqual(["Known limits"]);
    // Lines are 1-based; `body` ends at the next heading, `end` at the next of its level or above.
    expect([reading.line, reading.body, reading.end]).toEqual([6, 8, 8]);
    const workspaces = index.sections[1]!;
    expect([workspaces.line, workspaces.body, workspaces.end]).toEqual([3, 5, 8]);
    expect(sectionBody(text, workspaces)).toBe("a workspace");
    expect(sectionText(text, workspaces)).toBe(
      "## Workspaces\na workspace\n### Agent workspace\n#### Reading a page\nread it",
    );
  });

  test("guide_index_fails_on_two_headings_with_one_anchor", () => {
    const text = "# Guide\n## Tabs\none\n## Tabs!\ntwo";
    expect(() => guideIndex([{ file: "guide.md", text }])).toThrow(
      /guide\.md: the headings on lines 2 and 4 share the anchor #tabs/,
    );
    // The same anchor in two files is two sections: the index is keyed by file and anchor.
    expect(
      guideIndex([
        { file: "guide.md", text: "# Tabs" },
        { file: "limits.md", text: "# Tabs" },
      ]).sections.map((s) => `${s.file}#${s.anchor}`),
    ).toEqual(["guide.md#tabs", "limits.md#tabs"]);
  });

  test("guide_index_ignores_headings_inside_code_blocks", () => {
    const text = [
      "# Guide",
      "```toml",
      "# a comment, not a heading",
      "```",
      "  ~~~~",
      "  ## still code",
      "  ```",
      "  ## still code: a shorter fence of the other kind closes nothing",
      "  ~~~~",
      "```",
      "```toml",
      "## still code: a fence with an info string closes nothing",
      "```",
      "```x``` is no fence, its info string holds a backtick",
      "## Real",
      "    # indented four spaces: code, not a heading",
      "#not a heading without a space",
    ].join("\n");
    expect(guideIndex([{ file: "guide.md", text }]).sections.map((s) => s.title)).toEqual([
      "Guide",
      "Real",
    ]);
  });

  test("anchors are the ones GitHub gives a heading", () => {
    expect(headingAnchor("Vimma's own agent")).toBe("vimmas-own-agent");
    expect(headingAnchor("Firefox's keys are Vimma bindings")).toBe(
      "firefoxs-keys-are-vimma-bindings",
    );
    expect(headingAnchor("Copying a paragraph (element focus)")).toBe(
      "copying-a-paragraph-element-focus",
    );
    expect(headingAnchor("Workspaces (by design)")).toBe("workspaces-by-design");
    expect(headingAnchor("A split as one stop: views")).toBe("a-split-as-one-stop-views");
    expect(headingAnchor("select_tab and ctrl+b")).toBe("select_tab-and-ctrlb");
    expect(headingAnchor("Privacy, security and services")).toBe("privacy-security-and-services");
    expect(headingAnchor("Ääkköset  twice")).toBe("ääkköset--twice");
    expect(headingAnchor("Part ½ and Ⅳ, 2")).toBe("part--and--2");
  });

  test("a heading's title drops markup as GitHub's rendering does", () => {
    expect(headingTitle("``code `x` here``")).toBe("code `x` here");
    expect(headingAnchor(headingTitle("``code `x` here``"))).toBe("code-x-here");
    expect(headingTitle("a <kbd>x</kbd> key")).toBe("a x key");
    expect(headingTitle("a <<b>kbd>x key")).toBe("a x key");
    expect(headingTitle("a \\_b\\_ c")).toBe("a _b_ c");
    expect(headingTitle("`select_tab` and _emphasis_")).toBe("select_tab and emphasis");
  });

  test("every link of the guide to its own anchors, or to limits.md's, finds a section", () => {
    const index = guideIndex(docs());
    const known = new Set(index.sections.map((s) => `${s.file}#${s.anchor}`));
    const missing: string[] = [];
    let links = 0;
    for (const file of GUIDE_FILES) {
      for (const m of doc(file).matchAll(/\]\(((?:guide|limits)\.md)?#([^)\s]+)\)/g)) {
        links++;
        const key = `${m[1] ?? file}#${decodeURIComponent(m[2]!)}`;
        if (!known.has(key)) missing.push(key);
      }
    }
    expect(missing).toEqual([]);
    expect(links).toBeGreaterThan(400);
  });

  test("the index of the two documents numbers every section once, the guide first", () => {
    const index = guideIndex(docs());
    expect(index.files).toEqual(["guide.md", "limits.md"]);
    expect(index.sections.map((s) => s.number)).toEqual(index.sections.map((_, i) => i + 1));
    expect(index.sections[0]).toMatchObject({ file: "guide.md", title: "Vimma user guide" });
    expect(index.sections.find((s) => s.file === "limits.md")).toMatchObject({
      title: "Known limits",
      level: 1,
    });
    // A section's subsections lie inside it, and its own text ends where the first begins.
    for (const s of index.sections) {
      expect(s.line).toBeLessThan(s.body + 1);
      expect(s.body).toBeLessThanOrEqual(s.end);
    }
  });

  test("the index is a pure function of the documents' text", () => {
    expect(JSON.stringify(guideIndex(docs()))).toBe(JSON.stringify(guideIndex(docs())));
  });
});
