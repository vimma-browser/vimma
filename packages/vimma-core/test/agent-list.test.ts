// agent-chat-v2 Behaviour 34: a running conversation's row in the conversation list shows its
// steps against the limit, its cost when one is known, and `asks` while a question waits.
import { describe, expect, test } from "vitest";
import { listRow } from "../src/agent/agent-list.ts";

const now = Date.UTC(2026, 10, 29, 12, 0);
const provider = { name: "claude", model: "opus" };
const budget = {
  steps: 14,
  maxSteps: 100,
  tokens: 12_000,
  estimated: false,
  cost: null as number | null,
};
const idle = {
  title: "Weekly groceries",
  provider,
  running: false,
  waiting: false,
  budget: null,
  used: now - 5 * 60_000,
};

describe("listRow", () => {
  test("a conversation that does not run shows its last use", () => {
    expect(listRow(idle, now)).toEqual({
      label: "Weekly groceries",
      detail: "claude · opus · 5 min ago",
    });
  });

  test("a running conversation shows its steps against the limit", () => {
    expect(listRow({ ...idle, running: true, budget }, now)).toEqual({
      label: "● Weekly groceries",
      detail: "claude · opus · 14/100",
    });
  });

  test("with no step limit, the steps alone", () => {
    const open = { ...budget, maxSteps: null };
    expect(listRow({ ...idle, running: true, budget: open }, now).detail).toBe(
      "claude · opus · 14 steps",
    );
    expect(listRow({ ...idle, running: true, budget: { ...open, steps: 1 } }, now).detail).toBe(
      "claude · opus · 1 step",
    );
  });

  test("its cost when the provider has prices", () => {
    const row = listRow({ ...idle, running: true, budget: { ...budget, cost: 0.4072 } }, now);
    expect(row.detail).toBe("claude · opus · 14/100 · ≈ $0.41");
  });

  test("asks while a question of it waits", () => {
    const row = listRow(
      { ...idle, running: true, waiting: true, budget: { ...budget, cost: 0.41 } },
      now,
    );
    expect(`${row.label} · ${row.detail}`).toBe(
      "● Weekly groceries · claude · opus · 14/100 · ≈ $0.41 · asks",
    );
  });

  test("an agent CLI's row shows the cost it reported, and none before it reports one", () => {
    const cli = { name: "claude-code", model: "", cli: "claude" };
    const status = { ...budget, cli: "claude", tokensReported: true, minutes: 2 };
    expect(
      listRow(
        { ...idle, provider: cli, running: true, budget: { ...status, reportedCost: 1.234 } },
        now,
      ).detail,
    ).toBe("claude-code · claude · 14/100 · ≈ $1.23");
    expect(
      listRow(
        { ...idle, provider: cli, running: true, budget: { ...status, reportedCost: null } },
        now,
      ).detail,
    ).toBe("claude-code · claude · 14/100");
  });

  test("a new conversation without a title is named so", () => {
    expect(listRow({ ...idle, title: "" }, now).label).toBe("New conversation");
  });

  test("a running conversation before its budget exists shows no steps", () => {
    expect(listRow({ ...idle, running: true }, now).detail).toBe("claude · opus");
  });
});
