// bookmarks.toml's outside write-back (docs/specs/bookmarks-file.md, Delivery slice 3): the
// three-way merge of a change made in Places (the Library, Sync, an import) with the file and the
// base (D4, Behaviour 13, 15, 20, "Sync and file edits racing").
import { describe, expect, test } from "vitest";
import { mergeOutside } from "../src/config/bookmarks-merge.ts";
import { parseBookmarksFile, planMirror } from "../src/config/bookmarks-file.ts";
import { parseConfig } from "../src/config/config.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";
import { budget, flat, growth, LINEAR_GROWTH } from "./budget.ts";
import { visits } from "./visits.ts";
import {
  type FileItem,
  type Item,
  type MergeInput,
  type Op,
  agreed,
  applyOps,
  at,
  bm,
  contents,
  edit,
  FILE,
  folder,
  makeGuid,
  merge,
  move,
  places,
  remove,
  settle,
  shape,
  tables,
  toolbarOf,
  topFolder,
} from "./bookmarks-merge-fixtures.ts";

import { Store, applyPlan, load, metaOf, plan } from "./bookmarks-meta-fixtures.ts";

describe("bookmarks.toml: outside changes written to the file (three-way merge)", () => {
  test("an outside add, rename, URL change and removal are written, keeping comments", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (t, find) => {
      find("work", "Calendar").title = "Agenda";
      find("work", "Mail").uri = "https://mail.example.com/inbox";
      remove(t, find("work", "docs", "Source"));
      find("work", "docs").children?.push(bm("lib1", "Library add", "https://lib.example/"));
    });
    const { m, text } = settle({ text: FILE, base, places: changed });
    expect(m.ok && m.removing).toEqual([{ table: "work", count: 1, had: 4 }]);
    expect(text).toBe(
      [
        "# my links",
        "[bookmarks.work]",
        '"docs/Guide" = "https://vimma.dev/docs"  # the guide',
        '"docs/Library add" = "https://lib.example/"',
        "",
        "# daily",
        '"Agenda" = "https://calendar.example.com/"',
        '"Mail" = "https://mail.example.com/inbox"',
        "",
      ].join("\n"),
    );
  });

  test("one batch that adds to two tables is one edit of both", () => {
    const text = [
      "[bookmarks.work]",
      '"a" = "https://a.example/"',
      "",
      "[bookmarks.home]",
      '"b" = "https://b.example/"',
      "",
    ].join("\n");
    const { base, tree } = agreed(text);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("lib1", "one", "https://one.example/"));
      find("home").children?.push(bm("lib2", "two", "https://two.example/"));
    });
    expect(tables(settle({ text, base, places: changed }).text)).toEqual({
      work: ["a https://a.example/", "one https://one.example/"],
      home: ["b https://b.example/", "two https://two.example/"],
    });
  });

  test("a move within a folder moves only that line; a move between folders follows Places", () => {
    const { base, tree } = agreed(FILE);
    const reordered = edit(tree, (t, find) => {
      move(t, find("work", "Mail"), find("work"), 0);
    });
    const { text } = settle({ text: FILE, base, places: reordered });
    expect(tables(text).work).toEqual([
      "Mail https://mail.example.com/",
      { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
    ]);
    // One line moved; the comments and the other lines stay where they were.
    expect(text.split("\n").filter((l) => l.startsWith("#"))).toEqual(["# my links", "# daily"]);
    expect(text.indexOf('"docs/Guide" = "https://vimma.dev/docs"  # the guide')).toBeGreaterThan(0);

    const intoDocs = edit(tree, (t, find) => {
      move(t, find("work", "Calendar"), find("work", "docs"), 1);
    });
    expect(tables(settle({ text: FILE, base, places: intoDocs }).text).work).toEqual([
      {
        "docs/": [
          "Guide https://vimma.dev/docs",
          "Calendar https://calendar.example.com/",
          "Source https://searchfox.org/",
        ],
      },
      "Mail https://mail.example.com/",
    ]);
  });

  test("a folder renamed in Places renames every line under it; a removed one goes", () => {
    const { base, tree } = agreed(FILE);
    const renamed = edit(tree, (_t, find) => {
      find("work", "docs").title = "manuals";
    });
    expect(tables(settle({ text: FILE, base, places: renamed }).text).work).toEqual([
      { "manuals/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
    const gone = edit(tree, (t, find) => remove(t, find("work", "docs")));
    const { m, text } = settle({ text: FILE, base, places: gone });
    expect(tables(text).work).toEqual([
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
    expect(m.ok && m.removing).toEqual([{ table: "work", count: 2, had: 4 }]);
    // The last bookmark of a folder that stays: the folder's empty line takes its place.
    const emptied = edit(tree, (t, find) => {
      remove(t, find("work", "docs", "Guide"));
      remove(t, find("work", "docs", "Source"));
    });
    expect(tables(settle({ text: FILE, base, places: emptied }).text).work).toEqual([
      { "docs/": [] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("the file wins when both changed one bookmark; removed and changed keeps it", () => {
    const { base, tree } = agreed(FILE);
    // The file: Calendar has a new URL, Mail is gone. Places: Calendar renamed, Mail renamed,
    // docs/Source removed while the file changed its URL.
    const file = FILE.replace("https://calendar.example.com/", "https://cal.example/")
      .replace('"Mail" = "https://mail.example.com/"\n', "")
      .replace("https://searchfox.org/", "https://searchfox.org/mozilla-central/");
    const changed = edit(tree, (t, find) => {
      find("work", "Calendar").title = "Agenda";
      find("work", "Mail").title = "Post";
      remove(t, find("work", "docs", "Source"));
    });
    const { m, text, places: after } = settle({ text: file, base, places: changed });
    expect(tables(text).work).toEqual([
      {
        "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/mozilla-central/"],
      },
      "Calendar https://cal.example/",
      "Post https://mail.example.com/",
    ]);
    expect(m.ok && m.conflicts).toEqual([
      { table: "work", path: ["docs", "Source"], what: "removal" },
      { table: "work", path: ["Calendar"], what: "change" },
    ]);
    expect(contents(topFolder(after, "work"))).toEqual([
      {
        "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/mozilla-central/"],
      },
      "Calendar https://cal.example/",
      "Post https://mail.example.com/",
    ]);
  });

  test("an addition on both sides under one name: the Places one is written as name (2)", () => {
    const { base, tree } = agreed(FILE);
    const file = `${FILE}"News" = "https://news.example/a"\n`;
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("lib2", "News", "https://news.example/b"));
    });
    const { m, text, places: after } = settle({ text: file, base, places: changed });
    expect((tables(text).work ?? []).slice(-2)).toEqual([
      "News https://news.example/a",
      "News (2) https://news.example/b",
    ]);
    expect(m.ok && m.renamed).toEqual([{ table: "work", from: "News", to: "News (2)" }]);
    // Places takes the file's name and order.
    expect(contents(topFolder(after, "work")).slice(-2)).toEqual([
      "News https://news.example/a",
      "News (2) https://news.example/b",
    ]);
  });

  test("the same change or addition on both sides is one, not a conflict or a (2)", () => {
    const { base, tree } = agreed(FILE);
    // Both renamed Calendar to Agenda and added News (git and Sync carrying one change).
    const file = `${FILE.replace('"Calendar"', '"Agenda"')}"News" = "https://news.example/"\n`;
    const changed = edit(tree, (_t, find) => {
      find("work", "Calendar").title = "Agenda";
      find("work").children?.push(bm("news1", "News", "https://news.example/"));
    });
    const { m, text } = settle({ text: file, base, places: changed });
    expect(m.ok && m.text).toBeNull();
    expect(m.ok && [m.conflicts, m.renamed]).toEqual([[], []]);
    expect(text).toBe(file);
    const work = m.ok ? m.base.tables[0] : undefined;
    expect(work?.entries.find((e) => e.path.join("/") === "News")?.guid).toBe("news1");
  });

  test("an empty title is written as the URL; names are cleaned as the file holds them", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("e1", "", "https://empty.example/"));
      find("work").children?.push(bm("e2", "  a‮b\tc ", "https://bidi.example/"));
    });
    expect(
      (tables(settle({ text: FILE, base, places: changed }).text).work ?? []).slice(-2),
    ).toEqual(["https://empty.example/ https://empty.example/", "ab c https://bidi.example/"]);
  });

  test("a guid changed by Sync's dedupe is the same item, not a removal and an addition", () => {
    const { base, tree } = agreed(FILE);
    const deduped = edit(tree, (_t, find) => {
      find("work").guid = "folderNEW01";
      find("work", "docs").guid = "docsNEW0001";
      find("work", "Mail").guid = "mailNEW0001";
    });
    const m = merge({ text: FILE, base, places: deduped });
    expect(m.ok && m.text).toBeNull();
    expect(m.ok && m.removing).toEqual([]);
    const work = m.ok ? m.base.tables.find((t) => t.name === "work") : undefined;
    expect(work?.folder).toBe("folderNEW01");
    expect(work?.entries.find((e) => e.path.join("/") === "Mail")?.guid).toBe("mailNEW0001");
    expect(work?.entries.find((e) => e.path.join("/") === "docs")?.guid).toBe("docsNEW0001");
  });

  test("a new item where a base item was is not that item when its guid moved to another table", () => {
    // Fuzzing seed 191335876 (#1434): Places moves Mail into home and adds a new Mail where it
    // was while the file drops the Mail line. The base guid is still in Places, so the new item is
    // an addition, not Sync's dedupe of the moved one, and the file's removal cannot take it.
    const two = `${FILE}\n[bookmarks.home]\n"h" = "https://h.example/"\n`;
    const { base, tree } = agreed(two);
    const changed = edit(tree, (t, find) => {
      move(t, find("work", "Mail"), topFolder(t, "home") as Item);
      (find("work").children as Item[]).push(
        bm("mailNEW0001", "Mail", "https://mail.example.com/"),
      );
    });
    const dropped = two.replace('"Mail" = "https://mail.example.com/"\n', "");
    const r = settle({ text: dropped, base, places: changed });
    expect(r.m.ok && r.m.keep).toEqual([]);
    expect(tables(r.text)).toEqual({
      work: [
        { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
        "Calendar https://calendar.example.com/",
        "Mail https://mail.example.com/",
      ],
      home: ["h https://h.example/", "Mail https://mail.example.com/"],
    });
    const work = r.base.tables.find((t) => t.name === "work");
    expect(work?.entries.find((e) => e.path.join("/") === "Mail")?.guid).toBe("mailNEW0001");
  });

  test("an item moved from another table into a removed item's place is moved, not that item", () => {
    // Fuzzing seed 2532540693 (#1434): Places removes home's Mail and moves work's Mail into its
    // place while the file drops home's Mail line. The moved item has a base guid (work's), so it
    // is not Sync's dedupe of the removed one, and the file's removal cannot take it.
    const two = `${FILE}\n[bookmarks.home]\n"Mail" = "https://mail.example.com/"\n"h" = "https://h.example/"\n`;
    const { base, tree } = agreed(two);
    const workMail = at(tree, "work", "Mail").guid;
    const changed = edit(tree, (t, find) => {
      remove(t, find("home", "Mail"));
      move(t, find("work", "Mail"), topFolder(t, "home") as Item, 0);
    });
    const dropped = two.replace(
      '[bookmarks.home]\n"Mail" = "https://mail.example.com/"\n',
      "[bookmarks.home]\n",
    );
    const r = settle({ text: dropped, base, places: changed });
    expect(r.m.ok && r.m.keep).toEqual([]);
    expect(tables(r.text)).toEqual({
      work: [
        { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
        "Calendar https://calendar.example.com/",
      ],
      home: ["Mail https://mail.example.com/", "h https://h.example/"],
    });
    const home = r.base.tables.find((t) => t.name === "home");
    expect(home?.entries.find((e) => e.path.join("/") === "Mail")?.guid).toBe(workMail);
  });

  test("a workspace folder renamed renames the table; moved or deleted removes it", () => {
    const two = `${FILE}\n[bookmarks.home]\n"h" = "https://h.example/"\n`;
    const { base, tree } = agreed(two);
    const renamed = edit(tree, (_t, find) => {
      find("work").title = "job";
    });
    const r = settle({ text: two, base, places: renamed });
    expect(r.text).toContain("[bookmarks.job]\n");
    expect(Object.keys(tables(r.text))).toEqual(["job", "home"]);
    // A name the file cannot take (another table's) is put back.
    const clash = edit(tree, (_t, find) => {
      find("work").title = "home";
    });
    const c = merge({ text: two, base, places: clash });
    expect(c.ok && c.text).toBeNull();
    expect(c.ok && c.putBack).toEqual([{ table: "work", id: "table" }]);

    const deleted = edit(tree, (t) => remove(t, topFolder(t, "work") as Item));
    const d = merge({ text: two, base, places: deleted });
    expect(d.ok && Object.keys(tables(d.text as string))).toEqual(["home"]);
    expect(d.ok && d.removing).toEqual([{ table: "work", count: 4, had: 4 }]);
    const moved = edit(tree, (t) => {
      const menu = t.children?.find((c) => c.guid === PLACES_ROOTS.menu) as Item;
      move(t, topFolder(t, "work") as Item, menu);
    });
    const mv = merge({ text: two, base, places: moved });
    expect(mv.ok && Object.keys(tables(mv.text as string))).toEqual(["home"]);
    // A table the file changed meanwhile is kept, and its folder made again.
    const edited = `${two}`.replace(
      '"Mail" = "https://mail.example.com/"',
      '"Mail" = "https://m2/"',
    );
    const kept = merge({ text: edited, base, places: deleted });
    expect(kept.ok && kept.text).toBeNull();
    expect(kept.ok && kept.conflicts).toEqual([{ table: "work", path: [], what: "removal" }]);
  });

  test("a deleted table is not read from another table's subfolder of its name moved to the top", () => {
    // Every base guid, not only the tables' folders, is excluded from the dedupe search (D6): a
    // subfolder of another table moved to the toolbar's top is that table's item, not this one.
    const two = `${FILE}\n[bookmarks.home]\n"h" = "https://h.example/"\n"work/x" = "https://x.example/"\n`;
    const { base, tree } = agreed(two);
    const changed = edit(tree, (t, find) => {
      const sub = find("home", "work");
      remove(t, topFolder(t, "work") as Item);
      move(t, sub, toolbarOf(t), 0);
    });
    const r = merge({ text: two, base, places: changed });
    expect(r.ok && tables(r.text as string)).toEqual({ home: ["h https://h.example/"] });
    expect(r.ok && r.base.tables.map((t) => t.name)).toEqual(["home"]);
  });

  test("a folder moved into another table's folder moves its lines into that table", () => {
    const two = `${FILE}\n[bookmarks.home]\n"h" = "https://h.example/"\n`;
    const { base, tree } = agreed(two);
    const moved = edit(tree, (t) => {
      move(t, topFolder(t, "home") as Item, topFolder(t, "work") as Item);
    });
    const r = merge({ text: two, base, places: moved });
    expect(r.ok && tables(r.text as string)).toEqual({
      work: [
        { "docs/": ["Guide https://vimma.dev/docs", "Source https://searchfox.org/"] },
        "Calendar https://calendar.example.com/",
        "Mail https://mail.example.com/",
        { "home/": ["h https://h.example/"] },
      ],
    });
  });

  test("Places items the file cannot hold are kept in Places, never written or removed", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      const w = find("work");
      w.children?.push(bm("d1", "data", "data:text/html,x"));
      w.children?.push(bm("p1", "place", "place:parent=toolbar_____"));
      w.children?.push(bm("j1", "script", "javascript:alert(1)"));
      w.children?.push(folder("f1", "only data", [bm("d2", "x", "data:,y")]));
    });
    const { m, text, places: after } = settle({ text: FILE, base, places: changed });
    expect(m.ok && [...m.keep].sort()).toEqual(["d1", "d2", "j1", "p1"]);
    expect((tables(text).work ?? []).at(-1)).toEqual({ "only data/": [] });
    expect(JSON.stringify(contents(topFolder(after, "work")))).toContain("data:text/html,x");
    // A bookmarklet is written while bookmarklets are allowed.
    const allowed = merge({ text: FILE, base, places: changed, bookmarklets: "user" });
    expect(allowed.ok && allowed.text).toContain('"script" = "javascript:alert(1)"');
  });

  test("a Places-only item (made in a private window) stays out of the file and is kept", () => {
    const { base, tree } = agreed(FILE);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("priv1", "secret", "https://private.example/"));
    });
    const m = merge({ text: FILE, base, places: changed, local: new Set(["priv1"]) });
    expect(m.ok && m.text).toBeNull();
    expect(m.ok && m.keep).toEqual(["priv1"]);
    expect(m.ok && m.local).toEqual(["priv1"]);
    // A change of a mirrored bookmark made there is put back, not written.
    const renamed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "secret title";
    });
    const mail = at(tree, "work", "Mail").guid;
    const p = merge({ text: FILE, base, places: renamed, putBackGuids: new Set([mail]) });
    expect(p.ok && p.text).toBeNull();
    expect(p.ok && p.putBack).toEqual([{ table: "work", id: `guid\0${mail}` }]);
  });

  test("equal sides produce no edit, and a held table is left as it is", () => {
    const { base, tree } = agreed(FILE);
    const m = merge({ text: FILE, base, places: tree });
    expect(m.ok && m.text).toBeNull();
    expect(m.ok && m.removing).toEqual([]);
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Post";
    });
    const held = merge({ text: FILE, base, places: changed, hold: new Set(["work"]) });
    expect(held.ok && held.text).toBeNull();
  });

  test("inline tables in config.toml are edited in place, every other line kept", () => {
    const config = [
      "schema = 2",
      "[bookmarks]",
      'root = "toolbar"',
      "",
      "[bookmarks.work]",
      '"a" = "https://a.example/"',
      "",
      "[keys]",
      "",
    ].join("\n");
    const tablesIn = (text: string) => {
      const r = parseBookmarksFile(
        text.replace(/^schema = 2\n\[bookmarks\]\nroot = "toolbar"\n/, ""),
      );
      return r.tables.map((t) => [t.name, shape(t.children as FileItem[])]);
    };
    const p = planMirror({
      tables: parseBookmarksFile('[bookmarks.work]\n"a" = "https://a.example/"\n').tables,
      base: null,
      places: places(),
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      makeGuid,
    });
    const tree = applyOps(places(), p.ops as Op[]);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("c1", "b", "https://b.example/"));
    });
    const m = mergeOutside({
      text: config,
      source: "config.toml",
      base: p.base,
      places: changed,
      bookmarklets: "none",
    });
    expect(m.ok && m.text).toBe(
      config.replace(
        '"a" = "https://a.example/"\n',
        '"a" = "https://a.example/"\n"b" = "https://b.example/"\n',
      ),
    );
    expect(tablesIn(m.ok ? (m.text as string) : "")).toEqual([
      ["work", ["a https://a.example/", "b https://b.example/"]],
    ]);
  });
});

