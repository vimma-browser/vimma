/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * bookmarks.toml's write-back (docs/specs/bookmarks-file.md, Delivery slice 2), pure: the line
 * writer `editBookmarkLines` (D10), the edits Vimma's keys make through it (`editBookmarks`,
 * Behaviour 10 and 15), the base kept in step with an edit (D4), the put-back loop guard (open
 * question 2) and the queue every edit and apply runs in (D11).
 *
 * The line writer keeps every byte it does not change: other lines, comments on their own lines,
 * blank lines and line ends. After each edit the text is read again and must hold exactly the
 * tables and lines the edit meant, in that order, with every other key of the file unchanged;
 * else the edit is refused and nothing is written. `editBookmarks` then reads the result as the
 * mirror would and refuses it on any error, so that Vimma never writes a file it would not read
 * (a `data:` URL, a scheme the file refuses, a bookmarklet the settings do not allow, a file over
 * a limit).
 */
import {
  BOOKMARKS_FILE,
  HIDDEN,
  MAX_BOOKMARK_DEPTH,
  MAX_BOOKMARK_TITLE,
  formatBookmarksFileError,
  isBookmarklet,
  isTable,
  lineUrl,
  readBookmarks,
  readLineTable,
  splitPath,
  tableNameProblem,
} from "./bookmarks-file.ts";
import { formatTable, isEmptyMeta, metaKey } from "./bookmarks-meta.ts";
import {
  parseToml,
  locateKeys,
  multilineEnd,
  sameTomlValue,
  tomlLiteral,
  valueEnd,
} from "./toml.ts";

import type { AdoptedMeta } from "./bookmarks-meta.ts";
import type {
  AdoptItem,
  Base,
  BaseEntry,
  BookmarkMeta,
  BookmarksOptions,
  BookmarksSource,
} from "./bookmarks-file.ts";
import type { BookmarkletsSetting } from "../ui/bookmarks.ts";

/**
 * One line of a table, as the file holds it: `line` its first line, `end` its last (a value in
 * a multi-line string spans several), the path's names, whether it is an empty folder's line.
 * `value` is the URL as written; a line that is an inline table has its keyword and tags in `meta`
 * and its whole value as written in `raw`.
 */
export type ScanLine = {
  line: number;
  end: number;
  names: string[];
  folder: boolean;
  value: string;
  meta?: BookmarkMeta;
  raw?: string;
};
export type ScanTable = { name: string; header: number; lines: ScanLine[] };

/**
 * A line the writer adds or a key it sets: the path's names, and whether it is a folder's line;
 * `keep`, the line (of the text as given) whose trailing comment it carries, for a moved line;
 * `id`, a name later operations give as `after` to place lines after this one. With `meta` the
 * line is an inline table, written as `raw` when it is a moved line's (the bytes it had).
 */
export type NewLine = {
  names: string[];
  folder: boolean;
  value: string;
  meta?: BookmarkMeta;
  raw?: string;
  keep?: number;
  id?: string;
};

/**
 * The line writer's operations (D10). `line` is a line number of the text as given; `after` is
 * one too, or the `id` of a line added earlier, or 0 for the table's start (before its first
 * line); without it, lines go after the table's last line.
 */
export type LineOp =
  | { op: "add"; table: string; after?: number | string; lines: NewLine[] }
  | { op: "remove"; line: number }
  | {
      op: "replace";
      line: number;
      names?: string[];
      folder?: boolean;
      value?: string;
      meta?: BookmarkMeta | null;
      raw?: string;
      keep?: number;
      bare?: boolean;
    }
  | { op: "move"; line: number; table: string; after?: number | string }
  | { op: "addTable"; name: string }
  | { op: "renameTable"; from: string; to: string }
  | { op: "removeTable"; name: string };

/** A Places item to write into the file (a bookmark, or a folder with its children). */
export type TreeNode = { guid?: string; title: string; url?: string; children?: TreeNode[] };

/** What Vimma's keys ask of the file, by table and path. */
export type BookmarkChange =
  | { op: "add"; table: string; folders: string[]; title: string | null; url: string | null }
  | {
      op: "move";
      table: string;
      kind: "bookmark" | "folder";
      path: string[];
      toTable: string;
      toFolders: string[];
      toTitle: string;
    }
  | { op: "remove"; table: string; kind: "bookmark" | "folder"; path: string[] }
  | { op: "renameTable"; from: string; to: string }
  | { op: "mergeTable"; from: string; to: string }
  | { op: "removeTable"; name: string }
  | { op: "addTree"; table: string; folders: string[]; node: TreeNode }
  | { op: "addTrees"; table: string; folders: string[]; nodes: TreeNode[] }
  | { op: "append"; table: string; items: AdoptItem[] }
  | { op: "setMeta"; table: string; items: AdoptedMeta[] };

/** A move of an item (and, for a folder, everything in it) to a new path, maybe in another table. */
export type PathMove = {
  table: string;
  kind: "bookmark" | "folder";
  from: string[];
  toTable: string;
  to: string[];
};

const BARE = /^[A-Za-z0-9_-]+$/;

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

const samePath = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((s, i) => s === b[i]);

const startsWith = (names: readonly string[], prefix: readonly string[]) =>
  names.length >= prefix.length && prefix.every((s, i) => s === names[i]);

/** A path as an error shows it. */
const shown = (names: readonly string[]) => JSON.stringify(names.join("/"));

/**
 * A path as a TOML key (D3): always a quoted basic string, `/` in a name as `\/` and `\` as
 * `\\` (quick add's escapes), a folder's with a trailing `/`; then TOML's own escapes, DEL
 * included.
 */
export function bookmarkKey(names: readonly string[], folder: boolean) {
  const text = names.map((n) => n.replace(/[\\/]/g, (c) => `\\${c}`)).join("/");
  return tomlLiteral(folder ? `${text}/` : text);
}

/** A table's name as its header writes it: bare when it can be, else quoted. */
export const tableKey = (name: string) => (BARE.test(name) ? name : tomlLiteral(name));

/**
 * Where a key that starts at `row[i]` ends, or -1: a basic or literal string, or a bare key.
 * A dotted key is not one: its table is not a header of its own.
 */
export function keyEnd(row: string, i: number) {
  let k = i;
  if (row[k] === '"') {
    for (k++; k < row.length; k++) {
      if (row[k] === "\\") k++;
      else if (row[k] === '"') break;
    }
    if (k >= row.length) return -1;
    k++;
  } else if (row[k] === "'") {
    k = row.indexOf("'", k + 1);
    if (k < 0) return -1;
    k++;
  } else {
    while (k < row.length && /[A-Za-z0-9_-]/.test(row[k]!)) k++;
    if (k === i) return -1;
  }
  let j = k;
  while (row[j] === " " || row[j] === "\t") j++;
  return row[j] === "=" ? k : -1;
}

