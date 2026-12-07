// What the notices of a new recording say (docs/specs/recorded-apis.md behaviour 60, decision
// 62), read narrowly: the kept values a `y` would not write, the stale ids a `n` keeps, and a diff
// that is not one Vimma made.
import { describe, expect, test } from "vitest";
import { diffText, keptAgainNotice, MAX_SHOWN_IDS } from "../src/api/recorded-diff.mjs";

const none = {
  added: [],
  gone: [],
  changed: [],
  onlyGone: [],
  media: [],
  cookie: "same",
  values: [],
  full: [],
  refused: [],
};

describe("diffText: values a y would not write", () => {
  test("a count of one or more of either table is named", () => {
    expect(
      diffText({
        ...none,
        full: [
          ["headers", 1],
          ["defaults", 2],
        ],
        refused: [["defaults", 1]],
      } as never),
    ).toBe(
      "1 value not written: [headers] is full · 2 values not written: [defaults] is full · " +
        "1 value not written: [defaults] refuses its name",
    );
  });

  test("a count that is none or not a count, or a table that is neither, is passed over", () => {
    for (const entry of [
      ["headers", 0],
      ["headers", -1],
      ["headers", 1.5],
      ["headers", "2"],
      ["cookies", 1],
    ]) {
      expect(diffText({ ...none, full: [entry] } as never), JSON.stringify(entry)).toBe(
        "no operation changed",
      );
    }
  });

  test("a value entry without a name is passed over", () => {
    const values = [null, 5, { table: "defaults", value: 1 }];
    expect(diffText({ ...none, values } as never)).toBe("no operation changed");
  });

  test("a diff that is no object names nothing, and does not throw", () => {
    expect(diffText(undefined as never)).toBe("no operation changed");
  });
});

describe("keptAgainNotice (decision 62)", () => {
  test("without stale ids, the kept description stays", () => {
    expect(keptAgainNotice("shop", [])).toBe("shop: the kept description stays");
    expect(keptAgainNotice("shop", undefined as never)).toBe("shop: the kept description stays");
  });

  test("names the stale ids, the first five, and counts the rest", () => {
    expect(keptAgainNotice("shop", ["get-a", "get-b"])).toBe(
      "shop: the kept description stays; still stale: get-a, get-b",
    );
    const ids = Array.from({ length: MAX_SHOWN_IDS + 2 }, (_, i) => `get-${i}`);
    expect(keptAgainNotice("shop", ids)).toBe(
      "shop: the kept description stays; still stale: get-0, get-1, get-2, get-3, get-4 and 2 more",
    );
    expect(keptAgainNotice("shop", ids.slice(0, MAX_SHOWN_IDS))).not.toContain("more");
  });

  test("an id that is no text is shown as text", () => {
    expect(keptAgainNotice("shop", [null, 5] as never)).toBe(
      'shop: the kept description stays; still stale: "", 5',
    );
  });
});
