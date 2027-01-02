/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/bookmarks-file.md, Behaviour 12: a change to Places' tree that Places holds before
// its event has come is read as the last read showed it.
import { describe, expect, test } from "vitest";
import { treeAsShown } from "../src/config/bookmarks-file.ts";

import type { PlacesChange, PlacesNode } from "../src/config/bookmarks-file.ts";

const bm = (guid: string, title = guid, uri = `https://${guid}.example/`): PlacesNode => ({
  guid,
  typeCode: 1,
  title,
  uri,
});
const folder = (guid: string, children: PlacesNode[], title = guid): PlacesNode => ({
  guid,
  typeCode: 2,
  title,
  children,
});
const root = (...children: PlacesNode[]) => folder("root", children);
const seen = (...pairs: [string, PlacesChange][]) => {
  const m = new Map<string, Set<PlacesChange>>();
  for (const [g, c] of pairs) m.set(g, new Set([...(m.get(g) ?? []), c]));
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
    expect(lines(treeAsShown(read, SHOWN, seen(["b", "title"])))).toEqual(lines(read));
  });

  test("a new URL without its event is the earlier URL; a title event does not confirm it", () => {
    const read = root(
      folder("work", [bm("a"), bm("b", "b", "https://secret.example/"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, seen(["b", "title"])))).toEqual(lines(SHOWN));
    expect(lines(treeAsShown(read, SHOWN, seen(["b", "url"])))).toEqual(lines(read));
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
      seen(["n", "added"], ["f", "added"], ["g", "added"]),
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
    expect(lines(treeAsShown(read, SHOWN, seen(["b", "moved"])))).toEqual(lines(read));
  });

  test("a folder's items in another order, none moved by an event, are in the earlier order", () => {
    const read = root(folder("work", [bm("c"), bm("a"), bm("b")]), folder("docs", [bm("d")]));
    expect(lines(treeAsShown(read, SHOWN, seen(["a", "title"])))).toEqual(lines(SHOWN));
    expect(lines(treeAsShown(read, SHOWN, seen(["c", "moved"])))).toEqual(lines(read));
  });

  test("a confirmed new item keeps its place while the others go back to their order", () => {
    const read = root(
      folder("work", [bm("b"), bm("n"), bm("a"), bm("c")]),
      folder("docs", [bm("d")]),
    );
    expect(lines(treeAsShown(read, SHOWN, seen(["n", "added"])))).toEqual([
      "work/",
      "work/a https://a.example/",
      "work/n https://n.example/",
      "work/b https://b.example/",
      "work/c https://c.example/",
      "docs/",
      "docs/d https://d.example/",
    ]);
  });

  test("a removal needs no event", () => {
    const read = root(folder("work", [bm("a"), bm("c")]), folder("docs", [bm("d")]));
    expect(treeAsShown(read, SHOWN, new Map())).toBe(read);
  });

  test("only the unconfirmed change is put back among confirmed ones", () => {
    const read = root(
      folder("work", [bm("a", "A2"), bm("b", "secret"), bm("c")]),
      folder("docs", [bm("d"), bm("n")]),
    );
    expect(lines(treeAsShown(read, SHOWN, seen(["a", "title"], ["n", "added"])))).toEqual([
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
});
