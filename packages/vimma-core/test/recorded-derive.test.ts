// Where a derived value comes from (docs/specs/recorded-apis.md behaviour 27, decision 12): a
// header a page's script set whose value is a cookie of the same request, or a string field of an
// earlier reply of a read, is described by its source; its value is never kept (behaviour 10).
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { RecordingShapes, looksLikeData } from "../src/api/recorded-shape.mjs";
import type { Observation } from "../src/api/recorded-shape.mjs";
import {
  DerivedTracker,
  MAX_DERIVED_CHARS,
  MIN_DERIVED_CHARS,
  derivedHeaders,
  derivedReads,
  derivedText,
  sentCookies,
  type JarCookie,
} from "../src/api/recorded-derive.mjs";
import {
  descriptionText,
  readDescription,
  type DerivedValue,
  type RecordedOperation,
} from "../src/api/recorded-description.mjs";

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

  test("no value of any traffic reaches the description (property)", () => {
    const value = fc.stringMatching(/^[\x21-\x7e]{8,40}$/).filter((v) => !/[;,"\\=]/.test(v));
    const name = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_.-]{0,19}$/);
    fc.assert(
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
  });
});

describe("DerivedTracker stays bounded whatever a page sends", () => {
  test("candidates per header, headers per operation and indexed values", () => {
    const tracker = new DerivedTracker({ cookieName: () => true });
    const cookie = Array.from({ length: 200 }, (_, i) => `c${"x".repeat(60)}${i}=${TOKEN}`).join(
      "; ",
    );
    const headers = Array.from({ length: 300 }, (_, i): [string, string] => [`X-H${i}`, TOKEN]);
    for (let i = 0; i < 50; i++) {
      tracker.request({ op: "write", read: false, headers, cookie, reply: undefined });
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
    expect(size.candidates).toBeLessThanOrEqual(64 * 8);
    expect(size.values).toBeLessThanOrEqual(1024);
    tracker.clear();
    expect(tracker.size).toEqual({ operations: 0, headers: 0, candidates: 0, values: 0 });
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
