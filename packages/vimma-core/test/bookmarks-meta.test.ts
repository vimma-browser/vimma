/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/bookmarks-tags-keywords.md, Delivery step 1: whose a keyword or a tag is once the file
// and Places both name it, over several runs.
import { describe, expect, test } from "vitest";
import { editBookmarks } from "../src/config/bookmarks-edit.ts";
import {
  formatBase,
  parseBase,
  parseBookmarksFile,
  planMirror,
  readBookmarks,
} from "../src/config/bookmarks-file.ts";
import { mergeOutside } from "../src/config/bookmarks-merge.ts";
import { readKeyword, readTags } from "../src/config/bookmarks-meta.ts";
import {
  type Item,
  type MergeInput,
  bm,
  edit,
  folder,
  makeGuid,
  places,
  remove,
} from "./bookmarks-merge-fixtures.ts";
import { budget, growth, LINEAR_GROWTH } from "./budget.ts";
import { Store, applyPlan, load, metaOf, plan } from "./bookmarks-meta-fixtures.ts";

import type { MirrorPlan } from "../src/config/bookmarks-file.ts";

const U = "https://a.example/";
const V = "https://b.example/";
const W = "https://c.example/";
const inWork = (...lines: string[]) => `[bookmarks.work]\n${lines.join("\n")}\n`;
const work = (...children: Item[]) => places([folder("work0000", "work", children)]);

type State = { base: MergeInput["base"]; tree: Item; store: Store };

/** One run under `write_back = "all"`: the merge, then the plan of the merged file. */
function run(text: string, from: State, more: Partial<MergeInput> = {}) {
  const m = mergeOutside({
    text,
    source: "bookmarks.toml",
    base: from.base,
    places: from.tree,
    bookmarklets: "none",
    ...more,
    meta: from.store.meta(),
  });
  if (!m.ok) throw new Error(m.error);
  const out = m.text ?? text;
  const p = plan(out, { places: from.tree, store: from.store, base: m.base });
  return { text: out, m, p, base: p.base, ...applyPlan(from.tree, from.store, p.ops, p.metaOps) };
}

/** A load of `text` after the one `from` is. */
const reload = (text: string, from: State) =>
  load(text, { places: from.tree, store: from.store, base: from.base });

/** Writes what the first run adopts. */
function adopt(text: string, p: MirrorPlan) {
  let out = text;
  for (const { table, items } of p.adoptMeta) {
    const r = editBookmarks(
      out,
      "bookmarks.toml",
      { op: "setMeta", table, items },
      { bookmarklets: "none", meta: true },
    );
    if (!r.ok) throw new Error(r.error);
    out = r.text;
  }
  return out;
}

const guids = (s: State) => new Set(s.base.tables.flatMap((t) => t.entries.map((e) => e.guid)));

describe("a keyword of a URL-string line is never another line's to take", () => {
  const TEXT = inWork(`"a" = "${U}"`, `"b" = { url = "${V}", keyword = "g" }`);
  const kept = { keyword: "g", tags: ["x"] };

  test("the first run leaves a line a string when another line names its keyword", () => {
    const store = new Store({ [U]: { keyword: "g", tags: ["x"] } });
    const one = load(TEXT, { places: work(bm("a", "a", U)), store });
    expect(one.p.metaWarnings).toEqual([
      { line: 3, message: `keyword g belongs to ${U}; not set` },
    ]);
    expect(one.p.adoptMeta).toEqual([]);
    const two = reload(adopt(TEXT, one.p), one);
    expect(two.store.at(U)).toEqual(kept);
    expect(two.store.at(V).keyword).toBeNull();
  });

  test("a later tag in Places leaves it a string too", () => {
    const store = new Store({ [U]: { keyword: "g" } });
    const one = load(TEXT, { places: work(bm("a", "a", U)), store });
    one.store.tags.set(U, ["x"]);
    const r = run(TEXT, one);
    expect(r.text).toBe(TEXT);
    expect(r.store.at(U)).toEqual(kept);
    expect(run(r.text, r).store.at(U)).toEqual(kept);
  });

  test("a taken-over folder's bookmark is written as a string", () => {
    const text = inWork(`"b" = { url = "${V}", keyword = "g" }`);
    const store = new Store({ [U]: { keyword: "g", tags: ["x"] } });
    const tree = work(bm("a", "a", U));
    const [found] = plan(text, { places: tree, store }).adopt;
    const r = editBookmarks(
      text,
      "bookmarks.toml",
      { op: "append", table: "work", items: found!.items },
      { bookmarklets: "none", meta: true },
    );
    if (!r.ok) throw new Error(r.error);
    expect(metaOf(r.text)["work:a"]).toBe("url");
    expect(load(r.text, { places: tree, store }).store.at(U)).toEqual(kept);
  });
});

