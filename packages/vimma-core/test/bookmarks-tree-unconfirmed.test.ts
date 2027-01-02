/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/bookmarks-file.md, Behaviour 12: a change to Places' tree that Places holds before
// its event has come is read as the last read showed it.
import { describe, expect, test } from "vitest";
import { noteTreeEvent, treeAsShown } from "../src/config/bookmarks-file.ts";

import type { PlacesNode, PlacesSeen } from "../src/config/bookmarks-file.ts";

/** Places' item id, which a guid change keeps: one per guid, upper and lower case alike. */
const ids = new Map<string, number>();
const idOf = (guid: string) => {
  const key = guid.toLowerCase();
  if (!ids.has(key)) ids.set(key, ids.size + 1);
  return ids.get(key) as number;
};
const bm = (guid: string, title = guid, uri = `https://${guid}.example/`): PlacesNode => ({
  guid,
  id: idOf(guid),
  typeCode: 1,
  title,
  uri,
});
const folder = (guid: string, children: PlacesNode[], title = guid): PlacesNode => ({
  guid,
  id: idOf(guid),
  typeCode: 2,
  title,
  children,
});
const root = (...children: PlacesNode[]) => folder("root", children);
/** What each guid's last events said (as the host's onChangeSeen keeps it). */
const seen = (...pairs: [string, PlacesSeen][]) => {
  const m = new Map<string, PlacesSeen>();
  for (const [g, c] of pairs) m.set(g, { ...m.get(g), ...c });
  return m;
};
/** A tree as `folder/title uri` lines, in order. */
const lines = (n: PlacesNode, at = ""): string[] =>
  (n.children ?? []).flatMap((c) =>
    c.children
      ? [`${at}${c.title}/`, ...lines(c, `${at}${c.title}/`)]
      : [`${at}${c.title} ${c.uri ?? ""}`.trim()],
  );

const SHOWN = root(folder("work", [bm("a"), bm("b"), bm("c")]), folder("docs", [bm("d")]));

