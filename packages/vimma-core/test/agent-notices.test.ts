// docs/specs/agent-chat-v2.md Behaviours 6-7, V5: the notice in the browser window when a
// conversation's task ends or asks a checkpoint, and the desktop notification, which names no
// conversation, host or address.
import { describe, expect, test } from "vitest";
import { chatAskNotices, chatEndNotices } from "../src/agent/agent-notices.mjs";
import { prepareSave, saveWhat } from "../src/agent/agent-save.mjs";

const pay = {
  tool: "vimma_activate",
  what: { pay: { site: "shop.example", total: "Total 42,90 €", text: "Pay" } },
};
const form = {
  tool: "vimma_activate",
  what: { submit: { host: "shop.example", action: "https://shop.example/order?id=7" } },
};
const write = { tool: "vimma_api_call", what: { write: true, host: "api.shop.example" } };

describe("chatEndNotices", () => {
  test("a task done says how many steps it took", () => {
    expect(chatEndNotices("Weekly groceries", "done", "done", 31)).toEqual({
      notice: "built-in · Weekly groceries: done · 31 steps",
      alert: "Vimma's agent: task done",
    });
    expect(chatEndNotices("Weekly groceries", "done", "done", 1).notice).toBe(
      "built-in · Weekly groceries: done · 1 step",
    );
  });

  test("the cost of a CLI's run stays in the transcript", () => {
    const end = "done · ≈ $0.12 (claude estimate)";
    expect(chatEndNotices("Weekly groceries", "done", end, 4).notice).toBe(
      "built-in · Weekly groceries: done · 4 steps",
    );
  });

  test("a budget stop gives the end line's words", () => {
    const end = "stopped: 100 steps, the limit of [agent] max_steps";
    expect(chatEndNotices("Weekly groceries", "budget", end, 100)).toEqual({
      notice: "built-in · Weekly groceries: stopped: 100 steps, the limit of [agent] max_steps",
      alert: "Vimma's agent: task stopped",
    });
  });

  test("a stop and a failure", () => {
    expect(chatEndNotices("Groceries", "stopped", "stopped", 3)).toEqual({
      notice: "built-in · Groceries: stopped",
      alert: "Vimma's agent: task stopped",
    });
    const failed = chatEndNotices("Groceries", "error", "stopped: the model server failed", 2);
    expect(failed).toEqual({
      notice: "built-in · Groceries: stopped: the model server failed",
      alert: "Vimma's agent: task failed",
    });
  });

  test("an agent CLI's conversation is named after the CLI (issue #1743)", () => {
    const cli = { kind: "cli", cli: "claude-code" };
    expect(chatEndNotices("Weekly groceries", "done", "done", 3, cli)).toEqual({
      notice: "claude-code · Weekly groceries: done · 3 steps",
      alert: "Vimma's agent: task done",
    });
  });

  test("an untitled conversation is named as the window names it", () => {
    expect(chatEndNotices("", "done", "done", 2).notice).toBe(
      "built-in · New conversation: done · 2 steps",
    );
  });
});

describe("chatAskNotices", () => {
  test("a payment names the site in the window, and nothing outside it", () => {
    expect(chatAskNotices("Weekly groceries", pay)).toEqual({
      notice: "built-in · Weekly groceries asks to pay on shop.example",
      alert: "Vimma's agent: asks to pay",
    });
  });

  test("an agent CLI's checkpoint names the CLI in the window, and nothing outside it", () => {
    expect(chatAskNotices("Weekly groceries", pay, { kind: "cli", cli: "claude-code" })).toEqual({
      notice: "claude-code · Weekly groceries asks to pay on shop.example",
      alert: "Vimma's agent: asks to pay",
    });
  });

  test("a form and an API write", () => {
    expect(chatAskNotices("Weekly groceries", form)).toEqual({
      notice: "built-in · Weekly groceries asks to send a form to shop.example",
      alert: "Vimma's agent: asks to send a form",
    });
    expect(chatAskNotices("Weekly groceries", write)).toEqual({
      notice: "built-in · Weekly groceries asks to send a request to api.shop.example",
      alert: "Vimma's agent: asks to send a request to a service's API",
    });
  });

  test("a file save names the file in the window, and nothing outside it", () => {
    const p = prepareSave("prices.csv", [["milk", 1.09]], { maxChars: 500_000 });
    const save = {
      tool: "vimma_save",
      what: saveWhat(p, { name: "prices.csv", dir: "~/Downloads/vimma-agent" }),
    };
    const { notice, alert } = chatAskNotices("Weekly groceries", save);
    expect(notice).toMatch(/^built-in · Weekly groceries asks to save "prices\.csv" \(text\/csv, /);
    expect(alert).toBe("Vimma's agent: asks to save a file");
  });

  test("the desktop notification holds no title, host or address", () => {
    for (const q of [pay, form, write]) {
      const { alert } = chatAskNotices("Weekly groceries", q);
      expect(alert).not.toMatch(/Weekly|shop\.example|https?:/);
    }
    for (const outcome of ["done", "stopped", "budget", "error"]) {
      const { alert } = chatEndNotices("Weekly groceries", outcome, "stopped: on shop.example", 1);
      expect(alert).not.toMatch(/Weekly|shop\.example/);
    }
  });
});
