// bookmarks.toml, the read-only mirror (docs/specs/bookmarks-file.md, Delivery slice 1): parse,
// validate, the model, the base and the plan that brings Places to the file.
import { describe, expect, test } from "vitest";
import {
  BOOKMARKS_FILE,
  MAX_BOOKMARKS_FILE_BYTES,
  formatBase,
  formatBookmarksFileError,
  inlineBookmarkTables,
  parseBase,
  parseBookmarksFile,
  planMirror,
  readBookmarks,
  tooManyRemoved,
} from "../src/config/bookmarks-file.ts";
import { parseConfig } from "../src/config/config.ts";
import { readImports } from "../src/config/imports.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";
import { Store, applyPlan, load, plan as metaPlan } from "./bookmarks-meta-fixtures.ts";
import { places as emptyPlaces } from "./bookmarks-merge-fixtures.ts";
// Linear-time checks, not benches: the quadratic code they guard against took minutes or ran out
// of memory, so a loaded machine has a wide margin.
import { budget } from "./budget.ts";
import { visits } from "./visits.ts";

type Item = {
  guid?: string;
  typeCode?: number;
  title?: string;
  uri?: string;
  children?: Item[];
};
type FileItem =
  | { kind: "folder"; title: string; line: number; children: FileItem[] }
  | { kind: "bookmark"; title: string; url: string; line: number };
type Op = Record<string, unknown> & { op: string };

const BM = 1;
const FOLDER = 2;
const SEP = 3;

/** A file's tables, failing the test on errors. */
function tablesOf(text: string) {
  const r = parseBookmarksFile(text);
  expect(r.errors).toEqual([]);
  return r.tables;
}

/** The shape of a table's items: folders as `name/` with their children, bookmarks as `title url`. */
function shape(items: readonly FileItem[]): unknown[] {
  return items.map((i) =>
    i.kind === "folder" ? { [`${i.title}/`]: shape(i.children) } : `${i.title} ${i.url}`,
  );
}

const errorsOf = (text: string) => parseBookmarksFile(text).errors;

let guidCounter = 0;
const makeGuid = () => `gen${String(++guidCounter).padStart(9, "0")}`;

const bm = (guid: string, title: string, uri: string): Item => ({
  guid,
  typeCode: BM,
  title,
  uri,
});
const folder = (guid: string, title: string, children: Item[] = []): Item => ({
  guid,
  typeCode: FOLDER,
  title,
  children,
});
const sep = (guid: string): Item => ({ guid, typeCode: SEP });

/** Places as promiseBookmarksTree("") gives it, with `toolbar` and `menu` filled in. */
function places({ toolbar = [], menu = [] }: { toolbar?: Item[]; menu?: Item[] } = {}): Item {
  return {
    guid: "root________",
    typeCode: FOLDER,
    title: "",
    children: [
      folder(PLACES_ROOTS.menu, "menu", menu),
      folder(PLACES_ROOTS.toolbar, "toolbar", toolbar),
      folder(PLACES_ROOTS.unfiled, "unfiled", []),
      folder(PLACES_ROOTS.mobile, "mobile", []),
    ],
  };
}

/** Every node with its parent. */
function index(tree: Item) {
  const map = new Map<string, { node: Item; parent: Item | null }>();
  const walk = (n: Item, parent: Item | null) => {
    map.set(n.guid as string, { node: n, parent });
    for (const c of n.children ?? []) walk(c, n);
  };
  walk(tree, null);
  return map;
}

/**
 * Applies a plan's operations to a copy of `tree`, as BookmarksFile applies them to Places:
 * inserts and moves append (DEFAULT_INDEX), reorder lists children first and appends the rest.
 */
function applyOps(tree: Item, ops: readonly Op[]): Item {
  const root = structuredClone(tree);
  for (const op of ops) {
    const at = index(root);
    if (op.op === "insert") {
      const parent = at.get(op.parentGuid as string)?.node;
      if (!parent) throw new Error(`insert into missing ${String(op.parentGuid)}`);
      const node: Item =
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
      const listed = (op.guids as string[]).map((g) => kids.find((k) => k.guid === g));
      if (listed.some((k) => !k)) throw new Error("reorder names a child that is not there");
      parent.children = [
        ...(listed as Item[]),
        ...kids.filter((k) => !(op.guids as string[]).includes(k.guid as string)),
      ];
    } else throw new Error(`unknown op ${op.op}`);
  }
  return root;
}

const toolbarOf = (tree: Item) =>
  (tree.children ?? []).find((c) => c.guid === PLACES_ROOTS.toolbar) as Item;

/** A folder's contents as titles and urls, separators as `---`. */
function contents(node: Item | undefined): unknown[] {
  return (node?.children ?? []).map((c) =>
    c.typeCode === SEP
      ? "---"
      : c.typeCode === FOLDER
        ? { [`${c.title}/`]: contents(c) }
        : `${c.title} ${c.uri}`,
  );
}

/** The top-level toolbar folder titled `name`. */
const topFolder = (tree: Item, name: string) =>
  (toolbarOf(tree).children ?? []).find((c) => c.typeCode === FOLDER && c.title === name);

type PlanInput = Parameters<typeof planMirror>[0];

/** planMirror with the usual defaults. */
function plan(input: Partial<PlanInput> & Pick<PlanInput, "tables" | "places">) {
  return planMirror({
    base: null,
    workspaces: [],
    bookmarklets: "none",
    approved: null,
    makeGuid,
    ...input,
  });
}

/** Plans and applies; the next plan over the result must be empty (the loop guard, D5). */
function mirror(input: Partial<PlanInput> & Pick<PlanInput, "tables" | "places">) {
  const p = plan(input);
  expect(p.ask).toBeNull();
  const after = applyOps(input.places, p.ops as Op[]);
  const again = plan({ ...input, places: after, base: p.base, approved: null });
  expect(again.ops).toEqual([]);
  expect(again.ask).toBeNull();
  return { plan: p, places: after };
}

describe("bookmarks.toml: parse and validate", () => {
  test("parses tables into ordered models, integer-like titles keep their line order", () => {
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"docs/Vimma guide" = "https://vimma.dev/docs"',
        '"2024" = "https://example.com/2024"',
        '"Calendar" = "https://calendar.example.com/"',
        '"10" = "https://example.com/10"',
        '"archive/" = ""',
        "",
        '[bookmarks."my shop"]',
        '"Cart" = "https://shop.example/cart"',
      ].join("\n"),
    );
    expect(tables.map((t) => [t.name, t.line])).toEqual([
      ["work", 1],
      ["my shop", 8],
    ]);
    expect(shape(tables[0]!.children)).toEqual([
      { "docs/": ["Vimma guide https://vimma.dev/docs"] },
      "2024 https://example.com/2024",
      "Calendar https://calendar.example.com/",
      "10 https://example.com/10",
      { "archive/": [] },
    ]);
    expect(tables[0]!.children.map((c) => c.line)).toEqual([2, 3, 4, 5, 6]);
    expect(BOOKMARKS_FILE).toBe("bookmarks.toml");
  });

  test("reads paths with quick add's rules: escapes, trimming, empty segments dropped", () => {
    const [t] = tablesOf(
      [
        "[bookmarks.w]",
        '" a / b // c " = "https://example.com/1"',
        '"x\\\\/y" = "https://example.com/2"',
        '"back\\\\\\\\slash" = "https://example.com/3"',
      ].join("\n"),
    );
    expect(shape(t!.children)).toEqual([
      { "a/": [{ "b/": ["c https://example.com/1"] }] },
      "x/y https://example.com/2",
      "back\\slash https://example.com/3",
    ]);
  });

  test('a folder key needs "" and a bookmark key cannot end in /', () => {
    expect(errorsOf('[bookmarks.w]\n"docs/" = "https://example.com/"')).toEqual([
      { line: 2, message: 'a folder line ("docs/") must have the value ""' },
    ]);
    expect(errorsOf('[bookmarks.w]\n"Guide" = ""')).toEqual([
      { line: 2, message: 'a bookmark line ("Guide") needs a URL; a folder line ends in /' },
    ]);
    expect(errorsOf('[bookmarks.w]\n" / " = ""')).toEqual([{ line: 2, message: "empty path" }]);
    expect(errorsOf('[bookmarks.w]\n"" = "https://example.com/"')).toEqual([
      { line: 2, message: "empty path" },
    ]);
  });

  test("refuses data: URLs, relative URLs, non-string values, inline tables and nested tables at their line", () => {
    const text = [
      "[bookmarks.w]",
      '"a" = "data:text/html,<script>1</script>"',
      '"b" = "/relative"',
      '"c" = 3',
      '"d" = ["https://example.com/"]',
      '"e" = { url = "https://example.com/" }',
      `"f" = "https://example.com/${"x".repeat(65_536)}"`,
      "",
      "[bookmarks.w.nested]",
      '"g" = "https://example.com/"',
    ].join("\n");
    expect(errorsOf(text)).toEqual([
      { line: 2, message: "data: URLs are never added to bookmarks" },
      { line: 3, message: 'not an absolute URL: "/relative"' },
      { line: 4, message: "expected a URL string, got an integer" },
      { line: 5, message: "expected a URL string, got an array" },
      { line: 6, message: "expected a URL string, got a table" },
      { line: 7, message: "URL longer than 65536 characters" },
      { line: 9, message: "expected a URL string, got a table" },
    ]);
    // DATA: in any case, and a data: URL behind spaces, is still data:.
    expect(errorsOf('[bookmarks.w]\n"a" = " DATA:text/plain,x"')).toEqual([
      { line: 2, message: "data: URLs are never added to bookmarks" },
    ]);
  });

  test("refuses two keys that read as the same path", () => {
    expect(
      errorsOf(
        [
          "[bookmarks.w]",
          '"docs/Guide" = "https://example.com/1"',
          '" docs / Guide " = "https://example.com/2"',
          '"docs//Guide" = "https://example.com/3"',
          '"docs/" = ""',
          '"docs /" = ""',
        ].join("\n"),
      ),
    ).toEqual([
      { line: 3, message: 'same path as line 2: "docs/Guide"' },
      { line: 4, message: 'same path as line 2: "docs/Guide"' },
      { line: 6, message: 'same path as line 5: "docs/"' },
    ]);
    // A folder and a bookmark of one name are two items, as in Places.
    expect(errorsOf('[bookmarks.w]\n"docs/" = ""\n"docs" = "https://example.com/"')).toEqual([]);
  });

  test("refuses a file over 4 MiB without parsing it", () => {
    const big = `[bookmarks.w]\n"a" = "https://example.com/"\n#${"x".repeat(MAX_BOOKMARKS_FILE_BYTES)}`;
    expect(errorsOf(big)).toEqual([{ line: 0, message: "larger than 4 MiB; not read" }]);
    // Bytes, not characters: 1.5 Mi three-byte characters are 4.5 MiB.
    expect(errorsOf(`#${"€".repeat(1_572_864)}`)).toEqual([
      { line: 0, message: "larger than 4 MiB; not read" },
    ]);
    expect(errorsOf(`#${"x".repeat(1000)}\n[bookmarks.w]`)).toEqual([]);
  });

  test("refuses a path segment over 4,096 characters and a table name that is not a workspace name", () => {
    const long = "t".repeat(4097);
    expect(errorsOf(`[bookmarks.w]\n"${long}" = "https://example.com/"`)).toEqual([
      { line: 2, message: "a name longer than 4096 characters" },
    ]);
    expect(errorsOf(`[bookmarks.w]\n"${"t".repeat(4096)}" = "https://example.com/"`)).toEqual([]);
    expect(errorsOf(`[bookmarks."${"n".repeat(33)}"]\n"a" = "https://example.com/"`)).toEqual([
      { line: 1, message: "workspace name must be 1 to 32 characters" },
    ]);
    expect(errorsOf('[bookmarks.""]\n"a" = "https://example.com/"')).toEqual([
      { line: 1, message: "workspace name must be 1 to 32 characters" },
    ]);
    expect(errorsOf('[bookmarks."a\\u0007b"]\n"a" = "https://example.com/"')).toEqual([
      { line: 1, message: "workspace name must not contain control characters" },
    ]);
  });

  test("refuses an inline table named root, bookmarklets or write_back, pointing at bookmarks.toml", () => {
    for (const name of ["root", "bookmarklets", "write_back"]) {
      const text = `schema = 2\n[bookmarks.${name}]\n"a" = "https://example.com/"\n`;
      const r = readBookmarks({ file: null, config: text });
      expect(r.errors).toEqual([
        {
          file: "config.toml",
          line: 2,
          message: `a workspace named "${name}" cannot have its table in config.toml: put [bookmarks.${name}] in bookmarks.toml`,
        },
      ]);
      // config.toml says the same, so the user sees why, whichever file they look at.
      const c = parseConfig(text);
      expect(c.errors.map((e) => e.message)).toContain(
        `a workspace named "${name}" cannot have its table in config.toml: put [bookmarks.${name}] in bookmarks.toml`,
      );
      // In bookmarks.toml it is an ordinary table.
      expect(errorsOf(`[bookmarks.${name}]\n"a" = "https://example.com/"`)).toEqual([]);
    }
  });

  test("titles __proto__ and constructor are ordinary titles", () => {
    const [t] = tablesOf(
      [
        "[bookmarks.__proto__]",
        '"__proto__/constructor" = "https://example.com/1"',
        '"constructor" = "https://example.com/2"',
        '"hasOwnProperty/" = ""',
      ].join("\n"),
    );
    expect(t!.name).toBe("__proto__");
    expect(shape(t!.children)).toEqual([
      { "__proto__/": ["constructor https://example.com/1"] },
      "constructor https://example.com/2",
      { "hasOwnProperty/": [] },
    ]);
    expect(({} as Record<string, unknown>).constructor).toBe(Object);
  });

  test("urls compare by href: a missing trailing slash is no change", () => {
    const [t] = tablesOf('[bookmarks.w]\n"S" = "https://searchfox.org"');
    expect(shape(t!.children)).toEqual(["S https://searchfox.org/"]);
    const tables = tablesOf('[bookmarks.w]\n"S" = "https://searchfox.org"');
    const tree = places({
      toolbar: [folder("wfolder00001", "w", [bm("bmsearchfox1", "S", "https://searchfox.org/")])],
    });
    const p = plan({ tables, places: tree });
    expect(p.ops).toEqual([]);
    expect(p.base.tables[0]!.entries).toEqual([
      { path: ["S"], kind: "bookmark", url: "https://searchfox.org/", guid: "bmsearchfox1" },
    ]);
  });

  test("folder names match exactly; Docs and docs are two folders", () => {
    const [t] = tablesOf(
      [
        "[bookmarks.w]",
        '"Docs/a" = "https://example.com/1"',
        '"docs/b" = "https://example.com/2"',
      ].join("\n"),
    );
    expect(shape(t!.children)).toEqual([
      { "Docs/": ["a https://example.com/1"] },
      { "docs/": ["b https://example.com/2"] },
    ]);
  });

  test("refuses keys other than [bookmarks.<name>] tables in bookmarks.toml", () => {
    expect(
      errorsOf(
        [
          'title = "x"',
          "[keys]",
          'prefix = "C-a"',
          "[bookmarks]",
          'write_back = "all"',
          'bookmarklets = "user"',
          "[bookmarks.w]",
          '"a" = "https://example.com/"',
        ].join("\n"),
      ),
    ).toEqual([
      { line: 1, message: 'only [bookmarks.<workspace>] tables belong here, not "title"' },
      { line: 2, message: 'only [bookmarks.<workspace>] tables belong here, not "keys"' },
      {
        line: 5,
        message: "bookmarks.write_back is a setting: it is read only from config.toml",
      },
      {
        line: 6,
        message: "bookmarks.bookmarklets is a setting: it is read only from config.toml",
      },
    ]);
    expect(errorsOf("bookmarks = 3")).toEqual([
      { line: 1, message: "expected [bookmarks.<workspace>] tables, got an integer" },
    ]);
    expect(errorsOf("[bookmarks.w")[0]).toMatchObject({ line: 1 });
    expect(errorsOf("")).toEqual([]);
  });

  test("errors read as bookmarks.toml:<line>: <message>", () => {
    expect(formatBookmarksFileError({ file: "bookmarks.toml", line: 4, message: "m" })).toBe(
      "bookmarks.toml:4: m",
    );
    expect(formatBookmarksFileError({ file: "bookmarks.toml", line: 0, message: "m" })).toBe(
      "bookmarks.toml: m",
    );
  });

  test("inline tables in config.toml are ignored with a warning when bookmarks.toml exists", () => {
    const config = [
      "schema = 2",
      "[bookmarks]",
      'root = "workspace"',
      "",
      "[bookmarks.work]",
      '"a" = "https://example.com/a"',
      "[bookmarks.home]",
      '"b" = "https://example.com/b"',
    ].join("\n");
    const file = '[bookmarks.work]\n"c" = "https://example.com/c"';
    const both = readBookmarks({ file, config });
    expect(both.from).toBe("bookmarks.toml");
    expect(both.errors).toEqual([]);
    expect(both.warnings).toEqual([
      {
        file: "config.toml",
        line: 5,
        message: "bookmarks.work ignored: bookmarks.toml is the bookmarks file",
      },
      {
        file: "config.toml",
        line: 7,
        message: "bookmarks.home ignored: bookmarks.toml is the bookmarks file",
      },
    ]);
    expect(both.tables.map((t) => t.name)).toEqual(["work"]);

    const inline = readBookmarks({ file: null, config });
    expect(inline.from).toBe("config.toml");
    expect(inline.warnings).toEqual([]);
    expect(inline.tables.map((t) => [t.name, t.line])).toEqual([
      ["work", 5],
      ["home", 7],
    ]);
    // Errors in an inline table name config.toml's line.
    const bad = readBookmarks({ file: null, config: `${config}\n"c" = "data:,x"` });
    expect(bad.errors).toEqual([
      { file: "config.toml", line: 9, message: "data: URLs are never added to bookmarks" },
    ]);
    // config.toml's own settings are not bookmarks; neither are other tables.
    expect(readBookmarks({ file: null, config: 'schema = 2\n[bookmarks]\nroot = "all"' })).toEqual({
      from: null,
      tables: [],
      errors: [],
      warnings: [],
    });
    expect(readBookmarks({ file: null, config: null }).from).toBeNull();
    // An empty bookmarks.toml is still the bookmarks file, with no tables.
    expect(readBookmarks({ file: "", config }).from).toBe("bookmarks.toml");
    expect(inlineBookmarkTables(config)).toEqual([
      { name: "work", line: 5 },
      { name: "home", line: 7 },
    ]);
    expect(inlineBookmarkTables("[bookmarks")).toEqual([]);
  });

  test("config.toml accepts inline [bookmarks.<name>] tables beside its settings", () => {
    const c = parseConfig(
      'schema = 2\n[bookmarks]\nroot = "all"\n[bookmarks.work]\n"a" = "https://example.com/"\n',
    );
    expect(c.errors).toEqual([]);
    expect(c.config?.bookmarks.root).toBe("all");
  });
});

