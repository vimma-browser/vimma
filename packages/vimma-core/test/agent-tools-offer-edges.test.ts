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

  test("no tool: the line names none, not undefined", () => {
    expect(addedLine([])).not.toMatch(/added \S/);
  });
});

describe("isDevAddress: an IPv4 address carried in IPv6", () => {
  test("a NAT64 or IPv4-compatible address of a private one is a site under development", () => {
    expect(isDevAddress("http://[64:ff9b::10.0.0.1]:3000/")).toBe(true);
    expect(isDevAddress("http://[::127.0.0.1]:8080/")).toBe(true);
    expect(isDevAddress("http://[64:ff9b::8.8.8.8]/")).toBe(false);
  });
});
