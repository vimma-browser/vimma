// docs/specs/drop.md: `:drop <pattern> [url]` goes to the tab that already shows a site, or opens
// it, and `:drop <bookmark title>` does it for a bookmark's site. The pure part: splitting the
// text into its arguments, telling a URL from a title, finding the bookmark a title names,
// matching a tab's address against a pattern, and picking the tab to go to.
import { describe, expect, test } from "vitest";
import {
  DROP_BOOKMARKLET,
  DROP_TOO_MANY,
  dropAddress,
  dropBookmark,
  dropBookmarkTarget,
  dropMatches,
  dropMissText,
  dropOpenable,
  dropNotUrlText,
  dropSplit,
  parseDrop,
  pickDropTab,
} from "../src/ui/drop.ts";
import { parseCommandLine } from "../src/keys/cmdline.ts";
import { ACTIONS } from "../src/keys/actions.ts";
import { AGENT_KEY_ACTIONS, refusalReason } from "../src/agent/agent-keys.ts";
import { DEFAULT_CONFIG } from "../src/config/defaults.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { parseKey } from "../src/keys/keys.ts";

import type { BookmarkItem } from "../src/ui/bookmark-open.ts";
import type { DropCandidate } from "../src/ui/drop.ts";

describe("matching (Behaviour 3, 4; decisions 6, 7)", () => {
  test("a pattern matches the same host and a path prefix on a boundary", () => {
    expect(
      dropMatches("calendar.google.com", "https://calendar.google.com/calendar/u/0/r/week"),
    ).toBe(true);
    expect(
      dropMatches("github.com/vimma-browser", "https://github.com/vimma-browser/vimma/pulls"),
    ).toBe(true);
    expect(dropMatches("github.com/vimma-browser", "https://github.com/vimma-browser")).toBe(true);
    expect(dropMatches("github.com/vimma-browser", "https://github.com/vimma-browser?tab=x")).toBe(
      true,
    );
    expect(dropMatches("github.com/vimma-browser", "https://github.com/vimma-browser-fork")).toBe(
      false,
    );
    expect(dropMatches("github.com/vimma-browser/", "https://github.com/vimma-browser/x")).toBe(
      true,
    );
    expect(dropMatches("example.com", "https://example.org/")).toBe(false);
    expect(dropMatches("example.com/a", "https://example.com/")).toBe(false);
  });

  test("the scheme and a leading www. are ignored on both sides", () => {
    expect(dropMatches("example.com", "http://www.example.com/x")).toBe(true);
    expect(dropMatches("https://www.example.com", "http://example.com/")).toBe(true);
    expect(dropMatches("HTTP://Example.COM/a", "https://example.com/a/b")).toBe(true);
    expect(dropMatches("example.com", "https://example.com./")).toBe(true);
    expect(dropMatches("example.com:8080", "https://example.com/")).toBe(false);
    expect(dropMatches("example.com:8080", "http://example.com:8080/x")).toBe(true);
    expect(dropMatches("example.com", "https://example.com:443/")).toBe(true);
    expect(dropMatches("example.com", "https://user:pw@example.com/")).toBe(true);
    expect(dropMatches("bücher.example", "https://xn--bcher-kva.example/")).toBe(true);
    expect(dropMatches("localhost:3000/app", "http://localhost:3000/app/x")).toBe(true);
    expect(dropMatches("*.bücher.example", "https://a.xn--bcher-kva.example/")).toBe(true);
    expect(
      dropMatches("de.wikipedia.org/wiki/Bücher", "https://de.wikipedia.org/wiki/B%C3%BCcher"),
    ).toBe(true);
    expect(dropMatches("example.com/a%20b", "https://example.com/a%20b/c")).toBe(true);
    expect(dropMatches("example.com:443", "https://example.com/")).toBe(true);
    expect(dropMatches("https://example.com:80", "https://example.com/")).toBe(false);
  });

  test("a host does not match its subdomains", () => {
    expect(dropMatches("google.com", "https://calendar.google.com/")).toBe(false);
    expect(dropMatches("google.com", "https://google.com.evil.example/")).toBe(false);
  });

  test("a star matches within one host label run or path segment, never across / ? #", () => {
    expect(dropMatches("*.google.com", "https://calendar.google.com/calendar")).toBe(true);
    expect(dropMatches("*.google.com", "https://a.b.google.com/")).toBe(true);
    expect(
      dropMatches("facebook.com/*/messages", "https://www.facebook.com/groups/messages/t/1"),
    ).toBe(true);
    expect(dropMatches("facebook.com/*/messages", "https://facebook.com/a/b/messages")).toBe(false);
    expect(dropMatches("facebook.com/*/messages", "https://facebook.com//messages")).toBe(false);
    expect(dropMatches("facebook.com/*/messages", "https://facebook.com/a/messagesx")).toBe(false);
    expect(dropMatches("*.google.com", "https://evil.example/x.google.com")).toBe(false);
    expect(dropMatches("example.com/*", "https://example.com/?q=a/b")).toBe(false);
    expect(dropMatches("example.com/a*", "https://example.com/a#x")).toBe(false);
    expect(dropMatches("github.com/*/*/pull", "https://github.com/o/r/pull/12")).toBe(true);
    expect(dropMatches("github.com/*/*/pull", "https://github.com/o/r/pulls")).toBe(false);
  });

  test("*.host excludes the bare host", () => {
    expect(dropMatches("*.google.com", "https://google.com/")).toBe(false);
    expect(dropMatches("*.google.com", "https://www.google.com/")).toBe(false);
  });

  test("a pattern with a query or fragment compares it", () => {
    expect(dropMatches("example.com/?tab=1", "https://example.com/?tab=1&x=2")).toBe(false);
    expect(dropMatches("example.com/?tab=1", "https://example.com/?tab=1#top")).toBe(true);
    expect(dropMatches("example.com?tab=1", "https://example.com/?tab=1")).toBe(true);
    expect(dropMatches("example.com/?tab=1", "https://example.com/?tab=2")).toBe(false);
    expect(dropMatches("mail.example/#inbox", "https://mail.example/#inbox")).toBe(true);
    expect(dropMatches("mail.example/#inbox", "https://mail.example/#label/work")).toBe(false);
  });

  test("another scheme is compared whole", () => {
    expect(dropMatches("about:addons", "about:addons")).toBe(true);
    expect(dropMatches("About:addons", "about:addons")).toBe(true);
    expect(dropMatches("about:add", "about:addons")).toBe(false);
    expect(dropMatches("file:///home/u", "file:///home/u/notes.txt")).toBe(true);
    expect(dropMatches("file:///home/u", "file:///home/user")).toBe(false);
    expect(dropMatches("about:addons", "https://addons.example/")).toBe(false);
    expect(dropMatches("example.com", "moz-extension://example.com/x")).toBe(false);
  });

  test("an address is reduced to host[:port]/path?query#fragment", () => {
    expect(dropAddress("https://WWW.Example.com:443")).toBe("example.com/");
    expect(dropAddress("http://example.com:80/a?b#c")).toBe("example.com/a?b#c");
    expect(dropAddress("example.com#x")).toBe("example.com/#x");
    expect(dropAddress("ABOUT:Addons")).toBe("about:Addons");
  });
});

