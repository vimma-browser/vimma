/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/bookmarks-tags-keywords.md, Behaviour 16: a keyword or tag change that Places holds
// before its event has come is read as the last read showed it, unless a mark covers its URL.
import { describe, expect, test } from "vitest";
import { metaAfter, metaAsShown } from "../src/config/bookmarks-meta.ts";

import type { PlacesKeyword, PlacesMeta } from "../src/config/bookmarks-meta.ts";

const U = "https://a.example/";
const V = "https://b.example/";

const meta = (keywords: PlacesKeyword[], tags: [string, string[]][] = []): PlacesMeta => ({
  keywords,
  tags: new Map(tags),
});
/** A PlacesMeta as plain, sorted data, so that order does not matter. */
const plain = (m: PlacesMeta) => ({
  keywords: [...m.keywords].map((k) => `${k.keyword} ${k.url} ${k.postData ?? ""}`.trim()).sort(),
  tags: [...m.tags].map(([url, t]) => `${url} ${[...t].sort().join(",")}`).sort(),
});

describe("metaAsShown", () => {
  test("a URL whose keyword differs from the last read keeps the last read's", () => {
    const shown = meta([{ keyword: "g", url: U }]);
    const read = meta([
      { keyword: "g", url: U },
      { keyword: "p", url: V },
    ]);
    expect(plain(metaAsShown(read, shown, new Set()))).toEqual(plain(shown));
  });

  test("a URL whose tags differ keeps the last read's keyword and tags", () => {
    const shown = meta([{ keyword: "g", url: U }], [[U, ["a"]]]);
    const read = meta([{ keyword: "h", url: U }], [[U, ["a", "s"]]]);
    expect(plain(metaAsShown(read, shown, new Set()))).toEqual(plain(shown));
  });

  test("a removed tag and a removed keyword are kept as the last read had them", () => {
    const shown = meta([{ keyword: "g", url: U }], [[U, ["a", "b"]]]);
    const read = meta([], [[U, ["a"]]]);
    expect(plain(metaAsShown(read, shown, new Set()))).toEqual(plain(shown));
  });

  test("a URL a mark covers is read as Places has it", () => {
    const shown = meta([{ keyword: "g", url: U }], [[U, ["a"]]]);
    const read = meta(
      [
        { keyword: "g", url: U },
        { keyword: "p", url: V },
      ],
      [[U, ["a", "s"]]],
    );
    expect(plain(metaAsShown(read, shown, new Set([V])))).toEqual(
      plain(
        meta(
          [
            { keyword: "g", url: U },
            { keyword: "p", url: V },
          ],
          [[U, ["a"]]],
        ),
      ),
    );
  });

  test("the URLs a mark covers match whatever their spelling", () => {
    const shown = meta([]);
    const read = meta([{ keyword: "p", url: "https://B.example" }]);
    expect(plain(metaAsShown(read, shown, new Set([V])))).toEqual(plain(read));
  });

  test("a URL that did not change is read as Places has it, POST data and order aside", () => {
    const shown = meta(
      [
        { keyword: "f", url: U, postData: "q=%s" },
        { keyword: "g", url: U, postData: null },
      ],
      [[U, ["b", "a"]]],
    );
    const read = meta(
      [
        { keyword: "g", url: U, postData: "" },
        { keyword: "f", url: U, postData: "q=%s" },
      ],
      [[U, ["a", "b"]]],
    );
    expect(metaAsShown(read, shown, new Set())).toBe(read);
  });

  test("a keyword with other POST data is a change", () => {
    const shown = meta([{ keyword: "f", url: U, postData: "a=%s" }]);
    const read = meta([{ keyword: "f", url: U, postData: "b=%s" }]);
    expect(plain(metaAsShown(read, shown, new Set()))).toEqual(plain(shown));
  });

  test("a keyword that moved to a covered URL is not kept at the one it left", () => {
    const shown = meta([{ keyword: "k", url: U }]);
    const read = meta([{ keyword: "k", url: V }]);
    expect(plain(metaAsShown(read, shown, new Set([V])))).toEqual(plain(read));
  });

  test("an empty tag list is no tags", () => {
    const shown = meta([], [[U, []]]);
    const read = meta([]);
    expect(metaAsShown(read, shown, new Set())).toBe(read);
  });
});

describe("metaAfter", () => {
  test("a tag Places already has in another case is that tag, as tagURI takes it", () => {
    const before = meta([], [[U, ["foo"]]]);
    const tagged = metaAfter(before, { op: "tag", url: U, tags: ["Foo"], table: "t" });
    expect(metaAsShown(before, tagged, new Set())).toBe(before);
    const untagged = metaAfter(before, { op: "untag", url: U, tags: ["FOO"], table: "t" });
    expect(plain(untagged)).toEqual(plain(meta([])));
  });

  test("a keyword set replaces the word elsewhere and the URL's keyword without POST data", () => {
    const before = meta([
      { keyword: "k", url: V },
      { keyword: "old", url: U, postData: null },
      { keyword: "form", url: U, postData: "q=%s" },
    ]);
    const after = metaAfter(before, {
      op: "setKeyword",
      keyword: "k",
      url: U,
      table: "t",
      line: 2,
    });
    expect(plain(after)).toEqual(
      plain(
        meta([
          { keyword: "form", url: U, postData: "q=%s" },
          { keyword: "k", url: U, postData: null },
        ]),
      ),
    );
  });

  test("a keyword removed goes", () => {
    const before = meta([{ keyword: "k", url: U }]);
    expect(
      plain(metaAfter(before, { op: "removeKeyword", keyword: "k", url: U, table: "t" })),
    ).toEqual(plain(meta([])));
  });

  test("tags are added to and taken from the URL's, whatever its spelling", () => {
    const before = meta([], [["https://A.example", ["a", "b"]]]);
    const tagged = metaAfter(before, { op: "tag", url: U, tags: ["c", "a"], table: "t" });
    expect(plain(tagged)).toEqual(plain(meta([], [["https://A.example", ["a", "b", "c"]]])));
    const untagged = metaAfter(tagged, { op: "untag", url: U, tags: ["a", "b", "c"], table: "t" });
    expect(plain(untagged)).toEqual(plain(meta([])));
    const fresh = metaAfter(meta([]), { op: "tag", url: V, tags: ["x"], table: "t" });
    expect(plain(fresh)).toEqual(plain(meta([], [[V, ["x"]]])));
  });

  test("the last read is left as it was", () => {
    const before = meta([{ keyword: "k", url: U }], [[U, ["a"]]]);
    const copy = plain(before);
    metaAfter(before, { op: "tag", url: U, tags: ["b"], table: "t" });
    metaAfter(before, { op: "removeKeyword", keyword: "k", url: U, table: "t" });
    expect(plain(before)).toEqual(copy);
  });
});
