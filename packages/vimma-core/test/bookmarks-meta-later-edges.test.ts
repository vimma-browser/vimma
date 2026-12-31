// The later half of a bookmark's keyword and tags (docs/specs/bookmarks-tags-keywords.md), at its
// edges and called directly: what a base entry still knows once Places changed (knownNow,
// knownTables), the base kept while a plan applies (whileApplying), the plan's keyword and tag
// operations (planMeta), the base's stored values (parseWithheld, parseBaseMeta, recordKeywords),
// the three-way merge of one line (mergeMeta, mergedBase) and how the merged lines are made to
// agree (agreeMarks).
import { describe, expect, test } from "vitest";
import {
  type BaseMeta,
  type BookmarkMeta,
  type Mark,
  type PlacedLine,
  MetaState,
  agreeMarks,
  knownNow,
  knownTables,
  mergeMeta,
  mergedBase,
  parseBaseMeta,
  parseWithheld,
  planMeta,
  recordKeywords,
  shownUrl,
  whileApplying,
} from "../src/config/bookmarks-meta.ts";

const U = "https://u.example/";
const V = "https://v.example/";
const meta = (keyword: string | null, ...tags: string[]): BookmarkMeta => ({ keyword, tags });
const owned = (m: BookmarkMeta, places?: BookmarkMeta): BaseMeta => ({
  owned: true,
  ...m,
  ...(places ? { places } : {}),
});
const unowned = (m: BookmarkMeta): BaseMeta => ({ owned: false, ...m });

describe("knownNow: what a base entry still knows of its URL", () => {
  test("an entry that is not the line's keeps what Places still has, and is itself when all is", () => {
    const was = unowned(meta("g", "x"));
    expect(knownNow(was, meta("g", "X"))).toBe(was);
    expect(knownNow(was, meta(null, "x"))).toEqual(unowned(meta(null, "x")));
    expect(knownNow(was, meta("g"))).toEqual(unowned(meta("g")));
    expect(knownNow(was, meta("h", "y"))).toBeUndefined();
    expect(knownNow(unowned(meta(null, "x", "y")), meta(null, "y"))).toEqual(
      unowned(meta(null, "y")),
    );
  });

  test("an owned entry keeps the line's values; what it knew beside them goes when Places lost it", () => {
    const plain = owned(meta("g", "x"));
    expect(knownNow(plain, meta(null))).toBe(plain);
    const beside = owned(meta("g", "x"), meta("g", "x", "y"));
    expect(knownNow(beside, meta("g", "x", "y"))).toBe(beside);
    // y left Places: what is left beside the line is the line itself.
    expect(knownNow(beside, meta("g", "x"))).toEqual(owned(meta("g", "x")));
    // x left Places too, but the line names it: an outside change for the merge.
    expect(knownNow(beside, meta("g"))).toEqual(owned(meta("g", "x")));
    // The keyword beside the line left Places: the line's is what is known.
    const other = owned(meta("g"), meta("h", "y"));
    expect(knownNow(other, meta(null, "y"))).toEqual(owned(meta("g"), meta("g", "y")));
    expect(knownNow(other, meta("h", "y"))).toBe(other);
  });
});

describe("knownTables", () => {
  const state = new MetaState({ keywords: [{ keyword: "g", url: U }], tags: new Map() });

  test("copies only the tables and entries knownNow changes, and drops an entry's meta it empties", () => {
    const same = { entries: [{ url: U, meta: unowned(meta("g")) }] };
    const gone = { entries: [{ url: V, meta: unowned(meta("h")) }, { url: V }] };
    const bare = { entries: [{ meta: unowned(meta("h")) }] };
    const [a, b, c] = knownTables([same, gone, bare], state);
    expect(a).toBe(same);
    expect(c).toBe(bare);
    expect(b).not.toBe(gone);
    expect(b!.entries[1]).toBe(gone.entries[1]);
    expect(b!.entries[0]).toEqual({ url: V });
    expect("meta" in b!.entries[0]!).toBe(false);
  });
});

