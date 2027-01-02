// docs/specs/bookmark-folder-open.md, delivery 1: `:bookmarkfolder <path>` opens the bookmark
// picker over one folder's bookmarks and its subfolders' (behaviours 1 to 4). The path names the
// folder exactly, as quick add resolves it (decision 2); it is never matched fuzzily.
import { describe, test, expect } from "vitest";
import {
  BOOKMARK_FOLDER_QUOTE_MAX,
  bookmarkFolderItems,
  bookmarkFolderPaths,
  bookmarkFolderView,
  bookmarkSetNotice,
  bookmarkSetQuestion,
  bookmarkSetTargets,
  folderViewKey,
  markedText,
  NEW_WORKSPACE_ROW,
  panelSetItems,
  panelSetName,
  planBookmarkSet,
  resolveSetTarget,
  setTargetTitle,
  setWorkspaceName,
  splitFolderTarget,
} from "../src/ui/bookmark-folder.ts";
import { fromPlaces, PLACES_ROOTS, workspaceTree } from "../src/ui/bookmarks.ts";
import { filterItems, openPicker, pickerKey, pickerSelection } from "../src/ui/picker.ts";
import { completeCommandLine, parseCommandLine } from "../src/keys/cmdline.ts";
import { ACTIONS } from "../src/keys/actions.ts";
import { DEFAULT_CONFIG } from "../src/config/defaults.ts";
import { AGENT_KEY_ACTIONS, parseAgentKeys } from "../src/agent/agent-keys.ts";
import { createWorkspaces } from "../src/workspaces/workspaces.ts";
import { workspaceItems } from "../src/ui/picker.ts";

import type { Folder, PlacesItem } from "../src/ui/bookmarks.ts";
import type { PickerState } from "../src/ui/picker.ts";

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

  describe("a top folder named with @ opens from its completed path", () => {
    const tree = workspaceTree(
      fromPlaces(
        folder("root________", "", [
          folder(PLACES_ROOTS.toolbar, "toolbar", [
            folder("fx", "x", [
              folder("fa", "@at", [
                bm("a1", "At page", "https://at.example/"),
                folder("fs", "sub", [bm("a2", "Sub page", "https://sub.example/")]),
              ]),
            ]),
          ]),
        ]),
        "toolbar",
      ),
      { id: "9", name: "x" },
    );
    const atTrees = { current: tree, workspaces: [{ name: "x", tree }] };

    test(":bookmarkfolder opens each path tab completion offers", () => {
      const paths = bookmarkFolderPaths(atTrees);
      expect(paths).toEqual(["\\@at", "\\@at/sub"]);
      const views = paths.map((p) => bookmarkFolderView(atTrees, p));
      expect(views.map((v) => (v.kind === "view" ? v.name : v.text))).toEqual(["@at", "sub"]);
    });

    test(":bookmarkfoldertabs reads the completed path before a target", () => {
      expect(splitFolderTarget(atTrees, "\\@at +")).toEqual({ path: "\\@at", target: "+" });
      expect(splitFolderTarget(atTrees, "\\@at/sub +")).toEqual({
        path: "\\@at/sub",
        target: "+",
      });
    });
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
    expect(AGENT_KEY_ACTIONS.has("bookmark.open_folder_tabs")).toBe(false);
    // Delivery 4: the bookmarks panel's `w`, and its marks.
    expect(AGENT_KEY_ACTIONS.has("bookmarks.open_in_workspace")).toBe(false);
    expect(AGENT_KEY_ACTIONS.has("panel.mark")).toBe(false);
    expect(AGENT_KEY_ACTIONS.has("panel.visual")).toBe(false);
    expect(parseAgentKeys(":bookmarkfolder reading<CR>").ok).toBe(false);
    expect(parseAgentKeys(":bookmarkfoldertabs reading<CR>").ok).toBe(false);
  });
});

/** The folder view over `reading`, as the host opens it (type-first). */
function readingView(): PickerState {
  const v = view("reading");
  if (v.kind !== "view") throw new Error("no view");
  return openPicker(v.items, { typeFirst: true });
}

/** Keys in order through the view, from no marks. */
function press(keys: string[], state = readingView(), marks: ReadonlySet<string> = new Set()) {
  let effect = null as ReturnType<typeof folderViewKey>["effect"];
  for (const key of keys) {
    ({ state, marks, effect } = folderViewKey(state, marks, key));
  }
  return { state, marks, effect };
}
const selectedId = (s: PickerState) =>
  (pickerSelection(s)?.item as { bookmarkId: string } | undefined)?.bookmarkId;

