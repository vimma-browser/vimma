// bookmarks.toml (docs/specs/bookmarks-file.md): the edges of reading the file, of the base and of
// the helpers the mirror's plan uses, each pinned where a boundary or a branch decides.
import { describe, expect, test } from "vitest";
import {
  type BaseEntry,
  type PlacesNode,
  type RunBase,
  MAX_BOOKMARKS_FILE_BYTES,
  MAX_BOOKMARK_TITLE,
  isBookmarklet,
  inlineBookmarkTables,
  lineUrl,
  parseBase,
  parseBookmarksFile,
  planMirror,
  readBookmarks,
  resolveTableFolders,
  splitPath,
  tableNameProblem,
  uniqueNamer,
  utf8Over,
} from "../src/config/bookmarks-file.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";
import { budget, growth, LINEAR_GROWTH } from "./budget.ts";

const errorsOf = (text: string) => parseBookmarksFile(text).errors;
const URL_A = "https://e.com/a";

describe("bookmarks.toml: what a line's value is called when it is no URL", () => {
  test("each TOML type is named", () => {
    expect(
      errorsOf("[bookmarks.w]\na = 1979-05-27\nb = 1.5\nc = true\nd = 1\ne = []\nf = {}\n"),
    ).toEqual([
      { line: 2, message: "expected a URL string, got a date" },
      { line: 3, message: "expected a URL string, got a float" },
      { line: 4, message: "expected a URL string, got a boolean" },
      { line: 5, message: "expected a URL string, got an integer" },
      { line: 6, message: "expected a URL string, got an array" },
      { line: 7, message: "expected a URL string, got a table" },
    ]);
    expect(errorsOf('bookmarks = "x"\n')).toEqual([
      { line: 1, message: "expected [bookmarks.<workspace>] tables, got a string" },
    ]);
  });
});

describe("bookmarks.toml: lengths at their limits", () => {
  test("an error echoes 80 characters whole and cuts the 81st", () => {
    const at = "f".repeat(79);
    expect(errorsOf(`[bookmarks.w]\n"${at}/" = "x"\n`)).toEqual([
      { line: 2, message: `a folder line ("${at}/") must have the value ""` },
    ]);
    const over = "f".repeat(80);
    expect(errorsOf(`[bookmarks.w]\n"${over}/" = "x"\n`)).toEqual([
      { line: 2, message: `a folder line ("${over}…") must have the value ""` },
    ]);
  });

  test.each([
    ["abc", 3, false],
    ["abcd", 4, false],
    ["abcd", 3, true],
    // One more byte at each UTF-8 length step: U+0080, U+0800 and U+10000.
    ["a\u007f", 2, false],
    ["a\u0080", 2, true],
    ["a\u0080", 3, false],
    ["a߿", 3, false],
    ["aࠀ", 3, true],
    ["aࠀ", 4, false],
    ["a￿", 4, false],
    ["a\u{10000}", 4, true],
    ["a\u{10000}", 5, false],
  ] as const)("utf8Over(%j, %i) is %s", (text, limit, over) => {
    expect(utf8Over(text, limit)).toBe(over);
  });

  test("a URL of exactly 65,536 characters is a URL", () => {
    const prefix = "https://e.com/";
    const url = `${prefix}${"x".repeat(65_536 - prefix.length)}`;
    expect(lineUrl(url)).toEqual({ url });
    expect(lineUrl(`${url}x`)).toEqual({ error: "URL longer than 65536 characters" });
  });

  test("a workspace name of exactly 32 characters is a name", () => {
    expect(tableNameProblem("n".repeat(32))).toBeNull();
    expect(tableNameProblem("n".repeat(33))).toBe("workspace name must be 1 to 32 characters");
  });

  test("one name too long, or with a control character, refuses the line, not only all of them", () => {
    expect(errorsOf(`[bookmarks.w]\n"a/${"t".repeat(4097)}" = "${URL_A}"\n`)).toEqual([
      { line: 2, message: "a name longer than 4096 characters" },
    ]);
    expect(errorsOf(`[bookmarks.w]\n"a/b\\u0007" = "${URL_A}"\n`)).toEqual([
      { line: 2, message: "a name with a control or bidirectional character" },
    ]);
  });

  test("a setting's name is cut to 80 characters in its error", () => {
    const name = "n".repeat(100);
    expect(errorsOf(`[bookmarks]\n${name} = 1\n`)).toEqual([
      {
        line: 2,
        message: `bookmarks.${"n".repeat(80)} is a setting: it is read only from config.toml`,
      },
    ]);
  });

  test("a setting's long value counts as no lines toward the cap", () => {
    expect(errorsOf(`[bookmarks]\nroot = "${"x".repeat(20_001)}"\n`)).toEqual([
      { line: 2, message: "bookmarks.root is a setting: it is read only from config.toml" },
    ]);
  });
});

