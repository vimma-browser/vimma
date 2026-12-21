/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A model of the bookmarks file, Places and the host over many runs, for the rule that the file
 * removes, replaces or moves only a keyword it set itself
 * (docs/specs/bookmarks-tags-keywords.md, Behaviour 6, Design decision 5). Each step makes one
 * change (an edit of the file, a change in Firefox, `:bookmarks forget`, a restart, a lost base)
 * and then runs the mirror as the host does, under one `write_back` value, with or without a
 * paused table. A run may have a keyword given or removed in Firefox in its middle: after it read
 * Places, between two of its bookmark writes, or right after them.
 *
 * The model keeps its own list of the keywords the user set, apart from anything the plan or the
 * base says:
 *
 * - a keyword Places held before the first run, and one given in Firefox afterwards, is the
 *   user's, where the user put it; a bookmark's new URL typed in Firefox takes every keyword of
 *   its old URL along, and each is the user's from then on;
 * - it stops being the user's when the user removes it, replaces it, or removes the last bookmark
 *   of its URL;
 * - a keyword given in Firefox to the URL where the last run left the same keyword as the file's
 *   is the file's still: Places then holds exactly what the file set;
 * - one given in Firefox while a run applies is the user's in any case;
 * - after `:bookmarks forget` and after a lost base, every keyword Places holds is the user's.
 *
 * After every run, each of the user's keywords must lead where the user put it, with its POST
 * data, and a keyword the user removed must be gone. A keyword that a line names, that Places has
 * nowhere and whose URL has none must have been set, so that a mirror that never sets a keyword
 * does not pass. Nothing stray is left: a keyword of the file's at a URL that has a line is one
 * the line names (or a URL-string line keeps); at a URL without a line it stays only as long as
 * Firefox keeps it, that is while a bookmark of the URL is left that no keyword of the user's
 * accounts for (Behaviour 10); no keyword is left at a URL without a bookmark; and a bookmark
 * the run made in Other Bookmarks is of a URL that holds a keyword of the user's. The closing compare of a run that
 * nothing raced must plan no keyword write.
 */
import fc from "fast-check";
import { editBookmarks } from "../../src/config/bookmarks-edit.ts";
import {
  type FileItem,
  type MirrorPlan,
  formatBase,
  parseBase,
  parseBookmarksFile,
  planMirror,
} from "../../src/config/bookmarks-file.ts";
import { mergeOutside } from "../../src/config/bookmarks-merge.ts";
import { PLACES_ROOTS } from "../../src/ui/bookmarks.ts";
import {
  BM,
  type Item,
  bm,
  folder,
  index,
  places,
  topFolder,
} from "../bookmarks-merge-fixtures.ts";
import { type Race, Store, applyPlan } from "../bookmarks-meta-fixtures.ts";

export const URLS = [
  "https://a.example/",
  "https://b.example/",
  "https://c.example/",
  "https://d.example/",
] as const;
const WORDS = ["m", "k", "z"] as const;
const TABLES = ["work", "home"] as const;
const HOME = "homefolder00";
type Mode = "all" | "vimma" | "none";
type Base = MirrorPlan["base"];
type Meta = { keyword: string | null; tags: string[] };
type FileWhat = "value" | "remove" | "add" | "dropTable" | "addTable";

const url = fc.constantFrom(...URLS);
const word = fc.constantFrom(...WORDS);
const lineMeta = fc.option(
  fc.record({
    keyword: fc.option(word),
    tags: fc.uniqueArray(fc.constantFrom("x", "y"), { maxLength: 2 }),
  }),
  { freq: 3 },
);

