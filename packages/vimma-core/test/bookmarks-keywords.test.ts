// Whose a keyword is (docs/specs/bookmarks-tags-keywords.md, Behaviour 6, Design decision 5): the
// file removes, replaces or moves only a keyword it set itself, as the base records it by word
// and URL; every other keyword Places holds is the user's, and a line whose bookmark Firefox
// would move or drop one with is held. The sequences of edits by which a file once took a
// keyword set in Firefox are spelled out here; fuzz/bookmarks-keywords.fuzz.test.ts
// draws them at random.
import { describe, expect, test } from "vitest";
import { formatBase, parseBase } from "../src/config/bookmarks-file.ts";
import { type Item, bm, folder, places } from "./bookmarks-merge-fixtures.ts";
import { Store, load } from "./bookmarks-meta-fixtures.ts";
import { type Step, World } from "./fuzz/bookmarks-keywords-model.ts";
import { play } from "./fuzz/bookmarks-keywords-model.ts";
import { EVERYTHING, playPrivate } from "./fuzz/bookmarks-private-model.ts";

const MAIL = "https://a.example/";
const OTHER = "https://b.example/";
const EVIL = "https://d.example/";
const inWork = (...lines: string[]) => `[bookmarks.work]\n${lines.join("\n")}\n`;
const work = (...children: Item[]) => places([folder("work0000", "work", children)]);
const menu = (...children: Item[]) => {
  const tree = places();
  tree.children?.[0]?.children?.push(...children);
  return tree;
};

const mail = (rest = "") => `"mail" = { url = "${MAIL}"${rest} }`;
const evil = `"evil" = { url = "${EVIL}", keyword = "m" }`;
const x = `"x" = "https://c.example/"`;

type Edit = string[] | "forget" | "restart" | "lose";
/** Each sequence starts with the keyword `m` set in Firefox on a bookmark of MAIL in the menu. */
const SEQUENCES: [string, Edit[]][] = [
  [
    "a tag edit, then a line that names the keyword",
    [[mail()], [mail(', tags = ["a"]')], [mail(', tags = ["a"]'), evil]],
  ],
  [
    "the line names the keyword and drops it",
    [[mail(', keyword = "m"')], [mail()], [mail(), evil]],
  ],
  [
    "a new table line in a table that ran before",
    [[x], [x, mail()], [x, mail(', tags = ["a"]')], [x, mail(', tags = ["a"]'), evil]],
  ],
  [
    "a string line turned into a table line",
    [[`"mail" = "${MAIL}"`], [mail()], [mail(', tags = ["a"]')], [mail(', tags = ["a"]'), evil]],
  ],
  [
    "the line gets another URL",
    [
      [mail()],
      [`"mail" = { url = "${OTHER}" }`],
      [`"mail" = { url = "${OTHER}", tags = ["a"] }`],
      [`"mail" = { url = "${OTHER}", tags = ["a"] }`, evil],
    ],
  ],
  [
    "two lines of the URL",
    [
      [mail(), `"mail2" = { url = "${MAIL}" }`],
      [mail(', tags = ["a"]'), `"mail2" = { url = "${MAIL}", tags = ["a"] }`],
      [mail(', tags = ["a"]'), `"mail2" = { url = "${MAIL}", tags = ["a"] }`, evil],
    ],
  ],
  [
    "forget between the edits",
    [
      [mail()],
      "forget",
      [mail(', tags = ["a"]')],
      [mail(', tags = ["b"]')],
      [mail(', tags = ["b"]'), evil],
    ],
  ],
  [
    "a restart between the edits",
    [[mail()], "restart", [mail(', tags = ["a"]')], [mail(', tags = ["a"]'), evil]],
  ],
  [
    "a lost base between the edits",
    [[mail()], "lose", [mail(', tags = ["a"]')], [mail(', tags = ["a"]'), evil]],
  ],
  [
    "the line names another keyword, then one names the first",
    [[mail()], [mail(', keyword = "new"')], [mail(', keyword = "new"'), evil]],
  ],
  [
    "the line names another keyword and drops it",
    [[mail()], [mail(', keyword = "new"')], [mail()], [mail(), evil]],
  ],
  [
    "another keyword on the line and the first on another, in one load",
    [[mail(', keyword = "z"'), evil]],
  ],
  ["the line is removed, then one names the keyword", [[mail()], [x], [x, evil]]],
];

