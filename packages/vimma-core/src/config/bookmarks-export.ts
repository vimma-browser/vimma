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
import { MetaState, fitMeta, formatTable, isEmptyMeta, metaKey } from "./bookmarks-meta.ts";
import { tomlLiteral } from "./toml.ts";

import type {
  BaseTable,
  BookmarksOptions,
  FileItem,
  PlacesMeta,
  PlacesNode,
} from "./bookmarks-file.ts";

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
 * (docs/specs/bookmarks-tags-keywords.md Behaviour 18).
 */
export type LeftOut = {
  outside: number;
  data: number;
  unholdable: number;
  deep: number;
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
  } catch {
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

/** Every folder of `tree` by guid, without recursion. */
function foldersOf(tree: PlacesNode) {
  const map = new Map<string, PlacesNode>();
  const stack = [tree];
  while (stack.length) {
    const x = stack.pop()!;
    // Stryker disable next-line LogicalOperator: only resolved folder guids are looked up
    if (x.guid && x.typeCode === TYPE_FOLDER) map.set(x.guid, x);
    for (const c of x.children ?? []) stack.push(c);
  }
  return map;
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
 *   tables (docs/specs/bookmarks-tags-keywords.md Behaviour 18), none without it
 */
export function exportBookmarks({
  places,
  workspaces,
  base = null,
  meta,
}: {
  places: PlacesNode;
  workspaces: readonly { name: string; folder?: string | null }[];
  base?: { tables: BaseTable[] } | null;
  meta?: PlacesMeta | undefined;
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
  const state = meta ? new MetaState(meta) : null;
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
      path: string[];
      into: FileItem[];
      unique: (name: string, kind: string) => string;
      wrote: number;
    }[] = [
      { kids: node.children ?? [], i: 0, path: [], into: top, unique: uniqueNamer(), wrote: 0 },
    ];
    while (walk.length) {
      const w = walk.at(-1)!;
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
      const unique = (name: string) => w.unique(name, kind);
      if (w.path.length + 1 > MAX_BOOKMARK_DEPTH) {
        leftOut.deep += countBookmarks(c);
        // Stryker disable next-line CallExpression: its siblings are too deep as well
        unique(normTitle(c.title));
        continue;
      }
      let url: string | null = null;
      if (kind === "bookmark") {
        // Stryker disable next-line StringLiteral: lineUrl refuses any non-URL, as ""
        const u = lineUrl(c.uri ?? "");
        if ("error" in u) {
          // Stryker disable next-line StringLiteral: no non-URL is data:, as ""
          if (isData(c.uri ?? "")) leftOut.data++;
          else leftOut.unholdable++;
          // The mirror names it as Places holds it, so a written item of its name comes after.
          unique(normTitle(c.title));
          continue;
        }
        url = u.url;
      }
      const name = unique(cleanName(c.title ?? "") || (url !== null ? cleanName(url) : UNTITLED));
      if (c.guid && name !== normTitle(c.title)) renames.push({ guid: c.guid, title: name });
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
        // Stryker disable next-line StringLiteral: sameItems reads only folder or not
        w.into.push({
          kind: "bookmark",
          title: name,
          url,
          line: 0,
          ...(asTable ? { meta: asTable } : {}),
        });
        count++;
      } else {
        const children: FileItem[] = [];
        w.into.push({ kind: "folder", title: name, line: 0, children });
        walk.push({
          // Stryker disable next-line ArrayDeclaration: an untyped child is skipped
          kids: c.children ?? [],
          i: 0,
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

  // Bookmarks outside every exported folder, tags aside (Behaviour 17).
  const stack: PlacesNode[] = [places];
  while (stack.length) {
    const x = stack.pop()!;
    if (x.guid === TAGS_ROOT || (x.guid && used.has(x.guid))) continue;
    if (x.typeCode === TYPE_BOOKMARK) leftOut.outside++;
    for (const c of x.children ?? []) stack.push(c);
  }

  const text = `${out.join("\n")}\n`;
  if (utf8Over(text, MAX_BOOKMARKS_FILE_BYTES)) {
    return {
      ok: false,
      error: `larger than 4 MiB: ${BOOKMARKS_FILE} cannot hold it; nothing written`,
    };
  }
  // The file must read back as exactly what was meant (D10's check, for a whole file).
  const back = parseBookmarksFile(text, { meta: !!meta });
  // Stryker disable next-line LogicalOperator,BlockStatement: the text always reads back
  if (back.errors.length || !sameItems(back.tables, expected)) {
    // Stryker disable next-line ObjectLiteral,BooleanLiteral,StringLiteral: unreachable (above)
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
      // Stryker disable next-line ArrayDeclaration,StringLiteral: only a failed read-back differs
      i.kind === "folder"
        ? ["f", i.title, shape(i.children)]
        : ["b", i.title, i.url, metaKey(i.meta)],
    );
  return (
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