describe("whileApplying", () => {
  const entry = (url: string | undefined, m?: BaseMeta) => ({
    ...(url === undefined ? {} : { url }),
    ...(m ? { meta: m } : {}),
  });
  const ops = (...o: [string, string | undefined, string][]) =>
    o.map(([op, keyword, url]) => ({ op, ...(keyword === undefined ? {} : { keyword }), url }));

  test("only a keyword the plan removes and sets again at one URL makes the entry say none", () => {
    const e = entry(U, owned(meta("g", "x")));
    const other = { entries: [entry(V, owned(meta("h")))] };
    const base = {
      tables: [{ entries: [entry(undefined, owned(meta("g"))), entry(U), e] }, other],
    };
    const out = whileApplying(
      base,
      ops(["removeKeyword", "g", U], ["setKeyword", "g", U], ["tag", undefined, V]),
    );
    expect(out.tables[1]).toBe(other);
    expect(out.tables[0]!.entries[0]).toBe(base.tables[0]!.entries[0]);
    expect(out.tables[0]!.entries[2]).toEqual({
      url: U,
      meta: owned(meta("g", "x"), meta(null, "x")),
    });
    // A removal alone, a set alone, or the pair at another URL: the base itself.
    expect(whileApplying(base, ops(["removeKeyword", "g", U]))).toBe(base);
    expect(whileApplying(base, ops(["setKeyword", "g", U]))).toBe(base);
    expect(whileApplying(base, ops(["removeKeyword", "g", U], ["setKeyword", "g", V]))).toBe(base);
    expect(whileApplying(base, ops(["removeKeyword", "g", V], ["setKeyword", "g", V]))).toBe(base);
  });

  test("the keyword that counts is the one Places had beside the line", () => {
    const e = entry(U, owned(meta("g"), meta("h", "x")));
    const base = { tables: [{ entries: [e] }] };
    expect(whileApplying(base, ops(["removeKeyword", "g", U], ["setKeyword", "g", U]))).toBe(base);
    expect(
      whileApplying(base, ops(["removeKeyword", "h", U], ["setKeyword", "h", U])).tables[0]!
        .entries[0],
    ).toEqual({ url: U, meta: owned(meta("g"), meta(null, "x")) });
  });

  test("words that read as a missing value are keywords like any other", () => {
    // An entry without a keyword, or not the line's, is never one of these, whatever the word.
    const base = {
      tables: [
        {
          entries: [
            entry(U, unowned(meta("null"))),
            entry(U, owned(meta(null, "x"))),
            entry(V, owned(meta("undefined"))),
          ],
        },
      ],
    };
    expect(whileApplying(base, ops(["removeKeyword", "null", U], ["setKeyword", "null", U]))).toBe(
      base,
    );
    // Operations without a keyword (tags) pair with no keyword.
    expect(whileApplying(base, ops(["untag", undefined, V], ["tag", undefined, V]))).toBe(base);
  });
});