describe("bookmarks.toml: a keyword changed in Firefox while a run applies", () => {
  const home = (...lines: string[]) => `[bookmarks.home]\n${lines.join("\n")}\n`;
  /** `m` set in Firefox on the line's own bookmark; then one edit of the file, with `mid`. */
  const race = (mode: "vimma" | "all", lines: string[], mid: NonNullable<Step["mid"]>) => {
    const w = new World(home());
    w.seed("home", MAIL, "m", false);
    w.seed("menu", OTHER, null, false);
    w.own();
    const steps: Step[] = [
      { act: { kind: "text", text: home(`"mail" = "${MAIL}"`, x) }, mode, hold: -1 },
      { act: { kind: "text", text: home(...lines) }, mode, hold: -1, mid },
    ];
    // play checks after every run that each keyword leads where the user last put it.
    expect(play(w, steps)).toBe(true);
    return w;
  };
  const urls = (w: World) => w.bookmarks().map((n) => n.uri);

  test.each(["vimma", "all"] as const)(
    'write_back = "%s": one the user moves during the run is not moved back, and the line applies',
    (mode) => {
      // The line is held while `m` is at its bookmark's URL; the user's move frees it.
      const w = race(mode, [`"mail" = "${EVIL}"`, x], {
        when: "written",
        act: { kind: "keyword", url: OTHER, word: "m" },
      });
      expect(w.store.keywords.get("m")).toEqual({ url: OTHER, postData: null });
      expect(w.at(MAIL)).toEqual([]);
      expect(w.at(EVIL)).toHaveLength(1);
    },
  );

  test("one the user removes during the run stays removed, and the line applies", () => {
    for (const edit of [[`"mail" = "${EVIL}"`, x], [x]]) {
      const w = race("vimma", edit, { when: "written", act: { kind: "noKeyword", url: MAIL } });
      expect(w.store.keywords.has("m")).toBe(false);
      expect(w.at(MAIL)).toEqual([]);
      expect(w.at(EVIL)).toHaveLength(edit.length - 1);
    }
  });

  test.each(["vimma", "all"] as const)(
    'write_back = "%s": one given after the plan read Places holds the line',
    (mode) => {
      for (const edit of [[`"mail" = "${EVIL}"`, x], [x]]) {
        const w = new World(home(`"mail" = "${MAIL}"`, x));
        w.own();
        const before = urls(w);
        const steps: Step[] = [
          { act: { kind: "quiet" }, mode, hold: -1 },
          {
            act: { kind: "text", text: home(...edit) },
            mode,
            hold: -1,
            mid: { when: "read", act: { kind: "keyword", url: MAIL, word: "m" } },
          },
        ];
        expect(play(w, steps)).toBe(true);
        expect(w.store.keywords.get("m")).toEqual({ url: MAIL, postData: null });
        expect(w.store.at(EVIL).keyword).toBe(null);
        // The write the plan made is not issued: the bookmark is where it was, and the file's
        // line is as the user wrote it.
        expect(w.at(MAIL)).toHaveLength(1);
        expect(w.at(EVIL)).toEqual([]);
        expect(urls(w)).toHaveLength(before.length + 2);
        expect(w.text).toBe(home(...edit));
      }
    },
  );

  test("the file's own keyword, given by the user to the line's new URL meanwhile, is the user's", () => {
    const w = new World(home(`"mail" = { url = "${MAIL}", keyword = "k" }`));
    w.seed("menu", OTHER, null, false);
    w.own();
    const steps: Step[] = [
      { act: { kind: "quiet" }, mode: "vimma", hold: -1 },
      {
        // The run removes k at the old URL before the bookmark moves, and does not set it
        // where another holds it by then.
        act: { kind: "text", text: home(`"mail" = { url = "${OTHER}" }`) },
        mode: "vimma",
        hold: -1,
        mid: { when: "read", act: { kind: "keyword", url: OTHER, word: "k" } },
      },
    ];
    expect(play(w, steps)).toBe(true);
    expect(w.store.keywords.get("k")).toEqual({ url: OTHER, postData: null });
    expect(w.base?.fileKeywords).toBeUndefined();
  });

  // Fuzz seed 736549394 (#2857): the run removed the file's m before its bookmark writes, the
  // user gave m to the same URL again, and the removal of that URL's last bookmark went ahead as
  // if m were still the file's, so Firefox deleted it.
  test.each(["vimma", "all"] as const)(
    'write_back = "%s": the file\'s keyword the run removed, given back by the user, holds its bookmark',
    (mode) => {
      const w = new World(home(`"mail" = "${MAIL}"`, evil));
      w.own();
      const steps: Step[] = [
        { act: { kind: "quiet" }, mode, hold: -1 },
        {
          act: { kind: "text", text: home(`"mail" = "${OTHER}"`) },
          mode,
          hold: -1,
          mid: { when: "between", act: { kind: "keyword", url: EVIL, word: "m" } },
        },
      ];
      expect(play(w, steps)).toBe(true);
      expect(w.store.keywords.get("m")).toEqual({ url: EVIL, postData: null });
      expect(w.at(EVIL)).toHaveLength(1);
      expect(w.at(OTHER)).toHaveLength(1);
      expect(w.base?.fileKeywords).toBeUndefined();
    },
  );
});

