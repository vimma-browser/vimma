import { describe, test, expect } from "vitest";
import {
  PLACES_ROOTS,
  RENDER_CAP,
  bookmarksKey,
  completeFolder,
  filterBookmarks,
  flattenTree,
  folderPath,
  formatBookmarkPath,
  fromPlaces,
  inTree,
  isPendingFolder,
  pendingWorkspaceId,
  splitWorkspacePath,
  completeWorkspacePath,
  workspaceFolderGuid,
  workspaceTree,
  BOOKMARKS_ROOTS,
  isOpenable,
  rootLabel,
  openBookmarks,
  parseBookmarkPath,
  refreshBookmarks,
  renderStart,
  resolveFolders,
  setBookmarksQuery,
  bookmarksMarkSummary,
  bookmarksUnder,
  bookmarkRowMark,
} from "../src/ui/bookmarks.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { parseKey } from "../src/keys/keys.ts";
import { parseCommandLine } from "../src/keys/cmdline.ts";

import type { BookmarksState, Folder, PlacesItem } from "../src/ui/bookmarks.ts";
import type { Mode } from "../src/keys/modes.ts";

const bm = (guid: string, title: string, uri: string): PlacesItem => ({
  guid,
  typeCode: 1,
  title,
  uri,
});
const folder = (guid: string, title: string, children: PlacesItem[] = []) => ({
  guid,
  typeCode: 2,
  title,
  children,
});

/**
 * The folder at `path` (child indexes from `node`) in a copy of the places tree; throws when the
 * fixture has no folder there.
 */
function folderAt(node: PlacesItem, ...path: number[]): PlacesItem & { children: PlacesItem[] } {
  let at = node;
  for (const i of path) {
    const next = at.children?.[i];
    if (!next) throw new Error(`no child ${i} in the fixture`);
    at = next;
  }
  const { children } = at;
  if (!children) throw new Error("not a folder in the fixture");
  return Object.assign(at, { children });
}

/** What PlacesUtils.promiseBookmarksTree("") gives, cut down. */
const places = {
  guid: "root________",
  typeCode: 2,
  children: [
    folder(PLACES_ROOTS.menu, "menu", [
      folder("work", "work", [
        folder("docs", "docs", [bm("mdn", "MDN", "https://developer.mozilla.org/")]),
        bm("jira", "Jira", "https://jira.example/"),
        { guid: "sep", typeCode: 3 },
      ]),
      folder("Work2", "Workshop", []),
      bm("lua", "", "https://lua.org/"),
      bm("js", "Bookmarklet", "javascript:alert(1)"),
    ]),
    folder(PLACES_ROOTS.toolbar, "toolbar", [bm("gh", "GitHub", "https://github.com/")]),
    folder(PLACES_ROOTS.unfiled, "unfiled", []),
    folder(PLACES_ROOTS.mobile, "mobile", []),
  ],
};

const root = fromPlaces(places) as Folder;

describe("parseBookmarkPath", () => {
  test("folders and a leaf", () => {
    expect(parseBookmarkPath("work/docs/My page")).toEqual({
      folders: ["work", "docs"],
      leaf: "My page",
    });
  });
  test("a trailing slash means folders only", () => {
    expect(parseBookmarkPath("work/docs/")).toEqual({ folders: ["work", "docs"], leaf: null });
  });
  test("segments are trimmed; empty ones and a leading slash are dropped", () => {
    expect(parseBookmarkPath(" /work// docs / My page ")).toEqual({
      folders: ["work", "docs"],
      leaf: "My page",
    });
  });
  test("\\/ is a slash inside a name, \\\\ a backslash", () => {
    expect(parseBookmarkPath("a\\/b/c\\\\d")).toEqual({ folders: ["a/b"], leaf: "c\\d" });
  });
  test("a bare name is a leaf at the top", () => {
    expect(parseBookmarkPath("Title")).toEqual({ folders: [], leaf: "Title" });
  });
  test("empty", () => {
    expect(parseBookmarkPath("  / ")).toEqual({ folders: [], leaf: null });
  });
  test("formatBookmarkPath escapes what parseBookmarkPath unescapes", () => {
    expect(formatBookmarkPath(["a/b", "c\\d"])).toBe("a\\/b/c\\\\d");
    expect(parseBookmarkPath(formatBookmarkPath(["a/b", "c\\d"]))).toEqual({
      folders: ["a/b"],
      leaf: "c\\d",
    });
  });
});

describe("fromPlaces", () => {
  test("rooted at the menu: toolbar and other first, empty mobile left out", () => {
    expect(root.guid).toBe(PLACES_ROOTS.menu);
    expect(root.children.map((c) => c.title)).toEqual([
      "toolbar",
      "other",
      "work",
      "Workshop",
      "",
      "Bookmarklet",
    ]);
    expect(root.children[0]).toMatchObject({ kind: "folder", root: "toolbar" });
  });
  test("mobile shows once it has something", () => {
    const withMobile = structuredClone(places);
    folderAt(withMobile, 3).children.push(bm("m1", "Phone", "https://m.example/"));
    expect(
      fromPlaces(withMobile)
        .children.map((c) => c.title)
        .slice(0, 3),
    ).toEqual(["toolbar", "other", "mobile"]);
  });
  test("separators are dropped", () => {
    const work = root.children[2] as Folder;
    expect(work.children.map((c) => c.guid)).toEqual(["docs", "jira"]);
  });
  test('"all" is the whole tree, rooted at the menu', () => {
    expect(fromPlaces(places, "all")).toEqual(root);
    expect(rootLabel(root)).toBe("bookmarks menu");
  });
});

