/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * TOML for vimma: parsing through the vendored smol-toml, and source lines for config paths.
 * See docs/specs/m5-core-config-and-theme.md § Errors with file:line.
 */
import { TomlError, parse } from "../vendor/smol-toml/smol-toml.mjs";

/** @typedef {(string | number)[]} Path  table keys and array indices, outermost first */

/**
 * @typedef {object} TomlSyntaxError
 * @property {number} line      1-based
 * @property {number} column    1-based
 * @property {string} message   one line, without smol-toml's code block
 */

/**
 * Deepest nesting of tables and arrays accepted. Vimma's files need 4 (`keys.new_tab[1]`,
 * `sites."host".insert`); smol-toml's own maxDepth bounds only inline values, not dotted keys
 * or table headers (`a.a.a.….b = 1`), whose depth would otherwise be bounded by the file size:
 * a recursive reader of the result overflows the stack and locateKeys takes quadratic time.
 */
export const MAX_DEPTH = 32;

/**
 * The path to the first value nested deeper than MAX_DEPTH, or null. Iterative, so a deep
 * value cannot overflow the stack here.
 * @param {Record<string, unknown>} root
 * @returns {Path | null}
 */
function tooDeep(root) {
  /** @type {[unknown, Path][]} */
  const stack = [[root, []]];
  while (stack.length) {
    const [v, path] = /** @type {[unknown, Path]} */ (stack.pop());
    if (typeof v !== "object" || v === null || v instanceof Date) continue;
    if (path.length >= MAX_DEPTH) return path;
    const entries = Array.isArray(v) ? v.entries() : Object.entries(v);
    for (const [k, child] of entries) stack.push([child, [...path, k]]);
  }
  return null;
}

/**
 * @param {string} text
 * @param {{ integersAsBigInt?: boolean }} [options]
 *   integersAsBigInt: integers become BigInt, so `1.0` (a float) can be told from `1`
 * @returns {{ ok: true, value: Record<string, unknown> } | { ok: false, error: TomlSyntaxError }}
 */
export function parseToml(text, { integersAsBigInt = false } = {}) {
  try {
    const value = parse(text, { integersAsBigInt, maxDepth: MAX_DEPTH });
    const deep = tooDeep(value);
    if (!deep) return { ok: true, value };
    const line = locateKeys(text)(deep) ?? 1;
    const message = `tables and arrays nest deeper than ${MAX_DEPTH} levels`;
    return { ok: false, error: { line, column: 1, message } };
  } catch (e) {
    /* c8 ignore next */
    if (!(e instanceof TomlError)) throw e;
    // Stryker disable next-line Regex: every smol-toml message starts so; `^` changes nothing
    let message = e.message.replace(/^Invalid TOML document: /, "").split("\n")[0] ?? "";
    const opened = unclosedBracket(text, e.line, e.column);
    // Past the last line: the file ends inside a bracket, or after a key with no value. The
    // line the user wrote is the bracket's, or the last one (#1273).
    const lines = text.split("\n");
    const last = lines.length - (text.endsWith("\n") ? 1 : 0);
    if (e.line > last) {
      if (opened) {
        message = `unclosed "${opened.char}": the file ends before it is closed`;
        return { ok: false, error: { line: opened.line, column: opened.column, message } };
      }
      return {
        ok: false,
        error: {
          line: last,
          column: (lines[last - 1] ?? "").replace(/\r$/, "").length + 1,
          message,
        },
      };
    }
    if (opened) message += ` (unclosed "${opened.char}" opened at line ${opened.line}?)`;
    const redefined = redefinedHeader(text, e.line, message);
    if (redefined?.dotted) {
      const name = redefined.name;
      message +=
        ` ([${name}] is already made by a ${name}.… line above: a table is either dotted` +
        ` keys or a [${name}] header, not both; write those lines under [${name}], without` +
        ` "${name}.")`;
    } else if (redefined) {
      message += ` ([${redefined.name}] is already at line ${redefined.line}: put these lines under it)`;
    } else {
      const twice = redefinedKey(text, e.line, message);
      if (twice) message += ` (${twice.name} is already set at line ${twice.line})`;
    }
    return { ok: false, error: { line: e.line, column: e.column, message } };
  }
}

