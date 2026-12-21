// Where a derived value comes from (docs/specs/recorded-apis.md behaviour 27, decision 12): a
// header a page's script set whose value is a cookie of the same request, or a string field of an
// earlier reply of a read, is described by its source; its value is never kept (behaviour 10).
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import { RecordingShapes, looksLikeData } from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import {
  DerivedTracker,
  MAX_DERIVED_CHARS,
  MIN_DERIVED_CHARS,
  derivedHeaders,
  derivedParamText,
  derivedParamValues,
  derivedReads,
  derivedSourceFields,
  derivedText,
  sentCookies,
  type JarCookie,
} from "../src/api/recorded-derive.ts";
import {
  descriptionText,
  readDescription,
  type DerivedParam,
  type DerivedValue,
  type RecordedOperation,
} from "../src/api/recorded-description.ts";

const SITE = "shop.example";
const DAY = "2026-12-03";
const TOKEN = "tok-3f9a1c7e5b2d4a6c";
const OTHER = "tok-8e1d2c3b4a596877";

/** A read of the session: its reply holds the token at `csrfToken` and at `data.session.token`. */
function session(token = TOKEN, over: Partial<Observation> = {}): Observation {
  return {
    method: "GET",
    url: "https://shop.example/api/session",
    pageHost: "shop.example",
    requestHeaders: [["Cookie", "sid=s3cr3t-session-value"]],
    requestContentType: "",
    requestBody: null,
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify({
      user: "someone",
      csrfToken: token,
      data: { session: { token } },
    }),
    paymentSignal: false,
    ...over,
  };
}

/** A write to the basket that sends `headers` and the cookies `cookie`. */
function add(headers: [string, string][], cookie = "", over: Partial<Observation> = {}) {
  return {
    method: "POST",
    url: "https://shop.example/api/basket/items",
    pageHost: "shop.example",
    requestHeaders: [...headers, ...(cookie ? [["Cookie", cookie] as [string, string]] : [])],
    requestContentType: "application/json",
    requestBody: JSON.stringify({ productId: 17, quantity: 1 }),
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify({ items: [], total: 0 }),
    paymentSignal: false,
    ...over,
  } satisfies Observation;
}

function record(...observations: Observation[]) {
  const shapes = new RecordingShapes({ site: SITE });
  for (const o of observations) shapes.observe(o);
  return shapes;
}

function op(shapes: RecordingShapes, id: string): RecordedOperation {
  const found = shapes.description(DAY).operations.find((o) => o.id === id);
  if (!found) throw new Error(`no ${id}`);
  return found;
}

const derivedOf = (shapes: RecordingShapes, id = "post-api-basket-items") => op(shapes, id).derived;

