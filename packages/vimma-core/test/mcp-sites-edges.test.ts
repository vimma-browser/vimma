/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The edges of `:mcp sites` (docs/specs/agent-browser-parity.md behaviour 14; security.md M101):
// a button key of another shape, a button with no count of sends, a long name, text or
// destination, and the ids `d` reads back, of every other shape.
import { describe, expect, test } from "vitest";
import { sitesEndText, sitesItems, sitesRow } from "../src/agent/mcp-sites.ts";
import type { SitesAgent } from "../src/agent/mcp-sites.ts";

const MIN = 60_000;

const agent = (over: Partial<SitesAgent> = {}): SitesAgent => ({
  conn: 1,
  label: { client: "claude-code" },
  grant: 10 * MIN,
  allowed: [],
  answered: [],
  named: [],
  ...over,
});

/** The button rows of one agent whose grant holds `keys`. */
const buttons = (allowed: SitesAgent["allowed"]) =>
  sitesItems([agent({ allowed })], MIN)
    .filter((i) => i.what === "button")
    .map((i) => [i.display, i.detail]);

const key = (...parts: unknown[]) => JSON.stringify(parts);

describe("a button's key", () => {
  test("only four strings are a button: any other key lists nothing", () => {
    expect(
      buttons([
        { key: key("example.com", "post", "https://example.com/send") },
        { key: key("example.com", "post", "https://example.com/send", "Send", "more") },
        { key: key("example.com", "post", "https://example.com/send", 1) },
        { key: key(1, 2, 3, 4) },
        { key: '"abcd"' },
        { key: '{"length":4}' },
        { key: "not json" },
        { key: "" },
      ]),
    ).toEqual([]);
  });

  test("a button with no count of sends says none", () => {
    expect(
      buttons([{ key: key("example.com", "post", "https://example.com/send", "Send") }]),
    ).toEqual([['"Send" on example.com', "post https://example.com/send"]]);
    expect(
      buttons([{ key: key("example.com", "post", "https://example.com/send", "Send"), left: 1 }]),
    ).toEqual([['"Send" on example.com', "post https://example.com/send · 1 send left"]]);
  });

  test("a long button text is cut at its end", () => {
    const text = `Send ${"a".repeat(80)} now`;
    const [[display]] = buttons([
      { key: key("example.com", "post", "https://example.com/", text) },
    ]) as [[string, string]];
    expect(display).toBe(`"Send ${"a".repeat(54)}…" on example.com`);
  });
});

describe("a button's destination", () => {
  test("an address without // is shown whole, however long", () => {
    const to = `example.com/${"p".repeat(200)}`;
    expect(buttons([{ key: key("example.com", "post", to, "Send") }])).toEqual([
      ['"Send" on example.com', `post ${to}`],
    ]);
  });

  test("an address that starts with // keeps its host whole and cuts its path in the middle", () => {
    const to = `//example.com/${"a".repeat(100)}${"b".repeat(100)}`;
    const [[, detail]] = buttons([{ key: key("example.com", "post", to, "Send") }]) as [
      [string, string],
    ];
    expect(detail).toBe(`post //example.com/${"a".repeat(59)}…${"b".repeat(59)}`);
  });

  test("a long path is cut in the middle, so that its end stays", () => {
    const to = `https://example.com/${"a".repeat(100)}${"b".repeat(100)}`;
    const [[, detail]] = buttons([{ key: key("example.com", "post", to, "Send") }]) as [
      [string, string],
    ];
    expect(detail).toBe(`post https://example.com/${"a".repeat(59)}…${"b".repeat(59)}`);
  });
});

describe("a section's heading", () => {
  test("a long agent name is cut at its end", () => {
    const name = `agent-${"n".repeat(80)}-end`;
    const [grant] = sitesItems([agent({ label: { client: name } })], MIN);
    expect(grant?.heading).toBe(`agent-${"n".repeat(53)}…`);
  });
});

describe("the ids d reads back", () => {
  test("a connection is a string that is not empty, or a whole number", () => {
    expect(sitesRow(key("grant", "abc"))).toEqual({ what: "grant", conn: "abc" });
    expect(sitesRow(key("site", "builtin:2", "example.com"))).toEqual({
      what: "site",
      conn: "builtin:2",
      site: "example.com",
    });
    expect(sitesRow(key("grant", 7))).toEqual({ what: "grant", conn: 7 });
    for (const conn of ["", 1.5, -0.5, Number.MAX_SAFE_INTEGER + 1, null, true, [1], { id: 1 }]) {
      expect(sitesRow(key("grant", conn)), JSON.stringify(conn)).toBeNull();
    }
  });

  test("a grant's id has two parts, a site's or a button's three", () => {
    expect(sitesRow(key("grant", 1, "x"))).toBeNull();
    expect(sitesRow(key("site", 1, "example.com", "x"))).toBeNull();
    expect(sitesRow(key("config", 1, "example.com", "x"))).toBeNull();
    expect(sitesRow(key("button", 1, "k", "x"))).toBeNull();
    expect(sitesRow(key("site", 1))).toBeNull();
  });

  test("a kind it does not make is no row", () => {
    expect(sitesRow(key("other", 1, "x"))).toBeNull();
    expect(sitesRow(key("", 1, "x"))).toBeNull();
    expect(sitesRow(key("button", 1, "k"))).toEqual({ what: "button", conn: 1, key: "k" });
  });
});

describe("what d says", () => {
  test("a button whose key it cannot read is that button", () => {
    expect(sitesEndText({ what: "button", conn: 1, key: "not json" }, "claude-code", true)).toBe(
      "mcp: claude-code asks again before that button",
    );
  });
});
