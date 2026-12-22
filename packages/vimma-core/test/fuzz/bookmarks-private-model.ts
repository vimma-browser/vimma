/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A model of the bookmarks file, Places and the host over many runs, for the rule that a keyword
 * or tag given in a private window stays out of the file
 * (docs/specs/bookmarks-tags-keywords.md, Behaviour 16). Each step makes one change, in a private
 * or a normal window or in the file, and then runs the mirror as the host does under one
 * `write_back` value, with or without a paused table.
 *
 * The model marks a value private when a private window puts it on a URL that did not have it and
 * no line names it. The mark follows the value where Places itself takes it (a bookmark's new URL,
 * a keyword given to another URL) and ends when Places has the value no more or the user writes it
 * into the file. Two things are checked after every write of the file:
 *
 * - no line names a value that is marked private;
 * - a tag or keyword of a new name, given in a normal window to a bookmark whose line the run
 *   writes, is in the file after that run.
 */
import * as fc from "fast-check";
import { editBookmarks } from "../../src/config/bookmarks-edit.ts";
import {
  type FileItem,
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
import { Store, applyPlan } from "../bookmarks-meta-fixtures.ts";

const URLS = ["https://a.example/", "https://b.example/", "https://c.example/"] as const;
const TABLES = ["work", "home"] as const;
const HOME = "homefolder00";
type Mode = "all" | "vimma" | "none";
type Base = NonNullable<Parameters<typeof planMirror>[0]["base"]>;
type Meta = { keyword: string | null; tags: string[] };

const url = fc.constantFrom(...URLS);
/** A tag or keyword: one of two shared names, or (null) a name no step used before. */
const name = fc.option(fc.constantFrom(0, 1), { freq: 2 });
const lineMeta = fc.option(
  fc.record({
    keyword: fc.option(fc.constantFrom("g", "h")),
    tags: fc.uniqueArray(fc.constantFrom("x", "y"), { maxLength: 2 }),
  }),
  { freq: 2 },
);

const ACTS = {
  tag: fc.record({ kind: fc.constant("tag" as const), priv: fc.boolean(), url, name }),
  untag: fc.record({ kind: fc.constant("untag" as const), url, n: fc.nat(3) }),
  keyword: fc.record({ kind: fc.constant("keyword" as const), priv: fc.boolean(), url, name }),
  noKeyword: fc.record({ kind: fc.constant("noKeyword" as const), url }),
  /** A bookmark's URL edited: `tags`, as the Library does it, which takes the tags along. */
  url: fc.record({
    kind: fc.constant("url" as const),
    priv: fc.boolean(),
    pick: fc.nat(9),
    to: url,
    tags: fc.boolean(),
  }),
  /** A bookmark made: in a table's folder or the menu; `tag`: tagged in the same dialog. */
  add: fc.record({
    kind: fc.constant("add" as const),
    priv: fc.boolean(),
    where: fc.constantFrom("work", "home", "menu"),
    url,
    tag: fc.option(name),
    named: fc.boolean(),
  }),
  remove: fc.record({ kind: fc.constant("remove" as const), pick: fc.nat(9) }),
  title: fc.record({ kind: fc.constant("title" as const), priv: fc.boolean(), pick: fc.nat(9) }),
  /** The user's edit of a line: its value, the line removed, or a line added. */
  file: fc.record({
    kind: fc.constant("file" as const),
    what: fc.constantFrom("value", "value", "remove", "add"),
    pick: fc.nat(9),
    url: fc.option(url),
    meta: lineMeta,
  }),
  quiet: fc.record({ kind: fc.constant("quiet" as const) }),
};
type ActName = keyof typeof ACTS;
type Act = { [K in ActName]: (typeof ACTS)[K] extends fc.Arbitrary<infer T> ? T : never }[ActName];

/** What a property draws from: which changes, `write_back` values and pauses. */
export type Profile = {
  acts: readonly ActName[];
  modes?: readonly Mode[];
  /** Whether tables are paused at random, and the base is stored and read between runs. */
  pauses?: boolean;
  /** Only normal windows: no `priv` change is made. */
  normalOnly?: readonly ActName[];
  /** Only private windows for these. */
  privateOnly?: readonly ActName[];
  /** Every change and line names the one URL, so that a short run meets it again. */
  oneUrl?: boolean;
  /** Whether Places holds bookmarks, keywords and tags before the first run. */
  start?: boolean;
  steps?: number;
};

export const EVERYTHING: Profile = {
  acts: Object.keys(ACTS) as ActName[],
  modes: ["all", "all", "all", "vimma", "none"],
  pauses: true,
  start: true,
};

const fileLines = fc.tuple(
  fc.array(fc.tuple(url, lineMeta), { maxLength: 3 }),
  fc.array(fc.tuple(url, lineMeta), { maxLength: 2 }),
);

const value = (u: string, m: Meta | null) => {
  if (!m) return `"${u}"`;
  const keys = [`url = "${u}"`];
  if (m.keyword) keys.push(`keyword = "${m.keyword}"`);
  if (m.tags.length) keys.push(`tags = ${JSON.stringify(m.tags)}`);
  return `{ ${keys.join(", ")} }`;
};

const toText = (tables: readonly (readonly [string, Meta | null][])[]) =>
  tables
    .map((lines, t) =>
      [
        `[bookmarks.${TABLES[t]}]`,
        ...lines.map(([u, m], i) => `"b${i}" = ${value(u, m)}`),
        "",
      ].join("\n"),
    )
    .join("\n");

/** Every bookmark line of a file: its table, path, URL, and keyword and tags (null: a string). */
function linesOf(text: string) {
  const r = parseBookmarksFile(text, { meta: true });
  if (r.errors.length) return null;
  const out: { table: string; path: string[]; url: string; meta: Meta | null }[] = [];
  const walk = (table: string, items: readonly FileItem[], at: string[]) => {
    for (const i of items) {
      if (i.kind === "folder") walk(table, i.children, [...at, i.title]);
      else out.push({ table, path: [...at, i.title], url: i.url, meta: i.meta ?? null });
    }
  };
  for (const t of r.tables) walk(t.name, t.children, []);
  return out;
}

class Leak extends Error {}

/** One case: the file, Places, the host's lists, and what is private. */
class World {
  text: string;
  tree: Item;
  store = new Store();
  base: Base | null = null;
  /** The base's `local` list as stored, and the host's own: with what a private window added. */
  stored: string[] = [];
  local = new Set<string>();
  privateWords = new Set<string>();
  privateTags = new Set<string>();
  /** The tables the user edited since a run last read them: there the file's edit wins. */
  edited = new Set<string>();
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
  guidsAt(...urls: (string | undefined)[]) {
    return urls.flatMap((u) => (u ? this.at(u).map((n) => n.guid) : []));
  }
  tagKey(u: string, tag: string) {
    return `${u}\n${tag.toLowerCase()}`;
  }
  hasTag(u: string, tag: string) {
    return (this.store.tags.get(u) ?? []).some((t) => t.toLowerCase() === tag.toLowerCase());
  }
  plain(u: string) {
    for (const [k, e] of this.store.keywords) if (e.url === u && !e.postData) return k;
    return null;
  }
  named(u: string, tag: string) {
    return (linesOf(this.text) ?? []).some(
      (l) => l.url === u && l.meta?.tags.some((t) => t.toLowerCase() === tag.toLowerCase()),
    );
  }
  namedWord(word: string) {
    return (linesOf(this.text) ?? []).some((l) => l.meta?.keyword === word);
  }

  /** A tag given to a URL; false when it had it. */
  tag(u: string, tag: string, priv: boolean) {
    if (this.hasTag(u, tag)) return false;
    this.store.tags.set(u, [...(this.store.tags.get(u) ?? []), tag]);
    if (priv && !this.named(u, tag)) this.privateTags.add(this.tagKey(u, tag));
    return true;
  }

  /** What Places has no more is private no more. */
  forget() {
    for (const k of [...this.privateWords]) {
      const e = this.store.keywords.get(k);
      if (!e || e.postData) this.privateWords.delete(k);
    }
    for (const key of [...this.privateTags]) {
      const [u, tag] = key.split("\n") as [string, string];
      if (!this.hasTag(u, tag)) this.privateTags.delete(key);
    }
    const there = new Set(this.bookmarks().map((n) => n.guid));
    for (const g of [...this.local]) if (!there.has(g)) this.local.delete(g);
  }

  /** The user wrote the file: what its lines name is private no more. */
  userWrote() {
    for (const l of linesOf(this.text) ?? []) {
      if (!l.meta) continue;
      if (l.meta.keyword) this.privateWords.delete(l.meta.keyword);
      for (const t of l.meta.tags) this.privateTags.delete(this.tagKey(l.url, t));
    }
  }

  /**
   * Vimma wrote the file: no line may name what is private. A line that named the value before
   * the write still may, under its own path or a new one: the user wrote it there, and Places
   * only changed where the line leads or what it is called.
   */
  wrote(text: string, by: string) {
    const lines = linesOf(text);
    if (!lines) throw new Error(`${by} wrote a file that does not read:\n${text}`);
    const key = (l: { table: string; path: string[] }) => `${l.table}\n${l.path.join("\n")}`;
    const now = new Set(lines.map(key));
    const before = (linesOf(this.text) ?? []).filter((l) => l.meta);
    const had = (l: (typeof lines)[number], names: (m: Meta) => boolean) =>
      before.some((b) => (key(b) === key(l) || !now.has(key(b))) && names(b.meta as Meta));
    for (const l of lines) {
      if (!l.meta) continue;
      const word = l.meta.keyword;
      if (word && this.privateWords.has(word) && !had(l, (m) => m.keyword === word)) {
        throw new Leak(`${by} wrote the private keyword ${word} for ${l.url}:\n${text}`);
      }
      for (const t of l.meta.tags) {
        if (!this.privateTags.has(this.tagKey(l.url, t))) continue;
        if (had(l, (m) => m.tags.some((x) => x.toLowerCase() === t.toLowerCase()))) continue;
        throw new Leak(`${by} wrote the private tag ${t} of ${l.url}:\n${text}`);
      }
    }
    this.text = text;
  }

  /**
   * One change. Returns the bookmarks whose events a private window caused (`putBackGuids`);
   * `listed`, of those, one the host has just put on its list of bookmarks made in a private
   * window; and `expect`, a normal window's new value that the next run must write.
   */
  act(a: Act): {
    changed: string[];
    listed?: string;
    expect?: { url: string; tag?: string; keyword?: string };
  } {
    const none = { changed: [] };
    const pick = (n: number) => {
      const all = this.bookmarks();
      return all[n % (all.length || 1)];
    };
    switch (a.kind) {
      case "quiet":
        return none;
      case "tag": {
        if (!this.at(a.url).length) return none;
        const tag = a.name === null ? this.fresh("t") : ["x", "y"][a.name]!;
        if (!this.tag(a.url, tag, a.priv)) return none;
        if (a.priv) return { changed: this.guidsAt(a.url) };
        return { changed: [], ...(a.name === null ? { expect: { url: a.url, tag } } : {}) };
      }
      case "untag": {
        const tags = this.store.tags.get(a.url) ?? [];
        if (!tags.length) return none;
        const gone = tags[a.n % tags.length];
        this.store.tags.set(
          a.url,
          tags.filter((t) => t !== gone),
        );
        return none;
      }
      case "keyword": {
        if (!this.at(a.url).length) return none;
        const word = a.name === null ? this.fresh("k") : ["g", "h"][a.name]!;
        const had = this.store.keywords.get(word);
        if (had?.postData || had?.url === a.url) return none;
        // The Library's field replaces the bookmark's keyword; Places then moves the new one.
        const mine = this.plain(a.url);
        if (mine !== null) this.store.keywords.delete(mine);
        this.store.insert(word, a.url);
        if (a.priv) {
          if (!this.namedWord(word)) this.privateWords.add(word);
          return { changed: this.guidsAt(a.url, had?.url) };
        }
        // A keyword in place of the one a line of the URL names, by the base's record of what
        // Places held, is the user's, and so is the one that replaces it: the line keeps its own
        // (Design decision 22), and the new keyword is not written.
        const standIn = (linesOf(this.text) ?? []).some((l) => {
          if (l.url !== a.url || !l.meta?.keyword) return false;
          const e = this.base?.tables
            .find((t) => t.name === l.table)
            ?.entries.find((x) => x.path.join("\0") === l.path.join("\0"));
          // An entry without `meta` has no record of what Places held: nothing stands in there.
          return !!e?.meta && (e.meta.places ?? e.meta).keyword !== l.meta.keyword;
        });
        return {
          changed: [],
          ...(a.name === null && !standIn ? { expect: { url: a.url, keyword: word } } : {}),
        };
      }
      case "noKeyword": {
        const mine = this.plain(a.url);
        if (mine !== null) this.store.keywords.delete(mine);
        return none;
      }
      case "url": {
        const node = pick(a.pick);
        const from = node?.uri;
        if (!node || !from || from === a.to) return none;
        node.uri = a.to;
        this.store.reassign(from, a.to);
        const left = this.at(from).length > 0;
        if (a.tags) {
          // PlacesTransactions.EditUrl: the old URL's tags go to the new one, and leave the old
          // one with its last bookmark.
          for (const t of this.store.tags.get(from) ?? []) {
            const wasPrivate = this.privateTags.has(this.tagKey(from, t));
            if (this.tag(a.to, t, a.priv) && wasPrivate && !this.named(a.to, t)) {
              this.privateTags.add(this.tagKey(a.to, t));
            }
          }
          if (!left) this.store.tags.delete(from);
        }
        if (!left) {
          for (const [k, e] of this.store.keywords)
            if (e.url === from) this.store.keywords.delete(k);
        }
        if (a.priv) return { changed: [node.guid, ...this.guidsAt(from, a.to)] };
        // A normal window's change of the bookmark itself takes it off the private list.
        this.local.delete(node.guid);
        return none;
      }
      case "add": {
        const dir =
          a.where === "menu"
            ? index(this.tree).get(PLACES_ROOTS.menu)?.node
            : topFolder(this.tree, a.where);
        if (!dir) return none;
        const guid = this.fresh("made");
        const others = this.guidsAt(a.url);
        (dir.children ??= []).push(bm(guid, guid, a.url));
        if (a.priv && a.where !== "menu") this.local.add(guid);
        if (a.tag === null) return none;
        const tag = a.tag === null ? this.fresh("t") : ["x", "y"][a.tag]!;
        if (!this.tag(a.url, tag, a.priv)) return none;
        if (!a.priv) return none;
        // The tag's event names every bookmark of the URL. A merge also takes a bookmark that is
        // new on the host's list for changed, so there the host may leave that one out.
        return this.local.has(guid) && !a.named
          ? { changed: others, listed: guid }
          : { changed: [...others, guid] };
      }
      case "remove": {
        const node = pick(a.pick);
        if (!node) return none;
        const parent = [...index(this.tree).values()].find((x) =>
          x.node.children?.includes(node),
        )?.node;
        if (!parent) return none;
        parent.children = (parent.children ?? []).filter((c) => c !== node);
        if (!this.at(node.uri as string).length) {
          for (const [k, e] of this.store.keywords) {
            if (e.url === node.uri) this.store.keywords.delete(k);
          }
        }
        return none;
      }
      case "title": {
        const node = pick(a.pick);
        if (!node) return none;
        node.title = this.fresh("title");
        if (a.priv) return { changed: [node.guid] };
        this.local.delete(node.guid);
        return none;
      }
      case "file": {
        const lines = this.text.split("\n");
        const at = lines.flatMap((l, i) => (l.startsWith('"') ? [i] : []));
        let next: string[];
        if (a.what === "add") {
          const head = lines.findIndex((l) => l === `[bookmarks.${TABLES[a.pick % 2]}]`);
          if (head < 0) return none;
          next = [...lines];
          next.splice(head + 1, 0, `"${this.fresh("n")}" = ${value(a.url ?? URLS[0], a.meta)}`);
        } else {
          const i = at[a.pick % (at.length || 1)];
          if (i === undefined) return none;
          const line = lines[i] as string;
          const key = line.slice(0, line.indexOf(" = "));
          const old = /(https:[^"]*)"/.exec(line.slice(key.length))?.[1] as string;
          next = [...lines];
          if (a.what === "remove") next.splice(i, 1);
          else next[i] = `${key} = ${value(a.url ?? old, a.meta)}`;
        }
        const text = next.join("\n");
        if (!linesOf(text)) return none;
        this.text = text;
        this.userWrote();
        for (const t of TABLES) this.edited.add(t);
        return none;
      }
    }
  }

  /** The file's line of each base entry that is where the base has it, in a table that runs. */
  written(u: string, hold: ReadonlySet<string>) {
    const lines = linesOf(this.text) ?? [];
    if (lines.some((l) => l.url === u && (hold.has(l.table) || this.edited.has(l.table)))) {
      return false;
    }
    // A bookmark made in a private window that no merge has seen yet is this run's change.
    if (this.at(u).some((n) => this.local.has(n.guid) && !this.stored.includes(n.guid))) {
      return false;
    }
    const now = index(this.tree);
    // A line of this URL whose bookmark is at another one is held, or about to be put back
    // (Behaviours 6 and 14): until it is there, the keyword and tags the file names for the URL
    // stand, and Places' own for it are not written.
    const elsewhere = (this.base?.tables ?? []).some((t) =>
      t.entries.some(
        (e) =>
          now.get(e.guid)?.node.uri !== u &&
          lines.some(
            (l) => l.table === t.name && l.url === u && l.path.join("\0") === e.path.join("\0"),
          ),
      ),
    );
    if (elsewhere) return false;
    return (this.base?.tables ?? []).some(
      (t) =>
        t.meta &&
        !hold.has(t.name) &&
        t.entries.some(
          (e) =>
            e.url === u &&
            now.get(e.guid)?.node.uri === u &&
            !this.local.has(e.guid) &&
            lines.some(
              (l) => l.table === t.name && l.url === u && l.path.join("\0") === e.path.join("\0"),
            ),
        ),
    );
  }

  plan(hold: ReadonlySet<string>, changed: ReadonlySet<string>, keep: readonly string[]) {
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
      putBackGuids: changed,
    });
  }

  edit(change: Parameters<typeof editBookmarks>[2], by: string) {
    const r = editBookmarks(this.text, "bookmarks.toml", change, {
      bookmarklets: "none",
      meta: true,
    });
    if (!r.ok) throw new Error(`${by}: ${r.error}`);
    this.wrote(r.text, by);
  }

  /**
   * One run of the mirror as the host makes it. Under "all" the merge writes Places' changes
   * first; the plan then brings Places to the file. Returns false when the merge refused.
   */
  run(mode: Mode, hold: ReadonlySet<string>, changed: ReadonlySet<string>) {
    let keep: string[] = [];
    let merge: Extract<ReturnType<typeof mergeOutside>, { ok: true }> | null = null;
    if (this.base && mode === "all") {
      const m = mergeOutside({
        text: this.text,
        source: "bookmarks.toml",
        base: { ...this.base, ...(this.stored.length ? { local: this.stored } : {}) },
        places: this.tree,
        bookmarklets: "none",
        hold,
        local: this.local,
        putBackGuids: changed,
        meta: this.store.meta(),
      });
      if (!m.ok) return null;
      if (m.text !== null) this.wrote(m.text, "the merge");
      this.base = m.base;
      this.stored = m.local;
      this.local = new Set(m.local);
      keep = m.keep;
      merge = m;
    }
    let p = this.plan(hold, changed, keep);
    // A table that takes over a folder writes what the folder holds, then reads again.
    if (p.adopt.length && mode !== "none") {
      for (const a of p.adopt) this.edit({ op: "append", table: a.table, items: a.items }, "adopt");
      p = this.plan(hold, changed, keep);
    }
    ({ tree: this.tree, store: this.store, base: this.base } = applyPlan(this.tree, this.store, p));
    if (mode === "all" && p.adoptMeta.length) {
      for (const a of p.adoptMeta) {
        this.edit({ op: "setMeta", table: a.table, items: a.items }, "the first run");
      }
      const again = this.plan(hold, new Set(), keep);
      ({
        tree: this.tree,
        store: this.store,
        base: this.base,
      } = applyPlan(this.tree, this.store, again));
    }
    this.forget();
    for (const t of TABLES) if (!hold.has(t)) this.edited.delete(t);
    return { merge };
  }

  /** The base as the host stores it and reads it at the next start. */
  restart() {
    if (!this.base) return;
    const stored = {
      version: 1 as const,
      source: "bookmarks.toml" as const,
      ...this.base,
      ...(this.stored.length ? { local: this.stored } : {}),
    };
    const read = parseBase(formatBase(stored));
    if (!read) throw new Error(`the base does not read back: ${formatBase(stored)}`);
    const { tables, withheld } = read;
    this.base = { tables, ...(withheld ? { withheld } : {}) };
    this.stored = read.local ?? [];
    this.local = new Set(this.stored);
  }
}

/** The property of one profile: any sequence of its steps keeps both rules. */
export function privateValues(profile: Profile) {
  const modes = profile.modes ?? ["all"];
  const [only] = URLS;
  const pin = <T extends object>(a: T): T =>
    profile.oneUrl
      ? {
          ...a,
          ...("url" in a && a.url !== null ? { url: only } : {}),
          ...("to" in a ? { to: only } : {}),
        }
      : a;
  const step = fc.record({
    act: fc.oneof(
      ...profile.acts.map((k) =>
        (ACTS[k] as fc.Arbitrary<Act>)
          .map(pin)
          .map((a) =>
            profile.normalOnly?.includes(k)
              ? { ...a, priv: false }
              : profile.privateOnly?.includes(k)
                ? { ...a, priv: true }
                : a,
          ),
      ),
    ),
    mode: fc.constantFrom(...modes),
    hold: profile.pauses ? fc.constantFrom(-1, -1, -1, 0, 1) : fc.constant(-1),
    restart: profile.pauses ? fc.boolean() : fc.constant(false),
  });
  const start = fc.array(
    fc.record({
      where: fc.constantFrom("home", "menu"),
      url,
      keyword: fc.option(fc.constantFrom("g", "h", "old")),
      tags: fc.uniqueArray(fc.constantFrom("x", "y", "old"), { maxLength: 2 }),
    }),
    { maxLength: profile.start ? 2 : 0 },
  );
  return fc.property(
    fileLines,
    start,
    fc.array(step, { minLength: 1, maxLength: profile.steps ?? 7 }),
    (drawn, before, steps) => {
      playPrivate(profile, drawn, before, steps);
    },
  );
}

/**
 * One case of the property: the file's lines, Places' bookmarks before the first run, and the
 * steps. Returns the world after them, or null where a run refused.
 */
export function playPrivate(
  profile: Profile,
  drawn: readonly (readonly [string, Meta | null])[][],
  before: readonly {
    where: "home" | "menu";
    url: string;
    keyword: string | null;
    tags: string[];
  }[],
  steps: readonly { act: Act; mode: Mode; hold: number; restart: boolean }[],
) {
  const modes = profile.modes ?? ["all"];
  const [only] = URLS;
  const pin = (u: string) => (profile.oneUrl ? only! : u);
  const lines = drawn.map((t) => t.map(([u, m]): [string, Meta | null] => [pin(u), m]));
  const text = toText(lines);
  if (!linesOf(text)) return null;
  const w = new World(text);
  w.userWrote();
  for (const b of before) {
    const dir =
      b.where === "menu" ? index(w.tree).get(PLACES_ROOTS.menu)?.node : topFolder(w.tree, "home");
    const guid = w.fresh("old");
    (dir as Item).children?.push(bm(guid, guid, b.url));
    if (b.keyword && !w.store.keywords.has(b.keyword) && w.plain(b.url) === null) {
      w.store.insert(b.keyword, b.url);
    }
    for (const t of b.tags) w.tag(b.url, t, false);
  }
  // The first run, without a base.
  if (!w.run(modes[0] as Mode, new Set(), new Set())) return null;

  for (const s of steps) {
    const { act } = s;
    const hold = new Set<string>(s.hold < 0 ? [] : [s.hold ? "home" : "work"]);
    if (s.restart) w.restart();
    const ready = !!w.base;
    const { changed, listed, expect } = w.act(act);
    if (listed && !(ready && s.mode === "all")) changed.push(listed);
    const due =
      expect && ready && s.mode === "all" && w.written(expect.url, hold) ? expect : undefined;
    const before = w.text;
    let r: ReturnType<World["run"]>;
    try {
      r = w.run(s.mode, hold, new Set(changed));
    } catch (e) {
      if (e instanceof Leak) {
        throw new Error(`${e.message}\nafter ${JSON.stringify(act)} on\n${before}`, {
          cause: e,
        });
      }
      throw e;
    }
    if (!r) return null;
    if (!due || r.merge?.conflicts.length) continue;
    const got = (linesOf(w.text) ?? []).some(
      (l) =>
        l.url === due.url &&
        (due.tag ? l.meta?.tags.includes(due.tag) : l.meta?.keyword === due.keyword),
    );
    if (!got) {
      throw new Error(
        `a normal window's ${due.tag ? `tag ${due.tag}` : `keyword ${due.keyword}`} of ${
          due.url
        } is not written\nafter ${JSON.stringify(act)}\n${before}\n->\n${w.text}`,
      );
    }
  }
  return w;
}
