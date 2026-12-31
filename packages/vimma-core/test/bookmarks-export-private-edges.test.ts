// `:bookmarks export` and a private window's changes (docs/specs/bookmarks-file.md Behaviours 12
// and 17), each rule of privateView held on its own: which change a normal window's later one
// ends, how a base line finds its folder, where an item written by its line goes, and which
// URLs' keywords and tags count as a private window's.
import { describe, expect, test } from "vitest";
import { exportBookmarks } from "../src/config/bookmarks-export.ts";
import { parseBookmarksFile } from "../src/config/bookmarks-file.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";
import { Store } from "./bookmarks-meta-fixtures.ts";

import type { BaseEntry } from "../src/config/bookmarks-file.ts";

type Node = { guid: string; typeCode: number; title?: string; uri?: string; children?: Node[] };

const bm = (guid: string, title: string, uri: string): Node => ({ guid, typeCode: 1, title, uri });
const folder = (guid: string, title: string, children: Node[]): Node => ({
  guid,
  typeCode: 2,
  title,
  children,
});

function places(toolbar: Node[], unfiled: Node[] = []): Node {
  return {
    guid: "root________",
    typeCode: 2,
    children: [
      { guid: PLACES_ROOTS.menu, typeCode: 2, children: [] },
      { guid: PLACES_ROOTS.toolbar, typeCode: 2, children: toolbar },
      { guid: PLACES_ROOTS.unfiled, typeCode: 2, children: unfiled },
    ],
  };
}

type FileItem =
  | { kind: "folder"; title: string; children: FileItem[] }
  | { kind: "bookmark"; title: string; url: string };

function shape(items: readonly FileItem[]): unknown[] {
  return items.map((i) =>
    i.kind === "folder" ? { [`${i.title}/`]: shape(i.children) } : `${i.title} ${i.url}`,
  );
}

function ok(r: ReturnType<typeof exportBookmarks>) {
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** The exported text's tables as their shapes. */
function tables(r: ReturnType<typeof exportBookmarks>) {
  const parsed = parseBookmarksFile(ok(r).text, {});
  expect(parsed.errors).toEqual([]);
  return parsed.tables.map((t) => [t.name, shape(t.children as FileItem[])]);
}

/** The exported text's bookmark lines, without its header and table lines. */
const bookmarkLines = (r: ReturnType<typeof exportBookmarks>) =>
  ok(r)
    .text.split("\n")
    .filter((l) => l.startsWith('"'));

const WORK = "work________";
const HOME = "home________";
const MAIL = "https://mail.example.com/";
const GUIDE = "https://vimma.dev/docs";
const NEWS = "https://news.example/";
const SECRET = "https://private.example/";
const NO_MARKS = { added: [], changed: [], normal: new Set<string>() };

const entry = (guid: string, path: string[], url?: string): BaseEntry =>
  url === undefined ? { path, kind: "folder", guid } : { path, kind: "bookmark", url, guid };

/** The base of a file that holds docs/Guide and Mail in the table "work". */
const base = (more: { local?: string[] } = {}) => ({
  tables: [
    {
      name: "work",
      folder: WORK,
      entries: [
        entry("docs________", ["docs"]),
        entry("guide_______", ["docs", "Guide"], GUIDE),
        entry("mail________", ["Mail"], MAIL),
      ],
    },
  ],
  ...more,
});
const guide = (title = "Guide") => bm("guide_______", title, GUIDE);
const docs = (children: Node[] = [guide()], title = "docs") =>
  folder("docs________", title, children);
const mail = (title = "Mail", uri = MAIL) => bm("mail________", title, uri);
const workspaces = [{ name: "work", folder: WORK }];
const DOCS = { "docs/": [`Guide ${GUIDE}`] };

describe("export: a normal window's change ends a private window's", () => {
  test("an item a normal window changed after a private window did is written as Places has it", () => {
    const tree = places([folder(WORK, "work", [docs(), mail("Renamed later")])]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { added: [], changed: ["mail________"], normal: new Set(["mail________"]) },
    });
    expect(tables(r)).toEqual([["work", [DOCS, `Renamed later ${MAIL}`]]]);
  });

  test("an item no private window changed is written as Places has it, by name and folder", () => {
    // A normal window renamed Mail and moved it into docs since the last run.
    const tree = places([folder(WORK, "work", [docs([guide(), mail("Inbox")])])]);
    const r = exportBookmarks({ places: tree, workspaces, base: base(), marks: NO_MARKS });
    expect(tables(r)).toEqual([["work", [{ "docs/": [`Guide ${GUIDE}`, `Inbox ${MAIL}`] }]]]);
  });
});

