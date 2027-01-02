// Edges of `:bookmarkfolder` and its sets that the weekly mutation run (#1693) found unpinned: the
// length at which a refusal cuts the typed path, the spaces around it, the notice of a set with
// nothing to say, the target picker's new-workspace row, how `:bookmarkfoldertabs` splits a text
// that names no folder, the rows and the name of a set made in the bookmarks panel.
// docs/specs/bookmark-folder-open.md; the main suite is bookmark-folder.test.ts.
import { describe, test, expect } from "vitest";
import {
  BOOKMARK_FOLDER_QUOTE_MAX,
  bookmarkFolderItems,
  bookmarkFolderView,
  bookmarkSetNotice,
  bookmarkSetTargets,
  NEW_WORKSPACE_ROW,
  panelSetItems,
  panelSetName,
  splitFolderTarget,
} from "../src/ui/bookmark-folder.ts";
import { fromPlaces, PLACES_ROOTS, workspaceTree } from "../src/ui/bookmarks.ts";

import type { Folder, PlacesItem } from "../src/ui/bookmarks.ts";

const bm = (guid: string, title: string, uri: string): PlacesItem => ({
  guid,
  typeCode: 1,
  title,
  uri,
});
const folder = (guid: string, title: string, children: PlacesItem[]): PlacesItem => ({
  guid,
  typeCode: 2,
  title,
  children,
});

/** The workspace `work`: a bookmark of its own, and the folders `reading` and `reading list`. */
const places: PlacesItem = folder("root________", "", [
  folder(PLACES_ROOTS.toolbar, "toolbar", [
    folder("fw", "work", [
      bm("w0", "Work top", "https://top.example/"),
      folder("fr", "reading", [
        bm("r1", "Article one", "https://one.example/"),
        folder("fd", "deep", [bm("r2", "Deep dive", "https://deep.example/")]),
      ]),
      folder("fl", "reading list", [bm("l1", "Later", "https://later.example/")]),
    ]),
  ]),
]);
const toolbar = fromPlaces(places, "toolbar");
const work = { name: "work", tree: workspaceTree(toolbar, { id: "1", name: "work" }) };
const trees = { current: work.tree, workspaces: [work] };

describe("bookmarkFolderView: the refusal's quote", () => {
  test("a path of exactly the quote's length is repeated whole; one more is cut", () => {
    const at = "x".repeat(BOOKMARK_FOLDER_QUOTE_MAX);
    expect(bookmarkFolderView(trees, at)).toEqual({
      kind: "refuse",
      text: `bookmark folder: none at "${at}"`,
    });
    expect(bookmarkFolderView(trees, `${at}y`)).toEqual({
      kind: "refuse",
      text: `bookmark folder: none at "${at}…"`,
    });
  });

  test("the spaces around a typed path are not repeated", () => {
    expect(bookmarkFolderView(trees, "  nowhere  ")).toEqual({
      kind: "refuse",
      text: 'bookmark folder: none at "nowhere"',
    });
  });
});

describe("bookmarkSetNotice: nothing to say", () => {
  test("a set with nothing opened, already open or skipped says only that nothing opened", () => {
    expect(bookmarkSetNotice("reading", { open: [], alreadyOpen: 0, skipped: 0 })).toBe(
      "nothing to open",
    );
  });
});

describe("bookmarkSetTargets: the new-workspace row", () => {
  test("is an inactive workspace row with no count", () => {
    const [row] = bookmarkSetTargets([], "reading");
    expect(row).toMatchObject({
      kind: "workspace",
      workspaceId: NEW_WORKSPACE_ROW,
      active: false,
      countText: "",
    });
  });
});

describe("splitFolderTarget: a text that names no folder whole", () => {
  const split = (text?: string) => splitFolderTarget(trees, text);

  test("no text is the panel's root, with no target", () => {
    expect(split(undefined)).toEqual({ path: "", target: null });
  });

  test("a folder named with a space is never split at the space", () => {
    // `reading` is a folder too: split there, `list` would be the target.
    expect(split("reading list")).toEqual({ path: "reading list", target: null });
  });

  test("one word that names no folder is the path: nothing of it is a target", () => {
    expect(split("readin")).toEqual({ path: "readin", target: null });
    // Without its last character it names a folder, but a word has no target in it.
    expect(split("readingx")).toEqual({ path: "readingx", target: null });
  });

  test("only the last word can be the target", () => {
    // `reading` names a folder, but `x +` is no target: the text before `+` names none.
    expect(split("reading x +")).toEqual({ path: "reading x +", target: null });
  });
});

describe("the bookmarks panel's set: edges", () => {
  test("its rows are the folder view's rows, paths included", () => {
    const rows = panelSetItems(work.tree, ["w0", "fr"]);
    expect(rows).toEqual(bookmarkFolderItems(work.tree).filter((r) => r.bookmarkId !== "l1"));
    expect(rows.map((r) => r.path)).toEqual(["", "reading", "reading/deep"]);
  });

  test("a marked top folder holds the whole set: the workspace's own folder names it", () => {
    expect(panelSetName(work.tree, [work.tree.guid, "r1"])).toBe("work");
  });

  test("a marked item no longer in the tree is left out of the name", () => {
    expect(panelSetName(work.tree, ["gone", "r1", "r2"])).toBe("reading");
  });

  test("a toolbar or menu top never names the workspace, whatever its title", () => {
    const top = (root: "toolbar" | "menu"): Folder => ({
      guid: `top-${root}`,
      kind: "folder",
      title: "Bookmarks",
      root,
      children: [
        { guid: "a", kind: "folder", title: "a", children: [] },
        { guid: "b", kind: "folder", title: "b", children: [] },
      ],
    });
    expect(panelSetName(top("toolbar"), ["a", "b"])).toBe("");
    expect(panelSetName(top("menu"), ["a", "b"])).toBe("");
  });
});
