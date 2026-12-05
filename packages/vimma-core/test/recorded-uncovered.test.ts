// What a recording did not cover (docs/specs/recorded-apis.md behaviour 69, decision 47): the
// script requests to the site's own hosts whose replies were pages (HTML or React Server
// Components), and those to another company's host with a JSON reply, counted for each host, of
// which the three with the most requests are named. Counts and host names only: no address,
// header or body of such a request is held.
import { describe, expect, test } from "vitest";
import {
  HOST_COLUMNS,
  MAX_COUNTED_HOSTS,
  Uncovered,
  isHostName,
  isPageData,
  notCoveredText,
} from "../src/api/recorded-uncovered.mjs";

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
