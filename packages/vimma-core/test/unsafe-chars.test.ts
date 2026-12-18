// The shared character classes of text/unsafe-chars.ts against the literals each caller wrote by
// hand before (#2399): for every code point of the Basic Multilingual Plane, a class matches
// exactly when the literal it replaced matched, and the URL parser's view of a string is the same
// as each of the three copies it replaced, in either order of their two replacements. The one
// change on purpose (#2399 step 3): UNSAFE_IN_LINES also matches U+2028 and U+2029, which
// asLines turns into line feeds before it removes the rest.
import { describe, expect, test } from "vitest";
import * as unsafe from "../src/text/unsafe-chars.ts";

/* eslint-disable no-control-regex -- the old literals are the expectation, controls and all */
/** Each exported class and the literal it replaced (agent-downloads, agent-prompt, addon-run;
 * agent-chat, agent-cli; config/search, agent-checkpoint). */
const OLD: Record<string, RegExp> = {
  UNSAFE_TO_SHOW: /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/,
  UNSAFE_IN_LINES:
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/,
  C0_C1_CONTROLS: /[\u0000-\u001f\u007f-\u009f]/,
};

/** The URL parser's view as page/pageurl.ts and agent/agent-keys.ts wrote it. */
const parsedTabsFirst = (text: string) => text.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+/, "");
/** The same as ui/bookmarks.ts wrote it, with the two replacements the other way round. */
const parsedLeadingFirst = (text: string) =>
  text.replace(/^[\u0000- ]+/, "").replace(/[\t\n\r]/g, "");
/* eslint-enable no-control-regex */

const LAST = 0xffff;
const codePoints = Array.from({ length: LAST + 1 }, (_, cp) => String.fromCodePoint(cp));
const hex = (s: string) => [...s].map((c) => c.codePointAt(0)!.toString(16)).join(" ");

/** The exported class source called `name`, or undefined when the module has none. */
const source = (name: string) => (unsafe as Record<string, unknown>)[name];

describe("each class matches exactly the code points its old literal matched", () => {
  for (const [name, old] of Object.entries(OLD)) {
    test(`${name} over 0 to 0x${LAST.toString(16)}`, () => {
      const src = source(name);
      expect(typeof src).toBe("string");
      const shared = new RegExp(src as string);
      const differ = codePoints.filter((c) => shared.test(c) !== old.test(c)).map(hex);
      expect(differ).toEqual([]);
    });

    test(`${name} with the flags and quantifiers its callers add`, () => {
      const all = codePoints.join("");
      const src = source(name) as string;
      for (const [quantifier, flags] of [
        ["", "g"],
        ["+", "g"],
        ["", "gu"],
      ] as const) {
        const before = all.replace(new RegExp(`${old.source}${quantifier}`, flags), " ");
        const after = all.replace(new RegExp(`${src}${quantifier}`, flags), " ");
        expect(after === before, `${quantifier} ${flags}`).toBe(true);
      }
    });
  }
});

describe("asParsedUrl", () => {
  const inputs = codePoints.flatMap((c) => [
    c,
    c + c,
    `${c}javascript:`,
    `javascript:${c}`,
    `${c}${c}javascript:alert(1)`,
    `${c}\t${c}java\nscript:`,
  ]);

  test("both orders of the parser's two replacements agree on every input", () => {
    const differ = inputs.filter((s) => parsedTabsFirst(s) !== parsedLeadingFirst(s)).map(hex);
    expect(differ).toEqual([]);
  });

  test("reads every input as each copy it replaced did", () => {
    expect(typeof unsafe.asParsedUrl).toBe("function");
    const differ = inputs
      .filter(
        (s) =>
          unsafe.asParsedUrl(s) !== parsedTabsFirst(s) ||
          unsafe.asParsedUrl(s) !== parsedLeadingFirst(s),
      )
      .map(hex);
    expect(differ).toEqual([]);
  });

  test.each([
    [" \u0000\u001f\t javascript:x", "javascript:x"],
    ["java\tscr\nipt:\ra", "javascript:a"],
    ["\u00a0javascript:", "\u00a0javascript:"],
    ["a b\u0001", "a b\u0001"],
    ["", ""],
  ])("%j reads as %j", (text, parsed) => {
    expect(unsafe.asParsedUrl(text)).toBe(parsed);
  });
});

describe("asLines", () => {
  test("UNSAFE_IN_LINES is UNSAFE_TO_SHOW but the tab and the line feed", () => {
    const shown = new RegExp(unsafe.UNSAFE_TO_SHOW);
    const inLines = new RegExp(unsafe.UNSAFE_IN_LINES);
    const differ = codePoints
      .filter((c) => inLines.test(c) !== (shown.test(c) && c !== "\t" && c !== "\n"))
      .map(hex);
    expect(differ).toEqual([]);
  });

  test.each([
    // The chat window and the notices draw U+2028 and U+2029 as nothing (measured in the
    // browser): words on either side would run together, so each becomes the line break it
    // stands for.
    ["one\u2028two\u2029three", "one\ntwo\nthree"],
    ["a\u2028\u2029b", "a\n\nb"],
    ["tab\tand\nfeed kept", "tab\tand\nfeed kept"],
    ["a\u202eb\u0007c\u2066d\u0085e\re", "abcdee"],
    ["", ""],
  ])("%j as lines is %j", (text, lines) => {
    expect(typeof unsafe.asLines).toBe("function");
    expect(unsafe.asLines(text)).toBe(lines);
  });

  test("leaves no code point of UNSAFE_IN_LINES and no separator, every one alone or doubled", () => {
    const inLines = new RegExp(unsafe.UNSAFE_IN_LINES);
    const left = codePoints
      .flatMap((c) => [c, `x${c}${c}y`])
      .filter((s) => [...unsafe.asLines(s)].some((c) => inLines.test(c)))
      .map(hex);
    expect(left).toEqual([]);
  });
});
