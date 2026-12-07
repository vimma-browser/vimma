// A parameter whose value the site's page took from its own page storage (docs/specs/
// recorded-apis.md behaviour 71, decision 60; security RA23): described by the storage key and
// the field of its JSON value, never by the value, and read at call time from the same site's
// page storage in the call's container, as a cookie's value is.
import { describe, expect, test } from "vitest";
import { RecordingShapes } from "../src/api/recorded-shape.mjs";
import type { Observation } from "../src/api/recorded-shape.mjs";
import {
  derivedParamText,
  derivedParamValues,
  derivedStorage,
  storageEntryOk,
  storageStrings,
} from "../src/api/recorded-derive.mjs";
import {
  descriptionText,
  readDescription,
  type DerivedParam,
  type RecordedOperation,
} from "../src/api/recorded-description.mjs";
import { recordedIndex } from "../src/api/recorded-index.mjs";
import { buildRecordedRequest } from "../src/api/recorded-request.mjs";
import { addressForAgent, ApiRequestError } from "../src/api/api-request.mjs";

const SITE = "shop.example";
const DAY = "2026-12-06";
const SESSION = "6f1c2e3a-9b8d-4c7e-a5f4-3b2a1c0d9e8f";
/** The page's own entry, as store2 keeps it: a JSON object whose `id` the search sends. */
const ITEM = JSON.stringify({ id: SESSION, expires: 1765000000000, updatedAt: 1764990000000 });

/** A search the page sent with the session id it read from its storage. */
function search(q: string, over: Partial<Observation> = {}): Observation {
  return {
    method: "GET",
    url: `https://api.shop.example/api/search?q=${q}&sessionId=${SESSION}`,
    pageHost: "www.shop.example",
    requestHeaders: [],
    requestContentType: "",
    requestBody: null,
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify({ products: [{ id: 1, name: q }] }),
    paymentSignal: false,
    storage: storageStrings([["sessions.grs", ITEM]]),
    ...over,
  };
}

function record(...observations: Observation[]) {
  const shapes = new RecordingShapes({ site: SITE });
  for (const o of observations) shapes.observe(o);
  return shapes;
}

const SEARCH = "api:get-api-search";
function op(shapes: RecordingShapes, id = SEARCH): RecordedOperation {
  const found = shapes.description(DAY).operations.find((o) => o.id === id);
  if (!found) throw new Error(`no ${id}`);
  return found;
}

const FROM = { storage: "sessions.grs", host: "www.shop.example", field: "id" };

describe("storageStrings: what a page's storage offers to compare", () => {
  test("a whole value, and the string fields of a JSON object to three levels", () => {
    expect(
      storageStrings([
        ["visitor", "v-0a1b2c3d4e5f"],
        ["sessions.grs", ITEM],
        ["deep", JSON.stringify({ a: { b: { c: "level-three-value" } } })],
        ["deeper", JSON.stringify({ a: { b: { c: { d: "level-four-value" } } } })],
      ]),
    ).toEqual([
      ["visitor", "", "v-0a1b2c3d4e5f"],
      ["sessions.grs", "id", SESSION],
      ["deep", "a.b.c", "level-three-value"],
    ]);
  });

  test("short, spaced and overlong values, and keys outside a name's characters, are left out", () => {
    expect(
      storageStrings([
        ["short", "abc"],
        ["spaced", "has a space in it"],
        ["long", "x".repeat(4097)],
        ["a key with spaces", "v-0a1b2c3d4e5f"],
        ["", "v-0a1b2c3d4e5f"],
        ["k".repeat(129), "v-0a1b2c3d4e5f"],
      ]),
    ).toEqual([]);
  });

  test("bounded whatever a page stores", () => {
    const many = Array.from({ length: 2000 }, (_, i) => [
      `key${i}`,
      JSON.stringify(
        Object.fromEntries(Array.from({ length: 50 }, (_, j) => [`f${j}`, `value-${i}-${j}`])),
      ),
    ]) as [string, string][];
    expect(storageStrings(many).length).toBeLessThanOrEqual(256);
  });
});