describe("bookmarks.toml: the file's keyword beside one of the user's", () => {
  test("goes with its line, though the line's bookmark is held for the user's keyword", () => {
    const from = {
      places: work(bm("mail00000000", "mail", MAIL)),
      store: new Store({ [MAIL]: { keyword: "form", post: "q=%s" } }),
    };
    const one = load(inWork(mail(', keyword = "k"')), from);
    expect(one.store.at(MAIL)).toEqual({ keyword: "k", tags: [], post: "form" });
    const gone = load(inWork(x), { ...one, places: one.tree });
    expect(gone.p.metaOps).toEqual([
      { op: "removeKeyword", url: MAIL, keyword: "k", table: "work" },
    ]);
    expect(gone.p.ops.filter((o) => o.op === "remove")).toEqual([]);
    expect(gone.p.metaWarnings).toEqual([
      {
        line: 0,
        message: `bookmark "mail" kept: keyword form was set at ${MAIL} outside the file; remove or move it in Firefox to remove the bookmark`,
      },
    ]);
    expect(gone.store.at(MAIL)).toEqual({ keyword: null, tags: [], post: "form" });
    expect(gone.base.fileKeywords).toBeUndefined();
    // The same when the line gets another URL: the bookmark stays, and the file's own keyword
    // is at neither URL until the line applies.
    const moved = load(inWork(`"mail" = { url = "${OTHER}", keyword = "k" }`), {
      ...one,
      places: one.tree,
    });
    expect(moved.p.ops).toEqual([]);
    expect(moved.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `kept at ${MAIL}: keyword form was set there outside the file; remove or move it in Firefox to apply this line`,
      },
    ]);
    expect(moved.store.at(MAIL)).toEqual({ keyword: null, tags: [], post: "form" });
    expect(moved.store.at(OTHER).keyword).toBe(null);
    expect(moved.base.fileKeywords).toBeUndefined();
    // Once the user's keyword is gone the line applies, with its keyword.
    const free = moved.store.clone();
    free.keywords.delete("form");
    const later = load(inWork(`"mail" = { url = "${OTHER}", keyword = "k" }`), {
      ...moved,
      places: moved.tree,
      store: free,
    });
    expect(later.p.metaWarnings).toEqual([]);
    expect(later.store.at(OTHER).keyword).toBe("k");
    expect(later.base.fileKeywords).toEqual([{ keyword: "k", url: OTHER }]);
  });

  test("leaves the old URL before its bookmark moves to a URL that has a keyword of the user's", () => {
    const from = {
      places: menu(bm("o", "o", OTHER)),
      store: new Store({ [OTHER]: { keyword: "theirs" } }),
    };
    const one = load(inWork(mail(', keyword = "k"')), from);
    // Places would delete `theirs` and move k over it.
    const moved = load(inWork(`"mail" = "${OTHER}"`), { ...one, places: one.tree });
    expect(moved.store.at(OTHER).keyword).toBe("theirs");
    expect(moved.store.keywords.has("k")).toBe(false);
    expect(moved.base.fileKeywords).toBeUndefined();
  });
});

describe("bookmarks.toml: a keyword set in Firefox stays through these edits", () => {
  for (const mode of ["vimma", "all"] as const) {
    test.each(SEQUENCES)(`write_back = "${mode}": %s`, (_, edits) => {
      const w = new World(inWork());
      w.seed("menu", MAIL, "m", false);
      w.own();
      const steps: Step[] = edits.map((e) => ({
        act: typeof e === "string" ? { kind: e } : { kind: "text", text: inWork(...e) },
        mode,
        hold: -1,
      }));
      // play checks after every run that `m` still leads to MAIL.
      expect(play(w, steps)).toBe(true);
      expect(w.store.keywords.get("m")).toEqual({ url: MAIL, postData: null });
      expect(w.store.at(EVIL).keyword).toBe(null);
    });
  }

  test("the same when the keyword's only bookmark is the line's own", () => {
    for (const edits of [
      // The line's URL changes: Places would take the keyword along to the new URL.
      [[`"mail" = "${MAIL}"`], [`"mail" = "${EVIL}"`]],
      // The line goes: Places would drop the keyword with the URL's last bookmark.
      [[`"mail" = "${MAIL}"`, x], [x], [x, evil]],
    ]) {
      const w = new World(inWork());
      w.seed("home", MAIL, "m", false);
      w.own();
      const text = (lines: string[]) => `[bookmarks.home]\n${lines.join("\n")}\n`;
      const steps: Step[] = edits.map((e) => ({
        act: { kind: "text", text: text(e) },
        mode: "vimma",
        hold: -1,
      }));
      expect(play(w, steps)).toBe(true);
      expect(w.store.keywords.get("m")).toEqual({ url: MAIL, postData: null });
      // The keyword's bookmark is held where the keyword is.
      expect(w.at(MAIL).length).toBeGreaterThan(0);
    }
  });
});

