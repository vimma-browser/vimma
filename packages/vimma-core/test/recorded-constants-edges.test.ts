// The edges of the constants filter that the broader tests in recorded-constants.test.ts do not
// hold one at a time (docs/specs/recorded-apis.md behaviours 56 to 58, decisions 39, 61 and 68).
import { describe, expect, test } from "vitest";
import {
  ConstantsTracker,
  OriginValues,
  formRefused,
  keptBodyType,
  keptMediaType,
  nameRefused,
} from "../src/api/recorded-constants.ts";

describe("test 3 by name: the edges", () => {
  test("an empty name or one that is no text is refused", () => {
    expect(nameRefused("")).toBe(true);
    expect(nameRefused(7 as unknown as string)).toBe(true);
  });

  test("a word is found across the marks between a name's letters", () => {
    // `custo_mer` holds no word of test 3 whole, but its letters spell `customer`.
    expect(nameRefused("custo_mer")).toBe(true);
    // `ve-rif-code` spells `verifcode` once its marks are dropped.
    expect(nameRefused("ve-rif-code")).toBe(true);
  });

  test("a word beside which a code is a credential's needs the code", () => {
    expect(nameRefused("giftWrap")).toBe(false);
    expect(nameRefused("giftCode")).toBe(true);
  });
});

describe("test 4 by form: the edges", () => {
  test("an address's @ is refused however short, and a value that is no text", () => {
    expect(formRefused("a@b", "x")).toBe(true);
    expect(formRefused(7 as unknown as string, "x")).toBe(true);
  });

  test("a long run is a token's only with capitals, small letters and digits", () => {
    // Small letters, a mark and two digits: no capital, so no token.
    expect(formRefused("abcdefghij_klmnopq12", "x")).toBe(false);
    // Capitals and small letters without a digit.
    expect(formRefused("ABCDEFGHIJklmnopqrst", "x")).toBe(false);
    // Capitals and digits without a small letter.
    expect(formRefused("ABCDEFGHIJKLMNOPQR12", "x")).toBe(false);
  });
});

describe("test 2 by origin: the edges", () => {
  test("a value shorter than 8 or no text is not held", () => {
    const origin = new OriginValues();
    origin.add("short");
    origin.add(12345678);
    expect(origin.taints("ashorter")).toBe(false);
    expect(origin.taints("12345678")).toBe(false);
  });

  test("a value of exactly 8 is compared, inside a held one and past the bound", () => {
    const origin = new OriginValues();
    origin.add("abcdefghij");
    expect(origin.taints("bcdefghi")).toBe(true);
    const full = new OriginValues({ max: 1 });
    full.add("aaaaaaaa1");
    full.add("aaaaaaaa2");
    expect(full.taints("zzzzzzzz")).toBe(true);
    expect(full.taints("zzzzzzz")).toBe(false);
  });
});

describe("behaviour 56: a media type's edges", () => {
  const accept = (value: string) => keptMediaType(value, { list: true });

  test("a word of 20 characters and a type of 128 are kept", () => {
    const twenty = `application/${"abcdefghij".repeat(2)}`;
    expect(keptMediaType(twenty, { list: false })).toBe(twenty);
    expect(keptMediaType(`${twenty}x`, { list: false })).toBe(null);
    const long = [...Array(7).fill("application/abc"), "application/abcd"].join(",");
    expect(long).toHaveLength(128);
    expect(accept(long)).toBe(long);
    expect(accept(`${long}e`)).toBe(null);
  });

  test("only the spaces at a range's start and beside a `;` are dropped", () => {
    // A space inside a type or a parameter is no token's.
    expect(accept("a/b,text /html")).toBe(null);
    expect(accept("a/b;x =1")).toBe(null);
    expect(accept("a /b;x=1")).toBe(null);
    // Every space of a run is dropped.
    expect(accept("a/b,  text/html")).toBe("a/b,text/html");
    expect(accept("a/b;  x=1")).toBe("a/b;x=1");
    expect(accept("a/b  ;x=1")).toBe("a/b;x=1");
  });
});

