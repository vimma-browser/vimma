/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The parts of a page an agent reads instead of its whole text (docs/specs/lean-page-reading.md):
 * the overview (Design 1), a section (Design 3, 4), the passages that hold some words (Design 5)
 * and a range (Design 6). Pure: every part is cut from the text `agent-read` has already
 * extracted, scrubbed and capped, so no part holds anything the whole-text read does not; the
 * browser reads the outline, forms and counts from the live page and wraps the result in the
 * untrusted-content delimiters, since every string in it is the page's.
 */

import { cutTo, markdownInPageLinks } from "./agent-keys.ts";

/**
 * The caps of a part: at most `outline` outline entries (Design 3), `opening` characters of the
 * overview's text (Design 11), `fields` fields in at most `forms` forms (Design 1), `passages`
 * passages of at most `passage` characters a find (Design 5). Headings and captions are cut at
 * `heading` and `caption` code points; `fewSections` is the number of h1-h3 sections under which
 * the outline takes h4 too (Design 3).
 */
export const PAGE_PARTS = Object.freeze({
  outline: 50,
  opening: 1500,
  fields: 32,
  forms: 32,
  passages: 10,
  passage: 400,
  heading: 120,
  caption: 120,
  fewSections: 5,
});

/** The landmarks an outline lists (Design 3). */
const LANDMARKS = new Set(["main", "nav", "search", "form"]);

/**
 * An outline entry as the browser reads it from the live page, in document order: a heading
 * with its level (1 to 6, for h1 to h6) and text, or a landmark with its accessible name.
 */
export type OutlineInput = { level: number; text: string } | { landmark: string; name?: string };

/**
 * An outline entry as an agent gets it: a heading is a section, numbered from 1; a landmark is
 * named but holds no text of its own, since the extracted text marks no landmark.
 */
export type OutlineHeading = { n: number; level: number; heading: string };
export type OutlineLandmark = { landmark: string; name?: string };

/**
 * A field of a form as the browser reads it: its type and caption. Anything else it carries (a
 * value, a label) is never copied (Design 1).
 */
export type FieldInput = { type?: unknown; caption?: unknown };
export type FormInput = { method?: unknown; action?: unknown; fields?: readonly FieldInput[] };

/** Links as text, or with URLs (Design 7), and the tab's URL for links within the page. */
export type TextOptions = { links?: boolean; page?: string };

/** `Number`, whose `isInteger` tells a number. */
type IntegerTest = { isInteger(n: unknown): n is number } & NumberConstructor;

/**
 * White space that collapses to one space: a run of two or more, or one other than a space. A
 * lone space is left alone rather than replaced by itself, which cost a match per word (#1870).
 */
const LOOSE_SPACE = /\s{2,}|[^\S ]/g;

/**
 * A character past Latin-1. NFC leaves a string of U+0000 to U+00FF as it is: each is its own NFC
 * form, and none is a combining mark or the second half of a canonical composition. V8 hands ICU
 * a one-byte string as a fresh UTF-16 copy outside its heap, which for a line of more than 64 Ki
 * characters malloc maps afresh, so each call took a page fault per 4 KiB of it on Linux (#1870).
 */
const PAST_LATIN1 = /[^\0-\xff]/;

/** White space collapsed, NFC, trimmed: how a heading and a line of the text are compared. */
const flat = (s: string) =>
  (PAST_LATIN1.test(s) ? s.normalize("NFC") : s).replace(LOOSE_SPACE, " ").trim();

/**
 * The permalink marks a heading carries before or after its words (Sphinx's `¶`, `#`, `§`, a
 * link symbol). Firefox's extractor keeps a mark the page hides until hover, which the heading's
 * rendered text leaves out, so a heading and its line are compared without them.
 */
const MARK = new Set([..." #¶§🔗⚓"].map((c) => c.codePointAt(0)!));

/**
 * A heading or a line as compared (sectionSpans): flat, without permalink marks at either end.
 * A loop rather than an unanchored `[…]+$`, which backtracks over every run of marks inside a
 * line and takes quadratic time on a page's line of them. It reads code points in place: an
 * array of a line's characters, sliced and joined again, was garbage per character that
 * overflowed V8's young generation on a long line (#1870).
 */
