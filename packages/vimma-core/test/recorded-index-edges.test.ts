// The edges of a recorded description's index that the broader tests in recorded-index.test.ts
// do not check one at a time (docs/specs/recorded-apis.md behaviours 12, 20, 22, 63 and 65): an
// operation's kind decides how it is shown and sent, a derived parameter is matched by its place
// and its name together, the signature's depth and length bounds, and which of two operations of
// one id a derived value's source is.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { SIGNATURE_CHARS, isRead, type Operation } from "../src/api/openapi-index.ts";
import { readDescription } from "../src/api/recorded-description.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { recordedIndex, relabelRefusal } from "../src/api/recorded-index.ts";
import { callShape } from "../src/api/recorded-diff.ts";

const read = readDescription(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
if (!("description" in read)) throw new Error(read.error);
const SHOP: RecordedDescription = read.description;

const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
const PRODUCT = byId("get-api-products-p1");
const SEARCH = byId("api:query-SearchProducts");

const shop = (...ops: RecordedOperation[]): RecordedDescription => ({ ...SHOP, operations: ops });

/** A REST operation of the fixture's site, a read GET with no query unless changed. */
const rest = (over: Partial<RecordedOperation>): RecordedOperation => ({
  ...PRODUCT,
  query: [],
  ...over,
});

/** A GraphQL operation like the fixture's search, with its shape changed. */
const gql = (
  over: Partial<RecordedOperation>,
  shape: Partial<NonNullable<RecordedOperation["graphql"]>> = {},
): RecordedOperation => ({
  ...SEARCH,
  ...over,
  graphql: { ...(SEARCH.graphql as NonNullable<RecordedOperation["graphql"]>), ...shape },
});

/** The index entry of `op`, the first of `ops` when more are given. */
const entry = (op: RecordedOperation, ...more: RecordedOperation[]) =>
  recordedIndex(shop(op, ...more)).operations[0] as Operation;

describe("a basket under checkout is a REST path's rule (behaviour 65)", () => {
  const BASKET_PATH = "/checkout/cart/graphql";

  test("a GraphQL query at such a path stays a read", () => {
    const [e] = recordedIndex(shop(gql({ path: BASKET_PATH }))).operations;
    expect(isRead(e!, [])).toBe(true);
  });

  test("a GraphQL mutation at such a path is refused a label for its type", () => {
    expect(relabelRefusal(gql({ path: BASKET_PATH, read: false }, { type: "mutation" }))).toBe(
      "a GraphQL mutation stays a write: its type says it changes something",
    );
  });
});

describe("an operation's kind decides its shape, not a stray key", () => {
  // readDescription refuses both of these; the index, typed to allow them, reads the kind all the
  // same.
  test("a REST operation holding a GraphQL shape is shown and sent as REST", () => {
    const e = entry(rest({ graphql: SEARCH.graphql, body: null }));
    expect(e.signature).not.toContain("GraphQL");
    expect(e.body).toBeNull();
    expect(e.recorded?.bodyFields).toEqual([]);
    expect(e.recorded).not.toHaveProperty("graphql");
  });

  test("a GraphQL operation holding derived parameters neither shows nor keeps them", () => {
    const e = entry(gql({ derivedParams: [{ in: "body", name: "term", from: { cookie: "t" } }] }));
    expect(e.signature).toMatch(/^ {2}term string$/m);
    expect(e.signature).not.toContain("fetches");
    expect(e.recorded).not.toHaveProperty("derivedParams");
  });
});

describe("a derived parameter's note (behaviour 63)", () => {
  test("it is matched by its place and its name together", () => {
    const e = entry(
      rest({
        method: "POST",
        read: false,
        query: ["a", "b"],
        body: { type: "form", fields: { b: "string" } },
        derivedParams: [
          { in: "query", name: "a", from: { cookie: "ca" } },
          { in: "body", name: "b", from: { cookie: "cb" } },
        ],
      }),
    );
    expect(e.signature).toContain(
      "Query parameters:\n" +
        "  a string (Vimma fetches it from cookie ca when left out)\n" +
        "  b string\n" +
        "Body (a form, each value a string, a number or a boolean):\n" +
        "  b string (Vimma fetches it from cookie cb when left out)\n",
    );
  });

  test("a JSON body's top-level field may be derived", () => {
    const e = entry(
      rest({
        method: "POST",
        read: false,
        body: { type: "json", fields: { token: "string", n: "number" } },
        derivedParams: [{ in: "body", name: "token", from: { cookie: "t" } }],
      }),
    );
    expect(e.signature).toContain(
      "Body (application/json):\n" +
        "  token string (Vimma fetches it from cookie t when left out)\n" +
        "  n number\n",
    );
  });
});

describe("the signature's bounds", () => {
  test("fields are shown three levels deep, no deeper", () => {
    const e = entry(rest({ reply: { a: { b: { c: { d: "string" } } } } }));
    expect(e.signature).toBe(
      "Path parameters:\n  p1* string\nReply (200, object):\n  a object\n    b object\n      c object",
    );
  });

  test("a signature of exactly SIGNATURE_CHARS is whole, and one more is cut with an ellipsis", () => {
    const head = "Reply (200, object):\n  ";
    const tail = " string";
    const of = (length: number) => {
      const name = "f".repeat(length - head.length - tail.length);
      return {
        text: `${head}${name}${tail}`,
        op: rest({ path: "/api/x", reply: { [name]: "string" } }),
      };
    };
    const exact = of(SIGNATURE_CHARS);
    expect(entry(exact.op).signature).toBe(exact.text);
    const over = of(SIGNATURE_CHARS + 1);
    expect(entry(over.op).signature).toBe(`${over.text.slice(0, SIGNATURE_CHARS - 1)}…`);
  });
});

// readDescription refuses both of these descriptions; the index, typed to allow them, still gives
// each operation one shape.
describe("the shape's sources (RecordedCall.shape)", () => {
  test("an item of derived that is no object adds no source", () => {
    const op = rest({ derived: [null as never] });
    expect(entry(op).recorded?.shape).toBe(JSON.stringify([callShape(op)]));
  });

  test("of two operations of one id, the first is a derived value's source", () => {
    const first = rest({ id: "get-api-cart", path: "/api/cart", reply: { cartId: "string" } });
    const second = { ...first, reply: { other: "string" } };
    const lines = rest({
      id: "post-api-carts-p1-lines",
      method: "POST",
      read: false,
      path: "/api/carts/{p1}/lines",
      derivedParams: [
        { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
      ],
    });
    const [, , e] = recordedIndex(shop(first, second, lines)).operations;
    expect(JSON.parse(e!.recorded!.shape)).toEqual([callShape(lines), callShape(first)]);
  });
});
