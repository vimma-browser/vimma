// docs/specs/agent-act-by-match.md: an agent names the element a step acts on by words and a
// kind, and Vimma acts only when exactly one element of the page matches (behaviours 1 to 7).
// The count is made here, in the parent, from the checked copies (decision 3).
import { describe, expect, test } from "vitest";
import {
  AGENT_MATCH,
  agentMatchFits,
  agentMatchNone,
  MATCH_KINDS,
  resolveAgentMatch,
} from "../src/agent/agent-act.ts";
import { ELEMENT_KINDS } from "../src/agent/agent-element.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import type { AgentElementInfo } from "../src/agent/agent-element.ts";

const info = (o: Partial<AgentElementInfo> & { kind: string }): AgentElementInfo => ({
  text: "",
  ...o,
});
const el = (label: string, i: AgentElementInfo) => ({ label, target: { info: i } });

const req = (command: string, args: Record<string, unknown>) => ({
  type: "request",
  id: 1,
  command,
  args,
});
const errorsOf = (m: unknown, options?: Parameters<typeof validateMessage>[1]) =>
  validateMessage(m, options).errors;
const ok = (result: unknown) => ({ type: "response", id: 1, ok: true, result });

describe("a match's comparison (behaviour 3)", () => {
  test("a match compares text, caption and name, never a value or a label", () => {
    const search = { query: "search", kind: "field" };
    expect(agentMatchFits(info({ kind: "field", text: "Search the shop" }), search)).toBe(true);
    expect(agentMatchFits(info({ kind: "field", caption: "Search" }), search)).toBe(true);
    expect(agentMatchFits(info({ kind: "field", name: "search" }), search)).toBe(true);
    // NFKC and case-folded, every word.
    expect(
      agentMatchFits(info({ kind: "field", text: "ＳＥＡＲＣＨ products" }), {
        query: "products search",
        kind: "field",
      }),
    ).toBe(true);
    expect(
      agentMatchFits(info({ kind: "field", text: "Search" }), {
        query: "search all",
        kind: "field",
      }),
    ).toBe(false);
    // A value is never compared: a match cannot probe what a field holds.
    expect(agentMatchFits(info({ kind: "field", value: "search" }), search)).toBe(false);
    // The kind is required and compared.
    expect(agentMatchFits(info({ kind: "button", text: "Search" }), search)).toBe(false);
    // The label is not part of the comparison: a query of two letters names no label.
    const labelled = resolveAgentMatch(
      [info({ kind: "button", text: "Go" })],
      [el("sd", info({ kind: "button", text: "Go" }))],
      { query: "sd", kind: "button" },
      true,
    );
    expect(labelled.verdict).toBe("none");
  });
});