const ACTS = {
  /** The file edited: a line's value (its form, URL, keyword, tags), a line or a table. */
  file: fc.record({
    kind: fc.constant("file" as const),
    what: fc.constantFrom<FileWhat>(
      "value",
      "value",
      "value",
      "add",
      "add",
      "remove",
      "dropTable",
      "addTable",
    ),
    pick: fc.nat(9),
    url: fc.option(url),
    meta: lineMeta,
  }),
  /** A keyword typed into a bookmark's field in Firefox. */
  keyword: fc.record({ kind: fc.constant("keyword" as const), url, word }),
  noKeyword: fc.record({ kind: fc.constant("noKeyword" as const), url }),
  /** A bookmark's URL edited in Firefox. */
  url: fc.record({ kind: fc.constant("url" as const), pick: fc.nat(9), to: url }),
  add: fc.record({
    kind: fc.constant("add" as const),
    where: fc.constantFrom("work", "home", "menu"),
    url,
  }),
  remove: fc.record({ kind: fc.constant("remove" as const), pick: fc.nat(9) }),
  forget: fc.record({ kind: fc.constant("forget" as const) }),
  /** The base stored and read again, as over a restart. */
  restart: fc.record({ kind: fc.constant("restart" as const) }),
  /** The base file gone from the profile. */
  lose: fc.record({ kind: fc.constant("lose" as const) }),
  quiet: fc.record({ kind: fc.constant("quiet" as const) }),
};
type ActName = keyof typeof ACTS;
export type Act =
  | { [K in ActName]: (typeof ACTS)[K] extends fc.Arbitrary<infer T> ? T : never }[ActName]
  /** The whole file written, for a sequence spelled out. */
  | { kind: "text"; text: string };

/** What a property draws from. */
export type Profile = {
  acts: readonly ActName[];
  /** The kinds of file edit; all of them when absent. */
  fileEdits?: readonly FileWhat[];
  /** A line's edit keeps its URL. */
  sameUrl?: boolean;
  modes?: readonly Mode[];
  pauses?: boolean;
  /** A run may have a keyword change in Firefox in its middle. */
  races?: boolean;
  /** Where the bookmarks Places holds before the first run are. */
  start?: readonly ("home" | "menu")[];
  steps?: number;
};

export const EVERYTHING: Profile = {
  acts: Object.keys(ACTS) as ActName[],
  modes: ["all", "all", "vimma", "none"],
  pauses: true,
  races: true,
  start: ["home", "menu"],
  steps: 9,
};

const value = (u: string, m: Meta | null) => {
  if (!m) return `"${u}"`;
  const keys = [`url = "${u}"`];
  if (m.keyword) keys.push(`keyword = "${m.keyword}"`);
  if (m.tags.length) keys.push(`tags = ${JSON.stringify(m.tags)}`);
  return `{ ${keys.join(", ")} }`;
};

export const toText = (tables: readonly (readonly (readonly [string, Meta | null])[])[]) =>
  tables
    .map((lines, t) =>
      [
        `[bookmarks.${TABLES[t]}]`,
        ...lines.map(([u, m], i) => `"b${t}${i}" = ${value(u, m)}`),
        "",
      ].join("\n"),
    )
    .join("\n");

/** Every bookmark line of a file, or null for a file with an error. */
function linesOf(text: string) {
  const r = parseBookmarksFile(text, { meta: true });
  if (r.errors.length) return null;
  const out: { table: string; url: string; meta: Meta | null }[] = [];
  const walk = (table: string, items: readonly FileItem[]) => {
    for (const i of items) {
      if (i.kind === "folder") walk(table, i.children);
      else out.push({ table, url: i.url, meta: i.meta ?? null });
    }
  };
  for (const t of r.tables) walk(t.name, t.children);
  return out;
}

export class Taken extends Error {}

/** One case: the file, Places, the stored base, and the keywords the user set. */
export class World {
  text: string;
  tree: Item;
  store = new Store();
  base: Base | null = null;
  /** `:bookmarks forget`: the text the mirror is off for. */
  forgotten: string | null = null;
  /** keyword → where the user put it */
  users = new Map<string, { url: string; postData: string | null }>();
  /** what the last run left in Places that was not the user's, as `keyword\nurl` */
  fileSide = new Set<string>();
  counter = 0;

  constructor(text: string) {
    this.text = text;
    this.tree = places([folder(HOME, "home")]);
  }

