// bookmarks.toml's mirror with keywords and tags (docs/specs/bookmarks-file.md,
// docs/specs/bookmarks-tags-keywords.md): the edges of the plan's last part, each pinned where a
// branch decides. A bookmark whose removal a keyword holds (Behaviour 6), its warning and its
// base entry; the question a large removal asks; the order of a folder; a paused table's
// keywords; and the file's keywords that go with their lines (Behaviour 10).
import { describe, expect, test } from "vitest";
import { type MirrorPlan, parseBookmarksFile, planMirror } from "../src/config/bookmarks-file.ts";
import { type Item, bm, folder, places } from "./bookmarks-merge-fixtures.ts";
import { Store, plan } from "./bookmarks-meta-fixtures.ts";

const MAIL = "https://a.example/";
const OTHER = "https://b.example/";
const THIRD = "https://c.example/";
const work = (...children: Item[]) => places([folder("W", "work", children)]);
type Entry = MirrorPlan["base"]["tables"][number]["entries"][number];
const workBase = (entries: Entry[], more: Partial<MirrorPlan["base"]> = {}) => ({
  tables: [{ name: "work", folder: "W", meta: true as const, entries }],
  ...more,
});
/** The parts of a plan that say what it writes and what it keeps. */
const parts = (p: MirrorPlan) => ({
  ops: p.ops,
  metaOps: p.metaOps,
  metaWarnings: p.metaWarnings.map((w) => w.message),
  held: p.held,
  entries: p.base.tables.map((t) => [t.name, t.entries]),
});
const kept = (title: string, word: string, at: string) =>
  `bookmark "${title}" kept: ${word} was set ${at} outside the file; remove or move it in Firefox to remove the bookmark`;
const heldAt = (url: string, name: string, parent = "") => ({
  url,
  name,
  parent,
  held: true as const,
});
const theirs = (keyword: string) => ({ owned: false, keyword, tags: [] });
const mailEntry: Entry = { path: ["mail"], kind: "bookmark", url: MAIL, guid: "M" };

