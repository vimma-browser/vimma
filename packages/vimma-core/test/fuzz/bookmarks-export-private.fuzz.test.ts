/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fuzzing `:bookmarks export` after what private and normal windows do to mirrored folders
// (docs/specs/bookmarks-file.md, Behaviours 12 and 17). The model keeps Places, the base and the
// host's marks as BookmarksFile's markWindows makes them, over random additions, renames, new
// URLs, moves and removals, with the base's list filled as a run fills it and, last,
// `:bookmarks forget` (core's forgottenLocal). Every title and URL a private window gives is a
// name of its own. After each step the export is checked:
//
// - it names nothing a private window gave that Places still has, unless a normal window
//   changed that bookmark since, which makes it an ordinary one for the mirror too;
// - a bookmark whose line is at its table's top, and that is still inside a table's folder, is
//   written: leaving a private window's items out never drops a line of the file's own.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import { exportBookmarks } from "../../src/config/bookmarks-export.ts";
import { parseBookmarksFile } from "../../src/config/bookmarks-file.ts";
import { forgottenLocal } from "../../src/config/bookmarks-merge.ts";
import { PLACES_ROOTS } from "../../src/ui/bookmarks.ts";
import { BM, FOLDER, type Item, agreed, index, topFolder } from "../bookmarks-merge-fixtures.ts";
import { FUZZ_TIMEOUT, fuzz } from "./harness.ts";

const FILE = [
  "[bookmarks.work]",
  '"docs/Guide" = "https://guide.example/"',
  '"docs/Source" = "https://source.example/"',
  '"Calendar" = "https://calendar.example/"',
  '"Mail" = "https://mail.example/"',
  "[bookmarks.home]",
  '"News" = "https://news.example/"',
  "",
].join("\n");

const pick = fc.nat(40);
const act = fc.oneof(
  fc.record({
    kind: fc.constant("add" as const),
    priv: fc.boolean(),
    into: pick,
    dir: fc.boolean(),
  }),
  fc.record({ kind: fc.constant("title" as const), priv: fc.boolean(), item: pick }),
  fc.record({ kind: fc.constant("url" as const), priv: fc.boolean(), item: pick }),
  fc.record({ kind: fc.constant("move" as const), priv: fc.boolean(), item: pick, into: pick }),
  fc.record({ kind: fc.constant("remove" as const), item: pick }),
  fc.record({ kind: fc.constant("list" as const) }),
);
type Act = typeof act extends fc.Arbitrary<infer T> ? T : never;

type Event = {
  type: "added" | "title" | "url" | "moved";
  guid: string;
  parent: string;
  oldParent?: string;
  bookmark: boolean;
};

/** Places, the base and the marks, with what a private window gave and still counts as its. */
class Model {
  tree: Item;
  base: { tables: ReturnType<typeof agreed>["base"]["tables"]; local?: string[] };
  added = new Set<string>();
  changed = new Set<string>();
  normal = new Set<string>();
  /** BookmarksFile's tableOf: the items whose events are a mirrored folder's. */
  followed = new Set<string>();
  /** A private window's title or URL → the item that got it. */
  given = new Map<string, string>();
  tables: string[];
  n = 0;

  constructor() {
    const a = agreed(FILE);
    this.tree = a.tree;
    this.base = { tables: a.base.tables };
    this.tables = a.base.tables.map((t) => t.folder);
    for (const t of a.base.tables) {
      this.followed.add(t.folder);
      for (const e of t.entries) this.followed.add(e.guid);
    }
  }

  get workspaces() {
    return ["work", "home"].map((name) => ({ name, folder: topFolder(this.tree, name)!.guid }));
  }

  /** markWindows, for one event of a `DEFAULT` source. */
  mark(e: Event, priv: boolean) {
    const mirrored =
      this.followed.has(e.guid) ||
      this.followed.has(e.parent) ||
      (!!e.oldParent && this.followed.has(e.oldParent));
    if (!mirrored) return false;
    this.followed.add(e.guid);
    if (!priv) {
      const own = e.bookmark && (e.type !== "moved" || e.parent !== e.oldParent);
      if (!own && e.type === "title") this.changed.delete(e.guid);
      if (!own) return false;
      this.normal.add(e.guid);
      this.added.delete(e.guid);
      this.changed.delete(e.guid);
      // An ordinary bookmark from now on: the mirror writes it as it is (Behaviour 12).
      for (const [value, g] of this.given) if (g === e.guid) this.given.delete(value);
      return false;
    }
    this.normal.delete(e.guid);
    if (e.type === "added") this.added.add(e.guid);
    else if (!this.added.has(e.guid)) this.changed.add(e.guid);
    return true;
  }

