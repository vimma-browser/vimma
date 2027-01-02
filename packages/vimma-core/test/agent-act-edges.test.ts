// Edges of the agent's acting tools that the weekly mutation run (#1693) found unpinned: the key
// order of a select's line, words a list's query or a match must not find, a fill's and a key's
// checks of a child's reply, a select's options in a refusal, the labels inside a container and
// an image of an empty box, a console read's message cut, its request logs, the entries the
// parent checks and counts, and what a read's pattern looks in. docs/specs/mcp-forms.md,
// docs/specs/agent-browser-parity.md and agent-browser-parity-2.md, docs/specs/agent-act-by-match.md;
// the main suite is agent-act.test.ts.
import { describe, expect, test } from "vitest";
import {
  agentElementList,
  agentElementMatches,
  agentMatchNone,
  consoleArgsText,
  consoleLists,
  fillRefusal,
  fillSecret,
  labelAgentElements,
  logRequestStop,
  newRequestLog,
  newRequestLogs,
  newestConsoleEntries,
  parseFillTarget,
  parsePressTarget,
  pressRefusal,
  screenshotCrop,
  screenshotLabelsIn,
  succeededStatus,
  tabRequests,
} from "../src/agent/agent-act.ts";
import { labelAgentLinks } from "../src/agent/agent-keys.ts";
import type {
  AgentElementTarget,
  ConsoleEntry,
  PressTarget,
  RequestEntry,
} from "../src/agent/agent-act.ts";

const rect = { x: 0, y: 0, width: 10, height: 10 };

describe("the element list", () => {
  test("a select's chosen value is written after its options, as its line's last state", () => {
    const target: AgentElementTarget = {
      rect,
      info: {
        kind: "select",
        text: "Size",
        value: "m",
        options: [{ value: "m", text: "Medium" }],
        selected: "m",
      },
    };
    const { text } = agentElementList([{ label: "a", target }], 10_000);
    expect(text).toBe(
      '{"label":"a","kind":"select","text":"Size","value":"m",' +
        '"options":[{"value":"m","text":"Medium"}],"selected":"m"}',
    );
  });

  test("a query finds no word the element does not show, with or without a label", () => {
    const info = { kind: "button", text: "Send" };
    for (const query of ["stryker", "here!", "send stryker"]) {
      expect(agentElementMatches(info, { query })).toBe(false);
    }
    expect(agentElementMatches(info, { query: "send" })).toBe(true);
  });

  test("a match that nothing fits names the tab when the page has no host", () => {
    expect(agentMatchNone({ query: "Buy", kind: "button" }, "")).toBe(
      'no button matches "Buy" on the page at this tab: call vimma_wait with query if the page ' +
        "is still drawing, or vimma_elements to see what is there",
    );
  });
});

describe("a fill's account of a field", () => {
  const field = { alive: true, kind: "select", field: "select" };

  test("an option that is no object is a malformed reply, a function with its words too", () => {
    const fn = Object.assign(() => undefined, { value: "a", text: "A" });
    expect(parseFillTarget({ ...field, options: [fn] })).toBeNull();
    expect(parseFillTarget({ ...field, options: ["a"] })).toBeNull();
    expect(parseFillTarget({ ...field, options: [null] })).toBeNull();
    expect(parseFillTarget({ ...field, options: [{ value: "a", text: "A" }] })).toEqual({
      ...field,
      options: [{ value: "a", text: "A" }],
    });
  });

  test("none more is a count like any other", () => {
    expect(parseFillTarget({ ...field, more: 0 })).toEqual({ ...field, more: 0 });
    expect(parseFillTarget({ ...field, more: -1 })).toBeNull();
  });

  test("a caption names a secret only for a rich text editor", () => {
    const text = { alive: true, kind: "field", field: "text", caption: "Password" };
    expect(fillSecret(text)).toBeUndefined();
    expect(fillRefusal("a", text, "hunter2")).toBeNull();
    expect(fillSecret({ ...text, field: "editable" })).toBe("password");
  });

  test("a select's options are each shown on one line, without their outer white space", () => {
    const refusal = fillRefusal(
      "s",
      {
        alive: true,
        kind: "select",
        field: "select",
        accepts: false,
        options: [{ value: "  x \n\t y  ", text: " Extra   large " }],
      },
      "xl",
    );
    expect(refusal).toContain('"x y" (Extra large)');
  });
});