/**
 * For a redefinition reported at a `[name]` header: where `[name]` was made before, by the same
 * header earlier in the file (an example pasted with its headers) or by a line before the first
 * header that starts with the dotted key `name.` (a line pasted at the top) (#1270). A rough
 * scan, only used to word a hint: inline tables and quoted names are not looked for.
 * @param {string} text
 * @param {number} line  1-based, where the parser stopped
 * @param {string} message
 * @returns {{ name: string, line: number, dotted: boolean } | undefined}
 */
function redefinedHeader(text, line, message) {
  if (!message.startsWith("trying to redefine")) return undefined;
  const lines = text.split("\n");
  const headerOf = (/** @type {string} */ l) =>
    /^[ \t]*\[[ \t]*([A-Za-z0-9_.-]+)[ \t]*\][ \t]*(?:#.*)?\r?$/.exec(l)?.[1];
  const name = headerOf(lines[line - 1] ?? "");
  if (!name) return undefined;
  const dotted = new RegExp(`^[ \\t]*${name.replaceAll(".", "\\.")}[ \\t]*\\.`);
  let inHeader = false;
  for (const [i, l] of lines.slice(0, line - 1).entries()) {
    if (headerOf(l) === name) return { name, line: i + 1, dotted: false };
    if (/^[ \t]*\[/.test(l)) inHeader = true;
    else if (!inHeader && dotted.test(l)) return { name, line: i + 1, dotted: true };
  }
  return undefined;
}

/**
 * For a redefinition reported at a `key = …` line: the earlier line of the same table that set
 * that key, so the message names it. A rough scan, only used to word a hint: back to the
 * table's header, bare and dotted keys only.
 * @param {string} text
 * @param {number} line  1-based, where the parser stopped
 * @param {string} message
 * @returns {{ name: string, line: number } | undefined}
 */
function redefinedKey(text, line, message) {
  if (!message.startsWith("trying to redefine")) return undefined;
  const keyOf = (/** @type {string} */ l) => /^[ \t]*([A-Za-z0-9_.-]+)[ \t]*=/.exec(l)?.[1];
  const lines = text.split("\n");
  const name = keyOf(lines[line - 1] ?? "");
  if (!name) return undefined;
  for (let n = line - 2; n >= 0; n--) {
    const l = /** @type {string} */ (lines[n]);
    if (/^[ \t]*\[/.test(l)) return undefined;
    if (keyOf(l) === name) return { name, line: n + 1 };
  }
  return undefined;
}

/**
 * The innermost `[` or `{` opened on an earlier line and still open at (line, column):
 * the parser reports an unterminated array where it notices, often at the next table header.
 * Skips strings and comments; a rough scan, only used to word a hint.
 * @param {string} text
 * @param {number} line
 * @param {number} column
 * @returns {{ char: string, line: number, column: number } | undefined}
 */
function unclosedBracket(text, line, column) {
  /** @type {{ char: string, line: number, column: number }[]} */
  // Stryker disable next-line ArrayDeclaration: an element with no line is never found below
  const stack = [];
  let at = 1;
  let lineStart = 0; // index of line `at`'s first character: column is i - lineStart + 1
  for (
    let i = 0;
    i < text.length && (at < line || (at === line && i - lineStart + 1 < column));
    i++
  ) {
    const c = text[i];
    if (c === "\n") {
      at++;
      lineStart = i + 1;
    } else if (c === "#") {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === '"' || c === "'") {
      const q = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < text.length && !text.startsWith(q, j) && (q.length === 3 || text[j] !== "\n")) {
        j += c === '"' && text[j] === "\\" ? 2 : 1;
      }
      for (let k = i; k < j; k++) {
        if (text[k] === "\n") {
          at++;
          lineStart = k + 1;
        }
      }
      // Past the closing quote; an unclosed one-line string stops before its line break, which
      // the next turn counts (#1257).
      i = text.startsWith(q, j) ? j + q.length - 1 : j - 1;
    } else if (c === "[" || c === "{") {
      stack.push({ char: c, line: at, column: i - lineStart + 1 });
    } else if (c === "]" || c === "}") {
      stack.pop();
    }
  }
  return [...stack].reverse().find((open) => open.line < line);
}

const BARE = /^[A-Za-z0-9_-]+$/;
/**
 * One key of a line, bare or quoted, without dots: setKey's pattern for where a key's value
 * starts. Each alternative consumes distinct characters, so it cannot backtrack.
 */
const KEY_TOKEN = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')`;

/**
 * `keys.new_tab[1]`, `modal.normal."<C-w>h"`: bare keys plain, others as JSON strings.
 * @param {Path} path
 */
export function formatPath(path) {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else out += (out ? "." : "") + (BARE.test(seg) ? seg : JSON.stringify(seg));
  }
  return out;
}

/**
 * Inverse of formatPath; also reads KeymapError paths, which quote every modal sequence.
 * @param {string} text
 * @returns {Path}
 */
export function parsePath(text) {
  /** @type {Path} */
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === ".") {
      i++;
    } else if (c === "[" && /^\[\d+\]/.test(text.slice(i))) {
      const end = text.indexOf("]", i);
      out.push(Number(text.slice(i + 1, end)));
      i = end + 1;
    } else if (c === '"' && /^"(?:[^"\\]|\\.)*"/.test(text.slice(i))) {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out.push(JSON.parse(text.slice(i, j + 1)));
      i = j + 1;
    } else {
      // A bare segment, or text formatPath does not write (an unclosed `[` or `"`): up to the
      // next separator, at least one character, so the loop always ends (issue #134).
      const m = /^[\s\S][^.[]*/.exec(text.slice(i));
      const seg = /** @type {RegExpExecArray} */ (m)[0];
      out.push(seg);
      i += seg.length;
    }
  }
  return out;
}