function headingKey(s: string): string {
  const line = flat(s);
  let from = 0;
  let to = line.length;
  // Stryker disable next-line EqualityOperator: at from === to, the line's length, the code point
  // read is undefined, no mark, so the loop stops there either way
  while (from < to) {
    const c = line.codePointAt(from)!;
    if (!MARK.has(c)) break;
    // Stryker disable next-line EqualityOperator: `c` is a mark here, and U+FFFF is none
    from += c > 0xffff ? 2 : 1;
  }
  // Stryker disable next-line EqualityOperator: at to === from every unit left is a mark the
  // first loop took, so cutting `to` back further still slices an empty key
  while (to > from) {
    // The last code point: a surrogate pair when a high surrogate inside the key comes before a
    // low one, as `[...line]` pairs them.
    const low = line.charCodeAt(to - 1);
    // Stryker disable next-line ConditionalExpression,EqualityOperator,ArithmeticOperator: the
    // unit before `from` is a mark the first loop took, BMP or a pair's low half, never a high
    // surrogate; and a pair starting at `from` is no mark, or the first loop would have taken it
    const high = to - 2 >= from ? line.charCodeAt(to - 2) : 0;
    const pair =
      // Stryker disable next-line EqualityOperator: a pair whose low half is 0xdc00 is no mark
      // (U+1F517 is the only mark past the BMP, 0xd83d 0xdd17), nor is that low half read alone
      low >= 0xdc00 &&
      // Stryker disable next-line ConditionalExpression,EqualityOperator: a unit past 0xdfff after
      // a high surrogate would read as that lone high surrogate, and reads as itself here: neither
      // is a mark (the BMP ones lie below U+2700), so the loop stops either way; nor is a pair
      // ending in 0xdfff
      low <= 0xdfff &&
      // Stryker disable next-line EqualityOperator: a pair whose high half is 0xd800 lies below
      // U+10400, where no mark is, nor is that half read alone
      high >= 0xd800 &&
      // Stryker disable next-line ConditionalExpression,EqualityOperator: a unit past 0xdbff before
      // a low surrogate reads as itself, else the low one reads alone: neither is a mark, so the
      // loop stops; nor is a pair starting with 0xdbff
      high <= 0xdbff;
    const c = line.codePointAt(pair ? to - 2 : to - 1)!;
    if (!MARK.has(c)) break;
    to -= pair ? 2 : 1;
  }
  return line.slice(from, to);
}

const clean = (s: unknown, max: number) => cutTo(flat(typeof s === "string" ? s : ""), max);

/**
 * A markdown link's target as Firefox's extractor writes it: its parentheses percent-encoded
 * (escapeMarkdownLink), but white space kept, as a `javascript:` or `mailto:` URL may hold it.
 * Unlike agent-keys' MARKDOWN_TARGET, which reads targets to scrub them, this one only drops
 * them, so it may take one of the page's own `](words)` for a target as well.
 */
const LINK_TARGET = /\]\(([^()\n]*)\)/g;

/** A bracket or parenthesis escaped once, as the extractor escapes a link's text. */
const ESCAPED = /\\([[\]()])/g;

/** How deep links nested in other links' text are unwrapped; deeper ones keep their marks. */
const NESTING = 4;

/**
 * `text` with each markdown link written as its text and each image as its alt text (Design 7).
 * The extractor escapes every bracket and parenthesis of a link's text (DOMExtractor.sys.mjs,
 * escapeMarkdownLink), so a link is an unescaped `[`, text with no unescaped bracket,
 * parenthesis or line break, and `](target)`. A link nested in another link's text is escaped
 * once more, and is unwrapped from the outer link's text in turn. Brackets of the page's prose
 * that are no link stay. Each search back stops at the previous target's `)`, an unescaped mark,
 * so the whole text is read in linear time.
 */
