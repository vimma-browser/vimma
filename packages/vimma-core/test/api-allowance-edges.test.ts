// The edges of a standing allowance (docs/specs/agent-apis.md behaviours 39 to 42 and 50,
// decision 42; docs/specs/recorded-apis.md behaviours 36 to 38, decisions 23 and 49): how deep
// and how many values of a body are read, which kind each value keeps in a covered write, how a
// form body, a query and a GraphQL operation's variables are compared, and that held data of
// another shape covers nothing. api-allowance.test.ts holds the behaviours themselves.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  allowanceOffer,
  allowancePath,
  coveredBy,
  fitsAllowance,
  readsAsLasting,
  writeShape,
} from "../src/api/api-allowance.ts";
import type { ApiRequest } from "../src/api/api-request.ts";
import { buildIndex } from "../src/api/openapi-index.ts";
import type { ApiIndex } from "../src/api/openapi-index.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { recordedIndex } from "../src/api/recorded-index.ts";
import { buildRecordedRequest } from "../src/api/recorded-request.ts";
import { parseServiceFile } from "../src/config/apis-file.ts";

const WHERE = { granted: true, tried: false, batch: false };

describe("a published service", () => {
  const pathParams = (...names: string[]) =>
    names.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } }));
  const jsonBody = { content: { "application/json": { schema: { type: "object" } } } };
  const index = buildIndex({
    openapi: "3.0.3",
    info: { title: "Issues", version: "1" },
    paths: {
      "/repos/{owner}/{repo}/issues/{issue_number}/labels": {
        post: {
          operationId: "issues/add-labels",
          summary: "Add labels to an issue",
          parameters: pathParams("owner", "repo", "issue_number"),
          requestBody: jsonBody,
        },
      },
      "/repos/{owner}/{repo}/stars": {
        post: {
          operationId: "repos/star",
          summary: "Star a repository",
          parameters: pathParams("owner", "repo"),
        },
      },
    },
  });
  const gh = parseServiceFile(
    "github.toml",
    `spec = "https://example.com/gh.json"\nbase = "https://api.github.com"\n`,
  ).service;
  if (!gh) throw new Error("the fixture service file did not parse");
  const opOf = (id: string) => {
    const op = index.operations.find((o) => o.id === id);
    if (!op) throw new Error(`no operation ${id}`);
    return op;
  };
  const LABELS = "https://api.github.com/repos/o/r/issues/31/labels";
  const STARS = "https://api.github.com/repos/o/r/stars";
  /** A write as the host sends it, with a body and a query written out. */
  const write = (url: string, body: string | null, op = "issues/add-labels"): ApiRequest => ({
    service: "github",
    operation: op,
    method: "POST",
    url,
    read: false,
    contentType: body === null ? null : "application/json",
    body,
  });
  const json = (value: unknown, url = LABELS) => write(url, JSON.stringify(value));
  const offerOf = (request: ApiRequest) =>
    allowanceOffer(gh, opOf(request.operation), request, WHERE);
  const fits = (asked: ApiRequest, later: ApiRequest) => {
    const o = offerOf(asked);
    if (!o) throw new Error("no offer for the write asked");
    return fitsAllowance(o, writeShape(opOf(later.operation), later, gh));
  };
  /** A value `depth` field names down: `{ f1: { f2: … value } }`. */
  const nested = (depth: number, value: unknown): unknown =>
    depth === 0 ? value : { [`f${depth}`]: nested(depth - 1, value) };
  const fields = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "v"]));
  const query = (n: number) =>
    `${LABELS}?${Array.from({ length: n }, (_, i) => `q${i}=v`).join("&")}`;

  test("a body is read 8 field names deep and up to 2,000 values with itself; past that, no m", () => {
    expect(offerOf(json(nested(8, "x")))).not.toBeNull();
    expect(offerOf(json(nested(9, "x")))).toBeNull();
    expect(offerOf(json(fields(1999)))).not.toBeNull();
    expect(offerOf(json(fields(2000)))).toBeNull();
    // The query's values are counted with the body's.
    expect(offerOf(write(query(1999), null))).not.toBeNull();
    expect(offerOf(write(query(2000), null))).toBeNull();
  });

  test("a write without a body covers only writes without one", () => {
    const asked = write(STARS, null, "repos/star");
    expect(offerOf(asked)).toMatchObject({ body: null, maxChars: 2000 });
    expect(fits(asked, write(STARS, null, "repos/star"))).toBe(true);
    expect(fits(asked, write(STARS, '{"a":"x"}', "repos/star"))).toBe(false);
    // And a write with a body never covers one without.
    expect(fits(json({ labels: ["a"] }), write(LABELS, null))).toBe(false);
  });

  test("the order of body keys and query names is no change; another query name is", () => {
    const asked = write(`${LABELS}?b=1&a=2`, '{"y":"1","x":"2"}');
    expect(fits(asked, write(`${LABELS}?a=3&b=4`, '{"x":"3","y":"4"}'))).toBe(true);
    expect(fits(asked, write(`${LABELS}?a=3&b=4&c=x`, '{"x":"3","y":"4"}'))).toBe(false);
    expect(fits(json({ labels: ["a"] }), json({ labels: ["b"] }, `${LABELS}?draft=x`))).toBe(false);
  });

  test("a field one level down must still be there", () => {
    const asked = json({ a: { b: "x" } });
    expect(fits(asked, json({ a: { b: "y" } }))).toBe(true);
    expect(fits(asked, json({ a: {} }))).toBe(false);
  });

  test("a form body's fields are compared by name, a name sent more than once as a list", () => {
    const form = (body: string) => ({
      ...write(LABELS, body),
      contentType: "application/x-www-form-urlencoded",
    });
    // The order of the fields and an empty pair are no change.
    expect(fits(form("a=x&b=y"), form("b=z&a=w"))).toBe(true);
    expect(fits(form("a=x&b=y"), form("a=x&b=y&"))).toBe(true);
    // A space in a field's name is the same name, written as `+` or as `%20`.
    expect(fits(form("a+b=x"), form("a%20b=y"))).toBe(true);
    // A yes/no sent as text keeps its value.
    expect(fits(form("flag=true&a=x"), form("flag=true&a=y"))).toBe(true);
    expect(fits(form("flag=true&a=x"), form("flag=false&a=y"))).toBe(false);
    // A field sent once is not covered by the field sent several times, nor the other way.
    expect(fits(form("n=1"), form("n=1&n=1"))).toBe(false);
    expect(fits(form("n=1&n=2"), form("n=3"))).toBe(false);
    // Each value of a field sent several times is read: numbers add up to 10, or twice theirs.
    expect(fits(form("n=1&n=2"), form("n=3&n=4&n=3"))).toBe(true);
    expect(fits(form("n=1&n=2"), form("n=3&n=4&n=5"))).toBe(false);
    expect(fits(form("n=1&n=2&n=3"), form("n=4&n=4&n=4"))).toBe(true);
    expect(fits(form("n=1&n=2&n=3"), form("n=4&n=4&n=4&n=1"))).toBe(false);
  });

  test("held data of another shape covers nothing", () => {
    const asked = json({ labels: ["a"] });
    const later = writeShape(opOf("issues/add-labels"), json({ labels: ["b"] }), gh);
    const o = offerOf(asked);
    if (!o) throw new Error("no offer");
    expect(fitsAllowance(o, later)).toBe(true);
    // An allowance whose arguments were lost does not cover the write with its own.
    expect(fitsAllowance({ ...o, args: [] }, later)).toBe(false);
    // Nor one whose body keys are no list, whose fixed argument has another name, or whose
    // field path is no text.
    expect(fitsAllowance({ ...o, body: { 0: "labels", length: 1 } as never }, later)).toBe(false);
    const renamed = o.args.map((a, i) => (i === 0 ? { ...a, name: "x" } : a));
    expect(fitsAllowance({ ...o, args: renamed }, later)).toBe(false);
    const listed = [...o.kinds, { path: ["[0]"], kind: "object" }] as never;
    expect(fitsAllowance({ ...o, kinds: listed }, later)).toBe(false);
  });

  test("a body's type is read without its parameters: JSON, or a type with a +json suffix", () => {
    const typed = (contentType: string) => ({ ...json({ labels: ["a"] }), contentType });
    expect(offerOf(typed("application/json ; charset=utf-8"))).not.toBeNull();
    expect(offerOf(typed("application/vnd.api+json"))).not.toBeNull();
    expect(offerOf(typed("text/x-application/json"))).toBeNull();
    expect(offerOf(typed("application/jsonx"))).toBeNull();
  });

  test("a body with more values than are read is never matched; the body itself is no kind", () => {
    expect(writeShape(opOf("issues/add-labels"), json(fields(2000)), gh).matched).toBe(false);
    expect(offerOf(json({ a: "x" }))?.kinds).toEqual([
      { path: '["a"]', kind: "free", nulls: false },
    ]);
  });

  test("a form's names are read as a server reads them; a form covers only a form", () => {
    const form = (body: string) => ({
      ...write(LABELS, body),
      contentType: "application/x-www-form-urlencoded",
    });
    // Digits are an index only as a whole bracket; a top-level name of digits is a field.
    expect(offerOf(form("00[a]=x&a[x00]=1&b[00x]=2"))).not.toBeNull();
    expect(offerOf(form("5=x"))).not.toBeNull();
    // `items[]` adds an element, whose kind is kept.
    expect(offerOf(form("items[]=a"))).not.toBeNull();
    expect(fits(form("items[]=a"), form("items[]=b&items[]=c"))).toBe(true);
    expect(fits(form("items[]=a"), form("items[]=true"))).toBe(false);
    // A name sent twice at one index is a list there, not the next element.
    expect(fits(form("items[0]=a&items[0]=b"), form("items[0]=a&items[1]=b"))).toBe(false);
    // A list's name sent again without brackets: PHP keeps the last value alone.
    expect(fits(form("a[]=x&a[]=y"), form("a[]=x&a=y"))).toBe(false);
    // A JSON body's allowance never covers a form with the same names, nor the other way.
    expect(fits(json({ a: "x" }), form("a=y"))).toBe(false);
    expect(fits(form("a=x"), json({ a: "y" }))).toBe(false);
  });
  test("an allowance's path drops every slash its base ends with", () => {
    const base = { base: "https://ghe.example/api/v3//", origin: "https://ghe.example" };
    expect(allowancePath(base, opOf("repos/star"))).toBe("/api/v3/repos/{owner}/{repo}/stars");
  });

  test("a write without a body has no length; an address off the path has empty arguments", () => {
    const shape = (request: ApiRequest) => writeShape(opOf(request.operation), request, gh);
    expect(shape(write(STARS, null, "repos/star")).chars).toBe(0);
    expect(shape(write("https://api.github.com/elsewhere", null, "repos/star"))).toMatchObject({
      matched: false,
      args: [
        { name: "owner", value: "" },
        { name: "repo", value: "" },
      ],
    });
  });

  test("a path's small numbers keep the types they were sent as, in a stable order", () => {
    expect(offerOf(json({ n: ["5", 3] }))?.kinds).toContainEqual({
      path: '["n",0]',
      kind: "small",
      sum: 8,
      types: ["number", "string"],
    });
  });

  test("a form's field paths leave out its query; an index past the cap reads as no object", () => {
    const form = (body: string, url = LABELS) => ({
      ...write(url, body),
      contentType: "application/x-www-form-urlencoded",
    });
    expect(offerOf(form("a=x", `${LABELS}?draft=x`))?.formPaths).toEqual(['["a"]']);
    const shape = (request: ApiRequest) => writeShape(opOf(request.operation), request, gh);
    // An index under the cap makes a list too long to read; one at it, no object at all.
    expect(shape(form("items[1999]=x"))).toMatchObject({ matched: false, leaves: null });
    expect(shape(form("items[2000]=x"))).toMatchObject({ matched: false, leaves: new Map() });
    // A name sent as values, then with indexes under it, makes no object either.
    expect(offerOf(form("a=x&a=y"))).not.toBeNull();
    expect(offerOf(form("a=x&a=y&a[0]=z&a[1]=w"))).toBeNull();
  });

  test("held kinds at a path the write cannot hold cover nothing", () => {
    const asked = json({ labels: ["a"] });
    const o = offerOf(asked);
    if (!o) throw new Error("no offer");
    const later = writeShape(opOf("issues/add-labels"), json({ labels: ["b"] }), gh);
    const gone = [
      ...o.kinds,
      { path: "?gone", kind: "free", nulls: false },
    ] as unknown as typeof o.kinds;
    expect(fitsAllowance({ ...o, kinds: gone }, later)).toBe(false);
  });
});

