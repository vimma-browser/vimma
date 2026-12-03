// bookmarks.toml's outside write-back (docs/specs/bookmarks-file.md, Delivery slice 3): the
// three-way merge of a change made in Places (the Library, Sync, an import) with the file and the
// base (D4, Behaviour 13, 15, 20, "Sync and file edits racing").
import { describe, expect, test } from "vitest";
import { mergeOutside } from "../src/config/bookmarks-merge.mjs";
import { parseBookmarksFile, planMirror } from "../src/config/bookmarks-file.mjs";
import { parseConfig } from "../src/config/config.mjs";
import { PLACES_ROOTS } from "../src/ui/bookmarks.mjs";
import { budget, flat, growth, LINEAR_GROWTH } from "./budget.ts";
import {
  type FileItem,
  type Item,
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

  test("5,000 Places additions of one title are named in linear time", () => {
    const text = '[bookmarks.work]\n"a" = "https://example.com/a"\n';
    const { base, tree } = agreed(text);
    const changed = edit(tree, (_t, find) => {
      for (let i = 0; i < 5000; i++)
        find("work").children?.push(bm(`same${i}`, "same", `https://s.example/${i}`));
    });
    const start = performance.now();
    const m = merge({ text, base, places: changed });
    expect(performance.now() - start).toBeLessThan(budget(2000));
    expect(m.ok && m.text?.includes('"same (5000)" = "https://s.example/4999"')).toBe(true);
  }, 60_000);

  test("a 5,000-bookmark folder with a Sync batch and a reorder merges in linear time", () => {
    const n = 5000;
    const text = `[bookmarks.work]\n${Array.from(
      { length: n },
      (_, i) => `"b${i}" = "https://example.com/${i}"`,
    ).join("\n")}\n`;
    // Built directly: the state a run leaves, without planning 5,000 inserts first.
    const entries = Array.from({ length: n }, (_, i) => ({
      path: [`b${i}`],
      kind: "bookmark" as const,
      url: `https://example.com/${i}`,
      guid: `bm${String(i).padStart(10, "0")}`,
    }));
    const kids = entries.map((e) => bm(e.guid, e.path[0] as string, e.url));
    for (let i = 0; i < 500; i++) kids.push(bm(`s${i}`, `s${i}`, `https://s.example/${i}`));
    kids.unshift(...kids.splice(10, 1));
    kids.splice(21, 1);
    const start = performance.now();
    const m = merge({
      text,
      base: { tables: [{ name: "work", folder: "workfolder01", entries }] },
      places: places([folder("workfolder01", "work", kids)]),
    });
    expect(performance.now() - start).toBeLessThan(budget(3000));
    expect(m.ok && m.text?.split("\n")[1]).toBe('"b10" = "https://example.com/10"');
    expect(m.ok && m.removing).toEqual([{ table: "work", count: 1, had: n }]);
  }, 20_000);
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