describe("keptBodyType: the edges", () => {
  test("a body's type is one range, never a list that hides a second", () => {
    expect(keptBodyType("application/json;x=1,text/plain", "json")).toBe(null);
  });

  test("a +json type is application's whole type and ends in +json", () => {
    expect(keptBodyType("application/x.shop+json", "json")).toBe("application/x.shop+json");
    expect(keptBodyType("xapplication/x.shop+json", "json")).toBe(null);
    expect(keptBodyType("application/x.shop+jsonx", "json")).toBe(null);
  });

  test("text is text/plain alone", () => {
    expect(keptBodyType("text/plain", "text")).toBe("text/plain");
    expect(keptBodyType("text/html", "text")).toBe(null);
  });
});

describe("ConstantsTracker: one rule at a time", () => {
  type Req = Parameters<ConstantsTracker["request"]>[0];
  type Param = [string, unknown, "query" | "json"];
  /** kept() after each of `reqs` was sent `times` times, on shop.example unless it says. */
  const track = (reqs: Partial<Req>[], times = 3, writes: string[] = []) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (let i = 0; i < times; i++) {
      for (const r of reqs) t.request({ host: "shop.example", headers: [], params: [], ...r });
    }
    return t.kept(new Map(), new Set(writes));
  };
  const params = (...list: Param[]): Partial<Req> => ({ params: list });

  test("a header's names are one when their lower case is", () => {
    // `ß` is `SS` in upper case but stays itself in lower case: `X-SS` is a name of its own.
    const two = {
      headers: [
        ["X-ß", "a"],
        ["X-SS", "b"],
      ],
    } as Partial<Req>;
    expect(track([two]).headers).toContainEqual(["X-SS", "b"]);
  });

  test("a header sent twice in one request, once with a value no test passes, is not kept", () => {
    const two = {
      headers: [
        ["X-Shop", "fi"],
        ["X-Shop", "f i"],
      ],
    } as Partial<Req>;
    expect(track([two]).headers).toEqual([]);
  });

  test("a header's name refused in a later spelling of one request is refused", () => {
    const both = {
      headers: [
        // The first spelling passes test 3, so it is the name kept() judges again.
        ["x-cartid", "abc"],
        ["X-CartId", "abc"],
      ],
    } as Partial<Req>;
    expect(track([both]).headers).toEqual([]);
  });

  test("one request's JSON text and number of one name are two values", () => {
    expect(track([params(["region", "5", "json"], ["region", 5, "json"])]).defaults).toEqual([]);
  });

  test("one request's two equal JSON values of one name are one value", () => {
    expect(track([params(["region", "5", "json"], ["region", "5", "json"])]).defaults).toEqual([
      ["region", "5"],
    ]);
  });

  test("a JSON false is kept as false", () => {
    expect(track([params(["inStock", false, "json"])]).defaults).toEqual([["inStock", false]]);
  });

  test("a query's text agrees with another host's JSON value; two JSON types do not agree", () => {
    const on = (host: string, value: unknown, from: "query" | "json") => ({
      host,
      params: [["region", value, from]] as Param[],
    });
    expect(
      track([on("a.shop.example", "1", "query"), on("b.shop.example", "1", "json")]).defaults,
    ).toEqual([["region", "1"]]);
    expect(
      track([on("a.shop.example", "1", "json"), on("b.shop.example", 1, "json")]).defaults,
    ).toEqual([]);
  });

  test("a value one host sent in a write's body alone is kept when another's read sent it", () => {
    const sent = [
      { host: "a.shop.example", op: "w", params: [["region", "1", "json"]] as Param[] },
      { host: "b.shop.example", op: "r", params: [["region", "1", "query"]] as Param[] },
    ];
    expect(track(sent, 3, ["w"]).defaults).toEqual([["region", "1"]]);
  });

  test("a query's text and a body's number of one request are the number, in either order", () => {
    expect(track([params(["region", "5", "query"], ["region", 5, "json"])]).defaults).toEqual([
      ["region", 5],
    ]);
    expect(track([params(["region", 5, "json"], ["region", "5", "query"])]).defaults).toEqual([
      ["region", 5],
    ]);
  });
});

