// bookmarks.toml (docs/specs/bookmarks-file.md): the edges of reading the file, of the base and of
// the helpers the mirror's plan uses, each pinned where a boundary or a branch decides.
import { describe, expect, test } from "vitest";
import {
  MAX_BOOKMARKS_FILE_BYTES,
  isBookmarklet,
  inlineBookmarkTables,
  lineUrl,
  parseBase,
  parseBookmarksFile,
  readBookmarks,
  resolveTableFolders,
  splitPath,
  tableNameProblem,
  uniqueNamer,
  utf8Over,
} from "../src/config/bookmarks-file.mjs";
import { PLACES_ROOTS } from "../src/ui/bookmarks.mjs";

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