describe("lines of one URL: the file's edit", () => {
  const string = `"s" = "${U}"`;
  const table = (keyword: string, tags = "") =>
    `"t" = { url = "${U}", keyword = "${keyword}"${tags} }`;

  test.each([
    ["before", (t: string) => inWork(string, t)],
    ["after", (t: string) => inWork(t, string)],
  ])("stays when a string line of the URL comes %s it", (_where, text) => {
    const one = load(text(table("g")));
    one.store.tags.set(U, ["x"]);
    const r = run(text(table("h")), one);
    expect(metaOf(r.text)).toEqual({ "work:s": "url", "work:t": { keyword: "h", tags: ["x"] } });
    expect(r.store.at(U)).toEqual({ keyword: "h", tags: ["x"] });
    expect(r.m.conflicts).toEqual([]);

    const two = load(text(table("g")));
    two.store.keywords.delete("g");
    two.store.insert("h", U);
    const q = run(text(table("g", ', tags = ["mine"]')), two);
    expect(q.store.at(U)).toEqual({ keyword: "h", tags: ["mine"] });
  });

  test("a line Places moved to another URL does not bring its old keyword there", () => {
    const text = inWork(`"a" = { url = "${U}", keyword = "g" }`, `"b" = "${V}"`);
    const one = load(text);
    // Both `a` and `b` now lead to V, whose tags are Places' change of the string line.
    const tree = edit(one.tree, (_t, find) => {
      find("work", "a").uri = V;
    });
    one.store.reassign(U, V);
    one.store.tags.set(V, ["x"]);
    const r = run(text, { ...one, tree });
    expect(r.store.at(V)).toEqual({ keyword: "g", tags: ["x"] });
  });

  test("stays when both sides changed the keyword, with a string line first", () => {
    const one = load(inWork(string, table("g")));
    one.store.insert("k", U);
    const r = run(inWork(string, table("h")), one);
    expect(r.store.at(U).keyword).toBe("h");
    expect(r.m.conflicts).toEqual([{ table: "work", path: ["t"], what: "change" }]);
  });

  test("a new table line of the URL does not put Places' change back", () => {
    const one = load(inWork(table("g")));
    one.store.tags.set(U, ["x"]);
    const text = inWork(`"new" = { url = "${U}", keyword = "g" }`, table("g"));
    expect(run(text, one).store.at(U)).toEqual({ keyword: "g", tags: ["x"] });
  });

  test("stays when Places brings another line to its URL", () => {
    const text = inWork(
      `"a" = { url = "${U}", keyword = "g", tags = ["x"] }`,
      `"b" = { url = "${V}", keyword = "h", tags = ["t"] }`,
    );
    const one = load(text);
    const tree = edit(one.tree, (_t, find) => {
      find("work", "a").uri = V;
    });
    one.store.reassign(U, V);
    const r = run(text.replace('["t"]', '["mine", "t"]'), { ...one, tree });
    expect(r.store.at(V)).toEqual({ keyword: "g", tags: ["mine", "t"] });

    // Also when nothing of that URL changed in Places.
    const plain = text.replace('keyword = "g", ', "");
    const two = load(plain);
    const moved = edit(two.tree, (_t, find) => {
      find("work", "a").uri = V;
    });
    const q = run(plain.replace('"h"', '"mine"'), { ...two, tree: moved });
    expect(q.store.at(V)).toEqual({ keyword: "mine", tags: ["t"] });
  });

  test("a line both sides changed is one conflict", () => {
    const text = inWork(`"t" = { url = "${U}", keyword = "g" }`);
    const one = load(text);
    const tree = edit(one.tree, (_t, find) => {
      find("work", "t").title = "theirs";
    });
    one.store.insert("theirs", U);
    const r = run(text.replace('"t"', '"mine"').replace('"g"', '"h"'), { ...one, tree });
    expect(r.m.conflicts).toHaveLength(1);
    expect(r.m.putBack).toHaveLength(1);
  });
});

