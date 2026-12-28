// docs/specs/bookmark-folder-open.md, delivery 1: `:bookmarkfolder <path>` opens the bookmark
// picker over one folder's bookmarks and its subfolders' (behaviours 1 to 4). The path names the
// folder exactly, as quick add resolves it (decision 2); it is never matched fuzzily.
import { describe, test, expect } from "vitest";
import {
  BOOKMARK_FOLDER_QUOTE_MAX,
  bookmarkFolderItems,
  bookmarkFolderPaths,
  bookmarkFolderView,
} from "../src/ui/bookmark-folder.ts";
import { fromPlaces, PLACES_ROOTS, workspaceTree } from "../src/ui/bookmarks.ts";
import { filterItems } from "../src/ui/picker.ts";
import { completeCommandLine, parseCommandLine } from "../src/keys/cmdline.ts";
import { ACTIONS } from "../src/keys/actions.ts";
import { DEFAULT_CONFIG } from "../src/config/defaults.ts";
import { AGENT_KEY_ACTIONS, parseAgentKeys } from "../src/agent/agent-keys.ts";

import type { Folder, PlacesItem } from "../src/ui/bookmarks.ts";

const BM = 1;
const FOLDER = 2;

const bm = (guid: string, title: string, uri: string): PlacesItem => ({
  guid,
  typeCode: BM,
  title,
  uri,
});
const folder = (guid: string, title: string, children: PlacesItem[]): PlacesItem => ({
  guid,
  typeCode: FOLDER,
  title,
  children,
});

/** The toolbar holds two workspace folders: `work` and `home`, and `play` has none yet. */
const places: PlacesItem = folder("root________", "", [
  folder(PLACES_ROOTS.menu, "menu", [bm("m1", "Menu page", "https://menu.example/")]),
  folder(PLACES_ROOTS.toolbar, "toolbar", [
    folder("fw", "work", [
      bm("w0", "Work top", "https://top.example/"),
      folder("fr", "reading", [
        bm("r1", "Article one", "https://one.example/a"),
        folder("fd", "deep", [bm("r2", "Deep dive", "https://deep.example/d")]),
        bm("r3", "Article three", "https://three.example/c"),
        bm("r4", "Dark mode", "javascript:void(0)"),
      ]),
      folder("fe", "empty", [folder("fee", "inner", [])]),
      folder("fs", "Slash/name", [bm("s1", "Slashed", "https://slash.example/")]),
    ]),
    folder("fh", "home", [
      folder("fhr", "reading", [bm("h1", "Home article", "https://home.example/")]),
    ]),
    bm("t1", "Toolbar page", "https://toolbar.example/"),
  ]),
]);

const toolbar = fromPlaces(places, "toolbar");
const ws = (id: string, name: string) => ({ id, name, tree: workspaceTree(toolbar, { id, name }) });
const work = ws("1", "work");
const home = ws("2", "home");
const play = ws("3", "play");
const trees = { current: work.tree, workspaces: [work, home, play] };

const view = (text?: string) => bookmarkFolderView(trees, text);
const ids = (text?: string) => {
  const v = view(text);
  return v.kind === "view" ? v.items.map((i) => i.bookmarkId) : v;
};

describe("bookmarkFolderItems", () => {
  test("a folder's rows are its bookmarks and its subfolders', in tree order", () => {
    const reading = work.tree.children.find((c) => c.guid === "fr") as Folder;
    const rows = bookmarkFolderItems(reading);
    expect(rows.map((r) => r.bookmarkId)).toEqual(["r1", "r2", "r3", "r4"]);
    // A row says its subfolder below the folder, then its host; a top row its host alone.
    expect(rows.map((r) => r.detail)).toEqual([
      "one.example",
      "deep · deep.example",
      "three.example",
      "bookmarklet",
    ]);
    expect(rows.map((r) => r.path)).toEqual(["", "deep", "", ""]);
    // Rows are the bookmark picker's, so the guid and the listed URL go with them (decision 1).
    expect(rows[0]).toMatchObject({
      kind: "bookmark",
      title: "Article one",
      display: "Article one",
      listed: "https://one.example/a",
      host: "one.example",
    });
  });

  test("the query can narrow to a subfolder by its name", () => {
    const reading = work.tree.children.find((c) => c.guid === "fr") as Folder;
    const shown = filterItems(bookmarkFolderItems(reading), "deep").map(
      (m) => (m.item as { bookmarkId: string }).bookmarkId,
    );
    expect(shown).toEqual(["r2"]);
  });
});