describe("bookmarks.toml: whose a keyword is", () => {
  const outside = () => ({
    places: menu(bm("out", "Outside", MAIL)),
    store: new Store({ [MAIL]: { keyword: "m" } }),
  });

  test("a line that names another keyword does not replace the user's, and says so", () => {
    const one = load(inWork(mail(', keyword = "new"')), outside());
    expect(one.store.at(MAIL).keyword).toBe("m");
    expect(one.p.metaOps).toEqual([]);
    expect(one.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `keyword new not set: ${MAIL} keeps m, set outside the file; remove it in Firefox to use new`,
      },
    ]);
    // Once the user removes it in Firefox, the next run sets the line's.
    one.store.keywords.delete("m");
    const two = load(inWork(mail(', keyword = "new"')), { ...one, places: one.tree });
    expect(two.store.at(MAIL).keyword).toBe("new");
    expect(two.p.metaWarnings).toEqual([]);
    expect(two.base.fileKeywords).toEqual([{ keyword: "new", url: MAIL }]);
  });

  test("a line that names the user's keyword for another URL does not take it", () => {
    const one = load(inWork(mail(), evil), outside());
    expect(one.store.at(MAIL).keyword).toBe("m");
    expect(one.p.metaWarnings).toEqual([
      { line: 3, message: `keyword m belongs to ${MAIL}; not set` },
    ]);
    expect(one.base.fileKeywords).toBeUndefined();
  });

  test("the base records only a keyword a run set; one Places had is the user's", () => {
    // The line names what Places already holds for its URL: nothing is set, nothing recorded.
    const one = load(inWork(mail(', keyword = "m"')), outside());
    expect(one.p.metaOps).toEqual([]);
    expect(one.base.fileKeywords).toBeUndefined();
    // So a line that drops it does not remove it, and says why.
    const two = load(inWork(mail()), { ...one, places: one.tree });
    expect(two.store.at(MAIL).keyword).toBe("m");
    expect(two.p.metaOps).toEqual([]);
    expect(two.p.metaWarnings).toEqual([
      { line: 2, message: "keyword m stays: set outside the file; remove it in Firefox" },
    ]);
    // A line that never named it says nothing.
    const three = load(inWork(mail(', tags = ["a"]')), { ...two, places: two.tree });
    expect(three.p.metaWarnings).toEqual([]);
  });

  test("the file removes, replaces and moves a keyword it set", () => {
    const set = load(inWork(mail(', keyword = "k"')));
    expect(set.base.fileKeywords).toEqual([{ keyword: "k", url: MAIL }]);
    const from = { ...set, places: set.tree };
    const gone = load(inWork(mail()), from);
    expect(gone.store.at(MAIL).keyword).toBe(null);
    expect(gone.base.fileKeywords).toBeUndefined();
    const replaced = load(inWork(mail(', keyword = "z"')), from);
    expect(replaced.store.at(MAIL).keyword).toBe("z");
    expect(replaced.base.fileKeywords).toEqual([{ keyword: "z", url: MAIL }]);
    const moved = load(
      inWork(mail(', keyword = "z"'), `"b" = { url = "${OTHER}", keyword = "k" }`),
      from,
    );
    expect(moved.store.at(OTHER).keyword).toBe("k");
    expect(moved.store.at(MAIL).keyword).toBe("z");
    expect(moved.p.metaWarnings).toEqual([]);
    expect(moved.base.fileKeywords).toEqual([
      { keyword: "k", url: OTHER },
      { keyword: "z", url: MAIL },
    ]);
  });

  test("the file's own keyword follows its line's new URL", () => {
    const set = load(inWork(mail(', keyword = "k"')));
    const moved = load(inWork(`"mail" = { url = "${OTHER}", keyword = "k" }`), {
      ...set,
      places: set.tree,
    });
    // The run moves it itself, around the bookmark's write: Places finds none to take along.
    expect(moved.p.metaOps).toEqual([
      { op: "removeKeyword", url: MAIL, keyword: "k", table: "work" },
      { op: "setKeyword", url: OTHER, keyword: "k", table: "work", line: 2 },
    ]);
    expect(moved.p.ownKeywords).toEqual([{ keyword: "k", url: MAIL }]);
    expect(moved.store.at(OTHER).keyword).toBe("k");
    expect(moved.base.fileKeywords).toEqual([{ keyword: "k", url: OTHER }]);
  });

  test("a keyword Places moved, dropped or gave POST data is the file's no more", () => {
    const set = load(inWork(mail(', keyword = "k"')), {
      places: menu(bm("o", "o", OTHER)),
    });
    // The user gives the word to another bookmark in Firefox.
    const moved = set.store.clone();
    moved.keywords.set("k", { url: OTHER, postData: null });
    const one = load(inWork(mail(', keyword = "k"')), { ...set, places: set.tree, store: moved });
    expect(one.store.at(OTHER).keyword).toBe("k");
    expect(one.p.metaWarnings).toEqual([
      { line: 2, message: `keyword k belongs to ${OTHER}; not set` },
    ]);
    expect(one.base.fileKeywords).toBeUndefined();
    // And gives it back to the line's URL: Places holds what the file set, so it is the file's.
    const back = load(inWork(mail()), { ...set, places: set.tree });
    expect(back.store.at(MAIL).keyword).toBe(null);
    // With POST data it is another keyword, which no line touches.
    const post = set.store.clone();
    post.keywords.set("k", { url: MAIL, postData: "q=%s" });
    const two = load(inWork(mail()), { ...set, places: set.tree, store: post });
    expect(two.p.metaOps).toEqual([]);
    expect(two.store.at(MAIL).post).toBe("k");
    expect(two.base.fileKeywords).toBeUndefined();
  });

  test("a record that Places does not bear out gives the file nothing", () => {
    const forged = (fileKeywords: unknown) => {
      const from = outside();
      const one = load(inWork(mail()), from);
      return { ...one, places: one.tree, base: { ...one.base, fileKeywords } as typeof one.base };
    };
    // The record names the word for another URL than Places has it at.
    const elsewhere = load(inWork(mail(), evil), forged([{ keyword: "m", url: EVIL }]));
    expect(elsewhere.store.at(MAIL).keyword).toBe("m");
    expect(elsewhere.base.fileKeywords).toBeUndefined();
    // A URL that is spelled otherwise than Places stores it is another URL.
    const spelled = load(inWork(mail()), forged([{ keyword: "m", url: "https://A.example" }]));
    expect(spelled.store.at(MAIL).keyword).toBe("m");
    // A record that is not a list of words and URLs is no base at all.
    const stored = { version: 1, source: "bookmarks.toml", tables: [] };
    for (const bad of [{}, "m", [{ keyword: "m" }], [{ keyword: 1, url: MAIL }], [["m", MAIL]]]) {
      expect(parseBase(JSON.stringify({ ...stored, fileKeywords: bad }))).toBeNull();
    }
    const good = { ...stored, fileKeywords: [{ keyword: "k", url: MAIL }] };
    expect(parseBase(formatBase(good as never))).toEqual(good);
  });

  test("a line's new URL and a line's removal leave the user's keyword and its bookmark", () => {
    // The keyword's only bookmark is the line's own, in the table's folder.
    const from = () => ({
      places: work(bm("mail00000000", "mail", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
    });
    const one = load(inWork(`"mail" = "${MAIL}"`), from());
    const urls = (t: Item) => (t.children?.[1]?.children?.[0]?.children ?? []).map((n) => n.uri);
    expect(urls(one.tree)).toEqual([MAIL]);
    // Places moves a bookmark's keywords to its new URL, and this one is not the file's: the
    // line is held, with no write for its bookmark.
    const there = load(inWork(`"mail" = "${EVIL}"`), { ...one, places: one.tree });
    expect(there.p.ownKeywords).toEqual([]);
    expect(there.p.ops).toEqual([]);
    expect(there.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `kept at ${MAIL}: keyword m was set there outside the file; remove or move it in Firefox to apply this line`,
      },
    ]);
    expect(there.store.at(MAIL).keyword).toBe("m");
    expect(there.store.at(EVIL).keyword).toBe(null);
    expect(urls(there.tree)).toEqual([MAIL]);
    expect(there.base.tables[0]?.entries).toEqual([
      {
        path: ["mail"],
        kind: "bookmark",
        url: MAIL,
        guid: "mail00000000",
        meta: { owned: false, keyword: "m", tags: [] },
        inPlaces: { url: MAIL, name: "mail", parent: "", held: true },
      },
    ]);
    // Places drops the keywords of a URL with its last bookmark: the bookmark is kept.
    const gone = load(inWork(x), { ...one, places: one.tree });
    expect(gone.p.ownKeywords).toEqual([]);
    expect(gone.p.ops.filter((o) => o.op === "remove")).toEqual([]);
    expect(gone.p.metaWarnings).toEqual([
      {
        line: 0,
        message: `bookmark "mail" kept: keyword m was set at ${MAIL} outside the file; remove or move it in Firefox to remove the bookmark`,
      },
    ]);
    expect(gone.store.at(MAIL).keyword).toBe("m");
    expect(urls(gone.tree)).toContain(MAIL);
    // Neither run made it the file's.
    const later = load(inWork(x, evil), { ...gone, places: gone.tree });
    expect(later.store.at(MAIL).keyword).toBe("m");
    expect(later.p.metaWarnings).toContainEqual({
      line: 3,
      message: `keyword m belongs to ${MAIL}; not set`,
    });
    // Once the user removes the keyword in Firefox, the bookmark goes as the file says.
    const free = gone.store.clone();
    free.keywords.delete("m");
    const done = load(inWork(x), { ...gone, places: gone.tree, store: free });
    expect(done.p.metaWarnings).toEqual([]);
    expect(urls(done.tree)).not.toContain(MAIL);
  });

  test("a held line's place in its folder follows the file; only its URL waits", () => {
    const one = load(inWork(`"mail" = "${MAIL}"`), {
      places: work(bm("mail00000000", "mail", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
    });
    const two = load(inWork(`"mail" = "${EVIL}"`, x), { ...one, places: one.tree });
    expect(two.p.metaWarnings).toHaveLength(1);
    const three = load(inWork(x, `"mail" = "${EVIL}"`), { ...two, places: two.tree });
    // A name and a place move no keyword, and the base says of them what Places has.
    expect(three.p.ops.map((o) => o.op)).toEqual(["reorder"]);
    expect(three.base.tables[0]?.entries.find((e) => e.guid === "mail00000000")).toEqual({
      path: ["mail"],
      kind: "bookmark",
      url: MAIL,
      guid: "mail00000000",
      meta: { owned: false, keyword: "m", tags: [] },
      inPlaces: { url: MAIL, name: "mail", parent: "", held: true },
    });
    expect(three.store.at(MAIL).keyword).toBe("m");
  });

  test("a held bookmark keeps the folder it is in, and the rest of the folder goes", () => {
    const one = load(inWork(`"f/mail" = "${MAIL}"`, `"f/other" = "${OTHER}"`, x));
    const store = one.store.clone();
    store.insert("m", MAIL);
    const two = load(inWork(x), { ...one, places: one.tree, store });
    const f = two.tree.children?.[1]?.children?.[0]?.children?.find((n) => n.title === "f");
    expect(f?.children?.map((n) => n.uri)).toEqual([MAIL]);
    expect(two.p.metaWarnings).toEqual([
      {
        line: 0,
        message: `bookmark "mail" kept: keyword m was set at ${MAIL} outside the file; remove or move it in Firefox to remove the bookmark`,
      },
    ]);
    // The base still knows both, so the merge of write_back = "all" writes no line for them.
    expect(two.base.tables[0]?.entries.map((e) => e.path.join("/")).sort()).toEqual([
      "f",
      "f/mail",
      "x",
    ]);
    // Once the keyword is gone, the folder goes with its bookmark.
    const free = two.store.clone();
    free.keywords.delete("m");
    const three = load(inWork(x), { ...two, places: two.tree, store: free });
    expect(JSON.stringify(three.tree)).not.toContain(MAIL);
    expect(three.base.tables[0]?.entries.map((e) => e.path.join("/"))).toEqual(["x"]);
  });

  test("a removal that would make Firefox delete a keyword elsewhere is held", () => {
    // `orph` is the keyword of a URL without a bookmark. Firefox deletes every such keyword
    // when a bookmark goes whose own URL has one, and fails the removal after it is done.
    const from = {
      places: work(bm("mail00000000", "mail", MAIL), bm("b00000000000", "b", OTHER)),
      store: new Store({ [MAIL]: { keyword: "form", post: "q=%s" }, [EVIL]: { keyword: "orph" } }),
    };
    const both = `"b" = "${OTHER}"`;
    const one = load(inWork(`"mail" = "${MAIL}"`, `"mail2" = "${MAIL}"`, both), from);
    const two = load(inWork(`"mail" = "${MAIL}"`, both), { ...one, places: one.tree });
    expect(two.p.ops).toEqual([]);
    expect(two.p.metaWarnings).toEqual([
      {
        line: 0,
        message: `bookmark "mail2" kept: Firefox would delete keyword orph of ${EVIL} with it; bookmark that page first`,
      },
    ]);
    expect(two.store.keywords.get("orph")).toEqual({ url: EVIL, postData: null });
    // A bookmark whose URL has no keyword goes: Firefox looks at none then.
    const three = load(inWork(`"mail" = "${MAIL}"`), { ...two, places: two.tree });
    expect(three.p.ops.filter((o) => o.op === "remove")).toHaveLength(1);
    expect(three.store.keywords.get("orph")).toEqual({ url: EVIL, postData: null });
  });

  test("a keyword at the URL a line moves to stays, and so does one with POST data", () => {
    const one = load(inWork(`"a" = "${MAIL}"`, `"b" = "${OTHER}"`), {
      places: work(bm("a00000000000", "a", MAIL), bm("b00000000000", "b", OTHER)),
      store: new Store({ [MAIL]: { keyword: "form", post: "q=%s" }, [OTHER]: { keyword: "o" } }),
    });
    // Places would delete `o` at the new URL and bring `form` along: the line is held.
    const two = load(inWork(`"a" = "${OTHER}"`, `"b" = "${OTHER}"`), { ...one, places: one.tree });
    expect(two.p.ops).toEqual([]);
    expect(two.store.at(OTHER)).toEqual({ keyword: "o", tags: [] });
    expect(two.store.keywords.get("form")).toEqual({ url: MAIL, postData: "q=%s" });
  });

  test("the file's keyword gives way to the user's at the URL its line moves to", () => {
    const one = load(inWork(`"a" = { url = "${MAIL}", keyword = "k" }`), {
      places: menu(bm("o", "o", OTHER)),
      store: new Store({ [OTHER]: { keyword: "o" } }),
    });
    const two = load(inWork(`"a" = { url = "${OTHER}", keyword = "k" }`), {
      ...one,
      places: one.tree,
    });
    expect(two.store.at(OTHER).keyword).toBe("o");
    expect(two.store.keywords.has("k")).toBe(false);
    expect(two.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `keyword k not set: ${OTHER} keeps o, set outside the file; remove it in Firefox to use k`,
      },
    ]);
    expect(two.base.fileKeywords).toBeUndefined();
  });

  test("a warning does not name a keyword a private window gave", () => {
    const from = outside();
    const one = load(inWork(mail()), from);
    const two = load(inWork(mail(', keyword = "new"')), {
      ...one,
      places: one.tree,
      base: { ...one.base, withheld: { keywords: ["m"], tags: [] } },
    });
    expect(two.store.at(MAIL).keyword).toBe("m");
    expect(two.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `keyword new not set: ${MAIL} keeps one set outside the file; remove it in Firefox to use new`,
      },
    ]);
  });
});

