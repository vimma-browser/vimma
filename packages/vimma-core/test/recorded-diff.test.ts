// The diff of a new recording of a kept service against its kept description
// (docs/specs/recorded-apis.md behaviour 30, security RA13): operations added, gone and changed,
// by id, and the ids of `only` that are gone, which the host removes from `only` on the user's `y`.
// A new recording never adds an id to `only`, and a `y` drops the read label (`read_ops`) of every
// id whose operation changed, went away or is new, since a changed operation may no longer be a
// read (decision 20). The text names each id as the site made it, so it is
// escaped and cut as a question shows untrusted ids. Decision 60: a new recording replaces only
// what it saw, and the kept operations it did not see stay, stale marks included.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  MAX_SHOWN_IDS,
  callShape,
  diffDescriptions,
  diffText,
  diffValues,
  droppedRelabels,
  idList,
  narrowedOnly,
  keptAgainNotice,
  mergedDescription,
  narrowedReadOps,
  recordedAgain,
  replaceQuestion,
} from "../src/api/recorded-diff.ts";
import {
  MAX_RECORDED_OPERATIONS,
  descriptionText,
  readDescription,
} from "../src/api/recorded-description.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { comparatorOf, expectOrderSigns, hasKey } from "./comparator.ts";

const shop = (): RecordedDescription =>
  JSON.parse(
    readFileSync(new URL("fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );

const READ = "get-api-products-p1";
const WRITE = "post-api-basket-items";
const GQL = "api:query-SearchProducts";

/** The fixture with the operation `id` changed by `change`. */
function changed(id: string, change: (op: RecordedOperation) => void): RecordedDescription {
  const d = shop();
  const op = d.operations.find((o) => o.id === id);
  if (!op) throw new Error(id);
  change(op);
  return d;
}

const none = { added: [], gone: [], changed: [], onlyGone: [] };

/** Each part of an operation the diff compares, changed on its own. */
const CHANGES: [string, string, (op: RecordedOperation) => void][] = [
  ["read", WRITE, (op) => (op.read = true)],
  ["callable", READ, (op) => (op.callable = false)],
  ["method", READ, (op) => (op.method = "HEAD")],
  ["host", READ, (op) => (op.host = "www.shop.example")],
  ["from", READ, (op) => (op.from = "www.shop.example")],
  ["path", READ, (op) => (op.path = "/api/v2/products/{p1}")],
  ["query", READ, (op) => (op.query = ["lang", "page"])],
  // Decision 74: a paging name every request sent is required, so a call's contract changes.
  [
    "paging",
    READ,
    (op) => {
      op.query = ["lang", "offset"];
      op.paging = ["offset"];
    },
  ],
  ["headers", READ, (op) => (op.headers = ["X-Client"])],
  // Behaviour 56: a kept media type is part of what a call sends.
  ["accept", READ, (op) => (op.accept = "application/x.shop+json;version=2")],
  ["body", WRITE, (op) => (op.body = { type: "json", fields: { productId: "string" } })],
  ["body kind", WRITE, (op) => (op.body = { type: "other", contentType: "text/plain" })],
  ["status class", READ, (op) => (op.status = 302)],
  // Behaviour 68: a reply other than 2xx makes an operation no search to keep as a read.
  ["failed", WRITE, (op) => (op.failed = true)],
  ["reply top", READ, (op) => (op.replyTop = "array")],
  ["reply field", READ, (op) => (op.reply = { ...op.reply, id: "string" })],
  ["nested field", READ, (op) => (op.reply = { ...op.reply, price: "number" })],
  ["reply always", READ, (op) => (op.replyAlways = ["id", "name"])],
  ["derived", WRITE, (op) => (op.derived = [])],
  [
    "derived source",
    WRITE,
    (op) => (op.derived = [{ header: "X-CSRF-Token", from: { cookie: "xsrf" } }]),
  ],
  // Behaviour 63: where a parameter's fetched value comes from is part of what a call sends.
  [
    "derived parameter",
    WRITE,
    (op) => (op.derivedParams = [{ in: "body", name: "productId", from: { cookie: "pid" } }]),
  ],
  ["graphql hash", GQL, (op) => op.graphql && (op.graphql.hash = "1".repeat(64))],
  ["graphql variables", GQL, (op) => op.graphql && (op.graphql.variables = { term: "string" })],
  ["graphql type", GQL, (op) => op.graphql && (op.graphql.type = "unknown")],
];

describe("diffDescriptions", () => {
  test("the same recording again is no change", () => {
    expect(diffDescriptions(shop(), shop(), [READ, WRITE])).toEqual(none);
  });

  test("what only counts or the day are no change: seen, the day, excluded, the exact status", () => {
    const fresh = changed(READ, (op) => {
      op.seen = 40;
      op.status = 204;
    });
    fresh.recorded = "2026-12-24";
    fresh.excluded = 9;
    fresh.dropped = 2;
    expect(diffDescriptions(shop(), fresh, [READ])).toEqual(none);
  });

  test("names the operations added and gone, each in the description's order", () => {
    const kept = shop();
    const fresh = shop();
    const [gql, read] = fresh.operations as [RecordedOperation, RecordedOperation];
    fresh.operations = [gql, { ...read, id: "get-api-a" }, { ...read, id: "get-api-b" }];
    expect(diffDescriptions(kept, fresh, [])).toEqual({
      added: ["get-api-a", "get-api-b"],
      gone: [READ, WRITE],
      changed: [],
      onlyGone: [],
    });
  });

  test("an id of only that is gone is listed, once, in only's order; one never added", () => {
    const fresh = shop();
    fresh.operations = fresh.operations.filter((o) => o.id === GQL);
    fresh.operations.push({ ...(fresh.operations[0] as RecordedOperation), id: "get-new" });
    expect(fresh.operations.map((o) => o.id)).toEqual([GQL, "get-new"]);
    const diff = diffDescriptions(shop(), fresh, [WRITE, GQL, READ, WRITE]);
    expect(diff.onlyGone).toEqual([WRITE, READ]);
    expect(diff.added).toEqual(["get-new"]);
  });

  test("an id of only that the kept description never held is listed too", () => {
    expect(diffDescriptions(shop(), shop(), ["get-api-old"]).onlyGone).toEqual(["get-api-old"]);
  });

  test("an id of only that only the new recording holds is gone too: a recording never widens", () => {
    const fresh = shop();
    fresh.operations.push({ ...(fresh.operations[1] as RecordedOperation), id: "get-dormant" });
    const diff = diffDescriptions(shop(), fresh, [READ, "get-dormant"]);
    expect(diff.added).toEqual(["get-dormant"]);
    expect(diff.onlyGone).toEqual(["get-dormant"]);
  });

  test("a change of anything a call is made of or checked against changes the operation", () => {
    for (const [what, id, change] of CHANGES) {
      const { media, ...diff } = diffDescriptions(shop(), changed(id, change), [id]);
      expect(diff, what).toEqual({ ...none, changed: [id] });
      // Only a change of the media type names one (behaviour 60).
      expect(media, what).toEqual(
        what === "accept" ? [[id, "application/x.shop+json;version=2"]] : undefined,
      );
    }
  });

  test("the order of names in a shape, and of derived values, is no change", () => {
    const fresh = changed(WRITE, (op) => {
      op.reply = { total: "number", items: [{ quantity: "number", productId: "number" }] };
      op.derived = [
        { header: "X-B", from: { operation: READ, field: "id" } },
        { header: "X-CSRF-Token", from: { cookie: "csrf" } },
      ];
    });
    const kept = changed(WRITE, (op) => {
      op.derived = [
        { header: "X-CSRF-Token", from: { cookie: "csrf" } },
        { header: "X-B", from: { operation: READ, field: "id" } },
      ];
    });
    expect(diffDescriptions(kept, fresh, [WRITE])).toEqual(none);
  });

  test("changed lists ids in the fresh description's order", () => {
    const fresh = changed(READ, (op) => (op.method = "HEAD"));
    const op = fresh.operations.find((o) => o.id === GQL) as RecordedOperation;
    op.status = 500;
    fresh.operations.reverse();
    expect(diffDescriptions(shop(), fresh, []).changed).toEqual([READ, GQL]);
  });

  test("the order of the names every reply held is no change: the seen list keeps first-seen", () => {
    const fresh = changed(READ, (op) => (op.replyAlways = ["price", "id", "name"]));
    expect(diffDescriptions(shop(), fresh, [READ])).toEqual(none);
  });

  test("never throws on a description of the wrong shape, and ids are kept as text", () => {
    const bad = { operations: [{ id: 7 }, null, "x"] } as unknown as RecordedDescription;
    expect(() => diffDescriptions(bad, shop(), [])).not.toThrow();
    expect(() => diffDescriptions(shop(), bad, null as unknown as string[])).not.toThrow();
    expect(diffDescriptions(shop(), bad, [READ]).onlyGone).toEqual([READ]);
  });
});

describe("callShape", () => {
  const of = (d: RecordedDescription, id: string) =>
    callShape(d.operations.find((o) => o.id === id) as RecordedOperation);

  test("is equal for operations the diff does not call changed", () => {
    const fresh = changed(READ, (op) => {
      op.seen = 40;
      op.status = 204;
      op.replyAlways = [...op.replyAlways].reverse();
    });
    expect(of(fresh, READ)).toBe(of(shop(), READ));
    const reordered = changed(WRITE, (op) => {
      op.derived = [...op.derived].reverse();
    });
    expect(of(reordered, WRITE)).toBe(of(shop(), WRITE));
  });

  test("differs for each part the diff compares", () => {
    for (const [what, id, change] of CHANGES) {
      expect(of(changed(id, change), id), what).not.toBe(of(shop(), id));
    }
  });

  test("is text, so that an allowance can keep it and compare it", () => {
    expect(typeof of(shop(), WRITE)).toBe("string");
  });
});

describe("a kept media type in the diff (behaviour 60)", () => {
  test("names each operation whose media type a y would change, the new one or none", () => {
    const TYPE = "application/x.shop+json;version=2";
    const kept = changed(GQL, (op) => (op.accept = "application/json"));
    const fresh = changed(READ, (op) => (op.accept = TYPE));
    const diff = diffDescriptions(kept, fresh, [READ, GQL]);
    expect(diff.media).toEqual([
      [GQL, null],
      [READ, TYPE],
    ]);
    expect(diffText(diff)).toBe(
      `2 changed: ${GQL}, ${READ} · ${GQL} no longer sends Accept · ${READ} sends Accept ${TYPE}`,
    );
    // At most MAX_SHOWN_IDS are named, the rest counted, as a group's ids are.
    const many = Array.from({ length: MAX_SHOWN_IDS + 2 }, (_, i) => [`get-${i}`, null]);
    expect(diffText({ ...none, media: many } as never)).toBe(
      Array.from({ length: MAX_SHOWN_IDS }, (_, i) => `get-${i} no longer sends Accept`).join(
        " · ",
      ) + " · and 2 more media types",
    );
    // The same type on both sides names nothing.
    expect(diffDescriptions(fresh, fresh, [READ])).toEqual(none);
  });

  test("names each operation whose body's Content-Type a y would change", () => {
    const TYPE = "application/vnd.shop+json";
    const kept = changed(WRITE, (op) => (op.contentType = "application/json;charset=UTF-8"));
    const fresh = changed(WRITE, (op) => (op.contentType = TYPE));
    const diff = diffDescriptions(kept, fresh, [WRITE]);
    expect(diff.media).toEqual([[WRITE, TYPE, "Content-Type"]]);
    expect(diffText(diff)).toBe(`1 changed: ${WRITE} · ${WRITE} sends Content-Type ${TYPE}`);
    expect(diffText(diffDescriptions(fresh, shop(), [WRITE]))).toBe(
      `1 changed: ${WRITE} · ${WRITE} no longer sends Content-Type`,
    );
  });
});

// Behaviour 60, decision 40 (RA16): the kept values a new recording adds or changes are listed
// with the old and the new value, so that a `y` writes nothing the question did not show; no line
// is removed, since a line may be the user's own; and a value that would be a new line of a full
// table is counted as not written, so that a `y` never leaves a file its reader refuses.
describe("the kept values in the diff (behaviour 60)", () => {
  const file = {
    headers: [["x-shop-build", "25103"]] as [string, string][],
    defaults: [
      ["source", "webshop"],
      ["companyId", 1],
      ["mine", "by hand"],
    ] as [string, string | number | boolean][],
  };

  test("lists each value added or changed with the old one, and removes none", () => {
    const fresh = {
      headers: [["X-Shop-Build", "25104"]] as [string, string][],
      defaults: [
        ["source", "webshop"],
        ["companyId", 2],
        ["storeId", "K204"],
      ] as [string, string | number | boolean][],
      more: 0,
    };
    const diff = diffValues(file, fresh);
    expect(diff).toEqual({
      values: [
        { table: "defaults", name: "companyId", was: 1, value: 2 },
        { table: "defaults", name: "storeId", was: null, value: "K204" },
        // A header's name in any case is the file's line, which keeps its spelling.
        { table: "headers", name: "x-shop-build", was: "25103", value: "25104" },
      ],
    });
    expect(diffText({ ...none, ...diff })).toBe(
      "3 values the site sent every time: companyId 2 (was 1), storeId K204 (new), " +
        "x-shop-build 25104 (was 25103)",
    );
    // The same values, and values the file has that the new recording lacks, write nothing.
    expect(diffValues(file, { headers: [], defaults: [["source", "webshop"]], more: 0 })).toEqual(
      {},
    );
    expect(diffValues(file, { ...file, more: 0 })).toEqual({});
  });

  test("a value of another JSON type is a change, its text in quotes", () => {
    const diff = diffValues(
      { headers: [], defaults: [["page", "24"]] },
      { headers: [], defaults: [["page", 24]], more: 0 },
    );
    expect(diff.values).toEqual([{ table: "defaults", name: "page", was: "24", value: 24 }]);
    expect(diffText({ ...none, ...diff })).toBe(
      '1 value the site sent every time: page 24 (was "24")',
    );
  });

  test("a value past a full table's cap is not written and is counted", () => {
    const full = {
      headers: Array.from({ length: 8 }, (_, i) => [`X-H${i}`, "1"]) as [string, string][],
      defaults: Array.from({ length: 15 }, (_, i) => [`d${i}`, "1"]) as [string, string][],
    };
    const diff = diffValues(full, {
      headers: [
        ["X-H0", "2"],
        ["X-New", "1"],
      ],
      defaults: [
        ["a", "1"],
        ["b", "1"],
        ["c", "1"],
      ],
      more: 0,
    });
    // A changed line of a full table is written; a new one is not, past the cap.
    expect(diff).toEqual({
      values: [
        { table: "defaults", name: "a", was: null, value: "1" },
        { table: "headers", name: "X-H0", was: "1", value: "2" },
      ],
      full: [
        ["defaults", 2],
        ["headers", 1],
      ],
    });
    expect(diffText({ ...none, ...diff })).toBe(
      '2 values the site sent every time: a "1" (new), X-H0 2 (was 1) · ' +
        "2 values not written: [defaults] is full · 1 value not written: [headers] is full",
    );
  });

  test("every value is listed whole, none counted, each name and value escaped (M90)", () => {
    const defaults = Array.from(
      { length: 16 },
      (_, i) => [`d${i}`, `v${i}`] as [string, string | number | boolean],
    );
    const text = diffText({
      ...none,
      ...diffValues({ headers: [], defaults: [] }, { headers: [], defaults, more: 0 }),
    });
    for (const [name, value] of defaults) expect(text).toContain(`${name} ${value} (new)`);
    const odd = diffText({
      ...none,
      ...diffValues(
        { headers: [], defaults: [] },
        {
          headers: [["X-A", "a, b (was c) - d"]],
          defaults: [["q", `${"z".repeat(200)}-end`]],
          more: 0,
        },
      ),
    });
    expect(odd).toContain('X-A "a, b (was c) - d" (new)');
    expect(odd).toContain(`q ${"z".repeat(200)}-end (new)`);
    expect(odd.replace(/[·…]/g, "")).toMatch(/^[\x20-\x7e]*$/);
  });

  // Review of this change: a line the file's reader would refuse is never offered, since its `y`
  // would fail on every new recording; it is counted as not written instead.
  test("a value whose line the file's reader refuses is counted, never written", () => {
    const diff = diffValues(
      { headers: [], defaults: [], tokenHeader: "X-Api-Key" },
      {
        headers: [
          [`X-${"a".repeat(70)}`, "1"],
          ["x-api-key", "1"],
          ["X-Ok", "1"],
        ],
        defaults: [
          ["_method", "DELETE"],
          ["ok", "1"],
        ],
        more: 0,
      },
    );
    expect(diff).toEqual({
      values: [
        { table: "defaults", name: "ok", was: null, value: "1" },
        { table: "headers", name: "X-Ok", was: null, value: "1" },
      ],
      refused: [
        ["defaults", 1],
        ["headers", 2],
      ],
    });
    expect(diffText({ ...none, ...diff })).toBe(
      '2 values the site sent every time: ok "1" (new), X-Ok 1 (new) · ' +
        "1 value not written: [defaults] refuses its name · " +
        "2 values not written: [headers] refuses their names",
    );
  });

  // A header's value is always text; a default's string that reads as a number or a boolean is
  // quoted, so that it is not taken for the number the file would not hold.
  test("a name or value is shown whole, and a string that reads as a number in quotes", () => {
    const name = `filter${"x".repeat(56)}[${"y".repeat(30)}]`;
    const text = diffText({
      ...none,
      ...diffValues(
        { headers: [], defaults: [] },
        {
          headers: [],
          defaults: [
            [name, "true"],
            ["n", 24],
          ],
          more: 0,
        },
      ),
    });
    expect(text).toBe(`2 values the site sent every time: "${name}" "true" (new), n 24 (new)`);
  });

  test("never throws on values of the wrong shape", () => {
    expect(diffValues(null as never, undefined as never)).toEqual({});
    expect(
      diffValues({ headers: [["X-A", "1"]], defaults: [] }, {
        headers: "x",
        defaults: [null, ["a"]],
      } as never),
    ).toEqual({});
  });

  test("the question says that a yes writes them", () => {
    const diff = {
      ...none,
      values: [{ table: "defaults" as const, name: "storeId", was: "K204", value: "K205" }],
    };
    expect(replaceQuestion({ name: "shop", site: "shop.example", diff })).toBe(
      "shop was recorded again on shop.example: 1 value the site sent every time: storeId K205 " +
        "(was K204). Replace what it saw and write the values? Agents get no new operation.   " +
        "y replace · n keep the old one",
    );
  });
});

describe("diffText", () => {
  test("says when nothing changed", () => {
    expect(diffText(none)).toBe("no operation changed");
  });

  test("names each group with its count and ids, and the ids gone from only", () => {
    expect(
      diffText({ added: ["get-a", "get-b"], gone: [WRITE], changed: [READ], onlyGone: [WRITE] }),
    ).toBe(
      `2 new, not kept: get-a, get-b · 1 gone: ${WRITE} · 1 changed: ${READ} · ` +
        `agents can no longer call: ${WRITE}`,
    );
    expect(diffText({ ...none, changed: [GQL] })).toBe(`1 changed: ${GQL}`);
  });

  test(`shows at most ${MAX_SHOWN_IDS} ids of a group and counts the rest`, () => {
    const ids = Array.from({ length: MAX_SHOWN_IDS + 3 }, (_, i) => `get-api-${i}`);
    expect(diffText({ ...none, added: ids })).toBe(
      `${ids.length} new, not kept: ${ids.slice(0, MAX_SHOWN_IDS).join(", ")} and 3 more`,
    );
  });

  test(`names exactly ${MAX_SHOWN_IDS} ids with nothing more to count`, () => {
    const ids = Array.from({ length: MAX_SHOWN_IDS }, (_, i) => `get-api-${i}`);
    expect(diffText({ ...none, gone: ids })).toBe(`${ids.length} gone: ${ids.join(", ")}`);
  });

  test("an empty id is shown as an empty string, and a diff of the wrong shape never throws", () => {
    expect(diffText({ ...none, changed: [""] })).toBe('1 changed: ""');
    expect(diffText({} as unknown as Parameters<typeof diffText>[0])).toBe("no operation changed");
  });

  test("an id is the site's: one outside the recorder's characters is escaped, a long one cut", () => {
    const text = diffText({
      ...none,
      added: ["get-‮evil", "a, b · 1 gone: x", "get-\n"],
      changed: [`get-${"a".repeat(200)}-end`],
    });
    expect(text).toContain('"get-\\u202eevil"');
    expect(text).toContain('"a, b · 1 gone: x"'.replace("·", "\\u00b7"));
    expect(text).toContain('"get-\\n"');
    // Vimma's own separator and ellipsis are the only characters outside printable ASCII.
    expect(text.replace(/[·…]/g, "")).toMatch(/^[\x20-\x7e]*$/);
    const long = text.split("1 changed: ")[1] as string;
    expect(long.startsWith("get-aaa")).toBe(true);
    expect(long.endsWith("a-end")).toBe(true);
    expect(long).toContain("…");
    expect(long.length).toBeLessThanOrEqual(60);
  });
});

describe("narrowedOnly", () => {
  test("removes the ids gone from only and keeps the rest in their order", () => {
    const only = [WRITE, READ, GQL];
    expect(narrowedOnly(only, { ...none, onlyGone: [WRITE] })).toEqual([READ, GQL]);
    expect(narrowedOnly(only, none)).toEqual(only);
  });

  test("never adds an id: not an added one, not a changed one, not one gone twice (RA13)", () => {
    const diff = { added: ["get-new"], gone: [], changed: [READ], onlyGone: ["get-x", "get-x"] };
    expect(narrowedOnly([READ, "get-x"], diff)).toEqual([READ]);
    expect(narrowedOnly([], diff)).toEqual([]);
  });

  test("a diff of the wrong shape removes nothing and adds nothing", () => {
    const bad = {} as unknown as Parameters<typeof narrowedOnly>[1];
    expect(narrowedOnly([READ], bad)).toEqual([READ]);
  });
});

describe("replaceQuestion", () => {
  test("names the service, its site, the diff and the answers, and says only gains nothing", () => {
    expect(
      replaceQuestion({
        name: "shop",
        site: "shop.example",
        diff: { added: ["get-a"], gone: [WRITE], changed: [], onlyGone: [WRITE] },
      }),
    ).toBe(
      "shop was recorded again on shop.example: 1 new, not kept: get-a · 1 gone: " +
        `${WRITE} · agents can no longer call: ${WRITE}. Replace what it saw? ` +
        "Agents get no new operation.   y replace · n keep the old one",
    );
  });

  test("asks also when nothing changed, since a yes renews the description's day", () => {
    expect(replaceQuestion({ name: "shop", site: "shop.example", diff: none })).toBe(
      "shop was recorded again on shop.example: no operation changed. " +
        "Replace what it saw? Agents get no new operation.   y replace · n keep the old one",
    );
  });
});

describe("droppedRelabels and narrowedReadOps (decision 20)", () => {
  test("drop the labels of ids changed, gone or new, in read_ops' order, and keep the rest", () => {
    const diff = { added: ["post-d"], gone: ["post-b"], changed: [WRITE, "post-c"], onlyGone: [] };
    const readOps = ["post-c", "post-b", "post-a", WRITE, "post-d"];
    expect(droppedRelabels(readOps, diff)).toEqual(["post-c", "post-b", WRITE, "post-d"]);
    expect(narrowedReadOps(readOps, diff)).toEqual(["post-a"]);
    expect(droppedRelabels([], diff)).toEqual([]);
    expect(narrowedReadOps(["post-a"], none)).toEqual(["post-a"]);
    // A diff of the wrong shape drops nothing and adds nothing.
    const bad = {} as unknown as typeof diff;
    expect(droppedRelabels(["post-c"], bad)).toEqual([]);
    expect(narrowedReadOps(["post-c"], bad)).toEqual(["post-c"]);
  });

  test("the diff of the fixture drops the label of a write whose body changed", () => {
    const fresh = changed(WRITE, (op) => {
      op.body = { type: "json", fields: { product: "number", note: "string" } };
    });
    const diff = diffDescriptions(shop(), fresh, [READ, WRITE]);
    expect(narrowedReadOps([WRITE], diff)).toEqual([]);
  });

  test("the question says the labels are dropped, escaped and counted as any group of ids", () => {
    expect(
      replaceQuestion({
        name: "shop",
        site: "shop.example",
        diff: { ...none, changed: [WRITE] },
        dropped: [WRITE, "get-\u202e"],
      }),
    ).toBe(
      `shop was recorded again on shop.example: 1 changed: ${WRITE} · no longer labelled ` +
        `reads: ${WRITE}, "get-\\u202e". Replace what it saw? ` +
        "Agents get no new operation.   y replace · n keep the old one",
    );
  });
});

// Decision 57: a `y` to a new recording also replaces whether calls need a cookie, so the
// question names a change of it, either way, as it names a changed operation.
describe("a change of the cookie rule (decision 57)", () => {
  const without = (): RecordedDescription => ({ ...shop(), withoutCookie: true });

  test("is listed when the new recording sent no cookie and the kept one did, and back", () => {
    const off = diffDescriptions(shop(), without(), []);
    expect(off.cookie).toBe("not needed");
    expect(diffText(off)).toBe("calls go without a cookie: the new recording sent none");
    const on = diffDescriptions(without(), shop(), []);
    expect(on.cookie).toBe("needed");
    expect(diffText(on)).toBe("calls need a cookie for the site: the new recording sent one");
  });

  test("is not listed when it stays", () => {
    expect(diffDescriptions(shop(), shop(), [])).not.toHaveProperty("cookie");
    expect(diffDescriptions(without(), without(), [])).not.toHaveProperty("cookie");
    expect(diffText(diffDescriptions(shop(), shop(), []))).toBe("no operation changed");
  });
});

// Decision 60: a new recording of a kept service replaces the operations it saw and leaves the
// ones it did not see as they were, kept and, when they were stale, still stale; the question
// names what changes and counts what stays. Nothing is added to `only` (RA13).
describe("a new recording of a kept service (decision 62)", () => {
  /** The fixture with only the operations `ids`. */
  const just = (...ids: string[]): RecordedDescription => {
    const d = shop();
    d.operations = d.operations.filter((o) => ids.includes(o.id));
    return d;
  };
  const ids = (d: RecordedDescription | null) => d?.operations.map((o) => o.id);

  test("keeps the operations the new recording did not see, as they were", () => {
    const fresh = just(READ);
    fresh.recorded = "2026-12-24";
    const read = fresh.operations[0] as RecordedOperation;
    read.query = ["zz"];
    const merged = mergedDescription(shop(), fresh);
    expect(ids(merged)).toEqual([GQL, READ, WRITE]);
    expect(merged?.operations.find((o) => o.id === READ)?.query).toEqual(["zz"]);
    expect(merged?.operations.find((o) => o.id === WRITE)).toEqual(
      shop().operations.find((o) => o.id === WRITE),
    );
    // The day, the counts and what it did not cover are the new recording's.
    expect(merged?.recorded).toBe("2026-12-24");
  });

  test("adds the operations only the new recording holds, in the order of ids", () => {
    const fresh = just(READ);
    fresh.operations.push({ ...(fresh.operations[0] as RecordedOperation), id: "get-api-aaa" });
    expect(ids(mergedDescription(shop(), fresh))).toEqual([GQL, "get-api-aaa", READ, WRITE]);
  });

  test("reads back as a description, so that a y can write it", () => {
    const merged = mergedDescription(shop(), just(READ)) as RecordedDescription;
    const back = readDescription(descriptionText(merged));
    expect("error" in back ? back.error : ids(back.description)).toEqual([GQL, READ, WRITE]);
  });

  test("goes without a cookie only when every operation was recorded without one", () => {
    const without = (d: RecordedDescription): RecordedDescription => ({
      ...d,
      withoutCookie: true,
    });
    // The kept operations not seen again were recorded with a cookie, so calls still need one.
    expect(mergedDescription(shop(), without(just(READ)))?.withoutCookie).toBeUndefined();
    expect(mergedDescription(without(shop()), without(just(READ)))?.withoutCookie).toBe(true);
    expect(mergedDescription(shop(), without(shop()))?.withoutCookie).toBe(true);
    expect(mergedDescription(without(shop()), just(READ))?.withoutCookie).toBeUndefined();
  });

  test(`is refused past ${MAX_RECORDED_OPERATIONS} operations together`, () => {
    const fresh = just(READ);
    const read = fresh.operations[0] as RecordedOperation;
    // The fixture keeps three operations, none of them among these.
    fresh.operations = Array.from({ length: MAX_RECORDED_OPERATIONS - 2 }, (_, i) => ({
      ...read,
      id: `get-api-x${i}`,
    }));
    expect(mergedDescription(shop(), fresh)).toBeNull();
    fresh.operations.pop();
    expect(mergedDescription(shop(), fresh)?.operations.length).toBe(MAX_RECORDED_OPERATIONS);
  });

  test("the diff names what changed, counts what was not seen, and narrows nothing", () => {
    const fresh = changed(READ, (op) => (op.query = ["zz"]));
    fresh.operations = fresh.operations.filter((o) => o.id === READ);
    const again = recordedAgain(shop(), fresh, [READ, WRITE, GQL], []);
    if (!again) throw new Error("merged");
    expect(again.diff).toMatchObject({
      added: [],
      gone: [],
      changed: [READ],
      onlyGone: [],
      unseen: [GQL, WRITE],
      cleared: [],
      stale: [],
    });
    expect(narrowedOnly([READ, WRITE, GQL], again.diff)).toEqual([READ, WRITE, GQL]);
    expect(narrowedReadOps([WRITE], again.diff)).toEqual([WRITE]);
  });

  test("a stale operation seen again is no longer stale; one not seen stays stale", () => {
    const again = recordedAgain(shop(), just(READ), [READ, WRITE], [READ, WRITE, "get-old"]);
    expect(again?.diff.cleared).toEqual([READ]);
    // An id the kept description does not hold marks nothing.
    expect(again?.diff.stale).toEqual([WRITE]);
  });

  test("the question names the stale ones and counts the ones not seen", () => {
    const again = recordedAgain(shop(), just(READ), [READ, WRITE, GQL], [READ]);
    if (!again) throw new Error("merged");
    expect(replaceQuestion({ name: "shop", site: "shop.example", diff: again.diff })).toBe(
      `shop was recorded again on shop.example: no operation changed · no longer stale: ${READ}` +
        " · 2 not seen this time stay as they were. Replace what it saw? Agents get no new " +
        "operation.   y replace · n keep the old one",
    );
    const still = recordedAgain(shop(), just(READ), [READ, WRITE, GQL], [WRITE]);
    if (!still) throw new Error("merged");
    expect(replaceQuestion({ name: "shop", site: "shop.example", diff: still.diff })).toBe(
      "shop was recorded again on shop.example: no operation changed · 2 not seen this time " +
        `stay as they were · still stale, not seen this time: ${WRITE}. Replace what it saw? ` +
        "Agents get no new operation.   y replace · n keep the old one",
    );
  });

  test("the notice of n names what is still stale", () => {
    expect(keptAgainNotice("shop", [])).toBe("shop: the kept description stays");
    expect(keptAgainNotice("shop", [READ, "get-\u202e"])).toBe(
      `shop: the kept description stays; still stale: ${READ}, "get-\\u202e"`,
    );
  });

  test("is null past the cap, so that the host refuses it", () => {
    const fresh = just(READ);
    const read = fresh.operations[0] as RecordedOperation;
    fresh.operations = Array.from({ length: MAX_RECORDED_OPERATIONS }, (_, i) => ({
      ...read,
      id: `get-api-x${i}`,
    }));
    expect(recordedAgain(shop(), fresh, [READ], [])).toBeNull();
  });
});

describe("what the caller hands in, of any shape", () => {
  const ops = (...list: unknown[]) => ({ operations: list }) as unknown as RecordedDescription;
  const op = (id: string) => shop().operations.find((o) => o.id === id)!;

  test("a description that is not one, or an operation that is not an object, holds nothing", () => {
    expect(diffDescriptions({} as never, ops("x", 5), [])).toEqual(none);
    expect(diffDescriptions(ops(), ops({ id: null }), [null as never])).toEqual({
      ...none,
      added: [""],
      onlyGone: [""],
    });
    expect(diffDescriptions(ops(), ops(), null as never).onlyGone).toEqual([]);
    expect(mergedDescription(null as never, ops())).toEqual({ operations: [] });
  });

  test("of two operations with one id, the first is the one compared", () => {
    const other = { ...op(READ), method: "HEAD" };
    expect(diffDescriptions(ops(op(READ)), ops(other, op(READ)), []).changed).toEqual([READ]);
  });

  test("a Content-Type a y stops sending is null, never undefined", () => {
    const kept = changed(WRITE, (o) => (o.contentType = "application/vnd.shop+json"));
    expect(diffDescriptions(kept, shop(), []).media).toEqual([[WRITE, null, "Content-Type"]]);
  });

  test("a default is text, a boolean or a whole number; a header only text (keptLineRefused)", () => {
    const fresh = {
      headers: [
        ["X-A", 1],
        ["X-B", "2"],
      ],
      defaults: ["ab", [5, "x"], ["store", 42], ["on", true], ["half", 1.5], ["big", 2 ** 53]],
      more: 0,
    };
    expect(diffValues({}, fresh)).toEqual({
      values: [
        { table: "defaults", name: "store", was: null, value: 42 },
        { table: "defaults", name: "on", was: null, value: true },
        { table: "headers", name: "X-B", was: null, value: "2" },
      ],
    });
  });

  test("the file's token_header is refused as a kept header's name", () => {
    const fresh = { headers: [["X-Client", "web"]], defaults: [], more: 0 };
    expect(diffValues({ tokenHeader: "x-client" }, fresh)).toEqual({ refused: [["headers", 1]] });
  });

  test("a header's name matches the file's in ASCII case only, as HTTP's names do", () => {
    expect(diffValues({ headers: [["X-\u00df", "a"]] }, { headers: [["X-SS", "b"]] })).toEqual({
      values: [{ table: "headers", name: "X-SS", was: null, value: "b" }],
    });
  });

  test("a name twice: the file's first line, and the new recording's first value, hold", () => {
    const file = {
      headers: [
        ["X-A", "1"],
        ["x-a", "2"],
      ],
      defaults: [],
    };
    expect(diffValues(file, { headers: [["X-A", "2"]] })).toEqual({
      values: [{ table: "headers", name: "X-A", was: "1", value: "2" }],
    });
    expect(
      diffValues(
        {},
        {
          defaults: [
            ["a", "1"],
            ["a", "2"],
          ],
        },
      ),
    ).toEqual({
      values: [
        { table: "defaults", name: "a", was: null, value: "1" },
        { table: "defaults", name: "a", was: "1", value: "2" },
      ],
    });
  });

  test("a value change of the wrong shape is skipped, and one with no old value is new", () => {
    const values = [null, { table: "defaults", name: "a", value: 1 }];
    expect(diffText({ ...none, values } as never)).toBe(
      "1 value the site sent every time: a 1 (new)",
    );
  });

  test("an id that is not text is shown as an empty one", () => {
    expect(idList("still stale", [null as never, "get-a"])).toBe('still stale: "", get-a');
    expect(idList("still stale", null as never)).toBe("still stale: ");
    expect(diffText({ ...none, added: [null as never], media: [[null, null]] } as never)).toBe(
      '1 new, not kept: "" · "" no longer sends Accept',
    );
    expect(diffText({ ...none, media: [[null, "text/plain", "Content-Type"]] } as never)).toBe(
      '"" sends Content-Type text/plain',
    );
  });

  test(`exactly ${MAX_SHOWN_IDS} media types are all named, with nothing more to count`, () => {
    const media = Array.from({ length: MAX_SHOWN_IDS }, (_, i) => [`get-${i}`, null]);
    expect(diffText({ ...none, media } as never)).not.toContain("more");
  });

  test("a question, a narrowing and a relabel of no diff change nothing and never throw", () => {
    expect(replaceQuestion({ name: "shop", site: "shop.example", diff: null as never })).toBe(
      "shop was recorded again on shop.example: no operation changed. Replace what it saw? " +
        "Agents get no new operation.   y replace · n keep the old one",
    );
    const dropped = [null as never];
    expect(replaceQuestion({ name: "s", site: "s.example", diff: none, dropped })).toContain(
      'no longer labelled reads: ""',
    );
    expect(narrowedOnly([READ], null as never)).toEqual([READ]);
    expect(narrowedOnly(null as never, none)).toEqual([]);
    expect(droppedRelabels([READ], null as never)).toEqual([]);
    expect(droppedRelabels(null as never, { ...none, changed: [READ] })).toEqual([]);
    expect(narrowedReadOps(null as never, none)).toEqual([]);
  });

  test("a merge sorts its operations by code unit", () => {
    const cmp = comparatorOf<RecordedOperation>(
      () => mergedDescription(shop(), shop()),
      hasKey("kind"),
    );
    expectOrderSigns(
      cmp,
      [op(GQL), op(READ), op(WRITE)].sort((a, b) => (a.id < b.id ? -1 : 1)),
      op(READ),
    );
  });
});