function linksAsText(text: string, depth = 0): string {
  let out = "";
  let from = 0;
  for (const m of text.matchAll(LINK_TARGET)) {
    const close = m.index;
    // Stryker disable next-line ConditionalExpression,EqualityOperator: text[-1] is undefined, no
    // backslash, so the bound only skips that read
    if (close > 0 && text[close - 1] === "\\") continue;
    let open = -1;
    for (let i = close - 1; i >= from; i--) {
      const c = text.charAt(i);
      if (c === "\n") break;
      if ("[]()".includes(c)) {
        // Stryker disable next-line ConditionalExpression,EqualityOperator: as above, text[-1] is
        // no backslash
        if (i > 0 && text[i - 1] === "\\") {
          i--;
          continue;
        }
        if (c === "[") open = i;
        break;
      }
    }
    if (open < 0) continue;
    // Stryker disable next-line ConditionalExpression,EqualityOperator: text[-1] is undefined, no `!`
    const image = open > 0 && text[open - 1] === "!" && text[open - 2] !== "\\";
    const inner = text.slice(open + 1, close).replace(ESCAPED, "$1");
    out += text.slice(from, image ? open - 1 : open);
    out += depth < NESTING ? linksAsText(inner, depth + 1) : inner;
    from = close + m[0].length;
  }
  return out + text.slice(from);
}

/**
 * The text every part is cut from: the extracted text with links as their text, or with their
 * URLs when `links` is true (Design 7). With URLs, a link to the page itself has the page's URL,
 * never `moz-nullprincipal:` (markdownInPageLinks); the whole-text read has done this already,
 * and doing it again changes nothing. Offsets count this text, so they hold for one load of the
 * page read the same way (Design 6).
 */
export function pageText(text: string, { links = false, page = "" }: TextOptions = {}): string {
  return links ? markdownInPageLinks(text, page) : linksAsText(text);
}

/**
 * The outline (Design 3): h1 to h3, and h4 too when there are fewer than `fewSections` h1-h3
 * headings; the landmarks; in document order, at most `outline` entries, the rest counted in
 * `more`. Headings are numbered from 1; an empty heading is left out, since no line of the text
 * can be its own. The browser gives a `form` landmark only when it has an accessible name, as
 * ARIA makes it a landmark only then. Past the cap, the last listed section runs on through the
 * headings left out, so that no text falls outside a section.
 * @returns `texts`, each numbered heading's whole text, uncut, for finding its line
 */
export function pageOutline(input: readonly OutlineInput[]): {
  entries: (OutlineHeading | OutlineLandmark)[];
  texts: string[];
  more: number;
} {
  const isHeading = (e: OutlineInput): e is { level: number; text: string } =>
    "level" in e &&
    Number.isInteger(e.level) &&
    e.level >= 1 &&
    // Stryker disable next-line ConditionalExpression: a level past 4 is past `deepest` too, and
    // the sections count only levels 1 to 3, so it is left out either way
    e.level <= 4 &&
    typeof e.text === "string" &&
    flat(e.text) !== "";
  let sections = 0;
  for (const e of input) if (isHeading(e) && e.level <= 3) sections++;
  const deepest = sections < PAGE_PARTS.fewSections ? 4 : 3;
  const entries: (OutlineHeading | OutlineLandmark)[] = [];
  const texts: string[] = [];
  let kept = 0;
  for (const e of input) {
    if ("level" in e) {
      if (!isHeading(e) || e.level > deepest) continue;
    } else if (!LANDMARKS.has(e.landmark)) continue;
    kept++;
    if (entries.length >= PAGE_PARTS.outline) continue;
    if (isHeading(e)) {
      texts.push(flat(e.text));
      entries.push({ n: texts.length, level: e.level, heading: clean(e.text, PAGE_PARTS.heading) });
    } else {
      const name = clean(e.name, PAGE_PARTS.heading);
      entries.push({ landmark: e.landmark, ...(name ? { name } : {}) });
    }
  }
  return { entries, texts, more: kept - entries.length };
}

/** The first of `sorted` (ascending) at or after `from`, or null; a binary search. */
function firstFrom(sorted: readonly number[], from: number): number | null {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  return sorted[lo] ?? null;
}

/**
 * Where each numbered heading's section starts and how long it is (Design 4): a section runs
 * from its heading's line to the next found heading's line. A heading's line is a whole line of
 * its words. Lines are searched in order, each heading after the one before it; a heading no
 * line matches (boilerplate Reader View removed) has an empty section at the place it would be.
 * So has a heading whose first line from there lies past every line of two or more later
 * headings, because taking it would leave those headings without a line, more than the one
 * heading left empty instead: the line is most likely a later one with the same words (a
 * caption, a heading that recurs) and the heading's own was dropped. With one such heading,
 * either choice leaves one empty, and the heading takes its line. Lines are compared as their
 * link text, so a heading that is a link is found in a text that keeps URLs.
 */
