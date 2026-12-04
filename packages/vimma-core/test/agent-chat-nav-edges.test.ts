// Edges of the chat window's find, history and `Y` that the weekly mutation run (#1693) found
// unpinned: the text a find looks in for each kind of Markdown block, the oldest message one
// ctrl+p away, and which task a reply belongs to while a message waits or after every task
// closed. docs/specs/agent-chat-v2.md Behaviours 30-32, V18; the main suite is
// agent-chat-nav.test.ts.
import { describe, expect, test } from "vitest";
import type { Entry } from "../src/agent/agent-chat.mjs";
import {
  entrySearchText,
  findEntry,
  finalReply,
  historyStep,
} from "../src/agent/agent-chat-nav.mjs";

const user = (text: string): Entry => ({ kind: "user", text });
const agent = (text: string): Entry => ({ kind: "agent", text });
const end = (text: string): Entry => ({ kind: "end", text });

describe("the text a find looks in, block by block", () => {
  test("each block is a line: a heading's words, a code block's text, a quote's lines", () => {
    expect(entrySearchText(agent("# Oat **milk**\n\nplain"))).toBe("Oat milk\nplain");
    expect(entrySearchText(agent("```\nconst a = 1;\n```"))).toBe("const a = 1;");
    expect(entrySearchText(agent("> quoted *words*\n>\n> second"))).toBe("quoted words\nsecond");
  });

  test("a rule adds no line; a list item shows its marker as drawn", () => {
    expect(entrySearchText(agent("above\n\n---\n\nbelow"))).toBe("above\nbelow");
    expect(entrySearchText(agent("- one\n- **two**\n\n1. first"))).toBe("• one\n• two\n1. first");
  });

  test("a table's row is its cells with a space between", () => {
    expect(entrySearchText(agent("| a | b |\n|---|---|\n| 1 | 2 |"))).toBe("a b\n1 2");
  });

  test("a find matches across a table's cells and in a code block", () => {
    const entries = [agent("| oat | milk |\n|---|---|\n| 1 | 2 |"), agent("```\nbread\n```")];
    expect(findEntry(entries, -1, "oat milk", "next")).toMatchObject({ index: 0, count: 1 });
    expect(findEntry(entries, -1, "bread", "next")).toMatchObject({ index: 1, count: 1 });
  });
});

test("ctrl+p reaches the oldest message", () => {
  expect(historyStep(["one", "two"], { at: 1, draft: "d" }, "previous", "two")).toEqual({
    state: { at: 0, draft: "d" },
    value: "one",
  });
});

describe("finalReply's owners", () => {
  test("while a message waits behind a running task, a reply is the running task's", () => {
    const e = [
      user("first"),
      end("done"),
      user("second"),
      user("third (sent after the running task)"),
      agent("second answer"),
      end("done"),
      agent("third answer"),
      end("done"),
    ];
    expect(finalReply(e, 2)).toEqual({ text: "second answer", ended: true });
    expect(finalReply(e, 3)).toEqual({ text: "third answer", ended: true });
    expect(finalReply(e, 0)).toBe(null);
  });

  test("an entry after every task closed belongs to the last task", () => {
    const e = [user("go"), agent("answer"), end("done"), agent("late")];
    expect(finalReply(e, 3)).toEqual({ text: "late", ended: true });
    expect(finalReply(e, 0)).toEqual({ text: "late", ended: true });
  });

  test("a reply before any task belongs to none", () => {
    const e = [agent("hello"), user("go")];
    expect(finalReply(e, 0)).toBe(null);
    expect(finalReply(e, 1)).toBe(null);
  });

  test("an index outside the transcript has no reply", () => {
    const e = [user("a"), agent("first"), end("done"), user("b"), agent("second"), end("done")];
    expect(finalReply(e, 99)).toBe(null);
    expect(finalReply(e, -1)).toBe(null);
  });
});