describe("a keyword or tag given in a private window", () => {
  const TEXT = inWork(`"a" = "${U}"`);
  /** One run after U got `keyword` and `tags` in a private window. */
  const given = (text: string, keyword: string | null, tags: string[]) => {
    const one = load(text);
    one.store.tags.set(U, tags);
    if (keyword) one.store.insert(keyword, U);
    return run(text, one, { putBackGuids: guids(one) });
  };

  test("stays in Places and out of the file when others are written later", () => {
    const one = given(TEXT, "sk", ["secret"]);
    expect(one.text).toBe(TEXT);
    one.store.tags.set(U, ["normal", "secret"]);
    const two = run(one.text, one);
    expect(two.text).toBe(inWork(`"a" = { url = "${U}", tags = ["normal"] }`));
    expect(two.store.at(U)).toEqual({ keyword: "sk", tags: ["normal", "secret"] });
    // Nor when the file edits that line, or another line names the keyword.
    const text = inWork(
      `"a" = { url = "${U}", tags = ["mine"] }`,
      `"b" = { url = "${V}", keyword = "sk" }`,
    );
    const three = run(text, two);
    expect(three.text).toBe(text);
    expect(three.store.at(U)).toEqual({ keyword: "sk", tags: ["mine", "secret"] });
    expect(three.p.metaWarnings).toHaveLength(1);
    const four = run(text, three);
    expect([four.m.text, four.p.metaOps]).toEqual([null, []]);
  });

  test("is not written by a new line of its URL, nor after the bookmark went", () => {
    const one = given(TEXT, null, ["secret"]);
    const tree = edit(one.tree, (t, find) => {
      remove(t, find("work", "a"));
    });
    const two = run(one.text, { ...one, tree });
    const back = edit(two.tree, (_t, find) => {
      find("work").children?.push(bm("again", "again", U));
    });
    expect(run(two.text, { ...two, tree: back }).text).toBe(inWork(`"again" = "${U}"`));
  });

  test("is withheld until Places has it no more or the file names it", () => {
    const one = given(TEXT, "sk", ["secret"]);
    expect(one.base.withheld).toEqual({
      keywords: [{ keyword: "sk", url: U }],
      tags: [{ url: U, tags: ["secret"] }],
    });
    one.store.tags.set(U, []);
    one.store.keywords.delete("sk");
    const gone = run(one.text, one);
    expect(gone.base.withheld).toBeUndefined();
    gone.store.tags.set(U, ["secret"]);
    expect(metaOf(run(gone.text, gone).text)["work:a"]).toEqual({
      keyword: null,
      tags: ["secret"],
    });

    const two = given(TEXT, "sk", ["secret", "other"]);
    const text = inWork(`"a" = { url = "${U}", keyword = "sk", tags = ["Secret"] }`);
    const named = run(text, two);
    expect([named.text, named.p.metaOps]).toEqual([text, []]);
    expect(named.base.withheld).toEqual({ keywords: [], tags: [{ url: U, tags: ["other"] }] });
    named.store.tags.set(U, ["other"]);
    expect(metaOf(run(text, named).text)["work:a"]).toEqual({ keyword: "sk", tags: [] });
  });

  test("a withheld keyword follows its bookmark's URL, and is free once it leads elsewhere", () => {
    const moved = given(TEXT, "sk", []);
    const tree = edit(moved.tree, (_t, find) => {
      find("work", "a").uri = W;
    });
    moved.store.reassign(U, W);
    const r = run(moved.text, { ...moved, tree });
    expect(r.text).toBe(inWork(`"a" = "${W}"`));
    expect(r.base.withheld?.keywords).toEqual([{ keyword: "sk", url: W }]);
    // The file moves it back.
    const back = run(TEXT, r);
    expect(back.store.at(U).keyword).toBe("sk");
    expect(back.base.withheld?.keywords).toEqual([{ keyword: "sk", url: U }]);

    const text = inWork(`"a" = "${U}"`, `"b" = "${V}"`);
    const other = given(text, "sk", []);
    other.store.keywords.delete("sk");
    other.store.insert("sk", V);
    expect(metaOf(run(text, other).text)["work:b"]).toEqual({ keyword: "sk", tags: [] });
  });

  test("what the base knew of the URL is not withheld", () => {
    const store = new Store({ [U]: { keyword: "g", tags: ["old"] } });
    const one = load(TEXT, { places: work(bm("a", "a", U)), store });
    one.store.tags.set(U, ["old", "secret"]);
    const two = run(TEXT, one, { putBackGuids: guids(one) });
    two.store.tags.set(U, ["normal", "old", "secret"]);
    expect(metaOf(run(TEXT, two).text)["work:a"]).toEqual({
      keyword: "g",
      tags: ["normal", "old"],
    });
  });

  test("nor what the first run left beside a table line", () => {
    const store = new Store({ [U]: { tags: ["old"] } });
    const text = inWork(`"a" = { url = "${U}", tags = ["mine"] }`);
    const one = load(text, { places: work(bm("a", "a", U)), store });
    one.store.tags.set(U, ["mine", "old", "secret"]);
    const r = run(TEXT, one, { putBackGuids: guids(one) });
    expect(r.base.withheld?.tags).toEqual([{ url: U, tags: ["secret"] }]);
  });

  test("a bookmark made there brings nothing to a later line of its URL", () => {
    const one = load(TEXT);
    const tree = edit(one.tree, (_t, find) => {
      find("work").children?.push(folder("pf", "pf", [bm("private", "private", V)]));
    });
    one.store.tags.set(V, ["secret"]);
    const two = run(TEXT, { ...one, tree }, { local: new Set(["pf"]) });
    expect(two.text).toBe(TEXT);
    const next = edit(two.tree, (_t, find) => {
      find("work").children?.push(bm("public", "public", V));
    });
    const three = run(TEXT, { ...two, tree: next }, { local: new Set(["pf"]) });
    expect(metaOf(three.text)).toEqual({ "work:a": "url", "work:public": "url" });
  });

  test("another line of the URL does not write it either", () => {
    const text = inWork(`"a" = "${U}"`, `"b" = "${U}"`);
    const one = load(text);
    one.store.tags.set(U, ["secret"]);
    const [first] = one.base.tables[0]!.entries;
    const r = run(text, one, { putBackGuids: new Set([first!.guid]) });
    expect(r.text).toBe(text);
    // A table line of the URL is put back, whichever of its bookmarks the change names.
    const owned = inWork(`"a" = "${U}"`, `"b" = { url = "${U}", keyword = "g" }`);
    const two = load(owned);
    two.store.tags.set(U, ["secret"]);
    const q = run(owned, two, { putBackGuids: new Set([two.base.tables[0]!.entries[0]!.guid]) });
    expect([q.text, q.store.at(U).tags]).toEqual([owned, []]);
  });

  test("is not written once a paused table or a skipped bookmarklet runs again", () => {
    const text = inWork(`"a" = { url = "${U}", keyword = "g" }`);
    const one = load(text);
    one.store.tags.set(U, ["secret"]);
    const held = mergeOutside({
      text,
      source: "bookmarks.toml",
      base: one.base,
      places: one.tree,
      bookmarklets: "none",
      hold: new Set(["work"]),
      putBackGuids: guids(one),
      meta: one.store.meta(),
    });
    if (!held.ok) throw new Error(held.error);
    expect(run(text, { ...one, base: held.base }).text).toBe(text);

    const js = "javascript:void(0)";
    const script = inWork(`"run" = { url = "${js}", tags = ["x"] }`);
    const two = load(script, { bookmarklets: "user" });
    two.store.tags.set(js, ["secret", "x"]);
    const skipped = run(script, two, { putBackGuids: guids(two) });
    expect(run(script, skipped).text).toBe(script);
  });

  test("a run without a merge withholds it as well", () => {
    const one = load(TEXT);
    one.store.tags.set(U, ["secret"]);
    const p = plan(TEXT, {
      places: one.tree,
      store: one.store,
      base: one.base,
      putBackGuids: guids(one),
    });
    expect([p.metaOps, p.outsideMeta]).toEqual([[], []]);
    one.store.tags.set(U, ["normal", "secret"]);
    expect(metaOf(run(TEXT, { ...one, base: p.base }).text)["work:a"]).toEqual({
      keyword: null,
      tags: ["normal"],
    });
    // Also on a table line the run does not put back.
    const js = "javascript:void(0)";
    const script = inWork(`"run" = { url = "${js}", tags = ["x"] }`);
    const two = load(script, { bookmarklets: "user" });
    two.store.tags.set(js, ["secret", "x"]);
    const input = {
      places: two.tree,
      store: two.store,
      base: two.base,
      putBackGuids: guids(two),
    };
    const want = { keywords: [], tags: [{ url: js, tags: ["secret"] }] };
    expect(plan(script, input).base.withheld).toEqual(want);
    const paused = { ...input, bookmarklets: "user" as const, hold: new Set(["work"]) };
    expect(plan(script, paused).base.withheld).toEqual(want);
    expect(plan(script, { ...paused, hold: new Set() }).base.withheld).toBeUndefined();
    // The first run of a table adopts none of it.
    const first = plan(TEXT, { places: one.tree, store: one.store, putBackGuids: guids(one) });
    expect(first.adoptMeta).toEqual([]);
    const known = { ...one.base, withheld: p.base.withheld! };
    for (const t of known.tables) delete t.meta;
    const [a] = plan(TEXT, { places: one.tree, store: one.store, base: known }).adoptMeta;
    expect(a?.items[0]?.meta.tags).toEqual(["normal"]);
  });

  test("the record is kept in the base, with the feature off and while a run asks too", () => {
    const one = given(TEXT, "sk", ["secret"]);
    const stored = { version: 1 as const, source: "bookmarks.toml" as const, ...one.base };
    expect(parseBase(formatBase(stored))).toEqual(stored);
    const tag = { url: U, tags: ["x"] };
    for (const withheld of [3, {}, { keywords: [], tags: 3 }, { keywords: [3], tags: [] }]) {
      expect(
        parseBase(JSON.stringify({ ...stored, withheld })),
        JSON.stringify(withheld),
      ).toBeNull();
    }
    for (const bad of [
      { keywords: [{ keyword: "k" }], tags: [tag] },
      { keywords: [], tags: [{ url: U, tags: [3] }] },
    ]) {
      expect(parseBase(JSON.stringify({ ...stored, withheld: bad }))).toBeNull();
    }
    const input = {
      places: one.tree,
      workspaces: [],
      bookmarklets: "none" as const,
      approved: null,
      makeGuid,
      base: one.base,
    };
    const { tables } = parseBookmarksFile(TEXT);
    expect(planMirror({ ...input, tables }).base.withheld).toEqual(one.base.withheld);
    const off = mergeOutside({ ...input, text: TEXT, source: "bookmarks.toml" });
    expect(off.ok && off.base.withheld).toEqual(one.base.withheld);
    const many = inWork(
      ...Array.from({ length: 30 }, (_, i) => `"b${i}" = "https://x${i}.example/"`),
    );
    const full = load(`${TEXT}${many.split("\n").slice(1).join("\n")}`);
    const ask = plan(TEXT, {
      places: full.tree,
      store: one.store,
      base: { ...full.base, withheld: one.base.withheld! },
      approved: null,
    });
    expect(ask.ask).not.toBeNull();
    expect(ask.base.withheld).toEqual(one.base.withheld);
  });
});

