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
import {
  formatBookmarkPath,
  isPendingFolder,
  parseBookmarkPath,
  resolveFolders,
  rootLabel,
  splitWorkspacePath,
} from "./bookmarks.ts";

import type { BookmarkItem } from "./bookmark-open.ts";
import type { Folder } from "./bookmarks.ts";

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
): { kind: "view"; title: string; items: BookmarkItem[] } | { kind: "refuse"; text: string } {
  const typed = (text ?? "").trim();
  const none = { kind: "refuse", text: `bookmark folder: none at "${cut(typed)}"` } as const;
  const { workspace, rest } = splitWorkspacePath(typed);
  let tree = trees.current;
  if (workspace !== null) {
    const ws = trees.workspaces.find((w) => w.name === workspace);
    if (!ws) return none;
    tree = ws.tree;
  }
  const { folders, leaf } = parseBookmarkPath(workspace === null ? typed : rest);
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
  const title = folder === tree ? topTitle(tree) : folder.title;
  return { kind: "view", title: `Bookmarks: ${title}`, items: bookmarkFolderItems(folder) };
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
