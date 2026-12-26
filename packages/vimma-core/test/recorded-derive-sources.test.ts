// Where a derived value may come from, read narrowly (docs/specs/recorded-apis.md behaviours 27,
// 63 and 71, decision 12): DerivedTracker fed directly, so that each rule is held on its own. A
// source is a callable read other than the operation itself, whose object reply names the field
// as a string, or a cookie, or (for a parameter) an entry of the page's storage; what it compares
// is bounded whatever a page sends.
import { describe, expect, test } from "vitest";
import {
  DerivedTracker,
  derivedParamValues,
  derivedSourceFields,
  derivedStorage,
  sentCookies,
  storageEntryOk,
  storageStrings,
  withoutDerivedFields,
  type JarCookie,
} from "../src/api/recorded-derive.ts";
import { comparatorOf, expectOrderSigns } from "./comparator.ts";
import type { DerivedParam, RecordedOperation } from "../src/api/recorded-description.ts";

const TOKEN = "tok-3f9a1c7e5b2d4a6c";
const OTHER = "tok-8e1d2c3b4a596877";
const HOST = "www.shop.example";

/** A recorded operation with the parts the tracker reads. */
function op(id: string, over: Partial<RecordedOperation> = {}): RecordedOperation {
  return {
    id,
    kind: "rest",
    read: true,
    callable: true,
    method: "GET",
    host: "shop.example",
    from: "shop.example",
    path: `/api/${id}`,
    query: [],
    headers: [],
    body: null,
    status: 200,
    replyTop: "object",
    reply: {},
    replyAlways: [],
    seen: 1,
    derived: [],
    ...over,
  } as RecordedOperation;
}

const tracker = () => new DerivedTracker({ cookieName: () => true });
const ids = (...keys: string[]) => new Map(keys.map((k) => [k, k]));

/** The session read whose reply holds TOKEN at `token`, and a write that sends it. */
function headerFrom(source: Partial<RecordedOperation>, reply: unknown = { token: TOKEN }) {
  const t = tracker();
  t.request({ op: "session", read: true, headers: [], cookie: "", reply });
  t.request({
    op: "add",
    read: false,
    headers: [["X-Token", TOKEN]],
    cookie: "",
    reply: undefined,
  });
  const operations = [
    op("session", { reply: { token: "string" }, ...source }),
    op("add", { read: false, method: "POST", headers: ["X-Token"] }),
  ];
  return t.sources(operations, ids("session", "add")).get("add");
}

describe("a header's source read", () => {
  test("a callable read whose object reply names the field as a string", () => {
    expect(headerFrom({})).toEqual([
      { header: "X-Token", from: { operation: "session", field: "token" } },
    ]);
    expect(headerFrom({ reply: { token: "string|null" } })).toHaveLength(1);
  });

  test("is never a write, an operation that cannot be called, or one that replied otherwise", () => {
    expect(headerFrom({ read: false })).toBeUndefined();
    expect(headerFrom({ callable: false })).toBeUndefined();
    expect(headerFrom({ replyTop: "array" })).toBeUndefined();
  });

  test("names the field as a string, at the path the reply held it", () => {
    expect(headerFrom({ reply: { token: "number" } })).toBeUndefined();
    expect(headerFrom({ reply: { other: "string" } })).toBeUndefined();
  });

  test("a field whose name is no path part is never indexed", () => {
    expect(headerFrom({ reply: { "a b": "string" } }, { "a b": TOKEN })).toBeUndefined();
  });

  test("a reply that came as a write's is never indexed", () => {
    const t = tracker();
    t.request({ op: "session", read: false, headers: [], cookie: "", reply: { token: TOKEN } });
    t.request({ op: "add", read: false, headers: [["X-Token", TOKEN]], cookie: "", reply: null });
    const operations = [
      op("session", { reply: { token: "string" } }),
      op("add", { read: false, headers: ["X-Token"] }),
    ];
    expect(t.sources(operations, ids("session", "add")).get("add")).toBeUndefined();
  });

  test("an operation is not its own source", () => {
    const t = tracker();
    t.request({ op: "me", read: true, headers: [], cookie: "", reply: { token: TOKEN } });
    t.request({ op: "me", read: true, headers: [["X-Token", TOKEN]], cookie: "", reply: {} });
    const operations = [op("me", { headers: ["X-Token"], reply: { token: "string" } })];
    expect(t.sources(operations, ids("me")).get("me")).toBeUndefined();
  });

  test("a header the description does not name, or the browser sets, is not derived", () => {
    for (const [sent, named] of [
      ["X-Token", []],
      ["Host", ["Host"]],
    ] as [string, string[]][]) {
      const t = tracker();
      t.request({
        op: "add",
        read: false,
        reply: undefined,
        headers: [[sent, TOKEN]],
        cookie: `a=${TOKEN}`,
      });
      const operations = [op("add", { headers: named })];
      expect(t.sources(operations, ids("add")).get("add"), sent).toBeUndefined();
    }
  });

  test("evidence of a key without an operation is passed over", () => {
    const t = tracker();
    t.request({
      op: "gone",
      read: false,
      reply: undefined,
      headers: [["X-Token", TOKEN]],
      cookie: `a=${TOKEN}`,
    });
    expect(t.sources([op("add")], ids("add")).size).toBe(0);
    expect(t.sources([op("add")], new Map([["gone", "missing"]])).size).toBe(0);
  });

  test("headers are sorted by name, whatever their case", () => {
    const t = tracker();
    t.request({
      op: "add",
      read: false,
      reply: undefined,
      headers: [
        ["x-b", TOKEN],
        ["X-A", TOKEN],
        ["X-C", TOKEN],
      ],
      cookie: `a=${TOKEN}`,
    });
    const operations = [op("add", { headers: ["x-b", "X-A", "X-C"] })];
    expect(
      t
        .sources(operations, ids("add"))
        .get("add")
        ?.map((d) => d.header),
    ).toEqual(["X-A", "x-b", "X-C"]);
  });
});