describe("ConstantsTracker: the bounds on names", () => {
  const names = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i): [string, unknown, "query"] => [
      `${prefix}${i}`,
      "x",
      "query",
    ]);
  const send = (t: ConstantsTracker, host: string, params: [string, unknown, "query"][]) =>
    t.request({ host, headers: [], params });

  test("1024 names across hosts are followed; the 4096th unfollowed one still keeps values", () => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (const host of ["a", "b", "c", "d"]) {
      for (let k = 0; k < 3; k++) send(t, `${host}.shop.example`, names("p", 256));
    }
    expect(t.kept().defaults).toHaveLength(16);
    // Past a host's 256 names, 4096 are remembered as unfollowed and values are still kept.
    send(t, "a.shop.example", names("u", 4096));
    expect(t.kept().defaults).toHaveLength(16);
    // One more, and nothing is kept.
    send(t, "a.shop.example", [["late", "x", "query"]]);
    expect(t.kept()).toEqual({ headers: [], defaults: [], more: 0 });
  });
});

describe("ConstantsTracker: values kept per operation, merged by the description's id", () => {
  type Param = [string, unknown, "query" | "json"];
  type Sent = { op: string; params: Param[]; n: number };
  /**
   * kept() after each request was sent its `n` times; keys a1 and a2 are one operation `a`, and
   * `c` sends region 9 three times so that the service keeps no region.
   */
  const kept = (sent: Sent[], writes: string[] = []) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    const all: Sent[] = [...sent, { op: "c", params: [["region", "9", "query"]], n: 3 }];
    for (const { op, params, n } of all) {
      for (let i = 0; i < n; i++) t.request({ host: "shop.example", headers: [], params, op });
    }
    const idOf = new Map([
      ["a1", "a"],
      ["a2", "a"],
    ]);
    return t.kept(idOf, new Set(writes)).scoped;
  };
  const region = (op: string, value: unknown, from: "query" | "json", n = 2): Sent => ({
    op,
    params: [["region", value, from]],
    n,
  });

  test("the requests of the keys merged into one operation are counted together", () => {
    expect(kept([region("a1", "1", "query"), region("a2", "1", "query")])).toContainEqual([
      "region",
      "1",
      ["a"],
    ]);
  });

  test("keys merged into one operation with two values, or two types, keep none", () => {
    const scoped = (a2: Sent) => kept([region("a1", "1", "json", 3), a2]);
    expect(scoped(region("a2", "2", "json", 3))).toEqual([["region", "9", ["c"]]]);
    expect(scoped(region("a2", 1, "json", 3))).toEqual([["region", "9", ["c"]]]);
    // A query's text is any type's: it agrees with the body's.
    expect(scoped(region("a2", "1", "query", 3))).toContainEqual(["region", "1", ["a"]]);
  });

  test("a merged value takes the type a body gave it", () => {
    expect(kept([region("a1", "1", "query"), region("a2", 1, "json")])).toContainEqual([
      "region",
      1,
      ["a"],
    ]);
  });

  test("a merged key's writes' bodies are counted with the rest", () => {
    // Every request of `a` was a write's body: none of them a read's.
    expect(kept([region("a1", "1", "json"), region("a2", "1", "json")], ["a1", "a2"])).toEqual([
      ["region", "9", ["c"]],
    ]);
  });

  test("a query's text and a body's string of one name are two values of two operations", () => {
    expect(kept([region("q", "1", "query", 3), region("j", "1", "json", 3)])).toEqual([
      ["region", "1", ["q"]],
      ["region", "1", ["j"]],
      ["region", "9", ["c"]],
    ]);
  });
});

