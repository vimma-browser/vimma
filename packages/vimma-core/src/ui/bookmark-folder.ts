/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `:bookmarkfolder [path]` (docs/specs/bookmark-folder-open.md, behaviours 1 to 3): the bookmark
 * picker over one folder's bookmarks and its subfolders'. The path names the folder exactly, as
 * quick add resolves it (decision 2), so the name a page was filed under is the name that opens
 * it; typed text is compared with stored folder names and never becomes an address.
 */
import { bookmarkOpenItems } from "./bookmark-open.ts";
import { itemId, pickerKey, pickerSelection } from "./picker.ts";
import { isNewWorkspaceName } from "../workspaces/workspacedefs.ts";
import { findWorkspace, workspaceRefFor } from "../workspaces/workspaces.ts";
import {
  bookmarkKind,
  bookmarksUnder,
  formatBookmarkPath,
  isPendingFolder,
  parseBookmarkPath,
  resolveFolders,
  rootLabel,
  splitWorkspacePath,
} from "./bookmarks.ts";

import type { BookmarkItem } from "./bookmark-open.ts";
import type { Folder } from "./bookmarks.ts";
import type { PickerEffect, PickerState, WorkspaceItem } from "./picker.ts";
import type { Workspaces } from "../workspaces/workspaces.ts";

/** The window's trees as the panel reads them: its root, and each workspace's folder. */
export type FolderTrees = {
  readonly current: Folder;
  readonly workspaces: readonly { readonly name: string; readonly tree: Folder }[];
};

/** The longest typed path a refusal repeats, in code points. */
export const BOOKMARK_FOLDER_QUOTE_MAX = 40;

function cut(text: string) {
  const points = [...text];
  return points.length > BOOKMARK_FOLDER_QUOTE_MAX
    ? `${points.slice(0, BOOKMARK_FOLDER_QUOTE_MAX).join("")}…`
    : text;
}

/**
 * The bookmarks of `folder` and of its subfolders, in the tree's order. A row's `path` is its
 * subfolder below `folder` ("" for one directly in it), shown before its host (behaviour 1) and
 * matched by the query, so typing a subfolder's name narrows to it (decision 3).
 */
export function bookmarkFolderItems(folder: Folder): BookmarkItem[] {
  return bookmarkOpenItems(folder, { below: true });
}

/** Whether `folder` or one of its subfolders holds a bookmark. */
function hasBookmark(folder: Folder): boolean {
  return folder.children.some((c) => c.kind === "bookmark" || hasBookmark(c));
}

/** The folder of `tree` with guid `guid`. */
function find(tree: Folder, guid: string): Folder | null {
  if (tree.guid === guid) return tree;
  for (const c of tree.children) {
    if (c.kind !== "folder") continue;
    const f = find(c, guid);
    if (f) return f;
  }
  return null;
}

/** A tree's top as the heading names it: the workspace, or the Places root. */
const topTitle = (tree: Folder) => (tree.root === "workspace" ? tree.title : rootLabel(tree));

/**
 * What `:bookmarkfolder` shows for `text`: the folder it names, with its rows and the heading
 * `Bookmarks: <folder name>`, or a refusal. Without a path, the panel's root (behaviour 2); a
 * path that names no folder, or a folder without bookmarks, opens nothing (behaviour 3).
 */
export function bookmarkFolderView(
  trees: FolderTrees,
  text?: string,
):
  | { kind: "view"; title: string; name: string; items: BookmarkItem[] }
  | { kind: "refuse"; text: string } {
  const typed = (text ?? "").trim();
  const none = { kind: "refuse", text: `bookmark folder: none at "${cut(typed)}"` } as const;
  const { workspace, rest } = splitWorkspacePath(typed);
  let tree = trees.current;
  if (workspace !== null) {
    const ws = trees.workspaces.find((w) => w.name === workspace);
    if (!ws) return none;
    tree = ws.tree;
  }
  // `rest`, not `typed`: it drops the `\` of the `\@…` tab completion writes for a top folder
  // named with `@`, and is the typed text otherwise.
  const { folders, leaf } = parseBookmarkPath(rest);
  const names = leaf === null ? folders : [...folders, leaf];
  const { guid, missing } = resolveFolders(tree, tree.guid, names);
  if (missing.length) return none;
  const folder = find(tree, guid);
  // Stryker disable next-line ConditionalExpression: resolveFolders gives only a folder of the tree
  if (!folder) return none;
  if (isPendingFolder(folder.guid) || !hasBookmark(folder)) {
    const named = typed || rootLabel(tree);
    return { kind: "refuse", text: `bookmark folder: "${cut(named)}" is empty` };
  }
  const name = folder === tree ? topTitle(tree) : folder.title;
  return { kind: "view", title: `Bookmarks: ${name}`, name, items: bookmarkFolderItems(folder) };
}

