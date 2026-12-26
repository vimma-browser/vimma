// The recorded description (docs/specs/recorded-apis.md behaviours 13, 21 and 31): the file
// apis/<name>.recorded.json and the seen list in memory are one object. Its text is deterministic,
// so a description written twice is the same file; reading it never throws and refuses anything
// outside the format, because a hand-edited or tampered file must not widen where a call with
// the user's session may go.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  AGE_WARNING_DAYS,
  DESCRIPTION_FORMAT,
  MAX_DESCRIPTION_CHARS,
  MAX_RECORDED_OPERATIONS,
  MAX_SHAPE_FIELDS,
  RECORDED_SUFFIX,
  describedAge,
  descriptionText,
  needsCookie,
  isOwnHost,
  readDescription,
  siteProblem,
} from "../src/api/recorded-description.ts";

const FIXTURE = readFileSync(
  new URL("./fixtures/recorded/shop.recorded.json", import.meta.url),
  "utf8",
);

/** A fresh, mutable copy of the fixture's object. */
function shop(): any {
  return JSON.parse(FIXTURE);
}

/** The refusal `readDescription` gives for `value` written as JSON, or null when it reads. */
function refusal(value: unknown): string | null {
  const r = readDescription(JSON.stringify(value));
  return "error" in r ? r.error : null;
}

/** The fixture with `edit` applied to its copy. */
function edited(edit: (d: any) => void): any {
  const d = shop();
  edit(d);
  return d;
}

const op = (d: any, id: string) => d.operations.find((o: any) => o.id === id);
const GET = "get-api-products-p1";
const POST = "post-api-basket-items";
const GQL = "api:query-SearchProducts";

describe("constants", () => {
  test("the format's numbers", () => {
    expect(DESCRIPTION_FORMAT).toBe(1);
    expect(RECORDED_SUFFIX).toBe(".recorded.json");
    expect(MAX_RECORDED_OPERATIONS).toBe(500);
    expect(AGE_WARNING_DAYS).toBe(30);
  });
});

