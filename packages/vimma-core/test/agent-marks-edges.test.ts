// docs/specs/agent-browser-parity.md, behaviour 13 and P25: the edges of which agent a tab's
// mark names, and of how marks end.
import { describe, expect, test } from "vitest";
import { AGENT_MARK_MS, AgentMarks } from "../src/agent/agent-marks.ts";

describe("the agent a mark names", () => {
  test("an agent that enters again counts as the last to enter", () => {
    const marks = new AgentMarks<string>();
    marks.enter("t1", "a");
    marks.enter("t1", "b");
    marks.enter("t1", "a");
    marks.enter("t1", "c");
    marks.leave("t1", "c", 0);
    // Of those still acting, a entered last.
    expect(marks.who("t1", 0)).toBe("a");
  });

  test("when one of several calls leaves, the agent that entered last is named", () => {
    const marks = new AgentMarks<string>();
    marks.enter("t1", "a");
    marks.enter("t1", "b");
    marks.enter("t1", "a");
    marks.enter("t1", "b");
    // a still has a call in flight, but b entered after it.
    marks.leave("t1", "a", 0);
    expect(marks.who("t1", 0)).toBe("b");
  });

  test("of three still acting, the last to enter", () => {
    const marks = new AgentMarks<string>();
    for (const who of ["a", "b", "c", "d"]) marks.enter("t1", who);
    marks.leave("t1", "d", 0);
    expect(marks.who("t1", 0)).toBe("c");
  });
});

describe("a leave without its enter", () => {
  test("of a tab never marked does nothing", () => {
    const marks = new AgentMarks<string>();
    expect(() => marks.leave("t9", "a", 0)).not.toThrow();
    expect(marks.who("t9", 0)).toBeNull();
    expect(marks.keys(0)).toEqual([]);
  });

  test("of an agent not acting there neither names it nor keeps the mark longer", () => {
    const marks = new AgentMarks<string>();
    marks.touch("t1", "a", 0);
    marks.leave("t1", "b", 10_000);
    expect(marks.who("t1", AGENT_MARK_MS - 1)).toBe("a");
    expect(marks.who("t1", 11_000)).toBeNull();
  });
});

describe("sweep", () => {
  test("says when the first of the waiting marks ends, in any order", () => {
    const marks = new AgentMarks<string>();
    marks.touch("t1", "a", 0);
    marks.touch("t2", "b", 1000);
    expect(marks.sweep(500)).toBe(AGENT_MARK_MS);
    const reversed = new AgentMarks<string>();
    reversed.touch("t2", "b", 1000);
    reversed.touch("t1", "a", 0);
    expect(reversed.sweep(500)).toBe(AGENT_MARK_MS);
  });

  test("forgets an ended mark, even when asked about a time before it ended", () => {
    const marks = new AgentMarks<string>();
    marks.touch("t1", "a", 0);
    expect(marks.sweep(AGENT_MARK_MS)).toBeNull();
    expect(marks.who("t1", 0)).toBeNull();
    expect(marks.keys(0)).toEqual([]);
  });
});