describe("RecordingShapes derives a parameter from the page's storage", () => {
  test("three searches that sent the storage's value describe its key and field", () => {
    const shapes = record(search("milk"), search("bread"), search("eggs"));
    expect(op(shapes).derivedParams).toEqual([{ in: "query", name: "sessionId", from: FROM }]);
    const text = descriptionText(shapes.description(DAY));
    expect(text).not.toContain(SESSION);
    expect(readDescription(text)).toHaveProperty("description");
  });

  test("seen in two requests, it is not derived", () => {
    const shapes = record(search("milk"), search("bread"));
    expect(op(shapes).derivedParams).toBeUndefined();
  });

  test("a request whose page storage did not hold the value counts against it", () => {
    const shapes = record(search("milk"), search("bread", { storage: [] }), search("eggs"));
    expect(op(shapes).derivedParams).toBeUndefined();
  });

  test("the same key on another page of the site is another source", () => {
    // Each page host has its own page storage; a value read from two of them names neither.
    const shapes = record(
      search("milk", { pageHost: "shop.example" }),
      search("bread"),
      search("eggs"),
    );
    expect(op(shapes).derivedParams).toBeUndefined();
  });

  test("a key that reads as data is never named", () => {
    const keyed = (q: string) =>
      search(q, { storage: storageStrings([["user.9f8e7d6c5b4a", ITEM]]) });
    const shapes = record(keyed("milk"), keyed("bread"), keyed("eggs"));
    expect(op(shapes).derivedParams).toBeUndefined();
  });

  test("a field whose name reads as data is never named", () => {
    const item = JSON.stringify({ acct_9f3k2b7d4e1a: { sid: SESSION } });
    const keyed = (q: string) => search(q, { storage: storageStrings([["accounts", item]]) });
    const shapes = record(keyed("milk"), keyed("bread"), keyed("eggs"));
    expect(op(shapes).derivedParams).toBeUndefined();
  });

  test("a cookie of the same value is preferred: it needs no page", () => {
    const cookie: [string, string][] = [["Cookie", `visitor=${SESSION}`]];
    const shapes = record(
      search("milk", { requestHeaders: cookie }),
      search("bread", { requestHeaders: cookie }),
      search("eggs", { requestHeaders: cookie }),
    );
    expect(op(shapes).derivedParams).toEqual([
      { in: "query", name: "sessionId", from: { cookie: "visitor" } },
    ]);
  });

  test("a header that sent the storage's value is not derived from it", () => {
    const header = (q: string) =>
      search(q, {
        url: `https://api.shop.example/api/search?q=${q}`,
        requestHeaders: [["X-Session-Id", SESSION]],
      });
    const shapes = record(header("milk"), header("bread"), header("eggs"));
    expect(op(shapes).derived).toEqual([]);
  });

  test("the value is never kept as a value the site sends every time", () => {
    const shapes = record(search("milk"), search("bread"), search("eggs"), search("tea"));
    const kept = JSON.stringify(shapes.constants());
    expect(kept).not.toContain(SESSION);
  });

  // The value above is refused by test 4 anyway; these pass it, so only behaviour 71's source
  // keeps them out of the defaults.
  test("a parameter read from the page's storage is derived and not kept as a default", () => {
    for (const [name, value] of [
      ["storeId", "AB12CD34EF56"],
      ["store", "helsinki-centre"],
    ] as const) {
      const store = (q: string) =>
        search(q, {
          url: `https://api.shop.example/api/search?q=${q}&${name}=${value}`,
          storage: storageStrings([["shop.store", value]]),
        });
      const shapes = record(store("milk"), store("bread"), store("eggs"), store("tea"));
      expect(op(shapes).derivedParams, name).toEqual([
        { in: "query", name, from: { storage: "shop.store", host: "www.shop.example" } },
      ]);
      expect(shapes.constants().defaults, name).not.toContainEqual([name, value]);
      expect(JSON.stringify(shapes.constants()), name).not.toContain(value);
    }
  });

  test("a body field read from the page's storage is derived and not kept as a default", () => {
    const store = (q: string) =>
      search(q, {
        method: "POST",
        url: "https://api.shop.example/api/search",
        requestContentType: "application/json",
        requestBody: JSON.stringify({ q, storeId: "AB12CD34EF56" }),
        storage: storageStrings([["shop.store", "AB12CD34EF56"]]),
      });
    const shapes = record(store("milk"), store("bread"), store("eggs"), store("tea"));
    expect(op(shapes, "api:post-api-search").derivedParams).toEqual([
      { in: "body", name: "storeId", from: { storage: "shop.store", host: "www.shop.example" } },
    ]);
    expect(JSON.stringify(shapes.constants())).not.toContain("AB12CD34EF56");
  });

  test("a value echoed by later replies is still not kept when it is derived from storage", () => {
    // Decision 61 keeps a value the page sent before a reply named it back; one described as
    // read from the page's storage is read at call time instead.
    const store = (q: string) =>
      search(q, {
        url: `https://api.shop.example/api/search?q=${q}&storeId=AB12CD34EF56`,
        replyBody: JSON.stringify({ store: { id: "AB12CD34EF56" }, products: [] }),
        storage: storageStrings([["shop.store", "AB12CD34EF56"]]),
      });
    const shapes = record(store("milk"), store("bread"), store("eggs"), store("tea"));
    expect(op(shapes).derivedParams).toEqual([
      { in: "query", name: "storeId", from: { storage: "shop.store", host: "www.shop.example" } },
    ]);
    expect(JSON.stringify(shapes.constants())).not.toContain("AB12CD34EF56");
  });

  test("the same value is kept where no parameter is described as read from storage", () => {
    // Decision 61's store id of GraphQL reads, which behaviour 71 never derives (decision 41),
    // stays kept when another operation sent it once from a page whose storage holds it.
    const HASH = "85a4eed2f0a1e3269ac49b94276ca952922568369d85ddd5dcee34481e4c0f91";
    const ext = encodeURIComponent(JSON.stringify({ persistedQuery: { sha256Hash: HASH } }));
    const storage = storageStrings([["shop.store", "513971200"]]);
    const products = (queryString: string) =>
      search(queryString, {
        url:
          `https://api.shop.example/?operationName=RemoteFilteredProducts&variables=` +
          `${encodeURIComponent(JSON.stringify({ storeId: "513971200", queryString }))}` +
          `&extensions=${ext}`,
        replyBody: JSON.stringify({ data: { store: { id: "513971200", products: { total: 3 } } } }),
        storage,
      });
    const opening = search("", {
      url: "https://api.shop.example/api/opening?storeId=513971200",
      replyBody: JSON.stringify({ open: true }),
      storage,
    });
    const shapes = record(products("maito"), products("kahvi"), products("leipä"), opening);
    expect(shapes.description(DAY).operations.flatMap((o) => o.derivedParams ?? [])).toEqual([]);
    expect(shapes.constants().defaults).toContainEqual(["storeId", "513971200"]);
  });

  test("a value many operations send from a page whose storage holds it is still kept", () => {
    // Without a parameter described as read from storage, the number of operations that sent
    // the value does not matter (decision 61's store id).
    const storage = storageStrings([["shop.store", "513971200"]]);
    const paths = ["a", "b/c", "d/e/f", "g/h/i/j", "k/l/m/n/o", "p", "q/r", "s/t/u", "v/w/x/y"];
    const shapes = record(
      ...paths.map((path) =>
        search(path, {
          url: `https://api.shop.example/api/${path}?storeId=513971200`,
          storage,
        }),
      ),
    );
    expect(shapes.description(DAY).operations.flatMap((o) => o.derivedParams ?? [])).toEqual([]);
    expect(shapes.constants().defaults).toContainEqual(["storeId", "513971200"]);
  });
});

