// The three-way merge's test fixtures (bookmarks-merge.test.ts, bookmarks-merge-edges.test.ts):
// Places trees as promiseBookmarksTree("") gives them, a plan applied to them as BookmarksFile
// applies it, and the merge run to a quiet state.
import { expect } from "vitest";
import { mergeOutside } from "../src/config/bookmarks-merge.mjs";
import { parseBookmarksFile, planMirror } from "../src/config/bookmarks-file.mjs";
import { PLACES_ROOTS } from "../src/ui/bookmarks.mjs";

export type Item = {
  guid: string;
  typeCode?: number;
  title?: string;
  uri?: string;
  children?: Item[];
};
export type FileItem =
  | { kind: "folder"; title: string; line: number; children: FileItem[] }
  | { kind: "bookmark"; title: string; url: string; line: number };
export type Op = Record<string, unknown> & { op: string };
export type Base = ReturnType<typeof planMirror>["base"];

export const BM = 1;
export const FOLDER = 2;

let guidCounter = 0;
export const makeGuid = () => `gen${String(++guidCounter).padStart(9, "0")}`;

export const bm = (guid: string, title: string, uri: string): Item => ({
  guid,
  typeCode: BM,
  title,
  uri,
});
export const folder = (guid: string, title: string, children: Item[] = []): Item => ({
  guid,
  typeCode: FOLDER,
  title,
  children,
});

/** Places as promiseBookmarksTree("") gives it, with `toolbar` filled in. */
export function places(toolbar: Item[] = []): Item {
  return {
    guid: "root________",
    typeCode: FOLDER,
    title: "",
    children: [
      folder(PLACES_ROOTS.menu, "menu", []),
      folder(PLACES_ROOTS.toolbar, "toolbar", toolbar),
      folder(PLACES_ROOTS.unfiled, "unfiled", []),
      folder(PLACES_ROOTS.mobile, "mobile", []),
    ],
  };
}

export function index(tree: Item) {
  const map = new Map<string, { node: Item; parent: Item | null }>();
  const walk = (n: Item, parent: Item | null) => {
    map.set(n.guid, { node: n, parent });
    for (const c of n.children ?? []) walk(c, n);
  };
  walk(tree, null);
  return map;
}

/** Applies a plan's operations to a copy of `tree`, as BookmarksFile applies them to Places. */
export function applyOps(tree: Item, ops: readonly Op[]): Item {
  const root = structuredClone(tree);
  for (const op of ops) {
    const at = index(root);
    if (op.op === "insert") {
      const parent = at.get(op.parentGuid as string)?.node;
      if (!parent) throw new Error(`insert into missing ${String(op.parentGuid)}`);
      const node =
        op.kind === "folder"
          ? folder(op.guid as string, op.title as string)
          : bm(op.guid as string, op.title as string, op.url as string);
      (parent.children ??= []).push(node);
    } else if (op.op === "update") {
      const found = at.get(op.guid as string);
      if (!found) throw new Error(`update of missing ${String(op.guid)}`);
      if (op.title !== undefined) found.node.title = op.title as string;
      if (op.url !== undefined) found.node.uri = op.url as string;
      if (op.parentGuid !== undefined && found.parent) {
        found.parent.children = (found.parent.children ?? []).filter((c) => c !== found.node);
        const to = at.get(op.parentGuid as string)?.node;
        if (!to) throw new Error(`move into missing ${String(op.parentGuid)}`);
        (to.children ??= []).push(found.node);
      }
    } else if (op.op === "remove") {
      const found = at.get(op.guid as string);
      if (!found?.parent) throw new Error(`remove of missing ${String(op.guid)}`);
      found.parent.children = (found.parent.children ?? []).filter((c) => c !== found.node);
    } else if (op.op === "reorder") {
      const parent = at.get(op.parentGuid as string)?.node;
      if (!parent) throw new Error(`reorder of missing ${String(op.parentGuid)}`);
      const kids = parent.children ?? [];
      const listed = (op.guids as string[]).map((g) => kids.find((k) => k.guid === g) as Item);
      parent.children = [
        ...listed,
        ...kids.filter((k) => !(op.guids as string[]).includes(k.guid)),
      ];
    } else throw new Error(`unknown op ${op.op}`);
  }
  return root;
}

export function shape(items: readonly FileItem[]): unknown[] {
  return items.map((i) =>
    i.kind === "folder" ? { [`${i.title}/`]: shape(i.children) } : `${i.title} ${i.url}`,
  );
}

