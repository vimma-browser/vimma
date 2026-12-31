// bookmarks.toml's outside write-back (docs/specs/bookmarks-file.md, Delivery slice 3): the merge's
// edges, each named for what the user keeps: a table's folder found again after Sync, a table
// renamed or removed with its folder, items the file cannot hold, conflicts on folders, order, and
// the refusals that write nothing. The everyday cases are in bookmarks-merge.test.ts.
import { describe, expect, test } from "vitest";
import { forgottenLocal, mergeOutside, UNTITLED_FOLDER } from "../src/config/bookmarks-merge.ts";
import {
  type BaseEntry,
  type RunBase,
  MAX_BOOKMARK_DEPTH,
  MAX_BOOKMARK_TITLE,
  readBookmarks,
} from "../src/config/bookmarks-file.ts";
import type { PlacesMeta } from "../src/config/bookmarks-meta.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";
import {
  type Item,
  agreed,
  at,
  bm,
  contents,
  edit,
  FILE,
  folder,
  merge,
  move,
  places,
  remove,
  settle,
  tables,
  toolbarOf,
  topFolder,
} from "./bookmarks-merge-fixtures.ts";

const TWO = `${FILE}\n[bookmarks.home]\n"h" = "https://h.example/"\n`;

function ok(r: ReturnType<typeof merge>) {
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("bookmarks.toml merge: refusals write nothing", () => {
  test("a file that does not scan is refused with its source", () => {
    const { base, tree } = agreed(FILE);
    const r = merge({ text: "[bookmarks.work\n", base, places: tree });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.startsWith("bookmarks.toml: ")).toBe(true);
    const c = mergeOutside({
      text: "[bookmarks.work\n",
      source: "config.toml",
      base,
      places: tree,
      bookmarklets: "none",
    });
    expect(!c.ok && c.error.startsWith("config.toml: ")).toBe(true);
  });

  test("a name the reader refuses fails the merge at its line, also when nothing is edited", () => {
    // "a\u0000b" is no folder a/b: the merge's path keys must not fold it into one, rewrite the
    // line as a/b/x, or put an a<NUL>b folder in the next base. The file stays as the user wrote
    // it, and the error names the line as the reader does.
    const clean = '[bookmarks.work]\n"z" = "https://z.example/"\n"a/b/y" = "https://y.example/"\n';
    const file = `${clean}"a\\u0000b/x" = "https://x.example/"\n`;
    const error = "bookmarks.toml:4: a name with a control or bidirectional character";
    expect(readBookmarks({ file, config: null }).errors).toEqual([
      {
        file: "bookmarks.toml",
        line: 4,
        message: "a name with a control or bidirectional character",
      },
    ]);
    const { base, tree } = agreed(clean);
    expect(merge({ text: file, base, places: tree })).toEqual({ ok: false, error });
    const changed = edit(tree, (_t, find) => {
      find("work", "z").title = "zz";
    });
    expect(merge({ text: file, base, places: changed })).toEqual({ ok: false, error });
    // A bidirectional control and an over-long name are refused the same way.
    const bidi = `${clean}"a\\u202eb" = "https://x.example/"\n`;
    expect(merge({ text: bidi, base, places: tree })).toEqual({ ok: false, error });
    const long = `${clean}"${"n".repeat(4097)}" = "https://x.example/"\n`;
    expect(merge({ text: long, base, places: tree })).toEqual({
      ok: false,
      error: "bookmarks.toml:4: a name longer than 4096 characters",
    });
    const inConfig = mergeOutside({
      text: file,
      source: "config.toml",
      base,
      places: tree,
      bookmarklets: "none",
    });
    expect(inConfig).toEqual({
      ok: false,
      error: "config.toml:4: a name with a control or bidirectional character",
    });
  });

  test("a name of control characters is refused before the order loop runs", () => {
    // Base "b"; Places adds folder a holding an empty folder b; the file holds "a\u0000b/c" and
    // "b". Without the up-front refusal the relayout never settled ("the merged order could not
    // be written").
    const clean = '[bookmarks.work]\n"b" = "https://b.example/"\n';
    const { base, tree } = agreed(clean);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(folder("fold0000a01", "a", [folder("fold0000b01", "b", [])]));
    });
    const file =
      '[bookmarks.work]\n"a\\u0000b/c" = "https://c.example/"\n"b" = "https://b.example/"\n';
    expect(merge({ text: file, base, places: changed })).toEqual({
      ok: false,
      error: "bookmarks.toml:2: a name with a control or bidirectional character",
    });
  });
});

describe("bookmarks.toml merge: a table's folder", () => {
  test("a folder Sync gave a new guid is found only when it is the one candidate", () => {
    const { base, tree } = agreed(TWO);
    // Sync's dedupe: work's folder has a guid no base knows. A bookmark and another table's
    // folder of the same title beside it are not candidates.
    const one = edit(tree, (t, find) => {
      find("work").guid = "workNEW0001";
      toolbarOf(t).children?.push(bm("bmwork00001", "work", "https://w.example/"));
    });
    const r = ok(merge({ text: TWO, base, places: one }));
    expect(r.text).toBeNull();
    expect(r.base.tables.map((t) => [t.name, t.folder])).toEqual([
      ["work", "workNEW0001"],
      ["home", at(tree, "home").guid],
    ]);
    // Two folders of the name: neither is read as the table, which counts as gone.
    const two = edit(one, (t) => {
      toolbarOf(t).children?.push(folder("workNEW0002", "work", []));
    });
    const g = ok(merge({ text: TWO, base, places: two }));
    expect(Object.keys(tables(g.text as string))).toEqual(["home"]);
    expect(g.removing).toEqual([{ table: "work", count: 4, had: 4 }]);
    expect(g.base.tables.map((t) => t.name)).toEqual(["home"]);
  });

  test("a folder of the table's name that another table's base holds is not its folder", () => {
    const { base, tree } = agreed(TWO);
    // home's folder renamed to work while work's folder went: home is renamed back (a name the
    // file has), never read as work.
    const changed = edit(tree, (t) => {
      remove(t, topFolder(t, "work") as Item);
      (topFolder(t, "home") as Item).title = "work";
    });
    const r = ok(merge({ text: TWO, base, places: changed }));
    expect(Object.keys(tables(r.text as string))).toEqual(["home"]);
    expect(r.putBack).toEqual([{ table: "home", id: "table" }]);
  });

  test("a table held or no longer in the file keeps its base as it is", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (_t, find) => {
      find("home", "h").title = "renamed";
      find("work", "Mail").title = "Post";
    });
    const onlyWork = FILE;
    const r = ok(merge({ text: onlyWork, base, places: changed, hold: new Set(["work"]) }));
    expect(r.text).toBeNull();
    expect(r.base).toEqual(base);
    expect(r.base.tables[0]).not.toBe(base.tables[0]);
  });
});

describe("bookmarks.toml merge: a workspace folder renamed", () => {
  const cases: [string, (t: Item) => void, string][] = [
    [
      "a name too long for a table",
      (t) => ((topFolder(t, "work") as Item).title = "w".repeat(33)),
      "long",
    ],
    [
      "a name with spaces around it cleaned to an existing one",
      (t) => ((topFolder(t, "work") as Item).title = " home "),
      "home",
    ],
  ];
  test.each(cases)("%s is put back", (_name, fn) => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, fn);
    const r = ok(merge({ text: TWO, base, places: changed }));
    expect(r.text).toBeNull();
    expect(r.putBack).toEqual([{ table: "work", id: "table" }]);
    expect(r.base.tables[0]?.name).toBe("work");
  });

  test("the name of a table the file dropped, or a rename made in a private window, is put back", () => {
    const { base, tree } = agreed(TWO);
    const renamed = edit(tree, (t) => ((topFolder(t, "work") as Item).title = "home"));
    // The file dropped home, so no table of the file holds the name, but the base still does.
    const noHome = FILE;
    const r = ok(merge({ text: noHome, base, places: renamed, hold: new Set(["home"]) }));
    expect(r.putBack).toEqual([{ table: "work", id: "table" }]);
    expect(r.text).toBeNull();
    const job = edit(tree, (t) => ((topFolder(t, "work") as Item).title = "job"));
    const folderGuid = at(tree, "work").guid;
    const p = ok(merge({ text: TWO, base, places: job, putBackGuids: new Set([folderGuid]) }));
    expect(p.text).toBeNull();
    expect(p.putBack).toEqual([{ table: "work", id: "table" }]);
    // Without either, it is renamed.
    const j = ok(merge({ text: TWO, base, places: job }));
    expect(Object.keys(tables(j.text as string))).toEqual(["job", "home"]);
    expect(j.base.tables.map((t) => t.name)).toEqual(["job", "home"]);
    expect(j.putBack).toEqual([]);
  });

  test("an untitled workspace folder renames its table to the untitled name", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (t) => ((topFolder(t, "work") as Item).title = ""));
    const r = ok(merge({ text: TWO, base, places: changed }));
    expect(Object.keys(tables(r.text as string))).toEqual([UNTITLED_FOLDER, "home"]);
  });
});

/** A chain of `n` nested folders, named d1..dn, holding `leaf` at the bottom. */
function chain(prefix: string, n: number, leaf: Item): Item {
  let at = leaf;
  for (let i = n; i >= 1; i--) at = folder(`${prefix}${String(i).padStart(4, "0")}`, `d${i}`, [at]);
  return at;
}