/** Every folder path below `tree`'s top, depth first, as `:bookmarkfolder` reads them back. */
function pathsBelow(tree: Folder): string[][] {
  const out: string[][] = [];
  const walk = (f: Folder, names: string[]) => {
    for (const c of f.children) {
      if (c.kind !== "folder") continue;
      out.push([...names, c.title]);
      walk(c, [...names, c.title]);
    }
  };
  walk(tree, []);
  return out;
}

/**
 * Tab completion for `:bookmarkfolder` (behaviour 1): the current tree's folders, then each
 * other workspace's as `@name/…`. A first folder named `@…` is written `\@…`, which the path
 * reads as a plain `@`.
 */
export function bookmarkFolderPaths(trees: FolderTrees): string[] {
  const own = pathsBelow(trees.current).map((names) => {
    const path = formatBookmarkPath(names);
    return path.startsWith("@") ? `\\${path}` : path;
  });
  const others = trees.workspaces
    .filter((w) => w.tree !== trees.current)
    .flatMap((w) =>
      pathsBelow(w.tree).map((names) => `@${formatBookmarkPath([w.name, ...names])}`),
    );
  return [...own, ...others];
}

/** What a key in the folder view does: the picker's effect, or Enter's open of the marked set. */
export type FolderViewEffect =
  PickerEffect | { type: "openSet"; ids: string[] } | { type: "target"; ids: string[] };

/**
 * One key in the folder view (behaviours 5 and 8). `ctrl+space` marks the selected row, or
 * unmarks it, and moves down; `ctrl+a` marks every row shown, or unmarks them when all are
 * marked. Marks are bookmark guids, so a row the query hides stays marked (behaviour 5). Enter
 * with marks opens the marked bookmarks in the tree's order, the order of the view's rows,
 * whatever order they were marked in (decision 9); `ctrl+o` asks where to open them, or the
 * selected row (behaviour 9); every other key is the picker's.
 */
export function folderViewKey(
  state: PickerState,
  marks: ReadonlySet<string>,
  key: string,
): { state: PickerState; marks: ReadonlySet<string>; effect: FolderViewEffect } {
  if (key === "ctrl+space") {
    const m = pickerSelection(state);
    if (!m) return { state, marks, effect: null };
    const id = itemId(m.item);
    const next = new Set(marks);
    if (!next.delete(id)) next.add(id);
    return { state: pickerKey(state, "down").state, marks: next, effect: null };
  }
  if (key === "ctrl+a") {
    const shown = state.matches.map((m) => itemId(m.item));
    const next = new Set(marks);
    if (shown.every((id) => marks.has(id))) for (const id of shown) next.delete(id);
    else for (const id of shown) next.add(id);
    return { state, marks: next, effect: null };
  }
  if (key === "enter" && marks.size) {
    const ids = state.items.map(itemId).filter((id) => marks.has(id));
    return { state, marks, effect: { type: "openSet", ids } };
  }
  // Behaviour 9: the marked rows, or the selected row when none is marked.
  if (key === "ctrl+o") {
    if (marks.size) {
      const ids = state.items.map(itemId).filter((id) => marks.has(id));
      return { state, marks, effect: { type: "target", ids } };
    }
    const m = pickerSelection(state);
    return { state, marks, effect: m ? { type: "target", ids: [itemId(m.item)] } : null };
  }
  return { ...pickerKey(state, key), marks };
}

/** The view's head while rows are marked (behaviour 5): `3 marked`, or "" for none. */
export const markedText = (count: number) => (count ? `${count} marked` : "");

/** A bookmark of a set as read again by its guid: `url` null when it is gone. */
export type SetRow = {
  readonly id: string;
  readonly title: string;
  /** its URL when its row was listed */
  readonly listed: string;
  readonly url: string | null;
};
export type SetBookmark = { readonly id: string; readonly title: string; readonly url: string };
/** What a set opens, and what it leaves out (behaviours 13 and 14). */
export type SetPlan = {
  readonly open: readonly SetBookmark[];
  readonly alreadyOpen: number;
  readonly skipped: number;
};

const withoutFragment = (url: string) => {
  const at = url.indexOf("#");
  return at < 0 ? url : url.slice(0, at);
};

/**
 * Which bookmarks of a set open, in the given (tree) order (behaviour 13). A bookmark gone or
 * changed since it was listed (decision 11), a bookmarklet (decision 10) and an address that
 * does not open from Vimma are skipped; one whose address a tab of the target already shows,
 * the fragment aside, is already open (decision 17), and so is a second bookmark of one address
 * in the same set. `openUrls`: the addresses the target workspace's tabs show.
 */
