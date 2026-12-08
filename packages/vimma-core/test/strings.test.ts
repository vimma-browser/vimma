// The linear-time string edits of text/strings.mjs, case by case. test/fuzz/strings.fuzz.test.ts
// checks them against the regular expressions they replaced, but Stryker's suite leaves the fuzz
// properties out (vitest.config.mjs), so these examples are what kills their mutants (#1119).
import { describe, expect, test } from "vitest";
import {
  deleteWordBackward,
  hasControl,
  nfkc,
  quoteLikes,
  trimBlanks,
  trimTrailing,
} from "../src/text/strings.mjs";
import { budget } from "./budget.ts";

describe("trimBlanks", () => {
  test("drops leading and trailing spaces and tabs, keeps inner ones", () => {
    expect(trimBlanks(" \t a \t b\t ")).toBe("a \t b");
    expect(trimBlanks("ab")).toBe("ab");
    expect(trimBlanks("")).toBe("");
  });

  test("a string of only blanks becomes empty", () => {
    expect(trimBlanks(" \t \t")).toBe("");
  });

  test("only a space or a tab is a blank: line breaks and other spaces stay", () => {
    expect(trimBlanks("\na\n")).toBe("\na\n");
    expect(trimBlanks("\u00A0a\u3000")).toBe("\u00A0a\u3000");
    expect(trimBlanks("\ra\v")).toBe("\ra\v");
  });

  test("each side is trimmed on its own", () => {
    expect(trimBlanks("  a")).toBe("a");
    expect(trimBlanks("a\t\t")).toBe("a");
    expect(trimBlanks("\ta")).toBe("a");
    expect(trimBlanks("a ")).toBe("a");
  });
});

describe("trimTrailing", () => {
  test("drops the whole trailing run of the character and nothing else", () => {
    expect(trimTrailing("/home/user///", "/")).toBe("/home/user");
    expect(trimTrailing("//a/b", "/")).toBe("//a/b");
    expect(trimTrailing("a/b/", "/")).toBe("a/b");
  });

  test("a string of only that character becomes empty; an empty one stays empty", () => {
    expect(trimTrailing("///", "/")).toBe("");
    expect(trimTrailing("", "/")).toBe("");
  });

  test("another character ends the run", () => {
    expect(trimTrailing("a//b", "/")).toBe("a//b");
    expect(trimTrailing("ab  ", "/")).toBe("ab  ");
    expect(trimTrailing("ab  ", " ")).toBe("ab");
  });
});

describe("deleteWordBackward", () => {
  test("drops the trailing whitespace and the word before it", () => {
    expect(deleteWordBackward("open foo bar  ")).toBe("open foo ");
    expect(deleteWordBackward("open foo")).toBe("open ");
    expect(deleteWordBackward("a\tb\n")).toBe("a\t");
  });

  test("a single word, or only whitespace, goes entirely", () => {
    expect(deleteWordBackward("word")).toBe("");
    expect(deleteWordBackward("word  ")).toBe("");
    expect(deleteWordBackward("   ")).toBe("");
    expect(deleteWordBackward("")).toBe("");
  });

  test("any whitespace separates words, punctuation does not", () => {
    expect(deleteWordBackward("a\u3000b")).toBe("a\u3000");
    expect(deleteWordBackward("a\u00A0b")).toBe("a\u00A0");
    expect(deleteWordBackward("x foo.bar/baz")).toBe("x ");
  });
});

describe("hasControl", () => {
  test("finds a C0 control character anywhere, tab and line feed included", () => {
    for (const c of ["\x00", "\x01", "\t", "\n", "\r", "\x1b", "\x1f"]) {
      expect(hasControl(c), JSON.stringify(c)).toBe(true);
      expect(hasControl(`ab${c}`), JSON.stringify(c)).toBe(true);
      expect(hasControl(`${c}ab`), JSON.stringify(c)).toBe(true);
    }
  });

  test("finds DEL", () => {
    expect(hasControl("\x7f")).toBe(true);
    expect(hasControl("model\x7f")).toBe(true);
  });

  test("a space, printable ASCII, C1 and other characters are not control characters", () => {
    expect(hasControl("")).toBe(false);
    expect(hasControl(" ")).toBe(false);
    expect(hasControl("claude-opus ~/x")).toBe(false);
    expect(hasControl("\x7e\x80\x9f\u00A0é漢😀")).toBe(false);
  });
});

