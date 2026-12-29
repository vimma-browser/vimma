// docs/specs/agent-main-tab.md: each agent session, and each task of Vimma's own agent, has one
// main tab, and a `vimma_open` without `tab` loads into it rather than adding a tab. A second tab
// opens only with `new_tab: true` (or when a page opens one itself).
import { describe, expect, test } from "vitest";
import {
  MAIN_TAB_LOADED,
  MainTabs,
  openPlace,
  sessionTabsKey,
  taskTabsKey,
} from "../src/agent/agent-owners.ts";
import { toolCommand, toolResult } from "../src/agent/agent-results.ts";
import {
  AGENT_CORE_INSTRUCTIONS,
  AGENT_INSTRUCTIONS,
  agentTools,
} from "../src/agent/agent-tools.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";

const req = (args: Record<string, unknown>) =>
  validateMessage({ type: "request", id: 1, command: "agent-open", args }).errors;
const response = (result: unknown) =>
  validateMessage({ type: "response", id: 1, ok: true, result }, { command: "agent-open" });
const texts = (r: { content: { type: string; text?: string }[] }) =>
  r.content.map((c) => c.text ?? "");

describe("where an open loads (behaviours 1 to 3)", () => {
  test("a named tab first, then the main tab, then the idle tab, then a new tab", () => {
    const at = (tab: boolean, newTab: boolean, main: boolean, idle: boolean) =>
      openPlace({ tab, newTab, main, idle });
    expect(at(true, false, true, true)).toBe("tab");
    expect(at(false, false, true, true)).toBe("main");
    expect(at(false, false, true, false)).toBe("main");
    expect(at(false, false, false, true)).toBe("idle");
    expect(at(false, false, false, false)).toBe("new");
  });

  test("new_tab passes the main tab by, but still takes the idle tab, which adds none", () => {
    expect(openPlace({ tab: false, newTab: true, main: true, idle: true })).toBe("idle");
    expect(openPlace({ tab: false, newTab: true, main: true, idle: false })).toBe("new");
  });
});

describe("the main tab of each session and task (behaviours 1 and 4)", () => {
  const a = { name: "a" };
  const b = { name: "b" };

  test("is kept by key, and the first one set stays until replaced", () => {
    const m = new MainTabs<object>();
    const key = sessionTabsKey(7);
    expect(m.get(key)).toBe(null);
    m.set(key, a);
    expect(m.get(key)).toBe(a);
    m.set(key, b);
    expect(m.get(key)).toBe(b);
    expect(m.get(sessionTabsKey(8))).toBe(null);
  });

  test("a session's end forgets its main tab, and every task's of a conversation", () => {
    const m = new MainTabs<object>();
    const conv = "builtin:3";
    m.set(taskTabsKey(conv, 1), a);
    m.set(taskTabsKey(conv, 2), b);
    m.set(sessionTabsKey(9), a);
    m.forget(sessionTabsKey(conv));
    expect(m.get(taskTabsKey(conv, 1))).toBe(null);
    expect(m.get(taskTabsKey(conv, 2))).toBe(null);
    expect(m.get(sessionTabsKey(9))).toBe(a);
  });

  test("clear forgets one key alone", () => {
    const m = new MainTabs<object>();
    m.set("k", a);
    m.set("l", b);
    m.clear("k");
    expect(m.get("k")).toBe(null);
    expect(m.get("l")).toBe(b);
  });
});

describe("agent-open's new_tab and its result (behaviours 2 and 5)", () => {
  test("new_tab is a boolean, and never comes with tab", () => {
    expect(req({ url: "https://a.example/", new_tab: true })).toEqual([]);
    expect(req({ url: "https://a.example/", new_tab: false })).toEqual([]);
    expect(req({ url: "https://a.example/", new_tab: "yes" })).toEqual([
      "new_tab must be a boolean",
    ]);
    expect(req({ url: "https://a.example/", tab: "4", new_tab: true })).toEqual([
      "tab and new_tab do not come together: tab loads into that tab, new_tab opens one",
    ]);
  });

  test("the handler gets new_tab as checked, and only when true", () => {
    expect(parseAgentRequest("agent-open", { url: "https://a.example/", new_tab: true })).toEqual({
      command: "agent-open",
      args: { url: "https://a.example/", new_tab: true },
    });
    expect(parseAgentRequest("agent-open", { url: "https://a.example/", new_tab: false })).toEqual({
      command: "agent-open",
      args: { url: "https://a.example/" },
    });
    expect(
      parseAgentRequest("agent-open", { url: "https://a.example/", tab: "4", new_tab: true }),
    ).toBe(null);
  });

  test("a result says it loaded into the main tab, never with idle or count", () => {
    expect(response({ tab: "13", main: true }).valid).toBe(true);
    expect(response({ tab: "13", main: "yes" }).errors).toEqual(["result.main must be true"]);
    expect(response({ tab: "13", main: true, idle: true }).errors).toEqual([
      "result.main comes with neither result.idle nor result.count",
    ]);
    expect(response({ tab: "13", main: true, count: 2 }).errors).toEqual([
      "result.main comes with neither result.idle nor result.count",
    ]);
  });

  test("the model reads that the open used its main tab", () => {
    expect(MAIN_TAB_LOADED).toBe("loaded into your main tab");
    expect(
      texts(toolResult("vimma_open", { url: "https://a.example/" }, { tab: "9", main: true })),
    ).toEqual([
      "Opened https://a.example/ in tab 9 of Vimma's agent workspace, loaded into your main " +
        "tab. Read it with vimma_read_page.",
    ]);
  });

  test("a model's new_tab goes to the command, and a false one is left out", () => {
    expect(toolCommand("vimma_open", { url: "https://a.example/", new_tab: true })).toEqual({
      command: "agent-open",
      args: { url: "https://a.example/", new_tab: true },
    });
    expect(toolCommand("vimma_open", { url: "https://a.example/", new_tab: false })).toEqual({
      command: "agent-open",
      args: { url: "https://a.example/" },
    });
  });
});

describe("what the model is told (behaviour 6)", () => {
  test("both profiles' vimma_open take new_tab", () => {
    for (const profile of ["full", "core"] as const) {
      const open = agentTools({ vision: false, profile }).find((t) => t.name === "vimma_open");
      expect(Object.keys(open?.inputSchema.properties ?? {}), profile).toContain("new_tab");
      expect(open?.description, profile).toContain("main tab");
    }
  });

  test("the instructions say every open goes to the main tab, and when to pass new_tab", () => {
    expect(AGENT_INSTRUCTIONS).toContain(
      "Work in one tab: each vimma_open without tab loads into your main tab",
    );
    expect(AGENT_INSTRUCTIONS).toContain("Pass new_tab: true only when you need two pages at once");
    expect(AGENT_CORE_INSTRUCTIONS).toContain(
      "Work in one tab: vimma_open without tab loads into your main tab",
    );
  });
});