function sectionSpans(
  text: string,
  headings: readonly string[],
): { offset: number; length: number }[] {
  // Each line read once, as the heading it would be; the headings then only look up the lines
  // of their words, so the work grows with the text, not with the text times the headings.
  // Stryker disable next-line ArrayDeclaration: an extra first offset moves every line's index,
  // its entries in linesOf and `next` by one alike, so each heading still finds its own offset
  const offsets: number[] = [];
  const linesOf = new Map<string, number[]>();
  const wanted = headings.map(headingKey);
  // Only a line whose key is as long as a heading's can be that heading's line, so no other line
  // goes into the map. A line is a substring of the text, and V8 14 (Node 26) copies a substring
  // into a string of its own to hash it as a map's key: a long line was garbage per character.
  const lengths = new Set(wanted.map((k) => k.length));
  let at = 0;
  for (const line of text.split("\n")) {
    const key = headingKey(linksAsText(line));
    // A heading of marks alone would match every blank line, so an empty key is no heading's.
    if (key && lengths.has(key.length)) {
      const list = linesOf.get(key);
      if (list) list.push(offsets.length);
      else linesOf.set(key, [offsets.length]);
    }
    offsets.push(at);
    at += line.length + 1;
  }
  const keys = wanted.map((k) => linesOf.get(k) ?? []);
  const starts: (number | null)[] = [];
  let next = 0;
  keys.forEach((lines, i) => {
    const line = firstFrom(lines, next);
    // The later headings that would be left without a line: theirs all lie before this one.
    let stranded = 0;
    // Stryker disable next-line ConditionalExpression: a heading with no line gets no start
    // whatever the count, and firstFrom(later, null) compares as 0 without throwing
    for (let k = i + 1; line !== null && k < keys.length; k++) {
      const later = keys[k]!;
      if (firstFrom(later, next) !== null && firstFrom(later, line) === null) stranded++;
    }
    if (line === null || stranded > 1) starts.push(null);
    else {
      starts.push(offsets[line] ?? null);
      next = line + 1;
    }
  });
  return starts.map((start, i) => {
    const after = starts.slice(i + 1).find((s) => s !== null);
    if (start === null) {
      // Empty, where the next found section starts, so that a find before it is not its.
      return { offset: after ?? text.length, length: 0 };
    }
    return { offset: start, length: (after ?? text.length) - start };
  });
}

/** The number of the section that holds `offset`, or null before the first one. */
function sectionAt(
  spans: readonly { offset: number; length: number }[],
  offset: number,
): number | null {
  let n: number | null = null;
  spans.forEach((s, i) => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: an empty span starts where
    // the next found section does, and that later span overwrites `n`, or at the text's end,
    // where no passage starts
    if (s.length > 0 && s.offset <= offset) n = i + 1;
  });
  return n;
}

/** `i`, moved back so that a cut there does not split a surrogate pair. */
function charBoundary(text: string, i: number): number {
  if (
    i <= 0 ||
    // Stryker disable next-line ConditionalExpression,EqualityOperator: no caller passes more than
    // the length, and at the length itself the unit read is NaN, no low surrogate, so `i` is kept
    // all the same
    i >= text.length
  )
    return Math.max(0, Math.min(i, text.length));
  const c = text.charCodeAt(i);
  return c >= 0xdc00 && c <= 0xdfff ? i - 1 : i;
}

/**
 * The start of `text` in at most `max` characters, cut at the last line or sentence end in the
 * second half of it, else at the last white space there, else at `max` (Design 1).
 */
function opening(text: string, max: number): { opening: string; cut: boolean } {
  if (text.length <= max) return { opening: text, cut: false };
  const head = text.slice(0, charBoundary(text, max));
  let end = head.lastIndexOf("\n");
  for (const m of head.matchAll(/[.!?。](?=\s)/g)) end = Math.max(end, m.index + 1);
  if (/\s/.test(text.charAt(head.length)) && /[.!?。]$/.test(head)) end = head.length;
  if (end < max / 2) end = Math.max(head.search(/\s\S*$/), 0);
  if (end < max / 2) end = head.length;
  return { opening: head.slice(0, end).trimEnd(), cut: true };
}

const count = (n: unknown): number =>
  Number.isSafeInteger(n) && (n as number) > 0 ? (n as number) : 0;