describe("bookmarks.toml: javascript: and paths", () => {
  test.each([
    ["javascript:void(0)", true],
    ["  javascript:void(0)", true],
    ["\tJavaScript:void(0)", true],
    ["https://e.com/?u=javascript:void(0)", false],
    ["xjavascript:void(0)", false],
  ])("isBookmarklet(%j) is %s", (url, is) => {
    expect(isBookmarklet(url)).toBe(is);
  });

  test("a backslash escapes only a slash or a backslash", () => {
    expect(splitPath("a\\b", 5)).toEqual({ names: [], leaf: "a\\b" });
    // An escaped backslash, then a slash that separates.
    expect(splitPath("a\\\\/b", 5)).toEqual({ names: ["a\\"], leaf: "b" });
  });
});

describe("bookmarks.toml: a refused file reads as no tables", () => {
  test.each([
    ["over 4 MiB", `[bookmarks.w]\na = "${URL_A}"\n#${"x".repeat(MAX_BOOKMARKS_FILE_BYTES)}`],
    ["a syntax error", `[bookmarks.w]\na = "${URL_A}"\nb = \n`],
    [
      "over 20,000 lines",
      `[bookmarks.w]\n${Array.from({ length: 20_001 }, (_, i) => `b${i} = "${URL_A}"`).join("\n")}`,
    ],
    [
      "over 20,000 bookmarks and folders",
      `[bookmarks.w]\n${Array.from({ length: 20_000 }, (_, i) => `"x/b${i}" = "${URL_A}"`).join("\n")}`,
    ],
  ])("%s", (_, text) => {
    const r = parseBookmarksFile(text);
    expect(r.tables).toEqual([]);
    expect(r.errors).toHaveLength(1);
  });

  test("20,000 lines in one folder are 20,001 items: the folder counts too", () => {
    const text = `[bookmarks.w]\n${Array.from({ length: 20_000 }, (_, i) => `"x/b${i}" = "${URL_A}"`).join("\n")}`;
    expect(errorsOf(text)).toEqual([
      { line: 0, message: "more than 20000 bookmarks and folders; not read" },
    ]);
  });
});

describe("bookmarks.toml: tables and errors in line order", () => {
  // JavaScript lists integer-like keys first: "1" before "b", though "b" comes first in the file.
  const text = `[bookmarks.b]\nx = 1\n[bookmarks.1]\ny = 1\n`;
  const config = `[bookmarks.b]\nx = "${URL_A}"\nz = 1\n[bookmarks.1]\ny = "${URL_A}"\nw = 1\n`;

  test("bookmarks.toml", () => {
    const r = parseBookmarksFile(`[bookmarks.b]\nx = "${URL_A}"\n[bookmarks.1]\ny = "${URL_A}"\n`);
    expect(r.tables.map((t) => [t.name, t.line])).toEqual([
      ["b", 1],
      ["1", 3],
    ]);
    expect(errorsOf(text).map((e) => e.line)).toEqual([2, 4]);
  });

  test("config.toml's inline tables", () => {
    expect(inlineBookmarkTables(config)).toEqual([
      { name: "b", line: 1 },
      { name: "1", line: 4 },
    ]);
    const r = readBookmarks({ file: null, config });
    expect(r.tables.map((t) => t.name)).toEqual(["b", "1"]);
    expect(r.errors.map((e) => e.line)).toEqual([3, 6]);
  });
});