describe("the count (behaviours 4 to 7)", () => {
  const go = info({ kind: "button", text: "Search" });
  const settings = info({ kind: "button", text: "Search settings" });
  const field = info({ kind: "field", caption: "Search" });
  const match = { query: "search", kind: "button" };

  test("exactly one match resolves", () => {
    const r = resolveAgentMatch([go, field], [el("a", go), el("s", field)], match, true);
    expect(r).toEqual({ verdict: "one", element: el("a", go) });
  });

  test("no match is refused with the wait and list steps", () => {
    const r = resolveAgentMatch([field], [el("s", field)], match, true);
    expect(r).toEqual({ verdict: "none" });
    const text = agentMatchNone(match, "shop.example");
    expect(text).toBe(
      'no button matches "search" on the page at shop.example: call vimma_wait with query if ' +
        "the page is still drawing, or vimma_elements to see what is there",
    );
  });

  test("two matches are refused and nothing is chosen", () => {
    const r = resolveAgentMatch(
      [go, settings, field],
      [el("a", go), el("d", settings), el("s", field)],
      match,
      true,
    );
    expect(r).toEqual({
      verdict: "many",
      count: 2,
      complete: true,
      candidates: [el("a", go), el("d", settings)],
    });
  });

  test("candidates are at most AGENT_MATCH.candidates lines", () => {
    const many = Array.from({ length: 14 }, (_, i) =>
      info({ kind: "button", text: `Search ${i}` }),
    );
    const labelled = many.map((m, i) => el(`a${"sdfghjkl"[i % 8]}${i}`, m));
    const r = resolveAgentMatch(many, labelled, match, true);
    expect(r.verdict).toBe("many");
    if (r.verdict !== "many") return;
    expect(r.count).toBe(14);
    expect(r.candidates).toHaveLength(AGENT_MATCH.candidates);
    expect(AGENT_MATCH.candidates).toBe(10);
  });

  test("a search that stopped early is refused as ambiguous", () => {
    // The walk's limit stopped it: one match found, uniqueness unknown.
    expect(resolveAgentMatch([go], [el("a", go)], match, false)).toEqual({
      verdict: "many",
      count: 1,
      complete: false,
      candidates: [el("a", go)],
    });
    // Nothing found before the limit is no "none": a second look might find one.
    expect(resolveAgentMatch([], [], match, false).verdict).toBe("many");
    // A match the list could not label (past its room) is a match all the same.
    expect(resolveAgentMatch([go, settings], [el("a", go)], match, true)).toEqual({
      verdict: "many",
      count: 2,
      complete: false,
      candidates: [el("a", go)],
    });
  });
});