describe("RecordingShapes finds where a derived value comes from", () => {
  test("a header that echoes a cookie of the same request", () => {
    const shapes = record(
      add([["X-XSRF-TOKEN", TOKEN]], `sid=abc; XSRF-TOKEN=${TOKEN}`),
      add([["X-XSRF-TOKEN", OTHER]], `XSRF-TOKEN=${OTHER}; sid=abc`),
    );
    expect(derivedOf(shapes)).toEqual([{ header: "X-XSRF-TOKEN", from: { cookie: "XSRF-TOKEN" } }]);
  });

  test("a header that echoes a cookie without a name, like any other cookie", () => {
    // Firefox writes a cookie without a name as its value alone (CookieCommons.cpp,
    // ComposeCookieString); a part `=v` is read as one too, with the value after the `=`.
    for (const [a, b] of [
      [TOKEN, OTHER],
      [`=${TOKEN}`, `=${OTHER}`],
      [`;; ${TOKEN}`, `${OTHER};`],
    ]) {
      const shapes = record(
        add([["X-XSRF-TOKEN", TOKEN]], `sid=abc; ${a}`),
        add([["X-XSRF-TOKEN", OTHER]], `${b}; sid=abc`),
      );
      expect(derivedOf(shapes), a).toEqual([{ header: "X-XSRF-TOKEN", from: { cookie: "" } }]);
    }
  });

  test("a named cookie of the same value is named before the one without a name", () => {
    // Firefox drops a cookie without a name once network.cookie.valueless_cookie is on again.
    const shapes = record(add([["X-XSRF-TOKEN", TOKEN]], `${TOKEN}; XSRF-TOKEN=${TOKEN}`));
    expect(derivedOf(shapes)).toEqual([{ header: "X-XSRF-TOKEN", from: { cookie: "XSRF-TOKEN" } }]);
  });

  test("only the spaces and tabs around a part are trimmed, every one of them", () => {
    const one = (cookie: string) => derivedOf(record(add([["X-XSRF-TOKEN", TOKEN]], cookie)));
    expect(one(`sid=abc; \t ${TOKEN} \t; x=1`)).toEqual([
      { header: "X-XSRF-TOKEN", from: { cookie: "" } },
    ]);
    // A space inside a name is kept, so that name is no token.
    expect(one(`a b=${TOKEN}`)).toEqual([]);
  });

  test("a name of a no-break space is not the cookie without a name", () => {
    // Firefox trims only spaces and tabs around a name (CookieParser.cpp), so the jar holds
    // this cookie under its own name, which is no token.
    const shapes = record(add([["X-XSRF-TOKEN", TOKEN]], `sid=abc; \u00a0=${TOKEN}`));
    expect(derivedOf(shapes)).toEqual([]);
  });

  test("a header that echoes a string field of an earlier reply of a read", () => {
    const shapes = record(session(), add([["X-CSRF-Token", TOKEN]]));
    expect(derivedOf(shapes)).toEqual([
      { header: "X-CSRF-Token", from: { operation: "get-api-session", field: "csrfToken" } },
    ]);
  });

  test("a field two levels down", () => {
    const shapes = record(
      {
        ...session(),
        replyBody: JSON.stringify({ data: { session: { token: TOKEN } } }),
      },
      add([["X-CSRF-Token", TOKEN]]),
    );
    expect(derivedOf(shapes)).toEqual([
      {
        header: "X-CSRF-Token",
        from: { operation: "get-api-session", field: "data.session.token" },
      },
    ]);
  });

  test("the source that held the value every time, after the token changed", () => {
    // `data.session.token` and `csrfToken` hold it both times; `user` never did.
    const shapes = record(
      session(TOKEN),
      add([["X-CSRF-Token", TOKEN]]),
      session(OTHER),
      add([["X-CSRF-Token", OTHER]]),
    );
    expect(derivedOf(shapes)).toEqual([
      { header: "X-CSRF-Token", from: { operation: "get-api-session", field: "csrfToken" } },
    ]);
  });

  test("a cookie is preferred to a read, since it needs no call", () => {
    const shapes = record(session(), add([["X-CSRF-Token", TOKEN]], `csrf=${TOKEN}`));
    expect(derivedOf(shapes)).toEqual([{ header: "X-CSRF-Token", from: { cookie: "csrf" } }]);
  });

  test("a header that matched once and not again is not derived", () => {
    const shapes = record(
      add([["X-XSRF-TOKEN", TOKEN]], `XSRF-TOKEN=${TOKEN}`),
      add([["X-XSRF-TOKEN", OTHER]], `XSRF-TOKEN=${TOKEN}`),
    );
    expect(derivedOf(shapes)).toEqual([]);
    expect(op(shapes, "post-api-basket-items").headers).toEqual(["X-XSRF-TOKEN"]);
  });

  test("a value shorter than MIN_DERIVED_CHARS is a coincidence, not a source", () => {
    const short = "a".repeat(MIN_DERIVED_CHARS - 1);
    const shapes = record(add([["X-Lang", short]], `lang=${short}`));
    expect(derivedOf(shapes)).toEqual([]);
    const long = "b".repeat(MIN_DERIVED_CHARS);
    expect(derivedOf(record(add([["X-Lang", long]], `lang=${long}`)))).toEqual([
      { header: "X-Lang", from: { cookie: "lang" } },
    ]);
  });

  test("a value with a space or over MAX_DERIVED_CHARS is not matched", () => {
    const spaced = "token with spaces";
    expect(derivedOf(record(add([["X-T", spaced]], `t="${spaced}"`)))).toEqual([]);
    const huge = "c".repeat(MAX_DERIVED_CHARS + 1);
    expect(derivedOf(record(add([["X-T", huge]], `t=${huge}`)))).toEqual([]);
  });

  test("a reply that came after the request is not its source", () => {
    const shapes = record(add([["X-CSRF-Token", TOKEN]]), session());
    expect(derivedOf(shapes)).toEqual([]);
  });

  test("the reply of a write is not a source", () => {
    const shapes = record(
      {
        ...session(),
        method: "POST",
        requestContentType: "application/json",
        requestBody: "{}",
      },
      add([["X-CSRF-Token", TOKEN]]),
    );
    expect(derivedOf(shapes)).toEqual([]);
  });

  test("an error reply of a read is not a source", () => {
    const shapes = record(session(TOKEN, { status: 500 }), add([["X-CSRF-Token", TOKEN]]));
    expect(derivedOf(shapes)).toEqual([]);
  });

  test("a read that is its own source is not derived", () => {
    const shapes = record(session(), {
      ...session(),
      requestHeaders: [["X-CSRF-Token", TOKEN]],
    });
    expect(derivedOf(shapes, "get-api-session")).toEqual([]);
  });

  test("a read whose own value comes from another read is not a source", () => {
    // D1b fetches one read for a write; a chain of reads is never followed.
    const shapes = record(
      {
        ...session(OTHER),
        url: "https://shop.example/api/boot",
      },
      session(TOKEN, { requestHeaders: [["X-Boot", OTHER]] }),
      add([["X-CSRF-Token", TOKEN]]),
    );
    expect(derivedOf(shapes, "get-api-session")).toEqual([
      { header: "X-Boot", from: { operation: "get-api-boot", field: "csrfToken" } },
    ]);
    expect(derivedOf(shapes)).toEqual([]);
  });

  test("a field whose name reads as data is never named", () => {
    const shapes = record(
      {
        ...session(),
        replyBody: JSON.stringify({ a1b2c3d4e5: TOKEN }),
      },
      add([["X-CSRF-Token", TOKEN]]),
    );
    expect(derivedOf(shapes)).toEqual([]);
  });

  test("a cookie whose name reads as data is never named", () => {
    for (const name of [
      "sess_8f3a9c2e7b1d4f60",
      "tok-3f9a1c7e",
      "john.smith",
      "alice_smith_1987",
    ]) {
      expect(derivedOf(record(add([["X-T", TOKEN]], `${name}=${TOKEN}`)))).toEqual([]);
    }
  });

  test("a header the browser sets is never derived; Authorization may be", () => {
    const shapes = record(add([["Authorization", TOKEN]], `auth=${TOKEN}`));
    expect(derivedOf(shapes)).toEqual([{ header: "Authorization", from: { cookie: "auth" } }]);
    expect(derivedOf(record(add([["X-Forwarded-Host", TOKEN]], `r=${TOKEN}`)))).toEqual([]);
  });

  test("operations merged by gap G1 keep the source of each request", () => {
    const shapes = record(
      session(),
      ...["alpha", "beta", "gamma"].map((name) =>
        add([["X-CSRF-Token", TOKEN]], "", { url: `https://shop.example/api/basket/${name}` }),
      ),
    );
    expect(derivedOf(shapes, "post-api-basket-p1")).toEqual([
      { header: "X-CSRF-Token", from: { operation: "get-api-session", field: "csrfToken" } },
    ]);
  });

  test("a source on another of the site's hosts is named by its id", () => {
    const shapes = record(
      session(TOKEN, { url: "https://api.shop.example/session" }),
      add([["X-CSRF-Token", TOKEN]]),
    );
    expect(derivedOf(shapes)).toEqual([
      { header: "X-CSRF-Token", from: { operation: "api:get-session", field: "csrfToken" } },
    ]);
  });

  test("a GraphQL query's reply is a source", () => {
    const shapes = record(
      {
        ...session(),
        method: "POST",
        url: "https://shop.example/graphql",
        requestContentType: "application/json",
        requestBody: JSON.stringify({ query: "query Me { me { csrf } }" }),
        replyBody: JSON.stringify({ data: { me: { csrf: TOKEN } } }),
      },
      add([["X-CSRF-Token", TOKEN]]),
    );
    expect(derivedOf(shapes)).toEqual([
      { header: "X-CSRF-Token", from: { operation: "query-Me", field: "data.me.csrf" } },
    ]);
  });

  test("an operation past the cap is never compared", () => {
    const shapes = new RecordingShapes({ site: SITE, maxOperations: 1 });
    shapes.observe(session());
    shapes.observe(add([["X-CSRF-Token", TOKEN]], `csrf=${TOKEN}`));
    const ids = shapes.description(DAY).operations.map((o) => o.id);
    expect(ids).toEqual(["get-api-session"]);
    expect(derivedOf(shapes, "get-api-session")).toEqual([]);
  });

  test("clear() forgets every value compared", () => {
    const shapes = record(session());
    shapes.clear();
    shapes.observe(add([["X-CSRF-Token", TOKEN]]));
    expect(derivedOf(shapes)).toEqual([]);
  });

  test("the description reads back and holds no value", () => {
    const shapes = record(
      session(),
      add([["X-CSRF-Token", TOKEN]], `XSRF-TOKEN=${OTHER}`),
      add(
        [
          ["X-CSRF-Token", TOKEN],
          ["X-XSRF-TOKEN", OTHER],
        ],
        `XSRF-TOKEN=${OTHER}`,
      ),
    );
    const description = shapes.description(DAY);
    expect(derivedOf(shapes)).toEqual([
      { header: "X-CSRF-Token", from: { operation: "get-api-session", field: "csrfToken" } },
      { header: "X-XSRF-TOKEN", from: { cookie: "XSRF-TOKEN" } },
    ]);
    const text = descriptionText(description);
    const back = readDescription(text);
    if ("error" in back) throw new Error(back.error);
    expect(descriptionText(back.description)).toBe(text);
    expect(
      back.description.operations.find((o) => o.id === "post-api-basket-items")?.derived,
    ).toHaveLength(2);
    for (const value of [TOKEN, OTHER, "s3cr3t-session-value", "someone"]) {
      expect(text).not.toContain(value);
    }
  });

  test("no value of any traffic reaches the description (property)", async () => {
    const value = fc.stringMatching(/^[\x21-\x7e]{8,40}$/).filter((v) => !/[;,"\\=]/.test(v));
    const name = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_.-]{0,19}$/);
    await fc.assert(
      fc.property(value, value, name, name, (a, b, cookieName, field) => {
        const marker = `MARK${a}`;
        // The names the description shows by design. fast-check gives names and values the same
        // strings from its list of dangerous ones ("__proto__"), and a value that is part of a
        // name is no leak; a value has no space, so it cannot span two names.
        const names = ["get-api-session", "post-api-basket-items", "X-Other", "X-CSRF-Token"]
          .concat(cookieName, field)
          .join(" ");
        const shapes = record(
          { ...session(), replyBody: JSON.stringify({ [field]: marker, other: b }) },
          add([["X-CSRF-Token", marker]], `${cookieName}=${marker}; d=${b}`),
          add([["X-Other", b]], `d=${b}`),
        );
        const description = shapes.description(DAY);
        const text = descriptionText(description);
        if (!names.includes(marker)) expect(text).not.toContain(marker);
        if (!names.includes(b)) expect(text).not.toContain(b);
        for (const op of description.operations) {
          for (const d of op.derived) {
            if ("cookie" in d.from) expect(looksLikeData(d.from.cookie)).toBe(false);
            else
              for (const part of d.from.field.split(".")) expect(looksLikeData(part)).toBe(false);
          }
        }
        expect("error" in readDescription(text)).toBe(false);
      }),
      { numRuns: 300 },
    );
    // 300 recordings, each described and read back: about a second on a quiet machine, which a
    // loaded one stretched past Vitest's 5 s default.
  }, 30_000);
});

