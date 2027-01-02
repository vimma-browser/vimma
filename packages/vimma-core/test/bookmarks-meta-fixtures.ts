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
import { MetaState, recordKeywords } from "../src/config/bookmarks-meta.ts";
import {
  BM,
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
 * What happens in the middle of a run's apply. A change in Firefox, made on Places as it is
 * then: `read`, after the run read Places and before its first write; `between`, after its first
 * bookmark write; `written`, after its bookmark writes and before its last keyword writes.
 * `stop`: before the write of that number, Firefox quits (nothing after it is written, and the
 * base is not stored) or that write fails without changing Places.
 */
export type Race = Partial<
  Record<"read" | "between" | "written", (s: Store, tree: Item) => void>
> & {
  stop?: { after: number; how: "quit" | "fail" };
  /** The keyword or tag write of that number fails: it is left out, and the rest go on. */
  metaFail?: number;
};

/** `Bookmarks.remove` threw after the removal had committed (sweep). */
export class SweepThrew extends TypeError {}
/** A keyword had come in the way of a write, which was not made. */
class Stale extends Error {}
class Stopped extends Error {
  how: "quit" | "fail";
  constructor(how: "quit" | "fail") {
    super(how);
    this.how = how;
  }
}

/** The URLs of the bookmarks under `node`, itself included. */
function urlsUnder(node: Item | undefined) {
  const urls = new Set<string>();
  for (const { node: n } of node ? index(node).values() : []) {
    if (n.typeCode === BM && n.uri) urls.add(n.uri);
  }
  return urls;
}

/**
 * What `Bookmarks.remove` does to keywords once the removal has committed (PlacesUtils.sys.mjs,
 * keywords.removeFromURLsIfNotBookmarked): nothing unless a removed URL has a keyword; else it
 * deletes the keywords of every URL without a bookmark, in all of Places, and then throws a
 * TypeError when one of those URLs is not among the removed ones.
 * @param tree  Places once the bookmarks are gone
 */
export function sweep(tree: Item, s: Store, removed: ReadonlySet<string>) {
  if (![...s.keywords.values()].some((e) => removed.has(e.url))) return;
  const bookmarked = urlsUnder(tree);
  const swept = new Set<string>();
  for (const [k, e] of s.keywords) {
    if (bookmarked.has(e.url)) continue;
    swept.add(e.url);
    s.keywords.delete(k);
  }
  if ([...swept].some((u) => !removed.has(u))) {
    throw new SweepThrew("keywords is not iterable");
  }
}

/** `Bookmarks.remove` of `guids`: returns Places without them; `sweep` may then throw. */
export function removeBookmarks(tree: Item, s: Store, guids: readonly string[]) {
  const at = index(tree);
  const removed = new Set(guids.flatMap((g) => [...urlsUnder(at.get(g)?.node)]));
  const after = applyOps(
    tree,
    guids.map((guid) => ({ op: "remove", guid })),
  );
  return { after, sweep: () => sweep(after, s, removed) };
}

/**
 * How an apply ended: all written; a write failed; Firefox quit before one; or a keyword that is
 * not the file's had come in the way of a planned write, which was left unwritten with the rest
 * (the host takes that as a write that failed).
 */
export type Outcome = "done" | "failed" | "quit" | "stale";

/**
 * Applies a plan as the mirror does (BookmarksFile.sys.mts: applyPlan, apply, keywordInTheWay,
 * applyMeta), on Places as Firefox changes it. The file's own keywords that the plan removes go
 * first; then the bookmark writes, each new URL and each removal checked against Places as it is
 * right then; then the other keyword and tag writes. A keyword is the file's only where the
 * plan read it as such (`ownKeywords`) and it still is. Returns the base to store: the plan's,
 * with the keywords the run set recorded as the file's and those it removed dropped.
 */
export function applyPlan(
  tree: Item,
  store: Store,
  plan: Pick<MirrorPlan, "ops" | "metaOps" | "base" | "ownKeywords">,
  race: Race = {},
): {
  tree: Item;
  store: Store;
  base: MirrorPlan["base"];
  outcome: Outcome;
  /** The file's keywords the apply removed. */
  removed: string[];
} {
  const { ops, metaOps } = plan;
  const raced = !!(
    race.read ||
    race.between ||
    race.written ||
    race.stop ||
    race.metaFail !== undefined
  );
  const s = store.clone();
  let t = structuredClone(tree);
  race.read?.(s, t);

  const fileHas = (own: readonly Pair[], k: string) => {
    const e = s.keywords.get(k);
    return !!e && !e.postData && own.some((o) => o.keyword === k && o.url === e.url);
  };
  /**
   * The file's keywords as the plan read them, but those the removals before the bookmark
   * writes took: one given to the same URL again after that is the user's.
   */
  const own = () => plan.ownKeywords.filter((o) => !removed.includes(o.keyword));
  /** Places' keywords read now, with the file's own among them. */
  const fresh = () => {
    const state = new MetaState(s.meta());
    state.ownKeywords(own());
    return state;
  };
  const count = (url: string) =>
    [...index(t).values()].filter(({ node }) => node.typeCode === BM && node.uri === url).length;
  /** Writes that read no keyword wait here, so that a long plan copies the tree once. */
  let pending: Op[] = [];
  const flush = () => {
    if (pending.length) t = applyOps(t, pending);
    pending = [];
  };
  let written = 0;
  /** Before each write of the mirror's. */
  const write = () => {
    if (race.stop && written++ === race.stop.after) throw new Stopped(race.stop.how);
  };
  let metaWrites = 0;
  /** Whether this keyword or tag write fails: the mirror logs it and goes on with the rest. */
  const fails = () => metaWrites++ === race.metaFail;

  const set: Pair[] = [];
  const removed: string[] = [];
  /** The mirror's keyword and tag writes (applyMeta); `own`: the file's keywords right now. */
  const applyMeta = (list: readonly MirrorPlan["metaOps"][number][], own: readonly Pair[]) => {
    for (const o of list) {
      if (o.op === "removeKeyword") {
        const now = s.keywords.get(o.keyword);
        // The mirror removes a keyword only where it still is, without POST data, and only one
        // that is the file's, or that this apply set.
        const mine = [...own, ...set].some((b) => b.keyword === o.keyword && b.url === o.url);
        if (raced && (now?.url !== o.url || now.postData || !mine)) continue;
        expect(now).toEqual({ url: o.url, postData: null });
        expect(mine, `${o.keyword} is removed, which is not the file's`).toBe(true);
        write();
        if (fails()) continue;
        s.keywords.delete(o.keyword);
        removed.push(o.keyword);
      } else if (o.op === "setKeyword") {
        // The mirror leaves a keyword another URL holds, and a URL that has got a keyword: a
        // plan removes both first, or not at all.
        const taken =
          s.keywords.has(o.keyword) ||
          [...s.keywords.values()].some((e) => e.url === o.url && !e.postData);
        if (raced && taken) continue;
        expect(taken, `${o.keyword} is set while Places holds it, or its URL another`).toBe(false);
        write();
        if (fails()) continue;
        s.insert(o.keyword, o.url);
        set.push({ keyword: o.keyword, url: o.url });
      } else if (o.op === "untag") {
        write();
        if (fails()) continue;
        s.tags.set(
          o.url,
          (s.tags.get(o.url) ?? []).filter((t) => !o.tags.includes(t)),
        );
      } else {
        write();
        if (fails()) continue;
        s.tags.set(o.url, [...(s.tags.get(o.url) ?? []), ...o.tags]);
      }
    }
  };

  let outcome: Outcome = "done";
  let fileKeywords: Pair[] | undefined;
  try {
    applyMeta(
      metaOps.filter((o) => o.op === "removeKeyword"),
      plan.ownKeywords,
    );
    for (let i = 0; i < ops.length;) {
      const op = ops[i] as MirrorPlan["ops"][number];
      if (op.op === "remove") {
        let j = i;
        while (ops[j]?.op === "remove") j++;
        flush();
        const guids = ops.slice(i, j).map((o) => (o as { guid: string }).guid);
        const going = new Map<string, number>();
        for (const guid of guids) {
          const top = index(t).get(guid)?.node;
          for (const { node } of top ? index(top).values() : []) {
            if (node.typeCode !== BM || !node.uri) continue;
            going.set(node.uri, (going.get(node.uri) ?? 0) + 1);
          }
        }
        const inWay = fresh().sweptBy(
          new Set(going.keys()),
          (url) => count(url) > (going.get(url) ?? 0),
        );
        if (inWay.length) throw new Stale();
        write();
        const r = removeBookmarks(t, s, guids);
        t = r.after;
        // Nothing was in the way, so Firefox has no keyword to delete but the file's own.
        r.sweep();
        i = j;
      } else {
        if (op.op === "update" && op.url !== undefined) {
          flush();
          const from = index(t).get(op.guid)?.node.uri;
          if (from && from !== op.url) {
            if (fresh().foundAt(from).length) throw new Stale();
            s.reassign(from, op.url);
          }
        }
        write();
        pending.push(op as unknown as Op);
        i++;
      }
      if (race.between) {
        flush();
        race.between(s, t);
        race = { written: race.written, stop: race.stop, metaFail: race.metaFail };
      }
    }
    flush();
    race.written?.(s, t);
    // The record: the file's keywords that Places holds once the bookmark writes are done.
    const borne = own().filter((o) => fileHas([o], o.keyword));
    applyMeta(
      metaOps.filter((o) => o.op !== "removeKeyword"),
      borne,
    );
    fileKeywords = recordKeywords(borne.length ? borne : undefined, { set, removed });
    // Unless a change in Firefox raced the run, the plan's own record is the one stored.
    if (!raced) {
      expect(fileKeywords, "the record the plan made").toEqual(
        recordKeywords(plan.base.fileKeywords, { set, removed }),
      );
    }
  } catch (e) {
    if (e instanceof SweepThrew) {
      throw new Error("a removal of the mirror's made Firefox delete a keyword elsewhere", {
        cause: e,
      });
    }
    if (e instanceof Stale) {
      // Without a change in Firefox since the plan, the plan held every such line itself.
      if (!raced) throw new Error("a planned write would move or drop a keyword", { cause: e });
      outcome = "stale";
    } else if (e instanceof Stopped) outcome = e.how === "quit" ? "quit" : "failed";
    else throw e;
    flush();
    // The record after a stopped apply: what the file had set and Places still holds, and what
    // this apply set.
    const still = (list: readonly Pair[]) => list.filter((o) => fileHas([o], o.keyword));
    const left = recordKeywords(still(own()), { set: still(set), removed: [] });
    const stopped: MirrorPlan["base"] = { ...plan.base };
    if (left) stopped.fileKeywords = left;
    else delete stopped.fileKeywords;
    return { tree: t, store: s, base: stopped, outcome, removed };
  }
  const base: MirrorPlan["base"] = { ...plan.base };
  if (fileKeywords) base.fileKeywords = fileKeywords;
  else delete base.fileKeywords;
  return { tree: t, store: s, base, outcome, removed };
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
