/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `:bookmarks export` (docs/specs/bookmarks-file.md Behaviour 17, Delivery slice 4), pure: the
 * workspace folders of Places' tree written as a new bookmarks.toml, one table per workspace in
 * the order given, each folder's contents in Places order.
 *
 * Only lines the mirror reads back as the same bookmarks are written: names are cleaned and made
 * unique per folder as the mirror names Places' items (Behaviour 15), URLs go through the file's
 * own check (`data:` and the schemes it refuses are left out and counted), and the text is parsed
 * again and must hold exactly the tables and items meant, or nothing is written. A `javascript:`
 * bookmark is written whatever `bookmarklets` says, because it is the user's own (Behaviour 17);
 * the mirror still adds none from the file while bookmarklets are off (D13).
 *
 * Nothing a private window made or changed is written (Behaviour 12), which the base's `local`
 * list and the host's marks name: privateView below holds the rule.
 */
import { bookmarkKey, cleanName, tableKey } from "./bookmarks-edit.ts";
import {
  BOOKMARKS_FILE,
  MAX_BOOKMARKS_FILE_BYTES,
  MAX_BOOKMARK_DEPTH,
  MAX_BOOKMARK_LINES,
  MAX_BOOKMARK_TITLE,
  lineUrl,
  parseBookmarksFile,
  resolveTableFolders,
  tableNameProblem,
  uniqueNamer,
  utf8Over,
} from "./bookmarks-file.ts";
import {
  fitMeta,
  formatTable,
  isEmptyMeta,
  metaKey,
  normUrl,
  placesState,
} from "./bookmarks-meta.ts";
import { tomlLiteral } from "./toml.ts";

import type {
  BaseTable,
  BookmarksOptions,
  FileItem,
  PlacesMeta,
  PlacesNode,
} from "./bookmarks-file.ts";
import type { FileKeyword, Withheld } from "./bookmarks-meta.ts";

const TYPE_BOOKMARK = 1;
const TYPE_FOLDER = 2;
/** Places' tags root: tags are bookmarks of their own there, never the user's (D16). */
const TAGS_ROOT = "tags________";
/** Half of a UTF-16 pair alone, which neither UTF-8 nor a TOML escape can write. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** The name of a folder Places holds without a title, which the file cannot hold. */
const UNTITLED = "untitled";

/** The comment an exported file starts with. */
export const EXPORT_HEADER = [
  "# Vimma's bookmarks: one [bookmarks.<workspace>] table per workspace, one",
  '# "folder/title" = "URL" line per bookmark. Every URL here goes wherever this file goes.',
].join("\n");

/**
 * What an export leaves out: `outside`, bookmarks outside the exported folders (Behaviour 17);
 * `data`, `data:` bookmarks; `unholdable`, other URLs the file refuses (Behaviour 4); `deep`,
 * bookmarks below the file's 32 folders. `keywords` and `tags`, counted when they are exported:
 * those of written bookmarks that the file's rules refuse
 * (docs/specs/bookmarks-tags-keywords.md Behaviour 18). `private`, when there are any: bookmarks
 * of the exported folders that a private window made or changed, and those inside a folder one
 * made (Behaviour 12).
 */
export type LeftOut = {
  outside: number;
  data: number;
  unholdable: number;
  deep: number;
  private?: number;
  keywords?: number;
  tags?: number;
};

/** A title as the mirror compares it (D5): trimmed, cut to Places' limit. */
// Stryker disable next-line StringLiteral: an untitled item's reserved name is never written
const normTitle = (t: string | undefined) => (t ?? "").trim().slice(0, MAX_BOOKMARK_TITLE);

/** A `data:` URL, by its parsed scheme as the file's check reads it. */
function isData(url: string) {
  try {
    return new URL(url).protocol === "data:";
  } /* Stryker disable next-line BlockStatement: undefined is as false to every caller */ catch {
    return false;
  }
}

/** The bookmarks below `node`, itself included, without recursion. */
function countBookmarks(node: PlacesNode) {
  let n = 0;
  const stack = [node];
  while (stack.length) {
    const x = stack.pop()!;
    if (x.typeCode === TYPE_BOOKMARK) n++;
    for (const c of x.children ?? []) stack.push(c);
  }
  return n;
}