  fresh(prefix: string) {
    return `${prefix}${++this.counter}`;
  }
  bookmarks() {
    return [...index(this.tree).values()]
      .map((x) => x.node)
      .filter((n) => n.typeCode === BM)
      .sort((a, b) => (a.guid < b.guid ? -1 : 1));
  }
  at(u: string) {
    return this.bookmarks().filter((n) => n.uri === u);
  }
  plain(u: string) {
    for (const [k, e] of this.store.keywords) if (e.url === u && !e.postData) return k;
    return null;
  }

  /** A bookmark Places has from the start, with a keyword the user gave it. */
  seed(where: "home" | "menu", u: string, keyword: string | null, post: boolean) {
    const dir =
      where === "menu"
        ? index(this.tree).get(PLACES_ROOTS.menu)?.node
        : topFolder(this.tree, "home");
    const guid = this.fresh("old");
    (dir as Item).children?.push(bm(guid, guid, u));
    if (keyword === null || this.store.keywords.has(keyword)) return;
    // Places holds one keyword for a URL and its POST data (`keywords.insert` replaces another).
    const posted = [...this.store.keywords.values()].some((e) => e.url === u && e.postData);
    if (post && !posted) this.store.keywords.set(keyword, { url: u, postData: "q=%s" });
    else if (!post && this.plain(u) === null) this.store.insert(keyword, u);
  }

  /** Every keyword Places holds is the user's: before the first run, and once the base is gone. */
  own() {
    this.users = new Map([...this.store.keywords].map(([k, e]) => [k, { ...e }]));
    this.fileSide.clear();
  }

  /** The keywords of a URL that no bookmark has any more go, as Places drops them. */
  unbookmarked(u: string) {
    if (this.at(u).length) return;
    for (const [k, e] of this.store.keywords) {
      if (e.url !== u) continue;
      this.store.keywords.delete(k);
      this.users.delete(k);
    }
  }