describe("bookmarks.toml: the mirror's plan", () => {
  const W = "wfolder00001";
  const work = (children: Item[]) => places({ toolbar: [folder(W, "work", children)] });

  test("table to folder resolution: base guid, linked workspace, name at the toolbar's top, new", () => {
    const tables = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const elsewhere = places({
      menu: [folder("moved0000001", "renamed", [bm("bma000000001", "a", "https://example.com/a")])],
      toolbar: [folder("byname000001", "work", []), folder("linked000001", "linked", [])],
    });
    const base = {
      version: 1,
      source: "bookmarks.toml",
      tables: [
        {
          name: "work",
          folder: "moved0000001",
          entries: [
            { path: ["a"], kind: "bookmark", url: "https://example.com/a", guid: "bma000000001" },
          ],
        },
      ],
    } as const;
    // The base's folder, wherever it is now, while it is the workspace's linked folder: moved
    // back to the toolbar and renamed back.
    const p1 = plan({
      tables,
      places: elsewhere,
      base: structuredClone(base) as never,
      workspaces: [{ name: "work", folder: "moved0000001" }],
    });
    expect(p1.base.tables[0]!.folder).toBe("moved0000001");
    expect(p1.ops).toContainEqual({
      op: "update",
      guid: "moved0000001",
      title: "work",
      parentGuid: PLACES_ROOTS.toolbar,
    });
    // Without a base: the workspace's linked folder at the toolbar's top.
    const p2 = plan({
      tables,
      places: elsewhere,
      workspaces: [{ name: "work", folder: "linked000001" }],
    });
    expect(p2.base.tables[0]!.folder).toBe("linked000001");
    expect(p2.ops).toContainEqual({ op: "update", guid: "linked000001", title: "work" });
    // Else the first toolbar folder of its name.
    const p3 = plan({ tables, places: elsewhere });
    expect(p3.base.tables[0]!.folder).toBe("byname000001");
    // Else a new folder at the end of the toolbar.
    const p4 = plan({ tables, places: places() });
    expect(p4.ops[0]).toMatchObject({
      op: "insert",
      kind: "folder",
      title: "work",
      parentGuid: PLACES_ROOTS.toolbar,
    });
    expect(p4.links).toEqual([{ name: "work", folder: p4.base.tables[0]!.folder }]);
  });

  test("a file is mirrored into the folder in file order", () => {
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"docs/Vimma guide" = "https://vimma.dev/docs"',
        '"Calendar" = "https://calendar.example.com/"',
        '"docs/Firefox source" = "https://searchfox.org/"',
        '"archive/" = ""',
      ].join("\n"),
    );
    const { places: after } = mirror({ tables, places: places() });
    expect(contents(topFolder(after, "work"))).toEqual([
      {
        "docs/": ["Vimma guide https://vimma.dev/docs", "Firefox source https://searchfox.org/"],
      },
      "Calendar https://calendar.example.com/",
      { "archive/": [] },
    ]);
  });

  test("diff: an addition on one side is not a deletion on the other (three-way)", () => {
    const v1 = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const first = mirror({ tables: v1, places: work([]) });
    const v2 = tablesOf(
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"',
    );
    const p = plan({ tables: v2, places: first.places, base: first.plan.base });
    expect(p.ops.filter((o) => o.op === "remove")).toEqual([]);
    expect(p.removed).toEqual([]);
    expect(contents(topFolder(applyOps(first.places, p.ops as Op[]), "work"))).toEqual([
      "a https://example.com/a",
      "b https://example.com/b",
    ]);
    // An outside addition in Places is put back (read-only mirror): removed, and never counted as
    // a deletion from the file.
    const outside = structuredClone(first.places);
    topFolder(outside, "work")!.children!.push(bm("outside00001", "x", "https://example.com/x"));
    const q = plan({ tables: v1, places: outside, base: first.plan.base });
    expect(q.ops).toEqual([{ op: "remove", guid: "outside00001" }]);
    expect(q.removed).toEqual([{ table: "work", count: 1, cause: "outside" }]);
    expect(q.ask).toBeNull();
  });

  test("diff: same path, new URL keeps the guid; same URL, new path keeps the guid", () => {
    const v1 = tablesOf(
      '[bookmarks.work]\n"a" = "https://example.com/a"\n"b" = "https://example.com/b"',
    );
    const first = mirror({ tables: v1, places: work([]) });
    const guidOf = (path: string) =>
      first.plan.base.tables[0]!.entries.find((e) => e.path.join("/") === path)!.guid;
    const v2 = tablesOf(
      '[bookmarks.work]\n"a" = "https://example.com/a2"\n"docs/b2" = "https://example.com/b"',
    );
    const p = plan({ tables: v2, places: first.places, base: first.plan.base });
    expect(
      p.ops.filter((o) => o.op === "remove" || (o.op === "insert" && o.kind === "bookmark")),
    ).toEqual([]);
    expect(p.ops).toContainEqual({
      op: "update",
      guid: guidOf("a"),
      url: "https://example.com/a2",
    });
    const docs = p.base.tables[0]!.entries.find((e) => e.path.join("/") === "docs")!.guid;
    expect(p.ops).toContainEqual({
      op: "update",
      guid: guidOf("b"),
      title: "b2",
      parentGuid: docs,
    });
    expect(p.base.tables[0]!.entries.find((e) => e.path.join("/") === "docs/b2")!.guid).toBe(
      guidOf("b"),
    );
  });

  test("diff: path and URL both changed is a removal and an addition", () => {
    const v1 = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const first = mirror({ tables: v1, places: work([]) });
    const old = first.plan.base.tables[0]!.entries[0]!.guid;
    const v2 = tablesOf('[bookmarks.work]\n"z" = "https://example.com/z"');
    const p = plan({ tables: v2, places: first.places, base: first.plan.base });
    expect(p.ops).toContainEqual({ op: "remove", guid: old });
    expect(p.ops).toContainEqual(
      expect.objectContaining({ op: "insert", kind: "bookmark", title: "z" }),
    );
    expect(p.removed).toEqual([{ table: "work", count: 1, cause: "file" }]);
  });

  test("diff: the reorder list keeps separators after the bookmark they followed", () => {
    const tree = work([
      bm("bma000000001", "a", "https://example.com/a"),
      sep("sep000000001"),
      bm("bmb000000001", "b", "https://example.com/b"),
      bm("bmc000000001", "c", "https://example.com/c"),
    ]);
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"c" = "https://example.com/c"',
        '"a" = "https://example.com/a"',
        '"b" = "https://example.com/b"',
      ].join("\n"),
    );
    const { plan: p, places: after } = mirror({ tables, places: tree });
    expect(p.ops).toEqual([
      {
        op: "reorder",
        parentGuid: W,
        guids: ["bmc000000001", "bma000000001", "sep000000001", "bmb000000001"],
      },
    ]);
    expect(contents(topFolder(after, "work"))).toEqual([
      "c https://example.com/c",
      "a https://example.com/a",
      "---",
      "b https://example.com/b",
    ]);
    // A separator at the top stays at the top.
    const top = work([sep("sep000000002"), bm("bma000000001", "a", "https://example.com/a")]);
    const two = tablesOf(
      '[bookmarks.work]\n"b" = "https://example.com/b"\n"a" = "https://example.com/a"',
    );
    const r = mirror({ tables: two, places: top });
    expect(contents(topFolder(r.places, "work"))).toEqual([
      "---",
      "b https://example.com/b",
      "a https://example.com/a",
    ]);
  });

  test("diff: two folders of one title in one parent become title and title (2)", () => {
    const tree = work([
      folder("docs00000001", "docs", [bm("bma000000001", "a", "https://example.com/a")]),
      folder("docs00000002", "docs", [bm("bmb000000001", "b", "https://example.com/b")]),
      bm("dupa00000001", "Guide", "https://example.com/g1"),
      bm("dupa00000002", "Guide", "https://example.com/g2"),
    ]);
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"docs/a" = "https://example.com/a"',
        '"docs (2)/b" = "https://example.com/b"',
        '"Guide" = "https://example.com/g1"',
        '"Guide (2)" = "https://example.com/g2"',
      ].join("\n"),
    );
    const { plan: p } = mirror({ tables, places: tree, approved: 1000 });
    // The second of each is read as `title (2)`, matches its line, and is renamed to it.
    expect(p.ops).toContainEqual({ op: "update", guid: "docs00000002", title: "docs (2)" });
    expect(p.ops).toContainEqual({ op: "update", guid: "dupa00000002", title: "Guide (2)" });
    expect(p.ops.filter((o) => o.op === "remove" || o.op === "insert")).toEqual([]);
  });

  test("diff: a renamed, moved or deleted mirrored folder per write_back", () => {
    const tables = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const first = mirror({ tables, places: places() });
    const f = first.plan.base.tables[0]!.folder;
    // Renamed in the Library: the name is put back.
    const renamed = structuredClone(first.places);
    topFolder(renamed, "work")!.title = "job";
    expect(plan({ tables, places: renamed, base: first.plan.base }).ops).toEqual([
      { op: "update", guid: f, title: "work" },
    ]);
    // Moved elsewhere: moved back to the toolbar's top.
    const moved = structuredClone(first.places);
    const node = topFolder(moved, "work")!;
    toolbarOf(moved).children = [];
    moved.children![0]!.children!.push(node);
    expect(
      plan({
        tables,
        places: moved,
        base: first.plan.base,
        workspaces: [{ name: "work", folder: f }],
      }).ops,
    ).toEqual([{ op: "update", guid: f, parentGuid: PLACES_ROOTS.toolbar }]);
    // Deleted: made again from the file, with nothing to ask.
    const gone = plan({ tables, places: places(), base: first.plan.base });
    expect(gone.ask).toBeNull();
    expect(applyOps(places(), gone.ops as Op[])).toSatisfy(
      (t: Item) => contents(topFolder(t, "work")).join() === "a https://example.com/a",
    );
  });

  test("diff: both sides changed one bookmark, the file wins", () => {
    const v1 = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const first = mirror({ tables: v1, places: work([]) });
    const changed = structuredClone(first.places);
    topFolder(changed, "work")!.children![0]!.uri = "https://example.com/places";
    topFolder(changed, "work")!.children![0]!.title = "renamed";
    const v2 = tablesOf('[bookmarks.work]\n"a" = "https://example.com/file"');
    const p = plan({ tables: v2, places: changed, base: first.plan.base });
    expect(p.ops).toEqual([
      {
        op: "update",
        guid: first.plan.base.tables[0]!.entries[0]!.guid,
        title: "a",
        url: "https://example.com/file",
      },
    ]);
  });

  test("diff: equal sides produce no operations", () => {
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"docs/Guide" = "https://example.com/g"',
        '"x" = "https://example.com/x"',
        '"empty/" = ""',
      ].join("\n"),
    );
    const { plan: p, places: after } = mirror({ tables, places: places() });
    expect(p.ops.length).toBeGreaterThan(0);
    // Titles are compared trimmed and cut to Places' limit; a Places title with outer spaces is
    // no change.
    const spaced = structuredClone(after);
    topFolder(spaced, "work")!.children![1]!.title = "  x ";
    expect(plan({ tables, places: spaced, base: p.base }).ops).toEqual([]);
    // Without a base, a folder that already holds exactly the file needs nothing either.
    expect(plan({ tables, places: after }).ops).toEqual([]);
  });

  test("diff: a folder sits at its first line; interleaved lines keep folder contents together", () => {
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"b" = "https://example.com/b"',
        '"docs/x" = "https://example.com/x"',
        '"c" = "https://example.com/c"',
        '"docs/y" = "https://example.com/y"',
      ].join("\n"),
    );
    const { places: after } = mirror({ tables, places: places() });
    expect(contents(topFolder(after, "work"))).toEqual([
      "b https://example.com/b",
      { "docs/": ["x https://example.com/x", "y https://example.com/y"] },
      "c https://example.com/c",
    ]);
  });

  test("diff: separators, tags and keywords are never in the operations", () => {
    const tree = work([
      sep("sep000000001"),
      folder("docs00000001", "docs", [sep("sep000000002")]),
      sep("sep000000003"),
    ]);
    const tables = tablesOf('[bookmarks.work]\n"docs/" = ""');
    // Already in order: nothing at all, separators and all.
    expect(plan({ tables, places: tree }).ops).toEqual([]);
    // A file that adds and removes around them: separators appear only in a reorder's list,
    // never as an insert, a move or a removal.
    const more = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const ops = plan({ tables: more, places: tree, approved: 1000 }).ops as Op[];
    expect(ops.length).toBeGreaterThan(0);
    for (const o of ops.filter((x) => x.op !== "reorder")) {
      expect(String(o.guid)).not.toMatch(/^sep/);
    }
  });

  test("diff: counts deletions against the large-deletion limits (20, half of at least 5)", () => {
    expect(tooManyRemoved([{ removed: 21, had: 100 }])).toBe(true);
    expect(tooManyRemoved([{ removed: 20, had: 100 }])).toBe(false);
    expect(
      tooManyRemoved([
        { removed: 10, had: 100 },
        { removed: 11, had: 100 },
      ]),
    ).toBe(true);
    expect(tooManyRemoved([{ removed: 3, had: 5 }])).toBe(true);
    expect(tooManyRemoved([{ removed: 2, had: 5 }])).toBe(false);
    expect(tooManyRemoved([{ removed: 3, had: 4 }])).toBe(false);
    expect(tooManyRemoved([{ removed: 4, had: 4 }])).toBe(false);

    const lines = (n: number) =>
      Array.from({ length: n }, (_, i) => `"b${i}" = "https://example.com/${i}"`).join("\n");
    const v1 = tablesOf(`[bookmarks.work]\n${lines(30)}\n[bookmarks.docs]\n${lines(6)}`);
    const first = mirror({ tables: v1, places: places() });
    // An emptied file: 36 deletions over two tables, asked first; nothing applies.
    const emptied = plan({ tables: [], places: first.places, base: first.plan.base });
    expect(emptied.ask).toBe(
      'bookmarks.toml removes 36 bookmarks from "work", "docs": delete them? y/N',
    );
    expect(emptied.ops).toEqual([]);
    expect(emptied.base).toEqual(first.plan.base);
    // After a y, the same plan applies: the bookmarks go, the folders stay.
    const yes = plan({ tables: [], places: first.places, base: first.plan.base, approved: 1000 });
    expect(yes.ask).toBeNull();
    expect(yes.removed).toEqual([
      { table: "work", count: 30, cause: "file" },
      { table: "docs", count: 6, cause: "file" },
    ]);
    const after = applyOps(first.places, yes.ops as Op[]);
    expect(contents(topFolder(after, "work"))).toEqual([]);
    expect(yes.base.tables).toEqual([]);
    // Four of six from one table: more than half, asked; three of six is half, not more.
    const v2 = tablesOf(`[bookmarks.work]\n${lines(30)}\n[bookmarks.docs]\n${lines(2)}`);
    expect(plan({ tables: v2, places: first.places, base: first.plan.base }).ask).toBe(
      'bookmarks.toml removes 4 bookmarks from "docs": delete them? y/N',
    );
    const half = tablesOf(`[bookmarks.work]\n${lines(30)}\n[bookmarks.docs]\n${lines(3)}`);
    expect(plan({ tables: half, places: first.places, base: first.plan.base }).ask).toBeNull();
    // Two of six: said, not asked.
    const v3 = tablesOf(`[bookmarks.work]\n${lines(30)}\n[bookmarks.docs]\n${lines(4)}`);
    const small = plan({ tables: v3, places: first.places, base: first.plan.base });
    expect(small.ask).toBeNull();
    expect(small.removed).toEqual([{ table: "docs", count: 2, cause: "file" }]);
  });

  test("adoption: a folder's bookmarks the table lacks are deleted only after a question", () => {
    const tree = work([
      bm("bma000000001", "a", "https://example.com/a"),
      bm("bmx000000001", "x", "https://example.com/x"),
      folder("old000000001", "old", [bm("bmy000000001", "y", "https://example.com/y")]),
    ]);
    const tables = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const p = plan({ tables, places: tree });
    expect(p.ask).toBe(
      'bookmarks.toml takes over "work": delete its 2 bookmarks the file lacks? y/N',
    );
    expect(p.ops).toEqual([]);
    const yes = plan({ tables, places: tree, approved: 1000 });
    expect(yes.ops).toEqual([
      { op: "remove", guid: "bmx000000001" },
      { op: "remove", guid: "old000000001" },
    ]);
    expect(yes.removed).toEqual([{ table: "work", count: 2, cause: "adopt" }]);
    // A yes approves that many removals and no more: one more than asked asks again.
    expect(plan({ tables, places: tree, approved: 2 }).ask).toBeNull();
    expect(plan({ tables, places: tree, approved: 1 }).ask).toBe(
      'bookmarks.toml takes over "work": delete its 2 bookmarks the file lacks? y/N',
    );
    // Nothing the file lacks: nothing to ask.
    expect(
      plan({ tables, places: work([bm("bma000000001", "a", "https://example.com/a")]) }).ask,
    ).toBeNull();
  });

  test('javascript: lines are skipped below bookmarklets = "user", and those already in Places are kept', () => {
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"run" = "javascript:alert(1)"',
        '"mine" = "javascript:void(2)"',
        '"page" = "https://example.com/"',
      ].join("\n"),
    );
    const tree = work([bm("bmmine000001", "mine", "javascript:void(1)")]);
    const none = plan({ tables, places: tree, approved: 1000 });
    expect(none.skipped).toEqual([
      { table: "work", line: 2 },
      { table: "work", line: 3 },
    ]);
    const after = applyOps(tree, none.ops as Op[]);
    // Not added, and the user's own bookmarklet is neither changed nor removed.
    expect(contents(topFolder(after, "work"))).toEqual([
      "mine javascript:void(1)",
      "page https://example.com/",
    ]);
    expect(plan({ tables, places: after, base: none.base }).ops).toEqual([]);
    // Once allowed, they reach Places.
    const user = plan({ tables, places: after, base: none.base, bookmarklets: "user" });
    expect(user.skipped).toEqual([]);
    expect(contents(topFolder(applyOps(after, user.ops as Op[]), "work"))).toEqual([
      "run javascript:alert(1)",
      "mine javascript:void(2)",
      "page https://example.com/",
    ]);
  });

  test("a folder holding a kept bookmarklet is still the file's folder, never made twice", () => {
    const tables = tablesOf('[bookmarks.work]\n"tools/page" = "https://example.com/"');
    const tree = work([
      folder("tools0000001", "tools", [bm("bmmine000001", "mine", "javascript:void(1)")]),
    ]);
    const p = plan({ tables, places: tree, approved: 1000 });
    const after = applyOps(tree, p.ops as Op[]);
    expect(contents(topFolder(after, "work"))).toEqual([
      { "tools/": ["mine javascript:void(1)", "page https://example.com/"] },
    ]);
    expect(p.base.tables[0]?.entries.find((e) => e.kind === "folder")?.guid).toBe("tools0000001");
    // A file without the folder leaves it, with the bookmarklet, where it is.
    const gone = plan({
      tables: tablesOf("[bookmarks.work]\n"),
      places: after,
      base: p.base,
      approved: 1000,
    });
    expect(contents(topFolder(applyOps(after, gone.ops as Op[]), "work"))).toEqual([
      { "tools/": ["mine javascript:void(1)"] },
    ]);
  });

  test("a folder holding a kept bookmarklet is matched by its line, not made again", () => {
    // An exported file of a folder of bookmarklets: under "none" they stay out of Places' side
    // of the plan, and the folder above them is neither made twice nor changed.
    const tables = tablesOf(
      [
        "[bookmarks.work]",
        '"tools/run" = "javascript:void(1)"',
        '"tools/page" = "https://e.example/"',
      ].join("\n"),
    );
    const tree = work([
      folder("tools0000001", "tools", [
        bm("tools0000002", "run", "javascript:void(1)"),
        bm("tools0000003", "page", "https://e.example/"),
      ]),
    ]);
    const p = plan({ tables, places: tree });
    expect(p.ops.filter((o) => o.op === "insert")).toEqual([]);
    expect(p.ops.filter((o) => o.op === "update" && o.guid === "tools0000001")).toEqual([]);
    expect(p.ask).toBe(null);
  });

  test("bookmarks outside the mirrored folders are never in the operations", () => {
    const tree = places({
      menu: [bm("menu00000001", "m", "https://example.com/m")],
      toolbar: [
        bm("loose0000001", "loose", "https://example.com/l"),
        folder("home00000001", "home", [bm("home00000002", "h", "https://example.com/h")]),
        folder(W, "work", []),
      ],
    });
    const tables = tablesOf('[bookmarks.work]\n"a" = "https://example.com/a"');
    const p = plan({ tables, places: tree });
    const touched = new Set(
      p.ops.map((o) => (o.op === "insert" || o.op === "reorder" ? o.parentGuid : o.guid)),
    );
    expect([...touched]).toEqual([W]);
  });
});

