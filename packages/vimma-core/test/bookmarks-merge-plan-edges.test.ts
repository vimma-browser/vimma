// bookmarks.toml's outside write-back (docs/specs/bookmarks-file.md, Delivery slice 3): the
// edges of one table's merge and of what follows it (#1693, surviving mutants): what stays in
// Places around an item the file does not hold, a folder written again for what it holds, the
// order of a folder both sides changed, the next base, the keywords and tags of the merged
// lines, and the private items outside every merged table. bookmarks-merge-edges.test.ts has the
// others.
import { describe, expect, test } from "vitest";
import { forgottenLocal, mergeOutside } from "../src/config/bookmarks-merge.ts";
import { MAX_TAGS } from "../src/config/bookmarks-meta.ts";
import { Store, load } from "./bookmarks-meta-fixtures.ts";
import {
  type Item,
  agreed,
  at,
  bm,
  edit,
  FILE,
  folder,
  merge,
  move,
  remove,
  tables,
  toolbarOf,
  topFolder,
} from "./bookmarks-merge-fixtures.ts";

const TWO = `${FILE}\n[bookmarks.home]\n"h" = "https://h.example/"\n`;

function ok(r: ReturnType<typeof merge>) {
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("bookmarks.toml merge: private items around another table's folder", () => {
  test("a table's folder moved into a private folder is not kept as the private folder's", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (t, find) => {
      const home = topFolder(t, "home") as Item;
      const priv = folder("priv0000001", "secret", []);
      find("work").children?.push(priv);
      move(t, home, priv);
    });
    const m = ok(merge({ text: TWO, base, places: changed, local: new Set(["priv0000001"]) }));
    expect(m.keep).toEqual(["priv0000001"]);
    expect(m.local).toEqual(["priv0000001"]);
  });
});

describe("bookmarks.toml merge: private items outside every merged table", () => {
  test("a table's folder moved into a private folder at the toolbar is not kept with it", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (t) => {
      const priv = folder("priv0000001", "secret", []);
      toolbarOf(t).children?.push(priv);
      move(t, topFolder(t, "home") as Item, priv);
    });
    const m = ok(merge({ text: TWO, base, places: changed, local: new Set(["priv0000001"]) }));
    expect(m.keep).toEqual(["priv0000001"]);
    expect(m.local).toEqual(["priv0000001"]);
  });

  test("a table's own folder named as private stays out of the private list", () => {
    const { base, tree } = agreed(TWO);
    const work = at(tree, "work").guid;
    // Renamed in Places, it is no folder a table of the file is named after.
    const renamed = edit(tree, (_t, find) => {
      find("work").title = "job";
    });
    const m = ok(merge({ text: TWO, base, places: renamed, local: new Set([work]) }));
    expect(m.local).toEqual([]);
    expect(m.keep).toEqual([]);
    // A table's folder moved out of the toolbar: its table goes, and the folder is still no
    // private item.
    const home = at(tree, "home").guid;
    const moved = edit(tree, (t) => {
      const menu = t.children?.find((c) => c.title === "menu") as Item;
      move(t, topFolder(t, "home") as Item, menu);
    });
    const g = ok(merge({ text: TWO, base, places: moved, local: new Set([home]) }));
    expect(g.local).toEqual([]);
    expect(g.keep).toEqual([]);
  });

  test("a folder at the toolbar named after a new table of the file may become that table's", () => {
    const { base, tree } = agreed(TWO);
    const text = `${TWO}\n[bookmarks.new]\n"n" = "https://n.example/"\n`;
    const changed = edit(tree, (t) => {
      toolbarOf(t).children?.push(folder("newf0000001", "new", []));
      // The same title as a bookmark at the toolbar, or as a folder elsewhere, is no table's.
      toolbarOf(t).children?.push(bm("newb0000001", "new", "https://nb.example/"));
      const menu = t.children?.find((c) => c.title === "menu") as Item;
      menu.children?.push(folder("newm0000001", "new", []));
    });
    const local = new Set(["newf0000001", "newb0000001", "newm0000001"]);
    const m = ok(merge({ text, base, places: changed, local }));
    expect(m.local.sort()).toEqual(["newb0000001", "newm0000001"]);
  });

  test("private items in a merged table's folder, at any depth, are that table's to list", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (_t, find) => {
      const inner = bm("priv0000002", "inner", "https://inner.example/");
      find("work").children?.push(folder("priv0000001", "secret", [inner]));
      find("work", "docs").children?.push(bm("priv0000003", "deep", "https://deep.example/"));
    });
    const local = new Set(["priv0000001", "priv0000002", "priv0000003"]);
    const m = ok(merge({ text: TWO, base, places: changed, local }));
    expect(m.local.sort()).toEqual(["priv0000001", "priv0000003"]);
  });

  test("a private item in a folder Sync gave a new guid is still the table's", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (_t, find) => {
      find("work").guid = "workNEW0001";
      const inner = bm("priv0000002", "inner", "https://inner.example/");
      find("work").children?.push(folder("priv0000001", "secret", [inner]));
    });
    const local = new Set(["priv0000001", "priv0000002"]);
    const m = ok(merge({ text: TWO, base, places: changed, local }));
    expect(m.local).toEqual(["priv0000001"]);
  });

  test("a private folder's separators are not kept: the plan never removes them", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (t) => {
      const sep: Item = { guid: "sepa0000001", typeCode: 3 };
      const inner = bm("priv0000002", "inner", "https://inner.example/");
      toolbarOf(t).children?.push(folder("priv0000001", "secret", [sep, inner]));
    });
    const m = ok(merge({ text: TWO, base, places: changed, local: new Set(["priv0000001"]) }));
    expect(m.keep.sort()).toEqual(["priv0000001", "priv0000002"]);
  });
});