describe("descriptionText", () => {
  test("the fixture reads and writes back byte for byte", () => {
    const r = readDescription(FIXTURE);
    if (!("description" in r)) throw new Error(r.error);
    expect(descriptionText(r.description)).toBe(FIXTURE);
  });

  test("is the same text whatever order operations, names and lists came in", () => {
    const d = shop();
    d.operations.reverse();
    const get = op(d, GET);
    get.reply = { price: { currency: "string", amount: "number" }, name: "string", id: "number" };
    get.replyAlways = ["price", "id", "name"];
    // Keys of an object in another order than the typedef's.
    d.operations = d.operations.map((o: any) => Object.fromEntries(Object.entries(o).reverse()));
    const shuffled: any = Object.fromEntries(Object.entries(d).reverse());
    expect(descriptionText(shuffled)).toBe(FIXTURE);
  });

  test("ends with a newline and indents by two spaces", () => {
    const r = readDescription(FIXTURE);
    if (!("description" in r)) throw new Error(r.error);
    const text = descriptionText(r.description);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.split("\n")[1]).toBe('  "format": 1,');
  });

  test("a field named __proto__ is written as a field, and refused on reading", () => {
    const d = edited((d) => {
      op(d, GET).reply = JSON.parse('{"__proto__": "string", "id": "number"}');
    });
    const text = descriptionText(d);
    expect(text).toContain('"__proto__": "string"');
    expect(readDescription(text)).toEqual({ error: expect.stringMatching(/reply/) });
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});

describe("readDescription refuses", () => {
  test("the fixture reads", () => {
    expect(refusal(shop())).toBeNull();
  });

  test("text over MAX_DESCRIPTION_CHARS", () => {
    const r = readDescription(" ".repeat(MAX_DESCRIPTION_CHARS) + FIXTURE);
    expect(r).toEqual({ error: expect.stringMatching(/too long/) });
  });

  test("text that is not JSON, or not an object", () => {
    for (const text of ["", "{", "not json", "null", "[]", "1", '"x"']) {
      const r = readDescription(text);
      expect("error" in r, text).toBe(true);
    }
  });

  test("a value that is not text", () => {
    expect("error" in readDescription(undefined as any)).toBe(true);
    expect("error" in readDescription({} as any)).toBe(true);
  });

  test("a format other than 1", () => {
    for (const format of [0, 2, "1", null]) {
      expect(refusal(edited((d) => (d.format = format)))).toMatch(/format/);
    }
  });

  // Decision 74: paging names only the paging names of the operation's own query.
  test("a paging list that names no paging name of its query, or none", () => {
    const paging = (query: string[], names: unknown) =>
      refusal(
        edited((d) => {
          op(d, GET).query = query;
          op(d, GET).paging = names;
        }),
      );
    expect(paging(["lang", "offset"], ["offset"])).toBeNull();
    expect(paging(["lang", "offset"], ["page"])).toMatch(/paging/);
    expect(paging(["lang", "offset"], ["lang"])).toMatch(/paging/);
    expect(paging(["lang", "offset"], [])).toMatch(/paging is empty/);
    expect(paging(["lang", "offset"], ["offset", "offset"])).toMatch(/twice/);
    expect(paging(["lang", "offset"], "offset")).toMatch(/paging/);
  });

  test("an unknown key at each level", () => {
    const places: [string, (d: any) => void][] = [
      ["top", (d) => (d.extra = 1)],
      ["operation", (d) => (op(d, GET).extra = 1)],
      ["body", (d) => (op(d, POST).body.extra = 1)],
      ["graphql", (d) => (op(d, GQL).graphql.extra = 1)],
      ["derived", (d) => (op(d, POST).derived[0].extra = 1)],
      ["derived from", (d) => (op(d, POST).derived[0].from.extra = 1)],
    ];
    for (const [where, edit] of places) {
      expect(refusal(edited(edit)), where).toMatch(/extra/);
    }
  });

  test("a missing key", () => {
    expect(refusal(edited((d) => delete d.dropped))).toMatch(/dropped/);
    expect(refusal(edited((d) => delete op(d, GET).replyAlways))).toMatch(/replyAlways/);
  });

  test("a value of the wrong type", () => {
    const wrong: [string, (d: any) => void][] = [
      ["excluded", (d) => (d.excluded = -1)],
      ["dropped", (d) => (d.dropped = 1.5)],
      ["recorded", (d) => (d.recorded = "2026-02-30")],
      ["recorded", (d) => (d.recorded = "3.12.2026")],
      ["operations", (d) => (d.operations = {})],
      ["kind", (d) => (op(d, GET).kind = "soap")],
      ["read", (d) => (op(d, GET).read = "yes")],
      ["callable", (d) => (op(d, GET).callable = 1)],
      ["method", (d) => (op(d, GET).method = "get")],
      ["path", (d) => (op(d, GET).path = "api/products")],
      ["path", (d) => (op(d, GET).path = "/api/products/{p2}")],
      ["path", (d) => (op(d, GET).path = "/api/{p1}/x{p2}")],
      ["query", (d) => (op(d, GET).query = ["lang", "lang"])],
      ["query", (d) => (op(d, GET).query = [1])],
      ["headers", (d) => (op(d, POST).headers = ["Bad Header"])],
      ["body", (d) => (op(d, POST).body = { type: "xml", fields: {} })],
      ["body", (d) => (op(d, POST).body = { type: "other", contentType: 5 })],
      ["status", (d) => (op(d, GET).status = 99)],
      ["replyTop", (d) => (op(d, GET).replyTop = "string")],
      ["reply", (d) => (op(d, GET).replyTop = "array")],
      ["seen", (d) => (op(d, GET).seen = -2)],
      ["derived", (d) => (op(d, GET).derived = {})],
      ["header", (d) => (op(d, POST).derived[0].header = "a b")],
      ["graphql", (d) => (op(d, GET).graphql = op(d, GQL).graphql)],
      ["graphql", (d) => delete op(d, GQL).graphql],
      ["name", (d) => (op(d, GQL).graphql.name = "1Search")],
      ["type", (d) => (op(d, GQL).graphql.type = "fragment")],
      ["variables", (d) => (op(d, GQL).graphql.variables = { term: "text" })],
      ["hash", (d) => (op(d, GQL).graphql.hash = "ABC")],
      ["document", (d) => (op(d, GQL).graphql.document = 1)],
      ["transport", (d) => (op(d, GQL).graphql.transport = "put")],
    ];
    for (const [key, edit] of wrong) {
      expect(refusal(edited(edit)), key).toMatch(new RegExp(key));
    }
  });

  test("a shape that is not a FieldShape", () => {
    const bad: unknown[] = [
      "text",
      "null|string",
      "string|string",
      [],
      ["string", "number"],
      1,
      null,
      { "bad name": "string" },
      Object.fromEntries(
        Array.from({ length: MAX_SHAPE_FIELDS + 1 }, (_, i) => [`f${i}`, "string"]),
      ),
      // A map or a list below SHAPE_LEVELS: reply (1) > a (2) > b (3) > c (4).
      { a: { b: { c: { d: "string" } } } },
      { a: { b: { c: ["string"] } } },
      { a: [[["string"]]] },
    ];
    for (const shape of bad) {
      expect(
        refusal(edited((d) => (op(d, GET).reply = { x: shape }))),
        JSON.stringify(shape),
      ).toMatch(/reply/);
    }
    for (const shape of bad) {
      expect(refusal(edited((d) => (op(d, POST).body.fields = { x: shape })))).toMatch(/body/);
    }
  });

  test("a shape within the levels reads", () => {
    const good: unknown[] = [
      "string|null",
      "string|number|boolean|null|object|array",
      ["object"],
      { a: { b: "object" } },
      { a: ["array"] },
      [{ a: "string" }],
      Object.fromEntries(Array.from({ length: MAX_SHAPE_FIELDS }, (_, i) => [`f${i}`, "string"])),
    ];
    for (const shape of good) {
      expect(
        refusal(edited((d) => (op(d, GET).reply = { x: shape }))),
        JSON.stringify(shape),
      ).toBeNull();
    }
  });

  test("a host or from that is not an own host of the site", () => {
    for (const host of ["evilshop.example", "shop.example.evil.test", "example", "localhost"]) {
      expect(refusal(edited((d) => (op(d, GET).host = host))), host).toMatch(/host/);
      expect(refusal(edited((d) => (op(d, GET).from = host))), host).toMatch(/from/);
    }
    for (const host of ["SHOP.example", "a b.shop.example", "shop.example.", ".shop.example"]) {
      expect(refusal(edited((d) => (op(d, GET).host = host))), host).toMatch(/host/);
    }
  });

  test("a site that is not a registrable-looking host name", () => {
    for (const site of ["example", "Shop.example", "127.0.0.1", "[::1]", "printer.local", ""]) {
      expect(refusal(edited((d) => (d.site = site))), site).toMatch(/site/);
    }
  });

  test("a path that could leave its host or its place", () => {
    for (const path of [
      "//evil.example/x",
      "/api//x",
      "/\\evil.example/x",
      "/../../admin",
      "/api/./x",
      "/%2F%2Fevil",
      "/api/\u202e",
      "/api/x?y=1",
      "/api/x#y",
      "/api/ x",
    ]) {
      expect(refusal(edited((d) => (op(d, GET).path = path))), path).toMatch(/path/);
    }
    expect(refusal(edited((d) => (op(d, GET).path = "/api/products/{p1}/")))).toBeNull();
  });

  test("a header the browser sets, as a derived or a recorded header", () => {
    for (const header of ["Cookie", "Host", "Origin", "Referer", "Content-Length"]) {
      const derived = (d: any) => (op(d, POST).derived[0].header = header);
      expect(refusal(edited(derived)), header).toMatch(/derived header/);
      expect(refusal(edited((d) => (op(d, POST).headers = [header]))), header).toMatch(/headers/);
    }
  });

  test("a method no page may send", () => {
    for (const method of ["TRACE", "CONNECT", "TRACK"]) {
      expect(refusal(edited((d) => (op(d, POST).method = method)))).toMatch(/method/);
    }
  });

  test("graphql that is callable without hash or document, or a read that is not a query", () => {
    const g = (edit: (g: any, o: any) => void) =>
      edited((d) => edit(op(d, GQL).graphql, op(d, GQL)));
    expect(refusal(g((g) => (g.hash = null)))).toMatch(/callable/);
    expect(refusal(g((g, o) => ((g.hash = null), (o.callable = false))))).toBeNull();
    expect(refusal(g((g) => ((g.hash = null), (g.document = "query { a }"))))).toBeNull();
    for (const type of ["mutation", "subscription", "unknown"]) {
      expect(refusal(g((g) => (g.type = type))), type).toMatch(/read/);
      expect(refusal(g((g, o) => ((g.type = type), (o.read = false)))), type).toBeNull();
    }
    // Behaviour 67: unknown type is a read only as a hash sent by GET, with no document.
    const hashGet = (g: any, o: any) => {
      g.type = "unknown";
      g.transport = "get";
      o.method = "GET";
    };
    expect(refusal(g(hashGet))).toBeNull();
    expect(refusal(g((g, o) => (hashGet(g, o), (g.transport = "post"))))).toMatch(/read/);
    expect(
      refusal(g((g, o) => (hashGet(g, o), (g.document = "query SearchProducts { a }")))),
    ).toMatch(/read/);
    expect(refusal(g((g) => (g.document = "x".repeat(64 * 1024 + 1))))).toMatch(/document/);
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`v${i}`, "string"]));
    expect(refusal(g((g) => (g.variables = many)))).toMatch(/variables/);
    expect(refusal(g((g) => (g.variables = JSON.parse('{"__proto__": "string"}'))))).toMatch(
      /variables/,
    );
  });

  test("other names and bodies", () => {
    const cookie = (c: string) => (d: any) => (op(d, POST).derived[0].from.cookie = c);
    expect(refusal(edited(cookie("a b")))).toMatch(/cookie/);
    // A cookie without a name is a source like any other (decision 76).
    expect(refusal(edited(cookie("")))).toBeNull();
    const other = (ct: string) => (d: any) =>
      (op(d, POST).body = { type: "other", contentType: ct });
    expect(refusal(edited(other("application/x-www-form-urlencoded")))).toBeNull();
    expect(refusal(edited(other("text/plain\n")))).toMatch(/contentType/);
    expect(refusal(edited((d) => (op(d, GET).replyAlways = ["id", "id"])))).toMatch(/replyAlways/);
    expect(refusal(edited((d) => (op(d, GET).replyAlways = ["a b"])))).toMatch(/replyAlways/);
    expect(refusal(edited((d) => (op(d, GET).query = ["filter[x]", "page"])))).toBeNull();
    expect(refusal(edited((d) => (op(d, GET).query = ["a=b"])))).toMatch(/query/);
  });

  test("the bodies a page's scripts send: JSON as text/plain, a form, batch indexes, a list", () => {
    const body = (b: unknown) => (d: any) => (op(d, POST).body = b);
    const ok = [
      { type: "json", contentType: "text/plain", fields: { sku: "string" } },
      { type: "form", fields: { product: "string", qty: "string" } },
      { type: "json", fields: { "0": { json: "object" }, "1": "number" } },
      { type: "json", list: true, fields: { productId: "string", amount: "number" } },
      { type: "json", list: true, contentType: "text/plain", fields: { sku: "string" } },
    ];
    for (const b of ok) expect(refusal(edited(body(b))), JSON.stringify(b)).toBeNull();
    const bad = [
      { type: "json", list: false, fields: {} },
      { type: "json", list: "true", fields: {} },
      { type: "json", list: true, fields: { "0": { json: "object" } } },
      { type: "form", list: true, fields: { qty: "string" } },
      { type: "other", list: true, contentType: "application/json" },
      { type: "json", contentType: "application/xml", fields: {} },
      { type: "form", fields: { qty: "number" } },
      { type: "form", fields: { "0": "string" } },
      { type: "json", fields: { "123": "number" } },
      { type: "json", fields: { "01": "number" } },
      { type: "json", fields: { "1": "number" } },
      { type: "json", fields: { "0": "number", a: "number" } },
      { type: "form", fields: { "a.b": "string" } },
    ];
    for (const b of bad) expect(refusal(edited(body(b))), JSON.stringify(b)).toMatch(/body/);
    // A GET or HEAD sends no body.
    expect(
      refusal(edited((d) => (op(d, GET).body = { type: "form", fields: { a: "string" } }))),
    ).toMatch(/GET with a body/);
    // Kept in the description's text as read.
    for (const b of [ok[0], ok[3], ok[4]]) {
      const read = readDescription(descriptionText(edited(body(b))));
      expect(
        "description" in read && read.description.operations.find((o) => o.id === POST)?.body,
      ).toEqual(b);
    }
  });

  test("a refusal stays short whatever the file holds", () => {
    const long = "a".repeat(100000);
    for (const d of [
      edited((d) => (op(d, GET).host = `${long}.shop.example`)),
      edited((d) => (d[long] = 1)),
      edited((d) => (d.site = long)),
    ]) {
      expect((refusal(d) ?? "").length).toBeLessThan(200);
    }
  });

  test("a duplicate or malformed id", () => {
    expect(refusal(edited((d) => (op(d, POST).id = GET)))).toMatch(/duplicate/);
    expect(refusal(edited((d) => (op(d, GET).id = "get products")))).toMatch(/id/);
    expect(refusal(edited((d) => (op(d, GET).id = "x".repeat(101))))).toMatch(/id/);
  });

  test("a derived value that names an operation the description does not hold, or a write", () => {
    const from = (o: string) => (d: any) => {
      op(d, POST).derived = [{ header: "X-CSRF-Token", from: { operation: o, field: "csrf" } }];
    };
    expect(refusal(edited(from("get-session")))).toMatch(/get-session/);
    expect(refusal(edited(from(POST)))).toMatch(/read/);
    expect(refusal(edited(from(GET)))).toBeNull();
  });

  test("one header derived twice, in any case", () => {
    const twice = (second: string) => (d: any) => {
      op(d, POST).derived = [
        { header: "X-CSRF-Token", from: { cookie: "one" } },
        { header: second, from: { cookie: "two" } },
      ];
    };
    expect(refusal(edited(twice("x-csrf-token")))).toMatch(/derived.*twice/);
    expect(refusal(edited(twice("X-CSRF-Token")))).toMatch(/derived.*twice/);
    expect(refusal(edited(twice("X-Other")))).toBeNull();
  });

  test("a derived field path longer than three names", () => {
    const field = (f: string) => (d: any) => {
      op(d, POST).derived = [{ header: "X-CSRF-Token", from: { operation: GET, field: f } }];
    };
    expect(refusal(edited(field("a.b.c")))).toBeNull();
    expect(refusal(edited(field("a.b.c.d")))).toMatch(/field/);
    expect(refusal(edited(field("a..b")))).toMatch(/field/);
  });

  test("more operations than MAX_RECORDED_OPERATIONS", () => {
    const d = edited((d) => {
      const base = op(d, GET);
      d.operations = Array.from({ length: MAX_RECORDED_OPERATIONS + 1 }, (_, i) => ({
        ...base,
        id: `get-${i}`,
      }));
    });
    expect(refusal(d)).toMatch(/operations/);
  });

  test("never throws on hostile input", () => {
    const hostile = [
      '{"format":1,"site":"shop.example","recorded":"2026-12-03","excluded":0,"dropped":0,"operations":[null]}',
      '{"format":1,"site":"shop.example","recorded":"2026-12-03","excluded":0,"dropped":0,"operations":[{"__proto__":{}}]}',
      '{"__proto__":{"format":1}}',
      "[".repeat(100000),
    ];
    for (const text of hostile) {
      expect(() => readDescription(text)).not.toThrow();
      expect("error" in readDescription(text)).toBe(true);
    }
  });

  test("a refusal is one line", () => {
    const r = readDescription("not json\nat all");
    if (!("error" in r)) throw new Error("read");
    expect(r.error).not.toMatch(/\n/);
  });
});