/** A form's action's host, or null for none or one that is not http or https. */
function actionHost(action: unknown): string | null {
  if (typeof action !== "string") return null;
  try {
    const url = new URL(action);
    return url.protocol === "http:" || url.protocol === "https:" ? url.host : null;
  } catch {
    return null;
  }
}

/**
 * The overview of a page (Design 1): the outline with each section's length, the forms with
 * each field's type and caption (no value, no label), the counts of the whole page, and the
 * opening of the text with links as their text, at most `opening` characters or `maxChars` if
 * smaller (Design 11). `length` is the whole text's, for the range that reads on. The browser
 * adds the URL, title and language, as the whole-text read has them.
 */
export function pageOverview({
  text,
  outline,
  forms,
  counts,
  maxChars,
}: {
  text: string;
  outline: readonly OutlineInput[];
  forms: readonly FormInput[];
  counts: { links?: unknown; buttons?: unknown; fields?: unknown };
  maxChars?: number;
}) {
  const plain = pageText(text);
  const { entries, texts, more } = pageOutline(outline);
  const spans = sectionSpans(plain, texts);
  let room = PAGE_PARTS.fields;
  let left = 0;
  let formsLeft = 0;
  const shownForms: {
    method: string | null;
    host: string | null;
    fields: { type: string; caption: string }[];
  }[] = [];
  for (const { method, action, fields = [] } of forms) {
    // A form whose fields no longer fit is counted, not listed: a page of thousands of forms
    // would otherwise list them all, past the overview's size.
    if (room <= 0 || shownForms.length >= PAGE_PARTS.forms) {
      formsLeft++;
      left += fields.length;
      continue;
    }
    const kept = fields.slice(0, room);
    left += fields.length - kept.length;
    room -= kept.length;
    const m =
      typeof method === "string"
        ? method.toLowerCase()
        : // Stryker disable next-line StringLiteral: no stand-in is get, post or dialog either, so
          // the method is null all the same
          "";
    shownForms.push({
      method: ["get", "post", "dialog"].includes(m) ? m : null,
      host: actionHost(action),
      fields: kept.map((f) => ({
        type: clean(f.type, PAGE_PARTS.caption),
        caption: clean(f.caption, PAGE_PARTS.caption),
      })),
    });
  }
  return {
    // Stryker disable next-line OptionalChaining: sectionSpans gives a span for every numbered
    // heading, so spans[e.n - 1] is always there
    outline: entries.map((e) => ("n" in e ? { ...e, length: spans[e.n - 1]?.length ?? 0 } : e)),
    outline_more: more,
    forms: shownForms,
    forms_more: formsLeft,
    fields_more: left,
    counts: {
      links: count(counts.links),
      buttons: count(counts.buttons),
      fields: count(counts.fields),
    },
    ...opening(plain, Math.min(PAGE_PARTS.opening, maxChars ?? Infinity)),
    length: plain.length,
  };
}

/**
 * Section `n` of the outline (Design 2, 4): its text up to `maxChars`, where it starts, its whole
 * length, and the number of the next section, or null after the last. Null when the outline has
 * no section `n`.
 */
export function pageSection(
  text: string,
  outline: readonly OutlineInput[],
  n: number,
  { maxChars = Infinity, ...how }: TextOptions & { maxChars?: number } = {},
) {
  const { entries, texts } = pageOutline(outline);
  if (
    !Number.isInteger(n) ||
    // Stryker disable next-line ConditionalExpression: sectionSpans gives one span per text, so
    // a number outside them finds no span and returns null below
    n < 1 ||
    // Stryker disable next-line ConditionalExpression: as above
    n > texts.length
  )
    return null;
  const whole = pageText(text, how);
  const span = sectionSpans(whole, texts)[n - 1];
  // Stryker disable next-line ConditionalExpression: `n` is checked against the texts above, and
  // sectionSpans gives one span per text, so the span is always found
  if (!span) return null;
  const { offset, length } = span;
  const end = charBoundary(whole, offset + Math.min(length, maxChars));
  const heading = entries.find((e) => "n" in e && e.n === n);
  return {
    n,
    heading:
      // Stryker disable next-line ConditionalExpression,LogicalOperator: pageOutline gives every
      // numbered heading an entry with its heading, so `heading` is always found with one
      heading && "heading" in heading
        ? heading.heading
        : // Stryker disable next-line StringLiteral: never reached, as `heading` is always found
          "",
    offset,
    length,
    text: whole.slice(offset, end),
    truncated: end < offset + length,
    next: n < texts.length ? n + 1 : null,
  };
}