describe("bookmarks.toml merge: the edit is read back as the file it is", () => {
  test("bookmarks.toml read back with a key that belongs only in config.toml is refused", () => {
    const text = `x = 1\n${TWO}`;
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "Post";
    });
    expect(merge({ text, base, places: changed })).toEqual({
      ok: false,
      error: 'bookmarks.toml:1: only [bookmarks.<workspace>] tables belong here, not "x"',
    });
  });
});

describe("bookmarks.toml merge: one table's items", () => {
  const WORK = [
    "[bookmarks.work]",
    '"docs/Guide" = "https://vimma.dev/docs"',
    '"docs/Source" = "https://searchfox.org/"',
    '"Calendar" = "https://calendar.example.com/"',
    '"Mail" = "https://mail.example.com/"',
  ];
  const entryOf = (r: { base: { tables: { entries: { guid: string }[] }[] } }, guid: string) =>
    r.base.tables.flatMap((t) => t.entries).find((e) => e.guid === guid);

  test("a folder the file emptied stays while another table's bookmark is left in it", () => {
    const { base, tree } = agreed(TWO);
    const docs = at(tree, "work", "docs").guid;
    const h = at(tree, "home", "h");
    const left = structuredClone(base);
    Object.assign(left.tables[1]!.entries[0]!, {
      inPlaces: { url: "https://h.example/", name: "h", parent: docs },
    });
    const changed = edit(tree, (t, find) => {
      move(t, find("home", "h"), find("work", "docs"));
    });
    const text = `${[WORK[0], WORK[3], WORK[4]].join("\n")}\n\n[bookmarks.home]\n"h" = "${h.uri}"\n`;
    const m = ok(merge({ text, base: left, places: changed }));
    expect(tables(m.text ?? text).work).toEqual([
      { "docs/": [] },
      "Calendar https://calendar.example.com/",
      "Mail https://mail.example.com/",
    ]);
  });

  test("a bookmark that lost its title in Places is recorded with the title it has, none", () => {
    const { base, tree } = agreed(TWO);
    const mail = at(tree, "work", "Mail");
    const changed = edit(tree, (_t, find) => {
      delete find("work", "Mail").title;
    });
    const text = TWO.replace('"Mail"', '"Post"');
    const m = ok(merge({ text, base, places: changed }));
    expect(m.conflicts).toEqual([{ table: "work", path: ["Post"], what: "change" }]);
    expect(entryOf(m, mail.guid)).toEqual({
      path: ["Post"],
      kind: "bookmark",
      url: "https://mail.example.com/",
      guid: mail.guid,
      inPlaces: { url: "https://mail.example.com/", name: "", parent: "" },
    });
  });

  test("where an unfinished run left a bookmark is no change only at that URL and folder", () => {
    const { base, tree } = agreed(TWO);
    const docs = at(tree, "work", "docs").guid;
    const third = "https://third.example/";
    const changed = edit(tree, (_t, find) => {
      find("work", "Calendar").uri = third;
    });
    // Left at another URL, or in another folder, than Places has now: Places' URL is a change
    // made there.
    for (const inPlaces of [
      { url: "https://other.example/", name: "Calendar", parent: "" },
      { url: third, name: "Calendar", parent: docs },
    ]) {
      const left = structuredClone(base);
      Object.assign(left.tables[0]!.entries[3]!, { inPlaces });
      const m = ok(merge({ text: TWO, base: left, places: changed }));
      expect(tables(m.text as string).work).toContain(`Calendar ${third}`);
    }
  });

  test("an item Places added to a folder the file reordered stays after its neighbour there", () => {
    const { base, tree } = agreed(TWO);
    const changed = edit(tree, (_t, find) => {
      find("work").children?.push(bm("newb0000001", "New", "https://new.example/"));
    });
    // The file puts Calendar first and moves Mail into docs; Places' order still lists Mail
    // in the table's folder, before the new bookmark.
    const text = [
      "[bookmarks.work]",
      '"Calendar" = "https://calendar.example.com/"',
      WORK[1],
      WORK[2],
      '"docs/Mail" = "https://mail.example.com/"',
      "",
      '[bookmarks.home]\n"h" = "https://h.example/"\n',
    ].join("\n");
    const m = ok(merge({ text, base, places: changed }));
    expect(tables(m.text as string).work).toEqual([
      "Calendar https://calendar.example.com/",
      "New https://new.example/",
      {
        "docs/": [
          "Guide https://vimma.dev/docs",
          "Source https://searchfox.org/",
          "Mail https://mail.example.com/",
        ],
      },
    ]);
  });

  test("a folder Places renamed that took a unique name is recorded without a place of its own", () => {
    const { base, tree } = agreed(TWO);
    const docs = at(tree, "work", "docs").guid;
    const changed = edit(tree, (_t, find) => {
      find("work", "docs").title = "x";
    });
    const text = TWO.replace('"Calendar"', '"x/y" = "https://y.example/"\n"Calendar"');
    const m = ok(merge({ text, base, places: changed }));
    expect(m.renamed).toEqual([{ table: "work", from: "x", to: "x (2)" }]);
    expect(entryOf(m, docs)).toEqual({ path: ["x (2)"], kind: "folder", guid: docs });
  });

  test("a bookmark both sides removed leaves the next base", () => {
    const { base, tree } = agreed(TWO);
    const mail = at(tree, "work", "Mail").guid;
    const changed = edit(tree, (_t, find) => {
      const w = find("work");
      w.children = w.children?.filter((c) => c.guid !== mail);
    });
    const text = TWO.replace('"Mail" = "https://mail.example.com/"\n', "");
    const m = ok(merge({ text, base, places: changed }));
    expect(entryOf(m, mail)).toBeUndefined();
  });
});