/** Where the value of the `key = value` line `row` starts, or -1. */
export function valueStart(row: string) {
  const ks = row.length - row.trimStart().length;
  const ke = keyEnd(row, ks);
  if (ke < 0) return -1;
  let j = ke;
  while (row[j] === " " || row[j] === "\t") j++;
  j++; // the `=`
  while (row[j] === " " || row[j] === "\t") j++;
  return j;
}

/** The names of a `[a.b."c"]` header line and where it ends, or null. */
export function readHeader(row: string): { names: string[]; start: number; end: number } | null {
  const start = row.length - row.trimStart().length;
  // Stryker disable next-line ArithmeticOperator: row[start - 1] is a space or nothing, never "["
  if (row[start] !== "[" || row[start + 1] === "[") return null;
  const names: string[] = [];
  let k = start + 1;
  for (;;) {
    while (row[k] === " " || row[k] === "\t") k++;
    if (row[k] === '"') {
      let j = k + 1;
      for (; j < row.length && row[j] !== '"'; j++) if (row[j] === "\\") j++;
      if (j >= row.length) return null;
      let name: unknown;
      try {
        name = JSON.parse(row.slice(k, j + 1));
      } catch {
        return null; // TOML escapes JSON lacks (\e, \U): not a header this writer rewrites
      }
      names.push(name as string);
      k = j + 1;
    } else if (row[k] === "'") {
      const j = row.indexOf("'", k + 1);
      if (j < 0) return null;
      names.push(row.slice(k + 1, j));
      k = j + 1;
    } else {
      const j = k;
      while (k < row.length && /[A-Za-z0-9_-]/.test(row[k]!)) k++;
      if (k === j) return null;
      names.push(row.slice(j, k));
    }
    while (row[k] === " " || row[k] === "\t") k++;
    if (row[k] === ".") k++;
    else if (row[k] === "]") return { names, start, end: k + 1 };
    else return null;
  }
}

/** Where the value of an inline-table line `row` (all its rows) is, and its `url`'s. */
function tableSpans(row: string) {
  const spans = new Map<string, { start: number; end: number }>();
  locateKeys(row, spans);
  const [value] = [...spans].filter(([path]) => (JSON.parse(path) as string[]).length === 1);
  const url = value && spans.get(JSON.stringify([...(JSON.parse(value[0]) as string[]), "url"]));
  return value && url ? { value: value[1], url } : null;
}

/**
 * The bookmarks tables of `text` (bookmarks.toml, or config.toml's inline tables) line by line,
 * or why the line writer cannot edit them: the text does not parse, a table is not a header
 * line of its own, or a line is not a plain `"path" = "url"` line (or, with `meta`, one whose
 * value is an inline table).
 */
export function scanBookmarkLines(
  text: string,
  { meta = false }: BookmarksOptions = {},
): { tables: ScanTable[]; value: Record<string, unknown> } | { error: string } {
  const parsed = parseToml(text, { integersAsBigInt: true });
  if (!parsed.ok) return { error: `line ${parsed.error.line}: ${parsed.error.message}` };
  const rows = text.split("\n");
  const starts = [0];
  for (const row of rows) starts.push(starts[starts.length - 1]! + row.length + 1);
  const spans = meta ? new Map<string, { start: number; end: number }>() : undefined;
  const lineOf = locateKeys(text, spans);
  const tables: ScanTable[] = [];
  const section = parsed.value.bookmarks;
  if (isTable(section)) {
    for (const [name, raw] of Object.entries(section)) {
      if (!isTable(raw)) continue; // a setting of config.toml
      const header = lineOf(["bookmarks", name]) ?? 0;
      // Stryker disable next-line StringLiteral: a stand-in row is no header either
      const h = readHeader(rows[header - 1] ?? "");
      if (!h || !samePath(h.names, ["bookmarks", name])) {
        return {
          error: `line ${header}: [bookmarks.${name.slice(0, 80)}] is not a table header of its own; write-back edits only those`,
        };
      }
      const lines: ScanLine[] = [];
      for (const [key, value] of Object.entries(raw)) {
        const at = lineOf(["bookmarks", name, key]) ?? 0;
        // Stryker disable next-line StringLiteral: a stand-in row is no key line either
        const row = rows[at - 1] ?? "";
        const table = meta && isTable(value) ? value : null;
        const vs = (typeof value === "string" || table) && at > header ? valueStart(row) : -1;
        const path = splitPath(key, MAX_BOOKMARK_DEPTH);
        if (vs < 0 || !path) return { error: `line ${at}: not a "path" = "URL" line` };
        let end = at;
        if (table) {
          // Stryker disable next-line OptionalChaining: spans exist whenever a table value is read
          const span = spans?.get(JSON.stringify(["bookmarks", name, key]));
          const read = readLineTable(table);
          if ("error" in read) return { error: `line ${at}: ${read.error}` };
          if (!span || path.leaf === null) {
            return { error: `line ${at}: not a "path" = "URL" line` };
          }
          const raw = text.slice(span.start, span.end);
          end += raw.split("\n").length - 1;
          lines.push({
            line: at,
            end,
            names: [...path.names, path.leaf],
            folder: false,
            value: read.url,
            meta: read.meta,
            raw,
          });
          continue;
        }
        if (row.startsWith('"""', vs) || row.startsWith("'''", vs)) {
          // The parser's own scan of the string: `\"""` in a basic string closes nothing.
          const from = starts[at - 1]! + vs;
          end += text.slice(from, multilineEnd(text, from)).split("\n").length - 1;
        }
        lines.push({
          line: at,
          end,
          names: path.leaf === null ? path.names : [...path.names, path.leaf],
          folder: path.leaf === null,
          value: value as string,
        });
      }
      lines.sort((a, b) => a.line - b.line);
      tables.push({ name, header, lines });
    }
  }
  tables.sort((a, b) => a.header - b.header);
  return { tables, value: parsed.value };
}

/**
 * A parsed document without its bookmarks tables: what an edit must leave alone. A `bookmarks`
 * table left empty counts as none, since removing the last table leaves no `bookmarks` key.
 */
// Stryker disable next-line BlockStatement: only a refusal that is never reached reads it
function rest(value: Record<string, unknown>) {
  // Stryker disable next-line ObjectLiteral: only a refusal that is never reached reads it
  const out = { ...value };
  if (isTable(out.bookmarks)) {
    // Stryker disable next-line ArrowFunction: only a refusal that is never reached reads it
    const settings = Object.entries(out.bookmarks).filter(([, v]) => !isTable(v));
    if (settings.length) out.bookmarks = Object.fromEntries(settings);
    else delete out.bookmarks;
  }
  return out;
}