describe("folderViewKey: marks (behaviour 5)", () => {
  test("ctrl+space marks and moves down; ctrl+a marks all shown, then unmarks", () => {
    const one = press(["ctrl+space"]);
    expect([...one.marks]).toEqual(["r1"]);
    expect(selectedId(one.state)).toBe("r2");
    // Again on a marked row unmarks it.
    const back = press(["ctrl+space", "up", "ctrl+space"]);
    expect([...back.marks]).toEqual([]);
    expect(selectedId(back.state)).toBe("r2");
    // At the last row it stays there.
    const last = press(["up", "ctrl+space"], press(["down", "down", "down"]).state);
    expect(selectedId(last.state)).toBe("r4");
    const all = press(["ctrl+space", "ctrl+a"]);
    expect([...all.marks].sort()).toEqual(["r1", "r2", "r3", "r4"]);
    expect(press(["ctrl+a", "ctrl+a"]).marks.size).toBe(0);
    // ctrl+space and ctrl+a type nothing.
    expect(press(["ctrl+space", "ctrl+a"]).state.query).toBe("");
  });

  test("marks survive narrowing", () => {
    const narrowed = press(["ctrl+space", "d", "e", "e", "p"]);
    expect(
      narrowed.state.matches.map((m) => (m.item as { bookmarkId: string }).bookmarkId),
    ).toEqual(["r2"]);
    expect([...narrowed.marks]).toEqual(["r1"]);
    // ctrl+a marks only the rows shown, and the hidden mark stays.
    const all = press(["ctrl+a"], narrowed.state, narrowed.marks);
    expect([...all.marks].sort()).toEqual(["r1", "r2"]);
    // Every row shown marked: ctrl+a unmarks those shown only.
    expect([...press(["ctrl+a"], all.state, all.marks).marks]).toEqual(["r1"]);
    // Nothing shown: nothing changes.
    const none = press(["x", "x", "x", "ctrl+a", "ctrl+space"], narrowed.state, narrowed.marks);
    expect([...none.marks]).toEqual(["r1"]);
  });

  test("the head says how many are marked", () => {
    expect(markedText(0)).toBe("");
    expect(markedText(3)).toBe("3 marked");
  });

  test("other pickers' keys are the picker's own", () => {
    const s = readingView();
    expect(folderViewKey(s, new Set(), "ctrl+n")).toEqual({
      ...pickerKey(s, "ctrl+n"),
      marks: new Set(),
    });
    expect(press(["esc"]).effect).toEqual({ type: "close" });
  });
});

describe("folderViewKey: Enter (behaviours 4 and 8)", () => {
  test("Enter without marks opens the selected row as before", () => {
    expect(press(["down", "enter"]).effect).toEqual({ type: "select", id: "r2" });
  });

  test("a set is in tree order whatever the marking order", () => {
    const marked = press(["down", "down", "ctrl+space", "up", "up", "up", "ctrl+space", "enter"]);
    expect(marked.effect).toEqual({ type: "openSet", ids: ["r1", "r3"] });
    // A mark the query hides is in the set.
    expect(press(["ctrl+space", "t", "h", "r", "ctrl+space", "enter"]).effect).toEqual({
      type: "openSet",
      ids: ["r1", "r3"],
    });
  });
});

describe("planBookmarkSet (behaviour 13)", () => {
  const row = (id: string, url: string | null, listed = url ?? "") => ({
    id,
    title: id.toUpperCase(),
    listed,
    url,
  });

  test("a set leaves out bookmarklets and unopenable addresses and counts them", () => {
    const plan = planBookmarkSet(
      [
        row("a", "https://a.example/"),
        row("b", "javascript:alert(1)"),
        row("c", "data:text/html,hi"),
        row("d", "file:///tmp/x.html"),
        row("e", "  JavaScript:void(0)"),
      ],
      [],
    );
    expect(plan.open.map((b) => b.id)).toEqual(["a", "d"]);
    expect(plan).toMatchObject({ alreadyOpen: 0, skipped: 3 });
  });

  test("a bookmark gone or changed since it was listed is skipped", () => {
    const plan = planBookmarkSet(
      [row("a", null, "https://a.example/"), row("b", "https://b.example/2", "https://b.example/")],
      [],
    );
    expect(plan).toEqual({ open: [], alreadyOpen: 0, skipped: 2 });
  });

  test("a bookmark already open in the target is left out on an exact address match, the fragment aside", () => {
    const plan = planBookmarkSet(
      [
        row("a", "https://a.example/page"),
        row("b", "https://b.example/page#top"),
        row("c", "https://c.example/"),
        // Twice in one set: opened once.
        row("d", "https://c.example/#again"),
      ],
      ["https://a.example/page#section", "https://b.example/page"],
    );
    expect(plan.open.map((b) => b.id)).toEqual(["c"]);
    expect(plan).toMatchObject({ alreadyOpen: 3, skipped: 0 });
    expect(plan.open[0]).toEqual({ id: "c", title: "C", url: "https://c.example/" });
  });

  test("another page of the same site is not a match", () => {
    const plan = planBookmarkSet(
      [row("a", "https://a.example/"), row("b", "https://a.example/page?x=1")],
      ["https://a.example/page", "https://a.example/other", "http://a.example/"],
    );
    expect(plan.open.map((b) => b.id)).toEqual(["a", "b"]);
    expect(plan.alreadyOpen).toBe(0);
  });
});

