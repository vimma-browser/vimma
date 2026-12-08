// A service's pages in one file (docs/specs/agent-export.md, Delivery 4, behaviours 19 to 24,
// decision 18): `save_as` follows the service's own `Link: <…>; rel="next"` (RFC 8288) only to an
// https address under the service's base, within 20 pages, 50 MiB and 5 minutes; a failed page
// saves nothing; the pages join into one `.csv` under the first page's columns, or one `.json`.
import { describe, expect, test } from "vitest";
import {
  MAX_FOLLOW_MS,
  MAX_PAGES,
  MAX_PAGES_BYTES,
  MAX_PAGES_VALUES,
  followPages,
  nextPage,
  nextTarget,
  pageFailure,
  pageRequest,
  remainText,
} from "../src/api/api-pages.ts";
import { ApiReplyError, joinSave, savePage } from "../src/api/api-reply.mjs";
import { callSave, savedLine } from "../src/api/api-agent.ts";
import { questionLine } from "../src/agent/agent-prompt.ts";
import { saveWhat } from "../src/agent/agent-save.ts";

const BASE = "https://shop.example/api";
const FIRST = `${BASE}/orders?status=open`;
const next = (url: string) => `<${url}>; rel="next"`;

describe("the Link header (RFC 8288)", () => {
  test("the first rel=next target is read among other links", () => {
    expect(nextTarget(next("https://a.example/2"))).toBe("https://a.example/2");
    expect(
      nextTarget(
        '<https://a.example/1>; rel="prev", <https://a.example/9>; rel=last, ' +
          '<https://a.example/2>; rel="next", <https://a.example/3>; rel="next"',
      ),
    ).toBe("https://a.example/2");
    expect(nextTarget("<https://a.example/2>; REL=NEXT")).toBe("https://a.example/2");
    expect(nextTarget('<https://a.example/2>; rel="prefetch next"')).toBe("https://a.example/2");
    expect(nextTarget('<https://a.example/2>; rel="prev"')).toBe("");
    expect(nextTarget("")).toBe("");
  });

  test("a comma inside a target or a quoted value does not split a link", () => {
    expect(nextTarget(`<https://a.example/x?ids=1,2>; rel="next"`)).toBe(
      "https://a.example/x?ids=1,2",
    );
    expect(nextTarget(`<https://a.example/2>; title="a, b; rel=prev"; rel="next"`)).toBe(
      "https://a.example/2",
    );
    expect(nextTarget(`<https://a.example/1>; title="x, <https://evil.example/>; rel=next"`)).toBe(
      "",
    );
  });

  test("only a link's first rel counts, and a link with an anchor is about another context", () => {
    expect(nextTarget('<https://a.example/2>; rel="prev"; rel="next"')).toBe("");
    expect(nextTarget('<https://a.example/2>; anchor="#x"; rel="next"')).toBe("");
  });
});

describe("which next target is followed (behaviour 19)", () => {
  const page = (link: string, at = FIRST) => nextPage(link, at, BASE, null);

  test("a next target under base is followed, resolved against the page that named it", () => {
    expect(page(next(`${BASE}/orders?page=2`))).toEqual({ url: `${BASE}/orders?page=2` });
    expect(page(next("orders?page=2"))).toEqual({ url: `${BASE}/orders?page=2` });
    expect(page(next("/api/orders?page=2#top"))).toEqual({ url: `${BASE}/orders?page=2` });
    expect(page(next(BASE))).toEqual({ url: BASE });
  });

  test("a next target on another origin, outside base's path or not https is not followed", () => {
    for (const target of [
      "https://evil.example/api/orders?page=2",
      "https://shop.example:8443/api/orders?page=2",
      "http://shop.example/api/orders?page=2",
      "https://shop.example/apix/orders",
      "https://shop.example/other/orders",
      "/api/../other/orders",
      "/api/%2e%2e/other",
      "//evil.example/api/orders",
      "https://user:pass@shop.example/api/orders",
      "javascript:alert(1)",
      "data:application/json,[]",
      `${BASE}/${"x".repeat(2100)}`,
    ]) {
      expect(page(next(target)), target).toEqual({ stop: "outside" });
    }
  });

  test("a page without a next target ends the following", () => {
    expect(page("")).toEqual({ end: true });
    expect(page('<https://shop.example/api/orders?page=1>; rel="prev"')).toEqual({ end: true });
  });

  test("a token in the query is never carried over from the service's link", () => {
    expect(nextPage(next(`${BASE}/orders?page=2&key=[token]&x=1`), FIRST, BASE, "key")).toEqual({
      url: `${BASE}/orders?page=2&x=1`,
    });
  });
});

