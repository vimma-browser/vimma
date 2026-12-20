// What a recording did not cover (docs/specs/recorded-apis.md behaviour 69, decision 47): the
// script requests to the site's own hosts whose replies were pages (HTML or React Server
// Components), and those to another company's host with a JSON reply, counted for each host, of
// which the three with the most requests are named. Counts and host names only: no address,
// header or body of such a request is held.
import { describe, expect, test, vi } from "vitest";
import {
  HOST_COLUMNS,
  MAX_COUNTED_HOSTS,
  Uncovered,
  isHostName,
  isPageData,
  isSearchAddress,
  notCoveredText,
} from "../src/api/recorded-uncovered.ts";

describe("page data", () => {
  test("HTML and React Server Components are page data, parameters and case aside", () => {
    expect(isPageData("text/html")).toBe(true);
    expect(isPageData("text/html; charset=utf-8")).toBe(true);
    expect(isPageData("TEXT/X-Component")).toBe(true);
    expect(isPageData("text/x-component;charset=utf-8")).toBe(true);
  });

  test("JSON, text, XML, an image and no type are not", () => {
    for (const type of [
      "application/json",
      "application/vnd.shop+json",
      "text/plain",
      "application/xhtml+xml",
      "text/xml",
      "image/png",
      "",
      "text/htmlx",
    ]) {
      expect(isPageData(type), type).toBe(false);
    }
  });
});

describe("host names", () => {
  test("the characters of a host name, lower case, as Firefox's asciiHost gives it", () => {
    for (const host of [
      "a81f-dsn.search.example",
      "eucs11.ksearchnet.com",
      "xn--kauppa-wxa.example",
      "localhost",
      "10.0.0.1",
    ]) {
      expect(isHostName(host), host).toBe(true);
    }
  });

  test("anything else is no host name to show", () => {
    for (const host of [
      "",
      "Search.example",
      "a b.example",
      "::1",
      "a_b.example",
      "-a.example",
      "a-.example",
      "a..example",
      ".example",
      "example.",
      "a‮b.example",
      "ignore<all>.example",
      `${"a".repeat(64)}.example`,
      `${"a.".repeat(127)}ab`,
    ]) {
      expect(isHostName(host), JSON.stringify(host)).toBe(false);
    }
  });
});

