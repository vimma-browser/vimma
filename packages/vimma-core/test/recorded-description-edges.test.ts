// The recorded description's edges (docs/specs/recorded-apis.md behaviours 13, 17, 21, 56, 63,
// 67 and 69), each held on its own: the refusal each check gives, word for word, where a looser
// check would leave another one to refuse; each bound to the unit; the sort order the text is
// written in; and the helpers that read a kept operation (bodyFormat, hashByGet, routeTexts).
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import {
  MAX_DESCRIPTION_CHARS,
  MAX_RECORDED_OPERATIONS,
  MAX_SHAPE_FIELDS,
  bodyFormat,
  describedAge,
  descriptionText,
  hashByGet,
  readDescription,
  routeTexts,
  siteProblem,
  type GraphqlShape,
} from "../src/api/recorded-description.ts";
import { NAMED_HOSTS } from "../src/api/recorded-uncovered.ts";
import { comparatorOf, expectOrderSigns } from "./comparator.ts";

const FIXTURE = readFileSync(
  new URL("./fixtures/recorded/shop.recorded.json", import.meta.url),
  "utf8",
);

/** A fresh, mutable copy of the fixture's object. */
const shop = (): any => JSON.parse(FIXTURE);

/** The refusal `readDescription` gives for `value` written as JSON, or null when it reads. */
function refusal(value: unknown): string | null {
  const r = readDescription(JSON.stringify(value));
  return "error" in r ? r.error : null;
}

const GET = "get-api-products-p1";
const POST = "post-api-basket-items";
const GQL = "api:query-SearchProducts";

/** The refusal of the fixture after `edit` of its operation `id`. */
function at(id: string, edit: (o: any, d: any) => void) {
  const d = shop();
  edit(
    d.operations.find((o: any) => o.id === id),
    d,
  );
  return refusal(d);
}

describe("descriptionText sorts by code unit", () => {
  test("its comparator answers every pair, a tie included", () => {
    const d = shop();
    d.operations[1].query = ["b", "a"];
    const cmp = comparatorOf<string>(
      () => descriptionText(d),
      (x) => typeof x === "string",
    );
    expectOrderSigns(cmp, ["A", "B", "a", "a-1", "b"], "a");
  });

  test("the names of a GraphQL operation's variables and of the hosts not covered", () => {
    const d = shop();
    d.operations[0].graphql.variables = { term: "string", first: "number" };
    d.notCovered = { pageData: 0, hosts: { "b.example": 1, "a.example": 2 }, elsewhere: 0 };
    const out = JSON.parse(descriptionText(d));
    expect(Object.keys(out.operations[0].graphql.variables)).toEqual(["first", "term"]);
    expect(Object.keys(out.notCovered.hosts)).toEqual(["a.example", "b.example"]);
  });
});

describe("readDescription's bounds, to the unit", () => {
  test("a text of exactly MAX_DESCRIPTION_CHARS reads", () => {
    const text = FIXTURE.padEnd(MAX_DESCRIPTION_CHARS, " ");
    expect(readDescription(text)).toHaveProperty("description");
    expect(readDescription(`${text} `)).toHaveProperty("error");
  });

  test("exactly MAX_RECORDED_OPERATIONS operations read", () => {
    const d = shop();
    const get = d.operations[1];
    d.operations = Array.from({ length: MAX_RECORDED_OPERATIONS }, (_, i) => ({
      ...get,
      id: `op-${i}`,
    }));
    expect(refusal(d)).toBeNull();
  });

  test("exactly NAMED_HOSTS hosts not covered read", () => {
    const hosts = Object.fromEntries(
      Array.from({ length: NAMED_HOSTS }, (_, i) => [`h${i}.example`, 1]),
    );
    expect(refusal({ ...shop(), notCovered: { pageData: 0, hosts, elsewhere: 0 } })).toBeNull();
  });

  test("a path of 2,049 characters is refused", () => {
    expect(at(GET, (o) => (o.path = `/${"a".repeat(2048)}`))).toBe(
      `operation ${GET} path is not an absolute path of plain characters`,
    );
  });

  test("a status above 599 is refused", () => {
    expect(at(GET, (o) => (o.status = 600))).toBe(`operation ${GET} status is not an HTTP status`);
  });

  test("exactly MAX_SHAPE_FIELDS variables, and a document of 64 KiB, read", () => {
    const vars = Object.fromEntries(
      Array.from({ length: MAX_SHAPE_FIELDS }, (_, i) => [`v${i}`, "string"]),
    );
    expect(at(GQL, (o) => (o.graphql.variables = vars))).toBeNull();
    const doc = (n: number) => (o: any) => (o.graphql.document = "q".repeat(n));
    expect(at(GQL, doc(64 * 1024))).toBeNull();
    expect(at(GQL, doc(64 * 1024 + 1))).toBe(
      `operation ${GQL} graphql document is not null or a query document`,
    );
  });

  test("a batch of eleven indexes reads", () => {
    const fields = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [String(i), "string"]));
    expect(at(POST, (o) => (o.body = { type: "json", fields }))).toBeNull();
  });
});

