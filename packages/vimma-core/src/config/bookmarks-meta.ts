/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A bookmark's keyword and tags (docs/specs/bookmarks-tags-keywords.md): the checks of the two
 * keys a line's inline table holds beside its `url` (Behaviours 2 and 3), how they compare and are
 * written (Design decisions 8 and 9), what Places has of them as the file can hold it
 * (Behaviours 11 and 17), and the operations that bring Places' keywords and tags to the file's
 * lines (Design decisions 1, 2, 5, 6 and 10). bookmarks-file.ts reads the lines and plans the
 * bookmarks themselves.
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
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u2800]/u;
/**
 * What no tag holds beside HIDDEN: the same, and the line and paragraph separators, but for the
 * joiner and the variation selectors, which emoji and some names are written with.
 */
const INVISIBLE_IN_TAG =
  /(?!\u200d|\p{Variation_Selector})\p{Default_Ignorable_Code_Point}|[\u2028\u2029]/u;
/** The ideographic full stop, which a host name may hold in place of a dot. */
const FULL_STOP = /[\u3002\uff61]/u;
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
 * outside change: what the first run left (Behaviour 15), or a keyword that is not the file's
 * (Behaviour 6).
 */
export type BaseMeta = BookmarkMeta & { owned: boolean; places?: BookmarkMeta };

/**
 * A keyword the file set: its word and the URL a run set it for (Design decision 5). The base
 * lists them, and a run counts one as the file's only while Places holds that word for that URL
 * without POST data. Every other keyword in Places is the user's, which no line removes, replaces
 * or moves, whatever the lines, the base's entries or earlier runs say. The list is the only
 * thing that makes a keyword the file's, and all it can do wrong is to name fewer.
 */
export type FileKeyword = { keyword: string; url: string };

/**
 * The keywords and tags Places has that are kept out of the file although its rules allow them,
 * because a private window gave them (Behaviour 16). A keyword is one word in all of Places, so it
 * is recorded by the word alone and withheld wherever Places takes it. A tag is recorded with its
 * URL, and its name is withheld on every URL that gets it while the record names it. Each is
 * dropped once Places has it no more or a table line of its URL names it.
 */
export type Withheld = { keywords: string[]; tags: { url: string; tags: string[] }[] };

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
  // As the address bar reads it: a full-width dot or slash makes an address too, and a letter
  // may stand for several, or for a space and a mark.
  const plain = keyword.normalize("NFKC");
  if (plain.length > MAX_KEYWORD) return long;
  if (/\s/u.test(plain)) {
    return { error: "keyword: no white space, since it is typed as one word" };
  }
  if (plain.startsWith("@")) {
    return { error: "keyword: must not start with @, as search engines' do" };
  }
  if (/[./:?#]/.test(plain) || FULL_STOP.test(plain)) {
    return { error: "keyword: none of . / : ? and #, which addresses hold" };
  }
  return { keyword };
}