describe("bookmarks.toml merge: a removal the user declined", () => {
  test("keepRemovals puts removals back and still writes the batch's additions, renames and moves", () => {
    const { base, tree } = agreed(FILE);
    // One Sync batch: removes docs/Source and Mail, adds two bookmarks, renames Calendar, and
    // moves Guide out of docs.
    const changed = edit(tree, (t, find) => {
      remove(t, find("work", "docs", "Source"));
      remove(t, find("work", "Mail"));
      find("work").children?.push(bm("new00000001", "New 1", "https://n.example/1"));
      find("work", "docs").children?.push(bm("new00000002", "New 2", "https://n.example/2"));
      find("work", "Calendar").title = "Agenda";
      move(t, find("work", "docs", "Guide"), find("work"));
    });
    const {
      m,
      text,
      places: after,
    } = settle({ text: FILE, base, places: changed, keepRemovals: true });
    expect(m.ok && m.removing).toEqual([]);
    expect(tables(text).work).toEqual([
      { "docs/": ["Source https://searchfox.org/", "New 2 https://n.example/2"] },
      "Agenda https://calendar.example.com/",
      "Mail https://mail.example.com/",
      "New 1 https://n.example/1",
      "Guide https://vimma.dev/docs",
    ]);
    // Places gets the removed ones back and keeps the additions.
    const urls = JSON.stringify(contents(topFolder(after, "work")));
    for (const u of ["searchfox.org", "mail.example.com", "n.example/1", "n.example/2"]) {
      expect(urls).toContain(u);
    }
    // A table whose folder went is kept too.
    const deleted = edit(tree, (t) => remove(t, topFolder(t, "work") as Item));
    const d = merge({ text: FILE, base, places: deleted, keepRemovals: true });
    expect(d.ok && [d.text, d.removing]).toEqual([null, []]);
  });
});