describe("config.toml's inline tables", () => {
  const table = `[bookmarks.w]\na = "${URL_A}"\n`;

  test("its settings are no tables", () => {
    expect(inlineBookmarkTables(`[bookmarks]\nroot = "x"\n${table}`)).toEqual([
      { name: "w", line: 3 },
    ]);
  });

  test("an integer too large for a float elsewhere in the file does not hide them", () => {
    const text = `x = 9007199254740993\n${table}`;
    expect(inlineBookmarkTables(text)).toEqual([{ name: "w", line: 2 }]);
    expect(readBookmarks({ file: null, config: text })).toMatchObject({
      from: "config.toml",
      errors: [],
    });
  });

  test("a long table name is cut to 80 characters in the warning", () => {
    const name = "n".repeat(100);
    const r = readBookmarks({ file: "", config: `[bookmarks.${name}]\na = "${URL_A}"\n` });
    expect(r.warnings).toEqual([
      {
        file: "config.toml",
        line: 1,
        message: `bookmarks.${"n".repeat(80)} ignored: bookmarks.toml is the bookmarks file`,
      },
    ]);
  });

  test("a config.toml over 4 MiB is left to the config's own check", () => {
    const text = `${table}#${"x".repeat(MAX_BOOKMARKS_FILE_BYTES)}`;
    expect(readBookmarks({ file: null, config: text })).toEqual({
      from: null,
      tables: [],
      errors: [],
      warnings: [],
    });
  });

  test("a config.toml that does not parse is the bookmarks file, with its error", () => {
    expect(readBookmarks({ file: null, config: "a = \n" })).toEqual({
      from: "config.toml",
      tables: [],
      errors: [{ file: "config.toml", line: 1, message: "invalid value" }],
      warnings: [],
    });
  });

  test.each(["x = 1\n", "bookmarks = 1\n", '[bookmarks]\nroot = "x"\n'])(
    "%j has no tables: no bookmarks file",
    (config) => {
      expect(readBookmarks({ file: null, config })).toEqual({
        from: null,
        tables: [],
        errors: [],
        warnings: [],
      });
    },
  );

  const lines = (n: number, key: (i: number) => string) =>
    `[bookmarks.w]\n${Array.from({ length: n }, (_, i) => `${key(i)} = "${URL_A}"`).join("\n")}\n`;

  test("20,000 lines are read; 20,001 are not", () => {
    const ok = readBookmarks({ file: null, config: lines(20_000, (i) => `b${i}`) });
    expect(ok.errors).toEqual([]);
    expect(ok.tables[0]?.children).toHaveLength(20_000);
    expect(readBookmarks({ file: null, config: lines(20_001, (i) => `b${i}`) })).toEqual({
      from: "config.toml",
      tables: [],
      errors: [{ file: "config.toml", line: 0, message: "more than 20000 lines; not read" }],
      warnings: [],
    });
  });

  test("20,000 bookmarks and folders are read; 20,001 are not", () => {
    const ok = readBookmarks({ file: null, config: lines(19_999, (i) => `"x/b${i}"`) });
    expect(ok.errors).toEqual([]);
    expect(readBookmarks({ file: null, config: lines(20_000, (i) => `"x/b${i}"`) })).toEqual({
      from: "config.toml",
      tables: [],
      errors: [
        {
          file: "config.toml",
          line: 0,
          message: "more than 20000 bookmarks and folders; not read",
        },
      ],
      warnings: [],
    });
  });
});