// docs/specs/bookmarks.md: the panel shows only the Bookmarks Toolbar.
describe('fromPlaces(places, "toolbar")', () => {
  const nested = structuredClone(places);
  folderAt(nested, 1).children.push(
    folder("tools", "tools", [bm("vitest", "Vitest", "https://vitest.dev/")]),
  );
  const bar = fromPlaces(nested, "toolbar");

  test("the toolbar's own children at the top, no root folders around them", () => {
    expect(bar.guid).toBe(PLACES_ROOTS.toolbar);
    expect(bar.root).toBe("toolbar");
    expect(bar.children.map((c) => c.title)).toEqual(["GitHub", "tools"]);
    const rows = flattenTree(bar, new Set());
    expect(rows.map((r) => [r.title, r.depth, r.parent, r.root])).toEqual([
      ["GitHub", 0, PLACES_ROOTS.toolbar, false],
      ["tools", 0, PLACES_ROOTS.toolbar, false],
    ]);
    expect(rows.some((r) => r.guid === PLACES_ROOTS.toolbar)).toBe(false);
    expect(rootLabel(bar)).toBe("bookmarks toolbar");
  });
  test("menu and other bookmarks are outside it", () => {
    expect(inTree(bar, "jira")).toBe(false);
    expect(inTree(bar, "vitest")).toBe(true);
    expect(filterBookmarks(bar, "jira")).toEqual([]);
  });
  test("paths are from the toolbar: no toolbar/other alias", () => {
    expect(folderPath(bar, "tools")).toEqual(["tools"]);
    expect(folderPath(bar, PLACES_ROOTS.toolbar)).toEqual([]);
    expect(resolveFolders(bar, bar.guid, ["work", "docs"])).toEqual({
      guid: PLACES_ROOTS.toolbar,
      missing: ["work", "docs"],
    });
    expect(resolveFolders(bar, bar.guid, ["toolbar"])).toEqual({
      guid: PLACES_ROOTS.toolbar,
      missing: ["toolbar"],
    });
    expect(completeFolder(bar, bar.guid, "to")).toEqual(["tools/"]);
    expect(completeFolder(bar, bar.guid, "wo")).toEqual([]);
  });
  test("a and A at the top add to the toolbar, also when it is empty", () => {
    const s = openBookmarks(bar);
    expect(sel(s)?.guid).toBe("gh");
    expect(press(s, [{ id: "bookmarks.add" }]).effect).toEqual({
      type: "add",
      folder: PLACES_ROOTS.toolbar,
    });
    const empty = openBookmarks(fromPlaces(emptyBar(), "toolbar"));
    expect(empty.rows).toEqual([]);
    expect(press(empty, [{ id: "bookmarks.add_folder" }]).effect).toEqual({
      type: "add_folder",
      folder: PLACES_ROOTS.toolbar,
    });
  });
  test("without a toolbar in Places, an empty toolbar root", () => {
    const none = fromPlaces({ guid: "root________", typeCode: 2, children: [] }, "toolbar");
    expect(none).toMatchObject({ guid: PLACES_ROOTS.toolbar, root: "toolbar", children: [] });
  });
});

function emptyBar() {
  const p = structuredClone(places);
  folderAt(p, 1).children = [];
  return p;
}

describe("flattenTree", () => {
  test("collapsed: the top level only", () => {
    const rows = flattenTree(root, new Set());
    expect(rows.map((r) => r.title)).toEqual([
      "toolbar",
      "other",
      "work",
      "Workshop",
      "https://lua.org/",
      "Bookmarklet",
    ]);
    expect(rows[2]).toMatchObject({ kind: "folder", depth: 0, open: false, size: 2 });
  });
  test("expanded folders list their children one level deeper", () => {
    const rows = flattenTree(root, new Set(["work", "docs"]));
    expect(rows.slice(2, 6).map((r) => [r.title, r.depth, r.parent])).toEqual([
      ["work", 0, PLACES_ROOTS.menu],
      ["docs", 1, "work"],
      ["MDN", 2, "docs"],
      ["Jira", 1, "work"],
    ]);
  });
  test("folderPath names a folder from the top", () => {
    expect(folderPath(root, "docs")).toEqual(["work", "docs"]);
    expect(folderPath(root, PLACES_ROOTS.toolbar)).toEqual(["toolbar"]);
    expect(folderPath(root, PLACES_ROOTS.menu)).toEqual([]);
  });
});

describe("resolveFolders and completeFolder", () => {
  test("existing folders resolve; the rest are missing", () => {
    expect(resolveFolders(root, PLACES_ROOTS.menu, ["work", "docs", "new", "deeper"])).toEqual({
      guid: "docs",
      missing: ["new", "deeper"],
    });
  });
  test("root aliases at the top level, relative to a base folder", () => {
    expect(resolveFolders(root, PLACES_ROOTS.menu, ["toolbar"])).toEqual({
      guid: PLACES_ROOTS.toolbar,
      missing: [],
    });
    expect(resolveFolders(root, "work", ["docs"])).toEqual({ guid: "docs", missing: [] });
  });
  test("case-insensitive when one folder matches", () => {
    expect(resolveFolders(root, PLACES_ROOTS.menu, ["WORK"]).guid).toBe("work");
  });
  test("Tab candidates: child folders of the typed path starting with the last segment", () => {
    expect(completeFolder(root, PLACES_ROOTS.menu, "wo")).toEqual(["work/", "Workshop/"]);
    expect(completeFolder(root, PLACES_ROOTS.menu, "work/d")).toEqual(["work/docs/"]);
    expect(completeFolder(root, PLACES_ROOTS.menu, "nope/x")).toEqual([]);
    expect(completeFolder(root, "work", "")).toEqual(["docs/"]);
  });
});

describe("isOpenable", () => {
  test.each([
    ["https://a.example/", true],
    ["http://a.example/", true],
    ["file:///tmp/x.html", true],
    ["about:config", true],
    ["javascript:alert(1)", false],
    [" JavaScript:alert(1)", false],
    ["data:text/html,hi", false],
    ["chrome://browser/content/browser.xhtml", false],
    ["place:sort=8", false],
  ])("%s → %s", (url, ok) => expect(isOpenable(url)).toBe(ok));
});

describe("filterBookmarks", () => {
  test("bookmarks only, flat, best first, with their folder path", () => {
    const rows = filterBookmarks(root, "mdn");
    expect(rows.map((r) => [r.title, r.path, r.depth])).toEqual([["MDN", "work/docs", 0]]);
  });
  test("matches the URL and the folder path too", () => {
    expect(filterBookmarks(root, "github").map((r) => r.guid)).toEqual(["gh"]);
    expect(filterBookmarks(root, "docs").map((r) => r.guid)).toEqual(["mdn"]);
  });
  test("fuzzy: letters in order", () => {
    expect(filterBookmarks(root, "jrx").map((r) => r.guid)).toEqual(["jira"]);
  });
});