describe("treeAsShown", () => {
  test("a tree with no change since the last read is the read itself", () => {
    const read = structuredClone(SHOWN);
    expect(treeAsShown(read, SHOWN, new Map())).toBe(read);
  });

  test("a new title without its event is the earlier title", () => {
    const read = root(
      folder("work", [bm("a"), bm("b", "secret"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, new Map()))).toEqual(lines(SHOWN));
  });

  test("a new title with its event is read as Places has it", () => {
    const read = root(
      folder("work", [bm("a"), bm("b", "renamed"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, seen(["b", { title: "renamed" }])))).toEqual(lines(read));
  });

  test("a new URL without its event is the earlier URL; a title event does not confirm it", () => {
    const read = root(
      folder("work", [bm("a"), bm("b", "b", "https://secret.example/"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, seen(["b", { title: "b" }])))).toEqual(lines(SHOWN));
    expect(
      lines(treeAsShown(read, SHOWN, seen(["b", { url: "https://secret.example/" }]))),
    ).toEqual(lines(read));
  });

  test("a new item without its event is left out, with what it holds", () => {
    const read = root(
      folder("work", [bm("a"), bm("n"), bm("b"), folder("f", [bm("g")]), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, new Map()))).toEqual(lines(SHOWN));
    const withEvents = treeAsShown(
      read,
      SHOWN,
      seen(
        ["n", { parent: "work", index: 1 }],
        ["f", { parent: "work", index: 3 }],
        ["g", { parent: "f", index: 0 }],
      ),
    );
    expect(lines(withEvents)).toEqual(lines(read));
  });

  test("an earlier item inside a new item left out goes back to its folder", () => {
    const read = root(
      folder("work", [bm("a"), bm("c"), folder("f", [bm("b")])]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, new Map()))).toEqual(lines(SHOWN));
  });

  test("an item moved to another folder without its event goes back, in its earlier place", () => {
    const read = root(folder("work", [bm("a"), bm("c")]), folder("docs", [bm("d"), bm("b")]));
    expect(lines(treeAsShown(read, SHOWN, new Map()))).toEqual(lines(SHOWN));
    expect(lines(treeAsShown(read, SHOWN, seen(["b", { parent: "docs", index: 1 }])))).toEqual(
      lines(read),
    );
  });

  test("a folder's items in another order, none moved by an event, are in the earlier order", () => {
    const read = root(folder("work", [bm("c"), bm("a"), bm("b")]), folder("docs", [bm("d")]));
    expect(lines(treeAsShown(read, SHOWN, seen(["a", { title: "a" }])))).toEqual(lines(SHOWN));
    expect(lines(treeAsShown(read, SHOWN, seen(["c", { parent: "work", index: 0 }])))).toEqual(
      lines(read),
    );
  });

  test("a confirmed new item keeps its place while the others go back to their order", () => {
    const read = root(
      folder("work", [bm("b"), bm("n"), bm("a"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, seen(["n", { parent: "work", index: 1 }])))).toEqual([
      "work/",
      "work/a https://a.example/",
      "work/n https://n.example/",
      "work/b https://b.example/",
      "work/c https://c.example/",
      "docs/",
      "docs/d https://d.example/",
    ]);
  });

  test("a removal with its event is the read itself", () => {
    const read = root(folder("work", [bm("a"), bm("c")]), folder("docs", [bm("d")]));
    expect(treeAsShown(read, SHOWN, seen(["b", { removed: true }]))).toBe(read);
  });

  test("only the unconfirmed change is put back among confirmed ones", () => {
    const read = root(
      folder("work", [bm("a", "A2"), bm("b", "secret"), bm("c")]),
      folder("docs", [bm("d"), bm("n")]),
    );
    expect(
      lines(
        treeAsShown(read, SHOWN, seen(["a", { title: "A2" }], ["n", { parent: "docs", index: 1 }])),
      ),
    ).toEqual([
      "work/",
      "work/A2 https://a.example/",
      "work/b https://b.example/",
      "work/c https://c.example/",
      "docs/",
      "docs/d https://d.example/",
      "docs/n https://n.example/",
    ]);
  });

  test("the read it is given is left as it was", () => {
    const read = root(folder("work", [bm("a"), bm("c")]), folder("docs", [bm("d"), bm("b", "x")]));
    const before = structuredClone(read);
    treeAsShown(read, SHOWN, new Map());
    expect(read).toEqual(before);
  });

  test("an event for an earlier value of the same field confirms nothing", () => {
    const read = root(
      folder("work", [bm("a"), bm("b", "secret"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, seen(["b", { title: "normal" }])))).toEqual(lines(SHOWN));
    const moved = root(folder("work", [bm("a"), bm("c")]), folder("docs", [bm("d"), bm("b")]));
    expect(lines(treeAsShown(moved, SHOWN, seen(["b", { parent: "work", index: 2 }])))).toEqual(
      lines(SHOWN),
    );
  });

  test("a confirmed move keeps its place while the unconfirmed order goes back", () => {
    const shown = root(folder("work", [bm("a"), bm("b"), bm("c"), bm("d")]));
    // d moved to the front with its event; then b and c swapped without one.
    const read = root(folder("work", [bm("d"), bm("a"), bm("c"), bm("b")]));
    expect(lines(treeAsShown(read, shown, seen(["d", { parent: "work", index: 0 }])))).toEqual([
      "work/",
      "work/d https://d.example/",
      "work/a https://a.example/",
      "work/b https://b.example/",
      "work/c https://c.example/",
    ]);
  });

  test("an item whose removal has no event yet is read as the last read had it", () => {
    const read = root(folder("work", [bm("a"), bm("c")]), folder("docs", [bm("d")]));
    expect(lines(treeAsShown(read, SHOWN, new Map()))).toEqual(lines(SHOWN));
  });

  test("a guid changed without its events yet reads as the last read had it", () => {
    const read = root(
      folder("work", [bm("a"), bm("B", "b", "https://b.example/"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    const out = treeAsShown(read, SHOWN, new Map());
    expect(lines(out)).toEqual(lines(SHOWN));
    expect(out.children?.[0]?.children?.map((c) => c.guid)).toEqual(["a", "b", "c"]);
  });

  test("an earlier item inside a new folder whose earlier folder is gone stays in the tree", () => {
    const shown = root(folder("t", []), folder("g", [bm("i")]));
    const read = root(folder("t", [folder("f", [bm("i")])]));
    const out = treeAsShown(read, shown, seen(["g", { removed: true }]));
    expect(lines(out)).toEqual(["t/", "t/i https://i.example/"]);
  });

  test("an item added since the last read keeps what its events said", () => {
    const shown = root(folder("x", []), folder("y", []));
    // n was added to x with its event; then moved to y and renamed without theirs.
    const read = root(folder("x", []), folder("y", [bm("n", "secret", "https://secret.example/")]));
    const added = seen(["n", { title: "n", url: "https://n.example/", parent: "x", index: 0 }]);
    expect(lines(treeAsShown(read, shown, added))).toEqual(["x/", "y/"]);
    const renamed = root(folder("x", [bm("n", "secret")]), folder("y", []));
    expect(lines(treeAsShown(renamed, shown, added))).toEqual([
      "x/",
      "x/n https://n.example/",
      "y/",
    ]);
  });

  test("a guid change with its event reads as one item", () => {
    const read = root(
      folder("work", [bm("a"), bm("B", "b", "https://b.example/"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    const out = treeAsShown(
      read,
      SHOWN,
      seen(["B", { known: true, id: idOf("b"), parent: "work" }]),
    );
    expect(out).toBe(read);
    const renamed = root(
      folder("work", [bm("a"), bm("B", "secret", "https://b.example/"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    const masked = treeAsShown(
      renamed,
      SHOWN,
      seen(["B", { known: true, id: idOf("b"), parent: "work" }]),
    );
    expect(lines(masked)).toEqual(lines(SHOWN));
    expect(masked.children?.[0]?.children?.map((c) => c.guid)).toEqual(["a", "B", "c"]);
  });

  test("a cleared title is confirmed by its event", () => {
    const untitled = bm("b");
    delete untitled.title;
    const read = root(folder("work", [bm("a"), untitled, bm("c")]), folder("docs", [bm("d")]));
    expect(treeAsShown(read, SHOWN, seen(["b", { title: "" }]))).toBe(read);
  });

  test("an earlier item inside a new folder is placed once", () => {
    const shown = root(folder("w", [bm("x")]), folder("o", []));
    const read = root(folder("w", []), folder("o", [folder("n", [bm("x")])]));
    const out = treeAsShown(read, shown, seen(["x", { parent: "n", index: 0 }]));
    expect(lines(out)).toEqual(["w/", "w/x https://x.example/", "o/"]);
  });

  test("an item moved out of a folder removed without their events goes back into it", () => {
    const shown = root(folder("A", [bm("x")]), folder("B", []));
    const read = root(folder("B", [bm("x")]));
    expect(lines(treeAsShown(read, shown, new Map()))).toEqual(lines(shown));
  });

  test("an earlier folder and its child inside a new folder go back together", () => {
    const shown = root(folder("w", [folder("s", [bm("x")])]));
    const read = root(folder("w", [folder("n", [folder("s", []), bm("x")])]));
    expect(lines(treeAsShown(read, shown, new Map()))).toEqual(lines(shown));
  });

  test("a guid change stands only for the item of its id", () => {
    // A folder removed with its event in the same folder is not taken for the renamed guid.
    const shown = root(folder("work", [bm("a"), folder("f", []), bm("b")]));
    const read = root(folder("work", [bm("a"), bm("B", "b", "https://b.example/")]));
    const out = treeAsShown(
      read,
      shown,
      seen(["f", { removed: true }], ["B", { known: true, id: idOf("b"), parent: "work" }]),
    );
    expect(out).toBe(read);
  });

  test("an item gone from an earlier folder left inside a new folder is read back in it", () => {
    const shown = root(folder("w", [folder("s", [bm("x")])]));
    // s moved into a new folder n, and x removed, without their events.
    const read = root(folder("w", [folder("n", [folder("s", [])])]));
    expect(lines(treeAsShown(read, shown, new Map()))).toEqual(lines(shown));
  });

  test("a reused item id does not bring back the removed item", () => {
    const shown = root(folder("work", [bm("a"), bm("x")]));
    const read = root(
      folder("work", [bm("a"), { ...bm("G", "y", "https://y.example/"), id: idOf("x") }]),
    );
    const out = treeAsShown(
      read,
      shown,
      seen(["x", { removed: true }], ["G", { known: true, id: idOf("x"), parent: "work" }]),
    );
    expect(lines(out)).toEqual(["work/", "work/a https://a.example/", "work/y https://y.example/"]);
  });
});

describe("noteTreeEvent", () => {
  const note = (events: Record<string, unknown>[]) => {
    const log = new Map<string, { seq: number; seen: PlacesSeen }>();
    const byId = new Map<number, string>();
    events.forEach((e, i) => noteTreeEvent(log, byId, e as never, i + 1));
    return log;
  };

  test("a guid change carries what the old guid's events said, and names no folder itself", () => {
    const log = note([
      {
        type: "bookmark-added",
        guid: "g0",
        id: 7,
        title: "Y",
        url: "https://y.example/",
        parentGuid: "w",
        index: 0,
      },
      { type: "bookmark-guid-changed", guid: "G", id: 7, parentGuid: "elsewhere" },
    ]);
    expect(log.get("G")?.seen).toEqual({
      title: "Y",
      url: "https://y.example/",
      parent: "w",
      index: 0,
      known: true,
      id: 7,
    });
    expect(log.has("g0")).toBe(false);
  });

  test("a guid change with no earlier event names only the item", () => {
    const log = note([{ type: "bookmark-guid-changed", guid: "G", id: 7, parentGuid: "w" }]);
    expect(log.get("G")?.seen).toEqual({ known: true, id: 7 });
  });

  test("a new guid's item is left out until an event names its folder, then kept with its title", () => {
    const shown = root(folder("w", []));
    const read = root(folder("w", [{ ...bm("G", "PRIVATE", "https://y.example/"), id: 7 }]));
    const log = note([
      {
        type: "bookmark-added",
        guid: "g0",
        id: 7,
        title: "Y",
        url: "https://y.example/",
        parentGuid: "w",
        index: 0,
      },
      { type: "bookmark-guid-changed", guid: "G", id: 7, parentGuid: "w" },
    ]);
    const seenNow = new Map([...log].map(([g, c]) => [g, c.seen]));
    expect(lines(treeAsShown(read, shown, seenNow))).toEqual(["w/", "w/Y https://y.example/"]);
    const only = new Map([["G", { known: true as const, id: 7 }]]);
    expect(lines(treeAsShown(read, shown, only))).toEqual(["w/"]);
  });

  test("a guid change takes nothing from a removed item whose id was reused", () => {
    const log = note([
      { type: "bookmark-removed", guid: "A", id: 5 },
      { type: "bookmark-guid-changed", guid: "D", id: 5, parentGuid: "w" },
    ]);
    expect(log.get("A")?.seen).toEqual({ removed: true });
    expect(log.get("D")?.seen).toEqual({ known: true, id: 5 });
  });
});
