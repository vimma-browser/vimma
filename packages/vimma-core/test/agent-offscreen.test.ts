// docs/specs/agent-browser-parity.md, delivery 2 (behaviour 8, issue #2580): an element list
// ends with how many elements of the kinds it lists are off screen, above and below, and how to
// reach them; with nothing off screen it says nothing. The count comes from content processes,
// so the hint reply, the control protocol and the renderer each check it.
import { describe, expect, test } from "vitest";
import { toolResult } from "../src/agent/agent-results.ts";
import { wrapUntrusted } from "../src/agent/agent.ts";
import { validateMessage } from "../src/control/control.ts";
import { OFFSCREEN_MAX_READS, parseHintReply } from "../src/page/hints.ts";

const page = { url: "https://shop.example/", title: "Shop" };
const texts = (r: any) => r.content.map((c: any) => c.text);
const list = wrapUntrusted('{"label":"a","kind":"button","text":"Go"}');

describe("the off-screen note of an element list", () => {
  const note = (offscreen: unknown, args: Record<string, unknown> = { tab: "9" }) =>
    texts(toolResult("vimma_elements", args, { ...page, elements: list, dropped: 0, offscreen }));

  test("above and below, below only, above only, and one element", () => {
    expect(note({ above: 12, below: 48 }).at(-1)).toBe(
      "(48 more elements below the screen and 12 above, not listed: scroll with vimma_keys, " +
        "d down or u up, and call vimma_elements again)",
    );
    expect(note({ above: 0, below: 48 }).at(-1)).toBe(
      "(48 more elements below the screen, not listed: scroll down with vimma_keys d and call " +
        "vimma_elements again)",
    );
    expect(note({ above: 1, below: 0 }).at(-1)).toBe(
      "(1 more element above the screen, not listed: scroll up with vimma_keys u and call " +
        "vimma_elements again)",
    );
    expect(note({ above: 3, below: 1 }).at(-1)).toBe(
      "(1 more element below the screen and 3 above, not listed: scroll with vimma_keys, d " +
        "down or u up, and call vimma_elements again)",
    );
  });

  test("a count that reached the cap says at least; a filtered list says not matched", () => {
    expect(note({ above: 0, below: 5000, capped: true }).at(-1)).toBe(
      "(at least 5000 more elements below the screen, not listed: scroll down with vimma_keys d " +
        "and call vimma_elements again)",
    );
    // Kinds alone keep to the screen; a query's note is agent-page-query.test.ts'.
    expect(note({ above: 2, below: 0 }, { tab: "9", kinds: ["button"] }).at(-1)).toBe(
      "(2 more elements above the screen, not listed or matched: scroll up with vimma_keys u " +
        "and call vimma_elements again)",
    );
  });

  test("nothing off screen says nothing: the list ends as before", () => {
    const r = texts(
      toolResult("vimma_elements", { tab: "9" }, { ...page, elements: list, dropped: 0 }),
    );
    expect(r.at(-1)).toBe(list);
  });

  test("it comes after the labels left out, and with a step's list too", () => {
    const r = toolResult(
      "vimma_open",
      { url: "https://shop.example/", elements: true },
      {
        tab: "9",
        ...page,
        elements: list,
        dropped: 0,
        repeated: ["aa"],
        offscreen: { above: 0, below: 4 },
      },
    );
    expect(texts(r).slice(-2)).toEqual([
      "(1 element as in your last list of this site: aa)",
      "(4 more elements below the screen, not listed: scroll down with vimma_keys d and call " +
        "vimma_elements again)",
    ]);
  });

  test("a count that is not one is a protocol failure, never passed on", () => {
    for (const offscreen of [
      { above: 0, below: 0 },
      { above: -1, below: 2 },
      { above: 1.5, below: 0 },
      { above: 1 },
      { above: 1, below: 0, extra: 1 },
      { above: 1, below: 0, capped: false },
      "5",
      null,
    ]) {
      const r = toolResult(
        "vimma_elements",
        { tab: "9" },
        { ...page, elements: list, dropped: 0, offscreen },
      );
      expect(r.isError, JSON.stringify(offscreen)).toBe(true);
      expect(texts(r).join("\n"), JSON.stringify(offscreen)).not.toContain("more element");
    }
  });
});

describe("the control protocol's off-screen count", () => {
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

  test("counts of a list, at least one above zero, capped only as true", () => {
    for (const [command, base] of lists) {
      const r = { ...base, elements: list, dropped: 0 };
      for (const offscreen of [
        { above: 0, below: 3 },
        { above: 2, below: 0 },
        { above: 2, below: 7, capped: true },
      ]) {
        expect(errorsOf({ ...r, offscreen }, command), command).toEqual([]);
      }
      for (const offscreen of [
        { above: 0, below: 0 },
        { above: -1, below: 3 },
        { above: 1 },
        { above: 1, below: 0, capped: false },
        { above: 1, below: 0, more: 1 },
        [1, 2],
      ]) {
        expect(errorsOf({ ...r, offscreen }, command), JSON.stringify(offscreen)).toEqual([
          "result.offscreen must be counts above and below, at least one of them above zero, " +
            "or capped",
        ]);
      }
      if (command !== "agent-elements") {
        expect(
          errorsOf({ ...base, unlisted: "loading", offscreen: { above: 1, below: 0 } }, command),
        ).toEqual(["result.offscreen comes only with result.elements"]);
      }
    }
  });
});

describe("parseHintReply: the off-screen count of an agent's element collection", () => {
  const base = { targets: [], frames: [], ms: 0, forms: [] };

  test("kept as a fresh copy within the read cap", () => {
    expect(OFFSCREEN_MAX_READS).toBe(5000);
    expect(
      parseHintReply({ ...base, offscreen: { above: 2, below: 3, extra: "x" } }, { elements: true })
        ?.offscreen,
    ).toEqual({ above: 2, below: 3 });
    expect(
      parseHintReply(
        { ...base, offscreen: { above: 0, below: OFFSCREEN_MAX_READS, capped: true } },
        { elements: true },
      )?.offscreen,
    ).toEqual({ above: 0, below: OFFSCREEN_MAX_READS, capped: true });
    // A frame that sends none counts nothing.
    expect(parseHintReply(base, { elements: true })?.offscreen).toBeUndefined();
  });

  test("a count past the cap, of the wrong type, or outside an element collection drops the reply", () => {
    for (const offscreen of [
      { above: OFFSCREEN_MAX_READS, below: 1 },
      { above: -1, below: 0 },
      { above: "1", below: 0 },
      { above: 1 },
      { above: 1, below: 0, capped: "yes" },
      null,
    ]) {
      expect(
        parseHintReply({ ...base, offscreen }, { elements: true }),
        JSON.stringify(offscreen),
      ).toBeNull();
    }
    expect(
      parseHintReply({ targets: [], frames: [], ms: 0, offscreen: { above: 1, below: 0 } }),
    ).toBeNull();
  });
});
