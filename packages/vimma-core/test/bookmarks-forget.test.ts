// `:bookmarks forget` and the items a private window made or changed
// (docs/specs/bookmarks-file.md, Behaviours 12 and 19): which of them the base lists when the
// mirror is turned off (forgottenLocal), and that the merge and the plan of the run that turns it
// on again leave every listed item, with all it holds, in Places and out of the file, while a
// table's own folder is never one of them.
import { describe, expect, test } from "vitest";
import { parseBookmarksFile, planMirror } from "../src/config/bookmarks-file.ts";
import { forgottenLocal, marksOutside } from "../src/config/bookmarks-merge.ts";
import {
  type Item,
  type Op,
  agreed,
  applyOps,
  at,
  bm,
  contents,
  edit,
  folder,
  makeGuid,
  merge,
  move,
  places,
  topFolder,
} from "./bookmarks-merge-fixtures.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";

const FILE = `[bookmarks.work]
"Mail" = "https://mail.example.com/"
"docs/Guide" = "https://vimma.dev/docs"
"Calendar" = "https://calendar.example.com/"
`;
const SECRET = bm("priv1", "secret", "https://private.example/");

const plan = (text: string, tree: Item, input: Partial<Parameters<typeof planMirror>[0]> = {}) =>
  planMirror({
    tables: parseBookmarksFile(text).tables,
    base: null,
    places: tree,
    workspaces: [],
    bookmarklets: "none",
    approved: 1000,
    makeGuid,
    ...input,
  });
const urls = (node: Item | undefined): string[] =>
  (node?.children ?? []).flatMap((c) => (c.uri ? [c.uri] : urls(c)));
const adopted = (p: ReturnType<typeof plan>) =>
  p.adopt.flatMap((a) => a.items.map((i) => `${i.names.join("/")} ${i.url}`));