describe("DerivedTracker stays bounded whatever a page sends", () => {
  test("candidates per header, headers and parameters per operation and indexed values", () => {
    const tracker = new DerivedTracker({ cookieName: () => true });
    const cookie = Array.from({ length: 200 }, (_, i) => `c${"x".repeat(60)}${i}=${TOKEN}`).join(
      "; ",
    );
    const headers = Array.from({ length: 300 }, (_, i): [string, string] => [`X-H${i}`, TOKEN]);
    const params = Array.from(
      { length: 600 },
      (_, i): ["path" | "query" | "body", string, string] => [
        (["path", "query", "body"] as const)[i % 3] as "path" | "query" | "body",
        `n${i}`,
        TOKEN,
      ],
    );
    for (let i = 0; i < 50; i++) {
      tracker.request({ op: "write", read: false, headers, cookie, reply: undefined, params });
      tracker.request({
        op: `read${i}`,
        read: true,
        headers: [],
        cookie: "",
        reply: Object.fromEntries(
          Array.from({ length: 300 }, (_, j) => [`f${j}`, `value-${i}-${j}-padding`]),
        ),
      });
    }
    const size = tracker.size;
    expect(size.operations).toBe(1);
    expect(size.headers).toBeLessThanOrEqual(64);
    expect(size.params).toBeLessThanOrEqual(160);
    expect(size.candidates).toBeLessThanOrEqual((64 + 160) * 8);
    expect(size.values).toBeLessThanOrEqual(1024);
    tracker.clear();
    expect(tracker.size).toEqual({
      operations: 0,
      headers: 0,
      params: 0,
      candidates: 0,
      values: 0,
      stored: 0,
    });
  });
});

