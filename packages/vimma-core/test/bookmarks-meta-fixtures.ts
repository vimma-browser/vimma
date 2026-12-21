// Fixtures for a bookmark line's keyword and tags (docs/specs/bookmarks-tags-keywords.md): Places'
// keywords and tags as PlacesUtils.keywords and the tagging service keep them, per URL, and a plan
// applied to them in the order the mirror applies it.
import { expect } from "vitest";
import {
  type FileItem,
  type MirrorPlan,
  type PlacesMeta,
  parseBookmarksFile,
  planMirror,
} from "../src/config/bookmarks-file.ts";
import { recordKeywords } from "../src/config/bookmarks-meta.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";
import {
  BM,
  type Item,
  type Op,
  applyOps,
  bm,
  index,
  makeGuid,
  places,
} from "./bookmarks-merge-fixtures.ts";

const href = (u: string) => new URL(u).href;

/** Places' keywords and tags, changed as Places changes them (PlacesUtils.sys.mjs, keywords). */
export class Store {
  keywords = new Map<string, { url: string; postData: string | null }>();
  tags = new Map<string, string[]>();

  /** `seed`: URL → its keyword and tags; `post` is the POST data of the keyword. */
  constructor(seed: Record<string, { keyword?: string; post?: string; tags?: string[] }> = {}) {
    for (const [url, m] of Object.entries(seed)) {
      if (m.keyword) this.keywords.set(m.keyword, { url: href(url), postData: m.post ?? null });
      if (m.tags) this.tags.set(href(url), [...m.tags]);
    }
  }
  clone() {
    const s = new Store();
    s.keywords = new Map(structuredClone([...this.keywords]));
    s.tags = new Map(structuredClone([...this.tags]));
    return s;
  }
  /** keywords.insert: moves a keyword another URL has, replaces the URL's own plain one. */
  insert(keyword: string, url: string) {
    const old = this.keywords.get(keyword);
    for (const [k, e] of this.keywords) {
      if (k === keyword || e.url !== url || e.postData) continue;
      // moz_keywords is unique per page and POST data: the UPDATE of a moved keyword would throw.
      if (old) throw new Error(`keywords.insert("${keyword}") would break the unique index`);
      this.keywords.delete(k);
    }
    this.keywords.set(keyword, { url, postData: null });
  }
  reassign(from: string, to: string) {
    const mine = [...this.keywords].filter(([, e]) => e.url === from);
    if (!mine.length) return;
    for (const [k, e] of this.keywords) if (e.url === to) this.keywords.delete(k);
    for (const [k, e] of mine) this.keywords.set(k, { ...e, url: to });
  }
  meta(): PlacesMeta {
    return {
      keywords: [...this.keywords].map(([keyword, e]) => ({ keyword, ...e })),
      tags: new Map(this.tags),
    };
  }
  /** What the URL shows: its plain keyword, its tags sorted, and any POST keyword. */
  at(url: string) {
    const mine = [...this.keywords].filter(([, e]) => e.url === href(url));
    const post = mine.find(([, e]) => e.postData)?.[0];
    return {
      keyword: mine.find(([, e]) => !e.postData)?.[0] ?? null,
      tags: [...(this.tags.get(href(url)) ?? [])].sort(),
      ...(post ? { post } : {}),
    };
  }
}

/** A keyword and the URL it leads to. */
type Pair = { keyword: string; url: string };

/**
 * A change in Firefox in the middle of a run's apply, made on Places as it is then: `read`, after
 * the run read Places and before its first write; `between`, after its first bookmark write;
 * `written`, after its bookmark writes and before its keyword writes.
 */
export type Race = Partial<Record<"read" | "between" | "written", (s: Store, tree: Item) => void>>;

/**
 * Applies a plan as the mirror does (BookmarksFile.sys.mts: apply, keepKeywordsOf, updateUrl,
 * applyMeta, dropSpareBookmarks), with what Places does to keywords on the way: a bookmark's new
 * URL takes the old one's keywords and deletes the new one's; the last bookmark of a URL takes
 * its keywords with it. Before each write the mirror reads Places again: a keyword is the file's
 * only where the plan read it as such (`ownKeywords`) and it still is, and no write takes any
 * other along. Returns the base to store: the plan's, with the keywords the run set recorded as
 * the file's and those it removed dropped from that record.
 */
