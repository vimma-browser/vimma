import { describe, test, expect } from "vitest";
import { TAB_COLORS, resolveTabRules, tabColorFor } from "../src/config/tab-rules.ts";
import { CONTAINER_COLORS, parseConfig } from "../src/config/config.ts";
import { TEXT_TOKENS } from "../src/config/theme.ts";
import { WORKSPACE_COLOR_TOKENS } from "../src/ui/statusbar.ts";

// docs/specs/tab-colors.md, behaviours 1 to 4.

const toml = (...lines: string[]) => lines.join("\n") + "\n";

/** The rules a config.toml gives, as the host builds them. */
function rulesOf(...lines: string[]) {
  const r = parseConfig(toml(...lines));
  expect(r.errors).toEqual([]);
  expect(r.warnings).toEqual([]);
  return resolveTabRules(r.config?.sites ?? [], r.config?.tabRules ?? []);
}

describe("tabColorFor: [sites] tab_color", () => {
  test("tab_color in a [sites] table colours the host and its subdomains", () => {
    const rules = rulesOf('[sites."mail.example.com"]', 'tab_color = "red"');
    expect(tabColorFor("https://mail.example.com/inbox", rules)).toBe("red");
    expect(tabColorFor("http://mail.example.com:8080/", rules)).toBe("red");
    expect(tabColorFor("https://eu.mail.example.com/", rules)).toBe("red");
    expect(tabColorFor("https://MAIL.example.com./", rules)).toBe("red");
    // Label boundaries: neither the parent, a look-alike nor the host in the path or the query.
    expect(tabColorFor("https://example.com/", rules)).toBeNull();
    expect(tabColorFor("https://xmail.example.com/", rules)).toBeNull();
    expect(tabColorFor("https://mail.example.com.evil.example/", rules)).toBeNull();
    expect(tabColorFor("https://evil.example/?mail.example.com", rules)).toBeNull();
    expect(tabColorFor("https://evil.example/mail.example.com/", rules)).toBeNull();
  });

  test("the most specific [sites] table decides, also when it has no tab_color", () => {
    const rules = rulesOf(
      '[sites."github.com"]',
      'tab_color = "green"',
      '[sites."gist.github.com"]',
      "sleep = false",
      '[sites."docs.github.com"]',
      'tab_color = "blue"',
    );
    expect(tabColorFor("https://github.com/vimma-browser/vimma", rules)).toBe("green");
    expect(tabColorFor("https://api.github.com/", rules)).toBe("green");
    expect(tabColorFor("https://gist.github.com/x", rules)).toBeNull();
    expect(tabColorFor("https://a.gist.github.com/x", rules)).toBeNull();
    expect(tabColorFor("https://docs.github.com/en", rules)).toBe("blue");
  });

  test("an IP address matches only itself", () => {
    const rules = rulesOf('[sites."127.0.0.1"]', 'tab_color = "orange"');
    expect(tabColorFor("http://127.0.0.1:8000/", rules)).toBe("orange");
    expect(tabColorFor("http://127.0.0.2/", rules)).toBeNull();
  });

  test("no rule gives null", () => {
    expect(tabColorFor("https://example.com/", resolveTabRules([]))).toBeNull();
    const rules = rulesOf('[sites."example.com"]', 'tab_color = "red"');
    for (const url of [
      "",
      "not a url",
      "about:blank",
      "about:newtab",
      "file:///home/me/example.com/index.html",
      "data:text/html,example.com",
      "view-source:https://example.com/",
    ]) {
      expect(tabColorFor(url, rules), url).toBeNull();
    }
  });

  test("turquoise is cyan", () => {
    const rules = rulesOf('[sites."example.com"]', 'tab_color = "turquoise"');
    expect(tabColorFor("https://example.com/", rules)).toBe("cyan");
  });

  test("the nine names are the workspace colours without gray", () => {
    expect(TAB_COLORS).toEqual(CONTAINER_COLORS.filter((c) => c !== "gray"));
    for (const c of TAB_COLORS) {
      const rules = rulesOf('[sites."example.com"]', `tab_color = "${c}"`);
      expect(tabColorFor("https://example.com/", rules)).toBe(c);
    }
  });

  test("every colour name maps to a token of TEXT_TOKENS", () => {
    const tokens = WORKSPACE_COLOR_TOKENS as Record<string, string>;
    const text = new Set<string>(TEXT_TOKENS);
    for (const c of TAB_COLORS) {
      const token = tokens[c];
      expect(token, c).toMatch(/^--vimma-text-/);
      expect(text.has(token as string), c).toBe(true);
    }
  });
});

