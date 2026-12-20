// Fuzzing the keywords and tags of a bookmark's line (docs/specs/bookmarks-tags-keywords.md): the
// file and Places change at random, the merge writes Places' changes and the plan brings Places to
// the file. Whatever the changes, the file stays one the mirror reads, a keyword outside the file
// and one with POST data stay where they are, and the next run finds nothing to do.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { mergeOutside } from "../../src/config/bookmarks-merge.ts";
import { parseBookmarksFile } from "../../src/config/bookmarks-file.ts";
import { bm, places } from "../bookmarks-merge-fixtures.ts";
import { Store, applyPlan, load, plan } from "../bookmarks-meta-fixtures.ts";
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
  ),
);
const file = fc.tuple(fc.array(value, { maxLength: 4 }), fc.array(value, { maxLength: 3 }));

const toText = (tables: readonly (readonly (typeof value extends fc.Arbitrary<infer T> ? T : never)[])[]) =>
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
        fc.property(file, file, outside, outside, fc.boolean(), (a, b, before, after, all) => {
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

          let text = second;
          let base = one.base;
          if (all) {
            const m = within(500, () =>
              mergeOutside({
                text: second,
                source: "bookmarks.toml",
                base,
                places: one.tree,
                bookmarklets: "none",
                meta: s.meta(),
              }),
            );
            if (!m.ok) throw new Error(m.error);
            text = m.text ?? second;
            base = m.base;
          }
          expect(parseBookmarksFile(text, { meta: true }).errors).toEqual([]);
          const p = within(500, () => plan(text, { places: one.tree, store: s, base }));
          const done = applyPlan(one.tree, s, p.ops, p.metaOps);
          expect(done.store.at(OUTSIDE)).toEqual({ keyword: "out", tags: ["theirs"] });
          const form = done.store.keywords.get("form");
          if (form) expect(form.postData).toBe("q=%s");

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
        }),
      ),
    FUZZ_TIMEOUT,
  );
});