describe("derivedHeaders", () => {
  const derived: DerivedValue[] = [
    { header: "X-XSRF-TOKEN", from: { cookie: "XSRF-TOKEN" } },
    { header: "X-CSRF-Token", from: { operation: "get-session", field: "data.csrf" } },
  ];
  const replies = new Map<string, unknown>([["get-session", { data: { csrf: TOKEN } }]]);
  const cookies = new Map([["XSRF-TOKEN", OTHER]]);

  test("each header with its value fetched fresh", () => {
    expect(derivedHeaders(derived, { cookies, replies })).toEqual([
      ["X-XSRF-TOKEN", OTHER],
      ["X-CSRF-Token", TOKEN],
    ]);
  });

  test("none derived: no header", () => {
    expect(derivedHeaders([], { cookies: new Map(), replies: new Map() })).toEqual([]);
  });

  test("a cookie without a name is read from the jar like any other", () => {
    const nameless: DerivedValue[] = [{ header: "X-XSRF-TOKEN", from: { cookie: "" } }];
    expect(derivedHeaders(nameless, { cookies: new Map([["", OTHER]]), replies })).toEqual([
      ["X-XSRF-TOKEN", OTHER],
    ]);
    expect(derivedHeaders(nameless, { cookies, replies })).toEqual({
      missing: "cookie without a name",
    });
  });

  test("a cookie the jar does not hold is missing", () => {
    expect(derivedHeaders(derived, { cookies: new Map(), replies })).toEqual({
      missing: "cookie XSRF-TOKEN",
    });
  });

  test("a reply without the field, or with another type there, is missing", () => {
    const missing = { missing: "field data.csrf of get-session" };
    for (const reply of [{}, { data: {} }, { data: { csrf: 5 } }, { data: [TOKEN] }, null, TOKEN]) {
      expect(
        derivedHeaders(derived, { cookies, replies: new Map([["get-session", reply]]) }),
      ).toEqual(missing);
    }
    expect(derivedHeaders(derived, { cookies, replies: new Map() })).toEqual(missing);
  });

  test("a value that cannot be a header's value as it is, is missing", () => {
    for (const bad of ["", "short", `${TOKEN}\r\nX-Evil: 1`, `${TOKEN} x`, "é".repeat(10)]) {
      expect(derivedHeaders(derived, { cookies: new Map([["XSRF-TOKEN", bad]]), replies })).toEqual(
        { missing: "cookie XSRF-TOKEN" },
      );
    }
    expect(
      derivedHeaders(derived, {
        cookies: new Map([["XSRF-TOKEN", "d".repeat(MAX_DERIVED_CHARS + 1)]]),
        replies,
      }),
    ).toEqual({ missing: "cookie XSRF-TOKEN" });
  });

  test("a path never reads an inherited property", () => {
    const d: DerivedValue[] = [
      { header: "X-T", from: { operation: "get-session", field: "constructor.name" } },
    ];
    expect(derivedHeaders(d, { cookies, replies: new Map([["get-session", {}]]) })).toEqual({
      missing: "field constructor.name of get-session",
    });
  });
});

