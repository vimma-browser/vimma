// `:bookmarks export` at its edges (docs/specs/bookmarks-file.md Behaviour 17): the counts of what
// is left out, the names an item left out keeps from the written ones, the depth, line and size
// limits at their edges, and how describeBookmarksFile names a file's tables.
import { describe, expect, test } from "vitest";
import { describeBookmarksFile, exportBookmarks } from "../src/config/bookmarks-export.ts";
import {
  MAX_BOOKMARK_DEPTH,
  MAX_BOOKMARK_LINES,
  MAX_BOOKMARK_TITLE,
  parseBookmarksFile,
} from "../src/config/bookmarks-file.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";

type Node = { guid?: string; typeCode?: number; title?: string; uri?: string; children?: Node[] };

let next = 0;
const guid = () => `e${String(next++).padStart(10, "0")}`;
const bm = (title: string | undefined, uri: string | undefined): Node => ({
  guid: guid(),
  typeCode: 1,
  ...(title === undefined ? {} : { title }),
  ...(uri === undefined ? {} : { uri }),
});
const folder = (title: string, children: Node[]): Node => ({
  guid: guid(),
  typeCode: 2,
  title,
  children,
});

const places = (toolbar: Node[]) => ({
  guid: "root________",
  typeCode: 2,
  children: [
    { guid: PLACES_ROOTS.menu, typeCode: 2, children: [] },
    { guid: PLACES_ROOTS.toolbar, typeCode: 2, children: toolbar },
    { guid: PLACES_ROOTS.unfiled, typeCode: 2, children: [] },
  ],
});

/** Exports the one folder `work` as the workspace "work". */
function exportWork(children: Node[]) {
  const work = folder("work", children);
  return exportBookmarks({
    places: places([work]),
    workspaces: [{ name: "work", folder: work.guid as string }],
  });
}