describe("a next page's request (behaviour 20)", () => {
  const first = Object.freeze({
    service: "shop",
    operation: "listOrders",
    method: "GET",
    url: `${FIRST}&key=[token]`,
    read: true,
    contentType: null,
    body: null,
    headers: [["X-Tenant", "7"]] as const,
  });

  test("it is the first request's, with the next address, frozen", () => {
    const r = pageRequest(first, `${BASE}/orders?page=2`, null);
    expect(r).toEqual({ ...first, url: `${BASE}/orders?page=2` });
    expect(Object.isFrozen(r)).toBe(true);
  });

  test("a query token gets its place again, so that the host fills it", () => {
    expect(pageRequest(first, `${BASE}/orders?page=2`, "key").url).toBe(
      `${BASE}/orders?page=2&key=[token]`,
    );
    expect(pageRequest(first, `${BASE}/orders`, "key").url).toBe(`${BASE}/orders?key=[token]`);
  });
});

/** A service of `n` pages of two orders each, page `i` naming page `i + 1`. */
function shop(
  n: number,
  over: (i: number) => Partial<{ link: string; bytes: number; values: number }> = () => ({}),
) {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const i = Number(new URL(url).searchParams.get("page"));
    if (!(i >= 2 && i <= n)) throw new Error(`no page ${url}`);
    return {
      page: [`order ${2 * i - 1}`, `order ${2 * i}`],
      bytes: 100,
      link: i < n ? next(`${BASE}/orders?page=${i + 1}`) : "",
      ...over(i),
    };
  };
  return { asked, fetch };
}
const firstPage = (link = next(`${BASE}/orders?page=2`)) => ({
  url: FIRST,
  page: ["order 1", "order 2"],
  bytes: 100,
  link,
});

describe("following (behaviours 19 to 22)", () => {
  test("a next target under base is followed to the last page", async () => {
    const { asked, fetch } = shop(3);
    const got = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => 0,
      fetch,
    });
    expect(asked).toEqual([`${BASE}/orders?page=2`, `${BASE}/orders?page=3`]);
    expect(got.pages.flat()).toEqual([1, 2, 3, 4, 5, 6].map((i) => `order ${i}`));
    expect(got.stop).toBeNull();
  });

  test("following stops at 20 pages, 50 MiB and 5 minutes and says why", async () => {
    const endless = shop(1000);
    const many = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => 0,
      fetch: endless.fetch,
    });
    expect(MAX_PAGES).toBe(20);
    expect(many.pages).toHaveLength(20);
    expect(endless.asked).toHaveLength(19);
    expect(many.stop).toBe("pages");
    expect(remainText("pages")).toBe("more remain (20 pages)");

    // The page that would pass 50 MiB is requested, then not kept.
    expect(MAX_PAGES_BYTES).toBe(50 * 1024 * 1024);
    const big = shop(1000, () => ({ bytes: 5 * 1024 * 1024 }));
    const heavy = await followPages(
      { ...firstPage(), bytes: 5 * 1024 * 1024 },
      { base: BASE, tokenQuery: null, startedAt: 0, now: () => 0, fetch: big.fetch },
    );
    expect(heavy.pages).toHaveLength(10);
    expect(big.asked).toHaveLength(10);
    expect(heavy.stop).toBe("bytes");
    expect(remainText("bytes")).toBe("more remain (50 MiB)");

    // After 5 minutes no page is requested, and one that arrives later is not kept.
    expect(MAX_FOLLOW_MS).toBe(5 * 60_000);
    let clock = 0;
    const slow = shop(1000);
    const late = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => clock,
      fetch: async (url) => {
        clock += 2 * 60_000;
        return slow.fetch(url);
      },
    });
    expect(slow.asked).toHaveLength(3);
    expect(late.pages).toHaveLength(3);
    expect(late.stop).toBe("time");
    expect(remainText("time")).toBe("more remain (5 minutes)");
    clock = MAX_FOLLOW_MS;
    const none = shop(3);
    const gone = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => clock,
      fetch: none.fetch,
    });
    expect(none.asked).toEqual([]);
    expect(gone).toEqual({ pages: [firstPage().page], stop: "time" });
  });

  test("a target outside base ends the following, with the pages read and why", async () => {
    const { asked, fetch } = shop(3, (i) =>
      i === 2 ? { link: next("https://evil.example/api/orders?page=3") } : {},
    );
    const got = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => 0,
      fetch,
    });
    expect(asked).toEqual([`${BASE}/orders?page=2`]);
    expect(got.pages).toHaveLength(2);
    expect(got.stop).toBe("outside");
    expect(remainText("outside")).toBe("more remain (the next page is outside the service's base)");
  });

  test("a page named again ends the following, so that a loop of links reads no page twice", async () => {
    const { asked, fetch } = shop(3, (i) => (i === 3 ? { link: next(FIRST) } : {}));
    const got = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => 0,
      fetch,
    });
    expect(asked).toHaveLength(2);
    expect(got.pages).toHaveLength(3);
    expect(got.stop).toBe("again");
    expect(remainText("again")).toBe("more may remain (the next page is one already read)");
    // With the token's place in the address of the first page, and the fragment left out.
    const tokened = await followPages(
      { ...firstPage(next(`${FIRST}#again`)), url: `${FIRST}&key=[token]` },
      { base: BASE, tokenQuery: "key", startedAt: 0, now: () => 0, fetch },
    );
    expect(tokened.stop).toBe("again");
  });

  test("a failed page saves nothing: the following ends with its error", async () => {
    const { fetch } = shop(3, (i) => {
      if (i === 3) throw new Error("page 3 failed: 500");
      return {};
    });
    await expect(
      followPages(firstPage(), { base: BASE, tokenQuery: null, startedAt: 0, now: () => 0, fetch }),
    ).rejects.toThrow("page 3 failed: 500");
  });
});