describe("bookmarkSetNotice (behaviour 14)", () => {
  test("the notice names opened, already open and skipped", () => {
    const one = { id: "a", title: "A", url: "https://a.example/" };
    const five = Array(5).fill(one);
    expect(bookmarkSetNotice("reading", { open: five, alreadyOpen: 0, skipped: 0 })).toBe(
      'opened 5 in "reading"',
    );
    expect(bookmarkSetNotice("reading", { open: five.slice(2), alreadyOpen: 2, skipped: 1 })).toBe(
      'opened 3 in "reading", 2 already open, 1 skipped',
    );
    expect(bookmarkSetNotice("work", { open: [one], alreadyOpen: 0, skipped: 4 })).toBe(
      'opened 1 in "work", 4 skipped',
    );
    expect(bookmarkSetNotice("reading", { open: [], alreadyOpen: 2, skipped: 1 })).toBe(
      "nothing to open: 2 already open, 1 skipped",
    );
    expect(bookmarkSetNotice("reading", { open: [], alreadyOpen: 0, skipped: 1 })).toBe(
      "nothing to open: 1 skipped",
    );
  });
});

describe("bookmarkSetQuestion (behaviours 15 and 16)", () => {
  const ask = (count: number, more: Partial<Parameters<typeof bookmarkSetQuestion>[0]> = {}) =>
    bookmarkSetQuestion({
      count,
      name: "reading",
      warnOnOpen: true,
      maxOpenBeforeWarn: 15,
      agent: false,
      ...more,
    });

  test("a set of maxOpenBeforeWarn tabs asks, one fewer does not, and warnOnOpen off never asks", () => {
    expect(ask(15)).toBe('open 15 tabs in "reading"? y/N');
    expect(ask(23)).toBe('open 23 tabs in "reading"? y/N');
    expect(ask(14)).toBeNull();
    expect(ask(4, { maxOpenBeforeWarn: 4 })).toBe('open 4 tabs in "reading"? y/N');
    expect(ask(500, { warnOnOpen: false })).toBeNull();
  });

  test("a set of two or more in the agent workspace always asks", () => {
    const agent = { agent: true, name: "agent", warnOnOpen: false };
    expect(ask(2, agent)).toBe('open 2 tabs in "agent"? Agents you allow can read them there. y/N');
    expect(ask(40, { ...agent, warnOnOpen: true })).toBe(
      'open 40 tabs in "agent"? Agents you allow can read them there. y/N',
    );
    expect(ask(1, agent)).toBeNull();
  });
});

describe(":bookmarkfoldertabs", () => {
  test("parses its path and has no default key", () => {
    expect(parseCommandLine(":bookmarkfoldertabs reading list")).toEqual({
      kind: "run",
      command: "bookmarkfoldertabs",
      action: { id: "bookmark.open_folder_tabs" },
      text: "reading list",
    });
    expect(parseCommandLine(":open_bookmark_folder_tabs")).toMatchObject({
      action: { id: "bookmark.open_folder_tabs" },
    });
    const def = ACTIONS.find((a) => a.id === "bookmark.open_folder_tabs");
    expect(def?.name).toBe("open_bookmark_folder_tabs");
    expect(def?.group).toBe("Bookmarks");
    expect(JSON.stringify(DEFAULT_CONFIG)).not.toContain("bookmarkfoldertabs");
    expect(JSON.stringify(DEFAULT_CONFIG)).not.toContain("open_bookmark_folder_tabs");
  });

  test("Tab completes its folder paths", () => {
    const values = completeCommandLine("bookmarkfoldertabs rea", {
      args: { bookmarkfolder: bookmarkFolderPaths(trees) },
    }).candidates.map((c) => c.value);
    expect(values[0]).toBe("bookmarkfoldertabs reading");
  });
});