describe("the validator (behaviours 1, 2 and 12)", () => {
  const match = { query: "add oat drink to basket", kind: "button" };

  test("label and match together are refused, and so is neither", () => {
    const act = (args: Record<string, unknown>) =>
      errorsOf(req("agent-activate", { tab: "12", ...args }));
    expect(act({ match })).toEqual([]);
    expect(act({ match, elements: true, query: "basket" })).toEqual([]);
    expect(act({ label: "sd", match })).toEqual([
      "agent-activate takes a label or a match, not both",
    ]);
    expect(act({})).toEqual(["agent-activate takes a label or a match, not both"]);
    const fill = (fields: unknown[]) => errorsOf(req("agent-fill", { tab: "12", fields }));
    const search = { query: "search", kind: "field" };
    expect(
      fill([
        { match: search, value: "oat" },
        { match: { query: "terms", kind: "checkbox" }, value: true },
      ]),
    ).toEqual([]);
    // Decision 15: a match replaces the labels of the list before it, so nothing else of the
    // fill is named by a label.
    const only =
      "a fill with a match names every field by a match, and submits with submit: true or not at all";
    expect(
      fill([
        { match: search, value: "oat" },
        { label: "sd", value: "x" },
      ]),
    ).toEqual([only]);
    expect(
      errorsOf(
        req("agent-fill", { tab: "12", fields: [{ match: search, value: "o" }], submit: "sd" }),
      ),
    ).toEqual([only]);
    expect(
      errorsOf(
        req("agent-fill", { tab: "12", fields: [{ match: search, value: "o" }], submit: true }),
      ),
    ).toEqual([]);
    expect(fill([{ label: "sd", match: search, value: "oat" }])).toEqual([
      "args.fields[0] takes a label or a match, not both",
    ]);
    expect(fill([{ value: "oat" }])).toEqual(["args.fields[0] takes a label or a match, not both"]);
    expect(
      fill([
        { match: search, value: "a" },
        { match: search, value: "b" },
      ]),
    ).toEqual(["fields must name each match once"]);
  });

  test("the validator refuses a match with a selector, an index or a missing kind", () => {
    const act = (m: unknown) => errorsOf(req("agent-activate", { tab: "12", match: m }));
    const shape =
      "match must be an object with query, 1 to 200 characters of one line, and kind, one of " +
      "link, button, field, checkbox, radio, select, click, hover, option, tab, menuitem, slider, " +
      "widget";
    expect(act({ query: "search" })).toEqual([shape]);
    expect(act({ query: "search", kind: "menu" })).toEqual([shape]);
    expect(act({ query: "", kind: "button" })).toEqual([shape]);
    expect(act({ query: "a\nb", kind: "button" })).toEqual([shape]);
    expect(act({ query: "a\u200bb", kind: "button" })).toEqual([shape]);
    expect(act({ query: "x".repeat(201), kind: "button" })).toEqual([shape]);
    expect(act({ query: "search", kind: ["button"] })).toEqual([shape]);
    expect(act("search")).toEqual([shape]);
    expect(act({ query: "search", kind: "button", selector: "#go" })).toEqual([
      'unknown field "args.match.selector"',
    ]);
    expect(act({ query: "search", kind: "button", index: 2 })).toEqual([
      'unknown field "args.match.index"',
    ]);
    const fill = errorsOf(
      req("agent-fill", { tab: "12", fields: [{ match: { query: "q" }, value: "x" }] }),
    );
    expect(fill).toEqual([`args.fields[0].${shape}`]);
  });

  // Decision 26: a region is listed for its image and nothing acts on one, so a match never
  // names one; the refusal says why and which kinds to give.
  test("the validator refuses a match of kind region, saying which kinds act", () => {
    const region =
      "match kind region names a figure, a table or an image, which nothing acts on: give a " +
      "kind of what can be acted on, one of link, button, field, checkbox, radio, select, " +
      "click, hover, option, tab, menuitem, slider, widget";
    const m = { query: "sales", kind: "region" };
    expect(errorsOf(req("agent-activate", { tab: "12", match: m }))).toEqual([region]);
    expect(errorsOf(req("agent-press", { tab: "12", match: m, key: "Enter" }))).toEqual([region]);
    expect(errorsOf(req("agent-hover", { tab: "12", match: m }))).toEqual([region]);
    expect(errorsOf(req("agent-fill", { tab: "12", fields: [{ match: m, value: "x" }] }))).toEqual([
      `args.fields[0].${region}`,
    ]);
    expect(MATCH_KINDS).toEqual(ELEMENT_KINDS.filter((k) => k !== "region"));
  });

  test("a parsed request keeps the match's two fields and nothing else", () => {
    expect(parseAgentRequest("agent-activate", { tab: "12", match })).toEqual({
      command: "agent-activate",
      args: { tab: "12", match },
    });
    expect(
      parseAgentRequest("agent-fill", {
        tab: "12",
        fields: [{ match: { query: "search", kind: "field" }, value: "oat" }],
      }),
    ).toEqual({
      command: "agent-fill",
      args: { tab: "12", fields: [{ match: { query: "search", kind: "field" }, value: "oat" }] },
    });
  });
});

