// A recorded description's text and the checks its reader and callers make (docs/specs/
// recorded-apis.md behaviours 11, 17, 26 and 31), each held on its own: the order of its keys and
// lists, a site's host name, a batch's indexes, the age of a recording and a count of changes.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  changesWord,
  describedAge,
  descriptionText,
  isBatch,
  isOwnHost,
  readDescription,
  routeOf,
  siteProblem,
  type RecordedDescription,
  type RecordedOperation,
} from "../src/api/recorded-description.mjs";

const SHOP: RecordedDescription = JSON.parse(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
const PRODUCT = SHOP.operations.find((o) => o.id === "get-api-products-p1") as RecordedOperation;

/** The text of a description of `ops`, read back as JSON. */
const written = (...ops: RecordedOperation[]) =>
  JSON.parse(descriptionText({ ...SHOP, operations: ops })) as {
    operations: Record<string, unknown>[];
  };

describe("descriptionText", () => {
  test("paging names, query and header names are sorted; Accept and a type are written", () => {
    const op = {
      ...PRODUCT,
      query: ["z", "a"],
      paging: ["page", "offset"],
      headers: ["X-B", "X-A"],
      accept: "application/vnd.shop+json",
      contentType: "application/json; charset=utf-8",
    } as RecordedOperation;
    const [out] = written(op).operations;
    expect(out).toMatchObject({
      query: ["a", "z"],
      paging: ["offset", "page"],
      headers: ["X-A", "X-B"],
      accept: "application/vnd.shop+json",
      contentType: "application/json; charset=utf-8",
    });
    expect(Object.keys(out ?? {}).slice(8, 13)).toEqual([
      "query",
      "paging",
      "headers",
      "accept",
      "contentType",
    ]);
  });

  test("without paging names, Accept or a type, none is written", () => {
    const [out] = written({ ...PRODUCT, paging: [] } as RecordedOperation).operations;
    expect(Object.keys(out ?? {})).not.toContain("paging");
    expect(Object.keys(out ?? {})).not.toContain("accept");
    expect(Object.keys(out ?? {})).not.toContain("contentType");
  });

  test("a form body is written by its type and its sorted fields", () => {
    const op = {
      ...PRODUCT,
      body: { type: "form", fields: { z: "string", a: "string" } },
    } as RecordedOperation;
    const [out] = written(op).operations;
    expect(out?.body).toEqual({ type: "form", fields: { a: "string", z: "string" } });
    expect(Object.keys((out?.body as object) ?? {})).toEqual(["type", "fields"]);
  });

  test("a page storage source is written with its field when it has one", () => {
    const op = {
      ...PRODUCT,
      derivedParams: [
        { in: "query", name: "a", from: { storage: "s", host: "www.shop.example", field: "f" } },
        { in: "query", name: "b", from: { storage: "s", host: "www.shop.example" } },
      ],
    } as RecordedOperation;
    const [out] = written(op).operations;
    expect(out?.derivedParams).toEqual([
      { in: "query", name: "a", from: { storage: "s", host: "www.shop.example", field: "f" } },
      { in: "query", name: "b", from: { storage: "s", host: "www.shop.example" } },
    ]);
  });

  test("operations are written by id in code order", () => {
    const ids = ["b", "B", "a-1", "a"];
    const out = written(...ids.map((id) => ({ ...PRODUCT, id }) as RecordedOperation));
    expect(out.operations.map((o) => o.id)).toEqual(["B", "a", "a-1", "b"]);
  });
});

describe("isBatch", () => {
  test("every index from 0, in any order, at most 100", () => {
    expect(isBatch(["1", "0", "2"])).toBe(true);
    expect(isBatch(["10", "9", ...Array.from({ length: 9 }, (_, i) => String(i))])).toBe(true);
    expect(isBatch(Array.from({ length: 100 }, (_, i) => String(i)))).toBe(true);
    expect(isBatch(Array.from({ length: 101 }, (_, i) => String(i)))).toBe(false);
    expect(isBatch([])).toBe(false);
    expect(isBatch(["1", "2"])).toBe(false);
  });
});

describe("siteProblem", () => {
  test.each([
    ["", 'site "" is not a host name'],
    [5, "site 5 is not a host name"],
    ["Shop.example", 'site "Shop.example" is not in lower case'],
    ["shop", 'site "shop" is not a host name with a dot'],
    ["shop..example", 'site "shop..example" is not a host name'],
    ["shop.123", 'site "shop.123" is an IP address'],
    ["shop.0x", 'site "shop.0x" is an IP address'],
    ["shop.0x1f", 'site "shop.0x1f" is an IP address'],
    ["shop.1example", null],
    ["shop.0xzz", null],
    ["123.shop.example", null],
    ["shop.localhost", 'site "shop.localhost" is a local name'],
  ])("%s", (site, problem) => {
    expect(siteProblem(site)).toBe(problem);
  });

  test("a host name of 253 characters is one, of 254 it is not, and a long one is cut", () => {
    const label = "a".repeat(63);
    const at253 = `${label}.${label}.${label}.${"b".repeat(61)}`;
    expect(at253).toHaveLength(253);
    expect(siteProblem(at253)).toBeNull();
    const at254 = `${label}.${label}.${label}.${"b".repeat(62)}`;
    expect(siteProblem(at254)).toBe(
      `site ${JSON.stringify(at254).slice(0, 60)}… is longer than a host name can be`,
    );
  });
});

describe("isOwnHost and routeOf", () => {
  test("only the site and its subdomains, in lower case", () => {
    expect(isOwnHost("shop.example", "api.shop.example")).toBe(true);
    expect(isOwnHost("shop.example", "API.shop.example")).toBe(false);
    expect(isOwnHost("shop.example", 5 as never)).toBe(false);
    expect(isOwnHost("shop", "api.shop")).toBe(false);
  });

  test("the www host is shown as the site", () => {
    const op = { method: "GET", host: "www.shop.example", path: "/a" };
    expect(routeOf(op, "shop.example")).toEqual(["GET", "/a", ""]);
    expect(routeOf({ ...op, host: "api.shop.example" }, "shop.example")).toEqual([
      "GET",
      "api.shop.example/a",
      "",
    ]);
  });
});

describe("changesWord and describedAge", () => {
  test("thousands are grouped by three", () => {
    expect(changesWord(1)).toBe("1 change, asked each time");
    expect(changesWord(999)).toBe("999 changes, asked each time");
    expect(changesWord(1000)).toBe("1,000 changes, asked each time");
    expect(changesWord(1234567)).toBe("1,234,567 changes, asked each time");
  });

  test("a day that is not one reads as no age", () => {
    for (const day of ["2026-02-30", "2026-13-01", "2025-02-29", 5]) {
      expect(describedAge({ recorded: day as string }, "2026-12-07"), String(day)).toBe(0);
    }
    expect(describedAge({ recorded: "2026-11-07" }, "2026-02-30")).toBe(0);
    expect(describedAge({ recorded: "2024-02-29" }, "2024-03-01")).toBe(1);
  });
});

describe("readDescription refuses a host of another kind", () => {
  test.each([
    ["an address", "shop.123"],
    ["a local name", "shop.localhost"],
  ])("%s as an operation's host", (_, host) => {
    const text = descriptionText({ ...SHOP, operations: [{ ...PRODUCT, host }] });
    expect(readDescription(text)).toHaveProperty("error");
  });
});
