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
import { locateKeys, parseToml, tomlTypeName } from "./toml.ts";

import type { BookmarkletsSetting } from "../ui/bookmarks.ts";
import type { Path } from "./toml.ts";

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
/** What an error repeats of the file is cut to, so a 64 KiB URL never fills the status bar. */
const ECHO = 80;
/**
 * The schemes a line may hold (docs/security/04: what Vimma opens), and `javascript:`, which
 * reaches Places only behind `[bookmarks] bookmarklets` (D13).
 */
const SCHEMES = Object.freeze(["http:", "https:", "file:", "about:", "javascript:"]);
/**
 * C1 controls, bidirectional controls and invisible format characters: a name that shows as
 * something else in the Library and the panel. U+200D (the zero-width joiner of emoji) stays.
 */
export const HIDDEN =
  /[\u0080-\u009f\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;

const TYPE_BOOKMARK = 1;
const TYPE_FOLDER = 2;
const TYPE_SEPARATOR = 3;

export type FileBookmark = { kind: "bookmark"; title: string; url: string; line: number };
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

/** The base (D4): what the file and Places last agreed on, with each item's Places guid. */
export type BaseEntry = { path: string[]; kind: "bookmark" | "folder"; url?: string; guid: string };
export type BaseTable = { name: string; folder: string; entries: BaseEntry[] };
/**
 * `forgotten`: `:bookmarks forget` turned the mirror off while the bookmarks file's content had
 * this hash; the mirror starts again only when the content differs (Behaviour 19). `local`: items
 * made in a mirrored folder from a private window, which stay in Places and out of the file
 * (Behaviour 12, Delivery slice 3).
 */
export type Base = {
  version: 1;
  source: BookmarksSource;
  tables: BaseTable[];
  forgotten?: string;
  local?: string[];
};

/** A node of PlacesUtils.promiseBookmarksTree: the fields the plan reads. */
export type PlacesNode = {
  guid?: string;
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

export const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** `text` as an error repeats it: JSON-quoted, at most ECHO characters of it. */
export const echo = (text: string) =>
  JSON.stringify(text.length > ECHO ? `${text.slice(0, ECHO)}…` : text);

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

/**
 * One table's lines as its tree, in file order (D3): each folder at its first line, its contents
 * together under it. Order comes from the lines, never from the object, whose integer-like keys
 * JavaScript lists first.
 * @param budget  bookmarks and folders all tables may still make; below 0,
 *   the file is refused (the folders a path makes count, as the plan writes each)
 */
function readTable(
  name: string,
  raw: Record<string, unknown>,
  lineOf: (path: Path) => number | undefined,
  errors: LineError[],
  budget: { left: number },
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
    if (typeof value !== "string") {
      errors.push({ line, message: `expected a URL string, got ${tomlTypeName(value)}` });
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
      const u = lineUrl(value);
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
export function parseBookmarksFile(text: string): { tables: FileTable[]; errors: LineError[] } {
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
  const lineOf = locateKeys(text);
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
      tables.push(readTable(name, raw, lineOf, errors, budget));
      if (budget.left < 0) return { tables: [], errors: [{ line: 0, message: TOO_MANY_ITEMS }] };
    }
  }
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
export function readBookmarks({ file, config }: { file: string | null; config: string | null }): {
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
    const r = parseBookmarksFile(file);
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
  const lineOf = locateKeys(config);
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
      tables.push(readTable(name, raw, lineOf, errors, budget));
      if (budget.left < 0) {
        tables.length = 0;
        errors.length = 0;
        errors.push({ line: 0, message: TOO_MANY_ITEMS });
        break;
      }
    }
  }
  if (!tables.length && !errors.length) return none;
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
      if (e.kind === "folder") entries.push({ path: [...e.path], kind: "folder", guid: e.guid });
      else if (e.kind === "bookmark" && typeof e.url === "string") {
        entries.push({ path: [...e.path], kind: "bookmark", url: e.url, guid: e.guid });
      } else return null;
    }
    tables.push({ name: t.name, folder: t.folder, entries });
  }
  if (raw.forgotten !== undefined && typeof raw.forgotten !== "string") return null;
  const local = raw.local;
  if (local !== undefined && !(Array.isArray(local) && local.every((g) => typeof g === "string"))) {
    return null;
  }
  return {
    version: 1,
    source: raw.source,
    tables,
    ...(typeof raw.forgotten === "string" ? { forgotten: raw.forgotten } : {}),
    ...(local?.length ? { local: [...local] } : {}),
  };
}