describe("bookmarks.toml merge: what the file cannot hold stays in Places", () => {
  test("a bookmark past the depth limit is kept with its folders, which are written", () => {
    const { base, tree } = agreed(FILE);
    // The table's folder is depth 0; the deepest item the file holds is at MAX_BOOKMARK_DEPTH.
    const fits = MAX_BOOKMARK_DEPTH - 1;
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(
        chain("deep", fits, bm("deepbm00001", "x", "https://x.example/")),
      );
      find("work").children?.push(
        chain(
          "over",
          fits,
          folder("overfold001", "f", [bm("overbm00001", "y", "https://y.example/")]),
        ),
      );
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    const lines = (r.text as string).split("\n");
    const deep = Array.from({ length: fits }, (_, i) => `d${i + 1}`).join("/");
    expect(lines).toContain(`"${deep}/x" = "https://x.example/"`);
    // The folder one level too deep and its bookmark stay in Places, out of the file; the
    // folder above them is written (empty), so the run never removes it with them.
    expect(r.keep).toEqual(["overbm00001"]);
    expect(r.local).toEqual([]);
    expect(lines).toContain(`"d1 (2)/${deep.slice(3)}/f/" = ""`);
    expect(r.text).not.toContain("y.example");
  });
});

describe("bookmarks.toml merge: names at Places' limit", () => {
  test("a second Places item of a title at the limit is written with its (2) cut to fit", () => {
    const long = "n".repeat(MAX_BOOKMARK_TITLE);
    const cut = `${"n".repeat(MAX_BOOKMARK_TITLE - 4)} (2)`;
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(
        bm("long1", long, "https://l.example/a"),
        bm("long2", long, "https://l.example/b"),
      );
    });
    const { text, places: after } = settle({ text: FILE, base, places: changed });
    expect((tables(text).work ?? []).slice(-2)).toEqual([
      `${long} https://l.example/a`,
      `${cut} https://l.example/b`,
    ]);
    // Places takes the cut name, so the next run reads both sides alike.
    expect(contents(topFolder(after, "work")).slice(-2)).toEqual([
      `${long} https://l.example/a`,
      `${cut} https://l.example/b`,
    ]);
  });
});

describe("bookmarks.toml merge: URLs", () => {
  test("a line's URL as written is kept when Places changes something else", () => {
    const file = FILE.replace(
      '"Calendar" = "https://calendar.example.com/"',
      '"Calendar" = "HTTPS://Calendar.Example.com"',
    );
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work", "Calendar").title = "Agenda";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(file.replace('"Calendar"', '"Agenda"'));
    expect(r.conflicts).toEqual([]);
  });

  test("a Places URL is written as the URL parser gives it; one it cannot parse stays in Places", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("caps0000001", "Caps", "HTTPS://Lib.Example"));
      find("work").children?.push(bm("bad00000001", "", "not a url"));
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(r.text).toBe(`${FILE}"Caps" = "https://lib.example/"\n`);
    expect(r.keep).toEqual(["bad00000001"]);
  });

  test("a base bookmark whose Places URL the file cannot hold is put back", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").uri = "data:text/plain,x";
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(r.text).toBeNull();
    expect(r.putBack).toEqual([{ table: "work", id: `guid\0${mail}` }]);
  });

  test("a bookmark the file renamed is still the base's by its URL", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    // The file renamed Mail to Post (same URL) while Places changed Mail's URL: one item that
    // both sides changed, where the file wins, not a removal and an addition.
    const file = FILE.replace('"Mail"', '"Post"');
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").uri = "https://mail.example.com/new";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBeNull();
    expect(r.conflicts).toEqual([{ table: "work", path: ["Post"], what: "change" }]);
    expect(r.putBack).toEqual([{ table: "work", id: `guid\0${mail}` }]);
    expect(r.base.tables[0]?.entries.find((e) => e.guid === mail)?.path).toEqual(["Post"]);
    // Only Places renamed it: the file's rename is taken as is, without a conflict.
    const same = ok(merge({ text: file, base, places: tree }));
    expect([same.text, same.conflicts, same.putBack]).toEqual([null, [], []]);
  });

  test("two base bookmarks of one URL: a renamed line is not matched by URL", () => {
    const file = '[bookmarks.work]\n"A" = "https://same.example/"\n"B" = "https://same.example/"\n';
    const { base, tree } = agreed(file);
    const renamed = file.replace('"B"', '"C"');
    // Places renamed B too: with no match by URL, the file's C is its own line and B is the
    // file's removal; Places' rename is not written as a second line.
    const changed = edit(tree, (_t, find) => {
      find("work", "B").title = "D";
    });
    const r = ok(merge({ text: renamed, base, places: changed }));
    expect(tables(r.text ?? renamed).work).toEqual([
      "A https://same.example/",
      "C https://same.example/",
      "D https://same.example/",
    ]);
  });
});

describe("bookmarks.toml merge: both sides", () => {
  test("a line the file changed alone is no conflict, also in a folder", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace("https://vimma.dev/docs", "https://vimma.dev/guide");
    const r = ok(merge({ text: file, base, places: tree }));
    expect([r.text, r.conflicts, r.putBack]).toEqual([null, [], []]);
  });

  test("the same folder rename on both sides is one change", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replaceAll('"docs/', '"manuals/');
    const changed = edit(tree, (_t, find) => {
      find("work", "docs").title = "manuals";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect([r.text, r.conflicts, r.putBack]).toEqual([null, [], []]);
  });

  test("another URL on each side is a conflict the file wins", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace("https://mail.example.com/", "https://post.example/");
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").uri = "https://other.example/";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBeNull();
    expect(r.conflicts).toEqual([{ table: "work", path: ["Mail"], what: "change" }]);
  });

  test("the same item moved on both sides into different folders is a conflict the file wins", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    // The file moved Mail into docs; Places moved it into a new folder.
    const file = FILE.replace('"Mail" = "https://mail.example.com/"\n', "").replace(
      '"docs/Source"',
      '"docs/Mail" = "https://mail.example.com/"\n"docs/Source"',
    );
    const changed = edit(tree, (t, find) => {
      find("work").children?.push(folder("inbox000001", "inbox", []));
      move(t, find("work", "Mail"), find("work", "inbox"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.conflicts).toEqual([{ table: "work", path: ["docs", "Mail"], what: "change" }]);
    expect(r.putBack).toEqual([{ table: "work", id: `guid\0${mail}` }]);
    expect(tables(r.text as string).work).toEqual([
      {
        "docs/": [
          "Guide https://vimma.dev/docs",
          "Mail https://mail.example.com/",
          "Source https://searchfox.org/",
        ],
      },
      "Calendar https://calendar.example.com/",
      { "inbox/": [] },
    ]);
  });

  test("a Places rename onto a name the file gave first: the file's line keeps its name", () => {
    const { base, tree } = agreed(FILE);
    // The file added News at the end; Places renamed Calendar (above it) to News.
    const file = `${FILE}"News" = "https://news.example/"\n`;
    const changed = edit(tree, (_t, find) => {
      find("work", "Calendar").title = "News";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "News (2) https://calendar.example.com/",
      "Mail https://mail.example.com/",
      "News https://news.example/",
    ]);
    expect(r.renamed).toEqual([{ table: "work", from: "News", to: "News (2)" }]);
  });

  test("a folder Places removed while the file added to it stays, as a conflict", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace(
      '"docs/Source" = "https://searchfox.org/"',
      '"docs/Source" = "https://searchfox.org/"\n"docs/New" = "https://new.example/"',
    );
    const changed = edit(tree, (t, find) => remove(t, find("work", "docs")));
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "docs/": ["New https://new.example/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
    const docs = at(tree, "work", "docs").guid;
    expect(r.conflicts).toEqual([{ table: "work", path: ["docs"], what: "removal" }]);
    expect(r.putBack).toEqual([{ table: "work", id: `guid\0${docs}` }]);
    expect(r.removing).toEqual([{ table: "work", count: 2, had: 4 }]);
  });

  test("a table whose folder went while the file dropped a line is kept, as a conflict", () => {
    const { base, tree } = agreed(TWO);
    const file = TWO.replace('"Mail" = "https://mail.example.com/"\n', "");
    const deleted = edit(tree, (t) => remove(t, topFolder(t, "work") as Item));
    const r = ok(merge({ text: file, base, places: deleted }));
    expect(r.text).toBeNull();
    expect(r.conflicts).toEqual([{ table: "work", path: [], what: "removal" }]);
    expect(r.putBack).toEqual([{ table: "work", id: "table" }]);
    expect(r.removing).toEqual([]);
    expect(r.base.tables.map((t) => t.name)).toEqual(["work", "home"]);
  });

  test("a removed table the user declined stays in the base", () => {
    const { base, tree } = agreed(TWO);
    const deleted = edit(tree, (t) => remove(t, topFolder(t, "work") as Item));
    const r = ok(merge({ text: TWO, base, places: deleted, keepRemovals: true }));
    expect([r.text, r.removing, r.conflicts]).toEqual([null, [], []]);
    expect(r.base).toEqual(base);
  });

  test("two workspace folders renamed to one new name: only the first is renamed", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (t) => {
      (topFolder(t, "work") as Item).title = "same";
      (topFolder(t, "home") as Item).title = "same";
    });
    const r = ok(merge({ text: TWO, base, places: changed }));
    expect(Object.keys(tables(r.text as string))).toEqual(["same", "home"]);
    expect(r.putBack).toEqual([{ table: "home", id: "table" }]);
  });
});