describe("a recorded service", () => {
  const FIXTURE: RecordedDescription = JSON.parse(
    readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );
  const BASKET = FIXTURE.operations.find(
    (o) => o.id === "post-api-basket-items",
  ) as RecordedOperation;
  const SEARCH = FIXTURE.operations.find(
    (o) => o.id === "api:query-SearchProducts",
  ) as RecordedOperation;
  const rest = (over: Partial<RecordedOperation>): RecordedOperation => ({ ...BASKET, ...over });
  /** One write of the site whose body holds any value under `a`, `b` and `note`. */
  const ANY = rest({
    id: "post-api-any",
    path: "/api/any",
    query: ["view", "sort", "page", "email", "_method", "a", "b"],
    body: { type: "json", fields: { a: "object", b: "object", note: "string", _method: "string" } },
  });
  const LINE = rest({
    id: "put-api-basket-lines-p1",
    method: "PUT",
    path: "/api/basket/lines/{p1}",
    body: { type: "json", fields: { quantity: "number" } },
  });
  const CART = rest({ id: "post-cart-p1", path: "/cart/{p1}", body: null, derived: [] });
  const DOTTED = rest({ id: "post-api-cart-json", path: "/api/cart.json", body: null });
  const GQL: RecordedOperation = {
    ...SEARCH,
    id: "api:mutation-AddToCart",
    read: false,
    graphql: {
      name: "AddToCart",
      type: "mutation",
      variables: { productId: "string", quantity: "number", note: "string" },
      hash: "1".repeat(64),
      document: null,
      transport: "post",
    },
  };
  const INDEX = recordedIndex({ ...FIXTURE, operations: [ANY, LINE, CART, DOTTED, GQL] });
  const shop = parseServiceFile(
    "shop.toml",
    `source = "recorded"\nsite = "shop.example"\nonly = ["${ANY.id}"]\nwrite = true\n`,
  ).service;
  if (!shop) throw new Error("the recorded service file did not parse");
  const SHOP = { ...shop, site: "shop.example", only: INDEX.operations.map((o) => o.id) };
  const CONTAINER = 7;
  const entry = (id: string, index: ApiIndex = INDEX) => {
    const op = index.operations.find((o) => o.id === id);
    if (!op) throw new Error(`no operation ${id}`);
    return op;
  };
  const send = (id: string, input: { args?: Record<string, unknown>; body?: unknown } = {}) =>
    buildRecordedRequest(SHOP, INDEX, id, input);
  const offer = (request: ApiRequest) =>
    allowanceOffer(SHOP, entry(request.operation), request, { ...WHERE, container: CONTAINER });
  const any = (body: Record<string, unknown>, args: Record<string, unknown> = {}) =>
    send(ANY.id, { args, body });
  const covers = (held: unknown, request: ApiRequest, rev = 1) =>
    coveredBy(held, SHOP, entry(request.operation), request, rev, CONTAINER);
  /** The allowance `m` on `asked` makes, as the gate holds it. */
  const heldFor = (asked: ApiRequest) => {
    const o = offer(asked);
    if (!o) throw new Error(`no offer for ${asked.url} ${asked.body}`);
    return { ...o, rev: 1 };
  };
  /** Whether `m` on the write with body `asked` covers the write with body `later`. */
  const keeps = (asked: Record<string, unknown>, later: Record<string, unknown>) =>
    covers(heldFor(any(asked)), any(later));
  /** Whether the write with body `later` fits the allowance `m` on `asked` makes. */
  const fitsShape = (asked: Record<string, unknown>, later: Record<string, unknown>) =>
    fitsAllowance(heldFor(any(asked)), writeShape(entry(ANY.id), any(later), SHOP), CONTAINER);
  /** A value `depth` field names down, the top one `a`: `{ a: { f2: … value } }`. */
  const nested = (depth: number, value: unknown): Record<string, unknown> => {
    let v = value;
    for (let d = depth; d > 1; d--) v = { [`f${d}`]: v };
    return { a: v };
  };

  test("a body is read 8 field names deep: a container there is past it", () => {
    expect(offer(any(nested(8, "x")))).not.toBeNull();
    expect(offer(any(nested(8, null)))).not.toBeNull();
    expect(offer(any(nested(8, {})))).toBeNull();
    expect(offer(any(nested(8, [])))).toBeNull();
    expect(offer(any(nested(9, "x")))).toBeNull();
  });

  test("an allowance's path is the recorded one, from the host", () => {
    expect(allowancePath(SHOP, entry(ANY.id))).toBe("/api/any");
  });

  test("a path with a dot in it matches its own address", () => {
    expect(offer(send(DOTTED.id))).not.toBeNull();
  });

  test("an address with a password and no user name fits nothing", () => {
    const req = any({ note: "x" });
    const url = "https://:pw@shop.example/api/any";
    expect(writeShape(entry(ANY.id), { ...req, url }, SHOP).matched).toBe(false);
    expect(offer({ ...req, url })).toBeNull();
  });

  test("a path argument with a malformed escape is read as written, and fixed", () => {
    const req = send(LINE.id, { args: { p1: "1" }, body: { quantity: 1 } });
    const url = "https://shop.example/api/basket/lines/1%";
    expect(offer({ ...req, url })).toMatchObject({ fixed: [{ name: "p1", value: "1%" }] });
  });

  test("a last argument is free only when it holds a digit as written, not only once decoded", () => {
    const line = (p1: string) => send(LINE.id, { args: { p1 }, body: { quantity: 1 } });
    // `1%2D2` as the agent passed it reaches the address as `1%252D2`.
    expect(offer(line("1%2D2"))).toMatchObject({
      free: null,
      fixed: [{ name: "p1", value: "1%2D2" }],
    });
    // A last argument without a digit is fixed: no other value is covered, one with a digit
    // neither.
    const held = heldFor(send(CART.id, { args: { p1: "abc" } }));
    expect(held.free).toBeNull();
    expect(covers(held, send(CART.id, { args: { p1: "abc" } }))).toBe(true);
    expect(covers(held, send(CART.id, { args: { p1: "x1" } }))).toBe(false);
  });

  test("a query name of the account or a method override withholds m", () => {
    expect(offer(any({ note: "x" }, { view: "list" }))).not.toBeNull();
    expect(offer(any({ note: "x" }, { email: "x" }))).toBeNull();
    expect(offer(any({ note: "x" }, { _method: "PATCH" }))).toBeNull();
    expect(offer(any({ note: "x", _method: "PATCH" }))).toBeNull();
  });

  test("a query value without a digit stays as it was; the order of the query is no change", () => {
    const held = heldFor(any({ note: "x" }, { sort: "name", view: "list", page: "1" }));
    expect(covers(held, any({ note: "y" }, { view: "list", sort: "name", page: "2" }))).toBe(true);
    expect(covers(held, any({ note: "y" }, { sort: "name", view: "grid", page: "2" }))).toBe(false);
    // In whatever order the address holds them.
    const swapped = any({ note: "y" }, { sort: "name", view: "list", page: "2" });
    const url = new URL(swapped.url);
    const reversed = `${url.origin}${url.pathname}?${[...url.searchParams]
      .reverse()
      .map(([k, v]) => `${k}=${v}`)
      .join("&")}`;
    expect(reversed).not.toBe(swapped.url);
    expect(covers(held, { ...swapped, url: reversed })).toBe(true);
    // Nor does it become one with a digit.
    const two = heldFor(any({ note: "x" }, { a: "x", b: "y" }));
    expect(covers(two, any({ note: "x" }, { a: "x", b: "y" }))).toBe(true);
    expect(covers(two, any({ note: "x" }, { a: "x", b: "1" }))).toBe(false);
  });

  test("a GraphQL write's variables are its body: one more is not covered, nor a longer text", () => {
    const add = (variables: Record<string, unknown>) => send(GQL.id, { body: variables });
    const held = heldFor(add({ productId: "1", quantity: 1, note: "a short note" }));
    expect(covers(held, add({ productId: "2", quantity: 2, note: "another short one" }))).toBe(
      true,
    );
    expect(covers(held, add({ productId: "2", quantity: 2, note: "x ".repeat(1050) }))).toBe(false);
    const fewer = heldFor(add({ productId: "1", quantity: 1 }));
    expect(covers(fewer, add({ productId: "2", quantity: 1, note: "x" }))).toBe(false);
  });

  test("a number from 0 to 999 stays small; a yes/no sent as text keeps its value", () => {
    expect(keeps({ a: { n: 0 } }, { a: { n: 10 } })).toBe(true);
    expect(keeps({ a: { n: 0 } }, { a: { n: 11 } })).toBe(false);
    expect(keeps({ a: { n: 999 } }, { a: { n: 999 } })).toBe(true);
    expect(keeps({ a: { n: 999 } }, { a: { n: 1000 } })).toBe(false);
    expect(keeps({ a: { flag: "false" } }, { a: { flag: "false" } })).toBe(true);
    expect(keeps({ a: { flag: "false" } }, { a: { flag: "no" } })).toBe(false);
    // A list of one number is a list: its elements add up, not the list.
    expect(keeps({ a: { ids: [5] } }, { a: { ids: [1, 2] } })).toBe(true);
  });

  test("a value of one token stays one, trimmed; free text stays free", () => {
    // A value of spaces alone is a token, as an empty one is.
    expect(keeps({ a: { c: "   " } }, { a: { c: "SAVE10" } })).toBe(true);
    expect(keeps({ a: { c: "   " } }, { a: { c: "free gift please" } })).toBe(false);
    expect(keeps({ a: { c: " SAVE10 " } }, { a: { c: "free gift please" } })).toBe(false);
    // Spaces around an id are no change.
    expect(keeps({ a: { c: "p-1001" } }, { a: { c: " p-2002 " } })).toBe(true);
    // A token stays text: a number in its place is not covered.
    expect(keeps({ a: { c: "p-1001" } }, { a: { c: 5 } })).toBe(false);
    // An id of other scripts stays one token too.
    expect(keeps({ a: { c: "Köln" } }, { a: { c: "Bonn" } })).toBe(true);
    expect(keeps({ a: { c: "Köln" } }, { a: { c: "please send two" } })).toBe(false);
    // An id may grow to twice the longest asked at its path, or 32 characters.
    const id = (n: number) => `p-${"1".repeat(n - 2)}`;
    expect(keeps({ a: { ids: ["a1", id(20)] } }, { a: { ids: [id(40)] } })).toBe(true);
    expect(keeps({ a: { ids: ["a1", id(20)] } }, { a: { ids: [id(41)] } })).toBe(false);
    // Ids of letters, digits and marks stay so only when every id asked there was.
    expect(keeps({ a: { ids: ["Köln", "p-1"] } }, { a: { ids: ["München", "p-2"] } })).toBe(true);
    expect(keeps({ a: { ids: [" p-1 "] } }, { a: { ids: ["Köln"] } })).toBe(false);
    // Free text may grow, within the body's bound.
    expect(keeps({ note: "leave it at the door" }, { note: "ring ".repeat(40) })).toBe(true);
  });

  test("every value at a path keeps the kind asked there", () => {
    // fitsAllowance alone: coveredBy refuses most of these writes before it, since a path that
    // mixes kinds offers no m of its own.
    expect(fitsShape({ a: { flags: [true, true] } }, { a: { flags: [true, false] } })).toBe(false);
    expect(fitsShape({ a: { skus: ["a1", "b2"] } }, { a: { skus: ["c3", "two words"] } })).toBe(
      false,
    );
    const tags = (n: number) => Array.from({ length: n }, () => "t1");
    const lines = (...items: unknown[]) => ({ a: { lines: items } });
    expect(fitsShape(lines({ tags: tags(1) }), lines({ tags: tags(1) }, "x"))).toBe(false);
    expect(
      fitsShape(
        lines({ tags: tags(1) }, { tags: tags(1) }),
        lines({ tags: tags(1) }, { tags: tags(30) }),
      ),
    ).toBe(false);
    expect(fitsShape({ a: { notes: ["two words"] } }, { a: { notes: ["x y", ["z"]] } })).toBe(
      false,
    );
    expect(keeps({ a: { flags: [true, true] } }, { a: { flags: [true, true, true] } })).toBe(true);
  });

  test("a list may grow to twice the longest asked at its path", () => {
    const tags = (n: number) => Array.from({ length: n }, () => "t1");
    const asked = { a: { lines: [{ tags: tags(1) }, { tags: tags(8) }] } };
    expect(keeps(asked, { a: { lines: [{ tags: tags(16) }] } })).toBe(true);
    expect(keeps(asked, { a: { lines: [{ tags: tags(17) }] } })).toBe(false);
  });

  test("a path that mixes kinds is free text, or offers no m when one is an object", () => {
    expect(offer(any({ a: { lines: [{ sku: "a" }, "x"] } }))).toBeNull();
    // An id beside a sentence: the path is free text, and stays it.
    const mixed = { a: { notes: ["a1", "two words"] } };
    expect(keeps(mixed, { a: { notes: ["x y z", "anything at all"] } })).toBe(true);
    expect(keeps(mixed, { a: { notes: [{}] } })).toBe(false);
    expect(keeps(mixed, { a: { notes: [true] } })).toBe(false);
    // Null beside text: null may come again, a yes/no may not.
    const nulls = { a: { notes: ["two words", null] } };
    expect(keeps(nulls, { a: { notes: ["x y", null] } })).toBe(true);
    expect(fitsShape(nulls, { a: { notes: ["x y", null] } })).toBe(true);
    expect(fitsShape(nulls, { a: { notes: ["x y", true] } })).toBe(false);
    expect(fitsShape({ a: { notes: ["two words", "x y"] } }, { a: { notes: ["x y", null] } })).toBe(
      false,
    );
    // A list beside text offers no m, as a number or an object beside it does.
    expect(offer(any({ a: { x: [["t1"], "t2"] } }))).toBeNull();
    // Free text never becomes a list or an object.
    expect(keeps({ note: "two words" }, { note: ["two words"] })).toBe(false);
    expect(keeps({ a: { note: "two words" } }, { a: { note: {} } })).toBe(false);
  });

  test("a value a list held may go with the list; a new value may not be a number", () => {
    expect(keeps({ a: { tags: ["t1"] } }, { a: { tags: [] } })).toBe(true);
    expect(keeps({ a: { tags: [] } }, { a: { tags: ["t1", "t2"] } })).toBe(true);
    expect(keeps({ a: { tags: [] } }, { a: { tags: [" 5 "] } })).toBe(false);
    expect(keeps({ a: { tags: [] } }, { a: { tags: ["t1", " 5 "] } })).toBe(false);
  });

  test("held data of another shape covers nothing", () => {
    const asked = any({
      a: { id: "p-1", n: 2, list: ["t1"], obj: { x: "t1" }, note: "two words", flag: true },
    });
    const later = any({
      a: { id: "p-2", n: 3, list: ["t2"], obj: { x: "t2" }, note: "other words", flag: true },
    });
    const held = heldFor(asked);
    expect(covers(held, later)).toBe(true);
    expect(covers(null, later)).toBe(false);
    expect(covers(held, later, 2)).toBe(false);
    expect(
      covers(
        Object.assign(function held() {}, held),
        later,
      ),
    ).toBe(false);
    // A free name where the operation has no argument frees none.
    const shape = writeShape(entry(ANY.id), later, SHOP);
    expect(fitsAllowance({ ...held, free: "p1" }, shape, CONTAINER)).toBe(true);
    // A free name that is not text frees no argument, even one of the same name.
    const cart = heldFor(send(CART.id, { args: { p1: "abc" } }));
    const odd = { ...cart, free: 5, args: [{ name: 5, value: "abc" }] } as never;
    const other = writeShape(entry(CART.id), send(CART.id, { args: { p1: "x1" } }), SHOP);
    expect(fitsAllowance(odd, other, CONTAINER)).toBe(false);
    // A body of more values than are read is never matched.
    const ids = Array.from({ length: 2001 }, (_, i) => i);
    expect(writeShape(entry(ANY.id), any({ a: { ids } }), SHOP).matched).toBe(false);
    type Kind = Record<string, unknown>;
    const path = (...names: string[]) => JSON.stringify(["a", ...names]);
    /** The held allowance with the kind at `at` changed by `change`. */
    const changed = (at: string, change: (k: Kind) => Kind) => ({
      ...held,
      kinds: held.kinds.map((k) => (k.path === at ? change(k as Kind) : k)),
    });
    const noPunct = (k: Kind) => {
      const out = { ...k };
      delete out.punct;
      return out;
    };
    for (const [what, broken] of [
      ["a kind that is not an object", { ...held, kinds: [...held.kinds, null] }],
      ["a kind of no known name", changed(path("note"), (k) => ({ ...k, kind: "other" }))],
      ["a token's bound as text", changed(path("id"), (k) => ({ ...k, max: "200" }))],
      ["a token without its marks", changed(path("id"), noPunct)],
      ["a small number's sum as text", changed(path("n"), (k) => ({ ...k, sum: "5" }))],
      ["a list's bound as text", changed(path("list"), (k) => ({ ...k, max: "5" }))],
    ] as const) {
      expect(covers(broken, later), what).toBe(false);
    }
    // A kind is read by its name, whatever fields of another kind it carries.
    for (const [what, extra] of [
      ["a small number with a token's marks", changed(path("n"), (k) => ({ ...k, punct: "" }))],
      ["a list with a token's marks", changed(path("list"), (k) => ({ ...k, punct: "" }))],
      [
        "a list with a small number's sum",
        changed(path("list"), (k) => ({ ...k, sum: 0, types: ["object"] })),
      ],
      ["an object with a list's bound", changed(path("obj"), (k) => ({ ...k, max: 5 }))],
    ] as const) {
      expect(covers(extra, later), what).toBe(true);
    }
  });
  test("a list of one number is a list, and an empty text a token", () => {
    expect(offer(any({ a: { ids: [5] } }))?.kinds).toContainEqual({
      path: '["a","ids"]',
      kind: "list",
      max: 1,
    });
    expect(offer(any({ a: { c: "" } }))?.kinds).toContainEqual({
      path: '["a","c"]',
      kind: "token",
      ascii: true,
      max: 32,
      punct: "",
    });
  });

  test("a recorded write's ids keep their marks, sorted, and none when they had none", () => {
    expect(offer(any({ a: { ids: ["b-1", "a_2.x"] } }))?.kinds).toContainEqual({
      path: '["a","ids",0]',
      kind: "token",
      ascii: true,
      max: 32,
      punct: "-._",
    });
    expect(offer(any({ a: { c: "abc1" } }))?.kinds).toContainEqual({
      path: '["a","c"]',
      kind: "token",
      ascii: true,
      max: 32,
      punct: "",
    });
  });

  test("an offer's inner paths are those beneath the top level", () => {
    expect(offer(any({ note: "x" }))?.inner).toEqual([]);
    expect(offer(any({ a: { b: "x" } }))?.inner).toEqual(['["a","b"]']);
  });

  test("a write without a body offers no body keys and no length", () => {
    const req = send(CART.id, { args: { p1: "x1" } });
    expect(offer(req)?.body).toBeNull();
    expect(writeShape(entry(CART.id), req, SHOP).chars).toBe(0);
  });

  test("a body that is no JSON object is read for account names as a form body is", () => {
    const base = any({ note: "x" });
    const body = (text: string, contentType: string) =>
      readsAsLasting(entry(ANY.id), { ...base, body: text, contentType });
    expect(body("note=x", "application/x-www-form-urlencoded")).toBe(false);
    expect(body("email=x", "application/x-www-form-urlencoded")).toBe(true);
    expect(body('"note"', "application/json")).toBe(false);
    expect(body('"email"', "application/json")).toBe(true);
  });

  test("an offer names the site whose sign-in it uses, or none", () => {
    const req = any({ note: "x" });
    expect(offer(req)?.session).toBe("shop.example");
    const where = { ...WHERE, container: CONTAINER };
    expect(allowanceOffer({ ...SHOP, site: null }, entry(ANY.id), req, where)?.session).toBe("");
  });

  test("a GraphQL write's query is no field of it, though its values are counted", () => {
    /** The write with `variables` as its variables and `n` more query values. */
    const gql = (variables: Record<string, unknown>, n = 0) => {
      const req = send(GQL.id, { body: { productId: "1", quantity: 1 } });
      const url = new URL(req.url);
      for (let i = 0; i < n; i++) url.searchParams.append(`q${i}`, "x");
      const sent = JSON.parse(req.body ?? "{}");
      return { ...req, url: url.href, body: JSON.stringify({ ...sent, variables }) };
    };
    const o = offer(gql({ productId: "1", quantity: 1 }, 1));
    expect(o?.queryFixed).toEqual([]);
    expect(o?.kinds.map((k) => k.path).filter((p) => p.startsWith("?"))).toEqual([]);
    // 2,000 query values are read; one more, and nothing is covered.
    expect(offer(gql({ quantity: 1 }, 2000))).not.toBeNull();
    expect(offer(gql({ quantity: 1 }, 2001))).toBeNull();
    // The query's values and the variables' short texts count together.
    const texts = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
    expect(offer(gql({ productId: texts(500) }, 1500))).not.toBeNull();
    expect(offer(gql({ productId: texts(501) }, 1500))).toBeNull();
  });
});
