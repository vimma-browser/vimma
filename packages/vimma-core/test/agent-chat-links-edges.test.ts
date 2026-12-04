// Edges of the chat window's links that the weekly mutation run (#1693) found unpinned: links
// inside a heading, emphasis, struck text and another link's text, the scheme a refusal names
// cut at its length, a user name or a password alone, a URL of exactly the longest length, and
// the hint keys at the first label and for a named key. docs/specs/agent-chat-v2.md Behaviour 33,
// V19; the main suite is agent-chat-links.test.ts.
import { describe, expect, test } from "vitest";
import type { Entry } from "../src/agent/agent-chat.mjs";
import {
  MAX_LINK_CHARS,
  entryLinks,
  linkHintKey,
  linkHints,
  linkTarget,
} from "../src/agent/agent-chat-links.mjs";

const agent = (text: string): Entry => ({ kind: "agent", text });

describe("entryLinks: every link the window draws gets a label", () => {
  test("a link in a heading", () => {
    expect(entryLinks(agent("# See [the shop](https://h.example/)"))).toEqual([
      "https://h.example/",
    ]);
  });

  test("a link inside emphasis and inside struck text, as inside bold", () => {
    expect(
      entryLinks(
        agent(
          "*[em](https://em.example/)* ~~[del](https://del.example/)~~ **[b](https://b.example/)**",
        ),
      ),
    ).toEqual(["https://em.example/", "https://del.example/", "https://b.example/"]);
  });

  test("a link in another link's text comes after it, when that text is not the URL", () => {
    expect(entryLinks(agent("[see <https://in.example/> here](https://out.example/)"))).toEqual([
      "https://out.example/",
      "https://in.example/",
    ]);
    expect(entryLinks(agent("[**b <https://in.example/>**](https://out.example/)"))).toEqual([
      "https://out.example/",
      "https://in.example/",
    ]);
  });

  test("a code block and a rule hold no links", () => {
    expect(
      entryLinks(agent("```\n[a](https://code.example/)\n```\n\n---\n\n[b](https://b.example/)")),
    ).toEqual(["https://b.example/"]);
  });
});

describe("linkTarget's refusals, word for word", () => {
  test("a long scheme is named by its first 24 characters", () => {
    const scheme = `${"a".repeat(40)}:`;
    expect(linkTarget(`${scheme}rest`)).toEqual({
      refused: `only http and https links open; this one is ${"a".repeat(24)}`,
    });
    // One of exactly 24 characters, the colon included, is named whole.
    expect(linkTarget(`${"b".repeat(23)}:x`)).toEqual({
      refused: `only http and https links open; this one is ${"b".repeat(23)}:`,
    });
  });

  test("a user name alone, or a password alone, is refused too", () => {
    const words = "the link carries a user name or password; it is not opened";
    expect(linkTarget("https://user@shop.example/")).toEqual({ refused: words });
    expect(linkTarget("https://:secret@shop.example/")).toEqual({ refused: words });
  });

  test("a URL of exactly MAX_LINK_CHARS opens; one more character is refused", () => {
    const base = "https://shop.example/";
    const exact = base + "x".repeat(MAX_LINK_CHARS - base.length);
    expect(exact.length).toBe(MAX_LINK_CHARS);
    expect(linkTarget(exact)).toEqual({ href: exact });
    expect(linkTarget(`${exact}y`)).toEqual({
      refused: `the link is longer than ${MAX_LINK_CHARS} characters; it is not opened`,
    });
  });
});

describe("linkHintKey's edges", () => {
  test("the first label picks the first link", () => {
    expect(linkHintKey(linkHints(3), "", "a")).toEqual({ kind: "pick", index: 0 });
  });

  test("a named key ends the hints, even when a label spells its name", () => {
    expect(linkHintKey(["tab", "ta"], "", "tab")).toEqual({ kind: "end" });
  });
});