describe("bookmarks.toml merge: bounded time", () => {
  /** The merge's input when Places has every one of `n` bookmarks in 4 folders in reverse order. */
  function fullReorder(n: number) {
    const names = (i: number) => `f${i % 4}/b${i}`;
    const text = `[bookmarks.work]\n${Array.from(
      { length: n },
      (_, i) => `${JSON.stringify(names(i))} = "https://example.com/${i}"`,
    ).join("\n")}\n`;
    const entries: { path: string[]; kind: "bookmark" | "folder"; url?: string; guid: string }[] = [
      0, 1, 2, 3,
    ].map((f) => ({ path: [`f${f}`], kind: "folder" as const, guid: `fold${f}` }));
    const folders = [0, 1, 2, 3].map((f) => folder(`fold${f}`, `f${f}`, []));
    for (let i = 0; i < n; i++) {
      const guid = `bm${String(i).padStart(10, "0")}`;
      entries.push({
        path: [`f${i % 4}`, `b${i}`],
        kind: "bookmark",
        url: `https://example.com/${i}`,
        guid,
      });
      folders[i % 4]?.children?.push(bm(guid, `b${i}`, `https://example.com/${i}`));
    }
    // Sorted the other way round, as the Library's "Sort by Name" or another device's order.
    for (const f of folders) f.children?.reverse();
    return {
      text,
      base: { tables: [{ name: "work", folder: "workfolder01", entries }] },
      places: places([folder("workfolder01", "work", folders)]),
    };
  }

  // growth() rather than a wall-clock budget, which failed with the whole suite running at load
  // 15. A lookup by scan instead of by Map, in the merge or in the line writer, gives 13 to 31.
  test(
    "a full reorder of 16,000 bookmarks in 4 folders merges in linear time",
    () => {
      const n = 16_000;
      let m: ReturnType<typeof merge> | undefined;
      const g = growth((size) => {
        const built = fullReorder(size);
        const input = { ...built, text: flat(built.text) };
        return () => (m = merge(input));
      }, n);
      expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
      expect(m?.ok).toBe(true);
      const t = tables(m?.ok ? (m.text as string) : "").work as { [k: string]: string[] }[];
      expect(t[0]?.["f0/"]?.[0]).toBe(`b${n - 4} https://example.com/${n - 4}`);
    },
    budget(60_000),
  );

  // Counted, not timed (visits.ts): by the clock these merges took up to 3 s when the suite shared
  // the machine, against bounds of 2 and 3 s. A namer that searches for a free number from the
  // first each time, or a lookup by scan, takes 64 times the steps for eight times the bookmarks.
  // Names and URLs of one length, so that an item's own work is the same at either size.
  const pad = (i: number) => String(i).padStart(5, "0");
  test("5,000 Places additions of one title are named in linear time", () => {
    const text = '[bookmarks.work]\n"a" = "https://example.com/a"\n';
    const { base, tree } = agreed(text);
    const steps = (n: number) => {
      const changed = edit(tree, (_t, find) => {
        for (let i = 0; i < n; i++)
          find("work").children?.push(bm(`same${pad(i)}`, "same", `https://s.example/${pad(i)}`));
      });
      let m: ReturnType<typeof merge> | undefined;
      const count = visits(() => (m = merge({ text, base, places: changed })));
      expect(m?.ok && m.text?.includes(`"same (${n})" = "https://s.example/${pad(n - 1)}"`)).toBe(
        true,
      );
      return count;
    };
    // The names the merge makes grow from "same (625)" to "same (5000)", and a name's own steps
    // with its digits: 8.01 times the steps for eight times the additions.
    const small = steps(625);
    expect(small).toBeGreaterThan(625);
    expect(steps(5000)).toBeLessThan(8.1 * small);
  });

  test("a 5,000-bookmark folder with a Sync batch and a reorder merges in linear time", () => {
    const steps = (n: number) => {
      const text = `[bookmarks.work]\n${Array.from(
        { length: n },
        (_, i) => `"b${pad(i)}" = "https://example.com/${pad(i)}"`,
      ).join("\n")}\n`;
      // Built directly: the state a run leaves, without planning the inserts first.
      const entries = Array.from({ length: n }, (_, i) => ({
        path: [`b${pad(i)}`],
        kind: "bookmark" as const,
        url: `https://example.com/${pad(i)}`,
        guid: `bm${String(i).padStart(10, "0")}`,
      }));
      const kids = entries.map((e) => bm(e.guid, e.path[0] as string, e.url));
      for (let i = 0; i < n / 10; i++)
        kids.push(bm(`s${pad(i)}`, `s${pad(i)}`, `https://s.example/${pad(i)}`));
      kids.unshift(...kids.splice(10, 1));
      kids.splice(21, 1);
      let m: ReturnType<typeof merge> | undefined;
      const count = visits(
        () =>
          (m = merge({
            text,
            base: { tables: [{ name: "work", folder: "workfolder01", entries }] },
            places: places([folder("workfolder01", "work", kids)]),
          })),
      );
      expect(m?.ok && m.text?.split("\n")[1]).toBe(
        `"b${pad(10)}" = "https://example.com/${pad(10)}"`,
      );
      expect(m?.ok && m.removing).toEqual([{ table: "work", count: 1, had: n }]);
      return count;
    };
    const small = steps(625);
    expect(small).toBeGreaterThan(625);
    expect(steps(5000)).toBeLessThanOrEqual(8 * small);
  });
});

