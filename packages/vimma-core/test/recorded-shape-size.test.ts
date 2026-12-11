// The bound on a recording's description: it stays within what readDescription accepts
// (MAX_DESCRIPTION_CHARS). Past it, the largest operations go first, until their text with 200
// characters for the rest fits; what is still too long is then cut from the end. Each operation
// left out counts as dropped, and a derived value whose source operation went is left out too.
import { describe, expect, test, vi } from "vitest";
import { RecordingShapes } from "../src/api/recorded-shape.ts";
import type { Observation } from "../src/api/recorded-shape.ts";
import {
  MAX_DESCRIPTION_CHARS,
  descriptionText,
  type RecordedDescription,
  type RecordedOperation,
} from "../src/api/recorded-description.ts";
import { expectOrderSigns, hasKey } from "./comparator.ts";

const SITE = "shop.example";
const DAY = "2026-12-03";

/** `n` in letters: a, b, …, z, ba, bb, … (a field name that holds digits may read as data). */
function letters(n: number) {
  let s = "";
  do {
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26);
  } while (n > 0);
  return s;
}

/**
 * A read at `/api/<word>` whose reply holds `fields` objects of seven fields each, the names
 * 60 characters long: about 43,600 characters of the description with 63 fields (the most a
 * shape keeps). `pad` characters more are spread over the inner names, at most 4 to a name.
 */
function big(word: string, fields: number, { pad = 0, site = SITE } = {}): Observation {
  const reply: Record<string, Record<string, number>> = {};
  let left = pad;
  for (let j = 0; j < fields; j++) {
    const inner: Record<string, number> = {};
    for (let i = 0; i < 7; i++) {
      const more = Math.min(4, left);
      left -= more;
      inner[`${word}_${letters(i)}`.padEnd(60 + more, "y")] = i;
    }
    reply[`${word}_${letters(j)}`.padEnd(60, "x")] = inner;
  }
  expect(left, "pad fits").toBe(0);
  return {
    method: "GET",
    url: `https://${site}/api/${word}`,
    pageHost: site,
    requestHeaders: [["Cookie", "s=abc"]],
    requestContentType: "",
    requestBody: null,
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify(reply),
    paymentSignal: false,
  };
}

/** The words of `count` operations, in id order: parta, partb, …. */
const words = (count: number) => Array.from({ length: count }, (_, k) => `part${letters(k)}`);

/** The characters the operations take in the description's text. */
const share = (d: RecordedDescription) =>
  descriptionText(d).length - descriptionText({ ...d, operations: [] }).length;

type Compare = (a: RecordedOperation, b: RecordedOperation) => number;

/**
 * Each sort of a list of a description's operations that `run` makes, with its comparator and
 * the list as sorted. (comparatorOf would take a sort of an empty list, whose items all pass.)
 */
function opSorts(run: () => unknown): { compare: Compare; list: RecordedOperation[] }[] {
  const sort = vi.spyOn(Array.prototype, "sort");
  try {
    run();
    return sort.mock.contexts.flatMap((c, i) => {
      const list = c as RecordedOperation[];
      const compare = sort.mock.calls[i]?.[0] as Compare | undefined;
      return list.length > 0 && list.every(hasKey("derived")) && compare ? [{ compare, list }] : [];
    });
  } finally {
    sort.mockRestore();
  }
}

/**
 * The least `n` for which `over` holds, `over` false below it and true from it on, found by
 * stepping from `guess`: two calls when the guess is right. Each call records a description of
 * 2 MiB; a binary search over 0 to 1,700 took fifteen of them, two seconds, and timed the test
 * out on a loaded machine.
 */
function least(guess: number, over: (n: number) => boolean) {
  let n = guess;
  while (n > 0 && over(n - 1)) n--;
  while (!over(n)) n++;
  expect(n, "false at 0").toBeGreaterThan(0);
  return n;
}