describe("each refusal, word for word", () => {
  test("a refusal quotes a value of 60 characters whole, and folds runs of spaces", () => {
    const key = "k".repeat(58);
    expect(refusal({ ...shop(), [key]: 1 })).toBe(`the description has an unknown key "${key}"`);
    expect(refusal({ ...shop(), [`${key}k`]: 1 })).toBe(
      `the description has an unknown key "${key}k…`,
    );
    expect(refusal({ ...shop(), "a  b": 1 })).toBe('the description has an unknown key "a b"');
  });

  test("an operation that is a number is not an object", () => {
    expect(refusal({ ...shop(), operations: [5] })).toBe("operation 1 is not an object");
  });

  test("a key outside the format, whatever its name, where nothing is optional", () => {
    const nc = { pageData: 0, hosts: {}, elsewhere: 0, "Stryker was here": 1 };
    expect(refusal({ ...shop(), notCovered: nc })).toBe(
      'notCovered has an unknown key "Stryker was here"',
    );
  });

  test("a host not covered with a count that is not one", () => {
    const nc = { pageData: 0, hosts: { "a.example": 1.5 }, elsewhere: 0 };
    expect(refusal({ ...shop(), notCovered: nc })).toBe(
      "notCovered.hosts is not a whole number of 0 or more",
    );
  });

  test("names: a list, in which a query's names differ by case", () => {
    expect(at(GET, (o) => (o.query = "lang"))).toBe(`operation ${GET} query is not a list`);
    expect(at(GET, (o) => (o.query = ["a", "A"]))).toBeNull();
  });

  test("a reply that is not a map, and a shape that is not one", () => {
    expect(at(GET, (o) => (o.reply = "ab"))).toBe(
      `operation ${GET} reply is not a map of field names`,
    );
    expect(at(GET, (o) => (o.reply = { a: 5 }))).toBe(
      `operation ${GET} reply holds a shape it cannot read`,
    );
    expect(at(GET, (o) => (o.reply = { a: null }))).toBe(
      `operation ${GET} reply holds a shape it cannot read`,
    );
  });

  test("a body's parts", () => {
    const body = (b: unknown) => at(POST, (o) => (o.body = b));
    const where = `operation ${POST} body`;
    expect(body({ type: "json", fields: {}, x: 1 })).toBe(`${where} has an unknown key "x"`);
    expect(body({ type: "json", fields: null })).toBe(`${where} is not a map of field names`);
    expect(body({ type: "form", fields: { a: "string", b: "number" } })).toBe(
      `${where} is a form with a field that is not a string`,
    );
    expect(body({ type: "x", contentType: "a/b" })).toBe(
      `${where} is neither null nor a json, form or other body`,
    );
  });

  test("a GraphQL shape's parts", () => {
    const g = (edit: (g: any) => void) => at(GQL, (o) => edit(o.graphql));
    const where = `operation ${GQL} graphql`;
    expect(g((g) => (g.x = 1))).toBe(`${where} has an unknown key "x"`);
    expect(g((g) => (g.variables = 5))).toBe(`${where} variables is not a map`);
    expect(at(GQL, (o) => delete o.graphql)).toBe(
      `operation ${GQL} is graphql without its graphql shape`,
    );
  });

  test("a derived header's and a derived parameter's unknown key", () => {
    expect(at(POST, (o) => (o.derived[0].x = 1))).toBe(
      `operation ${POST} derived has an unknown key "x"`,
    );
    const param = { in: "query", name: "lang", from: { cookie: "c" }, x: 1 };
    expect(at(GET, (o) => (o.derivedParams = [param]))).toBe(
      `operation ${GET} derivedParams has an unknown key "x"`,
    );
  });

  test("a cookie without a name is a source like any other; a name that is not a token is not", () => {
    expect(at(POST, (o) => (o.derived[0].from = { cookie: "" }))).toBeNull();
    const param = (cookie: string) => [{ in: "query", name: "lang", from: { cookie } }];
    expect(at(GET, (o) => (o.derivedParams = param("")))).toBeNull();
    expect(at(GET, (o) => (o.derivedParams = param("a b")))).toBe(
      `operation ${GET} derivedParams from names no cookie`,
    );
  });

  test("a page storage key that is not text", () => {
    const from = { storage: 5, host: "shop.example" };
    expect(at(GET, (o) => (o.derivedParams = [{ in: "query", name: "lang", from }]))).toBe(
      `operation ${GET} derivedParams from names no storage key`,
    );
  });

  test("a body parameter named by a number, though a batch's indexes are digits", () => {
    const fields = { "0": "string", "1": "string" };
    const named = (name: unknown) =>
      at(POST, (o) => {
        o.body = { type: "json", fields };
        o.derivedParams = [{ in: "body", name, from: { cookie: "c" } }];
      });
    expect(named("0")).toBeNull();
    expect(named(0)).toBe(
      `operation ${POST} derivedParams names no name, which is not a body parameter of it`,
    );
  });

  test("Accept: a list of ranges, as Vimma keeps one", () => {
    expect(at(GET, (o) => (o.accept = "application/json,text/plain"))).toBeNull();
    // The Fetch standard's own Accept, which a call sends anyway.
    expect(at(GET, (o) => (o.accept = "*/*"))).toBe(
      `operation ${GET} accept is not a media type Vimma keeps`,
    );
    expect(at(GET, (o) => (o.accept = "a b"))).toBe(
      `operation ${GET} accept is not a media type Vimma keeps`,
    );
  });

  test("a body's Content-Type: only with a body, and as Vimma keeps it", () => {
    expect(at(GET, (o) => (o.contentType = "application/json"))).toBe(
      `operation ${GET} has a contentType but sends no body`,
    );
    expect(at(POST, (o) => (o.contentType = "a b"))).toBe(
      `operation ${POST} contentType is not a media type Vimma keeps for its body`,
    );
  });

  test("a reply's top that is none of its three", () => {
    expect(at(GET, (o) => (o.replyTop = "x"))).toBe(
      `operation ${GET} replyTop is not object, array or other`,
    );
    expect(at(GET, (o) => ((o.replyTop = "x"), (o.reply = {})))).toBe(
      `operation ${GET} replyTop is not object, array or other`,
    );
  });

  test("an error other than a refusal reads as a description that cannot be read", () => {
    const d = shop();
    Object.defineProperty(d, "format", {
      enumerable: true,
      get() {
        throw new TypeError("a getter threw");
      },
    });
    const parse = vi.spyOn(JSON, "parse").mockReturnValue(d);
    try {
      expect(readDescription("{}")).toEqual({ error: "the description cannot be read" });
    } finally {
      parse.mockRestore();
    }
  });
});