describe("the base: what parseBase takes", () => {
  const entry = (e: Record<string, unknown>) =>
    JSON.stringify({
      version: 1,
      source: "bookmarks.toml",
      tables: [{ name: "w", folder: "f", entries: [e] }],
    });
  const table = (t: unknown) =>
    JSON.stringify({ version: 1, source: "bookmarks.toml", tables: [t] });

  test("a base of config.toml's tables, with items made in a private window", () => {
    const base = {
      version: 1,
      source: "config.toml",
      tables: [{ name: "w", folder: "f", entries: [{ path: ["a"], kind: "folder", guid: "g" }] }],
      local: ["l1", "l2"],
    };
    expect(parseBase(JSON.stringify(base))).toStrictEqual(base);
    // No forgotten hash and no local items: neither key is there.
    const plain = { version: 1, source: "bookmarks.toml", tables: [], local: [] };
    expect(Object.keys(parseBase(JSON.stringify(plain)) ?? {})).toEqual([
      "version",
      "source",
      "tables",
    ]);
  });

  test.each([
    ["tables that are no array", '{"version":1,"source":"bookmarks.toml","tables":{}}'],
    ["a table that is null", table(null)],
    ["a table name that is no string", table({ name: 3, folder: "f", entries: [] })],
    ["entries that are no array", table({ name: "w", folder: "f", entries: {} })],
    ["an entry that is null", table({ name: "w", folder: "f", entries: [null] })],
    ["an empty path", entry({ path: [], kind: "folder", guid: "g" })],
    ["a path that is a string", entry({ path: "a", kind: "folder", guid: "g" })],
    ["a path of numbers", entry({ path: [1], kind: "folder", guid: "g" })],
    ["a path with a number in it", entry({ path: ["a", 1], kind: "folder", guid: "g" })],
    ["a guid that is no string", entry({ path: ["a"], kind: "folder", guid: 3 })],
    ["an unknown kind", entry({ path: ["a"], kind: "separator", url: URL_A, guid: "g" })],
    [
      "local items that are no list of guids",
      '{"version":1,"source":"bookmarks.toml","tables":[],"local":"g"}',
    ],
    [
      "local items that are not all guids",
      '{"version":1,"source":"bookmarks.toml","tables":[],"local":["g",1]}',
    ],
  ])("%s is no base", (_, text) => {
    expect(parseBase(text)).toBeNull();
  });
});

describe("uniqueNamer", () => {
  test("a number a real item took is passed over", () => {
    const unique = uniqueNamer();
    expect(unique("a", "bookmark")).toBe("a");
    expect(unique("a (2)", "bookmark")).toBe("a (2)");
    expect(unique("a", "bookmark")).toBe("a (3)");
    expect(unique("a", "bookmark")).toBe("a (4)");
    // Per kind: a folder of the same name is no duplicate.
    expect(unique("a", "folder")).toBe("a");
  });

  test("a name at Places' limit is cut so that its number fits, and stays unique", () => {
    const unique = uniqueNamer();
    const stem = "t".repeat(MAX_BOOKMARK_TITLE - 4);
    const a = `${stem}aaaa`;
    const b = `${stem}bbbb`;
    expect(unique(a, "bookmark")).toBe(a);
    expect(unique(a, "bookmark")).toBe(`${stem} (2)`);
    // Another long name of the same start: its cut name is taken, so it takes the next number.
    expect(unique(b, "bookmark")).toBe(b);
    expect(unique(b, "bookmark")).toBe(`${stem} (3)`);
    // A real item of the cut name takes a number of its own, cut the same way.
    expect(unique(`${stem} (2)`, "bookmark")).toBe(`${stem} (4)`);
    // Only as much is cut as the number needs.
    const short = "s".repeat(MAX_BOOKMARK_TITLE - 4);
    expect(unique(short, "bookmark")).toBe(short);
    expect(unique(short, "bookmark")).toBe(`${short} (2)`);
    for (const n of [a, b, short]) {
      for (let i = 0; i < 10; i++) {
        expect(unique(n, "folder").length).toBeLessThanOrEqual(MAX_BOOKMARK_TITLE);
      }
    }
    // The tenth of one name: (10) takes five characters, so one more is cut.
    const tens = uniqueNamer();
    for (let i = 0; i < 9; i++) tens(a, "bookmark");
    expect(tens(a, "bookmark")).toBe(`${"t".repeat(MAX_BOOKMARK_TITLE - 5)} (10)`);
  });

  // growth() rather than a clock (budget.ts). Long names of one start share their cut names, so
  // a search from (2) for each name, past the numbers the others took, is quadratic.
  test(
    "long names of one start, each twice, are named in linear time",
    () => {
      const stem = "t".repeat(MAX_BOOKMARK_TITLE - 8);
      const g = growth((size) => {
        const names = Array.from(
          { length: size },
          (_, i) => `${stem}${String(i).padStart(8, "0")}`,
        );
        return () => {
          const unique = uniqueNamer();
          for (const n of names) unique(n, "bookmark");
          return names.map((n) => unique(n, "bookmark"));
        };
      }, 800);
      expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
    },
    budget(60_000),
  );

  test("the cut never splits a UTF-16 pair", () => {
    const unique = uniqueNamer();
    // The cut at MAX - 4 falls between the pair's halves: the whole pair goes.
    const name = `${"t".repeat(MAX_BOOKMARK_TITLE - 5)}\u{1f600}xxx`;
    expect(name.length).toBe(MAX_BOOKMARK_TITLE);
    unique(name, "bookmark");
    const second = unique(name, "bookmark");
    expect(second).toBe(`${"t".repeat(MAX_BOOKMARK_TITLE - 5)} (2)`);
    expect(parseBookmarksFile(`[bookmarks.w]\n"${second}" = "${URL_A}"\n`).errors).toEqual([]);
  });
});

