import { describe, test, expect } from "vitest";
import { TAB_COLORS, resolveTabRules, tabColorFor } from "../src/config/tab-rules.ts";
import { CONTAINER_COLORS, parseConfig } from "../src/config/config.ts";
import { TEXT_TOKENS } from "../src/config/theme.ts";
import { WORKSPACE_COLOR_TOKENS } from "../src/ui/statusbar.ts";

// docs/specs/tab-colors.md, behaviours 1, 3 and 4.

const toml = (...lines: string[]) => lines.join("\n") + "\n";

/** The rules a config.toml gives, as the host builds them. */
function rulesOf(...lines: string[]) {
  const r = parseConfig(toml(...lines));
  expect(r.errors).toEqual([]);
  return resolveTabRules(r.config?.sites ?? []);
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