export function planBookmarkSet(rows: readonly SetRow[], openUrls: readonly string[]): SetPlan {
  const seen = new Set(openUrls.map(withoutFragment));
  const open: SetBookmark[] = [];
  let alreadyOpen = 0;
  let skipped = 0;
  for (const row of rows) {
    // A gone bookmark's null never equals the address it was listed with.
    if (row.url !== row.listed || bookmarkKind(row.url) !== "openable") {
      skipped++;
      continue;
    }
    const key = withoutFragment(row.url);
    if (seen.has(key)) {
      alreadyOpen++;
      continue;
    }
    seen.add(key);
    open.push(Object.freeze({ id: row.id, title: row.title, url: row.url }));
  }
  return Object.freeze({ open: Object.freeze(open), alreadyOpen, skipped });
}

/**
 * What the notice says after a set (behaviour 14): `opened 3 in "reading", 2 already open,
 * 1 skipped`, or `nothing to open: …` when it opened no tab. `name`: the target workspace's.
 */
export function bookmarkSetNotice(name: string, plan: SetPlan): string {
  const rest = [
    ...(plan.alreadyOpen ? [`${plan.alreadyOpen} already open`] : []),
    ...(plan.skipped ? [`${plan.skipped} skipped`] : []),
  ];
  if (!plan.open.length) return ["nothing to open", rest.join(", ")].filter(Boolean).join(": ");
  return [`opened ${plan.open.length} in "${name}"`, ...rest].join(", ");
}

/**
 * The y/N a set asks before it opens, or null (behaviours 15 and 16). Firefox's own test
 * (`OpenInTabsUtils.confirmOpenInTabs`): `browser.tabs.warnOnOpen` on and
 * `browser.tabs.maxOpenBeforeWarn` tabs or more (decision 19). In the agent workspace a set of
 * two or more always asks, because agents the user allowed can read its pages (decision 12).
 */
export function bookmarkSetQuestion({
  count,
  name,
  warnOnOpen,
  maxOpenBeforeWarn,
  agent,
}: {
  count: number;
  name: string;
  warnOnOpen: boolean;
  maxOpenBeforeWarn: number;
  agent: boolean;
}): string | null {
  const head = `open ${count} tabs in "${name}"?`;
  if (agent && count >= 2) return `${head} Agents you allow can read them there. y/N`;
  return warnOnOpen && count >= maxOpenBeforeWarn ? `${head} y/N` : null;
}

/** The heading of the target picker (behaviour 9): `open 3 bookmarks in`. */
export const setTargetTitle = (count: number) =>
  `open ${count} ${count === 1 ? "bookmark" : "bookmarks"} in`;

/** The id of the target picker's last row, which makes a workspace; minted ids never start so. */
export const NEW_WORKSPACE_ROW = "+new";

/**
 * The name a workspace made for a set takes (decision 15): the folder's, trimmed, or null where
 * the workspace rules refuse it (only digits, empty, too long), which makes a `ws-N`.
 */
export function setWorkspaceName(folderName: string): string | null {
  const name = folderName.trim();
  return isNewWorkspaceName(name) ? name : null;
}

/** The target picker's new-workspace row: a workspace row with no number or count. */
type NewWorkspaceRow = WorkspaceItem & { countText: string };

/**
 * The target picker's rows (behaviours 9 and 10): the workspace picker's, without the agent
 * workspace (decision 12), then `+ new workspace "<folder name>"`, or `+ new workspace` for a
 * `ws-N` when the rules refuse the name; not listed when a workspace has that name, because it
 * is in the list. `items`: the window's workspace rows, the private one never among them.
 */
export function bookmarkSetTargets(
  items: readonly WorkspaceItem[],
  folderName: string,
): WorkspaceItem[] {
  const rows = items.filter((w) => !w.agent);
  const name = setWorkspaceName(folderName);
  // workspaceName is always a string, so a null name (a ws-N) matches no row.
  if (items.some((w) => w.workspaceName === name)) return rows;
  const row: NewWorkspaceRow = Object.freeze({
    kind: "workspace",
    workspaceId: NEW_WORKSPACE_ROW,
    workspaceName: name ?? "",
    workspaceIndex: 0,
    tabCount: 0,
    foreignCount: 0,
    display: name === null ? "+ new workspace" : `+ new workspace "${name}"`,
    active: false,
    countText: "",
  });
  return [...rows, row];
}

/**
 * `:bookmarkfoldertabs <path> [target]` (behaviour 11): a text that names a folder whole is the
 * path, so a folder name with a space never loses its last word; otherwise the last word is the
 * target when the text before it names a folder. Neither: the whole text is the path, so its
 * refusal names what was typed.
 */
export function splitFolderTarget(
  trees: FolderTrees,
  text: string | undefined,
): { path: string; target: string | null } {
  const typed = (text ?? "").trim();
  const folder = (path: string) => {
    const v = bookmarkFolderView(trees, path);
    return v.kind === "view" || !v.text.startsWith("bookmark folder: none at");
  };
  if (folder(typed)) return { path: typed, target: null };
  const at = typed.search(/\s\S*$/);
  if (at < 0) return { path: typed, target: null };
  const path = typed.slice(0, at).trim();
  return folder(path) ? { path, target: typed.slice(at).trim() } : { path: typed, target: null };
}