describe("readDescription holds a storage source to a parameter of the site's own page", () => {
  const SEARCH_OP = {
    id: SEARCH,
    kind: "rest",
    read: true,
    callable: true,
    method: "GET",
    host: "api.shop.example",
    from: "www.shop.example",
    path: "/api/search",
    query: ["q", "sessionId"],
    headers: ["X-Session-Id"],
    body: null,
    status: 200,
    replyTop: "object",
    reply: {},
    replyAlways: [],
    seen: 3,
    derived: [],
  };
  const text = (over: Record<string, unknown>) =>
    JSON.stringify({
      format: 1,
      site: SITE,
      recorded: DAY,
      excluded: 0,
      dropped: 0,
      operations: [{ ...SEARCH_OP, ...over }],
    });

  test("a query parameter from a field of a storage entry, and one from the whole entry", () => {
    for (const from of [FROM, { storage: "visitor", host: "www.shop.example" }]) {
      const got = readDescription(
        text({ derivedParams: [{ in: "query", name: "sessionId", from }] }),
      );
      expect("error" in got ? got.error : "").toBe("");
    }
  });

  test.each([
    [{ ...FROM, host: "www.other.example" }, "not one of shop.example's own hosts"],
    [{ ...FROM, host: "Www.Shop.Example" }, "not one of shop.example's own hosts"],
    [{ ...FROM, storage: "a key" }, "names no storage key"],
    [{ ...FROM, field: "a.b.c.d" }, "field is not a path of one to three names"],
    [{ ...FROM, extra: 1 }, "from"],
  ])("refuses %j", (from, error) => {
    const got = readDescription(
      text({ derivedParams: [{ in: "query", name: "sessionId", from }] }),
    );
    expect("error" in got ? got.error : "").toContain(error);
  });

  test("a call reads at most 16 entries of one page", () => {
    const distinct = Array.from({ length: 17 }, (_, i) => `n${i}`);
    const wide = readDescription(
      text({
        query: distinct,
        derivedParams: distinct.map((name, i) => ({
          in: "query",
          name,
          from: { storage: `key${i}`, host: "www.shop.example" },
        })),
      }),
    );
    expect("error" in wide ? wide.error : "").toContain("more than 16 entries of one page");
  });

  test("a header is never derived from page storage", () => {
    const got = readDescription(text({ derived: [{ header: "X-Session-Id", from: FROM }] }));
    expect("error" in got ? got.error : "").toContain(`derived from has an unknown key "storage"`);
  });
});

