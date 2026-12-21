/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A run whose apply fails, or that Firefox's quit cuts short, stores a base that says what Places
// holds, not what the run meant to write (bookmarks-merge.ts, the next base): the run after it
// then reads the file's change as still the file's, and writes nothing over the user's lines.
// The base says it beside each line (`inPlaces`), where the plan does not read it: a run that does
// not stop plans from the file's paths and URLs, as it does without a merge.
import { describe, expect, test } from "vitest";
import {
  formatBase,
  parseBase,
  parseBookmarksFile,
  planMirror,
} from "../src/config/bookmarks-file.ts";
import { mergeOutside } from "../src/config/bookmarks-merge.ts";
import { bm, folder, makeGuid, places } from "./bookmarks-merge-fixtures.ts";
import { type Step, World, play } from "./fuzz/bookmarks-keywords-model.ts";

const MAIL = "https://a.example/";
const work = (...lines: string[]) => `[bookmarks.work]\n${lines.join("\n")}\n`;
const home = (...lines: string[]) => `[bookmarks.home]\n${lines.join("\n")}\n`;
const x = `"x" = "https://c.example/"`;

/** The base of a first run over one bookmark that the file and Places agree on. */
function agreed(text: string, tree: ReturnType<typeof places>) {
  const p = planMirror({
    tables: parseBookmarksFile(text).tables,
    base: null,
    places: tree,
    workspaces: [],
    bookmarklets: "none",
    approved: 1_000_000,
    makeGuid,
  });
  expect(p.ops).toEqual([]);
  return p.base;
}

const merged = (input: Omit<Parameters<typeof mergeOutside>[0], "source" | "bookmarklets">) => {
  const m = mergeOutside({ ...input, source: "bookmarks.toml", bookmarklets: "none" });
  if (!m.ok) throw new Error(m.error);
  return m;
};

describe('write_back = "all": the base of a merge whose run did not write', () => {
  const tree = places([folder("work00000000", "work", [bm("mail00000000", "mail", MAIL)])]);

  test("a line renamed in the file is not renamed back", () => {
    const base = agreed(work(`"mail" = "${MAIL}"`), tree);
    const text = work(`"post" = "${MAIL}"`);
    const one = merged({ text, base, places: tree });
    expect(one.text).toBe(null);
    // The rename is not written: Places keeps "mail", and the merge's base is the stored one.
    const two = merged({ text, base: one.base, places: tree });
    expect(two.text).toBe(null);
    expect(two.base.tables[0]?.entries).toEqual(one.base.tables[0]?.entries);
  });

  test("a line moved into a folder in the file is not moved back", () => {
    const base = agreed(work(`"mail" = "${MAIL}"`), tree);
    const text = work(`"f/mail" = "${MAIL}"`);
    const one = merged({ text, base, places: tree });
    expect(one.text).toBe(null);
    expect(merged({ text, base: one.base, places: tree }).text).toBe(null);
  });

  test.each(["title", "url"] as const)(
    "a %s change that was being put back stays out of the file when the put-back fails",
    (what) => {
      const text = work(`"mail" = "${MAIL}"`);
      const base = agreed(text, tree);
      const changed = places([
        folder("work00000000", "work", [
          what === "title"
            ? bm("mail00000000", "other", MAIL)
            : bm("mail00000000", "mail", "https://other.example/"),
        ]),
      ]);
      const one = merged({ text, base, places: changed, putBackGuids: new Set(["mail00000000"]) });
      expect(one.text).toBe(null);
      // The run after it, also one that no longer knows which bookmark to put back.
      const two = merged({ text, base: one.base, places: changed });
      expect(two.text).toBe(null);
    },
  );
});