  /** One change. Returns false when it changed nothing a run would see. */
  act(a: Act, profile: Profile) {
    const pick = (n: number) => {
      const all = this.bookmarks();
      return all[n % (all.length || 1)];
    };
    switch (a.kind) {
      case "quiet":
        return;
      case "text":
        if (!linesOf(a.text)) throw new Error(`the file does not read:\n${a.text}`);
        this.text = a.text;
        return;
      case "keyword": {
        if (!this.at(a.url).length) return;
        const had = this.store.keywords.get(a.word);
        if (had?.postData || had?.url === a.url) return;
        // The bookmark's field replaces its keyword; Places then moves the new one here.
        const old = this.plain(a.url);
        if (old !== null) {
          this.store.keywords.delete(old);
          this.users.delete(old);
        }
        this.store.insert(a.word, a.url);
        if (this.fileSide.has(`${a.word}\n${a.url}`)) this.users.delete(a.word);
        else this.users.set(a.word, { url: a.url, postData: null });
        return;
      }
      case "noKeyword": {
        const old = this.plain(a.url);
        if (old === null) return;
        this.store.keywords.delete(old);
        this.users.delete(old);
        return;
      }
      case "url": {
        const node = pick(a.pick);
        const from = node?.uri;
        if (!node || !from || from === a.to) return;
        node.uri = a.to;
        // keywords.reassign: the new URL's keywords go, the old URL's all come along. One the
        // file had set is no longer where the file set it: the user's, where the user's edit
        // took it.
        const moved = [...this.store.keywords].filter(([, e]) => e.url === from);
        if (!moved.length) return;
        for (const [k, e] of this.store.keywords) if (e.url === a.to) this.users.delete(k);
        this.store.reassign(from, a.to);
        for (const [k, e] of moved) this.users.set(k, { url: a.to, postData: e.postData });
        return;
      }
      case "add": {
        const dir =
          a.where === "menu"
            ? index(this.tree).get(PLACES_ROOTS.menu)?.node
            : topFolder(this.tree, a.where);
        if (!dir) return;
        const guid = this.fresh("made");
        (dir.children ??= []).push(bm(guid, guid, a.url));
        return;
      }
      case "remove": {
        const node = pick(a.pick);
        if (!node) return;
        const parent = [...index(this.tree).values()].find((x) =>
          x.node.children?.includes(node),
        )?.node;
        if (!parent) return;
        parent.children = (parent.children ?? []).filter((c) => c !== node);
        this.unbookmarked(node.uri as string);
        return;
      }
      case "forget":
        if (!this.base) return;
        this.forgotten = this.text;
        this.base = null;
        this.own();
        return;
      case "lose":
        if (this.forgotten !== null) return;
        this.base = null;
        this.own();
        return;
      case "restart": {
        if (!this.base) return;
        const stored = { version: 1 as const, source: "bookmarks.toml" as const, ...this.base };
        const read = parseBase(formatBase(stored));
        if (!read) throw new Error(`the base does not read back: ${formatBase(stored)}`);
        this.base = {
          tables: read.tables,
          ...(read.withheld ? { withheld: read.withheld } : {}),
          ...(read.fileKeywords ? { fileKeywords: read.fileKeywords } : {}),
        };
        return;
      }
      case "file": {
        const lines = this.text.split("\n");
        const at = lines.flatMap((l, i) => (l.startsWith('"') ? [i] : []));
        const table = TABLES[a.pick % 2] as string;
        const head = lines.findIndex((l) => l === `[bookmarks.${table}]`);
        let next = [...lines];
        if (a.what === "addTable") {
          if (head >= 0) return;
          next.push(`[bookmarks.${table}]`, "");
        } else if (a.what === "dropTable") {
          if (head < 0) return;
          let end = head + 1;
          while (end < lines.length && !lines[end]?.startsWith("[")) end++;
          next.splice(head, end - head);
        } else if (a.what === "add") {
          if (head < 0) return;
          next.splice(head + 1, 0, `"${this.fresh("n")}" = ${value(a.url ?? URLS[0], a.meta)}`);
        } else {
          const i = at[a.pick % (at.length || 1)];
          if (i === undefined) return;
          const line = lines[i] as string;
          const key = line.slice(0, line.indexOf(" = "));
          const old = /(https:[^"]*)"/.exec(line.slice(key.length))?.[1] as string;
          if (a.what === "remove") next.splice(i, 1);
          else next[i] = `${key} = ${value(profile.sameUrl ? old : (a.url ?? old), a.meta)}`;
        }
        next = next.filter((l, i) => l !== "" || next[i - 1] !== "");
        const text = next.join("\n");
        // A file with an error applies nothing: the edit is as if never made.
        if (!linesOf(text)) return;
        this.text = text;
      }
    }
  }

  plan(hold: ReadonlySet<string>, keep: readonly string[]) {
    const r = parseBookmarksFile(this.text, { meta: true });
    if (r.errors.length) throw new Error(`the file does not read: ${r.errors[0]?.message}`);
    return planMirror({
      tables: r.tables,
      base: this.base,
      places: this.tree,
      workspaces: [{ name: "home", folder: HOME }],
      bookmarklets: "none",
      approved: 1_000_000,
      hold,
      keep,
      makeGuid: () => this.fresh("guid"),
      meta: this.store.meta(),
    });
  }

  edit(change: Parameters<typeof editBookmarks>[2], by: string) {
    const r = editBookmarks(this.text, "bookmarks.toml", change, {
      bookmarklets: "none",
      meta: true,
    });
    if (!r.ok) throw new Error(`${by}: ${r.error}`);
    this.text = r.text;
  }

  apply(p: MirrorPlan, race: Race = {}) {
    ({
      tree: this.tree,
      store: this.store,
      base: this.base,
    } = applyPlan(this.tree, this.store, p, race));
  }

  /** The bookmarks in Other Bookmarks, by guid. */
  unfiled() {
    return new Map(
      (index(this.tree).get(PLACES_ROOTS.unfiled)?.node.children ?? []).map((n) => [n.guid, n]),
    );
  }

  /**
   * One run of the mirror as the host makes it: under "all" the merge first, which puts Places'
   * keywords and tags back from the file (Delivery step 2), then the plan, and the closing
   * compare. `mid`: a keyword given or removed in Firefox while the plan is applied. Returns
   * false when the merge refused.
   */
  run(mode: Mode, hold: ReadonlySet<string>, mid?: Mid) {
    if (this.forgotten !== null) {
      if (this.text === this.forgotten) return true;
      this.forgotten = null;
    }
    // The run reads Places: a keyword of the file's that is elsewhere by now is its no more,
    // also when Firefox brings it back while the run applies.
    for (const pair of this.fileSide) {
      const [k, u] = pair.split("\n") as [string, string];
      const e = this.store.keywords.get(k);
      if (!e || e.url !== u || e.postData) this.fileSide.delete(pair);
    }
    let keep: string[] = [];
    if (this.base && mode === "all") {
      const m = mergeOutside({
        text: this.text,
        source: "bookmarks.toml",
        base: this.base,
        places: this.tree,
        bookmarklets: "none",
        hold,
        meta: this.store.meta(),
        putBackMeta: true,
      });
      if (!m.ok) return false;
      if (m.text !== null) this.text = m.text;
      this.base = m.base;
      keep = m.keep;
    }
    let p = this.plan(hold, keep);
    // A table that takes over a folder writes what the folder holds, then reads again.
    if (p.adopt.length && mode !== "none") {
      for (const a of p.adopt) {
        // Until the merge writes keywords and tags, a folder's bookmarks are written as strings.
        const items = a.items.map(({ names, url, from }) => ({
          names,
          url,
          ...(from ? { from } : {}),
        }));
        this.edit({ op: "append", table: a.table, items }, "adopt");
      }
      p = this.plan(hold, keep);
    }
    /** The user's change in the middle of the apply, on Places as it is at that moment. */
    const change = (store: Store, tree: Item) => {
      const [s, t] = [this.store, this.tree];
      [this.store, this.tree] = [store, tree];
      // A keyword the user gives a bookmark while a run applies is the user's, also where the
      // file had set the same one before the run's own writes moved it: the mirror cannot
      // tell, and counts it as the user's.
      this.fileSide.clear();
      try {
        this.act((mid as Mid).act, EVERYTHING);
      } finally {
        [this.store, this.tree] = [s, t];
      }
    };
    this.apply(p, mid ? { [mid.when]: change } : {});
    // The closing compare (bookmarks-file D5).
    const again = this.plan(hold, keep);
    const writes = [
      ...again.metaOps.filter((o) => o.op === "setKeyword" || o.op === "removeKeyword"),
    ];
    if (writes.length && !mid) {
      throw new Error(`the closing compare writes keywords: ${JSON.stringify(writes)}`);
    }
    this.apply(again);
    return true;
  }

  /**
   * After a run: the user's keywords are where the user put them, a free one was set, and
   * nothing stray is left. `unfiled`: Other Bookmarks before the run.
   */
  check(hold: ReadonlySet<string>, unfiled: ReadonlyMap<string, Item>) {
    for (const [k, was] of this.users) {
      const now = this.store.keywords.get(k);
      if (now?.url === was.url && now.postData === was.postData) continue;
      throw new Taken(
        `the keyword ${k}, set in Firefox for ${was.url}, ${
          now ? `leads to ${now.url}` : "is gone"
        }`,
      );
    }
    if (this.forgotten === null) {
      for (const l of linesOf(this.text) ?? []) {
        const want = l.meta?.keyword;
        if (!want || hold.has(l.table)) continue;
        if (!this.store.keywords.has(want) && this.plain(l.url) === null) {
          throw new Error(`the keyword ${want} of ${l.url} is free and was not set`);
        }
      }
    }
    const lines = linesOf(this.text) ?? [];
    for (const [k, e] of this.store.keywords) {
      if (!this.at(e.url).length)
        throw new Error(`${k} is left at ${e.url}, which no bookmark has`);
      if (this.users.has(k) || this.forgotten !== null || hold.size) continue;
      const at = lines.filter((l) => l.url === e.url);
      // A URL-string line keeps what its URL has (Behaviour 4).
      if (at.some((l) => l.meta === null || l.meta.keyword === k)) continue;
      // Without a line it goes with the URL's last bookmark (Behaviour 10), which a keyword of
      // the user's must not keep there.
      if (!at.length && ![...this.users.values()].some((u) => u.url === e.url)) continue;
      throw new Error(`the file's keyword ${k} is left at ${e.url}, where no line names it`);
    }
    for (const [guid, n] of this.unfiled()) {
      if (unfiled.has(guid)) continue;
      if ([...this.users.values()].some((u) => u.url === n.uri)) continue;
      throw new Error(`a bookmark of ${n.uri} is left in Other Bookmarks for no keyword`);
    }
    this.fileSide = new Set(
      [...this.store.keywords].flatMap(([k, e]) => (this.users.has(k) ? [] : [`${k}\n${e.url}`])),
    );
  }
}

/** A keyword given or removed in Firefox during a run's apply, and when. */
export type Mid = {
  when: keyof Race;
  act: Extract<Act, { kind: "keyword" | "noKeyword" }>;
};
export type Step = { act: Act; mode: Mode; hold: number; mid?: Mid };

/** Runs `steps` on `w`, with a run and the checks after each. */
export function play(w: World, steps: readonly Step[], profile: Profile = EVERYTHING) {
  const log: string[] = [w.text];
  for (const s of steps) {
    const hold = new Set<string>(s.hold < 0 ? [] : [s.hold ? "home" : "work"]);
    w.act(s.act, profile);
    log.push(`${JSON.stringify(s)}\n${w.text}`);
    try {
      const unfiled = w.unfiled();
      if (!w.run(s.mode, hold, s.mid)) return false;
      w.check(hold, unfiled);
    } catch (e) {
      throw new Error(`${(e as Error).message}\nafter:\n${log.join("\n")}`, { cause: e });
    }
  }
  return true;
}

/** The property of one profile: over any sequence of its steps the user's keywords stay. */
export function keywordsStay(profile: Profile) {
  const modes = profile.modes ?? ["vimma"];
  const step: fc.Arbitrary<Step> = fc.record({
    act: fc.oneof(
      ...profile.acts.map((k) =>
        (ACTS[k] as fc.Arbitrary<Act>).map((a) =>
          a.kind === "file" && profile.fileEdits
            ? { ...a, what: profile.fileEdits[a.pick % profile.fileEdits.length] as FileWhat }
            : a,
        ),
      ),
    ),
    mode: fc.constantFrom(...modes),
    hold: profile.pauses ? fc.constantFrom(-1, -1, -1, 0, 1) : fc.constant(-1),
    ...(profile.races
      ? {
          mid: fc.option(
            fc.record({
              when: fc.constantFrom<keyof Race>("read", "between", "written"),
              act: fc.oneof(ACTS.keyword, ACTS.noKeyword),
            }),
            { nil: undefined, freq: 2 },
          ),
        }
      : {}),
  });
  const start = fc.array(
    fc.record({
      where: fc.constantFrom(...(profile.start ?? ["menu"])),
      url,
      keyword: fc.option(fc.constantFrom(...WORDS, "old"), { freq: 5 }),
      post: fc.constantFrom(false, false, false, true),
    }),
    { maxLength: 3 },
  );
  const fileLines = fc.tuple(
    fc.array(fc.tuple(url, lineMeta), { maxLength: 3 }),
    fc.array(fc.tuple(url, lineMeta), { maxLength: 2 }),
  );
  return fc.property(
    fileLines,
    start,
    fc.array(step, { minLength: 1, maxLength: profile.steps ?? 7 }),
    (lines, before, steps) => {
      const text = toText(lines);
      if (!linesOf(text)) return;
      const w = new World(text);
      for (const b of before) w.seed(b.where, b.url, b.keyword, b.post);
      w.own();
      const first: Step = {
        act: { kind: "quiet" },
        mode: modes[0] as Mode,
        hold: -1,
      };
      play(w, [first, ...steps], profile);
    },
  );
}