describe("a call's value from the page's storage", () => {
  const params: DerivedParam[] = [{ in: "query", name: "sessionId", from: FROM }];
  const none = { cookies: new Map<string, string>(), replies: new Map<string, unknown>() };

  test("derivedStorage names each entry a call reads, by host, once", () => {
    expect(
      derivedStorage([
        ...params,
        {
          in: "body",
          name: "visitor",
          from: { storage: "sessions.grs", host: "www.shop.example" },
        },
        { in: "query", name: "store", from: { cookie: "store" } },
      ]),
    ).toEqual([{ host: "www.shop.example", keys: ["sessions.grs"] }]);
  });

  test("the field of the entry's JSON is the value sent", () => {
    const storage = new Map([["www.shop.example\u0000sessions.grs", ITEM]]);
    expect(derivedParamValues(params, { ...none, storage })).toEqual(
      new Map([["query sessionId", SESSION]]),
    );
  });

  test("an entry that is missing, not JSON, or not a value to send is missing, by its source", () => {
    for (const item of [
      undefined,
      "not json",
      JSON.stringify({ id: "short" }),
      JSON.stringify({ id: 5 }),
    ]) {
      const storage = new Map<string, string>();
      if (item !== undefined) storage.set("www.shop.example\u0000sessions.grs", item);
      expect(derivedParamValues(params, { ...none, storage })).toEqual({
        missing: "sessionId (field id of page storage sessions.grs on www.shop.example)",
      });
    }
  });

  test("a whole entry that has become a JSON object is missing", () => {
    const whole: DerivedParam[] = [
      { in: "query", name: "v", from: { storage: "visitor", host: "www.shop.example" } },
    ];
    const storage = new Map([["www.shop.example\u0000visitor", '{"id":"v-0a1b2c3d4e5f"}']]);
    expect(derivedParamValues(whole, { ...none, storage })).toHaveProperty("missing");
    storage.set("www.shop.example\u0000visitor", "v-0a1b2c3d4e5f");
    expect(derivedParamValues(whole, { ...none, storage })).toEqual(
      new Map([["query v", "v-0a1b2c3d4e5f"]]),
    );
  });

  test("storageEntryOk holds a content process's entry to what the tracker takes", () => {
    expect(storageEntryOk("sessions.grs", "id", SESSION)).toBe(true);
    expect(storageEntryOk("visitor", "", "v-0a1b2c3d4e5f")).toBe(true);
    expect(storageEntryOk("sessions.grs", "id", "x".repeat(5000))).toBe(false);
    expect(storageEntryOk("sessions.grs", "id", "short")).toBe(false);
    expect(storageEntryOk("a key", "id", SESSION)).toBe(false);
    expect(storageEntryOk("k", "a.b.c.d", SESSION)).toBe(false);
    expect(storageEntryOk("k", "a b", SESSION)).toBe(false);
    expect(storageEntryOk("k", 1, SESSION)).toBe(false);
  });

  test("another host's entry of the same key is never read", () => {
    const storage = new Map([["www.other.example\u0000sessions.grs", ITEM]]);
    expect(derivedParamValues(params, { ...none, storage })).toHaveProperty("missing");
  });

  test("the wording names the key and the page's host, never the value", () => {
    expect(params.map(derivedParamText)).toEqual([
      "sessionId: field id of page storage sessions.grs on www.shop.example",
    ]);
    expect(
      derivedParamText({
        in: "query",
        name: "v",
        from: { storage: "visitor", host: "www.shop.example" },
      }),
    ).toBe("v: page storage visitor on www.shop.example");
  });

  test("the agent's signature says Vimma fetches it from the page's storage", () => {
    const shapes = record(search("milk"), search("bread"), search("eggs"));
    const index = recordedIndex(shapes.description(DAY));
    const text = JSON.stringify(index);
    expect(text).toContain(
      "Vimma fetches it from field id of page storage sessions.grs on www.shop.example when left out",
    );
    expect(text).not.toContain(SESSION);
  });
});