describe("bookmarks.toml: the base", () => {
  test("round-trips, and anything malformed is no base", () => {
    const base = {
      version: 1,
      source: "bookmarks.toml",
      tables: [
        {
          name: "work",
          folder: "wfolder00001",
          entries: [
            { path: ["docs"], kind: "folder", guid: "docs00000001" },
            {
              path: ["docs", "a"],
              kind: "bookmark",
              url: "https://example.com/a",
              guid: "a00000000001",
            },
          ],
        },
      ],
    };
    expect(parseBase(formatBase(base as never))).toEqual(base);
    for (const bad of [
      "",
      "{",
      "null",
      "[]",
      '{"version":2,"source":"bookmarks.toml","hash":"","tables":[]}',
      '{"version":1,"source":"x","hash":"","tables":[]}',
      '{"version":1,"source":"bookmarks.toml","hash":"","tables":[{"name":"w","folder":3,"entries":[]}]}',
      '{"version":1,"source":"bookmarks.toml","hash":"","tables":[{"name":"w","folder":"f","entries":[{"path":[],"kind":"bookmark","guid":"g"}]}]}',
      '{"version":1,"source":"bookmarks.toml","hash":"","tables":[{"name":"w","folder":"f","entries":[{"path":["a"],"kind":"bookmark","guid":"g"}]}]}',
    ]) {
      expect(parseBase(bad)).toBeNull();
    }
    // `:bookmarks forget` lasts across a restart: the base keeps the content it was given for.
    const forgotten = { version: 1, source: "bookmarks.toml", tables: [], forgotten: "abc=" };
    expect(parseBase(formatBase(forgotten as never))).toEqual(forgotten);
    expect(
      parseBase('{"version":1,"source":"bookmarks.toml","tables":[],"forgotten":3}'),
    ).toBeNull();
    // A table name like __proto__ stays data.
    const proto = { ...base, tables: [{ ...base.tables[0], name: "__proto__" }] };
    expect(parseBase(formatBase(proto as never))?.tables[0]?.name).toBe("__proto__");
  });
});

