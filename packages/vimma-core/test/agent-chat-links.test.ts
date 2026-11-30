// docs/specs/agent-chat-v2.md Behaviour 33, V19: a link in a reply is model output. gx shows its
// URL in full and opens only an http or https address, as a tab of the conversation in the agent
// workspace; any other scheme and a relative link open nowhere.
import { describe, expect, test } from "vitest";
import type { Entry } from "../src/agent/agent-chat.mjs";
import {
  MAX_LINK_CHARS,
  entryLinks,
  linkHintKey,
  linkHints,
  linkQuestion,
  linkTarget,
} from "../src/agent/agent-chat-links.mjs";

const agent = (text: string): Entry => ({ kind: "agent", text });

describe("entryLinks", () => {
  test("a reply's links in the order they are drawn, autolinks included, images not", () => {
    const e = agent(
      [
        "See [the shop](https://shop.example/a) and <https://b.example/>.",
        "",
        "- item [two](https://c.example/)",
        "",
        "| x | y |",
        "|---|---|",
        "| [cell](https://d.example/) | ![pic](https://img.example/p.png) |",
        "",
        "> quoted [e](https://e.example/)",
      ].join("\n"),
    );
    expect(entryLinks(e)).toEqual([
      "https://shop.example/a",
      "https://b.example/",
      "https://c.example/",
      "https://d.example/",
      "https://e.example/",
    ]);
  });

  test("a link inside emphasis is found; code and plain text are not links", () => {
    expect(entryLinks(agent("**[bold](https://x.example/)** `[no](https://y.example/)`"))).toEqual([
      "https://x.example/",
    ]);
    expect(entryLinks(agent("go to https://plain.example/ now"))).toEqual([]);
  });

  test("a link whose text is its own URL counts once, as the window draws it once", () => {
    expect(
      entryLinks(agent("[<http://a.example>](http://a.example) [x](http://b.example)")),
    ).toEqual(["http://a.example", "http://b.example"]);
  });

  test("a javascript: or relative link is listed as written, to be refused when followed", () => {
    expect(entryLinks(agent("[run](javascript:void0) [rel](/basket)"))).toEqual([
      "javascript:void0",
      "/basket",
    ]);
  });

  test("only a reply has links: the user's text and Vimma's lines are not drawn as Markdown", () => {
    expect(entryLinks({ kind: "user", text: "[a](https://a.example/)" })).toEqual([]);
    expect(entryLinks({ kind: "step", text: "open https://a.example/" })).toEqual([]);
  });
});

describe("linkTarget: which links open (V19)", () => {
  test("an http or https URL opens, written as the parser normalises it", () => {
    expect(linkTarget("https://shop.example/a?b=1#c")).toEqual({
      href: "https://shop.example/a?b=1#c",
    });
    expect(linkTarget("HTTP://Shop.Example")).toEqual({ href: "http://shop.example/" });
  });

  test("a host in other scripts is shown as its punycode, as the address bar would", () => {
    expect(linkTarget("https://аpple.example/")).toEqual({ href: "https://xn--pple-43d.example/" });
  });

  test.each([
    ["javascript:alert(1)", "javascript:"],
    ["JaVaScRiPt:alert(1)", "javascript:"],
    ["data:text/html,<b>x</b>", "data:"],
    ["file:///etc/passwd", "file:"],
    ["about:config", "about:"],
    ["chrome://browser/content/browser.xhtml", "chrome:"],
    ["mailto:a@example.org", "mailto:"],
    ["ftp://files.example/", "ftp:"],
  ])("%s does not open", (url, scheme) => {
    expect(linkTarget(url)).toEqual({
      refused: `only http and https links open; this one is ${scheme}`,
    });
  });

  test.each(["/basket", "basket.html", "#top", "//shop.example/x", ""])(
    "a relative link %j opens nowhere: a reply has no page to be relative to",
    (url) => {
      expect(linkTarget(url)).toEqual({
        refused: "the link is not a full web address, so it has nowhere to open",
      });
    },
  );

  test("a URL longer than MAX_LINK_CHARS is refused, so the question it would need fits", () => {
    const long = `https://shop.example/${"x".repeat(MAX_LINK_CHARS)}`;
    expect(linkTarget(long)).toEqual({
      refused: `the link is longer than ${MAX_LINK_CHARS} characters; it is not opened`,
    });
    const fits = `https://shop.example/${"x".repeat(MAX_LINK_CHARS - 30)}`;
    expect(linkTarget(fits)).toEqual({ href: fits });
  });

  test("user name and password in a URL are refused, so none is sent unseen", () => {
    expect(linkTarget("https://user:pw@shop.example/")).toEqual({
      refused: "the link carries a user name or password; it is not opened",
    });
  });
});

test("the question shows the whole URL and where it opens", () => {
  expect(linkQuestion("https://shop.example/a?b=1")).toBe(
    "Open https://shop.example/a?b=1 as this conversation's tab in the agent workspace? y/N",
  );
});

describe("hints over a reply's links", () => {
  test("one label per link, in order", () => {
    expect(linkHints(3)).toEqual(["a", "s", "d"]);
    expect(linkHints(10).length).toBe(10);
  });

  test("a label's keys pick its link; a key no label starts with, or Esc, ends the hints", () => {
    const labels = linkHints(12);
    expect(linkHintKey(labels, "", "s")).toEqual({ kind: "pick", index: 1 });
    const first = labels.findIndex((l) => l.length === 2);
    const two = labels[first] ?? "";
    expect(linkHintKey(labels, "", two[0] ?? "")).toEqual({ kind: "more", typed: two[0] });
    expect(linkHintKey(labels, two[0] ?? "", two[1] ?? "")).toEqual({
      kind: "pick",
      index: first,
    });
    expect(linkHintKey(labels, "", "z")).toEqual({ kind: "end" });
    expect(linkHintKey(labels, "", "esc")).toEqual({ kind: "end" });
  });
});