describe("a header's cookie", () => {
  const fromCookie = (...cookies: string[]) => {
    const t = tracker();
    for (const cookie of cookies) {
      t.request({
        op: "add",
        read: false,
        reply: undefined,
        headers: [["X-Token", TOKEN]],
        cookie,
      });
    }
    return t.sources([op("add", { headers: ["X-Token"] })], ids("add")).get("add");
  };

  test("trimmed, and unquoted", () => {
    expect(fromCookie(`x= ${TOKEN} `)).toEqual([{ header: "X-Token", from: { cookie: "x" } }]);
    expect(fromCookie(`x="${TOKEN}"`)).toEqual([{ header: "X-Token", from: { cookie: "x" } }]);
  });

  test("a part without `=` is the cookie without a name (decision 76)", () => {
    expect(fromCookie(TOKEN)).toEqual([{ header: "X-Token", from: { cookie: "" } }]);
  });

  test("the first of a name wins", () => {
    expect(fromCookie(`x=tok-0000000000000000; x=${TOKEN}`)).toBeUndefined();
  });

  test("of two cookies of the value, the first by name", () => {
    expect(fromCookie(`b=${TOKEN}; a=${TOKEN}`)).toEqual([
      { header: "X-Token", from: { cookie: "a" } },
    ]);
  });

  test("at most 128 cookies of a request are read", () => {
    const before = Array.from({ length: 128 }, (_, i) => `c${i}=v`).join("; ");
    expect(fromCookie(`${before}; x=${TOKEN}`)).toBeUndefined();
    const fewer = Array.from({ length: 127 }, (_, i) => `c${i}=v`).join("; ");
    expect(fromCookie(`${fewer}; x=${TOKEN}`)).toHaveLength(1);
  });

  test("at most 8 sources of one value, the first ones", () => {
    const named = Array.from({ length: 8 }, (_, i) => `c${i}=${TOKEN}`).join("; ");
    expect(fromCookie(`${named}; a=${TOKEN}`)).toEqual([
      { header: "X-Token", from: { cookie: "c0" } },
    ]);
  });

  test("a header that matched no source once, then one, is not derived", () => {
    expect(fromCookie("", `x=${TOKEN}`)).toBeUndefined();
    expect(fromCookie(`x=${TOKEN}`, "")).toBeUndefined();
  });
});

