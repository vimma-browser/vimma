/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * config.toml's `import` line (docs/specs/config-imports.md): the files it names, their order,
 * the merge into one config and the file each value came from. Core does no I/O: readImports
 * asks for the paths it needs, and the host passes back what it read.
 */
import { BOOKMARKS_SETTING_NAMES } from "./bookmarks-file.ts";
import { formatPath, locateKeys, parseToml, tomlTypeName } from "./toml.ts";

import type { Path } from "./toml.ts";

/**
 * config.toml is not read past this size: it bounds the parse on the main thread, as routes.toml's
 * limit does; the template with every line set is under 40 KiB. config.toml and the files it
 * imports are held to it together (behaviour 8, decision 11).
 */
export const MAX_CONFIG_FILE_BYTES = 1024 * 1024;
/** At most this many files besides config.toml, and entries in one `import` line (behaviour 8). */
export const MAX_IMPORTS = 16;

/** What the host read at a path: the text, no file there, or why it could not be read. */
export type FileRead = { text: string } | { missing: true } | { error: string };

/** A problem in one of the files, as config.ts's ConfigError gives it. */
export type ImportProblem = {
  line?: number;
  column?: number;
  path: string;
  message: string;
  suggestion?: string;
  /** the file's name, absent for the root file (behaviour 20) */
  file?: string;
  /** the file's path as named, absent for the root file */
  filePath?: string;
  warning?: boolean;
};

/**
 * A file the last read named: `read` with its text and parsed value, `absent` (an optional file
 * that does not exist) or `error` (missing, unreadable or not TOML; the reason is in the errors).
 */
export type ConfigFile = {
  /** as named, `.` and `..` folded, links not followed (decision 8) */
  path: string;
  /** the last part of the path, for messages */
  name: string;
  root: boolean;
  optional: boolean;
  state: "read" | "absent" | "error";
  /** why a file in state "error" was not read, without its path (about:vimma's list, B26) */
  reason?: string;
  text?: string;
  value?: Record<string, unknown>;
};

/**
 * The files of one read. `files` holds every file named, each once, in merge order (a file's
 * imports, then the file itself), the root last; the host polls them all (behaviour 15).
 * `complete`: every path named was followed, so no setting can hide in a file left unread.
 */
export type ConfigFiles = {
  files: ConfigFile[];
  errors: ImportProblem[];
  warnings: ImportProblem[];
  complete: boolean;
};

/** Where `~` and the variables expand from (resolveSourcePath). */
export type ImportEnv = { home: string; xdgConfigHome?: string };

/** `$HOME`, `$XDG_CONFIG_HOME`, `${HOME}`, `${XDG_CONFIG_HOME}` at the start of a path. */
const LEADING_VAR = /^\$(?:\{(HOME|XDG_CONFIG_HOME)\}|(HOME|XDG_CONFIG_HOME)(?![A-Za-z0-9_]))/;

/** Where resolveSourcePath expands `~` and the variables, and resolves a relative path from. */
type SourceEnv = { home: string; xdgConfigHome?: string; configDir: string };

/**
 * `:source <path>` (spec m5-config-load), and each path of an `import` line (decision 8): the file
 * a typed path names. `~`, `~/…`, `$HOME` and `$XDG_CONFIG_HOME` (also as `${…}`) expand at the
 * start; other variables and `~user` stay as typed. A relative path is taken from `configDir`.
 * `.` and `..` are resolved.
 * @param env  `xdgConfigHome` unset, empty or relative means `~/.config`, as the XDG spec says
 * @returns null for an empty argument (plain `:source`)
 */
// Stryker disable next-line StringLiteral: any default that does not start with "/" means ~/.config, as "" does
export function resolveSourcePath(arg: string, { home, xdgConfigHome = "", configDir }: SourceEnv) {
  let p = arg.trim();
  if (!p) return null;
  const xdg = xdgConfigHome.startsWith("/") ? xdgConfigHome : `${home}/.config`;
  if (p === "~" || p.startsWith("~/")) p = home + p.slice(1);
  p = p.replace(LEADING_VAR, (_m: string, braced?: string, bare?: string) =>
    (braced ?? bare) === "HOME" ? home : xdg,
  );
  if (!p.startsWith("/")) p = `${configDir}/${p}`;
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `/${out.join("/")}`;
}