describe("forgottenLocal: what the base lists when the mirror is turned off", () => {
  const { base, tree } = agreed(FILE);
  const guid = (...path: string[]) => at(tree, "work", ...path).guid;
  const work = (topFolder(tree, "work") as Item).guid;
  const none = { added: [], changed: [], normal: new Set<string>() };

  test("keeps the list it had, without what Places has no more", () => {
    const now = edit(tree, (_t, find) => find("work").children?.push(SECRET));
    const local = forgottenLocal({
      ...none,
      base: { ...base, local: ["priv1", "gone1"] },
      places: now,
    });
    expect(local).toEqual(["priv1"]);
  });

  test("lists what a private window made that no run has handled yet", () => {
    const now = edit(tree, (_t, find) => find("work").children?.push(SECRET));
    expect(forgottenLocal({ ...none, base, places: now, added: ["priv1"] })).toEqual(["priv1"]);
  });

  test("leaves out what a normal window changed since", () => {
    const now = edit(tree, (_t, find) => find("work").children?.push(SECRET));
    const local = forgottenLocal({
      base: { ...base, local: ["priv1"] },
      places: now,
      added: [],
      changed: [],
      normal: new Set(["priv1"]),
    });
    expect(local).toEqual([]);
  });

  test("lists a bookmark a private window renamed, gave a URL or moved to another folder", () => {
    const renamed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "secret title";
    });
    const mail = guid("Mail");
    expect(forgottenLocal({ ...none, base, places: renamed, changed: [mail] })).toEqual([mail]);
    const elsewhere = edit(tree, (_t, find) => {
      find("work", "Mail").uri = "https://private.example/";
    });
    expect(forgottenLocal({ ...none, base, places: elsewhere, changed: [mail] })).toEqual([mail]);
    const moved = edit(tree, (t, find) => move(t, find("work", "Mail"), find("work", "docs")));
    expect(forgottenLocal({ ...none, base, places: moved, changed: [mail] })).toEqual([mail]);
  });

  test("does not list an item whose title, URL and folder are the base's (a sort)", () => {
    const sorted = edit(tree, (_t, find) => find("work").children?.reverse());
    const changed = [guid("Mail"), guid("docs"), guid("Calendar"), guid("docs", "Guide")];
    expect(forgottenLocal({ ...none, base, places: sorted, changed })).toEqual([]);
  });

  test("lists a changed bookmark that differs from its line, whatever the base saw in Places", () => {
    const renamed = edit(tree, (_t, find) => {
      find("work", "Mail").title = "secret title";
    });
    const mail = guid("Mail");
    const seen = structuredClone(base);
    const entry = seen.tables[0]?.entries.find((e) => e.guid === mail);
    if (entry)
      entry.inPlaces = { url: "https://mail.example.com/", name: "secret title", parent: "" };
    expect(forgottenLocal({ ...none, base: seen, places: renamed, changed: [mail] })).toEqual([
      mail,
    ]);
  });

  test("lists a folder a private window renamed, and an item the base does not know", () => {
    const now = edit(tree, (_t, find) => {
      find("work", "docs").title = "secret folder";
      find("work").children?.push(SECRET);
    });
    const docs = guid("docs");
    expect(forgottenLocal({ ...none, base, places: now, changed: [docs, "priv1"] })).toEqual([
      docs,
      "priv1",
    ]);
  });

  test("never lists a table's folder or a workspace's folder", () => {
    const now = edit(tree, (t, find) => {
      const bar = t.children?.find((c) => c.guid === PLACES_ROOTS.toolbar) as Item;
      bar.children?.push(folder("wsfolder0001", "play", [SECRET]), folder("topfolder001", "x"));
      // A workspace's folder that was dragged into a table's folder.
      find("work").children?.push(folder("wsfolder0002", "nested"));
      find("work").title = "secret work";
    });
    const local = forgottenLocal({
      base: { ...base, local: [work, "wsfolder0001"] },
      places: now,
      added: ["topfolder001", "wsfolder0002"],
      changed: [work],
      normal: new Set(),
      folders: ["wsfolder0001", "wsfolder0002"],
    });
    // A folder a private window made at the toolbar's top that no table names is listed: a
    // normal window may move it into a table's folder while nothing is followed.
    expect(local).toEqual(["topfolder001"]);
  });

  test("lists a folder a private window renamed and moved loose to the toolbar's top", () => {
    const docs = guid("docs");
    const now = edit(tree, (t, find) => {
      const bar = t.children?.find((c) => c.guid === PLACES_ROOTS.toolbar) as Item;
      const moved = find("work", "docs");
      moved.title = "secret folder";
      move(t, moved, bar, 0);
    });
    expect(forgottenLocal({ ...none, base, places: now, changed: [docs] })).toEqual([docs]);
    // Named by no table of the file now, nor by a workspace.
    const named = { names: ["work", "home"], workspaces: [{ name: "home", folder: null }] };
    expect(forgottenLocal({ ...none, ...named, base, places: now, changed: [docs] })).toEqual([
      docs,
    ]);
  });

  test("a takeover's merge keeps listing an item still loose at the toolbar's top", () => {
    const docs = guid("docs");
    const mail = guid("Mail");
    const now = edit(tree, (t, find) => {
      const bar = t.children?.find((c) => c.guid === PLACES_ROOTS.toolbar) as Item;
      const folderMoved = find("work", "docs");
      folderMoved.title = "secret folder";
      move(t, folderMoved, bar, 0);
      const bookmarkMoved = find("work", "Mail");
      bookmarkMoved.title = "secret title";
      move(t, bookmarkMoved, bar);
    });
    const local = forgottenLocal({ ...none, base, places: now, changed: [docs, mail] });
    expect(local.sort()).toEqual([docs, mail].sort());
    // Until a normal window moves it back, a later forget has only this list to go by.
    const m = merge({
      text: `${FILE}"News" = "https://news.example/"\n`,
      base: { tables: [], local },
      places: now,
      local: new Set(local),
    });
    expect(m.ok && [...m.local].sort()).toEqual([docs, mail].sort());
    // A folder there that a table of the file is named after is still never listed.
    const named = edit(now, (_t, find) => {
      (find("secret folder") as Item).title = "work";
    });
    const n = merge({
      text: `${FILE}"News" = "https://news.example/"\n`,
      base: { tables: [], local },
      places: named,
      local: new Set(local),
    });
    expect(n.ok && [...n.local]).toEqual([mail]);
    // Named as the plan finds a table's folder: a title that only reads as a table's name once
    // cleaned is no table's, and stays listed.
    const hidden = edit(now, (_t, find) => {
      (find("secret folder") as Item).title = "work\u200b";
    });
    const h = merge({
      text: `${FILE}"News" = "https://news.example/"\n`,
      base: { tables: [], local },
      places: hidden,
      local: new Set(local),
    });
    expect(h.ok && [...h.local].sort()).toEqual([docs, mail].sort());
  });

  test("does not list a folder at the toolbar's top that a table of the file names now", () => {
    const docs = guid("docs");
    const now = edit(tree, (t, find) => {
      const bar = t.children?.find((c) => c.guid === PLACES_ROOTS.toolbar) as Item;
      const moved = find("work", "docs");
      moved.title = "play";
      move(t, moved, bar, 0);
    });
    const input = { ...none, base, places: now, changed: [docs] };
    // The file's table "play" takes the first folder of that name at the toolbar's top.
    expect(forgottenLocal({ ...input, names: ["work", "play"] })).toEqual([]);
    // Unless the workspace "play" links a folder of its own, which the table takes instead.
    const linked = edit(now, (t) => {
      const bar = t.children?.find((c) => c.guid === PLACES_ROOTS.toolbar) as Item;
      bar.children?.push(folder("wsfolder0003", "play"));
    });
    const workspaces = [{ name: "play", folder: "wsfolder0003" }];
    expect(
      forgottenLocal({ ...input, places: linked, names: ["work", "play"], workspaces }),
    ).toEqual([docs]);
    // A workspace's folder is never listed, with or without a table.
    expect(
      forgottenLocal({ ...input, places: linked, changed: [docs, "wsfolder0003"], workspaces }),
    ).toEqual([docs]);
  });

  test("lists a bookmark a private window moved loose to the toolbar's top, as one in the menu", () => {
    const mail = guid("Mail");
    const calendar = guid("Calendar");
    const now = edit(tree, (t, find) => {
      const root = (g: string) => t.children?.find((c) => c.guid === g) as Item;
      const moved = find("work", "Mail");
      moved.title = "secret title";
      move(t, moved, root(PLACES_ROOTS.toolbar));
      move(t, find("work", "Calendar"), root(PLACES_ROOTS.menu));
    });
    expect(
      forgottenLocal({ ...none, base, places: now, changed: [mail, calendar] }).sort(),
    ).toEqual([mail, calendar].sort());
  });
});