const escapeRegExp = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/**
 * The first match of `pattern` (global) in `line` at or after `from`, or null.
 */
function matchFrom(
  pattern: RegExp,
  line: string,
  from: number,
): { at: number; end: number } | null {
  pattern.lastIndex = from;
  const m = pattern.exec(line);
  return m ? { at: m.index, end: m.index + m[0].length } : null;
}

/**
 * The passages of the text that hold every word of `words`, ignoring case (Design 5; words split
 * as an element list's `query`): at most `passages` of them, in reading order, each a line of
 * the text, or for a line longer than `passage` characters a window of that length around the
 * words. Each names its section, or null before the first. `more` says that there were others.
 * The words are NFKC-normalised but the text is not, so that offsets stay those of the text: a
 * compatibility character of the page (a ligature) matches only itself. Lengths are UTF-16 units,
 * so words that together exceed the window give no passage of a long line.
 *
 * Each word's next match is kept and searched again only once a window has passed it; windows
 * only move forward, so a line is searched once a word, whatever the page and the words.
 */
export function pageFind(
  text: string,
  outline: readonly OutlineInput[],
  words: string,
  options: TextOptions = {},
) {
  const wanted = [...new Set(words.normalize("NFKC").toLowerCase().match(/\S+/g) ?? [])];
  const whole = pageText(text, options);
  const spans = sectionSpans(whole, pageOutline(outline).texts);
  const passages: { section: number | null; offset: number; text: string }[] = [];
  if (!wanted.length) return { passages, more: false };
  const patterns = wanted.map((w) => new RegExp(escapeRegExp(w), "giu"));
  const width = PAGE_PARTS.passage;
  let more = false;
  let at = 0;
  const add = (from: number, to: number) => {
    if (passages.length >= PAGE_PARTS.passages) return (more = true);
    passages.push({ section: sectionAt(spans, from), offset: from, text: whole.slice(from, to) });
    return false;
  };
  for (const line of whole.split("\n")) {
    const start = at;
    at += line.length + 1;
    // Stryker disable next-line ConditionalExpression: only saves the search: once `more` is set,
    // add() takes no passage, and the window loop below stops on it
    if (more) break;
    if (line.length <= width) {
      if (!patterns.every((p) => matchFrom(p, line, 0))) continue;
      const lead = line.length - line.trimStart().length;
      add(start + lead, start + line.trimEnd().length);
      continue;
    }
    const [first, ...others] = patterns;
    // Stryker disable next-line ConditionalExpression: `wanted` is not empty here, so there is a
    // first pattern
    if (!first) continue;
    const next: ({ at: number; end: number } | null)[] = others.map(() => ({
      at: -1,
      // Stryker disable next-line UnaryOperator: `at` before every window sends each word to a
      // search first, so this end is never read
      end: -1,
    }));
    let hit = matchFrom(first, line, 0);
    while (hit && !more) {
      const from = charBoundary(
        line,
        Math.max(0, Math.min(hit.at - width / 2, line.length - width)),
      );
      const to = charBoundary(line, from + width);
      let fits = hit.end <= to;
      for (const [k, p] of others.entries()) {
        let h = next[k];
        // Stryker disable next-line EqualityOperator: a match at `from` searched again from `from`
        // is the same match
        if (h && h.at < from) next[k] = h = matchFrom(p, line, from);
        if (!h) {
          hit = null;
          break;
        }
        if (h.end > to) fits = false;
      }
      if (!hit) break;
      if (fits) {
        if (add(start + from, start + to)) break;
        hit = matchFrom(first, line, to);
      } else {
        // Stryker disable next-line ArithmeticOperator,ConditionalExpression,EqualityOperator: a
        // word is a run of non-space, so no match is empty and hit.end is always past hit.at
        hit = matchFrom(first, line, hit.end > hit.at ? hit.end : hit.at + 1);
      }
    }
  }
  return { passages, more };
}

/**
 * Characters `offset` to `offset + maxChars` of the text (Design 6), never splitting a character:
 * `from` and `to` of `total`, and `next`, the offset of the range after it, or null at the end.
 */
