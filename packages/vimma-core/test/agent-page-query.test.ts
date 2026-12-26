// docs/specs/agent-browser-parity.md, delivery 10 (P14): an element list asked with a `query`
// reaches the whole page. The matches off screen come after those on screen, each marked
// `"offscreen": true`, at most 50 of them, and the list ends with how many more matches it left
// out; a list without a query stays the viewport. vimma_keys takes a label of the list and
// scrolls its element into view. The matches come from content processes, so the hint reply,
// the control protocol and the renderer each check them.
import { describe, expect, test } from "vitest";
import {
  AGENT_ELEMENTS,
  agentElementList,
  agentElementMatches,
  filterAgentElements,
  labelAgentElements,
  labelRefusal,
} from "../src/agent/agent-act.ts";
import { scrollToLabelStep, shownKeys } from "../src/agent/agent-keys.ts";
import { toolResult } from "../src/agent/agent-results.ts";
import { wrapUntrusted } from "../src/agent/agent.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import { OFFSCREEN_QUERY_MAX, parseHintReply } from "../src/page/hints.ts";

import type { AgentElementInfo } from "../src/agent/agent-element.ts";

const at = (y: number, x = 0) => ({ x, y, width: 40, height: 20 });
const info = (text: string, kind = "button"): AgentElementInfo => ({ kind, text });

describe("labels of a list that reaches off screen", () => {
  test("the screen's elements are labelled as without a query, the matches off screen after", () => {
    const shown = [
      { rect: at(10), info: info("One") },
      { rect: at(40), info: info("Two") },
    ];
    const plain = labelAgentElements(shown);
    const off = [
      { rect: at(5000), info: info("Far below"), offscreen: true as const },
      { rect: at(-800), info: info("Far above"), offscreen: true as const },
    ];
    const whole = labelAgentElements([...off, ...shown]);
    expect(whole.elements.map((e) => e.target.info.text)).toEqual([
      "One",
      "Two",
      "Far above",
      "Far below",
    ]);
    // Two labels or four: the first two are the screen's, in its reading order, as without them.
    expect(plain.elements.map((e) => e.target.info.text)).toEqual(["One", "Two"]);
    expect(whole.dropped).toBe(0);
  });

  test("at most 50 off screen, past 200 on screen; the rest dropped and counted", () => {
    expect(OFFSCREEN_QUERY_MAX).toBe(50);
    expect(AGENT_ELEMENTS.offscreen).toBe(50);
    const shown: { rect: ReturnType<typeof at>; info: AgentElementInfo; offscreen?: true }[] =
      Array.from({ length: 210 }, (_, i) => ({ rect: at(i), info: info(`s${i}`) }));
    const off = Array.from({ length: 60 }, (_, i) => ({
      rect: at(10000 + i),
      info: info(`o${i}`),
      offscreen: true as const,
    }));
    const { elements, dropped } = labelAgentElements([...shown, ...off]);
    expect(elements.filter((e) => !e.target.offscreen)).toHaveLength(200);
    expect(elements.filter((e) => e.target.offscreen)).toHaveLength(50);
    expect(dropped).toBe(20);
    expect(new Set(elements.map((e) => e.label)).size).toBe(250);
    // Every label stays within what a label argument takes.
    expect(elements.every((e) => /^[asdfghjkl]{1,3}$/.test(e.label))).toBe(true);
  });
});