// A bookmark a keyword holds (Behaviour 6) keeps what a private window gave it in Places: the
// run cannot put it back. Its mark stays until a run does, so that no later merge, takeover or
// `:bookmarks forget` writes that value to the file (docs/specs/bookmarks-file.md, Behaviour 12).
describe("bookmarks.toml: a held bookmark keeps its mark until it is resolved", () => {
  const home = (...lines: string[]) =>
    `[bookmarks.work]\n\n[bookmarks.home]\n${lines.join("\n")}\n`;
  const run = (mode: "all" | "vimma"): Omit<Step, "act"> => ({ mode, hold: -1 });

  test("a bookmark held without a line, whose URL a private window changed, stays out of a later merge", () => {
    const w = new World(home(`"b10" = "${MAIL}"`));
    w.seed("home", MAIL, "m", false);
    w.own();
    const steps: Step[] = [
      { act: { kind: "quiet" }, ...run("vimma") },
      { act: { kind: "private", what: "url", pick: 0, where: "work" }, ...run("all") },
      { act: { kind: "lose" }, ...run("all") },
      { act: { kind: "private", what: "url", pick: 0, where: "work" }, ...run("all"), waits: true },
      { act: { kind: "private", what: "title", pick: 1, where: "work" }, ...run("vimma") },
      { act: { kind: "keyword", url: MAIL, word: "m" }, ...run("all") },
    ];
    // play checks after every run that no value a private window gave is in the file.
    expect(play(w, steps)).toBe(true);
    expect(w.text).not.toContain("private.example");
  });

  test.each(["all", "vimma"] as const)(
    "a line held at the URL a private window gave its bookmark stays out of the file after forget (%s)",
    (mode) => {
      const w = new World(`[bookmarks.home]\n"mail" = "${MAIL}"\n`);
      w.seed("home", MAIL, "m", false);
      w.own();
      const steps: Step[] = [
        { act: { kind: "quiet" }, ...run(mode) },
        // The bookmark the first run took over, whose keyword its new URL takes along.
        { act: { kind: "private", what: "url", pick: 1, where: "home" }, ...run(mode) },
        { act: { kind: "forget" }, ...run(mode) },
        {
          act: { kind: "text", text: `[bookmarks.home]\n"mail" = "${MAIL}"\n"x" = "${OTHER}"\n` },
          ...run(mode),
        },
      ];
      expect(play(w, steps)).toBe(true);
      expect(w.text).not.toContain("private.example");
    },
  );
});