/** `node` and everything below it, without recursion. */
function subtree(node: PlacesNode) {
  // Stryker disable next-line ArrayDeclaration: callers skip an untyped item
  const out: PlacesNode[] = [];
  const stack = [node];
  while (stack.length) {
    const x = stack.pop()!;
    out.push(x);
    for (const c of x.children ?? []) stack.push(c);
  }
  return out;
}

/** Every folder of `tree` by guid, without recursion. */
function foldersOf(tree: PlacesNode) {
  const map = new Map<string, PlacesNode>();
  const stack = [tree];
  while (stack.length) {
    const x = stack.pop()!;
    // Stryker disable next-line LogicalOperator,ConditionalExpression: only resolved folder guids are looked up
    if (x.guid && x.typeCode === TYPE_FOLDER) map.set(x.guid, x);
    for (const c of x.children ?? []) stack.push(c);
  }
  return map;
}

/**
 * The host's marks of what a private window did since the last run (Behaviour 12): the items it
 * made (`added`) and changed (`changed`), those of them a normal window changed since
 * (`normal`), and the bookmarks whose URL it gave or took a keyword or tag (`meta`).
 */
export type ExportMarks = {
  added: Iterable<string>;
  changed: Iterable<string>;
  normal: ReadonlySet<string>;
  meta?: Iterable<string>;
};

/** What an export reads of the base. */
type ExportBase = {
  tables: BaseTable[];
  local?: readonly string[];
  withheld?: Withheld;
  fileKeywords?: readonly FileKeyword[];
};

/** The name, URL and folder a base line gives an item. */
type Line = { name: string; url: string; parent: string; folder: boolean };

/**
 * What an export leaves out or writes otherwise than Places has it, so that nothing a private
 * window made or changed reaches the file (Behaviour 12). The rule:
 *
 * - `leftOut`: an item the base lists as a private window's (`local`) or that a mark says one
 *   made, and an item one changed that no base line knows, each with all it holds. A normal
 *   window's later change to the item ends this, as it does for the mirror; a table's or a
 *   workspace's folder is never one of these, as `:bookmarks forget` lists none;
 * - `lines`: an item a private window changed that a base line knows is written as that line
 *   had it, by name, URL and folder, and so is an item with a line that sits inside a folder
 *   that is left out, wherever it is in Places now. The file then holds what it last agreed on
 *   with Places, and the run of it puts the change back as any run does. An item that is no
 *   longer in its line's folder is written at that folder's end (`moved`), and not where it is.
 *   A changed item whose entry is a held one's has no such line: its URL is where Places has it
 *   (`inPlaces`, docs/specs/bookmarks-tags-keywords.md Design decision 24), and it is left out.
 *   An entry whose URL is not where Places has it is still the line a run that stopped left;
 * - `privately`: the bookmarks whose URL's keyword and tags are the base's alone, as a run
 *   reads them (placesState); an id of `urls` stands for the URL of a line written here.
 */
