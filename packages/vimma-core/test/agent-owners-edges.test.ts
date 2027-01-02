// Edges of the agent workspace's tab owners that the weekly mutation run (#1693) found unpinned:
// the tabs key of a connection named by a string that is not a conversation's, a tabs key whose
// session part is empty, and idle tabs selected at the same instant. docs/specs/mcp-session-grants.md
// S3 and docs/specs/agent-one-question.md behaviour 15; the main suite is agent-owners.test.ts.
import { expect, test } from "vitest";
import {
  pickIdleTab,
  sessionOfTabsKey,
  sessionTabsKey,
  taskTabsKey,
} from "../src/agent/agent-owners.ts";

test("a connection named by a string keeps its tabs under its process's session", () => {
  expect(sessionTabsKey("ctl-3", "ab")).toBe("session:ab");
  expect(sessionTabsKey("ctl-3")).toBe("conn:ctl-3");
  expect(sessionTabsKey("builtin:3", "ab")).toBe("builtin:3");
});

test("a task's key names its session even when that is empty", () => {
  expect(sessionOfTabsKey(taskTabsKey("", 2))).toBe("");
});

test("of idle tabs selected last at the same instant, the first is used", () => {
  const idle = [
    { tab: "a", selected: false, lastAccessed: 5 },
    { tab: "b", selected: false, lastAccessed: 5 },
  ];
  expect(pickIdleTab(idle)).toBe("a");
});