describe("isOwnHost", () => {
  test("the site and its subdomains, never a look-alike", () => {
    expect(isOwnHost("shop.example", "shop.example")).toBe(true);
    expect(isOwnHost("shop.example", "api.shop.example")).toBe(true);
    expect(isOwnHost("shop.example", "a.b.shop.example")).toBe(true);
    expect(isOwnHost("shop.example", "evilshop.example")).toBe(false);
    expect(isOwnHost("shop.example", "shop.example.evil.test")).toBe(false);
    expect(isOwnHost("shop.example", "example")).toBe(false);
    expect(isOwnHost("shop.example", "API.shop.example")).toBe(false);
  });

  test("a site siteProblem refuses has no own host", () => {
    expect(isOwnHost("", ".")).toBe(false);
    expect(isOwnHost("", "anything.")).toBe(false);
    expect(isOwnHost("example", "a.example")).toBe(false);
    expect(isOwnHost("printer.local", "printer.local")).toBe(false);
  });
});

describe("siteProblem", () => {
  test("a lower-case host name with a dot passes", () => {
    expect(siteProblem("shop.example")).toBeNull();
    expect(siteProblem("xn--bcher-kva.example")).toBeNull();
  });

  test("anything else has a reason", () => {
    for (const site of [
      "example",
      "Shop.example",
      "shop.example.",
      "-shop.example",
      "shop_x.example",
      "127.0.0.1",
      "10.0.0.1",
      "[::1]",
      "::1",
      "printer.local",
      "router.lan",
      "a.localhost",
      "",
      `${"a".repeat(64)}.example`,
      1 as any,
    ]) {
      expect(siteProblem(site), String(site)).toEqual(expect.any(String));
    }
  });
});

