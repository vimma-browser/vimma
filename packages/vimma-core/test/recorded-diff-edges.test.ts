// Edges of the diff of a new recording against a kept service (docs/specs/recorded-apis.md
// behaviours 30 and 60, security RA13): a part with no value compares as one whose value is
// null, a kept value's list skips what is not a change, and a diff whose id lists are missing
// narrows nothing, whatever the ids are named.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  callShape,
  diffText,
  droppedRelabels,
  narrowedOnly,
  narrowedReadOps,
} from "../src/api/recorded-diff.ts";
import type { RecordedDiff } from "../src/api/recorded-diff.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";

const shop = (): RecordedDescription =>
  JSON.parse(
    readFileSync(new URL("fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );
const none = { added: [], gone: [], changed: [], onlyGone: [] };

describe("callShape", () => {
  test("reads a part with no value as one whose value is null", () => {
    const without: Partial<RecordedOperation> = { ...shop().operations[0] };
    delete without.replyAlways;
    delete without.derived;
    const nulls = { ...without, replyAlways: null, derived: null };
    expect(callShape(without as unknown as RecordedOperation)).toBe(
      callShape(nulls as unknown as RecordedOperation),
    );
  });
});

describe("diffText's kept values", () => {
  test("skips an item that is not an object, even a function, which has a name", () => {
    const fn = Object.assign(() => 0, { table: "defaults", was: null, value: 7 });
    const values = [fn, { table: "defaults", name: "store", was: null, value: 7 }];
    expect(diffText({ ...none, values } as unknown as RecordedDiff)).toBe(
      "1 value the site sent every time: store 7 (new)",
    );
  });
});

describe("a diff without its id lists", () => {
  // Any id stays: one named like a placeholder as much as any other.
  const IDS = ["get-api-products-p1", "Stryker was here", "x"];

  test("narrows no id of only", () => {
    expect(narrowedOnly(IDS, { ...none, onlyGone: "x" } as unknown as RecordedDiff)).toEqual(IDS);
  });

  test("drops no read label", () => {
    const diff = { ...none, changed: null, gone: 1, added: {} } as unknown as RecordedDiff;
    expect(droppedRelabels(IDS, diff)).toEqual([]);
    expect(narrowedReadOps(IDS, diff)).toEqual(IDS);
  });

  test("names no label when read_ops is not a list", () => {
    const diff = { ...none, changed: IDS } as unknown as RecordedDiff;
    expect(droppedRelabels("x" as unknown as string[], diff)).toEqual([]);
  });
});