// A bookmark a private window renamed and then moved out of the mirrored folders keeps that
// title in Places, where no run reaches it (Behaviour 21), so its mark stays. `:bookmarks forget`
// then lists it, and a normal window moving it back while nothing is followed does not bring the
// title into the file (docs/specs/bookmarks-file.md, Behaviour 12).
describe("bookmarks.toml: a bookmark a private window moved out of the mirrored folders", () => {
  const both = (...home: string[]) => `[bookmarks.work]\n\n[bookmarks.home]\n${home.join("\n")}\n`;

  test.each(["all", "vimma"] as const)(
    "keeps the title that window gave it out of the file after forget and a move back (%s)",
    (mode) => {
      const w = new World(both(`"b10" = "${MAIL}"`));
      w.own();
      const all = (act: Step["act"]): Step => ({ act, mode: "all", hold: -1 });
      const steps: Step[] = [
        all({ kind: "quiet" }),
        { ...all({ kind: "private", what: "title", pick: 0, where: "work" }), waits: true },
        { act: { kind: "private", what: "move", pick: 0, where: "menu" }, mode, hold: -1 },
        all({ kind: "forget" }),
        // A normal window moves it into a mirrored folder while the mirror is off.
        all({ kind: "move", pick: 0, where: "work" }),
        all({ kind: "file", what: "value", pick: 0, url: OTHER, meta: null }),
      ];
      // play checks after every run that no title a private window gave is in the file.
      expect(play(w, steps)).toBe(true);
      expect(w.text).not.toContain("secret");
    },
  );
});