describe("bookmarks.toml merge: folders written again for what they hold", () => {
  test("a chain of folders deeper than a line may be is refused, and nothing is written", () => {
    // The file removed the empty folders f00 to f39; Places nested each in the one before and
    // added a bookmark in the last, which stays in Places. The folders above it would be
    // written again, deeper than MAX_BOOKMARK_DEPTH, so the merge writes nothing.
    const names = Array.from({ length: 40 }, (_, i) => `f${String(i).padStart(2, "0")}`);
    const keep = '[bookmarks.work]\n"keep" = "https://k.example/"\n';
    const { base, tree } = agreed(`${keep}${names.map((n) => `"${n}/" = ""`).join("\n")}\n`);
    const changed = edit(tree, (t, find) => {
      const fs = names.map((n) => find("work", n));
      for (let i = 1; i < fs.length; i++) move(t, fs[i]!, fs[i - 1]!);
      fs.at(-1)!.children?.push(bm("newb0000001", "deep", "https://deep.example/"));
    });
    expect(merge({ text: keep, base, places: changed })).toEqual({
      ok: false,
      error: 'bookmarks.toml: the edit would not read back: line 3: not a "path" = "URL" line',
    });
  });
});

describe("bookmarks.toml merge: the keywords and tags of the merged lines", () => {
  const H = "https://h.example/";
  const W = "https://w.example/";

  /** A loaded file with keywords and tags, Places changed by `change`, merged with `more`. */
  function merged(
    text: string,
    change: (tree: Item, store: Store) => void,
    more: Partial<Parameters<typeof mergeOutside>[0]> = {},
    now = text,
  ) {
    const one = load(text, { store: new Store() });
    const tree = edit(one.tree, (t) => change(t, one.store));
    const m = mergeOutside({
      text: now,
      source: "bookmarks.toml",
      base: one.base,
      places: tree,
      bookmarklets: "none",
      meta: one.store.meta(),
      ...more,
    });
    if (!m.ok) throw new Error(m.error);
    return { m, tree };
  }

  test("a table removed with its folder does not hold its URL's keyword for the others", () => {
    const text = [
      "[bookmarks.work]",
      `"w" = { url = "${H}", keyword = "k" }`,
      "",
      "[bookmarks.home]",
      `"h" = { url = "${H}", keyword = "k" }`,
      "",
    ].join("\n");
    const { m } = merged(text, (t, s) => {
      toolbarOf(t).children = toolbarOf(t).children?.filter((c) => c.title !== "home");
      s.keywords.delete("k");
      s.insert("k2", H);
    });
    expect(m.removing).toEqual([{ table: "home", count: 1, had: 1 }]);
    expect(m.text).toBe(`[bookmarks.work]\n"w" = { url = "${H}", keyword = "k2" }\n\n`);
  });

  test("a keyword a paused table's line holds, given to another URL in Places, is a conflict", () => {
    const text = `[bookmarks.work]\n"w" = "${W}"\n\n[bookmarks.home]\n"h" = { url = "${H}", keyword = "k" }\n`;
    const { m } = merged(
      text,
      (_t, s) => {
        s.keywords.delete("k");
        s.insert("k", W);
      },
      { hold: new Set(["home"]) },
    );
    expect(m.text).toBeNull();
    expect(m.conflicts).toEqual([{ table: "work", path: ["w"], what: "change" }]);
  });

  test("lines whose keyword and tags did not change keep their spelling", () => {
    // Two lines of one URL: the merge's answer for both is one of them, the same as the other.
    const text = `[bookmarks.work]\n"a" = {url="${H}",keyword="k"}\n"b" = {url="${H}",keyword="k"}\n`;
    expect(merged(text, () => {}).m.text).toBeNull();
  });

  test("a bookmark Places removed goes with its line's keyword", () => {
    const text = `[bookmarks.work]\n"a" = { url = "${H}", keyword = "k" }\n"b" = "${W}"\n`;
    const { m } = merged(text, (t) => {
      const work = topFolder(t, "work") as Item;
      work.children = work.children?.filter((c) => c.title !== "a");
    });
    expect(m.text).toBe(`[bookmarks.work]\n"b" = "${W}"\n`);
    expect(m.removing).toEqual([{ table: "work", count: 1, had: 2 }]);
    expect(m.conflicts).toEqual([]);
  });

  test("a bookmark Places added is written with its keyword", () => {
    const text = `[bookmarks.work]\n"b" = { url = "${W}", tags = ["x"] }\n`;
    const { m } = merged(text, (t, s) => {
      (topFolder(t, "work") as Item).children?.push(bm("newb0000001", "n", H));
      s.insert("nk", H);
    });
    expect(m.text).toBe(`${text}"n" = { url = "${H}", keyword = "nk" }\n`);
  });

  test("a URL-string line takes the keyword Places gave its URL", () => {
    const text = `[bookmarks.work]\n"a" = "${H}"\n"b" = { url = "${W}", tags = ["x"] }\n`;
    const { m } = merged(text, (_t, s) => s.insert("pk", H));
    expect(m.text).toBe(text.replace(`"${H}"`, `{ url = "${H}", keyword = "pk" }`));
  });

  test("with Places' keywords put back, a line whose keyword changed there is put back", () => {
    const text = `[bookmarks.work]\n"a" = { url = "${H}", keyword = "k" }\n`;
    const { m, tree } = merged(
      text,
      (_t, s) => {
        s.keywords.delete("k");
        s.insert("k2", H);
      },
      { putBackMeta: true },
    );
    expect(m.text).toBeNull();
    expect(m.putBack).toEqual([{ table: "work", id: `guid\0${at(tree, "work", "a").guid}` }]);
  });

  test("a bookmark the file removed and Places renamed comes back with its keyword", () => {
    const text = `[bookmarks.work]\n"a" = { url = "${H}", keyword = "k" }\n"b" = "${W}"\n`;
    const { m } = merged(
      text,
      (t) => {
        at(t, "work", "a").title = "a2";
      },
      {},
      `[bookmarks.work]\n"b" = "${W}"\n`,
    );
    expect(m.text).toBe(text.replace('"a"', '"a2"'));
  });

  test("a bookmark both sides added is one line, recorded with its keyword", () => {
    const text = `[bookmarks.work]\n"b" = { url = "${W}", tags = ["x"] }\n`;
    const now = `${text}"n" = { url = "${H}", keyword = "nk" }\n`;
    const { m } = merged(
      text,
      (t, s) => {
        (topFolder(t, "work") as Item).children?.push(bm("newb0000001", "n", H));
        s.insert("nk", H);
      },
      {},
      now,
    );
    expect(m.text).toBeNull();
    expect(m.base.tables[0]!.entries.at(-1)).toEqual({
      path: ["n"],
      kind: "bookmark",
      url: H,
      guid: "newb0000001",
      meta: { owned: true, keyword: "nk", tags: [] },
    });
  });

  test("without Places' keywords, a line the file made a URL string is no change of the file's", () => {
    const text = `[bookmarks.work]\n"a" = { url = "${H}", keyword = "k" }\n"b" = "${W}"\n`;
    const one = load(text, { store: new Store() });
    const tree = edit(one.tree, (t) => {
      const work = topFolder(t, "work") as Item;
      work.children = work.children?.filter((c) => c.title !== "a");
    });
    const m = ok(
      merge({
        text: `[bookmarks.work]\n"a" = "${H}"\n"b" = "${W}"\n`,
        base: one.base,
        places: tree,
      }),
    );
    expect(m.text).toBe(`[bookmarks.work]\n"b" = "${W}"\n`);
    expect(m.conflicts).toEqual([]);
    expect(m.removing).toEqual([{ table: "work", count: 1, had: 2 }]);
  });

  test("a bookmark the file removed and Places renamed records the tags its line holds", () => {
    // More tags than a line holds: the line takes the first MAX_TAGS, and the base records the
    // line's tags as the file's own.
    const text = `[bookmarks.work]\n"a" = "${H}"\n"b" = "${W}"\n`;
    const tags = Array.from({ length: MAX_TAGS + 1 }, (_, i) => `t${String(i).padStart(3, "0")}`);
    const { m, tree } = merged(
      text,
      (t, s) => {
        at(t, "work", "a").title = "a2";
        s.tags.set(H, tags);
      },
      {},
      `[bookmarks.work]\n"b" = "${W}"\n`,
    );
    const a = m.base.tables[0]!.entries.find((e) => e.guid === at(tree, "work", "a2").guid);
    expect(a?.meta).toEqual({
      owned: true,
      keyword: null,
      tags: tags.slice(0, MAX_TAGS),
    });
  });
});

