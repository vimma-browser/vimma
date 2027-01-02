/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * bookmarks.toml (docs/specs/bookmarks-file.md): one `[bookmarks.<workspace>]` table per
 * workspace, one `"path" = "url"` line per bookmark, mirrored into the workspace's folder in
 * Places. Everything here is pure: reading and checking the file (Behaviour 2-5), the model, the
 * stored base (D4) and the plan of Places operations that brings each table's folder to the file
 * (D5, D6, D13, D14, D16). The host (config/BookmarksFile.sys.mts) reads the files and Places,
 * asks the questions and applies the plan. This is the read-only mirror (Delivery slice 1): the
 * file always wins, and a change made in Places is put back.
 *
 * The file may come from someone else's repository and the plan runs on the parent's main
 * thread, so every walk is bounded: at most 20,000 lines, 32 names deep, keys built one level
 * at a time, and the walks over Places iterative (docs/security/08-config-toml.md F6).
 */
import { formatBookmarkPath, PLACES_ROOTS } from "../ui/bookmarks.ts";
import { hasControl } from "../text/strings.ts";
import {
  ECHO,
  HIDDEN,
  baseMeta,
  echo,
  isEmptyMeta,
  normUrl,
  parseBaseMeta,
  parseFileKeywords,
  parseWithheld,
  pausedMeta,
  shownUrl,
  fitMeta,
  knownTables,
  placesState,
  planMeta,
  readKeyword,
  readTags,
  sameMeta,
} from "./bookmarks-meta.ts";
import { locateKeys, parseToml, tomlTypeName } from "./toml.ts";

import type { BookmarkletsSetting } from "../ui/bookmarks.ts";
import type {
  AdoptedMeta,
  MetaState,
  BaseMeta,
  BookmarkMeta,
  FileKeyword,
  MetaOp,
  PlacedLine,
  PlacesKeyword,
  PlacesMeta,
  Withheld,
} from "./bookmarks-meta.ts";
import type { Path } from "./toml.ts";

export { HIDDEN, echo };
export type { BaseMeta, BookmarkMeta, FileKeyword, MetaOp, PlacesKeyword, PlacesMeta, Withheld };

export const BOOKMARKS_FILE = "bookmarks.toml";
/** A larger file is refused before it is parsed (Behaviour 4). */
export const MAX_BOOKMARKS_FILE_BYTES = 4 * 1024 * 1024;
/** Places' title limit, DB_TITLE_LENGTH_MAX (toolkit/components/places/PlacesUtils.sys.mjs). */
export const MAX_BOOKMARK_TITLE = 4096;
/** The longest URL a line may hold (Behaviour 4). */
export const MAX_BOOKMARK_URL = 65536;
/** The most lines one bookmarks file may hold, all tables together. */
export const MAX_BOOKMARK_LINES = 20_000;
/** The deepest path a line may name, in names (its folders and the bookmark's title). */
export const MAX_BOOKMARK_DEPTH = 32;
/** `[bookmarks]` keys that are config.toml's settings, never a workspace's inline table. */
export const BOOKMARKS_SETTING_NAMES = Object.freeze(["root", "bookmarklets", "write_back"]);
/**
 * `[bookmarks] write_back` (Behaviour 9): which changes reach the file: every change (`"all"`,
 * the default), Vimma's own, or none.
 */
export type WriteBack = "all" | "vimma" | "none";
export const WRITE_BACK_SETTINGS: readonly WriteBack[] = Object.freeze(["all", "vimma", "none"]);
/** The same as config.ts's MAX_WORKSPACE_NAME; a table is named after a workspace. */
const MAX_TABLE_NAME = 32;
/** A large deletion asks first (D14): more than this many in one run, */
const MAX_SILENT_REMOVALS = 20;
/** or more than half of a table that has at least this many. */
const HALF_FROM = 5;
/**
 * The schemes a line may hold (docs/security/04: what Vimma opens), and `javascript:`, which
 * reaches Places only behind `[bookmarks] bookmarklets` (D13).
 */
const SCHEMES = Object.freeze(["http:", "https:", "file:", "about:", "javascript:"]);
const TYPE_BOOKMARK = 1;
const TYPE_FOLDER = 2;
const TYPE_SEPARATOR = 3;

/**
 * `meta`: the line is an inline table, which owns its bookmark's keyword and tags; without it the
 * line is a URL string, which owns neither (docs/specs/bookmarks-tags-keywords.md Behaviour 4).
 */
export type FileBookmark = {
  kind: "bookmark";
  title: string;
  url: string;
  line: number;
  meta?: BookmarkMeta;
};
export type FileFolder = { kind: "folder"; title: string; line: number; children: FileItem[] };
export type FileItem = FileBookmark | FileFolder;
export type FileTable = { name: string; line: number; children: FileItem[] };
export type LineError = {
  /** 0: the file as a whole */
  line: number;
  message: string;
};
export type BookmarksFileError = { file: string; line: number; message: string };
export type BookmarksSource = "bookmarks.toml" | "config.toml";

/**
 * The base (D4): what the file and Places last agreed on, with each item's Places guid. A table
 * with `meta` knows its bookmarks' keywords and tags: an entry's own `meta`, or none. Without it
 * (a base stored before them, or while they were off) they are unknown, and the next run is the
 * table's first (docs/specs/bookmarks-tags-keywords.md Design decision 2). `inPlaces`: where
 * Places had the bookmark (its URL, its name, its folder's guid, "" for the table's own) when a
 * merge returned this base and the run had yet to bring it to the line. Only the merge reads it,
 * so that a run that stopped there is not read as a change made in Firefox; the plan matches lines
 * by `path` and `url` alone. The plan gives it to a bookmark it holds without a line, and to the
 * folders above one (docs/specs/bookmarks-tags-keywords.md, Behaviour 6), which stay as Places has
 * them. `name` is the title as Places has it, and `url` is "" for a folder. `held` marks the
 * plan's: such an entry's URL may be where Places has it, not a line the file agreed on, which
 * `:bookmarks export` needs to know; a merge's entry keeps the line's URL.
 */
export type BaseEntry = {
  path: string[];
  kind: "bookmark" | "folder";
  url?: string;
  guid: string;
  meta?: BaseMeta;
  inPlaces?: { url: string; name: string; parent: string; held?: true };
};
export type BaseTable = { name: string; folder: string; entries: BaseEntry[]; meta?: true };
/**
 * `forgotten`: `:bookmarks forget` turned the mirror off while the bookmarks file's content had
 * this hash; the mirror starts again only when the content differs (Behaviour 19). `local`: items
 * made in a mirrored folder from a private window, which stay in Places and out of the file
 * (Behaviour 12, Delivery slice 3). `withheld`: keywords and tags that stay in Places and out of
 * the file (docs/specs/bookmarks-tags-keywords.md Behaviour 16); every plan and merge returns it
 * beside `tables`, and one that is not stored is written by the next. `fileKeywords`: the
 * keywords the file set, the only ones a line removes, replaces or moves (Design decision 5);
 * every plan and merge returns those of them that Places still bears out, and the host adds each
 * keyword a run set (recordKeywords). `:bookmarks forget` and a base without tables drop them.
 */
export type Base = {
  version: 1;
  source: BookmarksSource;
  tables: BaseTable[];
  forgotten?: string;
  local?: string[];
  withheld?: Withheld;
  fileKeywords?: FileKeyword[];
};
/** What a plan and a merge read of the base, and return of it. */
export type RunBase = Pick<Base, "tables" | "withheld" | "fileKeywords">;

/** A node of PlacesUtils.promiseBookmarksTree: the fields the plan reads. */
export type PlacesNode = {
  guid?: string;
  /** Places' item id (`includeItemIds`), which a guid change keeps (treeAsShown). */
  id?: number;
  typeCode?: number;
  title?: string;
  uri?: string;
  children?: PlacesNode[];
};

/**
 * One Places write, in the order the host applies them. An insert and a move append (the
 * host passes DEFAULT_INDEX); a reorder lists every child of the folder.
 */
export type MirrorOp =
  | { op: "insert"; guid: string; parentGuid: string; kind: "folder"; title: string }
  | { op: "insert"; guid: string; parentGuid: string; kind: "bookmark"; title: string; url: string }
  | { op: "update"; guid: string; title?: string; url?: string; parentGuid?: string }
  | { op: "remove"; guid: string }
  | { op: "reorder"; parentGuid: string; guids: string[] };

/**
 * What the last Places events of an item said (treeAsShown): its title and URL, and its folder
 * and place, as an insert, a rename, a new URL or a move set them; `known` with its item id
 * and folder after a new guid (Sync's dedupe, whose event names no URL), `removed` after its
 * removal.
 */
export type PlacesSeen = {
  title?: string;
  url?: string;
  parent?: string;
  index?: number;
  known?: true;
  id?: number;
  removed?: true;
};

/** The fields of a Places tree event that noteTreeEvent reads (PlacesEvent.webidl). */
export type PlacesTreeEvent = {
  type: string;
  guid: string;
  id?: number;
  title?: string;
  url?: string;
  parentGuid?: string;
  index?: number;
};

/**
 * Keeps in `log` what `e` says of its item (PlacesSeen), dated `seq`; `byId` follows each item
 * id's guid. A guid change (Sync's dedupe) moves what the old guid's events said to the new
 * guid, because Places keeps the item and its id; it names no folder itself, since Sync reads
 * the folder after its whole apply, where a private window may already have moved the item.
 */
export function noteTreeEvent(
  log: Map<string, { seq: number; seen: PlacesSeen }>,
  byId: Map<number, string>,
  e: PlacesTreeEvent,
  seq: number,
) {
  let said: PlacesSeen | null = null;
  let carried: PlacesSeen | undefined;
  if (e.type === "bookmark-added") {
    said = {
      title: e.title ?? "",
      ...(e.url ? { url: e.url } : {}),
      ...(e.parentGuid !== undefined ? { parent: e.parentGuid } : {}),
      ...(e.index !== undefined ? { index: e.index } : {}),
    };
  } else if (e.type === "bookmark-guid-changed") {
    said = { known: true, ...(e.id !== undefined ? { id: e.id } : {}) };
    const old = e.id === undefined ? undefined : byId.get(e.id);
    if (old !== undefined && old !== e.guid) {
      carried = log.get(old)?.seen;
      log.delete(old);
    }
  } else if (e.type === "bookmark-title-changed") {
    said = { title: e.title ?? "" };
  } else if (e.type === "bookmark-url-changed") {
    said = { url: e.url ?? "" };
  } else if (e.type === "bookmark-moved") {
    said = {
      ...(e.parentGuid !== undefined ? { parent: e.parentGuid } : {}),
      ...(e.index !== undefined ? { index: e.index } : {}),
    };
  } else if (e.type === "bookmark-removed") {
    said = { removed: true };
  }
  if (!said) return;
  // Places may give a removed item's id to a new one, which must not take the removed one's.
  if (e.id !== undefined && said.removed) byId.delete(e.id);
  else if (e.id !== undefined) byId.set(e.id, e.guid);
  log.set(e.guid, { seq, seen: { ...carried, ...log.get(e.guid)?.seen, ...said } });
}

type Was = { node: PlacesNode; parent: string | null; index: number; depth: number };

/**
 * Places' tree as a run may take it (docs/specs/bookmarks-file.md, Behaviour 12). Places
 * commits an insert, a rename, a new URL, a move or a removal before it tells its observers
 * (each awaits a fetch of the item or its folder first, Sync's merge its whole apply), so a run
 * can read a private window's change before the mirror has marked it, and would take it as a
 * normal window's. Each change in `read` since `shown`, the last read, that no event in `seen`
 * (by guid, what its events said since that read) confirms is read as `shown` had it: an
 * event confirms a value only when it says that value, so an earlier event of the same field
 * confirms nothing. An item `shown` had is read with its earlier title, URL, folder and place
 * where no event names the new ones, and one gone without its removal event is back in its
 * place. An item `shown` did not have is left out unless its events name it, and then read with
 * the title and URL they said, and left out in another folder than theirs; an item with a new
 * guid stands for the one of its item id that `shown` had. The earlier items a left-out
 * item holds go back to their folders, or stay in its folder when theirs is gone. A folder's
 * earlier children whose place no event names are back in their earlier order, in the places
 * they fill. A later read has the change with its event, and so with its mark.
 */
