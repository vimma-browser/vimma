// docs/specs/agent-chat-v2.md Behaviour 28, V21: an empty transcript introduces the window with
// three starter tasks, as text, and the five keys a first task needs.
import { describe, expect, test } from "vitest";
import { emptyTranscript, firstUse } from "../src/agent/agent-chat-intro.ts";

describe("the empty transcript", () => {
  test("shows the three starter tasks as examples", () => {
    expect(emptyTranscript().tasks).toEqual([
      "Compare the price of oat drink in three shops",
      "Summarise the page I gave you",
      "Find the opening hours of the nearest library",
    ]);
  });

  test("says the tasks are examples to write, since no key sends them (V21)", () => {
    const { lead } = emptyTranscript();
    expect(lead).toBe("Write a task in the input below, such as:");
  });

  test("shows the five keys, each with what it does", () => {
    expect(emptyTranscript().keys).toEqual([
      { key: "Enter", what: "sends" },
      { key: "ctrl+Enter", what: "sends and asks at every step" },
      { key: "Esc then s", what: "stops" },
      { key: "Esc then P", what: "gives the agent the selected tab" },
      { key: "Esc then m", what: "changes the model" },
    ]);
  });

  test("its wording is plain: no exclamation mark", () => {
    const { lead, tasks, keys } = emptyTranscript();
    const all = [lead, ...tasks, ...keys.flatMap((k) => [k.key, k.what])].join("\n");
    expect(all).not.toContain("!");
  });

  test("is frozen, so the view cannot change it for the next window", () => {
    const view = emptyTranscript();
    expect(Object.isFrozen(view.tasks)).toBe(true);
    expect(Object.isFrozen(view.keys)).toBe(true);
    expect(Object.isFrozen(view.keys[0])).toBe(true);
  });
});

// The starter tasks show only until the user's first task, from any conversation: after it, a
// new conversation's empty transcript shows the keys alone.
describe("the starter tasks after the first task", () => {
  test("a fresh profile, with no task sent and no conversation stored, is a first use", () => {
    expect(firstUse({ sentBefore: false, conversations: [] })).toBe(true);
    expect(firstUse({ sentBefore: false, conversations: [[], [{ kind: "notice" }]] })).toBe(true);
  });

  test("a task sent before, in any conversation, ends it", () => {
    expect(firstUse({ sentBefore: true, conversations: [] })).toBe(false);
    expect(
      firstUse({ sentBefore: false, conversations: [[], [{ kind: "user" }, { kind: "reply" }]] }),
    ).toBe(false);
  });

  test("after the first use the empty transcript keeps its keys and drops the examples", () => {
    const later = emptyTranscript({ firstUse: false });
    expect(later.tasks).toEqual([]);
    expect(later.lead).toBe("Write a task in the input below.");
    expect(later.keys).toEqual(emptyTranscript().keys);
  });

  test("on the first use it shows the examples, as before", () => {
    expect(emptyTranscript({ firstUse: true })).toEqual(emptyTranscript());
    expect(emptyTranscript({ firstUse: true }).tasks).toHaveLength(3);
  });
});