export function pageRange(
  text: string,
  {
    offset = 0,
    maxChars = Infinity,
    ...how
  }: TextOptions & { offset?: number; maxChars?: number } = {},
) {
  const whole = pageText(text, how);
  const total = whole.length;
  const from = charBoundary(whole, Math.min(offset, total));
  let to = charBoundary(whole, Math.min(from + maxChars, total));
  if (
    to === from &&
    // Stryker disable next-line ConditionalExpression,EqualityOperator: `from` never passes
    // `total`, and at the end the range of two is cut back to it, so `to` stays `from`
    from < total &&
    maxChars > 0
  )
    to = Math.min(from + 2, total);
  return { text: whole.slice(from, to), from, to, total, next: to < total ? to : null };
}

/**
 * The most the page's outline reply may hold, so that a page cannot make the parent's work or
 * the reply large: entries, characters of a heading or landmark name, forms, fields in all,
 * characters of a field's type and caption, and of a form's action.
 */
export const OUTLINE_REPLY_CAPS = Object.freeze({
  entries: 2000,
  text: 512,
  forms: 256,
  fields: 2048,
  type: 32,
  caption: 512,
  action: 8192,
});

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (s: unknown, max: number) => (typeof s === "string" ? s.slice(0, max) : null);

/**
 * The page's outline, forms and counts as the content process sent them (Vimma:AgentOutline,
 * security.md M7), checked as any child's answer: entries and fields of another shape are
 * dropped, every string is cut to its cap, and anything else a field carries (a value) is never
 * copied. Null when the reply is not an outline reply at all.
 */
export function parseOutlineReply(raw: unknown): {
  outline: OutlineInput[];
  forms: {
    method: string | null;
    action: string | null;
    fields: { type: string; caption: string }[];
  }[];
  counts: { links: number; buttons: number; fields: number };
} | null {
  if (!isObj(raw) || !Array.isArray(raw.outline) || !Array.isArray(raw.forms)) return null;
  const C = OUTLINE_REPLY_CAPS;
  const outline: OutlineInput[] = [];
  for (const e of raw.outline.slice(0, C.entries)) {
    if (!isObj(e)) continue;
    if (typeof e.text === "string" && (Number as IntegerTest).isInteger(e.level)) {
      const level = e.level;
      if (level >= 1 && level <= 6) outline.push({ level, text: e.text.slice(0, C.text) });
    } else if (
      // Stryker disable next-line ConditionalExpression: LANDMARKS holds only strings, so the type
      // test only narrows the type
      typeof e.landmark === "string" &&
      LANDMARKS.has(e.landmark)
    ) {
      const name = str(e.name, C.text);
      outline.push({ landmark: e.landmark, ...(name ? { name } : {}) });
    }
  }
  let room = C.fields;
  const forms = [];
  for (const f of raw.forms.slice(0, C.forms)) {
    if (!isObj(f) || !Array.isArray(f.fields)) continue;
    const fields = [];
    // Every entry counts against the room, valid or not, so a reply of junk is not walked whole.
    for (const field of f.fields.slice(0, Math.max(room, 0))) {
      room--;
      if (!isObj(field) || typeof field.type !== "string") continue;
      fields.push({
        type: field.type.slice(0, C.type),
        caption: str(field.caption, C.caption) ?? "",
      });
    }
    forms.push({ method: str(f.method, 16), action: str(f.action, C.action), fields });
  }
  const counts = isObj(raw.counts) ? raw.counts : {};
  return {
    outline,
    forms,
    counts: {
      links: count(counts.links),
      buttons: count(counts.buttons),
      fields: count(counts.fields),
    },
  };
}

/**
 * What a read asks for (docs/specs/lean-page-reading.md Design 2): one of the overview, a
 * section, a find or a range, with `maxChars` the request's cap (`max_chars`, `[mcp]
 * max_read_chars` and MAX_READ_CHARS, the smallest).
 */
export type ReadAsk = {
  overview?: boolean;
  section?: string;
  find?: string;
  offset?: number;
  links?: boolean;
  maxChars: number;
};
export type LivePage = {
  url: string;
  outline: readonly OutlineInput[];
  forms: readonly FormInput[];
  counts: { links?: unknown; buttons?: unknown; fields?: unknown };
};

