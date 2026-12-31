/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * bookmarks.toml's outside write-back (docs/specs/bookmarks-file.md, Delivery slice 3), pure: the
 * three-way merge (D4) of what Places holds now (a change made in the Library, by Sync, an import
 * or a restore) with the bookmarks file and the base, written as one edit of the file's lines
 * (D10, Behaviour 13). The host (config/BookmarksFile.sys.mts) writes the edit, saves the base,
 * and then runs the mirror's plan (bookmarks-file.ts), which brings Places to the merged file.
 *
 * Per item, by its guid in the base: a change on one side only is taken; when both sides changed
 * one bookmark, the file's change wins and Places is put back; a removal on one side and a change
 * on the other keeps the item with the change; an item added in Places is written where Places
 * has it. Folder names, order within a folder, and the workspace's folder itself (Behaviour 20)
 * follow the same rules. A failed or partial merge writes nothing: an item may end up twice, never
 * nowhere. Items the file cannot hold (a `data:` or `place:` URL, a bookmarklet while bookmarklets
 * are off, a path deeper than the file allows) stay in Places as they are (`keep`).
 *
 * Every walk is bounded as the reader's is (docs/security/08-config-toml.md F6): Places is walked
 * without recursion, paths stop at MAX_BOOKMARK_DEPTH, and the edit is checked by reading it back.
 */
import {
  BOOKMARKS_FILE,
  MAX_BOOKMARK_DEPTH,
  bookmarkNamesProblem,
  echo,
  lineUrl,
  normTitle,
  readBookmarks,
  resolveTableFolders,
  tableNameProblem,
  uniqueNamer,
} from "./bookmarks-file.ts";
import {
  agreeMarks,
  fitMeta,
  knownTables,
  changedInFile,
  changedInPlaces,
  isEmptyMeta,
  mergeMeta,
  mergedBase,
  metaKey,
  normUrl,
  placesState,
  sameMeta,
} from "./bookmarks-meta.ts";
import { cleanName, editBookmarkLines, scanBookmarkLines, writableUrl } from "./bookmarks-edit.ts";
import { PLACES_ROOTS, formatBookmarkPath } from "../ui/bookmarks.ts";

import type {
  BaseEntry,
  BaseTable,
  RunBase,
  BookmarkMeta,
  BookmarksSource,
  FileItem,
  PlacesMeta,
  PlacesNode,
} from "./bookmarks-file.ts";
import type { Mark, MetaState } from "./bookmarks-meta.ts";
import type { LineOp, NewLine, ScanLine, ScanTable } from "./bookmarks-edit.ts";
import type { BookmarkletsSetting } from "../ui/bookmarks.ts";

/**
 * A node of the merged tree: a bookmark, or a folder with its children in order. `id` is the
 * item's guid in the base (or in Places, for an item only Places had); `line`, the file's line
 * that holds it (a bookmark's, or an empty folder's); `raw`, that line's value as written; `meta`,
 * the keyword and tags of a line that is an inline table, null for a URL string.
 */
type MNode = {
  kind: "bookmark" | "folder";
  name: string;
  url: string | null;
  id: string | null;
  parent: MNode | null;
  children: MNode[];
  fileKids: MNode[];
  line: number | null;
  raw: string | null;
  meta: BookmarkMeta | null;
  hadLines: boolean;
  fromPlaces: boolean;
  dropped: boolean;
  same: boolean;
};

/** An item of a table's folder in Places, named as the file would name it. */
type PItem = {
  kind: "bookmark" | "folder";
  name: string;
  /** its title as Places has it */
  title: string;
  url: string | null;
  parent: string;
  real: string;
  depth: number;
};

/**
 * A line of the merged table, in order: `ref` the file's line that holds it, or null for a new
 * one, which gets `id`.
 */
type Leaf = {
  ref: number | null;
  id?: string;
  names: string[];
  folder: boolean;
  value: string;
};

/**
 * A bookmark of the merged file whose keyword and tags are merged: its node, its next base entry
 * (`known`: the table's base knows keywords and tags), and its new line, if it has no line yet.
 */
type BookmarkMark = Mark & {
  table: string;
  path: string[];
  node: MNode;
  was: BaseEntry | undefined;
  entry: BaseEntry | undefined;
  known: boolean;
  added: NewLine | undefined;
};

/** A folder whose title is empty is written with this name. */
export const UNTITLED_FOLDER = "(untitled)";

const TYPE_BOOKMARK = 1;
const TYPE_FOLDER = 2;

/** A path key: the kind, then the names, joined by a character no checked name holds. */
const keyOf = (kind: string, names: readonly string[]) => `${kind}\u0000${names.join("\u0000")}`;

const samePath = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((s, i) => s === b[i]);

/** Whether a line's value is `url` as the file reads it, so the line is not rewritten (D5). */
function sameUrl(value: string, url: string | null) {
  const u = lineUrl(value);
  // Stryker disable next-line LogicalOperator: a kept value's URL is lineUrl's
  return "url" in u && u.url === url;
}

/** Every node of `tree` with its parent's guid, walked without recursion. */
function indexPlaces(tree: PlacesNode) {
  const map = new Map<string, { node: PlacesNode; parent: string | null }>();
  const stack: [PlacesNode, string | null][] = [[tree, null]];
  while (stack.length) {
    const [n, parent] = stack.pop()!;
    if (n.guid) map.set(n.guid, { node: n, parent });
    for (const c of n.children ?? []) stack.push([c, n.guid ?? null]);
  }
  return map;
}

/**
 * The name the file gives a Places item (Behaviour 15): its title cleaned as the file holds names,
 * the URL for a bookmark without one.
 */
function placesTitle(node: PlacesNode) {
  const title = cleanName(node.title ?? "");
  if (title) return title;
  return node.typeCode === TYPE_BOOKMARK ? cleanName(normUrl(node.uri)) : UNTITLED_FOLDER;
}

/**
 * A Places folder's bookmarks and folders as the file names them: a second item of one name is
 * `name (2)` (open question 1, answer a). Separators are left out (D16). Names go first to the
 * items still where the base has them under their base name, then to items moved in under
 * their base name, then to items new or renamed in Places, each in Places' order: the item that
 * changed is the one made unique. Otherwise an addition or a move above an existing bookmark of
 * its title would read as that bookmark renamed to `name (2)`, which rewrites the file's line,
 * retitles the bookmark in Places, and brings back a bookmark the file removed.
 * @param here  the folder's guid
 * @param inBase  guid → its name
 *   and its parent's guid in the base
 * @param deduped  Places guid → the base guid it stands for, for an
 *   item whose guid Sync's dedupe changed
 */
function placesNamed(
  children: readonly PlacesNode[],
  here: string,
  inBase: ReadonlyMap<string, { name: string; parent: string | null }>,
  deduped: ReadonlyMap<string, string>,
) {
  // Linear even for thousands of one title (Sync, an import): slice 4's shared namer.
  const unique = uniqueNamer();
  const items: { node: PlacesNode; kind: "bookmark" | "folder"; title: string; tier: number }[] =
    [];
  for (const node of children) {
    const kind =
      node.typeCode === TYPE_BOOKMARK
        ? "bookmark"
        : node.typeCode === TYPE_FOLDER
          ? "folder"
          : null;
    // Stryker disable next-line LogicalOperator: the caller passes typed children with guids
    if (!kind || !node.guid) continue;
    const title = placesTitle(node);
    const b = inBase.get(deduped.get(node.guid) ?? node.guid);
    const tier = b?.name !== title ? 2 : b.parent === here ? 0 : 1;
    items.push({ node, kind, title, tier });
  }
  // Stryker disable next-line ArrayDeclaration: names are set by index
  const names: string[] = new Array(items.length);
  for (let tier = 0; tier <= 2; tier++) {
    items.forEach((i, k) => {
      if (i.tier === tier) names[k] = unique(i.title, i.kind);
    });
  }
  return items.map(({ node, kind }, k) => ({
    node,
    kind,
    name: names[k]!,
    url: kind === "bookmark" ? normUrl(node.uri) : null,
  }));
}

function mk(kind: "bookmark" | "folder", name: string, url: string | null): MNode {
  return {
    kind,
    name,
    url,
    id: null,
    parent: null,
    children: [],
    // Stryker disable next-line ArrayDeclaration: only fileTree's nodes are read
    fileKids: [],
    line: null,
    raw: null,
    meta: null,
    hadLines: false,
    fromPlaces: false,
    dropped: false,
    // Stryker disable next-line BooleanLiteral: fileOf sets `same` where it is read
    same: false,
  };
}

function attach(parent: MNode, node: MNode) {
  node.parent = parent;
  parent.children.push(node);
}

function detach(node: MNode) {
  const p = node.parent;
  if (p) p.children = p.children.filter((c) => c !== node);
  node.parent = null;
}