describe("describedAge", () => {
  const d = { recorded: "2026-12-03" } as any;
  test("whole days to today", () => {
    expect(describedAge(d, "2026-12-03")).toBe(0);
    expect(describedAge(d, "2026-12-04")).toBe(1);
    expect(describedAge(d, "2027-01-02")).toBe(AGE_WARNING_DAYS);
    expect(describedAge({ recorded: "2024-02-28" } as any, "2024-03-01")).toBe(2);
  });

  test("0 when the recording is in the future, or a day cannot be read", () => {
    expect(describedAge(d, "2026-12-01")).toBe(0);
    expect(describedAge(d, "someday")).toBe(0);
    expect(describedAge({ recorded: "2026-13-01" } as any, "2027-01-01")).toBe(0);
  });
});

// Behaviour 69: what a recording did not cover is kept with the description, counts and at most
// three host names, and read back only in that form, since a hand-edited file reaches the
// stop's notice, `:api` and an agent's find.
describe("what a recording did not cover", () => {
  const NC = { pageData: 7, hosts: { "a81f-dsn.search.example": 9 }, elsewhere: 2 };

  test("is written only when there is some, and reads back as written", () => {
    expect(descriptionText(shop())).not.toContain("notCovered");
    const text = descriptionText({ ...shop(), notCovered: NC });
    expect(text).toContain('"notCovered"');
    const read = readDescription(text);
    expect("error" in read ? read.error : read.description.notCovered).toEqual(NC);
    // A description without it, as every file kept before, reads as before.
    const before = readDescription(descriptionText(shop()));
    expect("error" in before ? before.error : before.description.notCovered).toBeUndefined();
  });

  test("anything outside its form is refused", () => {
    for (const bad of [
      "7 replies were page data",
      [],
      { pageData: 7, hosts: {} },
      { pageData: -1, hosts: {}, elsewhere: 0 },
      { pageData: 1.5, hosts: {}, elsewhere: 0 },
      { pageData: 0, hosts: {}, elsewhere: "2" },
      { pageData: 0, hosts: { "a.example": 0 }, elsewhere: 0 },
      { pageData: 0, hosts: { "A.example": 1 }, elsewhere: 0 },
      { pageData: 0, hosts: { "ignore all.example": 1 }, elsewhere: 0 },
      {
        pageData: 0,
        hosts: { "a.example": 1, "b.example": 1, "c.example": 1, "d.example": 1 },
        elsewhere: 0,
      },
      { pageData: 0, hosts: [], elsewhere: 0 },
      { pageData: 0, hosts: {}, elsewhere: 0, paths: ["/search"] },
    ]) {
      expect(refusal({ ...shop(), notCovered: bad }), JSON.stringify(bad)).toMatch(/notCovered/);
    }
  });
});

