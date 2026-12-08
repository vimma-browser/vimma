/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The PDF outline (docs/specs/pdf-mode.md decision 10): the parser that bounds the outline the
 * content actor reads from pdf.js before chrome shows it (docs/security/20-pdf-viewer.md section
 * 20, V8), and the outline panel's state and `index` mode keys.
 */

import { PDF_MAX_PAGES, stripInvisible } from "../page/pdf.mjs";
import { scoreField } from "./picker.ts";

/** The child stops reading here, as the hint reply does (HINT_REPLY_MAX_TARGETS). */
export const OUTLINE_MAX_ENTRIES = 5000;
/** The deepest level the child reads; the top level is 1. */
export const OUTLINE_MAX_DEPTH = 32;
/** As HINT_REPLY_MAX_TEXT. */
export const OUTLINE_MAX_TITLE = 512;
/** As HINT_REPLY_MAX_HREF. */
export const OUTLINE_MAX_URL = 8192;
/** The row after a truncated outline's last entry. */
export const OUTLINE_TRUNCATED_TEXT = `outline truncated at ${OUTLINE_MAX_ENTRIES} entries`;

/**
 * What an entry does when followed: a destination, a URL, a named action (`NextPage`), an
 * attachment, a layer change (`ocg`), or nothing (an entry pdf.js gives no target, such as a
 * `javascript:` link it refused).
 */
export const OUTLINE_KINDS = Object.freeze(["dest", "url", "action", "attachment", "ocg", "none"]);
const KINDS = new Set(OUTLINE_KINDS);

export type OutlineEntry = {
  title: string;
  /** 1 at the top */
  level: number;
  /** the page its destination resolves to, 0 when it does not */
  page: number;
  /** one of OUTLINE_KINDS */
  kind: string;
  /** the document starts it collapsed (a negative /Count) */
  collapsed: boolean;
  /** a URL entry's URL */
  url?: string;
};

export type PdfOutline = { entries: readonly OutlineEntry[]; truncated: boolean };

const FIELDS = new Set(["title", "level", "page", "kind", "collapsed", "url"]);