describe("a bookmark whose removal a keyword holds", () => {
  test("is named as the file had it, with the keyword and its page", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("M", "post", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase([mailEntry]),
    });
    expect(parts(p)).toEqual({
      ops: [],
      metaOps: [],
      metaWarnings: [kept("mail", "keyword m", `at ${MAIL}`)],
      held: ["M"],
      entries: [["work", [{ ...mailEntry, inPlaces: heldAt(MAIL, "post"), meta: theirs("m") }]]],
    });
  });

  test("a private window's keyword is not named, nor its page", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("M", "mail", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase([mailEntry]),
      putBackGuids: new Set(["M"]),
    });
    expect(parts(p).metaWarnings).toEqual([kept("mail", "a keyword", "for it")]);
    expect(p.base.withheld).toEqual({ keywords: ["m"], tags: [] });
  });

  test("one the base does not know is named by its title, and entered as Places has it", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("X", " x ", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase([]),
    });
    expect(parts(p)).toEqual({
      ops: [],
      metaOps: [],
      metaWarnings: [kept("x", "keyword m", `at ${MAIL}`)],
      held: ["X"],
      entries: [
        [
          "work",
          [
            {
              path: ["x"],
              kind: "bookmark",
              url: MAIL,
              guid: "X",
              inPlaces: heldAt(MAIL, " x "),
              meta: theirs("m"),
            },
          ],
        ],
      ],
    });
  });

  test("one a private window made is not named at all", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("X", "x", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase([]),
      putBackGuids: new Set(["X"]),
    });
    expect(parts(p).metaWarnings).toEqual([
      "a bookmark was kept: a keyword was set for it outside the file; remove or move it in Firefox to remove the bookmark",
    ]);
  });

  const ownLine = `[bookmarks.work]\n"a" = { url = "${MAIL}", keyword = "m" }\n`;
  const ownEntry: Entry = {
    path: ["a"],
    kind: "bookmark",
    url: MAIL,
    guid: "A",
    meta: { owned: true, keyword: "m", tags: [] },
  };
  const elsewhere = (keyword: string) =>
    plan(ownLine, {
      places: work(bm("A", "a", MAIL), bm("D", "dup", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" }, [OTHER]: { keyword } }),
      base: workBase([ownEntry], { fileKeywords: [{ keyword: "m", url: MAIL }] }),
    });

  test("a keyword of a page without a bookmark, which the removal would delete, holds it", () => {
    expect(parts(elsewhere("o"))).toEqual({
      ops: [],
      metaOps: [],
      metaWarnings: [
        `bookmark "dup" kept: Firefox would delete keyword o of ${OTHER} with it; bookmark that page first`,
      ],
      held: ["D"],
      entries: [
        [
          "work",
          [
            ownEntry,
            {
              path: ["dup"],
              kind: "bookmark",
              url: MAIL,
              guid: "D",
              inPlaces: heldAt(MAIL, "dup"),
              meta: theirs("m"),
            },
          ],
        ],
      ],
    });
  });

  test("a keyword the file's rules refuse is not named, nor its page", () => {
    expect(parts(elsewhere("o.x")).metaWarnings).toEqual([
      `bookmark "dup" kept: Firefox would delete a keyword of a page without a bookmark with it; bookmark that page first`,
    ]);
  });

  const docs: Entry[] = [
    { path: ["docs"], kind: "folder", guid: "D" },
    { path: ["docs", "mail"], kind: "bookmark", url: MAIL, guid: "M" },
  ];
  const inDocs = () => work(folder("D", "docs", [bm("M", "mail", MAIL)]));
  const docsKept = [
    [
      "work",
      [
        { ...docs[0], inPlaces: heldAt("", "docs") },
        { ...docs[1], inPlaces: heldAt(MAIL, "mail", "D"), meta: theirs("m") },
      ],
    ],
  ];

  test("keeps the folders above it and their base entries", () => {
    const p = plan("[bookmarks.work]\n", {
      places: inDocs(),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase(docs),
    });
    expect(parts(p)).toEqual({
      ops: [],
      metaOps: [],
      metaWarnings: [kept("mail", "keyword m", `at ${MAIL}`)],
      held: ["M", "D"],
      entries: docsKept,
    });
  });

  test("keeps its table's base when the file no longer has the table", () => {
    const p = plan("", {
      places: inDocs(),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase(docs),
    });
    expect(parts(p)).toEqual({
      ops: [],
      metaOps: [],
      metaWarnings: [kept("mail", "keyword m", `at ${MAIL}`)],
      held: ["M", "D", "W"],
      entries: docsKept,
    });
    expect(p.base.tables[0]?.meta).toBe(true);
  });

  test("in a folder the base does not know: the folder is entered first, by its title", () => {
    const p = plan(`[bookmarks.work]\n"x" = "${OTHER}"\n`, {
      places: work(
        bm("K", "x", OTHER),
        folder("F", "f", [bm("X", "x", MAIL), bm("Y", "y", THIRD)]),
      ),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase([{ path: ["x"], kind: "bookmark", url: OTHER, guid: "K" }]),
    });
    expect(parts(p)).toEqual({
      ops: [{ op: "remove", guid: "Y" }],
      metaOps: [],
      metaWarnings: [kept("x", "keyword m", `at ${MAIL}`)],
      held: ["X", "F"],
      entries: [
        [
          "work",
          [
            { path: ["x"], kind: "bookmark", url: OTHER, guid: "K" },
            { path: ["f"], kind: "folder", guid: "F", inPlaces: heldAt("", "f") },
            {
              path: ["f", "x"],
              kind: "bookmark",
              url: MAIL,
              guid: "X",
              inPlaces: heldAt(MAIL, "x", "F"),
              meta: theirs("m"),
            },
          ],
        ],
      ],
    });
  });

  test("beside a line's bookmark of its name it is entered under the next free name", () => {
    const p = plan(`[bookmarks.work]\n"x" = "${OTHER}"\n`, {
      places: work(bm("K", "x", OTHER), bm("X", "x", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase([{ path: ["x"], kind: "bookmark", url: OTHER, guid: "K" }]),
    });
    expect(p.base.tables[0]?.entries.map((e) => e.path)).toEqual([["x"], ["x (2)"]]);
  });
});

describe("a held bookmark's base entries", () => {
  const S = () => new Store({ [MAIL]: { keyword: "m" } });
  const B = (path: string[], url: string, guid: string): Entry => ({
    path,
    kind: "bookmark",
    url,
    guid,
  });
  const F = (path: string[], guid: string): Entry => ({ path, kind: "folder", guid });
  const table = (name: string, guid: string, entries: Entry[], meta = true) => ({
    name,
    folder: guid,
    ...(meta ? { meta: true as const } : {}),
    entries,
  });
  const mailKept = (path: string[], parent: string): Entry => ({
    ...B(path, MAIL, "M"),
    inPlaces: heldAt(MAIL, path.at(-1) as string, parent),
    meta: theirs("m"),
  });

  test("every folder above it is kept, however deep", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(folder("D", "docs", [folder("S", "sub", [bm("M", "mail", MAIL)])])),
      store: S(),
      base: workBase([
        F(["docs"], "D"),
        F(["docs", "sub"], "S"),
        B(["docs", "sub", "mail"], MAIL, "M"),
      ]),
    });
    expect(p.held).toEqual(["M", "S", "D"]);
    expect(p.base.tables).toEqual([
      table("work", "W", [
        { ...F(["docs"], "D"), inPlaces: heldAt("", "docs") },
        { ...F(["docs", "sub"], "S"), inPlaces: heldAt("", "sub", "D") },
        mailKept(["docs", "sub", "mail"], "S"),
      ]),
    ]);
  });

  test("a table the file dropped with nothing held stays out of the base", () => {
    const p = plan("[bookmarks.work]\n", {
      places: places([
        folder("W", "work", [bm("M", "mail", MAIL)]),
        folder("H", "home", [bm("Y", "y", OTHER)]),
      ]),
      store: S(),
      base: {
        tables: [
          table("work", "W", [B(["mail"], MAIL, "M")]),
          table("home", "H", [B(["y"], OTHER, "Y")]),
        ],
      },
    });
    expect(p.ops).toEqual([{ op: "remove", guid: "Y" }]);
    expect(p.base.tables).toEqual([table("work", "W", [mailKept(["mail"], "")])]);
  });

  test("a dropped table's base from before keywords and tags keeps saying so", () => {
    const p = plan("", {
      places: work(bm("M", "mail", MAIL)),
      store: S(),
      base: { tables: [table("work", "W", [B(["mail"], MAIL, "M")], false)] },
    });
    expect(p.base.tables).toEqual([table("work", "W", [mailKept(["mail"], "")], false)]);
  });

  test("a folder that is still a line is entered once", () => {
    const p = plan(`[bookmarks.work]\n"docs/x" = "${OTHER}"\n`, {
      places: work(folder("D", "docs", [bm("X", "x", OTHER), bm("M", "mail", MAIL)])),
      store: S(),
      base: workBase([
        F(["docs"], "D"),
        B(["docs", "x"], OTHER, "X"),
        B(["docs", "mail"], MAIL, "M"),
      ]),
    });
    expect(p.base.tables).toEqual([
      table("work", "W", [
        F(["docs"], "D"),
        B(["docs", "x"], OTHER, "X"),
        mailKept(["docs", "mail"], "D"),
      ]),
    ]);
  });

  test("its entry says what Places holds for its URL now, not what the base had", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("M", "mail", MAIL)),
      store: S(),
      base: workBase([{ ...B(["mail"], MAIL, "M"), meta: theirs("old") }]),
    });
    expect(p.base.tables[0]?.entries).toEqual([mailKept(["mail"], "")]);
  });

  test("a folder without a title in Places is held under the name the file had", () => {
    const untitled: Item = { guid: "D", typeCode: 2, children: [bm("M", "mail", MAIL)] };
    const p = plan("[bookmarks.work]\n", {
      places: work(untitled),
      store: S(),
      base: workBase([F(["docs"], "D"), B(["docs", "mail"], MAIL, "M")]),
    });
    expect(p.base.tables[0]?.entries).toEqual([
      { ...F(["docs"], "D"), inPlaces: heldAt("", "") },
      mailKept(["docs", "mail"], "D"),
    ]);
  });

  test("one the base does not know, in a line's folder renamed in Firefox, takes the line's path", () => {
    const p = plan(`[bookmarks.work]\n"docs/x" = "${OTHER}"\n`, {
      places: work(folder("D", "renamed", [bm("X", "x", OTHER), bm("N", "new", MAIL)])),
      store: S(),
      base: workBase([F(["docs"], "D"), B(["docs", "x"], OTHER, "X")]),
    });
    expect(p.ops).toEqual([{ op: "update", guid: "D", title: "docs" }]);
    expect(p.base.tables[0]?.entries).toEqual([
      F(["docs"], "D"),
      B(["docs", "x"], OTHER, "X"),
      {
        ...B(["docs", "new"], MAIL, "N"),
        inPlaces: heldAt(MAIL, "new", "D"),
        meta: theirs("m"),
      },
    ]);
  });

  test("its name is made unique only among the items of its own folder and kind", () => {
    const p = plan(`[bookmarks.work]\n"ab/x" = "${OTHER}"\n"x/y" = "${THIRD}"\n`, {
      places: work(
        folder("AB", "ab", [bm("X", "x", OTHER)]),
        folder("XF", "x", [bm("Y", "y", THIRD)]),
        folder("A", "a", [folder("Bf", "b", [bm("N", "x", MAIL)])]),
        bm("N2", "x", MAIL),
      ),
      store: S(),
      base: workBase([
        F(["ab"], "AB"),
        B(["ab", "x"], OTHER, "X"),
        F(["x"], "XF"),
        B(["x", "y"], THIRD, "Y"),
      ]),
    });
    expect(p.base.tables[0]?.entries.map((e) => [e.guid, e.path.join("/")])).toEqual([
      ["AB", "ab"],
      ["X", "ab/x"],
      ["XF", "x"],
      ["Y", "x/y"],
      ["N2", "x"],
      ["A", "a"],
      ["Bf", "a/b"],
      ["N", "a/b/x"],
    ]);
  });

  test("beside a line two folders down it is entered under the next free name", () => {
    const p = plan(`[bookmarks.work]\n"a/b/x" = "${OTHER}"\n`, {
      places: work(
        folder("A", "a", [folder("Bf", "b", [bm("X", "x", OTHER), bm("N", "x", MAIL)])]),
      ),
      store: S(),
      base: workBase([F(["a"], "A"), F(["a", "b"], "Bf"), B(["a", "b", "x"], OTHER, "X")]),
    });
    expect(p.base.tables[0]?.entries.map((e) => e.path.join("/"))).toEqual([
      "a",
      "a/b",
      "a/b/x",
      "a/b/x (2)",
    ]);
  });

  test("one in a second table's folder is entered in that table", () => {
    const p = plan("[bookmarks.work]\n\n[bookmarks.home]\n", {
      places: places([folder("W", "work", []), folder("H", "home", [bm("N", "n", MAIL)])]),
      store: S(),
      base: { tables: [table("work", "W", []), table("home", "H", [])] },
    });
    expect(p.base.tables).toEqual([
      table("work", "W", []),
      table("home", "H", [
        { ...B(["n"], MAIL, "N"), inPlaces: heldAt(MAIL, "n"), meta: theirs("m") },
      ]),
    ]);
  });
});

