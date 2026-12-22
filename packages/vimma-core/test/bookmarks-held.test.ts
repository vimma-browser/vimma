/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A bookmark whose removal a keyword holds (docs/specs/bookmarks-tags-keywords.md, Behaviour 6)
// stays in Places without a line. Its base entry says where Places has it (`inPlaces`), so that
// no later merge reads it as a change made in Firefox, whatever the run could not put back.
import { execFileSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import {
  type BaseEntry,
  type PlacesNode,
  type RunBase,
  formatBase,
  parseBase,
  planMirror,
  readBookmarks,
  withoutMeta,
} from "../src/config/bookmarks-file.ts";
import { mergeOutside } from "../src/config/bookmarks-merge.ts";
import type { PlacesMeta } from "../src/config/bookmarks-meta.ts";

const U = "https://e.test/mail";
const bm = (guid: string, title: string, uri: string): PlacesNode => ({
  guid,
  title,
  uri,
  typeCode: 1,
});
const dir = (guid: string, title: string, children: PlacesNode[]): PlacesNode => ({
  guid,
  title,
  typeCode: 2,
  children,
});
const tree = (work: PlacesNode[], unfiled: PlacesNode[] = []) =>
  dir("root________", "", [
    dir("toolbar_____", "", [dir("W", "work", work)]),
    dir("unfiled_____", "", unfiled),
  ]);
const metaOf = (keyword: string, url: string): PlacesMeta => ({
  keywords: [{ keyword, url, postData: null }],
  tags: new Map(),
});
const table = (entries: BaseEntry[]): RunBase => ({
  tables: [{ name: "work", folder: "W", meta: true as const, entries }],
});

/** One run of `write_back = "all"`: the merge, then the plan from the merge's base. */
function run(
  text: string,
  base: RunBase,
  places: PlacesNode,
  meta: PlacesMeta | null,
  marks: string[] = [],
) {
  const putBackGuids = new Set(marks);
  const on = meta ? { meta, putBackMeta: true } : {};
  const m = mergeOutside({
    text,
    source: "bookmarks.toml",
    base,
    places,
    bookmarklets: "none",
    putBackGuids,
    ...on,
  });
  if (!m.ok) throw new Error(m.error);
  const out = m.text ?? text;
  let n = 0;
  const p = planMirror({
    tables: readBookmarks({ file: out, config: null, ...(meta ? { meta: true } : {}) }).tables,
    base: m.base,
    places,
    workspaces: [],
    bookmarklets: "none",
    approved: null,
    keep: m.keep,
    makeGuid: () => `n${++n}`,
    ...(meta ? { meta, putBackGuids } : {}),
  });
  return { text: out, base: p.base, plan: p };
}

describe("a bookmark whose removal a keyword holds", () => {
  test("a plan ends when a workspace's folder is inside a folder the run removes", () => {
    // In a process of its own: a plan that does not end would take the test runner with it.
    const core = new URL("../src/config/bookmarks-file.ts", import.meta.url).href;
    const script = `
      const { planMirror } = await import(${JSON.stringify(core)});
      const dir = (guid, title, children) => ({ guid, title, typeCode: 2, children });
      const M = { guid: "M", title: "mail", uri: "${U}", typeCode: 1 };
      const p = planMirror({
        tables: [{ name: "work", line: 1, children: [] }, { name: "home", line: 2, children: [] }],
        base: { tables: [
          { name: "work", folder: "W", meta: true, entries: [] },
          { name: "home", folder: "H", meta: true, entries: [
            { path: ["mail"], kind: "bookmark", url: "${U}", guid: "M" }] }] },
        places: dir("root________", "", [dir("toolbar_____", "", [
          dir("W", "work", [dir("X", "x", [dir("H", "home", [M])])])])]),
        workspaces: [], bookmarklets: "none", approved: null, makeGuid: () => "n",
        meta: { keywords: [{ keyword: "m", url: "${U}", postData: null }], tags: new Map() } });
      console.log(JSON.stringify(p.ops));`;
    const args = ["--no-warnings", "--max-old-space-size=1000", "--input-type=module", "-e"];
    let out = "";
    expect(() => {
      out = execFileSync(process.execPath, [...args, script], {
        timeout: 5000,
        encoding: "utf8",
        stdio: "pipe",
      });
    }).not.toThrow();
    // The workspace's folder moves out, the folder that held it goes, and the bookmark stays.
    expect(JSON.parse(out)).toEqual([
      { op: "update", guid: "H", parentGuid: "toolbar_____" },
      { op: "remove", guid: "X" },
    ]);
  }, 20000);

  const base = () =>
    table([
      {
        path: ["mail"],
        kind: "bookmark",
        url: U,
        guid: "M",
        meta: { owned: false, keyword: "m", tags: [] },
      },
      { path: ["docs"], kind: "folder", guid: "D" },
      { path: ["docs", "y"], kind: "bookmark", url: "https://e.test/y", guid: "Y" },
    ]);
  const Y = bm("Y", "y", "https://e.test/y");
  const OTHER = "https://other.example/";
  test.each([
    ["name", tree([bm("M", "other", U), dir("D", "docs", [Y])]), U],
    ["URL", tree([bm("M", "mail", OTHER), dir("D", "docs", [Y])]), OTHER],
    ["folder", tree([dir("D", "docs", [Y, bm("M", "mail", U)])]), U],
  ])(
    "a change of its %s that was to be put back is no change made in Firefox to a later run",
    (_what, after, url) => {
      const text = '[bookmarks.work]\n"docs/y" = "https://e.test/y"\n';
      const before = tree([bm("M", "mail", U), dir("D", "docs", [Y])]);
      const a = run(text, base(), before, metaOf("m", U));
      const b = run(a.text, a.base, after, metaOf("m", url), ["M"]);
      expect(b.text).toBe(text);
      // The run after it no longer knows which bookmark was to be put back.
      const c = run(b.text, b.base, after, metaOf("m", url));
      expect(c.text).toBe(text);
    },
  );

  test("its warning names it as the file did", () => {
    const text = "[bookmarks.work]\n";
    const places = tree([bm("M", "other", U)]);
    const plan = (b: RunBase, marks: string[]) =>
      planMirror({
        tables: readBookmarks({ file: text, config: null, meta: true }).tables,
        base: b,
        places,
        workspaces: [],
        bookmarklets: "none",
        approved: null,
        makeGuid: () => "n",
        meta: metaOf("m", U),
        putBackGuids: new Set(marks),
      });
    const entry: BaseEntry = { path: ["mail"], kind: "bookmark", url: U, guid: "M" };
    const one = plan(table([entry]), ["M"]);
    expect(JSON.stringify(one.metaWarnings)).toContain('bookmark \\"mail\\" kept');
    const two = plan(one.base, []);
    expect(JSON.stringify(two.metaWarnings)).toContain('bookmark \\"mail\\" kept');
    expect(JSON.stringify(two.metaWarnings)).not.toContain("other");
  });

  test.each([
    ["its folder", false],
    ["a folder of it", true],
  ])("gets no line in another table while it is in %s", (_where, deep) => {
    const text =
      '[bookmarks.work]\n"sub/c" = "https://e.test/c"\n"b" = "https://e.test/b"\n\n[bookmarks.home]\n';
    const both: RunBase = {
      tables: [
        {
          name: "work",
          folder: "W",
          meta: true as const,
          entries: [
            { path: ["sub"], kind: "folder", guid: "S" },
            { path: ["sub", "c"], kind: "bookmark", url: "https://e.test/c", guid: "C" },
            { path: ["b"], kind: "bookmark", url: "https://e.test/b", guid: "B" },
          ],
        },
        {
          name: "home",
          folder: "H",
          meta: true as const,
          entries: [
            {
              path: ["mail"],
              kind: "bookmark",
              url: U,
              guid: "M",
              meta: { owned: false, keyword: "m", tags: [] },
            },
          ],
        },
      ],
    };
    const M = bm("M", "mail", U);
    const C = bm("C", "c", "https://e.test/c");
    const B = bm("B", "b", "https://e.test/b");
    const places = dir("root________", "", [
      dir("toolbar_____", "", [
        dir("W", "work", deep ? [dir("S", "sub", [C, M]), B] : [dir("S", "sub", [C]), B, M]),
        dir("H", "home", []),
      ]),
    ]);
    // A run of write_back = "vimma" has the move to put back, and holds the bookmark where it
    // is; the runs after it no longer know of the move.
    const one = planMirror({
      tables: readBookmarks({ file: text, config: null, meta: true }).tables,
      base: both,
      places,
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      makeGuid: () => "n",
      meta: metaOf("m", U),
      putBackGuids: new Set(["M"]),
    });
    expect(one.ops).toEqual([]);
    const home = (b: RunBase) => b.tables.find((t) => t.name === "home")?.entries;
    expect(home(one.base)?.map((e) => e.guid)).toEqual(["M"]);
    const two = run(text, one.base, places, metaOf("m", U));
    expect(two.text).toBe(text);
    expect(two.plan.ops).toEqual([]);
    expect(home(two.base)).toEqual(home(one.base));
    const three = run(two.text, two.base, places, metaOf("m", U));
    expect(three.text).toBe(text);
    expect(home(three.base)).toEqual(home(one.base));
  });

  test("a removed line stays removed when its bookmark's folder is renamed in Firefox", () => {
    const text = '[bookmarks.work]\n"a/x" = "https://e.test/x"\n';
    const b = table([
      { path: ["a"], kind: "folder", guid: "A" },
      {
        path: ["a", "b"],
        kind: "bookmark",
        url: U,
        guid: "B",
        meta: { owned: false, keyword: "m", tags: [] },
      },
      { path: ["a", "x"], kind: "bookmark", url: "https://e.test/x", guid: "X" },
    ]);
    const places = tree([dir("A", "c", [bm("B", "b", U), bm("X", "x", "https://e.test/x")])]);
    const one = run(text, b, places, metaOf("m", U));
    const two = run(one.text, one.base, places, metaOf("m", U));
    expect(two.text).toBe('[bookmarks.work]\n"c/x" = "https://e.test/x"\n');
  });

  describe("a folder above it", () => {
    const N = "https://e.test/new";
    const held = () =>
      table([
        { path: ["a"], kind: "folder", guid: "A" },
        { path: ["a", "b"], kind: "bookmark", url: U, guid: "B" },
      ]);
    const text = "[bookmarks.work]\n";
    const first = () => run(text, held(), tree([dir("A", "a", [bm("B", "b", U)])]), metaOf("m", U));

    test("is written under the name the file had, when its rename was to be put back", () => {
      const one = first();
      expect(one.plan.ops).toEqual([]);
      const renamed = tree([dir("A", "other", [bm("B", "b", U)])]);
      const two = run(one.text, one.base, renamed, metaOf("m", U), ["A"]);
      expect(two.text).toBe(text);
      // A bookmark added in it later brings the folder's line back.
      const added = tree([dir("A", "other", [bm("B", "b", U), bm("N", "n", N)])]);
      const three = run(two.text, two.base, added, metaOf("m", U));
      expect(three.text).toBe(`[bookmarks.work]\n"a/n" = "${N}"\n`);
      expect(three.plan.ops).toContainEqual({ op: "update", guid: "A", title: "a" });
    });

    test("is written under that name in the run that has the rename to put back", () => {
      const one = first();
      const both = tree([dir("A", "other", [bm("B", "b", U), bm("N", "n", N)])]);
      const two = run(one.text, one.base, both, metaOf("m", U), ["A"]);
      expect(two.text).toBe(`[bookmarks.work]\n"a/n" = "${N}"\n`);
    });

    test("is written under the name Firefox gave it since", () => {
      const one = first();
      const both = tree([dir("A", "c", [bm("B", "b", U), bm("N", "n", N)])]);
      const two = run(one.text, one.base, both, metaOf("m", U));
      expect(two.text).toBe(`[bookmarks.work]\n"c/n" = "${N}"\n`);
    });

    test("keeps the file's name when its line comes back after such a rename", () => {
      const one = first();
      const renamed = tree([dir("A", "other", [bm("B", "b", U)])]);
      const two = run(one.text, one.base, renamed, metaOf("m", U), ["A"]);
      const again = `[bookmarks.work]\n"a/n" = "${N}"\n`;
      const three = run(again, two.base, renamed, metaOf("m", U));
      expect(three.text).toBe(again);
    });
  });

  test("a second bookmark of its title beside it changes nothing for it", () => {
    const text = "[bookmarks.work]\n";
    const entry: BaseEntry = { path: ["mail"], kind: "bookmark", url: U, guid: "M" };
    const one = run(text, table([entry]), tree([bm("M", "mail", U)]), metaOf("m", U));
    const renamed = tree([bm("M", "x", U)]);
    const two = run(one.text, one.base, renamed, metaOf("m", U), ["M"]);
    expect(two.text).toBe(text);
    const N = "https://e.test/new";
    const beside = tree([bm("N", "x", N), bm("M", "x", U)]);
    const three = run(two.text, two.base, beside, metaOf("m", U));
    expect(three.text).toBe(`[bookmarks.work]\n"x" = "${N}"\n`);
  });

  test("a change made to it in Firefox after that is written as one", () => {
    const text = "[bookmarks.work]\n";
    const entry: BaseEntry = { path: ["mail"], kind: "bookmark", url: U, guid: "M" };
    const one = run(text, table([entry]), tree([bm("M", "mail", U)]), metaOf("m", U));
    expect(one.text).toBe(text);
    const two = run(one.text, one.base, tree([bm("M", "post", U)]), metaOf("m", U));
    expect(two.text).toBe(`[bookmarks.work]\n"post" = "${U}"\n`);
  });
});

describe("keywords and tags turned off and on again", () => {
  test("a keyword given in Firefox while they were off is not the file's", () => {
    const entry: BaseEntry = {
      path: ["g"],
      kind: "bookmark",
      url: U,
      guid: "G",
      meta: { owned: true, keyword: "g", tags: [] },
    };
    const b = { ...table([entry]), fileKeywords: [{ keyword: "g", url: U }] };
    // Off: the line and its bookmark go, and Firefox drops the keyword with the bookmark.
    const off = run("[bookmarks.work]\n", b, tree([bm("G", "g", U)]), null);
    expect(off.base.fileKeywords).toBeUndefined();
    // On again, after the user bookmarked the page elsewhere and gave it the keyword.
    const mine = tree([], [bm("mine", "mine", U)]);
    const on = run("[bookmarks.work]\n", off.base, mine, metaOf("g", U));
    expect(on.plan.metaOps).toEqual([]);
  });
});

describe("the stored base", () => {
  test("a damaged inPlaces drops that field alone", () => {
    const entry = { path: ["mail"], kind: "bookmark", url: U, guid: "M" };
    const stored = (inPlaces: unknown) =>
      JSON.stringify({
        version: 1,
        source: "bookmarks.toml",
        tables: [{ name: "work", folder: "W", entries: [{ ...entry, inPlaces }] }],
        local: ["L"],
      });
    const whole = { url: U, name: "mail", parent: "" };
    expect(parseBase(stored(whole))?.tables[0]?.entries).toEqual([{ ...entry, inPlaces: whole }]);
    for (const bad of [null, 5, "x", [], {}, { url: U, name: "mail" }, { ...whole, parent: 1 }]) {
      const base = parseBase(stored(bad));
      expect(base?.tables[0]?.entries).toEqual([entry]);
      expect(base?.local).toEqual(["L"]);
    }
    const again = parseBase(formatBase(parseBase(stored(whole))!));
    expect(again?.tables[0]?.entries[0]?.inPlaces).toEqual(whole);
    // `held` is kept only as true: anything else reads as a merge's entry.
    const held = { ...whole, held: true };
    const kept = parseBase(formatBase(parseBase(stored(held))!));
    expect(kept?.tables[0]?.entries[0]?.inPlaces).toEqual(held);
    for (const not of [false, 1, "true"]) {
      expect(parseBase(stored({ ...whole, held: not }))?.tables[0]?.entries[0]?.inPlaces).toEqual(
        whole,
      );
    }
  });
});

describe("an item made where the file does not take it (the base's local list)", () => {
  const L = "https://e.test/local";
  const two = (work: PlacesNode[], home: PlacesNode[]) =>
    dir("root________", "", [
      dir("toolbar_____", "", [dir("W", "work", work), dir("H", "home", home)]),
    ]);
  const merge = (input: Partial<Parameters<typeof mergeOutside>[0]>) => {
    const m = mergeOutside({
      text: "[bookmarks.work]\n\n[bookmarks.home]\n",
      source: "bookmarks.toml",
      base: { tables: [] },
      places: two([], []),
      bookmarklets: "none",
      ...input,
    });
    if (!m.ok) throw new Error(m.error);
    return m;
  };
  const tables = [
    { name: "work", folder: "W", entries: [] },
    { name: "home", folder: "H", entries: [] },
  ];

  test("stays listed and kept while its table is paused", () => {
    const places = two([], [bm("L", "l", L)]);
    const local = new Set(["L"]);
    const m = merge({ base: { tables, local: ["L"] }, places, local, hold: new Set(["home"]) });
    expect(m.local).toEqual(["L"]);
    expect(m.keep).toEqual(["L"]);
    expect(m.text).toBe(null);
    // The pause over, the table's merge still knows it.
    const after = merge({ base: { tables: m.base.tables, local: m.local }, places, local });
    expect(after.text).toBe(null);
    expect(after.local).toEqual(["L"]);
  });

  test("stays listed and kept when the base has no table, and is not taken over", () => {
    const places = two([bm("L", "l", L), bm("O", "o", "https://e.test/o")], []);
    const m = merge({ base: { tables: [], local: ["L"] }, places, local: new Set(["L"]) });
    expect(m.local).toEqual(["L"]);
    const p = planMirror({
      tables: readBookmarks({ file: "[bookmarks.work]\n", config: null }).tables,
      base: m.base,
      places,
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      keep: m.keep,
      makeGuid: () => "n",
    });
    expect(p.adopt).toEqual([
      { table: "work", items: [{ names: ["o"], url: "https://e.test/o" }] },
    ]);
  });

  test("leaves the list once Places has it no more, or a normal window changed it", () => {
    const places = two([], [bm("L", "l", L)]);
    const base = { tables, local: ["L", "gone"] };
    const hold = new Set(["home"]);
    expect(merge({ base, places, local: new Set(["L", "gone"]), hold }).local).toEqual(["L"]);
    expect(merge({ base, places, local: new Set<string>(), hold }).local).toEqual([]);
  });
});

describe("keywords and tags turned off", () => {
  test("the base drops what it knew of them, and keeps what is withheld", () => {
    const entry: BaseEntry = { path: ["g"], kind: "bookmark", url: U, guid: "G" };
    const withheld = { keywords: ["w"], tags: [] };
    const base = {
      version: 1 as const,
      source: "bookmarks.toml" as const,
      tables: [
        {
          name: "work",
          folder: "W",
          meta: true as const,
          entries: [{ ...entry, meta: { owned: true, keyword: "g", tags: ["t"] } }],
        },
      ],
      fileKeywords: [{ keyword: "g", url: U }],
      withheld,
      local: ["L"],
    };
    const plain = withoutMeta(base);
    expect(plain).toEqual({
      version: 1,
      source: "bookmarks.toml",
      tables: [{ name: "work", folder: "W", entries: [entry] }],
      withheld,
      local: ["L"],
    });
    expect(withoutMeta(plain!)).toBe(null);
  });
});
