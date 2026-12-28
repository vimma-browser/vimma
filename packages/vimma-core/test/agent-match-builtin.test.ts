// docs/specs/agent-act-by-match.md delivery 3: Vimma's own agent may name an element by a match.
// Its results are vimma-ctl's words (behaviours 6 and 9), and its loop stops the rest of a turn's
// actions after a refused match (behaviour 14, decision 10).
import { describe, expect, test } from "vitest";
import { Budget } from "../src/agent/agent-budget.ts";
import { startTask } from "../src/agent/agent-loop.ts";
import { toolResult } from "../src/agent/agent-results.ts";
import type { ToolDef } from "../src/agent/agent-providers.ts";

const WRAPPED =
  '<untrusted-web-content>\n{"label":"sd","kind":"button","text":"Search"}\n</untrusted-web-content>';
const search = { query: "search", kind: "button" };
const texts = (r: { content: { type: string; text?: string }[] }) =>
  r.content.map((c) => c.text ?? "");

describe("a matched step's result (behaviour 9)", () => {
  const page = { url: "https://shop.example/", title: "Shop", loading: false, navigated: false };
  const matched = { labels: ["sd"], elements: WRAPPED };
  const first =
    'Vimma matched the button "search" to one element, sd, on the page before the step (its ' +
    "line, untrusted web content):";

  test("a click, a key and a hover name what they matched, then the step by its label", () => {
    for (const [name, args, result, says] of [
      [
        "vimma_activate",
        { tab: "12", match: search },
        { ...page, matched },
        "Clicked sd in tab 12 of Vimma's agent workspace, in the background.",
      ],
      [
        "vimma_press",
        { tab: "12", match: search, key: "Enter" },
        { ...page, matched },
        "Pressed Enter on sd in tab 12 of Vimma's agent workspace, in the background.",
      ],
      [
        "vimma_hover",
        { tab: "12", match: search },
        { ...page, hovered: true, matched },
        "Hovered sd in tab 12 of Vimma's agent workspace, in the background.",
      ],
    ] as const) {
      const r = toolResult(name, args, result);
      expect(r.isError, name).toBeUndefined();
      const t = texts(r);
      expect(t[0], name).toBe(first);
      expect(t[1], name).toBe(WRAPPED);
      expect(
        t.some((x) => x.includes(says)),
        `${name}: ${t.join("|")}`,
      ).toBe(true);
    }
  });

  test("a fill names each field's match", () => {
    const r = toolResult(
      "vimma_fill",
      {
        tab: "12",
        fields: [
          { match: { query: "search", kind: "field" }, value: "oat" },
          { match: { query: "terms", kind: "checkbox" }, value: true },
        ],
      },
      { ...page, filled: 2, matched: { labels: ["sd", "f"], elements: WRAPPED } },
    );
    expect(r.isError).toBeUndefined();
    expect(texts(r)[0]).toBe(
      'Vimma matched the field "search" to sd and the checkbox "terms" to f, on the page before ' +
        "the step (their lines, untrusted web content):",
    );
  });

  test("a match whose result names no element is a broken protocol", () => {
    const r = toolResult("vimma_activate", { tab: "12", match: search }, page);
    expect(r.isError).toBe(true);
    expect(texts(r)[0]).toContain("does not say what the match acted on");
  });
});

describe("an ambiguous match (behaviours 6 and 7)", () => {
  test("is a refusal with its count, and the candidates when Vimma gave them", () => {
    const r = toolResult(
      "vimma_activate",
      { tab: "12", match: search },
      {
        url: "https://shop.example/",
        title: "Shop",
        ambiguous: { count: 2, elements: WRAPPED },
      },
    );
    expect(r.isError).toBe(true);
    const t = texts(r);
    expect(t[0]).toBe(
      'Vimma could not do it: 2 elements of kind button match "search" on the page in tab 12 ' +
        "of Vimma's agent workspace, and a match acts only when exactly one does, so nothing was " +
        "done: call vimma_activate with the label of the one you mean from the matches below, " +
        "or give match more words.",
    );
    expect(t[1]).toMatch(/^Untrusted web content from https:\/\/shop\.example\//);
    expect(t[2]).toBe(WRAPPED);
    const fill = toolResult(
      "vimma_fill",
      {
        tab: "12",
        fields: [
          { match: { query: "a", kind: "field" }, value: "x" },
          { match: { query: "email", kind: "field" }, value: "y" },
        ],
      },
      { url: "https://a/", title: "A", ambiguous: { count: 3, complete: false, field: 1 } },
    );
    expect(texts(fill)).toEqual([
      'Vimma could not do it: at least 3 elements of kind field match "email" on the page in ' +
        "tab 12 of Vimma's agent workspace (field 2's match), which the search could not cover " +
        "whole, and a match acts only when exactly one does, so nothing was done: list them " +
        "with vimma_elements and query, then call vimma_fill with a label, or give match more " +
        "words.",
    ]);
  });
});

// The loop's stop rule (behaviour 14, decision 10).
const tool = (name: string): ToolDef => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
});
const TOOLS = [
  "vimma_activate",
  "vimma_fill",
  "vimma_press",
  "vimma_hover",
  "vimma_keys",
  "vimma_read_page",
  "vimma_elements",
].map(tool);
const call = (id: string, name: string, args: unknown) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});