describe("resolveTableFolders: which folders a table may take", () => {
  type Node = { guid?: string; typeCode?: number; title?: string; uri?: string; children?: Node[] };
  const FOLDER = 2;
  const BM = 1;
  const folder = (guid: string, title: string, children: Node[] = []): Node => ({
    guid,
    typeCode: FOLDER,
    title,
    children,
  });
  const tree = (toolbar: Node[], menu: Node[] = [], tags: Node[] = []): Node => ({
    guid: "root________",
    typeCode: FOLDER,
    children: [
      folder(PLACES_ROOTS.menu, "menu", menu),
      folder(PLACES_ROOTS.toolbar, "toolbar", toolbar),
      folder("tags________", "tags", tags),
    ],
  });
  const resolve = (
    places: Node,
    workspaces: { name: string; folder?: string | null }[],
    base: { tables: { name: string; folder: string; entries: [] }[] } | null = null,
    names = ["w"],
  ) => Object.fromEntries(resolveTableFolders({ places, names, workspaces, base }));

  test.each([PLACES_ROOTS.toolbar, PLACES_ROOTS.menu, "root________", "tags________"])(
    "a workspace linked to the root %s gets no folder",
    (guid) => {
      expect(resolve(tree([]), [{ name: "w", folder: guid }])).toEqual({ w: null });
      expect(resolve(tree([]), [], { tables: [{ name: "w", folder: guid, entries: [] }] })).toEqual(
        { w: null },
      );
    },
  );

  test("a workspace linked to a bookmark gets no folder", () => {
    const places = tree([{ guid: "bm1", typeCode: BM, title: "w", uri: URL_A }]);
    expect(resolve(places, [{ name: "w", folder: "bm1" }])).toEqual({ w: null });
  });

  test("another workspace's link is not this table's", () => {
    const places = tree([folder("fo", "other")]);
    expect(resolve(places, [{ name: "other", folder: "fo" }])).toEqual({ w: null });
  });

  test("a base folder inside another table's folder, two folders down, is still the table's", () => {
    const places = tree([folder("fa", "a", [folder("sub", "sub", [folder("fw", "w")])])]);
    const base = {
      tables: [
        { name: "a", folder: "fa", entries: [] as [] },
        { name: "w", folder: "fw", entries: [] as [] },
      ],
    };
    expect(resolve(places, [], base, ["a", "w"])).toEqual({ a: "fa", w: "fw" });
  });

  test("a base folder inside a base folder that left the toolbar's top is not trusted", () => {
    const places = tree([], [folder("fa", "a", [folder("fw", "w")])]);
    const base = {
      tables: [
        { name: "a", folder: "fa", entries: [] as [] },
        { name: "w", folder: "fw", entries: [] as [] },
      ],
    };
    expect(resolve(places, [], base, ["w"])).toEqual({ w: null });
  });

  test("a tree without a toolbar has no folders to take", () => {
    const places: Node = { guid: "root________", typeCode: FOLDER, children: [] };
    expect(resolve(places, [])).toEqual({ w: null });
  });
});