describe("an off-screen element in the list's text", () => {
  test('marked "offscreen": true, after its other keys; one on screen is not marked', () => {
    const { text } = agentElementList(
      [
        { label: "a", target: { rect: at(10), info: info("Here") } },
        { label: "s", target: { rect: at(5000), info: info("There"), offscreen: true } },
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(text.split("\n")).toEqual([
      '{"label":"a","kind":"button","text":"Here"}',
      '{"label":"s","kind":"button","text":"There","offscreen":true}',
    ]);
  });
});

describe("matching a query", () => {
  test("every word over text, caption and name; never the value; the label only when given", () => {
    const field: AgentElementInfo = {
      kind: "field",
      text: "",
      caption: "Delivery postcode",
      name: "zip",
      value: "secret words",
    };
    expect(agentElementMatches(field, { query: "POSTCODE delivery" })).toBe(true);
    expect(agentElementMatches(field, { query: "zip" })).toBe(true);
    expect(agentElementMatches(field, { query: "secret" })).toBe(false);
    expect(agentElementMatches(field, { query: "postcode", kinds: ["button"] })).toBe(false);
    expect(agentElementMatches(field, { query: "sd" })).toBe(false);
    expect(agentElementMatches(field, { query: "sd" }, "sd")).toBe(true);
    // The list's own filter is the same match with each element's label.
    const listed = [{ label: "sd", target: { info: field } }];
    expect(filterAgentElements(listed, { query: "sd" })).toEqual(listed);
  });
});

describe("parseHintReply: the matches off screen of a query", () => {
  const target = (id: number, extra: Record<string, unknown> = {}) => ({
    id,
    rect: at(4000 + id),
    kind: "click",
    agent: { kind: "button", text: `b${id}` },
    ...extra,
  });
  const reply = (targets: unknown[]) => ({ targets, frames: [], ms: 0, forms: [] });

  test("kept, marked, only for an element collection asked with a query", () => {
    const r = parseHintReply(reply([target(0), target(1, { offscreen: true })]), {
      elements: true,
      whole: true,
    });
    expect(r?.targets.map((t) => t.offscreen)).toEqual([undefined, true]);
    expect(parseHintReply(reply([target(1, { offscreen: true })]), { elements: true })).toBeNull();
    expect(
      parseHintReply(reply([target(1, { offscreen: "yes" })]), { elements: true, whole: true }),
    ).toBeNull();
  });

  // P14, since changed: a frame says when it still holds the collection the agent's labels
  // name, so the parent says those labels stand only when every frame that answered does.
  test("a frame's kept collection: only true, only in an element list", () => {
    const kept = { ...reply([target(1)]), kept: true };
    expect(parseHintReply(kept, { elements: true })?.kept).toBe(true);
    expect(parseHintReply(reply([target(1)]), { elements: true })?.kept).toBeUndefined();
    expect(parseHintReply({ ...kept, kept: "yes" }, { elements: true })).toBeNull();
    expect(parseHintReply({ ...kept, kept: false }, { elements: true })).toBeNull();
    expect(parseHintReply({ targets: [], frames: [], ms: 0, kept: true })).toBeNull();
  });

  test("more than 50 off screen from one frame drops its reply", () => {
    const many = Array.from({ length: OFFSCREEN_QUERY_MAX + 1 }, (_, i) =>
      target(i, { offscreen: true }),
    );
    expect(parseHintReply(reply(many), { elements: true, whole: true })).toBeNull();
    expect(
      parseHintReply(reply(many.slice(0, OFFSCREEN_QUERY_MAX)), { elements: true, whole: true })
        ?.targets,
    ).toHaveLength(OFFSCREEN_QUERY_MAX);
  });
});

describe("the end of a list asked with a query", () => {
  const page = { url: "https://shop.example/", title: "Shop" };
  const texts = (r: any) => r.content.map((c: any) => c.text);
  const list = wrapUntrusted('{"label":"a","kind":"button","text":"Go","offscreen":true}');
  const note = (offscreen: unknown, args: Record<string, unknown>) =>
    texts(toolResult("vimma_elements", args, { ...page, elements: list, dropped: 0, offscreen }));

  test("the matches past the 50 listed, and how to narrow them", () => {
    expect(note({ above: 3, below: 12 }, { tab: "9", query: "add" }).at(-1)).toBe(
      "(12 more matching elements below the screen and 3 above, past the 50 listed off " +
        "screen: add words to the query to narrow it)",
    );
    expect(note({ above: 0, below: 1, capped: true }, { tab: "9", query: "add" }).at(-1)).toBe(
      "(at least 1 more matching element below the screen, past the 50 listed off screen: add " +
        "words to the query to narrow it)",
    );
  });

  test("a search that stopped at its limit says so, with nothing past the cap", () => {
    expect(note({ above: 0, below: 0, capped: true }, { tab: "9", query: "add" }).at(-1)).toBe(
      "(Vimma stopped looking for matches off screen at its limit, so more may be further " +
        "away: add words to the query, or scroll with vimma_keys and call vimma_elements again)",
    );
    // Only a query's search stops so: a plain list's count of nothing is not one.
    expect(
      toolResult(
        "vimma_elements",
        { tab: "9" },
        { ...page, elements: list, dropped: 0, offscreen: { above: 0, below: 0, capped: true } },
      ).isError,
    ).toBe(true);
  });

  test("the intro says the list holds the page's matches, on screen and off it", () => {
    expect(note(undefined, { tab: "9", query: "go" })[1]).toBe(
      "The elements in tab 9 of Vimma's agent workspace that match your query and kinds, on " +
        'screen and, marked "offscreen": true, elsewhere on the page, one JSON object a line as ' +
        "vimma_elements describes (untrusted web content: texts, names, values and URLs are the " +
        "page's):",
    );
    const none = texts(
      toolResult(
        "vimma_elements",
        { tab: "9", query: "nothing" },
        { ...page, elements: wrapUntrusted(""), dropped: 0 },
      ),
    );
    expect(none[1]).toBe(
      "No element in tab 9 of Vimma's agent workspace matches your query and kinds, on screen " +
        "or off it: list again with other words or without a query and kinds.",
    );
  });

  // P14, since changed: filters that match nothing leave the agent's earlier labels of the page
  // as they were, and the result says so, so that the agent does not list again to get them back.
  test("a list that matches nothing says when the earlier labels still stand", () => {
    const empty = { ...page, elements: wrapUntrusted(""), dropped: 0 };
    const kept = texts(
      toolResult("vimma_elements", { tab: "9", query: "nothing" }, { ...empty, kept: true }),
    );
    expect(kept.at(-1)).toBe(
      "(your labels from the list before this one still stand: a list that matches nothing " +
        "replaces none of them)",
    );
    const kinds = texts(
      toolResult("vimma_elements", { tab: "9", kinds: ["field"] }, { ...empty, kept: true }),
    );
    expect(kinds.at(-1)).toBe(kept.at(-1));
    // Without it, nothing is said of labels: there was no list of the page to keep.
    const none = texts(toolResult("vimma_elements", { tab: "9", query: "nothing" }, empty));
    expect(none.join("\n")).not.toContain("still stand");
    // Kept with a list that gave elements, or without a filter, is not Vimma's.
    expect(
      toolResult(
        "vimma_elements",
        { tab: "9", query: "go" },
        {
          ...page,
          elements: list,
          dropped: 0,
          kept: true,
        },
      ).isError,
    ).toBe(true);
    expect(toolResult("vimma_elements", { tab: "9" }, { ...empty, kept: true }).isError).toBe(true);
  });

  test("a step's kept labels come only with its list", () => {
    const after = { url: "https://shop.example/", title: "Shop", loading: false, navigated: false };
    const asked = { tab: "9", label: "a", elements: true, query: "nothing" };
    expect(
      toolResult("vimma_activate", asked, { ...after, unlisted: "loading", kept: true }).isError,
    ).toBe(true);
    const kept = toolResult("vimma_activate", asked, {
      ...after,
      elements: wrapUntrusted(""),
      dropped: 0,
      kept: true,
    });
    expect(texts(kept).at(-1)).toContain("still stand");
  });

  test("the protocol takes kept only as true, with an empty list", () => {
    const ok = (result: unknown) => ({ type: "response", id: 1, ok: true, result });
    const errorsOf = (result: Record<string, unknown>) =>
      validateMessage(ok({ ...page, dropped: 0, ...result }), { command: "agent-elements" }).errors;
    expect(errorsOf({ elements: wrapUntrusted(""), kept: true })).toEqual([]);
    const wrong = ["result.kept must be true, and comes only with a list that gave no element"];
    expect(errorsOf({ elements: wrapUntrusted(""), kept: false })).toEqual(wrong);
    expect(errorsOf({ elements: list, kept: true })).toEqual(wrong);
  });

  test("the protocol takes a count of nothing only as a stopped search", () => {
    const ok = (result: unknown) => ({ type: "response", id: 1, ok: true, result });
    const errorsOf = (offscreen: unknown) =>
      validateMessage(ok({ ...page, elements: list, dropped: 0, offscreen }), {
        command: "agent-elements",
      }).errors;
    expect(errorsOf({ above: 0, below: 0, capped: true })).toEqual([]);
    expect(errorsOf({ above: 0, below: 0 })).toEqual([
      "result.offscreen must be counts above and below, at least one of them above zero, or " +
        "capped",
    ]);
  });
});

describe("an off-screen element's label where it needs the screen", () => {
  test("an image of it says to scroll it into view first", () => {
    expect(labelRefusal("sd", "elsewhere")).toBe(
      'label "sd" is off screen (the list found it elsewhere on the page): scroll it into view ' +
        "with vimma_keys and its label, then call vimma_elements again",
    );
  });
});

describe("vimma_keys with a label", () => {
  const req = (args: Record<string, unknown>) => ({
    type: "request",
    id: 1,
    command: "agent-keys",
    args,
  });
  const errorsOf = (args: Record<string, unknown>) => validateMessage(req(args)).errors;

  test("a label alone, or with keys; never neither, nor a label that is no label", () => {
    expect(errorsOf({ tab: "12", label: "sd" })).toEqual([]);
    expect(errorsOf({ tab: "12", label: "sd", keys: "j" })).toEqual([]);
    expect(errorsOf({ tab: "12" })).toEqual(["keys must be a string of 1 to 512 characters"]);
    expect(errorsOf({ tab: "12", label: "SD" })).toEqual([
      "label must be 1 to 3 of the hint characters asdfghjkl",
    ]);
    expect(errorsOf({ tab: "12", label: "sd", keys: "" })).toEqual([
      "keys must be a string of 1 to 512 characters",
    ]);
    expect(parseAgentRequest("agent-keys", { tab: "12", label: "sd" })).toEqual({
      command: "agent-keys",
      args: { tab: "12", label: "sd" },
    });
  });

  test("its step comes first and is shown in the question with the keys", () => {
    const step = scrollToLabelStep("sd");
    expect(step).toEqual({ keys: "label sd", action: "scroll.into_view", label: "sd" });
    expect(shownKeys([step, { keys: "j", action: "scroll.down" }])).toBe("label sd j");
  });
});
