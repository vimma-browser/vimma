// docs/specs/agent-chat-v2.md Behaviours 12-14, V6, V7: how a task's end says to go on, when
// `continue` renews the budget, and the task text `r` brings back.
import { describe, expect, test } from "vitest";
import { endHint, isContinue, lastTaskText } from "../src/agent/agent-end.ts";

describe("the hint under an end line (Behaviour 12)", () => {
  test("one hint per outcome", () => {
    const steps = { limit: "steps" as const, used: 100, max: 100 };
    expect(endHint({ outcome: "budget", exceeded: steps })).toBe(
      'send "continue" to go on from here',
    );
    expect(endHint({ outcome: "stopped" })).toBe("r brings the task back to the input");
    expect(endHint({ outcome: "error", error: "401: bad key", status: 401 })).toBe(
      "Esc m to change the model or its key",
    );
    expect(endHint({ outcome: "error", error: "403: forbidden", status: 403 })).toBe(
      "Esc m to change the model or its key",
    );
    expect(endHint({ outcome: "error", error: "404: no such model", status: 404 })).toBe(
      "Esc m to change the model",
    );
    expect(endHint({ outcome: "error", error: "429: slow down", status: 429, waited: true })).toBe(
      "r brings the task back to the input",
    );
    expect(endHint({ outcome: "error", error: "NetworkError", waited: true })).toBe(
      "r brings the task back to the input",
    );
    expect(
      endHint({ outcome: "error", error: "claude-code exited (1): …", login: "run claude /login" }),
    ).toBe("run claude /login");
  });

  test("a task that is done, or failed another way, gets none", () => {
    expect(endHint({ outcome: "done" })).toBe(null);
    expect(endHint({ outcome: "error", error: "500: down", status: 500 })).toBe(null);
    expect(endHint({ outcome: "error", error: "the task failed" })).toBe(null);
    // Only an error's fields name a next step: a finished task carrying them gets none.
    expect(
      endHint({ outcome: "done", status: 401, waited: true, login: "run claude /login" }),
    ).toBe(null);
  });
});

describe("continue (Behaviour 13, V7)", () => {
  const budget = { outcome: "budget" };
  test("exactly the word, any case, after a budget stop of a model's task", () => {
    expect(isContinue("continue", budget, "anthropic")).toBe(true);
    expect(isContinue("  Continue\n", budget, "openai")).toBe(true);
    expect(isContinue("CONTINUE", budget, "openai")).toBe(true);
  });

  test("anything else is an ordinary message", () => {
    expect(isContinue("continue please", budget, "openai")).toBe(false);
    expect(isContinue("go on", budget, "openai")).toBe(false);
    expect(isContinue("continue", { outcome: "done" }, "openai")).toBe(false);
    expect(isContinue("continue", { outcome: "stopped" }, "openai")).toBe(false);
    expect(isContinue("continue", { outcome: "error" }, "openai")).toBe(false);
    expect(isContinue("continue", null, "openai")).toBe(false);
    // An agent CLI's run is a new process with its own counts.
    expect(isContinue("continue", budget, "cli")).toBe(false);
  });
});

describe("the task r brings back (Behaviour 14)", () => {
  test("the message that started the last task, not one added during it", () => {
    expect(
      lastTaskText([
        { kind: "user", text: "first task" },
        { kind: "agent", text: "done it" },
        { kind: "summary", text: "task done" },
        { kind: "user", text: "second task" },
        { kind: "user", text: "and oat milk" },
        { kind: "summary", text: "task stopped" },
      ]),
    ).toBe("second task");
  });

  test("record lines after the last summary belong to that task", () => {
    expect(
      lastTaskText([
        { kind: "user", text: "first task" },
        { kind: "summary", text: "task done" },
        { kind: "record", text: "pay on shop.example: yes" },
        { kind: "user", text: "second task" },
        { kind: "summary", text: "task done" },
        { kind: "record", text: "send a form on shop.example: yes" },
      ]),
    ).toBe("second task");
  });

  test("a task without a summary yet, and none at all", () => {
    expect(lastTaskText([{ kind: "user", text: "only" }])).toBe("only");
    expect(lastTaskText([])).toBe(null);
    // With no summary at all, the task starts at the first message.
    expect(
      lastTaskText([
        { kind: "user", text: "the task" },
        { kind: "user", text: "and oat milk" },
      ]),
    ).toBe("the task");
    expect(lastTaskText([{ kind: "summary", text: "task done" }])).toBe(null);
  });
});