describe("the pages in one file (behaviour 24)", () => {
  const page = (rows: unknown, over: Partial<Parameters<typeof savePage>[0]> = {}) =>
    savePage({
      status: 200,
      contentType: "application/json",
      text: JSON.stringify(rows),
      name: "orders.csv",
      ...over,
    });
  const at = { method: "GET", url: FIRST, status: 200 };

  test("pages join into one csv under the first page's columns, and into one json array", () => {
    const one = [
      { id: 1, total: 5 },
      { id: 2, total: 7 },
    ];
    const two = [{ total: 9, id: 3, extra: "x" }];
    const csv = joinSave([page(one), page(two)], { ...at, name: "orders.csv" });
    expect(csv.file.text).toBe('"id","total"\r\n1,5\r\n2,7\r\n3,9\r\n');
    expect(csv.file.rows).toBe(3);
    expect(csv.columns).toEqual(["id", "total"]);
    expect(csv.header).toBe(`GET ${FIRST} → 200 application/json, 71 characters in 2 pages`);

    const json = joinSave([page(one, { name: "o.json" }), page(two, { name: "o.json" })], {
      ...at,
      name: "o.json",
    });
    expect(JSON.parse(json.file.text)).toEqual([...one, ...two]);
    expect(json.file.rows).toBe(3);

    const objects = joinSave([page({ n: 1 }, { name: "o.json" }), page([2], { name: "o.json" })], {
      ...at,
      name: "o.json",
    });
    expect(JSON.parse(objects.file.text)).toEqual([{ n: 1 }, [2]]);
    expect(objects.file.rows).toBeNull();
  });

  test("one page is written as Delivery 3 wrote it", () => {
    const single = joinSave([page({ n: 1 }, { name: "o.json" })], { ...at, name: "o.json" });
    expect(JSON.parse(single.file.text)).toEqual({ n: 1 });
    expect(single.header).toBe(`GET ${FIRST} → 200 application/json, 7 characters`);
  });

  test("a csv page that is no list of objects fails, and empty pages save nothing", () => {
    expect(() => page({ n: 1 })).toThrow(ApiReplyError);
    expect(() => page([1, 2])).toThrow(/list of objects/);
    // A last page may be empty; all of them may not.
    const joined = joinSave([page([{ id: 1 }]), page([])], { ...at, name: "orders.csv" });
    expect(joined.file.rows).toBe(1);
    expect(() => joinSave([page([]), page([])], { ...at, name: "orders.csv" })).toThrow(
      /nothing to save/,
    );
  });

  test("every page is scrubbed of the token, and the joined file is checked for it", () => {
    const token = "ghp_Secret0Token1";
    const joined = joinSave(
      [
        page([{ id: 1, note: "fine" }], { token }),
        page([{ id: 2, note: `echo ${token}` }], { token }),
      ],
      { ...at, name: "orders.csv", token },
    );
    expect(joined.file.text).not.toContain(token);
    expect(joined.file.text).toContain("[token]");
  });
});