// After `:bookmarks forget` or a lost base, the run that takes the folder over gives a line whose
// bookmark's URL holds the user's keyword a new bookmark at the line's URL, and keeps the old one
// (Behaviour 6). The base enters the kept one under the name the merge gives it, so that no merge
// of `write_back = "all"` reads it as made in Firefox and writes it as a line.
describe("bookmarks.toml: a bookmark a takeover keeps beside a line of its name", () => {
  const both = (work: string) => `[bookmarks.work]\n${work}\n\n[bookmarks.home]\n`;

  test("is entered in the base, and no merge writes it as a line", () => {
    const w = new World(both(`"b00" = { url = "${MAIL}", keyword = "m" }`));
    w.own();
    const all = (act: Step["act"]): Step => ({ act, mode: "all", hold: -1 });
    const steps: Step[] = [
      all({ kind: "quiet" }),
      all({ kind: "forget" }),
      all({ kind: "file", what: "value", pick: 0, url: EVIL, meta: null }),
      all({ kind: "file", what: "value", pick: 0, url: MAIL, meta: null }),
    ];
    expect(play(w, steps.slice(0, 3))).toBe(true);
    const kept = w.at(MAIL)[0]!;
    expect(w.base?.tables.find((t) => t.name === "work")?.entries).toContainEqual({
      path: ["b00 (2)"],
      kind: "bookmark",
      url: MAIL,
      guid: kept.guid,
      meta: { owned: false, keyword: "m", tags: [] },
      inPlaces: { url: MAIL, name: "b00", parent: "", held: true },
    });
    expect(play(w, steps.slice(3))).toBe(true);
    // The line gets back its old URL; the user's keyword stays in Places, out of the line.
    expect(w.text).toBe(both(`"b00" = "${MAIL}"`));
    expect(w.store.at(MAIL).keyword).toBe("m");
  });
});