export function applyPlan(
  tree: Item,
  store: Store,
  plan: Pick<MirrorPlan, "ops" | "metaOps" | "base" | "ownKeywords">,
  race: Race = {},
) {
  const { ops, metaOps } = plan;
  const raced = !!(race.read || race.between || race.written);
  const s = store.clone();
  let t = structuredClone(tree);
  race.read?.(s, t);

  const fileHas = (own: readonly Pair[], k: string) => {
    const e = s.keywords.get(k);
    return !!e && !e.postData && own.some((o) => o.keyword === k && o.url === e.url);
  };
  const users = (own: readonly Pair[], url: string) =>
    [...s.keywords].filter(([k, e]) => e.url === url && !fileHas(own, k)).length;
  const at = (url: string) =>
    [...index(t).values()].filter(({ node }) => node.typeCode === BM && node.uri === url);
  /** Places drops the keywords of a URL without a bookmark. */
  const dropUnbookmarked = (url: string) => {
    if (at(url).length) return;
    for (const [k, e] of s.keywords) if (e.url === url) s.keywords.delete(k);
  };
  const made: string[] = [];
  const spare = (url: string, leaving: ReadonlySet<string>) => {
    if (at(url).some(({ node }) => !leaving.has(node.guid))) return;
    const guid = makeGuid();
    index(t)
      .get(PLACES_ROOTS.unfiled)
      ?.node.children?.push(bm(guid, guid, url));
    made.push(guid);
  };
  /** Writes that read no keyword wait here, so that a long plan copies the tree once. */
  let pending: Op[] = [];
  const flush = () => {
    if (pending.length) t = applyOps(t, pending);
    pending = [];
  };

  /** The file's keywords as the plan read them, followed through the mirror's own writes. */
  let own: Pair[] = [...plan.ownKeywords];
  for (let i = 0; i < ops.length;) {
    const op = ops[i] as MirrorPlan["ops"][number];
    if (op.op === "remove") {
      let j = i;
      while (ops[j]?.op === "remove") j++;
      flush();
      const going = new Map<string, Set<string>>();
      for (const o of ops.slice(i, j)) {
        const top = index(t).get((o as { guid: string }).guid)?.node;
        for (const { node } of top ? index(top).values() : []) {
          if (node.typeCode !== BM || !node.uri) continue;
          going.set(node.uri, (going.get(node.uri) ?? new Set()).add(node.guid));
        }
      }
      for (const [url, guids] of going) if (users(own, url)) spare(url, guids);
      t = applyOps(t, ops.slice(i, j) as unknown as Op[]);
      for (const url of going.keys()) dropUnbookmarked(url);
      i = j;
    } else {
      if (op.op === "update" && op.url !== undefined) {
        flush();
        const from = index(t).get(op.guid)?.node.uri;
        if (from && from !== op.url) {
          if (users(own, from)) spare(from, new Set([op.guid]));
          else {
            const to = op.url;
            const mine = [...s.keywords].flatMap(([k, e]) => (e.url === from ? [k] : []));
            const here = (o: Pair) => o.url === from && mine.includes(o.keyword);
            if (users(own, to)) {
              for (const k of mine) s.keywords.delete(k);
              own = own.filter((o) => !here(o));
            } else {
              s.reassign(from, to);
              own = own.map((o) => (here(o) ? { keyword: o.keyword, url: to } : o));
            }
          }
        }
      }
      pending.push(op as unknown as Op);
      i++;
    }
    if (race.between) {
      flush();
      race.between(s, t);
      race = { written: race.written };
    }
  }
  flush();
  race.written?.(s, t);
  // The record: the file's keywords that Places holds once the bookmark writes are done.
  const borne = own.filter((o) => fileHas([o], o.keyword));

  const set: Pair[] = [];
  const removed: string[] = [];
  for (const o of metaOps) {
    if (o.op === "removeKeyword") {
      const now = s.keywords.get(o.keyword);
      // The mirror removes a keyword only where it still is, without POST data, and only one
      // that is the file's once the bookmark writes ran, or that this apply set.
      const mine = [...borne, ...set].some((b) => b.keyword === o.keyword && b.url === o.url);
      if (raced && (now?.url !== o.url || now.postData || !mine)) continue;
      expect(now).toEqual({ url: o.url, postData: null });
      expect(mine, `${o.keyword} is removed, which is not the file's`).toBe(true);
      s.keywords.delete(o.keyword);
      removed.push(o.keyword);
    } else if (o.op === "setKeyword") {
      // The mirror leaves a keyword another URL holds, and a URL that has got a keyword: a plan
      // removes both first, or not at all.
      const taken =
        s.keywords.has(o.keyword) ||
        [...s.keywords.values()].some((e) => e.url === o.url && !e.postData);
      if (raced && taken) continue;
      expect(taken, `${o.keyword} is set while Places holds it, or its URL another`).toBe(false);
      s.insert(o.keyword, o.url);
      set.push({ keyword: o.keyword, url: o.url });
    } else if (o.op === "untag") {
      s.tags.set(
        o.url,
        (s.tags.get(o.url) ?? []).filter((t) => !o.tags.includes(t)),
      );
    } else s.tags.set(o.url, [...(s.tags.get(o.url) ?? []), ...o.tags]);
  }
  const { fileKeywords: planned, ...rest } = plan.base;
  const fileKeywords = recordKeywords(borne.length ? borne : undefined, { set, removed });
  // Unless a change in Firefox raced the run, the plan's own record is the one stored.
  if (!raced) {
    expect(fileKeywords, "the record the plan made").toEqual(
      recordKeywords(planned, { set, removed }),
    );
  }
  // A bookmark made for a keyword that is gone by now is not left.
  for (const guid of made) {
    const found = index(t).get(guid);
    const url = found?.node.uri;
    if (!found?.parent || !url || users(fileKeywords ?? [], url)) continue;
    found.parent.children = (found.parent.children ?? []).filter((c) => c !== found.node);
    dropUnbookmarked(url);
  }
  const base: MirrorPlan["base"] = fileKeywords ? { ...rest, fileKeywords } : rest;
  return { tree: t, store: s, base };
}

