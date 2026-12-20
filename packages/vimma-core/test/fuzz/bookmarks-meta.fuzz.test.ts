// Fuzzing the keywords and tags of a bookmark's line (docs/specs/bookmarks-tags-keywords.md): the
// file and Places change at random, the merge writes Places' changes and the plan brings Places to
// the file. Whatever the changes, the file stays one the mirror reads, a keyword outside the file
// and one with POST data stay where they are, and the next run finds nothing to do.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { mergeOutside } from "../../src/config/bookmarks-merge.ts";
import { parseBookmarksFile } from "../../src/config/bookmarks-file.ts";
import { bm, makeGuid, places, topFolder } from "../bookmarks-merge-fixtures.ts";
import { Store, applyPlan, load, metaOf, plan } from "../bookmarks-meta-fixtures.ts";
import { FUZZ_TIMEOUT, fuzz, within } from "./harness.ts";

const URLS = ["https://a.example/", "https://b.example/", "https://c.example/"];
const OUTSIDE = "https://outside.example/";
const keyword = fc.constantFrom("g", "h", "k", "bad.word");
const tags = fc.uniqueArray(fc.constantFrom("x", "Y", "z", "no,comma"), { maxLength: 3 });
const url = fc.constantFrom(...URLS);

/** A line's value: a URL, and null for a URL string. */
const value = fc.tuple(
  url,
  fc.option(
    fc.record({
      keyword: fc.option(fc.constantFrom("g", "h", "k", "out", "form")),
      tags: fc.uniqueArray(fc.constantFrom("x", "Y", "z"), { maxLength: 3 }),
    }),
    { freq: 2 },
  ),
);
const file = fc.tuple(fc.array(value, { maxLength: 4 }), fc.array(value, { maxLength: 3 }));

const toText = (
  tables: readonly (readonly (typeof value extends fc.Arbitrary<infer T> ? T : never)[])[],
) =>
  tables
    .map((lines, t) =>
      [
        `[bookmarks.${t ? "home" : "work"}]`,
        ...lines.map(([u, m], i) => {
          if (!m) return `"b${i}" = "${u}"`;
          const keys = [`url = "${u}"`];
          if (m.keyword) keys.push(`keyword = "${m.keyword}"`);
          if (m.tags.length) keys.push(`tags = ${JSON.stringify(m.tags)}`);
          return `"b${i}" = { ${keys.join(", ")} }`;
        }),
        "",
      ].join("\n"),
    )
    .join("\n");
const valid = (text: string) => !parseBookmarksFile(text, { meta: true }).errors.length;

/** A change of one of Places' bookmarks: renamed, its URL changed, removed, or one added. */
const moved = fc.array(
  fc.tuple(fc.constantFrom("rename", "url", "remove", "add"), fc.nat(), url, fc.boolean()),
  { maxLength: 3 },
);

/** A change in Places: a keyword given, a keyword taken, or a URL's tags set. */
const outside = fc.array(
  fc.oneof(
    fc.tuple(fc.constant("keyword" as const), url, keyword),
    fc.tuple(fc.constant("none" as const), url, keyword),
    fc.tuple(fc.constant("tags" as const), url, tags),
  ),
  { maxLength: 4 },
);