describe("tabColorFor: [[tab_rules]] color", () => {
  test("a [[tab_rules]] domain rule matches on label boundaries, and *. only subdomains", () => {
    const rules = rulesOf(
      "[[tab_rules]]",
      'domain = "github.com"',
      'color = "green"',
      "[[tab_rules]]",
      'domain = "*.corp.example"',
      'color = "orange"',
    );
    expect(tabColorFor("https://github.com/vimma-browser/vimma", rules)).toBe("green");
    expect(tabColorFor("http://api.github.com/", rules)).toBe("green");
    expect(tabColorFor("https://GitHub.com./", rules)).toBe("green");
    expect(tabColorFor("https://wiki.corp.example/", rules)).toBe("orange");
    expect(tabColorFor("https://a.b.corp.example/", rules)).toBe("orange");
    // `*.` is subdomains only, and a domain never matches by text or outside http(s).
    expect(tabColorFor("https://corp.example/", rules)).toBeNull();
    expect(tabColorFor("https://notgithub.com/", rules)).toBeNull();
    expect(tabColorFor("https://github.com.evil.example/", rules)).toBeNull();
    expect(tabColorFor("https://evil.example/?github.com", rules)).toBeNull();
    expect(tabColorFor("https://evil.example/github.com/", rules)).toBeNull();
    expect(tabColorFor("view-source:https://github.com/", rules)).toBeNull();
    expect(tabColorFor("ftp://github.com/", rules)).toBeNull();
  });

  test("a [[tab_rules]] url rule is a prefix that ends on a boundary", () => {
    const rules = rulesOf(
      "[[tab_rules]]",
      'url = "https://example.com/app"',
      'color = "blue"',
      "[[tab_rules]]",
      'url = "https://github.com/vimma-browser/"',
      'color = "red"',
    );
    for (const url of [
      "https://example.com/app",
      "https://example.com/app/x",
      "https://example.com/app?q=1",
      "https://example.com/app#top",
      "https://EXAMPLE.com/app/",
    ]) {
      expect(tabColorFor(url, rules), url).toBe("blue");
    }
    expect(tabColorFor("https://github.com/vimma-browser/vimma/pulls", rules)).toBe("red");
    for (const url of [
      "https://example.com/apples",
      "https://example.com/",
      "http://example.com/app",
      "https://www.example.com/app",
      "https://github.com/vimma-browser",
      "https://github.com/other/vimma-browser/",
      "https://evil.example/?https://example.com/app",
    ]) {
      expect(tabColorFor(url, rules), url).toBeNull();
    }
  });

  test("a url rule colours a file: and an about: address", () => {
    const rules = rulesOf(
      "[[tab_rules]]",
      'url = "file:///home/me/notes/"',
      'color = "blue"',
      "[[tab_rules]]",
      'url = "about:preferences"',
      'color = "purple"',
    );
    expect(tabColorFor("file:///home/me/notes/today.md", rules)).toBe("blue");
    expect(tabColorFor("file:///home/me/other/today.md", rules)).toBeNull();
    expect(tabColorFor("about:preferences", rules)).toBe("purple");
    expect(tabColorFor("about:preferences#privacy", rules)).toBe("purple");
    expect(tabColorFor("about:preferencesx", rules)).toBeNull();
  });

  test("the first matching [[tab_rules]] rule wins, and the list wins over [sites]", () => {
    const rules = rulesOf(
      '[sites."github.com"]',
      'tab_color = "green"',
      '[sites."gist.github.com"]',
      "sleep = false",
      "[[tab_rules]]",
      'url = "https://github.com/vimma-browser/"',
      'color = "red"',
      "[[tab_rules]]",
      'domain = "github.com"',
      'color = "blue"',
      "[[tab_rules]]",
      'url = "https://github.com/vimma-browser/vimma"',
      'color = "yellow"',
      "[[tab_rules]]",
      'domain = "example.com"',
      'color = "pink"',
    );
    // The earlier rule wins, although the later one is more specific.
    expect(tabColorFor("https://github.com/vimma-browser/vimma", rules)).toBe("red");
    expect(tabColorFor("https://github.com/mozilla/gecko-dev", rules)).toBe("blue");
    // The list wins over [sites], also over the more specific table without tab_color.
    expect(tabColorFor("https://gist.github.com/x", rules)).toBe("blue");
    expect(tabColorFor("https://example.com/", rules)).toBe("pink");
  });

  test("[sites] colours what no [[tab_rules]] rule matches", () => {
    const rules = rulesOf(
      '[sites."mail.example.com"]',
      'tab_color = "red"',
      "[[tab_rules]]",
      'url = "https://mail.example.com/calendar/"',
      'color = "cyan"',
    );
    expect(tabColorFor("https://mail.example.com/calendar/week", rules)).toBe("cyan");
    expect(tabColorFor("https://mail.example.com/inbox", rules)).toBe("red");
  });

  test("a rule whose colour is turquoise draws cyan", () => {
    const rules = rulesOf("[[tab_rules]]", 'domain = "example.com"', 'color = "turquoise"');
    expect(tabColorFor("https://example.com/", rules)).toBe("cyan");
  });

  test("no rule gives null", () => {
    const rules = rulesOf("[[tab_rules]]", 'domain = "example.com"', 'color = "red"');
    for (const url of ["", "not a url", "about:blank", "https://example.org/"]) {
      expect(tabColorFor(url, rules), url).toBeNull();
    }
    expect(tabColorFor("https://example.com/", resolveTabRules([], []))).toBeNull();
  });
});