export function treeAsShown(
  read: PlacesNode,
  shown: PlacesNode,
  seen: ReadonlyMap<string, PlacesSeen>,
): PlacesNode {
  /** Each earlier item's node, folder and place in it, parents before their children. */
  const was = new Map<string, Was>();
  const walk = (node: PlacesNode, parent: string | null, index: number, depth: number) => {
    if (node.guid !== undefined) was.set(node.guid, { node, parent, index, depth });
    (node.children ?? []).forEach((c, i) => walk(c, node.guid ?? null, i, depth + 1));
  };
  walk(shown, null, 0, 0);
  const inRead = new Set<string>();
  const collect = (n: PlacesNode) => {
    if (n.guid !== undefined) inRead.add(n.guid);
    for (const c of n.children ?? []) collect(c);
  };
  collect(read);
  /** A new guid's earlier item: the one of its item id, which a guid change keeps. */
  const alias = new Map<string, Was>();
  const aliased = new Set<string>();
  const byId = new Map<number, string>();
  for (const [g, w] of was) if (w.node.id !== undefined) byId.set(w.node.id, g);
  for (const [g, s] of seen) {
    if (!s.known || s.id === undefined || was.has(g) || !inRead.has(g)) continue;
    const old = byId.get(s.id);
    if (old === undefined || inRead.has(old) || aliased.has(old) || seen.get(old)?.removed) {
      continue;
    }
    alias.set(g, was.get(old) as Was);
    aliased.add(old);
  }
  const wasOf = (g: string | undefined) =>
    g === undefined ? undefined : (was.get(g) ?? alias.get(g));
  let changed = false;
  /** Each read item's place in its folder as Places has it. */
  const readIndex = new Map<string, number>();
  /** Earlier items inside a new item left out, with the folder that new item was in. */
  const homeless: { node: PlacesNode; fallback: PlacesNode }[] = [];
  const copy = (n: PlacesNode): PlacesNode => {
    const out = { ...n };
    const g = n.guid;
    const w = wasOf(g);
    const s = g === undefined ? undefined : seen.get(g);
    const title = n.title ?? "";
    if (w) {
      if (title !== (w.node.title ?? "") && s?.title !== title) {
        out.title = w.node.title;
        changed = true;
      }
      if (n.uri !== w.node.uri && s?.url !== n.uri) {
        out.uri = w.node.uri;
        changed = true;
      }
    } else if (s) {
      if (s.title !== undefined && title !== s.title) {
        out.title = s.title;
        changed = true;
      }
      if (s.url !== undefined && n.uri !== undefined && n.uri !== s.url) {
        out.uri = s.url;
        changed = true;
      }
    }
    if (n.children) {
      const kept: PlacesNode[] = [];
      n.children.forEach((c, i) => {
        const cg = c.guid;
        if (cg !== undefined) readIndex.set(cg, i);
        const cs = cg === undefined ? undefined : seen.get(cg);
        const unnamed = !wasOf(cg) && (cs?.parent === undefined || cs.parent !== n.guid);
        if (cg !== undefined && unnamed) {
          changed = true;
          const inside = [...(c.children ?? [])];
          while (inside.length) {
            const d = inside.pop() as PlacesNode;
            if (wasOf(d.guid)) homeless.push({ node: d, fallback: out });
            else inside.push(...(d.children ?? []));
          }
          return;
        }
        kept.push(copy(c));
      });
      out.children = kept;
    }
    return out;
  };
  const out = copy(read);
  const folders = new Map<string, PlacesNode>();
  const parentOf = new Map<string, PlacesNode>();
  const index = (n: PlacesNode) => {
    if (n.guid !== undefined && n.children) folders.set(n.guid, n);
    for (const c of n.children ?? []) {
      if (c.guid !== undefined) parentOf.set(c.guid, n);
      index(c);
    }
  };
  index(out);
  const put = (n: PlacesNode, folder: PlacesNode, at: number) => {
    folder.children = folder.children ?? [];
    folder.children.splice(at, 0, n);
    if (n.guid !== undefined) parentOf.set(n.guid, folder);
    index(n);
  };
  /** Puts `n` into its earlier folder, after the nearest earlier sibling that is there. */
  const home = (n: PlacesNode, w: Was) => {
    const folder = w.parent === null ? undefined : folders.get(w.parent);
    if (!folder) return false;
    const before = new Set(
      (was.get(w.parent as string)?.node.children ?? []).slice(0, w.index).map((s) => s.guid),
    );
    let at = 0;
    (folder.children ?? []).forEach((s, i) => {
      if (before.has(s.guid)) at = i + 1;
    });
    put(n, folder, at);
    return true;
  };
  // An earlier item that is gone with no removal event, parents first, so that what the moves
  // below take back has its folder; one whose folder a left-out item held, once that is placed.
  const gone: [PlacesNode, Was][] = [];
  for (const [g, w] of was) {
    if (w.parent === null || inRead.has(g) || aliased.has(g) || seen.get(g)?.removed) continue;
    const { children, ...rest } = w.node;
    gone.push([children ? { ...rest, children: [] } : { ...rest }, w]);
  }
  const placeGone = () => {
    for (let i = 0; i < gone.length;) {
      const [n, w] = gone[i] as [PlacesNode, Was];
      if (home(n, w)) {
        changed = true;
        gone.splice(i, 1);
      } else i++;
    }
  };
  placeGone();
  const depth = (n: PlacesNode) => wasOf(n.guid)?.depth ?? 0;
  // Placing one can leave out a new item inside it, whose earlier items join the list.
  while (homeless.length) {
    homeless.sort((a, b) => depth(a.node) - depth(b.node));
    const { node, fallback } = homeless.shift() as { node: PlacesNode; fallback: PlacesNode };
    const n = copy(node);
    if (!home(n, wasOf(node.guid) as Was)) put(n, fallback, fallback.children?.length ?? 0);
  }
  placeGone();
  for (const [g, parent] of [...parentOf]) {
    const w = wasOf(g);
    if (!w || w.parent === null || parent.guid === w.parent) continue;
    if (seen.get(g)?.parent === parent.guid || !folders.has(w.parent)) continue;
    const n = (parent.children ?? []).find((c) => c.guid === g) as PlacesNode;
    parent.children = (parent.children ?? []).filter((c) => c !== n);
    home(n, w);
    changed = true;
  }
  for (const folder of folders.values()) {
    const kids = folder.children ?? [];
    const slots: number[] = [];
    kids.forEach((c, i) => {
      const g = c.guid;
      if (g === undefined || wasOf(g)?.parent !== folder.guid) return;
      const s = seen.get(g);
      if (s?.parent === folder.guid && s?.index === readIndex.get(g)) return;
      slots.push(i);
    });
    const stay = slots.map((i) => kids[i] as PlacesNode);
    const rank = (c: PlacesNode) => wasOf(c.guid)?.index ?? 0;
    const earlier = [...stay].sort((a, b) => rank(a) - rank(b));
    if (earlier.every((c, i) => c === stay[i])) continue;
    slots.forEach((slot, i) => {
      kids[slot] = earlier[i] as PlacesNode;
    });
    changed = true;
  }
  return changed ? out : read;
}

export const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** Whether `text` is longer than `limit` bytes in UTF-8, stopping once it is. */
export function utf8Over(text: string, limit: number) {
  if (text.length > limit) return true;
  if (text.length * 3 <= limit) return false;
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (n > limit) return true;
  }
  return false;
}

/**
 * A line's value as the URL Places stores (Behaviour 4: compared by `href`), or why not. Only
 * the schemes Vimma opens, and `javascript:` (D13); `data:` and the rest are errors.
 */
export function lineUrl(value: string): { url: string } | { error: string } {
  if (value.length > MAX_BOOKMARK_URL) {
    return { error: `URL longer than ${MAX_BOOKMARK_URL} characters` };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { error: `not an absolute URL: ${echo(value)}` };
  }
  // The parsed scheme, so case, spaces and tabs the URL parser strips change nothing.
  if (url.protocol === "data:") return { error: "data: URLs are never added to bookmarks" };
  if (!SCHEMES.includes(url.protocol)) {
    return {
      error: `${url.protocol} URLs are not bookmarked from the file: http, https, file, about and javascript only`,
    };
  }
  return { url: url.href };
}

/** A `javascript:` URL, which the mirror adds only while bookmarklets are allowed (D13). */
export const isBookmarklet = (url: string) => /^\s*javascript:/i.test(url);

/**
 * A key as quick add reads a path (bookmarks decision 5: `/` separates, `\/` and `\\` escape,
 * names trimmed, empty ones dropped), stopping as soon as it names more than `max`: a 4 MiB
 * key of slashes costs one pass, never a list of millions of names.
 * @returns null: deeper than `max`
 */
export function splitPath(
  text: string,
  max: number,
): { names: string[]; leaf: string | null } | null {
  const names: string[] = [];
  let cur = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\\" && (next === "/" || next === "\\")) {
      cur += next;
      i++;
    } else if (c === "/") {
      const name = cur.trim();
      cur = "";
      if (!name) continue;
      names.push(name);
      if (names.length > max) return null;
    } else {
      cur += c;
    }
  }
  const leaf = cur.trim() || null;
  if (names.length + (leaf ? 1 : 0) > max) return null;
  return { names, leaf };
}

/**
 * Checks a table name, a workspace name (config.ts, `[workspaces.<name>]`).
 */
export function tableNameProblem(name: string): string | null {
  const length = [...name].length;
  if (length < 1 || length > MAX_TABLE_NAME) {
    return `workspace name must be 1 to ${MAX_TABLE_NAME} characters`;
  }
  if (hasControl(name)) return "workspace name must not contain control characters";
  if (HIDDEN.test(name)) {
    return "workspace name must not contain bidirectional, invisible or C1 control characters";
  }
  if (name.trim() !== name) return "workspace name must not start or end with a space";
  return null;
}

/**
 * Why the reader refuses a line's names (its folders and its own name), or null. The bookmarks
 * merge refuses the same names up front (bookmarks-merge.ts), since its path keys hold only names
 * that pass.
 */
export function bookmarkNamesProblem(names: readonly string[]): string | null {
  if (names.some((s) => s.length > MAX_BOOKMARK_TITLE)) {
    return `a name longer than ${MAX_BOOKMARK_TITLE} characters`;
  }
  if (names.some((s) => hasControl(s) || HIDDEN.test(s))) {
    return "a name with a control or bidirectional character";
  }
  return null;
}

/** A path key: the kind, then the names, joined by a character no checked name holds. */
const keyOf = (kind: string, names: readonly string[]) => `${kind}\u0000${names.join("\u0000")}`;

const NOT_INLINE =
  'a bookmark\'s table is not one of its own; write it on one line: { url = "…", keyword = "…", tags = ["…"] }';

/**
 * A line's inline table (docs/specs/bookmarks-tags-keywords.md Behaviours 1 to 3): its `url` as
 * written, for lineUrl to check, and its keyword and tags; or the first thing wrong with it, at
 * its `key` when one is to blame.
 */
export function readLineTable(
  raw: Record<string, unknown>,
): { url: string; meta: BookmarkMeta } | { error: string; key?: string } {
  let url: string | null = null;
  const meta: BookmarkMeta = { keyword: null, tags: [] };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "url") {
      if (typeof value !== "string") {
        return { key, error: `url: expected a string, got ${tomlTypeName(value)}` };
      }
      url = value;
    } else if (key === "keyword") {
      if (typeof value !== "string") {
        return { key, error: `keyword: expected a string, got ${tomlTypeName(value)}` };
      }
      const k = readKeyword(value);
      if ("error" in k) return { key, error: k.error };
      meta.keyword = k.keyword;
    } else if (key === "tags") {
      if (!Array.isArray(value)) {
        return { key, error: `tags: expected an array of strings, got ${tomlTypeName(value)}` };
      }
      const t = readTags(value);
      if ("error" in t) return { key, error: t.error };
      meta.tags = t.tags;
    } else {
      return {
        key,
        error: `unknown key ${echo(key)} in a bookmark: url, keyword and tags only`,
      };
    }
  }
  return url ? { url, meta } : { error: "a bookmark's table needs a url" };
}