/** @type {Record<string, string>} */
const ESCAPES = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };

/**
 * Line of every key, table header, array element and inline-table member in `text`, which must
 * already have parsed (parseToml): the scanner trusts the syntax and only tracks positions.
 * @param {string} text
 * @returns {(path: Path) => number | undefined}  line of `path` or of its nearest located ancestor
 */
export function locateKeys(text) {
  /** @type {number[]} */
  const starts = [0];
  for (let k = 0; k < text.length; k++) if (text[k] === "\n") starts.push(k + 1);
  /** @param {number} pos */
  const lineAt = (pos) => {
    let lo = 0;
    // Stryker disable next-line ArithmeticOperator: no index past the end is <= pos, so lo never gets there
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (/** @type {number} */ (starts[mid]) <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  /** @type {Map<string, number>} */
  const lines = new Map();
  /** @param {Path} path @param {number} pos */
  const record = (path, pos) => {
    const k = JSON.stringify(path);
    if (!lines.has(k)) lines.set(k, lineAt(pos));
  };
  /**
   * Paths deeper than MAX_DEPTH + 1 only occur in a file parseToml refuses, which looks up just
   * that prefix; cutting them keeps the scan linear (each key records every prefix).
   * @param {Path} path
   */
  const cap = (path) => (path.length > MAX_DEPTH + 1 ? path.slice(0, MAX_DEPTH + 1) : path);

  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // BOM
  const ws = () => {
    while (text[i] === " " || text[i] === "\t") i++;
  };
  const wsNl = () => {
    for (;;) {
      ws();
      if (text[i] === "#") while (i < text.length && text[i] !== "\n") i++;
      if (text[i] === "\r" || text[i] === "\n") i++;
      else return;
    }
  };
  /** @param {string} q */
  const quoted = (q) => {
    let s = "";
    i++;
    while (text[i] !== q) {
      const c = /** @type {string} */ (text[i]);
      if (q === '"' && c === "\\") {
        const e = /** @type {string} */ (text[i + 1]);
        const hex = { u: 4, U: 8, x: 2 }[e];
        if (hex) {
          s += String.fromCodePoint(parseInt(text.slice(i + 2, i + 2 + hex), 16));
          i += 2 + hex;
        } else {
          s += ESCAPES[e] ?? e;
          i += 2;
        }
      } else {
        s += c;
        i++;
      }
    }
    i++;
    return s;
  };
  /** @returns {string[]} */
  const key = () => {
    /** @type {string[]} */
    const segs = [];
    for (;;) {
      ws();
      const c = text[i];
      if (c === '"' || c === "'") {
        segs.push(quoted(c));
      } else {
        const start = i;
        while (i < text.length && /[A-Za-z0-9_-]/.test(/** @type {string} */ (text[i]))) i++;
        segs.push(text.slice(start, i));
      }
      ws();
      if (text[i] !== ".") return segs;
      i++;
    }
  };
  /** @param {string} delim */
  const multiline = (delim) => {
    i += 3;
    for (;;) {
      if (delim === '"""' && text[i] === "\\") i += 2;
      else if (text.startsWith(delim, i)) break;
      else i++;
    }
    i += 3;
    while (text[i] === delim[0]) i++; // up to two quotes may end the content
  };
  /** @param {Path} path */
  const value = (path) => {
    const c = text[i];
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      multiline(text.slice(i, i + 3));
    } else if (c === '"' || c === "'") {
      quoted(c);
    } else if (c === "[") {
      i++;
      for (let idx = 0; ; idx++) {
        wsNl();
        if (text[i] === "]") break;
        record([...path, idx], i);
        value([...path, idx]);
        wsNl();
        if (text[i] === ",") i++;
      }
      i++;
    } else if (c === "{") {
      i++;
      for (;;) {
        wsNl();
        if (text[i] === "}") break;
        keyval(path);
        wsNl();
        if (text[i] === ",") i++;
      }
      i++;
    } else {
      while (i < text.length && !",]}\r\n#".includes(/** @type {string} */ (text[i]))) i++;
    }
  };
  /** @param {Path} base */
  const keyval = (base) => {
    // Stryker disable next-line CallExpression: both callers have just skipped the blanks
    ws();
    const at = i;
    const full = cap([...base, ...key()]);
    // Stryker disable next-line ArithmeticOperator: the extra prefixes are recorded at this same at or before
    for (let n = base.length + 1; n <= full.length; n++) record(full.slice(0, n), at);
    i++; // "="
    ws();
    value(full);
  };

  /** @type {Path} */
  let table = [];
  /** `[[name]]` headers seen so far, by name: the next one is element `count` of the array. */
  /** @type {Map<string, number>} */
  const arrays = new Map();
  for (;;) {
    wsNl();
    if (i >= text.length) break;
    const before = i;
    if (text[i] === "[") {
      const at = i;
      const array = text[i + 1] === "[";
      i += array ? 2 : 1;
      table = key();
      i += array ? 2 : 1;
      if (array) {
        const name = JSON.stringify(table);
        const index = arrays.get(name) ?? 0;
        arrays.set(name, index + 1);
        table = [...table, index];
      }
      table = cap(table);
      // implicit parent tables (`[sites."a.com"]` alone) are located at their first header
      for (let n = 1; n <= table.length; n++) record(table.slice(0, n), at);
    } else {
      keyval(table);
    }
    // Stryker disable next-line UpdateOperator: unreachable, every pass moves i on; the guard stays for bad input
    /* c8 ignore next */
    if (i === before) i++; // never loop forever on input the parser would have rejected
  }

  return (path) => {
    for (let n = path.length; n > 0; n--) {
      const line = lines.get(JSON.stringify(path.slice(0, n)));
      if (line !== undefined) return line;
    }
    return undefined;
  };
}

/**
 * A parsed value named as TOML names its kind, with its article ("an array", "a table"), for
 * "expected a string, got an array" errors: never JavaScript's words ("a object", "a bigint").
 * The config files are read with integersAsBigInt, so a number is a TOML float; null and
 * undefined are not TOML values and come only from callers' own JSON.
 * @param {unknown} v
 */
export function tomlTypeName(v) {
  if (typeof v === "string") return "a string";
  if (typeof v === "bigint") return "an integer";
  if (typeof v === "number") return "a float";
  if (typeof v === "boolean") return "a boolean";
  if (Array.isArray(v)) return "an array";
  if (v instanceof Date) return "a date";
  return v !== null && typeof v === "object" ? "a table" : "no value";
}

/**
 * @typedef {object} TomlEdit
 * @property {string} table  a top-level `[table]`, a bare key
 * @property {string} key    a key in it: written bare when it is a bare key, else quoted
 * @property {string | boolean | number} value
 */

/** A TOML literal for `value`: a basic string, a boolean or an integer. */
export function tomlLiteral(/** @type {string | boolean | number} */ value) {
  if (typeof value !== "string") return String(value);
  // JSON's escapes are valid TOML except that TOML also requires DEL to be escaped.
  return JSON.stringify(value).replace(/\x7f/g, "\\u007F");
}

/**
 * Structural equality of two parsed TOML values (key order ignored). Exported for its tests:
 * setTomlKeys reaches it only with what a wrong line edit could change.
 * @returns {boolean}
 */
export function sameTomlValue(/** @type {unknown} */ a, /** @type {unknown} */ b) {
  if (a instanceof Date || b instanceof Date) return String(a) === String(b);
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return Object.is(a, b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) =>
      sameTomlValue(
        /** @type {Record<string, unknown>} */ (a)[k],
        /** @type {Record<string, unknown>} */ (b)[k],
      ),
    )
  );
}