describe("more tags in Places than a line holds", () => {
  test("a tag removed from the file does not bring in one that was left out", () => {
    const many = Array.from({ length: 130 }, (_, i) => `t${String(i).padStart(3, "0")}`);
    const text = inWork(`"a" = "${U}"`);
    const one = load(text, {
      places: work(bm("a", "a", U)),
      store: new Store({ [U]: { tags: many } }),
    });
    const two = reload(adopt(text, one.p), one);
    const less = adopt(text, one.p).replace('"t000", ', "");
    const three = run(less, two);
    expect(three.text).toBe(less);
    const four = run(three.text, three);
    expect(four.text).toBe(less);
    expect(four.store.at(U).tags).toEqual(many.slice(1));
  });
});

describe("the characters of keywords and tags", () => {
  test("refuses a keyword whose compatibility form or look is an address", () => {
    const dots = [
      "bank\u3002example",
      "bank\uff0eexample",
      "bank\uff61example",
      "bank\u2024example",
    ];
    for (const k of [...dots, "a\uff0fb", "a\uff1ab", "a\uff1f", "\uff03a", "\uff20g", "a\u2100"]) {
      expect(readKeyword(k), k).toHaveProperty("error");
    }
    for (const k of ["g\u2800", "\u3164g", "g\u200d"])
      expect(readKeyword(k), k).toHaveProperty("error");
    for (const k of ["g", "\u00e4", "mdn", "g@h", "\u691c\u7d22"]) {
      expect(readKeyword(k)).toEqual({ keyword: k });
    }
  });

  test("refuses a tag with an invisible character; emoji stay", () => {
    for (const c of [
      "\u00ad",
      "\u3164",
      "\u180e",
      "\u2028",
      "\u2029",
      "\u{e0001}",
      "\u{e0041}",
      "\ud800",
    ]) {
      expect(readTags([`a${c}b`]), JSON.stringify(c)).toHaveProperty("error");
    }
    for (const t of ["\u{1f469}\u200d\u{1f4bb}", "\u2764\ufe0f", "\u00e4"]) {
      expect(readTags([t])).toEqual({ tags: [t] });
    }
  });
});

