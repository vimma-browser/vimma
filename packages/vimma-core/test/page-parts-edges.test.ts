// Edges of the parts of a page an agent reads that the weekly mutation run (#1693) found
// unpinned: how a heading's line is told apart (permalink marks, surrogates, a repeated line),
// escaped and nested links, where an opening is cut, where a find's window lies on a long line,
// a range's ends, the outline reply's caps and the overview's text. docs/specs/lean-page-reading.md
// Design 1 to 7 and 11; the main suite is page-parts.test.ts.
import { describe, expect, test } from "vitest";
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
} from "../src/agent/page-parts.ts";

const h2 = (...texts: string[]) => texts.map((text) => ({ level: 2, text }));
const lengths = (outline: ReturnType<typeof pageOverview>["outline"]) =>
  outline.map((e) => ("length" in e ? e.length : null));

/** A small seeded generator, so that a failing case is the same on every run. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("page-parts edges", () => {
  // The heading's line is compared as its code points, as `[...line]` reads them: a pair is one
  // mark (🔗), a lone surrogate is a character of its own and never a mark, and the marks at
  // either end go. A reference built that plain way decides every case.
  test("a heading's line is its words without permalink marks, read as code points", () => {
    const MARKS = new Set([..." #¶§🔗⚓"]);
    const key = (s: string) => {
      const flat = (/[^\0-\xff]/.test(s) ? s.normalize("NFC") : s)
        .replace(/\s{2,}|[^\S ]/g, " ")
        .trim();
      const cps = [...flat];
      while (cps.length && MARKS.has(cps[0] as string)) cps.shift();
      while (cps.length && MARKS.has(cps[cps.length - 1] as string)) cps.pop();
      return cps.join("");
    };
    const ALPHABET = [
      ..."a #¶§⚓\t",
      "🔗",
      "🐀",
      "\uD83D",
      "\uDD17",
      "\uDC00",
      "\uD800",
      "\uDBFF",
      "\uDFFF",
      "ﬀ",
    ];
    const next = random(1693);
    const pick = (n: number) =>
      Array.from({ length: Math.floor(next() * (n + 1)) }, () => {
        return ALPHABET[Math.floor(next() * ALPHABET.length)] as string;
      }).join("");
    const wrong: string[] = [];
    for (let i = 0; i < 4000; i++) {
      const core = pick(3);
      const line = pick(3) + core + pick(3);
      const heading = pick(2) + core + pick(2);
      if (!heading.replace(/\s/g, "")) continue;
      const k = key(heading);
      const found = k !== "" && key(line) === k;
      const span = pageSection(`zz\n${line}\nbody`, [{ level: 2, text: heading }], 1);
      if ((span !== null && span.length > 0) !== found) {
        wrong.push(JSON.stringify({ line, heading, found }));
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  test("a heading takes its first line of its words, and a later heading looks past it", () => {
    expect(pageSection("Intro\nNotes\na\nNotes\nb", h2("Notes"), 1)?.text).toBe(
      "Notes\na\nNotes\nb",
    );
    // A heading not in the text leaves the next one searching after the last found line, not
    // from the top: B's words before A are a table of contents, and B's own line comes later.
    const text = "Intro\nB\nA\nx\nB\ny";
    const outline = h2("A", "Missing", "B");
    expect(pageSection(text, outline, 3)?.text).toBe("B\ny");
    expect(pageSection(text, outline, 1)?.text).toBe("A\nx\n");
    // The heading not found is empty where the next found section starts, or at the text's end.
    expect(pageSection(text, outline, 2)).toMatchObject({
      offset: text.indexOf("B\ny"),
      length: 0,
      text: "",
    });
    expect(pageSection(text, h2("A", "Gone"), 2)).toMatchObject({
      offset: text.length,
      length: 0,
    });
    // Later headings that no line holds at all are not left without a line by this one.
    expect(pageSection("x\nA\ny", h2("A", "M1", "M2"), 1)?.text).toBe("A\ny");
  });

  test("an escaped bracket, a line break or an escaped image mark is no link", () => {
    expect(pageText("[a\\](b)")).toBe("[a\\](b)");
    expect(pageText("[a\nb](x)")).toBe("[a\nb](x)");
    expect(pageText("\\![a](x) and ![b](y)")).toBe("\\!a and b");
    // A link with the page's own URL keeps its fragment when no page is given.
    expect(pageText("[a](moz-nullprincipal:{0f3c}#top)", { links: true })).toBe("[a](#top)");
  });

  test("links nested in links' text are unwrapped four levels deep, deeper ones kept", () => {
    // As the extractor escapes a link's text: a backslash before each bracket and parenthesis,
    // a backslash itself left as it is, so a link nested k deep has k backslashes before its marks.
    const esc = (s: string) => [...s].map((c) => ("[]()".includes(c) ? `\\${c}` : c)).join("");
    let text = "deep";
    for (let level = 0; level < 6; level++) text = `[${esc(text)}](https://x.example/${level})`;
    expect(pageText(text)).toBe("[deep](https://x.example/0)");
    let five = "deep";
    for (let level = 0; level < 5; level++) five = `[${esc(five)}](https://x.example/${level})`;
    expect(pageText(five)).toBe("deep");
  });

  test("the outline counts h1 to h3 sections only, and drops a heading whose text is no string", () => {
    // Four sections: h4 is listed too.
    const four = pageOutline([...h2("A", "B", "C", "D"), { level: 4, text: "Deep" }]);
    expect(four.entries.map((e) => ("n" in e ? e.heading : e.landmark))).toEqual([
      "A",
      "B",
      "C",
      "D",
      "Deep",
    ]);
    // Five h3 sections: h4 is not.
    const h3s = pageOutline([
      ..."ABCDE".split("").map((text) => ({ level: 3, text })),
      { level: 4, text: "Deep" },
    ]);
    expect(h3s.entries).toHaveLength(5);
    // An empty heading counts as no section.
    const blank = pageOutline([...h2("A", "B", "C", "D", " "), { level: 4, text: "Deep" }]);
    expect(blank.entries).toHaveLength(5);
    expect(pageOutline([{ level: 2, text: 5 }] as never).entries).toEqual([]);
    // A landmark without a name, or with a name that is no string, has no name.
    expect(
      pageOutline([{ landmark: "main" }, { landmark: "nav", name: 7 }] as never).entries,
    ).toEqual([{ landmark: "main" }, { landmark: "nav" }]);
  });

  test("an opening is cut at a sentence end, a line end or white space in its second half", () => {
    const open = (text: string, maxChars: number) =>
      pageOverview({ text, outline: [], forms: [], counts: {}, maxChars });
    // A text of exactly maxChars is whole.
    expect(open("abc def.", 8)).toMatchObject({ opening: "abc def.", cut: false });
    // The cut falls right after a sentence's end, and white space follows in the text.
    expect(open("aaaa bbbb cccc dddd. more words", 20).opening).toBe("aaaa bbbb cccc dddd.");
    // A full stop with no white space after it is no sentence end.
    expect(open("aaaa bbbb cccc dddd.5 more", 20).opening).toBe("aaaa bbbb cccc");
    // Nor is white space after the cut when the cut is mid-word.
    expect(open("aaaa bbbb cccc ddddd eee", 20).opening).toBe("aaaa bbbb cccc");
    // A sentence end inside the first half is passed over for white space later on.
    expect(open("aa. bbbb cccc ddddde fff", 20).opening).toBe("aa. bbbb cccc");
    // A sentence end at exactly half is kept.
    expect(open("aaaaaaaaa. bbbb cccc ddd", 20).opening).toBe("aaaaaaaaa.");
    // White space at exactly half is kept; before half, the cut is at maxChars.
    expect(open("aaaaaaaaaa bbbbbbbbbbbbb", 20).opening).toBe("aaaaaaaaaa");
    expect(open("aaaa bbbbbbbbbbbbbbbbbbbbb", 20).opening).toBe("aaaa bbbbbbbbbbbbbbb");
    // The opening has no white space at its end.
    expect(open("aaaa bbbbbbbbbbbbb  cccc", 20).opening).toBe("aaaa bbbbbbbbbbbbb");
  });

  test("a form's host is an http or https action's, and fields past the room are counted", () => {
    const hosts = pageOverview({
      text: "",
      outline: [],
      forms: [
        { action: "http://a.example/s", fields: [] },
        { action: "https://b.example/s" },
        { action: "ftp://c.example/s" },
        { action: "not a url" },
        { action: new URL("https://d.example/") },
      ],
      counts: {},
    }).forms;
    expect(hosts).toEqual([
      { method: null, host: "a.example", fields: [] },
      { method: null, host: "b.example", fields: [] },
      { method: null, host: null, fields: [] },
      { method: null, host: null, fields: [] },
      { method: null, host: null, fields: [] },
    ]);
    const full = pageOverview({
      text: "",
      outline: [],
      forms: [
        { fields: Array.from({ length: PAGE_PARTS.fields }, () => ({ type: "text" })) },
        { fields: [{ type: "text" }, { type: "text" }, { type: "text" }] },
      ],
      counts: {},
    });
    expect(full.forms).toHaveLength(1);
    expect(full.forms[0]?.fields[0]).toEqual({ type: "text", caption: "" });
    expect(full).toMatchObject({ forms_more: 1, fields_more: 3 });
  });

  test("a find's words are matched as written, white space alone finds nothing", () => {
    expect(pageFind("c\nc++ is here", [], "c++").passages).toEqual([
      { section: null, offset: 2, text: "c++ is here" },
    ]);
    expect(pageFind("a\nb", [], "   ")).toEqual({ passages: [], more: false });
    // Words are lower-cased, not upper-cased: "ß" is not "SS".
    expect(pageFind("Strasse\nStraße", [], "STRAßE").passages).toEqual([
      { section: null, offset: 8, text: "Straße" },
    ]);
    // A line of up to 400 characters is one passage, without its white space at either end.
    const line = `  oat drink ${"x".repeat(PAGE_PARTS.passage - 15)}   `;
    expect(line).toHaveLength(PAGE_PARTS.passage);
    expect(pageFind(`a\n${line}`, [], "oat").passages).toEqual([
      { section: null, offset: 4, text: line.trim() },
    ]);
    expect(pageFind("a\n  oat drink   ", [], "oat").passages).toEqual([
      { section: null, offset: 4, text: "oat drink" },
    ]);
  });

  test("a long line's window holds every word, and ends at the line's end", () => {
    const w = PAGE_PARTS.passage;
    const pad = (n: number) => "x".repeat(n);
    const one = (line: string, words: string) => pageFind(line, [], words).passages;
    // The other word nowhere on the line, or past the window: no passage.
    expect(one(`oat ${pad(1000)}`, "oat drink")).toEqual([]);
    expect(one(`${pad(100)} oat ${pad(1000)}`, "oat drink")).toEqual([]);
    expect(one(`${pad(100)} oat ${pad(1000)} drink ${pad(100)}`, "oat drink")).toEqual([]);
    // The other word ending exactly at the window's end is inside it.
    const at = 300;
    const ends = `${pad(at)}oat${pad(w / 2 - 3 - 5)}drink${pad(600)}`;
    expect(one(ends, "oat drink")).toEqual([
      { section: null, offset: at - w / 2, text: ends.slice(at - w / 2, at + w / 2) },
    ]);
    // A word near the end gives the line's last window characters.
    const near = `${pad(950)} oat ${pad(40)}`;
    expect(one(near, "oat")).toEqual([
      { section: null, offset: near.length - w, text: near.slice(-w) },
    ]);
    // After a window that does not fit, the next one is at the word's next match after it, not
    // inside it: "aa" in "aaaa" is matched at its start and two characters on.
    const run = `${pad(500)}aaaa${pad(195)}zz${pad(500)}`;
    expect(one(run, "aa zz")).toEqual([
      { section: null, offset: 302, text: run.slice(302, 302 + w) },
    ]);
    // A word of exactly half the window fits it; one longer than the window never does.
    const half = `${pad(500)} ${"y".repeat(w / 2)} ${pad(500)}`;
    expect(one(half, "y".repeat(w / 2))).toHaveLength(1);
    expect(one(`${pad(500)} ${"y".repeat(w + 50)} ${pad(500)}`, "y".repeat(w + 50))).toEqual([]);
  });

  test("a range never splits a character, starts at 0 at the least, and always moves on", () => {
    expect(pageRange("abcdef", { offset: -3, maxChars: 2 })).toMatchObject({
      text: "ab",
      from: 0,
      to: 2,
    });
    expect(pageRange("\uDC00ab", { offset: 0, maxChars: 2 })).toMatchObject({ from: 0, to: 2 });
    // A character of the second half of the BMP is no low surrogate.
    expect(pageRange("aﬀb", { offset: 0, maxChars: 1 })).toMatchObject({ text: "a", to: 1 });
    // Pairs at either end of the low surrogates' range.
    expect(pageRange("a🐀b", { offset: 0, maxChars: 2 })).toMatchObject({ text: "a", to: 1 });
    expect(pageRange("a🟿b", { offset: 0, maxChars: 2 })).toMatchObject({ to: 1 });
    // A range of one character at a pair takes the pair, so that a reader moves on; none, none.
    expect(pageRange("a😀b", { offset: 1, maxChars: 1 })).toMatchObject({
      text: "😀",
      from: 1,
      to: 3,
      next: 3,
    });
    expect(pageRange("a😀b", { offset: 1, maxChars: 0 })).toMatchObject({
      text: "",
      from: 1,
      to: 1,
    });
  });

  test("the outline reply cuts each string and the fields, and skips entries of another shape", () => {
    const long = "y".repeat(1000);
    const reply = parseOutlineReply({
      outline: [
        null,
        { level: 0, text: "Zero" },
        { level: 1, text: "One" },
        { level: 6, text: "Six" },
        { landmark: "nav", name: long },
      ],
      forms: [
        null,
        { method: "get", fields: "abc" },
        { method: long, action: "https://a.example/", fields: [{ caption: "x" }, { type: 5 }] },
        { fields: [{ type: long, caption: long }, { type: "text" }] },
      ],
      counts: { links: 1 },
    });
    expect(reply).toEqual({
      outline: [
        { level: 1, text: "One" },
        { level: 6, text: "Six" },
        { landmark: "nav", name: "y".repeat(512) },
      ],
      forms: [
        { method: "y".repeat(16), action: "https://a.example/", fields: [] },
        {
          method: null,
          action: null,
          fields: [
            { type: "y".repeat(32), caption: "y".repeat(512) },
            { type: "text", caption: "" },
          ],
        },
      ],
      counts: { links: 1, buttons: 0, fields: 0 },
    });
    // At most 256 forms and 2048 fields in all.
    const many = parseOutlineReply({
      outline: [],
      forms: Array.from({ length: 300 }, () => ({
        fields: Array.from({ length: 10 }, () => ({ type: "text" })),
      })),
    });
    expect(many?.forms).toHaveLength(256);
    expect(many?.forms.reduce((n, f) => n + f.fields.length, 0)).toBe(2048);
  });

  test("the overview's text names every form, field and entry left out", () => {
    const LIVE = {
      url: "https://a.example/",
      outline: [
        { landmark: "main" },
        ...Array.from({ length: PAGE_PARTS.outline + 2 }, (_, i) => ({ level: 3, text: `S${i}` })),
      ],
      forms: [
        { method: "post", action: null, fields: [] },
        {
          method: null,
          action: "https://b.example/",
          fields: [
            { type: "text", caption: "Name" },
            { type: "email", caption: "" },
          ],
        },
        ...Array.from({ length: PAGE_PARTS.forms }, () => ({ method: "get", fields: [] })),
      ],
      counts: {},
    };
    const { text } = readPart("", LIVE, { overview: true, maxChars: Infinity }) as {
      text: string;
    };
    const lines = text.split("\n");
    expect(lines[1]).toBe("[main]");
    expect(lines).toContain("(3 more entries not listed)");
    expect(lines).toContain("- form (post): no fields");
    expect(lines).toContain("- form (get, to b.example): text: Name; email");
    expect(lines).toContain("(2 more forms and 0 more fields not listed)");
  });

  test("a read's section keeps its cap and links; a find's passages are a blank line apart", () => {
    const text = "Intro\n[History](https://a.example/h)\nOld times.\nNew times.";
    const live = { url: "https://a.example/", outline: h2("History"), forms: [], counts: {} };
    expect(readPart(text, live, { section: "1", links: true, maxChars: 12 })).toEqual({
      text: "[History](ht",
      part: { kind: "section", n: 1, offset: 6, length: 52, next: null, cut: true },
    });
    expect(
      (readPart(text, live, { find: "times", maxChars: Infinity }) as { text: string }).text,
    ).toBe("[section 1, offset 14]\nOld times.\n\n[section 1, offset 25]\nNew times.");
  });

  test("an overview's sections are their lengths, a heading's section empty where none is found", () => {
    expect(
      lengths(
        pageOverview({ text: "A\nx\nB\ny", outline: h2("A", "Z", "B"), forms: [], counts: {} })
          .outline,
      ),
    ).toEqual([4, 0, 3]);
  });

  test("an opening whose last white space is in its first half is cut at the cap", () => {
    // 1500 characters with one space, at 749: before the half, so not a place to cut.
    const text = `${"a".repeat(749)} ${"b".repeat(1000)}`;
    const o = pageOverview({ text, outline: [], forms: [], counts: {} });
    expect(o.opening).toBe(text.slice(0, PAGE_PARTS.opening));
    expect(o.cut).toBe(true);
  });

  test("a section is asked for by its number alone", () => {
    expect(pageSection("A\nx", h2("A"), "1" as never)).toBe(null);
    expect(pageSection("A\nx", h2("A"), 1)?.text).toBe("A\nx");
  });
});

describe("page-parts edges, second pass", () => {
  test("a count of -0 is reported as 0, not as -0", () => {
    const { counts } = pageOverview({
      text: "",
      outline: [],
      forms: [],
      counts: { links: -0, buttons: -0, fields: -0 },
    });
    expect(Object.is(counts.links, 0)).toBe(true);
    expect(Object.is(counts.buttons, 0)).toBe(true);
    expect(Object.is(counts.fields, 0)).toBe(true);
  });

  test("a find of white space alone finds nothing, whatever the text holds", () => {
    expect(pageFind("Stryker was here\nanything", [], "  \t ")).toEqual({
      passages: [],
      more: false,
    });
  });
});