describe("bookmarks.toml merge: held folders, a gone table's keywords, and marks of one URL", () => {
  const none = { added: [], changed: [], normal: new Set<string>() };

  test("a held folder that a private window changed is listed as forgotten", () => {
    const text = `[bookmarks.work]\n"Mail" = "https://mail.example.com/"\n"docs/Guide" = "https://vimma.dev/docs"\n`;
    const { base, tree } = agreed(text);
    const docs = at(tree, "work", "docs").guid;
    const seen = structuredClone(base);
    const entry = seen.tables[0]!.entries.find((e) => e.guid === docs)!;
    entry.inPlaces = { url: "", name: "docs", parent: "", held: true };
    const now = edit(tree, () => {});
    expect(forgottenLocal({ ...none, base: seen, places: now, changed: [docs] })).toEqual([docs]);
  });

  test("a held folder left in another table's folder is not written into that table", () => {
    const text = `[bookmarks.a]\n"F/X" = "https://x.example/"\n\n[bookmarks.b]\n"Y" = "https://y.example/"\n`;
    const { base, tree } = agreed(text);
    const f = at(tree, "a", "F");
    const bFolder = (topFolder(tree, "b") as Item).guid;
    const seen = structuredClone(base);
    const entry = seen.tables.find((t) => t.name === "a")!.entries.find((e) => e.guid === f.guid)!;
    entry.inPlaces = { url: "", name: "F", parent: bFolder, held: true };
    const now = edit(tree, (t, find) => move(t, find("a", "F"), find("b")));
    expect(ok(merge({ text, base: seen, places: now })).text).toBe(
      `[bookmarks.a]\n\n[bookmarks.b]\n"Y" = "https://y.example/"\n`,
    );
  });

  test("a table whose folder went, with a keyword Places dropped too, is removed without a conflict", () => {
    const text = `[bookmarks.work]\n"Mail" = { url = "https://mail.example.com/", keyword = "m" }\n\n[bookmarks.home]\n"News" = "https://news.example/"\n`;
    const { tree, store, base } = load(text);
    const gone = edit(tree, (t) => remove(t, topFolder(t, "work") as Item));
    const s2 = store.clone();
    s2.keywords.delete("m");
    const r = ok(merge({ text, base, places: gone, meta: s2.meta() }));
    expect(r.conflicts).toEqual([]);
    expect(r.removing).toEqual([{ table: "work", count: 1, had: 1 }]);
  });

  test("tags Places gave a URL reach every line of it, also past one whose base agrees", () => {
    const text = `[bookmarks.work]\n"A" = { url = "https://u.example/", tags = ["t1"] }\n"B" = { url = "https://u.example/", tags = ["t1"] }\n`;
    const { tree, store, base } = load(text);
    const seen = structuredClone(base);
    const a = seen.tables[0]!.entries[0]!;
    a.meta = { ...a.meta!, places: { keyword: null, tags: ["t1", "t2"] } };
    const s2 = store.clone();
    s2.tags.set("https://u.example/", ["t1", "t2"]);
    expect(ok(merge({ text, base: seen, places: tree, meta: s2.meta() })).text).toBe(
      `[bookmarks.work]\n"A" = { url = "https://u.example/", tags = ["t1", "t2"] }\n"B" = { url = "https://u.example/", tags = ["t1", "t2"] }\n`,
    );
  });
});