const isTable = (v: unknown): v is Record<string, unknown> =>
  // Stryker disable next-line ConditionalExpression: TOML values are never null
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

/** UTF-8 bytes, as the host counts the file. */
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

const NESTED_IMPORT = "import belongs at the top of the file, before the first [table]";
const BELONGS_ROUTES = "belongs in config.toml or routes.toml, not in an imported file";
const BELONGS_BOOKMARKS = "belongs in config.toml or bookmarks.toml, not in an imported file";

/**
 * An `import` key below the top level (behaviour 2): TOML puts a line written under a header into
 * that table, so the line is an error that states the fix, never a skipped unknown key. Any value
 * but a table counts: `import` is no setting of any table.
 */
function nestedImports(value: unknown, path: Path, out: Path[]) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => nestedImports(v, [...path, i], out));
    return;
  }
  if (!isTable(value)) return;
  for (const [k, v] of Object.entries(value)) {
    // A table named import, such as [workspaces.import], is a name, not the line.
    if (k === "import" && path.length > 0 && !isTable(v)) out.push([...path, k]);
    else nestedImports(v, [...path, k], out);
  }
}

/**
 * Whether a top-level key is a near miss of `import` (decision 23): not `import` itself, and at
 * most two single-letter edits (insert, delete, replace) from it once both are lower-cased, such
 * as `imports`, `Import` or `imprt`. Such a line names files that would otherwise go unread, and
 * any restriction in them with them, so it is an error, not a skipped unknown key. No top-level
 * table is one (a test holds TOP_KEYS to that).
 */
export function nearImport(key: string): boolean {
  if (key === "import") return false;
  const a = key.toLowerCase();
  const b = "import";
  // The length gap bounds the distance: a long hostile key costs one comparison.
  if (Math.abs(a.length - b.length) > 2) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[b.length]! <= 2;
}

/** Behaviour 9: what an imported file may not hold, each with its message. */
function misplacedInImport(value: Record<string, unknown>): [Path, string][] {
  const out: [Path, string][] = [];
  if (value.routes !== undefined) out.push([["routes"], `[[routes]] ${BELONGS_ROUTES}`]);
  if (value.routing !== undefined) out.push([["routing"], `[routing] ${BELONGS_ROUTES}`]);
  if (isTable(value.bookmarks)) {
    for (const [name, v] of Object.entries(value.bookmarks)) {
      if (BOOKMARKS_SETTING_NAMES.includes(name) || !isTable(v)) continue;
      out.push([["bookmarks", name], `[bookmarks.${name}] ${BELONGS_BOOKMARKS}`]);
    }
  }
  return out;
}

/**
 * The files config.toml names, read depth first: each file's imports in the order listed, then the
 * file itself (behaviour 7). Call it with the paths read so far; while it names paths not read
 * yet it returns them as `need`, and the host reads those and calls again (each round goes one
 * level deeper, so at most MAX_IMPORTS + 2 rounds; a host should treat more as an error).
 * @param root  config.toml's path as named (`vimma.config.path` or the XDG path) and its text
 * @param reads  what the host read, by the path given in `need`
 */
