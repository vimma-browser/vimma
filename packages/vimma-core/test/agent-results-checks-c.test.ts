// The checks the built-in agent's results make on a screenshot's crop, a step named by a match,
// an ambiguous match, a change in place and a double-click (tools/vimma-ctl/src/mcp/render.rs,
// docs/specs/agent-act-by-match.md, agent-browser-parity and #2618): a result Vimma should never
// send becomes a protocol failure, never text the model reads as Vimma's. Also the next step a
// refusal's text gets (nextStep).
import { describe, expect, test } from "vitest";
import { nextStep, toolResult } from "../src/agent/agent-results.ts";

const broke = (why: string) => ({
  isError: true,
  content: [
    {
      type: "text",
      text: `Vimma could not do it: Vimma's answer broke the control protocol (${why}): tell the user, since Vimma and vimma-ctl may be of different releases.`,
    },
  ],
});
const page = { url: "https://shop.example/", title: "Shop" };
const after = { ...page, loading: false, navigated: false };
const WRAPPED =
  '<untrusted-web-content>\n{"label":"sd","kind":"button","text":"Search"}\n</untrusted-web-content>';
const search = { query: "search", kind: "button" };
const texts = (r: { content: { type: string; text?: string }[] }) =>
  r.content.map((c) => c.text ?? "");

describe("a crop that says it is clipped (agent-browser-parity-2 behaviour 15)", () => {
  const shot = (args: object, extra: object) =>
    toolResult(
      "vimma_screenshot",
      { tab: "9", ...args },
      { ...page, mimeType: "image/png", data: "AAAA", width: 432, height: 132, ...extra },
    );
  const bad = broke("Vimma's result has a malformed clipped flag");

  test("says so only as true", () => {
    expect(shot({ label: "sd" }, { crop: true, clipped: false })).toEqual(bad);
    expect(shot({ label: "sd" }, { crop: true, clipped: "yes" })).toEqual(bad);
  });

  test("is refused for a screenshot of the whole page, which no element's box can clip", () => {
    expect(shot({}, { clipped: true })).toEqual(bad);
  });
});

describe("a step named by a label, whose call carries no usable match", () => {
  const click = (args: object) =>
    toolResult("vimma_activate", { tab: "9", label: "sd", ...args }, after);
  const clicked = "Clicked sd in tab 9 of Vimma's agent workspace, in the background.";

  test("a match that is null, or lacks a query or a kind, names no element", () => {
    for (const match of [null, { kind: "button" }, { query: "search" }]) {
      const r = click({ match });
      expect(r.isError, JSON.stringify(match)).toBeUndefined();
      expect(texts(r)[1], JSON.stringify(match)).toBe(`${clicked}\nNo new page loaded.`);
    }
  });

  test("a fill whose fields hold no object names no element by a match", () => {
    const r = toolResult("vimma_fill", { tab: "9", fields: [null] }, { ...after, filled: 1 });
    expect(r.isError).toBeUndefined();
    expect(texts(r)[1]).toContain("Filled 1 of 1 fields in tab 9");
  });

  test("its result must not say what a match acted on", () => {
    expect(
      toolResult(
        "vimma_activate",
        { tab: "9", label: "sd" },
        { ...after, matched: { labels: ["sd"], elements: WRAPPED } },
      ),
    ).toEqual(broke("Vimma's result has matched for a step named by labels"));
  });
});

describe("what a matched step's result says it acted on (behaviour 9)", () => {
  const bad = broke("Vimma's result does not say what the match acted on");
  const click = (matched: object) =>
    toolResult("vimma_activate", { tab: "9", match: search }, { ...after, matched });

  test("one label of the drawn kind for each match, each a string", () => {
    for (const labels of ["s", ["sd", "sf"], ["SD"], [["sd"]], []]) {
      expect(click({ labels, elements: WRAPPED }), JSON.stringify(labels)).toEqual(bad);
    }
  });

  test("every label of a fill's matches is checked, not only one", () => {
    const r = toolResult(
      "vimma_fill",
      {
        tab: "9",
        fields: [
          { match: { query: "search", kind: "field" }, value: "oat" },
          { match: { query: "terms", kind: "checkbox" }, value: true },
        ],
      },
      { ...after, filled: 2, matched: { labels: ["sd", "SF"], elements: WRAPPED } },
    );
    expect(r).toEqual(bad);
  });

  test("and the matched elements' lines inside the delimiters", () => {
    expect(click({ labels: ["sd"] })).toEqual(bad);
    expect(click({ labels: ["sd"], elements: "Search" })).toEqual(bad);
  });
});