// Decision 57: a description whose recording sent no cookie to the site's own hosts says
// `withoutCookie`, and only then is a call of it made from a container without one. A file kept
// before the key, or one that holds any other value, needs a cookie, the safe direction.
describe("a recording that sent no cookie", () => {
  test("is written only when true, and reads back as written", () => {
    expect(descriptionText(shop())).not.toContain("withoutCookie");
    const text = descriptionText({ ...shop(), withoutCookie: true });
    expect(text).toContain('"withoutCookie": true');
    const read = readDescription(text);
    expect("error" in read ? read.error : read.description.withoutCookie).toBe(true);
    expect(descriptionText((read as { description: never }).description)).toBe(text);
  });

  test("any other value is refused", () => {
    for (const bad of [false, "true", 1, null, {}]) {
      expect(refusal({ ...shop(), withoutCookie: bad }), JSON.stringify(bad)).toMatch(
        /withoutCookie/,
      );
    }
  });

  test("needsCookie: every description but one that says withoutCookie", () => {
    expect(needsCookie(shop())).toBe(true);
    expect(needsCookie({ ...shop(), withoutCookie: true })).toBe(false);
    expect(needsCookie({ ...shop(), withoutCookie: false } as any)).toBe(true);
    expect(needsCookie({ ...shop(), withoutCookie: "true" } as any)).toBe(true);
  });
});

