/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A bookmark's keyword and tags (docs/specs/bookmarks-tags-keywords.md): the checks of the two
 * keys a line's inline table holds beside its `url` (Behaviours 2 and 3), how they compare and are
 * written (Design decisions 8 and 9), what Places has of them as the file can hold it
 * (Behaviours 11 and 17), and the operations that bring Places' keywords and tags to the file's
 * lines (Design decisions 1, 2, 5, 6 and 10). bookmarks-file.ts reads the lines and plans the
 * bookmarks themselves; nothing here runs while `vimma.feature.bookmarksMeta` is off.
 *
 * Places keeps one keyword (beside one with POST data) and one set of tags per URL, so every
 * operation names a URL, not a bookmark. The file may come from someone else's repository, so
 * each value is measured before it is looked at, and a keyword, a tag or a URL is only ever a
 * value or a key of a Map or a Set, never an object's member.
 */
import { hasControl } from "../text/strings.ts";
import { tomlLiteral, tomlTypeName } from "./toml.ts";

/** The longest keyword a line may hold (Behaviour 2). */
export const MAX_KEYWORD = 64;
/** Places' tag limit, MAX_TAG_LENGTH (toolkit/components/places/Bookmarks.sys.mjs). */
export const MAX_TAG = 100;
/** The most tags one line may hold (Design decision 11). */
export const MAX_TAGS = 100;
/** What an error repeats of the file is cut to, so a 64 KiB URL never fills the status bar. */
export const ECHO = 80;

/**
 * C1 controls, bidirectional controls and invisible format characters: a name that shows as
 * something else in the Library and the panel. U+200D (the zero-width joiner of emoji) stays.
 */