describe("bookmarks.toml: review fixes", () => {
  const W = "wfolder00001";
  const H = "hfolder00001";
  const twoTables =
    '[bookmarks.work]\n"a" = "https://e.com/a"\n[bookmarks.home]\n"h1" = "https://e.com/h1"\n"h2" = "https://e.com/h2"';
  const twoBase = {
    tables: [
      {
        name: "work",
        folder: W,
        entries: [{ path: ["a"], kind: "bookmark", url: "https://e.com/a", guid: "bmA000000001" }],
      },
      {
        name: "home",
        folder: H,
        entries: [
          { path: ["h1"], kind: "bookmark", url: "https://e.com/h1", guid: "bmH100000001" },
          { path: ["h2"], kind: "bookmark", url: "https://e.com/h2", guid: "bmH200000001" },
        ],
      },
    ],
  } as never;
  const A = () => bm("bmA000000001", "a", "https://e.com/a");
  const H1 = () => bm("bmH100000001", "h1", "https://e.com/h1");
  const H2 = () => bm("bmH200000001", "h2", "https://e.com/h2");

  test("caps path depth at 32 and lines at 20,000", () => {
    const deep = Array.from({ length: 33 }, (_, i) => `f${i}`).join("/");
    expect(errorsOf(`[bookmarks.w]\n"${deep}" = "https://e.com/"`)).toEqual([
      { line: 2, message: "a path deeper than 32 folders" },
    ]);
    const ok = Array.from({ length: 32 }, (_, i) => `f${i}`).join("/");
    expect(errorsOf(`[bookmarks.w]\n"${ok}" = "https://e.com/"`)).toEqual([]);
    const many = Array.from({ length: 20_001 }, (_, i) => `"b${i}" = "https://e.com/"`).join("\n");
    expect(errorsOf(`[bookmarks.w]\n${many}`)).toEqual([
      { line: 0, message: "more than 20000 lines; not read" },
    ]);
  });

  test("a 4 MiB file of deep paths or of many folders reads and plans in bounded time", () => {
    // One line: a path of 4 MiB.
    const deepLine = `[bookmarks.w]\n"${"a/".repeat(2_000_000)}x" = "https://e.com/"`;
    let t0 = performance.now();
    expect(errorsOf(deepLine)[0]?.message).toBe("a path deeper than 32 folders");
    expect(performance.now() - t0).toBeLessThan(budget(10_000));
    // 19,000 lines of paths 32 folders deep, about 3.6 MB, within the 20,000 items with the 31
    // folders they share.
    const seg = (i: number) => Array.from({ length: 31 }, (_, d) => `dir${d}`).join("/") + `/f${i}`;
    const deepMany = `[bookmarks.w]\n${Array.from({ length: 19_000 }, (_, i) => `"${seg(i)}/" = ""`).join("\n")}`;
    expect(deepMany.length).toBeGreaterThan(3_500_000);
    t0 = performance.now();
    const t1 = tablesOf(deepMany);
    const p1 = plan({ tables: t1, places: places() });
    expect(p1.ops.length).toBeGreaterThan(19_000);
    expect(performance.now() - t0).toBeLessThan(budget(15_000));
    // 20,000 empty folders side by side.
    const flat = `[bookmarks.w]\n${Array.from({ length: 20_000 }, (_, i) => `"folder number ${i}/" = ""`).join("\n")}`;
    t0 = performance.now();
    const p2 = plan({ tables: tablesOf(flat), places: places() });
    expect(p2.ops.length).toBe(20_001);
    expect(performance.now() - t0).toBeLessThan(budget(10_000));
    // The budgets above decide, not the root config's 5 s timeout: under coverage in CI the three
    // steps together took just over 5 s (issue #1496).
  }, 60_000);

  test("the cap counts the folders paths make: 15,500 lines of distinct 31-folder paths are refused fast", () => {
    let text = "[bookmarks.w]\n";
    for (let i = 0; i < 15_500; i++) {
      text += `"${Array.from({ length: 31 }, (_, k) => `${i}x${k}`).join("/")}/b" = "https://x/${i}"\n`;
    }
    expect(text.length).toBeGreaterThan(4_000_000);
    const t0 = performance.now();
    expect(errorsOf(text)).toEqual([
      { line: 0, message: "more than 20000 bookmarks and folders; not read" },
    ]);
    expect(performance.now() - t0).toBeLessThan(budget(8_000));
    // Shared folders count once: 20,000 bookmarks in one folder are within the cap.
    const flat = Array.from({ length: 19_999 }, (_, i) => `"one/b${i}" = "https://e.com/"`).join(
      "\n",
    );
    expect(errorsOf(`[bookmarks.w]\n${flat}`)).toEqual([]);
  });

  test("allows only http, https, file and about, and javascript: behind the bookmarklets gate", () => {
    const bad = [
      "chrome://browser/content/browser.xhtml",
      "resource://gre/x",
      "moz-extension://abc/x",
      "view-source:https://a/",
      "view-source:javascript:alert(1)",
      "blob:https://a/x",
      "jar:file:///x!/y",
      "place:sort=8",
      "ftp://a/",
    ];
    const text = `[bookmarks.w]\n${bad.map((u, i) => `"b${i}" = ${JSON.stringify(u)}`).join("\n")}`;
    expect(errorsOf(text)).toEqual(
      bad.map((u, i) => ({
        line: i + 2,
        message: `${new URL(u).protocol} URLs are not bookmarked from the file: http, https, file, about and javascript only`,
      })),
    );
    expect(
      errorsOf(
        '[bookmarks.w]\n"a" = "https://a/"\n"b" = "http://a/"\n"c" = "file:///etc/hosts"\n"d" = "about:config"\n"e" = " JavaScript:void(0)"',
      ),
    ).toEqual([]);
  });

  test("names: controls, bidi and zero-width characters and outer spaces are refused", () => {
    for (const name of ["a\u202eb", "a\u2066b", "a\u200bb", "a\u0085b", " work", "work "]) {
      const r = errorsOf(`[bookmarks.${JSON.stringify(name)}]\n"a" = "https://e.com/"`);
      expect(r.length, JSON.stringify(name)).toBe(1);
      expect(r[0]!.line).toBe(1);
    }
    for (const title of ["a\u202eb", "a\u0007b", "a\u0085b", "a\u2069b"]) {
      const r = errorsOf(`[bookmarks.w]\n${JSON.stringify(title)} = "https://e.com/"`);
      expect(r, JSON.stringify(title)).toEqual([
        { line: 2, message: "a name with a control or bidirectional character" },
      ]);
    }
  });

  test("errors cut what they echo to 80 characters", () => {
    const long = `/${"x".repeat(500)}`;
    const [e] = errorsOf(`[bookmarks.w]\n"a" = "${long}"`);
    expect(e!.message.length).toBeLessThan(140);
    expect(e!.message).toContain("…");
  });

  test("one claimed set: a workspace folder dragged into another table's folder is moved back, not deleted", () => {
    const tree = places({
      toolbar: [folder(W, "work", [A(), folder(H, "home", [H1(), H2()])])],
    });
    const p = plan({ tables: tablesOf(twoTables), places: tree, base: twoBase });
    expect(p.ops).toEqual([{ op: "update", guid: H, parentGuid: PLACES_ROOTS.toolbar }]);
    expect(p.removed).toEqual([]);
  });

  test("one claimed set: a bookmark dragged from one table's folder into another's is moved back", () => {
    const tree = places({
      toolbar: [folder(W, "work", [A(), H1()]), folder(H, "home", [H2()])],
    });
    const p = plan({ tables: tablesOf(twoTables), places: tree, base: twoBase });
    expect(p.ops.filter((o) => o.op === "remove" || o.op === "insert")).toEqual([]);
    expect(p.ops).toContainEqual({ op: "update", guid: "bmH100000001", parentGuid: H });
    expect(p.removed).toEqual([]);
  });

  test("one claimed set: a renamed table that takes its old folder through the workspace link deletes nothing", () => {
    const tree = places({ toolbar: [folder(W, "work", [A()])] });
    const base = { tables: [(twoBase as { tables: unknown[] }).tables[0]] } as never;
    const p = plan({
      tables: tablesOf('[bookmarks.job]\n"a" = "https://e.com/a"'),
      places: tree,
      base,
      workspaces: [{ name: "job", folder: W }],
    });
    expect(p.ask).toBeNull();
    expect(p.removed).toEqual([]);
    expect(p.ops).toEqual([{ op: "update", guid: W, title: "job" }]);
  });

  test("a removed table keeps protected bookmarklets, also inside its folders", () => {
    const tree = places({
      toolbar: [
        folder(W, "work", [
          A(),
          folder("sub000000001", "tools", [
            bm("js0000000001", "run", "javascript:void(0)"),
            bm("bmB000000001", "b", "https://e.com/b"),
          ]),
        ]),
      ],
    });
    const base = {
      tables: [
        {
          name: "work",
          folder: W,
          entries: [
            { path: ["a"], kind: "bookmark", url: "https://e.com/a", guid: "bmA000000001" },
            { path: ["tools"], kind: "folder", guid: "sub000000001" },
            {
              path: ["tools", "b"],
              kind: "bookmark",
              url: "https://e.com/b",
              guid: "bmB000000001",
            },
          ],
        },
      ],
    } as never;
    const p = plan({ tables: [], places: tree, base, approved: 1000 });
    const after = applyOps(tree, p.ops as Op[]);
    expect(contents(topFolder(after, "work"))).toEqual([{ "tools/": ["run javascript:void(0)"] }]);
  });

  test("a base folder outside the toolbar's top that is not the workspace's is not trusted", () => {
    const tree = places({
      menu: [folder("menufold0001", "mine", [bm("mine00000001", "m", "https://e.com/m")])],
    });
    const base = {
      tables: [
        {
          name: "work",
          folder: "menufold0001",
          entries: [
            { path: ["m"], kind: "bookmark", url: "https://e.com/m", guid: "mine00000001" },
          ],
        },
      ],
    } as never;
    const p = plan({
      tables: tablesOf('[bookmarks.work]\n"a" = "https://e.com/a"'),
      places: tree,
      base,
    });
    const touched = (p.ops as Op[]).map((o) => (o.op === "insert" ? o.parentGuid : o.guid));
    expect(touched).not.toContain("menufold0001");
    expect(touched).not.toContain("mine00000001");
    expect(p.base.tables[0]!.folder).not.toBe("menufold0001");
  });

  test("a base guid outside every mirrored folder is never reused", () => {
    const tree = places({
      menu: [bm("bmA000000001", "a", "https://e.com/a")],
      toolbar: [folder(W, "work", [])],
    });
    const base = { tables: [(twoBase as { tables: unknown[] }).tables[0]] } as never;
    const p = plan({
      tables: tablesOf('[bookmarks.work]\n"a" = "https://e.com/a"'),
      places: tree,
      base,
    });
    expect((p.ops as Op[]).some((o) => o.guid === "bmA000000001")).toBe(false);
    expect(p.ops).toContainEqual(
      expect.objectContaining({ op: "insert", kind: "bookmark", title: "a" }),
    );
  });

  test("outside additions put back count toward the large-deletion question", () => {
    const lines = Array.from({ length: 10 }, (_, i) => `"b${i}" = "https://e.com/${i}"`).join("\n");
    const tables = tablesOf(`[bookmarks.work]\n${lines}`);
    const first = mirror({ tables, places: places() });
    const synced = structuredClone(first.places);
    for (let i = 0; i < 25; i++) {
      topFolder(synced, "work")!.children!.push(
        bm(`sync${String(i).padStart(8, "0")}`, `s${i}`, `https://e.com/s${i}`),
      );
    }
    const p = plan({ tables, places: synced, base: first.plan.base });
    expect(p.ask).toBe('bookmarks.toml removes 25 bookmarks from "work": delete them? y/N');
    expect(p.ops).toEqual([]);
    expect(plan({ tables, places: synced, base: first.plan.base, approved: 25 }).ask).toBeNull();
  });

  test("the plan says which tables its operations change", () => {
    const tables = tablesOf(twoTables);
    const tree = places({ toolbar: [folder(W, "work", [A()]), folder(H, "home", [H1(), H2()])] });
    expect(plan({ tables, places: tree, base: twoBase }).touched).toEqual([]);
    const sep2 = structuredClone(tree);
    topFolder(sep2, "home")!.children!.push(sep("sep000000009"));
    expect(plan({ tables, places: sep2, base: twoBase }).touched).toEqual([]);
    const added = structuredClone(tree);
    topFolder(added, "home")!.children!.push(bm("new000000001", "n", "https://e.com/n"));
    expect(plan({ tables, places: added, base: twoBase }).touched).toEqual(["home"]);
  });

  test.each([[""], ["schema = 1\n"], ["schema = 2\n"]])(
    "config.toml's inline tables are read whatever its schema line (%j, #1379)",
    (schema) => {
      const r = readBookmarks({
        file: null,
        config: `${schema}[bookmarks.work]\n"a" = "https://e.com/a"`,
      });
      expect(r.from).toBe("config.toml");
      expect(r.tables.map((t) => t.name)).toEqual(["work"]);
    },
  );
});