describe("bookmarks.toml merge: other tables and Places' roots", () => {
  test("a table's folder is found again only by its own name, and only while its guid is gone", () => {
    const { base, tree } = agreed(TWO);
    // work's folder moved into the menu while the user made a new work folder on the toolbar:
    // the moved one still has the guid, so the table is gone, not read from the new folder.
    const moved = edit(tree, (t) => {
      const menu = t.children?.find((c) => c.guid === PLACES_ROOTS.menu) as Item;
      move(t, topFolder(t, "work") as Item, menu);
      toolbarOf(t).children?.push(folder("workNEW0001", "work", []));
    });
    const r = ok(merge({ text: TWO, base, places: moved }));
    expect(Object.keys(tables(r.text as string))).toEqual(["home"]);
    // A gone folder with one other folder on the toolbar, of another name: gone too.
    const other = edit(tree, (t) => {
      remove(t, topFolder(t, "work") as Item);
      toolbarOf(t).children?.push(folder("otherNEW001", "other", []));
    });
    const o = ok(merge({ text: TWO, base, places: other }));
    expect(Object.keys(tables(o.text as string))).toEqual(["home"]);
  });

  test("Places without a toolbar, or a toolbar without children, reads every table as gone", () => {
    const { base } = agreed(FILE);
    const bare = { guid: "root________", typeCode: 2, title: "", children: [] };
    const r = ok(merge({ text: FILE, base, places: bare }));
    expect(r.removing).toEqual([{ table: "work", count: 4, had: 4 }]);
    const empty = {
      guid: "root________",
      typeCode: 2,
      title: "",
      children: [{ guid: PLACES_ROOTS.toolbar, typeCode: 2, title: "toolbar" }],
    };
    const e = ok(merge({ text: FILE, base, places: empty }));
    expect(e.removing).toEqual([{ table: "work", count: 4, had: 4 }]);
  });

  test("a held table's folder moved into another table's folder is left to it", () => {
    const { base, tree } = agreed(TWO);
    const moved = edit(tree, (t) => {
      move(t, topFolder(t, "home") as Item, topFolder(t, "work") as Item);
    });
    const r = ok(merge({ text: TWO, base, places: moved, hold: new Set(["home"]) }));
    expect(r.text).toBeNull();
    expect(r.base).toEqual(base);
  });

  test("a folder the file removed is kept while it holds an item the file cannot hold", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace(/"docs\/[^\n]*\n/g, "");
    const changed = edit(tree, (_t, find) => {
      find("work", "docs").children?.push(bm("data0000001", "d", "data:,x"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.keep).toEqual(["data0000001"]);
    expect(tables(r.text as string).work).toEqual([
      { "docs/": [] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("a base item moved deeper than the file allows is put back", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    const changed = edit(tree, (t, find) => {
      const deep = chain("mv", MAX_BOOKMARK_DEPTH, folder("mvleaf00001", "leaf", []));
      find("work").children?.push(deep);
      let bottom = deep;
      // The deepest folder the file holds (depth MAX_BOOKMARK_DEPTH): Mail in it is one too deep.
      while (bottom.children?.[0]?.children?.length) bottom = bottom.children[0] as Item;
      move(t, find("work", "Mail"), bottom);
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(r.putBack).toEqual([{ table: "work", id: `guid\0${mail}` }]);
    expect(r.keep).toEqual(["mvleaf00001"]);
    expect(tables(r.text as string).work?.slice(0, 3)).toEqual([
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("items Sync gave new guids deep in a folder are the same items", () => {
    const file = '[bookmarks.work]\n"a/b/x" = "https://x.example/"\n"a/b/" = ""\n';
    const nested = '[bookmarks.work]\n"a/b/x" = "https://x.example/"\n"a/c/" = ""\n';
    const { base, tree } = agreed(nested);
    const deduped = edit(tree, (_t, find) => {
      find("work", "a", "b", "x").guid = "xNEW0000001";
      find("work", "a", "b").guid = "bNEW0000001";
      find("work", "a", "c").guid = "cNEW0000001";
    });
    const r = ok(merge({ text: nested, base, places: deduped }));
    expect([r.text, r.removing]).toEqual([null, []]);
    expect(r.base.tables[0]?.entries.map((e) => [e.path.join("/"), e.guid]).sort()).toEqual(
      [
        ["a", at(tree, "work", "a").guid],
        ["a/b", "bNEW0000001"],
        ["a/b/x", "xNEW0000001"],
        ["a/c", "cNEW0000001"],
      ].sort(),
    );
    void file;
  });
});

const NESTED = [
  "[bookmarks.work]",
  "# top",
  '"a/b/x" = "https://x.example/"',
  '"a/b/y" = "https://y.example/"',
  "# z",
  '"a/z" = "https://z.example/"',
  '"ab/q" = "https://q.example/"',
  '"top" = "https://top.example/"',
  "",
].join("\n");

describe("bookmarks.toml merge: order", () => {
  test("nested folders are read as folders, and a folder named as two joined is its own", () => {
    const { base, tree } = agreed(NESTED);
    const changed = edit(tree, (_t, find) => {
      find("work", "a", "b", "y").title = "why";
    });
    const r = ok(merge({ text: NESTED, base, places: changed }));
    expect(r.text).toBe(NESTED.replace('"a/b/y"', '"a/b/why"'));
  });

  test("a reorder in a nested folder moves one line; the comments stay where they are", () => {
    const { base, tree } = agreed(NESTED);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "a", "b", "y"), find("work", "a", "b"), 0);
    });
    const r = ok(merge({ text: NESTED, base, places: changed }));
    expect(r.text).toBe(
      NESTED.replace(
        '# top\n"a/b/x" = "https://x.example/"\n"a/b/y" = "https://y.example/"',
        '"a/b/y" = "https://y.example/"\n# top\n"a/b/x" = "https://x.example/"',
      ),
    );
  });

  test("a folder moved before another in Places is laid out again, its lines together", () => {
    const { base, tree } = agreed(NESTED);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "a", "z"), find("work", "a"), 0);
      move(t, find("work", "top"), find("work"), 0);
    });
    const r = ok(merge({ text: NESTED, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      "top https://top.example/",
      {
        "a/": ["z https://z.example/", { "b/": ["x https://x.example/", "y https://y.example/"] }],
      },
      { "ab/": ["q https://q.example/"] },
    ]);
    expect(r.text).toBe(
      [
        "[bookmarks.work]",
        '"top" = "https://top.example/"',
        '"a/z" = "https://z.example/"',
        "# top",
        '"a/b/x" = "https://x.example/"',
        '"a/b/y" = "https://y.example/"',
        "# z",
        '"ab/q" = "https://q.example/"',
        "",
      ].join("\n"),
    );
  });

  test("when the file reordered a folder too, the file's order wins", () => {
    const { base, tree } = agreed(NESTED);
    const file = NESTED.replace(
      '"a/b/x" = "https://x.example/"\n"a/b/y" = "https://y.example/"',
      '"a/b/y" = "https://y.example/"\n"a/b/x" = "https://x.example/"',
    );
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "a", "z"), find("work", "a"), 0);
      find("work", "a", "b", "x").title = "ex";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    // a's order is Places' (the file did not change it), b's is the file's.
    expect(tables(r.text as string).work).toEqual([
      {
        "a/": ["z https://z.example/", { "b/": ["y https://y.example/", "ex https://x.example/"] }],
      },
      { "ab/": ["q https://q.example/"] },
      "top https://top.example/",
    ]);
  });

  test("when the file's order wins, a Places addition still goes where Places has it", () => {
    // #2476: the file reorders the folder and Places adds a bookmark in the same merge. The
    // addition follows the item before it in Places, as it does when the two land in separate
    // merges, rather than going to the end of the folder.
    const flat = [
      "[bookmarks.work]",
      '"Calendar" = "https://calendar.example.com/"',
      '"Mail" = "https://mail.example.com/"',
      '"News" = "https://news.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(flat);
    const file = [
      "[bookmarks.work]",
      '"News" = "https://news.example/"',
      '"Mail" = "https://mail.example.com/"',
      '"Calendar" = "https://calendar.example.com/"',
      "",
    ].join("\n");
    const changed = edit(tree, (_t, find) => {
      find("work").children?.splice(2, 0, bm("pub00000001", "public", "https://public.example/"));
      find("work").children?.unshift(bm("fst00000001", "first", "https://first.example/"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      "first https://first.example/",
      "News https://news.example/",
      "Mail https://mail.example.com/",
      "public https://public.example/",
      "Calendar https://calendar.example.com/",
    ]);
  });

  test("the file's own new lines stay after the line they followed when Places reorders", () => {
    const { base, tree } = agreed(NESTED);
    const file = NESTED.replace(
      '"a/b/x" = "https://x.example/"',
      '"a/b/x" = "https://x.example/"\n"a/b/new" = "https://new.example/"',
    ).replace("# top\n", '# top\n"a/b/first" = "https://first.example/"\n');
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "a", "b", "y"), find("work", "a", "b"), 0);
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work?.[0]).toEqual({
      "a/": [
        {
          "b/": [
            "first https://first.example/",
            "y https://y.example/",
            "x https://x.example/",
            "new https://new.example/",
          ],
        },
        "z https://z.example/",
      ],
    });
  });

  test("Places additions in a new folder and between lines go where Places has them", () => {
    const { base, tree } = agreed(NESTED);
    const changed = edit(tree, (_t, find) => {
      find("work", "a", "b").children?.splice(
        1,
        0,
        bm("mid00000001", "mid", "https://mid.example/"),
      );
      find("work").children?.unshift(
        folder("newf0000001", "new", [
          bm("n1000000001", "n1", "https://n1.example/"),
          bm("n2000000001", "n2", "https://n2.example/"),
        ]),
      );
    });
    const r = ok(merge({ text: NESTED, base, places: changed }));
    expect(r.text).toBe(
      [
        "[bookmarks.work]",
        '"new/n1" = "https://n1.example/"',
        '"new/n2" = "https://n2.example/"',
        "# top",
        '"a/b/x" = "https://x.example/"',
        '"a/b/mid" = "https://mid.example/"',
        '"a/b/y" = "https://y.example/"',
        "# z",
        '"a/z" = "https://z.example/"',
        '"ab/q" = "https://q.example/"',
        '"top" = "https://top.example/"',
        "",
      ].join("\n"),
    );
    const entries = r.base.tables[0]?.entries ?? [];
    expect(entries.find((e) => e.path.join("/") === "new/n2")?.guid).toBe("n2000000001");
    expect(entries.find((e) => e.path.join("/") === "new")?.guid).toBe("newf0000001");
  });

  test("an empty folder's own line stays above a folder in it", () => {
    const file = '[bookmarks.work]\n"a/" = ""\n"a/b/" = ""\n"m" = "https://m.example/"\n';
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work", "m").title = "n";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(file.replace('"m"', '"n"'));
  });

  test("a Places addition to an empty folder takes the place of its empty line", () => {
    const file = '[bookmarks.work]\n"e/" = ""  # empty\n"m" = "https://m.example/"\n';
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work", "e").children?.push(bm("in000000001", "in", "https://in.example/"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "e/": ["in https://in.example/"] },
      "m https://m.example/",
    ]);
    expect(r.text).not.toContain('"e/" = ""');
  });
});

describe("bookmarks.toml merge: lines kept as written", () => {
  test("a bare key and a literal string are not rewritten when another line changes", () => {
    const file = [
      "[bookmarks.work]",
      "Calendar = 'https://calendar.example.com/'",
      '"Mail" = "https://mail.example.com/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Post";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(file.replace('"Mail"', '"Post"'));
  });

  test("a line the file removed stays in the base at its old path, so the run removes it", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    const file = FILE.replace('"Mail" = "https://mail.example.com/"\n', "");
    const s = settle({ text: file, base, places: tree });
    expect(JSON.stringify(contents(topFolder(s.places, "work")))).not.toContain("mail.example");
    const m = ok(merge({ text: file, base, places: tree }));
    expect(m.base.tables[0]?.entries.filter((e) => e.guid === mail)).toEqual([
      { path: ["Mail"], kind: "bookmark", url: "https://mail.example.com/", guid: mail },
    ]);
    // Mail renamed in a private window (put back, not written) while Calendar was renamed to
    // Mail: the merged Mail is Calendar, and the old Mail is not kept at the same path too.
    const renamed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "private";
      find("work", "Calendar").title = "Mail";
    });
    const cal = at(tree, "work", "Calendar").guid;
    const r = ok(merge({ text: file, base, places: renamed, putBackGuids: new Set([mail]) }));
    expect(r.putBack).toEqual([{ table: "work", id: `guid\0${mail}` }]);
    const entries = r.base.tables[0]?.entries ?? [];
    expect(entries.filter((e) => e.path.join("/") === "Mail")).toEqual([
      { path: ["Mail"], kind: "bookmark", url: "https://calendar.example.com/", guid: cal },
    ]);
  });

  test("a folder and a bookmark of one name side by side keep their orders apart", () => {
    const file = [
      "[bookmarks.work]",
      '"s/k1" = "https://k1.example/"',
      '"s/k2" = "https://k2.example/"',
      '"s" = "https://s.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      const s = (find("work").children ?? []).find((c) => c.typeCode === 2) as Item;
      move(t, s.children?.[1] as Item, s, 0);
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "s/": ["k2 https://k2.example/", "k1 https://k1.example/"] },
      "s https://s.example/",
    ]);
  });

  test("three Places additions and a line moved after them keep Places' order", () => {
    const { base, tree } = agreed(NESTED);
    const changed = edit(tree, (t, find) => {
      const w = find("work");
      w.children?.unshift(
        bm("n1000000001", "n1", "https://n1.example/"),
        bm("n2000000001", "n2", "https://n2.example/"),
        bm("n3000000001", "n3", "https://n3.example/"),
      );
      move(t, find("work", "top"), w, 3);
    });
    const r = ok(merge({ text: NESTED, base, places: changed }));
    expect(tables(r.text as string).work?.slice(0, 4)).toEqual([
      "n1 https://n1.example/",
      "n2 https://n2.example/",
      "n3 https://n3.example/",
      "top https://top.example/",
    ]);
  });
});