function press(
  s: BookmarksState,
  actions: Array<{ id: string; arg?: number; count?: number; page?: number }>,
) {
  let effect: ReturnType<typeof bookmarksKey>["effect"] = null;
  for (const a of actions) ({ state: s, effect } = bookmarksKey(s, a));
  return { state: s, effect };
}
const sel = (s: BookmarksState) => s.rows[s.selected];
const at = (guid: string, opts = {}) => openBookmarks(root, { selectedGuid: guid, ...opts });

describe("bookmarksKey", () => {
  test("j / k move within the rows", () => {
    const s = openBookmarks(root);
    expect(sel(s)?.title).toBe("toolbar");
    expect(sel(press(s, [{ id: "panel.down" }, { id: "panel.down" }]).state)?.title).toBe("work");
    expect(press(s, [{ id: "panel.up" }]).state.selected).toBe(0);
  });
  test("l opens a folder, again goes to its first item; h closes, then goes up", () => {
    let { state } = press(at("work"), [{ id: "bookmarks.expand" }]);
    expect(state.expanded).toContain("work");
    expect(sel(state)?.title).toBe("work");
    ({ state } = press(state, [{ id: "bookmarks.expand" }]));
    expect(sel(state)?.title).toBe("docs");
    ({ state } = press(state, [{ id: "bookmarks.collapse" }]));
    expect(sel(state)?.title).toBe("work");
    expect(state.expanded).not.toContain("work");
    expect(press(state, [{ id: "bookmarks.collapse" }]).state).toBe(state);
  });
  test("l and Enter on a bookmark open it in this tab", () => {
    const s = at("jira", { expanded: ["work"] });
    for (const id of ["bookmarks.expand", "panel.open"]) {
      expect(press(s, [{ id }]).effect).toEqual({
        type: "open",
        url: "https://jira.example/",
        where: "current",
      });
    }
  });
  test("Enter on a folder toggles it", () => {
    const { state } = press(at("work"), [{ id: "panel.open" }]);
    expect(state.expanded).toContain("work");
    expect(press(state, [{ id: "panel.open" }]).state.expanded).not.toContain("work");
  });
  test("t, s, S open in a tab and in splits", () => {
    const s = at("gh", { expanded: [PLACES_ROOTS.toolbar] });
    expect(press(s, [{ id: "bookmarks.open_tab" }]).effect).toMatchObject({ where: "tab" });
    expect(press(s, [{ id: "bookmarks.open_vsplit" }]).effect).toMatchObject({
      where: "vertical",
    });
    expect(press(s, [{ id: "bookmarks.open_hsplit" }]).effect).toMatchObject({
      where: "horizontal",
    });
  });
  test("a javascript: bookmark is listed but refuses to open", () => {
    const { effect } = press(at("js"), [{ id: "panel.open" }]);
    expect(effect).toEqual({
      type: "refuse",
      text: "javascript: bookmarks don't open from Vimma (only http, https, file, about)",
    });
  });
  test("a, A add in the folder or the bookmark's folder", () => {
    expect(press(at("work"), [{ id: "bookmarks.add" }]).effect).toEqual({
      type: "add",
      folder: "work",
    });
    expect(
      press(at("jira", { expanded: ["work"] }), [{ id: "bookmarks.add_folder" }]).effect,
    ).toEqual({ type: "add_folder", folder: "work" });
    expect(press(at("lua"), [{ id: "bookmarks.add" }]).effect).toEqual({
      type: "add",
      folder: PLACES_ROOTS.menu,
    });
  });
  test("r, m, d, y name the item; the roots refuse", () => {
    const s = at("jira", { expanded: ["work"] });
    expect(press(s, [{ id: "bookmarks.rename" }]).effect).toEqual({
      type: "rename",
      guid: "jira",
      title: "Jira",
    });
    expect(press(s, [{ id: "bookmarks.move" }]).effect).toEqual({
      type: "move",
      guid: "jira",
      from: "work",
    });
    // `m` reaches both panels as panel.move: here it is the bookmark's move.
    expect(press(s, [{ id: "panel.move" }]).effect).toEqual({
      type: "move",
      guid: "jira",
      from: "work",
    });
    expect(press(at("work"), [{ id: "bookmarks.delete" }]).effect).toEqual({
      type: "delete",
      guid: "work",
      kind: "folder",
      title: "work",
      count: 3,
    });
    expect(press(s, [{ id: "bookmarks.yank" }]).effect).toEqual({
      type: "yank",
      url: "https://jira.example/",
    });
    for (const id of ["bookmarks.rename", "bookmarks.move", "bookmarks.delete"]) {
      expect(press(at(PLACES_ROOTS.toolbar), [{ id }]).effect).toEqual({
        type: "refuse",
        text: "toolbar is a root folder: it can't be changed",
      });
    }
    expect(press(at("work"), [{ id: "bookmarks.yank" }]).effect?.type).toBe("refuse");
  });
  test("/ asks for the filter; Esc clears a filter, then closes", () => {
    const s = openBookmarks(root);
    expect(press(s, [{ id: "bookmarks.filter" }]).effect).toEqual({ type: "filter" });
    const filtered = setBookmarksQuery(s, "jira");
    expect(filtered.rows.map((r) => r.guid)).toEqual(["jira"]);
    const { state, effect } = press(filtered, [{ id: "panel.close" }]);
    expect(effect).toBeNull();
    expect(state.query).toBe("");
    expect(press(state, [{ id: "panel.close" }]).effect).toEqual({ type: "close" });
  });
  test("digits do nothing; an empty panel ignores keys", () => {
    const s = openBookmarks(root);
    expect(press(s, [{ id: "panel.select", arg: 2 }])).toEqual({ state: s, effect: null });
    const empty = openBookmarks(fromPlaces({ guid: "r", children: [] }));
    expect(press(empty, [{ id: "panel.open" }, { id: "bookmarks.delete" }]).effect).toBeNull();
  });
});

