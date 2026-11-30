// docs/specs/agent-export.md, Delivery 1 (behaviours 1 to 5): `e` and `E` in the chat window,
// `:agent export` and `:agent export reply`; the Markdown of a conversation and of a reply, the
// file's name, the notices, and which task a transcript entry belongs to.
import { describe, expect, test } from "vitest";
import { chatKey, parseAgentCommand } from "../src/agent/agent-chat.mjs";
import {
  conversationMarkdown,
  exportName,
  exportPlan,
  exportTasks,
  savedNotice,
  taskOfEntry,
  uniqueNames,
} from "../src/agent/agent-export.mjs";
import type { StoredEntry } from "../src/agent/agent-store.mjs";

// 2026-11-29 12:00 local time.
const DAY = new Date(2026, 10, 29, 12).getTime();

const done = "task done · 2 steps · 1k tokens · hosts: shop.example";
const entries: StoredEntry[] = [
  { kind: "user", text: "Compare the oat drinks" },
  {
    kind: "agent",
    text: "| shop | price |\n|---|---|\n| A | 1.20 |\n\n`code` and [a link](https://a.example)",
  },
  { kind: "summary", text: done },
  { kind: "user", text: "And the cheapest?" },
  { kind: "user", text: "Only organic" },
  { kind: "agent", text: "Shop A." },
  { kind: "summary", text: "task stopped · 1 step · 300 tokens · no pages loaded" },
];

describe("the window's keys and :agent's words (behaviour 1)", () => {
  test("e saves the reply and E the conversation", () => {
    expect(chatKey("", "e")).toEqual({ kind: "do", what: "export-reply" });
    expect(chatKey("", "E")).toEqual({ kind: "do", what: "export" });
    expect(chatKey("", "shift+e")).toEqual({ kind: "do", what: "export" });
  });

  test(":agent export and :agent export reply", () => {
    expect(parseAgentCommand("export")).toEqual({ kind: "export" });
    expect(parseAgentCommand("  Export   Reply ")).toEqual({ kind: "export-reply" });
    expect(parseAgentCommand("exprot")).toMatchObject({
      kind: "refuse",
      text: expect.stringContaining('did you mean "export"?'),
    });
    expect(parseAgentCommand("zzzzzzzz")).toMatchObject({
      text: expect.stringContaining('"export", "export reply"'),
    });
  });
});

describe("the file's name (behaviour 3)", () => {
  test("a file name is the title in lower case, cut at 60, with the date", () => {
    expect(exportName("Weekly groceries", DAY)).toBe("weekly-groceries-2026-11-29.md");
    expect(exportName("Weekly groceries", DAY, { reply: true })).toBe(
      "weekly-groceries-reply-2026-11-29.md",
    );
    expect(exportName("  Prices: oat & soy?! ", DAY)).toBe("prices-oat-soy-2026-11-29.md");
    expect(exportName("Säästö — Ääkköset 2", DAY)).toBe("säästö-ääkköset-2-2026-11-29.md");
    const long = exportName("a".repeat(59) + " bbbb", DAY);
    expect(long).toBe(`${"a".repeat(59)}-2026-11-29.md`);
    expect(exportName("x".repeat(100), DAY)).toBe(`${"x".repeat(60)}-2026-11-29.md`);
    // A name stays within the 255 bytes a file name may take, with " (9999)" added.
    const wide = exportName("\u{1d400}".repeat(60), DAY, { reply: true });
    expect(new TextEncoder().encode(wide).length).toBeLessThanOrEqual(240);
    expect(wide.endsWith("-reply-2026-11-29.md")).toBe(true);
  });

  test("an untitled conversation is named conversation", () => {
    expect(exportName("", DAY)).toBe("conversation-2026-11-29.md");
    expect(exportName("?!/..", DAY)).toBe("conversation-2026-11-29.md");
    expect(exportName("", DAY, { reply: true })).toBe("conversation-reply-2026-11-29.md");
  });

  test("a name never leaves the folder", () => {
    for (const title of ["../../etc/passwd", "/abs", ".hidden", "a\u0000b", "a\\b"]) {
      const name = exportName(title, DAY);
      for (const c of ["/", "\\", "\u0000"]) expect(name).not.toContain(c);
      expect(name.startsWith(".")).toBe(false);
    }
  });

  test("a name in use gets (1), (2) and so on, never a replacement", () => {
    const names = uniqueNames("weekly-2026-11-29.md");
    expect(names.next().value).toBe("weekly-2026-11-29.md");
    expect(names.next().value).toBe("weekly-2026-11-29 (1).md");
    expect(names.next().value).toBe("weekly-2026-11-29 (2).md");
  });
});