describe("a read's page with save_as (behaviour 20)", () => {
  test("a 2xx page comes back as its value and its Link, scrubbed of the token", () => {
    const request = Object.freeze({
      service: "shop",
      operation: "listOrders",
      method: "GET",
      url: FIRST,
      read: true,
      contentType: null,
      body: null,
    });
    const got = callSave(
      request,
      {
        kind: "reply",
        status: 200,
        contentType: "application/json",
        bytes: new TextEncoder().encode('[{"id":1}]'),
        link: next(`${BASE}/orders?page=2&t=tok123`),
      },
      { saveAs: "orders.csv", token: "tok123" },
    );
    expect(got.page?.link).toBe(next(`${BASE}/orders?page=2&t=[token]`));
    expect(got.page?.bytes).toBe(10);
    expect(got.page?.page.value).toEqual([{ id: 1 }]);
  });
});

describe("what the model and the user are told (behaviour 23)", () => {
  test("the result line names the pages and why the following stopped", () => {
    expect(
      savedLine({
        name: "orders.csv",
        rows: 4800,
        lines: 4801,
        bytes: 2_100_000,
        dir: "~/Downloads/vimma-agent",
        columns: null,
        pages: 20,
        remain: remainText("pages"),
      }),
    ).toBe(
      "saved 4,800 rows from 20 pages to orders.csv (2.1 MB) in ~/Downloads/vimma-agent; " +
        "more remain (20 pages)",
    );
    expect(
      savedLine({
        name: "orders.csv",
        rows: 6,
        lines: 7,
        bytes: 100,
        dir: "~/x",
        columns: ["id"],
        pages: 3,
        remain: "",
      }),
    ).toBe("saved 6 rows from 3 pages to orders.csv (100 B) in ~/x; columns: id");
  });

  test("the question names the pages and why the following stopped", () => {
    const page = savePage({
      status: 200,
      contentType: "application/json",
      text: '[{"id":1}]',
      name: "orders.csv",
    });
    const { file } = joinSave([page, page], {
      method: "GET",
      url: FIRST,
      status: 200,
      name: "orders.csv",
    });
    const line = questionLine(
      {
        tool: "vimma_save",
        label: { client: "claude-code" },
        what: {
          ...saveWhat(file, { name: "orders.csv", dir: "~/Downloads/vimma-agent" }),
          service: "shop",
          pages: 2,
          remain: remainText("pages"),
        },
      },
      { grantMinutes: 0 },
    );
    expect(line.parts.map((p) => p.text).join("")).toBe(
      '▲ claude-code wants to save an API reply: shop → "orders.csv" text/csv (.csv) ' +
        `${file.bytes} B, 2 rows from 2 pages, more remain (20 pages), to ~/Downloads/vimma-agent`,
    );
  });
});

describe("the review of Delivery 4", () => {
  const page = (link: string, at = FIRST) => nextPage(link, at, BASE, null);

  test("a target whose path a server could read as outside base is not followed", () => {
    for (const target of [
      "/api/..%2fother",
      "/api/..%2Fother",
      "/api/..;/other",
      "/api/x/..;foo/../../other",
      "/api/%252e%252e/other",
      "/api/x%5c..%5cother",
      "/api/x/%2e%2e%3bother",
    ]) {
      expect(page(next(target)), target).toEqual({ stop: "outside" });
    }
    expect(page(next("/api/orders;v=2?page=2"))).toEqual({ url: `${BASE}/orders;v=2?page=2` });
  });

  test("following stops before the pages' values pass the cap, as for bytes", async () => {
    const { asked, fetch } = shop(1000, () => ({ values: 3_000_000 }));
    const got = await followPages(
      { ...firstPage(), values: 3_000_000 },
      { base: BASE, tokenQuery: null, startedAt: 0, now: () => 0, fetch },
    );
    expect(MAX_PAGES_VALUES).toBe(10_000_000);
    expect(got.pages).toHaveLength(3);
    expect(asked).toHaveLength(3);
    expect(got.stop).toBe("values");
    expect(remainText("values")).toBe("more remain (10,000,000 values)");
  });

  test("a Link header that cannot be read whole says that more may remain", () => {
    const long = `<${BASE}/a>; rel="prev", `.repeat(1000) + next(`${BASE}/orders?page=2`);
    expect(page(long)).toEqual({ stop: "unread" });
    expect(page(`garbage, ${next(`${BASE}/orders?page=2`)}`)).toEqual({ stop: "unread" });
    expect(remainText("unread")).toBe("more may remain (the Link header could not be read whole)");
  });

  test("an empty query is dropped, so a query token gets a place of its own", () => {
    expect(page(next(`${BASE}/orders?`))).toEqual({ url: `${BASE}/orders` });
    expect(nextPage(next(`${BASE}/orders?`), FIRST, BASE, "key")).toEqual({
      url: `${BASE}/orders`,
    });
  });

  test("a failed page is said in Vimma's words, without pointing at a body it lacks", () => {
    expect(pageFailure(302, "")).toBe("it answered a redirect (302), which Vimma does not follow");
    expect(pageFailure(404, "the service refused the arguments (404): its reply says why")).toBe(
      "the service refused it (404)",
    );
    expect(pageFailure(500, "the service failed (500): try again later")).toBe(
      "the service failed (500): try again later",
    );
    expect(pageFailure(429, "the service asks to wait 30 s before the next call (429)")).toBe(
      "the service asks to wait 30 s before the next call (429)",
    );
  });
});