// docs/specs/side-panel-counts.md: the bookmarks panel's counts and jumps.
describe("bookmarksKey counts and jumps", () => {
  // toolbar, unfiled, work, docs, MDN (highlighted), Jira, Workshop, lua, Bookmarklet
  const s = at("mdn", { expanded: ["work", "docs"] });
  const guid = (st: BookmarksState) => sel(st)?.guid;

  test("3 j and 3 k move three rows over the rows shown, clamped at the ends", () => {
    expect(guid(press(s, [{ id: "panel.down", count: 3 }]).state)).toBe("lua");
    expect(guid(press(s, [{ id: "panel.down", count: 9 }]).state)).toBe("js");
    expect(guid(press(s, [{ id: "panel.up", count: 3 }]).state)).toBe(PLACES_ROOTS.unfiled);
    expect(guid(press(s, [{ id: "panel.up", count: 9 }]).state)).toBe(PLACES_ROOTS.toolbar);
  });

  test("gg goes to the first row, G to the last; a count on G or Enter is ignored", () => {
    expect(press(s, [{ id: "panel.first" }]).state.selected).toBe(0);
    expect(guid(press(s, [{ id: "panel.last" }]).state)).toBe("js");
    expect(guid(press(s, [{ id: "panel.last", count: 2 }]).state)).toBe("js");
    expect(press(s, [{ id: "panel.open", count: 2 }]).effect).toMatchObject({
      type: "open",
      url: "https://developer.mozilla.org/",
    });
  });

  test("ctrl+d / ctrl+u move half the rows shown", () => {
    expect(guid(press(s, [{ id: "panel.half_down", page: 4 }]).state)).toBe("Work2");
    expect(guid(press(s, [{ id: "panel.half_up", page: 4 }]).state)).toBe("work");
    expect(guid(press(s, [{ id: "panel.half_up", count: 1 }]).state)).toBe("docs");
  });

  test("2 h goes up two folder levels, closing each; more stops at the top", () => {
    const two = press(s, [{ id: "bookmarks.collapse", count: 2 }]).state;
    expect(guid(two)).toBe("work");
    expect(two.expanded).not.toContain("docs");
    expect(two.expanded).not.toContain("work");
    expect(guid(press(s, [{ id: "bookmarks.collapse", count: 9 }]).state)).toBe("work");
  });

  test("a count before d, y, l or t acts on one bookmark", () => {
    for (const id of [
      "bookmarks.delete",
      "bookmarks.yank",
      "bookmarks.expand",
      "bookmarks.open_tab",
    ]) {
      expect(press(s, [{ id, count: 3 }])).toEqual(press(s, [{ id }]));
    }
  });
});

describe("refreshBookmarks", () => {
  test("keeps the highlight on its item, expanded folders and the filter", () => {
    const s = at("jira", { expanded: ["work"] });
    const more = structuredClone(places);
    folderAt(more, 0, 0).children.unshift(bm("new", "New", "https://new.example/"));
    const next = refreshBookmarks(s, fromPlaces(more));
    expect(sel(next)?.guid).toBe("jira");
    expect(next.rows.map((r) => r.guid)).toContain("new");
  });
  test("an item gone: the highlight stays at its place; a folder gone leaves expanded", () => {
    const s = at("Work2", { expanded: ["work"] });
    const less = structuredClone(places);
    folderAt(less, 0).children.splice(1, 1);
    const next = refreshBookmarks(s, fromPlaces(less));
    expect(next.selected).toBe(s.selected);
    const noWork = structuredClone(places);
    folderAt(noWork, 0).children.splice(0, 1);
    expect(refreshBookmarks(s, fromPlaces(noWork)).expanded).not.toContain("work");
  });
});

describe("renderStart", () => {
  test("everything fits: from 0", () => expect(renderStart(10, 5, 0)).toBe(0));
  test("the window stays while the selection is inside it", () => {
    expect(renderStart(2000, 50, 0)).toBe(0);
    expect(renderStart(2000, 120, 100)).toBe(100);
  });
  test("leaving it re-centres, within bounds", () => {
    expect(renderStart(2000, RENDER_CAP, 0)).toBe(RENDER_CAP / 2);
    expect(renderStart(2000, 1999, 0)).toBe(2000 - RENDER_CAP);
    expect(renderStart(2000, 3, 500)).toBe(0);
  });
});

describe("keymap and command line", () => {
  const keymap = compileKeymap();
  const run = (mode: Mode, keys: string[]) => {
    const d = createDispatcher(keymap);
    let r;
    for (const k of keys) r = d.dispatch(mode, parseKey(k));
    return r?.kind === "action" ? r.action.id : r?.kind;
  };
  test("ctrl+b shift+b toggles, from panel mode too; ctrl+b a adds", () => {
    expect(run("normal", ["ctrl+b", "shift+b"])).toBe("bookmarks.toggle");
    expect(run("panel", ["ctrl+b", "shift+b"])).toBe("bookmarks.toggle");
    expect(run("insert", ["ctrl+b", "a"])).toBe("bookmark.add");
  });
  test("the neo-tree keys in panel mode", () => {
    const keys = {
      h: "bookmarks.collapse",
      l: "bookmarks.expand",
      t: "bookmarks.open_tab",
      s: "bookmarks.open_vsplit",
      "shift+s": "bookmarks.open_hsplit",
      a: "bookmarks.add",
      "shift+a": "bookmarks.add_folder",
      r: "bookmarks.rename",
      // Shared with the side panel, where it moves a tab to a workspace (m3-workspaces).
      m: "panel.move",
      d: "bookmarks.delete",
      y: "bookmarks.yank",
      "/": "bookmarks.filter",
      // docs/specs/bookmark-folder-open.md behaviours 6 and 9: the side panel's marks, and `w`.
      space: "panel.mark",
      "shift+v": "panel.visual",
      w: "bookmarks.open_in_workspace",
    };
    for (const [k, id] of Object.entries(keys)) expect(run("panel", [k])).toBe(id);
  });
  test(":bookmark [path] and :bookmarks", () => {
    expect(parseCommandLine("bookmark work/x")).toMatchObject({
      action: { id: "bookmark.add" },
      text: "work/x",
    });
    expect(parseCommandLine("bookmark")).toMatchObject({ action: { id: "bookmark.add" } });
    expect(parseCommandLine("bookmarks")).toMatchObject({ action: { id: "bookmarks.toggle" } });
  });
});

