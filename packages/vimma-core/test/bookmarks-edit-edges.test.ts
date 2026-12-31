// Edges of bookmarks.toml's write-back (docs/specs/bookmarks-file.md, Delivery slice 2) that
// bookmarks-edit.test.ts does not reach: the line scanner's key and header forms, every refusal of
// the line writer with its message, the anchors lines go after, the edits of Vimma's keys at their
// limits, the base after an edit and the put-back history's window (#1693, surviving mutants).
import { describe, expect, test } from "vitest";
import {
  PUT_BACK_WINDOW_MS,
  baseAfterEdit,
  cleanName,
  editBookmarkLines,
  editBookmarks,
  keyEnd,
  locateInBase,
  notePutBacks,
  readHeader,
  scanBookmarkLines,
  serialQueue,
  tableKey,
  valueStart,
  writableUrl,
} from "../src/config/bookmarks-edit.ts";
import { MAX_BOOKMARK_DEPTH, MAX_BOOKMARK_TITLE } from "../src/config/bookmarks-file.ts";

type Ops = Parameters<typeof editBookmarkLines>[1];
type Change = Parameters<typeof editBookmarks>[2];

/** editBookmarkLines, expecting success. */
function lines(text: string, ops: Ops) {
  const r = editBookmarkLines(text, ops);
  if (!r.ok) throw new Error(r.error);
  return r.text;
}

/** editBookmarkLines' refusal. */
function refusal(text: string, ops: Ops) {
  const r = editBookmarkLines(text, ops);
  expect(r.ok).toBe(false);
  return r.ok ? "" : r.error;
}