describe("derivedText and derivedReads", () => {
  test("behaviour 27's wording", () => {
    expect(derivedText({ header: "X-XSRF-TOKEN", from: { cookie: "XSRF-TOKEN" } })).toBe(
      "X-XSRF-TOKEN: cookie XSRF-TOKEN",
    );
    expect(derivedText({ header: "X-XSRF-TOKEN", from: { cookie: "" } })).toBe(
      "X-XSRF-TOKEN: cookie without a name",
    );
    expect(
      derivedText({
        header: "X-CSRF-Token",
        from: { operation: "get-session", field: "csrfToken" },
      }),
    ).toBe("X-CSRF-Token: field csrfToken of get-session");
  });

  test("the reads a call makes for its derived values, each once", () => {
    expect(
      derivedReads([
        { header: "A", from: { operation: "get-session", field: "a" } },
        { header: "B", from: { cookie: "b" } },
        { header: "C", from: { operation: "get-session", field: "c" } },
        { header: "D", from: { operation: "api:get-boot", field: "d" } },
      ]),
    ).toEqual(["api:get-boot", "get-session"]);
  });
});

describe("sentCookies: the cookies a jar sends to an address (RA12)", () => {
  const URL_ = "https://shop.example/api/basket/items";
  const jar = (over: Partial<JarCookie>): JarCookie => ({
    name: "XSRF-TOKEN",
    value: TOKEN,
    host: "shop.example",
    domain: false,
    path: "/",
    httpOnly: false,
    created: 1,
    ...over,
  });

  test("a cookie of the host, or of a domain the host is in, on a path the address is under", () => {
    expect(sentCookies([jar({})], URL_)).toEqual(new Map([["XSRF-TOKEN", TOKEN]]));
    expect(sentCookies([jar({ path: "/api" })], URL_).get("XSRF-TOKEN")).toBe(TOKEN);
    expect(sentCookies([jar({ path: "/api/" })], URL_).get("XSRF-TOKEN")).toBe(TOKEN);
    expect(sentCookies([jar({ path: "/api/basket/items" })], URL_).size).toBe(1);
    const sub = "https://api.shop.example/graphql";
    expect(sentCookies([jar({ domain: true })], sub).get("XSRF-TOKEN")).toBe(TOKEN);
    expect(sentCookies([jar({ name: "" })], URL_)).toEqual(new Map([["", TOKEN]]));
  });

  test("never one of another host or path, nor an HttpOnly one", () => {
    for (const over of [
      { host: "api.shop.example" },
      { host: "other.example", domain: true },
      { host: "hop.example", domain: true },
      { path: "/ap" },
      { path: "/api/basket/items/1" },
      { path: "/account" },
      { httpOnly: true },
    ]) {
      expect(sentCookies([jar(over)], URL_), JSON.stringify(over)).toEqual(new Map());
    }
    // A host-only cookie of the site is not sent to its other hosts.
    expect(sentCookies([jar({})], "https://api.shop.example/x")).toEqual(new Map());
  });

  test("the first of a name in the browser's order: the longest path, then the oldest", () => {
    const cookies = [
      jar({ value: "root-old-value", created: 1 }),
      jar({ value: "root-new-value", created: 2 }),
      jar({ value: "api-path-value", path: "/api", created: 3 }),
    ];
    expect(sentCookies(cookies, URL_).get("XSRF-TOKEN")).toBe("api-path-value");
    expect(sentCookies(cookies.slice(0, 2).reverse(), URL_).get("XSRF-TOKEN")).toBe(
      "root-old-value",
    );
    // An HttpOnly cookie of the name is skipped, not sent in its place.
    const shadow = [jar({ value: "http-only-value", path: "/api", httpOnly: true }), jar({})];
    expect(sentCookies(shadow, URL_).get("XSRF-TOKEN")).toBe(TOKEN);
  });

  test("an address that is not https sends none", () => {
    expect(sentCookies([jar({})], "http://shop.example/api/basket/items")).toEqual(new Map());
    expect(sentCookies([jar({})], "not an address")).toEqual(new Map());
  });
});

