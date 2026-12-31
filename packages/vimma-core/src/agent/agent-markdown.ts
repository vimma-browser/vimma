/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The subset of Markdown the chat window draws in an agent's reply (docs/specs/builtin-agent.md
// Behaviour 13, security.md M42): paragraphs, bold, italic, struck text, inline code, code
// blocks, bullet and numbered lists, headings, block quotes, rules and tables, read into a small
// tree whose leaves are plain strings. Nothing in the tree is markup: HTML stays the characters
// it was, a link keeps its URL as text for the window to show beside it, and an image is only
// its description and its URL, so the window builds the reply from text nodes and fixed
// elements and nothing the model wrote can load, run or be followed. The model's text can carry
// what a page wrote, so every part is bounded: a block quote or an emphasis nests at most
// MAX_DEPTH deep, a list's depth is clamped, a table keeps MAX_COLUMNS and MAX_ROWS and a reply
// MAX_CELLS cells in all, every search for a closing mark runs at most once per mark kind and
// position, and no pattern can backtrack over a line, so a reply parses in linear time.

/** `link`: shown as its text and its URL, never followed; `image`: never loaded. */
export type Inline =
  | { type: "text"; text: string }
  | { type: "strong" | "em" | "del"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; children: Inline[]; url: string }
  | { type: "image"; alt: string; url: string }
  | { type: "br" };
/** `marker`: `•`, or the number as written (`3.`); `depth` 0 to MAX_LIST_DEPTH. */
export type ListItem = { depth: number; marker: string; children: Inline[] };
export type Align = "left" | "center" | "right" | null;
/** `more`: rows past MAX_ROWS left out; `cut`: columns past MAX_COLUMNS left out. */
export type Block =
  | { type: "p"; children: Inline[] }
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "code"; lang: string; text: string }
  | { type: "list"; items: ListItem[] }
  | { type: "quote"; children: Block[] }
  | { type: "hr" }
  | {
      type: "table";
      align: Align[];
      head: Inline[][];
      rows: Inline[][][];
      more: number;
      cut: boolean;
    };

/** How deep block quotes and emphasis nest before the rest is read as text. */
export const MAX_DEPTH = 4;
/** The deepest a list item is drawn; a deeper one is drawn at this depth. */
export const MAX_LIST_DEPTH = 5;
/** A table's columns and body rows the window draws; `y` still copies the whole reply. */
export const MAX_COLUMNS = 24;
export const MAX_ROWS = 200;
/**
 * The table cells a reply draws in all: past it a table keeps fewer rows, and one whose header
 * does not fit is drawn as its text, so a reply of many short rows cannot make millions of
 * elements.
 */
export const MAX_CELLS = 5000;
/** The longest run of backticks that opens a code span. */
const MAX_TICKS = 16;

// CommonMark's escapable characters: the ASCII punctuation.
const PUNCT = /[!-/:-@[-`{-~]/;
// The info after a fence and a heading's closing hashes are read in code: a pattern for either
// ends in two parts that can both take the same characters, and backtracks quadratically over a
// long line that fails.
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const DELIMITER_CELL = /^:?-+:?$/;
// Bounded and without nested repeats, so a failed match costs at most its own length.
const LINK = /\[([^[\]\n]{0,500})\]\(<?([^\s()<>]{1,2048})>?(?:[ \t]+"[^"\n]{0,300}")?\)/y;
/** The characters that may start a mark, an escape, a line break or a link. */
const SPECIAL = /[\\\n`[!<*_~]/g;
const SPACE = /\s/;
const WORD = /[\p{L}\p{N}]/u;
const AUTOLINK = /<((?:https?|ftp|mailto):[^\s<>]{1,2048})>/iy;

/**
 * A reply's Markdown read into blocks; `text` is already the window's plain text (chatText).
 */
export function parseMarkdown(text: string): Block[] {
  return blocks(String(text ?? "").split("\n"), 0, { cells: MAX_CELLS });
}

const blank = (line: string) => !line.trim();

/** A table row's cells: split at each `|` not escaped, the row's outer pipes dropped. */
function cells(line: string) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) {
    // A closing pipe is escaped only by an odd run of backslashes before it.
    let n = 0;
    while (row[row.length - 2 - n] === "\\") n++;
    if (n % 2 === 0) row = row.slice(0, -1);
  }
  const out: string[] = [];
  let cell = "";
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (ch === "\\" && i + 1 < row.length) {
      cell += ch + row[++i];
    } else if (ch === "|") {
      out.push(cell.trim());
      cell = "";
    } else {
      cell += ch;
    }
  }
  out.push(cell.trim());
  return out;
}