describe("bookmarks.toml merge: names Places shares with a bookmark the file has", () => {
  test("a Places addition named as an existing bookmark above it is the one renamed", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    const changed = edit(tree, (_t, find) => {
      find("work").children?.unshift(bm("newmail0001", "Mail", "https://new.example/"));
    });
    const { m, text, places: after } = settle({ text: FILE, base, places: changed });
    expect(text).toBe(
      FILE.replace("[bookmarks.work]\n", '[bookmarks.work]\n"Mail (2)" = "https://new.example/"\n'),
    );
    expect(m.ok && m.base.tables[0]?.entries.find((e) => e.guid === mail)?.path).toEqual(["Mail"]);
    // The existing bookmark keeps its title in Places; the new one takes the file's name.
    expect(contents(topFolder(after, "work"))).toEqual([
      "Mail (2) https://new.example/",
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("a bookmark the file removed is not brought back by a Places rename onto its name", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace('"Mail" = "https://mail.example.com/"\n', "");
    const changed = edit(tree, (_t, find) => {
      find("work", "Calendar").title = "Mail";
    });
    const { text, places: after } = settle({ text: file, base, places: changed });
    expect(text).not.toContain("https://mail.example.com/");
    expect(JSON.stringify(contents(topFolder(after, "work")))).not.toContain("mail.example.com");
  });
});

describe("bookmarks.toml merge: Places as promiseBookmarksTree gives it", () => {
  test("an item without a title or a folder without children (as Places leaves them out)", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push({ guid: "notitle0001", typeCode: 1, uri: "https://nt.example/" });
      find("work").children?.push({ guid: "nokids00001", typeCode: 2, title: "empty" });
      find("work").children?.push({ guid: "nameless001", typeCode: 2 });
      find("work").children?.push({ guid: "separator01", typeCode: 3 });
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(r.text).toBe(
      // The name is the URL, its slashes escaped as a path's are, in a TOML string.
      `${FILE}${String.raw`"https:\\/\\/nt.example\\/"`} = "https://nt.example/"\n"empty/" = ""\n"${UNTITLED_FOLDER}/" = ""\n`,
    );
  });

  test("keep lists the bookmarks and folders under an item that stays, not separators", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(
        chain(
          "sep",
          MAX_BOOKMARK_DEPTH,
          folder("sepdeep0001", "deep", [
            { guid: "sepsep00001", typeCode: 3 },
            bm("sepbm000001", "b", "https://b.example/"),
          ]),
        ),
      );
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(r.keep).toEqual(["sepdeep0001", "sepbm000001"]);
  });

  test("a base item at the deepest level the file holds is still written when renamed", () => {
    const names = Array.from({ length: MAX_BOOKMARK_DEPTH - 1 }, (_, i) => `d${i + 1}`).join("/");
    const file = `[bookmarks.work]\n"${names}/x" = "https://x.example/"\n`;
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work", ...names.split("/"), "x").title = "y";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(file.replace('/x"', '/y"'));
    expect(r.putBack).toEqual([]);
  });

  test("a base without an entry for a folder still merges, the folder found again by name", () => {
    const { base, tree } = agreed(FILE);
    const partial = {
      tables: base.tables.map((t) => ({
        ...t,
        entries: t.entries.filter((e) => !(e.kind === "folder" && e.path.join("/") === "docs")),
      })),
    };
    const r = ok(merge({ text: FILE, base: partial, places: tree }));
    expect([r.text, r.conflicts, r.removing]).toEqual([null, [], []]);
    expect(r.base.tables[0]?.entries.find((e) => e.path.join("/") === "docs")?.guid).toBe(
      at(tree, "work", "docs").guid,
    );
  });
});