/**
 * The end of a one-line value starting at `line[i]`, or -1 when it is not one: a multi-line
 * string, an array or an inline table, which a line edit cannot replace safely.
 * @param {string} line @param {number} i
 */
export function valueEnd(line, i) {
  if (line.startsWith('"""', i) || line.startsWith("'''", i)) return -1;
  const c = line[i];
  if (c === "[" || c === "{") return -1;
  if (c === '"') {
    for (let k = i + 1; k < line.length; k++) {
      if (line[k] === "\\") k++;
      else if (line[k] === '"') return k + 1;
    }
    return -1;
  }
  if (c === "'") {
    const k = line.indexOf("'", i + 1);
    return k < 0 ? -1 : k + 1;
  }
  let k = i;
  while (k < line.length && !"#\r".includes(/** @type {string} */ (line[k]))) k++;
  while (k > i && /[ \t]/.test(/** @type {string} */ (line[k - 1]))) k--;
  return k;
}

/** @param {string} s @returns {string} `s` without spaces and tabs at either end */
function trimBlank(s) {
  let a = 0;
  let b = s.length;
  while (a < b && (s[a] === " " || s[a] === "\t")) a++;
  while (b > a && (s[b - 1] === " " || s[b - 1] === "\t")) b--;
  return s.slice(a, b);
}

