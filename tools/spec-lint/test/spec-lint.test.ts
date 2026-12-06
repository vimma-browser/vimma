import { describe, expect, test } from "vitest";
import {
  adrStatusErrors,
  decisionErrors,
  duplicateNumbers,
  duplicateRuleIds,
  findDecisions,
  hasReason,
  parseSpec,
  specErrors,
} from "../spec-lint.ts";

/**
 * A spec with the header the template asks for.
 */
const spec = (status: string, rest = "") =>
  [
    "# Spec: x",
    "",
    `Status: ${status} · Area: \`x.mjs\` · ADR: none`,
    "",
    "Issue: [#241](https://github.com/vimma-browser/vimma/issues/241)",
    "",
    "## Summary",
    "",
    "Text.",
    rest,
  ].join("\n");

describe("parseSpec", () => {
  test("reads the status word, its note and the issues of the header", () => {
    const md = spec("accepted (sub-PR 1 implemented; sub-PR 2: #9)").replace(
      "Issue: [#241](https://github.com/vimma-browser/vimma/issues/241)",
      "Issues: [#241](https://github.com/vimma-browser/vimma/issues/241), #242 and #243",
    );
    expect(parseSpec(md)).toEqual({ status: "accepted", issues: [241, 242, 243] });
  });

  test("a status line wrapped over two lines still gives its first word", () => {
    expect(parseSpec("# Spec: x\n\nStatus: implemented, including\nmore · Area: x\n").status).toBe(
      "implemented",
    );
  });

  test("an Issues line wrapped over several lines gives every issue", () => {
    const md =
      "# Spec: x\n\nStatus: draft\n\nIssues: [#1](u/1), [#2](u/2),\n[#3](u/3)\n\nText #4.\n";
    expect(parseSpec(md).issues).toEqual([1, 2, 3]);
  });

  test("an issue named after the header is not the spec's issue", () => {
    const md = "# Spec: x\n\nStatus: draft\n\n## Design\n\nIssue: #5 tracks the rest.\n";
    expect(parseSpec(md).issues).toEqual([]);
  });

  test("no status line gives null", () => {
    expect(parseSpec("# Spec: x\n\n## Summary\n").status).toBeNull();
  });
});

describe("specErrors", () => {
  test.each(["draft", "accepted", "implemented"])("%s is a valid status", (status) => {
    expect(specErrors(spec(status))).toEqual([]);
  });

  test.each([
    "done",
    "in progress (sub-PR 1 built)",
    "sub-PR 1 implemented (#157); sub-PRs 2 and 3 open",
    "Draft",
    "draft | accepted | implemented",
    "implementedish",
  ])("%j is not", (status) => {
    expect(specErrors(spec(status))).toEqual([
      expect.stringMatching(/^status: .*draft, accepted or implemented/),
    ]);
  });

  test("a note after the word, in parentheses or after a comma or semicolon, is allowed", () => {
    for (const s of ["implemented (core)", "implemented, including x", "implemented; see y"])
      expect(specErrors(spec(s))).toEqual([]);
  });

  test("a spec without a status line fails", () => {
    expect(specErrors("# Spec: x\n\n## Summary\n")).toEqual([
      expect.stringMatching(/^status: no `Status:` line/),
    ]);
  });

  test("a draft or accepted spec must name its issue; an implemented one need not", () => {
    const noIssue = (status: string) =>
      spec(status).replace(
        "Issue: [#241](https://github.com/vimma-browser/vimma/issues/241)\n",
        "",
      );
    expect(specErrors(noIssue("draft"))).toEqual([expect.stringMatching(/^issue: /)]);
    expect(specErrors(noIssue("accepted"))).toEqual([expect.stringMatching(/^issue: /)]);
    expect(specErrors(noIssue("implemented"))).toEqual([]);
  });
});

describe("adrStatusErrors", () => {
  const adr = (status: string) =>
    `# ADR-099: X\n\n- Status: ${status}\n- Date: 2026-10-14\n\n## Context\n`;

  test.each([
    "Proposed",
    "Accepted",
    "Accepted (2026-10-09, after the spike)",
    "Accepted; amended by [ADR-012](012-x.md)",
    "Superseded by [ADR-013](013-x.md) (reason)",
    "Deprecated",
    "Rejected",
  ])("%j is valid", (status) => {
    expect(adrStatusErrors(adr(status))).toEqual([]);
  });

  test.each(["accepted", "Done", "In review"])("%j is not", (status) => {
    expect(adrStatusErrors(adr(status))).toEqual([expect.stringMatching(/^status: /)]);
  });

  test("an ADR without a status line fails", () => {
    expect(adrStatusErrors("# ADR-099: X\n\n## Context\n")).toEqual([
      expect.stringMatching(/^status: no `- Status:` line/),
    ]);
  });
});