/** What a line means, whatever its spelling: its path, its URL, and its keyword and tags. */
const meaningOf = ({ names, folder, value, meta }: NewLine | ScanLine): NewLine => ({
  names,
  folder,
  value,
  ...(meta ? { meta } : {}),
});

/** A line as the writer compares what it meant with what reads back. */
const modelOf = (l: NewLine | ScanLine) => [l.names, l.folder, l.value, metaKey(l.meta)];

/**
 * Edits the bookmarks tables of `text` line by line (D10): every other line, comment and blank
 * line stays byte for byte, line ends are kept (CRLF too), keys are written as quoted basic
 * strings. A removed line takes its trailing comment with it; comments on their own lines stay
 * where they are, a removed table's too. The result is read again and must hold exactly the
 * tables and lines the operations meant, in order, and every other key unchanged; else nothing
 * is edited.
 */
export function editBookmarkLines(
  text: string,
  ops: readonly LineOp[],
  { meta = false }: BookmarksOptions = {},
): { ok: true; text: string } | { ok: false; error: string } {
  const before = scanBookmarkLines(text, { meta });
  if ("error" in before) return fail(before.error);
  const cr = text.includes("\r\n") ? "\r" : "";
  const rows = text.split("\n");

  /**
   * The text as records in a linked list, so that each operation finds its line and splices it
   * in constant time (a merge may move thousands of lines in one edit): a header, an entry (all
   * the rows of one line's value) or any other row. `ref` names an entry: its line number, or a
   * new one's own id.
   */
  type Rec = {
    text: string;
    kind: "header" | "entry" | "other";
    table?: string;
    ref?: number | string;
    prev: Rec | null;
    next: Rec | null;
    gone?: boolean;
  };
  const headers = new Map<number, string>(before.tables.map((t) => [t.header, t.name]));
  const entries = new Map<number, { table: string; end: number; inline: boolean }>();
  for (const t of before.tables) {
    for (const l of t.lines) {
      entries.set(l.line, { table: t.name, end: l.end, inline: !!l.meta });
    }
  }
  /** The list's start, never written. */
  // Stryker disable next-line StringLiteral: never written, and its kind is read only past it
  const head: Rec = { text: "", kind: "other", prev: null, next: null };
  let tail = head;
  const insertAfter = (anchor: Rec, rec: Rec) => {
    rec.prev = anchor;
    rec.next = anchor.next;
    if (anchor.next) anchor.next.prev = rec;
    anchor.next = rec;
    if (tail === anchor) tail = rec;
    rec.gone = false;
  };
  const unlink = (rec: Rec) => {
    if (rec.prev) rec.prev.next = rec.next;
    if (rec.next) rec.next.prev = rec.prev;
    if (tail === rec) tail = rec.prev!;
    rec.prev = rec.next = null;
    rec.gone = true;
  };
  /** each entry by its ref */
  const recOf = new Map<number | string, Rec>();
  /** each entry's line as the edit means it */
  const lineOf = new Map<number | string, NewLine>();
  /** each table's header */
  const headerOf = new Map<string, Rec>();
  for (const t of before.tables) {
    for (const l of t.lines) {
      lineOf.set(l.line, meaningOf(l));
    }
  }
  for (let n = 1; n <= rows.length;) {
    const h = headers.get(n);
    const e = entries.get(n);
    let rec: Rec;
    if (h !== undefined) {
      rec = {
        text: rows[n - 1]!,
        kind: "header",
        table: h,
        prev: null,
        next: null,
      };
      headerOf.set(h, rec);
      n++;
    } else if (e) {
      rec = {
        text: rows.slice(n - 1, e.end).join("\n"),
        kind: "entry",
        table: e.table,
        ref: n,
        prev: null,
        next: null,
      };
      recOf.set(n, rec);
      n = e.end + 1;
    } else {
      rec = { text: rows[n - 1]!, kind: "other", prev: null, next: null };
      n++;
    }
    insertAfter(tail, rec);
  }

  let made = 0;
  /**
   * The record after which lines go in `table`: after line `after`; at 0, before the table's
   * first line (and the comment lines right above it, which belong to it); else after the table's
   * last line (or its header).
   */
  const insertAt = (table: string, after: number | string | undefined): Rec | null => {
    const h = headerOf.get(table);
    if (!h) return null;
    if (after === 0) {
      let first: Rec | null = null;
      // Stryker disable next-line StringLiteral: a table's lines all sit before the next header
      for (let x = h.next; x && x.kind !== "header"; x = x.next) {
        // Stryker disable next-line LogicalOperator: every entry there is this table's
        if (x.kind === "entry" && x.table === table) {
          first = x;
          break;
        }
      }
      if (!first) return h;
      let a = first.prev!;
      while (a !== h && a.text.trim() !== "") a = a.prev!;
      return a;
    }
    if (after !== undefined) {
      const r = recOf.get(after);
      return r && !r.gone && r.table === table ? r : null;
    }
    let r = h;
    // Stryker disable next-line StringLiteral: a table's lines all sit before the next header
    for (let x = h.next; x && x.kind !== "header"; x = x.next) {
      // Stryker disable next-line LogicalOperator: every entry there is this table's
      if (x.kind === "entry" && x.table === table) r = x;
    }
    return r;
  };
  /** The trailing text (spaces and a comment) after line `n`'s one-line value, without its CR. */
  const tailOf = (n: number) => {
    const entry = entries.get(n);
    if (entry?.inline) {
      const all = rows.slice(n - 1, entry.end).join("\n");
      // Stryker disable next-line Regex: TOML allows no lone CR, so a CR ends its row
      return all.slice(tableSpans(all)!.value.end).replace(/\r$/, "");
    }
    // Stryker disable next-line StringLiteral: a stand-in row is no key line either
    const row = rows[n - 1] ?? "";
    const vs = valueStart(row);
    const stop = vs < 0 ? -1 : valueEnd(row, vs);
    // Stryker disable next-line Regex: TOML allows no lone CR, so a CR ends its row
    return stop < 0 ? "" : row.slice(stop).replace(/\r$/, "");
  };
  const valueText = (l: Pick<NewLine, "value" | "raw"> & { meta?: BookmarkMeta | null }) =>
    l.meta ? (l.raw ?? formatTable(l.value, l.meta)) : tomlLiteral(l.value);
  const lineText = (l: NewLine) =>
    `${bookmarkKey(l.names, l.folder)} = ${valueText(l)}${l.keep ? tailOf(l.keep) : ""}${cr}`;
  // Without a line break at its end, the file's last row gets one when a line goes after it.
  const lastRow = text.endsWith("\n") ? null : tail;

  for (const op of ops) {
    if (op.op === "add") {
      let at = insertAt(op.table, op.after);
      if (!at) return fail(`no place for the new lines in [bookmarks.${op.table}]`);
      for (const l of op.lines) {
        // Stryker disable next-line UpdateOperator: a caller gives every new line an id, or none
        const ref = l.id ?? `new${++made}`;
        const rec: Rec = {
          text: lineText(l),
          kind: "entry",
          table: op.table,
          ref,
          prev: null,
          next: null,
        };
        insertAfter(at, rec);
        recOf.set(ref, rec);
        lineOf.set(ref, meaningOf(l));
        at = rec;
      }
    } else if (op.op === "remove" || op.op === "move") {
      const rec = recOf.get(op.line);
      if (!rec || rec.gone) return fail(`line ${op.line} is not a bookmark's line`);
      unlink(rec);
      // Stryker disable next-line BlockStatement: a removed line is gone, which lookups check
      if (op.op === "remove") {
        // Stryker disable next-line CallExpression: a removed line is gone, which lookups check
        recOf.delete(op.line);
      } else {
        const at = insertAt(op.table, op.after);
        if (!at) return fail(`no place for line ${op.line} in [bookmarks.${op.table}]`);
        insertAfter(at, rec);
        rec.table = op.table;
      }
    } else if (op.op === "replace") {
      const rec = recOf.get(op.line);
      const line = lineOf.get(op.line);
      if (!rec || rec.gone || !line) return fail(`line ${op.line} is not a bookmark's line`);
      const spans = line.meta ? tableSpans(rec.text) : null;
      // Stryker disable next-line StringLiteral: a line with meta is an inline table
      if (line.meta && !spans) return fail(`line ${op.line}: not a "path" = "URL" line`);
      if (spans && (op.value !== undefined || op.meta !== undefined)) {
        // An inline table, on however many rows: its `url` alone, or the whole value.
        const at = op.meta === undefined ? spans.url : spans.value;
        const value = op.value ?? line.value;
        const text = op.meta === undefined ? tomlLiteral(value) : valueText({ ...op, value });
        rec.text = `${rec.text.slice(0, at.start)}${text}${rec.text.slice(at.end)}`;
        line.value = value;
      }
      const [first, ...more] = rec.text.split("\n");
      let row = first!;
      if (!spans && (op.value !== undefined || op.meta)) {
        const vs = valueStart(row);
        // Stryker disable next-line UnaryOperator: an entry's first row is a key line
        const stop = vs < 0 ? -1 : valueEnd(row, vs);
        if (stop < 0) return fail(`line ${op.line}: not a one-line value`);
        line.value = op.value ?? line.value;
        row = `${row.slice(0, vs)}${valueText({ ...op, value: line.value })}${row.slice(stop)}`;
      }
      if (op.meta) line.meta = op.meta;
      else if (op.meta === null) delete line.meta;
      if (op.names !== undefined || op.folder !== undefined) {
        const ks = row.length - row.trimStart().length;
        const ke = keyEnd(row, ks);
        // Stryker disable next-line StringLiteral: an entry's first row is a key line
        if (ke < 0) return fail(`line ${op.line}: not a "path" = "URL" line`);
        line.names = op.names ?? line.names;
        line.folder = op.folder ?? line.folder;
        row = `${row.slice(0, ks)}${bookmarkKey(line.names, line.folder)}${row.slice(ke)}`;
      }
      let full = [row, ...more].join("\n");
      if (op.keep !== undefined || op.bare) {
        const vs = valueStart(row);
        // Stryker disable next-line UnaryOperator: an entry's first row is a key line
        const oneLine = vs < 0 ? -1 : valueEnd(row, vs);
        // Stryker disable next-line OptionalChaining,UnaryOperator: a meta line is an inline table
        const stop = line.meta ? (tableSpans(full)?.value.end ?? -1) : oneLine;
        if (stop < 0) return fail(`line ${op.line}: not a one-line value`);
        const end = full.endsWith("\r") ? "\r" : "";
        full = `${full.slice(0, stop)}${op.keep !== undefined ? tailOf(op.keep) : ""}${end}`;
      }
      rec.text = full;
    } else if (op.op === "addTable") {
      if (headerOf.has(op.name)) return fail(`[bookmarks.${op.name}] is there already`);
      // Before the empty string after the file's last line break, so the file still ends in one.
      const endsEmpty = tail !== head && tail.kind === "other" && tail.text === "";
      let at = endsEmpty ? tail.prev! : tail;
      if (at !== head && at.text.trim() !== "") {
        // Stryker disable next-line StringLiteral: a blank above a header is no tail
        const blank: Rec = { text: cr, kind: "other", prev: null, next: null };
        insertAfter(at, blank);
        at = blank;
      }
      const header: Rec = {
        text: `[bookmarks.${tableKey(op.name)}]${cr}`,
        kind: "header",
        table: op.name,
        prev: null,
        next: null,
      };
      insertAfter(at, header);
      headerOf.set(op.name, header);
      if (!endsEmpty) insertAfter(header, { text: "", kind: "other", prev: null, next: null });
    } else if (op.op === "renameTable") {
      const rec = headerOf.get(op.from);
      if (!rec) return fail(`no [bookmarks.${op.from}]`);
      if (headerOf.has(op.to)) return fail(`[bookmarks.${op.to}] is there already`);
      const h = readHeader(rec.text)!;
      rec.text = `${rec.text.slice(0, h.start)}[bookmarks.${tableKey(op.to)}]${rec.text.slice(h.end)}`;
      for (let x = head.next; x; x = x.next) if (x.table === op.from) x.table = op.to;
      headerOf.delete(op.from);
      headerOf.set(op.to, rec);
    } else if (op.op === "removeTable") {
      if (!headerOf.has(op.name)) return fail(`no [bookmarks.${op.name}]`);
      for (let x = head.next; x;) {
        const next = x.next;
        // Stryker disable next-line StringLiteral: other rows carry no table
        if (x.table === op.name && x.kind !== "other") {
          unlink(x);
          // Stryker disable next-line EqualityOperator,CallExpression,ConditionalExpression: a gone record
          if (x.ref !== undefined) recOf.delete(x.ref);
        }
        x = next;
      }
      headerOf.delete(op.name);
    }
  }

  if (lastRow && tail !== lastRow) {
    // Stryker disable next-line LogicalOperator,MethodExpression: a gone row is not written
    if (cr && !lastRow.gone && !lastRow.text.endsWith(cr)) lastRow.text += cr;
    tail.text = tail.text.replace(/\r$/, "");
  }
  const texts: string[] = [];
  /** The expected model, from the records: each table's lines in order. */
  const model = new Map<string, unknown[]>();
  for (let x = head.next; x; x = x.next) {
    texts.push(x.text);
    if (x.kind === "header") model.set(x.table!, model.get(x.table!) ?? []);
    else if (x.kind === "entry") {
      const l = lineOf.get(x.ref!)!;
      // Stryker disable next-line ArrayDeclaration: the table's header made its list
      const list = model.get(x.table!) ?? [];
      list.push(modelOf(l));
      // Stryker disable next-line CallExpression: the header's list is this one, set already
      model.set(x.table!, list);
    }
  }
  const out = texts.join("\n");
  const after = scanBookmarkLines(out, { meta });
  if ("error" in after) return fail(`the edit would not read back: ${after.error}`);
  const want = JSON.stringify([...model]);
  const got = JSON.stringify(after.tables.map((t) => [t.name, t.lines.map(modelOf)]));
  if (want !== got) return fail("the edit would not read back as meant; nothing written");
  // A safety net: no line operation writes outside the bookmarks tables, which the read-back
  // check above compares already, so this refusal is never reached.
  // Stryker disable next-line BlockStatement: never reached, as said above
  if (!sameTomlValue(rest(before.value), rest(after.value))) {
    // Stryker disable next-line StringLiteral: the refusal above is never reached
    return fail("the edit would change other keys; nothing written");
  }
  return { ok: true, text: out };
}

