// docs/specs/agent-help.md, decision 3 and behaviours 4, 6, 16 and 20: a word search over the
// sections of the build's documents, held by a fixture of questions (Tests).
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { GUIDE_FILES, guideIndex } from "../src/system/guide-index.ts";
import {
  prepareGuide,
  queryWords,
  searchGuide,
  searchSections,
} from "../src/system/guide-search.ts";

const doc = (name: string) =>
  readFileSync(new URL(`../../../docs/${name}`, import.meta.url), "utf8");

/** The two documents' sections, as the browser will prepare them from the bundled files. */
function bundled() {
  const texts = new Map<string, string>(GUIDE_FILES.map((file) => [file, doc(file)]));
  const index = guideIndex([...texts].map(([file, text]) => ({ file, text })));
  const guide = prepareGuide(searchSections(index, (file) => texts.get(file)!));
  return { index, guide };
}

type Question = { question: string; section: string };
const QUESTIONS: Question[] = JSON.parse(
  readFileSync(new URL("fixtures/guide/questions.json", import.meta.url), "utf8"),
);

describe("guide search", () => {
  test("guide_search_finds_the_expected_section_for_each_question", () => {
    const { index, guide } = bundled();
    const keys = new Set(index.sections.map((s) => `${s.file}#${s.anchor}`));
    expect(QUESTIONS.length).toBeGreaterThanOrEqual(40);
    const misses: string[] = [];
    for (const { question, section } of QUESTIONS) {
      // A question whose section left the guide is a broken fixture, not a miss to tune away.
      expect(keys, `${section} is not a section`).toContain(section);
      const top = searchGuide(guide, question, 3).map((hit) => {
        const s = index.sections[hit.index]!;
        return `${s.file}#${s.anchor}`;
      });
      if (!top.includes(section)) misses.push(`${question} -> ${section}, got ${top.join(", ")}`);
    }
    expect(misses).toEqual([]);
  });

  test("held-out questions, never used to tune the weights, keep their measured hit rate", () => {
    // Written after the weights were settled, several in words no heading of their section
    // holds. They measure the search rather than hold it: the floor is what it found when they
    // were added, and it may rise but never fall.
    const HELD_OUT: Question[] = JSON.parse(
      readFileSync(new URL("fixtures/guide/held-out.json", import.meta.url), "utf8"),
    );
    const { index, guide } = bundled();
    const found = HELD_OUT.filter(({ question, section }) =>
      searchGuide(guide, question, 3).some((hit) => {
        const s = index.sections[hit.index]!;
        return `${s.file}#${s.anchor}` === section;
      }),
    );
    expect(HELD_OUT.length).toBe(14);
    expect(found.length).toBeGreaterThanOrEqual(7);
  });

  test("guide_search_prefers_a_heading_match_to_a_text_match", () => {
    const guide = prepareGuide([
      { title: "Tabs", parents: [], text: "a workspace holds tabs and its container" },
      { title: "Bookmarks", parents: [], text: "bookmarks, and once more the container" },
      { title: "Containers", parents: [], text: "each workspace has one" },
      { title: "Keys", parents: ["Containers"], text: "the keys" },
    ]);
    const order = searchGuide(guide, "container").map((h) => h.index);
    expect(order.slice(0, 2)).toEqual([2, 3]);
    expect(order.slice(2).sort()).toEqual([0, 1]);
  });

  test("guide_search_with_no_match_returns_nothing", () => {
    const { guide } = bundled();
    expect(searchGuide(guide, "xylophonic quasar")).toEqual([]);
    // Words that every section shares name nothing to look for.
    expect(searchGuide(guide, "how do I the")).toEqual([]);
    expect(searchGuide(guide, "")).toEqual([]);
  });

  test("every word found ranks above some words found often", () => {
    const guide = prepareGuide([
      { title: "Reading", parents: [], text: "read read read read a page's text" },
      { title: "Errors", parents: [], text: "read a page's errors from the console" },
    ]);
    expect(searchGuide(guide, "read errors console")[0]!.index).toBe(1);
  });

  test("ties go to the earlier section, and at most `limit` come back", () => {
    const guide = prepareGuide(
      Array.from({ length: 20 }, (_, i) => ({ title: `Split ${i}`, parents: [], text: "" })),
    );
    expect(searchGuide(guide, "split").map((h) => h.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(searchGuide(guide, "split", 3).map((h) => h.index)).toEqual([0, 1, 2]);
  });

  test("words are matched in any letter case and in a plural or inflected form", () => {
    expect(queryWords("Renaming the Workspaces, tabs' colours!")).toEqual([
      "renam",
      "workspac",
      "tab",
      "colour",
    ]);
    const guide = prepareGuide([
      { title: "Other", parents: [], text: "nothing" },
      { title: "Workspace", parents: [], text: "rename it" },
    ]);
    expect(searchGuide(guide, "RENAMING WORKSPACES")[0]!.index).toBe(1);
  });

  test("a search of the whole guide takes well under a millisecond once prepared", () => {
    const { guide } = bundled();
    const start = performance.now();
    for (const { question } of QUESTIONS) searchGuide(guide, question);
    // Measured on a laptop at about 0.1 ms a search; the bound leaves room for a busy CI runner.
    expect((performance.now() - start) / QUESTIONS.length).toBeLessThan(5);
  });
});