describe("a reply's strings", () => {
  test("at most 256 of one reply are indexed", () => {
    const fill = Object.fromEntries(
      Array.from({ length: 256 }, (_, i) => [`f${i}`, `value-${i}xx`]),
    );
    const reply = { ...fill, token: TOKEN };
    expect(headerFrom({ reply: { token: "string" } }, reply)).toBeUndefined();
    const fewer = Object.fromEntries(
      Array.from({ length: 255 }, (_, i) => [`f${i}`, `value-${i}xx`]),
    );
    expect(headerFrom({ reply: { token: "string" } }, { ...fewer, token: TOKEN })).toHaveLength(1);
  });

  test("1,024 values are indexed across the recording, the oldest going first", () => {
    const t = tracker();
    t.request({ op: "session", read: true, headers: [], cookie: "", reply: { token: TOKEN } });
    for (let n = 0; n < 4; n++) {
      const reply = Object.fromEntries(
        Array.from({ length: 256 }, (_, i) => [`f${i}`, `value-${n}-${i}-x`]),
      );
      t.request({ op: `list${n}`, read: true, headers: [], cookie: "", reply });
    }
    // 1 + 1,024: the session's token went first.
    t.request({
      op: "add",
      read: false,
      reply: undefined,
      headers: [["X-Token", TOKEN]],
      cookie: "",
    });
    const operations = [
      op("session", { reply: { token: "string" } }),
      op("add", { headers: ["X-Token"] }),
    ];
    expect(t.sources(operations, ids("session", "add")).get("add")).toBeUndefined();
    const kept = tracker();
    kept.request({ op: "session", read: true, headers: [], cookie: "", reply: { token: TOKEN } });
    for (let n = 0; n < 3; n++) {
      const reply = Object.fromEntries(
        Array.from({ length: 256 }, (_, i) => [`f${i}`, `value-${n}-${i}-x`]),
      );
      kept.request({ op: `list${n}`, read: true, headers: [], cookie: "", reply });
    }
    kept.request({
      op: "list3",
      read: true,
      headers: [],
      cookie: "",
      reply: Object.fromEntries(Array.from({ length: 255 }, (_, i) => [`f${i}`, `value-3-${i}-x`])),
    });
    kept.request({
      op: "add",
      read: false,
      reply: undefined,
      headers: [["X-Token", TOKEN]],
      cookie: "",
    });
    expect(kept.sources(operations, ids("session", "add")).get("add")).toHaveLength(1);
  });

  test("a value seen again is the newest, not evicted first", () => {
    const t = tracker();
    t.request({ op: "session", read: true, headers: [], cookie: "", reply: { token: TOKEN } });
    for (let n = 0; n < 4; n++) {
      const reply = Object.fromEntries(
        Array.from({ length: 256 }, (_, i) => [`f${i}`, `value-${n}-${i}-x`]),
      );
      if (n === 2) {
        t.request({ op: "session", read: true, headers: [], cookie: "", reply: { token: TOKEN } });
      }
      t.request({ op: `list${n}`, read: true, headers: [], cookie: "", reply });
    }
    t.request({
      op: "add",
      read: false,
      reply: undefined,
      headers: [["X-Token", TOKEN]],
      cookie: "",
    });
    const operations = [
      op("session", { reply: { token: "string" } }),
      op("add", { headers: ["X-Token"] }),
    ];
    expect(t.sources(operations, ids("session", "add")).get("add")).toHaveLength(1);
  });
});