describe("the file's keywords go with their lines (Behaviour 10)", () => {
  const owned = (keyword: string | null, tags: string[] = []) => ({ owned: true, keyword, tags });
  const ownEntry = (
    path: string[],
    url: string,
    guid: string,
    keyword: string,
    tags: string[] = [],
  ): Entry => ({
    path,
    kind: "bookmark",
    url,
    guid,
    meta: owned(keyword, tags),
  });
  const table = (name: string, guid: string, entries: Entry[]) => ({
    name,
    folder: guid,
    meta: true as const,
    entries,
  });
  const fileKeywords = [{ keyword: "m", url: MAIL }];
  const tagged = () => new Store({ [MAIL]: { keyword: "m", tags: ["t"] } });
  const base = () => workBase([ownEntry(["a"], MAIL, "A", "m", ["t"])], { fileKeywords });
  const line = (url: string) =>
    `[bookmarks.work]\n"a" = { url = "${url}", keyword = "m", tags = ["t"] }\n`;

  test("a line's bookmark renamed in Firefox gets its name back and keeps them", () => {
    const p = plan(line(MAIL), { places: work(bm("A", "b", MAIL)), store: tagged(), base: base() });
    expect(parts(p)).toEqual({
      ops: [{ op: "update", guid: "A", title: "a" }],
      metaOps: [],
      metaWarnings: [],
      held: [],
      entries: [["work", [ownEntry(["a"], MAIL, "A", "m", ["t"])]]],
    });
  });

  test("a line given a new URL takes them to it", () => {
    const p = plan(line(OTHER), {
      places: work(bm("A", "a", MAIL)),
      store: tagged(),
      base: base(),
    });
    expect(p.ops).toEqual([{ op: "update", guid: "A", url: OTHER }]);
    expect(p.metaOps).toEqual([
      { op: "removeKeyword", url: MAIL, keyword: "m", table: "work" },
      { op: "setKeyword", url: OTHER, keyword: "m", table: "work", line: 2 },
      { op: "untag", url: MAIL, tags: ["t"], table: "work" },
      { op: "tag", url: OTHER, tags: ["t"], table: "work" },
    ]);
  });

  test("a removed line's go with it, before its bookmark", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("A", "a", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m", tags: ["t"] }, [OTHER]: { keyword: "o" } }),
      base: base(),
    });
    // Removed first, the file's keyword is not one Firefox would find, so the user's keyword of
    // a page without a bookmark holds nothing back.
    expect(parts(p)).toEqual({
      ops: [{ op: "remove", guid: "A" }],
      metaOps: [
        { op: "removeKeyword", url: MAIL, keyword: "m", table: "work" },
        { op: "untag", url: MAIL, tags: ["t"], table: "work" },
      ],
      metaWarnings: [],
      held: [],
      entries: [["work", []]],
    });
  });

  test("a removed line's tags go only from the URL its bookmark leaves in this run", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("A", "a", OTHER)),
      store: new Store({ [MAIL]: { tags: ["t"] } }),
      base: workBase([ownEntry(["a"], MAIL, "A", "m", ["t"])], { fileKeywords }),
    });
    expect(p.ops).toEqual([{ op: "remove", guid: "A" }]);
    expect(p.metaOps).toEqual([]);
  });

  test("a line moved to another table keeps them: its URL keeps a bookmark", () => {
    const p = plan(`[bookmarks.home]\n"a" = { url = "${MAIL}", keyword = "m", tags = ["t"] }\n`, {
      places: work(bm("A", "a", MAIL)),
      store: tagged(),
      base: base(),
    });
    expect(p.ops).toEqual([
      {
        op: "insert",
        guid: expect.any(String),
        parentGuid: "toolbar_____",
        kind: "folder",
        title: "home",
      },
      {
        op: "insert",
        guid: expect.any(String),
        parentGuid: p.links[0]?.folder,
        kind: "bookmark",
        title: "a",
        url: MAIL,
      },
      { op: "remove", guid: "A" },
    ]);
    expect(p.metaOps).toEqual([]);
  });

  test("a keyword changed in the file alone touches its table", () => {
    const p = plan(`[bookmarks.work]\n"a" = { url = "${MAIL}", keyword = "n" }\n`, {
      places: work(bm("A", "a", MAIL)),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: workBase([ownEntry(["a"], MAIL, "A", "m")], { fileKeywords }),
    });
    expect(p.ops).toEqual([]);
    expect(p.touched).toEqual(["work"]);
  });

  test("the removal of a folder whose bookmark a line moves out leaves that one's keyword alone", () => {
    const p = plan(`[bookmarks.work]\n"mail" = "${MAIL}"\n`, {
      places: work(folder("O", "old", [bm("M", "mail", MAIL)])),
      store: new Store({ [MAIL]: { keyword: "u" } }),
      base: workBase([
        { path: ["old"], kind: "folder", guid: "O" },
        { path: ["old", "mail"], kind: "bookmark", url: MAIL, guid: "M" },
      ]),
    });
    expect(parts(p)).toMatchObject({
      ops: [
        { op: "update", guid: "M", parentGuid: "W" },
        { op: "remove", guid: "O" },
      ],
      metaWarnings: [],
      held: [],
    });
  });

  test("two removed bookmarks of one URL are both held", () => {
    const p = plan("[bookmarks.work]\n", {
      places: work(bm("A", "a", MAIL), bm("B", "b", MAIL)),
      store: new Store({ [MAIL]: { keyword: "u" } }),
      base: workBase([
        { path: ["a"], kind: "bookmark", url: MAIL, guid: "A" },
        { path: ["b"], kind: "bookmark", url: MAIL, guid: "B" },
      ]),
    });
    expect(p.ops).toEqual([]);
    expect(parts(p).metaWarnings).toEqual([
      kept("b", "keyword u", `at ${MAIL}`),
      kept("a", "keyword u", `at ${MAIL}`),
    ]);
  });

  test("a keyword's removal names the table whose line had its URL", () => {
    const p = plan(`[bookmarks.work]\n"x" = "${OTHER}"\n\n[bookmarks.home]\n`, {
      places: places([
        folder("W", "work", [bm("X", "x", OTHER)]),
        folder("H", "home", [bm("A", "a", MAIL)]),
      ]),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: {
        tables: [
          table("home", "H", [ownEntry(["a"], MAIL, "A", "m")]),
          table("work", "W", [
            { path: ["x"], kind: "bookmark", url: OTHER, guid: "X" },
            { path: ["y"], kind: "folder", guid: "Y" },
            { path: ["z"], kind: "bookmark", url: MAIL, guid: "Z" },
          ]),
        ],
        fileKeywords,
      },
    });
    expect(p.metaOps).toEqual([{ op: "removeKeyword", url: MAIL, keyword: "m", table: "home" }]);
  });

  test("one with no line in the base names the file's first table", () => {
    const p = plan(`[bookmarks.work]\n"x" = "${OTHER}"\n\n[bookmarks.home]\n`, {
      places: places([
        folder("W", "work", [bm("X", "x", OTHER)]),
        folder("H", "home", []),
        bm("U", "u", MAIL),
      ]),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: {
        tables: [
          table("home", "H", []),
          table("work", "W", [{ path: ["x"], kind: "bookmark", url: OTHER, guid: "X" }]),
        ],
        fileKeywords,
      },
    });
    expect(p.metaOps).toEqual([{ op: "removeKeyword", url: MAIL, keyword: "m", table: "work" }]);
  });

  test("with no table at all none is removed", () => {
    const p = plan("", {
      places: places([bm("U", "u", MAIL)]),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: { tables: [], fileKeywords },
    });
    expect(p.metaOps).toEqual([]);
    expect(p.base).toEqual({ tables: [], fileKeywords });
    const first = plan("", {
      places: places([bm("U", "u", MAIL)]),
      store: new Store(),
      base: null,
    });
    expect(first.base).toEqual({ tables: [] });
  });

  test("a paused table's line keeps its keyword while the file gives it another URL", () => {
    const p = plan(`[bookmarks.home]\n"a" = { url = "${OTHER}", keyword = "m" }\n`, {
      places: places([folder("H", "home", [bm("A", "a", MAIL)])]),
      store: new Store({ [MAIL]: { keyword: "m" } }),
      base: { tables: [table("home", "H", [ownEntry(["a"], MAIL, "A", "m")])], fileKeywords },
      hold: new Set(["home"]),
    });
    expect(p.metaOps).toEqual([]);
  });

  test("a held line's new URL is no line's: the file's keyword there goes with its own line", () => {
    const p = plan(`[bookmarks.work]\n"a" = "${OTHER}"\n`, {
      places: work(bm("A", "a", MAIL), bm("B", "b", OTHER)),
      store: new Store({ [MAIL]: { keyword: "u" }, [OTHER]: { keyword: "m" } }),
      base: workBase(
        [{ path: ["a"], kind: "bookmark", url: MAIL, guid: "A" }, ownEntry(["b"], OTHER, "B", "m")],
        { fileKeywords: [{ keyword: "m", url: OTHER }] },
      ),
    });
    expect(parts(p)).toMatchObject({
      ops: [{ op: "remove", guid: "B" }],
      metaOps: [{ op: "removeKeyword", url: OTHER, keyword: "m", table: "work" }],
      metaWarnings: [
        `kept at ${MAIL}: keyword u was set there outside the file; remove or move it in Firefox to apply this line`,
      ],
      held: ["A"],
    });
  });

  test("Firefox drops a paused line's keyword with its URL's last bookmark", () => {
    const p = plan(
      `[bookmarks.work]\n\n[bookmarks.home]\n"h" = { url = "${MAIL}", keyword = "m" }\n`,
      {
        places: places([folder("W", "work", [bm("B", "w", MAIL)]), folder("H", "home", [])]),
        store: new Store({ [MAIL]: { keyword: "m" } }),
        base: {
          tables: [
            table("work", "W", [{ path: ["w"], kind: "bookmark", url: MAIL, guid: "B" }]),
            table("home", "H", [ownEntry(["h"], MAIL, "A", "m")]),
          ],
          fileKeywords,
        },
        hold: new Set(["home"]),
      },
    );
    expect(p.ops).toEqual([{ op: "remove", guid: "B" }]);
    expect(p.base).toEqual({
      tables: [
        table("work", "W", []),
        table("home", "H", [
          {
            ...ownEntry(["h"], MAIL, "A", "m"),
            meta: { ...owned("m"), places: { keyword: null, tags: [] } },
          },
        ]),
      ],
    });
  });
});