export function formatBase(base: Base) {
  return JSON.stringify(base);
}

/** A title as Places keeps it, for comparing (D5): trimmed, cut to Places' limit. */
const normTitle = (t: string | undefined) => (t ?? "").trim().slice(0, MAX_BOOKMARK_TITLE);

/** A Places URL as an href, as the file's lines are kept. */
function normUrl(u: string | undefined) {
  try {
    // Stryker disable next-line StringLiteral: any non-URL throws, as ""
    return new URL(u ?? "").href;
  } catch {
    return u ?? "";
  }
}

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

/**
 * Names in one folder made unique (open question 1, answer a): `name`, else the first free of
 * `name (2)`, `(3)`, …, per kind. Each name's search resumes where its last one ended, so a
 * folder of 20,000 items of one title is named in linear time, not quadratic: a number passed
 * over was taken and stays taken.
 */
export function uniqueNamer(): (name: string, kind: string) => string {
  const taken = new Set<string>();
  const next = new Map<string, number>();
  return (name, kind) => {
    const key = `${kind}\0${name}`;
    let out = name;
    if (taken.has(`${key}`)) {
      let n = next.get(key) ?? 2;
      while (taken.has(`${kind}\0${name} (${n})`)) n++;
      next.set(key, n + 1);
      out = `${name} (${n})`;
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
  base: { tables: BaseTable[] } | null;
  places: PlacesNode;
  workspaces: readonly { name: string; folder?: string | null }[];
  bookmarklets: BookmarkletsSetting;
  approved: number | null;
  hold?: ReadonlySet<string>;
  keep?: Iterable<string>;
  makeGuid: () => string;
};

/** The plan `planMirror` returns. */
export type MirrorPlan = {
  ops: MirrorOp[];
  base: { tables: BaseTable[] };
  ask: string | null;
  removing: number;
  touched: string[];
  removed: { table: string; count: number; cause: "file" | "outside" | "adopt" }[];
  skipped: { table: string; line: number }[];
  links: { name: string; folder: string }[];
  adopt: { table: string; items: { names: string[]; url: string | null; from?: string }[] }[];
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
 * them are never removed.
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
  const isFolderGuid = (g: string | null | undefined) =>
    !!g && !roots.has(g) && all.get(g)?.node.typeCode === TYPE_FOLDER;
  // Stryker disable next-line OptionalChaining: callers pass indexed guids
  const atTop = (g: string) => all.get(g)?.parent === PLACES_ROOTS.toolbar;

  const folderInserts: MirrorOp[] = [];
  const updates: MirrorOp[] = [];
  const bookmarkInserts: MirrorOp[] = [];
  const removes: MirrorOp[] = [];
  /** tables whose folder an operation changes */
  const touched = new Set<string>();
  /** each folder the run orders → its table */
  const orderTable = new Map<string, string>();
  /** folder guid → its children's guids once the run is done */
  const finalOrder = new Map<string, string[]>();
  const removed: { table: string; count: number; cause: "file" | "outside" | "adopt" }[] = [];
  const skipped: { table: string; line: number }[] = [];
  const links: { name: string; folder: string }[] = [];
  const counts: { removed: number; had: number }[] = [];
  const removingTables: string[] = [];
  let adoptCount = 0;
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

  /** One set for every table: the tables' folders and every item a table placed. */
  const claimed = new Set<string>(usedFolders);
  for (const h of held) {
    if (h.node) for (const n of subtree(h.node)) if (n.guid) claimed.add(n.guid);
  }
  const free = (g: string | undefined) =>
    !!g && !claimed.has(g) && !kept.has(g) && mirroredIn.has(g);

  const nextTables: BaseTable[] = [];
  /** table → each item's path in it */
  const pathsByTable = new Map<string, Map<string, string[]>>();
  for (const { table, known, folder: tableFolder, node: folderNode } of resolved) {
    const baseByPath = new Map<string, BaseEntry>();
    const baseByUrl = new Map<string, BaseEntry[]>();
    for (const e of known?.entries ?? []) {
      baseByPath.set(keyOf(e.kind, e.path), e);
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
        if (guid) {
          claimed.add(guid);
          const n = node(guid)!;
          const change: { title?: string; url?: string; parentGuid?: string } = {};
          if (normTitle(n.title) !== item.title) change.title = item.title;
          if (item.kind === "bookmark" && normUrl(n.uri) !== item.url) change.url = item.url;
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
        } else {
          entries.push({ path, kind: "bookmark", url: item.url, guid });
        }
      }
      return order;
    };
    finalOrder.set(tableFolder, place(table.children, tableFolder, []));
    orderTable.set(tableFolder, table.name);
    nextTables.push({ name: table.name, folder: tableFolder, entries });
  }
  for (const h of held) nextTables.push(structuredClone(h.known));
  if (held.length) {
    const order = new Map(tables.map((t, i) => [t.name, i]));
    nextTables.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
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
    const items: { names: string[]; url: string | null; from?: string }[] = [];
    const stack = [...tops].reverse();
    while (stack.length) {
      const n = stack.pop()!;
      const names = n.guid ? pathOf.get(n.guid) : undefined;
      if (!names || !n.guid || claimed.has(n.guid)) continue;
      if (n.typeCode === TYPE_BOOKMARK) {
        const title = normTitle(n.title);
        // A name made unique (Behaviour 15) says what it was, for the notice.
        const from = names.at(-1) === title ? {} : { from: title };
        items.push({ names, url: normUrl(n.uri), ...from });
      } else if (n.typeCode === TYPE_FOLDER) {
        // Stryker disable next-line ArrayDeclaration: the filter drops it
        const kids = (n.children ?? []).filter((k) => kindOf(k));
        if (!kids.length) items.push({ names, url: null });
        stack.push(...[...kids].reverse());
      }
    }
    if (items.length) adopt.push({ table: name, items });
  };

  for (const { table, known, node: folderNode } of resolved) {
    if (!folderNode) continue;
    // Stryker disable next-line ArrayDeclaration: only guids are counted
    const baseGuids = new Set((known?.entries ?? []).map((e) => e.guid));
    const before = removes.length;
    const r = sweep(folderNode, (g) => mirroredIn.get(g) === table.name, baseGuids);
    if (removes.length > before) touched.add(table.name);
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
      adoptLines(table.name, r.tops);
      removed.push({ table: table.name, count: r.known + r.other, cause: "adopt" });
      adoptCount += r.known + r.other;
      adoptTables.push(table.name);
    }
  }

  // Tables gone from the file: the bookmarks the base knew in their folder go; the folder stays
  // as the workspace's, and a folder another table now holds is left to it.
  // Stryker disable next-line ArrayDeclaration: it names no table or folder
  for (const known of base?.tables ?? []) {
    if (tables.some((t) => t.name === known.name) || hold.has(known.name)) continue;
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
      base: { tables: base?.tables ?? [] },
      ask,
      removing,
      touched: [],
      removed,
      skipped,
      links,
      adopt,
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

  return {
    ops: [...ops, ...reorders],
    base: { tables: nextTables },
    ask: null,
    removing,
    touched: tables.map((t) => t.name).filter((n) => touched.has(n)),
    removed,
    skipped,
    links,
    adopt,
  };
}