function privateView(
  places: PlacesNode,
  base: ExportBase | null,
  marks: ExportMarks | undefined,
  tableFolders: ReadonlySet<string>,
) {
  const normal = marks?.normal ?? new Set<string>();
  const ordinary = (g: string) => normal.has(g);
  // Stryker disable next-line ArrayDeclaration: no item has the mutant's name for a guid
  const listed = new Set(base?.local ?? []);
  const local = new Set(
    [...listed, ...(marks?.added ?? [])].filter((g) => !ordinary(g) && !tableFolders.has(g)),
  );
  const changed = new Set([...(marks?.changed ?? [])].filter((g) => !ordinary(g) && !local.has(g)));
  const lines = new Map<string, Line>();
  for (const t of base?.tables ?? []) {
    const folderAt = new Map(
      t.entries.filter((e) => e.kind === "folder").map((e) => [e.path.join("\0"), e.guid]),
    );
    for (const e of t.entries) {
      const parent = e.path.length === 1 ? t.folder : folderAt.get(e.path.slice(0, -1).join("\0"));
      if (parent === undefined || lines.has(e.guid)) continue;
      // A held item's entry has the URL where Places has it (`inPlaces`), which may be what the
      // private window gave it: that is no line the file agreed on, so the item is left out. A
      // merge's entry for a run that stopped keeps the line's URL, also where only the name or
      // folder in Places differs, and is written as that line.
      if (e.inPlaces?.held && e.url === e.inPlaces.url && changed.has(e.guid)) continue;
      const folder = e.kind === "folder";
      // Stryker disable next-line StringLiteral: a folder line's URL is never read; a bookmark entry has one
      lines.set(e.guid, { name: e.path.at(-1)!, url: folder ? "" : (e.url ?? ""), parent, folder });
    }
  }
  /** Whether `node` is the kind of item its line is of. */
  const lineOf = (node: PlacesNode) => {
    const was = node.guid ? lines.get(node.guid) : undefined;
    return was && was.folder === (node.typeCode === TYPE_FOLDER) ? was : undefined;
  };
  const leftOut = (node: PlacesNode) =>
    !!node.guid && (local.has(node.guid) || (changed.has(node.guid) && !lineOf(node)));

  const moved = new Map<string, PlacesNode[]>();
  const movedGuids = new Set<string>();
  const urls = new Map<string, string>();
  const privately = new Set<string>([...changed, ...(marks?.meta ?? [])]);
  /** Places' items in its order; `out`: inside a folder that is left out. */
  const stack: { node: PlacesNode; parent: string | undefined; out: boolean; fresh: boolean }[] = [
    { node: places, parent: undefined, out: false, fresh: false },
  ];
  while (stack.length) {
    const { node, parent, out, fresh } = stack.pop()!;
    const g = node.guid;
    let inside = out;
    // What is in a folder a private window made since the last run is as new as the folder.
    let made = fresh || (!!g && local.has(g) && !listed.has(g));
    if (g && made) privately.add(g);
    if (g && tableFolders.has(g)) {
      // A table's folder is walked as its table, whatever holds it.
      inside = false;
      made = false;
    } else if (g) {
      const was = local.has(g) ? undefined : lineOf(node);
      if (was && (out || (changed.has(g) && parent !== was.parent))) {
        const at = moved.get(was.parent);
        if (at) at.push(node);
        else moved.set(was.parent, [node]);
        movedGuids.add(g);
        inside = false;
      } else if (leftOut(node)) {
        inside = true;
      }
      if (was && !was.folder && (movedGuids.has(g) || changed.has(g))) {
        const id = `\0${g}`;
        urls.set(id, was.url);
        privately.add(id);
      }
    }
    const kids = node.children ?? [];
    for (let i = kids.length - 1; i >= 0; i--) {
      stack.push({ node: kids[i]!, parent: g, out: inside, fresh: made });
    }
  }
  return {
    leftOut,
    /** The line to write `node` by, when it is not written as Places has it. */
    line: (node: PlacesNode, isMoved: boolean) =>
      isMoved || (!!node.guid && changed.has(node.guid)) ? lineOf(node) : undefined,
    moved,
    isMoved: (node: PlacesNode) => !!node.guid && movedGuids.has(node.guid),
    privately,
    urls,
  };
}

/**
 * Writes the workspaces' folders of Places' tree `places` as a new bookmarks.toml.
 * `renames` lists the items whose name in the file is not their title in Places (an empty title,
 * hidden characters, a second item of one name), so that Places can take the written name and
 * the mirror's first run finds both sides alike (Behaviour 15).
 * @param input
 *   `places`: the whole tree (promiseBookmarksTree("")); `workspaces`: each workspace's name and
 *   linked folder, in the order the picker lists them; `base`: the mirror's, whose tables are
 *   written after the workspaces' (a table `export!` dropped would be a removed table). Each
 *   table's folder is the one the mirror's first load takes (D6, resolveTableFolders), so the
 *   file holds what that load then mirrors; a name the file refuses, a name given twice and a
 *   table without a folder are skipped; `meta`: Places' keywords and tags, written as inline
 *   tables (docs/specs/bookmarks-tags-keywords.md Behaviour 18), none without it; `marks`: what
 *   a private window did since the last run, which with the base's `local` list and what the
 *   base withholds is never written (privateView)
 */