// The edges of the Link header and of following (RFC 8288 section 3; docs/specs/agent-export.md
// behaviours 19 to 22): white space where the grammar allows it, a link the reading stops at, the
// bounds of a header and a target, and the clock and the counts at their limits.
describe("the edges of the Link header", () => {
  const T = "https://a.example/2";

  test("white space may surround each ; and =", () => {
    expect(nextTarget(`<${T}> ; rel=next`)).toBe(T);
    expect(nextTarget(`<${T}>;rel = "next"`)).toBe(T);
  });

  test("a parameter without a value is passed over", () => {
    expect(nextTarget(`<${T}>; foo; rel=next`)).toBe(T);
  });

  test("a quoted value's backslash takes the next character as it is", () => {
    expect(nextTarget(`<${T}>; rel="\\next"`)).toBe(T);
  });

  test("a parameter without a name ends the reading", () => {
    expect(nextTarget(`<${T}>; ;rel=next`)).toBe("");
    expect(nextTarget(`<${T}>; "q"rel=next`)).toBe("");
    expect(nextPage(`<${BASE}/1>; ;rel=prev`, FIRST, BASE, null)).toEqual({ stop: "unread" });
  });

  test("a parameter name after another character ends the reading, and the link is not read", () => {
    expect(nextTarget(`<${T}>; rel=next; @x`)).toBe("");
  });

  test("a target without its > ends the reading, also after a leading comma", () => {
    expect(nextTarget(`,<${T}`)).toBe("");
    expect(nextPage(`,<${T}`, FIRST, BASE, null)).toEqual({ stop: "unread" });
  });

  test("an unclosed quote ends the reading, and the link is not read", () => {
    expect(nextTarget(`<${T}>; rel="next`)).toBe("");
    expect(nextPage(`<${T}>; rel="next`, FIRST, BASE, null)).toEqual({ stop: "unread" });
  });

  test("a link not followed by a comma is the last one read", () => {
    expect(nextTarget(`<${T}>; rel=prev <https://a.example/3>; rel=next`)).toBe("");
    expect(nextTarget(`<${T}>; rel=next <https://a.example/3>`)).toBe(T);
  });

  test("a header that ends in a comma was read whole", () => {
    expect(nextPage(`<${BASE}/1>; rel=prev,`, FIRST, BASE, null)).toEqual({ end: true });
  });

  test("a header longer than 16,384 characters is read up to there, and said to be cut", () => {
    const head = `<${BASE}/1>; rel=prev`;
    expect(nextPage(head.padEnd(16_384, ","), FIRST, BASE, null)).toEqual({ end: true });
    expect(nextPage(head.padEnd(16_385, ","), FIRST, BASE, null)).toEqual({ stop: "unread" });
  });
});

