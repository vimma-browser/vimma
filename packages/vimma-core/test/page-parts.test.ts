// docs/specs/lean-page-reading.md, Design 1, 3 to 7 and 11: the parts of a page's extracted text
// an agent reads instead of the whole text (the overview, a section, a find, a range).
import { describe, expect, test } from "vitest";
import { LINEAR_GROWTH, budget, growth } from "./budget.ts";
import {
  PAGE_PARTS,
  pageFind,
  pageOutline,
  pageOverview,
  pageRange,
  pageSection,
  pageText,
} from "../src/agent/page-parts.mjs";

const PAGE = "https://en.wikipedia.org/wiki/Web_browser";

// As Firefox's extractor writes a readerable page: headings as plain lines, links as markdown,
// link text with its brackets and parentheses escaped.
const TEXT = [
  "Web browser",
  "A [web browser](https://en.wikipedia.org/wiki/Browser) is an application for the " +
    "[World Wide Web](https://en.wikipedia.org/wiki/WWW).[\\[1\\]](moz-nullprincipal:{0f3c}#cite_note-1)",
  "History",
  "The first web browser, WorldWideWeb, was written in 1990 by Tim Berners-Lee.",
  "Mosaic followed in 1993.",
  "Features",
  "Browsers display pages, follow links and keep bookmarks.",
  "Security",
  "Browsers are attacked through plug-ins.",
].join("\n");

const HEADINGS = [
  { level: 1, text: "Web browser" },
  { landmark: "nav", name: "Site" },
  { level: 2, text: "History" },
  { level: 3, text: "Early  browsers" }, // not in the text: Reader View dropped it
  { level: 2, text: "Features" },
  { level: 2, text: "Security" },
];

