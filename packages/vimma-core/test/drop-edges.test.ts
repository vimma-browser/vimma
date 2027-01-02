// docs/specs/drop.md: the edges of the address `:drop` compares (decision 6), of a bookmark's URL
// as its target (decision 21), of the schemes a miss may open (decision 14) and of the fixed
// order of the second press (decision 17).
import { describe, expect, test } from "vitest";
import {
  dropAddress,
  dropBookmark,
  dropBookmarkTarget,
  dropOpenable,
  pickDropTab,
} from "../src/ui/drop.ts";

import type { BookmarkItem } from "../src/ui/bookmark-open.ts";
import type { DropCandidate } from "../src/ui/drop.ts";

describe("dropAddress: the host and the port", () => {
  test("an address with no host keeps its path, query and fragment after an empty host", () => {
    expect(dropAddress("https://?q=1")).toBe("/?q=1");
    expect(dropAddress("https://#top")).toBe("/#top");
  });

  test("an IPv6 host's colons are no port", () => {
    expect(dropAddress("http://[::1]/x")).toBe("[::1]/x");
    expect(dropAddress("http://[::1]:8080/x")).toBe("[::1]:8080/x");
  });

  test("a host that is only `www.` keeps it", () => {
    expect(dropAddress("http://www../")).toBe("www./");
  });

  test("a host with no ASCII character is written as the URL parser writes it", () => {
    expect(dropAddress("例え")).toBe("xn--r8jz45g/");
  });

  test("a host the URL parser refuses is compared as typed", () => {
    expect(dropAddress("ex ample.bü/x")).toBe("ex ample.bü/x");
  });

  test("443 is no default port for http", () => {
    expect(dropAddress("http://a.example:443/")).toBe("a.example:443/");
  });

  test("without a scheme, 80 and 443 are both the address with no port", () => {
    expect(dropAddress("a.example:80/x")).toBe("a.example/x");
    expect(dropAddress("a.example:443/x")).toBe("a.example/x");
  });

  test("a colon with no port after it is the default port", () => {
    expect(dropAddress("https://a.example:/x")).toBe("a.example/x");
  });
});

describe("dropBookmark: the bookmark's URL", () => {
  test("space around a stored URL is not part of the page opened", () => {
    expect(dropBookmark(" https://a.example/x?q ", null)).toEqual({
      kind: "ok",
      pattern: "https://a.example/x",
      open: "https://a.example/x?q",
    });
  });

  test("a query or a fragment with a space in it is left out of the pattern whole", () => {
    expect(dropBookmark("https://a.example/x?q=a b", null)).toMatchObject({
      pattern: "https://a.example/x",
    });
    expect(dropBookmark("https://a.example/x#a b", null)).toMatchObject({
      pattern: "https://a.example/x",
    });
  });
});

const bm = (bookmarkId: string, title: string, listed: string): BookmarkItem => ({
  kind: "bookmark",
  bookmarkId,
  title,
  listed,
  display: title,
  host: "",
  path: "toolbar",
  detail: "toolbar",
  active: false,
});

describe("dropBookmarkTarget: several bookmarks with the title", () => {
  test("the picker's query is the title without the space around it", () => {
    const marks = [bm("a", "Wiki", "https://a.example/"), bm("b", "wiki", "https://b.example/")];
    expect(dropBookmarkTarget(marks, "  Wiki ", null)).toEqual({ kind: "pick", query: "Wiki" });
  });
});

describe("dropOpenable: the scheme is at the start", () => {
  test("text before a scheme's name leaves the spec with no scheme", () => {
    expect(dropOpenable("1https://a.example/")).toBe(false);
  });
});

const cand = (id: string, over: Partial<DropCandidate> = {}): DropCandidate => ({
  id,
  url: "https://example.com/",
  tier: 0,
  lastAccessed: 0,
  ring: 0,
  ...over,
});

describe("pickDropTab: the pattern and the fixed order", () => {
  test("without `literal`, a `*` in the pattern is a wildcard", () => {
    const tabs = [cand("a", { url: "https://a.example.com/" })];
    expect(pickDropTab("*.example.com", tabs, { selected: null })).toEqual({ kind: "go", id: "a" });
  });

  test("the second press follows the ring's order, not the order the tabs came in", () => {
    // Not a rotation of the ring's order, which would wrap to the same next tab.
    const tabs = [cand("b", { ring: 1 }), cand("a", { ring: 0 }), cand("c", { ring: 2 })];
    const next = (selected: string) => pickDropTab("example.com", tabs, { selected });
    expect(next("a")).toEqual({ kind: "go", id: "b" });
    expect(next("b")).toEqual({ kind: "go", id: "c" });
    expect(next("c")).toEqual({ kind: "go", id: "a" });
  });
});