/** Every bookmark of a table, in file order, without recursion. */
function bookmarksOf(table: FileTable): FileBookmark[] {
  // Stryker disable next-line ArrayDeclaration: callers skip it (no meta) or look up only URLs
  const out: FileBookmark[] = [];
  const stack: FileItem[] = [...table.children].reverse();
  while (stack.length) {
    const i = stack.pop()!;
    if (i.kind === "bookmark") out.push(i);
    else for (let k = i.children.length - 1; k >= 0; k--) stack.push(i.children[k]!);
  }
  return out;
}

/**
 * The errors of a file that gives one keyword two URLs, or one URL two keywords or sets of tags
 * (docs/specs/bookmarks-tags-keywords.md Behaviour 5), which Places cannot hold: each at the later
 * line, whichever tables they are in.
 */
function contradictions(tables: readonly FileTable[], errors: LineError[]) {
  const byKeyword = new Map<string, { url: string; line: number }>();
  const byUrl = new Map<string, { meta: BookmarkMeta; line: number }>();
  const owned = tables.flatMap((t) => bookmarksOf(t)).filter((b) => b.meta);
  for (const { url, line, meta } of owned.sort((a, b) => a.line - b.line)) {
    const { keyword } = meta!;
    const sameUrl = byUrl.get(url);
    if (!sameUrl) byUrl.set(url, { meta: meta!, line });
    else if (!sameMeta(sameUrl.meta, meta!)) {
      errors.push({
        line,
        message: `line ${sameUrl.line} has this URL with another keyword or other tags`,
      });
      continue;
    }
    if (keyword === null) continue;
    const first = byKeyword.get(keyword);
    if (!first) byKeyword.set(keyword, { url, line });
    else if (first.url !== url) {
      errors.push({
        line,
        message: `keyword ${echo(keyword)} is line ${first.line}'s already, for another URL`,
      });
    }
  }
}

/** The line of each key of `text`, and, with `meta`, which values are inline tables. */
function locate(text: string, meta: boolean) {
  const spans = meta ? new Map<string, { start: number; end: number }>() : undefined;
  const lineOf = locateKeys(text, spans);
  const inline = spans ? (path: Path) => spans.has(JSON.stringify(path)) : null;
  return { lineOf, inline };
}

/**
 * `meta`: a line may be an inline table with a keyword and tags, which is an error without it.
 */
export type BookmarksOptions = { meta?: boolean };

/**
 * One table's lines as its tree, in file order (D3): each folder at its first line, its contents
 * together under it. Order comes from the lines, never from the object, whose integer-like keys
 * JavaScript lists first.
 * @param budget  bookmarks and folders all tables may still make; below 0,
 *   the file is refused (the folders a path makes count, as the plan writes each)
 * @param inline  whether a path's value is an inline table; null while a table value is an error
 *   (no `meta`)
 */
function readTable(
  name: string,
  raw: Record<string, unknown>,
  lineOf: (path: Path) => number | undefined,
  errors: LineError[],
  budget: { left: number },
  inline: ((path: Path) => boolean) | null,
): FileTable {
  const headerLine = lineOf(["bookmarks", name]) ?? 0;
  const table: FileTable = { name, line: headerLine, children: [] };
  const nameProblem = tableNameProblem(name);
  if (nameProblem) {
    errors.push({ line: headerLine, message: nameProblem });
    return table;
  }
  const lines = Object.entries(raw)
    .map(([key, value]) => ({ key, value, line: lineOf(["bookmarks", name, key]) ?? headerLine }))
    .sort((a, b) => a.line - b.line);
  /** path key → the line that first named it */
  const seen = new Map<string, number>();
  /** Each folder's subfolders by name, the table's own too: one level at a time. */
  const subfolders = new Map<FileTable | FileFolder, Map<string, FileFolder>>();
  for (const { key, value, line } of lines) {
    const asTable = inline && isTable(value) ? value : null;
    if (typeof value !== "string" && !asTable) {
      const wanted = inline ? "a URL string or an inline table" : "a URL string";
      errors.push({ line, message: `expected ${wanted}, got ${tomlTypeName(value)}` });
      continue;
    }
    const path = splitPath(key, MAX_BOOKMARK_DEPTH);
    if (!path) {
      errors.push({ line, message: `a path deeper than ${MAX_BOOKMARK_DEPTH} folders` });
      continue;
    }
    const { names, leaf } = path;
    const isFolder = leaf === null;
    const segments = isFolder ? names : [...names, leaf];
    if (!segments.length) {
      errors.push({ line, message: "empty path" });
      continue;
    }
    const badName = bookmarkNamesProblem(segments);
    if (badName) {
      errors.push({ line, message: badName });
      continue;
    }
    let url: string | null = null;
    let meta: BookmarkMeta | undefined;
    if (isFolder) {
      if (value !== "") {
        errors.push({ line, message: `a folder line (${echo(key)}) must have the value ""` });
        continue;
      }
    } else {
      if (value === "") {
        errors.push({
          line,
          message: `a bookmark line (${echo(key)}) needs a URL; a folder line ends in /`,
        });
        continue;
      }
      let text = value as string;
      if (asTable) {
        const at = ["bookmarks", name, key];
        // Stryker disable next-line OptionalChaining: asTable is set only with `inline`
        const t = inline?.(at) ? readLineTable(asTable) : { error: NOT_INLINE };
        if ("error" in t) {
          const where = t.key === undefined ? line : (lineOf([...at, t.key]) ?? line);
          errors.push({ line: where, message: t.error });
          continue;
        }
        text = t.url;
        meta = t.meta;
      }
      const u = lineUrl(text);
      if ("error" in u) {
        errors.push({ line, message: u.error });
        continue;
      }
      url = u.url;
    }
    // Stryker disable next-line StringLiteral: the kinds' keys stay apart
    const pathKey = keyOf(isFolder ? "f" : "b", segments);
    const first = seen.get(pathKey);
    if (first !== undefined) {
      const shown = formatBookmarkPath(segments) + (isFolder ? "/" : "");
      errors.push({ line, message: `same path as line ${first}: ${echo(shown)}` });
      continue;
    }
    seen.set(pathKey, line);
    // The folders on the way, each made at the first line that names it.
    let into: FileTable | FileFolder = table;
    for (const folderName of names) {
      let level = subfolders.get(into);
      if (!level) subfolders.set(into, (level = new Map()));
      let f = level.get(folderName);
      if (!f) {
        if (--budget.left < 0) return table;
        f = { kind: "folder", title: folderName, line, children: [] };
        level.set(folderName, f);
        into.children.push(f);
      }
      into = f;
    }
    if (!isFolder) {
      if (--budget.left < 0) return table;
      into.children.push({
        kind: "bookmark",
        title: leaf as string,
        url: url as string,
        line,
        ...(meta ? { meta } : {}),
      });
    }
  }
  return table;
}

/** The number of lines in `[bookmarks]`'s tables, counted before any is read. */
function countLines(section: Record<string, unknown>) {
  let n = 0;
  for (const raw of Object.values(section)) if (isTable(raw)) n += Object.keys(raw).length;
  return n;
}

const TOO_MANY = `more than ${MAX_BOOKMARK_LINES} lines; not read`;
const TOO_MANY_ITEMS = `more than ${MAX_BOOKMARK_LINES} bookmarks and folders; not read`;

/** A fresh budget of bookmarks and folders for one file. */
const newBudget = () => ({ left: MAX_BOOKMARK_LINES });

/**
 * Reads `bookmarks.toml` (Behaviour 2-4, D12): only `[bookmarks.<name>]` tables, each line a
 * bookmark or an empty folder. Every problem is reported with its line; a file with any is not
 * applied at all (D9).
 */
export function parseBookmarksFile(
  text: string,
  { meta = false }: BookmarksOptions = {},
): { tables: FileTable[]; errors: LineError[] } {
  if (utf8Over(text, MAX_BOOKMARKS_FILE_BYTES)) {
    return { tables: [], errors: [{ line: 0, message: "larger than 4 MiB; not read" }] };
  }
  const parsed = parseToml(text, { integersAsBigInt: true });
  if (!parsed.ok) {
    return { tables: [], errors: [{ line: parsed.error.line, message: parsed.error.message }] };
  }
  const section = parsed.value.bookmarks;
  if (isTable(section) && countLines(section) > MAX_BOOKMARK_LINES) {
    return { tables: [], errors: [{ line: 0, message: TOO_MANY }] };
  }
  const { lineOf, inline } = locate(text, meta);
  const errors: LineError[] = [];
  const tables: FileTable[] = [];
  const budget = newBudget();
  for (const [key, value] of Object.entries(parsed.value)) {
    if (key !== "bookmarks") {
      errors.push({
        line: lineOf([key]) ?? 0,
        message: `only [bookmarks.<workspace>] tables belong here, not ${echo(key)}`,
      });
      continue;
    }
    if (!isTable(value)) {
      errors.push({
        line: lineOf([key]) ?? 0,
        message: `expected [bookmarks.<workspace>] tables, got ${tomlTypeName(value)}`,
      });
      continue;
    }
    for (const [name, raw] of Object.entries(value)) {
      if (!isTable(raw)) {
        // D12: a bookmarks file from someone else cannot change a setting.
        errors.push({
          line: lineOf(["bookmarks", name]) ?? 0,
          message: `bookmarks.${name.slice(0, ECHO)} is a setting: it is read only from config.toml`,
        });
        continue;
      }
      tables.push(readTable(name, raw, lineOf, errors, budget, inline));
      if (budget.left < 0) return { tables: [], errors: [{ line: 0, message: TOO_MANY_ITEMS }] };
    }
  }
  contradictions(tables, errors);
  tables.sort((a, b) => a.line - b.line);
  errors.sort((a, b) => a.line - b.line);
  return { tables, errors };
}

/**
 * The inline `[bookmarks.<name>]` tables of config.toml's text, by name and line; [] when it
 * does not parse.
 */
export function inlineBookmarkTables(text: string): { name: string; line: number }[] {
  const parsed = parseToml(text, { integersAsBigInt: true });
  if (!parsed.ok || !isTable(parsed.value.bookmarks)) return [];
  const lineOf = locateKeys(text);
  return Object.entries(parsed.value.bookmarks)
    .filter(([, v]) => isTable(v))
    .map(([name]) => ({ name, line: lineOf(["bookmarks", name]) ?? 0 }))
    .sort((a, b) => a.line - b.line);
}

/** The message for an inline table that config.toml's settings shadow (Behaviour 8). */
export const inlineSettingNameMessage = (name: string) =>
  `a workspace named "${name}" cannot have its table in config.toml: put [bookmarks.${name}] in bookmarks.toml`;

/**
 * Which file is the bookmarks file and what it holds (D1, D2): `bookmarks.toml` when it exists
 * (`file` is its text), else the inline `[bookmarks.<name>]` tables of config.toml.
 * `from` is null when neither has a table. When both exist, config.toml's tables are ignored,
 * each with a warning at its line. config.toml's settings (`root`, `bookmarklets`) are never
 * tables. `from` is "config.toml" with an error when config.toml does not parse and there is no
 * bookmarks.toml: whether it has tables cannot be told.
 */
