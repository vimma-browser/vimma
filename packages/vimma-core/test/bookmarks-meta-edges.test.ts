// A bookmark's keyword and tags at their edges (docs/specs/bookmarks-tags-keywords.md): a keyword
// that lower case makes longer, tags told apart by case and by canonical form, Places' keywords
// and tags as MetaState holds them (what it withholds and gives back, in a stable order), and
// placesState's rule for what a private window gave (Behaviour 16) when the base knows a URL's
// values from several entries.
import { describe, expect, test } from "vitest";
import {
  MAX_KEYWORD,
  MetaState,
  formatTable,
  placesState,
  readKeyword,
  readTags,
} from "../src/config/bookmarks-meta.ts";

import type { BaseMeta, PlacesMeta } from "../src/config/bookmarks-meta.ts";

const A = "https://a.example/";
const B = "https://b.example/";
const C = "https://c.example/";

/** Places' keywords (word → URL, none with POST data) and tags (URL → tags). */
function placesMeta(
  keywords: Record<string, string> = {},
  tags: Record<string, string[]> = {},
): PlacesMeta {
  return {
    keywords: Object.entries(keywords).map(([keyword, url]) => ({ keyword, url })),
    tags: new Map(Object.entries(tags)),
  };
}

describe("readKeyword and readTags at their edges", () => {
  test("a keyword that lower case makes longer than the limit is refused", () => {
    // U+0130 lower-cases to two characters (i and a combining dot), and NFKC composes each
    // e and acute accent into one, so only the lower-cased word is past the limit.
    const text = "\u0130\u0130" + "E\u0301".repeat(31);
    expect(text.length).toBe(MAX_KEYWORD);
    expect(text.toLowerCase().length).toBeGreaterThan(MAX_KEYWORD);
    expect(text.toLowerCase().normalize("NFKC").length).toBeLessThanOrEqual(MAX_KEYWORD);
    expect(readKeyword(text)).toEqual({ error: `keyword: longer than ${MAX_KEYWORD} characters` });
  });

  test("a keyword with white space is refused for it, also when NFKC makes it too long", () => {
    // U+FDFA is one character and 18 after NFKC: four of them pass the limit only once
    // normalized, after the first white space check.
    expect(readKeyword("a \ufdfa\ufdfa\ufdfa\ufdfa")).toEqual({
      error: "keyword: no white space, since it is typed as one word",
    });
  });

  test("tags are one tag without regard to lower case, not upper case", () => {
    // Upper case makes both of these SS; Places compares tags in lower case, which keeps them apart.
    expect(readTags(["\u00df", "ss"])).toEqual({ tags: ["ss", "\u00df"] });
    expect(readTags(["Tag", "tag"])).toEqual({ error: 'tags: "tag" is there twice' });
  });

  test("tags the collator ranks alike are ordered by their code units, whatever their order", () => {
    // A precomposed é and e with a combining accent are two tags that compare as equal.
    const composed = "\u00e9";
    const combining = "e\u0301";
    for (const given of [
      [composed, combining],
      [combining, composed],
    ]) {
      expect(readTags(given)).toEqual({ tags: [combining, composed] });
      expect(formatTable(A, { keyword: null, tags: given })).toBe(
        `{ url = "${A}", tags = ["${combining}", "${composed}"] }`,
      );
    }
  });
});

