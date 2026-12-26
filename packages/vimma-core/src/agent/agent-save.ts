/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `vimma_save` (docs/specs/agent-export.md, behaviours 6 to 12; docs/security/12-agents-mcp.md
// M75): the pure part of a file Vimma's own agent writes. The name's rules, the text Vimma
// writes from the agent's content (decision 8: CSV and TSV from rows, JSON from a value, so
// that Vimma can tell a string from a number and neutralise a formula), the checks of that text
// before anything is asked (behaviour 9, decision 15), and the words of the question's values
// and of the tool's result. The browser's part (the folder, the question, the write, the M13
// checks) is in ctl/agent-api-commands.mts and ctl/AgentDownloads.sys.mts.

import { formatBytes } from "./agent-downloads.ts";

/** The tool, as the gate, the question and `:mcp log` name it. */
export const SAVE_TOOL = "vimma_save";

/**
 * The seven inert types (decision 7), each with the MIME type its question shows. Text the
 * programs that open these by default show and do not run.
 */
const TYPES = Object.freeze({
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  yaml: "application/yaml",
  xml: "application/xml",
  md: "text/markdown",
  txt: "text/plain",
});

export type SaveExt = keyof typeof TYPES;

export const SAVE_EXTENSIONS = Object.freeze(Object.keys(TYPES).map((e) => `.${e}`));

/** The longest name, in characters (behaviour 6). */
export const MAX_SAVE_NAME = 100;

/** `[mcp] save_max_chars`: its default and bounds (behaviour 9, decision 17). */
export const SAVE_MAX_CHARS = Object.freeze({ default: 500_000, min: 1000, max: 5_000_000 });

/**
 * Saves per connection in any window of `ms` (behaviour 12), counted before anything is asked,
 * whether then answered yes or no, so that a steered agent cannot fill the question line.
 */
export const SAVE_RATE = Object.freeze({ max: 5, ms: 60_000 });

/** The most saves one connection may make (behaviour 12). */
export const SAVES_PER_CONNECTION = 50;

/** A save refused before anything is asked: its message is the tool error the model reads. */
export class SaveError extends Error {}

const ALLOWED = "name must end in .csv, .tsv, .json, .yaml, .xml, .md or .txt";

const KINDS =
  "(.csv and .tsv take an array of rows, .json any JSON value, .yaml, .xml, .md and .txt a string)";

/**
 * A control character: C0 but tab, line feed and carriage return, DEL and C1.
 */
// eslint-disable-next-line no-control-regex -- the control characters are what it matches
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
/**
 * What a name must not hold: every control and format character (Cc, Cf: the bidi controls,
 * which can make a file manager show `x\u202Eexe.csv` as `xvsc.exe`, zero-width characters, the
 * soft hyphen), line and paragraph separators, and any whitespace but the space, which could push
 * the extension out of view (the review of Delivery 2).
 */
const NAME_HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]|[^\S ]/u;
/** The longest name in UTF-8 bytes: 255 is a file system's limit, less room for ` (9999)`. */
const MAX_SAVE_NAME_BYTES = 200;
/** A surrogate without its other half: text that is not valid Unicode. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Code points, so that a character outside the BMP counts once. */
function charCount(s: string) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // Both callers refuse a lone surrogate first, so a low one follows each high one and nothing
    // else; past the end charCodeAt gives NaN, which is no low surrogate.
    // Stryker disable next-line LogicalOperator,ArithmeticOperator: only a high surrogate has a low one after it
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      // Stryker disable next-line LogicalOperator: in valid text a high surrogate's next unit is a low one
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

/** `1,240` */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * Why `name` is not a name `vimma_save` takes, or null (behaviour 6): a base name of at most
 * MAX_SAVE_NAME characters ending in one of the seven extensions, written in lower case; no path
 * separator, no leading dot, no control character.
 */
export function saveNameProblem(name: unknown): string | null {
  if (typeof name !== "string" || name === "") return "name must be a file name";
  if (/[/\\]/.test(name)) return "name must be a file name, with no path separator";
  if (name.startsWith(".")) return "name must not start with a dot";
  // A leading dash reads as an option to a command run on the folder's files (`rm *`).
  if (name.startsWith("-")) return "name must not start with a dash";
  if (NAME_HIDDEN.test(name)) {
    return "name must not hold a control character, an invisible character or whitespace other than a space";
  }
  if (LONE_SURROGATE.test(name)) return "name must be valid Unicode";
  if (charCount(name) > MAX_SAVE_NAME) return `name must be at most ${MAX_SAVE_NAME} characters`;
  if (new TextEncoder().encode(name).length > MAX_SAVE_NAME_BYTES) {
    return `name must be at most ${MAX_SAVE_NAME_BYTES} bytes in UTF-8`;
  }
  if (/^ | {2}| \.[^.]*$/.test(name)) {
    return "name must not start with a space, hold two in a row or end in one before its extension";
  }
  if (!SAVE_EXTENSIONS.some((e) => name.endsWith(e))) return ALLOWED;
  return null;
}

