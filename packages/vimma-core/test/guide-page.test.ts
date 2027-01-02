// docs/specs/agent-help.md, behaviours 4 to 7 (delivery 2): what about:vimma-guide and `:help
// <words>` compute from the index: a section's address in the page, its name on the command line,
// the sections around it, and where each of the guide's links leads.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { GUIDE_FILES, guideIndex } from "../src/system/guide-index.ts";
import {
  GUIDE_PAGE_URL,
  docsRef,
  findSection,
  linkTarget,
  neighbours,
  noMatchText,
  sectionByHash,
  sectionHash,
  sectionName,
  sectionPath,
  sectionUrl,
  subsections,
} from "../src/system/guide-page.ts";

const GUIDE = [
  "# Guide",
  "intro",
  "## Workspaces",
  "a workspace",
  "### Rename a workspace",
  "`:wsrename`",
  "### Copy mode",
  "copy",
  "## Keys",
  "keys",
].join("\n");
const LIMITS = ["# Known limits", "## Copy mode", "none", "## Päivä", "x"].join("\n");
const index = guideIndex([
  { file: "guide.md", text: GUIDE },
  { file: "limits.md", text: LIMITS },
]);
const at = (n: number) => index.sections[n - 1]!;

describe("a section's address in the page", () => {
  test("a section of the guide is its anchor; one of another document names the document", () => {
    expect(sectionHash(at(3))).toBe("rename-a-workspace");
    expect(sectionHash(at(7))).toBe("limits:copy-mode");
    expect(sectionUrl(at(3))).toBe(`${GUIDE_PAGE_URL}#rename-a-workspace`);
    expect(GUIDE_PAGE_URL).toBe("about:vimma-guide");
  });

  test("the address leads back to its section, and nothing else leads anywhere", () => {
    for (const s of index.sections) expect(sectionByHash(index, sectionHash(s))).toBe(s);
    expect(sectionByHash(index, "copy-mode")).toBe(at(4));
    expect(sectionByHash(index, "limits:copy-mode")).toBe(at(7));
    expect(sectionByHash(index, "limits:päivä")).toBe(at(8));
    expect(sectionByHash(index, "")).toBeNull();
    expect(sectionByHash(index, "nothing")).toBeNull();
    expect(sectionByHash(index, "guide:copy-mode")).toBeNull();
    expect(sectionByHash(index, "other:copy-mode")).toBeNull();
    expect(sectionByHash(index, "limits:")).toBeNull();
  });
});

describe("a section's name on the command line", () => {
  test("its title, or the titles above it too when another section has the title", () => {
    expect(sectionName(index, at(3))).toBe("Rename a workspace");
    expect(sectionName(index, at(4))).toBe("Guide › Workspaces › Copy mode");
    expect(sectionName(index, at(7))).toBe("Known limits › Copy mode");
  });

  test("findSection takes a name in any case and spacing, and nothing else", () => {
    expect(findSection(index, "rename a workspace")).toBe(at(3));
    expect(findSection(index, "  Rename   a Workspace ")).toBe(at(3));
    expect(findSection(index, "known limits › copy mode")).toBe(at(7));
    expect(findSection(index, "Copy mode")).toBeNull();
    expect(findSection(index, "rename")).toBeNull();
  });

  test("every section of the build's documents has a name of its own", () => {
    const docs = GUIDE_FILES.map((file) => ({
      file,
      text: readFileSync(new URL(`../../../docs/${file}`, import.meta.url), "utf8"),
    }));
    const real = guideIndex(docs);
    const names = real.sections.map((s) => sectionName(real, s).toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const s of real.sections) expect(findSection(real, sectionName(real, s))).toBe(s);
  });

  test("the refusal for words that match nothing (behaviour 6)", () => {
    expect(noMatchText("qwzx")).toBe("no section of the guide matches qwzx");
  });
});

describe("the sections around one", () => {
  test("the titles above it, as sections, outermost first", () => {
    expect(sectionPath(index, at(3))).toEqual([at(1), at(2)]);
    expect(sectionPath(index, at(1))).toEqual([]);
    expect(sectionPath(index, at(7))).toEqual([at(6)]);
  });

  test("the section before and after, across the documents", () => {
    expect(neighbours(index, at(1))).toEqual({ before: null, after: at(2) });
    expect(neighbours(index, at(6))).toEqual({ before: at(5), after: at(7) });
    expect(neighbours(index, at(8))).toEqual({ before: at(7), after: null });
  });

  test("a section with its subsections, in order", () => {
    expect(subsections(index, at(2))).toEqual([at(2), at(3), at(4)]);
    expect(subsections(index, at(5))).toEqual([at(5)]);
    expect(subsections(index, at(6))).toEqual([at(6), at(7), at(8)]);
  });
});

describe("the guide's links (behaviour 7)", () => {
  const ref = "v0.1.40";
  const blob = `https://github.com/vimma-browser/vimma/blob/${ref}`;

  test("docsRef is the build's release tag, or main for a version no tag has", () => {
    expect(docsRef("0.1.40")).toBe("v0.1.40");
    expect(docsRef("0.2.0-beta.1")).toBe("v0.2.0-beta.1");
    expect(docsRef("0.1.40a1")).toBe("main");
    expect(docsRef("")).toBe("main");
  });

  test("a link to a section the build carries opens it in the page", () => {
    expect(linkTarget(index, "guide.md", "#keys", ref)).toEqual({
      kind: "section",
      section: at(5),
    });
    expect(linkTarget(index, "limits.md", "guide.md#copy-mode", ref)).toEqual({
      kind: "section",
      section: at(4),
    });
    expect(linkTarget(index, "guide.md", "limits.md#copy-mode", ref)).toEqual({
      kind: "section",
      section: at(7),
    });
    expect(linkTarget(index, "guide.md", "./limits.md", ref)).toEqual({
      kind: "section",
      section: at(6),
    });
    expect(linkTarget(index, "limits.md", "#p%C3%A4iv%C3%A4", ref)).toEqual({
      kind: "section",
      section: at(8),
    });
  });

  test("a document the build does not carry opens on GitHub at the build's tag", () => {
    expect(linkTarget(index, "guide.md", "bindings.md", ref)).toEqual({
      kind: "web",
      url: `${blob}/docs/bindings.md`,
    });
    expect(linkTarget(index, "guide.md", "security/22-bug-report.md#x", ref)).toEqual({
      kind: "web",
      url: `${blob}/docs/security/22-bug-report.md#x`,
    });
    expect(linkTarget(index, "guide.md", "../CONTRIBUTING.md", ref)).toEqual({
      kind: "web",
      url: `${blob}/CONTRIBUTING.md`,
    });
    // An anchor the index does not hold: the document as the repository shows it.
    expect(linkTarget(index, "guide.md", "#gone", ref)).toEqual({
      kind: "web",
      url: `${blob}/docs/guide.md#gone`,
    });
  });

  test("a web address stays itself; nothing else is a link", () => {
    expect(linkTarget(index, "guide.md", "https://vimma.dev/docs", ref)).toEqual({
      kind: "web",
      url: "https://vimma.dev/docs",
    });
    for (const href of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "about:config",
      "chrome://browser/content/browser.xhtml",
      "data:text/html,x",
      "//evil.example/x",
      "../../../../etc/passwd",
      "mailto:someone@example.com",
    ]) {
      expect(linkTarget(index, "guide.md", href, ref), href).toBeNull();
    }
  });
});