  apply(a: Act) {
    const at = index(this.tree);
    const fixed = new Set<string>([this.tree.guid, ...Object.values(PLACES_ROOTS), ...this.tables]);
    const all = [...at.values()].map((x) => x.node);
    const folders = all.filter((x) => x.typeCode === FOLDER && x.guid !== this.tree.guid);
    const items = all.filter((x) => !fixed.has(x.guid));
    const some = <T>(list: T[], i: number) => list[i % list.length];
    const n = ++this.n;
    const title = (priv: boolean) => (priv ? `s${n}.secret` : `n${n}`);
    const url = (priv: boolean) =>
      `https://${priv ? "p" : "u"}${n}.${priv ? "private." : ""}example/`;
    if (a.kind === "list") {
      // What a run does with the marks of additions: the base lists them.
      const local = [...(this.base.local ?? []), ...this.added].filter((g) => at.has(g));
      this.base = {
        tables: this.base.tables,
        ...(local.length ? { local: [...new Set(local)] } : {}),
      };
      this.added.clear();
      return;
    }
    if (a.kind === "add") {
      const into = some(folders, a.into)!;
      const guid = `new${String(n).padStart(9, "0")}`;
      const node: Item = a.dir
        ? { guid, typeCode: FOLDER, title: title(a.priv), children: [] }
        : { guid, typeCode: BM, title: title(a.priv), uri: url(a.priv) };
      (into.children ??= []).push(node);
      if (this.mark({ type: "added", guid, parent: into.guid, bookmark: !a.dir }, a.priv)) {
        this.given.set(node.title!, guid);
        if (node.uri) this.given.set(node.uri, guid);
      }
      return;
    }
    if (!items.length) return;
    const node = some(items, a.item)!;
    const parent = at.get(node.guid)!.parent!;
    const bookmark = node.typeCode === BM;
    if (a.kind === "remove") {
      parent.children = parent.children!.filter((c) => c !== node);
    } else if (a.kind === "title") {
      node.title = title(a.priv);
      if (this.mark({ type: "title", guid: node.guid, parent: parent.guid, bookmark }, a.priv)) {
        this.given.set(node.title, node.guid);
      }
    } else if (a.kind === "url") {
      if (!bookmark) return;
      node.uri = url(a.priv);
      if (this.mark({ type: "url", guid: node.guid, parent: parent.guid, bookmark }, a.priv)) {
        this.given.set(node.uri, node.guid);
      }
    } else {
      const inside = new Set<string>();
      const stack = [node];
      while (stack.length) {
        const x = stack.pop()!;
        inside.add(x.guid);
        stack.push(...(x.children ?? []));
      }
      const to = some(
        folders.filter((f) => !inside.has(f.guid)),
        a.into,
      )!;
      parent.children = parent.children!.filter((c) => c !== node);
      (to.children ??= []).push(node);
      this.mark(
        { type: "moved", guid: node.guid, parent: to.guid, oldParent: parent.guid, bookmark },
        a.priv,
      );
    }
  }

  /** `:bookmarks forget`, as BookmarksFile.forget stores it: no table, the list, no mark. */
  forget() {
    const local = forgottenLocal({
      base: this.base,
      places: this.tree,
      added: this.added,
      changed: this.changed,
      normal: this.normal,
      // The file's tables, as the host reads them at a forget: the base's.
      names: (this.base?.tables ?? []).map((t) => t.name),
      workspaces: this.workspaces,
    });
    this.base = { tables: [], ...(local.length ? { local } : {}) };
    this.added.clear();
    this.changed.clear();
    this.normal.clear();
    this.followed.clear();
  }

  check(step: string) {
    const r = exportBookmarks({
      places: this.tree,
      workspaces: this.workspaces,
      base: this.base,
      marks: { added: this.added, changed: this.changed, normal: this.normal },
    });
    if (!r.ok) throw new Error(`${step}: ${r.error}`);
    const parsed = parseBookmarksFile(r.text);
    expect(parsed.errors, step).toEqual([]);
    const at = index(this.tree);
    for (const [value, guid] of this.given) {
      const node = at.get(guid)?.node;
      // A value Places has no more is nowhere to be read.
      if (!node || (node.title !== value && node.uri !== value)) continue;
      expect(r.text.includes(value), `${step}: ${value} of a private window is written`).toBe(
        false,
      );
    }
    const written = new Set<string>();
    const stack = parsed.tables.flatMap((t) => t.children);
    while (stack.length) {
      const i = stack.pop()!;
      if (i.kind === "bookmark") written.add(i.url);
      else stack.push(...i.children);
    }
    for (const t of this.base.tables) {
      for (const e of t.entries) {
        if (e.kind !== "bookmark" || e.path.length !== 1) continue;
        let up = at.get(e.guid);
        const now = up?.node.uri;
        while (up && !this.tables.includes(up.node.guid))
          up = up.parent ? at.get(up.parent.guid) : undefined;
        if (!up) continue;
        expect(
          written.has(e.url!) || written.has(now!),
          `${step}: the line ${e.path[0]} is written`,
        ).toBe(true);
      }
    }
    return r;
  }
}

describe("bookmarks.toml: an export after what a private window did", () => {
  test(
    "writes nothing a private window gave, and keeps the lines of the file's own",
    () =>
      fuzz(
        "bookmarks-export-private",
        fc.property(
          fc.array(act, { minLength: 1, maxLength: 14 }),
          fc.boolean(),
          (acts, forget) => {
            const m = new Model();
            acts.forEach((a, i) => {
              m.apply(a);
              m.check(`step ${i + 1} (${a.kind})`);
            });
            if (forget) {
              m.forget();
              m.check("after forget");
            }
          },
        ),
      ),
    FUZZ_TIMEOUT,
  );
});