/** The types `save_as` writes an API reply as (docs/specs/agent-export.md behaviour 13). */
const SAVE_AS_EXTENSIONS = Object.freeze([".csv", ".json"]);

/**
 * Why `name` is not a name `save_as` on `vimma_api_call` takes, or null (behaviour 13): a name
 * under behaviour 6's rules that ends in `.csv` or `.json`.
 */
export function saveAsProblem(name: unknown): string | null {
  const problem = saveNameProblem(name);
  if (problem && problem !== ALLOWED) return `save_as: ${problem}`;
  if (typeof name !== "string" || !SAVE_AS_EXTENSIONS.some((e) => name.endsWith(e))) {
    return "save_as must end in .csv or .json";
  }
  return null;
}

/** What `save_as` on `vimma_screenshot` takes (agent-browser-parity P19). */
const PNG_ONLY = "save_as must be a file name ending in .png";

/** The type a saved screenshot is written as (agent-browser-parity P19). */
export const SCREENSHOT_SAVE_TYPE = "image/png";

/**
 * The largest PNG a saved screenshot may be, in bytes (agent-browser-parity P19): a viewport of
 * at most 1,280 by 16,384 pixels, whose PNG may still be larger on a page of noise (a canvas
 * or video the page draws); a bound on what one question writes to disk.
 */
export const SCREENSHOT_SAVE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Why `name` is not a name `save_as` on `vimma_screenshot` takes, or null (agent-browser-parity
 * P19): a name under behaviour 6's rules (a base name, no path separator, no leading dot or dash,
 * no hidden character, at most 100 characters) that ends in `.png`, in lower case.
 */
export function screenshotSaveAsProblem(name: unknown): string | null {
  if (typeof name !== "string" || name === "") return PNG_ONLY;
  const problem = saveNameProblem(name);
  if (problem && problem !== ALLOWED) return `save_as: ${problem}`;
  return name.endsWith(".png") ? null : PNG_ONLY;
}

/** `1280 x 800 pixels` */
const pixelsText = (width: number, height: number) => `${width} x ${height} pixels`;

/**
 * What a saved screenshot's question, notices and `:mcp log` row show (agent-browser-parity P19):
 * the page's site, the name Vimma will use, the type, the size in bytes and pixels, which part of
 * the page or what is drawn on it, and the folder as shown. No `whole`: an image has no text for `:mcp request` to show.
 */
export function screenshotSaveWhat({
  name,
  bytes,
  width,
  height,
  dir,
  screenshotOf,
  part,
}: {
  name: string;
  bytes: number;
  width: number;
  height: number;
  dir: string;
  screenshotOf: string;
  /** `element sd` for a label's crop, `with labels` for drawn labels */
  part?: string;
}) {
  return {
    name,
    type: SCREENSHOT_SAVE_TYPE,
    ext: "png",
    size: bytes,
    width,
    height,
    dir,
    screenshotOf,
    ...(part ? { part } : {}),
    detail: `"${name}" ${SCREENSHOT_SAVE_TYPE} ${formatBytes(bytes)}, ${pixelsText(width, height)}`,
  };
}

/** A saved screenshot's result line, with the name Vimma used (agent-browser-parity P19). */
export function screenshotSavedLine({
  name,
  bytes,
  width,
  height,
  dir,
}: {
  name: string;
  bytes: number;
  width: number;
  height: number;
  dir: string;
}) {
  return `saved ${name} (${pixelsText(width, height)}, ${formatBytes(bytes)}) to ${dir}`;
}

/** `name`: one saveNameProblem accepted, so its extension is a SaveExt. */
const extOf = (name: string) => name.slice(name.lastIndexOf(".") + 1);

/**
 * The name Vimma tries `n`-th for `name` (behaviour 8): the name itself, then `prices (1).csv`,
 * `prices (2).csv` and so on, so that a file in use is never replaced. `name`: one
 * saveNameProblem accepted.
 */