describe("bookmarks.toml keyword and tag fuzzing", () => {
  test(
    "keywords and tags of both sides merge to a file that reads, and settle",
    () =>
      fuzz(
        "bookmarks-meta-merge",
        fc.property(
          file,
          file,
          outside,
          outside,
          moved,
          fc.boolean(),
          (a, b, before, after, kids, all) => {
            const first = toText(a);
            const second = toText(b);
            if (!valid(first) || !valid(second)) return;
            const store = new Store({
              [OUTSIDE]: { keyword: "out", tags: ["theirs"] },
              [URLS[0] as string]: { keyword: "form", post: "q=%s" },
            });
            const change = (s: Store, changes: typeof before) => {
              for (const [what, u, v] of changes) {
                if (what === "tags") s.tags.set(u, [...v]);
                else if (what === "keyword") {
                  s.keywords.delete(v);
                  s.insert(v, u);
                } else s.keywords.delete(v);
              }
            };
            change(store, before);
            const start = places([bm("outside", "outside", OUTSIDE)]);
            // `load` checks that the first run settles.
            const one = load(first, { places: start, store });
            const s = one.store.clone();
            change(s, after);
            const tree = structuredClone(one.tree);
            for (const [what, n, u, home] of kids) {
              const dir = topFolder(tree, home ? "home" : "work")!;
              const list = (dir.children ??= []);
              const item = list[n % (list.length || 1)];
              if (what === "add") list.push(bm(makeGuid(), `new${n % 3}`, u));
              else if (!item) continue;
              else if (what === "rename") item.title = `named${n % 3}`;
              else if (what === "remove") list.splice(list.indexOf(item), 1);
              else {
                s.reassign(item.uri as string, u);
                item.uri = u;
              }
            }

            let text = second;
            let base = one.base;
            if (all) {
              const m = within(500, () =>
                mergeOutside({
                  text: second,
                  source: "bookmarks.toml",
                  base,
                  places: tree,
                  bookmarklets: "none",
                  meta: s.meta(),
                }),
              );
              if (!m.ok) throw new Error(m.error);
              text = m.text ?? second;
              base = m.base;
            }
            expect(parseBookmarksFile(text, { meta: true }).errors).toEqual([]);
            const p = within(500, () => plan(text, { places: tree, store: s, base }));
            // applyPlan checks that no operation names a keyword that has POST data.
            const done = applyPlan(tree, s, p.ops, p.metaOps);
            expect(done.store.at(OUTSIDE)).toEqual({ keyword: "out", tags: ["theirs"] });

            const again = plan(text, { places: done.tree, store: done.store, base: p.base });
            expect({ ops: again.ops, metaOps: again.metaOps }).toEqual({ ops: [], metaOps: [] });
            expect(again.outsideMeta).toEqual([]);
            if (all) {
              const m = mergeOutside({
                text,
                source: "bookmarks.toml",
                base: p.base,
                places: done.tree,
                bookmarklets: "none",
                meta: done.store.meta(),
              });
              expect(m.ok && m.text).toBeNull();
            }
          },
        ),
      ),
    FUZZ_TIMEOUT,
  );

  // Each oracle names one URL and one line, with the feature's rules as the user reads them.
  test(
    "no string line loses its keyword, no file edit is lost, and nothing private is written",
    () =>
      fuzz(
        "bookmarks-meta-owner",
        fc.property(
          fc.array(value, { minLength: 1, maxLength: 4 }),
          fc.array(fc.option(value), { minLength: 4, maxLength: 4 }),
          outside,
          fc.option(url),
          fc.boolean(),
          (lines, edits, changes, privateUrl, all) => {
            const edited = lines.map(([u, m], i): (typeof lines)[number] => [
              u,
              edits[i]?.[1] ?? m,
            ]);
            const first = toText([lines, []]);
            const second = toText([edited, []]);
            if (!valid(first) || !valid(second)) return;
            let { store: s, tree, base } = load(first);
            const guids = base.tables.flatMap((t) =>
              t.entries.filter((e) => e.url === privateUrl).map((e) => e.guid),
            );
            /** One run; under "all" the merge writes the file first. */
            const step = (text: string, putBackGuids: ReadonlySet<string>) => {
              let now = text;
              if (all) {
                const m = mergeOutside({
                  text,
                  source: "bookmarks.toml",
                  base,
                  places: tree,
                  bookmarklets: "none",
                  putBackGuids,
                  meta: s.meta(),
                });
                if (!m.ok) throw new Error(m.error);
                now = m.text ?? text;
                base = m.base;
              }
              const p = plan(now, { places: tree, store: s, base, putBackGuids });
              ({ tree, store: s } = applyPlan(tree, s, p.ops, p.metaOps));
              base = p.base;
              return now;
            };

            if (privateUrl !== null) {
              s.tags.set(privateUrl, [...(s.tags.get(privateUrl) ?? []), "secret"]);
              expect(step(first, new Set(guids))).not.toContain("secret");
            }
            for (const [what, u, v] of changes) {
              if (what === "tags") {
                const secret = (s.tags.get(u) ?? []).filter((t) => t === "secret");
                s.tags.set(u, [...v, ...secret]);
              } else {
                s.keywords.delete(v);
                if (what === "keyword") s.insert(v, u);
              }
            }
            const before = s.clone();
            const out = step(second, new Set());
            expect(out).not.toContain("secret");

            const owned = new Set(edited.flatMap(([u, m]) => (m ? [u] : [])));
            for (const [u] of edited) {
              if (owned.has(u)) continue;
              expect(s.at(u)).toEqual(before.at(u));
            }
            const now = metaOf(out) as Record<string, { keyword: string | null } | "url">;
            for (const [i, [, m]] of edited.entries()) {
              const was = lines[i]?.[1];
              if (!m || !was || m.keyword === was.keyword || m.keyword === null) continue;
              const at = now[`work:b${i}`];
              expect(at !== "url" && at?.keyword).toBe(m.keyword);
            }
          },
        ),
      ),
    FUZZ_TIMEOUT,
  );
});
