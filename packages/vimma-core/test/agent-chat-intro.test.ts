// docs/specs/agent-chat-v2.md Behaviour 28, V21: an empty transcript introduces the window with
// three starter tasks, as text, and the five keys a first task needs.
import { describe, expect, test } from "vitest";
import { emptyTranscript } from "../src/agent/agent-chat-intro.mjs";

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
