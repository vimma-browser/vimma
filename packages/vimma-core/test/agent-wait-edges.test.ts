// docs/specs/agent-browser-parity.md behaviour 10 and agent-browser-parity-2.md behaviours 10
// and 11: the edges of how a wait compares a text, which fields of an element's line it
// compares, and how a frame's reply for a watched element is checked.
import { describe, expect, test } from "vitest";
import {
  changeLine,
  parseLineReply,
  textOnPage,
  waitEnd,
  watchChanges,
} from "../src/agent/agent-wait.ts";

describe("a wait's text", () => {
  test("white space around it does not count", () => {
    expect(textOnPage("Buy now", " buy ")).toBe(true);
    expect(textOnPage("Buy now", "\tnow\n")).toBe(true);
  });

  test("white space alone is on no page, however much of it the page has", () => {
    expect(textOnPage("Buy   now", "   ")).toBe(false);
  });

  test("a run of white space is one space, not none", () => {
    expect(textOnPage("Buynow", "buy now")).toBe(false);
    expect(textOnPage("Buy \n now", "buy now")).toBe(true);
  });

  test("case is folded to lower case, so ß and ss stay apart", () => {
    expect(textOnPage("STRASSE", "straße")).toBe(false);
    expect(textOnPage("Straße", "STRAßE")).toBe(true);
  });
});

describe("an element's line", () => {
  test("a field of another shape is left out", () => {
    expect(
      changeLine({
        text: 5,
        caption: true,
        disabled: "yes",
        expanded: 1,
        pressed: "no",
        active: "true",
        value: "5",
        min: "0",
        max: null,
      }),
    ).toEqual({});
    expect(changeLine({ pressed: 1 })).toEqual({});
  });

  test("numbers that are not finite are left out", () => {
    for (const n of [NaN, Infinity, -Infinity]) {
      expect(changeLine({ value: n, min: n, max: n })).toEqual({});
    }
  });

  test("pressed is a boolean or mixed", () => {
    expect(changeLine({ pressed: true })).toEqual({ pressed: true });
    expect(changeLine({ pressed: false })).toEqual({ pressed: false });
    expect(changeLine({ pressed: "mixed" })).toEqual({ pressed: "mixed" });
  });
});

describe("what ends a wait", () => {
  test("a look that could not tell what changed ends nothing", () => {
    expect(waitEnd({ changes: true }, { changed: null }, {})).toBeNull();
    expect(waitEnd({ changes: true }, {}, {})).toBeNull();
  });
});

describe("a frame's reply for a watched element", () => {
  const line = { text: "Cart (2)" };

  test("removed or sensitive alone; with anything else it is malformed", () => {
    expect(parseLineReply({ removed: true, shown: true })).toBeNull();
    expect(parseLineReply({ sensitive: true, shown: true })).toBeNull();
  });

  test("shown is a boolean", () => {
    expect(parseLineReply({ line, shown: true })).toEqual({ line, shown: true });
    expect(parseLineReply({ line, shown: "yes" })).toBeNull();
  });

  test("a reply that is not a plain object is malformed", () => {
    const fn = Object.assign(() => {}, { line, shown: true });
    expect(parseLineReply(fn)).toBeNull();
  });

  test("the line is an object, or the reply is malformed", () => {
    for (const bad of [null, "", 5, [], true]) {
      expect(parseLineReply({ line: bad, shown: true })).toBeNull();
    }
  });

  test("a sensitive element's reply changes nothing", () => {
    expect(watchChanges({ line, shown: true }, { sensitive: true })).toEqual([]);
    expect(watchChanges({ line, shown: false }, { sensitive: true })).toEqual([]);
  });
});