/** Every table of a bookmarks.toml text as its shape, failing on errors. */
export function tables(text: string): Record<string, unknown[]> {
  const r = parseBookmarksFile(text);
  expect(r.errors).toEqual([]);
  return Object.fromEntries(r.tables.map((t) => [t.name, shape(t.children as FileItem[])]));
}

export function contents(node: Item | undefined): unknown[] {
  return (node?.children ?? []).map((c) =>
    c.typeCode === FOLDER ? { [`${c.title}/`]: contents(c) } : `${c.title} ${c.uri}`,
  );
}

export const toolbarOf = (tree: Item) =>
  tree.children?.find((c) => c.guid === PLACES_ROOTS.toolbar) as Item;
export const topFolder = (tree: Item, name: string) =>
  toolbarOf(tree).children?.find((c) => c.typeCode === FOLDER && c.title === name);

/** Mirrors `text` into empty Places: the state both sides agree on after a run. */
export function agreed(text: string, extra: Item[] = []) {
  const p = planMirror({
    tables: parseBookmarksFile(text).tables,
    base: null,
    places: places(extra),
    workspaces: [],
    bookmarklets: "none",
    approved: null,
    makeGuid,
  });
  expect(p.ask).toBeNull();
  return { base: p.base, tree: applyOps(places(extra), p.ops as Op[]) };
}

/** The item at `path` (titles) under table folder `table`. */
export function at(tree: Item, table: string, ...path: string[]): Item {
  let n = topFolder(tree, table) as Item;
  for (const name of path) {
    n = (n.children ?? []).find((c) => c.title === name) as Item;
    if (!n) throw new Error(`no ${path.join("/")}`);
  }
  return n;
}

/** Changes Places as the Library or Sync would: `fn` gets a copy and edits it. */
export function edit(
  tree: Item,
  fn: (t: Item, find: (table: string, ...p: string[]) => Item) => void,
) {
  const copy = structuredClone(tree);
  fn(copy, (table, ...p) => at(copy, table, ...p));
  return copy;
}

/** Moves `node` into `to` at `index` (the end when omitted). */
export function move(tree: Item, node: Item, to: Item, index?: number) {
  const parent = [...index_(tree).values()].find((x) => x.node.children?.includes(node))?.node;
  if (parent) parent.children = (parent.children ?? []).filter((c) => c !== node);
  const kids = (to.children ??= []);
  kids.splice(index ?? kids.length, 0, node);
}
const index_ = index;
export function remove(tree: Item, node: Item) {
  const parent = [...index(tree).values()].find((x) => x.node.children?.includes(node))?.node;
  if (parent) parent.children = (parent.children ?? []).filter((c) => c !== node);
}

export type MergeInput = Parameters<typeof mergeOutside>[0];

export function merge(input: Partial<MergeInput> & Pick<MergeInput, "text" | "base" | "places">) {
  return mergeOutside({ source: "bookmarks.toml", bookmarklets: "none", ...input });
}

/**
 * Merges, applies the plan that follows to Places, and checks the loop guard (D5): a second
 * merge changes nothing and the plan after it is empty.
 */
export function settle(input: Partial<MergeInput> & Pick<MergeInput, "text" | "base" | "places">) {
  const m = merge(input);
  if (!m.ok) throw new Error(m.error);
  const text = m.text ?? input.text;
  const plan = planMirror({
    tables: parseBookmarksFile(text).tables,
    base: m.base,
    places: input.places,
    workspaces: [],
    bookmarklets: input.bookmarklets ?? "none",
    approved: 1000,
    keep: new Set(m.keep),
    makeGuid,
  });
  expect(plan.ask).toBeNull();
  const after = applyOps(input.places as Item, plan.ops as Op[]);
  const again = merge({ ...input, text, base: plan.base, places: after });
  if (!again.ok) throw new Error(again.error);
  expect(again.text).toBeNull();
  const quiet = planMirror({
    tables: parseBookmarksFile(text).tables,
    base: plan.base,
    places: after,
    workspaces: [],
    bookmarklets: input.bookmarklets ?? "none",
    approved: null,
    keep: new Set(again.keep),
    makeGuid,
  });
  expect(quiet.ops).toEqual([]);
  return { m, text, places: after, base: plan.base as Base };
}

export const FILE = [
  "# my links",
  "[bookmarks.work]",
  '"docs/Guide" = "https://vimma.dev/docs"  # the guide',
  '"docs/Source" = "https://searchfox.org/"',
  "",
  "# daily",
  '"Calendar" = "https://calendar.example.com/"',
  '"Mail" = "https://mail.example.com/"',
  "",
].join("\n");