export function saveCandidate(name: string, n: number) {
  if (n === 0) return name;
  const dot = name.lastIndexOf(".");
  return `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
}

const isScalar = (v: unknown): v is string | number | boolean | null =>
  v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A spreadsheet may read a cell that starts with one of these as a formula (behaviour 10): the
 * spec's `=`, `+`, `-`, `@`, tab and carriage return, and the line feed and full-width `＝`, `＋`,
 * `－` and `＠` that OWASP's "CSV Injection" page lists as of 2026-11-29. A `.tsv` cell cannot
 * hold the three whitespace characters, which it refuses.
 */
const CSV_FORMULA = /^[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/;
// A spreadsheet strips a `.tsv` cell's surrounding quotes, as a `.csv` one's, before it reads
// the rest: `"=1+1"` would run too (the review of Delivery 2).
const TSV_FORMULA = /^[=+\-@"\uff1d\uff0b\uff0d\uff20]/;

/**
 * Rows as arrays of scalars: objects take the first object's keys as a header row (behaviour
 * 6). A later object with a key the first lacks is refused, so no value is dropped unseen.
 */
function tableOf(rows: unknown): { header: string[] | null; body: unknown[][] } {
  if (!Array.isArray(rows)) {
    throw new SaveError(`content for a table must be an array of rows ${KINDS}`);
  }
  if (rows.length === 0) throw new SaveError("content must hold at least one row");
  const objects = isRecord(rows[0]);
  if (!rows.every((r) => (objects ? isRecord(r) : Array.isArray(r)))) {
    throw new SaveError("rows must be all arrays or all objects");
  }
  const scalars = "each row must be an array of scalars or an object of scalars";
  if (!objects) {
    for (const r of rows as unknown[][]) {
      if (!r.every(isScalar)) throw new SaveError(scalars);
    }
    return { header: null, body: rows as unknown[][] };
  }
  const records = rows as Record<string, unknown>[];
  const header = Object.keys(records[0] ?? {});
  const known = new Set(header);
  const body = records.map((r, i) => {
    for (const [k, v] of Object.entries(r)) {
      if (!isScalar(v)) throw new SaveError(scalars);
      if (!known.has(k)) {
        throw new SaveError(
          `row ${i + 1} has a key "${k.slice(0, 40)}" that the first row lacks: the first ` +
            "object's keys are the columns",
        );
      }
    }
    return header.map((k) => (Object.hasOwn(r, k) ? r[k] : null));
  });
  return { header, body };
}

/**
 * A cell's text: a number as the number, a string with `'` before a formula character, an
 * empty cell for null.
 */
function cellText(v: unknown, formula: RegExp) {
  if (v === null || v === undefined) return "";
  if (typeof v !== "string") return String(v);
  return formula.test(v) ? `'${v}` : v;
}

/**
 * A CSV file from rows (behaviour 10): RFC 4180 quoting, `\r\n` line ends. Every string cell is
 * quoted, not only one with a comma, a quote or a line end, because a spreadsheet set to split
 * on `;` or a tab (Excel in a locale whose list separator is `;`) would otherwise cut
 * `x;=cmd` into a second cell that starts a formula; every spreadsheet keeps a quoted cell whole.
 */
export function csvText(rows: unknown) {
  const { header, body } = tableOf(rows);
  const cell = (v: unknown) => {
    const t = cellText(v, CSV_FORMULA);
    return typeof v === "string" ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [...(header ? [header] : []), ...body].map((r) => `${r.map(cell).join(",")}\r\n`).join("");
}

/**
 * A TSV file from rows (behaviour 10): cells joined by a tab, `\n` line ends, no quoting, which
 * `text/tab-separated-values` does not have; a cell that would need it is refused.
 */
export function tsvText(rows: unknown) {
  const { header, body } = tableOf(rows);
  const cell = (v: unknown) => {
    const t = cellText(v, TSV_FORMULA);
    if (/[\t\r\n]/.test(t)) {
      throw new SaveError(
        "a .tsv cell must not hold a tab or a line break: use .csv, which can quote it",
      );
    }
    return t;
  };
  return [...(header ? [header] : []), ...body].map((r) => `${r.map(cell).join("\t")}\n`).join("");
}

/** Namespaces whose elements a browser runs or a parser follows (decision 15), in lower case. */
const XML_NAMESPACES = Object.freeze([
  "w3.org/1999/xhtml",
  "w3.org/2000/svg",
  "w3.org/1999/xsl/transform",
  "xinclude",
]);

/**
 * Why an `.xml` text is refused, or null (behaviour 9, decision 15): a document type
 * declaration or entity, a processing instruction other than the XML declaration at its start,
 * a namespace a browser runs or a parser follows, or `&` in a namespace's value. A scan of the
 * text, in any case and anywhere, comments and CDATA included: it may refuse a harmless file,
 * never let one of these through.
 */
export function xmlProblem(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes("<!doctype") || lower.includes("<!entity")) {
    return "an .xml file must not hold a document type declaration (<!DOCTYPE or <!ENTITY)";
  }
  const declared = /^<\?xml\s/.test(lower);
  // Vimma writes UTF-8: a declaration naming another encoding (UTF-7 above all) makes a parser
  // read the bytes as text the scan below never saw.
  const declaration = declared ? lower.slice(0, lower.indexOf("?>") + 1 || undefined) : "";
  const encoding = /\bencoding\s*=\s*(["'])(utf-?8)\1/.exec(declaration);
  if (declaration.includes("encoding") && !encoding) {
    return "an .xml file must declare no encoding but UTF-8, which Vimma writes";
  }
  for (let at = lower.indexOf("<?"); at !== -1; at = lower.indexOf("<?", at + 2)) {
    if (!(at === 0 && declared)) {
      return "an .xml file must not hold a processing instruction other than the XML declaration at its start";
    }
  }
  if (XML_NAMESPACES.some((ns) => lower.includes(ns))) {
    return "an .xml file must not name the XHTML, SVG, XSLT or XInclude namespace";
  }
  const attr = /xmlns(?::[^\s=>]*)?\s*=\s*(["'])([\s\S]*?)\1/g;
  for (const m of lower.matchAll(attr)) {
    if ((m[2] ?? "").includes("&")) return "an .xml namespace's value must not hold &";
  }
  return null;
}

/** How deep a `.json` value may nest: far more than a table or a note needs. */
export const MAX_DEPTH = 64;

/**
 * Checks a JSON value without recursion, before it is serialised: every string (keys included)
 * as checkString does, every number finite, at most MAX_DEPTH levels; and returns a lower bound
 * of the characters `JSON.stringify(value, null, 2)` writes (each string's own, and two spaces
 * of indent a level for each element), so that a value whose text would pass `maxChars` is
 * refused before it is built. A deep value grows that text with the square of its depth.
 * A table's text has no indent, so for one only the strings count. `limit`: the cap's words.
 */
function checkValue(
  value: unknown,
  maxChars: number,
  { indent, limit }: { indent: boolean; limit: string | undefined },
) {
  const stack: [unknown, number][] = [[value, 0]];
  let chars = 0;
  const add = (n: number) => {
    chars += n;
    if (chars > maxChars) throw new SaveError(tooLong(chars, maxChars, "at least ", limit));
  };
  while (stack.length) {
    const [v, depth] = stack.pop()!;
    if (depth > MAX_DEPTH)
      throw new SaveError(`content must not be nested deeper than ${MAX_DEPTH}`);
    if (indent) add(2 * depth);
    if (typeof v === "string") {
      checkString(v);
      add(v.length);
    } else if (typeof v === "number" && !Number.isFinite(v)) {
      throw new SaveError("a number must be finite");
    } else if (Array.isArray(v)) {
      for (const x of v) stack.push([x, depth + 1]);
    } else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) {
        checkString(k);
        add(k.length);
        stack.push([x, depth + 1]);
      }
    }
  }
}

/** `limit`: what sets the cap, as the refusal names it. */
// Stryker disable next-line StringLiteral: every caller passes atLeast
const tooLong = (chars: number, maxChars: number, atLeast = "", limit = SAVE_LIMIT) =>
  `the file would hold ${atLeast}${grouped(chars)} characters, more than ${limit} ` +
  `(${grouped(maxChars)})`;

/** The words of `vimma_save`'s size cap, as its refusal names it. */
const SAVE_LIMIT = "[mcp] save_max_chars allows";

function checkString(s: string) {
  if (TEXT_CONTROL.test(s)) {
    throw new SaveError(
      "the text must not hold a NUL or a control character other than tab, line feed and carriage return",
    );
  }
  if (LONE_SURROGATE.test(s)) throw new SaveError("the text must be valid Unicode");
}

/** The number of lines in `text`: a last line without its line end counts. */
function lineCount(text: string) {
  if (text === "") return 0;
  const breaks = text.match(/\r\n|\n|\r/g)?.length ?? 0;
  return /(\r\n|\n|\r)$/.test(text) ? breaks : breaks + 1;
}

/**
 * `ext`: a SaveExt, typed as the string it is sliced from; `rows`: a table's data rows (its header
 * not counted), null for any other type.
 */
export type PreparedSave = {
  name: string;
  ext: string;
  type: string;
  text: string;
  rows: number | null;
  lines: number;
  bytes: number;
};

/**
 * The text Vimma will write for `vimma_save(name, content)`, checked (behaviours 6, 9 and 10):
 * a SaveError, whose message is the tool error, for any refusal before the question.
 * `maxChars`: `[mcp] save_max_chars`, or `save_as`'s own cap with `limit`, the words its refusal
 * names it by.
 */
export function prepareSave(
  name: unknown,
  content: unknown,
  { maxChars, limit }: { maxChars: number; limit?: string },
): PreparedSave {
  const problem = saveNameProblem(name);
  if (problem) throw new SaveError(problem);
  const file = name as string;
  const ext = extOf(file);
  let text: string;
  let rows: number | null = null;
  if (ext === "csv" || ext === "tsv") {
    if (!Array.isArray(content)) {
      throw new SaveError(`content for .${ext} must be an array of rows ${KINDS}`);
    }
    checkValue(content, maxChars, { indent: false, limit });
    text = ext === "csv" ? csvText(content) : tsvText(content);
    rows = content.length;
  } else if (ext === "json") {
    if (content === undefined)
      throw new SaveError(`content for .json must be a JSON value ${KINDS}`);
    checkValue(content, maxChars, { indent: true, limit });
    text = `${JSON.stringify(content, null, 2)}\n`;
  } else {
    if (typeof content !== "string") {
      throw new SaveError(`content for .${ext} must be a string ${KINDS}`);
    }
    text = content;
  }
  checkString(text);
  const chars = charCount(text);
  if (chars > maxChars) {
    throw new SaveError(tooLong(chars, maxChars, "", limit));
  }
  if (ext === "xml") {
    const why = xmlProblem(text);
    if (why) throw new SaveError(why);
  }
  return {
    name: file,
    ext,
    type: TYPES[ext as SaveExt],
    text,
    rows,
    lines: lineCount(text),
    bytes: new TextEncoder().encode(text).length,
  };
}

/** `38 rows` or `12 lines`. */
const measure = ({ rows, lines }: { rows: number | null; lines: number }) =>
  rows === null
    ? `${grouped(lines)} line${lines === 1 ? "" : "s"}`
    : `${grouped(rows)} row${rows === 1 ? "" : "s"}`;

/**
 * What a save's question, notices and `:mcp log` row show (behaviours 7 and 11): the name Vimma
 * will use, the type, the size, the rows or lines and the folder; `whole`, the text, is for
 * `:mcp request` alone, and `detail`, the log row's words, never holds it. `dir` as shown.
 */
export function saveWhat(p: PreparedSave, { name, dir }: { name: string; dir: string }) {
  return {
    name,
    type: p.type,
    ext: p.ext,
    size: p.bytes,
    rows: p.rows,
    lines: p.lines,
    dir,
    whole: p.text,
    detail: `"${name}" ${p.type} ${formatBytes(p.bytes)}, ${measure(p)}`,
  };
}

/** A whole number of at least 1. */
const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1;

/** The size and count in a question: `4.2 kB, 38 rows`, or a screenshot's `1280 x 800 pixels`. */
export function saveMeasure(w: {
  size?: unknown;
  rows?: unknown;
  lines?: unknown;
  width?: unknown;
  height?: unknown;
}) {
  // A saved screenshot (agent-browser-parity P19) is measured in pixels, not lines.
  if (isCount(w.width) && isCount(w.height)) {
    return `${formatBytes(Number(w.size ?? -1))}, ${pixelsText(w.width, w.height)}`;
  }
  const rows = typeof w.rows === "number" ? w.rows : null;
  const lines = typeof w.lines === "number" ? w.lines : 0;
  return `${formatBytes(Number(w.size ?? -1))}, ${measure({ rows, lines })}`;
}

type SavedFile = { name: string; rows: number | null; lines: number; bytes: number; dir: string };

/** The tool's result, one line with the name Vimma used (behaviour 11). */
export function saveResultLine({ name, rows, lines, bytes, dir }: SavedFile) {
  return `saved ${name} (${measure({ rows, lines })}, ${formatBytes(bytes)}) to ${dir}`;
}