describe("MetaState: Places' keywords and tags", () => {
  test("a keyword as Places may give it, with spaces or capitals, is read trimmed and lower case", () => {
    const s = new MetaState(placesMeta({ " Go ": A }));
    expect(s.at(A).keyword).toBe("go");
    expect(s.holder("go")).toEqual({ url: A, post: false });
  });

  test("two of Places' keywords that read as one word: the first is the one held", () => {
    const s = new MetaState(placesMeta({ g: A, G: B }));
    expect(s.holder("g")?.url).toBe(A);
    expect(s.at(A).keyword).toBe("g");
    expect(s.at(B).keyword).toBeNull();
    expect(s.keywordUrls()).toEqual([A]);
  });

  test("every URL with a keyword is listed once, a URL with two keywords too", () => {
    const s = new MetaState({
      keywords: [
        { keyword: "a", url: A },
        { keyword: "p", url: A, postData: "q=%s" },
        { keyword: "b", url: B },
      ],
      tags: new Map([[C, ["t"]]]),
    });
    expect(s.keywordUrls()).toEqual([A, B]);
  });

  test("tags withheld on one URL in two steps are all withheld", () => {
    const s = new MetaState(placesMeta({}, { [A]: ["x", "y", "z"] }));
    s.withholdTags(A, ["x"]);
    s.withholdTags(A, ["y"]);
    expect(s.at(A).tags).toEqual(["z"]);
    expect(s.withheld()).toEqual({ keywords: [], tags: [{ url: A, tags: ["x", "y"] }] });
  });

  test("a line names a withheld keyword only at the URL Places holds it for", () => {
    const s = new MetaState(placesMeta({ g: A }));
    s.withholdKeyword("g");
    s.name(B, { keyword: "g", tags: [] });
    expect(s.withholds("g")).toBe(true);
    s.name(A, { keyword: "g", tags: [] });
    expect(s.withholds("g")).toBe(false);
  });

  test("a withheld tag a line names comes back beside the URL's other tags", () => {
    const s = new MetaState(placesMeta({}, { [A]: ["x", "y", "z"] }));
    s.withholdTags(A, ["x", "z"]);
    expect(s.at(A).tags).toEqual(["y"]);
    s.name(A, { keyword: null, tags: ["X"] });
    expect(s.at(A).tags).toEqual(["x", "y"]);
    expect(s.withheld()).toEqual({ keywords: [], tags: [{ url: A, tags: ["z"] }] });
    // Once every withheld tag is named, nothing is withheld.
    s.name(A, { keyword: null, tags: ["z"] });
    expect(s.at(A).tags).toEqual(["x", "y", "z"]);
    expect(s.withheld()).toBeUndefined();
  });

  test("what is withheld is listed sorted, whatever the order it was withheld in", () => {
    const s = new MetaState(
      placesMeta({ b: A, a: B, c: C }, { [C]: ["t"], [A]: ["t"], [B]: ["t"] }),
    );
    for (const k of ["b", "c", "a"]) s.withholdKeyword(k);
    for (const url of [C, A, B]) s.withholdTags(url, ["t"]);
    expect(s.withheld()).toEqual({
      keywords: ["a", "b", "c"],
      tags: [
        { url: A, tags: ["t"] },
        { url: B, tags: ["t"] },
        { url: C, tags: ["t"] },
      ],
    });
    const two = new MetaState(placesMeta({}, { [B]: ["t"], [A]: ["t"] }));
    two.withholdTags(B, ["t"]);
    two.withholdTags(A, ["t"]);
    expect(two.withheld()?.tags.map((t) => t.url)).toEqual([A, B]);
  });

  test("the file's keywords are recorded sorted, whatever the base's order", () => {
    const s = new MetaState(placesMeta({ b: A, a: B, c: C }));
    s.ownKeywords([
      { keyword: "c", url: C },
      { keyword: "b", url: A },
      { keyword: "a", url: B },
    ]);
    expect(s.fileKeywords()).toEqual([
      { keyword: "a", url: B },
      { keyword: "b", url: A },
      { keyword: "c", url: C },
    ]);
    const two = new MetaState(placesMeta({ b: A, a: B }));
    two.ownKeywords([
      { keyword: "b", url: A },
      { keyword: "a", url: B },
    ]);
    expect(two.fileKeywords()?.map((k) => k.keyword)).toEqual(["a", "b"]);
  });

  test("dropping a keyword Places does not have changes nothing", () => {
    const s = new MetaState(placesMeta({ g: A }));
    s.drop("nothing");
    expect(s.at(A).keyword).toBe("g");
    expect(s.keywordUrls()).toEqual([A]);
  });

  test("a dropped keyword is withheld no more", () => {
    const s = new MetaState(placesMeta({ g: A }));
    s.withholdKeyword("g");
    s.dropAll(A);
    expect(s.withholds("g")).toBe(false);
    expect(s.withheld()).toBeUndefined();
  });
});

describe("placesState: what a private window gave, by the base's entries", () => {
  const entry = (guid: string, url: string | undefined, meta?: BaseMeta) => ({
    guid,
    ...(url === undefined ? {} : { url }),
    ...(meta ? { meta } : {}),
  });
  const owned = (
    keyword: string | null,
    tags: string[],
    places?: BaseMeta["places"],
  ): BaseMeta => ({
    keyword,
    tags,
    owned: true,
    ...(places ? { places } : {}),
  });

  test("a tag the base withholds on a URL stays withheld there, though an entry of it has the tag", () => {
    const state = placesState(
      placesMeta({}, { [A]: ["x"] }),
      {
        tables: [{ entries: [entry("a", A, owned(null, ["x"]))] }],
        withheld: { keywords: [], tags: [{ url: A, tags: ["x"] }] },
      },
      () => undefined,
      [],
      [],
    );
    expect(state.at(A).tags).toEqual([]);
  });

  test("a base with folder entries reads a touched URL by its bookmarks' entries", () => {
    const state = placesState(
      placesMeta({ g: A }),
      { tables: [{ entries: [entry("dir", undefined), entry("a", A, owned("g", []))] }] },
      (guid) => (guid === "a" ? A : undefined),
      ["a"],
      [],
    );
    expect(state.withholds("g")).toBe(false);
    expect(state.at(A)).toEqual({ keyword: "g", tags: [] });
  });

  test("a touched URL's keyword or tag that any of its base values has is not withheld", () => {
    // A's line has a and Places kept b beside it; C's line has d and Places kept c. Each URL's
    // keyword in Places is one of the two, so neither is a private window's.
    const state = placesState(
      placesMeta({ a: A, c: C }, { [A]: ["x", "y"], [C]: ["x"] }),
      {
        tables: [
          {
            entries: [
              entry("a", A, owned("a", ["x"], { keyword: "b", tags: ["y"] })),
              entry("c", C, owned("d", ["x"], { keyword: "c", tags: [] })),
            ],
          },
        ],
      },
      (guid) => ({ a: A, c: C })[guid],
      ["a", "c"],
      [],
    );
    expect(state.withheld()).toBeUndefined();
    expect(state.at(A)).toEqual({ keyword: "a", tags: ["x", "y"] });
    expect(state.at(C)).toEqual({ keyword: "c", tags: ["x"] });
  });

  test("a touched URL's tag the base knows is not withheld where another URL has it too", () => {
    const state = placesState(
      placesMeta({}, { [A]: ["x"], [B]: ["x"] }),
      {
        tables: [{ entries: [entry("a", A, owned(null, ["x"])), entry("b", B, owned(null, []))] }],
      },
      (guid) => (guid === "a" ? A : undefined),
      ["a"],
      [],
    );
    expect(state.at(A).tags).toEqual(["x"]);
    expect(state.at(B).tags).toEqual(["x"]);
  });
});