/**
 * A name as the file may hold it (Behaviour 4, 15): control characters become spaces,
 * bidirectional and invisible ones go, spaces at either end are trimmed, and it is cut to
 * Places' 4,096 characters without splitting a character.
 */
export function cleanName(name: string) {
  let out = "";
  for (const ch of name) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c === 0x7f) out += " ";
    // A lone surrogate (a DOM title may hold one) cannot be written as UTF-8 or a TOML escape.
    else if (c >= 0xd800 && c <= 0xdfff) out += "\ufffd";
    else if (!HIDDEN.test(ch)) out += ch;
  }
  out = out.trim();
  if (out.length > MAX_BOOKMARK_TITLE) {
    out = out.slice(0, MAX_BOOKMARK_TITLE);
    if (/[\ud800-\udbff]$/.test(out)) out = out.slice(0, -1);
    out = out.trimEnd();
  }
  return out;
}

/**
 * A URL as a line holds it, or why it cannot be written: the file's own rules (Behaviour 4: no
 * `data:`, only the schemes it allows) and bookmarklets only while they are allowed (D13).
 */
export function writableUrl(
  url: string,
  bookmarklets: BookmarkletsSetting,
): { url: string } | { error: string } {
  const u = lineUrl(url);
  if ("error" in u) return { error: `${BOOKMARKS_FILE} cannot hold it: ${u.error}` };
  if (isBookmarklet(u.url) && bookmarklets !== "user" && bookmarklets !== "agent") {
    return {
      error: `a bookmarklet is written to ${BOOKMARKS_FILE} only with [bookmarks] bookmarklets = "user" or "agent"`,
    };
  }
  return u;
}