export function readBookmarks({
  file,
  config,
  meta = false,
}: { file: string | null; config: string | null } & BookmarksOptions): {
  from: BookmarksSource | null;
  tables: FileTable[];
  errors: BookmarksFileError[];
  warnings: BookmarksFileError[];
} {
  const warnings: BookmarksFileError[] = [];
  if (file !== null) {
    if (config !== null) {
      for (const t of inlineBookmarkTables(config)) {
        warnings.push({
          file: "config.toml",
          line: t.line,
          message: `bookmarks.${t.name.slice(0, ECHO)} ignored: bookmarks.toml is the bookmarks file`,
        });
      }
    }
    const r = parseBookmarksFile(file, { meta });
    return {
      from: "bookmarks.toml",
      tables: r.tables,
      errors: r.errors.map((e) => ({ file: BOOKMARKS_FILE, ...e })),
      warnings,
    };
  }
  const none = { from: null, tables: [], errors: [], warnings };
  if (config === null) return none;
  if (utf8Over(config, MAX_BOOKMARKS_FILE_BYTES)) return none; // config.ts's to refuse
  const parsed = parseToml(config, { integersAsBigInt: true });
  if (!parsed.ok) {
    return {
      from: "config.toml",
      tables: [],
      errors: [{ file: "config.toml", line: parsed.error.line, message: parsed.error.message }],
      warnings,
    };
  }
  const section = isTable(parsed.value.bookmarks) ? parsed.value.bookmarks : null;
  if (!section) return none;
  const { lineOf, inline } = locate(config, meta);
  const errors: LineError[] = [];
  const tables: FileTable[] = [];
  const budget = newBudget();
  if (countLines(section) > MAX_BOOKMARK_LINES) errors.push({ line: 0, message: TOO_MANY });
  else {
    for (const [name, raw] of Object.entries(section)) {
      if (!isTable(raw)) continue; // a setting, config.ts's to check
      if (BOOKMARKS_SETTING_NAMES.includes(name)) {
        errors.push({
          line: lineOf(["bookmarks", name]) ?? 0,
          message: inlineSettingNameMessage(name),
        });
        continue;
      }
      tables.push(readTable(name, raw, lineOf, errors, budget, inline));
      if (budget.left < 0) {
        tables.length = 0;
        errors.length = 0;
        errors.push({ line: 0, message: TOO_MANY_ITEMS });
        break;
      }
    }
  }
  if (!tables.length && !errors.length) return none;
  contradictions(tables, errors);
  tables.sort((a, b) => a.line - b.line);
  errors.sort((a, b) => a.line - b.line);
  return {
    from: "config.toml",
    tables,
    errors: errors.map((e) => ({ file: "config.toml", ...e })),
    warnings,
  };
}

/** `bookmarks.toml:<line>: <message>`, as config.toml's errors read (Behaviour 4). */
export function formatBookmarksFileError(e: BookmarksFileError) {
  return e.line > 0 ? `${e.file}:${e.line}: ${e.message}` : `${e.file}: ${e.message}`;
}

/**
 * Whether one run removes enough to ask first (D14): more than 20 bookmarks in all, or more
 * than half of a table that had at least 5.
 */
export function tooManyRemoved(tables: readonly { removed: number; had: number }[]) {
  const total = tables.reduce((n, t) => n + t.removed, 0);
  if (total > MAX_SILENT_REMOVALS) return true;
  return tables.some((t) => t.had >= HALF_FROM && t.removed > t.had / 2);
}

const isPath = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string");

/**
 * The base as stored in `<profile>/vimma-bookmarks.json`, or null for anything else (a
 * missing, damaged or newer file): the next run then matches Places by path, as a first load.
 * Its folders are trusted only where planMirror finds them (at the toolbar's top, or the
 * workspace's own), never as stored.
 */
export function parseBase(text: string): Base | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isTable(raw) || raw.version !== 1) return null;
  if (raw.source !== "bookmarks.toml" && raw.source !== "config.toml") return null;
  if (!Array.isArray(raw.tables)) return null;
  const tables: BaseTable[] = [];
  for (const t of raw.tables) {
    if (!isTable(t) || typeof t.name !== "string" || typeof t.folder !== "string") return null;
    if (!Array.isArray(t.entries)) return null;
    const entries: BaseEntry[] = [];
    for (const e of t.entries) {
      if (!isTable(e) || !isPath(e.path) || typeof e.guid !== "string") return null;
      const meta = e.meta === undefined ? undefined : parseBaseMeta(e.meta);
      if (meta === null) return null;
      // A damaged `inPlaces` is dropped alone: without it the next merge compares Places with the
      // entry itself, as it does for every entry that has none.
      const at = e.inPlaces;
      const inPlaces =
        isTable(at) &&
        typeof at.url === "string" &&
        typeof at.name === "string" &&
        typeof at.parent === "string"
          ? {
              url: at.url,
              name: at.name,
              parent: at.parent,
              ...(at.held === true ? { held: true as const } : {}),
            }
          : undefined;
      if (e.kind === "folder") {
        entries.push({
          path: [...e.path],
          kind: "folder",
          guid: e.guid,
          ...(inPlaces ? { inPlaces } : {}),
        });
      } else if (e.kind === "bookmark" && typeof e.url === "string") {
        entries.push({
          path: [...e.path],
          kind: "bookmark",
          url: e.url,
          guid: e.guid,
          ...(meta ? { meta } : {}),
          ...(inPlaces ? { inPlaces } : {}),
        });
      } else return null;
    }
    tables.push({
      name: t.name,
      folder: t.folder,
      entries,
      ...(t.meta === true ? { meta: true as const } : {}),
    });
  }
  if (raw.forgotten !== undefined && typeof raw.forgotten !== "string") return null;
  const local = raw.local;
  if (local !== undefined && !(Array.isArray(local) && local.every((g) => typeof g === "string"))) {
    return null;
  }
  const withheld = raw.withheld === undefined ? undefined : parseWithheld(raw.withheld);
  if (withheld === null) return null;
  const fileKeywords =
    raw.fileKeywords === undefined ? undefined : parseFileKeywords(raw.fileKeywords);
  if (fileKeywords === null) return null;
  return {
    version: 1,
    source: raw.source,
    tables,
    ...(withheld ? { withheld } : {}),
    ...(fileKeywords?.length ? { fileKeywords } : {}),
    ...(typeof raw.forgotten === "string" ? { forgotten: raw.forgotten } : {}),
    ...(local?.length ? { local: [...local] } : {}),
  };
}

export function formatBase(base: Base) {
  return JSON.stringify(base);
}

/** A title as Places keeps it, for comparing (D5): trimmed, cut to Places' limit. */
/** A title as a table's folder is found by name (D6), and as the mirror compares titles. */
export const normTitle = (t: string | undefined) => (t ?? "").trim().slice(0, MAX_BOOKMARK_TITLE);

const kindOf = (n: PlacesNode) =>
  n.typeCode === TYPE_FOLDER ? "folder" : n.typeCode === TYPE_BOOKMARK ? "bookmark" : null;

/**
 * A Places folder's children as the file would name them: a second item of one title in one
 * folder is `title (2)`, then `(3)` (open question 1, answer a). Separators are left out.
 */
function named(
  children: readonly PlacesNode[],
): { node: PlacesNode; name: string; kind: "bookmark" | "folder" }[] {
  const unique = uniqueNamer();
  const out: { node: PlacesNode; name: string; kind: "bookmark" | "folder" }[] = [];
  for (const node of children) {
    const kind = kindOf(node);
    if (!kind) continue;
    out.push({ node, name: unique(normTitle(node.title), kind), kind });
  }
  return out;
}