// Behaviour 63, decision 41: a query parameter, a path parameter, a top-level body field and a
// form's field may be derived as a header is, from three matching requests.
describe("RecordingShapes finds where a derived parameter comes from", () => {
  const CARTS = [
    "3f2a9c1e-7b4d-4e8a-9c0d-1a2b3c4d5e6f",
    "8b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "c0ffee00-1111-4222-8333-444455556666",
  ];
  const STORE = "store-k204-helsinki";
  const FORM = "Fk7Qz2mXv9LpA1bC";

  /** The basket's read: its reply holds the basket's id at `cartId`. */
  const cart = (id: string, path = "/api/cart"): Observation => ({
    ...session(),
    url: `https://shop.example${path}`,
    replyBody: JSON.stringify({ cartId: id, lines: [] }),
  });

  /** A line added to the basket `id`, with the store's cookie in the query, the form key in the body. */
  const line = (
    id: string,
    product: number,
    {
      store = STORE,
      form = FORM,
      cookie = `shop_store=${store}; shop_form=${form}`,
    }: { store?: string; form?: string; cookie?: string } = {},
  ): Observation => ({
    method: "POST",
    url: `https://shop.example/api/carts/${id}/lines?store=${store}`,
    pageHost: "shop.example",
    requestHeaders: [["Cookie", cookie]],
    requestContentType: "application/json",
    requestBody: JSON.stringify({ product, quantity: 1, form_key: form }),
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify({ count: product }),
    paymentSignal: false,
  });

  const three = (over: (i: number) => Observation[] = (i) => [cart(CARTS[i] as string)]) =>
    [0, 1, 2].flatMap((i) => [...over(i), line(CARTS[i] as string, i + 1)]);

  const LINES = "post-api-carts-p1-lines";
  const paramsOf = (shapes: RecordingShapes, id = LINES) => op(shapes, id).derivedParams ?? [];

  test("a path parameter from a read's field, a query parameter and a body field from cookies", () => {
    const shapes = record(...three());
    expect(op(shapes, LINES).path).toBe("/api/carts/{p1}/lines");
    expect(paramsOf(shapes)).toEqual([
      { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ]);
    // The headers' list is as it was: a parameter is never named there.
    expect(op(shapes, LINES).derived).toEqual([]);
  });

  test("page storage entries that are not three strings are passed over", () => {
    // A content process sends them: none may stop the request's own derivation.
    const storage = [[5, "", STORE], ["shop.store", 5, STORE], "abc", ["k", "", 7]];
    const shapes = record(
      ...three().map((o) => (o.method === "POST" ? ({ ...o, storage } as Observation) : o)),
    );
    expect(paramsOf(shapes).map((d) => d.name)).toEqual(["p1", "store", "form_key"]);
  });

  test("a form's field is derived as a JSON body's top-level field is", () => {
    const form = (id: string, product: number): Observation => ({
      ...line(id, product),
      url: `https://shop.example/api/carts/${id}/add`,
      requestContentType: "application/x-www-form-urlencoded",
      requestBody: `product=${product}&qty=1&form_key=${FORM}`,
    });
    const shapes = record(
      ...[0, 1, 2].flatMap((i) => [cart(CARTS[i] as string), form(CARTS[i] as string, i + 1)]),
    );
    expect(paramsOf(shapes, "post-api-carts-p1-add")).toEqual([
      { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ]);
  });

  test("seen in two requests, a parameter is not derived", () => {
    const shapes = record(
      cart(CARTS[0] as string),
      line(CARTS[0] as string, 1),
      cart(CARTS[1] as string),
      line(CARTS[1] as string, 2),
    );
    expect(paramsOf(shapes)).toEqual([]);
  });

  test("a parameter that matched twice and not a third time is not derived", () => {
    const shapes = record(
      cart(CARTS[0] as string),
      line(CARTS[0] as string, 1),
      cart(CARTS[1] as string),
      line(CARTS[1] as string, 2),
      cart(CARTS[2] as string),
      // A basket id no reply held, and a form key that is not the cookie's.
      line("deadbeef-0000-4000-8000-000000000000", 3, {
        form: "Zz9Yy8Xx7Ww6Vv5U",
        cookie: `shop_store=${STORE}; shop_form=${FORM}`,
      }),
    );
    expect(paramsOf(shapes)).toEqual([
      { in: "query", name: "store", from: { cookie: "shop_store" } },
    ]);
  });

  test("a request whose value matched nothing counts against it, whatever its form", () => {
    // Three lines whose path held the basket's id, then two with a short id and a body whose
    // form key was a number: each carried the parameter, so each must have matched.
    const short = (n: number): Observation => ({
      ...line("ab12", n),
      requestBody: JSON.stringify({ product: n, quantity: 1, form_key: 12345678 }),
    });
    const shapes = record(...three(), short(4), short(5));
    expect(paramsOf(shapes).map((d) => `${d.in} ${d.name}`)).toEqual(["query store"]);
  });

  test("a name repeated in one request counts once, and twice with two values matches none", () => {
    const repeated = (id: string, n: number, store = STORE) => ({
      ...line(id, n),
      url: `https://shop.example/api/carts/${id}/lines?store=${STORE}&store=${store}`,
    });
    // One request that repeats the store three times is still one request.
    expect(paramsOf(record(cart(CARTS[0] as string), repeated(CARTS[0] as string, 1)))).toEqual([]);
    const twice = record(
      ...[0, 1, 2].flatMap((i) => [
        cart(CARTS[i] as string),
        repeated(CARTS[i] as string, i + 1, i === 2 ? "store-elsewhere" : STORE),
      ]),
    );
    expect(paramsOf(twice).map((d) => `${d.in} ${d.name}`)).toEqual(["path p1", "body form_key"]);
  });

  test("a read that needs an argument is no source", () => {
    const shapes = record(
      ...three((i) => [cart(CARTS[i] as string, `/api/users/${CARTS[2 - i]}/cart`)]),
    );
    expect(paramsOf(shapes).filter((d) => d.in === "path")).toEqual([]);
  });

  test("a GraphQL variable is not derived", () => {
    const mutation = (id: string, n: number): Observation => ({
      ...line(id, n),
      url: "https://shop.example/graphql",
      requestBody: JSON.stringify({
        operationName: "AddLine",
        query: "mutation AddLine($cart: String!, $n: Int!) { addLine(cart: $cart, n: $n) { id } }",
        variables: { cart: id, n },
      }),
    });
    const shapes = record(
      ...[0, 1, 2].flatMap((i) => [cart(CARTS[i] as string), mutation(CARTS[i] as string, i)]),
    );
    const gql = shapes.description(DAY).operations.find((o) => o.kind === "graphql");
    expect(gql?.derivedParams ?? []).toEqual([]);
  });

  test("a derived parameter is never also a kept value", () => {
    const shapes = record(...three());
    const kept = JSON.stringify(shapes.constants());
    for (const value of [STORE, FORM, ...CARTS]) expect(kept).not.toContain(value);
  });

  test("the description reads back with its derived parameters and holds no value", () => {
    const description = record(...three()).description(DAY);
    const text = descriptionText(description);
    for (const value of [STORE, FORM, ...CARTS]) expect(text).not.toContain(value);
    const back = readDescription(text);
    expect("description" in back && back.description).toEqual(description);
  });

  test("an operation that derives no parameter has no derivedParams in its text", () => {
    const shapes = record(session(), add([["X-CSRF-Token", TOKEN]]));
    expect(descriptionText(shapes.description(DAY))).not.toContain("derivedParams");
  });
});

describe("readDescription holds derivedParams to the operation's own places", () => {
  const LINES = {
    id: "post-api-carts-p1-lines",
    kind: "rest",
    read: false,
    callable: true,
    method: "POST",
    host: "shop.example",
    from: "shop.example",
    path: "/api/carts/{p1}/lines",
    query: ["store"],
    headers: [],
    body: { type: "json", fields: { form_key: "string", product: "number" } },
    status: 200,
    replyTop: "object",
    reply: {},
    replyAlways: [],
    seen: 3,
    derived: [],
  };
  const CART = {
    ...LINES,
    id: "get-api-cart",
    read: true,
    method: "GET",
    path: "/api/cart",
    query: [],
    body: null,
    reply: { cartId: "string" },
  };
  const text = (derivedParams: unknown) =>
    JSON.stringify({
      format: 1,
      site: "shop.example",
      recorded: DAY,
      excluded: 0,
      dropped: 0,
      operations: [CART, { ...LINES, derivedParams }],
    });
  const from = { operation: "get-api-cart", field: "cartId" };

  test("a path, a query and a body parameter of the operation", () => {
    const got = readDescription(
      text([
        { in: "path", name: "p1", from },
        { in: "query", name: "store", from: { cookie: "shop_store" } },
        { in: "body", name: "form_key", from: { cookie: "shop_form" } },
      ]),
    );
    expect("error" in got ? got.error : "").toBe("");
  });

  test.each([
    [[{ in: "path", name: "p2", from }], 'derivedParams names "p2"'],
    [[{ in: "query", name: "lang", from }], 'derivedParams names "lang"'],
    [[{ in: "body", name: "quantity", from }], 'derivedParams names "quantity"'],
    [[{ in: "header", name: "X-Token", from }], "derivedParams in is not path, query or body"],
    [
      [
        { in: "path", name: "p1", from },
        { in: "path", name: "p1", from: { cookie: "c" } },
      ],
      'derivedParams names "p1" twice',
    ],
    [
      [{ in: "path", name: "p1", from: { operation: "post-api-carts-p1-lines", field: "id" } }],
      "which is not a read",
    ],
    [[{ in: "path", name: "p1", from: { operation: "get-api-gone", field: "id" } }], "not hold"],
    [[{ in: "path", name: "p1", from: { cookie: "a b" } }], "derivedParams from names no cookie"],
  ])("refuses %j", (list, error) => {
    const got = readDescription(text(list));
    expect("error" in got ? got.error : "").toContain(error);
  });
});

describe("a list body has no derived parameter (decision 53)", () => {
  test("the reader refuses one among its elements' fields", () => {
    const list = {
      id: "patch-api-lines",
      kind: "rest",
      read: false,
      callable: true,
      method: "PATCH",
      host: "shop.example",
      from: "shop.example",
      path: "/api/lines",
      query: [],
      headers: [],
      body: { type: "json", list: true, fields: { form_key: "string", product: "number" } },
      status: 200,
      replyTop: "object",
      reply: {},
      replyAlways: [],
      seen: 3,
      derived: [],
      derivedParams: [{ in: "body", name: "form_key", from: { cookie: "shop_form" } }],
    };
    const got = readDescription(
      JSON.stringify({
        format: 1,
        site: "shop.example",
        recorded: DAY,
        excluded: 0,
        dropped: 0,
        operations: [list],
      }),
    );
    expect("error" in got ? got.error : "").toContain('derivedParams names "form_key"');
  });
});

describe("derivedParamValues", () => {
  const params: DerivedParam[] = [
    { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
    { in: "query", name: "store", from: { cookie: "shop_store" } },
  ];
  const cookies = new Map([["shop_store", "store-k204-helsinki"]]);

  test("each parameter with its value fetched fresh, keyed by its place", () => {
    const replies = new Map([["get-api-cart", { cartId: "3f2a9c1e-7b4d-4e8a" }]]);
    expect(derivedParamValues(params, { cookies, replies })).toEqual(
      new Map([
        ["path p1", "3f2a9c1e-7b4d-4e8a"],
        ["query store", "store-k204-helsinki"],
      ]),
    );
  });

  test("a value that cannot be sent as it is, is missing, named by its source", () => {
    for (const cartId of ["short", "has a space in it", 12345678901, "x".repeat(4097)]) {
      const replies = new Map([["get-api-cart", { cartId }]]);
      expect(derivedParamValues(params, { cookies, replies })).toEqual({
        missing: "p1 (field cartId of get-api-cart)",
      });
    }
  });

  test("derivedParamText names the parameter and its source", () => {
    expect(params.map(derivedParamText)).toEqual([
      "p1: field cartId of get-api-cart",
      "store: cookie shop_store",
    ]);
  });

  test("derivedSourceFields counts a parameter's source as a header's", () => {
    expect(
      derivedSourceFields(
        [
          { derived: [], derivedParams: params },
          { derived: [{ header: "X-T", from: { operation: "get-api-cart", field: "token" } }] },
        ],
        "get-api-cart",
      ),
    ).toEqual(["cartId", "token"]);
  });
});