/**
 * The name in a `[table]` header line, or null. Scanned by hand rather than with a regex,
 * because a pattern with blank runs on both sides of the name backtracks quadratically on a long
 * line of blanks (CodeQL js/polynomial-redos).
 * @param {string} line
 */
function headerName(line) {
  const s = trimBlank(line.endsWith("\r") ? line.slice(0, -1) : line);
  if (s[0] !== "[") return null;
  const close = s.indexOf("]");
  if (close < 0) return null;
  const name = trimBlank(s.slice(1, close));
  // Stryker disable next-line LogicalOperator: the caller compares with a bare name, never "" or with a "["
  if (!name || name.includes("[")) return null;
  const rest = trimBlank(s.slice(close + 1));
  return rest === "" || rest[0] === "#" ? name : null;
}

/**
 * Whether `line` is the header of a sub-table of `table`: `[table.sub]` or `[[table.sub]]`.
 * A quoted name holding a `]` may be missed; setTomlKeys then refuses the edit as before.
 * @param {string} line @param {string} table
 */
function subTableHeader(line, table) {
  const s = trimBlank(line.endsWith("\r") ? line.slice(0, -1) : line);
  if (s[0] !== "[") return false;
  const array = s.startsWith("[[");
  const close = s.indexOf(array ? "]]" : "]");
  if (close < 0) return false;
  const path = parsePath(s.slice(array ? 2 : 1, close)).map((seg) =>
    typeof seg === "string" ? trimBlank(seg) : seg,
  );
  return path.length > 1 && path[0] === table;
}

/**
 * setKey for a `table` with no `[table]` header that the file has all the same: made by
 * `table.key = …` lines before the first header, whose line is edited, or after whose last one
 * the new key goes, as `table.key`; or by an inline `table = { … }`, which a line edit cannot
 * change safely, so the message says what to set by hand. setTomlKeys checks the result.
 * @param {string[]} lines
 * @param {(path: Path) => number | undefined} where
 * @param {{ table: string, key: string, literal: string, sub: unknown, plain: boolean,
 *   eol: string }} edit
 * @returns {{ ok: true, text: string } | { ok: false, error: TomlSyntaxError }}
 */
