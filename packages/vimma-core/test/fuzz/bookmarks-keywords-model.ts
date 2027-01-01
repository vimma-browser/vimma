/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A model of the bookmarks file, Places and the host over many runs, for the rule that the file
 * removes, replaces or moves only a keyword it set itself, and that no write of the mirror's
 * makes Firefox move or drop any other (docs/specs/bookmarks-tags-keywords.md, Behaviour 6,
 * Design decision 5). Each step makes one change (an edit of the file, a change in Firefox,
 * `:bookmarks forget`, a restart, a lost base) and then runs the mirror as the host does, under
 * one `write_back` value, with or without a paused table. A run may have a keyword given or
 * removed in Firefox in its middle (after it read Places, between two of its bookmark writes, or
 * after them), and it may stop at any write: Firefox quits there, or the write fails. A step may
 * also come while the mirror is paused, so that its change waits for a later step's run.
 *
 * A change may come from a private window (docs/specs/bookmarks-file.md, Behaviour 12): a new
 * title, a new URL or another folder for a bookmark, also for one that is held without a line.
 * The model marks the bookmark as the host does (BookmarksFile.sys.mts, markWindows): the mark is
 * made whether or not a run follows, goes when a normal window changes the bookmark, stays over a
 * run that quits or fails and for a paused table, and is otherwise dropped by the run that read
 * it. A private window may also make a bookmark in a mirrored folder, sort such a folder, or
 * move the folder itself along the toolbar. A workspace's folder may be dragged into another
 * table's folder, or into a new folder there that has no line.
 *
 * `:bookmarks forget` turns the mirror off and keeps, as the host does (core's forgottenLocal),
 * the list of the items a private window made or changed; the run that turns the mirror on
 * again leaves them in Places and writes no line for them.
 *
 * Places is modelled with what Firefox does to keywords (bookmarks-meta-fixtures.ts): a
 * bookmark's new URL takes every keyword of the old one along and deletes the new one's, and the
 * removal of a bookmark whose URL has a keyword deletes the keywords of every URL without a
 * bookmark, anywhere, and then throws, with the removal committed. Places may hold keywords of
 * URLs without a bookmark from the start.
 *
 * The model keeps its own list of the keywords the user set, apart from anything the plan or the
 * base says:
 *
 * - a keyword Places held before the first run, and one given in Firefox afterwards, is the
 *   user's, where the user put it; a bookmark's new URL typed in Firefox takes every keyword of
 *   its old URL along, and each is the user's from then on;
 * - it stops being the user's when the user removes it or replaces it, or when Firefox deletes
 *   it because the user removed a bookmark;
 * - a keyword given in Firefox to the URL where the last run left the same keyword as the file's
 *   is the file's still: Places then holds exactly what the file set;
 * - one given in Firefox while a run applies is the user's in any case;
 * - after `:bookmarks forget` and after a lost base, every keyword Places holds is the user's.
 *
 * After every run, also one that stopped half way:
 *
 * - each of the user's keywords leads where the user put it, with its POST data, and a keyword
 *   the user removed is gone;
 * - no bookmark outside the mirrored folders is added, changed or removed;
 * - under `"all"`, the merge writes the file only when a bookmark changed in Firefox: a line
 *   that is held, and a run that stopped, never make it drop or rewrite a line;
 * - a title or URL that a private window gave a mirrored bookmark is nowhere in the file, until
 *   a normal window changes that bookmark, or the base is lost; `:bookmarks forget` does not
 *   end that for an item that is marked or listed when the mirror is turned off;
 * - every plan ends: it reads Places' root no more than PLAN_READS times.
 *
 * After a run that nothing interrupted:
 *
 * - every line has its bookmark, at the line's URL, or at its old one while a keyword there
 *   holds the line;
 * - a bookmark in a mirrored folder that no line names stays only for a keyword;
 * - no line has two bookmarks: a run never makes a second copy of what a folder holds;
 * - a keyword that a line names, that Places has nowhere and whose URL has none is set, so that
 *   a mirror that never sets a keyword does not pass;
 * - a keyword of the file's is at a URL whose line names it (or a URL-string line keeps), and
 *   goes with its line (Behaviour 10);
 * - the closing compare plans no keyword write.
 */
import * as fc from "fast-check";
import { editBookmarks } from "../../src/config/bookmarks-edit.ts";
import {
  type FileItem,
  type MirrorPlan,
  formatBase,
  parseBase,
  parseBookmarksFile,
  planMirror,
} from "../../src/config/bookmarks-file.ts";
import { forgottenLocal, marksOutside, mergeOutside } from "../../src/config/bookmarks-merge.ts";
import { recordKeywords, whileApplying } from "../../src/config/bookmarks-meta.ts";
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
import {
  type Race,
  Store,
  SweepThrew,
  applyPlan,
  removeBookmarks,
} from "../bookmarks-meta-fixtures.ts";

export const URLS = [
  "https://a.example/",
  "https://b.example/",
  "https://c.example/",
  "https://d.example/",
] as const;
/** A page no line and no bookmark ever has: a keyword there has no bookmark. */
const NOWHERE = "https://nowhere.example/";
const WORDS = ["m", "k", "z"] as const;
const TABLES = ["work", "home"] as const;
const HOME = "homefolder00";
/**
 * How often one plan may read the children of Places' root: a plan reads them once to index the
 * tree and once for each round of its removals, of which there are no more than bookmarks. A
 * plan that does not end reads them without end, and the fuzz would hang instead of failing.
 */
const PLAN_READS = 500;
/** More removals than any case has: the run does not ask. */
const APPROVED = 1_000_000;
type Mode = "all" | "vimma" | "none";
type Base = MirrorPlan["base"];
type Meta = { keyword: string | null; tags: string[] };
type FileWhat = "value" | "rename" | "remove" | "add" | "dropTable" | "addTable";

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
      "rename",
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
  /** A bookmark renamed in Firefox. */
  title: fc.record({ kind: fc.constant("title" as const), pick: fc.nat(9) }),
  /** A bookmark dragged to another folder in Firefox. */
  move: fc.record({
    kind: fc.constant("move" as const),
    pick: fc.nat(9),
    where: fc.constantFrom("work", "home", "menu"),
  }),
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
  /**
   * A private window's change: a bookmark renamed, given another URL or dragged elsewhere, one
   * made in `where`, that folder sorted, or the folder itself moved along the toolbar.
   */
  private: fc.record({
    kind: fc.constant("private" as const),
    what: fc.constantFrom("title", "title", "url", "move", "add", "sort", "table"),
    pick: fc.nat(9),
    where: fc.constantFrom("work", "home", "menu"),
  }),
  /**
   * A workspace's folder dragged into the other table's folder in Firefox: into a new folder
   * there (`inner`), which has no line, or straight into it.
   */
  nest: fc.record({ kind: fc.constant("nest" as const), pick: fc.nat(1), inner: fc.boolean() }),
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
  /** A run may stop at one of its writes: Firefox quits, or the write fails. */
  stops?: boolean;
  /** A run may ask before it removes (D14), and get a yes or a no. */
  asks?: boolean;
  /** A step may come while the mirror is paused: its change waits for a later step's run. */
  waits?: boolean;
  /** The kinds of a private window's change; all of them when absent. */
  privately?: readonly Extract<Act, { kind: "private" }>["what"][];
  /** Places may hold keywords of URLs without a bookmark before the first run. */
  orphans?: boolean;
  /** Where the bookmarks Places holds before the first run are. */
  start?: readonly ("home" | "menu")[];
  steps?: number;
};