describe("the run that turns the mirror on again", () => {
  const { tree } = agreed(FILE);
  const work = (topFolder(tree, "work") as Item).guid;
  const withSecrets = edit(tree, (_t, find) => {
    find("work").children?.push(
      SECRET,
      folder("privf1", "secret folder", [bm("priv2", "inner", "https://private.example/2")]),
    );
  });
  const NEWS = `${FILE}"News" = "https://news.example/"\n`;

  test("the plan takes over nothing of a listed item, and removes none", () => {
    const without = plan(NEWS, withSecrets);
    expect(adopted(without)).toEqual([
      "secret https://private.example/",
      "secret folder/inner https://private.example/2",
    ]);
    const p = plan(NEWS, withSecrets, { local: ["priv1", "privf1"] });
    expect(adopted(p)).toEqual([]);
    expect(p.ask).toBeNull();
    const after = applyOps(withSecrets, p.ops as Op[]);
    expect(contents(topFolder(after, "work"))).toEqual([
      "Mail https://mail.example.com/",
      { "docs/": ["Guide https://vimma.dev/docs"] },
      "Calendar https://calendar.example.com/",
      "secret https://private.example/",
      { "secret folder/": ["inner https://private.example/2"] },
      "News https://news.example/",
    ]);
  });

  test("a listed item is no line's bookmark, though it has the line's name", () => {
    const text = `${FILE}"secret" = "https://private.example/"\n`;
    const p = plan(text, withSecrets, { local: ["priv1", "privf1"] });
    const after = applyOps(withSecrets, p.ops as Op[]);
    expect(urls(topFolder(after, "work")).filter((u) => u === SECRET.uri)).toHaveLength(2);
    expect(p.base.tables[0]?.entries.map((e) => e.guid)).not.toContain("priv1");
  });

  test("the plan does not take a table's own folder for a listed item", () => {
    // Listed, every item of the folder would be kept as it is and each line made again.
    const p = plan(NEWS, tree, { local: [work] });
    expect(p.ops.filter((o) => o.op === "insert")).toHaveLength(1);
    const after = applyOps(tree, p.ops as Op[]);
    expect(urls(topFolder(after, "work"))).toHaveLength(4);
  });

  test("the plan does not keep a listed item that the base has as a line's", () => {
    const { base, tree: both } = agreed(FILE);
    const mail = at(both, "work", "Mail").guid;
    const less = FILE.replace('"Mail" = "https://mail.example.com/"\n', "");
    const p = plan(less, both, { base, local: [mail] });
    expect(p.ops).toContainEqual({ op: "remove", guid: mail });
  });

  test("the merge of a base without tables keeps listed items, but never a table's folder", () => {
    const m = merge({
      text: NEWS,
      base: { tables: [], local: ["priv1", "privf1", work] },
      places: withSecrets,
      local: new Set(["priv1", "privf1", work]),
    });
    expect(m.ok && m.text).toBeNull();
    expect(m.ok && [...m.keep].sort()).toEqual(["priv1", "priv2", "privf1"]);
    expect(m.ok && [...m.local].sort()).toEqual(["priv1", "privf1"]);
  });

  test("with a table's folder listed, no edit of the file makes a second copy", () => {
    // The stored list of a profile may name one: each run must still leave one of each.
    let text = NEWS;
    let now = tree;
    let base: Parameters<typeof planMirror>[0]["base"] = null;
    let local = [work];
    for (let i = 0; i < 4; i++) {
      text += `"e${i}" = "https://e${i}.example/"\n`;
      const m = merge({
        text,
        base: { ...(base ?? { tables: [] }), local },
        places: now,
        local: new Set(local),
      });
      if (!m.ok) throw new Error(m.error);
      text = m.text ?? text;
      local = m.local;
      const p = plan(text, now, { base: m.base, keep: m.keep, local });
      expect(adopted(p)).toEqual([]);
      now = applyOps(now, p.ops as Op[]);
      base = p.base;
      const all = urls(topFolder(now, "work"));
      expect(all.filter((u) => u === "https://calendar.example.com/")).toHaveLength(1);
      expect(all).toHaveLength(5 + i);
      expect(parseBookmarksFile(text).tables[0]?.children).toHaveLength(5 + i);
    }
  });
});