describe("page-parts", () => {
  test("links lose their URLs unless links is true; an in-page link gets the page's URL", () => {
    const plain = pageText(TEXT, { page: PAGE });
    expect(plain).toContain("A web browser is an application for the World Wide Web.[1]");
    expect(plain).not.toContain("](");
    expect(plain).not.toContain("https://");

    const linked = pageText(TEXT, { links: true, page: `${PAGE}#History` });
    expect(linked).toContain("[web browser](https://en.wikipedia.org/wiki/Browser)");
    expect(linked).toContain(`[\\[1\\]](${PAGE}#cite_note-1)`);
    expect(linked).not.toContain("moz-nullprincipal");

    // An image is its alt text; a link nested in another one's text loses its URL too.
    expect(
      pageText(
        "![Logo](https://a.example/l.png) and [\\[a\\]\\(https://b.example/\\)](https://c.example/)",
      ),
    ).toBe("Logo and a");
    // A target may hold white space, as a javascript: or mailto: URL keeps it.
    expect(pageText("[x](javascript:void 0) and [y](mailto:a@b.example?subject=a b)")).toBe(
      "x and y",
    );
    // Brackets of the page's prose that are no link stay as they are.
    expect(pageText("a [note] (see) and ](x) b")).toBe("a [note] (see) and ](x) b");
    expect(pageText(`[${"a".repeat(5)}${"](x)".repeat(3)}`)).toBe(`aaaaa${"](x)".repeat(2)}`);
  });

  // growth() rather than a wall-clock budget (budget.ts): a search back for a link's `[` that
  // read the text again for each target would make these quadratic.
  test(
    "links lose their URLs in linear time, whatever brackets the page writes",
    () => {
      for (const make of [
        (n: number) => `[${"a".repeat(n)}${"](x)".repeat(n)}`,
        (n: number) => `${"a".repeat(n)}${"](x)".repeat(n)}`,
        (n: number) => "[a](x) ".repeat(n),
      ]) {
        const g = growth((size) => {
          const input = make(size);
          const start = performance.now();
          pageText(input);
          return performance.now() - start;
        }, 160_000);
        expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(60_000),
  );

  // growth() as above: a find that compared each window with every match of every word, or that
  // searched a line again for each window, would make these quadratic.
  test(
    "find runs in linear time, whatever the page and the words",
    () => {
      for (const [make, words] of [
        [(n: number) => `${"a".repeat(n)}${" ".repeat(1000)}${"b".repeat(n)}`, "a b"],
        [
          (n: number) => "a".repeat(n),
          Array.from({ length: 100 }, (_, i) => "a".repeat(i + 1)).join(" "),
        ],
        [(n: number) => "a b\n".repeat(n / 4), "a b c"],
      ] as const) {
        const g = growth((size) => {
          const input = make(size);
          const start = performance.now();
          pageFind(input, [], words);
          return performance.now() - start;
        }, 160_000);
        expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(60_000),
  );

  test("the outline numbers h1 to h3, and h4 only when there are fewer than five sections", () => {
    const few = pageOutline([
      { level: 2, text: "One" },
      { level: 4, text: "One a" },
      { level: 3, text: "Two" },
      { level: 5, text: "Never" },
    ]);
    expect(few.entries).toEqual([
      { n: 1, level: 2, heading: "One" },
      { n: 2, level: 4, heading: "One a" },
      { n: 3, level: 3, heading: "Two" },
    ]);
    const many = pageOutline([
      ...["A", "B", "C", "D", "E"].map((text) => ({ level: 2, text })),
      { level: 4, text: "Deep" },
      { landmark: "main" },
    ]);
    expect(many.entries.map((e) => ("n" in e ? e.heading : e.landmark))).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
      "main",
    ]);
    const capped = pageOutline(
      Array.from({ length: 111 }, (_, i) => ({ level: 3, text: `Item ${i}` })),
    );
    expect(capped.entries).toHaveLength(PAGE_PARTS.outline);
    expect(PAGE_PARTS.outline).toBe(50);
    expect(capped.more).toBe(61);
    // What the browser could only send by mistake is left out: a level that is no h1 to h4, a
    // heading without text, a landmark of another role.
    expect(
      pageOutline([
        { level: 2.5, text: "Half" },
        { level: 2, text: " " },
        { level: 0, text: "Zero" },
        { landmark: "banner" },
      ] as never).entries,
    ).toEqual([]);
  });

  test("the overview holds the outline, the forms, the counts and at most 1500 characters of opening text", () => {
    const forms = [
      {
        method: "GET",
        action: "https://en.wikipedia.org/w/index.php",
        fields: [{ type: "search", caption: "Search  Wikipedia", value: "typed by the user" }],
      },
      { fields: Array.from({ length: 40 }, (_, i) => ({ type: "text", caption: `Field ${i}` })) },
    ];
    const o = pageOverview({
      text: TEXT,
      outline: HEADINGS,
      forms,
      counts: { links: 1096, buttons: 12, fields: 41 },
    });
    expect(o.outline).toEqual([
      { n: 1, level: 1, heading: "Web browser", length: 71 },
      { landmark: "nav", name: "Site" },
      { n: 2, level: 2, heading: "History", length: 110 },
      { n: 3, level: 3, heading: "Early browsers", length: 0 },
      { n: 4, level: 2, heading: "Features", length: 66 },
      { n: 5, level: 2, heading: "Security", length: 48 },
    ]);
    expect(o.outline_more).toBe(0);
    expect(o.forms[0]).toEqual({
      method: "get",
      host: "en.wikipedia.org",
      fields: [{ type: "search", caption: "Search Wikipedia" }],
    });
    expect(o.forms[1]).toEqual({
      method: null,
      host: null,
      fields: Array.from({ length: 31 }, (_, i) => ({ type: "text", caption: `Field ${i}` })),
    });
    expect(o.fields_more).toBe(9);
    expect(o.forms_more).toBe(0);
    // Forms past the fields' room are counted, not listed: thousands of empty forms stay small.
    const empty = pageOverview({
      text: "",
      outline: [],
      forms: [...forms, ...Array.from({ length: 10000 }, () => ({ fields: [] }))],
      counts: {},
    });
    expect(empty.forms).toHaveLength(2);
    expect(empty.forms_more).toBe(10000);
    const blank = pageOverview({
      text: "",
      outline: [],
      forms: Array.from({ length: 10000 }, () => ({ fields: [] })),
      counts: {},
    });
    expect(blank.forms).toHaveLength(PAGE_PARTS.forms);
    expect(blank.forms_more).toBe(10000 - PAGE_PARTS.forms);
    expect(JSON.stringify(o)).not.toContain("typed by the user");
    expect(o.counts).toEqual({ links: 1096, buttons: 12, fields: 41 });
    expect(o.opening).toBe(pageText(TEXT));
    expect(o.opening).not.toContain("https://");
    expect(o.cut).toBe(false);
    expect(o.length).toBe(pageText(TEXT).length);

    // A long text is cut at a sentence or line end within 1,500 characters, or max_chars.
    const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} of the page.`).join(
      " ",
    );
    const cut = pageOverview({ text: long, outline: [], forms: [], counts: {} });
    expect(cut.opening.length).toBeLessThanOrEqual(PAGE_PARTS.opening);
    expect(PAGE_PARTS.opening).toBe(1500);
    expect(cut.opening.length).toBeGreaterThan(1400);
    expect(cut.opening.endsWith("of the page.")).toBe(true);
    expect(cut.cut).toBe(true);
    const small = pageOverview({ text: long, outline: [], forms: [], counts: {}, maxChars: 100 });
    expect(small.opening).toBe(
      "Sentence number 0 of the page. Sentence number 1 of the page. Sentence number 2 of the page.",
    );
    expect(small.counts).toEqual({ links: 0, buttons: 0, fields: 0 });
  });

  test("a section is the text between its heading and the next one; a heading not in the text gives an empty section", () => {
    const history = pageSection(TEXT, HEADINGS, 2);
    expect(history).toEqual({
      n: 2,
      heading: "History",
      offset: pageText(TEXT).indexOf("History"),
      length: 110,
      text:
        "History\nThe first web browser, WorldWideWeb, was written in 1990 by Tim Berners-Lee.\n" +
        "Mosaic followed in 1993.\n",
      truncated: false,
      next: 3,
    });
    expect(pageSection(TEXT, HEADINGS, 3)).toMatchObject({ length: 0, text: "", next: 4 });
    expect(pageSection(TEXT, HEADINGS, 5)).toMatchObject({ heading: "Security", next: null });
    expect(pageSection(TEXT, HEADINGS, 6)).toBeNull();
    expect(pageSection(TEXT, HEADINGS, 2, { maxChars: 10 })).toMatchObject({
      text: "History\nTh",
      truncated: true,
      length: 110,
    });
    // A heading that is a link is still found; with links, the section keeps the URL.
    const linked = "Intro\n[Specs](https://a.example/s)\nThe specs.";
    const head = [{ level: 2, text: "Specs" }];
    expect(pageSection(linked, head, 1)?.text).toBe("Specs\nThe specs.");
    expect(pageSection(linked, head, 1, { links: true })?.text).toBe(
      "[Specs](https://a.example/s)\nThe specs.",
    );
  });

  test("find returns at most 10 passages of at most 400 characters that hold every word", () => {
    const found = pageFind(TEXT, HEADINGS, "BROWSER 1990");
    expect(found).toEqual({
      passages: [
        {
          section: 2,
          offset: pageText(TEXT).indexOf("The first"),
          text: "The first web browser, WorldWideWeb, was written in 1990 by Tim Berners-Lee.",
        },
      ],
      more: false,
    });
    // Before the first heading a passage has no section.
    expect(pageFind(`Lead text.\n${TEXT}`, HEADINGS, "lead").passages[0]?.section).toBeNull();
    expect(pageFind(TEXT, HEADINGS, "browser nothing").passages).toEqual([]);

    const many = Array.from({ length: 30 }, (_, i) => `Line ${i} names oat drink.`).join("\n");
    const lots = pageFind(many, [], "oat drink");
    expect(lots.passages).toHaveLength(PAGE_PARTS.passages);
    expect(PAGE_PARTS.passages).toBe(10);
    expect(lots.more).toBe(true);

    // A long paragraph gives windows of at most 400 characters around the words.
    const filler = "word ".repeat(200);
    const para = `${filler}the price is 4.99 euros ${filler}price again 5 euros ${filler}`;
    const windows = pageFind(para, [], "price euros");
    expect(windows.passages).toHaveLength(2);
    for (const p of windows.passages) {
      expect(p.text.length).toBeLessThanOrEqual(PAGE_PARTS.passage);
      expect(p.text).toMatch(/price.*euros/);
      expect(para.slice(p.offset, p.offset + p.text.length)).toBe(p.text);
    }
    expect(PAGE_PARTS.passage).toBe(400);
  });

  test("a range says which characters it holds and the next offset", () => {
    const text = "abcdefghij".repeat(10);
    expect(pageRange(text, { offset: 20, maxChars: 30 })).toEqual({
      text: text.slice(20, 50),
      from: 20,
      to: 50,
      total: 100,
      next: 50,
    });
    expect(pageRange(text, { offset: 90, maxChars: 30 })).toMatchObject({
      from: 90,
      to: 100,
      next: null,
    });
    expect(pageRange(text, { offset: 500, maxChars: 30 })).toMatchObject({
      text: "",
      from: 100,
      to: 100,
      next: null,
    });
    // A range never splits a character made of two UTF-16 units.
    expect(pageRange("a😀b", { offset: 0, maxChars: 2 })).toMatchObject({
      text: "a",
      to: 1,
      next: 1,
    });
    // Offsets count the text as the range writes it: links as text unless links is true.
    expect(pageRange("[a](https://x.example/) b", { offset: 0, maxChars: 3 }).text).toBe("a b");
  });
});