describe("a parameter's source", () => {
  /** Three requests of `add` that carried `params`, with `storage` from the page `pageHost`. */
  function paramsFrom(
    params: ["path" | "query" | "body", string, string][],
    target: Partial<RecordedOperation>,
    extra: { cookie?: string; storage?: [string, string, string][]; pageHost?: string } = {},
  ) {
    const t = tracker();
    for (let i = 0; i < 3; i++) {
      t.request({
        op: "add",
        read: false,
        reply: undefined,
        headers: [],
        cookie: extra.cookie ?? "",
        params,
        ...(extra.pageHost !== undefined ? { pageHost: extra.pageHost } : {}),
        ...(extra.storage ? { storage: extra.storage } : {}),
      });
    }
    return t.params([op("add", target)], ids("add")).get("add");
  }

  test("a cookie's value in a path, a query and a body parameter, sorted by place then name", () => {
    const got = paramsFrom(
      [
        ["body", "b", TOKEN],
        ["query", "z", TOKEN],
        ["query", "a", TOKEN],
        ["path", "1", TOKEN],
      ],
      {
        path: "/api/{p1}",
        query: ["a", "z"],
        body: { type: "json", fields: { b: "string" } },
      },
      { cookie: `c=${TOKEN}` },
    );
    expect(got?.map((d) => [d.in, d.name])).toEqual([
      ["path", "p1"],
      ["query", "a"],
      ["query", "z"],
      ["body", "b"],
    ]);
  });

  test("a path's tenth parameter is named", () => {
    const path = `/${Array.from({ length: 10 }, (_, i) => `{p${i + 1}}`).join("/")}`;
    expect(paramsFrom([["path", "9", TOKEN]], { path }, { cookie: `c=${TOKEN}` })).toEqual([
      { in: "path", name: "p10", from: { cookie: "c" } },
    ]);
  });

  test("a body field only of a JSON object or a form, held as a string", () => {
    const at = (body: unknown) =>
      paramsFrom([["body", "b", TOKEN]], { body: body as never }, { cookie: `c=${TOKEN}` });
    expect(at({ type: "form", fields: { b: "string" } })).toHaveLength(1);
    expect(at({ type: "json", fields: { b: "string|null" } })).toHaveLength(1);
    expect(at({ type: "json", fields: { b: "number" } })).toBeUndefined();
    expect(at({ type: "json", list: true, fields: { b: "string" } })).toBeUndefined();
    expect(at({ type: "other", contentType: "application/octet-stream" })).toBeUndefined();
    expect(at(null)).toBeUndefined();
  });

  test("a whole entry of the page's storage, or a field of it", () => {
    expect(
      paramsFrom(
        [["query", "s", TOKEN]],
        { query: ["s"] },
        {
          pageHost: HOST,
          storage: [["visitor", "", TOKEN]],
        },
      ),
    ).toEqual([{ in: "query", name: "s", from: { storage: "visitor", host: HOST } }]);
    expect(
      paramsFrom(
        [["query", "s", TOKEN]],
        { query: ["s"] },
        {
          pageHost: HOST,
          storage: [["sessions.grs", "data.id", TOKEN]],
        },
      ),
    ).toEqual([
      { in: "query", name: "s", from: { storage: "sessions.grs", host: HOST, field: "data.id" } },
    ]);
  });

  test("never storage without a page, or of a page whose host cannot be named", () => {
    for (const pageHost of [undefined, "", `a\u0000b`]) {
      expect(
        paramsFrom(
          [["query", "s", TOKEN]],
          { query: ["s"] },
          {
            ...(pageHost !== undefined ? { pageHost } : {}),
            storage: [["visitor", "", TOKEN]],
          },
        ),
        String(pageHost),
      ).toBeUndefined();
    }
  });

  test("never an entry whose key or value cannot be one, or whose key has an empty part", () => {
    for (const entry of [
      ["a key", "", TOKEN],
      ["shop..store", "", TOKEN],
      ["visitor", "", "short"],
      ["visitor", "a b", TOKEN],
    ] as [string, string, string][]) {
      const value = entry[2];
      expect(
        paramsFrom([["query", "s", value]], { query: ["s"] }, { pageHost: HOST, storage: [entry] }),
        entry.join(" "),
      ).toBeUndefined();
    }
  });

  test("the first 256 entries of a page's storage, and 8 sources of one value", () => {
    const filler = Array.from({ length: 256 }, (_, i): [string, string, string] => [
      `k${i}`,
      "",
      `other-${i}-value`,
    ]);
    expect(
      paramsFrom(
        [["query", "s", TOKEN]],
        { query: ["s"] },
        {
          pageHost: HOST,
          storage: [...filler, ["visitor", "", TOKEN]],
        },
      ),
    ).toBeUndefined();
    const eight = Array.from({ length: 8 }, (_, i): [string, string, string] => [
      `k${i}`,
      "",
      TOKEN,
    ]);
    expect(
      paramsFrom(
        [["query", "s", TOKEN]],
        { query: ["s"] },
        {
          pageHost: HOST,
          storage: [...eight, ["a", "", TOKEN]],
        },
      ),
    ).toEqual([{ in: "query", name: "s", from: { storage: "k0", host: HOST } }]);
  });

  test("storage sources join a cookie's up to 8", () => {
    const cookies = Array.from({ length: 7 }, (_, i) => `c${i}=${TOKEN}`).join("; ");
    const t = tracker();
    for (let i = 0; i < 3; i++) {
      t.request({
        op: "add",
        read: false,
        reply: undefined,
        headers: [],
        cookie: cookies,
        params: [["query", "s", TOKEN]],
        pageHost: HOST,
        storage: [
          ["k0", "", TOKEN],
          ["a", "", TOKEN],
        ],
      });
    }
    expect(t.size.candidates).toBe(8);
  });
});

