// docs/specs/agent-chat-v2.md Behaviours 30-32, V18: find in the transcript, the input's
// history and the final reply of a task, as the chat window's pure side.
import { describe, expect, test } from "vitest";
import { Transcript, chatKey } from "../src/agent/agent-chat.mjs";
import type { Entry } from "../src/agent/agent-chat.mjs";
import {
  entrySearchText,
  findEntry,
  finalReply,
  historyStep,
  sentMessages,
} from "../src/agent/agent-chat-nav.mjs";

const user = (text: string): Entry => ({ kind: "user", text });
const agent = (text: string): Entry => ({ kind: "agent", text });
const step = (text: string, outcome?: string): Entry => ({
  kind: "step",
  text,
  ...(outcome ? { outcome } : {}),
});
const end = (text: string): Entry => ({ kind: "end", text });

describe("chatKey with and without a find (Behaviour 30, V18)", () => {
  test("/ asks for the text to find", () => {
    expect(chatKey("", "/")).toEqual({ kind: "do", what: "find" });
    expect(chatKey("", "/", { finding: true })).toEqual({ kind: "do", what: "find" });
  });

  test("without a find, n is a new conversation, N and Esc do nothing", () => {
    expect(chatKey("", "n")).toEqual({ kind: "do", what: "new" });
    expect(chatKey("", "N")).toEqual({ kind: "none" });
    expect(chatKey("", "shift+n")).toEqual({ kind: "none" });
    expect(chatKey("", "esc")).toEqual({ kind: "none" });
  });

  test("while a find is active, n and N move between matches and Esc ends it", () => {
    const f = { finding: true };
    expect(chatKey("", "n", f)).toEqual({ kind: "do", what: "find-next" });
    expect(chatKey("", "N", f)).toEqual({ kind: "do", what: "find-previous" });
    expect(chatKey("", "shift+n", f)).toEqual({ kind: "do", what: "find-previous" });
    expect(chatKey("", "esc", f)).toEqual({ kind: "do", what: "find-end" });
    // Every other key keeps its meaning during a find.
    expect(chatKey("", "j", f)).toEqual({ kind: "do", what: "down" });
    expect(chatKey("", "y", f)).toEqual({ kind: "do", what: "yank" });
  });

  test("Y copies the task's final reply, y still the entry (Behaviour 32)", () => {
    expect(chatKey("", "Y")).toEqual({ kind: "do", what: "yank-reply" });
    expect(chatKey("", "shift+y")).toEqual({ kind: "do", what: "yank-reply" });
    expect(chatKey("", "y")).toEqual({ kind: "do", what: "yank" });
  });

  test("gx follows the entry's link (Behaviour 33)", () => {
    expect(chatKey("g", "x")).toEqual({ kind: "do", what: "link" });
    expect(chatKey("g", "g")).toEqual({ kind: "do", what: "top" });
    expect(chatKey("", "x")).toEqual({ kind: "none" });
  });
});

describe("the text a find looks in", () => {
  test("a reply is found by the characters it shows, not its Markdown marks", () => {
    expect(entrySearchText(agent("Buy **oat** milk"))).toBe("Buy oat milk");
    expect(entrySearchText(agent("| a | b |\n|---|---|\n| 1 | 2 |"))).toContain("1");
    expect(entrySearchText(agent("see [the shop](https://shop.example/)"))).toBe(
      "see the shop (https://shop.example/)",
    );
  });

  test("a step is found by its line, outcome included", () => {
    expect(entrySearchText(step("open shop.example", "asked → yes"))).toBe(
      "· open shop.example — asked → yes",
    );
    expect(entrySearchText(user("first\nsecond"))).toBe("first\nsecond");
  });
});