/** The lines of a table at or below folder `path` (its own empty-folder line included). */
const inside = (t: ScanTable, path: readonly string[]) =>
  t.lines.filter((l) => startsWith(l.names, path) && (l.names.length > path.length || l.folder));

/** The kind of a line's name at depth `d`: a folder when a deeper name follows, or it is one. */
const kindAt = (l: ScanLine, d: number) =>
  l.names.length > d + 1 || l.folder ? "folder" : "bookmark";

/** The names folder `path` holds, as `kind\0name`, leaving out the lines in `skip`. */
function childNames(t: ScanTable, path: readonly string[], skip: ReadonlySet<number> = new Set()) {
  const names = new Set<string>();
  for (const l of t.lines) {
    if (skip.has(l.line) || l.names.length <= path.length || !startsWith(l.names, path)) continue;
    names.add(`${kindAt(l, path.length)}\0${l.names[path.length]}`);
  }
  return names;
}

/**
 * `name`, or `name (2)`, `(3)`, … when folder already holds that name (Behaviour 15; open
 * question 1, answer a): a TOML table cannot hold one key twice.
 * @param taken  updated with the name returned
 */
function unique(name: string, kind: "bookmark" | "folder", taken: Set<string>) {
  let out = name;
  for (let n = 2; taken.has(`${kind}\0${out}`); n++) out = `${name} (${n})`;
  taken.add(`${kind}\0${out}`);
  return out;
}

/**
 * The operations that put `lines` into folder `folders` of table `t` (Behaviour 10): in place of
 * the empty-folder line of that folder or one above it (D4's empty folders are written only
 * while empty), else after the folder's last line, else (a new folder) at the table's end.
 * Lines in `skip` (being moved away) are no anchor.
 */
function place(
  t: ScanTable,
  folders: readonly string[],
  lines: NewLine[],
  skip: ReadonlySet<number>,
): LineOp[] {
  // Stryker disable next-line ArrayDeclaration: the line writer skips an unknown op
  if (!lines.length) return [];
  const empties = t.lines
    .filter((l) => l.folder && !skip.has(l.line) && startsWith(folders, l.names))
    .sort((a, b) => b.names.length - a.names.length);
  if (empties.length) {
    const [deepest, ...others] = empties as [ScanLine, ...ScanLine[]];
    const [first, ...more] = lines as [NewLine, ...NewLine[]];
    const ops: LineOp[] = [{ op: "replace", line: deepest.line, ...first }];
    if (more.length) ops.push({ op: "add", table: t.name, after: deepest.line, lines: more });
    for (const l of others) ops.push({ op: "remove", line: l.line });
    return ops;
  }
  // Stryker disable next-line ArrayDeclaration: a stand-in has no line: no anchor, as with none
  const there = folders.length ? inside(t, folders).filter((l) => !skip.has(l.line)) : [];
  const last = there.at(-1);
  return [{ op: "add", table: t.name, ...(last ? { after: last.line } : {}), lines }];
}

/**
 * The lines of an item being moved or removed: a bookmark's own line, or every line at or below
 * a folder.
 */
const sourceLines = (t: ScanTable, kind: "bookmark" | "folder", path: readonly string[]) =>
  kind === "bookmark"
    ? t.lines.filter((l) => !l.folder && samePath(l.names, path))
    : inside(t, path);

/**
 * Takes `lines` out of table `t`; when that leaves their folder (not the table itself) with
 * nothing, the first becomes that folder's empty line, so the folder stays as it does in Places.
 */