describe("bookmarks.toml: where a keyword's or a table's error is put", () => {
  const metaErrors = (text: string) => parseBookmarksFile(text, { meta: true }).errors;

  test("a contradiction is at the later line, also where a folder groups an earlier line after it", () => {
    // The folder f is read at its first line, with both its lines: the tree's order is 2, 4, 3.
    const text = [
      "[bookmarks.w]",
      '"f/a" = "https://a.example/"',
      '"b" = { url = "https://b.example/", keyword = "k" }',
      '"f/c" = { url = "https://c.example/", keyword = "k" }',
      "",
    ].join("\n");
    expect(metaErrors(text)).toEqual([
      { line: 4, message: `keyword "k" is line 3's already, for another URL` },
    ]);
  });

  test("an inline table's bad key on a later row is reported on that row", () => {
    const text = '[bookmarks.w]\n"a" = { url = "https://a.example/",\n  keyword = 5 }\n';
    expect(metaErrors(text)).toEqual([
      { line: 3, message: "keyword: expected a string, got an integer" },
    ]);
  });
});

describe("parseBase: where Places had a bookmark", () => {
  const baseWith = (entry: Record<string, unknown>) =>
    JSON.stringify({
      version: 1,
      source: "bookmarks.toml",
      tables: [{ name: "w", folder: "F", entries: [entry] }],
    });
  const AT = { url: URL_A, name: "a", parent: "" };

  test.each([
    ["url", { ...AT, url: 5 }],
    ["name", { ...AT, name: null }],
  ])("an inPlaces whose %s is no string is dropped alone", (_, inPlaces) => {
    const entry = { path: ["a"], kind: "bookmark", url: URL_A, guid: "g", inPlaces };
    expect(parseBase(baseWith(entry))?.tables[0]?.entries).toEqual([
      { path: ["a"], kind: "bookmark", url: URL_A, guid: "g" },
    ]);
  });

  test("a folder's inPlaces is kept", () => {
    const inPlaces = { url: "", name: "f", parent: "" };
    const entry = { path: ["f"], kind: "folder", guid: "g", inPlaces };
    expect(parseBase(baseWith(entry))?.tables[0]?.entries).toEqual([
      { path: ["f"], kind: "folder", guid: "g", inPlaces },
    ]);
  });
});