describe("the counter", () => {
  test("nothing counted is nothing to say", () => {
    const u = new Uncovered();
    expect(u.summary()).toBeNull();
    expect(notCoveredText(u.summary())).toBe("");
    expect(notCoveredText(undefined)).toBe("");
  });

  test("counts page data and each host's requests", () => {
    const u = new Uncovered();
    u.pageData();
    u.pageData();
    u.otherHost("a81f-dsn.search.example");
    u.otherHost("a81f-dsn.search.example");
    u.otherHost("cdn.other.example");
    expect(u.summary()).toEqual({
      pageData: 2,
      hosts: { "a81f-dsn.search.example": 2, "cdn.other.example": 1 },
      elsewhere: 0,
    });
  });

  test("names the three hosts with the most requests, ties by name, and sums the rest", () => {
    const u = new Uncovered();
    const times = {
      "d.example": 1,
      "c.example": 1,
      "b.example": 4,
      "a.example": 2,
      "e.example": 3,
    };
    for (const [host, n] of Object.entries(times)) {
      for (let i = 0; i < n; i++) u.otherHost(host);
    }
    expect(u.summary()).toEqual({
      pageData: 0,
      hosts: { "b.example": 4, "e.example": 3, "a.example": 2 },
      elsewhere: 2,
    });
  });

  // Gigantti's recording, anonymised: a chat, a live video and a feature-flag service were the
  // busiest, and the search on Algolia was counted among the rest.
  test("names the hosts a search went to before busier ones", () => {
    const u = new Uncovered();
    const times: [string, number, boolean][] = [
      ["chat.vendor.example", 10, false],
      ["live.video.example", 10, false],
      ["flags.example", 6, false],
      ["a81f-dsn.search.example", 3, true],
      ["k1.klevu.example", 1, true],
      ["cdn.example", 2, false],
    ];
    for (const [host, n, search] of times) {
      for (let i = 0; i < n; i++) u.otherHost(host, search && i === n - 1);
    }
    expect(u.summary()).toEqual({
      pageData: 0,
      hosts: { "a81f-dsn.search.example": 3, "k1.klevu.example": 1, "chat.vendor.example": 10 },
      elsewhere: 18,
    });
    // The line still lists the named hosts by their requests.
    expect(notCoveredText(u.summary())).toBe(
      "10 requests went to chat.vendor.example, 3 to a81f-dsn.search.example, 1 to " +
        "k1.klevu.example and 18 elsewhere, which a recording does not cover",
    );
  });

  test("a search is asked of an address only while its answer counts, and clear forgets it", () => {
    const u = new Uncovered();
    expect(u.wantsSearch("a.example")).toBe(true);
    u.otherHost("a.example", true);
    expect(u.wantsSearch("a.example")).toBe(false);
    expect(u.wantsSearch("Not A Host")).toBe(false);
    for (let i = 0; i < 3; i++) u.otherHost("b.example");
    for (let i = 0; i < 2; i++) u.otherHost("c.example");
    u.otherHost("d.example");
    expect(Object.keys(u.summary()?.hosts ?? {})).toEqual(["b.example", "c.example", "a.example"]);
    u.clear();
    for (let i = 0; i < 2; i++) u.otherHost("b.example");
    u.otherHost("a.example");
    u.otherHost("c.example");
    u.otherHost("d.example");
    // Without its search, a.example ranks by its requests again.
    expect(u.summary()?.hosts).toEqual({ "b.example": 2, "a.example": 1, "c.example": 1 });
    expect(u.summary()?.elsewhere).toBe(1);
  });

  test("past the cap a host's address is not read, and an invalid one never", () => {
    const u = new Uncovered();
    for (let i = 0; i < MAX_COUNTED_HOSTS; i++) u.otherHost(`h${i}.example`);
    expect(u.wantsSearch("late.example")).toBe(false);
    expect(u.wantsSearch("h3.example")).toBe(true);
    u.otherHost("late.example", true);
    expect(u.summary()?.hosts).toEqual({ "h0.example": 1, "h1.example": 1, "h10.example": 1 });
  });

  test("a host outside a host name's characters is counted, never named", () => {
    const u = new Uncovered();
    u.otherHost("::1");
    u.otherHost("Ignore Me.example");
    u.otherHost("good.example");
    expect(u.summary()).toEqual({ pageData: 0, hosts: { "good.example": 1 }, elsewhere: 2 });
  });

  test("past MAX_COUNTED_HOSTS hosts a new one is counted without its name", () => {
    const u = new Uncovered();
    for (let i = 0; i < MAX_COUNTED_HOSTS; i++) u.otherHost(`h${i}.example`);
    u.otherHost("late.example");
    u.otherHost("late.example");
    u.otherHost("h0.example");
    const s = u.summary();
    expect(Object.keys(s?.hosts ?? {})).not.toContain("late.example");
    expect(s?.hosts["h0.example"]).toBe(2);
    expect(s?.elsewhere).toBe(MAX_COUNTED_HOSTS - 3 + 2);
  });

  test("clear forgets every count", () => {
    const u = new Uncovered();
    u.pageData();
    u.otherHost("a.example");
    u.clear();
    expect(u.summary()).toBeNull();
  });
});

describe("a search's address", () => {
  test.each([
    "https://a81f-dsn.search.example/1/indexes/*/queries?x-algolia-agent=js",
    "https://eucs11.ksearchnet.example/cs/v2/search",
    "https://api.example/v1/autocomplete?lang=fi",
    "https://api.example/suggestions",
    "https://api.example/products?q=oat",
    "https://api.example/products?searchTerm=oat&page=1",
    "https://api.example/catalog/product-search/oat",
  ])("%s is a search's", (url) => {
    expect(isSearchAddress(url)).toBe(true);
  });

  test.each([
    "https://chat.vendor.example/api/v1/conversations/42/messages",
    "https://live.video.example/live-shopping/shows/7?lang=fi",
    // A feature-flag service's key is `k`, one of behaviour 57's short names.
    "https://flags.example/v1/initialize?k=client-x&st=js",
    "https://cdn.example/assets/researcher.json",
    "https://api.example/products?s=1",
    "not an address",
  ])("%s is not", (url) => {
    expect(isSearchAddress(url)).toBe(false);
  });
});

