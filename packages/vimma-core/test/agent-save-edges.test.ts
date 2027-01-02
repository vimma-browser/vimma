// Edges of `vimma_save` that the weekly mutation run (#1693) found unpinned: the exact words of
// each refusal, characters outside the BMP counted once, a name of exactly the byte limit, the
// XML declaration's encoding and namespaces, the depth and size bounds checked before a value is
// serialised, and the words of a question's size. docs/specs/agent-export.md behaviours 6 to
// 11; the main suite is agent-save.test.ts.
import { describe, expect, test } from "vitest";
import {
  MAX_DEPTH,
  MAX_SAVE_NAME,
  SaveError,
  csvText,
  prepareSave,
  saveMeasure,
  saveNameProblem,
  saveResultLine,
  tsvText,
  xmlProblem,
} from "../src/agent/agent-save.ts";

/** The SaveError `fn` throws: its class and its whole message. */
function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof SaveError)) throw e;
    return e.message;
  }
  throw new Error("no refusal");
}

const LIMIT = "[mcp] save_max_chars allows";
const KINDS =
  "(.csv and .tsv take an array of rows, .json any JSON value, .yaml, .xml, .md and .txt a string)";

describe("vimma_save, edges", () => {
  test("each name refusal says what is wrong", () => {
    expect(saveNameProblem("")).toBe("name must be a file name");
    expect(saveNameProblem("Stryker was here!")).toBe(
      "name must end in .csv, .tsv, .json, .yaml, .xml, .md or .txt",
    );
    expect(saveNameProblem("-x.csv")).toBe("name must not start with a dash");
    expect(saveNameProblem("a\uD800.csv")).toBe("name must be valid Unicode");
    expect(saveNameProblem("a  b.csv")).toBe(
      "name must not start with a space, hold two in a row or end in one before its extension",
    );
    // A space before a dot that is not the extension's is fine.
    expect(saveNameProblem("a .b.csv")).toBeNull();
    // Exactly 200 bytes of UTF-8 is a name; one more is not.
    const name = `a${"€".repeat(65)}.csv`;
    expect(name.length).toBeLessThanOrEqual(MAX_SAVE_NAME);
    expect(new TextEncoder().encode(name)).toHaveLength(200);
    expect(saveNameProblem(name)).toBeNull();
    expect(saveNameProblem(`a${name}`)).toBe("name must be at most 200 bytes in UTF-8");
    expect(refusal(() => prepareSave("../x.csv", [[1]], { maxChars: 1000 }))).toBe(
      "name must be a file name, with no path separator",
    );
  });

  test("a character outside the BMP counts once, whichever surrogates make it", () => {
    // U+10000 (D800 DC00), U+1F7FF (D83D DFFF) and U+10FC00 (DBFF DC00).
    const text = "\u{10000}\u{1F7FF}\u{10FC00}";
    expect(prepareSave("a.txt", text, { maxChars: 3 }).text).toBe(text);
    expect(refusal(() => prepareSave("a.txt", text, { maxChars: 2 }))).toBe(
      `the file would hold 3 characters, more than ${LIMIT} (2)`,
    );
  });

  test("table rows are refused with the reason, and a null cell is empty", () => {
    expect(refusal(() => csvText("x"))).toBe(
      `content for a table must be an array of rows ${KINDS}`,
    );
    expect(refusal(() => csvText(["a", "b"]))).toBe("rows must be all arrays or all objects");
    const key = "k".repeat(50);
    expect(refusal(() => csvText([{ a: 1 }, { a: 2, [key]: 3 }]))).toBe(
      `row 2 has a key "${"k".repeat(40)}" that the first row lacks: the first object's keys are ` +
        "the columns",
    );
    expect(csvText([[null, 1]])).toBe(",1\r\n");
    expect(tsvText([[null, 1]])).toBe("\t1\n");
    expect(prepareSave("a.tsv", [["x", 1]], { maxChars: 1000 }).text).toBe("x\t1\n");
  });

  test("an XML declaration names UTF-8 or no encoding, and only at the start is it one", () => {
    expect(xmlProblem('<?xml version="1.0" encoding = "UTF8"?><r/>')).toBeNull();
    expect(xmlProblem("<?xml version='1.0'?><encoding>x</encoding>")).toBeNull();
    expect(xmlProblem("<a/><?xml version='1.0' encoding='utf-16'?>")).toBe(
      "an .xml file must not hold a processing instruction other than the XML declaration at its start",
    );
    expect(xmlProblem("<r xmlns='http://www.w3.org/2000/svg'/>")).toBe(
      "an .xml file must not name the XHTML, SVG, XSLT or XInclude namespace",
    );
    for (const ns of ["<r xmlns:ab='a&amp;b'/>", "<r xmlns='a &amp;b'/>"]) {
      expect(xmlProblem(ns)).toBe("an .xml namespace's value must not hold &");
    }
    // Other types are not read as XML.
    expect(prepareSave("a.txt", "<!DOCTYPE html>", { maxChars: 1000 }).text).toBe(
      "<!DOCTYPE html>",
    );
  });

  test("a value's size and depth are bounded before it is written", () => {
    const opts = { maxChars: 50 };
    // Strings and keys count as the lower bound of the text; past it, "at least".
    expect(refusal(() => prepareSave("a.json", "x".repeat(100), opts))).toBe(
      `the file would hold at least 100 characters, more than ${LIMIT} (50)`,
    );
    expect(refusal(() => prepareSave("a.json", { ["k".repeat(100)]: 1 }, opts))).toBe(
      `the file would hold at least 100 characters, more than ${LIMIT} (50)`,
    );
    // A lower bound of exactly the cap passes to the text's own count.
    expect(refusal(() => prepareSave("a.csv", [["ab"]], { maxChars: 2 }))).toBe(
      `the file would hold 6 characters, more than ${LIMIT} (2)`,
    );
    expect(refusal(() => prepareSave("a.csv", [["ab"]], { maxChars: 1, limit: "x allows" }))).toBe(
      "the file would hold at least 2 characters, more than x allows (1)",
    );
    // MAX_DEPTH levels of arrays or objects, and no more.
    const nest = (n: number, wrap: (v: unknown) => unknown) => {
      let v: unknown = 1;
      for (let i = 0; i < n; i++) v = wrap(v);
      return v;
    };
    const big = { maxChars: 100_000 };
    expect(
      prepareSave(
        "a.json",
        nest(MAX_DEPTH, (v) => [v]),
        big,
      ).ext,
    ).toBe("json");
    for (const wrap of [(v: unknown) => [v], (v: unknown) => ({ a: v })]) {
      expect(refusal(() => prepareSave("a.json", nest(MAX_DEPTH + 1, wrap), big))).toBe(
        `content must not be nested deeper than ${MAX_DEPTH}`,
      );
    }
  });

  test("a question's size says lines or rows, one or many", () => {
    expect(saveMeasure({ size: 10, lines: 3 })).toBe("10 B, 3 lines");
    expect(saveMeasure({ size: 10, lines: "3" })).toBe("10 B, 0 lines");
    expect(saveMeasure({ size: 10, rows: 1, lines: 2 })).toBe("10 B, 1 row");
    expect(saveMeasure({ lines: 1 })).toBe("unknown size, 1 line");
    const line = { name: "a.txt", rows: null, bytes: 5, dir: "~/Downloads" };
    expect(saveResultLine({ ...line, lines: 1 })).toBe("saved a.txt (1 line, 5 B) to ~/Downloads");
    expect(saveResultLine({ ...line, lines: 2 })).toBe("saved a.txt (2 lines, 5 B) to ~/Downloads");
  });

  test("a screenshot's size says pixels only when both sides are whole numbers of at least 1", () => {
    expect(saveMeasure({ size: 10, width: 1, height: 1 })).toBe("10 B, 1 x 1 pixels");
    expect(saveMeasure({ width: 2, height: 3 })).toBe("unknown size, 2 x 3 pixels");
    expect(saveMeasure({ size: 10, width: 0, height: 3 })).not.toContain("pixels");
    expect(saveMeasure({ size: 10, width: 1.5, height: 3 })).not.toContain("pixels");
    expect(saveMeasure({ size: 10, width: 2 })).not.toContain("pixels");
    expect(saveMeasure({ size: 10, height: 2 })).not.toContain("pixels");
  });
});