describe("ConstantsTracker: values kept per operation, their order and bounds", () => {
  type Param = [string, unknown, "query" | "json"];
  const send = (t: ConstantsTracker, op: string | undefined, params: Param[], n = 1) => {
    for (let i = 0; i < n; i++) {
      t.request({ host: "shop.example", headers: [], params, ...(op ? { op } : {}) });
    }
  };
  const fresh = () => new ConstantsTracker({ origin: new OriginValues() });

  test("the cap takes the values most requests carried, of the service and per operation", () => {
    const t = fresh();
    send(
      t,
      undefined,
      Array.from({ length: 16 }, (_, i): Param => [`s${String(i).padStart(2, "0")}`, "x", "query"]),
      3,
    );
    send(t, "a", [["region", "1", "query"]], 4);
    send(t, "c", [["region", "9", "query"]], 3);
    const kept = t.kept();
    // region 1 (4 requests) first, then region 9 before s00 by name among those of three.
    expect(kept.scoped).toEqual([
      ["region", "1", ["a"]],
      ["region", "9", ["c"]],
    ]);
    expect(kept.defaults.map(([name]) => name)).toEqual(
      Array.from({ length: 14 }, (_, i) => `s${String(i).padStart(2, "0")}`),
    );
    expect(kept.more).toBe(2);
  });

  test("an operation's ids and the ids that carried a name are in order", () => {
    const t = fresh();
    send(t, "z", [["region", "1", "query"]], 3);
    send(t, "b", [["region", "1", "query"]], 3);
    send(t, "c", [["region", "9", "query"]], 3);
    const kept = t.kept();
    expect(kept.scoped).toEqual([
      ["region", "1", ["b", "z"]],
      ["region", "9", ["c"]],
    ]);
    expect(kept.carried).toEqual([["region", ["b", "c", "z"]]]);
  });

  test("a name unfollowed on a host is not kept with any operation", () => {
    const t = fresh();
    send(
      t,
      undefined,
      Array.from({ length: 256 }, (_, i): Param => [`n${i}`, "x", "query"]),
    );
    send(t, "a", [["region", "1", "query"]], 3);
    send(t, "c", [["region", "9", "query"]], 3);
    expect(t.kept().scoped).toBeUndefined();
  });

  test("1024 names of operations are followed; past them, nothing is kept per operation", () => {
    const t = fresh();
    send(t, "a", [["region", "1", "query"]], 3);
    send(t, "c", [["region", "9", "query"]], 3);
    send(
      t,
      "b",
      Array.from({ length: 1022 }, (_, i): Param => [`n${i}`, "x", "query"]),
    );
    expect(t.kept().scoped).toHaveLength(2);
    send(t, "b", [["late", "x", "query"]]);
    expect(t.kept().scoped).toBeUndefined();
  });
});

