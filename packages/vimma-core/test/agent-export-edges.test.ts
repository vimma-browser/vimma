// Edges of the user's export that the weekly mutation run (#1693) found unpinned: a date's
// padded month and day, white space in the heading, blank lines after a reply, an indented line
// that reads as the file's own heading, a title cut at exactly its byte limit or where its next
// letter stops fitting, the names tried for a file without an extension and how many, a record
// line in the middle of a task, a task without a reply or a summary, and a message that reads
// like a summary. docs/specs/agent-export.md behaviours 3 to 5; the main suite is
// agent-export.test.ts.
import { describe, expect, test } from "vitest";
import {
  conversationMarkdown,
  exportName,
  exportPlan,
  exportTasks,
  taskOfEntry,
  uniqueNames,
} from "../src/agent/agent-export.mjs";

// 2026-01-05 12:00 local time: a month and a day of one digit.
const DAY = new Date(2026, 0, 5, 12).getTime();
const WIDE = "\u{1d400}"; // a letter of four UTF-8 bytes

describe("file names", () => {
  test("the month and the day have two digits", () => {
    expect(exportName("Groceries", DAY)).toBe("groceries-2026-01-05.md");
  });

  test("a title that is not there is `conversation`", () => {
    expect(exportName(undefined as unknown as string, DAY)).toBe("conversation-2026-01-05.md");
  });

  test("a title of exactly the byte limit is kept whole", () => {
    expect(exportName(WIDE.repeat(50), DAY)).toBe(`${WIDE.repeat(50)}-2026-01-05.md`);
    expect(exportName(WIDE.repeat(51), DAY)).toBe(`${WIDE.repeat(50)}-2026-01-05.md`);
  });

  test("the title is cut where its next letter stops fitting, never past it", () => {
    // 49 wide letters and a `-` take 197 bytes: the next wide letter does not fit, so the name
    // ends there, rather than leaving it out and going on with the narrow letters after it.
    expect(exportName(`${WIDE.repeat(49)} \u{1d401} ab`, DAY)).toBe(
      `${WIDE.repeat(49)}-2026-01-05.md`,
    );
    expect(exportName(`${WIDE.repeat(49)}a\u{1d401}bc`, DAY)).toBe(
      `${WIDE.repeat(49)}a-2026-01-05.md`,
    );
  });

  test("a name without an extension, or one that starts with its only dot, gets the count last", () => {
    expect([...uniqueNames("notes")].slice(0, 2)).toEqual(["notes", "notes (1)"]);
    expect([...uniqueNames(".hidden")].slice(0, 2)).toEqual([".hidden", ".hidden (1)"]);
  });

  test("names up to ` (9999)` are tried, and no more", () => {
    const names = [...uniqueNames("a.md")];
    expect(names).toHaveLength(10_000);
    expect(names.at(-1)).toBe("a (9999).md");
  });
});

describe("the conversation's file", () => {
  test("the heading and the model's line are on one line each, white space made single", () => {
    expect(
      conversationMarkdown({
        title: "  Oat \t\n milk  ",
        model: " qwen  3 ",
        first: DAY,
        last: DAY,
        tasks: [],
      }),
    ).toBe("# Oat milk\n\nqwen 3 · 2026-01-05\n");
  });

  test("a task without a reply has no Agent heading, and one without a summary no list", () => {
    expect(
      conversationMarkdown({
        title: "t",
        model: "m",
        first: DAY,
        last: DAY,
        tasks: [{ users: ["hi"], reply: null, summary: [] }],
      }),
    ).toBe("# t\n\nm · 2026-01-05\n\n## You\n\nhi\n");
  });

  test("an indented line that reads as the file's heading loses its indent with its `\\`", () => {
    const plan = exportPlan(
      {
        title: "t",
        model: "m",
        first: DAY,
        last: DAY,
        running: false,
        entries: [
          { kind: "user", text: "go" },
          { kind: "agent", text: "intro\n   ## You\nok" },
          { kind: "summary", text: "task done · 1 step" },
        ],
      },
      { now: DAY },
    );
    expect(plan).toEqual({
      name: "t-2026-01-05.md",
      text:
        "# t\n\nm · 2026-01-05\n\n## You\n\ngo\n\n## Agent\n\nintro\n\\## You\nok\n\n" +
        "- task done · 1 step\n",
    });
  });

  test("a reply's file ends in one line break, whatever blank lines the reply ends with", () => {
    const plan = exportPlan(
      {
        title: "t",
        model: "m",
        first: DAY,
        last: DAY,
        running: false,
        entries: [
          { kind: "user", text: "go" },
          { kind: "agent", text: "answer\n\n\n" },
          { kind: "summary", text: "task done · 1 step" },
        ],
      },
      { now: DAY, task: 0 },
    );
    expect(plan).toEqual({ name: "t-reply-2026-01-05.md", text: "answer\n" });
  });
});

test("a record line in the middle of a task stays with it, after its summary", () => {
  expect(
    exportTasks(
      [
        { kind: "user", text: "pay" },
        { kind: "record", text: "pay on shop.example: yes" },
        { kind: "summary", text: "task done · 1 step" },
      ],
      { running: false },
    ),
  ).toEqual([
    { users: ["pay"], reply: null, summary: ["task done · 1 step", "pay on shop.example: yes"] },
  ]);
});

test("a message written like a summary does not end a task", () => {
  const entries = [
    { kind: "user", text: "task done · 2 steps · 1k tokens · no pages loaded" },
    { kind: "agent", text: "ok" },
    { kind: "notice", text: "task done · 1 step · 300 tokens · no pages loaded" },
    { kind: "user", text: "next" },
  ];
  expect(taskOfEntry(entries, 2)).toBe(0);
  expect(taskOfEntry(entries, 3)).toBe(1);
});