export function readImports(
  root: { path: string; text: string },
  env: ImportEnv,
  reads: ReadonlyMap<string, FileRead>,
): { need: string[] } | ConfigFiles {
  // Folded as each import is, so that a line naming the root is seen as the root.
  // Stryker disable next-line StringLiteral,ObjectLiteral: the host names the root by an absolute path
  const rootPath = resolveSourcePath(root.path, { ...env, configDir: "/" })!;
  const need: string[] = [];
  const files: ConfigFile[] = [];
  const errors: ImportProblem[] = [];
  const warnings: ImportProblem[] = [];
  let complete = true;
  let bytes = 0;
  /** every path named, the root included, so that each is read once (decision 12) */
  const seen = new Set<string>([rootPath]);
  /** the files read so far, by path */
  const named = new Map<string, ConfigFile>();

  const where = (file: ConfigFile) => (file.root ? {} : { file: file.name, filePath: file.path });
  /** every path given here is a key of the file's text, so it has a line */
  const at = (file: ConfigFile, lineOf: (p: Path) => number | undefined, path: Path) => ({
    line: lineOf(path)!,
    ...where(file),
  });

  /** Parses `file`'s text; on success checks its own lines and follows its imports. */
  const visit = (file: ConfigFile, text: string, chain: string[]) => {
    bytes += utf8Bytes(text);
    const parsed = parseToml(text, { integersAsBigInt: true });
    if (!parsed.ok) {
      file.state = "error";
      const { line, message } = parsed.error;
      file.reason = line ? `line ${line}: ${message}` : message;
      complete = false;
      errors.push({ path: "", ...parsed.error, ...where(file) });
      files.push(file);
      return;
    }
    file.text = text;
    file.value = parsed.value;
    const lineOf = locateKeys(text);
    const fail = (path: Path, message: string) =>
      errors.push({ path: formatPath(path), message, ...at(file, lineOf, path) });

    const nested: Path[] = [];
    nestedImports(parsed.value, [], nested);
    for (const path of nested) fail(path, NESTED_IMPORT);
    // The path in a misplaced line is never followed, so a setting may hide in it.
    if (nested.length) complete = false;
    for (const key of Object.keys(parsed.value)) {
      if (!nearImport(key)) continue;
      errors.push({
        path: formatPath([key]),
        message: `unknown key "${key}"`,
        suggestion: "import",
        ...at(file, lineOf, [key]),
      });
      complete = false;
    }
    if (!file.root)
      for (const [path, message] of misplacedInImport(parsed.value)) fail(path, message);

    const list = parsed.value.import;
    if (list !== undefined) {
      if (!Array.isArray(list)) {
        fail(["import"], `expected an array of file paths, got ${tomlTypeName(list)}`);
        complete = false;
      } else if (list.length > MAX_IMPORTS) {
        fail(["import"], `names ${list.length} files; at most ${MAX_IMPORTS}`);
        complete = false;
      } else {
        list.forEach((entry, i) => follow(file, lineOf, chain, entry, i));
      }
    }
    files.push(file);
  };

  /** One entry of `from`'s import line. */
  const follow = (
    from: ConfigFile,
    lineOf: (p: Path) => number | undefined,
    chain: string[],
    entry: unknown,
    i: number,
  ) => {
    const fail = (message: string, path: Path = ["import", i]) => {
      errors.push({ path: formatPath(path), message, ...at(from, lineOf, path) });
      complete = false;
    };
    if (typeof entry !== "string") return fail(`expected a string, got ${tomlTypeName(entry)}`);
    const optional = entry.trimStart().startsWith("?");
    const written = optional ? entry.trimStart().slice(1) : entry;
    if (written.includes("://")) return fail("must be a file path, not a URL");
    const path = resolveSourcePath(written, { ...env, configDir: folderOf(from.path) });
    if (path === null) return fail("must not be empty");
    const name = baseName(path);
    const located = { ...at(from, lineOf, ["import", i]) };
    if (chain.includes(path)) {
      const names = [...chain, path].map(baseName).join(" → ");
      errors.push({ path: "", message: `import cycle: ${names}`, ...located });
      return;
    }
    const earlier = named.get(path);
    // A file an earlier line marks optional is still required here (decision 10).
    if (earlier?.state === "absent" && !optional)
      return fail(`${written}: no such file`, ["import"]);
    if (seen.has(path)) {
      warnings.push({
        path: "",
        message: `${name} is already imported; skipped`,
        warning: true,
        ...located,
      });
      return;
    }
    seen.add(path);
    if (seen.size > MAX_IMPORTS + 1) {
      return fail(`${written}: more than ${MAX_IMPORTS} files are imported`, ["import"]);
    }
    const read = reads.get(path);
    if (read === undefined) {
      need.push(path);
      return;
    }
    const file: ConfigFile = { path, name, root: false, optional, state: "read" };
    named.set(path, file);
    if ("missing" in read) {
      file.state = optional ? "absent" : "error";
      if (!optional) file.reason = "no such file";
      files.push(file);
      if (!optional) fail(`${written}: no such file`, ["import"]);
      return;
    }
    if ("error" in read) {
      file.state = "error";
      file.reason = read.error;
      files.push(file);
      return fail(`${written}: ${read.error}`, ["import"]);
    }
    if (bytes + utf8Bytes(read.text) > MAX_CONFIG_FILE_BYTES) {
      file.state = "error";
      file.reason = "the config files are over 1 MiB together";
      files.push(file);
      return fail(`${written}: the config files are over 1 MiB together`, ["import"]);
    }
    visit(file, read.text, [...chain, path]);
  };

  const top: ConfigFile = {
    path: rootPath,
    name: baseName(rootPath),
    root: true,
    optional: false,
    state: "read",
  };
  visit(top, root.text, [rootPath]);
  if (need.length) return { need };
  return { files, errors, warnings, complete };
}