// A private window's new URL for a bookmark outside the mirrored folders takes its URL's keyword
// along (keywords.reassign), and Firefox names every bookmark of the URL it left in the keyword
// event, which the mirror marks as the private window's (Behaviour 16): the line of that URL
// keeps the keyword it names, and the next merge writes no removal.
describe("bookmarks.toml: a keyword a private window's new URL takes from a line's URL", () => {
  const home = (...lines: string[]) =>
    `[bookmarks.work]\n\n[bookmarks.home]\n${lines.join("\n")}\n`;

  test("the line keeps its keyword", () => {
    const w = new World(home(`"mail" = { url = "${MAIL}", keyword = "m" }`));
    // The menu's bookmark of the line's URL, with the keyword the line names.
    w.seed("menu", MAIL, "m", false);
    w.own();
    const steps: Step[] = [
      { act: { kind: "quiet" }, mode: "all", hold: -1 },
      // The menu's bookmark (the second by guid) gets a new URL in a private window.
      { act: { kind: "private", what: "url", pick: 1, where: "work" }, mode: "all", hold: -1 },
      { act: { kind: "quiet" }, mode: "all", hold: -1 },
    ];
    expect(play(w, steps)).toBe(true);
    expect(w.text).toBe(home(`"mail" = { url = "${MAIL}", keyword = "m" }`));
    expect(w.text).not.toContain("private.example");
  });
});

// Design decision 22: a keyword that stands in place of the one a line names is the user's, and
// so is the one a normal window puts in its place. The line keeps its own keyword, which is set
// once the URL is free; the new keyword is not written.
describe("bookmarks.toml: a normal window's keyword in place of a line's stand-in", () => {
  type PrivateStep = Parameters<typeof playPrivate>[3][number];
  const B = "https://b.example/";
  const C = "https://c.example/";
  const quiet: PrivateStep = { act: { kind: "quiet" }, mode: "all", hold: -1, restart: false };
  const keyword = (
    priv: boolean,
    url: typeof MAIL | typeof B | typeof C,
    mode: "all" | "vimma" = "all",
  ): PrivateStep => ({
    act: { kind: "keyword" as const, priv, url, name: null },
    mode,
    hold: -1,
    restart: false,
  });

  test("after a private window's keyword", () => {
    const w = playPrivate(
      EVERYTHING,
      [[], []],
      [{ where: "home", url: B, keyword: "g", tags: [] }],
      [keyword(true, B), keyword(false, B), quiet],
    );
    expect(w?.text).toContain(`{ url = "${B}", keyword = "g" }`);
  });

  test("after a normal window's keyword beside a line the file gave its own", () => {
    const value = (meta: "g" | null): PrivateStep => ({
      act: {
        kind: "file" as const,
        what: "value" as const,
        pick: 0,
        url: null,
        meta: meta === null ? null : { keyword: meta, tags: [] },
      },
      mode: "all" as const,
      hold: -1,
      restart: false,
    });
    const w = playPrivate(
      EVERYTHING,
      [[[C, null]], []],
      [],
      [keyword(false, C), value("g"), keyword(false, C), value(null)],
    );
    expect(w?.text).toContain(`"b0" = "${C}"`);
  });

  test('after a keyword given under write_back = "vimma"', () => {
    const w = playPrivate(
      { ...EVERYTHING, modes: ["all", "vimma"] },
      [[[MAIL, { keyword: "g", tags: [] }]], []],
      [],
      [keyword(false, MAIL, "vimma"), keyword(false, MAIL)],
    );
    expect(w?.text).toContain(`{ url = "${MAIL}", keyword = "g" }`);
  });
});

// A paused table's bookmarks stay as they are, and so does what their URLs hold: a line of
// another table that leaves a URL whose keyword a paused table's line owns keeps its bookmark at
// that URL until the pause ends, rather than take the keyword along or have it removed.
describe("bookmarks.toml: a paused table's keyword at a URL another line leaves", () => {
  const B = "https://b.example/";
  const both = (work: string, home: string) =>
    `[bookmarks.work]\n${work}\n\n[bookmarks.home]\n${home}\n`;
  const own = `"b10" = { url = "${MAIL}", keyword = "m" }`;

  test("stays, and the line is held until the pause ends", () => {
    const w = new World(both(`"b00" = "${MAIL}"`, own));
    w.own();
    const steps: Step[] = [
      { act: { kind: "quiet" }, mode: "all", hold: -1 },
      // "home" is paused (hold 1) while the work line gets a new URL.
      { act: { kind: "text", text: both(`"b00" = "${B}"`, own) }, mode: "all", hold: 1 },
      { act: { kind: "quiet" }, mode: "all", hold: -1 },
    ];
    expect(play(w, steps)).toBe(true);
    expect(w.text).toBe(both(`"b00" = "${B}"`, own));
    expect(w.store.at(MAIL).keyword).toBe("m");
    expect(w.at(B)).toHaveLength(1);
  });
});