describe("config: [bookmarks] write_back", () => {
  test("config: write_back accepts all, vimma and none, defaults to all, suggests the closest", () => {
    expect(parseConfig("schema = 2\n").config?.bookmarks.writeBack).toBe("all");
    for (const v of ["all", "vimma", "none"]) {
      expect(
        parseConfig(`schema = 2\n[bookmarks]\nwrite_back = "${v}"\n`).config?.bookmarks.writeBack,
      ).toBe(v);
    }
    expect(parseConfig('schema = 2\n[bookmarks]\nwrite_back = "al"\n').errors).toEqual([
      {
        path: "bookmarks.write_back",
        line: 3,
        message: 'must be "all", "vimma" or "none"',
        suggestion: "all",
      },
    ]);
  });
});

// docs/specs/bookmarks-tags-keywords.md, Delivery step 1 (Behaviours 13, 14, 16 and 17).
describe("bookmarks.toml: outside keyword and tag changes written to the file", () => {
  const U = "https://a.example/";
  const V = "https://b.example/";
  const TEXT = [
    "[bookmarks.work]",
    `"a" = { url = "${U}", keyword = "g", tags = ["x", "y"] }  # a`,
    `"b" = "${V}"`,
    '"c" = "https://c.example/"',
    "",
  ].join("\n");

  /** The merge, its plan applied, and the second run, which must find nothing to do. */
  const run = (
    text: string,
    from: { base: MergeInput["base"]; places: Item; store: Store },
    more: Partial<MergeInput> = {},
  ) => {
    const m = merge({
      ...more,
      text,
      base: from.base,
      places: from.places,
      meta: from.store.meta(),
    });
    if (!m.ok) throw new Error(m.error);
    const out = m.text ?? text;
    const p = plan(out, { places: from.places, store: from.store, base: m.base });
    const after = applyPlan(from.places, from.store, p);
    const again = merge({
      ...more,
      text: out,
      base: after.base,
      places: after.tree,
      meta: after.store.meta(),
    });
    if (!again.ok) throw new Error(again.error);
    expect(again.text).toBeNull();
    const quiet = plan(out, { places: after.tree, store: after.store, base: again.base });
    expect({ ops: quiet.ops, metaOps: quiet.metaOps }).toEqual({ ops: [], metaOps: [] });
    return { m, p, text: out, ...after };
  };
  const agreedMeta = () => {
    const l = load(TEXT);
    return { base: l.base, places: l.tree, store: l.store };
  };

  test("an outside keyword and tag change is written; the file wins when both changed", () => {
    const from = agreedMeta();
    from.store.keywords.delete("g");
    from.store.insert("h", U);
    from.store.tags.set(U, ["y", "new"]);
    from.store.insert("bb", V);
    const out = [
      "[bookmarks.work]",
      `"a" = { url = "${U}", keyword = "h", tags = ["new", "y"] }  # a`,
      `"b" = { url = "${V}", keyword = "bb" }`,
      '"c" = "https://c.example/"',
      "",
    ].join("\n");
    const one = run(TEXT, from);
    expect(one.text).toBe(out);
    expect(one.p.metaOps).toEqual([]);
    expect(one.m.conflicts).toEqual([]);
    // A line left with neither is a URL string again.
    const bare = { base: one.base, places: one.tree, store: new Store() };
    expect(run(out, bare).text).toBe(TEXT.replace(/\{.*\}/, JSON.stringify(U)));

    // Both sides changed the keyword: the line's stays in the file, and the tags only Places
    // changed are taken. Places keeps the keyword given in Firefox, which is not the file's to
    // replace (Behaviour 6), and the line says so.
    const both = TEXT.replace('keyword = "g"', 'keyword = "mine"');
    const two = run(both, from);
    expect(metaOf(two.text)).toMatchObject({
      "work:a": { keyword: "mine", tags: ["new", "y"] },
      "work:b": { keyword: "bb", tags: [] },
    });
    expect(two.m.conflicts).toEqual([{ table: "work", path: ["a"], what: "change" }]);
    expect(two.m.putBack).toHaveLength(1);
    expect(two.store.at(U)).toEqual({ keyword: "h", tags: ["new", "y"] });
    expect(two.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `keyword mine not set: ${U} keeps h, set outside the file; remove it in Firefox to use mine`,
      },
    ]);
    // The same change on both sides is no conflict.
    const same = run(TEXT.replace('keyword = "g"', 'keyword = "h"'), from);
    expect(same.m.conflicts).toEqual([]);
  });

  test("with putBackMeta, an outside keyword and tag change is put back and never written", () => {
    // Delivery step 2: the file to Places only. A table line's tags come back from the file, and
    // a URL-string line and a bookmark new in Places stay URL strings. The keyword given in
    // Firefox stays: it is not the file's to replace (Behaviour 6).
    const from = agreedMeta();
    from.store.keywords.delete("g");
    from.store.insert("h", U);
    from.store.tags.set(U, ["y", "new"]);
    from.store.insert("bb", V);
    from.places = edit(from.places, (_t, find) => {
      find("work").children?.push(bm("dddddddddddd", "d", "https://d.example/"));
    });
    from.store.tags.set("https://d.example/", ["t"]);
    const r = run(TEXT, from, { putBackMeta: true });
    expect(r.text).toBe(`${TEXT}"d" = "https://d.example/"\n`);
    expect(r.m.conflicts).toEqual([]);
    expect(r.m.putBack).toHaveLength(1);
    expect(r.p.metaOps).toEqual([
      { op: "untag", url: U, tags: ["new"], table: "work" },
      { op: "tag", url: U, tags: ["x"], table: "work" },
    ]);
    expect(r.store.at(U)).toEqual({ keyword: "h", tags: ["x", "y"] });
    // A keyword of the file's that Firefox only removed is put back.
    const removed = agreedMeta();
    removed.store.keywords.delete("g");
    const back = run(TEXT, removed, { putBackMeta: true });
    expect(back.p.metaOps).toEqual([
      { op: "setKeyword", url: U, keyword: "g", table: "work", line: 2 },
    ]);
    expect(r.store.at(V)).toEqual({ keyword: "bb", tags: [] });
    expect(r.store.at("https://d.example/")).toEqual({ keyword: null, tags: ["t"] });

    // A line the file removed goes, though Places changed its keyword.
    const gone = run(TEXT.replace(/^"a".*\n/m, ""), from, { putBackMeta: true });
    expect(metaOf(gone.text)).not.toHaveProperty("work:a");
  });

  test("a keyword or tag the file refuses stays in Places and is never written", () => {
    const from = agreedMeta();
    from.store.insert("bank.example", V);
    from.store.tags.set(V, ["a\u202eb", "c,d"]);
    from.store.tags.set(U, ["x", "y", "e\u200bf"]);
    const r = run(TEXT, from);
    expect(r.text).toBe(TEXT);
    expect(r.store.at(V)).toEqual(from.store.at(V));
    expect(r.store.at(U).tags).toContain("e\u200bf");
  });

  test("a keyword with POST data is not written", () => {
    const from = agreedMeta();
    from.store.keywords.set("form", { url: V, postData: "q=%s" });
    expect(run(TEXT, from).text).toBe(TEXT);
  });

  test("a rename and a tag change of one bookmark are one line; a moved one keeps both", () => {
    const from = agreedMeta();
    from.store.tags.set(U, ["x"]);
    from.places = edit(from.places, (_t, find) => {
      find("work", "a").title = "renamed";
      find("work").children?.push(folder("docs", "docs"));
    });
    expect(run(TEXT, from).text).toContain(
      `"renamed" = { url = "${U}", keyword = "g", tags = ["x"] }  # a`,
    );
    const moved = agreedMeta();
    moved.places = edit(moved.places, (t, find) => {
      const docs = folder("docs", "docs");
      find("work").children?.push(docs);
      move(t, find("work", "a"), docs);
    });
    expect(run(TEXT, moved).text).toContain(
      `"docs/a" = { url = "${U}", keyword = "g", tags = ["x", "y"] }  # a`,
    );
  });

  test("a bookmark added in Places comes with its keyword and tags", () => {
    const from = agreedMeta();
    from.places = edit(from.places, (_t, find) => {
      find("work").children?.push(bm("new", "new", "https://new.example/"));
    });
    from.store.insert("n", "https://new.example/");
    from.store.tags.set("https://new.example/", ["t"]);
    expect(run(TEXT, from).text).toContain(
      '"new" = { url = "https://new.example/", keyword = "n", tags = ["t"] }\n',
    );
  });

  test("a line's keyword or tag change keeps a bookmark Places removed, not the other way", () => {
    // A keyword Places gave the URL of a line the file removed brings no line back: a run
    // cannot tell it from one given while it applied the removal (Behaviours 6 and 13). The
    // bookmark is held for it instead, and the file keeps its removal.
    const from = agreedMeta();
    from.store.insert("bb", V);
    const dropped = TEXT.replace(`"b" = "${V}"\n`, "");
    const held = run(dropped, from);
    expect(held.text).toBe(dropped);
    expect(held.store.at(V).keyword).toBe("bb");
    expect(held.p.metaWarnings.map((w) => w.message)).toContainEqual(
      expect.stringContaining('bookmark "b" kept: keyword bb'),
    );
    const gone = agreedMeta();
    gone.places = edit(gone.places, (t, find) => remove(t, find("work", "b")));
    const tagged = TEXT.replace(`"b" = "${V}"`, `"b" = { url = "${V}", tags = ["t"] }`);
    const r = run(tagged, gone);
    expect(r.text).toBe(tagged);
    expect(r.m.conflicts).toEqual([{ table: "work", path: ["b"], what: "removal" }]);
    expect(r.store.at(V).tags).toEqual(["t"]);
  });

  test("a tag given in a private window is not written: it stays in Places beside either line", () => {
    const from = agreedMeta();
    from.store.tags.set(U, ["x", "y", "private"]);
    from.store.tags.set(V, ["private"]);
    const guids = new Set(from.base.tables[0]!.entries.map((e) => e.guid));
    const r = run(TEXT, from, { putBackGuids: guids });
    expect(r.text).toBe(TEXT);
    expect(r.store.at(U).tags).toEqual(["private", "x", "y"]);
    expect(r.store.at(V).tags).toEqual(["private"]);
    expect(r.m.putBack).toHaveLength(0);
    expect(r.p.metaOps).toEqual([]);
    // Nor later, once the window is closed.
    const later = { base: r.p.base, places: r.tree, store: r.store };
    expect(run(TEXT, later).text).toBe(TEXT);
  });

  test("lines of one URL get the same keyword and tags, and a string beside a table stays", () => {
    const text = [
      "[bookmarks.work]",
      `"a" = { url = "${U}", keyword = "g" }`,
      `"b" = "${U}"`,
      "[bookmarks.home]",
      `"a" = { url = "${U}", keyword = "g" }`,
      "",
    ].join("\n");
    const l = load(text);
    const store = l.store.clone();
    store.tags.set(U, ["t"]);
    const r = run(text, { base: l.base, places: l.tree, store });
    expect(r.text).toBe(text.replaceAll('keyword = "g" }', 'keyword = "g", tags = ["t"] }'));
    // A line whose URL Places changed to one the file has with a keyword of its own takes that.
    const two = load(TEXT);
    const tree = edit(two.tree, (_t, find) => {
      find("work", "c").uri = U;
    });
    const m = run(TEXT, { base: two.base, places: tree, store: two.store });
    expect(m.text).toContain(`"c" = "${U}"`);
  });

  test("a keyword both sides gave to different bookmarks is the file's", () => {
    const from = agreedMeta();
    from.store.insert("new", V);
    const text = `${TEXT}"d" = { url = "https://d.example/", keyword = "new" }\n`;
    const r = run(text, from);
    expect(r.text).toBe(text);
    expect(r.store.at(V).keyword).toBe("new");
    expect(r.p.metaWarnings).toEqual([
      { line: 5, message: `keyword new belongs to ${V}; not set` },
    ]);
  });

  test("a base without keywords and tags leaves them to the plan's first run", () => {
    const l = load(TEXT);
    const base = structuredClone(l.base);
    for (const t of base.tables) {
      delete t.meta;
      for (const e of t.entries) delete e.meta;
    }
    const store = l.store.clone();
    store.tags.set(V, ["old"]);
    const m = merge({ text: TEXT, base, places: l.tree, meta: store.meta() });
    expect(m.ok && m.text).toBeNull();
    const p = plan(TEXT, { places: l.tree, store, base: m.ok ? m.base : null });
    expect(p.metaOps).toEqual([]);
    expect(p.adoptMeta).toEqual([
      { table: "work", items: [{ path: ["b"], url: V, meta: { keyword: null, tags: ["old"] } }] },
    ]);
  });

  test("with the feature off, keywords and tags are not read and a table value is an error", () => {
    const { base, tree } = agreed(FILE);
    const m = merge({ text: FILE, base, places: tree });
    expect(m.ok && JSON.stringify(m.base)).toBe(JSON.stringify(base));
    expect(merge({ text: TEXT, base, places: tree })).toEqual({
      ok: false,
      error: 'bookmarks.toml: line 2: not a "path" = "URL" line',
    });
  });
});