export const EVERYTHING: Profile = {
  acts: Object.keys(ACTS) as ActName[],
  modes: ["all", "all", "vimma", "none"],
  pauses: true,
  races: true,
  stops: true,
  asks: true,
  waits: true,
  orphans: true,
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
  const out: { table: string; title: string; url: string; meta: Meta | null }[] = [];
  const walk = (table: string, items: readonly FileItem[]) => {
    for (const i of items) {
      if (i.kind === "folder") walk(table, i.children);
      else out.push({ table, title: i.title, url: i.url, meta: i.meta ?? null });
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
  /** A bookmark changed in Firefox since the last merge that ran through. */
  changedInFirefox = false;
  /**
   * A URL's keyword changed in Firefox since the last merge that ran through: under "all" the
   * merge writes it (Behaviour 13), so a line may change its keyword and tags, and its form.
   */
  metaInFirefox = false;
  /**
   * A line may come into the file from Places: a bookmark came into a mirrored folder in Firefox
   * since the last merge that ran through, or one whose line the file removed, kept for a
   * keyword, was changed there (the merge keeps an item that one side removed and the other
   * changed), or a folder's takeover is still to write one.
   */
  addedInFirefox = true;
  /**
   * URLs of the bookmarks a run was to make when it stopped at a write. The base does not know
   * the ones it made, so one may get a second line from the next merge: an item may end up
   * twice, but never nowhere (bookmarks-file D18).
   */
  madeByStopped = new Set<string>();
  /** The same bookmarks, each as its line's URL and name. */
  madeLines = new Set<string>();
  /** The run asked and got a no: the text the mirror waits on. */
  declined: string | null = null;
  /** A run stopped half way: what the file set then, the base may not record. */
  stopped = false;
  /** The bookmarks a private window changed, until a run has handled the change. */
  marks = new Set<string>();
  /** The ones a private window made in a mirrored folder, until a merge has listed them. */
  added = new Set<string>();
  /**
   * The bookmarks a private window's keyword change named, in or outside the mirrored folders,
   * until a run has applied its plan (BookmarksFile.sys.mts, onMetaEvents): Firefox names every
   * bookmark of a URL whose keyword it moves, of the URL it left as well.
   */
  metaMarks = new Set<string>();
  /** The ones a normal window changed since: off the base's local list at the next merge. */
  normal = new Set<string>();
  /** The base's local list: what a private window brought into a mirrored folder. */
  local: string[] = [];
  /** guid → the titles and URLs a private window gave it, which the file must not hold */
  secrets = new Map<string, Set<string>>();
  /** the URLs of every mirrored bookmark a private window changed since the base was made */
  byPrivate = new Set<string>();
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

  /** A keyword of a URL that has no bookmark, as `keywords.insert` takes one. */
  seedOrphan(u: string, keyword: string) {
    if (this.at(u).length || this.store.keywords.has(keyword) || this.plain(u) !== null) return;
    this.store.insert(keyword, u);
  }

  /** Every keyword Places holds is the user's: before the first run, and once the base is gone. */
  own() {
    this.users = new Map([...this.store.keywords].map(([k, e]) => [k, { ...e }]));
    this.fileSide.clear();
  }

  /** A bookmark removed in Firefox, with what Firefox then does to keywords. */
  removeInFirefox(guid: string) {
    const r = removeBookmarks(this.tree, this.store, [guid]);
    this.tree = r.after as Item;
    try {
      r.sweep();
    } catch (e) {
      if (!(e instanceof SweepThrew)) throw e;
    }
    for (const k of this.users.keys()) if (!this.store.keywords.has(k)) this.users.delete(k);
  }

  /** Whether the mirror follows the bookmark's events: the stored base knows it or its folder. */
  mirrored(guid: string) {
    const known = new Set<string>();
    for (const t of this.base?.tables ?? []) {
      known.add(t.folder);
      for (const e of t.entries) known.add(e.guid);
    }
    const parent = [...index(this.tree).values()].find((x) =>
      x.node.children?.some((c) => c.guid === guid),
    )?.node.guid;
    return known.has(guid) || (!!parent && known.has(parent));
  }

  /** A change of a bookmark from a normal window, or (`secret`) from a private one. */
  touched(guid: string, wasMirrored: boolean, secret?: string | null) {
    const mirrored = wasMirrored || this.mirrored(guid);
    if (secret === undefined) {
      // A later change from a normal window makes the bookmark an ordinary one.
      if (!mirrored) return;
      this.marks.delete(guid);
      this.added.delete(guid);
      this.normal.add(guid);
      this.secrets.delete(guid);
      return;
    }
    if (!mirrored) return;
    this.marks.add(guid);
    const uri = index(this.tree).get(guid)?.node.uri;
    if (uri) this.byPrivate.add(uri);
    this.normal.delete(guid);
    if (secret === null) return;
    const of = this.secrets.get(guid) ?? new Set<string>();
    of.add(secret);
    this.secrets.set(guid, of);
  }

  /**
   * What a run that went through drops: the marks it read, but those of a paused table, which
   * the mirror tells by the table the base has the bookmark in, or else the one of its folder,
   * and those of the items its plan left as they are for a keyword (`held`) or that Places has
   * outside the mirrored folders (core's marksOutside), as the host keeps them.
   */
  handled(hold: ReadonlySet<string>, plannedHeld: readonly string[]) {
    const held = [
      ...plannedHeld,
      ...marksOutside({
        places: this.tree,
        folders: (this.base?.tables ?? []).map((t) => t.folder),
        marked: [...this.marks, ...this.added],
      }),
    ];
    const tableOf = new Map<string, string>();
    for (const t of this.base?.tables ?? []) {
      tableOf.set(t.folder, t.name);
      for (const e of t.entries) tableOf.set(e.guid, t.name);
    }
    const parents = new Map<string, string>();
    for (const { node } of index(this.tree).values()) {
      for (const c of node.children ?? []) parents.set(c.guid, node.guid);
    }
    const waits = (g: string) => {
      if (!hold.size) return false;
      const table = tableOf.get(g) ?? tableOf.get(parents.get(g) ?? "");
      return table === undefined ? !this.local.includes(g) : hold.has(table);
    };
    for (const g of [...this.marks]) if (!waits(g) && !held.includes(g)) this.marks.delete(g);
    for (const g of [...this.added]) if (!waits(g) && !held.includes(g)) this.added.delete(g);
    for (const g of [...this.normal]) if (!waits(g)) this.normal.delete(g);
    this.metaMarks.clear();
  }

  /** The base is gone: what Places holds is taken over as it is, whoever gave it. */
  unmark() {
    this.marks.clear();
    this.added.clear();
    this.normal.clear();
    this.local = [];
    this.secrets.clear();
    this.byPrivate.clear();
  }

  /**
   * One change. Returns false when it changed nothing a run would see.
   * @param runs  the mode of the run that follows at once and asks nothing, or null
   */
  act(a: Act, profile: Profile, runs: Mode | null = null) {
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
        this.metaInFirefox = true;
        if (this.fileSide.has(`${a.word}\n${a.url}`)) this.users.delete(a.word);
        else this.users.set(a.word, { url: a.url, postData: null });
        return;
      }
      case "noKeyword": {
        const old = this.plain(a.url);
        if (old === null) return;
        this.store.keywords.delete(old);
        this.users.delete(old);
        this.metaInFirefox = true;
        return;
      }
      case "url": {
        const node = pick(a.pick);
        const from = node?.uri;
        if (!node || !from || from === a.to) return;
        const was = this.mirrored(node.guid);
        node.uri = a.to;
        this.touched(node.guid, was);
        this.changedInFirefox = true;
        this.addedInFirefox = true;
        this.metaInFirefox = true;
        // keywords.reassign: the new URL's keywords go, the old URL's all come along. One the
        // file had set is no longer where the file set it: the user's, where the user's edit
        // took it.
        const moved = [...this.store.keywords].filter(([, e]) => e.url === from);
        if (!moved.length) return;
        for (const [k, e] of this.store.keywords) if (e.url === a.to) this.users.delete(k);
        this.store.reassign(from, a.to);
        for (const [k, e] of moved) {
          // Back where the base says the file set it, after edits no run came between: no run
          // can tell that it ever left, so it is the file's as before.
          const back = this.base?.fileKeywords?.some((f) => f.keyword === k && f.url === a.to);
          if (back && !e.postData) this.users.delete(k);
          else this.users.set(k, { url: a.to, postData: e.postData });
        }
        return;
      }
      case "title": {
        const node = pick(a.pick);
        if (!node) return;
        node.title = this.fresh("t");
        this.touched(node.guid, false);
        this.changedInFirefox = true;
        this.addedInFirefox = true;
        return;
      }
      case "private": {
        if (a.what === "add" || a.what === "sort" || a.what === "table") {
          const dir = a.where === "menu" ? undefined : topFolder(this.tree, a.where);
          const bar = index(this.tree).get(PLACES_ROOTS.toolbar)?.node;
          // The mirror follows a folder's events only while the stored base has its table.
          if (!dir || !bar || !this.base?.tables.some((t) => t.folder === dir.guid)) return;
          if (a.what === "add") {
            const guid = this.fresh("made");
            const title = this.fresh("secret");
            const to = `https://private.example/${this.fresh("p")}`;
            (dir.children ??= []).push(bm(guid, title, to));
            this.added.add(guid);
            this.normal.delete(guid);
            this.secrets.set(guid, new Set([title, to]));
          } else if (a.what === "sort") {
            // Every item of the folder gets a move event, to the folder it is in.
            dir.children = [...(dir.children ?? [])].reverse();
            for (const c of dir.children) this.touched(c.guid, true, null);
          } else {
            bar.children = [dir, ...(bar.children ?? []).filter((c) => c !== dir)];
            this.touched(dir.guid, true, null);
          }
          return;
        }
        const node = pick(a.pick);
        if (!node?.uri) return;
        const was = this.mirrored(node.guid);
        if (a.what === "title") {
          node.title = this.fresh("secret");
          this.touched(node.guid, was, node.title);
        } else if (a.what === "url") {
          const from = node.uri;
          const to = `https://private.example/${this.fresh("p")}`;
          node.uri = to;
          this.touched(node.guid, was, to);
          if (from && this.marks.has(node.guid)) this.byPrivate.add(from);
          // As a normal window's edit: every keyword of the old URL comes along, the user's now.
          const moved = [...this.store.keywords].filter(([, e]) => e.url === from);
          if (moved.length) {
            this.store.reassign(from, to);
            for (const n of [...this.at(from), ...this.at(to)]) this.metaMarks.add(n.guid);
          }
          for (const [k, e] of moved) this.users.set(k, { url: to, postData: e.postData });
        } else {
          const dir =
            a.where === "menu"
              ? index(this.tree).get(PLACES_ROOTS.menu)?.node
              : topFolder(this.tree, a.where);
          const from = [...index(this.tree).values()].find((x) => x.node.children?.includes(node));
          if (!dir || !from || from.node === dir) return;
          from.node.children = (from.node.children ?? []).filter((c) => c !== node);
          (dir.children ??= []).push(node);
          this.touched(node.guid, was, null);
          // A bookmark that left its folder is a removal to the merge, whoever moved it.
          if (was) this.changedInFirefox = true;
        }
        return;
      }
      case "nest": {
        // Only before a run that puts the folder back at once (Behaviour 20, read-only): under
        // "all" the table would leave the file, and the model's file has no folders.
        // A run without a base takes a folder over with all that is in it, another table's
        // folder too, and writes it as a folder of its table.
        if (runs === null || runs === "all" || !this.base) return;
        const names = parseBookmarksFile(this.text, { meta: true }).tables.map((t) => t.name);
        const [mine, other] = a.pick ? ["home", "work"] : ["work", "home"];
        const bar = index(this.tree).get(PLACES_ROOTS.toolbar)?.node;
        const dir = topFolder(this.tree, mine as string);
        const into = topFolder(this.tree, other as string);
        if (!bar || !dir || !into || !names.includes("work") || !names.includes("home")) return;
        bar.children = (bar.children ?? []).filter((c) => c !== dir);
        const to = a.inner ? folder(this.fresh("dir"), "x") : into;
        if (a.inner) (into.children ??= []).push(to);
        (to.children ??= []).push(dir);
        return;
      }
      case "move": {
        const node = pick(a.pick);
        const dir =
          a.where === "menu"
            ? index(this.tree).get(PLACES_ROOTS.menu)?.node
            : topFolder(this.tree, a.where);
        const from = [...index(this.tree).values()].find((x) => x.node.children?.includes(node!));
        if (!node || !dir || !from || from.node === dir) return;
        const was = this.mirrored(node.guid);
        from.node.children = (from.node.children ?? []).filter((c) => c !== node);
        (dir.children ??= []).push(node);
        this.touched(node.guid, was);
        this.changedInFirefox = true;
        this.addedInFirefox = true;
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
        this.changedInFirefox = true;
        this.addedInFirefox = true;
        return;
      }
      case "remove": {
        const node = pick(a.pick);
        if (!node) return;
        this.removeInFirefox(node.guid);
        this.changedInFirefox = true;
        return;
      }
      case "forget": {
        if (!this.base) return;
        // As the host: the list takes what the marks name, and the marks end with the base.
        const local = forgottenLocal({
          base: { ...this.base, local: this.local },
          places: this.tree,
          added: this.added,
          changed: this.marks,
          normal: this.normal,
          names: parseBookmarksFile(this.text, { meta: true }).tables.map((t) => t.name),
          workspaces: [{ name: "home", folder: HOME }],
        });
        // What a private window gave an item stays out of the file, also after a forget.
        const secrets = new Map(this.secrets);
        this.forgotten = this.text;
        this.base = null;
        this.addedInFirefox = true;
        this.own();
        this.unmark();
        this.local = local;
        this.secrets = secrets;
        return;
      }
      case "lose":
        if (this.forgotten !== null) return;
        this.base = null;
        this.addedInFirefox = true;
        this.own();
        this.unmark();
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
          else if (a.what === "rename") next[i] = `"${this.fresh("r")}"${line.slice(key.length)}`;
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

  plan(hold: ReadonlySet<string>, keep: readonly string[], approved: number | null = APPROVED) {
    const r = parseBookmarksFile(this.text, { meta: true });
    if (r.errors.length) throw new Error(`the file does not read: ${r.errors[0]?.message}`);
    const tree = this.tree;
    let reads = 0;
    const bounded = {
      ...tree,
      get children() {
        if (++reads > PLAN_READS) throw new Error("the plan does not end");
        return tree.children;
      },
    };
    return planMirror({
      tables: r.tables,
      base: this.base,
      places: bounded,
      workspaces: [{ name: "home", folder: HOME }],
      bookmarklets: "none",
      approved,
      hold,
      keep,
      local: this.local,
      makeGuid: () => this.fresh("guid"),
      meta: this.store.meta(),
      putBackGuids: new Set([...this.marks, ...this.metaMarks]),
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

  /** The bookmarks outside the mirrored folders, which no run touches. */
  outside() {
    const keep = (guid: string) => JSON.stringify(index(this.tree).get(guid)?.node.children ?? []);
    return `${keep(PLACES_ROOTS.menu)}\n${keep(PLACES_ROOTS.unfiled)}`;
  }

  /**
   * One run of the mirror as the host makes it (BookmarksFile.sys.mts, run): under "all" the
   * merge first, which writes Places' keywords and tags to the file (Behaviour 13) and whose
   * base is stored at once; then the plan, its apply, the closing compare, and the first run's
   * adoption of Places' keywords and tags for URL-string lines (Behaviour 15). `mid`: what
   * happens while the plan is applied. A run that finds a keyword in the way of a planned write
   * plans again from Places as it is; one whose write fails goes on from the closing compare,
   * or under "all" leaves the merge's base and runs again; after a quit the stored base is the
   * one before the apply. `ask`: the run asks before it removes as the host's first run of a
   * file does (D14), and gets that answer: a yes runs again with the number approved, a no
   * waits until the file changes. Returns false when the merge refused.
   */
  run(
    mode: Mode,
    hold: ReadonlySet<string>,
    mid?: Mid,
    again = 0,
    ask?: "y" | "n",
    approved: number | null = ask ? null : APPROVED,
  ): boolean {
    if (this.forgotten !== null) {
      if (this.text === this.forgotten) return true;
      this.forgotten = null;
    }
    if (this.declined !== null) {
      if (this.text === this.declined) return true;
      this.declined = null;
    }
    // The run reads Places: a keyword of the file's that is elsewhere by now is its no more,
    // also when Firefox brings it back while the run applies.
    for (const pair of this.fileSide) {
      const [k, u] = pair.split("\n") as [string, string];
      const e = this.store.keywords.get(k);
      if (!e || e.url !== u || e.postData) this.fileSide.delete(pair);
    }
    let keep: string[] = [];
    // A base without tables is what `:bookmarks forget` left of one that listed anything.
    if (!this.base && this.local.length) this.base = { tables: [] };
    const merging = !!this.base && mode === "all";
    /** The base the profile holds until this run stores its own. */
    let stored = this.base;
    let storedLocal = this.local;
    if (this.base && mode === "all") {
      const m = mergeOutside({
        text: this.text,
        source: "bookmarks.toml",
        base: { ...this.base, local: this.local },
        places: this.tree,
        bookmarklets: "none",
        hold,
        local: new Set([...this.local, ...this.added].filter((g) => !this.normal.has(g))),
        putBackGuids: new Set([...this.marks, ...this.metaMarks]),
        meta: this.store.meta(),
      });
      if (!m.ok) return false;
      if (m.text !== null && m.text !== this.text) {
        // A bookmark in a mirrored folder that has no line may get one at any time.
        const key = (l: NonNullable<ReturnType<typeof linesOf>>[number]) => JSON.stringify(l);
        const now = new Set((linesOf(m.text) ?? []).map(key));
        const lost = (linesOf(this.text) ?? []).filter(
          (l) => !hold.has(l.table) && !now.has(key(l)),
        );
        // A keyword changed in Firefox rewrites the keyword and tags of a line, or its form,
        // and nothing else of it. So does a bookmark a stopped run made: the merge reads it as
        // made in Firefox (bookmarks-file D18) and gives its line what its URL has, or writes it
        // as a line of its own; a keyword and tags are the URL's, so another line of that URL
        // may show them too, as that new line does, and nothing else.
        const after = linesOf(m.text) ?? [];
        const had = new Set((linesOf(this.text) ?? []).map(key));
        const extra = after.filter((l) => !hold.has(l.table) && !had.has(key(l)));
        const sameAs = (l: (typeof after)[number]) =>
          after.find((n) => n.table === l.table && n.title === l.title && n.url === l.url);
        const byStopped = (l: (typeof after)[number]) =>
          this.madeLines.has(`${l.url}\0${l.title}`) ||
          extra.some(
            (x) =>
              x !== sameAs(l) &&
              x.url === l.url &&
              this.madeByStopped.has(l.url) &&
              JSON.stringify(x.meta) === JSON.stringify(sameAs(l)?.meta),
          );
        const metaOnly =
          (this.metaInFirefox || lost.every(byStopped)) && lost.every((l) => !!sameAs(l));
        if (lost.length && !this.changedInFirefox && !metaOnly) {
          throw new Error(
            `the merge dropped or rewrote ${JSON.stringify(lost)} though no bookmark changed in Firefox:\n${m.text}`,
          );
        }
        // A line more than the file had is a bookmark that came into the folder in Firefox.
        const count = (text: string) =>
          (linesOf(text) ?? []).filter((l) => !hold.has(l.table)).length;
        if (
          count(m.text) > count(this.text) &&
          !this.addedInFirefox &&
          !extra.every((l) => this.madeByStopped.has(l.url))
        ) {
          throw new Error(
            `the merge added a line though no bookmark was added in Firefox:\n${m.text}`,
          );
        }
        this.text = m.text;
      }
      // The merge's base is stored at once only with a file it wrote.
      if (m.text !== null) {
        stored = m.base;
        storedLocal = m.local;
      }
      this.base = m.base;
      this.local = m.local;
      keep = m.keep;
    }
    let p = this.plan(hold, keep, approved);
    // A table that takes over a folder writes what the folder holds, then reads again.
    if (p.adopt.length && mode !== "none") {
      for (const a of p.adopt) {
        // With their keywords and tags under "all" only (Behaviour 15).
        const items = a.items.map(({ names, url, from }) => ({
          names,
          url,
          ...(from ? { from } : {}),
        }));
        this.edit(
          { op: "append", table: a.table, items: mode === "all" ? a.items : items },
          "adopt",
        );
      }
      p = this.plan(hold, keep, approved);
    }
    // A bookmark the takeover could not write under its name gets its line from a later merge.
    const toAdopt = p.adopt.length > 0;
    if (p.ask) {
      // Nothing is applied; the base the merge made stays while the question waits.
      if (ask === "y") return this.run(mode, hold, mid, again, undefined, p.removing);
      this.declined = this.text;
      return true;
    }
    // As the host: a run that writes keywords or tags stores the base a run that stops keeps
    // before it applies, as one whose merge wrote the file does; a failed apply's next run
    // merges from it too.
    const applying = merging && this.base ? whileApplying(this.base, p.metaOps) : this.base;
    if (merging && p.metaOps.length) {
      stored = applying;
      storedLocal = this.local;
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
        this.act((mid as Mid).act as Act, EVERYTHING);
      } finally {
        [this.store, this.tree] = [s, t];
      }
    };
    const race: Race = {
      ...(mid?.act ? { [mid.when]: change } : {}),
      ...(mid?.stop ? { stop: mid.stop } : {}),
      ...(mid?.metaFail !== undefined ? { metaFail: mid.metaFail } : {}),
    };
    const first = applyPlan(this.tree, this.store, p, race);
    this.tree = first.tree;
    this.store = first.store;
    if (first.outcome === "quit" || first.outcome === "failed") {
      for (const o of p.ops) {
        if (o.op === "insert" && o.kind === "bookmark") {
          this.madeByStopped.add(o.url);
          this.madeLines.add(`${o.url}\0${o.title}`);
        }
      }
    }
    if (first.outcome === "quit") {
      this.stopped = true;
      this.base = stored;
      this.local = storedLocal;
      return true;
    }
    const failed = first.outcome !== "done";
    if (first.outcome === "failed") this.stopped = true;
    // After a failed apply the closing compare starts from the plan's own base, with the
    // file's keywords as Places holds them.
    const next = first.base;
    // After a failed apply the merge's base stays, without each of the file's keywords the
    // apply removed that Places holds again where the file had set it: the user's now. One
    // still gone stays in the record, which tells the merge that the file removed it.
    let merged = applying;
    const back = (applying?.fileKeywords ?? []).filter((k) => {
      const e = this.store.keywords.get(k.keyword);
      return first.removed.includes(k.keyword) && e?.url === k.url && !e.postData;
    });
    if (failed && applying && back.length) {
      const { fileKeywords: had, ...rest } = applying;
      const removed = back.map((k) => k.keyword);
      const fileKeywords = recordKeywords(had, { set: [], removed });
      merged = fileKeywords ? { ...rest, fileKeywords } : rest;
    }
    this.base = next;
    // The closing compare (bookmarks-file D5).
    const closing = this.plan(hold, keep);
    if (merging && (failed || closing.ops.length || closing.outsideMeta.length)) {
      // What landed meanwhile is the next run's to merge, from the base the merge made. The
      // run after a failed apply still has the marks: it is the one to make the put-backs.
      this.base = failed ? merged : next;
      if (!failed) this.handled(hold, p.held);
      if (!failed) this.adoptMeta(mode, p);
      return again < 2 ? this.run(mode, hold, undefined, again + 1) : true;
    }
    const writes = [
      ...closing.metaOps.filter((o) => o.op === "setKeyword" || o.op === "removeKeyword"),
    ];
    if (writes.length && !mid && !again) {
      throw new Error(`the closing compare writes keywords: ${JSON.stringify(writes)}`);
    }
    const last = applyPlan(this.tree, this.store, closing);
    this.tree = last.tree;
    this.store = last.store;
    // A closing apply that fails after a failed first one pauses, and stores nothing.
    this.base = last.outcome === "done" ? last.base : failed ? stored : closing.base;
    if (last.outcome === "done" || !failed) this.handled(hold, closing.held);
    else this.local = storedLocal;
    const adopted = this.adoptMeta(mode, p);
    if (!mid && !again) {
      const through = mode === "all" && !hold.size;
      this.changedInFirefox &&= !through;
      this.metaInFirefox &&= !through;
      this.addedInFirefox &&= !through || toAdopt;
      if (through) {
        this.madeByStopped.clear();
        this.madeLines.clear();
      }
    }
    // The host reads the file the adoption wrote at once.
    if (adopted && again < 2) return this.run(mode, hold, undefined, again + 1);
    return true;
  }

  /**
   * Under "all", what a table's first run with keywords and tags found in Places for its
   * URL-string lines is written to them (Behaviour 15). Returns whether the file changed.
   */
  adoptMeta(mode: Mode, p: MirrorPlan) {
    if (mode !== "all" || !p.adoptMeta.length || this.forgotten !== null) return false;
    const before = this.text;
    for (const a of p.adoptMeta) {
      this.edit({ op: "setMeta", table: a.table, items: a.items }, "the first run");
    }
    return this.text !== before;
  }

  /** After any run, also one that stopped half way. */
  checkAlways(outside: string) {
    for (const [k, was] of this.users) {
      const now = this.store.keywords.get(k);
      if (now?.url === was.url && now.postData === was.postData) continue;
      throw new Taken(
        `the keyword ${k}, set in Firefox for ${was.url}, ${
          now ? `leads to ${now.url}` : "is gone"
        }`,
      );
    }
    if (this.outside() !== outside) {
      throw new Error("a bookmark outside the mirrored folders was added, changed or removed");
    }
    for (const [guid, of] of this.secrets) {
      for (const secret of of) {
        if (!this.text.includes(secret)) continue;
        throw new Error(
          `the file holds ${secret}, which a private window gave ${guid}:\n${this.text}`,
        );
      }
    }
  }

  /** After a run that nothing interrupted: the lines' bookmarks, and nothing stray. */
  check(hold: ReadonlySet<string>) {
    // A run that asked and got a no applied nothing.
    if (this.declined !== null) return;
    const lines = this.forgotten === null ? (linesOf(this.text) ?? []) : [];
    const tables = new Set(parseBookmarksFile(this.text, { meta: true }).tables.map((t) => t.name));
    const keyworded = (u: string | undefined) =>
      [...this.store.keywords.values()].some((e) => e.url === u);
    /** The lines whose bookmark is held at another URL. */
    const held = new Set<string>();
    if (this.forgotten === null) {
      for (const table of tables) {
        if (hold.has(table)) continue;
        const inFolder = (topFolder(this.tree, table)?.children ?? []).filter(
          (n) => n.typeCode === BM,
        );
        const mine = lines.filter((l) => l.table === table);
        for (const l of mine) {
          // One of the line's title that the file does not take (the `local` list) is not the
          // line's bookmark while another has the title.
          const named = inFolder.filter((n) => n.title === l.title);
          const found = named.find((n) => !this.local.includes(n.guid)) ?? named[0];
          if (!found) throw new Error(`the line ${l.title} of ${table} has no bookmark`);
          // One that a keyword holds at another URL stays beside the line's own.
          const mine = named.filter((n) => !this.local.includes(n.guid) && !keyworded(n.uri));
          if (mine.length > 1 && !this.stopped) {
            throw new Error(`the line ${l.title} of ${table} has ${mine.length} bookmarks`);
          }
          if (found.uri === l.url) continue;
          if (!keyworded(found.uri)) {
            throw new Error(`the bookmark of ${l.title} is at ${found.uri} for no keyword`);
          }
          held.add(`${table}\n${l.title}`);
        }
        for (const n of inFolder) {
          if (mine.some((l) => l.title === n.title) || keyworded(n.uri)) continue;
          // What a private window brought into the folder stays there without a line.
          if (this.local.includes(n.guid)) continue;
          throw new Error(`the bookmark ${n.title} of ${table} has no line and no keyword`);
        }
      }
      for (const l of lines) {
        const want = l.meta?.keyword;
        if (!want || hold.has(l.table) || held.has(`${l.table}\n${l.title}`)) continue;
        if (!this.store.keywords.has(want) && this.plain(l.url) === null) {
          throw new Error(`the keyword ${want} of ${l.url} is free and was not set`);
        }
      }
    }
    for (const [k, e] of this.store.keywords) {
      if (this.users.has(k) || this.forgotten !== null || hold.size || this.stopped) continue;
      if (!this.at(e.url).length) {
        throw new Error(`the file's keyword ${k} is left at ${e.url}, which no bookmark has`);
      }
      const at = lines.filter((l) => l.url === e.url);
      // A URL-string line keeps what its URL has (Behaviour 4).
      if (at.some((l) => l.meta === null || l.meta.keyword === k)) continue;
      // It goes with its line (Behaviour 10), unless a keyword of the user's holds that line's
      // bookmark, for which nothing is written.
      if ([...this.users.values()].some((u) => u.url === e.url)) continue;
      // What the URL of a bookmark has that a private window changed is withheld (Behaviour
      // 16): the mirror writes nothing for it, and a keyword of the file's stays there, also
      // once that bookmark is gone.
      if (this.byPrivate.has(e.url)) continue;
      throw new Error(`the file's keyword ${k} is left at ${e.url}, where no line names it`);
    }
    this.fileSide = new Set(
      [...this.store.keywords].flatMap(([k, e]) => (this.users.has(k) ? [] : [`${k}\n${e.url}`])),
    );
  }
}

/**
 * What happens during a run's apply: a keyword given or removed in Firefox, and when; and the
 * write at which the run stops, with Firefox quitting or the write failing.
 */
export type Mid = {
  when: "read" | "between" | "written";
  act?: Extract<Act, { kind: "keyword" | "noKeyword" }>;
  stop?: NonNullable<Race["stop"]>;
  /** The keyword or tag write of that number fails and is left out. */
  metaFail?: number;
};
export type Step = {
  act: Act;
  mode: Mode;
  hold: number;
  mid?: Mid;
  ask?: "y" | "n";
  /** The mirror is paused: the change waits for a later step's run. */
  waits?: boolean;
};

/** Runs `steps` on `w`, with a run and the checks after each. */
export function play(w: World, steps: readonly Step[], profile: Profile = EVERYTHING) {
  const log: string[] = [w.text];
  for (const s of steps) {
    const atOnce = !s.waits && s.hold < 0 && !s.ask && !w.declined && w.forgotten === null;
    w.act(s.act, profile, atOnce ? s.mode : null);
    if (s.waits) {
      log.push(`${JSON.stringify(s)}\n${w.text}`);
      continue;
    }
    // The loop guard pauses a table that a run with a base has put back: `:bookmarks forget`
    // and a start end every pause, so a table the base does not know is never paused.
    const paused = s.hold < 0 ? [] : [s.hold ? "home" : "work"];
    const hold = new Set(paused.filter((t) => w.base?.tables.some((b) => b.name === t)));
    log.push(`${JSON.stringify(s)}\n${w.text}`);
    try {
      const outside = w.outside();
      if (!w.run(s.mode, hold, s.mid, 0, s.ask)) return false;
      w.checkAlways(outside);
      if (s.mid) {
        // What a change or a stop in the middle left undone, the next run does.
        if (!w.run(s.mode, hold)) return false;
        w.checkAlways(outside);
      }
      w.check(hold);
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
            : a.kind === "private" && profile.privately
              ? { ...a, what: profile.privately[a.pick % profile.privately.length]! }
              : a,
        ),
      ),
    ),
    mode: fc.constantFrom(...modes),
    hold: profile.pauses ? fc.constantFrom(-1, -1, -1, 0, 1) : fc.constant(-1),
    ...(profile.races || profile.stops
      ? {
          mid: fc.option(
            fc.record(
              {
                when: fc.constantFrom<Mid["when"]>("read", "between", "written"),
                ...(profile.races ? { act: fc.oneof(ACTS.keyword, ACTS.noKeyword) } : {}),
                ...(profile.stops
                  ? {
                      stop: fc.record({
                        after: fc.nat(5),
                        how: fc.constantFrom<"quit" | "fail">("quit", "fail"),
                      }),
                      metaFail: fc.nat(3),
                    }
                  : {}),
              },
              { requiredKeys: ["when"] },
            ),
            { nil: undefined, freq: 2 },
          ),
        }
      : {}),
    ...(profile.asks
      ? { ask: fc.option(fc.constantFrom<"y" | "n">("y", "n"), { nil: undefined, freq: 3 }) }
      : {}),
    ...(profile.waits ? { waits: fc.constantFrom(false, false, false, true) } : {}),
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
  const orphans = fc.array(
    fc.record({ url: fc.constantFrom(...URLS, NOWHERE), keyword: fc.constantFrom("orph", "o2") }),
    { maxLength: profile.orphans ? 2 : 0 },
  );
  const fileLines = fc.tuple(
    fc.array(fc.tuple(url, lineMeta), { maxLength: 3 }),
    fc.array(fc.tuple(url, lineMeta), { maxLength: 2 }),
  );
  return fc.property(
    fileLines,
    start,
    orphans,
    fc.array(step, { minLength: 1, maxLength: profile.steps ?? 7 }),
    (lines, before, lone, steps) => {
      const text = toText(lines);
      if (!linesOf(text)) return;
      const w = new World(text);
      for (const b of before) w.seed(b.where, b.url, b.keyword, b.post);
      for (const o of lone) w.seedOrphan(o.url, o.keyword);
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