describe('write_back = "all": a run that does not stop plans from the file\'s lines', () => {
  const A = MAIL;
  const B = "https://b.example/";
  const C = "https://c.example/x";
  /** The merge, then the plan from the merge's base. */
  function run(start: string, text: string, tree: ReturnType<typeof places>) {
    const m = merged({ text, base: agreed(start, tree), places: tree });
    return planMirror({
      tables: parseBookmarksFile(m.text ?? text).tables,
      base: m.base,
      places: tree,
      workspaces: [],
      bookmarklets: "none",
      approved: null,
      makeGuid,
    });
  }
  const two = places([
    folder("work00000000", "work", [bm("aaaa00000000", "a", A), bm("bbbb00000000", "b", A)]),
  ]);
  const start = work(`"a" = "${A}"`, `"b" = "${A}"`);

  test("a line renamed while another line leaves its URL is renamed in place", () => {
    const p = run(start, work(`"a" = "${B}"`, `"b.a" = "${A}"`), two);
    expect(p.ops).toEqual([
      { op: "update", guid: "aaaa00000000", url: B },
      { op: "update", guid: "bbbb00000000", title: "b.a" },
    ]);
  });

  test("of a renamed line and a new line of its URL, the first is the bookmark's", () => {
    const one = places([folder("work00000000", "work", [bm("aaaa00000000", "a", A)])]);
    const p = run(work(`"a" = "${A}"`), work(`"a new" = "${A}"`, `"a.a" = "${A}"`), one);
    // The merge gives the one base entry of the URL to the first line of it (D4), and the plan
    // follows the merge's base: one rename and one new bookmark, nothing removed.
    expect(p.ops).toEqual([
      { op: "update", guid: "aaaa00000000", title: "a new" },
      expect.objectContaining({ op: "insert", title: "a.a", url: A }),
    ]);
  });

  test("the run asks about no removal the file did not make", () => {
    const tree = places([
      folder("work00000000", "work", [
        bm("x0000000000a", "a", A),
        bm("x0000000000b", "b", A),
        bm("x0000000000c", "c", A),
        bm("x0000000000r", "r", C),
        bm("x0000000000s", "s", C),
      ]),
    ]);
    const lines = ["a", "b", "c"].map((n) => `"${n}" = "${A}"`);
    const from = work(...lines, `"r" = "${C}"`, `"s" = "${C}"`);
    // The file drops two lines, renames r, and gives s another URL.
    const p = run(from, work(`"c" = "${A}"`, `"r2" = "${C}"`, `"s" = "${B}"`), tree);
    expect(p.ask).toBe(null);
  });

  test("a change being put back to a bookmark that shares its URL stays out of the file", () => {
    const renamed = places([
      folder("work00000000", "work", [bm("aaaa00000000", "other", A), bm("bbbb00000000", "b", A)]),
    ]);
    const base = agreed(start, two);
    const one = merged({
      text: start,
      base,
      places: renamed,
      putBackGuids: new Set(["aaaa00000000"]),
    });
    expect(one.text).toBe(null);
    // The put-back fails, and the run after it no longer knows which bookmark to put back.
    expect(merged({ text: start, base: one.base, places: renamed }).text).toBe(null);
  });

  test("the stored base keeps where Places had a bookmark, and drops a damaged record of it", () => {
    const base = agreed(start, two);
    const m = merged({ text: work(`"a" = "${B}"`, `"b" = "${A}"`), base, places: two });
    const stored = { version: 1 as const, source: "bookmarks.toml" as const, ...m.base };
    expect(stored.tables[0]?.entries[0]).toEqual({
      path: ["a"],
      kind: "bookmark",
      url: B,
      guid: "aaaa00000000",
      inPlaces: { url: A, name: "a", parent: "" },
    });
    expect(parseBase(formatBase(stored))).toEqual(stored);
    const damaged = structuredClone(stored) as unknown as {
      tables: { entries: { inPlaces?: unknown }[] }[];
    };
    damaged.tables[0]!.entries[0]!.inPlaces = { url: A };
    // The rest of the base is kept: the entry is then compared with Places as any other.
    const entry = { ...stored.tables[0]!.entries[0]! };
    delete entry.inPlaces;
    const read = parseBase(JSON.stringify(damaged));
    expect(read?.tables[0]?.entries[0]).toEqual(entry);
    expect(read?.tables[0]?.entries.slice(1)).toEqual(stored.tables[0]?.entries.slice(1));
  });
});

describe("a run that stops, in the model of the host", () => {
  test('write_back = "all": a rename whose write fails is still the file\'s', () => {
    const w = new World(home(`"mail" = "${MAIL}"`, x));
    w.own();
    const steps: Step[] = [
      { act: { kind: "quiet" }, mode: "all", hold: -1 },
      {
        act: { kind: "text", text: home(`"post" = "${MAIL}"`, x) },
        mode: "all",
        hold: -1,
        mid: { when: "read", stop: { after: 0, how: "fail" } },
      },
      { act: { kind: "quiet" }, mode: "all", hold: -1 },
    ];
    expect(play(w, steps)).toBe(true);
    expect(w.text).toBe(home(`"post" = "${MAIL}"`, x));
    expect(w.at(MAIL).map((n) => n.title)).toEqual(["post"]);
  });

  test.each(["vimma", "all"] as const)(
    'write_back = "%s": a removal held at the write stays the file\'s under "all"',
    (mode) => {
      const w = new World(home(`"mail" = "${MAIL}"`, x));
      w.own();
      const steps: Step[] = [
        { act: { kind: "quiet" }, mode, hold: -1 },
        {
          act: { kind: "text", text: home(x) },
          mode,
          hold: -1,
          mid: { when: "read", act: { kind: "keyword", url: MAIL, word: "m" } },
        },
        { act: { kind: "quiet" }, mode: "all", hold: -1 },
      ];
      expect(play(w, steps)).toBe(true);
      expect(w.at(MAIL)).toHaveLength(1);
      expect(w.text).toBe(home(x));
    },
  );
});