export const HIDDEN =
  /[\u0080-\u009f\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;
/**
 * What no keyword holds beside HIDDEN: every character that shows as nothing, U+200D and U+00AD
 * too. A keyword acts once its word is typed, so one that looks like `g` must be `g`.
 */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;
/** Half of a UTF-16 pair alone, which Places may hold and neither UTF-8 nor TOML can write. */
const LONE_SURROGATE = /\p{Surrogate}/u;

/** `text` as an error repeats it: JSON-quoted, at most ECHO characters of it. */
export const echo = (text: string) =>
  JSON.stringify(text.length > ECHO ? `${text.slice(0, ECHO)}…` : text);

/** A bookmark's keyword, or null, and its tags, in sortTags' order. */
export type BookmarkMeta = { keyword: string | null; tags: string[] };

/**
 * A bookmark's keyword and tags in the base (Design decision 1). `owned`: its line was an inline
 * table, and `keyword` and `tags` are the line's; else they are what Places had. `places`: what
 * Places kept for an owned line when that was not the same, which no later run takes for an
 * outside change: what the first run left (Behaviour 15), or a keyword that was not free
 * (Behaviour 6).
 */
export type BaseMeta = BookmarkMeta & { owned: boolean; places?: BookmarkMeta };

/** One of Places' keywords; `postData`, null or "" when it carries none. */
export type PlacesKeyword = { keyword: string; url: string; postData?: string | null };

/** What Places holds: every keyword, and each tagged URL's tags. */
export type PlacesMeta = {
  keywords: Iterable<PlacesKeyword>;
  tags: ReadonlyMap<string, readonly string[]>;
};

/**
 * One write of Places' keywords or tags, in the order the host applies them, after the plan's
 * bookmark operations. `table` is the line's, and `line` where the keyword is set from. A keyword
 * that is replaced or moved is removed first, because `keywords.insert` cannot move one to a URL
 * that has another (moz_keywords is unique per page and POST data).
 */
export type MetaOp =
  | { op: "removeKeyword"; url: string; keyword: string; table: string }
  | { op: "setKeyword"; url: string; keyword: string; table: string; line: number }
  | { op: "untag"; url: string; tags: string[]; table: string }
  | { op: "tag"; url: string; tags: string[]; table: string };

const NONE: BookmarkMeta = Object.freeze({ keyword: null, tags: [] });

const unseen = (s: string) => hasControl(s) || HIDDEN.test(s) || LONE_SURROGATE.test(s);

/** A keyword as Places stores it (trimmed, lower case), or why the file refuses it. */
export function readKeyword(text: string): { keyword: string } | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { error: "keyword: empty; a bookmark without one has no keyword key" };
  const long = { error: `keyword: longer than ${MAX_KEYWORD} characters` };
  if (trimmed.length > MAX_KEYWORD) return long;
  const keyword = trimmed.toLowerCase();
  if (keyword.length > MAX_KEYWORD) return long;
  if (unseen(keyword) || INVISIBLE.test(keyword)) {
    return { error: "keyword: holds a control, bidirectional or invisible character" };
  }
  if (/\s/u.test(keyword)) {
    return { error: "keyword: no white space, since it is typed as one word" };
  }
  if (keyword.startsWith("@")) {
    return { error: "keyword: must not start with @, as search engines' do" };
  }
  if (/[./:?#]/.test(keyword)) {
    return { error: "keyword: none of . / : ? and #, which addresses hold" };
  }
  return { keyword };
}

/** A tag, trimmed, or why the file refuses it. */
function readTag(text: string): { tag: string } | { error: string } {
  const tag = text.trim();
  if (!tag) return { error: "tags: an empty tag" };
  if (tag.length > MAX_TAG) return { error: `tags: a tag longer than ${MAX_TAG} characters` };
  if (unseen(tag)) {
    return { error: "tags: a tag holds a control, bidirectional or invisible character" };
  }
  if (tag.includes(",")) return { error: `tags: ${echo(tag)} holds a comma` };
  return { tag };
}

/** A tag as Places matches it, without regard to case. */
const tagKey = (tag: string) => tag.toLowerCase();

/**
 * Case folded, then by the rules of one language, because getTagsForURI's `localeCompare` follows
 * the language of the machine, and the same tags must give the same line on every machine.
 */
const collator = new Intl.Collator("en");
function sortTags(tags: string[]) {
  return tags.sort(
    (a, b) => collator.compare(tagKey(a), tagKey(b)) || (a < b ? -1 : a > b ? 1 : 0),
  );
}

/** A line's `tags` as a set, or why the file refuses them. */
export function readTags(values: readonly unknown[]): { tags: string[] } | { error: string } {
  if (values.length > MAX_TAGS) return { error: `tags: more than ${MAX_TAGS} on one line` };
  const tags = new Map<string, string>();
  for (const v of values) {
    if (typeof v !== "string") {
      return { error: `tags: expected an array of strings, got ${tomlTypeName(v)} in it` };
    }
    const r = readTag(v);
    if ("error" in r) return r;
    if (tags.has(tagKey(r.tag))) return { error: `tags: ${echo(r.tag)} is there twice` };
    tags.set(tagKey(r.tag), r.tag);
  }
  return { tags: sortTags([...tags.values()]) };
}

/** `tags` without those of `gone`, without regard to case. */
function without(tags: readonly string[], gone: readonly string[]) {
  const keys = new Set(gone.map(tagKey));
  return tags.filter((t) => !keys.has(tagKey(t)));
}

export const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && !without(a, b).length;

/** Whether two bookmarks have one keyword and one set of tags (Design decision 8). */
export const sameMeta = (a: BookmarkMeta, b: BookmarkMeta) =>
  a.keyword === b.keyword && sameTags(a.tags, b.tags);

export const isEmptyMeta = (m: BookmarkMeta) => m.keyword === null && !m.tags.length;

/** A line's value as its inline table, on one line (Design decision 9). */
export function formatTable(url: string, meta: BookmarkMeta) {
  const keys = [`url = ${tomlLiteral(url)}`];
  if (meta.keyword !== null) keys.push(`keyword = ${tomlLiteral(meta.keyword)}`);
  if (meta.tags.length) {
    keys.push(
      `tags = [${sortTags([...meta.tags])
        .map(tomlLiteral)
        .join(", ")}]`,
    );
  }
  return `{ ${keys.join(", ")} }`;
}

/** A line's keyword and tags as the line writer compares what it meant with what reads back. */
export const metaKey = (meta: BookmarkMeta | undefined) =>
  meta ? [meta.keyword, sortTags([...meta.tags])] : null;

/** A Places URL as an href, as the file's lines are kept. */
export function normUrl(u: string | undefined) {
  try {
    // Stryker disable next-line StringLiteral: any non-URL throws, as ""
    return new URL(u ?? "").href;
  } catch {
    return u ?? "";
  }
}

/**
 * Places' keywords and tags by URL, with the changes a run makes to them. `at` gives what the
 * file can hold of a URL's (Behaviours 11 and 17): no keyword with POST data, and no keyword or
 * tag the file's rules refuse, which therefore never look like a change.
 */
export class MetaState {
  /** keyword → its URL, and whether it carries POST data */
  private holders = new Map<string, { url: string; post: boolean }>();
  private keywords = new Map<string, Set<string>>();
  private tags = new Map<string, string[]>();
  /** URL → how many of its tags the file refuses */
  private refused = new Map<string, number>();

  constructor(meta: PlacesMeta) {
    for (const { keyword, url, postData } of meta.keywords) {
      const k = keyword.trim().toLowerCase();
      if (!this.holders.has(k)) this.hold(k, { url: normUrl(url), post: !!postData });
    }
    for (const [url, list] of meta.tags) {
      const kept = new Map<string, string>();
      for (const t of list) {
        const r = readTag(t);
        if ("tag" in r && !kept.has(tagKey(r.tag))) kept.set(tagKey(r.tag), r.tag);
      }
      const tags = sortTags([...kept.values()]).slice(0, MAX_TAGS);
      const u = normUrl(url);
      this.tags.set(u, tags);
      this.refused.set(u, list.length - tags.length);
    }
  }

  private hold(keyword: string, to: { url: string; post: boolean }) {
    this.holders.set(keyword, to);
    const of = this.keywords.get(to.url);
    if (of) of.add(keyword);
    else this.keywords.set(to.url, new Set([keyword]));
  }

  /** The URL's one keyword without POST data, whether or not the file can hold it. */
  plain(url: string) {
    for (const k of this.keywords.get(url) ?? []) if (!this.holders.get(k)?.post) return k;
    return null;
  }

  at(url: string): BookmarkMeta {
    const k = this.plain(url);
    return {
      keyword: k !== null && "keyword" in readKeyword(k) ? k : null,
      tags: this.tags.get(url) ?? [],
    };
  }

  /** What `at` leaves out because the file's rules refuse it (Behaviour 18). */
  refusedAt(url: string) {
    const k = this.plain(url);
    return {
      keywords: k !== null && "error" in readKeyword(k) ? 1 : 0,
      tags: this.refused.get(url) ?? 0,
    };
  }

  holder(keyword: string) {
    return this.holders.get(keyword);
  }

  drop(keyword: string) {
    const h = this.holders.get(keyword);
    if (!h) return;
    this.holders.delete(keyword);
    this.keywords.get(h.url)?.delete(keyword);
  }

  give(keyword: string, url: string) {
    this.hold(keyword, { url, post: false });
  }

  setTags(url: string, tags: readonly string[]) {
    this.tags.set(url, sortTags([...tags]));
  }

  /** A bookmark's new URL takes the old one's keywords (keywords.reassign); tags stay. */
  reassign(from: string, to: string) {
    const moved = [...(this.keywords.get(from) ?? [])];
    if (!moved.length || from === to) return;
    for (const k of [...(this.keywords.get(to) ?? [])]) this.drop(k);
    for (const k of moved) {
      const post = !!this.holders.get(k)?.post;
      this.drop(k);
      this.hold(k, { url: to, post });
    }
  }

  /** The last bookmark of `url` went, so Places drops its keywords. */
  dropAll(url: string) {
    for (const k of [...(this.keywords.get(url) ?? [])]) this.drop(k);
  }
}

/**
 * A bookmark's line whose bookmark a run places: its keyword and tags (undefined for a URL
 * string, which owns none), what the base says of it (undefined when it has no entry, or the
 * table's base knows no keywords and tags), and whether that run is the table's `first`
 * (Design decision 2). `found`: the bookmark was in the folder already.
 */
export type PlacedLine = {
  table: string;
  line: number;
  path: string[];
  url: string;
  meta: BookmarkMeta | undefined;
  was: { url: string | undefined; meta: BaseMeta | undefined } | undefined;
  first: boolean;
  found: boolean;
};

/**
 * Brings Places' keywords and tags to the lines' (Behaviours 4, 6, 9, 10, 14 and 15).
 *
 * A table line's URL gets exactly its keyword and tags. What stays beside them is what the
 * table's first run found, until the line itself changes, and what the file cannot hold. A
 * keyword is never taken from a URL none of `lines` owns, nor from one with POST data.
 * @param state  Places' keywords and tags once the bookmark operations ran; changed as the
 *   operations returned change them
 * @param gone  URLs no bookmark has any more, with the tags the line of their last one owned
 * @param inFile  the URLs and the keywords of every table line of the file, skipped and paused
 *   ones too
 */
export function planMeta(
  state: MetaState,
  lines: readonly PlacedLine[],
  gone: readonly { table: string; url: string; tags: readonly string[] }[],
  inFile: { urls: ReadonlySet<string>; keywords: ReadonlySet<string> },
) {
  const removes: MetaOp[] = [];
  const sets: MetaOp[] = [];
  const untags: MetaOp[] = [];
  const tagged: MetaOp[] = [];
  const warnings: { line: number; message: string }[] = [];
  const adopt = new Map<string, { path: string[]; meta: BookmarkMeta }[]>();
  const outside: { table: string; line: number }[] = [];

  /** each owned URL → its lines, which the reader holds to one keyword and one set of tags */
  const owned = new Map<string, PlacedLine[]>();
  for (const l of lines) {
    if (!l.meta) continue;
    const of = owned.get(l.url);
    if (of) of.push(l);
    else owned.set(l.url, [l]);
  }
  const remove = (url: string, keyword: string, table: string) => {
    removes.push({ op: "removeKeyword", url, keyword, table });
    state.drop(keyword);
  };
  for (const [url, of] of owned) {
    const { meta, table, line } = of[0] as PlacedLine & { meta: BookmarkMeta };
    const now = state.at(url);
    // What the first run left beside the line, kept while the line stays as it was.
    let keepKeyword = false;
    const keepTags: string[] = [];
    for (const { first, was } of of) {
      const left = first
        ? now
        : was?.url === url && was.meta?.owned && sameMeta(was.meta, meta)
          ? was.meta.places
          : undefined;
      if (!left) continue;
      keepKeyword ||= left.keyword === now.keyword;
      keepTags.push(...left.tags);
    }

    if (meta.keyword !== now.keyword) {
      const holder = meta.keyword === null ? undefined : state.holder(meta.keyword);
      const taken = !!holder && (holder.post || !owned.has(holder.url));
      const free = meta.keyword !== null && !taken;
      // A URL has one keyword without POST data: a new one replaces one the file could not hold too.
      const old = free ? state.plain(url) : keepKeyword ? null : now.keyword;
      if (old !== null) remove(url, old, table);
      if (free) {
        const keyword = meta.keyword as string;
        if (holder) remove(holder.url, keyword, table);
        sets.push({ op: "setKeyword", url, keyword, table, line });
        state.give(keyword, url);
      } else if (holder) {
        const shown = holder.url.length > ECHO ? `${holder.url.slice(0, ECHO)}…` : holder.url;
        warnings.push({ line, message: `keyword ${meta.keyword} belongs to ${shown}; not set` });
      }
    }

    const add = without(meta.tags, now.tags);
    const extra = without(without(now.tags, meta.tags), keepTags);
    if (extra.length) untags.push({ op: "untag", url, tags: extra, table });
    if (add.length) tagged.push({ op: "tag", url, tags: add, table });
    if (extra.length || add.length) {
      state.setTags(url, [...without(now.tags, extra), ...add]);
    }
  }

  // Design decision 10: Places leaves the tags of a URL without a bookmark behind.
  for (const { table, url, tags } of gone) {
    const now = state.at(url).tags;
    const left = without(now, tags);
    if (left.length === now.length) continue;
    untags.push({ op: "untag", url, tags: without(now, left), table });
    state.setTags(url, left);
  }

  for (const l of lines) {
    if (l.meta) continue;
    const now = state.at(l.url);
    if (l.first) {
      // Two lines of one URL must agree, and one keyword has one URL: what would make the file an
      // error stays in Places alone.
      if (!l.found || inFile.urls.has(l.url)) continue;
      const keyword = now.keyword !== null && inFile.keywords.has(now.keyword) ? null : now.keyword;
      const meta = { keyword, tags: now.tags };
      if (isEmptyMeta(meta)) continue;
      const items = adopt.get(l.table) ?? [];
      items.push({ path: l.path, meta });
      adopt.set(l.table, items);
    } else if (l.was?.url === l.url && !l.was.meta?.owned && !sameMeta(l.was.meta ?? NONE, now)) {
      outside.push({ table: l.table, line: l.line });
    }
  }

  return {
    ops: [...removes, ...sets, ...untags, ...tagged],
    warnings,
    adopt: [...adopt].map(([table, items]) => ({ table, items })),
    outside,
  };
}

/** What the base stores for a line once Places holds `now` for its URL (Design decision 1). */
export function baseMeta(meta: BookmarkMeta | undefined, now: BookmarkMeta): BaseMeta | undefined {
  if (meta) return { owned: true, ...meta, ...(sameMeta(meta, now) ? {} : { places: now }) };
  // Nothing at all is the usual case, which an entry of a table that knows of them says unwritten.
  return isEmptyMeta(now) ? undefined : { owned: false, ...now };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseMeta(v: unknown): BookmarkMeta | null {
  if (!isRecord(v) || !(v.keyword === null || typeof v.keyword === "string")) return null;
  if (!Array.isArray(v.tags) || !v.tags.every((t) => typeof t === "string")) return null;
  return { keyword: v.keyword, tags: [...v.tags] };
}

/** A base entry's keyword and tags as stored, or null for anything else. */
export function parseBaseMeta(v: unknown): BaseMeta | null {
  const meta = parseMeta(v);
  if (!meta || !isRecord(v) || typeof v.owned !== "boolean") return null;
  if (v.places === undefined) return { owned: v.owned, ...meta };
  const places = parseMeta(v.places);
  return places && { owned: v.owned, ...meta, places };
}

/** What Places had for a line when the base was stored: `places`, or what the line had. */
const placesWas = (was: BaseMeta | undefined): BookmarkMeta => was?.places ?? was ?? NONE;

/** Whether Places' keyword or tags changed since the base (Design decision 1). */
export const changedInPlaces = (was: BaseMeta | undefined, now: BookmarkMeta) =>
  !sameMeta(placesWas(was), now);

/** Whether the line's keyword, tags or form changed since the base; `file` null: a URL string. */
export const changedInFile = (was: BaseMeta | undefined, file: BookmarkMeta | null) =>
  file ? !was?.owned || !sameMeta(was, file) : !!was?.owned;

/**
 * The three-way merge of one line's keyword and tags (Design decision 1, Behaviour 13), each on
 * its own: what only Places changed is taken, what the file changed stays. A line that changed
 * between a URL string and a table was changed in both.
 * @param file  the line's, null for a URL string
 * @returns the line's now, null for a URL string; `conflict`: both sides changed one to
 *   different values
 */
export function mergeMeta(
  was: BaseMeta | undefined,
  file: BookmarkMeta | null,
  now: BookmarkMeta,
): { meta: BookmarkMeta | null; conflict: boolean } {
  if (!changedInPlaces(was, now)) return { meta: file, conflict: false };
  if (!!file !== !!was?.owned) return { meta: file, conflict: !!file && !sameMeta(file, now) };
  if (!file || !was) return { meta: isEmptyMeta(now) ? null : now, conflict: false };
  const before = placesWas(was);
  let { keyword, tags } = file;
  let conflict = false;
  if (now.keyword !== before.keyword) {
    if (keyword === was.keyword) keyword = now.keyword;
    else conflict ||= keyword !== now.keyword;
  }
  if (!sameTags(now.tags, before.tags)) {
    if (sameTags(tags, was.tags)) {
      // Places' change alone, beside what the first run left there and the line never named.
      const kept = without(tags, without(before.tags, now.tags));
      const added = without(without(now.tags, before.tags), kept);
      tags = sortTags([...kept, ...added]).slice(0, MAX_TAGS);
    } else conflict ||= !sameTags(tags, now.tags);
  }
  const meta = { keyword, tags };
  return { meta: isEmptyMeta(meta) ? null : meta, conflict };
}

/**
 * The base of a line the merge wrote or kept, for the plan that follows. What Places has beside an
 * owned line is named only where the base already left it there and the file did not touch the
 * line: the plan puts back the rest.
 */
export function mergedBase(
  was: BaseMeta | undefined,
  file: BookmarkMeta | null,
  meta: BookmarkMeta | null,
  now: BookmarkMeta,
): BaseMeta | undefined {
  if (!meta) return baseMeta(undefined, now);
  const left = changedInFile(was, file) ? undefined : was?.places;
  if (!left) return { owned: true, ...meta };
  const tags = without(now.tags, meta.tags).filter((t) => !without([t], left.tags).length);
  const keyword =
    meta.keyword !== now.keyword && left.keyword === now.keyword ? now.keyword : meta.keyword;
  return baseMeta(meta, { keyword, tags: sortTags([...meta.tags, ...tags]) });
}

/**
 * A bookmark of the merged file. `url`, where it leads now; `file`, its line's keyword and tags
 * (null for a URL string or a new line), and `fileUrl`, the URL the line had, null for a new one;
 * `meta`, the merge's answer, null for a URL string; `outside`, whether Places' change is in it.
 */
export type Mark = {
  url: string;
  file: BookmarkMeta | null;
  fileUrl: string | null;
  meta: BookmarkMeta | null;
  outside: boolean;
};

/**
 * Makes the merged lines agree, as the reader demands (Behaviour 5) and Places does: each line
 * was merged alone, but one URL has one keyword and one set of tags, and one keyword one URL.
 * Where the sides disagree the file's lines win, and `fixed` ones, of tables the merge leaves as
 * they are, before all. Sets each mark's `meta`.
 * @returns the marks whose keyword from Places another line has
 */
export function agreeMarks<M extends Mark>(
  marks: readonly M[],
  fixed: readonly { url: string; meta: BookmarkMeta }[],
  state: MetaState,
): M[] {
  const lost: M[] = [];
  const fixedByUrl = new Map(fixed.map((f) => [f.url, f.meta]));
  const groups = new Map<string, M[]>();
  for (const m of marks) {
    const of = groups.get(m.url);
    if (of) of.push(m);
    else groups.set(m.url, [m]);
  }
  for (const [url, of] of groups) {
    const left = fixedByUrl.get(url);
    const from =
      of.find((m) => m.outside && (m.fileUrl === url || m.fileUrl === null)) ??
      of.find((m) => m.file && m.fileUrl === url) ??
      of.find((m) => m.meta);
    const meta = left ?? from?.meta ?? null;
    const owned = !!left || of.some((m) => m.file);
    // A URL string beside a table of its URL is valid and stays one.
    for (const m of of) m.meta = m.file || !owned ? meta : null;
  }

  const taken = new Map<string, string>();
  for (const { url, meta } of fixed) if (meta.keyword !== null) taken.set(meta.keyword, url);
  const pending: { url: string; of: M[]; keyword: string; rank: number }[] = [];
  for (const [url, of] of groups) {
    const keyword = of.find((m) => m.meta)?.meta?.keyword ?? null;
    if (keyword === null) continue;
    const named = of.some((m) => m.file?.keyword === keyword);
    const there = state.holder(keyword)?.url === url;
    pending.push({ url, of, keyword, rank: (named ? 0 : 2) + (there ? 0 : 1) });
  }
  pending.sort((a, b) => a.rank - b.rank);
  const free = (keyword: string, url: string) => (taken.get(keyword) ?? url) === url;
  for (const { url, of, keyword } of pending) {
    if (free(keyword, url)) {
      taken.set(keyword, url);
      continue;
    }
    const own = of.find((m) => m.file)?.file?.keyword ?? null;
    const next = own !== null && free(own, url) ? own : null;
    if (next !== null) taken.set(next, url);
    for (const m of of) {
      if (!m.meta) continue;
      lost.push(m);
      const meta = { keyword: next, tags: m.meta.tags };
      m.meta = isEmptyMeta(meta) ? null : meta;
    }
  }
  return lost;
}
