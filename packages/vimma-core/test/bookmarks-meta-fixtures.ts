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
import {
  type Item,
  type Op,
  applyOps,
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
 * Applies a plan as the mirror does: its bookmark operations, with what Places does to keywords
 * on the way (a bookmark's new URL takes the old one's keywords and deletes the new one's; the
 * last bookmark of a URL takes its keywords with it); then the keywords the plan keeps where they
 * were (`keepKeywords`); then its metaOps. Returns the base to store: the plan's, with the
 * keywords the run set recorded as the file's and those it removed dropped from that record.
 */
export function applyPlan(
  tree: Item,
  store: Store,
  plan: Pick<MirrorPlan, "ops" | "metaOps" | "base" | "keepKeywords">,
) {
  const { ops, metaOps } = plan;
  const s = store.clone();
  const before = index(tree);
  const after = applyOps(tree, ops as unknown as Op[]);
  for (const o of ops) {
    if (o.op === "update" && o.url !== undefined)
      s.reassign(href(before.get(o.guid)?.node.uri as string), o.url);
  }
  const urls = (t: Item) =>
    new Set([...index(t).values()].flatMap(({ node }) => (node.uri ? [node.uri] : [])));
  const left = urls(after);
  for (const u of urls(tree)) {
    if (left.has(u)) continue;
    for (const [k, e] of s.keywords) if (e.url === u) s.keywords.delete(k);
  }
  // The host read each of these before the bookmark operations, POST data and all.
  for (const { keyword, url } of plan.keepKeywords) {
    const was = store.keywords.get(keyword);
    expect(was?.url, `the plan keeps ${keyword}, which Places had elsewhere`).toBe(url);
    if (!was || s.keywords.get(keyword)?.url === url) continue;
    s.keywords.delete(keyword);
    for (const [k, e] of s.keywords) {
      if (e.url === url && (e.postData ?? "") === (was.postData ?? "")) s.keywords.delete(k);
    }
    s.keywords.set(keyword, { ...was });
  }
  const set: Pair[] = [];
  const removed: string[] = [];
  for (const o of metaOps) {
    if (o.op === "removeKeyword") {
      expect(s.keywords.get(o.keyword)).toEqual({ url: o.url, postData: null });
      s.keywords.delete(o.keyword);
      removed.push(o.keyword);
    } else if (o.op === "setKeyword") {
      // The host leaves a keyword another URL holds: a plan removes it there first, or not at all.
      expect(s.keywords.has(o.keyword), `${o.keyword} is set while Places holds it`).toBe(false);
      s.insert(o.keyword, o.url);
      set.push({ keyword: o.keyword, url: o.url });
    } else if (o.op === "untag") {
      s.tags.set(
        o.url,
        (s.tags.get(o.url) ?? []).filter((t) => !o.tags.includes(t)),
      );
    } else s.tags.set(o.url, [...(s.tags.get(o.url) ?? []), ...o.tags]);
  }
  const { fileKeywords: record, ...rest } = plan.base;
  const fileKeywords = recordKeywords(record, { set, removed });
  const base: MirrorPlan["base"] = fileKeywords ? { ...rest, fileKeywords } : rest;
  return { tree: after, store: s, base };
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