/** `name` cut to `room` code units, without splitting a UTF-16 pair. */
function cutTo(name: string, room: number) {
  if (name.length <= room) return name;
  const cut = name.slice(0, room);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** The shortest suffix, ` (2)` to ` (9)`. */
const SUFFIX = 4;

/**
 * `name (n)` within Places' title limit, which the reader holds names to: the name is cut so
 * that the number fits, never between the halves of a UTF-16 pair.
 */
const numbered = (name: string, n: number) => {
  const suffix = ` (${n})`;
  return `${cutTo(name, MAX_BOOKMARK_TITLE - suffix.length)}${suffix}`;
};

/**
 * Names in one folder made unique (open question 1, answer a): `name`, else the first free of
 * `name (2)`, `(3)`, …, per kind, the name cut so that the number fits Places' limit. Each
 * search resumes where the last one of its stem ended, so a folder of 20,000 items of one title
 * is named in linear time, not quadratic: a number passed over was taken and stays taken. The
 * stem is the name cut for the shortest suffix: names that share it share every numbered name
 * (a longer suffix cuts a prefix of it), so they share one search too.
 */
export function uniqueNamer(): (name: string, kind: string) => string {
  const taken = new Set<string>();
  const next = new Map<string, number>();
  return (name, kind) => {
    let out = name;
    if (taken.has(`${kind}\0${name}`)) {
      const key = `${kind}\0${cutTo(name, MAX_BOOKMARK_TITLE - SUFFIX)}`;
      let n = next.get(key) ?? 2;
      while (taken.has(`${kind}\0${numbered(name, n)}`)) n++;
      next.set(key, n + 1);
      out = numbered(name, n);
    }
    taken.add(`${kind}\0${out}`);
    return out;
  };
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
 * D6's folder of a table, for the mirror's runs and for `:bookmarks export`: the base's folder
 * while it is at the toolbar's top, inside another table's folder there, or the workspace's
 * linked folder (a damaged or edited base names no other); else the workspace's linked folder,
 * wherever it is; else the first top-level toolbar folder of the name; else null. A folder
 * `used` holds is never given again, and the one returned is added to it.
 * @param all  indexPlaces' map
 */
function folderResolver(
  all: Map<string, { node: PlacesNode; parent: string | null }>,
  base: { tables: BaseTable[] } | null | undefined,
  workspaces: readonly { name: string; folder?: string | null }[],
  used: Set<string>,
): (name: string) => string | null {
  const roots = new Set([...Object.values(PLACES_ROOTS), "root________", "tags________"]);
  const isFolderGuid = (g: string | null | undefined) =>
    !!g && !roots.has(g) && all.get(g)?.node.typeCode === TYPE_FOLDER;
  // Stryker disable next-line OptionalChaining: callers pass indexed guids
  const atTop = (g: string) => all.get(g)?.parent === PLACES_ROOTS.toolbar;
  // Stryker disable next-line ObjectLiteral: a stand-in toolbar is read for its children alone
  const toolbar: PlacesNode = all.get(PLACES_ROOTS.toolbar)?.node ?? { guid: PLACES_ROOTS.toolbar };
  // Stryker disable next-line ArrayDeclaration,MethodExpression: unused() takes folders only
  const topFolders = (toolbar.children ?? []).filter((c) => c.typeCode === TYPE_FOLDER);
  const baseTables = new Map((base?.tables ?? []).map((t) => [t.name, t]));
  // The base's folders at the toolbar's top, and whether a base folder is inside one of them
  // (a workspace folder dragged into another's in the Library).
  const baseAtTop = new Set(
    // Stryker disable next-line ArrayDeclaration: isFolderGuid refuses undefined
    (base?.tables ?? []).map((t) => t.folder).filter((g) => isFolderGuid(g) && atTop(g)),
  );
  const insideBaseFolder = (g: string) => {
    // Stryker disable next-line OptionalChaining: unused() found the guid
    let p = all.get(g)?.parent ?? null;
    for (let depth = 0; p && depth < 64; depth++) {
      if (baseAtTop.has(p)) return true;
      // Stryker disable next-line OptionalChaining: an indexed parent is indexed
      p = all.get(p)?.parent ?? null;
    }
    return false;
  };
  const unused = (g: string | null | undefined) => isFolderGuid(g) && !used.has(g as string);
  return (name) => {
    const known = baseTables.get(name) ?? null;
    const linked = workspaces.find((w) => w.name === name)?.folder ?? null;
    let guid: string | null;
    if (
      known &&
      unused(known.folder) &&
      (atTop(known.folder) || known.folder === linked || insideBaseFolder(known.folder))
    ) {
      guid = known.folder;
    } else if (linked && unused(linked)) {
      guid = linked;
    } else {
      guid =
        topFolders.find((f) => normTitle(f.title) === name && unused(f.guid as string))?.guid ??
        null;
    }
    if (guid) used.add(guid);
    return guid;
  };
}

/**
 * Each table's folder as the mirror's first load finds it (D6), in the order of `names`, one
 * folder per table: null when none exists yet.
 */
export function resolveTableFolders({
  places,
  names,
  workspaces,
  base,
}: {
  places: PlacesNode;
  names: readonly string[];
  workspaces: readonly { name: string; folder?: string | null }[];
  base: { tables: BaseTable[] } | null | undefined;
}): Map<string, string | null> {
  const folderOf = folderResolver(indexPlaces(places), base, workspaces, new Set());
  const out = new Map<string, string | null>();
  for (const name of names) if (!out.has(name)) out.set(name, folderOf(name));
  return out;
}

/** Every node under `root`, the root included, without recursion. */
function subtree(root: PlacesNode): PlacesNode[] {
  // Stryker disable next-line ArrayDeclaration: callers skip an untyped item
  const out: PlacesNode[] = [];
  const stack = [root];
  while (stack.length) {
    const n = stack.pop()!;
    out.push(n);
    for (const c of n.children ?? []) stack.push(c);
  }
  return out;
}

/** What `planMirror` reads. */
export type MirrorInput = {
  tables: readonly FileTable[];
  base: RunBase | null;
  places: PlacesNode;
  workspaces: readonly { name: string; folder?: string | null }[];
  bookmarklets: BookmarkletsSetting;
  approved: number | null;
  hold?: ReadonlySet<string>;
  keep?: Iterable<string>;
  local?: Iterable<string>;
  makeGuid: () => string;
  meta?: PlacesMeta | undefined;
  putBackGuids?: ReadonlySet<string>;
};

/** The plan `planMirror` returns. */
export type MirrorPlan = {
  ops: MirrorOp[];
  base: RunBase;
  ask: string | null;
  removing: number;
  touched: string[];
  removed: { table: string; count: number; cause: "file" | "outside" | "adopt" }[];
  skipped: { table: string; line: number }[];
  links: { name: string; folder: string }[];
  adopt: { table: string; items: AdoptItem[] }[];
  ownKeywords: FileKeyword[];
  metaOps: MetaOp[];
  metaWarnings: LineError[];
  adoptMeta: { table: string; items: AdoptedMeta[] }[];
  outsideMeta: { table: string; line: number }[];
  held: string[];
};

/** A line for what a taken-over folder holds: `from`, its title when the name was made unique. */
export type AdoptItem = {
  names: string[];
  url: string | null;
  from?: string;
  meta?: BookmarkMeta;
};

/**
 * The plan of one run of the read-only mirror (Delivery slice 1): the Places operations that
 * bring each table's folder to the file, keeping guids where the base or the folder already has
 * the item (D4), so that keywords, Sync records and visits stay. A change made in Places is put
 * back from the file. Bookmarks outside the tables' folders are never named (Behaviour 21), and
 * a guid the base names is reused only while it is inside a mirrored folder; separators are
 * never removed or moved, only kept after the item they followed (D16). Every table claims
 * from one set, so one table never removes what another holds.
 *
 * Deletions are counted by cause: `"file"`, a line the file no longer has (the base knew it);
 * `"outside"`, an item added in Places, put back; `"adopt"`, an item of a folder a table takes
 * over without a base (Behaviour 18). Any `"adopt"` removal, or too many removals of any cause
 * (D14), ask first: `ask` is the question and `ops` is empty, unless `approved` (the count a
 * `y` approved) covers them all. `removing` is that count. `adopt` lists, per table taken over, what its folder holds that the
 * file lacks, as lines (Delivery slice 2: D7 writes them to the file instead of asking).
 *
 * A table in `hold` (paused by the put-back loop guard, open question 2) is left as it is both
 * ways: its folder and everything in it stay out of every other table's reach, and its base is
 * kept.
 *
 * `keep` lists Places items the file does not hold that stay as they are (Delivery slice 3: an
 * outside addition the file cannot hold, or one made in a private window); the folders above
 * them are never removed. `local` lists the items made or changed in a private window that the
 * file never takes (the base's `local` list, Behaviour 12): each stays as it is with all it
 * holds, as an item of `keep` does, also where no merge ran to name them in `keep` (a table
 * that takes its folder over again after `:bookmarks forget`, `write_back` other than "all"). A
 * table's own folder is never one of them, nor an item the base has as a line's: kept, every
 * item of the folder would be left unclaimed and each line made a second time.
 *
 * `meta`, Places' keywords and tags, plans those too (docs/specs/bookmarks-tags-keywords.md);
 * without it none is named and the base stores none.
 * `ownKeywords` are the file's keywords as the plan read them: the base's record, as far as
 * Places bears it out. Every other keyword is the user's, and no write of the plan makes Places
 * move or drop one: a line whose bookmark would get a new URL, or be removed, where that would
 * (MetaState.othersAt, sweptBy) is held, with no new URL and no removal for its bookmark, its
 * base entry as Places has it, and a warning. The host runs the `removeKeyword` operations of
 * `metaOps` before `ops`, so that no bookmark write finds a keyword of the file's to move or
 * drop, and checks each new URL and each removal again against Places as it is then; where a
 * keyword has come in the way since, it stops, and its next run plans from Places as it is. It
 * stores the `ownKeywords` Places then holds as the base's record, with what `metaOps` set and
 * removed (recordKeywords); `base.fileKeywords` here is that record as planned, for a run that
 * writes nothing. The rest of `metaOps` run after `ops`.
 * `metaWarnings` are the keywords not set because they or their URL's are not the file's, and
 * the lines and bookmarks held (Behaviour 6); a warning without a line has line 0. `adoptMeta`
 * lists, on a table's first run with keywords and tags, what Places
 * holds for its URL-string lines, which `write_back = "all"` writes (Behaviour 15);
 * `adopt`'s items carry theirs. `outsideMeta` lists URL-string lines whose keyword or tags changed
 * in Places since the base: the base returned takes them as they are, so under `"all"` a run that
 * finds any after its merge must merge again, with the base from before. `putBackGuids`, as
 * mergeOutside's, lists the bookmarks a private window changed since the last run: what their
 * URLs got is withheld (Behaviour 16), and the base returned says so in `withheld`, also when the
 * plan asks. Every base returned knows of a URL only what Places still has (knownNow).
 * `held` lists the items the plan leaves as Places has them because a keyword holds them: the
 * held lines' bookmarks, the bookmarks held without a line and the folders above those. What a
 * private window gave one of them stays in Places, so the host keeps its mark for the next run.
 *
 * @param input
 *   `places`: the whole tree (promiseBookmarksTree("")); `workspaces`: each workspace's name and
 *   linked folder
 */
export function planMirror(input: MirrorInput): MirrorPlan {
  const { tables, base, places, workspaces, bookmarklets, approved, makeGuid } = input;
  const hold = input.hold ?? new Set<string>();
  const allowScripts = bookmarklets === "user" || bookmarklets === "agent";
  const all = indexPlaces(places);
  const roots = new Set<string>([...Object.values(PLACES_ROOTS), "root________", "tags________"]);
  const baseTables = new Map<string, BaseTable>((base?.tables ?? []).map((t) => [t.name, t]));
  const tableNames = new Set(tables.map((t) => t.name));
  const isFolderGuid = (g: string | null | undefined) =>
    !!g && !roots.has(g) && all.get(g)?.node.typeCode === TYPE_FOLDER;
  // Stryker disable next-line OptionalChaining: callers pass indexed guids
  const atTop = (g: string) => all.get(g)?.parent === PLACES_ROOTS.toolbar;

  const folderInserts: MirrorOp[] = [];
  const updates: MirrorOp[] = [];
  const bookmarkInserts: MirrorOp[] = [];
  // Stryker disable next-line ArrayDeclaration: sweepAll empties it before each round
  const removes: MirrorOp[] = [];
  /** tables whose folder an operation changes */
  const touched = new Set<string>();
  /** each folder the run orders → its table */
  const orderTable = new Map<string, string>();
  /** folder guid → its children's guids once the run is done */
  const finalOrder = new Map<string, string[]>();
  // Stryker disable next-line ArrayDeclaration: sweepAll empties it before each round
  const removed: { table: string; count: number; cause: "file" | "outside" | "adopt" }[] = [];
  const skipped: { table: string; line: number }[] = [];
  const links: { name: string; folder: string }[] = [];
  // Stryker disable next-line ArrayDeclaration: sweepAll empties it before each round
  const counts: { removed: number; had: number }[] = [];
  // Stryker disable next-line ArrayDeclaration: sweepAll empties it before each round
  const removingTables: string[] = [];
  let adoptCount = 0;
  // Stryker disable next-line ArrayDeclaration: sweepAll empties it before each round
  const adoptTables: string[] = [];

  // D6, for every table before any is filled (folderOf), else a new one.
  const usedFolders = new Set<string>();
  const folderOf = folderResolver(all, base, workspaces, usedFolders);
  const resolved: {
    table: FileTable;
    known: BaseTable | null;
    folder: string;
    node: PlacesNode | null;
  }[] = [];
  const held: { table: FileTable; known: BaseTable; folder: string; node: PlacesNode | null }[] =
    [];
  for (const table of tables) {
    const known = baseTables.get(table.name) ?? null;
    if (hold.has(table.name) && known) {
      // Stryker disable next-line OptionalChaining: isFolderGuid found the guid
      const node = isFolderGuid(known.folder) ? all.get(known.folder)?.node : undefined;
      const mine = !!node && !usedFolders.has(known.folder);
      if (mine) usedFolders.add(known.folder);
      held.push({ table, known, folder: known.folder, node: mine ? node : null });
      continue;
    }
    let folderGuid = folderOf(table.name);
    // Stryker disable next-line OptionalChaining: folderOf gives indexed guids
    const node = folderGuid ? (all.get(folderGuid)?.node ?? null) : null;
    // Stryker disable next-line LogicalOperator: folderOf gives indexed guids, so both or neither
    if (!folderGuid || !node) {
      folderGuid = makeGuid();
      folderInserts.push({
        op: "insert",
        guid: folderGuid,
        parentGuid: PLACES_ROOTS.toolbar,
        kind: "folder",
        title: table.name,
      });
      touched.add(table.name);
    } else {
      // Behaviour 20 (read-only): a renamed folder gets its name back, a moved one goes back to
      // the toolbar's top.
      const change: { title?: string; parentGuid?: string } = {};
      if (normTitle(node.title) !== table.name) change.title = table.name;
      if (!atTop(folderGuid)) change.parentGuid = PLACES_ROOTS.toolbar;
      if (Object.keys(change).length) {
        updates.push({ op: "update", guid: folderGuid, ...change });
        touched.add(table.name);
      }
    }
    // Stryker disable next-line CallExpression: folderOf added it; a new guid is in no tree
    usedFolders.add(folderGuid);
    links.push({ name: table.name, folder: folderGuid });
    resolved.push({ table, known, folder: folderGuid, node });
  }

  /** Every guid inside a table's folder now: the only items a run may claim or remove. */
  /** guid → the table whose folder holds it */
  const mirroredIn = new Map<string, string>();
  for (const r of resolved) {
    if (!r.node) continue;
    const stack = [r.node];
    while (stack.length) {
      const n = stack.pop()!;
      // A table's folder inside another's belongs to its own table with all it holds, so that
      // table's sweep reaches them in this run: its own walk, or the held tables' loop below,
      // maps them.
      if (n !== r.node && n.guid && usedFolders.has(n.guid)) continue;
      if (n.guid) mirroredIn.set(n.guid, r.table.name);
      for (const c of n.children ?? []) stack.push(c);
    }
  }
  // A held table's items belong to it, so no other table claims or removes them.
  // Stryker disable next-line BlockStatement: claimed holds them; no sweep enters a used folder
  for (const h of held) {
    // Stryker disable next-line CallExpression: claimed holds them; no sweep enters a used folder
    if (h.node) for (const n of subtree(h.node)) if (n.guid) mirroredIn.set(n.guid, h.table.name);
  }

  // D13: under "none", a javascript: bookmark in a mirrored folder is never changed or removed,
  // nor any folder above it removed; a line may still claim those folders, so that the file's
  // folder of that name is the one that holds it, not a second one.
  const kept = new Set<string>();
  /** The folders above a kept item: never removed, though a line may still claim them. */
  const shield = new Set<string>();
  /** @param top  stop below this folder */
  const keepItem = (g: string, top?: string | undefined) => {
    kept.add(g);
    // Stryker disable next-line OptionalChaining: kept guids are indexed
    for (let p = all.get(g)?.parent; p && p !== top && !usedFolders.has(p);) {
      shield.add(p);
      // Stryker disable next-line OptionalChaining: an indexed parent is indexed
      p = all.get(p)?.parent ?? null;
    }
  };
  const protect = (root: PlacesNode) => {
    if (allowScripts) return;
    for (const n of subtree(root)) {
      // Stryker disable next-line StringLiteral: no non-URL is a bookmarklet
      if (n.typeCode !== TYPE_BOOKMARK || !n.guid || !isBookmarklet(n.uri ?? "")) continue;
      keepItem(n.guid, root.guid);
    }
  };
  for (const r of resolved) if (r.node) protect(r.node);
  // Stryker disable next-line ArrayDeclaration: it is in no table's folder
  for (const g of input.keep ?? []) {
    if (mirroredIn.has(g) && !usedFolders.has(g)) keepItem(g);
  }
  const lineGuids = new Set((base?.tables ?? []).flatMap((t) => t.entries.map((e) => e.guid)));
  // Stryker disable next-line ArrayDeclaration: it is in no table's folder
  for (const g of input.local ?? []) {
    const top = all.get(g)?.node;
    if (!top || usedFolders.has(g) || lineGuids.has(g)) continue;
    // Not into a table's folder that was put inside it: what that holds is its table's.
    const under = [top];
    while (under.length) {
      const n = under.pop()!;
      if (!n.guid || usedFolders.has(n.guid)) continue;
      if (mirroredIn.has(n.guid)) keepItem(n.guid);
      // Stryker disable next-line ArrayDeclaration: a stand-in has no guid
      under.push(...(n.children ?? []));
    }
  }

  /** One set for every table: the tables' folders and every item a table placed. */
  const claimed = new Set<string>(usedFolders);
  for (const h of held) {
    if (h.node) for (const n of subtree(h.node)) if (n.guid) claimed.add(n.guid);
  }
  const free = (g: string | undefined) =>
    !!g && !claimed.has(g) && !kept.has(g) && mirroredIn.has(g);

  const nextTables: BaseTable[] = [];
  const ownedLines = tables.flatMap((table) =>
    bookmarksOf(table).flatMap(({ url, meta }) => (meta ? [{ url, meta }] : [])),
  );
  const state =
    input.meta &&
    placesState(
      input.meta,
      base,
      (g) => {
        const n = all.get(g)?.node;
        return n?.typeCode === TYPE_BOOKMARK ? normUrl(n.uri) : undefined;
      },
      // Stryker disable next-line ArrayDeclaration: a guid no tree holds has no URL to mark
      input.putBackGuids ?? [],
      ownedLines,
    );
  /**
   * The base returned: what it withholds (with the feature off, what it did), and each entry's
   * keyword and tags as far as Places still has them.
   */
  const baseOf = (of: BaseTable[]) => {
    const w = state ? state.withheld() : base?.withheld;
    // Without them nothing bears the record of the file's keywords out against Places, so it is
    // dropped: carried as it was, it would later name a keyword the user gave meanwhile.
    const own = state?.fileKeywords();
    return {
      tables: state ? knownTables(of, state) : of,
      ...(w ? { withheld: w } : {}),
      ...(own?.length ? { fileKeywords: own } : {}),
    };
  };
  /** Each bookmark's line the run places, with its base entry (with `meta` only). */
  const placed: { line: PlacedLine; entry: BaseEntry }[] = [];
  /** The URL of each line that a keyword holds (Behaviour 6), which its bookmark does not have. */
  const heldLines: string[] = [];
  /** The base entries of the held bookmarks. */
  const heldEntries: BaseEntry[] = [];
  /** Why each line and each bookmark is held. */
  const heldWarnings: LineError[] = [];
  /**
   * URL → the keywords a paused table's lines own there, with the table. A paused table's
   * bookmarks stay as they are, and so does what their URLs hold: no run removes those keywords
   * to set them again, since it does not set a paused table's.
   */
  const pausedKeywords = new Map<string, { keyword: string; table: string }[]>();
  // Stryker disable next-line ArrayDeclaration: hold names no such table, so it is passed over
  for (const t of base?.tables ?? []) {
    if (!input.hold?.has(t.name)) continue;
    for (const e of t.entries) {
      if (e.url === undefined || !e.meta?.owned || e.meta.keyword === null) continue;
      // Stryker disable next-line ArrayDeclaration: its reader's filter drops one with no keyword
      const list = pausedKeywords.get(e.url) ?? [];
      list.push({ keyword: e.meta.keyword, table: t.name });
      pausedKeywords.set(e.url, list);
    }
  }
  /** table → each item's path in it */
  const pathsByTable = new Map<string, Map<string, string[]>>();
  for (const { table, known, folder: tableFolder, node: folderNode } of resolved) {
    const baseByPath = new Map<string, BaseEntry>();
    const baseByUrl = new Map<string, BaseEntry[]>();
    const baseByGuid = new Map<string, BaseEntry>();
    for (const e of known?.entries ?? []) {
      baseByPath.set(keyOf(e.kind, e.path), e);
      baseByGuid.set(e.guid, e);
      // Stryker disable next-line LogicalOperator: no line's URL is "" or undefined
      if (e.kind === "bookmark" && e.url) {
        const list = baseByUrl.get(e.url) ?? [];
        list.push(e);
        baseByUrl.set(e.url, list);
      }
    }
    /** Paths the file has now, so a URL match never takes a line that is still there. */
    const filePaths = new Set<string>();
    const pending: [readonly FileItem[], string[]][] = [[table.children, []]];
    while (pending.length) {
      const [items, at] = pending.pop()!;
      for (const i of items) {
        const p = [...at, i.title];
        filePaths.add(keyOf(i.kind, p));
        if (i.kind === "folder") pending.push([i.children, p]);
      }
    }

    /** Places' items under the table's folder, by kind and path (duplicates as `title (n)`). */
    const placesByPath = new Map<string, PlacesNode>();
    /** guid → its path in the table */
    const pathOf = new Map<string, string[]>();
    pathsByTable.set(table.name, pathOf);
    if (folderNode) {
      const walk: [PlacesNode, string[]][] = [[folderNode, []]];
      while (walk.length) {
        const [f, at] = walk.pop()!;
        // Deeper than any line can be: nothing there can match.
        if (at.length >= MAX_BOOKMARK_DEPTH) continue;
        // Stryker disable next-line ArrayDeclaration: named() skips an untyped child
        for (const { node, name, kind } of named(f.children ?? [])) {
          const p = [...at, name];
          placesByPath.set(keyOf(kind, p), node);
          if (node.guid) pathOf.set(node.guid, p);
          if (kind === "folder") walk.push([node, p]);
        }
      }
    }

    const entries: BaseEntry[] = [];
    // Stryker disable next-line OptionalChaining: free() found the guid
    const node = (g: string | undefined) => (g ? all.get(g)?.node : undefined);

    // The file's tree, depth first; it is at most MAX_BOOKMARK_DEPTH deep.
    const place = (items: readonly FileItem[], parentGuid: string, at: string[]): string[] => {
      const order: string[] = [];
      for (const item of items) {
        const path = [...at, item.title];
        const key = keyOf(item.kind, path);
        if (item.kind === "bookmark" && !allowScripts && isBookmarklet(item.url)) {
          skipped.push({ table: table.name, line: item.line });
          continue;
        }
        const wanted = item.kind === "folder" ? TYPE_FOLDER : TYPE_BOOKMARK;
        // Stryker disable next-line OptionalChaining: free() found the guid
        const fits = (g: string | undefined) => free(g) && node(g)?.typeCode === wanted;
        let guid: string | undefined;
        const byPath = baseByPath.get(key);
        if (byPath && fits(byPath.guid)) guid = byPath.guid;
        if (!guid && item.kind === "bookmark") {
          // D4: same URL, new path is a move or rename, when one base entry has that URL and
          // its old path is gone from the file.
          const same = baseByUrl.get(item.url) ?? [];
          const only = same.length === 1 ? same[0] : undefined;
          if (only && !filePaths.has(keyOf("bookmark", only.path)) && fits(only.guid)) {
            guid = only.guid;
          }
        }
        // A folder above a kept bookmarklet (D13) is only shielded from removal, so its line
        // claims it here like any folder, never making a second one beside it.
        if (!guid) {
          const p = placesByPath.get(key);
          if (p?.guid && fits(p.guid) && (item.kind === "folder" || normUrl(p.uri) === item.url)) {
            guid = p.guid;
          }
        }
        const found = !!guid;
        /** The URL the bookmark keeps, where a keyword holds the line's (Behaviour 6). */
        let heldAt: string | null = null;
        if (guid) {
          claimed.add(guid);
          const n = node(guid)!;
          const from = normUrl(n.uri);
          // Behaviour 6: Places moves every keyword of a bookmark's old URL to its new one. Where
          // one of them is not the file's, the line's URL is held: the bookmark keeps its own,
          // and the base says so, so that no later run and no merge reads the held line as a
          // change made in Firefox. Its name and place change as the file says: those move no
          // keyword, and the base then says of both what Places has.
          const leaves = item.kind === "bookmark" && from !== item.url;
          const inWay = state && leaves ? state.othersAt(from) : [];
          // A paused table's keyword at the URL holds the line the same way, until the pause ends.
          // Stryker disable next-line ArrayDeclaration: read only with `state`, and no keyword has a space
          const here = state && leaves ? state.foundAt(from) : [];
          // Stryker disable next-line ArrayDeclaration: the filter drops an item without a keyword
          const paused = (pausedKeywords.get(from) ?? []).filter((k) => here.includes(k.keyword));
          if (state && item.kind === "bookmark" && (inWay.length || paused.length)) {
            heldAt = from;
            heldLines.push(item.url);
            // What a private window gave or changed is not shown in other windows (Behaviour 16).
            const word = state.shown(inWay);
            const open = word !== "a keyword" && !state.changedPrivately(from);
            const at = open ? shownUrl(from) : "its URL in Firefox";
            const first = paused[0];
            heldWarnings.push({
              line: item.line,
              message:
                inWay.length || !first
                  ? `kept at ${at}: ${word} was set there outside the file; remove or move it in Firefox to apply this line`
                  : `kept at ${at}: keyword ${first.keyword} of ${JSON.stringify(first.table)}, which is paused, is there; edit the file to go on`,
            });
          }
          const change: { title?: string; url?: string; parentGuid?: string } = {};
          if (normTitle(n.title) !== item.title) change.title = item.title;
          if (item.kind === "bookmark" && from !== item.url && heldAt === null) {
            change.url = item.url;
          }
          // Stryker disable next-line OptionalChaining: fits() found the guid
          if (all.get(guid)?.parent !== parentGuid) change.parentGuid = parentGuid;
          if (Object.keys(change).length) {
            updates.push({ op: "update", guid, ...change });
            touched.add(table.name);
          }
        } else {
          guid = makeGuid();
          // Stryker disable next-line CallExpression: a new guid is in no tree, so no lookup asks
          claimed.add(guid);
          touched.add(table.name);
          if (item.kind === "folder") {
            folderInserts.push({
              op: "insert",
              guid,
              parentGuid,
              kind: "folder",
              title: item.title,
            });
          } else {
            bookmarkInserts.push({
              op: "insert",
              guid,
              parentGuid,
              kind: "bookmark",
              title: item.title,
              url: item.url,
            });
          }
        }
        order.push(guid);
        if (item.kind === "folder") {
          entries.push({ path, kind: "folder", guid });
          finalOrder.set(guid, place(item.children, guid, path));
          orderTable.set(guid, table.name);
        } else if (heldAt !== null) {
          const was = baseByGuid.get(guid);
          // `inPlaces` as for a bookmark held without a line: where the run leaves it. The URL
          // may be one a private window gave, and `:bookmarks forget` lists such a bookmark.
          const inPlaces = {
            url: heldAt,
            name: item.title,
            parent: parentGuid === tableFolder ? "" : parentGuid,
            held: true as const,
          };
          const entry: BaseEntry = { path, kind: "bookmark", url: heldAt, guid, inPlaces };
          // Stryker disable next-line OptionalChaining: a held bookmark's guid is a base entry's
          if (was?.url === heldAt && was.meta) entry.meta = was.meta;
          entries.push(entry);
          heldEntries.push(entry);
        } else {
          const entry: BaseEntry = { path, kind: "bookmark", url: item.url, guid };
          entries.push(entry);
          if (state) {
            const was = known?.meta && baseByGuid.get(guid);
            placed.push({
              entry,
              line: {
                table: table.name,
                line: item.line,
                path,
                url: item.url,
                meta: item.meta,
                was: was ? { url: was.url, meta: was.meta } : undefined,
                first: !known?.meta,
                found,
              },
            });
          }
        }
      }
      return order;
    };
    finalOrder.set(tableFolder, place(table.children, tableFolder, []));
    orderTable.set(tableFolder, table.name);
    nextTables.push({
      name: table.name,
      folder: tableFolder,
      entries,
      ...(state ? { meta: true as const } : {}),
    });
  }
  for (const h of held) nextTables.push(structuredClone(h.known));
  if (held.length) {
    const order = new Map(tables.map((t, i) => [t.name, i]));
    nextTables.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
  }
  // A paused table the file no longer has is left as it is too (its removal waits, below), so
  // the base keeps it: without it, the closing compare and the run after the pause would no
  // longer know its bookmarks or the keywords it owns, and would remove those keywords.
  for (const known of base?.tables ?? []) {
    if (hold.has(known.name) && !tableNames.has(known.name)) {
      nextTables.push(structuredClone(known));
    }
  }

  /**
   * Removes what `removable` allows under `root`: the topmost such item of each branch, after
   * the claimed items in it moved out (updates run before removals). Claimed items, kept
   * bookmarklets and other tables' folders stay; a folder that stays is searched instead.
   * Returns the bookmarks removed, by whether the base knew them.
   */
  const sweep = (
    root: PlacesNode,
    removable: (guid: string) => boolean,
    baseGuids: ReadonlySet<string>,
  ) => {
    let known = 0;
    let other = 0;
    // Stryker disable next-line ArrayDeclaration: adoptLines skips a guid-less top
    const tops: PlacesNode[] = [];
    // Reversed onto the stack, so that removals keep Places' order.
    const stack = [...(root.children ?? [])].reverse();
    while (stack.length) {
      const c = stack.pop()!;
      const g = c.guid;
      if (!g || c.typeCode === TYPE_SEPARATOR || usedFolders.has(g)) continue;
      if (claimed.has(g) || kept.has(g) || shield.has(g) || !removable(g)) {
        if (c.typeCode === TYPE_FOLDER) stack.push(...[...(c.children ?? [])].reverse());
        continue;
      }
      removes.push({ op: "remove", guid: g });
      tops.push(c);
      for (const n of subtree(c)) {
        if (n.typeCode !== TYPE_BOOKMARK || !n.guid || claimed.has(n.guid)) continue;
        if (baseGuids.has(n.guid)) known++;
        else other++;
      }
    }
    return { known, other, tops };
  };

  const adopt: MirrorPlan["adopt"] = [];
  /**
   * What a taken-over folder holds that the file lacks, as lines in Places order: each bookmark,
   * and each folder with nothing in it.
   */
  const adoptLines = (name: string, tops: readonly PlacesNode[]) => {
    const pathOf = pathsByTable.get(name) ?? new Map<string, string[]>();
    const items: AdoptItem[] = [];
    const stack = [...tops].reverse();
    while (stack.length) {
      const n = stack.pop()!;
      const names = n.guid ? pathOf.get(n.guid) : undefined;
      if (!names || !n.guid || claimed.has(n.guid)) continue;
      if (n.typeCode === TYPE_BOOKMARK) {
        const title = normTitle(n.title);
        // A name made unique (Behaviour 15) says what it was, for the notice.
        const from = names.at(-1) === title ? {} : { from: title };
        const url = normUrl(n.uri);
        const meta = state && fitMeta(state.at(url));
        items.push({ names, url, ...from, ...(meta && !isEmptyMeta(meta) ? { meta } : {}) });
      } else if (n.typeCode === TYPE_FOLDER) {
        // Stryker disable next-line ArrayDeclaration: the filter drops it
        const kids = (n.children ?? []).filter((k) => kindOf(k));
        if (!kids.length) items.push({ names, url: null });
        stack.push(...[...kids].reverse());
      }
    }
    if (items.length) adopt.push({ table: name, items });
  };

  /** tables whose folder a removal changes */
  const swept = new Set<string>();
  /** The bookmarks whose removal a keyword holds, and the folders above them. */
  const heldBack = new Set<string>();
  /** Plans every removal, from nothing: what a keyword holds back is planned again without it. */
  const sweepAll = () => {
    for (const list of [removes, removed, counts, removingTables, adoptTables]) list.length = 0;
    adoptCount = 0;
    swept.clear();
    for (const { table, known, node: folderNode } of resolved) {
      if (!folderNode) continue;
      // Stryker disable next-line ArrayDeclaration: only guids are counted
      const baseGuids = new Set((known?.entries ?? []).map((e) => e.guid));
      const before = removes.length;
      const r = sweep(folderNode, (g) => mirroredIn.get(g) === table.name, baseGuids);
      if (removes.length > before) swept.add(table.name);
      // Stryker disable next-line ArrayDeclaration: it is no bookmark entry
      const had = (known?.entries ?? []).filter((e) => e.kind === "bookmark").length;
      if (known) {
        if (r.known) removed.push({ table: table.name, count: r.known, cause: "file" });
        if (r.other) removed.push({ table: table.name, count: r.other, cause: "outside" });
        if (r.known + r.other) {
          counts.push({ removed: r.known + r.other, had });
          removingTables.push(table.name);
        }
      } else if (r.known + r.other) {
        // What a keyword holds back is still the file's to take over: listed from the first plan.
        if (!heldBack.size) adoptLines(table.name, r.tops);
        removed.push({ table: table.name, count: r.known + r.other, cause: "adopt" });
        adoptCount += r.known + r.other;
        adoptTables.push(table.name);
      }
    }

    // Tables gone from the file: the bookmarks the base knew in their folder go; the folder stays
    // as the workspace's, and a folder another table now holds is left to it.
    // Stryker disable next-line ArrayDeclaration: it names no table or folder
    for (const known of base?.tables ?? []) {
      if (tableNames.has(known.name) || hold.has(known.name)) continue;
      // Stryker disable next-line LogicalOperator: mirroredIn has a used folder's items; a non-folder's sweep finds none
      if (usedFolders.has(known.folder) || !isFolderGuid(known.folder)) continue;
      if (!atTop(known.folder)) continue; // a base folder elsewhere is not trusted (above)
      // Stryker disable next-line OptionalChaining: isFolderGuid found the guid
      const folderNode = all.get(known.folder)?.node!;
      const baseGuids = new Set(known.entries.map((e) => e.guid));
      protect(folderNode);
      const r = sweep(folderNode, (g) => baseGuids.has(g) && !mirroredIn.has(g), baseGuids);
      if (r.known) {
        removed.push({ table: known.name, count: r.known, cause: "file" });
        counts.push({
          removed: r.known,
          had: known.entries.filter((e) => e.kind === "bookmark").length,
        });
        removingTables.push(known.name);
      }
    }
  };

  /** guid → the URL an update gives it */
  const newUrl = new Map<string, string>();
  for (const o of updates) if (o.op === "update" && o.url !== undefined) newUrl.set(o.guid, o.url);
  /**
   * Where the bookmarks are once the run is done: `left`, every URL that has one then; `went`,
   * the old URL of each bookmark that is removed or gets another URL; `removing`, the removed
   * bookmarks by URL.
   */
  const urlsAfter = () => {
    const removedGuids = new Set(removes.map((o) => (o as { guid: string }).guid));
    const left = new Set<string>();
    const went = new Map<string, string>();
    const removing = new Map<string, PlacesNode[]>();
    for (const o of bookmarkInserts)
      if (o.op === "insert" && o.kind === "bookmark") left.add(o.url);
    const stack: [PlacesNode, boolean][] = [[input.places, false]];
    while (stack.length) {
      const [n, above] = stack.pop()!;
      // Tags are bookmarks of their own there, never the user's (D16).
      if (n.guid === "tags________") continue;
      // A claimed item in a removed folder moved out of it first (updates run before removals),
      // with all it holds: a workspace's folder, or a line's, takes what is in it along.
      const out = above ? !(n.guid && claimed.has(n.guid)) : !!n.guid && removedGuids.has(n.guid);
      if (n.typeCode === TYPE_BOOKMARK && n.guid) {
        const url = normUrl(n.uri);
        if (out) {
          went.set(n.guid, url);
          const of = removing.get(url);
          if (of) of.push(n);
          else removing.set(url, [n]);
        } else {
          left.add(newUrl.get(n.guid) ?? url);
          if (newUrl.has(n.guid)) went.set(n.guid, url);
        }
      }
      for (const c of n.children ?? []) stack.push([c, out]);
    }
    return { left, went, removing };
  };

  /**
   * Behaviour 10: a keyword of the file's goes with its line. The mirror removes it itself,
   * before the bookmark writes, at every URL that no line of the file has any more, so that
   * the removal of the bookmark finds no keyword there for Firefox to look at; and at the old
   * URL of each bookmark that gets a new one, from where Places would move it along. A held
   * bookmark's URL is one no line has, so the file's keyword goes from it too. A paused table's
   * bookmarks stay as they are, so what their URLs hold does too.
   * Returns those URLs, each with a table to name.
   */
  const vacatedBy = (of: MetaState) => {
    const lineUrls = tables.flatMap((t) => bookmarksOf(t).map((b) => b.url));
    for (const url of heldLines) lineUrls.splice(lineUrls.indexOf(url), 1);
    const named = new Set(lineUrls);
    const tableOf = new Map<string, string>();
    for (const t of base?.tables ?? []) {
      for (const e of t.entries) {
        if (e.url === undefined) continue;
        if (input.hold?.has(t.name) && tableNames.has(t.name)) named.add(e.url);
        if (!tableOf.has(e.url)) tableOf.set(e.url, t.name);
      }
    }
    // Stryker disable next-line OptionalChaining: an update's guid is indexed
    const movedFrom = new Set([...newUrl.keys()].map((g) => normUrl(all.get(g)?.node.uri)));
    const anyTable = tables[0]?.name ?? base?.tables[0]?.name;
    // Stryker disable next-line ArrayDeclaration: a stand-in has no URL, so no keyword is found
    const vacated: { table: string; url: string }[] = [];
    // Stryker disable next-line ArrayDeclaration: a stand-in has no URL, so no keyword is found
    for (const { url } of of.fileKeywords() ?? []) {
      const table = tableOf.get(url) ?? anyTable;
      if (table === undefined || (named.has(url) && !movedFrom.has(url))) continue;
      // Stryker disable next-line ArrowFunction: the first entry of a URL removes its keywords
      if (!vacated.some((v) => v.url === url)) vacated.push({ table, url });
    }
    return vacated;
  };

  /** guid → the name the file had for it */
  const lineNames = new Map<string, string | undefined>();
  for (const t of base?.tables ?? []) {
    for (const e of t.entries) lineNames.set(e.guid, e.path.at(-1));
  }
  /**
   * Behaviour 6: the bookmarks among the planned removals that a keyword holds, each with its
   * warning. Their removal would make Firefox delete a keyword that is not the file's
   * (MetaState.sweptBy): one of their own URL, when no bookmark of it is left, or one of a URL
   * without a bookmark elsewhere, which Firefox deletes whenever a removed bookmark's URL has
   * any keyword.
   * @param gone  the file's keywords the run removes before its bookmark writes
   */
  const heldRemovals = (of: MetaState, gone: ReadonlySet<string>) => {
    const { left, removing } = urlsAfter();
    const inWay = of.sweptBy(new Set(removing.keys()), (url) => left.has(url), gone);
    const elsewhere = inWay.find((k) => !removing.has(k.url));
    const out: string[] = [];
    for (const [url, nodes] of removing) {
      const here = inWay.filter((k) => k.url === url).map((k) => k.keyword);
      if (!here.length && !(elsewhere && of.foundAt(url, gone).length)) continue;
      // What a private window gave or changed is not shown in other windows (Behaviour 16).
      const open = !of.changedPrivately(url);
      for (const n of nodes) {
        out.push(n.guid as string);
        // By the name the file had for it: its title in Places may be one a private window
        // gave, which the status bar of every window would show.
        const known = lineNames.get(n.guid as string);
        const title = known ?? (open ? normTitle(n.title) : undefined);
        const name = title === undefined ? "a bookmark was kept" : `bookmark ${echo(title)} kept`;
        const word = of.shown(here.length ? here : [(elsewhere as { keyword: string }).keyword]);
        const where = (to: string) => (open && word !== "a keyword" ? shownUrl(to) : null);
        const at = where(url);
        const page = elsewhere && where(elsewhere.url);
        heldWarnings.push({
          line: 0,
          message: here.length
            ? `${name}: ${word} was set ${at ? `at ${at}` : "for it"} outside the file; remove or move it in Firefox to remove the bookmark`
            : `${name}: Firefox would delete ${word} of ${
                page || "a page without a bookmark"
              } with it; bookmark that page first`,
        });
      }
    }
    return out;
  };
  sweepAll();
  if (state) {
    // The file's keywords that the run removes before it writes a bookmark: Firefox finds
    // those no more. Which they are does not depend on what is held back.
    const gone = new Set(
      // Stryker disable next-line ArrayDeclaration: Places' keywords are lower case: no stand-in word is one
      planTablesMeta(state.clone()).ops.flatMap((o) => (o.op === "removeKeyword" ? o.keyword : [])),
    );
    // Each round holds back at least one more bookmark, so there are no more rounds than
    // bookmarks. A kept bookmark is in no later sweep: neither it nor a folder above it, up to
    // its table's, is removed, and a table's folder is claimed. A round that names only
    // bookmarks already held back would be a fault here, and ends the loop: the host decides
    // each removal again from Places before it makes it.
    for (;;) {
      // Stryker disable next-line MethodExpression: a kept bookmark is in no later sweep
      const more = heldRemovals(state, gone).filter((g) => !heldBack.has(g));
      if (!more.length) break;
      for (const g of more) {
        heldBack.add(g);
        keepItem(g);
      }
      sweepAll();
    }
  }
  for (const t of swept) touched.add(t);
  /**
   * A held item's entry with where Places has it (`inPlaces`). No line brings it back to what
   * the entry says, so whatever became of it since (a change that was to be put back, a folder
   * above it renamed) would read as a change made in Firefox to every later merge, which would
   * write its line again.
   */
  const leftAs = (entry: BaseEntry, tableFolder: string) => {
    const at = all.get(entry.guid);
    if (!at) return entry;
    entry.inPlaces = {
      url: at.node.typeCode === TYPE_BOOKMARK ? normUrl(at.node.uri) : "",
      name: at.node.title ?? "",
      parent: at.parent === tableFolder ? "" : (at.parent ?? ""),
      held: true,
    };
    return entry;
  };
  // A bookmark that is held keeps its base entry, and so do the folders above it: without one,
  // the merge of `write_back = "all"` would read it as made in Firefox and write its line again.
  if (heldBack.size) {
    for (const g of [...heldBack]) {
      // Stryker disable next-line OptionalChaining: held items and their folders are indexed
      for (let p = all.get(g)?.parent; p && !usedFolders.has(p) && !roots.has(p);) {
        heldBack.add(p);
        // Stryker disable next-line OptionalChaining: held items and their folders are indexed
        p = all.get(p)?.parent ?? null;
      }
    }
    for (const known of base?.tables ?? []) {
      const kept = known.entries.filter((e) => heldBack.has(e.guid));
      if (!kept.length) continue;
      let table = nextTables.find((t) => t.name === known.name);
      if (!table) {
        table = { name: known.name, folder: known.folder, entries: [] };
        if (known.meta) table.meta = true;
        nextTables.push(table);
      }
      const have = new Set(table.entries.map((e) => e.guid));
      for (const e of kept) {
        if (have.has(e.guid)) continue;
        const entry = structuredClone(e);
        table.entries.push(leftAs(entry, table.folder));
        heldEntries.push(entry);
      }
    }
    // One the base does not know is entered as Places has it: the run that was to remove it found
    // the keyword only at the write and its base had dropped the entry by then, or a takeover
    // (`:bookmarks forget`, a lost base) found it where a line's new bookmark goes. Beside an
    // entry of its name, it is entered under the name the merge gives it, the first free of
    // `name (2)`, `(3)`, … (Behaviour 15): the merge names a known item still under its name
    // first, and one renamed after. Left out, the merge of `write_back = "all"` would read it as
    // made in Firefox and write it as a line, which gives the line its URL's keyword too.
    const entered = new Set(nextTables.flatMap((t) => t.entries.map((e) => e.guid)));
    const depth = (g: string) => {
      let n = 0;
      // Stryker disable next-line OptionalChaining: held items and their folders are indexed
      for (let p = all.get(g)?.parent; p; p = all.get(p)?.parent ?? null) n++;
      return n;
    };
    // Folders before what is in them, so that an item's path goes through its folder's entry.
    for (const g of [...heldBack].sort((a, b) => depth(a) - depth(b))) {
      const table = nextTables.find((t) => t.name === mirroredIn.get(g));
      // Stryker disable next-line OptionalChaining: held guids are indexed
      const node = all.get(g)?.node;
      if (entered.has(g) || !table || !node) continue;
      const path: string[] = [];
      let at = all.get(g);
      for (; at && at.node.guid !== table.folder; at = at.parent ? all.get(at.parent) : undefined) {
        const own = at.node.guid !== g && table.entries.find((e) => e.guid === at!.node.guid);
        if (own) {
          path.unshift(...own.path);
          break;
        }
        path.unshift(normTitle(at.node.title));
      }
      const kind = node.typeCode === TYPE_BOOKMARK ? "bookmark" : "folder";
      const unique = uniqueNamer();
      const above = path.slice(0, -1).join("\0");
      for (const e of table.entries) {
        if (e.kind === kind && e.path.slice(0, -1).join("\0") === above) {
          unique(e.path.at(-1) as string, kind);
        }
      }
      path[path.length - 1] = unique(path.at(-1) as string, kind);
      const entry: BaseEntry =
        kind === "bookmark"
          ? { path, kind, url: normUrl(node.uri), guid: g }
          : { path, kind, guid: g };
      table.entries.push(leftAs(entry, table.folder));
      heldEntries.push(entry);
    }
  }

  const removing = counts.reduce((s, t) => s + t.removed, 0) + adoptCount;
  let ask: string | null = null;
  // Only a number a `y` gave approves; anything else asks.
  if (typeof approved !== "number" || removing > approved) {
    const names = (list: string[]) => list.map((n) => JSON.stringify(n)).join(", ");
    const plural = removing === 1 ? "" : "s";
    if (tooManyRemoved(counts) || (adoptCount && counts.length)) {
      const from = names([...removingTables, ...adoptTables]);
      ask = `${BOOKMARKS_FILE} removes ${removing} bookmark${plural} from ${from}: delete them? y/N`;
    } else if (adoptCount) {
      ask = `${BOOKMARKS_FILE} takes over ${names(adoptTables)}: delete its ${adoptCount} bookmark${
        adoptCount === 1 ? "" : "s"
      } the file lacks? y/N`;
    }
  }
  if (ask) {
    return {
      ops: [],
      base: baseOf(base?.tables ?? []),
      ask,
      removing,
      touched: [],
      removed,
      skipped,
      links,
      adopt,
      ownKeywords: [],
      metaOps: [],
      metaWarnings: [],
      adoptMeta: [],
      outsideMeta: [],
      held: [],
    };
  }

  // D16: the order of each folder lists every child, separators and kept bookmarklets after the
  // item they followed; only a folder whose order the inserts and moves leave wrong is reordered.
  // Each op is indexed once, so the cost is the number of ops plus the folders' children.
  const ops = [...folderInserts, ...updates, ...bookmarkInserts, ...removes];
  const removedGuids = new Set(removes.map((o) => (o as { guid: string }).guid));
  /** guid → the folder an update moves it to */
  const movedTo = new Map<string, string>();
  /** folder → what the run appends to it, in op order */
  const appended = new Map<string, string[]>();
  for (const o of ops) {
    if ((o.op === "insert" || o.op === "update") && o.parentGuid !== undefined) {
      if (o.op === "update") movedTo.set(o.guid, o.parentGuid);
      const list = appended.get(o.parentGuid) ?? [];
      list.push(o.guid);
      appended.set(o.parentGuid, list);
    }
  }
  const reorders: MirrorOp[] = [];
  for (const [parent, order] of finalOrder) {
    const current = (all.get(parent)?.node.children ?? []).map((c) => c.guid as string);
    // What Places will hold: the children that stay where they are, then what the run appends.
    const staying = current.filter((g) => !removedGuids.has(g) && !movedTo.has(g));
    const expected = [...staying, ...(appended.get(parent) ?? [])];
    const inOrder = new Set(order);
    const anchored = new Map<string | null, string[]>();
    let anchor: string | null = null;
    for (const g of staying) {
      if (inOrder.has(g)) anchor = g;
      else {
        const list = anchored.get(anchor) ?? [];
        list.push(g);
        anchored.set(anchor, list);
      }
    }
    const final = [...(anchored.get(null) ?? [])];
    for (const g of order) final.push(g, ...(anchored.get(g) ?? []));
    if (final.length === expected.length && final.every((g, i) => g === expected[i])) continue;
    reorders.push({ op: "reorder", parentGuid: parent, guids: final });
    const t = orderTable.get(parent);
    if (t) touched.add(t);
  }

  /** What Places holds before the run's writes, which `planTablesMeta` makes on `state`. */
  const before = state?.clone();
  const meta = state && planTablesMeta(state);
  // A paused table's entries know what the run's own writes, and the private changes it took
  // in, left at their URLs.
  // Stryker disable next-line ArrayDeclaration: a stand-in table has no name, so it is never paused
  for (const t of before ? nextTables : []) {
    if (!hold.has(t.name) || !t.meta) continue;
    for (const e of t.entries) {
      if (e.url === undefined) continue;
      const now = (state as MetaState).at(e.url);
      const was = (before as MetaState).at(e.url);
      const m = pausedMeta(e.meta, was, now, (state as MetaState).changedPrivately(e.url));
      if (m) e.meta = m;
      else delete e.meta;
    }
  }
  // A held bookmark's entry says what Places holds for its URL once the run is done, as a
  // placed line's does, so that the merge reads no change in Firefox from it.
  for (const e of state ? heldEntries : []) {
    const was = e.meta?.owned ? { keyword: e.meta.keyword, tags: e.meta.tags } : undefined;
    const m = baseMeta(was, (state as MetaState).at(e.url as string));
    if (m) e.meta = m;
    else delete e.meta;
  }
  // Stryker disable next-line ArrayDeclaration: a stand-in operation names no table
  for (const o of meta?.ops ?? []) if (tableNames.has(o.table)) touched.add(o.table);

  /** The keywords and tags, against what Places holds once `ops` ran. */
  function planTablesMeta(after: MetaState) {
    const own = after.fileKeywords() ?? [];
    const { left, went, removing } = urlsAfter();

    const gone: { table: string; url: string; tags: string[] }[] = [];
    // Stryker disable next-line ArrayDeclaration: no entry of a stand-in table is read
    for (const t of base?.tables ?? []) {
      // Stryker disable next-line ArrayDeclaration: a stand-in entry owns nothing, so it is skipped
      for (const e of t.meta ? t.entries : []) {
        if (!e.meta?.owned || e.url === undefined) continue;
        if (went.get(e.guid) === e.url && !left.has(e.url)) {
          gone.push({ table: t.name, url: e.url, tags: e.meta.tags });
        }
      }
    }
    const vacated = vacatedBy(after);
    const plan = planMeta(
      after,
      placed.map((p) => p.line),
      gone,
      vacated,
      {
        urls: new Set(ownedLines.map((b) => b.url)),
        // Stryker disable next-line ArrayDeclaration: Places' keywords are lower case: no stand-in word is one
        keywords: new Set(ownedLines.flatMap((b) => b.meta.keyword ?? [])),
      },
    );
    // Firefox drops the keywords of a removed bookmark's URL that is left without one. Those
    // are the file's own, of a line the run does not place (a paused table's): any other
    // keyword there holds the removal back.
    for (const url of removing.keys()) if (!left.has(url)) after.dropAll(url);
    for (const { line, entry } of placed) {
      const m = baseMeta(line.meta, after.at(line.url));
      if (m) entry.meta = m;
    }
    return { ...plan, own };
  }

  return {
    ops: [...ops, ...reorders],
    base: baseOf(nextTables),
    ask: null,
    removing,
    touched: tables.map((t) => t.name).filter((n) => touched.has(n)),
    removed,
    skipped,
    links,
    adopt,
    ownKeywords: meta?.own ?? [],
    metaOps: meta?.ops ?? [],
    metaWarnings: [...heldWarnings, ...(meta?.warnings ?? [])],
    adoptMeta: meta?.adopt ?? [],
    outsideMeta: meta?.outside ?? [],
    held: [...new Set([...heldBack, ...heldEntries.map((e) => e.guid)])],
  };
}
