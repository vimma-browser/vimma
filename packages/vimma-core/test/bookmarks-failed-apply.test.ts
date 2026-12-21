/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A run whose apply fails, or that Firefox's quit cuts short, stores a base that says what Places
// holds, not what the run meant to write (bookmarks-merge.ts, the next base): the run after it
// then reads the file's change as still the file's, and writes nothing over the user's lines.
import { describe, expect, test } from "vitest";
import { parseBookmarksFile, planMirror } from "../src/config/bookmarks-file.ts";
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
