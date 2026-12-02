// docs/specs/lean-page-reading.md, Design 1, 3 to 7 and 11: the parts of a page's extracted text
// an agent reads instead of the whole text (the overview, a section, a find, a range).
import { describe, expect, test } from "vitest";
import { INSTRUMENTED, LINEAR_GROWTH, allocated, budget, flat, growth } from "./budget.ts";
import {
  PAGE_PARTS,
  pageFind,
  pageOutline,
  pageOverview,
  pageRange,
  pageSection,
  pageText,
  parseOutlineReply,
  readPart,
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
          const input = flat(make(size));
          return () => pageText(input);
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
          const input = flat(make(size));
          return () => pageFind(input, [], words);
        }, 160_000);
        expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(60_000),
  );

  // growth() as above: trailing permalink marks stripped by an unanchored regex backtrack over
  // every run of marks inside a line, which makes a page of one long line of marks quadratic.
  const markLines = [
    (n: number) => `x${"§".repeat(n)}y`,
    (n: number) => `x${" #".repeat(n / 2)}y\nHeading`,
  ];
  test(
    "sections are found in linear time, whatever marks a line holds",
    () => {
      for (const make of markLines) {
        const g = growth((size) => {
          const input = flat(make(size));
          return () => pageSection(input, [{ level: 2, text: "Heading" }], 1);
        }, 160_000);
        expect(g.smallest, `${JSON.stringify(make(4))}: ${g.ratios}`).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(60_000),
  );
  // A line read as a heading (headingKey) makes no garbage per character. An array of its
  // characters, sliced and joined again, and its white space collapsed match by match made
  // 2.9 MB for a line of 160,000 `§` and 12.3 MB for `x # # …`. That overflowed V8's young
  // generation in the large runs of the test above alone, which took 10 to 14 times the small
  // runs' page faults, and read 20.2, 13.0, 12.8 on the macOS runner (#1870, budget.ts). Left out
  // under Stryker, whose coverage counters allocate at every statement.
  test(
    "a line of marks is read as a heading without garbage per mark",
    { skip: INSTRUMENTED },
    () => {
      const over = [...markLines, (n: number) => `x${"🔗".repeat(n / 2)}y`].flatMap((make) => {
        const input = flat(make(160_000));
        const read = () => pageSection(input, [{ level: 2, text: "Heading" }], 1);
        read();
        const bytes = allocated(read);
        return bytes < input.length ? [] : [`${JSON.stringify(make(4))}: ${bytes} bytes`];
      });
      expect(over).toEqual([]);
    },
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
    // A heading's permalink mark (Sphinx's ¶, a #) is no part of its words: the line is found
    // whether the page hid the mark from the heading's rendered text or not.
    const marked =
      "Intro\nBasic use[¶](https://docs.example/p#basic-use)\nImport it.\n# Notes #\nOne.";
    const marks = [
      { level: 2, text: "Basic use" },
      { level: 2, text: "Notes" },
    ];
    expect(pageSection(marked, marks, 1)?.text).toBe("Basic use¶\nImport it.\n");
    expect(pageSection(marked, marks, 2)?.text).toBe("# Notes #\nOne.");
    expect(pageSection(marked, [{ level: 2, text: "Basic use ¶" }], 1)?.length).toBeGreaterThan(0);
    expect(pageSection("a\n\nb", [{ level: 2, text: "¶" }], 1)?.length).toBe(0);
    // Marks past Latin-1 (🔗, ⚓) go too, and the words keep a mark between them. A heading and
    // its line are compared as NFC with their white space collapsed, a lone space included.
    const far = "Intro\n🔗 Setup ⚓🔗\nInstall it.\nCafe\u0301\tand\u00a0 tea\nTwo.\nA # B\nThree.";
    const farHeads = ["Setup", "Café and tea", "A # B"].map((text) => ({ level: 2, text }));
    expect(pageSection(far, farHeads, 1)?.text).toBe("🔗 Setup ⚓🔗\nInstall it.\n");
    expect(pageSection(far, farHeads, 2)?.text).toBe("Cafe\u0301\tand\u00a0 tea\nTwo.\n");
    expect(pageSection(far, farHeads, 3)?.text).toBe("A # B\nThree.");
    expect(pageSection(far, [{ level: 2, text: "A B" }], 1)?.length).toBe(0);
    // A heading's own punctuation inside its words stays: "C++" is not "C".
    expect(pageSection("C\nx\nC++\ny", [{ level: 2, text: "C++" }], 1)?.text).toBe("C++\ny");
    // A heading that is a link is still found; with links, the section keeps the URL.
    const linked = "Intro\n[Specs](https://a.example/s)\nThe specs.";
    const head = [{ level: 2, text: "Specs" }];
    expect(pageSection(linked, head, 1)?.text).toBe("Specs\nThe specs.");
    expect(pageSection(linked, head, 1, { links: true })?.text).toBe(
      "[Specs](https://a.example/s)\nThe specs.",
    );
  });

  // A heading Reader View dropped can still match a later line of the same words (on Wikipedia's
  // Web browser article, the h1 matched a chart caption); taking that line would leave every
  // heading between the two without a line, each section with length 0.
  test("a heading found only past the lines of later headings leaves its section empty, not the ones after it", () => {
    const wiki = [
      "A web browser is an application for the World Wide Web.",
      "Function",
      "A browser retrieves pages.",
      "History",
      "WorldWideWeb was written in 1990.",
      "Features",
      "Browsers keep bookmarks.",
      "Web browser",
      "Market share, 2025.",
    ].join("\n");
    const outline = [
      { level: 1, text: "Web browser" },
      { level: 2, text: "Function" },
      { level: 2, text: "History" },
      { level: 2, text: "Features" },
    ];
    expect(pageOverview({ text: wiki, outline, forms: [], counts: {} }).outline).toEqual([
      { n: 1, level: 1, heading: "Web browser", length: 0 },
      { n: 2, level: 2, heading: "Function", length: 36 },
      { n: 3, level: 2, heading: "History", length: 42 },
      { n: 4, level: 2, heading: "Features", length: 65 },
    ]);
    expect(pageSection(wiki, outline, 3)?.text).toBe(
      "History\nWorldWideWeb was written in 1990.\n",
    );
    expect(pageSection(wiki, outline, 4)?.text).toBe(
      "Features\nBrowsers keep bookmarks.\nWeb browser\nMarket share, 2025.",
    );

    // A heading text that recurs: the first "Notes" (a sidebar Reader View dropped) is left
    // empty, and the second, the article's own, gets the line.
    const notes = "Overview\nWhat it is.\nDetails\nHow it works.\nNotes\nSee also.";
    const recurring = [
      { level: 2, text: "Notes" },
      { level: 2, text: "Overview" },
      { level: 2, text: "Details" },
      { level: 2, text: "Notes" },
    ];
    expect(
      pageOverview({ text: notes, outline: recurring, forms: [], counts: {} }).outline.map((e) =>
        "length" in e ? e.length : null,
      ),
    ).toEqual([0, 21, 22, 15]);
    expect(pageSection(notes, recurring, 4)?.text).toBe("Notes\nSee also.");

    // A later heading's words on an earlier line too (a table of contents Reader View kept) do
    // not make a heading skip its own line: the later heading has its line after it as well.
    const contents = "Contents\nFeatures\nHistory\nBegun in 1990.\nFeatures\nBookmarks.";
    const both = [
      { level: 2, text: "History" },
      { level: 2, text: "Features" },
    ];
    expect(pageSection(contents, both, 1)?.text).toBe("History\nBegun in 1990.\n");
    expect(pageSection(contents, both, 2)?.text).toBe("Features\nBookmarks.");
    // A later heading's words alone on an earlier line (a share label) while its own heading
    // was dropped: taking History's line leaves only that one heading empty, as skipping
    // History would, so History keeps its line and its text.
    const share = "Share\nLead.\nHistory\nHist.\nUsage\nUse.\nLegacy\nOld.";
    expect(
      pageOverview({
        text: share,
        outline: ["History", "Share", "Usage", "Legacy"].map((text) => ({ level: 2, text })),
        forms: [],
        counts: {},
      }).outline.map((e) => ("length" in e ? e.length : null)),
    ).toEqual([14, 0, 11, 11]);
    // Only a whole line is a heading's: "Web" is not found in "Web browser".
    expect(pageSection(wiki, [{ level: 2, text: "Web" }], 1)?.length).toBe(0);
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

  test("the outline reply from the page is checked: unknown entries and fields are dropped", () => {
    const reply = parseOutlineReply({
      outline: [
        { level: 2, text: "History", extra: "dropped" },
        { level: 7, text: "Too deep" },
        { landmark: "form", name: "Search" },
        { landmark: "banner" },
        { level: 1, text: 5 },
        "junk",
      ],
      forms: [
        {
          method: "get",
          action: "https://a.example/s",
          fields: [{ type: "search", caption: "Search", value: "typed by the user" }, 7],
        },
        { method: null, action: null, fields: [{ type: "text", caption: "Name" }] },
      ],
      counts: { links: 3, buttons: -1, fields: 2.5 },
    });
    expect(reply).toEqual({
      outline: [
        { level: 2, text: "History" },
        { landmark: "form", name: "Search" },
      ],
      forms: [
        {
          method: "get",
          action: "https://a.example/s",
          fields: [{ type: "search", caption: "Search" }],
        },
        { method: null, action: null, fields: [{ type: "text", caption: "Name" }] },
      ],
      counts: { links: 3, buttons: 0, fields: 0 },
    });
    expect(parseOutlineReply(null)).toBeNull();
    expect(parseOutlineReply({ outline: "x", forms: [], counts: {} })).toBeNull();
    // A page cannot make the reply larger than its caps.
    const huge = parseOutlineReply({
      outline: Array.from({ length: 100000 }, () => ({ level: 2, text: "x".repeat(10000) })),
      forms: [],
      counts: {},
    });
    expect(huge?.outline.length).toBeLessThanOrEqual(2000);
    expect(huge?.outline[0]).toEqual({ level: 2, text: "x".repeat(512) });
  });

  /** A part that is no refusal. */
  const partOf = (...a: Parameters<typeof readPart>) => {
    const r = readPart(...a);
    if ("error" in r) throw new Error(r.error);
    return r;
  };

  const LIVE = {
    url: PAGE,
    outline: HEADINGS,
    forms: [
      {
        method: "get",
        action: "https://en.wikipedia.org/w/index.php",
        fields: [{ type: "search", caption: "Search Wikipedia" }],
      },
      { method: null, action: null, fields: [{ type: "checkbox", caption: "" }] },
    ],
    counts: { links: 1096, buttons: 12, fields: 2 },
  };

  test("a read's overview is text of the outline, the forms, the counts and the opening", () => {
    const { text, part } = partOf(TEXT, LIVE, { overview: true, maxChars: Infinity });
    expect(text).toBe(
      [
        "Outline (5 sections, lengths in characters):",
        "1. Web browser (71)",
        "[nav: Site]",
        "  2. History (110)",
        "    3. Early browsers (0)",
        "  4. Features (66)",
        "  5. Security (48)",
        "",
        "Forms:",
        "- form (get, to en.wikipedia.org): search: Search Wikipedia",
        "- outside a form: checkbox",
        "",
        "The whole page has 1096 links, 12 buttons and 2 fields.",
        "",
        `Text (all ${pageText(TEXT).length} characters):`,
        pageText(TEXT),
      ].join("\n"),
    );
    expect(text).not.toContain("https://");
    expect(part).toEqual({
      kind: "overview",
      sections: 5,
      length: pageText(TEXT).length,
      cut: false,
    });
    const long = `${"A sentence of the page. ".repeat(200)}`;
    const cut = partOf(
      long,
      { ...LIVE, outline: [], forms: [] },
      {
        overview: true,
        maxChars: 50,
      },
    );
    expect(cut.text).toContain("Outline: no headings.");
    expect(cut.text).toContain("Forms: none.");
    expect(cut.text).toContain(`Opening text (47 of ${pageText(long).length} characters):`);
    expect(cut.part).toMatchObject({ cut: true });
  });

  test("a read's section, find and range are text with what they hold in part", () => {
    const section = partOf(TEXT, LIVE, { section: "2", maxChars: Infinity });
    expect(section.text).toBe(
      "History\nThe first web browser, WorldWideWeb, was written in 1990 by Tim Berners-Lee.\n" +
        "Mosaic followed in 1993.\n",
    );
    expect(section.part).toEqual({
      kind: "section",
      n: 2,
      offset: pageText(TEXT).indexOf("History"),
      length: 110,
      next: 3,
      cut: false,
    });
    expect(readPart(TEXT, LIVE, { section: "9", maxChars: Infinity })).toEqual({
      error: "the page has no section 9: its outline has 5",
    });

    const found = partOf(`Lead text.\n${TEXT}`, LIVE, { find: "lead", maxChars: Infinity });
    expect(found.text).toBe("[before the first section, offset 0]\nLead text.");
    const written = partOf(TEXT, LIVE, { find: "browser written", maxChars: Infinity });
    const at = pageText(TEXT).indexOf("The first");
    expect(written.text).toBe(
      `[section 2, offset ${at}]\n` +
        "The first web browser, WorldWideWeb, was written in 1990 by Tim Berners-Lee.",
    );
    expect(partOf(TEXT, LIVE, { find: "browser", maxChars: Infinity }).part).toEqual({
      kind: "find",
      passages: [
        { section: 1, offset: 0 },
        { section: 1, offset: 12 },
        { section: 2, offset: at },
        { section: 4, offset: pageText(TEXT).indexOf("Browsers display") },
        { section: 5, offset: pageText(TEXT).indexOf("Browsers are") },
      ],
      more: false,
    });
    expect(readPart(TEXT, LIVE, { find: "nothing", maxChars: Infinity })).toEqual({
      text: "",
      part: { kind: "find", passages: [], more: false },
    });
    // With links, a find's passage keeps the URL, and an in-page one has the page's URL.
    const linked = partOf(TEXT, LIVE, { find: "application", links: true, maxChars: Infinity });
    expect(linked.text).toContain("[web browser](https://en.wikipedia.org/wiki/Browser)");
    expect(linked.text).toContain(`(${PAGE}#cite_note-1)`);

    const range = partOf(TEXT, LIVE, { offset: 10, maxChars: 20 });
    expect(range).toEqual({
      text: pageText(TEXT).slice(10, 30),
      part: { kind: "range", from: 10, to: 30, total: pageText(TEXT).length, next: 30 },
    });
  });
});