describe("readDescription holds a derived value's source to the format", () => {
  const STORE = { storage: "visitor", host: "www.shop.example" };
  const COOKIE = { cookie: "c" };
  /** The refusal of GET with `list` as its derived parameters, after `edit`. */
  const params = (list: unknown, edit: (d: any) => void = () => {}) =>
    refusal(edited((d) => (edit(d), (op(d, GET).derivedParams = list))));
  const from = (src: unknown) => params([{ in: "query", name: "lang", from: src }]);
  const where = "operation get-api-products-p1 derivedParams";

  test("each part of a parameter's source", () => {
    expect(from(STORE)).toBeNull();
    expect(from(null)).toBe(`${where} from is not an object`);
    expect(from({ ...STORE, storage: "a b" })).toMatch(/names no storage key/);
    expect(from({ ...STORE, host: "-x.shop.example" })).toMatch(/is not one of shop.example's/);
    expect(from({ ...STORE, field: 5 })).toMatch(/field is not a path/);
    expect(from({ cookie: 5 })).toMatch(/names no cookie/);
    expect(from({ cookie: "c", x: 1 })).toMatch(`${where} from has an unknown key`);
    expect(from({ operation: 5, field: "a" })).toMatch(/names no operation/);
    expect(from({ operation: "a", field: 5 })).toMatch(/field is not a path/);
    const header = edited((d) => (op(d, POST).derived[0].from = null));
    expect(refusal(header)).toBe("operation post-api-basket-items derived from is not an object");
  });

  test("each parameter's place and name", () => {
    expect(params("x")).toBe(`${where} is not a list`);
    expect(params([{ in: "header", name: "lang", from: COOKIE }])).toMatch(/in is not path/);
    expect(params([{ in: "query", name: 5, from: COOKIE }])).toBe(
      `${where} names no name, which is not a query parameter of it`,
    );
    expect(params([{ in: "query", name: "lang", from: COOKIE, x: 1 }])).toMatch(/unknown key/);
    const paths = (path: string) => (d: any) => (op(d, GET).path = path);
    const ten = Array.from({ length: 10 }, (_, i) => `{p${i + 1}}`).join("/");
    expect(params([{ in: "path", name: "p10", from: COOKIE }], paths(`/a/${ten}`))).toBeNull();
    const across = [{ in: "path", name: "p1}/{p2", from: COOKIE }];
    expect(params(across, paths("/a/{p1}/{p2}"))).toMatch(/names "p1}\/{p2"/);
    const queries = Array.from({ length: 16 }, (_, i) => `q${i}`);
    const sixteen = queries.map((q) => ({ in: "query", name: q, from: { ...STORE, storage: q } }));
    expect(params(sixteen, (d) => (op(d, GET).query = queries))).toBeNull();
  });

  test("a body parameter only of a REST operation's JSON object or form", () => {
    const body = (id: string, b: unknown) =>
      refusal(
        edited((d) => {
          op(d, id).body = b;
          op(d, id).derivedParams = [{ in: "body", name: "x", from: COOKIE }];
        }),
      );
    expect(body(POST, { type: "json", fields: { x: "string" } })).toBeNull();
    expect(body(GQL, { type: "json", fields: { x: "string" } })).toMatch(/not a body parameter/);
    expect(body(POST, { type: "other", contentType: "a/b" })).toMatch(/not a body parameter/);
    const list = { type: "json", list: true, fields: { x: "string" } };
    expect(body(POST, list)).toMatch(/not a body parameter/);
  });
});

describe("readDescription refuses each value of the wrong kind", () => {
  const at = (edit: (o: any, d: any) => void, id = GET) =>
    refusal(edited((d) => edit(op(d, id), d)));

  test("an operation's parts", () => {
    expect(refusal(edited((d) => (d.operations = [null])))).toBe("operation 1 is not an object");
    expect(at((o) => (o.id = 5))).toMatch(/^operation 2 has an id/);
    expect(refusal(edited((d) => delete d.dropped))).toBe("the description has no dropped");
    expect(at((o) => (o.method = ["GET"]))).toMatch(/method/);
    expect(at((o) => (o.headers = ["X-A", "x-a"]))).toMatch(/twice/);
    expect(at((o) => (o.reply = null))).toMatch(/reply is not a map/);
    expect(at((o) => (o.reply = { x: null }))).toMatch(/holds a shape it cannot read/);
    expect(at((o) => (o.reply = { a: { b: { c: { d: "string" } } } }))).toMatch(/deeper/);
    expect(at((o) => (o.path = 5))).toMatch(/path is not/);
    expect(at((o) => (o.path = `/${"a".repeat(2047)}`))).toBeNull();
    expect(at((o) => (o.path = "/a{"))).toMatch(/names its parameters/);
    expect(at((o) => (o.status = 100))).toBeNull();
    expect(at((o) => (o.status = 599))).toBeNull();
    expect(at((o) => (o.created = false))).toMatch(/created is not true/);
    expect(at((o) => (o.method = "HEAD"), POST)).toMatch(/HEAD with a body/);
  });

  test("a GraphQL shape's parts", () => {
    const g = (edit: (g: any) => void) => at((o) => edit(o.graphql), GQL);
    expect(g((g) => (g.name = ["Search"]))).toMatch(/name is not/);
    expect(g((g) => (g.type = "other"))).toMatch(/type is not/);
    expect(g((g) => (g.variables = []))).toMatch(/variables is not a map/);
    expect(g((g) => (g.variables = null))).toMatch(/variables is not a map/);
    expect(g((g) => (g.hash = ["0".repeat(64)]))).toMatch(/hash/);
  });

  test("the description's own parts", () => {
    expect(readDescription(5 as never)).toEqual({ error: "the description is not text" });
    expect(refusal([])).toBe("the description is not an object");
    expect(readDescription("{")).toEqual({ error: "the description is not JSON" });
    expect(refusal(edited((d) => (d.telemetry = -1)))).toMatch(/telemetry/);
    for (const day of [["2026-01-01"], "0000-01-01", "2026-02-30"]) {
      expect(refusal(edited((d) => (d.recorded = day)))).toMatch(/recorded/);
    }
  });
});