/** A table's lines as a tree, in file order: each folder at its first line (D3). */
function fileTree(t: ScanTable) {
  // Stryker disable next-line StringLiteral: the root's kind and name are not read
  const root = mk("folder", "", null);
  // Stryker disable next-line ArrayDeclaration,StringLiteral: no folder key is ""
  const folders = new Map<string, MNode>([["", root]]);
  for (const l of t.lines) {
    const names = l.folder ? l.names : l.names.slice(0, -1);
    let at = root;
    for (let i = 0; i < names.length; i++) {
      const key = names.slice(0, i + 1).join("\0");
      let f = folders.get(key);
      if (!f) {
        f = mk("folder", names[i]!, null);
        at.hadLines = true;
        attach(at, f);
        folders.set(key, f);
      }
      at = f;
    }
    if (l.folder) {
      if (at.line === null) at.line = l.line;
      continue;
    }
    const u = lineUrl(l.value);
    const b = mk("bookmark", l.names.at(-1)!, "url" in u ? u.url : l.value);
    b.line = l.line;
    b.raw = l.value;
    b.meta = l.meta ?? null;
    at.hadLines = true;
    attach(at, b);
  }
  const stack: MNode[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    n.fileKids = [...n.children];
    for (const c of n.children) if (c.kind === "folder") stack.push(c);
  }
  return root;
}

/** Every node under `root` with its path, depth first, in order. */
function walk(root: MNode): { node: MNode; path: string[] }[] {
  const out: { node: MNode; path: string[] }[] = [];
  const stack: [MNode, string[]][] = [...root.children]
    .reverse()
    .map((c): [MNode, string[]] => [c, [c.name]]);
  while (stack.length) {
    const [n, path] = stack.pop()!;
    out.push({ node: n, path });
    for (let i = n.children.length - 1; i >= 0; i--) {
      const c = n.children[i]!;
      stack.push([c, [...path, c.name]]);
    }
  }
  return out;
}

/** A tree's shape for comparing: names, kinds, URLs, keywords, tags and order. */
function shapeOf(root: MNode) {
  return JSON.stringify(
    walk(root).map(({ node, path }) => [
      node.kind,
      path,
      node.kind === "bookmark" ? node.url : "",
      metaKey(node.meta ?? undefined),
    ]),
  );
}

/** The shape of a parsed table, as shapeOf gives a merged one. */
function parsedShape(items: readonly FileItem[]) {
  const out: unknown[] = [];
  const stack: [FileItem, string[]][] = [...items].reverse().map((i) => [i, [i.title]]);
  while (stack.length) {
    const [i, path] = stack.pop()!;
    out.push(
      i.kind === "bookmark"
        ? [i.kind, path, i.url, metaKey(i.meta)]
        : [i.kind, path, "", metaKey(undefined)],
    );
    if (i.kind === "folder") {
      for (let k = i.children.length - 1; k >= 0; k--) {
        const c = i.children[k]!;
        stack.push([c, [...path, c.title]]);
      }
    }
  }
  return JSON.stringify(out);
}

/**
 * The line numbers of the longest run of `refs` that is already in order: those lines stay, the
 * others move (so a moved bookmark is one line of diff).
 */