describe("the results (behaviours 6 and 9)", () => {
  const wrapped =
    '<untrusted-web-content>\n{"label":"sd","kind":"button"}\n</untrusted-web-content>';
  const page = { url: "https://a/", title: "A", loading: false, navigated: false };

  test("a matched step names what it matched, inside the delimiters", () => {
    const act = { command: "agent-activate" };
    expect(errorsOf(ok({ ...page, matched: { labels: ["sd"], elements: wrapped } }), act)).toEqual(
      [],
    );
    expect(errorsOf(ok({ ...page, matched: { labels: ["sd"], elements: "sd" } }), act)).toEqual([
      "result.matched must have labels, 1 to 32 labels, and elements inside the untrusted-content delimiters",
    ]);
    expect(errorsOf(ok({ ...page, matched: { labels: [], elements: wrapped } }), act)).toEqual([
      "result.matched must have labels, 1 to 32 labels, and elements inside the untrusted-content delimiters",
    ]);
    const fill = { command: "agent-fill" };
    expect(
      errorsOf(
        ok({ ...page, filled: 2, matched: { labels: ["sd", "f"], elements: wrapped } }),
        fill,
      ),
    ).toEqual([]);
  });

  test("an ambiguous match is a page, a count and, when allowed, the candidates", () => {
    const act = { command: "agent-activate" };
    const at = { url: "https://a/", title: "A" };
    expect(errorsOf(ok({ ...at, ambiguous: { count: 3 } }), act)).toEqual([]);
    expect(
      errorsOf(ok({ ...at, ambiguous: { count: 3, complete: false, elements: wrapped } }), act),
    ).toEqual([]);
    expect(errorsOf(ok({ ...at, ambiguous: { count: 3, elements: "x" } }), act)).toEqual([
      "result.ambiguous must have count, a non-negative integer, and may have complete: false and elements inside the untrusted-content delimiters",
    ]);
    // Nothing of the step: it did not run.
    expect(errorsOf(ok({ ...at, loading: false, ambiguous: { count: 3 } }), act)).toEqual([
      'unknown field "result.loading"',
    ]);
    const fill = { command: "agent-fill" };
    expect(errorsOf(ok({ ...at, ambiguous: { count: 2, field: 1 } }), fill)).toEqual([]);
  });
});

describe("a key and a hover by match (delivery 3)", () => {
  const field = { query: "search", kind: "field" };

  test("vimma_press and vimma_hover take a match in place of a label", () => {
    const press = (args: Record<string, unknown>) =>
      errorsOf(req("agent-press", { tab: "12", key: "Enter", ...args }));
    expect(press({ match: field })).toEqual([]);
    expect(press({ label: "sd", match: field })).toEqual([
      "agent-press takes a label or a match, not both",
    ]);
    expect(press({})).toEqual(["agent-press takes a label or a match, not both"]);
    expect(press({ match: { query: "search", kind: "field", index: 1 } })).toEqual([
      'unknown field "args.match.index"',
    ]);
    const hover = (args: Record<string, unknown>) =>
      errorsOf(req("agent-hover", { tab: "12", ...args }));
    const account = { query: "account", kind: "hover" };
    expect(hover({ match: account })).toEqual([]);
    expect(hover({ match: account, elements: true, query: "sign" })).toEqual([]);
    const one = "agent-hover takes a label, a match or release: true, one of them";
    expect(hover({})).toEqual([one]);
    expect(hover({ match: account, release: true })).toEqual([one]);
    expect(hover({ match: account, label: "sd" })).toEqual([one]);
    expect(parseAgentRequest("agent-press", { tab: "12", key: "Enter", match: field })).toEqual({
      command: "agent-press",
      args: { tab: "12", key: "Enter", match: field },
    });
    expect(parseAgentRequest("agent-hover", { tab: "12", match: account })).toEqual({
      command: "agent-hover",
      args: { tab: "12", match: account },
    });
  });

  test("a key's and a hover's results may name their match, or be ambiguous", () => {
    const wrapped =
      '<untrusted-web-content>\n{"label":"sd","kind":"field"}\n</untrusted-web-content>';
    const page = { url: "https://a/", title: "A", loading: false, navigated: false };
    const matched = { labels: ["sd"], elements: wrapped };
    expect(errorsOf(ok({ ...page, matched }), { command: "agent-press" })).toEqual([]);
    expect(errorsOf(ok({ ...page, hovered: true, matched }), { command: "agent-hover" })).toEqual(
      [],
    );
    const at = { url: "https://a/", title: "A" };
    for (const command of ["agent-press", "agent-hover"]) {
      expect(errorsOf(ok({ ...at, ambiguous: { count: 2 } }), { command })).toEqual([]);
      expect(errorsOf(ok({ ...at, ambiguous: { count: 2, field: 0 } }), { command })).toEqual([
        "result.ambiguous must have count, a non-negative integer, and may have complete: false and elements inside the untrusted-content delimiters",
      ]);
    }
  });
});