describe("ConstantsTracker: one request of an operation, and values outside operations", () => {
  type Param = [string, unknown, "query" | "json"];
  type Sent = { op?: string; params: Param[]; n: number };
  /** scoped after each request was sent its `n` times; `c` sends region 9 three times. */
  const scoped = (sent: Sent[], writes: string[] = [], idOf = new Map<string, string>()) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (const { op, params, n } of [
      ...sent,
      { op: "c", params: [["region", "9", "query"]] as Param[], n: 3 },
    ]) {
      for (let i = 0; i < n; i++) {
        t.request({ host: "shop.example", headers: [], params, ...(op ? { op } : {}) });
      }
    }
    return t.kept(idOf, new Set(writes)).scoped;
  };
  const c: [string, unknown, string[]] = ["region", "9", ["c"]];

  test("a value no test passes beside another in one request keeps none, in either order", () => {
    const one = (...params: Param[]) => scoped([{ op: "b", params, n: 3 }]);
    expect(one(["region", "a b", "query"], ["region", "1", "query"])).toEqual([c]);
    expect(one(["region", "1", "query"], ["region", "a b", "query"])).toEqual([c]);
  });

  test("a body's number beside a query's text in one request is the number, either way", () => {
    const one = (...params: Param[]) => scoped([{ op: "b", params, n: 3 }]);
    expect(one(["region", 2, "json"], ["region", "2", "query"])).toContainEqual([
      "region",
      2,
      ["b"],
    ]);
    expect(one(["region", "2", "query"], ["region", 2, "json"])).toContainEqual([
      "region",
      2,
      ["b"],
    ]);
  });

  test("a query's text after an operation's number agrees with it", () => {
    expect(
      scoped([
        { op: "b", params: [["region", 2, "json"]], n: 1 },
        { op: "b", params: [["region", "2", "query"]], n: 2 },
      ]),
    ).toContainEqual(["region", 2, ["b"]]);
  });

  test("a write that sent a name in its query and its body sent it as a read would", () => {
    const both: Param[] = [
      ["region", "1", "query"],
      ["region", "1", "json"],
    ];
    expect(scoped([{ op: "w", params: both, n: 3 }], ["w"])).toContainEqual(["region", "1", ["w"]]);
  });

  test("a write that sent a value once in its query keeps it with the write", () => {
    expect(
      scoped(
        [
          { op: "w", params: [["region", "1", "json"]], n: 2 },
          { op: "w", params: [["region", "1", "query"]], n: 1 },
        ],
        ["w"],
      ),
    ).toContainEqual(["region", "1", ["w"]]);
    // The same when the write's body is one key of an operation and its query another.
    expect(
      scoped(
        [
          { op: "a1", params: [["region", "1", "query"]], n: 2 },
          { op: "a2", params: [["region", "1", "json"]], n: 1 },
        ],
        ["a2"],
        new Map([
          ["a1", "a"],
          ["a2", "a"],
        ]),
      ),
    ).toContainEqual(["region", "1", ["a"]]);
  });

  test("a JSON text and a JSON number of one name are two values of two operations", () => {
    expect(
      scoped([
        { op: "a", params: [["region", "1", "json"]], n: 3 },
        { op: "b", params: [["region", 1, "json"]], n: 3 },
      ]),
    ).toEqual([["region", "1", ["a"]], ["region", 1, ["b"]], c]);
  });

  test("a request outside the operations refuses another value, not the one it sent", () => {
    expect(
      scoped([
        { params: [["region", "1", "query"]], n: 1 },
        { op: "a", params: [["region", "1", "query"]], n: 3 },
      ]),
    ).toEqual([["region", "1", ["a"]]]);
  });

  test("a query's value that is no text is never kept, nor one with another's text", () => {
    expect(
      scoped([
        { op: "a", params: [["region", 5, "query"]], n: 3 },
        { op: "b", params: [["region", "5", "query"]], n: 3 },
      ]),
    ).toEqual([["region", "5", ["b"]], c]);
  });

  test("clear() forgets the names unfollowed, outside the operations and past the bound", () => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    const send = (op: string | undefined, params: Param[], n = 1) => {
      for (let i = 0; i < n; i++) {
        t.request({ host: "shop.example", headers: [], params, ...(op ? { op } : {}) });
      }
    };
    send(
      undefined,
      Array.from({ length: 256 }, (_, i): Param => [`n${i}`, "x", "query"]),
    );
    send(undefined, [["region", "2", "query"]]);
    send(
      "b",
      Array.from({ length: 1030 }, (_, i): Param => [`m${i}`, "x", "query"]),
    );
    t.clear();
    send("a", [["region", "1", "query"]], 3);
    send("c", [["region", "9", "query"]], 3);
    expect(t.kept().scoped).toEqual([["region", "1", ["a"]], c]);
  });
});
