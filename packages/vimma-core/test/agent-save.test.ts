// A file Vimma's own agent writes, `vimma_save` (docs/specs/agent-export.md, behaviours 6 to 12,
// decisions 5 to 9 and 15 to 17): the name's rules, the text Vimma writes from the agent's
// content (CSV and TSV from rows, JSON from a value), the checks before the question, and the
// words of the question's values and the tool's result line.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import {
  MAX_SAVE_NAME,
  SAVE_EXTENSIONS,
  SAVE_MAX_CHARS,
  SAVE_RATE,
  SAVES_PER_CONNECTION,
  SaveError,
  csvText,
  prepareSave,
  saveCandidate,
  saveNameProblem,
  saveResultLine,
  saveWhat,
  tsvText,
  xmlProblem,
} from "../src/agent/agent-save.ts";

const MAX: number = SAVE_MAX_CHARS.default;
const prep = (name: string, content: unknown, maxChars = MAX) =>
  prepareSave(name, content, { maxChars });
const refusal = (name: string, content: unknown, maxChars = MAX) => {
  try {
    prep(name, content, maxChars);
  } catch (e) {
    if (e instanceof SaveError) return e.message;
    throw e;
  }
  return null;
};

describe("a save's name", () => {
  test("a save's name is a base name with one of the seven extensions", () => {
    expect(SAVE_EXTENSIONS).toEqual([".csv", ".tsv", ".json", ".yaml", ".xml", ".md", ".txt"]);
    for (const ext of SAVE_EXTENSIONS) expect(saveNameProblem(`prices${ext}`)).toBeNull();
    expect(saveNameProblem("weekly prices (Lidl).csv")).toBeNull();
    expect(saveNameProblem("hinnat-äö.md")).toBeNull();
    for (const bad of ["prices.html", "prices.svg", "prices", "prices.csv.exe", "prices.CSV"]) {
      expect(saveNameProblem(bad)).toBe(
        "name must end in .csv, .tsv, .json, .yaml, .xml, .md or .txt",
      );
    }
  });

  test("a name with a separator, a leading dot or a control character is refused", () => {
    expect(saveNameProblem("../prices.csv")).toMatch(/no path separator/);
    expect(saveNameProblem("a/prices.csv")).toMatch(/no path separator/);
    expect(saveNameProblem("a\\prices.csv")).toMatch(/no path separator/);
    expect(saveNameProblem(".bashrc.txt")).toMatch(/must not start with a dot/);
    expect(saveNameProblem(".csv")).toMatch(/must not start with a dot/);
    expect(saveNameProblem("a\nb.csv")).toMatch(/control character/);
    expect(saveNameProblem("a\u0000b.csv")).toMatch(/control character/);
    expect(saveNameProblem("a\u009bb.csv")).toMatch(/control character/);
    // A bidi control could make "x\u202Eexe.csv" read as "xvsc.exe" in a file manager.
    expect(saveNameProblem("x\u202Eexe.csv")).toMatch(/control character/);
    expect(saveNameProblem("x\u2066a.csv")).toMatch(/control character/);
    expect(saveNameProblem(`${"a".repeat(MAX_SAVE_NAME - 4)}.csv`)).toBeNull();
    expect(saveNameProblem(`${"a".repeat(MAX_SAVE_NAME - 3)}.csv`)).toMatch(/at most 100/);
    expect(saveNameProblem("")).not.toBeNull();
    expect(saveNameProblem(42)).not.toBeNull();
  });

  test("a name in use gets (1), (2) and so on before its extension", () => {
    expect(saveCandidate("prices.csv", 0)).toBe("prices.csv");
    expect(saveCandidate("prices.csv", 1)).toBe("prices (1).csv");
    expect(saveCandidate("prices.csv", 12)).toBe("prices (12).csv");
    expect(saveCandidate("a.b.md", 2)).toBe("a.b (2).md");
  });

  test("fuzz: a file name never leaves the folder", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 120 }), fc.nat(9999), (raw, n) => {
        const name = `${raw}.txt`;
        if (saveNameProblem(name) !== null) return;
        const used = saveCandidate(name, n);
        expect(used).not.toMatch(/[/\\]/);
        expect(used.startsWith(".")).toBe(false);
        expect(used).not.toBe("..");
        expect(used.endsWith(".txt")).toBe(true);
      }),
    );
  });
});