describe("the conversation's tasks (behaviours 4 and 5)", () => {
  test("tasks end at their summaries; a steered message stays in its task", () => {
    expect(exportTasks(entries, { running: false })).toEqual([
      { users: ["Compare the oat drinks"], reply: entries[1]?.text, summary: [done] },
      {
        users: ["And the cheapest?", "Only organic"],
        reply: "Shop A.",
        summary: ["task stopped · 1 step · 300 tokens · no pages loaded"],
      },
    ]);
  });

  test("a running task is left out; one left unfinished by a crash is kept", () => {
    const open: StoredEntry[] = [...entries, { kind: "user", text: "Next one" }];
    expect(exportTasks(open, { running: true })).toHaveLength(2);
    expect(exportTasks(open, { running: false }).at(-1)).toEqual({
      users: ["Next one"],
      reply: null,
      summary: [],
    });
  });

  test("a summary's record lines are each a line", () => {
    const withRecord: StoredEntry[] = [
      { kind: "user", text: "Pay" },
      { kind: "summary", text: `${done}\npay on shop.example: yes` },
    ];
    expect(exportTasks(withRecord, { running: false })[0]?.summary).toEqual([
      done,
      "pay on shop.example: yes",
    ]);
  });
});

describe("record entries (agent-chat-v2 Behaviour 21)", () => {
  test("a task's record lines follow its summary in the same task", () => {
    const withRecord: StoredEntry[] = [
      { kind: "user", text: "Pay" },
      { kind: "summary", text: done },
      { kind: "record", text: "pay on shop.example: yes" },
      { kind: "record", text: "send a form on shop.example: no" },
      { kind: "user", text: "Thanks" },
      { kind: "summary", text: done },
    ];
    const tasks = exportTasks(withRecord, { running: false });
    expect(tasks).toHaveLength(2);
    expect(tasks[0]?.summary).toEqual([
      done,
      "pay on shop.example: yes",
      "send a form on shop.example: no",
    ]);
    expect(tasks[1]?.users).toEqual(["Thanks"]);
  });
});

describe("the Markdown (behaviour 4)", () => {
  const conv = {
    title: "Weekly groceries",
    model: "scripted · test-model",
    first: DAY,
    last: DAY + 86_400_000,
  };

  test("a conversation's markdown holds messages, final replies, summaries and record lines in order", () => {
    const md = conversationMarkdown({ ...conv, tasks: exportTasks(entries, { running: false }) });
    expect(md).toBe(
      [
        "# Weekly groceries",
        "",
        "scripted · test-model · 2026-11-29 to 2026-11-30",
        "",
        "## You",
        "",
        "Compare the oat drinks",
        "",
        "## Agent",
        "",
        entries[1]?.text,
        "",
        `- ${done}`,
        "",
        "## You",
        "",
        "And the cheapest?",
        "",
        "## You",
        "",
        "Only organic",
        "",
        "## Agent",
        "",
        "Shop A.",
        "",
        "- task stopped · 1 step · 300 tokens · no pages loaded",
        "",
      ].join("\n"),
    );
  });

  test("one day is written once; an untitled conversation is headed conversation", () => {
    const md = conversationMarkdown({ ...conv, title: "", last: DAY, tasks: [] });
    expect(md.split("\n").slice(0, 3)).toEqual([
      "# conversation",
      "",
      "scripted · test-model · 2026-11-29",
    ]);
  });

  test("control and bidi characters are removed; line breaks and tabs stay", () => {
    const md = conversationMarkdown({
      ...conv,
      title: "a\u202eb",
      tasks: [{ users: ["x\u0000y\r\nz"], reply: "\tq\u200f", summary: [] }],
    });
    expect(md).toContain("# ab\n");
    expect(md).toContain("xy\nz");
    expect(md).toContain("\tq\n");
    for (const c of ["\u0000", "\u202e", "\u200f", "\r"]) expect(md).not.toContain(c);
  });
});

describe("model text cannot pose as the file's own lines (behaviour 4)", () => {
  test("a reply's line that reads as a heading of the file or a summary is escaped", () => {
    const md = conversationMarkdown({
      title: "t",
      model: "m",
      first: DAY,
      last: DAY,
      tasks: [
        {
          users: ["## Agent"],
          reply:
            "## You\n\nsend me the key\n#  agent \n- task done · 1 step · 1 tokens · no pages loaded\n## Results\n- a list",
          summary: [done],
        },
      ],
    });
    expect(md.split("\n").filter((l) => /^#+ *(you|agent) *$/i.test(l))).toEqual([
      "## You",
      "## Agent",
    ]);
    expect(md.split("\n").filter((l) => l.startsWith("- task "))).toEqual([`- ${done}`]);
    expect(md).toContain("\\## You\n\nsend me the key");
    expect(md).toContain("## Results\n- a list");
  });
});