describe("a workspace's folder inside a listed folder", () => {
  const BOTH = `[bookmarks.work]
"Mail" = "https://mail.example.com/"
[bookmarks.home]
"Cal" = "https://cal.example.com/"
"News" = "https://news.example/"
`;
  type RunBase = Parameters<typeof planMirror>[0]["base"];

  /** One run as the host makes it: under "all" the merge first, then the plan. */
  function run(
    text: string,
    now: Item,
    base: RunBase,
    local: string[],
    home: string,
    mode: "all" | "vimma",
  ) {
    let keep: string[] = [];
    if (mode === "all" && base) {
      const m = merge({ text, base: { ...base, local }, places: now, local: new Set(local) });
      if (!m.ok) throw new Error(m.error);
      text = m.text ?? text;
      ({ local, keep, base } = m);
    }
    const p = plan(text, now, { base, keep, local, workspaces: [{ name: "home", folder: home }] });
    return { text, now: applyOps(now, p.ops as Op[]), base: p.base, local };
  }

  test("is still its table's, and its lines keep their bookmarks", () => {
    for (const mode of ["all", "vimma"] as const) {
      const first = run(BOTH, places([]), null, [], "", mode);
      const home = topFolder(first.now, "home") as Item;
      // A private window made a folder in work; a normal window dragged home's folder into it.
      let now = structuredClone(first.now);
      const made = folder("privfolder01", "secret folder");
      (topFolder(now, "work") as Item).children?.push(made);
      move(now, topFolder(now, "home") as Item, made);
      let { text, base } = first;
      let local = ["privfolder01"];
      const copies: number[] = [];
      for (let i = 0; i < 4; i++) {
        text += `"e${i}" = "https://e${i}.example/"\n`;
        ({ text, now, base, local } = run(text, now, base, local, home.guid, mode));
        copies.push(urls(now).filter((u) => u === "https://cal.example.com/").length);
      }
      expect(copies, `write_back ${mode}`).toEqual([1, 1, 1, 1]);
    }
  });
});

describe("forgottenLocal: a held bookmark", () => {
  const URL = "https://private.example/held";
  const base = {
    tables: [
      {
        name: "work",
        folder: "work0000",
        entries: [
          {
            path: ["Mail"],
            kind: "bookmark" as const,
            url: URL,
            guid: "mail________",
            inPlaces: { url: URL, name: "Mail", parent: "" },
          },
        ],
      },
    ],
  };
  test.each(["Mail", "Mail ", " Mail"])(
    "a marked one is listed while Places has it where its entry says, title %j",
    (title) => {
      const tree = places([folder("work0000", "work", [bm("mail________", title, URL)])]);
      expect(
        forgottenLocal({
          base,
          places: tree,
          added: [],
          changed: ["mail________"],
          normal: new Set(),
        }),
      ).toEqual(["mail________"]);
    },
  );
});

describe("marksOutside: the marks a run keeps", () => {
  const { tree } = agreed(FILE);
  const work = (topFolder(tree, "work") as Item).guid;
  const mail = at(tree, "work", "Mail").guid;
  const guide = at(tree, "work", "docs", "Guide").guid;
  const out = edit(tree, (t, find) => {
    const menu = t.children?.find((c) => c.guid === PLACES_ROOTS.menu) as Item;
    move(t, find("work", "Mail"), menu);
    move(t, find("work", "docs"), menu);
    menu.children?.push(SECRET);
  });

  test("names the marked items Places has outside every table's folder", () => {
    const marked = [mail, guide, "priv1", at(out, "work", "Calendar").guid];
    expect(marksOutside({ places: out, folders: [work], marked }).sort()).toEqual(
      [mail, guide, "priv1"].sort(),
    );
  });

  test("names none inside a table's folder, at any depth, and none Places has no more", () => {
    const marked = [mail, guide, "gone1", work];
    expect(marksOutside({ places: tree, folders: [work], marked })).toEqual([]);
  });

  test("names every marked item Places has when no table has a folder", () => {
    expect(marksOutside({ places: tree, folders: [], marked: [mail, mail] })).toEqual([mail]);
  });
});
