/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The edges of the hand-off's texts and state (docs/specs/agent-one-question.md behaviours 5 to
// 8; security.md M19, M111, M112, M116): white space in the agent's own words, a long name, an
// agent with no name, a tab with no place, a shown page's address of each kind and at the width
// limit, the parts the line draws apart, and a tab handed over again.
import { describe, expect, test } from "vitest";
import {
  Handoffs,
  handoffAlert,
  handoffLine,
  handoffNotice,
  payRefusal,
  secretRefusal,
} from "../src/agent/agent-handoff.ts";
import type { HandoffWhat } from "../src/agent/agent-handoff.ts";

const what: HandoffWhat = {
  who: "claude-code",
  index: 2,
  title: "Kassa · Shop",
  host: "shop.example",
  site: "shop.example",
  text: "Vahvista tilaus",
};

const page: HandoffWhat = {
  kind: "show",
  who: "claude-code",
  index: 2,
  title: "Pricing",
  host: "example.com",
  site: "example.com",
  url: "https://example.com/pricing",
};

describe("the agent's own words", () => {
  test("white space around them goes, and a run of spaces is one", () => {
    expect(payRefusal({ label: "  Pay  now  ", site: " shop.example " })).toMatch(
      /^label "Pay now" on shop\.example is a payment step/,
    );
    expect(secretRefusal({ keys: " H  j ", site: "shop.example", kind: "secret" })).toMatch(
      /^the keys "H j" on shop\.example sends a form/,
    );
  });

  test("keys without a label name the step by the keys", () => {
    expect(secretRefusal({ keys: "H", site: "shop.example", kind: "file" })).toMatch(
      /^the keys "H" on shop\.example sends a form that holds a file/,
    );
  });

  test("a long name is cut at its end", () => {
    const who = `agent-${"w".repeat(50)}-end`;
    expect(handoffNotice({ ...what, who })).toBe(
      `agent-${"w".repeat(33)}… stopped before paying on shop.example: "Vahvista tilaus" · ` +
        "the tab is yours to finish",
    );
  });
});

describe("the notice", () => {
  test("a step with no button text or keys names only the site", () => {
    expect(handoffNotice({ ...what, text: undefined })).toBe(
      "claude-code stopped before paying on shop.example · the tab is yours to finish",
    );
  });
});

describe("the line", () => {
  test("a tab with no place in the workspace names none", () => {
    expect(handoffLine({ ...what, index: undefined }).label).toBe(
      '▲ claude-code left you a payment: "Kassa · Shop" shop.example',
    );
    expect(handoffLine({ ...page, index: undefined }).label).toBe(
      '◇ claude-code has a page for you: "Pricing" example.com/pricing',
    );
  });

  test("an agent with no name is an agent, on the line and in the notification", () => {
    expect(handoffLine({ ...what, who: "" }).label).toBe(
      '▲ an agent left you a payment: 2 "Kassa · Shop" shop.example',
    );
    expect(handoffLine({ ...page, who: " " }).label).toBe(
      '◇ an agent has a page for you: 2 "Pricing" example.com/pricing',
    );
    expect(handoffAlert("")).toBe("an agent stopped at a payment; the tab waits for you");
    expect(handoffAlert("\u200B", "show")).toBe(
      "an agent has a page for you; the tab waits for you",
    );
  });

  test("the host, or the shown address, is drawn strong and left to right", () => {
    expect(handoffLine(what).parts.filter((p) => p.strong)).toEqual([
      { text: "shop.example", strong: true, isolate: "ltr" },
    ]);
    expect(handoffLine(page).parts.filter((p) => p.strong)).toEqual([
      { text: "example.com/pricing", strong: true, isolate: "ltr" },
    ]);
  });
});

describe("a shown page's address", () => {
  const address = (over: Partial<HandoffWhat>) =>
    handoffLine({ ...page, ...over }).parts.find((p) => p.strong)?.text;

  test("no address, or one that is not http or https, is the host alone", () => {
    expect(address({ url: undefined })).toBe("example.com");
    expect(address({ url: "not an address" })).toBe("example.com");
    expect(address({ url: "ftp://files.example/dir/file", host: "files.example" })).toBe(
      "files.example",
    );
    expect(address({ url: "about:blank", host: "" })).toBe("");
  });

  test("http is read as https is, and the root path is no path", () => {
    expect(address({ url: "http://example.com/a/b?q=1" })).toBe("example.com/a/b");
    expect(address({ url: "https://example.com/" })).toBe("example.com");
    expect(address({ url: "https://example.com" })).toBe("example.com");
  });

  test("a long path is cut at its end", () => {
    const url = `https://example.com/${"a".repeat(40)}${"b".repeat(40)}`;
    expect(address({ url })).toBe(`example.com/${"a".repeat(40)}${"b".repeat(7)}…`);
  });

  test("a host that leaves one column or none shows a path as /…", () => {
    const h59 = `${"a".repeat(47)}.example.com`;
    const h60 = `${"a".repeat(48)}.example.com`;
    expect(address({ url: `https://${h59}/pricing`, host: h59 })).toBe(`${h59}/…`);
    expect(address({ url: `https://${h60}/pricing`, host: h60 })).toBe(`${h60}/…`);
    expect(address({ url: `https://${h60}/`, host: h60 })).toBe(h60);
    const h58 = `${"a".repeat(46)}.example.com`;
    expect(address({ url: `https://${h58}/pricing`, host: h58 })).toBe(`${h58}/…`);
    expect(address({ url: `https://${h58}/p`, host: h58 })).toBe(`${h58}/p`);
  });
});

describe("a tab handed over again", () => {
  test("a page shown again in a tab the user has visited is a new hand-off", () => {
    const h = new Handoffs<string>();
    expect(h.hand("t", { conn: 1, what: page }, 0, true)).toBe(true);
    h.selected("t");
    expect(h.hand("t", { conn: 1, what: page }, 1, true)).toBe(true);
    expect(h.marked("t")).toBe(true);
    expect(h.get("t")?.at).toBe(1);
  });

  test("a page shown in a tab the user has visited, whose lock ended, takes its place", () => {
    const h = new Handoffs<string>();
    h.hand("t", { conn: 1, what }, 0, true);
    h.selected("t");
    expect(h.locked("t", () => false)).toBe(false);
    expect(h.hand("t", { conn: 1, what: page }, 1, true)).toBe(true);
    expect(h.get("t")?.what.kind).toBe("show");
    expect(h.locked("t", () => true)).toBe(false);
  });

  test("it waits after the tabs handed over since", () => {
    const h = new Handoffs<string>();
    h.hand("a", { conn: 1, what }, 0, true);
    h.hand("b", { conn: 1, what }, 1, true);
    h.selected("a");
    expect(h.hand("a", { conn: 1, what }, 2, true)).toBe(true);
    expect(h.waiting()).toEqual(["b", "a"]);
    expect(h.lines()).toEqual(["b", "a"]);
    expect(h.oldest()).toBe("b");
  });
});