describe("findEntry (Behaviour 30)", () => {
  const entries = [user("Find milk"), step("open shop"), agent("Oat MILK is 2 €"), end("done")];

  test("the next entry holding the text, ignoring case, after the selected one", () => {
    expect(findEntry(entries, 0, "milk", "next")).toEqual({
      index: 2,
      wrapped: false,
      nth: 2,
      count: 2,
    });
  });

  test("past the last match it wraps to the first, and says so", () => {
    expect(findEntry(entries, 2, "milk", "next")).toEqual({
      index: 0,
      wrapped: true,
      nth: 1,
      count: 2,
    });
  });

  test("previous goes back, and wraps past the first", () => {
    expect(findEntry(entries, 2, "MILK", "previous")).toMatchObject({ index: 0, wrapped: false });
    expect(findEntry(entries, 0, "milk", "previous")).toMatchObject({ index: 2, wrapped: true });
  });

  test("the only match, selected already, is found again as a wrap", () => {
    expect(findEntry(entries, 1, "open", "next")).toEqual({
      index: 1,
      wrapped: true,
      nth: 1,
      count: 1,
    });
  });

  test("no match, an empty text and an empty transcript find nothing", () => {
    expect(findEntry(entries, 0, "bread", "next")).toBe(null);
    expect(findEntry(entries, 0, "", "next")).toBe(null);
    expect(findEntry([], -1, "milk", "next")).toBe(null);
  });

  test("with nothing selected (-1), next starts at the top and previous at the bottom", () => {
    expect(findEntry(entries, -1, "milk", "next")).toMatchObject({ index: 0, wrapped: false });
    expect(findEntry(entries, -1, "milk", "previous")).toMatchObject({ index: 2, wrapped: false });
  });
});

describe("the input's history (Behaviour 31)", () => {
  test("the messages the user sent, without the marks the window adds", () => {
    const t = new Transcript();
    t.user("first task");
    t.notice("you gave tab");
    t.user("and the bread", { during: true });
    t.user("next task", { after: true });
    expect(sentMessages(t.entries)).toEqual(["first task", "and the bread", "next task"]);
  });

  test("ctrl+p steps back from the draft, ctrl+n forward, and past the newest the draft returns", () => {
    const sent = ["one", "two", "three"];
    let r = historyStep(sent, null, "previous", "half typed");
    expect(r).toEqual({ state: { at: 2, draft: "half typed" }, value: "three" });
    r = historyStep(sent, r?.state ?? null, "previous", "three");
    expect(r).toEqual({ state: { at: 1, draft: "half typed" }, value: "two" });
    r = historyStep(sent, r?.state ?? null, "next", "two");
    expect(r).toEqual({ state: { at: 2, draft: "half typed" }, value: "three" });
    r = historyStep(sent, r?.state ?? null, "next", "three");
    expect(r).toEqual({ state: null, value: "half typed" });
  });

  test("nothing older than the oldest, nothing newer than the draft", () => {
    expect(historyStep(["one"], { at: 0, draft: "" }, "previous", "one")).toBe(null);
    expect(historyStep(["one"], null, "next", "draft")).toBe(null);
    expect(historyStep([], null, "previous", "draft")).toBe(null);
  });
});

describe("finalReply (Behaviour 32)", () => {
  const entries = [
    user("first"),
    agent("looking"),
    step("open a"),
    agent("first answer"),
    end("done"),
    user("second"),
    user("also this (added during the task)"),
    agent("second answer"),
    { kind: "notice", text: "task done · 3 steps" } as Entry,
    user("third"),
    step("open b"),
  ];

  test("the last reply of the task the selected entry belongs to", () => {
    for (const at of [0, 1, 2, 3, 4]) {
      expect(finalReply(entries, at)).toEqual({ text: "first answer", ended: true });
    }
    // A message added during the task is part of it; a stored summary ends it.
    for (const at of [5, 6, 7, 8]) {
      expect(finalReply(entries, at)).toEqual({ text: "second answer", ended: true });
    }
  });

  test("a running task's reply so far is not final; a task without one has none", () => {
    const running = [user("go"), agent("so far"), step("open")];
    expect(finalReply(running, 2)).toEqual({ text: "so far", ended: false });
    expect(finalReply(entries, 9)).toBe(null);
    expect(finalReply(entries, 10)).toBe(null);
  });

  test("a message sent after a running task waits; that task's reply after it is still its own", () => {
    const e = [
      user("first"),
      agent("first so far"),
      user("second (sent after the running task)"),
      agent("first answer"),
      end("done"),
      agent("second answer"),
      end("done"),
    ];
    expect(finalReply(e, 0)).toEqual({ text: "first answer", ended: true });
    expect(finalReply(e, 3)).toEqual({ text: "first answer", ended: true });
    expect(finalReply(e, 2)).toEqual({ text: "second answer", ended: true });
    expect(finalReply(e, 5)).toEqual({ text: "second answer", ended: true });
  });

  test("an entry before any task belongs to none", () => {
    const e = [{ kind: "notice", text: "you gave tab" } as Entry, user("go"), agent("ok")];
    expect(finalReply(e, 0)).toBe(null);
    expect(finalReply(e, 1)).toEqual({ text: "ok", ended: false });
  });
});
