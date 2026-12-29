// docs/specs/recorded-apis.md behaviour 20, decisions 8 and 20: without an agent, the user picks
// operations from a seen list in a picker opened from its view in `:api`, `r` labels a seen write
// as a read (stored as `read_ops`), and `k` keeps the marked ones with a purpose the user types.
// No key renames an id, and the label never applies to a DELETE, PUT or PATCH, a GraphQL mutation
// or subscription, or a GraphQL operation of unknown type.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  PICK_KEY,
  pickDefaultPurpose,
  pickKeepLabel,
  pickKeptValues,
  pickKey,
  pickLines,
  pickState as corePickState,
  serviceView,
} from "../src/api/api-list.ts";
import { isRead } from "../src/api/openapi-index.ts";
import { readDescription } from "../src/api/recorded-description.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { recordedIndex, relabelRefusal } from "../src/api/recorded-index.ts";
import {
  MAX_ONLY_IDS,
  checkPicked,
  isPostSearch,
  recordedFileText,
} from "../src/api/recorded-propose.ts";

/** The picker as the host opens it, with Vimma's reading of a search sent by POST. */
const pickState = (...args: Parameters<typeof corePickState>) =>
  corePickState(args[0], args[1], args[2] ?? null, args[3] ?? null, isPostSearch);