describe("bookmarks.toml merge: folders on both sides", () => {
  test("a folder both sides added under one name is one folder", () => {
    const { base, tree } = agreed(FILE);
    const file = `${FILE}"inbox/x" = "https://x.example/"\n`;
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(
        folder("inbox000001", "inbox", [bm("inboxx00001", "x", "https://x.example/")]),
      );
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBeNull();
    expect(r.renamed).toEqual([]);
    const entries = r.base.tables[0]?.entries ?? [];
    expect(entries.find((e) => e.path.join("/") === "inbox")?.guid).toBe("inbox000001");
    expect(entries.find((e) => e.path.join("/") === "inbox/x")?.guid).toBe("inboxx00001");
  });

  test("a new Places folder named as one the file has is written as name (2)", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(
        folder("docs2000001", "docs", [bm("d2x00000001", "x", "https://x.example/")]),
      );
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
      { "docs (2)/": ["x https://x.example/"] },
    ]);
  });

  test("new folders nested in Places are written nested, in order", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (t, find) => {
      find("work").children?.push(
        folder("p0000000001", "p", [folder("q0000000001", "q", [folder("r0000000001", "r", [])])]),
      );
      // An existing bookmark moved into the deepest new folder.
      move(t, find("work", "Mail"), find("work", "p", "q", "r"));
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      { "p/": [{ "q/": [{ "r/": ["Mail https://mail.example.com/"] }] }] },
    ]);
  });

  test("a folder's own empty line stays beside its bookmarks when the file has both", () => {
    const file =
      '[bookmarks.work]\n"e/" = ""\n"e/x" = "https://x.example/"\n"m" = "https://m.example/"\n';
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work", "m").title = "n";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(file.replace('"m"', '"n"'));
  });

  test("the file's own new folder is in no base entry until Places has it", () => {
    const { base, tree } = agreed(FILE);
    const file = `${FILE}"mine/" = ""\n"other/y" = "https://y.example/"\n`;
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Post";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    const entries = r.base.tables[0]?.entries ?? [];
    expect(entries.map((e) => e.path.join("/")).sort()).toEqual(
      ["docs", "docs/Guide", "docs/Source", "Calendar", "Post"].sort(),
    );
  });
});

describe("bookmarks.toml merge: a gone folder found inside another table's", () => {
  for (const [name, keepRemovals, edited] of [
    ["declined", true, false],
    ["changed in the file", false, true],
  ] as const) {
    test(`a table kept after its folder went (${name}) is not written into the other table`, () => {
      const { base, tree } = agreed(TWO);
      const moved = edit(tree, (t) => {
        move(t, topFolder(t, "work") as Item, topFolder(t, "home") as Item);
      });
      const text = edited ? TWO.replace("https://mail.example.com/", "https://m2.example/") : TWO;
      const r = ok(merge({ text, base, places: moved, keepRemovals }));
      expect(r.text).toBeNull();
      expect(r.removing).toEqual([]);
    });
  }
});

describe("bookmarks.toml merge: names Places shares with an item moved in", () => {
  const DOCMAIL = [
    "[bookmarks.work]",
    '"docs/Mail" = "https://docmail.example/"',
    '"Calendar" = "https://calendar.example.com/"',
    '"Mail" = "https://mail.example.com/"',
    "",
  ].join("\n");

  test("a bookmark moved in above one of its name is the one renamed", () => {
    const { base, tree } = agreed(DOCMAIL);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "docs", "Mail"), find("work"), 0);
    });
    const { m, text } = settle({ text: DOCMAIL, base, places: changed });
    expect(tables(text).work).toEqual([
      "Mail (2) https://docmail.example/",
      { "docs/": [] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
    expect(m.ok && m.removing).toEqual([]);
  });

  test("a bookmark the file removed is not brought back by a move onto its name", () => {
    const { base, tree } = agreed(DOCMAIL);
    const file = DOCMAIL.replace('"Mail" = "https://mail.example.com/"\n', "");
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "docs", "Mail"), find("work"), 0);
    });
    const { text, places: after } = settle({ text: file, base, places: changed });
    expect(text).not.toContain("https://mail.example.com/");
    expect(JSON.stringify(contents(topFolder(after, "work")))).not.toContain("mail.example.com");
  });

  test("a bookmark moved in from another table above one of its name is the one renamed", () => {
    const two = `${DOCMAIL}\n[bookmarks.home]\n"Mail" = "https://homemail.example/"\n`;
    const { base, tree } = agreed(two);
    const changed = edit(tree, (t, find) => {
      move(t, find("home", "Mail"), find("work"), 0);
    });
    const { text } = settle({ text: two, base, places: changed });
    expect(tables(text).work).toEqual([
      "Mail (2) https://homemail.example/",
      { "docs/": ["Mail https://docmail.example/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("in a nested folder too, the item moved in above one of its name is renamed", () => {
    const file = [
      "[bookmarks.work]",
      '"f/Mail" = "https://fmail.example/"',
      '"f/g/Mail" = "https://gmail.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "f", "g", "Mail"), find("work", "f"), 0);
    });
    const { text } = settle({ text: file, base, places: changed });
    expect(tables(text).work).toEqual([
      { "f/": ["Mail (2) https://gmail.example/", "Mail https://fmail.example/", { "g/": [] }] },
    ]);
  });

  test("a line named as a second item keeps its name when an item of the first name moves in", () => {
    const file = [
      "[bookmarks.work]",
      '"x" = "https://a.example/"',
      '"x (2)" = "https://b.example/"',
      '"d/x" = "https://d.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "d", "x"), find("work"), 1);
    });
    const { text } = settle({ text: file, base, places: changed });
    expect(tables(text).work).toEqual([
      "x https://a.example/",
      "x (3) https://d.example/",
      "x (2) https://b.example/",
      { "d/": [] },
    ]);
  });
});

describe("bookmarks.toml merge: names Places shares with a bookmark Sync's dedupe changed", () => {
  // Sync's dedupe gives a mirrored bookmark a guid no base knows, and the same batch adds a
  // bookmark of its title above it (#1925). The deduped one is the base's item and keeps its name.
  test("a deduped bookmark keeps its name; a same-titled addition above it is renamed", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").guid = "dedupe00001";
      find("work").children?.unshift(bm("new0000001", "Mail", "https://new.example/"));
    });
    const { m, text, places: after } = settle({ text: FILE, base, places: changed });
    expect(m.removing).toEqual([]);
    expect(text).toBe(
      FILE.replace("[bookmarks.work]\n", '[bookmarks.work]\n"Mail (2)" = "https://new.example/"\n'),
    );
    expect(m.base.tables[0]?.entries.find((e) => e.path.join("/") === "Mail")?.guid).toBe(
      "dedupe00001",
    );
    expect(contents(topFolder(after, "work"))).toEqual([
      "Mail (2) https://new.example/",
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("in a folder Sync's dedupe changed too, the deduped bookmark keeps its name", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").guid = "folderNEW01";
      find("work", "docs").guid = "docsNEW0001";
      find("work", "docs", "Source").guid = "srcNEW00001";
      find("work", "docs").children?.unshift(bm("new0000002", "Source", "https://src.example/"));
    });
    const { m, text } = settle({ text: FILE, base, places: changed });
    expect(m.removing).toEqual([]);
    expect(text).toBe(
      FILE.replace('"docs/Guide"', '"docs/Source (2)" = "https://src.example/"\n"docs/Guide"'),
    );
  });

  test("of two items identical to a deduped bookmark, the first is it; none is removed", () => {
    // Nothing tells them apart (kind, title, URL and folder are the same), so Places' order does:
    // the first keeps the line and its name, the other is the addition, and no question is asked.
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").guid = "dedupe00001";
      find("work").children?.unshift(bm("new0000003", "Mail", "https://mail.example.com/"));
    });
    const { m, text } = settle({ text: FILE, base, places: changed });
    expect(m.removing).toEqual([]);
    expect(tables(text).work).toEqual([
      "Mail https://mail.example.com/",
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      "Mail (2) https://mail.example.com/",
    ]);
    expect(m.base.tables[0]?.entries.find((e) => e.path.join("/") === "Mail")?.guid).toBe(
      "new0000003",
    );
  });

  test("a deduped bookmark in a folder Places renamed keeps its name there", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work", "docs", "Source").guid = "srcNEW00002";
      find("work", "docs").children?.unshift(bm("new0000005", "Source", "https://src.example/"));
      find("work", "docs").title = "docs2";
    });
    const { m, text } = settle({ text: FILE, base, places: changed });
    expect(m.removing).toEqual([]);
    expect(tables(text).work).toEqual([
      {
        "docs2/": [
          "Source (2) https://src.example/",
          "Guide https://vimma.dev/docs",
          "Source https://searchfox.org/",
        ],
      },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("with removals declined, a deduped bookmark keeps its one line and its name", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").guid = "dedupe00002";
      find("work").children?.unshift(bm("new0000006", "Mail", "https://new.example/"));
    });
    const { m, text } = settle({ text: FILE, base, places: changed, keepRemovals: true });
    expect(m.removing).toEqual([]);
    expect(text).toBe(
      FILE.replace("[bookmarks.work]\n", '[bookmarks.work]\n"Mail (2)" = "https://new.example/"\n'),
    );
  });

  test("a deduped bookmark retitled to the title it shares keeps its line; none is removed", () => {
    // The file's "Mail (2)" is Places' second Mail. Sync's dedupe changes its guid while it is
    // titled "Mail" again in the same batch: by title it is no gone item's, but Places names it
    // "Mail (2)" beside the first Mail, the path and URL the base has for it.
    const { base, tree } = agreed(FILE);
    const added = edit(tree, (_t, find) => {
      find("work").children?.push(bm("new0000007", "Mail", "https://new.example/"));
    });
    const two = settle({ text: FILE, base, places: added });
    const changed = edit(two.places, (_t, find) => {
      const second = find("work", "Mail (2)");
      second.guid = "dedupe00003";
      second.title = "Mail";
    });
    const { m, text, places: after } = settle({ text: two.text, base: two.base, places: changed });
    expect(m.removing).toEqual([]);
    expect(text).toBe(two.text);
    expect(m.base.tables[0]?.entries.find((e) => e.path.join("/") === "Mail (2)")?.guid).toBe(
      "dedupe00003",
    );
    expect(contents(topFolder(after, "work"))).toEqual([
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
      "Mail (2) https://new.example/",
    ]);
  });

  test("a new bookmark of the title but another URL is not the removed one", () => {
    // Never two different bookmarks merged: the URL differs, so the base's Mail was removed.
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (t, find) => {
      remove(t, find("work", "Mail"));
      find("work").children?.unshift(bm("new0000004", "Mail", "https://new.example/"));
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(r.removing).toEqual([{ table: "work", count: 1, had: 4 }]);
    expect(tables(r.text as string).work).toEqual([
      "Mail https://new.example/",
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
    ]);
  });
});