function takeOut(t: ScanTable, lines: ScanLine[], parent: readonly string[]): LineOp[] {
  const skip = new Set(lines.map((l) => l.line));
  const emptied = parent.length > 0 && !inside(t, parent).some((l) => !skip.has(l.line));
  const [first, ...others] = lines as [ScanLine, ...ScanLine[]];
  const ops: LineOp[] = emptied
    ? [
        // The folder's line, without the moved line's comment.
        {
          op: "replace",
          line: first.line,
          names: [...parent],
          folder: true,
          value: "",
          bare: true,
          ...(first.meta ? { meta: null } : {}),
        },
      ]
    : [{ op: "remove", line: first.line }];
  for (const l of others) ops.push({ op: "remove", line: l.line });
  return ops;
}

/**
 * The lines of a Places subtree written as folder `top` (its children's names made unique per
 * folder, as `named` does in the plan), with the base entries of every item that has a guid.
 */
function treeLines(
  node: TreeNode,
  top: string[],
  bookmarklets: BookmarkletsSetting,
): { lines: NewLine[]; entries: BaseEntry[] } | { error: string } {
  const lines: NewLine[] = [];
  const entries: BaseEntry[] = [];
  const stack: [TreeNode, string[]][] = [[node, top]];
  while (stack.length) {
    const [n, path] = stack.pop()!;
    if (path.length > MAX_BOOKMARK_DEPTH)
      return { error: `deeper than ${MAX_BOOKMARK_DEPTH} folders` };
    if (n.url !== undefined) {
      const u = writableUrl(n.url, bookmarklets);
      if ("error" in u) return { error: `${shown(path)}: ${u.error}` };
      lines.push({ names: path, folder: false, value: u.url });
      if (n.guid) entries.push({ path, kind: "bookmark", url: u.url, guid: n.guid });
      continue;
    }
    if (n.guid) entries.push({ path, kind: "folder", guid: n.guid });
    const kids = n.children ?? [];
    if (!kids.length) lines.push({ names: path, folder: true, value: "" });
    const taken = new Set<string>();
    const next: [TreeNode, string[]][] = [];
    for (const c of kids) {
      // Stryker disable next-line EqualityOperator,StringLiteral: kind only keeps kinds apart
      const kind = c.url !== undefined ? "bookmark" : "folder";
      const title = cleanName(c.title) || (c.url !== undefined ? cleanName(c.url) : "");
      if (!title) return { error: `${shown(path)}: a folder without a name` };
      next.push([c, [...path, unique(title, kind, taken)]]);
    }
    // Reversed onto the stack, so the lines keep Places' order.
    stack.push(...next.reverse());
  }
  return { lines, entries };
}

/** A line's URL as Places stores it, or as written when the reader refuses it. */
const urlOf = (value: string) => {
  const u = lineUrl(value);
  return "url" in u ? u.url : value;
};

/** An inline-table line's value, carried byte for byte to where the line goes. */
// Stryker disable next-line LogicalOperator: the scan sets a line's meta and raw together
const asTable = (l: ScanLine) => (l.meta && l.raw ? { meta: l.meta, raw: l.raw } : {});

/** An edit `editBookmarks` made, or found nothing to make. */
export type BookmarksEdit = {
  ok: true;
  text: string;
  path: string[];
  moves: PathMove[];
  entries: BaseEntry[];
  removed: number;
  written: number;
  unchanged: boolean;
  renamed?: { from: string; to: string };
};

/**
 * The edit of the bookmarks file (`text`, bookmarks.toml or config.toml) that one of Vimma's
 * bookmark changes makes (Behaviour 10, 15; D10). Names are cleaned and made unique in their
 * folder (`renamed` says when); URLs are checked as the file reads them. The edited text must
 * read back as the mirror reads it, without an error, or the edit is refused.
 *
 * `path`: where an added or moved item ended up; `moves`: the paths that changed, for the base;
 * `entries`: the base entries of a subtree written from Places; `removed`: bookmarks removed;
 * `written`: lines an `append` wrote (it skips what the file cannot hold) or a `setMeta` changed;
 * `unchanged`: there was nothing to write.
 */