function inOrder(refs: readonly number[]): Set<number> {
  /** tails[k]: index in refs of the smallest tail of a run of length k + 1 */
  // Stryker disable next-line ArrayDeclaration: a stand-in tail is overwritten
  const tails: number[] = [];
  // Stryker disable next-line ArrayDeclaration: undefined ends the chain as -1
  const prev: number[] = new Array(refs.length).fill(-1);
  for (let i = 0; i < refs.length; i++) {
    const v = refs[i]!;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (refs[tails[mid]!]! < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const out = new Set<number>();
  for (let i = tails.length ? tails.at(-1)! : -1; i >= 0; i = prev[i]!) {
    out.add(refs[i]!);
  }
  return out;
}

/** The order of each folder that `seq` makes (each folder at its first line), by path key. */
function orderOfLines(seq: readonly Leaf[]) {
  /** folder path → its children as `kind\0name`, in order */
  // Stryker disable next-line StringLiteral: `if (!list)` makes the list
  const order = new Map<string, string[]>([["", []]]);
  const seen = new Set<string>();
  for (const l of seq) {
    const folders = l.folder ? l.names : l.names.slice(0, -1);
    for (let i = 0; i <= folders.length; i++) {
      const parent = folders.slice(0, i).join("\0");
      const isLeaf = i === folders.length;
      if (isLeaf && l.folder) break;
      const name = isLeaf ? l.names.at(-1)! : folders[i]!;
      const kind = isLeaf ? "bookmark" : "folder";
      const key = `${parent}\u0001${kind}\0${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let list = order.get(parent);
      // Either this line or the folder's own list below would make each list on its own: a
      // folder's list is set when the folder is listed, and `if (!list)` sets one that is not.
      // Stryker disable next-line ArrayDeclaration,CallExpression: made below as well
      if (!list) order.set(parent, (list = []));
      list.push(`${kind}\0${name}`);
      // Stryker disable next-line LogicalOperator,EqualityOperator: `if (!list)` makes the list
      // Stryker disable next-line StringLiteral,BooleanLiteral: `if (!list)` makes the list
      // Stryker disable next-line MethodExpression,ArithmeticOperator: `if (!list)` makes the list
      // Stryker disable next-line BlockStatement: `if (!list)` makes the list
      if (kind === "folder" && !order.has(folders.slice(0, i + 1).join("\0"))) {
        // Stryker disable next-line MethodExpression,StringLiteral: `if (!list)` makes the list
        order.set(folders.slice(0, i + 1).join("\0"), []);
      }
    }
  }
  return order;
}

/**
 * The base's `local` list once `:bookmarks forget` turns the mirror off (Behaviours 12 and 19):
 * the items that stay in Places and out of the file when a table takes their folder over again.
 * No run follows a forget to put a private window's change back, so the list takes what the
 * marks name, and the marks end with it:
 *
 * - the list the base had, and every item a private window made since (`added`);
 * - of the items a private window changed (`changed`), one the base does not know, and one whose
 *   title, URL or folder is no longer the base's: only then does Places hold anything of that
 *   window's. A sort changes every item of its folder and none of those, so that it lists
 *   nothing: a listed item is no line's bookmark, and the line of each would make a second one;
 * - and one the base has where Places has it (`inPlaces`) while Places still has it there: a
 *   keyword holds it (Behaviour 6), or a run stopped before it wrote its line, so its entry may
 *   say what a private window gave it, and Places may still hold that. Listed, a held line's
 *   bookmark gets a second one for its line, the cost Design decision 24 of
 *   bookmarks-tags-keywords.md accepts, also when its mark is only from a sort;
 * - but none a normal window changed since (`normal`), none Places has no more, and never a
 *   table's folder, a workspace's (`folders`, `workspaces`), or the folder a table of the file
 *   (`names`) takes now (D6): with a table's folder listed, every item in it would be kept from
 *   its line. Any other item at the toolbar's top, a folder too, is listed as one elsewhere is:
 *   a private window may have renamed it and moved it out of a table's folder, and a normal
 *   window may move it back while nothing is followed.
 */
export function forgottenLocal(input: {
  base: (RunBase & { local?: readonly string[] }) | null;
  places: PlacesNode;
  added: Iterable<string>;
  changed: Iterable<string>;
  normal: ReadonlySet<string>;
  folders?: Iterable<string>;
  names?: readonly string[];
  workspaces?: readonly { name: string; folder?: string | null }[];
}): string[] {
  const all = indexPlaces(input.places);
  const tables = input.base?.tables ?? [];
  const named = resolveTableFolders({
    places: input.places,
    // Stryker disable next-line ArrayDeclaration: no top folder has a stand-in's name
    names: input.names ?? [],
    // Stryker disable next-line ArrayDeclaration: a stand-in is no workspace
    workspaces: input.workspaces ?? [],
    base: input.base,
  });
  const never = new Set<string>([
    ...tables.map((t) => t.folder),
    // Stryker disable next-line ArrayDeclaration: a stand-in is no folder's guid
    ...(input.folders ?? []),
    // Stryker disable next-line ArrayDeclaration: a stand-in is no workspace and no folder's guid
    ...(input.workspaces ?? []).flatMap((w) => w.folder ?? []),
    ...[...named.values()].flatMap((g) => g ?? []),
  ]);
  // An entry's line, never where Places had the item (`inPlaces`): a merge may have read that
  // while a private window's change was still to be put back.
  /** guid → the name, URL and folder the base's line gives it */
  const known = new Map<string, { name: string; url: string; parent: string | null }>();
  /** The items the base has where Places has them rather than as a line gives them. */
  const held = new Set<string>();
  for (const t of tables) {
    const folderAt = new Map(
      t.entries.filter((e) => e.kind === "folder").map((e) => [e.path.join("\0"), e.guid]),
    );
    for (const e of t.entries) {
      const parent =
        e.path.length === 1 ? t.folder : (folderAt.get(e.path.slice(0, -1).join("\0")) ?? null);
      known.set(e.guid, { name: e.path.at(-1)!, url: e.url ?? "", parent });
      const left = e.inPlaces;
      const at = left && all.get(e.guid);
      if (!left || !at) continue;
      const url = at.node.typeCode === TYPE_BOOKMARK ? normUrl(at.node.uri) : "";
      const atParent = at.parent === t.folder ? "" : at.parent;
      // A held line's name is the line's; Places keeps a title that reads as that name.
      const named = left.name === (at.node.title ?? "") || left.name === placesTitle(at.node);
      if (url === left.url && named && atParent === left.parent) {
        held.add(e.guid);
      }
    }
  }
  const asBase = (g: string) => {
    const was = known.get(g);
    const at = all.get(g);
    if (!was || !at) return false;
    const url = at.node.typeCode === TYPE_BOOKMARK ? normUrl(at.node.uri) : "";
    // Stryker disable next-line StringLiteral: no line's name is "" or the stand-in
    const named = was.name === placesTitle(at.node) || was.name === (at.node.title ?? "");
    return named && url === was.url && at.parent === was.parent;
  };
  const out = new Set<string>();
  const list = (g: string) => {
    const at = all.get(g);
    if (!at || never.has(g) || input.normal.has(g)) return;
    out.add(g);
  };
  // Stryker disable next-line ArrayDeclaration: a stand-in is no guid of Places, which list() skips
  for (const g of input.base?.local ?? []) list(g);
  for (const g of input.added) list(g);
  for (const g of input.changed) if (!asBase(g) || held.has(g)) list(g);
  return [...out];
}

/**
 * The items a private window made or changed (`marked`) that Places has outside every table's
 * folder (`folders`), whose marks a run keeps (Behaviour 12): no run changes a bookmark outside
 * the mirrored folders (Behaviour 21), so Places keeps what that window gave the item, and a
 * table could take it over later without a normal window having changed it, after `:bookmarks
 * forget` when nothing is followed. With the mark kept, the forget lists it; a normal window that
 * moves it into a mirrored folder while the mirror follows it still makes it an ordinary item.
 */
export function marksOutside(input: {
  places: PlacesNode;
  folders: Iterable<string>;
  marked: Iterable<string>;
}): string[] {
  const all = indexPlaces(input.places);
  const folders = new Set(input.folders);
  const inside = (g: string) => {
    // Stryker disable next-line OptionalChaining: each parent is a node of the tree
    for (let at: string | null | undefined = g; at; at = all.get(at)?.parent) {
      if (folders.has(at)) return true;
    }
    return false;
  };
  return [...new Set(input.marked)].filter((g) => all.has(g) && !inside(g));
}

/** What `mergeOutside` reads. */
export type MergeInput = {
  text: string;
  source: BookmarksSource;
  base: RunBase & { local?: readonly string[] };
  places: PlacesNode;
  bookmarklets: BookmarkletsSetting;
  hold?: ReadonlySet<string>;
  local?: ReadonlySet<string>;
  putBackGuids?: ReadonlySet<string>;
  keepRemovals?: boolean;
  meta?: PlacesMeta;
  putBackMeta?: boolean;
};

/** A merge `mergeOutside` made. */
export type MergeResult = {
  ok: true;
  text: string | null;
  base: RunBase;
  removing: { table: string; count: number; had: number }[];
  conflicts: { table: string; path: string[]; what: "change" | "removal" }[];
  putBack: { table: string; id: string }[];
  renamed: { table: string; from: string; to: string }[];
  keep: string[];
  local: string[];
};

/**
 * Merges Places' outside changes into the bookmarks file (Delivery slice 3). Returns the file's
 * new text (null when it needs no change), the base to plan the run with (each item at its new
 * path, with its guid), and what the host says or asks:
 *
 * - `removing`: bookmarks the edit removes per table, for Behaviour 13's question (D14);
 * - `conflicts`: items both sides changed, where the file won and Places is put back;
 * - `putBack`: those items (and changes the file cannot take) by table and guid (Sync keeps it
 *   across devices; `table` for the table's folder), for the loop guard;
 * - `renamed`: Places items written under another name (Behaviour 15);
 * - `keep`: Places items the file does not hold that stay as they are (planMirror's `keep`);
 * - `local`: of `local`, the items still there: in a merged table's folder as items the base
 *   does not know, or outside every merged table's folder (a paused table's, one whose table
 *   left the file, a base without tables), where no merge reads them; those are in `keep` too.
 *
 * `local` lists items made in a private window (Behaviour 12): they stay in Places and out of the
 * file, as everything under them. `putBackGuids` lists items whose Places change is not written
 * (made in a private window) but put back. A table in `hold` (the loop guard) is left as it is.
 * `keepRemovals` (the user answered `n` to Behaviour 13's question, or did not answer): every
 * removal Places made, a workspace folder's included, is put back from the file, while the rest
 * of the change (additions, renames, moves) is still written, so declining a removal never
 * deletes what the same batch added.
 *
 * `meta`, Places' keywords and tags, merges those too (docs/specs/bookmarks-tags-keywords.md
 * Behaviours 13, 16 and 17); without it a line with any is an error. A table whose base does not
 * know them yet is left to the plan's first run. What the URL of an item of `putBackGuids` got, or
 * that of an item of `local` which the base's own `local` does not list yet, stays in Places, and
 * the base returned names it in `withheld` so that no later run writes it (Behaviour 16); what
 * such a URL lost that a table line names is put back.
 * `putBackMeta` (docs/specs/bookmarks-tags-keywords.md, Delivery step 2, file to Places only):
 * no keyword or tag from Places is written; a table line's are put back, as `putBackGuids` puts
 * back a private window's, and every other line, new ones too, stays a URL string.
 */
export function mergeOutside(input: MergeInput): MergeResult | { ok: false; error: string } {
  const { text, source, base, places, bookmarklets } = input;
  const hold = input.hold ?? new Set<string>();
  const local = input.local ?? new Set<string>();
  const noWrite = input.putBackGuids ?? new Set<string>();
  const keepRemovals = input.keepRemovals === true;
  const takeMeta = input.putBackMeta !== true;
  /** The keywords the file set, by URL, as the base records them (Design decision 5). */
  // A stand-in reads as `undefined\0undefined`, and no bookmark's URL is `undefined`.
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: as said above
  const fileSet = new Set((input.base?.fileKeywords ?? []).map((k) => `${k.keyword}\0${k.url}`));
  const withMeta = { meta: !!input.meta };
  const s = scanBookmarkLines(text, withMeta);
  if ("error" in s) return { ok: false, error: `${source}: ${s.error}` };
  // A path named twice ("a/x" and "a/ x") has no layout of lines that gives the merged order, so
  // the file is refused with the reader's own error, at the same line. A name the reader refuses
  // (a control, bidirectional or hidden character, or one over 4,096 characters) is refused the same way, whether or not the
  // merge edits the file: the path keys below join names with U+0000, so "a\u0000b" and the
  // folders a/b would share a key and the line would be rewritten as a/b.
  for (const t of s.tables) {
    const seen = new Map<string, number>();
    for (const l of t.lines) {
      const badName = bookmarkNamesProblem(l.names);
      if (badName) return { ok: false, error: `${source}:${l.line}: ${badName}` };
      // Stryker disable next-line StringLiteral: the kinds' keys stay apart
      const key = keyOf(l.folder ? "f" : "b", l.names);
      const first = seen.get(key);
      if (first === undefined) {
        seen.set(key, l.line);
        continue;
      }
      const shown = echo(formatBookmarkPath(l.names) + (l.folder ? "/" : ""));
      return { ok: false, error: `${source}:${l.line}: same path as line ${first}: ${shown}` };
    }
  }
  const all = indexPlaces(places);
  const urlNow = (g: string) => {
    const n = all.get(g)?.node;
    return n?.typeCode === TYPE_BOOKMARK ? normUrl(n.uri) : undefined;
  };
  const placesMeta = input.meta
    ? placesState(input.meta, base, urlNow, privately(), tableLines())
    : null;
  const toolbar = all.get(PLACES_ROOTS.toolbar)?.node;
  const baseFolders = new Set(base.tables.map((t) => t.folder));
  const everyBaseGuid = new Set(base.tables.flatMap((t) => t.entries.map((e) => e.guid)));
  /**
   * A base item that a run left in the folders of another table than its own, where Places
   * still has it as the base says (`inPlaces`): a bookmark whose removal a keyword holds
   * (docs/specs/bookmarks-tags-keywords.md, Behaviour 6) that was moved there and could not be
   * put back. It is no item that came into that table, so it gets no line there, and its own
   * table keeps its entry. Its folder there is that table's own or one its base has: under a
   * folder that came over itself, the item came with it and is written as any other.
   */
  const tableOfGuid = new Map<string, string>();
  const leftAt = new Map<string, NonNullable<BaseEntry["inPlaces"]>>();
  for (const t of base.tables) {
    tableOfGuid.set(t.folder, t.name);
    for (const e of t.entries) {
      tableOfGuid.set(e.guid, t.name);
      if (e.inPlaces) leftAt.set(e.guid, e.inPlaces);
    }
  }
  const leftElsewhere = (g: string) => {
    const left = leftAt.get(g);
    const at = all.get(g);
    if (!left || !at?.parent || at.parent !== left.parent) return false;
    const url = at.node.typeCode === TYPE_BOOKMARK ? normUrl(at.node.uri) : "";
    if (url !== left.url || (at.node.title ?? "") !== left.name) return false;
    const there = tableOfGuid.get(at.parent);
    return there !== undefined && there !== tableOfGuid.get(g);
  };
  /** guid → base name and parent */
  const inBase = new Map<string, { name: string; parent: string | null }>();
  for (const t of base.tables) {
    const folderAt = new Map(
      t.entries.filter((e) => e.kind === "folder").map((e) => [e.path.join("\0"), e.guid]),
    );
    for (const e of t.entries) {
      const parent =
        e.path.length === 1 ? t.folder : (folderAt.get(e.path.slice(0, -1).join("\0")) ?? null);
      inBase.set(e.guid, { name: e.path.at(-1)!, parent });
    }
  }
  const s0 = s;
  const fileTables = new Map(s.tables.map((t) => [t.name, t]));

  const removing: MergeResult["removing"] = [];
  const conflicts: MergeResult["conflicts"] = [];
  const putBack: MergeResult["putBack"] = [];
  const renamed: MergeResult["renamed"] = [];
  const keep: string[] = [];
  const localNow = new Set<string>();
  const ops: LineOp[] = [];
  /** new lines so far, for an id each: every table's are in one edit */
  let made = 0;
  /** renames and removals of tables, after the line edits (they name tables) */
  const tail: LineOp[] = [];
  /** table name → its next base, by the base's order */
  const next = new Map<string, BaseTable>();
  /** every bookmark the merged file holds, with its keyword and tags as each side has them */
  const marks: BookmarkMark[] = [];
  /** final table name → its merged tree, to check the edit against */
  const merged = new Map<string, MNode>();
  /** the file's table names once the edit is done */
  const names = new Set<string>(fileTables.keys());

  /**
   * Every item a private window changed or made since the last run, and what is in a folder made
   * there. An item the base already lists as made there is not new: a later change of its URL's
   * keyword or tags is a normal window's unless `putBackGuids` names it.
   */
  function privately() {
    const out = new Set(noWrite);
    const listed = new Set(base.local);
    const stack = [...local].flatMap((g) => (listed.has(g) ? [] : (all.get(g)?.node ?? [])));
    while (stack.length) {
      const n = stack.pop()!;
      if (n.guid) out.add(n.guid);
      stack.push(...(n.children ?? []));
    }
    return out;
  }

  /** The file's table lines. */
  function tableLines() {
    return (s as { tables: ScanTable[] }).tables.flatMap((t) =>
      t.lines.flatMap(({ value, meta }) => {
        const u = lineUrl(value);
        // Stryker disable next-line StringLiteral: nothing is withheld on a line without a URL
        return !meta || "error" in u ? [] : [{ url: u.url, meta }];
      }),
    );
  }

  /**
   * Each base table's folder now (D6): the base's while it is at the toolbar's top, else (a guid
   * Sync's dedupe changed) the one top-level folder of the table's name no other table holds.
   */
  // Stryker disable ArrayDeclaration: a stand-in has no status, which both loops over it skip
  const resolved: {
    t: BaseTable;
    folder: string | null;
    status: "ok" | "held" | "fileGone" | "gone";
  }[] = [];
  // Stryker restore ArrayDeclaration
  const taken = new Set<string>();
  for (const t of base.tables) {
    if (hold.has(t.name)) {
      resolved.push({ t, folder: t.folder, status: "held" });
      // Stryker disable next-line CallExpression: baseFolders rules it out
      taken.add(t.folder);
    } else if (!fileTables.has(t.name)) {
      resolved.push({ t, folder: t.folder, status: "fileGone" });
      // Stryker disable next-line CallExpression: baseFolders rules it out
      taken.add(t.folder);
    }
  }
  for (const t of base.tables) {
    if (hold.has(t.name) || !fileTables.has(t.name)) continue;
    const at = all.get(t.folder);
    if (at && at.node.typeCode === TYPE_FOLDER && at.parent === PLACES_ROOTS.toolbar) {
      resolved.push({ t, folder: t.folder, status: "ok" });
      // Stryker disable next-line CallExpression: baseFolders rules it out
      taken.add(t.folder);
    } else if (!at) {
      // Only when exactly one such folder is there: a second folder of the name may be the
      // user's own, and reading against it would count every bookmark as removed.
      // Stryker disable next-line ArrayDeclaration: a stand-in has no typeCode
      const candidates = (toolbar?.children ?? []).filter(
        (c) =>
          c.typeCode === TYPE_FOLDER &&
          c.guid &&
          !baseFolders.has(c.guid) &&
          !everyBaseGuid.has(c.guid) &&
          !taken.has(c.guid) &&
          placesTitle(c) === t.name,
      );
      const alias = candidates.length === 1 ? candidates[0] : undefined;
      if (alias?.guid) {
        resolved.push({ t, folder: alias.guid, status: "ok" });
        // Stryker disable next-line CallExpression: names are unique
        taken.add(alias.guid);
      } else resolved.push({ t, folder: null, status: "gone" });
    } else resolved.push({ t, folder: null, status: "gone" });
  }

  /** A table's file lines as (kind, path, url, keyword and tags) keys: whether the file changed it since the base. */
  const fileChanged = (t: BaseTable, ft: ScanTable) => {
    const key = (kind: string, path: string[], url: string | null | undefined, m: unknown) =>
      `${keyOf(kind, path)}\u0001${kind === "bookmark" ? url : ""}\u0001${JSON.stringify(m)}`;
    const want = new Set(
      t.entries.map((e) => key(e.kind, e.path, e.url, metaKey(e.meta?.owned ? e.meta : undefined))),
    );
    const got = new Set(
      walk(fileTree(ft)).map(({ node, path }) =>
        key(node.kind, path, node.url, metaKey(node.meta ?? undefined)),
      ),
    );
    return want.size !== got.size || [...got].some((k) => !want.has(k));
  };

  // Tables whose folder went (Behaviour 20, "all"): a removal of the table, unless the file
  // changed it meanwhile, which keeps it and its folder is made again.
  /** the folders of tables that stay: no other table writes what they hold */
  const tableFolders = new Set<string>();
  for (const r of resolved) {
    if (r.status !== "gone") {
      if (r.folder) tableFolders.add(r.folder);
      continue;
    }
    const ft = fileTables.get(r.t.name)!;
    if (keepRemovals) {
      r.status = "fileGone"; // declined: the run makes its folder again
      tableFolders.add(r.t.folder);
      continue;
    }
    if (fileChanged(r.t, ft)) {
      conflicts.push({ table: r.t.name, path: [], what: "removal" });
      putBack.push({ table: r.t.name, id: "table" });
      r.status = "fileGone"; // kept as it is: the run makes its folder again
      tableFolders.add(r.t.folder);
      continue;
    }
    const had = r.t.entries.filter((e) => e.kind === "bookmark").length;
    removing.push({ table: r.t.name, count: had, had });
    tail.push({ op: "removeTable", name: r.t.name });
    // Stryker disable next-line CallExpression: otherBase refuses its name
    names.delete(r.t.name);
  }

  for (const r of resolved) {
    if (r.status === "held" || r.status === "fileGone") {
      next.set(r.t.name, structuredClone(r.t));
      continue;
    }
    if (r.status !== "ok") continue;
    const t = r.t;
    const ft = fileTables.get(t.name)!;
    // Stryker disable next-line OptionalChaining: the folder is indexed
    const folderNode = all.get(r.folder!)?.node!;
    const table = mergeTable(t, ft, folderNode);
    // One relayout always settles the order (below), so mergeTable gives no error.
    // Stryker disable next-line StringLiteral,ObjectLiteral,BooleanLiteral: as said above
    if ("error" in table) return { ok: false, error: table.error };
    // The workspace's folder renamed (Behaviour 20, "all"): the table's header is renamed, when
    // the new name is one a table can have and the file has no table of it.
    let name = t.name;
    const title = placesTitle(folderNode);
    if (title !== t.name) {
      const otherBase = base.tables.some((b) => b !== t && b.name === title);
      if (!tableNameProblem(title) && !names.has(title) && !otherBase && !noWrite.has(t.folder)) {
        tail.push({ op: "renameTable", from: t.name, to: title });
        // Stryker disable next-line CallExpression: otherBase refuses its name
        names.delete(t.name);
        names.add(title);
        name = title;
      } else putBack.push({ table: t.name, id: "table" });
    }
    merged.set(name, table.root);
    next.set(t.name, {
      name,
      folder: r.folder!,
      entries: table.entries,
      ...(placesMeta && t.meta ? { meta: true as const } : {}),
    });
  }
  if (placesMeta) writeMeta(placesMeta);

  /** The merged keywords and tags as edits of the lines, and in the base and the trees. */
  function writeMeta(places: MetaState) {
    const gone = new Set(tail.flatMap((o) => (o.op === "removeTable" ? [o.name] : [])));
    const mergedNow = new Set(resolved.flatMap((r) => (r.status === "ok" ? [r.t.name] : [])));
    const fixed = s0.tables
      .filter((t) => !gone.has(t.name) && !mergedNow.has(t.name))
      .flatMap((t) => t.lines)
      .flatMap((l) => {
        const u = lineUrl(l.value);
        return l.meta && "url" in u ? [{ url: u.url, meta: l.meta }] : [];
      });
    for (const m of agreeMarks(marks, fixed, places)) {
      conflicts.push({ table: m.table, path: m.path, what: "change" });
    }
    for (const m of marks) {
      m.node.meta = m.meta;
      const same = m.file && m.meta ? sameMeta(m.file, m.meta) : m.file === m.meta;
      if (m.added) {
        if (m.meta) m.added.meta = m.meta;
      } else if (!same) ops.push({ op: "replace", line: m.node.line!, meta: m.meta });
      if (!m.entry || !m.known) continue;
      const moved = m.fileUrl !== null && m.was?.url !== undefined && m.fileUrl !== m.was.url;
      const base = mergedBase(m.was?.meta, m.file, m.meta, places.at(m.url), moved);
      if (base) m.entry.meta = base;
    }
  }

  /**
   * The merge of one table whose folder is there.
   * @param folderNode  its folder in Places now
   */
  function mergeTable(
    t: BaseTable,
    ft: ScanTable,
    folderNode: PlacesNode,
  ): { root: MNode; entries: BaseEntry[] } | { error: string } {
    const root = fileTree(ft);
    // The base: each entry by path, by URL, its parent's guid ("" for the folder itself), and each
    // folder's children in the order both sides last agreed on.
    const byPath = new Map<string, BaseEntry>();
    const byUrl = new Map<string, BaseEntry[]>();
    for (const e of t.entries) {
      byPath.set(keyOf(e.kind, e.path), e);
      // Stryker disable next-line LogicalOperator: read with a bookmark's URL only
      if (e.kind === "bookmark" && e.url) {
        const list = byUrl.get(e.url) ?? [];
        list.push(e);
        byUrl.set(e.url, list);
      }
    }
    const byGuid = new Map(t.entries.map((e) => [e.guid, e]));
    const baseGuids = new Set(byGuid.keys());
    const baseParent = (e: BaseEntry) =>
      e.path.length === 1 ? "" : (byPath.get(keyOf("folder", e.path.slice(0, -1)))?.guid ?? null);
    const baseKids = new Map<string, string[]>();
    for (const e of t.entries) {
      const p = baseParent(e);
      if (p === null) continue;
      // Stryker disable next-line ArrayDeclaration: a stand-in is no node's id
      const list = baseKids.get(p) ?? [];
      list.push(e.guid);
      baseKids.set(p, list);
    }

    // The file's lines matched to the base as the plan matches them (D4): by path, else a
    // bookmark by the one base entry of its URL whose path the file no longer has.
    const nodes = walk(root);
    // Stryker disable next-line ArrowFunction: fileOf holds each path match
    const filePaths = new Set(nodes.map(({ node, path }) => keyOf(node.kind, path)));
    /** base guid → the file's node */
    const fileOf = new Map<string, MNode>();
    for (const { node, path } of nodes) {
      const e = byPath.get(keyOf(node.kind, path));
      if (!e) continue;
      node.id = e.guid;
      node.same = node.kind === "folder" || node.url === e.url;
      fileOf.set(e.guid, node);
    }
    for (const { node } of nodes) {
      if (node.id || node.kind !== "bookmark") continue;
      const list = byUrl.get(node.url as string) ?? [];
      const only = list.length === 1 ? list[0] : undefined;
      // Stryker disable next-line StringLiteral: fileOf holds each path match
      if (only && !filePaths.has(keyOf("bookmark", only.path)) && !fileOf.has(only.guid)) {
        node.id = only.guid;
        node.same = false;
        fileOf.set(only.guid, node);
      }
    }

    // Places under the table's folder, each item named as the file would name it, other tables'
    // folders left to them. An item the base does not know that the file will not hold (a URL it
    // refuses, a path deeper than it allows, one made in a private window) stays in Places as it
    // is, with everything in it, and takes no name from the items the file holds.
    /** Places guid → item */
    const byReal = new Map<string, PItem>();
    /** Places parent ("" the table's folder) → children */
    const realKids = new Map<string, string[]>();
    /** Places folders holding an item that stays: never removed with it */
    // Stryker disable next-line ArrayDeclaration: ensureFolder skips a non-item
    const stayIn: string[] = [];
    // A base item whose guid Sync's dedupe changed, found before Places' items are named so that it
    // keeps its name as any unchanged item does (#1925): an item no base knows, of the kind, name
    // and URL of a base item gone from Places, in the folder that held it. Otherwise a same-titled
    // addition above it takes its name, and it reads as removed.
    /** parent's base guid, kind, name and URL → a gone entry */
    const gone = new Map<string, BaseEntry>();
    for (const e of t.entries) {
      const b = inBase.get(e.guid);
      // Stryker disable next-line OptionalChaining: inBase holds every entry
      if (all.has(e.guid) || !b?.parent) continue;
      gone.set(`${b.parent}\0${keyOf(e.kind, [b.name])}\0${e.url ?? ""}`, e);
    }
    /** Places guid → base guid */
    const deduped = new Map<string, string>();
    const stack: [PlacesNode, string, number][] = [[folderNode, "", 0]];
    while (stack.length) {
      const [n, id, depth] = stack.pop()!;
      const here = id ? (deduped.get(id) ?? id) : t.folder;
      const kids: PlacesNode[] = [];
      // Stryker disable next-line ArrayDeclaration: a stand-in has no guid
      for (const c of n.children ?? []) {
        if (!c.guid || tableFolders.has(c.guid)) continue;
        if (c.typeCode !== TYPE_BOOKMARK && c.typeCode !== TYPE_FOLDER) continue;
        const own = baseGuids.has(c.guid);
        // The plan holds it for its own table, or removes it once nothing holds it: it is not
        // kept here for good.
        if (!own && leftElsewhere(c.guid)) {
          stayIn.push(id);
          continue;
        }
        const isPrivate = !own && (local.has(c.guid) || noWrite.has(c.guid));
        const refused =
          !own &&
          (depth + 1 > MAX_BOOKMARK_DEPTH ||
            (c.typeCode === TYPE_BOOKMARK && "error" in writableUrl(normUrl(c.uri), bookmarklets)));
        if (!isPrivate && !refused) {
          kids.push(c);
          continue;
        }
        if (isPrivate) localNow.add(c.guid);
        else stayIn.push(id);
        const under: PlacesNode[] = [c];
        while (under.length) {
          const x = under.pop()!;
          // A table's folder that was put inside it is that table's, with what it holds.
          if (x.guid && (tableFolders.has(x.guid) || baseFolders.has(x.guid))) continue;
          if (x.guid && (x.typeCode === TYPE_BOOKMARK || x.typeCode === TYPE_FOLDER))
            keep.push(x.guid);
          under.push(...(x.children ?? []));
        }
      }
      for (const c of kids) {
        const g = c.guid as string;
        if (everyBaseGuid.has(g)) continue;
        const kind = c.typeCode === TYPE_BOOKMARK ? "bookmark" : "folder";
        const url = kind === "bookmark" ? normUrl(c.uri) : "";
        const key = `${here}\0${keyOf(kind, [placesTitle(c)])}\0${url}`;
        const e = gone.get(key);
        if (!e) continue;
        deduped.set(g, e.guid);
        gone.delete(key);
      }
      const list: string[] = [];
      for (const k of placesNamed(kids, here, inBase, deduped)) {
        const g = k.node.guid!;
        byReal.set(g, {
          kind: k.kind,
          name: k.name,
          title: k.node.title ?? "",
          url: k.url,
          parent: id,
          real: g,
          depth: depth + 1,
        });
        list.push(g);
        if (k.kind === "folder") stack.push([k.node, g, depth + 1]);
      }
      realKids.set(id, list);
    }
    const placesPath = (g: string): string[] => {
      const out: string[] = [];
      for (let at = byReal.get(g); at; at = at.parent ? byReal.get(at.parent) : undefined) {
        out.unshift(at.name);
        // Stryker disable next-line ArithmeticOperator: a new item is no deeper than the limit
        if (out.length > MAX_BOOKMARK_DEPTH + 1) break;
      }
      return out;
    };

    // A base item whose guid Sync's dedupe changed and the walk did not find in its folder is the
    // Places item of the same kind, path and URL that no table of the base knows. Dedupe gives a
    // guid the base has never seen, so an item moved in from another table is a move, and a base
    // guid still anywhere in Places (moved to another table, or out of every table) is that item,
    // and a new one in its old place is an addition.
    /** new guid → base guid */
    const aliasOf = new Map<string, string>(deduped);
    const aliased = new Set(deduped.values());
    const unknown = new Map<string, string>();
    for (const [g, p] of byReal) {
      if (!everyBaseGuid.has(g))
        unknown.set(`${keyOf(p.kind, placesPath(g))}\u0001${p.url ?? ""}`, g);
    }
    for (const e of t.entries) {
      if (all.has(e.guid) || aliased.has(e.guid)) continue;
      const g = unknown.get(`${keyOf(e.kind, e.path)}\u0001${e.kind === "bookmark" ? e.url : ""}`);
      if (g && !aliasOf.has(g)) aliasOf.set(g, e.guid);
    }
    const canon = (g: string) => aliasOf.get(g) ?? g;
    /** identity (base guid, else Places guid) → item */
    const P = new Map<string, PItem>();
    for (const [g, p] of byReal) P.set(canon(g), { ...p, parent: p.parent ? canon(p.parent) : "" });
    const porder = new Map<string, string[]>();
    for (const [parent, list] of realKids) porder.set(parent ? canon(parent) : "", list.map(canon));
    const real = (id: string) => P.get(id)?.real ?? id;
    /**
     * Whether Places has the item as `inPlaces` says: what it had when a run that did not finish
     * left this base, or where a held item stays, is no change made there. By the title, URL and
     * folder Places holds, not by the name the file would give it, which other items change.
     */
    const asLeft = (e: BaseEntry, p: PItem) => {
      const left = e.inPlaces;
      return (
        !!left &&
        (p.url ?? "") === left.url &&
        p.title === left.name &&
        real(p.parent) === left.parent
      );
    };

    const writable = (p: PItem) =>
      p.depth <= MAX_BOOKMARK_DEPTH &&
      (p.kind === "folder" || !("error" in writableUrl(p.url as string, bookmarklets)));

    /** identity → its node in the merged tree */
    const nodeOf = new Map<string, MNode>(fileOf);
    /**
     * The file's own items (no base guid) of each folder, by kind, name and URL: an item Places
     * added there too is the same item.
     */
    const fileOnly = new Map<MNode, Map<string, MNode>>();
    const takeFileOnly = (folder: MNode, key: string) => {
      let index = fileOnly.get(folder);
      if (!index) {
        index = new Map();
        for (const c of folder.children) {
          const k = `${c.kind}\0${c.name}\0${c.url ?? ""}`;
          if (c.id === null && !index.has(k)) index.set(k, c);
        }
        // Stryker disable next-line CallExpression: a taken node has an id
        fileOnly.set(folder, index);
      }
      const n = index.get(key);
      // Stryker disable next-line ConditionalExpression,CallExpression: no key is taken twice
      if (n) index.delete(key);
      return n;
    };
    const ensureFolder = (id: string): MNode => {
      const chain: string[] = [];
      let at = id;
      // Stryker disable next-line StringLiteral: P has no item ""
      while (at !== "" && !nodeOf.has(at) && chain.length <= MAX_BOOKMARK_DEPTH + 1) {
        const p = P.get(at);
        if (!p) break;
        chain.push(at);
        at = p.parent;
      }
      // Stryker disable next-line StringLiteral: nodeOf has no ""
      let parent = at === "" ? root : (nodeOf.get(at) ?? root);
      for (const c of chain.reverse()) {
        const p = P.get(c)!;
        // A folder the file added under the same name is the same folder.
        let n = takeFileOnly(parent, `folder\0${p.name}\0`);
        if (n) n.id = c;
        else {
          // A folder of the base that has no line any more, written again for what it holds:
          // under the name the file had for it where Places' name is no change to write.
          const e = byGuid.get(c);
          const mine = e && (noWrite.has(p.real) || asLeft(e, p)) ? e.path.at(-1) : undefined;
          n = mk("folder", mine ?? p.name, null);
          n.id = c;
          n.fromPlaces = true;
          attach(parent, n);
        }
        nodeOf.set(c, n);
        parent = n;
      }
      // Stryker disable next-line StringLiteral: nodeOf has no ""
      return id === "" ? root : (nodeOf.get(id) ?? root);
    };
    const pathOf = (n: MNode) => {
      const out: string[] = [];
      for (let at: MNode | null = n; at && at !== root; at = at.parent) out.unshift(at.name);
      return out;
    };
    const conflicted = new Set<MNode>();
    const conflict = (n: MNode, what: "change" | "removal") => {
      if (conflicted.has(n)) return;
      conflicted.add(n);
      const path = pathOf(n);
      conflicts.push({ table: t.name, path, what });
      putBack.push({ table: t.name, id: n.id ? `guid\0${n.id}` : keyOf(n.kind, path) });
    };

    // Each base item, by what each side did to it since the base.
    const accepted: string[] = [];
    const fromPlaces: string[] = [];
    let dropped = 0;
    for (const e of t.entries) {
      const p = P.get(e.guid);
      const f = fileOf.get(e.guid);
      let pState = !p
        ? "removed"
        : !asLeft(e, p) &&
            (p.parent !== baseParent(e) ||
              p.name !== e.path.at(-1) ||
              (e.kind === "bookmark" && p.url !== e.url))
          ? "changed"
          : // Stryker disable next-line StringLiteral: only changed and removed are read
            "same";
      // A line's keyword or tags alone count as a change where Places removed the item. A
      // keyword or tag Places gave the URL does not bring back a line the file removed: a run
      // cannot tell one given meanwhile from one given while it applied the removal, so the
      // bookmark is held for a keyword set outside the file and goes otherwise
      // (docs/specs/bookmarks-tags-keywords.md, Behaviours 6 and 13).
      const known = placesMeta && e.kind === "bookmark";
      const newMeta = known && f && changedInFile(t.meta && e.meta, f.meta);
      const fState = !f ? "removed" : f.same && (p || !newMeta) ? "same" : "changed";
      // A removal the user declined: the file's line stays and Places gets it back.
      if (pState === "removed" && keepRemovals) pState = "same";
      // Made in a private window, or a change the file cannot hold: put back (Behaviour 12, 4).
      if (pState === "changed" && p && (noWrite.has(p.real) || !writable(p))) {
        putBack.push({ table: t.name, id: `guid\0${e.guid}` });
        // Stryker disable next-line StringLiteral: only changed and removed are read
        pState = "same";
      }
      // Both sides made the same change (Sync and git carrying one edit): nothing to do.
      if (pState === "changed" && p && f && fState === "changed") {
        // Stryker disable next-line OptionalChaining: every file node is still in the tree here
        const fParent = f.parent === root ? "" : (f.parent?.id ?? null);
        // Stryker disable next-line StringLiteral: only changed and removed are read
        if (f.name === p.name && f.url === p.url && fParent === p.parent) pState = "same";
      }
      if (pState === "changed") {
        if (fState === "same") accepted.push(e.guid);
        else if (fState === "changed") conflict(f!, "change");
        else if (e.kind === "bookmark") fromPlaces.push(e.guid);
      } else if (pState === "removed") {
        if (fState === "same") {
          const n = f!;
          if (n.kind === "bookmark") {
            detach(n);
            // Stryker disable next-line CallExpression: its id is not read again
            nodeOf.delete(e.guid);
            dropped++;
          } else n.dropped = true;
        } else if (fState === "changed") conflict(f!, "removal");
      }
    }
    // Items only Places has, in Places' order: written where Places has them.
    const added: string[] = [];
    const order: string[] = [""];
    for (let i = 0; i < order.length; i++) {
      // Stryker disable next-line ArrayDeclaration: porder holds every folder of P
      for (const id of porder.get(order[i]!) ?? []) {
        // Stryker disable next-line OptionalChaining: porder's ids are in P
        if (P.get(id)?.kind === "folder") order.push(id);
        if (!baseGuids.has(id)) added.push(id);
      }
    }

    for (const id of accepted) {
      const n = nodeOf.get(id)!;
      const p = P.get(id)!;
      n.name = p.name;
      n.fromPlaces = true;
      if (n.kind === "bookmark" && n.url !== p.url) {
        n.url = p.url;
        n.raw = null;
      }
      const to = ensureFolder(p.parent);
      if (n.parent !== to) {
        detach(n);
        attach(to, n);
      }
    }
    for (const id of [...fromPlaces, ...added]) {
      const p = P.get(id)!;
      if (p.kind === "folder") {
        ensureFolder(id);
        continue;
      }
      const to = ensureFolder(p.parent);
      // A bookmark the file added at the same place is the same bookmark.
      const same = takeFileOnly(to, `bookmark\0${p.name}\0${p.url ?? ""}`);
      if (same) {
        same.id = id;
        nodeOf.set(id, same);
        continue;
      }
      const n = mk("bookmark", p.name, p.url);
      n.id = id;
      n.fromPlaces = true;
      nodeOf.set(id, n);
      attach(to, n);
    }
    // The folders above an item that stays in Places stay, so the run never removes it with them.
    // Stryker disable next-line StringLiteral: ensureFolder skips a non-item
    for (const id of stayIn) ensureFolder(id ? canon(id) : "");
    // Folders Places removed go once nothing the file keeps is left in them.
    for (let again = true; again;) {
      again = false;
      for (const n of nodeOf.values()) {
        if (n.kind !== "folder" || !n.dropped || !n.parent) continue;
        if (n.children.length) continue;
        detach(n);
        again = true;
      }
    }
    for (const n of nodeOf.values()) {
      if (n.kind === "folder" && n.dropped && n.parent) {
        // Stryker disable next-line BooleanLiteral: dropped is not read again
        n.dropped = false;
        conflict(n, "removal");
      }
    }
    if (dropped) {
      removing.push({
        table: t.name,
        count: dropped,
        had: t.entries.filter((e) => e.kind === "bookmark").length,
      });
    }

    // Names and order, folder by folder: a name Places gives that the file already uses is made
    // unique (Behaviour 15); a folder whose order the file did not change takes Places' order,
    // with the file's own new lines after the line they followed.
    const folders: MNode[] = [
      root,
      // Stryker disable next-line MethodExpression: a bookmark has nothing to lay out
      ...walk(root)
        .map((x) => x.node)
        .filter((n) => n.kind === "folder"),
    ];
    for (const d of folders) {
      // The file's own names first (they are unique already), then Places', made unique.
      const unique = uniqueNamer();
      for (const c of d.children) if (!c.fromPlaces) unique(c.name, c.kind);
      for (const c of d.children) {
        if (!c.fromPlaces) continue;
        const from = c.name;
        const name = unique(from, c.kind);
        if (name !== from) {
          c.name = name;
          renamed.push({ table: t.name, from, to: name });
        }
      }
      // Stryker disable next-line LogicalOperator: a folder not in Places has no order there
      const pid = d === root ? "" : d.id !== null && P.has(d.id) ? d.id : null;
      if (pid === null) continue;
      const inPlaces = new Set(
        // Stryker disable next-line ArrayDeclaration: porder holds every folder of P
        (porder.get(pid) ?? []).map((id) => nodeOf.get(id)).filter((n) => n && n.parent === d),
      );
      // Stryker disable next-line ArrayDeclaration: a stand-in is no node's id
      const was = baseKids.get(pid) ?? [];
      const wasSet = new Set(was);
      const fileRel = d.fileKids.map((n) => n.id).filter((id) => id !== null && wasSet.has(id));
      const fileSet = new Set(fileRel);
      const baseRel = was.filter((id) => fileSet.has(id));
      if (!samePath(fileRel as string[], baseRel)) {
        // The file's order wins, and what Places put in the folder still goes where Places has
        // it: after the item before it there. Appended instead, a Places addition would land at
        // the end or in its place depending on whether the file's reorder was read in this
        // merge or an earlier one (#2476).
        const own = new Set(d.fileKids);
        const extra = new Set(d.children.filter((c) => !own.has(c)));
        if (!extra.size) continue;
        const hung = new Map<MNode | null, MNode[]>();
        let prev: MNode | null = null;
        // Stryker disable next-line ArrayDeclaration: porder holds every folder of P
        for (const id of porder.get(pid) ?? []) {
          const n = nodeOf.get(id);
          if (!n || n.parent !== d) continue;
          if (!extra.delete(n)) {
            prev = n;
            continue;
          }
          const list = hung.get(prev) ?? [];
          list.push(n);
          hung.set(prev, list);
        }
        const kept = d.children.filter((c) => own.has(c));
        d.children = [
          ...(hung.get(null) ?? []),
          ...kept.flatMap((n) => [n, ...(hung.get(n) ?? [])]),
          ...extra,
        ];
        continue;
      }
      // Stryker disable next-line ArrayDeclaration: porder holds every folder of P
      const result: MNode[] = (porder.get(pid) ?? [])
        .map((id) => nodeOf.get(id)!)
        .filter((n) => inPlaces.has(n));
      // The others (the file's own lines) go after the child they follow in the file's order:
      // each run of them hangs on the last placed child before it, or at the front.
      const placed = new Set(result);
      const after = new Map<MNode | null, MNode[]>();
      let anchor: MNode | null = null;
      for (const o of d.children) {
        if (placed.has(o)) anchor = o;
        else {
          const list = after.get(anchor) ?? [];
          list.push(o);
          after.set(anchor, list);
        }
      }
      d.children = [
        ...(after.get(null) ?? []),
        ...result.flatMap((n) => [n, ...(after.get(n) ?? [])]),
      ];
    }

    // The next base: every merged item at its path, with its guid in Places; a base item the file
    // removed and Places still has stays at its old path, so the run removes it as the file's
    // removal (Behaviour 6).
    //
    // A bookmark that is elsewhere in Places than its line says, or at another URL, also gets
    // `inPlaces`: the run has yet to write the line there, and one that stops before it does (a
    // write fails, Firefox quits, a keyword holds the line: docs/specs/bookmarks-tags-keywords.md,
    // Behaviour 6) leaves this base to the next merge, which would otherwise read what Places
    // still has as a change made there and write it over the line.
    const entries: BaseEntry[] = [];
    const keys = new Set<string>();
    const placed = new Set<string>();
    const entryOf = new Map<MNode, BaseEntry>();
    for (const { node, path } of walk(root)) {
      if (node.id === null) continue;
      // Stryker disable next-line EqualityOperator,StringLiteral: every id is a base or Places guid
      if (node.kind === "bookmark" && !P.has(node.id) && !baseGuids.has(node.id)) continue;
      const e: BaseEntry =
        node.kind === "bookmark"
          ? {
              path,
              kind: "bookmark",
              url: node.url as string,
              guid: real(node.id),
            }
          : { path, kind: "folder", guid: real(node.id) };
      const p = node.kind === "bookmark" ? P.get(node.id) : undefined;
      // Stryker disable next-line OptionalChaining: every node a walk gives has a parent
      const parent = node.parent === root ? "" : (node.parent?.id ?? null);
      if (p && (p.url !== node.url || p.name !== node.name || p.parent !== parent)) {
        e.inPlaces = { url: p.url as string, name: p.title, parent: real(p.parent) };
      }
      entries.push(e);
      entryOf.set(node, e);
      keys.add(keyOf(e.kind, path));
      placed.add(node.id);
    }
    for (const e of t.entries) {
      if (placed.has(e.guid) || keys.has(keyOf(e.kind, e.path))) continue;
      if (!P.has(e.guid) && !leftElsewhere(e.guid)) continue;
      entries.push({ ...structuredClone(e), guid: real(e.guid) });
    }

    // The lines: the merged tree depth first; existing lines keep their place and value where they
    // can, new ones go after the line before them, and a folder whose order the lines do not give
    // is laid out again in the merged order.
    const leaves: Leaf[] = [];
    const leafOf = new Map<MNode, Leaf>();
    const addedOf = new Map<Leaf, NewLine>();
    for (const { node, path } of walk(root)) {
      if (node.kind === "bookmark") {
        const value =
          node.raw !== null && sameUrl(node.raw, node.url) ? node.raw : (node.url as string);
        const leaf: Leaf = { ref: node.line, names: path, folder: false, value };
        leaves.push(leaf);
        leafOf.set(node, leaf);
      } else if (!node.children.length || (node.line !== null && node.hadLines)) {
        leaves.push({ ref: node.line, names: path, folder: true, value: "" });
      }
    }
    const byRef = new Map<number, Leaf>();
    for (const l of leaves) if (l.ref !== null) byRef.set(l.ref, l);
    const runs = new Map<Leaf | null, Leaf[]>();
    let anchor: Leaf | null = null;
    for (const l of leaves) {
      if (l.ref !== null) anchor = l;
      else {
        // Stryker disable next-line UpdateOperator: the ids need only be unique
        l.id = `m${++made}`;
        const list = runs.get(anchor) ?? [];
        list.push(l);
        runs.set(anchor, list);
      }
    }
    let seq: Leaf[] = [...(runs.get(null) ?? [])];
    for (const l of ft.lines) {
      const leaf = byRef.get(l.line);
      if (leaf) seq.push(leaf, ...(runs.get(leaf) ?? []));
    }
    /** folder path → its children, as the merged tree orders them */
    const wantOrder = new Map<string, string[]>([
      ["", root.children.map((c) => `${c.kind}\0${c.name}`)],
    ]);
    for (const { node, path } of walk(root)) {
      if (node.kind === "folder")
        wantOrder.set(
          path.join("\0"),
          node.children.map((c) => `${c.kind}\0${c.name}`),
        );
    }
    // Every folder whose order the lines get wrong, found in one pass over the lines; each wrong
    // folder that no wrong folder holds is laid out again in the merged order, all in one pass.
    const wrongFolders = () => {
      const got = orderOfLines(seq);
      const out = new Set<string>();
      for (const [path, want] of wantOrder) {
        // Stryker disable next-line ArrayDeclaration: every merged folder has a line
        if (!samePath(got.get(path) ?? [], want)) out.add(path);
      }
      return out;
    };
    for (let tries = 0; ; tries++) {
      const wrong = wrongFolders();
      if (!wrong.size) break;
      if (tries > 2)
        // Stryker disable next-line ObjectLiteral,StringLiteral: one relayout settles the order
        return { error: `${source}: the merged order could not be written; nothing written` };
      /** The topmost wrong folder a line is in (its own empty-folder line included), or null. */
      const groupOf = (l: Leaf) => {
        const depth = l.folder ? l.names.length : l.names.length - 1;
        for (let i = 0; i <= depth; i++) {
          const key = l.names.slice(0, i).join("\0");
          if (wrong.has(key)) return key;
        }
        return null;
      };
      /** each group's lines, in the merged order */
      const groups = new Map<string, Leaf[]>();
      for (const l of leaves) {
        const g = groupOf(l);
        if (g === null) continue;
        const list = groups.get(g) ?? [];
        list.push(l);
        groups.set(g, list);
      }
      const next: Leaf[] = [];
      const laid = new Set<string>();
      for (const l of seq) {
        const g = groupOf(l);
        if (g === null) next.push(l);
        else if (!laid.has(g)) {
          laid.add(g);
          // Stryker disable next-line ArrayDeclaration: every line of a group is one of the leaves
          next.push(...(groups.get(g) ?? []));
        }
      }
      seq = next;
    }

    const scanned = new Map(ft.lines.map((l) => [l.line, l]));
    const lineHref = (line: number) => {
      const u = lineUrl(scanned.get(line)!.value);
      return "url" in u ? u.url : null;
    };
    for (const l of ft.lines) if (!byRef.has(l.line)) ops.push({ op: "remove", line: l.line });
    for (const l of leaves) {
      if (l.ref === null) continue;
      const was: ScanLine = scanned.get(l.ref)!;
      const op: Extract<LineOp, { op: "replace" }> = { op: "replace", line: l.ref };
      if (!samePath(was.names, l.names) || was.folder !== l.folder) {
        op.names = l.names;
        op.folder = l.folder;
      }
      if (was.value !== l.value) op.value = l.value;
      if (op.names || op.value !== undefined) ops.push(op);
    }
    const stays = inOrder(seq.flatMap((l) => (l.ref === null ? [] : [l.ref])));
    let prev: number | string = 0;
    for (let i = 0; i < seq.length;) {
      const l = seq[i]!;
      if (l.ref === null) {
        const lines: NewLine[] = [];
        while (i < seq.length && seq[i]!.ref === null) {
          const n = seq[i]!;
          const line: NewLine = {
            names: n.names,
            folder: n.folder,
            value: n.value,
            id: n.id as string,
          };
          lines.push(line);
          addedOf.set(n, line);
          i++;
        }
        ops.push({ op: "add", table: t.name, after: prev, lines });
        // Stryker disable next-line OptionalChaining: lines is never empty here
        prev = lines.at(-1)?.id!;
        continue;
      }
      if (!stays.has(l.ref)) ops.push({ op: "move", line: l.ref, table: t.name, after: prev });
      prev = l.ref;
      i++;
    }
    if (placesMeta) {
      const baseOf = new Map(t.entries.map((e) => [e.guid, e]));
      for (const { node, path } of walk(root)) {
        if (node.kind !== "bookmark") continue;
        const url = node.url as string;
        const was = node.id === null ? undefined : baseOf.get(node.id);
        const p = node.id === null ? undefined : P.get(node.id);
        const leaf = leafOf.get(node)!;
        const mark: BookmarkMark = {
          table: t.name,
          path,
          node,
          was,
          entry: entryOf.get(node),
          known: !!t.meta,
          added: addedOf.get(leaf),
          url,
          file: node.meta,
          fileUrl: node.line === null ? null : lineHref(node.line),
          meta: node.meta,
          outside: false,
        };
        marks.push(mark);
        // Not in Places, or the file's URL over Places': what Places has is another URL's.
        if (!p || p.url !== url) continue;
        const now = placesMeta.at(url);
        if (node.line === null || !was) {
          // New in Places: with its keyword and tags, unless the file has them already.
          if (takeMeta && !node.meta && !isEmptyMeta(now)) {
            // Stryker disable next-line BooleanLiteral: `outside` is read only of a mark with meta
            Object.assign(mark, { meta: fitMeta(now), outside: true });
          }
        } else if (t.meta) {
          if (!takeMeta || noWrite.has(p.real) || placesMeta.changedPrivately(url)) {
            if (node.meta && changedInPlaces(was.meta, now)) {
              putBack.push({ table: t.name, id: `guid\0${was.guid}` });
            }
            continue;
          }
          // A URL-string line owns no keyword: one the file set for another line of its URL is
          // that line's, and goes and comes back with it, also when a run stops between the
          // two, not as a change made in Firefox.
          const other = (m: BookmarkMeta) =>
            m.keyword !== null && fileSet.has(`${m.keyword}\0${url}`) ? { ...m, keyword: null } : m;
          const m = node.meta
            ? mergeMeta(was.meta, node.meta, now)
            : mergeMeta(was.meta && { ...was.meta, ...other(was.meta) }, null, other(now));
          if (m.conflict) conflict(node, "change");
          mark.meta = m.meta;
          mark.outside = m.meta !== node.meta;
        }
      }
    }
    return { root, entries };
  }

  const tables: BaseTable[] = [];
  for (const t of base.tables) {
    const n = next.get(t.name);
    if (n) tables.push(n);
  }
  // An item of `local` that no merged table's folder holds (its table is paused, or gone from
  // the file) stays listed while Places has it, and is kept with all it holds: the table that
  // reads that folder again must still know it was made in a private window.
  const mergedFolders = new Set(resolved.flatMap((r) => (r.status === "ok" ? [r.folder] : [])));
  for (const g of local) {
    if (localNow.has(g) || !all.has(g)) continue;
    // A table's own folder is never an item made in a private window, whatever list names it:
    // kept with all it holds, no line of the table would find its bookmark, and the plan would
    // make each a second time. A folder at the toolbar's top that a table of the file is named
    // after, as the plan finds it, may become that table's (D6); any other item there stays
    // listed, as one elsewhere: a private window may have renamed it, and a normal window may
    // move it back later.
    const at = all.get(g)!;
    const named =
      at.parent === PLACES_ROOTS.toolbar &&
      at.node.typeCode === TYPE_FOLDER &&
      fileTables.has(normTitle(at.node.title));
    if (tableFolders.has(g) || baseFolders.has(g) || named) continue;
    let read = false;
    // Stryker disable next-line OptionalChaining: g and every parent above it are indexed
    for (let p = all.get(g)?.parent; p && !read; p = all.get(p)?.parent ?? null) {
      if (tableFolders.has(p) || baseFolders.has(p)) {
        read = mergedFolders.has(p);
        break;
      }
    }
    if (read) continue;
    localNow.add(g);
    const under = [all.get(g)!.node];
    while (under.length) {
      const x = under.pop()!;
      if (x.guid && (tableFolders.has(x.guid) || baseFolders.has(x.guid))) continue;
      if (x.guid && (x.typeCode === TYPE_BOOKMARK || x.typeCode === TYPE_FOLDER)) keep.push(x.guid);
      under.push(...(x.children ?? []));
    }
  }
  const withheld = placesMeta ? placesMeta.withheld() : base.withheld;
  // The file's keywords that Places still bears out; the merge itself sets and removes none.
  // Without Places' keywords nothing bears the record out, and it is dropped (planMirror).
  const fileKeywords = placesMeta?.fileKeywords();
  const result = {
    base: {
      tables: placesMeta ? knownTables(tables, placesMeta) : tables,
      ...(withheld ? { withheld } : {}),
      ...(fileKeywords?.length ? { fileKeywords } : {}),
    },
    removing,
    conflicts,
    putBack,
    renamed,
    keep,
    local: [...localNow],
  };
  const edits = [...ops, ...tail];
  if (!edits.length) return { ok: true, text: null, ...result };
  const r = editBookmarkLines(text, edits, withMeta);
  if (!r.ok) return { ok: false, error: `${source}: ${r.error}` };
  const read =
    source === BOOKMARKS_FILE
      ? readBookmarks({ file: r.text, config: null, ...withMeta })
      : readBookmarks({ file: null, config: r.text, ...withMeta });
  const [problem] = read.errors;
  if (problem) return { ok: false, error: `${source}:${problem.line}: ${problem.message}` };
  for (const [name, root] of merged) {
    const got = read.tables.find((x) => x.name === name);
    if (!got || parsedShape(got.children) !== shapeOf(root)) {
      return {
        ok: false,
        error: `${source}: the merge would not read back as meant; nothing written`,
      };
    }
  }
  return { ok: true, text: r.text === text ? null : r.text, ...result };
}
