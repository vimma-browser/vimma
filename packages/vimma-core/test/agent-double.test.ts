// docs/specs/agent-browser-parity.md P17 (delivery 15): vimma_activate with `count: 2`
// double-clicks. The command takes a count of 1 or 2 and nothing else; the question, the notice
// and the log name a double-click; a link to another page, a form's submit button and a button
// that may pay are refused for one, since the second click would repeat what the first did; and
// the result says when the page let only the first click run (security.md M106).
import { describe, expect, test } from "vitest";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import { actDetail, doubleRefusal } from "../src/agent/agent-act.ts";
import { questionLine, ranNotice, stepText } from "../src/agent/agent-prompt.ts";
import { toolCommand, toolResult } from "../src/agent/agent-results.ts";

const req = (args: Record<string, unknown>) => ({
  type: "request",
  id: 1,
  command: "agent-activate",
  args,
});
const errorsOf = (m: unknown, opts?: { command: string }) => validateMessage(m, opts).errors;
const MIN = 60_000;
type Line = { parts: { text: string }[] };
const text = (line: Line) => line.parts.map((p) => p.text).join("");

describe("agent-activate's count", () => {
  test("is 1 or 2, nothing else", () => {
    expect(errorsOf(req({ tab: "12", label: "sd", count: 2 }))).toEqual([]);
    expect(errorsOf(req({ tab: "12", label: "sd", count: 1 }))).toEqual([]);
    for (const count of [0, 3, -1, 1.5, "2", true, null, [2]]) {
      expect(errorsOf(req({ tab: "12", label: "sd", count })), String(count)).toEqual([
        "count must be 1 or 2: pass 2 for a double-click, or leave it out",
      ]);
    }
  });

  test("is handed on as 2, and left out as 1", () => {
    expect(
      parseAgentRequest("agent-activate", { tab: "1", label: "a", count: 2 })?.args,
    ).toStrictEqual({ tab: "1", label: "a", count: 2 });
    expect(
      parseAgentRequest("agent-activate", { tab: "1", label: "a", count: 1 })?.args,
    ).toStrictEqual({ tab: "1", label: "a" });
  });

  test("the result may say that only the first click ran", () => {
    const cmd = { command: "agent-activate" };
    const ok = (result: Record<string, unknown>) => ({ type: "response", id: 1, ok: true, result });
    const page = { url: "https://a/", title: "A", loading: false, navigated: false };
    expect(errorsOf(ok({ ...page, once: true }), cmd)).toEqual([]);
    for (const once of [false, 1, "yes"]) {
      expect(errorsOf(ok({ ...page, once }), cmd), String(once)).toEqual([
        "result.once must be true when present",
      ]);
    }
  });
});

describe("what a double-click is refused on", () => {
  test("a submission, a payment, a link to another page and a typed send, each with its next step", () => {
    expect(doubleRefusal("sd", { submit: true, pay: false, leaves: false, typed: false })).toBe(
      'label "sd" submits a form, which a double-click would send twice: call vimma_activate without count',
    );
    expect(doubleRefusal("sd", { submit: false, pay: true, leaves: false, typed: false })).toBe(
      'label "sd" may pay, which a double-click would do twice: call vimma_activate without count',
    );
    expect(doubleRefusal("sd", { submit: false, pay: false, leaves: true, typed: false })).toBe(
      'label "sd" is a link to another page, which a double-click would load twice: call vimma_activate without count',
    );
    // A payment is named before a submission: it is what a second click would repeat worst.
    expect(doubleRefusal("sd", { submit: true, pay: true, leaves: false, typed: true })).toMatch(
      /may pay/,
    );
    expect(doubleRefusal("sd", { submit: false, pay: false, leaves: false, typed: true })).toBe(
      'label "sd" may send what was typed into the page, which a double-click would send twice: call vimma_activate without count',
    );
    expect(
      doubleRefusal("sd", { submit: false, pay: false, leaves: false, typed: false }),
    ).toBeNull();
  });
});

describe("a double-click as the user sees it", () => {
  const activate = {
    tool: "vimma_activate",
    label: { client: "claude-code" },
    what: {
      tab: "7",
      index: 2,
      title: "Sheet",
      url: "https://example.com/sheet",
      label: "sg",
      kind: "button",
      text: "Edit cell",
      count: 2,
    },
  };

  test("the question, the notice and the transcript say double-click", () => {
    expect(text(questionLine(activate, { grantMinutes: 10 }))).toBe(
      '◇ claude-code wants vimma_activate: 2 "Sheet" example.com/sheet  sg button "Edit cell" (double-click)',
    );
    expect(ranNotice(activate, 12 * MIN, 0)).toBe(
      'claude-code double-clicked button "Edit cell" in "Sheet" (grant, 12m left)',
    );
    expect(stepText(activate)).toBe('double-clicked button "Edit cell" in "Sheet"');
    const single = { ...activate, what: { ...activate.what, count: undefined } };
    expect(text(questionLine(single, { grantMinutes: 10 }))).not.toMatch(/double/);
    expect(stepText(single)).toBe('clicked button "Edit cell" in "Sheet"');
  });

  test("a double-click a script may send typed text from says so in its checkpoint", () => {
    const typed = {
      ...activate,
      what: {
        ...activate.what,
        typed: { text: "Save", site: "example.com", fields: [], hidden: 0, more: 0 },
      },
    };
    expect(text(questionLine(typed, { grantMinutes: 0 }))).toBe(
      '▲ claude-code wants to send what it typed: "Save" (double-click) on example.com',
    );
  });

  test("the log's detail ends with double-click", () => {
    const t = { alive: true, kind: "button", text: "Edit cell" } as Parameters<typeof actDetail>[1];
    expect(actDetail("sg", t, 2)).toBe('sg button "Edit cell" · double-click');
    expect(actDetail("sg", t)).toBe('sg button "Edit cell"');
  });
});

describe("the built-in agent's vimma_activate", () => {
  const page = { url: "https://shop.example/", title: "Shop", loading: false, navigated: false };
  const texts = (r: ReturnType<typeof toolResult>) =>
    r.content.map((c) => ("text" in c ? c.text : ""));

  test("passes count on to the command", () => {
    expect(toolCommand("vimma_activate", { tab: "3", label: "sd", count: 2 })).toEqual({
      command: "agent-activate",
      args: { tab: "3", label: "sd", count: 2 },
    });
  });

  test("says it double-clicked, or that only the first click ran", () => {
    expect(texts(toolResult("vimma_activate", { tab: "9", label: "sd", count: 2 }, page))[1]).toBe(
      "Double-clicked sd in tab 9 of Vimma's agent workspace, in the background.\nNo new page loaded.",
    );
    expect(
      texts(
        toolResult("vimma_activate", { tab: "9", label: "sd", count: 2 }, { ...page, once: true }),
      )[1],
    ).toBe(
      "Clicked sd in tab 9 of Vimma's agent workspace once, in the background: the second " +
        "click and the dblclick did not run, because the element or the page changed after the " +
        "first click. Call vimma_elements to see the page now.\nNo new page loaded.",
    );
  });
});