describe("what the tracker returns and holds", () => {
  test("request returns each header and parameter value that matched a source", () => {
    const t = tracker();
    expect(
      t.request({
        op: "add",
        read: false,
        reply: undefined,
        headers: [
          ["X-Token", TOKEN],
          ["X-Other", "tok-0000000000000000"],
        ],
        cookie: `c=${TOKEN}`,
        params: [
          ["query", "s", TOKEN],
          ["query", "t", "tok-1111111111111111"],
        ],
      }),
    ).toEqual({ matched: [TOKEN, TOKEN], unheld: [] });
  });

  test("past 8 values of one parameter, request names the ones that matched the page's storage", () => {
    const t = tracker();
    const sent = (op: string, value: string) =>
      t.request({
        op,
        read: false,
        reply: undefined,
        headers: [],
        cookie: "",
        params: [["query", "store", value]],
        pageHost: "www.shop.example",
        storage: [["shop.store", "", value]],
      });
    const value = (i: number) => `store-${String(i).padStart(10, "0")}`;
    for (let i = 0; i < 8; i++) expect(sent("search", value(i)).unheld).toEqual([]);
    expect(sent("search", value(8))).toEqual({ matched: [value(8)], unheld: [value(8)] });
    // A value already held is still held, and another parameter has its own bound.
    expect(sent("search", value(7)).unheld).toEqual([]);
    expect(sent("other", value(8)).unheld).toEqual([]);
    expect(t.size.stored).toBe(9);
    // One value that many operations send is held for each of them.
    for (let i = 0; i < 200; i++) expect(sent(`op${i}`, value(1)).unheld).toEqual([]);
    t.clear();
    expect(t.size.stored).toBe(0);
  });

  test("past 4,096 values in all, or past 32 characters, a value that matched storage is unheld", () => {
    const t = tracker();
    const sent = (op: string, value: string) =>
      t.request({
        op,
        read: false,
        reply: undefined,
        headers: [],
        cookie: "",
        params: [["query", "store", value]],
        pageHost: "www.shop.example",
        storage: [["shop.store", "", value]],
      });
    const long = `store-${"0".repeat(27)}`;
    expect(sent("search", long)).toEqual({ matched: [long], unheld: [long] });
    for (let i = 0; i < 4096; i++) {
      const value = `store-${String(i).padStart(10, "0")}`;
      expect(sent(`op${Math.floor(i / 8)}`, value).unheld).toEqual([]);
    }
    expect(t.size.stored).toBe(4096);
    expect(sent("op9999", "store-9999999999").unheld).toEqual(["store-9999999999"]);
    expect(t.size.stored).toBe(4096);
  });

  test("request matches the parameter values the page's storage held, held to the stop", () => {
    const t = tracker();
    expect(
      t.request({
        op: "search",
        read: false,
        reply: undefined,
        headers: [],
        cookie: `c=${TOKEN}`,
        params: [
          ["query", "s", TOKEN],
          ["query", "store", "store-0000000001"],
          ["query", "q", "milk-and-bread"],
        ],
        pageHost: "www.shop.example",
        storage: [["shop.store", "", "store-0000000001"]],
      }),
    ).toEqual({ matched: [TOKEN, "store-0000000001"], unheld: [] });
  });

  test("size counts operations, headers, parameters, candidates and values exactly", () => {
    const t = tracker();
    t.request({ op: "session", read: true, headers: [], cookie: "", reply: { a: TOKEN } });
    t.request({
      op: "add",
      read: false,
      reply: undefined,
      headers: [
        ["X-Token", TOKEN],
        ["X-Plain", "nothing"],
      ],
      cookie: `c=${TOKEN}`,
      params: [["query", "s", TOKEN]],
    });
    expect(t.size).toEqual({
      operations: 1,
      headers: 2,
      params: 1,
      candidates: 4,
      values: 1,
      stored: 0,
    });
    const empty = tracker();
    empty.request({ op: "add", read: false, reply: undefined, headers: [], cookie: "" });
    expect(empty.size).toEqual({
      operations: 0,
      headers: 0,
      params: 0,
      candidates: 0,
      values: 0,
      stored: 0,
    });
  });
});

describe("storageEntryOk and storageStrings", () => {
  test("only text of the right forms", () => {
    expect(storageEntryOk(5, "", TOKEN)).toBe(false);
    expect(storageEntryOk("k", "", 12345678)).toBe(false);
    expect(storageEntryOk("k", 5, TOKEN)).toBe(false);
    expect(storageEntryOk("k", "abcd", TOKEN)).toBe(true);
    expect(storageEntryOk("k", "a.b.c", TOKEN)).toBe(true);
    expect(storageEntryOk("k", "a.b.c.d", TOKEN)).toBe(false);
    expect(storageEntryOk("k", "a.1b", TOKEN)).toBe(false);
    expect(storageEntryOk("k", "1b.a", TOKEN)).toBe(false);
  });

  test("an entry that is not text of a key and a value is passed over, without throwing", () => {
    expect(
      storageStrings([
        [5, TOKEN],
        ["k", 12345678],
        ["visitor", TOKEN],
      ] as never),
    ).toEqual([["visitor", "", TOKEN]]);
  });

  test("the first 256 entries are read", () => {
    const filler = Array.from({ length: 256 }, (_, i): [string, string] => [`k${i}`, "x"]);
    expect(storageStrings([...filler, ["visitor", TOKEN]])).toEqual([]);
    expect(storageStrings([...filler.slice(1), ["visitor", TOKEN]])).toEqual([
      ["visitor", "", TOKEN],
    ]);
  });

  test("an entry of 64 KiB is read, a longer one is not", () => {
    const sized = (n: number) => {
      const head = JSON.stringify({ id: TOKEN, pad: "" });
      return JSON.stringify({ id: TOKEN, pad: "x".repeat(n - head.length) });
    };
    expect(sized(65_536)).toHaveLength(65_536);
    expect(storageStrings([["s", sized(65_536)]])).toEqual([["s", "id", TOKEN]]);
    expect(storageStrings([["s", sized(65_537)]])).toEqual([]);
  });
});