describe("bookmarkFolderView: the path", () => {
  test("a path resolves as quick add's, with @name/", () => {
    expect(ids("reading")).toEqual(["r1", "r2", "r3", "r4"]);
    expect(ids("reading/")).toEqual(["r1", "r2", "r3", "r4"]);
    expect(ids(" Reading/deep ")).toEqual(["r2"]);
    expect(ids("@home/reading")).toEqual(["h1"]);
    expect(ids("Slash\\/name")).toEqual(["s1"]);
    // Every bookmark of the folder is listed, whatever the query; no bookmark outside it.
    expect(ids("reading")).not.toContain("w0");
    expect(ids("reading")).not.toContain("h1");
  });

  test("the heading names the folder", () => {
    const v = view("reading/deep");
    expect(v.kind === "view" && v.title).toBe("Bookmarks: deep");
    const h = view("@home/reading");
    expect(h.kind === "view" && h.title).toBe("Bookmarks: reading");
  });

  test("without a path, the panel's root: the current workspace's folder", () => {
    expect(ids()).toEqual(["w0", "r1", "r2", "r3", "r4", "s1"]);
    expect(ids("  ")).toEqual(["w0", "r1", "r2", "r3", "r4", "s1"]);
    const v = view();
    expect(v.kind === "view" && v.title).toBe("Bookmarks: work");
    const at = view("@home/");
    expect(at.kind === "view" && at.title).toBe("Bookmarks: home");
    expect(ids("@home")).toEqual(["h1"]);
  });

  test("with the toolbar or the whole of Places as the root", () => {
    const bar = bookmarkFolderView({ current: toolbar, workspaces: [] });
    expect(bar.kind === "view" && bar.title).toBe("Bookmarks: bookmarks toolbar");
    expect(bar.kind === "view" && bar.items.at(-1)?.bookmarkId).toBe("t1");
    const all = bookmarkFolderView(
      { current: fromPlaces(places, "all"), workspaces: [] },
      "toolbar/home",
    );
    expect(all.kind === "view" && all.items.map((i) => i.bookmarkId)).toEqual(["h1"]);
  });

  test("a path that names no folder is an error", () => {
    expect(view("readin")).toEqual({ kind: "refuse", text: 'bookmark folder: none at "readin"' });
    expect(view("reading/nope")).toEqual({
      kind: "refuse",
      text: 'bookmark folder: none at "reading/nope"',
    });
    // Never a near match: a bookmark's title is not a folder.
    expect(view("Work top")).toEqual({
      kind: "refuse",
      text: 'bookmark folder: none at "Work top"',
    });
    expect(view("@nobody/reading")).toEqual({
      kind: "refuse",
      text: 'bookmark folder: none at "@nobody/reading"',
    });
    const long = "x".repeat(BOOKMARK_FOLDER_QUOTE_MAX + 5);
    expect(view(long)).toEqual({
      kind: "refuse",
      text: `bookmark folder: none at "${"x".repeat(BOOKMARK_FOLDER_QUOTE_MAX)}…"`,
    });
  });

  test("a folder without bookmarks says it is empty", () => {
    expect(view("empty")).toEqual({ kind: "refuse", text: 'bookmark folder: "empty" is empty' });
    // A workspace that has no folder yet.
    expect(view("@play/")).toEqual({ kind: "refuse", text: 'bookmark folder: "@play/" is empty' });
    expect(bookmarkFolderView({ current: play.tree, workspaces: [play] })).toEqual({
      kind: "refuse",
      text: 'bookmark folder: "@play" is empty',
    });
  });
});

describe(":bookmarkfolder", () => {
  const run = (command: string, text?: string) => ({
    kind: "run",
    command,
    action: { id: "bookmark.open_folder" },
    ...(text ? { text } : {}),
  });

  test.each([
    [":bookmarkfolder", run("bookmarkfolder")],
    [":bookmarkfolder reading", run("bookmarkfolder", "reading")],
    [":bookmarkfolder @work/reading list", run("bookmarkfolder", "@work/reading list")],
    [":bookmarkfolder 'reading list'", run("bookmarkfolder", "reading list")],
    [":bookmarkf reading", run("bookmarkfolder", "reading")],
    [":open_bookmark_folder", run("open_bookmark_folder")],
    // The older commands keep their abbreviations.
    [":bookm", { kind: "run", command: "bookmark", action: { id: "bookmark.add" } }],
  ])("%s", (line, expected) => {
    expect(parseCommandLine(line)).toEqual(expected);
  });

  test("Tab completes folder paths", () => {
    const paths = bookmarkFolderPaths(trees);
    expect(paths).toEqual([
      "reading",
      "reading/deep",
      "empty",
      "empty/inner",
      "Slash\\/name",
      "@home/reading",
    ]);
    const values = completeCommandLine("bookmarkfolder rea", {
      args: { bookmarkfolder: paths },
    }).candidates.map((c) => c.value);
    expect(values.slice(0, 2)).toEqual(["bookmarkfolder reading", "bookmarkfolder reading/deep"]);
    expect(values).toContain("bookmarkfolder @home/reading");
  });

  test("a folder name starting with @ is written so it is not read as a workspace", () => {
    const tree = workspaceTree(
      fromPlaces(
        folder("root________", "", [
          folder(PLACES_ROOTS.toolbar, "toolbar", [folder("fx", "x", [folder("fa", "@at", [])])]),
        ]),
        "toolbar",
      ),
      { id: "9", name: "x" },
    );
    expect(bookmarkFolderPaths({ current: tree, workspaces: [] })).toEqual(["\\@at"]);
  });

  test("the action exists in the Bookmarks group, with no default key", () => {
    const def = ACTIONS.find((a) => a.id === "bookmark.open_folder");
    expect(def?.name).toBe("open_bookmark_folder");
    expect(def?.group).toBe("Bookmarks");
    const bound = JSON.stringify(DEFAULT_CONFIG);
    expect(bound).not.toContain("open_bookmark_folder");
    expect(bound).not.toContain("bookmarkfolder");
  });

  test("the new actions are not agent key actions", () => {
    expect(AGENT_KEY_ACTIONS.has("bookmark.open_folder")).toBe(false);
    expect(parseAgentKeys(":bookmarkfolder reading<CR>").ok).toBe(false);
  });
});