const read = readDescription(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
if (!("description" in read)) throw new Error(read.error);
const SHOP: RecordedDescription = read.description;
const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
const PRODUCT = byId("get-api-products-p1");
const SEARCH = byId("api:query-SearchProducts");

const rest = (over: Partial<RecordedOperation>): RecordedOperation => ({ ...PRODUCT, ...over });
const gql = (
  over: Partial<RecordedOperation>,
  shape: Partial<NonNullable<RecordedOperation["graphql"]>> = {},
): RecordedOperation => ({
  ...SEARCH,
  ...over,
  graphql: { ...(SEARCH.graphql as NonNullable<RecordedOperation["graphql"]>), ...shape },
});

const GET = "get-api-products-p1";
const POST = "post-api-search";
const BASKET = "post-api-basket-items";
const DELETE = "delete-api-basket-items-p1";
const MUTATION = "api:mutation-PlaceOrder";
const UNKNOWN = "api:unknown-Basket";
const UPLOAD = "post-api-upload";

/**
 * Each as the picker names it (recorded-apis decision 71): by method and path, the host only
 * when it is not the site's, and a GraphQL operation's name after it.
 */
const ROUTE: Record<string, string> = {
  [GET]: "GET /api/products/{p1}",
  [POST]: "POST /api/search",
  [BASKET]: "POST /api/basket/items",
  [DELETE]: "DELETE /api/basket/items/{p1}",
  [MUTATION]: "POST api.shop.example/graphql PlaceOrder",
  [UNKNOWN]: "POST api.shop.example/graphql Basket",
  [UPLOAD]: "POST /api/upload",
};

/** The fixture's shop with the writes a picker must tell apart, sorted by id as a recording is. */
function seen(): RecordedDescription {
  const ops = [
    ...SHOP.operations,
    rest({
      id: POST,
      method: "POST",
      path: "/api/search",
      read: false,
      query: ["lang"],
      body: { type: "json", fields: { q: "string", first: "number" } },
    }),
    rest({ id: DELETE, method: "DELETE", path: "/api/basket/items/{p1}", read: false }),
    gql(
      { id: MUTATION, read: false },
      { name: "PlaceOrder", type: "mutation", variables: { method: "string" } },
    ),
    gql({ id: UNKNOWN, read: false }, { name: "Basket", type: "unknown", variables: {} }),
    rest({ id: UPLOAD, method: "POST", path: "/api/upload", read: false, callable: false }),
  ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ...SHOP, operations: ops };
}

/** The state after `keys`, each of which must keep the picker open. */
function after(keys: string[], state = pickState("shop", seen())) {
  let s = state;
  for (const key of keys) {
    const r = pickKey(s, key);
    if (!r || !("state" in r)) throw new Error(`${key}: ${JSON.stringify(r)}`);
    s = r.state;
  }
  return s;
}

/** The keys that select row `id`, from wherever the selection is: up to the first row, then down. */
function to(id: string, state = pickState("shop", seen())) {
  const at = state.rows.findIndex((r) => r.id === id);
  if (at < 0) throw new Error(`no row ${id}`);
  return [
    ...Array.from({ length: state.rows.length }, () => "up"),
    ...Array.from({ length: at }, () => "down"),
  ];
}

describe("relabelRefusal (decision 20)", () => {
  test("a POST can be labelled a read", () => {
    expect(relabelRefusal(byId(BASKET))).toBeNull();
  });

  test("a read needs no label", () => {
    expect(relabelRefusal(PRODUCT)).toBe("it is a read already");
    expect(relabelRefusal(SEARCH)).toBe("it is a read already");
  });

  test("a DELETE, PUT or PATCH stays a write: its method says it changes something", () => {
    for (const method of ["DELETE", "PUT", "PATCH"]) {
      expect(relabelRefusal(rest({ method, read: false }))).toBe(
        `a ${method} stays a write: its method says it changes something`,
      );
    }
  });

  test("a GraphQL mutation or subscription stays a write", () => {
    for (const type of ["mutation", "subscription"] as const) {
      expect(relabelRefusal(gql({ read: false }, { type }))).toBe(
        `a GraphQL ${type} stays a write: its type says it changes something`,
      );
    }
  });

  test("a GET, HEAD or query recorded as a write keeps the description's word", () => {
    for (const op of [
      rest({ method: "GET", read: false }),
      rest({ method: "HEAD", read: false }),
      gql({ read: false }, { type: "query" }),
    ]) {
      expect(relabelRefusal(op)).toBe(
        "it was recorded as a write, and a label does not change that",
      );
    }
  });

  test("a basket under checkout stays a write, said so", () => {
    for (const method of ["POST", "GET"]) {
      expect(relabelRefusal(rest({ method, read: false, path: "/checkout/cart/add" }))).toBe(
        "a basket under checkout stays a write: it is the nearest path to an order",
      );
    }
  });

  test("a GraphQL shape Vimma cannot send stays a write, said so", () => {
    const op = gql(
      { read: false },
      { type: "query", hash: null, document: "query Other { a }", name: "SearchProducts" },
    );
    expect(relabelRefusal(op)).toBe("Vimma cannot send it as recorded, so it stays a write");
  });

  test("a GraphQL operation of unknown type stays a write: nobody can see what it does", () => {
    expect(relabelRefusal(gql({ read: false }, { type: "unknown" }))).toBe(
      "Vimma cannot tell whether it reads or writes (a hash, with no query to read), so it " +
        "stays a write",
    );
  });

  test("the refusal agrees with the index: a label is refused exactly when read_ops would not apply", () => {
    for (const op of seen().operations) {
      const [entry] = recordedIndex({ ...SHOP, operations: [op] }, { readOps: [op.id] }).operations;
      const [plain] = recordedIndex({ ...SHOP, operations: [op] }).operations;
      const labelled = !isRead(plain!, []) && isRead(entry!, [op.id]);
      expect(relabelRefusal(op) === null, op.id).toBe(labelled);
    }
  });
});

describe("the picker of a seen list (behaviour 20)", () => {
  test("p opens it from a seen list's view, whose last line says so", () => {
    expect(PICK_KEY).toBe("p");
  });

  test("its rows: every seen operation in the description's order, none marked", () => {
    const s = pickState("shop", seen());
    expect(s.rows.map((r) => r.id)).toEqual(seen().operations.map((o) => o.id));
    expect(s.marked).toEqual([]);
    expect(s.reads).toEqual([]);
    expect(s.selected).toBe(0);
  });

  test("space marks the selected row and space again takes the mark off", () => {
    const s = after([...to(GET), "space"]);
    expect(s.marked).toEqual([GET]);
    expect(after(["space"], s).marked).toEqual([]);
  });

  test("the moves: j, k, down, up, ctrl+j, ctrl+k, ctrl+n and ctrl+p, held at the ends", () => {
    const s = pickState("shop", seen());
    expect(after(["up"], s).selected).toBe(0);
    // j and k move as in the list and the view (decision 65): k never keeps.
    expect(after(["j", "j", "k"], s).selected).toBe(1);
    expect(after(["k"], s).selected).toBe(0);
    expect(after(["down", "ctrl+j", "ctrl+n"], s).selected).toBe(3);
    expect(after(["down", "down", "ctrl+k"], s).selected).toBe(1);
    expect(after(["down", "ctrl+p"], s).selected).toBe(0);
    const last = s.rows.length - 1;
    expect(
      after(
        Array.from({ length: last + 3 }, () => "down"),
        s,
      ).selected,
    ).toBe(last);
  });

  test("r labels a seen write a read and marks it; r again takes the label off", () => {
    const s = after([...to(POST), "r"]);
    expect(s.reads).toEqual([POST]);
    expect(s.marked).toEqual([POST]);
    const again = after(["r"], s);
    expect(again.reads).toEqual([]);
    expect(again.marked).toEqual([POST]);
  });

  test("r on a search says what the label does and how to undo it (decision 65)", () => {
    const r = pickKey(after(to(POST)), "r");
    expect(r && "say" in r ? r.say : null).toBe(
      `${ROUTE[POST]} will run without a question: only for a request that reads, such as a search. ` +
        "r again undoes it",
    );
    const s = after([...to(POST), "r"]);
    const off = pickKey(s, "r");
    expect(off && "say" in off ? off.say : null).toBe(`${ROUTE[POST]} asks before each call again`);
  });

  test("r on a write that does not read as a search asks for r again first (decision 65)", () => {
    const first = pickKey(after(to(BASKET)), "r");
    if (!first || !("state" in first)) throw new Error("r keeps the picker open");
    expect(first.state.reads).toEqual([]);
    expect(first.state.marked).toEqual([]);
    expect(first.say).toBe(
      `${ROUTE[BASKET]} does not look like a search: if it changes something, such as a basket, ` +
        "it would change it without a question. r again to label it anyway",
    );
    const second = pickKey(first.state, "r");
    if (!second || !("state" in second)) throw new Error("r keeps the picker open");
    expect(second.state.reads).toEqual([BASKET]);
    expect(second.state.marked).toEqual([BASKET]);
    expect(second.say).toContain(`${ROUTE[BASKET]} will run without a question`);
    // A held r is not the second press, and a held Enter keeps nothing.
    const held = pickKey(first.state, "r", { repeat: true });
    expect(held && "state" in held ? held.state.reads : null).toEqual([]);
    const marked = after([...to(GET), "space"]);
    expect(pickKey(marked, "enter", { repeat: true })).toEqual({ state: marked });
    // Without Vimma's reading of a search, every label takes the second r.
    const plain = corePickState("shop", seen());
    const once = pickKey(after(to(POST, plain), plain), "r");
    expect(once && "state" in once ? once.state.reads : null).toEqual([]);
    // Any other key in between asks again: a move away and back, or a mark.
    for (const between of [["j", "k"], ["space"], ["x"]]) {
      const s = after([...to(BASKET), "r", ...between]);
      const again = pickKey(s, "r");
      expect(again && "state" in again ? again.state.reads : null, between.join()).toEqual([]);
      expect(again && "say" in again ? again.say : null).toContain("does not look like a search");
    }
  });

  test("unmarking a labelled row takes its label off too", () => {
    expect(after([...to(POST), "r", "space"]).reads).toEqual([]);
  });

  test("r on an operation the label never applies to says why and changes nothing", () => {
    for (const [id, why] of [
      [DELETE, "a DELETE stays a write: its method says it changes something"],
      [MUTATION, "a GraphQL mutation stays a write: its type says it changes something"],
      [UNKNOWN, "Vimma cannot tell whether it reads or writes"],
      [GET, "it is a read already"],
    ] as const) {
      const s = after(to(id));
      const r = pickKey(s, "r");
      expect(r && "say" in r ? r.say : null, id).toContain(`${ROUTE[id]}: ${why}`);
      expect(r && "state" in r ? r.state : null).toBe(s);
    }
  });

  test("an operation Vimma cannot send cannot be marked or labelled", () => {
    const s = after(to(UPLOAD));
    for (const key of ["space", "r"]) {
      const r = pickKey(s, key);
      expect(r && "say" in r ? r.say : null).toBe(
        `${ROUTE[UPLOAD]}: Vimma did not record enough of it to send it, so it cannot be kept`,
      );
      expect(r && "state" in r ? r.state.marked : null).toEqual([]);
    }
  });

  test("Enter keeps the marked ones in the description's order, with the labels among them", () => {
    const s = after([...to(GET), "space", ...to(SEARCH.id), "space", ...to(POST), "r"]);
    expect(pickKey(s, "enter")).toEqual({
      keep: { name: "shop", only: [SEARCH.id, GET, POST], readOps: [POST] },
    });
  });

  test("Enter with nothing marked says how to mark", () => {
    const s = pickState("shop", seen());
    const r = pickKey(s, "enter");
    expect(r && "say" in r ? r.say : null).toBe(
      "mark the operations to keep with space first (r marks a search and lets it run without a question)",
    );
  });

  test(`Enter with more than ${MAX_ONLY_IDS} marked asks for fewer`, () => {
    const many = rest({ id: "x", read: true });
    const ops = Array.from({ length: MAX_ONLY_IDS + 1 }, (_, i) => ({
      ...many,
      id: `get-api-x${String(i).padStart(3, "0")}`,
    }));
    let s = pickState("shop", { ...SHOP, operations: ops });
    for (let i = 0; i <= MAX_ONLY_IDS; i++) s = after(["space", "down"], s);
    const r = pickKey(s, "enter");
    expect(r && "say" in r ? r.say : null).toBe(
      `a service keeps at most ${MAX_ONLY_IDS} operations: ${MAX_ONLY_IDS + 1} are marked`,
    );
  });

  test("Enter's purpose prompt names the service and what it keeps, the labels counted as reads", () => {
    expect(pickKeepLabel(after([...to(GET), "space", ...to(POST), "r"]))).toBe(
      "keep shop (2 reads) for: ",
    );
    expect(pickKeepLabel(after([...to(BASKET), "space", ...to(GET), "space"]))).toBe(
      "keep shop (1 read, 1 change, asked each time) for: ",
    );
    expect(pickKeepLabel(after([...to(BASKET), "space", ...to(POST), "space"]))).toBe(
      "keep shop (2 changes, asked each time) for: ",
    );
    // agent-one-question decision 7: in the mode start the kept changes run under a grant.
    expect(pickKeepLabel(after([...to(BASKET), "space", ...to(POST), "space"]), "start")).toBe(
      "keep shop (2 changes, asked only if they delete, send or the like) for: ",
    );
  });

  test("the values the keep writes are listed above k's purpose prompt, every one (behaviour 60)", () => {
    const values = {
      headers: [["X-Shop-Build", "25104"]] as [string, string][],
      defaults: [["storeId", "K204"]] as [string, string | number | boolean][],
      more: 0,
    };
    const picker = pickState("shop", seen(), values);
    const s = after([...to(GET, picker), "space"], picker);
    // The prompt's own line keeps room for the purpose: the values go on the line above it, and
    // the label counts them, so that the count shows however the list above scrolls.
    expect(pickKeepLabel(s)).toBe("keep shop (1 read · sends 2 fixed values) for: ");
    expect(pickKeptValues(s)).toBe(
      "always sends storeId K204, X-Shop-Build 25104, as the site did",
    );
    // Escaped and quoted when they hold more than an id's characters, as a question shows them,
    // and every one listed: no question follows the picker's keep to show the rest.
    const many = pickState("shop", seen(), {
      headers: [],
      defaults: [
        ["odd\u202e", "a, b"],
        ...Array.from({ length: 7 }, (_, i) => [`n${i}`, "x"] as [string, string]),
      ],
    });
    const listed = pickKeptValues(after([...to(GET, many), "space"], many));
    expect(listed).toContain('always sends "odd\\u202e" "a, b", n0 x,');
    expect(listed).toContain("n5 x, n6 x");
    expect(listed).not.toContain("more");
    expect(pickKeptValues(pickState("shop", seen()))).toBe("");
  });

  test("a value kept per operation is listed when the marked operations agree on it (decision 61)", () => {
    const values = {
      headers: [] as [string, string][],
      defaults: [["assortment", "FI"]] as [string, string][],
      scoped: [
        ["lang", "fi_FI", [GET]],
        ["lang", "fi-FI", [POST]],
      ] as [string, string, string[]][],
    };
    const one = after(
      [...to(GET, pickState("shop", seen(), values)), "space"],
      pickState("shop", seen(), values),
    );
    expect(pickKeepLabel(one)).toBe("keep shop (1 read · sends 2 fixed values) for: ");
    expect(pickKeptValues(one)).toBe("always sends assortment FI, lang fi_FI, as the site did");
    const both = after([...to(POST, one), "space"], one);
    expect(pickKeptValues(both)).toBe("always sends assortment FI, as the site did");
  });

  test("Esc and q go back to the view", () => {
    const s = pickState("shop", seen());
    expect(pickKey(s, "esc")).toEqual({ back: true });
    expect(pickKey(s, "q")).toEqual({ back: true });
  });

  test("no key renames an id: every other key leaves the rows as they were", () => {
    const s = after([...to(POST), "r"]);
    const keys = [
      ..."abcdefghijklmnostuvwxyz0123456789".split(""),
      "tab",
      "shift+r",
      "shift+i",
      "ctrl+r",
      "backspace",
      "delete",
      "/",
      ":",
    ];
    for (const key of keys) {
      const r = pickKey(s, key);
      if (r === null) continue;
      expect("state" in r ? r.state.rows : null, key).toBe(s.rows);
    }
  });

  // Decision 71: a row leads with its method and path, which a person checks against the address
  // bar; the id, which agents name it by, ends the selected row's detail.
  test("the lines: the mark, the route and its kind; the selected row adds host, fields, id", () => {
    const s = after([...to(POST), "r", ...to(GET), "space"]);
    const { title, rows } = pickLines(s);
    expect(title).toBe("Pick from shop on shop.example · 2 of 8 marked");
    const line = (id: string) => rows.find((r) => r.id === id);
    expect(line(POST)).toEqual({
      id: POST,
      marked: true,
      selected: false,
      problem: false,
      text: "POST /api/search",
      kind: "no question (your choice) · POST",
      detail: null,
    });
    expect(line(BASKET)?.kind).toBe("write");
    expect(line(DELETE)?.kind).toBe("write");
    expect(line(UPLOAD)).toMatchObject({ kind: "cannot be sent", problem: true });
    const selected = rows.find((r) => r.selected);
    expect(selected?.id).toBe(GET);
    expect(selected?.text).toBe("GET /api/products/{p1}");
    expect(selected?.detail).toBe(
      "GET shop.example/api/products/{p1} · query lang · id get-api-products-p1",
    );
    const post = pickLines(after(to(POST))).rows.find((r) => r.selected);
    expect(post?.detail).toBe(
      "POST shop.example/api/search · query lang · body first, q · id post-api-search",
    );
    const mutation = pickLines(after(to(MUTATION))).rows.find((r) => r.selected);
    expect(mutation?.detail).toBe(
      "POST api.shop.example/graphql · GraphQL mutation PlaceOrder · variables method · " +
        "id api:mutation-PlaceOrder",
    );
  });

  test("a GraphQL operation without a name shows its type alone", () => {
    const anon = gql({ id: "api:query" }, { name: null as unknown as string });
    const [row] = pickLines(pickState("shop", { ...SHOP, operations: [anon] })).rows;
    expect(row?.detail).toBe(
      "POST api.shop.example/graphql · GraphQL query · variables first, term · id api:query",
    );
  });

  test("a kept Accept and a body's kept Content-Type are named (recorded-apis behaviour 60)", () => {
    const sent = rest({
      id: "post-api-list",
      method: "POST",
      path: "/api/list",
      query: [],
      accept: "application/x.shop+json",
      contentType: "application/vnd.shop+json",
      body: { type: "json", fields: { product: "number" } },
    });
    const [row] = pickLines(pickState("shop", { ...SHOP, operations: [sent] })).rows;
    expect(row?.detail).toBe(
      "POST shop.example/api/list · body product · sends Accept application/x.shop+json · " +
        "sends Content-Type application/vnd.shop+json · id post-api-list",
    );
  });

  test("two operations on the same method and path are told apart by their ids", () => {
    const a = rest({ id: "get-api-x-a", path: "/api/x" });
    const b = rest({ id: "get-api-x-b", path: "/api/x", query: ["page"] });
    const { rows } = pickLines(pickState("shop", { ...SHOP, operations: [a, b] }));
    expect(rows.map((r) => r.text)).toEqual(["GET /api/x get-api-x-a", "GET /api/x get-api-x-b"]);
  });

  test("a page's text in a line is escaped as the list escapes it", () => {
    const odd = rest({ id: "get-api-x", path: "/api/‮evil", query: ["a\u0007b"] });
    const s = pickState("shop", { ...SHOP, operations: [odd] });
    const [row] = pickLines(s).rows;
    expect(row?.text).toBe("GET /api/\\u202eevil");
    expect(row?.detail).toBe("GET shop.example/api/\\u202eevil · query a\\u0007b · id get-api-x");
  });

  test("a seen list's view tells how to pick and offers the picker", () => {
    const view = serviceView(
      {
        name: "shop",
        state: "recorded, not kept",
        proposed: false,
        base: "https://shop.example",
        spec: undefined,
        auth: "none",
        tokenHeader: null,
        token: "none",
        purpose: undefined,
        only: undefined,
        operations: null,
        write: false,
        pause: null,
        loops: [],
        lastCall: null,
        file: "",
        description: null,
        error: null,
        recorded: {
          site: "shop.example",
          day: "2026-12-03",
          excluded: 0,
          signIn: null,
          operations: [],
        },
      },
      "2026-12-04",
    );
    expect(view.pick).toBe(true);
    expect(view.lines.at(-1)).toEqual({
      label: "file",
      text:
        "none: p picks the operations to keep here, or an agent proposes them " +
        "(:api remove shop forgets the list)",
    });
  });
});

// Decision 61: `p` in a kept recorded service's view opens the same picker with the kept
// operations marked and their labels, so that the user adds or drops operations without a new
// recording; `k` then keeps the marks with no purpose prompt, since the purpose is the file's.
describe("the picker of a kept recorded service (decision 63)", () => {
  const kept = () =>
    pickState("shop", seen(), null, { only: [GET, POST, "get-gone"], readOps: [POST] });

  test("opens with the kept operations marked and their labels, in the description's order", () => {
    const s = kept();
    expect(s.kept).toEqual({ only: [GET, POST], readOps: [POST] });
    // An id of only that the description does not hold selects nothing and is not a row.
    expect(s.marked).toEqual([GET, POST]);
    expect(s.reads).toEqual([POST]);
    expect(pickLines(s).rows.find((r) => r.id === POST)?.kind).toBe(
      "no question (your choice) · POST",
    );
  });

  test("Enter keeps the marks as they are now: one added, one dropped", () => {
    const s = after([...to(SEARCH.id), "space", ...to(GET), "space"], kept());
    expect(pickKey(s, "enter")).toEqual({
      keep: { name: "shop", only: [SEARCH.id, POST], readOps: [POST] },
    });
  });

  test("Enter with nothing changed, or nothing marked, says so and keeps nothing", () => {
    expect(pickKey(kept(), "k")).toMatchObject({ state: { selected: 0 } });
    const same = pickKey(kept(), "enter");
    expect(same && "say" in same ? same.say : null).toBe(
      "nothing changed: space marks or unmarks an operation, r lets a search run without a question",
    );
    const none = after([...to(GET), "space", ...to(POST), "space"], kept());
    const r = pickKey(none, "enter");
    expect(r && "say" in r ? r.say : null).toBe(
      "a kept service keeps at least one operation (:api remove shop removes it)",
    );
  });

  test("a label taken off is a change", () => {
    const s = after([...to(POST), "r"], kept());
    expect(pickKey(s, "enter")).toEqual({
      keep: { name: "shop", only: [GET, POST], readOps: [] },
    });
  });

  test("the title says what is kept", () => {
    expect(pickLines(kept()).title).toBe(
      `Pick from shop on shop.example · 2 of ${seen().operations.length} kept`,
    );
  });
});

describe("checkPicked: the picker's keep (behaviour 20)", () => {
  const picked = (over: Record<string, unknown> = {}) => ({
    name: "shop",
    purpose: "weekly groceries",
    only: [GET, POST],
    readOps: [POST],
    ...over,
  });
  const accepted = (over: Record<string, unknown> = {}) => {
    const r = checkPicked(picked(over) as never, seen());
    if ("error" in r) throw new Error(`refused: ${r.error}`);
    return r;
  };
  const refused = (over: Record<string, unknown> = {}) => {
    const r = checkPicked(picked(over) as never, seen());
    if (!("error" in r)) throw new Error(`accepted: ${JSON.stringify(r)}`);
    return r;
  };

  test("the marked ids, reads first as a proposal's, and the labels among them", () => {
    const r = accepted();
    expect(r.proposal).toMatchObject({
      name: "shop",
      site: "shop.example",
      purpose: "weekly groceries",
      only: [GET, POST],
      reads: [GET],
      writes: [POST],
    });
    expect(r.readOps).toEqual([POST]);
  });

  test("a keep whose only write is labelled a read writes read_ops and write = false", () => {
    const r = accepted();
    expect(recordedFileText(r.proposal, { readOps: r.readOps })).toBe(
      'source = "recorded"\nsite = "shop.example"\npurpose = "weekly groceries"\n' +
        `only = ["${GET}", "${POST}"]\nread_ops = ["${POST}"]\nwrite = false\n`,
    );
  });

  test("a keep with an unlabelled write writes write = true", () => {
    const r = accepted({ only: [GET, POST, BASKET] });
    expect(recordedFileText(r.proposal, { readOps: r.readOps })).toContain("write = true\n");
  });

  test("a label the index would not apply is refused, as is one outside only", () => {
    expect(refused({ only: [DELETE], readOps: [DELETE] }).error).toBe(
      `${DELETE}: a DELETE stays a write: its method says it changes something`,
    );
    expect(refused({ only: [UNKNOWN], readOps: [UNKNOWN] }).error).toContain(
      "Vimma cannot tell whether it reads or writes",
    );
    expect(refused({ only: [GET], readOps: [POST] }).error).toBe(
      `${POST} is labelled a read but not kept`,
    );
  });

  test("ids the seen list does not hold, that Vimma cannot send, or too many, are refused", () => {
    expect(refused({ only: ["get-api-nothing"], readOps: [] }).error).toBe(
      'the recording of shop has no operation "get-api-nothing"',
    );
    expect(refused({ only: [UPLOAD], readOps: [] }).error).toBe(
      `operation "${UPLOAD}" cannot be called: Vimma did not record enough of it to send it`,
    );
    expect(refused({ only: [], readOps: [] }).error).toBe(
      `a keep names 1 to ${MAX_ONLY_IDS} operations of the recording`,
    );
  });

  test("an operation off the site's own hosts is refused", () => {
    const d = seen();
    d.operations.push(rest({ id: "zzz-off", host: "cdn.elsewhere.example" }));
    const r = checkPicked(picked({ only: ["zzz-off"], readOps: [] }) as never, d);
    expect("error" in r && r.error).toBe(
      'operation "zzz-off" is not on one of shop.example\'s own hosts, so it cannot be kept',
    );
  });

  test("an empty purpose keeps with the site and the day it was recorded (decision 65)", () => {
    expect(pickDefaultPurpose(pickState("shop", seen()))).toBe("shop.example, recorded 2026-12-03");
    const long = `${"a".repeat(110)}.example`;
    expect(pickDefaultPurpose(pickState("shop", { ...seen(), site: long }))).toBe(
      "shop, recorded 2026-12-03",
    );
    expect(
      "error" in
        checkPicked(
          picked({ purpose: pickDefaultPurpose(pickState("shop", seen())) }) as never,
          seen(),
        ),
    ).toBe(false);
  });

  test("a purpose of no printable line is refused, said as the purpose's", () => {
    for (const purpose of ["", "  ", "two\nlines", "a​b"]) {
      const r = refused({ purpose });
      expect(r.purpose, JSON.stringify(purpose)).toBe(true);
      expect(r.error).toMatch(/^purpose must be 1 to \d+ printable characters on one line$/);
    }
  });
});