describe("a parameter's value fetched from page storage", () => {
  const whole: DerivedParam = { in: "query", name: "s", from: { storage: "visitor", host: HOST } };

  test("without the page's storage, it is missing", () => {
    expect(derivedParamValues([whole], { cookies: new Map(), replies: new Map() })).toEqual({
      missing: `s (page storage visitor on ${HOST})`,
    });
  });

  test("an entry of 64 KiB is read, a longer one is missing", () => {
    const at = (text: string) =>
      derivedParamValues([whole], {
        cookies: new Map(),
        replies: new Map(),
        storage: new Map([[`${HOST}\u0000visitor`, text]]),
      });
    const fill = (n: number) => `tok-${"a".repeat(n - 4)}`;
    expect(at(fill(4096))).toEqual(new Map([["query s", fill(4096)]]));
    expect(at("x".repeat(65_537))).toHaveProperty("missing");
  });

  test("a field of an entry of exactly 64 KiB is read, of one character more is missing", () => {
    const field: DerivedParam = {
      in: "query",
      name: "s",
      from: { storage: "visitor", host: HOST, field: "id" },
    };
    const at = (n: number) => {
      const head = JSON.stringify({ id: TOKEN, pad: "" });
      const text = JSON.stringify({ id: TOKEN, pad: "x".repeat(n - head.length) });
      expect(text).toHaveLength(n);
      return derivedParamValues([field], {
        cookies: new Map(),
        replies: new Map(),
        storage: new Map([[`${HOST}\u0000visitor`, text]]),
      });
    };
    expect(at(65_536)).toEqual(new Map([["query s", TOKEN]]));
    expect(at(65_537)).toHaveProperty("missing");
  });
});

describe("derivedStorage, derivedSourceFields and withoutDerivedFields", () => {
  test("hosts and keys sorted", () => {
    const params: DerivedParam[] = [
      { in: "query", name: "a", from: { storage: "zeta", host: "b.shop.example" } },
      { in: "query", name: "b", from: { storage: "alpha", host: "b.shop.example" } },
      { in: "query", name: "c", from: { storage: "mid", host: "a.shop.example" } },
    ];
    expect(derivedStorage(params)).toEqual([
      { host: "a.shop.example", keys: ["mid"] },
      { host: "b.shop.example", keys: ["alpha", "zeta"] },
    ]);
  });

  test("source fields of headers and parameters, sorted, an operation without either too", () => {
    const operations = [
      { derivedParams: [{ in: "query", name: "a", from: { operation: "s", field: "zeta" } }] },
      { derived: [{ header: "X-A", from: { operation: "s", field: "alpha" } }] },
      {},
    ] as never;
    expect(derivedSourceFields(operations, "s")).toEqual(["alpha", "zeta"]);
  });

  test("the values taken out are the strings long enough to be a derived value", () => {
    const text = JSON.stringify({ a: TOKEN, b: 12345678, c: "short", d: "8chars!!", e: null });
    expect(withoutDerivedFields(text, ["a", "b", "c", "d"])).toEqual({
      text: JSON.stringify({ e: null }),
      values: [TOKEN, "8chars!!"],
    });
  });

  test("a path through a value that is not an object takes nothing out, without throwing", () => {
    const text = JSON.stringify({ a: null, b: "text-value" });
    expect(withoutDerivedFields(text, ["a.b", "x.y", "b.length"])).toEqual({ text, values: [] });
  });
});

describe("sentCookies, read narrowly (RA12)", () => {
  const cookie = (over: Partial<JarCookie>): JarCookie => ({
    name: "x",
    value: "v",
    host: "shop.example",
    domain: false,
    path: "/",
    httpOnly: false,
    created: 1,
    ...over,
  });

  test("a domain cookie is sent to its own host", () => {
    expect(sentCookies([cookie({ domain: true })], "https://shop.example/a")).toEqual(
      new Map([["x", "v"]]),
    );
  });

  test("a path that ends in / is no prefix of another path", () => {
    expect(sentCookies([cookie({ path: "/account/" })], "https://shop.example/basket")).toEqual(
      new Map(),
    );
  });
});