/** A fence line's parts, or null: the info after a backtick fence holds no backtick. */
function fenceOf(line: string): { indent: string; mark: string; lang: string } | null {
  const m = FENCE.exec(line);
  if (!m) return null;
  // Stryker disable next-line StringLiteral: FENCE's three groups always take part in a match
  const [, indent = "", mark = "", info = ""] = m;
  if (mark[0] === "`" && info.includes("`")) return null;
  // Stryker disable next-line StringLiteral: split() always gives a first part
  return { indent, mark, lang: info.trim().split(/\s/)[0] ?? "" };
}

/** A heading line's level and title, or null; closing hashes after a space go. */
function headingOf(line: string) {
  const m = HEADING.exec(line);
  if (!m) return null;
  let title = (m[2] ?? "").trimEnd();
  let j = title.length;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: title[-1] is undefined, no
  // hash, so the bound only skips that read
  while (j > 0 && title[j - 1] === "#") j--;
  if (j === 0 || title[j - 1] === " " || title[j - 1] === "\t") title = title.slice(0, j).trimEnd();
  // Stryker disable next-line StringLiteral: HEADING's first group always takes part in a match
  return { level: (m[1] ?? "#").length, title };
}

/**
 * Whether `line` and `next` start a table: a header row with a pipe, then a delimiter row of
 * as many cells (GitHub's tables).
 */
function tableStart(line: string, next: string | undefined) {
  if (
    next === undefined ||
    !line.includes("|") ||
    // Stryker disable next-line StringLiteral: only a shortcut: every DELIMITER_CELL holds a
    // dash, so a row without one fails the test below
    !next.includes("-")
  )
    return false;
  const delims = cells(next);
  return delims.length === cells(line).length && delims.every((c) => DELIMITER_CELL.test(c));
}

function startsBlock(line: string, next: string | undefined, depth: number) {
  return (
    !!fenceOf(line) ||
    !!headingOf(line) ||
    RULE.test(line) ||
    ITEM.test(line) ||
    (depth < MAX_DEPTH && QUOTE.test(line)) ||
    tableStart(line, next)
  );
}