describe("what the reader and the plan check", () => {
  test("config.toml's inline tables must not contradict each other either", () => {
    const config = [
      "[bookmarks.work]",
      `"a" = { url = "${U}", keyword = "g" }`,
      "[bookmarks.home]",
      `"b" = { url = "${V}", keyword = "g" }`,
      "",
    ].join("\n");
    const r = readBookmarks({ file: null, config, meta: true });
    expect(r.errors).toMatchObject([{ file: "config.toml", line: 4 }]);
  });

  test("the first run adopts nothing for a string beside a table line of its URL", () => {
    const text = inWork(`"a" = "${U}"`, `"b" = { url = "${U}" }`);
    const store = new Store({ [U]: { keyword: "g" } });
    const one = load(text, { places: work(bm("a", "a", U), bm("b", "b", U)), store });
    expect(one.p.adoptMeta).toEqual([]);
    expect(one.store.at(U).keyword).toBe("g");
    // Nor for a bookmark the run itself adds: what its URL has is another bookmark's.
    const menu = places();
    menu.children!.push(bm("elsewhere", "elsewhere", U));
    expect(load(inWork(`"a" = "${U}"`), { places: menu, store }).p.adoptMeta).toEqual([]);
  });

  test("a line's URL is matched as Places stores it", () => {
    const text = inWork(
      '"a" = "https://A.example"',
      '"b" = { url = "https://B.example", tags = ["t"] }',
    );
    const store = new Store({ [U]: { tags: ["x"] }, [V]: { tags: ["t"] } });
    const one = load(text, { places: work(bm("a", "a", U), bm("b", "b", V)), store });
    expect(adopt(text, one.p)).toContain(`"a" = { url = "https://A.example", tags = ["x"] }`);
    const r = editBookmarks(
      text,
      "bookmarks.toml",
      {
        op: "append",
        table: "work",
        items: [{ names: ["c"], url: V, meta: { keyword: "k", tags: [] } }],
      },
      { bookmarklets: "none", meta: true },
    );
    expect(r.ok && r.text).toContain(`"c" = "${V}"`);
  });

  test("a removed bookmark's keyword is free for a line in the same run", () => {
    const one = load(inWork(`"a" = { url = "${U}", keyword = "g" }`));
    const two = reload(inWork(`"b" = { url = "${V}", keyword = "g" }`), one);
    expect(two.p.metaWarnings).toEqual([]);
    expect(two.p.metaOps).toEqual([
      { op: "setKeyword", url: V, keyword: "g", table: "work", line: 2 },
    ]);
  });

  test("a tag's own entry does not count as a bookmark of its URL", () => {
    const one = load(inWork(`"a" = { url = "${U}", tags = ["x"] }`, `"b" = "${V}"`));
    const tree = structuredClone(one.tree);
    tree.children!.push(folder("tags________", "tags", [folder("tagx", "x", [bm("t", "", U)])]));
    const p = plan(inWork(`"b" = "${V}"`), { places: tree, store: one.store, base: one.base });
    expect(p.metaOps).toEqual([{ op: "untag", url: U, tags: ["x"], table: "work" }]);
  });

  test(
    "planning many tables is linear",
    () => {
      const g = growth((size) => {
        const n = Math.ceil(size / 6);
        const empty = Array.from({ length: 5 * n }, (_, i) => `[bookmarks.e${i}]`);
        const full = Array.from(
          { length: n },
          (_, i) => `[bookmarks.w${i}]\n"a" = { url = "https://x${i}.example/", tags = ["t"] }`,
        );
        const { tables } = parseBookmarksFile([...empty, ...full].join("\n"), { meta: true });
        const input = {
          tables,
          base: null,
          places: places(),
          workspaces: [],
          bookmarklets: "none" as const,
          approved: 1000,
          makeGuid,
          meta: { keywords: [], tags: new Map() },
        };
        return () => expect(planMirror(input).metaOps).toHaveLength(n);
      }, 60_000);
      expect(g.smallest, g.ratios).toBeLessThan(LINEAR_GROWTH);
    },
    budget(60_000),
  );
});