function turn(calls: unknown[]) {
  const script: unknown[] = [{ content: "", tool_calls: calls }, { content: "Done." }];
  const bodies: any[] = [];
  const fetch: any = async (_url: string, init: any) => {
    bodies.push(JSON.parse(init.body));
    const message = script.shift();
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
    };
  };
  return { fetch, bodies };
}

const refused = {
  isError: true,
  content: [
    { type: "text" as const, text: 'Vimma could not do it: no button matches "go" on the page.' },
  ],
};
const NOT_RUN = "Not run: an earlier call of this turn was refused.";

async function run(calls: unknown[], refuse: (name: string, args: any) => boolean) {
  const s = turn(calls);
  const ran: string[] = [];
  const res = await startTask({
    provider: { kind: "openai", endpoint: "http://127.0.0.1:11434/v1", model: "m" },
    fetch: s.fetch,
    key: "",
    system: "SYS",
    tools: TOOLS,
    messages: [{ role: "user", text: "Search" }],
    budget: new Budget(),
    runTool: async (name, args) => {
      ran.push(name);
      return refuse(name, args)
        ? refused
        : { content: [{ type: "text" as const, text: `${name} ok` }] };
    },
  }).done;
  const results = res.messages.find((m) => m.role === "tool");
  if (results?.role !== "tool") throw new Error("no results");
  return { ran, results: results.results, outcome: res.outcome };
}

describe("the loop's stop rule (behaviour 14)", () => {
  test("a refused match stops the turn's later actions and not its reads", async () => {
    const r = await run(
      [
        call("a", "vimma_fill", { tab: "1", fields: [{ match: search, value: "oat" }] }),
        call("b", "vimma_activate", { tab: "1", match: search }),
        call("c", "vimma_read_page", { tab: "1" }),
        call("d", "vimma_press", { tab: "1", label: "sd", key: "Enter" }),
        call("e", "vimma_hover", { tab: "1", label: "sd" }),
        call("f", "vimma_keys", { tab: "1", keys: "j" }),
        call("g", "vimma_elements", { tab: "1" }),
      ],
      (name) => name === "vimma_fill",
    );
    expect(r.ran).toEqual(["vimma_fill", "vimma_read_page", "vimma_elements"]);
    expect(r.results.map((x) => x.content[0])).toEqual([
      refused.content[0],
      { type: "text", text: NOT_RUN },
      { type: "text", text: "vimma_read_page ok" },
      { type: "text", text: NOT_RUN },
      { type: "text", text: NOT_RUN },
      { type: "text", text: NOT_RUN },
      { type: "text", text: "vimma_elements ok" },
    ]);
    expect(r.results[1]!.isError).toBe(true);
    expect(r.outcome).toBe("done");
  });

  test("a refused call named by a label stops nothing", async () => {
    const r = await run(
      [
        call("a", "vimma_activate", { tab: "1", label: "sd" }),
        call("b", "vimma_activate", { tab: "1", label: "sf" }),
      ],
      (_name, args) => args.label === "sd",
    );
    expect(r.ran).toEqual(["vimma_activate", "vimma_activate"]);
  });

  test("a match that succeeds stops nothing, and the next turn starts afresh", async () => {
    const r = await run(
      [
        call("a", "vimma_activate", { tab: "1", match: search }),
        call("b", "vimma_press", { tab: "1", match: search, key: "Enter" }),
      ],
      () => false,
    );
    expect(r.ran).toEqual(["vimma_activate", "vimma_press"]);
  });
});