export function editBookmarks(
  text: string,
  source: BookmarksSource,
  change: BookmarkChange,
  { bookmarklets, meta = false }: { bookmarklets: BookmarkletsSetting } & BookmarksOptions,
): BookmarksEdit | { ok: false; error: string } {
  const s = scanBookmarkLines(text, { meta });
  if ("error" in s) return fail(`${source}: ${s.error}`);
  const table = (name: string) => s.tables.find((t) => t.name === name);
  const missing = (name: string) => fail(`${source} has no [bookmarks.${name.slice(0, 80)}]`);
  // Stryker disable next-line ArrayDeclaration: every case sets ops or returns
  let ops: LineOp[] = [];
  let path: string[] = [];
  const moves: PathMove[] = [];
  let entries: BaseEntry[] = [];
  let removed = 0;
  let written = 0;
  let renamed: { from: string; to: string } | undefined;
  const cleanAll = (names: readonly string[]) => {
    const out = names.map(cleanName);
    return out.some((n) => !n) ? null : out;
  };

  switch (change.op) {
    case "add": {
      const t = table(change.table);
      if (!t) return missing(change.table);
      const folders = cleanAll(change.folders);
      if (!folders) return fail("bookmark: empty folder name");
      if (change.url === null) {
        const title = change.title === null ? null : cleanName(change.title);
        path = title ? [...folders, title] : folders;
        if (!path.length) return fail("folder: empty name");
        if (inside(t, path).length) {
          return { ok: true, text, path, moves, entries, removed, written, unchanged: true };
        }
        ops = place(t, path, [{ names: path, folder: true, value: "" }], new Set());
        break;
      }
      const u = writableUrl(change.url, bookmarklets);
      if ("error" in u) return fail(u.error);
      const title = cleanName(change.title ?? "") || cleanName(u.url);
      const name = unique(title, "bookmark", childNames(t, folders));
      if (name !== title) renamed = { from: title, to: name };
      path = [...folders, name];
      ops = place(t, folders, [{ names: path, folder: false, value: u.url }], new Set());
      break;
    }
    case "move": {
      const from = table(change.table);
      const to = table(change.toTable);
      if (!from) return missing(change.table);
      if (!to) return missing(change.toTable);
      const src = sourceLines(from, change.kind, change.path);
      if (!src.length) return fail(`${shown(change.path)} is not in ${source}`);
      const folders = cleanAll(change.toFolders);
      if (!folders) return fail("move: empty folder name");
      if (change.kind === "folder" && from === to && startsWith(folders, change.path)) {
        return fail("move: not into itself");
      }
      const first = src[0]!;
      const title =
        cleanName(change.toTitle) || (change.kind === "bookmark" ? cleanName(first.value) : "");
      if (!title) return fail("rename: empty name");
      const skip = new Set(src.map((l) => l.line));
      const name = unique(title, change.kind, childNames(to, folders, skip));
      if (name !== title) renamed = { from: title, to: name };
      path = [...folders, name];
      if (from === to && samePath(path, change.path)) {
        return { ok: true, text, path, moves, entries, removed, written, unchanged: true };
      }
      const depth = change.path.length;
      const moved = (l: ScanLine): NewLine => ({
        names: [...path, ...l.names.slice(depth)],
        folder: l.folder,
        value: l.value,
        ...asTable(l),
        keep: l.line,
      });
      const parent = change.path.slice(0, -1);
      if (from === to && samePath(parent, folders)) {
        ops = src.map((l) => ({ op: "replace", line: l.line, names: moved(l).names }));
      } else {
        ops = [...takeOut(from, src, parent), ...place(to, folders, src.map(moved), skip)];
      }
      moves.push({
        table: change.table,
        kind: change.kind,
        from: [...change.path],
        toTable: change.toTable,
        to: path,
      });
      break;
    }
    case "remove": {
      const t = table(change.table);
      if (!t) return missing(change.table);
      const src = sourceLines(t, change.kind, change.path);
      if (!src.length) return fail(`${shown(change.path)} is not in ${source}`);
      ops = takeOut(t, src, change.path.slice(0, -1));
      removed = src.filter((l) => !l.folder).length;
      path = [...change.path];
      break;
    }
    case "renameTable": {
      if (!table(change.from)) return missing(change.from);
      if (table(change.to))
        return fail(`${source} already has [bookmarks.${change.to.slice(0, 80)}]`);
      const problem = tableNameProblem(change.to);
      if (problem) return fail(`[bookmarks.${change.to.slice(0, 80)}]: ${problem}`);
      ops = [{ op: "renameTable", from: change.from, to: change.to }];
      break;
    }
    case "mergeTable": {
      const from = table(change.from);
      const to = table(change.to);
      if (!from) return missing(change.from);
      if (!to) return missing(change.to);
      const taken = childNames(to, []);
      /** each top-level item of `from` → its name in `to` */
      const names = new Map<string, string>();
      const lines: NewLine[] = [];
      for (const l of from.lines) {
        const kind = kindAt(l, 0);
        const key = `${kind}\0${l.names[0]}`;
        let name = names.get(key);
        if (name === undefined) {
          name = unique(l.names[0]!, kind, taken);
          names.set(key, name);
          moves.push({
            table: change.from,
            kind,
            from: [l.names[0]!],
            toTable: change.to,
            to: [name],
          });
        }
        lines.push({
          names: [name, ...l.names.slice(1)],
          folder: l.folder,
          value: l.value,
          ...asTable(l),
        });
      }
      ops = [...place(to, [], lines, new Set()), { op: "removeTable", name: change.from }];
      break;
    }
    case "removeTable": {
      const t = table(change.name);
      if (!t) return missing(change.name);
      removed = t.lines.filter((l) => !l.folder).length;
      ops = [{ op: "removeTable", name: change.name }];
      break;
    }
    case "addTree":
    case "addTrees": {
      // Several subtrees (:wsdelete's m of a whole folder) are one edit: the file is read and
      // checked once, not once per item.
      const t = table(change.table);
      if (!t) return missing(change.table);
      const folders = cleanAll(change.folders);
      if (!folders) return fail("move: empty folder name");
      const nodes = change.op === "addTree" ? [change.node] : change.nodes;
      const taken = childNames(t, folders);
      const lines: NewLine[] = [];
      for (const node of nodes) {
        const kind = node.url !== undefined ? "bookmark" : "folder";
        const title = cleanName(node.title) || (node.url !== undefined ? cleanName(node.url) : "");
        if (!title) return fail("move: empty name");
        const name = unique(title, kind, taken);
        if (name !== title && !renamed) renamed = { from: title, to: name };
        if (!path.length) path = [...folders, name];
        const tree = treeLines(node, [...folders, name], bookmarklets);
        if ("error" in tree) return fail(tree.error);
        entries.push(...tree.entries);
        lines.push(...tree.lines);
      }
      ops = place(t, folders, lines, new Set());
      break;
    }
    case "append": {
      const t = table(change.table);
      if (!t) return missing(change.table);
      const have = new Set<string>(t.lines.map((l) => `${l.folder}\0${l.names.join("\0")}`));
      const lines: NewLine[] = [];
      const gone = new Set<number>();
      // A keyword another line has, or a URL another line has as a table, would make the file
      // contradict itself (bookmarks-tags-keywords Behaviour 5): those stay in Places alone.
      const tablesInFile = s.tables.flatMap((x) => x.lines).filter((l) => l.meta);
      const ownUrls = new Set(tablesInFile.map((l) => urlOf(l.value)));
      // Stryker disable next-line OptionalChaining: tablesInFile holds only lines with meta
      const ownKeywords = new Set(tablesInFile.map((l) => l.meta?.keyword ?? null));
      const room = (url: string, m: BookmarkMeta | undefined) => {
        if (!meta || !m || isEmptyMeta(m) || ownUrls.has(url)) return {};
        // Not its tags alone: that table would say the bookmark has no keyword, and lose it.
        if (m.keyword !== null && ownKeywords.has(m.keyword)) return {};
        return { meta: m };
      };
      for (const item of change.items) {
        const names = item.names;
        // Only names the file holds as they are: else the plan could not match them again.
        if (!names.length || names.length > MAX_BOOKMARK_DEPTH) continue;
        if (names.some((n) => cleanName(n) !== n || !n)) continue;
        let value: string = "";
        if (item.url !== null) {
          const u = writableUrl(item.url, bookmarklets);
          if ("error" in u) continue;
          value = u.url;
        }
        const key = `${item.url === null}\0${names.join("\0")}`;
        if (have.has(key)) continue;
        have.add(key);
        lines.push({
          names,
          folder: item.url === null,
          value,
          ...(item.url === null ? {} : room(value, item.meta)),
        });
        // An empty folder's line above it is no longer empty.
        for (const l of t.lines) {
          if (l.folder && l.names.length < names.length && startsWith(names, l.names))
            gone.add(l.line);
        }
      }
      written = lines.length;
      if (!lines.length)
        return { ok: true, text, path, moves, entries, removed, written, unchanged: true };
      ops = [
        ...[...gone].map((line): LineOp => ({ op: "remove", line })),
        { op: "add", table: change.table, lines },
      ];
      break;
    }
    case "setMeta": {
      const t = table(change.table);
      if (!t) return missing(change.table);
      const byPath = new Map(t.lines.filter((l) => !l.folder).map((l) => [l.names.join("\0"), l]));
      ops = change.items.flatMap((item): LineOp[] => {
        const l = byPath.get(item.path.join("\0"));
        // A line that leads elsewhere by now is not the one the item was made for.
        if (!l || urlOf(l.value) !== item.url) return [];
        // The first run read a URL string: a line that is an inline table by now is the user's
        // own, and owns its keyword and tags (Behaviour 4).
        if (l.meta) return [];
        return [{ op: "replace", line: l.line, meta: isEmptyMeta(item.meta) ? null : item.meta }];
      });
      written = ops.length;
      if (!ops.length)
        return { ok: true, text, path, moves, entries, removed, written, unchanged: true };
      break;
    }
  }

  const r = editBookmarkLines(text, ops, { meta });
  if (!r.ok) return fail(`${source}: ${r.error}`);
  const read =
    source === BOOKMARKS_FILE
      ? readBookmarks({ file: r.text, config: null, meta })
      : readBookmarks({ file: null, config: r.text, meta });
  const [problem] = read.errors;
  if (problem) return fail(`not written: ${formatBookmarksFileError(problem)}`);
  return {
    ok: true,
    text: r.text,
    path,
    moves,
    entries,
    removed,
    written,
    unchanged: false,
    ...(renamed ? { renamed } : {}),
  };
}