describe("hasReason", () => {
  test.each([
    "Vimma does X, because Y.",
    "It is cached so that a reload is instant.",
    "The pref defaults off, so a fresh profile never sees it.",
    "Kept, since Firefox already ships it.",
    "Reason: the hello is strict.",
    "For the same reason as decision 2.",
    "It is split in order to keep each PR small.",
  ])("%j gives one", (text) => {
    expect(hasReason(text)).toBe(true);
  });

  test.each([
    "Vimma does X.",
    "It also covers Y.",
    "Keys: `ctrl+b u`. Rejected: `T`.",
    "A sinceless and reasonless word: becauses.",
  ])("%j does not", (text) => {
    expect(hasReason(text)).toBe(false);
  });
});

describe("findDecisions", () => {
  test("numbered items with a bold title in Design and in Decisions sections", () => {
    const md = [
      "## Behaviour",
      "",
      "1. **Not a decision.** Behaviour is a list too.",
      "",
      "## Design",
      "",
      "Data flow, prose.",
      "",
      "1. **First.** Line one",
      "   continues here, because of Y.",
      "   - a nested bullet",
      "",
      "   A second paragraph of the same decision.",
      "2. **Second.** Short.",
      "",
      "A paragraph after the list ends it.",
      "",
      "3. not bold, so a plain list item",
      "",
      "### Decisions",
      "",
      "10. **Tenth.** Under a sub-heading.",
      "",
      "## Tests",
      "",
      "1. **Not a decision either.**",
    ].join("\n");
    const found = findDecisions(md);
    expect(found.map((d) => [d.number, d.title, d.line])).toEqual([
      [1, "First.", 9],
      [2, "Second.", 14],
      [10, "Tenth.", 22],
    ]);
    expect(found[0]?.text).toContain("because of Y");
    expect(found[0]?.text).toContain("A second paragraph");
    expect(found[1]?.text).not.toContain("A paragraph after the list");
  });

  test("a top-level Decisions section counts as well", () => {
    const md = "## Decisions\n\n1. **Only.** Text.\n";
    expect(findDecisions(md).map((d) => d.title)).toEqual(["Only."]);
  });

  test("a bold title wrapped over two lines is a decision, with the title on one line", () => {
    const md = [
      "## Design",
      "",
      "65. **The picker moves with `j` and `k`, says what `r` does, and needs no typed",
      "    text.** It keeps with Enter, because Enter is the key a list takes.",
      "66. **Next.** Text.",
    ].join("\n");
    expect(findDecisions(md).map((d) => [d.number, d.title, d.line])).toEqual([
      [65, "The picker moves with `j` and `k`, says what `r` does, and needs no typed text.", 3],
      [66, "Next.", 5],
    ]);
  });

  test("a bold title wrapped over three lines is a decision too", () => {
    const md = [
      "## Design",
      "",
      "18. **A title that Prettier",
      "    wraps over three",
      "    lines.** Text, because x.",
      "19. **Next.** Text.",
    ].join("\n");
    expect(findDecisions(md).map((d) => [d.number, d.title])).toEqual([
      [18, "A title that Prettier wraps over three lines."],
      [19, "Next."],
    ]);
  });

  test("a title in bold code keeps its text", () => {
    const md = "## Design\n\n1. **`vimma-ctl mcp`**, a subcommand.\n";
    expect(findDecisions(md).map((d) => d.title)).toEqual(["`vimma-ctl mcp`"]);
  });
});

describe("decisionErrors", () => {
  const design = (...items: string[]) => ["", "## Design", "", ...items, ""].join("\n");

  test("a draft or accepted spec's decision without a reason fails", () => {
    const md = spec("draft", design("1. **Keys: `ctrl+b u`.** It runs `toggle_toolbar`."));
    expect(decisionErrors("x.md", md, [])).toEqual({
      errors: [expect.stringMatching(/^x\.md:\d+: decision 1 "Keys: `ctrl\+b u`\." has no reason/)],
      used: [],
    });
  });

  test("a decision with a reason passes", () => {
    const md = spec("accepted", design("1. **Keys.** `ctrl+b u`, because `u` is free."));
    expect(decisionErrors("x.md", md, [])).toEqual({ errors: [], used: [] });
  });

  test("an implemented spec is frozen history and is not checked", () => {
    const md = spec("implemented", design("1. **Keys.** `ctrl+b u`."));
    expect(decisionErrors("x.md", md, [])).toEqual({ errors: [], used: [] });
  });

  test("a decision on the baseline passes and is reported as used", () => {
    const md = spec("draft", design("1. **Keys.** `ctrl+b u`."));
    expect(decisionErrors("x.md", md, ["Keys."])).toEqual({ errors: [], used: ["Keys."] });
  });
});

describe("baseline", () => {
  test("an entry that is no longer needed is an error, so the baseline only shrinks", async () => {
    const { staleBaseline } = await import("../spec-lint.ts");
    expect(
      staleBaseline({ "x.md": ["Keys.", "Gone."], "y.md": ["Any."] }, { "x.md": ["Keys."] }),
    ).toEqual([
      expect.stringMatching(/^x\.md: baseline entry "Gone\." /),
      expect.stringMatching(/^y\.md: baseline entry "Any\." /),
    ]);
  });
});