describe("folderViewKey: ctrl+o (behaviour 9)", () => {
  test("ctrl+o asks for a target for the marked rows in tree order, or the selected row", () => {
    expect(
      press(["down", "down", "ctrl+space", "up", "up", "up", "ctrl+space", "ctrl+o"]).effect,
    ).toEqual({ type: "target", ids: ["r1", "r3"] });
    expect(press(["down", "ctrl+o"]).effect).toEqual({ type: "target", ids: ["r2"] });
    // Nothing shown and nothing marked: nothing to open.
    expect(press(["x", "x", "x", "ctrl+o"]).effect).toBe(null);
    // ctrl+o types nothing.
    expect(press(["ctrl+o"]).state.query).toBe("");
  });

  test("the target picker's heading counts the bookmarks", () => {
    expect(setTargetTitle(1)).toBe("open 1 bookmark in");
    expect(setTargetTitle(3)).toBe("open 3 bookmarks in");
  });
});

/** A window's workspaces: work (active), home, the agent's, and one named only by digits. */
const model = () => {
  const m = createWorkspaces([
    { name: "work", container: "c1", id: "w-work" },
    { name: "home", container: "c2", id: "w-home" },
    { name: "agent", container: "c3", id: "w-agent" },
    { name: "2024", container: "c4", id: "w-2024" },
  ]);
  return m;
};
const AGENT = "w-agent";

describe("bookmarkSetTargets (behaviours 9 and 10)", () => {
  const rows = (folderName: string) =>
    bookmarkSetTargets(
      workspaceItems(model(), () => false, AGENT),
      folderName,
    );

  test("the target list has the new-workspace row unless the name exists, and no agent or private row", () => {
    const list = rows("reading");
    expect(list.map((r) => r.display)).toEqual([
      "work",
      "home",
      "2024",
      '+ new workspace "reading"',
    ]);
    expect(list[0]?.active).toBe(true);
    const last = list.at(-1);
    expect(last?.workspaceId).toBe(NEW_WORKSPACE_ROW);
    expect(last?.workspaceName).toBe("reading");
    // A workspace of the folder's name is in the list, so no row makes one.
    expect(rows("home").map((r) => r.display)).toEqual(["work", "home", "2024"]);
    // Nor for the agent workspace's name, which is not listed and cannot be made again.
    expect(rows("agent").map((r) => r.display)).toEqual(["work", "home", "2024"]);
  });

  test("a folder name the workspace rules refuse gives ws-N", () => {
    expect(setWorkspaceName("reading")).toBe("reading");
    expect(setWorkspaceName("  reading  ")).toBe("reading");
    expect(setWorkspaceName("2024")).toBe(null);
    expect(setWorkspaceName("   ")).toBe(null);
    expect(setWorkspaceName("x".repeat(33))).toBe(null);
    expect(setWorkspaceName("a\u0007b")).toBe(null);
    const list = rows("2025");
    expect(list.at(-1)?.display).toBe("+ new workspace");
    expect(list.at(-1)?.workspaceName).toBe("");
  });
});

