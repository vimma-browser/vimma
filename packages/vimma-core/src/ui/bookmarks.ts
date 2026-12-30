/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The bookmarks panel and quick add (docs/specs/bookmarks.md): paths, the tree as rows, the
 * filter and the panel's keys, as pure functions over a tree the host reads from Places
 * (PlacesUtils.promiseBookmarksTree). The host renders it (ui/bookmarks-panel.mts).
 */
import { scoreField } from "./picker.ts";
import { inMarkRange, panelMove, toggleMark, withRangeMarked } from "./sidepanel.ts";
import { asParsedUrl } from "../text/unsafe-chars.ts";

/** Places' root folder guids (toolkit/components/places/Bookmarks.sys.mjs). */
export const PLACES_ROOTS = Object.freeze({
  menu: "menu________",
  toolbar: "toolbar_____",
  unfiled: "unfiled_____",
  mobile: "mobile______",
});

/** The most rows the panel keeps in the DOM at once (spec decision 9). */
export const RENDER_CAP = 100;

/** Places' item types (nsINavBookmarksService.TYPE_*). */
const TYPE_BOOKMARK = 1;
const TYPE_FOLDER = 2;

export type Bookmark = {
  readonly guid: string;
  readonly kind: "bookmark";
  readonly title: string;
  readonly url: string;
};
/** `root`: one of Places' roots, which cannot be renamed, moved or deleted. */
export type Folder = {
  readonly guid: string;
  readonly kind: "folder";
  readonly title: string;
  readonly root?: "menu" | "toolbar" | "other" | "mobile" | "workspace";
  readonly children: readonly Node[];
};
export type Node = Bookmark | Folder;
/**
 * One line of the panel. `title` is what it shows (a bookmark without one shows its URL);
 * `parent` the folder it is in; `path` that folder's path (shown by the filter's flat list);
 * `size` a folder's item count.
 */
export type Row = {
  readonly guid: string;
  readonly kind: "bookmark" | "folder";
  readonly title: string;
  readonly url: string;
  readonly depth: number;
  readonly open: boolean;
  readonly size: number;
  readonly parent: string;
  readonly path: string;
  readonly root: boolean;
};
/**
 * `marked`: the guids of the marked rows, bookmarks and folders, in the order they were marked;
 * a mark outlives the rows the filter or a fold shows. `anchor`: the guid of the row an open `V`
 * range started on, else null (docs/specs/bookmark-folder-open.md behaviour 6).
 */
export type BookmarksState = {
  readonly tree: Folder;
  readonly expanded: readonly string[];
  readonly query: string;
  readonly rows: readonly Row[];
  readonly selected: number;
  readonly marked: readonly string[];
  readonly anchor: string | null;
};
export type BookmarksEffect =
  | { type: "open"; url: string; where: "current" | "tab" | "vertical" | "horizontal" }
  | { type: "add" | "add_folder"; folder: string }
  | { type: "rename"; guid: string; title: string }
  | { type: "move"; guid: string; from: string }
  | { type: "delete"; guid: string; kind: "bookmark" | "folder"; title: string; count: number }
  | { type: "yank"; url: string }
  | { type: "run"; guid: string; url: string }
  | { type: "refuse"; text: string }
  | { type: "filter" }
  | { type: "close" }
  // docs/specs/bookmark-folder-open.md behaviours 8 and 9: the bookmarks the marked rows (or a
  // folder row) stand for, opened here, in background tabs, or where the target picker says.
  | { type: "openSet"; guids: string[]; where: "current" | "background" }
  | { type: "target"; guids: string[] };

/**
 * A typed path: folders, then the bookmark's title; `leaf` is null after a trailing `/`.
 * Segments are trimmed and empty ones dropped; `\/` is a slash in a name, `\\` a backslash.
 */
export function parseBookmarkPath(text: string): { folders: string[]; leaf: string | null } {
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\\" && (next === "/" || next === "\\")) {
      cur += next;
      i++;
    } else if (c === "/") {
      parts.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  const last = cur.trim();
  const folders = parts.map((p) => p.trim()).filter(Boolean);
  return { folders, leaf: last || null };
}