describe("a description past MAX_DESCRIPTION_CHARS", () => {
  // Reads of 63 fields and a last, smaller one come to a few hundred characters short of the
  // bound; `partm` grows by `pad`, and is the largest once it grows.
  const PADDED = "partm";
  const SHOP = { site: SITE, count: 46, last: 2 };
  // A site of 190 characters makes the rest of the text longer than the 200 set aside.
  const LONG = {
    site: `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.example`,
    count: 45,
    last: 43,
  };
  const record = (pad: number, { site, count, last } = SHOP) => {
    const shapes = new RecordingShapes({ site });
    words(count).forEach((word, k) => {
      const fields = k === count - 1 ? last : 63;
      shapes.observe(big(word, fields, { pad: word === PADDED ? pad : 0, site }));
    });
    return shapes.description(DAY);
  };
  /**
   * Where `pad` first drops an operation, as `least` needs it guessed: the description without
   * pad grown by what `pad` adds to the padded read alone, a recording of one read, until the
   * operations' share passes MAX_DESCRIPTION_CHARS - 198, where the first test below finds it
   * stops, or the whole text passes the bound. `least` then checks the guess on whole
   * recordings, and steps on from it when it is off.
   */
  const guess = (opts = SHOP) => {
    const alone = (pad: number) => {
      const shapes = new RecordingShapes({ site: opts.site });
      shapes.observe(big(PADDED, 63, { pad, site: opts.site }));
      return share(shapes.description(DAY));
    };
    const none = record(0, opts);
    const [ops, text, base] = [share(none), descriptionText(none).length, alone(0)];
    const over = (pad: number) => {
      const grown = alone(pad) - base;
      return ops + grown > MAX_DESCRIPTION_CHARS - 198 || text + grown > MAX_DESCRIPTION_CHARS;
    };
    let [lo, hi] = [0, 1700];
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (over(mid)) hi = mid;
      else lo = mid;
    }
    return hi;
  };

  test("keeps every operation while their text leaves 200 characters for the rest", () => {
    const at = least(guess(), (pad) => record(pad).dropped > 0);
    const whole = record(at - 1);
    expect(whole.dropped).toBe(0);
    expect(whole.operations).toHaveLength(46);
    expect(share(whole)).toBe(MAX_DESCRIPTION_CHARS - 198);
    // One character more: the largest goes, and nothing else.
    const cut = record(at);
    expect(cut.dropped).toBe(1);
    expect(cut.operations.map((o) => o.id)).toEqual(
      words(46)
        .filter((w) => w !== PADDED)
        .map((w) => `get-api-${w}`)
        .sort(),
    );
  });

  test("the largest go first, however many it takes", () => {
    const shapes = new RecordingShapes({ site: SITE });
    // Three larger reads among 60 go first, then the largest of the rest, and the 56 left fit.
    const larger = new Set(["partd", "partq", "partbh"]);
    for (const word of words(60)) {
      shapes.observe(big(word, larger.has(word) ? 63 : 50));
    }
    const d = shapes.description(DAY);
    expect(d.dropped).toBe(4);
    for (const w of larger) expect(d.operations.map((o) => o.id)).not.toContain(`get-api-${w}`);
    expect(descriptionText(d).length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
  });

  test("text still too long after that is cut from the end, to the character", () => {
    const at = least(guess(LONG), (pad) => record(pad, LONG).dropped > 0);
    const whole = record(at - 1, LONG);
    expect(whole.dropped).toBe(0);
    expect(descriptionText(whole).length).toBe(MAX_DESCRIPTION_CHARS);
    const cut = record(at, LONG);
    expect(cut.dropped).toBe(1);
    expect(cut.operations.map((o) => o.id)).toEqual(
      words(45)
        .map((w) => `get-api-${w}`)
        .sort()
        .slice(0, -1),
    );
    expect(descriptionText(cut).length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
  });

  test("the largest are found by a comparator that orders by size, largest first", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const word of words(3)) shapes.observe(big(word, word === "partb" ? 63 : 4));
    // The operations are sorted by id, then by size; the second list is left in its order.
    const { compare: bySize, list } = opSorts(() => shapes.description(DAY))[1]!;
    expect(list.map((o) => o.id)).toEqual(["get-api-partb", "get-api-parta", "get-api-partc"]);
    const [b, a, c] = list as [RecordedOperation, RecordedOperation, RecordedOperation];
    // By the sizes it measured, so on its own operations only: a tie is two of one size.
    const sign = (x: RecordedOperation, y: RecordedOperation) => Math.sign(bySize(x, y));
    expect([sign(b, a), sign(a, b), sign(b, c), sign(c, b)]).toEqual([-1, 1, -1, 1]);
    expect([sign(a, c), sign(c, a), sign(a, a)]).toEqual([0, 0, 0]);
  });
});

