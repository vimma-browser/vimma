// `:bookmarks export` and what a private window made or changed (docs/specs/bookmarks-file.md
// Behaviours 12 and 17): an item the base lists as a private window's, or that a mark names, is
// left out with all it holds; an item one changed is written as its line had it, by name, URL
// and folder, or left out when it has no line.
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
function tables(r: ReturnType<typeof exportBookmarks>, meta = false) {
  const parsed = parseBookmarksFile(ok(r).text, { meta });
  expect(parsed.errors).toEqual([]);
  return parsed.tables.map((t) => [t.name, shape(t.children as FileItem[])]);
}

const WORK = "work________";
const MAIL = "https://mail.example.com/";
const GUIDE = "https://vimma.dev/docs";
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
const docs = (children: Node[] = [bm("guide_______", "Guide", GUIDE)], title = "docs") =>
  folder("docs________", title, children);
const mail = (title = "Mail", uri = MAIL) => bm("mail________", title, uri);
const workspaces = [{ name: "work", folder: WORK }];
const PLAIN = [{ "docs/": [`Guide ${GUIDE}`] }, `Mail ${MAIL}`];

describe("export: what a private window made or changed", () => {
  test("export: an item the base lists as a private window's is left out with all it holds", () => {
    const tree = places([
      folder(WORK, "work", [
        docs(),
        bm("secret______", "secret", SECRET),
        folder("hidden______", "secret dir", [
          bm("inner_______", "inner", "https://private.example/in"),
          folder("deeper______", "deeper", [bm("deep________", "d", "https://private.example/d")]),
        ]),
        mail(),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base({ local: ["secret______", "hidden______"] }),
    });
    expect(tables(r)).toEqual([["work", PLAIN]]);
    expect(ok(r).text).not.toMatch(/secret|private\.example|inner|deeper/);
    expect(ok(r)).toMatchObject({ bookmarks: 2, leftOut: { outside: 0, private: 3 } });
    expect(ok(r).renames).toEqual([]);
  });

  test("export: an item a private window made since the last run is left out; one a normal window changed since is written", () => {
    const tree = places([
      folder(WORK, "work", [
        docs(),
        bm("secret______", "secret", SECRET),
        bm("listed______", "now public", "https://public.example/"),
        bm("marked______", "public too", "https://public2.example/"),
        mail(),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base({ local: ["listed______"] }),
      marks: {
        added: ["secret______", "marked______"],
        changed: [],
        normal: new Set(["listed______", "marked______"]),
      },
    });
    expect(tables(r)).toEqual([
      [
        "work",
        [
          PLAIN[0],
          "now public https://public.example/",
          "public too https://public2.example/",
          PLAIN[1],
        ],
      ],
    ]);
    expect(ok(r).leftOut.private).toBe(1);
  });

  test("export: an item a private window changed is written as its line had it, where Places has it", () => {
    const tree = places([
      folder(WORK, "work", [
        docs([bm("guide_______", "secret guide", "https://private.example/guide")], "secret docs"),
        mail("secret title"),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { ...NO_MARKS, changed: ["docs________", "guide_______", "mail________"] },
    });
    expect(tables(r)).toEqual([["work", PLAIN]]);
    expect(ok(r).text).not.toMatch(/secret|private\.example/);
    // Places is not renamed here: the run of the new file puts the change back (Behaviour 12).
    expect(ok(r).renames).toEqual([]);
    expect(ok(r).leftOut.private).toBeUndefined();
  });

  test("export: an item a private window changed that has no line is left out with all it holds", () => {
    const tree = places([
      folder(WORK, "work", [
        docs(),
        bm("movedin_____", "secret moved in", SECRET),
        folder("dirin_______", "secret dir", [bm("inner_______", "inner", `${SECRET}in`)]),
        mail(),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { ...NO_MARKS, changed: ["movedin_____", "dirin_______"] },
    });
    expect(tables(r)).toEqual([["work", PLAIN]]);
    expect(ok(r).leftOut.private).toBe(2);
  });

  test("export: an item a private window moved is written in its line's folder, also from outside the table", () => {
    const tree = places(
      [
        folder(WORK, "work", [
          folder("hidden______", "secret dir", [docs()]),
          folder("normal______", "normal", [bm("other_______", "Other", "https://o.example/")]),
        ]),
      ],
      [mail("secret title")],
    );
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: {
        added: ["hidden______"],
        changed: ["docs________", "mail________"],
        normal: new Set<string>(),
      },
    });
    expect(tables(r)).toEqual([["work", [{ "normal/": ["Other https://o.example/"] }, ...PLAIN]]]);
    expect(ok(r).text).not.toMatch(/secret/);
    // Mail is written, so it is not counted as outside the exported folders.
    expect(ok(r).leftOut).toEqual({ outside: 0, data: 0, unholdable: 0, deep: 0 });
  });

  test("export: an item with a line inside a folder that is left out is written as its line had it", () => {
    // A normal window moved docs and Mail into a folder that a private window made.
    const tree = places([
      folder(WORK, "work", [
        folder("hidden______", "secret dir", [
          docs(),
          mail("renamed in a normal window"),
          bm("secret______", "secret", SECRET),
        ]),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base({ local: ["hidden______"] }),
      marks: NO_MARKS,
    });
    expect(tables(r)).toEqual([["work", PLAIN]]);
    expect(ok(r).leftOut.private).toBe(1);
  });

  test("export: a listed table's folder is read as not listed, and a table's folder inside a listed folder is still its table, once", () => {
    const HOME = "home________";
    const tree = places([
      folder(WORK, "work", [
        mail(),
        folder("hidden______", "secret dir", [
          bm("secret______", "secret", SECRET),
          folder(HOME, "home", [bm("news________", "News", "https://news.example/")]),
        ]),
      ]),
    ]);
    const b = {
      tables: [
        { name: "work", folder: WORK, entries: [entry("mail________", ["Mail"], MAIL)] },
        {
          name: "home",
          folder: HOME,
          entries: [entry("news________", ["News"], "https://news.example/")],
        },
      ],
      local: ["hidden______", WORK, HOME],
    };
    const r = exportBookmarks({ places: tree, workspaces: [], base: b, marks: NO_MARKS });
    expect(tables(r)).toEqual([
      ["work", [`Mail ${MAIL}`]],
      ["home", ["News https://news.example/"]],
    ]);
    expect(ok(r).leftOut.private).toBe(1);
  });

  test("export: a line's folder that a private window moved into its own folder ends the walk", () => {
    // docs' line is in the table's folder; a private window moved the table's folder into docs.
    const work = folder(WORK, "work", [mail()]);
    const tree = places([docs([bm("guide_______", "Guide", GUIDE), work])]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base(),
      marks: { ...NO_MARKS, changed: ["docs________"] },
    });
    expect(tables(r)).toEqual([["work", [`Mail ${MAIL}`, { "docs/": [`Guide ${GUIDE}`] }]]]);
  });

  test("export: a name a private window gave takes no name from a written item", () => {
    const tree = places([
      folder(WORK, "work", [
        bm("secret______", "Mail", SECRET),
        mail(),
        bm("twin________", "Mail", "https://twin.example/"),
      ]),
    ]);
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: base({ local: ["secret______"] }),
    });
    expect(tables(r)).toEqual([["work", [`Mail ${MAIL}`, "Mail (2) https://twin.example/"]]]);
  });

  test("export: a keyword or tag that is withheld, or that a private window gave since the last run, is not written", () => {
    const A = "https://a.example/";
    const B = "https://b.example/";
    const tree = places([
      folder(WORK, "work", [
        bm("a___________", "a", A),
        bm("b___________", "b", B),
        mail("secret title", "https://private.example/new"),
      ]),
    ]);
    const store = new Store({
      [A]: { keyword: "held", tags: ["mine", "held tag"] },
      [B]: { keyword: "fresh", tags: ["old", "fresh tag"] },
      [MAIL]: { tags: ["left behind"] },
      "https://private.example/new": { keyword: "pk", tags: ["pt"] },
    });
    const b = {
      tables: [
        {
          name: "work",
          folder: WORK,
          meta: true as const,
          entries: [
            {
              ...entry("a___________", ["a"], A),
              meta: { keyword: null, tags: ["mine"], owned: true },
            },
            {
              ...entry("b___________", ["b"], B),
              meta: { keyword: null, tags: ["old"], owned: true },
            },
            entry("mail________", ["Mail"], MAIL),
          ],
        },
      ],
      withheld: { keywords: ["held"], tags: [{ url: A, tags: ["held tag"] }] },
    };
    const r = exportBookmarks({
      places: tree,
      workspaces,
      base: b,
      meta: store.meta(),
      marks: { ...NO_MARKS, changed: ["mail________"], meta: ["b___________"] },
    });
    expect(ok(r).text.split("\n").slice(4)).toEqual([
      '"a" = { url = "https://a.example/", tags = ["mine"] }',
      '"b" = { url = "https://b.example/", tags = ["old"] }',
      `"Mail" = "${MAIL}"`,
      "",
    ]);
  });

  test("export: without a base or marks, nothing is left out as a private window's", () => {
    const tree = places([folder(WORK, "work", [docs(), mail()])]);
    const r = exportBookmarks({ places: tree, workspaces });
    expect(tables(r)).toEqual([["work", PLAIN]]);
    expect(ok(r).leftOut).toEqual({ outside: 0, data: 0, unholdable: 0, deep: 0 });
  });
});

describe("export: a held bookmark a private window changed", () => {
  test("export: a marked bookmark whose base entry says where Places holds it is left out", () => {
    // A keyword held the line (docs/specs/bookmarks-tags-keywords.md, Behaviour 6): its entry
    // has the URL a private window gave the bookmark, and where Places has it.
    const held: BaseEntry = {
      ...entry("mail________", ["Mail"], SECRET),
      inPlaces: { url: SECRET, name: "Mail", parent: "", held: true },
    };
    const r = exportBookmarks({
      places: places([folder(WORK, "work", [docs(), mail("Mail", SECRET)])]),
      workspaces,
      base: {
        tables: [
          { name: "work", folder: WORK, entries: [...base().tables[0]!.entries.slice(0, 2), held] },
        ],
      },
      marks: { added: [], changed: ["mail________"], normal: new Set<string>() },
    });
    expect(ok(r).text).not.toContain(SECRET);
    expect(tables(r)).toEqual([["work", [PLAIN[0]]]]);
  });

  test("export: a marked bookmark a stopped merge left with its line's URL keeps that line", () => {
    // The merge stored where Places has the bookmark (`inPlaces`) and the run stopped before it
    // put the line back: the entry's URL and path are still the file's line.
    const stopped: BaseEntry = {
      ...entry("mail________", ["Mail"], MAIL),
      inPlaces: { url: SECRET, name: "Mail", parent: "" },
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
      marks: { added: [], changed: ["mail________"], normal: new Set<string>() },
    });
    expect(ok(r).text).not.toContain(SECRET);
    expect(tables(r)).toEqual([["work", PLAIN]]);
  });

  // A merge stores where Places has a bookmark whose name or folder a private window changed;
  // with the line's URL the same, the entry is still the file's line until a run puts it back.
  test.each([
    ["renamed", { url: MAIL, name: "Secret name", parent: "" }, [docs(), mail("Secret name")]],
    [
      "moved",
      { url: MAIL, name: "Mail", parent: "docs________" },
      [docs([bm("guide_______", "Guide", GUIDE), mail()])],
    ],
  ] as const)(
    "export: a marked bookmark a stopped merge left %s with its line's URL keeps that line",
    (_, inPlaces, children) => {
      const stopped: BaseEntry = { ...entry("mail________", ["Mail"], MAIL), inPlaces };
      const r = exportBookmarks({
        places: places([folder(WORK, "work", [...children])]),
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
        marks: { added: [], changed: ["mail________"], normal: new Set<string>() },
      });
      expect(ok(r).text).not.toContain("Secret name");
      expect(tables(r)).toEqual([["work", PLAIN]]);
    },
  );
});
