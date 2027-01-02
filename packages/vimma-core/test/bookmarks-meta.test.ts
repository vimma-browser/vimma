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
import { pausedMeta, readKeyword, readTags } from "../src/config/bookmarks-meta.ts";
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
import { Store, applyPlan, load, metaOf, plan } from "./bookmarks-meta-fixtures.ts";
import { visits } from "./visits.ts";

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
  const p = plan(out, {
    places: from.tree,
    store: from.store,
    base: m.base,
    keep: m.keep,
    ...(more.hold ? { hold: more.hold } : {}),
    ...(more.putBackGuids ? { putBackGuids: more.putBackGuids } : {}),
  });
  return { text: out, m, p, ...applyPlan(from.tree, from.store, p) };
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
    // In the file: Places keeps the keyword given in Firefox (Behaviour 6).
    expect(metaOf(r.text)["work:t"]).toEqual({ keyword: "h", tags: [] });
    expect(r.store.at(U).keyword).toBe("k");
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
    expect(one.base.withheld).toEqual({ keywords: ["sk"], tags: [{ url: U, tags: ["secret"] }] });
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

  test("a withheld keyword follows its bookmark's URL, and stays withheld where it leads", () => {
    const moved = given(TEXT, "sk", []);
    const tree = edit(moved.tree, (_t, find) => {
      find("work", "a").uri = W;
    });
    moved.store.reassign(U, W);
    const r = run(moved.text, { ...moved, tree });
    expect(r.text).toBe(inWork(`"a" = "${W}"`));
    expect(r.base.withheld?.keywords).toEqual(["sk"]);
    // The file's line leads back: the keyword is not the file's to take along.
    const back = run(TEXT, r);
    expect(back.p.ownKeywords).toEqual([]);
    expect(back.store.at(W).keyword).toBe("sk");
    expect(back.base.withheld?.keywords).toEqual(["sk"]);

    const text = inWork(`"a" = "${U}"`, `"b" = "${V}"`);
    const other = given(text, "sk", []);
    other.store.keywords.delete("sk");
    other.store.insert("sk", V);
    expect(metaOf(run(text, other).text)["work:b"]).toBe("url");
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
    // Beside a table line of the URL it stays too, whichever of its bookmarks the change names.
    const owned = inWork(`"a" = "${U}"`, `"b" = { url = "${U}", keyword = "g" }`);
    const two = load(owned);
    two.store.tags.set(U, ["secret"]);
    const q = run(owned, two, { putBackGuids: new Set([two.base.tables[0]!.entries[0]!.guid]) });
    expect([q.text, q.store.at(U).tags]).toEqual([owned, ["secret"]]);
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
    expect(plan(script, { ...paused, hold: new Set() }).base.withheld).toEqual(want);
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
      { keywords: [{ keyword: "k", url: U }], tags: [tag] },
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

describe("what a private window gave, over later changes", () => {
  const TEXT = inWork(`"a" = "${U}"`);
  const only = (...guids: string[]) => ({ putBackGuids: new Set(guids) });
  const guidOf = (s: State, name: string) =>
    s.base.tables.flatMap((t) => t.entries).find((e) => e.path.join("/") === name)!.guid;

  /** The Library's URL field (PlacesTransactions.EditUrl): the tags go to the new URL too. */
  const retarget = (s: State, name: string, to: string): State => {
    let from = "";
    const tree = edit(s.tree, (_t, find) => {
      const n = find("work", name);
      from = n.uri as string;
      n.uri = to;
    });
    const store = s.store.clone();
    store.reassign(from, to);
    const moved = store.tags.get(from) ?? [];
    store.tags.set(to, [...new Set([...(store.tags.get(to) ?? []), ...moved])]);
    if (!JSON.stringify(tree).includes(`"uri":"${from}"`)) store.tags.delete(from);
    return { ...s, tree, store };
  };
  /** A bookmark made in a private window, in the folder of `work`. */
  const madePrivately = (s: State, url: string): State => ({
    ...s,
    tree: edit(s.tree, (_t, find) => {
      find("work").children?.push(bm("private", "private", url));
    }),
    store: s.store.clone(),
  });

  test("a tag that follows its bookmark's new URL in the Library stays out of the file", () => {
    const text = inWork(`"a" = "${U}"`, `"c" = "${W}"`);
    const one = load(text);
    one.store.tags.set(U, ["secret"]);
    const two = run(text, one, only(guidOf(one, "a")));
    expect(two.text).toBe(text);
    const three = run(two.text, retarget(two, "a", W));
    expect(three.text).toBe(inWork(`"a" = "${W}"`, `"c" = "${W}"`));
    three.store.tags.set(W, ["normal", "secret"]);
    const four = run(three.text, three);
    const normal = { keyword: null, tags: ["normal"] };
    expect(metaOf(four.text)).toEqual({ "work:a": normal, "work:c": normal });
    expect(four.store.at(W).tags).toEqual(["normal", "secret"]);
    expect(four.base.withheld).toEqual({ keywords: [], tags: [{ url: W, tags: ["secret"] }] });
  });

  test("nor does a table line of the new URL get it, while its table is paused or after", () => {
    const text = `${inWork(`"a" = "${U}"`)}\n[bookmarks.home]\n"c" = { url = "${W}", tags = ["x"] }\n`;
    const one = load(text);
    one.store.tags.set(U, ["secret"]);
    const two = run(text, one, only(guidOf(one, "a")));
    const paused = run(two.text, retarget(two, "a", W), { hold: new Set(["home"]) });
    const after = run(paused.text, paused);
    expect(after.text).toBe(text.replace(U, W));
    expect(after.store.at(W).tags).toEqual(["secret", "x"]);
    expect(run(after.text, after).p.metaOps).toEqual([]);
  });

  test("a keyword taken from another URL there is withheld where it went", () => {
    const text = inWork(`"a" = "${U}"`, `"b" = "${V}"`);
    const one = load(text, {
      places: work(bm("a", "a", U), bm("b", "b", V)),
      store: new Store({ [U]: { keyword: "g" } }),
    });
    one.store.keywords.delete("g");
    one.store.insert("g", V);
    const two = run(text, one, only("a", "b"));
    expect(two.text).toBe(text);
    expect(two.base.withheld).toEqual({ keywords: ["g"], tags: [] });
    two.store.tags.set(V, ["normal"]);
    const three = run(two.text, two);
    expect(metaOf(three.text)["work:b"]).toEqual({ keyword: null, tags: ["normal"] });
    // A normal window that gives the same word to another bookmark does not free it: Places
    // moves a keyword in the same way when a bookmark gets a new URL.
    three.store.keywords.delete("g");
    three.store.insert("g", U);
    const four = run(three.text, three);
    expect(metaOf(four.text)["work:a"]).toBe("url");
    // Naming it in the file does.
    const named = four.text.replace(`"${U}"`, `{ url = "${U}", keyword = "g" }`);
    const five = run(named, four);
    expect([five.text, five.base.withheld]).toEqual([named, undefined]);
  });

  test("a bookmark made there keeps its keyword and tags out of a line it moves to", () => {
    const text = inWork(`"c" = { url = "${W}", tags = ["x"] }`);
    const one = madePrivately(load(text), U);
    one.store.insert("sec2", U);
    one.store.tags.set(U, ["secret"]);
    const two = run(text, one, { local: new Set(["private"]) });
    expect([two.text, two.m.local]).toEqual([text, ["private"]]);
    // A normal window's edit of its URL takes it off the private list, so it is written.
    const three = run(two.text, retarget(two, "private", W));
    expect(metaOf(three.text)).toEqual({
      "work:c": { keyword: null, tags: ["x"] },
      "work:private": "url",
    });
    expect(three.store.at(W)).toEqual({ keyword: "sec2", tags: ["secret", "x"] });
    const four = run(three.text, three);
    expect([four.text, four.p.metaOps]).toEqual([three.text, []]);
  });

  test("a normal window's tag beside a bookmark made there is written", () => {
    const one = madePrivately(load(TEXT), U);
    const local = new Set(["private"]);
    const two = run(TEXT, one, { local });
    expect(two.m.local).toEqual(["private"]);
    two.store.tags.set(U, ["news"]);
    const stored = { ...two, base: { ...two.base, local: two.m.local } };
    const three = run(two.text, stored, { local });
    expect(metaOf(three.text)["work:a"]).toEqual({ keyword: null, tags: ["news"] });
    // A base that does not say which bookmarks were listed before counts each as new.
    expect(run(two.text, two, { local }).text).toBe(TEXT);
  });

  test("a normal change in the same burst is withheld with it", () => {
    const one = load(TEXT);
    one.store.tags.set(U, ["normal", "secret"]);
    const two = run(TEXT, one, only(guidOf(one, "a")));
    expect(two.text).toBe(TEXT);
    expect(two.base.withheld?.tags).toEqual([{ url: U, tags: ["normal", "secret"] }]);
  });

  test("a tag of the same name that another URL gets meanwhile is withheld too", () => {
    const text = inWork(`"a" = "${U}"`, `"b" = "${V}"`, `"c" = "${W}"`);
    const one = load(text, {
      places: work(bm("a", "a", U), bm("b", "b", V), bm("c", "c", W)),
      store: new Store({ [W]: { tags: ["shared"] } }),
    });
    const kept = run(adopt(text, one.p), one);
    expect(metaOf(kept.text)["work:c"]).toEqual({ keyword: null, tags: ["shared"] });
    kept.store.tags.set(U, ["shared"]);
    const two = run(kept.text, kept, only("a"));
    // Places copies a URL's tags when a bookmark gets a new URL, and a run cannot tell that from
    // a normal window that gives the same tag: neither is written.
    two.store.tags.set(V, ["other", "shared"]);
    const three = run(two.text, two);
    expect(metaOf(three.text)).toEqual({
      "work:a": "url",
      "work:b": { keyword: null, tags: ["other"] },
      "work:c": { keyword: null, tags: ["shared"] },
    });
    expect(three.base.withheld?.tags).toEqual([
      { url: U, tags: ["shared"] },
      { url: V, tags: ["shared"] },
    ]);
    // Once no URL withholds the name, it is written again.
    three.store.tags.set(U, []);
    three.store.tags.set(V, ["other"]);
    const four = run(three.text, three);
    four.store.tags.set(V, ["other", "shared"]);
    expect(metaOf(run(four.text, four).text)["work:b"]).toEqual({
      keyword: null,
      tags: ["other", "shared"],
    });
  });

  test("on a table line it stays beside the line; a tag removed there is put back", () => {
    const line = `{ url = "${U}", tags = ["mine"] }`;
    const text = inWork(`"a" = ${line}`, `"b" = ${line}`);
    const one = load(text);
    one.store.tags.set(U, ["secret"]);
    // Whichever of the URL's bookmarks the change names.
    const two = run(text, one, only(guidOf(one, "a")));
    expect(two.text).toBe(text);
    expect(two.store.at(U).tags).toEqual(["mine", "secret"]);
    expect(two.m.putBack).toHaveLength(2);
    expect(run(text, two).p.metaOps).toEqual([]);
    // Without a merge too, and on a table's first run.
    const alone = load(text);
    alone.store.tags.set(U, ["mine", "secret"]);
    const p = plan(text, { ...alone, places: alone.tree, ...only(guidOf(alone, "a")) });
    expect([p.metaOps, p.base.withheld?.tags]).toEqual([[], [{ url: U, tags: ["secret"] }]]);
    const first = plan(text, {
      places: alone.tree,
      store: alone.store,
      ...only(guidOf(alone, "a")),
    });
    expect(first.base.withheld?.tags).toEqual([{ url: U, tags: ["secret"] }]);
    expect(first.base.tables[0]?.entries[0]?.meta).toEqual({
      owned: true,
      keyword: null,
      tags: ["mine"],
    });
  });

  test("a line's keyword that a private window's URL change took along stays where it went", () => {
    const text = inWork(`"a" = { url = "${U}", keyword = "g", tags = ["x"] }`);
    const one = load(text);
    const moved = retarget(one, "a", W);
    const r = run(text, moved, only(guidOf(one, "a")));
    // Places holds it for another URL than the file set it for, so it is the file's no more, and
    // putting the bookmark's URL back would take it along: the line is held. It says that a
    // keyword is in the way, not which or where: a private window put it there, and the warning
    // shows in every window.
    expect([r.text, r.base.withheld?.keywords]).toEqual([text, ["g"]]);
    expect(r.p.ops).toEqual([]);
    expect(r.p.metaWarnings).toEqual([
      {
        line: 2,
        message:
          "kept at its URL in Firefox: a keyword was set there outside the file; remove or move it in Firefox to apply this line",
      },
    ]);
    expect(JSON.stringify(r.p.metaWarnings)).not.toContain(W);
    expect(r.store.at(W).keyword).toBe("g");
    // The tag the Library copied to the other URL stays there, withheld.
    expect(r.base.withheld?.tags).toEqual([{ url: W, tags: ["x"] }]);
    expect(run(text, r).p.metaOps).toEqual([]);
    // Once the keyword is gone from there, the bookmark's URL is put back.
    const free = { ...r, store: r.store.clone() };
    free.store.keywords.delete("g");
    const back = run(text, free, only(guidOf(one, "a")));
    expect(back.p.metaWarnings).toEqual([]);
    expect(JSON.stringify(back.tree)).not.toContain(W);
    expect(back.store.at(U)).toEqual({ keyword: "g", tags: ["x"] });
  });

  test("what a paused table's base knew of a URL counts only while Places has it", () => {
    const store = new Store({ [U]: { keyword: "g", tags: ["old"] } });
    const one = load(TEXT, { places: work(bm("a", "a", U)), store });
    expect(one.base.tables[0]?.entries[0]?.meta).toEqual({
      owned: false,
      keyword: "g",
      tags: ["old"],
    });
    // Removed in a normal window while the table is paused, then given again in a private one.
    one.store.tags.set(U, []);
    one.store.keywords.delete("g");
    const hold = new Set(["work"]);
    const paused = plan(TEXT, { ...one, places: one.tree, hold });
    expect(paused.base.tables[0]?.entries[0]?.meta).toBeUndefined();
    const merged = mergeOutside({
      text: TEXT,
      source: "bookmarks.toml",
      base: one.base,
      places: one.tree,
      bookmarklets: "none",
      hold,
      meta: one.store.meta(),
    });
    expect(merged.ok && merged.base.tables[0]?.entries[0]?.meta).toBeUndefined();
    one.store.tags.set(U, ["old"]);
    one.store.insert("g", U);
    const two = run(TEXT, { ...one, base: paused.base }, only("a"));
    two.store.tags.set(U, ["normal", "old"]);
    expect(metaOf(run(two.text, two).text)["work:a"]).toEqual({ keyword: null, tags: ["normal"] });
  });

  test("nor what a paused table line's bookmark had beside the line", () => {
    const text = inWork(`"a" = { url = "${U}", tags = ["mine"] }`);
    const store = new Store({ [U]: { keyword: "g", tags: ["old"] } });
    const one = load(text, { places: work(bm("a", "a", U)), store });
    const own = { owned: true, keyword: null, tags: ["mine"] };
    expect(one.base.tables[0]?.entries[0]?.meta).toEqual({
      ...own,
      places: { keyword: "g", tags: ["mine", "old"] },
    });
    one.store.tags.set(U, ["mine"]);
    one.store.keywords.delete("g");
    const hold = new Set(["work"]);
    const paused = plan(text, { ...one, places: one.tree, hold });
    expect(paused.base.tables[0]?.entries[0]?.meta).toEqual(own);
    one.store.tags.set(U, ["mine", "old"]);
    one.store.insert("g", U);
    const two = plan(text, { ...one, places: one.tree, base: paused.base, hold, ...only("a") });
    expect(two.base.withheld).toEqual({ keywords: ["g"], tags: [{ url: U, tags: ["old"] }] });
    // Only part of it left: the rest is still what the first run found.
    const part = load(text, { places: work(bm("a", "a", U)), store: store.clone() });
    part.store.keywords.delete("g");
    const less = plan(text, { ...part, places: part.tree, hold });
    expect(less.base.tables[0]?.entries[0]?.meta).toEqual({
      ...own,
      places: { keyword: null, tags: ["mine", "old"] },
    });
  });

  test("nor does a run that asks keep what Places has no more", () => {
    const many = Array.from({ length: 30 }, (_, i) => `"b${i}" = "https://x${i}.example/"`);
    const full = load(inWork(`"a" = "${U}"`, ...many), {
      places: work(bm("a", "a", U)),
      store: new Store({ [U]: { tags: ["old"] } }),
    });
    full.store.tags.set(U, []);
    const ask = plan(TEXT, { ...full, places: full.tree, approved: null });
    expect(ask.ask).not.toBeNull();
    expect(ask.base.tables[0]?.entries.find((e) => e.url === U)?.meta).toBeUndefined();
  });

  test("a keyword with POST data is not withheld, nor one Places has no more", () => {
    const one = load(TEXT);
    one.store.keywords.set("form", { url: U, postData: "q=%s" });
    const record = { keywords: ["form", "gone"], tags: [{ url: V, tags: ["gone"] }] };
    const p = plan(TEXT, { ...one, places: one.tree, base: { ...one.base, withheld: record } });
    expect(p.base.withheld).toBeUndefined();
    const touched = plan(TEXT, { ...one, places: one.tree, ...only(guidOf(one, "a")) });
    expect(touched.base.withheld).toBeUndefined();
  });

  // Counted, not timed (visits.ts): growth() built and planned 60,000 lines for each of its runs,
  // and with the suite sharing the machine took over 120 s. A step that scans the URL's lines or
  // tags for each line takes 64 times the steps for eight times the lines.
  test("a private change of a URL with many lines and tags plans in linear time", () => {
    const tags = Array.from({ length: 50 }, (_, i) => `t${i}`);
    const steps = (n: number) => {
      // Keys of one length, so that a line's own work is the same at either size.
      const key = (i: number) => `a${String(i).padStart(5, "0")}`;
      const text = inWork(...Array.from({ length: n }, (_, i) => `"${key(i)}" = "${U}"`));
      const store = new Store({ [U]: { tags } });
      const first = plan(text, { places: places(), store, approved: 1e6 });
      const tree = applyPlan(places(), store, first).tree;
      const [entry] = first.base.tables[0]!.entries;
      store.tags.get(U)?.push("secret");
      const input = { places: tree, store, base: first.base, ...only(entry!.guid) };
      let planned: ReturnType<typeof plan> | undefined;
      const count = visits(() => (planned = plan(text, input)));
      expect(planned?.base.withheld?.tags[0]?.tags).toEqual(["secret"]);
      return count;
    };
    const small = steps(1000);
    expect(small).toBeGreaterThan(1000);
    expect(steps(8000)).toBeLessThanOrEqual(8 * small);
  });
});

describe("more tags in Places than a line holds", () => {
  const many = Array.from({ length: 130 }, (_, i) => `t${String(i).padStart(3, "0")}`);
  const text = inWork(`"a" = "${U}"`);
  const start = () =>
    load(text, { places: work(bm("a", "a", U)), store: new Store({ [U]: { tags: many } }) });

  test("the line gets the first 100, and the bookmark is brought to its line", () => {
    const one = start();
    const written = adopt(text, one.p);
    expect((metaOf(written)["work:a"] as { tags: string[] }).tags).toEqual(many.slice(0, 100));
    // The first run removes none; the line then owns the bookmark's tags.
    expect(one.store.at(U).tags).toHaveLength(130);
    const two = reload(written, one);
    expect(two.store.at(U).tags).toEqual(many.slice(0, 100));
    expect(two.base.withheld).toBeUndefined();
    // A tag removed from the file brings in none that was left out.
    const less = written.replace('"t000", ', "");
    const three = run(less, two);
    expect([three.text, three.store.at(U).tags]).toEqual([less, many.slice(1, 100)]);
  });

  test("tags a normal window adds to a line are cut the same way, and written once there is room", () => {
    const one = load(text);
    one.store.tags.set(U, [...many]);
    const two = run(text, one);
    expect((metaOf(two.text)["work:a"] as { tags: string[] }).tags).toEqual(many.slice(0, 100));
    expect(two.store.at(U).tags).toEqual(many.slice(0, 100));
    expect(run(two.text, two).p.metaOps).toEqual([]);
    two.store.tags.set(U, many.slice(60));
    const three = run(two.text, two);
    expect((metaOf(three.text)["work:a"] as { tags: string[] }).tags).toEqual(many.slice(60));
    expect(three.store.at(U).tags).toEqual(many.slice(60));
  });

  test("a new bookmark's line and a taken-over folder's lines hold 100 as well", () => {
    const one = load(text);
    const tree = edit(one.tree, (_t, find) => {
      find("work").children?.push(bm("new", "new", V));
    });
    one.store.tags.set(V, [...many]);
    const two = run(text, { ...one, tree });
    expect((metaOf(two.text)["work:new"] as { tags: string[] }).tags).toEqual(many.slice(0, 100));

    const p = plan("[bookmarks.work]\n", {
      places: work(bm("a", "a", U)),
      store: new Store({ [U]: { tags: many } }),
      workspaces: [{ name: "work", folder: "work0000" }],
    });
    expect(p.adopt[0]?.items[0]?.meta?.tags).toEqual(many.slice(0, 100));
  });

  test("a table line that is put back loses them all", () => {
    const owned = inWork(`"a" = { url = "${U}", tags = ["x"] }`);
    const one = load(owned);
    one.store.tags.set(U, ["x", ...many]);
    const p = plan(owned, { ...one, places: one.tree });
    const after = applyPlan(one.tree, one.store, p);
    expect(after.store.at(U).tags).toEqual(["x"]);
    const again = plan(owned, { places: after.tree, store: after.store, base: after.base });
    expect([again.metaOps, again.base.withheld]).toEqual([[], undefined]);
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
    // The compatibility form is held to the other rules too: white space and the length.
    for (const k of ["\u00a8g", "g\u037a", "\ufdfa", "\u3300".repeat(20)]) {
      expect(readKeyword(k), k).toHaveProperty("error");
    }
    expect(readKeyword("\u3300".repeat(16))).toEqual({ keyword: "\u3300".repeat(16) });
    expect(readKeyword("\u3300".repeat(17))).toEqual({
      error: "keyword: longer than 64 characters",
    });
    expect(readKeyword("g\u037a")).toEqual({
      error: "keyword: no white space, since it is typed as one word",
    });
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
    // The run removes it itself before the bookmark goes, so that Firefox finds none to drop.
    expect(two.p.metaOps).toEqual([
      { op: "removeKeyword", url: U, keyword: "g", table: "work" },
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

  // Counted, not timed (visits.ts, #2823): by the clock this linear planner read 12 to 14 at
  // 60,000 tables on an idle machine, as its Sets and Maps of that many keys slow every step, and
  // so failed Stryker's dry run. Five tables without lines to each with one make tables far more
  // than lines, so a step that scans the tables for each line or table costs 64 times the work for
  // eight times the tables. Linear code takes at most eight times: its fixed cost does not grow.
  test("planning many tables is linear", () => {
    const work = (size: number) => {
      const n = size / 6;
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
      let planned: MirrorPlan | undefined;
      const steps = visits(() => (planned = planMirror(input)));
      expect(planned?.metaOps).toHaveLength(n);
      return steps;
    };
    const small = work(1500);
    expect(small).toBeGreaterThan(1500);
    expect(work(12_000)).toBeLessThanOrEqual(8 * small);
  });
});

describe("write-back of a keyword that stands in place of the line's own", () => {
  // Behaviour 6: a keyword the user set in Firefox stays beside a line that names another; once
  // it is removed or given to another bookmark there, the line's own is set. Under "all" that
  // change is not written into the line (Behaviour 13).
  const store = () => new Store({ [U]: { keyword: "m" } });
  const TEXT = inWork(`"mail" = { url = "${U}", keyword = "new" }`);

  test("removed in Firefox, it frees the URL for the line's keyword", () => {
    const one = load(TEXT, { places: work(bm("a", "mail", U)), store: store() });
    expect(one.store.at(U).keyword).toBe("m");
    one.store.keywords.delete("m");
    const r = run(TEXT, one);
    expect(r.text).toBe(TEXT);
    expect(r.store.at(U).keyword).toBe("new");
  });

  test("replaced in Firefox by another of the user's, the line keeps its own", () => {
    const one = load(TEXT, { places: work(bm("a", "mail", U)), store: store() });
    one.store.keywords.delete("m");
    one.store.insert("h", U);
    const r = run(TEXT, one);
    expect(r.text).toBe(TEXT);
    expect(r.store.at(U).keyword).toBe("h");
    expect(r.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `keyword new not set: ${U} keeps h, set outside the file; remove it in Firefox to use new`,
      },
    ]);
  });

  test("a line that names none takes the user's new one, as any keyword given in Firefox", () => {
    const text = inWork(`"mail" = { url = "${U}", tags = ["t"] }`);
    const one = load(text, { places: work(bm("a", "mail", U)), store: store() });
    one.store.keywords.delete("m");
    one.store.insert("h", U);
    expect(run(text, one).text).toBe(
      inWork(`"mail" = { url = "${U}", keyword = "h", tags = ["t"] }`),
    );
  });
});

describe("a private window's new URL for a bookmark", () => {
  // Firefox moves every keyword of the old URL with the bookmark (keywords.reassign): what the
  // old URL lost that way is a private window's change too, and is not written (Behaviour 16).
  test("takes no keyword from the lines of the URL it left", () => {
    const TEXT = inWork(
      `"a1" = { url = "${U}", keyword = "m" }`,
      `"a2" = { url = "${U}", keyword = "m" }`,
    );
    const one = load(TEXT, { places: work(bm("a1", "a1", U), bm("a2", "a2", U)) });
    expect(one.store.at(U).keyword).toBe("m");
    const tree = structuredClone(one.tree);
    const a1 = tree.children![1]!.children![0]!.children![0]!;
    a1.uri = V;
    one.store.reassign(new URL(U).href, new URL(V).href);
    const r = run(TEXT, { ...one, tree }, { putBackGuids: new Set(["a1"]) });
    expect(r.text).toBe(TEXT);
    expect(r.text).not.toContain(V);
  });
});

describe("a line the file removed, under write_back = all", () => {
  const TEXT = inWork(`"mail" = "${U}"`, `"x" = "${V}"`);
  const REMOVED = inWork(`"x" = "${V}"`);

  test("whose bookmark a keyword set in Firefox holds is removed once the keyword is gone", () => {
    const one = load(TEXT, { places: work(bm("a", "mail", U), bm("x", "x", V)) });
    one.store.insert("m", new URL(U).href);
    const two = run(TEXT, one);
    expect(two.text).toBe(inWork(`"mail" = { url = "${U}", keyword = "m" }`, `"x" = "${V}"`));
    const three = run(REMOVED, two);
    expect(three.text).toBe(REMOVED);
    expect(three.p.metaWarnings.map((w) => w.message)).toEqual([
      `bookmark "mail" kept: keyword m was set at ${U} outside the file; remove or move it in Firefox to remove the bookmark`,
    ]);
    // Removed in Firefox: no change of the bookmark's, which the file had removed.
    three.store.keywords.delete("m");
    const four = run(three.text, three);
    expect(four.text).toBe(REMOVED);
    expect(four.p.ops).toContainEqual(expect.objectContaining({ op: "remove", guid: "a" }));
  });

  test("whose keyword Firefox lost is removed: losing it is no change that keeps the line", () => {
    const text = inWork(`"mail" = { url = "${U}", keyword = "m" }`, `"x" = "${V}"`);
    const one = load(text, { places: work(bm("a", "mail", U), bm("x", "x", V)) });
    one.store.keywords.delete("m");
    const two = run(REMOVED, one);
    expect(two.text).toBe(REMOVED);
    expect(two.p.ops).toContainEqual(expect.objectContaining({ op: "remove", guid: "a" }));
  });

  test("whose URL got a keyword or tag in Firefox meanwhile stays removed", () => {
    // A run cannot tell that keyword from one given while it applied the removal.
    const one = load(TEXT, { places: work(bm("a", "mail", U), bm("x", "x", V)) });
    one.store.insert("m", new URL(U).href);
    const two = run(REMOVED, one);
    expect(two.text).toBe(REMOVED);
    expect(two.store.at(U).keyword).toBe("m");
    expect(two.p.metaWarnings.map((w) => w.message)).toEqual([
      `bookmark "mail" kept: keyword m was set at ${U} outside the file; remove or move it in Firefox to remove the bookmark`,
    ]);
    // A tag alone holds nothing: the bookmark goes, and its tag with it.
    const three = load(TEXT, { places: work(bm("a", "mail", U), bm("x", "x", V)) });
    three.store.tags.set(new URL(U).href, ["t"]);
    const four = run(REMOVED, three);
    expect(four.text).toBe(REMOVED);
    expect(four.p.ops).toContainEqual(expect.objectContaining({ op: "remove", guid: "a" }));
  });
});

describe("a table paused by the loop guard, under write_back = all", () => {
  const twoTables = (work: string, home: string) =>
    `[bookmarks.work]\n${work}\n\n[bookmarks.home]\n"made2" = ${home}\n`;
  const hold = new Set(["home"]);

  test("does not take a tag the file gave its URL meanwhile for a change made in Firefox", () => {
    const one = load(twoTables("", `"${U}"`));
    // While home is paused, a line of work gives the same URL a tag: Firefox keeps tags by URL,
    // so home's bookmark has it too.
    const tagged = twoTables(`"n3" = { url = "${U}", tags = ["x"] }`, `"${U}"`);
    const paused = run(tagged, one, { hold });
    expect(paused.text).toBe(tagged);
    expect(paused.store.at(U).tags).toEqual(["x"]);
    // The pause ends, and the file's line owns no tag any more: nothing changed in Firefox.
    const plain = twoTables(`"n3" = "${U}"`, `"${U}"`);
    expect(run(plain, paused).text).toBe(plain);
  });

  test("still writes a tag given in Firefox to its bookmark's URL during the pause", () => {
    const one = load(twoTables("", `"${V}"`));
    one.store.tags.set(V, ["y"]);
    const tagged = twoTables(`"n3" = { url = "${U}", tags = ["x"] }`, `"${V}"`);
    const paused = run(tagged, one, { hold });
    expect(paused.text).toBe(tagged);
    const after = run(tagged, paused);
    expect(metaOf(after.text)["home:made2"]).toEqual({ keyword: null, tags: ["y"] });
  });

  test("does not take a keyword a private window removed at its URL for a normal change", () => {
    const text = twoTables(`"w" = "${U}"`, `{ url = "${U}", keyword = "m" }`);
    const one = load(text);
    one.store.keywords.delete("m");
    // The private window's change names the bookmarks of the URL; the mark that goes with the
    // run is work's, whose table is not paused.
    const w = one.base.tables.find((t) => t.name === "work")!.entries[0]!.guid;
    const paused = run(text, one, { hold, putBackGuids: new Set([w]) });
    expect(paused.text).toBe(text);
    const after = run(text, paused);
    expect(after.text).toBe(text);
    expect(after.store.at(U).keyword).toBe("m");
  });

  test("keeps its base, and its keyword, when the file drops it before the pause ends", () => {
    // Fuzz seed 1822623599 (#2911): a run may read the file's new text before the file's own
    // run ends the pause (a Places event queued first).
    const text = twoTables(`"w0" = "${V}"\n"w1" = "${U}"`, `{ url = "${V}", keyword = "m" }`);
    const one = load(text);
    // In Firefox, w1 gets home's URL, where home's keyword m is.
    const moved = edit(one.tree, (_t, find) => {
      find("work", "w1").uri = V;
    });
    const dropped = inWork(`"w0" = "${V}"`, `"w1" = "${U}"`);
    const paused = plan(dropped, { places: moved, store: one.store, base: one.base, hold });
    expect(paused.base.tables.map((t) => t.name)).toEqual(["work", "home"]);
    const after = applyPlan(moved, one.store, paused);
    // The closing compare, from the base the run stores, plans what the run did: nothing.
    const closing = plan(dropped, {
      places: after.tree,
      store: after.store,
      base: after.base,
      hold,
    });
    expect({ ops: closing.ops, metaOps: closing.metaOps }).toEqual({ ops: [], metaOps: [] });
    expect(after.store.at(V).keyword).toBe("m");
  });
});

describe("pausedMeta: what a paused table's entry knows after a run", () => {
  const none = { keyword: null, tags: [] as string[] };
  const tagged = (...tags: string[]) => ({ keyword: null, tags });

  test("is the entry itself when the run changed nothing at the URL", () => {
    const was = { owned: false, keyword: null, tags: ["a"] };
    expect(pausedMeta(was, tagged("y"), tagged("y"), false)).toBe(was);
  });

  test("takes the run's tags in and keeps a tag given in Firefox a change", () => {
    // Firefox gave y since the entry was stored; the run then added x.
    expect(pausedMeta(undefined, tagged("y"), tagged("x", "y"), false)).toEqual({
      owned: false,
      ...tagged("x"),
    });
    // The run removed b; a, which Firefox removed, stays known, so its loss is a change.
    const was = { owned: false, keyword: null, tags: ["a", "b"] };
    expect(pausedMeta(was, tagged("b"), none, false)).toEqual({ owned: false, ...tagged("a") });
  });

  test("takes the run's keyword in, unless Firefox changed the keyword first", () => {
    const own = { owned: true, keyword: "m", tags: [] as string[] };
    expect(pausedMeta(own, { keyword: "m", tags: [] }, none, false)).toEqual({
      ...own,
      places: none,
    });
    const known = { owned: false, keyword: "k", tags: [] as string[] };
    expect(pausedMeta(known, none, { keyword: "g", tags: [] }, false)).toEqual(known);
  });

  test("takes all Places holds at a URL a private window changed", () => {
    const own = { owned: true, keyword: "m", tags: [] as string[] };
    expect(pausedMeta(own, tagged("y"), tagged("y"), true)).toEqual({
      ...own,
      places: tagged("y"),
    });
  });
});
