/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Edges of the agent's questions and notices that the feature tests leave open: a plan's notice
// with a timed or capped grant, a plan or start question's empty names, a key named only on a
// press, and a recorded proposal's searches in the mode start. Every value is built inside its
// test, so that a mutation run counts the test as reaching the code.
import { describe, expect, test } from "vitest";
import { PLAN_TOOL } from "../src/agent/agent-plan.ts";
import {
  grantNotice,
  planNotice,
  questionLine,
  quietInMode,
  startNote,
} from "../src/agent/agent-prompt.ts";
import type { Part } from "../src/agent/agent-prompt.ts";

const label = { client: "claude-code" };
const END = "ctrl+b shift+a";
const STILL_ASKS = "sending text or personal details still asks, and an agent never pays";
const text = (parts: readonly Part[]) => parts.map((p) => p.text).join("");
const plan = (sites: unknown, extra: Record<string, unknown> = {}) => ({
  tool: PLAN_TOOL,
  label,
  what: { plan: true, task: "milk", sites, ...extra },
});

describe("a plan's notice after a grant (agent-browser-parity P23)", () => {
  test("a timed grant names its minutes, and the cap when it cut them", () => {
    const q = plan(["shop.example"]);
    expect(planNotice(q, { minutes: 15, capped: false }, 0, END)).toBe(
      "claude-code may use the agent workspace for 15 min, with shop.example as its task's " +
        `sites; ${STILL_ASKS} (${END} ends it)`,
    );
    expect(planNotice(q, { minutes: 480, capped: true }, 0, END)).toBe(
      "claude-code may use the agent workspace for 480 min, the most [mcp] grant_max_minutes " +
        `allows, with shop.example as its task's sites; ${STILL_ASKS} (${END} ends it)`,
    );
  });

  test("one waiting call it let run is named in the singular", () => {
    const q = plan(["shop.example"]);
    expect(planNotice(q, { minutes: Infinity, capped: false }, 1, END)).toBe(
      "claude-code may use the agent workspace until it quits, with shop.example as its task's " +
        `sites; ${STILL_ASKS} (${END} ends it) · it also ran 1 waiting call (:mcp log)`,
    );
  });

  test("after the start question, the notice is that question's second line, timed or not", () => {
    const start = { mode: "start" as const, tokens: [] };
    const q = { ...plan(["shop.example"]), start };
    expect(planNotice(q, { minutes: Infinity, capped: false }, 0, END)).toBe(
      "claude-code may use the agent workspace until it quits, with shop.example as its task's " +
        `sites (${END} ends it). ${startNote(start, 0)}`,
    );
    expect(planNotice(q, { minutes: 30, capped: false }, 0, END)).toBe(
      "claude-code may use the agent workspace for 30 min, with shop.example as its task's " +
        `sites (${END} ends it). ${startNote(start, 30)}`,
    );
    expect(startNote(start, 30)).not.toBe(startNote(start, 0));
  });

  test("a site that cleans to nothing, or sites that are not a list, name no site", () => {
    expect(planNotice(plan(["", "shop.example", "\u202e"]), null, 0, END)).toBe(
      `◇ claude-code: shop.example are this task's sites until it quits; ${STILL_ASKS}`,
    );
    expect(planNotice(plan("shop.example"), null, 0, END)).toMatch(
      /^◇ claude-code: +are this task's sites until it quits;/,
    );
  });
});

describe("a plan's question, part by part", () => {
  test("each site is bold and isolated, with a comma only between sites", () => {
    const parts = questionLine(plan(["shop.example", "pay.example"]), { grantMinutes: 0 }).parts;
    const site = { text: "shop.example", strong: true, isolate: "ltr" };
    const at = parts.findIndex((p) => p.text === " wants ");
    expect(parts.slice(at, at + 4)).toEqual([
      { text: " wants " },
      site,
      { text: ", " },
      { ...site, text: "pay.example" },
    ]);
    // The agent's task is quoted: the closing quote is Vimma's.
    const task = parts.findIndex((p) => p.text === "milk");
    expect(parts[task + 1]).toEqual({ text: '"' });
  });

  test("a straight quote in the task becomes a curly one, so it cannot close Vimma's quotes", () => {
    const q = plan(["shop.example"], { task: 'buy "milk" now' });
    const parts = questionLine(q, { grantMinutes: 0 }).parts;
    expect(parts).toContainEqual({ text: "buy ”milk” now", isolate: "auto" });
  });
});

