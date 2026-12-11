// How the requests of one operation combine into its shape (docs/specs/recorded-apis.md
// behaviours 9 to 12 and 64, decision 53): the bodies, the GraphQL parts, the replies, the
// names kept within their bounds, and what the page's address showed.
import { describe, expect, test } from "vitest";
import { RecordingShapes } from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import type { RecordedOperation } from "../src/api/recorded-description.ts";

const SITE = "shop.example";
const DAY = "2026-12-03";

function obs(over: Partial<Observation> = {}): Observation {
  return {
    method: "GET",
    url: "https://shop.example/api/products/17",
    pageHost: "shop.example",
    requestHeaders: [["Cookie", "session=abc"]],
    requestContentType: "",
    requestBody: null,
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify({ id: 17 }),
    paymentSignal: false,
    ...over,
  };
}

/** The one operation a recording of `observations` holds. */
function only(...observations: Observation[]): RecordedOperation {
  const shapes = new RecordingShapes({ site: SITE });
  for (const o of observations) expect(shapes.observe(o)).toBe("seen");
  const list = shapes.description(DAY).operations;
  expect(list.map((o) => o.id)).toHaveLength(1);
  return list[0]!;
}

/** `n` in letters: a, b, …, z, ba, bb, … (a name that holds digits may read as data). */
function letters(n: number) {
  let s = "";
  do {
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26);
  } while (n > 0);
  return s;
}