/** What a part holds, numbers and flags only (control.ts checks it as `agent-read`'s `part`). */
export type ReadPartInfo =
  | { kind: "overview"; sections: number; length: number; cut: boolean }
  | {
      kind: "section";
      n: number;
      offset: number;
      length: number;
      next: number | null;
      cut: boolean;
    }
  | { kind: "find"; passages: { section: number | null; offset: number }[]; more: boolean }
  | { kind: "range"; from: number; to: number; total: number; next: number | null };

function overviewText(o: ReturnType<typeof pageOverview>): string {
  const lines = [];
  const sections = o.outline.filter((e) => "n" in e).length;
  if (!o.outline.length) lines.push("Outline: no headings.");
  else {
    lines.push(`Outline (${sections} sections, lengths in characters):`);
    for (const e of o.outline) {
      if ("n" in e) lines.push(`${"  ".repeat(e.level - 1)}${e.n}. ${e.heading} (${e.length})`);
      else lines.push(e.name ? `[${e.landmark}: ${e.name}]` : `[${e.landmark}]`);
    }
    if (o.outline_more) lines.push(`(${o.outline_more} more entries not listed)`);
  }
  lines.push("");
  if (!o.forms.length && !o.forms_more) lines.push("Forms: none.");
  else {
    lines.push("Forms:");
    for (const f of o.forms) {
      const fields = f.fields.length
        ? f.fields.map((x) => (x.caption ? `${x.type}: ${x.caption}` : x.type)).join("; ")
        : "no fields";
      const where =
        f.method === null && f.host === null
          ? "outside a form"
          : `form (${[f.method ?? "get", f.host ? `to ${f.host}` : ""].filter(Boolean).join(", ")})`;
      lines.push(`- ${where}: ${fields}`);
    }
    if (o.forms_more || o.fields_more) {
      lines.push(`(${o.forms_more} more forms and ${o.fields_more} more fields not listed)`);
    }
  }
  lines.push("");
  const { links, buttons, fields } = o.counts;
  lines.push(`The whole page has ${links} links, ${buttons} buttons and ${fields} fields.`);
  lines.push("");
  lines.push(
    o.cut
      ? `Opening text (${o.opening.length} of ${o.length} characters):`
      : `Text (all ${o.length} characters):`,
  );
  lines.push(o.opening);
  return lines.join("\n");
}

/**
 * One part of a page's text as an agent reads it (Design 1 to 7): its text, which is the page's
 * and goes inside the untrusted-content delimiters, and `part`, numbers and flags only, which
 * say what the text holds and how to read on. `text` is the extracted text, already scrubbed
 * and capped as the whole-text read's; `page` what the live page's outline reply says. An
 * `error` for a section the outline does not have.
 */
export function readPart(
  text: string,
  page: LivePage,
  ask: ReadAsk,
): { text: string; part: ReadPartInfo } | { error: string } {
  const how = { links: ask.links === true, page: page.url };
  if (ask.section !== undefined) {
    const n = Number(ask.section);
    const s = pageSection(text, page.outline, n, { ...how, maxChars: ask.maxChars });
    if (!s) {
      const has = pageOutline(page.outline).texts.length;
      return { error: `the page has no section ${ask.section}: its outline has ${has}` };
    }
    const { offset, length, next, truncated } = s;
    return { text: s.text, part: { kind: "section", n, offset, length, next, cut: truncated } };
  }
  if (ask.find !== undefined) {
    const { passages, more } = pageFind(text, page.outline, ask.find, how);
    const shown = passages.map(
      (p) =>
        `[${p.section === null ? "before the first section" : `section ${p.section}`}, ` +
        `offset ${p.offset}]\n${p.text}`,
    );
    return {
      text: shown.join("\n\n"),
      part: {
        kind: "find",
        passages: passages.map(({ section, offset }) => ({ section, offset })),
        more,
      },
    };
  }
  if (ask.offset !== undefined) {
    const { text: slice, ...where } = pageRange(text, {
      ...how,
      offset: ask.offset,
      maxChars: ask.maxChars,
    });
    return { text: slice, part: { kind: "range", ...where } };
  }
  const o = pageOverview({ text, ...page, maxChars: ask.maxChars });
  const sections = o.outline.filter((e) => "n" in e).length;
  return {
    text: overviewText(o),
    part: { kind: "overview", sections, length: o.length, cut: o.cut },
  };
}
