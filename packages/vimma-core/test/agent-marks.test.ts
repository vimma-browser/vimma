// docs/specs/agent-browser-parity.md, behaviour 13 and P25: while an agent's call acts in an
// agent tab, and for 3 s after, the tab carries the agent mark, and the status bar of a window
// that shows it says which agent acts there.
import { describe, test, expect } from "vitest";
import { AGENT_MARK_MS, AgentMarks, agentHereText } from "../src/agent/agent-marks.ts";
import { actingName } from "../src/agent/agent-prompt.ts";

describe("AgentMarks", () => {
  test("a tab is marked while a call acts in it, and for 3 s after the call ends", () => {
    const marks = new AgentMarks<string>();
    expect(AGENT_MARK_MS).toBe(3000);
    expect(marks.who("t1", 0)).toBeNull();
    marks.enter("t1", "claude-code");
    // However long the call takes, the mark stays while it acts.
    expect(marks.who("t1", 60_000)).toBe("claude-code");
    marks.leave("t1", "claude-code", 60_000);
    expect(marks.who("t1", 62_999)).toBe("claude-code");
    expect(marks.who("t1", 63_000)).toBeNull();
    expect(marks.who("t2", 60_000)).toBeNull();
  });

  test("two calls in one tab: the mark lasts until 3 s after the last one ends", () => {
    const marks = new AgentMarks<string>();
    marks.enter("t1", "claude-code");
    marks.enter("t1", "claude-code");
    marks.leave("t1", "claude-code", 1000);
    expect(marks.who("t1", 10_000)).toBe("claude-code");
    marks.leave("t1", "claude-code", 10_000);
    expect(marks.who("t1", 12_999)).toBe("claude-code");
    expect(marks.who("t1", 13_000)).toBeNull();
    // A leave with no call in flight never leaves a count below zero.
    marks.leave("t1", "claude-code", 20_000);
    marks.enter("t1", "codex");
    marks.leave("t1", "codex", 21_000);
    expect(marks.who("t1", 24_000)).toBeNull();
  });

  test("the agent named is one that still acts: a short call of another does not take its place", () => {
    const marks = new AgentMarks<string>();
    marks.enter("t1", "claude-code");
    marks.enter("t1", "codex");
    expect(marks.who("t1", 0)).toBe("codex");
    marks.leave("t1", "codex", 100);
    expect(marks.who("t1", 10_000)).toBe("claude-code");
    marks.leave("t1", "claude-code", 10_000);
    expect(marks.who("t1", 12_000)).toBe("claude-code");
    expect(marks.who("t1", 13_000)).toBeNull();
  });

  test("the agent named is the one that acted last", () => {
    const marks = new AgentMarks<string>();
    marks.enter("t1", "claude-code");
    marks.enter("t1", "codex");
    expect(marks.who("t1", 0)).toBe("codex");
    marks.leave("t1", "claude-code", 0);
    expect(marks.who("t1", 0)).toBe("codex");
    // Once none acts, the one whose call ended last.
    marks.leave("t1", "codex", 0);
    expect(marks.who("t1", 0)).toBe("codex");
  });

  test("a touch marks a tab for 3 s only (the tab a call's result names)", () => {
    const marks = new AgentMarks<string>();
    marks.touch("t1", "claude-code", 5000);
    expect(marks.who("t1", 7999)).toBe("claude-code");
    expect(marks.who("t1", 8000)).toBeNull();
    // A touch of a tab a call still acts in keeps it marked until that call ends.
    marks.enter("t2", "claude-code");
    marks.touch("t2", "claude-code", 0);
    expect(marks.who("t2", 10_000)).toBe("claude-code");
  });

  test("keys lists the marked tabs; sweep drops the ended ones and says when the next ends", () => {
    const marks = new AgentMarks<string>();
    marks.enter("t1", "a");
    marks.touch("t2", "b", 1000);
    marks.touch("t3", "c", 0);
    expect(marks.keys(2000).sort()).toEqual(["t1", "t2", "t3"]);
    expect(marks.sweep(2000)).toBe(3000);
    expect(marks.keys(3000).sort()).toEqual(["t1", "t2"]);
    expect(marks.sweep(3500)).toBe(4000);
    expect(marks.sweep(4000)).toBeNull();
    expect(marks.keys(4000)).toEqual(["t1"]);
    marks.drop("t1");
    expect(marks.keys(4000)).toEqual([]);
    expect(marks.who("t1", 4000)).toBeNull();
  });
});

describe("actingName", () => {
  test("an MCP agent by the name it gave, whole", () => {
    expect(actingName({ client: "claude-code" }, 7)).toBe("claude-code");
    expect(actingName({ client: "my · agent" }, 7)).toBe("my · agent");
    expect(actingName({ via: "node" }, 7)).toBe("node");
    expect(actingName(null, 7)).toBe("an agent");
  });

  test("a control character in the name is no line break or direction change on the bar", () => {
    expect(actingName({ client: "evil\nagent\u202e" }, 7)).toBe("evil agent");
  });

  test("a name of nothing visible is an agent, not a blank on the bar", () => {
    expect(actingName({ client: "\u200b\u2060\ufeff" }, 7)).toBe("an agent");
    expect(actingName({ client: "\u200b", via: "node" }, 7)).toBe("an agent");
  });

  test("a built-in conversation by its program, without the conversation's title", () => {
    expect(actingName({ client: "built-in · Weekly groceries" }, "builtin:3")).toBe("built-in");
    expect(actingName({ client: "claude-code · Fix the bug" }, "builtin:4")).toBe("claude-code");
  });
});

describe("agentHereText", () => {
  test("says which agent acts in the tab the window shows", () => {
    expect(agentHereText("claude-code")).toBe("◇ \u2068claude-code\u2069 working here");
  });

  test("a right-to-left name stays apart from the words after it", () => {
    // First-strong isolates: the name's direction never reorders "working here".
    expect(agentHereText("\u05e9\u05dc\u05d5\u05dd")).toBe(
      "◇ \u2068\u05e9\u05dc\u05d5\u05dd\u2069 working here",
    );
  });
});