describe("csv", () => {
  test("csv rows are quoted per RFC 4180 with CRLF", () => {
    expect(
      csvText([
        ["item", "price", "note"],
        ["oat drink", 1.39, 'says "new"'],
        ["bread, rye", 2, "two\nlines"],
        [true, null, ""],
      ]),
    ).toBe(
      '"item","price","note"\r\n"oat drink",1.39,"says ""new"""\r\n"bread, rye",2,"two\nlines"\r\ntrue,,""\r\n',
    );
  });

  test("a string cell that starts a formula gets a quote, a number does not", () => {
    expect(csvText([["=SUM(A1:A2)", "+1", "-5", "@cmd", "\tx", "\rx", -5, "a=b"]])).toBe(
      `"'=SUM(A1:A2)","'+1","'-5","'@cmd","'\tx","'\rx",-5,"a=b"\r\n`,
    );
    // OWASP's "CSV Injection" page (read 2026-11-29) adds the line feed and full-width forms.
    expect(csvText([["\nx", "＝1", "＋1", "－1", "＠x"]])).toBe(
      `"'\nx","'＝1","'＋1","'－1","'＠x"\r\n`,
    );
  });

  test("csv from objects takes the first object's keys as its header", () => {
    expect(
      csvText([{ item: "milk", price: 1.09 }, { item: "=1+1", price: 0.5 }, { price: 2 }]),
    ).toBe('"item","price"\r\n"milk",1.09\r\n"\'=1+1",0.5\r\n,2\r\n');
  });

  test("a later object with a key the first lacks is refused, so no value is dropped", () => {
    expect(() => csvText([{ a: 1 }, { a: 2, b: 3 }])).toThrow(SaveError);
    expect(() => csvText([{ a: 1 }, { a: 2, b: 3 }])).toThrow(/row 2 has a key "b"/);
  });

  test("rows must be arrays of scalars or objects of scalars, of one kind", () => {
    expect(refusal("a.csv", "a,b\n1,2")).toMatch(/content for \.csv must be an array of rows/);
    expect(refusal("a.csv", [])).toMatch(/at least one row/);
    expect(refusal("a.csv", [["a", ["nested"]]])).toMatch(/scalars/);
    expect(refusal("a.csv", [{ a: { b: 1 } }])).toMatch(/scalars/);
    expect(refusal("a.csv", [["a"], { a: 1 }])).toMatch(/all arrays or all objects/);
  });

  test("fuzz: a csv cell never starts with a formula character unquoted", async () => {
    const formula = /^[=+\-@\t\r\n＝＋－＠]/;
    await fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.constantFrom("=1", "+1", "-1", "@x", "\tx", "＝1")),
        (raw) => {
          // Control characters other than tab, CR and LF are refused before a cell is written.
          // eslint-disable-next-line no-control-regex -- the control characters are what it removes
          const cell = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
          const written = csvText([[cell]]).slice(0, -2);
          // A quoted cell's text starts after its opening quote.
          const text = written.startsWith('"') ? written.slice(1) : written;
          expect(text).not.toMatch(formula);
        },
      ),
    );
  });
});

describe("tsv", () => {
  test("tsv rows are joined by tabs, and a cell with a tab or a line break is refused and names csv", () => {
    expect(
      tsvText([
        ["item", "price"],
        ["oat drink", 1.39],
        ['a "quoted" one', null],
      ]),
    ).toBe('item\tprice\noat drink\t1.39\na "quoted" one\t\n');
    for (const cell of ["a\tb", "a\nb", "a\rb"]) {
      expect(() => tsvText([[cell]])).toThrow(/use \.csv, which can quote it/);
    }
    expect(() => tsvText([{ "a\tb": 1 }])).toThrow(/use \.csv/);
  });

  test("a string tsv cell that starts a formula gets a quote", () => {
    expect(tsvText([["=1+1", "+1", "-5", "@x", -5]])).toBe("'=1+1\t'+1\t'-5\t'@x\t-5\n");
    expect(tsvText([["＝1", "＠x"]])).toBe("'＝1\t'＠x\n");
  });
});