describe("the line", () => {
  test("the spec's example", () => {
    expect(
      notCoveredText({ pageData: 7, hosts: { "a81f-dsn.search.example": 9 }, elsewhere: 0 }),
    ).toBe(
      "7 replies were page data, not JSON · 9 requests went to a81f-dsn.search.example, which a " +
        "recording does not cover",
    );
  });

  test("one of each, in the singular", () => {
    expect(notCoveredText({ pageData: 1, hosts: {}, elsewhere: 0 })).toBe(
      "1 reply was page data, not JSON",
    );
    expect(notCoveredText({ pageData: 0, hosts: { "a.example": 1 }, elsewhere: 0 })).toBe(
      "1 request went to a.example, which a recording does not cover",
    );
  });

  test("several hosts, most requests first, and the rest elsewhere", () => {
    expect(
      notCoveredText({
        pageData: 0,
        hosts: { "a.example": 2, "b.example": 4, "c.example": 2 },
        elsewhere: 0,
      }),
    ).toBe(
      "4 requests went to b.example, 2 to a.example and 2 to c.example, which a recording does " +
        "not cover",
    );
    expect(
      notCoveredText({
        pageData: 3,
        hosts: { "a.example": 2, "b.example": 4, "c.example": 2 },
        elsewhere: 5,
      }),
    ).toBe(
      "3 replies were page data, not JSON · 4 requests went to b.example, 2 to a.example, 2 to " +
        "c.example and 5 elsewhere, which a recording does not cover",
    );
  });

  test("requests to hosts it does not name alone", () => {
    expect(notCoveredText({ pageData: 0, hosts: {}, elsewhere: 1 })).toBe(
      "1 request went to other hosts, which a recording does not cover",
    );
  });

  test("a long host name is cut in the middle", () => {
    const host = `${"a".repeat(40)}.${"b".repeat(40)}.example`;
    const line = notCoveredText({ pageData: 0, hosts: { [host]: 1 }, elsewhere: 0 });
    const shown = line.slice("1 request went to ".length, line.indexOf(","));
    expect([...shown].length).toBe(HOST_COLUMNS);
    expect(shown.startsWith("aaaa")).toBe(true);
    expect(shown.endsWith("b.example")).toBe(true);
    expect(shown).toContain("…");
  });
});

describe("the bounds and orders of the counts", () => {
  test("each count alone is something to say", () => {
    const page = new Uncovered();
    page.pageData();
    expect(page.summary()).toEqual({ pageData: 1, hosts: {}, elsewhere: 0 });
    const host = new Uncovered();
    host.otherHost("a.example");
    expect(host.summary()).toEqual({ pageData: 0, hosts: { "a.example": 1 }, elsewhere: 0 });
    const other = new Uncovered();
    other.otherHost("::1");
    expect(other.summary()).toEqual({ pageData: 0, hosts: {}, elsewhere: 1 });
  });

  test("clear forgets which host a search went to", () => {
    const u = new Uncovered();
    u.otherHost("a.example", true);
    u.clear();
    expect(u.wantsSearch("a.example")).toBe(true);
  });

  test("an address is read up to its caps: 64 path segments and names, 256 characters each", () => {
    const names = Array.from({ length: 126 }, (_, i) => `n${i}=1`).join("&");
    expect(isSearchAddress(`https://x.example/?${names}&search=1`)).toBe(false);
    expect(isSearchAddress(`https://x.example/?${names}&q=1`)).toBe(true);
    expect(isSearchAddress(`https://x.example/${"a".repeat(256)}-search`)).toBe(false);
    expect(isSearchAddress(`https://x.example/${"a".repeat(249)}-search`)).toBe(true);
  });

  test("a media type's spaces around it, a host of 253 characters, a name of 60 columns", () => {
    expect(isPageData(" text/html ; charset=utf-8")).toBe(true);
    expect(isHostName(`${"a.".repeat(126)}a`)).toBe(true);
    const host = `${"a".repeat(51)}.example`;
    expect(notCoveredText({ pageData: 0, hosts: { [host]: 1 }, elsewhere: 0 })).toContain(host);
  });

  test("hosts of as many requests go by name, in the summary and in the line", () => {
    const sort = vi.spyOn(Array.prototype, "sort");
    try {
      const u = new Uncovered();
      u.otherHost("b.example");
      u.otherHost("a.example");
      u.summary();
      notCoveredText({ pageData: 0, hosts: { a: 1 }, elsewhere: 0 });
      expect(sort).toHaveBeenCalledTimes(3);
      // The summary's ranking, its named hosts' order, then the line's order.
      for (const call of sort.mock.calls.slice(1, 3)) {
        const cmp = call[0] as (a: [string, number], b: [string, number]) => number;
        expect(cmp(["a", 2], ["b", 2])).toBeLessThan(0);
        expect(cmp(["b", 2], ["a", 2])).toBeGreaterThan(0);
        expect(cmp(["b", 3], ["a", 2])).toBeLessThan(0);
      }
    } finally {
      sort.mockRestore();
    }
  });
});
