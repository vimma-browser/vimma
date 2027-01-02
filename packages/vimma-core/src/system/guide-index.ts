/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The index of the documents a build carries (docs/specs/agent-help.md, behaviours 1 and 2,
 * decisions 2, 25 and 26): one section per heading, numbered across the documents, keyed by file
 * and by the anchor GitHub gives the heading, with the titles above it and the lines it spans.
 * tools/sync-docs.ts writes it at build time beside the copied documents; it is a pure function
 * of their text, so a test builds it from docs/ itself.
 */

/** The documents a build carries, in the order their sections are numbered (decision 26). */
export const GUIDE_FILES = ["guide.md", "limits.md"] as const;

export type GuideDoc = { file: string; text: string };

export type GuideSection = {
  /** 1-based, across the documents in GUIDE_FILES order: what `section` arguments name. */
  number: number;
  file: string;
  /** GitHub's anchor for the heading, without `#`; unique within its file. */
  anchor: string;
  /** 1 for `#`, up to 6. */
  level: number;
  /** The heading as plain text: code spans' backticks, links and emphasis marks removed. */
  title: string;
  /** The titles of the headings above it, outermost first. */
  parents: string[];
  /** The heading's line, 1-based. */
  line: number;
  /** The line where its own text ends (exclusive): the next heading, whatever its level. */
  body: number;
  /** The line where it ends with its subsections (exclusive): the next heading of its level or
   * above, or one past the last line. */
  end: number;
};

export type GuideIndex = { files: string[]; sections: GuideSection[] };

/** A fence opens a code block: three or more backticks or tildes, at most three spaces in, and
 * for backticks an info string without a backtick (CommonMark); a line inside one is never a
 * heading. */
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
/** A closing fence has nothing but spaces after its run. */
const CLOSING = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
/** An ATX heading: 1 to 6 `#`, then a space or the line's end, at most three spaces in. */
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;

/** Text with its inline HTML tags dropped, as GitHub's rendered heading has none. Repeated until
 * nothing changes, so that a tag split around another (`<<b>kbd>`) leaves no tag behind. */
function withoutTags(text: string): string {
  let out = text;
  for (let prev = ""; prev !== out;) {
    prev = out;
    out = out.replace(/<\/?[A-Za-z][^>]*>/g, "");
  }
  return out;
}

/** The heading's text as GitHub renders it: code spans (between backtick runs of one length)
 * without their backticks, links as their text, and outside code, backslash escapes, inline HTML
 * tags and `*` and `_` emphasis marks dropped. Reference links and entities are not read: the
 * documents' headings use neither, and the link test in guide-index.test.ts would catch one. */
export function headingTitle(raw: string): string {
  let out = "";
  const parts = raw.split(/((`+)[^`]*?(?:`(?!\2)[^`]*?)*\2(?!`))/);
  for (let k = 0; k < parts.length; k++) {
    const part = parts[k]!;
    // split() also returns the inner capture (the backtick run): skip it.
    if (k % 3 === 2) continue;
    if (k % 3 === 1) {
      const run = parts[k + 1]!.length;
      const code = part.slice(run, -run);
      // CommonMark strips one space from each side when both are there.
      out += /^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code;
      continue;
    }
    // An escaped character is text: held aside, behind a private-use mark no heading holds,
    // while the marks around it are dropped.
    const escaped: string[] = [];
    out += withoutTags(
      part.replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => `\uE000${escaped.push(c) - 1}\uE000`),
    )
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*+/g, "")
      // `_` marks emphasis only at a word's edge; `select_tab` keeps its `_`.
      .replace(/(^|[^\p{L}\p{N}_])_+([^_]+?)_+(?![\p{L}\p{N}_])/gu, "$1$2")
      .replace(/\uE000(\d+)\uE000/g, (_, n: string) => escaped[Number(n)]!);
  }
  return out.trim();
}

/**
 * The anchor GitHub gives a heading: its text in lower case, every character that is not a
 * letter, a mark, a decimal digit, a connector (`_`), a space or `-` dropped, then each space
 * made `-`.
 * Runs of spaces stay as runs of `-`, as GitHub's do.
 */
export function headingAnchor(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{Nd}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

/**
 * The sections of `docs`, numbered from 1 across them in order.
 * @throws when two headings of one file share an anchor (behaviour 2): a link to the second
 *   could never be followed, and the index would not know which one a `#anchor` means.
 */
export function guideIndex(docs: readonly GuideDoc[]): GuideIndex {
  const sections: GuideSection[] = [];
  for (const { file, text } of docs) {
    const lines = text.split("\n");
    const own: GuideSection[] = [];
    const seen = new Map<string, number>();
    let fence: string | null = null;
    lines.forEach((line, i) => {
      if (fence !== null) {
        // Only a fence of the same character, at least as long, closes a block.
        const c = CLOSING.exec(line);
        if (c && c[1]![0] === fence[0] && c[1]!.length >= fence.length) fence = null;
        return;
      }
      const f = FENCE.exec(line);
      if (f) {
        fence = f[1]!;
        return;
      }
      const h = HEADING.exec(line);
      if (!h) return;
      const title = headingTitle(h[2] ?? "");
      const anchor = headingAnchor(title);
      const earlier = seen.get(anchor);
      if (earlier !== undefined) {
        throw new Error(
          `${file}: the headings on lines ${earlier} and ${i + 1} share the anchor #${anchor}`,
        );
      }
      seen.set(anchor, i + 1);
      own.push({
        number: 0,
        file,
        anchor,
        level: h[1]!.length,
        title,
        parents: [],
        line: i + 1,
        body: lines.length + 1,
        end: lines.length + 1,
      });
    });
    const open: GuideSection[] = [];
    own.forEach((s, k) => {
      while (open.length && open[open.length - 1]!.level >= s.level) open.pop()!.end = s.line;
      s.parents = open.map((p) => p.title);
      const next = own[k + 1];
      if (next) s.body = next.line;
      open.push(s);
    });
    // A file ends every section still open at one past its last line, as set above.
    for (const s of own) sections.push({ ...s, number: sections.length + 1 });
  }
  return { files: docs.map((d) => d.file), sections };
}

/** A document as its lines: a caller that cuts many sections from one document splits it once. */
const linesOf = (doc: string | readonly string[]) =>
  typeof doc === "string" ? doc.split("\n") : doc;

/** A section's own text, without its heading: up to the next heading, whatever its level.
 * @param doc  the section's document, as text or as its lines */
export function sectionBody(doc: string | readonly string[], section: GuideSection): string {
  return linesOf(doc)
    .slice(section.line, section.body - 1)
    .join("\n")
    .trim();
}

/** A section with its heading and its subsections, as `about:vimma-guide` draws it.
 * @param doc  the section's document, as text or as its lines */
export function sectionText(doc: string | readonly string[], section: GuideSection): string {
  return linesOf(doc)
    .slice(section.line - 1, section.end - 1)
    .join("\n")
    .trim();
}