describe("planMirror: a keyword of a paused table holds a line", () => {
  const A = "https://a.example/";
  const B = "https://b.example/";
  const bm = (guid: string, title: string, uri: string): PlacesNode => ({
    guid,
    title,
    uri,
    typeCode: 1,
  });
  const dir = (guid: string, title: string, children: PlacesNode[]): PlacesNode => ({
    guid,
    title,
    typeCode: 2,
    children,
  });
  const places = (work: PlacesNode[]) =>
    dir("root________", "", [
      dir(PLACES_ROOTS.toolbar, "", [dir("W", "work", work), dir("H", "home", [bm("gH", "h", A)])]),
      dir(PLACES_ROOTS.unfiled, "", []),
    ]);
  const HOME = `[bookmarks.home]\n"h" = { url = "${A}", keyword = "k" }\n`;
  /** work's line had URL A; home, paused, owns keyword k at A. */
  const base = (path: string[], extra: Partial<RunBase> = {}): RunBase => ({
    tables: [
      {
        name: "work",
        folder: "W",
        meta: true,
        entries: [
          ...(path.length > 1
            ? [{ path: path.slice(0, 1), kind: "folder" as const, guid: "F" }]
            : []),
          { path, kind: "bookmark", url: A, guid: "gW" },
        ],
      },
      {
        name: "home",
        folder: "H",
        meta: true,
        entries: [
          {
            path: ["h"],
            kind: "bookmark",
            url: A,
            guid: "gH",
            meta: { owned: true, keyword: "k", tags: [] },
          },
        ],
      },
    ],
    fileKeywords: [{ keyword: "k", url: A }],
    ...extra,
  });
  const plan = (
    work: string,
    tree: PlacesNode,
    keywords: string[],
    path = ["a"],
    hold = ["home"],
    runBase = base(path),
  ) =>
    planMirror({
      tables: readBookmarks({
        file: `[bookmarks.work]\n${work}\n\n${HOME}`,
        config: null,
        meta: true,
      }).tables,
      base: runBase,
      places: tree,
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      hold: new Set(hold),
      makeGuid: () => "new",
      meta: {
        keywords: keywords.map((keyword) => ({ keyword, url: A, postData: null })),
        tags: new Map(),
      },
    });

  test("the line keeps its bookmark at the URL, and says which table's keyword is there", () => {
    const p = plan(`"a" = "${B}"`, places([bm("gW", "a", A)]), ["k"]);
    expect(p.ops).toEqual([]);
    expect(p.metaWarnings).toEqual([
      {
        line: 2,
        message: `kept at its URL in Firefox: keyword k of "home", which is paused, is there; edit the file to go on`,
      },
    ]);
    expect(p.held).toEqual(["gW"]);
    expect(p.base.tables[0]?.entries.at(-1)?.inPlaces).toEqual({
      url: A,
      name: "a",
      parent: "",
      held: true,
    });
  });

  test("the held line's URL counts as no line's: the file's keyword left there goes", () => {
    const tree = places([bm("gW", "a", A)]);
    (tree.children?.[1]?.children ?? []).push(bm("u", "u", B));
    const p = planMirror({
      tables: readBookmarks({
        file: `[bookmarks.work]\n"a" = "${B}"\n\n${HOME}`,
        config: null,
        meta: true,
      }).tables,
      base: base(["a"], {
        fileKeywords: [
          { keyword: "k", url: A },
          { keyword: "old", url: B },
        ],
      }),
      places: tree,
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      hold: new Set(["home"]),
      makeGuid: () => "new",
      meta: {
        keywords: [
          { keyword: "k", url: A, postData: null },
          { keyword: "old", url: B, postData: null },
        ],
        tags: new Map(),
      },
    });
    expect(p.ops).toEqual([]);
    expect(p.metaOps).toEqual([{ op: "removeKeyword", url: B, keyword: "old", table: "work" }]);
  });

  test("a held bookmark keeps the keyword and tags its line owned at that URL", () => {
    const owned = base(["a"]);
    const entry = owned.tables[0]?.entries[0] as BaseEntry;
    entry.meta = { owned: true, keyword: null, tags: [] };
    const p = plan(`"a" = "${B}"`, places([bm("gW", "a", A)]), ["k"], ["a"], ["home"], owned);
    expect(p.base.tables[0]?.entries[0]?.meta).toEqual({
      owned: true,
      keyword: null,
      tags: [],
      places: { keyword: "k", tags: [] },
    });
  });

  test("what the line owned at another URL is not the held bookmark's", () => {
    const moved = base(["a"]);
    const entry = moved.tables[0]?.entries[0] as BaseEntry;
    Object.assign(entry, {
      url: "https://c.example/",
      meta: { owned: true, keyword: null, tags: [] },
    });
    const p = plan(`"a" = "${B}"`, places([bm("gW", "a", A)]), ["k"], ["a"], ["home"], moved);
    expect(p.base.tables[0]?.entries[0]?.meta).toEqual({ owned: false, keyword: "k", tags: [] });
  });

  test("a held bookmark in a folder names the folder as where Places has it", () => {
    const p = plan(
      `"f/a" = "${B}"`,
      places([dir("F", "f", [bm("gW", "a", A)])]),
      ["k"],
      ["f", "a"],
    );
    expect(p.ops).toEqual([]);
    expect(p.base.tables[0]?.entries.at(-1)?.inPlaces).toEqual({
      url: A,
      name: "a",
      parent: "F",
      held: true,
    });
  });

  test("a keyword of the user's there too is named first", () => {
    const p = plan(`"a" = "${B}"`, places([bm("gW", "a", A)]), ["k", "mine"]);
    expect(p.ops).toEqual([]);
    expect(p.metaWarnings.map((w) => w.message)).toEqual([
      `kept at ${A}: keyword mine was set there outside the file; remove or move it in Firefox to apply this line`,
    ]);
  });

  test("the paused table's keyword gone from Places holds nothing", () => {
    const p = plan(`"a" = "${B}"`, places([bm("gW", "a", A)]), []);
    expect(p.ops).toEqual([{ op: "update", guid: "gW", url: B }]);
    expect(p.metaWarnings).toEqual([]);
    expect(p.held).toEqual([]);
  });

  test("with the table no longer paused, its keyword holds nothing", () => {
    const p = plan(`"a" = "${B}"`, places([bm("gW", "a", A)]), ["k"], ["a"], []);
    expect(p.metaWarnings).toEqual([]);
    expect(p.ops).toContainEqual({ op: "update", guid: "gW", url: B });
  });
});