describe("the edges of which next target is followed", () => {
  const follow = (target: string, page = FIRST, base = BASE, tokenQuery: string | null = null) =>
    nextPage(next(target), page, base, tokenQuery);

  test("a target of exactly 2048 characters is followed; the bound is the target as written", () => {
    const at = (n: number) => `${BASE}/orders?q=${"a".repeat(n - BASE.length - 10)}`;
    expect(at(2048)).toHaveLength(2048);
    expect(follow(at(2048))).toEqual({ url: at(2048) });
    expect(follow(`${BASE}/orders#${"a".repeat(2100)}`)).toEqual({ stop: "outside" });
  });

  test("a target that resolves past 2048 characters is not followed", () => {
    const page = `${BASE}/${"a".repeat(2100)}/x`;
    expect(follow("y", page)).toEqual({ stop: "outside" });
    const exact = `${BASE}/${"a".repeat(2048 - BASE.length - 3)}/x`;
    const url = `${exact.slice(0, -1)}y`;
    expect(url).toHaveLength(2048);
    expect(follow("y", exact)).toEqual({ url });
  });

  test("a target the URL parser cannot read is not followed", () => {
    expect(follow("https://[bad/2")).toEqual({ stop: "outside" });
  });

  test("a base that is not an address, or not https, follows nothing", () => {
    expect(follow(`${BASE}/2`, FIRST, "not an address")).toEqual({ stop: "outside" });
    const plain = "http://shop.example/api";
    expect(follow(`${plain}/2`, `${plain}/1`, plain)).toEqual({ stop: "outside" });
  });

  test("a base written with a slash at its end holds the targets under it", () => {
    expect(follow(`${BASE}/2`, FIRST, `${BASE}/`)).toEqual({ url: `${BASE}/2` });
  });

  test("a relative target is checked as the parser resolved it", () => {
    expect(follow("y", `${BASE}/a%2fb/x`)).toEqual({ stop: "outside" });
  });

  test("only a segment of dots alone, before any ;, steps out", () => {
    expect(follow(`${BASE}/a./2`)).toEqual({ url: `${BASE}/a./2` });
    expect(follow(`${BASE}/.well-known/2`)).toEqual({ url: `${BASE}/.well-known/2` });
    expect(follow(`${BASE}/..x/2`)).toEqual({ url: `${BASE}/..x/2` });
    expect(follow(`${BASE}/.../2`)).toEqual({ stop: "outside" });
  });

  test("the token's parameter is matched with + read as a space, and its ? goes with it", () => {
    expect(follow(`${BASE}/p?access+token=abc&page=2`, FIRST, BASE, "access token")).toEqual({
      url: `${BASE}/p?page=2`,
    });
    expect(follow(`${BASE}/p?key=abc`, FIRST, BASE, "key")).toEqual({ url: `${BASE}/p` });
  });
});

describe("the edges of a page's failure", () => {
  test("each status is said by its class, each end included", () => {
    expect(pageFailure(200, "")).toBe("the service replied 200");
    expect(pageFailure(300, "")).toBe("it answered a redirect (300), which Vimma does not follow");
    expect(pageFailure(400, "")).toBe("the service refused it (400)");
    expect(pageFailure(401, "the token was refused")).toBe("the token was refused");
    expect(pageFailure(500, "")).toBe("the service replied 500");
  });
});

describe("the edges of following", () => {
  test("the clock counts from the start, and a page that arrives at the limit is kept", async () => {
    const { fetch } = shop(2);
    const asked: number[] = [];
    const got = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: MAX_FOLLOW_MS,
      now: () => MAX_FOLLOW_MS,
      fetch: (url, n) => {
        asked.push(n);
        return fetch(url);
      },
    });
    expect(asked).toEqual([2]);
    expect(got).toMatchObject({ stop: null });
    const times = [0, MAX_FOLLOW_MS];
    const atLimit = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => times.shift() ?? MAX_FOLLOW_MS,
      fetch: shop(2).fetch,
    });
    expect(atLimit.pages).toHaveLength(2);
    expect(atLimit.stop).toBeNull();
  });

  test("pages of exactly 10,000,000 values together are kept", async () => {
    const got = await followPages(
      { ...firstPage(), values: MAX_PAGES_VALUES - 5 },
      {
        base: BASE,
        tokenQuery: null,
        startedAt: 0,
        now: () => 0,
        fetch: shop(2, () => ({ values: 5 })).fetch,
      },
    );
    expect(got.pages).toHaveLength(2);
    expect(got.stop).toBeNull();
  });

  test("a page named again after another page ends the following", async () => {
    const loop = shop(3, (i) => (i === 3 ? { link: next(`${BASE}/orders?page=2`) } : {}));
    const got = await followPages(firstPage(), {
      base: BASE,
      tokenQuery: null,
      startedAt: 0,
      now: () => 0,
      fetch: loop.fetch,
    });
    expect(got.pages).toHaveLength(3);
    expect(got.stop).toBe("again");
  });
});