describe("an ambiguous match's result (behaviours 6 and 7)", () => {
  const bad = broke("Vimma's result has a bad ambiguous");
  const amb = (name: string, args: object, ambiguous: unknown) =>
    toolResult(name, { tab: "12", ...args }, { ...page, ambiguous });

  test("a key and a hover refused as ambiguous say so as a click does", () => {
    for (const name of ["vimma_press", "vimma_hover"]) {
      expect(texts(amb(name, { match: search, key: "Enter" }, { count: 2 })), name).toEqual([
        'Vimma could not do it: 2 elements of kind button match "search" on the page in tab 12 ' +
          "of Vimma's agent workspace, and a match acts only when exactly one does, so nothing " +
          `was done: list them with vimma_elements and query, then call ${name} with a label, ` +
          "or give match more words.",
      ]);
    }
  });

  test("comes only for a step that takes a match", () => {
    expect(amb("vimma_keys", { keys: "j" }, { count: 2 })).toEqual(
      broke("Vimma's result has ambiguous for a step that takes no match"),
    );
  });

  test("a count of none matched is said; one that is no whole number of at least 0 is refused", () => {
    expect(texts(amb("vimma_activate", { match: search }, { count: 0 }))[0]).toMatch(
      /^Vimma could not do it: 0 elements of kind button match "search"/,
    );
    for (const ambiguous of [null, { count: -1 }, { count: 1.5 }, { count: "2" }]) {
      expect(
        amb("vimma_activate", { match: search }, ambiguous),
        JSON.stringify(ambiguous),
      ).toEqual(bad);
    }
  });

  test("complete is said only as false", () => {
    expect(amb("vimma_activate", { match: search }, { count: 2, complete: true })).toEqual(bad);
  });

  test("a field is named only for a fill, by the index of one of its fields", () => {
    const fields = [{ match: { query: "email", kind: "field" }, value: "y" }];
    expect(amb("vimma_activate", { match: search }, { count: 2, field: 0 })).toEqual(bad);
    for (const field of ["0", 0.5, 1, -1]) {
      expect(amb("vimma_fill", { fields }, { count: 2, field }), String(field)).toEqual(bad);
    }
    expect(texts(amb("vimma_fill", { fields }, { count: 2, field: 0 }))[0]).toContain(
      "(field 1's match)",
    );
  });

  test("a step named by a label has no match to be ambiguous", () => {
    expect(amb("vimma_activate", { label: "sd" }, { count: 2 })).toEqual(bad);
  });

  test("candidates are given only inside the delimiters", () => {
    expect(amb("vimma_activate", { match: search }, { count: 2, elements: "Search" })).toEqual(bad);
  });
});

describe("the labels a change in place names (#2618)", () => {
  const click = (extra: object) =>
    toolResult("vimma_activate", { tab: "9", label: "sd" }, { ...after, ...extra });

  test("labels turned on or focused come only with a change", () => {
    const bad = broke("Vimma's result names labels of no change");
    expect(click({ on: ["df"] })).toEqual(bad);
    expect(click({ focused: "df" })).toEqual(bad);
  });

  test("a focused label comes only with a focus change", () => {
    expect(click({ changed: ["selected"], focused: "df" })).toEqual(
      broke("Vimma's result names a focused label with no focus change"),
    );
  });

  test("a focused label is a label's string", () => {
    expect(click({ changed: ["focus"], focused: ["df"] })).toEqual(
      broke("Vimma's result has an unknown change"),
    );
  });

  test("up to five labels turned on, each named, every one a label", () => {
    expect(texts(click({ changed: ["checked"], on: ["a", "s", "d", "f", "g"] }))[1]).toContain(
      "now selected, checked or pressed: a, s, d, f, g.",
    );
    const bad = broke("Vimma's result has bad labels turned on");
    expect(click({ changed: ["checked"], on: ["df", "SD"] })).toEqual(bad);
    expect(click({ changed: ["checked"], on: ["SD"] })).toEqual(bad);
    // A list whose text reads as a label is still no label.
    expect(click({ changed: ["checked"], on: [["df"]] })).toEqual(bad);
  });
});

describe("a double-click whose second click did not run (agent-browser-parity P17)", () => {
  const click = (args: object, extra: object) =>
    toolResult("vimma_activate", { tab: "9", label: "sd", ...args }, { ...after, ...extra });
  const bad = broke("Vimma's result has a bad once");

  test("is said only of a double-click, and only as true", () => {
    expect(click({}, { once: true })).toEqual(bad);
    expect(click({ count: 2 }, { once: false })).toEqual(bad);
  });
});

describe("the next step a refusal's text gets (nextStep)", () => {
  test("a text whose only colon starts it has no cause before a step, so it gets one", () => {
    expect(nextStep(": call vimma_elements again.", "check the page")).toBe(
      ": call vimma_elements again: check the page",
    );
  });
});