// docs/specs/bookmarks.md: each workspace owns a folder in the Bookmarks Toolbar.
describe("workspace folders", () => {
  const bar = fromPlaces(
    {
      guid: "root________",
      typeCode: 2,
      children: [
        folder(PLACES_ROOTS.toolbar, "toolbar", [
          folder("wf", "work", [
            folder("wdocs", "docs", [bm("mdn", "MDN", "https://developer.mozilla.org/")]),
            bm("jira", "Jira", "https://jira.example/"),
          ]),
          folder("sf", "shop", [bm("cart", "Cart", "https://shop.example/")]),
          folder("renamed", "Old name", [bm("x", "X", "https://x.example/")]),
          bm("loose", "Loose", "https://loose.example/"),
        ]),
        folder(PLACES_ROOTS.menu, "menu", [folder("mwork", "work", [])]),
      ],
    },
    "toolbar",
  );
  const work = { id: "ws-work", name: "work" };
  const shop = { id: "ws-shop", name: "shop", folder: "sf" };
  const fresh = { id: "ws-new", name: "new" };

  test("a folder is found by its stored guid first, else by name in the toolbar", () => {
    expect(workspaceFolderGuid(bar, work)).toBe("wf");
    expect(workspaceFolderGuid(bar, shop)).toBe("sf");
    expect(workspaceFolderGuid(bar, { id: "w", name: "Renamed", folder: "renamed" })).toBe(
      "renamed",
    );
    expect(workspaceFolderGuid(bar, fresh)).toBeNull();
    // A stored guid that is gone (or moved out of the toolbar) falls back to the name.
    expect(workspaceFolderGuid(bar, { id: "w", name: "work", folder: "gone________" })).toBe("wf");
    // The name never matches a bookmark, nor a folder below the top.
    expect(workspaceFolderGuid(bar, { id: "w", name: "Loose" })).toBeNull();
    expect(workspaceFolderGuid(bar, { id: "w", name: "docs" })).toBeNull();
  });

  test("the panel's tree is the folder's contents at the top, named after the workspace", () => {
    const tree = workspaceTree(bar, work);
    expect(tree).toMatchObject({ guid: "wf", root: "workspace", title: "work" });
    const rows = flattenTree(tree, new Set());
    expect(rows.map((r) => [r.title, r.depth, r.root])).toEqual([
      ["docs", 0, false],
      ["Jira", 0, false],
    ]);
    expect(rows.some((r) => ["wf", PLACES_ROOTS.toolbar].includes(r.guid))).toBe(false);
    expect(rootLabel(tree)).toBe("@work");
    expect(inTree(tree, "cart")).toBe(false);
    expect(inTree(tree, "loose")).toBe(false);
    expect(filterBookmarks(tree, "cart")).toEqual([]);
  });

  test("without a folder yet: an empty tree whose guid says to make it", () => {
    const tree = workspaceTree(bar, fresh);
    expect(tree.children).toEqual([]);
    expect(isPendingFolder(tree.guid)).toBe(true);
    expect(isPendingFolder("wf")).toBe(false);
    expect(pendingWorkspaceId(tree.guid)).toBe("ws-new");
    expect(resolveFolders(tree, tree.guid, ["docs"])).toEqual({
      guid: tree.guid,
      missing: ["docs"],
    });
    expect(press(openBookmarks(tree), [{ id: "bookmarks.add" }]).effect).toEqual({
      type: "add",
      folder: tree.guid,
    });
  });

  test("@name/ at the start of a path names another workspace", () => {
    expect(splitWorkspacePath("@shop/deals/Cart")).toEqual({
      workspace: "shop",
      rest: "deals/Cart",
    });
    expect(splitWorkspacePath("@shop")).toEqual({ workspace: "shop", rest: "" });
    expect(splitWorkspacePath("@a\\/b/x")).toEqual({ workspace: "a/b", rest: "x" });
    expect(splitWorkspacePath("docs/Title")).toEqual({ workspace: null, rest: "docs/Title" });
    expect(splitWorkspacePath("\\@home/x")).toEqual({ workspace: null, rest: "@home/x" });
    expect(splitWorkspacePath(" @shop/x")).toEqual({ workspace: "shop", rest: "x" });
  });

  test("Tab completes workspace names after @, then that workspace's folders", () => {
    const trees = {
      current: workspaceTree(bar, work),
      workspaces: [work, shop, fresh].map((w) => ({ name: w.name, tree: workspaceTree(bar, w) })),
    };
    const base = trees.current.guid;
    expect(completeWorkspacePath(trees, base, "@")).toEqual(["@work/", "@shop/", "@new/"]);
    expect(completeWorkspacePath(trees, base, "@s")).toEqual(["@shop/"]);
    expect(completeWorkspacePath(trees, base, "@work/d")).toEqual(["@work/docs/"]);
    expect(completeWorkspacePath(trees, base, "@nope/d")).toEqual([]);
    expect(completeWorkspacePath(trees, base, "d")).toEqual(["docs/"]);
    expect(completeWorkspacePath(trees, base, "")).toEqual(["docs/"]);
    expect(completeWorkspacePath(trees, "wdocs", "")).toEqual([]);
  });

  test("toolbar folders and roots: workspace is a root value", () => {
    expect(BOOKMARKS_ROOTS).toEqual(["workspace", "toolbar", "all"]);
    expect(fromPlaces(places, "workspace")).toEqual(fromPlaces(places, "toolbar"));
  });
});

// The cases below build their trees inside each test, where per-test coverage sees them.
const menuTree = () => fromPlaces(places);

describe("paths in detail", () => {
  test("a backslash before anything but / or \\ is kept", () => {
    expect(parseBookmarkPath("a\\b")).toEqual({ folders: [], leaf: "a\\b" });
  });
  test("an escaped backslash before a slash ends the folder", () => {
    expect(parseBookmarkPath("a\\\\/b")).toEqual({ folders: ["a\\"], leaf: "b" });
    expect(splitWorkspacePath("@a\\\\/b")).toEqual({ workspace: "a\\", rest: "b" });
  });
  test("a workspace name keeps other backslashes and loses its spaces", () => {
    expect(splitWorkspacePath("@a\\b/x")).toEqual({ workspace: "a\\b", rest: "x" });
    expect(splitWorkspacePath("@ shop /x")).toEqual({ workspace: "shop", rest: "x" });
  });
});