export function exportBookmarks({
  places,
  workspaces,
  base = null,
  meta,
  marks,
}: {
  places: PlacesNode;
  workspaces: readonly { name: string; folder?: string | null }[];
  base?: ExportBase | null;
  meta?: PlacesMeta | undefined;
  marks?: ExportMarks | undefined;
}):
  | {
      ok: true;
      text: string;
      bookmarks: number;
      tables: { name: string; bookmarks: number }[];
      leftOut: LeftOut;
      renames: { guid: string; title: string }[];
    }
  | { ok: false; error: string } {
  const folders = foldersOf(places);
  const wanted = [...workspaces.map((w) => w.name), ...(base?.tables ?? []).map((t) => t.name)];
  const resolved = resolveTableFolders({
    places,
    names: wanted.filter((n) => !tableNameProblem(n) && !LONE_SURROGATE.test(n)),
    workspaces,
    base,
  });
  const leftOut: LeftOut = { outside: 0, data: 0, unholdable: 0, deep: 0 };
  const view = privateView(
    places,
    base,
    marks,
    new Set([
      ...[...resolved.values()].flatMap((f) => f ?? []),
      // Stryker disable next-line ArrayDeclaration: the mutant's table has no folder, and undefined is no guid
      ...(base?.tables ?? []).map((t) => t.folder),
      // Stryker disable next-line ArrayDeclaration: a stand-in string is no folder's guid
      ...workspaces.flatMap((w) => w.folder ?? []),
    ]),
  );
  let state = null;
  if (meta) {
    const byGuid = new Map<string, PlacesNode>();
    const every = [places];
    while (every.length) {
      const x = every.pop()!;
      if (x.guid) byGuid.set(x.guid, x);
      for (const c of x.children ?? []) every.push(c);
    }
    // Places' keywords and tags as a run reads them: without what the base withholds and what
    // a private window gave since (docs/specs/bookmarks-tags-keywords.md, Behaviour 16).
    state = placesState(
      meta,
      base,
      (id) => {
        const n = byGuid.get(id);
        return view.urls.get(id) ?? (n?.typeCode === TYPE_BOOKMARK ? normUrl(n.uri) : undefined);
      },
      view.privately,
      [],
    );
  }
  /** The items of the exported folders that were left out as a private window's. */
  // Stryker disable next-line ArrayDeclaration: the count skips an untyped item
  const withheld: PlacesNode[] = [];
  /** The bookmarks written, or counted as left out for what they are. */
  const handled = new Set<PlacesNode>();
  const refused = { keywords: 0, tags: 0 };
  const renames: { guid: string; title: string }[] = [];
  const written: { name: string; bookmarks: number }[] = [];
  const expected: { name: string; children: FileItem[] }[] = [];
  const out: string[] = [EXPORT_HEADER];
  const names = new Set<string>();
  const used = new Set<string>();
  let budget = MAX_BOOKMARK_LINES;
  let total = 0;

  for (const [name, folder] of resolved) {
    const node = folder ? folders.get(folder) : undefined;
    // Stryker disable next-line LogicalOperator: a resolved folder is a folder of the tree, so node is missing exactly when folder is
    if (!folder || !node || names.has(name)) continue;
    const t = { name, folder };
    // Stryker disable next-line CallExpression: resolveTableFolders' map holds each name once
    names.add(name);
    used.add(folder);
    const top: FileItem[] = [];
    const lines: string[] = [];
    let count = 0;
    /** The folders being walked, depth first, so each folder's lines follow its place (D3). */
    const walk: {
      kids: readonly PlacesNode[];
      i: number;
      /** How many of `kids` are Places' own; -1 until the moved ones are added after them. */
      own: number;
      id: string | undefined;
      path: string[];
      into: FileItem[];
      unique: (name: string, kind: string) => string;
      wrote: number;
    }[] = [
      {
        // Stryker disable next-line ArrayDeclaration: an untyped child is skipped
        kids: node.children ?? [],
        i: 0,
        own: -1,
        id: folder,
        path: [],
        into: top,
        unique: uniqueNamer(),
        wrote: 0,
      },
    ];
    /** The folders walked for this table: Places has each once, but a moved one comes by its line. */
    const walked = new Set<string>([folder]);
    while (walk.length) {
      const w = walk.at(-1)!;
      if (w.i >= w.kids.length && w.own < 0) {
        w.own = w.kids.length;
        // Stryker disable next-line ArrayDeclaration: an untyped child is skipped
        const more = (w.id && view.moved.get(w.id)) || [];
        if (more.length) w.kids = [...w.kids, ...more];
      }
      const byLine = w.own >= 0 && w.i >= w.own;
      const c = w.kids[w.i++];
      if (!c) {
        walk.pop();
        // A folder (not the table) with nothing written keeps an empty folder's line (decision 4).
        if (w.path.length && !w.wrote) lines.push(`${bookmarkKey(w.path, true)} = ""`);
        continue;
      }
      const kind =
        c.typeCode === TYPE_FOLDER ? "folder" : c.typeCode === TYPE_BOOKMARK ? "bookmark" : null;
      if (!kind) continue; // a separator (D16)
      // Written in its line's folder, not here.
      if (!byLine && view.isMoved(c)) {
        withheld.push(c);
        continue;
      }
      // Left out without taking a name: a written item never shows that one of its name exists.
      if (!byLine && view.leftOut(c)) {
        withheld.push(c);
        continue;
      }
      // A bookmark comes once a table, by Places' order or, when moved, by its line (isMoved),
      // and so does a folder; the table's own folder, already in walked, is the one that can come
      // again, inside a folder written by its line.
      // Stryker disable next-line LogicalOperator: a bookmark in walked is never looked up again
      if (kind === "folder" && c.guid) {
        if (walked.has(c.guid)) continue;
        // Stryker disable next-line CallExpression: no folder but the table's comes twice
        walked.add(c.guid);
      }
      const was = view.line(c, byLine);
      const unique = (name: string) => w.unique(name, kind);
      if (w.path.length + 1 > MAX_BOOKMARK_DEPTH) {
        leftOut.deep += countBookmarks(c);
        for (const x of subtree(c)) handled.add(x);
        // Stryker disable next-line CallExpression: its siblings are too deep as well
        unique(normTitle(c.title));
        continue;
      }
      let url: string | null = null;
      if (kind === "bookmark") {
        // Stryker disable next-line StringLiteral: lineUrl refuses any non-URL, as ""
        const u = lineUrl(was ? was.url : (c.uri ?? ""));
        if ("error" in u) {
          if (was) {
            withheld.push(c);
            continue;
          }
          handled.add(c);
          // Stryker disable next-line StringLiteral: no non-URL is data:, as ""
          if (isData(c.uri ?? "")) leftOut.data++;
          else leftOut.unholdable++;
          // The mirror names it as Places holds it, so a written item of its name comes after.
          unique(normTitle(c.title));
          continue;
        }
        url = u.url;
      }
      const title = was ? was.name : (c.title ?? "");
      const name = unique(cleanName(title) || (url !== null ? cleanName(url) : UNTITLED));
      // An item written by its line keeps its title in Places: the run of the new file puts a
      // private window's change back (Behaviour 12), and renames what a line renamed.
      if (!was && c.guid && name !== normTitle(c.title))
        renames.push({ guid: c.guid, title: name });
      if (--budget < 0) {
        return {
          ok: false,
          error: `more than ${MAX_BOOKMARK_LINES} bookmarks and folders: ${BOOKMARKS_FILE} cannot hold them; nothing written`,
        };
      }
      // Stryker disable next-line UpdateOperator: wrote is read only as zero or not
      w.wrote++;
      const path = [...w.path, name];
      if (url !== null) {
        const own = state && fitMeta(state.at(url));
        const asTable = own && !isEmptyMeta(own) ? own : undefined;
        const more = state?.refusedAt(url);
        refused.keywords += more?.keywords ?? 0;
        refused.tags += more?.tags ?? 0;
        const value = asTable ? formatTable(url, asTable) : tomlLiteral(url);
        lines.push(`${bookmarkKey(path, false)} = ${value}`);
        w.into.push({
          // Stryker disable next-line StringLiteral: sameItems reads only folder or not
          kind: "bookmark",
          title: name,
          url,
          line: 0,
          ...(asTable ? { meta: asTable } : {}),
        });
        handled.add(c);
        count++;
      } else {
        const children: FileItem[] = [];
        w.into.push({ kind: "folder", title: name, line: 0, children });
        walk.push({
          // Stryker disable next-line ArrayDeclaration: an untyped child is skipped
          kids: c.children ?? [],
          i: 0,
          own: -1,
          id: c.guid,
          path,
          into: children,
          unique: uniqueNamer(),
          wrote: 0,
        });
      }
    }
    expected.push({ name: t.name, children: top });
    written.push({ name: t.name, bookmarks: count });
    total += count;
    out.push("", `[bookmarks.${tableKey(t.name)}]`, ...lines);
  }

  // Bookmarks outside every exported folder, tags aside (Behaviour 17); one written by its line
  // is not one of them.
  const stack: PlacesNode[] = [places];
  while (stack.length) {
    const x = stack.pop()!;
    if (x.guid === TAGS_ROOT || (x.guid && used.has(x.guid))) continue;
    if (x.typeCode === TYPE_BOOKMARK && !handled.has(x)) leftOut.outside++;
    for (const c of x.children ?? []) stack.push(c);
  }
  // What the exported folders hold that was left out as a private window's: not what another
  // walk wrote (a table's folder inside, an item written by its line).
  let hidden = 0;
  for (const root of withheld) {
    for (const x of subtree(root)) {
      if (x.typeCode !== TYPE_BOOKMARK || handled.has(x)) continue;
      handled.add(x);
      hidden++;
    }
  }
  if (hidden) leftOut.private = hidden;

  const text = `${out.join("\n")}\n`;
  if (utf8Over(text, MAX_BOOKMARKS_FILE_BYTES)) {
    return {
      ok: false,
      error: `larger than 4 MiB: ${BOOKMARKS_FILE} cannot hold it; nothing written`,
    };
  }
  // The file must read back as exactly what was meant (D10's check, for a whole file).
  const back = parseBookmarksFile(text, { meta: !!meta });
  // Stryker disable next-line LogicalOperator: every error the reader can give an export's text drops a line or a table, since one URL's lines share one meta and one keyword has one URL
  if (back.errors.length || !sameItems(back.tables, expected)) {
    return { ok: false, error: `${BOOKMARKS_FILE} export did not read back; nothing written` };
  }
  if (state) Object.assign(leftOut, refused);
  return { ok: true, text, bookmarks: total, tables: written, leftOut, renames };
}