function ok(r: ReturnType<typeof exportBookmarks>) {
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** The lines of the exported table, the header and the table line left out. */
const lines = (text: string) =>
  text.split("\n").filter((l) => l && !l.startsWith("#") && !l.startsWith("["));

describe("what an export leaves out", () => {
  test("data: and the other refused URLs are counted apart", () => {
    const r = ok(
      exportWork([
        bm("d", "data:,x"),
        bm("p", "place:parent=toolbar_____"),
        bm("c", "chrome://browser/content/browser.xhtml"),
        bm("keep", "https://k.example/"),
      ]),
    );
    expect(r.leftOut).toEqual({ outside: 0, data: 1, unholdable: 2, deep: 0 });
  });

  test("a bookmark without a URL is one the file cannot hold", () => {
    const r = ok(exportWork([bm("none", undefined), bm("keep", "https://k.example/")]));
    expect(r.leftOut).toEqual({ outside: 0, data: 0, unholdable: 1, deep: 0 });
    expect(lines(r.text)).toEqual(['"keep" = "https://k.example/"']);
  });

  test("a folder too deep counts its bookmarks, not its folders", () => {
    let inner: Node = folder("too deep", [
      bm("a", "https://a.example/"),
      folder("sub", [bm("b", "https://b.example/")]),
    ]);
    for (let i = 0; i < MAX_BOOKMARK_DEPTH; i++) inner = folder(`f${i}`, [inner]);
    expect(ok(exportWork([inner])).leftOut.deep).toBe(2);
  });

  test("a bookmark at the deepest level the file holds is written", () => {
    let inner: Node = bm("last", "https://last.example/");
    for (let i = 0; i < MAX_BOOKMARK_DEPTH - 1; i++) inner = folder(`f${i}`, [inner]);
    const r = ok(exportWork([inner]));
    expect(r.leftOut.deep).toBe(0);
    expect(r.bookmarks).toBe(1);
  });

  test("an item left out keeps its name: a written item of that name comes after it", () => {
    const r = ok(exportWork([bm("x", "data:,x"), bm("x", "https://x.example/")]));
    expect(lines(r.text)).toEqual(['"x (2)" = "https://x.example/"']);
  });
});

describe("names", () => {
  test("a bookmark without a title is named by its URL", () => {
    const b = bm(undefined, "https://n.example/");
    const r = ok(exportWork([b]));
    const [item] = parseBookmarksFile(r.text).tables[0]?.children ?? [];
    expect(item).toMatchObject({ kind: "bookmark", title: "https://n.example/" });
    expect(r.renames).toEqual([{ guid: b.guid, title: "https://n.example/" }]);
  });

  test("a title past Places' limit is cut as the mirror cuts it, which is no rename", () => {
    const r = ok(exportWork([bm("t".repeat(MAX_BOOKMARK_TITLE + 100), "https://t.example/")]));
    expect(r.renames).toEqual([]);
    expect(r.bookmarks).toBe(1);
  });

  test("a second item of a title at Places' limit gets a name past it: nothing is written", () => {
    // `name (2)` is four characters past the limit the reader holds names to, so the text would
    // not read; the read-back refuses it rather than write a file the mirror cannot load.
    const long = "t".repeat(MAX_BOOKMARK_TITLE);
    expect(exportWork([bm(long, "https://t.example/"), bm(long, "https://u.example/")])).toEqual({
      ok: false,
      error: "bookmarks.toml export did not read back; nothing written",
    });
    expect(exportWork([folder(long, [bm("a", "https://a.example/")]), folder(long, [])])).toEqual({
      ok: false,
      error: "bookmarks.toml export did not read back; nothing written",
    });
  });

  test.each([
    ["a name the file refuses", " spaced"],
    ["a name with half a UTF-16 pair", "a\ud800"],
  ])("%s is skipped with its own folder, the others written", (_, name) => {
    const work = folder("work", [bm("a", "https://a.example/")]);
    const bad = folder("bad", [bm("b", "https://b.example/")]);
    const r = ok(
      exportBookmarks({
        places: places([work, bad]),
        workspaces: [
          { name, folder: bad.guid as string },
          { name: "work", folder: work.guid as string },
        ],
      }),
    );
    expect(r.tables).toEqual([{ name: "work", bookmarks: 1 }]);
  });
});

describe("the file's limits", () => {
  test("exactly as many bookmarks and folders as the file holds are written", () => {
    const many = Array.from({ length: MAX_BOOKMARK_LINES }, (_, i) =>
      bm(`b${i}`, `https://e.example/${i}`),
    );
    expect(ok(exportWork(many)).bookmarks).toBe(MAX_BOOKMARK_LINES);
  });

  test("a file past 4 MiB is refused", () => {
    const long = (i: number) => `https://e.example/${i}/${"x".repeat(60_000)}`;
    const r = exportWork(Array.from({ length: 80 }, (_, i) => bm(`b${i}`, long(i))));
    expect(r).toEqual({
      ok: false,
      error: "larger than 4 MiB: bookmarks.toml cannot hold it; nothing written",
    });
  });
});

describe("describeBookmarksFile", () => {
  const file = (...names: string[]) =>
    names.map((n) => `[bookmarks.${n}]\n"a" = "https://a.example/"\n`).join("");

  test("three tables are all named; past three, the rest are counted", () => {
    expect(describeBookmarksFile(file("a", "b", "c"))).toBe('3 bookmarks in "a", "b", "c"');
    expect(describeBookmarksFile(file("a", "b", "c", "d", "e"))).toBe(
      '5 bookmarks in "a", "b", "c" and 2 more',
    );
  });

  test("an error without a line is said without one", () => {
    const text = `#${"x".repeat(4 * 1024 * 1024)}\n`;
    const [first] = parseBookmarksFile(text).errors;
    expect(first?.line).toBeFalsy();
    expect(describeBookmarksFile(text)).toBe(`a file that does not read (${first?.message})`);
  });
});