const intIn = (v: unknown, min: number, max: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

/**
 * The outline message from the content actor, or null when any bound fails (V8): the whole
 * message goes, so a hostile viewer gets no partial outline into chrome.
 * @param pages  the document's page count, as the parent last saw it
 */
export function parsePdfOutline(raw: unknown, pages: number): PdfOutline | null {
  if (!raw || typeof raw !== "object") return null;
  const { entries, truncated } = raw as Record<string, unknown>;
  if (!Array.isArray(entries) || typeof truncated !== "boolean") return null;
  if (entries.length > OUTLINE_MAX_ENTRIES || !intIn(pages, 0, PDF_MAX_PAGES)) return null;
  const out: OutlineEntry[] = [];
  let previous = 0;
  for (const item of entries) {
    if (!item || typeof item !== "object") return null;
    const r = item as Record<string, unknown>;
    if (Object.keys(r).some((k) => !FIELDS.has(k))) return null;
    const { title, level, page, kind, collapsed, url } = r;
    if (typeof title !== "string" || title.length > OUTLINE_MAX_TITLE) return null;
    if (!intIn(level, 1, Math.min(OUTLINE_MAX_DEPTH, previous + 1))) return null;
    if (!intIn(page, 0, pages)) return null;
    if (typeof kind !== "string" || !KINDS.has(kind)) return null;
    if (typeof collapsed !== "boolean") return null;
    if (kind === "url") {
      if (typeof url !== "string" || url.length > OUTLINE_MAX_URL) return null;
    } else if (url !== undefined) return null;
    previous = level;
    const entry: OutlineEntry = {
      title: stripInvisible(title).replace(/\s+/g, " ").trim(),
      level,
      page,
      kind,
      collapsed,
    };
    if (kind === "url") entry.url = url as string;
    out.push(Object.freeze(entry));
  }
  return Object.freeze({ entries: Object.freeze(out), truncated });
}

/**
 * Whether the parent may open an outline entry's URL
 * (docs/security/04-opening-urls-from-untrusted-text.md section 4): http and https only, as pdf.js
 * itself links them; never `javascript:`, `data:` or a local file a remote PDF names.
 */
export function outlineUrlAllowed(url: string) {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The entry for `page`, as pdf.js finds its current outline item: the deepest of the last
 * entries whose page is at or before it; the first entry when none is.
 * @returns an entry index, -1 for an empty outline
 */
export function currentEntry(outline: PdfOutline, page: number): number {
  let best = -1;
  let bestPage = 0;
  let bestLevel = 0;
  outline.entries.forEach((e, i) => {
    if (e.page < 1 || e.page > page) return;
    if (e.page > bestPage || (e.page === bestPage && e.level > bestLevel)) {
      best = i;
      bestPage = e.page;
      bestLevel = e.level;
    }
  });
  return best >= 0 ? best : outline.entries.length ? 0 : -1;
}

export type OutlineMatch = {
  /** the entry */
  index: number;
  score: number;
  /** the title's matched ranges */
  ranges: [number, number][];
};

export type OutlineState = {
  outline: PdfOutline;
  /** each entry's parent index, -1 at the top */
  parents: readonly number[];
  hasChildren: readonly boolean[];
  expanded: readonly boolean[];
  /** the selected entry in the tree */
  selected: number;
  /** the filter's text, null outside the filter */
  query: string | null;
  matches: readonly OutlineMatch[];
  /** the selected match */
  match: number;
};

/**
 * The panel's state on opening: the entry for `page` selected with the path to it expanded,
 * the rest expanded or collapsed as the document says.
 */
export function openOutline(outline: PdfOutline, page: number): OutlineState {
  const { entries } = outline;
  const parents: number[] = [];
  // Stryker disable next-line ArrayDeclaration: the first entry is at level 1 (parsePdfOutline), which empties the stack
  const stack: number[] = [];
  const hasChildren = entries.map(() => false);
  entries.forEach((e, i) => {
    stack.length = e.level - 1;
    const parent = stack.length ? stack.at(-1)! : -1;
    parents.push(parent);
    if (parent >= 0) hasChildren[parent] = true;
    stack.push(i);
  });
  const expanded = entries.map((e) => !e.collapsed);
  const selected = currentEntry(outline, page);
  for (let p = selected >= 0 ? parents[selected] : -1; p !== undefined && p >= 0; p = parents[p]) {
    expanded[p] = true;
  }
  return Object.freeze({
    outline,
    parents: Object.freeze(parents),
    hasChildren: Object.freeze(hasChildren),
    expanded: Object.freeze(expanded),
    selected,
    query: null,
    matches: Object.freeze([]),
    match: 0,
  });
}

/**
 * The outline shown beside the document follows its page (docs/specs/pdf-mode.md decision 19):
 * the entry for `page` selected and the path to it expanded, the rest as the user left it. A
 * filtered outline stays as typed. The same state when nothing changes.
 */
export function selectOutlinePage(s: OutlineState, page: number): OutlineState {
  if (s.query !== null) return s;
  const selected = currentEntry(s.outline, page);
  if (selected === s.selected) return s;
  const expanded = [...s.expanded];
  for (
    // Stryker disable next-line UnaryOperator: only an empty outline selects -1, and it never changes the selection
    let p = selected >= 0 ? s.parents[selected] : -1;
    p !== undefined && p >= 0;
    p = s.parents[p]
  ) {
    expanded[p] = true;
  }
  return Object.freeze({ ...s, selected, expanded: Object.freeze(expanded) });
}

/** The entries shown in the tree: those whose ancestors are all expanded. */
function visible(s: OutlineState): number[] {
  const out: number[] = [];
  // Stryker disable next-line ArrowFunction,BooleanLiteral: an entry's parent comes before it, so each is set before it is read
  const shown = s.outline.entries.map(() => false);
  s.outline.entries.forEach((_e, i) => {
    const p = s.parents[i]!;
    shown[i] = p < 0 || (!!shown[p] && !!s.expanded[p]);
    if (shown[i]) out.push(i);
  });
  return out;
}

/** The titles of the entries above `index`, outermost first. */
function pathOf(s: OutlineState, index: number) {
  const titles: string[] = [];
  for (let p = s.parents[index]!; p >= 0; p = s.parents[p]!) {
    titles.unshift(s.outline.entries[p]!.title);
  }
  return titles.join(" › ");
}

export type OutlineRow = {
  /** the entry */
  index: number;
  title: string;
  /** 0 at the top (the tree); 0 for every match */
  depth: number;
  /** it has entries under it */
  parent: boolean;
  open: boolean;
  selected: boolean;
  page: number;
  kind: string;
  /** the titles above it, in the filter */
  path: string;
  /** the filter's matched ranges in the title */
  ranges: [number, number][];
};

/** The rows the panel shows: the tree, or the filter's matches, best first. */
export function outlineRows(s: OutlineState): OutlineRow[] {
  const row = (index: number, more: Partial<OutlineRow>): OutlineRow => {
    const e = s.outline.entries[index]!;
    return {
      index,
      title: e.title,
      depth: e.level - 1,
      parent: !!s.hasChildren[index],
      open: !!s.expanded[index],
      // Stryker disable next-line BooleanLiteral: both callers pass `selected`
      selected: false,
      page: e.page,
      kind: e.kind,
      path: "",
      ranges: [],
      ...more,
    };
  };
  if (s.query !== null) {
    return s.matches.map((m, i) =>
      row(m.index, {
        depth: 0,
        selected: i === s.match,
        path: pathOf(s, m.index),
        ranges: m.ranges,
      }),
    );
  }
  return visible(s).map((i) => row(i, { selected: i === s.selected }));
}

/** Every whitespace-separated term must match the title; the pickers' fuzzy matching and scores. */
function matchTitle(
  title: string,
  terms: string[],
): { score: number; ranges: [number, number][] } | null {
  let score = 0;
  const ranges: [number, number][] = [];
  for (const term of terms) {
    const m = scoreField(title, term);
    if (!m) return null;
    score += m.score;
    ranges.push(...m.ranges);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return { score, ranges: merged };
}

/**
 * The filter's text: the entries that match it, best first, ties in document order; every
 * entry while it is blank.
 */
export function setOutlineQuery(s: OutlineState, query: string): OutlineState {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  const matches: OutlineMatch[] = [];
  s.outline.entries.forEach((e, index) => {
    // Stryker disable next-line BlockStatement: with no terms, matchTitle gives the same score 0 and no ranges
    if (!terms.length) {
      matches.push({ index, score: 0, ranges: [] });
      return;
    }
    const m = matchTitle(e.title, terms);
    if (m) matches.push({ index, ...m });
  });
  matches.sort((a, b) => b.score - a.score || a.index - b.index);
  return Object.freeze({ ...s, query, matches: Object.freeze(matches), match: 0 });
}

export type OutlineEffect =
  { type: "close" } | { type: "filter" } | { type: "follow"; index: number };

const next = (s: OutlineState, more: Partial<OutlineState>): OutlineState =>
  Object.freeze({ ...s, ...more });

/** @param subtree  the entry's descendants too */
function setOpen(s: OutlineState, index: number, open: boolean, subtree: boolean) {
  const expanded = [...s.expanded];
  expanded[index] = open;
  if (subtree) {
    const level = s.outline.entries[index]!.level;
    for (let i = index + 1; i < s.outline.entries.length; i++) {
      if (s.outline.entries[i]!.level <= level) break;
      expanded[i] = open;
    }
  }
  return next(s, { expanded: Object.freeze(expanded) });
}

/**
 * One `[modal.index]` action. `page` is the number of rows the panel shows (ctrl+d, ctrl+u).
 */
export function outlineKey(
  s: OutlineState,
  { id, page = 10 }: { id: string; page?: number },
): { state: OutlineState; effect: OutlineEffect | null } {
  const half = Math.max(1, Math.floor(page / 2));
  const keep = { state: s, effect: null };
  if (s.query !== null) {
    const last = s.matches.length - 1;
    const to = (m: number) => ({
      state: next(s, { match: Math.max(0, Math.min(last, m)) }),
      effect: null,
    });
    switch (id) {
      case "index.down":
        return to(s.match + 1);
      case "index.up":
        return to(s.match - 1);
      case "index.first":
        return to(0);
      case "index.last":
        return to(last);
      case "index.half_down":
        return to(s.match + half);
      case "index.half_up":
        return to(s.match - half);
      case "index.follow": {
        const m = s.matches[s.match];
        return m ? { state: s, effect: { type: "follow", index: m.index } } : keep;
      }
      case "index.close":
        // Back to the whole outline, where it was before `/`.
        return {
          state: next(s, { query: null, matches: Object.freeze([]), match: 0 }),
          effect: null,
        };
      case "index.filter":
        return { state: s, effect: { type: "filter" } };
      default:
        return keep;
    }
  }
  if (id === "index.close") return { state: s, effect: { type: "close" } };
  if (s.selected < 0) return keep;
  const rows = visible(s);
  const at = Math.max(0, rows.indexOf(s.selected));
  const to = (r: number) => ({
    state: next(s, {
      selected: rows[Math.max(0, Math.min(rows.length - 1, r))]!,
    }),
    effect: null,
  });
  const sel = s.selected;
  const parent = s.parents[sel]!;
  switch (id) {
    case "index.down":
      return to(at + 1);
    case "index.up":
      return to(at - 1);
    case "index.first":
      return to(0);
    case "index.last":
      // Stryker disable next-line ArithmeticOperator: to() keeps the row within the list
      return to(rows.length - 1);
    case "index.half_down":
      return to(at + half);
    case "index.half_up":
      return to(at - half);
    case "index.expand":
      return s.hasChildren[sel] ? { state: setOpen(s, sel, true, false), effect: null } : keep;
    case "index.collapse":
      // As in the bookmarks panel: close it, or go to its parent.
      if (s.hasChildren[sel] && s.expanded[sel]) {
        return { state: setOpen(s, sel, false, false), effect: null };
      }
      return parent >= 0 ? { state: next(s, { selected: parent }), effect: null } : keep;
    case "index.expand_subtree":
    case "index.collapse_subtree":
      return s.hasChildren[sel]
        ? { state: setOpen(s, sel, id === "index.expand_subtree", true), effect: null }
        : keep;
    case "index.expand_all":
      return {
        state: next(s, { expanded: Object.freeze(s.expanded.map(() => true)) }),
        effect: null,
      };
    case "index.collapse_all": {
      let top = sel;
      while (s.parents[top]! >= 0) top = s.parents[top]!;
      return {
        state: next(s, { expanded: Object.freeze(s.expanded.map(() => false)), selected: top }),
        effect: null,
      };
    }
    case "index.follow":
      return { state: s, effect: { type: "follow", index: sel } };
    case "index.filter":
      return { state: setOutlineQuery(s, ""), effect: { type: "filter" } };
    default:
      return keep;
  }
}