/** The names as a path parseBookmarkPath reads back. */
export function formatBookmarkPath(names: readonly string[]) {
  return names.map((n) => n.replace(/\\/g, "\\\\").replace(/\//g, "\\/")).join("/");
}

/** what promiseBookmarksTree gives */
export type PlacesItem = {
  guid?: string;
  typeCode?: number;
  title?: string;
  uri?: string;
  children?: PlacesItem[];
};

function convert(item: PlacesItem): Node | null {
  if (item.typeCode === TYPE_BOOKMARK && item.uri) {
    return Object.freeze({
      guid: String(item.guid),
      kind: "bookmark",
      title: item.title ?? "",
      url: item.uri,
    });
  }
  if (item.typeCode === TYPE_FOLDER) return folderOf(item);
  return null; // separators
}

function folderOf(
  item: PlacesItem,
  extra: { title?: string; root?: Folder["root"] } = {},
  before: Node[] = [],
): Folder {
  // Stryker disable next-line ArrayDeclaration: convert reads anything but a bookmark or a folder as null
  const children = (item.children ?? []).map(convert).filter((n) => n !== null);
  return Object.freeze({
    guid: String(item.guid),
    kind: "folder",
    title: item.title ?? "",
    ...extra,
    children: Object.freeze([...before, ...children]),
  });
}

/**
 * What the panel is rooted at (config `[bookmarks] root`, spec decisions 2 and 11): the current
 * workspace's folder in the Bookmarks Toolbar, the toolbar's contents, or every bookmark under
 * the Menu.
 */
export type BookmarksRoot = "workspace" | "toolbar" | "all";
export const BOOKMARKS_ROOTS = Object.freeze<BookmarksRoot[]>(["workspace", "toolbar", "all"]);

/**
 * Our tree from Places' (promiseBookmarksTree of the places root), spec decision 2.
 * `"toolbar"`: the Bookmarks Toolbar folder, its bookmarks and subfolders at the top, with no
 * root folder around them (`"workspace"` too: workspaceTree then picks a folder of it). `"all"`:
 * the Menu, with the toolbar, Other Bookmarks and (when not empty) mobile roots as its first
 * folders.
 */
// Stryker disable next-line StringLiteral: any root but "toolbar" and "workspace" reads as "all"
export function fromPlaces(places: PlacesItem, root: BookmarksRoot = "all"): Folder {
  // Stryker disable next-line ArrayDeclaration: a child without a root's guid is never found
  const kids = places.children ?? [];
  const find = (guid: string) => kids.find((k) => k.guid === guid);
  if (root === "toolbar" || root === "workspace") {
    const bar = find(PLACES_ROOTS.toolbar) ?? { guid: PLACES_ROOTS.toolbar, typeCode: TYPE_FOLDER };
    return folderOf(bar, { title: "", root: "toolbar" });
  }
  const roots: Folder[] = [];
  for (const [guid, name] of [
    [PLACES_ROOTS.toolbar, "toolbar"],
    [PLACES_ROOTS.unfiled, "other"],
    [PLACES_ROOTS.mobile, "mobile"],
  ] satisfies [string, "toolbar" | "other" | "mobile"][]) {
    const item = find(guid);
    if (!item) continue;
    if (name === "mobile" && !item.children?.length) continue;
    roots.push(folderOf(item, { title: name, root: name }));
  }
  const menu = find(PLACES_ROOTS.menu) ?? { guid: PLACES_ROOTS.menu, typeCode: TYPE_FOLDER };
  return folderOf(menu, { title: "", root: "menu" }, roots);
}

/** A node and the folder it is in. */
type Entry<N extends Node = Node> = { node: N; parent: Folder | null };

/**
 * The index as callers read it: `get` takes the kind of node the caller knows the guid to be,
 * which the JSDoc casts on its result said before.
 */
interface NodeIndex {
  get<N extends Node = Node>(guid: string): Entry<N> | undefined;
  has(guid: string): boolean;
}

/** Every node with its parent folder, by guid. */
function indexOf(tree: Folder): Map<string, Entry> {
  const map = new Map<string, Entry>([[tree.guid, { node: tree, parent: null }]]);
  const walk = (f: Folder) => {
    for (const c of f.children) {
      map.set(c.guid, { node: c, parent: f });
      if (c.kind === "folder") walk(c);
    }
  };
  walk(tree);
  return map;
}

const indexes = new WeakMap<Folder, Map<string, Entry>>();

function index(tree: Folder): NodeIndex {
  let i = indexes.get(tree);
  // Stryker disable next-line ConditionalExpression: a cache; indexOf builds an equal map each time
  if (!i) indexes.set(tree, (i = indexOf(tree)));
  return i as NodeIndex;
}

/** The tree's top folder as prompts name it ("add in bookmarks toolbar/"). */
export function rootLabel(tree: Folder) {
  if (tree.root === "workspace") return `@${formatBookmarkPath([tree.title])}`;
  return tree.root === "toolbar" ? "bookmarks toolbar" : "bookmarks menu";
}

/** A workspace as the bookmarks see it: `folder` is the guid it stored, if any. */
export type BookmarksWorkspace = {
  readonly id: string;
  readonly name: string;
  readonly folder?: string | null;
};

const PENDING = "vimma-ws:";

/**
 * The guid of workspace `ws`'s folder in the toolbar (`fromPlaces(places, "toolbar")`): the
 * folder it stored when that is still at the toolbar's top, else the first one there named
 * after it (made outside Vimma, or before the link), else null (spec decision 11).
 */
export function workspaceFolderGuid(toolbar: Folder, ws: BookmarksWorkspace): string | null {
  const folders = toolbar.children.filter((c) => c.kind === "folder");
  if (ws.folder && folders.some((f) => f.guid === ws.folder)) return ws.folder;
  return folders.find((f) => f.title === ws.name)?.guid ?? null;
}

/** @param guid  a workspaceTree's guid before its folder exists */
export const isPendingFolder = (guid: string) => guid.startsWith(PENDING);

/** @param guid  a pending guid's workspace id */
export const pendingWorkspaceId = (guid: string) => guid.slice(PENDING.length);

/**
 * The panel's tree for workspace `ws`: its folder's contents at the top, titled with the
 * workspace's name. Without a folder yet, an empty tree with a pending guid, which the host
 * turns into the folder on the first add.
 */
export function workspaceTree(toolbar: Folder, ws: BookmarksWorkspace): Folder {
  const guid = workspaceFolderGuid(toolbar, ws);
  // Stryker disable next-line OptionalChaining: workspaceFolderGuid gives only a folder of the toolbar
  const found = guid ? index(toolbar).get<Folder>(guid)?.node : null;
  return Object.freeze({
    guid: guid ?? `${PENDING}${ws.id}`,
    kind: "folder",
    title: ws.name,
    root: "workspace",
    children: found?.children ?? Object.freeze([]),
  });
}

/** A path that starts with `@name/` is in workspace `name`'s folder; `\@` is a plain `@`. */
export function splitWorkspacePath(text: string): { workspace: string | null; rest: string } {
  const { workspace, rest } = splitAt(text);
  return { workspace, rest };
}

/** splitWorkspacePath, and whether the name's `/` was typed. */
function splitAt(text: string) {
  const t = text.trimStart();
  // Stryker disable next-line BooleanLiteral: slash is read only after a workspace's name
  if (t.startsWith("\\@")) return { workspace: null, rest: t.slice(1), slash: false };
  if (!t.startsWith("@")) return { workspace: null, rest: text, slash: false };
  let name = "";
  let i = 1;
  for (; i < t.length; i++) {
    const c = t[i];
    const next = t[i + 1];
    if (c === "\\" && (next === "/" || next === "\\")) {
      name += next;
      i++;
    } else if (c === "/") break;
    else name += c;
  }
  return { workspace: name.trim(), rest: t.slice(i + 1), slash: i < t.length };
}

/**
 * Tab completion for a path from folder `base` of the current workspace's tree, or, after `@`,
 * a workspace's name, then that workspace's folders.
 */
export function completeWorkspacePath(
  trees: { current: Folder; workspaces: readonly { name: string; tree: Folder }[] },
  base: string,
  text: string,
): string[] {
  const { workspace, rest, slash } = splitAt(text);
  if (workspace === null) return completeFolder(trees.current, base, text);
  if (!slash) {
    const lower = workspace.toLowerCase();
    return trees.workspaces
      .filter((w) => w.name.toLowerCase().startsWith(lower))
      .map((w) => `@${formatBookmarkPath([w.name])}/`);
  }
  const target = trees.workspaces.find((w) => w.name === workspace);
  if (!target) return [];
  const head = `@${formatBookmarkPath([target.name])}/`;
  return completeFolder(target.tree, target.tree.guid, rest).map((c) => head + c);
}

/** Whether `guid` is the tree's top folder or anything under it. */
export function inTree(tree: Folder, guid: string) {
  return index(tree).has(guid);
}

/** A folder's names from the top (the top folder itself: []). */
export function folderPath(tree: Folder, guid: string): string[] {
  const idx = index(tree);
  const names: string[] = [];
  for (let e = idx.get(guid); e?.parent; e = idx.get(e.parent.guid)) names.unshift(e.node.title);
  return names;
}

/**
 * The child folder of `parent` named `name`: exactly, else case-insensitively when only one
 * matches.
 */
function childFolder(parent: Folder, name: string): Folder | undefined {
  const folders = parent.children.filter((c) => c.kind === "folder");
  const exact = folders.find((f) => f.title === name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  const loose = folders.filter((f) => f.title.toLowerCase() === lower);
  return loose.length === 1 ? loose[0] : undefined;
}

/**
 * Walks `names` down from folder `base`: the deepest folder that exists, and the names below
 * it still to create.
 */
export function resolveFolders(
  tree: Folder,
  base: string,
  names: readonly string[],
): { guid: string; missing: string[] } {
  const start = index(tree).get(base)?.node;
  let at = start?.kind === "folder" ? start : tree;
  let i = 0;
  for (; i < names.length; i++) {
    const next = childFolder(at, names[i]!);
    if (!next) break;
    at = next;
  }
  return { guid: at.guid, missing: names.slice(i) };
}

/**
 * Tab completion for a path typed relative to folder `base`: the child folders of the folders
 * typed so far whose names start with the last segment, as whole lines ending in `/`.
 */
export function completeFolder(tree: Folder, base: string, text: string): string[] {
  // The last unescaped slash splits the typed folders from the partial name.
  let cut = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "/") cut = i;
  }
  const head = text.slice(0, cut + 1);
  const partial = (parseBookmarkPath(text.slice(cut + 1)).leaf ?? "").toLowerCase();
  const { folders } = parseBookmarkPath(head);
  const { guid, missing } = resolveFolders(tree, base, folders);
  if (missing.length) return [];
  // Stryker disable next-line OptionalChaining: resolveFolders gives only a folder of the tree
  const folder = index(tree).get<Folder>(guid)?.node!;
  return folder.children
    .filter((c) => c.kind === "folder" && c.title.toLowerCase().startsWith(partial))
    .map((c) => `${head}${formatBookmarkPath([c.title])}/`);
}

/** Whether the panel opens this URL (spec decision 6): http(s), file and about: only. */
export function isOpenable(url: string) {
  return /^(https?|file|about):/i.test(url.replace(/[\t\n\r]/g, "").trim());
}

/**
 * Who may run a bookmarklet (config `[bookmarks] bookmarklets`, docs/specs/bookmarklets.md B1):
 * nobody, the user from the bookmarks panel, or the user and, asked each time, an agent.
 */
export type BookmarkletsSetting = "none" | "user" | "agent";
export const BOOKMARKLETS_SETTINGS = Object.freeze<BookmarkletsSetting[]>([
  "none",
  "user",
  "agent",
]);

/**
 * What a stored bookmark's URL is (bookmarklets B4, B5): `"openable"` (decision 6),
 * `"bookmarklet"` (a `javascript:` URL) or `"refused"` (`data:` and everything else). The scheme
 * is read as the URL parser reads it: leading spaces and control characters dropped, tabs and
 * line breaks removed anywhere.
 */
export function bookmarkKind(url: string): "openable" | "bookmarklet" | "refused" {
  // Only the leading run is dropped: trailing characters never change the scheme, and a
  // trailing `[…]+$` alternative backtracks quadratically on a long run of spaces.
  const text = asParsedUrl(url);
  if (isOpenable(text)) return "openable";
  return /^javascript:/i.test(text) ? "bookmarklet" : "refused";
}

/** Why an agent's run is refused below `"agent"` (bookmarklets B13); it names the setting. */
export const AGENTS_OFF =
  'bookmarklets are off for agents: ask the user to set [bookmarks] bookmarklets = "agent" in ' +
  "config.toml";
/** An agent's run of a bookmark that is not a bookmarklet (agent-browser-parity behaviour 2). */
export const AGENT_NOT_BOOKMARKLET =
  "only a bookmarklet can be run: pass the title of one of the user's bookmarklets";
/** Why a bookmarklet does not open in a new tab or pane (B7), naming what runs it instead. */
const RUNS_HERE = Object.freeze({
  panel: "a bookmarklet runs in this page: Enter runs it",
  command: "a bookmarklet runs in this page: :bookmarkopen runs it",
});

export type BookmarkletDecision =
  { kind: "open" } | { kind: "run" } | { kind: "refuse"; text: string };

/**
 * Whether a stored bookmark's URL opens, runs or is refused (bookmarklets B6), for the level in
 * force, who asked and where it would open. The bookmarks panel and the agent's
 * `agent-bookmarklet` both decide here. A bookmarklet runs only in the current page (B7), for
 * the user at `"user"` and `"agent"`, for an agent only at `"agent"` (B13); `data:` and other
 * schemes never (B5). An agent only ever runs bookmarklets through this, never opens a page.
 * An unknown level counts as `"none"`. `from` only words the refusal of a new tab or pane: the
 * panel's Enter, or `:bookmarkopen` (docs/specs/bookmark-open.md), runs it.
 */
export function bookmarkletDecision({
  url,
  setting,
  by,
  where,
  // Stryker disable next-line StringLiteral: only "command" is compared with
  from = "panel",
}: {
  url: string;
  setting: BookmarkletsSetting;
  by: "user" | "agent";
  where: "current" | "tab" | "vertical" | "horizontal";
  from?: "panel" | "command";
}): BookmarkletDecision {
  const kind = bookmarkKind(url);
  const runHere = (): BookmarkletDecision =>
    where === "current"
      ? { kind: "run" }
      : {
          kind: "refuse",
          text: from === "command" ? RUNS_HERE.command : RUNS_HERE.panel,
        };
  if (by === "agent") {
    if (setting !== "agent") return { kind: "refuse", text: AGENTS_OFF };
    if (kind !== "bookmarklet") return { kind: "refuse", text: AGENT_NOT_BOOKMARKLET };
    return runHere();
  }
  if (kind === "openable") return { kind: "open" };
  if (kind === "bookmarklet" && (setting === "user" || setting === "agent")) return runHere();
  const scheme = /^\s*([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase() ?? "this";
  return {
    kind: "refuse",
    text: `${scheme}: bookmarks don't open from Vimma (only http, https, file, about)`,
  };
}

const display = (node: Node) =>
  node.title || (node.kind === "bookmark" ? node.url : "(untitled folder)");

function rowOf(node: Node, depth: number, parent: Folder, open: boolean, path: string): Row {
  return Object.freeze({
    guid: node.guid,
    kind: node.kind,
    title: display(node),
    url: node.kind === "bookmark" ? node.url : "",
    depth,
    open,
    size: node.kind === "folder" ? node.children.length : 0,
    parent: parent.guid,
    path,
    root: node.kind === "folder" && !!node.root,
  });
}

/** The tree as rows: the top level, and the children of every expanded folder under it. */
export function flattenTree(tree: Folder, expanded: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (f: Folder, depth: number) => {
    for (const c of f.children) {
      const open = c.kind === "folder" && expanded.has(c.guid);
      rows.push(rowOf(c, depth, f, open, ""));
      if (open) walk(c as Folder, depth + 1);
    }
  };
  walk(tree, 0);
  return rows;
}

/**
 * Every bookmark matching `query` by title, URL or folder path (the pickers' matcher), best
 * first, as a flat list.
 */
export function filterBookmarks(tree: Folder, query: string): Row[] {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  const found: Array<{ row: Row; score: number }> = [];
  const walk = (f: Folder, path: string) => {
    for (const c of f.children) {
      if (c.kind === "folder") {
        walk(c, path ? `${path}/${c.title}` : c.title);
        continue;
      }
      let score = 0;
      let ok = true;
      for (const term of terms) {
        const best = Math.max(
          scoreField(display(c), term, "display")?.score ?? -1,
          scoreField(c.url, term, "url")?.score ?? -1,
          scoreField(path, term, "workspace")?.score ?? -1,
        );
        if (best < 0) {
          ok = false;
          break;
        }
        score += best;
      }
      if (ok) found.push({ row: rowOf(c, 0, f, false, path), score });
    }
  };
  walk(tree, "");
  // Stable: ties keep tree order.
  return found.sort((a, b) => b.score - a.score).map((f) => f.row);
}

function rowsFor(tree: Folder, expanded: readonly string[], query: string) {
  return Object.freeze(
    query.trim() ? filterBookmarks(tree, query) : flattenTree(tree, new Set(expanded)),
  );
}

/**
 * The panel over `tree`, the highlight on `selectedGuid` when listed, else the first row; the
 * marks of items still in the tree, and the range while its first row is listed.
 */
export function openBookmarks(
  tree: Folder,
  {
    // Stryker disable next-line ArrayDeclaration: a guid not in the tree is dropped below
    expanded = [],
    selectedGuid = null,
    query = "",
    marked = [],
    anchor = null,
  }: {
    expanded?: readonly string[];
    selectedGuid?: string | null;
    query?: string;
    marked?: readonly string[];
    anchor?: string | null;
  } = {},
): BookmarksState {
  const idx = index(tree);
  const kept = Object.freeze(expanded.filter((g) => idx.get(g)?.node.kind === "folder"));
  const rows = rowsFor(tree, kept, query);
  const at = rows.findIndex((r) => r.guid === selectedGuid);
  return Object.freeze({
    tree,
    expanded: kept,
    query,
    rows,
    selected: Math.max(0, at),
    marked: Object.freeze(marked.filter((g) => idx.has(g))),
    anchor: anchor !== null && rows.some((r) => r.guid === anchor) ? anchor : null,
  });
}

/**
 * The panel after Places changed: expanded folders, the filter and the highlighted item stay;
 * an item gone leaves the highlight at its place.
 */
export function refreshBookmarks(state: BookmarksState, tree: Folder): BookmarksState {
  const guid = state.rows[state.selected]?.guid ?? null;
  const next = openBookmarks(tree, {
    expanded: state.expanded,
    selectedGuid: guid,
    query: state.query,
    marked: state.marked,
    anchor: state.anchor,
  });
  if (next.rows[next.selected]?.guid === guid) return next;
  return Object.freeze({
    ...next,
    selected: Math.max(0, Math.min(state.selected, next.rows.length - 1)),
  });
}

/**
 * The filter changed (typing after `/`): the highlight goes to the best match. The marks stay;
 * an open range ends unmarked, as its rows are no longer the ones listed.
 */
export function setBookmarksQuery(state: BookmarksState, query: string): BookmarksState {
  return Object.freeze({
    ...state,
    query,
    rows: rowsFor(state.tree, state.expanded, query),
    selected: 0,
    anchor: null,
  });
}

/** @param guid  the row to highlight */
function withExpanded(
  state: BookmarksState,
  expanded: readonly string[],
  guid: string,
): BookmarksState {
  return openBookmarks(state.tree, {
    expanded,
    selectedGuid: guid,
    query: state.query,
    marked: state.marked,
    anchor: state.anchor,
  });
}

/**
 * The bookmarks that the items `guids` stand for, in the tree's order and each once: a bookmark
 * itself, a folder every bookmark in it and its subfolders (docs/specs/bookmark-folder-open.md
 * behaviour 6, decision 5).
 */
export function bookmarksUnder(tree: Folder, guids: readonly string[]): string[] {
  const chosen = new Set(guids);
  const out: string[] = [];
  const walk = (f: Folder, held: boolean) => {
    for (const c of f.children) {
      const here = held || chosen.has(c.guid);
      if (c.kind === "folder") walk(c, here);
      else if (here) out.push(c.guid);
    }
  };
  walk(tree, chosen.has(tree.guid));
  return out;
}

/** Whether a folder above `guid` is marked. */
function heldByFolder(state: BookmarksState, guid: string) {
  const idx = index(state.tree);
  for (let e = idx.get(guid); e?.parent; e = idx.get(e.parent.guid)) {
    if (state.marked.includes(e.parent.guid)) return true;
  }
  return false;
}

/** The rows' guids, which the shared mark helper keys them by. */
const rowKeys = (state: BookmarksState) => state.rows.map((r) => r.guid);

/**
 * Row `i`'s mark (behaviours 6 and 7): `"marked"` itself, `"range"` inside an open `V` range,
 * which shows over a folder's mark so the range can be seen as it grows, `"held"` by a marked
 * folder above it, whose open takes it too, else null.
 */
export function bookmarkRowMark(
  state: BookmarksState,
  i: number,
): "marked" | "held" | "range" | null {
  const row = state.rows[i];
  if (!row) return null;
  if (state.marked.includes(row.guid)) return "marked";
  if (inMarkRange(rowKeys(state), state.anchor, state.selected, i)) return "range";
  return heldByFolder(state, row.guid) ? "held" : null;
}

/**
 * The head's count (behaviour 6): `3 marked`, counting bookmarks, so a marked folder counts what
 * it holds; `range: 2` while a range is open, before the count; "" with neither.
 */
export function bookmarksMarkSummary(state: BookmarksState) {
  const keys = rowKeys(state);
  const range = state.rows.filter((_, i) => inMarkRange(keys, state.anchor, state.selected, i));
  const parts = [
    ...(range.length ? [`range: ${range.length}`] : []),
    ...(state.marked.length ? [`${bookmarksUnder(state.tree, state.marked).length} marked`] : []),
  ];
  return parts.join(" · ");
}

/** The open range marked on top of the marks, and ended. */
function markRange(state: BookmarksState): BookmarksState {
  const marked = withRangeMarked(rowKeys(state), state.marked, state.anchor, state.selected);
  return Object.freeze({ ...state, marked: Object.freeze(marked), anchor: null });
}

const refuseRoot = (row: Row): BookmarksEffect => ({
  type: "refuse",
  text: `${row.title} is a root folder: it can't be changed`,
});

function openEffect(
  row: Row,
  where: "current" | "tab" | "vertical" | "horizontal",
  bookmarklets: BookmarkletsSetting,
): BookmarksEffect {
  if (row.kind === "folder") return { type: "refuse", text: `${row.title} is a folder` };
  // Stryker disable next-line StringLiteral: only "agent" is compared with
  const d = bookmarkletDecision({ url: row.url, setting: bookmarklets, by: "user", where });
  if (d.kind === "refuse") return { type: "refuse", text: d.text };
  if (d.kind === "run") return { type: "run", guid: row.guid, url: row.url };
  return { type: "open", url: row.url, where };
}

/** Items in a folder and below it, for the delete question. */
function countItems(node: Node): number {
  return node.kind === "folder" ? node.children.reduce((n, c) => n + 1 + countItems(c), 0) : 0;
}

/**
 * One panel action: `panel.*` (j, k, Enter, Esc) and `bookmarks.*` (defaults.ts
 * `[modal.panel]`).
 * `bookmarklets`: the level in force (bookmarklets B1), `"none"` unless given.
 */
export function bookmarksKey(
  state: BookmarksState,
  action: { id: string; arg?: number; count?: number; page?: number },
  // Stryker disable next-line StringLiteral: an unknown level counts as "none" (bookmarkletDecision)
  { bookmarklets = "none" }: { bookmarklets?: BookmarkletsSetting } = {},
): { state: BookmarksState; effect: BookmarksEffect | null } {
  const none = { state, effect: null };
  const say = (effect: BookmarksEffect) => ({ state, effect });
  // Esc: the range first, then the marks, then the filter, then the panel (behaviour 6), as the
  // side panel leaves a range before its marks.
  if (action.id === "panel.close") {
    if (state.anchor !== null)
      return { state: Object.freeze({ ...state, anchor: null }), effect: null };
    if (state.marked.length) {
      return { state: Object.freeze({ ...state, marked: Object.freeze([]) }), effect: null };
    }
    if (state.query) return { state: setBookmarksQuery(state, ""), effect: null };
    return say({ type: "close" });
  }
  // Only opening reads the marks (decision 6): Enter and t open them, w asks where; an open
  // range is marked first, as Enter does in the side panel.
  const ready = state.anchor === null ? state : markRange(state);
  if (ready.marked.length) {
    const guids = [...ready.marked];
    if (action.id === "panel.open") {
      return { state: ready, effect: { type: "openSet", guids, where: "current" } };
    }
    if (action.id === "bookmarks.open_tab") {
      return { state: ready, effect: { type: "openSet", guids, where: "background" } };
    }
    if (action.id === "bookmarks.open_in_workspace") {
      return { state: ready, effect: { type: "target", guids } };
    }
  }
  if (action.id === "bookmarks.filter") return say({ type: "filter" });
  const row = state.rows[state.selected];
  const move = (selected: number) => ({
    state: Object.freeze({ ...state, selected }),
    effect: null,
  });
  // docs/specs/side-panel-counts.md: counts, gg, G and ctrl+d / ctrl+u over the rows shown.
  const to = panelMove(action, state.selected, state.rows.length, { nthLast: false });
  if (to !== null) return move(to);
  // `3h`: up three folder levels, closing each (decision 5). A count on any other key acts once.
  if (action.id === "bookmarks.collapse" && (action.count ?? 1) > 1) {
    let next = state;
    for (let i = 0; i < action.count!; i++) {
      const r = bookmarksKey(next, { id: "bookmarks.collapse" });
      if (r.state === next) break;
      next = r.state;
    }
    return { state: next, effect: null };
  }
  switch (action.id) {
    case "bookmarks.add":
    case "bookmarks.add_folder": {
      const folder = !row ? state.tree.guid : row.kind === "folder" ? row.guid : row.parent;
      return say({ type: action.id === "bookmarks.add" ? "add" : "add_folder", folder });
    }
  }
  if (!row) return none;
  const filtering = !!state.query.trim();
  switch (action.id) {
    case "panel.mark":
      if (state.anchor !== null) return { state: markRange(state), effect: null };
      // The highlight stays on the row, as in the side panel: j / k choose the next.
      return {
        state: Object.freeze({
          ...state,
          marked: Object.freeze(toggleMark(state.marked, row.guid)),
        }),
        effect: null,
      };
    case "panel.visual":
      if (state.anchor !== null) return { state: markRange(state), effect: null };
      return { state: Object.freeze({ ...state, anchor: row.guid }), effect: null };
    // Behaviour 9: the highlighted row, a bookmark or a folder, when nothing is marked.
    case "bookmarks.open_in_workspace":
      return say({ type: "target", guids: [row.guid] });
    case "panel.open":
      if (row.kind === "bookmark") return say(openEffect(row, "current", bookmarklets));
      if (filtering) return none;
      return {
        state: withExpanded(
          state,
          row.open ? state.expanded.filter((g) => g !== row.guid) : [...state.expanded, row.guid],
          row.guid,
        ),
        effect: null,
      };
    case "bookmarks.expand":
      if (row.kind === "bookmark") return say(openEffect(row, "current", bookmarklets));
      if (filtering) return none;
      if (!row.open) {
        return {
          state: withExpanded(state, [...state.expanded, row.guid], row.guid),
          effect: null,
        };
      }
      return row.size ? move(state.selected + 1) : none;
    case "bookmarks.collapse": {
      if (filtering) return none;
      if (row.kind === "folder" && row.open) {
        return {
          state: withExpanded(
            state,
            state.expanded.filter((g) => g !== row.guid),
            row.guid,
          ),
          effect: null,
        };
      }
      if (row.depth === 0) return none;
      return {
        state: withExpanded(
          state,
          state.expanded.filter((g) => g !== row.parent),
          row.parent,
        ),
        effect: null,
      };
    }
    case "bookmarks.open_tab":
      // Behaviour 8: a folder opens every bookmark in it, in background tabs.
      if (row.kind === "folder") {
        return say({ type: "openSet", guids: [row.guid], where: "background" });
      }
      return say(openEffect(row, "tab", bookmarklets));
    case "bookmarks.open_vsplit":
      return say(openEffect(row, "vertical", bookmarklets));
    case "bookmarks.open_hsplit":
      return say(openEffect(row, "horizontal", bookmarklets));
    case "bookmarks.rename":
      if (row.root) return say(refuseRoot(row));
      return say({
        type: "rename",
        guid: row.guid,
        // Stryker disable next-line OptionalChaining,StringLiteral: every row is a node of the tree, with a title
        title: index(state.tree).get(row.guid)?.node.title ?? "",
      });
    case "bookmarks.move":
    case "panel.move": // `m`, shared with the side panel
      if (row.root) return say(refuseRoot(row));
      return say({ type: "move", guid: row.guid, from: row.parent });
    case "bookmarks.delete": {
      if (row.root) return say(refuseRoot(row));
      // Stryker disable next-line OptionalChaining: every row is a node of the tree
      const node = index(state.tree).get(row.guid)?.node!;
      return say({
        type: "delete",
        guid: row.guid,
        kind: row.kind,
        title: row.title,
        count: countItems(node),
      });
    }
    case "bookmarks.yank":
      if (row.kind === "folder") return say({ type: "refuse", text: `${row.title} is a folder` });
      return say({ type: "yank", url: row.url });
    default:
      return none;
  }
}

/**
 * The first row to render of `count`, at most `cap` at once: the window starting at `start`
 * while it shows `selected`, else one centred on it, within bounds.
 */
export function renderStart(count: number, selected: number, start: number, cap = RENDER_CAP) {
  if (count <= cap) return 0;
  const max = count - cap;
  if (selected >= start && selected < start + cap && start <= max) return start;
  return Math.max(0, Math.min(max, selected - Math.floor(cap / 2)));
}