describe("planMirror: items a private window made", () => {
  test("a local guid Places no longer has is passed over", () => {
    const tree: PlacesNode = {
      guid: "root________",
      typeCode: 2,
      children: [{ guid: PLACES_ROOTS.toolbar, typeCode: 2, children: [] }],
    };
    const p = planMirror({
      tables: readBookmarks({ file: `[bookmarks.w]\n"a" = "${URL_A}"\n`, config: null }).tables,
      base: null,
      places: tree,
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      local: ["gone________"],
      makeGuid: () => "new",
    });
    expect(p.ops.map((o) => o.op)).toEqual(["insert", "insert"]);
  });
});

describe("planMirror: a table that takes its folder over", () => {
  const A = "https://a.example/";
  const X = "https://x.example/";
  const Y = "https://y.example/";
  const bm = (guid: string, title: string, uri: string): PlacesNode => ({
    guid,
    title,
    uri,
    typeCode: 1,
  });
  const takeOver = (work: PlacesNode[], keywords: { keyword: string; url: string }[]) =>
    planMirror({
      tables: readBookmarks({ file: `[bookmarks.work]\n"a" = "${A}"\n`, config: null, meta: true })
        .tables,
      base: null,
      places: {
        guid: "root________",
        typeCode: 2,
        children: [
          {
            guid: PLACES_ROOTS.toolbar,
            typeCode: 2,
            children: [{ guid: "W", title: "work", typeCode: 2, children: work }],
          },
        ],
      },
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      makeGuid: () => "new",
      meta: { keywords: keywords.map((k) => ({ ...k, postData: null })), tags: new Map() },
    });

  test("a bookmark with no keyword or tags is listed without them", () => {
    const p = takeOver([bm("gA", "a", A), bm("gX", "x", X)], []);
    expect(p.adopt).toEqual([{ table: "work", items: [{ names: ["x"], url: X }] }]);
  });

  test("a removal a keyword holds back leaves the folder untouched", () => {
    const p = takeOver([bm("gA", "a", A), bm("gX", "x", X)], [{ keyword: "mine", url: X }]);
    expect(p.held).toEqual(["gX"]);
    expect(p.ops).toEqual([]);
    expect(p.touched).toEqual([]);
  });

  test("what the folder holds is listed once, also when a keyword holds part of it back", () => {
    const p = takeOver(
      [bm("gA", "a", A), bm("gX", "x", X), bm("gY", "y", Y)],
      [{ keyword: "mine", url: X }],
    );
    expect(p.ask).toContain("delete its 1 bookmark the file lacks");
    expect(p.adopt).toEqual([
      {
        table: "work",
        items: [
          { names: ["x"], url: X, meta: { keyword: "mine", tags: [] } },
          { names: ["y"], url: Y },
        ],
      },
    ]);
  });
});

describe("bookmarks.toml: a contradiction on one row of config.toml", () => {
  test("is reported once, for the later bookmark that disagrees", () => {
    const text = `[bookmarks]\na = { "A" = { url = "https://one.example/", keyword = "k" }, "B" = { url = "https://one.example/", keyword = "k2" }, "C" = { url = "https://two.example/", keyword = "k2" } }\n`;
    expect(parseBookmarksFile(text, { meta: true }).errors).toEqual([
      { line: 2, message: "line 2 has this URL with another keyword or other tags" },
    ]);
  });
});