describe("export: the folder a base line names", () => {
  /** A base whose table "work" holds a/b/C, three levels deep. */
  const deep = {
    tables: [
      {
        name: "work",
        folder: WORK,
        entries: [
          entry("a___________", ["a"]),
          entry("b___________", ["a", "b"]),
          entry("c___________", ["a", "b", "C"], NEWS),
        ],
      },
    ],
  };

  test("a line three folders deep is found by its whole path, and is written where it was", () => {
    const tree = places([
      folder(WORK, "work", [
        folder("a___________", "a", [
          folder("b___________", "b", [bm("c___________", "secret", SECRET)]),
          bm("other_______", "Other", "https://o.example/"),
        ]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: deep,
      marks: { ...NO_MARKS, changed: ["c___________"] },
    });
    expect(tables(r)).toEqual([
      ["work", [{ "a/": [{ "b/": [`C ${NEWS}`] }, "Other https://o.example/"] }]],
    ]);
    expect(ok(r).text).not.toMatch(/secret|private\.example/);
  });

  test("a bookmark line of a folder's name is not that folder", () => {
    const b = {
      tables: [
        {
          name: "work",
          folder: WORK,
          entries: [
            entry("docs________", ["docs"]),
            entry("guide_______", ["docs", "Guide"], GUIDE),
            entry("docsmark____", ["docs"], NEWS),
          ],
        },
      ],
    };
    const tree = places([
      folder(WORK, "work", [docs([guide("secret guide")]), bm("docsmark____", "docs", NEWS)]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: b,
      marks: { ...NO_MARKS, changed: ["guide_______"] },
    });
    expect(tables(r)).toEqual([["work", [DOCS, `docs ${NEWS}`]]]);
  });

  test("an item's first line with a folder is its line, in whichever table it comes", () => {
    // Work's line for Mail names a folder the base no longer has; home's is a whole line.
    const b = {
      tables: [
        { name: "work", folder: WORK, entries: [entry("mail________", ["gone", "Mail"], MAIL)] },
        { name: "home", folder: HOME, entries: [entry("mail________", ["Mail"], MAIL)] },
        { name: "rest", folder: "rest________", entries: [entry("mail________", ["Mail"], MAIL)] },
      ],
    };
    const tree = places([
      folder(WORK, "work", [mail("secret title")]),
      folder(HOME, "home", []),
      folder("rest________", "rest", []),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces: [],
      base: b,
      marks: { ...NO_MARKS, changed: ["mail________"] },
    });
    expect(tables(r)).toEqual([
      ["work", []],
      ["home", [`Mail ${MAIL}`]],
      ["rest", []],
    ]);
  });

  test("a held entry whose URL is not where Places has it is still the line", () => {
    const stopped: BaseEntry = {
      ...entry("mail________", ["Mail"], MAIL),
      inPlaces: { url: SECRET, name: "Mail", parent: "", held: true },
    };
    const r = exportBookmarks({
      places: places([folder(WORK, "work", [docs(), mail("Mail", SECRET)])]),
      workspaces,
      base: {
        tables: [
          {
            name: "work",
            folder: WORK,
            entries: [...base().tables[0]!.entries.slice(0, 2), stopped],
          },
        ],
      },
      marks: { ...NO_MARKS, changed: ["mail________"] },
    });
    expect(tables(r)).toEqual([["work", [DOCS, `Mail ${MAIL}`]]]);
  });

  test("an item that is a folder in Places but a bookmark by its line has no line", () => {
    const tree = places([
      folder(WORK, "work", [
        docs(),
        folder("mail________", "secret dir", [bm("inner_______", "inner", SECRET)]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { ...NO_MARKS, changed: ["mail________"] },
    });
    expect(tables(r)).toEqual([["work", [DOCS]]]);
    expect(ok(r).text).not.toMatch(/secret|private\.example|Mail/);
    expect(ok(r).leftOut.private).toBe(1);
  });
});

describe("export: where an item written by its line goes", () => {
  test("a changed item still in its line's folder keeps its place there", () => {
    const tree = places([folder(WORK, "work", [mail("secret title"), docs()])]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { ...NO_MARKS, changed: ["mail________"] },
    });
    expect(tables(r)).toEqual([["work", [`Mail ${MAIL}`, DOCS]]]);
  });

  test("a folder written by its line keeps the order of what it holds", () => {
    const NEW = "https://new.example/";
    const tree = places([
      folder(WORK, "work", [
        mail(),
        folder("hidden______", "secret dir", [docs([guide(), bm("new_________", "New", NEW)])]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base({ local: ["hidden______"] }),
      marks: NO_MARKS,
    });
    expect(tables(r)).toEqual([
      ["work", [`Mail ${MAIL}`, { "docs/": [`Guide ${GUIDE}`, `New ${NEW}`] }]],
    ]);
  });

  test("a folder that is not left out keeps the order of what it holds, a new item included", () => {
    const NEW = "https://new.example/";
    const tree = places([
      folder(WORK, "work", [docs([guide(), bm("new_________", "New", NEW)]), mail()]),
    ]);
    const r = exportBookmarks({ places: tree, workspaces, base: base(), marks: NO_MARKS });
    expect(tables(r)).toEqual([
      ["work", [{ "docs/": [`Guide ${GUIDE}`, `New ${NEW}`] }, `Mail ${MAIL}`]],
    ]);
  });

  test("an item moved out of a folder that is now empty is written back into it, once", () => {
    const tree = places([folder(WORK, "work", [docs([]), mail()])], [guide("secret guide")]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { ...NO_MARKS, changed: ["guide_______"] },
    });
    expect(tables(r)).toEqual([["work", [DOCS, `Mail ${MAIL}`]]]);
    expect(ok(r)).toMatchObject({ bookmarks: 2, leftOut: { outside: 0 } });
  });

  test("an item whose line's folder is gone from Places is left out, and counted", () => {
    const tree = places([folder(WORK, "work", [guide("secret guide"), mail()])]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { ...NO_MARKS, changed: ["guide_______"] },
    });
    expect(tables(r)).toEqual([["work", [`Mail ${MAIL}`]]]);
    expect(ok(r).leftOut).toEqual({ outside: 0, data: 0, unholdable: 0, deep: 0, private: 1 });
  });
});

describe("export: the keywords and tags a private window gave", () => {
  const B = "https://b.example/";
  /** Places' keyword for B, which no base entry has. */
  const meta = () => new Store({ [B]: { keyword: "kb", tags: ["tb"] } }).meta();
  const WITH = `"b" = { url = "${B}", keyword = "kb", tags = ["tb"] }`;
  const WITHOUT = `"b" = "${B}"`;
  const b = () => bm("b___________", "b", B);

  test("a table's folder that a private window made is the table's, so its keywords are written", () => {
    // The workspace links no folder: the table takes the toolbar's folder of its name.
    const r = exportBookmarks({
      places: places([folder(WORK, "work", [b()])]),
      workspaces: [{ name: "work" }],
      meta: meta(),
      marks: { ...NO_MARKS, added: [WORK] },
    });
    expect(bookmarkLines(r)).toEqual([WITH]);
  });

  test("a table's folder inside a folder a private window made is not new itself", () => {
    const r = exportBookmarks({
      places: places([folder("fresh_______", "fresh", [folder(HOME, "home", [b()])])]),
      workspaces: [{ name: "home", folder: HOME }],
      meta: meta(),
      marks: { ...NO_MARKS, added: ["fresh_______"] },
    });
    expect(bookmarkLines(r)).toEqual([WITH]);
  });

  test("a bookmark of the same URL outside the exported folders gave nothing privately", () => {
    const r = exportBookmarks({
      places: places([folder(WORK, "work", [b()])], [bm("twin________", "twin", B)]),
      workspaces,
      meta: meta(),
      marks: NO_MARKS,
    });
    expect(bookmarkLines(r)).toEqual([WITH]);
  });

  test("a bookmark of the same URL that a private window made, wherever it is, makes the URL's keyword its", () => {
    for (const where of ["work", "unfiled", "nested"]) {
      const made = bm("made________", "made", B);
      const toolbar = [folder(WORK, "work", where === "work" ? [b(), made] : [b()])];
      const unfiled =
        where === "unfiled"
          ? [made]
          : where === "nested"
            ? [folder("box_________", "box", [made])]
            : [];
      const r = exportBookmarks({
        places: places(toolbar, unfiled),
        workspaces,
        meta: meta(),
        marks: { ...NO_MARKS, added: ["made________"] },
      });
      expect(bookmarkLines(r), where).toEqual([WITHOUT]);
    }
  });

  test("a bookmark in a folder a private window made makes its URL's keyword the window's", () => {
    const r = exportBookmarks({
      places: places(
        [folder(WORK, "work", [b()])],
        [folder("box_________", "box", [bm("in__________", "in", B)])],
      ),
      workspaces,
      meta: meta(),
      marks: { ...NO_MARKS, added: ["box_________"] },
    });
    expect(bookmarkLines(r)).toEqual([WITHOUT]);
  });

  test("a bookmark the base lists as a private window's is not new since the last run", () => {
    const r = exportBookmarks({
      places: places([folder(WORK, "work", [b()])], [bm("made________", "made", B)]),
      workspaces,
      base: { tables: [{ name: "work", folder: WORK, entries: [] }], local: ["made________"] },
      meta: meta(),
      marks: NO_MARKS,
    });
    expect(bookmarkLines(r)).toEqual([WITH]);
  });

  test("a guid the host marks that Places no longer has changes nothing", () => {
    const r = exportBookmarks({
      places: places([folder(WORK, "work", [b()])]),
      workspaces,
      meta: meta(),
      marks: { ...NO_MARKS, meta: ["gone________"] },
    });
    expect(bookmarkLines(r)).toEqual([WITH]);
  });

  test("the URL of each bookmark written by its line is the private window's, and only theirs", () => {
    // Mail and News sit in a folder the base lists as a private window's: each is written by its
    // line, whose URL's keyword and tags Places may hold from that window. Guide is not moved.
    const store = new Store({
      [MAIL]: { keyword: "km", tags: ["tm"] },
      [NEWS]: { keyword: "kn", tags: ["tn"] },
      [GUIDE]: { keyword: "kg", tags: ["tg"] },
    });
    const b2 = {
      tables: [
        {
          name: "work",
          folder: WORK,
          entries: [...base().tables[0]!.entries, entry("news________", ["News"], NEWS)],
        },
      ],
      local: ["hidden______"],
    };
    const tree = places([
      folder(WORK, "work", [
        docs(),
        folder("hidden______", "secret dir", [mail(), bm("news________", "News", NEWS)]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: b2,
      meta: store.meta(),
      marks: NO_MARKS,
    });
    expect(bookmarkLines(r)).toEqual([
      `"docs/Guide" = { url = "${GUIDE}", keyword = "kg", tags = ["tg"] }`,
      `"Mail" = "${MAIL}"`,
      `"News" = "${NEWS}"`,
    ]);
  });
});

describe("export: the folders that are tables' and workspaces'", () => {
  const INNER = "inner_______";
  const inner = () => bm("innerbm_____", "In", NEWS);

  test("a workspace's folder a private window made is never left out, though another folder is its table's", () => {
    // The base's own folder for "home" is at the toolbar's top, so the table takes it, and the
    // folder the workspace links is written inside "work" as a folder of its own.
    const tree = places([
      folder(WORK, "work", [folder(INNER, "linked", [inner()])]),
      folder(HOME, "home", []),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces: [
        { name: "work", folder: WORK },
        { name: "home", folder: INNER },
      ],
      base: {
        tables: [
          { name: "work", folder: WORK, entries: [] },
          { name: "home", folder: HOME, entries: [] },
        ],
      },
      marks: { ...NO_MARKS, added: [INNER] },
    });
    expect(tables(r)).toEqual([
      ["work", [{ "linked/": [`In ${NEWS}`] }]],
      ["home", []],
    ]);
    expect(ok(r).leftOut.private).toBeUndefined();
  });

  test("a base table's folder a private window made is never left out, though the table finds no folder", () => {
    // "home"'s folder is inside a workspace's folder that no table of the base has, so the
    // first load would not take it; it is still a table's folder.
    const tree = places([folder(WORK, "work", [folder(INNER, "kept", [inner()])])]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: { tables: [{ name: "home", folder: INNER, entries: [] }] },
      marks: { ...NO_MARKS, added: [INNER] },
    });
    expect(tables(r)).toEqual([["work", [{ "kept/": [`In ${NEWS}`] }]]]);
    expect(ok(r).leftOut.private).toBeUndefined();
  });

  test("an item a private window left out inside a table's folder that another table holds counts once", () => {
    const tree = places([
      folder(WORK, "work", [
        mail(),
        folder(HOME, "home", [bm("secret______", "secret", SECRET), inner()]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces: [
        { name: "work", folder: WORK },
        { name: "home", folder: HOME },
      ],
      base: {
        tables: [{ name: "work", folder: WORK, entries: [entry("mail________", ["Mail"], MAIL)] }],
        local: ["secret______"],
      },
      marks: NO_MARKS,
    });
    expect(ok(r).text).not.toMatch(/secret/);
    expect(ok(r).leftOut.private).toBe(1);
  });
});

describe("export: what is counted of a folder written by its line", () => {
  test("a bookmark with a line that a normal window moved outside the exported folders is not written", () => {
    const tree = places([folder(WORK, "work", [docs()])], [mail()]);
    const r = exportBookmarks({ places: tree, workspaces, base: base(), marks: NO_MARKS });
    expect(tables(r)).toEqual([["work", [DOCS]]]);
    expect(ok(r).leftOut).toEqual({ outside: 1, data: 0, unholdable: 0, deep: 0 });
  });

  test("a data: bookmark in a folder written by its line is counted as data, not as private", () => {
    const tree = places([
      folder(WORK, "work", [
        mail(),
        folder("hidden______", "secret dir", [
          docs([guide(), bm("data________", "img", "data:text/plain,a")]),
        ]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base({ local: ["hidden______"] }),
      marks: NO_MARKS,
    });
    expect(tables(r)).toEqual([["work", [`Mail ${MAIL}`, DOCS]]]);
    expect(ok(r).leftOut).toEqual({ outside: 0, data: 1, unholdable: 0, deep: 0 });
  });

  test("a bookmark too deep in a folder written by its line is counted as deep, not as private", () => {
    // docs is written at the table's top, so its 32nd folder down is too deep for the file.
    let chain: Node = bm("bottom______", "bottom", NEWS);
    for (let i = 31; i >= 1; i--)
      chain = folder(`level${String(i).padStart(7, "0")}`, `l${i}`, [chain]);
    const tree = places([
      folder(WORK, "work", [
        mail(),
        folder("hidden______", "secret dir", [docs([guide(), chain])]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base({ local: ["hidden______"] }),
      marks: NO_MARKS,
    });
    expect(ok(r).leftOut).toEqual({ outside: 0, data: 0, unholdable: 0, deep: 1 });
  });

  test("a changed bookmark whose base line has a URL the file refuses is left out as private", () => {
    // A damaged or hand-edited base: the line's URL is no URL a file holds. The bookmark is not
    // written by Places' URL either, which the private window gave, and counts as theirs.
    const tree = places([folder(WORK, "work", [docs(), mail("Renamed", NEWS)])]);
    const damaged = base();
    damaged.tables[0]!.entries[2] = entry("mail________", ["Mail"], "data:text/plain,a");
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: damaged,
      marks: { added: [], changed: ["mail________"], normal: new Set<string>() },
    });
    expect(tables(r)).toEqual([["work", [DOCS]]]);
    expect(ok(r).leftOut).toEqual({ outside: 0, data: 0, unholdable: 0, deep: 0, private: 1 });
  });
});