describe("bookmarks.toml: the plan at its edges", () => {
  const UA = "https://e.com/a";
  const UB = "https://e.com/b";
  const UC = "https://e.com/c";
  type Entry = { path: string[]; kind: string; url?: string; guid: string };
  const be = (path: string[], url: string, guid: string): Entry => ({
    path,
    kind: "bookmark",
    url,
    guid,
  });
  const fe = (path: string[], guid: string): Entry => ({ path, kind: "folder", guid });
  const baseOf = (...tables: { name: string; folder: string; entries: Entry[] }[]) =>
    ({ tables }) as never;
  const removes = (ops: readonly Op[]) => ops.filter((o) => o.op === "remove").map((o) => o.guid);

  test('javascript: lines are placed under bookmarklets = "agent" too', () => {
    const p = plan({
      tables: tablesOf('[bookmarks.w]\n"run" = "javascript:void(0)"'),
      places: places(),
      bookmarklets: "agent",
    });
    expect(p.skipped).toEqual([]);
    expect(p.ops).toContainEqual(
      expect.objectContaining({ op: "insert", kind: "bookmark", url: "javascript:void(0)" }),
    );
  });

  test("a table is touched by each kind of operation alone", () => {
    // A new, empty folder.
    expect(plan({ tables: tablesOf("[bookmarks.w]\n"), places: places() }).touched).toEqual(["w"]);
    // The linked folder renamed back.
    const renamed = plan({
      tables: tablesOf("[bookmarks.w]\n"),
      places: places({ toolbar: [folder("fw", "old")] }),
      workspaces: [{ name: "w", folder: "fw" }],
    });
    expect(renamed.ops).toEqual([{ op: "update", guid: "fw", title: "w" }]);
    expect(renamed.touched).toEqual(["w"]);
    // A bookmark's URL.
    const url = plan({
      tables: tablesOf(`[bookmarks.w]\na = "${UB}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "a", UA)])] }),
      base: baseOf({ name: "w", folder: "fw", entries: [be(["a"], UA, "b1")] }),
    });
    expect(url.ops).toEqual([{ op: "update", guid: "b1", url: UB }]);
    expect(url.touched).toEqual(["w"]);
    // A bookmark added to the folder.
    const added = plan({
      tables: tablesOf(`[bookmarks.w]\na = "${UA}"`),
      places: places({ toolbar: [folder("fw", "w")] }),
    });
    expect(added.ops.map((o) => o.op)).toEqual(["insert"]);
    expect(added.touched).toEqual(["w"]);
  });

  test("a reorder alone touches the table, in its folder or a sub-folder", () => {
    const base = baseOf({
      name: "w",
      folder: "fw",
      entries: [fe(["d"], "fd"), be(["d", "x"], UA, "b1"), be(["d", "y"], UB, "b2")],
    });
    const sub = plan({
      tables: tablesOf(`[bookmarks.w]\n"d/x" = "${UA}"\n"d/y" = "${UB}"`),
      places: places({
        toolbar: [folder("fw", "w", [folder("fd", "d", [bm("b2", "y", UB), bm("b1", "x", UA)])])],
      }),
      base,
    });
    expect(sub.ops).toEqual([{ op: "reorder", parentGuid: "fd", guids: ["b1", "b2"] }]);
    expect(sub.touched).toEqual(["w"]);
    const top = plan({
      tables: tablesOf(`[bookmarks.w]\nx = "${UA}"\ny = "${UB}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b2", "y", UB), bm("b1", "x", UA)])] }),
      base: baseOf({
        name: "w",
        folder: "fw",
        entries: [be(["x"], UA, "b1"), be(["y"], UB, "b2")],
      }),
    });
    expect(top.ops).toEqual([{ op: "reorder", parentGuid: "fw", guids: ["b1", "b2"] }]);
    expect(top.touched).toEqual(["w"]);
  });

  test("a bookmark moved out of a folder is no longer in that folder's order, and ends its new one", () => {
    const p = plan({
      tables: tablesOf(`[bookmarks.w]\n"d/z" = "${UC}"\n"d/y" = "${UB}"\nx = "${UA}"`),
      places: places({
        toolbar: [
          folder("fw", "w", [
            folder("fd", "d", [bm("b1", "x", UA), bm("b2", "y", UB), bm("b3", "z", UC)]),
          ]),
        ],
      }),
      base: baseOf({
        name: "w",
        folder: "fw",
        entries: [
          fe(["d"], "fd"),
          be(["d", "x"], UA, "b1"),
          be(["d", "y"], UB, "b2"),
          be(["d", "z"], UC, "b3"),
        ],
      }),
    });
    expect(p.ops).toEqual([
      { op: "update", guid: "b1", parentGuid: "fw" },
      { op: "reorder", parentGuid: "fd", guids: ["b3", "b2"] },
    ]);
  });

  test("a URL match never takes a line the file still has, also inside a folder", () => {
    for (const path of [["a"], ["d", "a"]]) {
      const key = path.join("/");
      const p = plan({
        tables: tablesOf(`[bookmarks.w]\nb = "${UA}"\n"${key}" = "${UA}"`),
        places: places({
          toolbar: [
            folder(
              "fw",
              "w",
              path.length === 1 ? [bm("b1", "a", UA)] : [folder("fd", "d", [bm("b1", "a", UA)])],
            ),
          ],
        }),
        base: baseOf({
          name: "w",
          folder: "fw",
          entries: [...(path.length === 1 ? [] : [fe(["d"], "fd")]), be(path, UA, "b1")],
        }),
      });
      expect(
        (p.ops as Op[]).filter((o) => o.guid === "b1"),
        key,
      ).toEqual([]);
      expect(p.ops, key).toContainEqual(
        expect.objectContaining({ op: "insert", kind: "bookmark", title: "b" }),
      );
    }
  });

  test("a URL two base entries share moves neither", () => {
    const p = plan({
      tables: tablesOf(`[bookmarks.w]\nx = "${UA}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "a", UA), bm("b2", "c", UA)])] }),
      base: baseOf({
        name: "w",
        folder: "fw",
        entries: [be(["a"], UA, "b1"), be(["c"], UA, "b2")],
      }),
    });
    expect(p.ops).toContainEqual(expect.objectContaining({ op: "insert", title: "x" }));
    expect(removes(p.ops as Op[])).toEqual(["b1", "b2"]);
  });

  test("a line found by its path keeps that guid: no URL or Places match replaces it", () => {
    // `a` now has b's URL: b1 takes the new URL, and b2, whose line is gone, is removed.
    const byUrl = plan({
      tables: tablesOf(`[bookmarks.w]\na = "${UB}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "a", UA), bm("b2", "b", UB)])] }),
      base: baseOf({
        name: "w",
        folder: "fw",
        entries: [be(["a"], UA, "b1"), be(["b"], UB, "b2")],
      }),
    });
    expect(byUrl.ops).toEqual([
      { op: "update", guid: "b1", url: UB },
      { op: "remove", guid: "b2" },
    ]);
    // b1 was renamed in Places and an outside `a` added: b1 gets its name back.
    const byPlaces = plan({
      tables: tablesOf(`[bookmarks.w]\na = "${UA}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "z", UA), bm("p2", "a", UA)])] }),
      base: baseOf({ name: "w", folder: "fw", entries: [be(["a"], UA, "b1")] }),
    });
    expect(byPlaces.ops).toEqual([
      { op: "update", guid: "b1", title: "a" },
      { op: "remove", guid: "p2" },
    ]);
  });

  test("without a base, a Places bookmark at the line's path with another URL is not the line's", () => {
    const p = plan({
      tables: tablesOf(`[bookmarks.w]\na = "${UA}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "a", UB)])] }),
    });
    expect(p.ask).toBe('bookmarks.toml takes over "w": delete its 1 bookmark the file lacks? y/N');
  });

  test("a damaged base whose folder entry names a bookmark makes a new folder", () => {
    const p = plan({
      tables: tablesOf('[bookmarks.w]\n"d/" = ""'),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "d", UA)])] }),
      base: baseOf({ name: "w", folder: "fw", entries: [fe(["d"], "b1")] }),
      approved: 1,
    });
    expect(p.ops).toContainEqual(
      expect.objectContaining({ op: "insert", kind: "folder", title: "d" }),
    );
    expect((p.ops as Op[]).filter((o) => o.guid === "b1" && o.op === "update")).toEqual([]);
  });

  test("a takeover and a removal in another table ask one question for both", () => {
    const p = plan({
      tables: tablesOf("[bookmarks.w]\n[bookmarks.n]\n"),
      places: places({
        toolbar: [folder("fw", "w", [bm("b1", "a", UA)]), folder("fn", "n", [bm("u1", "u", UB)])],
      }),
      base: baseOf({ name: "w", folder: "fw", entries: [be(["a"], UA, "b1")] }),
    });
    expect(p.ask).toBe('bookmarks.toml removes 2 bookmarks from "w", "n": delete them? y/N');
  });

  test("a question with no base keeps no base and touches nothing", () => {
    const p = plan({
      tables: tablesOf("[bookmarks.n]\n"),
      places: places({ toolbar: [folder("fn", "n", [bm("u1", "u", UB)])] }),
    });
    expect(p.ask).not.toBeNull();
    expect(p.base).toEqual({ tables: [] });
    expect(p.touched).toEqual([]);
  });

  test("removals in a table are counted by cause, both of them", () => {
    const p = plan({
      tables: tablesOf("[bookmarks.w]\n"),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "a", UA), bm("u1", "u", UB)])] }),
      base: baseOf({ name: "w", folder: "fw", entries: [be(["a"], UA, "b1")] }),
    });
    expect(p.removing).toBe(2);
    expect(p.removed).toEqual([
      { table: "w", count: 1, cause: "file" },
      { table: "w", count: 1, cause: "outside" },
    ]);
  });

  test("what a kept folder holds is removed in Places order", () => {
    const p = plan({
      tables: tablesOf('[bookmarks.w]\n"d/" = ""'),
      places: places({
        toolbar: [folder("fw", "w", [folder("fd", "d", [bm("u1", "u", UA), bm("u2", "v", UB)])])],
      }),
      base: baseOf({ name: "w", folder: "fw", entries: [fe(["d"], "fd")] }),
    });
    expect(removes(p.ops as Op[])).toEqual(["u1", "u2"]);
  });

  test("the large-deletion half counts bookmarks only, not folders", () => {
    // Four bookmarks and two folders: four of four removed is under the five the half needs.
    const entries = [
      fe(["d1"], "d1"),
      fe(["d2"], "d2"),
      ...["a", "b", "c", "e"].map((t) => be([t], `https://e.com/${t}`, `b${t}`)),
    ];
    const tree = places({
      toolbar: [
        folder("fw", "w", [
          folder("d1", "d1"),
          folder("d2", "d2"),
          ...["a", "b", "c", "e"].map((t) => bm(`b${t}`, t, `https://e.com/${t}`)),
        ]),
      ],
    });
    const kept = plan({
      tables: tablesOf('[bookmarks.w]\n"d1/" = ""\n"d2/" = ""'),
      places: tree,
      base: baseOf({ name: "w", folder: "fw", entries }),
    });
    expect(kept.ask).toBeNull();
    expect(kept.removed).toEqual([{ table: "w", count: 4, cause: "file" }]);
    // The same table gone from the file.
    const gone = plan({
      tables: [],
      places: tree,
      base: baseOf({ name: "w", folder: "fw", entries }),
    });
    expect(gone.ask).toBeNull();
    expect(gone.removed).toEqual([{ table: "w", count: 4, cause: "file" }]);
    // Five bookmarks, three of them still in Places: three of five is more than half.
    const five = ["a", "b", "c", "e", "f"].map((t) => be([t], `https://e.com/${t}`, `b${t}`));
    const three = places({
      toolbar: [
        folder(
          "fw",
          "w",
          ["a", "b", "c"].map((t) => bm(`b${t}`, t, `https://e.com/${t}`)),
        ),
      ],
    });
    expect(
      plan({ tables: [], places: three, base: baseOf({ name: "w", folder: "fw", entries: five }) })
        .ask,
    ).toBe('bookmarks.toml removes 3 bookmarks from "w": delete them? y/N');
  });

  test("a table gone from the file loses only what the base knew, beside a table that stays", () => {
    const tree = places({
      toolbar: [
        folder("fw", "w", [bm("b1", "a", UA)]),
        folder("fo", "old", [bm("o1", "p", UB), bm("o2", "q", UC), bm("u1", "mine", UA)]),
      ],
    });
    const base = baseOf(
      { name: "w", folder: "fw", entries: [be(["a"], UA, "b1")] },
      { name: "old", folder: "fo", entries: [be(["p"], UB, "o1"), be(["q"], UC, "o2")] },
    );
    const p = plan({ tables: tablesOf(`[bookmarks.w]\na = "${UA}"`), places: tree, base });
    expect(p.ops).toEqual([
      { op: "remove", guid: "o1" },
      { op: "remove", guid: "o2" },
    ]);
    expect(p.removed).toEqual([{ table: "old", count: 2, cause: "file" }]);
  });

  test("a table gone from the file whose folder left the toolbar's top, or lost its items, removes nothing", () => {
    const base = baseOf(
      { name: "w", folder: "fw", entries: [be(["a"], UA, "b1")] },
      { name: "old", folder: "fo", entries: [be(["p"], UB, "o1")] },
    );
    const tables = tablesOf(`[bookmarks.w]\na = "${UA}"`);
    const moved = plan({
      tables,
      places: places({
        toolbar: [folder("fw", "w", [bm("b1", "a", UA)])],
        menu: [folder("fo", "old", [bm("o1", "p", UB)])],
      }),
      base,
    });
    expect(moved.ops).toEqual([]);
    expect(moved.removed).toEqual([]);
    const emptied = plan({
      tables,
      places: places({
        toolbar: [folder("fw", "w", [bm("b1", "a", UA)]), folder("fo", "old", [bm("u1", "x", UC)])],
      }),
      base,
    });
    expect(emptied.ops).toEqual([]);
    expect(emptied.removed).toEqual([]);
    expect(emptied.removing).toBe(0);
  });

  test("a table gone from the file keeps a bookmarklet two folders down, and the folders above it", () => {
    const tree = places({
      toolbar: [
        folder("fo", "old", [
          folder("d1", "d1", [folder("d2", "d2", [bm("js", "run", "javascript:void(0)")])]),
          bm("o1", "p", UB),
        ]),
      ],
    });
    const base = baseOf({
      name: "old",
      folder: "fo",
      entries: [fe(["d1"], "d1"), fe(["d1", "d2"], "d2"), be(["p"], UB, "o1")],
    });
    const p = plan({ tables: [], places: tree, base });
    expect(p.ops).toEqual([{ op: "remove", guid: "o1" }]);
  });

  test("a bookmark named in keep still goes when its table is gone from the file", () => {
    const tree = places({ toolbar: [folder("fo", "old", [bm("o1", "p", UB)])] });
    const base = baseOf({ name: "old", folder: "fo", entries: [be(["p"], UB, "o1")] });
    const p = plan({ tables: [], places: tree, base, keep: ["o1"] });
    expect(p.ops).toEqual([{ op: "remove", guid: "o1" }]);
  });

  test("keep naming a table's folder shields no folder above it", () => {
    // b's folder was dragged into an outside folder x inside a's: b takes it back to the
    // toolbar's top, and x, which the file lacks, goes.
    const tree = places({
      toolbar: [folder("fa", "a", [folder("x", "x", [folder("fb", "b")])])],
    });
    const base = baseOf(
      { name: "a", folder: "fa", entries: [] },
      { name: "b", folder: "fb", entries: [] },
    );
    const p = plan({
      tables: tablesOf("[bookmarks.a]\n[bookmarks.b]\n"),
      places: tree,
      base,
      keep: ["fb"],
    });
    expect(p.ops).toEqual([
      { op: "update", guid: "fb", parentGuid: PLACES_ROOTS.toolbar },
      { op: "remove", guid: "x" },
    ]);
  });

  test("a takeover lists what the folder holds as lines, in Places order", () => {
    const p = plan({
      tables: tablesOf("[bookmarks.n]\n"),
      places: places({
        toolbar: [
          folder("fn", "n", [
            bm("u1", "one", UA),
            bm("u2", "two", UB),
            folder("e1", "empty"),
            folder("s1", "seps", [sep("sp1")]),
            bm("u3", "bad", "not a url"),
            { guid: "u4", typeCode: BM, title: "no url" },
            { guid: "u5", typeCode: BM, uri: UC },
            folder("d1", "two inside", [bm("u6", "first", UA), bm("u7", "second", UB)]),
          ]),
        ],
      }),
    });
    expect(p.adopt).toEqual([
      {
        table: "n",
        items: [
          { names: ["one"], url: UA },
          { names: ["two"], url: UB },
          { names: ["empty"], url: null },
          { names: ["seps"], url: null },
          { names: ["bad"], url: "not a url" },
          { names: ["no url"], url: "" },
          { names: [""], url: UC },
          { names: ["two inside", "first"], url: UA },
          { names: ["two inside", "second"], url: UB },
        ],
      },
    ]);
  });

  test("a takeover lists nothing deeper than a line can be, but still asks", () => {
    let deepest: Item = bm("u1", "x", UA);
    for (let d = 34; d >= 0; d--) deepest = folder(`d${d}`, `d${d}`, [deepest]);
    const p = plan({
      tables: tablesOf("[bookmarks.n]\n"),
      places: places({ toolbar: [folder("fn", "n", [deepest])] }),
    });
    expect(p.adopt).toEqual([]);
    expect(p.ask).toBe('bookmarks.toml takes over "n": delete its 1 bookmark the file lacks? y/N');
    // An empty folder 33 names deep is no line either.
    let empty: Item = folder("e32", "e32");
    for (let d = 31; d >= 0; d--) empty = folder(`e${d}`, `e${d}`, [empty]);
    const q = plan({
      tables: tablesOf("[bookmarks.n]\n"),
      places: places({ toolbar: [folder("fn", "n", [bm("u1", "x", UA), empty])] }),
    });
    expect(q.adopt).toEqual([{ table: "n", items: [{ names: ["x"], url: UA }] }]);
  });

  test("a Places title longer than Places keeps is compared as Places keeps it", () => {
    const long = "t".repeat(5000);
    const p = plan({
      tables: tablesOf(`[bookmarks.w]\n"${"t".repeat(4096)}" = "${UA}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", long, UA)])] }),
    });
    expect(p.ask).toBeNull();
    expect(p.ops).toEqual([]);
  });

  test("a Places URL is compared as its href", () => {
    const p = plan({
      tables: tablesOf('[bookmarks.w]\na = "https://e.com/"'),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "a", "HTTPS://E.com")])] }),
    });
    expect(p.ask).toBeNull();
    expect(p.ops).toEqual([]);
  });

  test("an approval that is not a number approves nothing", () => {
    const p = plan({
      tables: tablesOf(`[bookmarks.w]\nx = "${UB}"`),
      places: places({ toolbar: [folder("fw", "w", [bm("b1", "x", UB), bm("u1", "u", UA)])] }),
      approved: undefined as unknown as null,
    });
    expect(p.ask).toBe('bookmarks.toml takes over "w": delete its 1 bookmark the file lacks? y/N');
    expect(p.ops).toEqual([]);
  });

  test("a base folder is trusted inside another base folder up to 64 folders above it", () => {
    /** The table's base folder `fg`, `levels` folders below the base folder `ft` at the top. */
    const nested = (levels: number) => {
      let inner: Item = folder("fg", "w");
      for (let i = levels; i >= 1; i--) inner = folder(`f${i}`, `l${i}`, [inner]);
      return places({ toolbar: [folder("ft", "t", [inner])] });
    };
    const base = baseOf(
      { name: "t", folder: "ft", entries: [] },
      { name: "w", folder: "fg", entries: [] },
    );
    const tables = tablesOf("[bookmarks.w]\n");
    // ft is the 64th folder above fg: fg is still the table's, moved back to the top.
    expect(plan({ tables, places: nested(63), base }).ops).toEqual([
      { op: "update", guid: "fg", parentGuid: PLACES_ROOTS.toolbar },
    ]);
    // ft is the 65th: the walk up stops first, and the table gets a new folder.
    expect(plan({ tables, places: nested(64), base }).ops).toEqual([
      expect.objectContaining({ op: "insert", kind: "folder", title: "w" }),
    ]);
  });

  test("a base naming one table twice sweeps neither folder of a table the file still has", () => {
    const p = plan({
      tables: tablesOf(`[bookmarks.w]\nx = "${UB}"`),
      places: places({
        toolbar: [folder("f1", "w", [bm("b1", "a", UA)]), folder("f2", "w", [bm("b2", "x", UB)])],
      }),
      base: baseOf(
        { name: "w", folder: "f1", entries: [be(["a"], UA, "b1")] },
        { name: "w", folder: "f2", entries: [be(["x"], UB, "b2")] },
      ),
    });
    expect(p.ops).toEqual([]);
    expect(p.removed).toEqual([]);
  });

  describe("a held table (the put-back loop guard)", () => {
    const hBase = { name: "h", folder: "fh", entries: [be(["a"], UA, "h1")] };
    const wBase = { name: "w", folder: "fw", entries: [be(["x"], UB, "b1")] };
    const both = tablesOf(`[bookmarks.h]\nz = "${UC}"\n[bookmarks.w]\nx = "${UB}"`);

    test("keeps its base, in the file's order of tables", () => {
      const p = plan({
        tables: both,
        places: places({
          toolbar: [folder("fh", "h", [bm("h1", "a", UA)]), folder("fw", "w", [bm("b1", "x", UB)])],
        }),
        base: baseOf(hBase, wBase),
        hold: new Set(["h"]),
      });
      expect(p.ops).toEqual([]);
      expect(p.base.tables.map((t) => t.name)).toEqual(["h", "w"]);
      expect(p.base.tables[0]).toEqual(hBase);
      // Held in the middle of three.
      const three = plan({
        tables: tablesOf(`[bookmarks.w]\nx = "${UB}"\n[bookmarks.h]\nz = "${UC}"\n[bookmarks.v]\n`),
        places: places({
          toolbar: [folder("fh", "h", [bm("h1", "a", UA)]), folder("fw", "w", [bm("b1", "x", UB)])],
        }),
        base: baseOf(hBase, wBase),
        hold: new Set(["h"]),
      });
      expect(three.base.tables.map((t) => t.name)).toEqual(["w", "h", "v"]);
      // Held second of four: a table missing from the file's order would sort by chance.
      const four = plan({
        tables: tablesOf(
          `[bookmarks.w]\nx = "${UB}"\n[bookmarks.h]\nz = "${UC}"\n[bookmarks.v]\n[bookmarks.u]\n`,
        ),
        places: places({
          toolbar: [folder("fh", "h", [bm("h1", "a", UA)]), folder("fw", "w", [bm("b1", "x", UB)])],
        }),
        base: baseOf(hBase, wBase),
        hold: new Set(["h"]),
      });
      expect(four.base.tables.map((t) => t.name)).toEqual(["w", "h", "v", "u"]);
    });

    test("keeps its folder from a table linked to it", () => {
      const p = plan({
        tables: both,
        places: places({ toolbar: [folder("fh", "h", [bm("h1", "a", UA)])] }),
        base: baseOf(hBase),
        hold: new Set(["h"]),
        workspaces: [{ name: "w", folder: "fh" }],
      });
      expect(p.ops[0]).toEqual(
        expect.objectContaining({ op: "insert", kind: "folder", title: "w" }),
      );
      expect((p.ops as Op[]).filter((o) => o.guid === "fh" || o.guid === "h1")).toEqual([]);
    });

    test.each([
      ["another table's folder", "fw"],
      ["a bookmark", "b1"],
      ["a folder gone from Places", "gone"],
      ["the toolbar", PLACES_ROOTS.toolbar],
      ["the root", "root________"],
    ])("whose base names %s leaves that table alone", (_, guid) => {
      const p = plan({
        tables: tablesOf(`[bookmarks.w]\nx = "${UB}"\n[bookmarks.h]\nz = "${UC}"`),
        places: places({ toolbar: [folder("fw", "w", [bm("b1", "x", UB)])] }),
        base: baseOf(wBase, { name: "h", folder: guid, entries: [] }),
        hold: new Set(["h"]),
      });
      expect(p.ops).toEqual([]);
      expect(p.removed).toEqual([]);
    });

    test("whose base names the tags root leaves a table linked to a folder there alone", () => {
      const tree = places({});
      tree.children!.push(folder("tags________", "tags", [folder("fw", "w", [bm("b1", "x", UB)])]));
      const p = plan({
        tables: tablesOf(`[bookmarks.w]\nx = "${UB}"\n[bookmarks.h]\nz = "${UC}"`),
        places: tree,
        base: baseOf(wBase, { name: "h", folder: "tags________", entries: [] }),
        hold: new Set(["h"]),
        workspaces: [{ name: "w", folder: "fw" }],
      });
      expect(p.ops).toEqual([{ op: "update", guid: "fw", parentGuid: PLACES_ROOTS.toolbar }]);
    });

    test("gone from the file keeps what its folder holds while it is held", () => {
      const tree = places({
        toolbar: [folder("fh", "h", [bm("h1", "a", UA)]), folder("fw", "w", [bm("b1", "x", UB)])],
      });
      const input = { tables: tablesOf(`[bookmarks.w]\nx = "${UB}"`), places: tree };
      const held = plan({ ...input, base: baseOf(hBase, wBase), hold: new Set(["h"]) });
      expect(held.ops).toEqual([]);
      expect(held.removed).toEqual([]);
      // Once no longer held, the bookmark the base knew goes with its line.
      const free = plan({ ...input, base: baseOf(hBase, wBase) });
      expect(free.ops).toEqual([{ op: "remove", guid: "h1" }]);
      expect(free.removed).toEqual([{ table: "h", count: 1, cause: "file" }]);
    });

    test("dragged into another table's folder keeps what it holds from that table's lines", () => {
      const p = plan({
        tables: tablesOf(`[bookmarks.w]\nx = "${UB}"\n"h/a" = "${UA}"\n[bookmarks.h]\nz = "${UC}"`),
        places: places({
          toolbar: [folder("fw", "w", [bm("b1", "x", UB), folder("fh", "h", [bm("h1", "a", UA)])])],
        }),
        base: baseOf(wBase, hBase),
        hold: new Set(["h"]),
      });
      expect((p.ops as Op[]).filter((o) => o.guid === "fh" || o.guid === "h1")).toEqual([]);
      expect((p.ops as Op[]).filter((o) => o.op === "insert").map((o) => o.title)).toEqual([
        "h",
        "a",
      ]);
    });
  });
});

describe("bookmarks.toml: a table's folder dragged into another table's folder", () => {
  test("what the inner folder holds and the file lacks goes in the same run, whichever table comes first", () => {
    const UA = "https://e.com/a";
    for (const text of [
      `[bookmarks.w]\na = "${UA}"\n[bookmarks.x]\n`,
      `[bookmarks.x]\n[bookmarks.w]\na = "${UA}"\n`,
    ]) {
      const tree = places({
        toolbar: [
          folder("fw", "w", [
            bm("b1", "a", UA),
            folder("fx", "x", [bm("u1", "u", "https://e.com/u")]),
          ]),
        ],
      });
      const base = {
        tables: [
          {
            name: "w",
            folder: "fw",
            entries: [{ path: ["a"], kind: "bookmark", url: UA, guid: "b1" }],
          },
          { name: "x", folder: "fx", entries: [] },
        ],
      } as never;
      const p = plan({ tables: tablesOf(text), places: tree, base });
      expect(p.ops, text).toEqual([
        { op: "update", guid: "fx", parentGuid: PLACES_ROOTS.toolbar },
        { op: "remove", guid: "u1" },
      ]);
      expect(p.removed, text).toEqual([{ table: "x", count: 1, cause: "outside" }]);
    }
  });
});

/** A bookmarks.toml of one table. */
const inWork = (...lines: string[]) => ["[bookmarks.work]", ...lines, ""].join("\n");

const U = "https://a.example/";
const V = "https://b.example/";

// docs/specs/bookmarks-tags-keywords.md, Delivery step 1.
describe("a line's keyword and tags: the inline table", () => {
  const read = (...lines: string[]) => parseBookmarksFile(inWork(...lines), { meta: true });
  const messages = (...lines: string[]) => read(...lines).errors.map((e) => e.message);
  const item = (line: string) => {
    const r = read(line);
    expect(r.errors).toEqual([]);
    return r.tables[0]?.children[0];
  };
  const keyword = (k: string) => messages(`"a" = { url = "${U}", keyword = ${JSON.stringify(k)} }`);
  const tags = (t: readonly unknown[]) =>
    messages(`"a" = { url = "${U}", tags = ${JSON.stringify(t)} }`);

  test("an inline table with url, keyword and tags is read; a string line is read as before", () => {
    const r = read(
      '"docs/Guide" = { url = "https://vimma.dev", keyword = "g", tags = ["vimma", "Docs"] }',
      '"Bare" = { url = "https://b.example/" }',
      '"Plain" = "https://c.example/"',
    );
    expect(r.errors).toEqual([]);
    expect(r.tables[0]?.children).toEqual([
      {
        kind: "folder",
        title: "docs",
        line: 2,
        children: [
          {
            kind: "bookmark",
            title: "Guide",
            url: "https://vimma.dev/",
            line: 2,
            meta: { keyword: "g", tags: ["Docs", "vimma"] },
          },
        ],
      },
      {
        kind: "bookmark",
        title: "Bare",
        url: "https://b.example/",
        line: 3,
        meta: { keyword: null, tags: [] },
      },
      { kind: "bookmark", title: "Plain", url: "https://c.example/", line: 4 },
    ]);
    // The inline tables of config.toml take the same form.
    const config = '[bookmarks.work]\n"a" = { url = "https://a.example/", keyword = "a" }\n';
    const c = readBookmarks({ file: null, config, meta: true });
    expect(c.errors).toEqual([]);
    expect(c.tables[0]?.children[0]).toMatchObject({ meta: { keyword: "a", tags: [] } });
  });

  test("refuses an unknown table key, a missing url, a table on a folder key and a nested table", () => {
    const r = read(
      '"a" = { url = "https://a.example/", keywords = "a" }',
      '"b" = { keyword = "b" }',
      '"c/" = { url = "https://c.example/" }',
      '"d" = { url = 3 }',
      '"e" = { url = "https://e.example/", keyword = 3 }',
      '"f" = { url = "https://f.example/", tags = "x" }',
      '"g" = { url = "https://g.example/", tags = ["x", 3] }',
      '"h" = { url = "data:text/html,x" }',
      '"i".url = "https://i.example/"',
      '"j" = { url = "" }',
      '"k" = 3',
      '"l" = { url = "https://l.example/", __proto__ = "x" }',
      "",
      '[bookmarks.work."docs/Vimma guide"]',
      'url = "https://vimma.dev/docs"',
    );
    const form = 'write it on one line: { url = "…", keyword = "…", tags = ["…"] }';
    expect(r.errors).toEqual([
      { line: 2, message: 'unknown key "keywords" in a bookmark: url, keyword and tags only' },
      { line: 3, message: "a bookmark's table needs a url" },
      { line: 4, message: 'a folder line ("c/") must have the value ""' },
      { line: 5, message: "url: expected a string, got an integer" },
      { line: 6, message: "keyword: expected a string, got an integer" },
      { line: 7, message: "tags: expected an array of strings, got a string" },
      { line: 8, message: "tags: expected an array of strings, got an integer in it" },
      { line: 9, message: "data: URLs are never added to bookmarks" },
      { line: 10, message: `a bookmark's table is not one of its own; ${form}` },
      { line: 11, message: "a bookmark's table needs a url" },
      { line: 12, message: "expected a URL string or an inline table, got an integer" },
      { line: 13, message: 'unknown key "__proto__" in a bookmark: url, keyword and tags only' },
      { line: 15, message: `a bookmark's table is not one of its own; ${form}` },
    ]);
  });

  test("keywords are trimmed and lower-cased; an empty one and one with a space are refused", () => {
    expect(item(`"a" = { url = "${U}", keyword = "  MDN " }`)).toMatchObject({
      meta: { keyword: "mdn", tags: [] },
    });
    expect(keyword("")).toEqual(["keyword: empty; a bookmark without one has no keyword key"]);
    expect(keyword("  ")).toEqual(keyword(""));
    for (const k of ["a b", "a\u00a0b", "a\u3000b"]) {
      expect(keyword(k), k).toEqual(["keyword: no white space, since it is typed as one word"]);
    }
  });

  test("refuses a keyword with a dot, slash, colon or a leading @, and one over 64 characters", () => {
    for (const k of ["bank.example", "a/b", "a:b", "a?", "#a"]) {
      expect(keyword(k), k).toEqual(["keyword: none of . / : ? and #, which addresses hold"]);
    }
    expect(keyword("@gh")).toEqual(["keyword: must not start with @, as search engines' do"]);
    expect(keyword("a@b")).toEqual([]);
    expect(keyword("k".repeat(64))).toEqual([]);
    expect(keyword("k".repeat(65))).toEqual(["keyword: longer than 64 characters"]);
    // Lower-casing can make a keyword longer: the bound holds for what Places stores.
    expect(keyword("\u0130".repeat(40))).toEqual(["keyword: longer than 64 characters"]);
    const hidden = "keyword: holds a control, bidirectional or invisible character";
    for (const k of ["a\u0007", "g\u202e", "g\u200b", "g\u200d", "g\u00ad", "g\u3164"]) {
      expect(keyword(k), JSON.stringify(k)).toEqual([hidden]);
    }
  });

  test("refuses a tag with a comma, over 100 characters, a hidden character or twice on a line", () => {
    expect(tags(["a,b"])).toEqual(['tags: "a,b" holds a comma']);
    expect(tags(["", "a"])).toEqual(["tags: an empty tag"]);
    expect(tags(["t".repeat(100)])).toEqual([]);
    expect(tags(["t".repeat(101)])).toEqual(["tags: a tag longer than 100 characters"]);
    const hidden = "tags: a tag holds a control, bidirectional or invisible character";
    for (const t of ["a\u0000", "a\u202e", "a\ufeffb"]) expect(tags([t])).toEqual([hidden]);
    expect(tags(["Docs", "a", " docs "])).toEqual(['tags: "docs" is there twice']);
    const many = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
    expect(tags(many(100))).toEqual([]);
    expect(tags(many(101))).toEqual(["tags: more than 100 on one line"]);
    expect(tags([])).toEqual([]);
  });

  test("tags compare as a set without regard to case and order", () => {
    const r = read(
      `"a" = { url = "${U}", tags = ["b", "A"] }`,
      `"b" = { url = "https://A.example", tags = ["a", "B"] }`,
    );
    expect(r.errors).toEqual([]);
    const { store } = load(inWork(`"a" = { url = "${U}", tags = ["DOCS", "vimma"] }`), {
      places: emptyPlaces([folder("w", "work", [bm("a", "a", U)]) as never]),
      store: new Store({ [U]: { tags: ["vimma", "docs"] } }),
    });
    expect(store.at(U).tags).toEqual(["docs", "vimma"]);
  });

  test("refuses one keyword on two lines with different URLs, also across tables", () => {
    const text = [
      "[bookmarks.work]",
      `"a" = { url = "${U}", keyword = "g" }`,
      `"same" = { url = "https://A.example", keyword = " G " }`,
      `"b" = { url = "${V}", keyword = "G" }`,
      "[bookmarks.home]",
      `"c" = { url = "https://c.example/", keyword = "g" }`,
    ].join("\n");
    const message = 'keyword "g" is line 2\'s already, for another URL';
    expect(parseBookmarksFile(text, { meta: true }).errors).toEqual([
      { line: 4, message },
      { line: 6, message },
    ]);
  });

  test("refuses two table lines of one URL that differ in keyword or tags; equal ones are valid", () => {
    const first = `"a" = { url = "${U}", keyword = "g", tags = ["x"] }`;
    const differs = "line 2 has this URL with another keyword or other tags";
    expect(messages(first, `"b" = { url = "${U}", tags = ["x"] }`)).toEqual([differs]);
    expect(messages(first, `"b" = { url = "${U}", keyword = "g" }`)).toEqual([differs]);
    expect(messages(first, `"b" = { url = "${U}", keyword = "h", tags = ["x"] }`)).toEqual([
      differs,
    ]);
    expect(messages(first, `"b" = { url = "${U}", tags = ["X"], keyword = "G" }`)).toEqual([]);
    expect(messages(first, `"b" = "${U}"`)).toEqual([]);
  });

  test('a javascript: line\'s keyword and tags are skipped below bookmarklets = "user"', () => {
    const js = "javascript:void(0)";
    const text = inWork(`"run" = { url = "${js}", keyword = "run", tags = ["x"] }`);
    const none = load(text, { store: new Store({ [js]: { tags: ["mine"] } }) });
    expect(none.p.skipped).toEqual([{ table: "work", line: 2 }]);
    expect(none.store.at(js)).toEqual({ keyword: null, tags: ["mine"] });
    for (const bookmarklets of ["user", "agent"] as const) {
      const on = load(text, { bookmarklets });
      expect(on.store.at(js)).toEqual({ keyword: "run", tags: ["x"] });
      // Turned down again, what Places has stays as it is.
      const off = load(text, { base: on.base, places: on.tree, store: on.store });
      expect(off.store.at(js)).toEqual({ keyword: "run", tags: ["x"] });
    }
    // A keyword of a skipped line is not free for another line: none is changed (Behaviour 9).
    const taken = inWork(
      `"run" = { url = "${js}", keyword = "other" }`,
      `"a" = { url = "${U}", keyword = "run" }`,
    );
    const r = load(taken, { store: new Store({ [js]: { keyword: "run" } }) });
    expect(r.store.at(js).keyword).toBe("run");
    expect(r.p.metaWarnings).toEqual([
      { line: 3, message: `keyword run belongs to ${js}; not set` },
    ]);
  });

  test("with the feature off, a table value is the error it is today", () => {
    const line = '"a" = { url = "https://a.example/", keyword = "a" }';
    const error = { line: 2, message: "expected a URL string, got a table" };
    expect(errorsOf(inWork(line))).toEqual([error]);
    expect(parseBookmarksFile(inWork(line), { meta: false }).errors).toEqual([error]);
    expect(errorsOf('[bookmarks.work."a"]\nurl = "https://a.example/"')).toEqual([
      { line: 1, message: error.message },
    ]);
    expect(readBookmarks({ file: inWork(line), config: null }).errors).toEqual([
      { file: "bookmarks.toml", ...error },
    ]);
    // The inline tables of config.toml, whose settings still apply.
    const config = `${inWork(line)}\n[scroll]\nstep = 5\n`;
    expect(readBookmarks({ file: null, config }).errors).toEqual([
      { file: "config.toml", ...error },
    ]);
    expect(parseConfig(config).errors).toEqual([]);
    // A file that config.toml imports holds no bookmarks table, whatever its lines.
    const root = "/h/.config/vimma/config.toml";
    const cf = readImports(
      { path: root, text: 'import = ["more.toml"]\n' },
      { home: "/h", xdgConfigHome: "/h/.config" },
      new Map([["/h/.config/vimma/more.toml", { text: inWork(line) }]]),
    );
    if ("need" in cf) throw new Error("not read");
    expect(cf.errors).toMatchObject([
      {
        line: 1,
        message:
          "[bookmarks.work] belongs in config.toml or bookmarks.toml, not in an imported file",
      },
    ]);
  });

  test("with the feature off, a plan and its stored base are what they were", () => {
    const tables = tablesOf(inWork(`"a" = "${U}"`));
    const input = { tables, workspaces: [], bookmarklets: "none" as const, approved: null };
    const p = planMirror({ ...input, base: null, places: places(), makeGuid });
    expect(p).not.toHaveProperty("metaOps", expect.arrayContaining([expect.anything()]));
    expect(Object.keys(p.base.tables[0]!)).toEqual(["name", "folder", "entries"]);
    expect(Object.keys(p.base.tables[0]!.entries[0]!)).toEqual(["path", "kind", "url", "guid"]);
  });

  // Counted, not timed (visits.ts): by the clock, 20,000 lines took up to 7 s when the suite
  // shared the machine, against a 5 s bound. A check that looks for the URL or keyword among the
  // lines before each one steps through them all for every line: eight times the lines, 64
  // times the steps.
  test("thousands of tables on one URL or keyword are checked in linear time", () => {
    const steps = (n: number) => {
      const text = inWork(
        ...Array.from(
          { length: n },
          // Keys of one length, so that a line's own work is the same at either size.
          (_, i) =>
            `"b${String(i).padStart(5, "0")}" = { url = "https://x.example/", keyword = "k", tags = ["a", "b"] }`,
        ),
      );
      let errors: unknown;
      const count = visits(() => (errors = parseBookmarksFile(text, { meta: true }).errors));
      expect(errors).toEqual([]);
      return count;
    };
    const small = steps(1000);
    expect(small).toBeGreaterThan(1000);
    expect(steps(8000)).toBeLessThanOrEqual(8 * small);
  });
});