describe("the start question's second line (agent-one-question behaviour 1)", () => {
  test("a token or write service name that cleans to nothing is left out", () => {
    const note = startNote(
      { mode: "start", tokens: ["", "github"], writes: ["\u202e", "shop"] },
      0,
    );
    expect(note).toMatch(/ It may read with your tokens: github, and change things through shop$/);
  });

  test("after a on the start question, a grant with a token names it, timed or not", () => {
    const start = { mode: "start" as const, tokens: ["github"] };
    const q = {
      tool: "vimma_api_call",
      label,
      what: { service: "github", token: true },
      start,
    };
    expect(grantNotice(q, { minutes: Infinity, capped: false }, 0, END)).toBe(
      "claude-code may use the agent workspace until it quits and read github with your token " +
        `(${END} ends it). ${startNote(start, 0)}`,
    );
    expect(grantNotice(q, { minutes: 20, capped: false }, 0, END)).toBe(
      "claude-code may use the agent workspace for 20 min and read github with your token " +
        `(${END} ends it). ${startNote(start, 20)}`,
    );
  });
});

describe("which notices the mode start leaves out (agent-one-question decision 20)", () => {
  test("only a notice is routine: another event marked routine still shows", () => {
    expect(quietInMode({ kind: "notice", routine: true }, "start")).toBe(true);
    expect(quietInMode({ kind: "question", routine: true }, "start")).toBe(false);
    expect(quietInMode({ kind: "end", routine: true }, "start")).toBe(false);
  });
});

describe("a key is named only on a press (agent-browser-parity P16)", () => {
  const press = () => ({
    tool: "vimma_press",
    label,
    what: { tab: "7", index: 2, title: "Shop", label: "sd", kind: "field", key: "ArrowDown" },
  });

  test("the key is bold, and nothing follows it", () => {
    const parts = questionLine(press(), { grantMinutes: 0 }).parts;
    const at = parts.findIndex((p) => p.text === "ArrowDown");
    expect(parts[at]).toEqual({ text: "ArrowDown", strong: true });
    expect(parts[at - 1]).toEqual({ text: "  key " });
    expect(parts.every((p) => typeof p === "object" && typeof p.text === "string")).toBe(true);
  });

  test("a press asked with no details shows no key, and does not throw", () => {
    // questionLine reads a question's details as `q.what ?? {}`, so a question without them is
    // drawn rather than thrown on; the key's lookup keeps to that.
    const bare = { tool: "vimma_press", label } as unknown as Parameters<typeof questionLine>[0];
    const parts = questionLine(bare, { grantMinutes: 0 }).parts;
    expect(text(parts)).not.toContain("key ");
  });

  test("another tool's form submission names no key, even with one in its details", () => {
    const what = {
      tab: "7",
      index: 2,
      title: "Shop",
      key: "Enter",
      submit: { method: "get", action: "https://shop.example/s", host: "shop.example", fields: 1 },
    };
    const pressed = questionLine({ tool: "vimma_press", label, what }, { grantMinutes: 0 });
    expect(text(pressed.parts)).toContain("key Enter");
    const clicked = questionLine({ tool: "vimma_activate", label, what }, { grantMinutes: 0 });
    expect(text(clicked.parts)).toMatch(/^▲ claude-code wants to send a form: 2 "Shop" → GET /);
  });
});

describe("a recorded proposal's searches sent by POST (recorded-apis behaviour 68)", () => {
  const proposal = (over: Record<string, unknown>) => ({
    tool: "vimma_api_propose",
    label: { client: "c" },
    what: {
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      purpose: "p",
      reads: ["r1"],
      writes: ["w1", "w2"],
      total: 3,
      only: ["r1", "w1", "w2"],
      routes: [
        ["r1", "GET", "/a", ""],
        ["w1", "POST", "/b", ""],
        ["w2", "POST", "/c", ""],
      ],
      ...over,
    },
  });

  test("in the mode start, two searches are named in the plural with that mode's words", () => {
    const q = proposal({
      mode: "start",
      searches: [
        ["w1", "POST", "/b"],
        ["w2", "POST", "/c"],
      ],
    });
    expect(text(questionLine(q, { grantMinutes: 0 }).parts)).toContain(
      "2 searches sent by POST, asked only if they delete, send or the like",
    );
  });
});