/**
 * Where `guid` is in the base: a table's folder (`kind: "table"`), or an item by its table and
 * path; null when the base does not know it.
 */
export function locateInBase(
  base: { tables: Base["tables"] } | null,
  guid: string,
):
  | { table: string; kind: "table"; path: string[] }
  | { table: string; kind: "bookmark" | "folder"; path: string[] }
  | null {
  for (const t of base?.tables ?? []) {
    if (t.folder === guid) return { table: t.name, kind: "table", path: [] };
    const e = t.entries.find((x) => x.guid === guid);
    if (e) return { table: t.name, kind: e.kind, path: [...e.path] };
  }
  return null;
}

/**
 * Whether base entry `e` is the item at `path` (a bookmark's own entry), or at or below folder
 * `path`.
 */
const covers = (e: BaseEntry, kind: "bookmark" | "folder", path: readonly string[]) =>
  kind === "bookmark"
    ? e.kind === "bookmark" && samePath(e.path, path)
    : startsWith(e.path, path) && (e.path.length > path.length || e.kind === "folder");

/** An edit of the base, as `baseAfterEdit` takes it. */
export type BaseEdit = {
  renameTable?: { from: string; to: string };
  moves?: readonly PathMove[];
  drop?: readonly { table: string; kind: "bookmark" | "folder"; path: string[] }[];
  add?: readonly { table: string; entries: readonly BaseEntry[] }[];
  removeTable?: string;
};

/**
 * The base after one of Vimma's edits (D4), so that the run that follows finds each moved item
 * by its guid at its new path, even where a URL alone would not tell two bookmarks apart: a
 * table renamed, items moved (into another table too), dropped (moved out of the file), added
 * (moved in from Places, with their guids), a table removed.
 */
export function baseAfterEdit<B extends { tables: Base["tables"] }>(base: B, edit: BaseEdit): B {
  const next = structuredClone(base);
  const table = (name: string) => next.tables.find((t) => t.name === name);
  if (edit.renameTable) {
    const t = table(edit.renameTable.from);
    if (t) t.name = edit.renameTable.to;
  }
  // Stryker disable next-line ArrayDeclaration: a stand-in string names no table
  for (const m of edit.moves ?? []) {
    const from = table(m.table);
    if (!from) continue;
    const to = table(m.toTable);
    const moving = from.entries.filter((e) => covers(e, m.kind, m.from));
    from.entries = from.entries.filter((e) => !moving.includes(e));
    // A table the base does not know: the run matches them again by path and URL.
    if (!to) continue;
    for (const e of moving)
      to.entries.push({ ...e, path: [...m.to, ...e.path.slice(m.from.length)] });
  }
  // Stryker disable next-line ArrayDeclaration: a stand-in string names no table
  for (const d of edit.drop ?? []) {
    const t = table(d.table);
    if (t) t.entries = t.entries.filter((e) => !covers(e, d.kind, d.path));
  }
  // Stryker disable next-line ArrayDeclaration: a stand-in string names no table
  for (const a of edit.add ?? []) {
    const t = table(a.table);
    if (t) t.entries.push(...structuredClone(a.entries as BaseEntry[]));
  }
  if (edit.removeTable !== undefined) {
    next.tables = next.tables.filter((t) => t.name !== edit.removeTable);
  }
  return next;
}

/** Put back this many times… */
export const PUT_BACK_TIMES = 3;
/** …within this long, and the table pauses (open question 2, answer b). */
export const PUT_BACK_WINDOW_MS = 10 * 60 * 1000;

/**
 * Records the put-backs of one run (open question 2, answer b): `items` are the bookmarks the run
 * put back, by table and an id the host gives each (its path in the file, or the guid of an
 * item the run removed). Returns the tables in which one bookmark has now been put back three
 * times within ten minutes: two devices with different files are putting each other's changes
 * back, and the host pauses those tables both ways.
 *
 * An item counts once per `round` (default 0): a title and a URL put back by one apply are one
 * put-back, but the closing compare's apply puts back a change that landed after the first
 * apply, so it is another round (#1595).
 * @param history  each item's put-back times, kept by the caller
 */
export function notePutBacks(
  history: Map<string, number[]>,
  items: readonly { table: string; id: string; round?: number }[],
  now: number,
): string[] {
  const tripped = new Set<string>();
  const seen = new Set<string>();
  for (const { table, id, round = 0 } of items) {
    const key = `${table}\0${id}`;
    if (seen.has(`${round}\0${key}`)) continue;
    seen.add(`${round}\0${key}`);
    // Stryker disable next-line ArrayDeclaration: now minus a string is NaN, which the window drops
    const times = (history.get(key) ?? []).filter((t) => now - t < PUT_BACK_WINDOW_MS);
    times.push(now);
    history.set(key, times);
    if (times.length >= PUT_BACK_TIMES) tripped.add(table);
  }
  for (const [key, times] of history) {
    if (times.every((t) => now - t >= PUT_BACK_WINDOW_MS)) history.delete(key);
  }
  return [...tripped];
}

/**
 * The one queue every edit of config.toml and of the bookmarks file, and every apply to Places,
 * runs in (D11): tasks run one at a time, in the order queued, and a failed task does not stop
 * the next. A task must not wait for a task it queues itself (it would wait for its own end):
 * an edit's re-read is queued after the edit's task, not awaited inside it.
 */
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T> | T): Promise<T> {
      const run = tail.then(() => task());
      tail = run.then(
        () => {},
        () => {},
      );
      return run;
    },
    /** Settles once every task queued so far, and every task they queued, has ended. */
    async idle() {
      let seen: Promise<unknown>;
      do {
        seen = tail;
        await seen;
      } while (seen !== tail);
    },
  };
}