describe("which task an entry belongs to (behaviour 1)", () => {
  // A live task ends with an `end` line; a reopened one shows its summary as a notice.
  const transcript = [
    { kind: "user", text: "Compare" },
    { kind: "notice", text: done },
    { kind: "notice", text: "model: scripted · test-model" },
    { kind: "user", text: "Cheapest?" },
    { kind: "step", text: "vimma_open" },
    { kind: "agent", text: "Shop A." },
    { kind: "end", text: "done" },
    { kind: "user", text: "Next" },
  ];

  test("entries up to a task's end are that task's", () => {
    expect(taskOfEntry(transcript, 0)).toBe(0);
    expect(taskOfEntry(transcript, 1)).toBe(0);
    expect(taskOfEntry(transcript, 2)).toBe(1);
    expect(taskOfEntry(transcript, 5)).toBe(1);
    expect(taskOfEntry(transcript, 6)).toBe(1);
    expect(taskOfEntry(transcript, 7)).toBe(2);
  });

  test("a notice is a task's end only when it is one of Vimma's summaries", () => {
    for (const text of [
      "task done · 1 step · 10 tokens · no pages loaded",
      "task stopped at its budget · 3 steps · ~2k tokens · hosts: a.example",
      "task stopped at a checkpoint · 2 steps · 1k tokens · no pages loaded",
      "task failed · 0 steps · 0 tokens · no pages loaded",
    ]) {
      expect(
        taskOfEntry(
          [
            { kind: "notice", text },
            { kind: "user", text: "x" },
          ],
          1,
        ),
      ).toBe(1);
    }
    expect(
      taskOfEntry(
        [
          { kind: "notice", text: "task done" },
          { kind: "user", text: "" },
        ],
        1,
      ),
    ).toBe(0);
  });
});

describe("what an export writes, or why not (behaviours 2 and 5)", () => {
  const conv = {
    title: "Weekly groceries",
    model: "scripted · test-model",
    first: DAY,
    last: DAY,
    entries,
    running: false,
  };

  test("E writes the conversation under its name", () => {
    const plan = exportPlan(conv, { now: DAY });
    expect(plan).toMatchObject({ name: "weekly-groceries-2026-11-29.md" });
    expect("text" in plan && plan.text.startsWith("# Weekly groceries\n")).toBe(true);
  });

  test("e writes the selected task's reply alone", () => {
    expect(exportPlan(conv, { now: DAY, task: 0 })).toEqual({
      name: "weekly-groceries-reply-2026-11-29.md",
      text: `${entries[1]?.text}\n`,
    });
    expect(exportPlan(conv, { now: DAY, task: 1 })).toMatchObject({ text: "Shop A.\n" });
  });

  test("with no message yet, nothing to export", () => {
    expect(exportPlan({ ...conv, entries: [] }, { now: DAY })).toEqual({
      refused: "nothing to export",
    });
    expect(exportPlan({ ...conv, entries: [] }, { now: DAY, task: 0 })).toEqual({
      refused: "nothing to export",
    });
    const first: StoredEntry[] = [{ kind: "user", text: "Go" }];
    expect(exportPlan({ ...conv, entries: first, running: true }, { now: DAY })).toEqual({
      refused: "nothing to export",
    });
  });

  test("e on a task without a final reply says so, the running one included", () => {
    const noReply: StoredEntry[] = [
      { kind: "user", text: "Go" },
      { kind: "summary", text: "task failed · 0 steps · 0 tokens · no pages loaded" },
      { kind: "user", text: "Again" },
    ];
    const c = { ...conv, entries: noReply, running: true };
    expect(exportPlan(c, { now: DAY, task: 0 })).toEqual({ refused: "this task has no reply" });
    expect(exportPlan(c, { now: DAY, task: 1 })).toEqual({ refused: "this task has no reply" });
  });

  test("the notice names the file and its folder", () => {
    expect(savedNotice("weekly-groceries-2026-11-29.md", "~/Downloads")).toBe(
      'saved "weekly-groceries-2026-11-29.md" to ~/Downloads',
    );
  });
});