describe("planMeta", () => {
  const line = (over: Partial<PlacedLine>): PlacedLine => ({
    table: "t",
    line: 1,
    path: ["a"],
    url: U,
    meta: undefined,
    was: undefined,
    first: false,
    found: true,
    ...over,
  });
  const inFile = (urls: string[] = [U], keywords: string[] = []) => ({
    urls: new Set(urls),
    keywords: new Set(keywords),
  });
  const stateOf = (keywords: [string, string][], tags: [string, string[]][] = []) =>
    new MetaState({
      keywords: keywords.map(([keyword, url]) => ({ keyword, url })),
      tags: new Map(tags),
    });

  test("a tag with spaces and capitals that the line lacks is untagged like any other", () => {
    // Spelt as Stryker's stand-in for an empty list, which a tag may be as well.
    const state = stateOf([], [[U, ["Stryker was here", "x"]]]);
    const r = planMeta(state, [line({ meta: { keyword: null, tags: ["x"] } })], [], [], inFile());
    expect(r.ops).toEqual([{ op: "untag", url: U, tags: ["Stryker was here"], table: "t" }]);
  });

  test("two lines of one URL: the first gives the keyword's line, and either's first run keeps tags", () => {
    const state = stateOf([], [[U, ["x", "y"]]]);
    const r = planMeta(
      state,
      [
        line({ line: 1, meta: meta("g", "x") }),
        line({ line: 2, meta: meta("g", "x"), first: true }),
      ],
      [],
      [],
      inFile(),
    );
    expect(r.ops).toEqual([{ op: "setKeyword", url: U, keyword: "g", table: "t", line: 1 }]);
  });

  test("a line naming what a private window gave takes it back from the withheld", () => {
    const state = stateOf([["g", U]], [[U, ["x", "y"]]]);
    state.withholdKeyword("g");
    state.withholdTags(U, ["y"]);
    const r = planMeta(state, [line({ meta: meta("g", "x", "y") })], [], [], inFile());
    expect(r.ops).toEqual([]);
    expect(state.withheld()).toBeUndefined();
    expect(state.at(U)).toEqual(meta("g", "x", "y"));
  });

  test("the user's keyword stays: a warning only where a line named it until now", () => {
    const state = stateOf([["k", U]]);
    const named = { url: U, meta: owned(meta("k")) };
    const stays = [
      { line: 1, message: "keyword k stays: set outside the file; remove it in Firefox" },
    ];
    const run = (...was: PlacedLine["was"][]) =>
      planMeta(
        state.clone(),
        was.map((w, i) => line({ line: i + 1, meta: meta(null, "x"), was: w })),
        [],
        [],
        inFile(),
      ).warnings;
    expect(run(undefined, named)).toEqual(stays);
    expect(run(named, undefined)).toEqual(stays);
    expect(run({ url: U, meta: undefined })).toEqual([]);
    expect(run({ url: U, meta: unowned(meta("k")) })).toEqual([]);
    expect(run({ url: V, meta: owned(meta("k")) })).toEqual([]);
  });

  test("a keyword a private window gave elsewhere is not named in the warning", () => {
    const state = stateOf([["h", V]]);
    state.withholdKeyword("h");
    const r = planMeta(state, [line({ meta: meta("h") })], [], [], inFile());
    expect(r.ops).toEqual([]);
    expect(r.warnings).toEqual([
      { line: 1, message: "keyword h belongs to another bookmark; not set" },
    ]);
  });

  test("a URL without a bookmark loses the tags its last line owned, in the state too", () => {
    const state = stateOf([], [[V, ["x", "y"]]]);
    const r = planMeta(state, [], [{ table: "t", url: V, tags: ["x"] }], [], inFile());
    expect(r.ops).toEqual([{ op: "untag", url: V, tags: ["x"], table: "t" }]);
    expect(state.at(V).tags).toEqual(["y"]);
  });

  test("a table line is never an outside change of a URL string", () => {
    const state = stateOf([["h", U]]);
    const was = { url: U, meta: unowned(meta(null)) };
    const r = planMeta(state, [line({ meta: meta(null, "x"), was })], [], [], inFile());
    expect(r.outside).toEqual([]);
    expect(planMeta(stateOf([["h", U]]), [line({ was })], [], [], inFile()).outside).toEqual([
      { table: "t", line: 1 },
    ]);
  });
});

describe("shownUrl", () => {
  test("a URL of 80 characters is shown whole; a longer one is cut there", () => {
    const u80 = `https://u.example/${"p".repeat(62)}`;
    expect(shownUrl(u80)).toBe(u80);
    expect(shownUrl(`${u80}q`)).toBe(`${u80}…`);
  });
});