/** `depth`: of block quotes around the lines; `budget`: table cells the reply may still draw. */
function blocks(lines: string[], depth: number, budget: { cells: number }): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (blank(line)) {
      i++;
      continue;
    }
    const fence = fenceOf(line);
    if (fence) {
      const { indent, mark, lang } = fence;
      const close = new RegExp(`^\\s*${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
      const body: string[] = [];
      i++;
      // An unclosed fence runs to the reply's end, as CommonMark reads it.
      while (i < lines.length && !close.test(lines[i]!)) {
        const l = lines[i]!;
        body.push(l.startsWith(indent) ? l.slice(indent.length) : l.trimStart());
        i++;
      }
      i++;
      out.push({ type: "code", lang, text: body.join("\n") });
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      out.push({ type: "heading", level: heading.level, children: inlines(heading.title, 0) });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ type: "hr" });
      i++;
      continue;
    }
    if (depth < MAX_DEPTH && QUOTE.test(line)) {
      const inner: string[] = [];
      // Stryker disable next-line ConditionalExpression,EqualityOperator: past the end the line
      // reads as "undefined", which QUOTE does not match
      for (let m; i < lines.length && (m = QUOTE.exec(lines[i]!)); i++) {
        // Stryker disable next-line StringLiteral: QUOTE's group always takes part in a match
        inner.push(m[1] ?? "");
      }
      out.push({ type: "quote", children: blocks(inner, depth + 1, budget) });
      continue;
    }
    if (tableStart(line, lines[i + 1])) {
      i = table(lines, i, out, budget);
      continue;
    }
    if (ITEM.test(line)) {
      i = list(lines, i, out, depth);
      continue;
    }
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length) {
      const l = lines[i]!;
      if (blank(l) || startsBlock(l, lines[i + 1], depth)) break;
      para.push(l.trim());
      i++;
    }
    out.push({ type: "p", children: inlines(para.join("\n"), 0) });
  }
  return out;
}

/**
 * A table from its header at `start`, within the reply's cell budget; returns the line after it.
 */
function table(lines: string[], start: number, out: Block[], budget: { cells: number }) {
  const head = cells(lines[start]!);
  const columns = Math.min(head.length, MAX_COLUMNS);
  let end = start + 2;
  while (end < lines.length) {
    const l = lines[end]!;
    if (blank(l) || !l.includes("|")) break;
    end++;
  }
  if (budget.cells < columns * 2) {
    out.push({ type: "p", children: inlines(lines.slice(start, end).join("\n"), 0) });
    return end;
  }
  budget.cells -= columns;
  const align: Align[] = cells(lines[start + 1]!)
    .slice(0, columns)
    .map((c) =>
      c.startsWith(":") && c.endsWith(":")
        ? "center"
        : c.endsWith(":")
          ? "right"
          : c.startsWith(":")
            ? "left"
            : null,
    );
  const fit = (row: string[]) =>
    Array.from({ length: columns }, (_, c) => inlines(row[c] ?? "", 0));
  const rows: Inline[][][] = [];
  let more = 0;
  for (let i = start + 2; i < end; i++) {
    if (rows.length < MAX_ROWS && budget.cells >= columns) {
      rows.push(fit(cells(lines[i]!)));
      budget.cells -= columns;
    } else {
      more++;
    }
  }
  out.push({ type: "table", align, head: fit(head), rows, more, cut: head.length > columns });
  return end;
}

/**
 * A list from its first item at `start`, nested by indentation; returns the line after it.
 * Lines indented under an item continue it; a blank line ends the list unless an item or an
 * indented line follows.
 */
function list(lines: string[], start: number, out: Block[], depth: number) {
  const items: ListItem[] = [];
  /** The indents of the open levels, outermost first. */
  const levels: number[] = [];
  let item: { depth: number; marker: string; text: string[] } | null = null;
  const close = () => {
    if (item) {
      items.push({
        depth: item.depth,
        marker: item.marker,
        children: inlines(item.text.join("\n"), 0),
      });
    }
    item = null;
  };
  let i = start;
  while (i < lines.length) {
    const l = lines[i]!;
    const m = ITEM.exec(l);
    if (m && !RULE.test(l)) {
      const [
        ,
        // Stryker disable next-line StringLiteral: ITEM's first group always takes part in a match
        spaces = "",
        // Stryker disable next-line StringLiteral: as does its second
        mark = "",
        rest = "",
      ] = m;
      const indent = spaces.length;
      // Stryker disable next-line EqualityOperator: popping the level of the same indent pushes it
      // again just below, so the levels end the same
      while (levels.length && indent < levels[levels.length - 1]!) {
        levels.pop();
      }
      if (!levels.length || indent > levels[levels.length - 1]!) {
        levels.push(indent);
      }
      close();
      item = {
        depth: Math.min(levels.length - 1, MAX_LIST_DEPTH),
        marker: /^\d/.test(mark) ? mark : "•",
        text: [rest.trim()],
      };
      i++;
      continue;
    }
    if (blank(l)) {
      // A blank line between items, or before an indented paragraph of the item, keeps the
      // list open.
      let j = i;
      while (j < lines.length && blank(lines[j]!)) j++;
      const next = lines[j];
      // Stryker disable next-line ConditionalExpression: without a next line, "undefined" matches
      // neither pattern, so the list ends all the same
      if (next === undefined || !(ITEM.test(next) || /^ {2,}\S/.test(next))) break;
      if (!ITEM.test(next) && item && !fenceOf(next)) item.text.push("");
      i = j;
      continue;
    }
    // An indented line continues the item; a fence or any other block ends the list.
    if (!/^ {2,}\S/.test(l) || fenceOf(l) || !item) break;
    if (startsBlock(l.trim(), lines[i + 1], depth) && !ITEM.test(l)) break;
    item.text.push(l.trim());
    i++;
  }
  close();
  out.push({ type: "list", items });
  return i;
}

/**
 * A mark kind's key: its character's code and its length, at most MAX_TICKS (a longer run would
 * share another mark's key, so the caller checks the length first).
 */
// Stryker disable next-line ArithmeticOperator: with these marks (` [ * _ ~) and lengths, no two kinds share a key under these operators either
const kind = (ch: string, n: number) => ch.charCodeAt(0) * (MAX_TICKS + 1) + n;
const LINK_KIND = kind("[", 1);
// Stryker disable next-line ConditionalExpression: only the character after a run at the text's end
// is undefined, and an opener there finds no closer, so it stays text either way
const space = (ch: string | undefined) => ch === undefined || SPACE.test(ch);
const word = (ch: string | undefined) => ch !== undefined && WORD.test(ch);

/**
 * A paragraph's or a cell's text read into inline parts. `depth`: emphasis around it; at
 * MAX_DEPTH a mark is read as text. Each closing search remembers when it found none, so the
 * next opener of that kind does not search again.
 *
 * A reply of marks that stay text makes no garbage per mark (no match object, key string or
 * regex literal): 5 to 40 MB of it for 400,000 characters made V8 grow its young generation
 * while the parse ran (#1844).
 */
function inlines(s: string, depth: number): Inline[] {
  const out: Inline[] = [];
  // Literal text is kept as the span of `s` from `from` to the current point, cut out once when
  // a part or an escape ends it: a string grown a character at a time, or millions of pieces,
  // would slow the parse down more than linearly.
  let from = 0;
  /** Text before `from`, from spans an escape ended. */
  const pieces: string[] = [];
  /**
   * Mark kinds with no closer after the point their search started, keyed by a number (the
   * mark's character code and its length), which a string key would allocate per mark.
   */
  const none = new Set<number>();
  /** Where the last search found a `](`; -2 before any search. */
  // Stryker disable next-line UnaryOperator: closeAt only saves searches: LINK.exec reads every link, and none is set only when no `](` is left
  let closeAt = -2;
  /** Ends the text at `to` and adds `part` after it. */
  const add = (to: number, part: Inline) => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: `to` is never before
    // `from`, and an empty piece joins to nothing
    if (to > from) pieces.push(s.slice(from, to));
    const t = pieces.join("");
    if (t) out.push({ type: "text", text: t });
    pieces.length = 0;
    out.push(part);
  };
  const runAt = (at: number) => {
    const ch = s[at];
    let n = 0;
    while (s[at + n] === ch) n++;
    return n;
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "\\" && PUNCT.test(s[i + 1] ?? "")) {
      // Stryker disable next-line ConditionalExpression,EqualityOperator: as in add(), an empty
      // piece joins to nothing
      if (i > from) pieces.push(s.slice(from, i));
      pieces.push(s[i + 1]!);
      i += 2;
      from = i;
      continue;
    }
    if (ch === "\n") {
      add(i, { type: "br" });
      from = ++i;
      continue;
    }
    if (ch === "`") {
      const n = runAt(i);
      const key = kind(ch, n);
      // A run longer than MAX_TICKS is text: one search per run length would otherwise make
      // runs of 1, 2, 3… backticks quadratic.
      let j = n > MAX_TICKS || none.has(key) ? -1 : i + n;
      for (; j !== -1;) {
        j = s.indexOf("`", j);
        if (j === -1) break;
        const m = runAt(j);
        if (m === n) break;
        j += m;
      }
      if (j === -1) {
        // Stryker disable next-line CallExpression: none only saves searches that would find no closer
        if (n <= MAX_TICKS) none.add(key);
        i += n;
        continue;
      }
      let code = s.slice(i + n, j).replace(/\n/g, " ");
      // Stryker disable next-line ConditionalExpression,EqualityOperator: a span of two or fewer
      // characters with a space at each end is all spaces, which trim() refuses
      if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim()) {
        code = code.slice(1, -1);
      }
      add(i, { type: "code", text: code });
      from = i = j + n;
      continue;
    }
    // Stryker disable next-line ConditionalExpression,LogicalOperator: LINK is sticky and starts
    // with `[`, so read at any other character it matches nothing, and a `](` search past it only
    // marks links as gone when none is left
    if ((ch === "[" || (ch === "!" && s[i + 1] === "[")) && !none.has(LINK_KIND)) {
      const at = ch === "!" ? i + 1 : i;
      LINK.lastIndex = at;
      const m = LINK.exec(s);
      if (m) {
        // Stryker disable next-line StringLiteral: LINK's two groups always take part in a match
        const [whole, label = "", url = ""] = m;
        add(
          i,
          ch === "!"
            ? { type: "image", alt: label, url }
            : { type: "link", children: inlines(label, depth + 1), url },
        );
        from = i = at + whole.length;
        continue;
      }
      // The next `](` is searched for again only once the scan has passed it, so a single one
      // at the reply's end does not make every `[` before it search to the end.
      // Stryker disable next-line EqualityOperator,StringLiteral: closeAt only saves searches: LINK.exec reads every link, and none is set only when no `](` is left
      if (closeAt < i) closeAt = s.indexOf("](", i);
      if (closeAt === -1) none.add(LINK_KIND);
    }
    // Stryker disable next-line ConditionalExpression: AUTOLINK is sticky and starts with `<`
    if (ch === "<") {
      AUTOLINK.lastIndex = i;
      const m = AUTOLINK.exec(s);
      if (m) {
        // Stryker disable next-line StringLiteral: AUTOLINK's group always takes part in a match
        const url = m[1] ?? "";
        add(i, { type: "link", children: [{ type: "text", text: url }], url });
        from = i += m[0].length;
        continue;
      }
    }
    if ((ch === "*" || ch === "_" || ch === "~") && depth < MAX_DEPTH) {
      const n = runAt(i);
      // Stryker disable next-line StringLiteral,ConditionalExpression: a tilde run opens only at length 2, where Math.min gives 2 too
      const len = ch === "~" ? 2 : Math.min(n, 3);
      const opens =
        // Stryker disable next-line StringLiteral,ConditionalExpression: n === len below holds a tilde run to length 2 as well
        (ch !== "~" || n === 2) &&
        !space(s[i + n]) &&
        // An underscore inside a word (snake_case) is a letter, as GitHub reads it.
        (ch !== "_" || !word(s[i - 1]));
      const key = kind(ch, len);
      if (opens && n === len && !none.has(key)) {
        let j = i + n;
        let found = -1;
        // Stryker disable next-line EqualityOperator: indexOf from the text's end finds nothing
        while (j < s.length) {
          j = s.indexOf(ch, j);
          if (j === -1) break;
          const m = runAt(j);
          if (m === len && !space(s[j - 1]) && (ch !== "_" || !word(s[j + m]))) {
            found = j;
            break;
          }
          j += m;
        }
        if (found === -1) {
          none.add(key);
        } else if (
          // Stryker disable next-line ConditionalExpression,EqualityOperator: the search starts at
          // i + n, and a closer right there would have joined the opener's run
          found >
          // Stryker disable next-line ArithmeticOperator: as above, `found` is past i + n, and so
          // past i - n
          i + n
        ) {
          const inner = inlines(s.slice(i + n, found), depth + 1);
          add(
            i,
            ch === "~"
              ? { type: "del", children: inner }
              : len === 3
                ? { type: "strong", children: [{ type: "em", children: inner }] }
                : { type: len === 2 ? "strong" : "em", children: inner },
          );
          from = i = found + len;
          continue;
        }
      }
      i += n;
      continue;
    }
    // Plain text up to the next character that may start a part.
    SPECIAL.lastIndex = i + 1;
    // test(), not exec(): exec() makes a match object for every mark it finds.
    i = SPECIAL.test(s) ? SPECIAL.lastIndex - 1 : s.length;
  }
  // Stryker disable next-line ConditionalExpression,EqualityOperator: an empty piece joins to nothing
  if (s.length > from) pieces.push(s.slice(from));
  const t = pieces.join("");
  if (t) out.push({ type: "text", text: t });
  return out;
}

/**
 * An inline tree's characters, as the window shows them: a link's text, then its URL in
 * parentheses unless the text is the URL; an image as `image: <alt> (<url>)`.
 */
export function inlineText(parts: Inline[]): string {
  return parts
    .map((p) => {
      switch (p.type) {
        case "text":
        case "code":
          return p.text;
        case "br":
          return "\n";
        case "image":
          return imageText(p.alt, p.url);
        case "link": {
          const text = inlineText(p.children);
          return text === p.url ? p.url : `${text} (${p.url})`;
        }
        default:
          return inlineText(p.children);
      }
    })
    .join("");
}

/** How an image shows: never loaded, named by its description and its URL. */
export const imageText = (alt: string, url: string) => `image${alt ? `: ${alt}` : ""} (${url})`;