/** A tag, trimmed, or why the file refuses it. */
function readTag(text: string): { tag: string } | { error: string } {
  const tag = text.trim();
  if (!tag) return { error: "tags: an empty tag" };
  if (tag.length > MAX_TAG) return { error: `tags: a tag longer than ${MAX_TAG} characters` };
  if (unseen(tag) || INVISIBLE_IN_TAG.test(tag)) {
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

/** `meta` as a line holds it: the first MAX_TAGS of its tags, in their order (Behaviour 17). */
export const fitMeta = (m: BookmarkMeta): BookmarkMeta =>
  m.tags.length > MAX_TAGS ? { keyword: m.keyword, tags: m.tags.slice(0, MAX_TAGS) } : m;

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

/** Each URL's keywords, as `word\0postData` sorted, and its tags, sorted, by normUrl. */
function metaByUrl(meta: PlacesMeta) {
  const keywords = new Map<string, PlacesKeyword[]>();
  for (const k of meta.keywords) {
    const url = normUrl(k.url);
    keywords.set(url, [...(keywords.get(url) ?? []), k]);
  }
  const tags = new Map<string, { url: string; tags: readonly string[] }>();
  for (const [url, list] of meta.tags) if (list.length) tags.set(normUrl(url), { url, tags: list });
  const sig = (url: string) =>
    JSON.stringify([
      (keywords.get(url) ?? []).map((k) => `${k.keyword}\0${k.postData ?? ""}`).sort(),
      // tagURI takes a tag Places has in another case for that tag (TaggingService.sys.mjs).
      [...(tags.get(url)?.tags ?? [])].map(tagKey).sort(),
    ]);
  return { keywords, tags, sig };
}

/**
 * Places' keywords and tags as a run may take them (Behaviour 16). Places commits a keyword, and
 * `Bookmarks.insert` a tag, before it tells its observers, so a run can read a private window's
 * change before the mirror has marked its bookmark, and would take it into its base or the file
 * as a normal window's. Each URL whose keywords or tags in `read` are not those of `shown`, the
 * last read, and which `open` does not name, keeps `shown`'s, so that the run learns nothing of
 * it; a later run reads it with its mark, or without a private window in front. `open`: the
 * URLs (normUrl) a mark covers, whose change is withheld as it is. A keyword `shown` has at a
 * kept URL and `read` at another stays at the other, as Places has each word once.
 */
export function metaAsShown(
  read: PlacesMeta,
  shown: PlacesMeta,
  open: ReadonlySet<string>,
): PlacesMeta {
  const now = metaByUrl(read);
  const was = metaByUrl(shown);
  const kept = new Set<string>();
  const urls = [now.keywords, now.tags, was.keywords, was.tags].flatMap((m) => [...m.keys()]);
  for (const url of urls) {
    if (!open.has(url) && now.sig(url) !== was.sig(url)) kept.add(url);
  }
  if (!kept.size) return read;
  const keywords = [...read.keywords].filter((k) => !kept.has(normUrl(k.url)));
  const words = new Set(keywords.map((k) => k.keyword));
  const tags = new Map([...read.tags].filter(([url]) => !kept.has(normUrl(url))));
  for (const url of kept) {
    for (const k of was.keywords.get(url) ?? []) {
      if (words.has(k.keyword)) continue;
      words.add(k.keyword);
      keywords.push(k);
    }
    const t = was.tags.get(url);
    if (t) tags.set(t.url, t.tags);
  }
  return { keywords, tags };
}

/**
 * `meta` after one of the mirror's own writes (MetaOp), as Places applies it: a keyword set
 * replaces the word wherever it was and the URL's keyword without POST data. So the last read
 * knows the mirror's own write before its next read, and metaAsShown keeps no URL for it.
 */
export function metaAfter(meta: PlacesMeta, o: MetaOp): PlacesMeta {
  const url = normUrl(o.url);
  let keywords = [...meta.keywords];
  const tags = new Map(meta.tags);
  if (o.op === "setKeyword") {
    keywords = keywords.filter(
      (k) => k.keyword !== o.keyword && !(normUrl(k.url) === url && !k.postData),
    );
    keywords.push({ keyword: o.keyword, url: o.url, postData: null });
  } else if (o.op === "removeKeyword") {
    keywords = keywords.filter((k) => k.keyword !== o.keyword);
  } else {
    const key = [...tags.keys()].find((u) => normUrl(u) === url) ?? o.url;
    const list = new Map((tags.get(key) ?? []).map((t) => [tagKey(t), t]));
    for (const t of o.tags) {
      if (o.op === "untag") list.delete(tagKey(t));
      else if (!list.has(tagKey(t))) list.set(tagKey(t), t);
    }
    if (list.size) tags.set(key, [...list.values()]);
    else tags.delete(key);
  }
  return { keywords, tags };
}

/**
 * Places' keywords and tags by URL, with the changes a run makes to them. `at` gives what the
 * file can hold of a URL's (Behaviours 11, 16 and 17): no keyword with POST data, and no keyword
 * or tag that the file's rules refuse or that is withheld. Those therefore never look like a
 * change, are never written, and stay in Places.
 */
export class MetaState {
  /** keyword → its URL, and whether it carries POST data */
  private holders = new Map<string, { url: string; post: boolean }>();
  private keywords = new Map<string, Set<string>>();
  private tags = new Map<string, string[]>();
  /** URL → how many of its tags the file refuses */
  private refused = new Map<string, number>();
  private withheldKeywords = new Set<string>();
  private withheldTags = new Map<string, string[]>();
  /** The URLs a private window changed since the last run. */
  private touched: ReadonlySet<string> = new Set();
  /** keyword → the URL the file set it for, while Places holds it there without POST data */
  private own = new Map<string, string>();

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
      const tags = sortTags([...kept.values()]);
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
    // Stryker disable next-line OptionalChaining: every keyword of a URL's set is held (hold and drop change both)
    for (const k of this.keywords.get(url) ?? []) if (!this.holders.get(k)?.post) return k;
    return null;
  }

  at(url: string): BookmarkMeta {
    const k = this.plain(url);
    return {
      keyword: k !== null && !this.withholds(k) && "keyword" in readKeyword(k) ? k : null,
      tags: this.tags.get(url) ?? [],
    };
  }

  withholds(keyword: string) {
    return this.withheldKeywords.has(keyword);
  }

  /** Withholds the keyword wherever it is, unless Places has it no more or with POST data. */
  withholdKeyword(keyword: string) {
    if (this.holders.get(keyword)?.post === false) this.withheldKeywords.add(keyword);
  }

  /** Withholds those of `tags` that the URL has. */
  withholdTags(url: string, tags: readonly string[]) {
    const all = this.tags.get(url);
    if (!all || !tags.length) return;
    const left = without(all, tags);
    if (left.length === all.length) return;
    this.tags.set(url, left);
    const hidden = this.withheldTags.get(url);
    const more = without(all, left);
    if (hidden) hidden.push(...more);
    else this.withheldTags.set(url, more);
  }

  /**
   * Withholds every tag named in `names` on every URL but where `known` has it: Places copies a
   * URL's tags to the URL a bookmark is given in the Library, so a withheld name that turns up
   * on another URL may be the withheld tag itself.
   * @param names  tag names without regard to case, as tagKey gives them
   * @param known  each URL's names that are the base's, the same way
   */
  withholdNames(names: ReadonlySet<string>, known: ReadonlyMap<string, ReadonlySet<string>>) {
    for (const [url, tags] of this.tags) {
      const mine = known.get(url);
      const hit = tags.filter((t) => names.has(tagKey(t)) && !mine?.has(tagKey(t)));
      if (hit.length) this.withholdTags(url, hit);
    }
  }

  /** Marks the URLs a private window changed since the last run. */
  touch(urls: ReadonlySet<string>) {
    this.touched = urls;
  }

  /** Whether a private window changed the URL's bookmarks, keyword or tags since the last run. */
  changedPrivately(url: string) {
    return this.touched.has(url);
  }

  /** A table line of the URL names its keyword and tags, so they are the file's. */
  name(url: string, meta: BookmarkMeta) {
    if (meta.keyword !== null && this.holders.get(meta.keyword)?.url === url) {
      this.withheldKeywords.delete(meta.keyword);
    }
    const hidden = this.withheldTags.get(url);
    if (!hidden || !meta.tags.length) return;
    const left = without(hidden, meta.tags);
    if (left.length === hidden.length) return;
    this.tags.set(url, sortTags([...(this.tags.get(url) ?? []), ...without(hidden, left)]));
    this.withheldTags.set(url, left);
  }

  /** What is withheld, for the base; undefined for nothing. */
  withheld(): Withheld | undefined {
    const keywords = [...this.withheldKeywords].sort();
    const tags = [...this.withheldTags]
      .filter(([, of]) => of.length)
      .map(([url, of]) => ({ url, tags: sortTags([...of]) }))
      .sort((a, b) => (a.url < b.url ? -1 : 1));
    return keywords.length || tags.length ? { keywords, tags } : undefined;
  }

  /** What an export leaves out of the URL's line: what the rules refuse, and tags over MAX_TAGS. */
  refusedAt(url: string) {
    const k = this.plain(url);
    const over = (this.tags.get(url)?.length ?? 0) - MAX_TAGS;
    return {
      keywords: k !== null && "error" in readKeyword(k) ? 1 : 0,
      tags: (this.refused.get(url) ?? 0) + Math.max(0, over),
    };
  }

  holder(keyword: string) {
    return this.holders.get(keyword);
  }

  /**
   * Takes the base's record of the keywords the file set, as far as Places bears it out: the
   * word at that URL, without POST data. An entry for anything else gives the file nothing.
   */
  ownKeywords(record: readonly FileKeyword[]) {
    for (const { keyword, url } of record) {
      const h = this.holders.get(keyword);
      if (h && !h.post && h.url === url) this.own.set(keyword, url);
    }
  }

  /** Whether the file set `keyword` for `url`, so that a line may remove it or move it. */
  isOwn(keyword: string, url: string) {
    return this.own.get(keyword) === url && !this.withholds(keyword);
  }

  /** The record for the base: the file's keywords that are still where it set them. */
  fileKeywords(): FileKeyword[] | undefined {
    const list = [...this.own]
      .map(([keyword, url]) => ({ keyword, url }))
      .sort((a, b) => (a.keyword < b.keyword ? -1 : 1));
    return list.length ? list : undefined;
  }

  /** The file's keywords at `url`. */
  ownAt(url: string) {
    return [...(this.keywords.get(url) ?? [])].filter((k) => this.isOwn(k, url));
  }

  /**
   * The keywords at `url` that are not the file's: the user's, one with POST data, one a private
   * window gave. No write of the mirror may make Firefox move or drop one (Behaviour 6).
   */
  othersAt(url: string) {
    return [...(this.keywords.get(url) ?? [])].filter((k) => !this.isOwn(k, url));
  }

  /** The last bookmark of `url` went, so Firefox drops its keywords. */
  dropAll(url: string) {
    for (const k of [...(this.keywords.get(url) ?? [])]) this.drop(k);
  }

  /** Every URL that has a keyword. */
  keywordUrls() {
    return [...this.keywords.keys()];
  }

  /** A copy to plan on without changing this one. */
  clone() {
    const copy = new MetaState({ keywords: [], tags: new Map() });
    const { holders, keywords, tags, refused, withheldKeywords, withheldTags, own } = this;
    Object.assign(copy, {
      holders: new Map(holders),
      keywords: new Map([...keywords].map(([url, of]) => [url, new Set(of)])),
      tags: new Map(tags),
      refused: new Map(refused),
      withheldKeywords: new Set(withheldKeywords),
      withheldTags: new Map(withheldTags),
      touched: this.touched,
      own: new Map(own),
    });
    return copy;
  }

  /** The keywords Firefox finds at `url` once the mirror has removed `gone`. */
  foundAt(url: string, gone: ReadonlySet<string> = new Set()) {
    return [...(this.keywords.get(url) ?? [])].filter((k) => !gone.has(k));
  }

  /**
   * The keywords in the way of removing bookmarks: those the removal would make Firefox delete
   * that the mirror must not, or cannot, let it delete. When a removed bookmark's URL has a
   * keyword, `Bookmarks.remove` deletes the keywords of every URL that is left without a
   * bookmark, in all of Places and not only among the removed URLs (PlacesUtils.sys.mjs,
   * keywords.removeFromURLsIfNotBookmarked), and then throws for a URL it was not given, after
   * the removal has committed. So in the way are: a keyword that is not the file's at a removed
   * URL without a bookmark left, and any keyword at another URL without a bookmark.
   * @param removed  the URLs of the bookmarks to remove
   * @param bookmarked  whether a URL has a bookmark once they are gone, the tags' aside
   * @param gone  the keywords of the file's that the mirror removes first: Firefox does not
   *   find those
   */
  sweptBy(
    removed: ReadonlySet<string>,
    bookmarked: (url: string) => boolean,
    gone: ReadonlySet<string> = new Set(),
  ) {
    const out: { keyword: string; url: string }[] = [];
    if (![...removed].some((url) => this.foundAt(url, gone).length)) return out;
    for (const url of this.keywords.keys()) {
      if (bookmarked(url)) continue;
      for (const keyword of this.foundAt(url, gone)) {
        if (!removed.has(url) || !this.isOwn(keyword, url)) out.push({ keyword, url });
      }
    }
    return out;
  }

  /**
   * How a warning names one of `keywords`: by its word, unless a private window gave it
   * (Behaviour 16: the status bar shows in every window) or the file's rules refuse it.
   */
  shown(keywords: readonly string[]) {
    const k = keywords.find((w) => !this.withholds(w) && "keyword" in readKeyword(w));
    return k === undefined ? "a keyword" : `keyword ${k}`;
  }

  drop(keyword: string) {
    const h = this.holders.get(keyword);
    if (!h) return;
    this.holders.delete(keyword);
    this.withheldKeywords.delete(keyword);
    this.own.delete(keyword);
    // Stryker disable next-line OptionalChaining: a held keyword's URL always has its set (hold)
    this.keywords.get(h.url)?.delete(keyword);
  }

  give(keyword: string, url: string) {
    this.hold(keyword, { url, post: false });
  }

  setTags(url: string, tags: readonly string[]) {
    this.tags.set(url, sortTags([...tags]));
  }
}

/** The base as placesState reads it: each table's entries, and what the last run withheld. */
type KnownBase = {
  tables: readonly {
    entries: readonly { guid: string; url?: string; meta?: BaseMeta }[];
  }[];
  withheld?: Withheld;
  fileKeywords?: readonly FileKeyword[];
};

/**
 * Places' keywords and tags as one run sees them: without what a private window gave
 * (Behaviour 16). The rule, which holds whatever the lines, the tables' pauses and the bookmarks
 * are:
 *
 * - a keyword the base withholds is withheld wherever Places has it now;
 * - a tag the base withholds on a URL is withheld there, and its name on every URL whose base
 *   entries do not have it;
 * - on each URL of a bookmark in `privately`, and on the URL its base entry had, the keyword and
 *   the tags that no base entry of that URL has are withheld, and those tags' names as the line
 *   above says.
 *
 * So what one run withholds, the next does too, wherever Places has taken it since: a keyword
 * follows a bookmark's new URL and is one word in all of Places, and tags reach another URL only
 * as a copy of their names. A value comes back only when a table line of its URL names it.
 * `planMirror` and `mergeOutside` keep the other half: a base entry knows of its URL only what
 * Places still has (knownNow), so a value that left Places and came back is not the base's.
 * @param privately  the bookmarks (and folders, with all in them) changed or made there since
 *   the last run
 * @param lines  the file's table lines, paused and skipped ones too
 */
export function placesState(
  meta: PlacesMeta,
  base: KnownBase | null,
  urlNow: (guid: string) => string | undefined,
  privately: Iterable<string>,
  lines: readonly { url: string; meta: BookmarkMeta }[],
): MetaState {
  const state = new MetaState(meta);
  // Stryker disable next-line ArrayDeclaration: a stand-in string is no record of a keyword and its URL
  state.ownKeywords(base?.fileKeywords ?? []);
  const record = base?.withheld;
  const names = new Set<string>();
  // Stryker disable next-line ArrayDeclaration: a stand-in string names no keyword Places holds
  for (const k of record?.keywords ?? []) state.withholdKeyword(k);
  for (const { url, tags } of record?.tags ?? []) {
    for (const t of tags) names.add(tagKey(t));
    state.withholdTags(url, tags);
  }
  const touched = new Set<string>();
  // The URL a base entry had for the bookmark too: Firefox moves every keyword of the URL a
  // bookmark leaves to its new one (keywords.reassign), so what the old URL lost is the same
  // private window's change.
  const baseUrl = new Map<string, string>();
  for (const t of base?.tables ?? []) {
    for (const e of t.entries) if (e.url !== undefined) baseUrl.set(e.guid, e.url);
  }
  for (const guid of privately) {
    for (const url of [urlNow(guid), baseUrl.get(guid)]) if (url !== undefined) touched.add(url);
  }
  state.touch(touched);

  if (touched.size || names.size) {
    /** URL → the keywords, and the tag names, of its base entries */
    const keywords = new Map<string, Set<string>>();
    const tags = new Map<string, Set<string>>();
    for (const t of base?.tables ?? []) {
      for (const { url, meta: was } of t.entries) {
        if (url === undefined || !was) continue;
        for (const m of [was, was.places]) {
          if (!m) continue;
          if (m.keyword !== null) {
            const of = keywords.get(url);
            if (of) of.add(m.keyword);
            else keywords.set(url, new Set([m.keyword]));
          }
          if (!m.tags.length) continue;
          let of = tags.get(url);
          if (!of) tags.set(url, (of = new Set()));
          for (const tag of m.tags) of.add(tagKey(tag));
        }
      }
    }
    for (const url of touched) {
      const k = state.plain(url);
      if (k !== null && !keywords.get(url)?.has(k)) state.withholdKeyword(k);
      const mine = tags.get(url);
      for (const tag of state.at(url).tags) if (!mine?.has(tagKey(tag))) names.add(tagKey(tag));
    }
    // The tags of the touched URLs are among these: their names were added just above.
    if (names.size) state.withholdNames(names, tags);
  }
  for (const l of lines) state.name(l.url, l.meta);
  return state;
}

/**
 * What a base entry knows of its URL once Places holds `now` for it, or undefined for nothing: a
 * keyword or tag that Places has no more, and that no line names, is the base's no longer. A
 * table that is paused, and a run that asks, keep their base entries; without this a value that
 * left Places meanwhile and that a private window gave again would count as known.
 */
export function knownNow(was: BaseMeta, now: BookmarkMeta): BaseMeta | undefined {
  const have = new Set(now.tags.map(tagKey));
  if (!was.owned) {
    const keyword = was.keyword === now.keyword ? was.keyword : null;
    const tags = was.tags.filter((t) => have.has(tagKey(t)));
    if (keyword === was.keyword && tags.length === was.tags.length) return was;
    return keyword === null && !tags.length ? undefined : { owned: false, keyword, tags };
  }
  const beside = was.places;
  if (!beside) return was;
  // What the line names stays: a tag of the line that Places lost is an outside change to merge.
  const line = new Set(was.tags.map(tagKey));
  const tags = beside.tags.filter((t) => have.has(tagKey(t)) || line.has(tagKey(t)));
  const keyword = beside.keyword === now.keyword ? beside.keyword : was.keyword;
  if (keyword === beside.keyword && tags.length === beside.tags.length) return was;
  const places = { keyword, tags };
  const own = { owned: true as const, keyword: was.keyword, tags: was.tags };
  return sameMeta(places, own) ? own : { ...own, places };
}

/**
 * The base to keep while a plan applies, for a run that stops before its writes are done (a write
 * fails, Firefox quits): an owned line whose keyword the plan removes from its URL first, so that
 * another bookmark's new URL does not take it along, and sets there again after the bookmark
 * writes, says that Places holds no keyword beside it. The next merge then reads neither the
 * removal nor the keyword's return as a change made in Firefox, and the run that follows sets it
 * again.
 * Returns `base` itself when the plan removes no such keyword.
 */
export function whileApplying<
  E extends { url?: string; meta?: BaseMeta },
  T extends { entries: E[] },
  B extends { tables: T[] },
>(base: B, metaOps: readonly { op: string; keyword?: string; url?: string }[]): B {
  const pairs = (op: string) =>
    new Set(metaOps.flatMap((o) => (o.op === op ? [`${o.keyword}\0${o.url}`] : [])));
  const set = pairs("setKeyword");
  const going = new Set([...pairs("removeKeyword")].filter((p) => set.has(p)));
  if (!going.size) return base;
  let changed = false;
  const tables = base.tables.map((t) => {
    let entries: E[] | undefined;
    for (const [i, e] of t.entries.entries()) {
      const m = e.meta;
      const k = m?.owned ? placesWas(m).keyword : null;
      if (!m || k === null || e.url === undefined || !going.has(`${k}\0${e.url}`)) continue;
      entries ??= [...t.entries];
      const next = { ...e };
      const meta = baseMeta(
        { keyword: m.keyword, tags: m.tags },
        { keyword: null, tags: placesWas(m).tags },
      );
      if (meta) next.meta = meta;
      else delete next.meta;
      entries[i] = next;
    }
    if (!entries) return t;
    changed = true;
    return { ...t, entries };
  });
  return changed ? { ...base, tables } : base;
}

/** A base's tables with each entry's keyword and tags as knownNow leaves them; copies what changes. */
export function knownTables<
  E extends { url?: string; meta?: BaseMeta },
  T extends { entries: E[] },
>(tables: readonly T[], state: MetaState): T[] {
  return tables.map((t) => {
    let entries: E[] | undefined;
    for (const [i, e] of t.entries.entries()) {
      if (!e.meta || e.url === undefined) continue;
      const m = knownNow(e.meta, state.at(e.url));
      if (m === e.meta) continue;
      entries ??= [...t.entries];
      const next = { ...e };
      if (m) next.meta = m;
      else delete next.meta;
      entries[i] = next;
    }
    return entries ? { ...t, entries } : t;
  });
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

/** What a URL-string line takes over from Places: its path and URL, and its keyword and tags. */
export type AdoptedMeta = { path: string[]; url: string; meta: BookmarkMeta };

/**
 * Brings Places' keywords and tags to the lines' (Behaviours 4, 6, 9, 10, 14 and 15).
 *
 * A table line's URL gets exactly its tags, beside those the table's first run found, until the
 * line itself changes, and those the file cannot hold. Its keyword is set, replaced, removed or
 * taken from another URL only where the URL has none or one the file set (`state.isOwn`): any
 * other keyword stays where Places has it, with a warning at a line that names another one for
 * its URL, or names it for another URL.
 * @param state  Places' keywords and tags once the bookmark operations ran; changed as the
 *   operations returned change them
 * @param gone  URLs no bookmark has any more, with the tags the line of their last one owned
 * @param vacated  URLs no line of the file has any more that hold a keyword of the file's
 *   beside one that is not: the file's goes with its line, as it would with the URL's last
 *   bookmark, which the host keeps there for the other keyword
 * @param inFile  the URLs and the keywords of every table line of the file, skipped and paused
 *   ones too
 */
export function planMeta(
  state: MetaState,
  lines: readonly PlacedLine[],
  gone: readonly { table: string; url: string; tags: readonly string[] }[],
  vacated: readonly { table: string; url: string }[],
  inFile: { urls: ReadonlySet<string>; keywords: ReadonlySet<string> },
) {
  const removes: MetaOp[] = [];
  const sets: MetaOp[] = [];
  const untags: MetaOp[] = [];
  const tagged: MetaOp[] = [];
  const warnings: { line: number; message: string }[] = [];
  const adopt = new Map<string, AdoptedMeta[]>();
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
  for (const { table, url } of vacated) {
    for (const keyword of state.ownAt(url)) remove(url, keyword, table);
  }
  for (const [url, of] of owned) {
    const { meta, table, line } = of[0] as PlacedLine & { meta: BookmarkMeta };
    // Again, now that the bookmark operations ran: a keyword is the line's once it is back at
    // the line's URL.
    state.name(url, meta);
    const now = state.at(url);
    // The tags the first run left beside the line, kept while the line stays as it was.
    const keepTags: string[] = [];
    for (const { first, was } of of) {
      const left = first
        ? now
        : was?.url === url && was.meta?.owned && sameMeta(was.meta, meta)
          ? was.meta.places
          : undefined;
      if (left) keepTags.push(...left.tags);
    }

    const want = meta.keyword;
    // The URL's one keyword without POST data, also one the file cannot hold or that is withheld.
    const plain = state.plain(url);
    if (want !== plain && plain !== null && !state.isOwn(plain, url)) {
      // Behaviour 6: not the file's, so it stays, and with it the line's own is not set.
      const shown = !state.withholds(plain) && "keyword" in readKeyword(plain);
      if (want !== null) {
        warnings.push({
          line,
          message: `keyword ${want} not set: ${shownUrl(url)} keeps ${
            shown ? `${plain},` : "one"
          } set outside the file; remove it in Firefox to use ${want}`,
        });
      } else if (shown && of.some(({ was }) => was?.url === url && namedBy(was.meta, plain))) {
        // The line named it until now, so its edit reads as a removal: say why nothing went.
        warnings.push({
          line,
          message: `keyword ${plain} stays: set outside the file; remove it in Firefox`,
        });
      }
    } else if (want !== plain) {
      const holder = want === null ? undefined : state.holder(want);
      if (plain !== null) remove(url, plain, table);
      if (holder && !state.isOwn(want as string, holder.url)) {
        // A private window gave it: where it leads is not shown in other windows (Behaviour 16).
        const where = state.withholds(want as string) ? "another bookmark" : shownUrl(holder.url);
        warnings.push({ line, message: `keyword ${want} belongs to ${where}; not set` });
      } else if (want !== null) {
        // The file's own keyword at another URL, whose line names it no more (Behaviour 5).
        if (holder) remove(holder.url, want, table);
        sets.push({ op: "setKeyword", url, keyword: want, table, line });
        state.give(want, url);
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
      // Two lines of one URL must agree, and one keyword has one URL: a line that would make the
      // file an error stays a URL string. So does its tags' line when only the keyword is another
      // line's: a table without it would say that the bookmark has none, and give it away.
      if (!l.found || inFile.urls.has(l.url) || isEmptyMeta(now)) continue;
      if (now.keyword !== null && inFile.keywords.has(now.keyword)) continue;
      const items = adopt.get(l.table) ?? [];
      items.push({ path: l.path, url: l.url, meta: fitMeta(now) });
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

/** Whether a base entry says that its line, an inline table, named `keyword`. */
const namedBy = (was: BaseMeta | undefined, keyword: string) =>
  was?.owned === true && was.keyword === keyword;

/** A URL as a warning shows it, cut at ECHO characters. */
export const shownUrl = (url: string) => (url.length > ECHO ? `${url.slice(0, ECHO)}…` : url);

/** What the base stores for a line once Places holds `now` for its URL (Design decision 1). */
export function baseMeta(meta: BookmarkMeta | undefined, now: BookmarkMeta): BaseMeta | undefined {
  if (meta) return { owned: true, ...meta, ...(sameMeta(meta, now) ? {} : { places: now }) };
  // Nothing at all is the usual case, which an entry of a table that knows of them says unwritten.
  return isEmptyMeta(now) ? undefined : { owned: false, ...now };
}

/**
 * A paused table's base entry once a run changed what Places holds for its URL from `before` to
 * `after`. The run places none of the table's lines, but a keyword and tags belong to the URL,
 * so a line of another table can change them. The entry takes that change as known, so that the
 * merge after the pause does not read the file's own write as one made in Firefox; a change made
 * in Firefox that the entry does not know yet stays a change. `privately`: a private window
 * changed the URL since the last run. Marks are kept per bookmark, but such a change is the
 * URL's: the run withholds what it gave (Behaviour 16) and drops the mark of another table's
 * bookmark of the URL, or of one that left the URL, while the paused bookmark itself may carry
 * none. The entry therefore takes all that Places holds now, as a placed line's entry does, so
 * that the merge after the pause does not read the private change as one of a normal window.
 */
export function pausedMeta(
  was: BaseMeta | undefined,
  before: BookmarkMeta,
  after: BookmarkMeta,
  privately: boolean,
): BaseMeta | undefined {
  if (!privately && sameMeta(before, after)) return was;
  const own = was?.owned ? { keyword: was.keyword, tags: was.tags } : undefined;
  if (privately) return baseMeta(own, after);
  const known = placesWas(was);
  const keyword = known.keyword === before.keyword ? after.keyword : known.keyword;
  const kept = without(known.tags, without(before.tags, after.tags));
  const tags = sortTags([...kept, ...without(without(after.tags, before.tags), kept)]);
  return baseMeta(own, { keyword, tags });
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseMeta(v: unknown): BookmarkMeta | null {
  if (!isRecord(v) || !(v.keyword === null || typeof v.keyword === "string")) return null;
  if (!Array.isArray(v.tags) || !v.tags.every((t) => typeof t === "string")) return null;
  return { keyword: v.keyword, tags: [...v.tags] };
}

/** The base's withheld keywords and tags as stored, or null for anything else. */
export function parseWithheld(v: unknown): Withheld | null {
  if (!isRecord(v) || !Array.isArray(v.keywords) || !Array.isArray(v.tags)) return null;
  const out: Withheld = { keywords: [], tags: [] };
  for (const k of v.keywords) {
    if (typeof k !== "string") return null;
    out.keywords.push(k);
  }
  for (const t of v.tags) {
    const tags = isRecord(t) && parseMeta({ keyword: null, tags: t.tags })?.tags;
    if (!tags || typeof t.url !== "string") return null;
    out.tags.push({ url: t.url, tags });
  }
  return out;
}

/** A base entry's keyword and tags as stored, or null for anything else. */
export function parseBaseMeta(v: unknown): BaseMeta | null {
  const meta = parseMeta(v);
  if (!meta || !isRecord(v) || typeof v.owned !== "boolean") return null;
  if (v.places === undefined) return { owned: v.owned, ...meta };
  const places = parseMeta(v.places);
  return places && { owned: v.owned, ...meta, places };
}

/** The base's record of the file's keywords as stored, or null for anything else. */
export function parseFileKeywords(v: unknown): FileKeyword[] | null {
  if (!Array.isArray(v)) return null;
  const out: FileKeyword[] = [];
  for (const k of v) {
    if (!isRecord(k) || typeof k.keyword !== "string" || typeof k.url !== "string") return null;
    out.push({ keyword: k.keyword, url: k.url });
  }
  return out;
}

/**
 * The record of the file's keywords once the host applied a plan: `record`, the plan's base's,
 * without the keywords the run removed, and with each one it set itself and then found in Places
 * at that URL. A keyword that was already where a line names it is not among `set`: the file did
 * not set it.
 */
export function recordKeywords(
  record: readonly FileKeyword[] | undefined,
  done: { set: readonly FileKeyword[]; removed: readonly string[] },
): FileKeyword[] | undefined {
  const set = new Map(done.set.map((k) => [k.keyword, k.url]));
  // Stryker disable next-line MethodExpression: `set` keeps a keyword the run set out of the list too
  const gone = new Set(done.removed.filter((k) => !set.has(k)));
  const list = (record ?? []).filter((k) => !gone.has(k.keyword) && !set.has(k.keyword));
  for (const [keyword, url] of set) list.push({ keyword, url });
  list.sort((a, b) => (a.keyword < b.keyword ? -1 : 1));
  return list.length ? list : undefined;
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
  if (!file || !was) return { meta: isEmptyMeta(now) ? null : fitMeta(now), conflict: false };
  const before = placesWas(was);
  let { keyword, tags } = file;
  let conflict = false;
  // A keyword that stood beside the line in place of the one it names (Behaviour 6) is the
  // user's, and so is what Firefox does with it: removed or replaced there, it is no change to
  // the line, which keeps its keyword and gets it set once the URL is free.
  if (now.keyword !== before.keyword && (was.keyword === null || before.keyword === was.keyword)) {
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
  // A line keeps its form where the merge takes nothing from Places' change: only a line that
  // Places' change leaves with neither is written as a URL string again (Behaviour 13).
  if (sameMeta(meta, file)) return { meta: file, conflict };
  return { meta: isEmptyMeta(meta) ? null : meta, conflict };
}

/**
 * The base of a line the merge wrote or kept, for the plan that follows. What Places has beside an
 * owned line is named only where the base already left it there and the file did not touch the
 * line: the plan puts back the rest.
 *
 * Where the run has yet to write what the file changed (the line's keyword or tags, or its URL,
 * where they are another URL's), the base says what Places holds and the line as the base had
 * it, so that the change stays the file's for the plan. A run that stops before those writes (a
 * write fails, Firefox quits) leaves this base to the next merge, which would otherwise read the
 * missing keyword or tag as removed in Firefox, or a tag the file removed as given there, and
 * write that over the line (Design decision 5, a run that stops).
 * @param moved  the file gave the line another URL since the base
 */
export function mergedBase(
  was: BaseMeta | undefined,
  file: BookmarkMeta | null,
  meta: BookmarkMeta | null,
  now: BookmarkMeta,
  moved = false,
): BaseMeta | undefined {
  if (!meta) return baseMeta(undefined, now);
  const edited = moved || changedInFile(was, file);
  const left = edited ? undefined : was?.places;
  let next: BaseMeta | undefined = { owned: true, ...meta };
  if (left) {
    const tags = without(now.tags, meta.tags).filter((t) => !without([t], left.tags).length);
    const keyword =
      meta.keyword !== now.keyword && left.keyword === now.keyword ? now.keyword : meta.keyword;
    next = baseMeta(meta, { keyword, tags: sortTags([...meta.tags, ...tags]) });
  }
  // A line the file did not change keeps the file's value in the base: what Places has otherwise
  // is a change the plan puts back.
  if (!edited || sameMeta(placesWas(next), now)) return next;
  return baseMeta(was?.owned ? { keyword: was.keyword, tags: was.tags } : undefined, now);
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
 * they are, before all. A bookmark without a table line whose keyword another line has stays a
 * URL string, tags and all, because a table without the keyword would give it away. Sets each
 * mark's `meta`.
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
    // A table line first: it has the file's own edit, which a string line knows nothing of. And
    // of those, one that led here in the file before one that Places brought here.
    const tables = of.filter((m) => m.file);
    const here = tables.filter((m) => m.fileUrl === url);
    const from = here.find((m) => m.outside) ?? here[0] ?? tables[0] ?? of.find((m) => m.meta);
    const meta = left ?? from?.meta ?? null;
    const owned = !!left || of.some((m) => m.file);
    // A URL string beside a table of its URL is valid and stays one.
    for (const m of of) m.meta = m.file || !owned ? meta : null;
  }

  const taken = new Map<string, string>();
  for (const { url, meta } of fixed) if (meta.keyword !== null) taken.set(meta.keyword, url);
  // Stryker disable next-line ArrayDeclaration: a stand-in has keyword undefined and rank NaN; the sort keeps it first and the rest in order, and no lookup asks for undefined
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
    const table = of.find((m) => m.file);
    const own = table?.file?.keyword ?? null;
    const next = own !== null && free(own, url) ? own : null;
    if (next !== null) taken.set(next, url);
    for (const m of of) {
      if (!m.meta) continue;
      lost.push(m);
      const meta = { keyword: next, tags: m.meta.tags };
      m.meta = !table || isEmptyMeta(meta) ? null : meta;
    }
  }
  return lost;
}