/** Where a set opens: here, an existing workspace, or a new one (`name` null: a `ws-N`). */
export type SetTargetRef =
  | { kind: "here" }
  | { kind: "workspace"; id: string; name: string }
  | { kind: "new"; name: string | null }
  | { kind: "refuse"; text: string };

export const PRIVATE_SET_TEXT = "private: bookmarks open in this private window only";
const AGENT_TARGET_TEXT =
  "bookmark folder: the agent workspace is not a target: open the set from inside it";

/**
 * A target as `:bookmarkfoldertabs` reads it (behaviour 11, decisions 8 and 12): a workspace name
 * or number as `:wsmove` reads it, the current one meaning here; `+name` that workspace, made when
 * it does not exist; `+` alone the folder's name (`ws-N` when the rules refuse it). A plain name
 * that matches no workspace is an error, so a typo never makes a workspace. The agent workspace is
 * never a target, even from inside it, where naming it is refused rather than read as here, and a
 * private window (`model` null) opens a set only in itself (behaviour 16).
 */
export function resolveSetTarget(
  target: string | null,
  {
    model,
    agentId,
    folderName,
  }: { model: Workspaces | null; agentId: string | null; folderName: string },
): SetTargetRef {
  if (target === null) return { kind: "here" };
  if (!model) return { kind: "refuse", text: PRIVATE_SET_TEXT };
  const found = (id: string, name: string): SetTargetRef =>
    id === agentId
      ? { kind: "refuse", text: AGENT_TARGET_TEXT }
      : id === model.active
        ? { kind: "here" }
        : { kind: "workspace", id, name };
  if (target.startsWith("+")) {
    const typed = target.slice(1);
    const name = typed ? typed : setWorkspaceName(folderName);
    // A workspace's name is always a string, so a null name (a ws-N) matches none.
    const w = model.workspaces.find((x) => x.name === name);
    if (w) return found(w.id, w.name);
    // Refused before any question, so a y is never answered for a name that cannot be made.
    if (typed && !isNewWorkspaceName(typed)) {
      return { kind: "refuse", text: `bookmark folder: "${cut(typed)}" cannot name a workspace` };
    }
    return { kind: "new", name };
  }
  const w = findWorkspace(model, workspaceRefFor(model, target));
  if (!w) return { kind: "refuse", text: `bookmark folder: no workspace "${cut(target)}"` };
  return found(w.id, w.name);
}

/**
 * The rows of a set made in the bookmarks panel (behaviour 8): the bookmarks the marked rows
 * stand for, a marked folder's with its subfolders', in the tree's order and each once, as the
 * folder view's rows are, so the set opens through the same path.
 */
export function panelSetItems(tree: Folder, guids: readonly string[]): BookmarkItem[] {
  const chosen = new Set(bookmarksUnder(tree, guids));
  return bookmarkOpenItems(tree, { below: true }).filter((i) => chosen.has(i.bookmarkId));
}

/** The folders from `tree`'s top down to the item `guid`, itself included when a folder. */
function foldersTo(tree: Folder, guid: string): Folder[] | null {
  const walk = (f: Folder, above: Folder[]): Folder[] | null => {
    const chain = [...above, f];
    if (f.guid === guid) return chain;
    for (const c of f.children) {
      if (c.guid === guid) return c.kind === "folder" ? [...chain, c] : chain;
      if (c.kind === "folder") {
        const found = walk(c, chain);
        if (found) return found;
      }
    }
    return null;
  };
  // Stryker disable next-line ArrayDeclaration: panelSetName compares chains from index 1, below
  // the top every chain starts with, so anything before the top moves every chain alike
  return walk(tree, []);
}

/**
 * The name the target picker's new-workspace row takes for a set made in the bookmarks panel
 * (behaviour 10): the deepest folder that holds every marked row, a marked folder holding
 * itself, so marking one folder names the workspace after it. At the panel's top that is the
 * workspace's own folder, named after the workspace, which is listed already; the Bookmarks
 * Toolbar's and the Menu's top have no name, so the row makes a `ws-N`.
 */
export function panelSetName(tree: Folder, guids: readonly string[]): string {
  const chains = guids.map((g) => foldersTo(tree, g)).filter((c) => c !== null);
  let common: Folder = tree;
  for (let depth = 1; chains.length; depth++) {
    const f = chains[0]![depth];
    if (!f || chains.some((c) => c[depth]?.guid !== f.guid)) break;
    common = f;
  }
  return common === tree ? (tree.root === "workspace" ? tree.title : "") : common.title;
}