describe("a key's account of an element", () => {
  const button = { alive: true, kind: "button", text: "Go" };

  test("a secret that is no string is a malformed reply, whatever its text", () => {
    expect(parsePressTarget({ ...button, secret: ["password"] })).toBeNull();
    expect(parsePressTarget({ ...button, secret: { toString: () => "card" } })).toBeNull();
    expect(parsePressTarget({ ...button, secret: "password" })).toEqual({
      ...button,
      secret: "password",
    });
  });

  test("a secret of no known word is refused as a sensitive field", () => {
    const t = { ...button, secret: "token" as PressTarget["secret"] };
    expect(pressRefusal("a", t, "Enter")).toBe(
      'field "a" is a sensitive field; Vimma never sends it keys: ask the user to type it',
    );
  });
});

describe("images of one element", () => {
  const container = { label: "c", rect: { x: 100, y: 100, width: 100, height: 100 } };
  const area = { x: 0, y: 0 };
  const size = { width: 1000, height: 1000 };
  const labels = (...rects: [string, { x: number; y: number; width: number; height: number }][]) =>
    new Map(rects.map(([label, r]) => [label, { rect: r }]));
  const inside = (r: { x: number; y: number; width: number; height: number }) =>
    screenshotLabelsIn(labels(["e", r]), container, area, 1, size).map((l) => l.label);

  test("an element is inside when its centre is, the container's top and left edges included", () => {
    // Centres on each edge of the box.
    expect(inside({ x: 90, y: 140, width: 20, height: 20 })).toEqual(["e"]);
    expect(inside({ x: 140, y: 90, width: 20, height: 20 })).toEqual(["e"]);
    expect(inside({ x: 190, y: 140, width: 20, height: 20 })).toEqual([]);
    expect(inside({ x: 140, y: 190, width: 20, height: 20 })).toEqual([]);
    // Wholly past each side.
    expect(inside({ x: 300, y: 140, width: 20, height: 20 })).toEqual([]);
    expect(inside({ x: 140, y: 20, width: 20, height: 20 })).toEqual([]);
    expect(inside({ x: 140, y: 300, width: 20, height: 20 })).toEqual([]);
    // A tall element whose top is inside and whose centre is below.
    expect(inside({ x: 140, y: 150, width: 20, height: 120 })).toEqual([]);
    expect(inside({ x: 140, y: 150, width: 20, height: 60 })).toEqual(["e"]);
  });

  test("a box of no width or no height has no image, with no margin around it", () => {
    const view = { width: 800, height: 600 };
    expect(screenshotCrop({ x: 50, y: 50, width: 0, height: 20 }, view, 0)).toBeNull();
    expect(screenshotCrop({ x: 50, y: 50, width: 20, height: 0 }, view, 0)).toBeNull();
    expect(screenshotCrop({ x: 50, y: 50, width: 20, height: 20 }, view, 0)).toEqual({
      x: 50,
      y: 50,
      width: 20,
      height: 20,
    });
  });
});

