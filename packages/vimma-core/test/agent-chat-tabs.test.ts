// Spec: docs/specs/agent-chat-v2.md, Behaviours 17-19 (V9, V10): `gt` and `:agent tab` go to
// the conversation's tab, `:agent release` hands a tab back, and a refusal names the owner.
import { describe, expect, test } from "vitest";
import { chatKey, parseAgentCommand } from "../src/agent/agent-chat.mjs";
import {
  NO_TAB,
  givenReopenedNotice,
  ownerRefusal,
  releaseRefusal,
  releasedNotice,
} from "../src/agent/agent-chat-tabs.mjs";

describe("the conversation's tab (Behaviour 17)", () => {
  test("gt in the window's normal mode goes to it; gg still goes to the top", () => {
    expect(chatKey("", "g")).toEqual({ kind: "pending", pending: "g" });
    expect(chatKey("g", "t")).toEqual({ kind: "do", what: "tab" });
    expect(chatKey("g", "g")).toEqual({ kind: "do", what: "top" });
    expect(chatKey("", "t")).toEqual({ kind: "none" });
  });

  test(":agent tab and :agent release are words of :agent", () => {
    expect(parseAgentCommand("tab")).toEqual({ kind: "tab" });
    expect(parseAgentCommand(" Release ")).toEqual({ kind: "release" });
    expect(parseAgentCommand("relase")).toMatchObject({
      kind: "refuse",
      text: expect.stringContaining('did you mean "release"?'),
    });
  });

  test("with no tab it says so", () => {
    expect(NO_TAB).toBe("this conversation has no tab");
  });
});

describe("releasing a tab (Behaviour 18, 19)", () => {
  const ask = (over: Partial<Parameters<typeof releaseRefusal>[0]> = {}) =>
    releaseRefusal({
      id: 1,
      owner: 1,
      ownerTitle: "Weekly groceries",
      running: false,
      title: "Maito · Kauppa",
      ...over,
    });

  test("the conversation's own tab is released, and the transcript says so", () => {
    expect(ask()).toBeNull();
    expect(releasedNotice("Maito · Kauppa")).toBe('you released tab "Maito · Kauppa"');
  });

  test("refused while the conversation's task runs", () => {
    expect(ask({ running: true })).toBe("a task is running; s stops it");
  });

  test("another conversation's tab names its owner", () => {
    expect(ask({ id: 2 })).toBe(
      'tab "Maito · Kauppa" belongs to built-in · Weekly groceries; release it there first',
    );
    expect(ask({ id: 2, running: true })).toBe(
      'tab "Maito · Kauppa" belongs to built-in · Weekly groceries; release it there first',
    );
  });

  test("another conversation that runs an agent CLI is named after the CLI (issue #1743)", () => {
    const ownerProvider = { kind: "cli", cli: "claude-code" };
    expect(ask({ id: 2, ownerProvider })).toBe(
      'tab "Maito · Kauppa" belongs to claude-code · Weekly groceries; release it there first',
    );
    expect(ownerRefusal("Maito · Kauppa", "", ownerProvider)).toBe(
      'tab "Maito · Kauppa" belongs to claude-code · New conversation; release it there first',
    );
  });

  test("a tab no conversation owns is not this conversation's", () => {
    expect(ask({ owner: null })).toBe("that tab is no conversation's");
  });

  test("the owner refusal names an untitled conversation as the chat does", () => {
    expect(ownerRefusal("Maito · Kauppa", "")).toBe(
      'tab "Maito · Kauppa" belongs to built-in · New conversation; release it there first',
    );
  });
});

// docs/specs/agent-chat-v2.md Behaviour 38: a given tab is reopened in the conversation's own
// container, without its logins, and the transcript says so.
test("a tab given by P says it was reopened signed out", () => {
  expect(givenReopenedNotice("Maito · Kauppa")).toBe(
    'you gave tab "Maito · Kauppa" (reopened signed out)',
  );
});