describe("each rule of the tracker on its own", () => {
  type Sent = Parameters<DerivedTracker["request"]>[0];
  /** Sends a request of `add` with nothing set but `over`. */
  const send = (t: DerivedTracker, over: Partial<Sent>, times = 1) => {
    const base: Sent = { op: "add", read: false, reply: undefined, headers: [], cookie: "" };
    for (let i = 1; i < times; i++) t.request({ ...base, ...over });
    return t.request({ ...base, ...over });
  };
  const read = (t: DerivedTracker, op: string, reply: unknown, over: Partial<Sent> = {}) =>
    send(t, { op, read: true, reply, ...over });
  const fromCookie = (cookie: string, value = TOKEN) => {
    const t = tracker();
    send(t, { headers: [["X-T", value]], cookie });
    return t.sources([op("add", { headers: ["X-T"] })], ids("add")).get("add");
  };

  test("a cookie is unquoted only between two quotes, and one without a name takes a place", () => {
    expect(fromCookie(`x="${TOKEN}`, `"${TOKEN}`)).toHaveLength(1);
    expect(fromCookie(`x=${TOKEN}"`, `${TOKEN}"`)).toHaveLength(1);
    const fill = Array.from({ length: 127 }, (_, i) => `c${i}=v`).join("; ");
    expect(fromCookie(`${fill}; =v; x=${TOKEN}`)).toBeUndefined();
  });

  test("a reply or a storage entry that is no object, or only looks like one, is no source", () => {
    for (const reply of [undefined, null, { a: null, b: { c: null } }]) {
      expect(() => read(tracker(), "r", reply)).not.toThrow();
    }
    expect(storageStrings([["s", ` {"id":"${TOKEN}"}`]])).toEqual([]);
    const full = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`f${i}`, TOKEN]));
    const entries: [string, string][] = [
      ["s", JSON.stringify(full)],
      ["t", TOKEN],
    ];
    expect(storageStrings(entries)).toHaveLength(256);
  });

  test("a parameter only where the operation holds it", () => {
    const from = (
      place: "path" | "query" | "body",
      name: string,
      o: Partial<RecordedOperation>,
    ) => {
      const t = tracker();
      send(t, { cookie: `c=${TOKEN}`, params: [[place, name, TOKEN]] }, 3);
      return t.params([op("add", o)], ids("add")).get("add");
    };
    expect(from("query", "q", { kind: "graphql", query: ["q"] })).toBeUndefined();
    expect(from("path", "1", { path: "/a/x{p1}" })).toBeUndefined();
    expect(from("path", "1", { path: "/a/{p1}x" })).toBeUndefined();
    expect(from("path", "5", { path: "/a/{p1}" })).toBeUndefined();
    const list = { type: "json", list: true, fields: { id: "string" } } as const;
    expect(from("body", "id", { body: list })).toBeUndefined();
  });

  test("a read's field the shape does not hold, or a GraphQL read, is no parameter's source", () => {
    const t = tracker();
    read(t, "s", { data: { token: TOKEN } });
    send(t, { headers: [["X-T", TOKEN]], params: [["query", "q", TOKEN]] }, 3);
    const add = op("add", { headers: ["X-T"], query: ["q"], read: false });
    expect(t.sources([op("s", { reply: {} }), add], ids("s", "add")).size).toBe(0);
    const gql = {
      kind: "graphql",
      path: "/graphql",
      reply: { data: { token: "string" } },
    } as const;
    expect(t.params([op("s", gql), add], ids("s", "add")).size).toBe(0);
    // A key whose id the description does not hold is passed over.
    expect(t.sources([add], new Map([["add", "gone"]])).size).toBe(0);
  });

  test("a reply's index keeps a value's last 8 sources, each once", () => {
    const run = (sources: string[]) => {
      const t = tracker();
      for (const s of sources) read(t, s, { token: TOKEN });
      send(t, { headers: [["X-T", TOKEN]] });
      const operations = [
        op("good", { reply: { token: "string" } }),
        op("add", { headers: ["X-T"] }),
      ];
      return t.sources(operations, ids(...sources, "add")).get("add");
    };
    expect(run(["bad", "good", ...Array(8).fill("bad")])).toHaveLength(1);
    expect(run(["good", ...Array.from({ length: 8 }, (_, i) => `bad${i}`)])).toBeUndefined();
    // Cookies first: 8 of them leave no room for a read.
    const t = tracker();
    read(t, "s", { token: TOKEN });
    send(t, { headers: [["X-T", TOKEN]], cookie: fill8() });
    expect(t.size.candidates).toBe(8);
  });
  const fill8 = () => Array.from({ length: 8 }, (_, i) => `c${i}=${TOKEN}`).join("; ");

  test("a read is passed over as its own source, not ending the search for another", () => {
    const t = tracker();
    read(t, "a1", { token: TOKEN });
    read(t, "b", { token: TOKEN });
    read(t, "a2", {}, { headers: [["X-T", TOKEN]] });
    const operations = [
      op("a", { headers: ["X-T"], reply: { token: "string" } }),
      op("b", { reply: { token: "string" } }),
    ];
    const idOf = new Map([
      ["a1", "a"],
      ["a2", "a"],
      ["b", "b"],
    ]);
    expect(t.sources(operations, idOf).get("a")).toEqual([
      { header: "X-T", from: { operation: "b", field: "token" } },
    ]);
  });

  test("a value of 32 characters that matched storage is held, its one source counted once", () => {
    const t = tracker();
    const value = `v-${"a".repeat(30)}`;
    const storage: [string, string, string][] = [["k", "", value]];
    expect(send(t, { params: [["query", "s", value]], pageHost: HOST, storage }).unheld).toEqual(
      [],
    );
    expect(t.size.candidates).toBe(1);
  });

  test("storageValues names only a parameter derived from storage, and no other value", () => {
    const t = tracker();
    const storage: [string, string, string][] = [["k", "", TOKEN]];
    send(t, { cookie: `c=${TOKEN}`, params: [["query", "s", TOKEN]], pageHost: HOST, storage }, 3);
    expect(t.storageValues([op("add", { query: ["s"] })], ids("add"))).toEqual([]);
  });

  test("no list is kept for an operation whose derived values all come from a chained read", () => {
    const t = tracker();
    for (let i = 0; i < 3; i++) {
      read(t, "s", { token: OTHER }, { cookie: `c=${TOKEN}`, params: [["query", "q", TOKEN]] });
      send(t, { params: [["query", "p", OTHER]] });
    }
    const params = [
      op("s", { query: ["q"], reply: { token: "string" } }),
      op("add", { query: ["p"] }),
    ];
    expect(t.params(params, ids("s", "add")).has("add")).toBe(false);
    const u = tracker();
    read(u, "r", { a: TOKEN });
    read(u, "s", { token: OTHER }, { headers: [["X-S", TOKEN]] });
    send(u, { headers: [["X-T", OTHER]] });
    const chained = [
      op("r", { reply: { a: "string" } }),
      op("s", { headers: ["X-S"], reply: { token: "string" } }),
      op("add", { headers: ["X-T"] }),
    ];
    expect([...u.sources(chained, ids("r", "s", "add")).keys()]).toEqual(["s"]);
  });

  test("derivedStorage sorts by code units", () => {
    const params = ["b", "a"].map((n): DerivedParam => ({
      in: "query",
      name: n,
      from: { storage: n, host: n },
    }));
    const cmp = comparatorOf<string>(
      () => derivedStorage(params),
      (x) => typeof x === "string",
    );
    expectOrderSigns(cmp, ["B", "a", "b"], "a");
  });
});

describe("a value fetched for a call, read narrowly", () => {
  const fetched = (field: string | undefined, entry: string) =>
    derivedParamValues([{ in: "query", name: "s", from: { storage: "k", host: HOST, field } }], {
      cookies: new Map(),
      replies: new Map(),
      storage: new Map([[`${HOST}\u0000k`, entry]]),
    });

  test("never through a list, from an entry over 64 KiB, or a whole entry that is an object", () => {
    expect(fetched("a.0", JSON.stringify({ a: [TOKEN] }))).toHaveProperty("missing");
    const big = JSON.stringify({ id: TOKEN, pad: "x".repeat(65_536) });
    expect(fetched("id", big)).toHaveProperty("missing");
    expect(fetched(undefined, `{${TOKEN}`)).toEqual(new Map([["query s", `{${TOKEN}`]]));
  });

  test("withoutDerivedFields passes over a list on the path, and takes out no list as a value", () => {
    const text = JSON.stringify({ a: [{ b: TOKEN }], c: [1, 2, 3, 4, 5, 6, 7, 8] });
    const left = JSON.stringify({ a: [{ b: TOKEN }] });
    expect(withoutDerivedFields(text, ["a.0.b", "c"])).toEqual({ text: left, values: [] });
  });
});
