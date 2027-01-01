// docs/specs/agent-browser-parity.md P22 (security.md M105): the edges of how an inspect's reply
// from a content process is checked. Only the fixed facts pass, each of its own shape; anything
// else makes the whole reply malformed.
import { describe, expect, test } from "vitest";
import { AGENT_INSPECT, parseInspectBox, parseInspectReply } from "../src/agent/agent-inspect.ts";

const box = { x: 84, y: 184, width: 112, height: 32 };

/** A reply of the element's frame, as agent-fields' inspectFactsOf gives it. */
const reply = (over: Record<string, unknown> = {}) => ({
  alive: true,
  tag: "button",
  attributes: { id: "buy" },
  styles: { display: "block" },
  box,
  visible: true,
  ...over,
});

/** `n` aria- attributes, each of its own name. */
const arias = (n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      `aria-${String.fromCharCode(97 + (i % 26)).repeat(1 + Math.floor(i / 26))}`,
      "x",
    ]),
  );

describe("a box", () => {
  test("not an object is no box", () => {
    for (const v of [null, undefined, 7, "abcd", [1, 2, 3, 4]])
      expect(parseInspectBox(v)).toBeNull();
  });

  test("its bounds are in: a zero size and coordinates at the largest either way", () => {
    expect(parseInspectBox({ ...box, width: 0, height: 0 })).toEqual({
      ...box,
      width: 0,
      height: 0,
    });
    const far = { x: -1_000_000, y: 1_000_000, width: 1_000_000, height: 1_000_000 };
    expect(parseInspectBox(far)).toEqual(far);
    expect(parseInspectBox({ ...box, x: 1_000_001 })).toBeNull();
    expect(parseInspectBox({ ...box, width: -1 })).toBeNull();
  });

  test("any key besides the four is malformed", () => {
    expect(parseInspectBox({ ...box, depth: 1 })).toBeNull();
  });

  test("its four own keys are x, y, width and height: an inherited one does not stand in", () => {
    const inherited = Object.assign(Object.create({ height: 32 }), { x: 1, y: 2, width: 3, z: 4 });
    expect(parseInspectBox(inherited)).toBeNull();
  });
});

describe("a reply", () => {
  test("only `{ alive: false }` alone says the element is gone", () => {
    expect(parseInspectReply({ alive: false, tag: "button" })).toBeNull();
    expect(parseInspectReply({ alive: true })).toBeNull();
    expect(parseInspectReply({ gone: true })).toBeNull();
  });

  test("alive is true itself, not a value that reads as true", () => {
    expect(parseInspectReply(reply())).not.toBeNull();
    for (const alive of [1, "true", {}]) expect(parseInspectReply(reply({ alive }))).toBeNull();
  });

  test("attributes and styles are objects, or the reply is malformed", () => {
    for (const bad of [null, "", 5, [], undefined]) {
      expect(parseInspectReply(reply({ attributes: bad }))).toBeNull();
      expect(parseInspectReply(reply({ styles: bad }))).toBeNull();
    }
  });

  test("at most AGENT_INSPECT.aria aria- attributes", () => {
    expect(AGENT_INSPECT.aria).toBe(30);
    const most = reply({ attributes: arias(30) });
    expect(parseInspectReply(most)).toEqual(most);
    expect(parseInspectReply(reply({ attributes: arias(31) }))).toBeNull();
  });

  test("a reply that counts nothing left out carries no `left`", () => {
    const parsed = parseInspectReply(reply());
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed!)).not.toContain("left");
  });
});