/** `count` names that read as field names, `prefix` first. */
const names = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${letters(i)}`);

const fieldsOf = (op: RecordedOperation) =>
  op.body && "fields" in op.body ? Object.keys(op.body.fields).sort() : null;

describe("the bodies of one operation", () => {
  const post = (contentType: string | null, body: string | null) =>
    obs({
      method: "POST",
      url: "https://shop.example/api/notes",
      requestContentType: contentType ?? "",
      requestBody: body,
    });
  const json = (value: unknown) => post("application/json", JSON.stringify(value));

  test("a body sent once is kept, before or after a request that sent none", () => {
    for (const pair of [
      [json({ title: "a" }), post(null, null)],
      [post(null, null), json({ title: "a" })],
    ]) {
      const op = only(...pair);
      expect(fieldsOf(op)).toEqual(["title"]);
      expect(op.callable).toBe(true);
    }
  });

  test("two JSON objects keep the fields of both", () => {
    const op = only(json({ title: "a" }), json({ body: "b" }));
    expect(fieldsOf(op)).toEqual(["body", "title"]);
    expect(op.callable).toBe(true);
  });

  test("bodies sent otherwise are not one shape to send again", () => {
    const form = post("application/x-www-form-urlencoded", "title=a");
    const text = post("text/plain", "a note");
    // The JSON body stays beside a form's; a body of another kind is the one described.
    const mixed = only(json({ title: "a" }), form);
    expect(mixed.callable).toBe(false);
    expect(mixed.body?.type).toBe("json");
    const other = only(json({ title: "a" }), text);
    expect(other.callable).toBe(false);
    expect(other.body?.type).toBe("other");
    const first = only(text, json({ title: "a" }));
    expect(first.callable).toBe(false);
    expect(first.body?.type).toBe("other");
    // A list and an object (decision 53).
    expect(only(json({ title: "a" }), json([{ title: "a" }])).callable).toBe(false);
  });

  test("two bodies of another kind are described as one, which cannot be sent", () => {
    const text = post("text/plain", "a note");
    expect(only(text, text).callable).toBe(false);
    expect(only(text, text).body).toEqual({ type: "other", contentType: "text/plain" });
  });

  test("fields past what one shape holds keep none, and it cannot be sent", () => {
    const op = only(
      json(Object.fromEntries(names("first", 300).map((n) => [n, 1]))),
      json(Object.fromEntries(names("second", 300).map((n) => [n, 1]))),
    );
    expect(op.callable).toBe(false);
    expect(fieldsOf(op)).toEqual([]);
  });
});

describe("the GraphQL parts of one operation", () => {
  const HASH = "0f4c2d1e9a7b3c5d8e6f0a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556";
  const gql = (body: Record<string, unknown>) =>
    obs({
      method: "POST",
      url: "https://shop.example/graphql",
      requestContentType: "application/json",
      requestBody: JSON.stringify({ operationName: "Q", ...body }),
      replyBody: JSON.stringify({ data: { a: 1 } }),
    });
  const doc = "query Q($a: Int, $b: String) { a }";
  const vars = (list: string[]) => Object.fromEntries(list.map((n) => [n, 1]));

  test("variables of both requests are kept", () => {
    const op = only(
      gql({ query: doc, variables: { a: 1 } }),
      gql({ query: doc, variables: { b: "x" } }),
    );
    expect(op.graphql?.variables).toEqual({ a: "number", b: "string" });
  });

  test("a hash or a document seen once is kept, and the operation stays sendable", () => {
    // A document with a literal is not kept, so a request that sent one alone cannot be sent.
    const literal = gql({ query: 'query Q { a(t: "x") }' });
    const hashed = only(
      gql({ extensions: { persistedQuery: { version: 1, sha256Hash: HASH } } }),
      literal,
    );
    expect(hashed.graphql?.hash).toBe(HASH);
    expect(hashed.callable).toBe(true);
    expect(only(literal).callable).toBe(false);
    expect(only(literal, gql({ query: doc })).callable).toBe(true);
    expect(only(literal, literal).callable).toBe(false);
  });

  test("at most 64 variables across its requests", () => {
    const at = (a: number, b: number) =>
      only(
        gql({ query: doc, variables: vars(names("first", a)) }),
        gql({ query: doc, variables: vars(names("second", b)) }),
      );
    expect(at(32, 32).callable).toBe(true);
    expect(at(33, 32).callable).toBe(false);
  });
});

describe("the replies of one operation", () => {
  const get = (reply: unknown) => obs({ replyBody: JSON.stringify(reply) });

  test("an object and a list say nothing of one shape", () => {
    const op = only(get({ id: 1 }), get([{ id: 1 }]));
    expect(op.replyTop).toBe("other");
    expect(op.reply).toEqual({});
    expect(op.replyAlways).toEqual([]);
  });

  test("more than 64 top-level names together keep none, and none always", () => {
    const wide = (prefix: string) => get(Object.fromEntries(names(prefix, 40).map((n) => [n, 1])));
    const op = only(wide("first"), wide("second"));
    expect(op.reply).toEqual({});
    expect(op.replyAlways).toEqual([]);
  });
});

describe("the names one operation keeps", () => {
  test("at most 64 query names", () => {
    const query = (list: string[]) => list.map((n) => `${n}=1`).join("&");
    const op = only(
      obs({ url: `https://shop.example/api/search?${query(names("first", 40))}` }),
      obs({ url: `https://shop.example/api/search?${query(names("second", 40))}` }),
    );
    expect(op.query).toHaveLength(64);
  });

  test("at most 64 header names", () => {
    const headers = (list: string[]) => list.map((n) => [`X-${n}`, "1"] as [string, string]);
    const op = only(
      obs({ requestHeaders: headers(names("first", 40)) }),
      obs({ requestHeaders: headers(names("second", 40)) }),
    );
    expect(op.headers).toHaveLength(64);
  });
});

describe("a segment the page's address showed (decision 64)", () => {
  const jsonApi = JSON.stringify({ data: [], included: [], meta: { total: 0 } });
  const sibling = (path: string, pageUrl = "https://shop.example/fi/etusivu") =>
    obs({ url: `https://search.shop.example${path}`, replyBody: jsonApi, pageUrl });

  test("counts once any request of the operation showed it, first or later", () => {
    const paths = (...observations: Observation[]) => {
      const shapes = new RecordingShapes({ site: SITE });
      for (const o of observations) shapes.observe(o);
      return shapes.description(DAY).operations.map((o) => o.path);
    };
    const others = [sibling("/api/rye?b=1"), sibling("/api/milk?c=1")];
    expect(paths(sibling("/api/oat?a=1"), sibling("/api/oat?a=1"), ...others)).toEqual([
      "/api/milk",
      "/api/oat",
      "/api/rye",
    ]);
    const shown = sibling("/api/oat?a=1", "https://shop.example/search?q=oat");
    expect(paths(shown, sibling("/api/oat?a=1"), ...others)).toEqual(["/api/{p1}"]);
    expect(paths(sibling("/api/oat?a=1"), shown, ...others)).toEqual(["/api/{p1}"]);
  });
});