describe("the base's stored keywords and tags", () => {
  test("parseBaseMeta takes an entry with what Places had beside it, and refuses null anywhere", () => {
    expect(
      parseBaseMeta({
        owned: true,
        keyword: "g",
        tags: ["x"],
        places: { keyword: null, tags: [] },
      }),
    ).toEqual(owned(meta("g", "x"), meta(null)));
    expect(parseBaseMeta(null)).toBeNull();
    expect(parseBaseMeta({ owned: true, keyword: "g", tags: [], places: null })).toBeNull();
    expect(parseBaseMeta({ owned: true, keyword: "g", tags: [], places: [] })).toBeNull();
  });

  test("parseWithheld refuses anything but lists of keywords and of tags by URL", () => {
    expect(parseWithheld({ keywords: ["g"], tags: [{ url: U, tags: ["x"] }] })).toEqual({
      keywords: ["g"],
      tags: [{ url: U, tags: ["x"] }],
    });
    expect(parseWithheld(null)).toBeNull();
    expect(parseWithheld({ keywords: {}, tags: [] })).toBeNull();
    expect(parseWithheld({ keywords: [], tags: {} })).toBeNull();
    expect(parseWithheld({ keywords: [], tags: [null] })).toBeNull();
    expect(parseWithheld({ keywords: [], tags: [{ url: 5, tags: [] }] })).toBeNull();
    expect(parseWithheld({ keywords: [], tags: [{ tags: [] }] })).toBeNull();
  });

  test("recordKeywords: what the run removed goes, what it set replaces the record's", () => {
    const g = { keyword: "g", url: U };
    expect(recordKeywords([g], { set: [], removed: ["g"] })).toBeUndefined();
    expect(recordKeywords([g, { keyword: "h", url: V }], { set: [], removed: ["h"] })).toEqual([g]);
    expect(recordKeywords([g], { set: [{ keyword: "g", url: V }], removed: ["g"] })).toEqual([
      { keyword: "g", url: V },
    ]);
    expect(recordKeywords([g], { set: [{ keyword: "g", url: V }], removed: [] })).toEqual([
      { keyword: "g", url: V },
    ]);
    expect(recordKeywords(undefined, { set: [{ keyword: "b", url: V }, g], removed: [] })).toEqual([
      { keyword: "b", url: V },
      g,
    ]);
  });
});

describe("recordKeywords on a damaged record", () => {
  test("one word recorded twice keeps the record's order", () => {
    const twice = [
      { keyword: "g", url: U },
      { keyword: "g", url: V },
      { keyword: "a", url: U },
    ];
    expect(recordKeywords(twice, { set: [], removed: [] })).toEqual([twice[2], twice[0], twice[1]]);
  });
});

describe("mergeMeta", () => {
  test("a line that became a table or a string since the base: the file's, a conflict where it differs", () => {
    const was = unowned(meta(null));
    expect(mergeMeta(was, meta("g"), meta("h"))).toEqual({ meta: meta("g"), conflict: true });
    expect(mergeMeta(was, meta("h"), meta("h"))).toEqual({ meta: meta("h"), conflict: false });
    expect(mergeMeta(owned(meta("g")), null, meta("h"))).toEqual({ meta: null, conflict: false });
  });

  test("a keyword Places changed leaves the tags the file changed alone", () => {
    expect(mergeMeta(owned(meta(null, "x")), meta(null, "x", "y"), meta("h", "x"))).toEqual({
      meta: meta("h", "x", "y"),
      conflict: false,
    });
  });

  test("tags only Places changed are taken; both sides changing them is a conflict unless alike", () => {
    const was = owned(meta(null, "x"));
    expect(mergeMeta(was, meta(null, "x"), meta(null, "x", "y"))).toEqual({
      meta: meta(null, "x", "y"),
      conflict: false,
    });
    expect(mergeMeta(was, meta(null, "x", "y"), meta(null, "x", "z"))).toEqual({
      meta: meta(null, "x", "y"),
      conflict: true,
    });
    expect(mergeMeta(was, meta(null, "x", "y"), meta(null, "x", "y"))).toEqual({
      meta: meta(null, "x", "y"),
      conflict: false,
    });
  });

  test("Places' tags past what a line holds are cut to the first hundred", () => {
    const many = Array.from({ length: 101 }, (_, i) => `t${String(i).padStart(3, "0")}`);
    const r = mergeMeta(owned(meta(null, "t000")), meta(null, "t000"), meta(null, ...many));
    expect(r.meta?.tags).toEqual(many.slice(0, 100));
  });
});