describe("nfkc", () => {
  const CGJ = "\u034f";

  test("is NFKC on text without a run of more than 30 combining marks", () => {
    for (const s of [
      "",
      "plain ascii </untrusted>",
      "ＦＵＬＬ　ｗｉｄｔｈ ﷺ ﬁ ①",
      "Tiếng Việt có dấu, 한국어 각 \u1100\u1161\u11a8",
      "<\u0338 a\u0323\u0301 e\u0301\u0301",
      `a${"\u0323\u0301".repeat(15)}`,
      `\u0301${"\u0300".repeat(29)}`,
    ]) {
      expect(nfkc(s), JSON.stringify(s)).toBe(s.normalize("NFKC"));
    }
  });

  test("puts a combining grapheme joiner after every 30 combining marks in a row", () => {
    expect(nfkc(`a${"\u0301".repeat(31)}`)).toBe(`\u00e1${"\u0301".repeat(29)}${CGJ}\u0301`);
    expect(nfkc("\u0301".repeat(61))).toBe(
      `${"\u0301".repeat(30)}${CGJ}${"\u0301".repeat(30)}${CGJ}\u0301`,
    );
    // A starter ends the run: two runs of 30 need no joiner.
    const two = `a${"\u0301".repeat(30)}b${"\u0301".repeat(30)}`;
    expect(nfkc(two)).toBe(two.normalize("NFKC"));
  });

  test("counts the marks a character decomposes to, as NFKC sees them", () => {
    // U+0344 is two marks; U+FF9E is a starter whose NFKD is the mark U+3099; U+00E9 ends in one.
    expect(nfkc(`a${"\u0344".repeat(16)}`)).toContain(CGJ);
    expect(nfkc(`a${"\u0344".repeat(15)}`)).not.toContain(CGJ);
    expect(nfkc(`\u30ab${"\uff9e".repeat(31)}`)).toContain(CGJ);
    expect(nfkc(`\u00e9${"\u0301".repeat(30)}`)).toContain(CGJ);
    expect(nfkc(`\u00e9${"\u0301".repeat(29)}`)).not.toContain(CGJ);
    // A spacing mark with no combining class (Devanagari aa) is a starter, as NFKC treats it.
    expect(nfkc("\u093e".repeat(40))).not.toContain(CGJ);
  });

  test("counts marks of the lowest and the highest combining class", () => {
    // U+0334 is of class 1, the lowest; U+0345 is the only mark of class 240, the highest.
    expect(nfkc(`a${"\u0334".repeat(31)}`)).toBe(`a${"\u0334".repeat(30)}${CGJ}\u0334`);
    expect(nfkc(`a${"\u0334".repeat(30)}`)).not.toContain(CGJ);
    expect(nfkc(`a${"\u0345".repeat(31)}`)).toBe(`a${"\u0345".repeat(30)}${CGJ}\u0345`);
    expect(nfkc(`a${"\u0345".repeat(30)}`)).not.toContain(CGJ);
  });

  test("counts every mark a character's decomposition ends in", () => {
    // U+1E09 (c with cedilla and acute) decomposes to c and two marks.
    expect(nfkc(`\u1e09${"\u0301".repeat(29)}`)).toBe(`\u1e09${"\u0301".repeat(28)}${CGJ}\u0301`);
    expect(nfkc(`\u1e09${"\u0301".repeat(28)}`)).not.toContain(CGJ);
  });

  test.each([
    ["marks that need reordering", `a${"\u0323\u0301".repeat(100_000)}`],
    ["decompositions to marks of mixed classes", "\uff9e\u0f73".repeat(70_000)],
    ["one mark", `a${"\u0301".repeat(200_000)}`],
    [
      "many different characters",
      Array.from({ length: 20_000 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join(""),
    ],
  ])(
    "runs in linear time on %s",
    (_, s) => {
      const start = performance.now();
      const out = nfkc(s);
      expect(performance.now() - start).toBeLessThan(budget(1500));
      expect(/[^\P{Mn}\u034f]{31}/u.test(out)).toBe(false);
      expect(out.replaceAll(CGJ, "").length).toBeLessThanOrEqual(s.length * 2);
    },
    120_000,
  );
});

describe("quoteLikes", () => {
  test('writes each quote mark other than " as a four-digit \\u escape', () => {
    expect(quoteLikes("«a» “b” ＂c＂ 「d」")).toBe(
      "\\u00aba\\u00bb \\u201cb\\u201d \\uff02c\\uff02 \\u300cd\\u300d",
    );
  });

  test("leaves the ASCII quote and letters outside ASCII as they are", () => {
    expect(quoteLikes('"é漢"')).toBe('"é漢"');
  });
});