/** editBookmarks on bookmarks.toml, expecting success. */
function edit(text: string, change: Change, bookmarklets: "none" | "user" | "agent" = "none") {
  const r = editBookmarks(text, "bookmarks.toml", change, { bookmarklets });
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** editBookmarks' refusal on bookmarks.toml. */
function editRefusal(text: string, change: Change, bookmarklets: "none" | "user" = "none") {
  const r = editBookmarks(text, "bookmarks.toml", change, { bookmarklets });
  expect(r.ok).toBe(false);
  return r.ok ? "" : r.error;
}

/** A line the writer adds. */
const url = (names: string[], value: string) => ({ names, folder: false, value });

describe("scanBookmarkLines: the forms a table and its lines may take", () => {
  test("bare, literal and spaced keys, multi-line values, tables and lines in file order", () => {
    const text = [
      "n = 1",
      "[bookmarks.b]",
      '"a" = "https://a/"',
      '"2" = "https://2/"',
      "[ bookmarks . '2' ]",
      'bare = "https://bare/"',
      "'lit/x'\t=\t\"https://lit/\"",
      '"q\\"u" = """',
      'https://m/"""',
      "\"one\" = '''https://one/'''",
      "\"lit\" = '''",
      "https://l/'''",
      '"after" = "https://after/"',
      "",
    ].join("\n");
    const s = scanBookmarkLines(text);
    if ("error" in s) throw new Error(s.error);
    // Integer-like keys come first in a JavaScript object: the scan keeps the file's order.
    expect(s.tables.map((t) => [t.name, t.header])).toEqual([
      ["b", 2],
      ["2", 5],
    ]);
    expect(s.tables[0]?.lines.map((l) => [l.line, l.names])).toEqual([
      [3, ["a"]],
      [4, ["2"]],
    ]);
    expect(s.tables[1]?.lines).toEqual([
      { line: 6, end: 6, names: ["bare"], folder: false, value: "https://bare/" },
      { line: 7, end: 7, names: ["lit", "x"], folder: false, value: "https://lit/" },
      { line: 8, end: 9, names: ['q"u'], folder: false, value: "https://m/" },
      { line: 10, end: 10, names: ["one"], folder: false, value: "https://one/" },
      { line: 11, end: 12, names: ["lit"], folder: false, value: "https://l/" },
      { line: 13, end: 13, names: ["after"], folder: false, value: "https://after/" },
    ]);
    // Integers stay exact, as config.toml's reader keeps them.
    expect(s.value.n).toBe(1n);
  });

  test("a header with quoted, literal and spaced names; one TOML escapes JSON lacks is refused", () => {
    const s = scanBookmarkLines(
      '[ bookmarks . "w o" ]\n"a" = "https://a/"\n[\t\'bookmarks\'\t.\tlit\t] # c\n"b" = "https://b/"\n',
    );
    if ("error" in s) throw new Error(s.error);
    expect(s.tables.map((t) => [t.name, t.header])).toEqual([
      ["w o", 1],
      ["lit", 3],
    ]);
    expect(scanBookmarkLines('[bookmarks."\\u0041"]\n"a" = "https://a/"\n')).toMatchObject({
      tables: [{ name: "A" }],
    });
    expect(scanBookmarkLines('[bookmarks."\\U00000041"]\n"a" = "https://a/"\n')).toEqual({
      error: "line 1: [bookmarks.A] is not a table header of its own; write-back edits only those",
    });
  });

  test("what the writer cannot edit: TOML errors, inline tables, values and paths it does not hold", () => {
    expect(scanBookmarkLines("a = \n")).toEqual({ error: "line 1: invalid value" });
    const long = "w".repeat(100);
    expect(scanBookmarkLines(`[bookmarks]\n${long} = { "a" = "https://a/" }\n`)).toEqual({
      error: `line 2: [bookmarks.${"w".repeat(80)}] is not a table header of its own; write-back edits only those`,
    });
    expect(scanBookmarkLines('[bookmarks.work]\n"x" = "https://x/"\n"a" = 1\n')).toEqual({
      error: 'line 3: not a "path" = "URL" line',
    });
    const deep = Array.from({ length: MAX_BOOKMARK_DEPTH + 1 }, (_, i) => `f${i}`).join("/");
    expect(scanBookmarkLines(`[bookmarks.work]\n"${deep}" = "https://x/"\n`)).toEqual({
      error: 'line 2: not a "path" = "URL" line',
    });
    // A setting of config.toml's [bookmarks] is not a table.
    const s = scanBookmarkLines('[bookmarks]\nbookmarklets = "user"\n');
    expect(s).toEqual({ tables: [], value: { bookmarks: { bookmarklets: "user" } } });
  });
});

describe("editBookmarkLines: lines of every form, and every refusal", () => {
  test("a multi-line value is one line: removed, moved and replaced whole", () => {
    const text = [
      "[bookmarks.a]",
      '"m" = """',
      'https://m/"""',
      "\"l\" = '''",
      "https://l/'''",
      '"z" = "https://z/"',
      "[bookmarks.b]",
      '"y" = "https://y/"',
      "",
    ].join("\n");
    expect(lines(text, [{ op: "remove", line: 2 }])).toBe(
      text.replace('"m" = """\nhttps://m/"""\n', ""),
    );
    expect(lines(text, [{ op: "remove", line: 4 }])).toBe(
      text.replace("\"l\" = '''\nhttps://l/'''\n", ""),
    );
    expect(lines(text, [{ op: "move", line: 2, table: "b" }])).toBe(
      [
        "[bookmarks.a]",
        "\"l\" = '''",
        "https://l/'''",
        '"z" = "https://z/"',
        "[bookmarks.b]",
        '"y" = "https://y/"',
        '"m" = """',
        'https://m/"""',
        "",
      ].join("\n"),
    );
    // A new key keeps the value's rows.
    expect(lines(text, [{ op: "replace", line: 2, names: ["n"] }])).toBe(
      text.replace('"m" = """', '"n" = """'),
    );
    // A value spanning rows cannot be rewritten in place.
    expect(refusal(text, [{ op: "replace", line: 2, value: "https://x/" }])).toBe(
      "line 2: not a one-line value",
    );
    expect(refusal(text, [{ op: "replace", line: 2, keep: 6 }])).toBe(
      "line 2: not a one-line value",
    );
    expect(refusal(text, [{ op: "replace", line: 4, bare: true }])).toBe(
      "line 4: not a one-line value",
    );
  });

  test("bare, literal and spaced keys are rewritten with the value and comment kept", () => {
    const text = "[bookmarks.a]\n  bare\t=\t'https://b/'  # b\n'lit' = \"https://l/\"\n";
    expect(lines(text, [{ op: "replace", line: 2, names: ["new"] }])).toBe(
      "[bookmarks.a]\n  \"new\"\t=\t'https://b/'  # b\n'lit' = \"https://l/\"\n",
    );
    expect(lines(text, [{ op: "replace", line: 3, names: ["x"], folder: false }])).toBe(
      '[bookmarks.a]\n  bare\t=\t\'https://b/\'  # b\n"x" = "https://l/"\n',
    );
    expect(lines(text, [{ op: "replace", line: 2, value: "https://c/" }])).toBe(
      '[bookmarks.a]\n  bare\t=\t"https://c/"  # b\n\'lit\' = "https://l/"\n',
    );
    // A folder's flag alone rewrites the key as a folder's.
    expect(lines(text, [{ op: "replace", line: 3, folder: true, value: "" }])).toBe(
      '[bookmarks.a]\n  bare\t=\t\'https://b/\'  # b\n"lit/" = ""\n',
    );
    // `bare` drops the line's comment; `keep` takes another line's, spaces and all.
    expect(lines(text, [{ op: "replace", line: 2, bare: true }])).toBe(
      "[bookmarks.a]\n  bare\t=\t'https://b/'\n'lit' = \"https://l/\"\n",
    );
    expect(lines(text, [{ op: "replace", line: 3, keep: 2 }])).toBe(
      "[bookmarks.a]\n  bare\t=\t'https://b/'  # b\n'lit' = \"https://l/\"  # b\n",
    );
    // An added line takes the comment of the line it keeps.
    expect(
      lines(text, [{ op: "add", table: "a", lines: [{ ...url(["n"], "https://n/"), keep: 2 }] }]),
    ).toBe(text + '"n" = "https://n/"  # b\n');
  });

  test("a kept comment on a CRLF line comes without the CR, and the line keeps its own", () => {
    const text = '[bookmarks.a]\r\n"a" = "https://a/" # a\r\n"b" = "https://b/"\r\n';
    expect(lines(text, [{ op: "replace", line: 3, keep: 2 }])).toBe(
      '[bookmarks.a]\r\n"a" = "https://a/" # a\r\n"b" = "https://b/" # a\r\n',
    );
    expect(lines(text, [{ op: "replace", line: 2, bare: true }])).toBe(
      '[bookmarks.a]\r\n"a" = "https://a/"\r\n"b" = "https://b/"\r\n',
    );
  });

  test("removing the only table of a file without a last line break leaves it empty", () => {
    for (const end of ["\n", "\r\n"]) {
      const text = `[bookmarks.a]${end}x = "https://a.example/"`;
      expect(lines(text, [{ op: "removeTable", name: "a" }])).toBe("");
    }
  });

  test("each operation on a line or table that is not there is refused with its reason", () => {
    const text = '[bookmarks.a]\n"x" = "https://x/"\n[bookmarks.b]\n"y" = "https://y/"\n';
    const add = (table: string, after?: number | string) =>
      refusal(text, [{ op: "add", table, after, lines: [url(["n"], "https://n/")] }]);
    expect(add("zz")).toBe("no place for the new lines in [bookmarks.zz]");
    // After a line of another table, a header or a line that is not one.
    expect(add("a", 4)).toBe("no place for the new lines in [bookmarks.a]");
    expect(add("a", 3)).toBe("no place for the new lines in [bookmarks.a]");
    expect(add("a", "nope")).toBe("no place for the new lines in [bookmarks.a]");
    expect(refusal(text, [{ op: "remove", line: 1 }])).toBe("line 1 is not a bookmark's line");
    expect(
      refusal(text, [
        { op: "remove", line: 2 },
        { op: "remove", line: 2 },
      ]),
    ).toBe("line 2 is not a bookmark's line");
    expect(refusal(text, [{ op: "move", line: 3, table: "b" }])).toBe(
      "line 3 is not a bookmark's line",
    );
    expect(refusal(text, [{ op: "move", line: 2, table: "zz" }])).toBe(
      "no place for line 2 in [bookmarks.zz]",
    );
    // After itself: the line is out of the table while it moves.
    expect(refusal(text, [{ op: "move", line: 2, table: "a", after: 2 }])).toBe(
      "no place for line 2 in [bookmarks.a]",
    );
    expect(
      refusal(text, [
        { op: "remove", line: 4 },
        { op: "move", line: 2, table: "b", after: 4 },
      ]),
    ).toBe("no place for line 2 in [bookmarks.b]");
    expect(refusal(text, [{ op: "replace", line: 1, value: "https://z/" }])).toBe(
      "line 1 is not a bookmark's line",
    );
    expect(
      refusal(text, [
        { op: "remove", line: 2 },
        { op: "replace", line: 2, value: "https://z/" },
      ]),
    ).toBe("line 2 is not a bookmark's line");
    expect(refusal(text, [{ op: "addTable", name: "a" }])).toBe("[bookmarks.a] is there already");
    expect(refusal(text, [{ op: "renameTable", from: "zz", to: "c" }])).toBe("no [bookmarks.zz]");
    expect(refusal(text, [{ op: "renameTable", from: "a", to: "b" }])).toBe(
      "[bookmarks.b] is there already",
    );
    expect(refusal(text, [{ op: "removeTable", name: "zz" }])).toBe("no [bookmarks.zz]");
    expect(refusal("a = \n", [])).toBe("line 1: invalid value");
  });

  test("a line moved out is no longer there; a removed table's lines are gone too", () => {
    const text = '[bookmarks.a]\n"x" = "https://x/"\n[bookmarks.b]\n"y" = "https://y/"\n';
    // A moved line stays a line: it can be moved again, and replaced where it went.
    expect(
      lines(text, [
        { op: "move", line: 2, table: "b" },
        { op: "replace", line: 2, value: "https://z/" },
        { op: "move", line: 2, table: "b", after: 0 },
      ]),
    ).toBe('[bookmarks.a]\n[bookmarks.b]\n"x" = "https://z/"\n"y" = "https://y/"\n');
    expect(
      refusal(text, [
        { op: "removeTable", name: "a" },
        { op: "remove", line: 2 },
      ]),
    ).toBe("line 2 is not a bookmark's line");
    expect(
      refusal(text, [
        { op: "removeTable", name: "a" },
        { op: "add", table: "a", lines: [url(["n"], "https://n/")] },
      ]),
    ).toBe("no place for the new lines in [bookmarks.a]");
    // A table removed and added again starts empty.
    expect(
      lines(text, [
        { op: "removeTable", name: "a" },
        { op: "addTable", name: "a" },
        { op: "add", table: "a", lines: [url(["n"], "https://n/")] },
      ]),
    ).toBe('[bookmarks.b]\n"y" = "https://y/"\n\n[bookmarks.a]\n"n" = "https://n/"\n');
  });

  test("lines go after a new line by its id, in order, and at 0 above the first line's comments", () => {
    const text = [
      "[bookmarks.a]",
      "# top",
      '"x" = "https://x/"',
      "",
      "# about y",
      '"y" = "https://y/"',
      "[other]",
      "k = 1",
      "[bookmarks.b]",
      "# b's own",
      "",
    ].join("\n");
    const out = lines(text, [
      { op: "add", table: "a", after: 0, lines: [{ ...url(["n1"], "https://1/"), id: "one" }] },
      { op: "add", table: "a", after: "one", lines: [url(["n2"], "https://2/")] },
      {
        op: "add",
        table: "a",
        after: 3,
        lines: [url(["n3"], "https://3/"), url(["n4"], "https://4/")],
      },
      { op: "add", table: "b", after: 0, lines: [url(["m"], "https://m/")] },
      { op: "add", table: "a", lines: [url(["end"], "https://e/")] },
    ]);
    expect(out.split("\n")).toEqual([
      "[bookmarks.a]",
      '"n1" = "https://1/"',
      '"n2" = "https://2/"',
      "# top",
      '"x" = "https://x/"',
      '"n3" = "https://3/"',
      '"n4" = "https://4/"',
      "",
      "# about y",
      '"y" = "https://y/"',
      '"end" = "https://e/"',
      "[other]",
      "k = 1",
      "[bookmarks.b]",
      '"m" = "https://m/"',
      "# b's own",
      "",
    ]);
    // Two lines without ids get ids of their own: the second goes after the first.
    const two = lines("[bookmarks.a]\n", [
      { op: "add", table: "a", lines: [url(["p"], "https://p/")] },
      { op: "add", table: "a", lines: [url(["q"], "https://q/")] },
    ]);
    expect(two).toBe('[bookmarks.a]\n"p" = "https://p/"\n"q" = "https://q/"\n');
  });

  test("at 0, the comment block right above the first line goes with it, not the one above that", () => {
    const text = '[bookmarks.a]\n# far\n\n# near\n"x" = "https://x/"\n';
    expect(
      lines(text, [{ op: "add", table: "a", after: 0, lines: [url(["n"], "https://n/")] }]),
    ).toBe('[bookmarks.a]\n# far\n\n"n" = "https://n/"\n# near\n"x" = "https://x/"\n');
    // Lines of another table after this one's header are no anchor at 0.
    const t2 = '[bookmarks.a]\n[bookmarks.b]\n"y" = "https://y/"\n';
    expect(
      lines(t2, [{ op: "add", table: "a", after: 0, lines: [url(["n"], "https://n/")] }]),
    ).toBe('[bookmarks.a]\n"n" = "https://n/"\n[bookmarks.b]\n"y" = "https://y/"\n');
  });

  test("a table added after a file with no final line break, or one ending in a blank line", () => {
    expect(lines('[bookmarks.a]\n"x" = "https://x/"', [{ op: "addTable", name: "b" }])).toBe(
      '[bookmarks.a]\n"x" = "https://x/"\n\n[bookmarks.b]\n',
    );
    expect(lines('[bookmarks.a]\n"x" = "https://x/"\n\n', [{ op: "addTable", name: "b" }])).toBe(
      '[bookmarks.a]\n"x" = "https://x/"\n\n[bookmarks.b]\n',
    );
    expect(lines("", [{ op: "addTable", name: "my b" }])).toBe('[bookmarks."my b"]\n');
    expect(lines("\n", [{ op: "addTable", name: "b" }])).toBe("\n[bookmarks.b]\n");
    expect(lines('[bookmarks.a]\r\n"x" = "https://x/"\r\n', [{ op: "addTable", name: "b" }])).toBe(
      '[bookmarks.a]\r\n"x" = "https://x/"\r\n\r\n[bookmarks.b]\r\n',
    );
    // Two tables in one edit: the second after the first, one blank line apart.
    expect(
      lines("[bookmarks.a]\n", [
        { op: "addTable", name: "b" },
        { op: "addTable", name: "c" },
      ]),
    ).toBe("[bookmarks.a]\n\n[bookmarks.b]\n\n[bookmarks.c]\n");
    expect(lines("x = 1", [{ op: "addTable", name: "b" }])).toBe("x = 1\n\n[bookmarks.b]\n");
  });

  test("two tables added to a CRLF file without a final line break keep CRLF on every line", () => {
    // The first table's own blank last line is where the second goes: the blank between them
    // then gets the file's CR too, as it does when the file ends in a line break.
    expect(
      lines('[bookmarks.a]\r\n"x" = "https://x/"', [
        { op: "addTable", name: "b" },
        { op: "addTable", name: "c" },
      ]),
    ).toBe('[bookmarks.a]\r\n"x" = "https://x/"\r\n\r\n[bookmarks.b]\r\n\r\n[bookmarks.c]\r\n');
  });

  test("an operation the writer does not know changes nothing", () => {
    // place() relies on it: what it returns for no lines is skipped, whatever it holds.
    const text = '[bookmarks.a]\n"x" = "https://x/"\n';
    const unknown = { op: "removeAll", name: "a" } as unknown as Ops[number];
    expect(lines(text, [unknown])).toBe(text);
    expect(lines(text, [unknown, { op: "remove", line: 2 }])).toBe("[bookmarks.a]\n");
  });

  test("a CRLF file without a final line break: its last line, moved, keeps no CR at the end", () => {
    const text = '[bookmarks.a]\r\n"x" = "https://x/"\r\n[bookmarks.b]\r\n"y" = "https://y/"';
    expect(lines(text, [{ op: "move", line: 2, table: "b" }])).toBe(
      '[bookmarks.a]\r\n[bookmarks.b]\r\n"y" = "https://y/"\r\n"x" = "https://x/"',
    );
    // The old last line moved away: the new last row ends the file without a line break.
    expect(lines(text, [{ op: "move", line: 4, table: "a" }])).toBe(
      '[bookmarks.a]\r\n"x" = "https://x/"\r\n"y" = "https://y/"\r\n[bookmarks.b]',
    );
    // The last line removed, a line added after the new last row.
    expect(
      lines(text, [
        { op: "remove", line: 4 },
        { op: "add", table: "a", lines: [url(["n"], "https://n/")] },
      ]),
    ).toBe('[bookmarks.a]\r\n"x" = "https://x/"\r\n"n" = "https://n/"\r\n[bookmarks.b]');
  });

  test("renaming a table renames its lines' table and keeps text around the header", () => {
    const text =
      '  [ bookmarks.a ] # mine\n"x" = "https://x/"\n[bookmarks.b]\n"y" = "https://y/"\n';
    const out = lines(text, [
      { op: "renameTable", from: "a", to: "c" },
      { op: "add", table: "c", lines: [url(["n"], "https://n/")] },
      { op: "move", line: 4, table: "c", after: 0 },
    ]);
    expect(out).toBe(
      '  [bookmarks.c] # mine\n"y" = "https://y/"\n"x" = "https://x/"\n"n" = "https://n/"\n[bookmarks.b]\n',
    );
    expect(
      refusal(text, [
        { op: "renameTable", from: "a", to: "c" },
        { op: "add", table: "a", lines: [url(["n"], "https://n/")] },
      ]),
    ).toBe("no place for the new lines in [bookmarks.a]");
    // The old name is free again.
    expect(
      lines(text, [
        { op: "renameTable", from: "a", to: "c" },
        { op: "addTable", name: "a" },
      ]),
    ).toBe(
      '  [bookmarks.c] # mine\n"x" = "https://x/"\n[bookmarks.b]\n"y" = "https://y/"\n\n[bookmarks.a]\n',
    );
  });

  test("removing a table keeps comments and other rows, and the tables around it", () => {
    const text = [
      "[bookmarks.a]",
      "# a's comment",
      '"x" = "https://x/"',
      '"f/" = ""',
      "[bookmarks.b]",
      '"y" = "https://y/"',
      "",
    ].join("\n");
    expect(lines(text, [{ op: "removeTable", name: "a" }])).toBe(
      '# a\'s comment\n[bookmarks.b]\n"y" = "https://y/"\n',
    );
    // A removed table's lines are gone even when a move put another table's line among them.
    expect(
      lines(text, [
        { op: "move", line: 6, table: "a" },
        { op: "removeTable", name: "a" },
      ]),
    ).toBe("# a's comment\n[bookmarks.b]\n");
  });

  test("the result must read back as meant: a line that cannot share its folder is refused", () => {
    // Two keys of one table that read as the same path: the file would not parse.
    expect(
      refusal('[bookmarks.a]\n"x" = "https://x/"\n', [
        { op: "add", table: "a", lines: [url(["x"], "https://y/")] },
      ]),
    ).toMatch(/^the edit would not read back: line 3: /);
    // A key the scan reads as another path than the one meant.
    expect(
      refusal('[bookmarks.a]\n"x" = "https://x/"\n', [
        { op: "add", table: "a", lines: [url([" y "], "https://y/")] },
      ]),
    ).toBe("the edit would not read back as meant; nothing written");
  });

  test("tableKey writes a bare name bare, anything else quoted", () => {
    expect(tableKey("work_2-x")).toBe("work_2-x");
    expect(tableKey("my work")).toBe('"my work"');
    expect(tableKey("a.b")).toBe('"a.b"');
  });
});

describe("cleanName and writableUrl at their limits", () => {
  test("controls become spaces, DEL too, the space itself stays; surrogates become U+FFFD", () => {
    expect(cleanName("a\u001fb\u007fc d")).toBe("a b c d");
    expect(cleanName("x\u0020y")).toBe("x y");
    expect(cleanName("\ud800a\udfffb")).toBe("\ufffda\ufffdb");
    // Characters around the surrogate range are kept.
    expect(cleanName("\ud7ff\ue000")).toBe("\ud7ff\ue000");
    expect(cleanName("\u{1f600}")).toBe("\u{1f600}");
  });

  test("a name at the limit is whole; past it, cut without splitting a pair or keeping a space", () => {
    const at = "a".repeat(MAX_BOOKMARK_TITLE);
    expect(cleanName(at)).toBe(at);
    expect(cleanName(`${at}b`)).toBe(at);
    // A pair across the cut goes whole.
    const pair = `${"a".repeat(MAX_BOOKMARK_TITLE - 1)}\u{1f600}`;
    expect(cleanName(pair)).toBe("a".repeat(MAX_BOOKMARK_TITLE - 1));
    // A space before the cut goes too; one at the start was trimmed before.
    const spaced = ` ${"a".repeat(MAX_BOOKMARK_TITLE - 1)} bc`;
    expect(cleanName(spaced)).toBe("a".repeat(MAX_BOOKMARK_TITLE - 1));
  });

  test("writableUrl says why a URL cannot be written, and lets a bookmarklet in for user and agent", () => {
    expect(writableUrl("data:text/plain,x", "user")).toEqual({
      error: expect.stringMatching(/^bookmarks\.toml cannot hold it: ./),
    });
    expect(writableUrl("https://a.example", "none")).toEqual({ url: "https://a.example/" });
    const js = "javascript:void(0)";
    const refused = {
      error:
        'a bookmarklet is written to bookmarks.toml only with [bookmarks] bookmarklets = "user" or "agent"',
    };
    expect(writableUrl(js, "none")).toEqual(refused);
    expect(writableUrl(js, "user")).toEqual({ url: js });
    expect(writableUrl(js, "agent")).toEqual({ url: js });
  });
});

describe("the base after an edit and the put-back history at their edges", () => {
  const base = {
    tables: [
      {
        name: "a",
        folder: "fa",
        entries: [
          { path: ["f"], kind: "folder" as const, guid: "g-f" },
          { path: ["f", "x"], kind: "bookmark" as const, url: "https://x/", guid: "g-x" },
          { path: ["fx"], kind: "bookmark" as const, url: "https://fx/", guid: "g-fx" },
          { path: ["f"], kind: "bookmark" as const, url: "https://f/", guid: "g-fb" },
        ],
      },
      { name: "b", folder: "fb", entries: [] },
    ],
  };

  test("locateInBase finds a table's folder, an item, or nothing (no base at all too)", () => {
    expect(locateInBase(base, "fb")).toEqual({ table: "b", kind: "table", path: [] });
    expect(locateInBase(base, "g-x")).toEqual({ table: "a", kind: "bookmark", path: ["f", "x"] });
    expect(locateInBase(base, "none")).toBeNull();
    expect(locateInBase(null, "fb")).toBeNull();
  });

  test("a folder's move takes the entries below it and its own, not a bookmark of its name", () => {
    const after = baseAfterEdit(base, {
      moves: [{ table: "a", kind: "folder", from: ["f"], toTable: "b", to: ["g"] }],
    });
    expect(after.tables[0]?.entries.map((e) => e.guid)).toEqual(["g-fx", "g-fb"]);
    expect(after.tables[1]?.entries).toEqual([
      { path: ["g"], kind: "folder", guid: "g-f" },
      { path: ["g", "x"], kind: "bookmark", url: "https://x/", guid: "g-x" },
    ]);
    // A bookmark's move takes that bookmark only, not the folder of its name.
    const b = baseAfterEdit(base, {
      moves: [{ table: "a", kind: "bookmark", from: ["f"], toTable: "a", to: ["h"] }],
    });
    expect(b.tables[0]?.entries.map((e) => [e.guid, e.path])).toEqual([
      ["g-f", ["f"]],
      ["g-x", ["f", "x"]],
      ["g-fx", ["fx"]],
      ["g-fb", ["h"]],
    ]);
    // The base given is never changed.
    expect(base.tables[0]?.entries).toHaveLength(4);
  });

  test("moves from or to a table the base lacks; drops, adds and removals of unknown tables", () => {
    const fromUnknown = baseAfterEdit(base, {
      moves: [{ table: "zz", kind: "folder", from: ["f"], toTable: "b", to: ["g"] }],
    });
    expect(fromUnknown).toEqual(base);
    const toUnknown = baseAfterEdit(base, {
      moves: [{ table: "a", kind: "bookmark", from: ["fx"], toTable: "zz", to: ["g"] }],
    });
    expect(toUnknown.tables[0]?.entries.map((e) => e.guid)).toEqual(["g-f", "g-x", "g-fb"]);
    expect(toUnknown.tables.map((t) => t.name)).toEqual(["a", "b"]);
    expect(
      baseAfterEdit(base, {
        drop: [{ table: "zz", kind: "folder", path: ["f"] }],
        add: [{ table: "zz", entries: [{ path: ["n"], kind: "folder", guid: "n" }] }],
        renameTable: { from: "zz", to: "a" },
        removeTable: "zz",
      }),
    ).toEqual(base);
    const dropped = baseAfterEdit(base, {
      drop: [{ table: "a", kind: "folder", path: ["f"] }],
      // The rename comes first: the rest name the table by its new name.
      add: [{ table: "c", entries: [{ path: ["n"], kind: "folder", guid: "n" }] }],
      renameTable: { from: "b", to: "c" },
    });
    expect(dropped.tables).toEqual([
      { ...base.tables[0], entries: [base.tables[0]?.entries[2], base.tables[0]?.entries[3]] },
      { name: "c", folder: "fb", entries: [{ path: ["n"], kind: "folder", guid: "n" }] },
    ]);
    // An empty table name is still a name to remove.
    const named = { tables: [{ name: "", folder: "e", entries: [] }, ...base.tables] };
    expect(baseAfterEdit(named, { removeTable: "" }).tables.map((t) => t.name)).toEqual(["a", "b"]);
  });

  test("put-backs at the window's edge, and history pruned only once every time is old", () => {
    const history = new Map<string, number[]>();
    const one = [{ table: "t", id: "x" }];
    expect(notePutBacks(history, one, 0)).toEqual([]);
    expect(notePutBacks(history, one, 1)).toEqual([]);
    // The first is exactly a window old: no longer counted.
    expect(notePutBacks(history, one, PUT_BACK_WINDOW_MS)).toEqual([]);
    expect(history.get("t\0x")).toEqual([1, PUT_BACK_WINDOW_MS]);
    expect(notePutBacks(history, one, PUT_BACK_WINDOW_MS + 1)).toEqual([]);
    expect(notePutBacks(history, one, PUT_BACK_WINDOW_MS + 2)).toEqual(["t"]);
    const w = PUT_BACK_WINDOW_MS;
    // Another item's put-back keeps x's history while one of its times is recent.
    notePutBacks(history, [{ table: "t", id: "y" }], 2 * w + 1);
    expect(history.get("t\0x")).toEqual([w, w + 1, w + 2]);
    notePutBacks(history, [{ table: "t", id: "y" }], 2 * w + 2);
    expect(history.has("t\0x")).toBe(false);
    expect(history.get("t\0y")).toEqual([2 * w + 1, 2 * w + 2]);
  });

  test("idle() waits for a task queued after idle() began, until it ends", async () => {
    const q = serialQueue();
    let releaseFirst = () => {};
    let releaseSecond = () => {};
    const first = new Promise<void>((r) => (releaseFirst = r));
    const second = new Promise<void>((r) => (releaseSecond = r));
    void q.run(() => first);
    let idle = false;
    const settled = q.idle().then(() => (idle = true));
    void q.run(() => second);
    releaseFirst();
    await new Promise((r) => setTimeout(r, 0));
    expect(idle).toBe(false);
    releaseSecond();
    await settled;
    expect(idle).toBe(true);
  });
});

describe("editBookmarks: each refusal with its reason, and the results at their edges", () => {
  const T = [
    "[bookmarks.a]",
    '"x" = "https://x/"',
    '"f/p" = "https://p/"',
    '"f/q" = "https://q/"',
    '"f/r" = "https://r/"',
    "[bookmarks.b]",
    '"y" = "https://y/"',
    "",
  ].join("\n");
  const long = "t".repeat(100);
  const cut = "t".repeat(80);

  test("a file the writer cannot read, and a table it lacks, are refused by name", () => {
    expect(editRefusal("a = \n", { op: "removeTable", name: "a" })).toBe(
      "bookmarks.toml: line 1: invalid value",
    );
    const missing = `bookmarks.toml has no [bookmarks.${cut}]`;
    expect(editRefusal(T, { op: "add", table: long, folders: [], title: "n", url: null })).toBe(
      missing,
    );
    expect(editRefusal(T, { op: "removeTable", name: long })).toBe(missing);
    expect(editRefusal(T, { op: "remove", table: long, kind: "bookmark", path: ["x"] })).toBe(
      missing,
    );
    expect(editRefusal(T, { op: "renameTable", from: long, to: "c" })).toBe(missing);
    expect(editRefusal(T, { op: "mergeTable", from: long, to: "a" })).toBe(missing);
    expect(editRefusal(T, { op: "mergeTable", from: "a", to: long })).toBe(missing);
    expect(
      editRefusal(T, {
        op: "addTree",
        table: long,
        folders: [],
        node: { title: "n", url: "https://n/" },
      }),
    ).toBe(missing);
    expect(editRefusal(T, { op: "append", table: long, items: [] })).toBe(missing);
    const move = {
      op: "move" as const,
      kind: "bookmark" as const,
      path: ["x"],
      toFolders: [],
      toTitle: "x",
    };
    expect(editRefusal(T, { ...move, table: long, toTable: "a" })).toBe(missing);
    expect(editRefusal(T, { ...move, table: "a", toTable: long })).toBe(missing);
  });

  test("add: empty names are refused; a folder by its title; an untitled bookmark named by its URL", () => {
    expect(
      editRefusal(T, { op: "add", table: "a", folders: ["f", " \u0001 "], title: "n", url: null }),
    ).toBe("bookmark: empty folder name");
    expect(editRefusal(T, { op: "add", table: "a", folders: [], title: " ", url: null })).toBe(
      "folder: empty name",
    );
    const folder = edit(T, { op: "add", table: "a", folders: ["f"], title: "new", url: null });
    expect(folder.path).toEqual(["f", "new"]);
    expect(folder.text).toBe(
      T.replace('"f/r" = "https://r/"\n', '"f/r" = "https://r/"\n"f/new/" = ""\n'),
    );
    // A folder that is there changes nothing, and says so.
    expect(edit(T, { op: "add", table: "a", folders: [], title: "f", url: null })).toEqual({
      ok: true,
      text: T,
      path: ["f"],
      moves: [],
      entries: [],
      removed: 0,
      written: 0,
      unchanged: true,
    });
    const untitled = edit(T, {
      op: "add",
      table: "a",
      folders: ["f"],
      title: null,
      url: "https://n.example",
    });
    expect(untitled.path).toEqual(["f", "https://n.example/"]);
    expect(untitled).not.toHaveProperty("renamed");
    expect(untitled.unchanged).toBe(false);
    // After the folder's last line, not its second.
    expect(untitled.text.split("\n")[5]).toBe(
      String.raw`"f/https:\\/\\/n.example\\/" = "https://n.example/"`,
    );
    expect(
      editRefusal(T, { op: "add", table: "a", folders: [], title: "d", url: "data:,x" }),
    ).toMatch(/^bookmarks\.toml cannot hold it: /);
  });

  test("add: a bookmark beside a folder's empty line and a bookmark of the folder's name", () => {
    const text = '[bookmarks.a]\n"f" = "https://f/"\n"g/" = ""\n"g/h/" = ""\n';
    // The bookmark named f is not f's empty line: the new line goes at the table's end.
    expect(
      edit(text, { op: "add", table: "a", folders: ["f"], title: "n", url: "https://n/" }).text,
    ).toBe(`${text}"f/n" = "https://n/"\n`);
    // The deepest empty line gives way, and the one above goes too.
    expect(
      edit(text, { op: "add", table: "a", folders: ["g", "h"], title: "n", url: "https://n/" })
        .text,
    ).toBe('[bookmarks.a]\n"f" = "https://f/"\n"g/h/n" = "https://n/"\n');
    const reversed = '[bookmarks.a]\n"g/h/" = ""\n"g/" = ""\n';
    expect(
      edit(reversed, { op: "add", table: "a", folders: ["g", "h"], title: "n", url: "https://n/" })
        .text,
    ).toBe('[bookmarks.a]\n"g/h/n" = "https://n/"\n');
  });

  test("move: refusals, its own place, a rename that clashes, an untitled bookmark", () => {
    const move = (
      path: string[],
      toFolders: string[],
      toTitle: string,
      kind: "bookmark" | "folder" = "bookmark",
    ) => ({ op: "move", table: "a", kind, path, toTable: "a", toFolders, toTitle }) as const;
    expect(editRefusal(T, move(["nope", "z"], [], "z"))).toBe('"nope/z" is not in bookmarks.toml');
    expect(editRefusal(T, move(["x"], [" "], "z"))).toBe("move: empty folder name");
    expect(editRefusal(T, move(["f"], ["f", "g"], "f", "folder"))).toBe("move: not into itself");
    expect(editRefusal(T, move(["f"], [], " ", "folder"))).toBe("rename: empty name");
    // A bookmark may go into a folder of its own name; a folder into another table's of its name.
    const bm = '[bookmarks.a]\n"f" = "https://f/"\n"f/z" = "https://z/"\n';
    expect(edit(bm, move(["f"], ["f"], "f")).path).toEqual(["f", "f"]);
    expect(
      edit(T, {
        op: "move",
        table: "a",
        kind: "folder",
        path: ["f"],
        toTable: "b",
        toFolders: ["f"],
        toTitle: "f",
      }).path,
    ).toEqual(["f", "f"]);
    // Its own place: nothing to write.
    const same = edit(T, move(["f", "q"], ["f"], "q"));
    expect(same).toEqual({
      ok: true,
      text: T,
      path: ["f", "q"],
      moves: [],
      entries: [],
      removed: 0,
      written: 0,
      unchanged: true,
    });
    // Without a title, a bookmark is named by its URL.
    const untitled = edit(T, move(["x"], ["f"], ""));
    expect(untitled.path).toEqual(["f", "https://x/"]);
    expect(untitled).not.toHaveProperty("renamed");
    const clash = edit(T, move(["x"], ["f"], "p"));
    expect(clash.renamed).toEqual({ from: "p", to: "p (2)" });
    expect(clash.moves).toEqual([
      { table: "a", kind: "bookmark", from: ["x"], toTable: "a", to: ["f", "p (2)"] },
    ]);
  });

  test("remove: the last line of a table, one of a folder's lines, a folder's bookmarks counted", () => {
    expect(editRefusal(T, { op: "remove", table: "a", kind: "bookmark", path: ["f"] })).toBe(
      '"f" is not in bookmarks.toml',
    );
    const last = edit(T, { op: "remove", table: "b", kind: "bookmark", path: ["y"] });
    expect(last.text).toBe(T.replace('"y" = "https://y/"\n', ""));
    expect(last.path).toEqual(["y"]);
    expect(last.removed).toBe(1);
    const one = edit(T, { op: "remove", table: "a", kind: "bookmark", path: ["f", "q"] });
    expect(one.text).toBe(T.replace('"f/q" = "https://q/"\n', ""));
    const text = '[bookmarks.a]\n"f/x" = "https://x/"\n"f/e/" = ""\n"f/y" = "https://y/"\n';
    const folder = edit(text, { op: "remove", table: "a", kind: "folder", path: ["f"] });
    expect(folder.removed).toBe(2);
    expect(folder.text).toBe("[bookmarks.a]\n");
  });

  test("renameTable and removeTable: refusals with the name cut, and the bookmarks counted", () => {
    expect(editRefusal(T, { op: "renameTable", from: "a", to: "b" })).toBe(
      "bookmarks.toml already has [bookmarks.b]",
    );
    expect(
      editRefusal(`${T}[bookmarks.${long}]\n`, { op: "renameTable", from: "a", to: long }),
    ).toBe(`bookmarks.toml already has [bookmarks.${cut}]`);
    expect(editRefusal(T, { op: "renameTable", from: "a", to: long })).toMatch(
      new RegExp(`^\\[bookmarks\\.${cut}\\]: .`),
    );
    const text = '[bookmarks.a]\n"x" = "https://x/"\n"e/" = ""\n"f/y" = "https://y/"\n';
    const r = edit(text, { op: "removeTable", name: "a" });
    expect(r.removed).toBe(2);
    expect(r.text).toBe("");
  });

  test("mergeTable: each top-level item moves once under its new name", () => {
    const text = [
      "[bookmarks.a]",
      '"x" = "https://x/"',
      "[bookmarks.b]",
      '"f/p" = "https://p/"',
      '"f/q" = "https://q/"',
      '"x" = "https://x2/"',
      '"y" = "https://y/"',
      "",
    ].join("\n");
    const r = edit(text, { op: "mergeTable", from: "b", to: "a" });
    expect(r.text).toBe(
      '[bookmarks.a]\n"x" = "https://x/"\n"f/p" = "https://p/"\n"f/q" = "https://q/"\n"x (2)" = "https://x2/"\n"y" = "https://y/"\n',
    );
    expect(r.moves).toEqual([
      { table: "b", kind: "folder", from: ["f"], toTable: "a", to: ["f"] },
      { table: "b", kind: "bookmark", from: ["x"], toTable: "a", to: ["x (2)"] },
      { table: "b", kind: "bookmark", from: ["y"], toTable: "a", to: ["y"] },
    ]);
  });

  test("addTree: depth, URLs, names and guids of a subtree from Places", () => {
    const deep = (n: number): { title: string; children?: unknown[]; url?: string } =>
      n === 0 ? { title: "leaf", url: "https://l/" } : { title: `d${n}`, children: [deep(n - 1)] };
    const add = (node: unknown, folders: string[] = []) =>
      ({ op: "addTree", table: "b", folders, node }) as Change;
    expect(edit(T, add(deep(MAX_BOOKMARK_DEPTH - 1))).path).toEqual([`d${MAX_BOOKMARK_DEPTH - 1}`]);
    expect(editRefusal(T, add(deep(MAX_BOOKMARK_DEPTH)))).toBe(
      `deeper than ${MAX_BOOKMARK_DEPTH} folders`,
    );
    expect(editRefusal(T, add({ title: "f", children: [{ title: "x", url: "data:,x" }] }))).toMatch(
      /^"f\/x": bookmarks\.toml cannot hold it: ./,
    );
    expect(editRefusal(T, add({ title: "f", children: [{ title: " ", children: [] }] }))).toBe(
      '"f": a folder without a name',
    );
    expect(editRefusal(T, add({ title: "n", url: "https://n/" }, [" "]))).toBe(
      "move: empty folder name",
    );
    expect(editRefusal(T, add({ title: " ", children: [] }))).toBe("move: empty name");
    const tree = {
      guid: "g-f",
      title: "f",
      children: [
        { title: "x", url: "https://x/" },
        { title: "x", children: [] },
        { guid: "g-x2", title: "x", url: "https://x2/" },
        { title: "", url: "https://untitled/" },
        { guid: "g-e", title: "e", children: [{ title: "in", url: "https://in/" }] },
        { title: "g", children: [] },
      ],
    };
    const r = edit(T, add(tree));
    expect(r.text).toBe(
      T +
        [
          '"f/x" = "https://x/"',
          '"f/x/" = ""',
          '"f/x (2)" = "https://x2/"',
          String.raw`"f/https:\\/\\/untitled\\/" = "https://untitled/"`,
          '"f/e/in" = "https://in/"',
          '"f/g/" = ""',
          "",
        ].join("\n"),
    );
    expect(r.entries).toEqual([
      { path: ["f"], kind: "folder", guid: "g-f" },
      { path: ["f", "x (2)"], kind: "bookmark", url: "https://x2/", guid: "g-x2" },
      { path: ["f", "e"], kind: "folder", guid: "g-e" },
    ]);
    expect(r).not.toHaveProperty("renamed");
  });

  test("addTrees: the path and the rename are the first item's; an untitled bookmark by its URL", () => {
    const r = edit(T, {
      op: "addTrees",
      table: "a",
      folders: [],
      nodes: [
        { title: "x", url: "https://x2/" },
        { title: "f", children: [] },
        { title: "", url: "https://u/" },
      ],
    });
    expect(r.path).toEqual(["x (2)"]);
    expect(r.renamed).toEqual({ from: "x", to: "x (2)" });
    expect(r.text.split("\n").slice(5, 8)).toEqual([
      '"x (2)" = "https://x2/"',
      '"f (2)/" = ""',
      String.raw`"https:\\/\\/u\\/" = "https://u/"`,
    ]);
    // Into a folder with an empty line: the first replaces it, the rest follow it.
    const e = edit('[bookmarks.a]\n"e/" = ""\n"z" = "https://z/"\n', {
      op: "addTrees",
      table: "a",
      folders: ["e"],
      nodes: [
        { title: "p", url: "https://p/" },
        { title: "q", url: "https://q/" },
      ],
    });
    expect(e.text).toBe(
      '[bookmarks.a]\n"e/p" = "https://p/"\n"e/q" = "https://q/"\n"z" = "https://z/"\n',
    );
    expect(e.path).toEqual(["e", "p"]);
  });

  test("append: what it skips, what it writes, and the empty folder lines it fills", () => {
    const text = '[bookmarks.a]\n"x" = "https://x/"\n"e/" = ""\n"e/s/" = ""\n';
    const deep = Array.from({ length: MAX_BOOKMARK_DEPTH + 1 }, (_, i) => `d${i}`);
    const r = edit(text, {
      op: "append",
      table: "a",
      items: [
        { names: [], url: "https://empty/" },
        { names: deep, url: "https://deep/" },
        { names: [" spaced"], url: "https://s/" },
        { names: ["ok", ""], url: "https://s/" },
        { names: ["x"], url: "https://x/" },
        { names: ["x"], url: null },
        { names: ["bad"], url: "data:,x" },
        { names: ["e", "s", "n"], url: "https://n/" },
        { names: ["n"], url: "https://n/" },
        { names: ["n"], url: "https://n2/" },
        { names: ["ff"], url: null },
      ],
    });
    expect(r.written).toBe(4);
    expect(r.unchanged).toBe(false);
    expect(r.text).toBe(
      '[bookmarks.a]\n"x" = "https://x/"\n"x/" = ""\n"e/s/n" = "https://n/"\n"n" = "https://n/"\n"ff/" = ""\n',
    );
    // At the depth limit, it is written.
    const at = deep.slice(0, MAX_BOOKMARK_DEPTH);
    expect(
      edit(text, { op: "append", table: "a", items: [{ names: at, url: "https://at/" }] }).written,
    ).toBe(1);
    expect(
      edit(text, { op: "append", table: "a", items: [{ names: ["x"], url: "https://x/" }] }),
    ).toEqual({
      ok: true,
      text,
      path: [],
      moves: [],
      entries: [],
      removed: 0,
      written: 0,
      unchanged: true,
    });
  });

  test("an edit of config.toml is read back as config.toml; a refused read-back names the file", () => {
    const config = '[bookmarks.a]\n"x" = "https://x/"\n';
    const r = editBookmarks(
      config,
      "config.toml",
      { op: "add", table: "a", folders: [], title: "n", url: "https://n/" },
      { bookmarklets: "none" },
    );
    expect(r).toMatchObject({ ok: true, text: `${config}"n" = "https://n/"\n`, unchanged: false });
    expect(
      editBookmarks(
        config,
        "config.toml",
        {
          op: "move",
          table: "a",
          kind: "bookmark",
          path: ["x"],
          toTable: "a",
          toFolders: [],
          toTitle: " y ",
        },
        { bookmarklets: "none" },
      ),
    ).toMatchObject({ ok: true, path: ["y"] });
  });
});

describe("editBookmarks and the line writer: shapes a file may have", () => {
  test("a value over three rows is one line, moved and removed whole", () => {
    const text = [
      "[bookmarks.a]",
      '"m" = """',
      "https://m/",
      '"""',
      '"z" = "https://z/"',
      "[bookmarks.b]",
      "",
    ].join("\n");
    expect(lines(text, [{ op: "remove", line: 2 }])).toBe(
      '[bookmarks.a]\n"z" = "https://z/"\n[bookmarks.b]\n',
    );
    expect(lines(text, [{ op: "move", line: 2, table: "b" }])).toBe(
      '[bookmarks.a]\n"z" = "https://z/"\n[bookmarks.b]\n"m" = """\nhttps://m/\n"""\n',
    );
  });

  test("a multi-line value moved to the end of a CRLF file without a final break keeps its CRs", () => {
    const text =
      '[bookmarks.a]\r\n"m" = """\r\nhttps://m/"""\r\n[bookmarks.b]\r\n"y" = "https://y/"';
    expect(lines(text, [{ op: "move", line: 2, table: "b" }])).toBe(
      '[bookmarks.a]\r\n[bookmarks.b]\r\n"y" = "https://y/"\r\n"m" = """\r\nhttps://m/"""',
    );
  });

  test("a moved multi-line bookmark takes no comment, as it has none after its first row", () => {
    const text = '[bookmarks.a]\n"f/m" = """\nhttps://m/"""\n"f/n" = "https://n/"\n"g/" = ""\n';
    const r = edit(text, {
      op: "move",
      table: "a",
      kind: "bookmark",
      path: ["f", "m"],
      toTable: "a",
      toFolders: ["g"],
      toTitle: "m",
    });
    expect(r.text).toBe('[bookmarks.a]\n"f/n" = "https://n/"\n"g/m" = "https://m/"\n');
    // The only line of its folder: the folder's empty line cannot take its place.
    expect(
      editRefusal(text.replace('"f/n" = "https://n/"\n', ""), {
        op: "move",
        table: "a",
        kind: "bookmark",
        path: ["f", "m"],
        toTable: "a",
        toFolders: [],
        toTitle: "m",
      }),
    ).toBe("bookmarks.toml: line 2: not a one-line value");
  });

  test("a quoted header name with an escaped quote; a blank of spaces ends a comment block", () => {
    const text = '[bookmarks."a\\"b"]\n"x" = "https://x/"\n';
    expect(lines(text, [{ op: "renameTable", from: 'a"b', to: "c" }])).toBe(
      '[bookmarks.c]\n"x" = "https://x/"\n',
    );
    const spaced = '[bookmarks.a]\n# far\n   \n# near\n"x" = "https://x/"\n';
    expect(
      lines(spaced, [{ op: "add", table: "a", after: 0, lines: [url(["n"], "https://n/")] }]),
    ).toBe('[bookmarks.a]\n# far\n   \n"n" = "https://n/"\n# near\n"x" = "https://x/"\n');
    // A last row of spaces counts as the blank line before a new table.
    expect(lines('[bookmarks.a]\n"x" = "https://x/"\n  \n', [{ op: "addTable", name: "b" }])).toBe(
      '[bookmarks.a]\n"x" = "https://x/"\n  \n[bookmarks.b]\n',
    );
  });

  test("a name past the limit keeps a whole pair before the cut", () => {
    const name = `\u{1f600}${"a".repeat(MAX_BOOKMARK_TITLE)}`;
    expect(cleanName(name)).toBe(`\u{1f600}${"a".repeat(MAX_BOOKMARK_TITLE - 2)}`);
  });

  test("a bookmark's path is matched whole, not as the start of a longer one", () => {
    const text = '[bookmarks.a]\n"f" = "https://f/"\n"f/x" = "https://x/"\n"f/y" = "https://y/"\n';
    const r = edit(text, { op: "remove", table: "a", kind: "bookmark", path: ["f", "x"] });
    expect(r.text).toBe('[bookmarks.a]\n"f" = "https://f/"\n"f/y" = "https://y/"\n');
    expect(r.removed).toBe(1);
    // A bookmark at its own place is unchanged, not renamed against itself.
    expect(
      edit(text, {
        op: "move",
        table: "a",
        kind: "bookmark",
        path: ["f"],
        toTable: "a",
        toFolders: [],
        toTitle: "f",
      }).unchanged,
    ).toBe(true);
    // The folder's own line names no child: a child may be called "undefined".
    expect(
      edit(text, { op: "add", table: "a", folders: ["f"], title: "undefined", url: "https://u/" })
        .path,
    ).toEqual(["f", "undefined"]);
  });

  test("into a folder with empty lines at two depths, the deeper one gives way wherever it is", () => {
    const text = '[bookmarks.a]\n"g/" = ""\n"z" = "https://z/"\n"g/h/" = ""\n';
    expect(
      edit(text, { op: "add", table: "a", folders: ["g", "h"], title: "n", url: "https://n/" })
        .text,
    ).toBe('[bookmarks.a]\n"z" = "https://z/"\n"g/h/n" = "https://n/"\n');
    // Nothing to add changes nothing, empty lines included.
    expect(edit(text, { op: "addTrees", table: "a", folders: ["g", "h"], nodes: [] }).text).toBe(
      text,
    );
  });

  test("a folder from Places without a children list is an empty folder", () => {
    const r = edit('[bookmarks.a]\n"x" = "https://x/"\n', {
      op: "addTree",
      table: "a",
      folders: [],
      node: { title: "f" },
    });
    expect(r.text).toBe('[bookmarks.a]\n"x" = "https://x/"\n"f/" = ""\n');
  });

  test("append tells paths apart by their names, not their joined text; empty lines kept apart", () => {
    const text =
      '[bookmarks.a]\n"a/b" = "https://ab/"\n"cd" = "https://cd/"\n"e/" = ""\n"x" = "https://x/"\n"z/" = ""\n';
    const r = edit(text, {
      op: "append",
      table: "a",
      items: [
        { names: ["ab"], url: "https://ab2/" },
        { names: ["c", "d"], url: "https://cd2/" },
        { names: ["e"], url: "https://e/" },
        { names: ["x", "y"], url: "https://xy/" },
      ],
    });
    expect(r.written).toBe(4);
    expect(r.text).toBe(
      text +
        '"ab" = "https://ab2/"\n"c/d" = "https://cd2/"\n"e" = "https://e/"\n"x/y" = "https://xy/"\n',
    );
  });

  test("a read-back error of bookmarks.toml refuses the edit and says so", () => {
    const text = 'other = 1\n[bookmarks.a]\n"x" = "https://x/"\n';
    expect(
      editRefusal(text, { op: "add", table: "a", folders: [], title: "n", url: "https://n/" }),
    ).toMatch(/^not written: .*only \[bookmarks\.<workspace>\] tables belong here/);
  });
});

describe("the key and header readers on rows that are not what they look for", () => {
  test("keyEnd: where a key ends before its `=`, and -1 for an unclosed or missing key", () => {
    expect(keyEnd('"a\\"b" = 1', 0)).toBe(6);
    expect(keyEnd("'a' = 1", 0)).toBe(3);
    expect(keyEnd("  a-b_1\t= 1", 2)).toBe(7);
    expect(keyEnd('"abc', 0)).toBe(-1);
    expect(keyEnd("'abc", 0)).toBe(-1);
    // Unclosed after other text: never the `=` before the key.
    expect(keyEnd("= 'abc", 2)).toBe(-1);
    expect(keyEnd("abc", 0)).toBe(-1);
    expect(keyEnd("= 1", 0)).toBe(-1);
    expect(keyEnd("ab c", 0)).toBe(-1);
  });

  test("valueStart: past the `=` and its spaces, or -1 on a row without a key", () => {
    expect(valueStart(' a =\t"x"')).toBe(5);
    expect(valueStart('"x" # c')).toBe(-1);
    expect(valueStart('""x" # c')).toBe(-1);
  });

  test("readHeader: a table header's names and span, or null for any other row", () => {
    expect(readHeader(" [ a . \"b\" . 'c' ] # x")).toEqual({
      names: ["a", "b", "c"],
      start: 1,
      end: 18,
    });
    for (const row of ["xa]", "[[a]]", '[a."b', "[a.'b", '[a."\\e"]', "[a", "[a.]", "[a b]", ""]) {
      expect(readHeader(row), row).toBeNull();
    }
  });

  test("a kept line that is no key line carries no comment", () => {
    const text = '[bookmarks.a]\n# c\n"m" = """\nab  "v" # d\n"""\n';
    for (const keep of [2, 4]) {
      expect(
        lines(text, [{ op: "add", table: "a", lines: [{ ...url(["n"], "https://n/"), keep }] }]),
      ).toBe(`${text}"n" = "https://n/"\n`);
    }
  });

  test("a CRLF file that starts with a bare line break and has no final one", () => {
    const text = '\n[bookmarks.a]\r\n"x" = "https://x/"';
    expect(lines(text, [{ op: "add", table: "a", lines: [url(["n"], "https://n/")] }])).toBe(
      '\n[bookmarks.a]\r\n"x" = "https://x/"\r\n"n" = "https://n/"',
    );
  });

  test("a bookmark moved up out of a subfolder goes after the folder's last line left", () => {
    const text =
      '[bookmarks.a]\n"F/a" = "https://a/"\n"F/g/y" = "https://y/"\n"F/g/x" = "https://x/"\n"z" = "https://z/"\n';
    const r = edit(text, {
      op: "move",
      table: "a",
      kind: "bookmark",
      path: ["F", "g", "x"],
      toTable: "a",
      toFolders: ["F"],
      toTitle: "x",
    });
    expect(r.text).toBe(
      '[bookmarks.a]\n"F/a" = "https://a/"\n"F/g/y" = "https://y/"\n"F/x" = "https://x/"\n"z" = "https://z/"\n',
    );
  });
});

describe("multi-line strings end where TOML ends them", () => {
  // An escaped `\"""` in a basic multi-line string is content, not its end.
  const escaped = [
    "[bookmarks.a]",
    '"m" = """',
    'https://m/?q=\\"""',
    'x"""',
    '"o" = """https://o/?q=\\"""',
    'y"""',
    '"z" = "https://z/"',
    "[bookmarks.b]",
    '"y" = "https://y/"',
    "",
  ].join("\n");

  test('an escaped \\""" inside the value: the line ends at the real closing quotes', () => {
    const s = scanBookmarkLines(escaped);
    if ("error" in s) throw new Error(s.error);
    expect(s.tables[0]?.lines.map((l) => [l.line, l.end, l.value])).toEqual([
      [2, 4, 'https://m/?q="""\nx'],
      [5, 6, 'https://o/?q="""\ny'],
      [7, 7, "https://z/"],
    ]);
  });

  test('an edit of a file with an escaped \\""" removes and moves the whole value', () => {
    const r = editBookmarks(
      escaped,
      "bookmarks.toml",
      { op: "remove", table: "a", kind: "bookmark", path: ["m"] },
      { bookmarklets: "none" },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.text).toBe(escaped.replace('"m" = """\nhttps://m/?q=\\"""\nx"""\n', ""));
    expect(lines(escaped, [{ op: "remove", line: 5 }])).toBe(
      escaped.replace('"o" = """https://o/?q=\\"""\ny"""\n', ""),
    );
    expect(lines(escaped, [{ op: "move", line: 2, table: "b" }])).toBe(
      [
        "[bookmarks.a]",
        '"o" = """https://o/?q=\\"""',
        'y"""',
        '"z" = "https://z/"',
        "[bookmarks.b]",
        '"y" = "https://y/"',
        '"m" = """',
        'https://m/?q=\\"""',
        'x"""',
        "",
      ].join("\n"),
    );
  });

  test("up to two quotes before the closing ones, escaped backslashes, and literal strings", () => {
    const text = [
      "[bookmarks.a]",
      '"q1" = """',
      'https://q1/""""',
      '"q2" = """https://q2/',
      '"""""',
      '"bs" = """',
      'https://bs/\\\\"""',
      '"nl" = """\\',
      "  https://nl/\\",
      '  """',
      "\"l1\" = '''",
      "https://l1/\\'''",
      "\"l2\" = '''https://l2/",
      "'''''",
      '"z" = "https://z/"',
      "",
    ].join("\n");
    const s = scanBookmarkLines(text);
    if ("error" in s) throw new Error(s.error);
    expect(s.tables[0]?.lines.map((l) => [l.line, l.end, l.value])).toEqual([
      [2, 3, 'https://q1/"'],
      [4, 5, 'https://q2/\n""'],
      [6, 7, "https://bs/\\"],
      [8, 10, "https://nl/"],
      [11, 12, "https://l1/\\"],
      [13, 14, "https://l2/\n''"],
      [15, 15, "https://z/"],
    ]);
    expect(lines(text, [{ op: "remove", line: 8 }])).toBe(
      text.replace('"nl" = """\\\n  https://nl/\\\n  """\n', ""),
    );
  });
});

describe("keywords and tags in the line writer: what is written as it was, and what is skipped", () => {
  const META = { bookmarklets: "none" as const, meta: true };
  const K = { keyword: "k", tags: [] };
  /** editBookmarks on bookmarks.toml with keywords and tags, expecting success. */
  const change = (text: string, c: Change) => {
    const r = editBookmarks(text, "bookmarks.toml", c, META);
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  const moveA = {
    op: "move" as const,
    table: "w",
    kind: "bookmark" as const,
    path: ["x", "a"],
    toTable: "w",
    toFolders: ["y"],
    toTitle: "a",
  };

  test("without the option, a line that is an inline table is no line the writer edits", () => {
    expect(scanBookmarkLines('[bookmarks.w]\n"a" = { url = "https://e.com/" }\n')).toEqual({
      error: 'line 2: not a "path" = "URL" line',
    });
  });

  test("a renamed table line keeps its value byte for byte, a literal URL string too", () => {
    const text = `[bookmarks.w]\n"a" = { url = 'https://e.com/', keyword = "k" }  # c\n`;
    const r = editBookmarkLines(text, [{ op: "replace", line: 2, names: ["b"] }], { meta: true });
    expect(r).toEqual({ ok: true, text: text.replace('"a"', '"b"') });
  });

  test("a moved table line keeps its comment: after a CRLF line, and after a value on rows", () => {
    const crlf = `[bookmarks.w]\r\n"x/a" = { url = "https://e.com/", keyword = "k" }  # c\r\n"y/" = ""\r\n`;
    expect(change(crlf, moveA).text).toBe(
      `[bookmarks.w]\r\n"x/" = ""\r\n"y/a" = { url = "https://e.com/", keyword = "k" }  # c\r\n`,
    );
    const rows = `[bookmarks.w]\n"x/a" = {\n  url = "https://e.com/", # u\n  keyword = "k" }  # c\n"y/" = ""\n`;
    expect(change(rows, moveA).text).toBe(
      `[bookmarks.w]\n"x/" = ""\n"y/a" = {\n  url = "https://e.com/", # u\n  keyword = "k" }  # c\n`,
    );
  });

  test("a table added to a file without a line break at its end goes after its last line", () => {
    expect(lines('[bookmarks.w]\n"a" = "https://a/"', [{ op: "addTable", name: "n" }])).toBe(
      '[bookmarks.w]\n"a" = "https://a/"\n\n[bookmarks.n]\n',
    );
  });

  test("append keeps a keyword and tags unless a table line owns that URL or that keyword", () => {
    // A URL another line has as a plain string, or tags alone beside a line with tags alone.
    expect(
      change('[bookmarks.w]\n"a" = "https://e.com/"\n', {
        op: "append",
        table: "w",
        items: [{ names: ["b"], url: "https://e.com/", meta: K }],
      }).text,
    ).toBe(
      '[bookmarks.w]\n"a" = "https://e.com/"\n"b" = { url = "https://e.com/", keyword = "k" }\n',
    );
    const tagsOnly = '[bookmarks.w]\n"t" = { url = "https://t/", tags = ["x"] }\n';
    expect(
      change(tagsOnly, {
        op: "append",
        table: "w",
        items: [{ names: ["b"], url: "https://b/", meta: { keyword: null, tags: ["y"] } }],
      }).text,
    ).toBe(`${tagsOnly}"b" = { url = "https://b/", tags = ["y"] }\n`);
    // A folder is written as one, whatever keyword came with it.
    expect(
      change("[bookmarks.w]\n", {
        op: "append",
        table: "w",
        items: [{ names: ["f"], url: null, meta: K }],
      }).text,
    ).toBe('[bookmarks.w]\n"f/" = ""\n');
  });

  test("setMeta: a missing table, and a path told apart from a folder and from its joined names", () => {
    expect(
      editBookmarks(
        "[bookmarks.w]\n",
        "bookmarks.toml",
        { op: "setMeta", table: "x", items: [] },
        META,
      ),
    ).toEqual({ ok: false, error: "bookmarks.toml has no [bookmarks.x]" });
    const folder = '[bookmarks.w]\n"a" = "https://a/"\n"a/" = ""\n';
    expect(
      change(folder, {
        op: "setMeta",
        table: "w",
        items: [{ path: ["a"], url: "https://a/", meta: K }],
      }).text,
    ).toBe(folder.replace('"https://a/"', '{ url = "https://a/", keyword = "k" }'));
    const joined = '[bookmarks.w]\n"a/b" = "https://ab1/"\n"ab" = "https://ab2/"\n';
    expect(
      change(joined, {
        op: "setMeta",
        table: "w",
        items: [{ path: ["a", "b"], url: "https://ab1/", meta: K }],
      }).text,
    ).toBe(joined.replace('"https://ab1/"', '{ url = "https://ab1/", keyword = "k" }'));
  });
});