describe("console reads", () => {
  test("a message of short arguments longer than two messages is cut too", () => {
    const text = consoleArgsText(["a".repeat(1500), "b".repeat(1500)]);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text.startsWith(`${"a".repeat(1500)} `)).toBe(true);
  });

  const request = (time: number, extra: Partial<RequestEntry> = {}): RequestEntry => ({
    method: "GET",
    url: `https://a.example/${time}`,
    type: "script",
    time,
    ...extra,
  });

  test("a channel that fails after it stopped well leaves the log of those that did not", () => {
    const logs = newRequestLogs();
    logRequestStop(logs, request(1, { status: 200 }), 7, false);
    logRequestStop(logs, request(2, { error: "NS_ERROR_ABORT" }), 7, true);
    expect(logs.ok.entries).toEqual([]);
    expect(logs.ok.channels.size).toBe(0);
    expect(logs.failed.entries).toHaveLength(1);
  });

  test("a failed stop drops its channel's entry from the other log only where it is listed", () => {
    const kept = request(1, { status: 200 });
    const stale = request(2, { status: 200 });
    const logs = {
      failed: newRequestLog(),
      ok: { entries: [kept], channels: new Map([[7, stale]]) },
    };
    logRequestStop(logs, request(3, { error: "NS_ERROR_ABORT" }), 7, true);
    expect(logs.ok.entries).toEqual([kept]);
    expect(logs.ok.channels.size).toBe(0);
  });

  test("a status of 100 and of 999 is a status", () => {
    expect(succeededStatus(100)).toEqual({ status: 100 });
    expect(succeededStatus(999)).toEqual({ status: 999 });
    expect(succeededStatus(99)).toEqual({});
    expect(succeededStatus(1000)).toEqual({});
  });

  test("with all, the requests of both logs are newest first", () => {
    const logs = newRequestLogs();
    logRequestStop(logs, request(1, { status: 200 }), 1, false);
    logRequestStop(logs, request(2, { status: 404 }), 2, true);
    logRequestStop(logs, request(3, { status: 200 }), 3, false);
    logRequestStop(logs, request(4, { status: 500 }), 4, true);
    expect(tabRequests(logs, true).map((r) => r.time)).toEqual([4, 3, 2, 1]);
  });

  const raw = (time: number, extra: Record<string, unknown> = {}) => ({
    level: "error",
    source: "console",
    message: `m${time}`,
    file: "https://a.example/app.js",
    line: 1,
    column: 1,
    time,
    ...extra,
  });

  test("entries past the checked ones count as left out, valid or not", () => {
    const bad = raw(1, { source: "bogus" });
    const { entries, left } = newestConsoleEntries([raw(3), raw(2), bad], 0, 1);
    expect(entries.map((e) => e.time)).toEqual([3]);
    expect(left).toBe(2);
  });

  test("a value that is no object is neither listed nor counted", () => {
    const fn = Object.assign(() => undefined, { time: 1, level: "error" });
    expect(newestConsoleEntries([raw(3), raw(2), fn], 0, 1).left).toBe(1);
  });

  test("a checked entry that is malformed is not listed", () => {
    expect(newestConsoleEntries([raw(1, { source: "bogus" })], 0, 10)).toEqual({
      entries: [],
      left: 0,
    });
  });

  test("the parent's own entry that is not listed is not counted, a frame's is", () => {
    // The frame's entry is newer and listed; the parent's is left out uncounted.
    expect(newestConsoleEntries([raw(2)], 0, 1, undefined, [raw(1)]).left).toBe(0);
    // The parent's entry is newer and listed; the frame's is left out and counted.
    expect(newestConsoleEntries([raw(1)], 0, 1, undefined, [raw(2)]).left).toBe(1);
  });

  test("a pattern looks in what a line shows, never its time, a missing field or across fields", () => {
    const error: ConsoleEntry = {
      level: "error",
      source: "script",
      message: "boom",
      file: "",
      line: 1,
      column: 1,
      time: 1234567,
    };
    const req = request(7654321, { url: "https://a.example/app.js" });
    const lists = (pattern: string) => consoleLists([error], [req], 0, 100_000, { pattern });
    for (const pattern of ["1234567", "7654321", "undefined", "errorscript", "getHTTPS"]) {
      expect(lists(pattern)).toEqual({ errors: "", requests: "", dropped: 0 });
    }
    expect(lists("error script").errors).not.toBe("");
    expect(lists("get").requests).not.toBe("");
  });
});

test("a list with nothing off screen is labelled, ordered and cut exactly as f's links", () => {
  const box = (y: number, x: number) => ({ x, y, width: 10, height: 10 });
  for (const count of [0, 1, 3, 199, 200, 201, 260]) {
    const targets = Array.from({ length: count }, (_, i) => ({ rect: box((i * 37) % 97, i % 5) }));
    const { links, dropped } = labelAgentLinks(targets);
    expect(labelAgentElements(targets)).toEqual({ elements: links, dropped });
  }
});