describe("duplicateNumbers", () => {
  test("a decision number used twice in one list fails, naming the file, number and lines", () => {
    const md = [
      "## Design", // 1
      "",
      "64. **A.** Because.",
      "65. **B.** Because.",
      "",
      "### Caps", // 6
      "",
      "65. **C.** Because.",
    ].join("\n");
    expect(duplicateNumbers("docs/specs/x.md", md)).toEqual([
      "docs/specs/x.md:8: decision 65 is numbered twice: lines 4 and 8. Renumber the later one " +
        "and every reference to it",
    ]);
  });

  test("a behaviour number used twice fails, across its sub-sections", () => {
    const md = [
      "## Behaviour",
      "",
      "### Recording",
      "",
      "1. The user starts it.",
      "2. It stops.",
      "",
      "### Kept",
      "",
      "2. A file.",
      "   3. an indented item is not a behaviour",
      "3. A third.",
    ].join("\n");
    expect(duplicateNumbers("x.md", md)).toEqual([
      "x.md:10: behaviour 2 is numbered twice: lines 6 and 10. Renumber the later one and " +
        "every reference to it",
    ]);
  });

  test("a heading naming decisions, or a new section, starts a new list", () => {
    const md = [
      "## Design",
      "",
      "1. **detect** job.",
      "2. **report** job.",
      "",
      "### Decisions",
      "",
      "1. **One.** Because.",
      "2. **Two.** Because.",
      "",
      "## Follow-up",
      "",
      "### Behaviour",
      "",
      "1. A behaviour.",
      "",
      "### Decisions",
      "",
      "1. **Again.** Because.",
      "",
      "## Decisions on the open questions",
      "",
      "1. **Answer.** Because.",
      "",
      "## Behaviour",
      "",
      "1. Its own list.",
    ].join("\n");
    expect(duplicateNumbers("x.md", md)).toEqual([]);
  });

  test("a repeat whose second title is wrapped is found", () => {
    const md = "## Design\n\n65. **A.** x\n65. **B wrapped over\n    two lines.** y\n";
    expect(duplicateNumbers("x.md", md)).toEqual([
      expect.stringMatching(/^x\.md:4: decision 65 is numbered twice: lines 3 and 4\./),
    ]);
  });

  test("a list that goes on numbering after a new heading is still one list", () => {
    const md = [
      "## Phase 1",
      "",
      "### Decisions",
      "",
      "5. **A.** x",
      "6. **B.** x",
      "",
      "## Phase 2",
      "",
      "### Decisions",
      "",
      "6. **C.** x",
      "",
      "## Behaviour",
      "",
      "4. One.",
      "",
      "## Behaviour of phase 2",
      "",
      "4. Again.",
    ].join("\n");
    expect(duplicateNumbers("x.md", md)).toEqual([
      expect.stringMatching(/^x\.md:12: decision 6 is numbered twice: lines 6 and 12\./),
      expect.stringMatching(/^x\.md:20: behaviour 4 is numbered twice: lines 16 and 20\./),
    ]);
  });

  test("headings and items inside a code fence are not read", () => {
    const md = [
      "## Behaviour",
      "",
      "1. One.",
      "",
      "```md",
      "## Behaviour",
      "1. An example.",
      "```",
      "",
      "1. Again.",
    ].join("\n");
    expect(duplicateNumbers("x.md", md)).toEqual([
      expect.stringMatching(/^x\.md:10: behaviour 1 is numbered twice: lines 3 and 10\./),
    ]);
  });

  test("numbered lists outside Behaviour and decisions are not checked", () => {
    const md = "## Tests\n\n1. a\n1. b\n\n## Delivery\n\n1. **Slice.** x\n1. **Slice.** y\n";
    expect(duplicateNumbers("x.md", md)).toEqual([]);
  });

  test("an implemented spec is checked too", () => {
    const md = spec("implemented", "\n## Design\n\n1. **A.** x\n1. **B.** y\n");
    expect(duplicateNumbers("x.md", md)).toEqual([
      expect.stringMatching(/^x\.md:\d+: decision 1 is numbered twice/),
    ]);
  });
});

describe("duplicateRuleIds", () => {
  test("a security rule id defined twice, on one page or across pages, fails", () => {
    const pages = [
      { file: "docs/security/12-a.md", md: "## X\n\n- M1. Must.\n- M2. Must.\n- M1. Again.\n" },
      { file: "docs/security/12-b.md", md: "- M2. Must.\n- RA2. Must.\n" },
      { file: "docs/security/23-c.md", md: "- RA1. Must.\n  M1 and RA2 are only cited here.\n" },
    ];
    expect(duplicateRuleIds(pages)).toEqual([
      "docs/security/12-a.md:5: rule M1 is defined twice: docs/security/12-a.md:3 and " +
        "docs/security/12-a.md:5. Give the later one the next free number and update every " +
        "reference to it",
      "docs/security/12-b.md:1: rule M2 is defined twice: docs/security/12-a.md:4 and " +
        "docs/security/12-b.md:1. Give the later one the next free number and update every " +
        "reference to it",
    ]);
  });
});