describe("fromPlaces in detail", () => {
  test("a bookmark needs a URL; only bookmarks and folders are kept", () => {
    const tree = fromPlaces({
      guid: "r",
      children: [
        folder(PLACES_ROOTS.menu, "menu", [
          { guid: "nourl", typeCode: 1, title: "No URL" },
          { guid: "odd", typeCode: 3, uri: "https://sep.example/" },
          { guid: "untitled", typeCode: 1, uri: "https://u.example/" },
          { guid: "f", typeCode: 2 },
        ]),
      ],
    });
    expect(tree.children).toEqual([
      { guid: "untitled", kind: "bookmark", title: "", url: "https://u.example/" },
      { guid: "f", kind: "folder", title: "", children: [] },
    ]);
    // A row shows a bookmark's URL and a folder's placeholder for a missing title.
    expect(flattenTree(tree, new Set()).map((r) => [r.title, r.url])).toEqual([
      ["https://u.example/", "https://u.example/"],
      ["(untitled folder)", ""],
    ]);
  });
  test("Places with no roots, or a mobile root without children, give an empty menu", () => {
    expect(fromPlaces({ guid: "r" })).toEqual({
      guid: PLACES_ROOTS.menu,
      kind: "folder",
      title: "",
      root: "menu",
      children: [],
    });
    const noMobileKids = fromPlaces({
      guid: "r",
      children: [{ guid: PLACES_ROOTS.mobile, typeCode: 2 }],
    });
    expect(noMobileKids.children).toEqual([]);
    expect(fromPlaces({ guid: "r" }, "toolbar").title).toBe("");
  });
});

describe("folders in detail", () => {
  test("a workspace's tree is a folder", () => {
    const toolbar = fromPlaces(places, "toolbar");
    expect(workspaceTree(toolbar, { id: "w", name: "new" }).kind).toBe("folder");
  });
  test("an unknown guid has no path", () => {
    expect(folderPath(menuTree(), "nope")).toEqual([]);
  });
  test("a path walks folders only, from the top when the base is not a folder", () => {
    const tree = menuTree();
    expect(resolveFolders(tree, "work", ["Jira"])).toEqual({ guid: "work", missing: ["Jira"] });
    expect(resolveFolders(tree, "jira", ["work"])).toEqual({ guid: "work", missing: [] });
    expect(resolveFolders(tree, "nope", ["work"])).toEqual({ guid: "work", missing: [] });
  });
  test("an exact name wins; a case-insensitive one only when it is the only one", () => {
    const tree = fromPlaces({
      guid: "r",
      children: [folder(PLACES_ROOTS.menu, "menu", [folder("up", "Docs"), folder("low", "docs")])],
    });
    expect(resolveFolders(tree, PLACES_ROOTS.menu, ["docs"]).guid).toBe("low");
    expect(resolveFolders(tree, PLACES_ROOTS.menu, ["Docs"]).guid).toBe("up");
    expect(resolveFolders(tree, PLACES_ROOTS.menu, ["DOCS"])).toEqual({
      guid: PLACES_ROOTS.menu,
      missing: ["DOCS"],
    });
  });
  test("Tab completion: an escaped slash is part of the name; missing folders offer nothing", () => {
    const tree = fromPlaces({
      guid: "r",
      children: [folder(PLACES_ROOTS.menu, "menu", [folder("ab", "a/b"), folder("a", "a")])],
    });
    expect(completeFolder(tree, PLACES_ROOTS.menu, "a\\/")).toEqual(["a\\/b/"]);
    expect(completeFolder(menuTree(), PLACES_ROOTS.menu, "work")).toEqual(["work/", "Workshop/"]);
    expect(completeFolder(menuTree(), PLACES_ROOTS.menu, "nope/w")).toEqual([]);
  });
});

describe("isOpenable in detail", () => {
  test("tabs and line breaks are dropped as the URL parser drops them; the scheme must lead", () => {
    expect(isOpenable("ht\ttps://a.example/")).toBe(true);
    expect(isOpenable(" \nhttps://a.example/")).toBe(true);
    expect(isOpenable("javascript:alert('https://a.example/')")).toBe(false);
  });
});

describe("rows and the filter in detail", () => {
  test("a bookmark's guid in the expanded set opens nothing", () => {
    const rows = flattenTree(menuTree(), new Set(["lua"]));
    expect(rows.find((r) => r.guid === "lua")).toMatchObject({ open: false, path: "" });
  });

  test("a title match ranks first, then the folder path, then the URL, then letters in order", () => {
    const tree = fromPlaces({
      guid: "r",
      children: [
        folder(PLACES_ROOTS.menu, "menu", [
          bm("subseq", "a lot of paths and more", "https://one.example/"),
          bm("url", "beta", "https://alpha.example/"),
          folder("f", "alpha", [bm("path", "gamma", "https://two.example/")]),
          bm("title", "alpha", "https://three.example/"),
        ]),
      ],
    });
    const rows = filterBookmarks(tree, "alpha");
    expect(rows.map((r) => r.guid)).toEqual(["title", "path", "url", "subseq"]);
    expect(rows.every((r) => !r.open)).toBe(true);
  });

  test("every term must match", () => {
    expect(filterBookmarks(menuTree(), "git hub").map((r) => r.guid)).toEqual(["gh"]);
    expect(filterBookmarks(menuTree(), "git jira")).toEqual([]);
  });

  test("a blank filter shows the tree", () => {
    const tree = menuTree();
    expect(openBookmarks(tree, { query: "  " }).rows).toEqual(flattenTree(tree, new Set()));
  });
});