function dottedKey(lines, where, { table, key, literal, sub, plain, eol }) {
  const fail = (/** @type {number} */ line, /** @type {string} */ message) => ({
    ok: /** @type {const} */ (false),
    error: { line, column: 1, message },
  });
  const at = where([table]) ?? 1;
  // A quoted `["table"]` header, which headerName does not take: not edited.
  if (!plain || /^[ \t]*\[/.test(lines[at - 1] ?? "")) {
    return fail(at, `${table} is not a plain [${table}] table`);
  }
  if (new RegExp(`^[ \\t]*${table}[ \\t]*=`).test(lines[at - 1] ?? "")) {
    return fail(
      at,
      `${table} is an inline table ({ … }); set ${key} = ${literal} in it by hand, or write it as a [${table}] table`,
    );
  }
  // The parser's own positions, not a scan of the text: a `[` row of an array or a line in a
  // multi-line string is neither a header nor one of the table's keys.
  const keyRe = new RegExp(`^([ \\t]*${table}[ \\t]*\\.[ \\t]*${key}[ \\t]*=[ \\t]*)`);
  // where() answers a missing key with its table's line: the key's own line only when it is set.
  const own = key in /** @type {Record<string, unknown>} */ (sub) ? where([table, key]) : undefined;
  if (own !== undefined) {
    const line = lines[own - 1] ?? "";
    const m = keyRe.exec(line);
    if (!m) return fail(own, `${table}.${key} is not a plain key = value line`);
    const stop = valueEnd(line, m[0].length);
    if (stop < 0) return fail(own, `${table}.${key} is not a one-line value`);
    lines[own - 1] = `${m[0]}${literal}${line.slice(stop)}`;
    return { ok: true, text: lines.join("\n") };
  }
  const dotted = new RegExp(`^[ \\t]*${table}[ \\t]*\\.`);
  // A sub-table with a header of its own (`[theme.colors]`) is no line of the dotted part.
  const rows = Object.keys(/** @type {Record<string, unknown>} */ (sub))
    .map((k) => where([table, k]))
    .filter((n) => n === undefined || !/^[ \t]*\[/.test(lines[n - 1] ?? ""));
  if (!rows.length || rows.some((n) => n === undefined || !dotted.test(lines[n - 1] ?? ""))) {
    return fail(at, `${table} is not a plain [${table}] table`);
  }
  const last = Math.max(...rows.map(Number)) - 1;
  // A CRLF file's last line may have no line end: it gets one, and the new line none.
  const cr = eol === "\r\n" ? "\r" : "";
  const ended = (lines[last] ?? "").endsWith("\r") || last < lines.length - 1;
  if (cr && !ended) lines[last] += cr;
  lines.splice(last + 1, 0, `${table}.${key} = ${literal}${cr && ended ? cr : ""}`);
  return { ok: true, text: lines.join("\n") };
}

/**
 * One edit on parsed `text`.
 * @param {string} text @param {Record<string, unknown>} doc  `text`, parsed @param {TomlEdit} edit
 * @returns {{ ok: true, text: string } | { ok: false, error: TomlSyntaxError }}
 */
function setKey(text, doc, { table, key, value }) {
  const fail = (/** @type {number} */ line, /** @type {string} */ message) => ({
    ok: /** @type {const} */ (false),
    error: { line, column: 1, message },
  });
  const where = locateKeys(text);
  const name = formatPath([table, key]);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split("\n");
  const literal = tomlLiteral(value);
  // A key such as a recorded service's `filter[q]` default (recorded-apis behaviour 60) is
  // written quoted; a bare one as before.
  const keyText = BARE.test(key) ? key : tomlLiteral(key);
  const headerAt = lines.findIndex((l) => headerName(l) === table);
  if (headerAt < 0) {
    const at = (where([table]) ?? 0) - 1;
    const sub = doc[table];
    const plain = typeof sub === "object" && sub !== null && !Array.isArray(sub);
    // Made by sub-table headers alone (`[theme.colors]` without `[theme]`, setup-v2 decision 6):
    // TOML 1.0 allows the `[table]` header after them too, but before the first one is where a
    // reader looks for it.
    if (plain && at >= 0 && subTableHeader(/** @type {string} */ (lines[at]), table)) {
      const cr = eol === "\r\n" ? "\r" : "";
      lines.splice(at, 0, `[${table}]${cr}`, `${keyText} = ${literal}${cr}`, cr);
      return { ok: true, text: lines.join("\n") };
    }
    if (table in doc) {
      // dottedKey matches its lines by the bare key's text.
      if (!BARE.test(key)) return fail(at + 1, `${table} is not a plain [${table}] table`);
      return dottedKey(lines, where, { table, key, literal, sub, plain, eol });
    }
    const body = `[${table}]${eol}${keyText} = ${literal}${eol}`;
    if (text === "") return { ok: true, text: body };
    return { ok: true, text: `${text}${text.endsWith("\n") ? "" : eol}${eol}${body}` };
  }
  // A `[table]` line inside a multi-line string is no header: the file has no such table.
  const t = doc[table];
  if (typeof t !== "object" || t === null || Array.isArray(t)) {
    return fail(headerAt + 1, `${table} is not a plain [${table}] table`);
  }
  let end = lines.length;
  for (let n = headerAt + 1; n < lines.length; n++) {
    if (/^[ \t]*\[/.test(/** @type {string} */ (lines[n]))) {
      end = n;
      break;
    }
  }
  // The key's own line in any spelling (bare, or a basic or literal string): which line is the
  // key's comes from the parser (where), so the pattern only finds where its value starts.
  const keyRe = new RegExp(`^([ \\t]*${KEY_TOKEN}[ \\t]*=[ \\t]*)`);
  for (let n = headerAt + 1; n < end; n++) {
    const line = /** @type {string} */ (lines[n]);
    const m = keyRe.exec(line);
    if (!m || where([table, key]) !== n + 1) continue;
    const stop = valueEnd(line, m[0].length);
    if (stop < 0) return fail(n + 1, `${name} is not a one-line value`);
    lines[n] = `${m[0]}${literal}${line.slice(stop)}`;
    return { ok: true, text: lines.join("\n") };
  }
  if (key in t) {
    // Stryker disable next-line ArithmeticOperator: the fallback is unreachable, locateKeys has every key's line
    return fail(where([table, key]) ?? headerAt + 1, `${name} is not a plain key = value line`);
  }
  let last = headerAt;
  // Stryker disable next-line ArithmeticOperator: the header line would set last to headerAt
  for (let n = headerAt + 1; n < end; n++) {
    if (!/^[ \t]*(#.*)?\r?$/.test(/** @type {string} */ (lines[n]))) last = n;
  }
  lines.splice(last + 1, 0, `${keyText} = ${literal}${eol === "\r\n" ? "\r" : ""}`);
  return { ok: true, text: lines.join("\n") };
}

/**
 * Sets keys in config.toml text by editing their lines only (spec first-run-setup, decision 10):
 * every other line, comment and the key order stay byte for byte. smol-toml has no writer that
 * keeps comments, hence the line edit; the result is parsed again and must equal the old file
 * plus the new values, so an edit the line scan got wrong is an error, never a changed file.
 * @param {string} text  the file; "" for a new one
 * @param {readonly TomlEdit[]} edits
 * @param {{ quotedKeys?: boolean }} [options]  `quotedKeys`: a key that is not bare is written
 *   quoted rather than refused, for a recorded service's `[defaults]` and `[headers]`, whose names
 *   (`filter[q]`) are the site's (recorded-apis behaviour 60); config.toml's keys are all bare
 * @returns {{ ok: true, text: string } | { ok: false, error: TomlSyntaxError }}
 */
export function setTomlKeys(text, edits, { quotedKeys = false } = {}) {
  const before = parseToml(text);
  if (!before.ok) return before;
  const want = structuredClone(before.value);
  let out = text;
  for (const edit of edits) {
    if (!BARE.test(edit.table) || !(quotedKeys ? edit.key !== "" : BARE.test(edit.key))) {
      return { ok: false, error: { line: 1, column: 1, message: "not a bare key" } };
    }
    const now = parseToml(out);
    if (!now.ok) return now;
    const r = setKey(out, now.value, edit);
    if (!r.ok) return r;
    out = r.text;
    // setKey refused a `table` that is there but is not a table: it is one, or not there yet.
    want[edit.table] = {
      .../** @type {Record<string, unknown> | undefined} */ (want[edit.table]),
      [edit.key]: edit.value,
    };
  }
  const after = parseToml(out);
  if (!after.ok) return after;
  if (!sameTomlValue(after.value, want)) {
    return {
      ok: false,
      error: { line: 1, column: 1, message: "the edit would change other keys" },
    };
  }
  return { ok: true, text: out };
}
