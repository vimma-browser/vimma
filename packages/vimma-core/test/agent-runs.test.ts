// docs/specs/m1-hints.md, "Follow-up: parts of a listening container" (#2681): an agent's list
// describes a nameless element by its name, its place in its run of alike nameless elements and
// its size; a run is listed up to NAMELESS_RUN_MAX, and the list says how many it left out and
// how to reach one. The count comes from content processes, so the hint reply, the control
// protocol and the renderer each check it.
import { describe, expect, test } from "vitest";
import { NAMELESS_RUN_MAX, namelessCaption, placeInRuns } from "../src/agent/agent-runs.ts";
import { toolResult } from "../src/agent/agent-results.ts";
import { wrapUntrusted } from "../src/agent/agent.ts";
import { validateMessage } from "../src/control/control.ts";
import { HINT_REPLY_MAX_TARGETS, parseHintReply } from "../src/page/hints.ts";

const at = (x: number, y: number, width = 10, height = 10) => ({ x, y, width, height });

describe("placeInRuns", () => {
  test("each run is numbered in reading order, apart from the others", () => {
    const places = placeInRuns([
      { key: "rect", rect: at(80, 20) },
      null,
      { key: "rect", rect: at(20, 80) },
      { key: "div", rect: at(0, 0) },
      { key: "rect", rect: at(20, 20) },
      { key: "div", rect: at(50, 0) },
    ]);
    expect(places).toEqual([
      { n: 2, of: 3 },
      null,
      { n: 3, of: 3 },
      { n: 1, of: 2 },
      { n: 1, of: 3 },
      { n: 2, of: 2 },
    ]);
  });

  test("a row holds what starts above the middle of its first element", () => {
    const places = placeInRuns([
      { key: "k", rect: at(100, 4, 10, 20) },
      { key: "k", rect: at(0, 0, 10, 20) },
      { key: "k", rect: at(0, 30, 10, 20) },
    ]);
    expect(places.map((p) => p?.n)).toEqual([2, 1, 3]);
  });

  test("the cap holds a keyboard's keys", () => {
    expect(NAMELESS_RUN_MAX).toBe(120);
  });
});

describe("namelessCaption", () => {
  test("its name, its place when it has company, and its size in whole pixels", () => {
    expect(namelessCaption("rect", { n: 3, of: 68 }, { width: 54.4, height: 53.6 })).toBe(
      "rect 3 of 68, 54×54 px",
    );
    expect(namelessCaption("div", { n: 1, of: 1 }, { width: 30, height: 30 })).toBe(
      "div, 30×30 px",
    );
    expect(namelessCaption("button", null, { width: 0.4, height: 12 })).toBe("button, 0×12 px");
  });
});

const page = { url: "https://shop.example/", title: "Shop" };
const texts = (r: any) => r.content.map((c: any) => c.text);
const list = wrapUntrusted('{"label":"a","kind":"click","text":"","caption":"div 1 of 300"}');

describe("the note of a list that cut a run", () => {
  const result = (alike: unknown, extra: Record<string, unknown> = {}) =>
    toolResult(
      "vimma_elements",
      { tab: "9" },
      { ...page, elements: list, dropped: 0, alike, ...extra },
    );

  test("how many, and how to list one past the cap", () => {
    expect(texts(result(180)).at(-1)).toBe(
      "(180 more nameless elements were not listed: a run of alike ones is listed up to its " +
        'first 120, each with its place in its caption, such as "div 3 of 300"; to list one ' +
        'past them, ask with a query of its name and place, such as "div 121 of 300")',
    );
    expect(texts(result(1)).at(-1)).toMatch(/^\(1 more nameless element was not listed: /);
  });

  test("before the off-screen count", () => {
    const r = texts(result(2, { offscreen: { above: 0, below: 4 } }));
    expect(r.at(-2)).toMatch(/^\(2 more nameless elements/);
    expect(r.at(-1)).toMatch(/^\(4 more elements below the screen/);
  });

  test("a count that is not one is a protocol failure", () => {
    for (const alike of [0, -1, 1.5, "3", null, true]) {
      const r = result(alike);
      expect(r.isError, JSON.stringify(alike)).toBe(true);
      expect(texts(r).join("\n")).not.toContain("nameless");
    }
  });
});

describe("the control protocol's alike count", () => {
  const ok = (result: unknown) => ({ type: "response", id: 1, ok: true, result });
  const errorsOf = (result: unknown, command: string) =>
    validateMessage(ok(result), { command }).errors;
  const after = { url: "https://a/", title: "A", loading: false, navigated: true };
  const lists: [string, Record<string, unknown>][] = [
    ["agent-elements", { url: "https://a/", title: "A" }],
    ["agent-activate", after],
    ["agent-fill", { ...after, filled: 1 }],
    ["agent-open", { tab: "13", url: "https://a/", title: "A" }],
  ];

  test("a whole count above zero, only with a list", () => {
    for (const [command, base] of lists) {
      const r = { ...base, elements: list, dropped: 0 };
      expect(errorsOf({ ...r, alike: 180 }, command), command).toEqual([]);
      for (const alike of [0, -2, 1.5, "4", null]) {
        expect(errorsOf({ ...r, alike }, command), JSON.stringify(alike)).toEqual([
          "result.alike must be a whole count above zero",
        ]);
      }
      if (command !== "agent-elements") {
        expect(errorsOf({ ...base, unlisted: "loading", alike: 3 }, command)).toEqual([
          "result.alike comes only with result.elements",
        ]);
      }
    }
  });
});

describe("parseHintReply: the alike count of an agent's element collection", () => {
  const base = { targets: [], frames: [], ms: 0, forms: [] };

  test("kept within the reply's cap", () => {
    expect(parseHintReply({ ...base, alike: 180 }, { elements: true })?.alike).toBe(180);
    expect(parseHintReply(base, { elements: true })?.alike).toBeUndefined();
  });

  test("a count past the cap, of the wrong type, or outside an element collection drops the reply", () => {
    for (const alike of [0, -1, 1.5, "3", null, HINT_REPLY_MAX_TARGETS + 1]) {
      expect(parseHintReply({ ...base, alike }, { elements: true }), String(alike)).toBeNull();
    }
    expect(parseHintReply({ targets: [], frames: [], ms: 0, alike: 3 })).toBeNull();
  });
});