/** For each key path, the first and the last file (an index into `files`) that set it. */
export type Origins = {
  first: (path: Path) => number | undefined;
  last: (path: Path) => number | undefined;
};

/**
 * The read files merged into one config (behaviours 10 and 11): later files win, tables merge key
 * by key at every depth, every other value (arrays of tables included) replaces the earlier one
 * whole. A table in one file and another type in a later one is an error at the later line. The
 * result is a fresh copy, safe for validation to change. The root's `import` line is left out.
 * @returns `origins`, by key path, so that every problem names its file (decision 15)
 */
export function mergeConfigFiles(cf: ConfigFiles): {
  raw: Record<string, unknown>;
  origins: Origins;
  errors: ImportProblem[];
} {
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  const errors: ImportProblem[] = [];
  const files = cf.files;
  const record = (path: Path, index: number) => {
    const key = JSON.stringify(path);
    if (!first.has(key)) first.set(key, index);
    last.set(key, index);
  };
  // Every table here has no prototype, as parseToml's do, so `t[k] = v` defines `__proto__` and
  // `constructor` as plain keys and can reach no setter. Each key of a table records its file; an
  // array's elements belong to the array's file, since arrays replace whole.
  const clone = (v: unknown, path: Path | null, index: number): unknown => {
    // Stryker disable next-line ConditionalExpression: an element's key ("null") is never looked up
    if (path) record(path, index);
    if (Array.isArray(v)) return v.map((x) => clone(x, null, index));
    if (!isTable(v)) return v;
    const out = Object.create(null) as Record<string, unknown>;
    for (const [k, x] of Object.entries(v)) out[k] = clone(x, path && [...path, k], index);
    return out;
  };
  const merge = (
    target: Record<string, unknown>,
    source: Record<string, unknown>,
    path: Path,
    index: number,
    file: ConfigFile,
  ) => {
    for (const [k, v] of Object.entries(source)) {
      const p = [...path, k];
      const old = target[k];
      if (isTable(old) && isTable(v)) {
        record(p, index);
        merge(old, v, p, index, file);
      } else if (old !== undefined && isTable(old) !== isTable(v)) {
        const was = files[last.get(JSON.stringify(p))!]!;
        const kind = (x: unknown) => (isTable(x) ? "a table" : tomlTypeName(x));
        errors.push({
          line: locateKeys(file.text!)(p)!,
          path: formatPath(p),
          message: `${kind(v)} here, but ${kind(old)} in ${was.name}: a key keeps its type across files`,
          ...(file.root ? {} : { file: file.name, filePath: file.path }),
        });
      } else {
        target[k] = clone(v, p, index);
      }
    }
  };
  const raw = Object.create(null) as Record<string, unknown>;
  files.forEach((file, index) => {
    if (!file.value) return;
    const rest = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(file.value)) if (k !== "import") rest[k] = v;
    merge(raw, rest, [], index, file);
  });
  const lookup = (map: Map<string, number>) => (path: Path) => {
    // Stryker disable next-line EqualityOperator: the empty path is never recorded
    for (let n = path.length; n > 0; n--) {
      const hit = map.get(JSON.stringify(path.slice(0, n)));
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  return { raw, origins: { first: lookup(first), last: lookup(last) }, errors };
}