describe("bookmarks.toml merge: only what changed is laid out again", () => {
  test("a folder whose lines the file splits stays split when another folder is reordered", () => {
    const file = [
      "[bookmarks.work]",
      '"a/x" = "https://x.example/"',
      '"top" = "https://top.example/"',
      '"a/y" = "https://y.example/"',
      '"b/p" = "https://p.example/"',
      '"b/q" = "https://q.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "b", "q"), find("work", "b"), 0);
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(
      file.replace(
        '"b/p" = "https://p.example/"\n"b/q" = "https://q.example/"',
        '"b/q" = "https://q.example/"\n"b/p" = "https://p.example/"',
      ),
    );
  });

  test("a bookmark moved into a new folder of its own name is rewritten into it", () => {
    const file = '[bookmarks.work]\n"a/b" = "https://b.example/"\n"c" = "https://c.example/"\n';
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      find("work", "a").children?.push(folder("bfold000001", "b", []));
      const inner = (find("work", "a").children ?? []).find((c) => c.guid === "bfold000001");
      move(t, find("work", "a", "b"), inner as Item);
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "a/": [{ "b/": ["b https://b.example/"] }] },
      "c https://c.example/",
    ]);
  });

  test("a folder Places removed with a folder in it goes whole, without a conflict", () => {
    const { base, tree } = agreed(NESTED);
    const changed = edit(tree, (t, find) => remove(t, find("work", "a")));
    const r = ok(merge({ text: NESTED, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "ab/": ["q https://q.example/"] },
      "top https://top.example/",
    ]);
    expect([r.conflicts, r.putBack]).toEqual([[], []]);
    expect(r.removing).toEqual([{ table: "work", count: 3, had: 5 }]);
  });

  test("Places additions keep their names and report no rename", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("plain000001", "Plain", "https://plain.example/"));
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect(r.renamed).toEqual([]);
    expect(r.text).toBe(`${FILE}"Plain" = "https://plain.example/"\n`);
  });

  test("a bookmark both sides added takes Places' place in the folder", () => {
    const { base, tree } = agreed(FILE);
    const file = `${FILE}"News" = "https://news.example/"\n`;
    const changed = edit(tree, (_t, find) => {
      find("work").children?.unshift(bm("news0000001", "News", "https://news.example/"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work?.[0]).toBe("News https://news.example/");
    expect(r.base.tables[0]?.entries.find((e) => e.path.join("/") === "News")?.guid).toBe(
      "news0000001",
    );
  });

  test("an item moved to different folders on each side is a conflict, also out to the top", () => {
    const { base, tree } = agreed(NESTED);
    const z = at(tree, "work", "a", "z").guid;
    const file = NESTED.replace('"a/z"', '"a/b/z"');
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "a", "z"), find("work"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.conflicts).toEqual([{ table: "work", path: ["a", "b", "z"], what: "change" }]);
    expect(r.putBack).toEqual([{ table: "work", id: `guid\0${z}` }]);
  });
});

describe("bookmarks.toml merge: what tells each side's change apart", () => {
  test("a table's guid now on a bookmark at the toolbar's top is no longer its folder", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (t) => {
      const bar = toolbarOf(t);
      const work = topFolder(t, "work") as Item;
      bar.children = bar.children?.map((c) =>
        c === work ? bm(work.guid, "work", "https://w.example/") : c,
      );
    });
    const r = ok(merge({ text: TWO, base, places: changed }));
    expect(Object.keys(tables(r.text as string))).toEqual(["home"]);
    expect(r.removing).toEqual([{ table: "work", count: 4, had: 4 }]);
  });

  test("an unchanged bookmark two folders down keeps its name from one moved in above it", () => {
    const file =
      '[bookmarks.work]\n"a/b/Guide" = "https://g.example/"\n"Guide" = "https://h.example/"\n';
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "Guide"), find("work", "a", "b"), 0);
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "a/": [{ "b/": ["Guide (2) https://h.example/", "Guide https://g.example/"] }] },
    ]);
  });

  test("a line the file gave another base bookmark's URL is still its own bookmark", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace("https://calendar.example.com/", "https://mail.example.com/").replace(
      '"Mail" = "https://mail.example.com/"\n',
      "",
    );
    const cal = at(tree, "work", "Calendar").guid;
    const r = ok(merge({ text: file, base, places: tree }));
    expect(r.text).toBeNull();
    expect(r.base.tables[0]?.entries.find((e) => e.path.join("/") === "Calendar")?.guid).toBe(cal);
  });

  test("two base bookmarks of one URL: the first renamed in the file is not matched by URL", () => {
    const file = '[bookmarks.work]\n"A" = "https://same.example/"\n"B" = "https://same.example/"\n';
    const { base, tree } = agreed(file);
    const renamed = file.replace('"A"', '"C"');
    const changed = edit(tree, (_t, find) => {
      find("work", "A").title = "D";
    });
    const r = ok(merge({ text: renamed, base, places: changed }));
    expect(r.conflicts).toEqual([]);
    expect(tables(r.text ?? renamed).work).toEqual([
      "C https://same.example/",
      "D https://same.example/",
      "B https://same.example/",
    ]);
  });

  test("a Places addition of a name and URL the file gave a base bookmark is a line of its own", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace("https://mail.example.com/", "https://post.example/");
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Post";
      find("work").children?.push(bm("mail2000001", "Mail", "https://post.example/"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.conflicts).toEqual([{ table: "work", path: ["Mail"], what: "change" }]);
    expect(tables(r.text as string).work?.slice(-2)).toEqual([
      "Mail https://post.example/",
      "Mail (2) https://post.example/",
    ]);
  });

  test("an item to put back that Places did not change is not put back", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    const r = ok(merge({ text: FILE, base, places: tree, putBackGuids: new Set([mail]) }));
    expect([r.text, r.putBack]).toEqual([null, []]);
  });

  test("one move on both sides is no conflict; two renames are", () => {
    const { base, tree } = agreed(FILE);
    const moved = FILE.replace('"Mail" = "https://mail.example.com/"\n', "").replace(
      '"docs/Source"',
      '"docs/Mail" = "https://mail.example.com/"\n"docs/Source"',
    );
    const intoDocs = edit(tree, (t, find) => {
      move(t, find("work", "Mail"), find("work", "docs"));
    });
    const m = ok(merge({ text: moved, base, places: intoDocs }));
    expect([m.conflicts, m.putBack]).toEqual([[], []]);
    const renamed = FILE.replace('"Mail"', '"Post"');
    const letters = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Letters";
    });
    const r = ok(merge({ text: renamed, base, places: letters }));
    expect([r.text, r.conflicts]).toEqual([
      null,
      [{ table: "work", path: ["Post"], what: "change" }],
    ]);
  });

  test("a folder the file removed and Places renamed is not written again", () => {
    const { base, tree } = agreed(FILE);
    const file = FILE.replace(/"docs\/[^\n]*\n/g, "");
    const changed = edit(tree, (_t, find) => {
      find("work", "docs").title = "manuals";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBeNull();
  });

  test("a line the reader refuses fails the merge only when the merge edits the file", () => {
    const { base, tree } = agreed(FILE);
    const file = `${FILE}"Bad" = "not a url"\n`;
    expect(ok(merge({ text: file, base, places: tree })).text).toBeNull();
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Post";
    });
    expect(merge({ text: file, base, places: changed })).toEqual({
      ok: false,
      error: 'bookmarks.toml:9: not an absolute URL: "not a url"',
    });
  });
});

