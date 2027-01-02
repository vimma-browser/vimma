/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The word search over the sections of the build's documents (docs/specs/agent-help.md,
 * decision 3). No model and no dependency: the same words give the same sections every time, so
 * a fixture of questions holds it (packages/vimma-core/test/fixtures/guide/questions.json).
 *
 * A section scores each word of the question by where the word is found: most in its heading,
 * less in a heading above it or in a code span of its text, least in the text. A word that few
 * sections hold counts for more than one that most hold, and a section that holds every word gets
 * a bonus. Ties go to the earlier section.
 */
import { type GuideIndex, sectionBody } from "./guide-index.ts";

/** Words that say nothing about what to look for. English only: the guide is written in it. */
const STOP = new Set(
  (
    "a about after all also am an and any are as at be been before being both but by can could " +
    "did do does doing done each for from had has have having he her here his how i if in into " +
    "is it its just me more most my no not now of off on once one only or other our out over own " +
    "same she should so some such than that the their them then there these they this those " +
    "through to too under until up very was we were what when where which while who whom why " +
    "will with would you your yours"
  ).split(" "),
);

/** The place weights of decision 3. */
const IN_TITLE = 10;
const IN_PARENT = 2;
/** A word in a code span counts as this many words of the text: a key, a command or a setting
 * named in code is what a section is about more often than a word of its prose. Counted into the
 * text's words, so that a long section's many code spans are discounted as its prose is. */
const IN_CODE = 2;
/** How the text's count of a word saturates, and how much a long text's counts are discounted
 * against the sections' average length: Okapi BM25's usual k1 and b. Without the discount the
 * longest sections, which say everything a little, outrank the short one that answers. */
const K1 = 1.2;
const B = 0.75;
/** A section that holds every word of a question of two or more words. */
const ALL_WORDS = 1.5;

/**
 * A word's search form: lower case, a trailing `'s` and one common English ending dropped, so
 * that "workspaces", "workspace" and "workspace's" meet, as do "renaming" and "rename".
 */
function stem(word: string): string {
  let w = word.toLowerCase().replace(/['’]s?$/, "");
  for (const [end, put] of [
    ["ings", ""],
    ["ing", ""],
    ["ies", "y"],
    ["ied", "y"],
    ["es", ""],
    ["ed", ""],
    ["s", ""],
    ["e", ""],
  ] as const) {
    if (w.endsWith(end) && w.length - end.length >= 3 && !w.endsWith("ss")) {
      w = w.slice(0, -end.length) + put;
      break;
    }
  }
  return w;
}

type Token = { word: string; name: string | null };

/** The words of `text` in search form, in order, with repeats; a word written with a capital
 * first letter also carries its exact form as a name, `=Windows`. */
function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)) {
    const w = m[0].toLowerCase();
    if (w.length < 2 || STOP.has(w)) continue;
    const name =
      /^\p{Lu}/u.test(m[0]) && !opensSentence(text, m.index)
        ? `=${m[0].replace(/['’]s?$/, "")}`
        : null;
    out.push({ word: stem(w), name });
  }
  return out;
}

/**
 * Whether the word at `at` begins a sentence, a line, a list item or a table cell, where a
 * capital says nothing about the word: quotes, brackets and emphasis marks before it are passed
 * over. Only a capital elsewhere marks a name, in the documents and in a question alike.
 */