/** Whether parsed tables hold exactly the expected tables and items, in order. */
function sameItems(
  a: readonly { name: string; children: readonly FileItem[] }[],
  b: readonly { name: string; children: readonly FileItem[] }[],
) {
  // Stryker disable next-line ArrowFunction: only a failed read-back differs
  const shape = (items: readonly FileItem[]): unknown[] =>
    // Stryker disable next-line ArrowFunction: only a failed read-back differs
    items.map((i) =>
      // Stryker disable next-line StringLiteral,ConditionalExpression: only a failed read-back differs
      i.kind === "folder"
        ? // Stryker disable next-line ArrayDeclaration,StringLiteral: only a failed read-back differs
          ["f", i.title, shape(i.children)]
        : // Stryker disable next-line ArrayDeclaration,StringLiteral: only a failed read-back differs
          ["b", i.title, i.url, metaKey(i.meta)],
    );
  return (
    // Stryker disable next-line ConditionalExpression: only a failed read-back differs
    JSON.stringify(a.map((t) => [t.name, shape(t.children)])) ===
    JSON.stringify(b.map((t) => [t.name, shape(t.children)]))
  );
}

/**
 * What an existing bookmarks.toml holds, as the refusal and the question of `:bookmarks export`
 * say it (`12 bookmarks in "work", "home"`), so that the user knows what `!` replaces.
 */
export function describeBookmarksFile(text: string, options: BookmarksOptions = {}) {
  const r = parseBookmarksFile(text, options);
  const [first] = r.errors;
  if (first) {
    const at = first.line ? `line ${first.line}: ` : "";
    return `a file that does not read (${at}${first.message})`;
  }
  if (!r.tables.length) return "no bookmarks";
  let n = 0;
  const stack: FileItem[] = r.tables.flatMap((t) => t.children);
  while (stack.length) {
    const i = stack.pop()!;
    if (i.kind === "bookmark") n++;
    else stack.push(...i.children);
  }
  const shown = r.tables.slice(0, 3).map((t) => JSON.stringify(t.name));
  const more = r.tables.length > 3 ? ` and ${r.tables.length - 3} more` : "";
  return `${n} bookmark${n === 1 ? "" : "s"} in ${shown.join(", ")}${more}`;
}