describe("bookmarks.toml merge: what each pass over Places tells apart", () => {
  test("a deduped bookmark retitled to the title it shares keeps its line in a folder too", () => {
    // The file's "docs/Guide (2)" is Places' second Guide; Sync's dedupe changes its guid while it
    // is titled "Guide" again. The second pass finds it by its whole path, docs/Guide (2).
    const { base, tree } = agreed(FILE);
    const added = edit(tree, (_t, find) => {
      find("work", "docs").children?.push(bm("new0000008", "Guide", "https://new.example/"));
    });
    const two = settle({ text: FILE, base, places: added });
    const changed = edit(two.places, (_t, find) => {
      const second = find("work", "docs", "Guide (2)");
      second.guid = "dedupe00004";
      second.title = "Guide";
    });
    const { m, text } = settle({ text: two.text, base: two.base, places: changed });
    expect([m.removing, m.conflicts]).toEqual([[], []]);
    expect(text).toBe(two.text);
    const entry = m.base.tables[0]?.entries.find((e) => e.path.join("/") === "docs/Guide (2)");
    expect(entry?.guid).toBe("dedupe00004");
  });

  test("a deduped folder is not mistaken for a separator before it", () => {
    // A separator has no title, as an untitled folder; only the folder is the deduped one, so
    // the file's own new line in it stays there without a conflict.
    const file = [
      "[bookmarks.work]",
      `"${UNTITLED_FOLDER}/x" = "https://x.example/"`,
      '"top" = "https://top.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work", UNTITLED_FOLDER).guid = "dedupe00005";
      find("work").children?.unshift({ guid: "separator02", typeCode: 3 });
    });
    const withY = file.replace('"top"', `"${UNTITLED_FOLDER}/y" = "https://y.example/"\n"top"`);
    const r = ok(merge({ text: withY, base, places: changed }));
    expect([r.text, r.conflicts, r.renamed]).toEqual([null, [], []]);
    const entry = r.base.tables[0]?.entries.find((e) => e.path.join("/") === UNTITLED_FOLDER);
    expect(entry?.guid).toBe("dedupe00005");
  });

  test("Places additions at both ends leave a folder the file splits split", () => {
    const file = [
      "[bookmarks.work]",
      '"a/x" = "https://x.example/"',
      '"top" = "https://top.example/"',
      '"a/y" = "https://y.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.unshift(bm("first000001", "first", "https://first.example/"));
      find("work").children?.push(bm("last0000001", "last", "https://last.example/"));
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(
      [
        "[bookmarks.work]",
        '"first" = "https://first.example/"',
        '"a/x" = "https://x.example/"',
        '"top" = "https://top.example/"',
        '"last" = "https://last.example/"',
        '"a/y" = "https://y.example/"',
        "",
      ].join("\n"),
    );
    const guids = Object.fromEntries(
      (r.base.tables[0]?.entries ?? []).map((e) => [e.path.join("/"), e.guid]),
    );
    expect([guids.first, guids.last]).toEqual(["first000001", "last0000001"]);
  });

  test("a bookmark of a reordered folder's name stays out of the folder's lines", () => {
    // Only the folder a is laid out again: the bookmark a below it, and the folder b the file
    // splits around mid, keep their lines where they are.
    const file = [
      "[bookmarks.work]",
      '"a/k1" = "https://k1.example/"',
      '"a/k2" = "https://k2.example/"',
      '"b/x" = "https://x.example/"',
      '"mid" = "https://mid.example/"',
      '"b/y" = "https://y.example/"',
      '"a" = "https://a.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      const a = (find("work").children ?? []).find((c) => c.typeCode === 2) as Item;
      move(t, a.children?.[1] as Item, a, 0);
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe(
      file.replace(
        '"a/k1" = "https://k1.example/"\n"a/k2" = "https://k2.example/"',
        '"a/k2" = "https://k2.example/"\n"a/k1" = "https://k1.example/"',
      ),
    );
  });

  test("a folder's item keeps its name from one moved in, beside a bookmark of the folder's name", () => {
    // The base's bookmark a comes after the folder a; the folder is still a/k's parent, so a/k
    // keeps its name and the bookmark moved in above it is the one renamed.
    const file = [
      "[bookmarks.work]",
      '"a/k" = "https://k.example/"',
      '"b/k" = "https://other.example/"',
      '"a" = "https://a.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      const a = (find("work").children ?? []).find((c) => c.typeCode === 2) as Item;
      move(t, find("work", "b", "k"), a, 0);
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "a/": ["k (2) https://other.example/", "k https://k.example/"] },
      { "b/": [] },
      "a https://a.example/",
    ]);
  });

  test("a bookmark the file changed and Places removed stays in the base under its guid", () => {
    const { base, tree } = agreed(FILE);
    const source = at(tree, "work", "docs", "Source").guid;
    const file = FILE.replace("https://searchfox.org/", "https://searchfox.org/mozilla-central/");
    const changed = edit(tree, (t, find) => remove(t, find("work", "docs", "Source")));
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.conflicts).toEqual([{ table: "work", path: ["docs", "Source"], what: "removal" }]);
    expect(r.base.tables[0]?.entries.find((e) => e.guid === source)).toEqual({
      path: ["docs", "Source"],
      kind: "bookmark",
      url: "https://searchfox.org/mozilla-central/",
      guid: source,
    });
  });

  test("a folder to put back that Places did not change is not put back", () => {
    const { base, tree } = agreed(FILE);
    const docs = at(tree, "work", "docs").guid;
    const r = ok(merge({ text: FILE, base, places: tree, putBackGuids: new Set([docs]) }));
    expect([r.text, r.putBack]).toEqual([null, []]);
  });

  test("a deduped bookmark in a folder renamed onto a removed folder's name is still its own", () => {
    // A/x and B/x share a URL. Places removes B, renames A to B and Sync's dedupe changes A/x's
    // guid: the second pass finds B/x's path and URL on A/x's new guid, which the first pass
    // already gave to A/x, so A/x's line is the one kept.
    const file = [
      "[bookmarks.work]",
      '"A/x" = "https://u.example/"  # from A',
      '"B/x" = "https://u.example/"  # from B',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      remove(t, find("work", "B"));
      find("work", "A", "x").guid = "dedupe00006";
      find("work", "A").title = "B";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect(r.text).toBe('[bookmarks.work]\n"B/x" = "https://u.example/"  # from A\n');
    expect(r.removing).toEqual([{ table: "work", count: 1, had: 2 }]);
  });

  test("a folder moved in onto the name of one Places removed and the file added to is renamed", () => {
    // work's F stays for the file's own new line (a conflict); home's F, moved in, is the one
    // written as F (2), never a second F the file would read as one folder.
    const file = [
      "[bookmarks.work]",
      '"F/a" = "https://a.example/"',
      "[bookmarks.home]",
      '"F/b" = "https://b.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (t, find) => {
      remove(t, find("work", "F"));
      move(t, find("home", "F"), find("work"));
    });
    const withNew = file.replace(
      '"F/a" = "https://a.example/"',
      '"F/new" = "https://new.example/"',
    );
    const r = ok(merge({ text: withNew, base, places: changed }));
    expect(tables(r.text as string).work).toEqual([
      { "F/": ["new https://new.example/"] },
      { "F (2)/": ["b https://b.example/"] },
    ]);
    expect(r.renamed).toEqual([{ table: "work", from: "F", to: "F (2)" }]);
  });

  test("a file naming one path twice fails the merge, which writes nothing", () => {
    // "a/x" and "a/ x" are two keys of one path: no layout of the lines gives the merged order.
    // The refusal is the reader's own, at the second line, so the status bar shows one text.
    const file = '[bookmarks.work]\n"a/x" = "https://x.example/"\n';
    const { base, tree } = agreed(file);
    const twice = `${file}"a/ x" = "https://y.example/"\n`;
    const r = merge({ text: twice, base, places: tree });
    const error = 'bookmarks.toml:3: same path as line 2: "a/x"';
    expect(r).toEqual({ ok: false, error });
    const [read] = readBookmarks({ file: twice, config: null }).errors;
    expect(`${read?.file}:${read?.line}: ${read?.message}`).toBe(error);
  });

  test("a file naming one folder twice fails the merge with the folder's path", () => {
    const file = '[bookmarks.work]\n"e/" = ""\n"x" = "https://x.example/"\n';
    const { base, tree } = agreed(file);
    const twice = `${file}"e /" = ""\n`;
    const r = merge({ text: twice, base, places: tree });
    expect(r).toEqual({ ok: false, error: 'bookmarks.toml:4: same path as line 2: "e/"' });
  });

  test("a bookmark and a folder of one name are two paths, not one named twice", () => {
    const file = '[bookmarks.work]\n"e/" = ""\n"e" = "https://e.example/"\n';
    const { base, tree } = agreed(file);
    expect(merge({ text: file, base, places: tree }).ok).toBe(true);
  });

  test("a Places bookmark without a URL stays in Places", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push({ guid: "nouri000001", typeCode: 1, title: "none" });
    });
    const r = ok(merge({ text: FILE, base, places: changed }));
    expect([r.text, r.keep]).toEqual([null, ["nouri000001"]]);
  });
});