describe("xml", () => {
  test("xml with a doctype, a processing instruction, or an xhtml, svg, xslt or xinclude namespace is refused, in any case and inside comments", () => {
    const refused = [
      '<!DOCTYPE r [<!ENTITY a "aaa">]><r>&a;</r>',
      "<r><!-- <!doctype x> --></r>",
      '<!ENTITY a "x">',
      '<?xml-stylesheet type="text/xsl" href="x.xsl"?><r/>',
      '<?xml version="1.0"?><r><?php echo 1 ?></r>',
      "<r><![CDATA[ <?xml-stylesheet href='x'?> ]]></r>",
      ' <?xml version="1.0"?><r/>',
      '<html xmlns="http://www.w3.org/1999/xhtml"><script>1</script></html>',
      '<r><s:svg xmlns:s="http://www.w3.org/2000/svg"/></r>',
      '<r xmlns:x="http://www.w3.org/1999/XSL/Transform"/>',
      '<r xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="/etc/passwd"/></r>',
      "<R XMLNS='HTTP://WWW.W3.ORG/1999/XHTML'/>",
      "<r><!-- http://www.w3.org/2000/svg --></r>",
    ];
    for (const text of refused) expect(xmlProblem(text), text).not.toBeNull();
    expect(
      xmlProblem('<?xml version="1.0" encoding="UTF-8"?>\n<prices><p n="milk">1.09</p></prices>\n'),
    ).toBeNull();
    expect(xmlProblem('<r xmlns="urn:example:prices"><p/></r>')).toBeNull();
  });

  test("xml with an ampersand in a namespace value is refused", () => {
    expect(xmlProblem('<r xmlns="http://www.w3.org/1999/&#120;html"/>')).not.toBeNull();
    expect(xmlProblem("<r xmlns:a = 'urn:&amp;'/>")).not.toBeNull();
    expect(xmlProblem("<r a='x &amp; y'/>")).toBeNull();
  });

  test("a refused xml text is a tool error before anything is asked", () => {
    expect(refusal("a.xml", "<!DOCTYPE r><r/>")).toMatch(/document type declaration/);
    expect(refusal("a.xml", { r: 1 })).toMatch(/content for \.xml must be a string/);
  });
});

describe("the text", () => {
  test("text with a NUL or a control character is refused", () => {
    expect(refusal("a.txt", "a\u0000b")).toMatch(/NUL or a control character/);
    expect(refusal("a.md", "a\u0007b")).toMatch(/NUL or a control character/);
    expect(refusal("a.md", "a\u009bb")).toMatch(/NUL or a control character/);
    expect(refusal("a.json", { a: "x\u0001" })).toMatch(/NUL or a control character/);
    expect(refusal("a.json", { "x\u0001": 1 })).toMatch(/NUL or a control character/);
    expect(refusal("a.csv", [["x\u0000"]])).toMatch(/NUL or a control character/);
    expect(refusal("a.txt", "tab\tline\ncr\r\n")).toBeNull();
  });

  test("text that is not valid Unicode is refused", () => {
    expect(refusal("a.txt", "a\ud800b")).toMatch(/valid Unicode/);
    expect(refusal("a.txt", "a\udc00")).toMatch(/valid Unicode/);
    expect(refusal("a.txt", "a😀b")).toBeNull();
  });

  test("text over save_max_chars is refused, counted in the text Vimma writes", () => {
    expect(SAVE_MAX_CHARS).toEqual({ default: 500_000, min: 1000, max: 5_000_000 });
    expect(refusal("a.txt", "x".repeat(1000), 1000)).toBeNull();
    expect(refusal("a.txt", "x".repeat(1001), 1000)).toBe(
      "the file would hold 1,001 characters, more than [mcp] save_max_chars allows (1,000)",
    );
    // Serialised JSON is counted, not the value's own length.
    expect(refusal("a.json", ["x".repeat(995)], 1000)).toMatch(/more than \[mcp\] save_max_chars/);
    // A character outside the BMP counts once.
    expect(refusal("a.txt", "😀".repeat(1000), 1000)).toBeNull();
  });

  test("the content's kind follows the extension, and the error names the allowed types", () => {
    expect(refusal("a.md", ["x"])).toBe(
      "content for .md must be a string (.csv and .tsv take an array of rows, .json any JSON value, .yaml, .xml, .md and .txt a string)",
    );
    expect(refusal("a.json", undefined)).toMatch(/content for \.json must be a JSON value/);
  });

  test("yaml has no check beyond the text's", () => {
    expect(refusal("a.yaml", "a: !!python/object:os.system x\nb: &x [1]\nc: *x\n")).toBeNull();
  });
});