describe("bookmarksKey in detail", () => {
  const open = (guid: string, expanded: string[] = []) =>
    openBookmarks(menuTree(), { selectedGuid: guid, expanded });

  test("Enter on an open folder closes it alone", () => {
    const { state } = press(open("work", ["work", "docs"]), [{ id: "panel.open" }]);
    expect(state.expanded).toEqual(["docs"]);
  });

  test("h on an open folder closes it alone and keeps it highlighted", () => {
    const { state } = press(open("work", ["work", "docs"]), [{ id: "bookmarks.collapse" }]);
    expect(state.expanded).toEqual(["docs"]);
    expect(sel(state)?.guid).toBe("work");
  });

  test("a blank filter is no filter: Enter still opens a folder", () => {
    const s = openBookmarks(menuTree(), { selectedGuid: "work", query: "  " });
    expect(press(s, [{ id: "panel.open" }]).state.expanded).toEqual(["work"]);
  });

  test("2 h from three folders down stops two levels up", () => {
    const tree = fromPlaces({
      guid: "r",
      children: [
        folder(PLACES_ROOTS.menu, "menu", [
          folder("a", "a", [
            folder("b", "b", [folder("c", "c", [bm("leaf", "Leaf", "https://l/")])]),
          ]),
        ]),
      ],
    });
    const s = openBookmarks(tree, { selectedGuid: "leaf", expanded: ["a", "b", "c"] });
    const { state } = press(s, [{ id: "bookmarks.collapse", count: 2 }]);
    expect(sel(state)?.guid).toBe("b");
    expect(state.expanded).toEqual(["a"]);
  });

  test("a folder refuses to open in a split or be yanked, by name", () => {
    expect(press(open("work"), [{ id: "bookmarks.open_vsplit" }]).effect).toEqual({
      type: "refuse",
      text: "work is a folder",
    });
    expect(press(open("work"), [{ id: "bookmarks.yank" }]).effect).toEqual({
      type: "refuse",
      text: "work is a folder",
    });
  });

  test("a bookmark with no scheme says this:, and a scheme must lead the URL", () => {
    const tree = fromPlaces({
      guid: "r",
      children: [
        folder(PLACES_ROOTS.menu, "menu", [
          bm("bare", "Bare", "nothing"),
          bm("odd", "Odd", "1x:y"),
        ]),
      ],
    });
    const refusal = (guid: string) =>
      press(openBookmarks(tree, { selectedGuid: guid }), [{ id: "panel.open" }]).effect;
    expect(refusal("bare")).toEqual({
      type: "refuse",
      text: "this: bookmarks don't open from Vimma (only http, https, file, about)",
    });
    expect(refusal("odd")).toEqual({
      type: "refuse",
      text: "this: bookmarks don't open from Vimma (only http, https, file, about)",
    });
  });

  test("r on a bookmark with no title starts from its empty title, not its URL", () => {
    expect(press(open("lua"), [{ id: "bookmarks.rename" }]).effect).toEqual({
      type: "rename",
      guid: "lua",
      title: "",
    });
  });
});

describe("refreshBookmarks in detail", () => {
  test("an empty panel refreshes into the new tree", () => {
    const empty = openBookmarks(fromPlaces({ guid: "r" }));
    const next = refreshBookmarks(empty, menuTree());
    expect(next.selected).toBe(0);
    expect(sel(next)?.guid).toBe(PLACES_ROOTS.toolbar);
  });

  test("every row gone: the panel refreshes empty with the highlight at the top", () => {
    const s = openBookmarks(menuTree(), { selectedGuid: "js" });
    const next = refreshBookmarks(s, fromPlaces({ guid: "r" }));
    expect(next.rows).toEqual([]);
    expect(next.selected).toBe(0);
  });

  test("the last row gone: the highlight moves to the new last row", () => {
    const s = openBookmarks(menuTree(), { selectedGuid: "js" });
    const less = structuredClone(places);
    folderAt(less, 0).children.pop();
    const next = refreshBookmarks(s, fromPlaces(less));
    expect(sel(next)?.guid).toBe("lua");
  });
});

describe("renderStart at its edges", () => {
  test("the selection on the window's first row keeps the window", () => {
    expect(renderStart(2000, 100, 100)).toBe(100);
  });
  test("a window that starts at the last full window stays; one past it is pulled back", () => {
    expect(renderStart(2000, 1920, 1900)).toBe(1900);
    expect(renderStart(2000, 1990, 1950)).toBe(1900);
  });
});

describe("the filter with no terms (mutation slice of #1693)", () => {
  test("filterBookmarks with no terms lists every bookmark in tree order", () => {
    const all = ["gh", "mdn", "jira", "lua", "js"];
    expect(filterBookmarks(root, "").map((r) => r.guid)).toEqual(all);
    expect(filterBookmarks(root, " \t ").map((r) => r.guid)).toEqual(all);
  });
});