describe("a line's keyword and tags: the diff with Places", () => {
  const work = (...kids: Item[]) => emptyPlaces([folder("w", "work", kids) as never]);

  test("diff: a table line sets and removes keyword and tags; a string line leaves them", () => {
    const one = load(
      inWork(
        `"a" = { url = "${U}", keyword = "g", tags = ["x", "y"] }`,
        `"b" = { url = "${V}", keyword = "h" }`,
      ),
    );
    expect(one.store.at(U)).toEqual({ keyword: "g", tags: ["x", "y"] });
    expect(one.p.metaOps).toEqual([
      { op: "setKeyword", url: U, keyword: "g", table: "work", line: 2 },
      { op: "setKeyword", url: V, keyword: "h", table: "work", line: 3 },
      { op: "tag", url: U, tags: ["x", "y"], table: "work" },
    ]);
    expect(one.p.touched).toEqual(["work"]);
    // The line changes, the two keywords swapped: neither is lost on the way.
    const two = load(
      inWork(
        `"a" = { url = "${U}", keyword = "h", tags = ["y"] }`,
        `"b" = { url = "${V}", keyword = "g" }`,
      ),
      { places: one.tree, store: one.store, base: one.base },
    );
    expect(two.store.at(U)).toEqual({ keyword: "h", tags: ["y"] });
    expect(two.store.at(V)).toEqual({ keyword: "g", tags: [] });
    // Without the keys both go; as a string line, what Places has stays.
    const text = inWork(`"a" = { url = "${U}" }`, `"b" = "${V}"`);
    const three = load(text, { places: two.tree, store: two.store, base: two.base });
    expect(three.store.at(U)).toEqual({ keyword: null, tags: [] });
    expect(three.store.at(V)).toEqual({ keyword: "g", tags: [] });
    expect(three.p.adoptMeta).toEqual([]);
    expect(three.p.outsideMeta).toEqual([]);
  });

  test("diff: a new URL of a table line takes its keyword and tags along", () => {
    const one = load(inWork(`"a" = { url = "${U}", keyword = "g", tags = ["x"] }`));
    const two = load(inWork(`"a" = { url = "${V}", keyword = "g", tags = ["x"] }`), {
      places: one.tree,
      store: one.store,
      base: one.base,
    });
    expect(two.store.at(V)).toEqual({ keyword: "g", tags: ["x"] });
    expect(two.store.at(U)).toEqual({ keyword: null, tags: [] });
  });

  test("diff: an outside keyword or tag change is not a removal on the file side (three-way)", () => {
    const text = inWork(`"a" = { url = "${U}", keyword = "g", tags = ["x"] }`, `"b" = "${V}"`);
    const one = load(text);
    const s = one.store.clone();
    s.keywords.delete("g");
    s.insert("other", U);
    s.insert("mine", V);
    s.tags.set(U, ["x", "new"]);
    s.tags.set(V, ["t"]);
    // The tags are put back from the file, as under "vimma" and "none". The keyword given in
    // Firefox is not the file's to replace (Behaviour 6): it stays, and the line says so. The
    // string line's stay as changed, and are reported as an outside change, which "all" writes.
    const two = load(text, { places: one.tree, store: s, base: one.base });
    expect(two.store.at(U)).toEqual({ keyword: "other", tags: ["x"] });
    expect(two.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `keyword g not set: ${U} keeps other, set outside the file; remove it in Firefox to use g`,
      },
    ]);
    expect(two.base.fileKeywords).toBeUndefined();
    // A keyword of the file's that Firefox removed is set again.
    const gone = one.store.clone();
    gone.keywords.delete("g");
    const back = load(text, { places: one.tree, store: gone, base: one.base });
    expect(back.store.at(U).keyword).toBe("g");
    expect(two.store.at(V)).toEqual({ keyword: "mine", tags: ["t"] });
    expect(two.p.outsideMeta).toEqual([{ table: "work", line: 3 }]);
    const V_ENTRY = two.base.tables[0]?.entries[1];
    expect(V_ENTRY?.meta).toEqual({ owned: false, keyword: "mine", tags: ["t"] });
  });

  test("diff: a base without keywords and tags removes none and adopts under write_back all", () => {
    const tree = work(bm("a", "a", U), bm("b", "b", V), bm("c", "c", "https://c.example/"));
    const store = new Store({
      [U]: { keyword: "g", tags: ["x"] },
      [V]: { keyword: "h", tags: ["kept"] },
    });
    const entry = (path: string, url: string) => ({
      path: [path],
      kind: "bookmark" as const,
      url,
      guid: path,
    });
    const old = {
      version: 1 as const,
      source: "bookmarks.toml" as const,
      tables: [
        {
          name: "work",
          folder: "w",
          entries: [entry("a", U), entry("b", V), entry("c", "https://c.example/")],
        },
      ],
    };
    const base = parseBase(JSON.stringify(old));
    expect(base).toEqual(old);
    const text = inWork(
      `"a" = "${U}"`,
      `"b" = { url = "${V}", tags = ["mine"] }`,
      '"c" = "https://c.example/"',
    );
    for (const from of [base, null]) {
      const r = load(text, { places: tree, store, base: from });
      expect(r.p.metaOps).toEqual([{ op: "tag", url: V, tags: ["mine"], table: "work" }]);
      expect(r.store.at(U)).toEqual({ keyword: "g", tags: ["x"] });
      expect(r.store.at(V)).toEqual({ keyword: "h", tags: ["kept", "mine"] });
      // What write_back = "all" writes into the URL-string lines, as one edit.
      expect(r.p.adoptMeta).toEqual([
        { table: "work", items: [{ path: ["a"], url: U, meta: { keyword: "g", tags: ["x"] } }] },
      ]);
      // Not adopted ("vimma", "none"): known from now on, so no later run takes them for new.
      expect(r.base.tables[0]).toMatchObject({ meta: true });
      const later = metaPlan(text, { places: r.tree, store: r.store, base: r.base });
      expect(later.adoptMeta).toEqual([]);
      expect(later.outsideMeta).toEqual([]);
      // The tags the first run left stay until the line itself changes; the keyword, set
      // outside the file, stays while Places has it there (Behaviour 6).
      const edited = text.replace('tags = ["mine"]', 'tags = ["mine", "two"]');
      const next = load(edited, { places: r.tree, store: r.store, base: r.base });
      expect(next.store.at(V)).toEqual({ keyword: "h", tags: ["mine", "two"] });
    }
  });

  test("diff: the first run never adopts what would make the file contradict itself", () => {
    const tree = work(bm("a", "a", U), bm("b", "b", U), bm("c", "c", V));
    const store = new Store({ [U]: { keyword: "g", tags: ["x"] }, [V]: { keyword: "h" } });
    const r = load(
      inWork(
        `"a" = "${U}"`,
        `"b" = { url = "${U}", keyword = "g", tags = ["x"] }`,
        `"c" = "${V}"`,
        '"d" = { url = "https://d.example/", keyword = "h" }',
      ),
      { places: tree, store },
    );
    // `a` is beside a table line of its URL; `h` is another line's, so `c` has nothing to adopt.
    expect(r.p.adoptMeta).toEqual([]);
    expect(r.store.at(V).keyword).toBe("h");
    expect(r.p.metaWarnings).toEqual([{ line: 5, message: `keyword h belongs to ${V}; not set` }]);
  });

  test("diff: a keyword held by a URL outside the file is not set and is reported at its line", () => {
    const tree = emptyPlaces([bm("out", "Outside", V) as never]);
    const store = new Store({ [V]: { keyword: "g" } });
    const text = inWork(`"a" = { url = "${U}", keyword = "g", tags = ["x"] }`);
    const one = load(text, { places: tree, store });
    expect(one.store.at(V).keyword).toBe("g");
    expect(one.store.at(U)).toEqual({ keyword: null, tags: ["x"] });
    const warning = { line: 2, message: `keyword g belongs to ${V}; not set` };
    expect(one.p.metaWarnings).toEqual([warning]);
    // Held by a URL-string line's bookmark, and by a URL without any bookmark: the same.
    const beside = load(`${text}"b" = "${V}"\n`, { store });
    expect(beside.p.metaWarnings).toEqual([warning]);
    // Once it is free, the next load sets it.
    const free = load(text, { places: one.tree, store: new Store(), base: one.base });
    expect(free.store.at(U).keyword).toBe("g");
    // A long URL is cut in the warning.
    const long = `https://long.example/${"x".repeat(500)}`;
    const p = metaPlan(text, {
      places: emptyPlaces(),
      store: new Store({ [long]: { keyword: "g" } }),
    });
    expect(p.metaWarnings[0]?.message.length).toBeLessThan(150);
  });

  test("diff: naming the holder's URL on a line does not take its keyword", () => {
    // The keyword was set outside the file: a line that names its URL owns that URL's keyword
    // from now on, but a keyword the base never recorded as that line's is still not the file's.
    const tree = emptyPlaces([bm("out", "Outside", V) as never]);
    const store = new Store({ [V]: { keyword: "m" } });
    const both = inWork(
      `"mail" = { url = "${V}", keyword = "z" }`,
      `"b" = { url = "${U}", keyword = "m" }`,
    );
    const one = load(both, { places: tree, store });
    expect(one.store.at(V).keyword).toBe("m");
    expect(one.store.at(U).keyword).toBe(null);
    // `m` is not the file's to replace: the URL keeps it, and both lines say why.
    expect(one.p.metaWarnings).toEqual([
      {
        line: 2,
        message: `keyword z not set: ${V} keeps m, set outside the file; remove it in Firefox to use z`,
      },
      { line: 3, message: `keyword m belongs to ${V}; not set` },
    ]);
    // The same over two loads: first a line that owns the URL, then one that names its keyword.
    const owning = load(inWork(`"mail" = { url = "${V}" }`), {
      places: tree,
      store: new Store({ [V]: { keyword: "m" } }),
    });
    expect(owning.store.at(V).keyword).toBe("m");
    const two = load(inWork(`"mail" = { url = "${V}" }`, `"b" = { url = "${U}", keyword = "m" }`), {
      places: owning.tree,
      store: owning.store,
      base: owning.base,
    });
    expect(two.store.at(V).keyword).toBe("m");
    expect(two.store.at(U).keyword).toBe(null);
    expect(two.p.metaWarnings).toEqual([
      { line: 3, message: `keyword m belongs to ${V}; not set` },
    ]);
    // A keyword the file itself set on one line moves to another line in one edit.
    const set = load(inWork(`"mail" = { url = "${V}", keyword = "k" }`), {
      places: tree,
      store: new Store(),
    });
    expect(set.store.at(V).keyword).toBe("k");
    const moved = load(
      inWork(`"mail" = { url = "${V}", keyword = "z" }`, `"b" = { url = "${U}", keyword = "k" }`),
      { places: set.tree, store: set.store, base: set.base },
    );
    expect(moved.store.at(U).keyword).toBe("k");
    expect(moved.store.at(V).keyword).toBe("z");
    expect(moved.p.metaWarnings).toEqual([]);
  });

  test("diff: a keyword set outside stays at the line's URL through later edits", () => {
    const tree = emptyPlaces([bm("out", "Outside", V) as never]);
    const step = (text: string, from: ReturnType<typeof load> | null) =>
      load(text, {
        places: from ? from.tree : tree,
        store: from ? from.store : new Store({ [V]: { keyword: "m" } }),
        ...(from ? { base: from.base } : {}),
      });
    const evil = `"b" = { url = "${U}", keyword = "m" }`;
    for (const first of [`"mail" = { url = "${V}" }`, `"mail" = { url = "${V}", keyword = "m" }`]) {
      const one = step(inWork(first), null);
      expect(one.store.at(V).keyword).toBe("m");
      // Another change to the line keeps it, with no operation on it.
      const two = step(inWork(`"mail" = { url = "${V}", tags = ["a"] }`), one);
      expect(two.store.at(V)).toEqual({ keyword: "m", tags: ["a"] });
      expect(two.p.metaOps.filter((o) => o.op === "removeKeyword")).toEqual([]);
      const three = step(inWork(`"mail" = { url = "${V}" }`), two);
      expect(three.store.at(V).keyword).toBe("m");
      // And no other line takes it.
      const four = step(inWork(`"mail" = { url = "${V}" }`, evil), three);
      expect(four.store.at(V).keyword).toBe("m");
      expect(four.store.at(U).keyword).toBe(null);
      expect(four.p.metaWarnings).toEqual([
        { line: 3, message: `keyword m belongs to ${V}; not set` },
      ]);
      // Nor after the line named it and now names another one.
      const five = step(inWork(`"mail" = { url = "${V}", keyword = "z" }`, evil), one);
      expect(five.store.at(U).keyword).toBe(null);
      expect(five.store.at(V).keyword).toBe("m");
    }
    // A keyword the file set itself is the file's: it goes with the line's next edit.
    const set = load(inWork(`"mail" = { url = "${V}", keyword = "k" }`), { places: tree });
    expect(set.base.fileKeywords).toEqual([{ keyword: "k", url: V }]);
    const own = load(inWork(`"mail" = { url = "${V}" }`), { ...set, places: set.tree });
    expect(own.store.at(V).keyword).toBe(null);
  });

  test("diff: a keyword with POST data is never in the operations", () => {
    const store = new Store({ [U]: { keyword: "form", post: "q=%s" } });
    const none = load(inWork(`"a" = { url = "${U}" }`, `"b" = "${V}"`), { store });
    expect(none.p.metaOps).toEqual([]);
    const beside = load(inWork(`"a" = { url = "${U}", keyword = "g" }`), { store });
    expect(beside.store.at(U)).toEqual({ keyword: "g", tags: [], post: "form" });
    // The same word without its POST data would replace it, even on the same URL.
    const same = load(inWork(`"a" = { url = "${U}", keyword = "form" }`), { store });
    expect(same.store.at(U).post).toBe("form");
    expect(same.p.metaWarnings).toEqual([
      { line: 2, message: `keyword form belongs to ${U}; not set` },
    ]);
  });

  test("diff: the last bookmark of a URL takes its owned tags with it", () => {
    const text = inWork(
      `"a" = { url = "${U}", keyword = "g", tags = ["x"] }`,
      `"b" = { url = "${V}", keyword = "h", tags = ["y"] }`,
      '"c" = "https://c.example/"',
    );
    const one = load(text, {
      places: emptyPlaces([bm("out", "Outside", V) as never]),
      store: new Store({ "https://c.example/": { tags: ["theirs"] } }),
    });
    const s = one.store.clone();
    s.tags.set(U, ["x", "library"]);
    const two = load(inWork(), { places: one.tree, store: s, base: one.base });
    // Only the tags the line owned go; a URL another bookmark still has keeps its tags, and a
    // string line's tags were never Vimma's. The file's keyword goes with its line (Behaviour 10).
    expect(two.store.at(U)).toEqual({ keyword: null, tags: ["library"] });
    expect(two.store.at(V)).toEqual({ keyword: null, tags: ["y"] });
    expect(two.store.at("https://c.example/").tags).toEqual(["theirs"]);
    // So do a removed table's.
    const gone = metaPlan("", { places: one.tree, store: one.store, base: one.base });
    expect(applyPlan(one.tree, one.store, gone).store.at(U).tags).toEqual([]);
  });

  test("diff: a paused table and a question change no keyword and no tag", () => {
    const text = inWork(`"a" = { url = "${U}", keyword = "g" }`);
    const one = load(text);
    const s = new Store();
    const held = metaPlan(text, {
      places: one.tree,
      store: s,
      base: one.base,
      hold: new Set(["work"]),
    });
    expect(held.metaOps).toEqual([]);
    // Its entries are kept; the keyword Places has no more is the file's no longer.
    expect(one.base.fileKeywords).toEqual([{ keyword: "g", url: U }]);
    expect(held.base).toEqual({ tables: one.base.tables });
    const ask = metaPlan(text, {
      places: work(bm("z", "z", "https://z.example/")),
      store: s,
      approved: null,
    });
    expect(ask.ask).not.toBeNull();
    expect([ask.metaOps, ask.metaWarnings, ask.adoptMeta]).toEqual([[], [], []]);
  });

  test("the base keeps keywords and tags, and one that is damaged is not read", () => {
    const { base } = load(inWork(`"a" = { url = "${U}", keyword = "g", tags = ["x"] }`));
    const stored = { version: 1 as const, source: "bookmarks.toml" as const, tables: base.tables };
    expect(base.tables[0]?.entries[0]?.meta).toEqual({ owned: true, keyword: "g", tags: ["x"] });
    expect(parseBase(formatBase(stored))).toEqual(stored);
    for (const meta of [
      3,
      {},
      { owned: true, keyword: 3, tags: [] },
      { owned: 1, keyword: null, tags: [] },
      { owned: true, keyword: null, tags: [3] },
      { owned: true, keyword: null, tags: [], places: 3 },
    ]) {
      const bad = structuredClone(stored) as unknown as {
        tables: { entries: { meta: unknown }[] }[];
      };
      bad.tables[0]!.entries[0]!.meta = meta;
      expect(parseBase(JSON.stringify(bad)), JSON.stringify(meta)).toBeNull();
    }
  });

  test("a keyword or tag the file refuses is left in Places", () => {
    const store = new Store({ [U]: { keyword: "g.h", tags: ["x", "a\u202eb"] } });
    const tree = work(bm("a", "a", U));
    const one = load(inWork(`"a" = { url = "${U}" }`), { places: tree, store });
    expect(one.store.at(U).keyword).toBe("g.h");
    const two = load(inWork(`"a" = { url = "${U}", tags = ["y"] }`), {
      places: one.tree,
      store: one.store,
      base: one.base,
    });
    expect(two.store.at(U)).toEqual({ keyword: "g.h", tags: ["a\u202eb", "y"] });
  });
});