describe("what is written and said", () => {
  test("each type's text, MIME type, and rows or lines", () => {
    const csv = prep("prices.csv", [
      { item: "milk", price: 1.09 },
      { item: "bread", price: 2 },
    ]);
    expect(csv).toEqual({
      name: "prices.csv",
      ext: "csv",
      type: "text/csv",
      text: '"item","price"\r\n"milk",1.09\r\n"bread",2\r\n',
      rows: 2,
      lines: 3,
      bytes: 40,
    });
    const json = prep("a.json", { a: [1, "ä"] });
    expect(json.text).toBe('{\n  "a": [\n    1,\n    "ä"\n  ]\n}\n');
    expect(json).toMatchObject({ type: "application/json", rows: null, lines: 6, bytes: 33 });
    expect(prep("a.tsv", [["a", 1]])).toMatchObject({ type: "text/tab-separated-values", rows: 1 });
    expect(prep("a.yaml", "a: 1\n")).toMatchObject({ type: "application/yaml", lines: 1 });
    expect(prep("a.xml", "<r/>")).toMatchObject({ type: "application/xml", lines: 1 });
    expect(prep("a.md", "# h\n\ntext")).toMatchObject({ type: "text/markdown", lines: 3 });
    expect(prep("a.txt", "")).toMatchObject({ type: "text/plain", lines: 0, bytes: 0 });
  });

  test("the question's values: name, type, size, rows or lines and folder; never the text in its detail", () => {
    const p = prep("prices.csv", [["a", 1]]);
    const what = saveWhat(p, { name: "prices (1).csv", dir: "~/Downloads/vimma-agent" });
    expect(what).toEqual({
      name: "prices (1).csv",
      type: "text/csv",
      ext: "csv",
      size: 7,
      rows: 1,
      lines: 1,
      dir: "~/Downloads/vimma-agent",
      whole: '"a",1\r\n',
      detail: '"prices (1).csv" text/csv 7 B, 1 row',
    });
  });

  test("the result line names the file Vimma used", () => {
    expect(
      saveResultLine({
        name: "prices.csv",
        rows: 38,
        lines: 39,
        bytes: 4200,
        dir: "~/Downloads/vimma-agent",
      }),
    ).toBe("saved prices.csv (38 rows, 4.2 kB) to ~/Downloads/vimma-agent");
    expect(saveResultLine({ name: "notes.md", rows: null, lines: 1, bytes: 12, dir: "~/x" })).toBe(
      "saved notes.md (1 line, 12 B) to ~/x",
    );
  });

  test("more than 5 saves a minute or 50 on one connection", () => {
    expect(SAVE_RATE).toEqual({ max: 5, ms: 60_000 });
    expect(SAVES_PER_CONNECTION).toBe(50);
  });
});

// The separate review's findings (docs/security/12-agents-mcp.md M75).
describe("what the review found", () => {
  test("every csv string cell is quoted, so a spreadsheet that splits on ; or tab keeps it whole", () => {
    expect(csvText([["x;=cmd|' /C calc'!A0", "a\t=1+1", "plain", 3, true, null]])).toBe(
      `"x;=cmd|' /C calc'!A0","a\t=1+1","plain",3,true,\r\n`,
    );
  });

  test("a tsv cell that starts with a quote gets a ' too, as a spreadsheet strips the quotes", () => {
    expect(tsvText([['"=HYPERLINK(1)"', 'a"b']])).toBe(`'"=HYPERLINK(1)"\ta"b\n`);
  });

  test("a name too long in UTF-8 bytes for a file system is refused before anything is asked", () => {
    expect(saveNameProblem(`${"😀".repeat(50)}.csv`)).toMatch(/at most 200 bytes/);
    expect(saveNameProblem(`${"ä".repeat(96)}.md`)).toBeNull();
  });

  test("a name with an invisible or deceptive character, other whitespace, a leading dash or space is refused", () => {
    for (const bad of [
      "a\u200bb.csv",
      "a b.csv",
      "a⁠b.csv",
      "a﻿b.csv",
      "a­b.csv",
      "a　b.csv",
      "a b.csv",
      "-rf.txt",
      " a.txt",
      "a .txt",
    ]) {
      expect(saveNameProblem(bad), JSON.stringify(bad)).not.toBeNull();
    }
    expect(saveNameProblem("weekly prices.csv")).toBeNull();
  });

  test("deep or huge json is refused before it is serialised, and a number that is not finite too", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(refusal("a.json", deep)).toMatch(/nested deeper than 64/);
    let wide: unknown = "x";
    for (let i = 0; i < 60; i++) wide = [wide, wide];
    expect(refusal("a.json", wide, 5_000_000)).toMatch(/save_max_chars/);
    expect(refusal("a.json", { a: Infinity })).toMatch(/finite/);
    expect(refusal("a.csv", [[Number.NaN]])).toMatch(/finite/);
  });

  test("xml with an encoding other than UTF-8 is refused, since Vimma writes UTF-8", () => {
    expect(xmlProblem('<?xml version="1.0" encoding="UTF-7"?><r>+ADw-</r>')).toMatch(/UTF-8/);
    expect(xmlProblem("<?xml version='1.0' encoding='utf-8'?><r/>")).toBeNull();
    expect(xmlProblem('<?xml version="1.0"?><r/>')).toBeNull();
  });
});

describe("what the review's second look found", () => {
  test("a table's size is not measured as json's indent: a table that fits is saved", () => {
    const rows = Array.from({ length: 200 }, () => [null, null, null]);
    expect(refusal("a.csv", rows, 1000)).toBeNull();
    expect(refusal("a.tsv", rows, 1000)).toBeNull();
  });
});