describe("bookmarks.toml merge: what the mutation run of #1693 found no test noticing", () => {
  test("a deduped folder retitled to the title it shares keeps its lines; none is removed", () => {
    // The file's "x (2)/" is Places' second folder "x". Sync's dedupe changes its guid: by title
    // it is no gone folder's, but Places names it "x (2)" beside the first, the path the base has,
    // so its own line stays with its comment.
    const file = [
      "[bookmarks.work]",
      '"x/a" = "https://a.example/"',
      '"x (2)/" = ""  # the second x',
      '"x (2)/b" = "https://b.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(file);
    const changed = edit(tree, (_t, find) => {
      const second = find("work", "x (2)");
      second.guid = "dedupeF0001";
      second.title = "x";
    });
    const r = ok(merge({ text: file, base, places: changed }));
    expect([r.text, r.removing, r.conflicts, r.renamed]).toEqual([null, [], [], []]);
    expect(r.base.tables[0]?.entries.find((e) => e.path.join("/") === "x (2)")?.guid).toBe(
      "dedupeF0001",
    );
  });

  test("a Places change to a line whose value spans lines fails the merge, which writes nothing", () => {
    // The line editor rewrites one-line values only, so the merge refuses with its reason.
    const file = '[bookmarks.work]\n"a" = """\nhttps://a.example/"""\n"b" = "https://b.example/"\n';
    const { base, tree } = agreed(file);
    expect(ok(merge({ text: file, base, places: tree })).text).toBeNull();
    const changed = edit(tree, (_t, find) => {
      find("work", "a").uri = "https://c.example/";
    });
    expect(merge({ text: file, base, places: changed })).toEqual({
      ok: false,
      error: "bookmarks.toml: line 2: not a one-line value",
    });
  });
});

describe("forgottenLocal: the edges of what it lists", () => {
  const none = { added: [], changed: [], normal: new Set<string>() };
  const URL = "https://e.test/mail";

  test("a base without tables lists what a private window made", () => {
    const tree = places([bm("priv1", "secret", "https://private.example/")]);
    expect(forgottenLocal({ ...none, base: null, places: tree, added: ["priv1"] })).toEqual([
      "priv1",
    ]);
  });

  test("a bookmark three folders down, sorted only, is not listed", () => {
    const file = '[bookmarks.work]\n"a/b/Deep" = "https://deep.example/"\n';
    const { base, tree } = agreed(file);
    const deep = at(tree, "work", "a", "b", "Deep").guid;
    expect(forgottenLocal({ ...none, base, places: tree, changed: [deep] })).toEqual([]);
  });

  test("a bookmark named as a folder beside it does not stand for that folder", () => {
    const file =
      '[bookmarks.work]\n"a/Deep" = "https://deep.example/"\n"a" = "https://a.example/"\n';
    const { base, tree } = agreed(file);
    const deep = at(tree, "work", "a", "Deep").guid;
    expect(forgottenLocal({ ...none, base, places: tree, changed: [deep] })).toEqual([]);
  });

  test("a bookmark whose title Places keeps untrimmed is still the base's", () => {
    const { base, tree } = agreed(FILE);
    const mail = at(tree, "work", "Mail").guid;
    const spaced = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Mail ";
    });
    expect(forgottenLocal({ ...none, base, places: spaced, changed: [mail] })).toEqual([]);
  });

  /** A base whose bookmark `M` (in folder `docs` when `deep`) Places had as `inPlaces` says. */
  const heldBase = (
    inPlaces: NonNullable<BaseEntry["inPlaces"]>,
    name = "Mail",
    deep = false,
  ): RunBase => ({
    tables: [
      {
        name: "work",
        folder: "work0000",
        entries: [
          ...(deep ? [{ path: ["docs"], kind: "folder" as const, guid: "docs0000" }] : []),
          {
            path: deep ? ["docs", name] : [name],
            kind: "bookmark",
            url: URL,
            guid: "M",
            inPlaces,
          },
        ],
      },
    ],
  });
  const list = (base: RunBase, work: ReturnType<typeof bm>[]) =>
    forgottenLocal({
      ...none,
      base,
      places: places([folder("work0000", "work", work)]),
      changed: ["M"],
    });

  test("a held bookmark Places has no more is passed over", () => {
    expect(list(heldBase({ url: URL, name: "Mail", parent: "" }), [])).toEqual([]);
  });

  test.each([
    ["URL", { url: "https://other.example/", name: "Mail", parent: "" }],
    ["name", { url: URL, name: "Other", parent: "" }],
  ])("a held bookmark is not listed when Places is no longer where its %s was", (_w, inPlaces) => {
    expect(list(heldBase(inPlaces), [bm("M", "Mail", URL)])).toEqual([]);
  });

  test("a held bookmark is not listed when Places has it in another folder than it did", () => {
    const work = [folder("docs0000", "docs", [bm("M", "Mail", URL)])];
    expect(list(heldBase({ url: URL, name: "Mail", parent: "" }, "Mail", true), work)).toEqual([]);
  });

  test("a held bookmark is listed by its raw title, control characters and all", () => {
    const base = heldBase({ url: URL, name: "a\u0007b", parent: "" }, "a b");
    expect(list(base, [bm("M", "a\u0007b", URL)])).toEqual(["M"]);
  });

  test("a held bookmark without a title is listed", () => {
    const base = heldBase({ url: URL, name: "", parent: "" }, URL);
    expect(list(base, [{ guid: "M", typeCode: 1, uri: URL }])).toEqual(["M"]);
  });
});

describe("bookmarks.toml merge: Places reverses a table", () => {
  test("the line that stays keeps the comment above it", () => {
    const file =
      '[bookmarks.work]\n# about a\n"a" = "https://a.example/"\n"b" = "https://b.example/"\n';
    const { base, tree } = agreed(file);
    const reversed = edit(tree, (_t, find) => {
      const w = find("work");
      w.children = [...(w.children ?? [])].reverse();
    });
    const r = ok(merge({ text: file, base, places: reversed }));
    expect(r.text).toBe(
      '[bookmarks.work]\n"b" = "https://b.example/"\n# about a\n"a" = "https://a.example/"\n',
    );
  });
});

describe("bookmarks.toml merge: keywords, held bookmarks and private windows", () => {
  const U = "https://e.test/mail";
  const pbm = (guid: string, title: string, uri: string) => ({ guid, title, uri, typeCode: 1 });
  const dir = (guid: string, title: string, children: object[]) => ({
    guid,
    title,
    typeCode: 2,
    children,
  });
  const tree = (...top: object[]) =>
    dir("root________", "", [dir(PLACES_ROOTS.toolbar, "", top)]) as Parameters<
      typeof merge
    >[0]["places"];
  const metaOf = (keyword: string, url: string): PlacesMeta => ({
    keywords: [{ keyword, url, postData: null }],
    tags: new Map(),
  });

  test("a keyword the base withholds is the file's again once a table line names it", () => {
    const text = `[bookmarks.work]\n"mail" = { url = "${U}", keyword = "m" }\n`;
    const base: RunBase = {
      tables: [
        {
          name: "work",
          folder: "W",
          meta: true,
          entries: [
            {
              path: ["mail"],
              kind: "bookmark",
              url: U,
              guid: "M",
              meta: { owned: true, keyword: "m", tags: [] },
            },
          ],
        },
      ],
      withheld: { keywords: ["m"], tags: [] },
    };
    const r = ok(
      merge({
        text,
        base,
        places: tree(dir("W", "work", [pbm("M", "mail", U)])),
        meta: metaOf("m", U),
      }),
    );
    expect(r.base.withheld).toBeUndefined();
  });

  test("an item a private window made or changed that Places has no more is passed over", () => {
    const text = `[bookmarks.work]\n"mail" = "${U}"\n`;
    const base: RunBase = {
      tables: [
        {
          name: "work",
          folder: "W",
          meta: true,
          entries: [{ path: ["mail"], kind: "bookmark", url: U, guid: "M" }],
        },
      ],
    };
    const places = tree(dir("W", "work", [pbm("M", "mail", U)]));
    for (const marks of [{ putBackGuids: new Set(["gone"]) }, { local: new Set(["gone"]) }]) {
      const meta: PlacesMeta = { keywords: [], tags: new Map() };
      const r = ok(merge({ text, base, places, meta, ...marks }));
      expect([r.text, r.conflicts, r.keep]).toEqual([null, [], []]);
    }
  });

  /**
   * A bookmark of [bookmarks.home] that a keyword held where a run left it, in the folder of
   * [bookmarks.work] (`inPlaces`), and Places as `work` gives it.
   */
  const leftIn = (work: object[], parent = "W", name = "mail") => {
    const text = '[bookmarks.work]\n"b" = "https://e.test/b"\n\n[bookmarks.home]\n';
    const base: RunBase = {
      tables: [
        {
          name: "work",
          folder: "W",
          meta: true,
          entries: [{ path: ["b"], kind: "bookmark", url: "https://e.test/b", guid: "B" }],
        },
        {
          name: "home",
          folder: "H",
          meta: true,
          entries: [
            {
              path: ["mail"],
              kind: "bookmark",
              url: U,
              guid: "M",
              meta: { owned: false, keyword: "m", tags: [] },
              inPlaces: { url: U, name, parent },
            },
          ],
        },
      ],
    };
    const places = tree(
      dir("W", "work", [pbm("B", "b", "https://e.test/b"), ...work]),
      dir("H", "home", []),
    );
    return ok(merge({ text, base, places, meta: metaOf("m", U) })).text;
  };
  const WORK = '[bookmarks.work]\n"b" = "https://e.test/b"\n';

  test("one held in another table's folder, as its entry says, gets no line there", () => {
    expect(leftIn([pbm("M", "mail", U)])).toBeNull();
  });

  test("one held there without a title, as its entry says, gets no line there", () => {
    expect(leftIn([{ guid: "M", uri: U, typeCode: 1 }], "W", "")).toBeNull();
  });

  test("one held there that Places has no more is passed over", () => {
    expect(leftIn([])).toBeNull();
  });

  test.each([
    [
      "renamed",
      [pbm("M", "renamed", U)],
      "W",
      '"renamed" = { url = "https://e.test/mail", keyword = "m" }',
    ],
    [
      "given another URL",
      [pbm("M", "mail", "https://e.test/other")],
      "W",
      '"mail" = "https://e.test/other"',
    ],
    [
      "in another folder than its entry says",
      [pbm("M", "mail", U)],
      "X",
      '"mail" = { url = "https://e.test/mail", keyword = "m" }',
    ],
    [
      "in a folder no table has",
      [dir("N", "new", [pbm("M", "mail", U)])],
      "N",
      '"new/mail" = { url = "https://e.test/mail", keyword = "m" }',
    ],
  ])("one held there but %s since is written as made in Firefox", (_w, work, parent, line) => {
    expect(leftIn(work, parent)).toBe(`${WORK}${line}\n\n[bookmarks.home]\n`);
  });
});