// docs/specs/bookmark-folder-open.md, delivery 4: the bookmarks panel's marks and `w`.
describe("bookmarksKey marks", () => {
  const work = (opts = {}) => at("work", { expanded: ["work"], ...opts });

  test("space and V mark rows in the bookmarks panel", () => {
    let { state } = press(at("lua"), [{ id: "panel.mark" }]);
    expect(state.marked).toEqual(["lua"]);
    expect(sel(state)?.guid).toBe("lua");
    ({ state } = press(state, [{ id: "panel.mark" }]));
    expect(state.marked).toEqual([]);

    ({ state } = press(at("work"), [
      { id: "panel.visual" },
      { id: "panel.down" },
      { id: "panel.down" },
    ]));
    expect(state.anchor).toBe("work");
    expect(state.marked).toEqual([]);
    expect(bookmarksMarkSummary(state)).toBe("range: 3");
    ({ state } = press(state, [{ id: "panel.visual" }]));
    expect(state.anchor).toBeNull();
    expect(state.marked).toEqual(["work", "Work2", "lua"]);
    // space ends an open range as V does, marking it.
    ({ state } = press(at("lua"), [
      { id: "panel.visual" },
      { id: "panel.up" },
      { id: "panel.mark" },
    ]));
    expect(state.marked).toEqual(["Work2", "lua"]);
  });

  test("a marked folder counts its bookmarks, each once", () => {
    // work holds docs/MDN and Jira: two bookmarks, whether Jira is marked too or not.
    let { state } = press(work(), [{ id: "panel.mark" }]);
    expect(bookmarksMarkSummary(state)).toBe("2 marked");
    const jira = state.rows.findIndex((r) => r.guid === "jira");
    ({ state } = press({ ...state, selected: jira }, [{ id: "panel.mark" }]));
    expect(state.marked).toEqual(["work", "jira"]);
    expect(bookmarksMarkSummary(state)).toBe("2 marked");
    expect(bookmarksUnder(state.tree, state.marked)).toEqual(["mdn", "jira"]);
    ({ state } = press(state, [{ id: "panel.last" }, { id: "panel.up" }, { id: "panel.mark" }]));
    expect(sel(state)?.guid).toBe("lua");
    expect(bookmarksMarkSummary(state)).toBe("3 marked");
    expect(bookmarksMarkSummary(openBookmarks(root))).toBe("");
  });

  test("bookmarksUnder lists a set's bookmarks in the tree's order, whatever the marking order", () => {
    expect(bookmarksUnder(root, ["lua", "jira", "docs"])).toEqual(["mdn", "jira", "lua"]);
    expect(bookmarksUnder(root, ["Work2"])).toEqual([]);
    expect(bookmarksUnder(root, ["gone"])).toEqual([]);
  });

  test("a row says whether it is marked, held by a marked folder or in the range", () => {
    let { state } = press(work(), [{ id: "panel.mark" }]);
    const marks = () => state.rows.map((_, i) => bookmarkRowMark(state, i));
    // work, docs, jira, Workshop, lua, Bookmarklet below the two roots.
    expect(state.rows.map((r) => r.guid)).toEqual([
      PLACES_ROOTS.toolbar,
      PLACES_ROOTS.unfiled,
      "work",
      "docs",
      "jira",
      "Work2",
      "lua",
      "js",
    ]);
    expect(marks()).toEqual([null, null, "marked", "held", "held", null, null, null]);
    ({ state } = press(state, [{ id: "panel.last" }, { id: "panel.visual" }, { id: "panel.up" }]));
    expect(marks()).toEqual([null, null, "marked", "held", "held", null, "range", "range"]);
    // A range shows over a folder's mark, so it can be seen as it grows.
    ({ state } = press(state, [{ id: "panel.up" }, { id: "panel.up" }, { id: "panel.up" }]));
    expect(marks()).toEqual([null, null, "marked", "range", "range", "range", "range", "range"]);
  });

  test("Esc ends a range, then the marks, then the filter, then closes", () => {
    const s = setBookmarksQuery(at("lua"), "lua");
    let { state, effect } = press(s, [{ id: "panel.mark" }, { id: "panel.visual" }]);
    expect(effect).toBeNull();
    expect(state.anchor).toBe("lua");
    ({ state, effect } = press(state, [{ id: "panel.close" }]));
    expect(effect).toBeNull();
    expect(state.anchor).toBeNull();
    expect(state.marked).toEqual(["lua"]);
    ({ state, effect } = press(state, [{ id: "panel.close" }]));
    expect(effect).toBeNull();
    expect(state.marked).toEqual([]);
    expect(state.query).toBe("lua");
    ({ state, effect } = press(state, [{ id: "panel.close" }]));
    expect(effect).toBeNull();
    expect(state.query).toBe("");
    expect(press(state, [{ id: "panel.close" }]).effect).toEqual({ type: "close" });
  });

  test("Enter with marks opens the set here, t in background tabs, w asks where", () => {
    const { state } = press(work(), [
      { id: "panel.mark" },
      { id: "panel.last" },
      { id: "panel.up" },
    ]);
    const marked = press(state, [{ id: "panel.mark" }]).state;
    expect(marked.marked).toEqual(["work", "lua"]);
    expect(press(marked, [{ id: "panel.open" }]).effect).toEqual({
      type: "openSet",
      guids: ["work", "lua"],
      where: "current",
    });
    expect(press(marked, [{ id: "bookmarks.open_tab" }]).effect).toEqual({
      type: "openSet",
      guids: ["work", "lua"],
      where: "background",
    });
    expect(press(marked, [{ id: "bookmarks.open_in_workspace" }]).effect).toEqual({
      type: "target",
      guids: ["work", "lua"],
    });
    // An open range is marked first, as in the side panel.
    const ranged = press(at("lua"), [{ id: "panel.visual" }, { id: "panel.up" }]).state;
    expect(press(ranged, [{ id: "panel.open" }]).effect).toEqual({
      type: "openSet",
      guids: ["Work2", "lua"],
      where: "current",
    });
  });

  test("t on a folder opens its bookmarks; w asks where for the highlighted row", () => {
    expect(press(at("work"), [{ id: "bookmarks.open_tab" }]).effect).toEqual({
      type: "openSet",
      guids: ["work"],
      where: "background",
    });
    expect(press(at("work"), [{ id: "bookmarks.open_in_workspace" }]).effect).toEqual({
      type: "target",
      guids: ["work"],
    });
    expect(press(at("lua"), [{ id: "bookmarks.open_in_workspace" }]).effect).toEqual({
      type: "target",
      guids: ["lua"],
    });
    // Without marks, t on a bookmark is as before.
    expect(press(at("lua"), [{ id: "bookmarks.open_tab" }]).effect).toMatchObject({
      type: "open",
      where: "tab",
    });
  });

  test("d, m, r and y ignore marks", () => {
    const s = press(work(), [{ id: "panel.mark" }]).state;
    const jira = { ...s, selected: s.rows.findIndex((r) => r.guid === "jira") };
    expect(press(jira, [{ id: "bookmarks.delete" }]).effect).toMatchObject({ guid: "jira" });
    expect(press(jira, [{ id: "panel.move" }]).effect).toMatchObject({ guid: "jira" });
    expect(press(jira, [{ id: "bookmarks.rename" }]).effect).toMatchObject({ guid: "jira" });
    expect(press(jira, [{ id: "bookmarks.yank" }]).effect).toEqual({
      type: "yank",
      url: "https://jira.example/",
    });
    expect(press(jira, [{ id: "bookmarks.open_vsplit" }]).effect).toMatchObject({
      type: "open",
      where: "vertical",
    });
  });

  test("marks survive the filter, a fold and a refresh; a bookmark gone drops its mark", () => {
    let { state } = press(work(), [{ id: "panel.mark" }]);
    state = setBookmarksQuery(state, "jira");
    expect(state.marked).toEqual(["work"]);
    state = setBookmarksQuery(state, "");
    state = { ...state, selected: state.rows.findIndex((r) => r.guid === "work") };
    ({ state } = press(state, [{ id: "bookmarks.collapse" }]));
    expect(state.expanded).toEqual([]);
    expect(state.marked).toEqual(["work"]);
    expect(refreshBookmarks(state, root).marked).toEqual(["work"]);
    const without = fromPlaces({ ...places, children: places.children.slice(1) });
    expect(refreshBookmarks(state, without).marked).toEqual([]);
    expect(openBookmarks(root).marked).toEqual([]);
  });
});