describe("a paused table from before keywords and tags", () => {
  test("its entries take no keyword that another table's line sets at their URL", () => {
    const p = plan(
      `[bookmarks.work]\n"w" = { url = "${MAIL}", keyword = "m" }\n\n[bookmarks.home]\n"h" = "${MAIL}"\n`,
      {
        places: places([folder("W", "work", []), folder("H", "home", [bm("A", "h", MAIL)])]),
        store: new Store(),
        base: {
          tables: [
            { name: "work", folder: "W", meta: true as const, entries: [] },
            {
              name: "home",
              folder: "H",
              entries: [{ path: ["h"], kind: "bookmark", url: MAIL, guid: "A" }],
            },
          ],
        },
        hold: new Set(["home"]),
      },
    );
    expect(p.metaOps).toEqual([
      { op: "setKeyword", url: MAIL, keyword: "m", table: "work", line: 2 },
    ]);
    expect(p.base.tables[1]).toEqual({
      name: "home",
      folder: "H",
      entries: [{ path: ["h"], kind: "bookmark", url: MAIL, guid: "A" }],
    });
  });
});

describe("without keywords and tags", () => {
  test("a plan names none, and no warning", () => {
    const p = planMirror({
      tables: parseBookmarksFile(`[bookmarks.work]\n"a" = "${MAIL}"\n`).tables,
      base: null,
      places: places(),
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      makeGuid: () => "n",
    });
    expect(p.ops).toHaveLength(2);
    expect({
      ownKeywords: p.ownKeywords,
      metaOps: p.metaOps,
      metaWarnings: p.metaWarnings,
      adoptMeta: p.adoptMeta,
      outsideMeta: p.outsideMeta,
    }).toEqual({ ownKeywords: [], metaOps: [], metaWarnings: [], adoptMeta: [], outsideMeta: [] });
  });
});

describe("a large removal asks first", () => {
  test("and its plan writes nothing and names no keyword", () => {
    const urls = [1, 2, 3, 4, 5, 6].map((n) => `https://e${n}.example/`);
    const entries: Entry[] = urls.map((url, i) => ({
      path: [`b${i}`],
      kind: "bookmark",
      url,
      guid: `G${i}`,
    }));
    const p = plan(`[bookmarks.work]\n"b0" = "${urls[0]}"\n`, {
      places: work(...urls.map((url, i) => bm(`G${i}`, `b${i}`, url))),
      store: new Store({ [urls[0]!]: { keyword: "k", tags: ["t"] } }),
      base: workBase(entries),
      approved: null,
    });
    expect(p.ask).toBe('bookmarks.toml removes 5 bookmarks from "work": delete them? y/N');
    expect({ ...p, base: null, links: null }).toEqual({
      ops: [],
      base: null,
      ask: p.ask,
      removing: 5,
      touched: [],
      removed: [{ table: "work", count: 5, cause: "file" }],
      skipped: [],
      links: null,
      adopt: [],
      ownKeywords: [],
      metaOps: [],
      metaWarnings: [],
      adoptMeta: [],
      outsideMeta: [],
      held: [],
    });
  });
});