describe("a site's last label", () => {
  test("is an address only when it is all a number", () => {
    expect(siteProblem("shop.a1")).toBeNull();
    expect(siteProblem("shop.x0x1")).toBeNull();
    expect(siteProblem("a.123.example")).toBeNull();
  });
});

describe("describedAge", () => {
  test("a day that cannot be read is no age, whichever of the two it is", () => {
    expect(describedAge({ recorded: "2026-02-30" }, "2026-12-07")).toBe(0);
    // A day before 1970 is a negative number of days; today unread is still no age.
    expect(describedAge({ recorded: "1969-12-01" }, "2026-12-32")).toBe(0);
  });
});

describe("bodyFormat", () => {
  const gql = (transport: string) => ({ kind: "graphql", body: null, graphql: { transport } });

  test("GraphQL by POST without a body of its own is JSON, and nothing else without one", () => {
    expect(bodyFormat(gql("post"))).toBe("json");
    expect(bodyFormat(gql("get"))).toBeNull();
    expect(bodyFormat({ kind: "graphql", body: null })).toBeNull();
    expect(bodyFormat({ kind: "rest", body: null, graphql: { transport: "post" } })).toBeNull();
    const other = { type: "other", contentType: "a/b" } as const;
    expect(bodyFormat({ ...gql("post"), body: other })).toBeNull();
  });

  test("no operation has none", () => {
    expect(bodyFormat(undefined as never)).toBeNull();
  });
});

describe("hashByGet", () => {
  const HASH: GraphqlShape = {
    name: "Q",
    type: "unknown",
    variables: {},
    hash: "0".repeat(64),
    document: null,
    transport: "get",
  };

  test("only a hash alone, sent by GET in the query string, of a type not known", () => {
    expect(hashByGet("GET", HASH)).toBe(true);
    expect(hashByGet("GET", { ...HASH, transport: "post" })).toBe(false);
    expect(hashByGet("GET", { ...HASH, document: "query Q { a }" })).toBe(false);
    expect(hashByGet("POST", HASH)).toBe(false);
    expect(hashByGet("GET", { ...HASH, hash: null })).toBe(false);
  });
});

describe("routeTexts", () => {
  test("an id shown alone keeps its text when another route reads the same", () => {
    const shown = routeTexts(["GET /a", "x"], [["x", "GET", "/a", ""]]);
    expect([...shown]).toEqual([
      ["GET /a", "GET /a"],
      ["x", "GET /a x"],
    ]);
  });
});