describe("mergedBase", () => {
  test("a line the file did not change keeps what Places had beside it, and only that", () => {
    const was = owned(meta("g", "x"), meta("g", "x", "y"));
    expect(mergedBase(was, meta("g", "x"), meta("g", "x"), meta("g", "x", "y"))).toEqual(was);
    expect(mergedBase(was, meta("g", "x"), meta("g", "x"), meta("g", "x", "y", "z"))).toEqual(was);
    // Moved to another URL: what was beside it at the old one is not known there.
    expect(mergedBase(was, meta("g", "x"), meta("g", "x"), meta("g", "x", "y"), true)).toEqual(
      owned(meta("g", "x"), meta("g", "x", "y")),
    );
  });

  test("a keyword Places kept beside the line stays known only while it is the one there", () => {
    const was = owned(meta("g"), meta("h"));
    expect(mergedBase(was, meta("g"), meta("g"), meta("h"))).toEqual(owned(meta("g"), meta("h")));
    expect(mergedBase(was, meta("g"), meta("g"), meta("k"))).toEqual(owned(meta("g")));
  });
});

describe("agreeMarks", () => {
  const mark = (
    url: string,
    file: BookmarkMeta | null,
    m: BookmarkMeta | null,
    outside = false,
  ): Mark => ({
    url,
    file,
    fileUrl: file ? url : null,
    meta: m,
    outside,
  });
  const stateOf = (keywords: [string, string][]) =>
    new MetaState({
      keywords: keywords.map(([keyword, url]) => ({ keyword, url })),
      tags: new Map(),
    });

  test("a line that loses Places' keyword falls back to its own, which then is taken", () => {
    const a = mark(U, meta("k"), meta("g", "x"), true);
    const string = mark(U, null, null);
    const b = mark(V, meta("g"), meta("g"));
    const W = "https://w.example/";
    const c = mark(W, meta("h"), meta("k"), true);
    const lost = agreeMarks(
      [a, string, c, b],
      [],
      stateOf([
        ["g", U],
        ["k", W],
      ]),
    );
    expect(lost).toEqual([a, c]);
    expect([a.meta, string.meta, b.meta, c.meta]).toEqual([
      meta("k", "x"),
      null,
      meta("g"),
      meta("h"),
    ]);
  });

  test("a line that loses keeps no keyword when its own is taken too, and a string line none at all", () => {
    const fixed = [{ url: "https://f.example/", meta: meta("k") }];
    const a = mark(U, meta("k"), meta("g", "x"), true);
    const b = mark(V, meta("g"), meta("g"));
    agreeMarks([a, b], fixed, stateOf([["g", U]]));
    expect(a.meta).toEqual(meta(null, "x"));
    const s = mark(U, null, meta("g", "x"));
    agreeMarks([s, mark(V, meta("g"), meta("g"))], [], stateOf([["g", U]]));
    expect(s.meta).toBeNull();
  });

  test("of two lines Places gave one keyword, the one where Places has it wins", () => {
    const p = mark(U, meta("a"), meta("g"), true);
    const q = mark(V, meta("b"), meta("g"), true);
    agreeMarks([p, q], [], stateOf([["g", V]]));
    expect([p.meta, q.meta]).toEqual([meta("a"), meta("g")]);
  });

  test("a line that names the keyword wins over where Places has it, beside a string line", () => {
    const r = mark(U, meta("g"), meta("g"));
    const string = mark(U, null, null);
    const s = mark(V, meta("b"), meta("g"), true);
    agreeMarks([s, r, string], [], stateOf([["g", V]]));
    expect([r.meta, s.meta]).toEqual([meta("g"), meta("b")]);
  });
});