describe(":bookmarkfoldertabs <path> <target> (behaviour 11)", () => {
  const split = (text: string) => splitFolderTarget(trees, text);

  test("the whole text names a folder first, else its last word is the target", () => {
    expect(split("reading")).toEqual({ path: "reading", target: null });
    expect(split("reading +")).toEqual({ path: "reading", target: "+" });
    expect(split("reading  +home ")).toEqual({ path: "reading", target: "+home" });
    expect(split("reading/deep 2")).toEqual({ path: "reading/deep", target: "2" });
    expect(split("@home/reading work")).toEqual({ path: "@home/reading", target: "work" });
    // A whole text that names a folder is never split: the last word stays in the path.
    expect(split("reading/deep")).toEqual({ path: "reading/deep", target: null });
    expect(split("Slash\\/name")).toEqual({ path: "Slash\\/name", target: null });
    // An empty folder is still a folder: its own refusal says it is empty.
    expect(split("empty +")).toEqual({ path: "empty", target: "+" });
    // Neither reads as a folder: the whole text, so the refusal names what was typed.
    expect(split("readin +")).toEqual({ path: "readin +", target: null });
    expect(split("")).toEqual({ path: "", target: null });
  });

  const resolve = (target: string | null, folderName = "reading") =>
    resolveSetTarget(target, { model: model(), agentId: AGENT, folderName });

  test(":bookmarkfoldertabs reads a name, a number, +name and +", () => {
    expect(resolve(null)).toEqual({ kind: "here" });
    expect(resolve("home")).toEqual({ kind: "workspace", id: "w-home", name: "home" });
    expect(resolve("2")).toEqual({ kind: "workspace", id: "w-home", name: "home" });
    // A workspace named by digits is read by its name first, as :wsmove reads it.
    expect(resolve("2024")).toEqual({ kind: "workspace", id: "w-2024", name: "2024" });
    // The current workspace is here: after the current tab, no switch.
    expect(resolve("work")).toEqual({ kind: "here" });
    expect(resolve("1")).toEqual({ kind: "here" });
    expect(resolve("+home")).toEqual({ kind: "workspace", id: "w-home", name: "home" });
    expect(resolve("+later")).toEqual({ kind: "new", name: "later" });
    expect(resolve("+")).toEqual({ kind: "new", name: "reading" });
    expect(resolve("+", "home")).toEqual({ kind: "workspace", id: "w-home", name: "home" });
    expect(resolve("+", "work")).toEqual({ kind: "here" });
    // The folder's name refused by the workspace rules: ws-N.
    expect(resolve("+", "2025")).toEqual({ kind: "new", name: null });
  });

  test("a plain unknown name is an error", () => {
    expect(resolve("later")).toEqual({
      kind: "refuse",
      text: 'bookmark folder: no workspace "later"',
    });
    expect(resolve("9")).toEqual({ kind: "refuse", text: 'bookmark folder: no workspace "9"' });
    // +name that the workspace rules refuse is refused before anything is asked.
    expect(resolve("+42")).toEqual({
      kind: "refuse",
      text: 'bookmark folder: "42" cannot name a workspace',
    });
  });

  test("the agent workspace is never a target, and a private window has none", () => {
    const agent = {
      kind: "refuse",
      text: "bookmark folder: the agent workspace is not a target: open the set from inside it",
    };
    expect(resolve("agent")).toEqual(agent);
    expect(resolve("3")).toEqual(agent);
    expect(resolve("+agent")).toEqual(agent);
    expect(resolve("+", "agent")).toEqual(agent);
    const priv = { kind: "refuse", text: "private: bookmarks open in this private window only" };
    expect(resolveSetTarget("home", { model: null, agentId: AGENT, folderName: "x" })).toEqual(
      priv,
    );
    expect(resolveSetTarget("+", { model: null, agentId: AGENT, folderName: "x" })).toEqual(priv);
    expect(resolveSetTarget(null, { model: null, agentId: AGENT, folderName: "x" })).toEqual({
      kind: "here",
    });
  });
});

// Delivery 4: a set made in the bookmarks panel, from marked bookmarks and folders.
describe("the bookmarks panel's set", () => {
  test("its rows are the marked bookmarks and the marked folders' bookmarks, in tree order", () => {
    const rows = panelSetItems(work.tree, ["r3", "fd", "w0", "r1"]);
    expect(rows.map((r) => r.bookmarkId)).toEqual(["w0", "r1", "r2", "r3"]);
    expect(rows[1]).toMatchObject({ title: "Article one", listed: "https://one.example/a" });
    expect(panelSetItems(work.tree, ["fr"]).map((r) => r.bookmarkId)).toEqual([
      "r1",
      "r2",
      "r3",
      "r4",
    ]);
    expect(panelSetItems(work.tree, ["fe"])).toEqual([]);
  });

  test("its new workspace is named after the deepest folder that holds the whole set", () => {
    expect(panelSetName(work.tree, ["fr"])).toBe("reading");
    expect(panelSetName(work.tree, ["r1", "r3"])).toBe("reading");
    expect(panelSetName(work.tree, ["r2", "r3"])).toBe("reading");
    expect(panelSetName(work.tree, ["fd"])).toBe("deep");
    expect(panelSetName(work.tree, ["r2"])).toBe("deep");
    // Across folders of the workspace: the workspace's own folder, named after it.
    expect(panelSetName(work.tree, ["w0", "r1"])).toBe("work");
    expect(panelSetName(work.tree, ["fr", "fs"])).toBe("work");
    // The Bookmarks Toolbar's own top has no name: the row then makes a ws-N.
    expect(panelSetName(toolbar, ["t1", "fw"])).toBe("");
  });
});