describe("the request builder takes a page storage source (behaviour 71)", () => {
  const description = () =>
    record(search("milk"), search("bread"), search("eggs")).description(DAY);
  const service = { name: "shop", site: SITE, only: [SEARCH], write: false };
  const build = (args: Record<string, unknown>, fetched?: ReadonlyMap<string, string>) =>
    buildRecordedRequest(service, recordedIndex(description()), SEARCH, {
      args,
      ...(fetched ? { fetched } : {}),
    });

  test("left out, the parameter is pending, named by its storage source", () => {
    const r = build({ q: "tea" });
    expect(r.recorded?.pending).toEqual([{ in: "query", name: "sessionId", from: FROM }]);
  });

  test("fetched, the value goes to the operation's own host, and the agent is told none", () => {
    const r = build({ q: "tea" }, new Map([["query sessionId", SESSION]]));
    expect(r.url).toBe(`https://api.shop.example/api/search?q=tea&sessionId=${SESSION}`);
    expect(addressForAgent(r)).toBe(
      "https://api.shop.example/api/search?q=tea&sessionId=[fetched]",
    );
  });

  test("a description whose storage source is another site's host cannot be called", () => {
    const d = description();
    const found = d.operations.find((o) => o.id === SEARCH) as RecordedOperation;
    found.derivedParams = [
      { in: "query", name: "sessionId", from: { ...FROM, host: "www.other.example" } },
    ];
    expect(() =>
      buildRecordedRequest(service, recordedIndex(d), SEARCH, { args: { q: "tea" } }),
    ).toThrow(ApiRequestError);
  });
});