describe("the text (Behaviour 10, 11, 14; decisions 14, 20)", () => {
  test("the text splits into a pattern and a URL to open, quotes kept together, a third argument refused", () => {
    expect(dropSplit("a.com")).toEqual(["a.com"]);
    expect(dropSplit("  a.com   b.com ")).toEqual(["a.com", "b.com"]);
    expect(dropSplit(`'Team calendar' b.com`)).toEqual(["Team calendar", "b.com"]);
    expect(dropSplit(`"a b"`)).toEqual(["a b"]);
    expect(dropSplit("")).toEqual([]);
    expect(parseDrop("a.com b.com c.com")).toEqual({ kind: "error", message: DROP_TOO_MANY });
    expect(DROP_TOO_MANY).toBe("drop: takes a pattern and at most one URL to open");
    expect(parseDrop("facebook.com/*/messages facebook.com/messages")).toEqual({
      kind: "ok",
      pattern: "facebook.com/*/messages",
      glob: true,
      open: "facebook.com/messages",
    });
    expect(parseDrop("calendar.google.com")).toEqual({
      kind: "ok",
      pattern: "calendar.google.com",
      glob: false,
      open: "calendar.google.com",
    });
    expect(parseDrop("*.google.com")).toEqual({
      kind: "ok",
      pattern: "*.google.com",
      glob: true,
      open: null,
    });
  });

  test("a second argument that is not a URL is refused before any match", () => {
    expect(parseDrop("a.com calendar")).toEqual({
      kind: "error",
      message: 'drop: "calendar" is not a URL or a bookmark\'s title',
    });
    expect(parseDrop("a.com javascript:alert(1)")).toEqual({ kind: "refused" });
    expect(parseDrop("*.a.com data:text/html,x")).toEqual({ kind: "refused" });
  });

  test("text with a scheme or a dot is a URL, anything else is a title", () => {
    for (const url of ["example.com", "http://localhost", "localhost:3000", "about:addons"]) {
      expect(parseDrop(url).kind, url).toBe("ok");
    }
    expect(parseDrop("calendar")).toEqual({ kind: "title", title: "calendar", open: null });
    expect(dropNotUrlText("calendar")).toBe('drop: "calendar" is not a URL or a bookmark\'s title');
    expect(parseDrop("'Team calendar'")).toEqual({
      kind: "title",
      title: "Team calendar",
      open: null,
    });
    expect(parseDrop("*")).toEqual({ kind: "title", title: "*", open: null });
    // Quoted text with a space is never a URL, however many dots it has.
    expect(parseDrop(`"Team calendar v2.0"`)).toEqual({
      kind: "title",
      title: "Team calendar v2.0",
      open: null,
    });
    // A title may name the URL its miss opens, as a pattern may (decision 20).
    expect(parseDrop(`"Team calendar" calendar.example/week`)).toEqual({
      kind: "title",
      title: "Team calendar",
      open: "calendar.example/week",
    });
    // The second argument is a URL whatever the first is.
    expect(parseDrop(`a.com "b.com c"`)).toEqual({
      kind: "error",
      message: dropNotUrlText("b.com c"),
    });
    expect(parseDrop(`Team calendar`)).toEqual({
      kind: "error",
      message: dropNotUrlText("calendar"),
    });
    expect(parseDrop(`Mail javascript:alert(1)`)).toEqual({ kind: "refused" });
    // A title is never loaded, so one that starts like a refused scheme is still a title.
    expect(parseDrop(`"Data: weekly"`)).toEqual({
      kind: "title",
      title: "Data: weekly",
      open: null,
    });
  });

  test("only http, https, file, about and moz-extension URLs open, never a search", () => {
    for (const ok of ["http://calendar.gogle/", "https://a.b/", "file:///tmp/x", "about:addons"]) {
      expect(dropOpenable(ok), ok).toBe(true);
    }
    expect(dropOpenable("moz-extension://abc/page.html")).toBe(true);
    for (const no of ["team:calendar", "mailto:a@b.c", "javascript:alert(1)", "data:,x", ""]) {
      expect(dropOpenable(no), no).toBe(false);
    }
  });

  test("javascript: and data: patterns are refused", () => {
    expect(parseDrop("javascript:alert(1)")).toEqual({ kind: "refused" });
    expect(parseDrop("DATA:text/html,x")).toEqual({ kind: "refused" });
  });

  test("no text says what every command needing an argument says", () => {
    expect(parseDrop("   ")).toEqual({ kind: "error", message: ":drop needs an argument" });
  });

  test("a glob that matches nothing is refused with its text", () => {
    expect(dropMissText("*.google.com")).toBe('drop: no tab matches "*.google.com"');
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

describe("a bookmark's title (Behaviour 9, 10; decisions 15, 21)", () => {
  const marks = [
    bm("mail", "Mail", "https://mail.google.com/mail/u/0/#inbox"),
    bm("cal", "Team calendar", "https://calendar.example/week?view=team"),
    bm("w1", "Wiki", "https://wiki.example/a"),
    bm("w2", "wiki ", "https://wiki.example/b"),
    bm("js", "Dark mode", "javascript:void(document.body.style.background='black')"),
    bm("place", "Recent", "place:sort=8&maxResults=10"),
    bm("data", "Note", "data:text/html,<b>x</b>"),
    bm("star", "Starred", "https://example.com/a*b/?q=1"),
    bm("untitled", "", "https://untitled.example/"),
  ];

  test("an exact bookmark title gives its URL, a shared one picks, a partial one is refused, a bookmarklet is refused", () => {
    expect(dropBookmarkTarget(marks, "Team calendar", null)).toEqual({
      kind: "ok",
      pattern: "https://calendar.example/week",
      open: "https://calendar.example/week?view=team",
      id: "cal",
    });
    // Case and outer spaces aside, as `:bookmarkopen` compares.
    expect(dropBookmarkTarget(marks, "  team CALENDAR ", null)).toMatchObject({
      kind: "ok",
      id: "cal",
    });
    expect(dropBookmarkTarget(marks, "WIKI", null)).toEqual({ kind: "pick", query: "WIKI" });
    // A part of a title is a typo in a binding, not a list to choose from.
    expect(dropBookmarkTarget(marks, "Team", null)).toEqual({
      kind: "error",
      message: dropNotUrlText("Team"),
    });
    expect(dropBookmarkTarget(marks, "Dark mode", null)).toEqual({
      kind: "error",
      message: DROP_BOOKMARKLET,
    });
    expect(DROP_BOOKMARKLET).toBe("drop: a bookmarklet has no tab: :bookmarkopen runs it");
    expect(dropBookmarkTarget(marks, "Recent", null)).toEqual({
      kind: "error",
      message: "drop: place: bookmarks don't open from Vimma (only http, https, file, about)",
    });
    expect(dropBookmarkTarget(marks, "Note", null)).toEqual({ kind: "refused" });
    // An untitled bookmark is never chosen by a title, nor by its URL.
    expect(dropBookmarkTarget(marks, "", null)).toEqual({
      kind: "error",
      message: dropNotUrlText(""),
    });
    expect(dropBookmarkTarget([], "Mail", null)).toEqual({
      kind: "error",
      message: dropNotUrlText("Mail"),
    });
  });

  test("a bookmark's pattern drops its query and fragment, and its miss opens the whole URL", () => {
    expect(dropBookmark("https://mail.google.com/mail/u/0/#inbox", null)).toEqual({
      kind: "ok",
      pattern: "https://mail.google.com/mail/u/0/",
      open: "https://mail.google.com/mail/u/0/#inbox",
    });
    const mail = dropBookmarkTarget(marks, "Mail", null);
    expect(mail).toMatchObject({ kind: "ok" });
    const { pattern } = mail as { pattern: string };
    expect(dropMatches(pattern, "https://mail.google.com/mail/u/0/#label/work")).toBe(true);
    expect(dropMatches(pattern, "https://mail.google.com/mail/u/1/#inbox")).toBe(false);
    // A second argument still names what a miss opens.
    expect(dropBookmarkTarget(marks, "Mail", "mail.google.com/mail/u/0/#sent")).toMatchObject({
      pattern: "https://mail.google.com/mail/u/0/",
      open: "mail.google.com/mail/u/0/#sent",
    });
    // A `*` in a bookmark's URL is a character of it, never a glob.
    const star = dropBookmarkTarget(marks, "Starred", null) as { pattern: string };
    expect(star.pattern).toBe("https://example.com/a*b/");
    expect(
      pickDropTab(star.pattern, [cand("t", { url: "https://example.com/axxb/" })], {
        selected: null,
        literal: true,
      }),
    ).toEqual({ kind: "miss" });
    expect(
      pickDropTab(star.pattern, [cand("t", { url: "https://example.com/a*b/c" })], {
        selected: null,
        literal: true,
      }),
    ).toEqual({ kind: "go", id: "t" });
    expect(
      dropMatches("https://example.com/a*b/", "https://example.com/a*b/", { literal: true }),
    ).toBe(true);
    expect(dropMatches("example.com/a*b", "https://example.com/axb", { literal: true })).toBe(
      false,
    );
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

describe("picking the tab (Behaviour 5, 6; decisions 11, 12, 17, 19)", () => {
  const P = "example.com";

  test("the active workspace's match wins, then this window's, then another window's, then the most recently used", () => {
    const tabs = [
      cand("other-window", { tier: 2, lastAccessed: 900, ring: 0 }),
      cand("other-ws", { tier: 1, lastAccessed: 500, ring: 1 }),
      cand("here-old", { tier: 0, lastAccessed: 10, ring: 2 }),
      cand("here-new", { tier: 0, lastAccessed: 20, ring: 3 }),
      cand("no-match", { tier: 0, lastAccessed: 999, ring: 4, url: "https://example.org/" }),
    ];
    expect(pickDropTab(P, tabs, { selected: null })).toEqual({ kind: "go", id: "here-new" });
    expect(pickDropTab(P, tabs.slice(0, 2), { selected: null })).toEqual({
      kind: "go",
      id: "other-ws",
    });
    expect(
      pickDropTab(P, [tabs[0]!, cand("w3", { tier: 2, lastAccessed: 950, ring: 5 })], {
        selected: null,
      }),
    ).toEqual({ kind: "go", id: "w3" });
    expect(pickDropTab(P, tabs, { selected: "no-match" })).toEqual({ kind: "go", id: "here-new" });
  });

  test("no match is a miss", () => {
    expect(pickDropTab("example.net", [cand("a")], { selected: null })).toEqual({ kind: "miss" });
    expect(pickDropTab(P, [], { selected: null })).toEqual({ kind: "miss" });
  });

  test("a selected match goes to the next match in the fixed order and wraps", () => {
    const tabs = [
      cand("c", { ring: 2, tier: 0, lastAccessed: 3 }),
      cand("a", { ring: 0, tier: 2, lastAccessed: 1 }),
      cand("b", { ring: 1, tier: 1, lastAccessed: 2 }),
      cand("x", { ring: 3, url: "https://example.org/" }),
    ];
    expect(pickDropTab(P, tabs, { selected: "a" })).toEqual({ kind: "go", id: "b" });
    expect(pickDropTab(P, tabs, { selected: "b" })).toEqual({ kind: "go", id: "c" });
    expect(pickDropTab(P, tabs, { selected: "c" })).toEqual({ kind: "go", id: "a" });
  });

  test("a single selected match stays", () => {
    expect(
      pickDropTab(P, [cand("a"), cand("x", { url: "about:blank" })], { selected: "a" }),
    ).toEqual({ kind: "stay" });
  });

  test("agent and private candidates are never chosen from a normal window", () => {
    const tabs = [
      cand("agent", { agent: true, lastAccessed: 99, ring: 0 }),
      cand("private", { private: true, lastAccessed: 98, ring: 1 }),
      cand("mine", { tier: 2, lastAccessed: 1, ring: 2 }),
    ];
    expect(pickDropTab(P, tabs, { selected: null })).toEqual({ kind: "go", id: "mine" });
    expect(pickDropTab(P, tabs.slice(0, 2), { selected: null })).toEqual({ kind: "miss" });
    // From the agent workspace's own tab, the user's tab is the one to go to (decision 22).
    expect(pickDropTab(P, tabs, { selected: "agent" })).toEqual({ kind: "go", id: "mine" });
    // A selected agent tab is no match, so a lone user match is gone to, not stayed on.
    expect(pickDropTab(P, [tabs[0]!, tabs[2]!], { selected: "agent" })).toEqual({
      kind: "go",
      id: "mine",
    });
  });

  test("in the private workspace only private candidates are chosen, never an agent's", () => {
    const tabs = [
      cand("normal", { lastAccessed: 99, ring: 0 }),
      cand("priv", { private: true, tier: 2, lastAccessed: 1, ring: 1 }),
      cand("priv-agent", { private: true, agent: true, lastAccessed: 100, ring: 2 }),
    ];
    expect(pickDropTab(P, tabs, { selected: null, private: true })).toEqual({
      kind: "go",
      id: "priv",
    });
    expect(pickDropTab(P, [tabs[0]!], { selected: null, private: true })).toEqual({
      kind: "miss",
    });
  });
});

describe("the command and the action (Behaviour 11, 12; decisions 1 to 3)", () => {
  test(":drop parses to tab.drop with its text, quoted text included, and :dr abbreviates it", () => {
    expect(parseCommandLine("drop calendar.google.com")).toEqual({
      kind: "run",
      command: "drop",
      action: { id: "tab.drop" },
      text: "calendar.google.com",
    });
    expect(parseCommandLine("drop 'Team calendar'")).toMatchObject({
      kind: "run",
      action: { id: "tab.drop" },
      text: "'Team calendar'",
    });
    expect(parseCommandLine(`drop "a.com" b.com`)).toMatchObject({ text: `"a.com" b.com` });
    expect(parseCommandLine("dr a.com")).toMatchObject({ command: "drop", text: "a.com" });
    expect(parseCommandLine("drop")).toEqual({
      kind: "error",
      error: {
        code: "missing-argument",
        message: ":drop needs an argument",
        suggestions: [],
      },
    });
    // The other commands keep unwrapping one pair of quotes.
    expect(parseCommandLine("tabnew 'a b'")).toMatchObject({ text: "a b" });
  });

  test("the action is drop_tab (tab.drop) in the Tabs group", () => {
    const def = ACTIONS.find((a) => a.id === "tab.drop");
    expect(def).toMatchObject({ name: "drop_tab", id: "tab.drop", group: "Tabs" });
  });

  test("it has no default key; a key is bound with a : line, quotes kept for :drop", () => {
    const bound = JSON.stringify(DEFAULT_CONFIG);
    expect(bound).not.toContain("drop_tab");
    expect(bound).not.toContain("tab.drop");
    const d = createDispatcher(
      compileKeymap({ modal: { normal: { "alt+g": ":drop 'a.com' b.com" } } }),
    );
    expect(d.dispatch("normal", parseKey("alt+g"))).toStrictEqual({
      kind: "action",
      action: { id: "cmdline.run", line: "drop 'a.com' b.com" },
    });
    expect(parseCommandLine("drop 'a.com' b.com")).toMatchObject({ text: "'a.com' b.com" });
  });

  test("vimma_keys refuses tab.drop", () => {
    expect(AGENT_KEY_ACTIONS).not.toContain("tab.drop");
    expect(refusalReason("tab.drop")).toBe(
      "the tabs, workspaces, windows and layout are the user's",
    );
  });

  test(":b, :ts and :tabsearch are unchanged", () => {
    expect(parseCommandLine("b cal")).toMatchObject({ action: { id: "goto.picker" }, text: "cal" });
    expect(parseCommandLine("ts 'a b'")).toMatchObject({ text: "a b" });
  });
});