export type PlanInput = Parameters<typeof planMirror>[0];

/** The plan of `text`, with the feature on. */
export function plan(
  text: string,
  input: { places: Item; store: Store } & Partial<Omit<PlanInput, "places" | "tables">>,
): MirrorPlan {
  const { store, ...more } = input;
  const r = parseBookmarksFile(text, { meta: true });
  expect(r.errors).toEqual([]);
  return planMirror({
    base: null,
    workspaces: [],
    bookmarklets: "none",
    approved: 1000,
    makeGuid,
    ...more,
    tables: r.tables,
    meta: store.meta(),
  });
}

/**
 * One load of `text`: the plan applied, and the closing compare (bookmarks-file D5), which must
 * find nothing left to do.
 */
export function load(
  text: string,
  input: { places?: Item; store?: Store } & Partial<Omit<PlanInput, "places" | "tables">> = {},
) {
  const { places: tree = places(), store = new Store(), ...more } = input;
  const p = plan(text, { ...more, places: tree, store });
  expect(p.ask).toBeNull();
  const after = applyPlan(tree, store, p);
  const again = plan(text, {
    ...more,
    places: after.tree,
    store: after.store,
    base: after.base,
  });
  expect({ ops: again.ops, metaOps: again.metaOps }).toEqual({ ops: [], metaOps: [] });
  expect(again.base).toEqual(after.base);
  return { p, ...after };
}

/** Every bookmark of a file by path, with its keyword and tags, or "url" for a URL string. */
export function metaOf(text: string) {
  const r = parseBookmarksFile(text, { meta: true });
  expect(r.errors).toEqual([]);
  const out: Record<string, unknown> = {};
  const walk = (items: readonly FileItem[], at: string) => {
    for (const i of items) {
      if (i.kind === "folder") walk(i.children, `${at}${i.title}/`);
      else out[`${at}${i.title}`] = i.meta ?? "url";
    }
  };
  for (const t of r.tables) walk(t.children, `${t.name}:`);
  return out;
}
