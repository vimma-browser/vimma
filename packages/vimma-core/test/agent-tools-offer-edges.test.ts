// docs/specs/agent-tools-core.md, behaviour 6: the edges of the facts that add a tool `core` left
// out (a click's reply of another shape, a host of digits and letters, a tab address that is not
// text) and of the line that names the added tools.
import { describe, expect, test } from "vitest";
import { addedLine, isDevAddress, toolsThatApply } from "../src/agent/agent-tools-offer.ts";

const KEYS = ["vimma_hover", "vimma_press"];

describe("toolsThatApply: a click that changed nothing", () => {
  const click = (result: unknown) => toolsThatApply("vimma_activate", { label: "a1" }, result, {});

  test("a click that loaded a page adds nothing, though its list of changes is empty", () => {
    expect(click({ changed: [], navigated: true })).toEqual([]);
    expect(click({ changed: [], navigated: false })).toEqual(KEYS);
  });

  test("only a reply that is an object is read", () => {
    expect(click(null)).toEqual([]);
    expect(click(Object.assign([], { changed: [] }))).toEqual([]);
    expect(click(Object.assign(() => {}, { changed: [] }))).toEqual([]);
  });
});

describe("toolsThatApply: a tab on a site under development", () => {
  test("an address that is not text is not read", () => {
    const tabUrl = { toString: () => "http://localhost:3000/" } as unknown as string;
    expect(toolsThatApply("vimma_open", {}, {}, { tabUrl })).toEqual([]);
  });
});

describe("isDevAddress: a host of digits and letters", () => {
  test("is a name of the user's network, whichever end the digits are at", () => {
    expect(isDevAddress("http://1box/")).toBe(true);
    expect(isDevAddress("http://box1/")).toBe(true);
    expect(isDevAddress("http://8.8.8.8/")).toBe(false);
  });
});

describe("addedLine", () => {
  test("three or more tools: commas between all but the last two", () => {
    expect(addedLine(["vimma_hover", "vimma_press", "vimma_console"])).toBe(
      "(Vimma added vimma_hover, vimma_press and vimma_console to your tools for this task.)",
    );
  });

  test("no tool names nothing rather than undefined", () => {
    expect(addedLine([])).toBe("(Vimma added  to your tools for this task.)");
  });
});