function opensSentence(text: string, at: number): boolean {
  let i = at - 1;
  while (i >= 0 && /[ \t*_`"'“‘([>#-]/.test(text[i]!)) i--;
  return i < 0 || /[\n.!?:;|]/.test(text[i]!);
}

/** The words of `text` and the names among them, each once. */
const wordSet = (text: string) =>
  new Set(tokens(text).flatMap((t) => (t.name ? [t.word, t.name] : [t.word])));

/** A question's words in search form, each once, in order; stop words and single letters left
 * out. */
export function queryWords(question: string): string[] {
  return [...new Set(tokens(question).map((t) => t.word))];
}

export type SearchSection = { title: string; parents: readonly string[]; text: string };

type Prepared = {
  title: Set<string>;
  parents: Set<string>;
  /** Each word of the text's code spans with how often it occurs. */
  code: Map<string, number>;
  /** Each word of the text with how often it occurs. */
  text: Map<string, number>;
  /** The text's length in words. */
  length: number;
  /** Each word of the text with its places in the text, in order. */
  places: Map<string, number[]>;
};

/** The sections' words, split once so that each search only counts. */
export type PreparedGuide = {
  sections: Prepared[];
  /** Each word with the number of sections that hold it: the guide's vocabulary. */
  df: Map<string, number>;
  /** The sections' average length in words. */
  average: number;
};

const CODE_SPAN = /`+([^`\n]+)`+/g;

function counts(list: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of list) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}

export function prepareGuide(sections: readonly SearchSection[]): PreparedGuide {
  const df = new Map<string, number>();
  const prepared = sections.map((s) => {
    const all = tokens(s.text);
    const text = counts(all.flatMap((t) => (t.name ? [t.word, t.name] : [t.word])));
    const places = new Map<string, number[]>();
    all.forEach((t, i) => {
      for (const w of t.name ? [t.word, t.name] : [t.word]) {
        const list = places.get(w);
        if (list) list.push(i);
        else places.set(w, [i]);
      }
    });
    const p: Prepared = {
      title: wordSet(s.title),
      parents: new Set(s.parents.flatMap((p) => [...wordSet(p)])),
      code: counts(
        [...s.text.matchAll(CODE_SPAN)].flatMap((m) => tokens(m[1]!).map((t) => t.word)),
      ),
      text,
      length: all.length,
      places,
    };
    for (const w of new Set([...p.title, ...p.parents, ...text.keys()])) {
      df.set(w, (df.get(w) ?? 0) + 1);
    }
    return p;
  });
  const average = prepared.reduce((sum, p) => sum + p.length, 0) / (prepared.length || 1);
  return { sections: prepared, df, average: average || 1 };
}

export type SearchHit = { index: number; score: number };

/** Two words that follow each other in the question, found close together in a section's text
 * ("searches the text of every tab" for "search the text of all my open tabs"), count as a
 * further word of this weight for each time, so that the section that says the question's
 * phrase outranks one that holds its words apart. */
const NEAR = 1;
/** Close together: at most this many words apart, stop words not counted. */
const NEAR_SPAN = 3;

/** How often a word of `a` and one of `b` stand within NEAR_SPAN words of each other. */
function nearCount(s: Prepared, a: Map<string, number>, b: Map<string, number>): number {
  const at = (form: Map<string, number>) =>
    [...form.keys()].flatMap((w) => s.places.get(w) ?? []).sort((x, y) => x - y);
  const left = at(a);
  const right = at(b);
  if (!left.length || !right.length) return 0;
  let count = 0;
  let j = 0;
  for (const i of left) {
    while (j < right.length && right[j]! < i - NEAR_SPAN) j++;
    // One word that both forms match is no pair: look past it.
    let k = j;
    while (k < right.length && right[k] === i) k++;
    if (k < right.length && right[k]! <= i + NEAR_SPAN) count++;
  }
  return count;
}

/** A question's word matches a longer word that begins with it at this share of its weight, so
 * that "pay" finds "payment" and a word still being typed in the command line finds its section. */
const PREFIX = 0.5;
/** The shortest word that matches longer words by their start. */
const PREFIX_MIN = 3;

/** See forms(): a name's plain word, for a section that does not hold the name. */
const NAME_AS_WORD = 0.25;

/** The guide's words that a question's word matches, each with its share of the weight. */
function forms(guide: PreparedGuide, { word, name }: Token): Map<string, number> {
  // A name of the question (a word it capitalises inside a sentence) matches the same name, and
  // the plain word only at NAME_AS_WORD: "Windows" is the system, "windows" are Vimma's. A name
  // the documents never capitalise inside a sentence ("Theme", "Workspace") is searched as a
  // word.
  if (name && guide.df.has(name))
    return new Map([
      [name, 1],
      [word, NAME_AS_WORD],
    ]);
  const out = new Map<string, number>([[word, 1]]);
  if (word.length < PREFIX_MIN) return out;
  for (const w of guide.df.keys()) {
    if (w !== word && w.startsWith(word)) out.set(w, PREFIX);
  }
  return out;
}

/** The question's words, each once, as forms(). */
function queryForms(guide: PreparedGuide, question: string): Map<string, number>[] {
  const seen = new Set<string>();
  const out: Map<string, number>[] = [];
  for (const t of tokens(question)) {
    if (seen.has(t.word)) continue;
    seen.add(t.word);
    out.push(forms(guide, t));
  }
  return out;
}

/**
 * The sections that match `question` best, best first.
 * @param limit  at most this many (ten: the command line's completion lists ten, behaviour 4)
 * @returns indices into the sections given to prepareGuide, with their scores; empty when no
 *   word of the question is in any section
 */
export function searchGuide(guide: PreparedGuide, question: string, limit = 10): SearchHit[] {
  const query = queryForms(guide, question);
  if (!query.length) return [];
  const n = guide.sections.length;
  // Okapi BM25's inverse document frequency: a word that most sections hold, such as the
  // product's own name, weighs next to nothing.
  const idf = (w: string) => {
    const df = guide.df.get(w) ?? 0;
    return df ? Math.log(1 + (n - df + 0.5) / (df + 0.5)) : 0;
  };
  const weights = query.map((form) => [...form].map(([w, share]) => [w, share * idf(w)] as const));
  // A pair of words found near each other weighs as the rarer of the two as asked.
  const rarity = weights.map((form) => Math.max(0, ...form.map(([, weight]) => weight)));
  const hits: SearchHit[] = [];
  guide.sections.forEach((s, index) => {
    const discount = K1 * (1 - B + (B * s.length) / guide.average);
    let score = 0;
    let found = 0;
    let held = 0;
    const inText: boolean[] = [];
    weights.forEach((form, k) => {
      // The word's best form in this section: its place and its count in the text, by BM25.
      let best = 0;
      let text = false;
      let share = 0;
      for (const [w, weight] of form) {
        const place = s.title.has(w) ? IN_TITLE : s.parents.has(w) ? IN_PARENT : 0;
        // The text's count already holds each word of a code span once.
        const tf = (s.text.get(w) ?? 0) + (IN_CODE - 1) * (s.code.get(w) ?? 0);
        if (!place && !tf) continue;
        text ||= tf > 0;
        share = Math.max(share, query[k]!.get(w)!);
        best = Math.max(best, weight * (place + (tf * (K1 + 1)) / (tf + discount)));
      }
      inText.push(text);
      if (best) found++;
      held += share;
      score += best;
    });
    if (!found) return;
    for (let k = 0; k + 1 < query.length; k++) {
      if (!(inText[k] && inText[k + 1])) continue;
      const near = nearCount(s, query[k]!, query[k + 1]!);
      if (near) {
        const rare = Math.min(rarity[k]!, rarity[k + 1]!);
        score += NEAR * rare * ((near * (K1 + 1)) / (near + discount));
      }
    }
    // A section that holds more of the question's words outranks one that holds a few of them
    // often, and one that holds them all gets decision 3's bonus.
    score *= held / query.length;
    if (found === query.length && query.length > 1) score *= ALL_WORDS;
    hits.push({ index, score });
  });
  // Array.prototype.sort is stable, so equal scores keep the sections' order.
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * The sections of an index to search, in its order. A document's own title (its level-1
 * heading) is above every other section of it, so it says nothing about any one of them and is
 * left out of their parents.
 * @param text  the document a section's file names
 */
export function searchSections(index: GuideIndex, text: (file: string) => string): SearchSection[] {
  const roots = new Set(
    index.sections.filter((s) => s.level === 1).map((s) => `${s.file}\n${s.title}`),
  );
  const lines = new Map<string, string[]>();
  const of = (file: string) => {
    let l = lines.get(file);
    if (!l) lines.set(file, (l = text(file).split("\n")));
    return l;
  };
  return index.sections.map((s) => ({
    title: s.title,
    parents: s.parents.filter((p) => !roots.has(`${s.file}\n${p}`)),
    text: sectionBody(of(s.file), s),
  }));
}
