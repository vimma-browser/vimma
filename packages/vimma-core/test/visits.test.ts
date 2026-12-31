// visits() counts the work code does, for checks of linear time that no machine load can fail.
import { describe, expect, test } from "vitest";
import { visits } from "./visits.ts";

describe("visits", () => {
  test("counts each element an array method reads and each step of an iterator", () => {
    const list = [1, 2, 3, 4];
    expect(visits(() => list.map((x) => x))).toBe(4);
    expect(visits(() => [...list])).toBe(4);
    const set = new Set(list);
    expect(visits(() => [...set])).toBe(4);
    let i = 0;
    expect(
      visits(() => {
        for (; i < list.length; i++);
      }),
    ).toBe(0);
  });

  test("counts each lookup in a Map or a Set, so a search by key shows as the steps it takes", () => {
    const taken = new Set(["a", "a (2)", "a (3)"]);
    const free = (from: number) => {
      let n = from;
      while (taken.has(`a (${n})`)) n++;
      return n;
    };
    expect(visits(() => free(2))).toBe(3);
    expect(visits(() => free(4))).toBe(1);
    const map = new Map<string, number>();
    expect(
      visits(() => {
        map.set("k", 1);
        map.get("k");
        map.has("k");
        map.delete("k");
      }),
    ).toBe(4);
    expect(
      visits(() => {
        taken.add("b");
        taken.delete("b");
      }),
    ).toBe(2);
  });

  test("a scan by lookup inside a loop counts as the square of its length", () => {
    // uniqueNamer without its memory of the next free number: each name searches from 2.
    const name = (n: number) => {
      const taken = new Set<string>();
      for (let i = 0; i < n; i++) {
        let k = 2;
        while (taken.has(`x (${k})`)) k++;
        taken.add(`x (${k})`);
      }
    };
    expect(visits(() => name(800))).toBeGreaterThan(8 * 8 * visits(() => name(100)) * 0.9);
  });

  test("leaves the prototypes as they were, also when the work throws", () => {
    const patched: [object, (string | symbol)[]][] = [
      [Array.prototype, ["map", "sort", "values", "keys", "entries", Symbol.iterator]],
      [
        Map.prototype,
        ["get", "has", "set", "delete", "values", "keys", "entries", Symbol.iterator],
      ],
      [Set.prototype, ["has", "add", "delete", "values", "keys", "entries", Symbol.iterator]],
    ];
    const before = patched.flatMap(([target, keys]) =>
      keys.map((key) => Object.getOwnPropertyDescriptor(target, key)),
    );
    expect(() =>
      visits(() => {
        throw new Error("x");
      }),
    ).toThrow("x");
    const after = patched.flatMap(([target, keys]) =>
      keys.map((key) => Object.getOwnPropertyDescriptor(target, key)),
    );
    expect(after).toEqual(before);
  });
});