describe("a derived value whose source went past the bound", () => {
  const CARTS = [
    "3f2a9c1e-7b4d-4e8a-9c0d-1a2b3c4d5e6f",
    "8b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "c0ffee00-1111-4222-8333-444455556666",
  ];
  const STORE = "store-k204-helsinki";
  const FORM = "Fk7Qz2mXv9LpA1bC";
  const COOKIE = `shop_store=${STORE}; shop_form=${FORM}`;

  /** The basket's read, the largest operation: its reply holds the basket's id at `cartId`. */
  const cart = (id: string): Observation => {
    const o = big("cart", 63, { pad: 1000 });
    const reply = JSON.parse(o.replyBody as string) as Record<string, unknown>;
    return {
      ...o,
      url: "https://shop.example/api/cart",
      replyBody: JSON.stringify({ ...reply, cartId: id }),
    };
  };

  /** A line added to the basket `id`: the basket's id in the path and a header, cookies' values in the rest. */
  const line = (id: string, product: number): Observation => ({
    method: "POST",
    url: `https://shop.example/api/carts/${id}/lines?store=${STORE}`,
    pageHost: "shop.example",
    requestHeaders: [
      ["Cookie", COOKIE],
      ["X-Cart", id],
      ["X-Form", FORM],
    ],
    requestContentType: "application/json",
    requestBody: JSON.stringify({ product, quantity: 1, form_key: FORM }),
    status: 200,
    replyContentType: "application/json",
    replyBody: JSON.stringify({ count: product }),
    paymentSignal: false,
  });

  const LINES = "post-api-carts-p1-lines";
  const linesOf = (d: RecordedDescription) => d.operations.find((o) => o.id === LINES);
  const record = (fillers: number) => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const [i, id] of CARTS.entries()) {
      shapes.observe(cart(id));
      shapes.observe(line(id, i + 1));
    }
    for (const word of words(fillers)) shapes.observe(big(word, 63));
    return shapes.description(DAY);
  };

  test("is left out, and one from a cookie stays", () => {
    const within = linesOf(record(0));
    expect(within?.derived).toEqual([
      { header: "X-Cart", from: { operation: "get-api-cart", field: "cartId" } },
      { header: "X-Form", from: { cookie: "shop_form" } },
    ]);
    expect(within?.derivedParams).toEqual([
      { in: "path", name: "p1", from: { operation: "get-api-cart", field: "cartId" } },
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ]);
    const past = record(45);
    expect(past.dropped).toBe(1);
    expect(past.operations.map((o) => o.id)).not.toContain("get-api-cart");
    expect(linesOf(past)?.derived).toEqual([{ header: "X-Form", from: { cookie: "shop_form" } }]);
    expect(linesOf(past)?.derivedParams).toEqual([
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ]);
  });
});

describe("the operations of a description", () => {
  test("are in id order, by a comparator that answers every pair", () => {
    const shapes = new RecordingShapes({ site: SITE });
    for (const w of ["partc", "parta", "partb"]) shapes.observe(big(w, 1));
    expect(shapes.description(DAY).operations.map((o) => o.id)).toEqual([
      "get-api-parta",
      "get-api-partb",
      "get-api-partc",
    ]);
    const cmp = opSorts(() => shapes.description(DAY))[0]!.compare;
    const ids = ["get-api-a", "get-api-b", "get-api-c"].map((id) => ({ id }) as RecordedOperation);
    expectOrderSigns(cmp, ids, ids[0]!);
  });
});
